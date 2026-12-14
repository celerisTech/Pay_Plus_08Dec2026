import pool, { DBConnection, RowDataPacket, getActiveTenantDatabase, runWithDatabase } from './db';
import {
  advancePenaltyCounters,
  computePenaltyCycles,
  PenaltyRuleConfig,
  stripPenaltyTagsFromDetail,
} from './late-penalty-calc';

export interface NormalizedPenaltyRule extends PenaltyRuleConfig {
  hasRule: boolean;
  lateCycle: number;
  earlyExitCycle: number;
}

const NON_COUNTABLE_STATUSES = new Set([
  'LEAVE',
  'HOLIDAY',
  'H',
  'WEEK_OFF',
  'WEEK-OFF',
  'WO',
  'WEEKOFF',
  'OD',
  'ON_DUTY',
]);

const ensuredPenaltySchemaDbs = new Set<string>();
let ensuredDefaultDbName: string | null = null;
const PENALTY_SCHEMA_VERSION = 'v2';

/**
 * Ensures penalty columns on `pr_attendance`, `pr_attendance_penalty_logs`,
 * and `pr_late_penalty_rule_history` exist in the active MySQL schema (idempotent, cached per database).
 */
export async function ensurePenaltySchema(conn?: DBConnection): Promise<void> {
  const activeTenantDb = getActiveTenantDatabase();
  if (activeTenantDb && ensuredPenaltySchemaDbs.has(`${activeTenantDb}:${PENALTY_SCHEMA_VERSION}`)) {
    return;
  }
  if (!activeTenantDb && ensuredDefaultDbName && ensuredPenaltySchemaDbs.has(`${ensuredDefaultDbName}:${PENALTY_SCHEMA_VERSION}`)) {
    return;
  }

  const executor = conn || pool;
  try {
    const [dbRows] = await executor.query<RowDataPacket[]>('SELECT DATABASE() AS db');
    const dbName = String(dbRows?.[0]?.db || 'default');
    if (!activeTenantDb) {
      ensuredDefaultDbName = dbName;
    }
    const schemaKey = `${dbName}:${PENALTY_SCHEMA_VERSION}`;
    if (ensuredPenaltySchemaDbs.has(schemaKey)) return;

    const [cols] = await executor.query<RowDataPacket[]>(
      `SELECT COLUMN_NAME AS col
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pr_attendance'`
    );
    const existing = new Set((cols || []).map((r: any) => String(r.col).toLowerCase()));

    const alterParts: string[] = [];
    if (!existing.has('pr_penalty_days')) {
      alterParts.push("ADD COLUMN `pr_penalty_days` decimal(4,2) DEFAULT '0.00'");
    }
    if (!existing.has('pr_penalty_reason')) {
      alterParts.push('ADD COLUMN `pr_penalty_reason` varchar(255) DEFAULT NULL');
    }
    if (!existing.has('pr_pre_penalty_status')) {
      alterParts.push('ADD COLUMN `pr_pre_penalty_status` varchar(50) DEFAULT NULL');
    }
    if (!existing.has('pr_pre_penalty_ot_hours')) {
      alterParts.push('ADD COLUMN `pr_pre_penalty_ot_hours` decimal(5,2) DEFAULT NULL');
    }
    if (alterParts.length > 0) {
      await executor.query(`ALTER TABLE pr_attendance ${alterParts.join(', ')}`);
    }

    await executor.query(`
      CREATE TABLE IF NOT EXISTS pr_attendance_penalty_logs (
        pr_penalty_log_id int NOT NULL AUTO_INCREMENT,
        pr_company_id int NOT NULL,
        pr_employee_id int NOT NULL,
        pr_attendance_id int NOT NULL,
        pr_attendance_date date NOT NULL,
        pr_penalty_type varchar(20) NOT NULL,
        pr_cycle_target int NOT NULL DEFAULT '0',
        pr_occurrence_number int NOT NULL DEFAULT '0',
        pr_penalty_days decimal(4,2) NOT NULL DEFAULT '0.00',
        pr_reason varchar(255) DEFAULT NULL,
        pr_created_at datetime DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (pr_penalty_log_id),
        UNIQUE KEY uniq_penalty_att_type (pr_attendance_id, pr_penalty_type),
        KEY idx_penalty_emp_date (pr_company_id, pr_employee_id, pr_attendance_date),
        CONSTRAINT fk_penalty_att FOREIGN KEY (pr_attendance_id) REFERENCES pr_attendance (pr_attendance_id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await executor.query(`
      CREATE TABLE IF NOT EXISTS pr_late_penalty_rule_history (
        pr_history_id int NOT NULL AUTO_INCREMENT,
        pr_company_id int NOT NULL,
        pr_rule_id int DEFAULT NULL,
        pr_effective_from date NOT NULL,
        pr_max_permissions_count int NOT NULL DEFAULT '0',
        pr_permission_penalty_days decimal(4,2) NOT NULL DEFAULT '0.00',
        pr_late_occurrence_threshold int NOT NULL DEFAULT '0',
        pr_early_exit_occurrence_threshold int NOT NULL DEFAULT '0',
        pr_permission_exceeded_action varchar(100) DEFAULT 'LATE_ONLY',
        pr_is_active tinyint NOT NULL DEFAULT '1',
        pr_created_by int DEFAULT NULL,
        pr_created_at datetime DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (pr_history_id),
        UNIQUE KEY uniq_company_effective_from (pr_company_id, pr_effective_from),
        KEY idx_penalty_hist_lookup (pr_company_id, pr_effective_from)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    ensuredPenaltySchemaDbs.add(schemaKey);
  } catch (err) {
    console.warn('[PenaltyService] Schema check notice:', (err as any)?.message || err);
  }
}

const INACTIVE_PENALTY_RULE: NormalizedPenaltyRule = {
  hasRule: false,
  maxFreeCount: 0,
  penaltyDays: 0,
  lateThreshold: 0,
  earlyExitThreshold: 0,
  permissionExceededAction: 'LATE_ONLY',
  lateCycle: 0,
  earlyExitCycle: 0,
};

function normalizePenaltyRuleRow(r: any): NormalizedPenaltyRule {
  if (!r || Number(r.pr_is_active ?? 1) === 0) {
    return INACTIVE_PENALTY_RULE;
  }
  const ruleCfg: PenaltyRuleConfig = {
    hasRule: true,
    maxFreeCount: Number(r.pr_max_permissions_count ?? 0),
    penaltyDays: Number(r.pr_permission_penalty_days ?? 0),
    lateThreshold: Number(r.pr_late_occurrence_threshold ?? 0),
    earlyExitThreshold: Number(r.pr_early_exit_occurrence_threshold ?? 0),
    permissionExceededAction: r.pr_permission_exceeded_action ?? 'LATE_ONLY',
  };
  const cycles = computePenaltyCycles(ruleCfg);
  return {
    ...ruleCfg,
    hasRule: true,
    lateCycle: cycles.lateCycle,
    earlyExitCycle: cycles.earlyExitCycle,
  };
}

/**
 * Fetches the active Late Penalty Rule for a company.
 * Grace periods are intentionally excluded — only Shift Master Grace applies.
 */
export async function resolveCompanyPenaltyRule(
  companyId: number,
  conn?: DBConnection
): Promise<NormalizedPenaltyRule> {
  const executor = conn || pool;
  const [rows] = await executor.query<RowDataPacket[]>(
    `SELECT pr_max_permissions_count,
            pr_permission_penalty_days,
            pr_late_occurrence_threshold,
            pr_early_exit_occurrence_threshold,
            pr_permission_exceeded_action,
            pr_is_active
     FROM pr_late_penalty_rules
     WHERE pr_company_id = ? AND pr_is_active = 1
     LIMIT 1`,
    [companyId]
  );

  if (!rows || rows.length === 0) {
    return INACTIVE_PENALTY_RULE;
  }
  return normalizePenaltyRuleRow(rows[0]);
}

/**
 * Builds a date-aware penalty rule resolver from `pr_late_penalty_rule_history`
 * (falling back to current `pr_late_penalty_rules` when no history rows exist yet).
 */
export async function resolveCompanyPenaltyRuleTimeline(
  companyId: number,
  conn?: DBConnection
): Promise<(dateStr: string) => NormalizedPenaltyRule> {
  const executor = conn || pool;
  await ensurePenaltySchema(conn);

  const [histRows] = await executor.query<RowDataPacket[]>(
    `SELECT pr_max_permissions_count,
            pr_permission_penalty_days,
            pr_late_occurrence_threshold,
            pr_early_exit_occurrence_threshold,
            pr_permission_exceeded_action,
            pr_is_active,
            DATE_FORMAT(pr_effective_from, '%Y-%m-%d') AS effective_from_str
     FROM pr_late_penalty_rule_history
     WHERE pr_company_id = ?
     ORDER BY pr_effective_from ASC, pr_history_id ASC`,
    [companyId]
  );

  if (!histRows || histRows.length === 0) {
    const fallbackRule = await resolveCompanyPenaltyRule(companyId, conn);
    return () => fallbackRule;
  }

  const entries = histRows.map((row) => ({
    effectiveFrom: String(row.effective_from_str || '1970-01-01'),
    rule: normalizePenaltyRuleRow(row),
  }));

  return (dateStr: string) => {
    const cleanDate = String(dateStr || '').split('T')[0].split(' ')[0];
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i].effectiveFrom <= cleanDate) {
        return entries[i].rule;
      }
    }
    return INACTIVE_PENALTY_RULE;
  };
}

