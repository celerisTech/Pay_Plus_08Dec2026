import 'server-only';
import pool, { getActiveTenantDatabase, type DBConnection } from '@/lib/db';
import { logActivityBatch, ActivityLogBatchItem } from '@/lib/activity-logger';
import {
  createBiometricEmployeeMatcher,
  summarizeUnmappedPunches,
  type BiometricUserMappingRecord,
  type UnmappedPunchRecord,
  type UnmappedUserSummary,
} from '@/lib/biometric-device/employee-matcher';
import { resolveBiometricPunchLogicalShift, shiftYMD } from '@/lib/shift-attendance';
import type {
  AnalysisResult, DeviceEventLog, DeviceLog, DeviceUser, EmployeeComparison, EmployeeIssue, LogAnalysisRow,
} from './types';

declare global {
  var _findDeviceTablesReady: boolean | undefined;
  var _biometricBackupTablesReady: boolean | undefined;
  var _biometricBackupTableDbs: Set<string> | undefined;
}

export async function ensureBiometricBackupTables(conn: any): Promise<void> {
  let dbKey = getActiveTenantDatabase() || '';
  if (!dbKey) {
    try {
      const [dbRows]: any = await conn.query('SELECT DATABASE() AS db');
      if (dbRows && dbRows[0]?.db) dbKey = String(dbRows[0].db);
    } catch {}
  }
  const cacheKey = dbKey || 'default';
  const readyDbs = (globalThis._biometricBackupTableDbs ??= new Set<string>());
  if (readyDbs.has(cacheKey)) return;

  await conn.query(`
    CREATE TABLE IF NOT EXISTS pr_biometric_device_backups (
      \`id\` int NOT NULL AUTO_INCREMENT,
      \`backup_uuid\` varchar(36) DEFAULT NULL,
      \`pr_company_id\` int NOT NULL,
      \`device_ip\` varchar(50) NOT NULL,
      \`device_port\` int NOT NULL DEFAULT 4370,
      \`backup_timestamp\` datetime DEFAULT CURRENT_TIMESTAMP,
      \`total_users\` int DEFAULT 0,
      \`total_logs\` int DEFAULT 0,
      \`total_templates\` int DEFAULT 0,
      \`backup_payload\` longtext NOT NULL,
      \`encryption_algorithm\` varchar(50) DEFAULT 'aes-256-gcm',
      \`algorithm_version\` varchar(50) DEFAULT NULL,
      \`key_version\` varchar(20) DEFAULT 'v2',
      \`checksum\` varchar(64) NOT NULL,
      \`backup_status\` enum('SUCCESS','PARTIAL','FAILED','NOT_VERIFIED') DEFAULT 'SUCCESS',
      \`created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`),
      UNIQUE KEY \`uq_backup_uuid\` (\`backup_uuid\`),
      KEY \`idx_bio_backup\` (\`pr_company_id\`, \`device_ip\`, \`backup_timestamp\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `);

  try {
    const [uuidCols]: any = await conn.query("SHOW COLUMNS FROM pr_biometric_device_backups LIKE 'backup_uuid'");
    if (!uuidCols || uuidCols.length === 0) {
      await conn.query("ALTER TABLE pr_biometric_device_backups ADD COLUMN backup_uuid VARCHAR(36) NULL AFTER id");
      await conn.query("ALTER TABLE pr_biometric_device_backups ADD UNIQUE KEY uq_backup_uuid (backup_uuid)");
    }
  } catch (uuidErr) {
    console.warn('[BiometricStore] Notice checking backup_uuid column:', uuidErr);
  }

  try {
    const [cols]: any = await conn.query("SHOW COLUMNS FROM pr_biometric_device_backups LIKE 'key_version'");
    if (!cols || cols.length === 0) {
      await conn.query("ALTER TABLE pr_biometric_device_backups ADD COLUMN key_version VARCHAR(20) DEFAULT 'v2' AFTER algorithm_version");
    }
  } catch (colErr) {
    console.warn('[BiometricStore] Notice checking key_version column:', colErr);
  }

  try {
    const [portCols]: any = await conn.query("SHOW COLUMNS FROM pr_biometric_device_backups LIKE 'device_port'");
    if (!portCols || portCols.length === 0) {
      await conn.query("ALTER TABLE pr_biometric_device_backups ADD COLUMN device_port INT NOT NULL DEFAULT 4370 AFTER device_ip");
    }
  } catch (portErr) {
    console.warn('[BiometricStore] Notice checking device_port column:', portErr);
  }

  try {
    const [statusCols]: any = await conn.query("SHOW COLUMNS FROM pr_biometric_device_backups LIKE 'backup_status'");
    if (statusCols && statusCols.length > 0 && !statusCols[0].Type.includes('NOT_VERIFIED')) {
      await conn.query("ALTER TABLE pr_biometric_device_backups MODIFY COLUMN backup_status ENUM('SUCCESS','PARTIAL','FAILED','NOT_VERIFIED') DEFAULT 'SUCCESS'");
    }
  } catch (statusErr) {
    console.warn('[BiometricStore] Notice checking backup_status enum:', statusErr);
  }

  await conn.query(`
    CREATE TABLE IF NOT EXISTS pr_biometric_resync_runs (
      \`id\` int NOT NULL AUTO_INCREMENT,
      \`pr_company_id\` int NOT NULL,
      \`device_ip\` varchar(50) NOT NULL,
      \`backup_id\` int DEFAULT NULL,
      \`current_phase\` enum('IDLE','PROBING','BACKING_UP','COMPLETED','FAILED') DEFAULT 'IDLE',
      \`execution_status\` enum('PENDING','RUNNING','SUCCESS','FAILED') DEFAULT 'PENDING',
      \`total_steps\` int DEFAULT 2,
      \`completed_steps\` int DEFAULT 0,
      \`error_message\` text DEFAULT NULL,
      \`started_at\` datetime DEFAULT CURRENT_TIMESTAMP,
      \`completed_at\` datetime DEFAULT NULL,
      \`created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`),
      KEY \`idx_resync_runs\` (\`pr_company_id\`, \`device_ip\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `);

  await conn.query(`
    CREATE TABLE IF NOT EXISTS pr_biometric_deleted_records (
      \`id\` int NOT NULL AUTO_INCREMENT,
      \`pr_company_id\` int NOT NULL,
      \`device_ip\` varchar(50) NOT NULL,
      \`device_port\` int NOT NULL DEFAULT 4370,
      \`delete_type\` enum('USER','FINGERPRINT','ATTENDANCE_LOG') NOT NULL,
      \`device_user_id\` varchar(50) NOT NULL,
      \`pr_employee_id\` int DEFAULT NULL,
      \`employee_name\` varchar(150) DEFAULT NULL,
      \`role\` varchar(50) DEFAULT NULL,
      \`card_no\` varchar(50) DEFAULT NULL,
      \`fingerprint_count\` int DEFAULT 0,
      \`deleted_snapshot\` json DEFAULT NULL,
      \`backup_id\` int DEFAULT NULL,
      \`backup_uuid\` varchar(36) DEFAULT NULL,
      \`deleted_by\` varchar(100) NOT NULL,
      \`deleted_at\` datetime DEFAULT CURRENT_TIMESTAMP,
      \`status\` varchar(20) DEFAULT 'SUCCESS',
      \`notes\` varchar(255) DEFAULT NULL,
      PRIMARY KEY (\`id\`),
      KEY \`idx_del_comp_dev\` (\`pr_company_id\`, \`device_ip\`),
      KEY \`idx_del_dev_user\` (\`device_user_id\`),
      KEY \`idx_del_time\` (\`deleted_at\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `);

  readyDbs.add(cacheKey);
}

