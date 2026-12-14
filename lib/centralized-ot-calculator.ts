import { isDateMatchingShortDay } from './shift-days';

/**
 * Centralized Overtime (OT) Calculation Service for Pay+
 * Single source of truth for Desktop, Mobile, Attendance, Payroll, and Reports.
 */
export interface CentralizedShiftPolicy {
    pr_shift_id?: number | string | null;
    pr_shift_code?: string | null;
    pr_shift_name?: string | null;
    pr_start_time?: string | null;
    pr_end_time?: string | null;
    pr_grace_in_minutes?: number | null;
    pr_grace_out_minutes?: number | null;
    pr_break_minutes?: number | null;
    pr_is_night_shift?: boolean | number | null;
    pr_is_saturday_short_day?: boolean | number | null;
    pr_short_days?: string | number[] | null;
    pr_saturday_start_time?: string | null;
    pr_saturday_end_time?: string | null;
    pr_saturday_break_minutes?: number | null;
    pr_saturday_grace_out_minutes?: number | null;
    pr_saturday_full_day_hours?: number | null;
    pr_full_day_hours?: number | null;
    pr_min_work_hours_general?: number | null;
    pr_min_work_hours_half_day?: number | null;
    // Alternative casing support
    startTime?: string | null;
    endTime?: string | null;
    graceInMinutes?: number | null;
    graceOutMinutes?: number | null;
    breakMinutes?: number | null;
    isNightShift?: boolean | number | null;
    fullDayHours?: number | null;
}

export interface CentralizedOTRules {
    pr_ot_rule_id?: number | null;
    pr_ot_applicable?: string | null;
    pr_is_active?: number | boolean | null;
    pr_ot_date?: string | Date | null;
    pr_ot_date_str?: string | null;
    pr_created_at?: string | Date | null;
    pr_created_at_str?: string | null;
    pr_min_working_hours?: number | string | null;
    pr_max_ot_hours?: number | string | null;
    pr_ot_rate_per_hour?: number | string | null;
    pr_approval_required?: number | boolean | null;
    pr_include_pre_shift_ot?: number | boolean | string | null;
    pr_ot_interval_minutes?: number | string | null;
    // Alternative casing support
    minWorkingHours?: number | string | null;
    maxOtHours?: number | string | null;
    otRatePerHour?: number | string | null;
    approvalRequired?: number | boolean | null;
    includePreShiftOt?: number | boolean | string | null;
    intervalMinutes?: number | string | null;
}

export interface OvertimeRuleRecord extends CentralizedOTRules {
    pr_company_id?: number | null;
    pr_employee_id?: number | string | null;
    pr_attendance_id?: number | null;
}

export interface ResolvedOvertimeRuleResult {
    rule: OvertimeRuleRecord | null;
    isEligible: boolean;
    ratePerHour: number;
    preserveStoredRaw: boolean;
    effectiveFromDate: string | null;
    isExplicitlyDisabled: boolean;
}

export interface CentralizedOTInput {
    companyId?: number | null;
    employeeId?: number | string | null;
    attendanceDate?: string | null; // YYYY-MM-DD
    checkIn?: string | null;        // HH:mm or HH:mm:ss or ISO
    checkOut?: string | null;       // HH:mm or HH:mm:ss or ISO
    shift?: CentralizedShiftPolicy | null;
    otEligible?: boolean | string | null; // true, false, 'YES', 'NO'
    preShiftOtAllowed?: boolean | number | string | null; // true, false, 1, 0, '1', '0'
    rules?: CentralizedOTRules | null;
    workHours?: number | null;
    isHoliday?: boolean;
    isWeekOff?: boolean;
}

export type OTAssignmentStatus = 'NOT_ASSIGNED' | 'ASSIGNED_ZERO' | 'ASSIGNED_HOURS';

export interface CentralizedOTResult {
    otStatus: OTAssignmentStatus;
    otStatusLabel: 'NOT ASSIGNED' | '0.00 hrs' | string;
    isEligible: boolean;
    preShiftOtHours: number;
    postShiftOtHours: number;
    totalOtHours: number;
    roundedOtHours: number;
    rawOtHours?: number;
    rawOtMinutes?: number;
    eligibleOtMinutes?: number;
    remarks?: string;
    otRatePerHour: number;
    otAmount: number;
    otMessage: string;
}

/**
 * Converts a time string (HH:mm, HH:mm:ss, or ISO date-time string) to minutes from midnight (0 - 1439).
 */
export function parseTimeToMinutes(timeStr: string | null | undefined): number | null {
    if (!timeStr) return null;
    const s = String(timeStr).trim();
    if (!s || s === '00:00:00' || s === '00:00') return null;

    let timePart = s;
    if (s.includes('T')) {
        timePart = s.split('T')[1].split('.')[0].split('Z')[0];
    } else if (s.includes(' ')) {
        const parts = s.split(' ');
        timePart = parts[parts.length - 1];
    }

    const segments = timePart.split(':');
    if (segments.length < 2) return null;

    const hours = parseInt(segments[0], 10);
    const minutes = parseInt(segments[1], 10);
    if (isNaN(hours) || isNaN(minutes)) return null;

    return hours * 60 + minutes;
}

/**
 * Checks if a date falls on a Saturday (UTC-safe for YYYY-MM-DD)
 */
export function isSaturdayDate(dateStr?: string | null): boolean {
    if (!dateStr) return false;
    const ymd = formatDateYMD(dateStr);
    if (ymd) {
        const d = new Date(`${ymd}T12:00:00Z`);
        return !isNaN(d.getTime()) && d.getUTCDay() === 6;
    }
    const d = new Date(dateStr);
    return !isNaN(d.getTime()) && d.getDay() === 6;
}

function parsePositiveNum(val: any): number {
    if (val === null || val === undefined || val === '') return 0;
    const n = typeof val === 'string' ? parseFloat(val) : Number(val);
    return !isNaN(n) && n > 0 ? n : 0;
}

/**
 * Applies interval rounding, minimum extra hours threshold, and maximum daily cap to raw OT minutes.
 */
export function applyOtRuleLimits(
    rawMinutes: number,
    rules: CentralizedOTRules | null | undefined,
    overrides?: { intervalMinutes?: number; minOtMinutes?: number; maxOtHours?: number; excessCapHours?: number }
): {
    eligibleMinutes: number;
    eligibleHours: number;
    remarks: string;
    otMessage: string;
    wasCapped: boolean;
    wasBelowMin: boolean;
} {
    if (!rawMinutes || rawMinutes <= 0) {
        return {
            eligibleMinutes: 0,
            eligibleHours: 0,
            remarks: '',
            otMessage: '',
            wasCapped: false,
            wasBelowMin: false
        };
    }

    const intervalRaw = overrides?.intervalMinutes !== undefined
        ? overrides.intervalMinutes
        : (rules?.pr_ot_interval_minutes ?? rules?.intervalMinutes);
    const intervalMinutes = intervalRaw ? parseInt(String(intervalRaw), 10) : 0;

    let minOtMinutes = 0;
    if (overrides?.minOtMinutes !== undefined) {
        minOtMinutes = overrides.minOtMinutes;
    } else {
        const minRaw = rules?.pr_min_working_hours ?? rules?.minWorkingHours;
        const val = minRaw !== undefined && minRaw !== null ? parseFloat(String(minRaw)) : 0;
        if (!isNaN(val) && val > 0) minOtMinutes = Math.round(val * 60);
    }

    const maxRaw = overrides?.maxOtHours !== undefined
        ? overrides.maxOtHours
        : (rules?.pr_max_ot_hours ?? rules?.maxOtHours);
    const maxOtHours = maxRaw !== undefined && maxRaw !== null ? parseFloat(String(maxRaw)) : 0;

    let eligibleMinutes = rawMinutes;

    // 1. Interval Rounding (floor to nearest multiple)
    if (intervalMinutes > 0 && !isNaN(intervalMinutes)) {
        eligibleMinutes = Math.floor(eligibleMinutes / intervalMinutes) * intervalMinutes;
    }

    // 2. Minimum Extra Working Hours cutoff
    let wasBelowMin = false;
    if (minOtMinutes > 0 && eligibleMinutes < minOtMinutes) {
        eligibleMinutes = 0;
        wasBelowMin = true;
    }

    // 3. Daily Max OT Cap
    let wasCapped = false;
    let otMessage = '';
    if (maxOtHours > 0 && !isNaN(maxOtHours)) {
        const maxMins = Math.round(maxOtHours * 60);
        if (eligibleMinutes > maxMins) {
            eligibleMinutes = maxMins;
            wasCapped = true;
            otMessage = `OT capped at ${maxOtHours.toFixed(2)} hrs (daily max limit).`;
        }
    }

    // 4. Cap by actual excess work hours if specified
    let calculatedOtHours = Math.round((eligibleMinutes / 60) * 100) / 100;
    if (overrides?.excessCapHours !== undefined && overrides.excessCapHours >= 0) {
        calculatedOtHours = Math.min(calculatedOtHours, overrides.excessCapHours);
        if (minOtMinutes > 0 && calculatedOtHours < (minOtMinutes / 60)) {
            calculatedOtHours = 0;
            wasBelowMin = true;
        }
        eligibleMinutes = Math.round(calculatedOtHours * 60);
    }

    const discardedMinutes = Math.max(0, rawMinutes - eligibleMinutes);
    let remarks = '';
    if (wasBelowMin) {
        const minHoursDisp = Math.round((minOtMinutes / 60) * 100) / 100;
        remarks = `Below min threshold (${minHoursDisp}h)`;
    } else if (wasCapped) {
        remarks = `Capped at ${maxOtHours}h (${discardedMinutes} mins not valid)`;
    } else if (discardedMinutes > 0) {
        remarks = `${discardedMinutes} mins not calculated`;
    } else if (eligibleMinutes > 0) {
        remarks = 'Valid';
    }

    return {
        eligibleMinutes,
        eligibleHours: calculatedOtHours,
        remarks,
        otMessage,
        wasCapped,
        wasBelowMin
    };
}

