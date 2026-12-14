import 'server-only';
import pool, { type DBConnection } from '@/lib/db';
import { runMethodCandidate, ZkemkeeperLog, ZkemkeeperResult } from '@/lib/zkemkeeper-bridge';
import { isZKAbortError } from '@/lib/zk-comm-auth';
import { withDeviceLock } from '@/lib/biometric-device/device-lock';
import { logActivity, logActivityBatch, ActivityLogBatchItem } from '@/lib/activity-logger';
import {
  getDeviceMethodOrder,
  recordDeviceMethodFailure,
  recordDeviceMethodSuccess,
  type BiometricMethod,
} from '@/lib/biometric-device/method-cache';
import { raceWithSyncAbort, SyncCancelledError, throwIfSyncAborted } from '@/lib/biometric-device/sync-lock';
import { stageTemporaryAttendance } from '@/lib/biometric-device/staging-sync';
import { normalizeDirectionalPunches, RawDirectionalPunch } from '@/lib/punch-normalization';
import {
  createBiometricEmployeeMatcher,
  summarizeUnmappedPunches,
  type UnmappedPunchRecord,
  type UnmappedUserSummary,
} from '@/lib/biometric-device/employee-matcher';
import { formatEmployeeName } from '@/lib/utils/employeeFilter';
import {
  getShiftNightCutoffMinutes,
  isWithinShiftGraceWindow,
  resolveBiometricPunchLogicalShift,
  shiftYMD,
  timeToMinutes,
} from '@/lib/shift-attendance';
import { ensurePenaltySchema, recalculateEmployeesFromEarliestDates } from '@/lib/late-penalty-service';
import { isDateMatchingShortDay } from '@/lib/shift-days';
export interface BiometricDeviceConfig {
  ip: string;
  port: number;
  commKey?: number;
  name?: string;
}

export interface SyncBiometricOptions {
  companyId: number;
  devices: BiometricDeviceConfig[];
  fromDate?: string;
  toDate?: string;
  fullDayHours?: number;
  clearDeviceLogs?: boolean;
  username?: string;
  signal?: AbortSignal;
  syncTimingId?: number | null;
  syncDate?: string;
  syncTime?: string;
}

export interface DeviceSyncStatus {
  ip: string;
  port: number;
  connected: boolean;
  userCount?: number;
  logCount?: number;
  error?: string;
}

export interface BiometricSyncStats {
  totalFetched: number;
  newInserted: number;
  duplicatesSkipped: number;
  attendanceUpdated: number;
  totalEmployees: number;
  presentEmployees: number;
  absentEmployees: number;
  unmatchedEmployees: number;
  unmatchedIds: string[];
  unmappedUsers?: UnmappedUserSummary[];
  invalidTimestampCount?: number;
  duplicatePunchesDeduplicated?: number;
  dateRange: { from: string; to: string };
  lastSync: string;
  deviceUsers: { uid: string; userId: string; name: string }[];
  syncDetails: { id: string; name: string; status: string; inTime?: string; outTime?: string; punches?: string }[];
  deviceStatuses?: DeviceSyncStatus[];
}

// Ensure the raw punches table exists (cached in-memory to prevent repeated DDL round trips)
let _rawBiometricTableReady = false;
export async function ensureRawBiometricTable(conn: DBConnection): Promise<void> {
  if (_rawBiometricTableReady) return;
  await conn.query(`
    CREATE TABLE IF NOT EXISTS pr_biometric_raw_punches (
      pr_punch_id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      pr_company_id INT NOT NULL,
      pr_employee_id INT DEFAULT NULL,
      pr_device_user_id VARCHAR(50) NOT NULL,
      pr_punch_time DATETIME NOT NULL,
      pr_punch_state INT DEFAULT NULL,
      pr_punch_direction VARCHAR(20) NOT NULL DEFAULT 'IN',
      pr_verify_method VARCHAR(50) DEFAULT NULL,
      pr_device_id VARCHAR(100) DEFAULT NULL,
      pr_device_ip VARCHAR(50) DEFAULT NULL,
      pr_raw_data TEXT DEFAULT NULL,
      pr_sync_status VARCHAR(20) DEFAULT 'SYNCED',
      pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_device_punch (pr_company_id, pr_device_user_id, pr_punch_time),
      KEY idx_punch_emp_time (pr_company_id, pr_employee_id, pr_punch_time),
      KEY idx_punch_date (pr_company_id, pr_punch_time)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  _rawBiometricTableReady = true;
}

/**
 * Maps raw biometric punch state to standardized direction.
 * State 0 = Check-In (IN)
 * State 1 = Check-Out (OUT)
 * State 2 = Break-Out (BREAK_OUT)
 * State 3 = Break-In (BREAK_IN)
 * State 4 = OT-In (OT_IN)
 * State 5 = OT-Out (OT_OUT)
 */
export function mapPunchDirection(
  mode: number | string | null | undefined
): 'IN' | 'OUT' | 'BREAK_OUT' | 'BREAK_IN' | 'OT_IN' | 'OT_OUT' | 'UNKNOWN' {
  if (mode === null || mode === undefined || mode === '' || mode === 255 || mode === '255') {
    return 'IN';
  }
  const num = Number(mode);
  if (!isNaN(num)) {
    switch (num) {
      case 0: return 'IN';
      case 1: return 'OUT';
      case 2: return 'BREAK_OUT';
      case 3: return 'BREAK_IN';
      case 4: return 'OT_IN';
      case 5: return 'OT_OUT';
      default: break;
    }
  }
  const s = String(mode).toUpperCase().trim();
  if (s === 'I' || s === 'IN' || s.includes('CHECK-IN')) return 'IN';
  if (s === 'O' || s === 'OUT' || s.includes('CHECK-OUT')) return 'OUT';
  if (s.includes('BREAK-OUT') || s === 'BO') return 'BREAK_OUT';
  if (s.includes('BREAK-IN') || s === 'BI') return 'BREAK_IN';
  if (s.includes('OT-IN')) return 'OT_IN';
  if (s.includes('OT-OUT')) return 'OT_OUT';
  return 'IN';
}

export function mapVerifyMethod(v: number | string | null | undefined): string {
  if (v === null || v === undefined) return 'Fingerprint';
  const num = Number(v);
  if (!isNaN(num)) {
    switch (num) {
      case 0: return 'Password';
      case 1: return 'Fingerprint';
      case 2: return 'Card';
      case 15: return 'Face';
      case 25: return 'Palm';
      default: return `Method ${num}`;
    }
  }
  return String(v);
}

// Helper to format Date to YYYY-MM-DD
function toYMD(d: Date | string | number): string {
  const date = new Date(d);
  if (isNaN(date.getTime())) return '';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function normalizeDateParam(val?: string | null): string | undefined {
  if (!val || typeof val !== 'string') return undefined;
  const s = val.trim();
  if (!s) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const parts = s.split(/[./-]/);
  if (parts.length === 3) {
    if (parts[0].length === 4) {
      return `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
    }
    if (parts[2].length === 4) {
      return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
    }
  }
  return s;
}

interface ExecuteDeviceOptions {
  companyId: number;
  ip: string;
  port: number;
  commKey: number;
  timeoutMs: number;
  clearDeviceLogs: boolean;
  probeOnly: boolean;
  signal?: AbortSignal;
  fromDate?: string;
  toDate?: string;
}

