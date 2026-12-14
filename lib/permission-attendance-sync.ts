import pool from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import {
    evaluatePermissionWaiver,
    getEmployeeShiftForDate,
    getPermissionDurationHours,
    isShiftNightShift,
    timeToMinutes,
} from '@/lib/shift-attendance';
import { recalculateEmployeePenaltyTimeline } from '@/lib/late-penalty-service';

export interface ApprovedPermissionSyncParams {
    employeeId: number | string;
    date: string;
    fromTime?: string | null;
    toTime?: string | null;
    durationMinutes?: number | null;
}

/**
 * Automatically applies an APPROVED permission to an existing attendance record
 * and recalculates the employee's late/early-exit penalty timeline from that date onward.
 */
export async function syncApprovedPermissionToAttendance(
    params: ApprovedPermissionSyncParams
): Promise<void> {
    const dateStr = String(params.date || '').split('T')[0];
    if (!params.employeeId || !dateStr) return;

    const [empRows] = await pool.query<RowDataPacket[]>(
        `SELECT e.id, e.pr_employee_id, e.pr_company_id, c.pr_full_day_hours
         FROM pr_employee_master e
         LEFT JOIN pr_company_master c ON e.pr_company_id = c.pr_company_id
         WHERE e.pr_employee_id = ? OR e.id = ?
         LIMIT 1`,
        [params.employeeId, params.employeeId]
    );
    if (!empRows || empRows.length === 0) return;

    const emp = empRows[0];
    const canonicalEmpId = Number(emp.pr_employee_id ?? emp.id);
    const altEmpId = Number(emp.id ?? canonicalEmpId);
    const companyId = Number(emp.pr_company_id || 0);
    const companyFullDayHours = Number(emp.pr_full_day_hours || 0);

    const [attRows] = await pool.query<RowDataPacket[]>(
        `SELECT *
         FROM pr_attendance
         WHERE (pr_employee_id = ? OR pr_employee_id = ?)
           AND DATE(pr_attendance_date) = ?
         LIMIT 1`,
        [canonicalEmpId, altEmpId, dateStr]
    );
    if (!attRows || attRows.length === 0) {
        return;
    }

    const att = attRows[0];
    const checkIn = att.pr_check_in ? String(att.pr_check_in) : null;
    const checkOut = att.pr_check_out ? String(att.pr_check_out) : null;
    if (!checkIn) {
        return;
    }

    const shift = await getEmployeeShiftForDate(canonicalEmpId, dateStr);
    const shiftStartStr = shift?.pr_start_time || '09:30';
    const shiftEndStr = shift?.pr_end_time || '18:30';
    const shiftStartM = timeToMinutes(shiftStartStr);
    let shiftEndM = timeToMinutes(shiftEndStr);
    const isNightShift = isShiftNightShift(shift) || shiftEndM < shiftStartM;
    if (shiftEndM < shiftStartM) shiftEndM += 1440;

    const totalGraceIn = shift?.pr_shift_grace_in_minutes ?? shift?.pr_grace_in_minutes ?? 0;
    const totalGraceOut = shift?.pr_shift_grace_out_minutes ?? shift?.pr_grace_out_minutes ?? 0;
    const breakHours = (shift?.pr_break_minutes || 0) / 60;
    const shiftHours = Math.max(0, (shiftEndM - shiftStartM) / 60 - breakHours);
    const targetHours = companyFullDayHours > 0 ? companyFullDayHours : (shiftHours > 0 ? shiftHours : 9);

    let normalizedPermFrom = params.fromTime || null;
    let normalizedPermTo = params.toTime || null;
    if (!isNightShift) {
        let permFromM = normalizedPermFrom ? timeToMinutes(normalizedPermFrom) : null;
        let permToM = normalizedPermTo ? timeToMinutes(normalizedPermTo) : null;
        if (permFromM !== null && shiftStartM >= 480 && permFromM < shiftStartM - 60 && permFromM < 480) {
            permFromM += 720;
            if (permToM !== null && permToM < 480) {
                permToM += 720;
            }
            const toHHMM = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00`;
            normalizedPermFrom = toHHMM(permFromM);
            if (permToM !== null) normalizedPermTo = toHHMM(permToM);
        }
    }

    let isLate = Number(att.pr_is_late) === 1;
    let isEarlyExit = Number(att.pr_is_early_exit) === 1;
    const waiver = evaluatePermissionWaiver({
        checkInTime: checkIn,
        checkOutTime: checkOut,
        permFromTime: normalizedPermFrom,
        permToTime: normalizedPermTo,
        shift: shift || { pr_start_time: shiftStartStr, pr_end_time: shiftEndStr, pr_grace_in_minutes: totalGraceIn, pr_grace_out_minutes: totalGraceOut, pr_is_night_shift: isNightShift },
        isLateOrPenalty: isLate,
        isEarlyOrPenalty: isEarlyExit,
        strictBoundary: false,
    });
    const lateWaived = waiver.lateWaived;
    const earlyWaived = waiver.earlyWaived;
    if (lateWaived) isLate = false;
    if (earlyWaived) isEarlyExit = false;

    let detail = String(att.pr_attendance_detail || '').trim();
    if (lateWaived) {
        detail = detail
            .replace(/\s*\[LATE[^\]]*\]/gi, '')
            .replace(/\s*\[(?:HALF_DAY|ABSENT)\s*-\s*Late Penalty[^\]]*\]/gi, '')
            .trim();
        if (!detail.includes('[Late Waived]')) {
            detail = detail ? `${detail} [Late Waived]` : '[Late Waived]';
        }
    }
    if (earlyWaived) {
        detail = detail
            .replace(/\s*\[EARLY EXIT[^\]]*\]/gi, '')
            .replace(/\s*\[(?:HALF_DAY|ABSENT)\s*-\s*Early Exit Penalty[^\]]*\]/gi, '')
            .trim();
        if (!detail.includes('[Early Exit Waived]')) {
            detail = detail ? `${detail} [Early Exit Waived]` : '[Early Exit Waived]';
        }
    }
    if (!lateWaived && !earlyWaived && !detail.includes('[Permission Approved]')) {
        detail = detail ? `${detail} [Permission Approved]` : '[Permission Approved]';
    }

    const workHours = Number(att.pr_work_hours || 0);
    const permHours =
        params.durationMinutes && Number(params.durationMinutes) > 0
            ? Number(params.durationMinutes) / 60
            : getPermissionDurationHours(normalizedPermFrom, normalizedPermTo);
    const effectiveWorkHours = workHours + permHours;

    let newStatus = String(att.pr_status || 'PRESENT').toUpperCase().trim();
    if (lateWaived || earlyWaived || permHours > 0) {
        if (effectiveWorkHours >= targetHours - 0.1) {
            newStatus = 'PRESENT';
        } else if (effectiveWorkHours >= targetHours * 0.5) {
            newStatus = 'HALF_DAY';
        } else {
            newStatus = 'ABSENT';
        }
        detail = detail.replace(/\s*\(half day\)/gi, '').trim();
    }

    const hadPenaltyCleared = lateWaived || earlyWaived;

    await pool.query(
        `UPDATE pr_attendance
         SET pr_status = ?,
             pr_is_late = ?,
             pr_is_early_exit = ?,
             pr_late_occurrence_count = ?,
             pr_early_exit_occurrence_count = ?,
             pr_penalty_days = ?,
             pr_penalty_reason = ?,
             pr_pre_penalty_status = ?,
             pr_attendance_detail = ?
         WHERE pr_attendance_id = ?`,
        [
            newStatus,
            isLate ? 1 : 0,
            isEarlyExit ? 1 : 0,
            isLate ? att.pr_late_occurrence_count : null,
            isEarlyExit ? att.pr_early_exit_occurrence_count : null,
            hadPenaltyCleared && !isLate && !isEarlyExit ? 0 : att.pr_penalty_days,
            hadPenaltyCleared && !isLate && !isEarlyExit ? null : att.pr_penalty_reason,
            newStatus === 'PRESENT' ? null : att.pr_pre_penalty_status,
            detail,
            att.pr_attendance_id,
        ]
    );

    if (companyId > 0) {
        await recalculateEmployeePenaltyTimeline({
            companyId,
            employeeId: canonicalEmpId,
            fromDate: dateStr,
        });
    }
}

