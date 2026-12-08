/**
 * Date validation utilities for Salary Calculation Module
 * Validates that:
 * - Day / Date is 2 digits (01 - 31)
 * - Month is 2 digits (01 - 12)
 * - Year is exactly 4 digits (1900 - 9999)
 */

export interface DateValidationResult {
    valid: boolean;
    message?: string;
}

/**
 * Validates a standard date string (expected format: YYYY-MM-DD from calendar controls)
 * Ensures:
 * - Year is exactly 4 digits
 * - Month is exactly 2 digits (01 - 12)
 * - Date is exactly 2 digits (01 - 31)
 */
export function validateDate2Digit4Digit(
    dateStr: string | null | undefined,
    fieldName: string = 'Date'
): DateValidationResult {
    if (!dateStr || typeof dateStr !== 'string' || !dateStr.trim()) {
        return {
            valid: false,
            message: `${fieldName} is required. Please select or enter a date (DD-MM-YYYY).`
        };
    }

    const trimmed = dateStr.trim();

    // Check if format is YYYY-MM-DD (standard HTML5 date input format)
    const isoMatch = trimmed.match(/^(\d+)-(\d+)-(\d+)$/);
    if (!isoMatch) {
        return {
            valid: false,
            message: `${fieldName} format is invalid. Date and Month must be 2 digits, and Year must be 4 digits.`
        };
    }

    const [, yearStr, monthStr, dayStr] = isoMatch;

    // Year validation: exactly 4 digits
    if (yearStr.length !== 4 || !/^\d{4}$/.test(yearStr)) {
        return {
            valid: false,
            message: `${fieldName}: Year must be exactly 4 digits (e.g. 2026). Entered: "${yearStr}".`
        };
    }

    const year = parseInt(yearStr, 10);
    if (isNaN(year) || year < 1900 || year > 9999) {
        return {
            valid: false,
            message: `${fieldName}: Year must be a 4-digit year (1900 or later). Entered: "${yearStr}".`
        };
    }

    // Month validation: exactly 2 digits (01 - 12)
    if (monthStr.length !== 2 || !/^(0[1-9]|1[0-2])$/.test(monthStr)) {
        return {
            valid: false,
            message: `${fieldName}: Month must be exactly 2 digits between 01 and 12. Entered: "${monthStr}".`
        };
    }

    const month = parseInt(monthStr, 10);

    // Day validation: exactly 2 digits (01 - 31)
    if (dayStr.length !== 2 || !/^(0[1-9]|[12]\d|3[01])$/.test(dayStr)) {
        return {
            valid: false,
            message: `${fieldName}: Date/Day must be exactly 2 digits between 01 and 31. Entered: "${dayStr}".`
        };
    }

    const day = parseInt(dayStr, 10);

    // Verify calendar consistency (leap year, days in month)
    const testDate = new Date(year, month - 1, day);
    if (
        testDate.getFullYear() !== year ||
        testDate.getMonth() !== month - 1 ||
        testDate.getDate() !== day
    ) {
        return {
            valid: false,
            message: `${fieldName}: "${trimmed}" is not a valid calendar date.`
        };
    }

    return { valid: true };
}

/**
 * Validates a period date range (From Date & To Date)
 */
export function validateCalendarDateRange(
    fromDate: string | null | undefined,
    toDate: string | null | undefined,
    fromLabel: string = 'From Date',
    toLabel: string = 'To Date'
): DateValidationResult {
    const fromCheck = validateDate2Digit4Digit(fromDate, fromLabel);
    if (!fromCheck.valid) return fromCheck;

    const toCheck = validateDate2Digit4Digit(toDate, toLabel);
    if (!toCheck.valid) return toCheck;

    if (fromDate! > toDate!) {
        return {
            valid: false,
            message: `${fromLabel} cannot be later than ${toLabel}.`
        };
    }

    return { valid: true };
}

/**
 * Validates Year & Month for Monthly calculation
 * - Year must be exactly 4 digits
 * - Month must be 1 to 12 (formatted as 2 digits)
 */
export function validateMonthlyPeriod(
    year: number | string | null | undefined,
    month: number | string | null | undefined
): DateValidationResult {
    const yearStr = String(year || '').trim();
    if (!yearStr) {
        return { valid: false, message: 'Year is required.' };
    }

    if (yearStr.length !== 4 || !/^\d{4}$/.test(yearStr)) {
        return {
            valid: false,
            message: `Year must be exactly 4 digits (e.g. 2026). Entered: "${yearStr}".`
        };
    }

    const y = parseInt(yearStr, 10);
    if (isNaN(y) || y < 1900 || y > 9999) {
        return {
            valid: false,
            message: `Year must be a 4-digit year (1900 or later). Entered: "${yearStr}".`
        };
    }

    const monthNum = parseInt(String(month || ''), 10);
    if (isNaN(monthNum) || monthNum < 1 || monthNum > 12) {
        return {
            valid: false,
            message: 'Month must be a valid month between 01 and 12.'
        };
    }

    return { valid: true };
}
