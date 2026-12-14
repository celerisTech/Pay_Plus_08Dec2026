import 'server-only';
import pool, { RowDataPacket, ensurePayrollCols, ensureCompanyAutoSundayCol, ensureCompanyRoundingCol } from './db';
import { logActivityBatch, ActivityLogBatchItem } from './activity-logger';
import { applyNetPayableRounding, normalizeNetPayableRounding } from './payroll-calculator';
import {
    calculatePayrollOvertime,
    resolveEffectiveOvertimeRuleForDate,
    resolveEffectiveFullDayHours,
    OvertimeRuleRecord,
    OT_NOT_ASSIGNED_MESSAGE
} from './centralized-ot-calculator';
import { enrichPayrollAttendanceRecords } from './payroll-attendance-enrichment';
import { resolvePayrollLatePenaltySummary } from './late-penalty-calc';
import {
    SalaryOTDecision,
    SalaryOTSyncItem,
    getMonthsInDateRangeYM,
    syncSalaryPeriodsOTLedger,
} from './db-ot-ledger';
import { AutoSundayCompanyLike, isHolidayAllCompany, doesHolidayApplyToDepartment } from './holiday-utils';
import {
    PayrollCalculationData,
    BulkPayrollResult,
    PAYROLL_INSERT_COLUMNS,
    buildPayrollInsertRow,
    computeFixedStructurePresentation,
    round2,
    computeAttendanceSummaryFromRecords,
    getDaysInMonth,
    normalizeDate
} from './db-payroll';

export type RangePayrollMode = 'WEEKLY' | 'DAILY' | 'HOURLY';

export interface RangeBulkPayrollParams {
    mode: RangePayrollMode;
    employeeIds: (number | string)[];
    fromDate: string;
    toDate: string;
    save?: boolean;
    createdBy?: string;
    includeOT?: boolean;
    includeAdvanceGiven?: boolean;
    includeAdvanceDeduction?: boolean;
    customRate?: number;
    otMultiplier?: number;
    includeData?: boolean;
}

function getMonthlyDaysFactor(compConfig: any, year: number, month: number): { salaryBasis: string; standardWorkingDaysPerMonth: number } {
    const salaryBasis = compConfig?.pr_salary_calculation_basis || 'calendar_days';
    const standardWorkingDaysPerMonth = salaryBasis === 'working_days'
        ? (compConfig?.pr_working_days_per_month || 26)
        : getDaysInMonth(year, month);
    return { salaryBasis, standardWorkingDaysPerMonth };
}

