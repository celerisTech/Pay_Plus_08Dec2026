import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket, ensureSalaryPreparationTable } from '@/lib/db';
import { verifyAuth, checkPermission } from '@/app/api/utils/auth';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated || !user) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }

        const canView =
            (await checkPermission(user, 'PAYROLL', 'view')) ||
            (await checkPermission(user, 'CALCULATE_PAYROLL', 'view')) ||
            (await checkPermission(user, 'CALCULATE_WEEKLY', 'view')) ||
            (await checkPermission(user, 'CALCULATE_DAILY', 'view')) ||
            (await checkPermission(user, 'CALCULATE_HOURLY', 'view'));
        if (!canView) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        await ensureSalaryPreparationTable(pool);

        const { searchParams } = new URL(request.url);
        const companyId = searchParams.get('companyId');
        const salaryType = searchParams.get('salaryType');
        const preparationCycle = searchParams.get('preparationCycle');
        const mode = searchParams.get('mode');
        const periodFilter = (searchParams.get('period') || '').trim();
        const search = (searchParams.get('search') || '').trim();

        const where: string[] = [];
        const params: Array<string | number> = [];

        if (companyId) {
            where.push('sp.pr_company_id = ?');
            params.push(Number(companyId));
        }
        if (salaryType === 'Monthly' || salaryType === 'Weekly' || salaryType === 'Daily' || salaryType === 'Hourly') {
            where.push('sp.salary_type = ?');
            params.push(salaryType);
        }
        if (preparationCycle === 'Monthly' || preparationCycle === 'Weekly') {
            where.push('sp.preparation_cycle = ?');
            params.push(preparationCycle);
        }
        if (mode === 'MANUAL' || mode === 'AUTO') {
            where.push('sp.prepared_mode = ?');
            params.push(mode);
        }
        if (periodFilter) {
            where.push("(sp.payroll_month LIKE ? OR DATE_FORMAT(sp.period_start_date, '%Y-%m-%d') LIKE ? OR DATE_FORMAT(sp.period_end_date, '%Y-%m-%d') LIKE ?)");
            const like = `%${periodFilter}%`;
            params.push(like, like, like);
        }
        if (search) {
            where.push(`(
                COALESCE(NULLIF(sp.pr_employee_name, ''), TRIM(CONCAT_WS(' ', e.pr_first_name, NULLIF(e.pr_middle_name, ''), e.pr_last_name))) LIKE ?
                OR COALESCE(NULLIF(sp.pr_employee_code, ''), e.pr_employee_code, '') LIKE ?
                OR CAST(sp.employee_id AS CHAR) LIKE ?
            )`);
            const searchLike = `%${search}%`;
            params.push(searchLike, searchLike, searchLike);
        }

        const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

        const [rows] = await pool.query<RowDataPacket[]>(
            `SELECT
                sp.id,
                sp.pr_company_id,
                COALESCE(c.pr_company_name, CONCAT('Company #', sp.pr_company_id)) AS company_name,
                sp.employee_id,
                sp.pr_payroll_id,
                sp.pr_salary_structure_id,
                COALESCE(NULLIF(sp.pr_employee_code, ''), e.pr_employee_code, '') AS employee_code,
                COALESCE(NULLIF(sp.pr_employee_name, ''), TRIM(CONCAT_WS(' ', e.pr_first_name, NULLIF(e.pr_middle_name, ''), e.pr_last_name))) AS employee_name,
                sp.pr_department_name,
                sp.pr_designation_name,
                sp.salary_type,
                sp.preparation_cycle,
                DATE_FORMAT(sp.period_start_date, '%Y-%m-%d') AS period_start_date,
                DATE_FORMAT(sp.period_end_date, '%Y-%m-%d') AS period_end_date,
                sp.payroll_month,
                sp.pr_deduction_basis,
                sp.pr_payroll_status,
                sp.working_days,
                sp.paid_days,
                sp.total_hours,
                sp.pr_regular_work_hours,
                sp.pr_hourly_rate,
                sp.pr_lop_days,
                sp.pr_full_present_days,
                sp.pr_half_days,
                sp.pr_week_off_days,
                sp.pr_paid_leave_days,
                sp.pr_eligible_paid_leave_days,
                sp.pr_actual_present_days,
                sp.pr_absent_days,
                sp.pr_unpaid_leave_days,
                sp.pr_late_penalty_days,
                sp.pr_daily_gross_rate,
                sp.pr_lop_deduction,
                sp.pr_basic_salary,
                sp.pr_hra,
                sp.pr_conveyance,
                sp.pr_medical,
                sp.pr_da,
                sp.pr_lta,
                sp.pr_special_allowance,
                sp.pr_bonus,
                sp.pr_ot_hours,
                sp.pr_ot_rate_per_hour,
                sp.pr_ot_amount,
                sp.pr_system_ot_hours,
                sp.pr_system_ot_amount,
                sp.pr_incentive_amount,
                sp.pr_custom_deduction_amount,
                sp.pr_advance_deduction,
                sp.pr_mess_fees,
                sp.pr_advance_payment,
                sp.pr_split_amount,
                sp.pr_split_amount_1,
                sp.pr_split_amount_2,
                sp.pr_remaining_amount,
                sp.pr_pf_employee,
                sp.pr_esi_employee,
                sp.pr_professional_tax,
                sp.pr_income_tax,
                sp.pr_pf_employer,
                sp.pr_esi_employer,
                sp.gross_salary,
                sp.total_deductions,
                sp.net_salary,
                sp.pr_ctc_monthly,
                sp.prepared_mode,
                sp.is_locked,
                sp.prepared_at,
                sp.prepared_by
             FROM pr_salary_preparation sp
             LEFT JOIN pr_company_master c ON c.pr_company_id = sp.pr_company_id
             LEFT JOIN pr_employee_master e ON e.pr_employee_id = sp.employee_id
             ${whereClause}
             ORDER BY sp.prepared_at DESC, sp.period_start_date DESC, sp.employee_id ASC
             LIMIT 500`,
            params
        );

        return NextResponse.json({
            success: true,
            data: rows || [],
        });
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Error fetching preparation history';
        console.error('Error fetching preparation history:', error);
        return NextResponse.json(
            { success: false, message },
            { status: 500 }
        );
    }
}
