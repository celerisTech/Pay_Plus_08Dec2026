import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket } from '@/lib/db';
import { verifyAuth, checkPermission } from '../../utils/auth';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
    try {
        const { authenticated, user } = verifyAuth(req);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        const canView =
            (await checkPermission(user, 'PAYROLL', 'view')) ||
            (await checkPermission(user, 'CONSOLIDATED_SALARY_SLIP', 'view')) ||
            (await checkPermission(user, 'REPORTS', 'view'));
        if (!canView) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }
        const { searchParams } = new URL(req.url);
        const monthStr = searchParams.get('month'); // YYYY-MM
        const companyIdStr = searchParams.get('companyId');

        if (!monthStr) {
            return NextResponse.json({ success: false, message: 'Month is required' }, { status: 400 });
        }

        const [yearStr, mStr] = monthStr.split('-');
        const year = parseInt(yearStr, 10);
        const month = parseInt(mStr, 10);
        const startDate = `${yearStr}-${mStr}-01`;
        const lastDay = new Date(year, month, 0).getDate();
        const endDate = `${yearStr}-${mStr}-${String(lastDay).padStart(2, '0')}`;

        // 1. Fetch active employees in ONE batch query
        let empQuery = `
            SELECT id, pr_first_name, pr_middle_name, pr_last_name, pr_employee_code, pr_employee_id, pr_department_id 
            FROM pr_employee_master 
            WHERE pr_is_active = 1 AND pr_employment_status = 'ACTIVE'
        `;
        const empParams: any[] = [];
        if (companyIdStr) {
            empQuery += ` AND pr_company_id = ?`;
            empParams.push(parseInt(companyIdStr, 10));
        }
        const [employees] = await pool.query<RowDataPacket[]>(empQuery, empParams);

        if (!employees || employees.length === 0) {
            return NextResponse.json({ success: true, data: [] });
        }

        // 2. Fetch already processed payroll for this month in ONE query (instant lookup)
        const [payrollRows] = await pool.query<RowDataPacket[]>(`
            SELECT pr_employee_id, pr_ctc_monthly, pr_gross_salary, pr_present_days, pr_lop_days, pr_paid_leave_days, pr_advance_deduction, pr_net_salary
            FROM pr_payroll
            WHERE pr_payroll_month = ?
        `, [monthStr]);
        const payrollMap = new Map<string, any>();
        for (const p of payrollRows) {
            payrollMap.set(String(p.pr_employee_id), p);
        }

        // 3. Fetch active salary structures in ONE query
        const [salaryRows] = await pool.query<RowDataPacket[]>(`
            SELECT pr_employee_id, pr_ctc_monthly
            FROM pr_salary_structure
            WHERE pr_is_active = 1
        `);
        const salaryMap = new Map<string, any>();
        for (const s of salaryRows) {
            salaryMap.set(String(s.pr_employee_id), s);
        }

        // 4. Fetch advance deductions for this month in bulk in ONE query
        const [advDedRows] = await pool.query<RowDataPacket[]>(`
            SELECT pr_employee_id, SUM(pr_amount) as total_ded
            FROM pr_advance_deductions
            WHERE DATE_FORMAT(pr_from_date, '%Y-%m') = ?
            GROUP BY pr_employee_id
        `, [monthStr]);
        const advDedMap = new Map<string, number>();
        for (const ad of advDedRows) {
            advDedMap.set(String(ad.pr_employee_id), parseFloat(ad.total_ded || '0'));
        }

        // 5. Fetch bulk attendance aggregates for this month in ONE query (group by employee)
        const [attRows] = await pool.query<RowDataPacket[]>(`
            SELECT 
                pr_employee_id,
                COUNT(CASE WHEN pr_status = 'PRESENT' THEN 1 END) 
                    + (COUNT(CASE WHEN pr_status = 'HALF_DAY' THEN 1 END) * 0.5) 
                    + COUNT(CASE WHEN pr_status IN ('OD', 'ON_DUTY') THEN 1 END) as present_days,
                COUNT(CASE WHEN pr_status = 'ABSENT' THEN 1 END) as absent_days,
                COUNT(CASE WHEN pr_status = 'LEAVE' THEN 1 END) as cl_days
            FROM pr_attendance
            WHERE pr_attendance_date >= ? AND pr_attendance_date <= ?
            GROUP BY pr_employee_id
        `, [startDate, endDate]);
        const attMap = new Map<string, any>();
        for (const a of attRows) {
            attMap.set(String(a.pr_employee_id), a);
        }

        // Assemble summary in memory (instant O(N))
        const summaryData = [];
        const totalDays = lastDay || 30;

        for (const emp of employees) {
            const empIdKey = String(emp.id);
            const busIdKey = String(emp.pr_employee_id);

            const savedPayroll = payrollMap.get(empIdKey) || payrollMap.get(busIdKey);
            const salaryStruct = salaryMap.get(empIdKey) || salaryMap.get(busIdKey);
            const advanceDeductionAmount = advDedMap.get(empIdKey) || advDedMap.get(busIdKey) || 0;
            const baseSalary = parseFloat(savedPayroll?.pr_ctc_monthly || salaryStruct?.pr_ctc_monthly || '0');

            let earnedSalary = 0;
            let presentDays = 0;
            let absentDays = 0;
            let clDays = 0;
            let netSalary = 0;

            if (savedPayroll) {
                earnedSalary = parseFloat(savedPayroll.pr_gross_salary || '0');
                presentDays = parseFloat(savedPayroll.pr_present_days || '0');
                absentDays = parseFloat(savedPayroll.pr_lop_days || '0');
                clDays = parseFloat(savedPayroll.pr_paid_leave_days || '0');
                const ded = parseFloat(savedPayroll.pr_advance_deduction || advanceDeductionAmount || '0');
                netSalary = parseFloat(savedPayroll.pr_net_salary || Math.max(0, earnedSalary - ded));
            } else {
                const att = attMap.get(empIdKey) || attMap.get(busIdKey);
                presentDays = att ? parseFloat(att.present_days || '0') : 0;
                absentDays = att ? parseFloat(att.absent_days || '0') : Math.max(0, totalDays - presentDays);
                clDays = att ? parseFloat(att.cl_days || '0') : 0;

                earnedSalary = totalDays > 0 && presentDays > 0
                    ? Math.round((baseSalary / totalDays) * presentDays * 100) / 100
                    : baseSalary;
                netSalary = Math.max(0, earnedSalary - advanceDeductionAmount);
            }

            if (baseSalary === 0 && earnedSalary === 0 && advanceDeductionAmount === 0) {
                continue;
            }

            summaryData.push({
                employee_id: emp.id,
                employee_code: emp.pr_employee_code,
                employee_manual_id: emp.pr_employee_id,
                first_name: emp.pr_first_name,
                middle_name: emp.pr_middle_name,
                last_name: emp.pr_last_name,
                department_id: emp.pr_department_id,
                salary: baseSalary,
                earned_salary: earnedSalary,
                present_days: presentDays,
                absent_days: absentDays,
                cl_days: clDays,
                total_deduction: advanceDeductionAmount,
                net_salary: netSalary
            });
        }

        return NextResponse.json({ success: true, data: summaryData });
    } catch (error: any) {
        console.error('Error in salary deduction summary:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    }
}