function computeWeeklyPayrollFromContext(params: {
    empPk: number;
    companyId: number;
    fromDate: string;
    toDate: string;
    salaryStructure: any;
    compConfig: any;
    attendance: any;
    lateRule: any;
    otRule: any;
    empOtHistory: OvertimeRuleRecord[];
    empMasterForOt: any;
    histFallbackRate: number;
    empShifts: any[];
    validAttRows: any[];
    savedPayroll: any;
    incentiveAmount: number;
    customDeductionAmount: number;
    advanceDeductionAmount: number;
    messDeductionAmount: number;
    advancePaymentAmount: number;
    includeOT: boolean;
    includeAdvanceGiven: boolean;
    includeAdvanceDeduction: boolean;
    otSalaryDecision?: SalaryOTDecision | null;
}): PayrollCalculationData {
    const {
        empPk,
        companyId,
        fromDate,
        toDate,
        salaryStructure,
        compConfig,
        attendance,
        lateRule,
        otRule,
        empOtHistory,
        empMasterForOt,
        histFallbackRate,
        empShifts,
        validAttRows,
        savedPayroll,
        incentiveAmount,
        customDeductionAmount,
        advanceDeductionAmount,
        messDeductionAmount,
        advancePaymentAmount,
        includeOT,
        includeAdvanceGiven,
        includeAdvanceDeduction,
        otSalaryDecision = null
    } = params;

    const totalWorkingDays = attendance.totalDays;
    if (totalWorkingDays === 0) {
        throw new Error('No attendance records in date range.');
    }

    const startObj = new Date(fromDate);
    const { salaryBasis, standardWorkingDaysPerMonth } = getMonthlyDaysFactor(
        compConfig,
        startObj.getFullYear(),
        startObj.getMonth() + 1
    );

    const hasExplicitDailyRate = salaryStructure.pr_daily_rate !== undefined && salaryStructure.pr_daily_rate !== null && Number(salaryStructure.pr_daily_rate) > 0;
    const hasExplicitWeeklyRate = !hasExplicitDailyRate && salaryStructure.pr_weekly_rate !== undefined && salaryStructure.pr_weekly_rate !== null && Number(salaryStructure.pr_weekly_rate) > 0;
    const usesCalendarProration = !hasExplicitDailyRate && !hasExplicitWeeklyRate && salaryBasis === 'calendar_days';
    const payableWeekOffDays = usesCalendarProration ? (attendance.weekOffDays || 0) : 0;
    const nonPayableWeekOffDays = usesCalendarProration ? 0 : (attendance.weekOffDays || 0);

    let presentDays = Math.round((attendance.presentDays + attendance.paidLeaveDays + payableWeekOffDays) * 100) / 100;
    const unpaidLeaveDays = Math.max(0, attendance.leaveDays - (attendance.paidLeaveDaysFromAllocation || 0));
    let lopDays = Math.max(0, Math.round((totalWorkingDays - presentDays - nonPayableWeekOffDays) * 100) / 100);
    let latePenaltyDays = 0;
    const penaltyDetails: string[] = [];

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

    const ctcMonthly = parseFloat(salaryStructure.pr_ctc_monthly || 0);
    const effectiveMonthlyGross = ctcMonthly;

    const conveyancePercent = typeof salaryStructure.pr_conveyance_percent === 'string'
        ? parseFloat(salaryStructure.pr_conveyance_percent)
        : (salaryStructure.pr_conveyance_percent ?? parseFloat(salaryStructure.pr_da_percent || '0') ?? 5);
    const medicalPercent = typeof salaryStructure.pr_medical_percent === 'string'
        ? parseFloat(salaryStructure.pr_medical_percent)
        : (salaryStructure.pr_medical_percent ?? parseFloat(salaryStructure.pr_lta_percent || '0') ?? 5);

    let dailyGrossRateVal = 0;
    if (salaryStructure.pr_daily_rate !== undefined && salaryStructure.pr_daily_rate !== null && Number(salaryStructure.pr_daily_rate) > 0) {
        dailyGrossRateVal = Math.round(Number(salaryStructure.pr_daily_rate) * 100) / 100;
    } else if (salaryStructure.pr_weekly_rate !== undefined && salaryStructure.pr_weekly_rate !== null && Number(salaryStructure.pr_weekly_rate) > 0) {
        const daysInWeek = Number(salaryStructure.pr_working_days_per_week);
        dailyGrossRateVal = Math.round((Number(salaryStructure.pr_weekly_rate) / daysInWeek) * 100) / 100;
    } else {
        dailyGrossRateVal = Math.round((effectiveMonthlyGross / standardWorkingDaysPerMonth) * 100) / 100;
    }

    let perDayBasic = Math.round((dailyGrossRateVal * (parseFloat(salaryStructure.pr_basic_percent || '0') / 100)) * 100) / 100;
    const perDayHra = Math.round((dailyGrossRateVal * (parseFloat(salaryStructure.pr_hra_percent || '0') / 100)) * 100) / 100;
    const perDayConveyance = Math.round((dailyGrossRateVal * (conveyancePercent / 100)) * 100) / 100;
    const perDayMedical = Math.round((dailyGrossRateVal * (medicalPercent / 100)) * 100) / 100;
    const perDaySpecialAllowance = Math.round((dailyGrossRateVal * (parseFloat(salaryStructure.pr_special_allowance_percent || '0') / 100)) * 100) / 100;

    const dailySum = perDayBasic + perDayHra + perDayConveyance + perDayMedical + perDaySpecialAllowance;
    const roundingDiff = Math.round((dailyGrossRateVal - dailySum) * 100) / 100;
    if (roundingDiff !== 0) {
        perDayBasic = Math.round((perDayBasic + roundingDiff) * 100) / 100;
    }

    let basicSalary = perDayBasic * presentDays;
    let hra = perDayHra * presentDays;
    let conveyance = perDayConveyance * presentDays;
    let medical = perDayMedical * presentDays;
    let specialAllowance = perDaySpecialAllowance * presentDays;
    const bonus = 0;

    if (salaryStructure.pr_has_components_division === 0) {
        perDayBasic = dailyGrossRateVal;
        basicSalary = Math.round(perDayBasic * presentDays * 100) / 100;
        hra = 0;
        conveyance = 0;
        medical = 0;
        specialAllowance = 0;
    }

    let otAmount = 0;
    let otRatePerHour = 0;
    let otCalculationMethod = 'default';
    let eligibleOTHours = 0;
    let otTotalHours = attendance.totalOvertimeHours;
    let otMessage = '';
    let appliedRates: number[] = [];
    let hasSplitRates = false;

    const customRate = (otRule && otRule.pr_ot_rate_per_hour !== null && parseFloat(String(otRule.pr_ot_rate_per_hour)) > 0)
        ? parseFloat(String(otRule.pr_ot_rate_per_hour))
        : (histFallbackRate || Number(salaryStructure?.pr_ot_rate_per_hour) || 0);
    const fullDayHoursVal = resolveEffectiveFullDayHours({
        empMaster: empMasterForOt,
        companyFullDayHours: compConfig?.pr_full_day_hours
    });

    const effectiveIncludeOT = includeOT && otSalaryDecision?.decision !== 'skip';
    const otCalcRes = calculatePayrollOvertime({
        isOtAssigned: effectiveIncludeOT ? undefined : false,
        pr_ot_applicable: attendance.pr_ot_applicable,
        otRatePerHour: customRate,
        dailyOtEntries: validAttRows,
        rules: otRule,
        rulesHistory: empOtHistory,
        empMaster: empMasterForOt,
        historicalFallbackRate: customRate || histFallbackRate,
        shiftAssignments: empShifts,
        fullDayHours: fullDayHoursVal,
        periodEndDate: toDate
    });

    const isEmpOtGiven = otCalcRes.isAssigned;
    if (effectiveIncludeOT && isEmpOtGiven) {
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
        otMessage = effectiveIncludeOT
            ? OT_NOT_ASSIGNED_MESSAGE
            : (otSalaryDecision?.decision === 'skip' ? 'Overtime skipped via OT Payout decision.' : 'Overtime excluded from calculation.');
        otCalculationMethod = effectiveIncludeOT ? 'not_assigned' : (otSalaryDecision?.decision === 'skip' ? 'skipped' : 'excluded');
    }

    let systemOtHours = 0;
    let systemOtAmount = 0;
    if (effectiveIncludeOT) {
        systemOtHours = eligibleOTHours > 0 ? Math.round(eligibleOTHours * 100) / 100 : 0;
        systemOtAmount = Math.round(otAmount * 100) / 100;
        if (isEmpOtGiven && eligibleOTHours === 0 && validAttRows.length === 0 && savedPayroll) {
            const savedOtAmt = parseFloat(savedPayroll.pr_ot_amount);
            const savedOtHrs = parseFloat(savedPayroll.pr_ot_hours);
            if (!isNaN(savedOtAmt) && savedOtAmt > 0) otAmount = savedOtAmt;
            if (!isNaN(savedOtHrs) && savedOtHrs > 0) eligibleOTHours = savedOtHrs;
        }
        if (isEmpOtGiven && otSalaryDecision?.decision === 'partial') {
            otAmount = Math.max(0, Math.round(Number(otSalaryDecision.amount || 0) * 100) / 100);
        }
    } else {
        otAmount = 0;
        eligibleOTHours = 0;
        otRatePerHour = 0;
        otTotalHours = 0;
        systemOtHours = 0;
        systemOtAmount = 0;
    }

    const pfAmount = typeof salaryStructure.pr_pf_amount === 'string'
        ? parseFloat(salaryStructure.pr_pf_amount)
        : (salaryStructure.pr_pf_amount || 0);
    const esiPercent = typeof salaryStructure.pr_esi_percent === 'string'
        ? parseFloat(salaryStructure.pr_esi_percent)
        : (salaryStructure.pr_esi_percent || 0);
    const isTotalSalaryBasis = salaryStructure.pr_deduction_basis === 'TOTAL_SALARY';
    const pfIncludeAttendance = isTotalSalaryBasis
        ? false
        : (salaryStructure.pr_pf_include_attendance !== undefined && salaryStructure.pr_pf_include_attendance !== null
            ? Number(salaryStructure.pr_pf_include_attendance) === 1
            : true);

    const monthlyPfEmployee = pfAmount;
    const monthlyPfEmployer = pfAmount;
    const monthlyBasicSalary = effectiveMonthlyGross * (parseFloat(salaryStructure.pr_basic_percent || '0') / 100);
    const monthlyHra = monthlyBasicSalary * (parseFloat(salaryStructure.pr_hra_percent || '0') / 100);
    const monthlyConveyance = Math.min(1600, monthlyBasicSalary * (conveyancePercent / 100));
    const monthlyMedical = monthlyBasicSalary * (medicalPercent / 100);
    const monthlySpecialAllowance = Math.max(0, effectiveMonthlyGross - (monthlyBasicSalary + monthlyHra + monthlyConveyance + monthlyMedical));
    const monthlyBonus = effectiveMonthlyGross * (parseFloat(salaryStructure.pr_bonus_percent || '0') / 100);
    const monthlyGrossBeforeOT = monthlyBasicSalary + monthlyHra + monthlyConveyance + monthlyMedical + monthlySpecialAllowance + monthlyBonus;

    let pfEmployee = 0;
    let pfEmployer = 0;
    if (pfIncludeAttendance) {
        const fullPfWageBase = Math.min(monthlyBasicSalary, 15000);
        const effectivePfPercent = fullPfWageBase > 0 ? (pfAmount / fullPfWageBase) * 100 : 12;
        const proRatedCap = (15000 / standardWorkingDaysPerMonth) * presentDays;
        const proRatedPfWageBase = Math.min(basicSalary, proRatedCap);
        pfEmployee = Math.round((proRatedPfWageBase * effectivePfPercent) / 100);
        pfEmployer = Math.round((proRatedPfWageBase * effectivePfPercent) / 100);
    } else {
        pfEmployee = Math.round((monthlyPfEmployee / standardWorkingDaysPerMonth) * totalWorkingDays);
        pfEmployer = Math.round((monthlyPfEmployer / standardWorkingDaysPerMonth) * totalWorkingDays);
    }

    const grossSalaryBeforeOT = basicSalary + hra + conveyance + medical + specialAllowance + bonus;
    const esiIncludeAttendance = isTotalSalaryBasis
        ? false
        : (salaryStructure.pr_esi_include_attendance !== undefined && salaryStructure.pr_esi_include_attendance !== null
            ? Number(salaryStructure.pr_esi_include_attendance) === 1
            : true);

    let esiEmployee = 0;
    let esiEmployer = 0;
    if (esiPercent > 0) {
        const weeklyFullGross = (monthlyGrossBeforeOT / standardWorkingDaysPerMonth) * totalWorkingDays;
        const esiBase = esiIncludeAttendance
            ? (grossSalaryBeforeOT + otAmount + incentiveAmount)
            : (weeklyFullGross + otAmount + incentiveAmount);
        esiEmployee = monthlyGrossBeforeOT <= 21000 ? Math.round(esiBase * (esiPercent / 100)) : 0;
        esiEmployer = Math.round(esiBase * 3.25 / 100);
    }

    if (salaryStructure.pr_has_components_division === 0) {
        pfEmployee = 0;
        pfEmployer = 0;
        esiEmployee = 0;
        esiEmployer = 0;
    }

    const monthlyProfessionalTax = salaryStructure.pr_has_components_division === 0
        ? 0
        : (typeof salaryStructure.pr_professional_tax === 'string'
            ? parseFloat(salaryStructure.pr_professional_tax)
            : (salaryStructure.pr_professional_tax || 0));
    const professionalTax = (monthlyProfessionalTax / standardWorkingDaysPerMonth) * totalWorkingDays;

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
    if (salaryStructure.pr_has_components_division !== 0) {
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
        incomeTax = ((incomeTaxAnnual / 12) / standardWorkingDaysPerMonth) * presentDays;
    }

    const effAdvDed = includeAdvanceDeduction ? advanceDeductionAmount : 0;
    const effMessDed = includeAdvanceDeduction ? messDeductionAmount : 0;
    const effAdvPay = includeAdvanceGiven ? advancePaymentAmount : 0;

    const roundedBasic = Math.round(basicSalary * 100) / 100;
    const roundedHra = Math.round(hra * 100) / 100;
    const roundedConveyance = Math.round(conveyance * 100) / 100;
    const roundedMedical = Math.round(medical * 100) / 100;
    const roundedLta = roundedMedical;
    const roundedSpecialAllowance = Math.round(specialAllowance * 100) / 100;
    const roundedOtAmount = Math.round(otAmount * 100) / 100;
    const roundedIncentiveAmount = Math.round(incentiveAmount * 100) / 100;
    const roundedAdvancePaymentAmount = Math.round(effAdvPay * 100) / 100;

    const totalDeductionVal = pfEmployee + esiEmployee + professionalTax + incomeTax + effAdvDed + effMessDed + customDeductionAmount;
    const grossSalaryVal = roundedBasic + roundedHra + roundedConveyance + roundedMedical + roundedSpecialAllowance + roundedOtAmount + roundedIncentiveAmount + roundedAdvancePaymentAmount;
    const netSalaryVal = grossSalaryVal - totalDeductionVal;

    const hasComponentsDivision = salaryStructure.pr_has_components_division !== 0;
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
        employeeId: empPk,
        payrollMonth: `${fromDate} to ${toDate}`,
        fromDate,
        toDate,
        deductionBasis: salaryStructure.pr_deduction_basis || 'TOTAL_SALARY',
        salaryStructureId: salaryStructure.pr_salary_structure_id,
        totalWorkingDays,
        presentDays: Math.round(presentDays * 100) / 100,
        actualPresentDays: attendance.presentDays,
        lopDays,
        totalWorkHours: attendance.totalWorkHours || 0,
        fullPresentDays: attendance.fullPresentDays,
        halfDays: attendance.halfDays,
        weekOffDays: attendance.weekOffDays || 0,
        paidLeaveDays: attendance.paidLeaveDays,
        basicSalary: roundedBasic,
        hra: roundedHra,
        conveyance: roundedConveyance,
        medical: roundedMedical,
        da: 0,
        lta: roundedLta,
        specialAllowance: roundedSpecialAllowance,
        bonus: 0,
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
        advanceDeductionAmount: Math.round(effAdvDed * 100) / 100,
        messDeductionAmount: Math.round(effMessDed * 100) / 100,
        customDeductionAmount: Math.round(customDeductionAmount * 100) / 100,
        totalDeductions: Math.round(totalDeductionVal * 100) / 100,
        grossSalary: Math.round(grossSalaryVal * 100) / 100,
        netSalary: applyNetPayableRounding(Math.round(netSalaryVal * 100) / 100, normalizeNetPayableRounding(compConfig?.pr_net_payable_rounding)),
        netPayableRounding: normalizeNetPayableRounding(compConfig?.pr_net_payable_rounding),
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
        hasComponentsDivision: salaryStructure.pr_has_components_division !== 0
    };
}

