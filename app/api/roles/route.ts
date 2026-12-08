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
        const rows = await executeQuery(
      "SELECT id, name FROM roles ORDER BY CASE WHEN UPPER(TRIM(name)) = 'OWNER' THEN 0 ELSE 1 END ASC, id ASC"
    );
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
    if (!(await checkPermission(user, 'ROLE_PERMISSION', 'create'))) {
        return NextResponse.json({ success: false, message: 'Permission Denied' }, { status: 403 });
    }
    const changedBy = user?.username || 'SYSTEM';

    try {
        await ensureRbacTables();
        const body = await req.json();
        const { name, pr_company_id, companyId: bodyCompanyId } = body || {};
        if (!name) return NextResponse.json({ success: false, message: 'Role name required' }, { status: 400 });

        const resolvedCompanyId = await resolveActiveCompanyId(pr_company_id || bodyCompanyId || user?.companyId);
        const upperName = name.trim().toUpperCase();
        try {
            await executeQuery('INSERT IGNORE INTO roles (name, pr_company_id) VALUES (?, ?)', [upperName, resolvedCompanyId]);
        } catch (e: any) {
            if (e?.code === 'ER_BAD_FIELD_ERROR' || String(e?.message || '').includes('pr_company_id')) {
                await executeQuery('INSERT IGNORE INTO roles (name) VALUES (?)', [upperName]);
            } else {
                throw e;
            }
        }

        const rows: any = await executeQuery('SELECT * FROM roles WHERE name = ?', [upperName]);
        const createdRole = rows && rows[0] ? rows[0] : { name: upperName };

        await logActivity(
            resolvedCompanyId,
            'Roles',
            'roles',
            createdRole.id || upperName,
            'INSERT',
            null,
            createdRole,
            changedBy,
            null,
            'roles_activity_logs'
        );

        return NextResponse.json({ success: true, message: 'Role created successfully', data: createdRole });
    } catch (e: any) {
        return NextResponse.json({ success: false, message: e.message }, { status: 500 });
    }
}

export async function PUT(req: Request) {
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

    try {
        await ensureRbacTables();
        const { id, name } = await req.json();
        if (!id || !name) return NextResponse.json({ success: false, message: 'Role ID and name required' }, { status: 400 });

        const newRoleName = name.trim().toUpperCase();

        // 1. Fetch current role info
        const rolesRows: any = await executeQuery('SELECT * FROM roles WHERE id = ?', [id]);
        if (!rolesRows || rolesRows.length === 0) {
            return NextResponse.json({ success: false, message: 'Role not found' }, { status: 404 });
        }
        const oldRoleName = rolesRows[0].name;
        const resolvedCompanyId = await resolveActiveCompanyId(rolesRows[0].pr_company_id || user?.companyId);

        // 2. Update roles table
        await executeQuery('UPDATE roles SET name = ? WHERE id = ?', [newRoleName, id]);

        // 3. Update pr_role_permission
        await executeQuery('UPDATE pr_role_permission SET pr_role_name = ? WHERE pr_role_name = ?', [newRoleName, oldRoleName]);

        // 4. Update pr_users
        await executeQuery('UPDATE pr_users SET pr_role = ? WHERE pr_role = ?', [newRoleName, oldRoleName]);

        await logActivity(
            resolvedCompanyId,
            'Roles',
            'roles',
            id,
            'UPDATE',
            { id, name: oldRoleName },
            { id, name: newRoleName },
            changedBy,
            null,
            'roles_activity_logs'
        );

        return NextResponse.json({ success: true, message: 'Role updated successfully' });
    } catch (e: any) {
        return NextResponse.json({ success: false, message: e.message }, { status: 500 });
    }
}

export async function DELETE(req: Request) {
    clearPermissionCache();
    setupTenantContext(req);
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
        return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }
    if (!(await checkPermission(user, 'ROLE_PERMISSION', 'delete'))) {
        return NextResponse.json({ success: false, message: 'Permission Denied' }, { status: 403 });
    }
    const changedBy = user?.username || 'SYSTEM';

    try {
        await ensureRbacTables();
        const url = new URL(req.url);
        const id = url.searchParams.get('id');
        if (!id) return NextResponse.json({ success: false, message: 'Role ID required' }, { status: 400 });

        // 1. Fetch role info
        const rolesRows: any = await executeQuery('SELECT * FROM roles WHERE id = ?', [id]);
        if (!rolesRows || rolesRows.length === 0) {
            return NextResponse.json({ success: false, message: 'Role not found' }, { status: 404 });
        }
        const roleName = rolesRows[0].name;
        const resolvedCompanyId = await resolveActiveCompanyId(rolesRows[0].pr_company_id || user?.companyId);
        if (roleName?.toUpperCase() === 'OWNER') {
            return NextResponse.json({ success: false, message: 'The OWNER role cannot be deleted' }, { status: 400 });
        }

        // 2. Fetch affected users who have this role
        const affectedUsersRows: any = await executeQuery('SELECT DISTINCT user_id FROM user_roles WHERE role_id = ?', [id]);
        const affectedUserIds = affectedUsersRows.map((u: any) => u.user_id);

        // 3. Delete from user_roles
        await executeQuery('DELETE FROM user_roles WHERE role_id = ?', [id]);

        // 4. Delete from pr_role_permission
        await executeQuery('DELETE FROM pr_role_permission WHERE pr_role_name = ?', [roleName]);

        // 5. Delete from roles table
        await executeQuery('DELETE FROM roles WHERE id = ?', [id]);

        // 6. Sync pr_users for affected users
        for (const uid of affectedUserIds) {
            const remainingRoles: any = await executeQuery(
                'SELECT r.name FROM user_roles ur JOIN roles r ON ur.role_id = r.id WHERE ur.user_id = ?',
                [uid]
            );
            const newPrimaryRole = remainingRoles && remainingRoles.length > 0 ? remainingRoles[0].name : '';
            const isActive = remainingRoles && remainingRoles.length > 0 ? 1 : 0;
            await executeQuery('UPDATE pr_users SET pr_role = ?, pr_is_active = ? WHERE pr_user_id = ?', [newPrimaryRole, isActive, uid]);
        }

        await logActivity(
            resolvedCompanyId,
            'Roles',
            'roles',
            id,
            'DELETE',
            { id, name: roleName },
            null,
            changedBy,
            null,
            'roles_activity_logs'
        );

        return NextResponse.json({ success: true, message: 'Role deleted successfully' });
    } catch (e: any) {
        return NextResponse.json({ success: false, message: e.message }, { status: 500 });
    }
}

