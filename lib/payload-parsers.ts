/**
 * Shared request-payload parsing and validation helpers.
 * Ensures explicit zero/false values are preserved while blank/omitted fields
 * map cleanly to null (or fail required-field validation) instead of falling
 * back to hardcoded business defaults.
 */

import { parseShortDays, serializeShortDays } from './shift-days';
import { CompanyDeviceAccessValue, normalizeCompanyDeviceAccess } from './device-access';

import { serializeCompanySalaryComponentsConfig } from './salary-components-config';

export function isBlank(val: unknown): boolean {
    if (val === undefined || val === null) return true;
    if (typeof val === 'string' && val.trim() === '') return true;
    return false;
}

export function toNullableString(val: unknown): string | null {
    if (isBlank(val)) return null;
    return String(val).trim();
}

export function toNullableFloat(val: unknown): number | null {
    if (isBlank(val)) return null;
    const num = typeof val === 'number' ? val : Number(String(val).trim());
    return Number.isFinite(num) ? num : null;
}

export function toNullableInt(val: unknown): number | null {
    const num = toNullableFloat(val);
    return num === null ? null : Math.trunc(num);
}

export function toNullableBoolInt(val: unknown): 0 | 1 | null {
    if (isBlank(val)) return null;
    if (typeof val === 'boolean') return val ? 1 : 0;
    if (typeof val === 'number') return val ? 1 : 0;
    const normalized = String(val).trim().toLowerCase();
    if (normalized === '1' || normalized === 'true' || normalized === 'yes') return 1;
    if (normalized === '0' || normalized === 'false' || normalized === 'no') return 0;
    return null;
}

export function collectMissingFields(checks: Array<[string, unknown]>): string[] {
    return checks
        .filter(([, value]) => isBlank(value))
        .map(([label]) => label);
}

export interface NormalizedCompanyPayload {
    pr_company_code: string;
    pr_company_name: string;
    pr_email: string | null;
    pr_phone: string | null;
    pr_website: string | null;
    pr_address_line1: string | null;
    pr_address_line2: string | null;
    pr_city: string | null;
    pr_district: string | null;
    pr_state: string | null;
    pr_country: string | null;
    pr_pincode: string | null;
    pr_pan_number: string | null;
    pr_tan_number: string | null;
    pr_gst_number: string | null;
    pr_pf_number: string | null;
    pr_esi_number: string | null;
    pr_esi_limit: number | null;
    pr_esi_employer_percent: number | null;
    pr_incorporation_date: string | null;
    pr_logo_url: string | null;
    pr_payslip_format: number | null;
    pr_working_days_per_month: number;
    pr_salary_calculation_basis: string;
    pr_net_payable_rounding: 'none' | 'ceil' | 'floor';
    pr_salary_prep_day: number;
    pr_salary_prep_month_type: 'current' | 'previous';
    pr_salary_prep_week_day: string;
    pr_daily_prep_cycle: 'Monthly' | 'Weekly';
    pr_hourly_prep_cycle: 'Monthly' | 'Weekly';
    pr_full_day_hours: number;
    pr_salary_type: string;
    pr_device_access: CompanyDeviceAccessValue;
    pr_enable_24h_duty_split: 0 | 1;
    pr_protect_manual_attendance_sync: 0 | 1;
}