/**
 * Resolves the exact Overtime Rule effective on a given attendance date (YYYY-MM-DD).
 * Priority:
 * 1. Latest employee rule whose explicit pr_ot_date <= targetDate (sorted by pr_ot_date DESC, pr_ot_rule_id DESC)
 * 2. Legacy/undated baseline employee rule (pr_ot_date IS NULL) if targetDate precedes all dated rules
 * 3. Employee Master fallback (or preserve historically stored OT if targetDate precedes first dated rule)
 */
export function resolveEffectiveOvertimeRuleForDate(
    rulesListOrOptions: OvertimeRuleRecord[] | null | undefined | any,
    targetDateParam?: string | Date | null,
    fallbackParam?: {
        empOtApplicable?: string | null;
        empOtDate?: string | Date | null;
        storedOtHours?: number | string | null;
        defaultRate?: number | string | null;
    }
): ResolvedOvertimeRuleResult {
    let rulesList: OvertimeRuleRecord[] | null | undefined;
    let targetDate = targetDateParam;
    let fallback = fallbackParam;

    if (
        rulesListOrOptions &&
        !Array.isArray(rulesListOrOptions) &&
        typeof rulesListOrOptions === 'object' &&
        ('rules' in rulesListOrOptions || 'targetDate' in rulesListOrOptions || 'empMaster' in rulesListOrOptions)
    ) {
        rulesList = rulesListOrOptions.rules || rulesListOrOptions.rulesList || [];
        targetDate = rulesListOrOptions.targetDate ?? targetDateParam;
        fallback = {
            empOtApplicable: rulesListOrOptions.empMaster?.pr_ot_applicable ?? rulesListOrOptions.fallback?.empOtApplicable ?? fallbackParam?.empOtApplicable,
            empOtDate: rulesListOrOptions.empMaster?.pr_ot_date ?? rulesListOrOptions.fallback?.empOtDate ?? fallbackParam?.empOtDate,
            storedOtHours: rulesListOrOptions.storedOtHours ?? rulesListOrOptions.fallback?.storedOtHours ?? fallbackParam?.storedOtHours,
            defaultRate: rulesListOrOptions.defaultRate ?? rulesListOrOptions.fallback?.defaultRate ?? fallbackParam?.defaultRate,
        };
    } else {
        rulesList = rulesListOrOptions;
    }

    const rawEmployeeRules = (rulesList || []).filter(
        (r) => Boolean(r) && (r.pr_attendance_id === undefined || r.pr_attendance_id === null)
    );
    const targetDateStr = formatDateYMD(targetDate);
    const storedOt = parsePositiveNum(fallback?.storedOtHours);
    const defaultRate = parsePositiveNum(fallback?.defaultRate);
    const empMasterApplicable = fallback?.empOtApplicable ? String(fallback.empOtApplicable).toUpperCase().trim() : '';
    const empOtDateStr = formatDateYMD(fallback?.empOtDate);

    // Current date in IST (YYYY-MM-DD) to separate Inactive historical rules from Scheduled future rules
    const nowUtc = new Date();
    const istTime = new Date(nowUtc.getTime() + (5.5 * 60 * 60 * 1000));
    const todayStr = istTime.toISOString().slice(0, 10);

    // Inactive rules (pr_is_active = 0 and effective date <= today) must NEVER apply anywhere;
    // they exist strictly for History view reference only.
    const cleanRules = rawEmployeeRules.filter((r) => {
        if (r.pr_is_active === undefined || r.pr_is_active === null) return true;
        const isActiveFlag = Number(r.pr_is_active) === 1 || r.pr_is_active === true;
        if (isActiveFlag) return true;
        const ruleEffDate = formatDateYMD(r.pr_ot_date_str ?? r.pr_ot_date);
        const app = String(r.pr_ot_applicable ?? 'YES').toUpperCase().trim();
        // Future scheduled rule (effDate > today) only applies once targetDate reaches effDate
        return Boolean(ruleEffDate && ruleEffDate > todayStr && app === 'YES');
    });

    if (rawEmployeeRules.length > 0 && cleanRules.length === 0) {
        return {
            rule: null,
            isEligible: false,
            ratePerHour: 0,
            preserveStoredRaw: false,
            effectiveFromDate: null,
            isExplicitlyDisabled: true
        };
    }

    // Helper to evaluate and match effective rule from a candidate rules list for targetDateStr
    const matchRuleFromList = (subRules: OvertimeRuleRecord[]) => {
        const dated: Array<{ rule: OvertimeRuleRecord; effDate: string; activeFlag: number; id: number }> = [];
        const undated: Array<{ rule: OvertimeRuleRecord; created: string; activeFlag: number; id: number }> = [];

        for (const r of subRules) {
            const explicitDate = formatDateYMD(r.pr_ot_date_str ?? r.pr_ot_date);
            const ruleId = Number(r.pr_ot_rule_id || 0);
            const activeFlag = (r.pr_is_active === undefined || r.pr_is_active === null)
                ? 1
                : (Number(r.pr_is_active) === 1 || r.pr_is_active === true ? 1 : 0);
            if (explicitDate) {
                dated.push({ rule: r, effDate: explicitDate, activeFlag, id: ruleId });
            } else {
                const created = formatDateYMD(r.pr_created_at_str ?? r.pr_created_at) || '';
                undated.push({ rule: r, created, activeFlag, id: ruleId });
            }
        }

        dated.sort((a, b) => {
            if (a.effDate !== b.effDate) return b.effDate.localeCompare(a.effDate);
            if (a.activeFlag !== b.activeFlag) return b.activeFlag - a.activeFlag;
            return b.id - a.id;
        });

        undated.sort((a, b) => {
            if (a.created !== b.created) return b.created.localeCompare(a.created);
            if (a.activeFlag !== b.activeFlag) return b.activeFlag - a.activeFlag;
            return b.id - a.id;
        });

        let matched: OvertimeRuleRecord | null = null;
        let matchedFromDate: string | null = null;
        let hasFutureOnly = false;

        if (targetDateStr) {
            const datedMatch = dated.find((item) => item.effDate <= targetDateStr);
            if (datedMatch) {
                matched = datedMatch.rule;
                matchedFromDate = datedMatch.effDate;
            } else if (undated.length > 0) {
                matched = undated[0].rule;
                matchedFromDate = null;
            } else if (dated.length > 0) {
                hasFutureOnly = true;
            }
        } else {
            if (dated.length > 0) {
                matched = dated[0].rule;
                matchedFromDate = dated[0].effDate;
            } else if (undated.length > 0) {
                matched = undated[0].rule;
                matchedFromDate = null;
            }
        }

        return { matched, matchedFromDate, hasRules: subRules.length > 0, hasFutureOnly };
    };

    // Separate individual employee-specific rules vs company-wide rules
    const individualRules = cleanRules.filter(
        (r) => r.pr_employee_id !== undefined && r.pr_employee_id !== null && String(r.pr_employee_id).trim() !== ''
    );
    const companyRules = cleanRules.filter(
        (r) => r.pr_employee_id === undefined || r.pr_employee_id === null || String(r.pr_employee_id).trim() === ''
    );

    // If employee explicitly has OT set to 'NO' in Employee Master, overtime does not apply anywhere
    if (empMasterApplicable === 'NO') {
        return {
            rule: null,
            isEligible: false,
            ratePerHour: 0,
            preserveStoredRaw: false,
            effectiveFromDate: null,
            isExplicitlyDisabled: true
        };
    }

    // =========================================================================
    // PRIORITY 1: Individual Employee Rule (Applies specifically to this individual without company rule)
    // =========================================================================
    if (individualRules.length > 0) {
        const indMatch = matchRuleFromList(individualRules);
        if (indMatch.matched) {
            const ruleApp = String(indMatch.matched.pr_ot_applicable ?? 'YES').toUpperCase().trim();
            if (ruleApp === 'NO') {
                return {
                    rule: indMatch.matched,
                    isEligible: false,
                    ratePerHour: 0,
                    preserveStoredRaw: false,
                    effectiveFromDate: indMatch.matchedFromDate,
                    isExplicitlyDisabled: true
                };
            }

            const ruleRate = parsePositiveNum(indMatch.matched.pr_ot_rate_per_hour);
            return {
                rule: indMatch.matched,
                isEligible: true,
                ratePerHour: ruleRate > 0 ? ruleRate : defaultRate,
                preserveStoredRaw: false,
                effectiveFromDate: indMatch.matchedFromDate,
                isExplicitlyDisabled: false
            };
        } else if (indMatch.hasFutureOnly) {
            // Individual rule exists but starts on a future date; for dates prior to its start,
            // this employee does not have an active individual rule yet.
        }
    }

    // =========================================================================
    // PRIORITY 2: Company-Wide Rule
    // Condition: ONLY applies if employee has OT Applicable = 'YES' in Employee Master!
    // If employee has 'NO', the company-wide rule does NOT apply to them.
    // =========================================================================
    if (companyRules.length > 0) {
        const compMatch = matchRuleFromList(companyRules);
        if (compMatch.matched) {
            // Check employee's OT eligibility in Employee Master
            if (empMasterApplicable !== 'YES') {
                return {
                    rule: compMatch.matched,
                    isEligible: false,
                    ratePerHour: 0,
                    preserveStoredRaw: false,
                    effectiveFromDate: compMatch.matchedFromDate,
                    isExplicitlyDisabled: true
                };
            }

            // Employee is marked YES: check if employee master has an effective from date
            if (empOtDateStr && targetDateStr && targetDateStr < empOtDateStr) {
                return {
                    rule: compMatch.matched,
                    isEligible: false,
                    ratePerHour: 0,
                    preserveStoredRaw: false,
                    effectiveFromDate: compMatch.matchedFromDate,
                    isExplicitlyDisabled: false
                };
            }

            const ruleApp = String(compMatch.matched.pr_ot_applicable ?? 'YES').toUpperCase().trim();
            if (ruleApp === 'NO') {
                return {
                    rule: compMatch.matched,
                    isEligible: false,
                    ratePerHour: 0,
                    preserveStoredRaw: false,
                    effectiveFromDate: compMatch.matchedFromDate,
                    isExplicitlyDisabled: true
                };
            }

            const ruleRate = parsePositiveNum(compMatch.matched.pr_ot_rate_per_hour);
            return {
                rule: compMatch.matched,
                isEligible: true,
                ratePerHour: ruleRate > 0 ? ruleRate : defaultRate,
                preserveStoredRaw: false,
                effectiveFromDate: compMatch.matchedFromDate,
                isExplicitlyDisabled: false
            };
        } else if (compMatch.hasFutureOnly) {
            return {
                rule: null,
                isEligible: false,
                ratePerHour: 0,
                preserveStoredRaw: false,
                effectiveFromDate: null,
                isExplicitlyDisabled: false
            };
        }
    }

    // =========================================================================
    // PRIORITY 3: Fallback (No individual rule and no company rule matched)
    // =========================================================================
    if (empMasterApplicable === 'YES') {
        if (empOtDateStr && targetDateStr && targetDateStr < empOtDateStr) {
            return {
                rule: null,
                isEligible: false,
                ratePerHour: 0,
                preserveStoredRaw: false,
                effectiveFromDate: null,
                isExplicitlyDisabled: false
            };
        }
        return {
            rule: null,
            isEligible: true,
            ratePerHour: defaultRate,
            preserveStoredRaw: false,
            effectiveFromDate: empOtDateStr,
            isExplicitlyDisabled: false
        };
    }

    if (storedOt > 0 && (!empOtDateStr || (targetDateStr && targetDateStr < empOtDateStr))) {
        return {
            rule: null,
            isEligible: true,
            ratePerHour: defaultRate,
            preserveStoredRaw: true,
            effectiveFromDate: null,
            isExplicitlyDisabled: false
        };
    }

    return {
        rule: null,
        isEligible: false,
        ratePerHour: 0,
        preserveStoredRaw: false,
        effectiveFromDate: null,
        isExplicitlyDisabled: empMasterApplicable === 'NO'
    };
}

