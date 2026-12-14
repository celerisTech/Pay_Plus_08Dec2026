import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader } from '@/lib/db';
import { verifyAuth, checkPermission, clearPermissionCache } from '../../utils/auth';
import { hashPassword } from '../../utils/bcrypt';
import { logActivity } from '@/lib/activity-logger';
import { syncUserPasswordToCeleris } from '@/lib/celeris-licensing';
import { isBlank, toNullableInt, toNullableString } from '@/lib/payload-parsers';
import { enforceCompanyDeviceAccess } from '@/lib/device-access';

export const dynamic = 'force-dynamic';

interface BulkEmployeeInput {
    employeeId: number | string;
    name: string;
    email?: string | null;
    phone: string;
    deptId?: number | string | null;
}

export async function POST(request: NextRequest) {
    clearPermissionCache();
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }

    const hasPermissionFlag = await checkPermission(user, 'USER', 'create');
    if (!hasPermissionFlag) {
        return NextResponse.json({ success: false, message: 'Permission Denied' }, { status: 403 });
    }

    const connection = await pool.getConnection();
    try {
        const body = await request.json();
        const employeesInput: BulkEmployeeInput[] = Array.isArray(body.employees) ? body.employees : [];
        const { role, deptId, password, device_access, deviceAccess, is_active, account_status } = body;

        if (employeesInput.length === 0) {
            return NextResponse.json({
                success: false,
                message: 'Please select at least one employee.',
            }, { status: 400 });
        }

        if (isBlank(role)) {
            return NextResponse.json({
                success: false,
                message: 'Please select a System Role.',
            }, { status: 400 });
        }

        const upperRoleCheck = String(role).trim().toUpperCase();
        const isDeptHeadRole =
            upperRoleCheck === 'DEPT_HEAD' ||
            upperRoleCheck === 'DEPARTMENT HEAD' ||
            upperRoleCheck === 'DEPARTMENT_HEAD';

        if (isDeptHeadRole && isBlank(deptId)) {
            return NextResponse.json({
                success: false,
                message: 'Department assignment is required for Department Head role.',
            }, { status: 400 });
        }

        const rawDeviceAccess = device_access !== undefined ? device_access : deviceAccess;
        const isInactiveRequested =
            is_active === 0 ||
            is_active === false ||
            String(account_status || '').trim().toUpperCase() === 'DEACTIVATED' ||
            String(account_status || '').trim().toUpperCase() === 'INACTIVE';
        const targetIsActive = isInactiveRequested ? 0 : 1;
        const targetAccountStatus = isInactiveRequested ? 'DEACTIVATED' : 'ACTIVE';

        // Validate every selected employee entry up front
        const seenEmails = new Map<string, string>();
        const normalizedItems: Array<{
            targetEmployeeId: number;
            name: string;
            firstName: string;
            lastName: string | null;
            email: string | null;
            phone: string;
            deptId: number | null;
        }> = [];

        for (const item of employeesInput) {
            const empIdNum = toNullableInt(item.employeeId);
            const name = String(item.name || '').trim();
            const email = toNullableString(item.email);
            const phone = String(item.phone || '').trim();
            const itemDeptId = toNullableInt(deptId) ?? toNullableInt(item.deptId);

            if (!empIdNum) {
                return NextResponse.json({
                    success: false,
                    message: `Invalid employee ID for "${name || 'Unknown'}".`,
                }, { status: 400 });
            }
            if (!name) {
                return NextResponse.json({
                    success: false,
                    message: `Name is required for Employee ID ${empIdNum}.`,
                }, { status: 400 });
            }
            const cleanDigits = phone.replace(/\D/g, '');
            if (cleanDigits.length < 10) {
                return NextResponse.json({
                    success: false,
                    message: `Valid 10-digit phone number is required for ${name} (ID: ${empIdNum}).`,
                }, { status: 400 });
            }

            if (email) {
                const emailLower = email.toLowerCase();
                if (seenEmails.has(emailLower)) {
                    return NextResponse.json({
                        success: false,
                        message: `Duplicate email "${email}" found for ${name} and ${seenEmails.get(emailLower)}. Each user must have a unique email.`,
                    }, { status: 400 });
                }
                seenEmails.set(emailLower, name);
            }

            const nameParts = name.split(/\s+/);
            const firstName = nameParts[0];
            const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : null;

            normalizedItems.push({
                targetEmployeeId: empIdNum,
                name,
                firstName,
                lastName,
                email,
                phone: cleanDigits.slice(-10),
                deptId: itemDeptId,
            });
        }

        if (password && String(password).length < 6) {
            return NextResponse.json({
                success: false,
                message: 'Password must be at least 6 characters long.',
            }, { status: 400 });
        }

        const hashedPassword = password ? hashPassword(String(password)) : '';
        const isSetupNeeded = hashedPassword ? 0 : 1;

        let formattedRole = String(role).trim();
        if (upperRoleCheck === 'EMPLOYEE') formattedRole = 'Employee';
        else if (upperRoleCheck === 'MANAGER') formattedRole = 'Manager';
        else if (isDeptHeadRole) formattedRole = 'Department Head';
        else if (upperRoleCheck === 'ADMIN') formattedRole = 'Admin';
        else if (upperRoleCheck === 'OWNER') formattedRole = 'Owner';

        await connection.beginTransaction();

        // Resolve companyId
        let companyId = toNullableInt(body.companyId) || toNullableInt(user?.companyId) || 0;
        if (!companyId && normalizedItems.length > 0) {
            const [empComp] = await connection.query<RowDataPacket[]>(
                'SELECT pr_company_id FROM pr_employee_master WHERE pr_employee_id = ? OR id = ? LIMIT 1',
                [normalizedItems[0].targetEmployeeId, normalizedItems[0].targetEmployeeId]
            );
            if (empComp.length > 0) {
                companyId = empComp[0].pr_company_id || 0;
            }
        }
        if (companyId > 0) {
            const [checkComp] = await connection.query<RowDataPacket[]>(
                'SELECT pr_company_id FROM pr_company_master WHERE pr_company_id = ? LIMIT 1',
                [companyId]
            );
            if (checkComp.length === 0) companyId = 0;
        }
        if (!companyId) {
            await connection.rollback();
            return NextResponse.json({
                success: false,
                message: 'Valid company selection is required to create user accounts.',
            }, { status: 400 });
        }

        let companyDeviceAccess = 'MOBILE,DESKTOP';
        try {
            const [compDevRows] = await connection.query<RowDataPacket[]>(
                'SELECT pr_device_access FROM pr_company_master WHERE pr_company_id = ? LIMIT 1',
                [companyId]
            );
            if (compDevRows.length > 0 && compDevRows[0].pr_device_access) {
                companyDeviceAccess = String(compDevRows[0].pr_device_access);
            }
        } catch {}

        const devAccessCheck = enforceCompanyDeviceAccess(rawDeviceAccess, companyDeviceAccess, targetIsActive === 1);
        if (!devAccessCheck.ok) {
            await connection.rollback();
            return NextResponse.json({ success: false, message: devAccessCheck.message }, { status: 400 });
        }
        const effectiveDeviceAccess = devAccessCheck.value;

        // Ensure pr_user_permissions table exists before loop if permissions are supplied
        if (Array.isArray(body.permissions)) {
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
            } catch (errPermTbl) {
                console.warn('Create pr_user_permissions table warning:', errPermTbl);
            }
        }

        let roleId: number | null = null;
        try {
            const [rRows] = await connection.query<RowDataPacket[]>(
                'SELECT id FROM roles WHERE UPPER(name) = UPPER(?) OR UPPER(name) = UPPER(?) LIMIT 1',
                [String(role).trim(), formattedRole]
            );
            if (rRows.length > 0) {
                roleId = Number(rRows[0].id);
            }
        } catch (errRoleLookup) {
            console.warn('Role lookup error (non-fatal):', errRoleLookup);
        }

        const postCommitLogs: Array<() => Promise<void>> = [];
        const results: Array<{ employeeId: number; name: string; username: string; action: 'created' | 'updated' }> = [];
        let createdCount = 0;
        let updatedCount = 0;

        for (const item of normalizedItems) {
            const { targetEmployeeId, name, firstName, lastName, email, phone, deptId: itemDeptId } = item;

            const [oldEmpRows] = await connection.query<RowDataPacket[]>(
                'SELECT * FROM pr_employee_master WHERE pr_employee_id = ? OR id = ? LIMIT 1',
                [targetEmployeeId, targetEmployeeId]
            );
            const oldEmpLogRow = oldEmpRows[0] || null;
            const empCompanyId = oldEmpLogRow?.pr_company_id || companyId;

            if (oldEmpLogRow) {
                await connection.query(
                    `UPDATE pr_employee_master
                     SET pr_first_name = ?, pr_last_name = ?, pr_email = COALESCE(?, pr_email), pr_phone = ?,
                         pr_department_id = COALESCE(?, pr_department_id)
                     WHERE pr_employee_id = ? OR id = ?`,
                    [firstName, lastName, email, toNullableString(phone), itemDeptId, targetEmployeeId, targetEmployeeId]
                );
            }

            const [newEmpRows] = await connection.query<RowDataPacket[]>(
                'SELECT * FROM pr_employee_master WHERE pr_employee_id = ? OR id = ? LIMIT 1',
                [targetEmployeeId, targetEmployeeId]
            );
            const newEmpLogRow = newEmpRows[0] || null;

            // Match existing user account by pr_employee_id
            const [existingUsers] = await connection.query<RowDataPacket[]>(
                `SELECT pr_user_id, pr_username, pr_password_hash FROM pr_users WHERE pr_employee_id = ? LIMIT 1`,
                [targetEmployeeId]
            );

            const matchedUserId = existingUsers.length > 0 ? existingUsers[0].pr_user_id : 0;
            if (email) {
                const [dupEmail] = await connection.query<RowDataPacket[]>(
                    'SELECT pr_user_id, pr_username FROM pr_users WHERE LOWER(pr_email) = LOWER(?) AND pr_user_id != ? LIMIT 1',
                    [email, matchedUserId]
                );
                if (dupEmail.length > 0) {
                    await connection.rollback();
                    return NextResponse.json({
                        success: false,
                        message: `Email '${email}' (for ${name}) is already registered with user account '${dupEmail[0].pr_username}'.`,
                    }, { status: 400 });
                }
            }

            let finalUserId: number;
            let finalUsername: string;
            let actionType: 'created' | 'updated';

            if (existingUsers.length > 0) {
                finalUserId = existingUsers[0].pr_user_id;
                finalUsername = existingUsers[0].pr_username;
                actionType = 'updated';
                updatedCount++;

                const pwdClause = hashedPassword ? ', pr_password_hash = ?' : '';
                await connection.query(
                    `UPDATE pr_users
                     SET pr_email = COALESCE(?, pr_email), pr_phone = ?, pr_role = ?, pr_employee_id = ?,
                         pr_department_id = COALESCE(?, pr_department_id), pr_is_active = ?, pr_account_status = ?
                         ${pwdClause}
                     WHERE pr_user_id = ?`,
                    [
                        email,
                        toNullableString(phone),
                        formattedRole,
                        targetEmployeeId,
                        itemDeptId,
                        targetIsActive,
                        targetAccountStatus,
                        ...(hashedPassword ? [hashedPassword] : []),
                        finalUserId,
                    ]
                );
                try {
                    await connection.query(`UPDATE pr_users SET pr_device_access = ? WHERE pr_user_id = ?`, [effectiveDeviceAccess, finalUserId]);
                } catch {}
            } else {
                if (!hashedPassword) {
                    await connection.rollback();
                    return NextResponse.json({
                        success: false,
                        message: `Password is required to create a new user account for ${name} (ID: ${targetEmployeeId}).`,
                    }, { status: 400 });
                }

                const baseUsername = name.toLowerCase().replace(/\s+/g, '') || `user${targetEmployeeId}`;
                finalUsername = baseUsername;
                const [dupUsername] = await connection.query<RowDataPacket[]>(
                    'SELECT pr_user_id FROM pr_users WHERE LOWER(pr_username) = LOWER(?) LIMIT 1',
                    [finalUsername]
                );
                if (dupUsername.length > 0) {
                    finalUsername = `${baseUsername}${targetEmployeeId}`;
                    const [dupUsername2] = await connection.query<RowDataPacket[]>(
                        'SELECT pr_user_id FROM pr_users WHERE LOWER(pr_username) = LOWER(?) LIMIT 1',
                        [finalUsername]
                    );
                    if (dupUsername2.length > 0) {
                        finalUsername = `${baseUsername}_${targetEmployeeId}_${Date.now().toString().slice(-3)}`;
                    }
                }

                const [userResult] = await connection.query<ResultSetHeader>(
                    `INSERT INTO pr_users (
                        pr_company_id, pr_username, pr_password_hash, pr_email, pr_phone,
                        pr_employee_id, pr_department_id, pr_role, pr_is_active, pr_account_status, pr_is_setup_needed, pr_device_access
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [
                        empCompanyId,
                        finalUsername,
                        hashedPassword,
                        email,
                        toNullableString(phone),
                        targetEmployeeId,
                        itemDeptId,
                        formattedRole,
                        targetIsActive,
                        targetAccountStatus,
                        isSetupNeeded,
                        effectiveDeviceAccess,
                    ]
                );
                finalUserId = userResult.insertId;
                actionType = 'created';
                createdCount++;
            }

            if (password) {
                try {
                    await connection.query(`UPDATE pr_users SET pr_plain_password = ? WHERE pr_user_id = ?`, [String(password), finalUserId]);
                } catch {}
            }

            // Sync user_roles
            let oldUserRoleIds: number[] = [];
            if (roleId !== null) {
                try {
                    const [oldRoleRows] = await connection.query<RowDataPacket[]>(
                        'SELECT role_id FROM user_roles WHERE user_id = ?',
                        [finalUserId]
                    );
                    oldUserRoleIds = (oldRoleRows || []).map((r) => Number(r.role_id));
                    await connection.query('DELETE FROM user_roles WHERE user_id = ?', [finalUserId]);
                    try {
                        await connection.query('INSERT IGNORE INTO user_roles (user_id, role_id, pr_company_id) VALUES (?, ?, ?)', [finalUserId, roleId, empCompanyId]);
                    } catch (e: unknown) {
                        const errObj = e as { code?: string; message?: string };
                        if (errObj?.code === 'ER_BAD_FIELD_ERROR' || String(errObj?.message || '').includes('pr_company_id')) {
                            await connection.query('INSERT IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)', [finalUserId, roleId]);
                        } else {
                            throw e;
                        }
                    }
                } catch (errRole) {
                    console.warn('Bulk sync user_roles error (non-fatal):', errRole);
                }
            }

            // Sync pr_user_permissions
            let oldUserPermsLog: RowDataPacket[] | null = null;
            let newUserPermsLog: RowDataPacket[] | null = null;
            let hasUserPermsChange = false;
            if (Array.isArray(body.permissions)) {
                try {
                    const [prevPermRows] = await connection.query<RowDataPacket[]>(
                        'SELECT * FROM pr_user_permissions WHERE user_id = ?',
                        [finalUserId]
                    );
                    oldUserPermsLog = prevPermRows || [];

                    await connection.query('DELETE FROM pr_user_permissions WHERE user_id = ?', [finalUserId]);

                    for (const p of body.permissions) {
                        const modCode = (p.module || p.module_code || '').trim().toUpperCase();
                        if (!modCode) continue;
                        const canView = p.can_view ? 1 : 0;
                        const canCreate = p.can_create ? 1 : 0;
                        const canEdit = p.can_edit ? 1 : 0;
                        const canDelete = p.can_delete ? 1 : 0;
                        const permId = p.permission_id ? Number(p.permission_id) : null;

                        await connection.query(
                            `INSERT INTO pr_user_permissions
                             (user_id, pr_company_id, module_code, permission_id, can_view, can_create, can_edit, can_delete)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                             ON DUPLICATE KEY UPDATE
                                 can_view = VALUES(can_view),
                                 can_create = VALUES(can_create),
                                 can_edit = VALUES(can_edit),
                                 can_delete = VALUES(can_delete),
                                 permission_id = VALUES(permission_id)`,
                            [finalUserId, empCompanyId, modCode, permId, canView, canCreate, canEdit, canDelete]
                        );
                    }

                    const [nextPermRows] = await connection.query<RowDataPacket[]>(
                        'SELECT * FROM pr_user_permissions WHERE user_id = ?',
                        [finalUserId]
                    );
                    newUserPermsLog = nextPermRows || [];
                    hasUserPermsChange = oldUserPermsLog.length > 0 || newUserPermsLog.length > 0;
                } catch (errPerm) {
                    console.warn('Bulk sync pr_user_permissions error (non-fatal):', errPerm);
                }
            }

            if (password && hashedPassword) {
                await syncUserPasswordToCeleris(finalUsername, hashedPassword, phone || undefined, empCompanyId);
            }

            results.push({ employeeId: targetEmployeeId, name, username: finalUsername, action: actionType });

            postCommitLogs.push(async () => {
                await logActivity(
                    empCompanyId,
                    'User Management',
                    'pr_users',
                    finalUserId,
                    actionType === 'updated' ? 'UPDATE' : 'INSERT',
                    null,
                    { username: finalUsername, email, phone, role: formattedRole, deptId: itemDeptId, pr_employee_id: targetEmployeeId },
                    user.userId,
                    targetEmployeeId,
                    'pr_users_activity_logs'
                );

                if (newEmpLogRow && oldEmpLogRow) {
                    await logActivity(
                        empCompanyId,
                        'User Management',
                        'pr_employee_master',
                        newEmpLogRow.id || targetEmployeeId,
                        'UPDATE',
                        oldEmpLogRow,
                        newEmpLogRow,
                        user.userId,
                        targetEmployeeId,
                        'pr_employee_master_activity_logs'
                    );
                }

                if (roleId !== null) {
                    const roleActionType = oldUserRoleIds.length === 0 ? 'INSERT' : 'UPDATE';
                    await logActivity(
                        empCompanyId,
                        'User Roles',
                        'user_roles',
                        finalUserId,
                        roleActionType,
                        oldUserRoleIds.length > 0 ? { user_id: finalUserId, role_ids: oldUserRoleIds } : null,
                        { user_id: finalUserId, role_ids: [roleId] },
                        user.userId,
                        targetEmployeeId,
                        'user_roles_activity_logs'
                    );
                }

                if (hasUserPermsChange) {
                    const hasOld = Boolean(oldUserPermsLog && oldUserPermsLog.length > 0);
                    const hasNew = Boolean(newUserPermsLog && newUserPermsLog.length > 0);
                    const permActionType = !hasOld && hasNew ? 'INSERT' : !hasNew ? 'DELETE' : 'UPDATE';
                    await logActivity(
                        empCompanyId,
                        'User Permissions',
                        'pr_user_permissions',
                        finalUserId,
                        permActionType,
                        hasOld ? { user_id: finalUserId, permissions: oldUserPermsLog } : null,
                        hasNew ? { user_id: finalUserId, permissions: newUserPermsLog } : null,
                        user.userId,
                        targetEmployeeId,
                        'pr_user_permissions_activity_logs'
                    );
                }
            });
        }

        await connection.commit();

        for (const fn of postCommitLogs) {
            await fn().catch((err) => console.warn('Bulk post-commit log warning:', err));
        }

        const summaryParts: string[] = [];
        if (createdCount > 0) summaryParts.push(`${createdCount} created`);
        if (updatedCount > 0) summaryParts.push(`${updatedCount} updated`);

        return NextResponse.json({
            success: true,
            message: `Bulk user save complete (${summaryParts.join(', ')}).`,
            data: {
                createdCount,
                updatedCount,
                total: results.length,
                users: results,
            },
        });
    } catch (error: unknown) {
        await connection.rollback();
        console.error('Bulk user creation error:', error);
        const message = error instanceof Error ? error.message : 'Bulk user save failed';
        return NextResponse.json({ success: false, message }, { status: 500 });
    } finally {
        connection.release();
    }
}