function computeDailyPayrollFromContext(params: {
    empPk: number;
    companyId: number;
    fromDate: string;
    toDate: string;
    salaryStructure: any;
    compConfig: any;
    attendance: any;
    otRule: any;
    empOtHistory: OvertimeRuleRecord[];
    empMasterForOt: any;
    histFallbackRate: number;
    empShifts: any[];
    validAttRows: any[];
    incentiveAmount: number;
    customDeductionAmount: number;
    advanceDeductionAmount: number;
    messDeductionAmount: number;
    advancePaymentAmount: number;
    includeOT: boolean;
    includeAdvanceGiven: boolean;
    includeAdvanceDeduction: boolean;
    customDailyRate?: number;
    otSalaryDecision?: SalaryOTDecision | null;
}): PayrollCalculationData & Record<string, any> {
    const {
        empPk,
        companyId,
        fromDate,
        toDate,
        salaryStructure,
        compConfig,
        attendance,
        otRule,
        empOtHistory,
        empMasterForOt,
        histFallbackRate,
        empShifts,
        validAttRows,
        incentiveAmount,
        customDeductionAmount,
        advanceDeductionAmount,
        messDeductionAmount,
        advancePaymentAmount,
        includeOT,
        includeAdvanceGiven,
        includeAdvanceDeduction,
        customDailyRate,
        otSalaryDecision = null
    } = params;

    const totalWorkingDays = attendance.totalDays;
    if (totalWorkingDays === 0) {
        throw new Error('No attendance records in date range.');
    }

    const startObj = new Date(fromDate);
    const { salaryBasis, standardWorkingDaysPerMonth } = getMonthlyDaysFactor(
        compConfig,
        startObj.getFullYear(),
        startObj.getMonth() + 1
    );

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

    const payableWeekOffDays = usesCalendarProration ? (attendance.weekOffDays || 0) : 0;
    const nonPayableWeekOffDays = usesCalendarProration ? 0 : (attendance.weekOffDays || 0);
    const presentDays = Math.round((attendance.presentDays + attendance.paidLeaveDays + payableWeekOffDays) * 100) / 100;
    const lopDays = Math.max(0, Math.round((totalWorkingDays - presentDays - nonPayableWeekOffDays) * 100) / 100);

    const basicPercent = salaryStructure?.pr_basic_percent ? parseFloat(String(salaryStructure.pr_basic_percent)) : 50;
    const hraPercent = salaryStructure?.pr_hra_percent ? parseFloat(String(salaryStructure.pr_hra_percent)) : 20;
    const conveyancePercent = salaryStructure?.pr_conveyance_percent ? parseFloat(String(salaryStructure.pr_conveyance_percent)) : 5;
    const medicalPercent = salaryStructure?.pr_medical_percent ? parseFloat(String(salaryStructure.pr_medical_percent)) : 5;
    const specialAllowancePercent = salaryStructure?.pr_special_allowance_percent ? parseFloat(String(salaryStructure.pr_special_allowance_percent)) : 20;

    let perDayBasic = Math.round((dailyGrossRateVal * (basicPercent / 100)) * 100) / 100;
    const perDayHra = Math.round((dailyGrossRateVal * (hraPercent / 100)) * 100) / 100;
    const perDayConveyance = Math.round((dailyGrossRateVal * (conveyancePercent / 100)) * 100) / 100;
    const perDayMedical = Math.round((dailyGrossRateVal * (medicalPercent / 100)) * 100) / 100;
    const perDaySpecialAllowance = Math.round((dailyGrossRateVal * (specialAllowancePercent / 100)) * 100) / 100;

    const dailySum = perDayBasic + perDayHra + perDayConveyance + perDayMedical + perDaySpecialAllowance;
    const roundingDiff = Math.round((dailyGrossRateVal - dailySum) * 100) / 100;
    if (roundingDiff !== 0) {
        perDayBasic = Math.round((perDayBasic + roundingDiff) * 100) / 100;
    }

    let basicSalary = Math.round(perDayBasic * presentDays * 100) / 100;
    let hra = Math.round(perDayHra * presentDays * 100) / 100;
    let conveyance = Math.round(perDayConveyance * presentDays * 100) / 100;
    let medical = Math.round(perDayMedical * presentDays * 100) / 100;
    let lta = medical;
    let specialAllowance = Math.round(perDaySpecialAllowance * presentDays * 100) / 100;

    if (salaryStructure?.pr_has_components_division === 0) {
        perDayBasic = dailyGrossRateVal;
        basicSalary = Math.round(perDayBasic * presentDays * 100) / 100;
        hra = 0;
        conveyance = 0;
        medical = 0;
        lta = 0;
        specialAllowance = 0;
    }

    let customOtRate = 0;
    if (otRule && otRule.pr_ot_rate_per_hour !== null && parseFloat(String(otRule.pr_ot_rate_per_hour)) > 0) {
        customOtRate = parseFloat(String(otRule.pr_ot_rate_per_hour));
    } else if (histFallbackRate > 0) {
        customOtRate = histFallbackRate;
    } else if (salaryStructure?.pr_ot_rate_per_hour && parseFloat(String(salaryStructure.pr_ot_rate_per_hour)) > 0) {
        customOtRate = parseFloat(String(salaryStructure.pr_ot_rate_per_hour));
    }

    const empFullDayHours = resolveEffectiveFullDayHours({
        empMaster: empMasterForOt,
        companyFullDayHours: compConfig?.pr_full_day_hours
    });
    const effectiveIncludeOT = includeOT && otSalaryDecision?.decision !== 'skip';
    const otCalc = calculatePayrollOvertime({
        isOtAssigned: effectiveIncludeOT ? undefined : false,
        pr_ot_applicable: attendance.pr_ot_applicable,
        otRatePerHour: customOtRate,
        dailyOtEntries: validAttRows,
        rules: otRule,
        rulesHistory: empOtHistory,
        empMaster: empMasterForOt,
        historicalFallbackRate: customOtRate || histFallbackRate,
        shiftAssignments: empShifts,
        fullDayHours: empFullDayHours,
        periodEndDate: toDate
    });

    const isOtEligibleForSalary = otCalc.isAssigned;
    const appliedRates = otCalc.appliedRates || [];
    const hasSplitRates = otCalc.hasSplitRates || false;
    let otAmount = 0;
    let otRatePerHour = 0;
    let eligibleOTHours = 0;
    let otTotalHours = 0;
    let otMessage = '';
    if (effectiveIncludeOT && isOtEligibleForSalary) {
        otAmount = otSalaryDecision?.decision === 'partial'
            ? Math.max(0, Math.round(Number(otSalaryDecision.amount || 0) * 100) / 100)
            : otCalc.amount;
        otRatePerHour = otCalc.ratePerHour;
        eligibleOTHours = otCalc.hours;
        otTotalHours = otCalc.totalHours || otCalc.hours;
        otMessage = otCalc.hours === 0 ? 'No overtime hours worked' : otCalc.summaryText;
    } else {
        otRatePerHour = effectiveIncludeOT && isOtEligibleForSalary ? customOtRate : 0;
        otMessage = !effectiveIncludeOT
            ? (otSalaryDecision?.decision === 'skip' ? 'Overtime skipped via OT Payout decision.' : 'Overtime excluded from calculation.')
            : (otCalc.notAssignedMessage || OT_NOT_ASSIGNED_MESSAGE);
    }

    const effAdvDed = includeAdvanceDeduction ? advanceDeductionAmount : 0;
    const effMessDed = includeAdvanceDeduction ? messDeductionAmount : 0;
    const effAdvPay = includeAdvanceGiven ? advancePaymentAmount : 0;

    const earnedDailyGross = Math.round(dailyGrossRateVal * presentDays * 100) / 100;
    const grossSalary = Math.round((earnedDailyGross + otAmount + incentiveAmount + effAdvPay) * 100) / 100;

    let pfEmployee = 0;
    let pfEmployer = 0;
    let esiEmployee = 0;
    let esiEmployer = 0;

    if (salaryStructure?.pr_pf_percent && parseFloat(String(salaryStructure.pr_pf_percent)) > 0) {
        const pfRate = parseFloat(String(salaryStructure.pr_pf_percent)) / 100;
        pfEmployee = Math.round(basicSalary * pfRate * 100) / 100;
        pfEmployer = pfEmployee;
    }
    if (salaryStructure?.pr_esi_percent && parseFloat(String(salaryStructure.pr_esi_percent)) > 0) {
        const esiRate = parseFloat(String(salaryStructure.pr_esi_percent)) / 100;
        esiEmployee = Math.round(grossSalary * esiRate * 100) / 100;
        esiEmployer = Math.round(grossSalary * 0.0325 * 100) / 100;
    }
    if (salaryStructure?.pr_has_components_division === 0) {
        pfEmployee = 0;
        pfEmployer = 0;
        esiEmployee = 0;
        esiEmployer = 0;
    }

    const totalDeductions = Math.round((
        pfEmployee +
        esiEmployee +
        customDeductionAmount +
        effAdvDed +
        effMessDed
    ) * 100) / 100;

    const rawNetSalary = Math.max(0, Math.round((grossSalary - totalDeductions) * 100) / 100);
    const netSalary = applyNetPayableRounding(rawNetSalary, normalizeNetPayableRounding(compConfig?.pr_net_payable_rounding));
    const payrollMonth = fromDate === toDate ? fromDate : `${fromDate} to ${toDate}`;
    const unpaidLeaveDaysBreakdown = Math.max(0, attendance.leaveDays - (attendance.paidLeaveDaysFromAllocation || 0));

    const hasComponentsDivision = salaryStructure?.pr_has_components_division !== 0;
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
        advancePaymentAmount: round2(effAdvPay),
        totalDeductions,
    });

    return {
        companyId,
        employeeId: empPk,
        payrollMonth,
        fromDate,
        toDate,
        deductionBasis: salaryStructure?.pr_deduction_basis || 'TOTAL_SALARY',
        salaryStructureId: salaryStructure?.pr_salary_structure_id || 0,
        totalWorkingDays,
        presentDays,
        actualPresentDays: attendance.presentDays,
        lopDays,
        totalWorkHours: attendance.totalWorkHours || 0,
        absentDaysBreakdown: attendance.absentDays,
        unpaidLeaveDaysBreakdown,
        latePenaltyDaysBreakdown: round2(Number((attendance as any).dailyLatePenaltyDeductions || 0)),
        fullPresentDays: attendance.fullPresentDays,
        halfDays: attendance.halfDays,
        weekOffDays: attendance.weekOffDays || 0,
        paidLeaveDays: attendance.paidLeaveDays,
        basicSalary,
        hra,
        conveyance,
        medical,
        da: 0,
        lta,
        specialAllowance,
        bonus: 0,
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
        professionalTax: 0,
        incomeTax: 0,
        advanceDeduction: effAdvDed,
        advanceDeductionAmount: effAdvDed,
        advancePaymentAmount: effAdvPay,
        messDeductionAmount: effMessDed,
        pfEmployer,
        esiEmployer,
        totalDeductions,
        customDeductionAmount,
        grossSalary,
        netSalary,
        netPayableRounding: normalizeNetPayableRounding(compConfig?.pr_net_payable_rounding),
        ctcMonthly: Math.round(dailyGrossRateVal * standardWorkingDaysPerMonth * 100) / 100,
        absentDates: attendance.absentDates,
        unpaidLeaveDates: attendance.unpaidLeaveDates,
        dailyGrossRate: dailyGrossRateVal,
        ...presentation,
        hasComponentsDivision,
        dailyDetails: attendance.dailyDetails
    };
}

