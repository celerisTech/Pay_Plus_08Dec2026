import 'server-only';
import pool, { DBConnection, RowDataPacket, ensureCompanyAttendanceSettingsCols } from '@/lib/db';
import {
  getEmployeeShiftForDate,
  determineAttendanceStatus,
  calculateWorkHours,
  calculateActualWorkFromDirectionalPunches,
  generateAttendanceDetail,
  getApprovedPermission,
  getApprovedLeave,
  countMonthlyPermissionUsage,
  evaluatePermissionWaiver,
  getPermissionDurationHours,
  getShiftDurationHours,
  timeToMinutes,
  formatHoursToHM,
} from '@/lib/shift-attendance';
import { ensurePenaltySchema, recalculateEmployeesFromEarliestDates } from '@/lib/late-penalty-service';
import { getOvertimeRules } from '@/lib/db-payroll';
import { calculateCentralizedOvertime } from '@/lib/centralized-ot-calculator';
import { isManualAttendanceRow, isCompanyManualAttendanceProtected } from '@/lib/manual-attendance-protection';
import { normalizeHHMMSS, parseTimeToSeconds, RawDirectionalPunch } from '@/lib/punch-normalization';

const BIOMETRIC_ACTORS = new Set([
  'BIOMETRIC_DIRECT_SYNC',
  'BIOMETRIC_SYNC',
  'DAT_UPLOAD',
  'FIND_DEVICE_IMPORT',
  'TIMEWATCH_SYNC',
  'SYSTEM_CSV',
  'VALIDATE_SHIFT',
]);

const PROTECTED_LOCKED_STATUSES = new Set(['LEAVE', 'HOLIDAY', 'WEEK_OFF', 'OD']);

export interface FaceSyncOptions {
  companyId?: number;
  fromDate?: string;
  toDate?: string;
  forceReconcile?: boolean;
  batchLimit?: number;
}

export interface FaceSyncResult {
  success: boolean;
  scanned: number;
  synced: number;
  skippedProtected: number;
  failed: number;
  recalculatedEmployees: number;
  errors: Array<{ faceAttendanceId: number; error: string }>;
}

interface ParsedFacePunch {
  time: string;
  date: string;
  direction: 'I' | 'O';
  source?: 'FACE' | 'BIOMETRIC';
}

interface SchedulerState {
  started: boolean;
  inFlight: Promise<FaceSyncResult> | null;
}

/**
 * Ensures the internal sync tracking table exists without altering `face_attendance`.
 */