/**
 * Serializes device access via withDeviceLock, runs connection methods in cached
 * preferred order with full non-throwing fallback, and persists cache updates only
 * on full attendance retrieval (never on probeOnly Test Link).
 */
async function executeDeviceWithCache(opts: ExecuteDeviceOptions): Promise<{
  result: ZkemkeeperResult;
  methodUsed?: BiometricMethod;
}> {
  const { companyId, ip, port, commKey, timeoutMs, clearDeviceLogs, probeOnly, signal } = opts;
  const deviceKey = `${ip}:${port}`;

  return withDeviceLock(deviceKey, async () => {
    throwIfSyncAborted(signal);
    const { order } = await getDeviceMethodOrder(companyId, ip, port, commKey);
    const startedAt = Date.now();
    const errors: string[] = [];

    for (const method of order) {
      throwIfSyncAborted(signal);
      let candidateRes;
      try {
        candidateRes = await runMethodCandidate(method, {
          ip,
          port,
          commKey,
          timeoutMs: Math.min(timeoutMs, 45000),
          clearDeviceLogs,
          probeOnly,
          signal,
          fromDate: opts.fromDate,
          toDate: opts.toDate,
          connectTimeoutMs: 3500,
        });
      } catch (err: unknown) {
        if (
          signal?.aborted ||
          err instanceof SyncCancelledError ||
          (err instanceof Error && err.name === 'SyncCancelledError') ||
          isZKAbortError(err)
        ) {
          throw new SyncCancelledError();
        }
        errors.push(`${method}: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }

      if (candidateRes.success) {
        if (!probeOnly) {
          await recordDeviceMethodSuccess(
            companyId,
            ip,
            port,
            commKey,
            method,
            candidateRes.resolvedTransport,
            Date.now() - startedAt
          );
        }
        return { result: candidateRes, methodUsed: method };
      }

      if (candidateRes.message) {
        errors.push(`${method}: ${candidateRes.message}`);
      }
    }

    const combinedError = errors.join(' | ') || 'Unable to connect to biometric device';
    if (!probeOnly) {
      await recordDeviceMethodFailure(
        companyId,
        ip,
        port,
        commKey,
        combinedError,
        Date.now() - startedAt
      );
    }

    return {
      result: {
        success: false,
        message: combinedError,
        users: [],
        logs: [],
      },
    };
  }, signal);
}

export function formatFriendlyDeviceError(rawMessage?: string): string {
  if (!rawMessage) {
    return 'Your computer cannot reach the biometric attendance device over the network.';
  }

  const isNetworkOrTimeout =
    rawMessage.includes('timed out') ||
    rawMessage.includes('TCP connection') ||
    rawMessage.includes('ETIMEDOUT') ||
    rawMessage.includes('EHOSTUNREACH') ||
    rawMessage.includes('ECONNREFUSED') ||
    rawMessage.includes('node_zklib') ||
    rawMessage.includes('direct_socket') ||
    rawMessage.includes('zkemkeeper') ||
    rawMessage.includes('Cannot reach device') ||
    rawMessage.includes('Failed to connect to device');

  if (isNetworkOrTimeout) {
    return 'Your computer cannot reach the biometric attendance device over the network.';
  }

  return rawMessage;
}

/**
 * Tests connection to a biometric device at IP and Port.
 */
export async function testBiometricDevice(
  ip: string,
  port: number = 4370,
  commKey: number = 0,
  signal?: AbortSignal
): Promise<{ success: boolean; message: string; device: any }> {
  try {
    const { result, methodUsed } = await raceWithSyncAbort(
      executeDeviceWithCache({
        companyId: 0,
        ip,
        port,
        commKey,
        timeoutMs: 45000,
        clearDeviceLogs: false,
        probeOnly: true,
        signal,
      }),
      signal
    );

    if (result.success) {
      return {
        success: true,
        message: methodUsed === 'direct_socket'
          ? `Device at ${ip}:${port} connected via direct socket`
          : `Device at ${ip}:${port} connected successfully (Platform: ZLM60_TFT)`,
        device: {
          ip,
          port,
          commKey,
          platform: 'ZLM60_TFT',
          model: 'X2008',
          userCount: result.userCount ?? result.users?.length ?? 0,
          logCount: result.logCount ?? result.logs?.length ?? 0,
          status: 'ONLINE',
        },
      };
    }

    return {
      success: false,
      message: formatFriendlyDeviceError(result.message),
      device: { ip, port, userCount: 0, logCount: 0, status: 'OFFLINE' },
    };
  } catch (err: any) {
    return {
      success: false,
      message: formatFriendlyDeviceError(err?.message),
      device: { ip, port, userCount: 0, logCount: 0, status: 'OFFLINE' },
    };
  }
}

/**
 * Direct Biometric Synchronization Service.
 * Fetches attendance logs from the machine, preserves exact original IN/OUT directions,
 * prevents duplicates, and updates pr_attendance and pr_biometric_raw_punches.
 */
export async function syncDirectBiometric(
  options: SyncBiometricOptions
): Promise<{ success: boolean; message: string; warning?: string | null; stats: BiometricSyncStats }> {
  const {
    companyId,
    devices,
    fromDate,
    toDate,
    fullDayHours,
    clearDeviceLogs = false,
    username = 'SYSTEM',
    signal,
    syncTimingId = null,
    syncDate = '',
    syncTime = '',
  } = options;

  let conn: DBConnection | null = null;

  try {
    throwIfSyncAborted(signal);
    conn = await pool.getConnection();
    await ensureRawBiometricTable(conn);

    const deviceList = devices.length > 0 ? devices : [{ ip: '192.168.1.201', port: 4370, commKey: 0 }];

    let allFetchedLogs: Array<ZkemkeeperLog & { sourceDeviceIp?: string }> = [];
    let deviceUsers: { uid: string; userId: string; name: string }[] = [];
    const connectedDevices: string[] = [];
    const deviceStatuses: DeviceSyncStatus[] = [];

    const normFrom = normalizeDateParam(fromDate);
    const normTo = normalizeDateParam(toDate);
    const todayYmdForFetch = toYMD(new Date());
    const fetchTo = normTo
      ? (shiftYMD(normTo, 1) <= todayYmdForFetch ? shiftYMD(normTo, 1) : normTo)
      : undefined;

    for (const dev of deviceList) {
      throwIfSyncAborted(signal);
      const portNum = Number(dev.port) || 4370;
      const commKey = Number(dev.commKey) || 0;
      const { result } = await raceWithSyncAbort(
        executeDeviceWithCache({
          companyId,
          ip: dev.ip,
          port: portNum,
          commKey,
          timeoutMs: 120000,
          clearDeviceLogs,
          probeOnly: false,
          signal,
          fromDate: normFrom,
          toDate: fetchTo,
        }),
        signal
      );

      if (result.success) {
        connectedDevices.push(`${dev.ip}:${portNum}`);
        deviceStatuses.push({
          ip: dev.ip,
          port: portNum,
          connected: true,
          userCount: result.users?.length || 0,
          logCount: result.logs?.length || 0,
        });
        if (result.users && result.users.length > 0) {
          deviceUsers = deviceUsers.concat(
            result.users.map((u) => ({ uid: u.enrollNumber, userId: u.enrollNumber, name: u.name }))
          );
        }
        if (result.logs && result.logs.length > 0) {
          allFetchedLogs = allFetchedLogs.concat(
            result.logs.map((l) => ({ ...l, sourceDeviceIp: dev.ip }))
          );
        }
      } else {
        const rawErrMessage = result.message || 'Unable to connect to biometric device';
        const errMessage = formatFriendlyDeviceError(rawErrMessage);
        deviceStatuses.push({
          ip: dev.ip,
          port: portNum,
          connected: false,
          error: errMessage,
        });
        console.warn(`[Direct Biometric] Could not fetch from ${dev.ip}:${portNum}:`, rawErrMessage);
      }
    }


    if (!allFetchedLogs.length) {
      return {
        success: connectedDevices.length > 0,
        message: connectedDevices.length > 0
          ? 'Connected to device(s) successfully, but no attendance logs were found.'
          : 'Your computer cannot reach the biometric attendance device over the network. Please verify network and IP settings.',
        stats: {
          totalFetched: 0,
          newInserted: 0,
          duplicatesSkipped: 0,
          attendanceUpdated: 0,
          totalEmployees: 0,
          presentEmployees: 0,
          absentEmployees: 0,
          unmatchedEmployees: 0,
          unmatchedIds: [],
          dateRange: { from: normFrom || fromDate || '', to: normTo || toDate || '' },
          lastSync: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
          deviceUsers,
          syncDetails: [],
          deviceStatuses,
        },
      };
    }

    // Filter by date range if provided (including +1 day morning window for cross-midnight night shifts)
    const normToSpillover = normTo ? shiftYMD(normTo, 1) : undefined;
    let filteredLogs = allFetchedLogs;
    if (normFrom || normTo) {
      filteredLogs = allFetchedLogs.filter((log) => {
        const d = toYMD(log.recordTime);
        if (!d) return false;
        if (normFrom && d < normFrom) return false;
        if (normToSpillover && d > normToSpillover) return false;
        return true;
      });
    }

    // Load active employees and explicit biometric user mappings for company in parallel
    throwIfSyncAborted(signal);
    const activeConn = conn;
    const [[employees], [userMappings], shiftAssignments, companyFullDayHours] = await Promise.all([
      activeConn.query<any[]>(
        `SELECT id, pr_company_id, pr_employee_id, pr_employee_code, pr_first_name, pr_middle_name, pr_last_name, pr_date_of_joining, pr_enable_custom_hours_salary, COALESCE(pr_ot_applicable, 'NO') as pr_ot_applicable
         FROM pr_employee_master
         WHERE pr_company_id = ? AND pr_is_active = 1`,
        [companyId]
      ),
      activeConn.query<any[]>(
        `SELECT pr_company_id, pr_device_user_id, pr_employee_id, pr_device_serial
         FROM pr_biometric_user_mapping
         WHERE pr_company_id = ?`,
        [companyId]
      ),
      activeConn.query<any[]>(
        `SELECT sa.pr_employee_id,
                DATE_FORMAT(sa.pr_from_date, '%Y-%m-%d') AS pr_from_date,
                DATE_FORMAT(sa.pr_to_date, '%Y-%m-%d') AS pr_to_date,
                s.pr_start_time, s.pr_end_time,
                s.pr_grace_in_minutes, s.pr_grace_out_minutes,
                s.pr_is_night_shift,
                s.pr_is_saturday_short_day, s.pr_short_days,
                s.pr_saturday_start_time, s.pr_saturday_end_time,
                s.pr_saturday_grace_in_minutes, s.pr_saturday_grace_out_minutes,
                s.pr_saturday_full_day_hours
         FROM pr_shift_assignment sa
         INNER JOIN pr_shift_master s ON sa.pr_shift_id = s.pr_shift_id
         INNER JOIN pr_employee_master e ON (sa.pr_employee_id = e.id OR sa.pr_employee_id = e.pr_employee_id)
         WHERE e.pr_company_id = ? AND sa.pr_is_active = 1 AND s.pr_is_active = 1
         ORDER BY sa.pr_from_date DESC`,
        [companyId]
      ).then(([rows]) => rows).catch(async () => {
        try {
          const [rows] = await activeConn.query<any[]>(
            `SELECT sa.pr_employee_id,
                    DATE_FORMAT(sa.pr_from_date, '%Y-%m-%d') AS pr_from_date,
                    DATE_FORMAT(sa.pr_to_date, '%Y-%m-%d') AS pr_to_date,
                    s.pr_start_time, s.pr_end_time,
                    s.pr_grace_in_minutes, s.pr_grace_out_minutes,
                    s.pr_is_night_shift
             FROM pr_shift_assignment sa
             INNER JOIN pr_shift_master s ON sa.pr_shift_id = s.pr_shift_id
             INNER JOIN pr_employee_master e ON (sa.pr_employee_id = e.id OR sa.pr_employee_id = e.pr_employee_id)
             WHERE e.pr_company_id = ? AND sa.pr_is_active = 1 AND s.pr_is_active = 1
             ORDER BY sa.pr_from_date DESC`,
            [companyId]
          );
          return rows;
        } catch {
          return [];
        }
      }),
      activeConn.query<any[]>(
        'SELECT pr_full_day_hours FROM pr_company_master WHERE pr_company_id = ? LIMIT 1',
        [companyId]
      ).then(([rows]) => Number(rows?.[0]?.pr_full_day_hours) || 0).catch(() => 0),
    ]);

    const resolvedCompanyFullDayHours = companyFullDayHours > 0 ? companyFullDayHours : (Number(fullDayHours) || 0);

    const shiftsByEmpKey = new Map<string, any[]>();
    (shiftAssignments || []).forEach((sa: any) => {
      const k = String(sa.pr_employee_id);
      if (!shiftsByEmpKey.has(k)) shiftsByEmpKey.set(k, []);
      shiftsByEmpKey.get(k)!.push(sa);
    });

    const getShiftRowForEmpDate = (emp: any, dStr: string) => {
      if (!emp) return null;
      const candidates = [
        ...(shiftsByEmpKey.get(String(emp.id)) || []),
        ...(emp.pr_employee_id != null && String(emp.pr_employee_id) !== String(emp.id)
          ? (shiftsByEmpKey.get(String(emp.pr_employee_id)) || [])
          : []),
      ];
      return candidates.find((sa) => (!sa.pr_from_date || sa.pr_from_date <= dStr) && (!sa.pr_to_date || dStr <= sa.pr_to_date)) || null;
    };

    const employeeMatcher = createBiometricEmployeeMatcher({
      companyId,
      employees,
      mappings: userMappings || [],
      requireActive: true,
    });

    // Prepare raw punches and biometric_logs
    const rawPunchesRows: any[][] = [];
    const legacyBiometricRows: any[][] = [];
    const unmappedRecords: UnmappedPunchRecord[] = [];
    const affectedDates = new Set<string>();
    const punchesByEmpDate = new Map<string, Array<{ time: string; tag: string; dayOffset: number; rawState?: number; verifyMethod?: string }>>();

    let skippedDuplicateCount = 0;
    let invalidTimestampCount = 0;
    let duplicatePunchesDeduplicated = 0;

    for (const log of filteredLogs) {
      const devUserId = String(log.enrollNumber || '').trim();
      if (!devUserId) continue;

      const recordDateObj = new Date(log.recordTime);
      if (isNaN(recordDateObj.getTime())) continue;

      const dateStr = toYMD(recordDateObj);
      const timeStr = recordDateObj.toTimeString().split(' ')[0]; // HH:MM:SS
      const fullLogTimeStr = `${dateStr} ${timeStr}`;

      // Never assume year 2000 (RTC reset default) is a valid attendance date
      const recordYear = recordDateObj.getFullYear();
      const isInvalidTimestamp = recordYear < 2010 || recordYear > 9999;
      if (isInvalidTimestamp) {
        if (normTo && dateStr > normTo) continue;
        invalidTimestampCount++;
      }

      // Strict matching: explicit pr_biometric_user_mapping -> pr_employee_id (never pr_employee_master.id)
      const matchRes = employeeMatcher.resolve(devUserId);
      const matchedEmployee = matchRes.matched ? matchRes.employee : null;
      const resolvedEmpMasterId = matchedEmployee ? matchedEmployee.id : null;

      const logicalShift = matchedEmployee && !isInvalidTimestamp
        ? resolveBiometricPunchLogicalShift({
            punchDate: dateStr,
            punchTime: timeStr,
            getShiftForDate: (d) => getShiftRowForEmpDate(matchedEmployee, d),
          })
        : { attendanceDate: dateStr, dayOffset: 0, isSpilloverFromPrevNight: false };

      // Ignore next-day logs beyond normTo unless they complete an overnight shift on/before normTo
      if (normTo && dateStr > normTo && (!logicalShift.isSpilloverFromPrevNight || logicalShift.attendanceDate > normTo)) {
        continue;
      }

      if (!isInvalidTimestamp && (!normTo || logicalShift.attendanceDate <= normTo)) {
        affectedDates.add(logicalShift.attendanceDate);
      }

      const punchState = log.inOutMode !== undefined ? Number(log.inOutMode) : undefined;
      const punchDirection = log.punchDirection || mapPunchDirection(punchState);
      const verifyMethod = mapVerifyMethod(log.verifyMode);
      const sourceIp = log.sourceDeviceIp || devices[0]?.ip || '192.168.1.201';

      if (!matchedEmployee || matchRes.attEmpId === null) {
        unmappedRecords.push({
          deviceUserId: devUserId,
          companyId,
          deviceId: sourceIp,
          punchDate: dateStr,
          reason: matchRes.reason || 'NO_MAPPING',
        });

        rawPunchesRows.push([
          companyId,
          null,
          devUserId,
          fullLogTimeStr,
          punchState ?? null,
          punchDirection,
          verifyMethod,
          sourceIp,
          isInvalidTimestamp ? 'INVALID_TIMESTAMP' : 'UNMAPPED',
        ]);
        continue;
      }

      rawPunchesRows.push([
        companyId,
        resolvedEmpMasterId,
        devUserId,
        fullLogTimeStr,
        punchState ?? null,
        punchDirection,
        verifyMethod,
        sourceIp,
        isInvalidTimestamp ? 'INVALID_TIMESTAMP' : 'SYNCED',
      ]);

      legacyBiometricRows.push([
        matchRes.attEmpId,
        companyId,
        fullLogTimeStr,
        punchDirection,
        verifyMethod,
        sourceIp,
        punchState ?? 0,
      ]);

      // Group valid punches for attendance calculation, filtering out invalid timestamps and hardware duplicates
      if (!isInvalidTimestamp) {
        const key = `${matchedEmployee.id}|${logicalShift.attendanceDate}`;
        if (!punchesByEmpDate.has(key)) {
          punchesByEmpDate.set(key, []);
        }
        const existingPunches = punchesByEmpDate.get(key)!;
        const isDuplicatePunch = existingPunches.some(
          (p) => p.time === timeStr && p.dayOffset === logicalShift.dayOffset
        );
        if (isDuplicatePunch) {
          duplicatePunchesDeduplicated++;
        } else {
          existingPunches.push({
            time: timeStr,
            tag: punchDirection,
            dayOffset: logicalShift.dayOffset,
            rawState: punchState,
            verifyMethod,
          });
        }
      }
    }

    // 1. Insert into pr_biometric_raw_punches (Idempotent - preserves every unique punch)
    throwIfSyncAborted(signal);
    let newInsertedCount = 0;
    if (rawPunchesRows.length > 0) {
      const RAW_CHUNK_SIZE = 1000;
      for (let i = 0; i < rawPunchesRows.length; i += RAW_CHUNK_SIZE) {
        throwIfSyncAborted(signal);
        const chunk = rawPunchesRows.slice(i, i + RAW_CHUNK_SIZE);
        const [res]: any = await conn.query(
          `INSERT INTO pr_biometric_raw_punches (
            pr_company_id, pr_employee_id, pr_device_user_id, pr_punch_time,
            pr_punch_state, pr_punch_direction, pr_verify_method,
            pr_device_ip, pr_sync_status
          ) VALUES ?
          ON DUPLICATE KEY UPDATE
            pr_employee_id = VALUES(pr_employee_id),
            pr_punch_state = VALUES(pr_punch_state),
            pr_punch_direction = VALUES(pr_punch_direction),
            pr_verify_method = VALUES(pr_verify_method),
            pr_device_ip = VALUES(pr_device_ip),
            pr_sync_status = VALUES(pr_sync_status)`,
          [chunk]
        );
        newInsertedCount += Number(res?.affectedRows || 0);
      }
      skippedDuplicateCount = rawPunchesRows.length - newInsertedCount;
    }

    if (syncTimingId && rawPunchesRows.length > 0) {
      try {
        const tempRows = rawPunchesRows.map((r: any[]) => {
          const ts = String(r[3] || '');
          const [pDate = syncDate, pTime = '00:00:00'] = ts.split(/[T ]/);
          return {
            employeeId: String(r[2] || r[1] || ''),
            punchDate: pDate.slice(0, 10),
            punchTime: pTime.slice(0, 8),
            punchType: r[5] ? String(r[5]) : null,
            deviceId: r[7] ? String(r[7]) : null,
          };
        });
        await stageTemporaryAttendance(syncTimingId, syncDate, syncTime, username, tempRows);
      } catch (stageErr) {
        console.error('[Direct Biometric Sync] Staging temp attendance warning:', stageErr);
      }
    }

    // 2. Insert into legacy biometric_logs for backwards compatibility
    if (legacyBiometricRows.length > 0) {
      const LEGACY_CHUNK_SIZE = 1000;
      for (let i = 0; i < legacyBiometricRows.length; i += LEGACY_CHUNK_SIZE) {
        throwIfSyncAborted(signal);
        const chunk = legacyBiometricRows.slice(i, i + LEGACY_CHUNK_SIZE);
        await conn.query(
          `INSERT INTO biometric_logs (
            employee_id, pr_company_id, log_time, col1, col2, col3, col4
          ) VALUES ?
          ON DUPLICATE KEY UPDATE
            col1 = VALUES(col1),
            col2 = VALUES(col2),
            col3 = VALUES(col3),
            col4 = VALUES(col4)`,
          [chunk]
        );
      }
    }

    // 3. Process Attendance Records based on exact IN/OUT punch directions
    const todayStr = toYMD(new Date());
    let attendanceUpdatedCount = 0;
    let presentCount = 0;
    let absentCount = 0;
    const syncDetails: BiometricSyncStats['syncDetails'] = [];
    const attendanceRowsToUpsert: any[][] = [];
    const directRecalcEntries: Array<{ employeeId: number | string; date: string }> = [];

    // Preload previously stored punches (so partial/cleared device syncs never wipe earlier IN/OUT punches)
    // and existing protected attendance records (Manual Entry, Leave, Holiday, Week-Off, Manual OT Override).
    const AUTO_OVERWRITABLE_STATUSES = new Set([
      '',
      'PRESENT',
      'ABSENT',
      'HALF_DAY',
      'MISSED_IN',
      'MISSED_OUT',
      'MISSING_IN',
      'MISSING_OUT',
      'MISSING',
      'NOT_RECORDED',
    ]);
    const protectedEmpDateKeys = new Set<string>();
    const dbRawPunchesByEmpDate = new Map<
      string,
      Array<{ time: string; tag: string; dayOffset: number; rawState?: number }>
    >();

    const affectedMasterIds = new Set<number>();
    const affectedBusinessIds = new Set<number>();
    const affectedAttDates = new Set<string>();
    const empIdToMasterMap = new Map<string, number>();

    employees.forEach((emp) => {
      if (emp.id != null) {
        empIdToMasterMap.set(String(emp.id), Number(emp.id));
      }
      if (emp.pr_employee_id != null) {
        const biz = String(emp.pr_employee_id).trim();
        empIdToMasterMap.set(biz, Number(emp.id));
        empIdToMasterMap.set(biz.replace(/^0+/, '') || '0', Number(emp.id));
      }
    });

    for (const key of punchesByEmpDate.keys()) {
      const [empMasterIdStr, punchDate] = key.split('|');
      const mId = Number(empMasterIdStr);
      const emp = employees.find((e) => e.id === mId);
      if (!emp) continue;
      affectedMasterIds.add(mId);
      if (emp.pr_employee_id != null) affectedBusinessIds.add(Number(emp.pr_employee_id));
      affectedAttDates.add(punchDate);
    }

    if (affectedMasterIds.size > 0 && affectedAttDates.size > 0) {
      const attQueryEmpIds = Array.from(new Set([...affectedMasterIds, ...affectedBusinessIds]));
      const attDatesArr = Array.from(affectedAttDates).sort();
      const minAttDate = attDatesArr[0];
      const maxAttDate = attDatesArr[attDatesArr.length - 1];

      const [existingAttRows]: any = await conn.query(
        `SELECT pr_employee_id,
                DATE_FORMAT(pr_attendance_date, '%Y-%m-%d') AS att_date,
                pr_status,
                pr_attendance_detail,
                pr_created_by,
                pr_updated_by
         FROM pr_attendance
         WHERE pr_company_id = ?
           AND pr_employee_id IN (?)
           AND pr_attendance_date IN (?)`,
        [companyId, attQueryEmpIds, attDatesArr]
      );

      for (const row of existingAttRows || []) {
        const mappedMasterId = empIdToMasterMap.get(String(row.pr_employee_id));
        if (!mappedMasterId || !row.att_date) continue;
        const stUpper = String(row.pr_status || '').toUpperCase().trim();
        const detailStr = String(row.pr_attendance_detail || '');
        const createdBy = String(row.pr_created_by || '').toUpperCase().trim();
        const updatedBy = String(row.pr_updated_by || '').toUpperCase().trim();

        const isManualOrProtected =
          createdBy === 'MANUAL_ENTRY' ||
          createdBy === 'GROUP_ENTRY' ||
          updatedBy === 'MANUAL_ENTRY' ||
          updatedBy === 'GROUP_ENTRY' ||
          updatedBy === 'MANUAL_PUNCH_EDIT' ||
          detailStr.includes('Manual Entry') ||
          detailStr.includes('Group Entry') ||
          detailStr.includes('Manual Punch Edit') ||
          detailStr.includes('Manual OT Override') ||
          detailStr.includes('On Leave') ||
          !AUTO_OVERWRITABLE_STATUSES.has(stUpper);

        if (isManualOrProtected) {
          protectedEmpDateKeys.add(`${mappedMasterId}|${row.att_date}`);
        }
      }

      // Merge previously stored raw punches (including +1 day morning checkouts for night shifts)
      const [storedRawRows]: any = await conn.query(
        `SELECT pr_employee_id,
                DATE_FORMAT(pr_punch_time, '%Y-%m-%d') AS punch_date,
                TIME_FORMAT(pr_punch_time, '%H:%i:%s') AS punch_time,
                pr_punch_direction,
                pr_punch_state
         FROM pr_biometric_raw_punches
         WHERE pr_company_id = ?
           AND pr_sync_status = 'SYNCED'
           AND pr_employee_id IN (?)
           AND pr_punch_time >= ?
           AND pr_punch_time < DATE_ADD(?, INTERVAL 2 DAY)
         ORDER BY pr_punch_time ASC`,
        [companyId, Array.from(affectedMasterIds), minAttDate, maxAttDate]
      );

      for (const r of storedRawRows || []) {
        if (!r.pr_employee_id || !r.punch_date || !r.punch_time) continue;
        const mId = Number(r.pr_employee_id);
        const empObj = employees.find((e) => e.id === mId);
        const logical = resolveBiometricPunchLogicalShift({
          punchDate: r.punch_date,
          punchTime: String(r.punch_time),
          getShiftForDate: (d) => getShiftRowForEmpDate(empObj, d),
        });
        if (!affectedAttDates.has(logical.attendanceDate)) continue;
        const k = `${mId}|${logical.attendanceDate}`;
        if (!dbRawPunchesByEmpDate.has(k)) dbRawPunchesByEmpDate.set(k, []);
        dbRawPunchesByEmpDate.get(k)!.push({
          time: String(r.punch_time),
          tag: String(r.pr_punch_direction || mapPunchDirection(r.pr_punch_state) || 'IN'),
          dayOffset: logical.dayOffset,
          rawState: r.pr_punch_state !== null && r.pr_punch_state !== undefined ? Number(r.pr_punch_state) : undefined,
        });
      }

      const [storedBioRows]: any = await conn.query(
        `SELECT employee_id,
                DATE_FORMAT(log_time, '%Y-%m-%d') AS punch_date,
                TIME_FORMAT(log_time, '%H:%i:%s') AS punch_time,
                col1,
                col4
         FROM biometric_logs
         WHERE pr_company_id = ?
           AND log_time >= ?
           AND log_time < DATE_ADD(?, INTERVAL 2 DAY)
         ORDER BY log_time ASC`,
        [companyId, minAttDate, maxAttDate]
      );

      for (const b of storedBioRows || []) {
        if (!b.employee_id || !b.punch_date || !b.punch_time) continue;
        const devId = String(b.employee_id).trim();
        const bioMatch = employeeMatcher.resolve(devId);
        const resolvedMasterId = bioMatch.matched ? bioMatch.employee?.id : undefined;
        if (!resolvedMasterId || !affectedMasterIds.has(resolvedMasterId)) continue;

        const empObj = employees.find((e) => e.id === resolvedMasterId);
        const logical = resolveBiometricPunchLogicalShift({
          punchDate: b.punch_date,
          punchTime: String(b.punch_time),
          getShiftForDate: (d) => getShiftRowForEmpDate(empObj, d),
        });
        if (!affectedAttDates.has(logical.attendanceDate)) continue;

        const c1 = String(b.col1 || '').trim().toUpperCase();
        const c4 = b.col4 !== null && b.col4 !== undefined ? String(b.col4).trim() : '';
        const bioTag = (c1 && c1 !== '0')
          ? mapPunchDirection(c1)
          : c4 !== ''
            ? mapPunchDirection(c4)
            : (c1 === '0' ? 'IN' : 'IN');

        const k = `${resolvedMasterId}|${logical.attendanceDate}`;
        if (!dbRawPunchesByEmpDate.has(k)) dbRawPunchesByEmpDate.set(k, []);
        dbRawPunchesByEmpDate.get(k)!.push({
          time: String(b.punch_time),
          tag: bioTag,
          dayOffset: logical.dayOffset,
          rawState: c4 !== '' && !isNaN(Number(c4)) ? Number(c4) : undefined,
        });
      }
    }

    for (const [key, rawPunches] of punchesByEmpDate.entries()) {
      const [empMasterIdStr, punchDate] = key.split('|');
      const empMasterId = Number(empMasterIdStr);
      const emp = employees.find((e) => e.id === empMasterId);
      if (!emp) continue;

      // Do not overwrite manual edits, leaves, OD, holidays, or week-offs on re-sync
      if (protectedEmpDateKeys.has(key)) {
        continue;
      }

      // Do not process dates before employee joining date
      if (emp.pr_date_of_joining && punchDate < toYMD(emp.pr_date_of_joining)) {
        continue;
      }

      const empShiftCandidates = [
        ...(shiftsByEmpKey.get(String(emp.id)) || []),
        ...(emp.pr_employee_id != null && String(emp.pr_employee_id) !== String(emp.id)
          ? (shiftsByEmpKey.get(String(emp.pr_employee_id)) || [])
          : []),
      ];
      const activeShift = empShiftCandidates.find(
        (sa) => (!sa.pr_from_date || sa.pr_from_date <= punchDate) && (!sa.pr_to_date || punchDate <= sa.pr_to_date)
      );
      const isShortDay = activeShift
        ? isDateMatchingShortDay(punchDate, activeShift.pr_short_days, activeShift.pr_is_saturday_short_day)
        : false;

      const empHours: number =
        isShortDay && Number(activeShift?.pr_saturday_full_day_hours) > 0
          ? Number(activeShift.pr_saturday_full_day_hours)
          : resolvedCompanyFullDayHours;

      // Merge current batch punches with previously stored DB punches for the same employee + shift date
      const mergedByTime = new Map<string, { time: string; tag: string; dayOffset: number; rawState?: number }>();
      for (const p of rawPunches) {
        const mKey = `${p.dayOffset}|${p.time}`;
        if (!mergedByTime.has(mKey)) {
          mergedByTime.set(mKey, { time: p.time, tag: p.tag, dayOffset: p.dayOffset, rawState: p.rawState });
        }
      }
      const storedForDay = dbRawPunchesByEmpDate.get(key) || [];
      for (const sp of storedForDay) {
        const mKey = `${sp.dayOffset}|${sp.time}`;
        if (!mergedByTime.has(mKey)) {
          mergedByTime.set(mKey, { time: sp.time, tag: sp.tag, dayOffset: sp.dayOffset, rawState: sp.rawState });
        }
      }

      const sortedPunches: Array<{ time: string; tag: string; dayOffset: number; rawState?: number }> = Array.from(
        mergedByTime.values()
      ).sort((a, b) => (a.dayOffset - b.dayOffset) || a.time.localeCompare(b.time));

      const isActiveNightShift = Boolean(
        (activeShift && ((activeShift.pr_is_night_shift === 1 && !isShortDay) ||
          (activeShift.pr_start_time && activeShift.pr_end_time && timeToMinutes(activeShift.pr_end_time) < timeToMinutes(activeShift.pr_start_time) && !isShortDay))) ||
        sortedPunches.some((p) => p.dayOffset > 0)
      );

      // Normalize punches with 5-minute accidental-direction correction:
      // - Morning accidental OUT followed by IN within 5 mins -> uses the IN punch
      // - Evening accidental IN followed by OUT within 5 mins -> uses the OUT punch
      // - Never converts standalone OUT punches into Check-In or IN punches into Check-Out
      const normalized = normalizeDirectionalPunches(
        sortedPunches.map((p): RawDirectionalPunch => ({
          time: p.time,
          tag: p.tag === 'OUT' ? 'OUT' : p.tag === 'IN' ? 'IN' : '',
          dayOffset: p.dayOffset,
        })),
        { isNight: isActiveNightShift }
      );

      const inPunches = normalized.punches.filter((p) => p.tag === 'IN');
      const checkInTime: string | null = normalized.firstIn;
      const checkOutTime: string | null = normalized.lastOut;

      let workHours = 0;
      let otHours = 0;
      let status = 'ABSENT';
      let attendanceDetail = '';

      if (checkInTime && checkOutTime) {
        if (normalized.insideSeconds > 0) {
          workHours = Math.round((normalized.insideSeconds / 3600) * 100) / 100;
        } else {
          // Fallback: Calculate work hours between Check-in and Check-out (cross-midnight aware)
          // HH:MM only — ignore :SS seconds to match Report, Attendance UI & Payroll calculations
          const [inH, inM] = checkInTime.split(':').map(Number);
          const [outH, outM] = checkOutTime.split(':').map(Number);
          const inSecs = (inH || 0) * 3600 + (inM || 0) * 60;
          const outSecs = (outH || 0) * 3600 + (outM || 0) * 60;
          let diffSecs = outSecs - inSecs;
          if (diffSecs < 0) diffSecs += 86400;

          if (diffSecs > 0) {
            workHours = Math.round((diffSecs / 3600) * 100) / 100;
          }
        }

        if (emp.pr_ot_applicable === 'YES' && workHours > empHours) {
         otHours=Math.round((workHours-empHours)*100)/100;
        } else {
          otHours = 0;
        }

        let withinShiftGrace = false;
        if (workHours < empHours && workHours >= empHours / 2 && emp.pr_enable_custom_hours_salary !== 1) {
          if (activeShift) {
            const sStart = isShortDay
              ? (activeShift.pr_saturday_start_time || activeShift.pr_start_time || '09:30')
              : (activeShift.pr_start_time || '09:30');
            const sEnd = isShortDay
              ? (activeShift.pr_saturday_end_time || '16:00')
              : (activeShift.pr_end_time || '18:30');
            const sGraceIn = isShortDay && activeShift.pr_saturday_grace_in_minutes != null
              ? Number(activeShift.pr_saturday_grace_in_minutes) || 0
              : Number(activeShift.pr_grace_in_minutes) || 0;
            const sGraceOut = isShortDay && activeShift.pr_saturday_grace_out_minutes != null
              ? Number(activeShift.pr_saturday_grace_out_minutes) || 0
              : Number(activeShift.pr_grace_out_minutes) || 0;
            withinShiftGrace = isWithinShiftGraceWindow(
              checkInTime,
              checkOutTime,
              sStart,
              sEnd,
              sGraceIn,
              sGraceOut,
              activeShift.pr_is_night_shift === 1 && !isShortDay
            );
          }
        }

        if (workHours >= empHours) {
          status = 'PRESENT';
          attendanceDetail = `Biometric In ${checkInTime} -> Out ${checkOutTime} | Worked ${workHours}h${otHours > 0 ? ` | OT: ${otHours}h` : ''}`;
        } else if (withinShiftGrace) {
          status = 'PRESENT';
          attendanceDetail = `Biometric In ${checkInTime} -> Out ${checkOutTime} | Worked ${workHours}h (Grace applied)`;
        } else if (workHours >= empHours / 2) {
          status = 'HALF_DAY';
          attendanceDetail = `Biometric In ${checkInTime} -> Out ${checkOutTime} | Worked ${workHours}h (Half Day threshold)`;
        } else {
          status = 'ABSENT';
          attendanceDetail = `Biometric In ${checkInTime} -> Out ${checkOutTime} | Worked ${workHours}h (Less than half day threshold)`;
        }
      } else if (checkInTime && !checkOutTime) {
        // Only IN punch(es) present: No OUT punch
        if (punchDate === todayStr) {
          status = 'PRESENT';
          attendanceDetail = inPunches.length > 1
            ? `Biometric: Checked in at ${checkInTime} (${inPunches.length} IN punches recorded, active workday in progress)`
            : `Biometric: Checked in at ${checkInTime} (Active workday in progress)`;
        } else {
          status = 'ABSENT';
          attendanceDetail = inPunches.length > 1
            ? `Biometric: ${inPunches.length} IN punches recorded (First: ${checkInTime}, Last: ${inPunches[inPunches.length - 1].time}). Missing check-out (Flagged for Review)`
            : `Biometric: Check-in only at ${checkInTime} (Missing check-out, Flagged for Review)`;
        }
      } else if (!checkInTime && checkOutTime) {
        status = 'ABSENT';
        attendanceDetail = `Biometric: Check-out only at ${checkOutTime} (Missing check-in, Flagged for Review)`;
      }

      let isLateFlag = false;
      let isEarlyExitFlag = false;
      if (activeShift && checkInTime && status !== 'ABSENT') {
        const sStart = isShortDay
          ? (activeShift.pr_saturday_start_time || activeShift.pr_start_time || '09:30')
          : (activeShift.pr_start_time || '09:30');
        const sEnd = isShortDay
          ? (activeShift.pr_saturday_end_time || '16:00')
          : (activeShift.pr_end_time || '18:30');
        const sGraceIn = isShortDay && activeShift.pr_saturday_grace_in_minutes != null
          ? Number(activeShift.pr_saturday_grace_in_minutes) || 0
          : Number(activeShift.pr_grace_in_minutes) || 0;
        const sGraceOut = isShortDay && activeShift.pr_saturday_grace_out_minutes != null
          ? Number(activeShift.pr_saturday_grace_out_minutes) || 0
          : Number(activeShift.pr_grace_out_minutes) || 0;
        const startMins = timeToMinutes(sStart);
        let endMins = timeToMinutes(sEnd);
        const crossesMidnight = endMins < startMins;
        const night = (activeShift.pr_is_night_shift === 1 && !isShortDay) || crossesMidnight;
        if (crossesMidnight) endMins += 1440;

        const inMins = timeToMinutes(checkInTime);
        if (night) {
          let diff = inMins - startMins;
          if (diff < -720) diff += 1440;
          else if (diff > 720) diff -= 1440;
          if (diff > sGraceIn) isLateFlag = true;
        } else {
          if (inMins > startMins + sGraceIn) isLateFlag = true;
        }

        if (checkOutTime) {
          const outMins = timeToMinutes(checkOutTime);
          if (night && endMins > 1440) {
            const outAbs = outMins < startMins ? 1440 + outMins : outMins;
            if (outAbs < endMins - sGraceOut) isEarlyExitFlag = true;
          } else {
            if (outMins < endMins - sGraceOut) isEarlyExitFlag = true;
          }
        }
      }

      if (status === 'PRESENT' || status === 'HALF_DAY') {
        presentCount++;
      } else {
        absentCount++;
      }

      // Store structured JSON punch records preserving exact original tags and overnight offsets
      const punchRecordsJson = JSON.stringify(
        sortedPunches.map((p) => ({
          time: p.time,
          tag: p.tag,
          direction: p.tag,
          ...(p.dayOffset ? { dayOffset: p.dayOffset } : {}),
        }))
      );

      const empKeyForAtt = emp.pr_employee_id || emp.id;
      attendanceRowsToUpsert.push([
        empKeyForAtt,
        companyId,
        punchDate,
        checkInTime,
        checkOutTime,
        workHours,
        otHours,
        empHours,
        status,
        attendanceDetail,
        punchRecordsJson,
        isLateFlag ? 1 : 0,
        isEarlyExitFlag ? 1 : 0,
        'BIOMETRIC_DIRECT_SYNC',
      ]);
      directRecalcEntries.push({ employeeId: empKeyForAtt, date: punchDate });

      attendanceUpdatedCount++;

      const empName = formatEmployeeName(emp.pr_first_name, emp.pr_middle_name, emp.pr_last_name) || `Employee ${emp.id}`;
      const punchSummary = sortedPunches.map((p) => `${p.time} (${p.tag})`).join(', ');

      syncDetails.push({
        id: String(emp.pr_employee_id || emp.id),
        name: empName,
        status,
        inTime: checkInTime || '-',
        outTime: checkOutTime || '-',
        punches: punchSummary,
      });
    }

    const sortedDatesList = Array.from(affectedDates).sort();
    const rowDates = attendanceRowsToUpsert.map((r) => String(r[2])).filter(Boolean).sort();
    const minDay = [normFrom, sortedDatesList[0], rowDates[0]].filter(Boolean).sort()[0] || todayStr;
    const maxDay = [normTo, sortedDatesList[sortedDatesList.length - 1], rowDates[rowDates.length - 1]].filter(Boolean).sort().pop() || todayStr;

    // High-Speed Bulk Upsert for pr_attendance in optimal chunks (500 rows per chunk)
    // Replaces hundreds of slow sequential round trips to the remote MySQL database with instant bulk operations
    if (attendanceRowsToUpsert.length > 0) {
      await ensurePenaltySchema(conn);
      const [preAttRows] = await conn.query<any[]>(
        `SELECT pr_employee_id, DATE_FORMAT(pr_attendance_date, '%Y-%m-%d') AS d
         FROM pr_attendance
         WHERE pr_company_id = ? AND DATE(pr_attendance_date) BETWEEN ? AND ?`,
        [companyId, minDay, maxDay]
      );
      const preAttKeys = new Set<string>(
        (preAttRows || []).map((r: any) => `${r.pr_employee_id}|${r.d}`)
      );

      const ATTENDANCE_CHUNK_SIZE = 500;
      for (let i = 0; i < attendanceRowsToUpsert.length; i += ATTENDANCE_CHUNK_SIZE) {
        throwIfSyncAborted(signal);
        const chunk = attendanceRowsToUpsert.slice(i, i + ATTENDANCE_CHUNK_SIZE);
        await conn.query(
          `INSERT INTO pr_attendance (
            pr_employee_id, pr_company_id, pr_attendance_date,
            pr_check_in, pr_check_out, pr_work_hours,
            pr_overtime_hours, pr_full_day_hours, pr_status,
            pr_attendance_detail, pr_punch_records,
            pr_is_late, pr_is_early_exit,
            pr_penalty_days, pr_penalty_reason, pr_pre_penalty_status, pr_pre_penalty_ot_hours,
            pr_created_by
          ) VALUES ?
          ON DUPLICATE KEY UPDATE
            pr_check_in = VALUES(pr_check_in),
            pr_check_out = VALUES(pr_check_out),
            pr_work_hours = VALUES(pr_work_hours),
            pr_overtime_hours = VALUES(pr_overtime_hours),
            pr_full_day_hours = VALUES(pr_full_day_hours),
            pr_status = VALUES(pr_status),
            pr_attendance_detail = VALUES(pr_attendance_detail),
            pr_punch_records = VALUES(pr_punch_records),
            pr_is_late = VALUES(pr_is_late),
            pr_is_early_exit = VALUES(pr_is_early_exit),
            pr_late_occurrence_count = NULL,
            pr_early_exit_occurrence_count = NULL,
            pr_penalty_days = 0,
            pr_penalty_reason = NULL,
            pr_pre_penalty_status = NULL,
            pr_pre_penalty_ot_hours = NULL,
            pr_updated_at = NOW(),
            pr_updated_by = 'BIOMETRIC_DIRECT_SYNC'`,
          [chunk.map((row: any[]) => [
            row[0], row[1], row[2], row[3], row[4], row[5], row[6], row[7], row[8], row[9], row[10], row[11], row[12],
            0, null, null, null, row[13]
          ])]
        );
      }

      if (directRecalcEntries.length > 0) {
        await recalculateEmployeesFromEarliestDates({
          companyId,
          entries: directRecalcEntries,
          conn,
        });
      }

      // Re-merge any Face App punches in the synced range so direct device sync never drops Face App punches
      try {
        const { syncFaceAttendance } = await import('@/lib/face-attendance-sync');
        await syncFaceAttendance({
          companyId,
          fromDate: minDay,
          toDate: maxDay,
          forceReconcile: true,
        });
      } catch (faceErr: any) {
        console.warn('[Direct Biometric Sync] Face attendance re-merge warning:', faceErr?.message);
      }

      try {
        const [postAttRows] = await conn.query<any[]>(
          `SELECT *, DATE_FORMAT(pr_attendance_date, '%Y-%m-%d') AS d
           FROM pr_attendance
           WHERE pr_company_id = ? AND DATE(pr_attendance_date) BETWEEN ? AND ?`,
          [companyId, minDay, maxDay]
        );
        const insertLogs: ActivityLogBatchItem[] = (postAttRows || [])
          .filter((r: any) => !preAttKeys.has(`${r.pr_employee_id}|${r.d}`))
          .map((r: any) => ({
            companyId,
            moduleName: 'Biometric Direct Sync',
            tableName: 'pr_attendance',
            recordId: r.pr_attendance_id,
            actionType: 'INSERT',
            oldData: null,
            newData: r,
            changedBy: username,
            employeeId: r.pr_employee_id,
            logTableName: 'pr_attendance_activity_logs'
          }));
        if (insertLogs.length > 0) {
          await logActivityBatch(insertLogs);
        }
      } catch (logErr) {
        console.error('[ActivityLogger] Failed to log direct biometric attendance INSERTs:', logErr);
      }
    }

    const unmappedSummary = summarizeUnmappedPunches(unmappedRecords);

    // Log sync operation
    try {
      const primaryLoggedIp = connectedDevices[0]?.split(':')[0] || devices[0]?.ip || '192.168.1.201';
      const devicesNote = connectedDevices.length > 0 ? ` | Devices: ${connectedDevices.join(', ')}` : '';
      await conn.query(
        `INSERT INTO pr_biometric_device_log (
          pr_company_id, pr_ip, pr_port, pr_event, pr_status, pr_message, pr_created_by
        ) VALUES (?, ?, ?, 'DIRECT_SYNC', 'SUCCESS', ?, ?)`,
        [
          companyId,
          primaryLoggedIp,
          devices[0]?.port || 4370,
          `Direct sync completed: ${newInsertedCount} new punches inserted, ${skippedDuplicateCount} duplicates skipped, ${attendanceUpdatedCount} attendance records updated${devicesNote}`,
          username,
        ]
      );
      if (unmappedSummary.unmappedUsers.length > 0) {
        const unmappedDetail = unmappedSummary.unmappedUsers
          .map(
            (u) =>
              `deviceUserId=${u.deviceUserId} companyId=${u.companyId} device=${u.deviceIds.join(',') || primaryLoggedIp} dates=[${u.punchDates.join(',')}] reason=${u.reason}`
          )
          .join(' ; ');
        await conn.query(
          `INSERT INTO pr_biometric_device_log (
            pr_company_id, pr_ip, pr_port, pr_event, pr_status, pr_message, pr_created_by
          ) VALUES (?, ?, ?, 'UNMAPPED_USER', 'INFO', ?, ?)`,
          [
            companyId,
            primaryLoggedIp,
            devices[0]?.port || 4370,
            `UNMAPPED biometric users skipped: ${unmappedDetail}`.slice(0, 4000),
            username,
          ]
        );
      }
      await logActivity(
        companyId,
        'Biometric Attendance Sync',
        'pr_attendance',
        `${minDay} to ${maxDay}`,
        'UPDATE',
        null,
        {
          dateRange: `${minDay} to ${maxDay}`,
          newPunches: newInsertedCount,
          duplicatesSkipped: skippedDuplicateCount,
          attendanceUpdated: attendanceUpdatedCount,
          presentCount,
          absentCount,
          connectedDevices,
        },
        username,
        null,
        'pr_attendance_activity_logs'
      );
    } catch (_) {}

    const baseDirectMsg = `Direct biometric sync completed: ${newInsertedCount} new punches, ${skippedDuplicateCount} duplicates skipped, ${attendanceUpdatedCount} attendance records updated.`;

    return {
      success: true,
      message: unmappedSummary.warningMessage ? `${baseDirectMsg} ⚠️ ${unmappedSummary.warningMessage}` : baseDirectMsg,
      warning: unmappedSummary.warningMessage,
      stats: {
        totalFetched: allFetchedLogs.length,
        newInserted: newInsertedCount,
        duplicatesSkipped: skippedDuplicateCount,
        attendanceUpdated: attendanceUpdatedCount,
        totalEmployees: employees.length,
        presentEmployees: presentCount,
        absentEmployees: absentCount,
        unmatchedEmployees: unmappedSummary.unmatchedIds.length,
        unmatchedIds: unmappedSummary.unmatchedIds,
        unmappedUsers: unmappedSummary.unmappedUsers,
        invalidTimestampCount,
        duplicatePunchesDeduplicated,
        dateRange: { from: minDay, to: maxDay },
        lastSync: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
        deviceUsers,
        syncDetails,
        deviceStatuses,
      },
    };
  } finally {
    if (conn) {
      conn.release();
    }
  }
}