/**
 * Matches the active shift assignment covering a given attendance date (YYYY-MM-DD).
 */
export function findShiftForDate(
    shiftAssignments: Array<any> | null | undefined,
    attendanceDate?: string | Date | null
): CentralizedShiftPolicy | null {
    const dateStr = formatDateYMD(attendanceDate);
    if (!dateStr || !shiftAssignments || shiftAssignments.length === 0) return null;

    const matching = shiftAssignments.filter((sa) => {
        const fromStr = formatDateYMD(sa.pr_from_date ?? sa.from_date ?? sa.fromDate);
        const toStr = formatDateYMD(sa.pr_to_date ?? sa.to_date ?? sa.toDate);
        if (!fromStr || !toStr) return false;
        return dateStr >= fromStr && dateStr <= toStr;
    });

    if (matching.length === 0) return null;
    if (matching.length > 1) {
        matching.sort((a, b) => {
            const fa = formatDateYMD(a.pr_from_date ?? a.from_date) || '';
            const fb = formatDateYMD(b.pr_from_date ?? b.from_date) || '';
            if (fa !== fb) return fb.localeCompare(fa);
            return Number(b.pr_shift_assignment_id || 0) - Number(a.pr_shift_assignment_id || 0);
        });
    }
    return matching[0];
}

/**
 * Single centralized pure function to calculate Overtime (Pre-Shift, Post-Shift, Total, Status, Amount)
 */
