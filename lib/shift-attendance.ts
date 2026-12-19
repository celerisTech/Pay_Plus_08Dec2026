import pool, { RowDataPacket } from '@/lib/db';
import { findApplicableHolidayForEmployee, HolidayMasterLike } from '@/lib/holiday-utils';
import { isDateMatchingShortDay } from '@/lib/shift-days';
import {
    calculateCentralizedOvertime,
    CentralizedOTResult,
    resolveEffectiveOvertimeRuleForDate,
    evaluateDailyAttendanceOvertime,
    OvertimeRuleRecord,
} from '@/lib/centralized-ot-calculator';
import { normalizeDirectionalPunches, RawDirectionalPunch } from '@/lib/punch-normalization';

export { calculateCentralizedOvertime };
export type { CentralizedOTResult };

export interface EmployeeShiftAssignment {
    pr_shift_id: number;
    pr_start_time: string;
    pr_end_time: string;
    pr_regular_start_time?: string;
    pr_regular_end_time?: string;
    pr_regular_break_minutes?: number;
    pr_saturday_start_time?: string;
    pr_saturday_end_time?: string;
    pr_saturday_break_minutes?: number;
    pr_grace_in_minutes: number;
    pr_grace_out_minutes: number;
    pr_shift_grace_in_minutes?: number;
    pr_shift_grace_out_minutes?: number;
    pr_break_minutes: number;
    pr_is_night_shift: boolean;
    pr_rule_grace_in: number;
    pr_rule_grace_out: number;
    pr_min_working_hours: number | null;
    pr_max_ot_hours: number | null;
    pr_ot_interval_minutes: number | null;
    pr_include_pre_shift_ot?: number | boolean;
    pr_ot_rate_per_hour?: number | null;
    pr_ot_applicable?: string | null;
    pr_full_day_hours: number;
    pr_saturday_full_day_hours?: number;
    pr_is_saturday?: boolean;
    pr_is_saturday_short_day?: boolean;
}

export interface CompanyHoliday {
    pr_holiday_id: number;
    pr_company_id: number;
    pr_holiday_name: string;
    pr_holiday_date: string;
    pr_holiday_type: 'PAID' | 'UNPAID';
    pr_applicable_branch: string;
    pr_description?: string;
    pr_is_active: number;
}

/**
 * Fetch company holiday for a specific date if configured
 */
export async function getCompanyHolidayForDate(
    companyId: number,
    attendanceDate: string,
    branchName?: string | null
): Promise<CompanyHoliday | null> {
    try {
        const query = `
            SELECT
                pr_holiday_id,
                pr_company_id,
                pr_holiday_name,
                DATE_FORMAT(pr_holiday_date, '%Y-%m-%d') AS pr_holiday_date,
                pr_holiday_type,
                pr_applicable_branch,
                pr_description,
                pr_is_active
            FROM pr_holiday_master
            WHERE pr_company_id = ?
              AND pr_is_active = 1
              AND pr_holiday_date = ?
        `;
        const [rows] = await pool.query<RowDataPacket[]>(query, [companyId, attendanceDate]);
        if (rows.length === 0) return null;
        const match = findApplicableHolidayForEmployee(
            rows as HolidayMasterLike[],
            attendanceDate,
            branchName
        );
        return (match as CompanyHoliday) || null;
    } catch (err) {
        console.error('Error fetching company holiday for date:', err);
        return null;
    }
}

/**
 * Get employee's shift assignment for a specific date
 * Automatically applies recurring Saturday short-day schedule (09:30 AM to 04:00 PM, 6.0h full-day credit)
 * Uses Shift Master grace periods only (no penalty-rule grace overrides)
 */
export async function getEmployeeShiftForDate(
    employeeId: number,
    attendanceDate: string
): Promise<EmployeeShiftAssignment | null> {
    try {
        let rows: RowDataPacket[] = [];

        // 1. Check for an active temporary shift transfer covering attendanceDate
        try {
            const transferQuery = `
                SELECT 
                    s.pr_shift_id,
                    s.pr_start_time,
                    s.pr_end_time,
                    s.pr_grace_in_minutes,
                    s.pr_grace_out_minutes,
                    s.pr_break_minutes,
                    s.pr_is_night_shift,
                    s.pr_is_saturday_short_day,
                    s.pr_short_days,
                    s.pr_saturday_start_time,
                    s.pr_saturday_end_time,
                    s.pr_saturday_break_minutes,
                    s.pr_saturday_grace_in_minutes,
                    s.pr_saturday_grace_out_minutes,
                    s.pr_saturday_full_day_hours,
                    e.id as emp_db_id,
                    e.pr_employee_id as emp_business_id,
                    e.pr_company_id as emp_company_id,
                    COALESCE(e.pr_ot_applicable, 'NO') as emp_ot_applicable,
                    DATE_FORMAT(e.pr_ot_date, '%Y-%m-%d') as emp_ot_date,
                    c.pr_full_day_hours
                FROM pr_shift_transfer st
                INNER JOIN pr_shift_master s ON st.pr_to_shift_id = s.pr_shift_id
                JOIN pr_employee_master e ON (st.pr_employee_id = e.id OR st.pr_employee_id = e.pr_employee_id)
                LEFT JOIN pr_company_master c ON e.pr_company_id = c.pr_company_id
                WHERE (e.id = ? OR e.pr_employee_id = ? OR e.pr_employee_code = ?)
                AND st.pr_status = 'active'
                AND s.pr_is_active = 1
                AND ? BETWEEN st.pr_from_date AND st.pr_to_date
                ORDER BY st.pr_transfer_id DESC
                LIMIT 1
            `;
            const [transferRows] = await pool.query<RowDataPacket[]>(transferQuery, [
                employeeId,
                employeeId,
                String(employeeId),
                attendanceDate,
            ]);
            if (transferRows.length > 0) {
                rows = transferRows;
            }
        } catch {
            // Ignore if pr_shift_transfer table does not exist yet
        }

        const query = `
            SELECT 
                s.pr_shift_id,
                s.pr_start_time,
                s.pr_end_time,
                s.pr_grace_in_minutes,
                s.pr_grace_out_minutes,
                s.pr_break_minutes,
                s.pr_is_night_shift,
                s.pr_is_saturday_short_day,
                s.pr_short_days,
                s.pr_saturday_start_time,
                s.pr_saturday_end_time,
                s.pr_saturday_break_minutes,
                s.pr_saturday_grace_in_minutes,
                s.pr_saturday_grace_out_minutes,
                s.pr_saturday_full_day_hours,
                e.id as emp_db_id,
                e.pr_employee_id as emp_business_id,
                e.pr_company_id as emp_company_id,
                COALESCE(e.pr_ot_applicable, 'NO') as emp_ot_applicable,
                DATE_FORMAT(e.pr_ot_date, '%Y-%m-%d') as emp_ot_date,
                c.pr_full_day_hours
            FROM pr_shift_assignment sa
            INNER JOIN pr_shift_master s ON sa.pr_shift_id = s.pr_shift_id
            JOIN pr_employee_master e ON (sa.pr_employee_id = e.id OR sa.pr_employee_id = e.pr_employee_id)
            LEFT JOIN pr_company_master c ON e.pr_company_id = c.pr_company_id
            WHERE (e.id = ? OR e.pr_employee_id = ? OR e.pr_employee_code = ?)
            AND sa.pr_is_active = 1
            AND s.pr_is_active = 1
            AND ? BETWEEN sa.pr_from_date AND sa.pr_to_date
            ORDER BY sa.pr_from_date DESC
            LIMIT 1
        `;

        if (rows.length === 0) {
            try {
                const [result] = await pool.query<RowDataPacket[]>(query, [employeeId, employeeId, String(employeeId), attendanceDate]);
                rows = result;
            } catch (err: any) {
            if (err?.code === 'ER_BAD_FIELD_ERROR' || err?.errno === 1054) {
                // Fallback query without optional Saturday columns if table schema doesn't have them
                const fallbackQuery = `
                    SELECT 
                        s.pr_shift_id,
                        s.pr_start_time,
                        s.pr_end_time,
                        s.pr_grace_in_minutes,
                        s.pr_grace_out_minutes,
                        s.pr_break_minutes,
                        s.pr_is_night_shift,
                        e.id as emp_db_id,
                        e.pr_employee_id as emp_business_id,
                        e.pr_company_id as emp_company_id,
                        COALESCE(e.pr_ot_applicable, 'NO') as emp_ot_applicable,
                        DATE_FORMAT(e.pr_ot_date, '%Y-%m-%d') as emp_ot_date,
                        c.pr_full_day_hours
                    FROM pr_shift_assignment sa
                    INNER JOIN pr_shift_master s ON sa.pr_shift_id = s.pr_shift_id
                    JOIN pr_employee_master e ON (sa.pr_employee_id = e.id OR sa.pr_employee_id = e.pr_employee_id)
                    LEFT JOIN pr_company_master c ON e.pr_company_id = c.pr_company_id
                    WHERE (e.id = ? OR e.pr_employee_id = ? OR e.pr_employee_code = ?)
                    AND sa.pr_is_active = 1
                    AND s.pr_is_active = 1
                    AND ? BETWEEN sa.pr_from_date AND sa.pr_to_date
                    ORDER BY sa.pr_from_date DESC
                    LIMIT 1
                `;
                const [result] = await pool.query<RowDataPacket[]>(fallbackQuery, [employeeId, employeeId, String(employeeId), attendanceDate]);
                rows = result;
            } else {
                throw err;
            }
        }
        }

        if (rows.length === 0) return null;

        const row = rows[0];

        // Resolve date-aware overtime rule for this employee on attendanceDate
        const cleanDateStr = String(attendanceDate).split('T')[0].split(' ')[0];
        let otRuleRows: RowDataPacket[] = [];
        try {
            const [empRules] = await pool.query<RowDataPacket[]>(
                `SELECT *,
                        DATE_FORMAT(pr_ot_date, '%Y-%m-%d') as pr_ot_date_str,
                        DATE_FORMAT(pr_created_at, '%Y-%m-%d') as pr_created_at_str
                 FROM pr_overtime_rules
                 WHERE pr_attendance_id IS NULL
                   AND (pr_employee_id = ? OR pr_employee_id = ?)
                 ORDER BY CASE WHEN pr_ot_date IS NOT NULL THEN 0 ELSE 1 END ASC, COALESCE(DATE(pr_ot_date), DATE(pr_created_at)) DESC, pr_ot_rule_id DESC`,
                [row.emp_db_id, row.emp_business_id]
            );
            otRuleRows = empRules;
            if (row.emp_company_id) {
                const [compRules] = await pool.query<RowDataPacket[]>(
                    `SELECT *,
                            DATE_FORMAT(pr_ot_date, '%Y-%m-%d') as pr_ot_date_str,
                            DATE_FORMAT(pr_created_at, '%Y-%m-%d') as pr_created_at_str
                     FROM pr_overtime_rules
                     WHERE pr_attendance_id IS NULL
                       AND pr_company_id = ? AND pr_employee_id IS NULL
                     ORDER BY CASE WHEN pr_ot_date IS NOT NULL THEN 0 ELSE 1 END ASC, COALESCE(DATE(pr_ot_date), DATE(pr_created_at)) DESC, pr_ot_rule_id DESC`,
                    [row.emp_company_id]
                );
                otRuleRows = [...(empRules as any[]), ...(compRules as any[])];
            }
        } catch (_) {}

        const resolvedOt = resolveEffectiveOvertimeRuleForDate(otRuleRows as OvertimeRuleRecord[], cleanDateStr, {
            empOtApplicable: row.emp_ot_applicable,
            empOtDate: row.emp_ot_date,
        });
        const parsedDate = new Date(`${cleanDateStr}T12:00:00Z`);
        const isSaturday = parsedDate.getUTCDay() === 6;
        const isSaturdayShortDay = isDateMatchingShortDay(cleanDateStr, row.pr_short_days, row.pr_is_saturday_short_day);

        const regularStartTime = row.pr_start_time || '09:30';
        const regularEndTime = row.pr_end_time || '18:30';
        const satStartTime = isSaturdayShortDay ? (row.pr_saturday_start_time || regularStartTime) : regularStartTime;
        const satEndTime = isSaturdayShortDay ? (row.pr_saturday_end_time || '16:00') : regularEndTime;

        const startTime = isSaturdayShortDay ? satStartTime : regularStartTime;
        const endTime = isSaturdayShortDay ? satEndTime : regularEndTime;

        const regularBreakMinutes = row.pr_break_minutes !== null && row.pr_break_minutes !== undefined ? row.pr_break_minutes : 0;
        const satBreakMinutes = row.pr_saturday_break_minutes !== null && row.pr_saturday_break_minutes !== undefined ? row.pr_saturday_break_minutes : 30;

        const breakMinutes = isSaturdayShortDay ? satBreakMinutes : regularBreakMinutes;

        const baseGraceIn = isSaturdayShortDay && row.pr_saturday_grace_in_minutes !== null && row.pr_saturday_grace_in_minutes !== undefined
            ? row.pr_saturday_grace_in_minutes
            : (row.pr_grace_in_minutes || 0);
        const baseGraceOut = isSaturdayShortDay && row.pr_saturday_grace_out_minutes !== null && row.pr_saturday_grace_out_minutes !== undefined
            ? row.pr_saturday_grace_out_minutes
            : (row.pr_grace_out_minutes || 0);

        // Use Shift Master grace periods only (Late Penalty Rule grace removed)
        const graceIn = baseGraceIn;
        const graceOut = baseGraceOut;

        // Saturday full-day credit threshold defaults to 6.0 hours (09:30 to 16:00 less 30m break)
        const saturdayFullDayHours = row.pr_saturday_full_day_hours !== null && row.pr_saturday_full_day_hours !== undefined 
            ? parseFloat(row.pr_saturday_full_day_hours) 
            : 6.0;

        const fullDayHours = isSaturdayShortDay
            ? saturdayFullDayHours
            : (row.pr_full_day_hours !== null && row.pr_full_day_hours !== undefined ? parseFloat(row.pr_full_day_hours) : 0);

        return {
            pr_shift_id: row.pr_shift_id,
            pr_start_time: startTime,
            pr_end_time: endTime,
            pr_regular_start_time: regularStartTime,
            pr_regular_end_time: regularEndTime,
            pr_regular_break_minutes: regularBreakMinutes,
            pr_saturday_start_time: satStartTime,
            pr_saturday_end_time: satEndTime,
            pr_saturday_break_minutes: satBreakMinutes,
            pr_grace_in_minutes: graceIn,
            pr_grace_out_minutes: graceOut,
            pr_shift_grace_in_minutes: baseGraceIn,
            pr_shift_grace_out_minutes: baseGraceOut,
            pr_break_minutes: breakMinutes,
            pr_is_night_shift: row.pr_is_night_shift === 1 && !isSaturdayShortDay,
            pr_rule_grace_in: 0,
            pr_rule_grace_out: 0,
            pr_min_working_hours: resolvedOt.rule?.pr_min_working_hours != null && resolvedOt.rule?.pr_min_working_hours !== '' ? Number(resolvedOt.rule.pr_min_working_hours) : null,
            pr_max_ot_hours: resolvedOt.rule?.pr_max_ot_hours != null && resolvedOt.rule?.pr_max_ot_hours !== '' ? Number(resolvedOt.rule.pr_max_ot_hours) : null,
            pr_ot_interval_minutes: resolvedOt.rule?.pr_ot_interval_minutes != null && resolvedOt.rule?.pr_ot_interval_minutes !== '' ? Number(resolvedOt.rule.pr_ot_interval_minutes) : null,
            pr_include_pre_shift_ot: (resolvedOt.rule?.pr_include_pre_shift_ot === 1 || resolvedOt.rule?.pr_include_pre_shift_ot === true || resolvedOt.rule?.pr_include_pre_shift_ot === '1') ? 1 : 0,
            pr_ot_rate_per_hour: resolvedOt.ratePerHour,
            pr_ot_applicable: resolvedOt.isEligible ? 'YES' : 'NO',
            pr_full_day_hours: fullDayHours,
            pr_saturday_full_day_hours: saturdayFullDayHours,
            pr_is_saturday: isSaturday,
            pr_is_saturday_short_day: isSaturdayShortDay
        };
    } catch (error) {
        console.error('Error fetching employee shift for date:', error);
        throw error;
    }
}