export async function ensureFaceAttendanceSyncSchema(conn: Pick<DBConnection, 'query'>): Promise<void> {
  await conn.query(`
    CREATE TABLE IF NOT EXISTS face_attendance_sync_state (
      face_attendance_id BIGINT NOT NULL PRIMARY KEY,
      pr_company_id INT NOT NULL,
      source_updated_at VARCHAR(40) NULL,
      status ENUM('PENDING', 'SYNCED', 'FAILED') NOT NULL DEFAULT 'PENDING',
      retry_count INT NOT NULL DEFAULT 0,
      next_retry_at DATETIME NULL,
      last_error TEXT NULL,
      synced_at DATETIME NULL,
      updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_face_sync_status_retry (status, next_retry_at),
      INDEX idx_face_sync_company (pr_company_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

/**
 * Parses `face_attendance.punch_records` JSON (with fallback to `punch_in` / `punch_out`).
 */
export function parseFaceAttendancePunches(
  punchRecordsRaw: unknown,
  punchDate: string,
  punchInRaw?: string | null,
  punchOutRaw?: string | null
): ParsedFacePunch[] {
  const results: ParsedFacePunch[] = [];
  const inNormFallback = normalizeHHMMSS(punchInRaw);
  const outNormFallback = normalizeHHMMSS(punchOutRaw);

  const parseSourceTag = (src: unknown): 'FACE' | 'BIOMETRIC' | undefined => {
    const s = String(src || '').toUpperCase().trim();
    if (s === 'FACE') return 'FACE';
    if (s === 'BIOMETRIC') return 'BIOMETRIC';
    return undefined;
  };

  if (typeof punchRecordsRaw === 'string' && punchRecordsRaw.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(punchRecordsRaw);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const normTime = normalizeHHMMSS(item?.time || item?.punch_time);
          if (!normTime) continue;
          const dirRaw = String(item?.direction || item?.tag || '').toUpperCase().trim();
          const direction: 'I' | 'O' = dirRaw === 'O' || dirRaw === 'OUT' ? 'O' : 'I';
          const dateVal = item?.date ? String(item.date).split('T')[0].split(' ')[0] : punchDate;
          results.push({ time: normTime, date: dateVal, direction, source: parseSourceTag(item?.source) });
        }
      }
    } catch {
      // Fall back to comma-separated / punch_in / punch_out below
    }
  } else if (Array.isArray(punchRecordsRaw)) {
    for (const item of punchRecordsRaw as any[]) {
      const normTime = normalizeHHMMSS(item?.time || item?.punch_time);
      if (!normTime) continue;
      const dirRaw = String(item?.direction || item?.tag || '').toUpperCase().trim();
      const direction: 'I' | 'O' = dirRaw === 'O' || dirRaw === 'OUT' ? 'O' : 'I';
      const dateVal = item?.date ? String(item.date).split('T')[0].split(' ')[0] : punchDate;
      results.push({ time: normTime, date: dateVal, direction, source: parseSourceTag(item?.source) });
    }
  } else if (typeof punchRecordsRaw === 'string' && punchRecordsRaw.trim() !== '' && punchRecordsRaw.trim() !== '-') {
    // Support comma-separated punch strings written by BIOMETRIC_SYNC / SYSTEM_CSV (e.g. "09:05:00 (IN), 18:10:00 (OUT)")
    const parts = punchRecordsRaw.split(',').map((s) => s.trim()).filter(Boolean);
    for (const part of parts) {
      const normTime = normalizeHHMMSS(part);
      if (!normTime) continue;
      const upper = part.toUpperCase();
      let direction: 'I' | 'O';
      if (upper.includes('(O)') || upper.includes('(OUT)')) {
        direction = 'O';
      } else if (upper.includes('(I)') || upper.includes('(IN)')) {
        direction = 'I';
      } else if (outNormFallback && normTime === outNormFallback && outNormFallback !== inNormFallback) {
        direction = 'O';
      } else {
        direction = 'I';
      }
      results.push({ time: normTime, date: punchDate, direction });
    }
  }

  if (results.length === 0) {
    if (inNormFallback) results.push({ time: inNormFallback, date: punchDate, direction: 'I' });
    if (outNormFallback && outNormFallback !== inNormFallback) results.push({ time: outNormFallback, date: punchDate, direction: 'O' });
  }

  results.sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    return (parseTimeToSeconds(a.time) ?? 0) - (parseTimeToSeconds(b.time) ?? 0);
  });

  return results;
}

function isBiometricProtectedRow(existing: RowDataPacket | null | undefined): boolean {
  if (!existing) return false;
  const createdBy = String(existing.pr_created_by || '').toUpperCase().trim();
  const updatedBy = String(existing.pr_updated_by || '').toUpperCase().trim();
  return BIOMETRIC_ACTORS.has(createdBy) || BIOMETRIC_ACTORS.has(updatedBy);
}

function hasStoredBiometricSourcePunches(existing: RowDataPacket | null | undefined): boolean {
  if (!existing?.pr_punch_records || typeof existing.pr_punch_records !== 'string') return false;
  const trimmed = existing.pr_punch_records.trim();
  if (!trimmed.startsWith('[')) return false;
  try {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) && parsed.some((item: any) => String(item?.source || '').toUpperCase().trim() === 'BIOMETRIC');
  } catch {
    return false;
  }
}

function isFaceAppOrEmptyPlaceholderRow(existing: RowDataPacket | null | undefined): boolean {
  if (!existing) return true;
  const createdBy = String(existing.pr_created_by || '').toUpperCase().trim();
  const updatedBy = String(existing.pr_updated_by || '').toUpperCase().trim();
  if (createdBy === 'MOBILE_FACE' || updatedBy === 'MOBILE_FACE') return true;

  const status = String(existing.pr_status || '').toUpperCase().trim();
  const hasIn = !!existing.pr_check_in && existing.pr_check_in !== '00:00:00';
  const hasOut = !!existing.pr_check_out && existing.pr_check_out !== '00:00:00';
  const hasPunches = !!existing.pr_punch_records && existing.pr_punch_records !== '-';
  return status === 'ABSENT' && !hasIn && !hasOut && !hasPunches && !isBiometricProtectedRow(existing);
}

interface ResolvedCompanyEmployee {
  prEmployeeId: number;
  dbId: number;
  dateOfJoining: string | null;
  customRules: {
    enableCustomHours: boolean;
    moreThanHalfDayHours: number;
    minWorkHours: number;
    intervalMinutes: number;
    autoHalfDay: boolean;
  };
}

async function resolveCompanyEmployee(
  conn: DBConnection,
  companyId: number,
  rawEmployeeId: string
): Promise<ResolvedCompanyEmployee | null> {
  const cleanId = String(rawEmployeeId || '').trim();
  if (!cleanId) return null;

  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT id, pr_employee_id,
            DATE_FORMAT(pr_date_of_joining, '%Y-%m-%d') AS dateOfJoining,
            pr_enable_custom_hours_salary,
            pr_more_than_half_day_hours,
            pr_custom_min_work_hours,
            pr_custom_work_interval_minutes,
            pr_auto_half_day_enabled
     FROM pr_employee_master
     WHERE pr_company_id = ?
       AND (pr_employee_id = ? OR id = ? OR pr_employee_code = ?)
     LIMIT 1`,
    [companyId, cleanId, cleanId, cleanId]
  );

  if (!rows || rows.length === 0) return null;
  const row = rows[0];
  const resolved = Number(row.pr_employee_id || row.id);
  if (!Number.isFinite(resolved) || resolved <= 0) return null;
  return {
    prEmployeeId: resolved,
    dbId: Number(row.id),
    dateOfJoining: row.dateOfJoining ? String(row.dateOfJoining).split('T')[0] : null,
    customRules: {
      enableCustomHours: Number(row.pr_enable_custom_hours_salary) === 1,
      moreThanHalfDayHours: parseFloat(String(row.pr_more_than_half_day_hours || 0)) || 0,
      minWorkHours: parseFloat(String(row.pr_custom_min_work_hours || 0)) || 0,
      intervalMinutes: parseInt(String(row.pr_custom_work_interval_minutes || 0), 10) || 0,
      autoHalfDay: row.pr_auto_half_day_enabled !== 0,
    },
  };
}