export function calculateCentralizedOvertime(input: CentralizedOTInput | any): CentralizedOTResult {
    const rawInput = input || {};
    const checkIn = rawInput.actualIn ?? rawInput.checkIn;
    const checkOut = rawInput.actualOut ?? rawInput.checkOut;
    const otEligible = rawInput.isOtApplicable !== undefined ? rawInput.isOtApplicable : rawInput.otEligible;
    const attendanceDate = rawInput.attendanceDate;
    const shift = rawInput.shift;
    const rules = rawInput.rules;

    // 1. Determine OT Eligibility (for payout and attendance OT)
    const isEligible = otEligible === true || otEligible === 1 || String(otEligible).toUpperCase() === 'YES' || otEligible === '1';

    // If employee is not eligible (OT allocation = NO), return NOT_ASSIGNED with 0 OT hours
    if (!isEligible) {
        return {
            otStatus: 'NOT_ASSIGNED',
            otStatusLabel: 'NOT ASSIGNED',
            isEligible: false,
            preShiftOtHours: 0,
            postShiftOtHours: 0,
            totalOtHours: 0,
            roundedOtHours: 0,
            rawOtHours: 0,
            rawOtMinutes: 0,
            eligibleOtMinutes: 0,
            remarks: '',
            otRatePerHour: 0,
            otAmount: 0,
            otMessage: 'OT Not Assigned to this Employee'
        };
    }

    // Rate resolution
    const rateRaw = rawInput.otRatePerHour !== undefined
        ? rawInput.otRatePerHour
        : (rules?.pr_ot_rate_per_hour ?? rules?.otRatePerHour ?? 0);
    const otRatePerHour = isEligible ? (typeof rateRaw === 'string' ? (parseFloat(rateRaw) || 0) : Number(rateRaw || 0)) : 0;

    // If eligible, resolve Pre-Shift OT permission
    const preShiftOtAllowed = rawInput.preShiftOtAllowed !== undefined
        ? rawInput.preShiftOtAllowed
        : (rules?.pr_include_pre_shift_ot ?? rules?.includePreShiftOt);

    const preShiftAllowed = preShiftOtAllowed === true ||
        preShiftOtAllowed === 1 ||
        preShiftOtAllowed === '1' ||
        preShiftOtAllowed === 'YES' ||
        String(preShiftOtAllowed).toUpperCase() === 'YES';

    // 2. Parse Punches
    const inMins = parseTimeToMinutes(checkIn);
    const outMins = parseTimeToMinutes(checkOut);

    // Missing punches or identical single punch (MISSED IN / MISSED OUT): strictly NO OT allowed!
    if (inMins === null || outMins === null || inMins === outMins) {
        return {
            otStatus: 'ASSIGNED_ZERO',
            otStatusLabel: '0.00 hrs',
            isEligible,
            preShiftOtHours: 0,
            postShiftOtHours: 0,
            totalOtHours: 0,
            roundedOtHours: 0,
            rawOtHours: 0,
            rawOtMinutes: 0,
            eligibleOtMinutes: 0,
            remarks: '',
            otRatePerHour,
            otAmount: 0,
            otMessage: !checkIn ? 'Missed Check-in: No OT allowed.' : (outMins === null || inMins === outMins ? 'Missed Check-out: No OT allowed.' : 'Single punch: No OT allowed.')
        };
    }

    // 3. Resolve Shift Timings
    const attDateYmd = formatDateYMD(attendanceDate) || '';
    const isShortDayMatch = Boolean(
        rawInput.isSaturdayHalfDay ??
        (attDateYmd
            ? isDateMatchingShortDay(attDateYmd, shift?.pr_short_days, shift?.pr_is_saturday_short_day)
            : (isSaturdayDate(attendanceDate) && shift?.pr_is_saturday_short_day))
    );

    const shiftStartStr = rawInput.shiftStart ?? ((isShortDayMatch && shift?.pr_saturday_start_time)
        ? shift.pr_saturday_start_time
        : (shift?.pr_start_time || shift?.startTime || null));

    const shiftEndStr = (isShortDayMatch && (rawInput.saturdayShiftEnd || shift?.pr_saturday_end_time))
        ? (rawInput.saturdayShiftEnd || shift.pr_saturday_end_time)
        : (rawInput.shiftEnd ?? (shift?.pr_end_time || shift?.endTime || null));

    const startMins = parseTimeToMinutes(shiftStartStr);
    const endMins = parseTimeToMinutes(shiftEndStr);

    const graceOutMins = Number(rawInput.graceOutMinutes ?? (
        isShortDayMatch && shift?.pr_saturday_grace_out_minutes !== undefined && shift?.pr_saturday_grace_out_minutes !== null
            ? shift.pr_saturday_grace_out_minutes
            : (shift?.pr_grace_out_minutes ?? shift?.graceOutMinutes ?? 0)
    ));

    const limitOverrides = {
        intervalMinutes: rawInput.roundingIntervalMinutes !== undefined ? parseInt(String(rawInput.roundingIntervalMinutes), 10) : undefined,
        minOtMinutes: rawInput.minOtMinutes !== undefined && rawInput.minOtMinutes !== null ? (parseInt(String(rawInput.minOtMinutes), 10) || 0) : undefined,
        maxOtHours: rawInput.maxOtHours !== undefined && rawInput.maxOtHours !== null ? parseFloat(String(rawInput.maxOtHours)) : undefined
    };

    // Fallback if shift timings are not defined
    if (startMins === null || endMins === null) {
        const fullDayH = Number(shift?.pr_full_day_hours ?? shift?.fullDayHours ?? rawInput.fullDayHours ?? 0);
        const workedH = rawInput.workHours !== undefined && rawInput.workHours !== null
            ? Number(rawInput.workHours)
            : Math.max(0, (outMins >= inMins ? outMins - inMins : (1440 + outMins) - inMins) / 60);

        const excessH = fullDayH > 0 ? Math.max(0, Math.round((workedH - fullDayH) * 100) / 100) : 0;

        if (excessH <= 0) {
            return {
                otStatus: 'ASSIGNED_ZERO',
                otStatusLabel: '0.00 hrs',
                isEligible: true,
                preShiftOtHours: 0,
                postShiftOtHours: 0,
                totalOtHours: 0,
                roundedOtHours: 0,
                rawOtHours: 0,
                rawOtMinutes: 0,
                eligibleOtMinutes: 0,
                remarks: '',
                otRatePerHour,
                otAmount: 0,
                otMessage: 'No excess hours worked beyond full day threshold.'
            };
        }

        const totalOtMins = Math.round(excessH * 60);
        const applied = applyOtRuleLimits(totalOtMins, rules, limitOverrides);
        const totalOtHours = applied.eligibleHours;
        const otAmount = (isEligible && otRatePerHour > 0) ? Math.round(totalOtHours * otRatePerHour * 100) / 100 : 0;

        return {
            otStatus: isEligible ? (totalOtHours > 0 ? 'ASSIGNED_HOURS' : 'ASSIGNED_ZERO') : 'NOT_ASSIGNED',
            otStatusLabel: isEligible ? `${totalOtHours.toFixed(2)} hrs` : 'NOT ASSIGNED',
            isEligible,
            preShiftOtHours: 0,
            postShiftOtHours: totalOtHours,
            totalOtHours,
            roundedOtHours: totalOtHours,
            rawOtHours: excessH,
            rawOtMinutes: totalOtMins,
            eligibleOtMinutes: applied.eligibleMinutes,
            remarks: applied.remarks,
            otRatePerHour: isEligible ? otRatePerHour : 0,
            otAmount,
            otMessage: isEligible
                ? (applied.otMessage || `Calculated from excess work hours (${totalOtHours} hrs).`)
                : `${totalOtHours.toFixed(2)} hrs worked (OT payout not assigned in Employee Master)`
        };
    }

    // 4. Full Day Hours & Shift Completion Validation
    const fullDayH = Number(
        (isShortDayMatch && shift?.pr_saturday_full_day_hours)
            ? shift.pr_saturday_full_day_hours
            : (shift?.pr_full_day_hours ?? shift?.fullDayHours ?? rawInput.fullDayHours ?? 0)
    );
    const shiftDurMins = (startMins !== null && endMins !== null)
        ? (endMins >= startMins ? endMins - startMins : (1440 + endMins) - startMins)
        : (fullDayH > 0 ? fullDayH * 60 : 480);
    const requiredHours = fullDayH > 0 ? fullDayH : (shiftDurMins / 60);

    const actualWorkH = rawInput.workHours !== undefined && rawInput.workHours !== null && Number(rawInput.workHours) > 0
        ? Number(rawInput.workHours)
        : Math.max(0, (outMins >= inMins ? outMins - inMins : (1440 + outMins) - inMins) / 60);

    // RULE: Employee MUST complete the full day requirement (workHours >= requiredHours).
    // If workHours < requiredHours (e.g. early exit / under-worked), strictly NO OT is granted!
    if (requiredHours > 0 && actualWorkH < requiredHours) {
        return {
            otStatus: 'ASSIGNED_ZERO',
            otStatusLabel: '0.00 hrs',
            isEligible,
            preShiftOtHours: 0,
            postShiftOtHours: 0,
            totalOtHours: 0,
            roundedOtHours: 0,
            rawOtHours: 0,
            rawOtMinutes: 0,
            eligibleOtMinutes: 0,
            remarks: '',
            otRatePerHour,
            otAmount: 0,
            otMessage: `No OT: Actual work hours (${actualWorkH.toFixed(2)} hrs) did not complete full day requirement (${requiredHours.toFixed(2)} hrs).`
        };
    }

    // 5. Overnight Shift Evaluation
    const explicitNightInput =
        rawInput.isNightShift !== undefined && rawInput.isNightShift !== null
            ? Boolean(rawInput.isNightShift)
            : undefined;
    const shiftNightFlag =
        shift?.pr_is_night_shift !== undefined && shift?.pr_is_night_shift !== null
            ? Boolean(shift.pr_is_night_shift)
            : (shift?.isNightShift !== undefined && shift?.isNightShift !== null
                ? Boolean(shift.isNightShift)
                : undefined);
    const isNightShift =
        explicitNightInput !== undefined
            ? explicitNightInput
            : (!isShortDayMatch && (Boolean(shiftNightFlag) || endMins < startMins));

    let preShiftMins = 0;
    let postShiftMins = 0;

    if (isNightShift && endMins < startMins) {
        // Shift crosses midnight, e.g. 21:00 to 06:00
        const endAbs = 1440 + endMins;
        const nightCutoffMins = Math.floor((startMins + endMins) / 2);
        const inAbs = inMins < nightCutoffMins ? 1440 + inMins : inMins;
        const outAbs = outMins < startMins || outMins < nightCutoffMins ? 1440 + outMins : outMins;

        if (preShiftAllowed && inAbs < startMins) {
            preShiftMins = Math.max(0, startMins - inAbs);
        }
        if (outAbs > (endAbs + graceOutMins)) {
            postShiftMins = Math.max(0, outAbs - endAbs);
        }
    } else {
        if (preShiftAllowed && inMins < startMins) {
            preShiftMins = Math.max(0, startMins - inMins);
        }
        if (outMins > (endMins + graceOutMins)) {
            postShiftMins = Math.max(0, outMins - endMins);
        }
    }

    const totalOtMinutes = preShiftMins + postShiftMins;
    const excessH = fullDayH > 0 ? Math.max(0, Math.round((actualWorkH - fullDayH) * 100) / 100) : undefined;
    const rawCappedMinutes = excessH !== undefined ? Math.min(totalOtMinutes, Math.round(excessH * 60)) : totalOtMinutes;
    const rawOtHours = Math.round((rawCappedMinutes / 60) * 100) / 100;

    const applied = applyOtRuleLimits(totalOtMinutes, rules, {
        ...limitOverrides,
        excessCapHours: excessH
    });

    const preShiftOtHours = Math.round((preShiftMins / 60) * 100) / 100;
    const postShiftOtHours = Math.round((postShiftMins / 60) * 100) / 100;
    const totalOtHours = applied.eligibleHours;

    const otAmount = (otRatePerHour > 0 && totalOtHours > 0)
        ? Math.round(totalOtHours * otRatePerHour * 100) / 100
        : 0;

    if (totalOtHours > 0) {
        return {
            otStatus: 'ASSIGNED_HOURS',
            otStatusLabel: `${totalOtHours.toFixed(2)} hrs`,
            isEligible: true,
            preShiftOtHours,
            postShiftOtHours,
            totalOtHours,
            roundedOtHours: totalOtHours,
            rawOtHours,
            rawOtMinutes: rawCappedMinutes,
            eligibleOtMinutes: applied.eligibleMinutes,
            remarks: applied.remarks,
            otRatePerHour,
            otAmount,
            otMessage: applied.otMessage || (preShiftMins > 0 ? `Pre-Shift: ${(preShiftMins / 60).toFixed(2)}h, Post-Shift: ${(postShiftMins / 60).toFixed(2)}h` : `Post-Shift: ${(postShiftMins / 60).toFixed(2)}h`)
        };
    }

    return {
        otStatus: 'ASSIGNED_ZERO',
        otStatusLabel: '0.00 hrs',
        isEligible: true,
        preShiftOtHours: 0,
        postShiftOtHours: 0,
        totalOtHours: 0,
        roundedOtHours: 0,
        rawOtHours,
        rawOtMinutes: rawCappedMinutes,
        eligibleOtMinutes: 0,
        remarks: applied.remarks,
        otRatePerHour,
        otAmount: 0,
        otMessage: 'Eligible for OT, but no overtime recorded.'
    };
}

export interface DailyAttendanceOTInput {
    date: string;
    status?: string | null;
    checkIn?: string | null;
    checkOut?: string | null;
    workHours?: number | string | null;
    storedOtHours?: number | string | null;
    fullDayHours?: number | string | null;
    attendanceDetail?: string | null;
    shift?: CentralizedShiftPolicy | null;
    resolvedRule: ResolvedOvertimeRuleResult;
}

export interface DailyAttendanceOTResult {
    isAssigned: boolean;
    otStatus: OTAssignmentStatus;
    rawOtHours: number;
    rawOtMinutes: number;
    eligibleOtHours: number;
    eligibleOtMinutes: number;
    ratePerHour: number;
    otAmount: number;
    remarks: string;
    preShiftOtHours: number;
    postShiftOtHours: number;
    otMessage: string;
}

function hasValidPunchTimeStr(val: any): boolean {
    if (!val) return false;
    const s = String(val).trim();
    return Boolean(s && s !== '-' && s !== '00:00:00' && s !== '00:00');
}

/**
 * Unified single-day OT evaluator shared across Attendance Screen, OT Report,
 * and Monthly / Daily / Weekly / Hourly Payroll calculations.
 */
