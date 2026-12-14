import { NextResponse } from 'next/server';
import pool, { DBConnection, RowDataPacket, ensureCompanyAutoSundayCol, ensureCompanyAttendanceSettingsCols } from '@/lib/db';
import { isManualAttendanceRow, MANUAL_ATTENDANCE_ACTOR_SQL_LIST } from '@/lib/manual-attendance-protection';
import {
  generateAttendanceDetail,
  getEmployeeShiftForDate,
  determineAttendanceStatus,
  getApprovedPermission,
  calculateOvertimeHoursAfterShiftEnd,
  evaluatePermissionWaiver,
  getPermissionDurationHours,
  getShiftDurationHours,
  getShiftNightCutoffMinutes,
  shiftYMD,
  formatHoursToHM,
  timeToMinutes,
  countMonthlyPermissionUsage
} from '@/lib/shift-attendance';
import {
  ensurePenaltySchema,
  recalculateEmployeesFromEarliestDates,
} from '@/lib/late-penalty-service';
import { getOvertimeRules } from '@/lib/db-payroll';
import { applyOtRuleLimits, calculateCentralizedOvertime } from '@/lib/centralized-ot-calculator';
import * as XLSX from 'xlsx';
import { verifyAuth, checkPermission } from '../../utils/auth';
import { formatEmployeeName } from '@/lib/utils/employeeFilter';
import { PDFParse } from 'pdf-parse';
import { logActivityBatch, ActivityLogBatchItem } from '@/lib/activity-logger';
import {
  AutoSundayCompanyLike,
  findApplicableHolidayForEmployee,
  holidayStatusAndDetail,
  isAutoSundayWeekOffForDate,
  HolidayMasterLike,
} from '@/lib/holiday-utils';
import { normalizeDirectionalPunches } from '@/lib/punch-normalization';

export const dynamic = 'force-dynamic';

interface CsvAttendanceRow {
  pr_employee_id: string | number;
  pr_potential_ids?: string[];
  pr_attendance_date: string;
  pr_punches: string[];
}

interface EmployeeMapRow extends RowDataPacket {
  id: number;
  pr_employee_id: string | number;
  pr_employee_code?: string | number;
  pr_first_name?: string | null;
  pr_middle_name?: string | null;
  pr_last_name?: string | null;
  pr_department_name?: string | null;
  pr_enable_custom_hours_salary?: number;
  pr_more_than_half_day_hours?: string | number | null;
  pr_custom_min_work_hours?: string | number | null;
  pr_custom_work_interval_minutes?: string | number | null;
  pr_auto_half_day_enabled?: number;
}

const normalizeCsvHeader = (header: string) =>
  header.replace(/^\uFEFF/, '').trim().toLowerCase().replace(/[\s_\-()./]+/g, '');

const calculateCsvWorkHours = (checkIn: string, checkOut: string) => {
  // HH:MM only — ignore :SS seconds to match Report, Attendance UI & Payroll calculations
  const [inH, inM] = checkIn.split(':').map(Number);
  const [outH, outM] = checkOut.split(':').map(Number);
  const inMin: number = (inH || 0) * 60 + (inM || 0);
  let outMin: number = (outH || 0) * 60 + (outM || 0);
  if (outMin < inMin) outMin += 1440;
  return Number(((outMin - inMin) / 60).toFixed(2));
};

