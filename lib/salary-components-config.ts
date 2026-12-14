export type SalaryComponentKey =
    | 'basic'
    | 'da'
    | 'hra'
    | 'conveyance'
    | 'medical'
    | 'lta'
    | 'otherAllowance'
    | 'specialAllowance';

export type ComponentCalcType =
    | 'FIXED_AMOUNT'
    | 'PERCENT_OF_BASIC'
    | 'PERCENT_OF_BASIC_DA'
    | 'PERCENT_OF_GROSS'
    | 'AUTO';

export interface SalaryComponentConfigItem {
    key: SalaryComponentKey;
    label: string;
    enabled: boolean;
    required?: boolean;
    calcType: ComponentCalcType;
    value: number; // Percentage (0-100) or Fixed Amount in INR
}

export interface CompanySalaryComponentsConfig {
    version: 1;
    components: Record<SalaryComponentKey, SalaryComponentConfigItem>;
}

export const SALARY_COMPONENT_DEFINITIONS: Array<{
    key: SalaryComponentKey;
    label: string;
    required?: boolean;
    allowedCalcTypes: ComponentCalcType[];
    defaultCalcType: ComponentCalcType;
    defaultValue: number;
    defaultEnabled: boolean;
}> = [
    {
        key: 'basic',
        label: 'Basic Salary',
        required: true,
        allowedCalcTypes: ['PERCENT_OF_GROSS', 'FIXED_AMOUNT'],
        defaultCalcType: 'PERCENT_OF_GROSS',
        defaultValue: 40,
        defaultEnabled: true,
    },
    {
        key: 'da',
        label: 'Dearness Allowance (DA)',
        allowedCalcTypes: ['PERCENT_OF_BASIC', 'PERCENT_OF_GROSS', 'FIXED_AMOUNT'],
        defaultCalcType: 'PERCENT_OF_BASIC',
        defaultValue: 0,
        defaultEnabled: false,
    },
    {
        key: 'hra',
        label: 'House Rent Allowance (HRA)',
        allowedCalcTypes: ['PERCENT_OF_BASIC', 'PERCENT_OF_BASIC_DA', 'PERCENT_OF_GROSS', 'FIXED_AMOUNT'],
        defaultCalcType: 'PERCENT_OF_BASIC',
        defaultValue: 20,
        defaultEnabled: true,
    },
    {
        key: 'conveyance',
        label: 'Conveyance Allowance',
        allowedCalcTypes: ['PERCENT_OF_BASIC', 'PERCENT_OF_BASIC_DA', 'PERCENT_OF_GROSS', 'FIXED_AMOUNT'],
        defaultCalcType: 'PERCENT_OF_BASIC',
        defaultValue: 5,
        defaultEnabled: true,
    },
    {
        key: 'medical',
        label: 'Medical Allowance',
        allowedCalcTypes: ['PERCENT_OF_BASIC', 'PERCENT_OF_BASIC_DA', 'PERCENT_OF_GROSS', 'FIXED_AMOUNT'],
        defaultCalcType: 'PERCENT_OF_BASIC',
        defaultValue: 5,
        defaultEnabled: true,
    },
    {
        key: 'lta',
        label: 'LTA',
        allowedCalcTypes: ['PERCENT_OF_BASIC', 'PERCENT_OF_BASIC_DA', 'PERCENT_OF_GROSS', 'FIXED_AMOUNT'],
        defaultCalcType: 'PERCENT_OF_BASIC',
        defaultValue: 0,
        defaultEnabled: false,
    },
    {
        key: 'otherAllowance',
        label: 'Other Allowance',
        allowedCalcTypes: ['PERCENT_OF_BASIC', 'PERCENT_OF_BASIC_DA', 'PERCENT_OF_GROSS', 'FIXED_AMOUNT'],
        defaultCalcType: 'PERCENT_OF_BASIC',
        defaultValue: 0,
        defaultEnabled: false,
    },
    {
        key: 'specialAllowance',
        label: 'Special Allowance (Auto)',
        allowedCalcTypes: ['AUTO'],
        defaultCalcType: 'AUTO',
        defaultValue: 0,
        defaultEnabled: true,
    },
];

