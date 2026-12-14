    // Database Types for Payroll System

export interface Company {
    pr_company_id: number;
    pr_company_code: string;
    pr_company_name: string;
    pr_email: string;
    pr_phone: string;
    pr_website?: string;
    pr_address_line1: string;
    pr_address_line2?: string;
    pr_city: string;
    pr_state: string;
    pr_country: string;
    pr_pincode: string;
    pr_pan_number?: string;
    pr_gst_number?: string;
    pr_pf_number?: string;
    pr_esi_number?: string;
    pr_incorporation_date?: string;
    pr_logo_url?: string;
    pr_working_days_per_month?: number;
    pr_salary_components_config?: string | any | null;
    pr_created_at?: string;
    pr_created_by?: string;
    pr_updated_at?: string;
    pr_updated_by?: string;
    pr_is_active?: boolean;
}

export interface Employee {
    id: number;
    pr_employee_id: number;
    pr_company_id: number;
    pr_employee_code: string;
    pr_first_name: string;
    pr_middle_name?: string;
    pr_last_name: string;
    pr_gender?: 'MALE' | 'FEMALE' | 'OTHER' | '' | null;
    pr_dob: string;
    pr_blood_group?: string;
    pr_email: string;
    pr_phone: string;
    pr_emergency_contact?: string;
    pr_department_id?: number;
    pr_designation_id?: number;
    pr_employee_type: 'PERMANENT' | 'TEMPORARY' | 'CONTRACT' | 'DAILY_WAGE' | 'DRIVER' | string;
    pr_salary_type: 'MONTHLY' | 'WEEKLY' | 'DAILY' | 'HOURLY' | 'TRIP' | string;
    pr_date_of_joining: string;
    pr_date_of_releaving?: string;
    pr_employment_status: 'ACTIVE' | 'INACTIVE' | 'RESIGNED' | 'TERMINATED';
    pr_created_at?: string;
    pr_created_by?: string;
    pr_updated_at?: string;
    pr_updated_by?: string;
    pr_is_active?: boolean;
    pr_has_previous_experience?: boolean;
    pr_salary_currency?: string;
    pr_reason_for_leaving?: string;
    pr_department_name?: string;
    pr_subcategory_id?: number;
    pr_subcategory_name?: string;
    pr_designation_name?: string;
    pr_ot_applicable?: string | null;
}

export interface EmployeeAddress {
    pr_address_id: number;
    pr_employee_id: number;
    pr_address_type: 'PERMANENT' | 'TEMPORARY';
    pr_address_line1: string;
    pr_address_line2?: string;
    pr_city: string;
    pr_state: string;
    pr_country: string;
    pr_pincode: string;
    pr_created_at?: string;
    pr_created_by?: string;
    pr_updated_at?: string;
    pr_updated_by?: string;
}

export interface EmployeeQualification {
    pr_qualification_id: number;
    pr_employee_id: number;
    pr_qualification_level: 'SSLC' | 'HSC' | 'DIPLOMA' | 'UG' | 'PG' | 'PHD';
    pr_degree_name: string;
    pr_specialization?: string;
    pr_institution_name: string;
    pr_year_of_passing: number;
    pr_percentage?: number;
    pr_created_at?: string;
    pr_created_by?: string;
}

export interface EmployeeExperience {
    pr_experience_id: number;
    pr_employee_id: number;
    pr_company_name: string;
    pr_department?: string;
    pr_designation?: string;
    pr_joining_date: string;
    pr_exit_date?: string;
    pr_last_drawn_salary?: number;
    pr_experience_years?: number;
    pr_is_relevant?: boolean;
    pr_experience_certificate_path?: string;
    pr_relieving_letter_path?: string;
    pr_verified?: boolean;
    pr_verified_by?: string;
    pr_verified_at?: string;
    pr_created_at?: string;
}

export interface EmployeeDocument {
    pr_document_id: number;
    pr_employee_id: number;
    pr_document_type: string;
    pr_document_number?: string;
    pr_file_path?: string;
    pr_uploaded_at?: string;
    pr_uploaded_by?: string;
}

export interface SalaryStructure {
    pr_salary_structure_id: number;
    pr_employee_id: number;
    pr_company_id: number;
    pr_ctc_annual: number;
    pr_ctc_monthly: number;
    pr_total_ctc?: number; // Total CTC = Gross Salary + Employer EPF + Employer ESI
    pr_tax_regime: 'OLD' | 'NEW';
    pr_formula_mode?: 'OLD' | 'NEW';
    pr_deduction_basis?: 'TOTAL_SALARY' | 'NET_SALARY';
    pr_has_components_division?: number;
    pr_daily_rate?: number;
    pr_hourly_rate?: number;
    pr_weekly_rate?: number;
    pr_working_days_per_week?: number;
    pr_weekly_off_day?: string;
    pr_working_hours_per_day?: number;
    pr_basic_percent: number;
    pr_hra_percent: number;
    pr_conveyance_percent?: number;
    pr_medical_percent?: number;
    pr_da_percent?: number;
    pr_lta_percent: number;
    pr_other_allowance_percent?: number;
    pr_special_allowance_percent: number;
    pr_components_config?: string | any | null;
    pr_bonus_percent?: number;
    pr_pf_percent: number;
    pr_pf_amount: number;
    pr_pf_include_attendance?: number;
    pr_esi_percent: number;
    pr_esi_include_attendance?: number;
    pr_professional_tax: number;
    pr_tds?: number;
    pr_split_amount?: number;
    pr_salary_type?: 'MONTHLY' | 'WEEKLY' | 'DAILY' | 'HOURLY' | 'TRIP' | string;
    pr_ot_applicable?: string;
    pr_ot_rate_per_hour?: number;
    pr_effective_from?: string | null;
    pr_effective_to?: string | null;
    pr_created_at?: string;
    pr_created_by?: string;
    pr_is_active?: boolean;
}