async function markSyncResult(
  conn: Pick<DBConnection, 'query'>,
  faceAttendanceId: number,
  companyId: number,
  sourceUpdatedAt: string,
  status: 'SYNCED' | 'FAILED',
  errorMessage?: string
): Promise<void> {
  if (status === 'SYNCED') {
    await conn.query(
      `INSERT INTO face_attendance_sync_state (
        face_attendance_id, pr_company_id, source_updated_at, status, retry_count, next_retry_at, last_error, synced_at
      ) VALUES (?, ?, ?, 'SYNCED', 0, NULL, NULL, NOW())
      ON DUPLICATE KEY UPDATE
        pr_company_id = VALUES(pr_company_id),
        source_updated_at = VALUES(source_updated_at),
        status = 'SYNCED',
        retry_count = 0,
        next_retry_at = NULL,
        last_error = NULL,
        synced_at = NOW()`,
      [faceAttendanceId, companyId, sourceUpdatedAt]
    );
  } else {
    await conn.query(
      `INSERT INTO face_attendance_sync_state (
        face_attendance_id, pr_company_id, source_updated_at, status, retry_count, next_retry_at, last_error, synced_at
      ) VALUES (?, ?, ?, 'FAILED', 1, DATE_ADD(NOW(), INTERVAL 2 MINUTE), ?, NULL)
      ON DUPLICATE KEY UPDATE
        pr_company_id = VALUES(pr_company_id),
        status = 'FAILED',
        retry_count = retry_count + 1,
        next_retry_at = DATE_ADD(NOW(), INTERVAL LEAST(60, POW(2, LEAST(retry_count + 1, 6))) MINUTE),
        last_error = VALUES(last_error)`,
      [faceAttendanceId, companyId, sourceUpdatedAt, String(errorMessage || 'Unknown sync error').slice(0, 1000)]
    );
  }
}