export async function ensureFindDeviceTables(conn: DBConnection): Promise<void> {
  if (globalThis._findDeviceTablesReady) return;
  await conn.query(`CREATE TABLE IF NOT EXISTS pr_biometric_user_mapping (
    pr_mapping_id int NOT NULL AUTO_INCREMENT,
    pr_company_id int NOT NULL,
    pr_device_user_id varchar(50) NOT NULL,
    pr_employee_id int NOT NULL,
    pr_device_serial varchar(100) DEFAULT NULL,
    is_enrolled tinyint(1) DEFAULT 0,
    pushed_at datetime DEFAULT NULL,
    pr_created_at datetime DEFAULT CURRENT_TIMESTAMP,
    pr_created_by varchar(100) DEFAULT NULL,
    PRIMARY KEY (pr_mapping_id),
    UNIQUE KEY uq_bio_user_map (pr_company_id, pr_device_user_id),
    KEY idx_bio_map_employee (pr_company_id, pr_employee_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await conn.query(`CREATE TABLE IF NOT EXISTS pr_biometric_device_log (
    pr_log_id int NOT NULL AUTO_INCREMENT,
    pr_company_id int DEFAULT NULL,
    pr_ip varchar(45) DEFAULT NULL,
    pr_port int DEFAULT NULL,
    pr_serial varchar(100) DEFAULT NULL,
    pr_event varchar(50) NOT NULL,
    pr_status varchar(20) NOT NULL,
    pr_message text,
    pr_created_at datetime DEFAULT CURRENT_TIMESTAMP,
    pr_created_by varchar(100) DEFAULT NULL,
    PRIMARY KEY (pr_log_id),
    KEY idx_bio_dev_log_time (pr_created_at),
    KEY idx_bio_dev_log_ip (pr_ip)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  globalThis._findDeviceTablesReady = true;
}

export async function withConnection<T>(fn: (conn: DBConnection) => Promise<T>): Promise<T> {
  const conn = await pool.getConnection();
  try {
    await ensureFindDeviceTables(conn);
    return await fn(conn);
  } finally {
    conn.release();
  }
}

export interface DeviceEventInput {
  companyId?: number | null;
  ip?: string | null;
  port?: number | null;
  serial?: string | null;
  event: string;
  status: DeviceEventLog['status'];
  message: string;
  createdBy?: string | null;
}

// Diagnostics must never break the main flow.
export async function logDeviceEvent(e: DeviceEventInput): Promise<void> {
  try {
    await withConnection((conn) => conn.query(
      `INSERT INTO pr_biometric_device_log (pr_company_id, pr_ip, pr_port, pr_serial, pr_event, pr_status, pr_message, pr_created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [e.companyId ?? null, e.ip ?? null, e.port ?? null, e.serial ?? null, e.event, e.status, e.message.slice(0, 4000), e.createdBy ?? null],
    ));
  } catch (err) {
    console.error('[Find Device] Failed to write device log:', err);
  }
}

export async function lastSuccessfulSync(ips: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (!ips.length) return map;
  try {
    const [rows] = await withConnection((conn) => conn.query<{ pr_ip: string; last: string }[]>(
      `SELECT pr_ip, MAX(pr_created_at) AS last FROM pr_biometric_device_log
       WHERE pr_ip IN (?) AND pr_status = 'SUCCESS' AND pr_event IN ('IMPORT_LOGS', 'IMPORT_EMPLOYEES')
       GROUP BY pr_ip`,
      [ips],
    ));
    rows.forEach((r) => map.set(r.pr_ip, String(r.last)));
  } catch (err) {
    console.error('[Find Device] Failed to read last sync:', err);
  }
  return map;
}

// ─── Comparison ──────────────────────────────────────────────────────────────

interface EmployeeRow {
  id: number;
  pr_company_id?: number;
  pr_employee_id: number;
  pr_employee_code: string | null;
  pr_first_name: string | null;
  pr_middle_name: string | null;
  pr_last_name: string | null;
  pr_is_active: number;
  pr_date_of_joining: string | null;
}

export const normalizeUserId = (id: string) => {
  const t = String(id ?? '').trim();
  return /^\d+$/.test(t) ? t.replace(/^0+/, '') || '0' : t.toUpperCase();
};
const isNumericId = (id: string) => /^\d+$/.test(id) && Number(id) > 0 && Number(id) <= 2147483647;
const normName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const fullName = (e: EmployeeRow) => [e.pr_first_name, e.pr_middle_name, e.pr_last_name].filter(Boolean).join(' ').trim();
const isPlaceholderName = (name: string, userId: string) => !name.trim() || normName(name) === normName(`user${userId}`) || /^\d+$/.test(name.trim());
const LOG_TIME_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

export interface CompanyContext {
  companyId: number;
  employees: EmployeeRow[];
  byEmployeeId: Map<number, EmployeeRow>;
  mappings: Map<string, number>;
  mappingRecords: BiometricUserMappingRecord[];
}

export async function loadCompanyContext(conn: DBConnection, companyId: number): Promise<CompanyContext> {
  const [employees] = await conn.query<EmployeeRow[]>(
    `SELECT id, pr_company_id, pr_employee_id, pr_employee_code, pr_first_name, pr_middle_name, pr_last_name, pr_is_active, pr_date_of_joining
     FROM pr_employee_master WHERE pr_company_id = ?`,
    [companyId],
  );
  const [maps] = await conn.query<BiometricUserMappingRecord[]>(
    'SELECT pr_company_id, pr_device_user_id, pr_employee_id, pr_device_serial FROM pr_biometric_user_mapping WHERE pr_company_id = ?',
    [companyId],
  );
  return {
    companyId,
    employees,
    byEmployeeId: new Map(employees.map((e) => [Number(e.pr_employee_id), e])),
    mappings: new Map(maps.map((m) => [normalizeUserId(String(m.pr_device_user_id)), Number(m.pr_employee_id)])),
    mappingRecords: maps,
  };
}

// Mapping record first (company + device scoped), then strict pr_employee_id match. Never by PK id or name.
export function resolveEmployee(
  ctx: CompanyContext,
  userId: string,
  deviceSerial?: string | null
): { employee: EmployeeRow | null; source: EmployeeComparison['matchSource'] } {
  const matcher = createBiometricEmployeeMatcher({
    companyId: ctx.companyId,
    employees: ctx.employees,
    mappings: ctx.mappingRecords,
    deviceSerial,
  });
  const res = matcher.resolve(userId, deviceSerial);
  return {
    employee: res.matched ? res.employee : null,
    source: res.matchSource,
  };
}

const toSummary = (e: EmployeeRow) => ({ id: e.id, employeeId: Number(e.pr_employee_id), code: e.pr_employee_code, name: fullName(e) });

export async function compareEmployees(conn: DBConnection, companyId: number, ctx: CompanyContext, users: DeviceUser[]): Promise<EmployeeComparison[]> {
  const byCode = new Map(ctx.employees.filter((e) => e.pr_employee_code).map((e) => [String(e.pr_employee_code).trim().toUpperCase(), e]));
  const byName = new Map<string, EmployeeRow>();
  ctx.employees.forEach((e) => { const n = normName(fullName(e)); if (n) byName.set(n, e); });

  const idCounts = new Map<string, number>();
  users.forEach((u) => { const k = normalizeUserId(u.userId); idCounts.set(k, (idCounts.get(k) ?? 0) + 1); });

  const unmatchedNumeric = users
    .map((u) => normalizeUserId(u.userId))
    .filter((k) => isNumericId(k) && !ctx.byEmployeeId.has(Number(k)) && !ctx.mappings.has(k))
    .map(Number);
  const usedElsewhere = new Set<number>();
  for (let i = 0; i < unmatchedNumeric.length; i += 1000) {
    const [rows] = await conn.query<{ pr_employee_id: number }[]>(
      'SELECT pr_employee_id FROM pr_employee_master WHERE pr_company_id <> ? AND pr_employee_id IN (?)',
      [companyId, unmatchedNumeric.slice(i, i + 1000)],
    );
    rows.forEach((r) => usedElsewhere.add(Number(r.pr_employee_id)));
  }

  return users.map((u) => {
    const key = normalizeUserId(u.userId);
    const issues: EmployeeIssue[] = [];
    const { employee, source } = resolveEmployee(ctx, u.userId);
    if ((idCounts.get(key) ?? 0) > 1) issues.push('DUPLICATE_DEVICE_ID');
    const missingName = isPlaceholderName(u.name, u.userId);
    if (missingName) issues.push('MISSING_INFO');

    if (employee) {
      const a = normName(u.name);
      const b = normName(fullName(employee));
      if (!missingName && a && b && !(a === b || a.includes(b) || b.includes(a))) issues.push('NAME_MISMATCH');
      if (!employee.pr_is_active) issues.push('INACTIVE_EMPLOYEE');
      return {
        userId: u.userId, deviceName: u.name, status: 'EXISTING', matchSource: source,
        employee: { ...toSummary(employee), active: !!employee.pr_is_active }, suggested: null, issues, importable: false,
      };
    }

    let suggested: EmployeeRow | null = null;
    if (!isNumericId(key)) issues.push('NON_NUMERIC_ID');
    else if (usedElsewhere.has(Number(key))) issues.push('ID_USED_BY_OTHER_COMPANY');
    const codeHit = byCode.get(String(u.userId).trim().toUpperCase());
    if (codeHit) { issues.push('CODE_MATCH_ONLY'); suggested = codeHit; }
    const nameHit = missingName ? undefined : byName.get(normName(u.name));
    if (nameHit) { issues.push('POSSIBLE_DUPLICATE'); suggested = suggested ?? nameHit; }

    const importable = isNumericId(key) && !usedElsewhere.has(Number(key)) && !missingName;
    return {
      userId: u.userId, deviceName: u.name, status: 'NEW', matchSource: null, employee: null,
      suggested: suggested ? toSummary(suggested) : null, issues, importable,
    };
  });
}

export async function analyzeLogs(conn: DBConnection, companyId: number, ctx: CompanyContext, logs: DeviceLog[]): Promise<LogAnalysisRow[]> {
  const maxValid = new Date(Date.now() + 24 * 3600 * 1000);
  const valid = logs.filter((l) => LOG_TIME_RE.test(l.time)).map((l) => l.time).sort();
  const existing = new Set<string>();
  if (valid.length) {
    // Limit DB query to the most recent 90 days of logs to prevent scanning massive historical tables
    const latestTime = valid[valid.length - 1];
    const latestDate = new Date(latestTime.replace(' ', 'T'));
    const ninetyDaysAgo = new Date(latestDate.getTime() - 90 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    const minCheckDate = valid[0] < ninetyDaysAgo ? ninetyDaysAgo : valid[0];

    const [rows] = await conn.query<{ employee_id: number; log_time: string }[]>(
      'SELECT employee_id, log_time FROM biometric_logs WHERE pr_company_id = ? AND log_time >= ? AND log_time <= ?',
      [companyId, `${minCheckDate} 00:00:00`, `${valid[valid.length - 1]}`],
    );
    rows.forEach((r) => existing.add(`${r.employee_id}|${String(r.log_time).slice(0, 19)}`));
  }

  const seen = new Set<string>();
  return logs.map((l, index) => {
    const key = normalizeUserId(l.userId);
    if (!key || !LOG_TIME_RE.test(l.time)) return { index, status: 'INVALID', employeeId: null, reason: !key ? 'Missing user ID' : 'Unreadable timestamp' };
    const d = new Date(l.time.replace(' ', 'T'));
    // Year 2000 is the ZK protocol's zero epoch — punches stamped then come from a reset device clock.
    if (isNaN(d.getTime()) || d.getFullYear() <= 2000 || d > maxValid) return { index, status: 'INVALID', employeeId: null, reason: 'Timestamp out of range (check device clock)' };

    const dupKey = `${key}|${l.time}`;
    if (seen.has(dupKey)) return { index, status: 'DUPLICATE', employeeId: null, reason: 'Same user and time already in device data' };
    seen.add(dupKey);

    const { employee } = resolveEmployee(ctx, l.userId);
    const employeeId = employee ? Number(employee.pr_employee_id) : null;
    const rawId = isNumericId(key) ? Number(key) : null;
    if ((employeeId !== null && existing.has(`${employeeId}|${l.time}`)) || (rawId !== null && existing.has(`${rawId}|${l.time}`))) {
      return { index, status: 'EXISTING', employeeId, reason: null };
    }
    return { index, status: 'NEW', employeeId, reason: employeeId === null ? 'Employee not in PayPlus — import or map first' : null };
  });
}

export async function analyze(companyId: number, users: DeviceUser[], logs: DeviceLog[]): Promise<AnalysisResult> {
  return withConnection(async (conn) => {
    const ctx = await loadCompanyContext(conn, companyId);
    const employees = await compareEmployees(conn, companyId, ctx, users);
    const logRows = await analyzeLogs(conn, companyId, ctx, logs);
    const count = (s: LogAnalysisRow['status']) => logRows.filter((r) => r.status === s).length;
    return {
      employees,
      logs: logRows,
      summary: {
        existingEmployees: employees.filter((e) => e.status === 'EXISTING').length,
        newEmployees: employees.filter((e) => e.status === 'NEW').length,
        mismatches: employees.filter((e) => e.issues.length > 0).length,
        newLogs: count('NEW'),
        newLogsImportable: logRows.filter((r) => r.status === 'NEW' && r.employeeId !== null).length,
        existingLogs: count('EXISTING'),
        duplicateLogs: count('DUPLICATE'),
        invalidLogs: count('INVALID'),
      },
    };
  });
}

// ─── Mapping ─────────────────────────────────────────────────────────────────

export async function saveMapping(companyId: number, deviceUserId: string, employeeId: number | null, serial: string | null, createdBy: string | null): Promise<string | null> {
  return withConnection(async (conn) => {
    const key = normalizeUserId(deviceUserId);
    if (!key) return 'Device user ID is required';
    if (employeeId === null) {
      await conn.query('DELETE FROM pr_biometric_user_mapping WHERE pr_company_id = ? AND pr_device_user_id = ?', [companyId, key]);
      return null;
    }
    const [emp] = await conn.query<{ id: number }[]>('SELECT id FROM pr_employee_master WHERE pr_company_id = ? AND pr_employee_id = ?', [companyId, employeeId]);
    if (!emp.length) return `Employee ID ${employeeId} does not exist in this company`;
    const [taken] = await conn.query<{ pr_device_user_id: string }[]>(
      'SELECT pr_device_user_id FROM pr_biometric_user_mapping WHERE pr_company_id = ? AND pr_employee_id = ? AND pr_device_user_id <> ?',
      [companyId, employeeId, key],
    );
    if (taken.length) return `Employee ID ${employeeId} is already mapped to device user ${taken[0].pr_device_user_id}`;
    await conn.query(
      `INSERT INTO pr_biometric_user_mapping (pr_company_id, pr_device_user_id, pr_employee_id, pr_device_serial, pr_created_by)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE pr_employee_id = VALUES(pr_employee_id), pr_device_serial = VALUES(pr_device_serial), pr_created_by = VALUES(pr_created_by)`,
      [companyId, key, employeeId, serial, createdBy],
    );
    return null;
  });
}

// ─── Employee import (insert only — never updates existing employees) ────────

export interface EmployeeImportResult {
  created: { userId: string; employeeId: number; code: string; name: string }[];
  skipped: { userId: string; reason: string }[];
}

export async function importEmployees(companyId: number, users: DeviceUser[], selectedIds: string[], dryRun: boolean, createdBy: string): Promise<EmployeeImportResult> {
  return withConnection(async (conn) => {
    const ctx = await loadCompanyContext(conn, companyId);
    const selected = new Set(selectedIds.map(normalizeUserId));
    const seen = new Set<string>();
    const candidates = users.filter((u) => {
      const k = normalizeUserId(u.userId);
      if (!selected.has(k) || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    const comparison = await compareEmployees(conn, companyId, ctx, candidates);
    const result: EmployeeImportResult = { created: [], skipped: [] };

    const prefix = `EMP${companyId}`;
    const [maxCode] = await conn.query<{ pr_employee_code: string }[]>(
      'SELECT pr_employee_code FROM pr_employee_master WHERE pr_company_id = ? AND pr_employee_code LIKE ? ORDER BY pr_employee_code DESC LIMIT 1',
      [companyId, `${prefix}%`],
    );
    let nextNumber = maxCode.length ? (parseInt(maxCode[0].pr_employee_code.substring(prefix.length)) || 0) + 1 : 1;

    const toCreate = comparison.filter((c) => {
      if (c.status !== 'NEW') { result.skipped.push({ userId: c.userId, reason: 'Already exists in PayPlus' }); return false; }
      if (!c.importable) { result.skipped.push({ userId: c.userId, reason: c.issues.join(', ') || 'Not importable' }); return false; }
      return true;
    });

    // Row ids are global and not always equal to pr_employee_id (Employee Master allocates MAX+1).
    // Keep id == employee ID when free (the existing sync relies on it), else allocate like Employee Master.
    const wantedIds = toCreate.map((c) => Number(normalizeUserId(c.userId)));
    const takenIds = new Set<number>();
    if (wantedIds.length) {
      const [rows] = await conn.query<{ id: number }[]>('SELECT id FROM pr_employee_master WHERE id IN (?)', [wantedIds]);
      rows.forEach((r) => takenIds.add(Number(r.id)));
    }
    const [maxRows] = await conn.query<{ maxId: number; maxEmpId: number }[]>(
      'SELECT COALESCE(MAX(id), 0) AS maxId, COALESCE(MAX(pr_employee_id), 0) AS maxEmpId FROM pr_employee_master',
    );
    let nextRowId = Math.max(Number(maxRows[0].maxId), Number(maxRows[0].maxEmpId), ...wantedIds) + 1;

    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    if (!dryRun && toCreate.length) await conn.beginTransaction();
    try {
      for (const c of toCreate) {
        const employeeId = Number(normalizeUserId(c.userId));
        const rowId = takenIds.has(employeeId) ? nextRowId++ : employeeId;
        const code = `${prefix}${String(nextNumber++).padStart(4, '0')}`;
        const parts = c.deviceName.trim().split(/\s+/);
        if (!dryRun) {
          await conn.query(
            `INSERT INTO pr_employee_master (
              id, pr_employee_id, pr_company_id, pr_employee_code, pr_first_name, pr_last_name,
              pr_employee_type, pr_employment_status, pr_is_active, pr_created_at, pr_created_by, pr_salary_currency
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [rowId, employeeId, companyId, code, parts[0], parts.slice(1).join(' ') || null, 'PERMANENT', 'ACTIVE', 1, now, createdBy, 'INR'],
          );
        }
        result.created.push({ userId: c.userId, employeeId, code, name: c.deviceName });
      }
      if (!dryRun && toCreate.length) {
        await conn.commit();
        const empInsertLogs: ActivityLogBatchItem[] = result.created.map((c) => ({
          companyId,
          moduleName: 'Biometric Device Employee Import',
          tableName: 'pr_employee_master',
          recordId: c.employeeId,
          actionType: 'INSERT',
          oldData: null,
          newData: { pr_employee_id: c.employeeId, pr_company_id: companyId, pr_employee_code: c.code, pr_first_name: c.name },
          changedBy: createdBy,
          employeeId: c.employeeId,
          logTableName: 'pr_employee_master_activity_logs',
        }));
        if (empInsertLogs.length > 0) {
          await logActivityBatch(empInsertLogs);
        }
      }
    } catch (err) {
      if (!dryRun && toCreate.length) await conn.rollback();
      throw err;
    }
    return result;
  });
}

