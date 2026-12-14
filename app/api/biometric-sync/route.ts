import { NextResponse } from 'next/server';
import pool, { ensureCompanyAutoSundayCol, ensureCompanyAttendanceSettingsCols } from '@/lib/db';
import { verifyAuth, checkPermission } from '../utils/auth';
import { sqlEmployeeFullName, sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';
import { fetchViaZkemkeeper } from '@/lib/zkemkeeper-bridge';
import { readEsslMdbLogs } from '@/lib/essl-mdb';
import { testBiometricDevice, syncDirectBiometric, formatFriendlyDeviceError } from '@/lib/biometric-device/direct-service';
import {
  createBiometricEmployeeMatcher,
  summarizeUnmappedPunches,
  type UnmappedPunchRecord,
} from '@/lib/biometric-device/employee-matcher';
import { logDeviceEvent } from '@/lib/biometric-device/store';
import {
  acquireCompanySyncLock,
  raceWithSyncAbort,
  releaseCompanySyncLock,
  SyncCancelledError,
  throwIfSyncAborted,
} from '@/lib/biometric-device/sync-lock';
import {
  startSyncTiming,
  clearPreviousTempAttendance,
  stageTemporaryAttendance,
  completeSyncTiming,
} from '@/lib/biometric-device/staging-sync';
import {
  AutoSundayCompanyLike,
  findApplicableHolidayForEmployee,
  holidayStatusAndDetail,
  isAutoSundayWeekOffForDate,
  HolidayMasterLike,
} from '@/lib/holiday-utils';
import { logActivityBatch, ActivityLogBatchItem } from '@/lib/activity-logger';
import {
  evaluatePermissionWaiver,
  getPermissionDurationHours,
  getShiftDurationHours,
  getShiftNightCutoffMinutes,
  resolveBiometricPunchLogicalShift,
  shiftYMD,
  timeToMinutes as shiftTimeToMinutes,
} from '@/lib/shift-attendance';

export const dynamic = 'force-dynamic';

/**
 * GET /api/biometric-sync?ip=...&port=...
 * Test connection to biometric device and get device info.
 *
 * With source=essl-mdb it instead checks eTimeTrackLite's Access database,
 * which is where eSSL's own software stores the punches it pulls off the
 * devices — the reliable path for device models our SDKs cannot talk to.
 */
export async function GET(req: Request) {
  // 🛡️ RBAC Check
  const { authenticated, user } = verifyAuth(req);
  if (!authenticated) {
    const res = NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
  }

  const hasPermissionFlag = await checkPermission(user.userId, 'BIOMETRIC', 'view');
  if (!hasPermissionFlag) {
    const res = NextResponse.json({ message: 'Permission Denied: Cannot access biometric device data' }, { status: 403 });
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
  }

  try {
    const { searchParams } = new URL(req.url);
    const source = searchParams.get('source') || 'device';
    const ip = searchParams.get('ip') || '192.168.1.201';
    const port = Number(searchParams.get('port')) || 4370;
    const commKey = Number(searchParams.get('commKey')) || 0;

    if (source === 'essl-mdb' || source === 'mdb') {
      const mdbPath = (searchParams.get('mdbPath') || '').trim();
      const dbPassword = searchParams.get('dbPassword') || '';

      if (!mdbPath) {
        return NextResponse.json({
          success: false,
          message: 'Database file path (.mdb) is required.',
          device: { ip: '', port: 0, userCount: 0, logCount: 0 },
        });
      }

      // Probe a recent range to verify connectivity and load statistics
      const today = new Date();
      const weekAgo = new Date(today.getTime() - 30 * 24 * 60 * 60 * 1000);
      const ymd = (d: Date) =>
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

      const probe = await readEsslMdbLogs(mdbPath, ymd(weekAgo), ymd(today), '', dbPassword);

      if (!probe.success) {
        return NextResponse.json({
          success: false,
          message: `Database connection failed: ${probe.message}`,
          device: { ip: mdbPath, port: 0, userCount: 0, logCount: 0 },
        });
      }

      const uniqueUsers = new Set(probe.logs.map((l) => l.userId));
      const isTimeWatch = probe.dbType === 'timewatch';
      const dbLabel = isTimeWatch ? 'TimeWatch (Celeris)' : 'eSSL (eTimeTrackLite)';

      const statsDetail = probe.totalStoredLogs
        ? `(${probe.totalStoredLogs.toLocaleString()} total punch records${probe.latestPunch ? `, latest: ${probe.latestPunch}` : ''})`
        : `(${probe.logs.length} punch(es) found)`;

      return NextResponse.json({
        success: true,
        message: `${dbLabel} database connected successfully ${statsDetail}`,
        device: {
          ip: mdbPath,
          port: 0,
          dbType: probe.dbType,
          totalStoredLogs: probe.totalStoredLogs || 0,
          latestPunch: probe.latestPunch || '',
          userCount: probe.users?.length || uniqueUsers.size,
          logCount: probe.logs.length,
          note: probe.tablesRead.join(', '),
        },
      });
    }

    // Probe device using Direct Biometric Service (supports Model X2008 / Platform ZLM60_TFT)
    const result = await testBiometricDevice(ip, port, commKey, req.signal);

    if (!result.success) {
      return NextResponse.json({
        success: false,
        message: result.message,
        device: result.device || { ip, port, userCount: 0, logCount: 0 },
      });
    }

    return NextResponse.json({
      success: true,
      message: result.message || 'Device connected successfully',
      device: result.device,
    });
  } catch (error: any) {
    console.error('[Biometric Sync] Connection test failed:', error);
    return NextResponse.json(
      {
        success: false,
        message: formatFriendlyDeviceError(error?.message),
      },
      { status: 500 }
    );
  }
}

/**
 * POST /api/biometric-sync
 * Sync attendance logs from biometric device to database
 * Body: { ip, port, companyId, fullDayHours, fromDate?, toDate?, clearDeviceLogs? }
 */
export async function POST(req: Request) {
  // 🛡️ RBAC Check
  const { authenticated, user } = verifyAuth(req);
  if (!authenticated) {
    const res = NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
  }

  const hasPermissionFlag = await checkPermission(user.userId, 'BIOMETRIC', 'create');
  if (!hasPermissionFlag) {
    const res = NextResponse.json({ message: 'Permission Denied: Cannot perform biometric sync' }, { status: 403 });
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
  }

  let conn: Awaited<ReturnType<typeof pool.getConnection>> | null = null;
  let acquiredSyncCompanyId: number | null = null;
  let syncController: AbortController | null = null;
  let activeSyncTimingId: number | null = null;
  let activeSyncDate = '';
  let activeSyncTime = '';
  let syncFinalStatus: 'COMPLETED' | 'FAILED' = 'COMPLETED';
  const syncCreatedBy = (user as any)?.username || String(user?.userId || '');

  try {
    const body = await req.json();
    const {
      devices, // Array of {ip, port}
      ip,
      port,
      companyId,
      fullDayHours: rawFullDayHours,
      fromDate,
      toDate,
      clearDeviceLogs = false,
      source = 'device',        // 'device' | 'essl-mdb' | 'mdb'
      mdbPath,                  // only used when source is 'essl-mdb' or 'mdb'
      dbPassword = '',          // optional Access DB password (e.g. SSS)
      esslDeviceIds = '',       // optional CSV filter on DeviceId / MC_NO
    } = body;

    if (!companyId) {
      return NextResponse.json({ message: 'Company ID is required' }, { status: 400 });
    }

    const pr_company_id = Number(companyId);

    const lockController = acquireCompanySyncLock(pr_company_id, req.signal);
    if (!lockController) {
      const res = NextResponse.json(
        {
          success: false,
          message: 'A biometric sync is already in progress for this company. Please wait until it finishes.',
        },
        { status: 409 }
      );
      res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.headers.set('Pragma', 'no-cache');
      res.headers.set('Expires', '0');
      return res;
    }
    syncController = lockController;
    acquiredSyncCompanyId = pr_company_id;

    try {
      const timing = await startSyncTiming(source || 'biometric', syncCreatedBy);
      activeSyncTimingId = timing.syncId;
      activeSyncDate = timing.syncDate;
      activeSyncTime = timing.syncTime;
      await clearPreviousTempAttendance(activeSyncTimingId);
    } catch (stagingInitErr) {
      console.error('[Biometric Sync] Staging init warning:', stagingInitErr);
    }

    // Ensure fullDayHours strictly reflects the company's setting
    let fullDayHours = 0;
    try {
      const [compHoursRows]: any = await pool.query('SELECT pr_full_day_hours FROM pr_company_master WHERE pr_company_id = ?', [pr_company_id]);
      const dbCompHours = Number(compHoursRows?.[0]?.pr_full_day_hours);
      fullDayHours = !isNaN(dbCompHours) && dbCompHours > 0 ? dbCompHours : 0;
    } catch (e) {
      fullDayHours = 0;
    }
    if (fullDayHours <= 0) {
      const parsedRaw = Number(rawFullDayHours);
      fullDayHours = !isNaN(parsedRaw) && parsedRaw > 0 ? parsedRaw : 0;
    }
    const deviceList = devices || [{ ip: ip || '192.168.1.201', port: port || 4370, commKey: body.commKey || 0 }];

    // Helper to get YYYY-MM-DD in local time
    const toYMD = (d: Date | string | number) => {
      const date = new Date(d);
      if (isNaN(date.getTime())) return '';
      const year = date.getFullYear();
      const month = String(date.getMonth() + 1).padStart(2, '0');
      const day = String(date.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
    };

    // Normalize fromDate/toDate regardless of format (YYYY-MM-DD, DD-MM-YYYY, DD/MM/YYYY, DD.MM.YYYY)
    const normalizeDateParam = (d?: string | null): string | undefined => {
      if (!d || typeof d !== 'string') return undefined;
      const s = d.trim();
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
    };

    const normalizedFrom = normalizeDateParam(fromDate);
    const normalizedTo = normalizeDateParam(toDate);

    if (normalizedFrom && normalizedTo && normalizedFrom > normalizedTo) {
      if (syncController && acquiredSyncCompanyId !== null) {
        releaseCompanySyncLock(acquiredSyncCompanyId, syncController);
      }
      return NextResponse.json(
        {
          success: false,
          message: 'Invalid date range: From Date cannot be greater than To Date.',
        },
        { status: 400 }
      );
    }

    const todayYMD = toYMD(new Date());
    if ((normalizedFrom && normalizedFrom > todayYMD) || (normalizedTo && normalizedTo > todayYMD)) {
      if (syncController && acquiredSyncCompanyId !== null) {
        releaseCompanySyncLock(acquiredSyncCompanyId, syncController);
      }
      return NextResponse.json(
        {
          success: false,
          message: `Invalid date range: Future dates cannot be selected for biometric sync (Today is ${todayYMD}).`,
        },
        { status: 400 }
      );
    }

    // 1. Direct Biometric Machine Sync (Model X2008 / Platform ZLM60_TFT)
    // Preserves original punch directions, prevents duplicates in pr_biometric_raw_punches,
    // and correctly records double IN punches without converting to OUT.
    if (source === 'device') {
      const syncResult = await syncDirectBiometric({
        companyId: pr_company_id,
        devices: deviceList,
        fromDate: normalizedFrom,
        toDate: normalizedTo,
        fullDayHours,
        clearDeviceLogs,
        username: (user as any)?.username || 'SYSTEM',
        signal: syncController.signal,
        syncTimingId: activeSyncTimingId,
        syncDate: activeSyncDate,
        syncTime: activeSyncTime,
      });
      return NextResponse.json(syncResult);
    }

    // 2. Fetch punch records from Access DB (TimeWatch or eSSL)
    let rawLogs: any[] = [];
    let deviceUsers: any[] = [];
    let sourceNote = '';
    let timeRegisterRecords: any[] = [];
    let shiftsList: any[] = [];

    if (source === 'essl-mdb' || source === 'mdb') {
      const trimmedMdbPath = typeof mdbPath === 'string' ? mdbPath.trim() : '';
      if (!trimmedMdbPath) {
        return NextResponse.json(
          { success: false, message: 'Database file path (.mdb) is required.' },
          { status: 400 }
        );
      }

      // The reader needs an explicit range; fall back to the current month.
      const today = new Date();
      const defaultFrom = toYMD(new Date(today.getFullYear(), today.getMonth(), 1));
      const defaultTo = toYMD(today);
      const effectiveMdbTo = normalizedTo
        ? (shiftYMD(normalizedTo, 1) <= todayYMD ? shiftYMD(normalizedTo, 1) : normalizedTo)
        : defaultTo;

      const result = await raceWithSyncAbort(
        readEsslMdbLogs(
          trimmedMdbPath,
          normalizedFrom || defaultFrom,
          effectiveMdbTo,
          esslDeviceIds,
          dbPassword
        ),
        syncController.signal
      );

      if (!result.success) {
        return NextResponse.json(
          { success: false, message: `Database read failed: ${result.message}` },
          { status: 500 }
        );
      }

      sourceNote = result.tablesRead.join(', ');
      rawLogs = result.logs.map((l) => ({
        deviceUserId: l.userId,
        uid: l.userId,
        recordTime: l.logDate.replace(' ', 'T'),
        inOut: l.inOut || '',
        deviceId: l.deviceId != null ? String(l.deviceId) : (esslDeviceIds || 'essl-mdb'),
        id: 0,
      }));

      if (result.timeRegister && result.timeRegister.length > 0) {
        timeRegisterRecords = result.timeRegister;
      }
      if (result.shifts && result.shifts.length > 0) {
        shiftsList = result.shifts;
      }

      if (result.users && result.users.length > 0) {
        deviceUsers = result.users.map((u) => ({
          uid: u.userId,
          userId: u.userId,
          name: u.name,
        }));
      }
    } else {
      for (const dev of deviceList) {
        throwIfSyncAborted(syncController.signal);
        try {
          const commKey = Number(dev.commKey) || 0;
          const effectiveZkTo = normalizedTo
            ? (shiftYMD(normalizedTo, 1) <= todayYMD ? shiftYMD(normalizedTo, 1) : normalizedTo)
            : undefined;
          const result = await raceWithSyncAbort(
            fetchViaZkemkeeper(
              dev.ip,
              Number(dev.port),
              commKey,
              120000,
              clearDeviceLogs,
              false,
              {
                fromDate: normalizedFrom,
                toDate: effectiveZkTo,
              }
            ),
            syncController.signal
          );

          if (!result.success) {
            console.error(`[Biometric Sync] zkemkeeper fetch failed for ${dev.ip}:`, result.message);
            continue;
          }

          deviceUsers = deviceUsers.concat(
            result.users.map((u) => ({ uid: u.enrollNumber, userId: u.enrollNumber, name: u.name }))
          );

          rawLogs = rawLogs.concat(
            result.logs.map((l) => ({
              deviceUserId: l.enrollNumber,
              uid: l.enrollNumber,
              recordTime: l.recordTime.replace(' ', 'T'),
              deviceId: `${dev.ip}:${Number(dev.port) || 4370}`,
              id: 0,
            }))
          );
        } catch (err: any) {
          if (err instanceof SyncCancelledError || err?.name === 'SyncCancelledError') {
            throw err;
          }
          console.error(`[Biometric Sync] Failed to connect to ${dev.ip}:`, err?.message || err);
        }
      }
    }

    throwIfSyncAborted(syncController.signal);

    if (!rawLogs.length) {
      return NextResponse.json({
        success: true,
        message: (source === 'essl-mdb' || source === 'mdb')
          ? `No punches found in the database for the selected range${sourceNote ? ` (${sourceNote})` : ''}`
          : 'No attendance logs found on any device',
        stats: { totalOnDevice: 0, filtered: 0, synced: 0, skipped: 0 },
      });
    }

    // 3. Filter by date range if provided (including +1 day morning spillover for night shifts)
    const nextDayAfterTo = normalizedTo ? shiftYMD(normalizedTo, 1) : undefined;
    let filteredLogs = rawLogs;
    if (normalizedFrom || normalizedTo) {
      filteredLogs = rawLogs.filter((log: any) => {
        const dateStr = toYMD(log.recordTime);
        if (!dateStr) return false;
        if (normalizedFrom && dateStr < normalizedFrom) return false;
        if (nextDayAfterTo && dateStr > nextDayAfterTo) return false;
        return true;
      });
    }

    // 4. Build user ID to name mapping
    const userNameMap = new Map<string, string>();
    deviceUsers.forEach((u: any) => {
      userNameMap.set(String(u.uid), u.name || `User ${u.uid}`);
      if (u.userId) {
        userNameMap.set(String(u.userId), u.name || `User ${u.userId}`);
      }
    });

    // 5. Insert into database
    conn = await pool.getConnection();

    // Get employee mapping & explicit biometric user mappings (strictly scoped by company; never falls back to PK id)
    const [existingEmps] = await conn.query<any[]>(
      `SELECT e.id, e.pr_company_id, e.pr_employee_id, e.pr_employee_code, e.pr_date_of_joining, d.pr_department_name
       FROM pr_employee_master e
       LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
       WHERE e.pr_company_id = ? AND e.pr_is_active = 1`,
      [pr_company_id]
    );
    const [userMappings]: any = await conn
      .query<any[]>(
        `SELECT pr_company_id, pr_device_user_id, pr_employee_id, pr_device_serial
         FROM pr_biometric_user_mapping
         WHERE pr_company_id = ?`,
        [pr_company_id]
      )
      .catch(() => [[]]);
    const [companyShiftRows]: any = await conn
      .query<any[]>(
        `SELECT sa.pr_employee_id,
                DATE_FORMAT(sa.pr_from_date, '%Y-%m-%d') AS pr_from_date,
                DATE_FORMAT(sa.pr_to_date, '%Y-%m-%d') AS pr_to_date,
                s.pr_start_time, s.pr_end_time, s.pr_is_night_shift,
                s.pr_is_saturday_short_day, s.pr_short_days,
                s.pr_saturday_start_time, s.pr_saturday_end_time
         FROM pr_shift_assignment sa
         INNER JOIN pr_shift_master s ON sa.pr_shift_id = s.pr_shift_id
         INNER JOIN pr_employee_master e ON (sa.pr_employee_id = e.id OR sa.pr_employee_id = e.pr_employee_id)
         WHERE e.pr_company_id = ? AND sa.pr_is_active = 1 AND s.pr_is_active = 1
         ORDER BY sa.pr_from_date DESC`,
        [pr_company_id]
      )
      .catch(() => [[]]);
    const bioShiftsByEmpKey = new Map<string, any[]>();
    (companyShiftRows || []).forEach((sa: any) => {
      const k = String(sa.pr_employee_id);
      if (!bioShiftsByEmpKey.has(k)) bioShiftsByEmpKey.set(k, []);
      bioShiftsByEmpKey.get(k)!.push(sa);
    });

    const employees = existingEmps;
    const empDojMapping = new Map<number, string | null>();
    const empDeptMapping = new Map<number, string | null>();
    const empIdToAttKeyMap = new Map<string, number>();

    existingEmps.forEach((e: any) => {
      const hasBizId = e.pr_employee_id != null && Number(e.pr_employee_id) > 0;
      const attEmpId = hasBizId ? Number(e.pr_employee_id) : Number(e.id);

      empDojMapping.set(attEmpId, e.pr_date_of_joining ? toYMD(e.pr_date_of_joining) : null);
      empDeptMapping.set(attEmpId, e.pr_department_name || null);
      if (e.id != null && !empIdToAttKeyMap.has(String(e.id))) {
        empIdToAttKeyMap.set(String(e.id), attEmpId);
      }
      if (hasBizId) {
        const raw = String(e.pr_employee_id).trim();
        const numeric = raw.replace(/^0+/, '') || '0';
        empIdToAttKeyMap.set(raw, attEmpId);
        empIdToAttKeyMap.set(numeric, attEmpId);
      }
    });

    const employeeMatcher = createBiometricEmployeeMatcher({
      companyId: pr_company_id,
      employees: existingEmps,
      mappings: userMappings || [],
      requireActive: true,
    });

    const resolveEmployeeByDeviceId = (deviceUserId: string) => {
      const res = employeeMatcher.resolve(deviceUserId);
      return {
        emp: res.employee,
        attEmpId: res.attEmpId,
        reason: res.reason,
      };
    };

    // Group logs by employee+date for processing
    const biometricRows: any[][] = [];
    const uploadedDates = new Set<string>();
    const validEmpIds = new Set<string>();
    const biometricDatePairs = new Set<string>();
    const empMapping = new Map<string, number>();
    const reverseEmpMapping = new Map<number, string>();
    const spilloverPrevPairs = new Set<string>();
    const unmappedRecords: UnmappedPunchRecord[] = [];
    let skippedCount = 0;

    const getEmpShiftScheduleForDate = (matchedEmp: any, attEmpIdNum: number, dStr: string) => {
      const keys = new Set<string>([String(attEmpIdNum)]);
      if (matchedEmp?.id != null) keys.add(String(matchedEmp.id));
      if (matchedEmp?.pr_employee_id != null) keys.add(String(matchedEmp.pr_employee_id));
      for (const k of keys) {
        const found = (bioShiftsByEmpKey.get(k) || []).find(
          (sa) => (!sa.pr_from_date || sa.pr_from_date <= dStr) && (!sa.pr_to_date || dStr <= sa.pr_to_date)
        );
        if (found) return found;
      }
      return null;
    };

    for (const log of filteredLogs) {
      const recordTime = new Date(log.recordTime);
      if (isNaN(recordTime.getTime())) {
        skippedCount++;
        continue;
      }

      // deviceUserId is the user ID stored on the biometric device / eSSL DB
      const deviceUserId = String(log.deviceUserId || log.uid || '').trim();
      if (!deviceUserId) {
        skippedCount++;
        continue;
      }

      const dateStr = toYMD(recordTime);
      if (!dateStr) {
        skippedCount++;
        continue;
      }
      const timeStr = recordTime.toTimeString().split(' ')[0]; // HH:MM:SS
      const logTimeStr = `${dateStr} ${timeStr}`;

      const { emp: matchedEmp, attEmpId, reason } = resolveEmployeeByDeviceId(deviceUserId);
      const isAfterRequestedTo = Boolean(normalizedTo && dateStr > normalizedTo);

      if (!matchedEmp || attEmpId === null) {
        if (isAfterRequestedTo) continue;
        uploadedDates.add(dateStr);
        skippedCount++;
        unmappedRecords.push({
          deviceUserId,
          companyId: pr_company_id,
          deviceId: String(log.deviceId || (source === 'essl-mdb' || source === 'mdb' ? (mdbPath || 'essl-mdb') : (deviceList[0]?.ip || 'device'))),
          punchDate: dateStr,
          reason: reason || 'NO_MAPPING',
        });
        continue;
      }

      const logicalShift = resolveBiometricPunchLogicalShift({
        punchDate: dateStr,
        punchTime: timeStr,
        getShiftForDate: (d) => getEmpShiftScheduleForDate(matchedEmp, attEmpId, d),
      });

      if (isAfterRequestedTo && (!logicalShift.isSpilloverFromPrevNight || logicalShift.attendanceDate > normalizedTo!)) {
        continue;
      }

      if (!isAfterRequestedTo) {
        uploadedDates.add(dateStr);
      }
      if (logicalShift.isSpilloverFromPrevNight && (!normalizedFrom || logicalShift.attendanceDate < normalizedFrom)) {
        spilloverPrevPairs.add(`${attEmpId},${logicalShift.attendanceDate}`);
      }

      const resolvedBioEmpNum =
        Number.isSafeInteger(attEmpId) && attEmpId > 0 && attEmpId <= 2147483647
          ? attEmpId
          : null;
      if (resolvedBioEmpNum === null) {
        skippedCount++;
        unmappedRecords.push({
          deviceUserId,
          companyId: pr_company_id,
          deviceId: String(log.deviceId || source),
          punchDate: dateStr,
          reason: 'NO_MAPPING',
        });
        continue;
      }
      const resolvedBioEmpId = String(resolvedBioEmpNum);

      validEmpIds.add(deviceUserId);
      if (!isAfterRequestedTo) {
        biometricDatePairs.add(`${resolvedBioEmpNum}|${dateStr}`);
      }
      empMapping.set(deviceUserId, attEmpId);
      if (!reverseEmpMapping.has(attEmpId)) {
        reverseEmpMapping.set(attEmpId, resolvedBioEmpId);
      }

      const rawInOut = (log.inOut ?? '').toString().trim().toUpperCase();
      const directionTag =
        rawInOut === 'OUT' || rawInOut === 'O'
          ? 'OUT'
          : rawInOut === 'IN' || rawInOut === 'I'
            ? 'IN'
            : log.inOutMode === 1
              ? 'OUT'
              : log.inOutMode === 0
                ? 'IN'
                : 'AUTO';
      biometricRows.push([
        resolvedBioEmpNum,
        pr_company_id,
        logTimeStr,
        directionTag,
        log.verifyMode || 0,
        0,
        directionTag === 'OUT' ? 1 : directionTag === 'IN' ? 0 : 2,
      ]);
    }

    const stagedTempRows: Array<{
      employeeId: string;
      punchDate: string;
      punchTime: string;
      punchType: string | null;
      deviceId: string | null;
    }> = [];

    if (activeSyncTimingId && filteredLogs.length > 0) {
      try {
        for (const l of filteredLogs as any[]) {
          const rawTs = l.timestamp ?? l.recordTime ?? l.punchTime ?? '';
          let pDate = activeSyncDate;
          let pTime = '00:00:00';
          if (rawTs instanceof Date && !isNaN(rawTs.getTime())) {
            const pad = (n: number) => String(n).padStart(2, '0');
            pDate = `${rawTs.getFullYear()}-${pad(rawTs.getMonth() + 1)}-${pad(rawTs.getDate())}`;
            pTime = `${pad(rawTs.getHours())}:${pad(rawTs.getMinutes())}:${pad(rawTs.getSeconds())}`;
          } else {
            const ts = String(rawTs).trim();
            const m = ts.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})/);
            if (m) {
              pDate = m[1];
              pTime = m[2];
            }
          }
          stagedTempRows.push({
            employeeId: String(l.deviceUserId || l.userId || l.empCode || ''),
            punchDate: pDate,
            punchTime: pTime,
            punchType: l.direction || (l.state === 1 ? 'OUT' : l.state === 0 ? 'IN' : null),
            deviceId: l.deviceId ? String(l.deviceId) : (l.ip ? String(l.ip) : null),
          });
        }
        await stageTemporaryAttendance(
          activeSyncTimingId,
          activeSyncDate,
          activeSyncTime,
          syncCreatedBy,
          stagedTempRows
        );
      } catch (stageErr) {
        console.error('[Biometric Sync] Staging temp attendance warning:', stageErr);
      }
    }

    // 5.5 Generate date range early so we can process absent employees even if no punches
    const sortedDates = Array.from(uploadedDates).sort();
    const minDateStr = normalizedFrom || sortedDates[0];
    const maxDateStr = normalizedTo || sortedDates[sortedDates.length - 1];

    if (!minDateStr || !maxDateStr) {
      if (!biometricRows.length) {
        return NextResponse.json({
          success: true,
          message: 'No logs in selected date range',
          stats: { totalOnDevice: rawLogs.length, filtered: 0, synced: 0, skipped: skippedCount },
        });
      }
      return NextResponse.json({
        success: true,
        message: 'Sync completed, but no date range could be determined from logs',
        stats: { totalOnDevice: rawLogs.length, filtered: filteredLogs.length, synced: biometricRows.length, skipped: skippedCount },
      });
    }

    const allDatesInRange: string[] = [];
    const [y1, m1, day1] = minDateStr.split('-').map(Number);
    let dIter = new Date(y1, m1 - 1, day1);

    const [y2, m2, day2] = maxDateStr.split('-').map(Number);
    const dEnd = new Date(y2, m2 - 1, day2);

    while (dIter <= dEnd) {
      allDatesInRange.push(toYMD(dIter));
      dIter.setDate(dIter.getDate() + 1);
    }

    // 6. Clear existing biometric logs for these (employee, date) pairs
    const pairsArray = Array.from(biometricDatePairs);
    for (let i = 0; i < pairsArray.length; i += 100) {
      const chunk = pairsArray.slice(i, i + 100);
      const conditions = chunk
        .map(() => `(employee_id = ? AND date(log_time) = ?)`)
        .join(' OR ');
      const deleteParams: (string | number)[] = [pr_company_id];
      chunk.forEach((pair) => {
        const sepIdx = pair.lastIndexOf('|');
        const eid = Number(pair.slice(0, sepIdx));
        const date = pair.slice(sepIdx + 1);
        deleteParams.push(eid, date);
      });

      await conn.query(
        `DELETE FROM biometric_logs WHERE pr_company_id = ? AND (${conditions})`,
        deleteParams
      );
    }

    // 7. Insert biometric logs
    if (biometricRows.length) {
      for (let i = 0; i < biometricRows.length; i += 1000) {
        await conn.query(
          `INSERT IGNORE INTO biometric_logs
          (employee_id, pr_company_id, log_time, col1, col2, col3, col4)
          VALUES ?`,
          [biometricRows.slice(i, i + 1000)]
        );
      }
    }

    // 9. Generate date range
    // (Date range generation moved up to handle empty biometricRows case)
    const [companyHolidays] = await conn.query<any[]>(
      `SELECT pr_holiday_id, pr_company_id, pr_holiday_name,
              DATE_FORMAT(pr_holiday_date, '%Y-%m-%d') AS pr_holiday_date,
              pr_applicable_branch, pr_is_active
       FROM pr_holiday_master
       WHERE pr_company_id = ? AND pr_is_active = 1`,
      [pr_company_id]
    );
    await ensureCompanyAutoSundayCol(conn);
    await ensureCompanyAttendanceSettingsCols(conn);
    const [compSettings] = await conn.query<any[]>(
      `SELECT pr_auto_sunday_week_off,
              DATE_FORMAT(pr_auto_sunday_week_off_until, '%Y-%m-%d') AS pr_auto_sunday_week_off_until,
              pr_auto_sunday_week_off_history,
              pr_protect_manual_attendance_sync
       FROM pr_company_master WHERE pr_company_id = ? LIMIT 1`,
      [pr_company_id]
    );
    const autoSundayConfig = (compSettings[0] || null) as AutoSundayCompanyLike | null;
    const protectManualAttendance = Number(compSettings[0]?.pr_protect_manual_attendance_sync || 0) === 1;

    // 10. Create base attendance records (respecting company holidays and Sunday week-off)
    const baseAttendanceRows: any[][] = [];
    const masterDatePairsInRange = new Set<string>();
    const holidayPairUpdates: Array<{ masterId: number; date: string; status: string; detail: string }> = [];
    for (const emp of existingEmps) {
      const attEmpId = emp.pr_employee_id != null && Number(emp.pr_employee_id) > 0
        ? Number(emp.pr_employee_id)
        : Number(emp.id);
      const doj = empDojMapping.get(attEmpId);
      const deptName = empDeptMapping.get(attEmpId) || null;
      for (const d of allDatesInRange) {
        if (doj && d < doj) continue;
        masterDatePairsInRange.add(`${attEmpId},${d}`);

        const matchedHoliday = findApplicableHolidayForEmployee(
          companyHolidays as HolidayMasterLike[],
          d,
          deptName
        );
        const isSunday = new Date(`${d}T00:00:00`).getDay() === 0;
        let baseStatus = 'ABSENT';
        let baseDetail: string | null = null;
        if (matchedHoliday) {
          const holInfo = holidayStatusAndDetail(matchedHoliday.pr_holiday_name);
          baseStatus = holInfo.status;
          baseDetail = holInfo.detail;
          holidayPairUpdates.push({ masterId: attEmpId, date: d, status: baseStatus, detail: baseDetail });
        } else if (isSunday && isAutoSundayWeekOffForDate(autoSundayConfig, d)) {
          baseStatus = 'WEEK_OFF';
          baseDetail = 'Weekly Off (Sunday)';
          holidayPairUpdates.push({ masterId: attEmpId, date: d, status: baseStatus, detail: baseDetail });
        }

        baseAttendanceRows.push([
          attEmpId,
          pr_company_id,
          d,
          null,
          null,
          0,
          0,
          fullDayHours,
          baseStatus,
          baseDetail,
          'BIOMETRIC_SYNC',
        ]);
      }
    }

    const [preSyncAttRows] = await conn.query<any[]>(
      `SELECT pr_employee_id,
              DATE_FORMAT(pr_attendance_date, '%Y-%m-%d') AS d,
              pr_status,
              pr_attendance_detail,
              pr_created_by,
              pr_updated_by
       FROM pr_attendance
       WHERE pr_company_id = ? AND DATE(pr_attendance_date) BETWEEN ? AND ?`,
      [pr_company_id, minDateStr, maxDateStr]
    );
    const preSyncAttKeys = new Set<string>(
      (preSyncAttRows || []).map((r: any) => `${r.pr_employee_id}|${r.d}`)
    );

    // Protect Manual Entry, Group Entry, Manual Punch Edit, Manual OT Override, Leave, Holiday, Week-Off, and OD rows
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
    for (const row of preSyncAttRows || []) {
      const attKey = empIdToAttKeyMap.get(String(row.pr_employee_id)) ?? Number(row.pr_employee_id);
      if (!attKey || !row.d) continue;
      const stUpper = String(row.pr_status || '').toUpperCase().trim();
      const detailStr = String(row.pr_attendance_detail || '');
      const createdBy = String(row.pr_created_by || '').toUpperCase().trim();
      const updatedBy = String(row.pr_updated_by || '').toUpperCase().trim();

      const isManualRow =
        createdBy === 'MANUAL_ENTRY' ||
        createdBy === 'GROUP_ENTRY' ||
        createdBy === 'MANUAL_PUNCH_EDIT' ||
        updatedBy === 'MANUAL_ENTRY' ||
        updatedBy === 'GROUP_ENTRY' ||
        updatedBy === 'MANUAL_PUNCH_EDIT' ||
        detailStr.includes('Manual Entry') ||
        detailStr.includes('Group Entry') ||
        detailStr.includes('Manual Punch Edit') ||
        detailStr.includes('Manual OT Override');

      const isManualOrProtected =
        (protectManualAttendance && isManualRow) ||
        detailStr.includes('On Leave') ||
        !AUTO_OVERWRITABLE_STATUSES.has(stUpper);

      if (isManualOrProtected) {
        protectedEmpDateKeys.add(`${attKey},${row.d}`);
      }
    }

    if (baseAttendanceRows.length > 0) {
      await conn.query(
        `INSERT IGNORE INTO pr_attendance (
          pr_employee_id, pr_company_id, pr_attendance_date,
          pr_check_in, pr_check_out, pr_work_hours,
          pr_overtime_hours, pr_full_day_hours, pr_status, pr_attendance_detail, pr_created_by
        ) VALUES ?`,
        [baseAttendanceRows]
      );
    }

    // 11. Reset unprotected auto-sync records to ABSENT for coverage range
    const resettablePairs = Array.from(masterDatePairsInRange).filter((p) => !protectedEmpDateKeys.has(p));
    if (resettablePairs.length > 0) {
      const manualResetGuardSql = protectManualAttendance
        ? `AND COALESCE(UPPER(pr_created_by), '') NOT IN ('MANUAL_ENTRY', 'GROUP_ENTRY', 'MANUAL_PUNCH_EDIT')
           AND COALESCE(UPPER(pr_updated_by), '') NOT IN ('MANUAL_ENTRY', 'GROUP_ENTRY', 'MANUAL_PUNCH_EDIT')`
        : '';
      await conn.query(
        `UPDATE pr_attendance 
        SET 
          pr_status = 'ABSENT', 
          pr_check_in = NULL, 
          pr_check_out = NULL, 
          pr_work_hours = 0, 
          pr_overtime_hours = 0,
          pr_attendance_detail = NULL,
          pr_is_late = 0,
          pr_is_early_exit = 0,
          pr_permission_usage_count = NULL,
          pr_late_occurrence_count = NULL,
          pr_early_exit_occurrence_count = NULL,
          pr_penalty_days = 0,
          pr_penalty_reason = NULL,
          pr_pre_penalty_status = NULL,
          pr_pre_penalty_ot_hours = NULL
        WHERE CONCAT(pr_employee_id, ',', pr_attendance_date) IN (?)
        AND pr_company_id = ?
        AND pr_status IN ('PRESENT', 'ABSENT', 'HALF_DAY', 'MISSED_IN', 'MISSED_OUT', 'MISSING_IN', 'MISSING_OUT', 'MISSING', 'NOT_RECORDED')
        ${manualResetGuardSql}`,
        [resettablePairs, pr_company_id]
      );
    }

    // 12. Sync leaves (supporting both e.pr_employee_id and e.id references, without overwriting manual rows)
    const leaveTargetPairs = resettablePairs;
    if (leaveTargetPairs.length > 0) {
      await conn.query(
        `UPDATE pr_attendance
        SET pr_status = (
          SELECT COALESCE(LA.pr_leave_category, 'Leave')
          FROM pr_leave_allocation LA
          LEFT JOIN pr_employee_master _e ON ${sqlEmployeeJoinOn('pr_attendance', '_e', { preference: 'business_first' })}
          WHERE (LA.pr_employee_id = pr_attendance.pr_employee_id OR (_e.id IS NOT NULL AND LA.pr_employee_id = _e.id))
            AND (LA.pr_company_id = pr_attendance.pr_company_id OR LA.pr_company_id IS NULL)
            AND pr_attendance.pr_attendance_date BETWEEN LA.pr_from_date AND LA.pr_to_date
            AND LA.pr_is_active = 1
          LIMIT 1
        )
        WHERE pr_company_id = ?
        AND CONCAT(pr_employee_id, ',', pr_attendance_date) IN (
          SELECT * FROM (
            SELECT CONCAT(A.pr_employee_id, ',', A.pr_attendance_date)
            FROM pr_attendance A
            LEFT JOIN pr_employee_master _e ON ${sqlEmployeeJoinOn('A', '_e', { preference: 'business_first' })}
            JOIN pr_leave_allocation LA ON (LA.pr_employee_id = A.pr_employee_id OR (_e.id IS NOT NULL AND LA.pr_employee_id = _e.id))
            WHERE A.pr_company_id = ?
            AND (LA.pr_company_id = A.pr_company_id OR LA.pr_company_id IS NULL)
            AND A.pr_attendance_date BETWEEN LA.pr_from_date AND LA.pr_to_date
            AND LA.pr_is_active = 1
            AND CONCAT(A.pr_employee_id, ',', A.pr_attendance_date) IN (?)
          ) AS temp
        )`,
        [pr_company_id, pr_company_id, leaveTargetPairs]
      );

      await conn.query(
        `UPDATE pr_attendance
        SET pr_status = (
          SELECT COALESCE(LTM.pr_leave_name, 'Leave')
          FROM pr_leave_request LR
          JOIN pr_leave_type_master LTM ON LR.pr_leave_type_id = LTM.pr_leave_type_id
          LEFT JOIN pr_employee_master _e ON ${sqlEmployeeJoinOn('pr_attendance', '_e', { preference: 'business_first' })}
          WHERE (LR.pr_employee_id = pr_attendance.pr_employee_id OR (_e.id IS NOT NULL AND LR.pr_employee_id = _e.id))
            AND (LR.pr_company_id = pr_attendance.pr_company_id OR LR.pr_company_id IS NULL)
            AND pr_attendance.pr_attendance_date BETWEEN LR.pr_from_date AND LR.pr_to_date
            AND LR.pr_status = 'APPROVED'
          LIMIT 1
        )
        WHERE pr_company_id = ?
        AND CONCAT(pr_employee_id, ',', pr_attendance_date) IN (
          SELECT * FROM (
            SELECT CONCAT(A.pr_employee_id, ',', A.pr_attendance_date)
            FROM pr_attendance A
            LEFT JOIN pr_employee_master _e ON ${sqlEmployeeJoinOn('A', '_e', { preference: 'business_first' })}
            JOIN pr_leave_request LR ON (LR.pr_employee_id = A.pr_employee_id OR (_e.id IS NOT NULL AND LR.pr_employee_id = _e.id))
            WHERE A.pr_company_id = ?
            AND (LR.pr_company_id = A.pr_company_id OR LR.pr_company_id IS NULL)
            AND A.pr_attendance_date BETWEEN LR.pr_from_date AND LR.pr_to_date
            AND LR.pr_status = 'APPROVED'
            AND CONCAT(A.pr_employee_id, ',', A.pr_attendance_date) IN (?)
          ) AS temp
        )`,
        [pr_company_id, pr_company_id, leaveTargetPairs]
      );
    }

    // 12b. Sync company holidays & week-offs for empty-punch non-leave rows in range
    if (holidayPairUpdates.length > 0) {
      const groupedHolidays = new Map<string, { status: string; detail: string; pairs: string[] }>();
      for (const hUpd of holidayPairUpdates) {
        const pairKey = `${hUpd.masterId},${hUpd.date}`;
        if (protectedEmpDateKeys.has(pairKey)) continue;
        const gKey = `${hUpd.status}||${hUpd.detail}`;
        if (!groupedHolidays.has(gKey)) {
          groupedHolidays.set(gKey, { status: hUpd.status, detail: hUpd.detail, pairs: [] });
        }
        groupedHolidays.get(gKey)!.pairs.push(pairKey);
      }
      for (const grp of groupedHolidays.values()) {
        if (grp.pairs.length === 0) continue;
        await conn.query(
          `UPDATE pr_attendance
           SET pr_status = ?, pr_attendance_detail = ?
           WHERE CONCAT(pr_employee_id, ',', pr_attendance_date) IN (?)
             AND pr_company_id = ?
             AND pr_status IN ('ABSENT', 'MISSING', 'NOT_RECORDED', 'HOLIDAY', 'WEEK_OFF')
             AND (pr_check_in IS NULL OR pr_check_in = '' OR pr_check_in = '00:00:00')
             AND (pr_check_out IS NULL OR pr_check_out = '' OR pr_check_out = '00:00:00')`,
          [grp.status, grp.detail, grp.pairs, pr_company_id]
        );
      }
    }

    // Import shift, penalty, and OT helpers once for both TimeWatch and raw biometric validation
    const {
      getEmployeeShiftForDate,
      determineAttendanceStatus,
      calculateWorkHours,
      calculateActualWorkFromBiometricLogs,
      calculateOvertimeHoursAfterShiftEnd,
      generateAttendanceDetail,
      getApprovedPermission,
      getApprovedLeave,
      countMonthlyPermissionUsage,
      timeToMinutes,
      formatHoursToHM,
    } = await import('@/lib/shift-attendance');
    const {
      ensurePenaltySchema,
      recalculateEmployeesFromEarliestDates,
    } = await import('@/lib/late-penalty-service');
    const { getOvertimeRules } = await import('@/lib/db-payroll');
    const { calculateCentralizedOvertime } = await import('@/lib/centralized-ot-calculator');

    // 13. Update with actual punch data from biometric logs or TimeWatch tblTimeRegister
    if (timeRegisterRecords && timeRegisterRecords.length > 0) {
      const [twPenaltyRules] = await conn.query<any[]>(
        'SELECT pr_permission_exceeded_action, pr_permission_penalty_days FROM pr_late_penalty_rules WHERE pr_company_id = ? AND pr_is_active = 1 LIMIT 1',
        [pr_company_id]
      );
      const twHasPenaltyRules = twPenaltyRules.length > 0;
      const twPermissionAction = twPenaltyRules[0]?.pr_permission_exceeded_action ?? 'LATE_ONLY';
      const twPenaltyDays = Number(twPenaltyRules[0]?.pr_permission_penalty_days ?? 0);

      // Build lookup of raw punches by employeeId and date
      const punchesByUserDate = new Map<string, Array<{ time: string; direction: string }>>();
      for (const log of filteredLogs) {
        const devUserId = String(log.deviceUserId || log.uid || '').trim();
        const normalizedDevId = devUserId.replace(/^0+/, '') || devUserId;
        const rDate = toYMD(log.recordTime);
        const rTime = new Date(log.recordTime).toTimeString().split(' ')[0];
        const key = `${normalizedDevId},${rDate}`;
        if (!punchesByUserDate.has(key)) punchesByUserDate.set(key, []);
        punchesByUserDate.get(key)!.push({
          time: rTime,
          direction: log.inOut === 'I' ? 'IN' : log.inOut === 'O' ? 'OUT' : 'IN_OUT',
        });
      }

      const timewatchAttendanceRows: any[][] = [];
      const timewatchRecalcEntries: Array<{ employeeId: number | string; date: string }> = [];

      for (const reg of timeRegisterRecords) {
        if (normalizedFrom && reg.date < normalizedFrom) continue;
        if (normalizedTo && reg.date > normalizedTo) continue;
        const rawUserId = String(reg.userId || '').trim();
        const normalizedUserId = rawUserId.replace(/^0+/, '') || rawUserId;
        const { attEmpId: masterId, reason } = resolveEmployeeByDeviceId(rawUserId);

        if (!masterId) {
          if (rawUserId) {
            unmappedRecords.push({
              deviceUserId: rawUserId,
              companyId: pr_company_id,
              deviceId: String(mdbPath || esslDeviceIds || source || 'timewatch'),
              punchDate: String(reg.date || ''),
              reason: reason || 'NO_MAPPING',
            });
          }
          continue;
        }
        empMapping.set(rawUserId, masterId);
        if (protectedEmpDateKeys.has(`${masterId},${reg.date}`)) continue;

        const doj = empDojMapping.get(masterId);
        if (doj && reg.date < doj) continue;

        let checkInTime: string | null = null;
        let checkOutTime: string | null = null;
        if (reg.checkIn) {
          const parts = String(reg.checkIn).trim().split(' ');
          checkInTime = parts[1] || parts[0];
          if (checkInTime && checkInTime.split(':').length === 2) checkInTime += ':00';
        }
        if (reg.checkOut) {
          const parts = String(reg.checkOut).trim().split(' ');
          checkOutTime = parts[1] || parts[0];
          if (checkOutTime && checkOutTime.split(':').length === 2) checkOutTime += ':00';
        }

        const workHours = Number(reg.hoursWorked) || 0;
        let otHours = Number(reg.otHours) || 0;
        if (otHours === 0 && workHours > fullDayHours) {
          otHours = Math.round((workHours - fullDayHours) * 100) / 100;
        }

        const rawStatus = (reg.status || '').trim().toUpperCase();
        const hasTimeWatchPunch = Boolean(checkInTime || checkOutTime);
        const matchedHoliday = findApplicableHolidayForEmployee(
          companyHolidays as HolidayMasterLike[],
          reg.date,
          empDeptMapping.get(masterId) || null
        );
        const isSunday = new Date(`${reg.date}T00:00:00`).getDay() === 0;
        let status = 'ABSENT';
        let holidayOverrideDetail: string | null = null;

        if (rawStatus === 'P' || rawStatus === 'PRESENT') {
          status = 'PRESENT';
        } else if (rawStatus === 'H' || rawStatus === 'HOL' || rawStatus === 'HOLIDAY') {
          if (hasTimeWatchPunch) {
            if (workHours >= fullDayHours) status = 'PRESENT';
            else if (workHours >= fullDayHours / 2) status = 'HALF_DAY';
            else status = 'PRESENT';
          } else {
            status = 'HOLIDAY';
            holidayOverrideDetail = matchedHoliday
              ? holidayStatusAndDetail(matchedHoliday.pr_holiday_name).detail
              : 'TimeWatch: Holiday';
          }
        } else if (rawStatus === 'WO' || rawStatus === 'WEEK_OFF' || rawStatus === 'WEEKOFF') {
          status = 'WEEK_OFF';
        } else if (rawStatus === 'HL' || rawStatus === 'HD' || reg.presentValue === 0.5) {
          status = 'HALF_DAY';
        } else if (rawStatus === 'MIS' || rawStatus === 'A' || rawStatus === 'ABSENT') {
          status = 'ABSENT';
        } else {
          if (workHours >= fullDayHours) status = 'PRESENT';
          else if (workHours >= fullDayHours / 2) status = 'HALF_DAY';
          else status = 'ABSENT';
        }

        if (!hasTimeWatchPunch && status === 'ABSENT') {
          if (matchedHoliday) {
            const holInfo = holidayStatusAndDetail(matchedHoliday.pr_holiday_name);
            status = holInfo.status;
            holidayOverrideDetail = holInfo.detail;
          } else if (isSunday && isAutoSundayWeekOffForDate(autoSundayConfig, reg.date)) {
            status = 'WEEK_OFF';
            holidayOverrideDetail = 'Weekly Off (Sunday)';
          }
        }

        const isNight = !!reg.isNightShift || (checkInTime && checkOutTime && checkOutTime < checkInTime);

        const nextDateObj = new Date(reg.date);
        nextDateObj.setDate(nextDateObj.getDate() + 1);
        const nextDateStr = toYMD(nextDateObj);

        let attendanceDetail = '';
        if (holidayOverrideDetail) {
          attendanceDetail = holidayOverrideDetail;
        } else if (isNight) {
          attendanceDetail = `TimeWatch [Shift: ${reg.shift || 'Night'} (🌙 Night Shift)]: Entry: ${reg.date} ${checkInTime || '-'} -> Exit: ${nextDateStr} ${checkOutTime || '-'} (+1 Day) | Worked ${workHours}h${otHours > 0 ? ` | OT: ${otHours}h` : ''}`;
        } else if (checkInTime && checkOutTime) {
          attendanceDetail = `TimeWatch [Shift: ${reg.shift || 'Day'}]: In ${checkInTime} -> Out ${checkOutTime} | Worked ${workHours}h${otHours > 0 ? ` | OT: ${otHours}h` : ''}`;
        } else if (checkInTime && !checkOutTime) {
          attendanceDetail = `TimeWatch [Shift: ${reg.shift || 'Day'}]: Check-in only at ${checkInTime} (Missing check-out)`;
        } else if (!checkInTime && checkOutTime) {
          attendanceDetail = `TimeWatch [Shift: ${reg.shift || 'Day'}]: Check-out only at ${checkOutTime} (Missing check-in)`;
        } else {
          attendanceDetail = `TimeWatch: Absent (Shift: ${reg.shift || '-'})`;
        }

        // Evaluate Late / Early Exit flags so TimeWatch sync participates in Late Penalty Rules
        let isLate = false;
        let isEarlyExit = false;
        let twNotes = '';

        if (!holidayOverrideDetail && (status === 'PRESENT' || status === 'HALF_DAY') && (checkInTime || checkOutTime)) {
          const shift = await getEmployeeShiftForDate(masterId, reg.date);
          const permission = await getApprovedPermission(masterId, reg.date);
          const leave = await getApprovedLeave(masterId, reg.date);

          const permissionHours = permission
            ? getPermissionDurationHours(permission.pr_from_time, permission.pr_to_time)
            : 0;

          if (shift && checkInTime) {
            let leaveHours = 0;
            if (leave && (leave.pr_leave_duration === 'Morning Half' || leave.pr_leave_duration === 'Evening Half')) {
              leaveHours = fullDayHours / 2;
            }
            const statusResult = determineAttendanceStatus(
              checkInTime,
              checkOutTime,
              shift,
              fullDayHours,
              workHours + permissionHours + leaveHours,
              twPenaltyDays,
              reg.date,
              leave?.pr_leave_duration,
              leave?.pr_is_paid === 1
            );
            isLate = statusResult.isLate;
            isEarlyExit = statusResult.isEarlyExit;

            let twPermExceeded = false;
            if ((isLate || statusResult.isPenaltyLate) && checkInTime && permission) {
              const [permMaster] = await conn.query<any[]>(
                'SELECT pr_max_count_per_month FROM pr_permission_master WHERE pr_permission_id = ? AND pr_is_active = 1',
                [permission.pr_permission_category_id]
              );
              if (permMaster.length > 0 && permMaster[0].pr_max_count_per_month) {
                const maxCount = permMaster[0].pr_max_count_per_month;
                const currentUsageCount = await countMonthlyPermissionUsage(masterId, permission.pr_permission_category_id, reg.date);
                const totalUsage = currentUsageCount + 1;
                if (totalUsage > maxCount) {
                  twPermExceeded = true;
                  if (status === 'PRESENT') {
                    status = twPenaltyDays >= 1.0 ? 'ABSENT' : (twPenaltyDays > 0 ? 'HALF_DAY' : status);
                  } else if (status === 'HALF_DAY') {
                    status = 'ABSENT';
                  }
                  isLate = false;
                  twNotes += ` [${status} - Permission Limit Exceeded ${totalUsage}/${maxCount}]`;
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
                isLateOrPenalty: !twPermExceeded && (isLate || statusResult.isPenaltyLate),
                isEarlyOrPenalty: isEarlyExit || statusResult.isPenaltyEarly,
                strictBoundary: false,
              });
              if (!twPermExceeded && (isLate || statusResult.isPenaltyLate)) {
                if (waiver.lateWaived) {
                  isLate = false;
                  twNotes += ' [Late Waived]';
                } else {
                  twNotes += ' [LATE (Exceeded Permission)]';
                }
              }
              if (waiver.earlyWaived) {
                isEarlyExit = false;
                twNotes += ' [Early Exit Waived]';
              }
            }

            if (twHasPenaltyRules && twNotes.includes('LATE (Exceeded Permission)')) {
              if (twPermissionAction === 'HALF_DAY_PENALTY') {
                if (status === 'PRESENT') {
                  if (twPenaltyDays >= 1.0) status = 'ABSENT';
                  else if (twPenaltyDays > 0) status = 'HALF_DAY';
                } else if (status === 'HALF_DAY') {
                  status = 'ABSENT';
                }
                isLate = false;
                twNotes += ` [${status} - Count Skipped]`;
              } else if (twPermissionAction === 'NO_ACTION') {
                isLate = false;
                twNotes = twNotes.replace(' [LATE (Exceeded Permission)]', ' [Late Ignored by Rule]');
              }
            }
          } else if (!shift && twHasPenaltyRules && checkInTime && checkOutTime) {
            const targetHours = fullDayHours - permissionHours;
            if (workHours < targetHours) {
              isLate = true;
            }
          }
        }

        if (status === 'ABSENT' && !checkInTime) {
          isLate = false;
          isEarlyExit = false;
        }

        const finalTimeWatchDetail = twNotes ? `${attendanceDetail}${twNotes}` : attendanceDetail;

        // Collect punch records (keeping night shift next-morning punches with dayOffset = 1)
        const dayPunches = punchesByUserDate.get(`${normalizedUserId},${reg.date}`) || [];
        let allShiftPunches: Array<{ time: string; direction: string; dayOffset?: number }> = [...dayPunches];
        if (isNight) {
          const nextDateStr = shiftYMD(reg.date, 1);
          const nextDayPunches = punchesByUserDate.get(`${normalizedUserId},${nextDateStr}`) || [];
          const twShiftForCutoff = await getEmployeeShiftForDate(masterId, reg.date);
          const nightCutoffM = getShiftNightCutoffMinutes(
            twShiftForCutoff || (checkInTime && checkOutTime ? { pr_start_time: checkInTime, pr_end_time: checkOutTime, pr_is_night_shift: true } : { pr_is_night_shift: true })
          ) ?? 840;
          const sameDayEvening = allShiftPunches.filter((p) => shiftTimeToMinutes(p.time) >= nightCutoffM);
          const morningPunches = nextDayPunches
            .filter((p) => shiftTimeToMinutes(p.time) < nightCutoffM)
            .map((p) => ({ ...p, dayOffset: 1 }));
          allShiftPunches = (sameDayEvening.length > 0 ? sameDayEvening : allShiftPunches).concat(morningPunches);
        }
        const punchRecordsStr = allShiftPunches.length > 0 ? JSON.stringify(allShiftPunches) : null;

        timewatchAttendanceRows.push([
          masterId,
          pr_company_id,
          reg.date,
          checkInTime,
          checkOutTime,
          workHours,
          otHours,
          fullDayHours,
          status,
          finalTimeWatchDetail,
          punchRecordsStr,
          isLate ? 1 : 0,
          isEarlyExit ? 1 : 0,
          0,
          null,
          null,
          null,
          'TIMEWATCH_SYNC',
        ]);
        timewatchRecalcEntries.push({ employeeId: masterId, date: reg.date });
      }

      // High-speed bulk upsert for TimeWatch attendance records
      const effectiveTimewatchRows = protectManualAttendance
        ? timewatchAttendanceRows.filter((r) => !protectedEmpDateKeys.has(`${r[0]},${r[2]}`))
        : timewatchAttendanceRows;
      const effectiveTimewatchRecalcEntries = protectManualAttendance
        ? timewatchRecalcEntries.filter((e) => !protectedEmpDateKeys.has(`${e.employeeId},${e.date}`))
        : timewatchRecalcEntries;
      if (effectiveTimewatchRows.length > 0) {
        await conn.beginTransaction();
        await ensurePenaltySchema(conn);
        const CHUNK_SIZE = 500;
        for (let i = 0; i < effectiveTimewatchRows.length; i += CHUNK_SIZE) {
          const chunk = effectiveTimewatchRows.slice(i, i + CHUNK_SIZE);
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
              pr_check_in = COALESCE(VALUES(pr_check_in), pr_attendance.pr_check_in),
              pr_check_out = COALESCE(VALUES(pr_check_out), pr_attendance.pr_check_out),
              pr_work_hours = CASE
                WHEN pr_attendance.pr_status IN ('HOLIDAY', 'WEEK_OFF') AND VALUES(pr_check_in) IS NULL AND VALUES(pr_check_out) IS NULL AND VALUES(pr_status) = 'ABSENT' THEN pr_attendance.pr_work_hours
                ELSE VALUES(pr_work_hours)
              END,
              pr_overtime_hours = VALUES(pr_overtime_hours),
              pr_status = CASE
                WHEN pr_attendance.pr_status IN ('HOLIDAY', 'WEEK_OFF') AND VALUES(pr_check_in) IS NULL AND VALUES(pr_check_out) IS NULL AND VALUES(pr_status) = 'ABSENT' THEN pr_attendance.pr_status
                ELSE VALUES(pr_status)
              END,
              pr_attendance_detail = CASE
                WHEN pr_attendance.pr_status IN ('HOLIDAY', 'WEEK_OFF') AND VALUES(pr_check_in) IS NULL AND VALUES(pr_check_out) IS NULL AND VALUES(pr_status) = 'ABSENT' THEN pr_attendance.pr_attendance_detail
                ELSE VALUES(pr_attendance_detail)
              END,
              pr_punch_records = COALESCE(VALUES(pr_punch_records), pr_attendance.pr_punch_records),
              pr_is_late = CASE
                WHEN pr_attendance.pr_status IN ('HOLIDAY', 'WEEK_OFF') AND VALUES(pr_check_in) IS NULL AND VALUES(pr_check_out) IS NULL AND VALUES(pr_status) = 'ABSENT' THEN pr_attendance.pr_is_late
                ELSE VALUES(pr_is_late)
              END,
              pr_is_early_exit = CASE
                WHEN pr_attendance.pr_status IN ('HOLIDAY', 'WEEK_OFF') AND VALUES(pr_check_in) IS NULL AND VALUES(pr_check_out) IS NULL AND VALUES(pr_status) = 'ABSENT' THEN pr_attendance.pr_is_early_exit
                ELSE VALUES(pr_is_early_exit)
              END,
              pr_late_occurrence_count = NULL,
              pr_early_exit_occurrence_count = NULL,
              pr_penalty_days = 0,
              pr_penalty_reason = NULL,
              pr_pre_penalty_status = NULL,
              pr_pre_penalty_ot_hours = NULL,
              pr_updated_at = NOW(),
              pr_updated_by = 'TIMEWATCH_SYNC'`,
            [chunk]
          );
        }
        if (effectiveTimewatchRecalcEntries.length > 0) {
          await recalculateEmployeesFromEarliestDates({
            companyId: pr_company_id,
            entries: effectiveTimewatchRecalcEntries,
            conn,
          });
        }
        await conn.commit();
      }
    } else if (employees.length > 0) {
      const employeeIds = employees.map((e: any) => e.id);
      const rawManualGuardSql = protectManualAttendance
        ? `AND UPPER(COALESCE(existing_att.pr_created_by, '')) NOT IN ('MANUAL_ENTRY', 'GROUP_ENTRY', 'MANUAL_PUNCH_EDIT')
            AND UPPER(COALESCE(existing_att.pr_updated_by, '')) NOT IN ('MANUAL_ENTRY', 'GROUP_ENTRY', 'MANUAL_PUNCH_EDIT')
            AND COALESCE(existing_att.pr_attendance_detail, '') NOT LIKE '%Manual Entry%'
            AND COALESCE(existing_att.pr_attendance_detail, '') NOT LIKE '%Group Entry%'
            AND COALESCE(existing_att.pr_attendance_detail, '') NOT LIKE '%Manual Punch Edit%'
            AND COALESCE(existing_att.pr_attendance_detail, '') NOT LIKE '%Manual OT Override%'`
        : '';
      await conn.query(
        `INSERT IGNORE INTO pr_attendance (
          pr_employee_id, pr_company_id, pr_attendance_date,
          pr_check_in, pr_check_out, pr_work_hours,
          pr_overtime_hours, pr_full_day_hours, pr_status,
          pr_attendance_detail,
          pr_punch_records,
          pr_created_at, pr_created_by
        )
        SELECT
          COALESCE(NULLIF(e.pr_employee_id, 0), e.id),
          b.pr_company_id,
          date(b.log_time),
          CASE
            WHEN SUM(CASE WHEN UPPER(COALESCE(b.col1, '')) = 'AUTO' THEN 1 ELSE 0 END) = COUNT(*)
              THEN time(min(b.log_time))
            ELSE time(min(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('IN', 'I') OR COALESCE(b.col4, '') = '0' THEN b.log_time ELSE NULL END))
          END,
          CASE
            WHEN SUM(CASE WHEN UPPER(COALESCE(b.col1, '')) = 'AUTO' THEN 1 ELSE 0 END) = COUNT(*)
              THEN CASE
                WHEN COUNT(*) >= 2 AND TIMESTAMPDIFF(SECOND, MIN(b.log_time), MAX(b.log_time)) >= 300
                  THEN time(max(b.log_time))
                ELSE NULL
              END
            WHEN SUM(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1' THEN 1 ELSE 0 END) > 0
              THEN time(max(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1' THEN b.log_time ELSE NULL END))
            ELSE NULL
          END,
          ROUND(
            CASE
              WHEN SUM(CASE WHEN UPPER(COALESCE(b.col1, '')) = 'AUTO' THEN 1 ELSE 0 END) = COUNT(*)
                THEN CASE
                  WHEN COUNT(*) >= 2 AND TIMESTAMPDIFF(SECOND, MIN(b.log_time), MAX(b.log_time)) >= 300
                    THEN TIMESTAMPDIFF(SECOND, MIN(b.log_time), MAX(b.log_time)) / 3600
                  ELSE 0
                END
              WHEN MIN(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('IN', 'I') OR COALESCE(b.col4, '') = '0' THEN b.log_time ELSE NULL END) IS NOT NULL
                AND MAX(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1' THEN b.log_time ELSE NULL END) IS NOT NULL
                AND MAX(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1' THEN b.log_time ELSE NULL END) > MIN(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('IN', 'I') OR COALESCE(b.col4, '') = '0' THEN b.log_time ELSE NULL END)
                THEN TIMESTAMPDIFF(SECOND, MIN(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('IN', 'I') OR COALESCE(b.col4, '') = '0' THEN b.log_time ELSE NULL END), MAX(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1' THEN b.log_time ELSE NULL END)) / 3600
              ELSE 0
            END,
            2
          ),
          /* Fail-safe OT calculation: work_hours - full_day_hours when PRESENT */
          0,
          ${fullDayHours},
          
          /* Dynamic status calculation for first pass */
          CASE 
            WHEN SUM(CASE WHEN UPPER(COALESCE(b.col1, '')) = 'AUTO' THEN 1 ELSE 0 END) = COUNT(*) THEN
              CASE
                WHEN COUNT(*) < 2 OR TIMESTAMPDIFF(SECOND, MIN(b.log_time), MAX(b.log_time)) < 300 THEN IF(date(MIN(b.log_time)) < CURRENT_DATE, 'ABSENT', 'PRESENT')
                WHEN (TIMESTAMPDIFF(SECOND, MIN(b.log_time), MAX(b.log_time)) / 3600) >= ${fullDayHours} THEN 'PRESENT'
                WHEN (TIMESTAMPDIFF(SECOND, MIN(b.log_time), MAX(b.log_time)) / 3600) >= (${fullDayHours} / 2) THEN 'HALF_DAY'
                ELSE 'ABSENT'
              END
            WHEN MIN(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('IN', 'I') OR COALESCE(b.col4, '') = '0' THEN b.log_time ELSE NULL END) IS NULL THEN 'ABSENT'          
            WHEN COUNT(*) < 2 THEN IF(date(MIN(b.log_time)) < CURRENT_DATE, 'ABSENT', 'PRESENT')
            WHEN MAX(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1' THEN b.log_time ELSE NULL END) IS NULL THEN IF(date(MIN(b.log_time)) < CURRENT_DATE, 'ABSENT', 'PRESENT')
            WHEN (TIMESTAMPDIFF(SECOND, MIN(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('IN', 'I') OR COALESCE(b.col4, '') = '0' THEN b.log_time ELSE NULL END), MAX(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1' THEN b.log_time ELSE NULL END)) / 3600) >= ${fullDayHours} THEN 'PRESENT'
            WHEN (TIMESTAMPDIFF(SECOND, MIN(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('IN', 'I') OR COALESCE(b.col4, '') = '0' THEN b.log_time ELSE NULL END), MAX(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1' THEN b.log_time ELSE NULL END)) / 3600) >= (${fullDayHours} / 2) THEN 'HALF_DAY'           
            ELSE 'ABSENT'
          END,

          /* Fail-safe attendance detail */
          CASE 
            WHEN SUM(CASE WHEN UPPER(COALESCE(b.col1, '')) = 'AUTO' THEN 1 ELSE 0 END) = COUNT(*) THEN
              CASE
                WHEN COUNT(*) < 2 OR TIMESTAMPDIFF(SECOND, MIN(b.log_time), MAX(b.log_time)) < 300 THEN 'Check-in only, no check-out'
                ELSE 'First-pass biometric sync'
              END
            WHEN MIN(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('IN', 'I') OR COALESCE(b.col4, '') = '0' THEN b.log_time ELSE NULL END) IS NULL THEN 'Missed Check-In (OUT punch only)'
            WHEN COUNT(*) < 2 THEN 'Check-in only, no check-out'
            ELSE 'First-pass biometric sync'
          END,

          /* Punch records from biometric logs */
          GROUP_CONCAT(
            CONCAT(
              TIME(b.log_time),
              CASE
                WHEN UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1' THEN ' (OUT)'
                WHEN UPPER(COALESCE(b.col1, '')) IN ('IN', 'I') THEN ' (IN)'
                ELSE ''
              END
            )
            ORDER BY b.log_time ASC SEPARATOR ', '
          ),

          NOW(),
          'BIOMETRIC_SYNC'
        FROM biometric_logs b
        JOIN pr_employee_master e ON (
          b.employee_id = e.pr_employee_id 
          OR TRIM(LEADING '0' FROM b.employee_id) = TRIM(LEADING '0' FROM e.pr_employee_id)
        ) AND b.pr_company_id = e.pr_company_id
          AND e.pr_employee_id IS NOT NULL
          AND e.pr_employee_id > 0
        LEFT JOIN pr_attendance existing_att
          ON existing_att.pr_company_id = b.pr_company_id
         AND existing_att.pr_employee_id = COALESCE(NULLIF(e.pr_employee_id, 0), e.id)
         AND existing_att.pr_attendance_date = date(b.log_time)
        WHERE e.id IN (?) AND date(b.log_time) BETWEEN ? AND ? AND b.pr_company_id = ?
        AND (e.pr_date_of_joining IS NULL OR date(b.log_time) >= date(e.pr_date_of_joining))
        AND (
          existing_att.pr_attendance_id IS NULL
          OR (
            UPPER(COALESCE(existing_att.pr_status, '')) IN ('', 'PRESENT', 'ABSENT', 'HALF_DAY', 'MISSED_IN', 'MISSED_OUT', 'MISSING_IN', 'MISSING_OUT', 'MISSING', 'NOT_RECORDED')
            ${rawManualGuardSql}
            AND COALESCE(existing_att.pr_attendance_detail, '') NOT LIKE '%On Leave%'
          )
        )
        GROUP BY COALESCE(NULLIF(e.pr_employee_id, 0), e.id), b.pr_company_id, date(b.log_time)
        ON DUPLICATE KEY UPDATE
          pr_check_in = VALUES(pr_check_in),
          pr_check_out = VALUES(pr_check_out),
          pr_work_hours = VALUES(pr_work_hours),
          pr_overtime_hours = VALUES(pr_overtime_hours),
          pr_status = VALUES(pr_status),
          pr_attendance_detail = VALUES(pr_attendance_detail),
          pr_punch_records = VALUES(pr_punch_records),
          pr_updated_at = NOW(),
          pr_updated_by = 'BIOMETRIC_SYNC'`,
        [employeeIds, minDateStr, maxDateStr, pr_company_id]
      );
    }

    // 14. Run shift-based validation (only when raw biometric calculation was used without pre-computed TimeRegister)
    const step14TargetPairs = new Set<string>(masterDatePairsInRange);
    for (const spPair of spilloverPrevPairs) {
      step14TargetPairs.add(spPair);
    }
    if (timeRegisterRecords.length === 0 && step14TargetPairs.size > 0) {
      await conn.beginTransaction();
      await ensurePenaltySchema(conn);
      const bioRecalcEntries: Array<{ employeeId: number | string; date: string }> = [];

      const [attendanceRecords] = await conn.query<any[]>(
        `SELECT 
          pr_attendance_id, pr_employee_id, pr_attendance_date,
          pr_check_in, pr_check_out, pr_work_hours, pr_full_day_hours, pr_status,
          pr_created_by, pr_updated_by, pr_attendance_detail
        FROM pr_attendance
        WHERE CONCAT(pr_employee_id, ',', pr_attendance_date) IN (?)
        AND pr_company_id = ?
        ORDER BY pr_attendance_date ASC, pr_employee_id ASC`,
        [Array.from(step14TargetPairs), pr_company_id]
      );

      // Fetch penalty rules (Shift Master Grace only; no rule grace)
      const [penaltyRules] = await conn.query<any[]>(
        'SELECT pr_permission_exceeded_action, pr_permission_penalty_days FROM pr_late_penalty_rules WHERE pr_company_id = ? AND pr_is_active = 1 LIMIT 1',
        [pr_company_id]
      );
      const hasPenaltyRules = penaltyRules.length > 0;
      const globalPermissionAction = penaltyRules[0]?.pr_permission_exceeded_action ?? 'LATE_ONLY';
      const globalPenaltyDays = Number(penaltyRules[0]?.pr_permission_penalty_days ?? 0);

      // Processing loop continues in chunks of 50 to keep transactions small and fast
      let chunkCount = 0;
      let step14Errors: string[] = [];

      for (const record of attendanceRecords) {
        throwIfSyncAborted(syncController.signal);
        try {
          chunkCount++;
          if (chunkCount % 50 === 0) {
            await conn.commit();
            await conn.beginTransaction();
          }

          let attendanceDate: string;
          if (record.pr_attendance_date instanceof Date) {
            attendanceDate = toYMD(record.pr_attendance_date);
          } else {
            attendanceDate = String(record.pr_attendance_date).split('T')[0].split(' ')[0];
          }

          const recStUpper = String(record.pr_status || '').toUpperCase().trim();
          if (protectedEmpDateKeys.has(`${record.pr_employee_id},${attendanceDate}`) || !AUTO_OVERWRITABLE_STATUSES.has(recStUpper)) {
            continue;
          }
          if (protectManualAttendance) {
            const cBy = String(record.pr_created_by || '').toUpperCase().trim();
            const uBy = String(record.pr_updated_by || '').toUpperCase().trim();
            const dStr = String(record.pr_attendance_detail || '');
            if (
              cBy === 'MANUAL_ENTRY' || cBy === 'GROUP_ENTRY' || cBy === 'MANUAL_PUNCH_EDIT' ||
              uBy === 'MANUAL_ENTRY' || uBy === 'GROUP_ENTRY' || uBy === 'MANUAL_PUNCH_EDIT' ||
              dStr.includes('Manual Entry') || dStr.includes('Group Entry') || dStr.includes('Manual Punch Edit') || dStr.includes('Manual OT Override')
            ) {
              continue;
            }
          }

          let checkInTime: string | null = null;
          let checkOutTime: string | null = null;

          if (record.pr_check_in) {
            const checkIn = record.pr_check_in.toString();
            let rawIn = checkIn.includes(' ') ? checkIn.split(' ')[1] : checkIn;
            const parts = rawIn.split(':');
            if (parts.length === 2) rawIn = `${rawIn}:00`;
            if (rawIn !== '00:00:00') checkInTime = rawIn;
          }

          if (record.pr_check_out) {
            const checkOut = record.pr_check_out.toString();
            let rawOut = checkOut.includes(' ') ? checkOut.split(' ')[1] : checkOut;
            const parts = rawOut.split(':');
            if (parts.length === 2) rawOut = `${rawOut}:00`;
            if (rawOut !== '00:00:00') checkOutTime = rawOut;
          }

          if (!checkInTime && !checkOutTime) {
            continue;
          }

          const shift = await getEmployeeShiftForDate(record.pr_employee_id, attendanceDate);

          if (shift) {
            if (checkInTime && checkOutTime && checkInTime === checkOutTime) {
              checkOutTime = null;
            }

            let workHours = 0;
            let otHoursFromBiometric = 0;
            const biometricId = reverseEmpMapping.get(record.pr_employee_id) || String(record.pr_employee_id);
            let actualWorkData: any = null;

            if (biometricId && (checkInTime || checkOutTime)) {
              const otRules = await getOvertimeRules(pr_company_id, record.pr_employee_id, attendanceDate);
              const includePreShiftOt = otRules ? (otRules.pr_include_pre_shift_ot === 1) : false;

              actualWorkData = await calculateActualWorkFromBiometricLogs(
                biometricId, attendanceDate, pr_company_id, shift, includePreShiftOt
              );
              if (actualWorkData.sessionCount > 0) {
                workHours = actualWorkData.workHours;
                otHoursFromBiometric = actualWorkData.otHours;
                checkInTime = actualWorkData.firstIn || null;
                checkOutTime = actualWorkData.lastOut || null;
              } else if (actualWorkData.firstIn || actualWorkData.lastOut || actualWorkData.hadRawLogs) {
                workHours = 0;
                otHoursFromBiometric = 0;
                checkInTime = actualWorkData.firstIn || null;
                checkOutTime = actualWorkData.lastOut || null;
              } else if (checkInTime && checkOutTime) {
                workHours = calculateWorkHours(checkInTime, checkOutTime, shift);
              }
            } else if (checkInTime && checkOutTime) {
              workHours = calculateWorkHours(checkInTime, checkOutTime, shift);
            }

            const permission = await getApprovedPermission(record.pr_employee_id, attendanceDate);
            const permissionHours = permission
              ? getPermissionDurationHours(permission.pr_from_time, permission.pr_to_time)
              : 0;

            const leave = await getApprovedLeave(record.pr_employee_id, attendanceDate);
            let leaveHours = 0;
            if (leave && (leave.pr_leave_duration === 'Morning Half' || leave.pr_leave_duration === 'Evening Half')) {
              leaveHours = fullDayHours / 2;
            }

            const effectiveWorkHours = workHours + permissionHours + leaveHours;
            const statusResult = determineAttendanceStatus(
              checkInTime, checkOutTime, shift, fullDayHours, effectiveWorkHours, globalPenaltyDays, attendanceDate, leave?.pr_leave_duration, leave?.pr_is_paid === 1
            );

            let status = statusResult.status;
            let isLate = statusResult.isLate;
            let isEarlyExit = statusResult.isEarlyExit;
            let notes = '';

            let permissionUsageCount: string | null = null;
            let lateOccurrenceCount: string | null = null;
            let earlyExitOccurrenceCount: string | null = null;

            let permLimitExceeded = false;
            if ((isLate || statusResult.isPenaltyLate) && checkInTime && permission) {
              const [permMaster] = await conn.query<any[]>(
                'SELECT pr_max_count_per_month FROM pr_permission_master WHERE pr_permission_id = ? AND pr_is_active = 1',
                [permission.pr_permission_category_id]
              );

              if (permMaster.length > 0 && permMaster[0].pr_max_count_per_month) {
                const maxCount = permMaster[0].pr_max_count_per_month;
                const currentUsageCount = await countMonthlyPermissionUsage(record.pr_employee_id, permission.pr_permission_category_id, attendanceDate);
                const totalUsage = currentUsageCount + 1;
                permissionUsageCount = `${totalUsage}/${maxCount}`;

                if (totalUsage > maxCount) {
                  permLimitExceeded = true;
                  if (status === 'PRESENT') {
                    status = globalPenaltyDays >= 1.0 ? 'ABSENT' : (globalPenaltyDays > 0 ? 'HALF_DAY' : status);
                  } else if (status === 'HALF_DAY') {
                    status = 'ABSENT';
                  }
                  isLate = false;
                  notes += ` [${status} - Permission Limit Exceeded ${totalUsage}/${maxCount}]`;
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
                isLateOrPenalty: !permLimitExceeded && (isLate || statusResult.isPenaltyLate),
                isEarlyOrPenalty: isEarlyExit || statusResult.isPenaltyEarly,
                strictBoundary: false,
              });
              if (!permLimitExceeded && (isLate || statusResult.isPenaltyLate)) {
                if (waiver.lateWaived) {
                  isLate = false;
                  notes += ' [Late Waived]';
                } else {
                  notes += ' [LATE (Exceeded Permission)]';
                }
              } else if (!permLimitExceeded && (isLate || statusResult.isPenaltyLate)) {
                notes += ' [LATE]';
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
              const fullDayThresh = fullDayHours;
              const shiftDuration = getShiftDurationHours(shift);
              const target = shiftDuration > 0 ? shiftDuration : fullDayThresh;

              if (effectiveWorkHours >= target) status = 'PRESENT';
              else if (effectiveWorkHours >= target * 0.5) status = 'HALF_DAY';
              else status = 'ABSENT';

              notes = notes.replace(/ \[HALF_DAY - Exceeded Late Limit\]/g, '');
              notes = notes.replace(/ \[ABSENT - Exceeded Late Limit\]/g, '');
              notes = notes.replace(/ \[HALF_DAY - Exceeded Early Exit Limit\]/g, '');
              notes = notes.replace(/ \[ABSENT - Exceeded Early Exit Limit\]/g, '');
            }

            let finalStatus: string = status;
            if (hasPenaltyRules && notes.includes('LATE (Exceeded Permission)')) {
              if (globalPermissionAction === 'HALF_DAY_PENALTY') {
                if (status === 'PRESENT') {
                  if (globalPenaltyDays >= 1.0) finalStatus = 'ABSENT';
                  else if (globalPenaltyDays > 0) finalStatus = 'HALF_DAY';
                } else if (status === 'HALF_DAY') finalStatus = 'ABSENT';
                isLate = false;
                notes += ` [${finalStatus} - Count Skipped]`;
              } else if (globalPermissionAction === 'NO_ACTION') {
                isLate = false;
                notes = notes.replace('[LATE (Exceeded Permission)]', '[Late Ignored by Rule]');
              }
            }

            if (finalStatus === 'ABSENT' && !checkInTime) {
              isLate = false;
              isEarlyExit = false;
              lateOccurrenceCount = null;
              earlyExitOccurrenceCount = null;
              notes = notes.replace(/ \[LATE( [^\]]*)?\]/g, '');
              notes = notes.replace(/ \[EARLY EXIT( [^\]]*)?\]/g, '');
            }

            const full = fullDayHours;
            let overtimeHours = 0;
            let otMessage = '';

            if (finalStatus === 'PRESENT') {
              const otRulesShift = await getOvertimeRules(pr_company_id, record.pr_employee_id, attendanceDate);
              const includePreShiftOt = otRulesShift ? (otRulesShift.pr_include_pre_shift_ot === 1) : false;

              if (!otRulesShift || String(otRulesShift.pr_ot_applicable || 'YES').toUpperCase() === 'NO') {
                overtimeHours = 0;
              } else if (otHoursFromBiometric > 0) {
                overtimeHours = otHoursFromBiometric;
              } else if (checkOutTime) {
                const otRes = calculateCentralizedOvertime({
                  checkIn: checkInTime,
                  checkOut: checkOutTime,
                  workHours,
                  otEligible: true,
                  attendanceDate,
                  preShiftOtAllowed: includePreShiftOt,
                  fullDayHours: full,
                  shift: shift ? {
                    pr_start_time: shift.pr_start_time,
                    pr_end_time: shift.pr_end_time,
                    pr_grace_out_minutes: shift.pr_grace_out_minutes || 0,
                    pr_is_saturday_short_day: shift.pr_is_saturday_short_day,
                    pr_saturday_start_time: shift.pr_saturday_start_time,
                    pr_saturday_end_time: shift.pr_saturday_end_time,
                    pr_is_night_shift: shift.pr_is_night_shift,
                  } : null,
                  rules: otRulesShift
                });
                overtimeHours = otRes.roundedOtHours;
                if (otRes.otMessage && otRes.otMessage.includes('capped')) {
                  otMessage = ` | ${otRes.otMessage}`;
                }
              }
            }

            if (leave && (!leave.pr_leave_duration || leave.pr_leave_duration === 'Full Day')) {
              finalStatus = leave.pr_leave_name || 'LEAVE';
              isLate = false;
              isEarlyExit = false;
              lateOccurrenceCount = null;
              earlyExitOccurrenceCount = null;
            }

            const finalDetail = (leave && (!leave.pr_leave_duration || leave.pr_leave_duration === 'Full Day'))
              ? `On Leave: ${leave.pr_leave_name || 'Leave'}`
              : generateAttendanceDetail(
                  checkInTime, checkOutTime, shift, workHours, full,
                  finalStatus as 'PRESENT' | 'ABSENT' | 'HALF_DAY' | 'LEAVE',
                  isLate, isEarlyExit, leave?.pr_leave_duration, leave?.pr_leave_name
                );
            const attendanceDetail = (leave && (!leave.pr_leave_duration || leave.pr_leave_duration === 'Full Day'))
              ? finalDetail
              : `${finalDetail}${notes}${otMessage}`;

            await conn.query(
              `UPDATE pr_attendance SET
                pr_check_in = ?, pr_check_out = ?, pr_status = ?,
                pr_work_hours = ?, pr_overtime_hours = ?,
                pr_attendance_detail = ?, pr_is_late = ?, pr_is_early_exit = ?,
                pr_permission_usage_count = ?, pr_late_occurrence_count = ?, pr_early_exit_occurrence_count = ?,
                pr_penalty_days = 0, pr_penalty_reason = NULL, pr_pre_penalty_status = NULL, pr_pre_penalty_ot_hours = NULL,
                pr_updated_at = NOW(), pr_updated_by = 'BIOMETRIC_SYNC'
              WHERE pr_attendance_id = ?`,
              [
                checkInTime, checkOutTime, finalStatus,
                workHours, overtimeHours,
                attendanceDetail, isLate ? 1 : 0, isEarlyExit ? 1 : 0,
                permissionUsageCount, lateOccurrenceCount, earlyExitOccurrenceCount,
                record.pr_attendance_id,
              ]
            );
            bioRecalcEntries.push({ employeeId: record.pr_employee_id, date: attendanceDate });
          } else {
            // No shift assignment
            let status: string = 'ABSENT';
            let overtimeHours = 0;
            let workHours = parseFloat(record.pr_work_hours) || 0;

            const biometricIdNoShift = reverseEmpMapping.get(record.pr_employee_id) || String(record.pr_employee_id);
            if (biometricIdNoShift) {
              const actualWork = await calculateActualWorkFromBiometricLogs(biometricIdNoShift, attendanceDate, pr_company_id, null);
              if (actualWork.sessionCount > 0) {
                workHours = actualWork.workHours;
                checkInTime = actualWork.firstIn || null;
                checkOutTime = actualWork.lastOut || null;
              } else if (actualWork.firstIn || actualWork.lastOut || actualWork.hadRawLogs) {
                workHours = 0;
                checkInTime = actualWork.firstIn || null;
                checkOutTime = actualWork.lastOut || null;
              }
            }

            const hasCheckIn = !!checkInTime && checkInTime !== '00:00:00';
            const hasCheckOut = !!checkOutTime && checkOutTime !== '00:00:00' && checkOutTime !== checkInTime;
            const permission = await getApprovedPermission(record.pr_employee_id, attendanceDate);
            let permissionHours = 0;
            let fullDayTarget = Number(fullDayHours) || 0;
            let notes = '';

            if (permission) {
              permissionHours = getPermissionDurationHours(permission.pr_from_time, permission.pr_to_time);
              notes += ` [Permission: -${formatHoursToHM(permissionHours)}]`;
            }

            const effectiveWorkHours = workHours + permissionHours;
            if (hasCheckIn && hasCheckOut) {
              if (effectiveWorkHours >= fullDayTarget) {
                status = 'PRESENT';
                overtimeHours = Math.max(0, workHours - fullDayTarget);
              } else if (effectiveWorkHours >= (fullDayTarget / 2)) {
                status = 'HALF_DAY';
                notes += ' [HALF_DAY - Insufficient hours]';
              } else {
                status = 'ABSENT';
                notes += ' [ABSENT - Less than Half Day hours]';
              }
            } else if (hasCheckIn && !hasCheckOut) {
              const checkInStr = checkInTime || '';
              let rawIn = checkInStr.includes(' ') ? checkInStr.split(' ')[1] : checkInStr;
              const parts = rawIn.split(':');
              if (parts.length === 2) rawIn = `${rawIn}:00`;

              const now = new Date();
              const checkInDateTime = new Date(`${attendanceDate}T${rawIn || '00:00:00'}`);
              const diffHours = (now.getTime() - checkInDateTime.getTime()) / (1000 * 60 * 60);

              if (diffHours >= 24) {
                status = 'ABSENT';
              } else {
                status = 'PRESENT';
              }
              notes += ' [Missing Check-out]';
            } else if (!hasCheckIn && hasCheckOut) {
              status = 'ABSENT';

              notes += ' [Missing Check-in]';
            }

            let isLate = false;
            let lateOccurrenceCount: string | null = null;

            if (hasPenaltyRules) {
              if ((status === 'PRESENT' || status === 'HALF_DAY') && hasCheckOut && workHours < (fullDayTarget - permissionHours)) {
                isLate = true;
                notes += ' [LATE (Duration)]';
              }
            }

            let finalStatus: string = status;

            if (finalStatus === 'ABSENT') {
              isLate = false;
              lateOccurrenceCount = null;
              notes = notes.replace(/ \[LATE( [^\]]*)?\]/g, '');
            }

            let otMessageNoShift = '';
            if (finalStatus === 'PRESENT') {
              const otRules = await getOvertimeRules(pr_company_id, record.pr_employee_id, attendanceDate);
              if (otRules && String(otRules.pr_ot_applicable || 'YES').toUpperCase() !== 'NO') {
                const otRes = calculateCentralizedOvertime({
                  checkIn: checkInTime,
                  checkOut: checkOutTime,
                  workHours,
                  otEligible: true,
                  attendanceDate,
                  preShiftOtAllowed: otRules.pr_include_pre_shift_ot === 1,
                  fullDayHours: fullDayTarget,
                  rules: otRules
                });
                overtimeHours = otRes.roundedOtHours;
                if (otRes.otMessage && otRes.otMessage.includes('capped')) {
                  otMessageNoShift = ` | ${otRes.otMessage}`;
                }
              } else {
                overtimeHours = 0;
              }
            }

            const attendanceDetail = generateAttendanceDetail(checkInTime, checkOutTime, null, workHours, fullDayTarget, finalStatus as any, isLate, false) + notes + otMessageNoShift;

            await conn.query(
              `UPDATE pr_attendance SET 
                pr_check_in = ?, pr_check_out = ?, pr_status = ?,
                pr_work_hours = ?, pr_overtime_hours = ?,
                pr_attendance_detail = ?, pr_is_late = ?, pr_is_early_exit = 0,
                pr_late_occurrence_count = ?,
                pr_penalty_days = 0, pr_penalty_reason = NULL, pr_pre_penalty_status = NULL, pr_pre_penalty_ot_hours = NULL,
                pr_updated_at = NOW(), pr_updated_by = 'BIOMETRIC_SYNC'
              WHERE pr_attendance_id = ?`,
              [checkInTime, checkOutTime, finalStatus, workHours, overtimeHours, attendanceDetail, isLate ? 1 : 0, lateOccurrenceCount, record.pr_attendance_id]
            );
            bioRecalcEntries.push({ employeeId: record.pr_employee_id, date: attendanceDate });
          }
        } catch (recordError: any) {
          console.error(`[SYNC-STEP14-RECORD-ERROR] attendance_id=${record?.pr_attendance_id}:`, recordError?.message);
          step14Errors.push(`id=${record?.pr_attendance_id}: ${recordError?.message}`);
        }
      }
      if (bioRecalcEntries.length > 0) {
        await recalculateEmployeesFromEarliestDates({
          companyId: pr_company_id,
          entries: bioRecalcEntries,
          conn,
        });
      }
      await conn.commit();
    }

    try {
      const [postSyncAttRows] = await conn.query<any[]>(
        `SELECT *, DATE_FORMAT(pr_attendance_date, '%Y-%m-%d') AS d
         FROM pr_attendance
         WHERE pr_company_id = ? AND DATE(pr_attendance_date) BETWEEN ? AND ?`,
        [pr_company_id, minDateStr, maxDateStr]
      );
      const actorId = user?.userId ? String(user.userId) : (user?.username || 'BIOMETRIC_SYNC');
      const insertLogs: ActivityLogBatchItem[] = (postSyncAttRows || [])
        .filter((r: any) => !preSyncAttKeys.has(`${r.pr_employee_id}|${r.d}`))
        .map((r: any) => ({
          companyId: pr_company_id,
          moduleName: 'Biometric Sync',
          tableName: 'pr_attendance',
          recordId: r.pr_attendance_id,
          actionType: 'INSERT',
          oldData: null,
          newData: r,
          changedBy: actorId,
          employeeId: r.pr_employee_id,
          logTableName: 'pr_attendance_activity_logs'
        }));
      if (insertLogs.length > 0) {
        await logActivityBatch(insertLogs);
      }
    } catch (logErr) {
      console.error('[ActivityLogger] Failed to log biometric sync INSERTs:', logErr);
    }



    // Re-merge any Face App punches before building final summary so Biometric/TimeWatch sync never drops Face App punches
    try {
      const { syncFaceAttendance } = await import('@/lib/face-attendance-sync');
      await syncFaceAttendance({
        companyId: pr_company_id,
        fromDate: minDateStr,
        toDate: maxDateStr,
        forceReconcile: true,
      });
    } catch (faceErr: any) {
      console.warn('[Biometric Sync] Face attendance re-merge warning:', faceErr?.message);
    }

    // Build summary
    const matchedEmployees = empMapping.size;
    const syncedLogCount = biometricRows.length;
    const uniqueDates = allDatesInRange.length;

    // 16. Get final status for all employees for the summary
    const [finalAttendance] = await conn.query<any[]>(
      `SELECT e.id, COALESCE(${sqlEmployeeFullName('e')}, '') as name, 
                           COALESCE(a.pr_status, 'ABSENT') as status,
              a.pr_check_in as inTime, a.pr_check_out as outTime       
       FROM pr_employee_master e
       LEFT JOIN pr_attendance a ON ${sqlEmployeeJoinOn('a', 'e', { preference: 'business_first' })} AND a.pr_attendance_date = ?
       WHERE e.pr_company_id = ? AND e.pr_is_active = 1`,
      [maxDateStr, pr_company_id]
    );

    const syncDetails = finalAttendance.map(row => ({
      id: row.id,
      name: row.name.trim(),
      status: row.status,
      inTime: row.inTime,
      outTime: row.outTime
    }));

    const presentCount = finalAttendance.filter(row => ['PRESENT', 'HALF_DAY'].includes(row.status)).length;
    const absentCount = employees.length - presentCount;

    const unmappedSummary = summarizeUnmappedPunches(unmappedRecords);
    const finalMissingEmpIds = unmappedSummary.unmatchedIds;

    if (unmappedSummary.unmappedUsers.length > 0) {
      const logDetail = unmappedSummary.unmappedUsers
        .map(
          (u) =>
            `deviceUserId=${u.deviceUserId} companyId=${u.companyId} device=${u.deviceIds.join(',') || source} dates=[${u.punchDates.join(',')}] reason=${u.reason}`
        )
        .join(' ; ');
      await logDeviceEvent({
        companyId: pr_company_id,
        ip: (source === 'essl-mdb' || source === 'mdb') ? String(mdbPath || 'essl-mdb') : (deviceList[0]?.ip || null),
        port: (source === 'essl-mdb' || source === 'mdb') ? 0 : (Number(deviceList[0]?.port) || 4370),
        event: 'UNMAPPED_USER',
        status: 'INFO',
        createdBy: (user as any)?.username || 'SYSTEM',
        message: `UNMAPPED biometric users skipped: ${logDetail}`,
      });
    }

    const baseMessage = timeRegisterRecords.length > 0
      ? `TimeWatch sync completed: ${syncedLogCount} punch records saved, and ${timeRegisterRecords.length} shift attendance records (including Night Shifts) updated for ${matchedEmployees} employee(s) across ${uniqueDates} date(s).`
      : `Synced ${syncedLogCount} log(s) for ${matchedEmployees} employee(s) across ${uniqueDates} date(s)`;

    const res = NextResponse.json({
      success: true,
      message: unmappedSummary.warningMessage ? `${baseMessage} ⚠️ ${unmappedSummary.warningMessage}` : baseMessage,
      warning: unmappedSummary.warningMessage,
      stats: {
        totalFetched: rawLogs.length,
        totalOnDevice: rawLogs.length,
        filtered: filteredLogs.length,
        newInserted: syncedLogCount,
        synced: syncedLogCount,
        duplicatesSkipped: skippedCount,
        attendanceUpdated: syncedLogCount,
        totalEmployees: employees.length,
        presentEmployees: presentCount,
        absentEmployees: absentCount,
        unmatchedEmployees: finalMissingEmpIds.length,
        unmatchedIds: finalMissingEmpIds,
        unmappedUsers: unmappedSummary.unmappedUsers,
        skipped: skippedCount,
        dateRange: {
          from: minDateStr,
          to: maxDateStr,
        },
        syncDetails,
        deviceUsers: deviceUsers.map((u: any) => ({
          uid: u.uid,
          userId: u.userId,
          name: u.name,
        })),
      },
    });
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');

    await completeSyncTiming(activeSyncTimingId, 'COMPLETED');

    return res;
  } catch (error: any) {
    syncFinalStatus = 'FAILED';
    await completeSyncTiming(activeSyncTimingId, 'FAILED');
    if (conn) {
      try { await conn.rollback(); } catch (e) { /* ignore */ }
    }
    if (error instanceof SyncCancelledError || error?.name === 'SyncCancelledError' || syncController?.signal.aborted) {
      const res = NextResponse.json(
        {
          success: false,
          cancelled: true,
          message: 'Biometric sync was cancelled.',
        },
        { status: 200 }
      );
      res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.headers.set('Pragma', 'no-cache');
      res.headers.set('Expires', '0');
      return res;
    }
    console.error('[Biometric Sync] Sync failed:', error);
    const res = NextResponse.json(
      {
        success: false,
        message: `Sync failed: ${error?.message || 'Unknown error'}`,
      },
      { status: 500 }
    );
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
  } finally {
    await completeSyncTiming(activeSyncTimingId, syncFinalStatus);
    if (acquiredSyncCompanyId !== null && syncController) {
      releaseCompanySyncLock(acquiredSyncCompanyId, syncController);
    }
    if (conn) conn.release();
  }
}
