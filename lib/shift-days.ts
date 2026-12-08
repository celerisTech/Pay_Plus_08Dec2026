/**
 * Weekday definitions and serialization helpers for recurring custom short-day shift schedules.
 * Numeric values match JavaScript's Date.prototype.getUTCDay() (0 = Sunday ... 6 = Saturday).
 */
export interface WeekdayOption {
    value: number;
    label: string;
    short: string;
}

export const WEEKDAYS: WeekdayOption[] = [
    { value: 1, label: 'Monday', short: 'Mon' },
    { value: 2, label: 'Tuesday', short: 'Tue' },
    { value: 3, label: 'Wednesday', short: 'Wed' },
    { value: 4, label: 'Thursday', short: 'Thu' },
    { value: 5, label: 'Friday', short: 'Fri' },
    { value: 6, label: 'Saturday', short: 'Sat' },
    { value: 0, label: 'Sunday', short: 'Sun' },
];

const WEEKDAY_ORDER = new Map<number, number>(WEEKDAYS.map((d, idx) => [d.value, idx]));

/**
 * Parse a stored or incoming weekday selection (array, comma-separated string, JSON string, or number)
 * into a deduplicated array of weekday integers (0-6) ordered Monday..Sunday.
 * When `fallbackToSaturday` is true and no explicit days are present, defaults to `[6]` (Saturday).
 */
export function parseShortDays(raw: unknown, fallbackToSaturday: unknown = false): number[] {
    let candidates: unknown[] = [];

    if (Array.isArray(raw)) {
        candidates = raw;
    } else if (typeof raw === 'number') {
        candidates = [raw];
    } else if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (trimmed.startsWith('[')) {
            try {
                const parsed = JSON.parse(trimmed);
                if (Array.isArray(parsed)) candidates = parsed;
            } catch {
                candidates = trimmed.split(',');
            }
        } else if (trimmed !== '') {
            candidates = trimmed.split(',');
        }
    }

    const validSet = new Set<number>();
    for (const item of candidates) {
        const str = String(item).trim();
        if (!str) continue;
        const asNum = Number(str);
        if (Number.isInteger(asNum) && asNum >= 0 && asNum <= 6) {
            validSet.add(asNum);
            continue;
        }
        const matched = WEEKDAYS.find(
            (d) => d.label.toLowerCase() === str.toLowerCase() || d.short.toLowerCase() === str.toLowerCase()
        );
        if (matched) {
            validSet.add(matched.value);
        }
    }

    const hasExplicitInput =
        (Array.isArray(raw) && raw.length >= 0) ||
        (typeof raw === 'string' && raw !== undefined);

    if (validSet.size === 0 && !hasExplicitInput && Boolean(fallbackToSaturday && fallbackToSaturday !== 0 && fallbackToSaturday !== '0')) {
        validSet.add(6);
    }

    // Also treat null/undefined/blank string as legacy Saturday when fallbackToSaturday is enabled
    if (
        validSet.size === 0 &&
        (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) &&
        Boolean(fallbackToSaturday && fallbackToSaturday !== 0 && fallbackToSaturday !== '0')
    ) {
        validSet.add(6);
    }

    return Array.from(validSet).sort(
        (a, b) => (WEEKDAY_ORDER.get(a) ?? 99) - (WEEKDAY_ORDER.get(b) ?? 99)
    );
}

/**
 * Serialize selected weekday values to a canonical comma-separated string (e.g. "5,6") or null if empty.
 */
export function serializeShortDays(raw: unknown): string | null {
    const parsed = parseShortDays(raw, false);
    return parsed.length > 0 ? parsed.join(',') : null;
}

/**
 * Check whether an ISO date string (YYYY-MM-DD) matches a shift's configured custom short-day schedule.
 */
export function isDateMatchingShortDay(
    dateStr: string,
    rawShortDays: unknown,
    isEnabled: unknown
): boolean {
    if (!isEnabled || isEnabled === 0 || isEnabled === '0') {
        return false;
    }
    const cleanDateStr = String(dateStr).split('T')[0].split(' ')[0];
    const parsedDate = new Date(`${cleanDateStr}T12:00:00Z`);
    if (isNaN(parsedDate.getTime())) {
        return false;
    }
    const dayOfWeek = parsedDate.getUTCDay();
    const days = parseShortDays(rawShortDays, true);
    return days.includes(dayOfWeek);
}

/**
 * Format configured short days into a readable label (e.g. "Fri, Sat" or "Friday, Saturday").
 */
export function formatShortDaysLabel(
    rawShortDays: unknown,
    fallbackToSaturday: unknown = true,
    useShortNames = false
): string {
    const days = parseShortDays(rawShortDays, fallbackToSaturday);
    if (days.length === 0) return '';
    return days
        .map((val) => {
            const opt = WEEKDAYS.find((d) => d.value === val);
            return opt ? (useShortNames ? opt.short : opt.label) : '';
        })
        .filter(Boolean)
        .join(', ');
}