export const CALC_TYPE_LABELS: Record<ComponentCalcType, string> = {
    FIXED_AMOUNT: 'Fixed Amount (₹)',
    PERCENT_OF_BASIC: '% of Basic',
    PERCENT_OF_BASIC_DA: '% of Basic + DA',
    PERCENT_OF_GROSS: '% of Gross Salary',
    AUTO: 'Auto (Remaining Balance)',
};

export const COMPONENT_DB_PERCENT_FIELD: Record<SalaryComponentKey, string> = {
    basic: 'pr_basic_percent',
    da: 'pr_da_percent',
    hra: 'pr_hra_percent',
    conveyance: 'pr_conveyance_percent',
    medical: 'pr_medical_percent',
    lta: 'pr_lta_percent',
    otherAllowance: 'pr_other_allowance_percent',
    specialAllowance: 'pr_special_allowance_percent',
};

export function createDefaultCompanySalaryComponentsConfig(): CompanySalaryComponentsConfig {
    const components = {} as Record<SalaryComponentKey, SalaryComponentConfigItem>;
    for (const def of SALARY_COMPONENT_DEFINITIONS) {
        components[def.key] = {
            key: def.key,
            label: def.label,
            enabled: def.defaultEnabled,
            required: Boolean(def.required),
            calcType: def.defaultCalcType,
            value: def.defaultValue,
        };
    }
    return { version: 1, components };
}

export function parseCompanySalaryComponentsConfig(raw: unknown): CompanySalaryComponentsConfig | null {
    if (raw === null || raw === undefined || raw === '') return null;
    let obj: any = raw;
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (!trimmed) return null;
        try {
            obj = JSON.parse(trimmed);
        } catch {
            return null;
        }
    }
    if (!obj || typeof obj !== 'object' || !obj.components || typeof obj.components !== 'object') {
        return null;
    }

    const base = createDefaultCompanySalaryComponentsConfig();
    for (const def of SALARY_COMPONENT_DEFINITIONS) {
        const incoming = obj.components[def.key];
        if (!incoming || typeof incoming !== 'object') continue;
        const calcType: ComponentCalcType = def.allowedCalcTypes.includes(incoming.calcType)
            ? incoming.calcType
            : def.defaultCalcType;
        const parsedVal = Number(incoming.value);
        const safeVal = Number.isFinite(parsedVal) && parsedVal >= 0 ? parsedVal : 0;
        base.components[def.key] = {
            key: def.key,
            label: def.label,
            enabled: def.required ? true : Boolean(incoming.enabled),
            required: Boolean(def.required),
            calcType,
            value: calcType === 'AUTO' ? 0 : safeVal,
        };
    }
    return base;
}

export function serializeCompanySalaryComponentsConfig(raw: unknown): string | null {
    const parsed = parseCompanySalaryComponentsConfig(raw);
    if (!parsed) return null;
    return JSON.stringify(parsed);
}

export function validateCompanySalaryComponentsConfig(
    config: CompanySalaryComponentsConfig | null | undefined
): { valid: boolean; errors: string[] } {
    const errors: string[] = [];
    if (!config || !config.components) {
        return { valid: true, errors };
    }

    const basic = config.components.basic;
    if (!basic || !basic.enabled) {
        errors.push('Basic Salary is required and must be enabled.');
    }

    let grossPercentSum = 0;
    for (const def of SALARY_COMPONENT_DEFINITIONS) {
        const item = config.components[def.key];
        if (!item || !item.enabled) continue;
        if (!def.allowedCalcTypes.includes(item.calcType)) {
            errors.push(`${def.label} has an invalid calculation type.`);
        }
        const val = Number(item.value);
        if (!Number.isFinite(val) || val < 0) {
            errors.push(`${def.label} value cannot be negative.`);
        }
        if (item.calcType !== 'FIXED_AMOUNT' && item.calcType !== 'AUTO' && val > 100) {
            errors.push(`${def.label} percentage cannot exceed 100%.`);
        }
        if (item.calcType === 'PERCENT_OF_GROSS') {
            grossPercentSum += val;
        }
    }

    if (grossPercentSum > 100.01) {
        errors.push(`Total percentage of Gross Salary (${grossPercentSum.toFixed(2)}%) cannot exceed 100%.`);
    }

    return { valid: errors.length === 0, errors };
}

