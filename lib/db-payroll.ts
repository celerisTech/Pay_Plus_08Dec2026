import 'server-only';
import pool, { RowDataPacket, ResultSetHeader, ensurePayrollCols, ensureCompanyAutoSundayCol, ensureCompanyRoundingCol, ensureEmployeePanCol, ensureSalaryComponentsCols } from './db';
import { buildConfigFromLegacySalaryRow, calculateDynamicSalaryComponents, parseCompanySalaryComponentsConfig } from './salary-components-config';
import { formatHoursToHM } from './shift-attendance';
import { isDateMatchingShortDay } from './shift-days';
import { getTotalDeductionAmount } from './db-deduction';
import { sqlEmployeeJoinOn } from './utils/employeeSql';
import { logActivity, resolveChangedByName } from './activity-logger';
import {
    AutoSundayCompanyLike,
    isHolidayAllCompany,
    doesHolidayApplyToDepartment,
    isAutoSundayWeekOffForDate,
} from './holiday-utils';
import { calculateOvertime, calculateComponentDivision, OT_NOT_ASSIGNED_MESSAGE, applyNetPayableRounding, normalizeNetPayableRounding, NetPayableRoundingMode } from './payroll-calculator';
import {
    calculatePayrollOvertime,
    calculateTotalOT,
    resolveEffectiveOvertimeRuleForDate,
    resolveEffectiveFullDayHours,
    OvertimeRuleRecord
} from './centralized-ot-calculator';
import { enrichPayrollAttendanceRecords } from './payroll-attendance-enrichment';
import { resolvePayrollLatePenaltySummary } from './late-penalty-calc';
import {
    SalaryOTDecision,
    SalaryOTSyncItem,
    resolveCanonicalLedgerEmpId,
    reverseOTPayout,
    syncSalaryPeriodsOTLedger,
} from './db-ot-ledger';
// Shift helpers used to compute OT identically to Attendance/OT API
// Note: we lazily import inside functions where needed to avoid Next.js server import cycles

export interface PayrollCalculationData {
    companyId?: number;
    employeeId: number;
    payrollMonth: string; // Format: "YYYY-MM"
    fromDate?: string;
    toDate?: string;
    deductionBasis?: string;
    salaryStructureId: number;
    totalWorkingDays: number;
    presentDays: number;
    actualPresentDays?: number;
    lopDays: number;
    fullPresentDays?: number;
    halfDays?: number;
    weekOffDays?: number;
    paidLeaveDays?: number;
    basicSalary: number;
    hra: number;
    conveyance?: number;
    medical?: number;
    da: number;
    lta: number;
    otherAllowance?: number;
    specialAllowance: number;
    bonus: number;
    appliedRates?: number[];
    hasSplitRates?: boolean;
    isOtAssigned?: boolean;
    otStatus?: 'NOT_ASSIGNED' | 'ASSIGNED_ZERO' | 'ASSIGNED_HOURS';
    otStatusLabel?: string;
    hasComponentsDivision?: boolean;
    otAmount: number;
    incentiveAmount: number;
    customDeductionAmount: number;
    advanceDeductionAmount?: number;
    messDeductionAmount?: number;
    advancePaymentAmount?: number;
    otRatePerHour?: number;
    otHours?: number;
    otCalculationMethod?: string;
    otEligibleHours?: number; // Total OT hours that satisfy rules
    otTotalHours?: number; // Total OT hours (before filtering)
    otSystemHours?: number; // System-calculated original OT hours
    otSystemAmount?: number; // System-calculated original OT amount
    otMessage?: string; // Message explaining OT eligibility status
    pfEmployee: number;
    esiEmployee: number;
    professionalTax: number;
    incomeTax: number;
    pfEmployer: number;
    esiEmployer: number;
    totalDeductions: number;
    grossSalary: number;
    netSalary: number;
    netPayableRounding?: NetPayableRoundingMode;
    ctcMonthly: number;
    splitAmount?: number;
    splitAmount1?: number;
    splitAmount2?: number;
    remainingAmount?: number;
    autoCLDays?: number;
    absentDaysBreakdown?: number;
    unpaidLeaveDaysBreakdown?: number;
    latePenaltyDaysBreakdown?: number;
    absentDates?: string[];
    unpaidLeaveDates?: string[];
    penaltyDetails?: string[];
    dailyGrossRate?: number;
    lopDeduction?: number;
    fixedBasicSalary?: number;
    fixedHra?: number;
    fixedConveyance?: number;
    fixedMedical?: number;
    fixedDa?: number;
    fixedLta?: number;
    fixedSpecialAllowance?: number;
    fixedBonus?: number;
    fixedGrossSalary?: number;
    displayTotalDeductions?: number;
    totalWorkHours?: number;
    regularWorkHours?: number;
    hourlyRate?: number;
}