/**
 * Convert time string back to minutes since midnight
 */
export function timeToMinutes(timeStr: string): number {
    if (!timeStr) return 0;
    const parts = timeStr.split(':');
    const hours = parseInt(parts[0]) || 0;
    const minutes = parseInt(parts[1]) || 0;
    return hours * 60 + minutes;
}

export interface ShiftTimingLike {
    pr_start_time?: string | null;
    pr_end_time?: string | null;
    pr_regular_end_time?: string | null;
    pr_break_minutes?: number | null;
    pr_grace_in_minutes?: number | null;
    pr_grace_out_minutes?: number | null;
    pr_shift_grace_in_minutes?: number | null;
    pr_shift_grace_out_minutes?: number | null;
    pr_is_night_shift?: boolean | number | null;
    pr_is_saturday_short_day?: boolean | number | null;
}

/** Returns true when a shift explicitly flags night shift or crosses midnight. */
export function isShiftNightShift(shift: ShiftTimingLike | null | undefined): boolean {
    if (!shift) return false;
    if (Boolean(shift.pr_is_night_shift)) return true;
    if (shift.pr_start_time && shift.pr_end_time) {
        return timeToMinutes(shift.pr_end_time) < timeToMinutes(shift.pr_start_time);
    }
    return false;
}

/**
 * Returns the midpoint cutoff minute (0-1439) partitioning previous-night check-outs
 * (< cutoff, dayOffset=1) from current-night check-ins (>= cutoff, dayOffset=0).
 * Returns null for non-night shifts.
 */
export function getShiftNightCutoffMinutes(shift: ShiftTimingLike | null | undefined): number | null {
    if (!isShiftNightShift(shift)) return null;
    if (shift?.pr_start_time && shift?.pr_end_time) {
        const sM = timeToMinutes(shift.pr_start_time);
        const eM = timeToMinutes(shift.pr_end_time);
        if (eM < sM) {
            return Math.floor((sM + eM) / 2);
        }
    }
    return 720;
}

/** Calculates shift duration in hours, wrapping across midnight for night shifts. */
export function getShiftDurationHours(
    shift: ShiftTimingLike | null | undefined,
    options: { useRegularEnd?: boolean; subtractBreak?: boolean } = {}
): number {
    if (!shift?.pr_start_time) return 0;
    const endTimeStr =
        options.useRegularEnd && shift.pr_is_saturday_short_day && shift.pr_regular_end_time
            ? shift.pr_regular_end_time
            : shift.pr_end_time;
    if (!endTimeStr) return 0;

    const sM = timeToMinutes(shift.pr_start_time);
    let eM = timeToMinutes(endTimeStr);
    if (eM < sM || Boolean(shift.pr_is_night_shift)) {
        if (eM < sM || (Boolean(shift.pr_is_night_shift) && eM === sM)) {
            eM += 1440;
        }
    }
    let hours = Math.max(0, (eM - sM) / 60);
    if (options.subtractBreak && shift.pr_break_minutes) {
        hours = Math.max(0, hours - (Number(shift.pr_break_minutes) || 0) / 60);
    }
    return hours;
}

/** Calculates permission duration in hours, wrapping across midnight when toTime < fromTime. */
export function getPermissionDurationHours(
    fromTime: string | null | undefined,
    toTime: string | null | undefined
): number {
    if (!fromTime || !toTime) return 0;
    const t1 = timeToMinutes(fromTime);
    let t2 = timeToMinutes(toTime);
    if (t2 < t1) t2 += 1440;
    return Math.max(0, (t2 - t1) / 60);
}

/** Evaluates late and early-exit permission waivers cleanly across midnight for night shifts. */
export function evaluatePermissionWaiver(params: {
    checkInTime?: string | null;
    checkOutTime?: string | null;
    permFromTime?: string | null;
    permToTime?: string | null;
    shift?: ShiftTimingLike | null;
    isLateOrPenalty: boolean;
    isEarlyOrPenalty: boolean;
    strictBoundary?: boolean;
}): { lateWaived: boolean; lateExceededPermission: boolean; earlyWaived: boolean } {
    const {
        checkInTime,
        checkOutTime,
        permFromTime,
        permToTime,
        shift,
        isLateOrPenalty,
        isEarlyOrPenalty,
        strictBoundary = false,
    } = params;

    if (!permFromTime || !permToTime) {
        return { lateWaived: false, lateExceededPermission: false, earlyWaived: false };
    }

    const cutoffMins = getShiftNightCutoffMinutes(shift);
    const isNight = cutoffMins !== null;
    const toAbs = (mins: number) => (isNight && mins < cutoffMins ? mins + 1440 : mins);

    const permStartAbs = toAbs(timeToMinutes(permFromTime));
    let permEndAbs = toAbs(timeToMinutes(permToTime));
    if (permEndAbs < permStartAbs) permEndAbs += 1440;

    const shiftStartAbs = shift?.pr_start_time ? toAbs(timeToMinutes(shift.pr_start_time)) : null;
    let shiftEndAbs = shift?.pr_end_time ? toAbs(timeToMinutes(shift.pr_end_time)) : null;
    if (shiftStartAbs !== null && shiftEndAbs !== null && shiftEndAbs < shiftStartAbs) {
        shiftEndAbs += 1440;
    }

    const graceIn = shift?.pr_shift_grace_in_minutes ?? shift?.pr_grace_in_minutes ?? 0;
    const graceOut = shift?.pr_shift_grace_out_minutes ?? shift?.pr_grace_out_minutes ?? 0;

    let lateWaived = false;
    let lateExceededPermission = false;
    if (isLateOrPenalty && checkInTime) {
        const inAbs = toAbs(timeToMinutes(checkInTime));
        const withinBoundary =
            !strictBoundary || shiftStartAbs === null || permStartAbs <= shiftStartAbs + graceIn;
        if (withinBoundary && inAbs >= permStartAbs && inAbs <= permEndAbs + graceIn) {
            lateWaived = true;
        } else {
            lateExceededPermission = true;
        }
    }

    let earlyWaived = false;
    if (isEarlyOrPenalty && checkOutTime) {
        const outAbs = toAbs(timeToMinutes(checkOutTime));
        if (strictBoundary) {
            const matchesShiftEnd = shiftEndAbs === null || permEndAbs >= shiftEndAbs - graceOut;
            if (outAbs <= permEndAbs && outAbs >= permStartAbs - graceOut && matchesShiftEnd) {
                earlyWaived = true;
            }
        } else if (outAbs >= permStartAbs) {
            earlyWaived = true;
        }
    }

    return { lateWaived, lateExceededPermission, earlyWaived };
}

