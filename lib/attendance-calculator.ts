
/**
 * Centralized Attendance Processing Engine for Pay+
 * Computes shift rules, break subtractions, late grace periods, permissions,
 * leave entitlements, overtime (OT), and dynamic work hour status cutoffs.
 * 
 * ALL values are loaded dynamically from MySQL database (pr_shift_master / pr_company_master).
 */

import { calculateCentralizedOvertime } from '@/lib/centralized-ot-calculator';

export interface ShiftPolicy {
  shift_id?: number;
  shift_code?: string;
  shift_name?: string;
  start_time?: string | null; // "09:00:00"
  end_time?: string | null;   // "18:00:00"
  grace_in_minutes?: number | null;
  grace_out_minutes?: number | null;
  break_minutes?: number | null;
  min_work_hours_half_day?: number | null;
  min_work_hours_general?: number | null;
}

export interface AttendanceEvaluationInput {
  employeeId: number;
  companyId: number;
  attendanceDate: string; // "YYYY-MM-DD"
  checkIn?: string | null;  // "09:05:00" or ISO
  checkOut?: string | null; // "18:15:00" or ISO
  punches?: Array<{ time: string; direction: string }>;
  shift?: ShiftPolicy | null;
  approvedLeaveType?: string | null; // "CL", "SL", "PL", etc.
  hasApprovedPermission?: boolean;
  isHoliday?: boolean;
  isWeekOff?: boolean;
  otEligible?: boolean | string | null;
  preShiftOtAllowed?: boolean | number | null;
  otRules?: any;
}

export interface AttendanceEvaluationResult {
  status: 'PRESENT' | 'ABSENT' | 'HALF_DAY' | 'ON_LEAVE' | 'WEEKLY_OFF' | 'HOLIDAY';
  workHours: number;
  workHoursStr: string; // "10h 40m"
  overtimeHours: number;
  overtimeHoursStr: string;
  preShiftOtHours: number;
  postShiftOtHours: number;
  otStatus: string;
  isLate: boolean;
  isEarlyExit: boolean;
  lateMinutes: number;
  earlyExitMinutes: number;
  breakMinutesSubtracted: number;
}

/**
 * Calculates net worked hours and attendance status attributes dynamically from database values
 */
