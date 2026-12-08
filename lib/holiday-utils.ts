/**
 * Shared pure utilities for resolving company holidays across API routes,
 * payroll calculators, and client-side attendance views.
 */

export interface HolidayMasterLike {
  pr_holiday_id?: number;
  pr_company_id?: number;
  pr_holiday_name?: string | null;
  pr_holiday_date?: string | Date | null;
  pr_holiday_type?: string | null;
  pr_holiday_session?: string | null;
  pr_applicable_branch?: string | null;
  pr_is_active?: number | boolean | null;
}

export function normalizeHolidayDateStr(val: unknown): string {
  if (!val) return '';
  if (val instanceof Date) {
    if (Number.isNaN(val.getTime())) return '';
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const str = String(val).trim();
  if (!str) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  if (/^\d{4}-\d{2}-\d{2}[T\s]/.test(str)) {
    if (str.includes('T') && (str.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(str))) {
      const parsed = new Date(str);
      if (!Number.isNaN(parsed.getTime())) {
        const y = parsed.getFullYear();
        const m = String(parsed.getMonth() + 1).padStart(2, '0');
        const d = String(parsed.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
      }
    }
    return str.slice(0, 10);
  }
  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    const d = String(parsed.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return str.slice(0, 10);
}

export function isSundayDateStr(dateStr?: string | Date | null): boolean {
  if (!dateStr) return false;
  if (dateStr instanceof Date) {
    return dateStr.getDay() === 0;
  }
  const clean = String(dateStr).split('T')[0].trim();
  const parts = clean.split('-').map(Number);
  if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) {
    const d = new Date(parts[0], parts[1] - 1, parts[2]);
    return d.getDay() === 0;
  }
  return false;
}

export function parseApplicableDepartments(branch?: string | null): string[] {
  if (!branch) return [];
  return String(branch)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function isHolidayAllCompany(branch?: string | null): boolean {
  const raw = String(branch ?? '').trim();
  if (!raw) return true;
  const lower = raw.toLowerCase();
  if (lower === 'all' || lower === 'entire company') return true;
  const parts = parseApplicableDepartments(raw);
  if (parts.length === 0) return true;
  return parts.some((p) => {
    const pl = p.toLowerCase();
    return pl === 'all' || pl === 'entire company';
  });
}

export function isHolidayWeekOff(holidayName?: string | null): boolean {
  const lower = String(holidayName ?? '').trim().toLowerCase();
  return lower === 'week-off' || lower === 'week off' || lower === 'weekoff' || lower === 'wo';
}

export function holidayStatusAndDetail(holidayName?: string | null): {
  status: 'HOLIDAY' | 'WEEK_OFF';
  detail: string;
} {
  const name = String(holidayName ?? '').trim();
  if (isHolidayWeekOff(name)) {
    return { status: 'WEEK_OFF', detail: 'Week-Off' };
  }
  return {
    status: 'HOLIDAY',
    detail: name ? `Holiday: ${name}` : 'Company Holiday',
  };
}

export function doesHolidayApplyToDepartment(
  branch?: string | null,
  employeeDepartment?: string | null
): boolean {
  if (isHolidayAllCompany(branch)) return true;
  const dept = String(employeeDepartment ?? '').trim().toLowerCase();
  if (!dept) return false;
  const branches = parseApplicableDepartments(branch);
  return branches.some((b) => b.toLowerCase() === dept);
}

export function findApplicableHolidayForEmployee<T extends HolidayMasterLike>(
  holidays: readonly T[],
  dateStr: string,
  employeeDepartment?: string | null
): T | null {
  const targetDate = normalizeHolidayDateStr(dateStr);
  if (!targetDate || !Array.isArray(holidays) || holidays.length === 0) return null;

  let allCompanyMatch: T | null = null;
  for (const h of holidays) {
    if (h.pr_is_active === 0 || h.pr_is_active === false) continue;
    if (normalizeHolidayDateStr(h.pr_holiday_date) !== targetDate) continue;

    if (isHolidayAllCompany(h.pr_applicable_branch)) {
      if (!allCompanyMatch) allCompanyMatch = h;
      continue;
    }

    if (doesHolidayApplyToDepartment(h.pr_applicable_branch, employeeDepartment)) {
      return h;
    }
  }
  return allCompanyMatch;
}

export function hasAttendancePunchTime(value: unknown): boolean {
  if (value == null) return false;
  const s = String(value).trim();
  return s !== '' && s !== '00:00:00' && s !== '00:00' && s !== '-' && s.toLowerCase() !== 'null';
}

export function getYearsInDateRange(
  startDate?: string | null,
  endDate?: string | null
): number[] {
  const s = normalizeHolidayDateStr(startDate);
  const e = normalizeHolidayDateStr(endDate);
  const fallbackYear = new Date().getFullYear();
  const y1 = s ? parseInt(s.slice(0, 4), 10) : fallbackYear;
  const y2 = e ? parseInt(e.slice(0, 4), 10) : y1;
  const minY = Math.min(y1 || fallbackYear, y2 || fallbackYear);
  const maxY = Math.max(y1 || fallbackYear, y2 || fallbackYear);
  const years: number[] = [];
  for (let y = minY; y <= maxY && years.length < 10; y++) {
    years.push(y);
  }
  return years;
}

export async function fetchCompanyHolidaysForRange(
  fetcher: (url: string) => Promise<Response>,
  companyId: string | number,
  startDate?: string | null,
  endDate?: string | null
): Promise<HolidayMasterLike[]> {
  if (!companyId) return [];
  const years = getYearsInDateRange(startDate, endDate);
  const results = await Promise.all(
    years.map(async (y) => {
      try {
        const res = await fetcher(
          `/api/holiday?companyId=${encodeURIComponent(String(companyId))}&year=${y}`
        );
        if (!res.ok) return [];
        const json = await res.json();
        return Array.isArray(json?.data) ? (json.data as HolidayMasterLike[]) : [];
      } catch {
        return [];
      }
    })
  );
  const byKey = new Map<string, HolidayMasterLike>();
  for (const list of results) {
    for (const h of list) {
      const k =
        h.pr_holiday_id != null
          ? String(h.pr_holiday_id)
          : `${normalizeHolidayDateStr(h.pr_holiday_date)}|${h.pr_applicable_branch || 'ALL'}|${h.pr_holiday_name || ''}`;
      if (!byKey.has(k)) byKey.set(k, h);
    }
  }
  return Array.from(byKey.values());
}

export interface ReportDepartmentLike {
  pr_department_id?: number | string | null;
  pr_department_name?: string | null;
}

export interface AutoSundayPeriod {
  from: string | null;
  to: string | null;
}

export interface AutoSundayCompanyLike {
  pr_auto_sunday_week_off?: number | boolean | string | null;
  pr_auto_sunday_week_off_until?: string | Date | null;
  pr_auto_sunday_week_off_history?: string | AutoSundayPeriod[] | null;
  autoSundayWeekOff?: boolean | number | string | null;
  autoSundayWeekOffUntil?: string | Date | null;
  autoSundayWeekOffHistory?: string | AutoSundayPeriod[] | null;
}

export interface ReportCompanyLike extends AutoSundayCompanyLike {
  pr_company_id?: number | string | null;
}

export function parseAutoSundayHistory(
  raw: string | AutoSundayPeriod[] | null | undefined
): AutoSundayPeriod[] | null {
  if (raw == null || raw === '') return null;
  let arr: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      arr = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(arr)) return null;
  return arr
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      from: item.from ? normalizeHolidayDateStr(item.from) || null : null,
      to: item.to ? normalizeHolidayDateStr(item.to) || null : null,
    }));
}