export interface ShiftScheduleRowLike extends ShiftTimingLike {
    pr_short_days?: string | null;
    pr_saturday_start_time?: string | null;
    pr_saturday_end_time?: string | null;
}

/** Shifts a YYYY-MM-DD calendar date by deltaDays without local-timezone drift. */
export function shiftYMD(dateStr: string, deltaDays: number): string {
    const clean = String(dateStr || '').split('T')[0].split(' ')[0].trim();
    const parts = clean.split('-').map(Number);
    if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return clean;
    const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + deltaDays));
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

/** Normalizes a shift assignment row for a specific date (resolving short-day overrides). */
export function toEffectiveShiftTiming(
    shift: ShiftScheduleRowLike | null | undefined,
    dateStr: string
): ShiftTimingLike | null {
    if (!shift) return null;
    const isShortDay =
        shift.pr_is_saturday_short_day !== 0 &&
        isDateMatchingShortDay(dateStr, shift.pr_short_days, shift.pr_is_saturday_short_day);
    return {
        ...shift,
        pr_start_time: isShortDay ? (shift.pr_saturday_start_time || shift.pr_start_time) : shift.pr_start_time,
        pr_end_time: isShortDay ? (shift.pr_saturday_end_time || shift.pr_end_time) : shift.pr_end_time,
        pr_is_night_shift: Boolean(shift.pr_is_night_shift) && !isShortDay,
        pr_is_saturday_short_day: isShortDay,
    };
}

/**
 * Resolves whether an early-morning biometric punch belongs to the previous calendar date's
 * overnight night shift (`dayOffset = 1`) or the punch's own calendar date (`dayOffset = 0`).
 */
export function resolveBiometricPunchLogicalShift(params: {
    punchDate: string;
    punchTime: string;
    getShiftForDate: (dateStr: string) => ShiftScheduleRowLike | null | undefined;
}): { attendanceDate: string; dayOffset: number; isSpilloverFromPrevNight: boolean } {
    const { punchDate, punchTime, getShiftForDate } = params;
    const prevDate = shiftYMD(punchDate, -1);
    const prevRawShift = getShiftForDate(prevDate);
    const prevShift = toEffectiveShiftTiming(prevRawShift, prevDate);
    const prevCutoff = getShiftNightCutoffMinutes(prevShift);

    if (prevCutoff === null) {
        return { attendanceDate: punchDate, dayOffset: 0, isSpilloverFromPrevNight: false };
    }

    const currShift = toEffectiveShiftTiming(getShiftForDate(punchDate), punchDate);
    const currCutoff = getShiftNightCutoffMinutes(currShift);
    let effectiveCutoff = prevCutoff;
    if (currCutoff === null && currShift?.pr_start_time && prevShift?.pr_end_time) {
        const prevEndM = timeToMinutes(prevShift.pr_end_time);
        const currStartM = timeToMinutes(currShift.pr_start_time);
        if (currStartM > prevEndM) {
            effectiveCutoff = Math.min(prevCutoff, Math.floor((prevEndM + currStartM) / 2));
        }
    }

    const punchMins = timeToMinutes(punchTime);
    if (punchMins < effectiveCutoff) {
        return { attendanceDate: prevDate, dayOffset: 1, isSpilloverFromPrevNight: true };
    }
    return { attendanceDate: punchDate, dayOffset: 0, isSpilloverFromPrevNight: false };
}

/**
 * Format decimal hours to human readable string (e.g. 3.5 -> "3h 30m")
 */
export function formatHoursToHM(hours: number): string {
    const totalMinutes = Math.round(hours * 60);
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;

    if (h === 0 && m === 0) return '0';
    if (h === 0) return `${m}m`;
    if (m === 0) return `${h}h`;
    return `${h}h ${m}m`;
}

/**
 * Format 24-hour time string (HH:MM or HH:MM:SS) to 12-hour AM/PM format (e.g. 09:30 AM, 06:30 PM)
 */
export function formatTimeTo12Hour(timeStr: string | null | undefined): string {
    if (!timeStr) return '';
    const parts = timeStr.split(':');
    if (parts.length < 2) return timeStr;
    let hours = parseInt(parts[0], 10);
    const minutes = parts[1];
    if (isNaN(hours)) return timeStr;
    const ampm = hours >= 12 ? 'PM' : 'AM';
    hours = hours % 12;
    hours = hours ? hours : 12;
    const strHours = hours < 10 ? `0${hours}` : hours.toString();
    return `${strHours}:${minutes} ${ampm}`;
}

/**
 * Check if both check-in and check-out fall within the shift's Grace In / Grace Out window
 * (using Shift Master grace only, independent of company late-penalty rules).
 */
export function isWithinShiftGraceWindow(
    checkInTime: string | null | undefined,
    checkOutTime: string | null | undefined,
    startTime: string,
    endTime: string,
    shiftGraceInMinutes: number,
    shiftGraceOutMinutes: number,
    isNightShift: boolean = false
): boolean {
    if (!checkInTime || !checkOutTime) return false;
    if (shiftGraceInMinutes <= 0 && shiftGraceOutMinutes <= 0) return false;

    const startMins = timeToMinutes(startTime);
    let endMins = timeToMinutes(endTime);
    const crossesMidnight = endMins < startMins;
    const night = isNightShift || crossesMidnight;
    if (crossesMidnight) {
        endMins += 1440;
    }

    const shiftSpan = endMins - startMins;
    if (shiftSpan <= 0 || shiftGraceInMinutes + shiftGraceOutMinutes >= shiftSpan) {
        return false;
    }

    const inMins = timeToMinutes(checkInTime);
    const outMins = timeToMinutes(checkOutTime);

    let inOnTimeOrGrace = false;
    if (night) {
        let diff = inMins - startMins;
        if (diff < -720) diff += 1440;
        else if (diff > 720) diff -= 1440;
        inOnTimeOrGrace = diff <= shiftGraceInMinutes;
    } else {
        inOnTimeOrGrace = inMins <= startMins + shiftGraceInMinutes;
    }

    let outOnTimeOrGrace = false;
    if (night && endMins > 1440) {
        const outAbs = outMins < startMins ? 1440 + outMins : outMins;
        outOnTimeOrGrace = outAbs >= endMins - shiftGraceOutMinutes;
    } else {
        outOnTimeOrGrace = outMins >= endMins - shiftGraceOutMinutes;
    }

    return inOnTimeOrGrace && outOnTimeOrGrace;
}

/**
 * Determine attendance status based on shift times and check-in/check-out
 * PROFESSIONAL RULE: 
 * - PRESENT: Worked >= 100% of shift duration
 * - HALF_DAY: Worked >= 50% of shift duration
 * - ABSENT: Worked < 50% of shift
 */
export function determineAttendanceStatus(
    checkInTime: string | null,
    checkOutTime: string | null,
    shift: EmployeeShiftAssignment,
    fullDayHoursThreshold: number = 0,
    actualWorkHours?: number,
    penaltyDays: number = 0,
    attendanceDate?: string,
    leaveDuration?: string,
    isPaidLeave: boolean = false,
    customRules?: {
        enableCustomHours?: boolean;
        moreThanHalfDayHours?: number;
        minWorkHours?: number;
        intervalMinutes?: number;
        autoHalfDay?: boolean;
    },
    permissionHours: number = 0
): { status: 'PRESENT' | 'ABSENT' | 'HALF_DAY', isLate: boolean, isEarlyExit: boolean, isPenaltyLate: boolean, isPenaltyEarly: boolean } {
    if (!checkInTime) {
        if (checkOutTime) {
            // Only Check-out present (missed check-in punch) -> cannot be marked PRESENT without an IN punch
            return { status: 'ABSENT', isLate: false, isEarlyExit: false, isPenaltyLate: false, isPenaltyEarly: false };
        }
        return { status: 'ABSENT', isLate: false, isEarlyExit: false, isPenaltyLate: false, isPenaltyEarly: false };
    }

    const originalStartMins = timeToMinutes(shift.pr_start_time);
    let originalEndMins = timeToMinutes(shift.pr_end_time);

    // Dynamic determination if shift crosses midnight
    const crossesMidnight = originalEndMins < originalStartMins;
    const isNightShift = shift.pr_is_night_shift || crossesMidnight;

    if (crossesMidnight) {
        originalEndMins += 1440;
    }

    let startMins = originalStartMins;
    let endMins = originalEndMins;
    const shiftDuration = endMins - startMins;

    if (leaveDuration === 'Morning Half') {
        startMins += shiftDuration / 2;
    } else if (leaveDuration === 'Evening Half') {
        endMins -= shiftDuration / 2;
    }

    // Allowed Grace Periods (Shift Master Grace only):
    const totalGraceIn = shift.pr_shift_grace_in_minutes ?? shift.pr_grace_in_minutes ?? 0;
    const totalGraceOut = shift.pr_shift_grace_out_minutes ?? shift.pr_grace_out_minutes ?? 0;

    let isLate = false;
    let isEarlyExit = false;

    const checkInMins = timeToMinutes(checkInTime);

    // Determine Late
    if (isNightShift) {
        let diff = checkInMins - startMins;
        if (diff < -720) diff += 1440;
        else if (diff > 720) diff -= 1440;

        if (diff > totalGraceIn) isLate = true;
    } else {
        if (checkInMins > (startMins + totalGraceIn)) isLate = true;
    }

    if (!checkOutTime) {
        if (checkInTime) {
            // Only Check-in present (missed check-out punch)
            let elapsedHours = 24;
            if (attendanceDate) {
                const punchTime = checkInTime.includes(' ') ? checkInTime.split(' ')[1] : checkInTime;
                const parts = punchTime.split(':');
                const formattedTime = parts.length === 2 ? `${punchTime}:00` : punchTime;
                const punchDateObj = new Date(`${attendanceDate}T${formattedTime || '00:00:00'}`);
                if (!isNaN(punchDateObj.getTime())) {
                    elapsedHours = (Date.now() - punchDateObj.getTime()) / (1000 * 60 * 60);
                }
            }
            if (elapsedHours >= 24) {
                return { status: 'ABSENT', isLate: false, isEarlyExit: false, isPenaltyLate: false, isPenaltyEarly: false };
            }
            return { status: 'PRESENT', isLate, isEarlyExit: false, isPenaltyLate: isLate, isPenaltyEarly: false };
        }
        return { status: 'ABSENT', isLate: false, isEarlyExit: false, isPenaltyLate: false, isPenaltyEarly: false };
    }

    const outMins = timeToMinutes(checkOutTime);

    // Determine Early Exit
    if (isNightShift && endMins > 1440) {
        const outAbs = outMins < startMins ? 1440 + outMins : outMins;
        if (outAbs < (endMins - totalGraceOut)) isEarlyExit = true;
    } else {
        if (outMins < (endMins - totalGraceOut)) isEarlyExit = true;
    }

    const isPenaltyLate = isLate;
    const isPenaltyEarly = isEarlyExit;

    // Shift Duration calculation (subtracting break minutes)
    const breakHours = (shift?.pr_break_minutes || 0) / 60;
    const shiftHours = Math.max(0, ((endMins - startMins) / 60) - breakHours);
    const targetHours = fullDayHoursThreshold > 0 ? fullDayHoursThreshold : shiftHours;

    const workHours = actualWorkHours !== undefined
        ? actualWorkHours
        : calculateWorkHours(checkInTime, checkOutTime, shift);

    let status: 'PRESENT' | 'ABSENT' | 'HALF_DAY' = 'PRESENT';

    // 1. Determine status by duration (or Employee Custom Total Hours with Incremental Step Interval)
    if (customRules?.enableCustomHours && checkInTime && checkOutTime) {
        const inMinsCustom = timeToMinutes(checkInTime);
        let outMinsCustom = timeToMinutes(checkOutTime);
        if (outMinsCustom < inMinsCustom) outMinsCustom += 1440;
        const rawMins = Math.max(0, outMinsCustom - inMinsCustom);
        const minWorkMins = (customRules.minWorkHours && customRules.minWorkHours > 0)
            ? (customRules.minWorkHours * 60)
            : 60; // Initial Minimum Work Hours threshold (e.g. 1 hour)
        const stepIntervalMins = customRules.intervalMinutes || 0; // Incremental step after min hours (e.g. every 15/30/60 mins)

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

        const netHours = (calculatedMins / 60) + (permissionHours || 0);
        const fullThresh = targetHours > 0 ? targetHours : 0;
        const halfThresh = fullThresh / 2.0;

        if (fullThresh <= 0) {
            status = 'ABSENT';
        } else if (netHours >= fullThresh) {
            status = 'PRESENT';
        } else if (netHours >= halfThresh) {
            status = 'HALF_DAY';
        } else {
            status = 'ABSENT';
        }
    } else {
        const fullThresh = targetHours > 0 ? targetHours : 0;
        const halfThresh = fullThresh / 2.0; // Half Day is strictly company working hours / 2
        // Callers that pass actualWorkHours already include approved permission/half-day leave hours;
        // do not credit grace-period forgivenHours toward full-day work hours.
        const effectiveTotalHours = actualWorkHours !== undefined
            ? workHours
            : (workHours + (permissionHours || 0));

        const shiftGraceIn = totalGraceIn;
        const shiftGraceOut = totalGraceOut;
        const withinShiftGrace = !leaveDuration && isWithinShiftGraceWindow(
            checkInTime,
            checkOutTime,
            shift.pr_start_time,
            shift.pr_end_time,
            shiftGraceIn,
            shiftGraceOut,
            shift.pr_is_night_shift
        );

        if (fullThresh <= 0) {
            status = 'ABSENT';
        } else if (effectiveTotalHours >= fullThresh || (withinShiftGrace && effectiveTotalHours >= halfThresh)) {
            status = 'PRESENT';
        } else if (effectiveTotalHours >= halfThresh) {
            status = 'HALF_DAY';
        } else {
            // Less than half day hours (e.g. 10 minutes) -> Strictly ABSENT
            status = 'ABSENT';
        }
    }

    if (leaveDuration === 'Morning Half' || leaveDuration === 'Evening Half') {
        if (status === 'PRESENT' && !isPaidLeave) {
            status = 'HALF_DAY';
        }
    }

    // Safety checks: ABSENT with no check-in punch should not have late/early exit
    if (status === 'ABSENT' && !checkInTime) {
        isLate = false;
        isEarlyExit = false;
    }

    return { status, isLate, isEarlyExit, isPenaltyLate, isPenaltyEarly };
}

