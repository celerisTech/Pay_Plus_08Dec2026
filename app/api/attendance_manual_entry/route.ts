import { NextRequest, NextResponse } from 'next/server';
import pool, { DBConnection, RowDataPacket, ResultSetHeader, ensureCompanyAutoSundayCol, ensureCompanyAttendanceSettingsCols } from '@/lib/db';
import { logActivity } from '@/lib/activity-logger';
import {
    EmployeeShiftAssignment,
    getEmployeeShiftForDate,
    determineAttendanceStatus,
    calculateWorkHours,
    calculateOvertimeHoursAfterShiftEnd,
    generateAttendanceDetail,
    getApprovedPermission,
    getApprovedLeave,
    countMonthlyPermissionUsage,
    countMonthlyPermissionMinutes,
    countMonthlyTotalPermissionUsage,
    timeToMinutes,
    formatHoursToHM
} from '@/lib/shift-attendance';
import {
    ensurePenaltySchema,
    recalculateEmployeePenaltyTimeline,
    recalculateEmployeesFromEarliestDates,
} from '@/lib/late-penalty-service';
import { getOvertimeRules } from '@/lib/db-payroll';
import { applyOtRuleLimits, calculateCentralizedOvertime } from '@/lib/centralized-ot-calculator';
import {
    HolidayMasterLike,
    findApplicableHolidayForEmployee,
    holidayStatusAndDetail,
    isAutoSundayWeekOffForDate,
    normalizeHolidayDateStr,
    hasAttendancePunchTime
} from '@/lib/holiday-utils';
import { buildManualPunchRecordsJson } from '@/lib/punch-normalization';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';
import { verifyAuth, checkPermission } from '../utils/auth';

function addDaysYMD(dateStr: string, days: number): string {
    const clean = String(dateStr).split('T')[0].split(' ')[0];
    const [y, m, d] = clean.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + days));
    return dt.toISOString().slice(0, 10);
}

function minutesToHHMMSS(totalMinutes: number): string {
    const normalized = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
    const h = Math.floor(normalized / 60);
    const m = normalized % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;
}

/**
 * Detects a continuous 24h-style two-session entry (e.g. Day 08:00->20:00 + Night 20:00->08:00)
 * so the second overnight leg can be recorded on the next calendar date.
 */
function isContinuousTwoDaySplit(
    sessions: Array<{ check_in_time?: string | null; check_out_time?: string | null }> | undefined,
    upperManualStatus: string,
    hasSpecialStatus: boolean
): boolean {
    if (hasSpecialStatus) return false;
    if (upperManualStatus && upperManualStatus !== 'PRESENT') return false;
    if (!Array.isArray(sessions) || sessions.length !== 2) return false;

    const [s1, s2] = sessions;
    if (!s1?.check_in_time || !s1?.check_out_time || !s2?.check_in_time || !s2?.check_out_time) {
        return false;
    }

    const s1In = timeToMinutes(s1.check_in_time);
    const s1Out = timeToMinutes(s1.check_out_time);
    const s2In = timeToMinutes(s2.check_in_time);
    const s2Out = timeToMinutes(s2.check_out_time);

    // Session 1 must be daytime (same day), Session 2 must cross midnight into the next day
    if (s1Out <= s1In || s2Out >= s2In) return false;

    const s1Dur = s1Out - s1In;
    const s2Dur = (1440 - s2In) + s2Out;

    return s1Dur >= 360 && s2Dur >= 360 && s2In >= (s1Out - 60);
}

function allocateManualOtAcrossSplitDays(
    manualOtInput: string | number | null | undefined,
    day1AutoOt: number,
    day2AutoOt: number
): { totalManualOt: number; day1Ot: number; day2Ot: number } | null {
    if (manualOtInput === undefined || manualOtInput === null || String(manualOtInput).trim() === '') {
        return null;
    }
    let totalManualOt = parseFloat(String(manualOtInput)) || 0;
    if (totalManualOt > 12 && totalManualOt <= 720) {
        totalManualOt = totalManualOt / 60;
    }
    totalManualOt = Math.max(0, Math.round(totalManualOt * 100) / 100);

    const autoSum = Math.max(0, day1AutoOt) + Math.max(0, day2AutoOt);
    const day1Share = autoSum > 0 ? Math.max(0, day1AutoOt) / autoSum : 0.5;
    const day1Ot = Math.round(totalManualOt * day1Share * 100) / 100;
    const day2Ot = Math.round((totalManualOt - day1Ot) * 100) / 100;
    return { totalManualOt, day1Ot, day2Ot };
}

/**
 * Resolves an overnight shift for the Day-2 continuation leg:
 * prefers an active company night shift starting near check-in, otherwise mirrors the base shift's span from check-in.
 */
async function resolveNightContinuationShift(
    companyId: number | string,
    checkInTime: string,
    baseShift: EmployeeShiftAssignment | null,
    conn?: DBConnection
): Promise<EmployeeShiftAssignment | null> {
    const db: Pick<DBConnection, 'query'> = conn || pool;
    const checkInMins = timeToMinutes(checkInTime);
    const [nightRows] = await db.query<RowDataPacket[]>(
        `SELECT * FROM pr_shift_master
         WHERE pr_company_id = ? AND pr_is_active = 1
           AND (pr_is_night_shift = 1 OR TIME(pr_end_time) < TIME(pr_start_time))`,
        [companyId]
    );

    let matchedNight: RowDataPacket | null = null;
    let bestDiff = Infinity;
    for (const row of nightRows) {
        const sM = timeToMinutes(String(row.pr_start_time || ''));
        let diff = Math.abs(sM - checkInMins);
        if (diff > 720) diff = 1440 - diff;
        if (diff <= 60 && diff < bestDiff) {
            bestDiff = diff;
            matchedNight = row;
        }
    }

    if (matchedNight) {
        return {
            ...(baseShift || {}),
            pr_shift_id: Number(matchedNight.pr_shift_id),
            pr_start_time: String(matchedNight.pr_start_time),
            pr_end_time: String(matchedNight.pr_end_time),
            pr_grace_in_minutes: Number(matchedNight.pr_grace_in_minutes ?? baseShift?.pr_grace_in_minutes ?? 0),
            pr_grace_out_minutes: Number(matchedNight.pr_grace_out_minutes ?? baseShift?.pr_grace_out_minutes ?? 0),
            pr_shift_grace_in_minutes: Number(matchedNight.pr_grace_in_minutes ?? 0),
            pr_shift_grace_out_minutes: Number(matchedNight.pr_grace_out_minutes ?? 0),
            pr_break_minutes: Number(matchedNight.pr_break_minutes ?? 0),
            pr_is_night_shift: true,
            pr_rule_grace_in: Number(baseShift?.pr_rule_grace_in ?? 0),
            pr_rule_grace_out: Number(baseShift?.pr_rule_grace_out ?? 0),
            pr_min_working_hours: baseShift?.pr_min_working_hours ?? null,
            pr_max_ot_hours: baseShift?.pr_max_ot_hours ?? null,
            pr_ot_interval_minutes: baseShift?.pr_ot_interval_minutes ?? null,
            pr_full_day_hours: Number(baseShift?.pr_full_day_hours ?? 0),
            pr_is_saturday_short_day: false,
        };
    }

    if (!baseShift) return null;

    const baseStartM = timeToMinutes(baseShift.pr_start_time);
    let baseEndM = timeToMinutes(baseShift.pr_end_time);
    if (baseEndM <= baseStartM) baseEndM += 1440;
    const spanMins = Math.max(240, baseEndM - baseStartM);

    return {
        ...baseShift,
        pr_start_time: minutesToHHMMSS(checkInMins),
        pr_end_time: minutesToHHMMSS(checkInMins + spanMins),
        pr_is_night_shift: true,
        pr_is_saturday_short_day: false,
    };
}

