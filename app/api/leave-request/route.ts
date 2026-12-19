import { NextResponse } from 'next/server';
import pool, { ensureCompanyAutoSundayCol } from '@/lib/db';
import { verifyAuth, checkPermission } from '../utils/auth';
import { logActivity, logActivityBatch, ActivityLogBatchItem } from '@/lib/activity-logger';
import { createNotification } from '../utils/notifications';
import { AutoSundayCompanyLike, isAutoSundayWeekOffForDate } from '@/lib/holiday-utils';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';
import { recalculateEmployeePenaltyTimeline } from '@/lib/late-penalty-service';

export const dynamic = 'force-dynamic';

interface SyncAttendanceOptions {
    employeeId: string | number;
    companyId: string | number;
    leaveTypeId: string | number;
    fromDate: string;
    toDate: string;
    action: 'APPLY' | 'REMOVE';
    leaveDuration?: string;
}

async function syncAttendanceForLeave(connection: any, options: SyncAttendanceOptions) {
    const { employeeId, companyId, leaveTypeId, fromDate, toDate, action, leaveDuration = 'Full Day' } = options;
    const [ltm]: any = await connection.query('SELECT pr_leave_name FROM pr_leave_type_master WHERE pr_leave_type_id = ?', [leaveTypeId]);
    const leaveName = ltm[0]?.pr_leave_name || 'LEAVE';

    // SQLite/MySQL standard date formatting
    const fromStr = new Date(fromDate).toLocaleDateString('en-CA');
    const toStr = new Date(toDate).toLocaleDateString('en-CA');

    if (action === 'APPLY') {
        const [compHoursInfo]: any = await connection.query('SELECT pr_full_day_hours FROM pr_company_master WHERE pr_company_id = ? LIMIT 1', [companyId]);
        const fullDayHours = compHoursInfo[0]?.pr_full_day_hours;

        // Query company auto Sunday week-off setting (including prior cutoff dates)
        let autoSundayConfig: AutoSundayCompanyLike | null = null;
        try {
            await ensureCompanyAutoSundayCol(connection);
            const [compRows]: any = await connection.query(
                `SELECT pr_auto_sunday_week_off,
                        DATE_FORMAT(pr_auto_sunday_week_off_until, '%Y-%m-%d') AS pr_auto_sunday_week_off_until,
                        pr_auto_sunday_week_off_history
                 FROM pr_company_master WHERE pr_company_id = ? LIMIT 1`,
                [companyId]
            );
            autoSundayConfig = compRows?.[0] || null;
        } catch {}

        // Query active company holidays to preserve them during leave attendance sync
        let holidaySet = new Set<string>();
        try {
            const [hRows]: any = await connection.query(
                `SELECT DATE_FORMAT(pr_holiday_date, '%Y-%m-%d') as h_date 
                 FROM pr_holiday_master 
                 WHERE pr_is_active = 1 
                   AND (pr_company_id = ? OR pr_company_id IS NULL)
                   AND pr_holiday_date BETWEEN ? AND ?`,
                [companyId, fromStr, toStr]
            );
            holidaySet = new Set((hRows || []).map((h: any) => h.h_date));
        } catch {}

        const attendanceValues = [];
        const fromObj = new Date(fromDate);
        const toObj = new Date(toDate);

        for (let d = new Date(fromObj); d <= toObj; d.setDate(d.getDate() + 1)) {
            const dStr = d.toLocaleDateString('en-CA');
            const isSunday = d.getDay() === 0;
            // Never overwrite predefined Sunday Week-offs (when enabled/preserved) or Company Holidays with LEAVE status
            if ((isSunday && isAutoSundayWeekOffForDate(autoSundayConfig, dStr)) || holidaySet.has(dStr)) {
                continue;
            }
            const detail = leaveDuration === 'Full Day' ? `On Leave: ${leaveName}` : `On Leave: ${leaveName} (${leaveDuration})`;
            attendanceValues.push([
                employeeId, companyId, dStr, leaveName, detail, 0, 0, fullDayHours, 'SYSTEM'
            ]);
        }

        if (attendanceValues.length > 0) {
            const datesList = attendanceValues.map((v) => v[2]);
            const [preAttRows]: any = await connection.query(
                `SELECT DATE_FORMAT(pr_attendance_date, '%Y-%m-%d') AS d
                 FROM pr_attendance
                 WHERE pr_employee_id = ? AND DATE(pr_attendance_date) IN (?)`,
                [employeeId, datesList]
            );
            const preDateSet = new Set<string>((preAttRows || []).map((r: any) => String(r.d)));

            const isFullDayLeave = leaveDuration === 'Full Day';
            await connection.query(`
                INSERT INTO pr_attendance (
                    pr_employee_id, pr_company_id, pr_attendance_date, 
                    pr_status, pr_attendance_detail, pr_work_hours, 
                    pr_overtime_hours, pr_full_day_hours, pr_created_by
                ) VALUES ?
                AS vals
                ON DUPLICATE KEY UPDATE 
                    pr_status = ${isFullDayLeave ? 'vals.pr_status' : 'IF(pr_attendance.pr_check_in IS NULL AND pr_attendance.pr_check_out IS NULL, vals.pr_status, pr_attendance.pr_status)'},
                    pr_attendance_detail = ${isFullDayLeave ? 'vals.pr_attendance_detail' : 'IF(pr_attendance.pr_check_in IS NULL AND pr_attendance.pr_check_out IS NULL, vals.pr_attendance_detail, pr_attendance.pr_attendance_detail)'}
            `, [attendanceValues]);

            const newlyInsertedDates = datesList.filter((dStr: string) => !preDateSet.has(dStr));
            if (!isFullDayLeave && preDateSet.size > 0) {
                const existingDates = datesList.filter((dStr: string) => preDateSet.has(dStr));
                const [existingAttRows]: any = await connection.query(
                    `SELECT pr_attendance_id, DATE_FORMAT(pr_attendance_date, '%Y-%m-%d') AS d,
                            pr_status, pr_check_in, pr_check_out, pr_work_hours, pr_full_day_hours,
                            pr_is_late, pr_is_early_exit, pr_attendance_detail
                     FROM pr_attendance
                     WHERE pr_employee_id = ? AND DATE(pr_attendance_date) IN (?)`,
                    [employeeId, existingDates]
                );
                const leaveCreditHours = (Number(fullDayHours) || 9) / 2;
                let anyUpdated = false;
                let earliestUpdatedDate = existingDates[0];

                for (const row of existingAttRows || []) {
                    if (!row.pr_check_in && !row.pr_check_out) continue;
                    const targetH = Number(row.pr_full_day_hours || fullDayHours || 9);
                    const workedH = Number(row.pr_work_hours || 0);
                    const totalEffectiveH = workedH + leaveCreditHours;
                    const newStatus = totalEffectiveH >= targetH ? 'PRESENT' : (totalEffectiveH >= targetH * 0.5 ? 'HALF_DAY' : 'ABSENT');
                    const isMorningHalf = leaveDuration === 'Morning Half';
                    const isEveningHalf = leaveDuration === 'Evening Half';
                    const newIsLate = isMorningHalf ? 0 : (Number(row.pr_is_late) === 1 ? 1 : 0);
                    const newIsEarlyExit = isEveningHalf ? 0 : (Number(row.pr_is_early_exit) === 1 ? 1 : 0);

                    let updatedDetail = String(row.pr_attendance_detail || '')
                        .replace(/\s*\(half day\)/gi, '')
                        .replace(/\s*\[(?:HALF_DAY|ABSENT)\s*-\s*(?:Late|Early Exit) Penalty[^\]]*\]/gi, '')
                        .trim();
                    if (isMorningHalf) {
                        updatedDetail = updatedDetail.replace(/\s*\[LATE[^\]]*\]/gi, '').trim();
                    }
                    if (isEveningHalf) {
                        updatedDetail = updatedDetail.replace(/\s*\[EARLY EXIT[^\]]*\]/gi, '').trim();
                    }
                    const leaveTag = `(${leaveDuration}: ${leaveName})`;
                    if (!updatedDetail.includes(leaveTag)) {
                        updatedDetail = updatedDetail ? `${updatedDetail} ${leaveTag}` : leaveTag;
                    }

                    await connection.query(
                        `UPDATE pr_attendance
                         SET pr_status = ?,
                             pr_is_late = ?,
                             pr_is_early_exit = ?,
                             pr_late_occurrence_count = IF(? = 0, NULL, pr_late_occurrence_count),
                             pr_early_exit_occurrence_count = IF(? = 0, NULL, pr_early_exit_occurrence_count),
                             pr_penalty_days = IF(? = 'PRESENT', 0, pr_penalty_days),
                             pr_penalty_reason = IF(? = 'PRESENT', NULL, pr_penalty_reason),
                             pr_pre_penalty_status = IF(? = 'PRESENT', NULL, pr_pre_penalty_status),
                             pr_attendance_detail = ?
                         WHERE pr_attendance_id = ?`,
                        [
                            newStatus, newIsLate, newIsEarlyExit,
                            newIsLate, newIsEarlyExit,
                            newStatus, newStatus, newStatus,
                            updatedDetail, row.pr_attendance_id
                        ]
                    );
                    anyUpdated = true;
                    if (row.d && row.d < earliestUpdatedDate) {
                        earliestUpdatedDate = row.d;
                    }
                }

                if (anyUpdated && companyId && earliestUpdatedDate) {
                    await recalculateEmployeePenaltyTimeline({
                        companyId: Number(companyId),
                        employeeId,
                        fromDate: earliestUpdatedDate,
                        conn: connection,
                    });
                }
            }
            if (newlyInsertedDates.length > 0) {
                const [insertedAttRows]: any = await connection.query(
                    `SELECT * FROM pr_attendance WHERE pr_employee_id = ? AND DATE(pr_attendance_date) IN (?)`,
                    [employeeId, newlyInsertedDates]
                );
                const attLogs: ActivityLogBatchItem[] = (insertedAttRows || []).map((r: any) => ({
                    companyId: Number(companyId) || null,
                    moduleName: 'Leave Request',
                    tableName: 'pr_attendance',
                    recordId: r.pr_attendance_id,
                    actionType: 'INSERT',
                    oldData: null,
                    newData: r,
                    changedBy: 'SYSTEM',
                    employeeId: Number(employeeId),
                    logTableName: 'pr_attendance_activity_logs'
                }));
                if (attLogs.length > 0) {
                    await logActivityBatch(attLogs);
                }
            }
        }
    } else if (action === 'REMOVE') {
        await connection.query(`
            UPDATE pr_attendance
            SET pr_status = 'ABSENT', pr_attendance_detail = 'Leave Cancelled/Deleted'
            WHERE pr_employee_id = ? AND pr_attendance_date BETWEEN ? AND ?
            AND pr_status = ? 
            AND pr_check_in IS NULL AND pr_check_out IS NULL
        `, [employeeId, fromStr, toStr, leaveName]);
    }
}