/**
 * Calculate work hours (simple: checkout - checkin - break)
 * Used as fallback when biometric logs are not available
 */
export function calculateWorkHours(
    checkInTime: string,
    checkOutTime: string,
    shift: EmployeeShiftAssignment
): number {
    if (!checkInTime || !checkOutTime) return 0;

    const toExactMins = (t: string) => {
        const parts = t.split(':');
        const h = parseInt(parts[0]) || 0;
        const m = parseInt(parts[1]) || 0;
        const s = parseInt(parts[2]) || 0;
        return h * 60 + m + s / 60;
    };

    const startMins = toExactMins(shift.pr_start_time);
    const endMins = toExactMins(shift.pr_end_time);
    const checkInMins = toExactMins(checkInTime);
    const checkOutMins = toExactMins(checkOutTime);

    // Dynamic night shift detection
    const isNightShift = shift.pr_is_night_shift || endMins < startMins;

    let workMinutes = 0;
    if (isNightShift) {
        if (checkOutMins < checkInMins) workMinutes = (1440 - checkInMins) + checkOutMins;
        else workMinutes = checkOutMins - checkInMins;
    } else {
        workMinutes = checkOutMins - checkInMins;
    }

    let applicableBreak = shift.pr_break_minutes || 0;
    if (shift.pr_is_saturday_short_day) {
        let regEndM = shift.pr_regular_end_time ? timeToMinutes(shift.pr_regular_end_time) : 1110;
        if (isNightShift && regEndM < startMins) regEndM += 1440;
        const effOutM = isNightShift && checkOutMins < checkInMins ? checkOutMins + 1440 : checkOutMins;
        if (effOutM >= (regEndM - 30)) {
            applicableBreak = shift.pr_regular_break_minutes !== undefined ? shift.pr_regular_break_minutes : (shift.pr_break_minutes || 0);
        } else {
            applicableBreak = shift.pr_saturday_break_minutes !== undefined ? shift.pr_saturday_break_minutes : 30;
        }
    }

    workMinutes = Math.max(0, workMinutes - applicableBreak);
    return Math.round((workMinutes / 60) * 100) / 100;
}

/**
 * Calculate ACTUAL work hours from biometric logs by pairing IN/OUT punches.
 * 
 * PROFESSIONAL ALGORITHM:
 * 1. Pairs multiple IN/OUT pulses.
 * 2. CLIPS work hours to Shift Window (ignores work before start or after end).
 * 3. Calculates OT separately (time after Shift End).
 * 
 * Returns: { workHours, firstIn, lastOut, otHours, sessionCount }
 */
export interface ActualWorkSummaryResult {
    workHours: number;
    firstIn: string | null;
    lastOut: string | null;
    firstInMins: number | null;
    lastOutMins: number | null;
    otHours: number;
    sessionCount: number;
    hadRawLogs?: boolean;
}

function finalizeActualWorkSummary(params: {
    totalRegularMinutes: number;
    totalOTMinutes: number;
    firstIn: string | null;
    lastOut: string | null;
    absoluteLastMins: number | null;
    sessionCount: number;
    sStart: number | null;
    sEnd: number | null;
    shift: EmployeeShiftAssignment | null;
}): ActualWorkSummaryResult {
    const { firstIn, lastOut, absoluteLastMins, sessionCount, sStart, sEnd, shift } = params;
    let totalOTMinutes = params.totalOTMinutes;
    let workMinutes = params.totalRegularMinutes;

    // Deduct break duration ONLY if worked duration exceeds half of the assigned shift duration
    const halfShiftMins = (sStart !== null && sEnd !== null)
        ? ((sEnd - sStart) / 2)
        : ((shift?.pr_start_time && shift?.pr_end_time)
            ? (Math.abs(timeToMinutes(shift.pr_end_time) - timeToMinutes(shift.pr_start_time)) / 2)
            : 240);

    if (sessionCount === 1 && shift) {
        let applicableBreak = shift.pr_break_minutes || 0;
        if (shift.pr_is_saturday_short_day) {
            let regEndM = shift.pr_regular_end_time ? timeToMinutes(shift.pr_regular_end_time) : 1110;
            const isNight = isShiftNightShift(shift);
            if (isNight && sStart !== null && regEndM < sStart) regEndM += 1440;
            const rawOutM = lastOut ? timeToMinutes(lastOut) : absoluteLastMins;
            const outMinutes = rawOutM !== null && isNight && sStart !== null && rawOutM < sStart ? rawOutM + 1440 : rawOutM;
            if (outMinutes !== null && outMinutes >= (regEndM - 30)) {
                applicableBreak = shift.pr_regular_break_minutes !== undefined ? shift.pr_regular_break_minutes : (shift.pr_break_minutes || 0);
            } else {
                applicableBreak = shift.pr_saturday_break_minutes !== undefined ? shift.pr_saturday_break_minutes : 30;
            }
        }

        if (applicableBreak > 0 && workMinutes > halfShiftMins) {
            workMinutes = Math.max(0, workMinutes - applicableBreak);
        }
    }

    const workHours = Math.round((workMinutes / 60) * 100) / 100;

    const isOtApplicable = (shift as any)?.pr_ot_applicable === 'YES';
    const fullDayTarget = Number(shift?.pr_full_day_hours || 0);
    const shiftDurationMins = (sStart !== null && sEnd !== null)
        ? (sEnd >= sStart ? (sEnd - sStart) : (1440 + sEnd - sStart))
        : (fullDayTarget > 0 ? fullDayTarget * 60 : 480);
    const shiftDurationH = shiftDurationMins / 60;
    const requiredHours = fullDayTarget > 0 ? fullDayTarget : shiftDurationH;

    let otHoursVal = totalOTMinutes / 60;

    if (shift && shift.pr_ot_interval_minutes && Number(shift.pr_ot_interval_minutes) > 0) {
        const interval = Number(shift.pr_ot_interval_minutes);
        totalOTMinutes = Math.floor(totalOTMinutes / interval) * interval;
        otHoursVal = totalOTMinutes / 60;
    }

    if (!isOtApplicable || !lastOut || sessionCount === 0 || workHours < requiredHours) {
        otHoursVal = 0;
    }

    if (shift && shift.pr_min_working_hours !== null && shift.pr_min_working_hours > 0) {
        if (otHoursVal < shift.pr_min_working_hours) {
            otHoursVal = 0;
        }
    }

    if (shift && shift.pr_max_ot_hours !== null && shift.pr_max_ot_hours > 0) {
        otHoursVal = Math.min(otHoursVal, shift.pr_max_ot_hours);
    }

    const otHours = Math.round(otHoursVal * 100) / 100;

    return {
        workHours,
        firstIn,
        lastOut,
        firstInMins: firstIn ? timeToMinutes(firstIn) : null,
        lastOutMins: lastOut ? timeToMinutes(lastOut) : null,
        otHours,
        sessionCount,
        hadRawLogs: true,
    };
}

/**
 * Shared directional-punch work & OT calculator used by both Biometric and Face Attendance pipelines.
 */