export function parseCompanyWritePayload(
    data: Record<string, any>
): { ok: true; data: NormalizedCompanyPayload } | { ok: false; message: string } {
    const salaryTypeRaw = data?.pr_salary_type ?? data?.pr_salary_types;
    const salaryType = Array.isArray(salaryTypeRaw)
        ? salaryTypeRaw.join(', ')
        : (typeof salaryTypeRaw === 'string' ? salaryTypeRaw.trim() : '');

    const salaryBasis = typeof data?.pr_salary_calculation_basis === 'string'
        ? data.pr_salary_calculation_basis.trim()
        : '';
    const isWorkingDaysBasis = salaryBasis === 'working_days';

    const missing = collectMissingFields([
        ['Company Code', data?.pr_company_code],
        ['Company Name', data?.pr_company_name],
        ...(isWorkingDaysBasis ? [['Working Days per Month', data?.pr_working_days_per_month] as [string, unknown]] : []),
        ['Full Day Hours', data?.pr_full_day_hours],
        ['Salary Calculation Basis', data?.pr_salary_calculation_basis],
    ]);

    if (missing.length > 0) {
        return {
            ok: false,
            message: `Please provide the following required company fields: ${missing.join(', ')}.`,
        };
    }

    const parsedWorkingDays = toNullableInt(data.pr_working_days_per_month);
    if (isWorkingDaysBasis && (parsedWorkingDays === null || parsedWorkingDays < 1 || parsedWorkingDays > 31)) {
        return { ok: false, message: 'Working Days per Month must be a whole number between 1 and 31.' };
    }
    const workingDays = isWorkingDaysBasis
        ? (parsedWorkingDays as number)
        : (parsedWorkingDays !== null && parsedWorkingDays >= 1 && parsedWorkingDays <= 31 ? parsedWorkingDays : 0);

    const fullDayHours = toNullableFloat(data.pr_full_day_hours);
    if (fullDayHours === null || fullDayHours <= 0 || fullDayHours > 24) {
        return { ok: false, message: 'Full Day Hours must be greater than 0 and at most 24.' };
    }

    const esiLimit = toNullableFloat(data.pr_esi_limit);
    if (!isBlank(data.pr_esi_limit) && esiLimit === null) {
        return { ok: false, message: 'ESI Limit Amount must be a valid number.' };
    }

    const esiEmployerPercent = toNullableFloat(data.pr_esi_employer_percent);
    if (!isBlank(data.pr_esi_employer_percent) && esiEmployerPercent === null) {
        return { ok: false, message: 'ESI Employer Contribution (%) must be a valid number.' };
    }

    const payslipFormat = toNullableInt(data.pr_payslip_format);
    if (!isBlank(data.pr_payslip_format) && payslipFormat === null) {
        return { ok: false, message: 'Payslip Format must be a valid selection.' };
    }

    const rawRounding = typeof data?.pr_net_payable_rounding === 'string'
        ? data.pr_net_payable_rounding.trim().toLowerCase()
        : '';
    const netPayableRounding: 'none' | 'ceil' | 'floor' =
        rawRounding === 'ceil' || rawRounding === 'floor' ? rawRounding : 'none';

    const salaryPrepDay = toNullableInt(data?.pr_salary_prep_day);
    if (salaryPrepDay === null || salaryPrepDay < 1 || salaryPrepDay > 31) {
        return { ok: false, message: 'Monthly Salary Preparation Date is required and must be between 1 and 31.' };
    }

    const rawMonthType = typeof data?.pr_salary_prep_month_type === 'string'
        ? data.pr_salary_prep_month_type.trim().toLowerCase()
        : 'current';
    if (rawMonthType !== 'current' && rawMonthType !== 'previous') {
        return { ok: false, message: 'Monthly Salary Preparation Target Month must be Current Month or Previous Month.' };
    }
    const salaryPrepMonthType: 'current' | 'previous' =
        rawMonthType === 'previous' ? 'previous' : 'current';

    const VALID_WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
    const rawWeekDay = toNullableString(data?.pr_salary_prep_week_day);
    const normalizedWeekDay = rawWeekDay
        ? VALID_WEEKDAYS.find((d) => d.toLowerCase() === rawWeekDay.toLowerCase()) || null
        : null;
    if (!normalizedWeekDay) {
        return { ok: false, message: 'Weekly Salary Preparation Day is required (Monday to Sunday).' };
    }

    const parseCycleOnly = (label: string, cycleRaw: unknown): 'Monthly' | 'Weekly' => {
        if (typeof cycleRaw === 'string' && cycleRaw.trim().toLowerCase() === 'weekly') {
            return 'Weekly';
        }
        return 'Monthly';
    };

    const dailyCycle = parseCycleOnly('Daily Salary', data?.pr_daily_prep_cycle);
    const hourlyCycle = parseCycleOnly('Hourly Salary', data?.pr_hourly_prep_cycle);
    const deviceAccess = normalizeCompanyDeviceAccess(data?.pr_device_access);

    return {
        ok: true,
        data: {
            pr_company_code: String(data.pr_company_code).trim(),
            pr_company_name: String(data.pr_company_name).trim(),
            pr_email: toNullableString(data.pr_email),
            pr_phone: toNullableString(data.pr_phone),
            pr_website: toNullableString(data.pr_website),
            pr_address_line1: toNullableString(data.pr_address_line1),
            pr_address_line2: toNullableString(data.pr_address_line2),
            pr_city: toNullableString(data.pr_city),
            pr_district: toNullableString(data.pr_district),
            pr_state: toNullableString(data.pr_state),
            pr_country: toNullableString(data.pr_country),
            pr_pincode: toNullableString(data.pr_pincode),
            pr_pan_number: toNullableString(data.pr_pan_number),
            pr_tan_number: toNullableString(data.pr_tan_number)?.toUpperCase() || null,
            pr_gst_number: toNullableString(data.pr_gst_number),
            pr_pf_number: toNullableString(data.pr_pf_number),
            pr_esi_number: toNullableString(data.pr_esi_number),
            pr_esi_limit: esiLimit,
            pr_esi_employer_percent: esiEmployerPercent,
            pr_incorporation_date: toNullableString(data.pr_incorporation_date),
            pr_logo_url: toNullableString(data.pr_logo_url),
            pr_payslip_format: payslipFormat,
            pr_working_days_per_month: workingDays,
            pr_salary_calculation_basis: String(data.pr_salary_calculation_basis).trim(),
            pr_net_payable_rounding: netPayableRounding,
            pr_salary_prep_day: salaryPrepDay,
            pr_salary_prep_month_type: salaryPrepMonthType,
            pr_salary_prep_week_day: normalizedWeekDay,
            pr_daily_prep_cycle: dailyCycle,
            pr_hourly_prep_cycle: hourlyCycle,
            pr_salary_type: salaryType || 'Monthly',
            pr_full_day_hours: fullDayHours,
            pr_device_access: deviceAccess,
            pr_enable_24h_duty_split: (toNullableBoolInt(data?.pr_enable_24h_duty_split) ?? 0) === 1 ? 1 : 0,
            pr_protect_manual_attendance_sync: (toNullableBoolInt(data?.pr_protect_manual_attendance_sync) ?? 0) === 1 ? 1 : 0,
        },
    };
}