// ─── Attendance log import (only missing punches; duplicates blocked by unique key) ──

export interface LogImportOptions {
  companyId: number;
  logs: DeviceLog[];
  userIds: string[] | null;
  fromDate: string | null;
  toDate: string | null;
  dryRun: boolean;
  deviceId?: string | null;
}

export interface LogImportResult {
  toImport: number;
  inserted: number;
  skippedExisting: number;
  skippedDuplicate: number;
  skippedInvalid: number;
  skippedUnmatched: number;
  skippedOutOfRange: number;
  unmatchedIds: string[];
  unmappedUsers: UnmappedUserSummary[];
  warning: string | null;
  affectedDays: string[];
  perEmployee: { employeeId: number; name: string; count: number }[];
  attendanceRowsUpdated: number;
}

export async function importLogs(opts: LogImportOptions): Promise<LogImportResult> {
  return withConnection(async (conn) => {
    const ctx = await loadCompanyContext(conn, opts.companyId);
    const rows = await analyzeLogs(conn, opts.companyId, ctx, opts.logs);
    const userFilter = opts.userIds ? new Set(opts.userIds.map(normalizeUserId)) : null;
    const result: LogImportResult = {
      toImport: 0, inserted: 0, skippedExisting: 0, skippedDuplicate: 0, skippedInvalid: 0,
      skippedUnmatched: 0, skippedOutOfRange: 0, unmatchedIds: [], unmappedUsers: [], warning: null,
      affectedDays: [], perEmployee: [], attendanceRowsUpdated: 0,
    };

    const inserts: [number, number, string, number, number, number, number][] = [];
    const perEmp = new Map<number, number>();
    const pairs = new Set<string>();
    const unmappedRecords: UnmappedPunchRecord[] = [];
    rows.forEach((r) => {
      const log = opts.logs[r.index];
      if (userFilter && !userFilter.has(normalizeUserId(log.userId))) return;
      const day = log.time.slice(0, 10);
      if ((opts.fromDate && day < opts.fromDate) || (opts.toDate && day > opts.toDate)) { result.skippedOutOfRange++; return; }
      if (r.status === 'EXISTING') { result.skippedExisting++; return; }
      if (r.status === 'DUPLICATE') { result.skippedDuplicate++; return; }
      if (r.status === 'INVALID') { result.skippedInvalid++; return; }
      if (r.employeeId === null) {
        result.skippedUnmatched++;
        unmappedRecords.push({
          deviceUserId: String(log.userId || '').trim(),
          companyId: opts.companyId,
          deviceId: opts.deviceId || 'find-device',
          punchDate: day,
          reason: 'NO_MAPPING',
        });
        return;
      }
      // Same row shape the existing device sync writes, so shift calculations treat it identically.
      inserts.push([r.employeeId, opts.companyId, log.time, 0, 0, 0, 0]);
      perEmp.set(r.employeeId, (perEmp.get(r.employeeId) ?? 0) + 1);
      pairs.add(`${r.employeeId}|${day}`);
    });

    const unmappedSummary = summarizeUnmappedPunches(unmappedRecords);
    result.unmatchedIds = unmappedSummary.unmatchedIds;
    result.unmappedUsers = unmappedSummary.unmappedUsers;
    result.warning = unmappedSummary.warningMessage;

    result.toImport = inserts.length;
    result.affectedDays = Array.from(new Set(Array.from(pairs).map((p) => p.split('|')[1]))).sort();
    result.perEmployee = Array.from(perEmp.entries()).map(([employeeId, count]) => {
      const e = ctx.byEmployeeId.get(employeeId);
      return { employeeId, name: e ? fullName(e) : '', count };
    });
    if (opts.dryRun || !inserts.length) return result;

    await conn.beginTransaction();
    try {
      for (let i = 0; i < inserts.length; i += 1000) {
        const [res] = await conn.query<{ affectedRows: number }>(
          'INSERT IGNORE INTO biometric_logs (employee_id, pr_company_id, log_time, col1, col2, col3, col4) VALUES ?',
          [inserts.slice(i, i + 1000)],
        );
        result.inserted += Number(res.affectedRows) || 0;
      }
      result.attendanceRowsUpdated = await upsertDailyAttendance(conn, opts.companyId, ctx, Array.from(pairs));
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    }

    if (result.affectedDays.length > 0) {
      try {
        const { syncFaceAttendance } = await import('@/lib/face-attendance-sync');
        await syncFaceAttendance({
          companyId: opts.companyId,
          fromDate: result.affectedDays[0],
          toDate: result.affectedDays[result.affectedDays.length - 1],
          forceReconcile: true,
        });
      } catch (faceErr: any) {
        console.warn('[Find Device Import] Face attendance re-merge warning:', faceErr?.message);
      }
    }
    return result;
  });
}