export function calculateActualWorkFromDirectionalPunches(
    rawTagged: RawDirectionalPunch[],
    shift: EmployeeShiftAssignment | null = null,
    includePreShiftOt: boolean = false
): ActualWorkSummaryResult {
    if (!rawTagged || rawTagged.length === 0) {
        return { workHours: 0, firstIn: null, lastOut: null, firstInMins: null, lastOutMins: null, otHours: 0, sessionCount: 0, hadRawLogs: false };
    }

    const startMins = shift ? timeToMinutes(shift.pr_start_time) : null;
    const endMins = shift ? timeToMinutes(shift.pr_end_time) : null;
    const crossesMidnight = (startMins !== null && endMins !== null && endMins < startMins);
    const isNightShift = shift?.pr_is_night_shift === true || crossesMidnight;

    let sStart = startMins;
    let sEnd = endMins;
    if (isNightShift && sStart !== null && sEnd !== null && sEnd < sStart) {
        sEnd += 1440;
    }

    let regularEndMins = (shift?.pr_is_saturday_short_day && shift?.pr_regular_end_time)
        ? timeToMinutes(shift.pr_regular_end_time)
        : sEnd;
    if (isNightShift && sStart !== null && regularEndMins !== null && regularEndMins < sStart) {
        regularEndMins += 1440;
    }
    const effectiveRegularEnd = regularEndMins !== null ? regularEndMins : sEnd;
    const effectiveOtThreshold = regularEndMins !== null ? regularEndMins : sEnd;

    const normalized = normalizeDirectionalPunches(rawTagged, { isNight: isNightShift });
    const firstIn = normalized.firstIn;
    const lastOut = normalized.lastOut;
    const absoluteLastMins = lastOut ? timeToMinutes(lastOut) : null;

    let totalRegularMinutes = 0;
    let totalOTMinutes = 0;
    let sessionCount = 0;

    for (const sess of normalized.sessions) {
        const punchIn = Math.floor(sess.inSecs / 60);
        const punchOut = Math.floor(sess.outSecs / 60);
        if (sStart !== null && sEnd !== null) {
            const regularStart = Math.max(punchIn, sStart);
            const regularEnd = Math.min(punchOut, effectiveRegularEnd !== null ? effectiveRegularEnd : sEnd);
            if (regularEnd > regularStart) {
                totalRegularMinutes += (regularEnd - regularStart);
            }
            if (includePreShiftOt && punchIn < sStart) {
                const otBeforeEnd = Math.min(punchOut, sStart);
                if (otBeforeEnd > punchIn) {
                    totalOTMinutes += (otBeforeEnd - punchIn);
                }
            }
            const OT_CUTOFF_MINS = 720;
            const otEndThreshold = effectiveOtThreshold !== null ? effectiveOtThreshold : sEnd;
            const graceOut = shift?.pr_shift_grace_out_minutes ?? Math.max(0, (shift?.pr_grace_out_minutes || 0) - (shift?.pr_rule_grace_out || 0));
            if (punchOut > (otEndThreshold + graceOut) && punchIn < (otEndThreshold + OT_CUTOFF_MINS)) {
                const otAfterStart = Math.max(punchIn, otEndThreshold);
                const otAfterEnd = Math.min(punchOut, otEndThreshold + OT_CUTOFF_MINS);
                if (otAfterEnd > otAfterStart) {
                    totalOTMinutes += (otAfterEnd - otAfterStart);
                }
            }
        } else {
            totalRegularMinutes += Math.max(0, punchOut - punchIn);
        }
        sessionCount++;
    }

    return finalizeActualWorkSummary({
        totalRegularMinutes,
        totalOTMinutes,
        firstIn,
        lastOut,
        absoluteLastMins,
        sessionCount,
        sStart,
        sEnd,
        shift,
    });
}

export async function calculateActualWorkFromBiometricLogs(
    biometricEmployeeId: string | number,
    attendanceDate: string,
    companyId: number,
    shift: EmployeeShiftAssignment | null = null,
    includePreShiftOt: boolean = false
): Promise<ActualWorkSummaryResult> {
    try {
        const startMins = shift ? timeToMinutes(shift.pr_start_time) : null;
        const endMins = shift ? timeToMinutes(shift.pr_end_time) : null;

        // DYNAMIC DETECTION: If end time is less than start time, it crosses midnight.
        const crossesMidnight = (startMins !== null && endMins !== null && endMins < startMins);
        const isNightShift = shift?.pr_is_night_shift === true || crossesMidnight;

        const query = `
            SELECT log_time, col1, col2, col3, col4 
            FROM biometric_logs 
            WHERE employee_id = ? 
            AND (DATE(log_time) = ? ${isNightShift ? "OR DATE(log_time) = DATE_ADD(?, INTERVAL 1 DAY)" : ""})
            AND pr_company_id = ?
            ORDER BY log_time ASC
        `;

        const queryParams = isNightShift
            ? [biometricEmployeeId, attendanceDate, attendanceDate, companyId]
            : [biometricEmployeeId, attendanceDate, companyId];

        const [logs] = await pool.query<RowDataPacket[]>(query, queryParams);

        if (logs.length === 0) {
            return { workHours: 0, firstIn: null, lastOut: null, firstInMins: null, lastOutMins: null, otHours: 0, sessionCount: 0, hadRawLogs: false };
        }

        const shiftStartMins = shift ? timeToMinutes(shift.pr_start_time) : null;
        const shiftEndMins = shift ? timeToMinutes(shift.pr_end_time) : null;

        // Partition overnight night-shift punches using the midpoint between shift end and shift start
        // so previous night's morning checkout is not re-processed as today's IN (and vice versa).
        const nightCutoffMins = (isNightShift && shiftStartMins !== null && shiftEndMins !== null && shiftEndMins < shiftStartMins)
            ? Math.floor((shiftEndMins + shiftStartMins) / 2)
            : null;
        const effectiveLogs = nightCutoffMins !== null
            ? logs.filter((log) => {
                const logDate = new Date(log.log_time);
                const logYear = logDate.getFullYear();
                const logMonth = String(logDate.getMonth() + 1).padStart(2, '0');
                const logDay = String(logDate.getDate()).padStart(2, '0');
                const logDateStr = `${logYear}-${logMonth}-${logDay}`;
                const rawMins = logDate.getHours() * 60 + logDate.getMinutes();
                if (logDateStr === attendanceDate && rawMins < nightCutoffMins) return false;
                if (logDateStr > attendanceDate && rawMins >= nightCutoffMins) return false;
                return true;
            })
            : logs;

        if (effectiveLogs.length === 0) {
            return { workHours: 0, firstIn: null, lastOut: null, firstInMins: null, lastOutMins: null, otHours: 0, sessionCount: 0, hadRawLogs: true };
        }

        let sStart = shiftStartMins;
        let sEnd = shiftEndMins;

        // For night shifts, if end time is less than start time, it crosses midnight.
        // We add 1440 minutes (24h) to the end time for absolute comparison.
        if (isNightShift && sStart !== null && sEnd !== null && sEnd < sStart) {
            sEnd += 1440;
        }

        // On Saturday short day:
        // - Employees may leave at the Saturday short day time (e.g. 16:00 / 4:00 PM) and receive full credit.
        // - However, if an employee stays and works regular evening shift (e.g. 18:30 / 6:30 PM),
        //   regular work hours must calculate up to the regular shift end time (shift.pr_regular_end_time),
        //   and overtime should ONLY start after that regular evening end time (NOT after 16:00).
        let regularEndMins = (shift?.pr_is_saturday_short_day && shift?.pr_regular_end_time)
            ? timeToMinutes(shift.pr_regular_end_time)
            : sEnd;
        if (isNightShift && sStart !== null && regularEndMins !== null && regularEndMins < sStart) {
            regularEndMins += 1440;
        }
        const effectiveRegularEnd = regularEndMins !== null ? regularEndMins : sEnd;
        const effectiveOtThreshold = regularEndMins !== null ? regularEndMins : sEnd;

        let totalRegularMinutes = 0;
        let totalOTMinutes = 0;
        let currentInMins: number | null = null;
        let firstIn: string | null = null;
        let lastOut: string | null = null;
        let sessionCount = 0;

        // Track absolute first and last for fallback
        let absoluteFirstTimeStr: string | null = null;
        let absoluteLastTimeStr: string | null = null;
        let absoluteFirstMins: number | null = null;
        let absoluteLastMins: number | null = null;

        const isExplicitOut = (l: any) => {
            const c1 = String(l.col1 || '').toUpperCase();
            const c4 = String(l.col4 ?? '');
            const c2 = String(l.col2 ?? '');
            return c1 === 'OUT' || c4 === '1' || (c1 === '' && c4 === '' && c2 === '1');
        };

        const isExplicitIn = (l: any) => {
            const c1 = String(l.col1 || '').toUpperCase();
            const c4 = String(l.col4 ?? '');
            const c2 = String(l.col2 ?? '');
            return c1 === 'IN' || c4 === '0' || (c1 === '' && c4 === '' && c2 === '0');
        };

        const hasAnyExplicitTag = effectiveLogs.some(l => isExplicitOut(l) || isExplicitIn(l));

        if (hasAnyExplicitTag) {
            const rawTagged: RawDirectionalPunch[] = effectiveLogs.map((log) => {
                const logDate = new Date(log.log_time);
                const logYear = logDate.getFullYear();
                const logMonth = String(logDate.getMonth() + 1).padStart(2, '0');
                const logDay = String(logDate.getDate()).padStart(2, '0');
                const logDateStr = `${logYear}-${logMonth}-${logDay}`;
                const timeStr = logDate.toTimeString().substring(0, 8);
                const secs = logDate.getHours() * 3600 + logDate.getMinutes() * 60 + logDate.getSeconds();
                const dayOffset = (isNightShift && logDateStr > attendanceDate) ? 1 : 0;
                return {
                    time: timeStr,
                    tag: isExplicitOut(log) ? 'OUT' : isExplicitIn(log) ? 'IN' : '',
                    dayOffset,
                    secs,
                    mins: logDate.getHours() * 60 + logDate.getMinutes(),
                };
            });

            return calculateActualWorkFromDirectionalPunches(rawTagged, shift, includePreShiftOt);
        } else {
            const PUNCH_MIN_DIFF_MINUTES = 5;
            const dedupedLogs: Array<{ timeStr: string; logMins: number }> = [];
            for (const log of effectiveLogs) {
                const logDate = new Date(log.log_time);
                const logYear = logDate.getFullYear();
                const logMonth = String(logDate.getMonth() + 1).padStart(2, '0');
                const logDay = String(logDate.getDate()).padStart(2, '0');
                const logDateStr = `${logYear}-${logMonth}-${logDay}`;
                const timeStr = logDate.toTimeString().substring(0, 8);
                let logMins = logDate.getHours() * 60 + logDate.getMinutes();

                if (isNightShift && logDateStr > attendanceDate) {
                    logMins += 1440;
                }

                // Filter duplicate AUTO punches (< 5 min burst) BEFORE alternating IN/OUT pairing, keeping the first punch.
                if (dedupedLogs.length === 0 || (logMins - dedupedLogs[dedupedLogs.length - 1].logMins) >= PUNCH_MIN_DIFF_MINUTES) {
                    dedupedLogs.push({ timeStr, logMins });
                }
            }

            for (let logIdx = 0; logIdx < dedupedLogs.length; logIdx++) {
                const { timeStr, logMins } = dedupedLogs[logIdx];

                if (absoluteFirstMins === null) {
                    absoluteFirstMins = logMins;
                    absoluteFirstTimeStr = timeStr;
                }
                if (absoluteFirstMins !== null && (logMins - absoluteFirstMins) >= PUNCH_MIN_DIFF_MINUTES) {
                    absoluteLastMins = logMins;
                    absoluteLastTimeStr = timeStr;
                }

                const direction: number = (logIdx % 2 === 0 ? 0 : 1);
                if (direction === 0) {
                    if (currentInMins === null) {
                        currentInMins = logMins;
                    }
                } else if (direction === 1) {
                    if (currentInMins !== null) {
                        const punchIn = currentInMins;
                        const punchOut = logMins;

                        if ((punchOut - punchIn) < PUNCH_MIN_DIFF_MINUTES) {
                            continue;
                        }

                        if (sStart !== null && sEnd !== null) {
                            const regularStart = Math.max(punchIn, sStart);
                            const regularEnd = Math.min(punchOut, effectiveRegularEnd !== null ? effectiveRegularEnd : sEnd);
                            if (regularEnd > regularStart) {
                                totalRegularMinutes += (regularEnd - regularStart);
                            }
                            if (includePreShiftOt && punchIn < sStart) {
                                const otBeforeStart = punchIn;
                                const otBeforeEnd = Math.min(punchOut, sStart);
                                if (otBeforeEnd > otBeforeStart) {
                                    totalOTMinutes += (otBeforeEnd - otBeforeStart);
                                }
                            }
                            const OT_CUTOFF_MINS = 720;
                            const otEndThreshold = effectiveOtThreshold !== null ? effectiveOtThreshold : sEnd;
                            const graceOut = shift?.pr_shift_grace_out_minutes ?? Math.max(0, (shift?.pr_grace_out_minutes || 0) - (shift?.pr_rule_grace_out || 0));
                            if (punchOut > (otEndThreshold + graceOut) && punchIn < (otEndThreshold + OT_CUTOFF_MINS)) {
                                const otAfterStart = Math.max(punchIn, otEndThreshold);
                                const otAfterEnd = Math.min(punchOut, otEndThreshold + OT_CUTOFF_MINS);
                                if (otAfterEnd > otAfterStart) {
                                    totalOTMinutes += (otAfterEnd - otAfterStart);
                                }
                            }
                        } else {
                            totalRegularMinutes += Math.max(0, punchOut - punchIn);
                        }

                        sessionCount++;
                        currentInMins = null;
                    }
                }
            }

            if (sessionCount === 0) {
                firstIn = absoluteFirstTimeStr;
                if (absoluteFirstMins !== null && absoluteLastMins !== null) {
                    firstIn = absoluteFirstTimeStr;
                    lastOut = absoluteLastTimeStr;
                    const punchIn = absoluteFirstMins;
                    const punchOut = absoluteLastMins;

                    if (sStart !== null && sEnd !== null) {
                        const regularStart = Math.max(punchIn, sStart);
                        const regularEnd = Math.min(punchOut, effectiveRegularEnd !== null ? effectiveRegularEnd : sEnd);
                        if (regularEnd > regularStart) totalRegularMinutes += (regularEnd - regularStart);

                        if (includePreShiftOt && punchIn < sStart) {
                            const otBeforeEnd = Math.min(punchOut, sStart);
                            if (otBeforeEnd > punchIn) totalOTMinutes += (otBeforeEnd - punchIn);
                        }
                        const OT_CUTOFF_MINS = 720;
                        const otEndThreshold = effectiveOtThreshold !== null ? effectiveOtThreshold : sEnd;
                        const graceOut = shift?.pr_shift_grace_out_minutes ?? Math.max(0, (shift?.pr_grace_out_minutes || 0) - (shift?.pr_rule_grace_out || 0));
                        if (punchOut > (otEndThreshold + graceOut) && punchIn < (otEndThreshold + OT_CUTOFF_MINS)) {
                            const otAfterStart = Math.max(punchIn, otEndThreshold);
                            const otAfterEnd = Math.min(punchOut, otEndThreshold + OT_CUTOFF_MINS);
                            if (otAfterEnd > otAfterStart) totalOTMinutes += (otAfterEnd - otAfterStart);
                        }
                    } else {
                        totalRegularMinutes += Math.max(0, punchOut - punchIn);
                    }
                    sessionCount = 1;
                }
            } else {
                firstIn = absoluteFirstTimeStr;
                lastOut = (dedupedLogs.length % 2 === 0) ? absoluteLastTimeStr : null;
            }
        }

        let workMinutes = totalRegularMinutes;

        // Deduct break duration ONLY if worked duration exceeds half of the assigned shift duration
        const halfShiftMins = (sStart !== null && sEnd !== null)
            ? ((sEnd - sStart) / 2)
            : ((shift?.pr_start_time && shift?.pr_end_time)
                ? (Math.abs(timeToMinutes(shift.pr_end_time) - timeToMinutes(shift.pr_start_time)) / 2)
                : 240);

        if (sessionCount === 1 && shift) {
            let applicableBreak = shift.pr_break_minutes || 0;
            if (shift.pr_is_saturday_short_day) {
                const regEndM = shift.pr_regular_end_time ? timeToMinutes(shift.pr_regular_end_time) : 1110;
                const outMinutes = lastOut ? timeToMinutes(lastOut) : absoluteLastMins;
                if (outMinutes !== null && outMinutes >= (regEndM - 30)) {
                    applicableBreak = shift.pr_regular_break_minutes !== undefined ? shift.pr_regular_break_minutes : (shift.pr_break_minutes || 0);
                } else {
                    applicableBreak = shift.pr_saturday_break_minutes !== undefined ? shift.pr_saturday_break_minutes : 30;
                }
            }

            if (applicableBreak > 0 && workMinutes > halfShiftMins) {
                workMinutes = Math.max(0, workMinutes - applicableBreak);
            }
        }

        const workHours = Math.round((workMinutes / 60) * 100) / 100;

        // USER RULE: OT requires:
        // 1. Employee is OT applicable (pr_ot_applicable === 'YES')
        // 2. Both valid IN and OUT punches exist (sessionCount > 0 && lastOut !== null)
        // 3. Employee completed full day / shift requirement (workHours >= requiredHours)
        const isOtApplicable = (shift as any)?.pr_ot_applicable === 'YES';
        const fullDayTarget = Number(shift?.pr_full_day_hours || 0);
        const shiftDurationMins = (sStart !== null && sEnd !== null)
            ? (sEnd >= sStart ? (sEnd - sStart) : (1440 + sEnd - sStart))
            : (fullDayTarget > 0 ? fullDayTarget * 60 : 480);
        const shiftDurationH = shiftDurationMins / 60;
        const requiredHours = fullDayTarget > 0 ? fullDayTarget : shiftDurationH;

        let otHoursVal = totalOTMinutes / 60;

        // 🆕 INTERVAL ROUNDING LOGIC: Round down OT to configured interval
        if (shift && shift.pr_ot_interval_minutes && Number(shift.pr_ot_interval_minutes) > 0) {
            const interval = Number(shift.pr_ot_interval_minutes);
            totalOTMinutes = Math.floor(totalOTMinutes / interval) * interval;
            otHoursVal = totalOTMinutes / 60;
        }

        // Single punch (MISSED IN / MISSED OUT), incomplete day (early exit / workHours < requiredHours), or OT = NO => strictly 0 OT!
        if (!isOtApplicable || !lastOut || sessionCount === 0 || workHours < requiredHours) {
            otHoursVal = 0;
        }

        // 🆕 THRESHOLD LOGIC: If OT is less than minimum set in rules, reward 0.
        if (shift && shift.pr_min_working_hours !== null && shift.pr_min_working_hours > 0) {
            if (otHoursVal < shift.pr_min_working_hours) {
                otHoursVal = 0;
            }
        }

        // 🆕 CAP LOGIC: Limit OT payout to max hours set in rules
        if (shift && shift.pr_max_ot_hours !== null && shift.pr_max_ot_hours > 0) {
            otHoursVal = Math.min(otHoursVal, shift.pr_max_ot_hours);
        }

        const otHours = Math.round(otHoursVal * 100) / 100;

        return {
            workHours,
            firstIn,
            lastOut,
            firstInMins: firstIn ? timeToMinutes(firstIn) : null,
            lastOutMins: lastOut ? timeToMinutes(lastOut) : null,
            otHours,
            sessionCount,
            hadRawLogs: true,
        };
    } catch (error) {
        console.error('Error in professional calculation:', error);
        return { workHours: 0, firstIn: null, lastOut: null, firstInMins: null, lastOutMins: null, otHours: 0, sessionCount: 0, hadRawLogs: false };
    }
}

