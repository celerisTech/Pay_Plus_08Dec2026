import { NextResponse } from 'next/server';
import pool from '@/lib/db';
import { verifyAuth, checkPermission } from '../../utils/auth';
import { logActivityBatch, ActivityLogBatchItem } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }
    if (!(await checkPermission(user, 'LEAVE_ENTITLEMENT', 'create'))) {
        return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
    }
    const connection = await pool.getConnection();

    try {
        const data = await request.json();
        const { pr_employee_id, pr_year } = data;

        if (!pr_employee_id || !pr_year) {
            return NextResponse.json(
                { success: false, message: 'Employee ID and Year are required' },
                { status: 400 }
            );
        }

        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

        // 1. Fetch previous year entitlements (assuming 2025 as base for now)
        let [entitlementsToCopy]: any = await connection.query(
            `SELECT e.pr_leave_type_id, e.pr_total_allocated, e.pr_company_id 
             FROM pr_employee_leave_entitlement e
             JOIN pr_leave_type_master l ON e.pr_leave_type_id = l.pr_leave_type_id
             WHERE e.pr_employee_id = ? AND e.pr_year = ? AND l.pr_is_active = 1`,
            [pr_employee_id, pr_year - 1]
        );

        if (entitlementsToCopy.length === 0) {
            console.log(`No entitlements found for year ${pr_year - 1}, falling back to defaults from leave type master.`);
            // Fallback: Fetch all active leave types for the company of the employee
            [entitlementsToCopy] = await connection.query(
                `SELECT lt.pr_leave_type_id, lt.pr_max_per_year as pr_total_allocated, em.pr_company_id 
                 FROM pr_leave_type_master lt
                 JOIN pr_employee_master em ON em.pr_company_id = lt.pr_company_id
                 WHERE em.id = ? AND lt.pr_is_active = 1`,
                [pr_employee_id]
            );
        }

        if (entitlementsToCopy.length === 0) {
            const res = NextResponse.json(
                { success: false, message: `No leave types or previous entitlements found for year ${pr_year}. Please configure leave types first.` },
                { status: 400 }
            );
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }

        await connection.beginTransaction();
        const pendingEntLogs: ActivityLogBatchItem[] = [];
        const actorId = user?.userId ? String(user.userId) : (user?.username || 'SYSTEM');

        for (const item of entitlementsToCopy) {
            const insertQuery = `
                INSERT INTO pr_employee_leave_entitlement (
                    pr_employee_id, pr_company_id, pr_leave_type_id, pr_year, pr_total_allocated, pr_used, pr_balance, pr_created_at, pr_created_by
                ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, 'SYSTEM')
                ON CONFLICT(pr_employee_id, pr_leave_type_id, pr_year) DO UPDATE SET 
                    pr_total_allocated = excluded.pr_total_allocated, 
                    pr_balance = excluded.pr_balance,
                    pr_updated_at = NOW()
            `;
            const [insRes]: any = await connection.query(insertQuery, [
                pr_employee_id,
                item.pr_company_id,
                item.pr_leave_type_id,
                pr_year,
                item.pr_total_allocated,
                item.pr_total_allocated,
                now
            ]);
            pendingEntLogs.push({
                companyId: item.pr_company_id ? Number(item.pr_company_id) : null,
                moduleName: 'Leave Entitlement',
                tableName: 'pr_employee_leave_entitlement',
                recordId: insRes?.insertId || `${pr_employee_id}_${item.pr_leave_type_id}_${pr_year}`,
                actionType: 'INSERT',
                oldData: null,
                newData: { pr_employee_id, pr_company_id: item.pr_company_id, pr_leave_type_id: item.pr_leave_type_id, pr_year, pr_total_allocated: item.pr_total_allocated, pr_used: 0, pr_balance: item.pr_total_allocated },
                changedBy: actorId,
                employeeId: Number(pr_employee_id) || null,
                logTableName: 'pr_employee_leave_entitlement_activity_logs'
            });
        }

        await connection.commit();
        if (pendingEntLogs.length > 0) {
            await logActivityBatch(pendingEntLogs);
        }

        const res = NextResponse.json({
            success: true,
            message: `Successfully initialized ${pr_year} entitlements.`,
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        if (connection) await connection.rollback();
        console.error('Initialize entitlements error:', error);
        const res = NextResponse.json(
            { success: false, message: error.message },
            { status: 500 }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } finally {
        connection.release();
    }
}