export async function GET(req: Request) {
    // 🛡️ RBAC Check
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = 
        (await checkPermission(user, 'LEAVE_REQUEST', 'view')) ||
        (await checkPermission(user, 'LEAVE', 'view')) ||
        (await checkPermission(user, 'LEAVE_APPLY', 'view')) ||
        (await checkPermission(user, 'MY_LEAVE', 'view'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot view leave requests' }, { status: 403 });
    }

    const connection = await pool.getConnection();
    try {
        const { searchParams } = new URL(req.url);
        const reqEmpId = searchParams.get('employeeId') || searchParams.get('employee_id');
        const userRole = (user.role || user.pr_role || '').toUpperCase();
        const isRegularEmployee = !['ADMIN', 'OWNER', 'MASTER', 'SUPERADMIN', 'MANAGER', 'HR'].includes(userRole);

        let query = `
            SELECT 
                lr.pr_leave_request_id,
                lr.pr_employee_id,
                e.id as master_emp_id,
                e.pr_employee_id as master_business_emp_id,
                e.pr_first_name,
                e.pr_middle_name,
                e.pr_last_name,
                e.pr_employee_code,
                e.pr_department_id,
                d.pr_department_name,
                e.pr_subcategory_id,
                sub.pr_subcategory_name,
                e.pr_designation_id,
                desig.pr_designation_name,
                lr.pr_leave_type_id,
                lt.pr_leave_name,
                lt.pr_leave_code,
                CASE WHEN lr.pr_leave_type_id IS NULL THEN NULL ELSE COALESCE(lt.pr_is_paid, 1) END as pr_is_paid,
                DATE_FORMAT(lr.pr_from_date, '%Y-%m-%d') as pr_from_date,
                DATE_FORMAT(lr.pr_to_date, '%Y-%m-%d') as pr_to_date,
                lr.pr_to_date,
                lr.pr_total_days,
                lr.pr_leave_duration,
                lr.pr_reason,
                lr.pr_rejection_reason,
                lr.pr_status,
                lr.pr_created_by,
                lr.pr_created_at,
                lr.pr_approved_by,
                COALESCE(
                    lr.pr_approver_role,
                    CASE 
                        WHEN approverUser.pr_role = 'MANAGER' THEN 'MANAGER'
                        WHEN approverUser.pr_role IN ('ADMIN', 'OWNER', 'MASTER', 'SUPERADMIN') THEN 'ADMIN'
                        ELSE approverUser.pr_role
                    END,
                    'ADMIN'
                ) as pr_approver_role,
                lr.pr_approved_at,
                CAST(COALESCE(ent.pr_total_allocated, lt.pr_max_per_year, 0) AS DECIMAL(10,2)) as pr_total_allocated,
                CAST(COALESCE(ent.pr_used, 0) AS DECIMAL(10,2)) as pr_used,
                CAST(COALESCE(ent.pr_balance, 0) AS DECIMAL(10,2)) as pr_balance
            FROM pr_leave_request lr
            LEFT JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('lr', 'e', { preference: 'business_first' })}
            LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
            LEFT JOIN pr_department_subcategory_master sub ON e.pr_subcategory_id = sub.pr_subcategory_id
            LEFT JOIN pr_designation_master desig ON e.pr_designation_id = desig.pr_designation_id
            LEFT JOIN pr_leave_type_master lt ON lr.pr_leave_type_id = lt.pr_leave_type_id
            LEFT JOIN pr_employee_leave_entitlement ent ON ${sqlEmployeeJoinOn('ent', 'e', { preference: 'business_first' })}
                AND ent.pr_leave_type_id = lr.pr_leave_type_id
                AND ent.pr_year = YEAR(lr.pr_from_date)
            LEFT JOIN pr_users approverUser ON (
                LOWER(lr.pr_approved_by) = LOWER(approverUser.pr_username)
                OR CAST(lr.pr_approved_by AS CHAR) = CAST(approverUser.pr_user_id AS CHAR)
            )
            WHERE 1=1
        `;
        const qParams: any[] = [];

        const companyIdParam = searchParams.get('companyId') || searchParams.get('company_id') || req.headers.get('x-company-id') || (user?.companyId ? String(user.companyId) : undefined);
        if (companyIdParam) {
            query += ' AND (e.pr_company_id = ? OR e.pr_company_id IS NULL)';
            qParams.push(parseInt(companyIdParam));
        }

        if (reqEmpId) {
            query += ' AND (lr.pr_employee_id = ? OR e.id = ? OR e.pr_employee_id = ?)';
            qParams.push(reqEmpId, reqEmpId, reqEmpId);
        } else if (isRegularEmployee && (user.employeeId || user.userId)) {
            query += ' AND (lr.pr_employee_id = ? OR e.id = ? OR e.pr_employee_id = ?)';
            qParams.push(user.employeeId || user.userId, user.employeeId || user.userId, user.employeeId || user.userId);
        } else if (userRole === 'MANAGER' && (user.employeeId || user.userId)) {
            const mgrId = user.employeeId || user.userId;
            query += ` AND (
                lr.pr_employee_id = ? OR e.id = ? OR e.pr_employee_id = ?
                OR e.pr_reporting_to = ?
                OR ((e.pr_reporting_to IS NULL OR e.pr_reporting_to = '' OR e.pr_reporting_to = 0)
                    AND e.pr_department_id IS NOT NULL
                    AND e.pr_department_id = (SELECT pr_department_id FROM pr_employee_master WHERE pr_employee_id = ? OR id = ? LIMIT 1))
            )`;
            qParams.push(mgrId, mgrId, mgrId, mgrId, mgrId, mgrId);
        }

        query += ' ORDER BY lr.pr_created_at DESC';

        const [rows]: any = await connection.query(query, qParams);

        if (rows.length > 0) {
            try {
                const getCanonicalEmpKey = (masterId: any, bizId: any, fallbackId: any) =>
                    String(masterId ?? bizId ?? fallbackId ?? '');

                const empIds = Array.from(
                    new Set(
                        rows
                            .flatMap((r: any) => [r.pr_employee_id, r.master_emp_id, r.master_business_emp_id])
                            .filter((v: any) => v !== null && v !== undefined && v !== '')
                    )
                );
                if (empIds.length > 0) {
                    const [allEntRows]: any = await connection.query(`
                        SELECT 
                            e.pr_employee_id,
                            em.id as master_emp_id,
                            em.pr_employee_id as master_business_emp_id,
                            e.pr_leave_type_id,
                            lt.pr_leave_code,
                            lt.pr_leave_name,
                            COALESCE(lt.pr_is_paid, 1) as pr_is_paid,
                            e.pr_year,
                            CAST(COALESCE(e.pr_total_allocated, 0) AS DECIMAL(10,2)) as pr_total_allocated,
                            CAST(COALESCE(e.pr_used, 0) AS DECIMAL(10,2)) as pr_used,
                            CAST(COALESCE(e.pr_balance, 0) AS DECIMAL(10,2)) as pr_balance
                        FROM pr_employee_leave_entitlement e
                        JOIN pr_leave_type_master lt ON e.pr_leave_type_id = lt.pr_leave_type_id
                        LEFT JOIN pr_employee_master em ON ${sqlEmployeeJoinOn('e', 'em', { preference: 'business_first' })}
                        WHERE (e.pr_is_active = 1 OR e.pr_is_active IS NULL) AND lt.pr_is_active = 1
                          AND (e.pr_employee_id IN (?) OR em.id IN (?) OR em.pr_employee_id IN (?))
                    `, [empIds, empIds, empIds]);

                    const entMap = new Map<string, any[]>();
                    const entAllocMap = new Map<string, number>();
                    const seenEntKey = new Set<string>();
                    allEntRows.forEach((ent: any) => {
                        const cKey = getCanonicalEmpKey(ent.master_emp_id, ent.master_business_emp_id, ent.pr_employee_id);
                        const dedupeKey = `${cKey}_${ent.pr_leave_type_id}_${ent.pr_year}`;
                        if (seenEntKey.has(dedupeKey)) return;
                        seenEntKey.add(dedupeKey);

                        const key = `${cKey}_${ent.pr_year}`;
                        if (!entMap.has(key)) entMap.set(key, []);
                        entMap.get(key)!.push(ent);

                        const typeKey = `${cKey}_${ent.pr_leave_type_id}_${ent.pr_year}`;
                        entAllocMap.set(typeKey, parseFloat(ent.pr_total_allocated) || 0);
                    });

                    // Fetch all historical non-rejected requests for these employees to compute progressive balances
                    const [historyRows]: any = await connection.query(`
                        SELECT 
                            lr.pr_leave_request_id,
                            lr.pr_employee_id,
                            em.id as master_emp_id,
                            em.pr_employee_id as master_business_emp_id,
                            lr.pr_leave_type_id,
                            lt.pr_max_per_year,
                            YEAR(lr.pr_from_date) as pr_year,
                            lr.pr_total_days,
                            lr.pr_status,
                            lr.pr_created_at
                        FROM pr_leave_request lr
                        LEFT JOIN pr_employee_master em ON ${sqlEmployeeJoinOn('lr', 'em', { preference: 'business_first' })}
                        LEFT JOIN pr_leave_type_master lt ON lr.pr_leave_type_id = lt.pr_leave_type_id
                        WHERE (lr.pr_employee_id IN (?) OR em.id IN (?) OR em.pr_employee_id IN (?))
                          AND lr.pr_status != 'REJECTED'
                        ORDER BY lr.pr_created_at ASC, lr.pr_leave_request_id ASC
                    `, [empIds, empIds, empIds]);

                    // Map progressive balance per leave request
                    const progMap = new Map<number, { availBefore: number, usedBefore: number, remAfter: number, usedAfter: number }>();
                    const groupRunningUsed = new Map<string, number>();

                    for (const h of historyRows) {
                        if (!h.pr_leave_type_id) continue;
                        const cKey = getCanonicalEmpKey(h.master_emp_id, h.master_business_emp_id, h.pr_employee_id);
                        const hKey = `${cKey}_${h.pr_leave_type_id}_${h.pr_year}`;
                        const totalAlloc = entAllocMap.get(hKey) ?? (parseFloat(h.pr_max_per_year) || 0);
                        const runningUsed = groupRunningUsed.get(hKey) ?? 0;
                        const reqDays = parseFloat(h.pr_total_days) || 0;

                        const availBefore = Math.max(0, totalAlloc - runningUsed);
                        const usedBefore = runningUsed;

                        let remAfter = availBefore;
                        let usedAfter = runningUsed;
                        if (h.pr_status === 'APPROVED') {
                            usedAfter = runningUsed + reqDays;
                            remAfter = Math.max(0, totalAlloc - usedAfter);
                            groupRunningUsed.set(hKey, usedAfter);
                        } else if (h.pr_status === 'PENDING') {
                            remAfter = Math.max(0, availBefore - reqDays);
                        }

                        progMap.set(h.pr_leave_request_id, {
                            availBefore,
                            usedBefore,
                            remAfter,
                            usedAfter
                        });
                    }

                    rows.forEach((r: any) => {
                        const cKey = getCanonicalEmpKey(r.master_emp_id, r.master_business_emp_id, r.pr_employee_id);
                        const year = r.pr_from_date
                            ? (Number(String(r.pr_from_date).slice(0, 4)) || new Date().getFullYear())
                            : new Date().getFullYear();

                        const prog = progMap.get(r.pr_leave_request_id);
                        if (prog) {
                            r.pr_balance_before = prog.availBefore;
                            r.pr_used_before = prog.usedBefore;
                            r.pr_balance_after = prog.remAfter;
                            r.pr_used_after = prog.usedAfter;

                            // For APPROVED requests, the leave is already approved and deducted, so balance is remAfter and used is usedAfter.
                            // For PENDING/other requests, it reflects the quota available before approval.
                            if (r.pr_status === 'APPROVED') {
                                r.pr_balance = prog.remAfter;
                                r.pr_used = prog.usedAfter;
                            } else {
                                r.pr_balance = prog.availBefore;
                                r.pr_used = prog.usedBefore;
                            }
                        }

                        const entitlements = entMap.get(`${cKey}_${year}`) || [];
                        if (entitlements.length > 0) {
                            r.all_entitlements = entitlements;
                        } else if (r.pr_leave_type_id && Number(r.pr_total_allocated || 0) > 0) {
                            r.all_entitlements = [{
                                pr_employee_id: r.pr_employee_id,
                                pr_leave_type_id: r.pr_leave_type_id,
                                pr_leave_code: r.pr_leave_code || '',
                                pr_leave_name: r.pr_leave_name || 'Leave',
                                pr_is_paid: r.pr_is_paid ?? 1,
                                pr_year: year,
                                pr_total_allocated: Number(r.pr_total_allocated || 0).toFixed(2),
                                pr_used: Number(r.pr_used || 0).toFixed(2),
                                pr_balance: Number(r.pr_balance || 0).toFixed(2),
                            }];
                        } else {
                            r.all_entitlements = [];
                        }
                    });
                }
            } catch (entErr) {
                console.warn('[Leave Request GET] all_entitlements fetch warning:', entErr);
            }
        }

        const res = NextResponse.json({ success: true, data: rows });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Fetch leave requests error:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    } finally {
        connection.release();
    }
}

async function validateLeaveDatesPredefined(
    connection: any,
    employeeId: string | number,
    companyId: string | number,
    fromDate: string,
    toDate: string
): Promise<{ isValid: boolean; message?: string; issue?: any; issues?: any[] }> {
    if (!fromDate || !toDate) {
        return { isValid: true };
    }

    // 0. Check company auto Sunday week-off setting (including prior cutoff dates)
    let autoSundayConfig: AutoSundayCompanyLike | null = null;
    try {
        await ensureCompanyAutoSundayCol(connection);
        const [compRows]: any = await connection.query(
            `SELECT pr_auto_sunday_week_off,
                    DATE_FORMAT(pr_auto_sunday_week_off_until, '%Y-%m-%d') AS pr_auto_sunday_week_off_until,
                    pr_auto_sunday_week_off_history
             FROM pr_company_master WHERE pr_company_id = ? LIMIT 1`,
            [companyId]
        );
        autoSundayConfig = compRows?.[0] || null;
    } catch {}

    // 1. Query active holidays for this company
    let holidayRows: any[] = [];
    try {
        const [rows]: any = await connection.query(
            `SELECT DATE_FORMAT(pr_holiday_date, '%Y-%m-%d') as h_date, pr_holiday_name, pr_holiday_type, pr_applicable_branch 
             FROM pr_holiday_master 
             WHERE pr_is_active = 1 
               AND (pr_company_id = ? OR pr_company_id IS NULL)
               AND pr_holiday_date BETWEEN ? AND ?`,
            [companyId, fromDate, toDate]
        );
        holidayRows = rows || [];
    } catch (e) {
        console.error('Error fetching holidays for validation:', e);
    }

    const holidaysMap = new Map<string, string>();
    holidayRows.forEach((h: any) => {
        if (h.h_date) {
            holidaysMap.set(h.h_date, h.pr_holiday_name || 'Holiday');
        }
    });

    // 2. Query existing attendance records for predefined WEEK_OFF or HOLIDAY
    let attRows: any[] = [];
    try {
        const [rows]: any = await connection.query(
            `SELECT DATE_FORMAT(pr_attendance_date, '%Y-%m-%d') as a_date, pr_status, pr_attendance_detail 
             FROM pr_attendance 
             WHERE (
                 pr_employee_id = ? 
                 OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                 OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
             )
               AND pr_attendance_date BETWEEN ? AND ?
               AND pr_status IN ('WEEK_OFF', 'WO', 'WEEKOFF', 'HOLIDAY', 'H')`,
            [employeeId, employeeId, employeeId, fromDate, toDate]
        );
        attRows = rows || [];
    } catch (e) {
        console.error('Error fetching attendance for validation:', e);
    }

    const attMap = new Map<string, { status: string; detail: string | null }>();
    attRows.forEach((a: any) => {
        if (a.a_date) {
            attMap.set(a.a_date, { status: a.pr_status, detail: a.pr_attendance_detail });
        }
    });

    const issues: { date: string; type: 'WEEK_OFF' | 'HOLIDAY'; reason: string }[] = [];
    let cur = new Date(fromDate + 'T00:00:00');
    const end = new Date(toDate + 'T00:00:00');

    const formatLocalDateStr = (d: Date) => {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    };

    while (cur <= end) {
        const dStr = formatLocalDateStr(cur);
        const isSunday = cur.getDay() === 0;
        const hName = holidaysMap.get(dStr);
        const aRec = attMap.get(dStr);

        if (hName) {
            issues.push({
                date: dStr,
                type: 'HOLIDAY',
                reason: `Predefined Holiday: "${hName}" (Declared by Admin/Management)`
            });
        } else if (isSunday && isAutoSundayWeekOffForDate(autoSundayConfig, dStr)) {
            issues.push({
                date: dStr,
                type: 'WEEK_OFF',
                reason: 'Predefined Week-off (Sunday)'
            });
        } else if (aRec && ['WEEK_OFF', 'WO', 'WEEKOFF'].includes(aRec.status.toUpperCase())) {
            issues.push({
                date: dStr,
                type: 'WEEK_OFF',
                reason: aRec.detail || 'Predefined Week-off'
            });
        } else if (aRec && ['HOLIDAY', 'H'].includes(aRec.status.toUpperCase())) {
            issues.push({
                date: dStr,
                type: 'HOLIDAY',
                reason: aRec.detail || 'Predefined Holiday'
            });
        }

        cur.setDate(cur.getDate() + 1);
    }

    const isSingleDay = fromDate === toDate;
    if (isSingleDay && issues.length > 0) {
        const first = issues[0];
        const blockedMsg = first.type === 'WEEK_OFF'
            ? `Cannot apply leave: The selected date (${fromDate}) is a ${first.reason}. Leave cannot be applied on a Week-off.`
            : `Cannot apply leave: The selected date (${fromDate}) is already predefined as a ${first.reason}. Leave cannot be applied on a Holiday.`;
        return { isValid: false, message: blockedMsg, issue: first };
    }

    if (!isSingleDay) {
        const totalDays = Math.round((end.getTime() - new Date(fromDate + 'T00:00:00').getTime()) / (1000 * 60 * 60 * 24)) + 1;
        if (issues.length >= totalDays) {
            const issueDetails = issues.map(i => `${i.date}: ${i.reason}`).join('; ');
            const blockedMsg = `Cannot apply leave: All selected dates (${fromDate} to ${toDate}) fall on predefined Week-offs or Holidays (${issueDetails}). Leave cannot be applied.`;
            return { isValid: false, message: blockedMsg, issues };
        }

        const startIssue = issues.find(i => i.date === fromDate);
        if (startIssue) {
            const blockedMsg = `Cannot apply leave: Start date (${fromDate}) is a ${startIssue.reason}. Leave cannot start on a non-working day. Please choose your next working day.`;
            return { isValid: false, message: blockedMsg, issue: startIssue };
        }

        const endIssue = issues.find(i => i.date === toDate);
        if (endIssue) {
            const blockedMsg = `Cannot apply leave: End date (${toDate}) is a ${endIssue.reason}. Leave cannot end on a non-working day. Please choose your previous working day.`;
            return { isValid: false, message: blockedMsg, issue: endIssue };
        }
    }

    return { isValid: true };
}

export async function POST(req: Request) {
    // 🛡️ RBAC Check
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const isSelfServiceEmployee = Boolean((user as any)?.employeeId || (user as any)?.employee_id);
    const hasPermissionFlag = 
        (await checkPermission(user, 'LEAVE_REQUEST', 'create')) ||
        (await checkPermission(user, 'LEAVE', 'create')) ||
        (await checkPermission(user, 'LEAVE_APPLY', 'create')) ||
        (await checkPermission(user, 'MY_LEAVE', 'create')) ||
        isSelfServiceEmployee;
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot apply for leave' }, { status: 403 });
    }

    const connection = await pool.getConnection();
    try {
        const body = await req.json();
        const {
            pr_employee_id,
            pr_company_id,
            pr_leave_type_id,
            pr_from_date,
            pr_to_date,
            pr_total_days,
            pr_status = 'PENDING',
            pr_created_by = 'SYSTEM',
            pr_leave_duration = 'Full Day',
            pr_reason,
            reason
        } = body;

        if (!pr_employee_id || !pr_from_date || !pr_to_date) {
            return NextResponse.json(
                { success: false, message: 'Missing required fields' },
                { status: 400 }
            );
        }

        if (pr_to_date < pr_from_date) {
            return NextResponse.json(
                { success: false, message: 'To Date cannot be earlier than From Date.' },
                { status: 400 }
            );
        }

        // Resolve Company ID if missing
        let resolvedCompanyId = pr_company_id || user?.companyId;
        if (!resolvedCompanyId) {
            const [empRows]: any = await connection.query(
                'SELECT pr_company_id FROM pr_employee_master WHERE pr_employee_id = ? OR id = ? LIMIT 1',
                [pr_employee_id, pr_employee_id]
            );
            resolvedCompanyId = empRows[0]?.pr_company_id || 1;
        }

        // 🛡️ Predefined Week-off & Holiday Validation: Do not allow leave submission on Week-offs or Holidays!
        const dateValidation = await validateLeaveDatesPredefined(
            connection,
            pr_employee_id,
            resolvedCompanyId,
            pr_from_date,
            pr_to_date
        );
        if (!dateValidation.isValid) {
            const res = NextResponse.json(
                { success: false, message: dateValidation.message, predefined: true, issue: dateValidation.issue, issues: dateValidation.issues },
                { status: 400 }
            );
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            return res;
        }

        // Derive year from from_date
        const leaveYear = pr_from_date.split('-')[0];
        const requestedDays = Number.parseFloat(pr_total_days) || 0;
        const isPermission = requestedDays === 0 || String(pr_leave_duration).includes('Hour') || String(pr_leave_duration).includes('Permission');

        // Keep pr_leave_type_id as NULL for employee-submitted Day-Based Leaves without a selected type.
        // Admin/HR will assign the Leave Type (or split across types) during approval.
        let resolvedLeaveTypeId: number | null = pr_leave_type_id ? Number(pr_leave_type_id) : null;
        if (!resolvedLeaveTypeId && isPermission) {
            const [types]: any = await connection.query(
                'SELECT pr_leave_type_id FROM pr_leave_type_master WHERE (pr_company_id = ? OR pr_company_id IS NULL) AND pr_is_active = 1 LIMIT 1',
                [resolvedCompanyId]
            );
            if (types.length > 0) {
                resolvedLeaveTypeId = types[0].pr_leave_type_id;
            }
        }

        // 0. Check for overlapping leaves
        const [overlappingLeaves]: any = await connection.query(
            `SELECT pr_leave_request_id, pr_leave_duration, 
                    DATE_FORMAT(pr_from_date, '%Y-%m-%d') as pr_from_date, 
                    DATE_FORMAT(pr_to_date, '%Y-%m-%d') as pr_to_date 
             FROM pr_leave_request 
             WHERE (pr_employee_id = ? OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1))
             AND pr_status != 'REJECTED'
             AND pr_from_date <= ? 
             AND pr_to_date >= ?
             ${isPermission ? "AND pr_leave_duration NOT LIKE '%Permission%' AND pr_leave_duration NOT LIKE '%Hour%'" : ""}`,
            [pr_employee_id, pr_employee_id, pr_to_date, pr_from_date]
        );

        const getHalfDaySession = (dur: string | null | undefined): 'first' | 'second' | null => {
            if (!dur) return null;
            const d = String(dur).trim().toLowerCase();
            if (d.includes('morning') || d.includes('first') || d.includes('1st')) return 'first';
            if (d.includes('evening') || d.includes('afternoon') || d.includes('second') || d.includes('2nd')) return 'second';
            return null;
        };

        const newSession = getHalfDaySession(pr_leave_duration);
        const isSingleDay = pr_from_date === pr_to_date;

        const realOverlapping = overlappingLeaves.filter((existing: any) => {
            const rawFrom = existing.pr_from_date instanceof Date ? existing.pr_from_date.toISOString().split('T')[0] : String(existing.pr_from_date).split('T')[0];
            const rawTo = existing.pr_to_date instanceof Date ? existing.pr_to_date.toISOString().split('T')[0] : String(existing.pr_to_date).split('T')[0];
            const isExistSingleDay = rawFrom === rawTo;

            if (isSingleDay && isExistSingleDay && rawFrom === pr_from_date) {
                const existSession = getHalfDaySession(existing.pr_leave_duration);
                if (newSession && existSession && newSession !== existSession) {
                    // One is Morning Half and one is Evening/Second Half on the exact same date - allowed!
                    return false;
                }
            }
            return true;
        });

        if (realOverlapping.length > 0) {
            const res = NextResponse.json(
                { success: false, message: 'A leave request already exists for the selected dates.' },
                { status: 400 }
            );
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }

        // 1. Check leave balance before proceeding (Only when a Leave Type was selected; unassigned leaves are validated on Admin approval)
        let isPaidLeave = false;
        let leaveTypeName = 'Leave (Pending Assignment)';
        let requiresApproval = 1;
        let carryForwardAllowed = 0;
        let maxPerMonth = 0;
        let leaveTypeRows: any[] = [];

        if (resolvedLeaveTypeId) {
            const [ltRows]: any = await connection.query(
                'SELECT pr_leave_name, pr_is_paid, pr_max_per_year, pr_max_per_month, pr_carry_forward_allowed, pr_requires_approval FROM pr_leave_type_master WHERE pr_leave_type_id = ? LIMIT 1',
                [resolvedLeaveTypeId]
            );
            leaveTypeRows = ltRows || [];

            if (!leaveTypeRows || leaveTypeRows.length === 0) {
                const res = NextResponse.json(
                    { success: false, message: `Leave Type (ID: ${resolvedLeaveTypeId}) not found in Leave Type Master. Please configure it in Leave Settings.` },
                    { status: 400 }
                );
                res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                return res;
            }

            isPaidLeave = leaveTypeRows[0]?.pr_is_paid === 1;
            leaveTypeName = leaveTypeRows[0]?.pr_leave_name || 'Leave';
            requiresApproval = leaveTypeRows[0]?.pr_requires_approval === 0 ? 0 : 1;
            carryForwardAllowed = Number(leaveTypeRows[0]?.pr_carry_forward_allowed || 0);
            maxPerMonth = Number(leaveTypeRows[0]?.pr_max_per_month || 0);
        }

        // Monthly cap & auto-split to LOP when Carry Forward is OFF and Max Days / Month > 0
        let splitLopDays = 0;
        let splitLopLeaveTypeId: number | null = null;
        let splitLopFromDate: string | null = null;
        let effectiveRequestedDays = requestedDays;
        let effectiveToDate = pr_to_date;

        if (isPaidLeave && !isPermission && pr_status !== 'REJECTED' && carryForwardAllowed === 0 && maxPerMonth > 0) {
            const [monthUsageRows]: any = await connection.query(
                `SELECT COALESCE(SUM(pr_total_days), 0) as used_in_month
                 FROM pr_leave_request
                 WHERE (
                     pr_employee_id = ?
                     OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                     OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                 )
                   AND pr_leave_type_id = ?
                   AND YEAR(pr_from_date) = YEAR(?)
                   AND MONTH(pr_from_date) = MONTH(?)
                   AND pr_status != 'REJECTED'`,
                [pr_employee_id, pr_employee_id, pr_employee_id, resolvedLeaveTypeId, pr_from_date, pr_from_date]
            );
            const usedInMonth = Number(monthUsageRows[0]?.used_in_month || 0);
            const remainingMonthlyQuota = Math.max(0, maxPerMonth - usedInMonth);

            if (requestedDays > remainingMonthlyQuota) {
                const [lopRows]: any = await connection.query(
                    `SELECT pr_leave_type_id
                     FROM pr_leave_type_master
                     WHERE pr_company_id = ? AND pr_is_active = 1
                       AND (pr_is_paid = 0 OR UPPER(pr_leave_code) = 'LOP' OR UPPER(pr_leave_name) LIKE '%LOSS OF PAY%')
                     ORDER BY (UPPER(pr_leave_code) = 'LOP') DESC, pr_leave_type_id ASC
                     LIMIT 1`,
                    [resolvedCompanyId]
                );
                let lopId: number | null = lopRows.length > 0 ? Number(lopRows[0].pr_leave_type_id) : null;
                if (!lopId) {
                    const [insLop]: any = await connection.query(
                        `INSERT INTO pr_leave_type_master (
                            pr_company_id, pr_leave_code, pr_leave_name, pr_is_paid,
                            pr_max_per_year, pr_max_per_month, pr_carry_forward_allowed,
                            pr_requires_approval, pr_is_active
                         ) VALUES (?, 'LOP', 'Loss of Pay', 0, 0, 0, 0, 1, 1)`,
                        [resolvedCompanyId]
                    );
                    lopId = Number(insLop.insertId);
                }
                if (lopId) {
                    if (remainingMonthlyQuota > 0) {
                        splitLopDays = requestedDays - remainingMonthlyQuota;
                        splitLopLeaveTypeId = lopId;
                        effectiveRequestedDays = remainingMonthlyQuota;
                        const paidWholeDays = Math.max(1, Math.floor(remainingMonthlyQuota));
                        const fromDt = new Date(`${pr_from_date}T00:00:00Z`);
                        const paidEndDt = new Date(fromDt.getTime() + (paidWholeDays - 1) * 86400000);
                        const lopStartDt = new Date(fromDt.getTime() + paidWholeDays * 86400000);
                        effectiveToDate = paidEndDt.toISOString().slice(0, 10);
                        splitLopFromDate = lopStartDt.toISOString().slice(0, 10);
                    } else {
                        // Monthly CL already exhausted: convert entire request to LOP
                        resolvedLeaveTypeId = lopId;
                    }
                }
            }
        }

        let currentBalance = 0;
        if (resolvedLeaveTypeId) {
            let [entitlement]: any = await connection.query(
                `SELECT pr_balance, pr_total_allocated 
                 FROM pr_employee_leave_entitlement 
                 WHERE (
                     pr_employee_id = ? 
                     OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                     OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                 )
                 AND pr_leave_type_id = ? AND pr_year = ?`,
                [pr_employee_id, pr_employee_id, pr_employee_id, resolvedLeaveTypeId, leaveYear]
            );

            if (entitlement.length === 0) {
                const defaultAllocated = leaveTypeRows[0]?.pr_max_per_year || 12.00;
                const [empRows]: any = await connection.query(
                    'SELECT pr_employee_id, pr_company_id FROM pr_employee_master WHERE id = ? OR pr_employee_id = ? LIMIT 1',
                    [pr_employee_id, pr_employee_id]
                );
                const targetBusinessEmpId = empRows[0]?.pr_employee_id || pr_employee_id;

                const [entInsRes]: any = await connection.query(
                    `INSERT INTO pr_employee_leave_entitlement (
                        pr_employee_id, pr_company_id, pr_leave_type_id, pr_year,
                        pr_total_allocated, pr_used, pr_balance, pr_created_at, pr_updated_at
                    ) VALUES (?, ?, ?, ?, ?, 0.00, ?, NOW(), NOW())`,
                    [targetBusinessEmpId, resolvedCompanyId, resolvedLeaveTypeId, leaveYear, defaultAllocated, defaultAllocated]
                );
                await logActivity(
                    resolvedCompanyId ? Number(resolvedCompanyId) : null,
                    'Leave Entitlement',
                    'pr_employee_leave_entitlement',
                    entInsRes.insertId,
                    'INSERT',
                    null,
                    { pr_entitlement_id: entInsRes.insertId, pr_employee_id: targetBusinessEmpId, pr_company_id: resolvedCompanyId, pr_leave_type_id: resolvedLeaveTypeId, pr_year: leaveYear, pr_total_allocated: defaultAllocated, pr_used: 0, pr_balance: defaultAllocated },
                    user?.userId ? String(user.userId) : (user?.username || 'SYSTEM'),
                    Number(targetBusinessEmpId) || null,
                    'pr_employee_leave_entitlement_activity_logs'
                );
                const [newEnt]: any = await connection.query(
                    `SELECT pr_balance, pr_total_allocated 
                     FROM pr_employee_leave_entitlement 
                     WHERE (
                         pr_employee_id = ? 
                         OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                         OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                     )
                     AND pr_leave_type_id = ? AND pr_year = ?`,
                    [pr_employee_id, pr_employee_id, pr_employee_id, resolvedLeaveTypeId, leaveYear]
                );
                entitlement = newEnt;
            }

            currentBalance = Number.parseFloat(entitlement[0]?.pr_balance) || 0;
            if (!isPermission && pr_status !== 'REJECTED' && effectiveRequestedDays > currentBalance) {
                const payNotice = isPaidLeave ? 'Paid' : 'Unpaid (LOP)';
                const res = NextResponse.json(
                    { success: false, message: `Insufficient leave balance for ${leaveTypeName} (${payNotice}). Available: ${currentBalance} day(s), Requested: ${effectiveRequestedDays} day(s).` },
                    { status: 400 }
                );
                res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                res.headers.set('Pragma', 'no-cache');
                res.headers.set('Expires', '0');
                return res;
            }
        }

        await connection.beginTransaction();

        // Resolve Employee Name
        let resolvedEmployeeName = body.pr_employee_name || null;
        if (!resolvedEmployeeName) {
            const [empNameRows]: any = await connection.query(
                `SELECT CONCAT_WS(' ', NULLIF(TRIM(pr_first_name), ''), NULLIF(TRIM(pr_middle_name), ''), NULLIF(TRIM(pr_last_name), '')) as full_name 
                 FROM pr_employee_master 
                 WHERE id = ? OR pr_employee_id = ? LIMIT 1`,
                [pr_employee_id, pr_employee_id]
            );
            resolvedEmployeeName = empNameRows[0]?.full_name || null;
        }

        // 1. Determine effective status based on requires_approval (Unassigned leaves MUST always stay PENDING until Admin assigns type)
        const userRole = (user?.role || (user as any)?.pr_role || '').toUpperCase();
        const isAutoApproved = Boolean(resolvedLeaveTypeId) && requiresApproval === 0 && pr_status === 'PENDING';
        const effectiveStatus = !resolvedLeaveTypeId ? 'PENDING' : (isAutoApproved ? 'APPROVED' : pr_status);
        const creator = user?.username ? user.username.toUpperCase() : pr_created_by;
        let approvalUser: string | null = null;
        let approverRole: string | null = null;
        if (isAutoApproved) {
            approvalUser = 'SYSTEM';
            approverRole = 'SYSTEM';
        } else if (effectiveStatus === 'APPROVED') {
            approvalUser = creator;
            approverRole = userRole === 'MANAGER' ? 'MANAGER' : 'ADMIN';
        }
        const finalReason = pr_reason || reason || null;

        const [result]: any = await connection.query(
            `INSERT INTO pr_leave_request (
                pr_employee_id, pr_employee_name, pr_company_id, pr_leave_type_id, pr_from_date, pr_to_date, 
                pr_total_days, pr_leave_duration, pr_reason, pr_status, pr_approved_by, pr_approver_role, pr_approved_at, pr_created_by, pr_created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${effectiveStatus === 'APPROVED' ? 'NOW()' : 'NULL'}, ?, NOW())`,
            [pr_employee_id, resolvedEmployeeName, resolvedCompanyId, resolvedLeaveTypeId, pr_from_date, effectiveToDate, effectiveRequestedDays, pr_leave_duration, finalReason, effectiveStatus, approvalUser, approverRole, creator]
        );

        // 2. Update the entitlement ONLY if status is APPROVED and leave type is assigned
        if (effectiveStatus === 'APPROVED' && resolvedLeaveTypeId) {
            console.log('Updating entitlement for:', { pr_employee_id, pr_leave_type_id: resolvedLeaveTypeId, leaveYear, pr_total_days: effectiveRequestedDays });
            const updateEntitlementQuery = `
                UPDATE pr_employee_leave_entitlement 
                SET 
                    pr_used = pr_used + ?,
                    pr_balance = pr_balance - ?,
                    pr_updated_at = NOW()
                WHERE (
                    pr_employee_id = ? 
                    OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                    OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                )
                  AND pr_leave_type_id = ? 
                  AND pr_year = ?
            `;
            const [updateResult]: any = await connection.query(updateEntitlementQuery, [
                effectiveRequestedDays,
                effectiveRequestedDays,
                pr_employee_id,
                pr_employee_id,
                pr_employee_id,
                resolvedLeaveTypeId,
                leaveYear
            ]);
            console.log('Update result:', updateResult);
        }

        if (effectiveStatus === 'APPROVED' && resolvedLeaveTypeId) {
            await syncAttendanceForLeave(connection, {
                employeeId: pr_employee_id,
                companyId: resolvedCompanyId,
                leaveTypeId: resolvedLeaveTypeId,
                fromDate: pr_from_date,
                toDate: effectiveToDate,
                action: 'APPLY',
                leaveDuration: pr_leave_duration
            });
        }

        // If excess days were split to LOP, insert the LOP request for the remaining days
        if (splitLopDays > 0 && splitLopLeaveTypeId && splitLopFromDate) {
            const lopReason = finalReason ? `${finalReason} (Auto-split LOP)` : 'Auto-split LOP (Monthly CL limit exceeded)';
            await connection.query(
                `INSERT INTO pr_leave_request (
                    pr_employee_id, pr_employee_name, pr_company_id, pr_leave_type_id, pr_from_date, pr_to_date, 
                    pr_total_days, pr_leave_duration, pr_reason, pr_status, pr_approved_by, pr_approver_role, pr_approved_at, pr_created_by, pr_created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${effectiveStatus === 'APPROVED' ? 'NOW()' : 'NULL'}, ?, NOW())`,
                [pr_employee_id, resolvedEmployeeName, resolvedCompanyId, splitLopLeaveTypeId, splitLopFromDate, pr_to_date, splitLopDays, pr_leave_duration, lopReason, effectiveStatus, approvalUser, approverRole, creator]
            );
            if (effectiveStatus === 'APPROVED') {
                await syncAttendanceForLeave(connection, {
                    employeeId: pr_employee_id,
                    companyId: resolvedCompanyId,
                    leaveTypeId: splitLopLeaveTypeId,
                    fromDate: splitLopFromDate,
                    toDate: pr_to_date,
                    action: 'APPLY',
                    leaveDuration: pr_leave_duration
                });
            }
        }

        await connection.commit();

        try {
            const [newLeaveRows]: any = await connection.query(
                'SELECT * FROM pr_leave_request WHERE pr_leave_request_id = ? LIMIT 1',
                [result.insertId]
            );
            await logActivity(
                resolvedCompanyId ? Number(resolvedCompanyId) : null,
                'Leave Request',
                'pr_leave_request',
                result.insertId,
                'INSERT',
                null,
                newLeaveRows?.[0] || { pr_leave_request_id: result.insertId, pr_employee_id, pr_company_id: resolvedCompanyId, pr_leave_type_id: resolvedLeaveTypeId, pr_from_date, pr_to_date, pr_total_days: requestedDays, pr_status: effectiveStatus },
                user?.userId ? String(user.userId) : (creator || 'SYSTEM'),
                Number(pr_employee_id) || null,
                'pr_leave_request_activity_logs'
            );
        } catch (logErr) {
            console.error('[ActivityLogger] Failed to log leave request INSERT:', logErr);
        }

        try {
            let notifTitle = 'Leave Request Submitted';
            let notifMsg = `Your leave request for ${pr_from_date} to ${pr_to_date} (${pr_total_days} day(s)) was submitted and is pending approval.`;
            if (effectiveStatus === 'APPROVED') {
                notifTitle = isAutoApproved ? 'Leave Auto-Approved' : 'Leave Approved';
                notifMsg = `Your leave request for ${pr_from_date} to ${pr_to_date} (${pr_total_days} day(s)) has been ${isAutoApproved ? 'auto-approved (no approval required)' : 'approved'}.`;
            } else if (effectiveStatus === 'REJECTED') {
                notifTitle = 'Leave Rejected';
                notifMsg = `Your leave request for ${pr_from_date} to ${pr_to_date} (${pr_total_days} day(s)) has been rejected.`;
            }

            // 1. Notify the Employee who submitted
            await (createNotification as any)({
                employeeId: pr_employee_id,
                companyId: resolvedCompanyId,
                category: 'LEAVE',
                title: notifTitle,
                message: notifMsg,
                relatedId: String(result.insertId),
                actionRoute: 'Leave'
            });

            // 2. If leave requires approval (effectiveStatus === 'PENDING'), notify ALL managers & admins of this company
            if (effectiveStatus === 'PENDING') {
                const managerTitle = 'Leave Request Pending Approval';
                const managerMsg = `${resolvedEmployeeName || 'An employee'} submitted a leave request for ${pr_from_date} to ${pr_to_date} (${pr_total_days} day(s)) pending approval.`;

                try {
                    const [empHierarchyRows]: any = await connection.query(
                        `SELECT pr_reporting_to, pr_department_id FROM pr_employee_master WHERE pr_employee_id = ? OR id = ? LIMIT 1`,
                        [pr_employee_id, pr_employee_id]
                    );
                    const empReportingTo = empHierarchyRows?.[0]?.pr_reporting_to ? String(empHierarchyRows[0].pr_reporting_to) : null;
                    const empDeptId = empHierarchyRows?.[0]?.pr_department_id ? String(empHierarchyRows[0].pr_department_id) : null;

                    const [managerUsers]: any = await connection.query(
                        `SELECT u.pr_user_id, u.pr_employee_id, u.pr_role, e.pr_department_id AS mgr_department_id
                         FROM pr_users u
                         LEFT JOIN pr_employee_master e ON (u.pr_employee_id = e.pr_employee_id OR u.pr_employee_id = e.id)
                         WHERE u.pr_company_id = ? 
                           AND u.pr_is_active = 1 
                           AND UPPER(u.pr_role) IN ('MANAGER', 'ADMIN', 'OWNER', 'SUPERADMIN', 'MASTER')`,
                        [resolvedCompanyId]
                    );

                    if (managerUsers && managerUsers.length > 0) {
                        const seenUserIds = new Set<string>();
                        const notifyPromises = managerUsers
                            .filter((mgr: any) => {
                                const uid = String(mgr.pr_user_id || '');
                                if (!uid || seenUserIds.has(uid)) return false;
                                seenUserIds.add(uid);
                                if (mgr.pr_employee_id && String(mgr.pr_employee_id) === String(pr_employee_id)) return false;
                                const roleUp = String(mgr.pr_role || '').toUpperCase();
                                if (roleUp !== 'MANAGER') return true;
                                if (empReportingTo) {
                                    return String(mgr.pr_employee_id || '') === empReportingTo;
                                }
                                return Boolean(empDeptId && mgr.mgr_department_id && String(mgr.mgr_department_id) === empDeptId);
                            })
                            .map((mgr: any) => (createNotification as any)({
                                userId: mgr.pr_user_id,
                                employeeId: mgr.pr_employee_id || null,
                                companyId: resolvedCompanyId,
                                category: 'TEAM',
                                title: managerTitle,
                                message: managerMsg,
                                relatedId: String(result.insertId),
                                actionRoute: 'Leave'
                            }));
                        await Promise.all(notifyPromises);
                    } else {
                        // Company-wide fallback
                        await (createNotification as any)({
                            companyId: resolvedCompanyId,
                            category: 'TEAM',
                            title: managerTitle,
                            message: managerMsg,
                            relatedId: String(result.insertId),
                            actionRoute: 'Leave'
                        });
                    }
                } catch (mErr) {
                    console.warn('[Leave Request] Manager notification dispatch notice:', mErr);
                }
            }
        } catch (nErr) {
            console.warn('[Leave Request] Notification trigger notice:', nErr);
        }

        const res =  NextResponse.json({
            success: true,
            message: 'Leave request submitted successfully',
            pr_leave_id: result.insertId,
            pr_leave_request_id: result.insertId
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;

    } catch (error: any) {
        await connection.rollback();
        console.error('Leave request error:', error);
        const res = NextResponse.json(
            { success: false, message: error.message },
            { status: 500 }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } finally {
        connection.release();
    }
}

export async function DELETE(req: Request) {
    // 🛡️ RBAC Check
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = 
        (await checkPermission(user, 'LEAVE_REQUEST', 'delete')) ||
        (await checkPermission(user, 'LEAVE', 'delete')) ||
        (await checkPermission(user, 'LEAVE_APPLY', 'delete')) ||
        (await checkPermission(user, 'MY_LEAVE', 'delete'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot delete leave requests' }, { status: 403 });
    }

    const connection = await pool.getConnection();
    try {
        const url = new URL(req.url);
        const leaveId = url.searchParams.get('id');

        if (!leaveId) {
            return NextResponse.json({ success: false, message: 'Missing leave request ID' }, { status: 400 });
        }

        // 1. Get the leave request details
        const [leaveRequests]: any = await connection.query(
            `SELECT pr_employee_id, pr_company_id, pr_leave_type_id, pr_from_date, pr_to_date, pr_total_days, pr_status 
             FROM pr_leave_request WHERE pr_leave_request_id = ?`,
            [leaveId]
        );

        if (leaveRequests.length === 0) {
            return NextResponse.json({ success: false, message: 'Leave request not found' }, { status: 404 });
        }

        const leave = leaveRequests[0];

        // Convert the date correctly, sqlite date formatting handling
        const leaveYear = new Date(leave.pr_from_date).getFullYear().toString();

        await connection.beginTransaction();

        // 2. Delete the leave request
        await connection.query(`DELETE FROM pr_leave_request WHERE pr_leave_request_id = ?`, [leaveId]);

        await logActivity(
            leave.pr_company_id,
            'Leave Request',
            'pr_leave_request',
            leaveId,
            'DELETE',
            leave,
            null,
            user.userId,
            leave.pr_employee_id,
            'pr_leave_request_activity_logs'
        );

        // 3. Revert entitlement balance (ONLY if it was approved)
        if (leave.pr_status === 'APPROVED') {
            const [oldEntitlement]: any = await connection.query(
                `SELECT * FROM pr_employee_leave_entitlement 
                 WHERE (
                     pr_employee_id = ? 
                     OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                     OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                 ) AND pr_leave_type_id = ? AND pr_year = ?`,
                [leave.pr_employee_id, leave.pr_employee_id, leave.pr_employee_id, leave.pr_leave_type_id, leaveYear]
            );

            await connection.query(`
                UPDATE pr_employee_leave_entitlement 
                SET 
                    pr_used = pr_used - ?,
                    pr_balance = pr_balance + ?,
                    pr_updated_at = NOW()
                WHERE (
                    pr_employee_id = ? 
                    OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                    OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                )
                  AND pr_leave_type_id = ? 
                  AND pr_year = ?
            `, [leave.pr_total_days, leave.pr_total_days, leave.pr_employee_id, leave.pr_employee_id, leave.pr_employee_id, leave.pr_leave_type_id, leaveYear]);

            const [newEntitlement]: any = await connection.query(
                `SELECT * FROM pr_employee_leave_entitlement 
                 WHERE (
                     pr_employee_id = ? 
                     OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                     OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                 ) AND pr_leave_type_id = ? AND pr_year = ?`,
                [leave.pr_employee_id, leave.pr_employee_id, leave.pr_employee_id, leave.pr_leave_type_id, leaveYear]
            );
            if (oldEntitlement.length > 0 && newEntitlement.length > 0) {
                 await logActivity(
                     leave.pr_company_id,
                     'Leave Entitlement',
                     'pr_employee_leave_entitlement',
                     oldEntitlement[0].pr_entitlement_id,
                     'UPDATE',
                     oldEntitlement[0],
                     newEntitlement[0],
                     user.userId,
                     leave.pr_employee_id,
                     'pr_employee_leave_entitlement_activity_logs'
                 );
            }
        }

        if (leave.pr_status === 'APPROVED') {
            await syncAttendanceForLeave(connection, {
                employeeId: leave.pr_employee_id,
                companyId: leave.pr_company_id,
                leaveTypeId: leave.pr_leave_type_id,
                fromDate: leave.pr_from_date,
                toDate: leave.pr_to_date,
                action: 'REMOVE'
            });
        }

        await connection.commit();
         const res = NextResponse.json({ success: true, message: 'Leave request deleted and balance restored' });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;

    } catch (error: any) {
        await connection.rollback();
        console.error('Delete leave request error:', error);
        const res = NextResponse.json({ success: false, message: error.message }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } finally {
        connection.release();
    }
}

export async function PUT(req: Request) {
    // 🛡️ RBAC Check
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const userRole = (user.role || (user as any)?.pr_role || '').toUpperCase();
    const hasPermissionFlag =
        (await checkPermission(user, 'LEAVE_REQUEST', 'edit')) ||
        (await checkPermission(user, 'LEAVE', 'edit')) ||
        (await checkPermission(user, 'LEAVE_APPLY', 'edit'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot update leave requests' }, { status: 403 });
    }

    const connection = await pool.getConnection();
    try {
        const body = await req.json();
        const {
            pr_leave_request_id,
            pr_leave_type_id,
            pr_from_date,
            pr_to_date,
            pr_total_days,
            pr_status,
            pr_leave_duration = 'Full Day',
            pr_rejection_reason,
            pr_approver_role,
            split_allocations
        } = body;

        const hasSplitAllocations =
            pr_status === 'APPROVED' &&
            Array.isArray(split_allocations) &&
            split_allocations.length > 0;

        const formattedFromDate = pr_from_date.includes('T') ? pr_from_date.split('T')[0] : pr_from_date;
        const formattedToDate = pr_to_date.includes('T') ? pr_to_date.split('T')[0] : pr_to_date;
        if (
            !pr_leave_request_id ||
            !formattedFromDate ||
            !formattedToDate ||
            (pr_status === 'APPROVED' && !hasSplitAllocations && !pr_leave_type_id)
        ) {
            return NextResponse.json(
                { success: false, message: 'Missing required fields' },
                { status: 400 }
            );
        }

        if (formattedToDate < formattedFromDate) {
            return NextResponse.json(
                { success: false, message: 'To Date cannot be earlier than From Date.' },
                { status: 400 }
            );
        }

        await connection.beginTransaction();

        // 0. Check for overlapping leaves
        const [oldRequests]: any = await connection.query(
            `SELECT pr_employee_id, pr_employee_name, pr_company_id, pr_leave_type_id, pr_from_date, pr_to_date,
                    DATE_FORMAT(pr_from_date, '%Y-%m-%d') as pr_from_date_str,
                    DATE_FORMAT(pr_to_date, '%Y-%m-%d') as pr_to_date_str,
                    pr_total_days, pr_status, pr_leave_duration, pr_reason, pr_created_by
             FROM pr_leave_request WHERE pr_leave_request_id = ?`,
            [pr_leave_request_id]
        );

        if (oldRequests.length === 0) {
            await connection.rollback();
            return NextResponse.json({ success: false, message: 'Leave request not found' }, { status: 404 });
        }
        const oldLeave = oldRequests[0];

        // Resolve original requested days prior to any edits so partial approvals report accurate approved vs rejected days
        let originalRequestedDays = Number(oldLeave.pr_total_days || 0);
        try {
            const [actLogs]: any = await connection.query(
                `SELECT action_type, old_data, new_data
                 FROM pr_leave_request_activity_logs
                 WHERE table_name = 'pr_leave_request' AND record_id = ?
                 ORDER BY log_id ASC`,
                [String(pr_leave_request_id)]
            );
            if (actLogs && actLogs.length > 0) {
                const parseLogJson = (raw: any) => {
                    if (!raw) return null;
                    if (typeof raw === 'string') {
                        try { return JSON.parse(raw); } catch { return null; }
                    }
                    return raw;
                };
                const insertLog = actLogs.find((l: any) => l.action_type === 'INSERT');
                const firstUpdateLog = actLogs.find((l: any) => l.action_type === 'UPDATE');
                const insData = parseLogJson(insertLog?.new_data);
                const updOldData = parseLogJson(firstUpdateLog?.old_data);
                const origFromLog = Number(insData?.pr_total_days ?? updOldData?.pr_total_days ?? 0);
                if (origFromLog > 0) {
                    originalRequestedDays = origFromLog;
                }
            }
        } catch {
            // Ignore if activity log table does not exist
        }

        // 🛡️ Guard: Self-Approval is strictly disallowed!
        // A manager or employee cannot approve or reject their own leave request.
        // Manager leave requests must be reviewed and approved by an Administrator.
        if (pr_status === 'APPROVED' || pr_status === 'REJECTED') {
            const currentEmpId = String(user.employeeId || (user as any)?.pr_employee_id || user.userId || '');
            const targetEmpId = String(oldLeave.pr_employee_id || '');
            const isAdmin = ['ADMIN', 'SUPERADMIN', 'OWNER', 'MASTER'].includes(userRole);

            if (!isAdmin && currentEmpId && targetEmpId && currentEmpId === targetEmpId) {
                await connection.rollback();
                return NextResponse.json(
                    { success: false, message: 'Self-approval is not allowed. Manager leave requests must be approved by an Administrator.' },
                    { status: 403 }
                );
            }
        }

        // 🛡️ Predefined Week-off & Holiday Validation on Update
        if (pr_status !== 'REJECTED') {
            const dateValidation = await validateLeaveDatesPredefined(
                connection,
                oldLeave.pr_employee_id,
                oldLeave.pr_company_id,
                formattedFromDate,
                formattedToDate
            );
            if (!dateValidation.isValid) {
                await connection.rollback();
                return NextResponse.json(
                    { success: false, message: dateValidation.message, predefined: true, issue: dateValidation.issue, issues: dateValidation.issues },
                    { status: 400 }
                );
            }
        }

        const [overlappingLeaves]: any = await connection.query(
            `SELECT pr_leave_request_id, pr_leave_duration, 
                    DATE_FORMAT(pr_from_date, '%Y-%m-%d') as pr_from_date, 
                    DATE_FORMAT(pr_to_date, '%Y-%m-%d') as pr_to_date 
             FROM pr_leave_request 
             WHERE (
                 pr_employee_id = ? 
                 OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                 OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
             )
             AND pr_leave_request_id != ?
             AND pr_status != 'REJECTED'
             AND pr_from_date <= ? 
             AND pr_to_date >= ?`,
            [oldLeave.pr_employee_id, oldLeave.pr_employee_id, oldLeave.pr_employee_id, pr_leave_request_id, formattedToDate, formattedFromDate]
        );

        const getHalfDaySession = (dur: string | null | undefined): 'first' | 'second' | null => {
            if (!dur) return null;
            const d = String(dur).trim().toLowerCase();
            if (d.includes('morning') || d.includes('first') || d.includes('1st')) return 'first';
            if (d.includes('evening') || d.includes('afternoon') || d.includes('second') || d.includes('2nd')) return 'second';
            return null;
        };

        const editSession = getHalfDaySession(pr_leave_duration);
        const isEditSingleDay = formattedFromDate === formattedToDate;

        const realEditOverlapping = overlappingLeaves.filter((existing: any) => {
            const rawFrom = existing.pr_from_date instanceof Date ? existing.pr_from_date.toISOString().split('T')[0] : String(existing.pr_from_date).split('T')[0];
            const rawTo = existing.pr_to_date instanceof Date ? existing.pr_to_date.toISOString().split('T')[0] : String(existing.pr_to_date).split('T')[0];
            const isExistSingleDay = rawFrom === rawTo;

            if (isEditSingleDay && isExistSingleDay && rawFrom === formattedFromDate) {
                const existSession = getHalfDaySession(existing.pr_leave_duration);
                if (editSession && existSession && editSession !== existSession) {
                    return false;
                }
            }
            return true;
        });

        if (realEditOverlapping.length > 0) {
            await connection.rollback();
            const res = NextResponse.json(
                { success: false, message: 'A leave request already exists for the selected dates.' },
                { status: 400 }
            );
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }

        // 1. Get current leave request details to calculate balance changes
        const oldYear = new Date(oldLeave.pr_from_date).getFullYear().toString();
        const newYear = new Date(formattedFromDate).getFullYear().toString();

        // 🚀 ADVANCED SPLIT APPROVAL MODE (e.g., 1d CL + 2d LOP from a single 3-day request)
        if (hasSplitAllocations && pr_status === 'APPROVED') {
            const normalizedSplits = split_allocations.map((s: any) => ({
                pr_leave_type_id: Number(s?.pr_leave_type_id),
                pr_total_days: Number(s?.pr_total_days),
                pr_leave_duration: String(s?.pr_leave_duration || pr_leave_duration || 'Full Day'),
            }));

            for (const s of normalizedSplits) {
                if (!s.pr_leave_type_id || Number.isNaN(s.pr_leave_type_id) || !s.pr_total_days || s.pr_total_days <= 0) {
                    await connection.rollback();
                    return NextResponse.json(
                        { success: false, message: 'Each split row must have a valid Leave Type and Days greater than 0.' },
                        { status: 400 }
                    );
                }
            }

            const totalSplitDays = Number(normalizedSplits.reduce((acc: number, s: any) => acc + s.pr_total_days, 0).toFixed(2));
            const targetDays = Number((Number(pr_total_days || oldLeave.pr_total_days) || 0).toFixed(2));
            if (Math.abs(totalSplitDays - targetDays) > 0.01) {
                await connection.rollback();
                return NextResponse.json(
                    { success: false, message: `Split days (${totalSplitDays}) must exactly match requested leave days (${targetDays}).` },
                    { status: 400 }
                );
            }

            // Group requested days by leave_type_id so duplicate rows cannot bypass balance limits
            const groupedDaysByType = new Map<number, number>();
            for (const s of normalizedSplits) {
                groupedDaysByType.set(
                    s.pr_leave_type_id,
                    Number(((groupedDaysByType.get(s.pr_leave_type_id) || 0) + s.pr_total_days).toFixed(2))
                );
            }

            const leaveTypeMetaMap = new Map<number, any>();
            for (const [ltId, assignedDays] of groupedDaysByType.entries()) {
                const [ltRows]: any = await connection.query(
                    'SELECT pr_leave_type_id, pr_leave_name, pr_leave_code, pr_is_paid, pr_max_per_year, pr_max_per_month, pr_carry_forward_allowed FROM pr_leave_type_master WHERE pr_leave_type_id = ? LIMIT 1',
                    [ltId]
                );
                if (!ltRows || ltRows.length === 0) {
                    await connection.rollback();
                    return NextResponse.json(
                        { success: false, message: `Leave Type (ID: ${ltId}) not found in Leave Type Master.` },
                        { status: 400 }
                    );
                }
                const lt = ltRows[0];
                leaveTypeMetaMap.set(ltId, lt);
                const isPaid = Number(lt.pr_is_paid) === 1;

                // Ensure entitlement exists for yearly tracking
                let [entRows]: any = await connection.query(
                    `SELECT pr_entitlement_id, pr_balance, pr_total_allocated
                     FROM pr_employee_leave_entitlement
                     WHERE (
                         pr_employee_id = ?
                         OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                         OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                     ) AND pr_leave_type_id = ? AND pr_year = ?`,
                    [oldLeave.pr_employee_id, oldLeave.pr_employee_id, oldLeave.pr_employee_id, ltId, newYear]
                );

                if (isPaid) {
                    if (entRows.length === 0) {
                        const defAlloc = Number(lt.pr_max_per_year || 0);
                        await connection.query(
                            `INSERT INTO pr_employee_leave_entitlement (
                                pr_employee_id, pr_company_id, pr_leave_type_id, pr_year,
                                pr_total_allocated, pr_used, pr_balance, pr_created_at, pr_updated_at
                            ) VALUES (?, ?, ?, ?, ?, 0.00, ?, NOW(), NOW())`,
                            [oldLeave.pr_employee_id, oldLeave.pr_company_id, ltId, newYear, defAlloc, defAlloc]
                        );
                        const [reloaded]: any = await connection.query(
                            `SELECT pr_entitlement_id, pr_balance, pr_total_allocated
                             FROM pr_employee_leave_entitlement
                             WHERE (
                                 pr_employee_id = ?
                                 OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                                 OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                             ) AND pr_leave_type_id = ? AND pr_year = ?`,
                            [oldLeave.pr_employee_id, oldLeave.pr_employee_id, oldLeave.pr_employee_id, ltId, newYear]
                        );
                        entRows = reloaded;
                    }

                    let availBalance = Number.parseFloat(entRows[0]?.pr_balance) || 0;
                    if (oldLeave.pr_status === 'APPROVED' && Number(oldLeave.pr_leave_type_id) === ltId && oldYear === newYear) {
                        availBalance += Number(oldLeave.pr_total_days || 0);
                    }

                    if (assignedDays > availBalance + 0.001) {
                        await connection.rollback();
                        return NextResponse.json(
                            { success: false, message: `Insufficient balance for ${lt.pr_leave_name}. Available: ${availBalance.toFixed(2)} day(s), Assigned: ${assignedDays.toFixed(2)} day(s).` },
                            { status: 400 }
                        );
                    }

                    // Monthly cap enforcement when Carry Forward is OFF
                    const carryFwd = Number(lt.pr_carry_forward_allowed || 0);
                    const maxMonth = Number(lt.pr_max_per_month || 0);
                    if (carryFwd === 0 && maxMonth > 0) {
                        const [mRows]: any = await connection.query(
                            `SELECT COALESCE(SUM(pr_total_days), 0) as used_in_month
                             FROM pr_leave_request
                             WHERE (
                                 pr_employee_id = ?
                                 OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                                 OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                             )
                               AND pr_leave_type_id = ?
                               AND pr_leave_request_id != ?
                               AND YEAR(pr_from_date) = YEAR(?)
                               AND MONTH(pr_from_date) = MONTH(?)
                               AND pr_status != 'REJECTED'`,
                            [oldLeave.pr_employee_id, oldLeave.pr_employee_id, oldLeave.pr_employee_id, ltId, pr_leave_request_id, formattedFromDate, formattedFromDate]
                        );
                        const usedInMonth = Number(mRows[0]?.used_in_month || 0);
                        const remMonth = Math.max(0, Number((maxMonth - usedInMonth).toFixed(2)));
                        if (assignedDays > remMonth + 0.001) {
                            await connection.rollback();
                            return NextResponse.json(
                                { success: false, message: `Monthly limit exceeded for ${lt.pr_leave_name}. Monthly limit: ${maxMonth} day(s), Used: ${usedInMonth} day(s), Available this month: ${remMonth} day(s), Assigned: ${assignedDays} day(s).` },
                                { status: 400 }
                            );
                        }
                    }
                }
            }

            // Build list of working dates within [formattedFromDate, formattedToDate]
            let autoSundayCfg: AutoSundayCompanyLike | null = null;
            try {
                await ensureCompanyAutoSundayCol(connection);
                const [compRows]: any = await connection.query(
                    `SELECT pr_auto_sunday_week_off,
                            DATE_FORMAT(pr_auto_sunday_week_off_until, '%Y-%m-%d') AS pr_auto_sunday_week_off_until,
                            pr_auto_sunday_week_off_history
                     FROM pr_company_master WHERE pr_company_id = ? LIMIT 1`,
                    [oldLeave.pr_company_id]
                );
                autoSundayCfg = compRows?.[0] || null;
            } catch {}

            let holidaySet = new Set<string>();
            try {
                const [hRows]: any = await connection.query(
                    `SELECT DATE_FORMAT(pr_holiday_date, '%Y-%m-%d') as h_date
                     FROM pr_holiday_master
                     WHERE pr_is_active = 1
                       AND (pr_company_id = ? OR pr_company_id IS NULL)
                       AND pr_holiday_date BETWEEN ? AND ?`,
                    [oldLeave.pr_company_id, formattedFromDate, formattedToDate]
                );
                holidaySet = new Set((hRows || []).map((h: any) => String(h.h_date)));
            } catch {}

            const workingDates: string[] = [];
            const startD = new Date(`${formattedFromDate}T00:00:00Z`);
            const endD = new Date(`${formattedToDate}T00:00:00Z`);
            for (let d = new Date(startD); d <= endD; d.setUTCDate(d.getUTCDate() + 1)) {
                const dStr = d.toISOString().slice(0, 10);
                const isSun = d.getUTCDay() === 0;
                if ((isSun && isAutoSundayWeekOffForDate(autoSundayCfg, dStr)) || holidaySet.has(dStr)) {
                    continue;
                }
                workingDates.push(dStr);
            }
            if (workingDates.length === 0) workingDates.push(formattedFromDate);

            // Revert old approved request balance & attendance if previously approved
            if (oldLeave.pr_status === 'APPROVED' && oldLeave.pr_leave_type_id) {
                await connection.query(`
                    UPDATE pr_employee_leave_entitlement
                    SET pr_used = GREATEST(0, pr_used - ?), pr_balance = pr_balance + ?, pr_updated_at = NOW()
                    WHERE (
                        pr_employee_id = ?
                        OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                        OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                    ) AND pr_leave_type_id = ? AND pr_year = ?
                `, [oldLeave.pr_total_days, oldLeave.pr_total_days, oldLeave.pr_employee_id, oldLeave.pr_employee_id, oldLeave.pr_employee_id, oldLeave.pr_leave_type_id, oldYear]);

                await syncAttendanceForLeave(connection, {
                    employeeId: oldLeave.pr_employee_id,
                    companyId: oldLeave.pr_company_id,
                    leaveTypeId: oldLeave.pr_leave_type_id,
                    fromDate: oldLeave.pr_from_date,
                    toDate: oldLeave.pr_to_date,
                    action: 'REMOVE'
                });
            }

            const approvalUser = user.username ? user.username.toUpperCase() : 'SYSTEM';
            const approverRole = pr_approver_role || (userRole === 'MANAGER' ? 'MANAGER' : 'ADMIN');
            let dateCursor = 0;

            const splitRanges: Array<{ ltId: number; days: number; duration: string; from: string; to: string; name: string }> = [];
            for (const s of normalizedSplits) {
                const wholeDays = Math.ceil(s.pr_total_days);
                const startIdx = Math.min(dateCursor, workingDates.length - 1);
                const endIdx = Math.min(startIdx + Math.max(0, wholeDays - 1), workingDates.length - 1);
                const segFrom = workingDates[startIdx];
                const segTo = workingDates[endIdx];
                if (s.pr_total_days >= 1) {
                    dateCursor = Math.min(workingDates.length - 1, endIdx + 1);
                } else {
                    // Half-day: keep same date cursor if another half-day follows
                    dateCursor = startIdx;
                }
                const ltMeta = leaveTypeMetaMap.get(s.pr_leave_type_id);
                splitRanges.push({
                    ltId: s.pr_leave_type_id,
                    days: s.pr_total_days,
                    duration: s.pr_total_days === 0.5 && s.pr_leave_duration === 'Full Day' ? 'Morning Half' : s.pr_leave_duration,
                    from: segFrom,
                    to: segTo,
                    name: ltMeta?.pr_leave_name || 'Leave'
                });
            }

            // Update original row with the first split segment
            const firstSeg = splitRanges[0];
            await connection.query(
                `UPDATE pr_leave_request
                 SET pr_leave_type_id = ?, pr_from_date = ?, pr_to_date = ?, pr_total_days = ?, pr_status = 'APPROVED',
                     pr_leave_duration = ?, pr_approved_by = ?, pr_approver_role = ?, pr_rejection_reason = NULL, pr_approved_at = NOW()
                 WHERE pr_leave_request_id = ?`,
                [firstSeg.ltId, firstSeg.from, firstSeg.to, firstSeg.days, firstSeg.duration, approvalUser, approverRole, pr_leave_request_id]
            );

            // Insert additional rows for remaining split segments
            for (let i = 1; i < splitRanges.length; i++) {
                const seg = splitRanges[i];
                const splitReason = oldLeave.pr_reason
                    ? `${oldLeave.pr_reason} (Split from #${pr_leave_request_id})`
                    : `Split from leave request #${pr_leave_request_id}`;
                await connection.query(
                    `INSERT INTO pr_leave_request (
                        pr_employee_id, pr_employee_name, pr_company_id, pr_leave_type_id, pr_from_date, pr_to_date,
                        pr_total_days, pr_leave_duration, pr_reason, pr_status, pr_approved_by, pr_approver_role,
                        pr_approved_at, pr_created_by, pr_created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'APPROVED', ?, ?, NOW(), ?, NOW())`,
                    [
                        oldLeave.pr_employee_id,
                        oldLeave.pr_employee_name || null,
                        oldLeave.pr_company_id,
                        seg.ltId,
                        seg.from,
                        seg.to,
                        seg.days,
                        seg.duration,
                        splitReason,
                        approvalUser,
                        approverRole,
                        oldLeave.pr_created_by || approvalUser
                    ]
                );
            }

            // Deduct entitlements (only for paid types OR unpaid types that have an entitlement row) & sync attendance
            for (const seg of splitRanges) {
                const ltMeta = leaveTypeMetaMap.get(seg.ltId);
                if (Number(ltMeta?.pr_is_paid) === 1) {
                    await connection.query(`
                        UPDATE pr_employee_leave_entitlement
                        SET pr_used = pr_used + ?, pr_balance = GREATEST(0, pr_balance - ?), pr_updated_at = NOW()
                        WHERE (
                            pr_employee_id = ?
                            OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                            OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                        ) AND pr_leave_type_id = ? AND pr_year = ?
                    `, [seg.days, seg.days, oldLeave.pr_employee_id, oldLeave.pr_employee_id, oldLeave.pr_employee_id, seg.ltId, newYear]);
                }
                await syncAttendanceForLeave(connection, {
                    employeeId: oldLeave.pr_employee_id,
                    companyId: oldLeave.pr_company_id,
                    leaveTypeId: seg.ltId,
                    fromDate: seg.from,
                    toDate: seg.to,
                    action: 'APPLY',
                    leaveDuration: seg.duration
                });
            }

            await connection.commit();

            const splitSummary = splitRanges.map(sr => `${sr.days}d ${sr.name}`).join(' + ');
            try {
                await (createNotification as any)({
                    employeeId: oldLeave.pr_employee_id,
                    companyId: oldLeave.pr_company_id || user?.companyId || 1,
                    category: 'LEAVE',
                    title: 'Leave Approved & Categorized',
                    message: `Your leave (${formattedFromDate} to ${formattedToDate}, ${targetDays} day(s)) was approved as: ${splitSummary}.`,
                    relatedId: String(pr_leave_request_id),
                    actionRoute: 'Leave'
                });
            } catch {}

            const res = NextResponse.json({
                success: true,
                message: `Leave approved successfully (${splitSummary}).`,
                splits: splitRanges
            });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            return res;
        }

        // 2. Check balance ONLY if new status is APPROVED (Single Leave Type Mode)
        if (pr_status === 'APPROVED') {
            const [ltInfo]: any = await connection.query(
                'SELECT pr_leave_name, pr_is_paid, pr_max_per_year, pr_max_per_month, pr_carry_forward_allowed FROM pr_leave_type_master WHERE pr_leave_type_id = ?',
                [pr_leave_type_id]
            );
            if (!ltInfo || ltInfo.length === 0) {
                await connection.rollback();
                const res = NextResponse.json(
                    { success: false, message: `Leave Type (ID: ${pr_leave_type_id}) not found in Leave Type Master.` },
                    { status: 400 }
                );
                res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                return res;
            }
            const ltRow = ltInfo[0];
            const isPaidSingle = Number(ltRow.pr_is_paid) === 1;

            let [entitlement]: any = await connection.query(
                `SELECT pr_balance, pr_total_allocated 
                 FROM pr_employee_leave_entitlement 
                 WHERE (
                     pr_employee_id = ? 
                     OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                     OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                 ) AND pr_leave_type_id = ? AND pr_year = ?`,
                [oldLeave.pr_employee_id, oldLeave.pr_employee_id, oldLeave.pr_employee_id, pr_leave_type_id, newYear]
            );

            if (entitlement.length === 0 && isPaidSingle) {
                const defAllocated = ltRow?.pr_max_per_year || 0;
                const [entPutInsRes]: any = await connection.query(
                    `INSERT INTO pr_employee_leave_entitlement (
                        pr_employee_id, pr_company_id, pr_leave_type_id, pr_year,
                        pr_total_allocated, pr_used, pr_balance, pr_created_at, pr_updated_at
                    ) VALUES (?, ?, ?, ?, ?, 0.00, ?, NOW(), NOW())`,
                    [oldLeave.pr_employee_id, oldLeave.pr_company_id, pr_leave_type_id, newYear, defAllocated, defAllocated]
                );
                await logActivity(
                    oldLeave.pr_company_id ? Number(oldLeave.pr_company_id) : null,
                    'Leave Entitlement',
                    'pr_employee_leave_entitlement',
                    entPutInsRes.insertId,
                    'INSERT',
                    null,
                    { pr_entitlement_id: entPutInsRes.insertId, pr_employee_id: oldLeave.pr_employee_id, pr_company_id: oldLeave.pr_company_id, pr_leave_type_id, pr_year: newYear, pr_total_allocated: defAllocated, pr_used: 0, pr_balance: defAllocated },
                    user?.userId ? String(user.userId) : (user?.username || 'SYSTEM'),
                    Number(oldLeave.pr_employee_id) || null,
                    'pr_employee_leave_entitlement_activity_logs'
                );
                const [newCreatedEnt]: any = await connection.query(
                    `SELECT pr_balance, pr_total_allocated 
                     FROM pr_employee_leave_entitlement 
                     WHERE (
                         pr_employee_id = ? 
                         OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                         OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                     ) AND pr_leave_type_id = ? AND pr_year = ?`,
                    [oldLeave.pr_employee_id, oldLeave.pr_employee_id, oldLeave.pr_employee_id, pr_leave_type_id, newYear]
                );
                entitlement = newCreatedEnt;
            }

            if (isPaidSingle) {
                let requiredNewDays = Number(pr_total_days);
                if (oldLeave.pr_status === 'APPROVED' && oldLeave.pr_leave_type_id === pr_leave_type_id && oldYear === newYear) {
                    const diff = Number(pr_total_days) - Number(oldLeave.pr_total_days);
                    requiredNewDays = Math.max(0, diff);
                }

                const currentBalance = Number.parseFloat(entitlement[0]?.pr_balance) || 0;
                if (requiredNewDays > currentBalance + 0.001) {
                    await connection.rollback();
                    return NextResponse.json(
                        { success: false, message: `Insufficient leave balance for ${ltRow.pr_leave_name}. Available: ${currentBalance} day(s), Requested: ${requiredNewDays} day(s). Use Split Approval to assign excess days to an unpaid leave type.` },
                        { status: 400 }
                    );
                }

                // Monthly cap enforcement when Carry Forward is OFF
                const carryFwd = Number(ltRow.pr_carry_forward_allowed || 0);
                const maxMonth = Number(ltRow.pr_max_per_month || 0);
                if (carryFwd === 0 && maxMonth > 0) {
                    const [mRows]: any = await connection.query(
                        `SELECT COALESCE(SUM(pr_total_days), 0) as used_in_month
                         FROM pr_leave_request
                         WHERE (
                             pr_employee_id = ?
                             OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                             OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                         )
                           AND pr_leave_type_id = ?
                           AND pr_leave_request_id != ?
                           AND YEAR(pr_from_date) = YEAR(?)
                           AND MONTH(pr_from_date) = MONTH(?)
                           AND pr_status != 'REJECTED'`,
                        [oldLeave.pr_employee_id, oldLeave.pr_employee_id, oldLeave.pr_employee_id, pr_leave_type_id, pr_leave_request_id, formattedFromDate, formattedFromDate]
                    );
                    const usedInMonth = Number(mRows[0]?.used_in_month || 0);
                    const remMonth = Math.max(0, Number((maxMonth - usedInMonth).toFixed(2)));
                    if (Number(pr_total_days) > remMonth + 0.001) {
                        await connection.rollback();
                        return NextResponse.json(
                            { success: false, message: `Monthly limit exceeded for ${ltRow.pr_leave_name}. Limit: ${maxMonth} day(s)/month, Available this month: ${remMonth} day(s), Assigned: ${pr_total_days} day(s). Use Split Approval to assign excess days to an unpaid leave type.` },
                            { status: 400 }
                        );
                    }
                }
            }
        }

        // 3. Revert the old transaction entirely if it was APPROVED
        if (oldLeave.pr_status === 'APPROVED') {
            const [oldEnt]: any = await connection.query(
                `SELECT * FROM pr_employee_leave_entitlement 
                 WHERE (
                     pr_employee_id = ? 
                     OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                     OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                 ) AND pr_leave_type_id = ? AND pr_year = ?`,
                [oldLeave.pr_employee_id, oldLeave.pr_employee_id, oldLeave.pr_employee_id, oldLeave.pr_leave_type_id, oldYear]
            );

            await connection.query(`
                UPDATE pr_employee_leave_entitlement 
                SET pr_used = pr_used - ?, pr_balance = pr_balance + ?, pr_updated_at = NOW()
                WHERE (
                    pr_employee_id = ? 
                    OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                    OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                ) AND pr_leave_type_id = ? AND pr_year = ?
            `, [oldLeave.pr_total_days, oldLeave.pr_total_days, oldLeave.pr_employee_id, oldLeave.pr_employee_id, oldLeave.pr_employee_id, oldLeave.pr_leave_type_id, oldYear]);

            const [newEnt]: any = await connection.query(
                `SELECT * FROM pr_employee_leave_entitlement 
                 WHERE (
                     pr_employee_id = ? 
                     OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                     OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                 ) AND pr_leave_type_id = ? AND pr_year = ?`,
                [oldLeave.pr_employee_id, oldLeave.pr_employee_id, oldLeave.pr_employee_id, oldLeave.pr_leave_type_id, oldYear]
            );
            if (oldEnt.length > 0 && newEnt.length > 0) {
                 await logActivity(
                     oldLeave.pr_company_id,
                     'Leave Entitlement',
                     'pr_employee_leave_entitlement',
                     oldEnt[0].pr_entitlement_id,
                     'UPDATE',
                     oldEnt[0],
                     newEnt[0],
                     user.userId,
                     oldLeave.pr_employee_id,
                     'pr_employee_leave_entitlement_activity_logs'
                 );
            }
        }

        // 4. Update the leave request itself
        let approvalUser: string | null = null;
        let approverRole: string | null = null;
        let rejectionReason: string | null = null;
        if (pr_status === 'APPROVED' || pr_status === 'REJECTED') {
            approvalUser = user.username ? user.username.toUpperCase() : 'SYSTEM';
            approverRole = pr_approver_role || (userRole === 'MANAGER' ? 'MANAGER' : 'ADMIN');
            if (pr_status === 'REJECTED') {
                rejectionReason = pr_rejection_reason || 'Rejected';
            }
        } else {
            rejectionReason = pr_rejection_reason || null;
        }

        await connection.query(`
            UPDATE pr_leave_request 
            SET pr_leave_type_id = ?, pr_from_date = ?, pr_to_date = ?, pr_total_days = ?, pr_status = ?, pr_leave_duration = ?,
                pr_approved_by = ?, pr_approver_role = ?, pr_rejection_reason = ?, pr_approved_at = ${ (pr_status === 'APPROVED' || pr_status === 'REJECTED') ? 'NOW()' : 'NULL' }
            WHERE pr_leave_request_id = ?
        `,[pr_leave_type_id || null, formattedFromDate, formattedToDate, pr_total_days, pr_status, pr_leave_duration, approvalUser, approverRole, rejectionReason, pr_leave_request_id]);

        const [newRequests]: any = await connection.query(
            `SELECT pr_employee_id, pr_company_id, pr_leave_type_id, pr_from_date, pr_to_date, pr_total_days, pr_status, pr_leave_duration 
             FROM pr_leave_request WHERE pr_leave_request_id = ?`,
            [pr_leave_request_id]
        );

        if (newRequests.length > 0) {
            await logActivity(
                oldLeave.pr_company_id,
                'Leave Request',
                'pr_leave_request',
                pr_leave_request_id,
                'UPDATE',
                oldLeave,
                newRequests[0],
                user.userId,
                oldLeave.pr_employee_id,
                'pr_leave_request_activity_logs'
            );
        }

        // 5. Apply the new transaction ONLY if it is APPROVED
        if (pr_status === 'APPROVED') {
            const [oldEnt]: any = await connection.query(
                `SELECT * FROM pr_employee_leave_entitlement 
                 WHERE (
                     pr_employee_id = ? 
                     OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                     OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                 ) AND pr_leave_type_id = ? AND pr_year = ?`,
                [oldLeave.pr_employee_id, oldLeave.pr_employee_id, oldLeave.pr_employee_id, pr_leave_type_id, newYear]
            );

            await connection.query(`
                UPDATE pr_employee_leave_entitlement 
                SET pr_used = pr_used + ?, pr_balance = pr_balance - ?, pr_updated_at = NOW()
                WHERE (
                    pr_employee_id = ? 
                    OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                    OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                ) AND pr_leave_type_id = ? AND pr_year = ?
            `, [pr_total_days, pr_total_days, oldLeave.pr_employee_id, oldLeave.pr_employee_id, oldLeave.pr_employee_id, pr_leave_type_id, newYear]);

            const [newEnt]: any = await connection.query(
                `SELECT * FROM pr_employee_leave_entitlement 
                 WHERE (
                     pr_employee_id = ? 
                     OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                     OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                 ) AND pr_leave_type_id = ? AND pr_year = ?`,
                [oldLeave.pr_employee_id, oldLeave.pr_employee_id, oldLeave.pr_employee_id, pr_leave_type_id, newYear]
            );
            if (oldEnt.length > 0 && newEnt.length > 0) {
                 await logActivity(
                     oldLeave.pr_company_id,
                     'Leave Entitlement',
                     'pr_employee_leave_entitlement',
                     oldEnt[0].pr_entitlement_id,
                     'UPDATE',
                     oldEnt[0],
                     newEnt[0],
                     user.userId,
                     oldLeave.pr_employee_id,
                     'pr_employee_leave_entitlement_activity_logs'
                 );
            }
        }

        if (oldLeave.pr_status === 'APPROVED' && oldLeave.pr_leave_type_id) {
            await syncAttendanceForLeave(connection, {
                employeeId: oldLeave.pr_employee_id,
                companyId: oldLeave.pr_company_id,
                leaveTypeId: oldLeave.pr_leave_type_id,
                fromDate: oldLeave.pr_from_date,
                toDate: oldLeave.pr_to_date,
                action: 'REMOVE'
            });
        }

        if (pr_status === 'APPROVED' && pr_leave_type_id) {
            await syncAttendanceForLeave(connection, {
                employeeId: oldLeave.pr_employee_id,
                companyId: oldLeave.pr_company_id,
                leaveTypeId: pr_leave_type_id,
                fromDate: formattedFromDate,
                toDate: formattedToDate,
                action: 'APPLY'
            });
        }

        await connection.commit();

        const editedDays = Number(pr_total_days || 0);
        const origDays = originalRequestedDays > 0 ? originalRequestedDays : Number(oldLeave.pr_total_days || editedDays);
        const prevDays = Number(oldLeave.pr_total_days || 0);
        const oldFromStr = oldLeave.pr_from_date_str || new Date(oldLeave.pr_from_date).toLocaleDateString('en-CA');
        const oldToStr = oldLeave.pr_to_date_str || new Date(oldLeave.pr_to_date).toLocaleDateString('en-CA');
        const wasEdited =
            formattedFromDate !== oldFromStr ||
            formattedToDate !== oldToStr ||
            editedDays !== prevDays ||
            String(pr_leave_duration || '') !== String(oldLeave.pr_leave_duration || '') ||
            editedDays !== origDays;

        const fmtDays = (n: number) => Number(Number(n || 0).toFixed(2)).toString();
        const dateRangeLabel = formattedFromDate === formattedToDate ? formattedFromDate : `${formattedFromDate} to ${formattedToDate}`;

        let approvedDays = 0;
        let rejectedDays = 0;

        if (pr_status === 'APPROVED') {
            approvedDays = editedDays;
            rejectedDays = Math.max(0, Number((origDays - editedDays).toFixed(2)));
        } else if (pr_status === 'REJECTED') {
            approvedDays = 0;
            rejectedDays = origDays > 0 ? origDays : editedDays;
        } else {
            approvedDays = 0;
            rejectedDays = Math.max(0, Number((origDays - editedDays).toFixed(2)));
        }

        try {
            const rejectionReasonVal = body.pr_rejection_reason || body.rejection_reason || '';
            const reasonSuffix = rejectionReasonVal ? ` Reason: ${rejectionReasonVal}` : '';
            let notifTitle = 'Leave Request Updated';
            let notifMsg = `Updated to ${fmtDays(editedDays)} day(s) for ${dateRangeLabel} (pending approval).`;

            if (pr_status === 'APPROVED') {
                if (wasEdited) {
                    notifTitle = rejectedDays > 0 ? 'Leave Partially Approved' : 'Leave Approved';
                    notifMsg = rejectedDays > 0
                        ? `${fmtDays(approvedDays)} day(s) approved, ${fmtDays(rejectedDays)} day(s) rejected (of ${fmtDays(origDays)} requested) for ${dateRangeLabel}.`
                        : `${fmtDays(approvedDays)} day(s) approved, 0 day(s) rejected (edited) for ${dateRangeLabel}.`;
                } else {
                    notifTitle = 'Leave Approved';
                    notifMsg = `Your leave request for ${dateRangeLabel} (${fmtDays(approvedDays)} day(s)) has been approved.`;
                }
            } else if (pr_status === 'REJECTED') {
                notifTitle = 'Leave Rejected';
                notifMsg = wasEdited
                    ? `0 day(s) approved, ${fmtDays(rejectedDays)} day(s) rejected for ${dateRangeLabel}.${reasonSuffix}`
                    : `Your leave request for ${dateRangeLabel} (${fmtDays(rejectedDays)} day(s)) has been rejected.${reasonSuffix}`;
            } else {
                notifTitle = 'Leave Request Updated';
                notifMsg = rejectedDays > 0
                    ? `Updated to ${fmtDays(editedDays)} day(s) pending approval, ${fmtDays(rejectedDays)} day(s) rejected (of ${fmtDays(origDays)} requested) for ${dateRangeLabel}.`
                    : `Updated to ${fmtDays(editedDays)} day(s) for ${dateRangeLabel} (pending approval).`;
            }

            const empCompanyId = oldLeave.pr_company_id || user?.companyId || 1;
            let empUserId: number | null = null;
            let notifEmpId: number | string | null = oldLeave.pr_employee_id;
            try {
                const [userRows]: any = await connection.query(
                    `SELECT pr_user_id, pr_employee_id FROM pr_users
                     WHERE pr_employee_id = ?
                        OR pr_employee_id = (SELECT pr_employee_id FROM pr_employee_master WHERE id = ? LIMIT 1)
                        OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1)
                     LIMIT 1`,
                    [oldLeave.pr_employee_id, oldLeave.pr_employee_id, oldLeave.pr_employee_id]
                );
                empUserId = userRows[0]?.pr_user_id || null;
                if (userRows[0]?.pr_employee_id) {
                    notifEmpId = userRows[0].pr_employee_id;
                }
            } catch (uErr) {
                // Ignore lookup errors
            }

            await (createNotification as any)({
                userId: empUserId,
                employeeId: notifEmpId,
                companyId: empCompanyId,
                category: 'LEAVE',
                title: notifTitle,
                message: notifMsg,
                relatedId: String(pr_leave_request_id),
                actionRoute: 'Leave'
            });

            // If approved or rejected, mark pending manager notification for this leave request as read
            if (pr_status === 'APPROVED' || pr_status === 'REJECTED') {
                try {
                    await connection.query(
                        `UPDATE pr_notifications 
                         SET pr_is_read = 1 
                         WHERE pr_related_id = ? 
                           AND pr_category = 'TEAM' 
                           AND (pr_title LIKE '%Pending Approval%' OR pr_title LIKE '%Leave Request%')`,
                        [String(pr_leave_request_id)]
                    );
                } catch (pErr) {
                    console.warn('[Leave Request Update] Pending notif resolve notice:', pErr);
                }
            }
        } catch (nErr) {
            console.warn('[Leave Request Update] Notification trigger notice:', nErr);
        }
         const res = NextResponse.json({
             success: true,
             message: 'Leave request updated successfully',
             approvedDays,
             rejectedDays,
             requestedDays: origDays,
             wasEdited,
         });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;

    } catch (error: any) {
        await connection.rollback();
        console.error('Update leave request error:', error);
        const res = NextResponse.json({ success: false, message: error.message }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } finally {
        connection.release();
    }
}