async function evaluateTimedManualAttendance(params: {
    employee: RowDataPacket;
    employeeId: number | string;
    companyId: number | string;
    date: string;
    checkIn: string;
    checkOut: string;
    sessions: Array<{ check_in_time?: string | null; check_out_time?: string | null }> | undefined;
    shift: EmployeeShiftAssignment | null;
    fullDayHours: number;
    penaltyDays: number;
    manualNotes: string;
    manual_ot_hours: string | number | null | undefined;
    conn?: DBConnection;
}) {
    const {
        employee,
        employeeId,
        companyId,
        date,
        checkIn,
        checkOut,
        sessions,
        shift,
        fullDayHours,
        penaltyDays,
        manual_ot_hours,
        conn
    } = params;
    const db: Pick<DBConnection, 'query'> = conn || pool;
    let manualNotes = params.manualNotes;

    let status: 'PRESENT' | 'ABSENT' | 'HALF_DAY' = 'PRESENT';
    let workHours = 0;
    let overtimeHours = 0;
    let attendanceDetail = '';
    let isLate = false;
    let isEarlyExit = false;
    let permissionUsageCount: string | null = null;
    const lateOccurrenceCount: string | null = null;
    const earlyExitOccurrenceCount: string | null = null;

    const fullDayThresh = Number(fullDayHours) || 0;
    let shiftDuration = 0;
    if (shift) {
        const sM = timeToMinutes(shift.pr_start_time);
        let eM = timeToMinutes(shift.pr_end_time);
        if (eM < sM || shift.pr_is_night_shift) eM += 1440;
        shiftDuration = Math.max(0, (eM - sM) / 60);
    }
    const target = fullDayThresh > 0 ? fullDayThresh : shiftDuration;

    if (shift) {
        const permission = await getApprovedPermission(Number(employeeId), date);
        let permissionHours = 0;
        if (permission) {
            const pStart = permission.pr_from_time.length === 5 ? permission.pr_from_time + ':00' : permission.pr_from_time;
            const pEnd = permission.pr_to_time.length === 5 ? permission.pr_to_time + ':00' : permission.pr_to_time;
            permissionHours = Math.max(0, (timeToMinutes(pEnd) - timeToMinutes(pStart)) / 60);
        }

        if (sessions && sessions.length > 0) {
            let pureWorkMins = 0;
            for (const session of sessions) {
                if (session.check_in_time && session.check_out_time) {
                    const cIn = timeToMinutes(session.check_in_time);
                    const cOut = timeToMinutes(session.check_out_time);
                    const startM = timeToMinutes(shift.pr_start_time);
                    const endM = timeToMinutes(shift.pr_end_time);
                    const isNight = shift.pr_is_night_shift || endM < startM;
                    let wMins = 0;
                    if (isNight) {
                        if (cOut < cIn) wMins = (1440 - cIn) + cOut;
                        else wMins = cOut - cIn;
                    } else {
                        wMins = cOut - cIn;
                    }
                    pureWorkMins += wMins;
                }
            }
            const shiftStartM = timeToMinutes(shift.pr_start_time);
            let shiftEndM = timeToMinutes(shift.pr_end_time);
            if (shiftEndM < shiftStartM || shift.pr_is_night_shift) shiftEndM += 1440;
            const halfShiftMins = Math.max(0, (shiftEndM - shiftStartM) / 2);

            if (sessions.length === 1 && shift.pr_break_minutes > 0 && pureWorkMins > halfShiftMins) {
                pureWorkMins = Math.max(0, pureWorkMins - shift.pr_break_minutes);
            }
            workHours = Math.round((pureWorkMins / 60) * 100) / 100;
        } else {
            workHours = calculateWorkHours(checkIn, checkOut, shift);
        }

        const leave = await getApprovedLeave(Number(employeeId), date);
        let leaveHours = 0;
        if (leave && (leave.pr_leave_duration === 'Morning Half' || leave.pr_leave_duration === 'Evening Half')) {
            leaveHours = target / 2;
        }

        const effectiveWorkHours = workHours + permissionHours + leaveHours;

        const statusResult = determineAttendanceStatus(
            checkIn,
            checkOut,
            shift,
            target,
            effectiveWorkHours,
            penaltyDays,
            date,
            leave?.pr_leave_duration,
            leave?.pr_is_paid === 1,
            {
                enableCustomHours: employee.pr_enable_custom_hours_salary === 1,
                moreThanHalfDayHours: parseFloat(employee.pr_more_than_half_day_hours) || 0,
                minWorkHours: parseFloat(employee.pr_custom_min_work_hours) || 0,
                intervalMinutes: parseInt(employee.pr_custom_work_interval_minutes) || 0,
                autoHalfDay: employee.pr_auto_half_day_enabled !== 0
            }
        );

        status = statusResult.status;
        isLate = statusResult.isLate;
        isEarlyExit = statusResult.isEarlyExit;

        if (permission) {
            const [permMaster] = await db.query<RowDataPacket[]>(
                'SELECT pr_max_count_per_month FROM pr_permission_master WHERE pr_permission_id = ? AND pr_is_active = 1',
                [permission.pr_permission_category_id]
            );

            if (permMaster.length > 0 && permMaster[0].pr_max_count_per_month) {
                const currentUsageCount = await countMonthlyPermissionUsage(Number(employeeId), permission.pr_permission_category_id, date);
                const totalInMonth = currentUsageCount + 1;
                permissionUsageCount = `${totalInMonth}/${permMaster[0].pr_max_count_per_month}`;

                if (totalInMonth > permMaster[0].pr_max_count_per_month) {
                    if (penaltyDays > 0) {
                        if (status === 'PRESENT') {
                            status = penaltyDays >= 1.0 ? 'ABSENT' : 'HALF_DAY';
                        } else if (status === 'HALF_DAY') {
                            status = 'ABSENT';
                        }
                        manualNotes += ` [${status} - Permission Limit Exceeded ${permissionUsageCount}]`;
                    } else {
                        manualNotes += ` [Permission Limit Exceeded ${permissionUsageCount} - No Penalty Configured]`;
                    }
                }
            }
        }

        if ((isLate || isEarlyExit || statusResult.isPenaltyLate || statusResult.isPenaltyEarly) && permission) {
            const checkInMinsVal = timeToMinutes(checkIn);
            const checkOutMinsVal = timeToMinutes(checkOut);
            const permStartMins = timeToMinutes(permission.pr_from_time);
            const permEndMins = timeToMinutes(permission.pr_to_time);
            const startMinsVal = timeToMinutes(shift.pr_start_time);
            const endMinsVal = timeToMinutes(shift.pr_end_time);
            const shiftGraceInVal = shift.pr_shift_grace_in_minutes ?? shift.pr_grace_in_minutes ?? 0;
            const shiftGraceOutVal = shift.pr_shift_grace_out_minutes ?? shift.pr_grace_out_minutes ?? 0;

            let waived = false;
            if ((isLate || statusResult.isPenaltyLate) && checkInMinsVal >= permStartMins && checkInMinsVal <= (permEndMins + shiftGraceInVal) && permStartMins <= (startMinsVal + shiftGraceInVal)) {
                isLate = false;
                waived = true;
                manualNotes += ' [Late Waived]';
            }
            if ((isEarlyExit || statusResult.isPenaltyEarly) && checkOutMinsVal <= permEndMins && checkOutMinsVal >= (permStartMins - shiftGraceOutVal) && permEndMins >= (endMinsVal - shiftGraceOutVal)) {
                isEarlyExit = false;
                waived = true;
                manualNotes += ' [Early Exit Waived]';
            }

            if (waived) {
                if (effectiveWorkHours >= target) status = 'PRESENT';
                else if (effectiveWorkHours >= target * 0.5) status = 'HALF_DAY';
                else status = 'ABSENT';

                manualNotes = manualNotes.replace(/ \[HALF_DAY - Exceeded Late Limit\]/g, '');
                manualNotes = manualNotes.replace(/ \[ABSENT - Exceeded Late Limit\]/g, '');
                manualNotes = manualNotes.replace(/ \[HALF_DAY - Exceeded Early Exit Limit\]/g, '');
                manualNotes = manualNotes.replace(/ \[ABSENT - Exceeded Early Exit Limit\]/g, '');
            }
        }

        if (status === 'PRESENT') {
            const otRules = await getOvertimeRules(Number(companyId), Number(employeeId), date);
            if (otRules && String(otRules.pr_ot_applicable || 'YES').toUpperCase() !== 'NO') {
                const includePreShiftOt = otRules.pr_include_pre_shift_ot === 1;
                const actualIn = timeToMinutes(checkIn);
                const actualOut = timeToMinutes(checkOut);
                const totalWorkMins = (actualOut < actualIn ? 1440 + actualOut : actualOut) - actualIn - (shift.pr_break_minutes || 0);
                const otRes = calculateCentralizedOvertime({
                    checkIn,
                    checkOut,
                    workHours: Math.max(0, totalWorkMins / 60),
                    otEligible: true,
                    attendanceDate: date,
                    preShiftOtAllowed: includePreShiftOt,
                    fullDayHours: target,
                    shift,
                    rules: otRules,
                });
                overtimeHours = otRes.roundedOtHours || 0;
            } else {
                overtimeHours = 0;
            }
        } else {
            overtimeHours = 0;
        }

        if (!manualNotes.includes('Waived') && !manualNotes.includes('LATE') && !manualNotes.includes('EARLY') && permission && !manualNotes.includes('Exceeded')) {
            manualNotes += ' [Permission Approved]';
        }

        attendanceDetail = generateAttendanceDetail(checkIn, checkOut, shift, workHours, target, status, isLate, isEarlyExit, leave?.pr_leave_duration, leave?.pr_leave_name);
        if (manualNotes) attendanceDetail += ` | Notes: ${manualNotes}`;
    } else {
        const targetNoShift = Number(fullDayHours) || 0;
        const permission = await getApprovedPermission(Number(employeeId), date);
        let permissionHours = 0;
        if (permission) {
            const pStart = permission.pr_from_time.length === 5 ? permission.pr_from_time + ':00' : permission.pr_from_time;
            const pEnd = permission.pr_to_time.length === 5 ? permission.pr_to_time + ':00' : permission.pr_to_time;
            permissionHours = Math.max(0, (timeToMinutes(pEnd) - timeToMinutes(pStart)) / 60);
        }

        if (sessions && sessions.length > 0) {
            let wTotal = 0;
            for (const session of sessions) {
                if (session.check_in_time && session.check_out_time) {
                    const inM = timeToMinutes(session.check_in_time);
                    const outM = timeToMinutes(session.check_out_time);
                    let sessMins = outM - inM;
                    if (sessMins < 0) sessMins += 1440;
                    wTotal += sessMins;
                }
            }
            workHours = Math.round((wTotal / 60) * 100) / 100;
        } else {
            const cInMins = timeToMinutes(checkIn);
            let cOutMins = timeToMinutes(checkOut);
            if (cOutMins < cInMins) cOutMins += 1440;
            workHours = Math.round(((cOutMins - cInMins) / 60) * 100) / 100;
        }

        const effectiveWorkHours = workHours + permissionHours;

        if (targetNoShift > 0 && effectiveWorkHours >= targetNoShift) {
            status = 'PRESENT';
            overtimeHours = Math.max(0, effectiveWorkHours - targetNoShift);
        } else if (targetNoShift > 0 && effectiveWorkHours >= (targetNoShift / 2)) {
            status = 'HALF_DAY';
        } else {
            status = 'ABSENT';
        }

        isLate = false;
        isEarlyExit = false;

        const otRules = await getOvertimeRules(Number(companyId), Number(employeeId), date);
        if (otRules && String(otRules.pr_ot_applicable || 'YES').toUpperCase() !== 'NO' && status === 'PRESENT') {
            overtimeHours = applyOtRuleLimits(Math.round(overtimeHours * 60), otRules).eligibleHours;
        } else {
            overtimeHours = 0;
        }

        attendanceDetail = `Manual Entry (No Shift): Work Hours ${formatHoursToHM(workHours)}${permission ? ' + Permission ' + formatHoursToHM(permissionHours) : ''}`;
        if (overtimeHours > 0) attendanceDetail += ` | OT ${formatHoursToHM(overtimeHours)}`;
        if (manualNotes) attendanceDetail += ` | Notes: ${manualNotes}`;
    }

    if (manual_ot_hours !== undefined && manual_ot_hours !== null && String(manual_ot_hours).trim() !== '') {
        let mOt = parseFloat(String(manual_ot_hours)) || 0;
        if (mOt > 12 && mOt <= 720) {
            mOt = mOt / 60;
        }
        overtimeHours = Math.round(mOt * 100) / 100;
        if (!attendanceDetail.includes('Manual OT Override')) {
            attendanceDetail += ` | Manual OT Override: ${overtimeHours}h`;
        }
    }

    return {
        status,
        workHours,
        overtimeHours,
        attendanceDetail,
        isLate,
        isEarlyExit,
        permissionUsageCount,
        lateOccurrenceCount,
        earlyExitOccurrenceCount,
    };
}

