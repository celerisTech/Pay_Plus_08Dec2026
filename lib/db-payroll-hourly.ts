import pool, { RowDataPacket, ResultSetHeader, ensurePayrollCols } from './db';
import { logActivity } from './activity-logger';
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
import { isHolidayAllCompany, doesHolidayApplyToDepartment } from './holiday-utils';

export async function getAttendanceSummaryHourly(
    employeeId: number,
    startDate: string,
    endDate: string
) {
    try {
        const summary = await getAttendanceSummaryForRange(employeeId, startDate, endDate);
        return {
            ...summary,
            dailyDetails: summary.dailyDetails || []
        };
    } catch (error) {
        console.error('Error fetching hourly attendance summary:', error);
        throw error;
    }
}

export async function calculateHourlyPayroll(
    employeeId: number,
    fromDate: string,
    toDate: string,
    includeOT: boolean = true,
    includeAdvanceGiven: boolean = true,
    includeAdvanceDeduction: boolean = true,
    customHourlyRate?: number,
    otMultiplier: number = 1.0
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
            getAttendanceSummaryHourly(employeeId, fromDate, toDate),
            pool.query<RowDataPacket[]>(
                `SELECT COALESCE(SUM(pr_incentive_amount), 0) as total_incentive
                 FROM pr_incentive
                 WHERE pr_employee_id = ? AND pr_status = 'APPROVED'
                 AND ((pr_incentive_month >= ? AND pr_incentive_month <= ?) OR pr_created_at BETWEEN ? AND ?)`,
                [employeeId, fromDate, toDate, rangeStartTs, rangeEndTs]
            ).catch((e) => { console.error('Error fetching hourly incentives:', e); return [[] as RowDataPacket[]]; }),
            pool.query<RowDataPacket[]>(
                `SELECT COALESCE(SUM(pr_deduction_amount), 0) as total_deduction
                 FROM pr_deduction
                 WHERE pr_employee_id = ? AND pr_status = 'APPROVED'
                 AND ((pr_deduction_month >= ? AND pr_deduction_month <= ?) OR pr_created_at BETWEEN ? AND ?)`,
                [employeeId, fromDate, toDate, rangeStartTs, rangeEndTs]
            ).catch((e) => { console.error('Error fetching hourly deductions:', e); return [[] as RowDataPacket[]]; }),
            includeAdvanceDeduction
                ? pool.query<RowDataPacket[]>(
                    `SELECT 
                       COALESCE(SUM(CASE WHEN UPPER(COALESCE(ad.pr_advance_type, '')) LIKE '%MESS%' THEN ad.pr_amount ELSE 0 END), 0) as total_mess_ded,
                       COALESCE(SUM(CASE WHEN UPPER(COALESCE(ad.pr_advance_type, '')) NOT LIKE '%MESS%' THEN ad.pr_amount ELSE 0 END), 0) as total_adv_ded
                     FROM pr_advance_deductions ad
                     WHERE ad.pr_employee_id = ?
                     AND DATE(COALESCE(ad.pr_from_date, ad.pr_created_at)) BETWEEN ? AND ?`,
                    [employeeId, fromDate, toDate]
                ).catch((e) => { console.error('Error fetching hourly advance deductions:', e); return [[] as RowDataPacket[]]; })
                : Promise.resolve([[] as RowDataPacket[]]),
            includeAdvanceGiven
                ? pool.query<RowDataPacket[]>(
                    `SELECT COALESCE(SUM(pr_amount), 0) as total_adv_pay
                     FROM pr_advance_payments
                     WHERE pr_employee_id = ? AND DATE(pr_date_given) BETWEEN ? AND ?`,
                    [employeeId, fromDate, toDate]
                ).catch((e) => { console.error('Error fetching hourly advance payments:', e); return [[] as RowDataPacket[]]; })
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

        // Company standard working days & shift hours (reused from attendance.empMaster when present)
        let standardWorkingDaysPerMonth = 30;
        let companyFullDayHours = 0;
        let netPayableRounding = normalizeNetPayableRounding(attEmp?.pr_net_payable_rounding);
        if (attEmp && attEmp.company_full_day_hours !== undefined) {
            companyFullDayHours = parseFloat(String(attEmp.company_full_day_hours)) || 0;
        } else {
            try {
                const [companyConfig] = await pool.query<RowDataPacket[]>(
                    'SELECT pr_full_day_hours, pr_net_payable_rounding FROM pr_company_master WHERE pr_company_id = ?',
                    [companyId]
                );
                companyFullDayHours = parseFloat(companyConfig[0]?.pr_full_day_hours) || 0;
                netPayableRounding = normalizeNetPayableRounding(companyConfig[0]?.pr_net_payable_rounding);
            } catch (e) {
                companyFullDayHours = 0;
            }
        }

        // Determine Hourly Rate strictly from employee's assigned Salary Structure
        let hourlyRateVal = 0;
        if (customHourlyRate !== undefined && customHourlyRate !== null && !isNaN(customHourlyRate) && customHourlyRate > 0) {
            hourlyRateVal = Math.round(customHourlyRate * 100) / 100;
        } else if (salaryStructure.pr_hourly_rate !== undefined && salaryStructure.pr_hourly_rate !== null && !isNaN(Number(salaryStructure.pr_hourly_rate)) && Number(salaryStructure.pr_hourly_rate) > 0) {
            hourlyRateVal = Math.round(Number(salaryStructure.pr_hourly_rate) * 100) / 100;
        } else {
            const ctcMonthly = parseFloat(String(salaryStructure.pr_ctc_monthly || salaryStructure.pr_total_ctc || 0)) || 0;
            const standardHours = standardWorkingDaysPerMonth * companyFullDayHours;
            hourlyRateVal = standardHours > 0
                ? Math.round((ctcMonthly / standardHours) * 100) / 100
                : 0;
        }

        const totalClockedHours = attendance.totalWorkHours;
        const totalOvertimeHours = (attendance as any).otEligibleHours ?? attendance.totalOvertimeHours;

        // Regular Shift Hours = Total Clocked Hours minus Overtime Hours
        const regularWorkHours = Math.max(0, Math.round((totalClockedHours - totalOvertimeHours) * 100) / 100);

        // Regular Earnings based strictly on regular work hours
        const regularPay = Math.round(regularWorkHours * hourlyRateVal * 100) / 100;
        const effectiveWorkHours = includeOT ? totalClockedHours : regularWorkHours;

        // Overtime Calculation - date-aware evaluation across shift & rule history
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
        const customOtRate = (otRules && otRules.pr_ot_rate_per_hour !== null && parseFloat(otRules.pr_ot_rate_per_hour) > 0)
            ? parseFloat(otRules.pr_ot_rate_per_hour)
            : (ruleHistory.historicalFallbackRate || Number(salaryStructure?.pr_ot_rate_per_hour) || 0);

        const hourlyEmpMaster = (attendance as any).empMaster || ruleHistory.empMaster;
        const hourlyFullDayHours = resolveEffectiveFullDayHours({
            empMaster: hourlyEmpMaster,
            companyFullDayHours: hourlyEmpMaster?.company_full_day_hours ?? companyFullDayHours
        });

        const otCalc = calculatePayrollOvertime({
            isOtAssigned: includeOT ? undefined : false,
            pr_ot_applicable: (attendance as any).pr_ot_applicable,
            otRatePerHour: customOtRate,
            dailyOtEntries: (attendance as any).dailyRecords || [],
            rules: otRules,
            rulesHistory: ruleHistory.rules,
            empMaster: hourlyEmpMaster,
            historicalFallbackRate: customOtRate || ruleHistory.historicalFallbackRate,
            shiftAssignments,
            fullDayHours: hourlyFullDayHours,
            periodEndDate: toDate
        });

        const safeOtMultiplier = otMultiplier && Number.isFinite(otMultiplier) && otMultiplier > 0 ? otMultiplier : 1.0;
        const isEmpOtGiven = includeOT ? otCalc.isAssigned : Boolean((attendance as any).isOtAssigned);
        const otRatePerHour = includeOT && isEmpOtGiven ? Math.round(otCalc.ratePerHour * safeOtMultiplier * 100) / 100 : 0;
        const otAmount = includeOT && isEmpOtGiven ? Math.round(otCalc.amount * safeOtMultiplier * 100) / 100 : 0;
        const otMessage = includeOT ? otCalc.summaryText : 'Overtime excluded from calculation.';

        // Incentives, Custom Deductions, Advance Deductions & Advance Payments (fetched in initial parallel batch)
        const incentiveAmount = parseFloat((incRes as any)?.[0]?.[0]?.total_incentive || '0');
        const customDeductionAmount = parseFloat((dedRes as any)?.[0]?.[0]?.total_deduction || '0');
        const advRows = (advDedRes as any)?.[0] || [];
        const messDeductionAmount = includeAdvanceDeduction ? parseFloat(advRows[0]?.total_mess_ded || '0') : 0;
        const advanceDeductionAmount = includeAdvanceDeduction ? parseFloat(advRows[0]?.total_adv_ded || '0') : 0;
        const advancePaymentAmount = includeAdvanceGiven ? parseFloat((advPayRes as any)?.[0]?.[0]?.total_adv_pay || '0') : 0;

        const grossSalary = Math.round((regularPay + otAmount + incentiveAmount + (includeAdvanceGiven ? advancePaymentAmount : 0)) * 100) / 100;

        let pfEmployee = 0;
        let pfEmployer = 0;
        let esiEmployee = 0;
        let esiEmployer = 0;

        if (salaryStructure && salaryStructure.pr_pf_percent && parseFloat(String(salaryStructure.pr_pf_percent)) > 0) {
            const pfRate = parseFloat(String(salaryStructure.pr_pf_percent)) / 100;
            pfEmployee = Math.round(regularPay * pfRate * 100) / 100;
            pfEmployer = pfEmployee;
        }

        if (salaryStructure && salaryStructure.pr_esi_percent && parseFloat(String(salaryStructure.pr_esi_percent)) > 0) {
            const esiRate = parseFloat(String(salaryStructure.pr_esi_percent)) / 100;
            esiEmployee = Math.round(grossSalary * esiRate * 100) / 100;
            esiEmployer = Math.round(grossSalary * 0.0325 * 100) / 100;
        }

        const totalDeductions = Math.round((
            pfEmployee +
            esiEmployee +
            customDeductionAmount +
            advanceDeductionAmount +
            messDeductionAmount
        ) * 100) / 100;

        const rawNetSalary = Math.max(0, Math.round((grossSalary - totalDeductions) * 100) / 100);
        const netSalary = applyNetPayableRounding(rawNetSalary, netPayableRounding);
        const payrollMonth = fromDate === toDate ? fromDate : `${fromDate} to ${toDate}`;

        const unpaidLeaveDaysBreakdown = Math.max(0, attendance.leaveDays - (attendance.paidLeaveDaysFromAllocation || 0));
        const presentation = computeFixedStructurePresentation({
            hasComponentsDivision: false,
            fixedComponents: {
                basic: regularPay,
                hra: 0,
                conveyance: 0,
                medical: 0,
                specialAllowance: 0,
            },
            fixedBaseTotal: regularPay,
            earnedBaseTotal: regularPay,
            presentDays: attendance.presentDays,
            lopDays: 0,
            incentiveAmount: round2(incentiveAmount),
            advancePaymentAmount: includeAdvanceGiven ? round2(advancePaymentAmount) : 0,
            totalDeductions,
        });

        return {
            companyId,
            employeeId,
            payrollMonth,
            fromDate,
            toDate,
            deductionBasis: (salaryStructure as any)?.pr_deduction_basis || 'TOTAL_SALARY',
            salaryStructureId: salaryStructure?.pr_salary_structure_id || 0,
            totalWorkingDays: attendance.totalDays,
            presentDays: attendance.presentDays,
            actualPresentDays: attendance.presentDays,
            lopDays: attendance.absentDays,
            absentDaysBreakdown: attendance.absentDays,
            unpaidLeaveDaysBreakdown,
            latePenaltyDaysBreakdown: 0,
            dailyGrossRate: 0,
            ...presentation,
            fullPresentDays: (attendance as any).fullPresentDays,
            halfDays: attendance.halfDays,
            weekOffDays: (attendance as any).weekOffDays || 0,
            paidLeaveDays: attendance.paidLeaveDays,
            basicSalary: regularPay,
            hra: 0,
            conveyance: 0,
            medical: 0,
            da: 0,
            lta: 0,
            specialAllowance: 0,
            bonus: 0,
            otAmount,
            incentiveAmount,
            otRatePerHour,
            otHours: otCalc.hours,
            otEligibleHours: otCalc.hours,
            otTotalHours: includeOT && isEmpOtGiven ? (otCalc.totalHours || otCalc.hours) : 0,
            isOtAssigned: isEmpOtGiven,
            otMessage,
            hasComponentsDivision: false,
            pfEmployee,
            esiEmployee,
            professionalTax: 0,
            incomeTax: 0,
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
            ctcMonthly: parseFloat(String(salaryStructure?.pr_ctc_monthly || 0)) || (Math.round(hourlyRateVal * companyFullDayHours * standardWorkingDaysPerMonth * 100) / 100),
            hourlyRate: hourlyRateVal,
            totalWorkHours: effectiveWorkHours,
            regularWorkHours,
            dailyDetails: attendance.dailyDetails
        } as any;
    } catch (error) {
        console.error('Error calculating hourly payroll:', error);
        throw error;
    }
}

