import 'server-only';
import pool, { RowDataPacket } from './db';
import {
    findShiftForDate,
    formatDateYMD,
    resolveEffectiveFullDayHours
} from './centralized-ot-calculator';
import {
    buildManualPunchRecordsJson,
    normalizeDirectionalPunches,
    RawDirectionalPunch
} from './punch-normalization';

const PUNCH_STATUS_SET = new Set([
    '',
    'PRESENT',
    'HALF_DAY',
    'MISSED_IN',
    'MISSED_OUT',
    'MISSING_IN',
    'MISSING_OUT',
    'MISSING',
    'NOT_RECORDED',
]);

const RESOLVABLE_STATUS_SET = new Set([
    'ABSENT',
    'MISSING',
    'MISSED_IN',
    'MISSED_OUT',
    'MISSING_IN',
    'MISSING_OUT',
    'NOT_RECORDED',
    'NOT_MARKED',
    '',
]);

const EXEMPT_MISSED_STATUS_SET = new Set([
    'HOLIDAY',
    'WEEK_OFF',
    'WO',
    'WEEKOFF',
    'LEAVE',
    'OD',
    'ON_DUTY',
]);

function hasPunchVal(val: unknown): boolean {
    if (val === null || val === undefined) return false;
    const s = String(val).trim();
    return Boolean(s && s !== '-' && s !== '00:00:00' && s !== '00:00' && s.toLowerCase() !== 'null');
}

function parseMinutes(t: string): number {
    const clean = t.replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
    const parts = clean.split(':').map(Number);
    return (parts[0] || 0) * 60 + (parts[1] || 0);
}

export interface PayrollAttendanceEnrichOptions {
    rows: RowDataPacket[];
    defaultCompanyId?: number | null;
    getEmpContext?: (row: RowDataPacket) => {
        empKeys?: Array<string | number | null | undefined>;
        companyId?: number | null;
        empMaster?: Record<string, unknown> | null;
        shiftAssignments?: Array<Record<string, unknown>> | null;
    };
}

/**
 * Enriches pr_attendance rows for payroll with pr_attendance_sessions and biometric_logs,
 * matching the Attendance API's fillBiometricPunchRecords behavior so workHours, checkIn,
 * checkOut, and OT match the Attendance screen.
 */
