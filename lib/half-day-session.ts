/**
 * Utility to determine whether a Half Day attendance is First Half or Second Half
 * based on biometric punch timestamps, shift timings, leave duration, or remarks.
 */

export function parseTimeToMinutes(timeStr: string | null | undefined): number | null {
  if (!timeStr || typeof timeStr !== 'string') return null;
  const clean = timeStr.trim();
  if (!clean || clean === '-' || clean === '00:00:00' || clean.toLowerCase() === 'null') return null;

  // Handle formats like "28/10/2026 03:05 PM", "15:05:48", "03:05 PM", "15:05"
  let timePart = clean;
  if (timePart.includes(' ')) {
    const parts = timePart.split(' ').filter(Boolean);
    if (parts.length === 3 && (parts[2].toUpperCase() === 'AM' || parts[2].toUpperCase() === 'PM')) {
      timePart = `${parts[1]} ${parts[2]}`;
    } else if (parts.length === 2 && (parts[1].toUpperCase() === 'AM' || parts[1].toUpperCase() === 'PM')) {
      timePart = `${parts[0]} ${parts[1]}`;
    } else if (parts.length >= 2 && (parts[0].includes('-') || parts[0].includes('/'))) {
      timePart = parts[1];
      if (parts[2] && (parts[2].toUpperCase() === 'AM' || parts[2].toUpperCase() === 'PM')) {
        timePart += ` ${parts[2]}`;
      }
    }
  }

  const ampmMatch = timePart.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?/);
  if (!ampmMatch) return null;

  let hours = parseInt(ampmMatch[1], 10);
  const minutes = parseInt(ampmMatch[2], 10);
  const ampm = ampmMatch[4]?.toUpperCase();

  if (isNaN(hours) || isNaN(minutes)) return null;

  if (ampm === 'PM' && hours < 12) hours += 12;
  if (ampm === 'AM' && hours === 12) hours = 0;

  return hours * 60 + minutes;
}

