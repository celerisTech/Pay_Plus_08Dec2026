import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket, resolveActiveCompanyId } from '@/lib/db';
import { logActivity } from '@/lib/activity-logger';
import { verifyAuth, checkPermission, clearPermissionCache } from '../../utils/auth';
import { hashPassword } from '../../utils/bcrypt';
import { syncUserPasswordToCeleris } from '@/lib/celeris-licensing';
import { collectMissingFields, isBlank, toNullableInt, toNullableString } from '@/lib/payload-parsers';
import { sqlEmployeeFullName, sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';
import { enforceCompanyDeviceAccess } from '@/lib/device-access';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    const { authenticated, user } = verifyAuth(request as any);
    if (!authenticated) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });

    const hasPermissionFlag = await checkPermission(user, 'USER', 'view');
    if (!hasPermissionFlag) return NextResponse.json({ message: 'Permission Denied' }, { status: 403 });

    try {
        const url = new URL(request.url);
        const employeeId = url.pathname.split("/").pop();

        if (!employeeId) {
            return NextResponse.json({ success: false, message: 'User ID missing' }, { status: 400 });
        }

        let hasDeviceAccess = false;
        let hasAccountStatus = false;
        let hasPlainPassword = false;
        let hasPendingPassword = false;
        let hasPasswordStatus = false;
        try {
            const [userCols]: any = await pool.query("SHOW COLUMNS FROM pr_users");
            if (Array.isArray(userCols)) {
                const cols = new Set(userCols.map((c: any) => c.Field));
                hasDeviceAccess = cols.has('pr_device_access');
                hasAccountStatus = cols.has('pr_account_status');
                hasPlainPassword = cols.has('pr_plain_password');
                hasPendingPassword = cols.has('pr_pending_plain_password');
                hasPasswordStatus = cols.has('pr_password_update_status');
            }
        } catch {}

        const devExpr = hasDeviceAccess ? "COALESCE(u.pr_device_access, 'MOBILE,DESKTOP') as device_access" : "'MOBILE,DESKTOP' as device_access";
        const accExpr = hasAccountStatus ? "u.pr_account_status as account_status" : "NULL as account_status";
        const plainPwExpr = hasPlainPassword ? "u.pr_plain_password as plain_password" : "NULL as plain_password";
        const pendingPwExpr = hasPendingPassword ? "u.pr_pending_plain_password as pending_password" : "NULL as pending_password";
        const statusPwExpr = hasPasswordStatus ? "u.pr_password_update_status as password_update_status" : "'NONE' as password_update_status";

        const [rows] = await pool.query<RowDataPacket[]>(`
            SELECT 
                u.pr_user_id,
                COALESCE(e.pr_employee_id, e.id, u.pr_employee_id) as pr_employee_id,
                COALESCE(${sqlEmployeeFullName('e')}, u.pr_username) as full_name,
                COALESCE(u.pr_email, e.pr_email) as pr_email,
                COALESCE(u.pr_phone, e.pr_phone) as pr_phone,
                u.pr_role,
                COALESCE(u.pr_department_id, e.pr_department_id) as pr_department_id,
                u.pr_username,
                COALESCE(u.pr_is_active, 0) as is_active,
                ${devExpr},
                ${accExpr},
                ${plainPwExpr},
                ${pendingPwExpr},
                ${statusPwExpr}
            FROM pr_users u
            LEFT JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('u', 'e', { preference: 'business_first' })}
            WHERE u.pr_user_id = ? OR u.pr_employee_id = ?
            ORDER BY (CASE WHEN u.pr_user_id = ? THEN 0 ELSE 1 END) ASC
            LIMIT 1
        `, [employeeId, employeeId, employeeId]);

        if (rows.length === 0) {
            return NextResponse.json({ success: false, message: 'User not found' }, { status: 404 });
        }

        const userRow = rows[0];
        let userPerms: any[] = [];
        try {
            const [pRows] = await pool.query<RowDataPacket[]>(`
                SELECT module_code as module, permission_id, can_view, can_create, can_edit, can_delete
                FROM pr_user_permissions
                WHERE user_id = ?
            `, [userRow.pr_user_id]);
            userPerms = pRows || [];
        } catch (_) {}

        return NextResponse.json({ 
            success: true, 
            data: {
                ...userRow,
                permissions: userPerms
            }
        });
    } catch (error: any) {
        console.error('Fetch user error:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    }
}

export async function PUT(request: Request) {
    clearPermissionCache();
    const { authenticated, user } = verifyAuth(request as any);
    if (!authenticated) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });

    const connection = await pool.getConnection();
    try {
        const url = new URL(request.url);
        const employeeId = url.pathname.split("/").pop();

        if (!employeeId) {
            return NextResponse.json({ success: false, message: 'User ID missing' }, { status: 400 });
        }

        const [targetUser] = await connection.query<RowDataPacket[]>(
            'SELECT * FROM pr_users WHERE pr_user_id = ? OR pr_employee_id = ? ORDER BY (CASE WHEN pr_user_id = ? THEN 0 ELSE 1 END) ASC LIMIT 1',
            [employeeId, employeeId, employeeId]
        );

        if (targetUser.length === 0) {
            return NextResponse.json({ success: false, message: 'User not found' }, { status: 404 });
        }

        const targetUserId = targetUser[0].pr_user_id;

        const hasPermissionFlag = await checkPermission(user, 'USER', 'edit');
        const isOwner = user.userId === targetUserId;

        if (!hasPermissionFlag && !isOwner) {
            return NextResponse.json({ message: 'Permission Denied' }, { status: 403 });
        }

        const body = await request.json();
        const { name, email, phone, role, deptId, password, device_access, deviceAccess, is_active, account_status } = body;
        const rawDeviceAccess = device_access !== undefined ? device_access : deviceAccess;
        const hasStatusUpdate = is_active !== undefined || account_status !== undefined;
        const isInactiveRequested =
            is_active === 0 ||
            is_active === false ||
            String(account_status || '').trim().toUpperCase() === 'DEACTIVATED' ||
            String(account_status || '').trim().toUpperCase() === 'INACTIVE';
        const targetIsActive = isInactiveRequested ? 0 : 1;
        const targetAccountStatus = isInactiveRequested ? 'DEACTIVATED' : 'ACTIVE';

        let finalRole = role;
        let finalDeptId = deptId;

        if (!hasPermissionFlag) {
            // Standard users cannot change their role or department
            finalRole = targetUser[0].pr_role;
            finalDeptId = targetUser[0].pr_department_id;
        }

        const cleanEmail = toNullableString(email);

        const missing = collectMissingFields([
            ['Name', name],
            ...(hasPermissionFlag ? [['Phone', phone], ['Role', finalRole]] as Array<[string, unknown]> : []),
        ]);
        if (missing.length > 0) {
            return NextResponse.json({
                success: false,
                message: `Please provide the following required fields: ${missing.join(', ')}.`
            }, { status: 400 });
        }

        const upperFinalRole = String(finalRole || '').trim().toUpperCase();
        if (hasPermissionFlag && (upperFinalRole === 'DEPT_HEAD' || upperFinalRole === 'DEPARTMENT HEAD' || upperFinalRole === 'DEPARTMENT_HEAD') && isBlank(finalDeptId)) {
            return NextResponse.json({
                success: false,
                message: 'Department assignment is required for Department Head role.'
            }, { status: 400 });
        }

        await connection.beginTransaction();

        // 1. Resolve and Update the concerned existing employee in pr_employee_master
        const nameTrimmed = (name || '').trim();
        const nameParts = nameTrimmed.split(/\s+/);
        const firstName = nameParts[0] || '';
        const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : null;

        // Resolve target employee ID:
        // Priority: body.employeeId > targetUser[0].pr_employee_id
        let targetEmpId = toNullableInt(body.employeeId) || toNullableInt(targetUser[0].pr_employee_id);

        if (!targetEmpId) {
            const cleanPhone = (phone || targetUser[0].pr_phone || '').replace(/\D/g, '');
            const phone10 = cleanPhone.length >= 10 ? cleanPhone.slice(-10) : cleanPhone;
            const lookupEmail = (email || targetUser[0].pr_email || '').trim().toLowerCase();
            const [empMatches] = await connection.query<RowDataPacket[]>(`
                SELECT id, pr_employee_id FROM pr_employee_master
                WHERE (RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ? AND ? != '')
                   OR (pr_email IS NOT NULL AND pr_email != '' AND LOWER(pr_email) = ?)
                ORDER BY id ASC
                LIMIT 1
            `, [phone10, phone10, lookupEmail]);
            if (empMatches.length > 0) {
                targetEmpId = empMatches[0].pr_employee_id || empMatches[0].id;
                await connection.query('UPDATE pr_users SET pr_employee_id = ? WHERE pr_user_id = ?', [targetEmpId, targetUserId]);
            }
        }

        let oldEmpLogRow: any = null;
        let newEmpLogRow: any = null;
        if (targetEmpId) {
            const [oldEmpRows] = await connection.query<RowDataPacket[]>(
                'SELECT * FROM pr_employee_master WHERE id = ? OR pr_employee_id = ? LIMIT 1',
                [targetEmpId, targetEmpId]
            );
            oldEmpLogRow = oldEmpRows[0] || null;
            await connection.query(`
                UPDATE pr_employee_master 
                SET pr_first_name = ?, 
                    pr_last_name = ?, 
                    pr_email = COALESCE(?, pr_email), 
                    pr_phone = ?, 
                    pr_department_id = COALESCE(?, pr_department_id),
                    pr_updated_at = NOW()
                WHERE id = ? OR pr_employee_id = ?
            `, [firstName, lastName, cleanEmail, toNullableString(phone), toNullableInt(finalDeptId), targetEmpId, targetEmpId]);
            const [newEmpRows] = await connection.query<RowDataPacket[]>(
                'SELECT * FROM pr_employee_master WHERE id = ? OR pr_employee_id = ? LIMIT 1',
                [targetEmpId, targetEmpId]
            );
            newEmpLogRow = newEmpRows[0] || null;
        }

        // 2. Format role and update pr_users
        let formattedRole = finalRole ? String(finalRole).trim() : targetUser[0].pr_role;
        if (finalRole) {
            const up = String(finalRole).trim().toUpperCase();
            if (up === 'EMPLOYEE') formattedRole = 'Employee';
            else if (up === 'MANAGER') formattedRole = 'Manager';
            else if (up === 'DEPT_HEAD' || up === 'DEPARTMENT HEAD' || up === 'DEPARTMENT_HEAD') formattedRole = 'Department Head';
            else if (up === 'ADMIN') formattedRole = 'Admin';
            else if (up === 'OWNER') formattedRole = 'Owner';
        }

        let passwordUpdateQuery = '';
        let queryParams: any[] = [
            cleanEmail, 
            toNullableString(phone), 
            formattedRole, 
            toNullableInt(finalDeptId),
            targetEmpId || null
        ];
        
        let hashedPasswordToSync = '';
        if (password && String(password).trim().length > 0) {
            const hashedPassword = hashPassword(String(password).trim());
            hashedPasswordToSync = hashedPassword;
            passwordUpdateQuery = hasStatusUpdate
                ? `, pr_password_hash = ?, pr_is_setup_needed = 0`
                : `, pr_password_hash = ?, pr_is_setup_needed = 0, pr_is_active = 1`;
            queryParams.push(hashedPassword);
        }

        let statusUpdateQuery = '';
        if (hasStatusUpdate) {
            statusUpdateQuery = `, pr_is_active = ?, pr_account_status = ?`;
            queryParams.push(targetIsActive, targetAccountStatus);
        }
        
        // Check if the new email is already used by another user account
        if (cleanEmail) {
            const [dupEmail] = await connection.query<RowDataPacket[]>(
                'SELECT pr_user_id, pr_username FROM pr_users WHERE LOWER(pr_email) = LOWER(?) AND pr_user_id != ? LIMIT 1',
                [cleanEmail, targetUserId]
            );
            if (dupEmail.length > 0) {
                await connection.rollback();
                return NextResponse.json({
                    success: false,
                    message: `Email '${cleanEmail}' is already registered with user account '${dupEmail[0].pr_username}'.`
                }, { status: 400 });
            }
        }

        queryParams.push(targetUserId);

        let effectiveDevStr: string | undefined;
        if (rawDeviceAccess !== undefined) {
            let companyDeviceAccess = 'MOBILE,DESKTOP';
            const compIdForDev = await resolveActiveCompanyId(targetUser[0]?.pr_company_id || user?.companyId, connection);
            if (compIdForDev) {
                try {
                    const [compDevRows] = await connection.query<RowDataPacket[]>(
                        'SELECT pr_device_access FROM pr_company_master WHERE pr_company_id = ? LIMIT 1',
                        [compIdForDev]
                    );
                    if (compDevRows.length > 0 && compDevRows[0].pr_device_access) {
                        companyDeviceAccess = String(compDevRows[0].pr_device_access);
                    }
                } catch {}
            }
            const devAccessCheck = enforceCompanyDeviceAccess(
                rawDeviceAccess,
                companyDeviceAccess,
                hasStatusUpdate ? targetIsActive === 1 : Boolean(targetUser[0]?.pr_is_active)
            );
            if (!devAccessCheck.ok) {
                await connection.rollback();
                return NextResponse.json({ success: false, message: devAccessCheck.message }, { status: 400 });
            }
            effectiveDevStr = devAccessCheck.value;
        }

        await connection.query(`
            UPDATE pr_users 
            SET pr_email = COALESCE(?, pr_email), 
                pr_phone = ?, 
                pr_role = ?, 
                pr_department_id = ?, 
                pr_employee_id = COALESCE(?, pr_employee_id),
                pr_updated_at = NOW()
                ${passwordUpdateQuery}
                ${statusUpdateQuery}
            WHERE pr_user_id = ?
        `, queryParams);

        if (effectiveDevStr !== undefined) {
            try {
                await connection.query(`UPDATE pr_users SET pr_device_access = ? WHERE pr_user_id = ?`, [effectiveDevStr, targetUserId]);
            } catch {}
        }

        if (password && String(password).trim().length > 0) {
            try {
                await connection.query(`UPDATE pr_users SET pr_plain_password = ? WHERE pr_user_id = ?`, [String(password).trim(), targetUserId]);
            } catch {}
        }

        // Sync to user_roles table for role-based permissions
        let oldUserRoleIds: number[] = [];
        let newUserRoleId: number | null = null;
        if (finalRole) {
            try {
                const [oldRoleRows] = await connection.query<RowDataPacket[]>(
                    'SELECT role_id FROM user_roles WHERE user_id = ?',
                    [targetUserId]
                );
                oldUserRoleIds = (oldRoleRows || []).map((r: any) => Number(r.role_id));
                const [rRows] = await connection.query<RowDataPacket[]>(
                    'SELECT id FROM roles WHERE UPPER(name) = UPPER(?) OR UPPER(name) = UPPER(?) LIMIT 1',
                    [finalRole, formattedRole]
                );
                if (rRows.length > 0) {
                    const roleId = rRows[0].id;
                    newUserRoleId = Number(roleId);
                    const targetUserCompanyId = await resolveActiveCompanyId(targetUser[0]?.pr_company_id || user?.companyId, connection);
                    await connection.query('DELETE FROM user_roles WHERE user_id = ?', [targetUserId]);
                    try {
                        await connection.query('INSERT IGNORE INTO user_roles (user_id, role_id, pr_company_id) VALUES (?, ?, ?)', [targetUserId, roleId, targetUserCompanyId]);
                    } catch (e: any) {
                        if (e?.code === 'ER_BAD_FIELD_ERROR' || String(e?.message || '').includes('pr_company_id')) {
                            await connection.query('INSERT IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)', [targetUserId, roleId]);
                        } else {
                            throw e;
                        }
                    }
                }
            } catch (errRole) {
                console.warn('Sync user_roles error (non-fatal):', errRole);
            }
        }

        // Sync customized user permissions if provided (only when caller has USER edit permission)
        let oldUserPermsLog: any[] | null = null;
        let newUserPermsLog: any[] | null = null;
        let hasUserPermsChange = false;
        if (hasPermissionFlag && Array.isArray(body.permissions)) {
            try {
                await connection.query(`
                    CREATE TABLE IF NOT EXISTS pr_user_permissions (
                        id INT AUTO_INCREMENT PRIMARY KEY,
                        user_id INT NOT NULL,
                        pr_company_id INT DEFAULT NULL,
                        module_code VARCHAR(100) NOT NULL,
                        permission_id INT NULL,
                        can_view TINYINT(1) DEFAULT 0,
                        can_create TINYINT(1) DEFAULT 0,
                        can_edit TINYINT(1) DEFAULT 0,
                        can_delete TINYINT(1) DEFAULT 0,
                        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                        UNIQUE KEY uk_user_module (user_id, module_code),
                        KEY idx_user_id (user_id)
                    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
                `);

                const [prevPermRows] = await connection.query<RowDataPacket[]>(
                    'SELECT * FROM pr_user_permissions WHERE user_id = ?',
                    [targetUserId]
                );
                oldUserPermsLog = prevPermRows || [];

                await connection.query('DELETE FROM pr_user_permissions WHERE user_id = ?', [targetUserId]);

                for (const p of body.permissions) {
                    const modCode = (p.module || p.module_code || '').trim().toUpperCase();
                    if (!modCode) continue;
                    const canView = p.can_view ? 1 : 0;
                    const canCreate = p.can_create ? 1 : 0;
                    const canEdit = p.can_edit ? 1 : 0;
                    const canDelete = p.can_delete ? 1 : 0;
                    const permId = p.permission_id ? Number(p.permission_id) : null;

                    await connection.query(`
                        INSERT INTO pr_user_permissions 
                        (user_id, pr_company_id, module_code, permission_id, can_view, can_create, can_edit, can_delete)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                        ON DUPLICATE KEY UPDATE
                            can_view = VALUES(can_view),
                            can_create = VALUES(can_create),
                            can_edit = VALUES(can_edit),
                            can_delete = VALUES(can_delete),
                            permission_id = VALUES(permission_id)
                    `, [targetUserId, targetUser[0].pr_company_id, modCode, permId, canView, canCreate, canEdit, canDelete]);
                }

                const [nextPermRows] = await connection.query<RowDataPacket[]>(
                    'SELECT * FROM pr_user_permissions WHERE user_id = ?',
                    [targetUserId]
                );
                newUserPermsLog = nextPermRows || [];
                hasUserPermsChange = oldUserPermsLog.length > 0 || newUserPermsLog.length > 0;
            } catch (errPerm) {
                console.warn('Sync pr_user_permissions error (non-fatal):', errPerm);
            }
        }

        if (password && hashedPasswordToSync) {
            await syncUserPasswordToCeleris(targetUser[0].pr_username, hashedPasswordToSync, phone || targetUser[0].pr_phone, targetUser[0].pr_company_id);
        }

        await logActivity(
            targetUser[0].pr_company_id,
            'User Management',
            'pr_users',
            targetUserId,
            'UPDATE',
            targetUser[0],
            { pr_email: email, pr_phone: phone, pr_role: formattedRole, pr_department_id: finalDeptId ? parseInt(finalDeptId) : null, ...(password ? { pr_password_hash: '***' } : {}) },
            user.userId,
            targetUser[0].pr_employee_id,
            'pr_users_activity_logs'
        );

        await connection.commit();

        if (oldEmpLogRow && newEmpLogRow) {
            await logActivity(
                targetUser[0].pr_company_id || newEmpLogRow.pr_company_id,
                'User Management',
                'pr_employee_master',
                newEmpLogRow.id,
                'UPDATE',
                oldEmpLogRow,
                newEmpLogRow,
                user.userId,
                newEmpLogRow.pr_employee_id || targetEmpId,
                'pr_employee_master_activity_logs'
            );
        }
        if (newUserRoleId !== null) {
            const roleActionType = oldUserRoleIds.length === 0 ? 'INSERT' : 'UPDATE';
            await logActivity(
                targetUser[0].pr_company_id,
                'User Roles',
                'user_roles',
                targetUserId,
                roleActionType,
                oldUserRoleIds.length > 0 ? { user_id: targetUserId, role_ids: oldUserRoleIds } : null,
                { user_id: targetUserId, role_ids: [newUserRoleId] },
                user.userId,
                targetUser[0].pr_employee_id || targetEmpId || null,
                'user_roles_activity_logs'
            );
        }
        if (hasUserPermsChange) {
            const hasOld = Boolean(oldUserPermsLog && oldUserPermsLog.length > 0);
            const hasNew = Boolean(newUserPermsLog && newUserPermsLog.length > 0);
            const actionType = !hasOld && hasNew ? 'INSERT' : !hasNew ? 'DELETE' : 'UPDATE';
            await logActivity(
                targetUser[0].pr_company_id,
                'User Permissions',
                'pr_user_permissions',
                targetUserId,
                actionType,
                hasOld ? { user_id: targetUserId, permissions: oldUserPermsLog } : null,
                hasNew ? { user_id: targetUserId, permissions: newUserPermsLog } : null,
                user.userId,
                targetUser[0].pr_employee_id || targetEmpId || null,
                'pr_user_permissions_activity_logs'
            );
        }
        return NextResponse.json({ success: true, message: 'User updated successfully' });
    } catch (error: any) {
        await connection.rollback();
        console.error('Update user error:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    } finally {
        connection.release();
    }
}

