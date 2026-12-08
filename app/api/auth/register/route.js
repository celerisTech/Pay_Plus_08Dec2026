import { NextResponse } from 'next/server';
import { executeQuery } from '../../utils/db';
import { hashPassword } from '../../utils/bcrypt';
import { logActivity } from '@/lib/activity-logger';

/**
 * POST /api/auth/register
 * Register a manual user for an existing employee
 */
export async function POST(request) {
    try {
        const body = await request.json();
        const { username, email, phone, employee_id, role } = body;

        if (!username || !employee_id || !phone || !role || !String(role).trim()) {
            return NextResponse.json({ success: false, message: 'Missing required fields. Username, employee ID, mobile number, and role are required.' }, { status: 400 });
        }

        const cleanPhone = String(phone || '').replace(/\D/g, '');
        if (cleanPhone.length !== 10) {
            return NextResponse.json({ success: false, message: 'Mobile number must be numeric and exactly 10 digits.' }, { status: 400 });
        }

        // Check if request is from mobile and enforce MOBILE_ACCESS & MOBILE_REGISTRATION permissions
        const clientTypeHeader = (request.headers.get('x-client-type') || '').toLowerCase();
        const userAgent = (request.headers.get('user-agent') || '').toLowerCase();
        const isMobileClient = clientTypeHeader === 'mobile' 
            || body.clientType === 'mobile' 
            || userAgent.includes('okhttp') 
            || userAgent.includes('expo') 
            || userAgent.includes('react-native');

        if (isMobileClient) {
            const targetRole = String(role).trim().toUpperCase();
            const checks = await executeQuery(`
                SELECT pm.pr_module_code, MAX(COALESCE(rp.pr_can_view, 0)) as can_view
                FROM pr_module_master pm
                LEFT JOIN pr_role_permission rp 
                    ON (pm.pr_module_id = rp.pr_module_id OR pm.pr_module_id = rp.pr_permission_id)
                   AND (UPPER(rp.pr_role_name) = UPPER(?) OR rp.role_id = (SELECT id FROM roles WHERE UPPER(name) = UPPER(?) LIMIT 1))
                WHERE pm.pr_module_code IN ('MOBILE_ACCESS', 'MOBILE_REGISTRATION')
                GROUP BY pm.pr_module_code
            `, [targetRole, targetRole]);

            const accessRow = checks.find(c => c.pr_module_code === 'MOBILE_ACCESS');
            const regRow = checks.find(c => c.pr_module_code === 'MOBILE_REGISTRATION');

            const isMobileAccessAllowed = accessRow ? Number(accessRow.can_view) === 1 : false;
            const isSelfRegAllowed = regRow ? Number(regRow.can_view) === 1 : false;

            if (!isMobileAccessAllowed) {
                return NextResponse.json({
                    success: false,
                    mobileAccessDisabled: true,
                    message: 'Mobile access has been disabled by your administrator. Please contact HR or your administrator.'
                }, { status: 403 });
            }

            if (!isSelfRegAllowed) {
                return NextResponse.json({
                    success: false,
                    registrationDisabled: true,
                    message: 'Mobile application account creation is currently disabled. Please contact your administrator.'
                }, { status: 403 });
            }
        }

        // 1. Resolve and verify employee from pr_employee_master
        let resolvedEmployeeId = employee_id;
        let resolvedEmail = email;
        let resolvedPhone = phone;
        let resolvedDepartmentId = null;
        let resolvedCompanyId = null;

        const cleanEmpId = String(employee_id || '').trim();
        const empRows = await executeQuery(`
            SELECT id, pr_employee_id, pr_employee_code, pr_company_id, pr_first_name, pr_last_name, pr_email, pr_phone, pr_department_id, pr_employment_status, pr_is_active
            FROM pr_employee_master
            WHERE id = ? OR pr_employee_id = ? OR LOWER(TRIM(pr_employee_code)) = LOWER(?)
            LIMIT 1
        `, [cleanEmpId, cleanEmpId, cleanEmpId]);

        if (!empRows || empRows.length === 0) {
            return NextResponse.json({
                success: false,
                message: `Employee "${employee_id}" does not exist in company employee records. Only registered employees can create an account. Please contact your HR/Administrator.`
            }, { status: 400 });
        }

        const employeeRecord = empRows[0];

        // 2. Verify that the employee is currently active in the company
        const isEmpActive = (Number(employeeRecord.pr_is_active) === 1 || employeeRecord.pr_is_active === true)
            && (employeeRecord.pr_employment_status ? employeeRecord.pr_employment_status.toUpperCase() === 'ACTIVE' : true);

        if (!isEmpActive) {
            return NextResponse.json({
                success: false,
                message: `Employee "${employee_id}" is currently inactive or not in active company employment. Please contact HR.`
            }, { status: 400 });
        }

        // Verify company match if company_id is provided in request
        if (body.company_id && employeeRecord.pr_company_id && parseInt(body.company_id) !== parseInt(employeeRecord.pr_company_id)) {
            return NextResponse.json({
                success: false,
                message: 'This employee is not registered under the selected company.'
            }, { status: 400 });
        }

        if (!employeeRecord.pr_company_id) {
            return NextResponse.json({
                success: false,
                message: 'Employee company assignment is missing. Please contact your administrator.'
            }, { status: 400 });
        }

        resolvedEmployeeId = employeeRecord.pr_employee_id || employeeRecord.id;
        resolvedCompanyId = employeeRecord.pr_company_id;
        if (!resolvedEmail && employeeRecord.pr_email) resolvedEmail = employeeRecord.pr_email;
        if (!resolvedPhone && employeeRecord.pr_phone) resolvedPhone = employeeRecord.pr_phone;
        resolvedDepartmentId = employeeRecord.pr_department_id || null;

        // 3. Check if user already exists
        const existing = await executeQuery(
            'SELECT * FROM pr_users WHERE LOWER(pr_username) = LOWER(?) OR pr_employee_id = ?',
            [username.trim(), resolvedEmployeeId]
        );
        if (existing.length > 0) {
            return NextResponse.json({
                success: false,
                message: 'A user account already exists for this employee. Please sign in or use Forgot Password.'
            }, { status: 400 });
        }

        // 2. Create user record
        // If created by Desktop Admin directly (isAdminCreated === true), approve immediately.
        // If self-registered (e.g. from mobile), set pr_is_active = 0 (Pending Admin Approval).
        const isAdminCreated = Boolean(body.isAdminCreated);
        const isActive = isAdminCreated ? 1 : 0;

        let passwordHash = '';
        let plainPassword = null;
        let isSetupNeeded = 1;
        if (body.password && body.password.trim()) {
            plainPassword = body.password.trim();
            if (plainPassword.length < 6) {
                return NextResponse.json({ success: false, message: 'Password must contain at least 6 digits.' }, { status: 400 });
            }
            passwordHash = hashPassword(plainPassword);
            isSetupNeeded = 0;
        }

        // Ensure columns exist (checked once in memory)
        if (!globalThis._prUsersRegisterSchemaEnsured) {
            try {
                const pwCols = await executeQuery("SHOW COLUMNS FROM pr_users LIKE 'pr_plain_password'");
                if (!pwCols || pwCols.length === 0) {
                    await executeQuery("ALTER TABLE pr_users ADD COLUMN pr_plain_password VARCHAR(255) NULL AFTER pr_password_hash");
                }
                const statusCols = await executeQuery("SHOW COLUMNS FROM pr_users LIKE 'pr_account_status'");
                if (!statusCols || statusCols.length === 0) {
                    await executeQuery("ALTER TABLE pr_users ADD COLUMN pr_account_status VARCHAR(50) DEFAULT NULL AFTER pr_is_active");
                }
                globalThis._prUsersRegisterSchemaEnsured = true;
            } catch (_) {
                globalThis._prUsersRegisterSchemaEnsured = true;
            }
        }

        const initialAccountStatus = isAdminCreated ? 'ACTIVE' : 'PENDING';

        const result = await executeQuery(`
            INSERT INTO pr_users (
                pr_company_id,
                pr_username, 
                pr_password_hash, 
                pr_plain_password,
                pr_email, 
                pr_phone,
                pr_employee_id, 
                pr_department_id,
                pr_role, 
                pr_is_active,
                pr_account_status,
                pr_is_setup_needed
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [resolvedCompanyId, username.trim(), passwordHash, plainPassword, resolvedEmail || null, resolvedPhone || null, resolvedEmployeeId, resolvedDepartmentId, String(role).trim(), isActive, initialAccountStatus, isSetupNeeded]);

        await logActivity(
            resolvedCompanyId ? Number(resolvedCompanyId) : null,
            'User Registration',
            'pr_users',
            result.insertId,
            'INSERT',
            null,
            {
                pr_user_id: result.insertId,
                pr_company_id: resolvedCompanyId,
                pr_username: username.trim(),
                pr_email: resolvedEmail || null,
                pr_phone: resolvedPhone || null,
                pr_employee_id: resolvedEmployeeId,
                pr_department_id: resolvedDepartmentId,
                pr_role: String(role).trim(),
                pr_is_active: isActive,
                pr_account_status: initialAccountStatus
            },
            username.trim(),
            resolvedEmployeeId ? Number(resolvedEmployeeId) : null,
            'pr_users_activity_logs'
        );

        const res = NextResponse.json({
            success: true,
            pendingApproval: !isAdminCreated,
            message: isAdminCreated 
                ? 'User account initialized successfully. First-time setup required on login.' 
                : 'User account registered successfully! Your account is pending administrator approval in the desktop application.',
            data: { userId: result.insertId }
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error) {
        console.error('Registration error:', error);
        const res = NextResponse.json({ success: false, message: 'Failed to initialize user', error: error?.message }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}
