import { NextResponse } from 'next/server';
import { executeQuery } from '../utils/db';
import { ensureRbacTables, cleanupRemovedModules } from '../utils/rbac';
import { clearPermissionCache, verifyAuth, checkPermission } from '../utils/auth';
import { enterDatabaseContext, resolveActiveCompanyId } from '@/lib/db';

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
        const { user } = verifyAuth(req);
        await ensureRbacTables();
        const seedCompanyId = await resolveActiveCompanyId(user?.companyId);

        // Ensure all system modules exist in pr_module_master once per process
        if (!(globalThis as any)._permissionsModulesEnsuredV16) {
            const missingModules = [
                ['SALARY_STRUCTURE', 'Salary Structure'],
                ['IMPORT', 'Master Setup'],
                ['BIOMETRIC', 'Bio-metric Sync'],
                ['MANUAL_ATTENDANCE', 'Attendance Manual Entry'],
                ['SHIFT_ASSIGNMENT', 'Shift Change / Assignment'],
                ['SHIFT_TRANSFER', 'Shift Transfer'],
                ['OVERTIME_HOURS', 'OT Entry'],
                ['ADVANCE_DEDUCTION', 'Advance & Deduction'],
                ['LEAVE_APPLY', 'Leave Apply'],
                ['EMPLOYEE_LEAVE_ALLOCATION', 'Leave Allocation'],
                ['LEAVE_REQUEST', 'Leave Approval'],
                ['MY_LEAVE', 'Personal Leave (My Leave)'],
                ['MESS_WHATSAPP', 'Mess Whatsapp Alert'],
                ['TRANSFER_EMPLOYEE', 'Employee Transfers'],
                ['PERMISSIONS', 'Permission Management'],
                ['DRIVER_TRIPS', 'Driver Trips'],
                ['PAYROLL', 'Payroll Dashboard'],
                ['SALARY_CALCULATION', 'Salary Calculation'],
                ['CALCULATE_PAYROLL', 'Calculate Monthly'],
                ['CALCULATE_WEEKLY', 'Calculate Weekly'],
                ['CALCULATE_DAILY', 'Calculate Daily'],
                ['CALCULATE_HOURLY', 'Calculate Hourly'],
                ['CONSOLIDATED_SALARY_SLIP', 'Consolidated Slips'],
                ['OT_AMOUNT', 'OT Report'],
                ['OT_RULES', 'OT Rule'],
                ['ITD', 'Income Tax Declarations'],
                ['TDS_REPORT', 'TDS Report'],
                ['ADVANCE_REPORT', 'Advance Report'],
                ['PF_REPORT', 'PF Report'],
                ['SPLIT_AMOUNT', 'Split Amount'],
                ['TRANSFER_HISTORY', 'Transfer History'],
                ['DEPARTMENT_HISTORY', 'Department History'],
                ['ATTENDANCE_RECORDS', 'Attendance Records & Reports'],
                ['LICENSE', 'Company License'],
                ['RULES', 'Late Penalty Rule'],
                ['BACKUP_RESTORE', 'Backup and Restore'],
                ['LEAVE_ALLOCATION', 'Holidays'],
                ['ROLE_PERMISSION', 'Role Management'],
                ['USER_MANAGEMENT', 'User Management'],
                ['MOBILE_ACCESS', 'Allow Employee Mobile Access'],
                ['MOBILE_REGISTRATION', 'Allow Mobile App Account Creation'],
            ];

            for (const [code, name] of missingModules) {
                try {
                    await executeQuery(`
                        INSERT INTO pr_module_master (pr_module_code, pr_module_name, pr_is_active, pr_company_id) 
                        SELECT ?, ?, 1, ? 
                        FROM DUAL 
                        WHERE NOT EXISTS (SELECT 1 FROM pr_module_master WHERE pr_module_code = ?)
                    `, [code, name, seedCompanyId, code]);
                } catch {
                    try {
                        await executeQuery(`
                            INSERT INTO pr_module_master (pr_module_code, pr_module_name, pr_is_active) 
                            SELECT ?, ?, 1 
                            FROM DUAL 
                            WHERE NOT EXISTS (SELECT 1 FROM pr_module_master WHERE pr_module_code = ?)
                        `, [code, name, code]);
                    } catch {}
                }
            }

            // Copy role permissions once for newly separated modules (preserves existing role access)
            const copyFullPairs = [
                ['ATTENDANCE', 'MANUAL_ATTENDANCE'],
                ['ATTENDANCE', 'ATTENDANCE_RECORDS'],
                ['ATTENDANCE', 'OVERTIME_HOURS'],
                ['PAYROLL', 'CALCULATE_PAYROLL'],
                ['PAYROLL', 'CALCULATE_WEEKLY'],
                ['CALCULATE_PAYROLL', 'SALARY_CALCULATION'],
                ['CALCULATE_PAYROLL', 'CALCULATE_DAILY'],
                ['CALCULATE_PAYROLL', 'CALCULATE_HOURLY'],
                ['REPORTS', 'PF_REPORT'],
                ['REPORTS', 'TDS_REPORT'],
                ['PAYROLL', 'ITD'],
                ['RULES', 'OT_RULES'],
                ['LEAVE_APPLY', 'EMPLOYEE_LEAVE_ALLOCATION'],
                ['ADVANCE_DEDUCTION', 'ADVANCE_REPORT'],
            ];
            for (const [srcCode, targetCode] of copyFullPairs) {
                try {
                    await executeQuery(`
                        INSERT INTO pr_role_permission (
                            role_id, pr_role_name, pr_permission_id, pr_module_id,
                            pr_can_view, pr_can_create, pr_can_edit, pr_can_delete, pr_company_id
                        )
                        SELECT rp.role_id, rp.pr_role_name, tgt.pr_module_id, tgt.pr_module_id,
                               rp.pr_can_view, rp.pr_can_create, rp.pr_can_edit, rp.pr_can_delete, COALESCE(NULLIF(rp.pr_company_id, 0), ?)
                        FROM pr_role_permission rp
                        JOIN pr_module_master src ON src.pr_module_code = ?
                            AND COALESCE(rp.pr_permission_id, rp.pr_module_id) = src.pr_module_id
                        JOIN pr_module_master tgt ON tgt.pr_module_code = ?
                        WHERE NOT EXISTS (
                            SELECT 1 FROM pr_role_permission existing_rp
                            WHERE UPPER(existing_rp.pr_role_name) = UPPER(rp.pr_role_name)
                              AND COALESCE(existing_rp.pr_permission_id, existing_rp.pr_module_id) = tgt.pr_module_id
                        )
                    `, [seedCompanyId, srcCode, targetCode]);
                } catch {
                    try {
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
                        `, [srcCode, targetCode]);
                    } catch {}
                }
            }

            // Clean up removed modules if previously seeded
            await cleanupRemovedModules([
                'ADD_EMPLOYEE',
                'LEAVE_ENTITLEMENT',
                'INCENTIVE',
                'ATTENDANCE',
                'OT_MANAGEMENT',
                'PERMISSION_REPORT',
                'SHIFT_DETAILS',
                'DEVICE_SETUP',
                'LEAVE',
                'TRIP',
                'MACHINE_MASTER',
                'MACHINE_ASSIGNMENT',
                'PRODUCT_MASTER',
                'STOCK_MANAGEMENT',
                'PRODUCTION_ENTRY',
                'QA_REVIEW',
                'RETURNS_ENTRY',
                'SALES_ENTRY',
            ]);
            clearPermissionCache();

            (globalThis as any)._permissionsModulesEnsuredV16 = true;
        }

        const rows: any = await executeQuery(`
            SELECT 
                pr_module_id as id, 
                pr_module_code as module, 
                pr_module_name as name, 
                pr_module_name as pr_permission_name 
            FROM pr_module_master 
            ORDER BY pr_module_id ASC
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
    try {
        setupTenantContext(req);
        const { authenticated, user } = verifyAuth(req);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
        }
        if (!(await checkPermission(user, 'ROLE_PERMISSION', 'create'))) {
            return NextResponse.json({ success: false, message: 'Permission Denied' }, { status: 403 });
        }
        await ensureRbacTables();
        const body = await req.json();
        const { module, name, pr_company_id, companyId: bodyCompanyId } = body || {};
        if (!module || !name) {
            return NextResponse.json({ success: false, message: 'Module and name required' }, { status: 400 });
        }

        const resolvedCompanyId = await resolveActiveCompanyId(pr_company_id || bodyCompanyId || user?.companyId);
        const upperModule = module.trim().toUpperCase();
        const trimName = name.trim();

        try {
            await executeQuery(
                'INSERT IGNORE INTO pr_module_master (pr_module_code, pr_module_name, pr_is_active, pr_company_id) VALUES (?, ?, 1, ?)',
                [upperModule, trimName, resolvedCompanyId]
            );
        } catch (e: any) {
            if (e?.code === 'ER_BAD_FIELD_ERROR' || String(e?.message || '').includes('pr_company_id')) {
                await executeQuery(
                    'INSERT IGNORE INTO pr_module_master (pr_module_code, pr_module_name, pr_is_active) VALUES (?, ?, 1)',
                    [upperModule, trimName]
                );
            } else {
                throw e;
            }
        }

        const rows: any = await executeQuery(
            'SELECT pr_module_id as id, pr_module_code as module, pr_module_name as name, pr_module_name as pr_permission_name FROM pr_module_master WHERE pr_module_code = ?',
            [upperModule]
        );

        return NextResponse.json({ success: true, data: rows[0] });
    } catch (e: any) {
        return NextResponse.json({ success: false, message: e.message }, { status: 500 });
    }
}

