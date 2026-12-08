
import pool from '@/lib/db';
import { verifyAuth, checkPermission } from '../../utils/auth';
import {
    resolveEffectiveOvertimeRuleForDate,
    evaluateDailyAttendanceOvertime,
    findShiftForDate,
    formatDateYMD,
    resolveEffectiveFullDayHours,
} from '@/lib/centralized-ot-calculator';
import { enrichPayrollAttendanceRecords } from '@/lib/payroll-attendance-enrichment';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

function withNoCache(res) {
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
}

async function fetchEmployeeOtContext(conn, employeeId) {
    const [empInfo] = await conn.query(
        `SELECT e.id, e.pr_employee_id, e.pr_company_id, e.pr_ot_applicable,
                DATE_FORMAT(e.pr_ot_date, '%Y-%m-%d') as pr_ot_date_str,
                e.pr_enable_custom_hours_salary,
                c.pr_full_day_hours as company_full_day_hours
         FROM pr_employee_master e
         LEFT JOIN pr_company_master c ON e.pr_company_id = c.pr_company_id
         WHERE e.id = ? OR e.pr_employee_id = ? LIMIT 1`,
        [employeeId, employeeId]
    );
    if (!empInfo.length) return null;

    const emp = empInfo[0];
    const pkId = emp.id;
    const bizId = emp.pr_employee_id || emp.id;
    const companyId = emp.pr_company_id;

    const [otRulesRows] = await conn.query(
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
        companyId ? [pkId, bizId, companyId] : [pkId, bizId]
    );

    const activeRules = otRulesRows.filter((r) => Number(r.pr_is_active) !== 0);
    const rateRule = activeRules.find((r) => parseFloat(String(r.pr_ot_rate_per_hour || 0)) > 0);
    let fallbackRate = rateRule ? parseFloat(String(rateRule.pr_ot_rate_per_hour)) : 0;

    if (fallbackRate <= 0 && otRulesRows.length === 0) {
        const [salRows] = await conn.query(
            `SELECT pr_ot_rate_per_hour FROM pr_salary_structure
             WHERE (pr_employee_id = ? OR pr_employee_id = ?) AND pr_is_active = 1
             ORDER BY pr_effective_from DESC, pr_salary_structure_id DESC LIMIT 1`,
            [pkId, bizId]
        );
        if (salRows.length > 0 && parseFloat(String(salRows[0].pr_ot_rate_per_hour || 0)) > 0) {
            fallbackRate = parseFloat(String(salRows[0].pr_ot_rate_per_hour));
        }
    }

    let shiftAssignments = [];
    try {
        const [saRows] = await conn.query(
            `SELECT sa.pr_shift_assignment_id, sa.pr_employee_id,
                    DATE_FORMAT(sa.pr_from_date, '%Y-%m-%d') as pr_from_date,
                    DATE_FORMAT(sa.pr_to_date, '%Y-%m-%d') as pr_to_date,
                    s.pr_start_time, s.pr_end_time, s.pr_grace_out_minutes, s.pr_break_minutes,
                    s.pr_is_night_shift, s.pr_is_saturday_short_day, s.pr_short_days,
                    s.pr_saturday_start_time, s.pr_saturday_end_time, s.pr_saturday_break_minutes,
                    s.pr_saturday_grace_out_minutes, s.pr_saturday_full_day_hours
             FROM pr_shift_assignment sa
             INNER JOIN pr_shift_master s ON sa.pr_shift_id = s.pr_shift_id
             WHERE (sa.pr_employee_id = ? OR sa.pr_employee_id = ?)
               AND sa.pr_is_active = 1 AND s.pr_is_active = 1
             ORDER BY sa.pr_from_date DESC, sa.pr_shift_assignment_id DESC`,
            [pkId, bizId]
        );
        shiftAssignments = saRows || [];
    } catch {
        const [saRows] = await conn.query(
            `SELECT sa.pr_shift_assignment_id, sa.pr_employee_id,
                    DATE_FORMAT(sa.pr_from_date, '%Y-%m-%d') as pr_from_date,
                    DATE_FORMAT(sa.pr_to_date, '%Y-%m-%d') as pr_to_date,
                    s.pr_start_time, s.pr_end_time, s.pr_grace_out_minutes, s.pr_break_minutes,
                    s.pr_is_night_shift
             FROM pr_shift_assignment sa
             INNER JOIN pr_shift_master s ON sa.pr_shift_id = s.pr_shift_id
             WHERE (sa.pr_employee_id = ? OR sa.pr_employee_id = ?)
               AND sa.pr_is_active = 1 AND s.pr_is_active = 1
             ORDER BY sa.pr_from_date DESC, sa.pr_shift_assignment_id DESC`,
            [pkId, bizId]
        );
        shiftAssignments = saRows || [];
    }

    const defaultFullDayHours = resolveEffectiveFullDayHours({ empMaster: emp });
    return { emp, pkId, bizId, companyId, otRulesRows, fallbackRate, shiftAssignments, defaultFullDayHours };
}

