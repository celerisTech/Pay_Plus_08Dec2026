import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader } from '@/lib/db';
import { verifyAuth, checkPermission } from '../../utils/auth';
import { getEmployeeShiftForDate, determineAttendanceStatus, generateAttendanceDetail } from '@/lib/shift-attendance';
import { ensurePenaltySchema, recalculateEmployeePenaltyTimeline } from '@/lib/late-penalty-service';
import { normalizeDirectionalPunches, RawDirectionalPunch } from '@/lib/punch-normalization';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

function normalizeTime(t: string): string {
  if (!t) return '00:00:00';
  const clean = t.replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
  const parts = clean.split(':');
  if (parts.length === 1) return `${parts[0].padStart(2, '0')}:00:00`;
  if (parts.length === 2) return `${parts[0].padStart(2, '0')}:${parts[1].padStart(2, '0')}:00`;
  return `${parts[0].padStart(2, '0')}:${parts[1].padStart(2, '0')}:${parts[2].padStart(2, '0')}`;
}

function parseTimeToMins(t: string): number {
  const parts = t.split(':').map(Number);
  return (parts[0] || 0) * 60 + (parts[1] || 0) + (parts[2] || 0) / 60;
}

export async function POST(req: NextRequest) {
  const { authenticated, user } = verifyAuth(req);
  if (!authenticated) {
    return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
  }

  const hasPermissionFlag = await checkPermission(user.userId, 'ATTENDANCE', 'edit') ||
                            await checkPermission(user.userId, 'ATTENDANCE', 'create') ||
                            await checkPermission(user.userId, 'ATTENDANCE_RECORDS', 'edit') ||
                            await checkPermission(user.userId, 'ATTENDANCE_RECORDS', 'view');

  if (!hasPermissionFlag) {
    return NextResponse.json({ message: 'Permission Denied: Cannot edit attendance punches' }, { status: 403 });
  }

  try {
    const body = await req.json();
    const {
      attendanceId: reqAttendanceId,
      employeeId,
      companyId,
      date,
      punches = [],
      status: customStatus,
      fullDayHours: customFullDayHours,
      notes: customNotes
    } = body;

    if (!employeeId || !date) {
      return NextResponse.json({ success: false, message: 'Employee ID and Date are required' }, { status: 400 });
    }

    // 1. Fetch employee master details
    const [empRows] = await pool.query<RowDataPacket[]>(
      `SELECT id, pr_employee_id, pr_company_id, pr_first_name, pr_middle_name, pr_last_name 
       FROM pr_employee_master 
       WHERE (id = ? OR pr_employee_id = ?) 
       LIMIT 1`,
      [employeeId, employeeId]
    );

    if (!empRows || empRows.length === 0) {
      return NextResponse.json({ success: false, message: 'Employee not found' }, { status: 404 });
    }

    const employee = empRows[0];
    const targetPrEmployeeId = Number(employee.pr_employee_id);
    const targetCompanyId = Number(companyId || employee.pr_company_id);

    // 2. Fetch shift details to evaluate night shift & target hours
    const shift = await getEmployeeShiftForDate(targetPrEmployeeId, date);
    const isNight = Boolean(
      shift?.pr_is_night_shift ||
      (shift?.pr_start_time && shift?.pr_end_time && shift.pr_end_time < shift.pr_start_time)
    );

    const fullDayHours = Number(customFullDayHours || shift?.pr_full_day_hours);

    // 3. Process and format punches
    const parsedPunches = (punches as Array<{ time: string; direction: string; date?: string }>)
      .map(p => {
        const timeNorm = normalizeTime(p.time);
        const tag = (p.direction || '').toUpperCase().includes('O') ? 'OUT' : 'IN';
        return {
          time: timeNorm,
          tag,
          date: p.date ? p.date.split('T')[0] : date
        };
      })
      .filter(p => !!p.time && p.time !== '00:00:00');

    // Sort chronologically by date and time
    parsedPunches.sort((a, b) => {
      const dateCmp = (a.date || date).localeCompare(b.date || date);
      if (dateCmp !== 0) return dateCmp;
      return parseTimeToMins(a.time) - parseTimeToMins(b.time);
    });

    // Generate formatted punch string e.g. "06:00:00(I), 08:32:00(O)"
    const punchRecordsStr = parsedPunches
      .map(p => `${p.time}(${p.tag === 'IN' ? 'I' : 'O'})`)
      .join(', ');

    // 4. Resolve checkIn & checkOut + 5. Calculate work hours with 5-minute correction
    let checkIn: string | null = null;
    let checkOut: string | null = null;
    let insideMinutes = 0;

    if (!isNight) {
      const day0Punches = parsedPunches.filter(p => !p.date || p.date === date);
      const activeList = day0Punches.length > 0 ? day0Punches : parsedPunches;
      const normalized = normalizeDirectionalPunches(
        activeList.map((p): RawDirectionalPunch => ({
          time: p.time,
          tag: p.tag === 'OUT' ? 'OUT' : 'IN',
        })),
        { isNight: false }
      );
      checkIn = normalized.firstIn;
      checkOut = normalized.lastOut;
      insideMinutes = normalized.insideSeconds / 60;
    } else {
      const normalized = normalizeDirectionalPunches(
        parsedPunches.map((p): RawDirectionalPunch => ({
          time: p.time,
          tag: p.tag === 'OUT' ? 'OUT' : 'IN',
          dayOffset: p.date && p.date > date ? 1 : 0,
        })),
        { isNight: true }
      );
      checkIn = normalized.firstIn;
      checkOut = normalized.lastOut;
      insideMinutes = normalized.insideSeconds / 60;
    }

    const workHours = Math.round((insideMinutes / 60) * 100) / 100;
    const overtimeHours = workHours > fullDayHours ? Math.round((workHours - fullDayHours) * 100) / 100 : 0;

    // Evaluate Shift Grace Late / Early Exit & Status
    let status = customStatus;
    let isLate = false;
    let isEarlyExit = false;

    if (shift && (checkIn || checkOut)) {
      const statusResult = determineAttendanceStatus(
        checkIn,
        checkOut,
        shift,
        fullDayHours,
        workHours,
        0,
        date
      );
      if (!status) status = statusResult.status;
      isLate = statusResult.isLate;
      isEarlyExit = statusResult.isEarlyExit;
    } else if (!status) {
      if (!checkIn && checkOut) status = 'ABSENT';
      else if (workHours >= fullDayHours) status = 'PRESENT';
      else if (workHours >= (fullDayHours / 2)) status = 'HALF_DAY';
      else if (workHours > 0) status = 'PRESENT';
      else if (checkIn) status = 'PRESENT';
      else status = 'ABSENT';
    }

    if (['ABSENT', 'OD', 'HOLIDAY', 'WEEK_OFF', 'WO', 'LEAVE'].includes(String(status).toUpperCase()) && !checkIn) {
      isLate = false;
      isEarlyExit = false;
    }

    const attendanceDetail = customNotes ||
      (shift && (checkIn || checkOut)
        ? generateAttendanceDetail(checkIn, checkOut, shift, workHours, fullDayHours, status as any, isLate, isEarlyExit)
        : (parsedPunches.length > 0 ? `Manual Punch Edit (${parsedPunches.length} Punches)` : 'No Punches Recorded'));

    // 6. Database Update / Insert (ignore synthetic IDs like 'hol-...' or 'v-...')
    let attendanceId: number | null = null;
    if (reqAttendanceId != null && /^\d+$/.test(String(reqAttendanceId).trim())) {
      const parsedId = Number(reqAttendanceId);
      if (Number.isInteger(parsedId) && parsedId > 0) {
        attendanceId = parsedId;
      }
    }

    if (!attendanceId) {
      const [existingRows] = await pool.query<RowDataPacket[]>(
        `SELECT pr_attendance_id FROM pr_attendance 
         WHERE pr_employee_id = ? AND DATE(pr_attendance_date) = ? 
         LIMIT 1`,
        [targetPrEmployeeId, date]
      );
      if (existingRows && existingRows.length > 0) {
        attendanceId = existingRows[0].pr_attendance_id;
      }
    }

    const updatedBy = user.username || user.name || 'MANUAL_PUNCH_EDIT';
    await ensurePenaltySchema();

    if (attendanceId) {
      await pool.query<ResultSetHeader>(
        `UPDATE pr_attendance 
         SET pr_check_in = ?,
             pr_check_out = ?,
             pr_punch_records = ?,
             pr_work_hours = ?,
             pr_overtime_hours = ?,
             pr_full_day_hours = ?,
             pr_status = ?,
             pr_attendance_detail = ?,
             pr_is_late = ?,
             pr_is_early_exit = ?,
             pr_late_occurrence_count = NULL,
             pr_early_exit_occurrence_count = NULL,
             pr_penalty_days = 0,
             pr_penalty_reason = NULL,
             pr_pre_penalty_status = NULL,
             pr_pre_penalty_ot_hours = NULL,
             pr_updated_at = NOW(),
             pr_updated_by = ?
         WHERE pr_attendance_id = ?`,
        [
          checkIn,
          checkOut,
          punchRecordsStr || '-',
          workHours,
          overtimeHours,
          fullDayHours,
          status,
          attendanceDetail,
          isLate ? 1 : 0,
          isEarlyExit ? 1 : 0,
          updatedBy,
          attendanceId
        ]
      );
    } else {
      const [insertRes] = await pool.query<ResultSetHeader>(
        `INSERT INTO pr_attendance (
           pr_employee_id, pr_company_id, pr_attendance_date,
           pr_check_in, pr_check_out, pr_punch_records,
           pr_work_hours, pr_overtime_hours, pr_full_day_hours,
           pr_status, pr_attendance_detail,
           pr_is_late, pr_is_early_exit,
           pr_penalty_days, pr_penalty_reason, pr_pre_penalty_status, pr_pre_penalty_ot_hours,
           pr_created_by
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, ?)
         ON DUPLICATE KEY UPDATE
           pr_check_in = VALUES(pr_check_in),
           pr_check_out = VALUES(pr_check_out),
           pr_punch_records = VALUES(pr_punch_records),
           pr_work_hours = VALUES(pr_work_hours),
           pr_overtime_hours = VALUES(pr_overtime_hours),
           pr_status = VALUES(pr_status),
           pr_attendance_detail = VALUES(pr_attendance_detail),
           pr_is_late = VALUES(pr_is_late),
           pr_is_early_exit = VALUES(pr_is_early_exit),
           pr_late_occurrence_count = NULL,
           pr_early_exit_occurrence_count = NULL,
           pr_penalty_days = 0,
           pr_penalty_reason = NULL,
           pr_pre_penalty_status = NULL,
           pr_pre_penalty_ot_hours = NULL`,
        [
          targetPrEmployeeId,
          targetCompanyId,
          date,
          checkIn,
          checkOut,
          punchRecordsStr || '-',
          workHours,
          overtimeHours,
          fullDayHours,
          status,
          attendanceDetail,
          isLate ? 1 : 0,
          isEarlyExit ? 1 : 0,
          updatedBy
        ]
      );
      attendanceId = insertRes.insertId;
      if (attendanceId) {
        try {
          const [newRows] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_attendance WHERE pr_attendance_id = ? LIMIT 1', [attendanceId]);
          await logActivity(
            targetCompanyId,
            'Attendance Punches',
            'pr_attendance',
            attendanceId,
            insertRes.affectedRows === 1 ? 'INSERT' : 'UPDATE',
            null,
            newRows[0] || { pr_attendance_id: attendanceId, pr_employee_id: targetPrEmployeeId, pr_company_id: targetCompanyId, pr_attendance_date: date, pr_check_in: checkIn, pr_check_out: checkOut, pr_status: status },
            user.userId ? String(user.userId) : updatedBy,
            targetPrEmployeeId,
            'pr_attendance_activity_logs'
          );
        } catch (logErr) {
          console.error('[ActivityLogger] Failed to log attendance punch INSERT:', logErr);
        }
      }
    }

    await recalculateEmployeePenaltyTimeline({
      companyId: targetCompanyId,
      employeeId: targetPrEmployeeId,
      fromDate: date,
    });

    return NextResponse.json({
      success: true,
      message: 'Punch records updated successfully',
      attendanceId,
      data: {
        checkIn,
        checkOut,
        punchRecords: punchRecordsStr,
        workHours,
        overtimeHours,
        status,
        punchCount: parsedPunches.length
      }
    });

  } catch (err: any) {
    console.error('Error in attendance punches API:', err);
    return NextResponse.json({ success: false, message: err.message || 'Server error' }, { status: 500 });
  }
}