/**
 * Calculate OT hours after shift end (delegates to centralized OT calculator)
 */
export function calculateOvertimeHoursAfterShiftEnd(
    checkOutTime: string | null,
    shift: EmployeeShiftAssignment,
    checkInTime?: string | null,
    includePreShiftOt: boolean = false,
    attendanceDate?: string | null
): number {
    if (!checkOutTime) return 0;

    const res = calculateCentralizedOvertime({
        checkIn: checkInTime,
        checkOut: checkOutTime,
        attendanceDate: attendanceDate || null,
        shift: {
            pr_start_time: shift.pr_start_time,
            pr_end_time: (shift.pr_is_saturday_short_day && shift.pr_regular_end_time)
                ? shift.pr_regular_end_time
                : shift.pr_end_time,
            pr_grace_out_minutes: shift.pr_shift_grace_out_minutes ?? Math.max(0, (shift.pr_grace_out_minutes || 0) - (shift.pr_rule_grace_out || 0)),
            pr_is_night_shift: shift.pr_is_night_shift,
            pr_full_day_hours: shift.pr_full_day_hours,
            pr_is_saturday_short_day: shift.pr_is_saturday_short_day,
            pr_saturday_start_time: shift.pr_saturday_start_time,
            pr_saturday_end_time: shift.pr_saturday_end_time,
            pr_saturday_full_day_hours: shift.pr_saturday_full_day_hours,
        },
        otEligible: true, // evaluated for OT calculation
        preShiftOtAllowed: includePreShiftOt,
        rules: {
            pr_min_working_hours: shift.pr_min_working_hours,
            pr_max_ot_hours: shift.pr_max_ot_hours,
            pr_ot_interval_minutes: shift.pr_ot_interval_minutes,
        }
    });

    return res.totalOtHours;
}

/**
 * Returns detailed OT breakdown (Pre-Shift, Post-Shift, Total, Status)
 */
export function calculateDetailedOvertime(
    checkInTime: string | null | undefined,
    checkOutTime: string | null | undefined,
    shift: EmployeeShiftAssignment | null,
    includePreShiftOt: boolean = false,
    otEligible: boolean = true,
    rules?: any,
    attendanceDate?: string | null
): CentralizedOTResult {
    return calculateCentralizedOvertime({
        checkIn: checkInTime || null,
        checkOut: checkOutTime || null,
        attendanceDate: attendanceDate || null,
        shift: shift ? {
            pr_start_time: shift.pr_start_time,
            pr_end_time: (shift.pr_is_saturday_short_day && shift.pr_regular_end_time)
                ? shift.pr_regular_end_time
                : shift.pr_end_time,
            pr_grace_out_minutes: shift.pr_shift_grace_out_minutes ?? Math.max(0, (shift.pr_grace_out_minutes || 0) - (shift.pr_rule_grace_out || 0)),
            pr_is_night_shift: shift.pr_is_night_shift,
            pr_full_day_hours: shift.pr_full_day_hours,
            pr_is_saturday_short_day: shift.pr_is_saturday_short_day,
            pr_saturday_start_time: shift.pr_saturday_start_time,
            pr_saturday_end_time: shift.pr_saturday_end_time,
            pr_saturday_full_day_hours: shift.pr_saturday_full_day_hours,
        } : null,
        otEligible,
        preShiftOtAllowed: includePreShiftOt,
        rules: rules || (shift ? {
            pr_min_working_hours: shift.pr_min_working_hours,
            pr_max_ot_hours: shift.pr_max_ot_hours,
            pr_ot_interval_minutes: shift.pr_ot_interval_minutes,
            pr_ot_rate_per_hour: shift.pr_ot_rate_per_hour,
        } : null)
    });
}

/**
 * Generate attendance detail message explaining why a status was assigned
 */
