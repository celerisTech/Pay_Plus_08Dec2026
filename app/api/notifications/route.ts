import { NextResponse } from 'next/server';
import { verifyAuth } from '../utils/auth';
import { executeQuery } from '../utils/db';
import { ensureNotificationsTable, autoSeedInitialNotifications } from '../utils/notifications';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated || !user) {
        return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }

    try {
        await ensureNotificationsTable();

        const url = new URL(req.url);
        const scope = (url.searchParams.get('scope') || 'all').toLowerCase();
        const queryCompanyId = url.searchParams.get('companyId') ? Number(url.searchParams.get('companyId')) : null;

        const userId = user.userId || user.id || user.pr_user_id;
        const employeeId = user.employeeId || user.pr_employee_id || null;
        const companyId = queryCompanyId || user.companyId || user.pr_company_id || 1;
        const userRole = (user.role || user.pr_role || '').toUpperCase();
        const isManagerOrAdmin = ['MANAGER', 'ADMIN', 'OWNER', 'SUPERADMIN', 'MASTER'].includes(userRole);

        // Auto seed initial welcome notifications if empty
        await autoSeedInitialNotifications(userId, employeeId, companyId);

        let scopeCondition = '';
        if (scope === 'personal') {
            scopeCondition = ` AND (
                pr_category IN ('LEAVE', 'PAYROLL', 'ATTENDANCE', 'PROFILE', 'PASSWORD')
                AND pr_category NOT IN ('ANNOUNCEMENT', 'COMPANY', 'TEAM')
                AND pr_title NOT LIKE '%Pending Approval%'
                AND pr_title NOT LIKE '%Password Reset Request%'
                AND (pr_title NOT LIKE '%company%' AND pr_title NOT LIKE '%holiday%' AND pr_title NOT LIKE '%all staff%' AND pr_title NOT LIKE '%team%')
            )`;
        } else if (scope === 'company') {
            scopeCondition = ` AND (
                (
                    pr_category IN ('ANNOUNCEMENT', 'COMPANY', 'TEAM')
                    OR pr_title LIKE '%announcement%'
                    OR pr_title LIKE '%holiday%'
                    OR pr_title LIKE '%company%'
                    OR pr_title LIKE '%all staff%'
                    OR pr_title LIKE '%Pending Approval%'
                    OR pr_title LIKE '%Password Reset Request%'
                )
                AND pr_title NOT IN ('Leave Approved', 'Leave Rejected', 'Leave Auto-Approved', 'Leave Request Submitted')
                AND pr_title NOT LIKE 'Your leave%'
                AND pr_category != 'PAYROLL'
            )`;
        }

        const managerTeamClause = isManagerOrAdmin
            ? `OR ((pr_company_id = ? OR pr_company_id IS NULL) AND (pr_category IN ('TEAM', 'ANNOUNCEMENT', 'COMPANY') OR pr_title LIKE '%Pending Approval%' OR pr_title LIKE '%Password Reset Request%'))`
            : '';

        const queryParams = isManagerOrAdmin
            ? [userId, employeeId || -1, companyId, companyId]
            : [userId, employeeId || -1, companyId];

        // Fetch notifications for authenticated user/employee with scope filter
        const rows: any = await executeQuery(`
            SELECT 
                pr_notification_id as id,
                pr_category as category,
                pr_title as title,
                pr_message as message,
                pr_is_read as is_read,
                pr_created_at as created_at,
                pr_related_id as related_id,
                pr_action_route as action_route
            FROM pr_notifications
            WHERE (
                (pr_user_id = ? OR (pr_employee_id = ? AND pr_employee_id IS NOT NULL))
                OR (pr_user_id IS NULL AND pr_employee_id IS NULL)
                ${managerTeamClause}
            )
              AND (pr_company_id = ? OR pr_company_id IS NULL)
              AND pr_is_deleted = 0
              ${scopeCondition}
            ORDER BY pr_created_at DESC
        `, queryParams);

        // Calculate total unread counts breakdown for badges
        const countBreakdownRows: any = await executeQuery(`
            SELECT 
                COUNT(*) as all_unread,
                SUM(CASE WHEN 
                    pr_category IN ('LEAVE', 'PAYROLL', 'ATTENDANCE', 'PROFILE', 'PASSWORD')
                    AND pr_category NOT IN ('ANNOUNCEMENT', 'COMPANY', 'TEAM')
                    AND pr_title NOT LIKE '%Pending Approval%'
                    AND pr_title NOT LIKE '%Password Reset Request%'
                    AND (pr_title NOT LIKE '%company%' AND pr_title NOT LIKE '%holiday%' AND pr_title NOT LIKE '%all staff%' AND pr_title NOT LIKE '%team%')
                THEN 1 ELSE 0 END) as personal_unread,
                SUM(CASE WHEN 
                    (
                        pr_category IN ('ANNOUNCEMENT', 'COMPANY', 'TEAM')
                        OR pr_title LIKE '%announcement%'
                        OR pr_title LIKE '%holiday%'
                        OR pr_title LIKE '%company%'
                        OR pr_title LIKE '%all staff%'
                        OR pr_title LIKE '%Pending Approval%'
                        OR pr_title LIKE '%Password Reset Request%'
                    )
                    AND pr_title NOT IN ('Leave Approved', 'Leave Rejected', 'Leave Auto-Approved', 'Leave Request Submitted')
                    AND pr_title NOT LIKE 'Your leave%'
                    AND pr_category != 'PAYROLL'
                THEN 1 ELSE 0 END) as company_unread
            FROM pr_notifications
            WHERE (
                (pr_user_id = ? OR (pr_employee_id = ? AND pr_employee_id IS NOT NULL))
                OR (pr_user_id IS NULL AND pr_employee_id IS NULL)
                ${managerTeamClause}
            )
              AND (pr_company_id = ? OR pr_company_id IS NULL)
              AND pr_is_read = 0
              AND pr_is_deleted = 0
        `, queryParams);

        const rawRows: any[] = rows || [];
        const seenKeys = new Set<string>();
        const dedupedRows = rawRows.filter((row: any) => {
            const key = [
                String(row.category || '').toUpperCase(),
                String(row.title || '').trim().toLowerCase(),
                String(row.message || '').trim().toLowerCase(),
                String(row.related_id || '').trim(),
            ].join('|');
            if (seenKeys.has(key)) return false;
            seenKeys.add(key);
            return true;
        });

        const counts = countBreakdownRows[0] || {};
        const unreadCount = scope === 'company' 
            ? Number(counts.company_unread || 0)
            : scope === 'personal'
            ? Number(counts.personal_unread || 0)
            : Number(counts.all_unread || 0);

        const res = NextResponse.json({
            success: true,
            scope,
            data: dedupedRows,
            unread_count: unreadCount,
            all_unread_count: Number(counts.all_unread || 0),
            personal_unread_count: Number(counts.personal_unread || 0),
            company_unread_count: Number(counts.company_unread || 0),
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        return res;
    } catch (error: any) {
        console.error('[Notifications API] GET Error:', error);
        return NextResponse.json({ success: false, message: error.message || 'Failed to fetch notifications' }, { status: 500 });
    }
}

export async function PUT(req: Request) {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated || !user) {
        return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }

    try {
        await ensureNotificationsTable();

        const userId = user.userId || user.id || user.pr_user_id;
        const employeeId = user.employeeId || user.pr_employee_id || null;
        const companyId = user.companyId || user.pr_company_id || 1;
        const userRole = (user.role || user.pr_role || '').toUpperCase();
        const isManagerOrAdmin = ['MANAGER', 'ADMIN', 'OWNER', 'SUPERADMIN', 'MASTER'].includes(userRole);

        const body = await req.json();
        const { action, notification_id } = body;
        const targetScope = (body.scope || '').toLowerCase();

        let scopeFilter = '';
        if (targetScope === 'personal') {
            scopeFilter = ` 
                AND pr_category IN ('LEAVE', 'PAYROLL', 'ATTENDANCE', 'PROFILE', 'PASSWORD') 
                AND pr_category NOT IN ('ANNOUNCEMENT', 'COMPANY', 'TEAM')
                AND pr_title NOT LIKE '%Pending Approval%'
                AND pr_title NOT LIKE '%Password Reset Request%'
                AND (pr_title NOT LIKE '%company%' AND pr_title NOT LIKE '%holiday%' AND pr_title NOT LIKE '%all staff%' AND pr_title NOT LIKE '%team%')
            `;
        } else if (targetScope === 'company') {
            scopeFilter = ` 
                AND (
                    pr_category IN ('ANNOUNCEMENT', 'COMPANY', 'TEAM')
                    OR pr_title LIKE '%announcement%'
                    OR pr_title LIKE '%holiday%'
                    OR pr_title LIKE '%company%'
                    OR pr_title LIKE '%all staff%'
                    OR pr_title LIKE '%Pending Approval%'
                    OR pr_title LIKE '%Password Reset Request%'
                )
                AND pr_title NOT IN ('Leave Approved', 'Leave Rejected', 'Leave Auto-Approved', 'Leave Request Submitted')
                AND pr_title NOT LIKE 'Your leave%'
                AND pr_category != 'PAYROLL'
            `;
        }

        const managerTeamClause = isManagerOrAdmin
            ? `OR ((pr_company_id = ? OR pr_company_id IS NULL) AND (pr_category IN ('TEAM', 'ANNOUNCEMENT', 'COMPANY') OR pr_title LIKE '%Pending Approval%' OR pr_title LIKE '%Password Reset Request%'))`
            : '';

        const putParams = isManagerOrAdmin
            ? [userId, employeeId || -1, companyId, companyId]
            : [userId, employeeId || -1, companyId];

        if (action === 'mark_all_read') {
            await executeQuery(`
                UPDATE pr_notifications
                SET pr_is_read = 1
                WHERE (
                    (pr_user_id = ? OR (pr_employee_id = ? AND pr_employee_id IS NOT NULL))
                    OR (pr_user_id IS NULL AND pr_employee_id IS NULL)
                    ${managerTeamClause}
                )
                  AND (pr_company_id = ? OR pr_company_id IS NULL)
                  AND pr_is_deleted = 0
                  ${scopeFilter}
            `, putParams);
        } else if (action === 'mark_read' && notification_id) {
            const singleParams = isManagerOrAdmin
                ? [notification_id, userId, employeeId || -1, companyId]
                : [notification_id, userId, employeeId || -1];
            await executeQuery(`
                UPDATE pr_notifications
                SET pr_is_read = 1
                WHERE pr_notification_id = ?
                  AND (
                    (pr_user_id = ? OR (pr_employee_id = ? AND pr_employee_id IS NOT NULL))
                    OR (pr_user_id IS NULL AND pr_employee_id IS NULL)
                    ${managerTeamClause}
                  )
                  AND pr_is_deleted = 0
            `, singleParams);
        } else {
            return NextResponse.json({ success: false, message: 'Invalid action or missing parameters' }, { status: 400 });
        }

        // Return updated unread counts breakdown
        const countBreakdownRows: any = await executeQuery(`
            SELECT 
                COUNT(*) as all_unread,
                SUM(CASE WHEN 
                    pr_category IN ('LEAVE', 'PAYROLL', 'ATTENDANCE', 'PROFILE', 'PASSWORD')
                    AND pr_category NOT IN ('ANNOUNCEMENT', 'COMPANY', 'TEAM')
                    AND pr_title NOT LIKE '%Pending Approval%'
                    AND pr_title NOT LIKE '%Password Reset Request%'
                    AND (pr_title NOT LIKE '%company%' AND pr_title NOT LIKE '%holiday%' AND pr_title NOT LIKE '%all staff%' AND pr_title NOT LIKE '%team%')
                THEN 1 ELSE 0 END) as personal_unread,
                SUM(CASE WHEN 
                    (
                        pr_category IN ('ANNOUNCEMENT', 'COMPANY', 'TEAM')
                        OR pr_title LIKE '%announcement%'
                        OR pr_title LIKE '%holiday%'
                        OR pr_title LIKE '%company%'
                        OR pr_title LIKE '%all staff%'
                        OR pr_title LIKE '%Pending Approval%'
                        OR pr_title LIKE '%Password Reset Request%'
                    )
                    AND pr_title NOT IN ('Leave Approved', 'Leave Rejected', 'Leave Auto-Approved', 'Leave Request Submitted')
                    AND pr_title NOT LIKE 'Your leave%'
                    AND pr_category != 'PAYROLL'
                THEN 1 ELSE 0 END) as company_unread
            FROM pr_notifications
            WHERE (
                (pr_user_id = ? OR (pr_employee_id = ? AND pr_employee_id IS NOT NULL))
                OR (pr_user_id IS NULL AND pr_employee_id IS NULL)
                ${managerTeamClause}
            )
              AND (pr_company_id = ? OR pr_company_id IS NULL)
              AND pr_is_read = 0
              AND pr_is_deleted = 0
        `, putParams);

        const counts = countBreakdownRows[0] || {};
        const unreadCount = targetScope === 'company' 
            ? Number(counts.company_unread || 0)
            : targetScope === 'personal'
            ? Number(counts.personal_unread || 0)
            : Number(counts.all_unread || 0);

        return NextResponse.json({
            success: true,
            message: 'Notification status updated',
            unread_count: unreadCount,
            all_unread_count: Number(counts.all_unread || 0),
            personal_unread_count: Number(counts.personal_unread || 0),
            company_unread_count: Number(counts.company_unread || 0),
        });
    } catch (error: any) {
        console.error('[Notifications API] PUT Error:', error);
        return NextResponse.json({ success: false, message: error.message || 'Failed to update notification' }, { status: 500 });
    }
}