/**
 * Resolves the effective Late Penalty Rule for a company on a specific YYYY-MM-DD date.
 */
export async function resolveCompanyPenaltyRuleForDate(
  companyId: number,
  dateStr: string,
  conn?: DBConnection
): Promise<NormalizedPenaltyRule> {
  const getRuleForDate = await resolveCompanyPenaltyRuleTimeline(companyId, conn);
  return getRuleForDate(dateStr);
}

/**
 * Records an effective-dated rule change in `pr_late_penalty_rule_history`.
 * When `effectiveFromDate` is null, resets history so the new configuration
 * applies to all dates (`1970-01-01` onward). Otherwise preserves prior dates by
 * seeding `previousRule` at `1970-01-01` if no history existed yet.
 */
export async function recordPenaltyRuleHistoryChange(params: {
  companyId: number;
  ruleId: number | null;
  effectiveFromDate: string | null;
  previousRule?: any | null;
  nextRule: {
    maxFreeCount: number;
    penaltyDays: number;
    lateThreshold: number;
    earlyExitThreshold: number;
    permissionExceededAction?: string;
    isActive: boolean;
  } | null;
  userId?: number | null;
  conn?: DBConnection;
}): Promise<void> {
  const {
    companyId,
    ruleId,
    effectiveFromDate,
    previousRule,
    nextRule,
    userId = null,
    conn: externalConn,
  } = params;
  const executor = externalConn || pool;
  await ensurePenaltySchema(externalConn);

  const upsertSnapshot = async (effDate: string, snap: {
    ruleId: number | null;
    maxFreeCount: number;
    penaltyDays: number;
    lateThreshold: number;
    earlyExitThreshold: number;
    permissionExceededAction: string;
    isActive: boolean;
  }) => {
    await executor.query(
      `INSERT INTO pr_late_penalty_rule_history (
         pr_company_id, pr_rule_id, pr_effective_from,
         pr_max_permissions_count, pr_permission_penalty_days,
         pr_late_occurrence_threshold, pr_early_exit_occurrence_threshold,
         pr_permission_exceeded_action, pr_is_active, pr_created_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         pr_rule_id = VALUES(pr_rule_id),
         pr_max_permissions_count = VALUES(pr_max_permissions_count),
         pr_permission_penalty_days = VALUES(pr_permission_penalty_days),
         pr_late_occurrence_threshold = VALUES(pr_late_occurrence_threshold),
         pr_early_exit_occurrence_threshold = VALUES(pr_early_exit_occurrence_threshold),
         pr_permission_exceeded_action = VALUES(pr_permission_exceeded_action),
         pr_is_active = VALUES(pr_is_active),
         pr_created_by = VALUES(pr_created_by)`,
      [
        companyId,
        snap.ruleId,
        effDate,
        Number(snap.maxFreeCount) || 0,
        Number(snap.penaltyDays) || 0,
        Number(snap.lateThreshold) || 0,
        Number(snap.earlyExitThreshold) || 0,
        snap.permissionExceededAction || 'LATE_ONLY',
        snap.isActive ? 1 : 0,
        userId,
      ]
    );
  };

  if (!effectiveFromDate) {
    await executor.query('DELETE FROM pr_late_penalty_rule_history WHERE pr_company_id = ?', [companyId]);
    if (nextRule) {
      await upsertSnapshot('1970-01-01', {
        ruleId,
        maxFreeCount: nextRule.maxFreeCount,
        penaltyDays: nextRule.penaltyDays,
        lateThreshold: nextRule.lateThreshold,
        earlyExitThreshold: nextRule.earlyExitThreshold,
        permissionExceededAction: nextRule.permissionExceededAction || 'LATE_ONLY',
        isActive: nextRule.isActive,
      });
    }
    return;
  }

  const [existingHist] = await executor.query<RowDataPacket[]>(
    'SELECT 1 FROM pr_late_penalty_rule_history WHERE pr_company_id = ? LIMIT 1',
    [companyId]
  );

  if ((!existingHist || existingHist.length === 0) && previousRule && effectiveFromDate > '1970-01-01') {
    await upsertSnapshot('1970-01-01', {
      ruleId: previousRule.pr_rule_id ?? ruleId,
      maxFreeCount: Number(previousRule.pr_max_permissions_count ?? 0),
      penaltyDays: Number(previousRule.pr_permission_penalty_days ?? 0),
      lateThreshold: Number(previousRule.pr_late_occurrence_threshold ?? 0),
      earlyExitThreshold: Number(previousRule.pr_early_exit_occurrence_threshold ?? 0),
      permissionExceededAction: previousRule.pr_permission_exceeded_action || 'LATE_ONLY',
      isActive: Boolean(previousRule.pr_is_active),
    });
  }

  if (nextRule) {
    await upsertSnapshot(effectiveFromDate, {
      ruleId,
      maxFreeCount: nextRule.maxFreeCount,
      penaltyDays: nextRule.penaltyDays,
      lateThreshold: nextRule.lateThreshold,
      earlyExitThreshold: nextRule.earlyExitThreshold,
      permissionExceededAction: nextRule.permissionExceededAction || 'LATE_ONLY',
      isActive: nextRule.isActive,
    });
  }
}

