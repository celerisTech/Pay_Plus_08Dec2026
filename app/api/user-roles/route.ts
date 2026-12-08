import { NextResponse } from 'next/server';
import { executeQuery } from '../utils/db';
import { ensureRbacTables } from '../utils/rbac';
import { clearPermissionCache, verifyAuth, checkPermission } from '../utils/auth';
import { logActivity } from '@/lib/activity-logger';
import { resolveActiveCompanyId } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
    try {
        const { authenticated, user } = verifyAuth(req);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
        }
        if (!(await checkPermission(user, 'USERS', 'view'))) {
            return NextResponse.json({ success: false, message: 'Permission Denied' }, { status: 403 });
        }
        await ensureRbacTables();
        const url = new URL(req.url);
        const userId = url.searchParams.get('user_id');

        if (userId) {
            const rows = await executeQuery('SELECT role_id FROM user_roles WHERE user_id = ?', [userId]);
            return NextResponse.json({ success: true, data: rows });
        }

        const rows = await executeQuery('SELECT * FROM user_roles');
        return NextResponse.json({ success: true, data: rows });
    } catch (e: any) {
        return NextResponse.json({ success: false, message: e.message }, { status: 500 });
    }
}

export async function POST(req: Request) {
    clearPermissionCache();
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
        return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }
    if (!(await checkPermission(user, 'USERS', 'edit'))) {
        return NextResponse.json({ success: false, message: 'Permission Denied' }, { status: 403 });
    }
    const changedBy = user?.username || 'SYSTEM';

    try {
        await ensureRbacTables();
        const body = await req.json();
        const { user_id, role_ids } = body;

        if (!user_id || !Array.isArray(role_ids)) {
            return NextResponse.json({ success: false, message: 'Invalid payload' }, { status: 400 });
        }

        // 1. Fetch old roles and user company info
        const [oldRolesRows, userRows]: any = await Promise.all([
            executeQuery('SELECT role_id FROM user_roles WHERE user_id = ?', [user_id]),
            executeQuery('SELECT pr_company_id, pr_employee_id, pr_username FROM pr_users WHERE pr_user_id = ?', [user_id])
        ]);

        const oldRoleIds = (oldRolesRows || []).map((r: any) => r.role_id);
        const userCompanyId = userRows && userRows[0] ? Number(userRows[0].pr_company_id) || 0 : 0;
        const userEmpId = userRows && userRows[0] && userRows[0].pr_employee_id ? Number(userRows[0].pr_employee_id) : null;

         // Delete existing roles and any stale custom overrides for user
        await executeQuery('DELETE FROM user_roles WHERE user_id = ?', [user_id]);
        try {
            const oldUserPerms: any = await executeQuery('SELECT * FROM pr_user_permissions WHERE user_id = ?', [user_id]);
            await executeQuery('DELETE FROM pr_user_permissions WHERE user_id = ?', [user_id]);
            if (Array.isArray(oldUserPerms) && oldUserPerms.length > 0) {
                await logActivity(
                    userCompanyId,
                    'User Permissions',
                    'pr_user_permissions',
                    user_id,
                    'DELETE',
                    { user_id, permissions: oldUserPerms },
                    null,
                    changedBy,
                    userEmpId,
                    'pr_user_permissions_activity_logs'
                );
            }
        } catch {}

        const resolvedCompanyId = await resolveActiveCompanyId(userCompanyId > 0 ? userCompanyId : user?.companyId);

        // 3. Insert new assigned roles
        for (const roleId of role_ids) {
            try {
                await executeQuery('INSERT IGNORE INTO user_roles (user_id, role_id, pr_company_id) VALUES (?, ?, ?)', [user_id, roleId, resolvedCompanyId]);
            } catch (e: any) {
                if (e?.code === 'ER_BAD_FIELD_ERROR' || String(e?.message || '').includes('pr_company_id')) {
                    await executeQuery('INSERT IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)', [user_id, roleId]);
                } else {
                    throw e;
                }
            }
        }

        // 4. Update primary role in pr_users if roles given
        if (role_ids.length > 0) {
            const primaryRoleRes = await executeQuery('SELECT name FROM roles WHERE id = ?', [role_ids[0]]);
            if (primaryRoleRes && primaryRoleRes[0]) {
                await executeQuery('UPDATE pr_users SET pr_role = ? WHERE pr_user_id = ?', [primaryRoleRes[0].name, user_id]);
            }
        }

        // 5. Log activity in user_roles_activity_logs
        const roleActionType = oldRoleIds.length === 0 && role_ids.length > 0
            ? 'INSERT'
            : (oldRoleIds.length > 0 && role_ids.length === 0 ? 'DELETE' : 'UPDATE');
        await logActivity(
            userCompanyId,
            'User Roles',
            'user_roles',
            user_id,
            roleActionType,
            oldRoleIds.length > 0 ? { user_id, role_ids: oldRoleIds } : null,
            role_ids.length > 0 ? { user_id, role_ids } : null,
            changedBy,
            userEmpId,
            'user_roles_activity_logs'
        );

        return NextResponse.json({ success: true, message: 'User roles updated successfully' });
    } catch (e: any) {
        return NextResponse.json({ success: false, message: e.message }, { status: 500 });
    }
}