export function evaluateDailyAttendanceOvertime(input: DailyAttendanceOTInput): DailyAttendanceOTResult {
    const {
        date,
        status,
        checkIn,
        checkOut,
        workHours,
        storedOtHours,
        fullDayHours,
        attendanceDetail,
        shift,
        resolvedRule
    } = input;

    const storedParsed = parseOTEntry(storedOtHours);
    const storedMins = storedParsed.hours * 60 + storedParsed.minutes;
    const storedDecimal = Math.round((storedMins / 60) * 100) / 100;
    const detailStr = String(attendanceDetail || '');
    const isManualOverride = detailStr.includes('Manual OT Override');

    if (isManualOverride) {
        const isEligible = resolvedRule.isEligible || storedMins > 0;
        if (!isEligible) {
            return {
                isAssigned: false,
                otStatus: 'NOT_ASSIGNED',
                rawOtHours: 0,
                rawOtMinutes: 0,
                eligibleOtHours: 0,
                eligibleOtMinutes: 0,
                ratePerHour: 0,
                otAmount: 0,
                remarks: '',
                preShiftOtHours: 0,
                postShiftOtHours: 0,
                otMessage: 'OT Not Assigned to this Employee'
            };
        }
        const amt = resolvedRule.ratePerHour > 0 ? Math.round((storedMins / 60) * resolvedRule.ratePerHour * 100) / 100 : 0;
        return {
            isAssigned: true,
            otStatus: storedMins > 0 ? 'ASSIGNED_HOURS' : 'ASSIGNED_ZERO',
            rawOtHours: storedDecimal,
            rawOtMinutes: storedMins,
            eligibleOtHours: storedDecimal,
            eligibleOtMinutes: storedMins,
            ratePerHour: resolvedRule.ratePerHour,
            otAmount: amt,
            remarks: storedMins > 0 ? 'Manual Override' : '',
            preShiftOtHours: 0,
            postShiftOtHours: storedDecimal,
            otMessage: `Manual OT Override (${storedDecimal.toFixed(2)} hrs)`
        };
    }

    if (!resolvedRule.isEligible) {
        return {
            isAssigned: false,
            otStatus: 'NOT_ASSIGNED',
            rawOtHours: 0,
            rawOtMinutes: 0,
            eligibleOtHours: 0,
            eligibleOtMinutes: 0,
            ratePerHour: 0,
            otAmount: 0,
            remarks: '',
            preShiftOtHours: 0,
            postShiftOtHours: 0,
            otMessage: 'OT Not Assigned to this Employee'
        };
    }

    if (resolvedRule.preserveStoredRaw) {
        const amt = resolvedRule.ratePerHour > 0 ? Math.round((storedMins / 60) * resolvedRule.ratePerHour * 100) / 100 : 0;
        return {
            isAssigned: true,
            otStatus: storedMins > 0 ? 'ASSIGNED_HOURS' : 'ASSIGNED_ZERO',
            rawOtHours: storedDecimal,
            rawOtMinutes: storedMins,
            eligibleOtHours: storedDecimal,
            eligibleOtMinutes: storedMins,
            ratePerHour: resolvedRule.ratePerHour,
            otAmount: amt,
            remarks: storedMins > 0 ? 'Valid' : '',
            preShiftOtHours: 0,
            postShiftOtHours: storedDecimal,
            otMessage: storedMins > 0 ? `Historical OT (${storedDecimal.toFixed(2)} hrs)` : 'No overtime recorded.'
        };
    }

    const hasIn = hasValidPunchTimeStr(checkIn);
    const hasOut = hasValidPunchTimeStr(checkOut) && String(checkOut).trim() !== String(checkIn).trim();
    const stUpper = String(status || '').toUpperCase().trim();
    const isSingleOrMissed = (hasIn && !hasOut) || (!hasIn && hasOut) || stUpper.includes('MISSED');

    if (isSingleOrMissed) {
        return {
            isAssigned: true,
            otStatus: 'ASSIGNED_ZERO',
            rawOtHours: 0,
            rawOtMinutes: 0,
            eligibleOtHours: 0,
            eligibleOtMinutes: 0,
            ratePerHour: resolvedRule.ratePerHour,
            otAmount: 0,
            remarks: '',
            preShiftOtHours: 0,
            postShiftOtHours: 0,
            otMessage: 'Missed punch: No OT allowed.'
        };
    }

    // Full punch pair exists -> calculate identically via centralized punch+shift engine
    if (hasIn && hasOut) {
        const fullTarget = parsePositiveNum(fullDayHours);
        const curWorkH = parsePositiveNum(workHours);
        const rule = resolvedRule.rule;
        const preShiftAllowed = rule
            ? (rule.pr_include_pre_shift_ot === 1 || rule.pr_include_pre_shift_ot === true || rule.pr_include_pre_shift_ot === '1')
            : false;

        const otRes = calculateCentralizedOvertime({
            checkIn,
            checkOut,
            workHours: curWorkH > 0 ? curWorkH : undefined,
            otEligible: true,
            otRatePerHour: resolvedRule.ratePerHour,
            attendanceDate: date,
            preShiftOtAllowed: preShiftAllowed,
            fullDayHours: fullTarget,
            shift: shift && (shift.pr_start_time || shift.startTime) && (shift.pr_end_time || shift.endTime) ? shift : null,
            rules: rule
        });

        const eligMins = otRes.eligibleOtMinutes ?? Math.round((otRes.roundedOtHours || 0) * 60);
        const rawMins = otRes.rawOtMinutes ?? Math.round((otRes.rawOtHours ?? otRes.roundedOtHours ?? 0) * 60);
        const eligHours = Math.round((eligMins / 60) * 100) / 100;
        const rawHours = Math.round((rawMins / 60) * 100) / 100;
        const amt = resolvedRule.ratePerHour > 0 ? Math.round((eligMins / 60) * resolvedRule.ratePerHour * 100) / 100 : 0;

        return {
            isAssigned: true,
            otStatus: eligMins > 0 ? 'ASSIGNED_HOURS' : 'ASSIGNED_ZERO',
            rawOtHours: rawHours,
            rawOtMinutes: rawMins,
            eligibleOtHours: eligHours,
            eligibleOtMinutes: eligMins,
            ratePerHour: resolvedRule.ratePerHour,
            otAmount: amt,
            remarks: otRes.remarks || (eligMins > 0 ? 'Valid' : ''),
            preShiftOtHours: otRes.preShiftOtHours,
            postShiftOtHours: otRes.postShiftOtHours,
            otMessage: otRes.otMessage
        };
    }

    // Fallback when no punch timestamps exist (e.g. direct stored/CSV/manual OT entry)
    if (storedMins > 0) {
        const applied = applyOtRuleLimits(storedMins, resolvedRule.rule);
        const amt = resolvedRule.ratePerHour > 0 ? Math.round((applied.eligibleMinutes / 60) * resolvedRule.ratePerHour * 100) / 100 : 0;
        return {
            isAssigned: true,
            otStatus: applied.eligibleMinutes > 0 ? 'ASSIGNED_HOURS' : 'ASSIGNED_ZERO',
            rawOtHours: storedDecimal,
            rawOtMinutes: storedMins,
            eligibleOtHours: applied.eligibleHours,
            eligibleOtMinutes: applied.eligibleMinutes,
            ratePerHour: resolvedRule.ratePerHour,
            otAmount: amt,
            remarks: applied.remarks,
            preShiftOtHours: 0,
            postShiftOtHours: applied.eligibleHours,
            otMessage: applied.otMessage || `OT ${applied.eligibleHours.toFixed(2)} hrs`
        };
    }

    return {
        isAssigned: true,
        otStatus: 'ASSIGNED_ZERO',
        rawOtHours: 0,
        rawOtMinutes: 0,
        eligibleOtHours: 0,
        eligibleOtMinutes: 0,
        ratePerHour: resolvedRule.ratePerHour,
        otAmount: 0,
        remarks: '',
        preShiftOtHours: 0,
        postShiftOtHours: 0,
        otMessage: 'No overtime recorded.'
    };
}

/**
 * -------------------------------------------------------------
 * CENTRALIZED OT SUMMATION & PAYROLL OVERTIME CALCULATOR
 * -------------------------------------------------------------
 */

export interface OTResult {
    totalMinutes: number;
    hours: number;
    minutes: number;
    display: string;
    decimalHours: number;
    otAmount: number;
    formatted?: string;    // e.g. "6:57" (for backwards compatibility)
    formattedHM?: string;  // e.g. "6h 57m" (for backwards compatibility)
}

/**
 * Standard parseOTEntry helper:
 * Converts any OT entry into { hours: number, minutes: number }
 * Supports:
 * - { hours: number, minutes: number }
 * - "H:MM" or "HH:MM" e.g. "0:25", "1:20", "0:08"
 * - Decimal numbers or strings like 0.25 (25 mins), 0.08 (8 mins), 1.20 (1h 20m), 2.30 (2h 30m)
 * - Objects with pr_overtime_hours or otHours
 */
