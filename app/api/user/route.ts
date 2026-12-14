import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader } from '@/lib/db';
import { verifyAuth, checkPermission, clearPermissionCache } from '../utils/auth';
import { hashPassword } from '../utils/bcrypt';
import { logActivity } from '@/lib/activity-logger';
import { syncUserPasswordToCeleris } from '@/lib/celeris-licensing';
import { collectMissingFields, isBlank, toNullableInt, toNullableString } from '@/lib/payload-parsers';
import { sqlEmployeeFullName, sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';
import { enforceCompanyDeviceAccess } from '@/lib/device-access';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
    clearPermissionCache();
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    const hasPermissionFlag = await checkPermission(user, 'USER', 'create');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied' }, { status: 403 });
    }

    const connection = await pool.getConnection();
    try {
        const body = await request.json();
        const { name, email, phone, role, deptId, password, employeeId, device_access, deviceAccess, is_active, account_status } = body;
        const rawDeviceAccess = device_access !== undefined ? device_access : deviceAccess;
        const isInactiveRequested =
            is_active === 0 ||
            is_active === false ||
            String(account_status || '').trim().toUpperCase() === 'DEACTIVATED' ||
            String(account_status || '').trim().toUpperCase() === 'INACTIVE';
        const targetIsActive = isInactiveRequested ? 0 : 1;
        const targetAccountStatus = isInactiveRequested ? 'DEACTIVATED' : 'ACTIVE';
        const finalDeviceAccess = Array.isArray(rawDeviceAccess) 
            ? rawDeviceAccess.join(',') 
            : (rawDeviceAccess !== undefined && rawDeviceAccess !== null ? String(rawDeviceAccess) : 'MOBILE,DESKTOP');

        const cleanEmail = toNullableString(email);

        const missing = collectMissingFields([
            ['Name', name],
            ['Phone', phone],
            ['Role', role],
        ]);
        if (missing.length > 0) {
            return NextResponse.json({
                success: false,
                message: `Please provide the following required fields: ${missing.join(', ')}.`
            }, { status: 400 });
        }

        const upperRoleCheck = String(role).trim().toUpperCase();
        if ((upperRoleCheck === 'DEPT_HEAD' || upperRoleCheck === 'DEPARTMENT HEAD' || upperRoleCheck === 'DEPARTMENT_HEAD') && isBlank(deptId)) {
            return NextResponse.json({
                success: false,
                message: 'Department assignment is required for Department Head role.'
            }, { status: 400 });
        }

        await connection.beginTransaction();

        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

        const nameParts = name.trim().split(/\s+/);
        const firstName = nameParts[0];
        const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : null;
        const cleanPhone = (phone || '').replace(/\D/g, '');
        const phone10 = cleanPhone.length >= 10 ? cleanPhone.slice(-10) : cleanPhone;

        // 1. Identify if an existing employee was selected or exists by ID, phone, email, or name
        let targetEmployeeId = employeeId ? parseInt(employeeId) : null;
        let employeeCompanyId: number | null = null;

        if (!targetEmployeeId) {
            const [matchedEmps] = await connection.query<RowDataPacket[]>(
                `SELECT pr_employee_id, id, pr_company_id FROM pr_employee_master 
                 WHERE (RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ? AND ? != '')
                    OR (? IS NOT NULL AND pr_email IS NOT NULL AND pr_email != '' AND LOWER(pr_email) = LOWER(?))
                    OR (LOWER(TRIM(pr_first_name)) = LOWER(?) AND (LOWER(TRIM(COALESCE(pr_last_name, ''))) = LOWER(?) OR ? = ' ' OR ? = ''))
                 ORDER BY pr_employee_id ASC
                 LIMIT 1`,
                [phone10, phone10, cleanEmail, cleanEmail, firstName, lastName, lastName, lastName]
            );
            if (matchedEmps.length > 0) {
                targetEmployeeId = matchedEmps[0].pr_employee_id || matchedEmps[0].id;
                employeeCompanyId = matchedEmps[0].pr_company_id || null;
            }
        } else {
            const [empComp] = await connection.query<RowDataPacket[]>(
                'SELECT pr_company_id FROM pr_employee_master WHERE pr_employee_id = ? OR id = ? LIMIT 1',
                [targetEmployeeId, targetEmployeeId]
            );
            if (empComp.length > 0) {
                employeeCompanyId = empComp[0].pr_company_id || null;
            }
        }

        // Dynamically resolve valid companyId from payload, linked employee, or authenticated user context
        let companyId = toNullableInt(body.companyId) || employeeCompanyId || toNullableInt(user?.companyId) || 0;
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
                message: 'Valid company selection is required to create a user account.'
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

        let empLogAction: 'INSERT' | 'UPDATE' | null = null;
        let oldEmpLogRow: any = null;
        let newEmpLogRow: any = null;

        const isOwnerRole = String(role || '').trim().toUpperCase() === 'OWNER';

        if (targetEmployeeId) {
            const [oldEmpRows] = await connection.query<RowDataPacket[]>(
                'SELECT * FROM pr_employee_master WHERE pr_employee_id = ? OR id = ? LIMIT 1',
                [targetEmployeeId, targetEmployeeId]
            );
            oldEmpLogRow = oldEmpRows[0] || null;
            // Update the existing employee record
            await connection.query(
                `UPDATE pr_employee_master 
                 SET pr_first_name = ?, pr_last_name = ?, pr_email = COALESCE(?, pr_email), pr_phone = ?,
                     pr_department_id = COALESCE(?, pr_department_id)
                 WHERE pr_employee_id = ? OR id = ?`,
                [firstName, lastName, cleanEmail, toNullableString(phone), toNullableInt(deptId), targetEmployeeId, targetEmployeeId]
            );
            const [newEmpRows] = await connection.query<RowDataPacket[]>(
                'SELECT * FROM pr_employee_master WHERE pr_employee_id = ? OR id = ? LIMIT 1',
                [targetEmployeeId, targetEmployeeId]
            );
            newEmpLogRow = newEmpRows[0] || null;
            empLogAction = 'UPDATE';
        } else if (!isOwnerRole) {
            // New employee creation (skipped for Owner role so Owner does not appear in Employee List)
            const [maxIdResult] = await connection.query<RowDataPacket[]>('SELECT COALESCE(MAX(pr_employee_id), 0) as maxId FROM pr_employee_master');
            targetEmployeeId = (maxIdResult[0].maxId || 0) + 1;
            const prefix = `USR${companyId}`;
            const employeeCode = `${prefix}${String(targetEmployeeId).padStart(4, '0')}`;

            const employeeQuery = `
                INSERT INTO pr_employee_master (
                    id, pr_employee_id, pr_company_id, pr_employee_code, pr_first_name, pr_last_name,
                    pr_email, pr_phone, pr_employee_type, pr_employment_status, pr_is_active,
                    pr_created_at, pr_created_by, pr_gender, pr_salary_type, pr_date_of_joining, pr_department_id
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `;
            const employeeValues = [
                targetEmployeeId, targetEmployeeId, companyId, employeeCode, firstName, lastName,
                cleanEmail, toNullableString(phone),
                toNullableString(body.employeeType),
                toNullableString(body.employmentStatus),
                1,
                now,
                user.username || (user.userId ? String(user.userId) : null),
                toNullableString(body.gender),
                toNullableString(body.salaryType),
                toNullableString(body.dateOfJoining),
                toNullableInt(deptId)
            ];
            await connection.query(employeeQuery, employeeValues);
            const [newEmpRows] = await connection.query<RowDataPacket[]>(
                'SELECT * FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1',
                [targetEmployeeId]
            );
            newEmpLogRow = newEmpRows[0] || null;
            empLogAction = 'INSERT';
        }

        // 3. Format role
        const up = String(role).trim().toUpperCase();
        let formattedRole = String(role).trim();
        if (up === 'EMPLOYEE') formattedRole = 'Employee';
        else if (up === 'MANAGER') formattedRole = 'Manager';
        else if (up === 'DEPT_HEAD' || up === 'DEPARTMENT HEAD' || up === 'DEPARTMENT_HEAD') formattedRole = 'Department Head';
        else if (up === 'ADMIN') formattedRole = 'Admin';
        else if (up === 'OWNER') formattedRole = 'Owner';

        let hashedPassword = '';
        let isSetupNeeded = 1;
        if (password) {
            hashedPassword = hashPassword(password);
            isSetupNeeded = 0;
        }

        let username = name.toLowerCase().replace(/\s+/g, '') || `user${targetEmployeeId || Date.now()}`;

        // 4. Check if user account already exists in pr_users
        const [existingUsers] = targetEmployeeId
            ? await connection.query<RowDataPacket[]>(
                `SELECT pr_user_id, pr_username, pr_password_hash FROM pr_users WHERE pr_employee_id = ? LIMIT 1`,
                [targetEmployeeId]
            )
            : await connection.query<RowDataPacket[]>(
                `SELECT pr_user_id, pr_username, pr_password_hash FROM pr_users 
                 WHERE LOWER(pr_username) = LOWER(?) OR (? IS NOT NULL AND pr_email IS NOT NULL AND LOWER(pr_email) = LOWER(?)) LIMIT 1`,
                [username, cleanEmail, cleanEmail]
            );

        // Check if email already belongs to another user
        if (cleanEmail) {
            const matchedUserId = existingUsers.length > 0 ? existingUsers[0].pr_user_id : 0;
            const [dupEmail] = await connection.query<RowDataPacket[]>(
                'SELECT pr_user_id, pr_username FROM pr_users WHERE LOWER(pr_email) = LOWER(?) AND pr_user_id != ? LIMIT 1',
                [cleanEmail, matchedUserId]
            );
            if (dupEmail.length > 0) {
                await connection.rollback();
                return NextResponse.json({
                    success: false,
                    message: `Email '${cleanEmail}' is already registered with user account '${dupEmail[0].pr_username}'.`
                }, { status: 400 });
            }
        }

        let finalUserId: number;

        if (existingUsers.length > 0) {
            finalUserId = existingUsers[0].pr_user_id;
            username = existingUsers[0].pr_username || username;
            const pwdUpdate = hashedPassword ? ', pr_password_hash = ?' : '';
            await connection.query(
                `UPDATE pr_users 
                 SET pr_email = COALESCE(?, pr_email), pr_phone = ?, pr_role = ?, pr_employee_id = ?,
                     pr_department_id = COALESCE(?, pr_department_id), pr_is_active = ?, pr_account_status = ?
                     ${pwdUpdate}
                 WHERE pr_user_id = ?`,
                [cleanEmail, toNullableString(phone), formattedRole, targetEmployeeId, toNullableInt(deptId), targetIsActive, targetAccountStatus, ...(hashedPassword ? [hashedPassword] : []), finalUserId]
            );
            try {
                await connection.query(`UPDATE pr_users SET pr_device_access = ? WHERE pr_user_id = ?`, [effectiveDeviceAccess, finalUserId]);
            } catch {}
        } else {
            if (!hashedPassword) {
                await connection.rollback();
                return NextResponse.json({
                    success: false,
                    message: 'Password is required to create a new user account.'
                }, { status: 400 });
            }
            const [dupUsername] = await connection.query<RowDataPacket[]>(
                'SELECT pr_user_id FROM pr_users WHERE LOWER(pr_username) = LOWER(?) LIMIT 1',
                [username]
            );
            if (dupUsername.length > 0) {
                const suffix = targetEmployeeId || Date.now().toString().slice(-4);
                username = `${username}${suffix}`;
                const [dupUsername2] = await connection.query<RowDataPacket[]>(
                    'SELECT pr_user_id FROM pr_users WHERE LOWER(pr_username) = LOWER(?) LIMIT 1',
                    [username]
                );
                if (dupUsername2.length > 0) {
                    username = `${username}_${Date.now().toString().slice(-3)}`;
                }
            }
            const userQuery = `
                INSERT INTO pr_users (
                    pr_company_id, pr_username, pr_password_hash, pr_email, pr_phone,
                    pr_employee_id, pr_department_id, pr_role, pr_is_active, pr_account_status, pr_is_setup_needed, pr_device_access
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `;
            const [userResult] = await connection.query<ResultSetHeader>(userQuery, [
                companyId, username, hashedPassword, cleanEmail, toNullableString(phone), targetEmployeeId, toNullableInt(deptId), formattedRole, targetIsActive, targetAccountStatus, isSetupNeeded, effectiveDeviceAccess
            ]);
            finalUserId = userResult.insertId;
        }

        // Also update pr_plain_password if the column exists in pr_users
        if (password) {
            try {
                await connection.query(`UPDATE pr_users SET pr_plain_password = ? WHERE pr_user_id = ?`, [password, finalUserId]);
            } catch {}
        }

        // Sync to user_roles table for role-based permissions
        let oldUserRoleIds: number[] = [];
        let newUserRoleId: number | null = null;
        try {
            const [oldRoleRows] = await connection.query<RowDataPacket[]>(
                'SELECT role_id FROM user_roles WHERE user_id = ?',
                [finalUserId]
            );
            oldUserRoleIds = (oldRoleRows || []).map((r: any) => Number(r.role_id));
            const [rRows] = await connection.query<RowDataPacket[]>(
                'SELECT id FROM roles WHERE UPPER(name) = UPPER(?) OR UPPER(name) = UPPER(?) LIMIT 1',
                [String(role).trim(), formattedRole]
            );
            if (rRows.length > 0) {
                const roleId = rRows[0].id;
                newUserRoleId = Number(roleId);
                await connection.query('DELETE FROM user_roles WHERE user_id = ?', [finalUserId]);
                try {
                    await connection.query('INSERT IGNORE INTO user_roles (user_id, role_id, pr_company_id) VALUES (?, ?, ?)', [finalUserId, roleId, companyId]);
                } catch (e: any) {
                    if (e?.code === 'ER_BAD_FIELD_ERROR' || String(e?.message || '').includes('pr_company_id')) {
                        await connection.query('INSERT IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)', [finalUserId, roleId]);
                    } else {
                        throw e;
                    }
                }
            }
        } catch (errRole) {
            console.warn('Sync user_roles error (non-fatal):', errRole);
        }

        // Save customized user permissions if provided
        let oldUserPermsLog: any[] | null = null;
        let newUserPermsLog: any[] | null = null;
        let hasUserPermsChange = false;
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
                    `, [finalUserId, companyId, modCode, permId, canView, canCreate, canEdit, canDelete]);
                }

                const [nextPermRows] = await connection.query<RowDataPacket[]>(
                    'SELECT * FROM pr_user_permissions WHERE user_id = ?',
                    [finalUserId]
                );
                newUserPermsLog = nextPermRows || [];
                hasUserPermsChange = oldUserPermsLog.length > 0 || newUserPermsLog.length > 0;
            } catch (errPerm) {
                console.warn('Sync pr_user_permissions error (non-fatal):', errPerm);
            }
        }

        if (password && hashedPassword) {
            await syncUserPasswordToCeleris(username, hashedPassword, phone || undefined, companyId);
        }

        await logActivity(
            companyId,
            'User Management',
            'pr_users',
            finalUserId,
            existingUsers.length > 0 ? 'UPDATE' : 'INSERT',
            null,
            { username, email, phone, role: formattedRole, deptId, pr_employee_id: targetEmployeeId },
            user.userId,
            targetEmployeeId,
            'pr_users_activity_logs'
        );

        await connection.commit();

        if (empLogAction && newEmpLogRow && (empLogAction === 'INSERT' || oldEmpLogRow)) {
            await logActivity(
                companyId,
                'User Management',
                'pr_employee_master',
                newEmpLogRow.id || targetEmployeeId,
                empLogAction,
                empLogAction === 'UPDATE' ? oldEmpLogRow : null,
                newEmpLogRow,
                user.userId,
                targetEmployeeId,
                'pr_employee_master_activity_logs'
            );
        }
        if (newUserRoleId !== null) {
            const roleActionType = oldUserRoleIds.length === 0 ? 'INSERT' : 'UPDATE';
            await logActivity(
                companyId,
                'User Roles',
                'user_roles',
                finalUserId,
                roleActionType,
                oldUserRoleIds.length > 0 ? { user_id: finalUserId, role_ids: oldUserRoleIds } : null,
                { user_id: finalUserId, role_ids: [newUserRoleId] },
                user.userId,
                targetEmployeeId,
                'user_roles_activity_logs'
            );
        }
        if (hasUserPermsChange) {
            const hasOld = Boolean(oldUserPermsLog && oldUserPermsLog.length > 0);
            const hasNew = Boolean(newUserPermsLog && newUserPermsLog.length > 0);
            const actionType = !hasOld && hasNew ? 'INSERT' : !hasNew ? 'DELETE' : 'UPDATE';
            await logActivity(
                companyId,
                'User Permissions',
                'pr_user_permissions',
                finalUserId,
                actionType,
                hasOld ? { user_id: finalUserId, permissions: oldUserPermsLog } : null,
                hasNew ? { user_id: finalUserId, permissions: newUserPermsLog } : null,
                user.userId,
                targetEmployeeId,
                'pr_user_permissions_activity_logs'
            );
        }

        return NextResponse.json({ 
            success: true, 
            message: 'User and Employee record created successfully',
            data: { employeeId: targetEmployeeId, username }
        });
    } catch (error: any) {
        await connection.rollback();
        console.error('User creation error:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    } finally {
        connection.release();
    }
}

export async function GET(request: NextRequest) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });

    const hasPermissionFlag = await checkPermission(user, 'USER', 'view');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied' }, { status: 403 });
    }

    try {
        let hasPlainPassword = false;
        let hasPendingPassword = false;
        let hasPasswordStatus = false;
        let hasPasswordRequestedAt = false;
        let hasDeviceAccess = false;
        let hasAccountStatus = false;
        let hasUpdatedAt = false;
        let hasCreatedAt = false;

        try {
            const [userCols]: any = await pool.query("SHOW COLUMNS FROM pr_users");
            if (Array.isArray(userCols)) {
                const cols = new Set(userCols.map((c: any) => c.Field));
                hasPlainPassword = cols.has('pr_plain_password');
                hasPendingPassword = cols.has('pr_pending_plain_password');
                hasPasswordStatus = cols.has('pr_password_update_status');
                hasPasswordRequestedAt = cols.has('pr_password_update_requested_at');
                hasDeviceAccess = cols.has('pr_device_access');
                hasAccountStatus = cols.has('pr_account_status');
                hasUpdatedAt = cols.has('pr_updated_at');
                hasCreatedAt = cols.has('pr_created_at');
            }
        } catch (colErr) {
            console.warn('Could not inspect pr_users columns:', colErr);
        }

        const plainPasswordExpr = hasPlainPassword ? 'u.pr_plain_password AS plain_password' : 'NULL AS plain_password';
        const pendingPasswordExpr = hasPendingPassword ? 'u.pr_pending_plain_password AS pending_password' : 'NULL AS pending_password';
        const statusExpr = hasPasswordStatus ? 'u.pr_password_update_status AS password_update_status' : "'NONE' AS password_update_status";
        const requestedAtExpr = hasPasswordRequestedAt ? 'u.pr_password_update_requested_at AS password_requested_at' : 'NULL AS password_requested_at';
        const deviceAccessExpr = hasDeviceAccess ? "COALESCE(u.pr_device_access, 'MOBILE,DESKTOP') AS device_access" : "'MOBILE,DESKTOP' AS device_access";
        const accountStatusExpr = hasAccountStatus ? 'u.pr_account_status AS account_status' : 'NULL AS account_status';
        const updatedAtExpr = hasUpdatedAt ? 'u.pr_updated_at AS pr_updated_at' : 'NULL AS pr_updated_at';
        const createdAtExpr = hasCreatedAt ? 'u.pr_created_at AS pr_created_at' : 'NULL AS pr_created_at';
        const lastUpdateParts = [
            hasUpdatedAt ? 'u.pr_updated_at' : null,
            hasPasswordRequestedAt ? 'u.pr_password_update_requested_at' : null,
            hasCreatedAt ? 'u.pr_created_at' : null,
        ].filter(Boolean);
        const lastUpdatedExpr = lastUpdateParts.length > 0
            ? `COALESCE(${lastUpdateParts.join(', ')}) AS last_updated_at`
            : 'NULL AS last_updated_at';

        const [rows]: any = await pool.query(`
            SELECT 
                u.pr_user_id,
                u.pr_user_id AS user_id,
                COALESCE(e.pr_employee_id, u.pr_employee_id, u.pr_user_id) as pr_employee_id, 
                e.id AS internal_id,
                e.id,
                e.pr_employee_code,
                COALESCE(${sqlEmployeeFullName('e')}, u.pr_username) as full_name, 
                e.pr_first_name,
                e.pr_middle_name,
                e.pr_last_name,
                COALESCE(u.pr_email, e.pr_email) as pr_email, 
                COALESCE(u.pr_phone, e.pr_phone) as pr_phone, 
                u.pr_role, 
                u.pr_username,
                u.pr_username AS username,
                e.pr_department_id,
                e.pr_subcategory_id,
                e.pr_designation_id,
                COALESCE(dept.pr_department_name, u_dept.pr_department_name) as department_name,
                COALESCE(dept.pr_department_name, u_dept.pr_department_name) as pr_department_name,
                sub.pr_subcategory_name as subdepartment_name,
                sub.pr_subcategory_name as pr_sub_department_name,
                desig.pr_designation_name as designation_name,
                desig.pr_designation_name,
                COALESCE(u.pr_is_active, 0) as is_active,
                ${accountStatusExpr},
                ${deviceAccessExpr},
                ${plainPasswordExpr},
                ${pendingPasswordExpr},
                ${statusExpr},
                ${requestedAtExpr},
                ${updatedAtExpr},
                ${createdAtExpr},
                ${lastUpdatedExpr}
            FROM pr_users u
            LEFT JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('u', 'e', { preference: 'business_first' })}
            LEFT JOIN pr_department_master dept ON e.pr_department_id = dept.pr_department_id
            LEFT JOIN pr_department_master u_dept ON u.pr_department_id = u_dept.pr_department_id
            LEFT JOIN pr_department_subcategory_master sub ON e.pr_subcategory_id = sub.pr_subcategory_id
            LEFT JOIN pr_designation_master desig ON e.pr_designation_id = desig.pr_designation_id
            ORDER BY pr_employee_id ASC
        `);

        const formatted = Array.isArray(rows) ? rows.map((u: any) => {
            const rawStatus = (u.account_status || u.pr_account_status || '').toUpperCase();
            const isDeactivated = u.pr_user_id ? (rawStatus === 'DEACTIVATED' || (Number(u.is_active) === 0 && rawStatus !== 'PENDING')) : false;
            const isApproved = u.pr_user_id ? (Number(u.is_active) === 1 && rawStatus !== 'PENDING') : false;
            const isPending = u.pr_user_id ? (!isApproved && !isDeactivated) : false;

            return {
                ...u,
                account_status: isDeactivated ? 'DEACTIVATED' : (isApproved ? 'ACTIVE' : (u.pr_user_id ? 'PENDING' : null)),
                is_active: isApproved ? 1 : 0,
                is_deactivated: isDeactivated ? 1 : 0,
                is_pending: isPending ? 1 : 0,
                is_password_pending: u.pr_user_id && u.password_update_status === 'PENDING' ? 1 : 0,
                pending_password: u.pending_password || null,
                password_update_status: u.password_update_status || 'NONE',
                password_requested_at: u.password_requested_at || null,
                pr_updated_at: u.pr_updated_at || null,
                pr_created_at: u.pr_created_at || null,
                last_updated_at: u.last_updated_at || u.pr_updated_at || u.password_requested_at || u.pr_created_at || null,
                device_access: u.device_access || 'MOBILE,DESKTOP'
            };
        }) : [];

        return NextResponse.json({ success: true, data: formatted });
    } catch (error: any) {
        console.error('Fetch users error:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    }
}