async function upsertManualAttendanceRecord(params: {
    targetPrEmployeeId: number;
    employeeId: number | string;
    companyId: number | string;
    date: string;
    checkIn: string | null | undefined;
    checkOut: string | null | undefined;
    workHours: number;
    overtimeHours: number;
    fullDayHours: number;
    status: string;
    attendanceDetail: string;
    punchRecordsJson: string | null;
    isLate: boolean;
    isEarlyExit: boolean;
    permissionUsageCount: string | null;
    lateOccurrenceCount: string | null;
    earlyExitOccurrenceCount: string | null;
    submittedBy?: string;
    hasNoPunches: boolean;
    sessions?: Array<{ check_in_time?: string | null; check_out_time?: string | null }>;
    conn?: DBConnection;
    deferredActivityLogs?: Array<() => Promise<void>>;
}) {
    const {
        targetPrEmployeeId,
        employeeId,
        companyId,
        date,
        checkIn,
        checkOut,
        workHours,
        overtimeHours,
        fullDayHours,
        status,
        attendanceDetail,
        punchRecordsJson,
        isLate,
        isEarlyExit,
        permissionUsageCount,
        lateOccurrenceCount,
        earlyExitOccurrenceCount,
        submittedBy,
        hasNoPunches,
        sessions,
        conn,
        deferredActivityLogs
    } = params;
    const db: Pick<DBConnection, 'query'> = conn || pool;
    const recordLog = async (fn: () => Promise<void>) => {
        if (deferredActivityLogs) deferredActivityLogs.push(fn);
        else await fn();
    };

    const [oldRecords] = await db.query<RowDataPacket[]>(
        'SELECT * FROM pr_attendance WHERE pr_employee_id = ? AND pr_attendance_date = ?',
        [targetPrEmployeeId, date]
    );
    const oldData = oldRecords.length > 0 ? oldRecords[0] : null;

    const [result] = await db.query<ResultSetHeader>(
        `INSERT INTO pr_attendance (
            pr_employee_id, pr_company_id, pr_attendance_date, 
            pr_check_in, pr_check_out, pr_work_hours, pr_overtime_hours, 
            pr_full_day_hours, pr_status, pr_attendance_detail, pr_punch_records,
            pr_is_late, pr_is_early_exit, 
            pr_permission_usage_count, pr_late_occurrence_count, pr_early_exit_occurrence_count,
            pr_penalty_days, pr_penalty_reason, pr_pre_penalty_status, pr_pre_penalty_ot_hours,
            pr_created_by, pr_updated_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, ?, ?)
        ON DUPLICATE KEY UPDATE
            pr_check_in = VALUES(pr_check_in),
            pr_check_out = VALUES(pr_check_out),
            pr_work_hours = VALUES(pr_work_hours),
            pr_overtime_hours = VALUES(pr_overtime_hours),
            pr_full_day_hours = VALUES(pr_full_day_hours),
            pr_status = VALUES(pr_status),
            pr_attendance_detail = VALUES(pr_attendance_detail),
            pr_punch_records = VALUES(pr_punch_records),
            pr_is_late = VALUES(pr_is_late),
            pr_is_early_exit = VALUES(pr_is_early_exit),
            pr_permission_usage_count = VALUES(pr_permission_usage_count),
            pr_late_occurrence_count = VALUES(pr_late_occurrence_count),
            pr_early_exit_occurrence_count = VALUES(pr_early_exit_occurrence_count),
            pr_penalty_days = 0,
            pr_penalty_reason = NULL,
            pr_pre_penalty_status = NULL,
            pr_pre_penalty_ot_hours = NULL,
            pr_updated_by = VALUES(pr_updated_by)
        `,
        [
            targetPrEmployeeId,
            companyId,
            date,
            checkIn || null,
            checkOut || null,
            workHours,
            overtimeHours,
            fullDayHours || 0,
            status,
            attendanceDetail,
            punchRecordsJson,
            isLate ? 1 : 0,
            isEarlyExit ? 1 : 0,
            permissionUsageCount,
            lateOccurrenceCount,
            earlyExitOccurrenceCount,
            submittedBy || 'SYSTEM',
            'MANUAL_ENTRY'
        ]
    );

    let attendanceId = result.insertId;
    if (!attendanceId) {
        const [idRows] = await db.query<RowDataPacket[]>(
            'SELECT pr_attendance_id FROM pr_attendance WHERE pr_employee_id = ? AND pr_attendance_date = ?',
            [targetPrEmployeeId, date]
        );
        if (idRows[0]) {
            attendanceId = idRows[0].pr_attendance_id;
        }
    }

    if (attendanceId) {
        const [newRecords] = await db.query<RowDataPacket[]>(
            'SELECT * FROM pr_attendance WHERE pr_attendance_id = ?',
            [attendanceId]
        );
        const newData = newRecords.length > 0 ? newRecords[0] : null;

        if (newData) {
            await recordLog(() => logActivity(
                Number(companyId),
                'Manual Attendance',
                'pr_attendance',
                attendanceId,
                oldData ? 'UPDATE' : 'INSERT',
                oldData || null,
                newData,
                submittedBy || 'SYSTEM',
                Number(employeeId)
            ));
        }

        const [oldSessions] = await db.query<RowDataPacket[]>('SELECT * FROM pr_attendance_sessions WHERE pr_attendance_id = ?', [attendanceId]);
        await db.query('DELETE FROM pr_attendance_sessions WHERE pr_attendance_id = ?', [attendanceId]);

        for (const old of oldSessions) {
            await recordLog(() => logActivity(
                Number(companyId),
                'Attendance Sessions',
                'pr_attendance_sessions',
                old.pr_session_id,
                'UPDATE',
                old,
                sessions,
                submittedBy || 'SYSTEM',
                Number(employeeId),
                'pr_attendance_sessions_activity_logs'
            ));
        }

        if (!hasNoPunches && sessions && sessions.length > 0) {
            for (const session of sessions) {
                if (session.check_in_time || session.check_out_time) {
                    const [sessRes] = await db.query<ResultSetHeader>(
                        `INSERT INTO pr_attendance_sessions (pr_company_id, pr_attendance_id, pr_check_in, pr_check_out)
                         VALUES (?, ?, ?, ?)`,
                        [companyId, attendanceId, session.check_in_time || null, session.check_out_time || null]
                    );
                    if (oldSessions.length === 0) {
                        const insertedSessId = sessRes.insertId;
                        await recordLog(() => logActivity(
                            Number(companyId),
                            'Attendance Sessions',
                            'pr_attendance_sessions',
                            insertedSessId,
                            'INSERT',
                            null,
                            { pr_session_id: insertedSessId, pr_attendance_id: attendanceId, pr_check_in: session.check_in_time || null, pr_check_out: session.check_out_time || null },
                            submittedBy || 'SYSTEM',
                            Number(employeeId),
                            'pr_attendance_sessions_activity_logs'
                        ));
                    }
                }
            }
        }
    }

    return attendanceId || null;
}

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
    try {
        const { authenticated, user } = verifyAuth(req);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        const canView = (await checkPermission(user, 'MANUAL_ATTENDANCE', 'view')) || (await checkPermission(user, 'ATTENDANCE_RECORDS', 'view'));
        if (!canView) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }
        const { searchParams } = new URL(req.url);
        const employeeId = searchParams.get('employeeId');
        const date = searchParams.get('date');
        const companyId = searchParams.get('companyId') || searchParams.get('company_id');

        if (!employeeId || !date) {
            return NextResponse.json({ success: false, message: 'Missing parameters' }, { status: 400 });
        }

        // 1. Resolve employee to cover any ID variant (PK id, pr_employee_id, or employee code)
        const [empRows] = await pool.query<RowDataPacket[]>(
            `SELECT e.id, e.pr_employee_id, e.pr_employee_code, e.pr_first_name, e.pr_middle_name, e.pr_last_name, e.pr_company_id,
                    e.pr_department_id, e.pr_subcategory_id, e.pr_designation_id, e.pr_date_of_joining,
                    d.pr_department_name
             FROM pr_employee_master e
             LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
             WHERE e.id = ? OR e.pr_employee_id = ? OR e.pr_employee_code = ? 
             ${companyId ? 'AND e.pr_company_id = ?' : ''} 
             LIMIT 1`,
            companyId ? [employeeId, employeeId, employeeId, companyId] : [employeeId, employeeId, employeeId]
        );

        const foundEmp = empRows[0];
        const targetPrEmpId = foundEmp ? foundEmp.pr_employee_id : employeeId;
        const targetEmpId = foundEmp ? foundEmp.id : employeeId;
        const targetCompId = companyId || foundEmp?.pr_company_id;

        // 2. Query attendance matching employee & date
        let attQuery = `
            SELECT a.*, 
                   e.id AS emp_id, 
                   e.pr_employee_id AS emp_code_id, 
                   e.pr_employee_code, 
                   e.pr_first_name, 
                   e.pr_middle_name,
                   e.pr_last_name,
                   e.pr_department_id,
                   e.pr_subcategory_id,
                   e.pr_designation_id
            FROM pr_attendance a
            LEFT JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('a', 'e', { preference: 'business_first', castAsChar: true })}
            WHERE (a.pr_employee_id = ? OR a.pr_employee_id = ? OR e.id = ? OR e.pr_employee_id = ? OR e.pr_employee_code = ?)
              AND (a.pr_attendance_date = ? OR DATE(a.pr_attendance_date) = ?)
        `;
        const params: any[] = [targetPrEmpId, targetEmpId, targetEmpId, targetPrEmpId, employeeId, date, date];
        if (targetCompId) {
            attQuery += ' AND a.pr_company_id = ?';
            params.push(targetCompId);
        }
        attQuery += ' ORDER BY a.pr_attendance_id DESC LIMIT 1';

        const [rows] = await pool.query<RowDataPacket[]>(attQuery, params);

        // Fetch shift details and approved permission for the employee on this date
        const shift = await getEmployeeShiftForDate(Number(targetPrEmpId), date);
        const permission = await getApprovedPermission(Number(targetPrEmpId), date);

        // Resolve company holiday / Sunday week-off applicable to this employee & date
        const cleanDate = normalizeHolidayDateStr(date);
        let matchedHoliday: any = null;
        let effectiveHolidayStatus: 'HOLIDAY' | 'WEEK_OFF' | null = null;
        let effectiveHolidayDetail: string | null = null;

        if (targetCompId && cleanDate) {
            await ensureCompanyAutoSundayCol(pool);
            const [[compRows], [holRows]] = await Promise.all([
                pool.query<RowDataPacket[]>(
                    `SELECT pr_auto_sunday_week_off,
                            DATE_FORMAT(pr_auto_sunday_week_off_until, '%Y-%m-%d') AS pr_auto_sunday_week_off_until,
                            pr_auto_sunday_week_off_history
                     FROM pr_company_master WHERE pr_company_id = ? LIMIT 1`,
                    [targetCompId]
                ),
                pool.query<(RowDataPacket & HolidayMasterLike)[]>(
                    `SELECT pr_holiday_id, pr_company_id, pr_holiday_name,
                            DATE_FORMAT(pr_holiday_date, "%Y-%m-%d") as pr_holiday_date,
                            pr_holiday_type, pr_applicable_branch, pr_is_active
                     FROM pr_holiday_master
                     WHERE pr_company_id = ? AND DATE(pr_holiday_date) = ? AND pr_is_active = 1`,
                    [targetCompId, cleanDate]
                )
            ]);

            const dojStr = normalizeHolidayDateStr(foundEmp?.pr_date_of_joining);
            const isAfterDoj = !dojStr || cleanDate >= dojStr;

            if (isAfterDoj) {
                matchedHoliday = findApplicableHolidayForEmployee(holRows, cleanDate, foundEmp?.pr_department_name);
                if (matchedHoliday) {
                    const mapped = holidayStatusAndDetail(matchedHoliday.pr_holiday_name);
                    effectiveHolidayStatus = mapped.status;
                    effectiveHolidayDetail = mapped.detail;
                } else {
                    const autoSunday = isAutoSundayWeekOffForDate(compRows[0], cleanDate);
                    const dateObj = new Date(`${cleanDate}T00:00:00`);
                    if (autoSunday && !Number.isNaN(dateObj.getTime()) && dateObj.getDay() === 0) {
                        effectiveHolidayStatus = 'WEEK_OFF';
                        effectiveHolidayDetail = 'Sunday Week-Off';
                    }
                }
            }
        }

        let data = rows;
        if (data.length > 0) {
            // Fetch sessions for the found attendance records
            for (const row of data) {
                const [sessionRows] = await pool.query<RowDataPacket[]>(
                    'SELECT pr_check_in, pr_check_out FROM pr_attendance_sessions WHERE pr_attendance_id = ? ORDER BY pr_session_id ASC',
                    [row.pr_attendance_id]
                );
                row.sessions = sessionRows.map(s => ({
                    check_in: s.pr_check_in,
                    check_out: s.pr_check_out
                }));
            }

            // Attach shift, permission and holiday info to existing attendance record
            data = data.map(row => {
                const hasPunch = hasAttendancePunchTime(row.pr_check_in) ||
                    hasAttendancePunchTime(row.pr_check_out) ||
                    (Array.isArray(row.sessions) && row.sessions.length > 0);
                const statusUpper = String(row.pr_status || '').trim().toUpperCase();
                const shouldOverlayHoliday =
                    Boolean(effectiveHolidayStatus) &&
                    !hasPunch &&
                    ['ABSENT', 'MISSING', 'NOT_RECORDED', ''].includes(statusUpper);

                return {
                    ...row,
                    pr_status: shouldOverlayHoliday ? effectiveHolidayStatus : row.pr_status,
                    pr_attendance_detail: shouldOverlayHoliday ? effectiveHolidayDetail : row.pr_attendance_detail,
                    shiftStart: shift?.pr_start_time || null,
                    shiftEnd: shift?.pr_end_time || null,
                    permission: permission || null,
                    holiday: matchedHoliday || null
                };
            });
        } else if (shift || permission || foundEmp || effectiveHolidayStatus) {
            // Return shift/permission/employee/holiday info placeholder if no attendance record found yet
            data = [{
                shiftStart: shift?.pr_start_time || null,
                shiftEnd: shift?.pr_end_time || null,
                pr_status: effectiveHolidayStatus || 'NOT_RECORDED',
                pr_attendance_detail: effectiveHolidayDetail || null,
                permission: permission || null,
                holiday: matchedHoliday || null,
                pr_first_name: foundEmp?.pr_first_name || '',
                pr_middle_name: foundEmp?.pr_middle_name || '',
                pr_last_name: foundEmp?.pr_last_name || '',
                pr_employee_id: foundEmp?.pr_employee_id || employeeId,
                pr_department_id: foundEmp?.pr_department_id || null,
                pr_subcategory_id: foundEmp?.pr_subcategory_id || null,
                pr_designation_id: foundEmp?.pr_designation_id || null
            }] as any;
        }

        return NextResponse.json({ success: true, data: data, holiday: matchedHoliday || null });
    } catch (err: any) {
        console.error('Error in manual entry GET:', err);
        return NextResponse.json({ success: false, message: err.message }, { status: 500 });
    }
}