export async function DELETE(req: Request) {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated || !user) {
        return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }

    try {
        await ensureNotificationsTable();

        const userId = user.userId || user.id || user.pr_user_id;
        const employeeId = user.employeeId || user.pr_employee_id || null;

        const url = new URL(req.url);
        const notificationId = url.searchParams.get('id');

        if (!notificationId) {
            return NextResponse.json({ success: false, message: 'Missing notification ID' }, { status: 400 });
        }

        // Soft delete notification
        await executeQuery(`
            UPDATE pr_notifications
            SET pr_is_deleted = 1
            WHERE pr_notification_id = ?
              AND (pr_user_id = ? OR (pr_employee_id = ? AND pr_employee_id IS NOT NULL))
        `, [notificationId, userId, employeeId || -1]);

        // Return updated unread count
        const unreadRows: any = await executeQuery(`
            SELECT COUNT(*) as unread_count
            FROM pr_notifications
            WHERE (pr_user_id = ? OR (pr_employee_id = ? AND pr_employee_id IS NOT NULL))
              AND pr_is_read = 0
              AND pr_is_deleted = 0
        `, [userId, employeeId || -1]);

        return NextResponse.json({
            success: true,
            message: 'Notification deleted successfully',
            unread_count: unreadRows[0]?.unread_count || 0
        });
    } catch (error: any) {
        console.error('[Notifications API] DELETE Error:', error);
        return NextResponse.json({ success: false, message: error.message || 'Failed to delete notification' }, { status: 500 });
    }
}
