import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader, DBConnection, ensureCompanyAutoSundayCol, ensureCompanyAttendanceSettingsCols } from '@/lib/db';
import {
  isManualAttendanceRow,
  isCompanyManualAttendanceProtected,
  MANUAL_ATTENDANCE_ACTOR_SQL_LIST,
} from '@/lib/manual-attendance-protection';
import {
  getEmployeeShiftForDate,
  determineAttendanceStatus,
  calculateWorkHours,
  calculateActualWorkFromBiometricLogs,
  generateAttendanceDetail,
  getApprovedPermission,
  getApprovedLeave,
  countPreviousLateOccurrences,
  countPreviousEarlyExitOccurrences,
  countMonthlyPermissionUsage,
  evaluatePermissionWaiver,
  getPermissionDurationHours,
  getShiftNightCutoffMinutes,
  shiftYMD,
  timeToMinutes,
  formatHoursToHM
} from '@/lib/shift-attendance';
import { isDateMatchingShortDay } from '@/lib/shift-days';
import {
  ensurePenaltySchema,
  recalculateEmployeePenaltyTimeline,
  recalculateEmployeesFromEarliestDates,
  resolveCompanyPenaltyRuleTimeline,
} from '@/lib/late-penalty-service';
import {
  resolveEffectiveOvertimeRuleForDate,
  evaluateDailyAttendanceOvertime,
  OvertimeRuleRecord,
  CentralizedShiftPolicy,
} from '@/lib/centralized-ot-calculator';

import { verifyAuth, checkPermission } from '../utils/auth';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';
import { logActivityBatch, ActivityLogBatchItem } from '@/lib/activity-logger';
import {
  AutoSundayCompanyLike,
  findApplicableHolidayForEmployee,
  holidayStatusAndDetail,
  isAutoSundayWeekOffForDate,
  isSundayDateStr,
  normalizeHolidayDateStr,
  hasAttendancePunchTime,
  HolidayMasterLike,
} from '@/lib/holiday-utils';
import { buildManualPunchRecordsJson, normalizeDirectionalPunches, RawDirectionalPunch } from '@/lib/punch-normalization';
import { hasAttendancePenaltyDemotion } from '@/lib/late-penalty-calc';

export const dynamic = 'force-dynamic';