export async function POST(req: Request) {
    try {
        const { authenticated, user } = verifyAuth(req);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        const canWrite = (await checkPermission(user, 'MANUAL_ATTENDANCE', 'create')) || (await checkPermission(user, 'MANUAL_ATTENDANCE', 'edit'));
        if (!canWrite) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }
        const data = await req.json();
        const {
            pr_employee_id: employeeId,
            pr_company_id: companyId,
            attendance_date: date,
            check_in_time: checkInFallback,
            check_out_time: checkOutFallback,
            sessions,
            status: manualStatus,
            leave_type: leaveType,
            manual_ot_hours,
            full_day_hours: payloadFullDayHours,
            notes,
            created_by: submittedBy
        } = data;

        let checkIn = checkInFallback;
        let checkOut = checkOutFallback;

        // If sessions exist, extract earliest checkIn and latest checkOut
        if (sessions && sessions.length > 0) {
            checkIn = sessions[0].check_in_time || checkInFallback;
            checkOut = sessions[sessions.length - 1].check_out_time || checkOutFallback;
        }

        if (!employeeId || !companyId || !date) {
            return NextResponse.json({ success: false, message: 'Missing required fields' }, { status: 400 });
        }

        const [employeeRows] = await pool.query<RowDataPacket[]>(
            'SELECT id, pr_employee_id, pr_date_of_joining, pr_ot_applicable, pr_enable_custom_hours_salary, pr_more_than_half_day_hours, pr_custom_min_work_hours, pr_custom_work_interval_minutes, pr_auto_half_day_enabled FROM pr_employee_master WHERE id = ? OR pr_employee_id = ? LIMIT 1',
            [employeeId, employeeId]
        );

        if (!employeeRows[0]) throw new Error('Employee not found');
        const employee = employeeRows[0];
        const targetPrEmployeeId = Number(employee.pr_employee_id);

        // 1. SYNC LEAVE (Block or Warn if employee is on leave)
        const [leaveAllocation] = await pool.query<RowDataPacket[]>(
            `SELECT pr_leave_category FROM pr_leave_allocation 
             WHERE pr_employee_id = ? AND ? BETWEEN pr_from_date AND pr_to_date AND pr_is_active = 1 LIMIT 1`,
            [targetPrEmployeeId, date]
        );

        const [leaveRequest] = await pool.query<RowDataPacket[]>(
            `SELECT LTM.pr_leave_name FROM pr_leave_request LR
             JOIN pr_leave_type_master LTM ON LR.pr_leave_type_id = LTM.pr_leave_type_id
             WHERE LR.pr_employee_id = ? AND ? BETWEEN LR.pr_from_date AND LR.pr_to_date 
             AND LR.pr_status = 'APPROVED' LIMIT 1`,
            [targetPrEmployeeId, date]
        );

        let fullDayHours = payloadFullDayHours !== undefined && payloadFullDayHours !== null && Number(payloadFullDayHours) > 0 
            ? Number(payloadFullDayHours) 
            : 0;
        if (fullDayHours <= 0) {
            const [compHours] = await pool.query<RowDataPacket[]>(
                'SELECT pr_full_day_hours FROM pr_company_master WHERE pr_company_id = ? LIMIT 1',
                [companyId]
            );
            fullDayHours = Number(compHours?.[0]?.pr_full_day_hours) || 0;
        }

        const doj = employee.pr_date_of_joining;
        if (doj) {
            const dojDate = new Date(doj);
            dojDate.setHours(0, 0, 0, 0);

            const attendanceDateObj = new Date(date);
            attendanceDateObj.setHours(0, 0, 0, 0);

            if (attendanceDateObj < dojDate) {
                return NextResponse.json({
                    success: false,
                    message: `Cannot record attendance before Date of Joining (${dojDate.toISOString().split('T')[0]})`
                }, { status: 400 });
            }
        }

        let status: any = manualStatus || 'PRESENT';
        let workHours = 0;
        let overtimeHours = 0;
        let attendanceDetail = notes || 'Manual Entry';
        let isLate = false;
        let isEarlyExit = false;
        let permissionUsageCount: string | null = null;
        let lateOccurrenceCount: string | null = null;
        let earlyExitOccurrenceCount: string | null = null;
        let manualNotes = notes || '';

        const upperManualStatus = (manualStatus || '').toUpperCase().trim();
        const isAbsent = upperManualStatus === 'ABSENT';
        const isOD = upperManualStatus === 'OD' || upperManualStatus === 'ON_DUTY' || data.is_od;
        const isHoliday = upperManualStatus === 'HOLIDAY' || upperManualStatus === 'H';
        const isWeekOff = upperManualStatus === 'WEEK_OFF' || upperManualStatus === 'WO' || upperManualStatus === 'WEEKOFF';
        const isHalfDay = upperManualStatus === 'HALF_DAY' || upperManualStatus === 'HD';
        const isLeave = upperManualStatus === 'LEAVE' || (upperManualStatus && !['PRESENT', 'ABSENT', 'HALF_DAY', 'OD', 'ON_DUTY', 'HOLIDAY', 'H', 'WEEK_OFF', 'WO', 'WEEKOFF'].includes(upperManualStatus));
        const isDirectPresent = upperManualStatus === 'PRESENT' && !checkIn && !checkOut;

        if (!isOD && !isHoliday && !isWeekOff && (leaveAllocation.length > 0 || leaveRequest.length > 0)) {
            // Prefer short code (e.g., 'CL', 'SL', etc.) for status
            const leaveShort = leaveRequest[0]?.pr_leave_name || leaveAllocation[0]?.pr_leave_category || 'LEAVE';
            if (!checkIn && !checkOut) {
                status = leaveShort;
                attendanceDetail = `On Leave: ${leaveShort}`;
            } else {
                manualNotes += ` [Warning: Employee has approved leave (${leaveShort}) today]`;
            }
        }

        // Fetch penalty rules once at the top level (Shift Master Grace only; no rule grace)
        const [penaltyRules] = await pool.query<RowDataPacket[]>(
            'SELECT pr_permission_penalty_days FROM pr_late_penalty_rules WHERE pr_company_id = ? AND pr_is_active = 1 LIMIT 1',
            [companyId]
        );

        const penaltyDays = Number(penaltyRules[0]?.pr_permission_penalty_days ?? 0);

        if (isContinuousTwoDaySplit(sessions, upperManualStatus, isHoliday || isWeekOff || isAbsent || isLeave || isOD || isHalfDay)) {
            await ensureCompanyAttendanceSettingsCols(pool);
            const [companySettingRows] = await pool.query<RowDataPacket[]>(
                'SELECT pr_enable_24h_duty_split FROM pr_company_master WHERE pr_company_id = ? LIMIT 1',
                [companyId]
            );
            const is24hSplitEnabled = Number(companySettingRows?.[0]?.pr_enable_24h_duty_split || 0) === 1;

            if (is24hSplitEnabled) {
                const [day1Session, day2Session] = sessions;
                const nextDateStr = addDaysYMD(date, 1);

                const conn = await pool.getConnection();
                const deferredActivityLogs: Array<() => Promise<void>> = [];
                let day1AttendanceId: number | null = null;
                let day2AttendanceId: number | null = null;

                try {
                    await ensurePenaltySchema(conn);
                    await conn.beginTransaction();

                    // Prevent overwriting existing biometric or manual attendance records on either split date
                    const [existingSplitRows] = await conn.query<RowDataPacket[]>(
                        `SELECT pr_attendance_id,
                                DATE_FORMAT(pr_attendance_date, '%Y-%m-%d') AS att_date,
                                pr_status,
                                pr_check_in,
                                pr_check_out,
                                pr_created_by,
                                pr_updated_by
                         FROM pr_attendance
                         WHERE pr_employee_id = ?
                           AND pr_attendance_date IN (?, ?)
                         FOR UPDATE`,
                        [targetPrEmployeeId, date, nextDateStr]
                    );

                    const conflicts = (existingSplitRows || []).filter((r) => {
                        const st = String(r.pr_status || '').trim().toUpperCase();
                        return st !== 'NOT_RECORDED' || Boolean(r.pr_check_in) || Boolean(r.pr_check_out);
                    });

                    if (conflicts.length > 0) {
                        await conn.rollback();
                        const conflictSummary = conflicts
                            .map((c) => `${c.att_date} (${c.pr_status || 'EXISTING'})`)
                            .join(', ');
                        return NextResponse.json(
                            {
                                success: false,
                                conflict: true,
                                conflictingDates: conflicts.map((c) => c.att_date),
                                conflicts: conflicts.map((c) => ({
                                    attendanceId: c.pr_attendance_id,
                                    date: c.att_date,
                                    status: c.pr_status,
                                    checkIn: c.pr_check_in,
                                    checkOut: c.pr_check_out,
                                    source: c.pr_updated_by || c.pr_created_by || 'EXISTING',
                                })),
                                message: `Cannot save continuous 24h attendance: existing attendance record found on ${conflictSummary}. Please clear or remove existing record(s) first.`,
                            },
                            { status: 409 }
                        );
                    }

                    // Evaluate each split session independently using existing OT & shift rules
                    const day1Shift = await getEmployeeShiftForDate(Number(employeeId), date);
                    const day1Eval = await evaluateTimedManualAttendance({
                        employee,
                        employeeId,
                        companyId,
                        date,
                        checkIn: day1Session.check_in_time,
                        checkOut: day1Session.check_out_time,
                        sessions: [day1Session],
                        shift: day1Shift,
                        fullDayHours,
                        penaltyDays,
                        manualNotes,
                        manual_ot_hours: undefined,
                        conn,
                    });

                    const day2BaseShift = (await getEmployeeShiftForDate(Number(employeeId), nextDateStr)) || day1Shift;
                    const day2NightShift = await resolveNightContinuationShift(companyId, day2Session.check_in_time, day2BaseShift, conn);
                    const day2Eval = await evaluateTimedManualAttendance({
                        employee,
                        employeeId,
                        companyId,
                        date: nextDateStr,
                        checkIn: day2Session.check_in_time,
                        checkOut: day2Session.check_out_time,
                        sessions: [day2Session],
                        shift: day2NightShift,
                        fullDayHours,
                        penaltyDays,
                        manualNotes,
                        manual_ot_hours: undefined,
                        conn,
                    });

                    // Apply manual_ot_hours at most once across the split (never doubled)
                    const manualOtAlloc = allocateManualOtAcrossSplitDays(
                        manual_ot_hours,
                        day1Eval.overtimeHours,
                        day2Eval.overtimeHours
                    );
                    if (manualOtAlloc) {
                        day1Eval.overtimeHours = manualOtAlloc.day1Ot;
                        day2Eval.overtimeHours = manualOtAlloc.day2Ot;
                        day1Eval.attendanceDetail += ` | Manual OT Override: ${manualOtAlloc.day1Ot}h (of ${manualOtAlloc.totalManualOt}h total)`;
                        day2Eval.attendanceDetail += ` | Manual OT Override: ${manualOtAlloc.day2Ot}h (of ${manualOtAlloc.totalManualOt}h total)`;
                    }

                    const day1PunchJson = buildManualPunchRecordsJson({
                        hasNoPunches: false,
                        sessions: [day1Session],
                        checkIn: day1Session.check_in_time,
                        checkOut: day1Session.check_out_time,
                    });
                    const day2PunchJson = buildManualPunchRecordsJson({
                        hasNoPunches: false,
                        sessions: [day2Session],
                        checkIn: day2Session.check_in_time,
                        checkOut: day2Session.check_out_time,
                    });

                    const day1Detail = `${day1Eval.attendanceDetail} | Continuous Duty Split -> ${nextDateStr}`;
                    let day2Detail = `${day2Eval.attendanceDetail} | Continuous Duty from ${date}`;
                    if (day2Eval.overtimeHours > 0 && !day2Detail.includes('Manual OT Override')) {
                        day2Detail += ` | Manual OT Override: ${day2Eval.overtimeHours}h`;
                    }

                    // Upsert both days and their sessions atomically in the single transaction
                    day1AttendanceId = await upsertManualAttendanceRecord({
                        targetPrEmployeeId,
                        employeeId,
                        companyId,
                        date,
                        checkIn: day1Session.check_in_time,
                        checkOut: day1Session.check_out_time,
                        workHours: day1Eval.workHours,
                        overtimeHours: day1Eval.overtimeHours,
                        fullDayHours,
                        status: day1Eval.status,
                        attendanceDetail: day1Detail,
                        punchRecordsJson: day1PunchJson,
                        isLate: day1Eval.isLate,
                        isEarlyExit: day1Eval.isEarlyExit,
                        permissionUsageCount: day1Eval.permissionUsageCount,
                        lateOccurrenceCount: day1Eval.lateOccurrenceCount,
                        earlyExitOccurrenceCount: day1Eval.earlyExitOccurrenceCount,
                        submittedBy,
                        hasNoPunches: false,
                        sessions: [day1Session],
                        conn,
                        deferredActivityLogs,
                    });

                    day2AttendanceId = await upsertManualAttendanceRecord({
                        targetPrEmployeeId,
                        employeeId,
                        companyId,
                        date: nextDateStr,
                        checkIn: day2Session.check_in_time,
                        checkOut: day2Session.check_out_time,
                        workHours: day2Eval.workHours,
                        overtimeHours: day2Eval.overtimeHours,
                        fullDayHours,
                        status: day2Eval.status,
                        attendanceDetail: day2Detail,
                        punchRecordsJson: day2PunchJson,
                        isLate: day2Eval.isLate,
                        isEarlyExit: day2Eval.isEarlyExit,
                        permissionUsageCount: day2Eval.permissionUsageCount,
                        lateOccurrenceCount: day2Eval.lateOccurrenceCount,
                        earlyExitOccurrenceCount: day2Eval.earlyExitOccurrenceCount,
                        submittedBy,
                        hasNoPunches: false,
                        sessions: [day2Session],
                        conn,
                        deferredActivityLogs,
                    });

                    await recalculateEmployeePenaltyTimeline({
                        companyId: Number(companyId),
                        employeeId: targetPrEmployeeId,
                        fromDate: date,
                        conn,
                    });

                    await conn.commit();
                } catch (splitErr) {
                    try {
                        await conn.rollback();
                    } catch {}
                    throw splitErr;
                } finally {
                    conn.release();
                }

                for (const writeLog of deferredActivityLogs) {
                    await writeLog();
                }

                return NextResponse.json({
                    success: true,
                    message: `Attendance split across 2 days (${date} & ${nextDateStr}) and saved successfully`,
                    attendanceId: day1AttendanceId,
                    splitAttendanceId: day2AttendanceId,
                });
            }
        }

        if (isHoliday) {
            status = 'HOLIDAY';
            workHours = 0;
            overtimeHours = 0;
            checkIn = null;
            checkOut = null;
            isLate = false;
            isEarlyExit = false;
            attendanceDetail = `Manual Entry: Holiday${notes ? ' (' + notes + ')' : ''}`;
        } else if (isWeekOff) {
            status = 'WEEK_OFF';
            workHours = 0;
            overtimeHours = 0;
            checkIn = null;
            checkOut = null;
            isLate = false;
            isEarlyExit = false;
            attendanceDetail = `Manual Entry: Week-off (WO)${notes ? ' (' + notes + ')' : ''}`;
        } else if (isAbsent) {
            status = 'ABSENT';
            workHours = 0;
            overtimeHours = 0;
            checkIn = null;
            checkOut = null;
            isLate = false;
            isEarlyExit = false;
            attendanceDetail = `Manual Entry: Marked as Absent${notes ? ' - ' + notes : ''}`;
        } else if (isLeave) {
            const finalLeave = leaveType || (upperManualStatus !== 'LEAVE' && upperManualStatus ? upperManualStatus : 'LEAVE');
            status = String(finalLeave).slice(0, 50);
            workHours = 0;
            overtimeHours = 0;
            checkIn = null;
            checkOut = null;
            isLate = false;
            isEarlyExit = false;
            attendanceDetail = `Manual Entry: Leave (${status})${notes ? ' - ' + notes : ''}`;
        } else if (isOD) {
            status = 'OD';
            workHours = Number(fullDayHours);
            const odDetail = data.od_reason || notes || '';
            attendanceDetail = `Manual Entry: On Duty (OD)${odDetail ? ' - ' + odDetail : ''}`;
            checkIn = null;
            checkOut = null;
            isLate = false;
            isEarlyExit = false;
            overtimeHours = 0;
        } else if (isHalfDay && (!checkIn || !checkOut)) {
            status = 'HALF_DAY';
            workHours = (Number(fullDayHours)) / 2;
            attendanceDetail = `Manual Entry: Half Day${notes ? ' - ' + notes : ''}`;
            checkIn = null;
            checkOut = null;
            isLate = false;
            isEarlyExit = false;
            overtimeHours = 0;
        } else if (isDirectPresent) {
            const shift = await getEmployeeShiftForDate(Number(employeeId), date);
            checkIn = shift?.pr_start_time;
            checkOut = shift?.pr_end_time;
            status = 'PRESENT';
            workHours = Number(fullDayHours);
            attendanceDetail = `Manual Entry: Marked as Present${notes ? ' - ' + notes : ''}`;
            isLate = false;
            isEarlyExit = false;
            overtimeHours = 0;
        } else if (checkIn && checkOut) {
            // Calculate work hours and status if times are provided
            const shift = await getEmployeeShiftForDate(Number(employeeId), date);
            const fullDayThresh = Number(fullDayHours) || 0;
            const shiftDuration = shift ? ((timeToMinutes(shift.pr_end_time) - timeToMinutes(shift.pr_start_time)) / 60) : 0;
            const target = fullDayThresh > 0 ? fullDayThresh : shiftDuration;

            if (shift) {
                const permission = await getApprovedPermission(Number(employeeId), date);
                let permissionHours = 0;
                if (permission) {
                    const pStart = permission.pr_from_time.length === 5 ? permission.pr_from_time + ':00' : permission.pr_from_time;
                    const pEnd = permission.pr_to_time.length === 5 ? permission.pr_to_time + ':00' : permission.pr_to_time;
                    permissionHours = Math.max(0, (timeToMinutes(pEnd) - timeToMinutes(pStart)) / 60);
                }

                workHours = 0;
                if (sessions && sessions.length > 0) {
                    let pureWorkMins = 0;
                    for (const session of sessions) {
                        if (session.check_in_time && session.check_out_time) {
                            const cIn = timeToMinutes(session.check_in_time);
                            const cOut = timeToMinutes(session.check_out_time);
                            const startM = timeToMinutes(shift.pr_start_time);
                            const endM = timeToMinutes(shift.pr_end_time);
                            const isNight = shift.pr_is_night_shift || endM < startM;
                            let wMins = 0;
                            if (isNight) {
                                if (cOut < cIn) wMins = (1440 - cIn) + cOut;
                                else wMins = cOut - cIn;
                            } else {
                                wMins = cOut - cIn;
                            }
                            pureWorkMins += wMins;
                        }
                    }
                    const shiftStartM = timeToMinutes(shift.pr_start_time);
                    let shiftEndM = timeToMinutes(shift.pr_end_time);
                    if (shiftEndM < shiftStartM || shift.pr_is_night_shift) shiftEndM += 1440;
                    const halfShiftMins = Math.max(0, (shiftEndM - shiftStartM) / 2);

                    if (sessions.length === 1 && shift.pr_break_minutes > 0 && pureWorkMins > halfShiftMins) {
                        pureWorkMins = Math.max(0, pureWorkMins - shift.pr_break_minutes);
                    }
                    workHours = Math.round((pureWorkMins / 60) * 100) / 100;
                } else {
                    workHours = calculateWorkHours(checkIn, checkOut, shift);
                }

                const leave = await getApprovedLeave(Number(employeeId), date);
                let leaveHours = 0;
                if (leave && (leave.pr_leave_duration === 'Morning Half' || leave.pr_leave_duration === 'Evening Half')) {
                    leaveHours = target / 2;
                }

                const effectiveWorkHours = workHours + permissionHours + leaveHours;

                const statusResult = determineAttendanceStatus(
                    checkIn,
                    checkOut,
                    shift,
                    target,
                    effectiveWorkHours,
                    penaltyDays,
                    date,
                    leave?.pr_leave_duration,
                    leave?.pr_is_paid === 1,
                    {
                        enableCustomHours: employee.pr_enable_custom_hours_salary === 1,
                        moreThanHalfDayHours: parseFloat(employee.pr_more_than_half_day_hours) || 0,
                        minWorkHours: parseFloat(employee.pr_custom_min_work_hours) || 0,
                        intervalMinutes: parseInt(employee.pr_custom_work_interval_minutes) || 0,
                        autoHalfDay: employee.pr_auto_half_day_enabled !== 0
                    }
                );

                status = statusResult.status;
                isLate = statusResult.isLate;
                isEarlyExit = statusResult.isEarlyExit;

                // --- Permission Limit Check (Monthly) ---
                if (permission) {
                    const [permMaster] = await pool.query<RowDataPacket[]>(
                        'SELECT pr_max_count_per_month FROM pr_permission_master WHERE pr_permission_id = ? AND pr_is_active = 1',
                        [permission.pr_permission_category_id]
                    );

                    if (permMaster.length > 0 && permMaster[0].pr_max_count_per_month) {
                        const currentUsageCount = await countMonthlyPermissionUsage(Number(employeeId), permission.pr_permission_category_id, date);
                        const totalInMonth = currentUsageCount + 1;
                        permissionUsageCount = `${totalInMonth}/${permMaster[0].pr_max_count_per_month}`;

                        if (totalInMonth > permMaster[0].pr_max_count_per_month) {
                            if (penaltyDays > 0) {
                                if (status === 'PRESENT') {
                                    status = penaltyDays >= 1.0 ? 'ABSENT' : 'HALF_DAY';
                                } else if (status === 'HALF_DAY') {
                                    status = 'ABSENT';
                                }
                                manualNotes += ` [${status} - Permission Limit Exceeded ${permissionUsageCount}]`;
                            } else {
                                manualNotes += ` [Permission Limit Exceeded ${permissionUsageCount} - No Penalty Configured]`;
                            }
                        }
                    }
                }

                // --- Permission Waived Check ---
                // Even with determineAttendanceStatus returning HALF_DAY, we can "waive" it if permission covers the gap
                if ((isLate || isEarlyExit || statusResult.isPenaltyLate || statusResult.isPenaltyEarly) && permission) {
                    const checkInMinsVal = timeToMinutes(checkIn);
                    const checkOutMinsVal = timeToMinutes(checkOut);
                    const permStartMins = timeToMinutes(permission.pr_from_time);
                    const permEndMins = timeToMinutes(permission.pr_to_time);
                    const startMinsVal = timeToMinutes(shift.pr_start_time);
                    const endMinsVal = timeToMinutes(shift.pr_end_time);
                    const shiftGraceInVal = shift.pr_shift_grace_in_minutes ?? shift.pr_grace_in_minutes ?? 0;
                    const shiftGraceOutVal = shift.pr_shift_grace_out_minutes ?? shift.pr_grace_out_minutes ?? 0;

                    let waived = false;
                    if ((isLate || statusResult.isPenaltyLate) && checkInMinsVal >= permStartMins && checkInMinsVal <= (permEndMins + shiftGraceInVal) && permStartMins <= (startMinsVal + shiftGraceInVal)) {
                        isLate = false;
                        waived = true;
                        manualNotes += ' [Late Waived]';
                    }
                    if ((isEarlyExit || statusResult.isPenaltyEarly) && checkOutMinsVal <= permEndMins && checkOutMinsVal >= (permStartMins - shiftGraceOutVal) && permEndMins >= (endMinsVal - shiftGraceOutVal)) {
                        isEarlyExit = false;
                        waived = true;
                        manualNotes += ' [Early Exit Waived]';
                    }

                    if (waived) {
                        if (effectiveWorkHours >= target) status = 'PRESENT';
                        else if (effectiveWorkHours >= target * 0.5) status = 'HALF_DAY';
                        else status = 'ABSENT';

                        manualNotes = manualNotes.replace(/ \[HALF_DAY - Exceeded Late Limit\]/g, '');
                        manualNotes = manualNotes.replace(/ \[ABSENT - Exceeded Late Limit\]/g, '');
                        manualNotes = manualNotes.replace(/ \[HALF_DAY - Exceeded Early Exit Limit\]/g, '');
                        manualNotes = manualNotes.replace(/ \[ABSENT - Exceeded Early Exit Limit\]/g, '');
                    }
                }

                // --- Occurrence Penalty logic is handled continuously via recalculateEmployeePenaltyTimeline ---

                // --- OT CALCULATION AND FINAL DETAILS ---
                if (status === 'PRESENT') {
                    const otRules = await getOvertimeRules(companyId, Number(employeeId), date);
                    if (otRules && String(otRules.pr_ot_applicable || 'YES').toUpperCase() !== 'NO') {
                        const includePreShiftOt = otRules.pr_include_pre_shift_ot === 1;
                        const actualIn = timeToMinutes(checkIn);
                        const actualOut = timeToMinutes(checkOut);
                        const totalWorkMins = (actualOut < actualIn ? 1440 + actualOut : actualOut) - actualIn - (shift.pr_break_minutes || 0);
                        const otRes = calculateCentralizedOvertime({
                            checkIn,
                            checkOut,
                            workHours: Math.max(0, totalWorkMins / 60),
                            otEligible: true,
                            attendanceDate: date,
                            preShiftOtAllowed: includePreShiftOt,
                            fullDayHours: target,
                            shift,
                            rules: otRules,
                        });
                        overtimeHours = otRes.roundedOtHours || 0;
                    } else {
                        overtimeHours = 0;
                    }
                } else {
                    overtimeHours = 0;
                }

                if (!manualNotes.includes('Waived') && !manualNotes.includes('LATE') && !manualNotes.includes('EARLY') && permission && !manualNotes.includes('Exceeded')) {
                    manualNotes += ' [Permission Approved]';
                }

                attendanceDetail = generateAttendanceDetail(checkIn, checkOut, shift, workHours, target, status, isLate, isEarlyExit, leave?.pr_leave_duration, leave?.pr_leave_name);
                if (manualNotes) attendanceDetail += ` | Notes: ${manualNotes}`;

            } else {
                // No shift assigned for this date - calculate pure worked hours based on time difference
                const target = Number(fullDayHours) || 0;

                const permission = await getApprovedPermission(Number(employeeId), date);
                let permissionHours = 0;
                if (permission) {
                    const pStart = permission.pr_from_time.length === 5 ? permission.pr_from_time + ':00' : permission.pr_from_time;
                    const pEnd = permission.pr_to_time.length === 5 ? permission.pr_to_time + ':00' : permission.pr_to_time;
                    permissionHours = Math.max(0, (timeToMinutes(pEnd) - timeToMinutes(pStart)) / 60);
                }

                workHours = 0;
                if (sessions && sessions.length > 0) {
                    let wTotal = 0;
                    for (const session of sessions) {
                        if (session.check_in_time && session.check_out_time) {
                            const inM = timeToMinutes(session.check_in_time);
                            const outM = timeToMinutes(session.check_out_time);
                            let sessMins = outM - inM;
                            if (sessMins < 0) sessMins += 1440;
                            wTotal += sessMins;
                        }
                    }
                    workHours = Math.round((wTotal / 60) * 100) / 100;
                } else {
                    const cInMins = timeToMinutes(checkIn);
                    let cOutMins = timeToMinutes(checkOut);
                    if (cOutMins < cInMins) cOutMins += 1440;
                    workHours = Math.round(((cOutMins - cInMins) / 60) * 100) / 100;
                }

                const effectiveWorkHours = workHours + permissionHours;

                // Determine status solely on duration
                if (target > 0 && effectiveWorkHours >= target) {
                    status = 'PRESENT';
                    overtimeHours = Math.max(0, effectiveWorkHours - target);
                }
                else if (target > 0 && effectiveWorkHours >= (target / 2)) status = 'HALF_DAY';
                else status = 'ABSENT';

                // NO Late/EarlyExit flagging for no-shift employees
                isLate = false;
                isEarlyExit = false;

                // Apply OT Rules
                const otRules = await getOvertimeRules(companyId, Number(employeeId), date);
                if (otRules && String(otRules.pr_ot_applicable || 'YES').toUpperCase() !== 'NO' && status === 'PRESENT') {
                    overtimeHours = applyOtRuleLimits(Math.round(overtimeHours * 60), otRules).eligibleHours;
                } else {
                    overtimeHours = 0;
                }

                attendanceDetail = `Manual Entry (No Shift): Work Hours ${formatHoursToHM(workHours)}${permission ? ' + Permission ' + formatHoursToHM(permissionHours) : ''}`;
                if (overtimeHours > 0) attendanceDetail += ` | OT ${formatHoursToHM(overtimeHours)}`;
            }
        } else if (checkIn) {
            const checkInStr = checkIn || '';
            let rawIn = checkInStr.includes(' ') ? checkInStr.split(' ')[1] : checkInStr;
            const parts = rawIn.split(':');
            if (parts.length === 2) rawIn = `${rawIn}:00`;

            const now = new Date();
            const checkInDateTime = new Date(`${date}T${rawIn || '00:00:00'}`);
            const diffHours = (now.getTime() - checkInDateTime.getTime()) / (1000 * 60 * 60);

            if (diffHours >= 24) {
                status = 'ABSENT';
            } else {
                status = 'PRESENT';
            }
            attendanceDetail = `Manual Entry: Check-in only at ${checkIn}. ${notes || ''}`;
        } else {
            if (upperManualStatus && !['PRESENT'].includes(upperManualStatus)) {
                status = upperManualStatus;
                attendanceDetail = `Manual Entry: ${upperManualStatus}${notes ? ' - ' + notes : ''}`;
            } else {
                status = 'ABSENT';
                attendanceDetail = `Manual Entry: No times provided. ${notes || ''}`;
            }
            isLate = false;
            isEarlyExit = false;
        }

        // Final safety check: Non-punch records should never have Late/Early flags
        if (['ABSENT', 'OD', 'HOLIDAY', 'WEEK_OFF', 'WO'].includes(status) || isLeave) {
            isLate = false;
            isEarlyExit = false;
        }

        if (manual_ot_hours !== undefined && manual_ot_hours !== null && manual_ot_hours !== '') {
            let mOt = parseFloat(manual_ot_hours) || 0;
            // Support both 0.25h and 15m (if entered > 12 as minutes e.g. 15 mins = 0.25h)
            if (mOt > 12 && mOt <= 720) {
                mOt = mOt / 60;
            }
            overtimeHours = Math.round(mOt * 100) / 100;
            if (!attendanceDetail.includes('Manual OT Override')) {
                attendanceDetail += ` | Manual OT Override: ${overtimeHours}h`;
            }
        }

        const hasNoPunches = isHoliday || isWeekOff || isAbsent || isLeave || isOD || (isHalfDay && (!checkIn || !checkOut));
        const punchRecordsJson = buildManualPunchRecordsJson({
            hasNoPunches,
            sessions: !isDirectPresent ? sessions : null,
            checkIn,
            checkOut
        });

        // Fetch old data for logging
        const [oldRecords] = await pool.query<RowDataPacket[]>(
            'SELECT * FROM pr_attendance WHERE pr_employee_id = ? AND pr_attendance_date = ?',
            [targetPrEmployeeId, date]
        );
        const oldData = oldRecords.length > 0 ? oldRecords[0] : null;

        await ensurePenaltySchema();
        // Upsert attendance
        const [result] = await pool.query<ResultSetHeader>(
            `INSERT INTO pr_attendance (
                pr_employee_id, pr_company_id, pr_attendance_date, 
                pr_check_in, pr_check_out, pr_work_hours, pr_overtime_hours, 
                pr_full_day_hours, pr_status, pr_attendance_detail, pr_punch_records,
                pr_is_late, pr_is_early_exit, 
                pr_permission_usage_count, pr_late_occurrence_count, pr_early_exit_occurrence_count,
                pr_penalty_days, pr_penalty_reason, pr_pre_penalty_status, pr_pre_penalty_ot_hours,
                pr_created_by, pr_updated_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, ?, ?)
            ON DUPLICATE KEY UPDATE
                pr_check_in = VALUES(pr_check_in),
                pr_check_out = VALUES(pr_check_out),
                pr_work_hours = VALUES(pr_work_hours),
                pr_overtime_hours = VALUES(pr_overtime_hours),
                pr_full_day_hours = VALUES(pr_full_day_hours),
                pr_status = VALUES(pr_status),
                pr_attendance_detail = VALUES(pr_attendance_detail),
                pr_punch_records = VALUES(pr_punch_records),
                pr_is_late = VALUES(pr_is_late),
                pr_is_early_exit = VALUES(pr_is_early_exit),
                pr_permission_usage_count = VALUES(pr_permission_usage_count),
                pr_late_occurrence_count = VALUES(pr_late_occurrence_count),
                pr_early_exit_occurrence_count = VALUES(pr_early_exit_occurrence_count),
                pr_penalty_days = 0,
                pr_penalty_reason = NULL,
                pr_pre_penalty_status = NULL,
                pr_pre_penalty_ot_hours = NULL,
                pr_updated_by = VALUES(pr_updated_by)
            `,
            [
                targetPrEmployeeId,
                companyId,
                date,
                checkIn || null,
                checkOut || null,
                workHours,
                overtimeHours,
                fullDayHours || 0,
                status,
                attendanceDetail,
                punchRecordsJson,
                isLate ? 1 : 0,
                isEarlyExit ? 1 : 0,
                permissionUsageCount,
                lateOccurrenceCount,
                earlyExitOccurrenceCount,
                submittedBy || 'SYSTEM',
                'MANUAL_ENTRY'
            ]
        );

        let attendanceId = result.insertId;
        if (!attendanceId) {
            const [idRows] = await pool.query<RowDataPacket[]>(
                'SELECT pr_attendance_id FROM pr_attendance WHERE pr_employee_id = ? AND pr_attendance_date = ?',
                [targetPrEmployeeId, date]
            );
            if (idRows[0]) {
                attendanceId = idRows[0].pr_attendance_id;
            }
        }

        // Log Activity
        if (attendanceId) {
            const [newRecords] = await pool.query<RowDataPacket[]>(
                'SELECT * FROM pr_attendance WHERE pr_attendance_id = ?',
                [attendanceId]
            );
            const newData = newRecords.length > 0 ? newRecords[0] : null;

            if (newData) {
                await logActivity(
                    companyId,
                    'Manual Attendance',
                    'pr_attendance',
                    attendanceId,
                    oldData ? 'UPDATE' : 'INSERT',
                    oldData || null,
                    newData,
                    submittedBy || 'SYSTEM',
                    employeeId
                );
            }
        }

        if (attendanceId) {
            // Delete existing sessions for this attendance record
            const [oldSessions] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_attendance_sessions WHERE pr_attendance_id = ?', [attendanceId]);
            await pool.query('DELETE FROM pr_attendance_sessions WHERE pr_attendance_id = ?', [attendanceId]);

            for (const old of oldSessions) {
                await logActivity(
                    companyId,
                    'Attendance Sessions',
                    'pr_attendance_sessions',
                    old.pr_session_id,
                    'UPDATE',
                    old,
                    sessions,
                    submittedBy || 'SYSTEM',
                    employeeId,
                    'pr_attendance_sessions_activity_logs'
                );
            }

            // Save new sessions if punch-based attendance is active
            if (!hasNoPunches && sessions && sessions.length > 0) {
                for (const session of sessions) {
                    if (session.check_in_time || session.check_out_time) {
                        const [sessRes] = await pool.query<ResultSetHeader>(
                            `INSERT INTO pr_attendance_sessions (pr_company_id, pr_attendance_id, pr_check_in, pr_check_out)
                             VALUES (?, ?, ?, ?)`,
                            [companyId, attendanceId, session.check_in_time || null, session.check_out_time || null]
                        );
                        if (oldSessions.length === 0) {
                            await logActivity(
                                companyId,
                                'Attendance Sessions',
                                'pr_attendance_sessions',
                                sessRes.insertId,
                                'INSERT',
                                null,
                                { pr_session_id: sessRes.insertId, pr_attendance_id: attendanceId, pr_check_in: session.check_in_time || null, pr_check_out: session.check_out_time || null },
                                submittedBy || 'SYSTEM',
                                employeeId,
                                'pr_attendance_sessions_activity_logs'
                            );
                        }
                    }
                }
            }
        }

        await recalculateEmployeePenaltyTimeline({
            companyId: Number(companyId),
            employeeId: targetPrEmployeeId,
            fromDate: date,
        });

        return NextResponse.json({
            success: true,
            message: 'Attendance saved successfully',
            attendanceId: attendanceId || null
        });
    } catch (err: any) {
        console.error('Error in manual entry POST:', err);
        return NextResponse.json({ success: false, message: err.message }, { status: 500 });
    }
}