const RECALC_STATUSES = new Set(['PRESENT', 'ABSENT', 'HALF_DAY']);

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// pr_attendance.pr_employee_id references pr_employee_master.pr_employee_id (FK), not the row id.
// First-pass day rows from all stored punches (same rules as the existing sync's aggregation
// step), batched per employee chunk — one query per day over a remote DB took hours.
// Leave / holiday / week-off rows are never touched.
async function upsertDailyAttendance(conn: DBConnection, companyId: number, ctx: CompanyContext, pairs: string[]): Promise<number> {
  if (!pairs.length) return 0;
  const [company] = await conn.query<{ pr_full_day_hours: string | null }[]>('SELECT pr_full_day_hours FROM pr_company_master WHERE pr_company_id = ?', [companyId]);
  const companyHours = Number(company[0]?.pr_full_day_hours);
  const wanted = new Set(pairs);
  const days = pairs.map((p) => p.split('|')[1]).sort();
  const [minDay, maxDay] = [days[0], days[days.length - 1]];
  const empIds = Array.from(new Set(pairs.map((p) => Number(p.split('|')[0]))));
  const today = ymd(new Date());
  const nowStr = new Date().toISOString().slice(0, 19).replace('T', ' ');
  let updated = 0;

  // Load active shift assignments so cross-midnight night-shift morning punches pair onto previous night shift date
  const shiftsByEmp = new Map<number, any[]>();
  try {
    const [shiftRows] = await conn.query<any[]>(
      `SELECT sa.pr_employee_id,
              DATE_FORMAT(sa.pr_from_date, '%Y-%m-%d') AS pr_from_date,
              DATE_FORMAT(sa.pr_to_date, '%Y-%m-%d') AS pr_to_date,
              s.pr_start_time, s.pr_end_time, s.pr_is_night_shift,
              s.pr_is_saturday_short_day, s.pr_short_days,
              s.pr_saturday_start_time, s.pr_saturday_end_time,
              e.pr_employee_id AS matched_biz_id
       FROM pr_shift_assignment sa
       INNER JOIN pr_shift_master s ON sa.pr_shift_id = s.pr_shift_id
       INNER JOIN pr_employee_master e ON (sa.pr_employee_id = e.id OR sa.pr_employee_id = e.pr_employee_id)
       WHERE e.pr_company_id = ? AND sa.pr_is_active = 1 AND s.pr_is_active = 1
       ORDER BY sa.pr_from_date DESC`,
      [companyId],
    );
    for (const sr of shiftRows || []) {
      const k = Number(sr.matched_biz_id || sr.pr_employee_id);
      if (!shiftsByEmp.has(k)) shiftsByEmp.set(k, []);
      shiftsByEmp.get(k)!.push(sr);
    }
  } catch {}
  const getEmpShiftForDate = (empId: number, dStr: string) =>
    (shiftsByEmp.get(empId) || []).find((sa) => (!sa.pr_from_date || sa.pr_from_date <= dStr) && (!sa.pr_to_date || dStr <= sa.pr_to_date)) || null;

  const prevMinDay = shiftYMD(minDay, -1);

  for (let i = 0; i < empIds.length; i += 200) {
    const ids = empIds.slice(i, i + 200);
    const [rawLogs] = await conn.query<{ employee_id: number; d: string; t: string; log_str: string }[]>(
      `SELECT employee_id,
              DATE_FORMAT(log_time, '%Y-%m-%d') AS d,
              TIME_FORMAT(log_time, '%H:%i:%s') AS t,
              DATE_FORMAT(log_time, '%Y-%m-%d %H:%i:%s') AS log_str
       FROM biometric_logs
       WHERE pr_company_id = ? AND employee_id IN (?) AND log_time >= ? AND log_time < DATE_ADD(?, INTERVAL 2 DAY)
       ORDER BY log_time ASC`,
      [companyId, ids, minDay, maxDay],
    );

    const grouped = new Map<string, { employee_id: number; d: string; times: string[]; cnt: number }>();
    const expandedWanted = new Set(wanted);
    for (const row of rawLogs) {
      const empId = Number(row.employee_id);
      const origDay = String(row.d).slice(0, 10);
      const t = String(row.t);
      const logical = resolveBiometricPunchLogicalShift({
        punchDate: origDay,
        punchTime: t,
        getShiftForDate: (dStr) => getEmpShiftForDate(empId, dStr),
      });
      if (logical.isSpilloverFromPrevNight && wanted.has(`${empId}|${origDay}`)) {
        expandedWanted.add(`${empId}|${logical.attendanceDate}`);
      }
      const key = `${empId}|${logical.attendanceDate}`;
      if (!grouped.has(key)) {
        grouped.set(key, { employee_id: empId, d: logical.attendanceDate, times: [], cnt: 0 });
      }
      const bucket = grouped.get(key)!;
      bucket.times.push(String(row.log_str));
      bucket.cnt += 1;
    }

    const [current] = await conn.query<{ pr_employee_id: number; pr_attendance_date: string; pr_status: string | null }[]>(
      'SELECT pr_employee_id, pr_attendance_date, pr_status FROM pr_attendance WHERE pr_company_id = ? AND pr_employee_id IN (?) AND pr_attendance_date BETWEEN ? AND ?',
      [companyId, ids, prevMinDay, maxDay],
    );
    const existingDaySet = new Set(
      current.map((c) => `${c.pr_employee_id}|${String(c.pr_attendance_date).slice(0, 10)}`),
    );
    const protectedDays = new Set(
      current.filter((c) => c.pr_status && !RECALC_STATUSES.has(c.pr_status)).map((c) => `${c.pr_employee_id}|${String(c.pr_attendance_date).slice(0, 10)}`),
    );

    const rows: (string | number | null)[][] = [];
    for (const a of grouped.values()) {
      const day = a.d;
      const key = `${Number(a.employee_id)}|${day}`;
      const emp = ctx.byEmployeeId.get(Number(a.employee_id));
      if (!expandedWanted.has(key) || protectedDays.has(key) || !emp) continue;
      if (emp.pr_date_of_joining && day < String(emp.pr_date_of_joining).slice(0, 10)) continue;

      const sortedTimes = a.times.slice().sort();
      const firstStr = sortedTimes[0];
      const lastStr = sortedTimes[sortedTimes.length - 1];
      const cnt = a.cnt;
      const first = new Date(firstStr.replace(' ', 'T'));
      const last = new Date(lastStr.replace(' ', 'T'));
      const hours = cnt >= 2 ? Math.round(((last.getTime() - first.getTime()) / 3600000) * 100) / 100 : 0;
      const status = cnt < 2 ? (day === today ? 'PRESENT' : 'ABSENT') : hours >= companyHours ? 'PRESENT' : hours >= companyHours / 2 ? 'HALF_DAY' : 'ABSENT';
      const detail = cnt < 2 ? 'Check-in only, no check-out' : `Worked ${Math.floor(hours)}h ${Math.round((hours % 1) * 60)}m`;
      rows.push([
        emp.pr_employee_id, companyId, day, firstStr.slice(11, 19), cnt >= 2 ? lastStr.slice(11, 19) : null,
        hours, Math.max(0, Math.round((hours - companyHours) * 100) / 100), companyHours, status, detail, nowStr, 'FIND_DEVICE_IMPORT',
      ]);
    }

    for (let j = 0; j < rows.length; j += 500) {
      await conn.query(
        `INSERT INTO pr_attendance (
          pr_employee_id, pr_company_id, pr_attendance_date, pr_check_in, pr_check_out, pr_work_hours,
          pr_overtime_hours, pr_full_day_hours, pr_status, pr_attendance_detail, pr_created_at, pr_created_by
        ) VALUES ?
        ON DUPLICATE KEY UPDATE
          pr_check_in = VALUES(pr_check_in), pr_check_out = VALUES(pr_check_out), pr_work_hours = VALUES(pr_work_hours),
          pr_overtime_hours = VALUES(pr_overtime_hours), pr_status = VALUES(pr_status),
          pr_attendance_detail = VALUES(pr_attendance_detail), pr_updated_at = NOW(), pr_updated_by = 'FIND_DEVICE_IMPORT'`,
        [rows.slice(j, j + 500)],
      );
    }
    const newlyInsertedRows = rows.filter((r) => !existingDaySet.has(`${r[0]}|${r[2]}`));
    if (newlyInsertedRows.length > 0) {
      const attLogs: ActivityLogBatchItem[] = newlyInsertedRows.map((r) => ({
        companyId,
        moduleName: 'Biometric Device Log Import',
        tableName: 'pr_attendance',
        recordId: `${r[0]}_${r[2]}`,
        actionType: 'INSERT',
        oldData: null,
        newData: {
          pr_employee_id: r[0],
          pr_company_id: r[1],
          pr_attendance_date: r[2],
          pr_check_in: r[3],
          pr_check_out: r[4],
          pr_work_hours: r[5],
          pr_overtime_hours: r[6],
          pr_full_day_hours: r[7],
          pr_status: r[8],
          pr_attendance_detail: r[9],
        },
        changedBy: 'FIND_DEVICE_IMPORT',
        employeeId: Number(r[0]),
        logTableName: 'pr_attendance_activity_logs',
      }));
      await logActivityBatch(attLogs);
    }
    updated += rows.length;
  }
  return updated;
}