export function generateAttendanceDetail(
    checkInTime: string | null,
    checkOutTime: string | null,
    shift: EmployeeShiftAssignment | null,
    workHours: number,
    fullDayHours: number,
    status: 'PRESENT' | 'ABSENT' | 'HALF_DAY' | 'LEAVE',
    isLate: boolean = false,
    isEarlyExit: boolean = false,
    leaveDuration?: string,
    leaveName?: string
): string {
    if (status === 'LEAVE') return 'On leave';
    if (!checkInTime) return 'No check-in recorded';

    if (!shift) {
        if (!checkOutTime) return 'Check-in only, no check-out';
        if (workHours >= fullDayHours) return 'Worked full day hours';
        if (workHours >= fullDayHours / 2) return `Worked ${formatHoursToHM(workHours)} (half day threshold)`;
        return `Worked ${formatHoursToHM(workHours)} (less than half day)`;
    }

    const sStart = shift.pr_start_time ? shift.pr_start_time.slice(0, 5) : shift.pr_start_time;
    const rawEnd = (shift.pr_is_saturday_short_day && workHours > (shift.pr_saturday_full_day_hours ||0))
        ? (shift.pr_regular_end_time || shift.pr_end_time)
        : shift.pr_end_time;
    const sEnd = rawEnd ? rawEnd.slice(0, 5) : rawEnd;
    const shiftLabel = `Shift ${sStart} - ${sEnd}`;

    const effectiveFullDay = (shift.pr_is_saturday_short_day && shift.pr_saturday_full_day_hours)
        ? shift.pr_saturday_full_day_hours
        : fullDayHours;

    let statusTag = '';
    if (status === 'PRESENT' && workHours >= effectiveFullDay) statusTag = ' (full day)';
    else if (status === 'HALF_DAY') statusTag = ' (half day)';
    else if (status === 'PRESENT') statusTag = ' (within shift time)';

    let desc = '';
    if (isLate && isEarlyExit) desc = `Late arrival & Early departure, worked ${formatHoursToHM(workHours)}${statusTag}`;
    else if (isLate) desc = `Late arrival, worked ${formatHoursToHM(workHours)}${statusTag}`;
    else if (isEarlyExit) desc = `Early departure, worked ${formatHoursToHM(workHours)}${statusTag}`;
    else desc = `Worked ${formatHoursToHM(workHours)}${statusTag}`;

    if (leaveDuration && (leaveDuration === 'Morning Half' || leaveDuration === 'Evening Half')) {
        desc += ` [${leaveName} (${leaveDuration})]`;
    }

    return `${shiftLabel} • ${desc}`;
}

/**
 * Fetch approved permission for an employee on a specific date
 */
export async function getApprovedPermission(
    employeeId: number | string,
    date: string
): Promise<{ pr_from_time: string; pr_to_time: string; pr_permission_id: number; pr_permission_category_id: number } | null> {
    try {
        const query = `
            SELECT pr_permission_id, pr_permission_category_id, pr_from_time, pr_to_time
            FROM pr_permission_entry
            WHERE (pr_employee_id = ? OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1))
            AND pr_date = ?
            AND pr_status = 'APPROVED'
            LIMIT 1
        `;
        const [rows] = await pool.query<RowDataPacket[]>(query, [employeeId, employeeId, date]);

        if (rows.length > 0) {
            return {
                pr_permission_id: rows[0].pr_permission_id,
                pr_permission_category_id: rows[0].pr_permission_category_id,
                pr_from_time: rows[0].pr_from_time,
                pr_to_time: rows[0].pr_to_time
            };
        }
        return null;
    } catch (error) {
        console.error('Error fetching approved permission:', error);
        throw error;
    }
}

/**
 * Fetch approved leave for an employee on a specific date
 */
export async function getApprovedLeave(
    employeeId: number,
    date: string
): Promise<{ pr_leave_request_id: number; pr_leave_duration: string; pr_leave_name: string; pr_is_paid: number } | null> {
    try {
        const query = `
            SELECT lr.pr_leave_request_id, lr.pr_leave_duration, ltm.pr_leave_name, ltm.pr_is_paid
            FROM pr_leave_request lr
            JOIN pr_leave_type_master ltm ON lr.pr_leave_type_id = ltm.pr_leave_type_id
            WHERE lr.pr_employee_id = ?
            AND ? BETWEEN lr.pr_from_date AND lr.pr_to_date
            AND lr.pr_status = 'APPROVED'
        `;
        const [rows] = await pool.query<RowDataPacket[]>(query, [employeeId, date]);
        if (rows.length > 0) {
            const hasFirstHalf = rows.some(r => {
                const d = String(r.pr_leave_duration).toLowerCase();
                return d.includes('morning') || d.includes('first') || d.includes('1st');
            });
            const hasSecondHalf = rows.some(r => {
                const d = String(r.pr_leave_duration).toLowerCase();
                return d.includes('evening') || d.includes('afternoon') || d.includes('second') || d.includes('2nd');
            });
            const hasFullDay = rows.some(r => String(r.pr_leave_duration).toLowerCase().includes('full'));
            const isFullDayLeave = hasFullDay || (hasFirstHalf && hasSecondHalf);

            return {
                pr_leave_request_id: rows[0].pr_leave_request_id,
                pr_leave_duration: isFullDayLeave ? 'Full Day' : rows[0].pr_leave_duration,
                pr_leave_name: rows.map(r => r.pr_leave_name).filter((v, i, a) => a.indexOf(v) === i).join(', '),
                pr_is_paid: rows.every(r => r.pr_is_paid) ? 1 : 0
            };
        }
        return null;
    } catch (error) {
        console.error('Error fetching approved leave:', error);
        throw error;
    }
}

/**
 * Count previous late occurrences for an employee before a specific date
 * Used for occurrence-based penalty thresholds
 */
export async function countPreviousLateOccurrences(
    employeeId: number | string,
    currentDate: string,
    conn?: any
): Promise<number> {
    try {
        const query = `
            SELECT COUNT(*) as count
            FROM pr_attendance
            WHERE (pr_employee_id = ? OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? OR pr_employee_code = ? LIMIT 1))
            AND pr_attendance_date < ?
            AND MONTH(pr_attendance_date) = MONTH(?)
            AND YEAR(pr_attendance_date) = YEAR(?)
            AND pr_is_late = 1
        `;
        const connection = conn || pool;
        const [rows] = await connection.query(query, [employeeId, employeeId, String(employeeId), currentDate, currentDate, currentDate]);
        return rows[0]?.count || 0;
    } catch (error) {
        console.error('Error counting previous late occurrences:', error);
        throw error;
    }
}

/**
 * Count previous early exit occurrences for an employee before a specific date
 * Used for occurrence-based penalty thresholds
 */
export async function countPreviousEarlyExitOccurrences(
    employeeId: number | string,
    currentDate: string,
    conn?: any
): Promise<number> {
    try {
        const query = `
            SELECT COUNT(*) as count
            FROM pr_attendance
            WHERE (pr_employee_id = ? OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? OR pr_employee_code = ? LIMIT 1))
            AND pr_attendance_date < ?
            AND MONTH(pr_attendance_date) = MONTH(?)
            AND YEAR(pr_attendance_date) = YEAR(?)
            AND pr_is_early_exit = 1
        `;
        const connection = conn || pool;
        const [rows] = await connection.query(query, [employeeId, employeeId, String(employeeId), currentDate, currentDate, currentDate]);
        return rows[0]?.count || 0;
    } catch (error) {
        console.error('Error counting previous early exit occurrences:', error);
        throw error;
    }
}

/**
 * Count how many times a permission category was used in the current month
 * for this employee (excluding the current date)
 * Used to enforce monthly permission limits
 */
export async function countMonthlyPermissionUsage(
    employeeId: number | string,
    permissionCategoryId: number,
    currentDate: string,
    conn?: any
): Promise<number> {
    try {
        // Extract year and month from current date
        const date = new Date(currentDate);
        const year = date.getFullYear();
        const month = date.getMonth() + 1; // JavaScript months are 0-indexed

        const query = `
            SELECT COUNT(*) as count
            FROM pr_permission_entry
            WHERE (pr_employee_id = ? 
               OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? OR pr_employee_code = ? LIMIT 1)
               OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1))
            AND pr_permission_category_id = ?
            AND pr_status = 'APPROVED'
            AND YEAR(pr_date) = ?
            AND MONTH(pr_date) = ?
            AND pr_date < ?
        `;
        const connection = conn || pool;
        const [rows] = await connection.query(query, [
            employeeId,
            employeeId,
            String(employeeId),
            employeeId,
            permissionCategoryId,
            year,
            month,
            currentDate
        ]);
        return rows[0]?.count || 0;
    } catch (error) {
        console.error('Error counting monthly permission usage:', error);
        throw error;
    }
}

/**
 * Count total approved permission minutes in the current month for a specific category
 * Used to enforce monthly minute-based permission limits
 */
export async function countMonthlyPermissionMinutes(
    employeeId: number,
    permissionCategoryId: number,
    currentDate: string
): Promise<number> {
    try {
        const date = new Date(currentDate);
        const year = date.getFullYear();
        const month = date.getMonth() + 1;

        const query = `
            SELECT COALESCE(SUM(
                TIMESTAMPDIFF(MINUTE, CONCAT(pr_date, ' ', pr_from_time), CONCAT(pr_date, ' ', pr_to_time))
            ), 0) as total_minutes
            FROM pr_permission_entry
            WHERE pr_employee_id = ?
            AND pr_permission_category_id = ?
            AND pr_status = 'APPROVED'
            AND YEAR(pr_date) = ?
            AND MONTH(pr_date) = ?
            AND pr_date < ?
        `;
        const [rows] = await pool.query<RowDataPacket[]>(query, [
            employeeId,
            permissionCategoryId,
            year,
            month,
            currentDate
        ]);
        return rows[0]?.total_minutes || 0;
    } catch (error) {
        console.error('Error counting monthly permission minutes:', error);
        throw error;
    }
}

/**
 * Count total approved permission usage across ALL categories in the current month
 * Used to enforce global monthly permission count limits
 */
export async function countMonthlyTotalPermissionUsage(
    employeeId: number,
    currentDate: string
): Promise<number> {
    try {
        const date = new Date(currentDate);
        const year = date.getFullYear();
        const month = date.getMonth() + 1;

        const query = `
            SELECT COUNT(*) as count
            FROM pr_permission_entry
            WHERE pr_employee_id = ?
            AND pr_status = 'APPROVED'
            AND YEAR(pr_date) = ?
            AND MONTH(pr_date) = ?
            AND pr_date < ?
        `;
        const [rows] = await pool.query<RowDataPacket[]>(query, [
            employeeId,
            year,
            month,
            currentDate
        ]);
        return rows[0]?.count || 0;
    } catch (error) {
        console.error('Error counting monthly total permission usage:', error);
        throw error;
    }
}

export interface ClassifiedPunchResult {
    firstIn: string | null;
    lastOut: string | null;
    cleanPunches: string[];
    retryPunches: string[];
    isMissingCheckOut: boolean;
}

/**
 * Deduplicate and accurately classify biometric punches.
 * - Filters out immediate retries (default 60 seconds)
 * - Identifies first valid punch as Check-In
 * - Identifies last valid punch (>= minIntervalMinutes from Check-In, default 5 mins) as Check-Out
 * - If all punches occur within minIntervalMinutes, check-out remains null (Missing Check-out)
 */
