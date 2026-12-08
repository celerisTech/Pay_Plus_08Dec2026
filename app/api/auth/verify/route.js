import { NextResponse } from 'next/server';
import { verifyAuth, clearPermissionCache } from '../../utils/auth';
import { executeQuery } from '../../utils/db';
import { cleanupRemovedModules } from '../../utils/rbac';

/**
 * GET /api/auth/verify
 * Verify if user is authenticated and return user info with permissions
 */
export async function GET(request) {
    try {
        const { authenticated, user, error } = verifyAuth(request);

        if (!authenticated) {
            const res = NextResponse.json(
                { success: false, authenticated: false, error },
                { status: 401 }
            );
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }

        // Verify that the user account is still active in pr_users and device access is permitted
        let freshRole = user?.role || null;
        if (user?.userId) {
            try {
                const userStatus = await executeQuery('SELECT pr_is_active, pr_account_status, pr_device_access, pr_role FROM pr_users WHERE pr_user_id = ? LIMIT 1', [user.userId]);
                if (userStatus && userStatus.length > 0) {
                    if (userStatus[0].pr_role && (user?.role || '').toUpperCase() !== 'OWNER') {
                        freshRole = userStatus[0].pr_role;
                    }
                    if (Number(userStatus[0].pr_is_active) === 0) {
                        const isDeactivated = userStatus[0].pr_account_status === 'DEACTIVATED';
                        const res = NextResponse.json(
                            { 
                                success: false, 
                                authenticated: false, 
                                deactivated: isDeactivated,
                                error: isDeactivated ? 'Your account has been deactivated.' : 'Your account is pending administrator approval.'
                            },
                            { status: 401 }
                        );
                        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                        res.headers.set('Pragma', 'no-cache');
                        res.headers.set('Expires', '0');
                        return res;
                    }

                    // Enforce device access on verify
                    const clientTypeHeader = (request.headers.get('x-client-type') || '').toLowerCase();
                    const userAgent = (request.headers.get('user-agent') || '').toLowerCase();
                    const isMobileClient = clientTypeHeader === 'mobile' 
                        || userAgent.includes('okhttp') 
                        || userAgent.includes('expo') 
                        || userAgent.includes('react-native');

                    if (userStatus[0].pr_device_access !== undefined && userStatus[0].pr_device_access !== null) {
                        const rawDev = String(userStatus[0].pr_device_access).trim().toUpperCase();
                        const allowed = rawDev ? rawDev.split(',').map(s => s.trim()).filter(Boolean) : [];
                        if (isMobileClient && !allowed.includes('MOBILE')) {
                            const res = NextResponse.json(
                                {
                                    success: false,
                                    authenticated: false,
                                    mobileAccessDisabled: true,
                                    deviceAccessBlocked: true,
                                    error: 'Mobile access has been disabled for your account.'
                                },
                                { status: 403 }
                            );
                            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                            return res;
                        }
                        if (!isMobileClient && !allowed.includes('DESKTOP')) {
                            const res = NextResponse.json(
                                {
                                    success: false,
                                    authenticated: false,
                                    desktopAccessDisabled: true,
                                    deviceAccessBlocked: true,
                                    error: 'Desktop access has been disabled for your account.'
                                },
                                { status: 403 }
                            );
                            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                            return res;
                        }
                    }
                }
            } catch (_) {}
        }

        if (!globalThis._enquiryReportsPermSeededV7) {
            globalThis._enquiryReportsPermSeededV7 = true;
            (async () => {
                try {
                    const check = await executeQuery("SELECT 1 FROM pr_module_master WHERE pr_module_code = 'SPLIT_AMOUNT' LIMIT 1");
                    if (Array.isArray(check) && check.length > 0) {
                        return;
                    }
                    const seedModules = [
                        ['SALARY_STRUCTURE', 'Salary Structure'],
                        ['OVERTIME_HOURS', 'OT Entry'],
                        ['DRIVER_TRIPS', 'Driver Trips'],
                        ['MESS_WHATSAPP', 'Mess Whatsapp Alert'],
                        ['ADVANCE_DEDUCTION', 'Advance & Deduction'],
                        ['CALCULATE_PAYROLL', 'Calculate Monthly'],
                        ['CALCULATE_WEEKLY', 'Calculate Weekly'],
                        ['CONSOLIDATED_SALARY_SLIP', 'Consolidated Slips'],
                        ['OT_AMOUNT', 'OT Report'],
                        ['SPLIT_AMOUNT', 'Split Amount'],
                    ];
                    for (const [code, name] of seedModules) {
                        await executeQuery(`
                            INSERT INTO pr_module_master (pr_module_code, pr_module_name, pr_is_active)
                            SELECT ?, ?, 1
                            FROM DUAL
                            WHERE NOT EXISTS (SELECT 1 FROM pr_module_master WHERE pr_module_code = ?)
                        `, [code, name, code]);
                    }
                    for (const [srcCode, tgtCode] of [
                        ['ATTENDANCE', 'OVERTIME_HOURS'],
                        ['PAYROLL', 'CALCULATE_PAYROLL'],
                        ['PAYROLL', 'CALCULATE_WEEKLY'],
                    ]) {
                        await executeQuery(`
                            INSERT INTO pr_role_permission (
                                role_id, pr_role_name, pr_permission_id, pr_module_id,
                                pr_can_view, pr_can_create, pr_can_edit, pr_can_delete
                            )
                            SELECT rp.role_id, rp.pr_role_name, tgt.pr_module_id, tgt.pr_module_id,
                                   rp.pr_can_view, rp.pr_can_create, rp.pr_can_edit, rp.pr_can_delete
                            FROM pr_role_permission rp
                            JOIN pr_module_master src ON src.pr_module_code = ?
                                AND COALESCE(rp.pr_permission_id, rp.pr_module_id) = src.pr_module_id
                            JOIN pr_module_master tgt ON tgt.pr_module_code = ?
                            WHERE NOT EXISTS (
                                SELECT 1 FROM pr_role_permission existing_rp
                                WHERE UPPER(existing_rp.pr_role_name) = UPPER(rp.pr_role_name)
                                  AND COALESCE(existing_rp.pr_permission_id, existing_rp.pr_module_id) = tgt.pr_module_id
                            )
                        `, [srcCode, tgtCode]);
                    }
                    await cleanupRemovedModules(['PERMISSION_REPORT', 'SHIFT_DETAILS', 'DEVICE_SETUP']);
                    clearPermissionCache();
                } catch (e) {
                    globalThis._enquiryReportsPermSeededV7 = false;
                }
            })();
        }

        // Fetch granular permissions for the user (role permissions + per-user custom overrides)
        let permissions = [];
        try {
            const [rolePerms, customPerms] = await Promise.all([
                executeQuery(`
                    SELECT 
                        pm.pr_module_code as module,
                        MAX(rp.pr_can_view) as can_view,
                        MAX(rp.pr_can_create) as can_create,
                        MAX(rp.pr_can_edit) as can_edit,
                        MAX(rp.pr_can_delete) as can_delete
                    FROM pr_role_permission rp
                    JOIN pr_module_master pm ON (rp.pr_module_id = pm.pr_module_id OR rp.pr_permission_id = pm.pr_module_id)
                    WHERE (
                        UPPER(rp.pr_role_name) IN (
                            SELECT UPPER(r.name) 
                            FROM user_roles ur
                            JOIN roles r ON ur.role_id = r.id
                            WHERE ur.user_id = ?
                            UNION
                            SELECT UPPER(pr_role) FROM pr_users WHERE pr_user_id = ?
                        )
                        OR rp.role_id IN (
                            SELECT ur.role_id FROM user_roles ur WHERE ur.user_id = ?
                        )
                    )
                    GROUP BY pm.pr_module_code
                `, [user.userId, user.userId, user.userId]),
                executeQuery(`
                    SELECT 
                        module_code as module,
                        can_view,
                        can_create,
                        can_edit,
                        can_delete
                    FROM pr_user_permissions
                    WHERE user_id = ?
                `, [user.userId]).catch(() => [])
            ]);

            const permMap = new Map();
            if (Array.isArray(rolePerms)) {
                for (const rp of rolePerms) {
                    if (rp?.module) {
                        permMap.set(String(rp.module).toUpperCase(), rp);
                    }
                }
            }
            if (Array.isArray(customPerms)) {
                for (const cp of customPerms) {
                    if (cp?.module) {
                        permMap.set(String(cp.module).toUpperCase(), cp);
                    }
                }
            }
            permissions = Array.from(permMap.values());
        } catch (permError) {
            console.warn('[API/Verify] Primary permission query notice:', permError.message);
            try {
                permissions = await executeQuery(`
                    SELECT 
                        pm.pr_module_code as module,
                        MAX(rp.pr_can_view) as can_view,
                        MAX(rp.pr_can_create) as can_create,
                        MAX(rp.pr_can_edit) as can_edit,
                        MAX(rp.pr_can_delete) as can_delete
                    FROM pr_role_permission rp
                    JOIN pr_module_master pm ON rp.pr_permission_id = pm.pr_module_id
                    WHERE rp.pr_role_name IN (
                        SELECT r.name 
                        FROM user_roles ur
                        JOIN roles r ON ur.role_id = r.id
                        WHERE ur.user_id = ?
                        UNION
                        SELECT pr_role FROM pr_users WHERE pr_user_id = ?
                    )
                    GROUP BY pm.pr_module_code
                `, [user.userId, user.userId]);
            } catch (fallbackError) {
                console.error('[API/Verify] Permission query fallback error:', fallbackError.message);
                permissions = [];
            }
        }

        const res = NextResponse.json({
            success: true,
            authenticated: true,
            data: {
                user: {
                    role: freshRole,
                    fullName: user.fullName || user.username || 'System User',
                    username: user.username || null,
                    userId: user.userId || null,
                    departmentId: user.departmentId || null,
                    employeeId: user.employeeId || null,
                    companyId: user.companyId || null,
                    permissions: permissions || []
                }
            }
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error) {
        console.error('Verify error:', error);
        const res = NextResponse.json(
            { success: false, authenticated: false, error: 'Verification failed' },
            { status: 500 }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}