export function getHalfDaySession(
  inTime?: string | null,
  outTime?: string | null,
  detail?: string | null,
  leaveDuration?: string | null,
  shiftStart?: string | null,
  shiftEnd?: string | null
): 'FIRST_HALF' | 'SECOND_HALF' | null {
  // 1. Check explicit leaveDuration / leaveName
  const lDur = (leaveDuration || '').toLowerCase();
  if (
    lDur.includes('first half') ||
    lDur.includes('1st half') ||
    lDur.includes('morning half') ||
    lDur.includes('session 1')
  ) {
    // If on leave in first half, employee was PRESENT in second half
    return 'SECOND_HALF';
  }
  if (
    lDur.includes('second half') ||
    lDur.includes('2nd half') ||
    lDur.includes('evening half') ||
    lDur.includes('session 2')
  ) {
    // If on leave in second half, employee was PRESENT in first half
    return 'FIRST_HALF';
  }

  // 2. Check explicit detail / remarks text
  const det = (detail || '').toLowerCase();
  if (
    det.includes('first half present') ||
    det.includes('1st half present') ||
    det.includes('present (first half)') ||
    det.includes('present (1st half)') ||
    det.includes('present 1st half') ||
    det.includes('present first half')
  ) {
    return 'FIRST_HALF';
  }
  if (
    det.includes('second half present') ||
    det.includes('2nd half present') ||
    det.includes('present (second half)') ||
    det.includes('present (2nd half)') ||
    det.includes('present 2nd half') ||
    det.includes('present second half')
  ) {
    return 'SECOND_HALF';
  }
  if (
    det.includes('first half leave') ||
    det.includes('1st half leave') ||
    det.includes('morning half leave')
  ) {
    return 'SECOND_HALF';
  }
  if (
    det.includes('second half leave') ||
    det.includes('2nd half leave') ||
    det.includes('evening half leave')
  ) {
    return 'FIRST_HALF';
  }

  // 3. Determine from punch times
  const inM = parseTimeToMinutes(inTime);
  const outM = parseTimeToMinutes(outTime);

  // Midday reference boundary: default is 13:30 (1:30 PM = 810 mins)
  let midDayM = 810;
  let resolvedShiftStart = shiftStart;
  let resolvedShiftEnd = shiftEnd;
  if ((!resolvedShiftStart || !resolvedShiftEnd) && detail) {
    const shiftMatch = detail.match(/Shift\s+(\d{1,2}:\d{2}(?:\s*[APap][Mm])?)\s*-\s*(\d{1,2}:\d{2}(?:\s*[APap][Mm])?)/i);
    if (shiftMatch) {
      resolvedShiftStart = resolvedShiftStart || shiftMatch[1];
      resolvedShiftEnd = resolvedShiftEnd || shiftMatch[2];
    }
  }
  const sStartM = parseTimeToMinutes(resolvedShiftStart);
  const sEndM = parseTimeToMinutes(resolvedShiftEnd);
  const isNightShift =
    (sStartM !== null && sEndM !== null && sEndM < sStartM) ||
    det.includes('night') ||
    det.includes('+1 day');

  if (isNightShift) {
    // Map punches onto the cross-midnight shift timeline so evening start isn't treated as Second Half
    const nightStartM = sStartM ?? 1320;
    const nightEndM = sEndM ?? 360;
    const shiftEndAbs = nightEndM < nightStartM ? nightEndM + 1440 : (nightEndM === nightStartM ? nightStartM + 1440 : nightEndM);
    const cutoffM = nightEndM < nightStartM ? Math.floor((nightStartM + nightEndM) / 2) : 720;
    const nightMidAbs = (sStartM !== null && sEndM !== null)
      ? Math.round((nightStartM + shiftEndAbs) / 2)
      : 1440; // Midnight fallback when only text mentions night shift
    const toNightAbs = (m: number) => (m < cutoffM ? m + 1440 : m);

    const inAbs = inM !== null ? toNightAbs(inM) : null;
    let outAbs = outM !== null ? toNightAbs(outM) : null;
    if (inAbs !== null && outAbs !== null && outAbs < inAbs) {
      outAbs += 1440;
    }

    if (inAbs !== null && outAbs !== null) {
      let effIn = inAbs;
      let effOut = outAbs;
      if (sStartM !== null && sEndM !== null && shiftEndAbs > nightStartM) {
        const clampedIn = Math.max(inAbs, nightStartM);
        const clampedOut = Math.min(outAbs, shiftEndAbs);
        if (clampedOut > clampedIn) {
          effIn = clampedIn;
          effOut = clampedOut;
        }
      }
      const workBeforeMid = Math.max(0, Math.min(effOut, nightMidAbs) - effIn);
      const workAfterMid = Math.max(0, effOut - Math.max(effIn, nightMidAbs));
      if (workBeforeMid > workAfterMid) return 'FIRST_HALF';
      if (workAfterMid > workBeforeMid) return 'SECOND_HALF';
      const workMid = Math.round((effIn + effOut) / 2);
      return workMid < nightMidAbs ? 'FIRST_HALF' : 'SECOND_HALF';
    }

    if (inAbs !== null) {
      return inAbs < nightMidAbs ? 'FIRST_HALF' : 'SECOND_HALF';
    }
    if (outAbs !== null) {
      return outAbs <= nightMidAbs ? 'FIRST_HALF' : 'SECOND_HALF';
    }
    return null;
  }

  if (sStartM !== null && sEndM !== null && sEndM > sStartM) {
    midDayM = Math.round((sStartM + sEndM) / 2);
  }

  // Both IN and OUT punches are available:
  if (inM !== null && outM !== null) {
    // If checked in during afternoon/evening (>= 12:30 PM / 750 mins or >= midDayM - 60):
    if (inM >= 750) {
      return 'SECOND_HALF';
    }

    // If checked out around or before early afternoon (<= 14:30 / 870 mins or <= midDayM + 60):
    if (outM <= 870) {
      return 'FIRST_HALF';
    }

    // If span covers middle of the day, compare duration before vs after midDay
    // (clamped to the shift window when known so pre-shift/post-shift extra minutes don't skew the half):
    let effInM = inM;
    let effOutM = outM;
    if (sStartM !== null && sEndM !== null && sEndM > sStartM) {
      const clampedIn = Math.max(inM, sStartM);
      const clampedOut = Math.min(outM, sEndM);
      if (clampedOut > clampedIn) {
        effInM = clampedIn;
        effOutM = clampedOut;
      }
    }
    const workBeforeMid = Math.max(0, Math.min(effOutM, midDayM) - effInM);
    const workAfterMid = Math.max(0, effOutM - Math.max(effInM, midDayM));

    if (workBeforeMid > workAfterMid) {
      return 'FIRST_HALF';
    } else if (workAfterMid > workBeforeMid) {
      return 'SECOND_HALF';
    } else {
      const workMidM = Math.round((effInM + effOutM) / 2);
      return workMidM < midDayM ? 'FIRST_HALF' : 'SECOND_HALF';
    }
  }

  // Only check-in is available:
  if (inM !== null) {
    return inM < 780 ? 'FIRST_HALF' : 'SECOND_HALF';
  }

  // Only check-out is available:
  if (outM !== null) {
    return outM <= 840 ? 'FIRST_HALF' : 'SECOND_HALF';
  }

  return null;
}

export function formatHalfDayLabel(
  status: string | null | undefined,
  inTime?: string | null,
  outTime?: string | null,
  detail?: string | null,
  leaveDuration?: string | null,
  shiftStart?: string | null,
  shiftEnd?: string | null
): string {
  const upper = (status || '').toUpperCase();
  if (
    upper === 'HALF_DAY' ||
    upper === 'HD' ||
    upper === 'HALF DAY' ||
    upper.startsWith('HALF_DAY') ||
    upper.startsWith('HALF DAY') ||
    upper.startsWith('HD')
  ) {
    if (upper.includes('FIRST') || upper.includes('1ST')) return 'Half Day (First Half Present)';
    if (upper.includes('SECOND') || upper.includes('2ND')) return 'Half Day (Second Half Present)';

    const session = getHalfDaySession(inTime, outTime, detail, leaveDuration, shiftStart, shiftEnd);
    if (session === 'FIRST_HALF') return 'Half Day (First Half Present)';
    if (session === 'SECOND_HALF') return 'Half Day (Second Half Present)';
    return 'Half Day Present';
  }
  return status || '';
}
