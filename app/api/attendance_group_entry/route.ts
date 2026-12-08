import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader } from '@/lib/db';
import { logActivity } from '@/lib/activity-logger';
import {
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
import { buildManualPunchRecordsJson } from '@/lib/punch-normalization';
import { verifyAuth, checkPermission } from '../utils/auth';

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

        if (!employeeId || !date) {
            return NextResponse.json({ success: false, message: 'Missing parameters' }, { status: 400 });
        }

        const [rows] = await pool.query<RowDataPacket[]>(
            `SELECT a.* FROM pr_attendance a
             INNER JOIN pr_employee_master e ON CAST(a.pr_employee_id AS CHAR) = CAST(e.pr_employee_id AS CHAR) AND a.pr_company_id = e.pr_company_id
             WHERE a.pr_employee_id = ? AND a.pr_attendance_date = ?
             AND e.pr_is_active = 1 AND e.pr_employment_status = 'ACTIVE'
             AND (e.pr_date_of_joining IS NULL OR a.pr_attendance_date >= DATE(e.pr_date_of_joining))`,
            [employeeId, date]
        );

        // Fetch shift details and approved permission for the employee on this date
        const shift = await getEmployeeShiftForDate(Number(employeeId), date);
        const permission = await getApprovedPermission(Number(employeeId), date);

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

            // Attach shift and permission info to existing attendance record
            data = data.map(row => ({
                ...row,
                shiftStart: shift?.pr_start_time || null,
                shiftEnd: shift?.pr_end_time || null,
                permission: permission || null
            }));
        } else if (shift || permission) {
            // Return shift/permission info anyway as a placeholder even if no attendance record
            data = [{
                shiftStart: shift?.pr_start_time || null,
                shiftEnd: shift?.pr_end_time || null,
                pr_status: 'NOT_RECORDED',
                permission: permission || null
            }] as any;
        }

        return NextResponse.json({ success: true, data: data });
    } catch (err: any) {
        console.error('Error in manual entry GET:', err);
        return NextResponse.json({ success: false, message: err.message }, { status: 500 });
    }
}

async function processSingleAttendanceRecord(data: any) {
    try {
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

        // Auto-fill shift times if marking as PRESENT without explicitly provided times
        if (manualStatus === 'PRESENT' && !checkIn) {
            const shift = await getEmployeeShiftForDate(Number(employeeId), date);
            if (shift) {
                checkIn = shift.pr_start_time;
                checkOut = shift.pr_end_time;
            } else {
                checkIn = '09:00:00';
                checkOut = '18:00:00';
            }
        }

        if (!employeeId || !companyId || !date) {
            return NextResponse.json({ success: false, message: 'Missing required fields' }, { status: 400 });
        }

        const [employeeRows] = await pool.query<RowDataPacket[]>(
            'SELECT id, pr_employee_id, pr_date_of_joining, pr_enable_custom_hours_salary, pr_more_than_half_day_hours, pr_custom_min_work_hours, pr_custom_work_interval_minutes, pr_auto_half_day_enabled FROM pr_employee_master WHERE id = ? OR pr_employee_id = ? LIMIT 1',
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

        if (isHoliday) {
            status = 'HOLIDAY';
            workHours = 0;
            overtimeHours = 0;
            checkIn = null;
            checkOut = null;
            isLate = false;
            isEarlyExit = false;
            attendanceDetail = `Group Entry: Holiday${notes ? ' (' + notes + ')' : ''}`;
        } else if (isWeekOff) {
            status = 'WEEK_OFF';
            workHours = 0;
            overtimeHours = 0;
            checkIn = null;
            checkOut = null;
            isLate = false;
            isEarlyExit = false;
            attendanceDetail = `Group Entry: Week-off (WO)${notes ? ' (' + notes + ')' : ''}`;
        } else if (isAbsent) {
            status = 'ABSENT';
            workHours = 0;
            overtimeHours = 0;
            checkIn = null;
            checkOut = null;
            isLate = false;
            isEarlyExit = false;
            attendanceDetail = `Group Entry: Marked as Absent${notes ? ' - ' + notes : ''}`;
        } else if (isLeave) {
            const finalLeave = leaveType || (upperManualStatus !== 'LEAVE' && upperManualStatus ? upperManualStatus : 'LEAVE');
            status = String(finalLeave).slice(0, 50);
            workHours = 0;
            overtimeHours = 0;
            checkIn = null;
            checkOut = null;
            isLate = false;
            isEarlyExit = false;
            attendanceDetail = `Group Entry: Leave (${status})${notes ? ' - ' + notes : ''}`;
        } else if (isOD) {
            status = 'OD';
            workHours = Number(fullDayHours);
            const odDetail = data.od_reason || notes || '';
            attendanceDetail = `Group Entry: On Duty (OD)${odDetail ? ' - ' + odDetail : ''}`;
            checkIn = null;
            checkOut = null;
            isLate = false;
            isEarlyExit = false;
            overtimeHours = 0;
        } else if (isHalfDay && (!checkIn || !checkOut)) {
            status = 'HALF_DAY';
            workHours = (Number(fullDayHours)) / 2;
            attendanceDetail = `Group Entry: Half Day${notes ? ' - ' + notes : ''}`;
            checkIn = null;
            checkOut = null;
            isLate = false;
            isEarlyExit = false;
            overtimeHours = 0;
        } else if (isDirectPresent) {
            const shift = await getEmployeeShiftForDate(Number(employeeId), date);
            checkIn = shift?.pr_start_time || '09:00:00';
            checkOut = shift?.pr_end_time || '18:00:00';
            status = 'PRESENT';
            workHours = Number(fullDayHours) ;
            attendanceDetail = `Group Entry: Marked as Present${notes ? ' - ' + notes : ''}`;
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
                attendanceDetail = `Group Entry: ${upperManualStatus}${notes ? ' - ' + notes : ''}`;
            } else {
                status = 'ABSENT';
                attendanceDetail = `Group Entry: No times provided. ${notes || ''}`;
            }
            isLate = false;
            isEarlyExit = false;
        }

        // Final safety check: Non-punch records should never have Late/Early flags
        if (['ABSENT', 'OD', 'HOLIDAY', 'WEEK_OFF', 'WO'].includes(status) || isLeave) {
            isLate = false;
            isEarlyExit = false;
        }

        // Override OT if provided manually
        if (manual_ot_hours !== undefined && manual_ot_hours !== null && manual_ot_hours !== '') {
            overtimeHours = parseFloat(manual_ot_hours) || 0;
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
                'GROUP_ENTRY'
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

        return attendanceId || null;
    } catch (err: any) {
        console.error('Error in processSingleAttendanceRecord:', err);
        throw err;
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

        // Batch processing support
        if (data.records && Array.isArray(data.records)) {
            let savedCount = 0;
            let errors: string[] = [];

            for (const rec of data.records) {
                try {
                    await processSingleAttendanceRecord(rec);
                    savedCount++;
                } catch (err: any) {
                    errors.push(`Date ${rec.attendance_date} Emp ${rec.pr_employee_id}: ${err.message}`);
                }
            }

            return NextResponse.json({
                success: true,
                message: `Bulk operation completed. ${savedCount} record(s) saved into database successfully.`,
                savedCount,
                errorsCount: errors.length,
                errors: errors.length > 0 ? errors.slice(0, 10) : undefined
            });
        }

        const attendanceId = await processSingleAttendanceRecord(data);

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
