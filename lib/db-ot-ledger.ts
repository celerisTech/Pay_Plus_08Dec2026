import pool from '@/lib/db';
import { RowDataPacket, ResultSetHeader } from 'mysql2/promise';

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

  tablesEnsured = true;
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
}): Promise<void> {
  await ensureOTLedgerTables();
  const { companyId, employeeId, month, earnedHours, earnedAmount, remarks } = params;
  await pool.query(
    `INSERT INTO pr_ot_ledger
       (pr_company_id, pr_employee_id, pr_month, pr_earned_ot_hours, pr_earned_ot_amount, pr_remarks)
     VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       pr_earned_ot_hours = VALUES(pr_earned_ot_hours),
       pr_earned_ot_amount = VALUES(pr_earned_ot_amount),
       pr_remarks = COALESCE(VALUES(pr_remarks), pr_remarks)`,
    [companyId, employeeId, month, earnedHours, earnedAmount, remarks ?? null]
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
}): Promise<{ paidAmount: number; remainingBalance: number }> {
  await ensureOTLedgerTables();
  const { companyId, employeeId, payoutMonth, payoutAmount, payoutChannel, remarks } = params;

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

    remainingToAllocate = Math.round((remainingToAllocate - allocate) * 100) / 100;
  }

  await pool.query<ResultSetHeader>(
    `INSERT INTO pr_ot_payout_history
       (pr_company_id, pr_employee_id, pr_payout_month, pr_payout_amount, pr_payout_type, pr_payout_channel, pr_remarks)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [companyId, employeeId, payoutMonth, actualPay, payoutType, payoutChannel, remarks ?? null]
  );

  const updated = await getEmployeeUnpaidOTSummary(companyId, employeeId);
  return {
    paidAmount: actualPay,
    remainingBalance: updated.unpaidBalance,
  };
}
