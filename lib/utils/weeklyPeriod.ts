export interface CalendarWeekOption {
    weekNumber: number;
    ordinalLabel: string;
    label: string;
    shortRangeLabel: string;
    fromDate: string; // YYYY-MM-DD (Sunday)
    toDate: string;   // YYYY-MM-DD (Saturday)
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export function getLocalTodayYMD(): string {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function formatYMDFromUTCDate(dt: Date): string {
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function formatShortDayMonth(ymd: string): string {
    const [, mStr, dStr] = ymd.split('-');
    const mIdx = parseInt(mStr, 10) - 1;
    return `${dStr} ${SHORT_MONTHS[mIdx] || mStr}`;
}

export function getOrdinalWeekLabel(weekNum: number): string {
    if (weekNum === 1) return '1st Week';
    if (weekNum === 2) return '2nd Week';
    if (weekNum === 3) return '3rd Week';
    return `${weekNum}th Week`;
}

/**
 * Generates Sunday–Saturday calendar weeks for a given (year, month 1-12).
 * - First week starts on the Sunday on or before the 1st day of the month.
 * - Last week ends on the Saturday on or after the last day of the month.
 * - Each week spans exactly 7 days (Sunday..Saturday).
 */
export function generateSundaySaturdayWeeks(year: number, month: number): CalendarWeekOption[] {
    if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
        return [];
    }

    const firstOfMonth = new Date(Date.UTC(year, month - 1, 1));
    const firstDow = firstOfMonth.getUTCDay(); // 0=Sun .. 6=Sat
    const cursor = new Date(Date.UTC(year, month - 1, 1 - firstDow));

    const lastDayOfMonthNum = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const lastOfMonth = new Date(Date.UTC(year, month - 1, lastDayOfMonthNum));
    const lastDow = lastOfMonth.getUTCDay();
    const daysForwardToSaturday = 6 - lastDow;
    const endBoundary = new Date(Date.UTC(year, month - 1, lastDayOfMonthNum + daysForwardToSaturday));

    const weeks: CalendarWeekOption[] = [];
    let weekNumber = 1;

    while (cursor.getTime() <= endBoundary.getTime()) {
        const sunday = new Date(cursor.getTime());
        const saturday = new Date(Date.UTC(sunday.getUTCFullYear(), sunday.getUTCMonth(), sunday.getUTCDate() + 6));

        const fromDate = formatYMDFromUTCDate(sunday);
        const toDate = formatYMDFromUTCDate(saturday);
        const ordinalLabel = getOrdinalWeekLabel(weekNumber);
        const shortRangeLabel = `${formatShortDayMonth(fromDate)} – ${formatShortDayMonth(toDate)}`;

        weeks.push({
            weekNumber,
            ordinalLabel,
            label: `${ordinalLabel} (${shortRangeLabel})`,
            shortRangeLabel,
            fromDate,
            toDate,
        });

        cursor.setUTCDate(cursor.getUTCDate() + 7);
        weekNumber += 1;
    }

    return weeks;
}

/**
 * Resolves a default week number for (year, month): selects the week containing todayYMD
 * if present in that month's generated weeks; otherwise returns week 1.
 */
export function resolveDefaultWeekNumber(weeks: CalendarWeekOption[], todayYMD: string = getLocalTodayYMD()): number {
    if (weeks.length === 0) return 1;
    const match = weeks.find((w) => todayYMD >= w.fromDate && todayYMD <= w.toDate);
    return match ? match.weekNumber : weeks[0].weekNumber;
}

/**
 * Finds the (year, month, weekNumber) matching a given Sunday–Saturday range.
 * Prefers the Saturday (toDate) month when a week crosses a month boundary, unless preferredYear/Month matches.
 */
export function resolveMonthWeekForRange(
    fromDate: string,
    toDate: string,
    preferredYear?: number,
    preferredMonth?: number
): { year: number; month: number; weekNumber: number } | null {
    if (!fromDate || !toDate) return null;

    const candidates: Array<{ year: number; month: number }> = [];
    if (preferredYear && preferredMonth) {
        candidates.push({ year: preferredYear, month: preferredMonth });
    }
    const [endY, endM] = toDate.split('-').map(Number);
    const [startY, startM] = fromDate.split('-').map(Number);
    if (endY && endM) candidates.push({ year: endY, month: endM });
    if (startY && startM) candidates.push({ year: startY, month: startM });

    for (const c of candidates) {
        const weeks = generateSundaySaturdayWeeks(c.year, c.month);
        const found = weeks.find((w) => w.fromDate === fromDate && w.toDate === toDate);
        if (found) {
            return { year: c.year, month: c.month, weekNumber: found.weekNumber };
        }
    }
    return null;
}

export function getMonthDateBounds(year: number, month: number): {
    fromDate: string;
    toDate: string;
    shortRangeLabel: string;
} {
    const safeYear = Number.isInteger(year) ? year : new Date().getFullYear();
    const safeMonth = Number.isInteger(month) && month >= 1 && month <= 12 ? month : 1;
    const lastDay = new Date(Date.UTC(safeYear, safeMonth, 0)).getUTCDate();
    const ym = `${safeYear}-${String(safeMonth).padStart(2, '0')}`;
    const fromDate = `${ym}-01`;
    const toDate = `${ym}-${String(lastDay).padStart(2, '0')}`;
    return {
        fromDate,
        toDate,
        shortRangeLabel: `${formatShortDayMonth(fromDate)} – ${formatShortDayMonth(toDate)}`,
    };
}

export function parseYearMonthFromYMD(ymd: string): { year: number; month: number } | null {
    if (!ymd) return null;
    const parts = ymd.split('-').map(Number);
    if (parts.length < 2) return null;
    const [year, month] = parts;
    if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
        return null;
    }
    return { year, month };
}