export function formatDateYMD(val: any): string | null {
    if (!val) return null;
    if (typeof val === 'string') {
        const trimmed = val.trim();
        if (trimmed.length >= 10 && /^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
            return trimmed.substring(0, 10);
        }
    }
    if (val instanceof Date && !isNaN(val.getTime())) {
        const y = val.getFullYear();
        const m = String(val.getMonth() + 1).padStart(2, '0');
        const d = String(val.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }
    return null;
}

export function parseOTEntry(entry: any): { hours: number; minutes: number } {
    if (entry === null || entry === undefined || entry === '') {
        return { hours: 0, minutes: 0 };
    }

    if (typeof entry === 'object') {
        if ('hours' in entry && 'minutes' in entry && typeof entry.hours === 'number' && typeof entry.minutes === 'number') {
            return { hours: Math.floor(entry.hours), minutes: Math.floor(entry.minutes) };
        }
        const val = entry.pr_overtime_hours ?? entry.otHours ?? entry.ot_hours ?? entry.hours;
        if (val !== undefined && val !== entry) {
            return parseOTEntry(val);
        }
        return { hours: 0, minutes: 0 };
    }

    if (typeof entry === 'number') {
        if (isNaN(entry) || entry <= 0) return { hours: 0, minutes: 0 };
        const totalMinutes = Math.round(entry * 60);
        return { hours: Math.floor(totalMinutes / 60), minutes: totalMinutes % 60 };
    }

    const str = String(entry).trim();
    if (!str || str === '0' || str === '00:00' || str === '00:00:00') {
        return { hours: 0, minutes: 0 };
    }

    // Support "H:MM" or "HH:MM" format (e.g. "0:25", "1:20", "0:08")
    if (str.includes(':')) {
        const parts = str.split(':');
        const h = parseInt(parts[0], 10) || 0;
        const m = parseInt(parts[1], 10) || 0;
        return { hours: Math.max(0, h), minutes: Math.min(59, Math.max(0, m)) };
    }

    // Decimal hours format (e.g. 0.25 -> 15 mins, 0.5 -> 30 mins, 6.52 -> 6h 31m)
    if (str.includes('.')) {
        const totalM = Math.round(parseFloat(str) * 60);
        return { hours: Math.floor(totalM / 60), minutes: totalM % 60 };
    }

    const intVal = parseInt(str, 10);
    if (!isNaN(intVal) && intVal > 0) {
        return { hours: intVal, minutes: 0 };
    }

    return { hours: 0, minutes: 0 };
}

/**
 * Common Reusable calculateOT Function
 * Standard OT Calculation conforming strictly to Pay+ Specification
 */
export function calculateOT(
    dailyOTEntries: (
        | { hours: number; minutes: number }
        | string
        | number
        | { pr_overtime_hours?: any; otHours?: any; ot_hours?: any }
        | null
        | undefined
    )[],
    perHourOTAmount: number = 0
): OTResult {
    const validRate = typeof perHourOTAmount === 'number' && !isNaN(perHourOTAmount) && perHourOTAmount > 0
        ? perHourOTAmount
        : 0;

    // Convert and add all daily OT entries
    const totalMinutes = (dailyOTEntries || []).reduce<number>((total, rawEntry) => {
        const entry = parseOTEntry(rawEntry);

        if (
            !Number.isInteger(entry.hours) ||
            !Number.isInteger(entry.minutes) ||
            entry.hours < 0 ||
            entry.minutes < 0 ||
            entry.minutes > 59
        ) {
            throw new Error("Invalid OT entry");
        }

        return total + (entry.hours * 60) + entry.minutes;
    }, 0);

    // Convert total minutes into hours and minutes
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;

    // Format OT duration for UI (e.g. "6h 57m")
    const display = `${hours}h ${String(minutes).padStart(2, "0")}m`;

    // Convert total minutes into decimal hours (unrounded for salary calculation)
    const decimalHours = totalMinutes / 60;

    // Calculate final OT salary rounded to 2 decimal places
    const otAmount = Math.round(
        decimalHours * validRate * 100
    ) / 100;

    return {
        totalMinutes,
        hours,
        minutes,
        display,
        decimalHours,
        otAmount,
        formatted: `${hours}:${String(minutes).padStart(2, "0")}`,
        formattedHM: display
    };
}

/**
 * calculateTotalOT:
 * Reusable wrapper that passes entries into calculateOT.
 */
export function calculateTotalOT(
    entries: (string | number | { hours: number; minutes: number } | null | undefined)[]
): OTResult {
    return calculateOT(entries, 0);
}

export const OT_NOT_ASSIGNED_MESSAGE = "OT Not Assigned to this Employee";

export interface PayrollDailyOTBreakdown {
    date: string;
    checkIn: string | null;
    checkOut: string | null;
    workHours: number;
    otHours: number;
    otMinutes: number;
    rawOtHours: number;
    rawOtMinutes: number;
    otRatePerHour: number;
    otAmount: number;
    remarks: string;
    status: string;
    isAssigned: boolean;
}

export interface PayrollOvertimeParams {
    isOtAssigned?: boolean | null;
    pr_ot_applicable?: string | null;
    otRatePerHour?: number | string | null;
    otHours?: number | string | null;
    dailyOtEntries?: Array<any>;
    rules?: any;
    rulesHistory?: OvertimeRuleRecord[] | null;
    empMaster?: {
        pr_ot_applicable?: string | null;
        pr_ot_date?: string | Date | null;
        pr_ot_rate_per_hour?: number | string | null;
        pr_enable_custom_hours_salary?: number | boolean | null;
        pr_full_day_hours?: number | string | null;
        company_full_day_hours?: number | string | null;
    } | null;
    historicalFallbackRate?: number | string | null;
    shiftAssignments?: Array<any> | null;
    fullDayHours?: number | string | null;
    periodEndDate?: string | Date | null;
}

export interface PayrollOvertimeResult {
    isAssigned: boolean;
    ratePerHour: number;
    appliedRates?: number[];
    hasSplitRates?: boolean;
    hours: number;          // Eligible decimal hours for salary calculation
    totalHours: number;     // Total raw decimal hours before capping
    amount: number;         // Total OT amount
    formattedHours: string; // "6:57"
    formattedHM: string;    // "6h 57m"
    displayStatus: string;
    displayHours: string;
    displayAmount: string;
    summaryText: string;
    otMessage: string;
    otCalculationMethod: string;
    notAssignedMessage: string;
    dailyBreakdown?: PayrollDailyOTBreakdown[];
}

function buildNotAssignedPayrollResult(): PayrollOvertimeResult {
    return {
        isAssigned: false,
        ratePerHour: 0,
        appliedRates: [],
        hasSplitRates: false,
        hours: 0,
        totalHours: 0,
        amount: 0,
        formattedHours: "0:00",
        formattedHM: "0m",
        displayStatus: OT_NOT_ASSIGNED_MESSAGE,
        displayHours: "-",
        displayAmount: "-",
        summaryText: OT_NOT_ASSIGNED_MESSAGE,
        otMessage: OT_NOT_ASSIGNED_MESSAGE,
        otCalculationMethod: 'not_assigned',
        notAssignedMessage: OT_NOT_ASSIGNED_MESSAGE,
        dailyBreakdown: []
    };
}

/**
 * Resolves effective full-day hours using the same priority order as the Attendance API:
 * 1. Custom hours employee setting (if pr_enable_custom_hours_salary = 1 and pr_full_day_hours > 0)
 * 2. Company Master pr_full_day_hours
 * 3. Attendance record pr_full_day_hours
 * 4. Employee Master pr_full_day_hours
 * 5. Fallback hours (default 8)
 */
export function resolveEffectiveFullDayHours(options: {
    empMaster?: {
        pr_enable_custom_hours_salary?: number | boolean | null;
        pr_full_day_hours?: number | string | null;
        company_full_day_hours?: number | string | null;
        [key: string]: unknown;
    } | null;
    attendanceRow?: {
        pr_full_day_hours?: number | string | null;
        full_day_hours?: number | string | null;
        [key: string]: unknown;
    } | null;
    companyFullDayHours?: number | string | null;
    fallbackHours?: number | string | null;
}): number {
    const isCustom = Number(options.empMaster?.pr_enable_custom_hours_salary) === 1;
    const empFull = parsePositiveNum(options.empMaster?.pr_full_day_hours);
    const compFull = parsePositiveNum(options.companyFullDayHours ?? options.empMaster?.company_full_day_hours);
    const attFull = parsePositiveNum(options.attendanceRow?.pr_full_day_hours ?? options.attendanceRow?.full_day_hours);
    const fallback = parsePositiveNum(options.fallbackHours);

    if (isCustom && empFull > 0) return empFull;
    if (compFull > 0) return compFull;
    if (attFull > 0) return attFull;
    if (empFull > 0) return empFull;
    return fallback;
}

/**
 * calculatePayrollOvertime:
 * Single centralized payroll overtime calculator used across:
 * Attendance, OT Report, Monthly, Hourly, Daily, Weekly payrolls, and PDF slips.
 */
export function calculatePayrollOvertime(params: PayrollOvertimeParams): PayrollOvertimeResult {
    const rawRate = Number(params.otRatePerHour);
    const validRate = !isNaN(rawRate) && rawRate > 0 ? rawRate : 0;
    const fallbackRate = parsePositiveNum(params.historicalFallbackRate) || validRate;

    // Explicit opt-out toggle (e.g. includeOT === false)
    if (params.isOtAssigned === false) {
        return buildNotAssignedPayrollResult();
    }

    const hasDateAwareInputs = Boolean(params.rulesHistory !== undefined || params.shiftAssignments !== undefined);

    // Date-aware multi-rule daily evaluation path
    if (hasDateAwareInputs && params.dailyOtEntries) {
        const rulesList = params.rulesHistory ?? (params.rules ? [params.rules] : []);
        const empOtApp = params.empMaster?.pr_ot_applicable ?? params.pr_ot_applicable;
        const empOtDate = params.empMaster?.pr_ot_date;
        const empDefaultRate = parsePositiveNum(params.empMaster?.pr_ot_rate_per_hour) || fallbackRate;
        const defaultFullDay = parsePositiveNum(params.fullDayHours);

        const minutesByRate = new Map<number, number>();
        const dailyBreakdown: PayrollDailyOTBreakdown[] = [];
        let eligibleMinutes = 0;
        let rawTotalMinutes = 0;
        let anyEligibleDay = false;
        let anyCapped = false;
        let lastActiveRate = 0;
        let lastMaxOtHours = 0;

        for (const entry of params.dailyOtEntries) {
            const entryDate = formatDateYMD(entry?.pr_attendance_date ?? entry?.date ?? entry?.attendanceDate ?? null);
            if (!entryDate) continue;

            const storedOtVal = entry?.pr_overtime_hours ?? entry?.otHours ?? entry?.ot_hours ?? entry?.hours ?? 0;
            const resolved = resolveEffectiveOvertimeRuleForDate(rulesList, entryDate, {
                empOtApplicable: empOtApp,
                empOtDate,
                storedOtHours: storedOtVal,
                defaultRate: empDefaultRate
            });

            if (resolved.isEligible && (resolved.ratePerHour > 0 || params.pr_ot_applicable === 'YES' || params.isOtAssigned === true)) {
                anyEligibleDay = true;
                if (resolved.ratePerHour > 0) lastActiveRate = resolved.ratePerHour;
            }

            const dayMaxOt = parsePositiveNum(resolved.rule?.pr_max_ot_hours ?? resolved.rule?.maxOtHours);
            if (dayMaxOt > 0) lastMaxOtHours = dayMaxOt;

            const shift = findShiftForDate(params.shiftAssignments, entryDate) || entry?.shift || null;
            const dayFullTarget = resolveEffectiveFullDayHours({
                empMaster: params.empMaster,
                attendanceRow: entry,
                companyFullDayHours: params.empMaster?.company_full_day_hours ?? params.fullDayHours,
                fallbackHours: defaultFullDay
            });

            const evalRes = evaluateDailyAttendanceOvertime({
                date: entryDate,
                status: entry?.pr_status ?? entry?.status ?? null,
                checkIn: entry?.pr_check_in ?? entry?.checkIn ?? null,
                checkOut: entry?.pr_check_out ?? entry?.checkOut ?? null,
                workHours: entry?.pr_work_hours ?? entry?.workHours ?? entry?.work_hours ?? null,
                storedOtHours: storedOtVal,
                fullDayHours: dayFullTarget,
                attendanceDetail: entry?.pr_attendance_detail ?? entry?.attendanceDetail ?? null,
                shift,
                resolvedRule: resolved
            });

            if (!evalRes.isAssigned && evalRes.eligibleOtMinutes <= 0 && evalRes.rawOtMinutes <= 0) {
                continue;
            }

            rawTotalMinutes += evalRes.rawOtMinutes;
            eligibleMinutes += evalRes.eligibleOtMinutes;

            if (evalRes.remarks.includes('Capped at')) {
                anyCapped = true;
            }

            const rateKey = Math.round(evalRes.ratePerHour * 100) / 100;
            minutesByRate.set(rateKey, (minutesByRate.get(rateKey) || 0) + evalRes.eligibleOtMinutes);

            dailyBreakdown.push({
                date: entryDate,
                checkIn: entry?.pr_check_in ?? entry?.checkIn ?? null,
                checkOut: entry?.pr_check_out ?? entry?.checkOut ?? null,
                workHours: parsePositiveNum(entry?.pr_work_hours ?? entry?.workHours ?? entry?.work_hours),
                otHours: evalRes.eligibleOtHours,
                otMinutes: evalRes.eligibleOtMinutes,
                rawOtHours: evalRes.rawOtHours,
                rawOtMinutes: evalRes.rawOtMinutes,
                otRatePerHour: evalRes.ratePerHour,
                otAmount: evalRes.otAmount,
                remarks: evalRes.remarks,
                status: String(entry?.pr_status ?? entry?.status ?? 'PRESENT'),
                isAssigned: evalRes.isAssigned
            });
        }

        // Fallback eligibility check if employee had no attendance entries in range
        if (!anyEligibleDay) {
            const refDate = formatDateYMD(params.periodEndDate) || formatDateYMD(new Date());
            const periodResolved = resolveEffectiveOvertimeRuleForDate(rulesList, refDate, {
                empOtApplicable: empOtApp,
                empOtDate,
                defaultRate: empDefaultRate
            });
            if (periodResolved.isEligible && periodResolved.ratePerHour > 0) {
                anyEligibleDay = true;
                lastActiveRate = periodResolved.ratePerHour;
            }
        }

        const effectiveRate = lastActiveRate || empDefaultRate;
        if (!anyEligibleDay || (effectiveRate <= 0 && minutesByRate.size === 0)) {
            return buildNotAssignedPayrollResult();
        }

        // Exact minute summation grouped per hourly rate to eliminate multi-day rounding drift
        let totalAmountUnrounded = 0;
        for (const [rRate, rMins] of minutesByRate.entries()) {
            if (rRate > 0 && rMins > 0) {
                totalAmountUnrounded += (rMins / 60) * rRate;
            }
        }
        const amount = Math.round(totalAmountUnrounded * 100) / 100;

        // If employee worked OT under multiple rates, compute weighted display rate only if ambiguous, or keep active rate
        const displayRate = effectiveRate > 0 ? effectiveRate : (eligibleMinutes > 0 ? Math.round((amount / (eligibleMinutes / 60)) * 100) / 100 : 0);
        const totalHours = Math.round((rawTotalMinutes / 60) * 100) / 100;
        const eligibleHours = Math.round((eligibleMinutes / 60) * 100) / 100;

        const h = Math.floor(eligibleMinutes / 60);
        const m = eligibleMinutes % 60;
        const formattedHours = `${h}:${String(m).padStart(2, "0")}`;
        const formattedHM = `${h}h ${String(m).padStart(2, "0")}m`;

        let otMessage = '';
        let otCalculationMethod = 'default';
        if (minutesByRate.size > 1 && eligibleHours > 0) {
            otMessage = `Eligible OT: ${formattedHM} (split-period rules applied = ₹${amount.toFixed(2)}).`;
            otCalculationMethod = 'calculated';
        } else if (anyCapped && lastMaxOtHours > 0) {
            otMessage = `OT hours capped at ${lastMaxOtHours}h/day. Total eligible: ${formattedHM} (from ${Math.floor(rawTotalMinutes / 60)}h ${rawTotalMinutes % 60}m total).`;
            otCalculationMethod = 'capped';
        } else if (eligibleHours > 0) {
            otMessage = `Eligible OT: ${formattedHM} (${eligibleHours} hrs @ ₹${displayRate}/hr = ₹${amount.toFixed(2)}).`;
            otCalculationMethod = displayRate > 0 ? 'calculated' : 'zero-rate';
        } else {
            otMessage = 'No eligible overtime recorded.';
            otCalculationMethod = 'zero-hours';
        }

        const appliedRates = Array.from(minutesByRate.keys()).filter(r => r > 0).sort((a, b) => a - b);
        const hasSplitRates = appliedRates.length > 1;

        return {
            isAssigned: true,
            ratePerHour: displayRate,
            appliedRates,
            hasSplitRates,
            hours: eligibleHours,
            totalHours,
            amount,
            formattedHours,
            formattedHM,
            displayStatus: displayRate > 0 ? `₹${displayRate.toFixed(2)}/hr` : "No Rate",
            displayHours: formattedHM,
            displayAmount: `₹${amount.toFixed(2)}`,
            summaryText: otMessage,
            otMessage,
            otCalculationMethod,
            notAssignedMessage: OT_NOT_ASSIGNED_MESSAGE,
            dailyBreakdown
        };
    }

    // Legacy / scalar fallback path (no rulesHistory provided)
    let isAssigned = false;
    if (params.pr_ot_applicable === 'NO') {
        isAssigned = false;
    } else if (params.pr_ot_applicable === 'YES') {
        isAssigned = validRate > 0;
    } else if (params.isOtAssigned === true) {
        isAssigned = validRate > 0;
    } else if (validRate > 0) {
        isAssigned = true;
    }

    if (!isAssigned) {
        return buildNotAssignedPayrollResult();
    }

    const rules = params.rules;
    const intervalRaw = rules?.pr_ot_interval_minutes ?? rules?.intervalMinutes;
    const intervalMinutes = intervalRaw ? parseInt(String(intervalRaw), 10) : 0;

    let minOTMinutes = 0;
    const minOTRaw = rules?.pr_min_working_hours ?? rules?.minWorkingHours;
    if (minOTRaw !== undefined && minOTRaw !== null) {
        const val = parseFloat(String(minOTRaw));
        if (!isNaN(val) && val > 0) minOTMinutes = Math.round(val * 60);
    }

    const maxOTRaw = rules?.pr_max_ot_hours ?? rules?.maxOtHours;
    const maxOTHoursPerDay = maxOTRaw !== undefined && maxOTRaw !== null ? parseFloat(String(maxOTRaw)) : null;

    let eligibleMinutes = 0;
    let rawTotalMinutes = 0;
    let otAmount = 0;

    const ruleEffectiveDate = formatDateYMD(
        rules?.pr_ot_date_str ?? rules?.effectiveFromDate ?? rules?.pr_ot_date ?? rules?.pr_created_at_str ?? rules?.pr_created_at ?? null
    );

    if (params.dailyOtEntries && params.dailyOtEntries.length > 0) {
        const dailyEligibleEntries: { hours: number; minutes: number }[] = [];
        for (const entry of params.dailyOtEntries) {
            const parsed = parseOTEntry(entry);
            const dayRawMins = parsed.hours * 60 + parsed.minutes;
            if (dayRawMins <= 0) continue;

            rawTotalMinutes += dayRawMins;

            let entryDate: string | null = null;
            if (entry && typeof entry === 'object') {
                entryDate = formatDateYMD(entry.pr_attendance_date ?? entry.date ?? entry.attendanceDate ?? null);
            }

            const isBeforeRule = Boolean(ruleEffectiveDate && entryDate && entryDate < ruleEffectiveDate);

            let dayMins = dayRawMins;
            if (!isBeforeRule) {
                if (intervalMinutes > 0) {
                    dayMins = Math.floor(dayMins / intervalMinutes) * intervalMinutes;
                }
                if (minOTMinutes > 0 && dayMins < minOTMinutes) {
                    dayMins = 0;
                } else if (maxOTHoursPerDay !== null && !isNaN(maxOTHoursPerDay) && maxOTHoursPerDay > 0) {
                    dayMins = Math.min(dayMins, Math.round(maxOTHoursPerDay * 60));
                }
            }

            eligibleMinutes += dayMins;
            dailyEligibleEntries.push({
                hours: Math.floor(dayMins / 60),
                minutes: dayMins % 60
            });
        }

        const otCalc = calculateOT(dailyEligibleEntries, validRate);
        eligibleMinutes = otCalc.totalMinutes;
        otAmount = otCalc.otAmount;
    } else {
        const rawH = Number(params.otHours);
        const validH = !isNaN(rawH) && rawH > 0 ? rawH : 0;
        const parsed = parseOTEntry(validH);
        rawTotalMinutes = parsed.hours * 60 + parsed.minutes;
        eligibleMinutes = rawTotalMinutes;
        const otCalc = calculateOT([parsed], validRate);
        otAmount = otCalc.otAmount;
    }

    const totalHours = Math.round((rawTotalMinutes / 60) * 100) / 100;
    const eligibleHours = Math.round((eligibleMinutes / 60) * 100) / 100;
    const amount = otAmount;

    const h = Math.floor(eligibleMinutes / 60);
    const m = eligibleMinutes % 60;
    const formattedHours = `${h}:${String(m).padStart(2, "0")}`;
    const formattedHM = `${h}h ${String(m).padStart(2, "0")}m`;

    let otMessage = '';
    let otCalculationMethod = 'default';
    if (eligibleHours < totalHours && maxOTHoursPerDay !== null && maxOTHoursPerDay > 0) {
        otMessage = `OT hours capped at ${maxOTHoursPerDay}h/day. Total eligible: ${formattedHM} (from ${Math.floor(rawTotalMinutes / 60)}h ${rawTotalMinutes % 60}m total).`;
        otCalculationMethod = 'capped';
    } else if (eligibleHours > 0) {
        otMessage = `Eligible OT: ${formattedHM} (${eligibleHours} hrs @ ₹${validRate}/hr = ₹${amount.toFixed(2)}).`;
        otCalculationMethod = validRate > 0 ? 'calculated' : 'zero-rate';
    } else {
        otMessage = 'No eligible overtime recorded.';
        otCalculationMethod = 'zero-hours';
    }

    return {
        isAssigned: true,
        ratePerHour: validRate,
        appliedRates: validRate > 0 ? [validRate] : [],
        hasSplitRates: false,
        hours: eligibleHours,
        totalHours,
        amount,
        formattedHours,
        formattedHM,
        displayStatus: validRate > 0 ? `₹${validRate.toFixed(2)}/hr` : "No Rate",
        displayHours: formattedHM,
        displayAmount: `₹${amount.toFixed(2)}`,
        summaryText: otMessage,
        otMessage,
        otCalculationMethod,
        notAssignedMessage: OT_NOT_ASSIGNED_MESSAGE
    };
}

// Backwards-compatible alias for calculateOvertime
export const calculateOvertime = calculatePayrollOvertime;

/**
 * Format decimal hours or time strings to human readable "Xh Ym" string
 */
export function formatHoursToHM(hours: number | string | null | undefined): string {
    if (hours === null || hours === undefined || hours === '') return '0m';
    const parsed = parseOTEntry(hours);
    const totalMinutes = parsed.hours * 60 + parsed.minutes;
    if (totalMinutes === 0) return '0m';

    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;

    if (h === 0) return `${m}m`;
    if (m === 0) return `${h}h`;
    return `${h}h ${String(m).padStart(2, "0")}m`;
}

export interface DisplayRowOtInput {
    row: Record<string, unknown>;
    effCheckIn?: string | null;
    effCheckOut?: string | null;
    workedHours?: number;
    effectiveStatus?: string;
}

/**
 * Shared client-side OT hours resolver for Attendance Records and Reports tables,
 * enforcing OT eligibility, full-day completion, manual overrides, and min/max rule limits.
 */
export function computeAttendanceRowOtHours(input: DisplayRowOtInput): number {
    const { row, effCheckIn: inOverride, effCheckOut: outOverride, workedHours, effectiveStatus } = input;
    if (!row) return 0;

    if (row.pr_ot_applicable !== undefined && row.pr_ot_applicable !== null && row.pr_ot_applicable !== 'YES') {
        return 0;
    }

    const effCheckIn = (inOverride ?? row.checkIn) as string | null | undefined;
    const effCheckOut = (outOverride ?? row.checkOut) as string | null | undefined;
    const hasIn = hasValidPunchTimeStr(effCheckIn);
    const hasOut = hasValidPunchTimeStr(effCheckOut) && String(effCheckOut).trim() !== String(effCheckIn).trim();
    const statusStr = String(effectiveStatus || row.status || '').toUpperCase();
    if (!hasIn || !hasOut || statusStr.includes('MISSED')) {
        return 0;
    }

    const fullTarget = parseFloat(String(row.pr_full_day_hours ?? '')) || 0;
    const workedH = workedHours !== undefined ? workedHours : (parseFloat(String(row.workHours ?? '')) || 0);
    const isManualOverride = String(row.attendanceDetail || '').includes('Manual OT Override');
    if (isManualOverride && row.otHours !== undefined && row.otHours !== null && !isNaN(parseFloat(String(row.otHours)))) {
        return parseFloat(String(row.otHours)) || 0;
    }
    if (isManualOverride && row.pr_overtime_hours !== undefined && row.pr_overtime_hours !== null && !isNaN(parseFloat(String(row.pr_overtime_hours)))) {
        return parseFloat(String(row.pr_overtime_hours)) || 0;
    }

    if ((fullTarget > 0 && workedH < fullTarget) || (fullTarget <= 0 && !(row.shiftStart && row.shiftEnd))) {
        return 0;
    }

    const backendWorkH = parseFloat(String(row.workHours ?? 0)) || 0;
    const workHoursRecomputed = workedHours !== undefined && Math.abs(workedH - backendWorkH) > 0.01;
    if (!isManualOverride && !workHoursRecomputed && row.eligibleOtMinutes !== undefined && row.otHours !== undefined && row.otHours !== null && !isNaN(parseFloat(String(row.otHours)))) {
        return parseFloat(String(row.otHours)) || 0;
    }

    const minLimit = (row.pr_min_working_hours !== undefined && row.pr_min_working_hours !== null && row.pr_min_working_hours !== '')
        ? parseFloat(String(row.pr_min_working_hours))
        : 0;
    const maxLimit = (row.pr_max_ot_hours !== undefined && row.pr_max_ot_hours !== null && row.pr_max_ot_hours !== '')
        ? parseFloat(String(row.pr_max_ot_hours))
        : 0;

    const isEmpOtEligible = row.pr_ot_applicable === 'YES';
    const preShiftAllowed = Number(row.pr_include_pre_shift_ot) === 1 || row.pr_include_pre_shift_ot === true || String(row.pr_include_pre_shift_ot).toUpperCase() === 'YES';

    const res = calculateCentralizedOvertime({
        checkIn: effCheckIn,
        checkOut: effCheckOut,
        actualIn: effCheckIn,
        actualOut: effCheckOut,
        attendanceDate: row.date || row.pr_attendance_date,
        otEligible: isEmpOtEligible,
        preShiftOtAllowed: preShiftAllowed,
        fullDayHours: fullTarget > 0 ? fullTarget : undefined,
        shift: (row.shiftStart && row.shiftEnd) ? {
            pr_start_time: row.shiftStart,
            pr_end_time: row.shiftEnd,
            pr_grace_out_minutes: row.shiftGraceOut,
            pr_full_day_hours: fullTarget,
            pr_is_night_shift: row.pr_is_night_shift,
            pr_is_saturday_short_day: row.pr_is_saturday_short_day,
            pr_short_days: row.pr_short_days,
            pr_saturday_start_time: row.pr_saturday_start_time,
            pr_saturday_end_time: row.pr_saturday_end_time,
            pr_saturday_grace_out_minutes: row.pr_saturday_grace_out_minutes,
            pr_saturday_full_day_hours: row.pr_saturday_full_day_hours
        } : null,
        rules: {
            pr_min_working_hours: row.pr_min_working_hours,
            pr_max_ot_hours: row.pr_max_ot_hours,
            pr_ot_interval_minutes: row.pr_ot_interval_minutes,
            pr_include_pre_shift_ot: preShiftAllowed,
            pr_ot_rate_per_hour: row.pr_ot_rate_per_hour
        },
        workHours: workedH
    });

    let calculatedOt = res.roundedOtHours || 0;
    if (minLimit > 0 && calculatedOt < minLimit) {
        return 0;
    }
    if (maxLimit > 0 && calculatedOt > maxLimit) {
        calculatedOt = maxLimit;
    }
    return calculatedOt;
}