export interface DynamicSalaryBreakdownResult {
    amounts: Record<SalaryComponentKey, number>;
    totalNonAuto: number;
    totalEarnings: number;
    exceedsGross: boolean;
    shortfallOrExcess: number;
    errors: string[];
}

function round2(n: number): number {
    return Math.round(n * 100) / 100;
}

function computeComponentAmount(
    item: SalaryComponentConfigItem | undefined,
    grossMonthly: number,
    basicAmount: number,
    basicPlusDaAmount: number,
    legacyConveyanceCap: boolean
): number {
    if (!item || !item.enabled) return 0;
    const val = Math.max(0, Number(item.value) || 0);
    let amt = 0;
    switch (item.calcType) {
        case 'FIXED_AMOUNT':
            amt = val;
            break;
        case 'PERCENT_OF_GROSS':
            amt = (grossMonthly * val) / 100;
            break;
        case 'PERCENT_OF_BASIC':
            amt = (basicAmount * val) / 100;
            break;
        case 'PERCENT_OF_BASIC_DA':
            amt = (basicPlusDaAmount * val) / 100;
            break;
        case 'AUTO':
        default:
            amt = 0;
            break;
    }
    if (legacyConveyanceCap && item.key === 'conveyance' && item.calcType !== 'FIXED_AMOUNT') {
        amt = Math.min(1600, amt);
    }
    return round2(Math.max(0, amt));
}

/**
 * Single source of truth for calculating dynamic component amounts from a monthly Gross Salary
 * and a Company/Employee component configuration.
 */
export function calculateDynamicSalaryComponents(params: {
    grossMonthly: number;
    config?: CompanySalaryComponentsConfig | null;
    legacyConveyanceCap?: boolean;
}): DynamicSalaryBreakdownResult {
    const gross = Math.max(0, Number(params.grossMonthly) || 0);
    const cfg = params.config || createDefaultCompanySalaryComponentsConfig();
    const legacyCap = Boolean(params.legacyConveyanceCap);
    const errors: string[] = [];

    const amounts: Record<SalaryComponentKey, number> = {
        basic: 0,
        da: 0,
        hra: 0,
        conveyance: 0,
        medical: 0,
        lta: 0,
        otherAllowance: 0,
        specialAllowance: 0,
    };

    if (gross <= 0) {
        return {
            amounts,
            totalNonAuto: 0,
            totalEarnings: 0,
            exceedsGross: false,
            shortfallOrExcess: 0,
            errors,
        };
    }

    // 1. Basic first
    amounts.basic = computeComponentAmount(cfg.components.basic, gross, 0, 0, legacyCap);

    // 2. DA next (can depend on Basic or Gross or Fixed)
    amounts.da = computeComponentAmount(cfg.components.da, gross, amounts.basic, amounts.basic, legacyCap);

    const basicPlusDa = amounts.basic + amounts.da;

    // 3. Other non-auto components
    const middleKeys: SalaryComponentKey[] = ['hra', 'conveyance', 'medical', 'lta', 'otherAllowance'];
    for (const k of middleKeys) {
        amounts[k] = computeComponentAmount(cfg.components[k], gross, amounts.basic, basicPlusDa, legacyCap);
    }

    // 4. Special Allowance (either AUTO or configured formula)
    const specCfg = cfg.components.specialAllowance;
    const nonSpecialSum = round2(
        amounts.basic +
        amounts.da +
        amounts.hra +
        amounts.conveyance +
        amounts.medical +
        amounts.lta +
        amounts.otherAllowance
    );

    if (specCfg?.enabled && specCfg.calcType === 'AUTO') {
        const diff = round2(gross - nonSpecialSum);
        if (diff < -0.01) {
            amounts.specialAllowance = 0;
            errors.push(
                `Total configured components (₹${nonSpecialSum.toLocaleString('en-IN')}) exceed Gross Salary (₹${gross.toLocaleString('en-IN')}).`
            );
            return {
                amounts,
                totalNonAuto: nonSpecialSum,
                totalEarnings: nonSpecialSum,
                exceedsGross: true,
                shortfallOrExcess: Math.abs(diff),
                errors,
            };
        }
        amounts.specialAllowance = Math.max(0, diff);
        return {
            amounts,
            totalNonAuto: nonSpecialSum,
            totalEarnings: round2(nonSpecialSum + amounts.specialAllowance),
            exceedsGross: false,
            shortfallOrExcess: 0,
            errors,
        };
    }

    // Non-auto Special Allowance (or disabled)
    amounts.specialAllowance = computeComponentAmount(specCfg, gross, amounts.basic, basicPlusDa, legacyCap);
    const totalEarnings = round2(nonSpecialSum + amounts.specialAllowance);
    const exceedsGross = totalEarnings - gross > 0.01;
    if (exceedsGross) {
        errors.push(
            `Total components (₹${totalEarnings.toLocaleString('en-IN')}) exceed Gross Salary (₹${gross.toLocaleString('en-IN')}).`
        );
    }

    return {
        amounts,
        totalNonAuto: nonSpecialSum,
        totalEarnings,
        exceedsGross,
        shortfallOrExcess: round2(totalEarnings - gross),
        errors,
    };
}