function computeHourlyPayrollFromContext(params: {
    empPk: number;
    companyId: number;
    fromDate: string;
    toDate: string;
    salaryStructure: any;
    compConfig: any;
    attendance: any;
    otRule: any;
    empOtHistory: OvertimeRuleRecord[];
    empMasterForOt: any;
    histFallbackRate: number;
    empShifts: any[];
    validAttRows: any[];
    incentiveAmount: number;
    customDeductionAmount: number;
    advanceDeductionAmount: number;
    messDeductionAmount: number;
    advancePaymentAmount: number;
    includeOT: boolean;
    includeAdvanceGiven: boolean;
    includeAdvanceDeduction: boolean;
    customHourlyRate?: number;
    otMultiplier?: number;
    otSalaryDecision?: SalaryOTDecision | null;
}): PayrollCalculationData & Record<string, any> {
    const {
        empPk,
        companyId,
        fromDate,
        toDate,
        salaryStructure,
        compConfig,
        attendance,
        otRule,
        empOtHistory,
        empMasterForOt,
        histFallbackRate,
        empShifts,
        validAttRows,
        incentiveAmount,
        customDeductionAmount,
        advanceDeductionAmount,
        messDeductionAmount,
        advancePaymentAmount,
        includeOT,
        includeAdvanceGiven,
        includeAdvanceDeduction,
        customHourlyRate,
        otMultiplier = 1.0,
        otSalaryDecision = null
    } = params;

    const standardWorkingDaysPerMonth = 30;
    const companyFullDayHours = parseFloat(String(compConfig?.pr_full_day_hours)) || 0;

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
    const totalOvertimeHours = attendance.otEligibleHours ?? attendance.totalOvertimeHours;
    const regularWorkHours = Math.max(0, Math.round((totalClockedHours - totalOvertimeHours) * 100) / 100);
    const regularPay = Math.round(regularWorkHours * hourlyRateVal * 100) / 100;
    const effectiveIncludeOT = includeOT && otSalaryDecision?.decision !== 'skip';
    const effectiveWorkHours = effectiveIncludeOT ? totalClockedHours : regularWorkHours;

    const customOtRate = (otRule && otRule.pr_ot_rate_per_hour !== null && parseFloat(String(otRule.pr_ot_rate_per_hour)) > 0)
        ? parseFloat(String(otRule.pr_ot_rate_per_hour))
        : (histFallbackRate || Number(salaryStructure?.pr_ot_rate_per_hour) || 0);

    const hourlyFullDayHours = resolveEffectiveFullDayHours({
        empMaster: empMasterForOt,
        companyFullDayHours: empMasterForOt?.company_full_day_hours ?? companyFullDayHours
    });

    const otCalc = calculatePayrollOvertime({
        isOtAssigned: effectiveIncludeOT ? undefined : false,
        pr_ot_applicable: attendance.pr_ot_applicable,
        otRatePerHour: customOtRate,
        dailyOtEntries: validAttRows,
        rules: otRule,
        rulesHistory: empOtHistory,
        empMaster: empMasterForOt,
        historicalFallbackRate: customOtRate || histFallbackRate,
        shiftAssignments: empShifts,
        fullDayHours: hourlyFullDayHours,
        periodEndDate: toDate
    });

    const safeOtMultiplier = otMultiplier && Number.isFinite(otMultiplier) && otMultiplier > 0 ? otMultiplier : 1.0;
    const isEmpOtGiven = effectiveIncludeOT ? otCalc.isAssigned : Boolean(attendance.isOtAssigned);
    const otRatePerHour = effectiveIncludeOT && isEmpOtGiven ? Math.round(otCalc.ratePerHour * safeOtMultiplier * 100) / 100 : 0;
    const rawHourlyOtAmount = effectiveIncludeOT && isEmpOtGiven ? Math.round(otCalc.amount * safeOtMultiplier * 100) / 100 : 0;
    const otAmount = effectiveIncludeOT && isEmpOtGiven && otSalaryDecision?.decision === 'partial'
        ? Math.max(0, Math.round(Number(otSalaryDecision.amount || 0) * 100) / 100)
        : rawHourlyOtAmount;
    const otMessage = effectiveIncludeOT
        ? otCalc.summaryText
        : (otSalaryDecision?.decision === 'skip' ? 'Overtime skipped via OT Payout decision.' : 'Overtime excluded from calculation.');

    const effAdvDed = includeAdvanceDeduction ? advanceDeductionAmount : 0;
    const effMessDed = includeAdvanceDeduction ? messDeductionAmount : 0;
    const effAdvPay = includeAdvanceGiven ? advancePaymentAmount : 0;

    const grossSalary = Math.round((regularPay + otAmount + incentiveAmount + effAdvPay) * 100) / 100;

    let pfEmployee = 0;
    let pfEmployer = 0;
    let esiEmployee = 0;
    let esiEmployer = 0;

    if (salaryStructure?.pr_pf_percent && parseFloat(String(salaryStructure.pr_pf_percent)) > 0) {
        const pfRate = parseFloat(String(salaryStructure.pr_pf_percent)) / 100;
        pfEmployee = Math.round(regularPay * pfRate * 100) / 100;
        pfEmployer = pfEmployee;
    }
    if (salaryStructure?.pr_esi_percent && parseFloat(String(salaryStructure.pr_esi_percent)) > 0) {
        const esiRate = parseFloat(String(salaryStructure.pr_esi_percent)) / 100;
        esiEmployee = Math.round(grossSalary * esiRate * 100) / 100;
        esiEmployer = Math.round(grossSalary * 0.0325 * 100) / 100;
    }

    const totalDeductions = Math.round((
        pfEmployee +
        esiEmployee +
        customDeductionAmount +
        effAdvDed +
        effMessDed
    ) * 100) / 100;

    const rawNetSalary = Math.max(0, Math.round((grossSalary - totalDeductions) * 100) / 100);
    const netSalary = applyNetPayableRounding(rawNetSalary, normalizeNetPayableRounding(compConfig?.pr_net_payable_rounding));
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
        advancePaymentAmount: round2(effAdvPay),
        totalDeductions,
    });

    return {
        companyId,
        employeeId: empPk,
        payrollMonth,
        fromDate,
        toDate,
        deductionBasis: salaryStructure?.pr_deduction_basis || 'TOTAL_SALARY',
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
        fullPresentDays: attendance.fullPresentDays,
        halfDays: attendance.halfDays,
        weekOffDays: attendance.weekOffDays || 0,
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
        otTotalHours: effectiveIncludeOT && isEmpOtGiven ? (otCalc.totalHours || otCalc.hours) : 0,
        isOtAssigned: isEmpOtGiven,
        otMessage,
        hasComponentsDivision: false,
        pfEmployee,
        esiEmployee,
        professionalTax: 0,
        incomeTax: 0,
        advanceDeduction: effAdvDed,
        advanceDeductionAmount: effAdvDed,
        advancePaymentAmount: effAdvPay,
        messDeductionAmount: effMessDed,
        pfEmployer,
        esiEmployer,
        totalDeductions,
        customDeductionAmount,
        grossSalary,
        netSalary,
        netPayableRounding: normalizeNetPayableRounding(compConfig?.pr_net_payable_rounding),
        ctcMonthly: parseFloat(String(salaryStructure?.pr_ctc_monthly || 0)) || (Math.round(hourlyRateVal * companyFullDayHours * standardWorkingDaysPerMonth * 100) / 100),
        hourlyRate: hourlyRateVal,
        totalWorkHours: effectiveWorkHours,
        regularWorkHours,
        dailyDetails: attendance.dailyDetails
    };
}

