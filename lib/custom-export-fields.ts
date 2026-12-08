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

export const CUSTOM_EXPORT_FIELDS: CustomExportFieldMeta[] = [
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
    { key: 'pr_ot_hours', defaultLabel: 'OT Hours', group: 'Attendance', isNumeric: false },

    { key: 'pr_basic_salary', defaultLabel: 'Basic Salary', group: 'Earnings & Deductions', isNumeric: true },
    { key: 'pr_hra', defaultLabel: 'HRA', group: 'Earnings & Deductions', isNumeric: true },
    { key: 'pr_conveyance', defaultLabel: 'Conveyance', group: 'Earnings & Deductions', isNumeric: true },
    { key: 'pr_medical', defaultLabel: 'Medical', group: 'Earnings & Deductions', isNumeric: true },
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

export const DEFAULT_EXPORT_TEMPLATES: Record<string, CustomExportColumn[]> = {
    'Default': CUSTOM_EXPORT_FIELDS.map(f => ({
        key: f.key,
        label: f.defaultLabel
    }))
};

export function resolveCustomExportValue(row: any, key: string): string | number {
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
            const fieldMeta = CUSTOM_EXPORT_FIELDS.find(f => f.key === key);
            if (fieldMeta?.isNumeric) {
                return Math.round(Number(row[key]) || 0);
            }
            return row[key] ?? '-';
        }
    }
}