/**
 * Build a CompanySalaryComponentsConfig from an existing saved pr_salary_structure row
 * when no explicit pr_components_config JSON was stored (legacy compatibility).
 */
export function buildConfigFromLegacySalaryRow(row: any): CompanySalaryComponentsConfig {
    const cfg = createDefaultCompanySalaryComponentsConfig();
    const basicPct = Number(row?.pr_basic_percent ?? 40) || 0;
    const daPct = Number(row?.pr_da_percent ?? 0) || 0;
    const hraPct = Number(row?.pr_hra_percent ?? 20) || 0;
    const convPct = Number(row?.pr_conveyance_percent ?? 5) || 0;
    const medPct = Number(row?.pr_medical_percent ?? 5) || 0;
    const ltaPct = Number(row?.pr_lta_percent ?? 0) || 0;
    const otherPct = Number(row?.pr_other_allowance_percent ?? 0) || 0;

    cfg.components.basic = { ...cfg.components.basic, enabled: true, calcType: 'PERCENT_OF_GROSS', value: basicPct };
    cfg.components.da = { ...cfg.components.da, enabled: daPct > 0, calcType: 'PERCENT_OF_BASIC', value: daPct };
    cfg.components.hra = { ...cfg.components.hra, enabled: hraPct > 0, calcType: 'PERCENT_OF_BASIC', value: hraPct };
    cfg.components.conveyance = { ...cfg.components.conveyance, enabled: convPct > 0, calcType: 'PERCENT_OF_BASIC', value: convPct };
    cfg.components.medical = { ...cfg.components.medical, enabled: medPct > 0, calcType: 'PERCENT_OF_BASIC', value: medPct };
    cfg.components.lta = { ...cfg.components.lta, enabled: ltaPct > 0 && ltaPct !== medPct, calcType: 'PERCENT_OF_BASIC', value: ltaPct !== medPct ? ltaPct : 0 };
    cfg.components.otherAllowance = { ...cfg.components.otherAllowance, enabled: otherPct > 0, calcType: 'PERCENT_OF_BASIC', value: otherPct };
    cfg.components.specialAllowance = { ...cfg.components.specialAllowance, enabled: true, calcType: 'AUTO', value: 0 };
    return cfg;
}

