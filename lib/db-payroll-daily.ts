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

export async function getAttendanceSummaryDaily(
    employeeId: number,
    startDate: string,
    endDate: string
) {
    try {
        const summary = await getAttendanceSummaryForRange(employeeId, startDate, endDate);
        return {
            ...summary,
            lopDays: summary.absentDays,
            dailyDetails: summary.dailyDetails || []
        };
    } catch (error) {
        console.error('Error fetching daily attendance summary:', error);
        throw error;
    }
}

export async function calculateDailyPayroll(
    employeeId: number,
    fromDate: string,
    toDate: string,
    includeOT: boolean = true,
    includeAdvanceGiven: boolean = true,
    includeAdvanceDeduction: boolean = true,
    customDailyRate?: number
): Promise<PayrollCalculationData | null> {
    try {
        const rangeStartTs = fromDate + ' 00:00:00';
        const rangeEndTs = toDate + ' 23:59:59';

        // Run independent queries in parallel to avoid sequential WAN RTTs
        const [
            salaryStructure,
            attendance,
            incRes,
            dedRes,
            advDedRes,
            advPayRes
        ] = await Promise.all([
            getActiveSalaryStructure(employeeId),
            getAttendanceSummaryDaily(employeeId, fromDate, toDate),
            pool.query<RowDataPacket[]>(
                `SELECT COALESCE(SUM(pr_incentive_amount), 0) as total_incentive
                 FROM pr_incentive
                 WHERE pr_employee_id = ? AND pr_status = 'APPROVED'
                 AND ((pr_incentive_month >= ? AND pr_incentive_month <= ?) OR pr_created_at BETWEEN ? AND ?)`,
                [employeeId, fromDate, toDate, rangeStartTs, rangeEndTs]
            ).catch((e) => { console.error('Error fetching daily incentives:', e); return [[] as RowDataPacket[]]; }),
            pool.query<RowDataPacket[]>(
                `SELECT COALESCE(SUM(pr_deduction_amount), 0) as total_deduction
                 FROM pr_deduction
                 WHERE pr_employee_id = ? AND pr_status = 'APPROVED'
                 AND ((pr_deduction_month >= ? AND pr_deduction_month <= ?) OR pr_created_at BETWEEN ? AND ?)`,
                [employeeId, fromDate, toDate, rangeStartTs, rangeEndTs]
            ).catch((e) => { console.error('Error fetching daily deductions:', e); return [[] as RowDataPacket[]]; }),
            includeAdvanceDeduction
                ? pool.query<RowDataPacket[]>(
                    `SELECT 
                       COALESCE(SUM(CASE WHEN UPPER(COALESCE(ad.pr_advance_type, '')) LIKE '%MESS%' THEN ad.pr_amount ELSE 0 END), 0) as total_mess_ded,
                       COALESCE(SUM(CASE WHEN UPPER(COALESCE(ad.pr_advance_type, '')) NOT LIKE '%MESS%' THEN ad.pr_amount ELSE 0 END), 0) as total_adv_ded
                     FROM pr_advance_deductions ad
                     WHERE ad.pr_employee_id = ?
                      AND DATE(COALESCE(ad.pr_from_date, ad.pr_created_at)) BETWEEN ? AND ?`,
                    [employeeId, fromDate, toDate]
                ).catch((e) => { console.error('Error fetching daily advance deductions:', e); return [[] as RowDataPacket[]]; })
                : Promise.resolve([[] as RowDataPacket[]]),
            includeAdvanceGiven
                ? pool.query<RowDataPacket[]>(
                    `SELECT COALESCE(SUM(pr_amount), 0) as total_adv_pay
                     FROM pr_advance_payments
                     WHERE pr_employee_id = ? AND DATE(pr_date_given) BETWEEN ? AND ?`,
                    [employeeId, fromDate, toDate]
                ).catch((e) => { console.error('Error fetching daily advance payments:', e); return [[] as RowDataPacket[]]; })
                : Promise.resolve([[] as RowDataPacket[]])
        ]);

        if (!salaryStructure) {
            throw new Error(`No active salary structure found for employee ID ${employeeId}. Please configure a Salary Structure under Employee Master first.`);
        }

        const attEmp = (attendance as any).empMaster;
        const companyId = (attEmp && attEmp.pr_is_active === 1 && attEmp.pr_employment_status === 'ACTIVE' && attEmp.pr_company_id)
            ? Number(attEmp.pr_company_id)
            : await getEmployeeCompanyId(employeeId);
        if (!companyId) throw new Error('Employee company not found');

        const totalWorkingDays = attendance.totalDays;
        if (totalWorkingDays === 0) throw new Error('No attendance records in date range.');

        const startObj = new Date(fromDate);
        const year = startObj.getFullYear();
        const month = startObj.getMonth() + 1;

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
                standardWorkingDaysPerMonth = getDaysInMonth(year, month);
            }
        }

        // Determine Daily Rate strictly from employee's assigned Salary Structure
        let dailyGrossRateVal = 0;
        let usesCalendarProration = false;
        if (customDailyRate !== undefined && customDailyRate !== null && !isNaN(customDailyRate) && customDailyRate > 0) {
            dailyGrossRateVal = Math.round(customDailyRate * 100) / 100;
        } else if (salaryStructure.pr_daily_rate !== undefined && salaryStructure.pr_daily_rate !== null && !isNaN(Number(salaryStructure.pr_daily_rate)) && Number(salaryStructure.pr_daily_rate) > 0) {
            dailyGrossRateVal = Math.round(Number(salaryStructure.pr_daily_rate) * 100) / 100;
        } else {
            const ctcMonthly = parseFloat(String(salaryStructure.pr_ctc_monthly || salaryStructure.pr_total_ctc || 0)) || 0;
            dailyGrossRateVal = standardWorkingDaysPerMonth > 0
                ? Math.round((ctcMonthly / standardWorkingDaysPerMonth) * 100) / 100
                : 0;
            usesCalendarProration = salaryBasis === 'calendar_days';
        }

        const payableWeekOffDays = usesCalendarProration ? ((attendance as any).weekOffDays || 0) : 0;
        const nonPayableWeekOffDays = usesCalendarProration ? 0 : ((attendance as any).weekOffDays || 0);
        const presentDays = Math.round((attendance.presentDays + attendance.paidLeaveDays + payableWeekOffDays) * 100) / 100;
        const lopDays = Math.max(0, Math.round((totalWorkingDays - presentDays - nonPayableWeekOffDays) * 100) / 100);

        // Component breakdown based on daily rate
        const basicPercent = salaryStructure?.pr_basic_percent ? parseFloat(String(salaryStructure.pr_basic_percent)) : 50;
        const hraPercent = salaryStructure?.pr_hra_percent ? parseFloat(String(salaryStructure.pr_hra_percent)) : 20;
        const conveyancePercent = (salaryStructure as any)?.pr_conveyance_percent ? parseFloat(String((salaryStructure as any).pr_conveyance_percent)) : 5;
        const medicalPercent = (salaryStructure as any)?.pr_medical_percent ? parseFloat(String((salaryStructure as any).pr_medical_percent)) : 5;
        const specialAllowancePercent = salaryStructure?.pr_special_allowance_percent ? parseFloat(String(salaryStructure.pr_special_allowance_percent)) : 20;

        let perDayBasic = Math.round((dailyGrossRateVal * (basicPercent / 100)) * 100) / 100;
        let perDayHra = Math.round((dailyGrossRateVal * (hraPercent / 100)) * 100) / 100;
        let perDayConveyance = Math.round((dailyGrossRateVal * (conveyancePercent / 100)) * 100) / 100;
        let perDayMedical = Math.round((dailyGrossRateVal * (medicalPercent / 100)) * 100) / 100;
        let perDaySpecialAllowance = Math.round((dailyGrossRateVal * (specialAllowancePercent / 100)) * 100) / 100;

        const dailySum = perDayBasic + perDayHra + perDayConveyance + perDayMedical + perDaySpecialAllowance;
        const roundingDiff = Math.round((dailyGrossRateVal - dailySum) * 100) / 100;
        if (roundingDiff !== 0) {
            perDayBasic = Math.round((perDayBasic + roundingDiff) * 100) / 100;
        }

        let basicSalary = Math.round(perDayBasic * presentDays * 100) / 100;
        let hra = Math.round(perDayHra * presentDays * 100) / 100;
        let conveyance = Math.round(perDayConveyance * presentDays * 100) / 100;
        let medical = Math.round(perDayMedical * presentDays * 100) / 100;
        let da = 0;
        let lta = medical;
        let specialAllowance = Math.round(perDaySpecialAllowance * presentDays * 100) / 100;
        let bonus = 0;

        // If components division is disabled for this employee, 100% of earned gross goes to Basic Salary
        if ((salaryStructure as any)?.pr_has_components_division === 0) {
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

        // Overtime Calculation - centralized date-aware evaluation across shift & rule history
        let otAmount = 0;
        let otRatePerHour = 0;
        let eligibleOTHours = 0;
        let otTotalHours = 0;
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
        const dailyOtEntries = (attendance as any).dailyRecords || [];

        let customOtRate = 0;
        if (otRules && otRules.pr_ot_rate_per_hour !== null && parseFloat(otRules.pr_ot_rate_per_hour) > 0) {
            customOtRate = parseFloat(otRules.pr_ot_rate_per_hour);
        } else if (ruleHistory.historicalFallbackRate > 0) {
            customOtRate = ruleHistory.historicalFallbackRate;
        } else if (salaryStructure && salaryStructure.pr_ot_rate_per_hour && parseFloat(salaryStructure.pr_ot_rate_per_hour) > 0) {
            customOtRate = parseFloat(salaryStructure.pr_ot_rate_per_hour);
        }

        const dailyEmpMaster = (attendance as any).empMaster || ruleHistory.empMaster;
        const empFullDayHours = resolveEffectiveFullDayHours({
            empMaster: dailyEmpMaster,
            companyFullDayHours: dailyEmpMaster?.company_full_day_hours
        });
        const otCalc = calculatePayrollOvertime({
            isOtAssigned: includeOT ? undefined : false,
            pr_ot_applicable: attendance.pr_ot_applicable,
            otRatePerHour: customOtRate,
            dailyOtEntries,
            rules: otRules,
            rulesHistory: ruleHistory.rules,
            empMaster: ruleHistory.empMaster,
            historicalFallbackRate: customOtRate || ruleHistory.historicalFallbackRate,
            shiftAssignments,
            fullDayHours: empFullDayHours,
            periodEndDate: toDate
        });

        const isOtEligibleForSalary = otCalc.isAssigned;
        appliedRates = otCalc.appliedRates || [];
        hasSplitRates = otCalc.hasSplitRates || false;
        if (includeOT && isOtEligibleForSalary) {
            otAmount = otCalc.amount;
            otRatePerHour = otCalc.ratePerHour;
            eligibleOTHours = otCalc.hours;
            otTotalHours = otCalc.totalHours || otCalc.hours;
            otMessage = otCalc.hours === 0 ? 'No overtime hours worked' : otCalc.summaryText;
        } else {
            otAmount = 0;
            otRatePerHour = includeOT && isOtEligibleForSalary ? customOtRate : 0;
            eligibleOTHours = 0;
            otTotalHours = 0;
            otMessage = !includeOT
                ? 'Overtime excluded from calculation.'
                : (otCalc.notAssignedMessage || OT_NOT_ASSIGNED_MESSAGE);
        }

        // Incentives, Custom Deductions, Advance Deductions & Advance Payments (fetched in initial parallel batch)
        const incentiveAmount = parseFloat((incRes as any)?.[0]?.[0]?.total_incentive || '0');
        const customDeductionAmount = parseFloat((dedRes as any)?.[0]?.[0]?.total_deduction || '0');
        const advRows = (advDedRes as any)?.[0] || [];
        const messDeductionAmount = includeAdvanceDeduction ? parseFloat(advRows[0]?.total_mess_ded || '0') : 0;
        const advanceDeductionAmount = includeAdvanceDeduction ? parseFloat(advRows[0]?.total_adv_ded || '0') : 0;
        const advancePaymentAmount = includeAdvanceGiven ? parseFloat((advPayRes as any)?.[0]?.[0]?.total_adv_pay || '0') : 0;

        const earnedDailyGross = Math.round(dailyGrossRateVal * presentDays * 100) / 100;
        const grossSalary = Math.round((earnedDailyGross + otAmount + incentiveAmount + (includeAdvanceGiven ? advancePaymentAmount : 0)) * 100) / 100;

        // PF & ESI calculations if configured in salary structure
        let pfEmployee = 0;
        let pfEmployer = 0;
        let esiEmployee = 0;
        let esiEmployer = 0;

        if (salaryStructure && salaryStructure.pr_pf_percent && parseFloat(String(salaryStructure.pr_pf_percent)) > 0) {
            const pfRate = parseFloat(String(salaryStructure.pr_pf_percent)) / 100;
            pfEmployee = Math.round(basicSalary * pfRate * 100) / 100;
            pfEmployer = pfEmployee;
        }

        if (salaryStructure && salaryStructure.pr_esi_percent && parseFloat(String(salaryStructure.pr_esi_percent)) > 0) {
            const esiRate = parseFloat(String(salaryStructure.pr_esi_percent)) / 100;
            esiEmployee = Math.round(grossSalary * esiRate * 100) / 100;
            esiEmployer = Math.round(grossSalary * 0.0325 * 100) / 100;
        }

        // If components division is disabled for this employee, no statutory deductions are applied
        if ((salaryStructure as any)?.pr_has_components_division === 0) {
            pfEmployee = 0;
            pfEmployer = 0;
            esiEmployee = 0;
            esiEmployer = 0;
        }

        const professionalTax = 0;
        const incomeTax = 0;

        const totalDeductions = Math.round((
            pfEmployee +
            esiEmployee +
            professionalTax +
            incomeTax +
            customDeductionAmount +
            advanceDeductionAmount +
            messDeductionAmount
        ) * 100) / 100;

        const rawNetSalary = Math.max(0, Math.round((grossSalary - totalDeductions) * 100) / 100);
        const netSalary = applyNetPayableRounding(rawNetSalary, netPayableRounding);
        const payrollMonth = fromDate === toDate ? fromDate : `${fromDate} to ${toDate}`;

        const hasComponentsDivision = (salaryStructure as any)?.pr_has_components_division !== 0;
        const fullPeriodDays = round2(presentDays + lopDays);
        const fixedBaseTotal = lopDays > 0 ? round2(dailyGrossRateVal * fullPeriodDays) : earnedDailyGross;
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
                    basic: basicSalary,
                    hra,
                    conveyance,
                    medical,
                    specialAllowance,
                },
            fixedBaseTotal,
            earnedBaseTotal: earnedDailyGross,
            presentDays,
            lopDays,
            incentiveAmount: round2(incentiveAmount),
            advancePaymentAmount: includeAdvanceGiven ? round2(advancePaymentAmount) : 0,
            totalDeductions,
        });

        const unpaidLeaveDaysBreakdown = Math.max(0, attendance.leaveDays - (attendance.paidLeaveDaysFromAllocation || 0));

        return {
            companyId,
            employeeId,
            payrollMonth,
            fromDate,
            toDate,
            deductionBasis: (salaryStructure as any)?.pr_deduction_basis || 'TOTAL_SALARY',
            salaryStructureId: salaryStructure?.pr_salary_structure_id || 0,
            totalWorkingDays,
            presentDays,
            actualPresentDays: attendance.presentDays,
            lopDays,
            totalWorkHours: attendance.totalWorkHours || 0,
            absentDaysBreakdown: attendance.absentDays,
            unpaidLeaveDaysBreakdown,
            latePenaltyDaysBreakdown: round2(Number((attendance as any).dailyLatePenaltyDeductions || 0)),
            fullPresentDays: (attendance as any).fullPresentDays,
            halfDays: attendance.halfDays,
            weekOffDays: (attendance as any).weekOffDays || 0,
            paidLeaveDays: attendance.paidLeaveDays,
            basicSalary,
            hra,
            conveyance,
            medical,
            da,
            lta,
            specialAllowance,
            bonus,
            otAmount,
            incentiveAmount,
            otRatePerHour,
            appliedRates,
            hasSplitRates,
            otHours: eligibleOTHours,
            otEligibleHours: eligibleOTHours,
            otTotalHours,
            isOtAssigned: isOtEligibleForSalary,
            otMessage,
            pfEmployee,
            esiEmployee,
            professionalTax,
            incomeTax,
            advanceDeduction: advanceDeductionAmount,
            advanceDeductionAmount,
            advancePaymentAmount,
            messDeductionAmount,
            pfEmployer,
            esiEmployer,
            totalDeductions,
            customDeductionAmount,
            grossSalary,
            netSalary,
            netPayableRounding,
            ctcMonthly: Math.round(dailyGrossRateVal * standardWorkingDaysPerMonth * 100) / 100,
            absentDates: attendance.absentDates,
            unpaidLeaveDates: attendance.unpaidLeaveDates,
            dailyGrossRate: dailyGrossRateVal,
            ...presentation,
            hasComponentsDivision,
            dailyDetails: attendance.dailyDetails
        } as any;
    } catch (error) {
        console.error('Error calculating daily payroll:', error);
        throw error;
    }
}

