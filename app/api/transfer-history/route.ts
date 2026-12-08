import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket } from '@/lib/db';
import { verifyAuth, checkPermission } from '../utils/auth';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const canView =
        (await checkPermission(user, 'TRANSFER_HISTORY', 'view')) ||
        (await checkPermission(user, 'TRANSFER_EMPLOYEE', 'view'));
    if (!canView) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const companyId = searchParams.get('company_id');
    const employeeId = searchParams.get('employee_id');
    const startDate = searchParams.get('startDate') || searchParams.get('from_date');
    const endDate = searchParams.get('endDate') || searchParams.get('to_date');
    const month = searchParams.get('month');
    const year = searchParams.get('year');

    if (!companyId) {
        return NextResponse.json({ success: false, message: 'Company ID is required' }, { status: 400 });
    }

    try {
        let query = `
            SELECT 
                t.*,
                COALESCE(e.pr_employee_id, t.pr_employee_id) as employee_display_id,
                e.pr_employee_code,
                e.pr_first_name,
                e.pr_middle_name,
                e.pr_last_name,
                fd.pr_department_name as from_department_name,
                td.pr_department_name as to_department_name,
                fsub.pr_subcategory_name as from_subcategory_name,
                tsub.pr_subcategory_name as to_subcategory_name,
                fdes.pr_designation_name as from_designation_name,
                tdes.pr_designation_name as to_designation_name,
                fs.pr_shift_name as from_shift_name,
                ts.pr_shift_name as to_shift_name
            FROM pr_employee_transfer_history t
            LEFT JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('t', 'e', { preference: 'pk_first' })}
            LEFT JOIN pr_department_master fd ON t.pr_from_department_id = fd.pr_department_id
            LEFT JOIN pr_department_master td ON t.pr_to_department_id = td.pr_department_id
            LEFT JOIN pr_department_subcategory_master fsub ON t.pr_from_subcategory_id = fsub.pr_subcategory_id
            LEFT JOIN pr_department_subcategory_master tsub ON t.pr_to_subcategory_id = tsub.pr_subcategory_id
            LEFT JOIN pr_designation_master fdes ON t.pr_from_designation_id = fdes.pr_designation_id
            LEFT JOIN pr_designation_master tdes ON t.pr_to_designation_id = tdes.pr_designation_id
            LEFT JOIN pr_shift_master fs ON t.pr_from_shift_id = fs.pr_shift_id
            LEFT JOIN pr_shift_master ts ON t.pr_to_shift_id = ts.pr_shift_id
            WHERE t.pr_company_id = ?
        `;
        
        const params: any[] = [companyId];

        if (employeeId) {
            query += ` AND t.pr_employee_id = ?`;
            params.push(employeeId);
        }

        if (startDate) {
            query += ` AND DATE(t.pr_transfer_date) >= ?`;
            params.push(startDate);
        }

        if (endDate) {
            query += ` AND DATE(t.pr_transfer_date) <= ?`;
            params.push(endDate);
        }

        if (month && year) {
            query += ` AND MONTH(t.pr_transfer_date) = ? AND YEAR(t.pr_transfer_date) = ?`;
            params.push(parseInt(month, 10), parseInt(year, 10));
        }

        query += ` ORDER BY t.pr_transfer_date DESC, t.pr_created_at DESC`;

        const [rows] = await pool.query<RowDataPacket[]>(query, params);

        return NextResponse.json({ success: true, data: rows });
    } catch (error: any) {
        console.error('Fetch global transfer history error:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    }
}
