import { NextResponse } from 'next/server';
import { executeQuery } from '../utils/db';
import { ensureRbacTables } from '../utils/rbac';
import { clearPermissionCache, verifyAuth, checkPermission } from '../utils/auth';
import { enterDatabaseContext, resolveActiveCompanyId } from '@/lib/db';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

function setupTenantContext(req: Request) {
    const headerDb = req.headers.get('x-database-name');
    if (headerDb) {
        try { enterDatabaseContext(headerDb); } catch {}
    }
}

export async function GET(req: Request) {
    try {
        setupTenantContext(req);
        const { authenticated, user } = verifyAuth(req);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
        }
        const canView = (await checkPermission(user, 'ROLE_PERMISSION', 'view')) || (await checkPermission(user, 'USERS', 'view'));
        if (!canView) {
            return NextResponse.json({ success: false, message: 'Permission Denied' }, { status: 403 });
        }
        await ensureRbacTables();
        const rows = await executeQuery(`
            SELECT 
                rp.role_id,
                rp.pr_role_name,
                COALESCE(rp.pr_permission_id, rp.pr_module_id) as pr_permission_id,
                pm.pr_module_code as module_code,
                pm.pr_module_name as module_name,
                rp.pr_can_view,
                rp.pr_can_create,
                rp.pr_can_edit,
                rp.pr_can_delete
            FROM pr_role_permission rp
            LEFT JOIN pr_module_master pm ON (pm.pr_module_id = rp.pr_permission_id OR pm.pr_module_id = rp.pr_module_id)
        `);
        const res = NextResponse.json({ success: true, data: rows });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        return res;
    } catch (e: any) {
        return NextResponse.json({ success: false, message: e.message }, { status: 500 });
    }
}

