export type PunchDirectionTag = 'IN' | 'OUT' | '';
export interface ManualSessionInput {
  check_in_time?: string | null;
  check_out_time?: string | null;
}

/**
 * Normalizes a time string (e.g. "09:00", "1:38 PM", "09:00:31 (IN)") to "HH:MM:SS".
 */
export function normalizeHHMMSS(t: string | null | undefined): string | null {
  if (!t || t === '-' || t === '00:00:00') return null;
  const clean = String(t)
    .replace(/\([IiOo]\)/g, '')
    .replace(/\(IN\)/gi, '')
    .replace(/\(OUT\)/gi, '')
    .trim();
  const match = clean.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([AaPp][Mm]))?$/);
  if (!match) return null;
  let hours = parseInt(match[1], 10);
  const mins = match[2];
  const secs = (match[3] || '00').padStart(2, '0');
  const ampm = match[4]?.toUpperCase();
  if (Number.isNaN(hours)) return null;
  if (ampm === 'PM' && hours < 12) hours += 12;
  if (ampm === 'AM' && hours === 12) hours = 0;
  return `${String(hours).padStart(2, '0')}:${mins}:${secs}`;
}

/**
 * Builds canonical JSON punch records from manual/group entry sessions or fallback IN/OUT times.
 * Returns null for non-punch statuses (Absent, Leave, Holiday, Week-Off, OD) so stale biometric punches are cleared.
 */
export function buildManualPunchRecordsJson(options: {
  hasNoPunches: boolean;
  sessions?: ManualSessionInput[] | null;
  checkIn?: string | null;
  checkOut?: string | null;
}): string | null {
  if (options.hasNoPunches) return null;

  const punches: Array<{ time: string; tag: 'IN' | 'OUT'; direction: 'IN' | 'OUT' }> = [];

  if (options.sessions && options.sessions.length > 0) {
    for (const s of options.sessions) {
      const inT = normalizeHHMMSS(s.check_in_time);
      const outT = normalizeHHMMSS(s.check_out_time);
      if (inT) punches.push({ time: inT, tag: 'IN', direction: 'IN' });
      if (outT) punches.push({ time: outT, tag: 'OUT', direction: 'OUT' });
    }
  }

  if (punches.length === 0) {
    const inT = normalizeHHMMSS(options.checkIn);
    const outT = normalizeHHMMSS(options.checkOut);
    if (inT) punches.push({ time: inT, tag: 'IN', direction: 'IN' });
    if (outT) punches.push({ time: outT, tag: 'OUT', direction: 'OUT' });
  }

  return punches.length > 0 ? JSON.stringify(punches) : null;
}

export interface RawDirectionalPunch {
  time: string;
  tag: PunchDirectionTag;
  dayOffset?: number;
  mins?: number | null;
  secs?: number | null;
}

export interface NormalizedPunch extends RawDirectionalPunch {
  absSecs: number;
}

export interface NormalizedPunchSummary {
  hasExplicitTag: boolean;
  punches: NormalizedPunch[];
  firstIn: string | null;
  lastOut: string | null;
  sessions: Array<{ inTime: string; outTime: string; inSecs: number; outSecs: number }>;
  insideSeconds: number;
  outsideSeconds: number;
}

export const PUNCH_CORRECTION_WINDOW_SECONDS = 5 * 60; // 5 minutes

