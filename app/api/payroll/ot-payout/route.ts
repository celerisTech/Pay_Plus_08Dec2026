import { NextResponse } from 'next/server';
import pool from '@/lib/db';
import { RowDataPacket } from 'mysql2/promise';
import { verifyAuth, checkPermission } from '@/app/api/utils/auth';
import {
  ensureOTLedgerTables,
  getEmployeeUnpaidOTSummary,
  getSalaryOTDecisions,
  recordOTPayout,
  resolveCanonicalLedgerEmpId,
  syncCompanyMonthEarnedOT,
  upsertMonthlyEarnedOT,
  upsertSalaryOTDecision,
} from '@/lib/db-ot-ledger';

export async function GET(request: Request) {
  try {
    const auth = await verifyAuth(request);
    if (!auth.authenticated) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const canView =
      (await checkPermission(auth.user, 'OT_AMOUNT', 'view')) ||
      (await checkPermission(auth.user, 'PAYROLL', 'view'));
    if (!canView) {
      return NextResponse.json({ error: 'Permission Denied' }, { status: 403 });
    }

    await ensureOTLedgerTables();

    const { searchParams } = new URL(request.url);
    const companyId = Number(searchParams.get('companyId') || auth.user?.companyId || 1);
    const employeeIdParam = searchParams.get('employeeId');
    const upToMonth = searchParams.get('month') || undefined;
    const fromMonth = searchParams.get('fromMonth') || undefined;
    const toMonth = searchParams.get('toMonth') || undefined;

    if (employeeIdParam) {
      const rawEmpId = Number(employeeIdParam);
      const employeeId = await resolveCanonicalLedgerEmpId(companyId, rawEmpId);
      const summary = await getEmployeeUnpaidOTSummary(companyId, employeeId, upToMonth);
      const decisionMonth = upToMonth || new Date().toISOString().slice(0, 7);
      const decisionsMap = await getSalaryOTDecisions(companyId, decisionMonth);
      const dec = decisionsMap.get(employeeId);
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
        salaryDecision: dec?.decision || null,
        salaryDecisionAmount: dec ? dec.amount : null,
      });
    }

    // Company-wide summary: join employee master with aggregated OT ledger
    let monthFilterSql = '';
    const joinParams: (number | string)[] = [companyId];
    if (fromMonth || toMonth) {
      if (fromMonth && toMonth && fromMonth === toMonth) {
        monthFilterSql += ' AND l.pr_month <= ?';
        joinParams.push(toMonth);
      } else {
        if (fromMonth) {
          monthFilterSql += ' AND l.pr_month >= ?';
          joinParams.push(fromMonth);
        }
        if (toMonth) {
          monthFilterSql += ' AND l.pr_month <= ?';
          joinParams.push(toMonth);
        }
      }
    } else if (upToMonth) {
      monthFilterSql = ' AND l.pr_month <= ?';
      joinParams.push(upToMonth);
    }
    const queryParams: (number | string)[] = [...joinParams, companyId];

    const [empRows] = await pool.query<RowDataPacket[]>(
      `SELECT
         COALESCE(NULLIF(e.pr_employee_id, 0), e.id) AS pr_employee_id,
         COALESCE(UPPER(NULLIF(TRIM(e.pr_salary_type), '')), 'MONTHLY') AS pr_salary_type,
         e.pr_department_id,
         e.pr_subcategory_id,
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
         AND UPPER(COALESCE(e.pr_ot_applicable, 'NO')) = 'YES'
       GROUP BY COALESCE(NULLIF(e.pr_employee_id, 0), e.id), COALESCE(UPPER(NULLIF(TRIM(e.pr_salary_type), '')), 'MONTHLY'), e.pr_department_id, e.pr_subcategory_id, e.pr_first_name, e.pr_middle_name, e.pr_last_name, dept.pr_department_name, desig.pr_designation_name
       ORDER BY (COALESCE(SUM(l.pr_earned_ot_amount), 0) - COALESCE(SUM(l.pr_paid_ot_amount), 0)) DESC, e.pr_first_name ASC`,
      queryParams
    );

    const decisionMonth = toMonth || upToMonth || new Date().toISOString().slice(0, 7);
    const decisionsMap = await getSalaryOTDecisions(companyId, decisionMonth);

    const employees = empRows.map((r) => {
      const empId = Number(r.pr_employee_id);
      const earned = Number(r.total_earned_amount || 0);
      const paid = Number(r.total_paid_amount || 0);
      const unpaid = Math.max(0, Math.round((earned - paid) * 100) / 100);
      const dec = decisionsMap.get(empId);
      return {
        pr_employee_id: empId,
        salaryType: String(r.pr_salary_type || 'MONTHLY').toUpperCase(),
        departmentId: r.pr_department_id ? Number(r.pr_department_id) : null,
        subdepartmentId: r.pr_subcategory_id ? Number(r.pr_subcategory_id) : null,
        name: [r.pr_first_name, r.pr_middle_name, r.pr_last_name].filter(Boolean).join(' '),
        department: r.pr_department_name || '',
        designation: r.pr_designation_name || '',
        totalEarnedHours: Number(r.total_earned_hours || 0),
        totalEarnedAmount: Math.round(earned * 100) / 100,
        totalPaidAmount: Math.round(paid * 100) / 100,
        unpaidBalance: unpaid,
        unpaidMonthsCount: Number(r.unpaid_months_count || 0),
        salaryDecision: dec?.decision || null,
        salaryDecisionAmount: dec ? dec.amount : null,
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
    const canWrite =
      (await checkPermission(auth.user, 'OT_AMOUNT', 'create')) ||
      (await checkPermission(auth.user, 'OT_AMOUNT', 'edit')) ||
      (await checkPermission(auth.user, 'PAYROLL', 'create'));
    if (!canWrite) {
      return NextResponse.json({ error: 'Permission Denied' }, { status: 403 });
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
      const canonicalEmpId = await resolveCanonicalLedgerEmpId(companyId, Number(employeeId));
      await upsertMonthlyEarnedOT({
        companyId,
        employeeId: canonicalEmpId,
        month: String(month),
        earnedHours: Number(earnedHours || 0),
        earnedAmount: Number(earnedAmount || 0),
        remarks: remarks ?? null,
        changedBy: auth.user?.username || auth.user?.userId || 'SYSTEM',
      });
      const summary = await getEmployeeUnpaidOTSummary(companyId, canonicalEmpId);
      return NextResponse.json({ success: true, ...summary });
    }

    if (action === 'sync_company_month') {
      const { month, employeeIds } = body;
      if (!month) {
        return NextResponse.json({ error: 'month is required' }, { status: 400 });
      }
      const rawEmployeeIds = Array.isArray(employeeIds)
        ? employeeIds.map(Number).filter((n: number) => Number.isInteger(n) && n > 0)
        : undefined;
      const result = await syncCompanyMonthEarnedOT({
        companyId,
        month: String(month),
        rawEmployeeIds,
      });
      return NextResponse.json({ success: true, ...result });
    }

    if (action === 'payout') {
      const { employeeId, payoutMonth, payoutAmount, payoutChannel, remarks } = body;
      if (!employeeId || !payoutMonth || payoutAmount === undefined) {
        return NextResponse.json(
          { error: 'employeeId, payoutMonth, and payoutAmount are required' },
          { status: 400 }
        );
      }
      const canonicalEmpId = await resolveCanonicalLedgerEmpId(companyId, Number(employeeId));
      const result = await recordOTPayout({
        companyId,
        employeeId: canonicalEmpId,
        payoutMonth: String(payoutMonth),
        payoutAmount: Number(payoutAmount),
        payoutChannel:
          payoutChannel === 'salary_calculation' ? 'salary_calculation' : 'standalone_page',
        remarks: remarks ?? null,
        changedBy: auth.user?.username || auth.user?.userId || 'SYSTEM',
      });
      return NextResponse.json({ success: true, ...result });
    }

    if (action === 'salary_decision') {
      const { salaryMonth, items, employeeId, decision, amount, remarks } = body;
      if (!salaryMonth) {
        return NextResponse.json({ error: 'salaryMonth is required' }, { status: 400 });
      }
      const list = Array.isArray(items)
        ? items
        : employeeId && decision
          ? [{ employeeId, decision, amount, remarks }]
          : [];
      if (list.length === 0) {
        return NextResponse.json({ error: 'No salary decision items provided' }, { status: 400 });
      }
      const updatedEmpIds: number[] = [];
      for (const item of list) {
        if (!item.employeeId || !['full', 'partial', 'skip'].includes(item.decision)) continue;
        const canonicalEmpId = await resolveCanonicalLedgerEmpId(companyId, Number(item.employeeId));
        updatedEmpIds.push(canonicalEmpId);
        await upsertSalaryOTDecision({
          companyId,
          employeeId: canonicalEmpId,
          salaryMonth: String(salaryMonth),
          decision: item.decision,
          amount: item.decision === 'skip' ? 0 : Number(item.amount || 0),
          remarks: item.remarks ?? null,
          changedBy: auth.user?.username || auth.user?.userId || 'SYSTEM',
        });
      }
      if (updatedEmpIds.length > 0) {
        await syncCompanyMonthEarnedOT({
          companyId,
          month: String(salaryMonth),
          rawEmployeeIds: updatedEmpIds,
          onlyIfMissing: true,
        }).catch((err) => {
          console.error('Failed to auto-sync missing OT ledger on salary_decision:', err);
        });
      }
      return NextResponse.json({ success: true, updated: list.length });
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
