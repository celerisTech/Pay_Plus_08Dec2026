import { eachDayOfInterval, format } from 'date-fns';
import {
  AutoSundayCompanyLike,
  AutoSundayPeriod,
  findApplicableHolidayForEmployee,
  holidayStatusAndDetail,
  HolidayMasterLike,
  isAutoSundayWeekOffForDate,
  isSundayDateStr,
} from '@/lib/holiday-utils';
import {
  normalizeDirectionalPunches,
  RawDirectionalPunch,
  hasMissedPunchElapsed24h,
  hasExplicitDirectionInRecords,
} from '@/lib/punch-normalization';
import { computeAttendanceRowOtHours } from '@/lib/centralized-ot-calculator';
import { hasAttendancePenaltyDemotion } from '@/lib/late-penalty-calc';

export type PeriodMode = 'day' | 'week' | 'month' | 'custom';
export type TableDensity = 'simple' | 'detailed';
export type CustomViewMode = 'date-wise' | 'all';
export type StatusFilterValue =
  | ''
  | 'PRESENT'
  | 'ABSENT'
  | 'HALF_DAY'
  | 'LEAVE'
  | 'HOLIDAY'
  | 'WEEK_OFF'
  | 'HOLIDAY_WO'
  | 'OD'
  | 'MISSED';

export interface ParsedPunch {
  time: string;
  tag: 'IN' | 'OUT' | 'BREAK_OUT' | 'BREAK_IN' | 'OT_IN' | 'OT_OUT' | '';
  formatted?: string;
  date?: string;
  dayOffset?: number;
}

export interface PunchDateGroup {
  date: string;
  punches: ParsedPunch[];
  lines: string[];
}

export interface CompanyItem extends Record<string, unknown> {
  pr_company_id: number | string;
  pr_company_name?: string;
  pr_company_code?: string;
  pr_auto_sunday_week_off?: number | boolean | null;
  pr_auto_sunday_week_off_until?: string | Date | null;
  pr_auto_sunday_week_off_history?: string | AutoSundayPeriod[] | null;
  pr_full_day_hours?: number | string | null;
}

export interface DepartmentItem {
  pr_department_id: number | string;
  pr_department_name: string;
}

export interface SubdepartmentItem {
  pr_subcategory_id: number | string;
  pr_subcategory_name: string;
}

export interface DesignationItem {
  pr_designation_id: number | string;
  pr_designation_name: string;
}

export interface EmployeeItem extends Record<string, unknown> {
  id?: number | string;
  pr_employee_id?: number | string;
  pr_business_id?: number | string | null;
  pr_employee_code?: string | null;
  pr_first_name?: string | null;
  pr_middle_name?: string | null;
  pr_last_name?: string | null;
  pr_name?: string | null;
  pr_photo?: string | null;
  pr_department_id?: number | string | null;
  pr_department_name?: string | null;
  pr_subcategory_id?: number | string | null;
  pr_subcategory_name?: string | null;
  pr_designation_id?: number | string | null;
  pr_designation_name?: string | null;
  pr_date_of_joining?: string | Date | null;
  pr_full_day_hours?: number | string | null;
  pr_ot_applicable?: string | null;
  status?: string;
}

export interface AttendanceRowData extends Record<string, unknown> {
  pr_attendance_id?: number | string;
  pr_employee_id?: number | string | null;
  id?: number | string | null;
  pr_business_id?: number | string | null;
  pr_company_id?: number | string | null;
  pr_employee_code?: string | null;
  pr_first_name?: string | null;
  pr_middle_name?: string | null;
  pr_last_name?: string | null;
  pr_name?: string | null;
  pr_photo?: string | null;
  pr_department_id?: number | string | null;
  pr_department_name?: string | null;
  pr_subcategory_id?: number | string | null;
  pr_subcategory_name?: string | null;
  pr_designation_id?: number | string | null;
  pr_designation_name?: string | null;
  pr_date_of_joining?: string | Date | null;
  pr_full_day_hours?: number | string | null;
  pr_ot_applicable?: string | null;
  pr_is_night_shift?: boolean | number | null;
  pr_is_late?: number | boolean | null;
  pr_is_early_exit?: number | boolean | null;
  pr_late_occurrence_count?: number | string | null;
  pr_early_exit_occurrence_count?: number | string | null;
  pr_permission_usage_count?: number | string | null;
  pr_penalty_days?: number | string | null;
  pr_penalty_reason?: string | null;
  pr_pre_penalty_status?: string | null;
  pr_max_permissions_count?: number | null;
  pr_permission_penalty_days?: number | string | null;
  pr_late_occurrence_threshold?: number | null;
  pr_early_exit_occurrence_threshold?: number | null;
  eligibleOtMinutes?: number | null;
  date: string;
  pr_attendance_date?: string | null;
  checkIn?: string | null;
  checkOut?: string | null;
  inTime?: string | null;
  outTime?: string | null;
  punchRecords?: string | null;
  punchSource?: string | null;
  punchSources?: string[];
  workHours?: number | string | null;
  otHours?: number | string | null;
  status?: string | null;
  attendanceDetail?: string | null;
  remarks?: string | null;
  leaveName?: string | null;
  leaveDuration?: string | null;
  shiftStart?: string | null;
  shiftEnd?: string | null;
}

export interface MultiplePunchItem extends Record<string, unknown> {
  pr_employee_id?: number | string;
  punch_date?: string;
  punch_count?: number;
  punches?: string;
  pr_first_name?: string | null;
  pr_middle_name?: string | null;
  pr_last_name?: string | null;
}

export interface MonthlyAttendanceRecord {
  date?: string;
  status?: string | null;
  attendanceDetail?: string | null;
  checkIn?: string | null;
  checkOut?: string | null;
  punchRecords?: string | null;
  workHours?: string | number | null;
  pr_attendance_id?: number | string | null;
  pr_full_day_hours?: string | number | null;
  pr_department_name?: string | null;
  leaveDuration?: string | null;
  pr_penalty_days?: number | string | null;
}

export interface MonthlyPunchLogEntry {
  record: MonthlyAttendanceRecord & { date: string };
  effStatus: string;
  holDetail: string;
  hasPunch: boolean;
  isHolidayOrOff: boolean;
}

export const WEEK_OFF_KEYWORDS = [
  'W',
  'WEEK_OFF',
  'WEEKLY OFF',
  'WEEK OFF',
  'WO',
  'WEEKOFF',
  'WEEKLY_OFF',
  'SATURDAY',
  'SUNDAY',
  'WEEKEND',
  'FESTIVAL',
  'GENERAL',
  'EMERGENCY',
  'COMPOFF',
];

