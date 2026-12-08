import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket } from '@/lib/db';
import { verifyAuth, checkPermission } from '../../utils/auth';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
    // 🛡️ RBAC Check
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = (await checkPermission(user.userId, 'ATTENDANCE', 'view')) ||
        (await checkPermission(user.userId, 'ATTENDANCE_RECORDS', 'view'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot view attendance reports' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(req.url);
        const companyId = searchParams.get('companyId');
        const startDate = searchParams.get('startDate');
        const endDate = searchParams.get('endDate');
        const employeeId = searchParams.get('employeeId');
        const departmentId = searchParams.get('departmentId');
        const subdepartmentId = searchParams.get('subdepartmentId');

        if (!companyId) {
            return NextResponse.json({ success: false, message: 'Missing companyId parameter' }, { status: 400 });
        }

        let query = `
            SELECT 
                e.pr_employee_id AS pr_employee_id,
                e.pr_first_name,
                e.pr_middle_name,
                e.pr_last_name,
                e.pr_employee_code,
                DATE(b.log_time) AS punch_date,
                COUNT(b.log_time) AS punch_count,
                GROUP_CONCAT(
                    CONCAT(DATE_FORMAT(b.log_time, '%r'), CASE WHEN b.col1 IS NOT NULL AND b.col1 != '' AND b.col1 != '0' THEN CONCAT('(', b.col1, ')') ELSE '' END) 
                    ORDER BY b.log_time ASC SEPARATOR ', '
                ) AS punches
            FROM biometric_logs b
            JOIN pr_employee_master e ON (
                b.employee_id = e.pr_employee_id 
                OR TRIM(LEADING '0' FROM b.employee_id) = TRIM(LEADING '0' FROM e.pr_employee_id)
            ) AND b.pr_company_id = e.pr_company_id
              AND e.pr_employee_id IS NOT NULL
              AND e.pr_employee_id > 0
            WHERE b.pr_company_id = ?
        `;

        const params: any[] = [Number(companyId)];

        if (startDate) {
            query += ' AND DATE(b.log_time) >= ?';
            params.push(startDate);
        }
        if (endDate) {
            query += ' AND DATE(b.log_time) <= ?';
            params.push(endDate);
        }
        if (employeeId) {
            query += ' AND (b.employee_id = ? OR e.pr_employee_id = ?)';
            params.push(employeeId, employeeId);
        }
        if (departmentId) {
            query += ' AND e.pr_department_id = ?';
            params.push(Number(departmentId));
        }
        if (subdepartmentId) {
            query += ' AND e.pr_subcategory_id = ?';
            params.push(Number(subdepartmentId));
        }

        query += `
            GROUP BY b.employee_id, e.id, DATE(b.log_time)
            HAVING COUNT(b.log_time) > 2
            ORDER BY punch_date DESC, e.pr_first_name ASC
        `;

        const [rows] = await pool.query<RowDataPacket[]>(query, params);

        return NextResponse.json({ success: true, data: rows });
    } catch (err: any) {
        console.error('Error in multiple-punches report GET:', err);
        return NextResponse.json({ success: false, message: err.message }, { status: 500 });
    }
}