export async function dailyPayrollExists(employeeId: number, fromDate: string, toDate: string): Promise<boolean> {
    const period = fromDate === toDate ? fromDate : `${fromDate} to ${toDate}`;
    const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT pr_payroll_id FROM pr_payroll 
         WHERE pr_employee_id = ? AND pr_payroll_month = ?
         LIMIT 1`,
        [employeeId, period]
    );
    return rows.length > 0;
}

export async function saveDailyPayroll(
    data: PayrollCalculationData & { dailyGrossRate?: number },
    fromDate: string,
    toDate: string,
    createdBy: string = 'SYSTEM'
): Promise<number> {
    const connection = await pool.getConnection();
    try {
        await ensurePayrollCols(connection);

        await connection.beginTransaction();

        const period = fromDate === toDate ? fromDate : `${fromDate} to ${toDate}`;
        const [oldDailyRows] = await connection.query<RowDataPacket[]>(
            "SELECT * FROM pr_payroll WHERE pr_employee_id = ? AND pr_payroll_month = ? LIMIT 1",
            [data.employeeId, period]
        );
        const oldDailyPayroll = oldDailyRows.length > 0 ? oldDailyRows[0] : null;
        await connection.query(
            "DELETE FROM pr_payroll WHERE pr_employee_id = ? AND pr_payroll_month = ?",
            [data.employeeId, period]
        );

        const companyId = data.companyId ?? await getEmployeeCompanyId(data.employeeId);
        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
        const insertColsSql = PAYROLL_INSERT_COLUMNS.join(', ');
        const insertPlaceholders = PAYROLL_INSERT_COLUMNS.map(() => '?').join(', ');

        const [result] = await connection.query<ResultSetHeader>(
            `INSERT INTO pr_payroll (${insertColsSql}) VALUES (${insertPlaceholders})`,
            buildPayrollInsertRow(data, {
                payrollType: 'DAILY',
                createdBy,
                now,
                companyId,
                fromDate,
                toDate,
                payrollMonth: period
            })
        );

        const [newDailyRows] = await connection.query<RowDataPacket[]>(
            "SELECT * FROM pr_payroll WHERE pr_payroll_id = ? LIMIT 1",
            [result.insertId]
        );

        await connection.commit();

        if (companyId) {
            await logActivity(
                companyId,
                'Daily Payroll',
                'pr_payroll',
                result.insertId,
                oldDailyPayroll ? 'UPDATE' : 'INSERT',
                oldDailyPayroll,
                newDailyRows[0] || data,
                createdBy,
                data.employeeId,
                'pr_payroll_activity_logs'
            );
        }

        return result.insertId;
    } catch (error) {
        await connection.rollback();
        console.error('Error saving daily payroll:', error);
        throw error;
    } finally {
        connection.release();
    }
}