export async function hourlyPayrollExists(employeeId: number, fromDate: string, toDate: string): Promise<boolean> {
    const period = fromDate === toDate ? fromDate : `${fromDate} to ${toDate}`;
    const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT pr_payroll_id FROM pr_payroll 
         WHERE pr_employee_id = ? AND pr_payroll_month = ?
         LIMIT 1`,
        [employeeId, period]
    );
    return rows.length > 0;
}

export async function saveHourlyPayroll(
    data: PayrollCalculationData & { hourlyRate?: number; totalWorkHours?: number },
    fromDate: string,
    toDate: string,
    createdBy: string = 'SYSTEM'
): Promise<number> {
    const connection = await pool.getConnection();
    try {
        await ensurePayrollCols(connection);

        await connection.beginTransaction();

        const period = fromDate === toDate ? fromDate : `${fromDate} to ${toDate}`;
        const [oldHourlyRows] = await connection.query<RowDataPacket[]>(
            "SELECT * FROM pr_payroll WHERE pr_employee_id = ? AND pr_payroll_month = ? LIMIT 1",
            [data.employeeId, period]
        );
        const oldHourlyPayroll = oldHourlyRows.length > 0 ? oldHourlyRows[0] : null;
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
                payrollType: 'HOURLY',
                createdBy,
                now,
                companyId,
                fromDate,
                toDate,
                payrollMonth: period
            })
        );

        const [newHourlyRows] = await connection.query<RowDataPacket[]>(
            "SELECT * FROM pr_payroll WHERE pr_payroll_id = ? LIMIT 1",
            [result.insertId]
        );

        await connection.commit();

        if (companyId) {
            await logActivity(
                companyId,
                'Hourly Payroll',
                'pr_payroll',
                result.insertId,
                oldHourlyPayroll ? 'UPDATE' : 'INSERT',
                oldHourlyPayroll,
                newHourlyRows[0] || data,
                createdBy,
                data.employeeId,
                'pr_payroll_activity_logs'
            );
        }

        return result.insertId;
    } catch (error) {
        await connection.rollback();
        console.error('Error saving hourly payroll:', error);
        throw error;
    } finally {
        connection.release();
    }
}