// Global helpers for date/time conversion and precision
export const normalizeDate = (val: any): string => {
    if (!val) return '';
    if (val instanceof Date) {
        const y = val.getFullYear();
        const m = String(val.getMonth() + 1).padStart(2, '0');
        const d = String(val.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }
    return String(val).split('T')[0].split(' ')[0];
};

export const timeToMins = (t: string | null): number => {
    if (!t) return 0;
    const [h, m, s] = t.slice(0, 8).split(':').map(Number);
    return (h || 0) * 60 + (m || 0) + (s || 0) / 60;
};

export const round2 = (num: number): number => Math.round((num || 0) * 100) / 100;

/**
 * Compute full fixed-structure Earnings breakdown and LOP Deduction for display,
 * keeping Gross Salary fixed without Overtime while balancing Net Salary exactly.
 */
export function computeFixedStructurePresentation(params: {
    hasComponentsDivision: boolean;
    fixedComponents: {
        basic: number;
        hra: number;
        conveyance: number;
        medical: number;
        specialAllowance: number;
        bonus?: number;
    };
    fixedBaseTotal: number;
    earnedBaseTotal: number;
    presentDays: number;
    lopDays: number;
    incentiveAmount: number;
    advancePaymentAmount: number;
    totalDeductions: number;
}) {
    const fixedTarget = round2(params.fixedBaseTotal);
    const earnedTarget = round2(params.earnedBaseTotal);

    let fixedBasicSalary = round2(params.fixedComponents.basic);
    let fixedHra = params.hasComponentsDivision ? round2(params.fixedComponents.hra) : 0;
    let fixedConveyance = params.hasComponentsDivision ? round2(params.fixedComponents.conveyance) : 0;
    let fixedMedical = params.hasComponentsDivision ? round2(params.fixedComponents.medical) : 0;
    let fixedSpecialAllowance = params.hasComponentsDivision ? round2(params.fixedComponents.specialAllowance) : 0;
    const fixedBonus = params.hasComponentsDivision ? round2(params.fixedComponents.bonus || 0) : 0;

    if (!params.hasComponentsDivision) {
        fixedBasicSalary = fixedTarget;
    } else {
        const compSum = round2(fixedBasicSalary + fixedHra + fixedConveyance + fixedMedical + fixedSpecialAllowance + fixedBonus);
        const residual = round2(fixedTarget - compSum);
        if (residual !== 0) {
            if (fixedSpecialAllowance > 0 || residual > 0) {
                fixedSpecialAllowance = round2(fixedSpecialAllowance + residual);
            } else {
                fixedBasicSalary = round2(fixedBasicSalary + residual);
            }
        }
    }

    const lopDeduction = params.lopDays <= 0
        ? 0
        : params.presentDays <= 0
            ? fixedTarget
            : Math.max(0, round2(fixedTarget - earnedTarget));

    const fixedGrossSalary = round2(fixedTarget + round2(params.incentiveAmount) + round2(params.advancePaymentAmount));
    const displayTotalDeductions = round2(round2(params.totalDeductions) + lopDeduction);

    return {
        fixedBasicSalary,
        fixedHra,
        fixedConveyance,
        fixedMedical,
        fixedDa: 0,
        fixedLta: fixedMedical,
        fixedSpecialAllowance,
        fixedBonus,
        fixedGrossSalary,
        lopDeduction,
        displayTotalDeductions,
    };
}

export const hasValidAttendancePunch = (val: any): boolean => {
    if (val === null || val === undefined) return false;
    const s = String(val).trim();
    return Boolean(s && s !== '-' && s !== '00:00:00' && s !== '00:00' && s.toLowerCase() !== 'null');
};

export const buildDateStringsForRange = (startDate: string, endDate: string): string[] => {
    const startNorm = normalizeDate(startDate);
    const endNorm = normalizeDate(endDate);
    if (!startNorm || !endNorm || startNorm > endNorm) return [];

    const dates: string[] = [];
    const curr = new Date(`${startNorm}T12:00:00Z`);
    const end = new Date(`${endNorm}T12:00:00Z`);
    if (isNaN(curr.getTime()) || isNaN(end.getTime())) return [];

    let guard = 0;
    while (curr <= end && guard < 400) {
        dates.push(curr.toISOString().slice(0, 10));
        curr.setUTCDate(curr.getUTCDate() + 1);
        guard++;
    }
    return dates;
};

const PUNCH_RECOMPUTABLE_STATUSES = new Set([
    'PRESENT',
    'HALF_DAY',
    'ABSENT',
    'MISSING',
    'MISSED_IN',
    'MISSED_OUT',
    'MISSING_IN',
    'MISSING_OUT',
    'NOT_RECORDED',
    'NOT_MARKED',
    '',
]);

const PENALTY_STATUS_DETAIL_RE = /Late Penalty|Early Exit Penalty|Exceeded Late Limit|Exceeded Early Exit Limit|Permission Limit Exceeded/i;

/**
 * Re-evaluates punch attendance status against effective full-day hours
 * (matching AttendanceReportView / UnifiedAttendanceWorkspace) while preserving
 * any late/early/permission penalty demotions already recorded on the row.
 */
function resolvePayrollPunchStatus(params: {
    status: string;
    att: any;
    dayWorkHours: number;
    fullDayHoursTarget: number;
}): string {
    const { status, att, dayWorkHours, fullDayHoursTarget } = params;
    if (!PUNCH_RECOMPUTABLE_STATUSES.has(status) || fullDayHoursTarget <= 0) {
        return status;
    }

    let effectiveHours = dayWorkHours;
    if (effectiveHours <= 0 && att?.pr_check_in && att?.pr_check_out) {
        const inM = Math.floor(timeToMins(att.pr_check_in));
        let outM = Math.floor(timeToMins(att.pr_check_out));
        if (outM < inM) outM += 1440;
        effectiveHours = Math.round(((outM - inM) / 60) * 100) / 100;
    }

    const halfDayHoursTarget = fullDayHoursTarget * 0.5;
    const detailLower = String(att?.pr_attendance_detail || '').toLowerCase();
    const isBackendPresentWithGraceOrRule =
        status === 'PRESENT' &&
        !detailLower.includes('active workday in progress') &&
        (detailLower.includes('grace applied') || effectiveHours >= halfDayHoursTarget);
    const hoursStatus = (effectiveHours >= fullDayHoursTarget || isBackendPresentWithGraceOrRule)
        ? 'PRESENT'
        : effectiveHours >= halfDayHoursTarget
            ? 'HALF_DAY'
            : 'ABSENT';

    const hasPenaltyNote =
        Number(att?.pr_penalty_days || 0) > 0 ||
        PENALTY_STATUS_DETAIL_RE.test(String(att?.pr_attendance_detail || ''));
    if (!hasPenaltyNote) {
        if (status === 'HALF_DAY' && hoursStatus !== 'ABSENT') {
            return 'HALF_DAY';
        }
        return hoursStatus;
    }
    if (status === 'PRESENT' && hoursStatus !== 'PRESENT') {
        return hoursStatus;
    }
    if (status === 'HALF_DAY' && hoursStatus === 'ABSENT') {
        return 'ABSENT';
    }
    return status;
}

/**
 * Pure calculation function for attendance summary from pre-fetched records.
 * Supports both monthly (year/month/lastDayOfMonth) and arbitrary [startDate, endDate] ranges.
 */
export function computeAttendanceSummaryFromRecords(params: {
    year?: number;
    month?: number;
    lastDayOfMonth?: number;
    startDate?: string;
    endDate?: string;
    empMaster: any;
    salaryBasis: string;
    autoSundayWeekOff: boolean | AutoSundayCompanyLike;
    isCustomHoursEnabled: boolean;
    isOtAssigned: boolean;
    otRatePerHour?: number;
    otRules?: any;
    otRulesHistory?: OvertimeRuleRecord[];
    historicalFallbackRate?: number;
    periodEndDate?: string;
    attendanceRecords: any[];
    allocations: any[];
    requests: any[];
    shiftAssignments: any[];
    holidayMap: Map<string, any>;
}) {
    const {
        year,
        month,
        lastDayOfMonth,
        startDate,
        endDate,
        empMaster,
        salaryBasis,
        autoSundayWeekOff,
        isCustomHoursEnabled,
        isOtAssigned,
        otRatePerHour,
        otRules,
        otRulesHistory,
        historicalFallbackRate,
        periodEndDate,
        attendanceRecords,
        allocations,
        requests,
        shiftAssignments,
        holidayMap
    } = params;

    const dateStrings: string[] = (startDate && endDate)
        ? buildDateStringsForRange(startDate, endDate)
        : Array.from({ length: lastDayOfMonth || 0 }, (_, idx) => {
            const d = idx + 1;
            return `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        });
    const totalDays = dateStrings.length;

    let fullPresentCount = 0;
    let presentCount = 0;
    let halfDayCount = 0;
    let weekOffCount = 0;
    let lopDays = 0;
    let leaveDaysCount = 0;
    let paidLeaveWeight = 0;
    let paidWeekOffWeight = 0;
    let paidLeaveWeightFromAlloc = 0;
    let totalWorkHours = 0;
    let totalOvertimeHours = 0;
    let lateDays = 0;
    let earlyExitDays = 0;
    let dailyLatePenaltyDeductions = 0;
    let hasEvaluatedPenaltyTracking = false;
    const absentDates: string[] = [];
    const unpaidLeaveDates: string[] = [];
    const lateDates: string[] = [];
    const earlyExitDates: string[] = [];
    const rawDailyDetails: Array<{
        date: string;
        status: string;
        checkIn: string | null;
        checkOut: string | null;
        workHours: number;
        overtimeHours: number;
        isLate: boolean;
        isEarlyExit: boolean;
    }> = [];

    const attMap = new Map<string, any>();
    attendanceRecords.forEach(r => {
        const key = normalizeDate(r.pr_attendance_date);
        if (key && !attMap.has(key)) attMap.set(key, r);
    });

    const normAllocations = allocations.map(a => ({
        from: normalizeDate(a.pr_from_date),
        to: normalizeDate(a.pr_to_date),
        raw: a
    }));
    const normRequests = requests.map(r => ({
        from: normalizeDate(r.pr_from_date),
        to: normalizeDate(r.pr_to_date),
        raw: r
    }));

    let latestShiftHoursTarget = parseFloat(empMaster.company_full_day_hours) || 0;

    for (const dateStr of dateStrings) {
        const att = attMap.get(dateStr);
        const rawStatus = att ? String(att.pr_status || 'MISSING').toUpperCase().trim() : 'MISSING';

        const hasInPunch = att ? hasValidAttendancePunch(att.pr_check_in) : false;
        const hasOutPunch = att
            ? (hasValidAttendancePunch(att.pr_check_out) && String(att.pr_check_out).trim() !== String(att.pr_check_in).trim())
            : false;
        const isPunchExemptStatus = ['HOLIDAY', 'WEEK_OFF', 'WEEK-OFF', 'WO', 'WEEKOFF', 'LEAVE', 'OD', 'ON_DUTY'].includes(rawStatus);
        const isMissedPunch = Boolean(
            att &&
            !isPunchExemptStatus &&
            (((hasInPunch && !hasOutPunch) || (!hasInPunch && hasOutPunch)) ||
                rawStatus.includes('MISSED') ||
                rawStatus.includes('MISSING_OUT') ||
                rawStatus.includes('MISSING_IN'))
        );
        let status = isMissedPunch ? 'ABSENT' : rawStatus;

        let dayWorkHours = 0;
        let dayStoredOt = 0;
        if (att) {
            const recordedHours = parseFloat(att.pr_work_hours) || 0;
            const isOD = status === 'OD' || status === 'ON_DUTY';
            dayWorkHours = (isOD && recordedHours === 0) ? (parseFloat(empMaster.company_full_day_hours) || 0) : recordedHours;
            dayStoredOt = isMissedPunch ? 0 : (parseFloat(att.pr_overtime_hours) || 0);
            totalWorkHours += dayWorkHours;
            totalOvertimeHours += dayStoredOt;
            if (att.pr_is_late === 1) { lateDays += 1; lateDates.push(dateStr); }
            if (att.pr_is_early_exit === 1) { earlyExitDays += 1; earlyExitDates.push(dateStr); }
            if (
                att.pr_penalty_days !== undefined && att.pr_penalty_days !== null ||
                att.pr_late_occurrence_count !== undefined && att.pr_late_occurrence_count !== null ||
                att.pr_early_exit_occurrence_count !== undefined && att.pr_early_exit_occurrence_count !== null
            ) {
                hasEvaluatedPenaltyTracking = true;
            }
        }

        const allocRecord = normAllocations.find(a => dateStr >= a.from && dateStr <= a.to);
        const isPaidAlloc = allocRecord ? allocRecord.raw?.pr_is_paid === 1 : false;

        const reqRecord = normRequests.find(r => dateStr >= r.from && dateStr <= r.to);
        const reqDetails = reqRecord ? reqRecord.raw : null;
        const isPaidReq = reqDetails ? reqDetails.pr_is_paid === 1 : false;
        const isHalfDayReq = reqDetails
            ? (reqDetails.pr_leave_duration === 'Morning Half' || reqDetails.pr_leave_duration === 'Evening Half' || parseFloat(reqDetails.pr_total_days) === 0.5)
            : false;

        const holidayRecord = holidayMap.get(dateStr);
        const isHoliday = Boolean(holidayRecord);
        const isPaidHoliday = isHoliday && holidayRecord.pr_holiday_type === 'PAID';
        const isUnpaidHoliday = isHoliday && holidayRecord.pr_holiday_type === 'UNPAID';
        const holidaySession = String(holidayRecord?.pr_holiday_session || 'FULL_DAY').toUpperCase();
        const isHalfDayHoliday = isHoliday && (holidaySession === 'MORNING_HALF' || holidaySession === 'EVENING_HALF');

        if (!isCustomHoursEnabled && att && hasInPunch && hasOutPunch && !isMissedPunch && !reqDetails && (!isHoliday || isHalfDayHoliday)) {
            const fullDayHoursTarget = resolveEffectiveFullDayHours({
                empMaster,
                attendanceRow: att,
                companyFullDayHours: empMaster?.company_full_day_hours
            });
            status = resolvePayrollPunchStatus({
                status,
                att,
                dayWorkHours,
                fullDayHoursTarget
            });
        }

        const activeShift = shiftAssignments.find(sa => {
            const fromStr = normalizeDate(sa.pr_from_date);
            const toStr = normalizeDate(sa.pr_to_date);
            return dateStr >= fromStr && dateStr <= toStr;
        });

        const parsedD = new Date(`${dateStr}T12:00:00Z`);
        const isSat = parsedD.getUTCDay() === 6;
        const isSunday = parsedD.getUTCDay() === 0;

        let shiftHoursTarget = parseFloat(empMaster.company_full_day_hours) || 0;
        if (activeShift && activeShift.pr_start_time && activeShift.pr_end_time) {
            const isShort = activeShift.pr_is_saturday_short_day !== 0 && isDateMatchingShortDay(dateStr, activeShift.pr_short_days, activeShift.pr_is_saturday_short_day);
            const sTime = isShort ? (activeShift.pr_saturday_start_time || '09:30') : activeShift.pr_start_time;
            let eTime = isShort ? (activeShift.pr_saturday_end_time || '16:00') : activeShift.pr_end_time;
            const sMins = timeToMins(sTime);
            let eMins = timeToMins(eTime);
            if (eMins < sMins || (activeShift.pr_is_night_shift === 1 && !isShort)) eMins += 1440;
            const durationHours = (eMins - sMins) / 60;
            if (durationHours > 0) shiftHoursTarget = isShort ? (parseFloat(activeShift.pr_saturday_full_day_hours) || 6.0) : durationHours;
        } else if (isSat) {
            shiftHoursTarget = 6.0;
        }
        latestShiftHoursTarget = shiftHoursTarget;

        let resolvedDayStatus = status === 'MISSING' ? 'ABSENT' : status;

        if (isCustomHoursEnabled && att && hasInPunch && hasOutPunch && !isMissedPunch) {
            const customInM = timeToMins(att.pr_check_in);
            let customOutM = timeToMins(att.pr_check_out);
            if (customOutM < customInM) customOutM += 1440;
            const rawMins = Math.max(0, customOutM - customInM);
            const minWorkMins = (parseFloat(empMaster.pr_custom_min_work_hours) > 0)
                ? (parseFloat(empMaster.pr_custom_min_work_hours) * 60)
                : 0;
            const stepIntervalMins = parseInt(empMaster.pr_custom_work_interval_minutes) || 0;

            let calculatedMins = 0;
            if (rawMins >= minWorkMins) {
                if (stepIntervalMins > 0) {
                    const excessMins = rawMins - minWorkMins;
                    const completedSteps = Math.floor(excessMins / stepIntervalMins);
                    calculatedMins = minWorkMins + (completedSteps * stepIntervalMins);
                } else {
                    calculatedMins = rawMins;
                }
            } else {
                calculatedMins = 0;
            }

            const fullDayTargetMins = shiftHoursTarget * 60;
            const dayWeight = fullDayTargetMins > 0 ? Math.min(1.0, calculatedMins / fullDayTargetMins) : 0;

            fullPresentCount += dayWeight;
            presentCount += dayWeight;
            if (dayWeight < 1.0) {
                lopDays += (1.0 - dayWeight);
            }
            resolvedDayStatus = dayWeight >= 1.0 ? 'PRESENT' : (dayWeight >= 0.5 ? 'HALF_DAY' : 'ABSENT');
        } else if (status === 'PRESENT' || status === 'OD' || status === 'ON_DUTY') {
            if (isHalfDayReq) {
                halfDayCount += 1;
                presentCount += 0.5;
                if (isPaidReq) {
                    paidLeaveWeight += 0.5;
                } else {
                    lopDays += 0.5;
                    unpaidLeaveDates.push(`${dateStr} (Half)`);
                }
                resolvedDayStatus = 'HALF_DAY';
            } else {
                fullPresentCount += 1;
                presentCount += 1;
                resolvedDayStatus = status;
            }
        } else if (status === 'HALF_DAY') {
            halfDayCount += 1;
            presentCount += 0.5;
            const rowPenaltyDays = Number(att?.pr_penalty_days || 0);
            if (rowPenaltyDays > 0) {
                dailyLatePenaltyDeductions += Math.min(0.5, rowPenaltyDays);
            } else if (att?.pr_attendance_detail && (att.pr_attendance_detail.includes('Late Penalty') || att.pr_attendance_detail.includes('Early Exit Penalty'))) {
                dailyLatePenaltyDeductions += 0.5;
            }
            if (isPaidReq) {
                paidLeaveWeight += 0.5;
            } else if (isPaidAlloc || isPaidHoliday) {
                paidLeaveWeight += 0.5;
                paidLeaveWeightFromAlloc += 0.5;
            } else {
                lopDays += 0.5;
                if (reqDetails && !isPaidReq) {
                    unpaidLeaveDates.push(`${dateStr} (Half)`);
                } else if (isUnpaidHoliday) {
                    unpaidLeaveDates.push(`${dateStr} (Half Unpaid Holiday: ${holidayRecord.pr_holiday_name})`);
                } else {
                    absentDates.push(`${dateStr} (Half)`);
                }
            }
            resolvedDayStatus = 'HALF_DAY';
        } else if (
            status === 'WEEK_OFF' ||
            status === 'WEEK-OFF' ||
            status === 'WEEKOFF' ||
            status === 'WO' ||
            (isSunday && isAutoSundayWeekOffForDate(autoSundayWeekOff, dateStr) && !isMissedPunch && (!att || status === 'MISSING' || status === 'ABSENT'))
        ) {
            weekOffCount += 1;
            if (salaryBasis === 'calendar_days') {
                paidWeekOffWeight += 1;
            }
            resolvedDayStatus = 'WEEK_OFF';
        } else {
            if (isPaidHoliday) {
                if (isHalfDayHoliday) {
                    paidLeaveWeight += 0.5;
                    paidLeaveWeightFromAlloc += 0.5;
                    lopDays += 0.5;
                    absentDates.push(`${dateStr} (Half)`);
                    resolvedDayStatus = 'HALF_DAY';
                } else {
                    paidLeaveWeight += 1;
                    paidLeaveWeightFromAlloc += 1;
                    resolvedDayStatus = 'HOLIDAY';
                }
            } else if (isUnpaidHoliday) {
                lopDays += 1;
                unpaidLeaveDates.push(`${dateStr} (Unpaid Holiday: ${holidayRecord.pr_holiday_name})`);
                resolvedDayStatus = 'HOLIDAY';
            } else {
                if (status !== 'ABSENT' && status !== 'MISSING') {
                    leaveDaysCount += isHalfDayReq ? 0.5 : 1;
                }

                if (isPaidReq) {
                    if (isHalfDayReq) {
                        paidLeaveWeight += 0.5;
                        lopDays += 0.5;
                        absentDates.push(`${dateStr} (Half)`);
                    } else {
                        paidLeaveWeight += 1;
                    }
                    resolvedDayStatus = 'LEAVE';
                } else if (isPaidAlloc) {
                    paidLeaveWeight += 1;
                    paidLeaveWeightFromAlloc += 1;
                    resolvedDayStatus = 'LEAVE';
                } else {
                    lopDays += 1;
                    if (status === 'LEAVE') {
                        unpaidLeaveDates.push(dateStr);
                        resolvedDayStatus = 'LEAVE';
                    } else {
                        absentDates.push(dateStr);
                        resolvedDayStatus = 'ABSENT';
                        const rowPenaltyDays = Number(att?.pr_penalty_days || 0);
                        if (rowPenaltyDays > 0) {
                            dailyLatePenaltyDeductions += rowPenaltyDays;
                        } else if (
                            (att?.pr_penalty_days === null || att?.pr_penalty_days === undefined) &&
                            att?.pr_attendance_detail &&
                            (att.pr_attendance_detail.includes('Late Penalty') || att.pr_attendance_detail.includes('Early Exit Penalty'))
                        ) {
                            dailyLatePenaltyDeductions += 1.0;
                        }
                    }
                }
            }
        }

        rawDailyDetails.push({
            date: dateStr,
            status: resolvedDayStatus,
            checkIn: att?.pr_check_in || null,
            checkOut: att?.pr_check_out || null,
            workHours: Math.round(dayWorkHours * 100) / 100,
            overtimeHours: Math.round(dayStoredOt * 100) / 100,
            isLate: att?.pr_is_late === 1,
            isEarlyExit: att?.pr_is_early_exit === 1
        });
    }
    const otRate = otRatePerHour !== undefined
        ? Number(otRatePerHour)
        : (Number(empMaster?.pr_ot_rate_per_hour) || 0);
    const fullDayHoursVal = resolveEffectiveFullDayHours({
        empMaster,
        companyFullDayHours: empMaster?.company_full_day_hours
    });
    const computedEndDate = periodEndDate || endDate || dateStrings[dateStrings.length - 1] || `${year}-${String(month).padStart(2, '0')}-${String(lastDayOfMonth).padStart(2, '0')}`;

    const otResult = calculatePayrollOvertime({
        isOtAssigned: otRulesHistory !== undefined ? undefined : isOtAssigned,
        pr_ot_applicable: empMaster?.pr_ot_applicable,
        otRatePerHour: otRate,
        dailyOtEntries: attendanceRecords,
        rules: otRules,
        rulesHistory: otRulesHistory,
        empMaster,
        historicalFallbackRate: historicalFallbackRate ?? otRate,
        shiftAssignments,
        fullDayHours: fullDayHoursVal,
        periodEndDate: computedEndDate
    });

    const evaluatedOtByDate = new Map<string, number>();
    (otResult.dailyBreakdown || []).forEach((b) => {
        evaluatedOtByDate.set(b.date, b.otHours);
    });
    const dailyDetails = rawDailyDetails.map((d) => ({
        ...d,
        overtimeHours: otResult.isAssigned ? (evaluatedOtByDate.get(d.date) ?? 0) : 0
    }));

    return {
        totalDays,
        fullPresentDays: round2(fullPresentCount),
        presentDays: round2(presentCount),
        presentDaysUnrounded: presentCount + paidLeaveWeight + paidWeekOffWeight,
        shiftHours: latestShiftHoursTarget,
        absentDays: round2(lopDays),
        halfDays: round2(halfDayCount),
        weekOffDays: weekOffCount,
        paidWeekOffDays: paidWeekOffWeight,
        leaveDays: round2(leaveDaysCount),
        paidLeaveDays: round2(paidLeaveWeight),
        paidLeaveDaysFromAllocation: round2(paidLeaveWeightFromAlloc),
        totalWorkHours: round2(totalWorkHours),
        totalOvertimeHours: otResult.totalHours || otResult.hours,
        otHours: otResult.isAssigned ? otResult.hours : 0,
        otEligibleHours: otResult.hours,
        otRatePerHour: otResult.ratePerHour,
        otAmount: otResult.amount,
        isOtAssigned: otResult.isAssigned,
        otMessage: otResult.summaryText,
        pr_ot_applicable: otResult.isAssigned ? 'YES' : (empMaster?.pr_ot_applicable || 'NO'),
        autoCLDays: 0,
        lateDays,
        earlyExitDays,
        dailyLatePenaltyDeductions: round2(dailyLatePenaltyDeductions),
        hasEvaluatedPenaltyTracking,
        absentDates,
        unpaidLeaveDates,
        lateDates,
        earlyExitDates,
        dailyDetails
    };
}

/**
 * Shared attendance summary fetcher for any [startDate, endDate] date range.
 * Used by Monthly, Weekly, Daily, and Hourly payroll calculations.
 */
export async function getAttendanceSummaryForRange(
    employeeId: number,
    startDate: string,
    endDate: string,
    rangeMeta?: { year?: number; month?: number; lastDayOfMonth?: number }
) {
    await ensureCompanyAutoSundayCol(pool);
    await ensureCompanyRoundingCol(pool);
    // 0. Fetch employee custom hours settings, company full day hours, and salary basis
    const [empMasterRows] = await pool.query<RowDataPacket[]>(
        `SELECT e.id, e.pr_employee_id, e.pr_is_active, e.pr_employment_status,
                e.pr_enable_custom_hours_salary, e.pr_custom_min_work_hours, e.pr_custom_work_interval_minutes, 
                COALESCE(e.pr_ot_applicable, 'NO') as pr_ot_applicable,
                DATE_FORMAT(e.pr_ot_date, '%Y-%m-%d') as pr_ot_date_str,
                e.pr_company_id,
                d.pr_department_name,
                c.pr_full_day_hours AS company_full_day_hours,
                c.pr_salary_calculation_basis,
                c.pr_net_payable_rounding,
                c.pr_working_days_per_month,
                c.pr_auto_sunday_week_off,
                DATE_FORMAT(c.pr_auto_sunday_week_off_until, '%Y-%m-%d') AS pr_auto_sunday_week_off_until,
                c.pr_auto_sunday_week_off_history,
                c.pr_esi_limit,
                c.pr_esi_employer_percent
         FROM pr_employee_master e
         LEFT JOIN pr_company_master c ON e.pr_company_id = c.pr_company_id
         LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
         WHERE e.id = ? OR e.pr_employee_id = ?
         LIMIT 1`,
        [employeeId, employeeId]
    );
    const rawEmpMaster = empMasterRows[0] || {};
    const empMaster: any = {
        ...rawEmpMaster,
        pr_ot_date: rawEmpMaster.pr_ot_date_str || null
    };
    const pkId = empMaster.id || employeeId;
    const bizId = empMaster.pr_employee_id || employeeId;
    const empCompanyId = empMaster.pr_company_id || 2;
    const empDeptName = empMaster.pr_department_name ? String(empMaster.pr_department_name).trim() : null;
    const salaryBasis = empMaster.pr_salary_calculation_basis || 'calendar_days';
    const autoSundayWeekOff: AutoSundayCompanyLike = {
        pr_auto_sunday_week_off: Number(empMaster.pr_auto_sunday_week_off || 0) === 1 ? 1 : 0,
        pr_auto_sunday_week_off_until: empMaster.pr_auto_sunday_week_off_until || null,
        pr_auto_sunday_week_off_history: empMaster.pr_auto_sunday_week_off_history ?? null,
    };
    const isCustomHoursEnabled = empMaster.pr_enable_custom_hours_salary === 1 ||
        (parseFloat(empMaster.pr_custom_min_work_hours) > 0) ||
        (parseInt(empMaster.pr_custom_work_interval_minutes) > 0);

    // Run all independent per-employee and company queries in parallel (1-2 RTTs total instead of 7+ sequential)
    const [
        [salStructRows],
        ruleHistory,
        [attendanceRecords],
        [allocations],
        [requests],
        shiftAssignments,
        [holidays],
        [lateRuleRows]
    ] = await Promise.all([
        pool.query<RowDataPacket[]>(
            `SELECT pr_ot_applicable, pr_ot_rate_per_hour 
             FROM pr_salary_structure 
             WHERE (pr_employee_id = ? OR pr_employee_id = ?)
             AND pr_is_active = 1 
             ORDER BY pr_effective_from DESC LIMIT 1`,
            [pkId, bizId]
        ),
        getEmployeeOvertimeRuleHistory(empCompanyId, pkId, rawEmpMaster?.id ? rawEmpMaster : undefined),
        pool.query<RowDataPacket[]>(
            `SELECT a.pr_attendance_id, a.pr_employee_id, a.pr_company_id,
                    a.pr_attendance_date, a.pr_status, a.pr_work_hours, a.pr_full_day_hours,
                    COALESCE(a.pr_overtime_hours, 0) as pr_overtime_hours,
                    a.pr_is_late, a.pr_is_early_exit, a.pr_check_in, a.pr_check_out,
                    a.pr_penalty_days, a.pr_late_occurrence_count, a.pr_early_exit_occurrence_count,
                    a.pr_attendance_detail, a.pr_punch_records, a.pr_created_by, a.pr_updated_by
             FROM pr_attendance a
             INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('a', 'e', { preference: 'business_first' })}
             WHERE e.id = ? AND (a.pr_company_id = e.pr_company_id OR a.pr_company_id IS NULL OR e.pr_company_id IS NULL)
               AND a.pr_attendance_date >= ? AND a.pr_attendance_date <= ?
               AND (e.pr_date_of_joining IS NULL OR a.pr_attendance_date >= DATE(e.pr_date_of_joining))
             ORDER BY a.pr_attendance_date ASC`,
            [pkId, startDate, endDate]
        ),
        pool.query<RowDataPacket[]>(
            `SELECT pr_from_date, pr_to_date, pr_is_paid 
             FROM pr_leave_allocation 
             WHERE (pr_employee_id = ? OR pr_employee_id = ?) AND pr_is_active = 1
             AND ((pr_from_date <= ? AND pr_to_date >= ?) OR (pr_from_date >= ? AND pr_from_date <= ?))`,
            [pkId, bizId, endDate, startDate, startDate, endDate]
        ),
        pool.query<RowDataPacket[]>(
            `SELECT LR.pr_from_date, LR.pr_to_date, LTM.pr_is_paid, LR.pr_total_days, LR.pr_leave_duration
             FROM pr_leave_request LR
             INNER JOIN pr_leave_type_master LTM ON LR.pr_leave_type_id = LTM.pr_leave_type_id
             WHERE (LR.pr_employee_id = ? OR LR.pr_employee_id = ?) AND LR.pr_status = 'APPROVED'
             AND ((LR.pr_from_date <= ? AND LR.pr_to_date >= ?) OR (LR.pr_from_date >= ? AND LR.pr_from_date <= ?))`,
            [pkId, bizId, endDate, startDate, startDate, endDate]
        ),
        getEmployeeShiftAssignments(pkId, startDate, endDate, bizId),
        pool.query<RowDataPacket[]>(
            `SELECT pr_holiday_id, pr_holiday_name, pr_holiday_date, pr_holiday_type, COALESCE(pr_holiday_session, 'FULL_DAY') AS pr_holiday_session, pr_applicable_branch
             FROM pr_holiday_master
             WHERE pr_company_id = ? AND pr_is_active = 1
               AND pr_holiday_date >= ? AND pr_holiday_date <= ?`,
            [empCompanyId, startDate, endDate]
        ),
        pool.query<RowDataPacket[]>(
            'SELECT * FROM pr_late_penalty_rules WHERE pr_company_id = ? AND pr_is_active = 1 LIMIT 1',
            [empCompanyId]
        ).catch(() => [[] as RowDataPacket[]])
    ]);

    const salStruct = salStructRows[0];
    const fallbackRate = ruleHistory.historicalFallbackRate || Number(salStruct?.pr_ot_rate_per_hour) || 0;
    const resolvedEmpMaster = ruleHistory.empMaster ? { ...empMaster, ...ruleHistory.empMaster } : empMaster;

    await enrichPayrollAttendanceRecords({
        rows: attendanceRecords,
        defaultCompanyId: empCompanyId,
        getEmpContext: () => ({
            empKeys: [pkId, bizId],
            companyId: empCompanyId,
            empMaster: resolvedEmpMaster,
            shiftAssignments
        })
    });
    const periodResolvedRule = resolveEffectiveOvertimeRuleForDate(ruleHistory.rules, endDate, {
        empOtApplicable: resolvedEmpMaster.pr_ot_applicable,
        empOtDate: resolvedEmpMaster.pr_ot_date,
        defaultRate: fallbackRate
    });
    const empOtRate = periodResolvedRule.ratePerHour || fallbackRate;
    const isOtAssigned = periodResolvedRule.isEligible;

    const holidayMap = new Map<string, any>();
    holidays.forEach(h => {
        const isAllCompany = isHolidayAllCompany(h.pr_applicable_branch);
        if (doesHolidayApplyToDepartment(h.pr_applicable_branch, empDeptName)) {
            const normDate = normalizeDate(h.pr_holiday_date);
            if (!holidayMap.has(normDate) || !isAllCompany) {
                holidayMap.set(normDate, h);
            }
        }
    });

    const summary = computeAttendanceSummaryFromRecords({
        ...(rangeMeta?.year && rangeMeta?.month && rangeMeta?.lastDayOfMonth
            ? { year: rangeMeta.year, month: rangeMeta.month, lastDayOfMonth: rangeMeta.lastDayOfMonth }
            : { startDate, endDate }),
        empMaster: resolvedEmpMaster,
        salaryBasis,
        autoSundayWeekOff,
        isCustomHoursEnabled,
        isOtAssigned,
        otRatePerHour: empOtRate,
        otRules: periodResolvedRule.rule,
        otRulesHistory: ruleHistory.rules,
        historicalFallbackRate: fallbackRate,
        periodEndDate: endDate,
        attendanceRecords,
        allocations,
        requests,
        shiftAssignments,
        holidayMap
    });

    return {
        ...summary,
        dailyRecords: attendanceRecords,
        shiftAssignments,
        otRulesHistory: ruleHistory.rules,
        historicalFallbackRate: fallbackRate,
        empMaster: resolvedEmpMaster,
        lateRule: lateRuleRows[0] || null
    };
}

/**
 * Get attendance summary for an employee for a specific month
 */
export async function getAttendanceSummary(
    employeeId: number,
    year: number,
    month: number
): Promise<{
    totalDays: number;
    fullPresentDays?: number;
    presentDays: number;
    presentDaysUnrounded?: number;
    shiftHours?: number;
    absentDays: number;
    halfDays: number;
    weekOffDays?: number;
    paidWeekOffDays?: number;
    leaveDays: number;
    paidLeaveDays: number;
    paidLeaveDaysFromAllocation: number;
    totalWorkHours: number;
    totalOvertimeHours: number;
    otHours?: number;
    otEligibleHours?: number;
    isOtAssigned?: boolean;
    pr_ot_applicable?: string;
    otRatePerHour?: number;
    otAmount?: number;
    otMessage?: string;
    autoCLDays: number;
    lateDays: number;
    earlyExitDays: number;
    dailyLatePenaltyDeductions?: number;
    absentDates: string[];
    unpaidLeaveDates: string[];
    lateDates: string[];
    earlyExitDates: string[];
    dailyRecords?: any[];
    dailyDetails?: any[];
    shiftAssignments?: any[];
    otRulesHistory?: OvertimeRuleRecord[];
    historicalFallbackRate?: number;
    empMaster?: any;
}> {
    try {
        const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
        const lastDayOfMonth = new Date(year, month, 0).getDate();
        const endDate = `${year}-${String(month).padStart(2, '0')}-${String(lastDayOfMonth).padStart(2, '0')}`;

        return await getAttendanceSummaryForRange(employeeId, startDate, endDate, {
            year,
            month,
            lastDayOfMonth
        });
    } catch (error) {
        console.error('Error fetching attendance summary:', error);
        throw error;
    }
}

/**
 * Get paid leave details for an employee for a specific month
 * Returns array of paid leave records with date, leave type, and source
 */
export async function getPaidLeaveDetails(
    employeeId: number,
    year: number,
    month: number
): Promise<Array<{
    date: string;
    leaveTypeName: string;
    leaveTypeCode: string;
    source: 'LEAVE_REQUEST' | 'LEAVE_ALLOCATION';
    category?: string;
    isPaid: boolean;
}>> {
    try {
        const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
        const lastDayOfMonth = new Date(year, month, 0).getDate();
        const endDate = `${year}-${String(month).padStart(2, '0')}-${String(lastDayOfMonth).padStart(2, '0')}`;

        // Normalize helper (handles ISO T or space)
        const normalize = (val: any) => {
            if (!val) return '';
            if (val instanceof Date) {
                const y = val.getFullYear();
                const m = String(val.getMonth() + 1).padStart(2, '0');
                const d = String(val.getDate()).padStart(2, '0');
                return `${y}-${m}-${d}`;
            }
            return String(val).split('T')[0].split(' ')[0];
        };

        // Fetch status, allocations, and requests in parallel
        const [[attStatus], [allocations], [requests]] = await Promise.all([
            pool.query<RowDataPacket[]>(
                `SELECT pr_attendance_date, pr_status FROM pr_attendance 
                 WHERE pr_employee_id = ? AND pr_attendance_date >= ? AND pr_attendance_date <= ?`,
                [employeeId, startDate, endDate]
            ),
            pool.query<RowDataPacket[]>(
                `SELECT pr_from_date, pr_to_date, pr_leave_category, pr_is_paid 
                 FROM pr_leave_allocation 
                 WHERE pr_employee_id = ? AND pr_is_active = 1
                 AND ((pr_from_date <= ? AND pr_to_date >= ?) OR (pr_from_date >= ? AND pr_from_date <= ?))`,
                [employeeId, endDate, startDate, startDate, endDate]
            ),
            pool.query<RowDataPacket[]>(
                `SELECT LR.pr_from_date, LR.pr_to_date, LTM.pr_leave_name, LTM.pr_leave_code, LTM.pr_is_paid, LR.pr_total_days, LR.pr_leave_duration
                 FROM pr_leave_request LR
                 INNER JOIN pr_leave_type_master LTM ON LR.pr_leave_type_id = LTM.pr_leave_type_id
                 WHERE LR.pr_employee_id = ? AND LR.pr_status = 'APPROVED'
                 AND ((LR.pr_from_date <= ? AND LR.pr_to_date >= ?) OR (LR.pr_from_date >= ? AND LR.pr_from_date <= ?))`,
                [employeeId, endDate, startDate, startDate, endDate]
            )
        ]);
        const attMap = new Map();
        attStatus.forEach(r => attMap.set(normalize(r.pr_attendance_date), r.pr_status));

        const paidLeaves: any[] = [];
        const normAllocations: any[] = allocations.map(a => ({ ...a, f: normalize(a.pr_from_date), t: normalize(a.pr_to_date) }));
        const normRequests: any[] = requests.map(r => ({ ...r, f: normalize(r.pr_from_date), t: normalize(r.pr_to_date) }));

        // Loop through all days to identify which ones are paid non-working days
        for (let d = 1; d <= lastDayOfMonth; d++) {
            const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
            const status = attMap.get(dateStr) || 'MISSING';

            if (['PRESENT', 'OD', 'ON_DUTY', 'WEEK_OFF', 'WEEK-OFF', 'WEEKOFF', 'WO'].includes(String(status).toUpperCase())) continue;

            // Check request first
            const req = normRequests.find(r => dateStr >= r.f && dateStr <= r.t);
            if (req) {
                const isHalf = req.pr_leave_duration === 'Morning Half' || req.pr_leave_duration === 'Evening Half' || parseFloat(req.pr_total_days) === 0.5;
                const name = isHalf ? `${req.pr_leave_name} (Half)` : (req.pr_leave_name || 'Leave');
                paidLeaves.push({
                    date: dateStr,
                    leaveTypeName: name,
                    leaveTypeCode: req.pr_leave_code || '',
                    source: 'LEAVE_REQUEST',
                    isPaid: req.pr_is_paid === 1
                });
                continue;
            }

            // Check allocation
            const alloc = normAllocations.find(a => dateStr >= a.f && dateStr <= a.t);
            if (alloc) {
                paidLeaves.push({
                    date: dateStr,
                    leaveTypeName: alloc.pr_leave_category === 'Sunday' ? 'Sunday' : (alloc.pr_leave_category === 'Saturday' ? 'Saturday' : (alloc.pr_leave_category || 'Allocation')),
                    leaveTypeCode: alloc.pr_leave_category || '',
                    source: 'LEAVE_ALLOCATION',
                    category: alloc.pr_leave_category,
                    isPaid: alloc.pr_is_paid === 1
                });
            }
        }

        return paidLeaves.sort((a: any, b: any) => a.date.localeCompare(b.date));
    } catch (error) {
        console.error('Error fetching paid leave details:', error);
        return [];
    }
}

/**
 * Get all leave applications (requests) for an employee for a specific month
 */
export async function getLeaveApplications(
    employeeId: number,
    year: number,
    month: number
): Promise<Array<{
    from_date: string;
    to_date: string;
    total_days: number;
    status: string;
    reason: string;
    leave_type_name: string;
}>> {
    try {
        const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
        const lastDayOfMonth = new Date(year, month, 0).getDate();
        const endDate = `${year}-${String(month).padStart(2, '0')}-${String(lastDayOfMonth).padStart(2, '0')}`;

        const [leaveRequests] = await pool.query<RowDataPacket[]>(
            `SELECT 
                LR.pr_from_date as from_date,
                LR.pr_to_date as to_date,
                LR.pr_total_days as total_days,
                LR.pr_status as status,
                LR.pr_reason as reason,
                LTM.pr_leave_name as leave_type_name
            FROM pr_leave_request LR
            LEFT JOIN pr_leave_type_master LTM ON LR.pr_leave_type_id = LTM.pr_leave_type_id
            WHERE LR.pr_employee_id = ?
                AND LR.pr_from_date <= ? AND LR.pr_to_date >= ?
            ORDER BY LR.pr_from_date DESC`,
            [employeeId, endDate, startDate]
        );

        return leaveRequests as any[];
    } catch (error) {
        console.error('Error fetching leave applications:', error);
        return [];
    }
}

/**
 * Get active salary structure for an employee
 * Resolves either primary key (`pr_employee_master.id`) or business ID (`pr_employee_master.pr_employee_id`)
 * with strict company isolation, then matches `pr_salary_structure.pr_employee_id` cleanly.
 * Converts all decimal values to numbers to ensure correct calculations.
 */
export async function getActiveSalaryStructure(employeeId: number, companyId?: number): Promise<any | null> {
    try {
        const numericInputId = Number(employeeId);
        if (!Number.isFinite(numericInputId) || numericInputId <= 0) {
            return null;
        }

        const hasCompanyScope = companyId !== undefined && companyId !== null && Number.isFinite(Number(companyId)) && Number(companyId) > 0;
        const empParams: any[] = [numericInputId, numericInputId];
        if (hasCompanyScope) {
            empParams.push(Number(companyId));
        }
        empParams.push(numericInputId);

        // 1. Resolve canonical employee record from pr_employee_master (supports id or pr_employee_id)
        const [empRows] = await pool.query<RowDataPacket[]>(
            `SELECT id, pr_employee_id, pr_company_id, pr_is_active, pr_employment_status
             FROM pr_employee_master
             WHERE (id = ? OR pr_employee_id = ?)
               ${hasCompanyScope ? 'AND pr_company_id = ?' : ''}
             ORDER BY
               (id = ?) DESC,
               (pr_is_active = 1 AND pr_employment_status = 'ACTIVE') DESC,
               id ASC`,
            empParams
        );

        if (empRows.length === 0) {
            return null;
        }

        // Exact PK match (`e.id`) is globally unique across companies; prefer it if present.
        let resolvedEmp = empRows.find((r) => Number(r.id) === numericInputId) || null;

        if (!resolvedEmp) {
            const activeMatches = empRows.filter(
                (r) => Number(r.pr_is_active) === 1 && String(r.pr_employment_status || '').toUpperCase() === 'ACTIVE'
            );
            const candidates = activeMatches.length > 0 ? activeMatches : empRows;
            const distinctCompanies = new Set(candidates.map((r) => Number(r.pr_company_id)));

            if (distinctCompanies.size > 1) {
                console.warn(
                    `[SalaryStructure] Ambiguous employeeId=${numericInputId} matched multiple companies (${Array.from(distinctCompanies).join(', ')}) without companyId.`
                );
                throw new Error(
                    `Ambiguous employee ID ${numericInputId}: matches employees in multiple companies. Company context is required.`
                );
            }

            if (candidates.length > 1) {
                console.warn(
                    `[SalaryStructure] Multiple employee rows matched business pr_employee_id=${numericInputId} in company ${candidates[0].pr_company_id}; using id=${candidates[0].id}.`
                );
            }

            resolvedEmp = candidates[0];
        }

        const resolvedPkId = Number(resolvedEmp.id);
        const resolvedCompanyId = Number(resolvedEmp.pr_company_id);
        const resolvedBusinessEmpId =
            resolvedEmp.pr_employee_id !== null && resolvedEmp.pr_employee_id !== undefined && Number(resolvedEmp.pr_employee_id) > 0
                ? Number(resolvedEmp.pr_employee_id)
                : resolvedPkId;

        // 2. Match active salary structure using the employee's canonical pr_employee_id and company
        const [rows] = await pool.query<RowDataPacket[]>(
            `SELECT ss.*
             FROM pr_salary_structure ss
             INNER JOIN pr_employee_master e
               ON ${sqlEmployeeJoinOn('ss', 'e', { preference: 'business_first' })}
             WHERE e.id = ?
               AND e.pr_company_id = ?
               AND (ss.pr_company_id = ? OR ss.pr_company_id IS NULL)
               AND ss.pr_is_active = 1
             ORDER BY
               (ss.pr_employee_id = ?) DESC,
               ss.pr_effective_from DESC,
               ss.pr_salary_structure_id DESC
             LIMIT 1`,
            [resolvedPkId, resolvedCompanyId, resolvedCompanyId, resolvedBusinessEmpId]
        );

        if (rows.length === 0) {
            return null;
        }

        const row = rows[0];

        const deductionBasis = row.pr_deduction_basis || 'TOTAL_SALARY';
        const isTotalSalary = deductionBasis === 'TOTAL_SALARY';

        // Convert all decimal/numeric fields to numbers (MySQL returns DECIMAL as strings)
        return {
            ...row,
            pr_salary_structure_id: parseInt(row.pr_salary_structure_id) || 0,
            pr_employee_id: parseInt(row.pr_employee_id) || 0,
            pr_ctc_annual: parseFloat(row.pr_ctc_annual) || 0,
            pr_ctc_monthly: parseFloat(row.pr_ctc_monthly) || 0,
            pr_total_ctc: row.pr_total_ctc ? parseFloat(row.pr_total_ctc) : null,
            pr_basic_percent: parseFloat(row.pr_basic_percent) || 0,
            pr_hra_percent: parseFloat(row.pr_hra_percent) || 0,
            pr_conveyance_percent: parseFloat(row.pr_conveyance_percent) || 0,
            pr_medical_percent: parseFloat(row.pr_medical_percent ?? row.pr_lta_percent) || 0,
            pr_da_percent: parseFloat(row.pr_da_percent) || 0,
            pr_lta_percent: parseFloat(row.pr_lta_percent) || 0,
            pr_other_allowance_percent: parseFloat(row.pr_other_allowance_percent) || 0,
            pr_special_allowance_percent: parseFloat(row.pr_special_allowance_percent) || 0,
            pr_components_config: row.pr_components_config || null,
            pr_bonus_percent: parseFloat(row.pr_bonus_percent) || 0,
            pr_deduction_basis: deductionBasis,
            pr_pf_percent: parseFloat(row.pr_pf_percent) || 0,
            pr_pf_amount: parseFloat(row.pr_pf_amount) || 0,
            pr_pf_include_attendance: isTotalSalary ? 0 : (row.pr_pf_include_attendance !== undefined && row.pr_pf_include_attendance !== null ? parseInt(row.pr_pf_include_attendance) : 1),
            pr_esi_percent: parseFloat(row.pr_esi_percent) || 0,
            pr_esi_include_attendance: isTotalSalary ? 0 : (row.pr_esi_include_attendance !== undefined && row.pr_esi_include_attendance !== null ? parseInt(row.pr_esi_include_attendance) : 1),
            pr_has_components_division: row.pr_has_components_division !== undefined && row.pr_has_components_division !== null ? parseInt(row.pr_has_components_division) : 1,
            pr_daily_rate: row.pr_daily_rate ? parseFloat(row.pr_daily_rate) : null,
            pr_hourly_rate: row.pr_hourly_rate ? parseFloat(row.pr_hourly_rate) : null,
            pr_weekly_rate: row.pr_weekly_rate ? parseFloat(row.pr_weekly_rate) : null,
            pr_professional_tax: parseFloat(row.pr_professional_tax) || 0,
            pr_split_amount: 0,
            pr_split_amount_1: 0,
            pr_split_amount_2: 0,
            pr_remaining_amount: 0,
            pr_is_active: row.pr_is_active === 1 || row.pr_is_active === true
        };
    } catch (error) {
        console.error('Error fetching salary structure:', error);
        throw error;
    }
}

/**
 * Fetch full OT rule history and historical fallback rate for an employee
 */
export async function getEmployeeOvertimeRuleHistory(
    companyId: number | null | undefined,
    employeeId: number | string,
    preloadedEmpRecord?: any
): Promise<{
    rules: OvertimeRuleRecord[];
    empMaster: any;
    historicalFallbackRate: number;
}> {
    let empRecord = preloadedEmpRecord || null;
    if (!empRecord) {
        const [empRows] = await pool.query<RowDataPacket[]>(
            `SELECT id, pr_employee_id, pr_company_id, pr_ot_applicable,
                    pr_enable_custom_hours_salary,
                    DATE_FORMAT(pr_ot_date, '%Y-%m-%d') as pr_ot_date_str
             FROM pr_employee_master
             WHERE id = ? OR pr_employee_id = ?
             LIMIT 1`,
            [employeeId, employeeId]
        );
        empRecord = empRows?.[0] || null;
    }
    const pkId = empRecord?.id ?? employeeId;
    const businessEmpId = empRecord?.pr_employee_id ?? employeeId;
    const effectiveCompanyId = companyId || empRecord?.pr_company_id || null;

    const ruleParams: any[] = [pkId, businessEmpId];
    let ruleQuery = `
        SELECT *,
               DATE_FORMAT(pr_ot_date, '%Y-%m-%d') as pr_ot_date_str,
               DATE_FORMAT(pr_created_at, '%Y-%m-%d') as pr_created_at_str
        FROM pr_overtime_rules
        WHERE pr_attendance_id IS NULL
           AND (
            (pr_employee_id = ? OR pr_employee_id = ?)
            ${effectiveCompanyId ? 'OR (pr_employee_id IS NULL AND pr_company_id = ?)' : ''}
          )
    `;
    if (effectiveCompanyId) {
        ruleParams.push(effectiveCompanyId);
    }
    ruleQuery += ` ORDER BY CASE WHEN pr_employee_id IS NOT NULL THEN 0 ELSE 1 END ASC, CASE WHEN pr_ot_date IS NOT NULL THEN 0 ELSE 1 END ASC, COALESCE(DATE(pr_ot_date), DATE(pr_created_at)) DESC, pr_ot_rule_id DESC`;

    const [ruleRows] = await pool.query<RowDataPacket[]>(ruleQuery, ruleParams);

    // Inactive rules (pr_is_active = 0) are strictly for history view reference only and never supply fallback rates.
    const activeRuleRows = ruleRows.filter((r) => Number(r.pr_is_active) !== 0);
    let historicalFallbackRate = 0;
    const rateRule = activeRuleRows.find((r) => parseFloat(String(r.pr_ot_rate_per_hour || 0)) > 0);
    if (rateRule) {
        historicalFallbackRate = parseFloat(String(rateRule.pr_ot_rate_per_hour));
    }

    if (historicalFallbackRate <= 0 && activeRuleRows.length === 0) {
        const [salResult] = await Promise.all([
            pool.query<RowDataPacket[]>(
                `SELECT pr_ot_rate_per_hour, pr_hourly_rate
                 FROM pr_salary_structure
                 WHERE (pr_employee_id = ? OR pr_employee_id = ?)
                   AND pr_is_active = 1
                   AND (pr_ot_applicable IS NULL OR UPPER(pr_ot_applicable) = 'YES')
                 ORDER BY pr_effective_from DESC, pr_salary_structure_id DESC
                 LIMIT 1`,
                [pkId, businessEmpId]
            ).catch(() => [[] as RowDataPacket[]])
        ]);

        const salRows = salResult[0] || [];
        if (salRows.length > 0) {
            const salRate = parseFloat(String(salRows[0].pr_ot_rate_per_hour || 0));
            if (!isNaN(salRate) && salRate > 0) {
                historicalFallbackRate = salRate;
            }
        }
    }

    return {
        rules: ruleRows as OvertimeRuleRecord[],
        empMaster: empRecord ? { ...empRecord, pr_ot_date: empRecord.pr_ot_date_str ?? empRecord.pr_ot_date } : null,
        historicalFallbackRate
    };
}

export function resolveOtRuleFromHistory(
    ruleHistory: { rules: OvertimeRuleRecord[]; empMaster: any; historicalFallbackRate: number },
    targetDate?: string | Date | null
): any | null {
    const resolved = resolveEffectiveOvertimeRuleForDate(ruleHistory.rules, targetDate || new Date(), {
        empOtApplicable: ruleHistory.empMaster?.pr_ot_applicable,
        empOtDate: ruleHistory.empMaster?.pr_ot_date,
        defaultRate: ruleHistory.historicalFallbackRate
    });

    if (!resolved.isEligible) {
        return null;
    }
    if (resolved.rule) {
        return resolved.rule;
    }
    if (ruleHistory.historicalFallbackRate > 0) {
        return {
            pr_ot_applicable: 'YES',
            pr_ot_rate_per_hour: ruleHistory.historicalFallbackRate,
            pr_min_working_hours: null,
            pr_max_ot_hours: null,
            pr_ot_interval_minutes: null,
            pr_include_pre_shift_ot: 0
        };
    }
    return null;
}

/**
 * Fetch active shift assignments for an employee across a date range [startDate, endDate],
 * including optional recurring short-day columns with schema fallback.
 */
export async function getEmployeeShiftAssignments(
    employeeId: number | string,
    startDate: string,
    endDate: string,
    altEmployeeId?: number | string | null
): Promise<any[]> {
    const idA = employeeId;
    const idB = altEmployeeId ?? employeeId;
    const shiftSql = `SELECT sa.pr_employee_id, sa.pr_from_date, sa.pr_to_date, s.pr_start_time, s.pr_end_time, s.pr_grace_out_minutes, s.pr_is_night_shift,
                s.pr_is_saturday_short_day, s.pr_short_days, s.pr_saturday_start_time, s.pr_saturday_end_time, s.pr_saturday_grace_out_minutes, s.pr_saturday_full_day_hours
         FROM pr_shift_assignment sa
         INNER JOIN pr_shift_master s ON sa.pr_shift_id = s.pr_shift_id
         WHERE (sa.pr_employee_id = ? OR sa.pr_employee_id = ?) AND sa.pr_is_active = 1 AND s.pr_is_active = 1
         AND sa.pr_from_date <= ? AND sa.pr_to_date >= ?`;
    try {
        const [res] = await pool.query<RowDataPacket[]>(shiftSql, [idA, idB, endDate, startDate]);
        return res;
    } catch (err: any) {
        if (err?.code === 'ER_BAD_FIELD_ERROR' || err?.errno === 1054) {
            const [res] = await pool.query<RowDataPacket[]>(
                shiftSql
                    .replace('s.pr_short_days,', '')
                    .replace('s.pr_saturday_grace_out_minutes,', '')
                    .replace('s.pr_saturday_full_day_hours', 'NULL as pr_saturday_full_day_hours'),
                [idA, idB, endDate, startDate]
            );
            return res;
        }
        throw err;
    }
}

/**
 * Get overtime rules for a company/employee (optionally resolved for a specific date YYYY-MM-DD)
 * Priority: Employee-specific rule > Company-wide rule
 */
export async function getOvertimeRules(
    companyId: number,
    employeeId?: number,
    targetDate?: string | Date | null
): Promise<any | null> {
    try {
        if (employeeId) {
            const { rules, empMaster, historicalFallbackRate } = await getEmployeeOvertimeRuleHistory(companyId, employeeId);
            const resolved = resolveEffectiveOvertimeRuleForDate(rules, targetDate || new Date(), {
                empOtApplicable: empMaster?.pr_ot_applicable,
                empOtDate: empMaster?.pr_ot_date,
                defaultRate: historicalFallbackRate
            });

            if (!resolved.isEligible) {
                return null;
            }
            if (resolved.rule) {
                return resolved.rule;
            }
            if (historicalFallbackRate > 0) {
                return {
                    pr_ot_applicable: 'YES',
                    pr_ot_rate_per_hour: historicalFallbackRate,
                    pr_min_working_hours: null,
                    pr_max_ot_hours: null,
                    pr_ot_interval_minutes: null,
                    pr_include_pre_shift_ot: 0
                };
            }
            return null;
        }

        // Fallback to company-wide rule ONLY when employeeId is NOT specified
        const [companyRows] = await pool.query<RowDataPacket[]>(
            `SELECT *,
                    DATE_FORMAT(pr_ot_date, '%Y-%m-%d') as pr_ot_date_str,
                    DATE_FORMAT(pr_created_at, '%Y-%m-%d') as pr_created_at_str
             FROM pr_overtime_rules
             WHERE pr_company_id = ? AND pr_employee_id IS NULL AND pr_attendance_id IS NULL
             ORDER BY CASE WHEN pr_ot_date IS NOT NULL THEN 0 ELSE 1 END ASC, COALESCE(DATE(pr_ot_date), DATE(pr_created_at)) DESC, pr_ot_rule_id DESC`,
            [companyId]
        );

        if (companyRows.length === 0) return null;
        if (targetDate) {
            const resolved = resolveEffectiveOvertimeRuleForDate(companyRows as OvertimeRuleRecord[], targetDate);
            return resolved.isEligible ? resolved.rule : null;
        }
        return companyRows[0];
    } catch (error) {
        console.error('Error fetching overtime rules:', error);
        throw error;
    }
}

/**
 * Get employee company ID
 */
export async function getEmployeeCompanyId(employeeId: number): Promise<number | null> {
    try {
        const [rows] = await pool.query<RowDataPacket[]>(
            `SELECT pr_company_id FROM pr_employee_master WHERE id = ? AND pr_is_active = 1 AND pr_employment_status = 'ACTIVE'`,
            [employeeId]
        );

        return rows.length > 0 ? rows[0].pr_company_id : null;
    } catch (error) {
        console.error('Error fetching employee company ID:', error);
        throw error;
    }
}

/**
 * Get the total number of days in a specific month
 * This is used for salary calculation - using actual calendar days in the month
 */
export function getDaysInMonth(year: number, month: number): number {
    // month is 1-indexed (1 = January, 12 = December)
    // new Date(year, month, 0) gives the last day of the previous month
    // So new Date(2026, 12, 0) gives December 31, 2026 (31 days)
    return new Date(year, month, 0).getDate();
}

/**
 * Get company working days per month
 * Returns the configured working days from company master (required field)
 * @deprecated Use getDaysInMonth() for salary calculations instead
 */
export async function getCompanyWorkingDays(companyId: number): Promise<number> {
    try {
        const [rows] = await pool.query<RowDataPacket[]>(
            `SELECT pr_working_days_per_month FROM pr_company_master WHERE pr_company_id = ?`,
            [companyId]
        );

        if (rows.length === 0) {
            throw new Error(`Company with ID ${companyId} not found`);
        }

        const workingDays = rows[0].pr_working_days_per_month;

        if (workingDays === null || workingDays === undefined) {
            throw new Error(`Company working days per month (pr_working_days_per_month) is not configured for company ID ${companyId}. Please set it in company master.`);
        }

        const workingDaysInt = parseInt(workingDays.toString());

        if (isNaN(workingDaysInt) || workingDaysInt <= 0) {
            throw new Error(`Invalid working days per month value (${workingDays}) for company ID ${companyId}. Must be a positive number.`);
        }

        return workingDaysInt;
    } catch (error: any) {
        console.error('Error fetching company working days:', error);
        if (error.message && error.message.includes('not configured') || error.message.includes('Invalid working days')) {
            throw error; // Re-throw configuration errors
        }
        throw new Error(`Failed to fetch working days for company ID ${companyId}: ${error.message}`);
    }
}

/**
 * Get total incentive amount for an employee for a specific month
 */
export async function getIncentiveAmount(
    employeeId: number,
    payrollMonth: string
): Promise<number> {
    try {
        const [rows] = await pool.query<RowDataPacket[]>(
            `SELECT COALESCE(SUM(pr_incentive_amount), 0) as total_incentive
             FROM pr_incentive
             WHERE pr_employee_id = ? 
             AND pr_incentive_month = ?
             AND pr_status = 'APPROVED'`,
            [employeeId, payrollMonth]
        );

        const total = parseFloat(rows[0]?.total_incentive || '0') || 0;
        // Round to 2 decimal places to avoid floating point precision issues
        return Math.round(total * 100) / 100;
    } catch (error) {
        console.error('Error fetching incentive amount:', error);
        return 0; // Return 0 if error occurs
    }
}

/**
 * Calculate payroll for an employee
 */
export async function calculatePayroll(
    employeeId: number,
    year: number,
    month: number,
    includeOT: boolean = true,
    includeAdvanceGiven: boolean = true,
    includeAdvanceDeduction: boolean = true
): Promise<PayrollCalculationData | null> {
    try {
        const payrollMonth = `${year}-${String(month).padStart(2, '0')}`;

        // Run all independent fetches in parallel (reduces ~15 sequential RTTs to ~2 RTTs)
        const [
            salaryStructure,
            attendance,
            incentiveAmount,
            customDeductionAmount,
            advDedResult,
            advPayResult,
            splitHistoryResult
        ] = await Promise.all([
            getActiveSalaryStructure(employeeId),
            getAttendanceSummary(employeeId, year, month),
            getIncentiveAmount(employeeId, payrollMonth),
            getTotalDeductionAmount(employeeId, payrollMonth),
            includeAdvanceDeduction
                ? pool.query<RowDataPacket[]>(
                    `SELECT 
                       COALESCE(SUM(CASE WHEN UPPER(COALESCE(ad.pr_advance_type, '')) LIKE '%MESS%' THEN ad.pr_amount ELSE 0 END), 0) as total_mess_ded,
                       COALESCE(SUM(CASE WHEN UPPER(COALESCE(ad.pr_advance_type, '')) NOT LIKE '%MESS%' THEN ad.pr_amount ELSE 0 END), 0) as total_adv_ded
                     FROM pr_advance_deductions ad
                     INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('ad', 'e', { preference: 'pk_first', castAsChar: true })}
                     WHERE (e.id = ? OR e.pr_employee_id = ?)
                    AND DATE_FORMAT(COALESCE(ad.pr_from_date, ad.pr_created_at), '%Y-%m') = ?`,
                    [employeeId, employeeId, payrollMonth]
                ).catch((e) => {
                    console.error('Error fetching advance deductions:', e);
                    return [[] as RowDataPacket[]];
                })
                : Promise.resolve([[] as RowDataPacket[]]),
            includeAdvanceGiven
                ? pool.query<RowDataPacket[]>(
                    `SELECT COALESCE(SUM(pr_amount), 0) as total_adv_pay
                     FROM pr_advance_payments
                     WHERE pr_employee_id = ?
                     AND DATE_FORMAT(pr_date_given, '%Y-%m') = ?`,
                    [employeeId, payrollMonth]
                ).catch((e) => {
                    console.error('Error fetching advance payments:', e);
                    return [[] as RowDataPacket[]];
                })
                : Promise.resolve([[] as RowDataPacket[]]),
            pool.query<RowDataPacket[]>(
                `SELECT pr_split_1_percent, pr_split_2_percent 
                 FROM payroll_split_history 
                 WHERE pr_employee_id = ? 
                 ORDER BY (pr_payroll_month = ?) DESC, pr_payroll_month DESC, id DESC LIMIT 1`,
                [employeeId, payrollMonth]
            ).catch(() => [[] as RowDataPacket[]])
        ]);

        if (!salaryStructure) {
            throw new Error('No active salary structure found for employee');
        }

        const attEmp = (attendance as any).empMaster;
        const companyId = (attEmp && attEmp.pr_is_active === 1 && attEmp.pr_employment_status === 'ACTIVE' && attEmp.pr_company_id)
            ? Number(attEmp.pr_company_id)
            : await getEmployeeCompanyId(employeeId);
        if (!companyId) {
            throw new Error('Employee company not found');
        }

        const advDedRows = (advDedResult as any)?.[0] || [];
        const messDeductionAmount = includeAdvanceDeduction ? parseFloat(advDedRows[0]?.total_mess_ded || '0') : 0;
        const advanceDeductionAmount = includeAdvanceDeduction ? parseFloat(advDedRows[0]?.total_adv_ded || '0') : 0;

        const advPayRows = (advPayResult as any)?.[0] || [];
        const advancePaymentAmount = includeAdvanceGiven ? parseFloat(advPayRows[0]?.total_adv_pay || '0') : 0;

        // Reuse date-aware overtime rule history & company config already loaded by getAttendanceSummary
        const monthEndDate = `${year}-${String(month).padStart(2, '0')}-${String(getDaysInMonth(year, month)).padStart(2, '0')}`;
        const otRuleHistory = (attendance as any).otRulesHistory
            ? {
                rules: (attendance as any).otRulesHistory as OvertimeRuleRecord[],
                empMaster: attEmp,
                historicalFallbackRate: Number((attendance as any).historicalFallbackRate || 0)
            }
            : await getEmployeeOvertimeRuleHistory(companyId, employeeId);
        const otRules = resolveOtRuleFromHistory(otRuleHistory, monthEndDate);

        // Company configuration for salary calculation basis (reusing empMaster from attendance when available)
        let standardWorkingDaysPerMonth = 26;
        let salaryBasis = 'calendar_days';
        let netPayableRounding = normalizeNetPayableRounding(attEmp?.pr_net_payable_rounding);
        let companyEsiLimit: unknown = attEmp?.pr_esi_limit;
        let companyEsiEmployerPercent: unknown = attEmp?.pr_esi_employer_percent;
        if (attEmp && attEmp.pr_salary_calculation_basis !== undefined) {
            salaryBasis = attEmp.pr_salary_calculation_basis || 'calendar_days';
            if (salaryBasis === 'working_days') {
                standardWorkingDaysPerMonth = attEmp.pr_working_days_per_month || 26;
            } else {
                standardWorkingDaysPerMonth = getDaysInMonth(year, month);
            }
        } else {
            try {
                await ensureCompanyRoundingCol(pool);
                const [companyConfig] = await pool.query<RowDataPacket[]>(
                    'SELECT pr_working_days_per_month, pr_salary_calculation_basis, pr_net_payable_rounding, pr_esi_limit, pr_esi_employer_percent FROM pr_company_master WHERE pr_company_id = ?',
                    [companyId]
                );
                companyEsiLimit = companyConfig[0]?.pr_esi_limit;
                companyEsiEmployerPercent = companyConfig[0]?.pr_esi_employer_percent;
                salaryBasis = companyConfig[0]?.pr_salary_calculation_basis || 'calendar_days';
                netPayableRounding = normalizeNetPayableRounding(companyConfig[0]?.pr_net_payable_rounding);
                if (salaryBasis === 'working_days') {
                    standardWorkingDaysPerMonth = companyConfig[0]?.pr_working_days_per_month || 26;
                } else {
                    standardWorkingDaysPerMonth = getDaysInMonth(year, month);
                }
            } catch (e) {
                console.error('Error fetching company salary basis settings, falling back to calendar days:', e);
                standardWorkingDaysPerMonth = getDaysInMonth(year, month);
            }
        }

        // Calculate working days based on company salary calculation basis
        const totalWorkingDays = salaryBasis === 'working_days'
            ? (standardWorkingDaysPerMonth || 26)
            : attendance.totalDays;

        // Present Days include: Actual Present (including 0.5 for half days) + Paid Leaves
        // Note: Unpaid leaves from pr_leave_allocation are NOT included here - they become LOP days
        let presentDays = (attendance as any).presentDaysUnrounded !== undefined
            ? (attendance as any).presentDaysUnrounded
            : Math.round((attendance.presentDays + attendance.paidLeaveDays) * 100) / 100;

        // Calculate unpaid leave days (LEAVE status but is_paid = 0 in pr_leave_allocation)
        const unpaidLeaveDays = Math.max(0, attendance.leaveDays - (attendance.paidLeaveDaysFromAllocation || 0));

        // LOP Days is simply the remaining days in the month that were not paid
        let lopDays = Math.round(Math.max(0, totalWorkingDays - presentDays) * 100) / 100;
        let latePenaltyDays = 0;
        let penaltyDetails: string[] = [];

        // --- LATE PENALTY LOGIC ---
        // Reuse late penalty rule from attendance if loaded for this company, else query
        try {
            let lateRule = (attEmp?.pr_company_id === companyId && (attendance as any).lateRule !== undefined)
                ? (attendance as any).lateRule
                : null;
            if ((attendance as any).lateRule === undefined || attEmp?.pr_company_id !== companyId) {
                const [lateRules] = await pool.query<RowDataPacket[]>(
                    'SELECT * FROM pr_late_penalty_rules WHERE pr_company_id = ? AND pr_is_active = 1 LIMIT 1',
                    [companyId]
                );
                lateRule = lateRules[0] || null;
            }

            const resolvedPenalty = resolvePayrollLatePenaltySummary({
                lateRule,
                lateCount: attendance.lateDays || 0,
                earlyExitCount: attendance.earlyExitDays || 0,
                dailyLatePenaltyDeductions: (attendance as any).dailyLatePenaltyDeductions || 0,
                hasEvaluatedPenaltyTracking: Boolean((attendance as any).hasEvaluatedPenaltyTracking),
                lateDates: attendance.lateDates || [],
                earlyExitDates: attendance.earlyExitDates || [],
            });
            latePenaltyDays = resolvedPenalty.latePenaltyDays;
            if (resolvedPenalty.additionalDeduction > 0) {
                lopDays += resolvedPenalty.additionalDeduction;
                presentDays = Math.max(0, Math.round((presentDays - resolvedPenalty.additionalDeduction) * 100) / 100);
            }
            penaltyDetails.push(...resolvedPenalty.penaltyDetails);
        } catch (e) {
            console.error('Error calculating late penalty:', e);
        }

        // If no attendance records, return null (can't calculate payroll)
        if (totalWorkingDays === 0) {
            throw new Error('No attendance records found for this month. Cannot calculate payroll.');
        }

        // Calculate salary components based on FULL CTC (like salary structure calculator)
        // Components should be calculated first, then attendance adjustment applied later
        // Ensure all values are numbers (convert from string if needed)
        const ctcMonthly = typeof salaryStructure.pr_ctc_monthly === 'string'
            ? parseFloat(salaryStructure.pr_ctc_monthly)
            : (salaryStructure.pr_ctc_monthly || 0);
        const basicPercent = typeof salaryStructure.pr_basic_percent === 'string'
            ? parseFloat(salaryStructure.pr_basic_percent)
            : (salaryStructure.pr_basic_percent || 0);
        const hraPercent = typeof salaryStructure.pr_hra_percent === 'string'
            ? parseFloat(salaryStructure.pr_hra_percent)
            : (salaryStructure.pr_hra_percent || 0);
        const conveyancePercent = typeof (salaryStructure as any).pr_conveyance_percent === 'string'
            ? parseFloat((salaryStructure as any).pr_conveyance_percent)
            : ((salaryStructure as any).pr_conveyance_percent ?? parseFloat(salaryStructure.pr_da_percent as any) ?? 5);
        const medicalPercent = typeof (salaryStructure as any).pr_medical_percent === 'string'
            ? parseFloat((salaryStructure as any).pr_medical_percent)
            : ((salaryStructure as any).pr_medical_percent ?? parseFloat(salaryStructure.pr_lta_percent as any) ?? 5);
        const daPercent = conveyancePercent;
        const ltaPercent = medicalPercent;
        const specialAllowancePercent = typeof salaryStructure.pr_special_allowance_percent === 'string'
            ? parseFloat(salaryStructure.pr_special_allowance_percent)
            : (salaryStructure.pr_special_allowance_percent || 0);
        const bonusPercent = typeof salaryStructure.pr_bonus_percent === 'string'
            ? parseFloat(salaryStructure.pr_bonus_percent)
            : (salaryStructure.pr_bonus_percent || 0);

        // Effective Monthly Gross
        const effectiveMonthlyGross = ctcMonthly;
        const hasComponentsDivision = (salaryStructure as any).pr_has_components_division !== 0;

        // Calculate overall per-day gross rate first and round to 2 decimals
        const dailyGrossRateVal = Math.round((effectiveMonthlyGross / standardWorkingDaysPerMonth) * 100) / 100;

        let monthlyBasicSalary = 0;
        let monthlyHra = 0;
        let monthlyConveyance = 0;
        let monthlyMedical = 0;
        let monthlyDa = 0;
        let monthlyLta = 0;
        let monthlyOtherAllowance = 0;
        let monthlySpecialAllowance = 0;
        let monthlyBonus = 0;

        let perDayBasic = 0;
        let perDayHra = 0;
        let perDayConveyance = 0;
        let perDayMedical = 0;
        let perDayDa = 0;
        let perDayLta = 0;
        let perDayOtherAllowance = 0;
        let perDaySpecialAllowance = 0;
        let perDayBonus = 0;

        let basicSalary = 0;
        let hra = 0;
        let conveyance = 0;
        let medical = 0;
        let da = 0;
        let lta = 0;
        let otherAllowance = 0;
        let specialAllowance = 0;
        let bonus = 0;

        if (!hasComponentsDivision) {
            // Flat Wage: 100% of earned salary is Basic Salary (no components division)
            monthlyBasicSalary = effectiveMonthlyGross;
            perDayBasic = dailyGrossRateVal;
            basicSalary = Math.round(perDayBasic * presentDays * 100) / 100;
        } else {
            const parsedStructCfg = parseCompanySalaryComponentsConfig((salaryStructure as any).pr_components_config);
            const activeStructCfg = parsedStructCfg || buildConfigFromLegacySalaryRow(salaryStructure);
            const dynMonthly = calculateDynamicSalaryComponents({
                grossMonthly: effectiveMonthlyGross,
                config: activeStructCfg,
                legacyConveyanceCap: !parsedStructCfg,
            });
            monthlyBasicSalary = dynMonthly.amounts.basic;
            monthlyDa = dynMonthly.amounts.da;
            monthlyHra = dynMonthly.amounts.hra;
            monthlyConveyance = dynMonthly.amounts.conveyance;
            monthlyMedical = dynMonthly.amounts.medical;
            monthlyLta = parsedStructCfg ? dynMonthly.amounts.lta : monthlyMedical;
            monthlyOtherAllowance = dynMonthly.amounts.otherAllowance;
            monthlySpecialAllowance = dynMonthly.amounts.specialAllowance;
            monthlyBonus = 0;

            // Calculate component per-day rates proportionally from dailyGrossRateVal
            const ratio = effectiveMonthlyGross > 0 ? (dailyGrossRateVal / effectiveMonthlyGross) : 0;
            perDayBasic = Math.round((monthlyBasicSalary * ratio) * 100) / 100;
            perDayDa = Math.round((monthlyDa * ratio) * 100) / 100;
            perDayHra = Math.round((monthlyHra * ratio) * 100) / 100;
            perDayConveyance = Math.round((monthlyConveyance * ratio) * 100) / 100;
            perDayMedical = Math.round((monthlyMedical * ratio) * 100) / 100;
            perDayLta = parsedStructCfg ? Math.round((monthlyLta * ratio) * 100) / 100 : perDayMedical;
            perDayOtherAllowance = Math.round((monthlyOtherAllowance * ratio) * 100) / 100;
            perDaySpecialAllowance = Math.max(
                0,
                Math.round((dailyGrossRateVal - (perDayBasic + perDayDa + perDayHra + perDayConveyance + perDayMedical + (parsedStructCfg ? perDayLta : 0) + perDayOtherAllowance)) * 100) / 100
            );
            perDayBonus = 0;

            // Adjust rounding discrepancy in the component per-day rates to match dailyGrossRateVal exactly
            const dailySum = perDayBasic + perDayDa + perDayHra + perDayConveyance + perDayMedical + (parsedStructCfg ? perDayLta : 0) + perDayOtherAllowance + perDaySpecialAllowance;
            const roundingDiff = Math.round((dailyGrossRateVal - dailySum) * 100) / 100;
            if (roundingDiff !== 0) {
                perDayBasic = Math.round((perDayBasic + roundingDiff) * 100) / 100;
            }

            // Calculate actual salary based on present days worked
            basicSalary = perDayBasic * presentDays;
            da = perDayDa * presentDays;
            hra = perDayHra * presentDays;
            conveyance = perDayConveyance * presentDays;
            medical = perDayMedical * presentDays;
            lta = parsedStructCfg ? (perDayLta * presentDays) : medical;
            otherAllowance = perDayOtherAllowance * presentDays;
            specialAllowance = perDaySpecialAllowance * presentDays;
            bonus = 0;
        }

        // Gross Salary (before OT) - already calculated based on present days
        const hasExplicitStructCfg = Boolean(parseCompanySalaryComponentsConfig((salaryStructure as any).pr_components_config));
        const grossSalaryBeforeOT = basicSalary + da + hra + conveyance + medical + (hasExplicitStructCfg ? lta : 0) + otherAllowance + specialAllowance;

        // Calculate overtime amount based on actual OT hours worked
        // Apply OT rules: min working hours and max OT hours limits
        let otAmount = 0;
        let otRatePerHour = 0;
        let otCalculationMethod = 'default';
        let eligibleOTHours = 0;
        let otTotalHours = attendance.totalOvertimeHours;
        let otMessage = '';
        let appliedRates: number[] = [];
        let hasSplitRates = false;

        // Verify if OT is applicable for this employee (reuse attendance result or rule history)
        let isEmpOtGiven = (attendance.pr_ot_applicable || 'NO') === 'YES' || attendance.isOtAssigned === true;

        if (includeOT) {
            const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
            const lastDayOfMonth = new Date(year, month, 0).getDate();
            const endDate = `${year}-${String(month).padStart(2, '0')}-${String(lastDayOfMonth).padStart(2, '0')}`;

            // Reuse per-day attendance from summary if present, otherwise fetch stored OT
            let otDays: RowDataPacket[];
            if ((attendance as any).dailyRecords && (attendance as any).dailyRecords.length > 0) {
                otDays = (attendance as any).dailyRecords;
            } else {
                const [fallbackRows] = await pool.query<RowDataPacket[]>(
                    `SELECT a.pr_attendance_id, a.pr_employee_id, a.pr_company_id,
                            a.pr_attendance_date, a.pr_check_in, a.pr_check_out, a.pr_work_hours,
                            a.pr_full_day_hours, a.pr_status, a.pr_attendance_detail,
                            a.pr_punch_records, a.pr_created_by, a.pr_updated_by,
                            COALESCE(a.pr_overtime_hours, 0) AS pr_overtime_hours
                     FROM pr_attendance a
                     WHERE (a.pr_employee_id = ? OR a.pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1))
                     AND a.pr_attendance_date >= ?
                     AND a.pr_attendance_date <= ?`,
                    [employeeId, employeeId, startDate, endDate]
                );
                await enrichPayrollAttendanceRecords({
                    rows: fallbackRows,
                    defaultCompanyId: companyId,
                    getEmpContext: () => ({
                        empKeys: [attEmp?.id ?? employeeId, attEmp?.pr_employee_id],
                        companyId,
                        empMaster: attEmp,
                        shiftAssignments: (attendance as any).shiftAssignments
                    })
                });
                otDays = fallbackRows;
            }

            let customRate = 0;
            if (otRules && otRules.pr_ot_rate_per_hour !== null && otRules.pr_ot_rate_per_hour !== undefined) {
                customRate = typeof otRules.pr_ot_rate_per_hour === 'string'
                    ? parseFloat(otRules.pr_ot_rate_per_hour)
                    : Number(otRules.pr_ot_rate_per_hour);
            }
            if (isNaN(customRate) || customRate <= 0) {
                customRate = otRuleHistory.historicalFallbackRate || await getEmployeeOtRatePerHour(employeeId);
            }

            const otEmpMaster = attEmp ? { ...otRuleHistory.empMaster, ...attEmp } : otRuleHistory.empMaster;
            const resolvedFullDayHours = resolveEffectiveFullDayHours({
                empMaster: otEmpMaster,
                companyFullDayHours: otEmpMaster?.company_full_day_hours
            });

            const otCalcRes = calculatePayrollOvertime({
                isOtAssigned: includeOT ? undefined : false,
                pr_ot_applicable: attendance.pr_ot_applicable,
                otRatePerHour: customRate,
                dailyOtEntries: otDays,
                rules: otRules,
                rulesHistory: otRuleHistory.rules,
                empMaster: otEmpMaster,
                historicalFallbackRate: customRate || otRuleHistory.historicalFallbackRate,
                shiftAssignments: (attendance as any).shiftAssignments,
                fullDayHours: resolvedFullDayHours,
                periodEndDate: endDate
            });

            isEmpOtGiven = otCalcRes.isAssigned;
            eligibleOTHours = otCalcRes.hours;
            otRatePerHour = otCalcRes.ratePerHour;
            otAmount = otCalcRes.amount;
            otMessage = otCalcRes.otMessage;
            otCalculationMethod = otCalcRes.otCalculationMethod;
            appliedRates = otCalcRes.appliedRates || [];
            hasSplitRates = otCalcRes.hasSplitRates || false;
        }

        let systemOtHours = eligibleOTHours > 0 ? Math.round(eligibleOTHours * 100) / 100 : 0;
        let systemOtAmount = Math.round(otAmount * 100) / 100;

        if (!includeOT) {
            otAmount = 0;
            eligibleOTHours = 0;
            otRatePerHour = 0;
            systemOtHours = 0;
            systemOtAmount = 0;
            otMessage = 'Overtime excluded from calculation.';
        } else if (!isEmpOtGiven) {
            otAmount = 0;
            eligibleOTHours = 0;
            otRatePerHour = 0;
            systemOtHours = 0;
            systemOtAmount = 0;
            otTotalHours = 0;
            otMessage = OT_NOT_ASSIGNED_MESSAGE;
            otCalculationMethod = 'not_assigned';
        }


        // Calculate deductions (based on FULL salary, matching salary structure calculator)
        // Ensure values are numbers
        const pfAmount = typeof salaryStructure.pr_pf_amount === 'string'
            ? parseFloat(salaryStructure.pr_pf_amount)
            : (salaryStructure.pr_pf_amount || 0);
        const esiPercent = typeof salaryStructure.pr_esi_percent === 'string'
            ? parseFloat(salaryStructure.pr_esi_percent)
            : (salaryStructure.pr_esi_percent || 0);

        const isTotalSalaryBasis = (salaryStructure as any).pr_deduction_basis === 'TOTAL_SALARY';
        const pfIncludeAttendance = isTotalSalaryBasis
            ? false
            : (salaryStructure.pr_pf_include_attendance !== undefined && salaryStructure.pr_pf_include_attendance !== null
                ? Number(salaryStructure.pr_pf_include_attendance) === 1
                : true);

        const monthlyPfEmployee = pfAmount;
        const monthlyPfEmployer = pfAmount;

        let pfEmployee = 0;
        let pfEmployer = 0;

        if (pfIncludeAttendance) {
            // Calculate effective PF percentage from full monthly amounts to handle custom configurations
            const fullPfWageBase = Math.min(monthlyBasicSalary + monthlyDa, 15000);
            const effectivePfPercent = fullPfWageBase > 0 ? (pfAmount / fullPfWageBase) * 100 : 12;

            // Calculate pro-rated PF wage base (Basic + DA capped at ₹15,000)
            const proRatedPfWageBase = Math.min(basicSalary + da, 15000);

            // Calculate PF based on the pro-rated capped wage base
            pfEmployee = Math.round((proRatedPfWageBase * effectivePfPercent) / 100);
            pfEmployer = Math.round((proRatedPfWageBase * effectivePfPercent) / 100);
        } else {
            // Flat EPF amount deducted fully, ignoring attendance
            pfEmployee = monthlyPfEmployee;
            pfEmployer = monthlyPfEmployer;
        }

        // ESI calculation (if esiPercent > 0)
        // Check on monthly gross for employee contribution eligibility, but calculate employer share regardless
        const monthlyGrossBeforeOT = monthlyBasicSalary + monthlyDa + monthlyHra + monthlyConveyance + monthlyMedical + (hasExplicitStructCfg ? monthlyLta : 0) + monthlyOtherAllowance + monthlySpecialAllowance + monthlyBonus;
        const esiIncludeAttendance = isTotalSalaryBasis
            ? false
            : (salaryStructure.pr_esi_include_attendance !== undefined && salaryStructure.pr_esi_include_attendance !== null
                ? Number(salaryStructure.pr_esi_include_attendance) === 1
                : true);

        const esiBase = esiIncludeAttendance ? (grossSalaryBeforeOT + otAmount + incentiveAmount) : (monthlyGrossBeforeOT + otAmount + incentiveAmount);
        const esiResult = calculateCompanyEsi({
            esiPercent,
            esiBase,
            monthlyGrossBeforeOT,
            companyEsiLimit,
            companyEsiEmployerPercent
        });
        let esiEmployee = esiResult.esiEmployee;
        let esiEmployer = esiResult.esiEmployer;

        // If components division is disabled for this employee, no statutory deductions are applied (100% Flat Wage)
        if ((salaryStructure as any).pr_has_components_division === 0) {
            pfEmployee = 0;
            pfEmployer = 0;
            esiEmployee = 0;
            esiEmployer = 0;
        }

        // Professional Tax (fixed as per structure)
        let professionalTax = typeof salaryStructure.pr_professional_tax === 'string'
            ? parseFloat(salaryStructure.pr_professional_tax)
            : (salaryStructure.pr_professional_tax || 0);

        if ((salaryStructure as any).pr_has_components_division === 0) {
            professionalTax = 0;
        }

        // Income Tax calculation (matching salary structure calculator logic exactly)
        // Standard Deduction (New regime: ₹75,000 annual, Old regime: ₹50,000 annual)
        const standardDeductionAnnual = salaryStructure.pr_tax_regime === 'NEW' ? 75000 : 50000;
        const standardDeductionMonthly = standardDeductionAnnual / 12;

        // Calculate annual values for tax calculation
        // Use monthly rates to calculate annual, then pro-rate
        // monthlyPfEmployee already calculated above (line 292), reuse it
        const grossSalaryAnnual = monthlyGrossBeforeOT * 12;
        const pfEmployeeAnnual = monthlyPfEmployee * 12;
        const monthlyEsiEmployee = esiResult.monthlyEsiEmployee;
        const esiEmployeeAnnual = monthlyEsiEmployee * 12;
        const professionalTaxAnnual = professionalTax * 12;

        // Calculate taxable income (annual) for income tax
        const taxableIncomeForTaxAnnual = salaryStructure.pr_tax_regime === 'NEW'
            ? grossSalaryAnnual - standardDeductionAnnual
            : grossSalaryAnnual - standardDeductionAnnual - pfEmployeeAnnual - esiEmployeeAnnual - professionalTaxAnnual;

        // Income Tax calculation based on tax slabs (2025-2026) - matching salary structure calculator
        let incomeTaxAnnual = 0;
        if (taxableIncomeForTaxAnnual > 0) {
            if (salaryStructure.pr_tax_regime === 'NEW') {
                // New Tax Regime 2025-2026 slabs
                if (taxableIncomeForTaxAnnual <= 300000) {
                    incomeTaxAnnual = 0;
                } else if (taxableIncomeForTaxAnnual <= 700000) {
                    incomeTaxAnnual = (taxableIncomeForTaxAnnual - 300000) * 0.05;
                } else if (taxableIncomeForTaxAnnual <= 1000000) {
                    incomeTaxAnnual = 400000 * 0.05 + (taxableIncomeForTaxAnnual - 700000) * 0.10;
                } else if (taxableIncomeForTaxAnnual <= 1200000) {
                    incomeTaxAnnual = 400000 * 0.05 + 300000 * 0.10 + (taxableIncomeForTaxAnnual - 1000000) * 0.15;
                } else if (taxableIncomeForTaxAnnual <= 1500000) {
                    incomeTaxAnnual = 400000 * 0.05 + 300000 * 0.10 + 200000 * 0.15 + (taxableIncomeForTaxAnnual - 1200000) * 0.20;
                } else {
                    incomeTaxAnnual = 400000 * 0.05 + 300000 * 0.10 + 200000 * 0.15 + 300000 * 0.20 + (taxableIncomeForTaxAnnual - 1500000) * 0.30;
                }
            } else {
                // Old Tax Regime slabs
                if (taxableIncomeForTaxAnnual <= 250000) {
                    incomeTaxAnnual = 0;
                } else if (taxableIncomeForTaxAnnual <= 500000) {
                    incomeTaxAnnual = (taxableIncomeForTaxAnnual - 250000) * 0.05;
                } else if (taxableIncomeForTaxAnnual <= 1000000) {
                    incomeTaxAnnual = 250000 * 0.05 + (taxableIncomeForTaxAnnual - 500000) * 0.20;
                } else {
                    incomeTaxAnnual = 250000 * 0.05 + 500000 * 0.20 + (taxableIncomeForTaxAnnual - 1000000) * 0.30;
                }
            }
        }

        // Apply Section 87A Rebate (tax exemption for income below thresholds)
        if (salaryStructure.pr_tax_regime === 'NEW') {
            if (taxableIncomeForTaxAnnual <= 700000) {
                incomeTaxAnnual = 0;
            }
        } else {
            if (taxableIncomeForTaxAnnual <= 500000) {
                incomeTaxAnnual = 0;
            }
        }

        let incomeTaxMonthly = incomeTaxAnnual / 12; // Monthly income tax
        if (salaryStructure.pr_tds && parseFloat(salaryStructure.pr_tds) > 0) {
            incomeTaxMonthly = parseFloat(salaryStructure.pr_tds);
        }

        // Pro-rate income tax based on present days
        // Note: Professional Tax is NOT pro-rated - always deducted as a fixed amount
        let incomeTax = (incomeTaxMonthly / standardWorkingDaysPerMonth) * presentDays;
        if (!hasComponentsDivision) {
            incomeTax = 0;
        }
        const professionalTaxProRated = professionalTax; // Fixed amount, no pro-rating

        // Calculate total deductions
        // Note: PF, ESI, and Income Tax are pro-rated based on present days
        // Professional Tax is a fixed amount regardless of attendance
        const totalDeductions = pfEmployee + esiEmployee + professionalTaxProRated + incomeTax + customDeductionAmount + advanceDeductionAmount + messDeductionAmount;


        let roundedBasic = Math.round(basicSalary * 100) / 100;
        let roundedHra = Math.round(hra * 100) / 100;
        let roundedConveyance = Math.round(conveyance * 100) / 100;
        let roundedMedical = Math.round(medical * 100) / 100;
        let roundedLta = roundedMedical;
        let roundedSpecialAllowance = Math.round(specialAllowance * 100) / 100;
        const roundedBonus = 0;
        const roundedOtAmount = includeOT ? Math.round(otAmount * 100) / 100 : 0;
        const roundedIncentiveAmount = Math.round(incentiveAmount * 100) / 100;
        const roundedAdvancePaymentAmount = includeAdvanceGiven ? Math.round(advancePaymentAmount * 100) / 100 : 0;

        const isFullMonthAttendance = lopDays <= 0 && presentDays === standardWorkingDaysPerMonth && effectiveMonthlyGross > 0;
        if (isFullMonthAttendance) {
            if (!hasComponentsDivision) {
                roundedBasic = round2(effectiveMonthlyGross);
            } else {
                roundedBasic = round2(monthlyBasicSalary);
                roundedHra = round2(monthlyHra);
                roundedConveyance = round2(monthlyConveyance);
                roundedMedical = round2(monthlyMedical);
                roundedLta = hasExplicitStructCfg ? round2(monthlyLta) : roundedMedical;
                roundedSpecialAllowance = Math.max(0, round2(effectiveMonthlyGross - (roundedBasic + round2(monthlyDa) + roundedHra + roundedConveyance + roundedMedical + (hasExplicitStructCfg ? round2(monthlyLta) : 0) + round2(monthlyOtherAllowance))));
            }
        }

        const roundedDa = isFullMonthAttendance && hasComponentsDivision ? round2(monthlyDa) : round2(da);
        const roundedOtherAllowance = isFullMonthAttendance && hasComponentsDivision ? round2(monthlyOtherAllowance) : round2(otherAllowance);
        const earnedBaseTotal = round2(roundedBasic + roundedDa + roundedHra + roundedConveyance + roundedMedical + (hasExplicitStructCfg ? roundedLta : 0) + roundedOtherAllowance + roundedSpecialAllowance);
        const useMonthlyFixedTarget = (lopDays > 0 || isFullMonthAttendance) && effectiveMonthlyGross > 0;
        const presentation = computeFixedStructurePresentation({
            hasComponentsDivision,
            fixedComponents: useMonthlyFixedTarget
                ? {
                    basic: monthlyBasicSalary,
                    hra: monthlyHra,
                    conveyance: monthlyConveyance,
                    medical: monthlyMedical,
                    specialAllowance: monthlySpecialAllowance,
                }
                : {
                    basic: roundedBasic,
                    hra: roundedHra,
                    conveyance: roundedConveyance,
                    medical: roundedMedical,
                    specialAllowance: roundedSpecialAllowance,
                },
            fixedBaseTotal: useMonthlyFixedTarget ? round2(effectiveMonthlyGross) : earnedBaseTotal,
            earnedBaseTotal,
            presentDays,
            lopDays,
            incentiveAmount: roundedIncentiveAmount,
            advancePaymentAmount: roundedAdvancePaymentAmount,
            totalDeductions,
        });

        // Gross Salary (including OT, Incentive and Advance Payment Given) - sum of rounded components to prevent any 1 paisa discrepancy
        const grossSalary = Math.round((roundedBasic + roundedDa + roundedHra + roundedConveyance + roundedMedical + (hasExplicitStructCfg ? roundedLta : 0) + roundedOtherAllowance + roundedSpecialAllowance + roundedOtAmount + roundedIncentiveAmount + roundedAdvancePaymentAmount) * 100) / 100;
        const roundedTotalDeductions = Math.round(totalDeductions * 100) / 100;

        // Net salary = gross - deductions, then apply company rounding setting ('none' | 'ceil' | 'floor')
        const rawNetSalary = Math.round((grossSalary - roundedTotalDeductions) * 100) / 100;
        const netSalary = applyNetPayableRounding(rawNetSalary, netPayableRounding);

        // For return values, use the calculated values (already based on present days)
        const adjustedBasicSalary = roundedBasic;
        const adjustedHra = roundedHra;
        const adjustedDa = roundedDa;
        const adjustedLta = roundedLta;
        const adjustedOtherAllowance = roundedOtherAllowance;
        const adjustedSpecialAllowance = roundedSpecialAllowance;
        const adjustedBonus = 0;
        const adjustedPfEmployee = pfEmployee;
        const adjustedEsiEmployee = esiEmployee;
        const adjustedPfEmployer = pfEmployer;
        const adjustedEsiEmployer = esiEmployer;
        const adjustedIncomeTax = incomeTax;
        const adjustedTotalDeductions = totalDeductions;
        const adjustedGrossSalary = grossSalary;

        // Split percentage history (already fetched in initial parallel batch)
        const historyRows = (splitHistoryResult as any)?.[0] || [];
        let splitPercent1 = 0;
        let splitPercent2 = 0;
        let hasSplitHistory = false;

        if (historyRows.length > 0) {
            splitPercent1 = parseFloat(historyRows[0].pr_split_1_percent) || 0;
            splitPercent2 = parseFloat(historyRows[0].pr_split_2_percent) || 0;
            hasSplitHistory = true;
        }

        let calculatedSplit1 = 0;
        let calculatedSplit2 = 0;
        let calculatedSplit = 0;

        if (hasSplitHistory) {
            calculatedSplit1 = Math.round(((splitPercent1 / 100) * netSalary) * 100) / 100;
            calculatedSplit2 = Math.round(((splitPercent2 / 100) * netSalary) * 100) / 100;
            calculatedSplit = Math.round((calculatedSplit1 + calculatedSplit2) * 100) / 100;
        } else {
            // Fall back to 0.00
            calculatedSplit1 = 0;
            calculatedSplit2 = 0;
            calculatedSplit = 0;
        }
        const remainingAmount = Math.max(0, Math.round((netSalary - calculatedSplit) * 100) / 100);

        return {
            companyId,
            employeeId,
            payrollMonth: `${year}-${String(month).padStart(2, '0')}`,
            fromDate: `${year}-${String(month).padStart(2, '0')}-01`,
            toDate: monthEndDate,
            deductionBasis: (salaryStructure as any).pr_deduction_basis || 'TOTAL_SALARY',
            salaryStructureId: salaryStructure.pr_salary_structure_id,
            totalWorkingDays,
            presentDays: Math.round(presentDays * 10) / 10, // Round to 1 decimal
            actualPresentDays: attendance.presentDays,
            lopDays,
            totalWorkHours: attendance.totalWorkHours || 0,
            basicSalary: Math.round(adjustedBasicSalary * 100) / 100,
            hra: Math.round(adjustedHra * 100) / 100,
            conveyance: roundedConveyance,
            medical: roundedMedical,
            da: Math.round(adjustedDa * 100) / 100,
            lta: Math.round(adjustedLta * 100) / 100,
            otherAllowance: Math.round(adjustedOtherAllowance * 100) / 100,
            specialAllowance: Math.round(adjustedSpecialAllowance * 100) / 100,
            bonus: Math.round(adjustedBonus * 100) / 100,
            isOtAssigned: isEmpOtGiven,
            otStatus: !isEmpOtGiven ? 'NOT_ASSIGNED' : (includeOT && eligibleOTHours > 0 ? 'ASSIGNED_HOURS' : 'ASSIGNED_ZERO'),
            otStatusLabel: !isEmpOtGiven ? 'NOT ASSIGNED' : (includeOT && eligibleOTHours > 0 ? `${(Math.round(eligibleOTHours * 100) / 100).toFixed(2)} hrs` : '0.00 hrs'),
            otAmount: isEmpOtGiven && includeOT ? Math.round(otAmount * 100) / 100 : 0,
            incentiveAmount: Math.round(incentiveAmount * 100) / 100,
            customDeductionAmount: Math.round(customDeductionAmount * 100) / 100,
            advanceDeductionAmount: includeAdvanceDeduction ? Math.round(advanceDeductionAmount * 100) / 100 : 0,
            messDeductionAmount: Math.round(messDeductionAmount * 100) / 100,
            advancePaymentAmount: includeAdvanceGiven ? Math.round(advancePaymentAmount * 100) / 100 : 0,
            otRatePerHour: isEmpOtGiven && includeOT && otRatePerHour > 0 ? Math.round(otRatePerHour * 100) / 100 : 0,
            appliedRates,
            hasSplitRates,
            otHours: isEmpOtGiven && includeOT && eligibleOTHours > 0 ? Math.round(eligibleOTHours * 100) / 100 : 0,
            otEligibleHours: isEmpOtGiven && includeOT && eligibleOTHours > 0 ? Math.round(eligibleOTHours * 100) / 100 : 0,
            otTotalHours: isEmpOtGiven && includeOT && otTotalHours > 0 ? Math.round(otTotalHours * 100) / 100 : 0,
            otSystemHours: isEmpOtGiven && includeOT ? systemOtHours : 0,
            otSystemAmount: isEmpOtGiven && includeOT ? systemOtAmount : 0,
            otCalculationMethod: !isEmpOtGiven ? 'not_assigned' : (includeOT ? otCalculationMethod : 'excluded'),
            otMessage: !isEmpOtGiven ? OT_NOT_ASSIGNED_MESSAGE : (includeOT ? (otMessage || undefined) : 'Overtime excluded from calculation.'),
            pfEmployee: Math.round(adjustedPfEmployee * 100) / 100,
            esiEmployee: Math.round(adjustedEsiEmployee * 100) / 100,
            professionalTax: Math.round(professionalTaxProRated * 100) / 100,
            incomeTax: Math.round(adjustedIncomeTax * 100) / 100,
            pfEmployer: Math.round(adjustedPfEmployer * 100) / 100,
            esiEmployer: Math.round(adjustedEsiEmployer * 100) / 100,
            totalDeductions: roundedTotalDeductions,
            grossSalary: Math.round(adjustedGrossSalary * 100) / 100,
            netSalary,
            netPayableRounding,
            ctcMonthly: salaryStructure.pr_ctc_monthly,
            splitAmount: calculatedSplit,
            splitAmount1: calculatedSplit1,
            splitAmount2: calculatedSplit2,
            remainingAmount: remainingAmount,
            autoCLDays: attendance.autoCLDays,
            fullPresentDays: (attendance as any).fullPresentDays,
            halfDays: attendance.halfDays,
            weekOffDays: (attendance as any).weekOffDays || 0,
            paidLeaveDays: attendance.paidLeaveDays,
            absentDaysBreakdown: attendance.absentDays,
            unpaidLeaveDaysBreakdown: unpaidLeaveDays,
            latePenaltyDaysBreakdown: latePenaltyDays,
            absentDates: attendance.absentDates,
            unpaidLeaveDates: attendance.unpaidLeaveDates,
            penaltyDetails,
            dailyGrossRate: Math.round(dailyGrossRateVal * 100) / 100,
            ...presentation,
            hasComponentsDivision: hasComponentsDivision
        };
    } catch (error) {
        console.error('Error calculating payroll:', error);
        throw error;
    }
}

/**
 * Check if payroll already exists for an employee and month
 */
export async function payrollExists(employeeId: number, payrollMonth: string): Promise<boolean> {
    try {
        const [rows] = await pool.query<RowDataPacket[]>(
            `SELECT pr_payroll_id FROM pr_payroll 
             WHERE pr_employee_id = ? AND pr_payroll_month = ? 
             LIMIT 1`,
            [employeeId, payrollMonth]
        );
        return rows.length > 0;
    } catch (error) {
        console.error('Error checking payroll existence:', error);
        throw error;
    }
}

export const PAYROLL_INSERT_COLUMNS = [
    'pr_company_id',
    'pr_employee_id',
    'pr_salary_structure_id',
    'pr_payroll_month',
    'pr_payroll_type',
    'pr_deduction_basis',
    'pr_from_date',
    'pr_to_date',
    'pr_total_work_hours',
    'pr_regular_work_hours',
    'pr_hourly_rate',
    'pr_total_working_days',
    'pr_present_days',
    'pr_lop_days',
    'pr_full_present_days',
    'pr_half_days',
    'pr_week_off_days',
    'pr_paid_leave_days',
    'pr_eligible_paid_leave_days',
    'pr_actual_present_days',
    'pr_absent_days',
    'pr_unpaid_leave_days',
    'pr_late_penalty_days',
    'pr_daily_gross_rate',
    'pr_lop_deduction',
    'pr_basic_salary',
    'pr_hra',
    'pr_conveyance',
    'pr_medical',
    'pr_da',
    'pr_lta',
    'pr_other_allowance',
    'pr_special_allowance',
    'pr_bonus',
    'pr_ot_amount',
    'pr_ot_hours',
    'pr_ot_rate_per_hour',
    'pr_system_ot_hours',
    'pr_system_ot_amount',
    'pr_incentive_amount',
    'pr_custom_deduction_amount',
    'pr_advance_deduction',
    'pr_mess_fees',
    'pr_advance_payment',
    'pr_split_amount',
    'pr_split_amount_1',
    'pr_split_amount_2',
    'pr_remaining_amount',
    'pr_pf_employee',
    'pr_esi_employee',
    'pr_professional_tax',
    'pr_income_tax',
    'pr_pf_employer',
    'pr_esi_employer',
    'pr_total_deductions',
    'pr_gross_salary',
    'pr_net_salary',
    'pr_ctc_monthly',
    'pr_payroll_status',
    'pr_created_at',
    'pr_created_by'
] as const;

export function buildPayrollInsertRow(
    data: PayrollCalculationData,
    opts: {
        payrollType: 'MONTHLY' | 'WEEKLY' | 'DAILY' | 'HOURLY';
        createdBy: string;
        now: string;
        companyId?: number | null;
        fromDate?: string;
        toDate?: string;
        payrollMonth?: string;
    }
): any[] {
    const pMonth = opts.payrollMonth || data.payrollMonth;
    let resolvedFromDate: string | null = opts.fromDate || data.fromDate || null;
    let resolvedToDate: string | null = opts.toDate || data.toDate || null;

    if ((!resolvedFromDate || !resolvedToDate) && pMonth) {
        if (pMonth.includes(' to ')) {
            const [f, t] = pMonth.split(' to ').map(s => s.trim());
            resolvedFromDate = resolvedFromDate || f || null;
            resolvedToDate = resolvedToDate || t || null;
        } else if (/^\d{4}-\d{2}-\d{2}$/.test(pMonth)) {
            resolvedFromDate = resolvedFromDate || pMonth;
            resolvedToDate = resolvedToDate || pMonth;
        } else if (/^\d{4}-\d{2}$/.test(pMonth)) {
            const [yStr, mStr] = pMonth.split('-');
            const y = parseInt(yStr, 10);
            const m = parseInt(mStr, 10);
            if (!isNaN(y) && !isNaN(m)) {
                resolvedFromDate = resolvedFromDate || `${pMonth}-01`;
                resolvedToDate = resolvedToDate || `${pMonth}-${String(getDaysInMonth(y, m)).padStart(2, '0')}`;
            }
        }
    }

    const actualPresentDays = data.actualPresentDays !== undefined && data.actualPresentDays !== null
        ? data.actualPresentDays
        : (data.fullPresentDays !== undefined && data.fullPresentDays !== null
            ? round2((data.fullPresentDays || 0) + ((data.halfDays || 0) * 0.5))
            : data.presentDays);
    const eligibleOtHours = data.otEligibleHours ?? data.otHours ?? 0;
    const systemOtHours = data.otSystemHours ?? eligibleOtHours;
    const systemOtAmount = data.otSystemAmount ?? data.otAmount ?? 0;
    const splitAmt = data.splitAmount || 0;
    const remainingAmt = data.remainingAmount !== undefined
        ? data.remainingAmount
        : Math.max(0, (data.netSalary || 0) - splitAmt);
    const conveyanceVal = data.conveyance ?? (opts.payrollType === 'MONTHLY' || opts.payrollType === 'WEEKLY' ? data.da : 0) ?? 0;
    const medicalVal = data.medical ?? (opts.payrollType === 'MONTHLY' || opts.payrollType === 'WEEKLY' ? data.lta : 0) ?? 0;
    const advanceDedVal = data.advanceDeductionAmount ?? (data as any).advanceDeduction ?? 0;

    return [
        opts.companyId ?? data.companyId ?? null,
        data.employeeId,
        data.salaryStructureId || null,
        pMonth,
        opts.payrollType,
        data.deductionBasis || 'TOTAL_SALARY',
        resolvedFromDate,
        resolvedToDate,
        data.totalWorkHours || 0,
        data.regularWorkHours || 0,
        data.hourlyRate || 0,
        data.totalWorkingDays,
        data.presentDays,
        data.lopDays,
        data.fullPresentDays ?? 0,
        data.halfDays ?? 0,
        data.weekOffDays ?? 0,
        data.paidLeaveDays ?? 0,
        data.paidLeaveDays ?? 0,
        actualPresentDays,
        data.absentDaysBreakdown ?? data.lopDays ?? 0,
        data.unpaidLeaveDaysBreakdown ?? 0,
        data.latePenaltyDaysBreakdown ?? 0,
        data.dailyGrossRate ?? 0,
        data.lopDeduction ?? 0,
        data.basicSalary || 0,
        data.hra || 0,
        conveyanceVal,
        medicalVal,
        data.da || 0,
        data.lta || 0,
        (data as any).otherAllowance || 0,
        data.specialAllowance || 0,
        data.bonus || 0,
        data.otAmount || 0,
        eligibleOtHours,
        data.otRatePerHour || 0,
        systemOtHours,
        systemOtAmount,
        data.incentiveAmount || 0,
        data.customDeductionAmount || 0,
        advanceDedVal,
        data.messDeductionAmount || 0,
        data.advancePaymentAmount || 0,
        splitAmt,
        data.splitAmount1 || 0,
        data.splitAmount2 || 0,
        remainingAmt,
        data.pfEmployee || 0,
        data.esiEmployee || 0,
        data.professionalTax || 0,
        data.incomeTax || 0,
        data.pfEmployer || 0,
        data.esiEmployer || 0,
        data.totalDeductions || 0,
        data.grossSalary || 0,
        data.netSalary || 0,
        data.ctcMonthly || 0,
        'GENERATED',
        opts.now,
        opts.createdBy
    ];
}

async function ensurePayrollOtCols(connection: any) {
    await ensurePayrollCols(connection);
}

/**
 * Save payroll to database
 */
async function resolvePayrollBusinessEmployeeId(
    connection: any,
    employeeId: number,
    companyId?: number
): Promise<number> {
    const params: any[] = [employeeId, employeeId];
    let companyFilter = '';
    if (companyId) {
        companyFilter = 'AND pr_company_id = ?';
        params.push(companyId);
    }
    params.push(employeeId);

    const [rows] = await connection.query(
        `SELECT pr_employee_id
         FROM pr_employee_master
         WHERE (pr_employee_id = ? OR id = ?) ${companyFilter}
         ORDER BY CASE WHEN pr_employee_id = ? THEN 0 ELSE 1 END
         LIMIT 1`,
        params
    ) as [RowDataPacket[], any];

    const resolved = Number(rows?.[0]?.pr_employee_id);
    return Number.isFinite(resolved) && resolved > 0 ? resolved : employeeId;
}

export async function savePayroll(data: PayrollCalculationData, createdBy: string = 'SYSTEM'): Promise<number> {
    const connection = await pool.getConnection();
    try {
        await ensurePayrollCols(connection);
        await ensureSalaryComponentsCols(connection);
        await connection.beginTransaction();

        const resolvedEmployeeId = await resolvePayrollBusinessEmployeeId(
            connection,
            data.employeeId,
            data.companyId
        );
        const payrollData: PayrollCalculationData =
            resolvedEmployeeId !== data.employeeId
                ? { ...data, employeeId: resolvedEmployeeId }
                : data;

        let oldPayroll = null;
        let payrollIdForUpdate = null;

        // If payroll already exists, safely delete it first so that the new calculation replaces it
        const exists = await payrollExists(payrollData.employeeId, payrollData.payrollMonth);
        if (exists) {
            const [oldRows] = await connection.query<RowDataPacket[]>(
                "SELECT * FROM pr_payroll WHERE pr_employee_id = ? AND pr_payroll_month = ?",
                [payrollData.employeeId, payrollData.payrollMonth]
            );
            if (oldRows.length > 0) {
                oldPayroll = oldRows[0];
                payrollIdForUpdate = oldRows[0].pr_payroll_id;
            }

            await connection.query(
                "DELETE FROM pr_payroll WHERE pr_employee_id = ? AND pr_payroll_month = ?",
                [payrollData.employeeId, payrollData.payrollMonth]
            );
        }

        const companyId = payrollData.companyId ?? await getEmployeeCompanyId(payrollData.employeeId);
        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
        const insertColsSql = PAYROLL_INSERT_COLUMNS.join(', ');
        const insertPlaceholders = PAYROLL_INSERT_COLUMNS.map(() => '?').join(', ');

        const [result] = await connection.query<ResultSetHeader>(
            `INSERT INTO pr_payroll (${insertColsSql}) VALUES (${insertPlaceholders})`,
            buildPayrollInsertRow(payrollData, {
                payrollType: 'MONTHLY',
                createdBy,
                now,
                companyId
            })
        );

        // Update leave entitlements if auto CL was used
        if (data.autoCLDays && data.autoCLDays > 0) {
            const year = parseInt(data.payrollMonth.split('-')[0]);

            // Get CL type ID
            const [clTypes] = await connection.query<RowDataPacket[]>(
                "SELECT pr_leave_type_id FROM pr_leave_type_master WHERE (pr_leave_code = 'CL' OR pr_leave_name LIKE '%Casual%') AND pr_is_active = 1 LIMIT 1"
            );

            if (clTypes.length > 0) {
                const clTypeId = clTypes[0].pr_leave_type_id;

                await connection.query(
                    `UPDATE pr_employee_leave_entitlement 
                     SET pr_used = pr_used + ?, pr_balance = pr_balance - ?, pr_updated_at = ?, pr_updated_by = ?
                     WHERE pr_employee_id = ? AND pr_leave_type_id = ? AND pr_year = ? AND pr_is_active = 1`,
                    [data.autoCLDays, data.autoCLDays, now, createdBy, data.employeeId, clTypeId, year]
                );
            }
        }

        if (companyId) {
            const [newRows] = await connection.query<RowDataPacket[]>(
                "SELECT * FROM pr_payroll WHERE pr_payroll_id = ?",
                [result.insertId]
            );
            const newPayroll = newRows.length > 0 ? newRows[0] : null;

            await logActivity(
                companyId,
                'Payroll',
                'pr_payroll',
                payrollIdForUpdate || result.insertId,
                exists ? 'UPDATE' : 'INSERT',
                exists ? oldPayroll : null,
                newPayroll,
                createdBy,
                data.employeeId,
                'pr_payroll_activity_logs'
            );
        }

        await connection.commit();
        return result.insertId;
    } catch (error) {
        await connection.rollback();
        console.error('Error saving payroll:', error);
        throw error;
    } finally {
        connection.release();
    }
}

export interface ComputePayrollContext {
    employeeId: number;
    year: number;
    month: number;
    salaryStructure: any;
    companyMaster: any;
    attendance: any;
    lateRule?: any;
    otRule?: any;
    otRulesHistory?: OvertimeRuleRecord[];
    empMaster?: any;
    historicalFallbackRate?: number;
    shiftAssignments?: any[];
    incentiveAmount?: number;
    customDeductionAmount?: number;
    advanceDeductionAmount?: number;
    messDeductionAmount?: number;
    advancePaymentAmount?: number;
    savedPayroll?: { pr_ot_amount?: any; pr_ot_hours?: any } | null;
    splitHistory?: Array<{ pr_split_1_percent?: any; pr_split_2_percent?: any; pr_payroll_month?: string }>;
    includeOT?: boolean;
    includeAdvanceGiven?: boolean;
    includeAdvanceDeduction?: boolean;
    otSalaryDecision?: SalaryOTDecision | null;
    computeEarnedOtEvenIfExcluded?: boolean;
}

/**
 * Calculates employee & employer ESI using company-configured limit and employer percentage.
 */
function calculateCompanyEsi(params: {
    esiPercent: number;
    esiBase: number;
    monthlyGrossBeforeOT: number;
    companyEsiLimit: unknown;
    companyEsiEmployerPercent: unknown;
}): { esiEmployee: number; esiEmployer: number; monthlyEsiEmployee: number } {
    const { esiPercent, esiBase, monthlyGrossBeforeOT, companyEsiLimit, companyEsiEmployerPercent } = params;
    const esiLimit = parseFloat(String(companyEsiLimit ?? '')) || 0;
    const esiEmployerPercent = parseFloat(String(companyEsiEmployerPercent ?? '')) || 0;

    if (esiPercent <= 0 || esiLimit <= 0 || monthlyGrossBeforeOT > esiLimit) {
        return { esiEmployee: 0, esiEmployer: 0, monthlyEsiEmployee: 0 };
    }

    const esiEmployee = Math.round(esiBase * (esiPercent / 100));
    const esiEmployer = esiEmployerPercent > 0 ? Math.round(esiBase * (esiEmployerPercent / 100)) : 0;
    const monthlyEsiEmployee = monthlyGrossBeforeOT * (esiPercent / 100);
    return { esiEmployee, esiEmployer, monthlyEsiEmployee };
}

/**
 * Pure calculation helper to compute payroll components, deductions, and net salary
 */
export function computePayrollDataFromContext(ctx: ComputePayrollContext): PayrollCalculationData {
    const {
        employeeId,
        year,
        month,
        salaryStructure,
        companyMaster,
        attendance,
        lateRule,
        otRule,
        otRulesHistory,
        empMaster,
        historicalFallbackRate,
        shiftAssignments,
        incentiveAmount = 0,
        customDeductionAmount = 0,
        advanceDeductionAmount = 0,
        messDeductionAmount = 0,
        advancePaymentAmount = 0,
        savedPayroll,
        splitHistory,
        includeOT = true,
        includeAdvanceGiven = true,
        includeAdvanceDeduction = true,
        otSalaryDecision = null,
        computeEarnedOtEvenIfExcluded = false
    } = ctx;

    const payrollMonth = `${year}-${String(month).padStart(2, '0')}`;
    const salaryBasis = companyMaster?.pr_salary_calculation_basis || 'calendar_days';
    const netPayableRounding = normalizeNetPayableRounding(companyMaster?.pr_net_payable_rounding);
    const standardWorkingDaysPerMonth = salaryBasis === 'working_days'
        ? (companyMaster?.pr_working_days_per_month || 26)
        : getDaysInMonth(year, month);
    const totalWorkingDays = salaryBasis === 'working_days'
        ? (standardWorkingDaysPerMonth || 26)
        : attendance.totalDays;

    if (totalWorkingDays === 0) {
        throw new Error('No attendance records found for this month. Cannot calculate payroll.');
    }

    let presentDays = attendance.presentDaysUnrounded !== undefined
        ? attendance.presentDaysUnrounded
        : Math.round((attendance.presentDays + attendance.paidLeaveDays) * 100) / 100;

    const unpaidLeaveDays = Math.max(0, attendance.leaveDays - (attendance.paidLeaveDaysFromAllocation || 0));
    let lopDays = Math.round(Math.max(0, totalWorkingDays - presentDays) * 100) / 100;
    let latePenaltyDays = 0;
    const penaltyDetails: string[] = [];

    // --- LATE PENALTY LOGIC ---
    if (lateRule) {
        const resolvedPenalty = resolvePayrollLatePenaltySummary({
            lateRule,
            lateCount: attendance.lateDays || 0,
            earlyExitCount: attendance.earlyExitDays || 0,
            dailyLatePenaltyDeductions: attendance.dailyLatePenaltyDeductions || 0,
            hasEvaluatedPenaltyTracking: Boolean((attendance as any).hasEvaluatedPenaltyTracking),
            lateDates: attendance.lateDates || [],
            earlyExitDates: attendance.earlyExitDates || [],
        });
        latePenaltyDays = resolvedPenalty.latePenaltyDays;
        if (resolvedPenalty.additionalDeduction > 0) {
            lopDays += resolvedPenalty.additionalDeduction;
            presentDays = Math.max(0, Math.round((presentDays - resolvedPenalty.additionalDeduction) * 100) / 100);
        }
        penaltyDetails.push(...resolvedPenalty.penaltyDetails);
    }

    // Components from CTC
    const ctcMonthly = typeof salaryStructure.pr_ctc_monthly === 'string'
        ? parseFloat(salaryStructure.pr_ctc_monthly)
        : (salaryStructure.pr_ctc_monthly || 0);
    const basicPercent = typeof salaryStructure.pr_basic_percent === 'string'
        ? parseFloat(salaryStructure.pr_basic_percent)
        : (salaryStructure.pr_basic_percent || 0);
    const hraPercent = typeof salaryStructure.pr_hra_percent === 'string'
        ? parseFloat(salaryStructure.pr_hra_percent)
        : (salaryStructure.pr_hra_percent || 0);
    const conveyancePercent = typeof salaryStructure.pr_conveyance_percent === 'string'
        ? parseFloat(salaryStructure.pr_conveyance_percent)
        : (salaryStructure.pr_conveyance_percent ?? parseFloat(salaryStructure.pr_da_percent) ?? 5);
    const medicalPercent = typeof salaryStructure.pr_medical_percent === 'string'
        ? parseFloat(salaryStructure.pr_medical_percent)
        : (salaryStructure.pr_medical_percent ?? parseFloat(salaryStructure.pr_lta_percent) ?? 5);
    const specialAllowancePercent = typeof salaryStructure.pr_special_allowance_percent === 'string'
        ? parseFloat(salaryStructure.pr_special_allowance_percent)
        : (salaryStructure.pr_special_allowance_percent || 0);

    const effectiveMonthlyGross = ctcMonthly;
    const hasComponentsDivision = (salaryStructure as any).pr_has_components_division !== 0;

    const dailyGrossRateVal = Math.round((effectiveMonthlyGross / standardWorkingDaysPerMonth) * 100) / 100;

    let monthlyBasicSalary = 0;
    let monthlyDa = 0;
    let monthlyHra = 0;
    let monthlyConveyance = 0;
    let monthlyMedical = 0;
    let monthlyLta = 0;
    let monthlyOtherAllowance = 0;
    let monthlySpecialAllowance = 0;

    let perDayBasic = 0;
    let perDayDa = 0;
    let perDayHra = 0;
    let perDayConveyance = 0;
    let perDayMedical = 0;
    let perDayLta = 0;
    let perDayOtherAllowance = 0;
    let perDaySpecialAllowance = 0;

    let basicSalary = 0;
    let da = 0;
    let hra = 0;
    let conveyance = 0;
    let medical = 0;
    let lta = 0;
    let otherAllowance = 0;
    let specialAllowance = 0;

    const hasExplicitStructCfg = Boolean(parseCompanySalaryComponentsConfig((salaryStructure as any).pr_components_config));
    if (!hasComponentsDivision) {
        monthlyBasicSalary = effectiveMonthlyGross;
        perDayBasic = dailyGrossRateVal;
        basicSalary = Math.round(perDayBasic * presentDays * 100) / 100;
    } else {
        const parsedStructCfg = parseCompanySalaryComponentsConfig((salaryStructure as any).pr_components_config);
        const activeStructCfg = parsedStructCfg || buildConfigFromLegacySalaryRow(salaryStructure);
        const dynMonthly = calculateDynamicSalaryComponents({
            grossMonthly: effectiveMonthlyGross,
            config: activeStructCfg,
            legacyConveyanceCap: !parsedStructCfg,
        });
        monthlyBasicSalary = dynMonthly.amounts.basic;
        monthlyDa = dynMonthly.amounts.da;
        monthlyHra = dynMonthly.amounts.hra;
        monthlyConveyance = dynMonthly.amounts.conveyance;
        monthlyMedical = dynMonthly.amounts.medical;
        monthlyLta = parsedStructCfg ? dynMonthly.amounts.lta : monthlyMedical;
        monthlyOtherAllowance = dynMonthly.amounts.otherAllowance;
        monthlySpecialAllowance = dynMonthly.amounts.specialAllowance;

        const ratio = effectiveMonthlyGross > 0 ? (dailyGrossRateVal / effectiveMonthlyGross) : 0;
        perDayBasic = Math.round((monthlyBasicSalary * ratio) * 100) / 100;
        perDayDa = Math.round((monthlyDa * ratio) * 100) / 100;
        perDayHra = Math.round((monthlyHra * ratio) * 100) / 100;
        perDayConveyance = Math.round((monthlyConveyance * ratio) * 100) / 100;
        perDayMedical = Math.round((monthlyMedical * ratio) * 100) / 100;
        perDayLta = parsedStructCfg ? Math.round((monthlyLta * ratio) * 100) / 100 : perDayMedical;
        perDayOtherAllowance = Math.round((monthlyOtherAllowance * ratio) * 100) / 100;
        perDaySpecialAllowance = Math.max(
            0,
            Math.round((dailyGrossRateVal - (perDayBasic + perDayDa + perDayHra + perDayConveyance + perDayMedical + (parsedStructCfg ? perDayLta : 0) + perDayOtherAllowance)) * 100) / 100
        );

        const dailySum = perDayBasic + perDayDa + perDayHra + perDayConveyance + perDayMedical + (parsedStructCfg ? perDayLta : 0) + perDayOtherAllowance + perDaySpecialAllowance;
        const roundingDiff = Math.round((dailyGrossRateVal - dailySum) * 100) / 100;
        if (roundingDiff !== 0) {
            perDayBasic = Math.round((perDayBasic + roundingDiff) * 100) / 100;
        }

        basicSalary = perDayBasic * presentDays;
        da = perDayDa * presentDays;
        hra = perDayHra * presentDays;
        conveyance = perDayConveyance * presentDays;
        medical = perDayMedical * presentDays;
        lta = parsedStructCfg ? (perDayLta * presentDays) : medical;
        otherAllowance = perDayOtherAllowance * presentDays;
        specialAllowance = perDaySpecialAllowance * presentDays;
    }

    const grossSalaryBeforeOT = basicSalary + da + hra + conveyance + medical + (hasExplicitStructCfg ? lta : 0) + otherAllowance + specialAllowance;

    // Overtime
    let otAmount = 0;
    let otRatePerHour = 0;
    let otCalculationMethod = 'default';
    let eligibleOTHours = 0;
    const otTotalHours = attendance.totalOvertimeHours;
    let otMessage = '';

    let isEmpOtGiven = attendance.pr_ot_applicable === 'YES' || attendance.isOtAssigned === true;
    const periodEndDate = `${year}-${String(month).padStart(2, '0')}-${String(getDaysInMonth(year, month)).padStart(2, '0')}`;

    const decisionType = otSalaryDecision?.decision;
    const effectiveIncludeOT = includeOT && decisionType !== 'skip';

    if (effectiveIncludeOT || computeEarnedOtEvenIfExcluded) {
        const otDays = attendance.dailyRecords || [];
        let customRate = 0;
        if (otRule && otRule.pr_ot_rate_per_hour !== null && otRule.pr_ot_rate_per_hour !== undefined) {
            customRate = typeof otRule.pr_ot_rate_per_hour === 'string'
                ? parseFloat(otRule.pr_ot_rate_per_hour)
                : Number(otRule.pr_ot_rate_per_hour);
        }
        if ((isNaN(customRate) || customRate <= 0) && historicalFallbackRate && historicalFallbackRate > 0) {
            customRate = historicalFallbackRate;
        }
        if (isNaN(customRate) || customRate <= 0) {
            const daysCount = standardWorkingDaysPerMonth || 26;
            customRate = daysCount > 0 && ctcMonthly > 0 ? Math.round((ctcMonthly / (daysCount * 8)) * 100) / 100 : 0;
        }

        const resolvedFullDayHours = resolveEffectiveFullDayHours({
            empMaster,
            companyFullDayHours: companyMaster?.pr_full_day_hours
        });

        const otCalcRes = calculatePayrollOvertime({
            isOtAssigned: undefined,
            pr_ot_applicable: attendance.pr_ot_applicable,
            otRatePerHour: customRate,
            dailyOtEntries: otDays,
            rules: otRule,
            rulesHistory: otRulesHistory,
            empMaster,
            historicalFallbackRate: historicalFallbackRate || customRate,
            shiftAssignments,
            fullDayHours: resolvedFullDayHours,
            periodEndDate
        });

        isEmpOtGiven = otCalcRes.isAssigned;
        eligibleOTHours = otCalcRes.hours;
        otRatePerHour = otCalcRes.ratePerHour;
        otAmount = otCalcRes.amount;
        otMessage = otCalcRes.otMessage;
        otCalculationMethod = otCalcRes.otCalculationMethod;
    }

    const ledgerEarnedOtHours = isEmpOtGiven && eligibleOTHours > 0 ? Math.round(eligibleOTHours * 100) / 100 : 0;
    const ledgerEarnedOtAmount = isEmpOtGiven && otAmount > 0 ? Math.round(otAmount * 100) / 100 : 0;

    let systemOtHours = effectiveIncludeOT && isEmpOtGiven && eligibleOTHours > 0 ? Math.round(eligibleOTHours * 100) / 100 : 0;
    let systemOtAmount = effectiveIncludeOT && isEmpOtGiven ? Math.round(otAmount * 100) / 100 : 0;

    if (!effectiveIncludeOT) {
        otAmount = 0;
        eligibleOTHours = 0;
        otRatePerHour = 0;
        systemOtHours = 0;
        systemOtAmount = 0;
        otMessage = decisionType === 'skip'
            ? 'Overtime skipped via OT Payout decision.'
            : 'Overtime excluded from calculation.';
    } else if (!isEmpOtGiven) {
        otAmount = 0;
        eligibleOTHours = 0;
        otRatePerHour = 0;
        otMessage = OT_NOT_ASSIGNED_MESSAGE;
        otCalculationMethod = 'not_assigned';
    } else if (eligibleOTHours === 0 && (attendance.dailyRecords || []).length === 0 && savedPayroll) {
        const savedOtAmt = parseFloat(savedPayroll.pr_ot_amount);
        const savedOtHrs = parseFloat(savedPayroll.pr_ot_hours);
        if (!isNaN(savedOtAmt) && savedOtAmt > 0) otAmount = savedOtAmt;
        if (!isNaN(savedOtHrs) && savedOtHrs > 0) eligibleOTHours = savedOtHrs;
    }

    if (effectiveIncludeOT && decisionType === 'partial' && otSalaryDecision) {
        otAmount = Math.max(0, Math.round(Number(otSalaryDecision.amount || 0) * 100) / 100);
    }

    // Statutory deductions
    const pfAmount = typeof salaryStructure.pr_pf_amount === 'string'
        ? parseFloat(salaryStructure.pr_pf_amount)
        : (salaryStructure.pr_pf_amount || 0);
    const esiPercent = typeof salaryStructure.pr_esi_percent === 'string'
        ? parseFloat(salaryStructure.pr_esi_percent)
        : (salaryStructure.pr_esi_percent || 0);

    const isTotalSalaryBasis = (salaryStructure as any).pr_deduction_basis === 'TOTAL_SALARY';
    const pfIncludeAttendance = isTotalSalaryBasis
        ? false
        : (salaryStructure.pr_pf_include_attendance !== undefined && salaryStructure.pr_pf_include_attendance !== null
            ? Number(salaryStructure.pr_pf_include_attendance) === 1
            : true);

    const monthlyPfEmployee = pfAmount;
    const monthlyPfEmployer = pfAmount;

    let pfEmployee = 0;
    let pfEmployer = 0;

    if (pfIncludeAttendance) {
        const fullPfWageBase = Math.min(monthlyBasicSalary + monthlyDa, 15000);
        const effectivePfPercent = fullPfWageBase > 0 ? (pfAmount / fullPfWageBase) * 100 : 12;
        const proRatedPfWageBase = Math.min(basicSalary + da, 15000);
        pfEmployee = Math.round((proRatedPfWageBase * effectivePfPercent) / 100);
        pfEmployer = Math.round((proRatedPfWageBase * effectivePfPercent) / 100);
    } else {
        pfEmployee = monthlyPfEmployee;
        pfEmployer = monthlyPfEmployer;
    }

    const monthlyGrossBeforeOT = monthlyBasicSalary + monthlyDa + monthlyHra + monthlyConveyance + monthlyMedical + (hasExplicitStructCfg ? monthlyLta : 0) + monthlyOtherAllowance + monthlySpecialAllowance;
    const esiIncludeAttendance = isTotalSalaryBasis
        ? false
        : (salaryStructure.pr_esi_include_attendance !== undefined && salaryStructure.pr_esi_include_attendance !== null
            ? Number(salaryStructure.pr_esi_include_attendance) === 1
            : true);

    const esiBase = esiIncludeAttendance ? (grossSalaryBeforeOT + otAmount + incentiveAmount) : (monthlyGrossBeforeOT + otAmount + incentiveAmount);
    const esiResult = calculateCompanyEsi({
        esiPercent,
        esiBase,
        monthlyGrossBeforeOT,
        companyEsiLimit: companyMaster?.pr_esi_limit,
        companyEsiEmployerPercent: companyMaster?.pr_esi_employer_percent
    });
    let esiEmployee = esiResult.esiEmployee;
    let esiEmployer = esiResult.esiEmployer;

    if ((salaryStructure as any).pr_has_components_division === 0) {
        pfEmployee = 0;
        pfEmployer = 0;
        esiEmployee = 0;
        esiEmployer = 0;
    }

    let professionalTax = typeof salaryStructure.pr_professional_tax === 'string'
        ? parseFloat(salaryStructure.pr_professional_tax)
        : (salaryStructure.pr_professional_tax || 0);

    if ((salaryStructure as any).pr_has_components_division === 0) {
        professionalTax = 0;
    }

    const standardDeductionAnnual = salaryStructure.pr_tax_regime === 'NEW' ? 75000 : 50000;
    const grossSalaryAnnual = monthlyGrossBeforeOT * 12;
    const pfEmployeeAnnual = monthlyPfEmployee * 12;
    const monthlyEsiEmployee = esiResult.monthlyEsiEmployee;
    const esiEmployeeAnnual = monthlyEsiEmployee * 12;
    const professionalTaxAnnual = professionalTax * 12;

    const taxableIncomeForTaxAnnual = salaryStructure.pr_tax_regime === 'NEW'
        ? grossSalaryAnnual - standardDeductionAnnual
        : grossSalaryAnnual - standardDeductionAnnual - pfEmployeeAnnual - esiEmployeeAnnual - professionalTaxAnnual;

    let incomeTaxAnnual = 0;
    if (taxableIncomeForTaxAnnual > 0) {
        if (salaryStructure.pr_tax_regime === 'NEW') {
            if (taxableIncomeForTaxAnnual <= 300000) {
                incomeTaxAnnual = 0;
            } else if (taxableIncomeForTaxAnnual <= 700000) {
                incomeTaxAnnual = (taxableIncomeForTaxAnnual - 300000) * 0.05;
            } else if (taxableIncomeForTaxAnnual <= 1000000) {
                incomeTaxAnnual = 400000 * 0.05 + (taxableIncomeForTaxAnnual - 700000) * 0.10;
            } else if (taxableIncomeForTaxAnnual <= 1200000) {
                incomeTaxAnnual = 400000 * 0.05 + 300000 * 0.10 + (taxableIncomeForTaxAnnual - 1000000) * 0.15;
            } else if (taxableIncomeForTaxAnnual <= 1500000) {
                incomeTaxAnnual = 400000 * 0.05 + 300000 * 0.10 + 200000 * 0.15 + (taxableIncomeForTaxAnnual - 1200000) * 0.20;
            } else {
                incomeTaxAnnual = 400000 * 0.05 + 300000 * 0.10 + 200000 * 0.15 + 300000 * 0.20 + (taxableIncomeForTaxAnnual - 1500000) * 0.30;
            }
        } else {
            if (taxableIncomeForTaxAnnual <= 250000) {
                incomeTaxAnnual = 0;
            } else if (taxableIncomeForTaxAnnual <= 500000) {
                incomeTaxAnnual = (taxableIncomeForTaxAnnual - 250000) * 0.05;
            } else if (taxableIncomeForTaxAnnual <= 1000000) {
                incomeTaxAnnual = 250000 * 0.05 + (taxableIncomeForTaxAnnual - 500000) * 0.20;
            } else {
                incomeTaxAnnual = 250000 * 0.05 + 500000 * 0.20 + (taxableIncomeForTaxAnnual - 1000000) * 0.30;
            }
        }
    }

    if (salaryStructure.pr_tax_regime === 'NEW') {
        if (taxableIncomeForTaxAnnual <= 700000) incomeTaxAnnual = 0;
    } else {
        if (taxableIncomeForTaxAnnual <= 500000) incomeTaxAnnual = 0;
    }

    let incomeTaxMonthly = incomeTaxAnnual / 12;
    if (salaryStructure.pr_tds && parseFloat(salaryStructure.pr_tds) > 0) {
        incomeTaxMonthly = parseFloat(salaryStructure.pr_tds);
    }

    let incomeTax = (incomeTaxMonthly / standardWorkingDaysPerMonth) * presentDays;
    if (!hasComponentsDivision) {
        incomeTax = 0;
    }
    const professionalTaxProRated = professionalTax;
    const totalDeductions = pfEmployee + esiEmployee + professionalTaxProRated + incomeTax + customDeductionAmount + advanceDeductionAmount + messDeductionAmount;

    let roundedBasic = Math.round(basicSalary * 100) / 100;
    let roundedHra = Math.round(hra * 100) / 100;
    let roundedConveyance = Math.round(conveyance * 100) / 100;
    let roundedMedical = Math.round(medical * 100) / 100;
    let roundedDa = Math.round(da * 100) / 100;
    let roundedLta = Math.round(lta * 100) / 100;
    let roundedOtherAllowance = Math.round(otherAllowance * 100) / 100;
    let roundedSpecialAllowance = Math.round(specialAllowance * 100) / 100;
    const roundedOtAmount = effectiveIncludeOT ? Math.round(otAmount * 100) / 100 : 0;
    const roundedIncentiveAmount = Math.round(incentiveAmount * 100) / 100;
    const roundedAdvancePaymentAmount = includeAdvanceGiven ? Math.round(advancePaymentAmount * 100) / 100 : 0;

    const isFullMonthAttendance = lopDays <= 0 && presentDays === standardWorkingDaysPerMonth && effectiveMonthlyGross > 0;
    if (isFullMonthAttendance) {
        if (!hasComponentsDivision) {
            roundedBasic = round2(effectiveMonthlyGross);
        } else {
            roundedBasic = round2(monthlyBasicSalary);
            roundedDa = round2(monthlyDa);
            roundedHra = round2(monthlyHra);
            roundedConveyance = round2(monthlyConveyance);
            roundedMedical = round2(monthlyMedical);
            roundedLta = hasExplicitStructCfg ? round2(monthlyLta) : roundedMedical;
            roundedOtherAllowance = round2(monthlyOtherAllowance);
            roundedSpecialAllowance = Math.max(0, round2(effectiveMonthlyGross - (roundedBasic + roundedDa + roundedHra + roundedConveyance + roundedMedical + (hasExplicitStructCfg ? roundedLta : 0) + roundedOtherAllowance)));
        }
    }

    const earnedBaseTotal = round2(roundedBasic + roundedDa + roundedHra + roundedConveyance + roundedMedical + (hasExplicitStructCfg ? roundedLta : 0) + roundedOtherAllowance + roundedSpecialAllowance);
    const useMonthlyFixedTarget = (lopDays > 0 || isFullMonthAttendance) && effectiveMonthlyGross > 0;
    const presentation = computeFixedStructurePresentation({
        hasComponentsDivision,
        fixedComponents: useMonthlyFixedTarget
            ? {
                basic: monthlyBasicSalary,
                hra: monthlyHra,
                conveyance: monthlyConveyance,
                medical: monthlyMedical,
                specialAllowance: monthlySpecialAllowance,
            }
            : {
                basic: roundedBasic,
                hra: roundedHra,
                conveyance: roundedConveyance,
                medical: roundedMedical,
                specialAllowance: roundedSpecialAllowance,
            },
        fixedBaseTotal: useMonthlyFixedTarget ? round2(effectiveMonthlyGross) : earnedBaseTotal,
        earnedBaseTotal,
        presentDays,
        lopDays,
        incentiveAmount: roundedIncentiveAmount,
        advancePaymentAmount: roundedAdvancePaymentAmount,
        totalDeductions,
    });

    const grossSalary = Math.round((roundedBasic + roundedDa + roundedHra + roundedConveyance + roundedMedical + (hasExplicitStructCfg ? roundedLta : 0) + roundedOtherAllowance + roundedSpecialAllowance + roundedOtAmount + roundedIncentiveAmount + roundedAdvancePaymentAmount) * 100) / 100;
    const roundedTotalDeductions = Math.round(totalDeductions * 100) / 100;
    const rawNetSalary = Math.round((grossSalary - roundedTotalDeductions) * 100) / 100;
    const netSalary = applyNetPayableRounding(rawNetSalary, netPayableRounding);

    let splitPercent1 = 0;
    let splitPercent2 = 0;
    let hasSplitHistory = false;
    if (splitHistory && splitHistory.length > 0) {
        const monthHist = splitHistory.find((h: any) => h.pr_payroll_month === payrollMonth);
        const chosen = monthHist || splitHistory[0];
        splitPercent1 = parseFloat(chosen.pr_split_1_percent) || 0;
        splitPercent2 = parseFloat(chosen.pr_split_2_percent) || 0;
        hasSplitHistory = true;
    }

    let calculatedSplit1 = 0;
    let calculatedSplit2 = 0;
    let calculatedSplit = 0;
    if (hasSplitHistory) {
        calculatedSplit1 = Math.round(((splitPercent1 / 100) * netSalary) * 100) / 100;
        calculatedSplit2 = Math.round(((splitPercent2 / 100) * netSalary) * 100) / 100;
        calculatedSplit = Math.round((calculatedSplit1 + calculatedSplit2) * 100) / 100;
    }
    const remainingAmount = Math.max(0, Math.round((netSalary - calculatedSplit) * 100) / 100);

    const bulkEndDate = `${payrollMonth}-${String(getDaysInMonth(year, month)).padStart(2, '0')}`;
    const resolvedCompanyId = companyMaster?.pr_company_id ?? empMaster?.pr_company_id ?? salaryStructure?.pr_company_id;

    return {
        companyId: resolvedCompanyId,
        employeeId,
        payrollMonth,
        fromDate: `${payrollMonth}-01`,
        toDate: bulkEndDate,
        deductionBasis: (salaryStructure as any).pr_deduction_basis || 'TOTAL_SALARY',
        salaryStructureId: salaryStructure.pr_salary_structure_id,
        totalWorkingDays,
        presentDays: Math.round(presentDays * 10) / 10,
        actualPresentDays: attendance.presentDays,
        lopDays,
        totalWorkHours: attendance.totalWorkHours || 0,
        basicSalary: roundedBasic,
        hra: roundedHra,
        conveyance: roundedConveyance,
        medical: roundedMedical,
        da: roundedDa,
        lta: roundedLta,
        otherAllowance: roundedOtherAllowance,
        specialAllowance: roundedSpecialAllowance,
        bonus: 0,
        isOtAssigned: isEmpOtGiven,
        otStatus: !isEmpOtGiven ? 'NOT_ASSIGNED' : (effectiveIncludeOT && eligibleOTHours > 0 ? 'ASSIGNED_HOURS' : 'ASSIGNED_ZERO'),
        otStatusLabel: !isEmpOtGiven ? 'NOT ASSIGNED' : (effectiveIncludeOT && eligibleOTHours > 0 ? `${(Math.round(eligibleOTHours * 100) / 100).toFixed(2)} hrs` : '0.00 hrs'),
        otAmount: effectiveIncludeOT ? Math.round(otAmount * 100) / 100 : 0,
        incentiveAmount: roundedIncentiveAmount,
        customDeductionAmount: Math.round(customDeductionAmount * 100) / 100,
        advanceDeductionAmount: includeAdvanceDeduction ? Math.round(advanceDeductionAmount * 100) / 100 : 0,
        messDeductionAmount: Math.round(messDeductionAmount * 100) / 100,
        advancePaymentAmount: includeAdvanceGiven ? roundedAdvancePaymentAmount : 0,
        otRatePerHour: isEmpOtGiven && effectiveIncludeOT && otRatePerHour > 0 ? Math.round(otRatePerHour * 100) / 100 : 0,
        otHours: isEmpOtGiven && effectiveIncludeOT && eligibleOTHours > 0 ? Math.round(eligibleOTHours * 100) / 100 : 0,
        otEligibleHours: isEmpOtGiven && effectiveIncludeOT && eligibleOTHours > 0 ? Math.round(eligibleOTHours * 100) / 100 : 0,
        otTotalHours: isEmpOtGiven && effectiveIncludeOT && otTotalHours > 0 ? Math.round(otTotalHours * 100) / 100 : 0,
        otSystemHours: isEmpOtGiven && effectiveIncludeOT ? systemOtHours : 0,
        otSystemAmount: isEmpOtGiven && effectiveIncludeOT ? systemOtAmount : 0,
        otCalculationMethod: !isEmpOtGiven ? 'not_assigned' : (effectiveIncludeOT ? otCalculationMethod : (decisionType === 'skip' ? 'skipped' : 'excluded')),
        otMessage: !isEmpOtGiven ? OT_NOT_ASSIGNED_MESSAGE : (effectiveIncludeOT ? (otMessage || undefined) : (decisionType === 'skip' ? 'Overtime skipped via OT Payout decision.' : 'Overtime excluded from calculation.')),
        ...(computeEarnedOtEvenIfExcluded ? { _ledgerEarnedOtHours: ledgerEarnedOtHours, _ledgerEarnedOtAmount: ledgerEarnedOtAmount } : {}),
        pfEmployee: Math.round(pfEmployee * 100) / 100,
        esiEmployee: Math.round(esiEmployee * 100) / 100,
        professionalTax: Math.round(professionalTaxProRated * 100) / 100,
        incomeTax: Math.round(incomeTax * 100) / 100,
        pfEmployer: Math.round(pfEmployer * 100) / 100,
        esiEmployer: Math.round(esiEmployer * 100) / 100,
        totalDeductions: roundedTotalDeductions,
        grossSalary,
        netSalary,
        netPayableRounding,
        ctcMonthly: salaryStructure.pr_ctc_monthly,
        splitAmount: calculatedSplit,
        splitAmount1: calculatedSplit1,
        splitAmount2: calculatedSplit2,
        remainingAmount,
        autoCLDays: attendance.autoCLDays,
        fullPresentDays: (attendance as any).fullPresentDays,
        halfDays: attendance.halfDays,
        weekOffDays: (attendance as any).weekOffDays || 0,
        paidLeaveDays: attendance.paidLeaveDays,
        absentDaysBreakdown: attendance.absentDays,
        unpaidLeaveDaysBreakdown: unpaidLeaveDays,
        latePenaltyDaysBreakdown: latePenaltyDays,
        absentDates: attendance.absentDates,
        unpaidLeaveDates: attendance.unpaidLeaveDates,
        penaltyDetails,
        dailyGrossRate: Math.round(dailyGrossRateVal * 100) / 100,
        ...presentation,
        hasComponentsDivision: hasComponentsDivision
    };
}

export interface BulkPayrollParams {
    employeeIds: (number | string)[];
    year: number;
    month: number;
    save?: boolean;
    createdBy?: string;
    includeOT?: boolean;
    includeAdvanceGiven?: boolean;
    includeAdvanceDeduction?: boolean;
    includeData?: boolean;
}

export interface BulkPayrollResult {
    processed: number;
    failed: number;
    errors: Array<{ employeeId: number; error: string }>;
    data?: PayrollCalculationData[];
}

/**
 * High-performance batch calculation and save for bulk payroll
 * Replaces N individual roundtrips with unified batch queries and single-transaction persistence.
 */
export async function calculatePayrollBulk(params: BulkPayrollParams): Promise<BulkPayrollResult> {
    const rawIds = (params.employeeIds || [])
        .map(id => parseInt(String(id), 10))
        .filter(id => !isNaN(id) && id > 0);
    const targetEmpIds = Array.from(new Set(rawIds));

    if (targetEmpIds.length === 0) {
        return { processed: 0, failed: 0, errors: [] };
    }

    const {
        year,
        month,
        save = true,
        createdBy = 'SYSTEM',
        includeOT = true,
        includeAdvanceGiven = true,
        includeAdvanceDeduction = true,
        includeData = true
    } = params;

    const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
    const lastDayOfMonth = new Date(year, month, 0).getDate();
    const endDate = `${year}-${String(month).padStart(2, '0')}-${String(lastDayOfMonth).padStart(2, '0')}`;
    const payrollMonth = `${year}-${String(month).padStart(2, '0')}`;

    // Ensure columns in pr_payroll once
    try {
        await ensurePayrollCols(pool);
        await ensureSalaryComponentsCols(pool);
        await ensureCompanyRoundingCol(pool);
        await ensureEmployeePanCol(pool);
    } catch (e) {
        console.error('Error ensuring columns in bulk payroll:', e);
    }

    const results: BulkPayrollResult = {
        processed: 0,
        failed: 0,
        errors: [],
        ...(includeData ? { data: [] } : {})
    };

    // Hoist company-scoped metadata caches across all chunks in this batch
    const companyMap = new Map<number, any>();
    const lateRuleMap = new Map<number, any>();
    const holidaysByCompany = new Map<number, any[]>();
    const companyOtRulesMap = new Map<number, OvertimeRuleRecord[]>();
    const fetchedCompanyIds = new Set<number>();

    // Process in chunks of 200 to bound SQL parameter arrays while minimizing remote RTTs
    const CHUNK_SIZE = 200;
    for (let c = 0; c < targetEmpIds.length; c += CHUNK_SIZE) {
        const chunkEmpIds = targetEmpIds.slice(c, c + CHUNK_SIZE);

        try {
            // 1. Fetch employee masters for this chunk
            const [empRows] = await pool.query<RowDataPacket[]>(
                `SELECT e.id, e.pr_employee_id, e.pr_first_name, e.pr_middle_name, e.pr_last_name, e.pr_company_id, e.pr_department_id,
                        e.pr_enable_custom_hours_salary, e.pr_custom_min_work_hours, e.pr_custom_work_interval_minutes,
                        COALESCE(e.pr_ot_applicable, 'NO') as pr_ot_applicable,
                        DATE_FORMAT(e.pr_ot_date, '%Y-%m-%d') as pr_ot_date_str,
                        e.pr_date_of_joining, e.pr_is_active, e.pr_employment_status,
                        d.pr_department_name
                 FROM pr_employee_master e
                 LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
                 WHERE e.id IN (?) OR e.pr_employee_id IN (?)`,
                [chunkEmpIds, chunkEmpIds]
            );

            const empByPk = new Map<number, RowDataPacket>();
            const empByBiz = new Map<string, RowDataPacket>();
            const allPks: number[] = [];
            const allBizIds: string[] = [];
            const companyIdSet = new Set<number>();

            for (const emp of empRows) {
                empByPk.set(emp.id, emp);
                if (emp.pr_employee_id) {
                    empByBiz.set(String(emp.pr_employee_id), emp);
                    allBizIds.push(String(emp.pr_employee_id));
                }
                allPks.push(emp.id);
                if (emp.pr_company_id) {
                    companyIdSet.add(emp.pr_company_id);
                }
            }

            const allLookupIds = Array.from(new Set([...allPks, ...chunkEmpIds, ...allBizIds.map(b => parseInt(b, 10)).filter(b => !isNaN(b))]));
            let companyIds = Array.from(companyIdSet);

            if (allLookupIds.length === 0) {
                for (const empId of chunkEmpIds) {
                    results.failed++;
                    results.errors.push({ employeeId: empId, error: 'Employee master record not found' });
                }
                continue;
            }

            if (companyIds.length === 0) {
                companyIds = [1];
            }

            const uncachedCompanyIds = companyIds.filter(id => !fetchedCompanyIds.has(id));
            if (uncachedCompanyIds.length > 0) {
                await ensureCompanyAutoSundayCol(pool);
                await ensureCompanyRoundingCol(pool);
            }

            // 2. Parallel batch fetch of per-chunk tables (+ company tables only on first encounter)
            const [
                companyConfigsRes,
                lateRulesRes,
                holidaysRes,
                companyOtRes,
                salaryStructuresRes,
                overtimeRulesRes,
                attendanceRes,
                allocationsRes,
                requestsRes,
                shiftAssignmentsRes,
                incentivesRes,
                deductionsRes,
                advDeductionsRes,
                advPaymentsRes,
                savedPayrollsRes,
                splitHistoriesRes,
                otDecisionsRes
            ] = await Promise.all([
                uncachedCompanyIds.length > 0
                    ? pool.query<RowDataPacket[]>('SELECT * FROM pr_company_master WHERE pr_company_id IN (?)', [uncachedCompanyIds])
                    : Promise.resolve([[] as RowDataPacket[], null]),
                uncachedCompanyIds.length > 0
                    ? pool.query<RowDataPacket[]>('SELECT * FROM pr_late_penalty_rules WHERE pr_company_id IN (?) AND pr_is_active = 1', [uncachedCompanyIds])
                    : Promise.resolve([[] as RowDataPacket[], null]),
                uncachedCompanyIds.length > 0
                    ? pool.query<RowDataPacket[]>(
                        'SELECT * FROM pr_holiday_master WHERE pr_company_id IN (?) AND pr_is_active = 1 AND pr_holiday_date >= ? AND pr_holiday_date <= ?',
                        [uncachedCompanyIds, startDate, endDate]
                    )
                    : Promise.resolve([[] as RowDataPacket[], null]),
                uncachedCompanyIds.length > 0
                    ? pool.query<RowDataPacket[]>(
                        `SELECT *, DATE_FORMAT(pr_ot_date, '%Y-%m-%d') as pr_ot_date_str, DATE_FORMAT(pr_created_at, '%Y-%m-%d') as pr_created_at_str 
                         FROM pr_overtime_rules 
                         WHERE pr_attendance_id IS NULL AND pr_employee_id IS NULL AND pr_company_id IN (?)
                         ORDER BY CASE WHEN pr_ot_date IS NOT NULL THEN 0 ELSE 1 END ASC, COALESCE(DATE(pr_ot_date), DATE(pr_created_at)) DESC, pr_ot_rule_id DESC`,
                        [uncachedCompanyIds]
                    )
                    : Promise.resolve([[] as RowDataPacket[], null]),
                pool.query<RowDataPacket[]>(
                    'SELECT * FROM pr_salary_structure WHERE pr_employee_id IN (?) AND pr_is_active = 1 ORDER BY pr_effective_from DESC',
                    [allLookupIds]
                ),
                pool.query<RowDataPacket[]>(
                    `SELECT *, DATE_FORMAT(pr_ot_date, '%Y-%m-%d') as pr_ot_date_str, DATE_FORMAT(pr_created_at, '%Y-%m-%d') as pr_created_at_str 
                     FROM pr_overtime_rules 
                     WHERE pr_attendance_id IS NULL AND pr_employee_id IN (?) 
                     ORDER BY CASE WHEN pr_ot_date IS NOT NULL THEN 0 ELSE 1 END ASC, COALESCE(DATE(pr_ot_date), DATE(pr_created_at)) DESC, pr_ot_rule_id DESC`,
                    [allLookupIds]
                ),
                pool.query<RowDataPacket[]>(
                    'SELECT * FROM pr_attendance WHERE pr_employee_id IN (?) AND pr_attendance_date >= ? AND pr_attendance_date <= ?',
                    [allLookupIds, startDate, endDate]
                ),
                pool.query<RowDataPacket[]>(
                    `SELECT * FROM pr_leave_allocation 
                     WHERE pr_employee_id IN (?) AND pr_is_active = 1
                     AND ((pr_from_date <= ? AND pr_to_date >= ?) OR (pr_from_date >= ? AND pr_from_date <= ?))`,
                    [allLookupIds, endDate, startDate, startDate, endDate]
                ),
                pool.query<RowDataPacket[]>(
                    `SELECT LR.*, LTM.pr_is_paid
                     FROM pr_leave_request LR
                     INNER JOIN pr_leave_type_master LTM ON LR.pr_leave_type_id = LTM.pr_leave_type_id
                     WHERE LR.pr_employee_id IN (?) AND LR.pr_status = 'APPROVED'
                     AND ((LR.pr_from_date <= ? AND LR.pr_to_date >= ?) OR (LR.pr_from_date >= ? AND LR.pr_from_date <= ?))`,
                    [allLookupIds, endDate, startDate, startDate, endDate]
                ),
                (async () => {
                    const sql = `SELECT sa.pr_employee_id, sa.pr_from_date, sa.pr_to_date, s.pr_start_time, s.pr_end_time, s.pr_grace_out_minutes, s.pr_is_night_shift,
                            s.pr_is_saturday_short_day, s.pr_short_days, s.pr_saturday_start_time, s.pr_saturday_end_time, s.pr_saturday_grace_out_minutes, s.pr_saturday_full_day_hours
                     FROM pr_shift_assignment sa
                     INNER JOIN pr_shift_master s ON sa.pr_shift_id = s.pr_shift_id
                     WHERE sa.pr_employee_id IN (?) AND sa.pr_is_active = 1 AND s.pr_is_active = 1
                     AND sa.pr_from_date <= ? AND sa.pr_to_date >= ?`;
                    try {
                        return await pool.query<RowDataPacket[]>(sql, [allLookupIds, endDate, startDate]);
                    } catch (err: any) {
                        if (err?.code === 'ER_BAD_FIELD_ERROR' || err?.errno === 1054) {
                            return await pool.query<RowDataPacket[]>(
                                sql.replace('s.pr_short_days,', '')
                                    .replace('s.pr_saturday_grace_out_minutes,', '')
                                    .replace('s.pr_saturday_full_day_hours', 'NULL as pr_saturday_full_day_hours'),
                                [allLookupIds, endDate, startDate]
                            );
                        }
                        throw err;
                    }
                })(),
                pool.query<RowDataPacket[]>(
                    `SELECT pr_employee_id, COALESCE(SUM(pr_incentive_amount), 0) as total_incentive
                     FROM pr_incentive
                     WHERE pr_employee_id IN (?) AND pr_incentive_month = ? AND pr_status = 'APPROVED'
                     GROUP BY pr_employee_id`,
                    [allLookupIds, payrollMonth]
                ),
                pool.query<RowDataPacket[]>(
                    `SELECT d.pr_employee_id, COALESCE(SUM(d.pr_deduction_amount), 0) as total_deduction
                     FROM pr_deduction d
                     JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('d', 'e', { preference: 'pk_first' })}
                     WHERE d.pr_employee_id IN (?) AND d.pr_deduction_month = ? AND d.pr_status = 'APPROVED'
                       AND e.pr_is_active = 1 AND e.pr_employment_status = 'ACTIVE'
                     GROUP BY d.pr_employee_id`,
                    [allLookupIds, payrollMonth]
                ),
                includeAdvanceDeduction
                    ? pool.query<RowDataPacket[]>(
                        `SELECT ad.pr_employee_id, ad.pr_advance_type, ad.pr_amount
                         FROM pr_advance_deductions ad
                         WHERE ad.pr_employee_id IN (?)
                         AND DATE_FORMAT(COALESCE(ad.pr_from_date, ad.pr_created_at), '%Y-%m') = ?`,
                        [allLookupIds, payrollMonth]
                    )
                    : Promise.resolve([[] as RowDataPacket[], null]),
                includeAdvanceGiven
                    ? pool.query<RowDataPacket[]>(
                        `SELECT pr_employee_id, COALESCE(SUM(pr_amount), 0) as total_adv_pay
                         FROM pr_advance_payments
                         WHERE pr_employee_id IN (?)
                         AND DATE_FORMAT(pr_date_given, '%Y-%m') = ?
                         GROUP BY pr_employee_id`,
                        [allLookupIds, payrollMonth]
                    )
                    : Promise.resolve([[] as RowDataPacket[], null]),
                pool.query<RowDataPacket[]>(
                    'SELECT * FROM pr_payroll WHERE pr_employee_id IN (?) AND pr_payroll_month = ?',
                    [allLookupIds, payrollMonth]
                ),
                pool.query<RowDataPacket[]>(
                    'SELECT * FROM payroll_split_history WHERE pr_employee_id IN (?) ORDER BY pr_payroll_month DESC, id DESC',
                    [allLookupIds]
                ),
                companyIds.length > 0
                    ? pool.query<RowDataPacket[]>(
                        `SELECT pr_company_id, pr_employee_id, pr_decision, pr_amount
                             FROM pr_ot_salary_decisions
                             WHERE pr_company_id IN (?) AND pr_salary_month = ?`,
                        [companyIds, payrollMonth]
                    ).catch(() => [[] as RowDataPacket[], null])
                    : Promise.resolve([[] as RowDataPacket[], null])
            ]);

            if (uncachedCompanyIds.length > 0) {
                uncachedCompanyIds.forEach(id => fetchedCompanyIds.add(id));
                (companyConfigsRes[0] || []).forEach(c => companyMap.set(c.pr_company_id, c));
                (lateRulesRes[0] || []).forEach(r => lateRuleMap.set(r.pr_company_id, r));
                (holidaysRes[0] || []).forEach(h => {
                    if (!holidaysByCompany.has(h.pr_company_id)) {
                        holidaysByCompany.set(h.pr_company_id, []);
                    }
                    holidaysByCompany.get(h.pr_company_id)!.push(h);
                });
                (companyOtRes[0] || []).forEach(r => {
                    if (r.pr_company_id) {
                        const cId = Number(r.pr_company_id);
                        if (!companyOtRulesMap.has(cId)) companyOtRulesMap.set(cId, []);
                        companyOtRulesMap.get(cId)!.push(r as OvertimeRuleRecord);
                    }
                });
            }

            const salaryStructures = salaryStructuresRes[0];
            const overtimeRules = overtimeRulesRes[0];
            const attendanceRows = attendanceRes[0];
            const allocations = allocationsRes[0];
            const requests = requestsRes[0];
            const shiftAssignments = shiftAssignmentsRes[0];
            const incentives = incentivesRes[0];
            const deductions = deductionsRes[0];
            const advDeductionRows = advDeductionsRes[0] || [];
            const advPayments = advPaymentsRes[0] || [];
            const savedPayrolls = savedPayrollsRes[0];
            const splitHistories = splitHistoriesRes[0];
            const otDecisionMap = new Map<string, SalaryOTDecision>();
            (otDecisionsRes?.[0] || []).forEach((r: any) => {
                const decKey = `${Number(r.pr_company_id)}:${Number(r.pr_employee_id)}`;
                otDecisionMap.set(decKey, {
                    employeeId: Number(r.pr_employee_id),
                    decision: r.pr_decision,
                    amount: Number(r.pr_amount || 0),
                    remarks: null
                });
            });

            // Build fast lookup index maps
            const salaryStructureMap = new Map<any, any>();
            salaryStructures.forEach(s => {
                const empKey = String(s.pr_employee_id);
                if (!salaryStructureMap.has(empKey)) {
                    salaryStructureMap.set(empKey, {
                        ...s,
                        pr_salary_structure_id: parseInt(s.pr_salary_structure_id) || 0,
                        pr_employee_id: parseInt(s.pr_employee_id) || 0,
                        pr_ctc_annual: parseFloat(s.pr_ctc_annual) || 0,
                        pr_ctc_monthly: parseFloat(s.pr_ctc_monthly) || 0,
                    });
                }
            });

            const otRulesByEmp = new Map<string, OvertimeRuleRecord[]>();
            overtimeRules.forEach(r => {
                if (r.pr_employee_id) {
                    const k = String(r.pr_employee_id);
                    if (!otRulesByEmp.has(k)) otRulesByEmp.set(k, []);
                    otRulesByEmp.get(k)!.push(r as OvertimeRuleRecord);
                }
            });

            const savedPayrollMap = new Map<any, any>();
            savedPayrolls.forEach(p => savedPayrollMap.set(String(p.pr_employee_id), p));

            const attendanceByEmp = new Map<any, any[]>();
            attendanceRows.forEach(a => {
                const k = String(a.pr_employee_id);
                if (!attendanceByEmp.has(k)) attendanceByEmp.set(k, []);
                attendanceByEmp.get(k)!.push(a);
            });

            const allocationsByEmp = new Map<any, any[]>();
            allocations.forEach(al => {
                const k = String(al.pr_employee_id);
                if (!allocationsByEmp.has(k)) allocationsByEmp.set(k, []);
                allocationsByEmp.get(k)!.push(al);
            });

            const requestsByEmp = new Map<any, any[]>();
            requests.forEach(r => {
                const k = String(r.pr_employee_id);
                if (!requestsByEmp.has(k)) requestsByEmp.set(k, []);
                requestsByEmp.get(k)!.push(r);
            });

            const shiftsByEmp = new Map<any, any[]>();
            shiftAssignments.forEach(s => {
                const k = String(s.pr_employee_id);
                if (!shiftsByEmp.has(k)) shiftsByEmp.set(k, []);
                shiftsByEmp.get(k)!.push(s);
            });

            await enrichPayrollAttendanceRecords({
                rows: attendanceRows,
                getEmpContext: (row) => {
                    const rowEmpKey = String(row.pr_employee_id ?? '');
                    const matchedEmp = empByBiz.get(rowEmpKey) || empByPk.get(Number(rowEmpKey));
                    const cId = Number(row.pr_company_id ?? matchedEmp?.pr_company_id ?? 0);
                    const compCfg = cId > 0 ? companyMap.get(cId) : null;
                    const pk = matchedEmp?.id;
                    const biz = matchedEmp?.pr_employee_id;
                    const empShifts = [
                        ...(pk != null ? (shiftsByEmp.get(String(pk)) || []) : []),
                        ...(biz != null && String(biz) !== String(pk) ? (shiftsByEmp.get(String(biz)) || []) : [])
                    ];
                    return {
                        empKeys: [pk, biz, row.pr_employee_id],
                        companyId: cId || null,
                        empMaster: matchedEmp ? { ...matchedEmp, company_full_day_hours: compCfg?.pr_full_day_hours } : null,
                        shiftAssignments: empShifts
                    };
                }
            });

            const incentivesMap = new Map<any, number>();
            incentives.forEach(i => incentivesMap.set(String(i.pr_employee_id), parseFloat(i.total_incentive) || 0));

            const deductionsMap = new Map<any, number>();
            deductions.forEach(d => deductionsMap.set(String(d.pr_employee_id), parseFloat(d.total_deduction) || 0));

            const advPaymentsMap = new Map<any, number>();
            advPayments.forEach(p => advPaymentsMap.set(String(p.pr_employee_id), parseFloat(p.total_adv_pay) || 0));

            const advDeductionsByEmp = new Map<any, any[]>();
            advDeductionRows.forEach(ad => {
                const k = String(ad.pr_employee_id);
                if (!advDeductionsByEmp.has(k)) advDeductionsByEmp.set(k, []);
                advDeductionsByEmp.get(k)!.push(ad);
            });

            const splitHistoryByEmp = new Map<any, any[]>();
            splitHistories.forEach(sh => {
                const k = String(sh.pr_employee_id);
                if (!splitHistoryByEmp.has(k)) splitHistoryByEmp.set(k, []);
                splitHistoryByEmp.get(k)!.push(sh);
            });

            const chunkCalculated: PayrollCalculationData[] = [];

            // 3. Pure in-memory calculation for each employee in chunk
            for (const empId of chunkEmpIds) {
                try {
                    const empMaster = empByPk.get(empId) || empByBiz.get(String(empId));
                    if (!empMaster) {
                        results.failed++;
                        results.errors.push({ employeeId: empId, error: 'Employee not found' });
                        continue;
                    }

                    const empPk = empMaster.id;
                    const empBizId = empMaster.pr_employee_id ? String(empMaster.pr_employee_id) : null;
                    const companyId = empMaster.pr_company_id || 1;
                    const compConfig = companyMap.get(companyId) || {};

                    // Salary Structure
                    const salaryStructure = salaryStructureMap.get(String(empPk)) ||
                        (empBizId ? salaryStructureMap.get(empBizId) : null);
                    if (!salaryStructure) {
                        results.failed++;
                        results.errors.push({ employeeId: empId, error: 'No active salary structure found for employee' });
                        continue;
                    }

                    // Date-aware Overtime Rules History (always merge company rules so YES employees without an active individual rule fall back to Company Rule)
                    const dedupEmpRules = new Map<number, OvertimeRuleRecord>();
                    for (const rule of (otRulesByEmp.get(String(empPk)) || [])) {
                        if (rule.pr_ot_rule_id != null) dedupEmpRules.set(Number(rule.pr_ot_rule_id), rule);
                    }
                    if (empBizId) {
                        for (const rule of (otRulesByEmp.get(empBizId) || [])) {
                            if (rule.pr_ot_rule_id != null) dedupEmpRules.set(Number(rule.pr_ot_rule_id), rule);
                        }
                    }
                    for (const compRule of (companyOtRulesMap.get(companyId) || [])) {
                        if (compRule.pr_ot_rule_id != null && !dedupEmpRules.has(Number(compRule.pr_ot_rule_id))) {
                            dedupEmpRules.set(Number(compRule.pr_ot_rule_id), compRule);
                        }
                    }
                    const empOtHistory = Array.from(dedupEmpRules.values());

                    const rateRuleInHistory = empOtHistory.find(r => Number(r.pr_is_active) !== 0 && parseFloat(String(r.pr_ot_rate_per_hour || 0)) > 0);
                    const histFallbackRate =
                        (rateRuleInHistory ? parseFloat(String(rateRuleInHistory.pr_ot_rate_per_hour)) : 0) ||
                        (empOtHistory.length === 0 && salaryStructure?.pr_ot_rate_per_hour ? parseFloat(String(salaryStructure.pr_ot_rate_per_hour)) : 0);

                    const empMasterForOt: any = {
                        ...empMaster,
                        pr_ot_date: empMaster.pr_ot_date_str || null,
                        company_full_day_hours: compConfig.pr_full_day_hours
                    };
                    const periodResolvedOt = resolveEffectiveOvertimeRuleForDate(empOtHistory, endDate, {
                        empOtApplicable: empMasterForOt.pr_ot_applicable,
                        empOtDate: empMasterForOt.pr_ot_date,
                        defaultRate: histFallbackRate
                    });
                    const otRule = periodResolvedOt.rule;

                    // Attendance rows (preserve raw stored OT hours so date-aware engine handles mid-month rule switches cleanly)
                    const empRawAtt = (attendanceByEmp.get(String(empPk)) || []).concat(
                        (empBizId && empBizId !== String(empPk) ? (attendanceByEmp.get(empBizId) || []) : [])
                    );

                    // Filter joining date if set
                    const joiningDateStr = empMaster.pr_date_of_joining ? normalizeDate(empMaster.pr_date_of_joining) : '';
                    const validAttRows = empRawAtt.filter(a => !joiningDateStr || normalizeDate(a.pr_attendance_date) >= joiningDateStr);

                    // Employee allocations, requests, shifts
                    const empAllocations = (allocationsByEmp.get(String(empPk)) || []).concat(
                        (empBizId && empBizId !== String(empPk) ? (allocationsByEmp.get(empBizId) || []) : [])
                    );
                    const empRequests = (requestsByEmp.get(String(empPk)) || []).concat(
                        (empBizId && empBizId !== String(empPk) ? (requestsByEmp.get(empBizId) || []) : [])
                    );
                    const empShifts = (shiftsByEmp.get(String(empPk)) || []).concat(
                        (empBizId && empBizId !== String(empPk) ? (shiftsByEmp.get(empBizId) || []) : [])
                    );

                    // Company holidays for employee department
                    const rawHolidays = holidaysByCompany.get(companyId) || [];
                    const empDeptName = empMaster.pr_department_name ? String(empMaster.pr_department_name).trim() : null;
                    const holidayMap = new Map<string, any>();
                    rawHolidays.forEach(h => {
                        const isAllCompany = isHolidayAllCompany(h.pr_applicable_branch);
                        if (doesHolidayApplyToDepartment(h.pr_applicable_branch, empDeptName)) {
                            const normDate = normalizeDate(h.pr_holiday_date);
                            if (!holidayMap.has(normDate) || !isAllCompany) {
                                holidayMap.set(normDate, h);
                            }
                        }
                    });

                    const salaryBasis = compConfig.pr_salary_calculation_basis || 'calendar_days';
                    const autoSundayWeekOff: AutoSundayCompanyLike = {
                        pr_auto_sunday_week_off: compConfig.pr_auto_sunday_week_off === 1 ? 1 : 0,
                        pr_auto_sunday_week_off_until: compConfig.pr_auto_sunday_week_off_until || null,
                        pr_auto_sunday_week_off_history: compConfig.pr_auto_sunday_week_off_history ?? null,
                    };
                    const isCustomHoursEnabled = empMaster.pr_enable_custom_hours_salary === 1 ||
                        (parseFloat(empMaster.pr_custom_min_work_hours) > 0) ||
                        (parseInt(empMaster.pr_custom_work_interval_minutes) > 0);
                    const isOtAssigned = periodResolvedOt.isEligible;

                    // Attendance summary calculation
                    const attSummary = computeAttendanceSummaryFromRecords({
                        year,
                        month,
                        lastDayOfMonth,
                        empMaster: empMasterForOt,
                        salaryBasis,
                        autoSundayWeekOff,
                        isCustomHoursEnabled,
                        isOtAssigned,
                        otRatePerHour: periodResolvedOt.ratePerHour || histFallbackRate,
                        otRules: otRule,
                        otRulesHistory: empOtHistory,
                        historicalFallbackRate: histFallbackRate,
                        periodEndDate: endDate,
                        attendanceRecords: validAttRows,
                        allocations: empAllocations,
                        requests: empRequests,
                        shiftAssignments: empShifts,
                        holidayMap
                    });

                    // Advance deductions (mess and other)
                    let messDeductionAmount = 0;
                    let advanceDeductionAmount = 0;
                    if (includeAdvanceDeduction) {
                        const empAdvDeds = (advDeductionsByEmp.get(String(empPk)) || []).concat(
                            (empBizId && empBizId !== String(empPk) ? (advDeductionsByEmp.get(empBizId) || []) : [])
                        );
                        for (const ad of empAdvDeds) {
                            const amt = parseFloat(ad.pr_amount) || 0;
                            if (String(ad.pr_advance_type || '').toUpperCase().includes('MESS')) {
                                messDeductionAmount += amt;
                            } else {
                                advanceDeductionAmount += amt;
                            }
                        }
                    }

                    // Advance payment
                    const advancePaymentAmount = includeAdvanceGiven
                        ? (advPaymentsMap.get(String(empPk)) || (empBizId ? advPaymentsMap.get(empBizId) : 0) || 0)
                        : 0;

                    // Incentive & Custom deduction
                    const incentiveAmount = incentivesMap.get(String(empPk)) || (empBizId ? incentivesMap.get(empBizId) : 0) || 0;
                    const customDeductionAmount = deductionsMap.get(String(empPk)) || (empBizId ? deductionsMap.get(empBizId) : 0) || 0;

                    // Saved payroll
                    const savedPayroll = savedPayrollMap.get(String(empPk)) || (empBizId ? savedPayrollMap.get(empBizId) : null);

                    // Split history
                    const splitHistory = (splitHistoryByEmp.get(String(empPk)) || []).concat(
                        (empBizId && empBizId !== String(empPk) ? (splitHistoryByEmp.get(empBizId) || []) : [])
                    );

                    const lateRule = lateRuleMap.get(companyId);
                    const ledgerEmpId = Number(empMaster.pr_employee_id || 0) || empPk;
                    const otSalaryDecision =
                        otDecisionMap.get(`${companyId}:${ledgerEmpId}`) ??
                        otDecisionMap.get(`${companyId}:${empPk}`) ??
                        null;

                    const payrollData = computePayrollDataFromContext({
                        employeeId: empPk,
                        year,
                        month,
                        salaryStructure,
                        companyMaster: compConfig,
                        attendance: {
                            ...attSummary,
                            dailyRecords: validAttRows
                        },
                        lateRule,
                        otRule,
                        otRulesHistory: empOtHistory,
                        empMaster: empMasterForOt,
                        historicalFallbackRate: histFallbackRate,
                        shiftAssignments: empShifts,
                        incentiveAmount,
                        customDeductionAmount,
                        advanceDeductionAmount,
                        messDeductionAmount,
                        advancePaymentAmount,
                        savedPayroll,
                        splitHistory,
                        includeOT,
                        includeAdvanceGiven,
                        includeAdvanceDeduction,
                        otSalaryDecision,
                        computeEarnedOtEvenIfExcluded: save
                    });

                    chunkCalculated.push(payrollData);
                    results.processed++;
                    if (results.data) {
                        const { _ledgerEarnedOtHours, _ledgerEarnedOtAmount, ...cleanPayroll } = payrollData as any;
                        void _ledgerEarnedOtHours;
                        void _ledgerEarnedOtAmount;
                        results.data.push(cleanPayroll);
                    }

                } catch (empErr: any) {
                    results.failed++;
                    results.errors.push({ employeeId: empId, error: empErr.message || 'Calculation error' });
                }
            }

            // 4. Batch Save chunk to database in single transaction
            if (save && chunkCalculated.length > 0) {
                const connection = await pool.getConnection();
                try {
                    await ensurePayrollCols(connection);
                    await connection.beginTransaction();

                    const successPks = chunkCalculated.map(p => p.employeeId);
                    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

                    // Delete existing records for these employees in this month
                    await connection.query(
                        'DELETE FROM pr_payroll WHERE pr_employee_id IN (?) AND pr_payroll_month = ?',
                        [successPks, payrollMonth]
                    );

                    // Prepare multi-row insert values
                    const rows = chunkCalculated.map(p => buildPayrollInsertRow(p, {
                        payrollType: 'MONTHLY',
                        createdBy,
                        now,
                        companyId: p.companyId ?? empByPk.get(p.employeeId)?.pr_company_id ?? null
                    }));

                    const insertSql = `
                        INSERT INTO pr_payroll (
                            ${PAYROLL_INSERT_COLUMNS.join(', ')}
                        ) VALUES ?
                    `;
                    await connection.query(insertSql, [rows]);

                    // Auto CL entitlement update if any
                    for (const p of chunkCalculated) {
                        if (p.autoCLDays && p.autoCLDays > 0) {
                            try {
                                const yr = parseInt(p.payrollMonth.split('-')[0]);
                                const [clTypes] = await connection.query<RowDataPacket[]>(
                                    "SELECT pr_leave_type_id FROM pr_leave_type_master WHERE (pr_leave_code = 'CL' OR pr_leave_name LIKE '%Casual%') AND pr_is_active = 1 LIMIT 1"
                                );
                                if (clTypes.length > 0) {
                                    await connection.query(
                                        `UPDATE pr_employee_leave_entitlement 
                                         SET pr_used = pr_used + ?, pr_balance = pr_balance - ?, pr_updated_at = ?, pr_updated_by = ?
                                         WHERE pr_employee_id = ? AND pr_leave_type_id = ? AND pr_year = ? AND pr_is_active = 1`,
                                        [p.autoCLDays, p.autoCLDays, now, createdBy, p.employeeId, clTypes[0].pr_leave_type_id, yr]
                                    );
                                }
                            } catch (clErr) {
                                console.error('Error updating auto CL entitlement in bulk save:', clErr);
                            }
                        }
                    }

                    // Batch activity logging for modified and newly inserted payroll records (1 query instead of N sequential RTTs)
                    const activityLogRows: any[][] = [];
                    const resolvedCreatedBy = await resolveChangedByName(createdBy);
                    for (const p of chunkCalculated) {
                        const oldP = savedPayrollMap.get(String(p.employeeId));
                        const empMaster = empByPk.get(p.employeeId);
                        const cId = p.companyId ?? empMaster?.pr_company_id;
                        if (cId) {
                            activityLogRows.push([
                                cId,
                                p.employeeId,
                                'Payroll',
                                'pr_payroll',
                                String(p.employeeId),
                                oldP ? 'UPDATE' : 'INSERT',
                                oldP ? JSON.stringify(oldP) : null,
                                JSON.stringify(p),
                                resolvedCreatedBy
                            ]);
                        }
                    }
                    if (activityLogRows.length > 0) {
                        try {
                            await connection.query(
                                `INSERT INTO pr_payroll_activity_logs (
                                    pr_company_id, pr_employee_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by
                                ) VALUES ?`,
                                [activityLogRows]
                            );
                        } catch (logErr) {
                            // Non-fatal
                        }
                    }

                    await connection.commit();

                    const ledgerSyncItems: SalaryOTSyncItem[] = chunkCalculated
                        .map((p: any) => {
                            const cId = Number(p.companyId ?? empByPk.get(p.employeeId)?.pr_company_id ?? 0);
                            if (!cId) return null;
                            const oldP = savedPayrollMap.get(String(p.employeeId));
                            return {
                                companyId: cId,
                                rawEmployeeId: Number(p.employeeId),
                                payrollType: 'MONTHLY' as const,
                                fromDate: startDate,
                                toDate: endDate,
                                prevPaidAmount: Number(oldP?.pr_ot_amount || 0),
                                paidAmount: Number(p.otAmount || 0),
                                earnedHoursInPeriod: Number(p._ledgerEarnedOtHours ?? p.otSystemHours ?? p.otEligibleHours ?? 0),
                                earnedAmountInPeriod: Number(p._ledgerEarnedOtAmount ?? p.otSystemAmount ?? p.otAmount ?? 0),
                                knownFullMonthEarned: true,
                                remarks: `Paid via Monthly Bulk Salary (${payrollMonth})`
                            };
                        })
                        .filter(Boolean) as SalaryOTSyncItem[];
                    if (ledgerSyncItems.length > 0) {
                        try {
                            await syncSalaryPeriodsOTLedger(ledgerSyncItems);
                        } catch (ledgerErr) {
                            console.error('Failed to sync OT ledger in monthly bulk save:', ledgerErr);
                        }
                    }
                } catch (saveErr) {
                    await connection.rollback();
                    console.error('Error batch saving payroll chunk:', saveErr);
                    throw saveErr;
                } finally {
                    connection.release();
                }
            }

        } catch (chunkErr: any) {
            console.error('Error processing bulk payroll chunk:', chunkErr);
            for (const empId of chunkEmpIds) {
                if (!results.errors.some(e => e.employeeId === empId)) {
                    results.failed++;
                    results.errors.push({ employeeId: empId, error: chunkErr.message || 'Chunk processing failed' });
                }
            }
        }
    }

    return results;
}

/**
 * Delete a payroll record for an employee for a specific month
 */
export async function deletePayroll(employeeId: number, payrollMonth: string, deletedBy: string | number = 'SYSTEM'): Promise<boolean> {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        const companyId = await getEmployeeCompanyId(employeeId);

        // 1. Get the payroll record first to check for auto CL usage
        const [rows] = await connection.query<RowDataPacket[]>(
            "SELECT * FROM pr_payroll WHERE pr_employee_id = ? AND pr_payroll_month = ?",
            [employeeId, payrollMonth]
        );

        if (rows.length === 0) {
            await connection.rollback();
            return false;
        }

        const oldPayroll = rows[0];

        // 2. Delete associated incentives for the same employee and month
        await connection.query(
            "DELETE FROM pr_incentive WHERE pr_employee_id = ? AND pr_incentive_month = ?",
            [employeeId, payrollMonth]
        );

        // 3. Delete associated deductions for the same employee and month
        await connection.query(
            "DELETE FROM pr_deduction WHERE pr_employee_id = ? AND pr_deduction_month = ?",
            [employeeId, payrollMonth]
        );

        // 4. Delete the payroll record
        await connection.query(
            "DELETE FROM pr_payroll WHERE pr_employee_id = ? AND pr_payroll_month = ?",
            [employeeId, payrollMonth]
        );

        // Note: Reverting auto CL is complex because we don't store EXACTLY how much auto CL was used 
        // in the main payroll table, only in logs or if we added a column.
        // Assuming for now we just delete the record.

        if (companyId && oldPayroll) {
            await logActivity(
                companyId,
                'Payroll',
                'pr_payroll',
                oldPayroll.pr_payroll_id,
                'DELETE',
                oldPayroll,
                null,
                deletedBy, // Using passed deletedBy instead of null
                employeeId,
                'pr_payroll_activity_logs'
            );
        }

        await connection.commit();
        if (companyId && oldPayroll && Number(oldPayroll.pr_ot_amount || 0) > 0) {
            try {
                const ledgerEmpId = await resolveCanonicalLedgerEmpId(companyId, Number(oldPayroll.pr_employee_id || employeeId));
                const payoutMonth = String(oldPayroll.pr_to_date || oldPayroll.pr_from_date || payrollMonth).slice(0, 7);
                await reverseOTPayout({
                    companyId,
                    employeeId: ledgerEmpId,
                    payoutMonth,
                    reverseAmount: Number(oldPayroll.pr_ot_amount),
                    payoutChannel: 'salary_calculation',
                });
            } catch (ledgerErr) {
                console.error('Failed to reverse OT ledger on payroll delete:', ledgerErr);
            }
        }
        return true;
    } catch (error) {
        await connection.rollback();
        console.error('Error deleting payroll:', error);
        throw error;
    } finally {
        connection.release();
    }
}

export const cleanNameField = (val: any): string => {
    if (!val) return '';
    const s = String(val).trim();
    return (s.toLowerCase() === 'null' || s.toLowerCase() === 'undefined') ? '' : s;
};

/**
 * Get payroll history for an employee
 */
export async function getPayrollHistory(employeeId?: number, payrollMonth?: string, companyId?: number, departmentId?: number, subcategoryId?: number, designationId?: number): Promise<any[]> {
    try {
        await ensureCompanyRoundingCol(pool);
        let query = `
            SELECT 
                p.*,
                e.pr_employee_code,
                e.pr_first_name,
                e.pr_middle_name,
                e.pr_last_name,
                e.pr_phone,
                e.pr_company_id,
                e.pr_subcategory_id,
                e.pr_designation_id,
                e.pr_salary_type,
                COALESCE(e.pr_ot_applicable, 'NO') as pr_ot_applicable,
                CASE 
                    WHEN COALESCE(e.pr_ot_applicable, 'NO') = 'YES' THEN 1 
                    ELSE 0 
                END as is_ot_assigned,
                COALESCE(
                    p.pr_payroll_type,
                    NULLIF(TRIM(e.pr_salary_type), ''),
                    CASE WHEN p.pr_payroll_month LIKE '% to %' THEN 'WEEKLY' ELSE 'MONTHLY' END
                ) as pr_payroll_type,
                c.pr_company_name,
                c.pr_net_payable_rounding,
                d.pr_department_name,
                sub.pr_subcategory_name,
                des.pr_designation_name,
                COALESCE(
                    (SELECT ebd.pr_bank_type FROM pr_employee_bank_details ebd WHERE ebd.pr_employee_id = e.id LIMIT 1),
                    (SELECT ebd.pr_bank_type FROM pr_employee_bank_details ebd WHERE ebd.pr_employee_id = e.pr_employee_id LIMIT 1)
                ) as pr_bank_type,
                COALESCE(ss.pr_has_components_division, 1) as pr_has_components_division
            FROM pr_payroll p
            INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('p', 'e', { preference: 'pk_first' })} AND e.pr_is_active = 1 AND e.pr_employment_status = 'ACTIVE' AND (e.pr_employee_type != 'DRIVER' OR e.pr_employee_type IS NULL)
            LEFT JOIN pr_company_master c ON e.pr_company_id = c.pr_company_id
            LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
            LEFT JOIN pr_department_subcategory_master sub ON e.pr_subcategory_id = sub.pr_subcategory_id
            LEFT JOIN pr_designation_master des ON e.pr_designation_id = des.pr_designation_id
            LEFT JOIN pr_salary_structure ss ON ss.pr_salary_structure_id = p.pr_salary_structure_id
            WHERE 1=1
        `;
        const params: any[] = [];

        if (employeeId) {
            query += ` AND p.pr_employee_id = ?`;
            params.push(employeeId);
        }

        if (payrollMonth) {
            query += ` AND p.pr_payroll_month LIKE ?`;
            params.push(`${payrollMonth}%`);
        }

        if (companyId) {
            query += ` AND e.pr_company_id = ?`;
            params.push(companyId);
        }

        if (departmentId) {
            query += ` AND e.pr_department_id = ?`;
            params.push(departmentId);
        }

        if (subcategoryId) {
            query += ` AND e.pr_subcategory_id = ?`;
            params.push(subcategoryId);
        }

        if (designationId) {
            query += ` AND e.pr_designation_id = ?`;
            params.push(designationId);
        }

        query += ` ORDER BY d.pr_department_name ASC, e.pr_first_name ASC, p.pr_payroll_month DESC`;

        const [rows] = await pool.query<RowDataPacket[]>(query, params);
        return rows.map(r => ({
            ...r,
            pr_first_name: cleanNameField(r.pr_first_name),
            pr_middle_name: cleanNameField(r.pr_middle_name),
            pr_last_name: cleanNameField(r.pr_last_name),
            pr_lop_days: parseFloat(r.pr_lop_days) || 0,
            pr_present_days: parseFloat(r.pr_present_days) || 0
        }));
    } catch (error) {
        console.error('Error fetching payroll history:', error);
        throw error;
    }
}

/**
 * Get detailed payroll information for an employee for a specific month
 */
async function attachAdvanceOpeningBalance(targetObj: any, employeeId: number, periodStr: string): Promise<void> {
    try {
        let startDateStr = '';
        const trimmed = String(periodStr || '').trim();
        if (trimmed.includes(' to ')) {
            startDateStr = trimmed.split(' to ')[0].trim();
        } else if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
            startDateStr = trimmed;
        } else {
            startDateStr = `${trimmed}-01`;
        }

        const [advPayBefore] = await pool.query<RowDataPacket[]>(
            `SELECT COALESCE(SUM(ap.pr_amount), 0) as total_given
             FROM pr_advance_payments ap
             INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('ap', 'e', { preference: 'pk_first', castAsChar: true })}
             WHERE (e.id = ? OR e.pr_employee_id = ?)
             AND DATE(ap.pr_date_given) < ?
             AND UPPER(COALESCE(ap.pr_advance_type, '')) NOT LIKE '%MESS%'`,
            [employeeId, employeeId, startDateStr]
        );
        const givenBefore = parseFloat(advPayBefore[0]?.total_given || '0');

        const [advDedBefore] = await pool.query<RowDataPacket[]>(
            `SELECT COALESCE(SUM(ad.pr_amount), 0) as total_deducted
             FROM pr_advance_deductions ad
             INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('ad', 'e', { preference: 'pk_first', castAsChar: true })}
             WHERE (e.id = ? OR e.pr_employee_id = ?)
             AND DATE(COALESCE(ad.pr_from_date, ad.pr_created_at)) < ?
             AND UPPER(COALESCE(ad.pr_advance_type, '')) NOT LIKE '%MESS%'`,
            [employeeId, employeeId, startDateStr]
        );
        const deductedBefore = parseFloat(advDedBefore[0]?.total_deducted || '0');

        targetObj.pr_old_advance = Math.max(0, round2(givenBefore - deductedBefore));
    } catch (e) {
        console.error('Error calculating opening advance balance:', e);
        targetObj.pr_old_advance = 0;
    }

    targetObj.pr_raw_advance_payment = targetObj.pr_advance_payment || 0;
    targetObj.pr_raw_advance_deduction = targetObj.pr_advance_deduction || 0;
}

function attachFixedSlipPresentation(payrollResult: any, row: any): void {
    const hasCompDiv = payrollResult.pr_has_components_division !== 0;
    const convEarned = (payrollResult.pr_conveyance !== undefined && payrollResult.pr_conveyance !== null)
        ? Number(payrollResult.pr_conveyance) || 0
        : 0;
    const medEarned = (payrollResult.pr_medical !== undefined && payrollResult.pr_medical !== null)
        ? Number(payrollResult.pr_medical) || 0
        : (Number(payrollResult.pr_lta) || 0);
    const daEarned = Number(payrollResult.pr_da) || 0;
    const rawLtaEarned = Number(payrollResult.pr_lta) || 0;
    const ltaEarned = rawLtaEarned > 0 && Math.abs(rawLtaEarned - medEarned) > 0.01 ? rawLtaEarned : 0;
    const otherEarned = Number(payrollResult.pr_other_allowance) || 0;
    const earnedBase = round2(
        (payrollResult.pr_basic_salary || 0) +
        daEarned +
        (payrollResult.pr_hra || 0) +
        convEarned +
        medEarned +
        ltaEarned +
        otherEarned +
        (payrollResult.pr_special_allowance || 0) +
        (payrollResult.pr_bonus || 0)
    );
    const isHourlySlip = payrollResult.pr_payroll_type === 'HOURLY' || payrollResult.pr_salary_type === 'HOURLY';
    const isMonthlySlip = !isHourlySlip && (
        payrollResult.pr_payroll_type === 'MONTHLY' ||
        (!payrollResult.pr_payroll_type && !String(payrollResult.pr_payroll_month || '').includes(' to ') && !/^\d{4}-\d{2}-\d{2}$/.test(String(payrollResult.pr_payroll_month || '')))
    );

    const savedLopDed = Number(payrollResult.pr_lop_deduction) || 0;
    const lopDaysVal = Number(payrollResult.pr_lop_days) || 0;
    const presentDaysVal = Number(payrollResult.pr_present_days) || 0;
    const ctcVal = Number(payrollResult.pr_ctc_monthly) || 0;
    const dailyRateVal = Number(payrollResult.pr_daily_gross_rate) || Number(payrollResult.pr_daily_rate) || 0;

    let fixedBaseTotal = earnedBase;
    if (!isHourlySlip) {
        if (savedLopDed > 0) {
            fixedBaseTotal = round2(earnedBase + savedLopDed);
        } else if (isMonthlySlip && lopDaysVal > 0 && ctcVal > earnedBase) {
            fixedBaseTotal = round2(ctcVal);
        } else if (!isMonthlySlip && lopDaysVal > 0) {
            if (dailyRateVal > 0) {
                fixedBaseTotal = round2(dailyRateVal * (presentDaysVal + lopDaysVal));
            } else if (presentDaysVal > 0 && earnedBase > 0) {
                fixedBaseTotal = round2((earnedBase / presentDaysVal) * (presentDaysVal + lopDaysVal));
            }
        }
    }

    let fixedComps = {
        basic: Number(payrollResult.pr_basic_salary) || 0,
        da: daEarned,
        hra: Number(payrollResult.pr_hra) || 0,
        conveyance: convEarned,
        medical: medEarned,
        lta: ltaEarned,
        otherAllowance: otherEarned,
        specialAllowance: Number(payrollResult.pr_special_allowance) || 0,
        bonus: Number(payrollResult.pr_bonus) || 0,
    };

    if (hasCompDiv && fixedBaseTotal > earnedBase) {
        const parsedSlipCfg = parseCompanySalaryComponentsConfig(row.pr_components_config);
        const useStructurePercents =
            (isMonthlySlip && (parsedSlipCfg !== null || row.pr_basic_percent != null || row.pr_hra_percent != null)) ||
            earnedBase <= 0;

        if (useStructurePercents && parsedSlipCfg) {
            const dynSlip = calculateDynamicSalaryComponents({
                grossMonthly: fixedBaseTotal,
                config: parsedSlipCfg,
            });
            fixedComps = {
                basic: dynSlip.amounts.basic,
                da: dynSlip.amounts.da,
                hra: dynSlip.amounts.hra,
                conveyance: dynSlip.amounts.conveyance,
                medical: dynSlip.amounts.medical,
                lta: dynSlip.amounts.lta,
                otherAllowance: dynSlip.amounts.otherAllowance,
                specialAllowance: dynSlip.amounts.specialAllowance,
                bonus: 0,
            };
        } else if (useStructurePercents) {
            const bPct = Number(row.pr_basic_percent) || 50;
            const hPct = Number(row.pr_hra_percent) || 0;
            const cPct = Number(row.pr_conveyance_percent ?? row.pr_da_percent) || 0;
            const mPct = Number(row.pr_medical_percent ?? row.pr_lta_percent) || 0;
            const b = fixedBaseTotal * (bPct / 100);
            const h = isMonthlySlip ? (b * (hPct / 100)) : (fixedBaseTotal * (hPct / 100));
            const c = isMonthlySlip ? Math.min(1600, b * (cPct / 100)) : (fixedBaseTotal * (cPct / 100));
            const m = isMonthlySlip ? (b * (mPct / 100)) : (fixedBaseTotal * (mPct / 100));
            const s = Math.max(0, fixedBaseTotal - (b + h + c + m));
            fixedComps = { basic: b, da: 0, hra: h, conveyance: c, medical: m, lta: 0, otherAllowance: 0, specialAllowance: s, bonus: 0 };
        } else {
            const ratio = fixedBaseTotal / earnedBase;
            fixedComps = {
                basic: fixedComps.basic * ratio,
                da: fixedComps.da * ratio,
                hra: fixedComps.hra * ratio,
                conveyance: fixedComps.conveyance * ratio,
                medical: fixedComps.medical * ratio,
                lta: fixedComps.lta * ratio,
                otherAllowance: fixedComps.otherAllowance * ratio,
                specialAllowance: fixedComps.specialAllowance * ratio,
                bonus: fixedComps.bonus * ratio,
            };
        }
    }

    const slipPresentation = computeFixedStructurePresentation({
        hasComponentsDivision: hasCompDiv,
        fixedComponents: fixedComps,
        fixedBaseTotal,
        earnedBaseTotal: earnedBase,
        presentDays: presentDaysVal,
        lopDays: isHourlySlip ? 0 : lopDaysVal,
        incentiveAmount: Number(payrollResult.pr_incentive_amount) || 0,
        advancePaymentAmount: Number(payrollResult.pr_advance_payment) || 0,
        totalDeductions: Number(payrollResult.pr_total_deductions) || 0,
    });

    payrollResult.fixed_basic_salary = slipPresentation.fixedBasicSalary;
    payrollResult.fixed_da = round2(fixedComps.da);
    payrollResult.fixed_hra = slipPresentation.fixedHra;
    payrollResult.fixed_conveyance = slipPresentation.fixedConveyance;
    payrollResult.fixed_medical = slipPresentation.fixedMedical;
    payrollResult.fixed_lta = round2(fixedComps.lta);
    payrollResult.fixed_other_allowance = round2(fixedComps.otherAllowance);
    payrollResult.fixed_special_allowance = slipPresentation.fixedSpecialAllowance;
    payrollResult.fixed_bonus = slipPresentation.fixedBonus;
    payrollResult.fixed_gross_salary = slipPresentation.fixedGrossSalary;
    payrollResult.effective_lop_deduction = savedLopDed > 0 ? savedLopDed : slipPresentation.lopDeduction;
    payrollResult.display_total_deductions = round2((Number(payrollResult.pr_total_deductions) || 0) + payrollResult.effective_lop_deduction);
}

export async function getPayrollDetails(employeeId: number, payrollMonth: string, payrollId?: number): Promise<any | null> {
    try {
        await ensurePayrollCols(pool);
        await ensureSalaryComponentsCols(pool);
        await ensureCompanyRoundingCol(pool);
        await ensureEmployeePanCol(pool);
        const query = `
            SELECT 
                p.*,
                COALESCE(
                    p.pr_payroll_type,
                    NULLIF(TRIM(e.pr_salary_type), ''),
                    CASE WHEN p.pr_payroll_month LIKE '% to %' THEN 'WEEKLY' ELSE 'MONTHLY' END
                ) as pr_payroll_type,
                e.pr_salary_type,
                COALESCE(e.pr_ot_applicable, 'NO') as pr_ot_applicable,
                e.pr_employee_id as raw_employee_id,
                e.pr_employee_code,
                e.pr_first_name,
                e.pr_middle_name,
                e.pr_last_name,
                e.pr_email,
                e.pr_phone,
                e.pr_pan_number,
                e.pr_date_of_joining,
                e.pr_department_id,
                d.pr_department_name,
                e.pr_subcategory_id,
                sub.pr_subcategory_name,
                e.pr_designation_id,
                des.pr_designation_name,
                e.pr_company_id,
                c.pr_company_name,
                c.pr_company_code,
                c.pr_address_line1 as pr_company_address,
                c.pr_address_line2 as pr_company_address_line2,
                c.pr_city as pr_company_city,
                c.pr_district as pr_company_district,
                c.pr_state as pr_company_state,
                c.pr_country as pr_company_country,
                c.pr_pincode as pr_company_pincode,
                c.pr_phone as company_phone,
                c.pr_email as company_email,
                c.pr_website as company_website,
                c.pr_logo_url,
                c.pr_payslip_format,
                c.pr_net_payable_rounding,
                ss.pr_salary_structure_id,
                COALESCE(p.pr_ctc_monthly, ss.pr_ctc_monthly) as pr_ctc_monthly,
                ss.pr_tax_regime,
                ss.pr_hourly_rate,
                ss.pr_daily_rate,
                COALESCE(ss.pr_has_components_division, 1) as pr_has_components_division,
                ss.pr_basic_percent,
                ss.pr_hra_percent,
                ss.pr_conveyance_percent,
                ss.pr_medical_percent,
                ss.pr_da_percent,
                ss.pr_lta_percent,
                ss.pr_other_allowance_percent,
                ss.pr_special_allowance_percent,
                ss.pr_components_config,
                ss.pr_bonus_percent,
                p.pr_total_work_hours,
                p.pr_hourly_rate as p_hourly_rate,
                ebd.pr_bank_name,
                ebd.pr_branch_name,
                ebd.pr_account_number,
                ebd.pr_ifsc_code,
                ebd.pr_upi_number,
                ebd.pr_pf_number,
                ebd.pr_esi_number,
                ebd.pr_pf_uan_number
            FROM pr_payroll p
            INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('p', 'e', { preference: 'pk_first' })}
            LEFT JOIN pr_company_master c ON e.pr_company_id = c.pr_company_id
            LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
            LEFT JOIN pr_department_subcategory_master sub ON e.pr_subcategory_id = sub.pr_subcategory_id
            LEFT JOIN pr_designation_master des ON e.pr_designation_id = des.pr_designation_id
            LEFT JOIN pr_salary_structure ss ON p.pr_salary_structure_id = ss.pr_salary_structure_id
            LEFT JOIN pr_employee_bank_details ebd ON ${sqlEmployeeJoinOn('ebd', 'e', { preference: 'pk_first' })}
            WHERE ${payrollId ? 'p.pr_payroll_id = ?' : '(p.pr_employee_id = ? OR e.pr_employee_id = ?) AND (p.pr_payroll_month = ? OR p.pr_payroll_month LIKE ?)'}
            LIMIT 1
        `;

        const queryParams = payrollId
            ? [payrollId]
            : [employeeId, employeeId, payrollMonth, `${payrollMonth}%`];

        let rows: RowDataPacket[] = [];
        try {
            const [result] = await pool.query<RowDataPacket[]>(query, queryParams);
            rows = result;
        } catch (queryErr: any) {
            if (queryErr.code === 'ER_BAD_FIELD_ERROR' && (queryErr.sqlMessage?.includes('pr_total_work_hours') || queryErr.sqlMessage?.includes('pr_hourly_rate'))) {
                const fallbackQuery = query
                    .replace('p.pr_total_work_hours,', '0 as pr_total_work_hours,')
                    .replace('p.pr_hourly_rate as p_hourly_rate,', '0 as p_hourly_rate,');
                const [fallbackResult] = await pool.query<RowDataPacket[]>(fallbackQuery, queryParams);
                rows = fallbackResult;
            } else {
                throw queryErr;
            }
        }

        if (rows.length === 0) {
            return null;
        }

        const [allPayrolls] = await pool.query<RowDataPacket[]>(
            `SELECT pr_payroll_id as payroll_id, pr_payroll_month as payroll_month, pr_net_salary as net_salary 
             FROM pr_payroll 
             WHERE pr_employee_id = ? 
             ORDER BY pr_payroll_month DESC`,
            [employeeId]
        );
        const row = rows[0];

        let liveOtRate = parseFloat(row.pr_ot_rate_per_hour) || 0;
        if (liveOtRate === 0 && row.pr_ot_applicable === 'YES') {
            try {
                const [rateRows] = await pool.query<RowDataPacket[]>(
                    `SELECT pr_ot_rate_per_hour FROM pr_overtime_rules 
                     WHERE (pr_employee_id = ? OR pr_employee_id = ?) AND pr_attendance_id IS NULL AND (pr_is_active = 1 OR pr_is_active IS NULL) AND pr_ot_rate_per_hour > 0 
                     ORDER BY pr_created_at DESC LIMIT 1`,
                    [employeeId, row.raw_employee_id || employeeId]
                );
                if (rateRows.length > 0 && rateRows[0].pr_ot_rate_per_hour) {
                    liveOtRate = parseFloat(rateRows[0].pr_ot_rate_per_hour) || 0;
                }
            } catch (err) { }
        }

        const isOtAssigned = (
            row.pr_ot_applicable === 'YES' ||
            (row.pr_ot_applicable !== 'NO' && (liveOtRate > 0 || parseFloat(row.pr_ot_amount) > 0)) ||
            parseFloat(row.pr_ot_amount) > 0
        );

        // Convert all numeric fields to numbers
        const payrollResult: any = {
            ...row,
            is_ot_assigned: isOtAssigned,
            pr_has_components_division: row.pr_has_components_division !== undefined ? Number(row.pr_has_components_division) : 1,
            pr_employee_id: String(row.raw_employee_id || row.pr_employee_id),
            raw_employee_id: row.raw_employee_id,
            pr_employee_code: row.pr_employee_code,
            pr_first_name: cleanNameField(row.pr_first_name),
            pr_middle_name: cleanNameField(row.pr_middle_name),
            pr_last_name: cleanNameField(row.pr_last_name),
            pr_company_id: row.pr_company_id !== undefined && row.pr_company_id !== null ? parseInt(row.pr_company_id, 10) : null,
            pr_deduction_basis: row.pr_deduction_basis || 'TOTAL_SALARY',
            pr_from_date: row.pr_from_date || null,
            pr_to_date: row.pr_to_date || null,
            pr_salary_structure_id: parseInt(row.pr_salary_structure_id) || 0,
            pr_total_working_days: parseInt(row.pr_total_working_days) || 0,
            pr_present_days: parseFloat(row.pr_present_days) || 0,
            pr_lop_days: parseFloat(row.pr_lop_days) || 0,
            pr_full_present_days: row.pr_full_present_days !== undefined && row.pr_full_present_days !== null ? (parseFloat(row.pr_full_present_days) || 0) : null,
            pr_half_days: parseFloat(row.pr_half_days) || 0,
            pr_week_off_days: row.pr_week_off_days !== undefined && row.pr_week_off_days !== null ? (parseFloat(row.pr_week_off_days) || 0) : null,
            pr_paid_leave_days: parseFloat(row.pr_paid_leave_days) || 0,
            pr_eligible_paid_leave_days: parseFloat(row.pr_eligible_paid_leave_days) || 0,
            pr_actual_present_days: row.pr_actual_present_days !== undefined && row.pr_actual_present_days !== null ? (parseFloat(row.pr_actual_present_days) || 0) : null,
            pr_absent_days: row.pr_absent_days !== undefined && row.pr_absent_days !== null ? (parseFloat(row.pr_absent_days) || 0) : null,
            pr_unpaid_leave_days: parseFloat(row.pr_unpaid_leave_days) || 0,
            pr_late_penalty_days: parseFloat(row.pr_late_penalty_days) || 0,
            pr_daily_gross_rate: parseFloat(row.pr_daily_gross_rate) || 0,
            pr_lop_deduction: parseFloat(row.pr_lop_deduction) || 0,
            pr_basic_salary: parseFloat(row.pr_basic_salary) || 0,
            pr_hra: parseFloat(row.pr_hra) || 0,
            pr_conveyance: parseFloat(row.pr_conveyance) || 0,
            pr_medical: parseFloat(row.pr_medical) || 0,
            pr_da: parseFloat(row.pr_da) || 0,
            pr_lta: parseFloat(row.pr_lta) || 0,
            pr_special_allowance: parseFloat(row.pr_special_allowance) || 0,
            pr_bonus: parseFloat(row.pr_bonus) || 0,
            pr_ot_amount: isOtAssigned ? (parseFloat(row.pr_ot_amount) || 0) : 0,
            pr_ot_hours: isOtAssigned ? (parseFloat(row.pr_ot_hours) || 0) : 0,
            pr_ot_rate_per_hour: isOtAssigned ? (liveOtRate || parseFloat(row.pr_ot_rate_per_hour) || 0) : 0,
            pr_system_ot_hours: parseFloat(row.pr_system_ot_hours) || 0,
            pr_system_ot_amount: parseFloat(row.pr_system_ot_amount) || 0,
            pr_pf_employee: parseFloat(row.pr_pf_employee) || 0,
            pr_esi_employee: parseFloat(row.pr_esi_employee) || 0,
            pr_professional_tax: parseFloat(row.pr_professional_tax) || 0,
            pr_income_tax: parseFloat(row.pr_income_tax) || 0,
            pr_pf_employer: parseFloat(row.pr_pf_employer) || 0,
            pr_esi_employer: parseFloat(row.pr_esi_employer) || 0,
            pr_total_deductions: parseFloat(row.pr_total_deductions) || 0,
            pr_gross_salary: parseFloat(row.pr_gross_salary) || 0,
            pr_net_salary: parseFloat(row.pr_net_salary) || 0,
            pr_net_payable_rounding: normalizeNetPayableRounding(row.pr_net_payable_rounding),
            pr_pan_number: row.pr_pan_number || null,
            pr_ctc_monthly: parseFloat(row.pr_ctc_monthly) || 0,
            pr_hourly_rate: parseFloat(row.pr_hourly_rate || row.p_hourly_rate) || 0,
            pr_daily_rate: parseFloat(row.pr_daily_rate) || 0,
            pr_total_work_hours: parseFloat(row.pr_total_work_hours) || 0,
            pr_regular_work_hours: parseFloat(row.pr_regular_work_hours) || 0,
            pr_payroll_type: row.pr_payroll_type,
            pr_salary_type: row.pr_salary_type,
            pr_incentive_amount: parseFloat(row.pr_incentive_amount) || 0,
            pr_custom_deduction_amount: parseFloat(row.pr_custom_deduction_amount) || 0,
            pr_advance_deduction: parseFloat(row.pr_advance_deduction) || 0,
            pr_mess_fees: parseFloat(row.pr_mess_fees) || 0,
            pr_advance_payment: parseFloat(row.pr_advance_payment) || 0,
            pr_split_amount: parseFloat(row.pr_split_amount) || 0,
            allPayrolls: allPayrolls.map(p => ({
                payroll_id: parseInt(p.payroll_id),
                payroll_month: p.payroll_month,
                net_salary: parseFloat(p.net_salary) || 0
            }))
        };

        // Fetch Advance & Mess deductions dynamically for this payroll month if available
        try {
            const isWeekly = payrollMonth.includes(' to ');
            let advDedQuery = '';
            let advDedParams: any[] = [];

            if (isWeekly) {
                const [fromDate, toDate] = payrollMonth.split(' to ').map(s => s.trim());
                advDedQuery = `SELECT 
                   COALESCE(SUM(CASE WHEN UPPER(COALESCE(ad.pr_advance_type, '')) LIKE '%MESS%' THEN ad.pr_amount ELSE 0 END), 0) as total_mess_ded,
                   COALESCE(SUM(CASE WHEN UPPER(COALESCE(ad.pr_advance_type, '')) NOT LIKE '%MESS%' THEN ad.pr_amount ELSE 0 END), 0) as total_adv_ded
                 FROM pr_advance_deductions ad
                 INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('ad', 'e', { preference: 'pk_first', castAsChar: true })}
                 WHERE (e.id = ? OR e.pr_employee_id = ?)
                AND (DATE(COALESCE(ad.pr_from_date, ad.pr_created_at)) >= ? AND DATE(COALESCE(ad.pr_from_date, ad.pr_created_at)) <= ?)`;
                advDedParams = [employeeId, employeeId, fromDate, toDate];
            } else {
                advDedQuery = `SELECT 
                   COALESCE(SUM(CASE WHEN UPPER(COALESCE(ad.pr_advance_type, '')) LIKE '%MESS%' THEN ad.pr_amount ELSE 0 END), 0) as total_mess_ded,
                   COALESCE(SUM(CASE WHEN UPPER(COALESCE(ad.pr_advance_type, '')) NOT LIKE '%MESS%' THEN ad.pr_amount ELSE 0 END), 0) as total_adv_ded
                 FROM pr_advance_deductions ad
                 INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('ad', 'e', { preference: 'pk_first', castAsChar: true })}
                 WHERE (e.id = ? OR e.pr_employee_id = ?)
                 AND (DATE_FORMAT(ad.pr_from_date, '%Y-%m') = ? OR DATE_FORMAT(ad.pr_created_at, '%Y-%m') = ?)`;
                advDedParams = [employeeId, employeeId, payrollMonth, payrollMonth];
            }

            const [advDedRows] = await pool.query<RowDataPacket[]>(advDedQuery, advDedParams);
            if (advDedRows && advDedRows.length > 0) {
                const totalMess = parseFloat(advDedRows[0].total_mess_ded || '0');
                const totalAdv = parseFloat(advDedRows[0].total_adv_ded || '0');

                payrollResult.pr_mess_fees = totalMess;
                payrollResult.pr_advance_deduction = totalAdv;

                payrollResult.pr_total_deductions =
                    (payrollResult.pr_pf_employee || 0) +
                    (payrollResult.pr_esi_employee || 0) +
                    (payrollResult.pr_professional_tax || 0) +
                    (payrollResult.pr_income_tax || 0) +
                    (payrollResult.pr_custom_deduction_amount || 0) +
                    payrollResult.pr_advance_deduction +
                    payrollResult.pr_mess_fees;

                payrollResult.pr_net_salary = applyNetPayableRounding(
                    Math.max(0, payrollResult.pr_gross_salary - payrollResult.pr_total_deductions),
                    payrollResult.pr_net_payable_rounding
                );
            }
        } catch (e) {
            console.error('Error fetching mess/advance details for PDF:', e);
        }

        // Fetch Advance Given (Payment) dynamically if not stored in the row or is 0
        if (!payrollResult.pr_advance_payment) {
            try {
                const isWeekly = payrollMonth.includes(' to ');
                let advPayQuery = '';
                let advPayParams: any[] = [];

                if (isWeekly) {
                    const [fromDate, toDate] = payrollMonth.split(' to ').map(s => s.trim());
                    advPayQuery = `SELECT COALESCE(SUM(pr_amount), 0) as total_adv_pay
                         FROM pr_advance_payments
                         WHERE pr_employee_id = ?
                         AND DATE(pr_date_given) >= ? AND DATE(pr_date_given) <= ?`;
                    advPayParams = [employeeId, fromDate, toDate];
                } else {
                    advPayQuery = `SELECT COALESCE(SUM(pr_amount), 0) as total_adv_pay
                         FROM pr_advance_payments
                         WHERE pr_employee_id = ?
                         AND DATE_FORMAT(pr_date_given, '%Y-%m') = ?`;
                    advPayParams = [employeeId, payrollMonth];
                }
                const [advPayRows] = await pool.query<RowDataPacket[]>(advPayQuery, advPayParams);
                payrollResult.pr_advance_payment = parseFloat(advPayRows[0]?.total_adv_pay || '0') || 0;
            } catch (e) {
                console.error('Error fetching advance payments for details:', e);
            }
        }

        // Fetch cumulative advance balance prior to this period (opening balance)
        await attachAdvanceOpeningBalance(payrollResult, employeeId, payrollMonth);

        // Fetch detailed attendance breakdown (full present, half days, paid leaves, week offs, absent days)
        try {
            const empIdNum = Number(row.raw_employee_id || row.pr_employee_id || employeeId);
            const hasSavedBreakdown =
                row.pr_full_present_days !== undefined &&
                row.pr_full_present_days !== null &&
                row.pr_week_off_days !== undefined &&
                row.pr_week_off_days !== null;
            if (empIdNum > 0 && payrollMonth) {
                let attSummary: any = null;
                if (!payrollMonth.includes(' to ') && payrollMonth.match(/^\d{4}-\d{2}$/)) {
                    const [yStr, mStr] = payrollMonth.split('-');
                    const yearNum = parseInt(yStr, 10);
                    const monthNum = parseInt(mStr, 10);
                    attSummary = await getAttendanceSummary(empIdNum, yearNum, monthNum);
                } else {
                    let fDate = row.pr_from_date ? normalizeDate(row.pr_from_date) : '';
                    let tDate = row.pr_to_date ? normalizeDate(row.pr_to_date) : '';
                    if ((!fDate || !tDate) && payrollMonth.includes(' to ')) {
                        const [f, t] = payrollMonth.split(' to ').map((s: string) => s.trim());
                        fDate = fDate || f;
                        tDate = tDate || t;
                    } else if ((!fDate || !tDate) && /^\d{4}-\d{2}-\d{2}$/.test(payrollMonth)) {
                        fDate = fDate || payrollMonth;
                        tDate = tDate || payrollMonth;
                    }
                    if (fDate && tDate) {
                        attSummary = await getAttendanceSummaryForRange(empIdNum, fDate, tDate);
                    }
                }

                if (attSummary) {
                    payrollResult.attendanceSummary = attSummary;
                    if (!hasSavedBreakdown) {
                        payrollResult.pr_full_present_days = (attSummary as any).fullPresentDays;
                        payrollResult.pr_half_days = attSummary.halfDays;
                        payrollResult.pr_week_off_days = (attSummary as any).weekOffDays || 0;
                        payrollResult.pr_paid_leave_days = attSummary.paidLeaveDays;
                        payrollResult.pr_actual_present_days = attSummary.presentDays;
                        payrollResult.pr_absent_days = attSummary.absentDays;
                    }
                    if (!payrollResult.pr_present_days) {
                        payrollResult.pr_present_days = attSummary.presentDays;
                    }
                }
            }
        } catch (attErr) {
            console.error('Error fetching attendance summary for payroll details:', attErr);
        }

        // Attach fixed-structure Earnings breakdown & LOP deduction for Consolidate Slip View & PDF
        attachFixedSlipPresentation(payrollResult, row);

        return payrollResult;
    } catch (error) {
        console.error('Error fetching payroll details:', error);
        throw error;
    }
}

/**
 * Get past N months payroll details leading up to targetMonth for an employee
 */
export async function getPastMonthsPayrollDetails(employeeId: number, targetMonth: string, limitCount: number = 3): Promise<any[]> {
    try {
        await ensureCompanyRoundingCol(pool);
        await ensureEmployeePanCol(pool);
        const limitVal = Math.max(1, Math.min(24, limitCount || 3));
        const query = `
            SELECT 
                p.*,
                COALESCE(
                    p.pr_payroll_type,
                    NULLIF(TRIM(e.pr_salary_type), ''),
                    CASE WHEN p.pr_payroll_month LIKE '% to %' THEN 'WEEKLY' ELSE 'MONTHLY' END
                ) as pr_payroll_type,
                e.pr_salary_type,
                COALESCE(e.pr_ot_applicable, 'NO') as pr_ot_applicable,
                e.pr_employee_id as raw_employee_id,
                e.pr_employee_code,
                e.pr_first_name,
                e.pr_middle_name,
                e.pr_last_name,
                e.pr_email,
                e.pr_phone,
                e.pr_pan_number,
                e.pr_date_of_joining,
                e.pr_department_id,
                d.pr_department_name,
                e.pr_subcategory_id,
                sub.pr_subcategory_name,
                e.pr_designation_id,
                des.pr_designation_name,
                e.pr_company_id,
                c.pr_company_name,
                c.pr_company_code,
                c.pr_address_line1 as pr_company_address,
                c.pr_address_line2 as pr_company_address_line2,
                c.pr_city as pr_company_city,
                c.pr_district as pr_company_district,
                c.pr_state as pr_company_state,
                c.pr_country as pr_company_country,
                c.pr_pincode as pr_company_pincode,
                c.pr_phone as company_phone,
                c.pr_email as company_email,
                c.pr_website as company_website,
                c.pr_logo_url,
                c.pr_payslip_format,
                c.pr_net_payable_rounding,
                ss.pr_salary_structure_id,
                COALESCE(p.pr_ctc_monthly, ss.pr_ctc_monthly) as pr_ctc_monthly,
                ss.pr_tax_regime,
                ss.pr_daily_rate,
                COALESCE(ss.pr_has_components_division, 1) as pr_has_components_division,
                ss.pr_basic_percent,
                ss.pr_hra_percent,
                ss.pr_conveyance_percent,
                ss.pr_medical_percent,
                ss.pr_da_percent,
                ss.pr_lta_percent,
                ss.pr_other_allowance_percent,
                ss.pr_special_allowance_percent,
                ss.pr_components_config,
                ss.pr_bonus_percent
            FROM pr_payroll p
            INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('p', 'e', { preference: 'pk_first' })}
            LEFT JOIN pr_company_master c ON e.pr_company_id = c.pr_company_id
            LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
            LEFT JOIN pr_department_subcategory_master sub ON e.pr_subcategory_id = sub.pr_subcategory_id
            LEFT JOIN pr_designation_master des ON e.pr_designation_id = des.pr_designation_id
            LEFT JOIN pr_salary_structure ss ON p.pr_salary_structure_id = ss.pr_salary_structure_id
            WHERE (p.pr_employee_id = ? OR e.pr_employee_id = ?) AND p.pr_payroll_month <= ?
            ORDER BY p.pr_payroll_month DESC
            LIMIT ?
        `;

        const [rows] = await pool.query<RowDataPacket[]>(query, [employeeId, employeeId, targetMonth, limitVal]);
        if (rows.length === 0) {
            return [];
        }

        // Return in chronological order (oldest to newest)
        const sortedRows = [...rows].reverse();

        // Convert all numeric fields to numbers and fetch dynamic details
        const processedRows = [];
        for (const row of sortedRows) {
            const pMonth = row.pr_payroll_month;
            const empId = row.pr_employee_id;

            const processedRow: any = {
                ...row,
                pr_employee_id: String(row.raw_employee_id || row.pr_employee_id),
                raw_employee_id: row.raw_employee_id,
                pr_employee_code: row.pr_employee_code,
                pr_first_name: cleanNameField(row.pr_first_name),
                pr_middle_name: cleanNameField(row.pr_middle_name),
                pr_last_name: cleanNameField(row.pr_last_name),
                pr_salary_structure_id: parseInt(row.pr_salary_structure_id) || 0,
                pr_total_working_days: parseInt(row.pr_total_working_days) || 0,
                pr_present_days: parseFloat(row.pr_present_days) || 0,
                pr_lop_days: parseFloat(row.pr_lop_days) || 0,
                pr_full_present_days: row.pr_full_present_days !== undefined && row.pr_full_present_days !== null ? (parseFloat(row.pr_full_present_days) || 0) : null,
                pr_half_days: parseFloat(row.pr_half_days) || 0,
                pr_week_off_days: row.pr_week_off_days !== undefined && row.pr_week_off_days !== null ? (parseFloat(row.pr_week_off_days) || 0) : null,
                pr_paid_leave_days: parseFloat(row.pr_paid_leave_days) || 0,
                pr_actual_present_days: row.pr_actual_present_days !== undefined && row.pr_actual_present_days !== null ? (parseFloat(row.pr_actual_present_days) || 0) : null,
                pr_absent_days: parseFloat(row.pr_absent_days) || 0,
                pr_daily_gross_rate: parseFloat(row.pr_daily_gross_rate) || 0,
                pr_lop_deduction: parseFloat(row.pr_lop_deduction) || 0,
                pr_regular_work_hours: parseFloat(row.pr_regular_work_hours) || 0,
                pr_basic_salary: parseFloat(row.pr_basic_salary) || 0,
                pr_hra: parseFloat(row.pr_hra) || 0,
                pr_da: parseFloat(row.pr_da) || 0,
                pr_lta: parseFloat(row.pr_lta) || 0,
                pr_special_allowance: parseFloat(row.pr_special_allowance) || 0,
                pr_bonus: parseFloat(row.pr_bonus) || 0,
                pr_ot_amount: parseFloat(row.pr_ot_amount) || 0,
                pr_ot_hours: parseFloat(row.pr_ot_hours) || 0,
                pr_pf_employee: parseFloat(row.pr_pf_employee) || 0,
                pr_esi_employee: parseFloat(row.pr_esi_employee) || 0,
                pr_professional_tax: parseFloat(row.pr_professional_tax) || 0,
                pr_income_tax: parseFloat(row.pr_income_tax) || 0,
                pr_pf_employer: parseFloat(row.pr_pf_employer) || 0,
                pr_esi_employer: parseFloat(row.pr_esi_employer) || 0,
                pr_total_deductions: parseFloat(row.pr_total_deductions) || 0,
                pr_gross_salary: parseFloat(row.pr_gross_salary) || 0,
                pr_net_salary: parseFloat(row.pr_net_salary) || 0,
                pr_net_payable_rounding: normalizeNetPayableRounding(row.pr_net_payable_rounding),
                pr_pan_number: row.pr_pan_number || null,
                pr_ctc_monthly: parseFloat(row.pr_ctc_monthly) || 0,
                pr_incentive_amount: parseFloat(row.pr_incentive_amount) || 0,
                pr_custom_deduction_amount: parseFloat(row.pr_custom_deduction_amount) || 0,
                pr_advance_deduction: parseFloat(row.pr_advance_deduction) || 0,
                pr_advance_payment: parseFloat(row.pr_advance_payment) || 0,
                pr_mess_fees: parseFloat(row.pr_mess_fees) || 0,
                pr_split_amount: parseFloat(row.pr_split_amount) || 0
            };

            // Fetch Advance & Mess deductions dynamically for this payroll month if available
            try {
                const isWeekly = pMonth.includes(' to ');
                let advDedQuery = '';
                let advDedParams: any[] = [];

                if (isWeekly) {
                    const [fromDate, toDate] = pMonth.split(' to ').map((s: string) => s.trim());
                    advDedQuery = `SELECT 
                       COALESCE(SUM(CASE WHEN UPPER(COALESCE(ad.pr_advance_type, '')) LIKE '%MESS%' THEN ad.pr_amount ELSE 0 END), 0) as total_mess_ded,
                       COALESCE(SUM(CASE WHEN UPPER(COALESCE(ad.pr_advance_type, '')) NOT LIKE '%MESS%' THEN ad.pr_amount ELSE 0 END), 0) as total_adv_ded
                     FROM pr_advance_deductions ad
                     INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('ad', 'e', { preference: 'pk_first', castAsChar: true })}
                     WHERE (e.id = ? OR e.pr_employee_id = ?)
                     AND (DATE(COALESCE(ad.pr_from_date, ad.pr_created_at)) >= ? AND DATE(COALESCE(ad.pr_from_date, ad.pr_created_at)) <= ?)`;
                    advDedParams = [empId, empId, fromDate, toDate];
                } else {
                    advDedQuery = `SELECT 
                       COALESCE(SUM(CASE WHEN UPPER(COALESCE(ad.pr_advance_type, '')) LIKE '%MESS%' THEN ad.pr_amount ELSE 0 END), 0) as total_mess_ded,
                       COALESCE(SUM(CASE WHEN UPPER(COALESCE(ad.pr_advance_type, '')) NOT LIKE '%MESS%' THEN ad.pr_amount ELSE 0 END), 0) as total_adv_ded
                     FROM pr_advance_deductions ad
                     INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('ad', 'e', { preference: 'pk_first', castAsChar: true })}
                     WHERE (e.id = ? OR e.pr_employee_id = ?)
                    AND DATE_FORMAT(COALESCE(ad.pr_from_date, ad.pr_created_at), '%Y-%m') = ?`;
                    advDedParams = [empId, empId, pMonth];
                }

                const [advDedRows] = await pool.query<RowDataPacket[]>(advDedQuery, advDedParams);
                if (advDedRows && advDedRows.length > 0) {
                    const totalMess = parseFloat(advDedRows[0].total_mess_ded || '0');
                    const totalAdv = parseFloat(advDedRows[0].total_adv_ded || '0');
                    processedRow.pr_mess_fees = totalMess;
                    processedRow.pr_advance_deduction = totalAdv;
                }
            } catch (e) {
                console.error('Error fetching mess/advance details for bulk past months:', e);
            }

            // Fetch Advance Given (Payment) dynamically if not stored in the row or is 0
            if (!processedRow.pr_advance_payment) {
                try {
                    const isWeekly = pMonth.includes(' to ');
                    let advPayQuery = '';
                    let advPayParams: any[] = [];

                    if (isWeekly) {
                        const [fromDate, toDate] = pMonth.split(' to ').map((s: string) => s.trim());
                        advPayQuery = `SELECT COALESCE(SUM(pr_amount), 0) as total_adv_pay
                             FROM pr_advance_payments
                             WHERE pr_employee_id = ?
                             AND DATE(pr_date_given) >= ? AND DATE(pr_date_given) <= ?`;
                        advPayParams = [empId, fromDate, toDate];
                    } else {
                        advPayQuery = `SELECT COALESCE(SUM(pr_amount), 0) as total_adv_pay
                             FROM pr_advance_payments
                             WHERE pr_employee_id = ?
                             AND DATE_FORMAT(pr_date_given, '%Y-%m') = ?`;
                        advPayParams = [empId, pMonth];
                    }
                    const [advPayRows] = await pool.query<RowDataPacket[]>(advPayQuery, advPayParams);
                    processedRow.pr_advance_payment = parseFloat(advPayRows[0]?.total_adv_pay || '0') || 0;
                } catch (e) {
                    console.error('Error fetching advance payments for bulk past months:', e);
                }
            }

            await attachAdvanceOpeningBalance(processedRow, Number(row.raw_employee_id || empId || employeeId), pMonth);
            attachFixedSlipPresentation(processedRow, row);
            processedRows.push(processedRow);
        }

        return processedRows;
    } catch (error) {
        console.error('Error fetching past months payroll details:', error);
        throw error;
    }
}

/**
 * Get past 3 months payroll details leading up to targetMonth for an employee
 */
export async function getPastThreeMonthsPayrollDetails(employeeId: number, targetMonth: string): Promise<any[]> {
    return getPastMonthsPayrollDetails(employeeId, targetMonth, 3);
}

/**
 * Get consolidated payroll data including bank details for a specific month
 * Used for generating the Bank Transfer Letter
 */
export async function getConsolidatedPayrollWithBankDetails(
    month: string,
    employeeIds?: number[],
    companyId?: number | string,
    payrollIds?: number[]
): Promise<any | null> {
    try {
        await ensureCompanyRoundingCol(pool);
        // 1. Get Company Details with Bank Info
        let company: any = null;
        if (companyId) {
            const [companies] = await pool.query<RowDataPacket[]>(
                `SELECT 
                    c.*,
                    cb.pr_bank_name,
                    cb.pr_branch_name,
                    cb.pr_account_number,
                    cb.pr_ifsc_code,
                    cb.pr_upi_number,
                    cb.pr_branch_code,
                    cb.pr_to_designation,
                    cb.pr_to_bank_name,
                    cb.pr_to_branch_name
                FROM pr_company_master c
                LEFT JOIN pr_company_bank_details cb ON c.pr_company_id = cb.pr_company_id
                WHERE c.pr_company_id = ?
                LIMIT 1`,
                [companyId]
            );
            if (companies.length > 0) company = companies[0];
        }

        // 2. Get Payroll Records with Employee Bank Details
        let payrollQuery = `
            SELECT 
                p.*,
                e.id as emp_db_id,
                e.pr_employee_id,
                e.pr_employee_code,
                e.pr_first_name,
                e.pr_middle_name,
                e.pr_last_name,
                e.pr_company_id as emp_company_id,
                c_emp.pr_company_name as emp_company_name,
                c_emp.pr_net_payable_rounding as pr_net_payable_rounding,
                c_emp.pr_phone as emp_company_phone,
                c_emp.pr_address_line1 as emp_company_address,
                c_emp.pr_city as emp_company_city,
                d.pr_department_name,
                des.pr_designation_name,
                ss.pr_ctc_monthly,
                eb.pr_bank_name as employee_bank_name,
                eb.pr_branch_name as employee_branch_name,
                eb.pr_account_number as employee_account_number,
                eb.pr_ifsc_code as employee_ifsc_code,
                eb.pr_bank_code as employee_bank_code,
                eb.pr_esi_number,
                eb.pr_pf_number,
                eb.pr_pf_uan_number
            FROM pr_payroll p
            INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('p', 'e', { preference: 'pk_first' })} AND e.pr_is_active = 1 AND e.pr_employment_status = 'ACTIVE' AND e.pr_employee_type != 'DRIVER'
            LEFT JOIN pr_company_master c_emp ON e.pr_company_id = c_emp.pr_company_id
            LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
            LEFT JOIN pr_designation_master des ON e.pr_designation_id = des.pr_designation_id
            LEFT JOIN pr_salary_structure ss ON ${sqlEmployeeJoinOn('ss', 'e', { preference: 'pk_first' })} AND ss.pr_is_active = 1
            LEFT JOIN pr_employee_bank_details eb ON ${sqlEmployeeJoinOn('eb', 'e', { preference: 'pk_first' })}
            WHERE (p.pr_payroll_month = ? OR p.pr_payroll_month LIKE ?)
        `;
        const params: any[] = [month, `${month}%`];

        if (companyId) {
            payrollQuery += ` AND (p.pr_company_id = ? OR e.pr_company_id = ?)`;
            params.push(companyId, companyId);
        }

        if (employeeIds && employeeIds.length > 0) {
            payrollQuery += ` AND p.pr_employee_id IN (?)`;
            params.push(employeeIds);
        }

        if (payrollIds && payrollIds.length > 0) {
            payrollQuery += ` AND p.pr_payroll_id IN (?)`;
            params.push(payrollIds);
        }

        payrollQuery += ` ORDER BY e.pr_employee_id ASC`;

        const [rawPayrollRecords] = await pool.query<RowDataPacket[]>(payrollQuery, params);
        const seenPayrollIds = new Set<number>();
        const payrollRecords = rawPayrollRecords.filter((row: any) => {
            const pid = Number(row.pr_payroll_id);
            if (!pid || seenPayrollIds.has(pid)) return false;
            seenPayrollIds.add(pid);
            return true;
        });

        // Fallback: If company was not found by companyId, resolve from employees or default active company
        if (!company) {
            const firstEmpCompanyId = payrollRecords?.[0]?.emp_company_id;
            if (firstEmpCompanyId) {
                const [matchedCos] = await pool.query<RowDataPacket[]>(
                    `SELECT 
                        c.*,
                        cb.pr_bank_name,
                        cb.pr_branch_name,
                        cb.pr_account_number,
                        cb.pr_ifsc_code,
                        cb.pr_upi_number,
                        cb.pr_branch_code,
                        cb.pr_to_designation,
                        cb.pr_to_bank_name,
                        cb.pr_to_branch_name
                    FROM pr_company_master c
                    LEFT JOIN pr_company_bank_details cb ON c.pr_company_id = cb.pr_company_id
                    WHERE c.pr_company_id = ?
                    LIMIT 1`,
                    [firstEmpCompanyId]
                );
                if (matchedCos.length > 0) company = matchedCos[0];
            }
        }

        if (!company) {
            const [defaultCos] = await pool.query<RowDataPacket[]>(
                `SELECT 
                    c.*,
                    cb.pr_bank_name,
                    cb.pr_branch_name,
                    cb.pr_account_number,
                    cb.pr_ifsc_code,
                    cb.pr_upi_number,
                    cb.pr_branch_code,
                    cb.pr_to_designation,
                    cb.pr_to_bank_name,
                    cb.pr_to_branch_name
                FROM pr_company_master c
                LEFT JOIN pr_company_bank_details cb ON c.pr_company_id = cb.pr_company_id
                ORDER BY c.pr_is_active DESC, c.pr_company_id ASC
                LIMIT 1`
            );
            if (defaultCos.length > 0) company = defaultCos[0];
        }

        if (!company && payrollRecords.length > 0) {
            company = {
                pr_company_name: payrollRecords[0].emp_company_name || 'Company',
                pr_phone: payrollRecords[0].emp_company_phone || '',
                pr_address_line1: payrollRecords[0].emp_company_address || '',
                pr_city: payrollRecords[0].emp_company_city || ''
            };
        }

        return {
            company,
            employees: payrollRecords.map(r => ({
                ...r,
                pr_first_name: cleanNameField(r.pr_first_name),
                pr_middle_name: cleanNameField(r.pr_middle_name),
                pr_last_name: cleanNameField(r.pr_last_name),
                // Ensure numbers
                pr_net_salary: parseFloat(r.pr_net_salary) || 0,
                pr_gross_salary: parseFloat(r.pr_gross_salary) || 0,
                pr_lop_days: parseFloat(r.pr_lop_days) || 0,
                pr_present_days: parseFloat(r.pr_present_days) || 0
            })),
            month
        };
    } catch (error) {
        console.error('Error fetching consolidated payroll with bank details:', error);
        throw error;
    }
}

/**
 * Helper to fetch dynamic Company Contact Phone Number from pr_company_master
 */
export async function getCompanyPhone(): Promise<string> {
    try {
        const [rows]: any = await pool.query(
            `SELECT pr_phone FROM pr_company_master WHERE pr_is_active = 1 AND pr_phone IS NOT NULL AND pr_phone != '' ORDER BY pr_company_id ASC LIMIT 1`
        );
        if (rows && rows.length > 0 && rows[0].pr_phone) {
            return String(rows[0].pr_phone).trim();
        }
    } catch (err) {
        console.error('Error fetching company phone from DB:', err);
    }
    return process.env.MSG91_INTEGRATED_NUMBER || '';
}


/**
 * Get employee OT hourly rate (from employee-specific rules only)
 */
export async function getEmployeeOtRatePerHour(employeeId: number): Promise<number> {
    try {
        const [empRows] = await pool.query<RowDataPacket[]>(
            `SELECT pr_company_id, pr_employee_id, pr_ot_applicable FROM pr_employee_master WHERE id = ? OR pr_employee_id = ? LIMIT 1`,
            [employeeId, employeeId]
        );
        const empRecord = empRows?.[0];
        const businessEmpId = empRecord?.pr_employee_id;
        const isOtApplicable = empRecord?.pr_ot_applicable;
        if (isOtApplicable === 'NO') {
            return 0;
        }

        // 1. Check active pr_overtime_rules for this employee (inactive rules are for history view only)
        const [ruleRows] = await pool.query<RowDataPacket[]>(
            `SELECT pr_ot_rate_per_hour FROM pr_overtime_rules 
            WHERE (pr_employee_id = ? OR pr_employee_id = ?) AND pr_attendance_id IS NULL AND (pr_is_active = 1 OR pr_is_active IS NULL) AND pr_ot_applicable = 'YES'
                ORDER BY pr_ot_rule_id DESC LIMIT 1`,
            [employeeId, businessEmpId || employeeId]
        );

        if (ruleRows.length > 0 && ruleRows[0].pr_ot_rate_per_hour !== null) {
            const r = parseFloat(ruleRows[0].pr_ot_rate_per_hour);
            if (!isNaN(r) && r > 0) return Math.round(r * 100) / 100;
        }

        // 2. Fallback to active company-wide OT rule when employee has OT Applicable = YES
        if (isOtApplicable === 'YES' && empRecord?.pr_company_id) {
            const [compRows] = await pool.query<RowDataPacket[]>(
                `SELECT pr_ot_rate_per_hour FROM pr_overtime_rules
                 WHERE pr_company_id = ? AND pr_employee_id IS NULL AND pr_attendance_id IS NULL AND (pr_is_active = 1 OR pr_is_active IS NULL) AND pr_ot_applicable = 'YES'
                 ORDER BY pr_ot_rule_id DESC LIMIT 1`,
                [empRecord.pr_company_id]
            );
            if (compRows.length > 0 && compRows[0].pr_ot_rate_per_hour !== null) {
                const r = parseFloat(compRows[0].pr_ot_rate_per_hour);
                if (!isNaN(r) && r > 0) return Math.round(r * 100) / 100;
            }
        }

        // If OT is not given or rate is not set, return 0 (no fallback)
        return 0;
    } catch (e) {
        console.error('Error fetching employee OT rate per hour:', e);
    }
    return 0;
}