export async function DELETE(request: Request) {
    clearPermissionCache();
    const { authenticated, user } = verifyAuth(request as any);
    if (!authenticated) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });

    const hasPermissionFlag = await checkPermission(user, 'USER', 'delete');
    if (!hasPermissionFlag) return NextResponse.json({ message: 'Permission Denied' }, { status: 403 });

    const connection = await pool.getConnection();
    try {
        const url = new URL(request.url);
        const employeeId = url.pathname.split("/").pop();

        if (!employeeId) {
            return NextResponse.json({ success: false, message: 'User ID missing' }, { status: 400 });
        }

        await connection.beginTransaction();

        // Check if user is trying to delete themselves
        const [currentUser] = await connection.query<RowDataPacket[]>(
            'SELECT pr_employee_id FROM pr_users WHERE pr_user_id = ? LIMIT 1',
            [user.userId]
        );
        
        const [targetUser] = await connection.query<RowDataPacket[]>(
            'SELECT * FROM pr_users WHERE pr_user_id = ? OR pr_employee_id = ? ORDER BY (CASE WHEN pr_user_id = ? THEN 0 ELSE 1 END) ASC LIMIT 1',
            [employeeId, employeeId, employeeId]
        );

        if (targetUser.length === 0) {
            await connection.rollback();
            return NextResponse.json({ success: false, message: 'User not found' }, { status: 404 });
        }

        if (currentUser.length > 0) {
            const isSameEmpId =
                currentUser[0].pr_employee_id != null &&
                targetUser[0].pr_employee_id != null &&
                currentUser[0].pr_employee_id === targetUser[0].pr_employee_id;
            if (isSameEmpId || user.userId === targetUser[0].pr_user_id) {
                await connection.rollback();
                return NextResponse.json({ success: false, message: 'You cannot delete your own account' }, { status: 400 });
            }
        }

        // Delete user permissions
        let deletedPermsLog: any[] = [];
        try {
            const [oldPermRows] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_user_permissions WHERE user_id = ?', [targetUser[0].pr_user_id]);
            deletedPermsLog = oldPermRows || [];
            await connection.query('DELETE FROM pr_user_permissions WHERE user_id = ?', [targetUser[0].pr_user_id]);
        } catch (_) {}

        // Delete from pr_users
        // Note: we might not want to delete from pr_employee_master because the employee might still be in the company, just losing system access
        

        await connection.query(`
            DELETE FROM pr_users 
            WHERE pr_user_id = ?
        `, [targetUser[0].pr_user_id]);

        await logActivity(
            targetUser[0].pr_company_id,
            'User Management',
            'pr_users',
            targetUser[0].pr_user_id,
            'DELETE',
            targetUser[0],
            null,
            user.userId,
            targetUser[0].pr_employee_id,
            'pr_users_activity_logs'
        );

        await connection.commit();

        if (deletedPermsLog.length > 0) {
            await logActivity(
                targetUser[0].pr_company_id,
                'User Permissions',
                'pr_user_permissions',
                targetUser[0].pr_user_id,
                'DELETE',
                { user_id: targetUser[0].pr_user_id, permissions: deletedPermsLog },
                null,
                user.userId,
                targetUser[0].pr_employee_id,
                'pr_user_permissions_activity_logs'
            );
        }

        return NextResponse.json({ success: true, message: 'User deleted successfully' });
    } catch (error: any) {
        await connection.rollback();
        console.error('Delete user error:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    } finally {
        connection.release();
    }
}
