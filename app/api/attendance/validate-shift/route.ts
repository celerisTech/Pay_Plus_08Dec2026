import { NextResponse } from 'next/server';
import pool, { RowDataPacket, DBConnection, ensureCompanyAutoSundayCol, ensureCompanyAttendanceSettingsCols } from '@/lib/db';
import { isManualAttendanceRow } from '@/lib/manual-attendance-protection';
import {
    getEmployeeShiftForDate,
    determineAttendanceStatus,
    calculateWorkHours,
    calculateActualWorkFromBiometricLogs,
    calculateOvertimeHoursAfterShiftEnd,
    generateAttendanceDetail,
    getApprovedPermission,
    countPreviousLateOccurrences,
    countPreviousEarlyExitOccurrences,
    countMonthlyPermissionUsage,
    countMonthlyTotalPermissionUsage,
    getPermissionDurationHours,
    getShiftDurationHours,
    timeToMinutes,
    formatHoursToHM
} from '@/lib/shift-attendance';
import {
    ensurePenaltySchema,
    recalculateEmployeesFromEarliestDates,
} from '@/lib/late-penalty-service';
import { getOvertimeRules } from '@/lib/db-payroll';
import {
    findApplicableHolidayForEmployee,
    holidayStatusAndDetail,
    isAutoSundayWeekOffForDate,
    HolidayMasterLike,
} from '@/lib/holiday-utils';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
    let conn: DBConnection | null = null;
    try {
        const body = await req.json();
        const { employeeId, attendanceDate, fromDate, toDate, companyId } = body;

        conn = await pool.getConnection();
        await ensureCompanyAutoSundayCol(conn);
        await ensureCompanyAttendanceSettingsCols(conn);
        let query = `
            SELECT 
                a.pr_attendance_id,
                a.pr_employee_id,
                a.pr_company_id,
                a.pr_attendance_date,
                a.pr_check_in,
                a.pr_check_out,
                a.pr_work_hours,
                COALESCE(
                    NULLIF(comp.pr_full_day_hours, 0),
                    NULLIF(a.pr_full_day_hours, 0),
                    8
                ) as pr_full_day_hours,
                a.pr_status,
                a.pr_created_by,
                a.pr_updated_by,
                a.pr_attendance_detail,
                e.pr_employee_id as biometric_id,
                e.pr_date_of_joining,
                d.pr_department_name,
                COALESCE(comp.pr_auto_sunday_week_off, 0) as pr_auto_sunday_week_off,
                DATE_FORMAT(comp.pr_auto_sunday_week_off_until, '%Y-%m-%d') as pr_auto_sunday_week_off_until,
                comp.pr_auto_sunday_week_off_history,
                COALESCE(comp.pr_protect_manual_attendance_sync, 0) as pr_protect_manual_attendance_sync
            FROM pr_attendance a
            INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('a', 'e', { preference: 'business_first', castAsChar: true })}
            LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
            LEFT JOIN pr_company_master comp ON comp.pr_company_id = a.pr_company_id
            WHERE 1 = 1 AND e.pr_employee_type != 'DRIVER'
            AND (e.pr_date_of_joining IS NULL OR a.pr_attendance_date >= DATE(e.pr_date_of_joining))
        `;
        const params: any[] = [];

        if (employeeId) {
            query += ` AND a.pr_employee_id = ? `;
            params.push(employeeId);
        }

        if (fromDate && toDate) {
            query += ` AND a.pr_attendance_date BETWEEN ? AND ? `;
            params.push(fromDate, toDate);
        } else if (attendanceDate) {
            query += ` AND a.pr_attendance_date = ? `;
            params.push(attendanceDate);
        }

        if (companyId) {
            query += ` AND a.pr_company_id = ? `;
            params.push(companyId);
        }

        if (!employeeId && !attendanceDate && !fromDate && !toDate && !companyId) {
            query += ` AND a.pr_attendance_date >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)`;
        }

        query += ` ORDER BY a.pr_attendance_date ASC, a.pr_employee_id ASC`;

        const [records] = await conn.query<RowDataPacket[]>(query, params);

        // Fetch Penalty Rules globally
        const [penaltyRulesRows] = await conn.query<RowDataPacket[]>(
            'SELECT * FROM pr_late_penalty_rules WHERE pr_is_active = 1'
        );
        const penaltyRulesMap = new Map();
        penaltyRulesRows.forEach(r => penaltyRulesMap.set(r.pr_company_id, r));

        // Fetch Holidays globally for department-aware mapping
        const [holidayRows] = await conn.query<RowDataPacket[]>(
            `SELECT pr_holiday_id, pr_company_id, pr_holiday_name,
                    DATE_FORMAT(pr_holiday_date, '%Y-%m-%d') as pr_holiday_date,
                    pr_applicable_branch, pr_is_active
             FROM pr_holiday_master WHERE pr_is_active = 1`
        );
        const holidaysByCompany = new Map<number, HolidayMasterLike[]>();
        holidayRows.forEach(h => {
            const cIdKey = Number(h.pr_company_id || 0);
            if (!holidaysByCompany.has(cIdKey)) holidaysByCompany.set(cIdKey, []);
            holidaysByCompany.get(cIdKey)!.push(h as HolidayMasterLike);
        });

        let updatedCount = 0;
        let onLeaveCount = 0;
        const recalcByCompany = new Map<number, Array<{ employeeId: number | string; date: string }>>();
        const pushRecalc = (compId: number, empId: number | string, dStr: string) => {
            if (!recalcByCompany.has(compId)) recalcByCompany.set(compId, []);
            recalcByCompany.get(compId)!.push({ employeeId: empId, date: dStr });
        };

        await conn.beginTransaction();
        await ensurePenaltySchema(conn);

        for (const record of records) {
            if (Number(record.pr_protect_manual_attendance_sync || 0) === 1 && isManualAttendanceRow(record)) {
                continue;
            }

            const dateStr = record.pr_attendance_date instanceof Date
                ? `${record.pr_attendance_date.getFullYear()}-${String(record.pr_attendance_date.getMonth() + 1).padStart(2, '0')}-${String(record.pr_attendance_date.getDate()).padStart(2, '0')}`
                : String(record.pr_attendance_date).split(' ')[0];

            const cId = record.pr_company_id;
            const pRule = penaltyRulesMap.get(cId);

            const penaltyDays = Number(pRule?.pr_permission_penalty_days ?? 0);

            // 1. SYNC LEAVE FIRST (Don't validate shift for people on leave)
            const [leaveAllocation] = await conn.query<RowDataPacket[]>(
                `SELECT pr_leave_category FROM pr_leave_allocation 
                 WHERE pr_employee_id = ? AND ? BETWEEN pr_from_date AND pr_to_date AND pr_is_active = 1 LIMIT 1`,
                [record.pr_employee_id, dateStr]
            );

            const [leaveRequest] = await conn.query<RowDataPacket[]>(
                `SELECT LTM.pr_leave_name FROM pr_leave_request LR
                 JOIN pr_leave_type_master LTM ON LR.pr_leave_type_id = LTM.pr_leave_type_id
                 WHERE LR.pr_employee_id = ? AND ? BETWEEN LR.pr_from_date AND LR.pr_to_date 
                 AND LR.pr_status = 'APPROVED' LIMIT 1`,
                [record.pr_employee_id, dateStr]
            );

            if (leaveAllocation.length > 0 || leaveRequest.length > 0) {
                const leaveStatus = leaveRequest[0]?.pr_leave_name || leaveAllocation[0]?.pr_leave_category || 'Leave';
                await conn.query(
                    'UPDATE pr_attendance SET pr_status = ?, pr_attendance_detail = ?, pr_is_late = 0, pr_is_early_exit = 0, pr_late_occurrence_count = NULL, pr_early_exit_occurrence_count = NULL, pr_penalty_days = 0, pr_penalty_reason = NULL, pr_pre_penalty_status = NULL, pr_pre_penalty_ot_hours = NULL WHERE pr_attendance_id = ?',
                    [leaveStatus, `On Leave: ${leaveStatus}`, record.pr_attendance_id]
                );
                pushRecalc(Number(cId), record.pr_employee_id, dateStr);
                onLeaveCount++;
                continue;
            }

            const shift = await getEmployeeShiftForDate(record.pr_employee_id, dateStr);
            let checkInTime = null;
            let checkOutTime = null;
            let workHours = 0;
            let otHoursFromBio = 0;

            if (shift) {
                // Determine work hours intelligently from logs (Respects BREAKS)
                const biometricId = record.biometric_id;

                const otRules = await getOvertimeRules(cId, record.pr_employee_id, dateStr);
                const includePreShiftOt = otRules ? (otRules.pr_include_pre_shift_ot === 1) : false;

                const actualWork = await calculateActualWorkFromBiometricLogs(biometricId, dateStr, cId, shift, includePreShiftOt);

                if (actualWork.firstIn || actualWork.lastOut) {
                    checkInTime = actualWork.firstIn;
                    checkOutTime = actualWork.lastOut || null;
                    workHours = actualWork.workHours || 0;
                    otHoursFromBio = actualWork.otHours || 0;
                } else {
                    // Fallback to existing manual times if no logs (uncommon but possible)
                    if (record.pr_check_in) checkInTime = record.pr_check_in.toString().split(' ').pop();
                    if (record.pr_check_out) checkOutTime = record.pr_check_out.toString().split(' ').pop();
                    if (checkInTime && checkOutTime) {
                        workHours = calculateWorkHours(checkInTime, checkOutTime, shift);
                    }
                }

                // Debounce double punches within 5 minutes
                if (checkInTime && checkOutTime) {
                    const inM = timeToMinutes(checkInTime);
                    let outM = timeToMinutes(checkOutTime);
                    if (outM < inM) outM += 1440;
                    if ((outM - inM) < 5) {
                        checkOutTime = null;
                        workHours = 0;
                        otHoursFromBio = 0;
                    }
                }

                if (!checkInTime && !checkOutTime) {
                    const matchedHoliday = findApplicableHolidayForEmployee(
                        holidaysByCompany.get(Number(cId)) || [],
                        dateStr,
                        record.pr_department_name
                    );
                    const dateObj = new Date(dateStr + 'T00:00:00');
                    const isSunday = dateObj.getDay() === 0;
                    const autoSundayWO = isAutoSundayWeekOffForDate(record, dateStr);
                    const isExistingOD = record.pr_status === 'OD' || record.pr_status === 'ON_DUTY';

                    if (matchedHoliday) {
                        const holInfo = holidayStatusAndDetail(matchedHoliday.pr_holiday_name);
                        await conn.query(
                            'UPDATE pr_attendance SET pr_status = ?, pr_work_hours = 0, pr_overtime_hours = 0, pr_attendance_detail = ? WHERE pr_attendance_id = ?',
                            [holInfo.status, holInfo.detail, record.pr_attendance_id]
                        );
                    } else if (isSunday && autoSundayWO) {
                        await conn.query(
                            'UPDATE pr_attendance SET pr_status = "WEEK_OFF", pr_work_hours = 0, pr_overtime_hours = 0, pr_attendance_detail = "Weekly Off (Sunday)" WHERE pr_attendance_id = ?',
                            [record.pr_attendance_id]
                        );
                    } else if (isExistingOD) {
                        await conn.query(
                            'UPDATE pr_attendance SET pr_status = "OD", pr_work_hours = 0, pr_overtime_hours = 0, pr_attendance_detail = COALESCE(pr_attendance_detail, "On Duty (OD)") WHERE pr_attendance_id = ?',
                            [record.pr_attendance_id]
                        );
                    } else {
                        // Reset to Absent if no punches found on a normal working day
                        await conn.query(
                            'UPDATE pr_attendance SET pr_status = "ABSENT", pr_work_hours = 0, pr_overtime_hours = 0, pr_attendance_detail = "No punches found", pr_is_late = 0, pr_is_early_exit = 0, pr_late_occurrence_count = NULL, pr_early_exit_occurrence_count = NULL, pr_penalty_days = 0, pr_penalty_reason = NULL, pr_pre_penalty_status = NULL, pr_pre_penalty_ot_hours = NULL WHERE pr_attendance_id = ?',
                            [record.pr_attendance_id]
                        );
                    }
                    pushRecalc(Number(cId), record.pr_employee_id, dateStr);
                    updatedCount++;
                    continue;
                }

                const permission = await getApprovedPermission(record.pr_employee_id, dateStr);
                const permissionHours = permission
                    ? getPermissionDurationHours(permission.pr_from_time, permission.pr_to_time)
                    : 0;

                const full = Number(record.pr_full_day_hours) || 0;
                const effectiveWorkHours = workHours + permissionHours;
                const statusResult = determineAttendanceStatus(checkInTime, checkOutTime, shift, full, effectiveWorkHours, penaltyDays, dateStr);

                let status = statusResult.status;
                let isLate = statusResult.isLate;
                let isEarlyExit = statusResult.isEarlyExit;
                let notes = '';
                let strictPenaltyApplied = false;

                // Status, isLate, and isEarlyExit are computed accurately by determineAttendanceStatus
                // using combined grace periods (Shift Master Grace + Penalty Rule Grace)
                if (isLate) {
                    notes += ' [LATE]';
                }
                if (isEarlyExit) {
                    notes += ' [EARLY EXIT]';
                }

                // --- PERMISSION WAIVING & LIMITS ---
                if ((isLate || statusResult.isPenaltyLate) && permission) {
                    const [permMaster] = await conn.query<RowDataPacket[]>(
                        'SELECT pr_max_count_per_month FROM pr_permission_master WHERE pr_permission_id = ?',
                        [permission.pr_permission_category_id]
                    );
                    const currentUsage = await countMonthlyPermissionUsage(record.pr_employee_id, permission.pr_permission_category_id, dateStr);
                    const maxCount = permMaster[0]?.pr_max_count_per_month || 0;

                    if (maxCount > 0 && (currentUsage + 1) > maxCount) {
                        if (penaltyDays > 0) {
                            if (penaltyDays >= 1.0) {
                                status = 'ABSENT';
                            } else if (status !== 'ABSENT') {
                                status = 'HALF_DAY';
                            }
                            isLate = false;
                            notes += ` [Penalty - Permission Limit ${currentUsage + 1}/${maxCount}]`;
                        } else {
                            isLate = false;
                            notes += ` [Permission Limit ${currentUsage + 1}/${maxCount} Exceeded - No Penalty Configured]`;
                        }
                    } else {
                        isLate = false;
                        notes += ' [Late Waived]';
                    }
                }

                if ((isEarlyExit || statusResult.isPenaltyEarly) && permission) {
                    isEarlyExit = false;
                    notes += ' [Early Exit Waived]';
                }

                if (notes.includes('[Late Waived]') || notes.includes('[Early Exit Waived]')) {
                    const shiftDuration = getShiftDurationHours(shift);
                    const target = shiftDuration > 0 ? shiftDuration : full;

                    if (effectiveWorkHours >= target) status = 'PRESENT';
                    else if (effectiveWorkHours >= target * 0.5) status = 'HALF_DAY';
                    else status = 'ABSENT';

                    notes = notes.replace(/ \[HALF_DAY - Exceeded Late Limit\]/g, '');
                    notes = notes.replace(/ \[ABSENT - Exceeded Late Limit\]/g, '');
                    notes = notes.replace(/ \[HALF_DAY - Exceeded Early Exit Limit\]/g, '');
                    notes = notes.replace(/ \[ABSENT - Exceeded Early Exit Limit\]/g, '');
                }

                // --- OCCURRENCE COUNTS (handled continuously across months via recalculateEmployeesFromEarliestDates) ---
                let lateOccurrenceCount: string | null = null;
                let earlyExitOccurrenceCount: string | null = null;

                // Final safety: ABSENT records without check-in should not have Late/Early flags
                if (status === 'ABSENT' && !checkInTime) {
                    isLate = false;
                    isEarlyExit = false;
                    lateOccurrenceCount = null;
                    earlyExitOccurrenceCount = null;
                    notes = notes.replace(/ \[LATE [^\]]+\]/g, '');
                    notes = notes.replace(/ \[EARLY EXIT [^\]]+\]/g, '');
                }

                // Final OT Check
                let finalOT = 0;
                if (status === 'PRESENT') {
                    const otRules = await getOvertimeRules(cId, record.pr_employee_id, dateStr);
                    if (otRules && String(otRules.pr_ot_applicable || 'YES').toUpperCase() !== 'NO') {
                        const includePreShiftOt = (otRules.pr_include_pre_shift_ot === 1);
                        finalOT = otHoursFromBio > 0 ? otHoursFromBio : calculateOvertimeHoursAfterShiftEnd(checkOutTime, shift, checkInTime, includePreShiftOt, dateStr);

                        if (finalOT < (otRules.pr_min_working_hours || 0)) finalOT = 0;
                        else if (otRules.pr_max_ot_hours > 0) finalOT = Math.min(finalOT, otRules.pr_max_ot_hours);
                    } else {
                        finalOT = 0;
                    }
                }

                const detail = generateAttendanceDetail(checkInTime, checkOutTime, shift, workHours, full, status, isLate, isEarlyExit) + notes;

                await conn.query(
                    `UPDATE pr_attendance SET 
                        pr_check_in = ?, pr_check_out = ?, pr_status = ?, 
                        pr_work_hours = ?, pr_overtime_hours = ?, pr_attendance_detail = ?, 
                        pr_is_late = ?, pr_is_early_exit = ?,
                        pr_late_occurrence_count = ?, pr_early_exit_occurrence_count = ?,
                        pr_penalty_days = 0, pr_penalty_reason = NULL,
                        pr_pre_penalty_status = NULL, pr_pre_penalty_ot_hours = NULL,
                        pr_updated_at = NOW(), pr_updated_by = 'VALIDATE_SHIFT'
                     WHERE pr_attendance_id = ?`,
                    [checkInTime, checkOutTime, status, workHours, finalOT, detail, isLate ? 1 : 0, isEarlyExit ? 1 : 0, lateOccurrenceCount, earlyExitOccurrenceCount, record.pr_attendance_id]
                );
                pushRecalc(Number(cId), record.pr_employee_id, dateStr);
                updatedCount++;
            } else {
                // NO SHIFT FALLBACK
                const fullHours = record.pr_full_day_hours || 0;
                const biometricId = record.biometric_id;

                const otRules = await getOvertimeRules(cId, record.pr_employee_id, dateStr);
                const includePreShiftOt = otRules ? (otRules.pr_include_pre_shift_ot === 1) : false;

                const actualWork = await calculateActualWorkFromBiometricLogs(biometricId, dateStr, cId, null, includePreShiftOt);
                const permission = await getApprovedPermission(record.pr_employee_id, dateStr);
                const permissionHours = permission
                    ? getPermissionDurationHours(permission.pr_from_time, permission.pr_to_time)
                    : 0;

                // 1. Calculate status and harmonize missing checkout
                checkInTime = null;
                checkOutTime = null;
                if (actualWork.firstIn || actualWork.lastOut) {
                    checkInTime = actualWork.firstIn;
                    checkOutTime = actualWork.lastOut || null;
                    workHours = actualWork.workHours || 0;
                } else {
                    if (record.pr_check_in) checkInTime = record.pr_check_in.toString().split(' ').pop();
                    if (record.pr_check_out) checkOutTime = record.pr_check_out.toString().split(' ').pop();
                    if (checkInTime && checkOutTime) {
                        const startM = timeToMinutes(checkInTime);
                        let endM = timeToMinutes(checkOutTime);
                        if (endM < startM) endM += 1440;
                        workHours = Math.round(((endM - startM) / 60) * 100) / 100;
                    }
                }

                if (checkInTime && checkOutTime) {
                    const startM = timeToMinutes(checkInTime);
                    let endM = timeToMinutes(checkOutTime);
                    if (endM < startM) endM += 1440;
                    if ((endM - startM) < 15) {
                        checkOutTime = null;
                        workHours = 0;
                    }
                }

                const hasCheckIn = !!checkInTime && checkInTime !== '00:00:00';
                const hasCheckOut = !!checkOutTime && checkOutTime !== '00:00:00' && checkOutTime !== checkInTime;

                if (!hasCheckIn && !hasCheckOut) {
                    const matchedHoliday = findApplicableHolidayForEmployee(
                        holidaysByCompany.get(Number(cId)) || [],
                        dateStr,
                        record.pr_department_name
                    );
                    const dateObj = new Date(dateStr + 'T00:00:00');
                    const isSunday = dateObj.getDay() === 0;
                    const autoSundayWO = isAutoSundayWeekOffForDate(record, dateStr);
                    const isExistingOD = record.pr_status === 'OD' || record.pr_status === 'ON_DUTY';

                    if (matchedHoliday) {
                        const holInfo = holidayStatusAndDetail(matchedHoliday.pr_holiday_name);
                        await conn.query(
                            `UPDATE pr_attendance SET pr_work_hours = 0, pr_overtime_hours = 0, pr_status = ?, pr_attendance_detail = ?, pr_is_late = 0, pr_is_early_exit = 0, pr_late_occurrence_count = NULL WHERE pr_attendance_id = ?`,
                            [holInfo.status, holInfo.detail, record.pr_attendance_id]
                        );
                        updatedCount++;
                        continue;
                    } else if (isSunday && autoSundayWO) {
                        await conn.query(
                            `UPDATE pr_attendance SET pr_work_hours = 0, pr_overtime_hours = 0, pr_status = 'WEEK_OFF', pr_attendance_detail = 'Weekly Off (Sunday)', pr_is_late = 0, pr_is_early_exit = 0, pr_late_occurrence_count = NULL WHERE pr_attendance_id = ?`,
                            [record.pr_attendance_id]
                        );
                        updatedCount++;
                        continue;
                    } else if (isExistingOD) {
                        await conn.query(
                            `UPDATE pr_attendance SET pr_work_hours = 0, pr_overtime_hours = 0, pr_status = 'OD', pr_attendance_detail = COALESCE(pr_attendance_detail, 'On Duty (OD)'), pr_is_late = 0, pr_is_early_exit = 0, pr_late_occurrence_count = NULL WHERE pr_attendance_id = ?`,
                            [record.pr_attendance_id]
                        );
                        updatedCount++;
                        continue;
                    }
                }

                let status = 'ABSENT';
                let notes = '';
                if (hasCheckIn && hasCheckOut) {
                    const effectiveWorkHours = workHours + permissionHours;
                    // Strictly requires full hours without rule grace override
                    const presThresh = fullHours;

                    if (effectiveWorkHours >= presThresh) {
                        status = 'PRESENT';
                    } else if (!pRule && !permission) {
                        // User requirement: No shift, No rule, No permission
                        // Any work less than full hours is HALF_DAY
                        status = (effectiveWorkHours > 0) ? 'HALF_DAY' : 'ABSENT';
                        if (status === 'HALF_DAY') notes += ' [HALF_DAY - Insufficient hours]';
                    } else if (effectiveWorkHours >= (fullHours * 0.5)) {
                        status = 'HALF_DAY';
                    } else {
                        status = 'ABSENT';
                    }
                } else if (hasCheckIn) {
                    const checkInStr = checkInTime || '';
                    let rawIn = checkInStr.includes(' ') ? checkInStr.split(' ')[1] : checkInStr;
                    const parts = rawIn.split(':');
                    if (parts.length === 2) rawIn = `${rawIn}:00`;

                    const now = new Date();
                    const checkInDateTime = new Date(`${dateStr}T${rawIn || '00:00:00'}`);
                    const diffHours = (now.getTime() - checkInDateTime.getTime()) / (1000 * 60 * 60);

                    status = (diffHours >= 24) ? 'ABSENT' : 'PRESENT';
                    notes += ' [Missing Check-out]';
                } else if (hasCheckOut) {
                    status = 'ABSENT';
                    notes += ' [Missing Check-in]';
                }

                let ot = otRules ? Math.max(0, workHours - fullHours) : 0;
                if (otRules && otRules.pr_max_ot_hours > 0) {
                    ot = Math.min(ot, otRules.pr_max_ot_hours);
                }

                // 2. Penalty rules for No-Shift (duration-based, no rule grace)
                let isLate = false;
                if (pRule && pRule.pr_is_active && (status === 'PRESENT' || status === 'HALF_DAY') && hasCheckOut) {
                    if ((workHours + permissionHours) < fullHours) {
                        isLate = true;
                    }
                }

                let lateOccurrenceCount: string | null = null;

                if (status === 'ABSENT') {
                    isLate = false;
                    lateOccurrenceCount = null;
                    notes = notes.replace(/ \[LATE [^\]]+\]/g, '');
                }

                await conn.query(
                    `UPDATE pr_attendance SET 
                        pr_work_hours = ?, pr_overtime_hours = ?, pr_status = ?, 
                        pr_attendance_detail = ?, pr_is_late = ?, pr_is_early_exit = 0,
                        pr_late_occurrence_count = ?,
                        pr_penalty_days = 0, pr_penalty_reason = NULL,
                        pr_pre_penalty_status = NULL, pr_pre_penalty_ot_hours = NULL,
                        pr_updated_at = NOW(), pr_updated_by = 'VALIDATE_SHIFT'
                     WHERE pr_attendance_id = ?`,
                    [workHours, ot, status, `No shift assigned. Mode: Duration-based${notes}`, isLate ? 1 : 0, lateOccurrenceCount, record.pr_attendance_id]
                );
                pushRecalc(Number(cId), record.pr_employee_id, dateStr);
                updatedCount++;
            }
        }

        for (const [compId, entries] of recalcByCompany.entries()) {
            await recalculateEmployeesFromEarliestDates({
                companyId: compId,
                entries,
                conn,
            });
        }

        await conn.commit();

        if (updatedCount > 0) {
            try {
                const { syncFaceAttendance } = await import('@/lib/face-attendance-sync');
                const recalcDates = Array.from(recalcByCompany.values())
                    .flat()
                    .map((e) => e.date)
                    .sort();
                await syncFaceAttendance({
                    companyId: companyId ? Number(companyId) : undefined,
                    fromDate: fromDate || attendanceDate || recalcDates[0],
                    toDate: toDate || attendanceDate || recalcDates[recalcDates.length - 1],
                    forceReconcile: true,
                });
            } catch (faceErr: any) {
                console.warn('[Validate Shift] Face attendance re-merge warning:', faceErr?.message);
            }
        }

        const res = NextResponse.json({
            success: true,
            message: `Validated ${updatedCount} records. ${onLeaveCount} records synced with approved leaves.`,
            updated: updatedCount,
            leaves: onLeaveCount
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;

    } catch (error: any) {
        if (conn) await conn.rollback();
        console.error('Validation failed:', error);
        const res = NextResponse.json({ success: false, message: error.message }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } finally {
        if (conn) conn.release();
    }
}


