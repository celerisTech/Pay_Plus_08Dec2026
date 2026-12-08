import { NextResponse } from 'next/server';
import pool from '@/lib/db';
import { verifyAuth, checkPermission } from "../utils/auth";
import { logActivity } from '@/lib/activity-logger';
import { sqlEmployeeFullName, sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const connection = await pool.getConnection();
    try {
        const { searchParams } = new URL(request.url);
        const reqEmpId = searchParams.get('employeeId') || searchParams.get('employee_id') || searchParams.get('pr_employee_id');
        const reqCompanyId = searchParams.get('companyId') || searchParams.get('pr_company_id');
        const reqYear = searchParams.get('year') || searchParams.get('pr_year') || new Date().getFullYear();

        const userRole = (user.role || (user as any).pr_role || '').toUpperCase();
        const isManagerOrAdmin = ['ADMIN', 'OWNER', 'MASTER', 'SUPERADMIN', 'MANAGER', 'DEPT_HEAD', 'HR'].includes(userRole);
        const targetEmpId = isManagerOrAdmin ? (reqEmpId || user.employeeId || user.userId) : (user.employeeId || user.userId);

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
            WHERE e.pr_is_active = 1 AND lt.pr_is_active = 1
        `;
        const params: any[] = [];

        if (targetEmpId) {
            query += ' AND (e.pr_employee_id = ? OR em.id = ? OR em.pr_employee_id = ?)';
            params.push(targetEmpId, targetEmpId, targetEmpId);
        }

        if (reqCompanyId) {
            query += ' AND e.pr_company_id = ?';
            params.push(reqCompanyId);
        }

        if (reqYear) {
            query += ' AND e.pr_year = ?';
            params.push(reqYear);
        }

        query += ' ORDER BY lt.pr_leave_name ASC';

        const [rows]: any = await connection.query(query, params);

        // Deduct expired monthly quota for non-carry-forward leave types with a monthly limit
        const now = new Date();
        const currentYear = now.getFullYear();
        const currentMonth = now.getMonth() + 1; // 1-12

        for (const row of rows) {
            const carryForward = Number(row.pr_carry_forward_allowed || 0);
            const maxPerMonth = Number(row.pr_max_per_month || 0);
            const rowYear = Number(row.pr_year || currentYear);

            if (carryForward === 0 && maxPerMonth > 0) {
                const completedMonths = rowYear < currentYear ? 12 : (rowYear === currentYear ? currentMonth - 1 : 0);
                if (completedMonths > 0) {
                    const [monthlyUsage]: any = await connection.query(
                        `SELECT MONTH(pr_from_date) as m, COALESCE(SUM(pr_total_days), 0) as used_days
                         FROM pr_leave_request
                         WHERE (pr_employee_id = ? OR pr_employee_id = (SELECT id FROM pr_employee_master WHERE pr_employee_id = ? LIMIT 1))
                           AND pr_leave_type_id = ?
                           AND YEAR(pr_from_date) = ?
                           AND MONTH(pr_from_date) <= ?
                           AND pr_status = 'APPROVED'
                         GROUP BY MONTH(pr_from_date)`,
                        [row.pr_employee_id, row.pr_employee_id, row.pr_leave_type_id, rowYear, completedMonths]
                    );
                    const usedByMonth = new Map<number, number>();
                    for (const mu of monthlyUsage || []) {
                        usedByMonth.set(Number(mu.m), Number(mu.used_days || 0));
                    }
                    let expiredDays = 0;
                    for (let m = 1; m <= completedMonths; m++) {
                        const usedInM = usedByMonth.get(m) || 0;
                        if (usedInM < maxPerMonth) {
                            expiredDays += (maxPerMonth - usedInM);
                        }
                    }
                    const totalAlloc = Number(row.pr_total_allocated || 0);
                    const totalUsed = Number(row.pr_used || 0);
                    row.pr_expired_days = expiredDays;
                    row.pr_balance = Math.max(0, totalAlloc - totalUsed - expiredDays).toFixed(2);
                }
            }
        }

        const res = NextResponse.json({ success: true, data: rows });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Fetch leave entitlements error:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    } finally {
        connection.release();
    }
}

export async function PUT(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = await checkPermission(user.userId, 'LEAVE_ENTITLEMENT', 'edit');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    const connection = await pool.getConnection();

    try {
        const data = await request.json();

        if (!data.pr_entitlement_id) {
            return NextResponse.json(
                { success: false, message: 'Entitlement ID is required' },
                { status: 400 }
            );
        }

        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

        const totalAllocated = data.pr_total_allocated !== undefined ? data.pr_total_allocated : null;

        let updateQuery = '';
        let queryParams = [];

        if (totalAllocated !== null) {
            updateQuery = `
                UPDATE pr_employee_leave_entitlement
                SET 
                    pr_total_allocated = ?,
                    pr_used = ?,
                    pr_balance = ?,
                    pr_updated_at = ?
                WHERE pr_entitlement_id = ?
            `;
            queryParams = [
                totalAllocated,
                data.pr_used || 0,
                data.pr_balance || 0,
                now,
                data.pr_entitlement_id
            ];
        } else {
            updateQuery = `
                UPDATE pr_employee_leave_entitlement
                SET 
                    pr_used = ?,
                    pr_balance = ?,
                    pr_updated_at = ?
                WHERE pr_entitlement_id = ?
            `;
            queryParams = [
                data.pr_used || 0,
                data.pr_balance || 0,
                now,
                data.pr_entitlement_id
            ];
        }

        const [oldRows]: any = await connection.query('SELECT * FROM pr_employee_leave_entitlement WHERE pr_entitlement_id = ?', [data.pr_entitlement_id]);

        await connection.query(updateQuery, queryParams);

        if (oldRows.length > 0) {
            const [newRows]: any = await connection.query('SELECT * FROM pr_employee_leave_entitlement WHERE pr_entitlement_id = ?', [data.pr_entitlement_id]);
            await logActivity(
                oldRows[0].pr_company_id,
                'Leave Entitlement',
                'pr_employee_leave_entitlement',
                data.pr_entitlement_id,
                'UPDATE',
                oldRows[0],
                newRows[0],
                user.userId,
                oldRows[0].pr_employee_id,
                'pr_employee_leave_entitlement_activity_logs'
            );
        }

         const res =  NextResponse.json({
            success: true,
            message: 'Leave entitlement updated successfully',
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Update leave entitlement error:', error);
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
