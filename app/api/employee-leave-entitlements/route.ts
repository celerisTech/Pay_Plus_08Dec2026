import { NextResponse } from 'next/server';
import pool from '@/lib/db';
import { verifyAuth, checkPermission } from '../utils/auth';
import { logActivity } from '@/lib/activity-logger';
import { sqlEmployeeFullName, sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated || !user) {
        return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }

    const connection = await pool.getConnection();
    try {
        const { searchParams } = new URL(request.url);
        const reqEmpId = searchParams.get('employeeId') || searchParams.get('pr_employee_id');
        const reqCompanyId = searchParams.get('companyId') || searchParams.get('pr_company_id');
        const reqYear = Number(searchParams.get('year') || new Date().getFullYear());

        if (!reqEmpId) {
            return NextResponse.json({ success: true, data: [] });
        }

        let query = `
            SELECT
                e.pr_entitlement_id,
                e.pr_employee_id,
                em.pr_employee_code,
                COALESCE(${sqlEmployeeFullName('em')}, '') as pr_employee_name,
                e.pr_company_id,
                e.pr_leave_type_id,
                lt.pr_leave_code,
                lt.pr_leave_name,
                COALESCE(lt.pr_is_paid, 1) as pr_is_paid,
                COALESCE(lt.pr_max_per_year, 0) as pr_max_per_year,
                COALESCE(lt.pr_max_per_month, 0) as pr_max_per_month,
                COALESCE(lt.pr_carry_forward_allowed, 0) as pr_carry_forward_allowed,
                e.pr_year,
                CAST(COALESCE(e.pr_total_allocated, 0) AS DECIMAL(10,2)) as pr_total_allocated,
                CAST(COALESCE(e.pr_used, 0) AS DECIMAL(10,2)) as pr_used,
                CAST(COALESCE(e.pr_balance, 0) AS DECIMAL(10,2)) as pr_balance,
                e.pr_is_active
            FROM pr_employee_leave_entitlement e
            JOIN pr_leave_type_master lt ON e.pr_leave_type_id = lt.pr_leave_type_id
            LEFT JOIN pr_employee_master em ON ${sqlEmployeeJoinOn('e', 'em', { preference: 'business_first' })}
            WHERE e.pr_is_active = 1
              AND lt.pr_is_active = 1
              AND (e.pr_employee_id = ? OR em.id = ? OR em.pr_employee_id = ?)
              AND e.pr_year = ?
        `;
        const params: any[] = [reqEmpId, reqEmpId, reqEmpId, reqYear];

        if (reqCompanyId) {
            query += ' AND (e.pr_company_id = ? OR e.pr_company_id IS NULL OR e.pr_company_id = 0)';
            params.push(reqCompanyId);
        }

        query += ' ORDER BY lt.pr_leave_name ASC';

        const [rows]: any = await connection.query(query, params);
        return NextResponse.json({ success: true, data: rows || [] });
    } catch (error: any) {
        console.error('Fetch employee leave entitlements error:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    } finally {
        connection.release();
    }
}

export async function POST(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated || !user) {
        return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }

    const canEdit =
        (await checkPermission(user.userId, 'EMPLOYEE_LEAVE_ALLOCATION', 'edit')) ||
        (await checkPermission(user.userId, 'EMPLOYEE_LEAVE_ALLOCATION', 'create'));
    if (!canEdit) {
        return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
    }

    const connection = await pool.getConnection();
    try {
        const body = await request.json();
        const rawEmployeeId = body.employeeId ?? body.pr_employee_id;
        const year = Number(body.year ?? body.pr_year ?? new Date().getFullYear());
        const entitlements = Array.isArray(body.entitlements) ? body.entitlements : [];

        if (!rawEmployeeId) {
            return NextResponse.json({ success: false, message: 'Employee is required' }, { status: 400 });
        }

        const [empRows]: any = await connection.query(
            'SELECT id, pr_employee_id, pr_company_id FROM pr_employee_master WHERE pr_employee_id = ? OR id = ? LIMIT 1',
            [rawEmployeeId, rawEmployeeId]
        );
        if (!empRows || empRows.length === 0) {
            return NextResponse.json({ success: false, message: 'Employee not found' }, { status: 404 });
        }

        const canonicalEmpId = empRows[0].pr_employee_id ?? empRows[0].id;
        const companyId = Number(body.companyId ?? body.pr_company_id ?? empRows[0].pr_company_id);

        await connection.beginTransaction();

        const keepLeaveTypeIds = entitlements
            .map((item: any) => Number(item.pr_leave_type_id))
            .filter((id: number) => Number.isFinite(id) && id > 0);

        if (keepLeaveTypeIds.length > 0) {
            const placeholders = keepLeaveTypeIds.map(() => '?').join(',');
            await connection.query(
                `UPDATE pr_employee_leave_entitlement
                 SET pr_is_active = 0, pr_updated_by = ?
                 WHERE pr_employee_id = ? AND pr_year = ? AND pr_leave_type_id NOT IN (${placeholders})`,
                [String(user.userId || ''), canonicalEmpId, year, ...keepLeaveTypeIds]
            );
        } else {
            await connection.query(
                `UPDATE pr_employee_leave_entitlement
                 SET pr_is_active = 0, pr_updated_by = ?
                 WHERE pr_employee_id = ? AND pr_year = ?`,
                [String(user.userId || ''), canonicalEmpId, year]
            );
        }

        for (const item of entitlements) {
            const leaveTypeId = Number(item.pr_leave_type_id);
            if (!Number.isFinite(leaveTypeId) || leaveTypeId <= 0) continue;

            const itemYear = Number(item.pr_year || year);
            const totalAllocated = Math.max(0, Number(item.pr_total_allocated) || 0);
            const used = Math.max(0, Number(item.pr_used) || 0);
            const balance = Math.max(0, Number((totalAllocated - used).toFixed(2)));

            await connection.query(
                `INSERT INTO pr_employee_leave_entitlement
                    (pr_employee_id, pr_company_id, pr_leave_type_id, pr_year, pr_total_allocated, pr_used, pr_balance, pr_is_active, pr_created_by, pr_updated_by)
                 VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
                 ON DUPLICATE KEY UPDATE
                    pr_company_id = VALUES(pr_company_id),
                    pr_total_allocated = VALUES(pr_total_allocated),
                    pr_used = VALUES(pr_used),
                    pr_balance = VALUES(pr_balance),
                    pr_is_active = 1,
                    pr_updated_by = VALUES(pr_updated_by)`,
                [
                    canonicalEmpId,
                    companyId,
                    leaveTypeId,
                    itemYear,
                    totalAllocated,
                    used,
                    balance,
                    String(user.userId || ''),
                    String(user.userId || ''),
                ]
            );
        }

        await connection.commit();

        await logActivity(
            companyId,
            'Leave Entitlement',
            'pr_employee_leave_entitlement',
            canonicalEmpId,
            'UPDATE',
            null,
            { year, count: keepLeaveTypeIds.length },
            user.userId,
            canonicalEmpId,
            'pr_employee_leave_entitlement_activity_logs'
        ).catch(() => {});

        return NextResponse.json({
            success: true,
            message: 'Leave entitlements saved successfully!',
        });
    } catch (error: any) {
        try {
            await connection.rollback();
        } catch {}
        console.error('Save employee leave entitlements error:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    } finally {
        connection.release();
    }
}

