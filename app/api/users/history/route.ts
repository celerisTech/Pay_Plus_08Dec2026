import { NextResponse } from 'next/server';
import { executeQuery } from '../../utils/db';
import { ensureRbacTables } from '../../utils/rbac';
import { verifyAuth, checkPermission } from '../../utils/auth';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
        }
        if (!(await checkPermission(user, 'USERS', 'view'))) {
            return NextResponse.json({ success: false, message: 'Permission Denied' }, { status: 403 });
        }
        await ensureRbacTables();

        // 1. Fetch Pending Password Change Requests
        const pendingRows: any = await executeQuery(`
            SELECT 
                u.pr_user_id as user_id,
                u.pr_username as username,
                u.pr_role as role,
                u.pr_is_active as is_active,
                u.pr_password_update_status as password_update_status,
                u.pr_password_update_requested_at as password_requested_at,
                u.pr_pending_plain_password as pending_password,
                u.pr_created_at as created_at,
                COALESCE(u.pr_phone, e.pr_phone) as pr_phone,
                COALESCE(u.pr_email, e.pr_email) as pr_email,
                COALESCE(e.pr_employee_id, u.pr_employee_id) as pr_employee_id,
                e.pr_employee_code,
                CONCAT_WS(' ', NULLIF(TRIM(e.pr_first_name), ''), NULLIF(TRIM(e.pr_middle_name), ''), NULLIF(TRIM(e.pr_last_name), '')) as full_name,
                d.pr_department_name as department_name,
                sub.pr_subcategory_name as subdepartment_name,
                desig.pr_designation_name as designation_name
            FROM pr_users u
            LEFT JOIN pr_employee_master e ON (u.pr_employee_id = e.pr_employee_id OR u.pr_employee_id = e.id)
            LEFT JOIN pr_department_master d ON (COALESCE(u.pr_department_id, e.pr_department_id) = d.pr_department_id)
            LEFT JOIN pr_department_subcategory_master sub ON e.pr_subcategory_id = sub.pr_subcategory_id
            LEFT JOIN pr_designation_master desig ON e.pr_designation_id = desig.pr_designation_id
            WHERE u.pr_password_update_status = 'PENDING' 
               OR u.pr_pending_plain_password IS NOT NULL
            ORDER BY COALESCE(u.pr_password_update_requested_at, u.pr_created_at) DESC
        `);

        const pendingList = Array.isArray(pendingRows) ? pendingRows.map((item: any) => ({
            id: `pending-${item.user_id}-pw`,
            user_id: item.user_id,
            pr_employee_id: item.pr_employee_id ?? null,
            employee_id: item.pr_employee_id ?? null,
            username: item.username,
            full_name: item.full_name || item.username,
            employee_code: item.pr_employee_code || item.username,
            department_name: item.department_name || 'Staff',
            subdepartment_name: item.subdepartment_name || '',
            designation_name: item.designation_name || '',
            role: item.role || 'Employee',
            phone: item.pr_phone,
            email: item.pr_email,
            is_password_pending: 1,
            pending_password: item.pending_password || null,
            password_update_status: 'PENDING',
            password_requested_at: item.password_requested_at || item.created_at,
            requested_at: item.password_requested_at || item.created_at,
            request_type: 'PASSWORD_UPDATE',
            type_label: 'Password Change Request',
            status: 'PENDING',
            is_pending: 1,
            is_active: item.is_active
        })) : [];

        // 2. Fetch Password Update Activity Logs from pr_users_activity_logs
        const logRows: any = await executeQuery(`
            SELECT 
                l.log_id,
                l.pr_company_id,
                l.pr_employee_id,
                COALESCE(e.pr_employee_id, target_u.pr_employee_id, l.pr_employee_id) as resolved_employee_id,
                l.module_name,
                l.table_name,
                l.record_id,
                l.action_type,
                l.old_data,
                l.new_data,
                l.changed_by,
                l.changed_at,
                actor.pr_username as changed_by_username,
                target_u.pr_username as target_username,
                target_u.pr_role as target_role,
                target_u.pr_email as target_email,
                target_u.pr_phone as target_phone,
                e.pr_employee_code,
                CONCAT_WS(' ', NULLIF(TRIM(e.pr_first_name), ''), NULLIF(TRIM(e.pr_middle_name), ''), NULLIF(TRIM(e.pr_last_name), '')) as full_name,
                d.pr_department_name as department_name,
                sub.pr_subcategory_name as subdepartment_name,
                desig.pr_designation_name as designation_name
            FROM pr_users_activity_logs l
            LEFT JOIN pr_users actor ON l.changed_by = CAST(actor.pr_user_id AS CHAR)
            LEFT JOIN pr_users target_u ON l.record_id = CAST(target_u.pr_user_id AS CHAR)
            LEFT JOIN pr_employee_master e ON (target_u.pr_employee_id = e.pr_employee_id OR target_u.pr_employee_id = e.id OR l.pr_employee_id = e.pr_employee_id OR l.pr_employee_id = e.id)
            LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
            LEFT JOIN pr_department_subcategory_master sub ON e.pr_subcategory_id = sub.pr_subcategory_id
            LEFT JOIN pr_designation_master desig ON e.pr_designation_id = desig.pr_designation_id
            WHERE (l.table_name = 'pr_users' OR l.module_name = 'User Management')
              AND (
                  JSON_EXTRACT(l.new_data, '$.action') LIKE '%PASSWORD%'
                  OR JSON_EXTRACT(l.old_data, '$.password_update_status') IS NOT NULL
                  OR JSON_EXTRACT(l.new_data, '$.status') = 'APPROVED'
              )
            ORDER BY l.changed_at DESC
            LIMIT 100
        `);

        // 3. Fetch past users records who specifically requested a password update
        const pastUserRows: any = await executeQuery(`
            SELECT 
                u.pr_user_id as user_id,
                u.pr_username as username,
                u.pr_role as role,
                u.pr_is_active as is_active,
                u.pr_password_update_status as password_update_status,
                u.pr_password_update_requested_at as password_requested_at,
                u.pr_created_at as created_at,
                u.pr_updated_at as updated_at,
                COALESCE(u.pr_phone, e.pr_phone) as phone,
                COALESCE(u.pr_email, e.pr_email) as email,
                COALESCE(e.pr_employee_id, u.pr_employee_id) as pr_employee_id,
                e.pr_employee_code,
                CONCAT_WS(' ', NULLIF(TRIM(e.pr_first_name), ''), NULLIF(TRIM(e.pr_middle_name), ''), NULLIF(TRIM(e.pr_last_name), '')) as full_name,
                d.pr_department_name as department_name,
                sub.pr_subcategory_name as subdepartment_name,
                desig.pr_designation_name as designation_name
            FROM pr_users u
            LEFT JOIN pr_employee_master e ON (u.pr_employee_id = e.pr_employee_id OR u.pr_employee_id = e.id)
            LEFT JOIN pr_department_master d ON (COALESCE(u.pr_department_id, e.pr_department_id) = d.pr_department_id)
            LEFT JOIN pr_department_subcategory_master sub ON e.pr_subcategory_id = sub.pr_subcategory_id
            LEFT JOIN pr_designation_master desig ON e.pr_designation_id = desig.pr_designation_id
            WHERE (u.pr_password_update_requested_at IS NOT NULL OR u.pr_password_update_status IN ('APPROVED', 'REJECTED'))
              AND (u.pr_password_update_status != 'PENDING')
            ORDER BY COALESCE(u.pr_updated_at, u.pr_password_update_requested_at) DESC
        `);

        // Format history entries strictly for Password Requests
        const historyMap = new Map<string, any>();

        // A. From activity logs
        if (Array.isArray(logRows)) {
            for (const log of logRows) {
                let parsedNewData: any = {};
                let parsedOldData: any = {};
                try {
                    parsedNewData = typeof log.new_data === 'string' ? JSON.parse(log.new_data) : (log.new_data || {});
                } catch {}
                try {
                    parsedOldData = typeof log.old_data === 'string' ? JSON.parse(log.old_data) : (log.old_data || {});
                } catch {}

                const action = (parsedNewData.action || '').toUpperCase();
                const isRejected = action.includes('PASSWORD_REJECTED') || (parsedNewData.status === 'REJECTED');
                const status = isRejected ? 'REJECTED' : 'APPROVED';
                const remarks = isRejected
                    ? 'Password update request was declined'
                    : 'Password change request approved successfully';

                const key = `log-${log.log_id}`;
                historyMap.set(key, {
                    id: key,
                    user_id: log.record_id ? Number(log.record_id) : null,
                    pr_employee_id: log.resolved_employee_id ?? null,
                    employee_id: log.resolved_employee_id ?? null,
                    username: log.target_username || parsedNewData.username || log.changed_by_username || 'User',
                    full_name: log.full_name || log.target_username || 'Employee',
                    employee_code: log.pr_employee_code || log.target_username || '-',
                    department_name: log.department_name || 'Staff',
                    subdepartment_name: log.subdepartment_name || '',
                    designation_name: log.designation_name || '',
                    role: log.target_role || 'Employee',
                    phone: log.target_phone,
                    email: log.target_email,
                    request_type: 'PASSWORD_UPDATE',
                    type_label: 'Password Change Request',
                    status,
                    requested_at: parsedOldData.requested_at || log.changed_at,
                    resolved_at: log.changed_at,
                    resolved_by: log.changed_by_username || log.changed_by || 'Manager/Admin',
                    remarks
                });
            }
        }

        // B. From past users table (for historical records that requested password change)
        if (Array.isArray(pastUserRows)) {
            for (const u of pastUserRows) {
                const userKey = `pw-user-${u.user_id}-${u.password_requested_at || u.updated_at}`;
                // Avoid duplicating if activity log already captured this user
                const alreadyExists = Array.from(historyMap.values()).some(h => h.user_id === u.user_id);
                if (!alreadyExists && !historyMap.has(userKey)) {
                    const isRejected = u.password_update_status === 'REJECTED';
                    const status = isRejected ? 'REJECTED' : 'APPROVED';
                    const remarks = isRejected 
                        ? 'Password update request declined'
                        : 'Password change request approved successfully';

                    historyMap.set(userKey, {
                        id: userKey,
                        user_id: u.user_id,
                        pr_employee_id: u.pr_employee_id ?? null,
                        employee_id: u.pr_employee_id ?? null,
                        username: u.username,
                        full_name: u.full_name || u.username,
                        employee_code: u.pr_employee_code || u.username,
                        department_name: u.department_name || 'Staff',
                        subdepartment_name: u.subdepartment_name || '',
                        designation_name: u.designation_name || '',
                        role: u.role || 'Employee',
                        phone: u.phone,
                        email: u.email,
                        request_type: 'PASSWORD_UPDATE',
                        type_label: 'Password Change Request',
                        status,
                        requested_at: u.password_requested_at || u.created_at,
                        resolved_at: u.updated_at || u.created_at,
                        resolved_by: 'Administrator',
                        remarks
                    });
                }
            }
        }

        const historyList = Array.from(historyMap.values()).sort((a, b) => {
            const timeA = new Date(a.resolved_at || a.requested_at || 0).getTime();
            const timeB = new Date(b.resolved_at || b.requested_at || 0).getTime();
            return timeB - timeA;
        });

        const totalPending = pendingList.length;
        const totalHistory = historyList.length;
        const totalApproved = historyList.filter(h => h.status === 'APPROVED').length;
        const totalRejected = historyList.filter(h => h.status === 'REJECTED' || h.status === 'DECLINED').length;

        const res = NextResponse.json({
            success: true,
            data: {
                pending: pendingList,
                history: historyList,
                stats: {
                    totalPending,
                    totalHistory,
                    totalApproved,
                    totalRejected
                }
            }
        });

        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        return res;
    } catch (error: any) {
        console.error('Error fetching password requests history:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    }
}