export function parseYMD(str: string): Date {
  if (!str) return new Date();
  const [y, m, d] = str.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function sanitizeDateTo4DigitYear(val: string): string {
  if (!val) return '';
  const parts = val.split('-');
  if (parts.length === 3 && parts[0] && parts[0].length > 4) {
    return `${parts[0].slice(0, 4)}-${parts[1]}-${parts[2]}`;
  }
  return val;
}

export function getRecordDateStr(dateVal: unknown): string {
  if (!dateVal) return '';
  if (typeof dateVal === 'string') {
    const match = dateVal.match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) return match[1];
  }
  try {
    const d = new Date(dateVal as string | Date);
    if (!Number.isNaN(d.getTime())) {
      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
    }
  } catch {
    // fallback to string slice
  }
  return String(dateVal).split('T')[0];
}

export function formatDisplayDate(dStr: string): string {
  if (!dStr) return '';
  const clean = dStr.split('T')[0];
  const parts = clean.split('-');
  if (parts.length === 3) {
    const year = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10) - 1;
    const day = parseInt(parts[2], 10);
    const dateObj = new Date(year, month, day);
    return dateObj.toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  }
  return dStr;
}

export function formatFullDateWithDay(dStr: string): string {
  if (!dStr) return '';
  const clean = dStr.split('T')[0];
  const parts = clean.split('-');
  if (parts.length === 3) {
    const year = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10) - 1;
    const day = parseInt(parts[2], 10);
    const dateObj = new Date(year, month, day);
    return dateObj.toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    });
  }
  return dStr;
}

export function getDisplayEmployeeId(
  row: { pr_business_id?: unknown; pr_employee_id?: unknown; id?: unknown } | null | undefined
): string | number {
  const val = row?.pr_business_id || row?.pr_employee_id || row?.id;
  return typeof val === 'string' || typeof val === 'number' ? val : '-';
}