export function transitionAutoSundayHistory(params: {
  existingHistoryRaw?: string | AutoSundayPeriod[] | null;
  wasEnabled: boolean;
  existingUntil?: string | Date | null;
  nextEnabled: boolean;
  todayYMD: string;
  yesterdayYMD: string;
}): { history: AutoSundayPeriod[]; until: string | null } {
  const { existingHistoryRaw, wasEnabled, existingUntil, nextEnabled, todayYMD, yesterdayYMD } = params;
  const parsed = parseAutoSundayHistory(existingHistoryRaw);
  const normUntil = normalizeHolidayDateStr(existingUntil) || null;

  const periods: AutoSundayPeriod[] =
    parsed !== null
      ? parsed.map((p) => ({ ...p }))
      : wasEnabled
        ? [{ from: null, to: null }]
        : normUntil
          ? [{ from: null, to: normUntil }]
          : [];

  if (nextEnabled) {
    const hasOpen = periods.some((p) => p.to === null);
    if (!hasOpen) {
      periods.push({ from: todayYMD, to: null });
    }
    return { history: periods, until: normUntil };
  }

  const closedPeriods: AutoSundayPeriod[] = [];
  for (const p of periods) {
    if (p.to === null) {
      if (p.from && p.from > yesterdayYMD) {
        continue;
      }
      closedPeriods.push({ from: p.from, to: yesterdayYMD });
    } else {
      closedPeriods.push(p);
    }
  }

  let latestTo: string | null = null;
  for (const p of closedPeriods) {
    if (p.to && (!latestTo || p.to > latestTo)) {
      latestTo = p.to;
    }
  }
  return { history: closedPeriods, until: latestTo };
}

