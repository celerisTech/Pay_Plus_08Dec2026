import { NextResponse } from 'next/server';
import { verifyAuth } from '../../utils/auth';
import { executeQuery } from '../../utils/db';
import { ensureRbacTables } from '../../utils/rbac';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
    const authHeader = req.headers.get('authorization');
    const authResult = verifyAuth(req);
    console.log(`[API /api/auth/permissions] AuthHeader present: ${!!authHeader}, Authenticated: ${authResult.authenticated}, Error: ${authResult.error || 'none'}`);
    
    const { authenticated, user } = authResult;
    if (!authenticated || !user) {
        return NextResponse.json({ success: false, message: 'Unauthorized access', detail: authResult.error }, { status: 401 });
    }

    try {
        await ensureRbacTables();
        const userId = user.userId || user.id || user.pr_user_id;

        // Get user role, phone numbers, and employee designation from DB
        const userRes: any = await executeQuery(`
            SELECT u.pr_role, u.pr_username, u.pr_phone, c.pr_phone as company_phone, desig.pr_designation_name
            FROM pr_users u
            LEFT JOIN pr_employee_master e ON (u.pr_employee_id = e.pr_employee_id OR u.pr_employee_id = e.id)
            LEFT JOIN pr_company_master c ON COALESCE(u.pr_company_id, e.pr_company_id) = c.pr_company_id
            LEFT JOIN pr_designation_master desig ON e.pr_designation_id = desig.pr_designation_id
            WHERE u.pr_user_id = ?
        `, [userId]);

        const normalize10 = (v: unknown) => {
            const d = String(v || '').replace(/\D/g, '');
            return d.length >= 10 ? d.slice(-10) : d;
        };
        const uPhone10 = normalize10(userRes[0]?.pr_phone || user.phone || user.mobile);
        const cPhone10 = normalize10(userRes[0]?.company_phone);

        let userRole = (userRes[0]?.pr_role || user.role || '').trim().toUpperCase();
        if (uPhone10 && cPhone10 && uPhone10 === cPhone10 && !['MANAGER', 'EMPLOYEE', 'STAFF', 'CLERK', 'HR'].includes(userRole)) {
            userRole = 'OWNER';
        }
        if (!userRole) {
            const desig = (userRes[0]?.pr_designation_name || '').toUpperCase();
            userRole = desig.includes('MANAGER') ? 'MANAGER' : 'EMPLOYEE';
        }
        const username = userRes[0]?.pr_username || user.username;

        // Fetch permissions for user's role from pr_role_permission joined with pr_module_master
        const rows: any = await executeQuery(`
            SELECT 
                pm.pr_module_code as module_code,
                pm.pr_module_name as module_name,
                MAX(COALESCE(rp.pr_can_view, 0)) as can_view,
                MAX(COALESCE(rp.pr_can_create, 0)) as can_create,
                MAX(COALESCE(rp.pr_can_edit, 0)) as can_edit,
                MAX(COALESCE(rp.pr_can_delete, 0)) as can_delete
            FROM pr_module_master pm
            LEFT JOIN pr_role_permission rp 
                ON (pm.pr_module_id = rp.pr_module_id OR pm.pr_module_id = rp.pr_permission_id)
               AND (UPPER(rp.pr_role_name) = UPPER(?) OR rp.role_id = (SELECT id FROM roles WHERE UPPER(name) = UPPER(?) LIMIT 1))
            GROUP BY pm.pr_module_code, pm.pr_module_name
            ORDER BY pm.pr_module_code
        `, [userRole, userRole]);

        // Build structured permission map
        const permissionsMap: Record<string, { view: boolean; create: boolean; edit: boolean; delete: boolean }> = {};

        // On mobile permissions API, do NOT bypass Role Management for OWNER:
        // Owner receives the exact permissions configured for the OWNER role in Desktop Role Management.
        const isFullBypass = false;

        if (Array.isArray(rows)) {
            rows.forEach((r: any) => {
                const mod = (r.module_code || '').toUpperCase();
                permissionsMap[mod] = {
                    view: isFullBypass || r.can_view === 1,
                    create: isFullBypass || r.can_create === 1,
                    edit: isFullBypass || r.can_edit === 1,
                    delete: isFullBypass || r.can_delete === 1,
                };
            });
        }

        // Fetch permissions for EMPLOYEE role from desktop configuration (used for Employee self-service & Manager Personal view)
        const empRows: any = await executeQuery(`
            SELECT 
                pm.pr_module_code as module_code,
                pm.pr_module_name as module_name,
                MAX(COALESCE(rp.pr_can_view, 0)) as can_view,
                MAX(COALESCE(rp.pr_can_create, 0)) as can_create,
                MAX(COALESCE(rp.pr_can_edit, 0)) as can_edit,
                MAX(COALESCE(rp.pr_can_delete, 0)) as can_delete
            FROM pr_module_master pm
            LEFT JOIN pr_role_permission rp 
                ON (pm.pr_module_id = rp.pr_module_id OR pm.pr_module_id = rp.pr_permission_id)
               AND (UPPER(rp.pr_role_name) = 'EMPLOYEE' OR rp.role_id = (SELECT id FROM roles WHERE UPPER(name) = 'EMPLOYEE' LIMIT 1))
            GROUP BY pm.pr_module_code, pm.pr_module_name
            ORDER BY pm.pr_module_code
        `);

        const employeePermissionsMap: Record<string, { view: boolean; create: boolean; edit: boolean; delete: boolean }> = {};
        if (Array.isArray(empRows)) {
            empRows.forEach((r: any) => {
                const mod = (r.module_code || '').toUpperCase();
                employeePermissionsMap[mod] = {
                    view: r.can_view === 1,
                    create: r.can_create === 1,
                    edit: r.can_edit === 1,
                    delete: r.can_delete === 1,
                };
            });
        }

        // Check if there are user-level permission overrides in pr_user_permissions (configured from User Management)
        try {
            const userPermRows: any = await executeQuery(`
                SELECT module_code, can_view, can_create, can_edit, can_delete
                FROM pr_user_permissions
                WHERE user_id = ?
            `, [userId]);

            if (Array.isArray(userPermRows) && userPermRows.length > 0) {
                userPermRows.forEach((up: any) => {
                    const mod = (up.module_code || '').toUpperCase();
                    if (mod) {
                        const permObj = {
                            view: isFullBypass || up.can_view === 1,
                            create: isFullBypass || up.can_create === 1,
                            edit: isFullBypass || up.can_edit === 1,
                            delete: isFullBypass || up.can_delete === 1,
                        };
                        permissionsMap[mod] = permObj;
                        employeePermissionsMap[mod] = permObj;
                    }
                });
            }
        } catch (uErr) {
            console.warn('[API /api/auth/permissions] Error fetching pr_user_permissions:', uErr);
        }

        // Check if request is from mobile and mobile access has been disabled
        const clientTypeHeader = (req.headers.get('x-client-type') || '').toLowerCase();
        const userAgent = (req.headers.get('user-agent') || '').toLowerCase();
        const isMobileClient = clientTypeHeader === 'mobile' 
            || userAgent.includes('okhttp') 
            || userAgent.includes('expo') 
            || userAgent.includes('react-native');

        const isOwnerMobileAllowed = userRole === 'OWNER';
        const isMobileAccessDisabled = !isFullBypass && !isOwnerMobileAllowed && permissionsMap['MOBILE_ACCESS']?.view !== true;
        if (isMobileClient && isMobileAccessDisabled) {
            console.log(`[API /api/auth/permissions] Mobile access revoked for user '${username}' (Role: ${userRole})`);
            return NextResponse.json({
                success: false,
                mobileAccessDisabled: true,
                message: 'Mobile access has been disabled by your administrator. Please contact HR or your administrator.',
            }, { status: 403 });
        }

        const res = NextResponse.json({
            success: true,
            role: userRole,
            permissions: permissionsMap,
            employeePermissions: employeePermissionsMap,
            mobileAccessDisabled: isMobileAccessDisabled,
        });

        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        return res;
    } catch (e: any) {
        console.error('[Auth Permissions API Error]:', e);
        return NextResponse.json({ success: false, message: e.message }, { status: 500 });
    }
}
