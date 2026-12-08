import 'server-only';
import pool, { RowDataPacket, ResultSetHeader, ensurePayrollCols } from './db';
import { logActivity } from './activity-logger';
import { formatHoursToHM } from './shift-attendance';
import { isDateMatchingShortDay } from './shift-days';
import { isHolidayAllCompany, doesHolidayApplyToDepartment } from './holiday-utils';
import { calculateComponentDivision, applyNetPayableRounding, normalizeNetPayableRounding } from './payroll-calculator';
import {
    calculatePayrollOvertime,
    calculateTotalOT,
    resolveEffectiveOvertimeRuleForDate,
    resolveEffectiveFullDayHours,
    OvertimeRuleRecord,
    OT_NOT_ASSIGNED_MESSAGE
} from './centralized-ot-calculator';
import { enrichPayrollAttendanceRecords } from './payroll-attendance-enrichment';
import { resolvePayrollLatePenaltySummary } from './late-penalty-calc';
import {
    PayrollCalculationData,
    PAYROLL_INSERT_COLUMNS,
    buildPayrollInsertRow,
    computeFixedStructurePresentation,
    round2,
    getActiveSalaryStructure,
    getEmployeeCompanyId,
    getEmployeeOvertimeRuleHistory,
    getEmployeeShiftAssignments,
    getOvertimeRules,
    resolveOtRuleFromHistory,
    getDaysInMonth,
    getAttendanceSummaryForRange
} from './db-payroll';

export async function getAttendanceSummaryWeekly(
    employeeId: number,
    startDate: string,
    endDate: string
) {
    try {
        return await getAttendanceSummaryForRange(employeeId, startDate, endDate);
    } catch (error) {
        console.error('Error fetching weekly attendance summary:', error);
        throw error;
    }
}