export interface NormalizedShiftPayload {
    pr_company_id: number | null;
    pr_shift_code: string | null;
    pr_shift_name: string;
    pr_start_time: string;
    pr_end_time: string;
    pr_grace_in_minutes: number | null;
    pr_grace_out_minutes: number | null;
    pr_break_minutes: number | null;
    pr_is_night_shift: boolean;
    pr_is_active: 0 | 1 | null;
    pr_is_saturday_short_day: 0 | 1 | null;
    pr_short_days: string | null;
    pr_saturday_start_time: string | null;
    pr_saturday_end_time: string | null;
    pr_saturday_break_minutes: number | null;
    pr_saturday_grace_in_minutes: number | null;
    pr_saturday_grace_out_minutes: number | null;
    pr_saturday_full_day_hours: number | null;
}

export function parseShiftWritePayload(
    data: Record<string, any>,
    options: { requireCompany?: boolean } = {}
): { ok: true; data: NormalizedShiftPayload } | { ok: false; message: string } {
    const requireCompany = options.requireCompany !== false;
    const rawCompany = toNullableString(data?.pr_company_id);
    const companyId = toNullableInt(data?.pr_company_id);

    if (
        requireCompany &&
        (!rawCompany ||
            rawCompany === '00000000-0000-0000-0000-000000000000' ||
            companyId === null ||
            companyId <= 0)
    ) {
        return { ok: false, message: 'Company is required.' };
    }

    const missing = collectMissingFields([
        ['Shift Name', data?.pr_shift_name],
        ['Start Time', data?.pr_start_time],
        ['End Time', data?.pr_end_time],
    ]);

    if (missing.length > 0) {
        return {
            ok: false,
            message: `Please provide the following required shift fields: ${missing.join(', ')}.`,
        };
    }

    const shiftName = String(data.pr_shift_name).trim();
    const startTime = String(data.pr_start_time).trim();
    const endTime = String(data.pr_end_time).trim();

    const toMins = (t: string): number | null => {
        const parts = t.split(':').map((p) => parseInt(p, 10));
        if (parts.length < 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return null;
        return parts[0] * 60 + parts[1];
    };
    const startMinsNum = toMins(startTime);
    const endMinsNum = toMins(endTime);
    const isActuallyNightShift =
        startMinsNum !== null && endMinsNum !== null ? endMinsNum < startMinsNum : endTime < startTime;
    const requestedNightShift = toNullableBoolInt(data?.pr_is_night_shift);
    if (requestedNightShift === 1 && !isActuallyNightShift) {
        return {
            ok: false,
            message: 'Night shift must end on the next day. End time must be less than start time.',
        };
    }

    const graceIn = toNullableInt(data?.pr_grace_in_minutes);
    if (!isBlank(data?.pr_grace_in_minutes) && (graceIn === null || graceIn < 0)) {
        return { ok: false, message: 'Grace In (Minutes) must be a valid non-negative integer.' };
    }

    const graceOut = toNullableInt(data?.pr_grace_out_minutes);
    if (!isBlank(data?.pr_grace_out_minutes) && (graceOut === null || graceOut < 0)) {
        return { ok: false, message: 'Grace Out (Minutes) must be a valid non-negative integer.' };
    }

    const breakMinutes = toNullableInt(data?.pr_break_minutes);
    if (!isBlank(data?.pr_break_minutes) && (breakMinutes === null || breakMinutes < 0)) {
        return { ok: false, message: 'Break Duration (Minutes) must be a valid non-negative integer.' };
    }

    const satShortDay = toNullableBoolInt(data?.pr_is_saturday_short_day);
    const hasExplicitShortDays = data?.pr_short_days !== undefined;
    const shortDays = serializeShortDays(
        hasExplicitShortDays ? parseShortDays(data?.pr_short_days, false) : (satShortDay === 1 ? [6] : [])
    );
    const satStartTime = toNullableString(data?.pr_saturday_start_time);
    const satEndTime = toNullableString(data?.pr_saturday_end_time);

    const satBreakMinutes = toNullableInt(data?.pr_saturday_break_minutes);
    if (!isBlank(data?.pr_saturday_break_minutes) && (satBreakMinutes === null || satBreakMinutes < 0)) {
        return { ok: false, message: 'Saturday Break Duration (Minutes) must be a valid non-negative integer.' };
    }

    const satGraceIn = toNullableInt(data?.pr_saturday_grace_in_minutes);
    if (!isBlank(data?.pr_saturday_grace_in_minutes) && (satGraceIn === null || satGraceIn < 0)) {
        return { ok: false, message: 'Saturday Grace In (Minutes) must be a valid non-negative integer.' };
    }

    const satGraceOut = toNullableInt(data?.pr_saturday_grace_out_minutes);
    if (!isBlank(data?.pr_saturday_grace_out_minutes) && (satGraceOut === null || satGraceOut < 0)) {
        return { ok: false, message: 'Saturday Grace Out (Minutes) must be a valid non-negative integer.' };
    }

    const satFullDayHours = toNullableFloat(data?.pr_saturday_full_day_hours);
    if (!isBlank(data?.pr_saturday_full_day_hours) && satFullDayHours === null) {
        return { ok: false, message: 'Saturday Full Day Hours must be a valid number.' };
    }

    if (satShortDay === 1) {
        if (!shortDays) {
            return {
                ok: false,
                message: 'Please select at least one Day for Custom Short-Day Schedule.',
            };
        }
        const satMissing = collectMissingFields([
            ['Short-Day Start Time', satStartTime],
            ['Short-Day End Time', satEndTime],
            ['Short-Day Full Day Hours', data?.pr_saturday_full_day_hours],
        ]);
        if (satMissing.length > 0) {
            return {
                ok: false,
                message: `Please provide the following required Short-Day fields: ${satMissing.join(', ')}.`,
            };
        }
        if (satFullDayHours === null || satFullDayHours <= 0 || satFullDayHours > 24) {
            return {
                ok: false,
                message: 'Short-Day Full Day Hours must be greater than 0 and at most 24.',
            };
        }
    }

    return {
        ok: true,
        data: {
            pr_company_id: companyId,
            pr_shift_code: toNullableString(data?.pr_shift_code),
            pr_shift_name: shiftName,
            pr_start_time: startTime,
            pr_end_time: endTime,
            pr_grace_in_minutes: graceIn,
            pr_grace_out_minutes: graceOut,
            pr_break_minutes: breakMinutes,
            pr_is_night_shift: isActuallyNightShift || requestedNightShift === 1,
            pr_is_active: toNullableBoolInt(data?.pr_is_active),
            pr_is_saturday_short_day: satShortDay,
            pr_short_days: shortDays,
            pr_saturday_start_time: satStartTime,
            pr_saturday_end_time: satEndTime,
            pr_saturday_break_minutes: satBreakMinutes,
            pr_saturday_grace_in_minutes: satGraceIn,
            pr_saturday_grace_out_minutes: satGraceOut,
            pr_saturday_full_day_hours: satFullDayHours,
        },
    };
}

export function createValidationError(message: string): Error & { status: number } {
    const err = new Error(message) as Error & { status: number };
    err.status = 400;
    return err;
}

export function toSalaryInsertValues(
    companyId: number,
    employeeId: number,
    data: any
): Array<number | string | null> {
    const conveyancePercent = toNullableFloat(data?.pr_conveyance_percent ?? 0);
    const medicalPercent = toNullableFloat(data?.pr_medical_percent ?? 0);
    const daPercent = toNullableFloat(data?.pr_da_percent ?? 0);
    const ltaPercent = toNullableFloat(data?.pr_lta_percent ?? 0);
    const otherAllowancePercent = toNullableFloat(data?.pr_other_allowance_percent ?? 0);
    const componentsConfig = serializeCompanySalaryComponentsConfig(data?.pr_components_config);
    const deductionBasis = toNullableString(data?.pr_deduction_basis || 'TOTAL_SALARY');
    const isTotalSalary = deductionBasis === 'TOTAL_SALARY';
    const pfIncludeAttendance = isTotalSalary ? 0 : toNullableBoolInt(data?.pr_pf_include_attendance ?? 0);
    const esiIncludeAttendance = isTotalSalary ? 0 : toNullableBoolInt(data?.pr_esi_include_attendance ?? 0);
    return [
        companyId,
        employeeId,
        toNullableFloat(data?.pr_ctc_annual),
        toNullableFloat(data?.pr_ctc_monthly),
        toNullableString(data?.pr_tax_regime),
        toNullableFloat(data?.pr_basic_percent ?? 40),
        toNullableFloat(data?.pr_hra_percent ?? 20),
        conveyancePercent,
        medicalPercent,
        daPercent,
        ltaPercent,
        otherAllowancePercent,
        toNullableFloat(data?.pr_special_allowance_percent ?? 0),
        componentsConfig,
        0, // pr_bonus_percent removed
        toNullableFloat(data?.pr_pf_percent ?? 0),
        toNullableFloat(data?.pr_pf_amount ?? 0),
        pfIncludeAttendance,
        toNullableFloat(data?.pr_esi_percent ?? 0.75),
        esiIncludeAttendance,
        toNullableFloat(data?.pr_professional_tax ?? 0),
        toNullableFloat(data?.pr_tds ?? 0),
        toNullableFloat(data?.pr_split_amount ?? 0),
        toNullableFloat(data?.pr_total_ctc),
        deductionBasis,
        toNullableBoolInt(data?.pr_has_components_division ?? 1),
        toNullableFloat(data?.pr_daily_rate),
        toNullableFloat(data?.pr_hourly_rate),
        toNullableFloat(data?.pr_weekly_rate),
        toNullableInt(data?.pr_working_days_per_week),
        toNullableString(data?.pr_weekly_off_day),
        toNullableFloat(data?.pr_working_hours_per_day),
        toNullableString(data?.pr_effective_from),
        toNullableString(data?.pr_effective_to),
        toNullableString(data?.pr_salary_type || data?.salaryFrequency || data?.salaryType),
        toNullableString(data?.pr_ot_applicable || 'NO'),
        toNullableFloat(data?.pr_ot_rate_per_hour ?? 0),
    ];
}

export interface NormalizedEmployeeOvertimeFields {
    minWorkingHours: number | null;
    maxOtHours: number | null;
    otRate: number | null;
    approvalRequired: 0 | 1 | null;
    includePreShiftOt: 0 | 1 | null;
    otIntervalMinutes: number | null;
}

export function parseEmployeeOvertimeFields(empData: any): NormalizedEmployeeOvertimeFields {
    return {
        minWorkingHours: toNullableFloat(empData?.pr_min_working_hours),
        maxOtHours: toNullableFloat(empData?.pr_max_ot_hours),
        otRate: toNullableFloat(empData?.pr_ot_rate_per_hour),
        approvalRequired: toNullableBoolInt(empData?.pr_approval_required),
        includePreShiftOt: toNullableBoolInt(empData?.pr_include_pre_shift_ot),
        otIntervalMinutes: toNullableInt(empData?.pr_ot_interval_minutes),
    };
}

export interface NormalizedLeaveEntitlementInput {
    leaveTypeId: number | null;
    leaveCode: string | null;
    leaveName: string | null;
    isPaidLeave: 0 | 1 | null;
    maxPerYear: number;
    year: number;
    totalAllocated: number;
    used: number;
    balance: number;
    isActive: 0 | 1;
}

export function parseLeaveEntitlementInput(entitlement: any): NormalizedLeaveEntitlementInput {
    const leaveTypeId = toNullableInt(entitlement?.pr_leave_type_id);
    const leaveCode = toNullableString(entitlement?.pr_leave_code);
    if ((!leaveTypeId || leaveTypeId <= 0) && !leaveCode) {
        throw createValidationError('Leave type ID or leave code is required for leave entitlement.');
    }

    const year = toNullableInt(entitlement?.pr_year);
    if (!year || year <= 0) {
        throw createValidationError('Leave entitlement year is required.');
    }

    const totalAllocated = toNullableFloat(entitlement?.pr_total_allocated) ?? toNullableFloat(entitlement?.pr_max_per_year);
    if (totalAllocated === null) {
        throw createValidationError('Total allocated leave days is required for leave entitlement.');
    }

    const used = toNullableFloat(entitlement?.pr_used) ?? 0;
    const balance = totalAllocated - used;
    const maxPerYear = toNullableFloat(entitlement?.pr_max_per_year) ?? totalAllocated;

    return {
        leaveTypeId: leaveTypeId && leaveTypeId > 0 ? leaveTypeId : null,
        leaveCode,
        leaveName: toNullableString(entitlement?.pr_leave_name) || leaveCode,
        isPaidLeave: toNullableBoolInt(entitlement?.pr_is_paid_leave),
        maxPerYear,
        year,
        totalAllocated,
        used,
        balance,
        isActive: toNullableBoolInt(entitlement?.pr_is_active) ?? 1,
    };
}

export function parseEmployeeCommonFields(emp: any) {
    const firstName = toNullableString(emp?.pr_first_name);
    if (!firstName) {
        throw createValidationError('First name is required.');
    }

    const empStatus = toNullableString(emp?.pr_employment_status)?.toUpperCase() || null;
    if (empStatus && ['INACTIVE', 'TERMINATED', 'RELIEVED'].includes(empStatus) && isBlank(emp?.pr_date_of_releaving)) {
        const label = empStatus === 'TERMINATED' ? 'Termination date' : 'Relieving date';
        throw createValidationError(`${label} is mandatory when employee status is ${empStatus}.`);
    }

    const explicitIsActive = toNullableBoolInt(emp?.pr_is_active);
    const isActiveFlag = explicitIsActive !== null ? explicitIsActive : (empStatus !== null ? (empStatus === 'ACTIVE' ? 1 : 0) : null);

    return {
        firstName,
        empStatus,
        isActiveFlag,
        hasPreviousExperience: toNullableBoolInt(emp?.pr_has_previous_experience),
        salaryCurrency: toNullableString(emp?.pr_salary_currency),
        enableCustomHoursSalary: toNullableBoolInt(emp?.pr_enable_custom_hours_salary),
        moreThanHalfDayHours: toNullableFloat(emp?.pr_more_than_half_day_hours),
        customMinWorkHours: toNullableFloat(emp?.pr_custom_min_work_hours),
        customWorkIntervalMinutes: toNullableInt(emp?.pr_custom_work_interval_minutes),
        autoHalfDayEnabled: toNullableBoolInt(emp?.pr_auto_half_day_enabled),
    };
}