export function isAutoSundayWeekOffEnabled(
  company?: AutoSundayCompanyLike | Record<string, unknown> | null
): boolean {
  if (!company) return false;
  const cfg = company as AutoSundayCompanyLike;
  const raw =
    cfg.pr_auto_sunday_week_off !== undefined
      ? cfg.pr_auto_sunday_week_off
      : cfg.autoSundayWeekOff;
  return raw === 1 || raw === true || String(raw) === '1';
}

export function isAutoSundayWeekOffForDate(
  company: AutoSundayCompanyLike | Record<string, unknown> | boolean | null | undefined,
  dateStr?: string | Date | null
): boolean {
  if (company == null || company === false) return false;
  if (company === true) return true;
  const cfg = company as AutoSundayCompanyLike;

  const rawHist =
    cfg.pr_auto_sunday_week_off_history !== undefined
      ? cfg.pr_auto_sunday_week_off_history
      : cfg.autoSundayWeekOffHistory;
  const history = parseAutoSundayHistory(rawHist);
  const targetStr = normalizeHolidayDateStr(dateStr);

  if (history !== null) {
    if (!targetStr) return false;
    return history.some((p) => (!p.from || targetStr >= p.from) && (!p.to || targetStr <= p.to));
  }

  if (isAutoSundayWeekOffEnabled(cfg)) return true;

  const untilRaw =
    cfg.pr_auto_sunday_week_off_until !== undefined
      ? cfg.pr_auto_sunday_week_off_until
      : cfg.autoSundayWeekOffUntil;
  const untilStr = normalizeHolidayDateStr(untilRaw);
  if (!untilStr || !targetStr) return false;
  return targetStr <= untilStr;
}

export interface ReportEmployeeLike {
  id?: number | string | null;
  pr_employee_id?: number | string | null;
  pr_first_name?: string | null;
  pr_last_name?: string | null;
  pr_department_id?: number | string | null;
  pr_department_name?: string | null;
  pr_date_of_joining?: string | Date | null;
  pr_full_day_hours?: number | string | null;
}

export interface AttendanceRecordLike {
  pr_attendance_id?: number | string;
  pr_employee_id?: number | string | null;
  id?: number | string | null;
  pr_business_id?: number | string | null;
  pr_first_name?: string | null;
  pr_last_name?: string | null;
  pr_department_id?: number | string | null;
  pr_department_name?: string | null;
  date: string;
  checkIn?: string | null;
  checkOut?: string | null;
  workHours?: number | string | null;
  otHours?: number | string | null;
  status?: string | null;
  pr_full_day_hours?: number | string | null;
  attendanceDetail?: string | null;
  [key: string]: unknown;
}