export async function DELETE(req: Request) {
    try {
        const { authenticated, user } = verifyAuth(req);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        const canDelete = (await checkPermission(user, 'MANUAL_ATTENDANCE', 'delete')) || (await checkPermission(user, 'ATTENDANCE_RECORDS', 'delete'));
        if (!canDelete) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }
        const { searchParams } = new URL(req.url);
        const id = searchParams.get('id');
        const deletedByParam = searchParams.get('deletedBy');

        // Single record delete by ID (Query Param)
        if (id) {
            const [oldRecords] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_attendance WHERE pr_attendance_id = ?', [parseInt(id)]);
            const [oldSessions] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_attendance_sessions WHERE pr_attendance_id = ?', [parseInt(id)]);
            const [result] = await pool.query<ResultSetHeader>(
                'DELETE FROM pr_attendance WHERE pr_attendance_id = ?',
                [parseInt(id)]
            );

            if (oldRecords.length > 0 && result.affectedRows > 0) {
                const deletedDate = oldRecords[0].pr_attendance_date instanceof Date
                    ? `${oldRecords[0].pr_attendance_date.getFullYear()}-${String(oldRecords[0].pr_attendance_date.getMonth() + 1).padStart(2, '0')}-${String(oldRecords[0].pr_attendance_date.getDate()).padStart(2, '0')}`
                    : String(oldRecords[0].pr_attendance_date).split('T')[0].split(' ')[0];
                await recalculateEmployeePenaltyTimeline({
                    companyId: Number(oldRecords[0].pr_company_id),
                    employeeId: oldRecords[0].pr_employee_id,
                    fromDate: deletedDate,
                });
                await logActivity(
                    oldRecords[0].pr_company_id,
                    'Manual Attendance',
                    'pr_attendance',
                    oldRecords[0].pr_attendance_id,
                    'DELETE',
                    oldRecords[0],
                    null,
                    deletedByParam || 'SYSTEM',
                    oldRecords[0].pr_employee_id
                );

                for (const oldS of oldSessions) {
                    await logActivity(
                        oldRecords[0].pr_company_id,
                        'Attendance Sessions',
                        'pr_attendance_sessions',
                        oldS.pr_session_id,
                        'DELETE',
                        oldS,
                        null,
                        deletedByParam || 'SYSTEM',
                        oldRecords[0].pr_employee_id,
                        'pr_attendance_sessions_activity_logs'
                    );
                }
            }

            return NextResponse.json({
                success: true,
                message: result.affectedRows > 0 ? 'Attendance record deleted' : 'Record not found',
                deletedCount: result.affectedRows
            });
        }

        // Try to parse body for other deletion options
        let body: any = {};
        try {
            body = await req.json();
        } catch (e) {
            // If No ID and No Body, it's a bad request
            return NextResponse.json(
                { success: false, message: 'Missing deletion criteria (ID or filters)' },
                { status: 400 }
            );
        }

        const { attendanceId, companyId, employeeId, startDate, endDate } = body;

        // Single record delete by ID (Body)
        if (attendanceId) {
            const [oldRecords] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_attendance WHERE pr_attendance_id = ?', [parseInt(attendanceId)]);
            const [oldSessions] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_attendance_sessions WHERE pr_attendance_id = ?', [parseInt(attendanceId)]);
            const [result] = await pool.query<ResultSetHeader>(
                'DELETE FROM pr_attendance WHERE pr_attendance_id = ?',
                [parseInt(attendanceId)]
            );

            if (oldRecords.length > 0 && result.affectedRows > 0) {
                const deletedDate = oldRecords[0].pr_attendance_date instanceof Date
                    ? `${oldRecords[0].pr_attendance_date.getFullYear()}-${String(oldRecords[0].pr_attendance_date.getMonth() + 1).padStart(2, '0')}-${String(oldRecords[0].pr_attendance_date.getDate()).padStart(2, '0')}`
                    : String(oldRecords[0].pr_attendance_date).split('T')[0].split(' ')[0];
                await recalculateEmployeePenaltyTimeline({
                    companyId: Number(oldRecords[0].pr_company_id),
                    employeeId: oldRecords[0].pr_employee_id,
                    fromDate: deletedDate,
                });
                await logActivity(
                    oldRecords[0].pr_company_id,
                    'Manual Attendance',
                    'pr_attendance',
                    oldRecords[0].pr_attendance_id,
                    'DELETE',
                    oldRecords[0],
                    null,
                    body.deleted_by || 'SYSTEM',
                    oldRecords[0].pr_employee_id
                );

                for (const oldS of oldSessions) {
                    await logActivity(
                        oldRecords[0].pr_company_id,
                        'Attendance Sessions',
                        'pr_attendance_sessions',
                        oldS.pr_session_id,
                        'DELETE',
                        oldS,
                        null,
                        body.deleted_by || 'SYSTEM',
                        oldRecords[0].pr_employee_id,
                        'pr_attendance_sessions_activity_logs'
                    );
                }
            }

            return NextResponse.json({
                success: true,
                message: result.affectedRows > 0 ? 'Attendance record deleted' : 'Record not found',
                deletedCount: result.affectedRows
            });
        }

        // Bulk delete by filters
        if (!companyId) {
            return NextResponse.json(
                { success: false, message: 'Company ID is required' },
                { status: 400 }
            );
        }

        if (!startDate && !endDate && !employeeId) {
            return NextResponse.json(
                { success: false, message: 'At least one filter (date range or employee) is required' },
                { status: 400 }
            );
        }

        let query = 'DELETE FROM pr_attendance WHERE pr_company_id = ?';
        let selectQuery = 'SELECT * FROM pr_attendance WHERE pr_company_id = ?';
        const params: any[] = [parseInt(companyId)];

        if (employeeId) {
            query += ' AND pr_employee_id = ?';
            selectQuery += ' AND pr_employee_id = ?';
            params.push(parseInt(employeeId));
        }

        if (startDate) {
            query += ' AND pr_attendance_date >= ?';
            selectQuery += ' AND pr_attendance_date >= ?';
            params.push(startDate);
        }

        if (endDate) {
            query += ' AND pr_attendance_date <= ?';
            selectQuery += ' AND pr_attendance_date <= ?';
            params.push(endDate);
        }

        const [oldRecords] = await pool.query<RowDataPacket[]>(selectQuery, params);

        const attendanceIds = oldRecords.map(r => r.pr_attendance_id);
        let oldSessions: RowDataPacket[] = [];
        if (attendanceIds.length > 0) {
            const [sessions] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_attendance_sessions WHERE pr_attendance_id IN (?)', [attendanceIds]);
            oldSessions = sessions;
        }

        const [result] = await pool.query<ResultSetHeader>(query, params);

        if (result.affectedRows > 0) {
            await recalculateEmployeesFromEarliestDates({
                companyId: parseInt(companyId),
                entries: oldRecords.map((old: any) => ({
                    employeeId: old.pr_employee_id,
                    date: old.pr_attendance_date instanceof Date
                        ? `${old.pr_attendance_date.getFullYear()}-${String(old.pr_attendance_date.getMonth() + 1).padStart(2, '0')}-${String(old.pr_attendance_date.getDate()).padStart(2, '0')}`
                        : String(old.pr_attendance_date).split('T')[0].split(' ')[0],
                })),
            });
            for (const old of oldRecords) {
                await logActivity(
                    old.pr_company_id,
                    'Manual Attendance',
                    'pr_attendance',
                    old.pr_attendance_id,
                    'DELETE',
                    old,
                    null,
                    body.deleted_by || 'SYSTEM',
                    old.pr_employee_id
                );
            }

            for (const oldS of oldSessions) {
                const parentRecord = oldRecords.find(r => r.pr_attendance_id === oldS.pr_attendance_id);
                if (parentRecord) {
                    await logActivity(
                        parentRecord.pr_company_id,
                        'Attendance Sessions',
                        'pr_attendance_sessions',
                        oldS.pr_session_id,
                        'DELETE',
                        oldS,
                        null,
                        body.deleted_by || 'SYSTEM',
                        parentRecord.pr_employee_id,
                        'pr_attendance_sessions_activity_logs'
                    );
                }
            }
        }

        return NextResponse.json({
            success: true,
            message: `Successfully deleted ${result.affectedRows} attendance record(s)`,
            deletedCount: result.affectedRows
        });
    } catch (err: any) {
        console.error('Error in manual entry DELETE:', err);
        return NextResponse.json({ success: false, message: err.message }, { status: 500 });
    }
}
