import { NextResponse } from 'next/server';
import pool, { RowDataPacket } from '@/lib/db';
import { verifyAuth, checkPermission } from '../../../utils/auth';

export const dynamic = 'force-dynamic';

/**
 * GET /api/payroll/split-amount/history
 * Fetch modification history of split allocations for a specific employee.
 */
export async function GET(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = (await checkPermission(user.userId, 'SPLIT_AMOUNT', 'view')) ||
        (await checkPermission(user.userId, 'PAYROLL', 'view'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot view split amount data' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const employeeIdStr = searchParams.get('employeeId');

        if (!employeeIdStr) {
            return NextResponse.json({
                success: false,
                message: 'Employee ID is required'
            }, { status: 400 });
        }

        const employeeId = parseInt(employeeIdStr);

        const query = `
            SELECT 
                id,
                pr_employee_id,
                pr_payroll_month,
                COALESCE(pr_split_1_amount, 0) AS pr_split_1_amount,
                COALESCE(pr_split_2_amount, 0) AS pr_split_2_amount,
                COALESCE(pr_split_1_percent, 0) AS pr_split_1_percent,
                COALESCE(pr_split_2_percent, 0) AS pr_split_2_percent,
                COALESCE(pr_split_amount, 0) AS pr_split_amount,
                COALESCE(pr_remaining_amount, 0) AS pr_remaining_amount,
                COALESCE(pr_net_salary, 0) AS pr_net_salary,
                changed_by,
                changed_at
            FROM payroll_split_history
            WHERE pr_employee_id = ?
            ORDER BY changed_at DESC
        `;

        const [rows] = await pool.query<RowDataPacket[]>(query, [employeeId]);

        return NextResponse.json({
            success: true,
            data: rows.map(row => ({
                id: Number(row.id),
                pr_employee_id: Number(row.pr_employee_id),
                pr_payroll_month: row.pr_payroll_month,
                pr_split_1_amount: parseFloat(row.pr_split_1_amount) || 0,
                pr_split_2_amount: parseFloat(row.pr_split_2_amount) || 0,
                pr_split_1_percent: parseFloat(row.pr_split_1_percent) || 0,
                pr_split_2_percent: parseFloat(row.pr_split_2_percent) || 0,
                pr_split_amount: parseFloat(row.pr_split_amount) || 0,
                pr_remaining_amount: parseFloat(row.pr_remaining_amount) || 0,
                pr_net_salary: parseFloat(row.pr_net_salary) || 0,
                changed_by: row.changed_by,
                changed_at: row.changed_at
            }))
        });
    } catch (error: any) {
        console.error('Error fetching split amount history:', error);
        return NextResponse.json({
            success: false,
            message: error.message || 'Error fetching split amount history'
        }, { status: 500 });
    }
}