/**
 * Unified batch calculation and save engine for Weekly, Daily, and Hourly payroll.
 * Replaces N * ~18 sequential queries with chunked parallel batch loading and single-transaction multi-row saves.
 */
export async function calculateRangePayrollBulk(params: RangeBulkPayrollParams): Promise<BulkPayrollResult> {
    const rawIds = (params.employeeIds || [])
        .map(id => parseInt(String(id), 10))
        .filter(id => !isNaN(id) && id > 0);
    const targetEmpIds = Array.from(new Set(rawIds));

    if (targetEmpIds.length === 0) {
        return { processed: 0, failed: 0, errors: [] };
    }

    const {
        mode,
        fromDate,
        toDate,
        save = true,
        createdBy = 'SYSTEM',
        includeOT = true,
        includeAdvanceGiven = true,
        includeAdvanceDeduction = true,
        customRate,
        otMultiplier = 1.0,
        includeData = false
    } = params;

    const payrollMonth = mode === 'WEEKLY'
        ? `${fromDate} to ${toDate}`
        : (fromDate === toDate ? fromDate : `${fromDate} to ${toDate}`);
    const rangeStartTs = `${fromDate} 00:00:00`;
    const rangeEndTs = `${toDate} 23:59:59`;

    if (save) {
        try {
            await ensurePayrollCols(pool);
        } catch (e) {
            console.error(`Error ensuring columns in ${mode} bulk payroll:`, e);
        }
    }

    const results: BulkPayrollResult = {
        processed: 0,
        failed: 0,
        errors: [],
        ...(includeData ? { data: [] } : {})
    };

    // Hoist company-scoped caches across chunks
    const companyMap = new Map<number, any>();
    const lateRuleMap = new Map<number, any>();
    const holidaysByCompany = new Map<number, any[]>();
    const companyOtRulesMap = new Map<number, OvertimeRuleRecord[]>();
    const fetchedCompanyIds = new Set<number>();

    const CHUNK_SIZE = 200;
    for (let c = 0; c < targetEmpIds.length; c += CHUNK_SIZE) {
        const chunkEmpIds = targetEmpIds.slice(c, c + CHUNK_SIZE);

        try {
            const [empRows] = await pool.query<RowDataPacket[]>(
                `SELECT e.id, e.pr_employee_id, e.pr_first_name, e.pr_last_name, e.pr_company_id, e.pr_department_id,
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

            const isEmpActive = (e: RowDataPacket) => e.pr_is_active === 1 && e.pr_employment_status === 'ACTIVE';
            const empByPk = new Map<number, RowDataPacket>();
            const empByBiz = new Map<string, RowDataPacket>();
            const allPks: number[] = [];
            const allBizIds: string[] = [];
            const companyIdSet = new Set<number>();

            for (const emp of empRows) {
                const existingPk = empByPk.get(emp.id);
                if (!existingPk || (!isEmpActive(existingPk) && isEmpActive(emp))) {
                    empByPk.set(emp.id, emp);
                }
                if (emp.pr_employee_id) {
                    const bizKey = String(emp.pr_employee_id);
                    const existingBiz = empByBiz.get(bizKey);
                    if (!existingBiz || (!isEmpActive(existingBiz) && isEmpActive(emp))) {
                        empByBiz.set(bizKey, emp);
                    }
                    allBizIds.push(bizKey);
                }
                allPks.push(emp.id);
                if (emp.pr_company_id) {
                    companyIdSet.add(Number(emp.pr_company_id));
                }
            }

            const allLookupIds = Array.from(new Set([
                ...allPks,
                ...chunkEmpIds,
                ...allBizIds.map(b => parseInt(b, 10)).filter(b => !isNaN(b))
            ]));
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
                otDecisionsRes
            ] = await Promise.all([
                uncachedCompanyIds.length > 0
                    ? pool.query<RowDataPacket[]>('SELECT * FROM pr_company_master WHERE pr_company_id IN (?)', [uncachedCompanyIds])
                    : Promise.resolve([[] as RowDataPacket[], null]),
                uncachedCompanyIds.length > 0 && mode === 'WEEKLY'
                    ? pool.query<RowDataPacket[]>('SELECT * FROM pr_late_penalty_rules WHERE pr_company_id IN (?) AND pr_is_active = 1', [uncachedCompanyIds])
                    : Promise.resolve([[] as RowDataPacket[], null]),
                uncachedCompanyIds.length > 0
                    ? pool.query<RowDataPacket[]>(
                        'SELECT * FROM pr_holiday_master WHERE pr_company_id IN (?) AND pr_is_active = 1 AND pr_holiday_date >= ? AND pr_holiday_date <= ?',
                        [uncachedCompanyIds, fromDate, toDate]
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
                    `SELECT * FROM pr_attendance 
                     WHERE pr_employee_id IN (?) AND pr_attendance_date >= ? AND pr_attendance_date <= ?
                     ORDER BY pr_attendance_date ASC`,
                    [allLookupIds, fromDate, toDate]
                ),
                pool.query<RowDataPacket[]>(
                    `SELECT * FROM pr_leave_allocation 
                     WHERE pr_employee_id IN (?) AND pr_is_active = 1
                     AND ((pr_from_date <= ? AND pr_to_date >= ?) OR (pr_from_date >= ? AND pr_from_date <= ?))`,
                    [allLookupIds, toDate, fromDate, fromDate, toDate]
                ),
                pool.query<RowDataPacket[]>(
                    `SELECT LR.*, LTM.pr_is_paid
                     FROM pr_leave_request LR
                     INNER JOIN pr_leave_type_master LTM ON LR.pr_leave_type_id = LTM.pr_leave_type_id
                     WHERE LR.pr_employee_id IN (?) AND LR.pr_status = 'APPROVED'
                     AND ((LR.pr_from_date <= ? AND LR.pr_to_date >= ?) OR (LR.pr_from_date >= ? AND LR.pr_from_date <= ?))`,
                    [allLookupIds, toDate, fromDate, fromDate, toDate]
                ),
                (async () => {
                    const sql = `SELECT sa.pr_employee_id, sa.pr_from_date, sa.pr_to_date, s.pr_start_time, s.pr_end_time, s.pr_grace_out_minutes, s.pr_is_night_shift,
                            s.pr_is_saturday_short_day, s.pr_short_days, s.pr_saturday_start_time, s.pr_saturday_end_time, s.pr_saturday_grace_out_minutes, s.pr_saturday_full_day_hours
                     FROM pr_shift_assignment sa
                     INNER JOIN pr_shift_master s ON sa.pr_shift_id = s.pr_shift_id
                     WHERE sa.pr_employee_id IN (?) AND sa.pr_is_active = 1 AND s.pr_is_active = 1
                     AND sa.pr_from_date <= ? AND sa.pr_to_date >= ?`;
                    try {
                        return await pool.query<RowDataPacket[]>(sql, [allLookupIds, toDate, fromDate]);
                    } catch (err: any) {
                        if (err?.code === 'ER_BAD_FIELD_ERROR' || err?.errno === 1054) {
                            return await pool.query<RowDataPacket[]>(
                                sql.replace('s.pr_short_days,', '')
                                    .replace('s.pr_saturday_grace_out_minutes,', '')
                                    .replace('s.pr_saturday_full_day_hours', 'NULL as pr_saturday_full_day_hours'),
                                [allLookupIds, toDate, fromDate]
                            );
                        }
                        throw err;
                    }
                })(),
                mode === 'WEEKLY'
                    ? pool.query<RowDataPacket[]>(
                        `SELECT pr_employee_id, COALESCE(SUM(pr_incentive_amount), 0) as total_incentive
                         FROM pr_incentive
                         WHERE pr_employee_id IN (?) AND pr_incentive_month = ? AND pr_status = 'APPROVED'
                         GROUP BY pr_employee_id`,
                        [allLookupIds, payrollMonth]
                    ).catch(() => [[] as RowDataPacket[], null])
                    : pool.query<RowDataPacket[]>(
                        `SELECT pr_employee_id, COALESCE(SUM(pr_incentive_amount), 0) as total_incentive
                         FROM pr_incentive
                         WHERE pr_employee_id IN (?) AND pr_status = 'APPROVED'
                         AND ((pr_incentive_month >= ? AND pr_incentive_month <= ?) OR pr_created_at BETWEEN ? AND ?)
                         GROUP BY pr_employee_id`,
                        [allLookupIds, fromDate, toDate, rangeStartTs, rangeEndTs]
                    ).catch(() => [[] as RowDataPacket[], null]),
                mode === 'WEEKLY'
                    ? pool.query<RowDataPacket[]>(
                        `SELECT pr_employee_id, COALESCE(SUM(pr_deduction_amount), 0) as total_deduction
                         FROM pr_deduction
                         WHERE pr_employee_id IN (?) AND pr_deduction_month = ? AND pr_status = 'APPROVED'
                         GROUP BY pr_employee_id`,
                        [allLookupIds, payrollMonth]
                    ).catch(() => [[] as RowDataPacket[], null])
                    : pool.query<RowDataPacket[]>(
                        `SELECT pr_employee_id, COALESCE(SUM(pr_deduction_amount), 0) as total_deduction
                         FROM pr_deduction
                         WHERE pr_employee_id IN (?) AND pr_status = 'APPROVED'
                         AND ((pr_deduction_month >= ? AND pr_deduction_month <= ?) OR pr_created_at BETWEEN ? AND ?)
                         GROUP BY pr_employee_id`,
                        [allLookupIds, fromDate, toDate, rangeStartTs, rangeEndTs]
                    ).catch(() => [[] as RowDataPacket[], null]),
                includeAdvanceDeduction
                    ? (mode === 'WEEKLY'
                        ? pool.query<RowDataPacket[]>(
                            `SELECT e.id as matched_emp_pk, ad.pr_advance_type, ad.pr_amount
                             FROM pr_advance_deductions ad
                             INNER JOIN pr_employee_master e ON (CAST(e.pr_employee_id AS CHAR) = CAST(ad.pr_employee_id AS CHAR) OR CAST(e.id AS CHAR) = CAST(ad.pr_employee_id AS CHAR))
                             WHERE (e.id IN (?) OR e.pr_employee_id IN (?))
                             AND (DATE(COALESCE(ad.pr_from_date, ad.pr_created_at)) >= ? AND DATE(COALESCE(ad.pr_from_date, ad.pr_created_at)) <= ?)`,
                            [allLookupIds, allLookupIds, fromDate, toDate]
                        ).catch(() => [[] as RowDataPacket[], null])
                        : pool.query<RowDataPacket[]>(
                            `SELECT ad.pr_employee_id, ad.pr_advance_type, ad.pr_amount
                             FROM pr_advance_deductions ad
                             WHERE ad.pr_employee_id IN (?)
                             AND DATE(COALESCE(ad.pr_from_date, ad.pr_created_at)) BETWEEN ? AND ?`,
                            [allLookupIds, fromDate, toDate]
                        ).catch(() => [[] as RowDataPacket[], null]))
                    : Promise.resolve([[] as RowDataPacket[], null]),
                includeAdvanceGiven
                    ? pool.query<RowDataPacket[]>(
                        `SELECT pr_employee_id, COALESCE(SUM(pr_amount), 0) as total_adv_pay
                         FROM pr_advance_payments
                         WHERE pr_employee_id IN (?) AND DATE(pr_date_given) BETWEEN ? AND ?
                         GROUP BY pr_employee_id`,
                        [allLookupIds, fromDate, toDate]
                    ).catch(() => [[] as RowDataPacket[], null])
                    : Promise.resolve([[] as RowDataPacket[], null]),
                mode === 'WEEKLY' && includeOT
                    ? pool.query<RowDataPacket[]>(
                        `SELECT pr_employee_id, pr_ot_amount, pr_ot_hours
                         FROM pr_payroll
                         WHERE pr_employee_id IN (?) AND pr_payroll_month = ?`,
                        [allLookupIds, payrollMonth]
                    ).catch(() => [[] as RowDataPacket[], null])
                    : Promise.resolve([[] as RowDataPacket[], null]),
                (() => {
                    const decisionMonths = getMonthsInDateRangeYM(fromDate, toDate);
                    if (companyIds.length === 0 || decisionMonths.length === 0) {
                        return Promise.resolve([[] as RowDataPacket[], null]);
                    }
                    return pool.query<RowDataPacket[]>(
                        `SELECT pr_company_id, pr_employee_id, pr_salary_month, pr_decision, pr_amount
                         FROM pr_ot_salary_decisions
                         WHERE pr_company_id IN (?) AND pr_salary_month IN (?)`,
                        [companyIds, decisionMonths]
                    ).catch(() => [[] as RowDataPacket[], null]);
                })()
            ]);

            if (uncachedCompanyIds.length > 0) {
                uncachedCompanyIds.forEach(id => fetchedCompanyIds.add(id));
                (companyConfigsRes[0] || []).forEach((c: any) => companyMap.set(Number(c.pr_company_id), c));
                (lateRulesRes[0] || []).forEach((r: any) => lateRuleMap.set(Number(r.pr_company_id), r));
                (holidaysRes[0] || []).forEach((h: any) => {
                    const cId = Number(h.pr_company_id);
                    if (!holidaysByCompany.has(cId)) holidaysByCompany.set(cId, []);
                    holidaysByCompany.get(cId)!.push(h);
                });
                (companyOtRes[0] || []).forEach((r: any) => {
                    if (r.pr_company_id) {
                        const cId = Number(r.pr_company_id);
                        if (!companyOtRulesMap.has(cId)) companyOtRulesMap.set(cId, []);
                        companyOtRulesMap.get(cId)!.push(r as OvertimeRuleRecord);
                    }
                });
            }

            const salaryStructureMap = new Map<string, any>();
            for (const s of (salaryStructuresRes[0] || [])) {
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
            }

            const otRulesByEmp = new Map<string, OvertimeRuleRecord[]>();
            for (const r of (overtimeRulesRes[0] || [])) {
                if (r.pr_employee_id) {
                    const k = String(r.pr_employee_id);
                    if (!otRulesByEmp.has(k)) otRulesByEmp.set(k, []);
                    otRulesByEmp.get(k)!.push(r as OvertimeRuleRecord);
                }
            }

            const groupByEmp = (rows: RowDataPacket[], keyField: string = 'pr_employee_id') => {
                const map = new Map<string, any[]>();
                for (const row of rows) {
                    const k = String(row[keyField]);
                    if (!map.has(k)) map.set(k, []);
                    map.get(k)!.push(row);
                }
                return map;
            };

            const rawAttendanceRows = attendanceRes[0] || [];
            const shiftsByEmp = groupByEmp(shiftAssignmentsRes[0] || []);

            await enrichPayrollAttendanceRecords({
                rows: rawAttendanceRows,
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

            const attendanceByEmp = groupByEmp(rawAttendanceRows);
            const allocationsByEmp = groupByEmp(allocationsRes[0] || []);
            const requestsByEmp = groupByEmp(requestsRes[0] || []);

            const incentivesMap = new Map<string, number>();
            for (const r of (incentivesRes[0] || [])) {
                incentivesMap.set(String(r.pr_employee_id), parseFloat(r.total_incentive) || 0);
            }
            const deductionsMap = new Map<string, number>();
            for (const r of (deductionsRes[0] || [])) {
                deductionsMap.set(String(r.pr_employee_id), parseFloat(r.total_deduction) || 0);
            }
            const advPaymentsMap = new Map<string, number>();
            for (const r of (advPaymentsRes[0] || [])) {
                advPaymentsMap.set(String(r.pr_employee_id), parseFloat(r.total_adv_pay) || 0);
            }
            const advDeductionsByEmp = groupByEmp(
                advDeductionsRes[0] || [],
                mode === 'WEEKLY' ? 'matched_emp_pk' : 'pr_employee_id'
            );
            const savedPayrollMap = new Map<string, any>();
            for (const r of (savedPayrollsRes[0] || [])) {
                savedPayrollMap.set(String(r.pr_employee_id), r);
            }
            const rangeMonths = getMonthsInDateRangeYM(fromDate, toDate);
            const preferredDecMonth = rangeMonths[rangeMonths.length - 1] || toDate.slice(0, 7);
            const otDecisionMap = new Map<string, SalaryOTDecision>();
            for (const r of (otDecisionsRes?.[0] || [])) {
                const key = `${Number(r.pr_company_id)}:${Number(r.pr_employee_id)}`;
                const isPreferred = String(r.pr_salary_month) === preferredDecMonth;
                if (!otDecisionMap.has(key) || isPreferred) {
                    otDecisionMap.set(key, {
                        employeeId: Number(r.pr_employee_id),
                        decision: r.pr_decision,
                        amount: Number(r.pr_amount || 0),
                        remarks: null
                    });
                }
            }

            const chunkCalculated: PayrollCalculationData[] = [];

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
                    const companyId = Number(empMaster.pr_company_id) || 1;
                    const compConfig = companyMap.get(companyId) || {};

                    const salaryStructure = salaryStructureMap.get(String(empPk))
                        || (empBizId ? salaryStructureMap.get(empBizId) : null);
                    if (!salaryStructure) {
                        results.failed++;
                        results.errors.push({
                            employeeId: empId,
                            error: mode === 'WEEKLY'
                                ? 'No active salary structure found for employee'
                                : `No active salary structure found for employee ID ${empId}. Please configure a Salary Structure under Employee Master first.`
                        });
                        continue;
                    }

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
                    const periodResolvedOt = resolveEffectiveOvertimeRuleForDate(empOtHistory, toDate, {
                        empOtApplicable: empMasterForOt.pr_ot_applicable,
                        empOtDate: empMasterForOt.pr_ot_date,
                        defaultRate: histFallbackRate
                    });
                    const otRule = periodResolvedOt.rule;

                    const empRawAtt = (attendanceByEmp.get(String(empPk)) || []).concat(
                        (empBizId && empBizId !== String(empPk) ? (attendanceByEmp.get(empBizId) || []) : [])
                    );
                    const joiningDateStr = empMaster.pr_date_of_joining ? normalizeDate(empMaster.pr_date_of_joining) : '';
                    const validAttRows = empRawAtt.filter(a => {
                        const companyMatch = a.pr_company_id == null || empMaster.pr_company_id == null || Number(a.pr_company_id) === Number(empMaster.pr_company_id);
                        return companyMatch && (!joiningDateStr || normalizeDate(a.pr_attendance_date) >= joiningDateStr);
                    });

                    const empAllocations = (allocationsByEmp.get(String(empPk)) || []).concat(
                        (empBizId && empBizId !== String(empPk) ? (allocationsByEmp.get(empBizId) || []) : [])
                    );
                    const empRequests = (requestsByEmp.get(String(empPk)) || []).concat(
                        (empBizId && empBizId !== String(empPk) ? (requestsByEmp.get(empBizId) || []) : [])
                    );
                    const empShifts = (shiftsByEmp.get(String(empPk)) || []).concat(
                        (empBizId && empBizId !== String(empPk) ? (shiftsByEmp.get(empBizId) || []) : [])
                    );

                    const rawHolidays = holidaysByCompany.get(companyId) || [];
                    const empDeptName = empMaster.pr_department_name ? String(empMaster.pr_department_name).trim() : null;
                    const holidayMap = new Map<string, any>();
                    for (const h of rawHolidays) {
                        const isAllCompany = isHolidayAllCompany(h.pr_applicable_branch);
                        if (doesHolidayApplyToDepartment(h.pr_applicable_branch, empDeptName)) {
                            const normDate = normalizeDate(h.pr_holiday_date);
                            if (!holidayMap.has(normDate) || !isAllCompany) {
                                holidayMap.set(normDate, h);
                            }
                        }
                    }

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

                    const attSummary = computeAttendanceSummaryFromRecords({
                        startDate: fromDate,
                        endDate: toDate,
                        empMaster: empMasterForOt,
                        salaryBasis,
                        autoSundayWeekOff,
                        isCustomHoursEnabled,
                        isOtAssigned,
                        otRatePerHour: periodResolvedOt.ratePerHour || histFallbackRate,
                        otRules: otRule,
                        otRulesHistory: empOtHistory,
                        historicalFallbackRate: histFallbackRate,
                        periodEndDate: toDate,
                        attendanceRecords: validAttRows,
                        allocations: empAllocations,
                        requests: empRequests,
                        shiftAssignments: empShifts,
                        holidayMap
                    });

                    let messDeductionAmount = 0;
                    let advanceDeductionAmount = 0;
                    if (includeAdvanceDeduction) {
                        const empAdvDeds = advDeductionsByEmp.get(String(empPk))
                            || advDeductionsByEmp.get(String(empId))
                            || [];
                        for (const ad of empAdvDeds) {
                            const amt = parseFloat(ad.pr_amount) || 0;
                            if (String(ad.pr_advance_type || '').toUpperCase().includes('MESS')) {
                                messDeductionAmount += amt;
                            } else {
                                advanceDeductionAmount += amt;
                            }
                        }
                    }

                    const advancePaymentAmount = includeAdvanceGiven
                        ? (advPaymentsMap.get(String(empPk)) ?? advPaymentsMap.get(String(empId)) ?? 0)
                        : 0;
                    const incentiveAmount = incentivesMap.get(String(empPk)) ?? incentivesMap.get(String(empId)) ?? 0;
                    const customDeductionAmount = deductionsMap.get(String(empPk)) ?? deductionsMap.get(String(empId)) ?? 0;

                    const ledgerEmpId = Number(empMaster.pr_employee_id || 0) || empPk;
                    const otSalaryDecision =
                        otDecisionMap.get(`${companyId}:${ledgerEmpId}`) ??
                        otDecisionMap.get(`${companyId}:${empPk}`) ??
                        null;

                    let payrollData: PayrollCalculationData;
                    if (mode === 'WEEKLY') {
                        const savedPayroll = savedPayrollMap.get(String(empPk)) || savedPayrollMap.get(String(empId)) || null;
                        payrollData = computeWeeklyPayrollFromContext({
                            empPk,
                            companyId,
                            fromDate,
                            toDate,
                            salaryStructure,
                            compConfig,
                            attendance: attSummary,
                            lateRule: lateRuleMap.get(companyId) || null,
                            otRule,
                            empOtHistory,
                            empMasterForOt,
                            histFallbackRate,
                            empShifts,
                            validAttRows,
                            savedPayroll,
                            incentiveAmount,
                            customDeductionAmount,
                            advanceDeductionAmount,
                            messDeductionAmount,
                            advancePaymentAmount,
                            includeOT,
                            includeAdvanceGiven,
                            includeAdvanceDeduction,
                            otSalaryDecision
                        });
                    } else if (mode === 'DAILY') {
                        payrollData = computeDailyPayrollFromContext({
                            empPk,
                            companyId,
                            fromDate,
                            toDate,
                            salaryStructure,
                            compConfig,
                            attendance: attSummary,
                            otRule,
                            empOtHistory,
                            empMasterForOt,
                            histFallbackRate,
                            empShifts,
                            validAttRows,
                            incentiveAmount,
                            customDeductionAmount,
                            advanceDeductionAmount,
                            messDeductionAmount,
                            advancePaymentAmount,
                            includeOT,
                            includeAdvanceGiven,
                            includeAdvanceDeduction,
                            customDailyRate: customRate,
                            otSalaryDecision
                        });
                    } else {
                        payrollData = computeHourlyPayrollFromContext({
                            empPk,
                            companyId,
                            fromDate,
                            toDate,
                            salaryStructure,
                            compConfig,
                            attendance: attSummary,
                            otRule,
                            empOtHistory,
                            empMasterForOt,
                            histFallbackRate,
                            empShifts,
                            validAttRows,
                            incentiveAmount,
                            customDeductionAmount,
                            advanceDeductionAmount,
                            messDeductionAmount,
                            advancePaymentAmount,
                            includeOT,
                            includeAdvanceGiven,
                            includeAdvanceDeduction,
                            customHourlyRate: customRate,
                            otMultiplier,
                            otSalaryDecision
                        });
                    }

                    chunkCalculated.push(payrollData);
                    results.processed++;
                    if (results.data) results.data.push(payrollData);
                } catch (empErr: any) {
                    results.failed++;
                    results.errors.push({ employeeId: empId, error: empErr.message || 'Calculation error' });
                }
            }

            if (save && chunkCalculated.length > 0) {
                const connection = await pool.getConnection();
                try {
                    await ensurePayrollCols(connection);
                    await connection.beginTransaction();

                    const successPks = chunkCalculated.map(p => p.employeeId);
                    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

                    const [existingPayrollRows] = await connection.query<RowDataPacket[]>(
                        'SELECT * FROM pr_payroll WHERE pr_employee_id IN (?) AND pr_payroll_month = ?',
                        [successPks, payrollMonth]
                    );
                    const existingPayrollMap = new Map<string, any>();
                    for (const row of existingPayrollRows) {
                        existingPayrollMap.set(String(row.pr_employee_id), row);
                    }

                    await connection.query(
                        'DELETE FROM pr_payroll WHERE pr_employee_id IN (?) AND pr_payroll_month = ?',
                        [successPks, payrollMonth]
                    );

                    const rows = chunkCalculated.map(p => buildPayrollInsertRow(p, {
                        payrollType: mode,
                        createdBy,
                        now,
                        companyId: p.companyId ?? empByPk.get(p.employeeId)?.pr_company_id ?? null,
                        fromDate,
                        toDate,
                        payrollMonth
                    }));

                    await connection.query(
                        `INSERT INTO pr_payroll (${PAYROLL_INSERT_COLUMNS.join(', ')}) VALUES ?`,
                        [rows]
                    );

                    await connection.commit();

                    const ledgerSyncItems: SalaryOTSyncItem[] = chunkCalculated
                        .map((p) => {
                            const cId = Number(p.companyId ?? empByPk.get(p.employeeId)?.pr_company_id ?? 0);
                            if (!cId) return null;
                            const oldP = existingPayrollMap.get(String(p.employeeId));
                            return {
                                companyId: cId,
                                rawEmployeeId: Number(p.employeeId),
                                payrollType: mode,
                                fromDate,
                                toDate,
                                prevPaidAmount: Number(oldP?.pr_ot_amount || 0),
                                paidAmount: Number(p.otAmount || 0),
                                earnedHoursInPeriod: Number(p.otEligibleHours ?? p.otHours ?? 0),
                                earnedAmountInPeriod: Number(p.otAmount || 0),
                                knownFullMonthEarned: false,
                                remarks: `Paid via ${mode.charAt(0) + mode.slice(1).toLowerCase()} Bulk Salary (${payrollMonth})`
                            };
                        })
                        .filter(Boolean) as SalaryOTSyncItem[];
                    if (ledgerSyncItems.length > 0) {
                        try {
                            await syncSalaryPeriodsOTLedger(ledgerSyncItems);
                        } catch (ledgerErr) {
                            console.error(`Failed to sync OT ledger in ${mode} bulk save:`, ledgerErr);
                        }
                    }

                    const batchLogs: ActivityLogBatchItem[] = chunkCalculated
                        .map((p) => {
                            const oldP = existingPayrollMap.get(String(p.employeeId));
                            const cId = p.companyId ?? empByPk.get(p.employeeId)?.pr_company_id ?? null;
                            if (!cId) return null;
                            return {
                                companyId: cId,
                                moduleName: `${mode} Payroll`,
                                tableName: 'pr_payroll',
                                recordId: String(p.employeeId),
                                actionType: (oldP ? 'UPDATE' : 'INSERT') as 'UPDATE' | 'INSERT',
                                oldData: oldP || null,
                                newData: p,
                                changedBy: createdBy ? String(createdBy) : null,
                                employeeId: p.employeeId,
                                logTableName: 'pr_payroll_activity_logs',
                            };
                        })
                        .filter(Boolean) as ActivityLogBatchItem[];
                    if (batchLogs.length > 0) {
                        await logActivityBatch(batchLogs);
                    }
                } catch (saveErr) {
                    await connection.rollback();
                    console.error(`Error batch saving ${mode} payroll chunk:`, saveErr);
                    throw saveErr;
                } finally {
                    connection.release();
                }
            }
        } catch (chunkErr: any) {
            console.error(`Error processing ${mode} bulk payroll chunk:`, chunkErr);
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

export async function calculateWeeklyPayrollBulk(params: Omit<RangeBulkPayrollParams, 'mode'>) {
    return calculateRangePayrollBulk({ ...params, mode: 'WEEKLY' });
}

export async function calculateDailyPayrollBulk(params: Omit<RangeBulkPayrollParams, 'mode'>) {
    return calculateRangePayrollBulk({ ...params, mode: 'DAILY' });
}

export async function calculateHourlyPayrollBulk(params: Omit<RangeBulkPayrollParams, 'mode'>) {
    return calculateRangePayrollBulk({ ...params, mode: 'HOURLY' });
}