export async function enrichPayrollAttendanceRecords(options: PayrollAttendanceEnrichOptions): Promise<void> {
    const { rows, defaultCompanyId, getEmpContext } = options;
    if (!rows || rows.length === 0) return;

    const companyIds = new Set<number>();
    let minDate = '';
    let maxDate = '';
    const numericAttIdsSet = new Set<number>();

    for (const r of rows) {
        const ctx = getEmpContext ? getEmpContext(r) : undefined;
        const cId = Number(r.pr_company_id ?? ctx?.companyId ?? defaultCompanyId ?? 0);
        if (cId > 0) companyIds.add(cId);

        const dStr = formatDateYMD(r.pr_attendance_date ?? r.date);
        if (dStr) {
            if (!minDate || dStr < minDate) minDate = dStr;
            if (!maxDate || dStr > maxDate) maxDate = dStr;
        }

        const attId = Number(r.pr_attendance_id);
        if (Number.isInteger(attId) && attId > 0) {
            numericAttIdsSet.add(attId);
        }
    }

    const numericAttIds = Array.from(numericAttIdsSet);
    const sessionsByAttId = new Map<number, Array<{ pr_check_in: string | null; pr_check_out: string | null }>>();
    const logsByKey = new Map<string, { id: number; seq: number; label: string; time: string; tag: string }[]>();

    const [sessionsRes, bioRes] = await Promise.all([
        numericAttIds.length > 0
            ? pool.query<RowDataPacket[]>(
                `SELECT pr_attendance_id, pr_check_in, pr_check_out
                 FROM pr_attendance_sessions
                 WHERE pr_attendance_id IN (?)
                 ORDER BY pr_session_id ASC`,
                [numericAttIds]
            ).catch((err) => {
                console.warn('[Payroll] pr_attendance_sessions lookup skipped:', err);
                return [[] as RowDataPacket[]];
            })
            : Promise.resolve([[] as RowDataPacket[]]),
        companyIds.size > 0 && minDate && maxDate
            ? pool.query<RowDataPacket[]>(
                `SELECT biometric_log_id, employee_id, pr_company_id,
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
                   AND log_time < DATE_ADD(?, INTERVAL 1 DAY)
                 ORDER BY log_time ASC, biometric_log_id ASC`,
                [Array.from(companyIds), minDate, maxDate]
            ).catch((err) => {
                console.warn('[Payroll] biometric_logs lookup skipped:', err);
                return [[] as RowDataPacket[]];
            })
            : Promise.resolve([[] as RowDataPacket[]]),
    ]);

    for (const s of (sessionsRes[0] || [])) {
        const attId = Number(s.pr_attendance_id);
        if (!sessionsByAttId.has(attId)) sessionsByAttId.set(attId, []);
        sessionsByAttId.get(attId)!.push({
            pr_check_in: s.pr_check_in,
            pr_check_out: s.pr_check_out,
        });
    }

    (bioRes[0] || []).forEach((l: RowDataPacket, seq: number) => {
        const key = `${l.pr_company_id}|${l.employee_id}|${l.logDate}`;
        const list = logsByKey.get(key);
        const entry = {
            id: Number(l.biometric_log_id),
            seq,
            label: String(l.label || ''),
            time: String(l.punchTime || ''),
            tag: String(l.punchTag || ''),
        };
        if (list) list.push(entry);
        else logsByKey.set(key, [entry]);
    });

    for (const r of rows) {
        const ctx = getEmpContext ? getEmpContext(r) : undefined;
        const cId = Number(r.pr_company_id ?? ctx?.companyId ?? defaultCompanyId ?? 0);
        const dateStr = formatDateYMD(r.pr_attendance_date ?? r.date);
        if (!dateStr) continue;

        const empKeysSet = new Set<string>();
        if (r.pr_employee_id != null && r.pr_employee_id !== '') empKeysSet.add(String(r.pr_employee_id));
        if (ctx?.empKeys) {
            for (const k of ctx.empKeys) {
                if (k != null && k !== '') empKeysSet.add(String(k));
            }
        }

        const seenLogIds = new Set<number>();
        const bioLogs = cId > 0
            ? Array.from(empKeysSet)
                .flatMap((empKey) => logsByKey.get(`${cId}|${empKey}|${dateStr}`) || [])
                .filter((l) => (seenLogIds.has(l.id) ? false : (seenLogIds.add(l.id), true)))
                .sort((a, b) => a.seq - b.seq)
            : [];

        const attIdNum = Number(r.pr_attendance_id);
        const savedSessions = Number.isInteger(attIdNum) ? (sessionsByAttId.get(attIdNum) || []) : [];
        const detailStr = String(r.pr_attendance_detail || '');
        const updatedByStr = String(r.pr_updated_by || '').toUpperCase();
        const createdByStr = String(r.pr_created_by || '').toUpperCase();
        const stUpper = String(r.pr_status || '').toUpperCase().trim();
        const isPunchStatus = PUNCH_STATUS_SET.has(stUpper);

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

        const activeShift = ctx?.shiftAssignments
            ? findShiftForDate(ctx.shiftAssignments, dateStr)
            : null;
        const isNightShift = Boolean(activeShift?.pr_is_night_shift);
        const fullTarget = resolveEffectiveFullDayHours({
            empMaster: ctx?.empMaster,
            attendanceRow: r,
        });

        let punchRecords: string | null = r.pr_punch_records ? String(r.pr_punch_records) : null;

        if (savedSessions.length > 0 && isPunchStatus) {
            const sessionInputs = savedSessions.map((s) => ({
                check_in_time: s.pr_check_in,
                check_out_time: s.pr_check_out,
            }));
            const sessionJson = buildManualPunchRecordsJson({
                hasNoPunches: false,
                sessions: sessionInputs,
                checkIn: r.pr_check_in,
                checkOut: r.pr_check_out,
            });
            if (sessionJson) {
                punchRecords = sessionJson;
                r.pr_punch_records = sessionJson;
                const parsedSessionPunches = JSON.parse(sessionJson) as Array<{ time: string; tag: 'IN' | 'OUT' }>;
                const normSession = normalizeDirectionalPunches(
                    parsedSessionPunches.map((p) => ({ time: p.time, tag: p.tag })),
                    { isNight: isNightShift }
                );
                if (normSession.firstIn) r.pr_check_in = normSession.firstIn;
                if (normSession.lastOut) r.pr_check_out = normSession.lastOut;
                if (normSession.firstIn && normSession.lastOut) {
                    if (['MISSED_IN', 'MISSED_OUT', 'MISSING_IN', 'MISSING_OUT'].includes(stUpper)) {
                        const workedHrs = Math.round((normSession.insideSeconds / 3600) * 100) / 100;
                        r.pr_work_hours = workedHrs;
                        r.pr_status = workedHrs >= fullTarget ? 'PRESENT' : workedHrs >= fullTarget * 0.5 ? 'HALF_DAY' : 'ABSENT';
                    }
                }
            }
        } else if (isManualOrEdited) {
            if (isPunchStatus && !punchRecords && (hasPunchVal(r.pr_check_in) || hasPunchVal(r.pr_check_out))) {
                punchRecords = buildManualPunchRecordsJson({
                    hasNoPunches: false,
                    checkIn: r.pr_check_in,
                    checkOut: r.pr_check_out,
                });
                if (punchRecords) r.pr_punch_records = punchRecords;
            }
        } else if (!punchRecords) {
            punchRecords = bioLogs.length > 0 ? bioLogs.map((l) => l.label).join(', ') : null;
            if (!punchRecords && isPunchStatus && (hasPunchVal(r.pr_check_in) || hasPunchVal(r.pr_check_out))) {
                const items: string[] = [];
                if (hasPunchVal(r.pr_check_in)) items.push(`${String(r.pr_check_in).trim()} (IN)`);
                if (hasPunchVal(r.pr_check_out) && String(r.pr_check_out).trim() !== String(r.pr_check_in).trim()) {
                    items.push(`${String(r.pr_check_out).trim()} (OUT)`);
                }
                if (items.length > 0) punchRecords = items.join(', ');
            }
            if (punchRecords) r.pr_punch_records = punchRecords;
        } else {
            // Merge existing punchRecords with biometric_logs and checkIn/checkOut
            const existingItems: { time: string; tag: string; label: string }[] = [];
            const trimmed = punchRecords.trim();
            const cinClean = hasPunchVal(r.pr_check_in) ? String(r.pr_check_in).trim() : null;
            const coutClean = hasPunchVal(r.pr_check_out) ? String(r.pr_check_out).trim() : null;

            if (trimmed.startsWith('[')) {
                try {
                    const parsed = JSON.parse(trimmed);
                    if (Array.isArray(parsed)) {
                        parsed.forEach((item: unknown) => {
                            const p = (item && typeof item === 'object') ? (item as { time?: unknown; punch_time?: unknown; tag?: unknown; direction?: unknown }) : null;
                            const t = String(p?.time || p?.punch_time || '');
                            if (!t) return;
                            const dir = String(p?.tag || p?.direction || '').toUpperCase();
                            let tag = (dir === 'OUT' || dir === 'O') ? 'OUT' : (dir === 'IN' || dir === 'I') ? 'IN' : '';
                            if (!tag) {
                                if (coutClean && (t.startsWith(coutClean.slice(0, 5)) || coutClean.startsWith(t.slice(0, 5)))) tag = 'OUT';
                                else tag = 'IN';
                            }
                            existingItems.push({ time: t, tag, label: `${t} (${tag})` });
                        });
                    }
                } catch {}
            } else {
                const parts = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
                parts.forEach((p) => {
                    const u = p.toUpperCase();
                    const clean = p.replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
                    let tag = '';
                    if (u.includes('(O)') || u.includes('(OUT)')) tag = 'OUT';
                    else if (u.includes('(I)') || u.includes('(IN)')) tag = 'IN';
                    else if (coutClean && (clean.startsWith(coutClean.slice(0, 5)) || coutClean.startsWith(clean.slice(0, 5)))) tag = 'OUT';
                    else tag = 'IN';
                    if (clean) existingItems.push({ time: clean, tag, label: `${clean} (${tag})` });
                });
            }

            for (const b of bioLogs) {
                const timeShort = b.time.slice(0, 5);
                if (!existingItems.some((e) => e.time.startsWith(timeShort) || timeShort.startsWith(e.time.slice(0, 5)))) {
                    const isOut = b.tag === 'OUT' || (coutClean && (b.time.startsWith(coutClean.slice(0, 5)) || coutClean.startsWith(timeShort)));
                    const bTag = isOut ? 'OUT' : (b.tag || 'IN');
                    const bLabel = b.label && (b.label.includes('(IN)') || b.label.includes('(OUT)')) ? b.label : `${b.time} (${bTag})`;
                    existingItems.push({ time: b.time, tag: bTag, label: bLabel });
                }
            }

            if (cinClean) {
                const cinShort = cinClean.slice(0, 5);
                if (!existingItems.some((e) => e.time.startsWith(cinShort) || cinShort.startsWith(e.time.slice(0, 5)))) {
                    existingItems.push({ time: cinClean, tag: 'IN', label: `${cinClean} (IN)` });
                }
            }

            if (coutClean && coutClean !== cinClean) {
                const coutShort = coutClean.slice(0, 5);
                if (!existingItems.some((e) => e.time.startsWith(coutShort) || coutShort.startsWith(e.time.slice(0, 5)))) {
                    existingItems.push({ time: coutClean, tag: 'OUT', label: `${coutClean} (OUT)` });
                }
            }

            if (existingItems.length > 0) {
                existingItems.sort((a, b) => parseMinutes(a.time) - parseMinutes(b.time));
                punchRecords = existingItems.map((e) => e.label).join(', ');
                r.pr_punch_records = punchRecords;
            }
        }

        if (punchRecords && punchRecords !== '-' && (isPunchStatus || savedSessions.length > 0)) {
            let parts: string[] = [];
            const prTrimmed = punchRecords.trim();
            if (prTrimmed.startsWith('[')) {
                try {
                    const parsedArr = JSON.parse(prTrimmed);
                    if (Array.isArray(parsedArr)) {
                        parts = parsedArr
                            .map((p: { time?: string; punch_time?: string; tag?: string; direction?: string }) => {
                                const t = p?.time || p?.punch_time || '';
                                const d = (p?.tag || p?.direction || '').toString().toUpperCase();
                                const tag = (d === 'OUT' || d === 'O') ? 'OUT' : (d === 'IN' || d === 'I') ? 'IN' : '';
                                return t ? (tag ? `${t} (${tag})` : String(t)) : '';
                            })
                            .filter(Boolean);
                    }
                } catch {}
            }
            if (parts.length === 0) {
                parts = prTrimmed.split(',').map((s) => s.trim()).filter(Boolean);
            }
            if (parts.length > 0) {
                const parsedDirectional = parts
                    .map((partStr): RawDirectionalPunch | null => {
                        const u = partStr.toUpperCase();
                        const isOut = u.includes('(OUT)') || u.includes('(O)');
                        const isIn = u.includes('(IN)') || u.includes('(I)');
                        const t = partStr.replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
                        if (!t) return null;
                        return { time: t, tag: isOut ? 'OUT' : isIn ? 'IN' : '' };
                    })
                    .filter((p): p is RawDirectionalPunch => p !== null);

                const allPartsExplicit = parsedDirectional.length > 0 && parsedDirectional.every((p) => p.tag === 'IN' || p.tag === 'OUT');
                const normBiometric = allPartsExplicit
                    ? normalizeDirectionalPunches(parsedDirectional, { isNight: isNightShift })
                    : null;

                if (normBiometric) {
                    // Explicit IN/OUT tags: never treat OUT-only punches as check-in (even if DB pr_check_in was pre-populated)
                    if (normBiometric.firstIn) {
                        if (!hasPunchVal(r.pr_check_in)) r.pr_check_in = normBiometric.firstIn;
                    } else if (normBiometric.lastOut) {
                        r.pr_check_in = null;
                    }
                    if (normBiometric.lastOut) {
                        if (!hasPunchVal(r.pr_check_out)) r.pr_check_out = normBiometric.lastOut;
                    } else if (normBiometric.firstIn) {
                        r.pr_check_out = null;
                    }
                } else {
                    const firstIsOut = parts[0].toUpperCase().includes('(OUT)') || parts[0].toUpperCase().includes('(O)');
                    const firstPunch = parts[0].replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
                    const lastPunch = parts[parts.length - 1].replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();

                    if (parts.length === 1) {
                        if (firstIsOut) {
                            if (!hasPunchVal(r.pr_check_out)) r.pr_check_out = firstPunch;
                            if (r.pr_check_in === firstPunch) r.pr_check_in = null;
                        } else if (!hasPunchVal(r.pr_check_in)) {
                            r.pr_check_in = firstPunch;
                        }
                    } else {
                        if (!hasPunchVal(r.pr_check_in) && !firstIsOut) r.pr_check_in = firstPunch;
                        const hasExplicitOutInParts = parts.some((p) => p.toUpperCase().includes('(OUT)') || p.toUpperCase().includes('(O)'));
                        if (!hasPunchVal(r.pr_check_out) && hasExplicitOutInParts) {
                            const outPart = parts.slice().reverse().find((p) => p.toUpperCase().includes('(OUT)') || p.toUpperCase().includes('(O)'));
                            if (outPart) {
                                const cleanOutTime = outPart.replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
                                if (cleanOutTime && (cleanOutTime !== firstPunch || firstIsOut)) r.pr_check_out = cleanOutTime;
                            }
                        } else if (!hasPunchVal(r.pr_check_out) && lastPunch && lastPunch !== firstPunch) {
                            r.pr_check_out = lastPunch;
                        }
                    }
                }

                if (
                    hasPunchVal(r.pr_check_in) &&
                    hasPunchVal(r.pr_check_out) &&
                    String(r.pr_check_in).trim() !== String(r.pr_check_out).trim()
                ) {
                    let hrs = 0;
                    if (normBiometric) {
                        hrs = normBiometric.sessions.length > 0
                            ? Math.round((normBiometric.insideSeconds / 3600) * 100) / 100
                            : 0;
                    } else {
                        const inM = parseMinutes(String(r.pr_check_in));
                        const outM = parseMinutes(String(r.pr_check_out));
                        let diff = outM - inM;
                        if (diff < 0) diff += 1440;
                        hrs = Math.round((diff / 60) * 100) / 100;
                    }
                    const currSt = String(r.pr_status || '').toUpperCase().trim();
                    const wasMissed = ['MISSED_IN', 'MISSED_OUT', 'MISSING_IN', 'MISSING_OUT', 'MISSING'].includes(currSt);
                    const storedWorkH = parseFloat(String(r.pr_work_hours ?? 0)) || 0;
                    if (wasMissed || !r.pr_work_hours || storedWorkH === 0 || Math.abs(hrs - storedWorkH) > 0.005) {
                        r.pr_work_hours = hrs;
                    }
                    if (RESOLVABLE_STATUS_SET.has(currSt)) {
                        const effHrs = parseFloat(String(r.pr_work_hours ?? hrs)) || hrs;
                        if (effHrs >= fullTarget) {
                            r.pr_status = 'PRESENT';
                        } else if (effHrs >= fullTarget * 0.5) {
                            r.pr_status = 'HALF_DAY';
                        } else {
                            r.pr_status = 'ABSENT';
                        }
                    }
                } else if (
                    (hasPunchVal(r.pr_check_in) && !hasPunchVal(r.pr_check_out)) ||
                    (hasPunchVal(r.pr_check_out) && !hasPunchVal(r.pr_check_in))
                ) {
                    const currSt = String(r.pr_status || '').toUpperCase().trim();
                    if (!EXEMPT_MISSED_STATUS_SET.has(currSt)) {
                        r.pr_status = hasPunchVal(r.pr_check_in) ? 'MISSED_OUT' : 'MISSED_IN';
                        r.pr_work_hours = 0;
                        r.pr_overtime_hours = 0;
                    }
                }
            }
        }
    }
}
