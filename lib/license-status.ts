export type LicenseAlertLevel = 'none' | 'info' | 'warning' | 'critical' | 'expired';

export interface EvaluatedLicenseStatus {
    status: 'valid' | 'expired' | 'no_license';
    daysRemaining: number;
    expiresAt: string | Date | null;
    shouldWarn: boolean;
    alertLevel: LicenseAlertLevel;
    message?: string;
}

/**
 * Normalizes a date input to local midnight for day-level comparisons.
 */
export function toLocalMidnight(input: string | Date | null | undefined): Date | null {
    if (!input) return null;
    const d = new Date(input);
    if (Number.isNaN(d.getTime())) return null;
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/**
 * Computes total validation days between startDate and endDate (local day difference).
 */
export function calculateValidationDays(
    startDate: string | Date | null | undefined,
    endDate: string | Date | null | undefined
): number {
    const startDay = toLocalMidnight(startDate);
    const endDay = toLocalMidnight(endDate);
    if (!startDay || !endDay) return 0;
    const diff = Math.round((endDay.getTime() - startDay.getTime()) / (1000 * 60 * 60 * 24));
    return Math.max(0, diff);
}

/**
 * Formats a JS Date / date string as MySQL DATETIME (`YYYY-MM-DD HH:MM:SS`) in local time
 * to match the pool's configured DB_TIMEZONE without UTC double-shifting.
 */
export function formatSqlDateTime(input: string | Date | null | undefined): string | null {
    if (!input) return null;
    const d = new Date(input);
    if (Number.isNaN(d.getTime())) return null;
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/**
 * Evaluates license validity and expiry status using midnight-normalized local dates.
 */
export function evaluateLicenseExpiry(expiresAt: string | Date | null | undefined): EvaluatedLicenseStatus {
    if (!expiresAt) {
        return {
            status: 'no_license',
            daysRemaining: 0,
            expiresAt: null,
            shouldWarn: false,
            alertLevel: 'none',
            message: 'License has no expiry date',
        };
    }

    const expiryDay = toLocalMidnight(expiresAt);
    if (!expiryDay) {
        return {
            status: 'no_license',
            daysRemaining: 0,
            expiresAt: null,
            shouldWarn: false,
            alertLevel: 'none',
            message: 'Invalid license expiry date',
        };
    }

    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const daysRemaining = Math.floor((expiryDay.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

    if (daysRemaining < 0) {
        return {
            status: 'expired',
            daysRemaining: 0,
            expiresAt,
            shouldWarn: true,
            alertLevel: 'expired',
        };
    }

    let alertLevel: LicenseAlertLevel = 'none';
    let shouldWarn = false;

    if (daysRemaining <= 7) {
        alertLevel = 'critical';
        shouldWarn = true;
    } else if (daysRemaining <= 15) {
        alertLevel = 'warning';
        shouldWarn = true;
    } else if (daysRemaining <= 30) {
        alertLevel = 'info';
        shouldWarn = true;
    }

    return {
        status: 'valid',
        daysRemaining,
        expiresAt,
        shouldWarn,
        alertLevel,
    };
}
