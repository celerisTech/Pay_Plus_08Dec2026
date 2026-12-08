import { NextResponse } from 'next/server';
import pool from '@/lib/db';
import { RowDataPacket } from 'mysql2/promise';
import { verifyAuth } from '@/app/api/utils/auth';
import {
  ensureOTLedgerTables,
  getEmployeeUnpaidOTSummary,
  recordOTPayout,
  upsertMonthlyEarnedOT,
} from '@/lib/db-ot-ledger';

export async function GET(request: Request) {
  try {
    const auth = await verifyAuth(request);
    if (!auth.authenticated) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    await ensureOTLedgerTables();

    const { searchParams } = new URL(request.url);
    const companyId = Number(searchParams.get('companyId') || auth.user?.companyId || 1);
    const employeeIdParam = searchParams.get('employeeId');
    const upToMonth = searchParams.get('month') || undefined;

    if (employeeIdParam) {
      const employeeId = Number(employeeIdParam);
      const summary = await getEmployeeUnpaidOTSummary(companyId, employeeId, upToMonth);
      const [historyRows] = await pool.query<RowDataPacket[]>(
        `SELECT * FROM pr_ot_payout_history
         WHERE pr_company_id = ? AND pr_employee_id = ?
         ORDER BY created_at DESC LIMIT 50`,
        [companyId, employeeId]
      );
      return NextResponse.json({
        success: true,
        ...summary,
        history: historyRows,
      });
    }

    // Company-wide summary: join employee master with aggregated OT ledger
    const monthFilterSql = upToMonth ? ' AND l.pr_month = ?' : '';
    const queryParams: (number | string)[] = upToMonth
      ? [companyId, upToMonth, companyId]
      : [companyId, companyId];

    const [empRows] = await pool.query<RowDataPacket[]>(
      `SELECT
         COALESCE(NULLIF(e.pr_employee_id, 0), e.id) AS pr_employee_id,
         e.pr_first_name,
         e.pr_middle_name,
         e.pr_last_name,
         COALESCE(dept.pr_department_name, '') AS pr_department_name,
         COALESCE(desig.pr_designation_name, '') AS pr_designation_name,
         COALESCE(SUM(l.pr_earned_ot_hours), 0) AS total_earned_hours,
         COALESCE(SUM(l.pr_earned_ot_amount), 0) AS total_earned_amount,
         COALESCE(SUM(l.pr_paid_ot_amount), 0) AS total_paid_amount,
         COUNT(CASE WHEN (l.pr_earned_ot_amount - l.pr_paid_ot_amount) > 0.01 THEN 1 END) AS unpaid_months_count
       FROM pr_employee_master e
       LEFT JOIN pr_department_master dept ON e.pr_department_id = dept.pr_department_id
       LEFT JOIN pr_designation_master desig ON e.pr_designation_id = desig.pr_designation_id
       LEFT JOIN pr_ot_ledger l
         ON l.pr_company_id = ? AND l.pr_employee_id = COALESCE(NULLIF(e.pr_employee_id, 0), e.id)${monthFilterSql}
       WHERE (e.pr_company_id = ? OR e.pr_company_id IS NULL)
         AND (e.pr_is_active = 1 OR e.pr_is_active IS NULL)
       GROUP BY COALESCE(NULLIF(e.pr_employee_id, 0), e.id), e.pr_first_name, e.pr_middle_name, e.pr_last_name, dept.pr_department_name, desig.pr_designation_name
       ORDER BY (COALESCE(SUM(l.pr_earned_ot_amount), 0) - COALESCE(SUM(l.pr_paid_ot_amount), 0)) DESC, e.pr_first_name ASC`,
      queryParams
    );

    const employees = empRows.map((r) => {
      const earned = Number(r.total_earned_amount || 0);
      const paid = Number(r.total_paid_amount || 0);
      const unpaid = Math.max(0, Math.round((earned - paid) * 100) / 100);
      return {
        pr_employee_id: Number(r.pr_employee_id),
        name: [r.pr_first_name, r.pr_middle_name, r.pr_last_name].filter(Boolean).join(' '),
        department: r.pr_department_name || '',
        designation: r.pr_designation_name || '',
        totalEarnedHours: Number(r.total_earned_hours || 0),
        totalEarnedAmount: Math.round(earned * 100) / 100,
        totalPaidAmount: Math.round(paid * 100) / 100,
        unpaidBalance: unpaid,
        unpaidMonthsCount: Number(r.unpaid_months_count || 0),
      };
    });

    return NextResponse.json({
      success: true,
      employees,
    });
  } catch (error) {
    console.error('Error in GET /api/payroll/ot-payout:', error);
    return NextResponse.json(
      { error: 'Failed to load OT payout data' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const auth = await verifyAuth(request);
    if (!auth.authenticated) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    await ensureOTLedgerTables();
    const body = await request.json();
    const companyId = Number(body.companyId || auth.user?.companyId || 1);
    const action = body.action || 'payout';

    if (action === 'sync_month') {
      const { employeeId, month, earnedHours, earnedAmount, remarks } = body;
      if (!employeeId || !month) {
        return NextResponse.json(
          { error: 'employeeId and month are required' },
          { status: 400 }
        );
      }
      await upsertMonthlyEarnedOT({
        companyId,
        employeeId: Number(employeeId),
        month: String(month),
        earnedHours: Number(earnedHours || 0),
        earnedAmount: Number(earnedAmount || 0),
        remarks: remarks ?? null,
      });
      const summary = await getEmployeeUnpaidOTSummary(companyId, Number(employeeId));
      return NextResponse.json({ success: true, ...summary });
    }

    if (action === 'payout') {
      const { employeeId, payoutMonth, payoutAmount, payoutChannel, remarks } = body;
      if (!employeeId || !payoutMonth || payoutAmount === undefined) {
        return NextResponse.json(
          { error: 'employeeId, payoutMonth, and payoutAmount are required' },
          { status: 400 }
        );
      }
      const result = await recordOTPayout({
        companyId,
        employeeId: Number(employeeId),
        payoutMonth: String(payoutMonth),
        payoutAmount: Number(payoutAmount),
        payoutChannel:
          payoutChannel === 'salary_calculation' ? 'salary_calculation' : 'standalone_page',
        remarks: remarks ?? null,
      });
      return NextResponse.json({ success: true, ...result });
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
  } catch (error) {
    console.error('Error in POST /api/payroll/ot-payout:', error);
    return NextResponse.json(
      { error: 'Failed to process OT payout' },
      { status: 500 }
    );
  }
}