const normalizeEmployeeLookupValue = (v: any) => {
  const raw = String(v ?? '').trim();
  if (!raw || raw === '0' || raw === '-') return null;
  return { raw, upper: raw.toUpperCase(), numeric: raw.replace(/^[^0-9]+/, '').replace(/^0+/, '') };
};
const parseDateFromCell = (v: any): string => {
  if (v instanceof Date) {
    const y = v.getFullYear();
    const m = String(v.getMonth() + 1).padStart(2, '0');
    const d = String(v.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const cleaned = String(v ?? '').trim();
  if (!cleaned || cleaned.toLowerCase() === 'punch') return '';
  // Excel Serial
  if (/^\d{5}(\.\d+)?$/.test(cleaned)) {
    const d = new Date(Date.UTC(1899, 11, 30));
    d.setTime(d.getTime() + Math.round(Number(cleaned) * 86400000));
    return d.toISOString().split('T')[0];
  }

  // Look for DD-MM-YYYY or DD/MM/YYYY or YYYY-MM-DD or DD.MM.YYYY
  // Support up to 2 separators (dash, slash, dot, space)
  const m = cleaned.match(/(\d{1,4})[\/\.\s-]{1,2}(\d{1,2})[\/\.\s-]{1,2}(\d{1,4})/);
  if (m) {
    let [, p1, p2, p3] = m;

    // YYYY-MM-DD
    if (p1.length === 4) {
      return `${p1}-${p2.padStart(2, '0')}-${p3.padStart(2, '0')}`;
    }

    // Assume DD-MM-YYYY (p1=Day, p2=Month, p3=Year)
    // If p1 > 12 and p2 <= 12, it's definitely DD-MM
    // If p1 <= 12 and p2 > 12, it's likely MM-DD but in our context (India), it's probably DD-MM and it's just a later day of the month.
    // However, if we forced MM-DD we'd break 13-01. So we ALWAYS assume DD-MM for this system.
    const y = p3.length === 2 ? `20${p3}` : p3;
    return `${y}-${p2.padStart(2, '0')}-${p1.padStart(2, '0')}`;
  }

  // Text-based dates like "29-Apr-2026" or "Oct 12, 2026"
  if (/[a-zA-Z]/.test(cleaned) && /\d/.test(cleaned)) {
    // Avoid parsing random alphanumeric codes as dates
    if (!/^[A-Z0-9\-\/]{1,15}$/i.test(cleaned.replace(/[-\/]/g, '')) || cleaned.includes('-') || cleaned.includes(' ')) {
      const parsedDate = new Date(cleaned);
      if (!isNaN(parsedDate.getTime())) {
        const y = parsedDate.getFullYear();
        if (y > 2005) { // Avoid weird default years like 2001 for incomplete strings
          const m = String(parsedDate.getMonth() + 1).padStart(2, '0');
          const day = String(parsedDate.getDate()).padStart(2, '0');
          return `${y}-${m}-${day}`;
        }
      }
    }
  }

  // Support DD-MM or DD/MM (assume current year)
  const m2 = cleaned.match(/^(\d{1,2})[\/\s-]{1,2}(\d{1,2})$/);
  if (m2) {
    const y = new Date().getFullYear();
    return `${y}-${m2[2].padStart(2, '0')}-${m2[1].padStart(2, '0')}`;
  }

  return '';
};

const parseTimeFromCell = (v: any, allowHourOnly = false): string => {
  const cleaned = String(v ?? '').trim();
  if (!cleaned || cleaned === '0' || cleaned === '-' || cleaned === '00:00' || cleaned === '00:00:00' || cleaned === '0:00') return '';

  if (cleaned.includes('GMT') || (cleaned.length > 20 && cleaned.includes('00:00:00'))) {
    return '';
  }

  // Support numeric Excel fraction times (e.g. 0.375 for 09:00:00)
  if (/^0\.\d+$/.test(cleaned)) {
    const numeric = Number(cleaned);
    if (!Number.isNaN(numeric) && numeric > 0 && numeric < 1) {
      const totalSeconds = Math.round(numeric * 86400);
      const hour = Math.floor(totalSeconds / 3600) % 24;
      const minute = Math.floor((totalSeconds % 3600) / 60);
      const second = totalSeconds % 60;
      return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`;
    }
  }

  // Support accidental Excel serial date for year 2000 (e.g. 36774 from typing "9.5.00")
  if (/^\d{5}(\.\d+)?$/.test(cleaned)) {
    const num = Number(cleaned);
    if (num >= 36526 && num <= 36891) {
      const d = new Date(Math.round((num - 25569) * 86400 * 1000));
      if (!isNaN(d.getTime())) {
        const h = String(d.getUTCMonth() + 1).padStart(2, '0');
        const m = String(d.getUTCDate()).padStart(2, '0');
        return `${h}:${m}:00`;
      }
    }
  }

  // Support HH:mm or HH.mm or HH:mm:ss. MUST have a colon or dot to be a time, OR an AM/PM tag.
  // This prevents parts of dates like "02-01-2026" being matched as "02" and "01".
  const tm = cleaned.match(/(\d{1,2})[:\.](\d{1,2})(?:[:\.](\d{1,2}))?(\s*[AP]M)?/i) ||
    cleaned.match(/(\d{1,2})\s+([0-5][0-9])(\s*[AP]M)/i);

  if (tm) {
    let [, h, m, s = '0', ap] = tm;
    let hour = Number(h);

    if (ap?.toUpperCase().includes('PM') && hour < 12) hour += 12;
    if (ap?.toUpperCase().includes('AM') && hour === 12) hour = 0;

    if (hour === 24) hour = 0;
    if (hour > 23) return '';

    const final = `${String(hour).padStart(2, '0')}:${m.padStart(2, '0')}:${s.padStart(2, '0')}`;
    if (final === '00:00:00' && !cleaned.includes('00:00') && !cleaned.includes('12:00 AM')) {
      return '';
    }

    const upperCleaned = cleaned.toUpperCase();
    if (upperCleaned.includes('(I)')) return `${final}(I)`;
    if (upperCleaned.includes('(O)')) return `${final}(O)`;

    return final;
  }

  // Support standalone single/double digit hour in time columns (e.g. "7" -> "07:00:00", "18" -> "18:00:00", "7 PM" -> "19:00:00")
  if (allowHourOnly) {
    const hOnly = cleaned.match(/^(\d{1,2})(\s*[AP]M)?$/i);
    if (hOnly) {
      let [, h, ap] = hOnly;
      let hour = Number(h);
      if (ap?.toUpperCase().includes('PM') && hour < 12) hour += 12;
      if (ap?.toUpperCase().includes('AM') && hour === 12) hour = 0;
      if (hour >= 0 && hour <= 23) {
        return `${String(hour).padStart(2, '0')}:00:00`;
      }
    }
  }

  return '';
};

const extractAllTimesFromCell = (v: any, allowHourOnly = false): string[] => {
  const cleaned = String(v ?? '').trim();
  if (!cleaned) return [];
  const tokens = cleaned.split(/[\s,]+/);
  const times: string[] = [];
  for (const t of tokens) {
    const p = parseTimeFromCell(t, allowHourOnly);
    if (p) times.push(p);
  }
  return times;
};

const parseCsvRowsFromFile = async (file: File): Promise<{ parsed: CsvAttendanceRow[], meta: any }> => {
  const buffer = await file.arrayBuffer();
  // Disable cellDates to get the raw strings for better manual parsing of DD-MM vs MM-DD
  const workbook = XLSX.read(buffer, { type: 'array', raw: true, cellDates: false });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json<(string | number)[]>(sheet, { header: 1, defval: '' });

  const empTerms = ['paycode', 'pay', 'payid', 'payno', 'employeecode', 'employeeno', 'employeenumber', 'employeeid', 'empcode', 'employee', 'code', 'id', 'staffcode', 'staffid', 'no', 'user', 'card', 'empid', 'memberid'];
  const inTerms = ['intime', 'checkin', 'indatetime', 'punchin', 'in_time', 'in_punch', 'check_in', 'in', 'intimehhmmss', 'intimehhmm'];
  const outTerms = ['outtime', 'checkout', 'outdatetime', 'punchout', 'out_time', 'out_punch', 'check_out', 'out', 'outtimehhmmss', 'outtimehhmm'];
  const recordsTerms = ['punchrecords', 'records', 'punches', 'allpunches', 'punch', 'lastpunch', 'actual', 'actuals', 'timings', 'in/out', 'in-out', 'in out', 'attendance', 'rawpunches'];

  const isTotalOrDuration = (h: string) =>
    h.includes('total') || h.includes('duration') || h.includes('hrs') || h.includes('hours') ||
    h.includes('worktime') || h.includes('inside') || h.includes('outside') || h.includes('ot') ||
    h.includes('overtime') || h.includes('rate') || h.includes('count') || h.includes('status') ||
    h.includes('name') || h.includes('dept') || h.includes('department') || h.includes('designation') ||
    h.includes('shift') || h.includes('leave') || h.includes('remark') || h.includes('note');

  const isRecordHeader = (h: string) => recordsTerms.some(t => h === t || h.includes(t));
  let headerRowIdx = -1, empIdx = -1, nameIdx = -1, dateIdx = -1, inIdx = -1, outIdx = -1, recordsIdx = -1;
  let bestScore = -1;
  for (let i = 0; i < Math.min(rows.length, 20); i++) {
    const rawCells = rows[i] || [];
    const cells = rawCells.map(v => normalizeCsvHeader(String(v ?? '')));

    const e = cells.findIndex(h => !isTotalOrDuration(h) && empTerms.some(t => h === t || h.includes(t)));
    const n = cells.findIndex(h => h === 'employeename' || h === 'empname' || h === 'name' || h === 'staffname');
    const d = cells.findIndex(h => h.includes('date') || h === 'date' || h === 'attendance_date');
    const inn = cells.findIndex(h => !isTotalOrDuration(h) && !isRecordHeader(h) && (h === 'in' || inTerms.some(t => h === t || h.includes(t))));
    const out = cells.findIndex(h => !isTotalOrDuration(h) && !isRecordHeader(h) && (h === 'out' || outTerms.some(t => h === t || h.includes(t))));
    const rec = cells.findIndex(h => !isTotalOrDuration(h) && isRecordHeader(h));

    let score = (e !== -1 ? 2 : 0) + (d !== -1 ? 1 : 0) + (inn !== -1 ? 1 : 0) + (out !== -1 ? 1 : 0) + (rec !== -1 ? 1 : 0);
    if (score > bestScore) {
      bestScore = score;
      headerRowIdx = i;
      empIdx = e; nameIdx = n; dateIdx = d; inIdx = inn; outIdx = out; recordsIdx = rec;
      if (score >= 4) break; // Found perfect header
    }
  }
  console.log(`Best Header found at row ${headerRowIdx}: Score=${bestScore}, EmpIdx=${empIdx}, NameIdx=${nameIdx}, DateIdx=${dateIdx}, InIdx=${inIdx}, OutIdx=${outIdx}, RecordsIdx=${recordsIdx}`);

  let globalDate = '';
  let fallbackDate = '';
  // Pre-scan first 20 rows for ANY date, very useful when date is only in the file title/header
  for (let i = 0; i < Math.min(rows.length, 20); i++) {
    const rawCells = rows[i] || [];
    for (const cell of rawCells) {
      const cellStr = String(cell).toUpperCase();
      if (cellStr.includes('FOR DATE') || cellStr.includes('REPORT DATE')) {
        const lines = cellStr.split('\n');
        for (const line of lines) {
          if (line.includes('FOR DATE') || line.includes('REPORT DATE')) {
            const d = parseDateFromCell(line);
            if (d) {
              globalDate = d;
              break;
            }
          }
        }
      }

      if (globalDate) break;

      const d = parseDateFromCell(cell);
      if (d && !fallbackDate) {
        fallbackDate = d;
      }
    }
    if (globalDate) break;
  }
  globalDate = globalDate || fallbackDate;
  if (globalDate) console.log(`Detected Global Date from Header/Title: ${globalDate}`);
  const parsed: CsvAttendanceRow[] = [];
  let stickyId = '', stickyDate = globalDate;

  for (let i = (headerRowIdx === -1 ? 0 : headerRowIdx + 1); i < rows.length; i++) {
    const values = (rows[i] || []).map(v => String(v ?? '').trim());
    if (values.every(v => !v)) continue;

    let detectedId = (empIdx !== -1 ? values[empIdx] : '');
    let detectedName = (nameIdx !== -1 ? values[nameIdx] : '');
    let detectedDate = (dateIdx !== -1 ? parseDateFromCell(values[dateIdx]) : '');
    const punches: string[] = [];

    // Prioritize specific In/Out columns if found
    if (inIdx !== -1 && values[inIdx]) {
      const inTimes = extractAllTimesFromCell(values[inIdx], true);
      punches.push(...inTimes.map(t => t.includes('(I)') || t.includes('(O)') ? t : `${t}(I)`));
    }
    if (outIdx !== -1 && values[outIdx]) {
      const outTimes = extractAllTimesFromCell(values[outIdx], true);
      punches.push(...outTimes.map(t => t.includes('(I)') || t.includes('(O)') ? t : `${t}(O)`));
    }
    if (recordsIdx !== -1 && values[recordsIdx]) punches.push(...extractAllTimesFromCell(values[recordsIdx]));

    // Deduplicate punches extracted so far preserving cell text sequence
    let uniquePunches = Array.from(new Set(punches));

    // Fallback: If no punches found in designated columns, scan everything else
    // This handles files where some rows don't follow the header structure or have misaligned data
    if (uniquePunches.length === 0) {
      let bestPunchCellTimes: string[] = [];
      for (let j = 0; j < values.length; j++) {
        const colHeader = headerRowIdx !== -1 && rows[headerRowIdx] && rows[headerRowIdx][j] != null
          ? normalizeCsvHeader(String(rows[headerRowIdx][j]))
          : '';
        if (colHeader && isTotalOrDuration(colHeader)) continue;

        const v = values[j];
        const timesInCell = extractAllTimesFromCell(v);
        if (timesInCell.length > bestPunchCellTimes.length) {
          bestPunchCellTimes = timesInCell;
        }
      }

      if (bestPunchCellTimes.length >= 2) {
        // If a cell clearly has multiple punches (e.g. 09:03, 18:18), use only that cell to avoid mixing with 'Work Hours'
        uniquePunches.push(...bestPunchCellTimes);
      } else {
        // Scan everything, but try to avoid obvious non-punch cells if possible
        for (let j = 0; j < values.length; j++) {
          const colHeader = headerRowIdx !== -1 && rows[headerRowIdx] && rows[headerRowIdx][j] != null
            ? normalizeCsvHeader(String(rows[headerRowIdx][j]))
            : '';
          if (colHeader && isTotalOrDuration(colHeader)) continue;
          if (j === empIdx || j === dateIdx) continue;

          const v = values[j];
          uniquePunches.push(...extractAllTimesFromCell(v));
          const pTime = parseTimeFromCell(v);
          if (!detectedDate) detectedDate = parseDateFromCell(v);
          // Don't detect ID from columns we already identified as something else
          if (!detectedId && v && v.length > 0 && v.length < 15 && !pTime && !parseDateFromCell(v) && j !== dateIdx && j !== inIdx && j !== outIdx && j !== recordsIdx) {
            if (/^[A-Z0-9\-\/]+$/i.test(v)) detectedId = v;
          }
        }
      }
    } else {
      // Still need Date/Id detections if they were missing from designated columns
      if (!detectedDate) {
        for (let j = 0; j < values.length; j++) {
          const d = parseDateFromCell(values[j]);
          if (d) { detectedDate = d; break; }
        }
      }
      if (!detectedId) {
        for (let j = 0; j < values.length; j++) {
          if (j === inIdx || j === outIdx || j === dateIdx || j === recordsIdx) continue;
          const v = values[j];
          if (v && v.length > 0 && v.length < 15 && !parseTimeFromCell(v) && !parseDateFromCell(v)) {
            if (/^[A-Z0-9\-\/]+$/i.test(v)) { detectedId = v; break; }
          }
        }
      }
    }

    uniquePunches = Array.from(new Set(uniquePunches));

    console.log(`Row ${i}: ID="${detectedId}" Date="${detectedDate}" Punches=[${uniquePunches.join(', ')}] Values=[${values.join(' | ')}]`);

    const potentialIds: string[] = [];
    if (detectedId) potentialIds.push(detectedId);
    if (detectedName) potentialIds.push(detectedName);

    if (detectedId) stickyId = detectedId;
    if (detectedDate) stickyDate = detectedDate;

    if (stickyId && stickyDate && uniquePunches.length > 0) {
      parsed.push({
        pr_employee_id: stickyId,
        pr_potential_ids: potentialIds.length > 0 ? potentialIds : undefined,
        pr_attendance_date: stickyDate,
        pr_punches: uniquePunches
      });
    }
  }
  console.log(`Parsed ${parsed.length} raw punch rows from file.`);
  return { parsed, meta: { headerRowIdx, bestScore, empIdx, dateIdx, inIdx, outIdx } };
};

const isLikelyPdfEmployeeRow = (tokens: string[]): boolean => {
  const firstToken = tokens[0] || '';
  const secondToken = tokens[1] || '';
  // Case A: tokens[0] is SNo (1..9999) and tokens[1] is Employee Code
  if (/^\d+$/.test(firstToken)) {
    const sno = Number(firstToken);
    if (sno > 0 && sno <= 9999) {
      if (secondToken && secondToken.length > 0 && secondToken.length <= 25) {
        if (/^[A-Z0-9\-_]+$/i.test(secondToken) && !parseTimeFromCell(secondToken) && !parseDateFromCell(secondToken)) {
          return true;
        }
      }
    }
  }
  // Case B: tokens[0] is directly Employee Code (e.g. EMP001, 101, etc.)
  if (firstToken && firstToken.length > 0 && firstToken.length <= 25) {
    if (/^[A-Z0-9\-_]+$/i.test(firstToken) && !parseTimeFromCell(firstToken) && !parseDateFromCell(firstToken)) {
      const hasTime = tokens.slice(1).some(t => parseTimeFromCell(t));
      if (hasTime) return true;
    }
  }
  return false;
};

const parsePdfRowsFromFile = async (file: File): Promise<{ parsed: CsvAttendanceRow[], meta: any }> => {
  const buffer = await file.arrayBuffer();
  const pdfParser = new PDFParse({ data: new Uint8Array(buffer) });
  const textResult = await pdfParser.getText();
  const text = textResult.text;

  const lines = text.split('\n').map((l: string) => l.trim()).filter((l: string) => l.length > 0);

  let globalDate = '';
  // Pre-scan 1: Look for explicit 'Date DD-MMM-YYYY' or 'Date: YYYY-MM-DD'
  for (const line of lines) {
    if (line.toLowerCase().includes('date')) {
      const tokens = line.split(/[\s,]+/);
      const dateIdx = tokens.findIndex(t => t.toLowerCase() === 'date' || t.toLowerCase() === 'date:');
      if (dateIdx !== -1 && dateIdx + 1 < tokens.length) {
        const pDate = parseDateFromCell(tokens[dateIdx + 1]);
        if (pDate) {
          globalDate = pDate;
          break;
        }
      }
    }
  }

  // Pre-scan 2: Fallback to the first date found that isn't 'Printed On'
  if (!globalDate) {
    for (const line of lines) {
      if (line.toLowerCase().includes('printed on') || line.toLowerCase().includes('run date')) continue;
      const tokens = line.split(/[\s,]+/).filter((t: string) => t.length > 0);
      if (!isLikelyPdfEmployeeRow(tokens)) {
        for (const token of tokens) {
          const pDate = parseDateFromCell(token);
          if (pDate) { globalDate = pDate; break; }
        }
      }
      if (globalDate) break;
    }
  }

  const parsed: CsvAttendanceRow[] = [];
  let stickyDate = globalDate;
  let rowCount = 0;
  let activeEmpId = '';

  for (const line of lines) {
    const tokens = line.split(/[\s,]+/).filter((t: string) => t.length > 0);
    if (tokens.length === 0) continue;

    // If NOT an employee row, check for a date and move on
    if (!isLikelyPdfEmployeeRow(tokens)) {
      let foundDate = false;
      for (const token of tokens) {
        const pDate = parseDateFromCell(token);
        if (pDate) { stickyDate = pDate; foundDate = true; break; }
      }

      // If no date found, and we have an active employee, extract punches from this wrapped line
      if (!foundDate && activeEmpId && parsed.length > 0) {
        const lastRow = parsed[parsed.length - 1];
        if (lastRow.pr_employee_id === activeEmpId) {
          for (const token of tokens) {
            const pTime = parseTimeFromCell(token);
            if (pTime) lastRow.pr_punches.push(pTime);
          }
          lastRow.pr_punches = Array.from(new Set(lastRow.pr_punches)).sort();
        }
      }
      continue;
    }

    // Determine whether empId is tokens[1] (with SNo) or tokens[0] (without SNo)
    let empId = tokens[1];
    let timeStartIndex = 2;
    if (!/^\d+$/.test(tokens[0]) || parseTimeFromCell(tokens[1]) || parseDateFromCell(tokens[1])) {
      empId = tokens[0];
      timeStartIndex = 1;
    }

    activeEmpId = empId;
    const punches: string[] = [];
    let rowDate = stickyDate;

    // Scan from timeStartIndex onward for punch times and date
    for (let i = timeStartIndex; i < tokens.length; i++) {
      const pDate = parseDateFromCell(tokens[i]);
      if (pDate) rowDate = pDate;
      const pTime = parseTimeFromCell(tokens[i]);
      if (pTime) punches.push(pTime);
    }

    if (rowDate && empId) {
      const uniquePunches = Array.from(new Set(punches)).sort();
      parsed.push({
        pr_employee_id: empId,
        pr_potential_ids: [empId],
        pr_attendance_date: rowDate,
        pr_punches: uniquePunches
      });
      rowCount++;
    }
  }

  console.log(`Parsed ${parsed.length} raw punch rows from PDF (${parsed.filter(r => r.pr_punches.length > 0).length} with punches, ${parsed.filter(r => r.pr_punches.length === 0).length} absent).`);
  return { parsed, meta: { rowCount, type: 'pdf' } };
};



export async function POST(req: Request) {
  const { authenticated, user } = verifyAuth(req);
  if (!authenticated) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });

  let conn: DBConnection | null = null;
  try {
    const formData = await req.formData();
    const file = formData.get('file') as File | null;
    const pr_company_id = Number(formData.get('pr_company_id'));
    let fullDayHours = Number(formData.get('fullDayHours')) || 0;
    if (!file || !pr_company_id) return NextResponse.json({ message: 'Missing parameters' }, { status: 400 });

    const isPdf = file.name.toLowerCase().endsWith('.pdf');
    const { parsed: rawData, meta } = isPdf ? await parsePdfRowsFromFile(file) : await parseCsvRowsFromFile(file);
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

    const [employees] = await conn.query<EmployeeMapRow[]>(
      `SELECT e.id, e.pr_employee_id, e.pr_employee_code, e.pr_first_name, e.pr_middle_name, e.pr_last_name, d.pr_department_name,
              e.pr_enable_custom_hours_salary, e.pr_more_than_half_day_hours, e.pr_custom_min_work_hours,
              e.pr_custom_work_interval_minutes, e.pr_auto_half_day_enabled
       FROM pr_employee_master e
       LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
       WHERE e.pr_company_id = ?`,
      [pr_company_id]
    );
    const lookupMap = new Map();
    employees.forEach(row => {
      // 1. Database primary key id
      lookupMap.set(String(row.id), row);

      // 2. Business employee ID (e.g. "1", "26", "EMP001")
      const l1 = normalizeEmployeeLookupValue(row.pr_employee_id);
      if (l1) {
        lookupMap.set(l1.raw, row);
        lookupMap.set(l1.upper, row);
        if (l1.numeric) lookupMap.set(l1.numeric, row);
      }

      // 3. Alternative employee code (e.g. "EMP360001", "26")
      if (row.pr_employee_code) {
        const l2 = normalizeEmployeeLookupValue(row.pr_employee_code);
        if (l2) {
          lookupMap.set(l2.raw, row);
          lookupMap.set(l2.upper, row);
          if (l2.numeric) lookupMap.set(l2.numeric, row);
        }
      }

      // 4. Employee first name & full name (e.g. "Iniya", "Kavi")
      if (row.pr_first_name) {
        const fn = String(row.pr_first_name).trim().toUpperCase();
        if (fn && !lookupMap.has(fn)) lookupMap.set(fn, row);
        const fullName = formatEmployeeName(row.pr_first_name, row.pr_middle_name, row.pr_last_name).toUpperCase();
        if (fullName && !lookupMap.has(fullName)) lookupMap.set(fullName, row);
        const firstLast = formatEmployeeName(row.pr_first_name, null, row.pr_last_name).toUpperCase();
        if (firstLast && !lookupMap.has(firstLast)) lookupMap.set(firstLast, row);
      }
    });

    const aggregated = new Map<string, string[]>();
    const unmatchedCodes = new Set<string>();
    for (const row of rawData) {
      let emp = null;
      if (row.pr_potential_ids && row.pr_potential_ids.length > 0) {
        for (const pid of row.pr_potential_ids) {
          const l = normalizeEmployeeLookupValue(pid);
          if (l) {
            emp = lookupMap.get(l.raw) ?? lookupMap.get(l.upper) ?? lookupMap.get(l.numeric);
            if (emp) break;
          }
        }
      } else {
        const l = normalizeEmployeeLookupValue(row.pr_employee_id);
        emp = l ? (lookupMap.get(l.raw) ?? lookupMap.get(l.upper) ?? lookupMap.get(l.numeric)) : null;
      }

      if (emp) {
        const key = `${emp.id}_${row.pr_attendance_date}`;
        if (!aggregated.has(key)) aggregated.set(key, []);
        row.pr_punches.forEach(p => aggregated.get(key)!.push(p));
      } else {
        // Employee parsed from file but not found in database
        const label = row.pr_potential_ids ? row.pr_potential_ids.join(' - ') : String(row.pr_employee_id);
        unmatchedCodes.add(label);
      }
    }
    if (unmatchedCodes.size > 0) {
      console.warn(`[CSV/PDF Import] ${unmatchedCodes.size} employee code(s) from file not found in DB:`, [...unmatchedCodes].join(', '));
    }

    // --- NEW LOGIC: Ensure all active employees have a record for the imported dates ---
    const importedDates = new Set<string>();
    for (const key of aggregated.keys()) {
      importedDates.add(key.split('_')[1]);
    }
    for (const dateStr of importedDates) {
      for (const emp of employees) {
        const key = `${emp.id}_${dateStr}`;
        if (!aggregated.has(key)) {
          aggregated.set(key, []); // Empty array triggers ABSENT (or LEAVE) logic
        }
      }
    }
    // ----------------------------------------------------------------------------------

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
    const [compSettingRows] = await conn.query<RowDataPacket[]>(
      `SELECT pr_auto_sunday_week_off,
              DATE_FORMAT(pr_auto_sunday_week_off_until, '%Y-%m-%d') AS pr_auto_sunday_week_off_until,
              pr_auto_sunday_week_off_history,
              pr_protect_manual_attendance_sync
       FROM pr_company_master WHERE pr_company_id = ? LIMIT 1`,
      [pr_company_id]
    );
    const autoSundayConfig = (compSettingRows[0] || null) as AutoSundayCompanyLike | null;
    const protectManualAttendance = Number(compSettingRows[0]?.pr_protect_manual_attendance_sync || 0) === 1;

    const protectedCsvEmpDates = new Set<string>();
    const faceCsvEmpDates = new Set<string>();
    if (importedDates.size > 0) {
      const [existingAttRows] = await conn.query<RowDataPacket[]>(
        `SELECT pr_employee_id, DATE_FORMAT(pr_attendance_date, '%Y-%m-%d') AS d,
                pr_created_by, pr_updated_by, pr_attendance_detail
         FROM pr_attendance
         WHERE pr_company_id = ? AND DATE(pr_attendance_date) IN (?)`,
        [pr_company_id, Array.from(importedDates)]
      );
      for (const r of existingAttRows || []) {
        if (protectManualAttendance && isManualAttendanceRow(r)) {
          protectedCsvEmpDates.add(`${r.pr_employee_id}|${r.d}`);
        }
        const createdBy = String(r.pr_created_by || '').toUpperCase().trim();
        const updatedBy = String(r.pr_updated_by || '').toUpperCase().trim();
        if (createdBy === 'MOBILE_FACE' || updatedBy === 'MOBILE_FACE') {
          faceCsvEmpDates.add(`${r.pr_employee_id}|${r.d}`);
        }
      }
    }

    // Pre-fetch Penalty Rules once for the company (Shift Master Grace only; no rule grace)
    const [penaltyRules] = await conn.query<RowDataPacket[]>(
      `SELECT pr_late_occurrence_threshold, pr_early_exit_occurrence_threshold, 
              pr_permission_exceeded_action, pr_max_permissions_count, 
              pr_permission_penalty_days 
       FROM pr_late_penalty_rules 
       WHERE pr_company_id = ? AND pr_is_active = 1 
       LIMIT 1`,
      [pr_company_id]
    );
    const hasPenaltyRules = penaltyRules.length > 0;
    const permissionAction = penaltyRules[0]?.pr_permission_exceeded_action ?? 'LATE_ONLY';
    const penaltyDays = Number(penaltyRules[0]?.pr_permission_penalty_days ?? 0);

    // Sort entries chronologically by date per employee
    const sortedEntries = Array.from(aggregated.entries()).sort((a, b) => {
      const [empA, dateA] = a[0].split('_');
      const [empB, dateB] = b[0].split('_');
      if (empA !== empB) return Number(empA) - Number(empB);
      return dateA.localeCompare(dateB);
    });

    await conn.beginTransaction();
    await ensurePenaltySchema(conn);
    const csvRecalcEntries: Array<{ employeeId: number | string; date: string }> = [];
    let count = 0;
    const pendingCsvInsertLogs: ActivityLogBatchItem[] = [];
    for (const [key, punchList] of sortedEntries) {
      const [mid, dateStr] = key.split('_');

      const emp = employees.find(e => e.id === Number(mid));
      if (!emp) continue;

      const attEmpId = emp.pr_employee_id ?? emp.id;
      if (
        protectManualAttendance &&
        (protectedCsvEmpDates.has(`${attEmpId}|${dateStr}`) || protectedCsvEmpDates.has(`${emp.id}|${dateStr}`))
      ) {
        continue;
      }
      if (
        punchList.length === 0 &&
        (faceCsvEmpDates.has(`${attEmpId}|${dateStr}`) || faceCsvEmpDates.has(`${emp.id}|${dateStr}`))
      ) {
        continue;
      }

      // 1. Fetch Shift Assignment for this date
      const shift = await getEmployeeShiftForDate(emp.id, dateStr);

      const isNightShift = shift
        ? (shift.pr_is_night_shift || timeToMinutes(shift.pr_end_time) < timeToMinutes(shift.pr_start_time))
        : false;

      // Parse punches into structured objects preserving original sequence
      const parsedPunches = punchList.map((p, origIdx) => {
        let clean = p.replace(/\([IiOo]\)/g, '').trim();
        if (clean.length === 5) clean = `${clean}:00`;
        const tag = p.toUpperCase().includes('(I)') ? 'I' : p.toUpperCase().includes('(O)') ? 'O' : null;
        const mins = timeToMinutes(clean);
        return { raw: p, clean, mins, tag, origIdx };
      });

      const nightCutoffMins = isNightShift ? (getShiftNightCutoffMinutes(shift) ?? 720) : 720;

      // Sort punches chronologically for Day Shift; Night Shift uses cutoff + original order
      parsedPunches.sort((a, b) => a.mins - b.mins);

      let checkIn: string | null = null;
      let checkOut: string | null = null;
      let dayNormInsideHours: number | null = null;

      if (parsedPunches.length > 0) {
        if (isNightShift) {
          const nightCutoff = getShiftNightCutoffMinutes(shift) ?? 720;
          // Find index of Check-In (first (I) punch or punch >= nightCutoff)
          let inIndex = parsedPunches.findIndex(p => p.tag === 'I' && p.mins >= nightCutoff);
          if (inIndex === -1) {
            inIndex = parsedPunches.findIndex(p => p.tag !== 'O' && p.mins >= nightCutoff);
          }

          const nightCheckIn = inIndex !== -1 ? parsedPunches[inIndex] : null;
          checkIn = nightCheckIn ? nightCheckIn.clean : null;

          // Morning punches (< nightCutoff):
          // - If it came AFTER check-in in the original cell text (e.g. "21:00(I),06:00(O)"), it is TODAY's night checkout.
          // - Otherwise (e.g. "04:02(O)" alone, or "06:00(O),21:00(I)"), it is YESTERDAY's morning checkout.
          const morningPunches = parsedPunches.filter(p => p.mins < nightCutoff);
          let earlyMorningOut: typeof parsedPunches[0] | undefined;
          let sameCellNightOut: typeof parsedPunches[0] | undefined;

          if (nightCheckIn) {
            const afterInOrig = morningPunches.filter(p => p.origIdx > nightCheckIn.origIdx);
            const beforeInOrig = morningPunches.filter(p => p.origIdx < nightCheckIn.origIdx);
            sameCellNightOut = afterInOrig.slice().reverse().find(p => p.tag === 'O') || afterInOrig[afterInOrig.length - 1];
            earlyMorningOut = beforeInOrig.find(p => p.tag === 'O') || beforeInOrig[0];

            if (!sameCellNightOut) {
              const afterInSameNight = parsedPunches
                .slice(inIndex + 1)
                .filter(p => p.mins >= nightCutoff && p.clean !== nightCheckIn.clean);
              sameCellNightOut = afterInSameNight.slice().reverse().find(p => p.tag === 'O') || afterInSameNight[afterInSameNight.length - 1];
            }
          } else {
            earlyMorningOut = morningPunches.find(p => p.tag === 'O') || morningPunches[0];
          }

          if (earlyMorningOut) {
            const prevDateStr = shiftYMD(dateStr, -1);

            const prevDateManualGuard = protectManualAttendance
              ? `AND COALESCE(UPPER(pr_created_by), '') NOT IN ${MANUAL_ATTENDANCE_ACTOR_SQL_LIST}
                 AND COALESCE(UPPER(pr_updated_by), '') NOT IN ${MANUAL_ATTENDANCE_ACTOR_SQL_LIST}
                 AND COALESCE(pr_attendance_detail, '') NOT LIKE '%Manual Entry%'
                 AND COALESCE(pr_attendance_detail, '') NOT LIKE '%Group Entry%'
                 AND COALESCE(pr_attendance_detail, '') NOT LIKE '%Manual Punch Edit%'
                 AND COALESCE(pr_attendance_detail, '') NOT LIKE '%Manual OT Override%'`
              : '';

            const [prevRows]: any = await conn.query(
              `SELECT pr_attendance_id, pr_check_in
               FROM pr_attendance
               WHERE (pr_employee_id = ? OR pr_employee_id = ?) AND pr_attendance_date = ? AND pr_company_id = ?
                 AND (pr_check_out IS NULL OR pr_check_out = '') AND pr_check_in IS NOT NULL ${prevDateManualGuard}
               LIMIT 1`,
              [emp.pr_employee_id, emp.id, prevDateStr, pr_company_id]
            );

            if (prevRows && prevRows.length > 0) {
              const prevCheckIn = String(prevRows[0].pr_check_in);
              let prevWorkH = calculateCsvWorkHours(prevCheckIn, earlyMorningOut.clean);
              const prevShift = await getEmployeeShiftForDate(emp.id, prevDateStr);
              const prevShiftDur = prevShift ? getShiftDurationHours(prevShift, { useRegularEnd: true, subtractBreak: true }) : 0;
              const prevTarget = (prevShift?.pr_is_saturday_short_day && prevShift?.pr_saturday_full_day_hours)
                ? prevShift.pr_saturday_full_day_hours
                : (prevShiftDur > 0 ? prevShiftDur : fullDayHours);
              if (prevShift && (prevShift.pr_break_minutes || 0) > 0 && prevWorkH > (prevTarget / 2)) {
                prevWorkH = Math.max(0, Number((prevWorkH - (prevShift.pr_break_minutes || 0) / 60).toFixed(2)));
              }
              let prevStatus: 'PRESENT' | 'HALF_DAY' | 'ABSENT' = prevWorkH >= prevTarget ? 'PRESENT' : (prevWorkH >= prevTarget / 2 ? 'HALF_DAY' : 'ABSENT');
              if (prevShift) {
                const prevRes = determineAttendanceStatus(prevCheckIn, earlyMorningOut.clean, prevShift, prevTarget, prevWorkH, penaltyDays, prevDateStr);
                prevStatus = prevRes.status;
              }
              await conn.query(
                `UPDATE pr_attendance
                 SET pr_check_out = ?,
                     pr_work_hours = ?,
                     pr_status = ?,
                     pr_attendance_detail = CONCAT('Completed Night Shift: Check-In ', pr_check_in, ' Check-Out ', ?)
                 WHERE pr_attendance_id = ?`,
                [earlyMorningOut.clean, prevWorkH, prevStatus, earlyMorningOut.clean, prevRows[0].pr_attendance_id]
              );
            }
          }

          checkOut = sameCellNightOut ? sameCellNightOut.clean : null;
        } else if (parsedPunches.every(p => p.tag === 'I' || p.tag === 'O')) {
          const norm = normalizeDirectionalPunches(
            parsedPunches.map(p => ({
              time: p.clean,
              tag: p.tag === 'O' ? 'OUT' : 'IN'
            }))
          );
          checkIn = norm.firstIn;
          checkOut = norm.lastOut;
          if (norm.sessions.length > 1 && norm.insideSeconds > 0) {
            dayNormInsideHours = Number((norm.insideSeconds / 3600).toFixed(2));
          }
        } else {
          // Standard Day Shift (mixed/untagged): First (I) or first punch (if not tagged O) = Check-In, Last (O) or last punch = Check-Out
          const dayCheckIn = parsedPunches.find(p => p.tag === 'I') || parsedPunches.find(p => p.tag !== 'O');
          const dayCheckOut = parsedPunches.slice().reverse().find(p => p.tag === 'O' && p.clean !== dayCheckIn?.clean) ||
            (parsedPunches.length > 1 ? parsedPunches[parsedPunches.length - 1] : null) ||
            (parsedPunches.length === 1 && parsedPunches[0].tag === 'O' ? parsedPunches[0] : null);

          checkIn = dayCheckIn ? dayCheckIn.clean : null;
          checkOut = (dayCheckOut && dayCheckOut !== dayCheckIn) ? dayCheckOut.clean : null;

          if (!isNightShift && checkIn && checkOut) {
            const inM = timeToMinutes(checkIn);
            const outM = timeToMinutes(checkOut);
            if (outM < inM && (outM + 720) > inM && (outM + 720) <= 1439) {
              // User entered 12-hr format without PM (e.g. In: 09:05, Out: 06:45 -> Out is 18:45)
              const [h, m, s = '00'] = checkOut.split(':');
              const newH = String(Number(h) + 12).padStart(2, '0');
              checkOut = `${newH}:${m}:${s}`;
            }
          }
        }

        // Debounce: If checkOut occurs within 5 minutes of checkIn, treat as duplicate retry punch
        if (checkIn && checkOut) {
          const inM = timeToMinutes(checkIn);
          let outM = timeToMinutes(checkOut);
          if (outM < inM) outM += 1440;
          if ((outM - inM) < 5) {
            checkOut = null;
          }
        }
      }

      // 2. Fetch Approved Permission
      const permission = await getApprovedPermission(Number(emp.pr_employee_id || emp.id), dateStr);

      // 3. Check for Approved Leave
      const [leaveRows] = await conn.query<RowDataPacket[]>(
        `SELECT LTM.pr_leave_name as pr_leave_category, LTM.pr_leave_name, LTM.pr_is_paid, LR.pr_leave_duration
         FROM pr_leave_request LR
         JOIN pr_leave_type_master LTM ON LR.pr_leave_type_id = LTM.pr_leave_type_id
         WHERE (LR.pr_employee_id = ? OR LR.pr_employee_id = ?) AND ? BETWEEN LR.pr_from_date AND LR.pr_to_date AND LR.pr_status = 'APPROVED'
         UNION
         SELECT LA.pr_leave_category, LA.pr_leave_category as pr_leave_name, LA.pr_is_paid, NULL as pr_leave_duration
         FROM pr_leave_allocation LA
         WHERE (LA.pr_employee_id = ? OR LA.pr_employee_id = ?) AND ? BETWEEN LA.pr_from_date AND LA.pr_to_date AND LA.pr_is_active = 1
         LIMIT 1`,
        [emp.pr_employee_id, emp.id, dateStr, emp.pr_employee_id, emp.id, dateStr]
      );
      const leaveType = leaveRows.length > 0 ? (leaveRows[0].pr_leave_name || leaveRows[0].pr_leave_category) : null;
      const leaveDuration = leaveRows.length > 0 ? leaveRows[0].pr_leave_duration : null;
      const isPaidLeave = leaveRows.length > 0 ? (leaveRows[0].pr_is_paid === 1) : false;

      // 4. Calculate Work Hours (deducting shift break when applicable)
      let workH = (checkIn && checkOut)
        ? (dayNormInsideHours !== null ? dayNormInsideHours : calculateCsvWorkHours(checkIn, checkOut))
        : 0;
      const shiftDurationHours = shift ? getShiftDurationHours(shift, { useRegularEnd: true, subtractBreak: true }) : 0;
      const shiftTargetHours = shift
        ? ((shift.pr_is_saturday_short_day && shift.pr_saturday_full_day_hours)
          ? shift.pr_saturday_full_day_hours
          : (shiftDurationHours > 0 ? shiftDurationHours : fullDayHours))
        : fullDayHours;
      if (shift && dayNormInsideHours === null && (shift.pr_break_minutes || 0) > 0 && workH > (shiftTargetHours / 2)) {
        workH = Math.max(0, Number((workH - (shift.pr_break_minutes || 0) / 60).toFixed(2)));
      }

      // 5. Determine Status and Penalty Rules
      let status: any;
      let isLate = false;
      let isEarlyExit = false;
      let isPenaltyLate = false;
      let isPenaltyEarly = false;
      let lateOccurrenceCount: string | null = null;
      let earlyExitOccurrenceCount: string | null = null;
      let ot = 0;
      let notes = '';

      const hasAnyPunch = Boolean(checkIn || checkOut);
      const matchedHoliday = findApplicableHolidayForEmployee(
        companyHolidays as HolidayMasterLike[],
        dateStr,
        emp.pr_department_name
      );
      const isSunday = new Date(`${dateStr}T00:00:00`).getDay() === 0;
      let holidayDetailOverride: string | null = null;

      if (leaveType && leaveDuration !== 'Morning Half' && leaveDuration !== 'Evening Half') {
        status = 'LEAVE';
      } else if (!hasAnyPunch && matchedHoliday) {
        const holInfo = holidayStatusAndDetail(matchedHoliday.pr_holiday_name);
        status = holInfo.status;
        holidayDetailOverride = holInfo.detail;
      } else if (!hasAnyPunch && isSunday && isAutoSundayWeekOffForDate(autoSundayConfig, dateStr)) {
        status = 'WEEK_OFF';
        holidayDetailOverride = 'Weekly Off (Sunday)';
      } else if (shift) {
        // Calculate shift duration and target hours (incorporating short day schedule, night shift wrap, and breaks)
        const shiftDuration = getShiftDurationHours(shift, { useRegularEnd: true, subtractBreak: true });
        const effectiveTarget = (shift.pr_is_saturday_short_day && shift.pr_saturday_full_day_hours)
          ? shift.pr_saturday_full_day_hours
          : (shiftDuration > 0 ? shiftDuration : fullDayHours);

        const permissionHours = permission
          ? getPermissionDurationHours(permission.pr_from_time, permission.pr_to_time)
          : 0;

        let effectiveWorkH = workH + permissionHours;
        if (leaveDuration === 'Morning Half' || leaveDuration === 'Evening Half') {
          effectiveWorkH += effectiveTarget / 2;
        }

        const result = determineAttendanceStatus(
          checkIn,
          checkOut,
          shift,
          effectiveTarget,
          effectiveWorkH,
          penaltyDays,
          dateStr,
          leaveDuration,
          isPaidLeave,
          {
            enableCustomHours: emp.pr_enable_custom_hours_salary === 1,
            moreThanHalfDayHours: parseFloat(String(emp.pr_more_than_half_day_hours || 0)) || 0,
            minWorkHours: parseFloat(String(emp.pr_custom_min_work_hours || 0)) || 0,
            intervalMinutes: parseInt(String(emp.pr_custom_work_interval_minutes || 0)) || 0,
            autoHalfDay: emp.pr_auto_half_day_enabled !== 0
          }
        );

        status = result.status;
        isLate = result.isLate;
        isEarlyExit = result.isEarlyExit;
        isPenaltyLate = result.isPenaltyLate;
        isPenaltyEarly = result.isPenaltyEarly;

        notes = '';

        // Monthly Permission Usage Limit Check
        if (permission) {
          const [permMaster] = await conn.query<RowDataPacket[]>(
            'SELECT pr_max_count_per_month FROM pr_permission_master WHERE pr_permission_id = ? AND pr_is_active = 1',
            [permission.pr_permission_category_id]
          );

          if (permMaster.length > 0 && permMaster[0].pr_max_count_per_month) {
            const currentUsageCount = await countMonthlyPermissionUsage(
              emp.pr_employee_id ?? emp.id,
              permission.pr_permission_category_id,
              dateStr,
              conn
            );
            const totalInMonth = currentUsageCount + 1;
            const permissionUsageCount = `${totalInMonth}/${permMaster[0].pr_max_count_per_month}`;

            if (totalInMonth > permMaster[0].pr_max_count_per_month) {
              if (penaltyDays > 0) {
                if (status === 'PRESENT') {
                  status = penaltyDays >= 1.0 ? 'ABSENT' : 'HALF_DAY';
                } else if (status === 'HALF_DAY') {
                  status = 'ABSENT';
                }
                notes += ` [${status} - Permission Limit Exceeded ${permissionUsageCount}]`;
              } else {
                notes += ` [Permission Limit Exceeded ${permissionUsageCount} - No Penalty Configured]`;
              }
            }
          }
        }

        // Permission Waived Check
        if ((isLate || isEarlyExit || result.isPenaltyLate || result.isPenaltyEarly) && permission) {
          const waiver = evaluatePermissionWaiver({
            checkInTime: checkIn,
            checkOutTime: checkOut,
            permFromTime: permission.pr_from_time,
            permToTime: permission.pr_to_time,
            shift,
            isLateOrPenalty: isLate || result.isPenaltyLate,
            isEarlyOrPenalty: isEarlyExit || result.isPenaltyEarly,
            strictBoundary: true,
          });

          let waived = false;
          if ((isLate || result.isPenaltyLate) && checkIn) {
            if (waiver.lateWaived) {
              isLate = false;
              waived = true;
              notes += ' [Late Waived]';
            } else {
              notes += ' [LATE (Exceeded Permission)]';
            }
          }

          if ((isEarlyExit || result.isPenaltyEarly) && checkOut) {
            if (waiver.earlyWaived) {
              isEarlyExit = false;
              waived = true;
              notes += ' [Early Exit Waived]';
            } else {
              notes += ' [EARLY EXIT]';
            }
          }

          if (waived) {
            if (effectiveWorkH >= effectiveTarget) status = 'PRESENT';
            else if (effectiveWorkH >= effectiveTarget * 0.5) status = 'HALF_DAY';
            else status = 'ABSENT';

            notes = notes.replace(/ \[HALF_DAY - Exceeded Late Limit\]/g, '');
            notes = notes.replace(/ \[ABSENT - Exceeded Late Limit\]/g, '');
            notes = notes.replace(/ \[HALF_DAY - Exceeded Early Exit Limit\]/g, '');
            notes = notes.replace(/ \[ABSENT - Exceeded Early Exit Limit\]/g, '');
          }
        } else {
          if (isLate || result.isPenaltyLate) notes += ' [LATE]';
          if (isEarlyExit || result.isPenaltyEarly) notes += ' [EARLY EXIT]';
        }

        if (!notes.includes('Waived') && !notes.includes('LATE') && !notes.includes('EARLY') && permission && !notes.includes('Exceeded')) {
          notes += ' [Permission Approved]';
        }

        // Occurrence-Based Penalty Logic is applied continuously across months via recalculateEmployeesFromEarliestDates

        // Handle permission exceeded action
        if (notes.includes('LATE (Exceeded Permission)')) {
          if (permissionAction === 'HALF_DAY_PENALTY') {
            if (status === 'PRESENT') {
              if (penaltyDays >= 1.0) status = 'ABSENT';
              else if (penaltyDays > 0) status = 'HALF_DAY';
            } else if (status === 'HALF_DAY') {
              status = 'ABSENT';
            }
            isLate = false;
            notes += ` [${status} - Count Skipped]`;
          } else if (permissionAction === 'NO_ACTION') {
            isLate = false;
            notes = notes.replace('[LATE (Exceeded Permission)]', '[Late Ignored by Rule]');
          }
        }

        // Safety check for ABSENT records with no check-in
        if (status === 'ABSENT' && !checkIn) {
          isLate = false;
          isEarlyExit = false;
          lateOccurrenceCount = null;
          earlyExitOccurrenceCount = null;
          notes = notes.replace(/ \[LATE(.*?)]/g, '').replace(/ \[EARLY EXIT(.*?)]/g, '').replace(/ \[Late Ignored by Rule]/g, '');
        }

        // Overtime Calculation (Respecting Date-Aware Overtime Rules)
        if (status === 'PRESENT' && checkIn && checkOut) {
          const otRules = await getOvertimeRules(pr_company_id, Number(emp.pr_employee_id ?? emp.id), dateStr);
          if (otRules && String(otRules.pr_ot_applicable || 'YES').toUpperCase() !== 'NO') {
            const includePreShiftOt = otRules.pr_include_pre_shift_ot === 1;
            const actualIn = timeToMinutes(checkIn);
            const actualOut = timeToMinutes(checkOut);
            const totalWorkMins = (actualOut < actualIn ? 1440 + actualOut : actualOut) - actualIn - (shift.pr_break_minutes || 0);
            const otRes = calculateCentralizedOvertime({
              checkIn,
              checkOut,
              workHours: Math.max(0, totalWorkMins / 60),
              otEligible: true,
              attendanceDate: dateStr,
              preShiftOtAllowed: includePreShiftOt,
              fullDayHours: effectiveTarget,
              shift,
              rules: otRules,
            });
            ot = otRes.roundedOtHours || 0;
          } else {
            ot = 0;
          }
        } else {
          ot = 0;
        }
      } else {
        // Fallback to simple duration logic if no shift assigned
        const hasOnlyIn = Boolean(checkIn && !checkOut);
        const hasOnlyOut = Boolean(!checkIn && checkOut);
        if (hasOnlyIn || hasOnlyOut) {
          const now = new Date();
          const pStr = (checkIn || checkOut)!;
          let rawP = pStr.includes(' ') ? pStr.split(' ')[1] : pStr;
          const parts = rawP.split(':');
          if (parts.length === 2) rawP = `${rawP}:00`;
          const checkDateTime = new Date(`${dateStr}T${rawP || '00:00:00'}`);
          const diffHours = (now.getTime() - checkDateTime.getTime()) / (1000 * 60 * 60);
          status = diffHours >= 24 ? 'ABSENT' : 'PRESENT';
          if (hasOnlyIn) notes += ' [Missing Check-out]';
          if (hasOnlyOut) notes += ' [Missing Check-in]';
        } else {
          status = workH >= (fullDayHours - 0.25) ? 'PRESENT' : (workH >= fullDayHours / 2 ? 'HALF_DAY' : (checkIn ? 'ABSENT' : 'ABSENT'));
        }
        if (hasPenaltyRules && (status === 'PRESENT' || status === 'HALF_DAY') && checkIn && checkOut) {
          let permissionHours = 0;
          if (permission) {
            const t1 = timeToMinutes(permission.pr_from_time);
            const t2 = timeToMinutes(permission.pr_to_time);
            permissionHours = Math.max(0, (t2 - t1) / 60);
          }
          const targetHours = fullDayHours - permissionHours;
          if (permissionHours > 0) {
            notes += ` [Permission: -${formatHoursToHM(permissionHours)}]`;
          }
          if (workH < targetHours) {
            isLate = true;
            notes += ' [LATE (Duration)]';
          }
        }
        if (status === 'PRESENT' && workH > fullDayHours) {
          const otRules = await getOvertimeRules(pr_company_id, Number(emp.pr_employee_id ?? emp.id), dateStr);
          if (otRules && String(otRules.pr_ot_applicable || 'YES').toUpperCase() !== 'NO') {
            const rawOtMins = Math.max(0, Math.round((workH - fullDayHours) * 60));
            ot = applyOtRuleLimits(rawOtMins, otRules).eligibleHours;
          } else {
            ot = 0;
          }
        } else {
          ot = 0;
        }
      }

      // 6. Generate Detail Message
      const shiftDurDetail = shift
        ? getShiftDurationHours(shift, { useRegularEnd: true, subtractBreak: true })
        : 0;
      const targetHoursForDetail = shift
        ? ((shift.pr_is_saturday_short_day && shift.pr_saturday_full_day_hours)
          ? shift.pr_saturday_full_day_hours
          : (shiftDurDetail || fullDayHours))
        : fullDayHours;

      let detail = leaveType
        ? `On Leave: ${leaveType}`
        : holidayDetailOverride
          ? holidayDetailOverride
          : generateAttendanceDetail(
            checkIn,
            checkOut,
            shift,
            workH,
            targetHoursForDetail,
            status,
            isLate,
            isEarlyExit,
            leaveDuration,
            leaveType || undefined
          );

      if (!leaveType && !holidayDetailOverride && notes) {
        detail += notes;
      }

      // 7. Insert Biometric Logs (for reference)
      for (let i = 0; i < punchList.length; i++) {
        const t = punchList[i];
        let col1Value: string | null = null;
        let cleanTime = t.replace(/\([IiOo]\)/g, '').trim();
        if (cleanTime.length === 5) cleanTime = `${cleanTime}:00`;

        if (t.includes('(I)')) {
          col1Value = 'IN';
        } else if (t.includes('(O)')) {
          col1Value = 'OUT';
        } else {
          if (cleanTime === checkIn || i === 0) col1Value = 'IN';
          else if (cleanTime === checkOut || i === punchList.length - 1) col1Value = 'OUT';
        }
        const logTime = `${dateStr} ${cleanTime}`;
        const empCode = String(emp.pr_employee_id || mid);
        await conn.query(`INSERT IGNORE INTO biometric_logs (employee_id, pr_company_id, log_time, col1) VALUES (?, ?, ?, ?)`, [empCode, pr_company_id, logTime, col1Value]);
      }

      // Format punch records with clear (I) and (O) tags
      const formattedPunchRecords = punchList.map((t, idx) => {
        let cleanTime = t.replace(/\([IiOo]\)/g, '').trim();
        if (cleanTime.length === 5) cleanTime = `${cleanTime}:00`;
        if (t.includes('(I)')) return `${cleanTime} (I)`;
        if (t.includes('(O)')) return `${cleanTime} (O)`;
        if (cleanTime === checkIn || idx === 0) return `${cleanTime} (I)`;
        if (cleanTime === checkOut || (idx === punchList.length - 1 && punchList.length > 1)) return `${cleanTime} (O)`;
        return (idx % 2 === 0) ? `${cleanTime} (I)` : `${cleanTime} (O)`;
      }).join(', ');

      // 8. Update Attendance Table with full rule results
      const [insRes]: any = await conn.query(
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
            pr_is_late,
            pr_is_early_exit,
            pr_late_occurrence_count,
            pr_early_exit_occurrence_count,
            pr_penalty_days,
            pr_penalty_reason,
            pr_pre_penalty_status,
            pr_pre_penalty_ot_hours,
            pr_punch_records,
            pr_created_by
         ) 
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, ?, 'SYSTEM_CSV') 
         ON DUPLICATE KEY UPDATE 
            pr_check_in=COALESCE(VALUES(pr_check_in), pr_attendance.pr_check_in), 
            pr_check_out=COALESCE(VALUES(pr_check_out), pr_attendance.pr_check_out), 
            pr_work_hours=CASE
              WHEN pr_attendance.pr_status IN ('HOLIDAY', 'WEEK_OFF', 'OD', 'ON_DUTY') AND VALUES(pr_check_in) IS NULL AND VALUES(pr_check_out) IS NULL AND VALUES(pr_status) = 'ABSENT' THEN pr_attendance.pr_work_hours
              ELSE VALUES(pr_work_hours)
            END, 
            pr_overtime_hours=VALUES(pr_overtime_hours), 
            pr_status=CASE
              WHEN pr_attendance.pr_status IN ('HOLIDAY', 'WEEK_OFF', 'OD', 'ON_DUTY') AND VALUES(pr_check_in) IS NULL AND VALUES(pr_check_out) IS NULL AND VALUES(pr_status) = 'ABSENT' THEN pr_attendance.pr_status
              ELSE VALUES(pr_status)
            END, 
            pr_attendance_detail=CASE
              WHEN pr_attendance.pr_status IN ('HOLIDAY', 'WEEK_OFF', 'OD', 'ON_DUTY') AND VALUES(pr_check_in) IS NULL AND VALUES(pr_check_out) IS NULL AND VALUES(pr_status) = 'ABSENT' THEN pr_attendance.pr_attendance_detail
              ELSE VALUES(pr_attendance_detail)
            END,
            pr_is_late=VALUES(pr_is_late),
            pr_is_early_exit=VALUES(pr_is_early_exit),
            pr_late_occurrence_count=VALUES(pr_late_occurrence_count),
            pr_early_exit_occurrence_count=VALUES(pr_early_exit_occurrence_count),
            pr_penalty_days=0,
            pr_penalty_reason=NULL,
            pr_pre_penalty_status=NULL,
            pr_pre_penalty_ot_hours=NULL,
            pr_punch_records=VALUES(pr_punch_records),
            pr_created_by=VALUES(pr_created_by),
            pr_updated_at=NOW(),
            pr_updated_by=VALUES(pr_created_by)`,
        [
          emp.pr_employee_id ?? emp.id,
          pr_company_id,
          dateStr,
          checkIn,
          checkOut,
          workH,
          ot,
          fullDayHours,
          status,
          detail,
          isLate ? 1 : 0,
          isEarlyExit ? 1 : 0,
          lateOccurrenceCount,
          earlyExitOccurrenceCount,
          formattedPunchRecords || (checkIn && checkOut ? `${checkIn} (I), ${checkOut} (O)` : checkIn ? `${checkIn} (I)` : '')
        ]
      );
      if (insRes?.affectedRows === 1 && insRes?.insertId) {
        pendingCsvInsertLogs.push({
          companyId: pr_company_id,
          moduleName: 'CSV Attendance Import',
          tableName: 'pr_attendance',
          recordId: insRes.insertId,
          actionType: 'INSERT',
          oldData: null,
          newData: {
            pr_attendance_id: insRes.insertId,
            pr_employee_id: emp.pr_employee_id ?? emp.id,
            pr_company_id,
            pr_attendance_date: dateStr,
            pr_check_in: checkIn,
            pr_check_out: checkOut,
            pr_work_hours: workH,
            pr_overtime_hours: ot,
            pr_full_day_hours: fullDayHours,
            pr_status: status,
            pr_attendance_detail: detail
          },
          changedBy: user?.userId ? String(user.userId) : (user?.username || 'SYSTEM_CSV'),
          employeeId: Number(emp.pr_employee_id ?? emp.id) || null,
          logTableName: 'pr_attendance_activity_logs'
        });
      }
      csvRecalcEntries.push({ employeeId: emp.pr_employee_id ?? emp.id, date: dateStr });
      count++;
    }
    if (csvRecalcEntries.length > 0) {
      await recalculateEmployeesFromEarliestDates({
        companyId: pr_company_id,
        entries: csvRecalcEntries,
        conn,
      });
    }
    await conn.commit();
    if (pendingCsvInsertLogs.length > 0) {
      await logActivityBatch(pendingCsvInsertLogs);
    }

    if (importedDates.size > 0) {
      try {
        const sortedImportedDates = Array.from(importedDates).sort();
        const { syncFaceAttendance } = await import('@/lib/face-attendance-sync');
        await syncFaceAttendance({
          companyId: pr_company_id,
          fromDate: sortedImportedDates[0],
          toDate: sortedImportedDates[sortedImportedDates.length - 1],
          forceReconcile: true,
        });
      } catch (faceErr: any) {
        console.warn('[CSV Attendance Import] Face attendance re-merge warning:', faceErr?.message);
      }
    }
    const parsedCount = rawData.length;
    const matchedCount = aggregated.size;
    const unmatchedCount = parsedCount - matchedCount;
    let message = `Imported ${count} records successfully.`;
    if (meta.type === 'pdf') {
      message += ` PDF parsed ${parsedCount} employees`;
      if (unmatchedCount > 0) {
        message += `, ${unmatchedCount} not found in system.`;
      } else {
        message += `, all matched.`;
      }
    }
    if (unmatchedCodes.size > 0) {
      message += ` Note: ${unmatchedCodes.size} employee record(s) from the file were not found in this company: ${[...unmatchedCodes].slice(0, 5).join(', ')}`;
    }
    const unmatchedCodesList = [...unmatchedCodes].sort();
    const res = NextResponse.json({
      success: true,
      count,
      parsedCount,
      unmatchedCount,
      unmatchedCodes: unmatchedCodesList,
      message
    });
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
  } catch (err: any) {
    console.error('Error in POST /api/attendance/csv:', err);
    if (conn) await conn.rollback();
    const res = NextResponse.json({ message: err.message, stack: err.stack }, { status: 500 });
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
  } finally {
    conn?.release();
  }
}