async function runFaceAttendanceSyncInternal(options: FaceSyncOptions = {}): Promise<FaceSyncResult> {
  const conn = await pool.getConnection();
  let lockAcquired = false;

  const result: FaceSyncResult = {
    success: true,
    scanned: 0,
    synced: 0,
    skippedProtected: 0,
    failed: 0,
    recalculatedEmployees: 0,
    errors: [],
  };

  try {
    const lockWaitSec = options.forceReconcile ? 10 : 0;
    const [lockRows] = await conn.query<RowDataPacket[]>(`SELECT GET_LOCK('payplus_face_attendance_sync', ?) AS acquired`, [lockWaitSec]);
    lockAcquired = Number(lockRows?.[0]?.acquired || 0) === 1;
    if (!lockAcquired) {
      return result;
    }

    await ensureFaceAttendanceSyncSchema(conn);
    await ensurePenaltySchema(conn);
    await ensureCompanyAttendanceSettingsCols(conn);

    const conditions: string[] = [];
    const params: any[] = [];

    if (options.companyId) {
      conditions.push('f.pr_company_id = ?');
      params.push(options.companyId);
    }
    if (options.fromDate) {
      conditions.push('f.punch_date >= ?');
      params.push(options.fromDate);
    }
    if (options.toDate) {
      conditions.push('f.punch_date <= ?');
      params.push(options.toDate);
    }

    if (!options.forceReconcile) {
      conditions.push(`(
        s.face_attendance_id IS NULL
        OR COALESCE(DATE_FORMAT(f.updated_at, '%Y-%m-%d %H:%i:%s'), DATE_FORMAT(f.created_at, '%Y-%m-%d %H:%i:%s'), '') != COALESCE(s.source_updated_at, '')
        OR (s.status = 'FAILED' AND (s.next_retry_at IS NULL OR s.next_retry_at <= NOW()))
        OR EXISTS (
          SELECT 1
          FROM pr_attendance p
          INNER JOIN pr_employee_master e
            ON (e.pr_employee_id = p.pr_employee_id OR e.id = p.pr_employee_id)
           AND e.pr_company_id = p.pr_company_id
          WHERE p.pr_company_id = f.pr_company_id
            AND p.pr_attendance_date = f.punch_date
            AND (e.pr_employee_id = f.employee_id OR e.id = f.employee_id OR e.pr_employee_code = f.employee_id)
            AND p.pr_updated_at > s.synced_at
            AND UPPER(COALESCE(p.pr_updated_by, '')) != 'MOBILE_FACE'
        )
      )`);
    }

    const paginateAll = Boolean(options.forceReconcile && !options.batchLimit);
    const limit = paginateAll ? 500 : Math.max(1, Math.min(1000, Number(options.batchLimit || 250)));

    const companyCache = new Map<
      number,
      { fullDayHours: number; protectManual: boolean; hasPenaltyRules: boolean; globalPermissionAction: string; globalPenaltyDays: number }
    >();
    const recalcByCompany = new Map<number, Array<{ employeeId: number; date: string }>>();

    let lastFaceId = 0;
    while (true) {
      const batchConditions = paginateAll ? [...conditions, 'f.face_attendance_id > ?'] : conditions;
      const batchParams = paginateAll ? [...params, lastFaceId, limit] : [...params, limit];
      const batchWhereSql = batchConditions.length > 0 ? `WHERE ${batchConditions.join(' AND ')}` : '';
      const orderBySql = paginateAll
        ? 'ORDER BY f.face_attendance_id ASC'
        : 'ORDER BY f.punch_date ASC, f.face_attendance_id ASC';

      const [faceRows] = await conn.query<RowDataPacket[]>(
        `SELECT
          f.face_attendance_id,
          f.pr_company_id,
          f.employee_id,
          DATE_FORMAT(f.punch_date, '%Y-%m-%d') AS punchDate,
          f.punch_in,
          f.punch_out,
          f.punch_records,
          COALESCE(DATE_FORMAT(f.updated_at, '%Y-%m-%d %H:%i:%s'), DATE_FORMAT(f.created_at, '%Y-%m-%d %H:%i:%s'), '') AS sourceUpdatedAt
        FROM face_attendance f
        LEFT JOIN face_attendance_sync_state s ON s.face_attendance_id = f.face_attendance_id
        ${batchWhereSql}
        ${orderBySql}
        LIMIT ?`,
        batchParams
      );

      result.scanned += faceRows.length;
      if (faceRows.length === 0) {
        break;
      }

      for (const row of faceRows) {
        const faceId = Number(row.face_attendance_id);
        lastFaceId = Math.max(lastFaceId, faceId);
        const companyId = Number(row.pr_company_id);
        const punchDate = String(row.punchDate);
        const sourceUpdatedAt = String(row.sourceUpdatedAt || '');

        try {
          await conn.beginTransaction();

          if (!companyCache.has(companyId)) {
            const [compRows] = await conn.query<RowDataPacket[]>(
              'SELECT pr_full_day_hours FROM pr_company_master WHERE pr_company_id = ? LIMIT 1',
              [companyId]
            );
            const dbFullDay = Number(compRows?.[0]?.pr_full_day_hours || 0);
            const protectManual = await isCompanyManualAttendanceProtected(conn, companyId);
            const [penaltyRules] = await conn.query<RowDataPacket[]>(
              'SELECT pr_permission_exceeded_action, pr_permission_penalty_days FROM pr_late_penalty_rules WHERE pr_company_id = ? AND pr_is_active = 1 LIMIT 1',
              [companyId]
            );
            companyCache.set(companyId, {
              fullDayHours: dbFullDay > 0 ? dbFullDay : 8,
              protectManual,
              hasPenaltyRules: penaltyRules.length > 0,
              globalPermissionAction: String(penaltyRules?.[0]?.pr_permission_exceeded_action ?? 'LATE_ONLY'),
              globalPenaltyDays: Number(penaltyRules?.[0]?.pr_permission_penalty_days ?? 0),
            });
          }

          const compCfg = companyCache.get(companyId)!;
          const empInfo = await resolveCompanyEmployee(conn, companyId, String(row.employee_id));
          if (!empInfo) {
            await conn.rollback();
            await markSyncResult(conn, faceId, companyId, sourceUpdatedAt, 'FAILED', `Employee '${row.employee_id}' not found in pr_employee_master for company ${companyId}`);
            result.failed++;
            result.errors.push({ faceAttendanceId: faceId, error: `Employee '${row.employee_id}' not found` });
            continue;
          }
          const prEmployeeId = empInfo.prEmployeeId;

          if (empInfo.dateOfJoining && punchDate < empInfo.dateOfJoining) {
            await markSyncResult(conn, faceId, companyId, sourceUpdatedAt, 'SYNCED');
            await conn.commit();
            result.skippedProtected++;
            continue;
          }

          const [existingRows] = await conn.query<RowDataPacket[]>(
            `SELECT * FROM pr_attendance WHERE pr_employee_id = ? AND pr_attendance_date = ? FOR UPDATE`,
            [prEmployeeId, punchDate]
          );
          const existing = existingRows?.[0] || null;

          if (existing) {
            const existingStatus = String(existing.pr_status || '').toUpperCase().trim();
            const isManualProtected = compCfg.protectManual && isManualAttendanceRow(existing);
            if (
              isManualProtected ||
              PROTECTED_LOCKED_STATUSES.has(existingStatus) ||
              (!isBiometricProtectedRow(existing) && !isFaceAppOrEmptyPlaceholderRow(existing))
            ) {
              await markSyncResult(conn, faceId, companyId, sourceUpdatedAt, 'SYNCED');
              await conn.commit();
              result.skippedProtected++;
              continue;
            }
          }

          let parsedPunches: ParsedFacePunch[] = parseFaceAttendancePunches(row.punch_records, punchDate, row.punch_in, row.punch_out).map((p) => ({
            ...p,
            source: 'FACE' as const,
          }));
          const isExistingBioActor = Boolean(existing && isBiometricProtectedRow(existing));
          const hasExistingBioItems = Boolean(existing && hasStoredBiometricSourcePunches(existing));
          if (existing && (isExistingBioActor || hasExistingBioItems)) {
            const existingPunchesAll = parseFaceAttendancePunches(
              existing.pr_punch_records,
              punchDate,
              existing.pr_check_in,
              existing.pr_check_out
            );
            const existingBioPunches = (isExistingBioActor
              ? existingPunchesAll.filter((p) => p.source !== 'FACE')
              : existingPunchesAll.filter((p) => p.source === 'BIOMETRIC')
            ).map((p) => ({ ...p, source: 'BIOMETRIC' as const }));

            const mergedMap = new Map<string, ParsedFacePunch>();
            for (const p of [...existingBioPunches, ...parsedPunches]) {
              mergedMap.set(`${p.date}|${p.time}`, p);
            }
            parsedPunches = Array.from(mergedMap.values()).sort((a, b) => {
              if (a.date !== b.date) return a.date.localeCompare(b.date);
              return (parseTimeToSeconds(a.time) ?? 0) - (parseTimeToSeconds(b.time) ?? 0);
            });
          }
          if (parsedPunches.length === 0) {
            await markSyncResult(conn, faceId, companyId, sourceUpdatedAt, 'SYNCED');
            await conn.commit();
            result.skippedProtected++;
            continue;
          }

          const shift = await getEmployeeShiftForDate(prEmployeeId, punchDate);
          const otRules = await getOvertimeRules(companyId, prEmployeeId, punchDate);
          const includePreShiftOt = otRules ? otRules.pr_include_pre_shift_ot === 1 : false;

          const startMins = shift ? timeToMinutes(shift.pr_start_time) : null;
          const endMins = shift ? timeToMinutes(shift.pr_end_time) : null;
          const isNightShift = shift?.pr_is_night_shift === true || (startMins !== null && endMins !== null && endMins < startMins);
          const hasEveningInOnPunchDate = Boolean(
            isNightShift &&
            startMins !== null &&
            parsedPunches.some((p) => p.date === punchDate && p.direction === 'I' && Math.floor((parseTimeToSeconds(p.time) ?? 0) / 60) >= startMins - 120)
          );

          const rawTagged: RawDirectionalPunch[] = parsedPunches.map((p) => {
            const secs = parseTimeToSeconds(p.time) ?? 0;
            const mins = Math.floor(secs / 60);
            const isOvernightSameDateMorning = Boolean(
              hasEveningInOnPunchDate &&
              p.date === punchDate &&
              startMins !== null &&
              endMins !== null &&
              endMins < startMins &&
              mins <= endMins + 240 &&
              mins < startMins - 120
            );
            const dayOffset = isNightShift && (p.date > punchDate || isOvernightSameDateMorning) ? 1 : 0;
            return {
              time: p.time,
              tag: p.direction === 'O' ? 'OUT' : 'IN',
              dayOffset,
              secs,
              mins,
            };
          });

          const actualWorkData = calculateActualWorkFromDirectionalPunches(rawTagged, shift, includePreShiftOt);
          let checkInTime: string | null = actualWorkData.firstIn || normalizeHHMMSS(row.punch_in);
          let checkOutTime: string | null = actualWorkData.lastOut || normalizeHHMMSS(row.punch_out);
          if (checkInTime && checkOutTime && checkInTime === checkOutTime) {
            checkOutTime = null;
          }

          let workHours = actualWorkData.workHours;
          if (actualWorkData.sessionCount === 0 && checkInTime && checkOutTime && !actualWorkData.hadRawLogs) {
            if (shift) {
              workHours = calculateWorkHours(checkInTime, checkOutTime, shift);
            } else {
              const inM = timeToMinutes(checkInTime);
              let outM = timeToMinutes(checkOutTime);
              if (outM < inM) outM += 1440;
              workHours = Math.round((Math.max(0, outM - inM) / 60) * 100) / 100;
            }
          }

          const fullDayHours = Number(
            (shift?.pr_full_day_hours && Number(shift.pr_full_day_hours) > 0 ? shift.pr_full_day_hours : 0) ||
            existing?.pr_full_day_hours ||
            compCfg.fullDayHours ||
            8
          );
          const permission = await getApprovedPermission(prEmployeeId, punchDate);
          const permissionHours = permission
            ? getPermissionDurationHours(permission.pr_from_time, permission.pr_to_time)
            : 0;

          let leave = await getApprovedLeave(prEmployeeId, punchDate);
          if (!leave && empInfo.dbId !== prEmployeeId) {
            leave = await getApprovedLeave(empInfo.dbId, punchDate);
          }
          if (!leave) {
            const [allocRows] = await conn.query<RowDataPacket[]>(
              `SELECT pr_leave_category, pr_is_paid
               FROM pr_leave_allocation
               WHERE (pr_employee_id = ? OR pr_employee_id = ?)
                 AND (pr_company_id = ? OR pr_company_id IS NULL)
                 AND ? BETWEEN pr_from_date AND pr_to_date
                 AND pr_is_active = 1
               LIMIT 1`,
              [prEmployeeId, empInfo.dbId, companyId, punchDate]
            );
            if (allocRows && allocRows.length > 0) {
              leave = {
                pr_leave_request_id: 0,
                pr_leave_duration: 'Full Day',
                pr_leave_name: String(allocRows[0].pr_leave_category || 'Leave'),
                pr_is_paid: Number(allocRows[0].pr_is_paid || 0),
              };
            }
          }

          let holidayName: string | null = null;
          if (!leave) {
            const [holidayRows] = await conn.query<RowDataPacket[]>(
              `SELECT pr_holiday_name, COALESCE(pr_holiday_session, 'FULL_DAY') AS pr_holiday_session
               FROM pr_holiday_master
               WHERE pr_company_id = ?
                 AND DATE_FORMAT(pr_holiday_date, '%Y-%m-%d') = ?
                 AND pr_is_active = 1
               LIMIT 1`,
              [companyId, punchDate]
            );
            if (holidayRows && holidayRows.length > 0 && String(holidayRows[0].pr_holiday_session || 'FULL_DAY').toUpperCase() === 'FULL_DAY') {
              holidayName = String(holidayRows[0].pr_holiday_name || 'Holiday');
            }
          }

          let leaveHours = 0;
          const isHalfDayLeave = Boolean(leave && (leave.pr_leave_duration === 'Morning Half' || leave.pr_leave_duration === 'Evening Half'));
          const isFullDayLeave = Boolean(leave && !isHalfDayLeave);
          if (isHalfDayLeave) {
            leaveHours = fullDayHours / 2;
          }

          const effectiveWorkHours = workHours + permissionHours + leaveHours;

          let finalStatus = 'ABSENT';
          let isLate = false;
          let isEarlyExit = false;
          let overtimeHours = 0;
          let notes = '';
          let permissionUsageCount: string | null = null;
          let otMessage = '';

          if (holidayName) {
            finalStatus = 'HOLIDAY';
            isLate = false;
            isEarlyExit = false;
            overtimeHours = 0;
          } else if (isFullDayLeave && leave) {
            finalStatus = leave.pr_leave_name || 'LEAVE';
            isLate = false;
            isEarlyExit = false;
            overtimeHours = 0;
          } else if (shift) {
            const statusResult = determineAttendanceStatus(
              checkInTime,
              checkOutTime,
              shift,
              fullDayHours,
              effectiveWorkHours,
              compCfg.globalPenaltyDays,
              punchDate,
              leave?.pr_leave_duration,
              leave?.pr_is_paid === 1,
              empInfo.customRules
            );

          finalStatus = statusResult.status;
          isLate = statusResult.isLate;
          isEarlyExit = statusResult.isEarlyExit;

          let permissionLimitExceeded = false;
          if ((isLate || statusResult.isPenaltyLate) && checkInTime && permission) {
            const [permMaster] = await conn.query<RowDataPacket[]>(
              'SELECT pr_max_count_per_month FROM pr_permission_master WHERE pr_permission_id = ? AND pr_is_active = 1',
              [permission.pr_permission_category_id]
            );
            if (permMaster.length > 0 && permMaster[0].pr_max_count_per_month) {
              const maxCount = permMaster[0].pr_max_count_per_month;
              const currentUsageCount = await countMonthlyPermissionUsage(prEmployeeId, permission.pr_permission_category_id, punchDate);
              const totalUsage = currentUsageCount + 1;
              permissionUsageCount = `${totalUsage}/${maxCount}`;
              if (totalUsage > maxCount) {
                permissionLimitExceeded = true;
                if (finalStatus === 'PRESENT') {
                  finalStatus = compCfg.globalPenaltyDays >= 1.0 ? 'ABSENT' : (compCfg.globalPenaltyDays > 0 ? 'HALF_DAY' : finalStatus);
                } else if (finalStatus === 'HALF_DAY') {
                  finalStatus = 'ABSENT';
                }
                isLate = false;
                notes += ` [${finalStatus} - Permission Limit Exceeded ${totalUsage}/${maxCount}]`;
              }
            }
          }

          if (permission) {
            const waiver = evaluatePermissionWaiver({
              checkInTime,
              checkOutTime,
              permFromTime: permission.pr_from_time,
              permToTime: permission.pr_to_time,
              shift,
              isLateOrPenalty: !permissionLimitExceeded && (isLate || statusResult.isPenaltyLate),
              isEarlyOrPenalty: isEarlyExit || statusResult.isPenaltyEarly,
              strictBoundary: false,
            });
            if (!permissionLimitExceeded && (isLate || statusResult.isPenaltyLate)) {
              if (waiver.lateWaived) {
                isLate = false;
                notes += ' [Late Waived]';
              } else {
                notes += ' [LATE (Exceeded Permission)]';
              }
            }
            if (isEarlyExit || statusResult.isPenaltyEarly) {
              if (waiver.earlyWaived) {
                isEarlyExit = false;
                notes += ' [Early Exit Waived]';
              } else {
                notes += ' [EARLY EXIT]';
              }
            }
          } else {
            if (isLate || statusResult.isPenaltyLate) notes += ' [LATE]';
            if (isEarlyExit || statusResult.isPenaltyEarly) notes += ' [EARLY EXIT]';
          }

          if (!notes.includes('Waived') && !notes.includes('LATE') && !notes.includes('EARLY') && permission) {
            notes += ' [Permission Approved]';
          }

          if (notes.includes('[Late Waived]') || notes.includes('[Early Exit Waived]')) {
            const shiftDuration = getShiftDurationHours(shift, { subtractBreak: true });
            const target = fullDayHours > 0 ? fullDayHours : (shiftDuration > 0 ? shiftDuration : 8);
            if (effectiveWorkHours >= target) finalStatus = 'PRESENT';
            else if (effectiveWorkHours >= target * 0.5) finalStatus = 'HALF_DAY';
            else finalStatus = 'ABSENT';
          }

          if (compCfg.hasPenaltyRules && notes.includes('LATE (Exceeded Permission)')) {
            if (compCfg.globalPermissionAction === 'HALF_DAY_PENALTY') {
              if (finalStatus === 'PRESENT') {
                if (compCfg.globalPenaltyDays >= 1.0) finalStatus = 'ABSENT';
                else if (compCfg.globalPenaltyDays > 0) finalStatus = 'HALF_DAY';
              } else if (finalStatus === 'HALF_DAY') {
                finalStatus = 'ABSENT';
              }
              isLate = false;
              notes += ` [${finalStatus} - Count Skipped]`;
            } else if (compCfg.globalPermissionAction === 'NO_ACTION') {
              isLate = false;
              notes = notes.replace('[LATE (Exceeded Permission)]', '[Late Ignored by Rule]');
            }
          }

          if (finalStatus === 'ABSENT' && !checkInTime) {
            isLate = false;
            isEarlyExit = false;
          }

          if (finalStatus === 'PRESENT') {
            if (!otRules || String(otRules.pr_ot_applicable || 'YES').toUpperCase() === 'NO') {
              overtimeHours = 0;
            } else if (actualWorkData.otHours > 0) {
              overtimeHours = actualWorkData.otHours;
            } else if (checkOutTime) {
              const otRes = calculateCentralizedOvertime({
                checkIn: checkInTime,
                checkOut: checkOutTime,
                workHours,
                otEligible: true,
                attendanceDate: punchDate,
                preShiftOtAllowed: includePreShiftOt,
                fullDayHours,
                shift: {
                  pr_start_time: shift.pr_start_time,
                  pr_end_time: shift.pr_end_time,
                  pr_grace_out_minutes: shift.pr_grace_out_minutes || 0,
                  pr_is_saturday_short_day: shift.pr_is_saturday_short_day,
                  pr_saturday_start_time: shift.pr_saturday_start_time,
                  pr_saturday_end_time: shift.pr_saturday_end_time,
                  pr_is_night_shift: shift.pr_is_night_shift,
                },
                rules: otRules,
              });
              overtimeHours = otRes.roundedOtHours;
              if (otRes.otMessage && otRes.otMessage.includes('capped')) {
                otMessage = ` | ${otRes.otMessage}`;
              }
            }
          }
        } else {
          // No shift assigned — mirror biometric-sync Step 14 no-shift logic
          const hasCheckIn = !!checkInTime && checkInTime !== '00:00:00';
          const hasCheckOut = !!checkOutTime && checkOutTime !== '00:00:00' && checkOutTime !== checkInTime;
          if (permission) notes += ` [Permission: -${formatHoursToHM(permissionHours)}]`;

          if (hasCheckIn && hasCheckOut) {
            if (effectiveWorkHours >= fullDayHours) {
              finalStatus = 'PRESENT';
              overtimeHours = Math.max(0, workHours - fullDayHours);
            } else if (effectiveWorkHours >= fullDayHours / 2) {
              finalStatus = 'HALF_DAY';
              notes += ' [HALF_DAY - Insufficient hours]';
            } else {
              finalStatus = 'ABSENT';
              notes += ' [ABSENT - Less than Half Day hours]';
            }
          } else if (hasCheckIn && !hasCheckOut) {
            const checkInDateTime = new Date(`${punchDate}T${checkInTime || '00:00:00'}`);
            const diffHours = (Date.now() - checkInDateTime.getTime()) / (1000 * 60 * 60);
            finalStatus = diffHours >= 24 ? 'ABSENT' : 'PRESENT';
            notes += ' [Missing Check-out]';
          } else {
            finalStatus = 'ABSENT';
            notes += ' [Missing Check-in]';
          }

          if (compCfg.hasPenaltyRules && (finalStatus === 'PRESENT' || finalStatus === 'HALF_DAY') && hasCheckOut && workHours < fullDayHours - permissionHours) {
            isLate = true;
            notes += ' [LATE (Duration)]';
          }
          if (finalStatus === 'ABSENT') isLate = false;

          if (finalStatus === 'PRESENT' && otRules && String(otRules.pr_ot_applicable || 'YES').toUpperCase() !== 'NO') {
            const otRes = calculateCentralizedOvertime({
              checkIn: checkInTime,
              checkOut: checkOutTime,
              workHours,
              otEligible: true,
              attendanceDate: punchDate,
              preShiftOtAllowed: includePreShiftOt,
              fullDayHours,
              rules: otRules,
            });
            overtimeHours = otRes.roundedOtHours;
            if (otRes.otMessage && otRes.otMessage.includes('capped')) {
              otMessage = ` | ${otRes.otMessage}`;
            }
          } else {
            overtimeHours = 0;
          }
        }

        const baseDetail = holidayName
          ? `Holiday: ${holidayName}`
          : isFullDayLeave && leave
          ? `On Leave: ${leave.pr_leave_name || 'Leave'}`
          : generateAttendanceDetail(
              checkInTime,
              checkOutTime,
              shift,
              workHours,
              fullDayHours,
              finalStatus as 'PRESENT' | 'ABSENT' | 'HALF_DAY' | 'LEAVE',
              isLate,
              isEarlyExit,
              leave?.pr_leave_duration,
              leave?.pr_leave_name
            );
        const attendanceDetail = (holidayName || isFullDayLeave) ? baseDetail : `${baseDetail}${notes}${otMessage}`;
        const punchRecordsJson = JSON.stringify(parsedPunches);

        if (existing) {
          await conn.query(
            `UPDATE pr_attendance SET
              pr_check_in = ?, pr_check_out = ?, pr_status = ?,
              pr_work_hours = ?, pr_full_day_hours = ?, pr_overtime_hours = ?,
              pr_attendance_detail = ?, pr_punch_records = ?,
              pr_is_late = ?, pr_is_early_exit = ?,
              pr_permission_usage_count = ?,
              pr_penalty_days = 0, pr_penalty_reason = NULL, pr_pre_penalty_status = NULL, pr_pre_penalty_ot_hours = NULL,
              pr_updated_at = NOW(), pr_updated_by = 'MOBILE_FACE'
            WHERE pr_attendance_id = ?`,
            [
              checkInTime,
              checkOutTime,
              finalStatus,
              workHours,
              fullDayHours,
              overtimeHours,
              attendanceDetail,
              punchRecordsJson,
              isLate ? 1 : 0,
              isEarlyExit ? 1 : 0,
              permissionUsageCount,
              existing.pr_attendance_id,
            ]
          );
        } else {
          await conn.query(
            `INSERT INTO pr_attendance (
              pr_employee_id, pr_company_id, pr_attendance_date,
              pr_check_in, pr_check_out, pr_work_hours, pr_full_day_hours, pr_overtime_hours,
              pr_status, pr_is_late, pr_is_early_exit,
              pr_attendance_detail, pr_permission_usage_count, pr_punch_records,
              pr_created_by, pr_updated_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'MOBILE_FACE', 'MOBILE_FACE')`,
            [
              prEmployeeId,
              companyId,
              punchDate,
              checkInTime,
              checkOutTime,
              workHours,
              fullDayHours,
              overtimeHours,
              finalStatus,
              isLate ? 1 : 0,
              isEarlyExit ? 1 : 0,
              attendanceDetail,
              permissionUsageCount,
              punchRecordsJson,
            ]
          );
        }

        await markSyncResult(conn, faceId, companyId, sourceUpdatedAt, 'SYNCED');
        await conn.commit();

        const list = recalcByCompany.get(companyId) || [];
        list.push({ employeeId: prEmployeeId, date: punchDate });
        recalcByCompany.set(companyId, list);
        result.synced++;
      } catch (rowError: any) {
        try {
          await conn.rollback();
        } catch {
          // ignore rollback error
        }
        await markSyncResult(conn, faceId, companyId, sourceUpdatedAt, 'FAILED', rowError?.message || 'Sync error');
        result.failed++;
        result.errors.push({ faceAttendanceId: faceId, error: rowError?.message || 'Sync error' });
      }
      }

      if (!paginateAll || faceRows.length < limit) {
        break;
      }
    }

    for (const [companyId, entries] of recalcByCompany.entries()) {
      if (entries.length === 0) continue;
      await conn.beginTransaction();
      try {
        await recalculateEmployeesFromEarliestDates({ companyId, entries, conn });
        await conn.commit();
        result.recalculatedEmployees += new Set(entries.map((e) => e.employeeId)).size;
      } catch (recalcErr: any) {
        try {
          await conn.rollback();
        } catch {
          // ignore
        }
        console.error(`[FaceAttendanceSync] Penalty timeline recalc error for company ${companyId}:`, recalcErr?.message);
      }
    }

    return result;
  } finally {
    if (lockAcquired) {
      try {
        await conn.query(`SELECT RELEASE_LOCK('payplus_face_attendance_sync')`);
      } catch {
        // ignore
      }
    }
    conn.release();
  }
}

