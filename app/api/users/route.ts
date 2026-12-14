import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader, getActiveTenantDatabase } from '@/lib/db';
import { verifyAuth, checkPermission, clearPermissionCache } from '../utils/auth';
import { hashPassword } from '../utils/bcrypt';
import { logActivity } from '@/lib/activity-logger';
import { syncUserPasswordToCeleris } from '@/lib/celeris-licensing';
import { collectMissingFields, isBlank, toNullableInt, toNullableString } from '@/lib/payload-parsers';
import { ensureRbacTables } from '../utils/rbac';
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
        const { name, email, phone, role, deptId, password, employeeId, device_access, deviceAccess } = body;
        const rawDeviceAccess = device_access !== undefined ? device_access : deviceAccess;
        const finalDeviceAccess = Array.isArray(rawDeviceAccess) 
            ? rawDeviceAccess.join(',') 
            : (rawDeviceAccess !== undefined && rawDeviceAccess !== null ? String(rawDeviceAccess) : 'MOBILE,DESKTOP');

        const missing = collectMissingFields([
            ['Name', name],
            ['Email', email],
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
                    OR (pr_email IS NOT NULL AND pr_email != '' AND LOWER(pr_email) = LOWER(?))
                    OR (LOWER(TRIM(pr_first_name)) = LOWER(?) AND (LOWER(TRIM(COALESCE(pr_last_name, ''))) = LOWER(?) OR ? = ' ' OR ? = ''))
                 ORDER BY pr_employee_id ASC
                 LIMIT 1`,
                [phone10, phone10, email, firstName, lastName, lastName, lastName]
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

        const devAccessCheck = enforceCompanyDeviceAccess(rawDeviceAccess, companyDeviceAccess, true);
        if (!devAccessCheck.ok) {
            await connection.rollback();
            return NextResponse.json({ success: false, message: devAccessCheck.message }, { status: 400 });
        }
        const effectiveDeviceAccess = devAccessCheck.value;

        let empLogAction: 'INSERT' | 'UPDATE' | null = null;
        let oldEmpLogRow: any = null;
        let newEmpLogRow: any = null;

        if (targetEmployeeId) {
            const [oldEmpRows] = await connection.query<RowDataPacket[]>(
                'SELECT * FROM pr_employee_master WHERE pr_employee_id = ? OR id = ? LIMIT 1',
                [targetEmployeeId, targetEmployeeId]
            );
            oldEmpLogRow = oldEmpRows[0] || null;
            // Update the existing employee record
            await connection.query(
                `UPDATE pr_employee_master 
                 SET pr_first_name = ?, pr_last_name = ?, pr_email = ?, pr_phone = ?,
                     pr_department_id = COALESCE(?, pr_department_id)
                 WHERE pr_employee_id = ? OR id = ?`,
                [firstName, lastName, email.trim(), toNullableString(phone), toNullableInt(deptId), targetEmployeeId, targetEmployeeId]
            );
            const [newEmpRows] = await connection.query<RowDataPacket[]>(
                'SELECT * FROM pr_employee_master WHERE pr_employee_id = ? OR id = ? LIMIT 1',
                [targetEmployeeId, targetEmployeeId]
            );
            newEmpLogRow = newEmpRows[0] || null;
            empLogAction = 'UPDATE';
        } else {
            // New employee creation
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
                email.trim(), toNullableString(phone),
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

        const username = name.toLowerCase().replace(/\s+/g, '');

        // 4. Check if user account already exists in pr_users
        const [existingUsers] = await connection.query<RowDataPacket[]>(
            `SELECT pr_user_id, pr_username, pr_password_hash FROM pr_users 
             WHERE pr_employee_id = ? OR LOWER(pr_username) = LOWER(?) OR (pr_email IS NOT NULL AND LOWER(pr_email) = LOWER(?)) LIMIT 1`,
            [targetEmployeeId, username, email]
        );

        let finalUserId: number;

        if (existingUsers.length > 0) {
            finalUserId = existingUsers[0].pr_user_id;
            let pwdUpdate = '';
            let params: any[] = [email.trim(), toNullableString(phone), formattedRole, targetEmployeeId, toNullableInt(deptId)];
            if (hashedPassword) {
                pwdUpdate = `, pr_password_hash = ?, pr_is_setup_needed = 0`;
                params.push(hashedPassword);
            }
            params.push(finalUserId);

            await connection.query(
                `UPDATE pr_users 
                 SET pr_email = ?, pr_phone = ?, pr_role = ?, pr_employee_id = ?,
                     pr_department_id = COALESCE(?, pr_department_id), pr_is_active = 1, pr_account_status = 'ACTIVE'
                     ${pwdUpdate}
                 WHERE pr_user_id = ?`,
                params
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
            const userQuery = `
                INSERT INTO pr_users (
                    pr_company_id, pr_username, pr_password_hash, pr_email, pr_phone,
                    pr_employee_id, pr_department_id, pr_role, pr_is_active, pr_account_status, pr_is_setup_needed, pr_device_access
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'ACTIVE', ?, ?)
            `;
            const [userResult] = await connection.query<ResultSetHeader>(userQuery, [
                companyId, username, hashedPassword, email.trim(), toNullableString(phone), targetEmployeeId, toNullableInt(deptId), formattedRole, isSetupNeeded, effectiveDeviceAccess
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
    try {
        await ensureRbacTables();
    } catch (e) {
        console.warn('ensureRbacTables notice:', e);
    }
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });

    const hasPermissionFlag = await checkPermission(user, 'USER', 'view');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied' }, { status: 403 });
    }

    try {
        // Safely check what optional columns exist in pr_users
        let hasPlainPassword = false;
        let hasPendingPassword = false;
        let hasPasswordStatus = false;
        let hasPasswordRequestedAt = false;
        let hasDeviceAccess = false;
        let hasAccountStatus = false;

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

        // 1. Fetch ALL employees from pr_employee_master, LEFT JOIN pr_users for account info
        const [employees]: any = await pool.query(`
            SELECT 
                e.id AS internal_id,
                e.id,
                COALESCE(e.pr_employee_id, e.id) AS pr_employee_id,
                e.pr_employee_code,
                COALESCE(${sqlEmployeeFullName('e')}, '') AS full_name,
                e.pr_first_name,
                e.pr_middle_name,
                e.pr_last_name,
                e.pr_department_id,
                e.pr_reporting_to,
                e.pr_subcategory_id,
                e.pr_designation_id,
                COALESCE(u.pr_phone, e.pr_phone) AS pr_phone,
                COALESCE(u.pr_email, e.pr_email) AS pr_email,
                COALESCE(dept.pr_department_name, u_dept.pr_department_name) AS department_name,
                COALESCE(dept.pr_department_name, u_dept.pr_department_name) AS pr_department_name,
                sub.pr_subcategory_name AS subdepartment_name,
                sub.pr_subcategory_name AS pr_sub_department_name,
                desig.pr_designation_name AS designation_name,
                desig.pr_designation_name,
                u.pr_user_id AS user_id,
                u.pr_user_id,
                u.pr_username AS username,
                u.pr_username,
                u.pr_role AS role,
                u.pr_role,
                COALESCE(u.pr_is_active, 0) AS is_active,
                u.pr_created_at AS account_created_at,
                ${accountStatusExpr},
                ${deviceAccessExpr},
                ${plainPasswordExpr},
                ${pendingPasswordExpr},
                ${statusExpr},
                ${requestedAtExpr}
            FROM pr_employee_master e
            LEFT JOIN pr_department_master dept ON e.pr_department_id = dept.pr_department_id
            LEFT JOIN pr_department_subcategory_master sub ON e.pr_subcategory_id = sub.pr_subcategory_id
            LEFT JOIN pr_designation_master desig ON e.pr_designation_id = desig.pr_designation_id
            LEFT JOIN pr_users u ON ${sqlEmployeeJoinOn('u', 'e', { preference: 'business_first' })}
            LEFT JOIN pr_department_master u_dept ON u.pr_department_id = u_dept.pr_department_id
            ORDER BY e.pr_employee_id ASC
        `);

        // 2. Fetch role assignments from user_roles
        let userRoleAssignments: any[] = [];
        try {
            const [roleRows]: any = await pool.query(`
                SELECT ur.user_id, r.id as role_id, r.name as role_name 
                FROM user_roles ur 
                JOIN roles r ON ur.role_id = r.id
            `);
            userRoleAssignments = Array.isArray(roleRows) ? roleRows : [];
        } catch (roleErr) {
            console.warn('Could not fetch user_roles (non-fatal):', roleErr);
        }

        // 3. Map employee list with roles and status calculations
        let employeeList = Array.isArray(employees) ? employees.map((e: any) => {
            const empRoles = e.user_id && Array.isArray(userRoleAssignments) ? userRoleAssignments
                .filter((ura: any) => ura.user_id === e.user_id)
                .map((ura: any) => ({ id: ura.role_id, name: ura.role_name })) : [];

            const rawStatus = (e.account_status || e.pr_account_status || '').toUpperCase();
            const isDeactivated = e.user_id ? (rawStatus === 'DEACTIVATED' || (Number(e.is_active) === 0 && rawStatus !== 'PENDING')) : false;
            const isApproved = e.user_id ? (Number(e.is_active) === 1 && rawStatus !== 'PENDING') : false;
            const isPending = e.user_id ? (!isApproved && !isDeactivated) : false;

            return {
                ...e,
                roles: empRoles,
                account_status: isDeactivated ? 'DEACTIVATED' : (isApproved ? 'ACTIVE' : (e.user_id ? 'PENDING' : null)),
                is_active: isApproved ? 1 : 0,
                is_deactivated: isDeactivated ? 1 : 0,
                is_pending: isPending ? 1 : 0,
                is_password_pending: e.user_id && e.password_update_status === 'PENDING' ? 1 : 0,
                pending_password: e.pending_password || null,
                password_update_status: e.password_update_status || 'NONE',
                password_requested_at: e.password_requested_at || null,
                device_access: e.device_access || 'MOBILE,DESKTOP',
                pr_reporting_to: e.pr_reporting_to || null
            };
        }) : [];

        const callerRole = String(user?.role || '').trim().toUpperCase();
        if (callerRole === 'MANAGER') {
            const mgrEmpId = String(user?.employeeId || user?.userId || '');
            const mgrRow = employeeList.find((u: any) => String(u.pr_employee_id || '') === mgrEmpId || String(u.internal_id || '') === mgrEmpId);
            const mgrDeptId = mgrRow?.pr_department_id ? String(mgrRow.pr_department_id) : null;
            employeeList = employeeList.filter((u: any) => {
                if (String(u.pr_employee_id || '') === mgrEmpId || String(u.internal_id || '') === mgrEmpId) return true;
                if (u.pr_reporting_to) {
                    return String(u.pr_reporting_to) === mgrEmpId;
                }
                return Boolean(mgrDeptId && u.pr_department_id && String(u.pr_department_id) === mgrDeptId);
            });
        }

        // 4. Fetch filter dropdown data
        let departments: any[] = [];
        let subDepartments: any[] = [];
        let designations: any[] = [];

        try {
            const [deptRows]: any = await pool.query('SELECT pr_department_id, pr_department_name FROM pr_department_master ORDER BY pr_department_name ASC');
            departments = Array.isArray(deptRows) ? deptRows : [];
        } catch (dErr) {
            console.error('Fetch departments error:', dErr);
        }

        try {
            const [subRows]: any = await pool.query('SELECT pr_subcategory_id, pr_subcategory_name, pr_department_id FROM pr_department_subcategory_master ORDER BY pr_subcategory_name ASC');
            subDepartments = Array.isArray(subRows) ? subRows : [];
        } catch (sErr) {
            console.error('Fetch subDepartments error:', sErr);
        }

        try {
            const [desigRows]: any = await pool.query('SELECT pr_designation_id, pr_designation_name, pr_department_id FROM pr_designation_master ORDER BY pr_designation_name ASC');
            designations = Array.isArray(desigRows) ? desigRows : [];
        } catch (desErr) {
            console.error('Fetch designations error:', desErr);
        }

        const res = NextResponse.json({
            success: true,
            data: employeeList,
            departments,
            subDepartments,
            designations
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        return res;
    } catch (error: any) {
        console.error('Fetch users error:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    }
}

export async function PUT(request: NextRequest) {
    clearPermissionCache();
    const { authenticated, user: caller }: any = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    const hasPermissionFlag = await checkPermission(caller, 'USERS', 'edit');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot modify user accounts' }, { status: 403 });
    }

    try {
        const body = await request.json();
        const { user_id, is_active, approve_password, reject_password, role, password, device_access, deviceAccess, account_status } = body;

        if (user_id === undefined || user_id === null) {
            return NextResponse.json({ success: false, message: 'User ID is required' }, { status: 400 });
        }

        const [targetUserRows]: any = await pool.query(`
            SELECT pr_user_id, pr_company_id, pr_employee_id, pr_username, pr_phone, pr_role, pr_is_active 
            FROM pr_users 
            WHERE pr_user_id = ?
        `, [user_id]);
        const targetUser = Array.isArray(targetUserRows) && targetUserRows.length > 0 ? targetUserRows[0] : null;
        if (!targetUser) {
            return NextResponse.json({ success: false, message: 'User not found' }, { status: 404 });
        }

        // Handle device access update
        const rawDeviceAccess = device_access !== undefined ? device_access : deviceAccess;
        if (rawDeviceAccess !== undefined) {
            let companyDeviceAccess = 'MOBILE,DESKTOP';
            if (targetUser.pr_company_id) {
                try {
                    const [compDevRows]: any = await pool.query(
                        'SELECT pr_device_access FROM pr_company_master WHERE pr_company_id = ? LIMIT 1',
                        [targetUser.pr_company_id]
                    );
                    if (Array.isArray(compDevRows) && compDevRows.length > 0 && compDevRows[0].pr_device_access) {
                        companyDeviceAccess = String(compDevRows[0].pr_device_access);
                    }
                } catch {}
            }
            const requireDev = is_active !== undefined ? Boolean(is_active) : Boolean(targetUser.pr_is_active);
            const devAccessCheck = enforceCompanyDeviceAccess(rawDeviceAccess, companyDeviceAccess, requireDev);
            if (!devAccessCheck.ok) {
                return NextResponse.json({ success: false, message: devAccessCheck.message }, { status: 400 });
            }
            try {
                await pool.query('UPDATE pr_users SET pr_device_access = ?, pr_updated_at = NOW() WHERE pr_user_id = ?', [devAccessCheck.value, user_id]);
            } catch (devErr) {
                console.warn('Update pr_device_access error:', devErr);
            }
        }

        // Check columns in pr_users
        let hasPlainPassword = false;
        let hasPendingPassword = false;
        let hasSetupNeeded = false;
        try {
            const [userCols]: any = await pool.query("SHOW COLUMNS FROM pr_users");
            if (Array.isArray(userCols)) {
                const cols = new Set(userCols.map((c: any) => c.Field));
                hasPlainPassword = cols.has('pr_plain_password');
                hasPendingPassword = cols.has('pr_pending_plain_password');
                hasSetupNeeded = cols.has('pr_is_setup_needed');
            }
            if (!hasPlainPassword) {
                try {
                    await pool.query("ALTER TABLE pr_users ADD COLUMN pr_plain_password VARCHAR(255) DEFAULT NULL");
                    hasPlainPassword = true;
                } catch {}
            }
        } catch {}

        // 1. Password approval
        if (approve_password) {
            const setupClause = hasSetupNeeded ? ', pr_is_setup_needed = 0' : '';
            if (hasPendingPassword && hasPlainPassword) {
                await pool.query(`
                    UPDATE pr_users 
                    SET pr_password_hash = COALESCE(pr_pending_password_hash, pr_password_hash),
                        pr_plain_password = COALESCE(pr_pending_plain_password, pr_plain_password),
                        pr_pending_password_hash = NULL,
                        pr_pending_plain_password = NULL,
                        pr_password_update_status = 'NONE'${setupClause},
                        pr_updated_at = NOW()
                    WHERE pr_user_id = ?
                `, [user_id]);
            } else if (hasPendingPassword) {
                await pool.query(`
                    UPDATE pr_users 
                    SET pr_password_hash = COALESCE(pr_pending_password_hash, pr_password_hash),
                        pr_pending_password_hash = NULL,
                        pr_password_update_status = 'NONE'${setupClause},
                        pr_updated_at = NOW()
                    WHERE pr_user_id = ?
                `, [user_id]);
            }

            try {
                const [updatedPwdRows] = await pool.query<RowDataPacket[]>(
                    'SELECT pr_password_hash, pr_phone FROM pr_users WHERE pr_user_id = ? LIMIT 1',
                    [user_id]
                );
                const updatedHash = updatedPwdRows?.[0]?.pr_password_hash;
                if (updatedHash) {
                    await syncUserPasswordToCeleris(
                        targetUser.pr_username,
                        updatedHash,
                        updatedPwdRows?.[0]?.pr_phone || targetUser.pr_phone || undefined,
                        targetUser.pr_company_id || undefined,
                        getActiveTenantDatabase() || process.env.DB_NAME || undefined
                    );
                }
            } catch (syncErr) {
                console.warn('[Users PUT] Non-fatal Master DB password sync notice:', syncErr);
            }

            return NextResponse.json({ success: true, message: 'Password update approved successfully!' });
        }

        // 2. Password rejection
        if (reject_password) {
            if (hasPendingPassword) {
                await pool.query(`
                    UPDATE pr_users 
                    SET pr_pending_password_hash = NULL,
                        pr_pending_plain_password = NULL,
                        pr_password_update_status = 'REJECTED',
                        pr_updated_at = NOW()
                    WHERE pr_user_id = ?
                `, [user_id]);
            }
            return NextResponse.json({ success: true, message: 'Password update request declined.' });
        }

        // 3. Role / Password updates from Save Role
        if (role) {
            await pool.query('UPDATE pr_users SET pr_role = ?, pr_updated_at = NOW() WHERE pr_user_id = ?', [role, user_id]);
            try {
                const [oldUserPerms]: any = await pool.query('SELECT * FROM pr_user_permissions WHERE user_id = ?', [user_id]);
                await pool.query('DELETE FROM pr_user_permissions WHERE user_id = ?', [user_id]);
                if (Array.isArray(oldUserPerms) && oldUserPerms.length > 0) {
                    await logActivity(
                        targetUser.pr_company_id,
                        'User Permissions',
                        'pr_user_permissions',
                        user_id,
                        'DELETE',
                        { user_id, permissions: oldUserPerms },
                        null,
                        caller?.userId || caller?.username || 'SYSTEM',
                        targetUser.pr_employee_id || null,
                        'pr_user_permissions_activity_logs'
                    );
                }
            } catch {}
        }
        if (password) {
            const hashedPassword = hashPassword(password);
            await pool.query('UPDATE pr_users SET pr_password_hash = ?, pr_updated_at = NOW() WHERE pr_user_id = ?', [hashedPassword, user_id]);
            if (hasPlainPassword) {
                try {
                    await pool.query('UPDATE pr_users SET pr_plain_password = ? WHERE pr_user_id = ?', [password, user_id]);
                } catch {}
            }
        }

        // 4. Account activation / deactivation
        if (is_active !== undefined) {
            const activeVal = is_active ? 1 : 0;
            const newAccountStatus = activeVal === 1 ? 'ACTIVE' : 'DEACTIVATED';
            await pool.query('UPDATE pr_users SET pr_is_active = ?, pr_account_status = ?, pr_updated_at = NOW() WHERE pr_user_id = ?', [activeVal, newAccountStatus, user_id]);
            return NextResponse.json({
                success: true,
                message: activeVal === 1 ? 'User account approved and activated successfully' : 'User account has been deactivated'
            });
        }

        if (account_status) {
            await pool.query('UPDATE pr_users SET pr_account_status = ?, pr_updated_at = NOW() WHERE pr_user_id = ?', [String(account_status).toUpperCase(), user_id]);
        }

        return NextResponse.json({ success: true, message: 'User updated successfully' });
    } catch (error: any) {
        console.error('Error updating user:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    }
}
