import pool from '@/lib/db';
import { RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import {
  calculatePayrollOvertime,
  OvertimeRuleRecord,
  resolveEffectiveFullDayHours,
} from '@/lib/centralized-ot-calculator';
import { enrichPayrollAttendanceRecords } from '@/lib/payroll-attendance-enrichment';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';
import { logActivity } from '@/lib/activity-logger';

export interface OTLedgerRow {
  id: number;
  pr_company_id: number;
  pr_employee_id: number;
  pr_month: string;
  pr_earned_ot_hours: number;
  pr_earned_ot_amount: number;
  pr_paid_ot_amount: number;
  pr_payout_source: string;
  pr_payout_date: string | null;
  pr_remarks: string | null;
}

export interface OTPayoutHistoryRow {
  id: number;
  pr_company_id: number;
  pr_employee_id: number;
  pr_payout_month: string;
  pr_payout_amount: number;
  pr_payout_type: 'full' | 'partial';
  pr_payout_channel: 'salary_calculation' | 'standalone_page';
  pr_remarks: string | null;
  created_at: string;
}

let tablesEnsured = false;

export async function ensureOTLedgerTables(): Promise<void> {
  if (tablesEnsured) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS pr_ot_ledger (
      id INT AUTO_INCREMENT PRIMARY KEY,
      pr_company_id INT NOT NULL,
      pr_employee_id INT NOT NULL,
      pr_month VARCHAR(7) NOT NULL,
      pr_earned_ot_hours DECIMAL(10,2) NOT NULL DEFAULT 0,
      pr_earned_ot_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
      pr_paid_ot_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
      pr_payout_source VARCHAR(50) NOT NULL DEFAULT 'pending',
      pr_payout_date DATE NULL,
      pr_remarks VARCHAR(255) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_company_emp_month (pr_company_id, pr_employee_id, pr_month),
      INDEX idx_company_emp (pr_company_id, pr_employee_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS pr_ot_payout_history (
      id INT AUTO_INCREMENT PRIMARY KEY,
      pr_company_id INT NOT NULL,
      pr_employee_id INT NOT NULL,
      pr_payout_month VARCHAR(7) NOT NULL,
      pr_payout_amount DECIMAL(12,2) NOT NULL,
      pr_payout_type ENUM('full', 'partial') NOT NULL DEFAULT 'full',
      pr_payout_channel ENUM('salary_calculation', 'standalone_page') NOT NULL DEFAULT 'standalone_page',
      pr_remarks VARCHAR(255) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_payout_company_emp (pr_company_id, pr_employee_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS pr_ot_payout_settings (
      pr_company_id INT PRIMARY KEY,
      pr_ot_payout_mode ENUM('auto_include', 'ask_before_salary', 'standalone_only') NOT NULL DEFAULT 'ask_before_salary',
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS pr_ot_salary_decisions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      pr_company_id INT NOT NULL,
      pr_employee_id INT NOT NULL,
      pr_salary_month VARCHAR(7) NOT NULL,
      pr_decision ENUM('full', 'partial', 'skip') NOT NULL,
      pr_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      pr_remarks VARCHAR(255) NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_comp_emp_month (pr_company_id, pr_employee_id, pr_salary_month)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  tablesEnsured = true;
}

export type SalaryOTDecisionType = 'full' | 'partial' | 'skip';

export interface SalaryOTDecision {
  employeeId: number;
  decision: SalaryOTDecisionType;
  amount: number;
  remarks: string | null;
}

export async function upsertSalaryOTDecision(params: {
  companyId: number;
  employeeId: number;
  salaryMonth: string;
  decision: SalaryOTDecisionType;
  amount: number;
  remarks?: string | null;
  changedBy?: string | number | null;
}): Promise<void> {
  await ensureOTLedgerTables();
  const { companyId, employeeId, salaryMonth, decision, amount, remarks = null, changedBy = 'SYSTEM' } = params;
  const [oldRows] = await pool.query<RowDataPacket[]>(
    `SELECT * FROM pr_ot_salary_decisions WHERE pr_company_id = ? AND pr_employee_id = ? AND pr_salary_month = ? LIMIT 1`,
    [companyId, employeeId, salaryMonth]
  );
  const [res] = await pool.query<ResultSetHeader>(
    `INSERT INTO pr_ot_salary_decisions (pr_company_id, pr_employee_id, pr_salary_month, pr_decision, pr_amount, pr_remarks)
     VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       pr_decision = VALUES(pr_decision),
       pr_amount = VALUES(pr_amount),
       pr_remarks = VALUES(pr_remarks)`,
    [companyId, employeeId, salaryMonth, decision, amount, remarks]
  );
  const oldRow = oldRows?.[0] ?? null;
  await logActivity(
    companyId,
    'OT Ledger',
    'pr_ot_salary_decisions',
    oldRow?.id || res.insertId || `${companyId}_${employeeId}_${salaryMonth}`,
    oldRow ? 'UPDATE' : 'INSERT',
    oldRow,
    { pr_company_id: companyId, pr_employee_id: employeeId, pr_salary_month: salaryMonth, pr_decision: decision, pr_amount: amount, pr_remarks: remarks },
    changedBy,
    employeeId,
    'pr_ot_salary_decisions_activity_logs'
  );
}

export async function getSalaryOTDecisions(
  companyId: number,
  salaryMonth: string
): Promise<Map<number, SalaryOTDecision>> {
  await ensureOTLedgerTables();
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT pr_employee_id, pr_decision, pr_amount, pr_remarks
     FROM pr_ot_salary_decisions
     WHERE pr_company_id = ? AND pr_salary_month = ?`,
    [companyId, salaryMonth]
  );
  const map = new Map<number, SalaryOTDecision>();
  for (const r of rows) {
    map.set(Number(r.pr_employee_id), {
      employeeId: Number(r.pr_employee_id),
      decision: r.pr_decision as SalaryOTDecisionType,
      amount: Number(r.pr_amount || 0),
      remarks: r.pr_remarks ?? null,
    });
  }
  return map;
}

export type OTPayoutMode = 'auto_include' | 'ask_before_salary' | 'standalone_only';

export async function getOTPayoutMode(companyId: number): Promise<OTPayoutMode> {
  await ensureOTLedgerTables();
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT pr_ot_payout_mode FROM pr_ot_payout_settings WHERE pr_company_id = ? LIMIT 1`,
    [companyId]
  );
  if (rows.length > 0 && rows[0].pr_ot_payout_mode) {
    return rows[0].pr_ot_payout_mode as OTPayoutMode;
  }
  return 'ask_before_salary';
}

export async function setOTPayoutMode(companyId: number, mode: OTPayoutMode, changedBy: string | number | null = 'SYSTEM'): Promise<void> {
  await ensureOTLedgerTables();
  const [oldRows] = await pool.query<RowDataPacket[]>(
    `SELECT * FROM pr_ot_payout_settings WHERE pr_company_id = ? LIMIT 1`,
    [companyId]
  );
  await pool.query(
    `INSERT INTO pr_ot_payout_settings (pr_company_id, pr_ot_payout_mode)
     VALUES (?, ?)
     ON DUPLICATE KEY UPDATE pr_ot_payout_mode = VALUES(pr_ot_payout_mode)`,
    [companyId, mode]
  );
  const oldRow = oldRows?.[0] ?? null;
  await logActivity(
    companyId,
    'OT Payout Settings',
    'pr_ot_payout_settings',
    companyId,
    oldRow ? 'UPDATE' : 'INSERT',
    oldRow,
    { pr_company_id: companyId, pr_ot_payout_mode: mode },
    changedBy,
    null,
    'pr_ot_payout_settings_activity_logs'
  );
}

/**
 * Upsert monthly earned OT for an employee into pr_ot_ledger.
 * Preserves any pr_paid_ot_amount already recorded for that month.
 */
export async function upsertMonthlyEarnedOT(params: {
  companyId: number;
  employeeId: number;
  month: string;
  earnedHours: number;
  earnedAmount: number;
  remarks?: string | null;
  changedBy?: string | number | null;
}): Promise<void> {
  await ensureOTLedgerTables();
  const { companyId, employeeId, month, earnedHours, earnedAmount, remarks, changedBy = 'SYSTEM' } = params;
  const [oldRows] = await pool.query<RowDataPacket[]>(
    `SELECT * FROM pr_ot_ledger WHERE pr_company_id = ? AND pr_employee_id = ? AND pr_month = ? LIMIT 1`,
    [companyId, employeeId, month]
  );
  const [res] = await pool.query<ResultSetHeader>(
    `INSERT INTO pr_ot_ledger
       (pr_company_id, pr_employee_id, pr_month, pr_earned_ot_hours, pr_earned_ot_amount, pr_remarks)
     VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       pr_earned_ot_hours = VALUES(pr_earned_ot_hours),
       pr_earned_ot_amount = VALUES(pr_earned_ot_amount),
       pr_remarks = COALESCE(VALUES(pr_remarks), pr_remarks)`,
    [companyId, employeeId, month, earnedHours, earnedAmount, remarks ?? null]
  );
  const oldRow = oldRows?.[0] ?? null;
  await logActivity(
    companyId,
    'OT Ledger',
    'pr_ot_ledger',
    oldRow?.id || res.insertId || `${companyId}_${employeeId}_${month}`,
    oldRow ? 'UPDATE' : 'INSERT',
    oldRow,
    { pr_company_id: companyId, pr_employee_id: employeeId, pr_month: month, pr_earned_ot_hours: earnedHours, pr_earned_ot_amount: earnedAmount, pr_remarks: remarks ?? oldRow?.pr_remarks ?? null },
    changedBy,
    employeeId,
    'pr_ot_ledger_activity_logs'
  );
}

/**
 * Get accumulated unpaid OT balance for an employee (optionally up to a target month).
 */
export async function getEmployeeUnpaidOTSummary(
  companyId: number,
  employeeId: number,
  upToMonth?: string
): Promise<{
  totalEarned: number;
  totalPaid: number;
  unpaidBalance: number;
  months: OTLedgerRow[];
}> {
  await ensureOTLedgerTables();
  const params: (number | string)[] = [companyId, employeeId];
  let monthFilter = '';
  if (upToMonth) {
    monthFilter = ' AND pr_month <= ?';
    params.push(upToMonth);
  }

  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT * FROM pr_ot_ledger
     WHERE pr_company_id = ? AND pr_employee_id = ?${monthFilter}
     ORDER BY pr_month ASC`,
    params
  );

  let totalEarned = 0;
  let totalPaid = 0;
  const months: OTLedgerRow[] = rows.map((r) => {
    const earned = Number(r.pr_earned_ot_amount || 0);
    const paid = Number(r.pr_paid_ot_amount || 0);
    totalEarned += earned;
    totalPaid += paid;
    return {
      id: Number(r.id),
      pr_company_id: Number(r.pr_company_id),
      pr_employee_id: Number(r.pr_employee_id),
      pr_month: String(r.pr_month),
      pr_earned_ot_hours: Number(r.pr_earned_ot_hours || 0),
      pr_earned_ot_amount: earned,
      pr_paid_ot_amount: paid,
      pr_payout_source: String(r.pr_payout_source || 'pending'),
      pr_payout_date: r.pr_payout_date ? String(r.pr_payout_date) : null,
      pr_remarks: r.pr_remarks ? String(r.pr_remarks) : null,
    };
  });

  const unpaidBalance = Math.max(0, Math.round((totalEarned - totalPaid) * 100) / 100);
  return {
    totalEarned: Math.round(totalEarned * 100) / 100,
    totalPaid: Math.round(totalPaid * 100) / 100,
    unpaidBalance,
    months,
  };
}

/**
 * Record an OT payout (full or partial) and allocate FIFO across unpaid months in pr_ot_ledger.
 */
export async function recordOTPayout(params: {
  companyId: number;
  employeeId: number;
  payoutMonth: string;
  payoutAmount: number;
  payoutChannel: 'salary_calculation' | 'standalone_page';
  remarks?: string | null;
  changedBy?: string | number | null;
}): Promise<{ paidAmount: number; remainingBalance: number }> {
  await ensureOTLedgerTables();
  const { companyId, employeeId, payoutMonth, payoutAmount, payoutChannel, remarks, changedBy = 'SYSTEM' } = params;

  if (payoutAmount <= 0) {
    const summary = await getEmployeeUnpaidOTSummary(companyId, employeeId);
    return { paidAmount: 0, remainingBalance: summary.unpaidBalance };
  }

  const summary = await getEmployeeUnpaidOTSummary(companyId, employeeId);
  const actualPay = Math.min(payoutAmount, summary.unpaidBalance);
  if (actualPay <= 0) {
    return { paidAmount: 0, remainingBalance: summary.unpaidBalance };
  }

  const payoutType: 'full' | 'partial' =
    Math.abs(actualPay - summary.unpaidBalance) < 0.01 ? 'full' : 'partial';

  let remainingToAllocate = actualPay;
  const today = new Date().toISOString().slice(0, 10);

  for (const row of summary.months) {
    if (remainingToAllocate <= 0) break;
    const unpaidForMonth = Math.max(0, Math.round((row.pr_earned_ot_amount - row.pr_paid_ot_amount) * 100) / 100);
    if (unpaidForMonth <= 0) continue;

    const allocate = Math.min(remainingToAllocate, unpaidForMonth);
    const newPaid = Math.round((row.pr_paid_ot_amount + allocate) * 100) / 100;
    const isMonthFullyPaid = Math.abs(newPaid - row.pr_earned_ot_amount) < 0.01;
    const sourceLabel =
      payoutChannel === 'salary_calculation'
        ? isMonthFullyPaid
          ? 'salary'
          : 'partial_salary'
        : isMonthFullyPaid
          ? 'standalone_payout'
          : 'partial_standalone';

    await pool.query(
      `UPDATE pr_ot_ledger
       SET pr_paid_ot_amount = ?, pr_payout_source = ?, pr_payout_date = ?
       WHERE id = ?`,
      [newPaid, sourceLabel, today, row.id]
    );

    await logActivity(
      companyId,
      'OT Ledger',
      'pr_ot_ledger',
      row.id,
      'UPDATE',
      row,
      { ...row, pr_paid_ot_amount: newPaid, pr_payout_source: sourceLabel, pr_payout_date: today },
      changedBy,
      employeeId,
      'pr_ot_ledger_activity_logs'
    );

    remainingToAllocate = Math.round((remainingToAllocate - allocate) * 100) / 100;
  }

  const [histRes] = await pool.query<ResultSetHeader>(
    `INSERT INTO pr_ot_payout_history
       (pr_company_id, pr_employee_id, pr_payout_month, pr_payout_amount, pr_payout_type, pr_payout_channel, pr_remarks)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [companyId, employeeId, payoutMonth, actualPay, payoutType, payoutChannel, remarks ?? null]
  );

  await logActivity(
    companyId,
    'OT Payout',
    'pr_ot_payout_history',
    histRes.insertId,
    'INSERT',
    null,
    { id: histRes.insertId, pr_company_id: companyId, pr_employee_id: employeeId, pr_payout_month: payoutMonth, pr_payout_amount: actualPay, pr_payout_type: payoutType, pr_payout_channel: payoutChannel, pr_remarks: remarks ?? null },
    changedBy,
    employeeId,
    'pr_ot_payout_history_activity_logs'
  );

  const updated = await getEmployeeUnpaidOTSummary(companyId, employeeId);
  return {
    paidAmount: actualPay,
    remainingBalance: updated.unpaidBalance,
  };
}

/**
 * Reverse previously recorded OT payouts (e.g., when a payroll record is re-saved with less/zero OT or deleted).
 * Keeps pr_ot_ledger and pr_ot_payout_history consistent without producing negative amounts.
 */
export async function reverseOTPayout(params: {
  companyId: number;
  employeeId: number;
  payoutMonth: string;
  reverseAmount: number;
  payoutChannel?: 'salary_calculation' | 'standalone_page';
  changedBy?: string | number | null;
}): Promise<{ reversedAmount: number; remainingBalance: number }> {
  await ensureOTLedgerTables();
  const {
    companyId,
    employeeId,
    payoutMonth,
    reverseAmount,
    payoutChannel = 'salary_calculation',
    changedBy = 'SYSTEM',
  } = params;

  const targetReverse = Math.round(Number(reverseAmount || 0) * 100) / 100;
  if (targetReverse <= 0) {
    const summary = await getEmployeeUnpaidOTSummary(companyId, employeeId);
    return { reversedAmount: 0, remainingBalance: summary.unpaidBalance };
  }

  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT * FROM pr_ot_ledger
     WHERE pr_company_id = ? AND pr_employee_id = ? AND pr_paid_ot_amount > 0
     ORDER BY CASE WHEN pr_month = ? THEN 0 ELSE 1 END ASC, pr_month DESC`,
    [companyId, employeeId, payoutMonth]
  );

  let remainingToReverse = targetReverse;
  let actualReversed = 0;

  for (const row of rows || []) {
    if (remainingToReverse <= 0) break;
    const paid = Number(row.pr_paid_ot_amount || 0);
    if (paid <= 0) continue;

    const deduct = Math.min(remainingToReverse, paid);
    const newPaid = Math.max(0, Math.round((paid - deduct) * 100) / 100);
    const earned = Number(row.pr_earned_ot_amount || 0);
    const isFullyPaid = earned > 0 && Math.abs(newPaid - earned) < 0.01;
    const newSource =
      newPaid <= 0
        ? 'pending'
        : isFullyPaid
          ? 'salary'
          : 'partial_salary';

    await pool.query(
      `UPDATE pr_ot_ledger
       SET pr_paid_ot_amount = ?, pr_payout_source = ?, pr_payout_date = CASE WHEN ? <= 0 THEN NULL ELSE pr_payout_date END
       WHERE id = ?`,
      [newPaid, newSource, newPaid, row.id]
    );

    await logActivity(
      companyId,
      'OT Ledger',
      'pr_ot_ledger',
      row.id,
      'UPDATE',
      row,
      { ...row, pr_paid_ot_amount: newPaid, pr_payout_source: newSource, pr_payout_date: newPaid <= 0 ? null : row.pr_payout_date },
      changedBy,
      employeeId,
      'pr_ot_ledger_activity_logs'
    );

    remainingToReverse = Math.round((remainingToReverse - deduct) * 100) / 100;
    actualReversed = Math.round((actualReversed + deduct) * 100) / 100;
  }

  if (actualReversed > 0) {
    const [histRows] = await pool.query<RowDataPacket[]>(
      `SELECT *
       FROM pr_ot_payout_history
       WHERE pr_company_id = ? AND pr_employee_id = ? AND pr_payout_channel = ?
       ORDER BY CASE WHEN pr_payout_month = ? THEN 0 ELSE 1 END ASC, id DESC`,
      [companyId, employeeId, payoutChannel, payoutMonth]
    );

    let histRemaining = actualReversed;
    for (const h of histRows || []) {
      if (histRemaining <= 0) break;
      const amt = Number(h.pr_payout_amount || 0);
      if (amt <= 0) continue;
      if (amt <= histRemaining + 0.009) {
        await pool.query(`DELETE FROM pr_ot_payout_history WHERE id = ?`, [h.id]);
        await logActivity(
          companyId,
          'OT Payout',
          'pr_ot_payout_history',
          h.id,
          'DELETE',
          h,
          null,
          changedBy,
          employeeId,
          'pr_ot_payout_history_activity_logs'
        );
        histRemaining = Math.max(0, Math.round((histRemaining - amt) * 100) / 100);
      } else {
        const reduced = Math.round((amt - histRemaining) * 100) / 100;
        await pool.query(
          `UPDATE pr_ot_payout_history SET pr_payout_amount = ?, pr_payout_type = 'partial' WHERE id = ?`,
          [reduced, h.id]
        );
        await logActivity(
          companyId,
          'OT Payout',
          'pr_ot_payout_history',
          h.id,
          'UPDATE',
          h,
          { ...h, pr_payout_amount: reduced, pr_payout_type: 'partial' },
          changedBy,
          employeeId,
          'pr_ot_payout_history_activity_logs'
        );
        histRemaining = 0;
      }
    }
  }

  const updated = await getEmployeeUnpaidOTSummary(companyId, employeeId);
  return {
    reversedAmount: actualReversed,
    remainingBalance: updated.unpaidBalance,
  };
}

/**
 * Resolve any employee identifier (pr_employee_master.id OR pr_employee_id)
 * to the canonical ledger employee ID: COALESCE(NULLIF(pr_employee_id, 0), id).
 */
export async function resolveCanonicalLedgerEmpId(
  companyId: number | null | undefined,
  rawEmployeeId: number
): Promise<number> {
  if (!rawEmployeeId || !Number.isFinite(rawEmployeeId)) return rawEmployeeId;
  try {
    const params: (number | string)[] = [rawEmployeeId, rawEmployeeId];
    let companyFilter = '';
    if (companyId) {
      companyFilter = ' AND (pr_company_id = ? OR pr_company_id IS NULL)';
      params.push(companyId);
    }
    params.push(rawEmployeeId);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT COALESCE(NULLIF(pr_employee_id, 0), id) AS ledger_emp_id
       FROM pr_employee_master
       WHERE (id = ? OR pr_employee_id = ?)${companyFilter}
       ORDER BY (id = ?) DESC
       LIMIT 1`,
      params
    );
    if (rows && rows.length > 0 && rows[0].ledger_emp_id) {
      return Number(rows[0].ledger_emp_id);
    }
  } catch (err) {
    console.warn('resolveCanonicalLedgerEmpId fallback:', err);
  }
  return rawEmployeeId;
}

/**
 * Batch-resolve employee identifiers (id or pr_employee_id) to canonical ledger IDs and DB PKs.
 */
export async function resolveCanonicalLedgerEmpInfoBatch(
  companyId: number | null | undefined,
  rawEmployeeIds: number[]
): Promise<{
  rawToLedgerId: Map<number, number>;
  rawToEmpPk: Map<number, number>;
}> {
  const rawToLedgerId = new Map<number, number>();
  const rawToEmpPk = new Map<number, number>();
  const validIds = Array.from(new Set(rawEmployeeIds.filter((n) => Number.isInteger(n) && n > 0)));
  if (validIds.length === 0) return { rawToLedgerId, rawToEmpPk };

  try {
    const params: unknown[] = [validIds, validIds];
    let companyFilter = '';
    if (companyId) {
      companyFilter = ' AND (pr_company_id = ? OR pr_company_id IS NULL)';
      params.push(companyId);
    }
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, COALESCE(NULLIF(pr_employee_id, 0), id) AS ledger_emp_id, pr_employee_id
       FROM pr_employee_master
       WHERE (id IN (?) OR pr_employee_id IN (?))${companyFilter}`,
      params
    );
    for (const r of rows || []) {
      const pk = Number(r.id);
      const ledgerId = Number(r.ledger_emp_id || pk);
      const bizId = r.pr_employee_id != null ? Number(r.pr_employee_id) : 0;
      if (pk > 0) {
        rawToLedgerId.set(pk, ledgerId);
        rawToEmpPk.set(pk, pk);
      }
      if (bizId > 0 && !rawToLedgerId.has(bizId)) {
        rawToLedgerId.set(bizId, ledgerId);
        rawToEmpPk.set(bizId, pk);
      }
    }
  } catch (err) {
    console.warn('resolveCanonicalLedgerEmpInfoBatch fallback:', err);
  }

  for (const id of validIds) {
    if (!rawToLedgerId.has(id)) rawToLedgerId.set(id, id);
    if (!rawToEmpPk.has(id)) rawToEmpPk.set(id, id);
  }
  return { rawToLedgerId, rawToEmpPk };
}

export function getMonthsInDateRangeYM(fromDate: string, toDate: string): string[] {
  const startYM = String(fromDate || '').slice(0, 7);
  const endYM = String(toDate || fromDate || '').slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(startYM)) return [];
  if (!/^\d{4}-\d{2}$/.test(endYM) || endYM <= startYM) return [startYM];

  const months: string[] = [];
  let [y, m] = startYM.split('-').map(Number);
  const [endY, endM] = endYM.split('-').map(Number);
  while ((y < endY || (y === endY && m <= endM)) && months.length < 24) {
    months.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return months;
}

/**
 * Compute full-calendar-month earned OT hours & amount from attendance + OT rules for a set of employees & YYYY-MM months.
 */
export async function computeEmployeesMonthEarnedOTFromAttendance(params: {
  empPks: number[];
  months: string[];
}): Promise<Map<string, { earnedHours: number; earnedAmount: number; isOtAssigned: boolean }>> {
  const result = new Map<string, { earnedHours: number; earnedAmount: number; isOtAssigned: boolean }>();
  const cleanPks = Array.from(new Set(params.empPks.filter((n) => Number.isInteger(n) && n > 0)));
  const cleanMonths = Array.from(new Set(params.months.filter((m) => /^\d{4}-\d{2}$/.test(m)))).sort();
  if (cleanPks.length === 0 || cleanMonths.length === 0) return result;

  const firstMonth = cleanMonths[0];
  const lastMonth = cleanMonths[cleanMonths.length - 1];
  const [lastY, lastM] = lastMonth.split('-').map(Number);
  const lastDayOfEnd = new Date(lastY, lastM, 0).getDate();
  const rangeStart = `${firstMonth}-01`;
  const rangeEnd = `${lastMonth}-${String(lastDayOfEnd).padStart(2, '0')}`;

  const [empRows] = await pool.query<RowDataPacket[]>(
    `SELECT e.id, e.pr_employee_id, e.pr_company_id, e.pr_ot_applicable,
            e.pr_enable_custom_hours_salary, e.pr_full_day_hours AS emp_full_day_hours,
            DATE_FORMAT(e.pr_ot_date, '%Y-%m-%d') AS pr_ot_date_str,
            DATE_FORMAT(e.pr_date_of_joining, '%Y-%m-%d') AS pr_joining_date_str,
            COALESCE(c.pr_full_day_hours, 8) AS company_full_day_hours
     FROM pr_employee_master e
     LEFT JOIN pr_company_master c ON e.pr_company_id = c.pr_company_id
     WHERE e.id IN (?)`,
    [cleanPks]
  );
  if (!empRows || empRows.length === 0) return result;

  const empByPk = new Map<number, RowDataPacket>();
  const bizToPks = new Map<string, number[]>();
  const companyIds = new Set<number>();
  for (const emp of empRows) {
    const pk = Number(emp.id);
    empByPk.set(pk, emp);
    if (emp.pr_company_id) companyIds.add(Number(emp.pr_company_id));
    if (emp.pr_employee_id != null && String(emp.pr_employee_id) !== '') {
      const bizKey = String(emp.pr_employee_id);
      if (!bizToPks.has(bizKey)) bizToPks.set(bizKey, []);
      bizToPks.get(bizKey)!.push(pk);
    }
  }

  const allEmpKeys = Array.from(
    new Set(
      empRows.flatMap((e) => [e.id, e.pr_employee_id]).filter((v) => v != null && v !== '')
    )
  );

  const [ruleRowsRes, salRowsRes, attRowsRes] = await Promise.all([
    pool.query<RowDataPacket[]>(
      `SELECT *,
              DATE_FORMAT(pr_ot_date, '%Y-%m-%d') AS pr_ot_date_str,
              DATE_FORMAT(pr_created_at, '%Y-%m-%d') AS pr_created_at_str
       FROM pr_overtime_rules
       WHERE pr_attendance_id IS NULL
         AND (pr_employee_id IN (?) ${companyIds.size > 0 ? 'OR (pr_employee_id IS NULL AND pr_company_id IN (?))' : ''})
       ORDER BY CASE WHEN pr_employee_id IS NOT NULL THEN 0 ELSE 1 END ASC,
                CASE WHEN pr_ot_date IS NOT NULL THEN 0 ELSE 1 END ASC,
                COALESCE(DATE(pr_ot_date), DATE(pr_created_at)) DESC, pr_ot_rule_id DESC`,
      companyIds.size > 0 ? [allEmpKeys, Array.from(companyIds)] : [allEmpKeys]
    ).catch(() => [[] as RowDataPacket[]]),
    pool.query<RowDataPacket[]>(
      `SELECT ss.pr_employee_id, ss.pr_ot_rate_per_hour, ss.pr_hourly_rate,
              ss.pr_basic_salary, ss.pr_ctc_monthly, ss.pr_ot_applicable, e.id AS resolved_emp_pk
       FROM pr_salary_structure ss
       INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('ss', 'e', { preference: 'pk_first' })}
       WHERE e.id IN (?)
         AND ss.pr_is_active = 1
       ORDER BY ss.pr_effective_from DESC, ss.pr_salary_structure_id DESC`,
      [cleanPks]
    ).catch(() => [[] as RowDataPacket[]]),
    pool.query<RowDataPacket[]>(
      `SELECT a.pr_attendance_id, a.pr_employee_id, COALESCE(a.pr_company_id, e.pr_company_id) AS pr_company_id,
              DATE_FORMAT(a.pr_attendance_date, '%Y-%m-%d') AS pr_attendance_date,
              a.pr_check_in, a.pr_check_out,
              COALESCE(a.pr_work_hours, 0) AS pr_work_hours,
              COALESCE(a.pr_overtime_hours, 0) AS pr_overtime_hours,
              a.pr_attendance_detail, a.pr_punch_records, a.pr_created_by, a.pr_updated_by,
              COALESCE(NULLIF(c.pr_full_day_hours, 0), NULLIF(a.pr_full_day_hours, 0), 0) AS pr_full_day_hours,
              a.pr_status, e.id AS resolved_emp_pk
       FROM pr_attendance a
       INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('a', 'e', { preference: 'business_first' })}
       LEFT JOIN pr_company_master c ON COALESCE(a.pr_company_id, e.pr_company_id) = c.pr_company_id
       WHERE a.pr_attendance_date >= ? AND a.pr_attendance_date <= ?
         AND e.id IN (?)
       ORDER BY a.pr_attendance_date ASC`,
      [rangeStart, rangeEnd, cleanPks]
    ),
  ]);

  let shiftRows: RowDataPacket[] = [];
  try {
    const [saRows] = await pool.query<RowDataPacket[]>(
      `SELECT sa.pr_employee_id, DATE_FORMAT(sa.pr_from_date, '%Y-%m-%d') AS pr_from_date,
              DATE_FORMAT(sa.pr_to_date, '%Y-%m-%d') AS pr_to_date,
              s.pr_start_time, s.pr_end_time, s.pr_grace_out_minutes, s.pr_break_minutes,
              s.pr_is_night_shift, s.pr_is_saturday_short_day, s.pr_short_days,
              s.pr_saturday_start_time, s.pr_saturday_end_time, s.pr_saturday_grace_out_minutes,
              s.pr_saturday_full_day_hours, e.id AS resolved_emp_pk
       FROM pr_shift_assignment sa
       INNER JOIN pr_shift_master s ON sa.pr_shift_id = s.pr_shift_id
       INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('sa', 'e', { preference: 'business_first', companyCheck: false })}
       WHERE sa.pr_is_active = 1 AND s.pr_is_active = 1
         AND sa.pr_from_date <= ? AND sa.pr_to_date >= ?
         AND e.id IN (?)`,
      [rangeEnd, rangeStart, cleanPks]
    );
    shiftRows = saRows || [];
  } catch {
    try {
      const [saRows] = await pool.query<RowDataPacket[]>(
        `SELECT sa.pr_employee_id, DATE_FORMAT(sa.pr_from_date, '%Y-%m-%d') AS pr_from_date,
                DATE_FORMAT(sa.pr_to_date, '%Y-%m-%d') AS pr_to_date,
                s.pr_start_time, s.pr_end_time, s.pr_grace_out_minutes, s.pr_break_minutes,
                s.pr_is_night_shift, e.id AS resolved_emp_pk
         FROM pr_shift_assignment sa
         INNER JOIN pr_shift_master s ON sa.pr_shift_id = s.pr_shift_id
         INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('sa', 'e', { preference: 'business_first', companyCheck: false })}
         WHERE sa.pr_is_active = 1 AND s.pr_is_active = 1
           AND sa.pr_from_date <= ? AND sa.pr_to_date >= ?
           AND e.id IN (?)`,
        [rangeEnd, rangeStart, cleanPks]
      );
      shiftRows = saRows || [];
    } catch {}
  }

  const shiftMap = new Map<number, RowDataPacket[]>();
  for (const sa of shiftRows) {
    const pk = Number(sa.resolved_emp_pk);
    if (!shiftMap.has(pk)) shiftMap.set(pk, []);
    shiftMap.get(pk)!.push(sa);
  }

  const empRulesMap = new Map<number, OvertimeRuleRecord[]>();
  const compRulesMap = new Map<number, OvertimeRuleRecord[]>();
  for (const r of ruleRowsRes[0] || []) {
    if (r.pr_employee_id == null) {
      const cid = Number(r.pr_company_id || 0);
      if (cid > 0) {
        if (!compRulesMap.has(cid)) compRulesMap.set(cid, []);
        compRulesMap.get(cid)!.push(r as OvertimeRuleRecord);
      }
    } else {
      const idStr = String(r.pr_employee_id);
      const idNum = Number(r.pr_employee_id);
      const targetPks = new Set<number>();
      if (empByPk.has(idNum)) targetPks.add(idNum);
      for (const pk of bizToPks.get(idStr) || []) targetPks.add(pk);
      for (const pk of targetPks) {
        if (!empRulesMap.has(pk)) empRulesMap.set(pk, []);
        empRulesMap.get(pk)!.push(r as OvertimeRuleRecord);
      }
    }
  }

  const seenSalPk = new Set<number>();
  const salRateMap = new Map<number, number>();
  for (const sr of salRowsRes[0] || []) {
    const pk = Number(sr.resolved_emp_pk);
    if (seenSalPk.has(pk)) continue;
    seenSalPk.add(pk);
    const salOtRate = parseFloat(String(sr.pr_ot_rate_per_hour || '0')) || 0;
    const hrRate = parseFloat(String(sr.pr_hourly_rate || '0')) || 0;
    let resolvedSalRate = 0;
    if (salOtRate > 0) {
      resolvedSalRate = salOtRate;
    } else if (hrRate > 0) {
      resolvedSalRate = hrRate;
    } else {
      const basic = parseFloat(String(sr.pr_basic_salary || sr.pr_ctc_monthly || '0')) || 0;
      if (basic > 0) {
        resolvedSalRate = Math.round((basic / 26 / 8) * 100) / 100;
      }
    }
    if (resolvedSalRate > 0) {
      salRateMap.set(pk, resolvedSalRate);
    }
  }

  const dailyRows = attRowsRes[0] || [];
  await enrichPayrollAttendanceRecords({
    rows: dailyRows,
    getEmpContext: (row) => {
      const pk = Number(row.resolved_emp_pk);
      const emp = empByPk.get(pk);
      return {
        empKeys: [pk, emp?.pr_employee_id, row.pr_employee_id],
        companyId: Number(row.pr_company_id ?? emp?.pr_company_id ?? 0) || null,
        empMaster: emp
          ? {
              pr_enable_custom_hours_salary: emp.pr_enable_custom_hours_salary,
              pr_full_day_hours: emp.emp_full_day_hours,
              company_full_day_hours: emp.company_full_day_hours,
            }
          : null,
        shiftAssignments: shiftMap.get(pk) || [],
      };
    },
  });

  const attByEmpMonth = new Map<number, Map<string, RowDataPacket[]>>();
  for (const row of dailyRows) {
    const pk = Number(row.resolved_emp_pk);
    const mKey = String(row.pr_attendance_date || '').slice(0, 7);
    if (!mKey) continue;
    let workHrs = parseFloat(String(row.pr_work_hours || '0')) || 0;
    if (workHrs <= 0 && row.pr_check_in && row.pr_check_out && row.pr_check_in !== row.pr_check_out) {
      try {
        const [h1, m1] = String(row.pr_check_in).split(':').map(Number);
        const [h2, m2] = String(row.pr_check_out).split(':').map(Number);
        if (!isNaN(h1) && !isNaN(m1) && !isNaN(h2) && !isNaN(m2)) {
          let diffMins = h2 * 60 + m2 - (h1 * 60 + m1);
          if (diffMins < 0) diffMins += 24 * 60;
          workHrs = Math.round((diffMins / 60) * 100) / 100;
        }
      } catch {}
    }
    const normalizedRow = workHrs !== Number(row.pr_work_hours || 0) ? { ...row, pr_work_hours: workHrs } : row;
    if (!attByEmpMonth.has(pk)) attByEmpMonth.set(pk, new Map());
    const mMap = attByEmpMonth.get(pk)!;
    if (!mMap.has(mKey)) mMap.set(mKey, []);
    mMap.get(mKey)!.push(normalizedRow);
  }

  for (const emp of empRows) {
    const pk = Number(emp.id);
    const cid = Number(emp.pr_company_id || 0);
    const empRules = empRulesMap.get(pk) || [];
    const compRules = cid ? compRulesMap.get(cid) || [] : [];
    const rulesMapDedup = new Map<number, OvertimeRuleRecord>();
    for (const r of [...empRules, ...compRules]) {
      const rid = Number(r.pr_ot_rule_id || 0);
      if (rid > 0 && !rulesMapDedup.has(rid)) rulesMapDedup.set(rid, r);
      else if (rid <= 0) rulesMapDedup.set(rulesMapDedup.size * -1 - 1, r);
    }
    const combinedRules = Array.from(rulesMapDedup.values());
    const empActiveRules = empRules.filter((r) => Number(r.pr_is_active) !== 0);
    const activeEmpRateRule = empActiveRules.find(
      (r) => parseFloat(String(r.pr_ot_rate_per_hour || 0)) > 0
    );
    const compActiveRules = compRules.filter((r) => Number(r.pr_is_active) !== 0);
    const activeCompRate =
      empActiveRules.length === 0 && compActiveRules.length > 0
        ? parseFloat(String(compActiveRules[0].pr_ot_rate_per_hour || 0)) || 0
        : 0;
    const fallbackRate =
      (activeEmpRateRule ? parseFloat(String(activeEmpRateRule.pr_ot_rate_per_hour)) : 0) ||
      activeCompRate ||
      (empActiveRules.length === 0 ? salRateMap.get(pk) || 0 : 0);

    const fullDayHours = resolveEffectiveFullDayHours({
      empMaster: emp,
      companyFullDayHours: emp.company_full_day_hours,
    });
    const empMasterSummary = {
      pr_ot_applicable: emp.pr_ot_applicable,
      pr_ot_date: emp.pr_ot_date_str || null,
      pr_ot_rate_per_hour: fallbackRate,
      pr_enable_custom_hours_salary: emp.pr_enable_custom_hours_salary ?? null,
      pr_full_day_hours: emp.emp_full_day_hours ?? null,
      company_full_day_hours: emp.company_full_day_hours ?? 8,
    };
    const joinStr = emp.pr_joining_date_str ? String(emp.pr_joining_date_str) : '';

    for (const mStr of cleanMonths) {
      const [yNum, mNum] = mStr.split('-').map(Number);
      const endOfM = `${mStr}-${String(new Date(yNum, mNum, 0).getDate()).padStart(2, '0')}`;
      const mAttRows = (attByEmpMonth.get(pk)?.get(mStr) || []).filter(
        (a) => !joinStr || String(a.pr_attendance_date || '') >= joinStr
      );
      const otRes = calculatePayrollOvertime({
        pr_ot_applicable: emp.pr_ot_applicable,
        otRatePerHour: fallbackRate,
        historicalFallbackRate: fallbackRate,
        dailyOtEntries: mAttRows,
        rulesHistory: combinedRules,
        empMaster: empMasterSummary,
        shiftAssignments: shiftMap.get(pk) || [],
        fullDayHours,
        periodEndDate: endOfM,
      });
      result.set(`${pk}:${mStr}`, {
        earnedHours: Math.round((otRes.hours || 0) * 100) / 100,
        earnedAmount: Math.round((otRes.amount || 0) * 100) / 100,
        isOtAssigned: Boolean(otRes.isAssigned),
      });
    }
  }

  return result;
}

export interface SalaryOTSyncItem {
  companyId: number;
  rawEmployeeId: number;
  payrollType: 'MONTHLY' | 'WEEKLY' | 'DAILY' | 'HOURLY';
  fromDate: string;
  toDate: string;
  prevPaidAmount: number;
  paidAmount: number;
  earnedHoursInPeriod?: number;
  earnedAmountInPeriod?: number;
  knownFullMonthEarned?: boolean;
  remarks?: string | null;
}

/**
 * Sync one or more saved salary periods with pr_ot_ledger and pr_ot_payout_history idempotently.
 * Handles Monthly, Weekly, Daily, Hourly, sub-month/cross-month ranges, Skip carry-forward, and re-save deltas.
 */
export async function syncSalaryPeriodsOTLedger(items: SalaryOTSyncItem[]): Promise<void> {
  if (!items || items.length === 0) return;
  await ensureOTLedgerTables();

  const rawEmpIds = items.map((i) => i.rawEmployeeId).filter((n) => Number.isInteger(n) && n > 0);
  const { rawToLedgerId, rawToEmpPk } = await resolveCanonicalLedgerEmpInfoBatch(null, rawEmpIds);

  const monthsNeededSet = new Set<string>();
  const pksNeedingAttendanceEarned = new Set<number>();

  for (const item of items) {
    const months = getMonthsInDateRangeYM(item.fromDate, item.toDate);
    for (const m of months) monthsNeededSet.add(m);
    const pk = rawToEmpPk.get(item.rawEmployeeId) ?? item.rawEmployeeId;
    const isWholeSingleMonth =
      months.length === 1 &&
      Boolean(item.knownFullMonthEarned) &&
      item.payrollType === 'MONTHLY';
    if (!isWholeSingleMonth) {
      pksNeedingAttendanceEarned.add(pk);
    }
  }

  const attendanceEarnedMap =
    pksNeedingAttendanceEarned.size > 0 && monthsNeededSet.size > 0
      ? await computeEmployeesMonthEarnedOTFromAttendance({
          empPks: Array.from(pksNeedingAttendanceEarned),
          months: Array.from(monthsNeededSet),
        })
      : new Map<string, { earnedHours: number; earnedAmount: number; isOtAssigned: boolean }>();

  const typeLabelMap: Record<SalaryOTSyncItem['payrollType'], string> = {
    MONTHLY: 'Monthly Salary',
    WEEKLY: 'Weekly Salary',
    DAILY: 'Daily Salary',
    HOURLY: 'Hourly Salary',
  };

  for (const item of items) {
    if (!item.companyId || !item.rawEmployeeId) continue;
    const pk = rawToEmpPk.get(item.rawEmployeeId) ?? item.rawEmployeeId;
    const ledgerEmpId = rawToLedgerId.get(item.rawEmployeeId) ?? item.rawEmployeeId;
    const months = getMonthsInDateRangeYM(item.fromDate, item.toDate);
    if (months.length === 0) continue;

    for (const mStr of months) {
      const isDirectMonthKnown =
        months.length === 1 &&
        Boolean(item.knownFullMonthEarned) &&
        item.payrollType === 'MONTHLY';
      const attEarned = attendanceEarnedMap.get(`${pk}:${mStr}`);
      let earnedHours = isDirectMonthKnown
        ? Number(item.earnedHoursInPeriod || 0)
        : Number(attEarned?.earnedHours ?? item.earnedHoursInPeriod ?? 0);
      let earnedAmount = isDirectMonthKnown
        ? Number(item.earnedAmountInPeriod || 0)
        : Number(attEarned?.earnedAmount ?? item.earnedAmountInPeriod ?? 0);

      // Preserve non-zero period OT (e.g., hourly otMultiplier or manual approval) when single-month sub-period exceeds raw attendance OT
      if (months.length === 1 && Number(item.paidAmount || 0) > earnedAmount) {
        const [paidRows] = await pool.query<RowDataPacket[]>(
          `SELECT COALESCE(SUM(pr_ot_amount), 0) AS sum_paid,
                  COALESCE(SUM(pr_ot_hours), 0) AS sum_hrs
           FROM pr_payroll
           WHERE pr_employee_id = ? AND (pr_payroll_month = ? OR LEFT(COALESCE(pr_from_date, ''), 7) = ? OR LEFT(COALESCE(pr_to_date, ''), 7) = ?)`,
          [pk, mStr, mStr, mStr]
        );
        const totalPaidForMonth = Number(paidRows?.[0]?.sum_paid || 0);
        const totalHrsForMonth = Number(paidRows?.[0]?.sum_hrs || 0);
        if (totalPaidForMonth > earnedAmount) {
          earnedAmount = Math.round(totalPaidForMonth * 100) / 100;
          earnedHours = Math.max(earnedHours, Math.round(totalHrsForMonth * 100) / 100);
        }
      }

      const [existingLedgerRows] = await pool.query<RowDataPacket[]>(
        `SELECT id, pr_earned_ot_amount FROM pr_ot_ledger WHERE pr_company_id = ? AND pr_employee_id = ? AND pr_month = ? LIMIT 1`,
        [item.companyId, ledgerEmpId, mStr]
      );
      const hasExistingRow = Boolean(existingLedgerRows && existingLedgerRows.length > 0);
      if (earnedAmount > 0 || earnedHours > 0 || hasExistingRow) {
        await upsertMonthlyEarnedOT({
          companyId: item.companyId,
          employeeId: ledgerEmpId,
          month: mStr,
          earnedHours: Math.round(earnedHours * 100) / 100,
          earnedAmount: Math.round(earnedAmount * 100) / 100,
        });
      }
    }

    const payoutMonth = months[months.length - 1];
    const paidDelta = Math.round((Number(item.paidAmount || 0) - Number(item.prevPaidAmount || 0)) * 100) / 100;
    const label = typeLabelMap[item.payrollType];
    const periodText = item.fromDate === item.toDate ? item.fromDate : (item.payrollType === 'MONTHLY' ? payoutMonth : `${item.fromDate} to ${item.toDate}`);

    if (paidDelta > 0.009) {
      await recordOTPayout({
        companyId: item.companyId,
        employeeId: ledgerEmpId,
        payoutMonth,
        payoutAmount: paidDelta,
        payoutChannel: 'salary_calculation',
        remarks: item.remarks ?? `Paid via ${label} (${periodText})`,
      });
    } else if (paidDelta < -0.009) {
      await reverseOTPayout({
        companyId: item.companyId,
        employeeId: ledgerEmpId,
        payoutMonth,
        reverseAmount: Math.abs(paidDelta),
        payoutChannel: 'salary_calculation',
      });
    }
  }
}

/**
 * Batch-calculate and sync calendar-month earned OT into pr_ot_ledger for OT-applicable employees
 * in a single server pass (used automatically on Skip actions and Carry-Forward sync).
 */
export async function syncCompanyMonthEarnedOT(params: {
  companyId: number;
  month: string;
  rawEmployeeIds?: number[];
  onlyIfMissing?: boolean;
}): Promise<{ syncedCount: number }> {
  await ensureOTLedgerTables();
  const { companyId, month, rawEmployeeIds, onlyIfMissing = false } = params;
  if (!companyId || !/^\d{4}-\d{2}$/.test(String(month || ''))) {
    return { syncedCount: 0 };
  }

  const queryParams: unknown[] = [companyId];
  let empFilter = '';
  if (rawEmployeeIds && rawEmployeeIds.length > 0) {
    const cleanIds = Array.from(new Set(rawEmployeeIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)));
    if (cleanIds.length === 0) return { syncedCount: 0 };
    empFilter = ' AND (e.id IN (?) OR e.pr_employee_id IN (?))';
    queryParams.push(cleanIds, cleanIds);
  }

  const companyCondition =
    rawEmployeeIds && rawEmployeeIds.length > 0
      ? '(e.pr_company_id = ? OR e.pr_company_id IS NULL)'
      : 'e.pr_company_id = ?';
  const [rawEmpRows] = await pool.query<RowDataPacket[]>(
    `SELECT e.id AS emp_pk, COALESCE(NULLIF(e.pr_employee_id, 0), e.id) AS ledger_emp_id
     FROM pr_employee_master e
     WHERE ${companyCondition}
       AND (e.pr_is_active = 1 OR e.pr_is_active IS NULL)
       AND (e.pr_employee_type != 'DRIVER' OR e.pr_employee_type IS NULL)${empFilter}
     ORDER BY CASE WHEN e.pr_employee_id REGEXP '^[0-9]+$' THEN CAST(e.pr_employee_id AS UNSIGNED) ELSE 999999999 END ASC, e.pr_employee_id ASC, e.id ASC`,
    queryParams
  );
  if (!rawEmpRows || rawEmpRows.length === 0) return { syncedCount: 0 };

  const seenLedgerIds = new Set<number>();
  const empRows = rawEmpRows.filter((r) => {
    const lid = Number(r.ledger_emp_id);
    if (!lid || seenLedgerIds.has(lid)) return false;
    seenLedgerIds.add(lid);
    return true;
  });

  let targetRows = empRows;
  if (onlyIfMissing) {
    const ledgerIds = empRows.map((r) => Number(r.ledger_emp_id));
    const [existingRows] = await pool.query<RowDataPacket[]>(
      `SELECT pr_employee_id FROM pr_ot_ledger
       WHERE pr_company_id = ? AND pr_month = ? AND pr_employee_id IN (?) AND pr_earned_ot_amount > 0`,
      [companyId, month, ledgerIds]
    );
    const existingSet = new Set<number>((existingRows || []).map((r) => Number(r.pr_employee_id)));
    targetRows = empRows.filter((r) => !existingSet.has(Number(r.ledger_emp_id)));
    if (targetRows.length === 0) return { syncedCount: 0 };
  }

  const empPks = targetRows.map((r) => Number(r.emp_pk));
  const earnedMap = await computeEmployeesMonthEarnedOTFromAttendance({
    empPks,
    months: [month],
  });

  const ledgerIds = targetRows.map((r) => Number(r.ledger_emp_id));
  const [existingLedger] = await pool.query<RowDataPacket[]>(
    `SELECT pr_employee_id FROM pr_ot_ledger
     WHERE pr_company_id = ? AND pr_month = ? AND pr_employee_id IN (?)`,
    [companyId, month, ledgerIds]
  );
  const existingRowSet = new Set<number>((existingLedger || []).map((r) => Number(r.pr_employee_id)));

  let syncedCount = 0;
  for (const r of targetRows) {
    const pk = Number(r.emp_pk);
    const ledgerEmpId = Number(r.ledger_emp_id);
    const earned = earnedMap.get(`${pk}:${month}`);
    const earnedHours = Number(earned?.earnedHours || 0);
    const earnedAmount = Number(earned?.earnedAmount || 0);
    if (earnedAmount > 0 || earnedHours > 0 || existingRowSet.has(ledgerEmpId)) {
      await upsertMonthlyEarnedOT({
        companyId,
        employeeId: ledgerEmpId,
        month,
        earnedHours,
        earnedAmount,
        remarks: `Auto-synced on skip (${month})`,
      });
      syncedCount++;
    }
  }

  return { syncedCount };
}