export async function GET(req) {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
        return withNoCache(Response.json({ success: false, message: 'Unauthorized access' }, { status: 401 }));
    }
    const canView = (await checkPermission(user, 'OVERTIME_HOURS', 'view')) || (await checkPermission(user, 'OT_AMOUNT', 'view')) || (await checkPermission(user, 'ATTENDANCE_RECORDS', 'view'));
    if (!canView) {
        return withNoCache(Response.json({ success: false, message: 'Permission denied' }, { status: 403 }));
    }
    const { searchParams } = new URL(req.url);
    const employeeId = searchParams.get('employeeId');
    const month = searchParams.get('month'); // Expecting YYYY-MM

    if (!employeeId || !month) {
        return withNoCache(Response.json({ success: false, message: 'Employee ID and Month are required' }, { status: 400 }));
    }

    let conn;
    try {
        conn = await pool.getConnection();
        const ctx = await fetchEmployeeOtContext(conn, employeeId);
        if (!ctx) {
            return withNoCache(Response.json({
                success: true,
                data: [],
                otGiven: false,
                is_ot_assigned: false,
                ot_status: 'NOT_ASSIGNED',
                message: 'OT is not assigned to the employee'
            }));
        }

        const { emp, pkId, bizId, otRulesRows, fallbackRate, shiftAssignments, defaultFullDayHours } = ctx;
        const isEmpOtGiven = emp.pr_ot_applicable === 'YES';

        if (!isEmpOtGiven) {
            return withNoCache(Response.json({
                success: true,
                data: [],
                otGiven: false,
                is_ot_assigned: false,
                ot_status: 'NOT_ASSIGNED',
                message: 'OT is not assigned to the employee'
            }));
        }

        const [rows] = await conn.query(
            `SELECT a.*,
                    DATE_FORMAT(a.pr_attendance_date, '%Y-%m-%d') as pr_attendance_date_str,
                    s.pr_ctc_monthly,
                    s.pr_basic_percent,
                    c.pr_working_days_per_month
             FROM pr_attendance a
             LEFT JOIN pr_salary_structure s ON (a.pr_employee_id = s.pr_employee_id) AND s.pr_is_active = 1
             INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('a', 'e', { preference: 'business_first', castAsChar: true })}
                AND e.pr_is_active = 1 AND e.pr_employment_status = 'ACTIVE' AND e.pr_employee_type != 'DRIVER'
             LEFT JOIN pr_company_master c ON e.pr_company_id = c.pr_company_id
             WHERE (a.pr_employee_id = ? OR a.pr_employee_id = ?) AND DATE_FORMAT(a.pr_attendance_date, '%Y-%m') = ?
             ORDER BY a.pr_attendance_date ASC`,
            [pkId, bizId, month]
        );

        await enrichPayrollAttendanceRecords({
            rows,
            defaultCompanyId: ctx.companyId,
            getEmpContext: () => ({
                empKeys: [pkId, bizId],
                companyId: ctx.companyId,
                empMaster: emp,
                shiftAssignments,
            }),
        });

        const processedRows = rows.map((row) => {
            const dateStr = row.pr_attendance_date_str || formatDateYMD(row.pr_attendance_date) || '';
            const shiftForDay = findShiftForDate(shiftAssignments, dateStr);
            const resolvedRule = resolveEffectiveOvertimeRuleForDate(otRulesRows, dateStr, {
                empOtApplicable: emp.pr_ot_applicable,
                empOtDate: emp.pr_ot_date_str,
                storedOtHours: row.pr_overtime_hours,
                defaultRate: fallbackRate,
            });

            const fullTarget = resolveEffectiveFullDayHours({
                empMaster: emp,
                attendanceRow: row,
                fallbackHours: defaultFullDayHours,
            });
            const evalRes = evaluateDailyAttendanceOvertime({
                date: dateStr,
                status: row.pr_status,
                checkIn: row.pr_check_in,
                checkOut: row.pr_check_out,
                workHours: row.pr_work_hours,
                storedOtHours: row.pr_overtime_hours,
                fullDayHours: fullTarget,
                attendanceDetail: row.pr_attendance_detail,
                shift: shiftForDay,
                resolvedRule,
            });

            return {
                ...row,
                pr_overtime_hours: evalRes.eligibleOtHours,
                eligible_ot_minutes: evalRes.eligibleOtMinutes,
                pre_shift_ot_hours: evalRes.preShiftOtHours,
                post_shift_ot_hours: evalRes.postShiftOtHours,
                ot_status: evalRes.otStatus,
                ot_status_label: evalRes.isAssigned
                    ? (evalRes.eligibleOtHours > 0 ? `${evalRes.eligibleOtHours.toFixed(2)} hrs` : '0.00 hrs')
                    : 'NOT ASSIGNED',
                is_ot_assigned: evalRes.isAssigned,
                pr_total_ot_amount: evalRes.otAmount.toFixed(2),
                pr_ot_rate_per_hour: evalRes.ratePerHour,
                ot_message: evalRes.otMessage,
                ot_remarks: evalRes.remarks,
            };
        });

        return withNoCache(Response.json({ success: true, data: processedRows }));
    } catch (error) {
        console.error('Failed to fetch OT hours:', error);
        return withNoCache(Response.json({ success: false, message: error.message }, { status: 500 }));
    } finally {
        if (conn) conn.release();
    }
}