/**
 * Concurrency-safe entry point for both background scheduler and POST /api/face-attendance/sync.
 */
export async function syncFaceAttendance(options: FaceSyncOptions = {}): Promise<FaceSyncResult> {
  const g = globalThis as unknown as { __faceAttendanceSync?: SchedulerState };
  if (!g.__faceAttendanceSync) {
    g.__faceAttendanceSync = { started: false, inFlight: null };
  }
  const state = g.__faceAttendanceSync;

  if (state.inFlight) {
    if (!options.forceReconcile) {
      return state.inFlight;
    }
    try {
      await state.inFlight;
    } catch {
      // ignore prior in-flight failure and run forced reconciliation
    }
  }

  const runPromise = runFaceAttendanceSyncInternal(options).finally(() => {
    if (state.inFlight === runPromise) {
      state.inFlight = null;
    }
  });
  state.inFlight = runPromise;
  return runPromise;
}

/**
 * Starts the singleton background scheduler for Face App attendance synchronization & reconciliation.
 */
export function startFaceAttendanceAutoScheduler(intervalMs: number = 5_000): void {
  const g = globalThis as unknown as { __faceAttendanceSync?: SchedulerState };
  if (!g.__faceAttendanceSync) {
    g.__faceAttendanceSync = { started: false, inFlight: null };
  }
  const state = g.__faceAttendanceSync;
  if (state.started) return;
  state.started = true;

  const timer = setInterval(async () => {
    if (state.inFlight) return;
    try {
      const res = await syncFaceAttendance();
      if (res.synced > 0 || res.failed > 0) {
        console.log('[FaceAttendance Auto-Sync]', JSON.stringify(res));
      }
    } catch (err) {
      console.error('[FaceAttendance Auto-Sync] Unexpected error:', err);
    }
  }, intervalMs);

  if (typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
    (timer as unknown as { unref: () => void }).unref();
  }
}