export function calculateAttendancePolicy(
  input: AttendanceEvaluationInput
): AttendanceEvaluationResult {
  const {
    checkIn,
    checkOut,
    shift = {},
    approvedLeaveType,
    hasApprovedPermission = false,
    isHoliday = false,
    isWeekOff = false,
  } = input;

  const shiftData = shift || {};
  const startTimeStr = shiftData.start_time || null;
  const endTimeStr = shiftData.end_time || null;
  const graceIn = Number(shiftData.grace_in_minutes || 0);
  const graceOut = Number(shiftData.grace_out_minutes || 0);
  const breakMins = Number(shiftData.break_minutes || 0);
  const generalTargetHours = Number(shiftData.min_work_hours_general || 0);
  const halfDayTargetHours = Number(shiftData.min_work_hours_half_day || (generalTargetHours > 0 ? generalTargetHours / 2 : 0));

  // 1. If full day leave is approved, return ON_LEAVE
  if (approvedLeaveType && approvedLeaveType !== 'HALF_DAY') {
    return {
      status: 'ON_LEAVE',
      workHours: 0,
      workHoursStr: '0h 0m',
      overtimeHours: 0,
      overtimeHoursStr: '0h 0m',
      preShiftOtHours: 0,
      postShiftOtHours: 0,
      otStatus: 'ASSIGNED_ZERO',
      isLate: false,
      isEarlyExit: false,
      lateMinutes: 0,
      earlyExitMinutes: 0,
      breakMinutesSubtracted: 0,
    };
  }

  // 2. Parse Check-In and Check-Out times
  if (!checkIn) {
    return {
      status: isHoliday ? 'HOLIDAY' : isWeekOff ? 'WEEKLY_OFF' : 'ABSENT',
      workHours: 0,
      workHoursStr: '0h 0m',
      overtimeHours: 0,
      overtimeHoursStr: '0h 0m',
      preShiftOtHours: 0,
      postShiftOtHours: 0,
      otStatus: 'ASSIGNED_ZERO',
      isLate: false,
      isEarlyExit: false,
      lateMinutes: 0,
      earlyExitMinutes: 0,
      breakMinutesSubtracted: 0,
    };
  }

  const parseTime = (timeStr: string): { hours: number; minutes: number; totalMins: number } => {
    const parts = timeStr.includes('T') ? timeStr.split('T')[1].split('.')[0].split(':') : timeStr.split(':');
    const h = parseInt(parts[0] || '0', 10);
    const m = parseInt(parts[1] || '0', 10);
    const s = parseInt(parts[2] || '0', 10);
    return { hours: h, minutes: m, totalMins: h * 60 + m + (isNaN(s) ? 0 : s / 60) };
  };

  const inTime = parseTime(checkIn);

  // 3. Late Arrival Calculation against database start time
  let isLate = false;
  let lateMinutes = 0;

  if (startTimeStr) {
    const shiftStartTime = parseTime(startTimeStr);
    const lateCutoffMins = shiftStartTime.totalMins + graceIn;
    if (inTime.totalMins > lateCutoffMins) {
      lateMinutes = inTime.totalMins - shiftStartTime.totalMins;
      if (!hasApprovedPermission) {
        isLate = true;
      }
    }
  }

  // 4. Check-Out & Work Hours Calculation
  let grossWorkedMins = 0;
  let isEarlyExit = false;
  let earlyExitMinutes = 0;

  if (checkOut) {
    const outTime = parseTime(checkOut);
    grossWorkedMins = Math.max(0, outTime.totalMins - inTime.totalMins);

    if (endTimeStr) {
      const shiftEndTime = parseTime(endTimeStr);
      const earlyCutoffMins = shiftEndTime.totalMins - graceOut;
      if (outTime.totalMins < earlyCutoffMins) {
        earlyExitMinutes = shiftEndTime.totalMins - outTime.totalMins;
        if (!hasApprovedPermission) {
          isEarlyExit = true;
        }
      }
    }
  }

  // 5. Net Work Hours (Gross Mins - Break Mins)
  const netWorkedMins = Math.max(0, grossWorkedMins - breakMins);
  const netWorkHours = Math.round((netWorkedMins / 60) * 100) / 100;

  // 6. Overtime Calculation via Centralized Engine
  const otRes = calculateCentralizedOvertime({
    companyId: input.companyId,
    employeeId: input.employeeId,
    attendanceDate: input.attendanceDate,
    checkIn,
    checkOut,
    shift: {
      pr_start_time: startTimeStr,
      pr_end_time: endTimeStr,
      pr_grace_out_minutes: graceOut,
      pr_break_minutes: breakMins,
      pr_full_day_hours: generalTargetHours || 0,
    },
    otEligible: input.otEligible !== undefined ? input.otEligible : true,
    preShiftOtAllowed: input.preShiftOtAllowed,
    rules: input.otRules,
    workHours: netWorkHours,
  });

  const overtimeHours = otRes.totalOtHours;
  const preShiftOtHours = otRes.preShiftOtHours;
  const postShiftOtHours = otRes.postShiftOtHours;
  const otStatus = otRes.otStatus;

  // 7. Status Cutoffs
  let status: AttendanceEvaluationResult['status'] = 'ABSENT';

  if (approvedLeaveType === 'HALF_DAY') {
    status = 'HALF_DAY';
  } else if (!checkOut) {
    status = 'PRESENT';
  } else if (generalTargetHours > 0 && netWorkHours >= generalTargetHours) {
    status = 'PRESENT';
  } else if (halfDayTargetHours > 0 && netWorkHours >= halfDayTargetHours) {
    status = 'HALF_DAY';
  } else {
    status = 'ABSENT';
  }

  const formatHoursMinutes = (totalMinutes: number): string => {
    const h = Math.floor(totalMinutes / 60);
    const m = Math.round(totalMinutes % 60);
    if (h === 0) return `${m}m`;
    if (m === 0) return `${h}h`;
    return `${h}h ${m}m`;
  };

  const workHoursStr = formatHoursMinutes(netWorkedMins);
  const overtimeHoursStr = formatHoursMinutes(Math.round(overtimeHours * 60));

  return {
    status,
    workHours: netWorkHours,
    workHoursStr,
    overtimeHours,
    overtimeHoursStr,
    preShiftOtHours,
    postShiftOtHours,
    otStatus,
    isLate,
    isEarlyExit,
    lateMinutes,
    earlyExitMinutes,
    breakMinutesSubtracted: breakMins,
  };
}
