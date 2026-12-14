'use client';
import Link from 'next/link';
import { formatHalfDayLabel } from '@/lib/half-day-session';
import { isNightShiftRecord } from '@/lib/attendance-ui-utils';
import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  HolidayMasterLike,
  fetchCompanyHolidaysForRange,
  buildSingleEmployeeDateRangeRows,
  isSundayDateStr,
  isAutoSundayWeekOffForDate,
} from '@/lib/holiday-utils';
import { computeAttendanceRowOtHours, calculatePayrollOvertime } from '@/lib/centralized-ot-calculator';
import { useModal } from '@/components/ModalProvider';
import { loadXlsx } from '@/lib/lazy-export-libs';
import { ChevronRight, ChevronLeft } from 'lucide-react';
import { getEmployeeDisplayName } from '@/lib/utils/employeeFilter';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { fetchWithCache } from '@/lib/apiCache';
import { matchesEmployeeFilter } from '@/lib/utils/employeeFilter';
import { normalizeDirectionalPunches, RawDirectionalPunch, getMissedPunchInfo, hasMissedPunchElapsed24h } from '@/lib/punch-normalization';
import { advancePenaltyCounters, hasAttendancePenaltyDemotion, parsePersistedOccurrenceCount } from '@/lib/late-penalty-calc';

interface ParsedPunch {
  time: string;
  tag: 'IN' | 'OUT' | '';
  date?: string;
  dayOffset?: number;
}
interface PunchDateGroup {
  date: string;
  punches: ParsedPunch[];
  lines: string[];
}
function parseTimeToMins(t: string | null | undefined): number | null {
  if (!t || t === '-' || t === '00:00:00') return null;
  const clean = String(t).replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').replace(/(AM|PM|am|pm)/gi, '').trim();
  const parts = clean.split(':').map(Number);
  if (parts.length < 2 || isNaN(parts[0]) || isNaN(parts[1])) return null;
  return parts[0] * 60 + parts[1] + (parts[2] || 0) / 60;
}

/** Parses time string using HH:MM only (ignoring :SS seconds). */
function parseTimeToWholeMins(t: string | null | undefined): number | null {
  if (!t || t === '-' || t === '00:00:00') return null;
  const clean = String(t).replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').replace(/(AM|PM|am|pm)/gi, '').trim();
  const parts = clean.split(':').map(Number);
  if (parts.length < 2 || isNaN(parts[0]) || isNaN(parts[1])) return null;
  return parts[0] * 60 + parts[1];
}

function resolveShiftTimes(
  punchRecordsStr: string | null | undefined,
  checkInFallback?: string | null,
  checkOutFallback?: string | null,
  isNight?: boolean
): { inTime: string; outTime: string } {
  if (!punchRecordsStr || punchRecordsStr === '-') {
    return { inTime: checkInFallback || '-', outTime: checkOutFallback || '-' };
  }

  // Parse items from JSON or comma-separated string
  let items: { time: string; tag: 'IN' | 'OUT' | '' }[] = [];
  const trimmed = punchRecordsStr.trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        items = parsed.map((p: any) => {
          if (p && typeof p === 'object') {
            const t = p.time || p.punch_time || p.punchTime || '';
            const dir = (p.tag || p.direction || p.type || p.punch_direction || '').toString().toUpperCase();
            let tag: 'IN' | 'OUT' | '' = '';
            if (dir === 'IN' || dir.startsWith('IN') || dir.includes('(IN)') || dir.includes('(I)')) tag = 'IN';
            else if (dir === 'OUT' || dir.startsWith('OUT') || dir.includes('(OUT)') || dir.includes('(O)')) tag = 'OUT';
            return { time: t, tag: tag as 'IN' | 'OUT' | '' };
          }
          return { time: String(p), tag: '' as const };
        }).filter(p => Boolean(p.time));
      }
    } catch (e) {}
  }

  if (items.length === 0) {
    const rawParts = trimmed.split(',').map(s => s.trim()).filter(Boolean);
    items = rawParts.map((t) => {
      const u = t.toUpperCase();
      let tag: 'IN' | 'OUT' | '' = '';
      if (u.includes('(I)') || u.includes('(IN)')) tag = 'IN';
      else if (u.includes('(O)') || u.includes('(OUT)')) tag = 'OUT';
      const clean = t.replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
      return { time: clean, tag: tag as 'IN' | 'OUT' | '' };
    });
  }

  const rawPunches = items.map(p => {
    const clean = p.time.replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
    const mins = parseTimeToMins(clean);
    return { time: clean, tag: p.tag, mins };
  });

  // Merge checkInFallback and checkOutFallback if missing from punch records (e.g. morning biometric punch + afternoon mobile punches)
  const cleanInFallback = checkInFallback && checkInFallback !== '-' && checkInFallback !== '00:00:00' ? checkInFallback.trim() : null;
  const cleanOutFallback = checkOutFallback && checkOutFallback !== '-' && checkOutFallback !== '00:00:00' ? checkOutFallback.trim() : null;
  let addedFallback = false;

  if (cleanInFallback) {
    const cinClean = cleanInFallback.replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
    const cinM = parseTimeToMins(cinClean);
    const exists = rawPunches.some(p => p.time.startsWith(cinClean.slice(0, 5)) || cinClean.startsWith(p.time.slice(0, 5)));
    if (!exists && cinM !== null) {
      rawPunches.unshift({ time: cinClean, tag: 'IN', mins: cinM });
      addedFallback = true;
    }
  }

  if (cleanOutFallback) {
    const coutClean = cleanOutFallback.replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
    const coutM = parseTimeToMins(coutClean);
    const exists = rawPunches.some(p => p.time.startsWith(coutClean.slice(0, 5)) || coutClean.startsWith(p.time.slice(0, 5)));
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

  if (rawPunches.length === 0) {
    return { inTime: checkInFallback || '-', outTime: checkOutFallback || '-' };
  }

  let dayOffset = 0;
  let prevM: number | null = null;
  const punches = rawPunches.map(p => {
    if (p.mins !== null) {
      if (prevM !== null && p.mins < prevM - 1) {
        dayOffset++;
      }
      prevM = p.mins;
    }
    return { ...p, dayOffset };
  });

  // When all punches have explicit IN/OUT tags, normalize using the shared 5-minute correction
  // and strict directional pairing rules so mistaken OUT/IN presses never fake a Check-In/Out.
  const allTagged = punches.length > 0 && punches.every(p => p.tag === 'IN' || p.tag === 'OUT');
  if (allTagged) {
    const normInput: RawDirectionalPunch[] = punches.map(p => ({
      time: p.time,
      tag: p.tag as 'IN' | 'OUT',
      dayOffset: p.dayOffset
    }));
    const norm = normalizeDirectionalPunches(normInput, { isNight });
    return {
      inTime: norm.firstIn || '-',
      outTime: norm.lastOut || '-'
    };
  }

  if (!isNight) {
    const day0 = punches.filter(p => p.dayOffset === 0);
    if (day0.length > 0) {
      const ins = day0.filter(p => p.tag === 'IN');
      const outs = day0.filter(p => p.tag === 'OUT');
      const untagged = day0.filter(p => !p.tag);

      let inP: typeof day0[0] | null = null;
      let outP: typeof day0[0] | null = null;

      if (ins.length > 0 && outs.length > 0) {
        // Both tagged IN and OUT exist
        inP = ins[0];
        outP = outs[outs.length - 1];
      } else if (ins.length > 0 && outs.length === 0) {
        inP = ins[0];
        const inMins = inP.mins;
        const possibleOut = inMins !== null ? untagged.filter(u => u.mins !== null && u.mins > inMins && u.mins >= 720) : [];
        if (possibleOut.length > 0) {
          outP = possibleOut[possibleOut.length - 1];
        } else if (checkOutFallback && checkOutFallback !== '-' && checkOutFallback !== '00:00:00') {
          const coutClean = checkOutFallback.trim().split(' ')[0];
          const inPTime = inP.time;
          outP = day0.find(p => (p.time.startsWith(coutClean) || coutClean.startsWith(p.time)) && p.time !== inPTime) || null;
        } else {
          outP = null;
        }
      } else if (outs.length > 0 && ins.length === 0) {
        outP = outs[outs.length - 1];
        const outMins = outP.mins;
        const possibleIn = outMins !== null ? untagged.filter(u => u.mins !== null && u.mins < outMins && u.mins < 780) : [];
        if (possibleIn.length > 0) {
          inP = possibleIn[0];
        } else if (checkInFallback && checkInFallback !== '-' && checkInFallback !== '00:00:00') {
          const cinClean = checkInFallback.trim().split(' ')[0];
          const outPTime = outP.time;
          inP = day0.find(p => (p.time.startsWith(cinClean) || cinClean.startsWith(p.time)) && p.time !== outPTime) || null;
        } else {
          inP = null;
        }
      } else {
        // Only untagged punches exist
        if (day0.length === 1) {
          const single = day0[0];
          if (cleanInFallback && !cleanOutFallback) {
            inP = single;
            outP = null;
          } else if (cleanOutFallback && !cleanInFallback) {
            inP = null;
            outP = single;
          } else if (single.mins !== null && single.mins >= 780) {
            // >= 13:00 (1:00 PM) -> OUT punch
            inP = null;
            outP = single;
          } else {
            // Morning punch -> IN punch
            inP = single;
            outP = null;
          }
        } else {
          // Multiple untagged punches: first is IN, last is OUT
          inP = day0[0];
          outP = day0[day0.length - 1];
        }
      }

      return {
        inTime: inP ? inP.time : (checkInFallback && checkInFallback !== '-' && checkInFallback !== '00:00:00' && (!outP || checkInFallback !== outP.time) ? checkInFallback : '-'),
        outTime: outP ? outP.time : (checkOutFallback && checkOutFallback !== '-' && checkOutFallback !== '00:00:00' && (!inP || checkOutFallback !== inP.time) ? checkOutFallback : '-')
      };
    }
  } else {
    const eveningIn = punches.find(p => p.dayOffset === 0 && p.tag === 'IN' && p.mins !== null && p.mins >= 720) ||
      punches.find(p => p.dayOffset === 0 && p.tag !== 'OUT' && p.mins !== null && p.mins >= 720);
    const morningOut = punches.slice().reverse().find(p => p.dayOffset > 0 && p.tag === 'OUT') ||
      punches.slice().reverse().find(p => p.dayOffset > 0 && p.tag !== 'IN' && p.mins !== null && p.mins < 720);
    return {
      inTime: eveningIn ? eveningIn.time : (checkInFallback && checkInFallback !== '-' && checkInFallback !== '00:00:00' ? checkInFallback : '-'),
      outTime: morningOut ? morningOut.time : (checkOutFallback && checkOutFallback !== '-' && checkOutFallback !== '00:00:00' ? checkOutFallback : '-')
    };
  }

  return { inTime: checkInFallback || '-', outTime: checkOutFallback || '-' };
}

const extractPunchTimes = (punchRecordsStr: string | null | undefined, isNight = false, fallbackIn?: string | null, fallbackOut?: string | null) => {
  const resolved = resolveShiftTimes(punchRecordsStr, fallbackIn, fallbackOut, isNight);
  return {
    inTime: resolved.inTime !== '-' ? resolved.inTime.split(':').slice(0, 2).join(':') : '-',
    outTime: resolved.outTime !== '-' ? resolved.outTime.split(':').slice(0, 2).join(':') : '-'
  };
};