export interface SalaryComponent {
    name: string;
    percent: number;
    amount: number;
}

export interface SalaryBreakdown {
    ctcMonthly: number;
    ctcAnnual: number;
    components: {
        basic: number;
        hra: number;
        conveyance: number;
        medical: number;
        specialAllowance: number;
        da: number;
        lta: number;
        otherAllowance?: number;
        bonus?: number;
    };
    grossSalary: number;
    grossSalaryMonthly: number; // Monthly gross salary for ESI eligibility check
    standardDeduction: number;
    taxableIncome: number;
    deductions: {
        epfEmployee: number;
        epfEmployer: number;
        esiEmployee: number;
        esiEmployer: number;
        professionalTax: number;
        incomeTax: number;
    };
    totalDeductions: number;
    netMonthly: number;
    netAnnual: number;
    costToCompany: number;
}

// Payroll Types
export interface Payroll {
    pr_payroll_id: number;
    pr_employee_id: number;
    pr_salary_structure_id: number;
    pr_payroll_month: string;
    pr_total_working_days: number;
    pr_present_days: number;
    pr_lop_days: number;
    pr_basic_salary: number;
    pr_hra: number;
    pr_conveyance?: number;
    pr_medical?: number;
    pr_da?: number;
    pr_lta: number;
    pr_other_allowance?: number;
    pr_special_allowance: number;
    pr_bonus?: number;
    pr_ot_amount: number;
    pr_ot_hours?: number;
    pr_ot_rate_per_hour?: number;
    is_ot_assigned?: boolean;
    pr_incentive_amount?: number;
    pr_custom_deduction_amount?: number;
    pr_split_amount?: number;
    pr_pf_employee: number;
    pr_esi_employee: number;
    pr_professional_tax: number;
    pr_income_tax: number;
    pr_pf_employer: number;
    pr_esi_employer: number;
    pr_total_deductions: number;
    pr_gross_salary: number;
    pr_net_salary: number;
    pr_ctc_monthly: number;
    pr_deduction_basis?: 'TOTAL_SALARY' | 'NET_SALARY';
    pr_payroll_status: 'GENERATED' | 'APPROVED' | 'PAID';
    pr_created_at?: string;
    pr_created_by?: string;
}

// Shift Management Types
export interface Shift {
    pr_shift_id: number;
    pr_company_id: string; // VARCHAR(36) - UUID/string
    pr_shift_code?: string | null;
    pr_shift_name: string;
    pr_start_time: string;
    pr_end_time: string;
    pr_grace_in_minutes: number;
    pr_grace_out_minutes: number;
    pr_break_minutes: number;
    pr_is_night_shift: boolean;
    pr_is_active: boolean;
    pr_is_saturday_short_day?: boolean | number;
    pr_short_days?: string | null;
    pr_saturday_start_time?: string;
    pr_saturday_end_time?: string;
    pr_saturday_break_minutes?: number;
    pr_saturday_grace_in_minutes?: number;
    pr_saturday_grace_out_minutes?: number;
    pr_saturday_full_day_hours?: number;
    pr_created_at?: string;
    pr_created_by?: string;
    pr_updated_at?: string;
    pr_updated_by?: string;
    member_count?: number;
}

export interface Holiday {
    pr_holiday_id: number;
    pr_company_id: number | string;
    pr_holiday_name: string;
    pr_holiday_date: string;
    pr_holiday_type: 'PAID' | 'UNPAID';
    pr_holiday_session?: 'FULL_DAY' | 'MORNING_HALF' | 'EVENING_HALF';
    pr_applicable_branch?: string;
    pr_description?: string;
    pr_is_active: boolean | number;
    pr_created_at?: string;
    pr_created_by?: string;
    pr_updated_at?: string;
    pr_updated_by?: string;
}

export interface ShiftAssignment {
    pr_shift_assignment_id: number;
    pr_company_id: string; // VARCHAR(36) - UUID/string
    pr_employee_id: string; // VARCHAR(36) - UUID/string
    pr_shift_id: number; // INT - references pr_shift_master.pr_shift_id
    pr_from_date: string;
    pr_to_date: string;
    pr_is_temporary: boolean;
    pr_is_active: boolean;
    pr_created_at?: string;
    pr_created_by?: string;
    pr_updated_at?: string;
    pr_updated_by?: string;
}

export interface EmployeeForAssignment {
    pr_employee_id: number;
    pr_company_id?: number;
    pr_employee_code: string;
    pr_first_name: string;
    pr_middle_name?: string;
    pr_last_name: string;
    pr_department_id?: number;
    pr_department_name?: string;
    pr_designation_id?: number;
    pr_designation_name?: string;
}

export interface Department {
    pr_department_id: number;
    pr_company_id: number;
    pr_department_code?: string | null;
    pr_department_name: string;
    pr_department_description?: string;
    pr_is_active: boolean;
    pr_created_at?: string;
    pr_created_by?: string;
    pr_updated_at?: string;
    pr_updated_by?: string;
    employee_count?: number;
}