/** Distinct days that have stored punches for a company — drives the batched shift recalculation. */
export async function listPunchDays(companyId: number, fromDate: string, toDate: string): Promise<string[]> {
  return withConnection(async (conn) => {
    const [rows] = await conn.query<{ d: string }[]>(
      `SELECT DISTINCT DATE(log_time) AS d FROM biometric_logs
       WHERE pr_company_id = ? AND log_time >= ? AND log_time < DATE_ADD(?, INTERVAL 1 DAY) ORDER BY d`,
      [companyId, fromDate, toDate],
    );
    return rows.map((r) => String(r.d).slice(0, 10));
  });
}

export async function readDeviceEvents(limit: number, ip: string | null): Promise<DeviceEventLog[]> {
  return withConnection(async (conn) => {
    const [rows] = await conn.query<{
      pr_log_id: number; pr_created_at: string; pr_ip: string | null; pr_port: number | null; pr_serial: string | null;
      pr_event: string; pr_status: DeviceEventLog['status']; pr_message: string; pr_created_by: string | null;
    }[]>(
      `SELECT pr_log_id, pr_created_at, pr_ip, pr_port, pr_serial, pr_event, pr_status, pr_message, pr_created_by
       FROM pr_biometric_device_log ${ip ? 'WHERE pr_ip = ?' : ''} ORDER BY pr_log_id DESC LIMIT ?`,
      ip ? [ip, limit] : [limit],
    );
    return rows.map((r) => ({
      id: r.pr_log_id, createdAt: String(r.pr_created_at), ip: r.pr_ip, port: r.pr_port, serial: r.pr_serial,
      event: r.pr_event, status: r.pr_status, message: r.pr_message, createdBy: r.pr_created_by,
    }));
  });
}