export async function calculateWeeklyPayroll(
    employeeId: number,
    fromDate: string,
    toDate: string,
    includeOT: boolean = true,
    includeAdvanceGiven: boolean = true,
    includeAdvanceDeduction: boolean = true
): Promise<PayrollCalculationData | null> {
    try {
        const weeklyPeriodKey = `${fromDate} to ${toDate}`;

        // Run all independent queries in parallel (reduces ~18 sequential RTTs to ~2 RTTs)
        const [
            salaryStructure,
            attendance,
            incentiveRes,
            advDedRes,
            advPayRes,
            deductionRes
        ] = await Promise.all([
            getActiveSalaryStructure(employeeId),
            getAttendanceSummaryWeekly(employeeId, fromDate, toDate),
            pool.query<RowDataPacket[]>(
                `SELECT COALESCE(SUM(pr_incentive_amount), 0) as total_incentive
                 FROM pr_incentive
                 WHERE pr_employee_id = ?
                 AND pr_incentive_month = ?
                 AND pr_status = 'APPROVED'`,
                [employeeId, weeklyPeriodKey]
            ).catch((e) => { console.error('Error fetching incentives:', e); return [[] as RowDataPacket[]]; }),
            includeAdvanceDeduction
                ? pool.query<RowDataPacket[]>(
                    `SELECT 
                       COALESCE(SUM(CASE WHEN UPPER(COALESCE(ad.pr_advance_type, '')) LIKE '%MESS%' THEN ad.pr_amount ELSE 0 END), 0) as total_mess_ded,
                       COALESCE(SUM(CASE WHEN UPPER(COALESCE(ad.pr_advance_type, '')) NOT LIKE '%MESS%' THEN ad.pr_amount ELSE 0 END), 0) as total_adv_ded
                     FROM pr_advance_deductions ad
                     INNER JOIN pr_employee_master e ON (CAST(e.pr_employee_id AS CHAR) = CAST(ad.pr_employee_id AS CHAR) OR CAST(e.id AS CHAR) = CAST(ad.pr_employee_id AS CHAR))
                     WHERE (e.id = ? OR e.pr_employee_id = ?)
                     AND (DATE(COALESCE(ad.pr_from_date, ad.pr_created_at)) >= ? AND DATE(COALESCE(ad.pr_from_date, ad.pr_created_at)) <= ?)`,
                    [employeeId, employeeId, fromDate, toDate]
                ).catch((e) => { console.error('Error fetching advance deductions:', e); return [[] as RowDataPacket[]]; })
                : Promise.resolve([[] as RowDataPacket[]]),
            includeAdvanceGiven
                ? pool.query<RowDataPacket[]>(
                    `SELECT COALESCE(SUM(pr_amount), 0) as total_adv_pay
                     FROM pr_advance_payments
                     WHERE pr_employee_id = ?
                     AND DATE(pr_date_given) >= ? AND DATE(pr_date_given) <= ?`,
                    [employeeId, fromDate, toDate]
                ).catch((e) => { console.error('Error fetching weekly advance payments:', e); return [[] as RowDataPacket[]]; })
                : Promise.resolve([[] as RowDataPacket[]]),
            pool.query<RowDataPacket[]>(
                `SELECT COALESCE(SUM(pr_deduction_amount), 0) as total_deduction
                 FROM pr_deduction
                 WHERE pr_employee_id = ?
                 AND pr_deduction_month = ?
                 AND pr_status = 'APPROVED'`,
                [employeeId, weeklyPeriodKey]
            ).catch((e) => { console.error('Error fetching custom deductions:', e); return [[] as RowDataPacket[]]; })
        ]);

        if (!salaryStructure) throw new Error('No active salary structure found for employee');

        const attEmp = (attendance as any).empMaster;
        const companyId = (attEmp && attEmp.pr_is_active === 1 && attEmp.pr_employment_status === 'ACTIVE' && attEmp.pr_company_id)
            ? Number(attEmp.pr_company_id)
            : await getEmployeeCompanyId(employeeId);
        if (!companyId) throw new Error('Employee company not found');

        // Derive month from fromDate for determining the Days in Month for prorating
        const startObj = new Date(fromDate);
        const year = startObj.getFullYear();
        const month = startObj.getMonth() + 1; // 1-indexed

        // Company configuration for salary calculation basis (reused from attendance.empMaster when present)
        let salaryBasis = 'calendar_days';
        let standardWorkingDaysPerMonth = 26;
        let netPayableRounding = normalizeNetPayableRounding(attEmp?.pr_net_payable_rounding);
        if (attEmp && attEmp.pr_salary_calculation_basis !== undefined) {
            salaryBasis = attEmp.pr_salary_calculation_basis || 'calendar_days';
            if (salaryBasis === 'working_days') {
                standardWorkingDaysPerMonth = attEmp.pr_working_days_per_month || 26;
            } else {
                standardWorkingDaysPerMonth = getDaysInMonth(year, month);
            }
        } else {
            try {
                const [companyConfig] = await pool.query<RowDataPacket[]>(
                    'SELECT pr_working_days_per_month, pr_salary_calculation_basis, pr_net_payable_rounding FROM pr_company_master WHERE pr_company_id = ?',
                    [companyId]
                );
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

        const totalWorkingDays = attendance.totalDays; // e.g. 7 days
        if (totalWorkingDays === 0) throw new Error('No attendance records in date range.');

        const hasExplicitDailyRate = salaryStructure.pr_daily_rate !== undefined && salaryStructure.pr_daily_rate !== null && Number(salaryStructure.pr_daily_rate) > 0;
        const hasExplicitWeeklyRate = !hasExplicitDailyRate && salaryStructure.pr_weekly_rate !== undefined && salaryStructure.pr_weekly_rate !== null && Number(salaryStructure.pr_weekly_rate) > 0;
        const usesCalendarProration = !hasExplicitDailyRate && !hasExplicitWeeklyRate && salaryBasis === 'calendar_days';
        const payableWeekOffDays = usesCalendarProration ? ((attendance as any).weekOffDays || 0) : 0;
        const nonPayableWeekOffDays = usesCalendarProration ? 0 : ((attendance as any).weekOffDays || 0);

        let presentDays = Math.round((attendance.presentDays + attendance.paidLeaveDays + payableWeekOffDays) * 100) / 100;
        const unpaidLeaveDays = Math.max(0, attendance.leaveDays - (attendance.paidLeaveDaysFromAllocation || 0));
        let lopDays = Math.max(0, Math.round((totalWorkingDays - presentDays - nonPayableWeekOffDays) * 100) / 100);
        let latePenaltyDays = 0;
        let penaltyDetails: string[] = [];

        // Late Penalty (reuse rule from attendance if loaded for same company)
        try {
            let lateRule = (Number(attEmp?.pr_company_id) === companyId && (attendance as any).lateRule !== undefined)
                ? (attendance as any).lateRule
                : null;
            if ((attendance as any).lateRule === undefined || Number(attEmp?.pr_company_id) !== companyId) {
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

        // OPTION A PRORATION: (Monthly / DaysInMonth) * DaysInWeek
        const ctcMonthly = parseFloat(salaryStructure.pr_ctc_monthly || 0);

        // Effective Monthly Gross
        const effectiveMonthlyGross = ctcMonthly;

        const conveyancePercent = typeof (salaryStructure as any).pr_conveyance_percent === 'string'
            ? parseFloat((salaryStructure as any).pr_conveyance_percent)
            : ((salaryStructure as any).pr_conveyance_percent ?? parseFloat(salaryStructure.pr_da_percent || '0') ?? 5);
        const medicalPercent = typeof (salaryStructure as any).pr_medical_percent === 'string'
            ? parseFloat((salaryStructure as any).pr_medical_percent)
            : ((salaryStructure as any).pr_medical_percent ?? parseFloat(salaryStructure.pr_lta_percent || '0') ?? 5);

        // Determine per-day gross rate: check explicit daily/weekly rate in structure first
        let dailyGrossRateVal = 0;
        if (salaryStructure.pr_daily_rate !== undefined && salaryStructure.pr_daily_rate !== null && Number(salaryStructure.pr_daily_rate) > 0) {
            dailyGrossRateVal = Math.round(Number(salaryStructure.pr_daily_rate) * 100) / 100;
        } else if (salaryStructure.pr_weekly_rate !== undefined && salaryStructure.pr_weekly_rate !== null && Number(salaryStructure.pr_weekly_rate) > 0) {
            const daysInWeek = Number(salaryStructure.pr_working_days_per_week);
            dailyGrossRateVal = Math.round((Number(salaryStructure.pr_weekly_rate) / daysInWeek) * 100) / 100;
        } else {
            dailyGrossRateVal = Math.round((effectiveMonthlyGross / standardWorkingDaysPerMonth) * 100) / 100;
        }

        // Calculate component per-day rates based on the rounded overall daily rate
        let perDayBasic = Math.round((dailyGrossRateVal * (parseFloat(salaryStructure.pr_basic_percent || '0') / 100)) * 100) / 100;
        let perDayHra = Math.round((dailyGrossRateVal * (parseFloat(salaryStructure.pr_hra_percent || '0') / 100)) * 100) / 100;
        let perDayConveyance = Math.round((dailyGrossRateVal * (conveyancePercent / 100)) * 100) / 100;
        let perDayMedical = Math.round((dailyGrossRateVal * (medicalPercent / 100)) * 100) / 100;
        let perDayDa = perDayConveyance;
        let perDayLta = perDayMedical;
        let perDaySpecialAllowance = Math.round((dailyGrossRateVal * (parseFloat(salaryStructure.pr_special_allowance_percent || '0') / 100)) * 100) / 100;
        let perDayBonus = 0;

        // Adjust rounding discrepancy in the component per-day rates to match dailyGrossRateVal exactly
        const dailySum = perDayBasic + perDayHra + perDayConveyance + perDayMedical + perDaySpecialAllowance;
        const roundingDiff = Math.round((dailyGrossRateVal - dailySum) * 100) / 100;
        if (roundingDiff !== 0) {
            perDayBasic = Math.round((perDayBasic + roundingDiff) * 100) / 100;
        }

        // Earned components (based on presentDays, which is <= totalWorkingDays e.g., 7)
        let basicSalary = perDayBasic * presentDays;
        let hra = perDayHra * presentDays;
        let conveyance = perDayConveyance * presentDays;
        let medical = perDayMedical * presentDays;
        let da = 0;
        let lta = medical;
        let specialAllowance = perDaySpecialAllowance * presentDays;
        let bonus = 0;

        // If components division is disabled for this employee, 100% of earned gross goes to Basic Salary
        if ((salaryStructure as any).pr_has_components_division === 0) {
            perDayBasic = dailyGrossRateVal;
            basicSalary = Math.round(perDayBasic * presentDays * 100) / 100;
            hra = 0;
            conveyance = 0;
            medical = 0;
            da = 0;
            lta = 0;
            specialAllowance = 0;
            bonus = 0;
        }

        // Overtime Calculation (Date-Aware Unified Engine)
        let otAmount = 0;
        let otRatePerHour = 0;
        let otCalculationMethod = 'default';
        let eligibleOTHours = 0;
        let otTotalHours = attendance.totalOvertimeHours;
        let otMessage = '';
        let appliedRates: number[] = [];
        let hasSplitRates = false;

        const ruleHistory = (attendance as any).otRulesHistory
            ? {
                rules: (attendance as any).otRulesHistory as OvertimeRuleRecord[],
                empMaster: (attendance as any).empMaster,
                historicalFallbackRate: Number((attendance as any).historicalFallbackRate || 0)
            }
            : await getEmployeeOvertimeRuleHistory(companyId, employeeId);
        const otRules = resolveOtRuleFromHistory(ruleHistory, toDate);
        const shiftAssignments = (attendance as any).shiftAssignments
            ?? await getEmployeeShiftAssignments(
                ruleHistory.empMaster?.id || employeeId,
                fromDate,
                toDate,
                ruleHistory.empMaster?.pr_employee_id || employeeId
            );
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
                 AND a.pr_attendance_date >= ? AND a.pr_attendance_date <= ?`,
                [employeeId, employeeId, fromDate, toDate]
            );
            await enrichPayrollAttendanceRecords({
                rows: fallbackRows,
                defaultCompanyId: companyId,
                getEmpContext: () => ({
                    empKeys: [ruleHistory.empMaster?.id ?? employeeId, ruleHistory.empMaster?.pr_employee_id],
                    companyId,
                    empMaster: ruleHistory.empMaster,
                    shiftAssignments
                })
            });
            otDays = fallbackRows;
        }

        const customRate = (otRules && otRules.pr_ot_rate_per_hour !== null && parseFloat(otRules.pr_ot_rate_per_hour) > 0)
            ? parseFloat(otRules.pr_ot_rate_per_hour)
            : (ruleHistory.historicalFallbackRate || Number(salaryStructure?.pr_ot_rate_per_hour) || 0);
        const weeklyEmpMaster = (attendance as any).empMaster || ruleHistory.empMaster;
        const fullDayHoursVal = resolveEffectiveFullDayHours({
            empMaster: weeklyEmpMaster,
            companyFullDayHours: weeklyEmpMaster?.company_full_day_hours
        });

        const otCalcRes = calculatePayrollOvertime({
            isOtAssigned: includeOT ? undefined : false,
            pr_ot_applicable: (attendance as any).pr_ot_applicable,
            otRatePerHour: customRate,
            dailyOtEntries: otDays,
            rules: otRules,
            rulesHistory: ruleHistory.rules,
            empMaster: ruleHistory.empMaster,
            historicalFallbackRate: customRate || ruleHistory.historicalFallbackRate,
            shiftAssignments,
            fullDayHours: fullDayHoursVal,
            periodEndDate: toDate
        });

        const isEmpOtGiven = otCalcRes.isAssigned;
        if (includeOT && isEmpOtGiven) {
            eligibleOTHours = otCalcRes.hours;
            otRatePerHour = otCalcRes.ratePerHour;
            otAmount = otCalcRes.amount;
            otMessage = otCalcRes.otMessage;
            otCalculationMethod = otCalcRes.otCalculationMethod;
            appliedRates = otCalcRes.appliedRates || [];
            hasSplitRates = otCalcRes.hasSplitRates || false;
        } else {
            otAmount = 0;
            eligibleOTHours = 0;
            otRatePerHour = 0;
            otMessage = includeOT ? OT_NOT_ASSIGNED_MESSAGE : 'Overtime excluded from calculation.';
            otCalculationMethod = includeOT ? 'not_assigned' : 'excluded';
        }

        let systemOtHours = 0;
        let systemOtAmount = 0;

        if (includeOT) {
            systemOtHours = eligibleOTHours > 0 ? Math.round(eligibleOTHours * 100) / 100 : 0;
            systemOtAmount = Math.round(otAmount * 100) / 100;

            // Check saved override ONLY when no daily attendance rows exist
            if (isEmpOtGiven && eligibleOTHours === 0 && otDays.length === 0) {
                const weeklyPayrollMonth = `${fromDate} to ${toDate}`;
                try {
                    const [savedOtRows] = await pool.query<RowDataPacket[]>(
                        `SELECT pr_ot_amount, pr_ot_hours, pr_system_ot_hours, pr_system_ot_amount 
                         FROM pr_payroll 
                         WHERE pr_employee_id = ? AND pr_payroll_month = ?`,
                        [employeeId, weeklyPayrollMonth]
                    );
                    if (savedOtRows.length > 0) {
                        const saved = savedOtRows[0];
                        const savedOtAmt = parseFloat(saved.pr_ot_amount);
                        const savedOtHrs = parseFloat(saved.pr_ot_hours);
                        if (!isNaN(savedOtAmt) && savedOtAmt > 0) {
                            otAmount = savedOtAmt;
                        }
                        if (!isNaN(savedOtHrs) && savedOtHrs > 0) {
                            eligibleOTHours = savedOtHrs;
                        }
                    }
                } catch (e) {
                    // Column may not exist yet if table is old
                }
            }
        } else {
            // Strictly enforce 0 for all OT amounts and hours when OT is disabled
            otAmount = 0;
            eligibleOTHours = 0;
            otRatePerHour = 0;
            otTotalHours = 0;
            systemOtHours = 0;
            systemOtAmount = 0;
        }

        // Deductions (Aligned with Monthly calculation)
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

        // Incentives already fetched in initial parallel batch
        const incentiveAmount = parseFloat((incentiveRes as any)?.[0]?.[0]?.total_incentive || '0');

        const monthlyBasicSalary = (effectiveMonthlyGross * (parseFloat(salaryStructure.pr_basic_percent || '0') / 100));
        const monthlyHra = (monthlyBasicSalary * (parseFloat(salaryStructure.pr_hra_percent || '0') / 100));
        const monthlyConveyance = Math.min(1600, (monthlyBasicSalary * (conveyancePercent / 100)));
        const monthlyMedical = (monthlyBasicSalary * (medicalPercent / 100));
        const monthlyDa = 0;
        const monthlyLta = monthlyMedical;
        const monthlySpecialAllowance = Math.max(0, effectiveMonthlyGross - (monthlyBasicSalary + monthlyHra + monthlyConveyance + monthlyMedical));
        const monthlyBonus = (effectiveMonthlyGross * (parseFloat(salaryStructure.pr_bonus_percent || '0') / 100));
        const monthlyGrossBeforeOT = monthlyBasicSalary + monthlyHra + monthlyConveyance + monthlyMedical + monthlySpecialAllowance + monthlyBonus;

        let pfEmployee = 0;
        let pfEmployer = 0;

        if (pfIncludeAttendance) {
            // Calculate effective PF percentage from full monthly amounts to handle custom configurations
            const fullPfWageBase = Math.min(monthlyBasicSalary, 15000);
            const effectivePfPercent = fullPfWageBase > 0 ? (pfAmount / fullPfWageBase) * 100 : 12;

            // Calculate pro-rated PF wage base (Basic) capped at the pro-rated statutory ₹15,000 limit
            const proRatedCap = (15000 / standardWorkingDaysPerMonth) * presentDays;
            const proRatedPfWageBase = Math.min(basicSalary, proRatedCap);

            pfEmployee = Math.round((proRatedPfWageBase * effectivePfPercent) / 100);
            pfEmployer = Math.round((proRatedPfWageBase * effectivePfPercent) / 100);
        } else {
            // Flat EPF amount prorated by total working days of the week, ignoring attendance
            pfEmployee = Math.round((monthlyPfEmployee / standardWorkingDaysPerMonth) * totalWorkingDays);
            pfEmployer = Math.round((monthlyPfEmployer / standardWorkingDaysPerMonth) * totalWorkingDays);
        }

        // Gross Salary Before OT for ESI
        const grossSalaryBeforeOT = basicSalary + hra + conveyance + medical + specialAllowance + bonus;

        const esiIncludeAttendance = isTotalSalaryBasis
            ? false
            : (salaryStructure.pr_esi_include_attendance !== undefined && salaryStructure.pr_esi_include_attendance !== null
                ? Number(salaryStructure.pr_esi_include_attendance) === 1
                : true);

        let esiEmployee = 0;
        let esiEmployer = 0;
        if (esiPercent > 0) {
            // If ESI Include Attendance is checked, calculate ESI on actual pro-rated gross
            // If unchecked, calculate on the weekly full gross (prorated by total working days)
            const weeklyFullGross = (monthlyGrossBeforeOT / standardWorkingDaysPerMonth) * totalWorkingDays;
            const esiBase = esiIncludeAttendance
                ? (grossSalaryBeforeOT + otAmount + incentiveAmount)
                : (weeklyFullGross + otAmount + incentiveAmount);

            // Employee ESI (0.75%) is only deducted if their fixed monthly gross rate is <= 21000
            if (monthlyGrossBeforeOT <= 21000) {
                esiEmployee = Math.round(esiBase * (esiPercent / 100));
            } else {
                esiEmployee = 0;
            }

            // Employer ESI (3.25%) is always paid if ESI is enabled
            esiEmployer = Math.round(esiBase * 3.25 / 100);
        }

        // If components division is disabled for this employee, no statutory deductions are applied (100% Flat Wage)
        if ((salaryStructure as any).pr_has_components_division === 0) {
            pfEmployee = 0;
            pfEmployer = 0;
            esiEmployee = 0;
            esiEmployer = 0;
        }

        // Professional Tax prorated by total working days for the week
        const monthlyProfessionalTax = (salaryStructure as any).pr_has_components_division === 0
            ? 0
            : (typeof salaryStructure.pr_professional_tax === 'string'
                ? parseFloat(salaryStructure.pr_professional_tax)
                : (salaryStructure.pr_professional_tax || 0));
        const professionalTax = (monthlyProfessionalTax / standardWorkingDaysPerMonth) * totalWorkingDays;

        // Income Tax calculation
        const standardDeductionAnnual = salaryStructure.pr_tax_regime === 'NEW' ? 75000 : 50000;
        const grossSalaryAnnual = monthlyGrossBeforeOT * 12;
        const pfEmployeeAnnual = monthlyPfEmployee * 12;
        const monthlyEsiEmployee = monthlyGrossBeforeOT < 21000 && esiPercent > 0 ? (monthlyGrossBeforeOT * (esiPercent / 100)) : 0;
        const esiEmployeeAnnual = monthlyEsiEmployee * 12;
        const professionalTaxAnnual = monthlyProfessionalTax * 12;

        const taxableIncomeForTaxAnnual = salaryStructure.pr_tax_regime === 'NEW'
            ? grossSalaryAnnual - standardDeductionAnnual
            : grossSalaryAnnual - standardDeductionAnnual - pfEmployeeAnnual - esiEmployeeAnnual - professionalTaxAnnual;

        let incomeTax = 0;
        if ((salaryStructure as any).pr_has_components_division !== 0) {
            let incomeTaxAnnual = 0;
            if (taxableIncomeForTaxAnnual > 0) {
                if (salaryStructure.pr_tax_regime === 'NEW') {
                    if (taxableIncomeForTaxAnnual <= 300000) incomeTaxAnnual = 0;
                    else if (taxableIncomeForTaxAnnual <= 700000) incomeTaxAnnual = (taxableIncomeForTaxAnnual - 300000) * 0.05;
                    else if (taxableIncomeForTaxAnnual <= 1000000) incomeTaxAnnual = 400000 * 0.05 + (taxableIncomeForTaxAnnual - 700000) * 0.10;
                    else if (taxableIncomeForTaxAnnual <= 1200000) incomeTaxAnnual = 400000 * 0.05 + 300000 * 0.10 + (taxableIncomeForTaxAnnual - 1000000) * 0.15;
                    else if (taxableIncomeForTaxAnnual <= 1500000) incomeTaxAnnual = 400000 * 0.05 + 300000 * 0.10 + 200000 * 0.15 + (taxableIncomeForTaxAnnual - 1200000) * 0.20;
                    else incomeTaxAnnual = 400000 * 0.05 + 300000 * 0.10 + 200000 * 0.15 + 300000 * 0.20 + (taxableIncomeForTaxAnnual - 1500000) * 0.30;
                } else {
                    if (taxableIncomeForTaxAnnual <= 250000) incomeTaxAnnual = 0;
                    else if (taxableIncomeForTaxAnnual <= 500000) incomeTaxAnnual = (taxableIncomeForTaxAnnual - 250000) * 0.05;
                    else if (taxableIncomeForTaxAnnual <= 1000000) incomeTaxAnnual = 250000 * 0.05 + (taxableIncomeForTaxAnnual - 500000) * 0.20;
                    else incomeTaxAnnual = 250000 * 0.05 + 500000 * 0.20 + (taxableIncomeForTaxAnnual - 1000000) * 0.30;
                }
            }
            const incomeTaxMonthly = incomeTaxAnnual / 12;
            incomeTax = (incomeTaxMonthly / standardWorkingDaysPerMonth) * presentDays;
        }

        // Incentives already fetched above


        // Advance Deductions, Mess Deductions, Advance Given & Custom Deductions (fetched in initial parallel batch)
        const advDedRows = (advDedRes as any)?.[0] || [];
        const messDeductionAmount = includeAdvanceDeduction ? parseFloat(advDedRows[0]?.total_mess_ded || '0') : 0;
        const advanceDeductionAmount = includeAdvanceDeduction ? parseFloat(advDedRows[0]?.total_adv_ded || '0') : 0;
        const advancePaymentAmount = includeAdvanceGiven ? parseFloat((advPayRes as any)?.[0]?.[0]?.total_adv_pay || '0') : 0;
        const customDeductionAmount = parseFloat((deductionRes as any)?.[0]?.[0]?.total_deduction || '0');

        const roundedBasic = Math.round(basicSalary * 100) / 100;
        const roundedHra = Math.round(hra * 100) / 100;
        const roundedDa = 0;
        const roundedLta = Math.round(medical * 100) / 100;
        const roundedSpecialAllowance = Math.round(specialAllowance * 100) / 100;
        const roundedBonus = 0;
        const roundedOtAmount = Math.round(otAmount * 100) / 100;
        const roundedIncentiveAmount = Math.round(incentiveAmount * 100) / 100;
        const roundedAdvancePaymentAmount = Math.round(advancePaymentAmount * 100) / 100;

        const totalDeductionVal = pfEmployee + esiEmployee + professionalTax + incomeTax + advanceDeductionAmount + messDeductionAmount + customDeductionAmount;
        const roundedConveyance = Math.round(conveyance * 100) / 100;
        const roundedMedical = Math.round(medical * 100) / 100;
        const grossSalaryVal = roundedBasic + roundedHra + roundedConveyance + roundedMedical + roundedSpecialAllowance + roundedOtAmount + roundedIncentiveAmount + roundedAdvancePaymentAmount;
        const netSalaryVal = grossSalaryVal - totalDeductionVal;

        const hasComponentsDivision = (salaryStructure as any).pr_has_components_division !== 0;
        const fullPeriodDays = round2(presentDays + lopDays);
        const earnedBaseTotal = round2(roundedBasic + roundedHra + roundedConveyance + roundedMedical + roundedSpecialAllowance);
        const fixedBaseTotal = lopDays > 0 ? round2(dailyGrossRateVal * fullPeriodDays) : earnedBaseTotal;
        const presentation = computeFixedStructurePresentation({
            hasComponentsDivision,
            fixedComponents: lopDays > 0
                ? {
                    basic: hasComponentsDivision ? perDayBasic * fullPeriodDays : fixedBaseTotal,
                    hra: hasComponentsDivision ? perDayHra * fullPeriodDays : 0,
                    conveyance: hasComponentsDivision ? perDayConveyance * fullPeriodDays : 0,
                    medical: hasComponentsDivision ? perDayMedical * fullPeriodDays : 0,
                    specialAllowance: hasComponentsDivision ? perDaySpecialAllowance * fullPeriodDays : 0,
                }
                : {
                    basic: roundedBasic,
                    hra: roundedHra,
                    conveyance: roundedConveyance,
                    medical: roundedMedical,
                    specialAllowance: roundedSpecialAllowance,
                },
            fixedBaseTotal,
            earnedBaseTotal,
            presentDays,
            lopDays,
            incentiveAmount: roundedIncentiveAmount,
            advancePaymentAmount: roundedAdvancePaymentAmount,
            totalDeductions: Math.round(totalDeductionVal * 100) / 100,
        });

        return {
            companyId,
            employeeId,
            payrollMonth: `${fromDate} to ${toDate}`, // Weekly identifier
            fromDate,
            toDate,
            deductionBasis: (salaryStructure as any).pr_deduction_basis || 'TOTAL_SALARY',
            salaryStructureId: salaryStructure.pr_salary_structure_id,
            totalWorkingDays,
            presentDays: Math.round(presentDays * 100) / 100,
            actualPresentDays: attendance.presentDays,
            lopDays,
            totalWorkHours: attendance.totalWorkHours || 0,
            fullPresentDays: (attendance as any).fullPresentDays,
            halfDays: attendance.halfDays,
            weekOffDays: (attendance as any).weekOffDays || 0,
            paidLeaveDays: attendance.paidLeaveDays,
            basicSalary: roundedBasic,
            hra: roundedHra,
            conveyance: Math.round(conveyance * 100) / 100,
            medical: Math.round(medical * 100) / 100,
            da: roundedDa,
            lta: roundedLta,
            specialAllowance: roundedSpecialAllowance,
            bonus: roundedBonus,
            isOtAssigned: isEmpOtGiven,
            otAmount: roundedOtAmount,
            incentiveAmount: roundedIncentiveAmount,
            advancePaymentAmount: roundedAdvancePaymentAmount,
            otRatePerHour: Math.round(otRatePerHour * 100) / 100,
            appliedRates,
            hasSplitRates,
            otHours: Math.round(eligibleOTHours * 100) / 100,
            otEligibleHours: Math.round(eligibleOTHours * 100) / 100,
            otTotalHours: Math.round(otTotalHours * 100) / 100,
            otSystemHours: systemOtHours,
            otSystemAmount: systemOtAmount,
            otCalculationMethod,
            otMessage,
            pfEmployee: Math.round(pfEmployee * 100) / 100,
            esiEmployee: Math.round(esiEmployee * 100) / 100,
            professionalTax: Math.round(professionalTax * 100) / 100,
            incomeTax: Math.round(incomeTax * 100) / 100,
            pfEmployer: Math.round(pfEmployer * 100) / 100,
            esiEmployer: Math.round(esiEmployer * 100) / 100,
            advanceDeductionAmount: Math.round(advanceDeductionAmount * 100) / 100,
            messDeductionAmount: Math.round(messDeductionAmount * 100) / 100,
            customDeductionAmount: Math.round(customDeductionAmount * 100) / 100,
            totalDeductions: Math.round(totalDeductionVal * 100) / 100,
            grossSalary: Math.round(grossSalaryVal * 100) / 100,
            netSalary: applyNetPayableRounding(Math.round(netSalaryVal * 100) / 100, netPayableRounding),
            netPayableRounding,
            ctcMonthly: salaryStructure.pr_ctc_monthly,
            autoCLDays: 0,
            absentDaysBreakdown: attendance.absentDays,
            unpaidLeaveDaysBreakdown: unpaidLeaveDays,
            latePenaltyDaysBreakdown: latePenaltyDays,
            absentDates: attendance.absentDates,
            unpaidLeaveDates: attendance.unpaidLeaveDates,
            penaltyDetails,
            dailyGrossRate: Math.round(dailyGrossRateVal * 100) / 100,
            ...presentation,
            hasComponentsDivision: (salaryStructure as any).pr_has_components_division !== 0
        };
    } catch (error) {
        console.error('Error calculating weekly payroll:', error);
        throw error;
    }
}

export async function weeklyPayrollExists(employeeId: number, fromDate: string, toDate: string): Promise<boolean> {
    const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT pr_payroll_id FROM pr_payroll 
         WHERE pr_employee_id = ? AND pr_payroll_month = ?
         LIMIT 1`,
        [employeeId, `${fromDate} to ${toDate}`]
    );
    return rows.length > 0;
}

export async function saveWeeklyPayroll(
    data: PayrollCalculationData,
    fromDate: string,
    toDate: string,
    createdBy: string = 'SYSTEM'
): Promise<number> {
    const connection = await pool.getConnection();
    try {
        await ensurePayrollCols(connection);

        await connection.beginTransaction();

        const exists = await weeklyPayrollExists(data.employeeId, fromDate, toDate);
        let oldWeeklyPayroll: any = null;
        if (exists) {
            const [oldWeeklyRows] = await connection.query<RowDataPacket[]>(
                "SELECT * FROM pr_payroll WHERE pr_employee_id = ? AND pr_payroll_month = ? LIMIT 1",
                [data.employeeId, `${fromDate} to ${toDate}`]
            );
            oldWeeklyPayroll = oldWeeklyRows.length > 0 ? oldWeeklyRows[0] : null;
            await connection.query(
                "DELETE FROM pr_payroll WHERE pr_employee_id = ? AND pr_payroll_month = ?",
                [data.employeeId, `${fromDate} to ${toDate}`]
            );
        }

        const companyId = data.companyId ?? await getEmployeeCompanyId(data.employeeId);
        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
        const insertColsSql = PAYROLL_INSERT_COLUMNS.join(', ');
        const insertPlaceholders = PAYROLL_INSERT_COLUMNS.map(() => '?').join(', ');

        const [result] = await connection.query<ResultSetHeader>(
            `INSERT INTO pr_payroll (${insertColsSql}) VALUES (${insertPlaceholders})`,
            buildPayrollInsertRow(data, {
                payrollType: 'WEEKLY',
                createdBy,
                now,
                companyId,
                fromDate,
                toDate,
                payrollMonth: `${fromDate} to ${toDate}`
            })
        );

        const [newWeeklyRows] = await connection.query<RowDataPacket[]>(
            "SELECT * FROM pr_payroll WHERE pr_payroll_id = ? LIMIT 1",
            [result.insertId]
        );

        await connection.commit();

        if (companyId) {
            await logActivity(
                companyId,
                'Weekly Payroll',
                'pr_payroll',
                result.insertId,
                oldWeeklyPayroll ? 'UPDATE' : 'INSERT',
                oldWeeklyPayroll,
                newWeeklyRows[0] || data,
                createdBy,
                data.employeeId,
                'pr_payroll_activity_logs'
            );
        }

        return result.insertId;
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

/**
 * Get paid leave details for an employee for a specific date range
 * Returns array of paid leave records with date, leave type, and source
 */
export async function getPaidLeaveDetailsWeekly(
    employeeId: number,
    startDate: string,
    endDate: string
): Promise<Array<{
    date: string;
    leaveTypeName: string;
    leaveTypeCode: string;
    source: 'LEAVE_REQUEST' | 'LEAVE_ALLOCATION';
    category?: string;
    isPaid: boolean;
}>> {
    try {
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
                `SELECT LR.pr_from_date, LR.pr_to_date, LTM.pr_leave_name, LTM.pr_leave_code, LTM.pr_is_paid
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

        const start = new Date(startDate);
        const end = new Date(endDate);

        // Loop through all days to identify which ones are paid non-working days
        for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
            const dateStr = normalize(d);
            const status = attMap.get(dateStr) || 'MISSING';

            if (['PRESENT', 'OD', 'ON_DUTY', 'WEEK_OFF', 'WEEK-OFF', 'WEEKOFF', 'WO'].includes(String(status).toUpperCase())) continue;

            // Check request first
            const req = normRequests.find(r => dateStr >= r.f && dateStr <= r.t);
            if (req) {
                paidLeaves.push({
                    date: dateStr,
                    leaveTypeName: req.pr_leave_name || 'Leave',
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
 * Get all leave applications (requests) for an employee for a specific date range
 */
export async function getLeaveApplicationsWeekly(
    employeeId: number,
    startDate: string,
    endDate: string
): Promise<Array<{
    from_date: string;
    to_date: string;
    total_days: number;
    status: string;
    reason: string;
    leave_type_name: string;
}>> {
    try {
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