export async function POST(req) {
    try {
        const { authenticated, user } = verifyAuth(req);
        if (!authenticated) {
            return withNoCache(Response.json({ success: false, message: 'Unauthorized access' }, { status: 401 }));
        }
        const canWrite = (await checkPermission(user, 'OVERTIME_HOURS', 'create')) || (await checkPermission(user, 'OVERTIME_HOURS', 'edit'));
        if (!canWrite) {
            return withNoCache(Response.json({ success: false, message: 'Permission denied' }, { status: 403 }));
        }
        const body = await req.json();
        const { employeeId, attendanceDate, overtimeHours: userOT, workHours: providedWorkHours } = body;

        if (!employeeId || !attendanceDate) {
            return withNoCache(Response.json({ success: false, message: 'Missing required fields' }, { status: 400 }));
        }

        let conn;
        try {
            conn = await pool.getConnection();
            await conn.beginTransaction();

            const ctx = await fetchEmployeeOtContext(conn, employeeId);
            if (!ctx || ctx.emp.pr_ot_applicable !== 'YES') {
                await conn.rollback();
                return Response.json({
                    success: false,
                    isWarning: true,
                    message: 'OT is not assigned to the employee'
                }, { status: 400 });
            }

            const { emp, pkId, bizId, otRulesRows, fallbackRate, shiftAssignments, defaultFullDayHours } = ctx;
            const dateStr = formatDateYMD(attendanceDate) || String(attendanceDate).split('T')[0];

            const resolvedRule = resolveEffectiveOvertimeRuleForDate(otRulesRows, dateStr, {
                empOtApplicable: emp.pr_ot_applicable,
                empOtDate: emp.pr_ot_date_str,
                defaultRate: fallbackRate,
            });

            if (!resolvedRule.isEligible || resolvedRule.ratePerHour <= 0) {
                await conn.rollback();
                return Response.json({
                    success: false,
                    isWarning: true,
                    message: 'No active OT rule is effective for this date'
                }, { status: 400 });
            }

            const [attendance] = await conn.query(
                'SELECT pr_attendance_id, pr_work_hours, pr_full_day_hours, pr_check_in, pr_check_out, pr_status, pr_attendance_detail, pr_overtime_hours FROM pr_attendance WHERE (pr_employee_id = ? OR pr_employee_id = ?) AND pr_attendance_date = ?',
                [pkId, bizId, dateStr]
            );

            if (attendance.length === 0) {
                await conn.rollback();
                return Response.json({ success: false, message: 'Attendance record not found' }, { status: 404 });
            }

            const att = attendance[0];
            const workHours = providedWorkHours ?? att.pr_work_hours ?? 0;
            const shiftForDay = findShiftForDate(shiftAssignments, dateStr);
            const fullTarget = resolveEffectiveFullDayHours({
                empMaster: emp,
                attendanceRow: att,
                fallbackHours: defaultFullDayHours,
            });

            const evalRes = evaluateDailyAttendanceOvertime({
                date: dateStr,
                status: att.pr_status,
                checkIn: att.pr_check_in,
                checkOut: att.pr_check_out,
                workHours,
                storedOtHours: att.pr_overtime_hours,
                fullDayHours: fullTarget,
                attendanceDetail: att.pr_attendance_detail,
                shift: shiftForDay,
                resolvedRule,
            });

            let finalOTHours = userOT !== undefined ? Number(userOT) : evalRes.eligibleOtHours;
            const activeOtRule = resolvedRule.rule;
            const finalOtRatePerHour = resolvedRule.ratePerHour;

            const maxOTHours = activeOtRule && activeOtRule.pr_max_ot_hours !== null
                ? parseFloat(String(activeOtRule.pr_max_ot_hours))
                : null;
            if (maxOTHours !== null && !isNaN(maxOTHours) && maxOTHours > 0 && finalOTHours > maxOTHours) {
                finalOTHours = maxOTHours;
            }

            const otMinutes = Math.round(finalOTHours * 60);
            let roundedOTHoursForAmount = finalOTHours;
            const intervalMins = activeOtRule && activeOtRule.pr_ot_interval_minutes !== null
                ? parseInt(String(activeOtRule.pr_ot_interval_minutes), 10)
                : 0;
            if (intervalMins > 0) {
                const roundedMinutes = Math.floor(otMinutes / intervalMins) * intervalMins;
                roundedOTHoursForAmount = roundedMinutes / 60;
            }
            const totalOTAmount = Math.round(roundedOTHoursForAmount * finalOtRatePerHour * 100) / 100;

            await conn.query(
                'UPDATE pr_attendance SET pr_overtime_hours = ? WHERE pr_attendance_id = ?',
                [finalOTHours, att.pr_attendance_id]
            );

            await conn.commit();

            await logActivity(
                emp.pr_company_id ? Number(emp.pr_company_id) : null,
                'OT Entry',
                'pr_attendance',
                att.pr_attendance_id,
                'UPDATE',
                { pr_overtime_hours: att.pr_overtime_hours },
                { pr_overtime_hours: finalOTHours },
                user?.userId ? String(user.userId) : (user?.username || 'SYSTEM'),
                att.pr_employee_id ? Number(att.pr_employee_id) : null,
                'pr_attendance_activity_logs'
            );
            return withNoCache(Response.json({
                success: true,
                message: 'OT hours processed successfully',
                data: {
                    workHours,
                    otHours: finalOTHours,
                    otRate: finalOtRatePerHour,
                    otAmount: totalOTAmount
                }
            }));
        } catch (error) {
            if (conn) await conn.rollback();
            console.error('Failed to process OT hours:', error);
            return withNoCache(Response.json({ success: false, message: error.message }, { status: 500 }));
        } finally {
            if (conn) conn.release();
        }
    } catch (error) {
        return withNoCache(Response.json({ success: false, message: 'Invalid request body' }, { status: 400 }));
    }
}