/**
 * Resolves all stored employee key variants (`id` and `pr_employee_id`) within a single company
 * so lookups stay strictly company-isolated while handling legacy mixed PK/business-ID rows.
 */
async function resolveCompanyEmployeeKeys(
  companyId: number,
  employeeId: number | string,
  conn: DBConnection
): Promise<{ canonicalEmpId: number; keys: (number | string)[] }> {
  const rawStr = String(employeeId ?? '').trim();
  const numVal = Number(employeeId);

  const [empRows] = await conn.query<RowDataPacket[]>(
    `SELECT id, pr_employee_id, pr_employee_code
     FROM pr_employee_master
     WHERE pr_company_id = ?
       AND (pr_employee_id = ? OR id = ? OR pr_employee_code = ?)
     ORDER BY CASE WHEN pr_employee_id = ? THEN 0 WHEN id = ? THEN 1 ELSE 2 END ASC
     LIMIT 1`,
    [companyId, rawStr, Number.isFinite(numVal) ? numVal : -1, rawStr, rawStr, Number.isFinite(numVal) ? numVal : -1]
  );

  const keySet = new Set<number | string>();
  if (Number.isFinite(numVal) && numVal > 0) keySet.add(numVal);
  if (rawStr) keySet.add(rawStr);

  let canonicalEmpId = Number.isFinite(numVal) ? numVal : 0;
  if (empRows && empRows.length > 0) {
    const emp = empRows[0];
    if (emp.pr_employee_id != null) {
      keySet.add(emp.pr_employee_id);
      if (Number.isFinite(Number(emp.pr_employee_id))) {
        keySet.add(Number(emp.pr_employee_id));
        canonicalEmpId = Number(emp.pr_employee_id);
      }
    }
    if (emp.id != null) {
      const empPk = Number(emp.id);
      if (empPk === canonicalEmpId) {
        keySet.add(empPk);
      } else {
        const [collision] = await conn.query<RowDataPacket[]>(
          `SELECT 1 FROM pr_employee_master WHERE pr_company_id = ? AND pr_employee_id = ? AND id <> ? LIMIT 1`,
          [companyId, String(empPk), empPk]
        );
        if (!collision || collision.length === 0) {
          keySet.add(empPk);
        }
      }
      if (!canonicalEmpId) {
        canonicalEmpId = empPk;
      }
    }
  }

  return {
    canonicalEmpId,
    keys: Array.from(keySet),
  };
}

