import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket } from '@/lib/db';
import { verifyAuth, checkPermission } from '../../utils/auth';
import { formatEmployeeName } from '@/lib/utils/employeeFilter';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';
import {
    getEligibleReportEmployees,
    prepareReportContext,
    resolveReportPreparationSummary,
    selectAuthoritativePreparedRows,
} from '@/lib/report-preparation';

export const dynamic = 'force-dynamic';

interface AggregatedPfRecord {
    emp_db_id: number;
    pr_employee_id: string | number;
    pr_employee_code: string;
    employee_name: string;
    pr_department_id: number | null;
    pr_department_name: string;
    pr_designation_name: string;
    pr_pf_uan_number: string;
    pr_pf_number: string;
    pr_esi_number: string;
    pr_total_working_days: number;
    pr_present_days: number;
    pr_lop_days: number;
    pr_basic_salary: number;
    pr_gross_salary: number;
    pr_pf_employee: number;
    pr_pf_employer: number;
    pr_payroll_month: string;
    is_calculated: boolean;
    calculation_status: 'LOCKED' | 'NOT_CALCULATED';
    prepared_mode: 'MANUAL' | 'AUTO' | null;
}

export async function GET(request: NextRequest) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag =
        (await checkPermission(user, 'REPORTS', 'view')) ||
        (await checkPermission(user, 'PF_REPORT', 'view')) ||
        (await checkPermission(user, 'PAYROLL', 'view')) ||
        (await checkPermission(user, 'CONSOLIDATED_SALARY_SLIP', 'view'));

    if (!hasPermissionFlag) {
        return NextResponse.json({ success: false, message: 'Permission Denied: Cannot view PF Report' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const rawCompanyId =
            searchParams.get('companyId') ||
            searchParams.get('company_id') ||
            request.headers.get('x-company-id') ||
            (user?.companyId ? String(user.companyId) : '');
        const rawDepartmentId = searchParams.get('departmentId') || '';
        const monthParam = searchParams.get('month');
        const yearParam = searchParams.get('year');

        const now = new Date();
        let payrollMonth = '';
        if (monthParam && monthParam.includes('-')) {
            payrollMonth = monthParam.slice(0, 7);
        } else {
            const yearNum = parseInt(yearParam || String(now.getFullYear()), 10);
            const monthNum = parseInt(monthParam || String(now.getMonth() + 1), 10);
            if (isNaN(yearNum) || isNaN(monthNum) || monthNum < 1 || monthNum > 12) {
                return NextResponse.json({ success: false, message: 'Invalid month or year parameter' }, { status: 400 });
            }
            payrollMonth = `${yearNum}-${String(monthNum).padStart(2, '0')}`;
        }

        // Resolve Company
        let company: RowDataPacket | null = null;
        if (rawCompanyId && !isNaN(parseInt(rawCompanyId, 10))) {
            const [companyRows] = await pool.query<RowDataPacket[]>(
                `SELECT pr_company_id, pr_company_code, pr_company_name, pr_pf_number, pr_esi_number,
                        pr_address_line1, pr_city, pr_state, pr_pincode, pr_logo_url
                 FROM pr_company_master
                 WHERE pr_company_id = ?
                 LIMIT 1`,
                [parseInt(rawCompanyId, 10)]
            );
            if (companyRows.length > 0) company = companyRows[0];
        }

        if (!company) {
            const [defaultCompanyRows] = await pool.query<RowDataPacket[]>(
                `SELECT pr_company_id, pr_company_code, pr_company_name, pr_pf_number, pr_esi_number,
                        pr_address_line1, pr_city, pr_state, pr_pincode, pr_logo_url
                 FROM pr_company_master
                 ORDER BY pr_is_active DESC, pr_company_id ASC
                 LIMIT 1`
            );
            if (defaultCompanyRows.length > 0) company = defaultCompanyRows[0];
        }

        const effectiveCompanyId = company?.pr_company_id ? Number(company.pr_company_id) : null;

        // Enforce department scope for DEPT_HEAD / DEPT_USER
        const roleUpper = (user?.role || '').toUpperCase();
        const isDeptScoped = (roleUpper === 'DEPT_HEAD' || roleUpper === 'DEPT_USER') && user?.departmentId;
        const effectiveDepartmentId = isDeptScoped
            ? Number(user.departmentId)
            : (rawDepartmentId && !isNaN(parseInt(rawDepartmentId, 10)) ? parseInt(rawDepartmentId, 10) : null);

        await prepareReportContext(effectiveCompanyId);

        let query = `
            SELECT
                sp.id,
                sp.payroll_month,
                sp.salary_type,
                DATE_FORMAT(sp.period_start_date, '%Y-%m-%d') AS period_start_str,
                DATE_FORMAT(sp.period_end_date, '%Y-%m-%d') AS period_end_str,
                sp.prepared_at,
                sp.prepared_mode,
                sp.working_days AS pr_total_working_days,
                sp.paid_days AS pr_present_days,
                sp.pr_lop_days,
                sp.pr_basic_salary,
                sp.gross_salary AS pr_gross_salary,
                sp.pr_pf_employee,
                sp.pr_pf_employer,
                e.id AS emp_db_id,
                e.pr_employee_id,
                e.pr_employee_code,
                e.pr_first_name,
                e.pr_middle_name,
                e.pr_last_name,
                e.pr_department_id,
                d.pr_department_name,
                des.pr_designation_name,
                eb.pr_pf_uan_number,
                eb.pr_pf_number,
                eb.pr_esi_number
            FROM pr_salary_preparation sp
            INNER JOIN pr_employee_master e
                ON ${sqlEmployeeJoinOn('sp', 'e', { column: 'employee_id', preference: 'business_first' })}
                AND e.pr_is_active = 1
                AND (UPPER(COALESCE(e.pr_employment_status, '')) = 'ACTIVE' OR e.pr_employment_status IS NULL OR e.pr_employment_status = '')
                AND (e.pr_employee_type != 'DRIVER' OR e.pr_employee_type IS NULL)
            LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
            LEFT JOIN pr_designation_master des ON e.pr_designation_id = des.pr_designation_id
            LEFT JOIN pr_employee_bank_details eb ON ${sqlEmployeeJoinOn('eb', 'e', { preference: 'pk_first' })}
            WHERE sp.is_locked = 1
              AND (sp.payroll_month = ? OR sp.payroll_month LIKE ?)
        `;
        const params: any[] = [payrollMonth, `${payrollMonth}%`];

        if (effectiveCompanyId) {
            query += ` AND (e.pr_company_id = ? OR sp.pr_company_id = ?)`;
            params.push(effectiveCompanyId, effectiveCompanyId);
        }

        if (effectiveDepartmentId) {
            query += ` AND e.pr_department_id = ?`;
            params.push(effectiveDepartmentId);
        }

        query += ` ORDER BY CAST(e.pr_employee_id AS UNSIGNED) ASC, e.pr_employee_id ASC, e.id ASC`;

        const [rows] = await pool.query<RowDataPacket[]>(query, params);

        const rawByEmployee = new Map<number, RowDataPacket[]>();
        for (const row of rows) {
            const empDbId = Number(row.emp_db_id);
            const list = rawByEmployee.get(empDbId);
            if (list) list.push(row);
            else rawByEmployee.set(empDbId, [row]);
        }

        const employeeMap = new Map<number, AggregatedPfRecord>();

        for (const [empDbId, empRows] of rawByEmployee.entries()) {
            const authoritativeRows = selectAuthoritativePreparedRows(empRows, payrollMonth);

            for (const row of authoritativeRows) {
                const existing = employeeMap.get(empDbId);
                const basic = Number(row.pr_basic_salary) || 0;
                const gross = Number(row.pr_gross_salary) || 0;
                const pfEe = Number(row.pr_pf_employee) || 0;
                const pfEr = Number(row.pr_pf_employer) || 0;
                const presentDays = Number(row.pr_present_days) || 0;
                const lopDays = Number(row.pr_lop_days) || 0;
                const totalWorkingDays = Number(row.pr_total_working_days) || 0;
                const prepMode = row.prepared_mode === 'AUTO' || row.prepared_mode === 'MANUAL' ? row.prepared_mode : null;

                if (!existing) {
                    employeeMap.set(empDbId, {
                        emp_db_id: empDbId,
                        pr_employee_id: row.pr_employee_id || empDbId,
                        pr_employee_code: row.pr_employee_code || '',
                        employee_name: formatEmployeeName(row.pr_first_name, row.pr_middle_name, row.pr_last_name),
                        pr_department_id: row.pr_department_id ? Number(row.pr_department_id) : null,
                        pr_department_name: row.pr_department_name || 'No Department',
                        pr_designation_name: row.pr_designation_name || '-',
                        pr_pf_uan_number: (row.pr_pf_uan_number || '').trim(),
                        pr_pf_number: (row.pr_pf_number || '').trim(),
                        pr_esi_number: (row.pr_esi_number || '').trim(),
                        pr_total_working_days: totalWorkingDays,
                        pr_present_days: presentDays,
                        pr_lop_days: lopDays,
                        pr_basic_salary: basic,
                        pr_gross_salary: gross,
                        pr_pf_employee: pfEe,
                        pr_pf_employer: pfEr,
                        pr_payroll_month: payrollMonth,
                        is_calculated: true,
                        calculation_status: 'LOCKED',
                        prepared_mode: prepMode,
                    });
                } else {
                    existing.pr_present_days += presentDays;
                    existing.pr_lop_days += lopDays;
                    existing.pr_total_working_days = Math.max(existing.pr_total_working_days, totalWorkingDays);
                    existing.pr_basic_salary += basic;
                    existing.pr_gross_salary += gross;
                    existing.pr_pf_employee += pfEe;
                    existing.pr_pf_employer += pfEr;
                }
            }
        }

        const eligibleEmployees = await getEligibleReportEmployees(effectiveCompanyId, effectiveDepartmentId);
        const lockedEmpDbIds = new Set<number>(employeeMap.keys());
        const prepSummary = resolveReportPreparationSummary(lockedEmpDbIds, eligibleEmployees);

        const records: AggregatedPfRecord[] = Array.from(employeeMap.values());
        if (prepSummary.preparationState === 'PARTIAL') {
            for (const rem of prepSummary.remainingEmployees) {
                records.push({
                    emp_db_id: rem.emp_db_id,
                    pr_employee_id: rem.pr_employee_id,
                    pr_employee_code: rem.pr_employee_code,
                    employee_name: rem.employee_name,
                    pr_department_id: rem.pr_department_id,
                    pr_department_name: rem.pr_department_name,
                    pr_designation_name: rem.pr_designation_name,
                    pr_pf_uan_number: rem.pr_pf_uan_number,
                    pr_pf_number: rem.pr_pf_number,
                    pr_esi_number: rem.pr_esi_number,
                    pr_total_working_days: 0,
                    pr_present_days: 0,
                    pr_lop_days: 0,
                    pr_basic_salary: 0,
                    pr_gross_salary: 0,
                    pr_pf_employee: 0,
                    pr_pf_employer: 0,
                    pr_payroll_month: payrollMonth,
                    is_calculated: false,
                    calculation_status: 'NOT_CALCULATED',
                    prepared_mode: null,
                });
            }
        }

        const res = NextResponse.json({
            success: true,
            data: {
                company: company || {
                    pr_company_id: effectiveCompanyId,
                    pr_company_name: 'Company',
                    pr_pf_number: '',
                },
                month: payrollMonth,
                preparationState: prepSummary.preparationState,
                lockedCount: prepSummary.lockedCount,
                remainingCount: prepSummary.remainingCount,
                totalEligibleCount: prepSummary.totalEligibleCount,
                records: prepSummary.preparationState === 'NOT_CALCULATED' ? [] : records,
            },
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error in PF report GET:', error);
        return NextResponse.json(
            { success: false, message: error.message || 'Failed to load PF report' },
            { status: 500 }
        );
    }
}