export async function POST(req: Request) {
    clearPermissionCache();
    setupTenantContext(req);
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
        return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }
    if (!(await checkPermission(user, 'ROLE_PERMISSION', 'edit'))) {
        return NextResponse.json({ success: false, message: 'Permission Denied' }, { status: 403 });
    }
    const changedBy = user?.username || 'SYSTEM';
    const companyId = (authenticated && user?.companyId) ? Number(user.companyId) : 0;

    try {
        await ensureRbacTables();
        const body = await req.json();
        const { role_id, permissions } = body;
        const resolvedCompanyId = await resolveActiveCompanyId(body?.pr_company_id || body?.companyId || companyId);

        if (!role_id || !Array.isArray(permissions)) {
            return NextResponse.json({ success: false, message: 'Invalid payload' }, { status: 400 });
        }

        // Get role name
        const roleRes = await executeQuery('SELECT name FROM roles WHERE id = ?', [role_id]);
        if (!roleRes || roleRes.length === 0) {
            return NextResponse.json({ success: false, message: 'Role not found' }, { status: 404 });
        }

        const roleName = roleRes[0].name.toUpperCase();

        // Fetch previous permissions before update
        const existingPerms: any = await executeQuery(
            'SELECT pr_permission_id, pr_can_view, pr_can_create, pr_can_edit, pr_can_delete FROM pr_role_permission WHERE role_id = ? OR pr_role_name = ?',
            [role_id, roleName]
        );

        for (const item of permissions) {
            const permId = Number(item.permission_id);
            const canView = item.can_view ? 1 : 0;
            const canCreate = item.can_create ? 1 : 0;
            const canEdit = item.can_edit ? 1 : 0;
            const canDelete = item.can_delete ? 1 : 0;

            if (!permId) continue;

            try {
                await executeQuery(`
                    INSERT INTO pr_role_permission (
                        role_id, pr_role_name, pr_permission_id, pr_module_id,
                        pr_can_view, pr_can_create, pr_can_edit, pr_can_delete, pr_company_id
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON DUPLICATE KEY UPDATE
                        role_id = VALUES(role_id),
                        pr_role_name = VALUES(pr_role_name),
                        pr_permission_id = VALUES(pr_permission_id),
                        pr_module_id = VALUES(pr_module_id),
                        pr_can_view = VALUES(pr_can_view),
                        pr_can_create = VALUES(pr_can_create),
                        pr_can_edit = VALUES(pr_can_edit),
                        pr_can_delete = VALUES(pr_can_delete),
                        pr_company_id = VALUES(pr_company_id)
                `, [role_id, roleName, permId, permId, canView, canCreate, canEdit, canDelete, resolvedCompanyId]);
            } catch (e: any) {
                if (e?.code === 'ER_BAD_FIELD_ERROR' || String(e?.message || '').includes('pr_company_id')) {
                    await executeQuery(`
                        INSERT INTO pr_role_permission (
                            role_id, pr_role_name, pr_permission_id, pr_module_id,
                            pr_can_view, pr_can_create, pr_can_edit, pr_can_delete
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                        ON DUPLICATE KEY UPDATE
                            role_id = VALUES(role_id),
                            pr_role_name = VALUES(pr_role_name),
                            pr_permission_id = VALUES(pr_permission_id),
                            pr_module_id = VALUES(pr_module_id),
                            pr_can_view = VALUES(pr_can_view),
                            pr_can_create = VALUES(pr_can_create),
                            pr_can_edit = VALUES(pr_can_edit),
                            pr_can_delete = VALUES(pr_can_delete)
                    `, [role_id, roleName, permId, permId, canView, canCreate, canEdit, canDelete]);
                } else {
                    throw e;
                }
            }
        }
        
        // Sync: remove stale custom overrides for all users belonging to this role
        // so that Role Management updates propagate immediately to User Management and all users with this role
        try {
            const oldOverrides: any = await executeQuery(`
                SELECT * FROM pr_user_permissions
                WHERE user_id IN (
                    SELECT ur.user_id FROM user_roles ur WHERE ur.role_id = ?
                    UNION
                    SELECT u.pr_user_id FROM pr_users u WHERE UPPER(u.pr_role) = UPPER(?)
                )
            `, [role_id, roleName]);
            await executeQuery(`
                DELETE FROM pr_user_permissions
                WHERE user_id IN (
                    SELECT ur.user_id FROM user_roles ur WHERE ur.role_id = ?
                    UNION
                    SELECT u.pr_user_id FROM pr_users u WHERE UPPER(u.pr_role) = UPPER(?)
                )
            `, [role_id, roleName]);
            if (Array.isArray(oldOverrides) && oldOverrides.length > 0) {
                const byUser = new Map<number, any[]>();
                for (const row of oldOverrides) {
                    const uid = Number(row.user_id);
                    if (!byUser.has(uid)) byUser.set(uid, []);
                    byUser.get(uid)!.push(row);
                }
                for (const [uid, perms] of byUser.entries()) {
                    await logActivity(
                        companyId,
                        'User Permissions',
                        'pr_user_permissions',
                        uid,
                        'DELETE',
                        { user_id: uid, role_id, role_name: roleName, permissions: perms },
                        null,
                        changedBy,
                        null,
                        'pr_user_permissions_activity_logs'
                    );
                }
            }
        } catch (syncErr) {
            console.warn('[Role Permissions] Sync users warning:', syncErr);
        }

        clearPermissionCache();

        // Log activity in pr_role_permission_activity_logs
        const rolePermAction = Array.isArray(existingPerms) && existingPerms.length === 0 ? 'INSERT' : 'UPDATE';
        await logActivity(
            companyId,
            'Role Permissions',
            'pr_role_permission',
            role_id,
            rolePermAction,
            existingPerms && existingPerms.length > 0 ? { role_id, role_name: roleName, permissions: existingPerms } : null,
            { role_id, role_name: roleName, permissions },
            changedBy,
            null,
            'pr_role_permission_activity_logs'
        );

        const res = NextResponse.json({ success: true, message: 'Permissions saved successfully' });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        return res;
    } catch (e: any) {
        console.error('[Role Permissions API Error]:', e);
        return NextResponse.json({ success: false, message: e.message }, { status: 500 });
    }
}
