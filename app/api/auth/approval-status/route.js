import { NextResponse } from 'next/server';
import { executeQuery } from '../../utils/db';
import { runWithDatabase } from '@/lib/db';
import { formatEmployeeName } from '@/lib/utils/employeeFilter';
import { sqlEmployeeFullName, sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';

export const dynamic = 'force-dynamic';

/**
 * GET /api/auth/approval-status?username=...&employee_id=...
 * Check if a registered user has been approved by the administrator.
 */
export async function GET(request) {
    try {
        const { searchParams } = new URL(request.url);
        const targetDb = request.headers.get('x-database-name')?.trim()
            || searchParams.get('dbName')?.trim()
            || '';
        const username = searchParams.get('username');
        const employeeId = searchParams.get('employee_id');
        const phone = searchParams.get('phone');

        if (!username && !employeeId && !phone) {
            return NextResponse.json({ success: false, message: 'Username, Employee ID or Mobile Number is required' }, { status: 400 });
        }

        const cleanPhone10 = (phone || username || employeeId || '').replace(/\D/g, '').slice(-10);
        const searchVal = (username || employeeId || phone || '').trim();

        const runApprovalCheck = async () => {
            const rows = await executeQuery(`
                SELECT u.pr_user_id, u.pr_username, u.pr_is_active, u.pr_role,
                       COALESCE(u.pr_company_id, e.pr_company_id) as pr_company_id,
                       c.pr_company_name,
                       COALESCE(e.pr_employee_id, u.pr_employee_id, e.id) as pr_employee_id,
                       COALESCE(u.pr_department_id, e.pr_department_id) as pr_department_id,
                       COALESCE(u.pr_phone, e.pr_phone) as pr_phone,
                       COALESCE(u.pr_email, e.pr_email) as pr_email,
                       u.pr_password_update_status, u.pr_password_update_requested_at,
                       e.pr_employee_code, e.pr_first_name, e.pr_middle_name, e.pr_last_name,
                       d.pr_department_name, sub.pr_subcategory_name as sub_department_name, desig.pr_designation_name
                FROM pr_users u
                LEFT JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('u', 'e', { preference: 'business_first' })}
                LEFT JOIN pr_company_master c ON (COALESCE(u.pr_company_id, e.pr_company_id) = c.pr_company_id)
                LEFT JOIN pr_department_master d ON (COALESCE(u.pr_department_id, e.pr_department_id) = d.pr_department_id)
                LEFT JOIN pr_department_subcategory_master sub ON e.pr_subcategory_id = sub.pr_subcategory_id
                LEFT JOIN pr_designation_master desig ON e.pr_designation_id = desig.pr_designation_id
                WHERE LOWER(u.pr_username) = LOWER(?) 
                   OR LOWER(REPLACE(u.pr_username, 'm', '')) = LOWER(?)
                   OR LOWER(TRIM(e.pr_first_name)) = LOWER(?)
                   OR LOWER(${sqlEmployeeFullName('e')}) = LOWER(?)
                   OR LOWER(e.pr_employee_code) = LOWER(?) 
                   OR CAST(e.pr_employee_id AS CHAR) = ?
                   OR e.pr_phone = ?
                   OR u.pr_phone = ?
                   OR (LENGTH(?) = 10 AND (
                        RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(u.pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                        OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(e.pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                   ))
                LIMIT 1
            `, [
                searchVal, searchVal, searchVal, searchVal, searchVal, searchVal, searchVal, searchVal,
                cleanPhone10, cleanPhone10, cleanPhone10
            ]);

            if (!rows || rows.length === 0) {
                return NextResponse.json({ success: false, message: 'Account not found' }, { status: 404 });
            }

            const user = rows[0];
            const isApproved = Number(user.pr_is_active) === 1;
            const pwStatus = user.pr_password_update_status || 'NONE';
            const isPwPending = pwStatus === 'PENDING';

            const res = NextResponse.json({
                success: true,
                isApproved,
                status: isApproved ? 'APPROVED' : 'PENDING',
                id: user.pr_user_id,
                employeeId: user.pr_employee_id,
                companyId: user.pr_company_id,
                companyName: user.pr_company_name,
                company_name: user.pr_company_name,
                departmentId: user.pr_department_id,
                username: user.pr_username,
                employeeCode: user.pr_employee_code,
                fullName: formatEmployeeName(user.pr_first_name, user.pr_middle_name, user.pr_last_name),
                role: user.pr_role,
                phone: user.pr_phone || '',
                email: user.pr_email || '',
                department: user.pr_department_name || '',
                departmentName: user.pr_department_name || '',
                subDepartment: user.sub_department_name || '',
                subDepartmentName: user.sub_department_name || '',
                designation: user.pr_designation_name || '',
                designationName: user.pr_designation_name || '',
                passwordUpdateStatus: pwStatus,
                isPasswordUpdatePending: isPwPending,
                isPasswordUpdateApproved: !isPwPending,
                passwordRequestedAt: user.pr_password_update_requested_at
            });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        };

        return targetDb
            ? await runWithDatabase(targetDb, runApprovalCheck)
            : await runApprovalCheck();
    } catch (error) {
        console.error('Error checking approval status:', error);
        const res = NextResponse.json({ success: false, message: 'Failed to check status', error: error?.message }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        return res;
    }
}