const parsePunchRecords = (
  punchRecordsStr: string | null | undefined,
  fallbackIn?: string | null,
  fallbackOut?: string | null,
  recordDate?: string | Date | null
): { count: number; punches: ParsedPunch[]; dateGroups: PunchDateGroup[]; formattedText: string } => {
  let times: { time: string; tag?: string; explicitDate?: string }[] = [];
  const trimmed = punchRecordsStr ? String(punchRecordsStr).trim() : '';

  if (trimmed && trimmed !== '-') {
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          times = parsed.map((p: any) => {
            if (p && typeof p === 'object') {
              const t = p.time || p.punch_time || p.punchTime || '';
              const dir = (p.tag || p.direction || p.type || p.punch_direction || '').toString().toUpperCase();
              let tag: 'IN' | 'OUT' | '' = '';
              if (dir === 'IN' || dir.startsWith('IN') || dir.includes('(IN)') || dir.includes('(I)')) tag = 'IN';
              else if (dir === 'OUT' || dir.startsWith('OUT') || dir.includes('(OUT)') || dir.includes('(O)')) tag = 'OUT';
              return { time: t, tag, explicitDate: p.date || p.punch_date };
            }
            return { time: String(p), tag: '' };
          }).filter(p => Boolean(p.time));
        }
      } catch (e) { }
    }

    if (times.length === 0) {
      const parts = trimmed.split(',').map(t => t.trim()).filter(Boolean);
      times = parts.map((t) => {
        const rawUpper = t.toUpperCase();
        let tag = '';
        if (rawUpper.includes('(I)') || rawUpper.includes('(IN)')) {
          tag = 'IN';
        } else if (rawUpper.includes('(O)') || rawUpper.includes('(OUT)')) {
          tag = 'OUT';
        }
        const cleanTime = t.replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
        return { time: cleanTime, tag };
      }).filter(p => Boolean(p.time));
    }

    if (times.length > 1 && !times.some(t => t.tag === 'OUT')) {
      const cleanOut = fallbackOut && fallbackOut !== '-' && fallbackOut !== '00:00:00' ? fallbackOut.trim().slice(0, 5) : null;
      if (cleanOut) {
        const outItem = times.find(t => !t.tag && (t.time.startsWith(cleanOut) || cleanOut.startsWith(t.time.slice(0, 5))));
        if (outItem) {
          outItem.tag = 'OUT';
        }
      }
      // Never forcibly convert a second/subsequent IN punch to OUT if employee only punched IN!
    }
  }

  // Fallback to checkIn / checkOut if no punches found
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
        if (!isNaN(y) && !isNaN(m) && !isNaN(d)) {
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

  const punches: ParsedPunch[] = times.map((item, idx) => {
    let tag: 'IN' | 'OUT' | '' = (item.tag as any) || '';
    if (!tag) {
      if (idx === 0) {
        tag = 'IN';
      } else if (idx === times.length - 1 && times.length > 1) {
        tag = 'OUT';
      } else {
        tag = (idx % 2 === 0) ? 'IN' : 'OUT';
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

    const punchObj: ParsedPunch = { time: item.time, tag, dayOffset: currentDayOffset };
    if (!groupsMap.has(dateKey)) groupsMap.set(dateKey, []);
    groupsMap.get(dateKey)!.push(punchObj);
    return punchObj;
  });

  const dateGroups: PunchDateGroup[] = [];
  const groupBlocks: string[] = [];

  for (const [dateKey, pList] of groupsMap.entries()) {
    const formattedItems = pList.map(p => `${p.time}${p.tag ? ` (${p.tag})` : ''}`);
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
  }

  return {
    count: punches.length,
    punches,
    dateGroups,
    formattedText: groupBlocks.length > 0 ? groupBlocks.join('\n\n') : '-'
  };
};

function formatPunchRecords(punchRecordsStr: string | null | undefined, fallbackIn?: string | null, fallbackOut?: string | null, recordDate?: string | Date | null) {
  const parsed = parsePunchRecords(punchRecordsStr, fallbackIn, fallbackOut, recordDate);
  return parsed.formattedText;
}

function calculateInsideOutsideTime(
  punchRecordsStr?: string | null,
  checkInStr?: string | null,
  checkOutStr?: string | null
): { inside: string; outside: string } {
  const parsed = parsePunchRecords(punchRecordsStr, checkInStr, checkOutStr);
  const punches = parsed.punches;

  const formatMins = (mins: number) => {
    const total = Math.round(mins);
    const h = Math.floor(total / 60);
    const m = total % 60;
    return `${h}h ${m}m`;
  };

  // Explicit directional punches (IN / OUT): compute duration using HH:MM only (ignore :SS seconds)
  const allExplicitlyTagged =
    punches.length > 0 && punches.every(p => p.tag === 'IN' || p.tag === 'OUT');
  if (allExplicitlyTagged) {
    const norm = normalizeDirectionalPunches(
      punches.map(p => ({
        time: p.time,
        tag: p.tag as 'IN' | 'OUT',
        dayOffset: p.dayOffset
      })),
      { ignoreSeconds: true }
    );
    return {
      inside: formatMins(norm.insideSeconds / 60),
      outside: formatMins(norm.outsideSeconds / 60)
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
        if (diff < 0) diff += 1440; // overnight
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
      outside: formatMins(totalOutsideMinutes)
    };
  }

  // Fallback if checkIn and checkOut exist (HH:MM only)
  const ci = parseTimeToWholeMins(checkInStr);
  const co = parseTimeToWholeMins(checkOutStr);
  if (ci !== null && co !== null) {
    let diff = co - ci;
    if (diff < 0) diff += 1440;
    const h = Math.floor(diff / 60);
    const m = Math.round(diff % 60);
    return {
      inside: `${h}h ${m}m`,
      outside: '0h 0m'
    };
  }

  return { inside: '-', outside: '-' };
}

/**
 * Calculates effective decimal work hours for Attendance Reports using HH:MM only (ignoring :SS seconds).
 */
function computeReportEffectiveWorkHours(
  punches: ParsedPunch[],
  storedWorkHours: string | number | null | undefined,
  effCheckIn: string,
  effCheckOut: string,
  isMissedPunch: boolean
): string {
  let effectiveWorkHours: string | number = isMissedPunch ? '0' : (storedWorkHours ?? 0);
  const allExplicit = punches.length > 0 && punches.every(p => p.tag === 'IN' || p.tag === 'OUT');

  if (allExplicit) {
    const norm = normalizeDirectionalPunches(
      punches.map(p => ({
        time: p.time,
        tag: p.tag as 'IN' | 'OUT',
        dayOffset: p.dayOffset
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



function computeRowOtHours(row: any, fallbackWorkHours?: number, effectiveStatusOverride?: string): number {
  const resolved = resolveShiftTimes(row.punchRecords, row.checkIn, row.checkOut, isNightShiftRecord(row));
  return computeAttendanceRowOtHours({
    row,
    effCheckIn: resolved.inTime !== '-' ? resolved.inTime : row.checkIn,
    effCheckOut: resolved.outTime !== '-' ? resolved.outTime : row.checkOut,
    workedHours: fallbackWorkHours,
    effectiveStatus: effectiveStatusOverride,
  });
}

function sanitizeDateTo4DigitYear(val: string): string {
  if (!val) return '';
  const parts = val.split('-');
  if (parts.length === 3) {
    let [year, month, day] = parts;
    if (year && year.length > 4) {
      year = year.slice(0, 4);
      return `${year}-${month}-${day}`;
    }
  }
  return val;
}

export default function AttendanceReportView() {
  const { hasPermission } = usePermissions();
  const { showAlert, showConfirm } = useModal();
  const [fullDayHoursInput, setFullDayHoursInput] = useState<string>('8');

  const [attendance, setAttendance] = useState<any[]>([]);
  const [companies, setCompanies] = useState<any[]>(() => {
    if (typeof window !== 'undefined') {
      try {
        const cached = localStorage.getItem('sidebar-company-info');
        if (cached) {
          const parsed = JSON.parse(cached);
          return parsed.pr_company_id ? [parsed] : [];
        }
      } catch (e) { }
    }
    return [];
  });
  const [selectedCompanyId, setSelectedCompanyId] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      try {
        const cached = localStorage.getItem('sidebar-company-info');
        if (cached) {
          const parsed = JSON.parse(cached);
          if (parsed.pr_company_id) return String(parsed.pr_company_id);
        }
      } catch (e) { }
    }
    return '';
  });
  const [employees, setEmployees] = useState<any[]>([]);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string>('');
  const [selectedStatus, setSelectedStatus] = useState<string>('');
  const [startDate, setStartDate] = useState<string>(() => new Date().toISOString().split('T')[0]);
  const [endDate, setEndDate] = useState<string>(() => new Date().toISOString().split('T')[0]);
  const [departments, setDepartments] = useState<any[]>([]);
  const [selectedDepartmentId, setSelectedDepartmentId] = useState<string>('');
  const [subdepartments, setSubdepartments] = useState<any[]>([]);
  const [selectedSubdepartmentId, setSelectedSubdepartmentId] = useState<string>('');
  const [designations, setDesignations] = useState<any[]>([]);
  const [selectedDesignationId, setSelectedDesignationId] = useState<string>('');
  const [companyHolidays, setCompanyHolidays] = useState<HolidayMasterLike[]>([]);
  const [loadingAttendance, setLoadingAttendance] = useState(false);
  const [employeeSearchTerm, setEmployeeSearchTerm] = useState<string>('');
  const [isEmployeeDropdownOpen, setIsEmployeeDropdownOpen] = useState<boolean>(false);
  const employeeInputRef = useRef<HTMLInputElement>(null);
  const dropdownSearchInputRef = useRef<HTMLInputElement>(null);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);

  // Date pagination states for Attendance Reports
  const [currentDateIndex, setCurrentDateIndex] = useState<number>(0);
  const [viewMode, setViewMode] = useState<'date-wise' | 'all'>('date-wise');

  // Multiple punches report states
  const [showMultiplePunchesModal, setShowMultiplePunchesModal] = useState(false);
  const [multiplePunches, setMultiplePunches] = useState<any[]>([]);
  const [loadingMultiplePunches, setLoadingMultiplePunches] = useState(false);
  const [multiplePunchesSearch, setMultiplePunchesSearch] = useState('');
  const [multiplePunchesStartDate, setMultiplePunchesStartDate] = useState('');
  const [multiplePunchesEndDate, setMultiplePunchesEndDate] = useState('');

  const fetchMultiplePunches = async (customStart?: string, customEnd?: string) => {
    if (!selectedCompanyId) {
      await showAlert('Please select a company first', 'warning');
      return;
    }
    try {
      setLoadingMultiplePunches(true);
      const start = customStart !== undefined ? customStart : multiplePunchesStartDate;
      const end = customEnd !== undefined ? customEnd : multiplePunchesEndDate;

      const params = new URLSearchParams();
      params.append('companyId', selectedCompanyId);
      if (start) params.append('startDate', start);
      if (end) params.append('endDate', end);
      if (selectedEmployeeId) params.append('employeeId', selectedEmployeeId);
      if (selectedDepartmentId) params.append('departmentId', selectedDepartmentId);
      if (selectedSubdepartmentId) params.append('subdepartmentId', selectedSubdepartmentId);

      const res = await authenticatedFetch(`/api/reports/multiple-punches?${params.toString()}`);
      const data = await res.json();
      if (res.ok && data.success) {
        setMultiplePunches(data.data || []);
      } else {
        setMultiplePunches([]);
        await showAlert(data.message || 'Failed to fetch multiple punches report', 'error');
      }
    } catch (err: any) {
      console.error('Failed to fetch multiple punches:', err);
      await showAlert('An error occurred while fetching report data', 'error');
    } finally {
      setLoadingMultiplePunches(false);
    }
  };

  const handleOpenMultiplePunches = () => {
    setMultiplePunchesStartDate(startDate);
    setMultiplePunchesEndDate(endDate);
    fetchMultiplePunches(startDate, endDate);
    setMultiplePunchesSearch('');
    setShowMultiplePunchesModal(true);
  };

  const filteredMultiplePunches = useMemo(() => {
    return multiplePunches.filter((row) => {
      const search = multiplePunchesSearch.toLowerCase().trim();
      if (!search) return true;
      const dateStr = String(row.punch_date || '').toLowerCase();
      if (dateStr.includes(search)) return true;
      return matchesEmployeeFilter(row, multiplePunchesSearch);
    });
  }, [multiplePunches, multiplePunchesSearch]);

  const handleDownloadMultiplePunchesExcel = async () => {
    const XLSX = await loadXlsx();
    if (filteredMultiplePunches.length === 0) {
      showAlert('No multiple punch records to download', 'info');
      return;
    }
    const dataRows = filteredMultiplePunches.map((row) => ({
      'Employee ID': row.pr_employee_id,
      'Name': getEmployeeDisplayName(row, `Emp #${row.pr_employee_id}`),
      'Date': row.punch_date ? row.punch_date.split('T')[0] : '',
      'Punch Count': row.punch_count,
      'Punches': row.punches?.split(', ').map((time: string, i: number) => {
        let isIN = i % 2 === 0;
        const upperTime = time.toUpperCase();
        if (upperTime.includes('(I)')) isIN = true;
        else if (upperTime.includes('(O)')) isIN = false;
        const cleanTime = time.replace(/\([IiOo]\)/g, '').replace(/(AM|PM|am|pm)/gi, '').trim();
        return `${cleanTime} (${isIN ? 'IN' : 'OUT'})`;
      }).join(', ')
    }));
    const ws = XLSX.utils.json_to_sheet(dataRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Multiple Punches");
    XLSX.writeFile(wb, `Multiple_Punches_Report_${multiplePunchesStartDate}_to_${multiplePunchesEndDate}.xlsx`);
  };
  // Set default dates to today
  useEffect(() => {
    const today = new Date().toISOString().split('T')[0];
    setStartDate(today);
    setEndDate(today);
  }, []);

  const fetchHolidays = useCallback(async (companyId: string, rangeStart?: string, rangeEnd?: string) => {
    if (!companyId) {
      setCompanyHolidays([]);
      return;
    }
    const list = await fetchCompanyHolidaysForRange(authenticatedFetch, companyId, rangeStart, rangeEnd);
    setCompanyHolidays(list);
  }, []);

  useEffect(() => {
    fetchCompanies();
  }, []);
  useEffect(() => {
    if (selectedCompanyId) {
      fetchEmployees(selectedCompanyId);
      fetchDepartments(selectedCompanyId);
      setSelectedEmployeeId('');
      setSelectedDepartmentId('');
      setSelectedSubdepartmentId('');
      setSelectedDesignationId('');
      setEmployeeSearchTerm('');
      setIsEmployeeDropdownOpen(false);
    } else {
      setCompanyHolidays([]);
    }
  }, [selectedCompanyId]);

  useEffect(() => {
    if (selectedCompanyId) {
      fetchHolidays(selectedCompanyId, startDate, endDate);
    }
  }, [selectedCompanyId, startDate, endDate, fetchHolidays]);

  useEffect(() => {
    if (selectedCompanyId && companies.length > 0) {
      const comp = companies.find(c => String(c.pr_company_id) === selectedCompanyId);
      if (comp && comp.pr_full_day_hours) {
        setFullDayHoursInput(String(comp.pr_full_day_hours));
      }
    }
  }, [selectedCompanyId, companies]);
  useEffect(() => {
    if (selectedDepartmentId) {
      fetchSubdepartments(selectedDepartmentId);
      fetchDesignations(selectedDepartmentId);
    } else {
      setSubdepartments([]);
      setDesignations([]);
    }
    setSelectedSubdepartmentId('');
    setSelectedDesignationId('');
    setSelectedEmployeeId(''); // Reset employee when department changes
    setEmployeeSearchTerm('');
  }, [selectedDepartmentId]);
  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (!target.closest('.employee-dropdown-container')) {
        setIsEmployeeDropdownOpen(false);
      }
    };

    if (isEmployeeDropdownOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      const timer = setTimeout(() => {
        dropdownSearchInputRef.current?.focus();
      }, 50);
      return () => {
        document.removeEventListener('mousedown', handleClickOutside);
        clearTimeout(timer);
      };
    }
  }, [isEmployeeDropdownOpen]);
  // Removed automatic fetch on filter changes as per user request
  // Attendance is now only fetched when "Apply Filters" button is clicked
  /*
  useEffect(() => {
    if (selectedCompanyId && startDate && endDate) {
      fetchAttendance();
    }
  }, [selectedCompanyId, selectedEmployeeId, selectedStatus, startDate, endDate, selectedDepartmentId]);
  */
  useEffect(() => {
    if (selectedCompanyId && startDate && endDate) {
      fetchAttendance();
    }
  }, [selectedCompanyId]);

  const fetchCompanies = async () => {
    try {
      const data = await fetchWithCache('/api/company');
      if (data?.success || Array.isArray(data?.data)) {
        const compList = data.data || [];
        setCompanies(compList);
        if (compList.length > 0) {
          const firstComp = compList[0];
          setSelectedCompanyId(prev => prev || String(firstComp.pr_company_id));
          if (firstComp.pr_full_day_hours) {
            setFullDayHoursInput(String(firstComp.pr_full_day_hours));
          }
        }
      }
    } catch (err) {
      console.error('Failed to fetch companies:', err);
    }
  };
  const fetchDepartments = async (companyId: string) => {
    try {
      const data = await fetchWithCache(`/api/department?companyId=${companyId}`);
      if (data?.success) {
        setDepartments(data.data || []);
      }
    } catch (err) {
      console.error('Failed to fetch departments:', err);
    }
  };
  const fetchSubdepartments = async (departmentId: string) => {
    try {
      const data = await fetchWithCache(`/api/department-subcategory?departmentId=${departmentId}`);
      if (data?.success) {
        setSubdepartments(data.data || []);
      }
    } catch (err) {
      console.error('Failed to fetch subdepartments:', err);
    }
  };
  const fetchDesignations = async (departmentId: string) => {
    try {
      const data = await fetchWithCache(`/api/designation?department_id=${departmentId}`);
      if (data?.success) {
        setDesignations(data.data || []);
      }
    } catch (err) {
      console.error('Failed to fetch designations:', err);
    }
  };
  const fetchEmployees = async (companyId: string) => {
    try {
      const data = await fetchWithCache(`/api/employee?company_id=${companyId}&exclude_photo=true`);
      if (data?.success) {
        setEmployees(data.data || []);
      }
    } catch (err) {
      console.error('Failed to fetch employees:', err);
    }
  };
  const fetchAttendance = async (overrideEmpId?: string) => {
    if (!selectedCompanyId) return;

    try {
      setLoadingAttendance(true);
      const holidayPromise = fetchHolidays(selectedCompanyId, startDate, endDate);
      const params = new URLSearchParams();
      params.append('companyId', selectedCompanyId);
      const empIdToUse = overrideEmpId !== undefined ? overrideEmpId : selectedEmployeeId;
      if (empIdToUse) params.append('employeeId', empIdToUse);
      if (selectedStatus) params.append('status', selectedStatus);
      if (startDate) params.append('startDate', startDate);
      if (endDate) params.append('endDate', endDate);
      if (selectedDepartmentId) params.append('departmentId', selectedDepartmentId);
      if (selectedSubdepartmentId) params.append('subdepartmentId', selectedSubdepartmentId);
      if (selectedDesignationId) params.append('designationId', selectedDesignationId);

      const res = await authenticatedFetch(`/api/attendance?${params.toString()}`);
      const data = await res.json();
      await holidayPromise;
      if (res.ok) {
        setAttendance(data.data || []);
      }
    } catch (err) {
      console.error('Failed to fetch attendance:', err);
    } finally {
      setLoadingAttendance(false);
    }
  };
  // Filter employees based on search term
  const filteredEmployees = useMemo(() => {
    return employees.filter((emp: any) => {
      const matchesDepartment = !selectedDepartmentId || String(emp.pr_department_id) === String(selectedDepartmentId);
      if (!matchesDepartment) return false;

      const matchesSubdepartment = !selectedSubdepartmentId || String(emp.pr_subcategory_id) === String(selectedSubdepartmentId);
      if (!matchesSubdepartment) return false;

      const matchesDesignation = !selectedDesignationId || String(emp.pr_designation_id) === String(selectedDesignationId);
      if (!matchesDesignation) return false;

      if (!employeeSearchTerm) return true;
      return matchesEmployeeFilter(emp, employeeSearchTerm);
    });
  }, [employees, selectedDepartmentId, selectedSubdepartmentId, selectedDesignationId, employeeSearchTerm]);
  // Get selected employee name for display
  const selectedEmployee = useMemo(() => {
    return employees.find((emp: any) => String(emp.pr_employee_id) === String(selectedEmployeeId));
  }, [employees, selectedEmployeeId]);

  const displayAttendance = useMemo(() => {
    if (!employeeSearchTerm || selectedEmployeeId) return attendance;
    return attendance.filter((a: any) => matchesEmployeeFilter(a, employeeSearchTerm));
  }, [attendance, employeeSearchTerm, selectedEmployeeId]);

  // Helper: Extract YYYY-MM-DD from any date representation
  const getRecordDateStr = (dateVal: any): string => {
    if (!dateVal) return '';
    if (typeof dateVal === 'string') {
      const match = dateVal.match(/^(\d{4}-\d{2}-\d{2})/);
      if (match) return match[1];
    }
    try {
      const d = new Date(dateVal);
      if (!isNaN(d.getTime())) {
        const year = d.getFullYear();
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
      }
    } catch (e) { }
    return String(dateVal).split('T')[0];
  };

  const formatDisplayDate = (dStr: string) => {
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
        year: 'numeric'
      });
    }
    return dStr;
  };

  const formatFullDateWithDay = (dStr: string) => {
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
        year: 'numeric'
      });
    }
    return dStr;
  };

  // Generate full rows (including holiday/week-off/virtual absent days when an individual employee is selected)
  const finalRows = useMemo(() => {
    if (selectedEmployeeId && selectedEmployee && startDate && endDate) {
      const dbRecordsMap = new Map<string, any>();
      displayAttendance.forEach(a => {
        const dStr = getRecordDateStr(a.date);
        if (dStr) dbRecordsMap.set(dStr, a);
      });

      return buildSingleEmployeeDateRangeRows({
        employee: selectedEmployee,
        departments,
        companies,
        selectedCompanyId,
        holidays: companyHolidays,
        startDate,
        endDate,
        selectedStatus,
        dbRecordsMap,
      });
    }

    return displayAttendance;
  }, [displayAttendance, selectedEmployeeId, selectedEmployee, startDate, endDate, companyHolidays, departments, companies, selectedCompanyId, selectedStatus]);

  // Compute sequential late and early exit counts per employee per month across the sequence
  const rowsWithCounts = useMemo(() => {
    const employeeCounts = new Map<string, { lateCount: number; earlyExitCount: number }>();

    const sortedAttendance = [...finalRows].sort((a, b) => {
      if (a.pr_employee_id !== b.pr_employee_id) {
        return (Number(a.pr_employee_id) || 0) - (Number(b.pr_employee_id) || 0);
      }
      return new Date(a.date).getTime() - new Date(b.date).getTime();
    });

    return sortedAttendance.map((row) => {
      const empId = row.pr_employee_id;
      const rowMonth = getRecordDateStr(row.date).slice(0, 7);
      const countKey = `${empId}|${rowMonth}`;
      if (!employeeCounts.has(countKey)) {
        employeeCounts.set(countKey, { lateCount: 0, earlyExitCount: 0 });
      }

      const counts = employeeCounts.get(countKey)!;
      const isLate = row.pr_is_late === 1 || Boolean(row.attendanceDetail && /\[LATE(?:\s|\])/i.test(String(row.attendanceDetail)));
      const isEarlyExit = row.pr_is_early_exit === 1 || Boolean(row.attendanceDetail && /\[EARLY EXIT(?:\s|\])/i.test(String(row.attendanceDetail)));

      const persistedLate = parsePersistedOccurrenceCount(row.pr_late_occurrence_count);
      const persistedEarly = parsePersistedOccurrenceCount(row.pr_early_exit_occurrence_count);
      let penaltyDays = Number(row.pr_penalty_days || 0);
      let currentLateCount: number | null = null;
      let currentEarlyExitCount: number | null = null;

      if ((isLate && persistedLate === null) || (isEarlyExit && persistedEarly === null)) {
        const ruleCfg = {
          hasRule: row.pr_late_occurrence_threshold != null || row.pr_early_exit_occurrence_threshold != null,
          maxFreeCount: Number(row.pr_max_permissions_count ?? 0),
          penaltyDays: Number(row.pr_permission_penalty_days ?? 0),
          lateThreshold: Number(row.pr_late_occurrence_threshold ?? 0),
          earlyExitThreshold: Number(row.pr_early_exit_occurrence_threshold ?? 0),
        };
        const step = advancePenaltyCounters(
          { lateCounter: counts.lateCount, earlyExitCounter: counts.earlyExitCount },
          { isLate, isEarlyExit, baseStatus: String(row.status || 'PRESENT') },
          ruleCfg
        );
        counts.lateCount = step.nextState.lateCounter;
        counts.earlyExitCount = step.nextState.earlyExitCounter;
        currentLateCount = isLate ? (persistedLate !== null ? persistedLate : step.displayLateCount) : null;
        currentEarlyExitCount = isEarlyExit ? (persistedEarly !== null ? persistedEarly : step.displayEarlyExitCount) : null;
        if (penaltyDays <= 0 && step.appliedPenaltyDays > 0) {
          penaltyDays = step.appliedPenaltyDays;
        }
      } else {
        if (isLate) {
          currentLateCount = persistedLate;
          counts.lateCount = persistedLate ?? 0;
        }
        if (isEarlyExit) {
          currentEarlyExitCount = persistedEarly;
          counts.earlyExitCount = persistedEarly ?? 0;
        }
      }

      return { ...row, currentLateCount, currentEarlyExitCount, penaltyDays, isLate, isEarlyExit };
    });
  }, [finalRows]);

  // Distinct sorted dates present in the attendance records
  const uniqueDates = useMemo(() => {
    const set = new Set<string>();
    finalRows.forEach((r) => {
      const dStr = getRecordDateStr(r.date);
      if (dStr) set.add(dStr);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [finalRows]);

  // Safe clamped index and active date
  const safeDateIndex = useMemo(() => {
    if (uniqueDates.length === 0) return 0;
    return Math.max(0, Math.min(currentDateIndex, uniqueDates.length - 1));
  }, [currentDateIndex, uniqueDates]);

  const currentDateStr = uniqueDates[safeDateIndex] || '';

  // Records for current page (single day in date-wise view, or all rows in all-dates view)
  const displayedRows = useMemo(() => {
    if (viewMode === 'all' || uniqueDates.length === 0) {
      return rowsWithCounts;
    }
    return rowsWithCounts.filter((r) => getRecordDateStr(r.date) === currentDateStr);
  }, [rowsWithCounts, viewMode, uniqueDates, currentDateStr]);

  const selectedComp = useMemo(() => {
    return (companies || []).find(c => String(c.pr_company_id) === String(selectedCompanyId));
  }, [companies, selectedCompanyId]);

  const autoSundayWO = useMemo(() => {
    return selectedComp
      ? {
          pr_auto_sunday_week_off: selectedComp.pr_auto_sunday_week_off,
          pr_auto_sunday_week_off_until: selectedComp.pr_auto_sunday_week_off_until,
          pr_auto_sunday_week_off_history: selectedComp.pr_auto_sunday_week_off_history,
        }
      : null;
  }, [selectedComp]);

  // Unified summary counts matching effective status across table, cards and reports
  const summaryStats = useMemo(() => {
    let pCount = 0;
    let aCount = 0;
    let hdCount = 0;
    let holCount = 0;
    let woCount = 0;
    let totalWorkHours = 0;

    const rowsToCount = displayedRows.length > 0 ? displayedRows : displayAttendance;

    rowsToCount.forEach((row: any) => {
      const { inTime: effCheckIn, outTime: effCheckOut } = extractPunchTimes(row.punchRecords, isNightShiftRecord(row), row.checkIn, row.checkOut);
      const hasInPunch = Boolean(effCheckIn && effCheckIn !== '-' && effCheckIn !== '00:00:00');
      const hasOutPunch = Boolean(effCheckOut && effCheckOut !== '-' && effCheckOut !== '00:00:00' && effCheckOut !== effCheckIn);
      const parsedPunchStats = parsePunchRecords(row.punchRecords, row.checkIn, row.checkOut, row.date);
      const rowDateStats = getRecordDateStr(row.date || row.pr_attendance_date);
      const todayStatsStr = (() => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      })();
      const isSingleInTodayStats = Boolean(rowDateStats && rowDateStats >= todayStatsStr) && hasInPunch && !hasOutPunch;
      const isMissedPunch = !['HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'LEAVE'].includes(row.status) &&
        (!hasInPunch || !hasOutPunch) && (hasInPunch || hasOutPunch) && !isSingleInTodayStats;

      let effectiveStatus = row.status;
      if (isSingleInTodayStats && !['HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'LEAVE', 'OD', 'ON_DUTY'].includes(String(row.status || '').toUpperCase().trim())) {
        effectiveStatus = 'PRESENT';
      } else if (isMissedPunch) {
        const missed24h = hasMissedPunchElapsed24h(row.date, hasInPunch ? effCheckIn : effCheckOut, parsedPunchStats.punches[0]?.time);
        effectiveStatus = missed24h ? 'ABSENT' : 'PENDING';
      }

      const effectiveWorkHours = computeReportEffectiveWorkHours(
        parsedPunchStats.punches,
        row.workHours,
        effCheckIn,
        effCheckOut,
        isMissedPunch
      );

      const workedH = parseFloat(effectiveWorkHours) || 0;
      totalWorkHours += workedH;

      if (hasAttendancePenaltyDemotion(row)) {
        effectiveStatus = String(row.status || '').toUpperCase().trim();
      } else if (hasInPunch && hasOutPunch && !isMissedPunch && !['HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'LEAVE', 'OD', 'ON_DUTY'].includes(String(row.status || '').toUpperCase().trim()) && !row.leaveName) {
        const fullTarget = parseFloat(String(row.pr_full_day_hours ?? selectedComp?.pr_full_day_hours ?? '')) || 0;
        if (fullTarget > 0) {
          const halfTarget = fullTarget / 2; // company working hours / 2
          if (workedH >= fullTarget) {
            effectiveStatus = 'PRESENT';
          } else if (workedH >= halfTarget) {
            effectiveStatus = 'HALF_DAY';
          } else {
            // Less than half day (e.g. 10 minutes) -> Strictly ABSENT
            effectiveStatus = 'ABSENT';
          }
        }
      }

      const rowDateStr = getRecordDateStr(row.date);
      const isSunday = isSundayDateStr(rowDateStr);
      const autoSundayForDate = isSunday && isAutoSundayWeekOffForDate(autoSundayWO, rowDateStr);
      if (!hasInPunch && !hasOutPunch && autoSundayForDate && !['HOLIDAY', 'LEAVE'].includes(String(effectiveStatus || '').toUpperCase())) {
        effectiveStatus = 'WEEK_OFF';
      }

      const stUpper = String(effectiveStatus || '').toUpperCase();
      if (stUpper === 'PRESENT') pCount++;
      else if (stUpper === 'HALF_DAY') hdCount++;
      else if (stUpper === 'ABSENT') {
        if (autoSundayForDate && !hasInPunch && !hasOutPunch) {
          woCount++;
        } else {
          aCount++;
        }
      }
      else if (stUpper === 'HOLIDAY') holCount++;
      else if (stUpper === 'WEEK_OFF' || stUpper === 'WO' || stUpper === 'WEEKOFF') woCount++;
    });

    return {
      total: rowsToCount.length,
      present: pCount,
      absent: aCount,
      halfDay: hdCount,
      holiday: holCount,
      weekOff: woCount,
      hours: totalWorkHours.toFixed(1)
    };
  }, [displayedRows, displayAttendance, autoSundayWO, selectedComp]);

  // Attendance OT summary calculation - sums all actual calculated attendance OT hours
  const otSummaryStats = useMemo(() => {
    const rowsToCount = displayedRows.length > 0 ? displayedRows : displayAttendance;
    if (!rowsToCount || rowsToCount.length === 0) {
      return { formattedHM: '0h 00m', hours: 0, totalHours: 0, amount: 0, isAssigned: true };
    }

    let totalOtMinutes = 0;
    rowsToCount.forEach((r: any) => {
      const { inTime: effCheckIn, outTime: effCheckOut } = extractPunchTimes(r.punchRecords, isNightShiftRecord(r), r.checkIn, r.checkOut);
      const hasInPunch = Boolean(effCheckIn && effCheckIn !== '-' && effCheckIn !== '00:00:00');
      const hasOutPunch = Boolean(effCheckOut && effCheckOut !== '-' && effCheckOut !== '00:00:00' && effCheckOut !== effCheckIn);
      const parsedPunchStats = parsePunchRecords(r.punchRecords, r.checkIn, r.checkOut, r.date);
      const rowDateOt = getRecordDateStr(r.date || r.pr_attendance_date);
      const todayOtStr = (() => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      })();
      const isSingleInTodayOt = Boolean(rowDateOt && rowDateOt >= todayOtStr) && hasInPunch && !hasOutPunch;
      const isMissedPunch = !['HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'LEAVE'].includes(r.status) &&
        (!hasInPunch || !hasOutPunch) && (hasInPunch || hasOutPunch) && !isSingleInTodayOt;

      if (isMissedPunch || !hasInPunch || !hasOutPunch) {
        return;
      }

      const effectiveWorkHours = computeReportEffectiveWorkHours(
        parsedPunchStats.punches,
        r.workHours,
        effCheckIn,
        effCheckOut,
        false
      );

      const workedH = parseFloat(effectiveWorkHours) || 0;
      let effectiveStatus = r.status;
      if (!['HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'LEAVE', 'OD', 'ON_DUTY'].includes(String(r.status || '').toUpperCase().trim()) && !r.leaveName) {
        const fullTarget = parseFloat(String(r.pr_full_day_hours ?? selectedComp?.pr_full_day_hours ?? '')) || 0;
        if (fullTarget > 0) {
          if (workedH >= fullTarget) effectiveStatus = 'PRESENT';
          else if (workedH >= fullTarget / 2) effectiveStatus = 'HALF_DAY';
          else effectiveStatus = 'ABSENT';
        }
      }

      const backendWorkH = parseFloat(String(r.workHours ?? 0)) || 0;
      const workHoursRecomputed = Math.abs(workedH - backendWorkH) > 0.005;
      const isManualOverride = String(r.attendanceDetail || '').includes('Manual OT Override');
      if (!isManualOverride && !workHoursRecomputed && typeof r.eligibleOtMinutes === 'number' && !isNaN(r.eligibleOtMinutes)) {
        if (r.eligibleOtMinutes > 0) {
          totalOtMinutes += Math.round(r.eligibleOtMinutes);
        }
        return;
      }
      const otH = computeRowOtHours(r, workedH, effectiveStatus);
      if (otH > 0) {
        totalOtMinutes += Math.round(otH * 60);
      }
    });

    const hours = Math.floor(totalOtMinutes / 60);
    const minutes = totalOtMinutes % 60;
    const formattedHM = `${hours}h ${String(minutes).padStart(2, '0')}m`;
    const totalHoursDecimal = Math.round((totalOtMinutes / 60) * 100) / 100;

    return {
      formattedHM,
      hours: totalHoursDecimal,
      totalHours: totalHoursDecimal,
      amount: 0,
      isAssigned: true
    };
  }, [displayedRows, displayAttendance, selectedComp]);

  // Table horizontal scroll detection and controls
  const [isFiltersOpen, setIsFiltersOpen] = useState(true);
  const recordsTableScrollRef = useRef<HTMLDivElement>(null);
  const bottomScrollRef = useRef<HTMLDivElement>(null);
  const isSyncingRef = useRef(false);
  const [canScrollRecordsRight, setCanScrollRecordsRight] = useState(false);
  const [canScrollRecordsLeft, setCanScrollRecordsLeft] = useState(false);

  const [bottomBarInfo, setBottomBarInfo] = useState<{
    visible: boolean;
    left: number;
    width: number;
    scrollWidth: number;
  }>({
    visible: false,
    left: 0,
    width: 0,
    scrollWidth: 0,
  });

  const updateBottomBar = useCallback(() => {
    if (!recordsTableScrollRef.current) {
      setBottomBarInfo(prev => (prev.visible ? { ...prev, visible: false } : prev));
      return;
    }

    const { scrollLeft, scrollWidth, clientWidth } = recordsTableScrollRef.current;
    const maxScroll = Math.max(0, scrollWidth - clientWidth);
    const canLeft = scrollLeft > 8;
    const canRight = maxScroll > 10 && scrollLeft < maxScroll - 8;
    const hasHorizontalOverflow = maxScroll > 10;

    setCanScrollRecordsLeft(canLeft);
    setCanScrollRecordsRight(canRight);

    const rect = recordsTableScrollRef.current.getBoundingClientRect();
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth;

    // Show floating scrollbar whenever table is visible in viewport and has horizontal overflow
    const isTableOnScreen = rect.bottom > 100 && rect.top < viewportHeight - 40;

    if (!isTableOnScreen || !hasHorizontalOverflow) {
      setBottomBarInfo(prev => (prev.visible ? { ...prev, visible: false } : prev));
      return;
    }

    const left = Math.max(16, rect.left);
    const width = Math.max(300, Math.min(rect.width, viewportWidth - left - 16));

    setBottomBarInfo(prev =>
      prev.visible &&
      Math.abs(prev.left - left) < 1 &&
      Math.abs(prev.width - width) < 1 &&
      prev.scrollWidth === scrollWidth
        ? prev
        : {
            visible: true,
            left,
            width,
            scrollWidth,
          }
    );

    if (bottomScrollRef.current && !isSyncingRef.current && Math.abs(bottomScrollRef.current.scrollLeft - scrollLeft) > 2) {
      isSyncingRef.current = true;
      bottomScrollRef.current.scrollLeft = scrollLeft;
      requestAnimationFrame(() => {
        isSyncingRef.current = false;
      });
    }
  }, []);

  const handleBottomScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (isSyncingRef.current) return;
    if (recordsTableScrollRef.current) {
      isSyncingRef.current = true;
      recordsTableScrollRef.current.scrollLeft = e.currentTarget.scrollLeft;
      requestAnimationFrame(() => {
        isSyncingRef.current = false;
      });
    }
    updateBottomBar();
  };

  const handleTableScroll = () => {
    if (isSyncingRef.current) return;
    if (recordsTableScrollRef.current && bottomScrollRef.current) {
      isSyncingRef.current = true;
      bottomScrollRef.current.scrollLeft = recordsTableScrollRef.current.scrollLeft;
      requestAnimationFrame(() => {
        isSyncingRef.current = false;
      });
    }
    updateBottomBar();
  };

  useEffect(() => {
    updateBottomBar();
    const timer1 = setTimeout(updateBottomBar, 100);
    const timer2 = setTimeout(updateBottomBar, 300);

    const tableEl = recordsTableScrollRef.current;
    const handleScrollOrResize = () => {
      updateBottomBar();
    };

    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, { passive: true });
    if (tableEl) {
      tableEl.addEventListener('scroll', handleScrollOrResize, { passive: true });
    }

    return () => {
      clearTimeout(timer1);
      clearTimeout(timer2);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize);
      if (tableEl) {
        tableEl.removeEventListener('scroll', handleScrollOrResize);
      }
    };
  }, [attendance, loadingAttendance, displayedRows, updateBottomBar]);

  const scrollRecordsRight = () => {
    if (recordsTableScrollRef.current) {
      recordsTableScrollRef.current.scrollBy({ left: 350, behavior: 'smooth' });
      setTimeout(updateBottomBar, 80);
      setTimeout(updateBottomBar, 200);
      setTimeout(updateBottomBar, 400);
    }
  };

  const scrollRecordsLeft = () => {
    if (recordsTableScrollRef.current) {
      recordsTableScrollRef.current.scrollBy({ left: -350, behavior: 'smooth' });
      setTimeout(updateBottomBar, 80);
      setTimeout(updateBottomBar, 200);
      setTimeout(updateBottomBar, 400);
    }
  };

  const handleEmployeeSelect = (id: string) => {
    setSelectedEmployeeId(id);
    setEmployeeSearchTerm('');
    setIsEmployeeDropdownOpen(false);
    setCurrentDateIndex(0);
    fetchAttendance(id);
  };

  const handleResetFilters = () => {
    setSelectedEmployeeId('');
    setSelectedStatus('');
    setEmployeeSearchTerm('');
    setIsEmployeeDropdownOpen(false);
    setSelectedDepartmentId('');
    setSelectedSubdepartmentId('');
    setSelectedDesignationId('');
    const today = new Date().toISOString().split('T')[0];
    setStartDate(today);
    setEndDate(today);
    setCurrentDateIndex(0);
  };

  const handleStartDateChange = (val: string) => {
    const cleaned = sanitizeDateTo4DigitYear(val);
    const mainContent = document.getElementById('main-content');
    const scrollPos = mainContent ? mainContent.scrollTop : window.scrollY;
    setStartDate(cleaned);
    requestAnimationFrame(() => {
      if (mainContent && mainContent.scrollTop !== scrollPos) {
        mainContent.scrollTop = scrollPos;
      }
    });
  };

  const handleEndDateChange = (val: string) => {
    const cleaned = sanitizeDateTo4DigitYear(val);
    const mainContent = document.getElementById('main-content');
    const scrollPos = mainContent ? mainContent.scrollTop : window.scrollY;
    setEndDate(cleaned);
    requestAnimationFrame(() => {
      if (mainContent && mainContent.scrollTop !== scrollPos) {
        mainContent.scrollTop = scrollPos;
      }
    });
  };

  const handleApplyFilters = () => {
    const mainContent = document.getElementById('main-content');
    const scrollPos = mainContent ? mainContent.scrollTop : window.scrollY;
    setCurrentDateIndex(0);
    fetchAttendance();
    requestAnimationFrame(() => {
      if (mainContent && mainContent.scrollTop !== scrollPos) {
        mainContent.scrollTop = scrollPos;
      }
    });
  };

  const handleDeleteAttendance = async () => {
    if (!selectedCompanyId) {
      await showAlert('Please select a company first', 'warning');
      return;
    }
    if (!startDate && !endDate && !selectedEmployeeId) {
      await showAlert('Please set at least one filter (date range or employee) before deleting', 'warning');
      return;
    }

    setDeleteLoading(true);
    try {
      const res = await authenticatedFetch('/api/attendance', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId: selectedCompanyId,
          startDate: startDate || undefined,
          endDate: endDate || undefined,
          employeeIds: selectedEmployeeId ? [selectedEmployeeId] : undefined
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message);
      showAlert('Attendance records deleted successfully', 'success');
      setShowDeleteModal(false);
      fetchAttendance();
    } catch (err: any) {
      await showAlert('Delete failed: ' + err.message, 'error');
    } finally {
      setDeleteLoading(false);
    }
  };


  const formatTime = (timeString: string | null | undefined) => {
    if (!timeString || timeString === '-' || timeString === '00:00:00') return '-';
    const clean = String(timeString).trim();
    if (clean.includes('{') || clean.includes('"') || clean.includes('[')) return '-';
    if (/^\d{1,2}:\d{2}\s*(AM|PM)$/i.test(clean)) return clean;
    if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(clean)) {
      const parts = clean.split(':').map(Number);
      if (!isNaN(parts[0]) && !isNaN(parts[1])) {
        const ampm = parts[0] >= 12 ? 'PM' : 'AM';
        const hh = parts[0] % 12 || 12;
        const mm = String(parts[1]).padStart(2, '0');
        return `${hh}:${mm} ${ampm}`;
      }
    }
    return clean.split(':').slice(0, 2).join(':');
  };

  const formatDecimalHours = (decimalHours: string | number) => {
    const totalMinutes = Math.round(parseFloat(String(decimalHours || 0)) * 60);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return `${hours}h ${minutes}m`;
  };

  const getDisplayEmployeeId = (row: any) => row.pr_business_id || row.pr_employee_id;

  // Helpers for OT explanation
  const timeToMinutes = (t: string) => {
    const parts = t.split(':').map((p) => parseInt(p, 10));
    const h = parts[0] || 0;
    const m = parts[1] || 0;
    return h * 60 + m;
  };

  const minutesToHHMM = (mins: number) => {
    const mm = ((mins % 60) + 60) % 60;
    const hh = Math.floor(((mins - mm) / 60) % 24 + 24) % 24;
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  };

  const addMinutesToTime = (time: string, add: number) => {
    const base = timeToMinutes(time);
    const total = (base + add + 1440) % 1440;
    return minutesToHHMM(total);
  };

  const diffMinutesAcrossMidnight = (endTime: string, startTime: string) => {
    const end = timeToMinutes(endTime);
    const start = timeToMinutes(startTime);
    let diff = end - start;
    if (diff < 0) diff += 1440;
    return diff;
  };

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'PRESENT':
        return (
          <div className="w-6 h-6 bg-green-100 rounded-full flex items-center justify-center">
            <svg className="w-4 h-4 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
            </svg>
          </div>
        );
      case 'ABSENT':
        return (
          <div className="w-6 h-6 bg-red-100 rounded-full flex items-center justify-center">
            <svg className="w-4 h-4 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </div>
        );
      case 'HALF_DAY':
        return (
          <div className="w-6 h-6 bg-yellow-100 rounded-full flex items-center justify-center">
            <svg className="w-4 h-4 text-yellow-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
            </svg>
          </div>
        );
      case 'HOLIDAY':
        return (
          <div className="w-6 h-6 bg-purple-100 rounded-full flex items-center justify-center">
            <svg className="w-4 h-4 text-purple-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
            </svg>
          </div>
        );
      case 'WEEK_OFF':
      case 'WO':
        return (
          <div className="w-6 h-6 bg-indigo-100 rounded-full flex items-center justify-center">
            <svg className="w-4 h-4 text-indigo-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
            </svg>
          </div>
        );
      case 'OD':
      case 'ON_DUTY':
        return (
          <div className="w-6 h-6 bg-teal-100 rounded-full flex items-center justify-center">
            <svg className="w-4 h-4 text-teal-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 13.255A23.931 23.931 0 0112 15c-3.183 0-6.22-.62-9-1.745M16 6V4a2 2 0 00-2-2h-4a2 2 0 00-2 2v2m4 6h.01M5 20h14a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
            </svg>
          </div>
        );
      default:
        return (
          <div className="w-6 h-6 bg-blue-100 rounded-full flex items-center justify-center">
            <svg className="w-4 h-4 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </div>
        );
    }
  };

  const handleDownloadPDF = async () => {
    if (attendance.length === 0) {
      await showAlert('No attendance records to download', 'info');
      return;
    }
    try {
      const { downloadCustomAttendancePDF } = await import('@/app/attendance/attendance-pdf-generator');
      await downloadCustomAttendancePDF({
        companyId: selectedCompanyId,
        startDate: startDate,
        endDate: endDate,
        employeeId: selectedEmployeeId,
        departmentId: selectedDepartmentId,
        subdepartmentId: selectedSubdepartmentId,
        showAlert
      });
    } catch (err: any) {
      console.error(err);
      await showAlert('Failed to generate custom PDF: ' + err.message, 'error');
    }
  };

  const handleDownloadExcel = async () => {
    const XLSX = await loadXlsx();
    if (attendance.length === 0) {
      await showAlert('No attendance records to download', 'info');
      return;
    }

    const uniqueAttendance = Array.from(
      new Map(attendance.map((item) => [item.pr_attendance_id, item])).values()
    );

    // Sort by employee and date to match UI sequential logic
    const sortedAttendance = [...uniqueAttendance].sort((a, b) => {
      if (a.pr_employee_id !== b.pr_employee_id) {
        return a.pr_employee_id - b.pr_employee_id;
      }
      return new Date(a.date).getTime() - new Date(b.date).getTime();
    });

    const dataRows = sortedAttendance.map((row) => {
      const isLate = row.pr_is_late === 1 || Boolean(row.attendanceDetail && /\[LATE(?:\s|\])/i.test(String(row.attendanceDetail)));
      const isEarlyExit = row.pr_is_early_exit === 1 || Boolean(row.attendanceDetail && /\[EARLY EXIT(?:\s|\])/i.test(String(row.attendanceDetail)));

      const resolved = resolveShiftTimes(row.punchRecords, row.checkIn, row.checkOut, isNightShiftRecord(row));
      const inTime = resolved.inTime !== '-' ? resolved.inTime : row.checkIn;
      const outTime = resolved.outTime !== '-' ? resolved.outTime : row.checkOut;
      const hasIn = Boolean(inTime && inTime !== '-' && inTime !== '00:00:00');
      const hasOut = Boolean(outTime && outTime !== '-' && outTime !== '00:00:00' && outTime !== inTime);

      const rawStUpper = String(row.status || '').toUpperCase().trim();
      const hasPenaltyDemotion = hasAttendancePenaltyDemotion(row);

      let effStatus = row.status;
      if (hasPenaltyDemotion) {
        effStatus = rawStUpper;
      } else if (hasIn && hasOut && !['HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'LEAVE', 'OD', 'ON_DUTY'].includes(rawStUpper)) {
        const fullTarget = parseFloat(row.pr_full_day_hours) || 0;
        const workedH = parseFloat(row.workHours) || 0;
        if (fullTarget > 0) {
          if (workedH >= fullTarget) {
            effStatus = 'PRESENT';
          } else if (workedH >= fullTarget * 0.5) {
            effStatus = 'HALF_DAY';
          } else {
            effStatus = 'ABSENT';
          }
        }
      }

      const lateOccVal = parsePersistedOccurrenceCount(row.pr_late_occurrence_count);
      const earlyOccVal = parsePersistedOccurrenceCount(row.pr_early_exit_occurrence_count);
      const penaltyDaysVal = Number(row.pr_penalty_days || 0);

      // Format Attendance Detail similarly to UI combining detail and shift info
      let detailText = row.attendanceDetail || '-';
      if (row.shiftStart && row.shiftEnd) {
        detailText += ` (Shift: ${formatTime(String(row.shiftStart))} - ${formatTime(String(row.shiftEnd))})`;
      }

      return {
        'ID': row.pr_attendance_id,
        'Employee ID': getDisplayEmployeeId(row),
        'Employee': getEmployeeDisplayName(row, `Emp #${getDisplayEmployeeId(row)}`),
        'Company ID': row.pr_company_id || '-',
        'Date': new Date(row.date).toLocaleDateString('en-US', {
          weekday: 'short', month: 'short', day: 'numeric', year: 'numeric'
        }),
        'Check In': formatTime(inTime),
        'Check Out': formatTime(outTime),
        'Punch Records': formatPunchRecords(row.punchRecords),
        'Work Hours': formatDecimalHours(row.workHours),
        'Full Day Hours': row.pr_full_day_hours || '-',
        'OT Hours': (() => {
          if (row.pr_ot_applicable !== undefined && row.pr_ot_applicable !== null && row.pr_ot_applicable !== 'YES') {
            return 'Not Assigned';
          }
          const hasIn = Boolean(row.checkIn && row.checkIn !== '-' && row.checkIn !== '00:00:00');
          const hasOut = Boolean(row.checkOut && row.checkOut !== '-' && row.checkOut !== '00:00:00' && row.checkOut !== row.checkIn);
          if (!hasIn || !hasOut || String(row.status || '').toUpperCase().includes('MISSED')) return '-';
          const otH = computeRowOtHours(row, parseFloat(row.workHours) || 0, effStatus);
          return otH > 0 ? formatDecimalHours(otH) : '-';
        })(),
        'Status': (effStatus || row.status || 'ABSENT').replace('_', ' '),
        'Late Count': lateOccVal !== null ? lateOccVal : '-',
        'Early Exit Count': earlyOccVal !== null ? earlyOccVal : '-',
        'Penalty Days': penaltyDaysVal > 0 ? penaltyDaysVal.toFixed(2) : 0,
        'Attendance Detail': detailText
      };
    });

    const ws = XLSX.utils.json_to_sheet(dataRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Attendance Records");

    XLSX.writeFile(wb, `Attendance_Complete_${startDate}_to_${endDate}.xlsx`);
  };

  if (!hasPermission('ATTENDANCE', 'view') && !hasPermission('ATTENDANCE_RECORDS', 'view')) {
    return (
      <div className="min-h-screen bg-white p-4 md:p-8 flex items-center justify-center">
        <div className="max-w-md w-full text-center">
          <div className="bg-red-50 p-8 rounded-3xl border border-red-100 shadow-sm">
            <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
              <svg className="w-8 h-8 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
              </svg>
            </div>
            <h2 className="text-2xl font-bold text-gray-900 mb-2">Access Denied</h2>
            <p className="text-gray-600">You don't have permission to view Attendance Reports.</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full">

      <div className="space-y-4">
        {/* Header Action Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-4 rounded-xl border border-gray-200 shadow-2xs">
          <div>
            <div className="flex items-center gap-2.5">
              <h2 className="text-lg font-bold text-gray-900 tracking-tight">Attendance Reports</h2>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-blue-50 text-blue-700 border border-blue-200 shadow-2xs">
                {displayedRows.length} Records
              </span>
            </div>
            <p className="text-gray-500 text-xs mt-1">
              {viewMode === 'date-wise' && uniqueDates.length > 0 ? (
                <>
                  Date: <span className="font-semibold text-blue-600">{formatDisplayDate(currentDateStr)}</span> (Day {safeDateIndex + 1} of {uniqueDates.length} • {attendance.length} total in range)
                </>
              ) : (
                <>Showing <span className="font-semibold text-gray-700">{attendance.length}</span> record{attendance.length !== 1 ? 's' : ''} in range</>
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {hasPermission('ATTENDANCE', 'create') && (
              <Link
                href="/import?module=attendance"
                className="h-9 px-3.5 border border-blue-600 text-blue-700 rounded-lg text-xs font-bold hover:bg-blue-50 transition-colors flex items-center gap-1.5 shadow-2xs"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                </svg>
                <span>New Import</span>
              </Link>
            )}
            <button
              onClick={handleApplyFilters}
              className="h-9 px-3.5 border border-gray-300 text-gray-700 bg-white rounded-lg text-xs font-bold hover:bg-gray-50 hover:text-gray-900 transition-colors flex items-center gap-1.5 shadow-2xs"
            >
              <svg className="w-3.5 h-3.5 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
              <span>Refresh</span>
            </button>
            <button
              onClick={handleDownloadExcel}
              className="h-9 px-3.5 bg-emerald-600 text-white rounded-lg text-xs font-bold hover:bg-emerald-700 transition-colors flex items-center gap-1.5 shadow-2xs"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
              <span>Excel</span>
            </button>
            <button
              onClick={handleDownloadPDF}
              className="h-9 px-3.5 bg-blue-600 text-white rounded-lg text-xs font-bold hover:bg-blue-700 transition-colors flex items-center gap-1.5 shadow-2xs"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4-4m0 0L8 8m4-4v12" />
              </svg>
              <span>PDF</span>
            </button>
            {hasPermission('ATTENDANCE', 'delete') && (
              <button
                onClick={() => setShowDeleteModal(true)}
                disabled={!selectedCompanyId}
                className="h-9 px-3.5 bg-rose-600 text-white rounded-lg text-xs font-bold hover:bg-rose-700 transition-colors flex items-center gap-1.5 shadow-2xs disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                </svg>
                <span>Delete</span>
              </button>
            )}
          </div>
        </div>

        {/* Filters Section */}
        <div className="bg-white p-4 border border-gray-200 rounded-xl shadow-2xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-end">
            {/* Department Filter */}
            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1.5">Department</label>
              <select
                value={selectedDepartmentId}
                onChange={(e) => {
                  setSelectedDepartmentId(e.target.value);
                  setSelectedSubdepartmentId('');
                  setSelectedDesignationId('');
                  setSelectedEmployeeId('');
                  setEmployeeSearchTerm('');
                }}
                disabled={!selectedCompanyId}
                className="w-full h-10 px-3.5 bg-white border border-gray-300 rounded-lg text-xs md:text-sm text-gray-800 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 outline-none transition-all shadow-2xs disabled:bg-gray-50 disabled:text-gray-400 disabled:cursor-not-allowed"
              >
                <option value="">All Departments</option>
                {departments.map((dept) => (
                  <option key={dept.pr_department_id} value={dept.pr_department_id}>
                    {dept.pr_department_name}
                  </option>
                ))}
              </select>
            </div>

            {/* Sub Department Filter */}
            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1.5">Sub Department</label>
              <select
                value={selectedSubdepartmentId}
                onChange={(e) => {
                  setSelectedSubdepartmentId(e.target.value);
                  setSelectedEmployeeId('');
                  setEmployeeSearchTerm('');
                }}
                disabled={!selectedDepartmentId}
                className="w-full h-10 px-3.5 bg-white border border-gray-300 rounded-lg text-xs md:text-sm text-gray-800 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 outline-none transition-all shadow-2xs disabled:bg-gray-50 disabled:text-gray-400 disabled:cursor-not-allowed"
              >
                <option value="">All Sub-Departments</option>
                {subdepartments.map((sub) => (
                  <option key={sub.pr_subcategory_id} value={sub.pr_subcategory_id}>
                    {sub.pr_subcategory_name}
                  </option>
                ))}
              </select>
            </div>

            {/* Designation Filter */}
            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1.5">Designation</label>
              <select
                value={selectedDesignationId}
                onChange={(e) => {
                  setSelectedDesignationId(e.target.value);
                  setSelectedEmployeeId('');
                  setEmployeeSearchTerm('');
                }}
                disabled={!selectedDepartmentId}
                className="w-full h-10 px-3.5 bg-white border border-gray-300 rounded-lg text-xs md:text-sm text-gray-800 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 outline-none transition-all shadow-2xs disabled:bg-gray-50 disabled:text-gray-400 disabled:cursor-not-allowed"
              >
                <option value="">All Designations</option>
                {designations.map((desig) => (
                  <option key={desig.pr_designation_id} value={desig.pr_designation_id}>
                    {desig.pr_designation_name}
                  </option>
                ))}
              </select>
            </div>

            {/* Employee Filter - Searchable Dropdown */}
            <div className="relative employee-dropdown-container">
              <label className="block text-xs font-semibold text-gray-700 mb-1.5">Employee</label>
              <div className="relative">
                <input
                  type="text"
                  placeholder={selectedCompanyId ? "Search by name or ID..." : "Select company first"}
                  value={selectedEmployee ? `${getEmployeeDisplayName(selectedEmployee)} (ID: ${selectedEmployee.pr_employee_id})` : employeeSearchTerm}
                  onChange={(e) => {
                    setEmployeeSearchTerm(e.target.value);
                    setIsEmployeeDropdownOpen(true);
                    if (!e.target.value) {
                      setSelectedEmployeeId('');
                    }
                  }}
                  onFocus={() => {
                    if (selectedCompanyId) {
                      setIsEmployeeDropdownOpen(true);
                    }
                  }}
                  disabled={!selectedCompanyId}
                  className="w-full h-10 px-3.5 pr-10 bg-white border border-gray-300 rounded-lg text-xs md:text-sm text-gray-800 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 outline-none transition-all shadow-2xs disabled:bg-gray-50 disabled:text-gray-400 disabled:cursor-not-allowed"
                />
                <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none">
                  <svg className="w-4 h-4 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                  </svg>
                </div>
                {selectedEmployeeId && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedEmployeeId('');
                      setEmployeeSearchTerm('');
                      setIsEmployeeDropdownOpen(false);
                      fetchAttendance('');
                    }}
                    className="absolute right-8 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 p-0.5 rounded-full hover:bg-gray-100"
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                )}
              </div>

              {isEmployeeDropdownOpen && selectedCompanyId && (
                <div className="absolute z-50 w-full mt-1.5 bg-white border border-gray-200 rounded-xl shadow-xl max-h-60 overflow-auto">
                  <div className="p-1.5">
                    <button
                      type="button"
                      onClick={() => handleEmployeeSelect('')}
                      className={`w-full text-left px-3 py-2 rounded-lg hover:bg-gray-50 transition-colors ${!selectedEmployeeId ? 'bg-blue-50 text-blue-700 font-bold' : 'text-gray-700'}`}
                    >
                      <span className="text-xs font-semibold">All Employees</span>
                    </button>
                  </div>
                  <div className="border-t border-gray-100 p-1">
                    {filteredEmployees.map((emp) => (
                      <button
                        key={emp.pr_employee_id || emp.id}
                        type="button"
                        onClick={() => handleEmployeeSelect(String(emp.pr_employee_id))}
                        className={`w-full text-left px-2.5 py-2 rounded-lg hover:bg-gray-50 transition-colors ${String(emp.pr_employee_id) === selectedEmployeeId ? 'bg-blue-50 text-blue-700 font-bold' : 'text-gray-700'}`}
                      >
                        <div className="flex items-center gap-2">
                          <div className="w-7 h-7 bg-blue-100 rounded-full flex items-center justify-center flex-shrink-0">
                            <span className="text-xs font-bold text-blue-700">
                              {emp.pr_first_name?.[0] || 'E'}
                            </span>
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-xs font-bold truncate">
                              {getEmployeeDisplayName(emp)}
                            </p>
                            <p className="text-[11px] text-gray-500 truncate">
                              ID: {emp.pr_employee_id}
                            </p>
                          </div>
                        </div>
                      </button>
                    ))}
                    {filteredEmployees.length === 0 && (
                      <div className="p-3 text-center text-xs text-gray-500">
                        No employees found
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Status Filter */}
            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1.5">Status</label>
              <select
                value={selectedStatus}
                onChange={(e) => setSelectedStatus(e.target.value)}
                className="w-full h-10 px-3.5 bg-white border border-gray-300 rounded-lg text-xs md:text-sm text-gray-800 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 outline-none transition-all shadow-2xs"
              >
                <option value="">All Status</option>
                <option value="PRESENT">Present</option>
                <option value="ABSENT">Absent</option>
                <option value="HALF_DAY">Half Day</option>
                <option value="LEAVE">Leave</option>
                <option value="HOLIDAY">Holiday</option>
                <option value="WEEK_OFF">Week Off</option>
                <option value="OD">On Duty</option>
              </select>
            </div>

            {/* Start Date Filter */}
            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1.5">From Date</label>
              <input
                type="date"
                min="1900-01-01"
                max="9999-12-31"
                value={startDate}
                onChange={(e) => handleStartDateChange(e.target.value)}
                onInput={(e: React.FormEvent<HTMLInputElement>) => {
                  const target = e.currentTarget;
                  if (target.value) {
                    const sanitized = sanitizeDateTo4DigitYear(target.value);
                    if (sanitized !== target.value) {
                      target.value = sanitized;
                      handleStartDateChange(sanitized);
                    }
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleApplyFilters();
                  }
                }}
                className="w-full h-10 px-3.5 bg-white border border-gray-300 rounded-lg text-xs md:text-sm text-gray-800 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 outline-none transition-all shadow-2xs"
              />
            </div>

            {/* End Date Filter */}
            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1.5">To Date</label>
              <input
                type="date"
                min="1900-01-01"
                max="9999-12-31"
                value={endDate}
                onChange={(e) => handleEndDateChange(e.target.value)}
                onInput={(e: React.FormEvent<HTMLInputElement>) => {
                  const target = e.currentTarget;
                  if (target.value) {
                    const sanitized = sanitizeDateTo4DigitYear(target.value);
                    if (sanitized !== target.value) {
                      target.value = sanitized;
                      handleEndDateChange(sanitized);
                    }
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleApplyFilters();
                  }
                }}
                className="w-full h-10 px-3.5 bg-white border border-gray-300 rounded-lg text-xs md:text-sm text-gray-800 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 outline-none transition-all shadow-2xs"
              />
            </div>

            {/* Action Buttons */}
            <div>
              <label className="block text-xs font-semibold text-transparent mb-1.5 select-none hidden sm:block">&nbsp;</label>
              <div className="flex items-center gap-2 h-10">
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="h-10 px-4 text-xs font-bold text-gray-700 hover:text-gray-900 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors flex items-center justify-center gap-1.5 flex-1 shadow-2xs"
                >
                  Reset
                </button>
                <button
                  type="button"
                  onClick={handleApplyFilters}
                  disabled={loadingAttendance || !selectedCompanyId || !startDate || !endDate}
                  className="h-10 px-5 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-all shadow-2xs hover:shadow-xs disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 flex-[1.6]"
                >
                  {loadingAttendance ? (
                    <svg className="animate-spin h-3.5 w-3.5 text-white" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                    </svg>
                  ) : (
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                    </svg>
                  )}
                  <span>Apply Filters</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Stats Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7 gap-3">
          <div className="bg-white border border-gray-200/90 rounded-xl p-3.5 shadow-2xs hover:shadow-xs transition-shadow flex items-center justify-between min-h-[88px]">
            <div>
              <p className="text-[11px] font-bold text-gray-500 uppercase tracking-wider">Total Records</p>
              <p className="text-2xl font-extrabold text-gray-900 mt-1">{summaryStats.total}</p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center flex-shrink-0 shadow-2xs">
              <svg className="w-5 h-5 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
              </svg>
            </div>
          </div>

          <div className="bg-white border border-gray-200/90 rounded-xl p-3.5 shadow-2xs hover:shadow-xs transition-shadow flex items-center justify-between min-h-[88px]">
            <div>
              <p className="text-[11px] font-bold text-gray-500 uppercase tracking-wider">Present</p>
              <p className="text-2xl font-extrabold text-emerald-600 mt-1">
                {summaryStats.present}
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center flex-shrink-0 shadow-2xs">
              <svg className="w-5 h-5 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
          </div>

          <div className="bg-white border border-gray-200/90 rounded-xl p-3.5 shadow-2xs hover:shadow-xs transition-shadow flex items-center justify-between min-h-[88px]">
            <div>
              <p className="text-[11px] font-bold text-gray-500 uppercase tracking-wider">Absent</p>
              <p className="text-2xl font-extrabold text-rose-600 mt-1">
                {summaryStats.absent}
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center flex-shrink-0 shadow-2xs">
              <svg className="w-5 h-5 text-rose-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
          </div>

          <div className="bg-white border border-gray-200/90 rounded-xl p-3.5 shadow-2xs hover:shadow-xs transition-shadow flex items-center justify-between min-h-[88px]">
            <div>
              <p className="text-[11px] font-bold text-gray-500 uppercase tracking-wider">Half Days</p>
              <p className="text-2xl font-extrabold text-amber-600 mt-1">
                {summaryStats.halfDay}
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center flex-shrink-0 shadow-2xs">
              <svg className="w-5 h-5 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
          </div>

          <div className="bg-white border border-gray-200/90 rounded-xl p-3.5 shadow-2xs hover:shadow-xs transition-shadow flex items-center justify-between min-h-[88px]">
            <div className="min-w-0 pr-1">
              <p className="text-[11px] font-bold text-gray-500 uppercase tracking-wider truncate">Holidays & WO</p>
              <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                <span className="text-2xl font-extrabold text-purple-700">
                  {(summaryStats.holiday || 0) + (summaryStats.weekOff || 0)}
                </span>
                <span className="text-[10px] font-bold text-purple-700 bg-purple-50 px-1.5 py-0.5 rounded-md border border-purple-200 whitespace-nowrap">
                  {summaryStats.holiday || 0}H + {summaryStats.weekOff || 0}W
                </span>
              </div>
            </div>
            <div className="w-10 h-10 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center flex-shrink-0 shadow-2xs">
              <svg className="w-5 h-5 text-purple-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
            </div>
          </div>

          <div className="bg-white border border-gray-200/90 rounded-xl p-3.5 shadow-2xs hover:shadow-xs transition-shadow flex items-center justify-between min-h-[88px]">
            <div>
              <p className="text-[11px] font-bold text-gray-500 uppercase tracking-wider">Total OT Hours</p>
              <p className="text-2xl font-extrabold text-teal-600 mt-1">
                {otSummaryStats.formattedHM}
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-teal-50 text-teal-600 flex items-center justify-center flex-shrink-0 shadow-2xs">
              <svg className="w-5 h-5 text-teal-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
          </div>

          <div className="bg-white border border-gray-200/90 rounded-xl p-3.5 shadow-2xs hover:shadow-xs transition-shadow flex items-center justify-between min-h-[88px]">
            <div>
              <p className="text-[11px] font-bold text-gray-500 uppercase tracking-wider">Total Punches</p>
              <p className="text-2xl font-extrabold text-blue-700 mt-1">
                {displayAttendance.reduce((acc: number, a: any) => acc + parsePunchRecords(a.punchRecords, a.checkIn, a.checkOut).count, 0)}
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center flex-shrink-0 shadow-2xs">
              <svg className="w-5 h-5 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v1m6 11h2m-6 0h-2v4m0-11v3m0 0h.01M12 12h4.01M16 20h4M4 12h4m12 0h.01M5 8h2a1 1 0 001-1V5a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1zm12 0h2a1 1 0 001-1V5a1 1 0 00-1-1h-2a1 1 0 00-1 1v2a1 1 0 001 1zM5 20h2a1 1 0 001-1v-2a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1z" />
              </svg>
            </div>
          </div>
        </div>

        {/* Floating Normal Horizontal Scrollbar Docked to Screen Bottom */}
        {bottomBarInfo.visible && (
          <div
            style={{
              position: 'fixed',
              bottom: '8px',
              left: `${bottomBarInfo.left}px`,
              width: `${bottomBarInfo.width}px`,
              zIndex: 40,
            }}
            className="transition-all duration-150 select-none animate-in fade-in slide-in-from-bottom-2"
          >
            <div className="bg-white/95 backdrop-blur-md border border-gray-300 shadow-[0_-4px_22px_-4px_rgba(0,0,0,0.18),0_8px_16px_-4px_rgba(0,0,0,0.08)] rounded-lg px-3 py-1 flex items-center text-xs shadow-[0_-2px_14px_rgba(0,0,0,0.12)]">
              {/* Normal Standard Horizontal Scrollbar */}
              <div
                ref={bottomScrollRef}
                onScroll={handleBottomScroll}
                className="w-full overflow-x-auto scrollbar-thin [&::-webkit-scrollbar]:h-2.5 [&::-webkit-scrollbar-track]:bg-gray-100 [&::-webkit-scrollbar-thumb]:bg-blue-500 hover:[&::-webkit-scrollbar-thumb]:bg-blue-600 [&::-webkit-scrollbar-thumb]:rounded-full cursor-pointer py-1"
                title="Drag to scroll columns horizontally"
              >
                <div style={{ width: `${bottomBarInfo.scrollWidth}px`, height: '1px' }} />
              </div>
            </div>
          </div>
        )}

        {/* Proper Table View Container with Integrated Controls */}
        <div className="bg-white border border-gray-300 rounded-xl shadow-xs overflow-hidden">
          {loadingAttendance ? (
            <div className="p-12 text-center">
              <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
              <p className="mt-4 text-gray-600 font-medium">Loading attendance records...</p>
            </div>
          ) : (
            <>
              {/* Integrated Date Navigation & View Mode Toolbar */}
              {uniqueDates.length > 0 && (
                <div className="px-3 md:px-4 py-2.5 bg-[#f8fafc] border-b border-gray-300 flex flex-col lg:flex-row items-center justify-between gap-2.5">
                  {/* Left: View Mode Toggle */}
                  <div className="flex items-center gap-2.5 w-full lg:w-auto justify-between lg:justify-start">
                    <div className="inline-flex rounded-lg border border-gray-300 bg-white p-0.5 shadow-2xs">
                      <button
                        type="button"
                        onClick={() => setViewMode('date-wise')}
                        className={`px-2.5 py-1 text-xs font-bold rounded-md transition-all flex items-center gap-1 ${viewMode === 'date-wise'
                          ? 'bg-blue-600 text-white shadow-xs'
                          : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100'
                          }`}
                      >
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                        </svg>
                        <span>Date-Wise (1 Day / Page)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewMode('all')}
                        className={`px-2.5 py-1 text-xs font-bold rounded-md transition-all flex items-center gap-1 ${viewMode === 'all'
                          ? 'bg-blue-600 text-white shadow-xs'
                          : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100'
                          }`}
                      >
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 10h16M4 14h16M4 18h16" />
                        </svg>
                        <span>All Days View</span>
                      </button>
                    </div>

                    <span className="text-[11px] font-semibold text-gray-500">
                      {uniqueDates.length} Days ({finalRows.length} total)
                    </span>
                  </div>

                  {/* Center & Right: Date Controls */}
                  {viewMode === 'date-wise' && (
                    <div className="flex flex-wrap items-center gap-1.5 justify-center lg:justify-end w-full lg:w-auto">
                      <button
                        type="button"
                        onClick={() => setCurrentDateIndex(0)}
                        disabled={safeDateIndex === 0}
                        title="First Day"
                        className="px-2 py-1 border border-gray-300 bg-white rounded-md text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-30 disabled:cursor-not-allowed transition-all shadow-2xs"
                      >
                        ⏮ First
                      </button>

                      <button
                        type="button"
                        onClick={() => setCurrentDateIndex(prev => Math.max(0, prev - 1))}
                        disabled={safeDateIndex === 0}
                        className="px-2.5 py-1 border border-gray-300 bg-white rounded-md text-xs font-bold text-gray-700 hover:bg-gray-50 disabled:opacity-30 disabled:cursor-not-allowed transition-all shadow-2xs flex items-center gap-1"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                        <span>Prev</span>
                      </button>

                      <div className="px-3 py-1 bg-blue-600 text-white rounded-md flex items-center gap-1.5 shadow-xs">
                        <svg className="w-3.5 h-3.5 text-blue-200 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                        </svg>
                        <span className="text-xs font-extrabold">{formatFullDateWithDay(currentDateStr)}</span>
                      </div>

                      <button
                        type="button"
                        onClick={() => setCurrentDateIndex(prev => Math.min(uniqueDates.length - 1, prev + 1))}
                        disabled={safeDateIndex >= uniqueDates.length - 1}
                        className="px-2.5 py-1 border border-gray-300 bg-white rounded-md text-xs font-bold text-gray-700 hover:bg-gray-50 disabled:opacity-30 disabled:cursor-not-allowed transition-all shadow-2xs flex items-center gap-1"
                      >
                        <span>Next</span>
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() => setCurrentDateIndex(uniqueDates.length - 1)}
                        disabled={safeDateIndex >= uniqueDates.length - 1}
                        title="Last Day"
                        className="px-2 py-1 border border-gray-300 bg-white rounded-md text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-30 disabled:cursor-not-allowed transition-all shadow-2xs"
                      >
                        Last ⏭
                      </button>

                      <div className="flex items-center gap-1 pl-1">
                        <label className="text-[11px] font-semibold text-gray-500">Jump:</label>
                        <select
                          value={currentDateStr}
                          onChange={(e) => {
                            const idx = uniqueDates.indexOf(e.target.value);
                            if (idx !== -1) setCurrentDateIndex(idx);
                          }}
                          className="px-2 py-1 bg-white border border-gray-300 rounded-md text-xs font-semibold text-gray-800 focus:ring-2 focus:ring-blue-500 outline-none cursor-pointer shadow-2xs"
                        >
                          {uniqueDates.map((d, idx) => (
                            <option key={d} value={d}>
                              Day {idx + 1}: {formatDisplayDate(d)}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}
                </div>
              )}
              {/* Top Table Indicator Bar with Separated Left & Right Scroll Guidance */}
              <div className="flex flex-wrap items-center justify-between px-3 md:px-4 py-2 bg-gradient-to-r from-blue-50/80 via-white to-blue-50/50 border-b border-gray-300 text-xs gap-2 min-h-[44px]">

                {/* LEFT SIDE: Left Scroll Controls & Table Title */}
                <div className="flex items-center gap-2 flex-wrap">
                  {/* Left Scroll Button: ONLY on the LEFT side, visible when scrolled right */}
                  {canScrollRecordsLeft && (
                    <button
                      type="button"
                      onClick={scrollRecordsLeft}
                      className="px-2.5 py-1 rounded-lg font-bold flex items-center gap-1.5 text-[11px] bg-blue-600 hover:bg-blue-700 text-white shadow-sm cursor-pointer active:scale-95 transition-all ring-1 ring-blue-400"
                      title="Scroll left back to employee details"
                    >
                      <ChevronLeft className="w-3.5 h-3.5 stroke-[3]" />
                      <span>Scroll Left</span>
                    </button>
                  )}

                  {/* Left Guidance Badge: ONLY on the LEFT side, visible when at the end of the columns */}
                  {canScrollRecordsLeft && !canScrollRecordsRight && (
                    <span className="bg-blue-600 text-white font-bold px-2.5 py-0.5 rounded-full flex items-center gap-1.5 text-[11px] shadow-xs ring-1 ring-blue-400">
                      <ChevronLeft className="w-3.5 h-3.5 stroke-[3] text-white" />
                      <span>Viewing 2nd Half (Work & OT)</span>
                    </span>
                  )}

                  <span className="font-bold text-gray-900">Attendance Reports</span>
                  <span className="text-gray-400">•</span>
                  <span className="text-gray-600 font-medium">{displayedRows.length} records found</span>
                  <span className="text-gray-400">•</span>
                  <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-700 font-bold text-[11px] border border-blue-200">
                    21 Columns
                  </span>
                </div>

                {/* RIGHT SIDE: Table Horizontal Scroll Controls (Left, Quick Halves, and Right) */}
                <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
                  {canScrollRecordsLeft && (
                    <button
                      type="button"
                      onClick={scrollRecordsLeft}
                      className="px-2.5 py-1 rounded-lg font-bold flex items-center gap-1 text-[11px] bg-blue-600 hover:bg-blue-700 text-white shadow-sm cursor-pointer active:scale-95 transition-all ring-1 ring-blue-400"
                      title="Scroll left to view earlier columns"
                    >
                      <ChevronLeft className="w-3.5 h-3.5 stroke-[3]" />
                      <span>Scroll Left</span>
                    </button>
                  )}

                  {canScrollRecordsRight && (
                    <button
                      type="button"
                      onClick={scrollRecordsRight}
                      className="px-2.5 py-1 rounded-lg font-bold flex items-center gap-1 text-[11px] bg-blue-600 hover:bg-blue-700 text-white shadow-sm cursor-pointer active:scale-95 transition-all ring-1 ring-blue-400"
                      title="Scroll right to view more columns"
                    >
                      <span>Scroll Right</span>
                      <ChevronRight className="w-3.5 h-3.5 stroke-[3]" />
                    </button>
                  )}
                </div>
              </div>
              {/* Relative Viewport for Table */}
              <div className="relative">
                {/* Scrollable Table View */}
                <div
                  ref={recordsTableScrollRef}
                  onScroll={handleTableScroll}
                  className="overflow-x-auto scrollbar-none [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
                  style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
                >
                  <table className="w-full text-left border-collapse border border-gray-300">
                    <thead className="bg-[#eef2f7] border-b border-gray-300">
                      <tr className="divide-x divide-gray-300">
                        {/* S.NO Header: Sticky on the Left */}
                        <th className="px-3 py-2 text-[11px] font-black text-blue-700 uppercase tracking-widest text-center border-r border-gray-300 bg-[#eef2f7] w-16 whitespace-nowrap sticky left-0 z-20 shadow-[4px_0_6px_-2px_rgba(0,0,0,0.06)]">
                          <span>S.NO</span>
                        </th>
                        <th className="px-3 py-2 text-[11px] font-black text-blue-700 uppercase tracking-widest text-center border-r border-gray-300 bg-[#eef2f7] w-14 whitespace-nowrap">
                          ID
                        </th>
                        <th className="px-3 py-2 text-[11px] font-black text-blue-700 uppercase tracking-widest border-r border-gray-300 bg-[#eef2f7] min-w-[140px] whitespace-nowrap">
                          NAME
                        </th>
                        <th className="px-3 py-2 text-[11px] font-black text-blue-700 uppercase tracking-widest border-r border-gray-300 bg-[#eef2f7] min-w-[120px] whitespace-nowrap">
                          DATE
                        </th>
                        <th className="px-3 py-2 text-[11px] font-black text-blue-700 uppercase tracking-widest text-center border-r border-gray-300 bg-[#eef2f7] min-w-[90px] whitespace-nowrap">
                          CHECK IN
                        </th>
                        <th className="px-3 py-2 text-[11px] font-black text-blue-700 uppercase tracking-widest text-center border-r border-gray-300 bg-[#eef2f7] min-w-[90px] whitespace-nowrap">
                          CHECK OUT
                        </th>
                        <th className="px-3 py-2 text-[11px] font-black text-blue-700 uppercase tracking-widest border-r border-gray-300 bg-[#eef2f7] min-w-[200px] whitespace-nowrap">
                          PUNCH RECORDS
                        </th>
                        <th className="px-3 py-2 text-[11px] font-black text-blue-700 uppercase tracking-widest text-center border-r border-gray-300 bg-[#eef2f7] min-w-[100px] whitespace-nowrap">
                          WORK HOURS
                        </th>
                        <th className="px-3 py-2 text-[11px] font-black text-blue-700 uppercase tracking-widest text-center border-r border-gray-300 bg-[#eef2f7] min-w-[110px] whitespace-nowrap">
                          FULL DAY HOURS
                        </th>
                        <th className="px-3 py-2 text-[11px] font-black text-blue-700 uppercase tracking-widest text-center border-r border-gray-300 bg-[#eef2f7] min-w-[90px] whitespace-nowrap">
                          OT HOURS
                        </th>
                        <th className="px-3 py-2 text-[11px] font-black text-blue-700 uppercase tracking-widest text-center border-r border-gray-300 bg-[#eef2f7] min-w-[110px] whitespace-nowrap">
                          STATUS
                        </th>
                        <th className="px-3 py-2 text-[11px] font-black text-blue-700 uppercase tracking-widest border-r border-gray-300 bg-[#eef2f7] min-w-[110px] whitespace-nowrap">
                          LEAVE TYPE
                        </th>
                        <th className="px-3 py-2 text-[11px] font-black text-blue-700 uppercase tracking-widest text-center border-r border-gray-300 bg-[#eef2f7] min-w-[90px] whitespace-nowrap">
                          LATE COUNT
                        </th>
                        <th className="px-3 py-2 text-[11px] font-black text-blue-700 uppercase tracking-widest text-center border-r border-gray-300 bg-[#eef2f7] min-w-[110px] whitespace-nowrap">
                          EARLY EXIT COUNT
                        </th>
                        <th className="px-3 py-2 text-[11px] font-black text-blue-700 uppercase tracking-widest text-center border-r border-gray-300 bg-[#eef2f7] min-w-[100px] whitespace-nowrap">
                          PENALTY DAYS
                        </th>
                        <th className="px-3 py-2 text-[11px] font-black text-blue-700 uppercase tracking-widest border-r border-gray-300 bg-[#eef2f7] min-w-[280px] max-w-md whitespace-nowrap">
                          ATTENDANCE DETAIL
                        </th>
                        {/* Sticky ACTIONS Column Header */}
                        <th className="px-3 py-2 text-[11px] font-black uppercase tracking-widest text-center border-r-0 bg-[#eef2f7] min-w-[110px] whitespace-nowrap sticky right-0 shadow-[-4px_0_6px_-2px_rgba(0,0,0,0.06)] z-20">
                          <span className="text-blue-700">ACTIONS</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-300">
                      {displayedRows.length > 0 ? (
                        (() => {
                          const renderRow = (row: any, serialNo: number) => {
                            const { inTime: effCheckIn, outTime: effCheckOut } = extractPunchTimes(row.punchRecords, isNightShiftRecord(row), row.checkIn, row.checkOut);
                            const parsedPunch = parsePunchRecords(row.punchRecords, row.checkIn, row.checkOut, row.date);
                            const { inside: timeInside, outside: timeOutside } = calculateInsideOutsideTime(row.punchRecords, row.checkIn, row.checkOut);

                            // Missed Punch Detection (only check-in or only check-out)
                            // A record can NEVER be a missed punch if both IN and OUT punches are present!
                            const hasInPunch = Boolean(effCheckIn && effCheckIn !== '-' && effCheckIn !== '00:00:00');
                            const hasOutPunch = Boolean(effCheckOut && effCheckOut !== '-' && effCheckOut !== '00:00:00' && effCheckOut !== effCheckIn);
                            const rowDateStr = getRecordDateStr(row.date || row.pr_attendance_date);
                            const todayStr = (() => {
                              const d = new Date();
                              return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                            })();
                            const isPastDate = rowDateStr ? rowDateStr < todayStr : false;
                            const isSingleInToday = Boolean(rowDateStr && rowDateStr >= todayStr) && hasInPunch && !hasOutPunch;
                            const isMissedPunch = !['HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'LEAVE'].includes(row.status) &&
                              (!hasInPunch || !hasOutPunch) && (hasInPunch || hasOutPunch) && !isSingleInToday;

                            // Unified 24-hour rule for both IN-only and OUT-only missed punches
                            const missedElapsed24h = isMissedPunch
                              ? hasMissedPunchElapsed24h(rowDateStr || row.date, hasInPunch ? effCheckIn : effCheckOut, parsedPunch.punches[0]?.time)
                              : false;
                            const missedInfo = isMissedPunch
                              ? getMissedPunchInfo(parsedPunch.punches, hasInPunch, hasOutPunch)
                              : null;

                            let effectiveStatus = row.status;
                            if (isSingleInToday && !['HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'LEAVE', 'OD', 'ON_DUTY'].includes(String(row.status || '').toUpperCase().trim())) {
                              effectiveStatus = 'PRESENT';
                            } else if (isMissedPunch) {
                              effectiveStatus = missedElapsed24h ? 'ABSENT' : (!hasInPunch && hasOutPunch ? 'PENDING' : row.status);
                            }

                            // Work hours: for explicit directional punches, derive strictly from HH:MM sessions (ignore :SS);
                            // on missed-punch rows, force 0 instead of keeping stale DB workHours.
                            const effectiveWorkHours = computeReportEffectiveWorkHours(
                              parsedPunch.punches,
                              row.workHours,
                              effCheckIn,
                              effCheckOut,
                              isMissedPunch
                            );

                            // If employee has BOTH punches (IN and OUT), they are NEVER MISSED PUNCH!
                            // Status is determined strictly based on working hours unless a late/early/permission penalty already demoted it:
                            const statusUpperForRecalc = String(row.status || '').toUpperCase().trim();
                            const hasPenaltyDemotion = hasAttendancePenaltyDemotion(row);
                            if (hasPenaltyDemotion) {
                              effectiveStatus = statusUpperForRecalc;
                            } else if (
                              hasInPunch &&
                              hasOutPunch &&
                              !isMissedPunch &&
                              !['HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'LEAVE', 'OD', 'ON_DUTY'].includes(statusUpperForRecalc) &&
                              !row.leaveName
                            ) {
                              const fullTarget = parseFloat(String(row.pr_full_day_hours ?? selectedComp?.pr_full_day_hours ?? '')) || 0;
                              if (fullTarget > 0) {
                                const workedH = parseFloat(effectiveWorkHours) || 0;
                                const halfTarget = fullTarget / 2;

                                if (workedH >= fullTarget) {
                                  effectiveStatus = 'PRESENT';
                                } else if (workedH >= halfTarget) {
                                  effectiveStatus = 'HALF_DAY';
                                } else {
                                  effectiveStatus = 'ABSENT';
                                }
                              }
                            }

                            return (
                              <tr
                                key={row.pr_attendance_id ? `att-${row.pr_attendance_id}-${row.pr_employee_id || ''}-${row.date || ''}-${serialNo}` : `row-${row.pr_employee_id || ''}-${row.date || ''}-${serialNo}`}
                                className={`transition-colors group divide-x ${
                                  isMissedPunch
                                    ? 'bg-gradient-to-r from-pink-200/90 via-pink-100 to-pink-200/90 hover:from-pink-300/90 hover:via-pink-200 hover:to-pink-300 divide-pink-300 border-b border-pink-300 text-pink-950'
                                    : 'bg-white hover:bg-[#f8f9fa] divide-gray-300 border-b border-gray-300'
                                }`}
                              >
                                {/* S.NO */}
                                <td className={`px-3 py-2 text-center text-xs font-bold border-r border-b sticky left-0 z-10 shadow-[4px_0_6px_-2px_rgba(0,0,0,0.06)] ${
                                  isMissedPunch
                                    ? 'bg-gradient-to-r from-pink-200 to-pink-200 group-hover:from-pink-300 group-hover:to-pink-300 border-pink-300 text-pink-950 border-l-4 border-l-pink-700 font-extrabold'
                                    : 'bg-white group-hover:bg-[#f8f9fa] border-gray-300 text-gray-500'
                                }`}>
                                  {serialNo}
                                </td>

                                {/* ID */}
                                <td className="px-3 py-2 text-center text-xs font-bold text-gray-800 font-mono border-r border-b border-gray-300">
                                  {getDisplayEmployeeId(row)}
                                </td>

                                {/* NAME */}
                                <td className="px-3 py-2 border-r border-b border-gray-300 whitespace-nowrap">
                                  <div className="font-bold text-gray-900 text-xs uppercase tracking-wide">
                                    {getEmployeeDisplayName(row, 'Unnamed Employee')}
                                  </div>
                                </td>

                                {/* DATE */}
                                <td className="px-3 py-2 border-r border-b border-gray-300 whitespace-nowrap">
                                  <div className="text-xs font-semibold text-blue-600 hover:text-blue-800">
                                    {formatDisplayDate(row.date)}
                                  </div>
                                </td>

                                {/* CHECK IN */}
                                <td className={`px-3 py-2 text-center text-xs font-bold font-mono border-r border-b whitespace-nowrap ${isMissedPunch ? 'border-pink-300' : 'border-gray-300'} ${isMissedPunch && !hasInPunch ? 'text-pink-800' : 'text-gray-800'}`}>
                                  {!hasInPunch && isMissedPunch ? (
                                    <span className="px-2 py-0.5 rounded bg-pink-700 text-white text-[10px] font-black shadow-2xs">
                                      {isPastDate ? 'Missed Check-in' : 'Missing Check-in'}
                                    </span>
                                  ) : formatTime(effCheckIn)}
                                </td>

                                {/* CHECK OUT */}
                                <td className={`px-3 py-2 text-center text-xs font-bold font-mono border-r border-b whitespace-nowrap ${isMissedPunch ? 'border-pink-300' : 'border-gray-300'} ${isMissedPunch && !hasOutPunch ? 'text-pink-800' : 'text-gray-800'}`}>
                                  {isMissedPunch && !hasOutPunch ? (
                                    <span className="px-2 py-0.5 rounded bg-pink-700 text-white text-[10px] font-black shadow-2xs" title={isPastDate ? "Missed Check-out (Flagged for Review)" : "Missing Check-out"}>
                                      {isPastDate ? 'Missed Check-out' : 'Missing Check-out'}
                                    </span>
                                  ) : formatTime(effCheckOut)}
                                </td>

                                {/* PUNCH RECORDS */}
                                <td className="px-3 py-2 border-r border-b border-gray-300 text-xs min-w-[200px]">
                                  {parsedPunch.count === 0 ? (
                                    <span className="text-gray-400 font-mono">-</span>
                                  ) : (
                                    <div className="flex flex-col gap-1">
                                      <span className={`inline-flex items-center w-fit px-1.5 py-0.5 rounded text-[11px] font-bold ${
                                        parsedPunch.count > 2
                                          ? 'bg-amber-100 text-amber-900 border border-amber-300'
                                          : 'bg-blue-50 text-blue-700 border border-blue-200'
                                      }`}>
                                        {parsedPunch.count} {parsedPunch.count === 1 ? 'Punch' : 'Punches'} {parsedPunch.count > 2 ? '(Multiple)' : ''}
                                      </span>
                                      {parsedPunch.dateGroups && parsedPunch.dateGroups.length > 0 ? (
                                        <div className="flex flex-col gap-1">
                                          {parsedPunch.dateGroups.map((grp, gIdx) => (
                                            <div key={gIdx} className="flex flex-col gap-0.5">
                                              <span className="text-blue-600 font-bold text-[11px] tracking-wide">
                                                {grp.date}
                                              </span>
                                              <span className="text-[11px] text-gray-700 whitespace-pre-line leading-relaxed">
                                                {grp.lines.join(',\n')}
                                              </span>
                                            </div>
                                          ))}
                                        </div>
                                      ) : (
                                        <span className="text-[11px] text-gray-700 whitespace-pre-line leading-relaxed">
                                          {parsedPunch.formattedText}
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </td>

                                {/* WORK HOURS */}
                                <td className="px-3 py-2 text-center border-r border-b border-gray-300 whitespace-nowrap">
                                  <span className="px-2 py-0.5 rounded font-bold text-gray-900 bg-blue-50 border border-blue-200 text-xs inline-block">
                                    {formatDecimalHours(effectiveWorkHours)}
                                  </span>
                                </td>

                                {/* FULL DAY HOURS */}
                                <td className="px-3 py-2 text-center text-xs font-medium text-gray-700 border-r border-b border-gray-300 whitespace-nowrap">
                                  {row.pr_full_day_hours ? formatDecimalHours(row.pr_full_day_hours) : '8h 0m'}
                                </td>

                                {/* OT HOURS */}
                                {(() => {
                                  if (row.pr_ot_applicable !== undefined && row.pr_ot_applicable !== null && row.pr_ot_applicable !== 'YES') {
                                    return (
                                      <td className="px-3 py-2 text-center border-r border-b border-gray-300 whitespace-nowrap">
                                        <span className="text-[11px] text-gray-400 font-medium italic" title="OT Not Assigned to this Employee">
                                          Not Assigned
                                        </span>
                                      </td>
                                    );
                                  }

                                  if (isMissedPunch || !hasInPunch || !hasOutPunch) {
                                    return (
                                      <td className="px-3 py-2 text-center border-r border-b border-gray-300 whitespace-nowrap">
                                        <span className="text-gray-400 text-xs">-</span>
                                      </td>
                                    );
                                  }

                                  const workedH = parseFloat(effectiveWorkHours) || 0;
                                  const calculatedOt = computeRowOtHours(row, workedH, effectiveStatus);

                                  return (
                                    <td className="px-3 py-2 text-center border-r border-b border-gray-300 whitespace-nowrap">
                                      {calculatedOt > 0 ? (
                                        <span className="text-xs font-bold text-green-700 bg-green-50 px-2 py-0.5 rounded border border-green-200 inline-block">
                                          {formatDecimalHours(calculatedOt)}
                                        </span>
                                      ) : (
                                        <span className="text-gray-400 text-xs">-</span>
                                      )}
                                    </td>
                                  );
                                })()}

                                {/* STATUS */}
                                <td className={`px-3 py-2 text-center border-r border-b whitespace-nowrap ${isMissedPunch && !missedElapsed24h ? 'border-pink-300' : 'border-gray-300'}`}>
                                  {isMissedPunch && missedInfo ? (
                                    missedElapsed24h ? (
                                      <div className="flex flex-col items-center gap-0.5">
                                        <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase inline-block border bg-red-100 text-red-700 border-red-200">
                                          ABSENT
                                        </span>
                                        <span className="text-[10px] font-bold text-pink-700" title={missedInfo.absentReason}>
                                          {missedInfo.absentReason}
                                        </span>
                                      </div>
                                    ) : (
                                      <div className="flex flex-col items-center gap-0.5">
                                        <span className="px-2.5 py-0.5 rounded-full text-[11px] font-black uppercase inline-block border bg-gradient-to-r from-pink-600 via-rose-600 to-pink-700 text-white border-pink-800 shadow-xs">
                                          {missedInfo.pendingLabel}
                                        </span>
                                        {missedInfo.sameTagNote && (
                                          <span className="text-[10px] font-bold text-pink-800">
                                            {missedInfo.sameTagNote}
                                          </span>
                                        )}
                                      </div>
                                    )
                                  ) : (
                                    <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase inline-block border ${effectiveStatus === 'PRESENT'
                                      ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                                      : effectiveStatus === 'ABSENT'
                                        ? 'bg-red-100 text-red-700 border-red-200'
                                        : effectiveStatus === 'HALF_DAY'
                                          ? 'bg-blue-100 text-blue-800 border-blue-200'
                                          : effectiveStatus === 'HOLIDAY'
                                            ? 'bg-indigo-100 text-indigo-800 border-indigo-200'
                                            : effectiveStatus === 'WEEK_OFF' || effectiveStatus === 'WO'
                                              ? 'bg-blue-100 text-blue-800 border-blue-300 font-bold'
                                              : effectiveStatus === 'OD' || effectiveStatus === 'ON_DUTY'
                                                ? 'bg-purple-100 text-purple-800 border-purple-300 font-bold'
                                                : 'bg-amber-100 text-amber-900 border-amber-200'
                                      }`}>
                                      {effectiveStatus === 'WEEK_OFF' || effectiveStatus === 'WO'
                                        ? 'WEEK OFF'
                                        : effectiveStatus === 'OD' || effectiveStatus === 'ON_DUTY'
                                          ? 'ON DUTY'
                                          : effectiveStatus === 'HALF_DAY'
                                             ? formatHalfDayLabel(
                                                 effectiveStatus,
                                                 effCheckIn !== '-' ? effCheckIn : (row.inTime || row.checkIn),
                                                 effCheckOut !== '-' ? effCheckOut : (row.outTime || row.checkOut),
                                                 row.attendanceDetail || row.remarks,
                                                 row.leaveDuration,
                                                 row.shiftStart,
                                                 row.shiftEnd
                                               )
                                             : (effectiveStatus === 'PRESENT' || effectiveStatus === 'ABSENT' || effectiveStatus === 'HOLIDAY')
                                               ? effectiveStatus.replace('_', ' ')
                                               : (effectiveStatus || 'LEAVE')}
                                    </span>
                                  )}
                                </td>

                                {/* LEAVE TYPE */}
                                <td className="px-3 py-2 border-r border-b border-gray-300 whitespace-nowrap text-xs text-gray-700">
                                  {row.leaveName ? (
                                    <span className="font-medium bg-gray-100 px-2 py-0.5 rounded">
                                      {row.leaveName} {row.leaveDuration && row.leaveDuration !== 'Full Day' ? `(${row.leaveDuration})` : ''}
                                    </span>
                                  ) : (
                                    <span className="text-gray-400">-</span>
                                  )}
                                </td>

                                {/* LATE COUNT */}
                                <td className="px-3 py-2 text-center border-r border-b border-gray-300 whitespace-nowrap text-xs">
                                  {row.currentLateCount !== null && row.currentLateCount !== undefined ? (
                                    <span className={`px-1.5 py-0.5 rounded font-semibold ${row.currentLateCount === 0 ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-gray-100 text-gray-700'}`}>
                                      {row.currentLateCount}
                                    </span>
                                  ) : row.pr_late_occurrence_count !== null && row.pr_late_occurrence_count !== undefined && row.pr_late_occurrence_count !== '' ? (
                                    <span className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 font-semibold">
                                      {row.pr_late_occurrence_count}
                                    </span>
                                  ) : (
                                    <span className="text-gray-400">-</span>
                                  )}
                                </td>

                                {/* EARLY EXIT COUNT */}
                                <td className="px-3 py-2 text-center border-r border-b border-gray-300 whitespace-nowrap text-xs">
                                  {row.currentEarlyExitCount !== null && row.currentEarlyExitCount !== undefined ? (
                                    <span className={`px-1.5 py-0.5 rounded font-semibold ${row.currentEarlyExitCount === 0 ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-gray-100 text-gray-700'}`}>
                                      {row.currentEarlyExitCount}
                                    </span>
                                  ) : row.pr_early_exit_occurrence_count !== null && row.pr_early_exit_occurrence_count !== undefined && row.pr_early_exit_occurrence_count !== '' ? (
                                    <span className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 font-semibold">
                                      {row.pr_early_exit_occurrence_count}
                                    </span>
                                  ) : (
                                    <span className="text-gray-400">-</span>
                                  )}
                                </td>

                                {/* PENALTY DAYS */}
                                <td className="px-3 py-2 text-center border-r border-b border-gray-300 whitespace-nowrap text-xs">
                                  {Number(row.penaltyDays ?? row.pr_penalty_days ?? 0) > 0 ? (
                                    <span
                                      title={row.pr_penalty_reason || 'Late/Early Exit Penalty'}
                                      className="px-1.5 py-0.5 rounded bg-red-100 text-red-800 border border-red-200 font-bold"
                                    >
                                      {Number(row.penaltyDays ?? row.pr_penalty_days).toFixed(2)}
                                    </span>
                                  ) : (
                                    <span className="text-gray-500 font-medium">0</span>
                                  )}
                                </td>

                                {/* ATTENDANCE DETAIL */}
                                <td className="px-3 py-2 border-r border-b border-gray-300 text-xs text-gray-700 min-w-[280px] max-w-md whitespace-normal break-words leading-relaxed">
                                  <div className="whitespace-normal break-words leading-relaxed font-normal text-gray-800">
                                    {row.attendanceDetail || '-'}
                                  </div>
                                </td>

                                {/* Sticky ACTIONS */}
                                <td className="px-3 py-2 text-center border-r-0 border-b border-gray-300 whitespace-nowrap sticky right-0 bg-white group-hover:bg-[#f8f9fa] shadow-[-4px_0_6px_-2px_rgba(0,0,0,0.06)] z-10">
                                  <a
                                    href={`/attendance_manual_entry?companyId=${row.pr_company_id || selectedCompanyId || ''}&employeeId=${row.pr_employee_id || row.id || row.pr_business_id || ''}&date=${getRecordDateStr(row.date || row.pr_attendance_date)}`}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-50 hover:bg-blue-100 text-blue-700 hover:text-blue-900 border border-blue-200 font-bold transition-colors text-xs shadow-2xs"
                                  >
                                    <span>Edit</span>
                                    <svg className="w-3 h-3 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
                                    </svg>
                                  </a>
                                </td>
                              </tr>
                            );
                          };

                          let runningSNo = 0;

                          if (!selectedDepartmentId) {
                            const grouped = new Map<string, any[]>();
                            displayedRows.forEach(row => {
                              const emp = employees.find(e => String(e.pr_employee_id) === String(row.pr_employee_id));
                              const deptName = emp?.pr_department_name || 'Unassigned';
                              if (!grouped.has(deptName)) grouped.set(deptName, []);
                              grouped.get(deptName)!.push(row);
                            });

                            const sortedDepts = Array.from(grouped.keys()).sort((a, b) => {
                              if (a === 'Unassigned') return 1;
                              if (b === 'Unassigned') return -1;
                              return a.localeCompare(b);
                            });

                            const finalNodes: React.ReactNode[] = [];
                            sortedDepts.forEach(deptName => {
                              const deptRows = grouped.get(deptName)!;
                              finalNodes.push(
                                <tr key={`dept-${deptName}`} className="bg-[#f0f4f8] border-b border-gray-300">
                                  <td colSpan={18} className="px-3 py-2 text-[12px] font-black text-blue-800 uppercase tracking-wider bg-blue-50/70 border-r border-b border-gray-300 sticky left-0 z-10">
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="flex items-center gap-2 flex-wrap">
                                        <svg className="w-4 h-4 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
                                        </svg>
                                        <span>{deptName}</span>
                                        <span className="ml-1 px-2 py-0.5 rounded-md bg-white border border-blue-200 text-[11px] text-blue-700 font-bold">
                                          {deptRows.length} record{deptRows.length !== 1 ? 's' : ''}
                                        </span>

                                        {/* Left Scroll Button: Affixed inside the department box (Sales, Development, Unassigned) without hiding employee data */}
                                        {canScrollRecordsLeft && (
                                          <button
                                            type="button"
                                            onClick={scrollRecordsLeft}
                                            className="ml-2 px-2.5 py-0.5 rounded-full font-bold flex items-center gap-1 text-[11px] bg-blue-600 hover:bg-blue-700 text-white shadow-xs cursor-pointer active:scale-95 transition-all ring-1 ring-blue-400"
                                            title="Scroll left back to employee details"
                                          >
                                            <ChevronLeft className="w-3.5 h-3.5 stroke-[3]" />
                                            <span>Scroll Left</span>
                                          </button>
                                        )}
                                      </div>

                                      {/* Right Scroll Button inside department box */}
                                      {canScrollRecordsRight && (
                                        <button
                                          type="button"
                                          onClick={scrollRecordsRight}
                                          className="px-2.5 py-0.5 rounded-full font-bold flex items-center gap-1 text-[11px] bg-blue-600 hover:bg-blue-700 text-white shadow-xs cursor-pointer active:scale-95 transition-all ring-1 ring-blue-400 mr-2"
                                          title="Scroll right to view more columns"
                                        >
                                          <span>Scroll Right</span>
                                          <ChevronRight className="w-3.5 h-3.5 stroke-[3]" />
                                        </button>
                                      )}
                                    </div>
                                  </td>
                                </tr>
                              );
                              deptRows.forEach((row) => {
                                runningSNo++;
                                finalNodes.push(renderRow(row, runningSNo));
                              });
                            });
                            return finalNodes;
                          } else {
                            const dept = departments.find(d => String(d.pr_department_id) === String(selectedDepartmentId));
                            const deptName = dept?.pr_department_name || 'Selected Department';
                            const deptNodes: React.ReactNode[] = [];
                            deptNodes.push(
                              <tr key={`dept-${selectedDepartmentId}`} className="bg-[#f0f4f8] border-b border-gray-300">
                                <td colSpan={18} className="px-3 py-2 text-[12px] font-black text-blue-800 uppercase tracking-wider bg-blue-50/70 border-r border-b border-gray-300 sticky left-0 z-10">
                                  <div className="flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <svg className="w-4 h-4 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
                                      </svg>
                                      <span>{deptName}</span>
                                      <span className="ml-1 px-2 py-0.5 rounded-md bg-white border border-blue-200 text-[11px] text-blue-700 font-bold">
                                        {displayedRows.length} record{displayedRows.length !== 1 ? 's' : ''}
                                      </span>
                                      {canScrollRecordsLeft && (
                                        <button
                                          type="button"
                                          onClick={scrollRecordsLeft}
                                          className="ml-2 px-2.5 py-0.5 rounded-full font-bold flex items-center gap-1 text-[11px] bg-blue-600 hover:bg-blue-700 text-white shadow-xs cursor-pointer active:scale-95 transition-all ring-1 ring-blue-400"
                                          title="Scroll left back to employee details"
                                        >
                                          <ChevronLeft className="w-3.5 h-3.5 stroke-[3]" />
                                          <span>Scroll Left</span>
                                        </button>
                                      )}
                                    </div>
                                    {canScrollRecordsRight && (
                                      <button
                                        type="button"
                                        onClick={scrollRecordsRight}
                                        className="px-2.5 py-0.5 rounded-full font-bold flex items-center gap-1 text-[11px] bg-blue-600 hover:bg-blue-700 text-white shadow-xs cursor-pointer active:scale-95 transition-all ring-1 ring-blue-400 mr-2"
                                        title="Scroll right to view more columns"
                                      >
                                        <span>Scroll Right</span>
                                        <ChevronRight className="w-3.5 h-3.5 stroke-[3]" />
                                      </button>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            );
                            displayedRows.forEach((row) => {
                              runningSNo++;
                              deptNodes.push(renderRow(row, runningSNo));
                            });
                            return deptNodes;
                          }
                        })()
                      ) : (
                        <tr>
                          <td colSpan={18} className="px-6 py-12 text-center border-b border-gray-300">
                            <div className="mx-auto max-w-xs">
                              <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-4">
                                <svg className="w-8 h-8 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                </svg>
                              </div>
                              <p className="text-gray-500 font-medium">
                                {viewMode === 'date-wise' && currentDateStr
                                  ? `No attendance records found for ${formatDisplayDate(currentDateStr)}`
                                  : 'No results to show'}
                              </p>
                              <p className="text-gray-400 text-sm mt-1">
                                {viewMode === 'date-wise' && currentDateStr
                                  ? 'Use the date controls above to navigate to other days.'
                                  : 'Set your filters and click Apply Filters to view records.'}
                              </p>
                              <Link
                                href="/import?module=attendance"
                                className="mt-4 inline-block px-4 py-2 text-sm font-medium text-blue-600 hover:text-blue-700"
                              >
                                Import data →
                              </Link>
                            </div>
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Bottom Table Indicator Bar with Left & Right Scroll Controls */}
                {(canScrollRecordsLeft || canScrollRecordsRight) && (
                  <div className="hidden md:flex flex-wrap items-center justify-between px-3 md:px-4 py-2 bg-gradient-to-r from-blue-50/80 via-white to-blue-50/50 border-t border-gray-300 text-xs gap-2 min-h-[40px]">
                    {/* LEFT SIDE: Left Scroll Controls */}
                    <div className="flex items-center gap-2">
                      {canScrollRecordsLeft ? (
                        <button
                          type="button"
                          onClick={scrollRecordsLeft}
                          className="px-2.5 py-1 rounded-lg font-bold flex items-center gap-1.5 text-[11px] bg-blue-600 hover:bg-blue-700 text-white shadow-sm cursor-pointer active:scale-95 transition-all ring-1 ring-blue-400"
                          title="Scroll left back to employee details"
                        >
                          <ChevronLeft className="w-3.5 h-3.5 stroke-[3]" />
                          <span>Scroll Left</span>
                        </button>
                      ) : (
                        <span />
                      )}
                    </div>

                    <div className="text-gray-500 font-medium text-[11px] flex items-center gap-1">
                      <span>Scroll horizontally or use Shift + Mouse Wheel to view all 21 columns</span>
                    </div>

                    {/* RIGHT SIDE: Right Scroll Controls */}
                    <div className="flex items-center gap-2">
                      {canScrollRecordsRight ? (
                        <button
                          type="button"
                          onClick={scrollRecordsRight}
                          className="px-2.5 py-1 rounded-lg font-bold flex items-center gap-1.5 text-[11px] bg-blue-600 hover:bg-blue-700 text-white shadow-sm cursor-pointer active:scale-95 transition-all ring-1 ring-blue-400"
                          title="Scroll right to view more columns"
                        >
                          <span>Scroll Right</span>
                          <ChevronRight className="w-3.5 h-3.5 stroke-[3]" />
                        </button>
                      ) : (
                        <span />
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Mobile Attendance Card List View (< 768px) */}
              <div className="block md:hidden divide-y divide-gray-200 bg-white">
                {displayedRows.length > 0 ? (
                  displayedRows.map((row: any, idx: number) => {
                    const { inTime: mIn, outTime: mOut } = extractPunchTimes(row.punchRecords, isNightShiftRecord(row), row.checkIn, row.checkOut);
                    const mParsedPunch = parsePunchRecords(row.punchRecords, row.checkIn, row.checkOut, row.date);
                    const mHasIn = Boolean(mIn && mIn !== '-' && mIn !== '00:00:00');
                    const mHasOut = Boolean(mOut && mOut !== '-' && mOut !== '00:00:00' && mOut !== mIn);
                    const mDetail = String(row.attendanceDetail || '').toLowerCase();
                    const mRowDateStr = getRecordDateStr(row.date || row.pr_attendance_date);
                    const mTodayStr = (() => {
                      const d = new Date();
                      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                    })();
                    const mIsPast = mRowDateStr ? mRowDateStr < mTodayStr : false;
                    const mIsSingleInToday = Boolean(mRowDateStr && mRowDateStr >= mTodayStr) && mHasIn && !mHasOut;
                    const mIsMissed = !['HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'LEAVE'].includes(row.status) &&
                      (!mHasIn || !mHasOut) && (mHasIn || mHasOut) && !mIsSingleInToday;
                    const mElapsed24h = mIsMissed
                      ? hasMissedPunchElapsed24h(mRowDateStr || row.date, mHasIn ? mIn : mOut, mParsedPunch.punches[0]?.time)
                      : false;
                    const mMissedInfo = mIsMissed
                      ? getMissedPunchInfo(mParsedPunch.punches, mHasIn, mHasOut)
                      : null;
                    let mStatus = row.status;
                    if (mIsSingleInToday && !['HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'LEAVE', 'OD', 'ON_DUTY'].includes(String(row.status || '').toUpperCase().trim())) {
                      mStatus = 'PRESENT';
                    } else if (mIsMissed) {
                      mStatus = mElapsed24h ? 'ABSENT' : (!mHasIn && mHasOut ? 'PENDING' : row.status);
                    }
                    const mWorkHoursVal = computeReportEffectiveWorkHours(
                      mParsedPunch.punches,
                      row.workHours,
                      mIn,
                      mOut,
                      mIsMissed
                    );
                    if (mHasIn && mHasOut && !mIsMissed && !['HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'LEAVE', 'OD', 'ON_DUTY'].includes(String(mStatus || '').toUpperCase().trim()) && !row.leaveName) {
                      const fullTarget = parseFloat(String(row.pr_full_day_hours ?? selectedComp?.pr_full_day_hours ?? '')) || 0;
                      if (fullTarget > 0) {
                        const halfTarget = fullTarget / 2; // company working hours / 2
                        const workedH = parseFloat(String(mWorkHoursVal)) || 0;
                        if (workedH >= fullTarget) {
                          mStatus = 'PRESENT';
                        } else if (workedH >= halfTarget) {
                          mStatus = 'HALF_DAY';
                        } else {
                          // Less than half day (e.g. 10 minutes) -> Strictly ABSENT
                          mStatus = 'ABSENT';
                        }
                      }
                    }
                    return (
                    <div key={`mob-att-${row.pr_attendance_id || idx}-${row.pr_employee_id || ''}-${row.date || ''}`} className={`p-4 space-y-2 transition-colors ${mIsMissed && !mElapsed24h ? 'bg-gradient-to-br from-pink-100 via-pink-50 to-pink-100 border-pink-400 border-l-4 border-l-pink-600 shadow-sm' : 'bg-white hover:bg-gray-50'}`}>
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="text-sm font-bold text-gray-900">
                            {getEmployeeDisplayName(row)}
                          </div>
                          <div className="text-xs text-blue-600 font-semibold">
                            ID: {getDisplayEmployeeId(row)} | {row.date ? formatDisplayDate(row.date) : '-'}
                          </div>
                        </div>
                        {mIsMissed && mMissedInfo ? (
                          mElapsed24h ? (
                            <div className="flex flex-col items-end gap-0.5">
                              <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase border bg-red-100 text-red-700 border-red-200">
                                ABSENT
                              </span>
                              <span className="text-[10px] font-bold text-pink-700">
                                {mMissedInfo.absentReason}
                              </span>
                            </div>
                          ) : (
                            <div className="flex flex-col items-end gap-0.5">
                              <span className="px-2 py-0.5 rounded text-[10px] font-black uppercase border bg-gradient-to-r from-pink-600 via-rose-600 to-pink-700 text-white border-pink-800 shadow-xs">
                                {mMissedInfo.pendingLabel}
                              </span>
                              {mMissedInfo.sameTagNote && (
                                <span className="text-[10px] font-bold text-pink-800">
                                  {mMissedInfo.sameTagNote}
                                </span>
                              )}
                            </div>
                          )
                        ) : (
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase border ${mStatus === 'PRESENT'
                            ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                            : mStatus === 'ABSENT'
                              ? 'bg-red-100 text-red-700 border-red-200'
                              : mStatus === 'HALF_DAY'
                                ? 'bg-blue-100 text-blue-800 border-blue-200'
                                : mStatus === 'HOLIDAY'
                                  ? 'bg-indigo-100 text-indigo-800 border-indigo-200'
                                  : mStatus === 'WEEK_OFF' || mStatus === 'WO'
                                    ? 'bg-blue-100 text-blue-800 border-blue-300 font-bold'
                                    : mStatus === 'OD' || mStatus === 'ON_DUTY'
                                      ? 'bg-purple-100 text-purple-800 border-purple-300 font-bold'
                                      : 'bg-amber-100 text-amber-900 border-amber-200'
                            }`}>
                            {mStatus === 'WEEK_OFF' || mStatus === 'WO'
                            ? 'WEEK OFF'
                            : mStatus === 'HALF_DAY'
                              ? formatHalfDayLabel(
                                  mStatus,
                                  mHasIn ? mIn : (row.inTime || row.checkIn),
                                  mHasOut ? mOut : (row.outTime || row.checkOut),
                                  row.attendanceDetail || row.remarks,
                                  row.leaveDuration,
                                  row.shiftStart,
                                  row.shiftEnd
                                )
                              : mStatus
                                ? mStatus.replace('_', ' ')
                                : 'LEAVE'}
                          </span>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-2 text-xs text-gray-600 bg-gray-50 p-2.5 rounded-lg border border-gray-100">
                        <div>Check In: <span className="font-bold text-gray-900">{mHasIn ? formatTime(mIn) : (mIsMissed && mHasOut ? (mIsPast ? 'Missed Check-in' : 'Missing Check-in') : '-')}</span></div>
                        <div>Check Out: <span className="font-bold text-gray-900">{mHasOut ? formatTime(mOut) : (mIsMissed && mHasIn ? (mIsPast ? 'Missed Check-out' : 'Missing Check-out') : '-')}</span></div>
                        <div>Work Hours: <span className="font-bold text-gray-900">{formatDecimalHours(mWorkHoursVal)}</span></div>
                        <div>OT Hours: <span className="font-bold text-gray-900">{(() => {
                          const mWorkedH = parseFloat(String(mWorkHoursVal)) || 0;
                          const mOt = computeRowOtHours(row, mWorkedH, mIsMissed ? 'MISSED' : mStatus);
                          return mOt > 0 ? formatDecimalHours(mOt) : '-';
                        })()}</span></div>
                      </div>
                      <div className="pt-1 flex items-center justify-end">
                        <a
                          href={`/attendance_manual_entry?companyId=${row.pr_company_id || selectedCompanyId || ''}&employeeId=${row.pr_employee_id || row.id || row.pr_business_id || ''}&date=${getRecordDateStr(row.date || row.pr_attendance_date)}`}
                          className="text-xs font-bold text-blue-600 hover:text-blue-800"
                        >
                          Edit Record →
                        </a>
                      </div>
                    </div>
                  );
                })
                ) : (
                  <div className="p-6 text-center text-gray-500 text-xs">
                    {viewMode === 'date-wise' && currentDateStr
                      ? `No attendance records found for ${formatDisplayDate(currentDateStr)}.`
                      : 'No attendance records found.'}
                  </div>
                )}
              </div>

              {/* Bottom Date Pagination Bar */}
              {viewMode === 'date-wise' && uniqueDates.length > 1 && (
                <div className="p-3 bg-gray-50 border-t border-gray-300 flex flex-col sm:flex-row items-center justify-between gap-2.5">
                  <div className="text-xs text-gray-600 font-medium">
                    Showing <span className="font-bold text-gray-900">{displayedRows.length}</span> employee records for <span className="font-bold text-blue-600">{formatDisplayDate(currentDateStr)}</span> (Day <span className="font-bold">{safeDateIndex + 1}</span> of <span className="font-bold">{uniqueDates.length}</span>)
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap justify-center">
                    <button
                      type="button"
                      onClick={() => setCurrentDateIndex(0)}
                      disabled={safeDateIndex === 0}
                      className="px-2.5 py-1 border border-gray-300 bg-white rounded-md text-xs font-semibold text-gray-700 hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors shadow-2xs"
                    >
                      ⏮ First
                    </button>
                    <button
                      type="button"
                      onClick={() => setCurrentDateIndex(prev => Math.max(0, prev - 1))}
                      disabled={safeDateIndex === 0}
                      className="px-3 py-1 border border-gray-300 bg-white rounded-md text-xs font-bold text-gray-700 hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors shadow-2xs flex items-center gap-1"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>Prev Day</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setCurrentDateIndex(prev => Math.min(uniqueDates.length - 1, prev + 1))}
                      disabled={safeDateIndex >= uniqueDates.length - 1}
                      className="px-3 py-1 border border-gray-300 bg-white rounded-md text-xs font-bold text-gray-700 hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors shadow-2xs flex items-center gap-1"
                    >
                      <span>Next Day</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setCurrentDateIndex(uniqueDates.length - 1)}
                      disabled={safeDateIndex >= uniqueDates.length - 1}
                      className="px-2.5 py-1 border border-gray-300 bg-white rounded-md text-xs font-semibold text-gray-700 hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors shadow-2xs"
                    >
                      Last ⏭
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
      {/* Footer Note */}
      <div className="mt-8 text-center">
        <p className="text-sm text-gray-500">
          Last updated: {new Date().toLocaleDateString('en-US', {
            month: 'long',
            day: 'numeric',
            year: 'numeric'
          })}
        </p>
      </div>
      {/* Delete Confirmation Modal */}
      {showDeleteModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[105]">
          <div className="bg-white rounded-2xl shadow-2xl p-6 max-w-md w-full mx-4">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 bg-red-100 rounded-full">
                <svg className="w-6 h-6 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
                </svg>
              </div>
              <h3 className="text-lg font-bold text-gray-900">Delete Attendance Records</h3>
            </div>
            <div className="mb-4 space-y-2 text-sm text-gray-600">
              <p>This will permanently delete attendance records matching:</p>
              <ul className="list-disc list-inside space-y-1 bg-red-50 rounded-lg p-3 text-red-700">
                <li><strong>Company:</strong> {companies.find(c => String(c.pr_company_id) === selectedCompanyId)?.pr_company_name || 'Selected'}</li>
                {startDate && <li><strong>From:</strong> {startDate}</li>}
                {endDate && <li><strong>To:</strong> {endDate}</li>}
                <li><strong>Employee:</strong> {(() => {
                  if (!selectedEmployeeId) return 'All Employees';
                  const emp = employees.find(e => String(e.pr_employee_id) === selectedEmployeeId);
                  if (!emp) return 'Selected Employee';
                  return getEmployeeDisplayName(emp);
                })()}</li>
              </ul>
              <p className="font-semibold text-red-600">
                ⚠️ {attendance.length} record(s) currently shown will be deleted. This action cannot be undone!
              </p>
            </div>
            <div className="flex justify-end gap-3">
              <button
                onClick={() => setShowDeleteModal(false)}
                className="px-4 py-2.5 border border-gray-300 text-gray-700 rounded-lg font-medium hover:bg-gray-50 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleDeleteAttendance}
                disabled={deleteLoading}
                className="px-4 py-2.5 bg-red-600 text-white rounded-lg font-medium hover:bg-red-700 transition-colors disabled:opacity-50 flex items-center gap-2"
              >
                {deleteLoading ? (
                  <>
                    <svg className="animate-spin w-4 h-4" viewBox="0 0 24 24" fill="none">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                    </svg>
                    Deleting...
                  </>
                ) : 'Yes, Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Multiple Punches Modal */}
      {showMultiplePunchesModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[105] p-4">
          <div className="bg-white rounded-2xl shadow-2xl p-6 max-w-4xl w-full mx-auto flex flex-col max-h-[90vh]">
            <div className="flex items-center justify-between border-b pb-4 mb-4">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-blue-100 rounded-full">
                  <svg className="w-6 h-6 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                </div>
                <div>
                  <h3 className="text-lg font-bold text-gray-900">Biometric Multiple Punch Report</h3>
                  <p className="text-xs text-gray-500">
                    Showing records with &gt; 2 punches for date range {multiplePunchesStartDate} to {multiplePunchesEndDate}
                  </p>
                </div>
              </div>
              <button
                onClick={handleDownloadMultiplePunchesExcel}
                className="px-3 py-1.5 bg-green-600 text-white rounded-lg text-sm font-semibold hover:bg-green-700 transition-colors flex items-center gap-1.5"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
                Export Excel
              </button>
            </div>

            {/* Filters inside modal */}
            <div className="flex flex-col md:flex-row gap-4 mb-4 items-end bg-gray-50 p-4 rounded-xl border border-gray-100">
              <div className="flex-1 w-full">
                <label className="block text-xs font-semibold text-gray-600 uppercase mb-1">Search Records</label>
                <input
                  type="text"
                  placeholder="Search by Employee Name, ID, or Date..."
                  value={multiplePunchesSearch}
                  onChange={(e) => setMultiplePunchesSearch(e.target.value)}
                  className="w-full px-4 py-2 border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white"
                />
              </div>
              <div className="w-full md:w-auto">
                <label className="block text-xs font-semibold text-gray-600 uppercase mb-1">Start Date</label>
                <input
                  type="date"
                  min="1900-01-01"
                  max="9999-12-31"
                  value={multiplePunchesStartDate}
                  onChange={(e) => setMultiplePunchesStartDate(sanitizeDateTo4DigitYear(e.target.value))}
                  onInput={(e: React.FormEvent<HTMLInputElement>) => {
                    const target = e.currentTarget;
                    if (target.value) {
                      const sanitized = sanitizeDateTo4DigitYear(target.value);
                      if (sanitized !== target.value) {
                        target.value = sanitized;
                        setMultiplePunchesStartDate(sanitized);
                      }
                    }
                  }}
                  className="w-full px-3 py-2 border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white"
                />
              </div>
              <div className="w-full md:w-auto">
                <label className="block text-xs font-semibold text-gray-600 uppercase mb-1">End Date</label>
                <input
                  type="date"
                  min="1900-01-01"
                  max="9999-12-31"
                  value={multiplePunchesEndDate}
                  onChange={(e) => setMultiplePunchesEndDate(sanitizeDateTo4DigitYear(e.target.value))}
                  onInput={(e: React.FormEvent<HTMLInputElement>) => {
                    const target = e.currentTarget;
                    if (target.value) {
                      const sanitized = sanitizeDateTo4DigitYear(target.value);
                      if (sanitized !== target.value) {
                        target.value = sanitized;
                        setMultiplePunchesEndDate(sanitized);
                      }
                    }
                  }}
                  className="w-full px-3 py-2 border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white"
                />
              </div>
              <button
                onClick={() => fetchMultiplePunches()}
                className="w-full md:w-auto px-5 py-2 bg-blue-600 text-white rounded-xl text-sm font-semibold hover:bg-blue-700 transition-colors shadow-sm cursor-pointer"
              >
                Apply Filters
              </button>
            </div>

            {/* Scrollable table container */}
            <div className="overflow-y-auto flex-1 border rounded-xl">
              {loadingMultiplePunches ? (
                <div className="flex items-center justify-center p-12">
                  <svg className="animate-spin h-8 w-8 text-blue-600" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                  <span className="ml-3 text-sm text-gray-500 font-medium">Loading report...</span>
                </div>
              ) : filteredMultiplePunches.length === 0 ? (
                <div className="text-center p-12 text-gray-500">
                  No multiple punches found.
                </div>
              ) : (
                <table className="min-w-full divide-y divide-gray-200">
                  <thead className="bg-gray-50 sticky top-0">
                    <tr>
                      <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">Employee ID</th>
                      <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">Name</th>
                      <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">Date</th>
                      <th className="px-6 py-3 text-center text-xs font-semibold text-gray-600 uppercase tracking-wider">Punch Count</th>
                      <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">Punch Times</th>
                    </tr>
                  </thead>
                  <tbody className="bg-white divide-y divide-gray-200">
                    {filteredMultiplePunches.map((row, idx) => (
                      <tr key={idx} className="hover:bg-gray-50 transition-colors">
                        <td className="px-6 py-4 whitespace-nowrap text-sm font-semibold text-gray-900">
                          {row.pr_employee_id}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-700">
                          {getEmployeeDisplayName(row, `Emp #${row.pr_employee_id}`)}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                          {new Date(row.punch_date).toLocaleDateString('en-US', {
                            weekday: 'short', month: 'short', day: 'numeric', year: 'numeric'
                          })}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-center font-bold text-blue-700">
                          <span className="px-2.5 py-0.5 rounded-full bg-blue-50 border border-blue-200 text-xs">
                            {row.punch_count}
                          </span>
                        </td>
                        <td className="px-6 py-4 text-sm leading-normal">
                          <div className="flex flex-wrap gap-1.5">
                            {(() => {
                              const allPunchTimes = row.punches ? row.punches.split(', ') : [];
                              const totalCount = allPunchTimes.length;
                              return allPunchTimes.map((time: string, i: number) => {
                                const match = time.match(/\(([^)]+)\)/);
                                const direction = match ? match[1].toUpperCase() : null;
                                const cleanTime = time.replace(/\([^)]+\)/g, '').replace(/(AM|PM|am|pm)/gi, '').trim();

                                let label = (direction && direction !== '0') ? direction : null;
                                let badgeStyle = 'bg-blue-50 text-blue-700 border-blue-200';

                                if (label === 'I') {
                                  label = 'IN';
                                  badgeStyle = 'bg-blue-50 text-blue-700 border-blue-200';
                                } else if (label === 'O') {
                                  label = 'OUT';
                                  badgeStyle = 'bg-blue-50 text-blue-700 border-blue-200';
                                } else if (label === 'BO') {
                                  label = 'BO';
                                  badgeStyle = 'bg-indigo-50 text-indigo-700 border-indigo-200';
                                } else if (label === 'BI') {
                                  label = 'BI';
                                  badgeStyle = 'bg-indigo-50 text-indigo-700 border-indigo-200';
                                } else if (label === 'BFO') {
                                  label = 'BFO';
                                  badgeStyle = 'bg-yellow-50 text-yellow-700 border-yellow-200';
                                } else if (label === 'BFI') {
                                  label = 'BFI';
                                  badgeStyle = 'bg-emerald-50 text-emerald-700 border-emerald-200';
                                } else if (label === 'LO') {
                                  label = 'LO';
                                  badgeStyle = 'bg-purple-50 text-purple-700 border-purple-200';
                                } else if (label === 'LI') {
                                  label = 'LI';
                                  badgeStyle = 'bg-teal-50 text-teal-700 border-teal-200';
                                } else if (!label) {
                                  // Smart fallback: 1st is IN, last is OUT (if multiple), middle alternate
                                  const isIN = (i === 0) || (i !== totalCount - 1 && i % 2 === 0);
                                  label = isIN ? 'IN' : 'OUT';
                                  badgeStyle = isIN
                                    ? 'bg-blue-50 text-blue-700 border-blue-200'
                                    : 'bg-blue-50 text-blue-700 border-blue-200';
                                }

                                return (
                                  <span
                                    key={i}
                                    className={`inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold border ${badgeStyle}`}
                                  >
                                    {cleanTime} <span className="ml-1 opacity-90 text-[10px] font-bold uppercase tracking-wider">{label}</span>
                                  </span>
                                );
                              });
                            })()}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="flex justify-end mt-4 pt-4 border-t">
              <button
                onClick={() => setShowMultiplePunchesModal(false)}
                className="px-5 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg font-medium transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
