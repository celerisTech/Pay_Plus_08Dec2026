import {
    CompanySalaryComponentsConfig,
    SALARY_COMPONENT_DEFINITIONS,
    SalaryComponentKey
} from './salary-components-config';

export interface CustomExportColumn {
    key: string;
    label: string;
}

export interface CustomExportFieldMeta {
    key: string;
    defaultLabel: string;
    group: 'Employee & Period' | 'Bank Details' | 'Attendance' | 'Earnings & Deductions';
    isNumeric: boolean;
}

export const EMPTY_COLUMN_KEY_PREFIX = 'empty_col_';

export function isCustomEmptyColumnKey(key: string): boolean {
    return typeof key === 'string' && key.startsWith(EMPTY_COLUMN_KEY_PREFIX);
}

export const SALARY_COMPONENT_EXPORT_FIELDS: Record<SalaryComponentKey, CustomExportFieldMeta> = {
    basic: { key: 'pr_basic_salary', defaultLabel: 'Basic Salary', group: 'Earnings & Deductions', isNumeric: true },
    da: { key: 'pr_da', defaultLabel: 'DA', group: 'Earnings & Deductions', isNumeric: true },
    hra: { key: 'pr_hra', defaultLabel: 'HRA', group: 'Earnings & Deductions', isNumeric: true },
    conveyance: { key: 'pr_conveyance', defaultLabel: 'Conveyance', group: 'Earnings & Deductions', isNumeric: true },
    medical: { key: 'pr_medical', defaultLabel: 'Medical', group: 'Earnings & Deductions', isNumeric: true },
    lta: { key: 'pr_lta', defaultLabel: 'LTA', group: 'Earnings & Deductions', isNumeric: true },
    otherAllowance: { key: 'pr_other_allowance', defaultLabel: 'Other Allowance', group: 'Earnings & Deductions', isNumeric: true },
    specialAllowance: { key: 'pr_special_allowance', defaultLabel: 'Special Allowance', group: 'Earnings & Deductions', isNumeric: true }
};

const BASE_NON_EARNING_FIELDS: CustomExportFieldMeta[] = [
    { key: 'pr_payroll_month', defaultLabel: 'Month/Year', group: 'Employee & Period', isNumeric: false },
    { key: 'pr_employee_id', defaultLabel: 'Employee ID', group: 'Employee & Period', isNumeric: false },
    { key: 'employee_name', defaultLabel: 'Employee Name', group: 'Employee & Period', isNumeric: false },
    { key: 'pr_department_name', defaultLabel: 'Department', group: 'Employee & Period', isNumeric: false },
    { key: 'pr_designation_name', defaultLabel: 'Designation', group: 'Employee & Period', isNumeric: false },

    { key: 'employee_bank_name', defaultLabel: 'Bank Name', group: 'Bank Details', isNumeric: false },
    { key: 'employee_branch_name', defaultLabel: 'Branch Name', group: 'Bank Details', isNumeric: false },
    { key: 'employee_account_number', defaultLabel: 'Account No', group: 'Bank Details', isNumeric: false },
    { key: 'employee_ifsc_code', defaultLabel: 'IFSC Code', group: 'Bank Details', isNumeric: false },

    { key: 'pr_total_working_days', defaultLabel: 'Working Days', group: 'Attendance', isNumeric: false },
    { key: 'pr_present_days', defaultLabel: 'Present Days', group: 'Attendance', isNumeric: false },
    { key: 'pr_lop_days', defaultLabel: 'LOP Days', group: 'Attendance', isNumeric: false },
    { key: 'pr_ot_hours', defaultLabel: 'OT Hours', group: 'Attendance', isNumeric: false }
];

const FIXED_EARNINGS_DEDUCTIONS_FIELDS: CustomExportFieldMeta[] = [
    { key: 'pr_ot_amount', defaultLabel: 'OT Amount', group: 'Earnings & Deductions', isNumeric: true },
    { key: 'pr_incentive_amount', defaultLabel: 'Incentive', group: 'Earnings & Deductions', isNumeric: true },
    { key: 'pr_advance_payment', defaultLabel: 'Advance Given', group: 'Earnings & Deductions', isNumeric: true },
    { key: 'pr_gross_salary', defaultLabel: 'Gross Salary', group: 'Earnings & Deductions', isNumeric: true },
    { key: 'pr_pf_employee', defaultLabel: 'PF', group: 'Earnings & Deductions', isNumeric: true },
    { key: 'pr_esi_employee', defaultLabel: 'ESI', group: 'Earnings & Deductions', isNumeric: true },
    { key: 'pr_professional_tax', defaultLabel: 'Prof. Tax', group: 'Earnings & Deductions', isNumeric: true },
    { key: 'pr_income_tax', defaultLabel: 'TDS / Income Tax', group: 'Earnings & Deductions', isNumeric: true },
    { key: 'pr_advance_deduction', defaultLabel: 'Advance Ded.', group: 'Earnings & Deductions', isNumeric: true },
    { key: 'pr_total_deductions', defaultLabel: 'Total Deductions', group: 'Earnings & Deductions', isNumeric: true },
    { key: 'pr_net_salary', defaultLabel: 'Net Salary', group: 'Earnings & Deductions', isNumeric: true }
];

