import { NextResponse } from 'next/server';
import pool, { RowDataPacket } from '@/lib/db';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';
import { verifyAuth, checkPermission } from '../../utils/auth';
export const dynamic = 'force-dynamic';
/**
 * GET /api/payroll/dashboard
 * Get payroll dashboard statistics and employee status
 */
export async function GET(request: Request) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        const canView =
            (await checkPermission(user, 'PAYROLL', 'view')) ||
            (await checkPermission(user, 'CALCULATE_PAYROLL', 'view')) ||
            (await checkPermission(user, 'SALARY_CALCULATION', 'view')) ||
            (await checkPermission(user, 'CALCULATE_WEEKLY', 'view')) ||
            (await checkPermission(user, 'CALCULATE_DAILY', 'view')) ||
            (await checkPermission(user, 'CALCULATE_HOURLY', 'view'));
        if (!canView) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }
        const { searchParams } = new URL(request.url);
        const month = searchParams.get('month'); // Format: "YYYY-MM"
        const companyId = searchParams.get('companyId') || searchParams.get('company_id') || request.headers.get('x-company-id');
        const departmentId = searchParams.get('departmentId');
        const subcategoryId = searchParams.get('subcategoryId') || searchParams.get('subcategory_id');
        const statsOnly = searchParams.get('statsOnly') === 'true';
        if (!month) {
            const res = NextResponse.json({
                success: false,
                message: 'Month parameter is required (format: YYYY-MM)'
            }, { status: 400 });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }
        const [year, monthNum] = month.split('-').map(Number);
        // Build query with optional company filter
        let query = `
            SELECT 
                e.id,
                e.pr_employee_id,
                e.pr_employee_code,
                e.pr_first_name,
                e.pr_middle_name,
                e.pr_last_name,
                e.pr_company_id,
                MAX(c.pr_company_name) as pr_company_name,
                MAX(NULLIF(TRIM(e.pr_salary_type), '')) as pr_salary_type,
                MAX(COALESCE(
                    p.pr_payroll_type,
                    NULLIF(TRIM(e.pr_salary_type), ''),
                    CASE WHEN p.pr_payroll_month LIKE '% to %' THEN 'WEEKLY' ELSE NULL END
                )) as payroll_type,
                CASE 
                    WHEN MAX(ss.pr_salary_structure_id) IS NOT NULL 
                         AND (COALESCE(MAX(ss.pr_ctc_monthly), 0) > 0 OR COALESCE(MAX(ss.pr_total_ctc), 0) > 0 OR COALESCE(MAX(ss.pr_daily_rate), 0) > 0 OR COALESCE(MAX(ss.pr_hourly_rate), 0) > 0 OR COALESCE(MAX(ss.pr_weekly_rate), 0) > 0)
                    THEN 1 
                    ELSE 0 
                END as has_salary_structure,
                CASE 
                    WHEN MAX(p.pr_payroll_id) IS NOT NULL THEN 1 
                    ELSE 0 
                END as has_payroll,
                MAX(p.pr_payroll_month) as payroll_month,
                SUM(p.pr_net_salary) as net_salary,
                CASE 
                    WHEN MAX(p.pr_payroll_id) IS NOT NULL THEN 'processed'
                    WHEN MAX(ss.pr_salary_structure_id) IS NULL 
                         OR (COALESCE(MAX(ss.pr_ctc_monthly), 0) = 0 AND COALESCE(MAX(ss.pr_total_ctc), 0) = 0 AND COALESCE(MAX(ss.pr_daily_rate), 0) = 0 AND COALESCE(MAX(ss.pr_hourly_rate), 0) = 0 AND COALESCE(MAX(ss.pr_weekly_rate), 0) = 0)
                    THEN 'no_structure'
                    ELSE 'pending'
                END as status
            FROM pr_employee_master e
            LEFT JOIN pr_company_master c ON e.pr_company_id = c.pr_company_id
            LEFT JOIN (
                SELECT pr_employee_id,
                       MAX(pr_company_id) as pr_company_id,
                       MAX(pr_salary_structure_id) as pr_salary_structure_id,
                       MAX(pr_ctc_monthly) as pr_ctc_monthly,
                       MAX(pr_total_ctc) as pr_total_ctc,
                       MAX(pr_daily_rate) as pr_daily_rate,
                       MAX(pr_hourly_rate) as pr_hourly_rate,
                       MAX(pr_weekly_rate) as pr_weekly_rate
                FROM pr_salary_structure
                WHERE pr_is_active = 1
                GROUP BY pr_employee_id
            ) ss ON ${sqlEmployeeJoinOn('ss', 'e', { preference: 'pk_first' })}
            LEFT JOIN pr_payroll p ON ${sqlEmployeeJoinOn('p', 'e', { preference: 'pk_first' })} 
                AND p.pr_payroll_month LIKE ?
            WHERE e.pr_is_active = 1 AND e.pr_employment_status = 'ACTIVE' AND (e.pr_employee_type != 'DRIVER' OR e.pr_employee_type IS NULL)
        `;
        const queryParams: any[] = [`${month}%`];
        if (companyId) {
            query += ` AND e.pr_company_id = ?`;
            queryParams.push(parseInt(companyId));
        }
        if (departmentId) {
            query += ` AND e.pr_department_id = ?`;
            queryParams.push(parseInt(departmentId));
        }
        if (subcategoryId) {
            query += ` AND e.pr_subcategory_id = ?`;
            queryParams.push(parseInt(subcategoryId));
        }
        query += ` GROUP BY e.id ORDER BY CAST(e.pr_employee_id AS UNSIGNED) ASC, e.pr_employee_id ASC, e.id ASC`;
        // Get total deductions and gross salary
        let totalsQuery = `
            SELECT 
                COALESCE(SUM(p.pr_total_deductions), 0) as total_deductions,
                COALESCE(SUM(p.pr_gross_salary), 0) as total_gross_salary,
                COALESCE(SUM(p.pr_net_salary), 0) as total_net_salary
            FROM pr_payroll p
            INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('p', 'e', { preference: 'pk_first' })} AND e.pr_is_active = 1 AND e.pr_employment_status = 'ACTIVE' AND (e.pr_employee_type != 'DRIVER' OR e.pr_employee_type IS NULL)
            WHERE p.pr_payroll_month LIKE ?
        `;
        const totalsParams: any[] = [`${month}%`];
        if (companyId) {
            totalsQuery += ` AND e.pr_company_id = ?`;
            totalsParams.push(parseInt(companyId));
        }
        if (departmentId) {
            totalsQuery += ` AND e.pr_department_id = ?`;
            totalsParams.push(parseInt(departmentId));
        }
        if (subcategoryId) {
            totalsQuery += ` AND e.pr_subcategory_id = ?`;
            totalsParams.push(parseInt(subcategoryId));
        }
        // Get today's attendance stats
        let attendanceQuery = `
            SELECT 
                COUNT(CASE WHEN a.pr_status IN ('PRESENT', 'HALF_DAY') OR (a.pr_check_in IS NOT NULL AND a.pr_check_in != '00:00:00' AND a.pr_check_in != '') THEN 1 END) as present_count,
                COUNT(CASE WHEN a.pr_status = 'ABSENT' AND (a.pr_check_in IS NULL OR a.pr_check_in = '00:00:00' OR a.pr_check_in = '') THEN 1 END) as absent_count
            FROM pr_attendance a
            INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('a', 'e', { preference: 'business_first' })}
            WHERE a.pr_attendance_date = CURRENT_DATE
        `;
        const attendanceParams: any[] = [];
        if (companyId) {
            attendanceQuery += ` AND e.pr_company_id = ?`;
            attendanceParams.push(parseInt(companyId));
        }
        if (departmentId) {
            attendanceQuery += ` AND e.pr_department_id = ?`;
            attendanceParams.push(parseInt(departmentId));
        }
        if (subcategoryId) {
            attendanceQuery += ` AND e.pr_subcategory_id = ?`;
            attendanceParams.push(parseInt(subcategoryId));
        }
        // The queries are independent: run them in parallel (one round trip)
        const [[employees], [payrollTotals], [attendanceStats]] = await Promise.all([
            pool.query<RowDataPacket[]>(query, queryParams),
            statsOnly ? Promise.resolve([[]] as any) : pool.query<RowDataPacket[]>(totalsQuery, totalsParams),
            pool.query<RowDataPacket[]>(attendanceQuery, attendanceParams),
        ]);
        // Calculate statistics
        const totalEmployees = employees.length;
        const processedEmployees = employees.filter((e: any) => e.status === 'processed').length;
        const pendingEmployees = employees.filter((e: any) => e.status === 'pending').length;
        // Calculate total amounts
        const totalNetSalary = parseFloat(payrollTotals[0]?.total_net_salary || 0);
        const stats = {
            totalEmployees,
            processedEmployees,
            pendingEmployees,
            presentEmployees: parseInt(attendanceStats[0]?.present_count || 0),
            absentEmployees: totalEmployees - parseInt(attendanceStats[0]?.present_count || 0),
            totalPayrollAmount: parseFloat(payrollTotals[0]?.total_gross_salary || 0),
            totalDeductions: parseFloat(payrollTotals[0]?.total_deductions || 0),
            totalNetSalary
        };
        // Format employee data (skip if statsOnly requested)
        const formattedEmployees = statsOnly
            ? []
            : employees.map((emp: any) => ({
                id: emp.id,
                pr_employee_id: emp.pr_employee_id,
                pr_employee_code: emp.pr_employee_code,
                pr_first_name: emp.pr_first_name,
                pr_middle_name: emp.pr_middle_name,
                pr_last_name: emp.pr_last_name,
                pr_company_id: emp.pr_company_id,
                pr_company_name: emp.pr_company_name,
                pr_salary_type: emp.pr_salary_type || null,
                payrollType: emp.payroll_type || emp.pr_salary_type || null,
                hasSalaryStructure: emp.has_salary_structure === 1,
                hasPayroll: emp.has_payroll === 1,
                payrollMonth: emp.payroll_month || undefined,
                netSalary: emp.net_salary ? parseFloat(emp.net_salary) : undefined,
                status: emp.status
            }));
        const res = NextResponse.json({
            success: true,
            data: {
                stats,
                employees: formattedEmployees
            }
        });
        res.headers.set('Cache-Control', 'private, max-age=15, stale-while-revalidate=30');
        return res;
    } catch (error: any) {
        console.error('Error fetching payroll dashboard:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error fetching payroll dashboard data'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