export function buildSingleEmployeeDateRangeRows<T extends AttendanceRecordLike>(params: {
  employee: ReportEmployeeLike;
  departments: readonly ReportDepartmentLike[];
  companies: readonly ReportCompanyLike[];
  selectedCompanyId: string;
  holidays: readonly HolidayMasterLike[];
  startDate: string;
  endDate: string;
  selectedStatus?: string;
  dbRecordsMap: Map<string, T>;
}): Array<T | AttendanceRecordLike> {
  const {
    employee,
    departments,
    companies,
    selectedCompanyId,
    holidays,
    startDate,
    endDate,
    selectedStatus,
    dbRecordsMap,
  } = params;

  const sNorm = normalizeHolidayDateStr(startDate);
  const eNorm = normalizeHolidayDateStr(endDate);
  if (!sNorm || !eNorm || !employee) return [];

  const curr = new Date(`${sNorm}T00:00:00`);
  const last = new Date(`${eNorm}T00:00:00`);
  if (Number.isNaN(curr.getTime()) || Number.isNaN(last.getTime()) || curr > last) {
    return [];
  }

  const empDept = (departments || []).find(
    (d) => String(d.pr_department_id) === String(employee.pr_department_id)
  );
  const empDeptName = empDept?.pr_department_name || employee.pr_department_name || null;

  const selectedComp = (companies || []).find(
    (c) => String(c.pr_company_id) === String(selectedCompanyId)
  );

  const dojStr = normalizeHolidayDateStr(employee.pr_date_of_joining);
  const wantedStatus = String(selectedStatus || '').trim().toUpperCase();

  const rows: Array<T | AttendanceRecordLike> = [];
  let count = 0;
  while (curr <= last && count < 400) {
    const y = curr.getFullYear();
    const m = String(curr.getMonth() + 1).padStart(2, '0');
    const day = String(curr.getDate()).padStart(2, '0');
    const dStr = `${y}-${m}-${day}`;
    const isSunday = curr.getDay() === 0;

    const existingRow = dbRecordsMap.get(dStr);
    if (existingRow) {
      const punchTrimmed = existingRow.punchRecords ? String(existingRow.punchRecords).trim() : '';
      const hasPunchStr = Boolean(punchTrimmed && punchTrimmed !== '-' && punchTrimmed !== '[]');
      const hasCheckIn = Boolean(existingRow.checkIn && existingRow.checkIn !== '00:00:00' && existingRow.checkIn !== '-');
      const hasCheckOut = Boolean(existingRow.checkOut && existingRow.checkOut !== '00:00:00' && existingRow.checkOut !== '-');
      const hasPunch = hasPunchStr || hasCheckIn || hasCheckOut;
      const rawSt = String(existingRow.status || '').toUpperCase();

      if (!hasPunch && (rawSt === 'ABSENT' || !rawSt || rawSt === 'NOT_MARKED' || rawSt === 'MISSING')) {
        const matchedHoliday = findApplicableHolidayForEmployee(holidays, dStr, empDeptName);
        if (matchedHoliday) {
          const mapped = holidayStatusAndDetail(matchedHoliday.pr_holiday_name);
          existingRow.status = mapped.status;
          existingRow.attendanceDetail = existingRow.attendanceDetail || mapped.detail;
        } else if (isSunday && isAutoSundayWeekOffForDate(selectedComp, dStr)) {
          existingRow.status = 'WEEK_OFF';
          existingRow.attendanceDetail = existingRow.attendanceDetail || 'Sunday Week-Off';
        }
      }
      rows.push(existingRow);
    } else if (!dojStr || dStr >= dojStr) {
      const matchedHoliday = findApplicableHolidayForEmployee(holidays, dStr, empDeptName);
      let virtualStatus = 'ABSENT';
      let virtualDetail = 'No Attendance Data Found';

      if (matchedHoliday) {
        const mapped = holidayStatusAndDetail(matchedHoliday.pr_holiday_name);
        virtualStatus = mapped.status;
        virtualDetail = mapped.detail;
      } else if (isSunday && isAutoSundayWeekOffForDate(selectedComp, dStr)) {
        virtualStatus = 'WEEK_OFF';
        virtualDetail = 'Sunday Week-Off';
      }

      const matchesFilter =
        !wantedStatus ||
        ((wantedStatus === 'WEEK_OFF' || wantedStatus === 'WO')
          ? virtualStatus === 'WEEK_OFF'
          : virtualStatus === wantedStatus);

      if (matchesFilter) {
        rows.push({
          pr_attendance_id: matchedHoliday
            ? `hol-${employee.pr_employee_id}-${dStr}`
            : `v-${dStr}`,
          pr_employee_id: employee.pr_employee_id,
          id: employee.id,
          pr_business_id: employee.pr_employee_id,
          pr_first_name: employee.pr_first_name,
          pr_last_name: employee.pr_last_name,
          pr_department_id: employee.pr_department_id,
          pr_department_name: empDeptName || '',
          date: dStr,
          checkIn: null,
          checkOut: null,
          workHours: 0,
          otHours: 0,
          status: virtualStatus,
          pr_full_day_hours: employee.pr_full_day_hours,
          attendanceDetail: virtualDetail,
        });
      }
    }

    curr.setDate(curr.getDate() + 1);
    count++;
  }

  return rows;
}