function recoverPrePenaltyStatus(row: any): string {
  if (row.pr_pre_penalty_status) {
    return String(row.pr_pre_penalty_status).toUpperCase().trim();
  }
  const currentStatus = String(row.pr_status || 'ABSENT').toUpperCase().trim();
  const detail = String(row.pr_attendance_detail || '');
  const recordedPenalty = Number(row.pr_penalty_days || 0);
  const hasPenaltyTag =
    recordedPenalty > 0 ||
    /Late Penalty|Early Exit Penalty/i.test(detail);

  if (!hasPenaltyTag) {
    return currentStatus;
  }

  if (currentStatus === 'HALF_DAY') {
    return 'PRESENT';
  }
  if (currentStatus === 'ABSENT' && row.pr_check_in) {
    // If penalty was >= 1.00 day or detail recorded it as demoted from PRESENT
    if (recordedPenalty >= 1.0 || /\[ABSENT\s*-\s*(?:Late|Early Exit) Penalty/i.test(detail)) {
      return 'PRESENT';
    }
    return 'HALF_DAY';
  }
  return currentStatus;
}

function buildUpdatedDetailWithPenalty(
  existingDetail: string | null | undefined,
  params: {
    isLate: boolean;
    isEarlyExit: boolean;
    displayLateCount: number | null;
    displayEarlyExitCount: number | null;
    latePenaltyTriggered: boolean;
    earlyExitPenaltyTriggered: boolean;
    lateOccurrenceNumber: number;
    earlyExitOccurrenceNumber: number;
    lateCycle: number;
    earlyExitCycle: number;
    finalStatus: string;
  }
): string {
  let base = stripPenaltyTagsFromDetail(existingDetail);
  const tags: string[] = [];

  if (params.isLate && params.displayLateCount !== null) {
    tags.push(`[LATE ${params.displayLateCount}]`);
  }
  if (params.isEarlyExit && params.displayEarlyExitCount !== null) {
    tags.push(`[EARLY EXIT ${params.displayEarlyExitCount}]`);
  }
  if (params.latePenaltyTriggered) {
    tags.push(
      `[${params.finalStatus} - Late Penalty (${params.lateOccurrenceNumber}/${params.lateCycle})]`
    );
  }
  if (params.earlyExitPenaltyTriggered) {
    tags.push(
      `[${params.finalStatus} - Early Exit Penalty (${params.earlyExitOccurrenceNumber}/${params.earlyExitCycle})]`
    );
  }

  if (tags.length === 0) return base;
  return base ? `${base} ${tags.join(' ')}` : tags.join(' ');
}

export interface RecalculateTimelineParams {
  companyId: number;
  employeeId: number | string;
  fromDate?: string | null;
  conn?: DBConnection;
}

/**
 * Recalculates Late and Early Exit counters and penalty deductions
 * chronologically for one employee in a company (resetting counters at
 * each month boundary) and persists updates from `fromDate` (inclusive)
 * through the latest attendance record.
 *
 * Uses a transaction when not already supplied with an active transactional connection.
 */
function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function computeEmployeeTimelineUpdates(params: {
  companyId: number;
  canonicalEmpId: number;
  rows: RowDataPacket[];
  getRuleForDate: (dateStr: string) => NormalizedPenaltyRule;
  effectiveFromDate: string;
}): {
  affectedAttIds: number[];
  attendanceUpdates: any[][];
  penaltyLogsToInsert: any[][];
} {
  const { companyId, canonicalEmpId, rows, getRuleForDate, effectiveFromDate } = params;
  const affectedAttIds: number[] = [];
  const attendanceUpdates: any[][] = [];
  const penaltyLogsToInsert: any[][] = [];
  let state = { lateCounter: 0, earlyExitCounter: 0 };
  let currentMonth = '';

  for (const row of rows || []) {
    const dateStr = String(row.date_str || '');
    const rowMonth = dateStr.slice(0, 7);
    if (rowMonth && rowMonth !== currentMonth) {
      state = { lateCounter: 0, earlyExitCounter: 0 };
      currentMonth = rowMonth;
    }
    const ruleForDate = getRuleForDate(dateStr);
    const baseStatus = recoverPrePenaltyStatus(row);
    const detailStr = String(row.pr_attendance_detail || '');
    const hasCheckIn = Boolean(
      row.pr_check_in &&
        String(row.pr_check_in).trim() !== '' &&
        String(row.pr_check_in).trim() !== '-' &&
        String(row.pr_check_in).trim() !== '00:00:00'
    );

    const isExemptStatus =
      NON_COUNTABLE_STATUSES.has(baseStatus) ||
      (baseStatus === 'ABSENT' && !hasCheckIn);
    const isLateSuppressed =
      detailStr.includes('[Late Ignored by Rule]') ||
      detailStr.includes('[Count Skipped]') ||
      detailStr.includes('Permission Limit Exceeded');

    const isLate = !isExemptStatus && !isLateSuppressed && Number(row.pr_is_late) === 1;
    const isEarlyExit = !isExemptStatus && Number(row.pr_is_early_exit) === 1;

    const step = advancePenaltyCounters(
      state,
      { isLate, isEarlyExit, baseStatus },
      ruleForDate
    );
    state = step.nextState;

    // Only persist changes for rows on or after effectiveFromDate
    if (dateStr < effectiveFromDate) {
      continue;
    }

    const attId = Number(row.pr_attendance_id);
    if (Number.isFinite(attId) && attId > 0) {
      affectedAttIds.push(attId);
    }

    const baseOtHours =
      row.pr_pre_penalty_ot_hours !== null && row.pr_pre_penalty_ot_hours !== undefined
        ? Number(row.pr_pre_penalty_ot_hours) || 0
        : Number(row.pr_overtime_hours) || 0;

    const hasPenaltyApplied = step.appliedPenaltyDays > 0 && step.finalStatus !== baseStatus;
    const newStatus = hasPenaltyApplied ? step.finalStatus : baseStatus;
    const newOtHours = newStatus === 'PRESENT' ? baseOtHours : 0;
    const newPrePenaltyStatus = hasPenaltyApplied ? baseStatus : null;
    const newPrePenaltyOtHours = hasPenaltyApplied ? baseOtHours : null;

    const newLateCountStr =
      isLate && step.displayLateCount !== null ? String(step.displayLateCount) : null;
    const newEarlyCountStr =
      isEarlyExit && step.displayEarlyExitCount !== null
        ? String(step.displayEarlyExitCount)
        : null;

    const updatedDetail = isExemptStatus
      ? stripPenaltyTagsFromDetail(row.pr_attendance_detail)
      : buildUpdatedDetailWithPenalty(row.pr_attendance_detail, {
          isLate,
          isEarlyExit,
          displayLateCount: step.displayLateCount,
          displayEarlyExitCount: step.displayEarlyExitCount,
          latePenaltyTriggered: step.latePenaltyTriggered,
          earlyExitPenaltyTriggered: step.earlyExitPenaltyTriggered,
          lateOccurrenceNumber: step.lateOccurrenceNumber,
          earlyExitOccurrenceNumber: step.earlyExitOccurrenceNumber,
          lateCycle: step.lateCycle,
          earlyExitCycle: step.earlyExitCycle,
          finalStatus: newStatus,
        });

    const prevStatus = String(row.pr_status || '').toUpperCase().trim();
    const prevOtHours = Number(row.pr_overtime_hours) || 0;
    const prevIsLate = Number(row.pr_is_late) === 1;
    const prevIsEarlyExit = Number(row.pr_is_early_exit) === 1;
    const prevLateCountStr =
      row.pr_late_occurrence_count !== null && row.pr_late_occurrence_count !== undefined
        ? String(row.pr_late_occurrence_count)
        : null;
    const prevEarlyCountStr =
      row.pr_early_exit_occurrence_count !== null && row.pr_early_exit_occurrence_count !== undefined
        ? String(row.pr_early_exit_occurrence_count)
        : null;
    const prevPenaltyDays = Number(row.pr_penalty_days) || 0;
    const prevPenaltyReason = row.pr_penalty_reason ?? null;
    const prevPreStatus = row.pr_pre_penalty_status ?? null;
    const prevPreOt =
      row.pr_pre_penalty_ot_hours !== null && row.pr_pre_penalty_ot_hours !== undefined
        ? Number(row.pr_pre_penalty_ot_hours)
        : null;
    const prevDetail = String(row.pr_attendance_detail ?? '');

    const rowChanged =
      prevStatus !== newStatus ||
      Math.abs(prevOtHours - newOtHours) > 0.001 ||
      prevIsLate !== isLate ||
      prevIsEarlyExit !== isEarlyExit ||
      prevLateCountStr !== newLateCountStr ||
      prevEarlyCountStr !== newEarlyCountStr ||
      Math.abs(prevPenaltyDays - step.appliedPenaltyDays) > 0.001 ||
      prevPenaltyReason !== (step.penaltyReason ?? null) ||
      prevPreStatus !== newPrePenaltyStatus ||
      prevPreOt !== newPrePenaltyOtHours ||
      prevDetail !== String(updatedDetail ?? '');

    if (rowChanged) {
      attendanceUpdates.push([
        newStatus,
        newOtHours,
        isLate ? 1 : 0,
        isEarlyExit ? 1 : 0,
        newLateCountStr,
        newEarlyCountStr,
        step.appliedPenaltyDays,
        step.penaltyReason,
        newPrePenaltyStatus,
        newPrePenaltyOtHours,
        updatedDetail,
        row.pr_attendance_id,
      ]);
    }

    const empIdForLog = canonicalEmpId || Number(row.pr_employee_id) || 0;
    if (step.latePenaltyTriggered && step.appliedPenaltyDays > 0) {
      penaltyLogsToInsert.push([
        companyId,
        empIdForLog,
        row.pr_attendance_id,
        dateStr,
        'LATE',
        step.lateCycle,
        step.lateOccurrenceNumber,
        step.latePenaltyDays,
        `Late Penalty (${step.lateOccurrenceNumber}/${step.lateCycle})`,
      ]);
    }
    if (step.earlyExitPenaltyTriggered && step.appliedPenaltyDays > 0) {
      penaltyLogsToInsert.push([
        companyId,
        empIdForLog,
        row.pr_attendance_id,
        dateStr,
        'EARLY_EXIT',
        step.earlyExitCycle,
        step.earlyExitOccurrenceNumber,
        step.earlyExitPenaltyDays,
        `Early Exit Penalty (${step.earlyExitOccurrenceNumber}/${step.earlyExitCycle})`,
      ]);
    }
  }

  return { affectedAttIds, attendanceUpdates, penaltyLogsToInsert };
}

async function persistTimelineUpdates(params: {
  conn: DBConnection;
  companyId: number;
  allKeys: Array<number | string>;
  effectiveFromDate: string;
  affectedAttIds: number[];
  attendanceUpdates: any[][];
  penaltyLogsToInsert: any[][];
}): Promise<void> {
  const {
    conn,
    companyId,
    allKeys,
    effectiveFromDate,
    affectedAttIds,
    attendanceUpdates,
    penaltyLogsToInsert,
  } = params;

  for (const attChunk of chunkArray(affectedAttIds, 1000)) {
    await conn.query(
      'DELETE FROM pr_attendance_penalty_logs WHERE pr_company_id = ? AND pr_attendance_id IN (?)',
      [companyId, attChunk]
    );
  }
  for (const keyChunk of chunkArray(allKeys, 1000)) {
    await conn.query(
      `DELETE FROM pr_attendance_penalty_logs
       WHERE pr_company_id = ?
         AND pr_employee_id IN (?)
         AND pr_attendance_date >= ?`,
      [companyId, keyChunk, effectiveFromDate]
    );
  }

  for (const updateValues of attendanceUpdates) {
    await conn.query(
      `UPDATE pr_attendance
       SET pr_status = ?,
           pr_overtime_hours = ?,
           pr_is_late = ?,
           pr_is_early_exit = ?,
           pr_late_occurrence_count = ?,
           pr_early_exit_occurrence_count = ?,
           pr_penalty_days = ?,
           pr_penalty_reason = ?,
           pr_pre_penalty_status = ?,
           pr_pre_penalty_ot_hours = ?,
           pr_attendance_detail = ?
       WHERE pr_attendance_id = ?`,
      updateValues
    );
  }

  for (const logChunk of chunkArray(penaltyLogsToInsert, 500)) {
    await conn.query(
      `INSERT INTO pr_attendance_penalty_logs (
         pr_company_id, pr_employee_id, pr_attendance_id, pr_attendance_date,
         pr_penalty_type, pr_cycle_target, pr_occurrence_number, pr_penalty_days, pr_reason
       ) VALUES ?
       ON DUPLICATE KEY UPDATE
         pr_cycle_target = VALUES(pr_cycle_target),
         pr_occurrence_number = VALUES(pr_occurrence_number),
         pr_penalty_days = VALUES(pr_penalty_days),
         pr_reason = VALUES(pr_reason)`,
      [logChunk]
    );
  }
}

export async function recalculateEmployeePenaltyTimeline(
  params: RecalculateTimelineParams
): Promise<void> {
  const { companyId, employeeId, fromDate, conn: externalConn } = params;
  const ownConn = !externalConn;
  const conn = externalConn || (await pool.getConnection());

  try {
    if (ownConn) {
      await conn.beginTransaction();
    }

    await ensurePenaltySchema(conn);
    const getRuleForDate = await resolveCompanyPenaltyRuleTimeline(companyId, conn);
    const { canonicalEmpId, keys } = await resolveCompanyEmployeeKeys(
      companyId,
      employeeId,
      conn
    );

    if (keys.length === 0) {
      if (ownConn) await conn.commit();
      return;
    }

    const effectiveFromDate = fromDate
      ? String(fromDate).split('T')[0].split(' ')[0]
      : '0000-01-01';

    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT pr_attendance_id,
              pr_employee_id,
              pr_company_id,
              DATE_FORMAT(pr_attendance_date, '%Y-%m-%d') AS date_str,
              pr_check_in,
              pr_check_out,
              pr_status,
              pr_overtime_hours,
              pr_is_late,
              pr_is_early_exit,
              pr_late_occurrence_count,
              pr_early_exit_occurrence_count,
              pr_penalty_days,
              pr_penalty_reason,
              pr_pre_penalty_status,
              pr_pre_penalty_ot_hours,
              pr_attendance_detail
       FROM pr_attendance
       WHERE pr_company_id = ?
         AND pr_employee_id IN (?)
       ORDER BY pr_attendance_date ASC, pr_attendance_id ASC`,
      [companyId, keys]
    );

    const { affectedAttIds, attendanceUpdates, penaltyLogsToInsert } = computeEmployeeTimelineUpdates({
      companyId,
      canonicalEmpId,
      rows: rows || [],
      getRuleForDate,
      effectiveFromDate,
    });

    await persistTimelineUpdates({
      conn,
      companyId,
      allKeys: keys,
      effectiveFromDate,
      affectedAttIds,
      attendanceUpdates,
      penaltyLogsToInsert,
    });

    if (ownConn) {
      await conn.commit();
    }
  } catch (err) {
    if (ownConn) {
      try {
        await conn.rollback();
      } catch {}
    }
    throw err;
  } finally {
    if (ownConn) {
      conn.release();
    }
  }
}

/**
 * Deduplicates a list of `{ employeeId, date }` pairs by employee (taking the earliest date)
 * and runs `recalculateEmployeePenaltyTimeline` for each affected employee.
 */
export async function recalculateEmployeesFromEarliestDates(params: {
  companyId: number;
  entries: Array<{ employeeId: number | string; date: string }>;
  conn?: DBConnection;
}): Promise<void> {
  const { companyId, entries, conn } = params;
  const earliestByEmp = new Map<string, { employeeId: number | string; date: string }>();

  for (const entry of entries) {
    const empKey = String(entry.employeeId ?? '').trim();
    const dateStr = String(entry.date ?? '').split('T')[0].split(' ')[0];
    if (!empKey || !dateStr) continue;

    const existing = earliestByEmp.get(empKey);
    if (!existing || dateStr < existing.date) {
      earliestByEmp.set(empKey, { employeeId: entry.employeeId, date: dateStr });
    }
  }

  for (const item of earliestByEmp.values()) {
    await recalculateEmployeePenaltyTimeline({
      companyId,
      employeeId: item.employeeId,
      fromDate: item.date,
      conn,
    });
  }
}

/**
 * Safely recalculates continuous Late & Early Exit penalty timelines for all employees
 * in a company who have any late, early exit, or penalty history. Runs inside a single
 * transaction so company data stays isolated and consistent after rule updates/deletes.
 */
export async function recalculateCompanyPenaltyTimelines(params: {
  companyId: number;
  fromDate?: string | null;
  conn?: DBConnection;
}): Promise<{ employeesRecalculated: number }> {
  const { companyId, fromDate, conn: externalConn } = params;
  if (!Number.isFinite(companyId) || companyId <= 0) {
    return { employeesRecalculated: 0 };
  }

  const effectiveFromDate = fromDate
    ? String(fromDate).split('T')[0].split(' ')[0]
    : '0000-01-01';

  const ownConn = !externalConn;
  const conn = externalConn || (await pool.getConnection());

  try {
    if (ownConn) {
      await conn.beginTransaction();
    }

    await ensurePenaltySchema(conn);
    const getRuleForDate = await resolveCompanyPenaltyRuleTimeline(companyId, conn);

    const [attEmpRows] = await conn.query<RowDataPacket[]>(
      `SELECT DISTINCT pr_employee_id
       FROM pr_attendance
       WHERE pr_company_id = ?
         AND (
           pr_is_late = 1
           OR pr_is_early_exit = 1
           OR pr_late_occurrence_count IS NOT NULL
           OR pr_early_exit_occurrence_count IS NOT NULL
           OR pr_penalty_days > 0
           OR pr_pre_penalty_status IS NOT NULL
           OR pr_attendance_detail LIKE '%[LATE%'
           OR pr_attendance_detail LIKE '%[EARLY EXIT%'
           OR pr_attendance_detail LIKE '%Penalty%'
         )`,
      [companyId]
    );

    const [logEmpRows] = await conn.query<RowDataPacket[]>(
      `SELECT DISTINCT pr_employee_id
       FROM pr_attendance_penalty_logs
       WHERE pr_company_id = ?`,
      [companyId]
    );

    const rawEmpIds: Array<number | string> = [];
    for (const r of [...(attEmpRows || []), ...(logEmpRows || [])]) {
      if (r.pr_employee_id !== null && r.pr_employee_id !== undefined && String(r.pr_employee_id).trim() !== '') {
        rawEmpIds.push(r.pr_employee_id);
      }
    }

    if (rawEmpIds.length === 0) {
      if (ownConn) await conn.commit();
      return { employeesRecalculated: 0 };
    }

    // Batch-load company employees once to avoid N+1 key resolution queries
    const [companyEmpRows] = await conn.query<RowDataPacket[]>(
      `SELECT id, pr_employee_id, pr_employee_code
       FROM pr_employee_master
       WHERE pr_company_id = ?`,
      [companyId]
    );

    const byPrEmpId = new Map<string, RowDataPacket>();
    const byId = new Map<number, RowDataPacket>();
    const byCode = new Map<string, RowDataPacket>();
    const idsSharingPrEmpId = new Map<string, Set<number>>();

    for (const emp of companyEmpRows || []) {
      const pk = Number(emp.id);
      if (emp.pr_employee_id != null) {
        const key = String(emp.pr_employee_id);
        if (!byPrEmpId.has(key)) byPrEmpId.set(key, emp);
        let idSet = idsSharingPrEmpId.get(key);
        if (!idSet) {
          idSet = new Set<number>();
          idsSharingPrEmpId.set(key, idSet);
        }
        if (Number.isFinite(pk)) idSet.add(pk);
      }
      if (Number.isFinite(pk) && !byId.has(pk)) {
        byId.set(pk, emp);
      }
      if (emp.pr_employee_code != null) {
        const code = String(emp.pr_employee_code);
        if (!byCode.has(code)) byCode.set(code, emp);
      }
    }

    const processedKeySet = new Set<string>();
    const employeesToProcess: Array<{ canonicalEmpId: number; keys: Array<number | string> }> = [];
    const keyToEmployeeIndex = new Map<string, number>();
    const allKeysSet = new Map<string, number | string>();

    for (const empId of rawEmpIds) {
      const rawStr = String(empId ?? '').trim();
      const numVal = Number(empId);
      const matchedEmp =
        byPrEmpId.get(rawStr) ||
        (Number.isFinite(numVal) ? byId.get(numVal) : undefined) ||
        byCode.get(rawStr);

      const keySet = new Set<number | string>();
      if (Number.isFinite(numVal) && numVal > 0) keySet.add(numVal);
      if (rawStr) keySet.add(rawStr);

      let canonicalEmpId = Number.isFinite(numVal) ? numVal : 0;
      if (matchedEmp) {
        if (matchedEmp.pr_employee_id != null) {
          keySet.add(matchedEmp.pr_employee_id);
          if (Number.isFinite(Number(matchedEmp.pr_employee_id))) {
            keySet.add(Number(matchedEmp.pr_employee_id));
            canonicalEmpId = Number(matchedEmp.pr_employee_id);
          }
        }
        if (matchedEmp.id != null) {
          const empPk = Number(matchedEmp.id);
          if (empPk === canonicalEmpId) {
            keySet.add(empPk);
          } else {
            const collisions = idsSharingPrEmpId.get(String(empPk));
            const hasCollision = collisions
              ? Array.from(collisions).some((otherPk) => otherPk !== empPk)
              : false;
            if (!hasCollision) {
              keySet.add(empPk);
            }
          }
          if (!canonicalEmpId) {
            canonicalEmpId = empPk;
          }
        }
      }

      const keys = Array.from(keySet);
      if (keys.length === 0) continue;

      const signature = canonicalEmpId > 0
        ? `canon:${canonicalEmpId}`
        : `raw:${rawStr}`;

      if (processedKeySet.has(signature) || keys.some((k) => processedKeySet.has(`key:${String(k)}`))) {
        continue;
      }

      const empIdx = employeesToProcess.length;
      employeesToProcess.push({ canonicalEmpId, keys });
      processedKeySet.add(signature);
      for (const k of keys) {
        const strK = String(k);
        processedKeySet.add(`key:${strK}`);
        if (!keyToEmployeeIndex.has(strK)) {
          keyToEmployeeIndex.set(strK, empIdx);
        }
        allKeysSet.set(strK, k);
      }
    }

    const allKeys = Array.from(allKeysSet.values());
    const rowsByEmployee: RowDataPacket[][] = employeesToProcess.map(() => []);
    const seenAttendanceIds = new Set<number>();

    for (const keyChunk of chunkArray(allKeys, 1000)) {
      const [attRows] = await conn.query<RowDataPacket[]>(
        `SELECT pr_attendance_id,
                pr_employee_id,
                pr_company_id,
                DATE_FORMAT(pr_attendance_date, '%Y-%m-%d') AS date_str,
                pr_check_in,
                pr_check_out,
                pr_status,
                pr_overtime_hours,
                pr_is_late,
                pr_is_early_exit,
                pr_late_occurrence_count,
                pr_early_exit_occurrence_count,
                pr_penalty_days,
                pr_penalty_reason,
                pr_pre_penalty_status,
                pr_pre_penalty_ot_hours,
                pr_attendance_detail
         FROM pr_attendance
         WHERE pr_company_id = ?
           AND pr_employee_id IN (?)
         ORDER BY pr_attendance_date ASC, pr_attendance_id ASC`,
        [companyId, keyChunk]
      );

      for (const row of attRows || []) {
        const attId = Number(row.pr_attendance_id);
        if (seenAttendanceIds.has(attId)) continue;
        seenAttendanceIds.add(attId);
        const empIdx = keyToEmployeeIndex.get(String(row.pr_employee_id ?? '').trim());
        if (empIdx !== undefined) {
          rowsByEmployee[empIdx].push(row);
        }
      }
    }

    const allAffectedAttIds: number[] = [];
    const allAttendanceUpdates: any[][] = [];
    const allPenaltyLogsToInsert: any[][] = [];

    for (let i = 0; i < employeesToProcess.length; i++) {
      const empRows = rowsByEmployee[i];
      if (empRows.length > 1) {
        empRows.sort((a, b) => {
          const da = String(a.date_str || '');
          const db = String(b.date_str || '');
          if (da !== db) return da < db ? -1 : 1;
          return Number(a.pr_attendance_id) - Number(b.pr_attendance_id);
        });
      }

      const result = computeEmployeeTimelineUpdates({
        companyId,
        canonicalEmpId: employeesToProcess[i].canonicalEmpId,
        rows: empRows,
        getRuleForDate,
        effectiveFromDate,
      });

      allAffectedAttIds.push(...result.affectedAttIds);
      allAttendanceUpdates.push(...result.attendanceUpdates);
      allPenaltyLogsToInsert.push(...result.penaltyLogsToInsert);
    }

    await persistTimelineUpdates({
      conn,
      companyId,
      allKeys,
      effectiveFromDate,
      affectedAttIds: allAffectedAttIds,
      attendanceUpdates: allAttendanceUpdates,
      penaltyLogsToInsert: allPenaltyLogsToInsert,
    });

    if (ownConn) {
      await conn.commit();
    }

    return { employeesRecalculated: employeesToProcess.length };
  } catch (err) {
    if (ownConn) {
      try {
        await conn.rollback();
      } catch {}
    }
    throw err;
  } finally {
    if (ownConn) {
      conn.release();
    }
  }
}

const activeRecalcByTenantCompany = new Map<string, Promise<void>>();
const pendingRecalcByTenantCompany = new Map<string, { fromDate?: string | null }>();

/**
 * Queues a non-blocking, per-tenant-and-company serialized background recalculation
 * so rule saves respond immediately while overlapping updates coalesce cleanly.
 */
export function scheduleCompanyPenaltyRecalculation(params: {
  companyId: number;
  fromDate?: string | null;
}): void {
  const { companyId, fromDate } = params;
  if (!Number.isFinite(companyId) || companyId <= 0) return;

  const tenantDb = getActiveTenantDatabase();
  const queueKey = `${tenantDb || 'default'}:${companyId}`;

  if (activeRecalcByTenantCompany.has(queueKey)) {
    const existing = pendingRecalcByTenantCompany.get(queueKey);
    const mergedFromDate = !existing
      ? fromDate
      : !existing.fromDate || !fromDate
        ? null
        : existing.fromDate < fromDate
          ? existing.fromDate
          : fromDate;
    pendingRecalcByTenantCompany.set(queueKey, { fromDate: mergedFromDate });
    return;
  }

  const executeLoop = async () => {
    let nextFromDate = fromDate;
    while (true) {
      try {
        await recalculateCompanyPenaltyTimelines({ companyId, fromDate: nextFromDate });
      } catch (err) {
        console.error(`[PenaltyService] Background recalculation failed for ${queueKey}:`, err);
      }
      const queued = pendingRecalcByTenantCompany.get(queueKey);
      if (!queued) break;
      pendingRecalcByTenantCompany.delete(queueKey);
      nextFromDate = queued.fromDate;
    }
  };

  const runPromise = (
    tenantDb ? runWithDatabase(tenantDb, executeLoop) : executeLoop()
  ).finally(() => {
    activeRecalcByTenantCompany.delete(queueKey);
  });

  activeRecalcByTenantCompany.set(queueKey, runPromise);
}