export const CUSTOM_EXPORT_FIELDS: CustomExportFieldMeta[] = [
    ...BASE_NON_EARNING_FIELDS,
    SALARY_COMPONENT_EXPORT_FIELDS.basic,
    SALARY_COMPONENT_EXPORT_FIELDS.hra,
    SALARY_COMPONENT_EXPORT_FIELDS.conveyance,
    SALARY_COMPONENT_EXPORT_FIELDS.medical,
    ...FIXED_EARNINGS_DEDUCTIONS_FIELDS
];

export const ALL_CUSTOM_EXPORT_FIELDS: CustomExportFieldMeta[] = [
    ...BASE_NON_EARNING_FIELDS,
    ...SALARY_COMPONENT_DEFINITIONS.map(def => SALARY_COMPONENT_EXPORT_FIELDS[def.key]),
    ...FIXED_EARNINGS_DEDUCTIONS_FIELDS
];

const ALL_CUSTOM_EXPORT_FIELD_MAP = new Map(ALL_CUSTOM_EXPORT_FIELDS.map(f => [f.key, f]));

export function getCustomExportFieldMeta(key: string): CustomExportFieldMeta | undefined {
    return ALL_CUSTOM_EXPORT_FIELD_MAP.get(key);
}

export function getCustomExportFields(
    companySalaryComponentsConfig?: CompanySalaryComponentsConfig | null
): CustomExportFieldMeta[] {
    if (!companySalaryComponentsConfig?.components) {
        return CUSTOM_EXPORT_FIELDS;
    }

    const enabledComponentFields = SALARY_COMPONENT_DEFINITIONS
        .filter(def => {
            const item = companySalaryComponentsConfig.components[def.key];
            return Boolean(item?.enabled || def.required);
        })
        .map(def => SALARY_COMPONENT_EXPORT_FIELDS[def.key]);

    return [
        ...BASE_NON_EARNING_FIELDS,
        ...enabledComponentFields,
        ...FIXED_EARNINGS_DEDUCTIONS_FIELDS
    ];
}

export const DEFAULT_EXPORT_TEMPLATES: Record<string, CustomExportColumn[]> = {
    'Default': CUSTOM_EXPORT_FIELDS.map(f => ({
        key: f.key,
        label: f.defaultLabel
    }))
};

export function resolveCustomExportValue(row: any, key: string): string | number {
    if (isCustomEmptyColumnKey(key)) {
        return '';
    }
    switch (key) {
        case 'employee_name':
            return [row.pr_first_name, row.pr_middle_name, row.pr_last_name]
                .filter(Boolean)
                .join(' ')
                .trim() || '-';
        case 'pr_employee_id':
        case 'pr_employee_code':
            return row.pr_employee_id ?? '-';
        case 'pr_department_name':
            return row.pr_department_name || '-';
        case 'pr_designation_name':
            return row.pr_designation_name || '-';
        case 'employee_bank_name':
            return row.employee_bank_name || '-';
        case 'employee_branch_name':
            return row.employee_branch_name || '-';
        case 'employee_account_number':
            return row.employee_account_number || '-';
        case 'employee_ifsc_code':
            return row.employee_ifsc_code || '-';
        case 'pr_payroll_month':
            return row.pr_payroll_month || '-';
        case 'pr_conveyance':
            return Math.round(Number(row.pr_conveyance ?? row.pr_da) || 0);
        case 'pr_medical':
            return Math.round(Number(row.pr_medical ?? row.pr_lta) || 0);
        case 'pr_advance_payment':
            return Math.round(Number(row.pr_advance_payment ?? row.pr_advance_payment_amount) || 0);
        case 'pr_total_working_days':
        case 'pr_present_days':
        case 'pr_lop_days':
        case 'pr_ot_hours':
            return Number(row[key]) || 0;
        default: {
            const fieldMeta = getCustomExportFieldMeta(key);
            if (fieldMeta?.isNumeric) {
                return Math.round(Number(row[key]) || 0);
            }
            return row[key] ?? '-';
        }
    }
}