export function classifyBiometricPunches(
    punchTimes: (string | Date)[],
    minCheckoutIntervalMinutes: number = 5,
    retryWindowSeconds: number = 60
): ClassifiedPunchResult {
    if (!punchTimes || punchTimes.length === 0) {
        return {
            firstIn: null,
            lastOut: null,
            cleanPunches: [],
            retryPunches: [],
            isMissingCheckOut: false,
        };
    }

    // Parse items to Date objects
    const parsed: { date: Date; raw: string }[] = [];
    for (const p of punchTimes) {
        if (p instanceof Date) {
            if (!isNaN(p.getTime())) parsed.push({ date: p, raw: p.toTimeString().substring(0, 8) });
        } else if (typeof p === 'string' && p.trim()) {
            const trimmed = p.trim();
            let d: Date;
            if (trimmed.includes('-') || trimmed.includes('/')) {
                d = new Date(trimmed.replace(' ', 'T'));
            } else {
                // Time-only string "HH:mm:ss" or "HH:mm"
                d = new Date(`1970-01-01T${trimmed.length === 5 ? `${trimmed}:00` : trimmed}Z`);
            }
            if (!isNaN(d.getTime())) {
                parsed.push({ date: d, raw: trimmed.length <= 8 && trimmed.includes(':') ? trimmed : d.toTimeString().substring(0, 8) });
            }
        }
    }

    if (parsed.length === 0) {
        return {
            firstIn: null,
            lastOut: null,
            cleanPunches: [],
            retryPunches: [],
            isMissingCheckOut: false,
        };
    }

    // Sort chronologically
    parsed.sort((a, b) => a.date.getTime() - b.date.getTime());

    const clean: { date: Date; raw: string }[] = [];
    const retries: { date: Date; raw: string }[] = [];

    for (let i = 0; i < parsed.length; i++) {
        const item = parsed[i];
        if (clean.length === 0) {
            clean.push(item);
        } else {
            const prev = clean[clean.length - 1];
            const diffSeconds = (item.date.getTime() - prev.date.getTime()) / 1000;
            if (diffSeconds < retryWindowSeconds) {
                // Immediate duplicate/retry within retry window
                retries.push(item);
            } else {
                clean.push(item);
            }
        }
    }
    const cleanTimeStrs = clean.map(c => c.raw.includes('T') ? c.date.toTimeString().substring(0, 8) : c.raw);
    const retryTimeStrs = retries.map(r => r.raw.includes('T') ? r.date.toTimeString().substring(0, 8) : r.raw);

    const firstIn = cleanTimeStrs[0];
    const firstInMs = clean[0].date.getTime();

    // Check-out must be at least minCheckoutIntervalMinutes after check-in
    let lastOut: string | null = null;
    for (let i = clean.length - 1; i >= 1; i--) {
        const diffMinutes = (clean[i].date.getTime() - firstInMs) / (1000 * 60);
        if (diffMinutes >= minCheckoutIntervalMinutes) {
            lastOut = cleanTimeStrs[i];
            break;
        }
    }

    return {
        firstIn,
        lastOut,
        cleanPunches: cleanTimeStrs,
        retryPunches: retryTimeStrs,
        isMissingCheckOut: lastOut === null && clean.length > 0,
    };
}

/**
 * Automatically recalculate and sync overtime for an employee's attendance records
 * Whenever OT Allocation rule (pr_ot_applicable, rates, limits, rounding) changes in Employee Master.
 */
export async function recalculateEmployeeAttendanceOvertime(
    connection: any,
    companyId: number,
    employeeId: number | string | null | undefined,
    altEmployeeId?: number | string | null,
    otApplicable?: string | null,
    effectiveFromDate?: string | null
): Promise<{ updatedCount: number }> {
    try {
        const empId = employeeId ? (Number(employeeId) || employeeId) : (altEmployeeId ? (Number(altEmployeeId) || altEmployeeId) : null);
        const altId = altEmployeeId ? (Number(altEmployeeId) || altEmployeeId) : empId;
        if (!empId && !altId) return { updatedCount: 0 };

        // Fetch full date-aware overtime rule history for this employee (individual rules first, then company-wide fallback)
        const [rules]: any = await connection.query(
            `SELECT *,
                    DATE_FORMAT(pr_ot_date, '%Y-%m-%d') as pr_ot_date_str,
                    DATE_FORMAT(pr_created_at, '%Y-%m-%d') as pr_created_at_str
             FROM pr_overtime_rules 
             WHERE pr_attendance_id IS NULL 
               AND (
                 (pr_employee_id = ? OR pr_employee_id = ?)
                 ${companyId ? 'OR (pr_employee_id IS NULL AND pr_company_id = ?)' : ''}
               )
             ORDER BY CASE WHEN pr_employee_id IS NOT NULL THEN 0 ELSE 1 END ASC, CASE WHEN pr_ot_date IS NOT NULL THEN 0 ELSE 1 END ASC, COALESCE(DATE(pr_ot_date), DATE(pr_created_at)) DESC, pr_ot_rule_id DESC`,
            companyId ? [empId, altId, companyId] : [empId, altId]
        );
        const activeRule = rules?.find((r: any) => Number(r.pr_is_active) === 1)
            || rules?.find((r: any) => r.pr_is_active === null || r.pr_is_active === undefined)
            || null;

        // Effective date from which OT rule applies; past dates remain unchanged
        const fromDate = effectiveFromDate
            ? effectiveFromDate.split('T')[0]
            : (activeRule?.pr_ot_date_str ? activeRule.pr_ot_date_str : null);

        // Fetch employee master info (company_id, full day hours, OT status)
        const [empRows]: any = await connection.query(
            `SELECT pr_full_day_hours, pr_company_id, pr_ot_applicable,
                    DATE_FORMAT(pr_ot_date, '%Y-%m-%d') as pr_ot_date_str
             FROM pr_employee_master 
             WHERE id = ? OR pr_employee_id = ? LIMIT 1`,
            [empId, altId]
        );
        const empMaster = empRows?.[0] || {};
        const effectiveOtApp = otApplicable ?? empMaster.pr_ot_applicable ?? 'NO';
        const isOtYes = String(effectiveOtApp).toUpperCase() === 'YES';

        if (!isOtYes) {
            // Strictly NO OT: Reset overtime hours starting from the effective from date only; past months kept same
            let noOtQuery = `UPDATE pr_attendance 
                 SET pr_overtime_hours = 0 
                 WHERE (pr_employee_id = ? OR pr_employee_id = ?)`;
            const noOtParams: any[] = [empId, altId];
            if (fromDate) {
                noOtQuery += ` AND pr_attendance_date >= ?`;
                noOtParams.push(fromDate);
            }
            const [res]: any = await connection.query(noOtQuery, noOtParams);
            return { updatedCount: res?.affectedRows || 0 };
        }

        const cId = empMaster.pr_company_id || companyId;

        // Fetch company full day hours
        let compFullDayHours = 0;
        try {
            const [compRows]: any = await connection.query(
                'SELECT pr_full_day_hours FROM pr_company_master WHERE pr_company_id = ? LIMIT 1',
                [cId]
            );
            if (compRows?.[0]?.pr_full_day_hours) {
                compFullDayHours = parseFloat(compRows[0].pr_full_day_hours) || 0;
            }
        } catch (_) {}

        // Fetch attendance records on or after effective from date that have both IN and OUT punches
        let attQuery = `SELECT 
                 a.pr_attendance_id,
                 DATE_FORMAT(a.pr_attendance_date, '%Y-%m-%d') as pr_attendance_date,
                 a.pr_check_in,
                 a.pr_check_out,
                 a.pr_work_hours,
                 a.pr_overtime_hours,
                 a.pr_full_day_hours,
                 a.pr_status,
                 a.pr_attendance_detail,
                 s.pr_start_time,
                 s.pr_end_time,
                 s.pr_grace_out_minutes,
                 s.pr_is_saturday_short_day,
                 s.pr_short_days,
                 s.pr_saturday_start_time,
                 s.pr_saturday_end_time,
                 s.pr_saturday_grace_out_minutes,
                 s.pr_saturday_full_day_hours,
                 s.pr_is_night_shift
             FROM pr_attendance a
             LEFT JOIN pr_shift_assignment sa 
                 ON (sa.pr_employee_id = a.pr_employee_id OR sa.pr_employee_id = ? OR sa.pr_employee_id = ?)
                 AND a.pr_attendance_date BETWEEN sa.pr_from_date AND sa.pr_to_date
                 AND sa.pr_is_active = 1
             LEFT JOIN pr_shift_master s 
                 ON s.pr_shift_id = sa.pr_shift_id AND s.pr_is_active = 1
             WHERE (a.pr_employee_id = ? OR a.pr_employee_id = ?)
               AND a.pr_check_in IS NOT NULL AND a.pr_check_in != '' AND a.pr_check_in != '00:00:00'
               AND a.pr_check_out IS NOT NULL AND a.pr_check_out != '' AND a.pr_check_out != '00:00:00'
               AND a.pr_check_out != a.pr_check_in
               AND a.pr_status NOT IN ('HOLIDAY', 'WEEK_OFF', 'WO', 'MISSED_IN', 'MISSED_OUT')`;

        const queryParams: any[] = [empId, altId, empId, altId];
        if (fromDate) {
            attQuery += ` AND a.pr_attendance_date >= ?`;
            queryParams.push(fromDate);
        }

        let attRows: any[] = [];
        try {
            const [res]: any = await connection.query(attQuery, queryParams);
            attRows = res || [];
        } catch (err: any) {
            if (err?.code === 'ER_BAD_FIELD_ERROR' || err?.errno === 1054) {
                const fallbackAttSql = attQuery
                    .replace('s.pr_short_days,', '')
                    .replace('s.pr_saturday_grace_out_minutes,', '')
                    .replace('s.pr_saturday_full_day_hours,', '');
                const [res]: any = await connection.query(fallbackAttSql, queryParams);
                attRows = res || [];
            } else {
                throw err;
            }
        }

        let count = 0;
        for (const att of attRows) {
            // Skip if there was a manual override note
            if (String(att.pr_attendance_detail || '').includes('Manual OT Override')) {
                continue;
            }

            const fullTarget = parseFloat(String(compFullDayHours || att.pr_full_day_hours || 0)) || 0;
            const resolvedRule = resolveEffectiveOvertimeRuleForDate(
                (rules || []) as OvertimeRuleRecord[],
                att.pr_attendance_date,
                {
                    empOtApplicable: effectiveOtApp,
                    empOtDate: empMaster.pr_ot_date_str || fromDate,
                    storedOtHours: att.pr_overtime_hours,
                }
            );

            const evalRes = evaluateDailyAttendanceOvertime({
                date: att.pr_attendance_date,
                status: att.pr_status,
                checkIn: att.pr_check_in,
                checkOut: att.pr_check_out,
                workHours: att.pr_work_hours,
                storedOtHours: att.pr_overtime_hours,
                fullDayHours: fullTarget,
                attendanceDetail: att.pr_attendance_detail,
                shift: (att.pr_start_time && att.pr_end_time) ? {
                    pr_start_time: att.pr_start_time,
                    pr_end_time: att.pr_end_time,
                    pr_grace_out_minutes: Number(att.pr_grace_out_minutes) || 0,
                    pr_is_saturday_short_day: att.pr_is_saturday_short_day,
                    pr_short_days: att.pr_short_days,
                    pr_saturday_start_time: att.pr_saturday_start_time,
                    pr_saturday_end_time: att.pr_saturday_end_time,
                    pr_saturday_grace_out_minutes: att.pr_saturday_grace_out_minutes,
                    pr_saturday_full_day_hours: att.pr_saturday_full_day_hours,
                    pr_is_night_shift: att.pr_is_night_shift,
                } : null,
                resolvedRule,
            });

            await connection.query(
                'UPDATE pr_attendance SET pr_overtime_hours = ? WHERE pr_attendance_id = ?',
                [evalRes.eligibleOtHours, att.pr_attendance_id]
            );
            count++;
        }

        return { updatedCount: count };
    } catch (err) {
        console.error('Error in recalculateEmployeeAttendanceOvertime:', err);
        return { updatedCount: 0 };
    }
}