export function parseTimeToSeconds(t: string | null | undefined): number | null {
  if (!t || t === '-' || t === '00:00:00') return null;
  const clean = String(t)
    .replace(/\([IiOo]\)/g, '')
    .replace(/\(IN\)/gi, '')
    .replace(/\(OUT\)/gi, '')
    .replace(/(AM|PM)/gi, '')
    .trim();
  const parts = clean.split(':').map(Number);
  if (parts.length < 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return null;
  const h = parts[0] || 0;
  const m = parts[1] || 0;
  const s = parts[2] || 0;
  return h * 3600 + m * 60 + s;
}

/**
 * Normalizes a chronologically ordered list of punches with explicit IN/OUT tags:
 * 1. Morning accidental OUT corrected to IN within 5 minutes:
 *    When not checked in, an OUT followed within <= 5 minutes by IN is discarded so the IN punch is used.
 * 2. Evening accidental duplicate IN corrected to OUT within 5 minutes:
 *    When ALREADY checked in, an extra IN followed within <= 5 minutes by OUT is discarded so the OUT punch is used.
 * 3. Duplicate immediate OUT retry within < 5 minutes of opening IN ONLY when another OUT immediately follows.
 * 4. Whenever an IN -> OUT pair exists (even <= 2 minutes apart), BOTH IN and OUT are preserved cleanly
 *    instead of dropping one into a false Missed Check-in / Missed Check-out.
 * 5. Explicit OUT punches without any IN punch are NEVER converted to Check-In (firstIn remains null).
 * 6. Consecutive OUT punches following a closed session (without an intervening IN) update that session's
 *    outTime to the latest OUT punch so the final exit time is preserved.
 */
export function normalizeDirectionalPunches(
  rawPunches: RawDirectionalPunch[],
  options: { isNight?: boolean; correctionWindowSeconds?: number; ignoreSeconds?: boolean } = {}
): NormalizedPunchSummary {
  const windowSecs = options.correctionWindowSeconds ?? PUNCH_CORRECTION_WINDOW_SECONDS;
  // Default: ignore seconds (HH:MM only) for consistent work hours across UI, API, Payroll & Reports.
  // Pass { ignoreSeconds: false } explicitly to preserve exact-second precision where needed.
  const ignoreSeconds = options.ignoreSeconds !== false;

  const mapped = rawPunches
    .map((p): { punch: NormalizedPunch; sortAbsSecs: number } | null => {
      const rawSecs = p.secs !== undefined && p.secs !== null
        ? p.secs
        : p.mins !== undefined && p.mins !== null
          ? Math.round(p.mins * 60)
          : parseTimeToSeconds(p.time);
      if (rawSecs === null) return null;
      const dayOffset = p.dayOffset ?? 0;
      const secs = ignoreSeconds ? Math.floor(rawSecs / 60) * 60 : rawSecs;
      return {
        sortAbsSecs: dayOffset * 86400 + rawSecs,
        punch: {
          ...p,
          secs,
          mins: ignoreSeconds ? secs / 60 : (p.mins !== undefined && p.mins !== null ? p.mins : secs / 60),
          dayOffset,
          absSecs: dayOffset * 86400 + secs,
        },
      };
    })
    .filter((item): item is { punch: NormalizedPunch; sortAbsSecs: number } => item !== null);

  if (mapped.length === 0) {
    return {
      hasExplicitTag: false,
      punches: [],
      firstIn: null,
      lastOut: null,
      sessions: [],
      insideSeconds: 0,
      outsideSeconds: 0,
    };
  }

  mapped.sort((a, b) => a.sortAbsSecs - b.sortAbsSecs);
  const withSecs: NormalizedPunch[] = mapped.map((m) => m.punch);

  const hasExplicitTag = withSecs.some((p) => p.tag === 'IN' || p.tag === 'OUT');
  if (!hasExplicitTag) {
    // Untagged punches: preserve chronological pairing
    const firstIn = withSecs[0].time;
    const validOuts = withSecs.filter((p) => (p.absSecs - withSecs[0].absSecs) >= windowSecs);
    const lastOut = validOuts.length > 0 ? validOuts[validOuts.length - 1].time : null;
    const sessions: Array<{ inTime: string; outTime: string; inSecs: number; outSecs: number }> = [];
    let insideSeconds = 0;
    let outsideSeconds = 0;

    if (validOuts.length > 0) {
      for (let i = 0; i < withSecs.length - 1; i += 2) {
        const inP = withSecs[i];
        const outP = withSecs[i + 1];
        if (!outP) break;
        const diff = outP.absSecs - inP.absSecs;
        if (diff >= windowSecs) {
          sessions.push({ inTime: inP.time, outTime: outP.time, inSecs: inP.absSecs, outSecs: outP.absSecs });
          insideSeconds += diff;
          const nextIn = withSecs[i + 2];
          if (nextIn && nextIn.absSecs > outP.absSecs) {
            outsideSeconds += nextIn.absSecs - outP.absSecs;
          }
        }
      }
      if (sessions.length === 0 && lastOut) {
        const lastP = validOuts[validOuts.length - 1];
        const diff = lastP.absSecs - withSecs[0].absSecs;
        sessions.push({ inTime: firstIn, outTime: lastOut, inSecs: withSecs[0].absSecs, outSecs: lastP.absSecs });
        insideSeconds = diff;
      }
    }

    return {
      hasExplicitTag: false,
      punches: withSecs,
      firstIn,
      lastOut,
      sessions,
      insideSeconds,
      outsideSeconds,
    };
  }

  // Filter mistaken punches with 5-minute correction window
  const normalized: NormalizedPunch[] = [];
  let checkedIn = false;
  let openedAtSecs: number | null = null;

  for (let i = 0; i < withSecs.length; i++) {
    const cur = withSecs[i];
    const next = withSecs[i + 1];
    const diffToNext = next ? next.absSecs - cur.absSecs : null;

    if (!cur.tag) {
      normalized.push(cur);
      continue;
    }

    if (!checkedIn) {
      // Case 1: Morning accidental OUT followed by IN within 5 minutes -> discard the mistaken OUT
      if (
        cur.tag === 'OUT' &&
        next &&
        next.tag === 'IN' &&
        diffToNext !== null &&
        diffToNext >= 0 &&
        diffToNext <= windowSecs
      ) {
        continue;
      }

      if (cur.tag === 'IN') {
        checkedIn = true;
        openedAtSecs = cur.absSecs;
        normalized.push(cur);
      } else {
        // Standalone OUT without IN: keep as OUT (never convert to IN)
        normalized.push(cur);
      }
    } else {
      // Currently checked in
      // Case 2: Accidental duplicate IN followed by OUT within 5 minutes while already checked in
      if (
        cur.tag === 'IN' &&
        next &&
        next.tag === 'OUT' &&
        diffToNext !== null &&
        diffToNext >= 0 &&
        diffToNext <= windowSecs
      ) {
        continue;
      }

      if (cur.tag === 'IN') {
        // Duplicate IN while already checked in (keep original openedAtSecs)
        normalized.push(cur);
      } else if (cur.tag === 'OUT') {
        // Only treat rapid < 5 min OUT as duplicate retry when immediately followed by another OUT;
        // a genuine IN + OUT pair (e.g. 2 mins apart) must remain IN + OUT (ABSENT, 0h 2m).
        if (openedAtSecs !== null && (cur.absSecs - openedAtSecs) < windowSecs && next && next.tag === 'OUT') {
          continue;
        }
        normalized.push(cur);
        checkedIn = false;
        openedAtSecs = null;
      }
    }
  }

  // Pair IN -> OUT sessions from normalized explicit punches
  const sessions: Array<{ inTime: string; outTime: string; inSecs: number; outSecs: number }> = [];
  let pendingIn: NormalizedPunch | null = null;
  let firstIn: string | null = null;
  let lastStandaloneOut: string | null = null;
  let lastSessionOutSecs: number | null = null;
  let insideSeconds = 0;
  let outsideSeconds = 0;

  for (const p of normalized) {
    if (p.tag === 'IN') {
      if (!firstIn) firstIn = p.time;
      if (!pendingIn) {
        pendingIn = p;
        if (lastSessionOutSecs !== null && p.absSecs > lastSessionOutSecs) {
          outsideSeconds += p.absSecs - lastSessionOutSecs;
          lastSessionOutSecs = null;
        }
      }
    } else if (p.tag === 'OUT') {
      if (pendingIn) {
        const diff = Math.max(0, p.absSecs - pendingIn.absSecs);
        sessions.push({
          inTime: pendingIn.time,
          outTime: p.time,
          inSecs: pendingIn.absSecs,
          outSecs: p.absSecs,
        });
        insideSeconds += diff;
        lastSessionOutSecs = p.absSecs;
        pendingIn = null;
      } else if (sessions.length > 0) {
        // Consecutive OUT after a closed session (no intervening IN): extend/update the latest session to the final OUT
        const lastSession = sessions[sessions.length - 1];
        const extraDiff = Math.max(0, p.absSecs - lastSession.outSecs);
        lastSession.outTime = p.time;
        lastSession.outSecs = p.absSecs;
        insideSeconds += extraDiff;
        lastSessionOutSecs = p.absSecs;
      } else {
        lastStandaloneOut = p.time;
      }
    }
  }

  const lastOut = sessions.length > 0
    ? sessions[sessions.length - 1].outTime
    : (firstIn === null ? lastStandaloneOut : null);

  return {
    hasExplicitTag: true,
    punches: normalized,
    firstIn,
    lastOut,
    sessions,
    insideSeconds,
    outsideSeconds,
  };
}

export interface MissedPunchInfo {
  hasMultipleSameTag: boolean;
  tagCount: number;
  missedLabel: 'Missed IN' | 'Missed OUT' | 'Missed';
  pendingLabel: 'Missing IN' | 'Missing OUT' | 'Missing';
  sameTagNote: string | null;
  absentReason: string;
}

/**
 * Returns whether a punchRecords string or JSON payload contains explicit IN/OUT tags.
 */
export function hasExplicitDirectionInRecords(punchRecordsStr: string | null | undefined): boolean {
  if (!punchRecordsStr || punchRecordsStr === '-') return false;
  const s = String(punchRecordsStr).trim();
  if (!s) return false;
  if (s.startsWith('[')) {
    try {
      const parsed = JSON.parse(s);
      if (Array.isArray(parsed)) {
        return parsed.some((p: unknown) => {
          if (!p || typeof p !== 'object') return false;
          const rec = p as Record<string, unknown>;
          const dir = String(rec.tag || rec.direction || rec.type || rec.punch_direction || '').toUpperCase();
          return dir === 'IN' || dir === 'OUT' || dir.startsWith('IN') || dir.startsWith('OUT') || dir.includes('(I)') || dir.includes('(O)');
        });
      }
    } catch {
      // ignore invalid JSON and fall through to regex check
    }
  }
  return /\((IN|OUT|I|O)\)/i.test(s);
}

/**
 * Derives a clear human-readable reason for a missed-punch attendance record
 * (e.g. "Missed IN (Two OUT only)", "Missed OUT (Two IN only)", "Missed IN", "Missed OUT").
 */
export function getMissedPunchInfo(
  punches: Array<{ tag?: string | null }>,
  hasIn: boolean,
  hasOut: boolean
): MissedPunchInfo {
  const inCount = punches.filter(p => String(p.tag || '').toUpperCase() === 'IN').length;
  const outCount = punches.filter(p => String(p.tag || '').toUpperCase() === 'OUT').length;

  if (!hasIn && hasOut) {
    const sameTagNote = outCount === 2 ? 'Two OUT only' : outCount > 2 ? `${outCount} OUT only` : null;
    return {
      hasMultipleSameTag: outCount >= 2 && inCount === 0,
      tagCount: outCount,
      missedLabel: 'Missed IN',
      pendingLabel: 'Missing IN',
      sameTagNote,
      absentReason: sameTagNote ? `Missed IN (${sameTagNote})` : 'Missed IN',
    };
  }

  if (hasIn && !hasOut) {
    const sameTagNote = inCount === 2 ? 'Two IN only' : inCount > 2 ? `${inCount} IN only` : null;
    return {
      hasMultipleSameTag: inCount >= 2 && outCount === 0,
      tagCount: inCount,
      missedLabel: 'Missed OUT',
      pendingLabel: 'Missing OUT',
      sameTagNote,
      absentReason: sameTagNote ? `Missed OUT (${sameTagNote})` : 'Missed OUT',
    };
  }

  return {
    hasMultipleSameTag: false,
    tagCount: 0,
    missedLabel: 'Missed',
    pendingLabel: 'Missing',
    sameTagNote: null,
    absentReason: 'Missed Punch',
  };
}

/**
 * Checks whether >= 24 hours have passed since a missed-punch attendance record's earliest punch.
 */
export function hasMissedPunchElapsed24h(
  dateStr: string | Date | null | undefined,
  punchTimeStr: string | null | undefined,
  earliestPunchTimeStr?: string | null
): boolean {
  if (!dateStr) return false;
  let normDate = '';
  if (dateStr instanceof Date) {
    if (isNaN(dateStr.getTime())) return false;
    normDate = `${dateStr.getFullYear()}-${String(dateStr.getMonth() + 1).padStart(2, '0')}-${String(dateStr.getDate()).padStart(2, '0')}`;
  } else {
    normDate = String(dateStr).split('T')[0].trim();
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normDate)) return false;

  const candidate =
    earliestPunchTimeStr && earliestPunchTimeStr !== '-' && earliestPunchTimeStr !== '00:00:00'
      ? earliestPunchTimeStr
      : punchTimeStr;
  const pTime = (candidate && candidate !== '-' ? candidate : '00:00:00') || '00:00:00';
  const cleanT = pTime.replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
  const timePart = cleanT.includes(' ') ? cleanT.split(' ')[1] : cleanT;
  const parts = timePart.split(':');
  const fmtT = parts.length === 2 ? `${timePart}:00` : timePart;
  const punchDateObj = new Date(`${normDate}T${fmtT || '00:00:00'}`);
  if (isNaN(punchDateObj.getTime())) return false;
  const diffH = (Date.now() - punchDateObj.getTime()) / (1000 * 60 * 60);
  return diffH >= 24;
}
