/**
 * UNIFIED PAYROLL & OVERTIME CALCULATION SERVICE
 * Single Source of Truth for Overtime (OT) and Component Division
 * across all screens, APIs, modals, and exports (PDF/Excel/Payslip).
 */

export interface OvertimeCalculationResult {
    isAssigned: boolean;
    ratePerHour: number;
    hours: number;
    amount: number;
    displayStatus: string; // "OT Not Assigned to this Employee" or "₹XX.XX/hr"
    displayHours: string;
    displayAmount: string;
    summaryText: string;
    notAssignedMessage: string;
}

export interface SalaryComponentItem {
    key: string;
    label: string;
    amount: number;
}

export interface ComponentDivisionResult {
    isAssigned: boolean;
    components: SalaryComponentItem[];
    flatWageAmount: number;
}

export const OT_NOT_ASSIGNED_MESSAGE = "OT Not Assigned to this Employee";

/**
 * 1. Calculate Overtime (OT) using unified business rules:
 * - If OT is assigned (isOtAssigned is true OR pr_ot_applicable === 'YES' with rate > 0):
 *     Calculate OT amount = OT hours * OT rate.
 * - If NOT assigned:
 *     Calculate OT amount as 0 and return "OT Not Assigned to this Employee".
 */
export function calculateOvertime(params: {
    isOtAssigned?: boolean | null;
    pr_ot_applicable?: string | null;
    otRatePerHour?: number | string | null;
    otHours?: number | string | null;
}): OvertimeCalculationResult {
    const rawRate = Number(params.otRatePerHour);
    const validRate = !isNaN(rawRate) && rawRate > 0 ? rawRate : 0;
    const rawHours = Number(params.otHours);
    const validHours = !isNaN(rawHours) && rawHours > 0 ? rawHours : 0;

    // OT is considered assigned if explicitly enabled in employee master or parameters
    let isAssigned = false;
    if (params.isOtAssigned === false || params.pr_ot_applicable === 'NO') {
        isAssigned = false;
    } else if (params.isOtAssigned === true) {
        isAssigned = true;
    } else if (params.pr_ot_applicable === 'YES') {
        isAssigned = true;
    } else if (validRate > 0) {
        // Fallback: If rate is assigned and not explicitly marked NO
        isAssigned = true;
    }

    if (!isAssigned) {
        return {
            isAssigned: false,
            ratePerHour: 0,
            hours: 0,
            amount: 0,
            displayStatus: OT_NOT_ASSIGNED_MESSAGE,
            displayHours: "0 hrs",
            displayAmount: "₹0.00",
            summaryText: OT_NOT_ASSIGNED_MESSAGE,
            notAssignedMessage: OT_NOT_ASSIGNED_MESSAGE,
        };
    }

    const calculatedAmount = Math.round(validHours * validRate * 100) / 100;
    return {
        isAssigned: true,
        ratePerHour: validRate,
        hours: validHours,
        amount: calculatedAmount,
        displayStatus: `₹${validRate.toFixed(2)}/hr`,
        displayHours: `${validHours.toFixed(2)} hrs`,
        displayAmount: `₹${calculatedAmount.toFixed(2)}`,
        summaryText: `${validHours.toFixed(2)} hrs @ ₹${validRate.toFixed(2)}/hr = ₹${calculatedAmount.toFixed(2)}`,
        notAssignedMessage: "",
    };
}

/**
 * 2. Calculate Component Division using unified business rules:
 * - If component division is assigned (hasComponentsDivision !== false and !== 0):
 *     Return the defined components in order (Basic, HRA, Conveyance, Medical, DA, LTA, Special Allowance).
 * - If NOT assigned:
 *     Return EMPTY components list (NO division anywhere on screen, in calculations, or downloads).
 */
export function calculateComponentDivision(params: {
    hasComponentsDivision?: boolean | number | null;
    basicSalary?: number | string | null;
    hra?: number | string | null;
    conveyance?: number | string | null;
    medical?: number | string | null;
    da?: number | string | null;
    lta?: number | string | null;
    otherAllowance?: number | string | null;
    specialAllowance?: number | string | null;
    grossSalary?: number | string | null;
}): ComponentDivisionResult {
    const isAssigned = params.hasComponentsDivision !== false &&
        params.hasComponentsDivision !== 0 &&
        String(params.hasComponentsDivision) !== '0';

    const gross = Number(params.grossSalary) || 0;
    const basic = Number(params.basicSalary) || 0;

    if (!isAssigned) {
        return {
            isAssigned: false,
            components: [],
            flatWageAmount: basic > 0 ? basic : gross,
        };
    }

    const components: SalaryComponentItem[] = [
        { key: 'basic', label: 'Basic Salary', amount: Number(params.basicSalary) || 0 },
        { key: 'da', label: 'Dearness Allowance (DA)', amount: Number(params.da) || 0 },
        { key: 'hra', label: 'HRA', amount: Number(params.hra) || 0 },
        { key: 'conveyance', label: 'Conveyance / Travel Allowance', amount: Number(params.conveyance) || 0 },
        { key: 'medical', label: 'Medical Allowance', amount: Number(params.medical) || 0 },
        { key: 'lta', label: 'LTA', amount: Number(params.lta) || 0 },
        { key: 'otherAllowance', label: 'Other Allowance', amount: Number(params.otherAllowance) || 0 },
        { key: 'specialAllowance', label: 'Special Allowance', amount: Number(params.specialAllowance) || 0 },
    ].filter((c) => c.key === 'basic' || c.amount > 0);

    return {
        isAssigned: true,
        components,
        flatWageAmount: 0,
    };
}

/**
 * Helper to format hours into "Xh Ym" or "0m"
 */
export function formatHoursToHM(hours: number | string | null | undefined): string {
    if (hours === null || hours === undefined || hours === '') return '0m';
    const hrs = typeof hours === 'string' ? parseFloat(hours) : hours;
    if (isNaN(hrs) || hrs === 0) return '0m';

    const totalMinutes = Math.round(hrs * 60);
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;

    if (h === 0) return `${m}m`;
    if (m === 0) return `${h}h`;
    return `${h}h ${m}m`;
}

export type NetPayableRoundingMode = 'none' | 'ceil' | 'floor';

/**
 * Normalize a company net payable rounding setting to a valid mode.
 */
export function normalizeNetPayableRounding(mode: unknown): NetPayableRoundingMode {
    const val = typeof mode === 'string' ? mode.trim().toLowerCase() : '';
    if (val === 'ceil' || val === 'floor') return val;
    return 'none';
}

/**
 * Apply company-configured rounding to a Net Payable amount.
 * Cleans to 2 decimal places first so floating-point noise (e.g. 15607.000000000002)
 * does not trigger an unintended ceil/floor jump.
 */
export function applyNetPayableRounding(amount: number, mode: unknown = 'none'): number {
    const safeAmount = Number.isFinite(amount) ? amount : 0;
    const cleanAmount = Math.round((safeAmount + Number.EPSILON) * 100) / 100;
    const normalizedMode = normalizeNetPayableRounding(mode);

    if (normalizedMode === 'ceil') return Math.ceil(cleanAmount);
    if (normalizedMode === 'floor') return Math.floor(cleanAmount);
    return cleanAmount;
}