const toYMD = (d: any) => {
  if (!d) return '';
  const date = new Date(d);
  if (isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-CA');
};

interface EmployeeRow extends RowDataPacket {
  pr_employee_id: string | number;
}

interface CsvAttendanceRow {
  pr_employee_id: string | number;
  pr_attendance_date: string;
  pr_check_in: string;
  pr_check_out: string;
  pr_full_day_hours?: string | number;
}

interface CsvEmployeeMapRow extends RowDataPacket {
  id: number;
  pr_employee_id: string | number;
  pr_employee_code?: string | null;
}

const normalizeEmployeeLookupValue = (value: string | number | null | undefined) => {
  const raw = String(value ?? '').trim();
  if (!raw) return null;

  const upper = raw.toUpperCase();
  const numeric = raw.replace(/^0+/, '') || '0';

  return { raw, upper, numeric };
};

const calculateCsvWorkHours = (checkIn: string, checkOut: string) => {
  const [inHour = '0', inMinute = '0', inSecond = '0'] = checkIn.split(':');
  const [outHour = '0', outMinute = '0', outSecond = '0'] = checkOut.split(':');

  let inMinutes = Number(inHour) * 60 + Number(inMinute) + Number(inSecond) / 60;
  let outMinutes = Number(outHour) * 60 + Number(outMinute) + Number(outSecond) / 60;

  if (Number.isNaN(inMinutes) || Number.isNaN(outMinutes)) {
    return 0;
  }

  if (outMinutes < inMinutes) {
    outMinutes += 24 * 60;
  }

  return Number(((outMinutes - inMinutes) / 60).toFixed(2));
};

export async function POST(req: NextRequest) {
  // 🛡️ RBAC Check
  const { authenticated, user } = verifyAuth(req);
  if (!authenticated) {
    const res = NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
  }

  const clientTypeHeader = (req.headers.get('x-client-type') || '').toLowerCase();
  const userAgent = (req.headers.get('user-agent') || '').toLowerCase();
  const isMobileClient = clientTypeHeader === 'mobile' 
      || userAgent.includes('okhttp') 
      || userAgent.includes('expo') 
      || userAgent.includes('react-native')
      || (user?.role || '').toUpperCase() === 'EMPLOYEE';

  if (!isMobileClient) {
    const hasPermissionFlag = await checkPermission(user, 'ATTENDANCE', 'create');
    if (!hasPermissionFlag) {
      const res = NextResponse.json({ message: 'Permission Denied: Cannot perform attendance operations' }, { status: 403 });
      res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.headers.set('Pragma', 'no-cache');
      res.headers.set('Expires', '0');
      return res;
    }
  }

  let conn: DBConnection | null = null;

  try {
    const contentType = req.headers.get('content-type') || '';

    if (contentType.includes('application/json')) {
      const body = await req.json();
      const pr_company_id = Number(body?.pr_company_id);
      const data = Array.isArray(body?.data) ? (body.data as CsvAttendanceRow[]) : [];

      if (!pr_company_id) {
        return NextResponse.json({ message: 'Company is required' }, { status: 400 });
      }

      if (!data.length) {
        return NextResponse.json({ message: 'No CSV data provided' }, { status: 400 });
      }

      conn = await pool.getConnection();
      await conn.beginTransaction();

      const [employeeRows] = await conn.query<CsvEmployeeMapRow[]>(
        `SELECT id, pr_employee_id, pr_employee_code
         FROM pr_employee_master
         WHERE pr_company_id = ?`,
        [pr_company_id]
      );

      const employeeBusinessIdMap = new Map<string, any>();
      employeeRows.forEach((row: any) => {
        const empCode = row.pr_employee_id ?? row.id;
        employeeBusinessIdMap.set(String(row.id), empCode);
        const idLookup = normalizeEmployeeLookupValue(row.pr_employee_id);
        if (idLookup) {
          employeeBusinessIdMap.set(idLookup.raw, empCode);
          employeeBusinessIdMap.set(idLookup.upper, empCode);
          employeeBusinessIdMap.set(idLookup.numeric, empCode);
        }
        if (row.pr_employee_code) {
          const codeStr = String(row.pr_employee_code).trim();
          employeeBusinessIdMap.set(codeStr, empCode);
          employeeBusinessIdMap.set(codeStr.toUpperCase(), empCode);
        }
      });

      let importedCount = 0;
      let skippedCount = 0;
      const missingEmployees = new Set<string>();
      const pendingManualAttLogs: ActivityLogBatchItem[] = [];
      const protectManualJson = await isCompanyManualAttendanceProtected(conn, pr_company_id);
      const protectedJsonEmpDates = new Set<string>();
      if (protectManualJson) {
        const jsonDates = Array.from(new Set(
          data.map((r) => String(r?.pr_attendance_date ?? '').trim().split('T')[0].split(' ')[0]).filter(Boolean)
        ));
        if (jsonDates.length > 0) {
          const [existingManualRows] = await conn.query<RowDataPacket[]>(
            `SELECT pr_employee_id, DATE_FORMAT(pr_attendance_date, '%Y-%m-%d') AS d,
                    pr_created_by, pr_updated_by, pr_attendance_detail
             FROM pr_attendance
             WHERE pr_company_id = ? AND DATE(pr_attendance_date) IN (?)`,
            [pr_company_id, jsonDates]
          );
          for (const ex of existingManualRows || []) {
            if (isManualAttendanceRow(ex)) {
              protectedJsonEmpDates.add(`${ex.pr_employee_id}|${ex.d}`);
            }
          }
        }
      }

      for (const row of data) {
        const employeeCode = String(row?.pr_employee_id ?? '').trim();
        const attendanceDate = String(row?.pr_attendance_date ?? '').trim();
        const checkIn = String(row?.pr_check_in ?? '').trim();
        const checkOut = String(row?.pr_check_out ?? '').trim();

        if (!employeeCode || !attendanceDate) {
          skippedCount += 1;
          continue;
        }

        const employeeLookup = normalizeEmployeeLookupValue(employeeCode);
        const masterEmployeeId =
          employeeBusinessIdMap.get(employeeCode) ??
          employeeBusinessIdMap.get(employeeLookup?.raw || '') ??
          employeeBusinessIdMap.get(employeeLookup?.upper || '') ??
          employeeBusinessIdMap.get(employeeLookup?.numeric || '');

        if (!masterEmployeeId) {
          missingEmployees.add(employeeCode);
          skippedCount += 1;
          continue;
        }

        const cleanAttDate = attendanceDate.split('T')[0].split(' ')[0];
        if (protectManualJson && protectedJsonEmpDates.has(`${masterEmployeeId}|${cleanAttDate}`)) {
          skippedCount += 1;
          continue;
        }

        const fullDayHours = Number(row?.pr_full_day_hours) ;
        let status = 'ABSENT';
        let detail = '';
        let workHours = 0;
        let finalCheckIn: string | null = checkIn || null;
        let finalCheckOut: string | null = checkOut || null;

        const rowStatus = String((row as any)?.status || '').toUpperCase();
        if (rowStatus === 'PRESENT') {
          status = 'PRESENT';
          finalCheckIn = checkIn || '09:00:00';
          finalCheckOut = checkOut || '18:00:00';
          workHours = fullDayHours;
          detail = `Bulk Entry: Present (09:00 AM - 06:00 PM)`;
        } else if (rowStatus === 'ABSENT') {
          status = 'ABSENT';
          finalCheckIn = null;
          finalCheckOut = null;
          workHours = 0;
          detail = `Bulk Entry: Marked as Absent`;
        } else if (rowStatus === 'HOLIDAY' || rowStatus === 'H') {
          status = 'HOLIDAY';
          finalCheckIn = null;
          finalCheckOut = null;
          workHours = 0;
          detail = `Bulk Entry: Holiday${(row as any)?.notes ? ' (' + (row as any).notes + ')' : ''}`;
        } else if (rowStatus === 'WEEK_OFF' || rowStatus === 'WEEK-OFF' || rowStatus === 'WO' || rowStatus === 'WEEKOFF' || rowStatus === 'SUNDAY') {
          status = 'WEEK_OFF';
          finalCheckIn = null;
          finalCheckOut = null;
          workHours = 0;
          detail = `Bulk Entry: Week-Off`;
        } else if (rowStatus === 'OD' || rowStatus === 'ON_DUTY') {
          status = 'OD';
          finalCheckIn = null;
          finalCheckOut = null;
          workHours = fullDayHours;
          detail = `Bulk Entry: On Duty (OD)${(row as any)?.notes ? '. ' + (row as any).notes : ''}`;
        } else if (rowStatus === 'LEAVE' || (row as any)?.leave_type) {
          const lType = (row as any)?.leave_type ? String((row as any).leave_type).slice(0, 50) : 'LEAVE';
          status = lType;
          finalCheckIn = null;
          finalCheckOut = null;
          workHours = 0;
          detail = `Bulk Entry: Leave (${(row as any)?.leave_type || 'Leave'})`;
        } else if (checkIn && checkOut && checkOut !== '00:00:00') {
          workHours = calculateCsvWorkHours(checkIn, checkOut);
          if (workHours >= fullDayHours) status = 'PRESENT';
          else if (workHours >= (fullDayHours / 2)) status = 'HALF_DAY';
          else status = 'ABSENT';
          detail = `Imported via API/CSV - Status based on Duration (${workHours.toFixed(2)}h work)`;
        } else if (checkIn) {
          finalCheckIn = checkIn;
          finalCheckOut = null;
          workHours = 0;
          status = 'PRESENT';
          detail = `Check-in recorded at ${checkIn}`;
        } else if (checkOut && checkOut !== '00:00:00') {
          finalCheckIn = null;
          finalCheckOut = checkOut;
          workHours = 0;
          status = 'PRESENT';
          detail = `Check-out recorded at ${checkOut}`;
        } else {
          skippedCount += 1;
          continue;
        }

        const [manualInsRes] = await conn.query<ResultSetHeader>(
          `INSERT INTO pr_attendance (
            pr_employee_id,
            pr_company_id,
            pr_attendance_date,
            pr_check_in,
            pr_check_out,
            pr_work_hours,
            pr_overtime_hours,
            pr_full_day_hours,
            pr_status,
            pr_attendance_detail,
            pr_created_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON DUPLICATE KEY UPDATE
            pr_company_id = VALUES(pr_company_id),
            pr_check_in = COALESCE(VALUES(pr_check_in), pr_attendance.pr_check_in),
            pr_check_out = COALESCE(VALUES(pr_check_out), pr_attendance.pr_check_out),
            pr_work_hours = CASE
              WHEN VALUES(pr_check_in) IS NOT NULL AND VALUES(pr_check_out) IS NOT NULL AND VALUES(pr_work_hours) > 0 THEN VALUES(pr_work_hours)
              WHEN pr_attendance.pr_check_in IS NOT NULL AND VALUES(pr_check_out) IS NOT NULL
                THEN ROUND(
                  CASE
                    WHEN TIME_TO_SEC(VALUES(pr_check_out)) < TIME_TO_SEC(pr_attendance.pr_check_in)
                      THEN (TIME_TO_SEC(VALUES(pr_check_out)) + 86400 - TIME_TO_SEC(pr_attendance.pr_check_in)) / 3600
                    ELSE (TIME_TO_SEC(VALUES(pr_check_out)) - TIME_TO_SEC(pr_attendance.pr_check_in)) / 3600
                  END,
                  2
                )
              ELSE COALESCE(NULLIF(VALUES(pr_work_hours), 0), pr_attendance.pr_work_hours)
            END,
            pr_overtime_hours = VALUES(pr_overtime_hours),
            pr_full_day_hours = VALUES(pr_full_day_hours),
            pr_status = CASE
              WHEN pr_attendance.pr_status IN ('HOLIDAY', 'WEEK_OFF')
                AND VALUES(pr_check_in) IS NULL AND VALUES(pr_check_out) IS NULL
                AND VALUES(pr_status) = 'ABSENT'
                THEN pr_attendance.pr_status
              ELSE COALESCE(VALUES(pr_status), pr_attendance.pr_status)
            END,
            pr_attendance_detail = CASE
              WHEN pr_attendance.pr_status IN ('HOLIDAY', 'WEEK_OFF')
                AND VALUES(pr_check_in) IS NULL AND VALUES(pr_check_out) IS NULL
                AND VALUES(pr_status) = 'ABSENT'
                THEN pr_attendance.pr_attendance_detail
              ELSE COALESCE(VALUES(pr_attendance_detail), pr_attendance.pr_attendance_detail)
            END`,
          [
            masterEmployeeId,
            pr_company_id,
            attendanceDate,
            finalCheckIn,
            finalCheckOut,
            workHours,
            0,
            fullDayHours,
            status,
            detail,
            user?.username || 'MANAGER'
          ]
        );
        if (manualInsRes?.affectedRows === 1 && manualInsRes?.insertId) {
          pendingManualAttLogs.push({
            companyId: pr_company_id,
            moduleName: 'Attendance Import',
            tableName: 'pr_attendance',
            recordId: manualInsRes.insertId,
            actionType: 'INSERT',
            oldData: null,
            newData: {
              pr_attendance_id: manualInsRes.insertId,
              pr_employee_id: masterEmployeeId,
              pr_company_id,
              pr_attendance_date: attendanceDate,
              pr_check_in: finalCheckIn,
              pr_check_out: finalCheckOut,
              pr_work_hours: workHours,
              pr_full_day_hours: fullDayHours,
              pr_status: status,
              pr_attendance_detail: detail
            },
            changedBy: user?.userId ? String(user.userId) : (user?.username || 'MANAGER'),
            employeeId: masterEmployeeId,
            logTableName: 'pr_attendance_activity_logs'
          });
        }

        importedCount += 1;
      }

      await conn.commit();
      if (pendingManualAttLogs.length > 0) {
        await logActivityBatch(pendingManualAttLogs);
      }

      if (!importedCount) {
        const missingList = Array.from(missingEmployees).slice(0, 5).join(', ');
        const suffix = missingList ? ` Missing employee code(s): ${missingList}` : '';
        return NextResponse.json(
          { message: `No attendance rows were imported.${suffix}` },
          { status: 400 }
        );
      }

      let message = `Imported ${importedCount} attendance row(s) successfully`;
      if (skippedCount > 0) {
        message += `. Skipped ${skippedCount} row(s)`;
      }
      if (missingEmployees.size > 0) {
        message += `. Missing employee code(s): ${Array.from(missingEmployees).slice(0, 5).join(', ')}`;
      }

      const res = NextResponse.json({
        success: true,
        importedCount,
        skippedCount,
        message
      });
      res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.headers.set('Pragma', 'no-cache');
      res.headers.set('Expires', '0');
      return res;
    }

    const formData = await req.formData();
    const file = formData.get('file') as File | null;

    let fullDayHours = Number(formData.get('fullDayHours')) || 0;
    const pr_company_id = Number(formData.get('pr_company_id'));
    const halfDayHours = fullDayHours / 2;

    if (!file) {
      const res = NextResponse.json({ message: 'No file uploaded' }, { status: 400 });
      res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.headers.set('Pragma', 'no-cache');
      res.headers.set('Expires', '0');
      return res;
    }

    if (!pr_company_id) {
      const res = NextResponse.json({ message: '' }, { status: 400 });
      res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.headers.set('Pragma', 'no-cache');
      res.headers.set('Expires', '0');
      return res;
    }

    const text = await file.text();
    const lines = text.split(/\r?\n/).filter(Boolean);

    conn = await pool.getConnection();

    if (fullDayHours <= 0) {
      const [compRows]: any = await conn.query(
        'SELECT pr_full_day_hours FROM pr_company_master WHERE pr_company_id = ? LIMIT 1',
        [pr_company_id]
      );
      fullDayHours = Number(compRows?.[0]?.pr_full_day_hours || 0);
    }

    if (fullDayHours <= 0) {
      return NextResponse.json(
        { message: 'Company working hours not configured in Company Master. Please configure full day hours in Company Form.' },
        { status: 400 }
      );
    }
    // No global beginTransaction here - each phase handles its own

    const biometricRows: any[] = [];
    const uploadedDates = new Set<string>();
    const validEmpIds = new Set<string>();
    const biometricDatePairs = new Set<string>(); // Stores "biometric_id,YYYY-MM-DD"

    /* 2️⃣ READ FILE */
    for (const line of lines) {
      const p = line.trim().split(/\s+/);
      const rawEmpId = String(p[0] || '').trim();
      if (!rawEmpId) continue;

      let dateStr = p[1];
      let timeStr = p[2];

      if (!dateStr || !timeStr) continue;

      // Normalize date: Handle DD/MM/YYYY or DD-MM-YYYY
      if (dateStr.includes('/') || (dateStr.includes('-') && dateStr.split('-')[0].length <= 2)) {
        const sep = dateStr.includes('/') ? '/' : '-';
        const parts = dateStr.split(sep);
        if (parts.length === 3) {
          const d = parts[0].padStart(2, '0');
          const m = parts[1].padStart(2, '0');
          const y = parts[2].length === 2 ? `20${parts[2]}` : parts[2];
          dateStr = `${y}-${m}-${d}`;
        }
      }

      // 🆕 NORMALIZE NON-STANDARD "24:00" TIME
      if (timeStr && timeStr.startsWith('24:')) {
        timeStr = timeStr.replace('24:', '00:');
      }

      const logTime = `${dateStr} ${timeStr}`;
      uploadedDates.add(dateStr);
      biometricDatePairs.add(`${rawEmpId},${dateStr}`);

      biometricRows.push([
        rawEmpId,
        pr_company_id,
        logTime,
        p[3] ?? 0,
        p[4] ?? 0,
        p[5] ?? 0,
        p[6] ?? 0
      ]);

      validEmpIds.add(rawEmpId);
    }

    /* 3️⃣ INSERT BIOMETRIC LOGS */
    if (biometricRows.length) {
      await conn.beginTransaction();

      await conn.query(
        `
          INSERT IGNORE INTO biometric_logs
          (employee_id, pr_company_id, log_time, col1, col2, col3, col4)
          VALUES ?
          `,
        [biometricRows]
      );
    }

    // Phase 1 Commit: Release log table locks
    await conn.commit();
    await conn.beginTransaction();

    /* 3.5️⃣ CHECK FOR MISSING EMPLOYEES AND BUILD MAPPING */
    let missingEmpIds: string[] = [];
    const employeeBusinessIdMap = new Map<string, number>();
    const empMapping = new Map<string, number>(); // uploaded biometric_id -> master_id
    const empDojMapping = new Map<number, string | null>(); // master_id -> DOJ
    let existingEmps: RowDataPacket[] = [];
    if (validEmpIds.size > 0) {
      const [rows] = await conn.query<RowDataPacket[]>(
        `SELECT e.id, e.pr_employee_id, e.pr_employee_code, e.pr_date_of_joining, d.pr_department_name,
                e.pr_enable_custom_hours_salary, e.pr_more_than_half_day_hours, e.pr_custom_min_work_hours,
                e.pr_custom_work_interval_minutes, e.pr_auto_half_day_enabled
         FROM pr_employee_master e
         LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
         WHERE e.pr_company_id = ?`,
        [pr_company_id]
      );
      existingEmps = rows;
      existingEmps.forEach((e: any) => {
        const lookup = normalizeEmployeeLookupValue(e.pr_employee_id);
        if (lookup) {
          employeeBusinessIdMap.set(lookup.raw, e.pr_employee_id);
          employeeBusinessIdMap.set(lookup.upper, e.pr_employee_id);
          employeeBusinessIdMap.set(lookup.numeric, e.pr_employee_id);
        }
        if (e.pr_employee_code) {
          const codeLookup = normalizeEmployeeLookupValue(e.pr_employee_code);
          if (codeLookup) {
            employeeBusinessIdMap.set(codeLookup.raw, e.pr_employee_id);
            employeeBusinessIdMap.set(codeLookup.upper, e.pr_employee_id);
            employeeBusinessIdMap.set(codeLookup.numeric, e.pr_employee_id);
          }
        }
        empDojMapping.set(e.id, e.pr_date_of_joining ? toYMD(e.pr_date_of_joining) : null);
      });
      missingEmpIds = Array.from(validEmpIds).filter(empId => {
        const lookup = normalizeEmployeeLookupValue(empId);
        const masterId =
          employeeBusinessIdMap.get(lookup?.raw || '') ??
          employeeBusinessIdMap.get(lookup?.upper || '') ??
          employeeBusinessIdMap.get(lookup?.numeric || '');

        if (masterId) {
          empMapping.set(empId, masterId);
          return false;
        }

        return true;
      });
    }

    // Build reverse mapping: master_id -> biometric_id (for querying biometric logs later)
    const reverseEmpMapping = new Map<number, string>();
    for (const [biometricId, masterId] of empMapping.entries()) {
      if (!reverseEmpMapping.has(masterId)) {
        reverseEmpMapping.set(masterId, biometricId);
      }
    }

    /* 4️⃣ UPSERT ATTENDANCE (NO DUPLICATES) - Initial insert with basic times */
    if (validEmpIds.size && uploadedDates.size > 0) {
      const [companyHolidays] = await conn.query<RowDataPacket[]>(
        `SELECT pr_holiday_id, pr_company_id, pr_holiday_name,
                DATE_FORMAT(pr_holiday_date, '%Y-%m-%d') AS pr_holiday_date,
                pr_applicable_branch, pr_is_active
         FROM pr_holiday_master
         WHERE pr_company_id = ? AND pr_is_active = 1`,
        [pr_company_id]
      );
      await ensureCompanyAutoSundayCol(conn);
      await ensureCompanyAttendanceSettingsCols(conn);
      const [compSettings] = await conn.query<RowDataPacket[]>(
        `SELECT pr_auto_sunday_week_off,
                DATE_FORMAT(pr_auto_sunday_week_off_until, '%Y-%m-%d') AS pr_auto_sunday_week_off_until,
                pr_auto_sunday_week_off_history,
                pr_protect_manual_attendance_sync
         FROM pr_company_master WHERE pr_company_id = ? LIMIT 1`,
        [pr_company_id]
      );
      const autoSundayConfig = (compSettings[0] || null) as AutoSundayCompanyLike | null;
      const protectManualAttendance = Number(compSettings[0]?.pr_protect_manual_attendance_sync || 0) === 1;

      const uploadedDateArr = Array.from(uploadedDates);
      const [preExistingAttRows] = await conn.query<RowDataPacket[]>(
        `SELECT pr_employee_id, DATE_FORMAT(pr_attendance_date, '%Y-%m-%d') AS d,
                pr_created_by, pr_updated_by, pr_attendance_detail
         FROM pr_attendance
         WHERE pr_company_id = ? AND DATE(pr_attendance_date) IN (?)`,
        [pr_company_id, uploadedDateArr]
      );
      const preExistingAttKeys = new Set<string>(
        preExistingAttRows.map((r: any) => `${r.pr_employee_id}|${r.d}`)
      );
      const protectedBioAttKeys = new Set<string>();
      if (protectManualAttendance) {
        for (const r of preExistingAttRows) {
          if (isManualAttendanceRow(r)) {
            protectedBioAttKeys.add(`${r.pr_employee_id}|${r.d}`);
          }
        }
      }

      await conn.beginTransaction();
      // Ensure all active employees have a record for the uploaded dates
      const masterDatePairsInRange: any[] = [];
      const missingAttendanceInserts: any[] = [];

      for (const dateStr of uploadedDates) {
        const isSunday = new Date(`${dateStr}T00:00:00`).getDay() === 0;
        const autoSundayForDate = isSunday && isAutoSundayWeekOffForDate(autoSundayConfig, dateStr);
        for (const emp of existingEmps) {
          const doj = empDojMapping.get(emp.id);
          if (doj && dateStr < doj) continue;

          const matchedHoliday = findApplicableHolidayForEmployee(
            companyHolidays as HolidayMasterLike[],
            dateStr,
            emp.pr_department_name
          );
          let defaultStatus = 'ABSENT';
          let defaultDetail = 'Absent (No punches found in file)';
          if (matchedHoliday) {
            const holInfo = holidayStatusAndDetail(matchedHoliday.pr_holiday_name);
            defaultStatus = holInfo.status;
            defaultDetail = holInfo.detail;
          } else if (autoSundayForDate) {
            defaultStatus = 'WEEK_OFF';
            defaultDetail = 'Weekly Off (Sunday)';
          }

          masterDatePairsInRange.push([emp.id, dateStr]);
          missingAttendanceInserts.push([
            emp.id,
            pr_company_id,
            dateStr,
            defaultStatus,
            defaultDetail,
            fullDayHours,
            'SYSTEM'
          ]);
        }
      }

      // Phase 2 Commit: Nothing heavy to commit here anymore, but keeping structure aligned
      await conn.commit();

      if (missingAttendanceInserts.length > 0) {
        await conn.beginTransaction();
        await conn.query(`
          INSERT IGNORE INTO pr_attendance (
            pr_employee_id,
            pr_company_id,
            pr_attendance_date,
            pr_status,
            pr_attendance_detail,
            pr_full_day_hours,
            pr_created_by
          ) VALUES ?
        `, [missingAttendanceInserts]);
        await conn.commit();
      }

      // 4c. Update with punches for pairs actually present in the file
      if (biometricDatePairs.size > 0) {
        await conn.beginTransaction();
        const protectBioUpsertSql = protectManualAttendance
          ? `AND NOT EXISTS (
              SELECT 1 FROM pr_attendance existing_att
              WHERE existing_att.pr_company_id = b.pr_company_id
                AND (existing_att.pr_employee_id = e.id OR existing_att.pr_employee_id = e.pr_employee_id)
                AND existing_att.pr_attendance_date = date(b.log_time)
                AND (
                  UPPER(COALESCE(existing_att.pr_created_by, '')) IN ${MANUAL_ATTENDANCE_ACTOR_SQL_LIST}
                  OR UPPER(COALESCE(existing_att.pr_updated_by, '')) IN ${MANUAL_ATTENDANCE_ACTOR_SQL_LIST}
                  OR COALESCE(existing_att.pr_attendance_detail, '') LIKE '%Manual Entry%'
                  OR COALESCE(existing_att.pr_attendance_detail, '') LIKE '%Group Entry%'
                  OR COALESCE(existing_att.pr_attendance_detail, '') LIKE '%Manual Punch Edit%'
                  OR COALESCE(existing_att.pr_attendance_detail, '') LIKE '%Manual OT Override%'
                )
            )`
          : '';
        await conn.query(
          `
          INSERT IGNORE INTO pr_attendance (
            pr_employee_id,
            pr_company_id,
            pr_attendance_date,
            pr_check_in,
            pr_check_out,
            pr_work_hours,
            pr_overtime_hours,
            pr_full_day_hours,
            pr_status,
            pr_attendance_detail,
            pr_punch_records,
            pr_created_at,
            pr_created_by
          )
          SELECT
            e.id,
            b.pr_company_id,
            date(b.log_time),
            time(MIN(CASE WHEN NOT (UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1') THEN b.log_time ELSE NULL END)),
            CASE
              WHEN COUNT(*) >= 2 AND SUM(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1' THEN 1 ELSE 0 END) > 0
                AND MAX(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1' THEN b.log_time ELSE NULL END) > MIN(CASE WHEN NOT (UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1') THEN b.log_time ELSE NULL END)
                AND TIMESTAMPDIFF(MINUTE, MIN(CASE WHEN NOT (UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1') THEN b.log_time ELSE NULL END), MAX(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1' THEN b.log_time ELSE NULL END)) >= 5
                THEN time(MAX(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1' THEN b.log_time ELSE NULL END))
              WHEN SUM(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1' THEN 1 ELSE 0 END) = COUNT(*)
                THEN time(MAX(b.log_time))
              ELSE NULL
            END,

            ROUND(
              CASE
                WHEN MIN(CASE WHEN NOT (UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1') THEN b.log_time ELSE NULL END) IS NOT NULL
                  AND MAX(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1' THEN b.log_time ELSE NULL END) IS NOT NULL
                  AND TIMESTAMPDIFF(MINUTE, MIN(CASE WHEN NOT (UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1') THEN b.log_time ELSE NULL END), MAX(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1' THEN b.log_time ELSE NULL END)) >= 5
                  THEN TIMESTAMPDIFF(SECOND, MIN(CASE WHEN NOT (UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1') THEN b.log_time ELSE NULL END), MAX(CASE WHEN UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1' THEN b.log_time ELSE NULL END)) / 3600
                ELSE 0
              END,
              2
            ),

            /* Fail-safe OT calculation: Step 5 refines */
            0,

            ${fullDayHours},
            
            /* Dynamic status calculation for first pass */
            CASE 
              WHEN MIN(CASE WHEN NOT (UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1') THEN b.log_time ELSE NULL END) IS NULL THEN 'ABSENT'
              WHEN COUNT(*) < 2 OR TIMESTAMPDIFF(MINUTE, MIN(b.log_time), MAX(b.log_time)) < 5 THEN IF(date(MIN(b.log_time)) < CURRENT_DATE, 'ABSENT', 'PRESENT')
              WHEN (TIMESTAMPDIFF(SECOND, MIN(CASE WHEN NOT (UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1') THEN b.log_time ELSE NULL END), MAX(b.log_time)) / 3600) >= ${fullDayHours} THEN 'PRESENT'
              WHEN (TIMESTAMPDIFF(SECOND, MIN(CASE WHEN NOT (UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1') THEN b.log_time ELSE NULL END), MAX(b.log_time)) / 3600) >= (${fullDayHours} / 2) THEN 'HALF_DAY'
              ELSE 'ABSENT'
            END,

            /* Fail-safe attendance detail */
            CASE 
              WHEN MIN(CASE WHEN NOT (UPPER(COALESCE(b.col1, '')) IN ('OUT', 'O') OR COALESCE(b.col4, '0') = '1') THEN b.log_time ELSE NULL END) IS NULL THEN 'Missed Check-In (OUT punch only)'
              WHEN COUNT(*) < 2 OR TIMESTAMPDIFF(MINUTE, MIN(b.log_time), MAX(b.log_time)) < 5 THEN 'Check-in only, no check-out'
              ELSE 'First-pass biometric sync'
            END,

            /* Punch Records */
            GROUP_CONCAT(time(b.log_time) ORDER BY b.log_time ASC SEPARATOR ', '),

            NOW(),
            'SYSTEM'
          FROM biometric_logs b
          JOIN pr_employee_master e ON (
            b.employee_id = e.pr_employee_id OR
            (b.employee_id REGEXP '^[0-9]+$' AND e.pr_employee_id REGEXP '^[0-9]+$' AND CAST(b.employee_id AS UNSIGNED) = CAST(e.pr_employee_id AS UNSIGNED))
          ) AND b.pr_company_id = e.pr_company_id
          WHERE (b.employee_id, date(b.log_time)) IN (?) AND b.pr_company_id = ?
          AND (e.pr_date_of_joining IS NULL OR date(b.log_time) >= date(e.pr_date_of_joining))
          ${protectBioUpsertSql}
          GROUP BY e.pr_employee_id, b.pr_company_id, date(b.log_time)

          ON DUPLICATE KEY UPDATE
            pr_check_in = COALESCE(VALUES(pr_check_in), pr_attendance.pr_check_in),
            pr_check_out = COALESCE(VALUES(pr_check_out), pr_attendance.pr_check_out),
            pr_work_hours = COALESCE(VALUES(pr_work_hours), pr_attendance.pr_work_hours),
            pr_overtime_hours = COALESCE(VALUES(pr_overtime_hours), pr_attendance.pr_overtime_hours),
            pr_status = COALESCE(VALUES(pr_status), pr_attendance.pr_status),
            pr_attendance_detail = COALESCE(VALUES(pr_attendance_detail), pr_attendance.pr_attendance_detail),
            pr_punch_records = VALUES(pr_punch_records)
          `,
          [
            Array.from(biometricDatePairs).map(p => p.split(',')),
            pr_company_id
          ]
        );
        // Phase 3 Commit: Finalize 'fail-safe' punches with OT and detail
        await conn.commit();
      }

      if (masterDatePairsInRange.length > 0) {
        await conn.beginTransaction();
        /* 5️⃣ UPDATE ATTENDANCE WITH SHIFT-BASED VALIDATION */
        // Get all attendance records that were just created/updated
        const [attendanceRecords] = await conn.query<RowDataPacket[]>(
          `
          SELECT 
            pr_attendance_id,
            pr_employee_id,
            pr_attendance_date,
            pr_check_in,
            pr_check_out,
            pr_work_hours,
            pr_full_day_hours,
            pr_status,
            pr_created_by,
            pr_updated_by,
            pr_attendance_detail
          FROM pr_attendance
          WHERE (pr_employee_id, DATE(pr_attendance_date)) IN (?)
          AND pr_company_id = ?
          ORDER BY pr_attendance_date ASC, pr_employee_id ASC
          `,
          [masterDatePairsInRange, pr_company_id]
        );

        // 5.1 Pre-fetch Penalty Rules once (Shift Master Grace only; no rule grace)
        const [penaltyRules] = await conn.query<RowDataPacket[]>(
          'SELECT pr_late_occurrence_threshold, pr_early_exit_occurrence_threshold, pr_permission_exceeded_action, pr_max_permissions_count, pr_permission_penalty_days FROM pr_late_penalty_rules WHERE pr_company_id = ? AND pr_is_active = 1 LIMIT 1',
          [pr_company_id]
        );
        const hasPenaltyRules = penaltyRules.length > 0;
        const globalPermissionAction = penaltyRules[0]?.pr_permission_exceeded_action ?? 'LATE_ONLY';
        const globalPenaltyDays = Number(penaltyRules[0]?.pr_permission_penalty_days ?? 0);

        await ensurePenaltySchema(conn);
        const recalcEntries: Array<{ employeeId: number | string; date: string }> = [];

        // Processing loop continues in chunks of 50 to keep transactions small and fast
        let chunkCount = 0;
        let step5Errors: string[] = [];
        // Process each attendance record with shift validation
        for (const record of attendanceRecords) {
          try {
            chunkCount++;
            if (chunkCount % 50 === 0) {
              await conn.commit();
              await conn.beginTransaction();
            }
            // Handle date format (could be Date object or string)
            let attendanceDate: string;
            if (record.pr_attendance_date instanceof Date) {
              // Fix: Use local date string instead of toISOString() to avoid -1 day timezone shift
              attendanceDate = `${record.pr_attendance_date.getFullYear()}-${String(record.pr_attendance_date.getMonth() + 1).padStart(2, '0')}-${String(record.pr_attendance_date.getDate()).padStart(2, '0')}`;
            } else {
              attendanceDate = String(record.pr_attendance_date).split('T')[0].split(' ')[0];
            }

            if (protectManualAttendance && (protectedBioAttKeys.has(`${record.pr_employee_id}|${attendanceDate}`) || isManualAttendanceRow(record))) {
              continue;
            }

            if (record.pr_status && !['PRESENT', 'ABSENT', 'HALF_DAY'].includes(record.pr_status)) {
              continue;
            }

            let checkInTime: string | null = null;
            let checkOutTime: string | null = null;

            if (record.pr_check_in) {
              const checkIn = record.pr_check_in.toString();
              let rawIn = checkIn.includes(' ') ? checkIn.split(' ')[1] : checkIn;
              const parts = rawIn.split(':');
              if (parts.length === 2) rawIn = `${rawIn}:00`;
              if (rawIn !== '00:00:00') {
                checkInTime = rawIn;
              }
            }

            if (record.pr_check_out) {
              const checkOut = record.pr_check_out.toString();
              let rawOut = checkOut.includes(' ') ? checkOut.split(' ')[1] : checkOut;
              const parts = rawOut.split(':');
              if (parts.length === 2) rawOut = `${rawOut}:00`;
              if (rawOut !== '00:00:00') {
                checkOutTime = rawOut;
              }
            }

            if (!checkInTime && !checkOutTime) {
              continue;
            }

            const permissionAction = globalPermissionAction;

            const shift = await getEmployeeShiftForDate(record.pr_employee_id, attendanceDate);

            if (shift) {
              // Employee has a shift assignment - validate against shift times
              // Handle TIME type from MySQL (could be string "HH:MM:SS" or Time object)

              // Treat duplicate/rapid punches within 5 minutes or single-punch days as missing OUT
              if (checkInTime && checkOutTime) {
                const inM = timeToMinutes(checkInTime);
                let outM = timeToMinutes(checkOutTime);
                if (outM < inM) outM += 1440;
                if ((outM - inM) < 5) {
                  checkOutTime = null;
                }
              }

              let workHours = 0;
              let otHoursFromBiometric = 0;
              const biometricId = reverseEmpMapping.get(record.pr_employee_id);
              let actualWorkData: any = null;
              if (biometricId) {
                actualWorkData = await calculateActualWorkFromBiometricLogs(
                  biometricId, attendanceDate, pr_company_id, shift, false
                );
                if (actualWorkData.sessionCount > 0) {
                  workHours = actualWorkData.workHours;
                  otHoursFromBiometric = actualWorkData.otHours;
                } else if (actualWorkData.firstIn !== null || actualWorkData.lastOut !== null) {
                  workHours = 0;
                  otHoursFromBiometric = 0;
                } else if (checkInTime && checkOutTime) {
                  // Fallback to simple calculation if no paired data
                  workHours = calculateWorkHours(checkInTime, checkOutTime, shift);
                }

                // Always synchronize check-in/out from paired data (including clearing phantom cross-midnight punches via hadRawLogs)
                if (actualWorkData.firstIn !== null || actualWorkData.lastOut !== null || actualWorkData.hadRawLogs) {
                  checkInTime = actualWorkData.firstIn;
                  checkOutTime = actualWorkData.lastOut || null;
                }
                if (!checkInTime || !checkOutTime) {
                  workHours = 0;
                  otHoursFromBiometric = 0;
                }
              } else if (checkInTime && checkOutTime) {
                // Fallback: no biometric mapping available
                workHours = calculateWorkHours(checkInTime, checkOutTime, shift);
              }

              const dateStr = typeof record.pr_attendance_date === 'string'
                ? record.pr_attendance_date.split('T')[0]
                : `${record.pr_attendance_date.getFullYear()}-${String(record.pr_attendance_date.getMonth() + 1).padStart(2, '0')}-${String(record.pr_attendance_date.getDate()).padStart(2, '0')}`;

              const permission = await getApprovedPermission(record.pr_employee_id, dateStr);
              const permissionHours = permission
                ? getPermissionDurationHours(permission.pr_from_time, permission.pr_to_time)
                : 0;

              const leave = await getApprovedLeave(record.pr_employee_id, dateStr);
              let leaveHours = 0;
              if (leave && (leave.pr_leave_duration === 'Morning Half' || leave.pr_leave_duration === 'Evening Half')) {
                leaveHours = fullDayHours / 2;
              }

              // Determine status based on shift rules and 100%/50% threshold
              // Add permission hours to effective work hours so approved breaks don't deduct status
              const effectiveWorkHours = workHours + permissionHours + leaveHours;
              const empObj = existingEmps.find((e: any) => e.id === record.pr_employee_id || e.pr_employee_id === record.pr_employee_id);
              const customRules = empObj ? {
                enableCustomHours: empObj.pr_enable_custom_hours_salary === 1,
                moreThanHalfDayHours: parseFloat(String(empObj.pr_more_than_half_day_hours || 0)) || 0,
                minWorkHours: parseFloat(String(empObj.pr_custom_min_work_hours || 0)) || 0,
                intervalMinutes: parseInt(String(empObj.pr_custom_work_interval_minutes || 0)) || 0,
                autoHalfDay: empObj.pr_auto_half_day_enabled !== 0
              } : undefined;

              const statusResult = determineAttendanceStatus(
                checkInTime,
                checkOutTime,
                shift,
                fullDayHours,
                effectiveWorkHours,
                globalPenaltyDays,
                dateStr,
                leave?.pr_leave_duration,
                false,
                customRules,
                permissionHours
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
                const [permMaster] = await conn.query<RowDataPacket[]>(
                  'SELECT pr_max_count_per_month FROM pr_permission_master WHERE pr_permission_id = ? AND pr_is_active = 1',
                  [permission.pr_permission_category_id]
                );

                if (permMaster.length > 0 && permMaster[0].pr_max_count_per_month) {
                  const maxCount = permMaster[0].pr_max_count_per_month;
                  const currentUsageCount = await countMonthlyPermissionUsage(
                    record.pr_employee_id,
                    permission.pr_permission_category_id,
                    attendanceDate,
                    conn
                  );

                  // Count includes current date, so usage is currentUsageCount + 1
                  const totalUsage = currentUsageCount + 1;
                  permissionUsageCount = `${totalUsage}/${maxCount}`;

                  if (totalUsage > maxCount) {
                    permLimitExceeded = true;
                    // Apply penalty
                    if (status === 'PRESENT') {
                      status = globalPenaltyDays >= 1.0 ? 'ABSENT' : (globalPenaltyDays > 0 ? 'HALF_DAY' : status);
                    } else if (status === 'HALF_DAY') {
                      status = 'ABSENT';
                    }
                    isLate = false; // Don't count as late occurrence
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

              // OCCURRENCE-BASED PENALTY LOGIC (handled continuously across months via recalculateEmployeesFromEarliestDates)
              let finalStatus = status;

              if (hasPenaltyRules && notes.includes('LATE (Exceeded Permission)')) {
                if (permissionAction === 'HALF_DAY_PENALTY') {
                  if (status === 'PRESENT') {
                    if (globalPenaltyDays >= 1.0) finalStatus = 'ABSENT';
                    else if (globalPenaltyDays > 0) finalStatus = 'HALF_DAY';
                  } else if (status === 'HALF_DAY') {
                    finalStatus = 'ABSENT';
                  }
                  isLate = false;
                  notes += ` [${finalStatus} - Count Skipped]`;
                } else if (permissionAction === 'NO_ACTION') {
                  isLate = false;
                  notes = notes.replace('[LATE (Exceeded Permission)]', '[Late Ignored by Rule]');
                }
              }

              // Final safety: ABSENT records without check-in should not have Late/Early occurrences
              if (finalStatus === 'ABSENT' && !checkInTime) {
                isLate = false;
                isEarlyExit = false;
                lateOccurrenceCount = null;
                earlyExitOccurrenceCount = null;
                notes = notes.replace(/ \[LATE(.*?)]/g, '').replace(/ \[EARLY EXIT(.*?)]/g, '').replace(/ \[Late Ignored by Rule]/g, '');
              }

              const full = fullDayHours;
              let overtimeHours = 0;

              // Record raw excess work hours; OT rules applied dynamically on punch records
              if (finalStatus === 'PRESENT' && checkInTime && checkOutTime && workHours > full) {
                overtimeHours = otHoursFromBiometric > 0 ? otHoursFromBiometric : Math.round((workHours - full) * 100) / 100;
              } else {
                overtimeHours = 0;
              }

              let attendanceDetail = generateAttendanceDetail(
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

              attendanceDetail += notes;

              await conn.query(
                `
            UPDATE pr_attendance
            SET
              pr_check_in = ?,
              pr_check_out = ?,
              pr_status = ?,
              pr_work_hours = ?,
              pr_overtime_hours = ?,
              pr_attendance_detail = ?,
              pr_is_late = ?,
              pr_is_early_exit = ?,
              pr_permission_usage_count = ?,
              pr_late_occurrence_count = ?,
              pr_early_exit_occurrence_count = ?,
              pr_penalty_days = 0,
              pr_penalty_reason = NULL,
              pr_pre_penalty_status = NULL,
              pr_pre_penalty_ot_hours = NULL
            WHERE pr_attendance_id = ?
            `,
                [checkInTime, checkOutTime, finalStatus, workHours, overtimeHours, attendanceDetail, isLate ? 1 : 0, isEarlyExit ? 1 : 0, permissionUsageCount, lateOccurrenceCount, earlyExitOccurrenceCount, record.pr_attendance_id]
              );
              recalcEntries.push({ employeeId: record.pr_employee_id, date: attendanceDate });
            } else {
              // No shift assignment - logic updated for Duration-based Late
              let status: string = 'ABSENT';
              let overtimeHours = 0;
              // Calculate ACTUAL work hours from paired IN/OUT biometric logs
              let workHours = parseFloat(record.pr_work_hours) || 0;
              const biometricIdNoShift = reverseEmpMapping.get(record.pr_employee_id);
              if (biometricIdNoShift) {
                const actualWork = await calculateActualWorkFromBiometricLogs(
                  biometricIdNoShift, attendanceDate, pr_company_id, null, false
                );
                if (actualWork.firstIn !== null || actualWork.lastOut !== null) {
                  checkInTime = actualWork.firstIn;
                  checkOutTime = actualWork.lastOut || null;
                  workHours = actualWork.sessionCount > 0 ? actualWork.workHours : 0;
                }
                if (!checkInTime || !checkOutTime) {
                  workHours = 0;
                }
              }

              if (checkInTime && checkOutTime) {
                const inM = timeToMinutes(checkInTime);
                let outM = timeToMinutes(checkOutTime);
                if (outM < inM) outM += 1440;
                if ((outM - inM) < 5) {
                  checkOutTime = null;
                  workHours = 0;
                }
              }

              const checkInStr = checkInTime || '';
              const checkOutStr = checkOutTime || '';
              const hasCheckIn = !!checkInStr && checkInStr !== '00:00:00';
              const hasCheckOut = !!checkOutStr && checkOutStr !== '00:00:00' && checkOutStr !== checkInStr;

              const permission = await getApprovedPermission(record.pr_employee_id, attendanceDate);
              let permissionHours = 0;
              let targetHours = fullDayHours;
              let notes = '';

              if (permission) {
                permissionHours = getPermissionDurationHours(permission.pr_from_time, permission.pr_to_time);
              }

              // Determine base status based on work hours + permission hours
              const effectiveWorkHours = workHours + permissionHours;

              status = 'ABSENT';
              overtimeHours = 0;

              if (hasCheckIn && hasCheckOut) {
                const fullDayTarget = record.pr_full_day_hours || fullDayHours;
                const halfDayThreshold = fullDayTarget / 2;

                if (effectiveWorkHours >= fullDayTarget) {
                  status = 'PRESENT';
                  overtimeHours = Math.max(0, workHours - fullDayTarget);
                } else if (effectiveWorkHours >= halfDayThreshold) {
                  status = 'HALF_DAY';
                  notes += ' [HALF_DAY - Insufficient hours]';
                } else {
                  status = 'ABSENT';
                }
              } else if (hasCheckIn && !hasCheckOut) {
                const now = new Date();
                let rawIn = checkInStr.includes(' ') ? checkInStr.split(' ')[1] : checkInStr;
                const parts = rawIn.split(':');
                if (parts.length === 2) rawIn = `${rawIn}:00`;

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

              if (permissionHours > 0) {
                targetHours = fullDayHours - permissionHours;
                notes += ` [Permission: -${formatHoursToHM(permissionHours)}]`;
              }

              // 2. Check if Late: WorkHours < Target (no penalty-rule grace)
              let isLate = false;
              let lateOccurrenceCount: string | null = null;

              if (hasPenaltyRules) {
                if ((status === 'PRESENT' || status === 'HALF_DAY') && hasCheckOut) {
                  if (workHours < targetHours) {
                    isLate = true;
                    notes += ' [LATE (Duration)]';
                  }
                }
              }

              // Final Status Deduction
              let finalStatus = status;

              // Final safety: ABSENT records should never be 'Late'
              if (finalStatus === 'ABSENT') {
                isLate = false;
              }

              // Parse times for detail generation
              let checkInTimeForDetail: string | null = null;
              let checkOutTimeForDetail: string | null = null;
              if (hasCheckIn) {
                let rawIn = checkInStr.includes(' ') ? checkInStr.split(' ')[1] : checkInStr;
                const parts = rawIn.split(':');
                if (parts.length === 2) rawIn = `${rawIn}:00`;
                checkInTimeForDetail = rawIn;
              }
              if (hasCheckOut) {
                let rawOut = checkOutStr.includes(' ') ? checkOutStr.split(' ')[1] : checkOutStr;
                const parts = rawOut.split(':');
                if (parts.length === 2) rawOut = `${rawOut}:00`;
                checkOutTimeForDetail = rawOut;
              }

              overtimeHours = 0;
              if (finalStatus === 'PRESENT' && hasCheckOut && workHours > fullDayHours) {
                overtimeHours = Math.round((workHours - fullDayHours) * 100) / 100;
              } else {
                overtimeHours = 0;
              }

              const attendanceDetail = generateAttendanceDetail(
                checkInTime,
                checkOutTime,
                null, // No shift assignment
                workHours,
                fullDayHours,
                finalStatus as 'PRESENT' | 'ABSENT' | 'HALF_DAY' | 'LEAVE',
                isLate,
                false // No Early Exit logic for Duration based? Usually Late covers simplified logic.
              ) + notes;

              await conn.query(
                `
            UPDATE pr_attendance
            SET 
              pr_check_in = ?,
              pr_check_out = ?,
              pr_status = ?,
              pr_work_hours = ?,
              pr_overtime_hours = ?,
              pr_attendance_detail = ?,
              pr_is_late = ?,
              pr_is_early_exit = 0,
              pr_late_occurrence_count = ?,
              pr_penalty_days = 0,
              pr_penalty_reason = NULL,
              pr_pre_penalty_status = NULL,
              pr_pre_penalty_ot_hours = NULL
            WHERE pr_attendance_id = ?
            `,
                [checkInTime, checkOutTime, finalStatus, workHours, overtimeHours, attendanceDetail, isLate ? 1 : 0, lateOccurrenceCount, record.pr_attendance_id]
              );
              recalcEntries.push({ employeeId: record.pr_employee_id, date: attendanceDate });
            }
          } catch (recordError: any) {
            // Per-record error handling: log and continue processing remaining records
            const recId = record?.pr_attendance_id || 'unknown';
            const empId = record?.pr_employee_id || 'unknown';
            console.error(`[ATT-STEP5-RECORD-ERROR] attendance_id=${recId} employee_id=${empId}:`, recordError?.message);
            step5Errors.push(`emp=${empId} date=${record?.pr_attendance_date}: ${recordError?.message}`);
          }
        }
        if (recalcEntries.length > 0) {
          await recalculateEmployeesFromEarliestDates({
            companyId: pr_company_id,
            entries: recalcEntries,
            conn,
          });
        }
        // Final commit for remaining records in the recalculation phase
        await conn.commit();
        if (step5Errors.length > 0) {
          console.warn(`[ATT-STEP5-PARTIAL] ${step5Errors.length} record(s) failed during shift validation:`, step5Errors.slice(0, 5));
        }
      }

      try {
        const [postAttRows] = await conn.query<RowDataPacket[]>(
          `SELECT *, DATE_FORMAT(pr_attendance_date, '%Y-%m-%d') AS d
           FROM pr_attendance
           WHERE pr_company_id = ? AND DATE(pr_attendance_date) IN (?)`,
          [pr_company_id, uploadedDateArr]
        );
        const actorId = user?.userId ? String(user.userId) : (user?.username || 'SYSTEM');
        const insertLogs: ActivityLogBatchItem[] = postAttRows
          .filter((r: any) => !preExistingAttKeys.has(`${r.pr_employee_id}|${r.d}`))
          .map((r: any) => ({
            companyId: pr_company_id,
            moduleName: 'Biometric Attendance Import',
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
        console.error('[ActivityLogger] Failed to log biometric attendance INSERTs:', logErr);
      }
    }

    let message = `Attendance saved & updated successfully (Full Day = ${formatHoursToHM(fullDayHours)})`;
    if (missingEmpIds.length > 0) {
      message += ` | Warning: ${missingEmpIds.length} employee ID(s) not found in Employee Master: [${missingEmpIds.join(', ')}]. Their biometric logs were saved but attendance was NOT created.`;
    }

    const sortedDates = Array.from(uploadedDates).sort();
    return NextResponse.json({
      message,
      missingEmployees: missingEmpIds,
      importedStartDate: sortedDates[0] || null,
      importedEndDate: sortedDates[sortedDates.length - 1] || null
    });

  } catch (err: any) {
    if (conn) await conn.rollback();
    console.error('[ATT-IMPORT-ERROR]', err?.message, err?.sql);
    return NextResponse.json(
      { message: `Attendance import failed: ${err?.message || 'Unknown error'}` },
      { status: 500 }
    );
  } finally {
    if (conn) conn.release();
  }
}

declare global {
  var _autoAbsentLastRun: number | undefined;
}

const AUTO_ABSENT_INTERVAL_MS = 10 * 60 * 1000;

/** Fire-and-forget, at most once per interval per server process. */
function scheduleAutoAbsentMissedPunches() {
  const now = Date.now();
  if (globalThis._autoAbsentLastRun && now - globalThis._autoAbsentLastRun < AUTO_ABSENT_INTERVAL_MS) return;
  globalThis._autoAbsentLastRun = now;

  pool.query(`
    UPDATE pr_attendance
    SET pr_status = 'ABSENT',
        pr_attendance_detail = CASE
          WHEN pr_attendance_detail IS NULL OR pr_attendance_detail = '' THEN '[Missed Punch - Marked Absent after 24h]'
          WHEN pr_attendance_detail NOT LIKE '%[Missed Punch%' THEN CONCAT(pr_attendance_detail, ' [Missed Punch - Marked Absent after 24h]')
          ELSE pr_attendance_detail
        END
    WHERE pr_status != 'ABSENT'
      AND pr_status NOT IN ('HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'OD', 'ON_DUTY', 'LEAVE')
      AND (
        ((pr_check_in IS NOT NULL AND pr_check_in != '' AND pr_check_in != '00:00:00') AND (pr_check_out IS NULL OR pr_check_out = '' OR pr_check_out = '00:00:00' OR pr_check_out = pr_check_in))
        OR
        ((pr_check_out IS NOT NULL AND pr_check_out != '' AND pr_check_out != '00:00:00') AND (pr_check_in IS NULL OR pr_check_in = '' OR pr_check_in = '00:00:00'))
      )
      AND (pr_punch_records IS NULL OR pr_punch_records = '' OR (pr_punch_records NOT LIKE '%,%' AND pr_punch_records NOT LIKE '%"time"%'))
      AND TIMESTAMPDIFF(HOUR, CONCAT(pr_attendance_date, ' ', COALESCE(NULLIF(pr_check_in, ''), NULLIF(pr_check_out, ''), '00:00:00')), NOW()) >= 24
  `).catch((err: any) => {
    console.warn('[Attendance] Auto-absent update skipped:', err?.message || err);
  });
}

const BIO_PUNCH_MARKER = '__BIO_PUNCH_LOOKUP__';

/**
 * Resolves and unifies punchRecords for attendance rows using ONE indexed range query
 * (biometric_logs: pr_company_id + log_time). Ensures that biometric logs, mobile punches,
 * and checkIn/checkOut are merged seamlessly so morning punches and mobile punches coexist.
 */
async function fillBiometricPunchRecords(rows: RowDataPacket[]) {
  if (!rows || rows.length === 0) return;

  const companyIds = new Set<number>();
  let minDate = '';
  let maxDate = '';
  for (const r of rows) {
    if (r.pr_company_id == null || (r.employee_id == null && r.pr_business_id == null)) continue;
    companyIds.add(r.pr_company_id);
    if (!minDate || r.date < minDate) minDate = r.date;
    if (!maxDate || r.date > maxDate) maxDate = r.date;
  }
  if (companyIds.size === 0 || !minDate || !maxDate) return;

  const logsByKey = new Map<string, { id: number; seq: number; label: string; time: string; tag: string; mins: number; source: 'Face App' | 'Biometric' }[]>();
  const ownedBusinessIdsByCompany = new Map<number, Set<string>>();
  if (companyIds.size > 0) {
    const [empBizRows] = await pool.query<RowDataPacket[]>(
      `SELECT pr_company_id, pr_employee_id FROM pr_employee_master WHERE pr_company_id IN (?) AND pr_employee_id IS NOT NULL`,
      [[...companyIds]]
    );
    for (const eb of empBizRows) {
      const cId = Number(eb.pr_company_id);
      if (!ownedBusinessIdsByCompany.has(cId)) ownedBusinessIdsByCompany.set(cId, new Set());
      ownedBusinessIdsByCompany.get(cId)!.add(String(eb.pr_employee_id).trim());
    }

    const [logs] = await pool.query<RowDataPacket[]>(`
      SELECT biometric_log_id, employee_id, pr_company_id,
             col1, col2, col3, col4,
             DATE_FORMAT(log_time, '%Y-%m-%d') AS logDate,
             TIME_FORMAT(log_time, '%H:%i:%s') AS punchTime,
             CASE
               WHEN UPPER(col1) IN ('OUT', 'O') OR col4 = '1' THEN 'OUT'
               WHEN UPPER(col1) IN ('IN', 'I') OR (col4 = '0' AND col1 != '0') THEN 'IN'
               WHEN UPPER(col1) LIKE '%BREAK%OUT%' THEN 'BREAK_OUT'
               WHEN UPPER(col1) LIKE '%BREAK%IN%' THEN 'BREAK_IN'
               WHEN UPPER(col1) LIKE '%OT%OUT%' THEN 'OT_OUT'
               WHEN UPPER(col1) LIKE '%OT%IN%' THEN 'OT_IN'
               ELSE ''
             END AS punchTag,
             CONCAT(
               TIME(log_time),
               CASE
                 WHEN UPPER(col1) IN ('OUT', 'O') OR col4 = '1' THEN ' (OUT)'
                 WHEN UPPER(col1) IN ('IN', 'I') OR (col4 = '0' AND col1 != '0') THEN ' (IN)'
                 WHEN UPPER(col1) LIKE '%BREAK%OUT%' THEN ' (BREAK_OUT)'
                 WHEN UPPER(col1) LIKE '%BREAK%IN%' THEN ' (BREAK_IN)'
                 WHEN UPPER(col1) LIKE '%OT%OUT%' THEN ' (OT_OUT)'
                 WHEN UPPER(col1) LIKE '%OT%IN%' THEN ' (OT_IN)'
                 ELSE ''
               END
             ) AS label
      FROM biometric_logs
      WHERE pr_company_id IN (?)
        AND log_time >= ?
        AND log_time < DATE_ADD(?, INTERVAL 2 DAY)
      ORDER BY log_time ASC, biometric_log_id ASC
    `, [[...companyIds], minDate, maxDate]);

    logs.forEach((l, seq) => {
      const key = `${l.pr_company_id}|${l.employee_id}|${l.logDate}`;
      const list = logsByKey.get(key);
      const col1Upper = String(l.col1 || '').toUpperCase().trim();
      const isFaceAppLog =
        l.col2 == null &&
        l.col3 == null &&
        l.col4 == null &&
        (col1Upper === 'I' || col1Upper === 'O');
      const source: 'Face App' | 'Biometric' = isFaceAppLog ? 'Face App' : 'Biometric';
      const pTime = String(l.punchTime || '');
      const [hh = 0, mm = 0] = pTime.split(':').map(Number);
      const mins = (Number.isFinite(hh) ? hh : 0) * 60 + (Number.isFinite(mm) ? mm : 0);
      const entry = { id: l.biometric_log_id, seq, label: l.label, time: pTime, tag: l.punchTag, mins, source };
      if (list) list.push(entry);
      else logsByKey.set(key, [entry]);
    });
  }

  const parseMinutes = (t: string) => {
    const clean = t.replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
    const parts = clean.split(':').map(Number);
    return (parts[0] || 0) * 60 + (parts[1] || 0);
  };

  // Load multi-session manual/group entry records so Reports & Records reflect saved sessions
  const numericAttIds = Array.from(
    new Set(
      rows
        .map((r) => Number(r.pr_attendance_id))
        .filter((id) => Number.isInteger(id) && id > 0)
    )
  );
  const sessionsByAttId = new Map<number, Array<{ pr_check_in: string | null; pr_check_out: string | null }>>();
  if (numericAttIds.length > 0) {
    try {
      const [sessionRows] = await pool.query<RowDataPacket[]>(
        `SELECT pr_attendance_id, pr_check_in, pr_check_out
         FROM pr_attendance_sessions
         WHERE pr_attendance_id IN (?)
         ORDER BY pr_session_id ASC`,
        [numericAttIds]
      );
      for (const s of sessionRows) {
        const attId = Number(s.pr_attendance_id);
        if (!sessionsByAttId.has(attId)) sessionsByAttId.set(attId, []);
        sessionsByAttId.get(attId)!.push({
          pr_check_in: s.pr_check_in,
          pr_check_out: s.pr_check_out,
        });
      }
    } catch (err) {
      console.warn('[Attendance] pr_attendance_sessions lookup skipped:', err);
    }
  }

  for (const r of rows) {
    const ownedBizIds = ownedBusinessIdsByCompany.get(Number(r.pr_company_id));
    const bizIdStr = r.pr_business_id != null ? String(r.pr_business_id).trim() : null;
    const pkIdStr = r.employee_id != null ? String(r.employee_id).trim() : null;
    const attEmpIdStr = r.pr_employee_id != null ? String(r.pr_employee_id).trim() : null;
    const dateYmd = String(r.date || '').split('T')[0];
    const isShortDay = r.pr_is_saturday_short_day !== 0 && isDateMatchingShortDay(dateYmd, r.pr_short_days as any, r.pr_is_saturday_short_day as any);
    const effShiftStart = isShortDay ? (r.pr_saturday_start_time || r.shiftStart) : r.shiftStart;
    const effShiftEnd = isShortDay ? (r.pr_saturday_end_time || r.shiftEnd) : r.shiftEnd;
    const rowShiftNight = Boolean(
      !isShortDay && (
        Number(r.pr_is_night_shift) === 1 ||
        (effShiftStart && effShiftEnd && parseMinutes(String(effShiftEnd)) < parseMinutes(String(effShiftStart)))
      )
    );
    const detailLowerRow = String(r.attendanceDetail || '').toLowerCase();
    const cinRowValid = r.checkIn && r.checkIn !== '-' && r.checkIn !== '00:00:00';
    const coutRowValid = r.checkOut && r.checkOut !== '-' && r.checkOut !== '00:00:00';
    const isNightRow =
      rowShiftNight ||
      detailLowerRow.includes('night') ||
      detailLowerRow.includes('+1 day') ||
      Boolean(cinRowValid && coutRowValid && parseMinutes(String(r.checkOut)) < parseMinutes(String(r.checkIn)));
    const nightCutoffMins = isNightRow
      ? (getShiftNightCutoffMinutes({
          pr_start_time: effShiftStart ? String(effShiftStart) : null,
          pr_end_time: effShiftEnd ? String(effShiftEnd) : null,
          pr_is_night_shift: true,
        }) ?? 720)
      : null;

    const bizLogs = r.pr_business_id != null
      ? (logsByKey.get(`${r.pr_company_id}|${r.pr_business_id}|${r.date}`) || [])
      : [];

    const empKeys: Array<string | number> = [];
    if (r.pr_business_id != null) {
      empKeys.push(r.pr_business_id);
    }
    // Only fall back to internal PK id when business ID has no logs AND row itself is keyed by PK (or business ID is missing) without colliding with another employee
    if (
      bizLogs.length === 0 &&
      r.employee_id != null &&
      pkIdStr !== bizIdStr &&
      (!bizIdStr || (attEmpIdStr === pkIdStr && !ownedBizIds?.has(pkIdStr!)))
    ) {
      empKeys.push(r.employee_id);
    }
    const seen = new Set<number>();
    const nextDateYmd = isNightRow ? shiftYMD(dateYmd, 1) : '';
    const bioLogs = empKeys
      .flatMap((emp) => {
        const dayLogs = (logsByKey.get(`${r.pr_company_id}|${emp}|${dateYmd}`) || [])
          .filter((l) => nightCutoffMins === null || l.mins >= nightCutoffMins)
          .map((l) => ({ ...l, dayOffset: 0 }));
        if (!isNightRow || !nextDateYmd) return dayLogs;
        const morningLogs = (logsByKey.get(`${r.pr_company_id}|${emp}|${nextDateYmd}`) || [])
          .filter((l) => l.mins < (nightCutoffMins ?? 720))
          .map((l) => ({ ...l, dayOffset: 1 }));
        return dayLogs.concat(morningLogs);
      })
      .filter((l) => (seen.has(l.id) ? false : (seen.add(l.id), true)))
      .sort((a, b) => (a.dayOffset - b.dayOffset) || (a.seq - b.seq));

    const attIdNum = Number(r.pr_attendance_id);
    const savedSessions = Number.isInteger(attIdNum) ? (sessionsByAttId.get(attIdNum) || []) : [];
    const detailStr = String(r.attendanceDetail || '');
    const updatedByStr = String(r.pr_updated_by || '').toUpperCase();
    const createdByStr = String(r.pr_created_by || '').toUpperCase();
    const stUpper = String(r.status || '').toUpperCase().trim();
    const isPunchStatus = [
      '',
      'PRESENT',
      'HALF_DAY',
      'MISSED_IN',
      'MISSED_OUT',
      'MISSING_IN',
      'MISSING_OUT',
      'MISSING',
      'NOT_RECORDED',
    ].includes(stUpper);

    const isManualOrEdited =
      savedSessions.length > 0 ||
      updatedByStr === 'MANUAL_ENTRY' ||
      updatedByStr === 'GROUP_ENTRY' ||
      updatedByStr === 'MANUAL_PUNCH_EDIT' ||
      createdByStr === 'MANUAL_ENTRY' ||
      createdByStr === 'GROUP_ENTRY' ||
      detailStr.includes('Manual Entry') ||
      detailStr.includes('Group Entry') ||
      detailStr.includes('Manual Punch Edit');

    if (savedSessions.length > 0 && isPunchStatus) {
      const sessionInputs = savedSessions.map((s) => ({
        check_in_time: s.pr_check_in,
        check_out_time: s.pr_check_out,
      }));
      const sessionJson = buildManualPunchRecordsJson({
        hasNoPunches: false,
        sessions: sessionInputs,
        checkIn: r.checkIn,
        checkOut: r.checkOut,
      });
      if (sessionJson) {
        r.punchRecords = sessionJson;
        const parsedSessionPunches = JSON.parse(sessionJson) as Array<{ time: string; tag: 'IN' | 'OUT' }>;
        let sessionDayOffset = 0;
        let prevSessionMins: number | null = null;
        const sessionDirectionalInputs: RawDirectionalPunch[] = parsedSessionPunches.map((p) => {
          const [hh = 0, mm = 0] = String(p.time || '').split(':').map(Number);
          const curMins = Number.isFinite(hh) && Number.isFinite(mm) ? hh * 60 + mm : null;
          if (curMins !== null) {
            if (prevSessionMins !== null && curMins < prevSessionMins - 1) {
              sessionDayOffset += 1;
            }
            prevSessionMins = curMins;
          }
          return { time: p.time, tag: p.tag, dayOffset: sessionDayOffset };
        });
        const normSession = normalizeDirectionalPunches(sessionDirectionalInputs, {
          isNight: sessionDayOffset > 0 || Boolean(r.pr_is_night_shift),
        });
        if (normSession.firstIn) r.checkIn = normSession.firstIn;
        if (normSession.lastOut) r.checkOut = normSession.lastOut;
        if (normSession.firstIn && normSession.lastOut) {
          r.is_missed_punch = 0;
          if (['MISSED_IN', 'MISSED_OUT', 'MISSING_IN', 'MISSING_OUT'].includes(stUpper)) {
            const workedHrs = Math.round((normSession.insideSeconds / 3600) * 100) / 100;
            const fullTarget = parseFloat(r.pr_full_day_hours) || 0;
            r.workHours = workedHrs;
            if (fullTarget > 0) {
              r.status = workedHrs >= fullTarget ? 'PRESENT' : workedHrs >= fullTarget * 0.5 ? 'HALF_DAY' : 'ABSENT';
            }
          }
        }
      }
    } else if (isManualOrEdited) {
      if (!isPunchStatus) {
        if (r.punchRecords === BIO_PUNCH_MARKER) r.punchRecords = null;
      } else if (r.punchRecords === BIO_PUNCH_MARKER) {
        r.punchRecords = buildManualPunchRecordsJson({
          hasNoPunches: false,
          checkIn: r.checkIn,
          checkOut: r.checkOut,
        });
      }
    } else if (r.punchRecords === BIO_PUNCH_MARKER) {
      r.punchRecords = bioLogs.length > 0 ? bioLogs.map((l) => l.label).join(', ') : null;
    } else if (r.punchRecords && typeof r.punchRecords === 'string') {
      // If punch records exist (e.g. from MOBILE_FACE), merge with biometric logs and checkIn/checkOut
      const existingItems: { time: string; tag: string; label: string; dayOffset: number }[] = [];
      const trimmed = r.punchRecords.trim();
      const cinClean = (r.checkIn && r.checkIn !== '-' && r.checkIn !== '00:00:00') ? String(r.checkIn).trim() : null;
      const coutClean = (r.checkOut && r.checkOut !== '-' && r.checkOut !== '00:00:00') ? String(r.checkOut).trim() : null;
      const resolveItemDayOffset = (t: string, prevOffset: number, prevM: number | null, explicitOff?: number, explicitDate?: string) => {
        if (typeof explicitOff === 'number' && explicitOff > 0) return explicitOff;
        if (explicitDate && String(explicitDate).split('T')[0] > dateYmd) return 1;
        const m = parseMinutes(t);
        if (isNightRow && nightCutoffMins !== null) return m < nightCutoffMins ? 1 : 0;
        if (prevM !== null && m < prevM - 1) return prevOffset + 1;
        return prevOffset;
      };

      if (trimmed.startsWith('[')) {
        try {
          const parsed = JSON.parse(trimmed);
          if (Array.isArray(parsed)) {
            let curOff = 0;
            let prevM: number | null = null;
            parsed.forEach((p: any) => {
              const t = p?.time || p?.punch_time || '';
              if (!t) return;
              const dir = (p?.tag || p?.direction || '').toString().toUpperCase();
              let tag = (dir === 'OUT' || dir === 'O') ? 'OUT' : (dir === 'IN' || dir === 'I') ? 'IN' : '';
              if (!tag) {
                if (coutClean && (t.startsWith(coutClean.slice(0, 5)) || coutClean.startsWith(t.slice(0, 5)))) tag = 'OUT';
                else if (cinClean && (t.startsWith(cinClean.slice(0, 5)) || cinClean.startsWith(t.slice(0, 5)))) tag = 'IN';
                else tag = 'IN';
              }
              curOff = resolveItemDayOffset(t, curOff, prevM, typeof p?.dayOffset === 'number' ? p.dayOffset : undefined, p?.date || p?.punch_date);
              prevM = parseMinutes(t);
              const isFaceSource = String(p?.source || '').toUpperCase().trim() === 'FACE';
              existingItems.push({ time: t, tag, label: `${t} (${tag})${isFaceSource ? ' ✓' : ''}`, dayOffset: curOff });
            });
          }
        } catch (e) {}
      } else {
        const parts = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
        let curOff = 0;
        let prevM: number | null = null;
        parts.forEach((p) => {
          const u = p.toUpperCase();
          const clean = p.replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
          let tag = '';
          if (u.includes('(O)') || u.includes('(OUT)')) {
            tag = 'OUT';
          } else if (u.includes('(I)') || u.includes('(IN)')) {
            tag = 'IN';
          } else if (coutClean && (clean.startsWith(coutClean.slice(0, 5)) || coutClean.startsWith(clean.slice(0, 5)))) {
            tag = 'OUT';
          } else if (cinClean && (clean.startsWith(cinClean.slice(0, 5)) || cinClean.startsWith(clean.slice(0, 5)))) {
            tag = 'IN';
          } else {
            tag = 'IN';
          }
          if (clean) {
            curOff = resolveItemDayOffset(clean, curOff, prevM);
            prevM = parseMinutes(clean);
            existingItems.push({ time: clean, tag, label: `${clean} (${tag})`, dayOffset: curOff });
          }
        });
      }

      // Merge bioLogs if missing
      for (const b of bioLogs) {
        const timeShort = b.time.slice(0, 5);
        if (!existingItems.some((e) => e.dayOffset === b.dayOffset && (e.time.startsWith(timeShort) || timeShort.startsWith(e.time.slice(0, 5))))) {
          const isOut = b.tag === 'OUT' || (!b.tag && coutClean && (b.time.startsWith(coutClean.slice(0, 5)) || coutClean.startsWith(timeShort)));
          const bTag = isOut ? 'OUT' : (b.tag || 'IN');
          const bLabel = b.label && (b.label.includes('(IN)') || b.label.includes('(OUT)')) ? b.label : `${b.time} (${bTag})`;
          existingItems.push({ time: b.time, tag: bTag, label: bLabel, dayOffset: b.dayOffset });
        }
      }

      // Merge checkIn if missing
      if (cinClean) {
        const cinShort = cinClean.slice(0, 5);
        const cinOff = isNightRow && nightCutoffMins !== null && parseMinutes(cinClean) < nightCutoffMins ? 1 : 0;
        if (!existingItems.some((e) => e.dayOffset === cinOff && (e.time.startsWith(cinShort) || cinShort.startsWith(e.time.slice(0, 5))))) {
          existingItems.push({ time: cinClean, tag: 'IN', label: `${cinClean} (IN)`, dayOffset: cinOff });
        }
      }

      // Merge checkOut if missing
      if (coutClean && coutClean !== cinClean) {
        const coutShort = coutClean.slice(0, 5);
        const coutOff = isNightRow && ((nightCutoffMins !== null && parseMinutes(coutClean) < nightCutoffMins) || (cinClean != null && parseMinutes(coutClean) < parseMinutes(cinClean))) ? 1 : 0;
        if (!existingItems.some((e) => e.dayOffset === coutOff && (e.time.startsWith(coutShort) || coutShort.startsWith(e.time.slice(0, 5))))) {
          existingItems.push({ time: coutClean, tag: 'OUT', label: `${coutClean} (OUT)`, dayOffset: coutOff });
        }
      }

      if (existingItems.length > 0) {
        existingItems.sort((a, b) => (a.dayOffset * 1440 + parseMinutes(a.time)) - (b.dayOffset * 1440 + parseMinutes(b.time)));

        // NOTE: Never convert a second/subsequent IN punch to OUT if employee only punched IN!
        r.punchRecords = existingItems.map((e) => e.label).join(', ');
      }
    } else if (!r.punchRecords && (r.checkIn || r.checkOut)) {
      const items: string[] = [];
      if (r.checkIn && r.checkIn !== '-' && r.checkIn !== '00:00:00') items.push(`${r.checkIn} (IN)`);
      if (r.checkOut && r.checkOut !== '-' && r.checkOut !== '00:00:00' && r.checkOut !== r.checkIn) items.push(`${r.checkOut} (OUT)`);
      if (items.length > 0) r.punchRecords = items.join(', ');
    }

    // Ensure checkIn / checkOut and effective work status are resolved when punchRecords exist
    if (r.punchRecords && r.punchRecords !== '-') {
      let partsWithOff: Array<{ label: string; explicitOffset?: number }> = [];
      const prTrimmed = String(r.punchRecords).trim();
      if (prTrimmed.startsWith('[')) {
        try {
          const parsedArr = JSON.parse(prTrimmed);
          if (Array.isArray(parsedArr)) {
            partsWithOff = parsedArr
              .map((p: { time?: string; punch_time?: string; tag?: string; direction?: string; dayOffset?: number; date?: string; punch_date?: string }): { label: string; explicitOffset?: number } | null => {
                const t = p?.time || p?.punch_time || '';
                const d = (p?.tag || p?.direction || '').toString().toUpperCase();
                const tag = (d === 'OUT' || d === 'O') ? 'OUT' : (d === 'IN' || d === 'I') ? 'IN' : '';
                if (!t) return null;
                const expOff = typeof p?.dayOffset === 'number' && p.dayOffset > 0
                  ? p.dayOffset
                  : ((p?.date || p?.punch_date) && String(p?.date || p?.punch_date).split('T')[0] > dateYmd ? 1 : undefined);
                return { label: tag ? `${t} (${tag})` : String(t), explicitOffset: expOff };
              })
              .filter((x): x is { label: string; explicitOffset?: number } => x !== null);
          }
        } catch {}
      }
      if (partsWithOff.length === 0) {
        partsWithOff = prTrimmed.split(',').map((s: string) => s.trim()).filter(Boolean).map((label) => ({ label }));
      }
      const parts = partsWithOff.map((x) => x.label);
      if (parts.length > 0) {
        // Resolve directional punch normalization when explicit IN/OUT tags exist
        let curPartOffset = 0;
        let prevPartMins: number | null = null;
        const parsedDirectional = partsWithOff
          .map(({ label: partStr, explicitOffset }): RawDirectionalPunch | null => {
            const u = partStr.toUpperCase();
            const isOut = u.includes('(OUT)') || u.includes('(O)');
            const isIn = u.includes('(IN)') || u.includes('(I)');
            const t = partStr.replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
            if (!t) return null;
            const m = parseMinutes(t);
            if (typeof explicitOffset === 'number') {
              curPartOffset = explicitOffset;
            } else if (isNightRow && nightCutoffMins !== null) {
              curPartOffset = m < nightCutoffMins ? 1 : 0;
            } else if (prevPartMins !== null && m < prevPartMins - 1) {
              curPartOffset += 1;
            }
            prevPartMins = m;
            return { time: t, tag: isOut ? 'OUT' : isIn ? 'IN' : '', dayOffset: curPartOffset };
          })
          .filter((p): p is RawDirectionalPunch => p !== null);
        const allPartsExplicit = parsedDirectional.length > 0 && parsedDirectional.every((p) => p.tag === 'IN' || p.tag === 'OUT');
        const normBiometric = allPartsExplicit
          ? normalizeDirectionalPunches(parsedDirectional, {
              isNight: isNightRow || parsedDirectional.some((p) => (p.dayOffset || 0) > 0),
            })
          : null;

        if (normBiometric) {
          // Explicit IN/OUT tags: never treat OUT-only punches as check-in (even if DB checkIn was pre-populated)
          if (normBiometric.firstIn) {
            if (!r.checkIn || r.checkIn === '-' || r.checkIn === '00:00:00') {
              r.checkIn = normBiometric.firstIn;
            }
          } else if (normBiometric.lastOut) {
            r.checkIn = null;
          }
          if (normBiometric.lastOut) {
            if (!r.checkOut || r.checkOut === '-' || r.checkOut === '00:00:00') {
              r.checkOut = normBiometric.lastOut;
            }
          } else if (normBiometric.firstIn) {
            r.checkOut = null;
          }
        } else {
          const firstIsOut = parts[0].toUpperCase().includes('(OUT)') || parts[0].toUpperCase().includes('(O)');
          const firstPunch = parts[0].replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
          const lastPunch = parts[parts.length - 1].replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();

          if (parts.length === 1) {
            if (firstIsOut) {
              // Explicit single OUT punch: checkOut is set, checkIn remains empty/null
              if (!r.checkOut || r.checkOut === '-' || r.checkOut === '00:00:00') {
                r.checkOut = firstPunch;
              }
              if (r.checkIn === firstPunch) {
                r.checkIn = null;
              }
            } else {
              // Explicit single IN punch or default single punch
              if (!r.checkIn || r.checkIn === '-' || r.checkIn === '00:00:00') {
                r.checkIn = firstPunch;
              }
            }
          } else {
            // Multiple punches
            if ((!r.checkIn || r.checkIn === '-' || r.checkIn === '00:00:00') && !firstIsOut) {
              r.checkIn = firstPunch;
            }
            const hasExplicitOutInParts = parts.some(p => p.toUpperCase().includes('(OUT)') || p.toUpperCase().includes('(O)'));
            if ((!r.checkOut || r.checkOut === '-' || r.checkOut === '00:00:00') && hasExplicitOutInParts) {
              const outPart = parts.slice().reverse().find(p => p.toUpperCase().includes('(OUT)') || p.toUpperCase().includes('(O)'));
              if (outPart) {
                const cleanOutTime = outPart.replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
                if (cleanOutTime && (cleanOutTime !== firstPunch || firstIsOut)) {
                  r.checkOut = cleanOutTime;
                }
              }
            } else if (!r.checkOut || r.checkOut === '-' || r.checkOut === '00:00:00') {
              const lastIsExplicitIn = /\((IN|I)\)/i.test(parts[parts.length - 1] || '');
              if (lastPunch && lastPunch !== firstPunch && !lastIsExplicitIn) {
                r.checkOut = lastPunch;
              }
            }
          }
        }

        // Calculate workHours and status if absent/empty/missed and both punches exist
        if (r.checkIn && r.checkOut && r.checkIn !== '-' && r.checkOut !== '-' && r.checkIn !== r.checkOut) {
          let hrs = 0;
          if (normBiometric) {
            hrs = normBiometric.sessions.length > 0
              ? Math.round((normBiometric.insideSeconds / 3600) * 100) / 100
              : 0;
          } else {
            const inM = parseMinutes(r.checkIn);
            const outM = parseMinutes(r.checkOut);
            let diff = outM - inM;
            if (diff < 0) diff += 1440;
            hrs = Math.round((diff / 60) * 100) / 100;
          }
          const currSt = String(r.status || '').toUpperCase().trim();
          const wasMissed = ['MISSED_IN', 'MISSED_OUT', 'MISSING_IN', 'MISSING_OUT', 'MISSING'].includes(currSt);
          // Always update workHours from recalculated punch data (HH:MM only, ignoring :SS seconds)
          // so backend OT calculations use the same precision as the Report UI.
          if (wasMissed || !r.workHours || parseFloat(r.workHours) === 0 || Math.abs(hrs - parseFloat(r.workHours)) > 0.005) {
            r.workHours = hrs;
          }
          if (wasMissed) {
            r.is_missed_punch = 0;
          }
          const fullTarget = parseFloat(r.pr_full_day_hours) || 0;
          if (!hasAttendancePenaltyDemotion(r) && fullTarget > 0 && ['ABSENT', 'MISSING', 'MISSED_IN', 'MISSED_OUT', 'MISSING_IN', 'MISSING_OUT', 'NOT_RECORDED', 'NOT_MARKED', ''].includes(currSt)) {
            const effHrs = parseFloat(r.workHours) || hrs;
            if (effHrs >= fullTarget) {
              r.status = 'PRESENT';
            } else if (effHrs >= fullTarget * 0.5) {
              r.status = 'HALF_DAY';
            } else {
              r.status = 'ABSENT';
            }
          }
        } else if ((r.checkIn && (!r.checkOut || r.checkOut === '-' || r.checkOut === '00:00:00')) ||
                   (r.checkOut && (!r.checkIn || r.checkIn === '-' || r.checkIn === '00:00:00'))) {
          const currSt = String(r.status || '').toUpperCase().trim();
          if (!['HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'LEAVE', 'OD', 'ON_DUTY'].includes(currSt)) {
            const hasInVal = Boolean(r.checkIn && r.checkIn !== '-' && r.checkIn !== '00:00:00');
            const rDateStr = r.date ? String(r.date).split('T')[0] : '';
            const todayIsoBio = new Date().toLocaleDateString('en-CA');
            const isPastBio = Boolean(rDateStr && rDateStr < todayIsoBio);
            if (hasInVal && !isPastBio) {
              r.status = 'PRESENT';
              r.is_missed_punch = 0;
            } else {
              r.status = hasInVal ? 'MISSED_OUT' : (isPastBio ? 'MISSED_IN' : 'MISSING_IN');
              r.is_missed_punch = 1;
            }
            r.workHours = 0;
            r.otHours = 0;
          }
        }
      }
    }

    // Resolve punch source(s): Biometric, Face App, Manual Entry
    const hasRowPunches =
      Boolean(r.punchRecords && r.punchRecords !== '-' && r.punchRecords !== BIO_PUNCH_MARKER) ||
      hasAttendancePunchTime(r.checkIn) ||
      hasAttendancePunchTime(r.checkOut) ||
      bioLogs.length > 0;
    const punchSourcesSet = new Set<'Biometric' | 'Face App' | 'Manual Entry'>();
    if (hasRowPunches || isManualOrEdited) {
      if (isManualOrEdited) {
        punchSourcesSet.add('Manual Entry');
      }
      if (createdByStr === 'MOBILE_FACE' || updatedByStr === 'MOBILE_FACE') {
        punchSourcesSet.add('Face App');
      }
      if (
        createdByStr === 'BIOMETRIC_DIRECT_SYNC' ||
        createdByStr === 'FIND_DEVICE_IMPORT' ||
        createdByStr === 'DAT_UPLOAD' ||
        createdByStr === 'BIOMETRIC_SYNC' ||
        updatedByStr === 'BIOMETRIC_DIRECT_SYNC' ||
        updatedByStr === 'FIND_DEVICE_IMPORT' ||
        updatedByStr === 'DAT_UPLOAD' ||
        updatedByStr === 'BIOMETRIC_SYNC'
      ) {
        punchSourcesSet.add('Biometric');
      }
      for (const b of bioLogs) {
        punchSourcesSet.add(b.source);
      }
    }
    const punchSources = Array.from(punchSourcesSet);
    r.punchSources = punchSources;
    r.punchSource = punchSources.length > 0 ? punchSources.join(' + ') : null;
  }
}

export async function GET(req: NextRequest) {
  await ensurePenaltySchema();
  // 🛡️ RBAC Check
  const { authenticated, user } = verifyAuth(req);
  if (!authenticated) {
    return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
  }

  const clientTypeHeader = (req.headers.get('x-client-type') || '').toLowerCase();
  const userAgent = (req.headers.get('user-agent') || '').toLowerCase();
  const isMobileClient = clientTypeHeader === 'mobile'
    || userAgent.includes('okhttp')
    || userAgent.includes('expo')
    || userAgent.includes('react-native')
    || (user?.role || '').toUpperCase() === 'EMPLOYEE';

  if (!isMobileClient) {
    const hasPermissionFlag = (await checkPermission(user, 'ATTENDANCE', 'view')) ||
      (await checkPermission(user, 'ATTENDANCE_RECORDS', 'view')) ||
      (await checkPermission(user, 'DEPARTMENT_HISTORY', 'view'));
    if (!hasPermissionFlag) {
      return NextResponse.json({ message: 'Permission Denied: Cannot view attendance data' }, { status: 403 });
    }
  }

  try {
    // Persist missed-punch → ABSENT in the background (throttled). The SELECT below already derives
    // the ABSENT status on the fly, so the response does not depend on this write completing.
    scheduleAutoAbsentMissedPunches();
    await ensureCompanyAutoSundayCol(pool);

    const { searchParams } = new URL(req.url);
    const reqCompanyId = searchParams.get('companyId') || searchParams.get('company_id') || req.headers.get('x-company-id');
    const isSuperUser = ['ADMIN', 'SUPERADMIN', 'OWNER'].includes((user.role || '').toUpperCase());
    const companyId = reqCompanyId || (!isSuperUser && user.companyId ? String(user.companyId) : undefined);
    let employeeId = searchParams.get('employeeId') || searchParams.get('employee_id');
    if (!employeeId && (user.role || '').toUpperCase() === 'EMPLOYEE' && user.employeeId) {
      employeeId = String(user.employeeId);
    }
    const status = searchParams.get('status');
    const dateParam = searchParams.get('date');
    const startDate = searchParams.get('startDate') || dateParam;
    const endDate = searchParams.get('endDate') || dateParam;
    const departmentId = searchParams.get('departmentId') || searchParams.get('department_id');
    const subdepartmentId = searchParams.get('subdepartmentId') || searchParams.get('subdepartment_id');
    const designationId = searchParams.get('designationId') || searchParams.get('designation_id');

    let effectiveStartDate = startDate;
    let effectiveEndDate = endDate;
    if (!effectiveStartDate && !effectiveEndDate) {
      const now = new Date();
      const firstDay = new Date(now.getFullYear(), now.getMonth(), 1);
      const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      effectiveStartDate = firstDay.toLocaleDateString('en-CA');
      effectiveEndDate = lastDay.toLocaleDateString('en-CA');
    } else if (effectiveStartDate && !effectiveEndDate) {
      effectiveEndDate = effectiveStartDate;
    } else if (!effectiveStartDate && effectiveEndDate) {
      effectiveStartDate = effectiveEndDate;
    }

    let query = `
      SELECT 
        a.pr_attendance_id,
        a.pr_employee_id,
        a.pr_company_id,
        DATE_FORMAT(a.pr_attendance_date, "%Y-%m-%d") as date,
        a.pr_check_in as checkIn,
        a.pr_check_out as checkOut,
        a.pr_work_hours as workHours,
        COALESCE(a.pr_overtime_hours, 0) as pr_overtime_hours,
        0 as pr_include_pre_shift_ot,
        0.00 as pr_min_working_hours,
        NULL as pr_max_ot_hours,
        NULL as pr_ot_interval_minutes,
        0 as pr_ot_rate_per_hour,
        NULL as pr_ot_from_date,
        COALESCE(e.pr_ot_applicable, 'NO') as emp_ot_applicable,
        DATE_FORMAT(e.pr_ot_date, '%Y-%m-%d') as emp_ot_date,
        COALESCE(
          NULLIF(comp.pr_full_day_hours, 0),
          NULLIF(a.pr_full_day_hours, 0),
          0
        ) as pr_full_day_hours,
        COALESCE(e.pr_ot_applicable, 'NO') as pr_ot_applicable,
        IF(COALESCE(e.pr_ot_applicable, 'NO') = 'YES', 1, 0) as is_ot_assigned,
        COALESCE(a.pr_overtime_hours, 0) as otHours,
        CASE 
          WHEN a.pr_status IN ('HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'OD', 'ON_DUTY', 'LEAVE', 'CASUAL_LEAVE', 'SICK_LEAVE', 'EARNED_LEAVE', 'UNPAID_LEAVE') OR a.pr_status LIKE '%LEAVE%' THEN a.pr_status
          WHEN a.pr_attendance_date = CURRENT_DATE() AND (a.pr_check_in IS NOT NULL AND a.pr_check_in != '' AND a.pr_check_in != '00:00:00') AND (a.pr_check_out IS NULL OR a.pr_check_out = '' OR a.pr_check_out = '00:00:00') THEN COALESCE(NULLIF(a.pr_status, 'ABSENT'), 'PRESENT')
          WHEN (
            ((a.pr_check_in IS NOT NULL AND a.pr_check_in != '' AND a.pr_check_in != '00:00:00') AND (a.pr_check_out IS NULL OR a.pr_check_out = '' OR a.pr_check_out = '00:00:00' OR a.pr_check_out = a.pr_check_in))
            OR
            ((a.pr_check_out IS NOT NULL AND a.pr_check_out != '' AND a.pr_check_out != '00:00:00') AND (a.pr_check_in IS NULL OR a.pr_check_in = '' OR a.pr_check_in = '00:00:00'))
          ) AND (a.pr_punch_records IS NULL OR a.pr_punch_records = '' OR (a.pr_punch_records NOT LIKE '%,%' AND a.pr_punch_records NOT LIKE '%"time"%'))
          THEN IF(a.pr_check_in IS NOT NULL AND a.pr_check_in != '' AND a.pr_check_in != '00:00:00', 'MISSED_OUT', 'MISSED_IN')
          ELSE a.pr_status
        END as status,
        a.pr_attendance_detail as attendanceDetail,
        NULL as holidayName,
        CASE
          WHEN a.pr_punch_records IS NOT NULL AND a.pr_punch_records != '' THEN a.pr_punch_records
          WHEN (a.pr_check_in IS NULL OR a.pr_check_in = '' OR a.pr_check_in = '00:00:00')
           AND (a.pr_check_out IS NULL OR a.pr_check_out = '' OR a.pr_check_out = '00:00:00') THEN NULL
          ELSE '${BIO_PUNCH_MARKER}'
        END as punchRecords,
        a.pr_is_late,
        a.pr_is_early_exit,
        a.pr_permission_usage_count,
        a.pr_late_occurrence_count,
        a.pr_early_exit_occurrence_count,
        COALESCE(a.pr_penalty_days, 0) AS pr_penalty_days,
        a.pr_penalty_reason,
        a.pr_pre_penalty_status,
        a.pr_created_at,
        a.pr_created_by,
        a.pr_updated_by,
        e.id AS employee_id,
        e.pr_first_name,
        e.pr_middle_name,
        e.pr_last_name,
        e.pr_employee_code,
        e.pr_employee_id AS pr_business_id,
        e.pr_department_id,
        d.pr_department_name,
        sub.pr_subcategory_name as pr_subdepartment_name,
        s.pr_start_time AS shiftStart,
        s.pr_end_time   AS shiftEnd,
        COALESCE(s.pr_grace_in_minutes, 0) AS shiftGraceIn,
        COALESCE(s.pr_grace_out_minutes, 0) AS shiftGraceOut,
        0 AS earlyExitGraceOut,
        lpr.pr_max_permissions_count,
        lpr.pr_permission_penalty_days,
        lpr.pr_late_occurrence_threshold,
        lpr.pr_early_exit_occurrence_threshold,
        s.pr_is_night_shift,
        s.pr_is_saturday_short_day,
        s.pr_short_days,
        s.pr_saturday_start_time,
        s.pr_saturday_end_time,
        s.pr_saturday_grace_out_minutes,
        s.pr_saturday_full_day_hours,
        ltm.pr_leave_name as leaveName,
        lr.pr_leave_duration as leaveDuration
      FROM pr_attendance a
      LEFT JOIN pr_employee_master e 
        ON ${sqlEmployeeJoinOn('a', 'e', { preference: 'business_first' })}
      LEFT JOIN pr_department_master d 
        ON e.pr_department_id = d.pr_department_id
      LEFT JOIN pr_department_subcategory_master sub 
        ON e.pr_subcategory_id = sub.pr_subcategory_id
      LEFT JOIN pr_company_master comp
        ON comp.pr_company_id = a.pr_company_id
      LEFT JOIN pr_late_penalty_rules lpr
        ON a.pr_company_id = lpr.pr_company_id AND lpr.pr_is_active = 1
      /* Bring in the active shift on that date, if any. */
      LEFT JOIN pr_shift_assignment sa 
        ON sa.pr_shift_assignment_id = (
          SELECT sa2.pr_shift_assignment_id
          FROM pr_shift_assignment sa2
          WHERE (sa2.pr_employee_id = a.pr_employee_id OR sa2.pr_employee_id = e.id)
            AND (sa2.pr_company_id = a.pr_company_id OR a.pr_company_id IS NULL)
            AND a.pr_attendance_date BETWEEN sa2.pr_from_date AND sa2.pr_to_date
            AND sa2.pr_is_active = 1
          ORDER BY sa2.pr_from_date DESC
          LIMIT 1
        )
      LEFT JOIN pr_shift_master s 
        ON s.pr_shift_id = sa.pr_shift_id
        AND s.pr_is_active = 1
      LEFT JOIN pr_leave_request lr
        ON lr.pr_leave_request_id = (
          SELECT lr2.pr_leave_request_id
          FROM pr_leave_request lr2
          WHERE (lr2.pr_employee_id = a.pr_employee_id OR lr2.pr_employee_id = e.id)
            AND a.pr_attendance_date BETWEEN lr2.pr_from_date AND lr2.pr_to_date
            AND lr2.pr_status = 'APPROVED'
          LIMIT 1
        )
      LEFT JOIN pr_leave_type_master ltm
        ON ltm.pr_leave_type_id = lr.pr_leave_type_id
      WHERE 1=1 
        AND (
          e.id IS NULL 
          OR e.pr_date_of_joining IS NULL 
          OR a.pr_attendance_date >= DATE(e.pr_date_of_joining)
          OR a.pr_check_in IS NOT NULL 
          OR a.pr_status IN ('PRESENT', 'HALF_DAY', 'OD', 'ON_DUTY', 'HOLIDAY', 'WEEK_OFF', 'WO')
          OR a.pr_status NOT IN ('ABSENT', 'NOT_RECORDED', 'MISSING')
          OR a.pr_attendance_detail LIKE '%Manual Entry%'
          OR a.pr_attendance_detail LIKE '%Group Entry%'
        )
        AND (e.id IS NULL OR e.pr_employee_type != 'DRIVER' OR e.pr_employee_type IS NULL)
        AND (e.id IS NULL OR e.pr_is_active = 1 OR e.pr_is_active IS NULL)
    `;
    const params: any[] = [];

    if (companyId) {
      query += ` AND a.pr_company_id = ? `;
      params.push(parseInt(companyId));
    }

    if (departmentId) {
      query += ` AND e.pr_department_id = ? `;
      params.push(parseInt(departmentId));
    }

    if (subdepartmentId) {
      query += ` AND e.pr_subcategory_id = ? `;
      params.push(parseInt(subdepartmentId));
    }

    if (designationId) {
      query += ` AND e.pr_designation_id = ? `;
      params.push(parseInt(designationId));
    }

    if (employeeId) {
      const empIdStr = String(employeeId).trim();
      const empIdNum = Number(employeeId);
      if (!isNaN(empIdNum) && empIdNum > 0) {
        query += ` AND (
          a.pr_employee_id = ? 
          OR CAST(a.pr_employee_id AS CHAR) = ? 
          OR e.pr_employee_id = ? 
          OR CAST(e.pr_employee_id AS CHAR) = ? 
          OR e.pr_employee_code = ?
        ) `;
        params.push(empIdNum, empIdStr, empIdNum, empIdStr, empIdStr);
      } else {
        query += ` AND (
          CAST(a.pr_employee_id AS CHAR) = ? 
          OR CAST(e.pr_employee_id AS CHAR) = ? 
          OR e.pr_employee_code = ?
        ) `;
        params.push(empIdStr, empIdStr, empIdStr);
      }
    }

    if (effectiveStartDate) {
      query += ` AND a.pr_attendance_date >= ? `;
      params.push(effectiveStartDate);
    }
    if (effectiveEndDate) {
      query += ` AND a.pr_attendance_date <= ? `;
      params.push(effectiveEndDate);
    }

    query += ` ORDER BY a.pr_attendance_date DESC, a.pr_employee_id ASC `;

    // Fetch attendance rows and active company holidays in parallel
    let holidayQuery = `
      SELECT
        pr_holiday_id,
        pr_company_id,
        pr_holiday_name,
        DATE_FORMAT(pr_holiday_date, '%Y-%m-%d') AS pr_holiday_date,
        pr_holiday_type,
        COALESCE(pr_holiday_session, 'FULL_DAY') AS pr_holiday_session,
        pr_applicable_branch,
        pr_is_active
      FROM pr_holiday_master
      WHERE pr_is_active = 1
    `;
    const holidayParams: any[] = [];
    if (companyId) {
      holidayQuery += ` AND pr_company_id = ? `;
      holidayParams.push(parseInt(companyId));
    }
    if (effectiveStartDate) {
      holidayQuery += ` AND pr_holiday_date >= ? `;
      holidayParams.push(effectiveStartDate);
    }
    if (effectiveEndDate) {
      holidayQuery += ` AND pr_holiday_date <= ? `;
      holidayParams.push(effectiveEndDate);
    }

    const runAttendanceQuery = async () => {
      try {
        return await pool.query<RowDataPacket[]>(query, params);
      } catch (err: any) {
        if (err?.code === 'ER_BAD_FIELD_ERROR' || err?.errno === 1054) {
          const fallbackSql = query
            .replace('s.pr_short_days,', '')
            .replace('s.pr_saturday_grace_out_minutes,', '')
            .replace('s.pr_saturday_full_day_hours,', '');
          return await pool.query<RowDataPacket[]>(fallbackSql, params);
        }
        throw err;
      }
    };

    const otRuleParams: any[] = [];
    let otRuleQuery = `
      SELECT otr.*,
             DATE_FORMAT(otr.pr_ot_date, '%Y-%m-%d') as pr_ot_date_str,
             DATE_FORMAT(otr.pr_created_at, '%Y-%m-%d') as pr_created_at_str
      FROM pr_overtime_rules otr
      WHERE otr.pr_attendance_id IS NULL
    `;
    const salRateParams: any[] = [];
    let salRateQuery = `
      SELECT pr_employee_id, pr_ot_rate_per_hour
      FROM pr_salary_structure
      WHERE pr_ot_rate_per_hour > 0
        AND pr_is_active = 1
        AND (pr_ot_applicable IS NULL OR UPPER(pr_ot_applicable) = 'YES')
    `;
    if (companyId) {
      otRuleQuery += ` AND (otr.pr_company_id = ? OR otr.pr_company_id IS NULL)`;
      otRuleParams.push(parseInt(companyId));
      salRateQuery += ` AND pr_company_id = ?`;
      salRateParams.push(parseInt(companyId));
    }
    otRuleQuery += ` ORDER BY CASE WHEN otr.pr_ot_date IS NOT NULL THEN 0 ELSE 1 END ASC, COALESCE(DATE(otr.pr_ot_date), DATE(otr.pr_created_at)) DESC, otr.pr_ot_rule_id DESC`;
    salRateQuery += ` ORDER BY pr_is_active DESC, pr_effective_from DESC, pr_salary_structure_id DESC`;

    const [[rows], [holidayRows], [otRuleRows], [salRateRows]] = await Promise.all([
      runAttendanceQuery(),
      pool.query<RowDataPacket[]>(holidayQuery, holidayParams),
      pool.query<RowDataPacket[]>(otRuleQuery, otRuleParams),
      pool.query<RowDataPacket[]>(salRateQuery, salRateParams),
    ]);

    const rulesByEmpKey = new Map<string, OvertimeRuleRecord[]>();
    const companyRulesByCompId = new Map<number, OvertimeRuleRecord[]>();
    for (const rule of otRuleRows) {
      if (rule.pr_employee_id != null && rule.pr_employee_id !== '') {
        const key = String(rule.pr_employee_id);
        if (!rulesByEmpKey.has(key)) rulesByEmpKey.set(key, []);
        rulesByEmpKey.get(key)!.push(rule as OvertimeRuleRecord);
          } else {
        const cId = Number(rule.pr_company_id || 0);
        if (!companyRulesByCompId.has(cId)) companyRulesByCompId.set(cId, []);
        companyRulesByCompId.get(cId)!.push(rule as OvertimeRuleRecord);
      }
    }

    const fallbackRateByEmpKey = new Map<string, number>();
    for (const sr of salRateRows) {
      if (sr.pr_employee_id != null && sr.pr_employee_id !== '') {
        const key = String(sr.pr_employee_id);
        const rateVal = parseFloat(String(sr.pr_ot_rate_per_hour || 0));
        if (!isNaN(rateVal) && rateVal > 0 && !fallbackRateByEmpKey.has(key)) {
          fallbackRateByEmpKey.set(key, rateVal);
        }
      }
    }

    const getEmpRulesAndFallback = (keys: Array<any>, compId?: number | null) => {
      const deduped = new Map<number, OvertimeRuleRecord>();
      let fallbackRate = 0;
      for (const rawKey of keys) {
        if (rawKey === null || rawKey === undefined || rawKey === '') continue;
        const k = String(rawKey);
        const list = rulesByEmpKey.get(k) || [];
        for (const r of list) {
          if (compId && r.pr_company_id && Number(r.pr_company_id) !== Number(compId)) continue;
          const rid = r.pr_ot_rule_id != null ? Number(r.pr_ot_rule_id) : -1;
          if (rid > 0) {
            deduped.set(rid, r);
          }
        }
        if (fallbackRate <= 0 && fallbackRateByEmpKey.has(k)) {
          fallbackRate = fallbackRateByEmpKey.get(k)!;
        }
      }
       // Also include company-wide rules for compId (or 0) so resolveEffectiveOvertimeRuleForDate can apply them to eligible staff
      const compList = (compId ? companyRulesByCompId.get(Number(compId)) : null) || companyRulesByCompId.get(0) || [];
      for (const cr of compList) {
        const rid = cr.pr_ot_rule_id != null ? Number(cr.pr_ot_rule_id) : -1;
        if (rid > 0 && !deduped.has(rid)) {
          deduped.set(rid, cr);
        }
      }
      const rules = Array.from(deduped.values());
      if (fallbackRate <= 0) {
        const rateRule = rules.find((r) => Number(r.pr_is_active) !== 0 && parseFloat(String(r.pr_ot_rate_per_hour || 0)) > 0);
        if (rateRule) fallbackRate = parseFloat(String(rateRule.pr_ot_rate_per_hour || 0));
      }
      return { rules, fallbackRate };
    };

    const holidaysByCompany = new Map<number, HolidayMasterLike[]>();
    const holidayDatesByCompany = new Map<number, Set<string>>();
    for (const h of holidayRows) {
      const cId = Number(h.pr_company_id);
      const hDate = normalizeHolidayDateStr(h.pr_holiday_date);
      if (!cId || !hDate) continue;
      if (!holidaysByCompany.has(cId)) holidaysByCompany.set(cId, []);
      holidaysByCompany.get(cId)!.push({ ...h, pr_holiday_date: hDate });
      if (!holidayDatesByCompany.has(cId)) holidayDatesByCompany.set(cId, new Set());
      holidayDatesByCompany.get(cId)!.add(hDate);
    }

    const evaluateRowOvertime = (r: RowDataPacket) => {
      const rDateStr = normalizeHolidayDateStr(r.date) || String(r.date || '');
      const { rules: empRules, fallbackRate } = getEmpRulesAndFallback(
        [r.employee_id, r.pr_business_id, r.pr_employee_id],
        r.pr_company_id ? Number(r.pr_company_id) : null
      );
      const resolvedRule = resolveEffectiveOvertimeRuleForDate(empRules, rDateStr, {
        empOtApplicable: r.emp_ot_applicable,
        empOtDate: r.emp_ot_date,
        storedOtHours: r.pr_overtime_hours,
        defaultRate: fallbackRate,
      });

      const fullTarget = parseFloat(String(r.pr_full_day_hours || 0)) || 0;
      const shiftPolicy: CentralizedShiftPolicy | null = (r.shiftStart && r.shiftEnd) ? {
        pr_start_time: r.shiftStart,
        pr_end_time: r.shiftEnd,
        pr_grace_out_minutes: Number(r.shiftGraceOut) || 0,
        pr_is_night_shift: r.pr_is_night_shift,
        pr_is_saturday_short_day: r.pr_is_saturday_short_day,
        pr_short_days: r.pr_short_days,
        pr_saturday_start_time: r.pr_saturday_start_time,
        pr_saturday_end_time: r.pr_saturday_end_time,
        pr_saturday_grace_out_minutes: r.pr_saturday_grace_out_minutes,
        pr_saturday_full_day_hours: r.pr_saturday_full_day_hours,
      } : null;

      const otEval = evaluateDailyAttendanceOvertime({
        date: rDateStr,
        status: r.status,
        checkIn: r.checkIn,
        checkOut: r.checkOut,
        workHours: r.workHours,
        storedOtHours: r.pr_overtime_hours,
        fullDayHours: fullTarget,
        attendanceDetail: r.attendanceDetail,
        shift: shiftPolicy,
        resolvedRule,
      });

      r.pr_ot_applicable = resolvedRule.isEligible ? 'YES' : 'NO';
      r.is_ot_assigned = otEval.isAssigned ? 1 : 0;
      r.otHours = otEval.eligibleOtHours;
      r.rawOtHours = otEval.rawOtHours;
      r.eligibleOtMinutes = otEval.eligibleOtMinutes;
      r.rawOtMinutes = otEval.rawOtMinutes;
      r.preShiftOtHours = otEval.preShiftOtHours;
      r.postShiftOtHours = otEval.postShiftOtHours;
      r.otRatePerHour = otEval.ratePerHour;
      r.otAmount = otEval.otAmount;
      r.otMessage = otEval.otMessage;
      r.otRemarks = otEval.remarks;
      r.pr_ot_from_date = resolvedRule.effectiveFromDate;
      r.pr_include_pre_shift_ot = resolvedRule.rule?.pr_include_pre_shift_ot ? 1 : 0;
      r.pr_min_working_hours = resolvedRule.rule?.pr_min_working_hours ?? 0;
      r.pr_max_ot_hours = resolvedRule.rule?.pr_max_ot_hours ?? null;
      r.pr_ot_interval_minutes = resolvedRule.rule?.pr_ot_interval_minutes ?? null;
      r.pr_ot_rate_per_hour = resolvedRule.ratePerHour;
    };

    // Merge biometric_logs & attendance sessions BEFORE missed-punch & OT evaluation
    // so partially synced pr_attendance rows (e.g. missing check-in with complete biometric_logs) evaluate accurately.
    await fillBiometricPunchRecords(rows);
    const dbRowCount = rows.length;

    // Fetch company settings to evaluate Sunday week-offs (including multi-period history)
    const [compSettings] = await pool.query<RowDataPacket[]>(
      `SELECT pr_company_id, pr_auto_sunday_week_off,
              DATE_FORMAT(pr_auto_sunday_week_off_until, '%Y-%m-%d') AS pr_auto_sunday_week_off_until,
              pr_auto_sunday_week_off_history
       FROM pr_company_master`
    );
    const autoSundayMap = new Map<number, AutoSundayCompanyLike>();
    for (const c of compSettings) {
      autoSundayMap.set(Number(c.pr_company_id), {
        pr_auto_sunday_week_off: Number(c.pr_auto_sunday_week_off || 0) === 1 ? 1 : 0,
        pr_auto_sunday_week_off_until: c.pr_auto_sunday_week_off_until || null,
        pr_auto_sunday_week_off_history: c.pr_auto_sunday_week_off_history ?? null,
      });
    }

    // Preload date-aware penalty rule timelines per company in rows
    const penaltyTimelineByCompany = new Map<number, (dateStr: string) => any>();
    const rowCompanyIds = Array.from(
      new Set(rows.map((r) => Number(r.pr_company_id)).filter((id) => Number.isFinite(id) && id > 0))
    );
    await Promise.all(
      rowCompanyIds.map(async (cId) => {
        const resolver = await resolveCompanyPenaltyRuleTimeline(cId);
        penaltyTimelineByCompany.set(cId, resolver);
      })
    );

    // Track existing rows and resolve department-aware holiday & date-aware Sunday overrides for empty-punch rows
    const todayIso = new Date().toLocaleDateString('en-CA');
    const existingKeys = new Set<string>();
    for (const r of rows) {
      const cId = Number(r.pr_company_id);
      const rDate = normalizeHolidayDateStr(r.date);
      const getPenaltyRuleForDate = penaltyTimelineByCompany.get(cId);
      if (getPenaltyRuleForDate && rDate) {
        const effRule = getPenaltyRuleForDate(rDate);
        if (!effRule.hasRule) {
          r.pr_max_permissions_count = null;
          r.pr_permission_penalty_days = null;
          r.pr_late_occurrence_threshold = null;
          r.pr_early_exit_occurrence_threshold = null;
        } else {
          r.pr_max_permissions_count = effRule.maxFreeCount;
          r.pr_permission_penalty_days = effRule.penaltyDays;
          r.pr_late_occurrence_threshold = effRule.lateThreshold;
          r.pr_early_exit_occurrence_threshold = effRule.earlyExitThreshold;
        }
      }
      if (r.pr_employee_id != null) existingKeys.add(`${cId}|${rDate}|${r.pr_employee_id}`);
      if (r.employee_id != null) existingKeys.add(`${cId}|${rDate}|${r.employee_id}`);
      if (r.pr_business_id != null) existingKeys.add(`${cId}|${rDate}|${r.pr_business_id}`);

      const compHolidays = holidaysByCompany.get(cId) || [];
      const matchedHoliday = findApplicableHolidayForEmployee(
        compHolidays,
        rDate,
        r.pr_department_name
      );
      const hasPunch = hasAttendancePunchTime(r.checkIn) || hasAttendancePunchTime(r.checkOut);
      const stUpper = String(r.status || '').toUpperCase().trim();
      if (matchedHoliday) {
        r.holidayName = matchedHoliday.pr_holiday_name;
        const holSession = String((matchedHoliday as any).pr_holiday_session || 'FULL_DAY').toUpperCase();
        const isHalfDayHol = holSession === 'MORNING_HALF' || holSession === 'EVENING_HALF';
        const isPaidHol = String(matchedHoliday.pr_holiday_type || 'PAID').toUpperCase() === 'PAID';
        const sessionLabel = holSession === 'MORNING_HALF' ? 'Morning Half' : holSession === 'EVENING_HALF' ? 'Evening Half' : '';

        if (isHalfDayHol && isPaidHol) {
          (r as any).isPaidHalfHoliday = true;
          (r as any).holidaySession = holSession;
        }

        if (isHalfDayHol && isPaidHol && stUpper === 'HALF_DAY' && !hasAttendancePenaltyDemotion(r)) {
          r.status = 'PRESENT';
          r.half_day_type = null;
          const holNote = `0.5d Work + 0.5d Paid Holiday (${sessionLabel}: ${matchedHoliday.pr_holiday_name})`;
          r.attendanceDetail = r.attendanceDetail ? `${r.attendanceDetail} | ${holNote}` : holNote;
        } else if (
          !hasPunch &&
          ['ABSENT', 'MISSING', 'NOT_RECORDED', 'HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', ''].includes(stUpper)
        ) {
          const holInfo = holidayStatusAndDetail(matchedHoliday.pr_holiday_name);
          r.status = holInfo.status;
          r.attendanceDetail = sessionLabel ? `${holInfo.detail} (${sessionLabel})` : holInfo.detail;
        }
      } else if (
        !hasPunch &&
        ['ABSENT', 'MISSING', 'NOT_RECORDED', ''].includes(stUpper) &&
        isSundayDateStr(rDate) &&
        isAutoSundayWeekOffForDate(autoSundayMap.get(cId), rDate)
      ) {
        r.status = 'WEEK_OFF';
        r.attendanceDetail = r.attendanceDetail || 'Weekly Off (Sunday)';
      }

      // Check for missed punches: single punch without checkout or checkin.
      // For today's date, an IN-only punch (waiting for evening check-out) stays PRESENT and is not flagged as missing.
      const hasIn = hasAttendancePunchTime(r.checkIn);
      const hasOut = hasAttendancePunchTime(r.checkOut);
      const isPast = Boolean(rDate && rDate < todayIso);
      if ((hasIn && !hasOut) || (!hasIn && hasOut)) {
        const stUpper = String(r.status || '').toUpperCase().trim();
        if (!['HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'LEAVE', 'OD', 'ON_DUTY'].includes(stUpper)) {
          if (hasIn && !hasOut && !isPast) {
            r.is_missed_punch = 0;
            r.status = 'PRESENT';
            if (!r.attendanceDetail) {
              r.attendanceDetail = 'Checked in (Active workday in progress)';
            }
          } else {
            r.is_missed_punch = 1;
            r.status = hasIn ? 'MISSED_OUT' : (isPast ? 'MISSED_IN' : 'MISSING_IN');
            if (!r.attendanceDetail) {
              r.attendanceDetail = hasIn ? 'Missed Check-out' : (isPast ? 'Missed Check-in' : 'Missing Check-in');
            }
          }
        }
      }

      // In Attendance Management, resolve the date-aware effective OT rule for this row's date
      // and evaluate OT via the single centralized daily evaluator.
      evaluateRowOvertime(r);
    }

    // Determine whether to synthesize full date range (for individual employee, mobile client, or employee self-service)
    const shouldSynthesizeRange = Boolean(employeeId) || isMobileClient || (user.role || '').toUpperCase() === 'EMPLOYEE';

    const companyIdsForEmps: number[] = [];
    if (companyId) {
      companyIdsForEmps.push(parseInt(companyId));
    } else if (user.companyId && !isSuperUser) {
      companyIdsForEmps.push(Number(user.companyId));
    } else {
      const setC = new Set<number>();
      for (const r of rows) {
        if (r.pr_company_id) setC.add(Number(r.pr_company_id));
      }
      for (const h of holidayRows) {
        if (h.pr_company_id) setC.add(Number(h.pr_company_id));
      }
      if (setC.size > 0) {
        companyIdsForEmps.push(...Array.from(setC));
      } else {
        companyIdsForEmps.push(...compSettings.map((c) => Number(c.pr_company_id)));
      }
    }

    // Synthesize attendance rows
    if (shouldSynthesizeRange || holidayRows.length > 0) {
      let empQuery = `
        SELECT
          e.id AS employee_id,
          e.pr_employee_id AS pr_business_id,
          e.pr_company_id,
          e.pr_first_name,
          e.pr_middle_name,
          e.pr_last_name,
          e.pr_employee_code,
          e.pr_department_id,
          d.pr_department_name,
          sub.pr_subcategory_name AS pr_subdepartment_name,
          DATE_FORMAT(e.pr_date_of_joining, '%Y-%m-%d') AS doj,
          COALESCE(
            NULLIF(comp.pr_full_day_hours, 0),
            0
          ) AS pr_full_day_hours,
          COALESCE(e.pr_ot_applicable, 'NO') as pr_ot_applicable,
          DATE_FORMAT(e.pr_ot_date, '%Y-%m-%d') as emp_ot_date,
          CASE
            WHEN COALESCE(e.pr_ot_applicable, 'NO') = 'YES' THEN 1
            ELSE 0
          END as is_ot_assigned
        FROM pr_employee_master e
        LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
        LEFT JOIN pr_department_subcategory_master sub ON e.pr_subcategory_id = sub.pr_subcategory_id
        LEFT JOIN pr_company_master comp ON comp.pr_company_id = e.pr_company_id
        WHERE (e.pr_is_active = 1 OR e.pr_is_active IS NULL)
          AND (e.pr_employee_type IS NULL OR e.pr_employee_type != 'DRIVER')
      `;
      const empParams: any[] = [];
      if (companyIdsForEmps.length > 0) {
        empQuery += ` AND e.pr_company_id IN (?) `;
        empParams.push(companyIdsForEmps);
      }

      if (departmentId) {
        empQuery += ` AND e.pr_department_id = ? `;
        empParams.push(parseInt(departmentId));
      }
      if (subdepartmentId) {
        empQuery += ` AND e.pr_subcategory_id = ? `;
        empParams.push(parseInt(subdepartmentId));
      }
      if (designationId) {
        empQuery += ` AND e.pr_designation_id = ? `;
        empParams.push(parseInt(designationId));
      }
      if (employeeId) {
        const empIdStr = String(employeeId).trim();
        const empIdNum = Number(employeeId);
        if (!isNaN(empIdNum) && empIdNum > 0) {
          empQuery += ` AND (e.pr_employee_id = ? OR CAST(e.pr_employee_id AS CHAR) = ? OR e.pr_employee_code = ?) `;
          empParams.push(empIdNum, empIdStr, empIdStr);
        } else {
          empQuery += ` AND (CAST(e.pr_employee_id AS CHAR) = ? OR e.pr_employee_code = ?) `;
          empParams.push(empIdStr, empIdStr);
        }
      }

      const [eligibleEmps] = await pool.query<RowDataPacket[]>(empQuery, empParams);

      if (shouldSynthesizeRange && effectiveStartDate && effectiveEndDate) {
        // Fetch approved leave requests for the range to correctly synthesize LEAVE days
        let leaveQuery = `
          SELECT
            lr.pr_employee_id,
            lr.pr_company_id,
            DATE_FORMAT(lr.pr_from_date, '%Y-%m-%d') as from_date,
            DATE_FORMAT(lr.pr_to_date, '%Y-%m-%d') as to_date,
            lr.pr_leave_duration,
            ltm.pr_leave_name
          FROM pr_leave_request lr
          LEFT JOIN pr_leave_type_master ltm ON ltm.pr_leave_type_id = lr.pr_leave_type_id
          WHERE lr.pr_status = 'APPROVED'
            AND lr.pr_from_date <= ? AND lr.pr_to_date >= ?
        `;
        const leaveParams: any[] = [effectiveEndDate, effectiveStartDate];
        if (companyId) {
          leaveQuery += ` AND lr.pr_company_id = ? `;
          leaveParams.push(parseInt(companyId));
        }
        if (employeeId) {
          const empIdStr = String(employeeId).trim();
          const empIdNum = Number(employeeId);
          if (!isNaN(empIdNum) && empIdNum > 0) {
            leaveQuery += ` AND (lr.pr_employee_id = ? OR CAST(lr.pr_employee_id AS CHAR) = ?) `;
            leaveParams.push(empIdNum, empIdStr);
          } else {
            leaveQuery += ` AND CAST(lr.pr_employee_id AS CHAR) = ? `;
            leaveParams.push(empIdStr);
          }
        }
        const [approvedLeaves] = await pool.query<RowDataPacket[]>(leaveQuery, leaveParams);

        const sNorm = normalizeHolidayDateStr(effectiveStartDate);
        const eNorm = normalizeHolidayDateStr(effectiveEndDate);

        if (sNorm && eNorm) {
          for (const emp of eligibleEmps) {
            const cId = Number(emp.pr_company_id);
            const compHolidays = holidaysByCompany.get(cId) || [];
            const autoSundayCfg = autoSundayMap.get(cId) ?? null;
            const empDoj = emp.doj ? normalizeHolidayDateStr(emp.doj) : null;
            const empAttId = emp.pr_business_id || emp.employee_id;

            const curr = new Date(`${sNorm}T00:00:00`);
            const last = new Date(`${eNorm}T00:00:00`);
            let iterCount = 0;
            while (curr <= last && iterCount < 400) {
              const y = curr.getFullYear();
              const m = String(curr.getMonth() + 1).padStart(2, '0');
              const day = String(curr.getDate()).padStart(2, '0');
              const dStr = `${y}-${m}-${day}`;
              const isSunday = curr.getDay() === 0;

              if (!empDoj || dStr >= empDoj) {
                const alreadyExists =
                  (emp.pr_business_id != null && existingKeys.has(`${cId}|${dStr}|${emp.pr_business_id}`)) ||
                  (emp.employee_id != null && existingKeys.has(`${cId}|${dStr}|${emp.employee_id}`));

                if (!alreadyExists) {
                  const matchedHoliday = findApplicableHolidayForEmployee(
                    compHolidays,
                    dStr,
                    emp.pr_department_name
                  );

                  const matchedLeave = approvedLeaves.find((l) => {
                    const lEmpId = String(l.pr_employee_id || '');
                    const matchesEmp = lEmpId === String(emp.employee_id) || lEmpId === String(emp.pr_business_id);
                    return matchesEmp && dStr >= l.from_date && dStr <= l.to_date;
                  });

                  let virtualStatus = 'ABSENT';
                  let virtualDetail = 'No Attendance Data Found';
                  let holidayName: string | null = null;
                  let leaveName: string | null = null;
                  let leaveDuration: string | null = null;

                  if (matchedHoliday) {
                    const mapped = holidayStatusAndDetail(matchedHoliday.pr_holiday_name);
                    virtualStatus = mapped.status;
                    virtualDetail = mapped.detail;
                    holidayName = matchedHoliday.pr_holiday_name || null;
                  } else if (matchedLeave) {
                    virtualStatus = 'LEAVE';
                    virtualDetail = matchedLeave.pr_leave_name || 'Approved Leave';
                    leaveName = matchedLeave.pr_leave_name || null;
                    leaveDuration = matchedLeave.pr_leave_duration || null;
                  } else if (isSunday && isAutoSundayWeekOffForDate(autoSundayCfg, dStr)) {
                    virtualStatus = 'WEEK_OFF';
                    virtualDetail = 'Sunday Week-Off';
                  } else {
                    virtualStatus = 'ABSENT';
                    virtualDetail = 'No Attendance Data Found';
                  }

                  const { rules: empSynthRules, fallbackRate: empSynthFallback } = getEmpRulesAndFallback(
                    [emp.employee_id, emp.pr_business_id],
                    cId
                  );
                  const synthResolved = resolveEffectiveOvertimeRuleForDate(empSynthRules, dStr, {
                    empOtApplicable: emp.pr_ot_applicable,
                    empOtDate: emp.emp_ot_date,
                    defaultRate: empSynthFallback,
                  });

                  rows.push({
                    pr_attendance_id: matchedHoliday
                      ? `hol-${matchedHoliday.pr_holiday_id}-${empAttId}-${dStr}`
                      : `v-${empAttId}-${dStr}`,
                    id: emp.employee_id,
                    pr_employee_id: empAttId,
                    employee_id: emp.employee_id,
                    pr_business_id: emp.pr_business_id,
                    pr_employee_code: emp.pr_employee_code,
                    pr_first_name: emp.pr_first_name,
                    pr_middle_name: emp.pr_middle_name,
                    pr_last_name: emp.pr_last_name,
                    pr_company_id: cId,
                    date: dStr,
                    checkIn: null,
                    checkOut: null,
                    workHours: 0,
                    pr_full_day_hours: emp.pr_full_day_hours,
                    otHours: 0,
                    pr_ot_applicable: synthResolved.isEligible ? 'YES' : 'NO',
                    is_ot_assigned: synthResolved.isEligible ? 1 : 0,
                    status: virtualStatus,
                    attendanceDetail: virtualDetail,
                    holidayName,
                    punchRecords: null,
                    pr_is_late: 0,
                    pr_is_early_exit: 0,
                    pr_permission_usage_count: null,
                    pr_late_occurrence_count: null,
                    pr_early_exit_occurrence_count: null,
                    pr_penalty_days: 0,
                    pr_penalty_reason: null,
                    pr_pre_penalty_status: null,
                    pr_created_at: null,
                    pr_created_by: 'AUTO_GENERATED',
                    pr_department_id: emp.pr_department_id,
                    pr_department_name: emp.pr_department_name,
                    pr_subdepartment_name: emp.pr_subdepartment_name,
                    shiftStart: null,
                    shiftEnd: null,
                    shiftGraceIn: 0,
                    shiftGraceOut: 0,
                    leaveName,
                    leaveDuration,
                  } as RowDataPacket);

                  existingKeys.add(`${cId}|${dStr}|${empAttId}`);
                  if (emp.employee_id) existingKeys.add(`${cId}|${dStr}|${emp.employee_id}`);
                  if (emp.pr_business_id) existingKeys.add(`${cId}|${dStr}|${emp.pr_business_id}`);
                }
              }

              curr.setDate(curr.getDate() + 1);
              iterCount++;
            }
          }
        }
      } else {
        // Fallback: only synthesize holidays for eligible active employees who have no pr_attendance row on holiday dates
        for (const emp of eligibleEmps) {
          const cId = Number(emp.pr_company_id);
          const compHolidays = holidaysByCompany.get(cId) || [];
          const datesSet = holidayDatesByCompany.get(cId);
          if (!datesSet || datesSet.size === 0) continue;

          for (const hDate of datesSet) {
            if (emp.doj && hDate < String(emp.doj)) continue;

            const alreadyExists =
              (emp.pr_business_id != null && existingKeys.has(`${cId}|${hDate}|${emp.pr_business_id}`)) ||
              (emp.employee_id != null && existingKeys.has(`${cId}|${hDate}|${emp.employee_id}`));
            if (alreadyExists) continue;

            const matchedHoliday = findApplicableHolidayForEmployee(
              compHolidays,
              hDate,
              emp.pr_department_name
            );
            if (!matchedHoliday) continue;

            const holInfo = holidayStatusAndDetail(matchedHoliday.pr_holiday_name);
            const empAttId = emp.pr_business_id || emp.employee_id;

            rows.push({
              pr_attendance_id: `hol-${matchedHoliday.pr_holiday_id}-${empAttId}-${hDate}`,
              id: emp.employee_id,
              pr_employee_id: empAttId,
              employee_id: emp.employee_id,
              pr_business_id: emp.pr_business_id,
              pr_employee_code: emp.pr_employee_code,
              pr_first_name: emp.pr_first_name,
              pr_middle_name: emp.pr_middle_name,
              pr_last_name: emp.pr_last_name,
              pr_company_id: cId,
              date: hDate,
              checkIn: null,
              checkOut: null,
              workHours: 0,
              pr_full_day_hours: emp.pr_full_day_hours,
              otHours: 0,
              pr_ot_applicable: emp.pr_ot_applicable || 'NO',
              is_ot_assigned: emp.is_ot_assigned ? 1 : 0,
              status: holInfo.status,
              attendanceDetail: holInfo.detail,
              holidayName: matchedHoliday.pr_holiday_name || null,
              punchRecords: null,
              pr_is_late: 0,
              pr_is_early_exit: 0,
              pr_permission_usage_count: null,
              pr_late_occurrence_count: null,
              pr_early_exit_occurrence_count: null,
              pr_penalty_days: 0,
              pr_penalty_reason: null,
              pr_pre_penalty_status: null,
              pr_created_at: null,
              pr_created_by: 'HOLIDAY_MASTER',
              pr_department_id: emp.pr_department_id,
              pr_department_name: emp.pr_department_name,
              pr_subdepartment_name: emp.pr_subdepartment_name,
              shiftStart: null,
              shiftEnd: null,
              shiftGraceIn: 0,
              shiftGraceOut: 0,
              leaveName: null,
              leaveDuration: null,
            } as RowDataPacket);

            existingKeys.add(`${cId}|${hDate}|${empAttId}`);
            if (emp.employee_id) existingKeys.add(`${cId}|${hDate}|${emp.employee_id}`);
            if (emp.pr_business_id) existingKeys.add(`${cId}|${hDate}|${emp.pr_business_id}`);
          }
        }
      }
    }

    if (rows.length > dbRowCount) {
      const synthRows = rows.slice(dbRowCount);
      await fillBiometricPunchRecords(synthRows);
      for (const sr of synthRows) {
        if (hasAttendancePunchTime(sr.checkIn) && hasAttendancePunchTime(sr.checkOut)) {
          evaluateRowOvertime(sr);
        }
      }
    }

    let finalRows = rows;
    if (status) {
      const targetStatus = status.toUpperCase().trim();
      finalRows = rows.filter((r) => {
        const st = String(r.status || '').toUpperCase().trim();
        if (targetStatus === 'HOLIDAY') return st === 'HOLIDAY';
        if (targetStatus === 'WEEK_OFF' || targetStatus === 'WO') {
          return ['WEEK_OFF', 'WO', 'WEEKOFF'].includes(st);
        }
        if (targetStatus === 'OD' || targetStatus === 'ON_DUTY') {
          return ['OD', 'ON_DUTY'].includes(st);
        }
        return st === targetStatus;
      });
    }

    finalRows.sort((a, b) => {
      const dCmp = String(b.date || '').localeCompare(String(a.date || ''));
      if (dCmp !== 0) return dCmp;
      return Number(a.pr_employee_id || 0) - Number(b.pr_employee_id || 0);
    });

    return NextResponse.json({ success: true, data: finalRows });
  } catch (err: any) {
    console.error(err);
    return NextResponse.json(
      { success: false, message: 'Failed to fetch attendance' },
      { status: 500 }
    );
  }
}
export async function DELETE(req: NextRequest) {
  if (process.env.NODE_ENV !== 'development') {
    return NextResponse.json(
      { success: false, message: 'Attendance deletion is disabled in production.' },
      { status: 403 }
    );
  }
  // 🛡️ RBAC Check
  const { authenticated, user } = verifyAuth(req);
  if (!authenticated) {
    return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
  }
  const hasPermissionFlag =
    (await checkPermission(user.userId, 'ATTENDANCE_RECORDS', 'delete')) ||
    (await checkPermission(user.userId, 'MANUAL_ATTENDANCE', 'delete')) ||
    (await checkPermission(user.userId, 'ATTENDANCE', 'delete'));
  if (!hasPermissionFlag) {
    return NextResponse.json({ message: 'Permission Denied: Cannot delete attendance records' }, { status: 403 });
  }
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    // Single record delete by ID (Query Param)
    if (id) {
      const [attRows] = await pool.query<RowDataPacket[]>('SELECT pr_employee_id, DATE_FORMAT(pr_attendance_date, \'%Y-%m-%d\') as date, pr_company_id FROM pr_attendance WHERE pr_attendance_id = ?', [parseInt(id)]);

      const [result] = await pool.query<ResultSetHeader>(
        'DELETE FROM pr_attendance WHERE pr_attendance_id = ?',
        [parseInt(id)]
      );
      if (attRows.length > 0 && result.affectedRows > 0) {
        const { pr_employee_id, date, pr_company_id } = attRows[0];
        await pool.query(
          `DELETE b FROM biometric_logs b
          JOIN pr_employee_master e ON (
            b.employee_id = e.pr_employee_id 
            OR TRIM(LEADING '0' FROM b.employee_id) = TRIM(LEADING '0' FROM e.pr_employee_id)
          ) AND b.pr_company_id = e.pr_company_id
          WHERE b.pr_company_id = ? AND (e.id = ? OR e.pr_employee_id = ?) AND DATE(b.log_time) = ?`,
          [pr_company_id, pr_employee_id, pr_employee_id, date]
        );
        await recalculateEmployeePenaltyTimeline({
          companyId: Number(pr_company_id),
          employeeId: pr_employee_id,
          fromDate: date,
        });
      }
      const res = NextResponse.json({
        success: true,
        message: result.affectedRows > 0 ? 'Attendance record deleted' : 'Record not found',
        deletedCount: result.affectedRows
      });
      res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.headers.set('Pragma', 'no-cache');
      res.headers.set('Expires', '0');
      return res;
    }
    // Bulk delete by filters (JSON Body)
    let body: any = {};
    try {
      body = await req.json();
    } catch (e) {
      const res = NextResponse.json(
        { success: false, message: 'Missing deletion criteria (ID or filters)' },
        { status: 400 }
      );
      res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.headers.set('Pragma', 'no-cache');
      res.headers.set('Expires', '0');
      return res;
    }
    const { companyId, startDate, endDate, employeeIds } = body;
    if (!companyId) {
      const res = NextResponse.json(
        { success: false, message: 'Company ID is required' },
        { status: 400 }
      );
      res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.headers.set('Pragma', 'no-cache');
      res.headers.set('Expires', '0');
      return res;
    }
    if (!startDate && !endDate && (!employeeIds || employeeIds.length === 0)) {
      const res = NextResponse.json(
        { success: false, message: 'At least one filter (date range or employee) is required' },
        { status: 400 }
      );
      res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.headers.set('Pragma', 'no-cache');
      res.headers.set('Expires', '0');
      return res;
    }
    let selectAffectedQuery = `SELECT pr_employee_id, DATE_FORMAT(pr_attendance_date, '%Y-%m-%d') AS date FROM pr_attendance WHERE pr_company_id = ?`;
    let query = `DELETE FROM pr_attendance WHERE pr_company_id = ?`;
    const params: any[] = [parseInt(companyId)];
    if (startDate) {
      selectAffectedQuery += ` AND pr_attendance_date >= ?`;
      query += ` AND pr_attendance_date >= ?`;
      params.push(startDate);
    }
    if (endDate) {
      selectAffectedQuery += ` AND pr_attendance_date <= ?`;
      query += ` AND pr_attendance_date <= ?`;
      params.push(endDate);
    }
    if (employeeIds && employeeIds.length > 0) {
      selectAffectedQuery += ` AND pr_employee_id IN (?)`;
      query += ` AND pr_employee_id IN (?)`;
      params.push(employeeIds.map((id: any) => parseInt(id)));
    }
    const [affectedRows] = await pool.query<RowDataPacket[]>(selectAffectedQuery, params);
    const [result] = await pool.query<ResultSetHeader>(query, params);
    // Also delete corresponding biometric logs
    let bioQuery = `
      DELETE b FROM biometric_logs b
      JOIN pr_employee_master e ON (
        b.employee_id = e.pr_employee_id 
        OR TRIM(LEADING '0' FROM b.employee_id) = TRIM(LEADING '0' FROM e.pr_employee_id)
      ) AND b.pr_company_id = e.pr_company_id
      WHERE b.pr_company_id = ?
    `;
    const bioParams: any[] = [parseInt(companyId)];
    if (startDate) {
      bioQuery += ` AND DATE(b.log_time) >= ?`;
      bioParams.push(startDate);
    }
    if (endDate) {
      bioQuery += ` AND DATE(b.log_time) <= ?`;
      bioParams.push(endDate);
    }
    if (employeeIds && employeeIds.length > 0) {
      bioQuery += ` AND e.id IN (?)`;
      bioParams.push(employeeIds.map((id: any) => parseInt(id)));
    }
    await pool.query(bioQuery, bioParams);
    if (result.affectedRows > 0 && affectedRows.length > 0) {
      await recalculateEmployeesFromEarliestDates({
        companyId: parseInt(companyId),
        entries: affectedRows.map((r: any) => ({
          employeeId: r.pr_employee_id,
          date: r.date,
        })),
      });
    }
    const res = NextResponse.json({
      success: true,
      message: `Successfully deleted ${result.affectedRows} attendance record(s)`,
      deletedCount: result.affectedRows
    });
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
  } catch (err: any) {
    console.error('Delete attendance error:', err);
    const res = NextResponse.json(
      { success: false, message: 'Failed to delete attendance records: ' + err.message },
      { status: 500 }
    );
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
  }
}