export function parseTimeToMins(t: string | null | undefined): number | null {
  if (!t || t === '-' || t === '00:00:00') return null;
  const clean = String(t)
    .replace(/\([IiOo]\)/g, '')
    .replace(/\(IN\)/gi, '')
    .replace(/\(OUT\)/gi, '')
    .replace(/(AM|PM|am|pm)/gi, '')
    .trim();
  const parts = clean.split(':').map(Number);
  if (parts.length < 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return null;
  return parts[0] * 60 + parts[1] + (parts[2] || 0) / 60;
}

/** Parses time string using HH:MM only (ignoring :SS seconds). */
export function parseTimeToWholeMins(t: string | null | undefined): number | null {
  if (!t || t === '-' || t === '00:00:00') return null;
  const clean = String(t)
    .replace(/\([IiOo]\)/g, '')
    .replace(/\(IN\)/gi, '')
    .replace(/\(OUT\)/gi, '')
    .replace(/(AM|PM|am|pm)/gi, '')
    .trim();
  const parts = clean.split(':').map(Number);
  if (parts.length < 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return null;
  return parts[0] * 60 + parts[1];
}

export function formatTime24Short(time: string | null | undefined): string {
  if (!time || time === '-' || time === '00:00:00') return '-';
  return String(time).split(':').slice(0, 2).join(':');
}

export function formatTime12h(timeString: string | null | undefined): string {
  if (!timeString || timeString === '-' || timeString === '00:00:00') return '-';
  const clean = String(timeString).trim();
  if (clean.includes('{') || clean.includes('"') || clean.includes('[')) return '-';
  if (/^\d{1,2}:\d{2}\s*(AM|PM)$/i.test(clean)) return clean;
  if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(clean)) {
    const parts = clean.split(':').map(Number);
    if (!Number.isNaN(parts[0]) && !Number.isNaN(parts[1])) {
      const ampm = parts[0] >= 12 ? 'PM' : 'AM';
      const hh = parts[0] % 12 || 12;
      const mm = String(parts[1]).padStart(2, '0');
      return `${hh}:${mm} ${ampm}`;
    }
  }
  return clean.split(':').slice(0, 2).join(':');
}

export function formatDecimalHours(
  decimal: string | number | null | undefined,
  zeroAsDash = false
): string {
  const val = parseFloat(String(decimal || '0')) || 0;
  if (zeroAsDash && val === 0) return '-';
  const totalMinutes = Math.round(val * 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h ${minutes}m`;
}

export function formatPunchWithDirection(timeStr: string, tag?: string): string {
  if (!timeStr || timeStr === '-') return '-';
  const clean = timeStr
    .replace(/\([IiOo]\)/g, '')
    .replace(/\(IN\)/gi, '')
    .replace(/\(OUT\)/gi, '')
    .replace(/✓/g, '')
    .trim();
  const hasFaceTick = String(timeStr).includes('✓');
  const parts = clean.split(':');
  if (parts.length >= 2) {
    const h = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    if (!Number.isNaN(h) && !Number.isNaN(m)) {
      const ampm = h >= 12 ? 'PM' : 'AM';
      const h12 = h % 12 || 12;
      const hh = String(h12).padStart(2, '0');
      const mm = String(m).padStart(2, '0');
      const time12 = `${hh}:${mm} ${ampm}`;
      const base = tag ? `${time12} — ${tag}` : time12;
      return hasFaceTick && !base.includes('✓') ? `${base} ✓` : base;
    }
  }
  return tag ? `${clean} — ${tag}` : clean;
}

export function resolveShiftTimes(
  punchRecordsStr: string | null | undefined,
  checkInFallback?: string | null,
  checkOutFallback?: string | null,
  isNight?: boolean,
  options: { mergeFallbacks?: boolean } = {}
): { inTime: string; outTime: string } {
  if (!punchRecordsStr || punchRecordsStr === '-') {
    return { inTime: checkInFallback || '-', outTime: checkOutFallback || '-' };
  }

  let items: { time: string; tag: 'IN' | 'OUT' | '' }[] = [];
  const trimmed = punchRecordsStr.trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        items = parsed
          .map((p: unknown) => {
            if (p && typeof p === 'object') {
              const rec = p as Record<string, unknown>;
              const t = String(rec.time || rec.punch_time || rec.punchTime || '');
              const dir = String(
                rec.tag || rec.direction || rec.type || rec.punch_direction || ''
              ).toUpperCase();
              let tag: 'IN' | 'OUT' | '' = '';
              if (dir === 'IN' || dir.startsWith('IN') || dir.includes('(IN)') || dir.includes('(I)')) tag = 'IN';
              else if (dir === 'OUT' || dir.startsWith('OUT') || dir.includes('(OUT)') || dir.includes('(O)')) tag = 'OUT';
              return { time: t, tag };
            }
            return { time: String(p), tag: '' as const };
          })
          .filter((p) => Boolean(p.time));
      }
    } catch {
      // fallback to string split
    }
  }

  if (items.length === 0) {
    const rawParts = trimmed
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    items = rawParts.map((t) => {
      const u = t.toUpperCase();
      let tag: 'IN' | 'OUT' | '' = '';
      if (u.includes('(I)') || u.includes('(IN)')) tag = 'IN';
      else if (u.includes('(O)') || u.includes('(OUT)')) tag = 'OUT';
      const clean = t
        .replace(/\([IiOo]\)/g, '')
        .replace(/\(IN\)/gi, '')
        .replace(/\(OUT\)/gi, '')
        .trim();
      return { time: clean, tag: tag as 'IN' | 'OUT' | '' };
    });
  }

  const rawPunches = items.map((p) => {
    const clean = p.time
      .replace(/\([IiOo]\)/g, '')
      .replace(/\(IN\)/gi, '')
      .replace(/\(OUT\)/gi, '')
      .trim();
    const mins = parseTimeToMins(clean);
    return { time: clean, tag: p.tag, mins };
  });

  const cleanInFallback =
    checkInFallback && checkInFallback !== '-' && checkInFallback !== '00:00:00'
      ? checkInFallback.trim()
      : null;
  const cleanOutFallback =
    checkOutFallback && checkOutFallback !== '-' && checkOutFallback !== '00:00:00'
      ? checkOutFallback.trim()
      : null;

  if (options.mergeFallbacks) {
    let addedFallback = false;
    if (cleanInFallback) {
      const cinClean = cleanInFallback
        .replace(/\([IiOo]\)/g, '')
        .replace(/\(IN\)/gi, '')
        .replace(/\(OUT\)/gi, '')
        .trim();
      const cinM = parseTimeToMins(cinClean);
      const exists = rawPunches.some(
        (p) => p.time.startsWith(cinClean.slice(0, 5)) || cinClean.startsWith(p.time.slice(0, 5))
      );
      if (!exists && cinM !== null) {
        rawPunches.unshift({ time: cinClean, tag: 'IN', mins: cinM });
        addedFallback = true;
      }
    }

    if (cleanOutFallback) {
      const coutClean = cleanOutFallback
        .replace(/\([IiOo]\)/g, '')
        .replace(/\(IN\)/gi, '')
        .replace(/\(OUT\)/gi, '')
        .trim();
      const coutM = parseTimeToMins(coutClean);
      const exists = rawPunches.some(
        (p) => p.time.startsWith(coutClean.slice(0, 5)) || coutClean.startsWith(p.time.slice(0, 5))
      );
      if (!exists && coutM !== null) {
        rawPunches.push({ time: coutClean, tag: 'OUT', mins: coutM });
        addedFallback = true;
      }
    }

    const hasOvernightOrder = rawPunches.some((p, idx) => {
      if (idx === 0 || p.mins === null) return false;
      const prev = rawPunches[idx - 1].mins;
      return prev !== null && p.mins < prev - 1;
    });
    if (addedFallback && !isNight && !hasOvernightOrder) {
      rawPunches.sort((a, b) => (a.mins ?? 0) - (b.mins ?? 0));
    }
  }

  if (rawPunches.length === 0) {
    return { inTime: checkInFallback || '-', outTime: checkOutFallback || '-' };
  }

  let dayOffset = 0;
  let prevM: number | null = null;
  const punches = rawPunches.map((p) => {
    if (p.mins !== null) {
      if (prevM !== null && p.mins < prevM - 1) {
        dayOffset++;
      }
      prevM = p.mins;
    }
    return { ...p, dayOffset };
  });

  const allTagged = punches.length > 0 && punches.every((p) => p.tag === 'IN' || p.tag === 'OUT');
  if (allTagged) {
    const normInput: RawDirectionalPunch[] = punches.map((p) => ({
      time: p.time,
      tag: p.tag as 'IN' | 'OUT',
      dayOffset: p.dayOffset,
    }));
    const norm = normalizeDirectionalPunches(normInput, { isNight });
    return {
      inTime: norm.firstIn || '-',
      outTime: norm.lastOut || '-',
    };
  }

  if (!isNight) {
    const day0 = punches.filter((p) => p.dayOffset === 0);
    if (day0.length > 0) {
      const ins = day0.filter((p) => p.tag === 'IN');
      const outs = day0.filter((p) => p.tag === 'OUT');
      const untagged = day0.filter((p) => !p.tag);

      let inP: (typeof day0)[0] | null = null;
      let outP: (typeof day0)[0] | null = null;

      if (ins.length > 0 && outs.length > 0) {
        inP = ins[0];
        outP = outs[outs.length - 1];
      } else if (ins.length > 0 && outs.length === 0) {
        inP = ins[0];
        const inMins = inP.mins;
        const possibleOut =
          inMins !== null ? untagged.filter((u) => u.mins !== null && u.mins > inMins && u.mins >= 720) : [];
        if (possibleOut.length > 0) {
          outP = possibleOut[possibleOut.length - 1];
        } else if (cleanOutFallback) {
          const coutClean = cleanOutFallback.split(' ')[0];
          const inPTime = inP.time;
          outP =
            day0.find(
              (p) => (p.time.startsWith(coutClean) || coutClean.startsWith(p.time)) && p.time !== inPTime
            ) || null;
        }
      } else if (outs.length > 0 && ins.length === 0) {
        outP = outs[outs.length - 1];
        const outMins = outP.mins;
        const possibleIn =
          outMins !== null ? untagged.filter((u) => u.mins !== null && u.mins < outMins && u.mins < 780) : [];
        if (possibleIn.length > 0) {
          inP = possibleIn[0];
        } else if (cleanInFallback) {
          const cinClean = cleanInFallback.split(' ')[0];
          const outPTime = outP.time;
          inP =
            day0.find(
              (p) => (p.time.startsWith(cinClean) || cinClean.startsWith(p.time)) && p.time !== outPTime
            ) || null;
        }
      } else if (day0.length === 1) {
        const single = day0[0];
        if (cleanInFallback && !cleanOutFallback) {
          inP = single;
          outP = null;
        } else if (cleanOutFallback && !cleanInFallback) {
          inP = null;
          outP = single;
        } else if (single.mins !== null && single.mins >= 780) {
          inP = null;
          outP = single;
        } else {
          inP = single;
          outP = null;
        }
      } else {
        inP = day0[0];
        outP = day0[day0.length - 1];
      }

      return {
        inTime: inP
          ? inP.time
          : cleanInFallback && (!outP || cleanInFallback !== outP.time)
            ? cleanInFallback
            : '-',
        outTime: outP
          ? outP.time
          : cleanOutFallback && (!inP || cleanOutFallback !== inP.time)
            ? cleanOutFallback
            : '-',
      };
    }
  } else {
    const eveningIn =
      punches.find((p) => p.dayOffset === 0 && p.tag === 'IN' && p.mins !== null && p.mins >= 720) ||
      punches.find((p) => p.dayOffset === 0 && p.tag !== 'OUT' && p.mins !== null && p.mins >= 720);
    const morningOut =
      punches
        .slice()
        .reverse()
        .find((p) => p.dayOffset > 0 && p.tag === 'OUT') ||
      punches
        .slice()
        .reverse()
        .find((p) => p.dayOffset > 0 && p.tag !== 'IN' && p.mins !== null && p.mins < 720);
    return {
      inTime: eveningIn ? eveningIn.time : cleanInFallback || '-',
      outTime: morningOut ? morningOut.time : cleanOutFallback || '-',
    };
  }

  return { inTime: checkInFallback || '-', outTime: checkOutFallback || '-' };
}

export function extractPunchTimes(
  punchRecordsStr: string | null | undefined,
  isNight = false,
  fallbackIn?: string | null,
  fallbackOut?: string | null,
  mergeFallbacks = false
): { inTime: string; outTime: string } {
  const resolved = resolveShiftTimes(punchRecordsStr, fallbackIn, fallbackOut, isNight, {
    mergeFallbacks,
  });
  return {
    inTime: resolved.inTime !== '-' ? resolved.inTime.split(':').slice(0, 2).join(':') : '-',
    outTime: resolved.outTime !== '-' ? resolved.outTime.split(':').slice(0, 2).join(':') : '-',
  };
}

export function parsePunchRecords(
  punchRecordsStr: string | null | undefined,
  fallbackIn?: string | null,
  fallbackOut?: string | null,
  recordDate?: string | Date | null,
  mode: 'records' | 'report' = 'records'
): { count: number; punches: ParsedPunch[]; dateGroups: PunchDateGroup[]; formattedText: string } {
  let times: { time: string; tag?: string; explicitDate?: string }[] = [];
  const trimmed = punchRecordsStr ? String(punchRecordsStr).trim() : '';

  if (trimmed && trimmed !== '-') {
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          times = parsed
            .map((p: unknown) => {
              if (p && typeof p === 'object') {
                const rec = p as Record<string, unknown>;
                const t = String(rec.time || rec.punch_time || rec.punchTime || '');
                const dir = String(
                  rec.tag || rec.direction || rec.type || rec.punch_direction || ''
                ).toUpperCase();
                let tag = '';
                if (dir === 'IN' || dir.startsWith('IN') || dir.includes('(IN)') || dir.includes('(I)')) tag = 'IN';
                else if (dir === 'OUT' || dir.startsWith('OUT') || dir.includes('(OUT)') || dir.includes('(O)')) tag = 'OUT';
                else if (dir.includes('BREAK_OUT') || dir === 'BO') tag = 'BREAK_OUT';
                else if (dir.includes('BREAK_IN') || dir === 'BI') tag = 'BREAK_IN';
                else if (dir.includes('OT_IN')) tag = 'OT_IN';
                else if (dir.includes('OT_OUT')) tag = 'OT_OUT';
                const explicitDate = rec.date || rec.punch_date;
                const isFaceSource = String(rec.source || '').toUpperCase().trim() === 'FACE';
                const displayTag = isFaceSource ? (tag ? `${tag} ✓` : '✓') : tag;
                return {
                  time: t,
                  tag: displayTag,
                  explicitDate: explicitDate ? String(explicitDate) : undefined,
                };
              }
              return { time: String(p), tag: '' };
            })
            .filter((p) => Boolean(p.time));
        }
      } catch {
        // fallback to comma split
      }
    }

    if (times.length === 0) {
      const parts = trimmed
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      times = parts
        .map((t) => {
          const rawUpper = t.toUpperCase();
          let tag = '';
          if (rawUpper.includes('(I)') || rawUpper.includes('(IN)')) {
            tag = 'IN';
          } else if (rawUpper.includes('(O)') || rawUpper.includes('(OUT)')) {
            tag = 'OUT';
          }
          const cleanTime = t
            .replace(/\([IiOo]\)/g, '')
            .replace(/\(IN\)/gi, '')
            .replace(/\(OUT\)/gi, '')
            .trim();
          return { time: cleanTime, tag };
        })
        .filter((p) => Boolean(p.time));
    }

    if (mode === 'report' && times.length > 1 && !times.some((t) => t.tag === 'OUT')) {
      const cleanOut =
        fallbackOut && fallbackOut !== '-' && fallbackOut !== '00:00:00'
          ? fallbackOut.trim().slice(0, 5)
          : null;
      if (cleanOut) {
        const outItem = times.find(
          (t) => !t.tag && (t.time.startsWith(cleanOut) || cleanOut.startsWith(t.time.slice(0, 5)))
        );
        if (outItem) {
          outItem.tag = 'OUT';
        }
      }
    }
  }

  if (times.length === 0) {
    const cleanIn = fallbackIn && fallbackIn !== '-' && fallbackIn !== '00:00:00' ? fallbackIn.trim() : null;
    const cleanOut = fallbackOut && fallbackOut !== '-' && fallbackOut !== '00:00:00' ? fallbackOut.trim() : null;
    if (cleanIn) {
      times.push({ time: cleanIn, tag: 'IN' });
    }
    if (cleanOut) {
      times.push({ time: cleanOut, tag: 'OUT' });
    }
  }

  if (times.length === 0) {
    return { count: 0, punches: [], dateGroups: [], formattedText: '-' };
  }

  let baseDateObj = new Date();
  if (recordDate) {
    if (recordDate instanceof Date) {
      baseDateObj = new Date(recordDate);
    } else {
      const s = String(recordDate).trim();
      if (s.includes('T')) {
        baseDateObj = new Date(s);
      } else {
        const [y, m, d] = s.split('-').map(Number);
        if (!Number.isNaN(y) && !Number.isNaN(m) && !Number.isNaN(d)) {
          baseDateObj = new Date(y, m - 1, d);
        } else {
          baseDateObj = new Date(s);
        }
      }
    }
  }

  let currentDayOffset = 0;
  let prevMins: number | null = null;
  const groupsMap = new Map<string, ParsedPunch[]>();
  const hasAnyExplicit = times.some((t) => Boolean(t.tag));

  const punches: ParsedPunch[] = times.map((item, idx) => {
    let tag: ParsedPunch['tag'] = (item.tag as ParsedPunch['tag']) || '';
    if (!tag) {
      if (mode === 'report') {
        if (idx === 0) tag = 'IN';
        else if (idx === times.length - 1 && times.length > 1) tag = 'OUT';
        else tag = idx % 2 === 0 ? 'IN' : 'OUT';
      } else if (!hasAnyExplicit) {
        const cleanInMins = fallbackIn && fallbackIn !== '-' ? parseTimeToMins(fallbackIn) : null;
        const cleanOutMins =
          fallbackOut && fallbackOut !== '-' && fallbackOut !== '00:00:00' ? parseTimeToMins(fallbackOut) : null;
        const itemMins = parseTimeToMins(item.time);

        if (cleanOutMins === null) {
          tag = 'IN';
        } else if (cleanInMins !== null && itemMins !== null) {
          tag = Math.abs(itemMins - cleanOutMins) < Math.abs(itemMins - cleanInMins) ? 'OUT' : 'IN';
        } else {
          tag = idx === 0 ? 'IN' : 'OUT';
        }
      }
    }

    const m = parseTimeToMins(item.time);
    if (m !== null) {
      if (prevMins !== null && m < prevMins - 1) {
        currentDayOffset++;
      }
      prevMins = m;
    }

    let dateKey = '';
    if (item.explicitDate) {
      dateKey = item.explicitDate;
    } else {
      const d = new Date(baseDateObj);
      d.setDate(d.getDate() + currentDayOffset);
      const dd = String(d.getDate()).padStart(2, '0');
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const yyyy = d.getFullYear();
      dateKey = `${dd}/${mm}/${yyyy}`;
    }

    const formatted = formatPunchWithDirection(item.time, tag);
    const punchObj: ParsedPunch = { time: item.time, tag, formatted, date: dateKey, dayOffset: currentDayOffset };
    if (!groupsMap.has(dateKey)) groupsMap.set(dateKey, []);
    groupsMap.get(dateKey)!.push(punchObj);
    return punchObj;
  });

  const dateGroups: PunchDateGroup[] = [];
  const groupBlocks: string[] = [];

  for (const [dateKey, pList] of groupsMap.entries()) {
    if (mode === 'report') {
      const formattedItems = pList.map((p) => `${p.time}${p.tag ? ` (${p.tag})` : ''}`);
      const pairLines: string[] = [];
      for (let i = 0; i < formattedItems.length; i += 2) {
        if (formattedItems[i + 1]) {
          pairLines.push(`${formattedItems[i]}, ${formattedItems[i + 1]}`);
        } else {
          pairLines.push(formattedItems[i]);
        }
      }
      dateGroups.push({ date: dateKey, punches: pList, lines: pairLines });
      groupBlocks.push(`${dateKey}\n${pairLines.join(',\n')}`);
    } else {
      const formattedItems = pList.map((p) => p.formatted || formatPunchWithDirection(p.time, p.tag));
      dateGroups.push({ date: dateKey, punches: pList, lines: formattedItems });
      groupBlocks.push(`${dateKey}\n${formattedItems.join('\n')}`);
    }
  }

  return {
    count: punches.length,
    punches,
    dateGroups,
    formattedText: groupBlocks.length > 0 ? groupBlocks.join('\n\n') : '-',
  };
}

export function formatPunchRecordsText(
  punchRecordsStr: string | null | undefined,
  fallbackIn?: string | null,
  fallbackOut?: string | null,
  recordDate?: string | Date | null
): string {
  return parsePunchRecords(punchRecordsStr, fallbackIn, fallbackOut, recordDate, 'report').formattedText;
}

export function calculateInsideOutsideTime(
  punchRecordsStr?: string | null,
  checkInStr?: string | null,
  checkOutStr?: string | null
): { inside: string; outside: string } {
  const parsed = parsePunchRecords(punchRecordsStr, checkInStr, checkOutStr, undefined, 'report');
  const punches = parsed.punches;

  const formatMins = (mins: number) => {
    const total = Math.round(mins);
    const h = Math.floor(total / 60);
    const m = total % 60;
    return `${h}h ${m}m`;
  };

  const allExplicitlyTagged =
    punches.length > 0 && punches.every((p) => p.tag === 'IN' || p.tag === 'OUT');
  if (allExplicitlyTagged) {
    const norm = normalizeDirectionalPunches(
      punches.map((p) => ({
        time: p.time,
        tag: p.tag as 'IN' | 'OUT',
        dayOffset: p.dayOffset,
      })),
      { ignoreSeconds: true }
    );
    return {
      inside: formatMins(norm.insideSeconds / 60),
      outside: formatMins(norm.outsideSeconds / 60),
    };
  }

  if (punches.length >= 2) {
    let totalInsideMinutes = 0;
    let totalOutsideMinutes = 0;

    for (let i = 0; i < punches.length; i += 2) {
      const inP = parseTimeToWholeMins(punches[i]?.time);
      const outP = parseTimeToWholeMins(punches[i + 1]?.time);

      if (inP !== null && outP !== null) {
        let diff = outP - inP;
        if (diff < 0) diff += 1440;
        totalInsideMinutes += diff;

        if (punches[i + 2]) {
          const nextIn = parseTimeToWholeMins(punches[i + 2]?.time);
          if (nextIn !== null) {
            let outDiff = nextIn - outP;
            if (outDiff < 0) outDiff += 1440;
            totalOutsideMinutes += outDiff;
          }
        }
      }
    }

    return {
      inside: formatMins(totalInsideMinutes),
      outside: formatMins(totalOutsideMinutes),
    };
  }

  const ci = parseTimeToWholeMins(checkInStr);
  const co = parseTimeToWholeMins(checkOutStr);
  if (ci !== null && co !== null) {
    let diff = co - ci;
    if (diff < 0) diff += 1440;
    const h = Math.floor(diff / 60);
    const m = Math.round(diff % 60);
    return {
      inside: `${h}h ${m}m`,
      outside: '0h 0m',
    };
  }

  return { inside: '-', outside: '-' };
}

export function isNightShiftRecord(
  row:
    | {
        inTime?: string | null;
        outTime?: string | null;
        checkIn?: string | null;
        checkOut?: string | null;
        remarks?: string | null;
        attendanceDetail?: string | null;
        pr_is_night_shift?: boolean | number | null;
        shiftStart?: string | null;
        shiftEnd?: string | null;
      }
    | null
    | undefined
): boolean {
  if (!row) return false;
  if (Boolean(row.pr_is_night_shift)) return true;
  const parseMin = (t: string) => {
    const parts = t.split(':').map(Number);
    return parts.length >= 2 && !Number.isNaN(parts[0]) && !Number.isNaN(parts[1]) ? parts[0] * 60 + parts[1] : null;
  };
  if (row.shiftStart && row.shiftEnd) {
    const sM = parseMin(String(row.shiftStart).trim());
    const eM = parseMin(String(row.shiftEnd).trim());
    if (sM !== null && eM !== null && eM < sM) return true;
  }
  const detail = (row.remarks || row.attendanceDetail || '').toLowerCase();
  if (detail.includes('night') || detail.includes('+1 day')) return true;
  const inT = row.inTime || row.checkIn;
  const outT = row.outTime || row.checkOut;
  if (!inT || !outT || inT === '-' || outT === '-' || inT === '00:00:00' || outT === '00:00:00') return false;
  const cleanIn = inT.replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
  const cleanOut = outT.replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
  const inM = parseMin(cleanIn);
  const outM = parseMin(cleanOut);
  return inM !== null && outM !== null && outM < inM;
}

export function calculateEffectiveWorkHours(
  storedHours: string | number | null | undefined,
  inTimeStr: string | null | undefined,
  outTimeStr: string | null | undefined,
  punchRecordsStr: string | null | undefined,
  remarksStr?: string | null | undefined
): number {
  const parseMin = (t: string) => {
    if (!t || t === '-' || t === '00:00:00') return null;
    const clean = t
      .replace(/\([IiOo]\)/g, '')
      .replace(/\(IN\)/gi, '')
      .replace(/\(OUT\)/gi, '')
      .trim();
    const parts = clean.split(':').map(Number);
    return parts.length >= 2 ? parts[0] * 60 + parts[1] : null;
  };

  const isNight = isNightShiftRecord({ inTime: inTimeStr, outTime: outTimeStr, remarks: remarksStr });

  if (punchRecordsStr && punchRecordsStr !== '-') {
    const parsed = parsePunchRecords(punchRecordsStr, inTimeStr, outTimeStr);
    if (parsed.punches && parsed.punches.length > 0) {
      const allExplicitlyTagged = parsed.punches.every((p) => p.tag === 'IN' || p.tag === 'OUT');
      if (allExplicitlyTagged) {
        const norm = normalizeDirectionalPunches(
          parsed.punches.map((p) => ({
            time: p.time,
            tag: p.tag as 'IN' | 'OUT',
            dayOffset: typeof p.dayOffset === 'number' ? p.dayOffset : undefined,
          })),
          { isNight }
        );
        return Math.round((norm.insideSeconds / 3600) * 100) / 100;
      }
    }
  }

  const parsedStored = parseFloat(String(storedHours || '0'));
  if (parsedStored > 0) return parsedStored;

  if (punchRecordsStr && punchRecordsStr !== '-') {
    const parsed = parsePunchRecords(punchRecordsStr, inTimeStr, outTimeStr);
    if (parsed.punches && parsed.punches.length >= 2) {
      const firstIn = parsed.punches.find((p) => p.tag === 'IN') || parsed.punches[0];
      const firstInMins = parseMin(firstIn.time);

      const punchMins: { mins: number; tag: 'IN' | 'OUT' }[] = [];
      for (const p of parsed.punches) {
        const m = parseMin(p.time);
        if (m !== null) {
          let adjusted = m;
          if (isNight && firstInMins !== null && m < firstInMins - 120) {
            adjusted += 1440;
          }
          punchMins.push({ mins: adjusted, tag: p.tag === 'OUT' ? 'OUT' : 'IN' });
        }
      }

      punchMins.sort((a, b) => a.mins - b.mins);

      let totalMinutes = 0;
      let lastIn: number | null = null;
      for (const p of punchMins) {
        if (p.tag === 'IN') {
          lastIn = p.mins;
        } else if (p.tag === 'OUT' && lastIn !== null) {
          totalMinutes += Math.max(0, p.mins - lastIn);
          lastIn = null;
        }
      }

      const hasAnyExplicitTag = parsed.punches.some((p) => p.tag === 'IN' || p.tag === 'OUT');
      if (totalMinutes === 0 && punchMins.length >= 2 && !hasAnyExplicitTag) {
        const span = punchMins[punchMins.length - 1].mins - punchMins[0].mins;
        if (span > 0) totalMinutes = span;
      }

      if (totalMinutes > 0) {
        return Math.round((totalMinutes / 60) * 100) / 100;
      }
    }
  }

  const inM = parseMin(inTimeStr || '');
  const outM = parseMin(outTimeStr || '');
  if (inM !== null && outM !== null) {
    let diff = outM - inM;
    if (diff < 0 || isNight) {
      if (diff < 0) diff += 1440;
    }
    if (diff > 0) {
      return Math.round((diff / 60) * 100) / 100;
    }
  }

  return 0;
}

export function computeReportEffectiveWorkHours(
  punches: ParsedPunch[],
  storedWorkHours: string | number | null | undefined,
  effCheckIn: string,
  effCheckOut: string,
  isMissedPunch: boolean
): string {
  let effectiveWorkHours: string | number = isMissedPunch ? '0' : storedWorkHours ?? 0;
  const allExplicit = punches.length > 0 && punches.every((p) => p.tag === 'IN' || p.tag === 'OUT');

  if (allExplicit) {
    const norm = normalizeDirectionalPunches(
      punches.map((p) => ({
        time: p.time,
        tag: p.tag as 'IN' | 'OUT',
        dayOffset: p.dayOffset,
      })),
      { ignoreSeconds: true }
    );
    return (norm.insideSeconds / 3600).toFixed(2);
  }

  if (
    !isMissedPunch &&
    (!effectiveWorkHours || parseFloat(String(effectiveWorkHours)) === 0) &&
    effCheckIn !== '-' &&
    effCheckOut !== '-'
  ) {
    const cinM = parseTimeToWholeMins(effCheckIn);
    const coutM = parseTimeToWholeMins(effCheckOut);
    if (cinM !== null && coutM !== null) {
      let diff = coutM - cinM;
      if (diff < 0) diff += 1440;
      effectiveWorkHours = (diff / 60).toFixed(2);
    }
  }

  return String(effectiveWorkHours ?? '0');
}

export function computeRowOtHours(
  row: AttendanceRowData,
  fallbackWorkHours?: number,
  effectiveStatusOverride?: string
): number {
  const resolved = resolveShiftTimes(
    row.punchRecords,
    row.checkIn,
    row.checkOut,
    isNightShiftRecord(row),
    { mergeFallbacks: true }
  );
  return computeAttendanceRowOtHours({
    row,
    effCheckIn: resolved.inTime !== '-' ? resolved.inTime : row.checkIn,
    effCheckOut: resolved.outTime !== '-' ? resolved.outTime : row.checkOut,
    workedHours: fallbackWorkHours,
    effectiveStatus: effectiveStatusOverride,
  });
}

export function isFutureDateYMD(
  dateStr: string,
  todayStr = format(new Date(), 'yyyy-MM-dd')
): boolean {
  return Boolean(dateStr) && dateStr > todayStr;
}

export function isHolidayOrWeekOffStatus(status: string, detail?: string | null): boolean {
  const upper = (status || '').toUpperCase().trim();
  if (upper === 'HOLIDAY' || upper === 'H' || WEEK_OFF_KEYWORDS.includes(upper) || upper === 'WEEKOFF') {
    return true;
  }
  return (detail || '').toLowerCase().includes('allocated off');
}

export function hasPunchOnRecord(r?: MonthlyAttendanceRecord | null): boolean {
  if (!r) return false;
  const punchTrimmed = r.punchRecords ? String(r.punchRecords).trim() : '';
  const hasPunchStr = Boolean(punchTrimmed && punchTrimmed !== '-' && punchTrimmed !== '[]');
  const hasCheckIn = Boolean(r.checkIn && r.checkIn !== '00:00:00' && r.checkIn !== '-');
  const hasCheckOut = Boolean(r.checkOut && r.checkOut !== '00:00:00' && r.checkOut !== '-');
  return hasPunchStr || hasCheckIn || hasCheckOut;
}

export function getRecordEffectiveStatus(
  r: AttendanceRowData | MonthlyAttendanceRecord | undefined | null,
  fallbackDateStr?: string,
  empDepartmentName?: string | null,
  companyHolidays?: readonly HolidayMasterLike[],
  autoSundayWO: boolean | AutoSundayCompanyLike | null = false
): string {
  const targetDateStr = r?.date || fallbackDateStr;
  const isSunday = isSundayDateStr(targetDateStr);
  const autoSundayForDate = isSunday && isAutoSundayWeekOffForDate(autoSundayWO, targetDateStr);

  if (!r) {
    if (targetDateStr && companyHolidays && companyHolidays.length > 0) {
      const h = findApplicableHolidayForEmployee(companyHolidays, targetDateStr, empDepartmentName);
      if (h) return holidayStatusAndDetail(h.pr_holiday_name).status;
    }
    if (autoSundayForDate) {
      return 'WEEK_OFF';
    }
    if (!fallbackDateStr) return 'NOT_MARKED';
    return isFutureDateYMD(fallbackDateStr) ? 'NOT_MARKED' : 'ABSENT';
  }

  const rawStatus = (r.status || '').toUpperCase();
  if (
    ['HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'WEEKLY OFF', 'WEEKLY_OFF', 'LEAVE', 'OD', 'ON_DUTY'].includes(
      rawStatus
    )
  ) {
    return rawStatus;
  }

  const isNight = isNightShiftRecord(r);
  const resolved = resolveShiftTimes(r.punchRecords, r.checkIn, r.checkOut, isNight);
  const hasExplicitTags = hasExplicitDirectionInRecords(r.punchRecords);
  const inTime =
    resolved.inTime !== '-'
      ? resolved.inTime
      : hasExplicitTags
        ? '-'
        : r.checkIn && r.checkIn !== '00:00:00' && r.checkIn !== '-'
          ? r.checkIn
          : '-';
  const outTime =
    resolved.outTime !== '-'
      ? resolved.outTime
      : hasExplicitTags
        ? '-'
        : r.checkOut && r.checkOut !== '00:00:00' && r.checkOut !== '-'
          ? r.checkOut
          : '-';
  const hasIn = inTime !== '-';
  const hasOut = outTime !== '-';

  if (hasIn && hasOut) {
    const detailStr = String(r.attendanceDetail || '');
    if (hasAttendancePenaltyDemotion(r) || rawStatus === 'HALF_DAY') return rawStatus;

    const fullTarget = parseFloat(String(r.pr_full_day_hours ?? '')) || 0;
    if (fullTarget <= 0) return rawStatus || 'ABSENT';
    const effH = calculateEffectiveWorkHours(r.workHours, inTime, outTime, r.punchRecords, r.attendanceDetail);
    const halfTarget = fullTarget * 0.5;
    const detailLower = detailStr.toLowerCase();
    const isBackendPresentWithGraceOrRule =
      rawStatus === 'PRESENT' &&
      !detailLower.includes('active workday in progress') &&
      (detailLower.includes('grace applied') || effH >= halfTarget);
    if (effH >= fullTarget || isBackendPresentWithGraceOrRule) return 'PRESENT';
    if (effH >= halfTarget) return 'HALF_DAY';
    return 'ABSENT';
  }

  if ((hasIn && !hasOut) || (!hasIn && hasOut)) {
    const normDate = getRecordDateStr(targetDateStr);
    const todayStr = format(new Date(), 'yyyy-MM-dd');
    if (hasIn && !hasOut && normDate && normDate >= todayStr) {
      return 'PRESENT';
    }
    const parsedForAge = parsePunchRecords(r.punchRecords, r.checkIn, r.checkOut, r.date || normDate);
    if (hasMissedPunchElapsed24h(r.date || normDate, hasIn ? inTime : outTime, parsedForAge.punches[0]?.time)) {
      return 'ABSENT';
    }
    return 'PENDING';
  }

  if (
    targetDateStr &&
    companyHolidays &&
    companyHolidays.length > 0 &&
    ['', 'ABSENT', 'MISSING', 'NOT_RECORDED', 'NOT_MARKED'].includes(rawStatus)
  ) {
    const h = findApplicableHolidayForEmployee(
      companyHolidays,
      targetDateStr,
      empDepartmentName || r?.pr_department_name
    );
    if (h) return holidayStatusAndDetail(h.pr_holiday_name).status;
  }

  if (autoSundayForDate && !hasIn && !hasOut) {
    return 'WEEK_OFF';
  }

  const detail = (r.attendanceDetail || '').toLowerCase();
  if (detail.includes('allocated off') || detail.includes('week off')) {
    return 'WEEK_OFF';
  }

  return rawStatus || 'ABSENT';
}

export function summarizeEmployeePeriod(
  records: readonly AttendanceRowData[],
  startStr: string,
  endStr: string,
  empDepartmentName?: string | null,
  companyHolidays?: readonly HolidayMasterLike[],
  autoSundayWO: boolean | AutoSundayCompanyLike | null = false
) {
  const days = eachDayOfInterval({ start: parseYMD(startStr), end: parseYMD(endStr) });
  const todayStr = format(new Date(), 'yyyy-MM-dd');
  const recordByDate = new Map<string, AttendanceRowData>();
  records.forEach((r) => {
    if (r?.date && !recordByDate.has(r.date)) {
      recordByDate.set(r.date, r);
    }
  });

  let pCount = 0;
  let aCount = 0;
  let hdCount = 0;
  let wCount = 0;
  let oCount = 0;
  let hCount = 0;
  let notMarked = 0;

  days.forEach((day) => {
    const dayStr = format(day, 'yyyy-MM-dd');
    const isSunday = day.getDay() === 0;
    const autoSundayForDate = isSunday && isAutoSundayWeekOffForDate(autoSundayWO, dayStr);
    const rec = recordByDate.get(dayStr);

    if (!rec) {
      if (companyHolidays && companyHolidays.length > 0) {
        const matchedHol = findApplicableHolidayForEmployee(companyHolidays, dayStr, empDepartmentName);
        if (matchedHol) {
          const holStatus = holidayStatusAndDetail(matchedHol.pr_holiday_name).status;
          if (holStatus === 'WEEK_OFF') wCount++;
          else {
            oCount++;
            hCount++;
          }
          return;
        }
      }
      if (autoSundayForDate) {
        wCount++;
        return;
      }
      if (isFutureDateYMD(dayStr, todayStr)) {
        notMarked++;
      } else {
        aCount++;
      }
      return;
    }

    const effStatus = getRecordEffectiveStatus(rec, dayStr, empDepartmentName, companyHolidays, autoSundayWO);
    const statusVal = effStatus.toUpperCase();

    if (effStatus === 'PRESENT') pCount++;
    else if (effStatus === 'HALF_DAY') hdCount++;
    else if (statusVal === 'WEEK_OFF' || statusVal === 'WO' || WEEK_OFF_KEYWORDS.includes(statusVal)) {
      wCount++;
    } else if (statusVal === 'HOLIDAY' || statusVal === 'H') {
      hCount++;
      oCount++;
    } else if (effStatus === 'ABSENT') {
      if (autoSundayForDate && !hasPunchOnRecord(rec)) {
        wCount++;
      } else {
        aCount++;
      }
    } else if (effStatus === 'NOT_MARKED') {
      notMarked++;
    } else {
      const detail = (rec.attendanceDetail || '').toLowerCase();
      if (detail.includes('allocated off') || detail.includes('week off')) {
        wCount++;
      } else {
        oCount++;
      }
    }
  });

  return {
    totalDays: days.length,
    pCount,
    aCount,
    hdCount,
    wCount,
    oCount,
    hCount,
    notMarked,
  };
}

export function buildMonthlyPunchLogRows(
  records: readonly MonthlyAttendanceRecord[],
  startStr: string,
  endStr: string,
  empDepartmentName?: string | null,
  companyHolidays?: readonly HolidayMasterLike[],
  autoSundayWO: boolean | AutoSundayCompanyLike | null = false
): MonthlyPunchLogEntry[] {
  const days = eachDayOfInterval({ start: parseYMD(startStr), end: parseYMD(endStr) });
  const recordByDate = new Map<string, MonthlyAttendanceRecord>();
  records.forEach((r) => {
    if (r?.date && !recordByDate.has(r.date)) {
      recordByDate.set(r.date, r);
    }
  });

  const entries: MonthlyPunchLogEntry[] = [];

  days.forEach((day) => {
    const dayStr = format(day, 'yyyy-MM-dd');
    const isSunday = day.getDay() === 0;
    const autoSundayForDate = isSunday && isAutoSundayWeekOffForDate(autoSundayWO, dayStr);
    const rec = recordByDate.get(dayStr);
    const matchedHol =
      companyHolidays && companyHolidays.length > 0
        ? findApplicableHolidayForEmployee(companyHolidays, dayStr, empDepartmentName)
        : null;
    const holInfo = matchedHol ? holidayStatusAndDetail(matchedHol.pr_holiday_name) : null;

    if (rec) {
      const effStatus = getRecordEffectiveStatus(rec, dayStr, empDepartmentName, companyHolidays, autoSundayWO);
      const hasPunch = hasPunchOnRecord(rec);
      const isHolidayOrOff = isHolidayOrWeekOffStatus(effStatus, rec.attendanceDetail);
      const holDetail = holInfo
        ? holInfo.detail
        : autoSundayForDate && !hasPunch
          ? 'Sunday Week-Off'
          : '';
      entries.push({
        record: { ...rec, date: dayStr },
        effStatus,
        holDetail,
        hasPunch,
        isHolidayOrOff,
      });
      return;
    }

    if (holInfo) {
      entries.push({
        record: {
          date: dayStr,
          status: holInfo.status,
          attendanceDetail: holInfo.detail,
          checkIn: null,
          checkOut: null,
          punchRecords: null,
          workHours: 0,
        },
        effStatus: holInfo.status,
        holDetail: holInfo.detail,
        hasPunch: false,
        isHolidayOrOff: true,
      });
      return;
    }

    if (autoSundayForDate) {
      entries.push({
        record: {
          date: dayStr,
          status: 'WEEK_OFF',
          attendanceDetail: 'Sunday Week-Off',
          checkIn: null,
          checkOut: null,
          punchRecords: null,
          workHours: 0,
        },
        effStatus: 'WEEK_OFF',
        holDetail: 'Sunday Week-Off',
        hasPunch: false,
        isHolidayOrOff: true,
      });
      return;
    }

    const fallbackStatus = getRecordEffectiveStatus(
      undefined,
      dayStr,
      empDepartmentName,
      companyHolidays,
      autoSundayWO
    );
    entries.push({
      record: {
        date: dayStr,
        status: fallbackStatus,
        attendanceDetail: null,
        checkIn: null,
        checkOut: null,
        punchRecords: null,
        workHours: 0,
      },
      effStatus: fallbackStatus,
      holDetail: '',
      hasPunch: false,
      isHolidayOrOff: false,
    });
  });

  return entries;
}
