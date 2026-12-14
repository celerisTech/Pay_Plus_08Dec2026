export const SQLITE_SCHEMA = `
-- Company Master
CREATE TABLE IF NOT EXISTS pr_company_master (
  pr_company_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_company_code TEXT UNIQUE,
  pr_company_name TEXT,
  pr_email TEXT,
  pr_phone TEXT,
  pr_website TEXT,
  pr_address_line1 TEXT,
  pr_address_line2 TEXT,
  pr_city TEXT,
  pr_district TEXT,
  pr_state TEXT,
  pr_country TEXT,
  pr_pincode TEXT,
  pr_pan_number TEXT,
  pr_gst_number TEXT,
  pr_pf_number TEXT,
  pr_esi_number TEXT,
  pr_incorporation_date DATE,
  pr_logo_url TEXT,
  pr_payslip_format INTEGER DEFAULT 1,
  pr_working_days_per_month INTEGER NOT NULL DEFAULT 0,
  pr_salary_calculation_basis TEXT DEFAULT 'calendar_days',
  pr_net_payable_rounding TEXT DEFAULT 'none',
  pr_salary_type TEXT DEFAULT 'Monthly',
  pr_auto_sunday_week_off INTEGER DEFAULT 0,
  pr_auto_sunday_week_off_until TEXT DEFAULT NULL,
  pr_auto_sunday_week_off_history TEXT DEFAULT NULL,
  pr_full_day_hours DECIMAL(4,2) DEFAULT 0.00,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  pr_is_active INTEGER DEFAULT 1,
  pr_enable_24h_duty_split INTEGER NOT NULL DEFAULT 0,
  pr_protect_manual_attendance_sync INTEGER NOT NULL DEFAULT 0
);

-- Department Master
CREATE TABLE IF NOT EXISTS pr_department_master (
  pr_department_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_company_id INTEGER,
  pr_department_code TEXT,
  pr_department_name TEXT,
  pr_department_description TEXT,
  pr_is_active INTEGER DEFAULT 1,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  FOREIGN KEY (pr_company_id) REFERENCES pr_company_master (pr_company_id)
);

-- Department Subcategory Master
CREATE TABLE IF NOT EXISTS pr_department_subcategory_master (
  pr_subcategory_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_company_id INTEGER,
  pr_department_id INTEGER,
  pr_subcategory_code TEXT,
  pr_subcategory_name TEXT,
  pr_subcategory_description TEXT,
  pr_is_active INTEGER DEFAULT 1,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  FOREIGN KEY (pr_company_id) REFERENCES pr_company_master (pr_company_id),
  FOREIGN KEY (pr_department_id) REFERENCES pr_department_master (pr_department_id)
);

-- Designation Master
CREATE TABLE IF NOT EXISTS pr_designation_master (
  pr_designation_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_company_id INTEGER,
  pr_department_id INTEGER,
  pr_designation_code TEXT,
  pr_designation_name TEXT,
  pr_level_no TEXT,
  pr_is_active INTEGER DEFAULT 1,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  FOREIGN KEY (pr_company_id) REFERENCES pr_company_master (pr_company_id),
  FOREIGN KEY (pr_department_id) REFERENCES pr_department_master (pr_department_id)
);

-- Employee Master (Fixed to allow same pr_employee_id across companies)
CREATE TABLE IF NOT EXISTS pr_employee_master (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_employee_id INTEGER NOT NULL,
  pr_company_id INTEGER NOT NULL,
  pr_employee_code TEXT UNIQUE,
  pr_first_name TEXT,
  pr_middle_name TEXT,
  pr_last_name TEXT,
  pr_gender TEXT, -- MALE, FEMALE, OTHER
  pr_dob DATE,
  pr_blood_group TEXT,
  pr_email TEXT,
  pr_phone TEXT,
  pr_emergency_contact TEXT,
  pr_department_id INTEGER,
  pr_subcategory_id INTEGER,
  pr_designation_id INTEGER,
  pr_employee_type TEXT, -- PERMANENT, TEMPORARY, CONTRACT, DAILY_WAGE, DRIVER
  pr_salary_type TEXT, -- MONTHLY, DAILY, HOURLY, TRIP
  pr_date_of_joining DATE,
  pr_date_of_releaving DATE,
  pr_employment_status TEXT, -- ACTIVE, INACTIVE, RESIGNED, TERMINATED
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  pr_is_active INTEGER DEFAULT 1,
  pr_has_previous_experience INTEGER DEFAULT 0,
  pr_salary_currency TEXT,
  pr_license_expiry DATE,
    pr_photo TEXT,
  pr_reason_for_leaving TEXT,
  pr_license_number TEXT,
  pr_ot_applicable TEXT DEFAULT 'NO',
  pr_reporting_to INTEGER DEFAULT NULL,
  UNIQUE(pr_company_id, pr_employee_id),
  FOREIGN KEY (pr_company_id) REFERENCES pr_company_master (pr_company_id),
  FOREIGN KEY (pr_department_id) REFERENCES pr_department_master (pr_department_id),
  FOREIGN KEY (pr_subcategory_id) REFERENCES pr_department_subcategory_master (pr_subcategory_id),
  FOREIGN KEY (pr_designation_id) REFERENCES pr_designation_master (pr_designation_id)
);

-- Users
CREATE TABLE IF NOT EXISTS pr_users (
  pr_user_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_company_id INTEGER,
  pr_employee_id INTEGER,
  pr_username TEXT UNIQUE,
  pr_email TEXT UNIQUE,
  pr_phone TEXT,
  pr_password_hash TEXT NOT NULL,
  pr_role TEXT NOT NULL, -- SUPER_ADMIN, COMPANY_ADMIN, HR, MANAGER, EMPLOYEE
  pr_last_login DATETIME,
  pr_login_attempts INTEGER DEFAULT 0,
  pr_is_locked INTEGER DEFAULT 0,
  pr_is_active INTEGER DEFAULT 1,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  FOREIGN KEY (pr_company_id) REFERENCES pr_company_master (pr_company_id),
  FOREIGN KEY (pr_employee_id) REFERENCES pr_employee_master (id)
);

-- Shift Master
CREATE TABLE IF NOT EXISTS pr_shift_master (
  pr_shift_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_company_id INTEGER,
  pr_shift_code TEXT,
  pr_shift_name TEXT,
  pr_start_time TEXT,
  pr_end_time TEXT,
  pr_grace_in_minutes INTEGER DEFAULT 0,
  pr_grace_out_minutes INTEGER DEFAULT 0,
  pr_break_minutes INTEGER DEFAULT 0,
  pr_is_night_shift INTEGER DEFAULT 0,
  pr_is_active INTEGER DEFAULT 1,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  FOREIGN KEY (pr_company_id) REFERENCES pr_company_master (pr_company_id)
);

-- Shift Assignment
CREATE TABLE IF NOT EXISTS pr_shift_assignment (
  pr_shift_assignment_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_company_id INTEGER NOT NULL,
  pr_employee_id INTEGER NOT NULL,
  pr_shift_id INTEGER NOT NULL,
  pr_from_date DATE NOT NULL,
  pr_to_date DATE NOT NULL,
  pr_is_temporary INTEGER DEFAULT 0,
  pr_is_active INTEGER DEFAULT 1,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  FOREIGN KEY (pr_company_id) REFERENCES pr_company_master (pr_company_id),
  FOREIGN KEY (pr_employee_id) REFERENCES pr_employee_master (id),
  FOREIGN KEY (pr_shift_id) REFERENCES pr_shift_master (pr_shift_id)
);

-- Attendance
CREATE TABLE IF NOT EXISTS pr_attendance (
  pr_attendance_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_employee_id INTEGER,
  pr_company_id INTEGER NOT NULL,
  pr_attendance_date DATE,
  pr_check_in TEXT,
  pr_check_out TEXT,
  pr_work_hours DECIMAL(5,2),
  pr_full_day_hours DECIMAL(4,2),
  pr_overtime_hours DECIMAL(5,2),
  pr_status TEXT, -- PRESENT, ABSENT, HALF_DAY, LEAVE
  pr_is_late INTEGER NOT NULL DEFAULT 0,
  pr_is_early_exit INTEGER DEFAULT 0,
  pr_attendance_detail TEXT,
  pr_permission_usage_count TEXT,
  pr_late_occurrence_count TEXT,
  pr_early_exit_occurrence_count TEXT,
  pr_penalty_days DECIMAL(4,2) DEFAULT 0.00,
  pr_penalty_reason TEXT,
  pr_pre_penalty_status TEXT,
  pr_pre_penalty_ot_hours DECIMAL(5,2),
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  UNIQUE(pr_employee_id, pr_attendance_date),
  FOREIGN KEY (pr_employee_id) REFERENCES pr_employee_master (id)
);

-- Attendance Sessions
CREATE TABLE IF NOT EXISTS pr_attendance_sessions (
  pr_session_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_attendance_id INTEGER NOT NULL,
  pr_check_in TEXT,
  pr_check_out TEXT,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (pr_attendance_id) REFERENCES pr_attendance (pr_attendance_id) ON DELETE CASCADE
);

-- Attendance Penalty Logs
CREATE TABLE IF NOT EXISTS pr_attendance_penalty_logs (
  pr_penalty_log_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_company_id INTEGER NOT NULL,
  pr_employee_id INTEGER NOT NULL,
  pr_attendance_id INTEGER NOT NULL,
  pr_attendance_date DATE NOT NULL,
  pr_penalty_type TEXT NOT NULL,
  pr_cycle_target INTEGER NOT NULL DEFAULT 0,
  pr_occurrence_number INTEGER NOT NULL DEFAULT 0,
  pr_penalty_days DECIMAL(4,2) NOT NULL DEFAULT 0.00,
  pr_reason TEXT,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(pr_attendance_id, pr_penalty_type),
  FOREIGN KEY (pr_attendance_id) REFERENCES pr_attendance (pr_attendance_id) ON DELETE CASCADE
);

-- Biometric Logs
CREATE TABLE IF NOT EXISTS biometric_logs (
  biometric_log_id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER, -- Business ID
  pr_company_id INTEGER,
  log_time DATETIME,
  col1 TEXT,
  col2 TEXT,
  col3 TEXT,
  col4 TEXT,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(employee_id, pr_company_id, log_time)
);

-- Salary Structure
CREATE TABLE IF NOT EXISTS pr_salary_structure (
  pr_salary_structure_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_employee_id INTEGER,
  pr_ctc_annual DECIMAL(12,2),
  pr_ctc_monthly DECIMAL(12,2),
  pr_total_ctc DECIMAL(12,2),
  pr_tax_regime TEXT, -- OLD, NEW
  pr_basic_percent DECIMAL(5,2),
  pr_hra_percent DECIMAL(5,2),
  pr_da_percent DECIMAL(5,2),
  pr_lta_percent DECIMAL(5,2),
  pr_special_allowance_percent DECIMAL(5,2),
  pr_bonus_percent DECIMAL(5,2),
  pr_pf_percent DECIMAL(5,2),
  pr_pf_amount DECIMAL(10,2) DEFAULT 0.00,
  pr_pf_include_attendance INTEGER DEFAULT 1,
  pr_esi_percent DECIMAL(5,2),
  pr_esi_include_attendance INTEGER DEFAULT 1,
  pr_professional_tax DECIMAL(10,2),
  pr_effective_from DATE,
  pr_effective_to DATE,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_is_active INTEGER DEFAULT 1,
  pr_salary_type TEXT DEFAULT 'MONTHLY',
  pr_company_id INTEGER NOT NULL,
  FOREIGN KEY (pr_employee_id) REFERENCES pr_employee_master (id)
);

-- Overtime Rules
CREATE TABLE IF NOT EXISTS pr_overtime_rules (
  pr_ot_rule_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_company_id INTEGER NOT NULL,
  pr_employee_id INTEGER,
  pr_attendance_id INTEGER,
  pr_ot_date DATE,
  pr_min_working_hours DECIMAL(4,2),
  pr_max_ot_hours DECIMAL(4,2),
  pr_ot_rate_per_hour DECIMAL(10,2),
  pr_total_ot_amount DECIMAL(10,2) DEFAULT 0.00,
  pr_approval_required INTEGER DEFAULT 0,
  pr_ot_interval_minutes INTEGER DEFAULT NULL,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  FOREIGN KEY (pr_company_id) REFERENCES pr_company_master (pr_company_id),
  FOREIGN KEY (pr_employee_id) REFERENCES pr_employee_master (id)
);

-- Late Penalty Rules
CREATE TABLE IF NOT EXISTS pr_late_penalty_rules (
  pr_rule_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_company_id INTEGER NOT NULL,
  pr_max_permissions_count INTEGER DEFAULT 3,
  pr_permission_penalty_days DECIMAL(4,2) DEFAULT 0.5,
  pr_late_grace_period_minutes INTEGER DEFAULT 5,
  pr_early_exit_grace_period_minutes INTEGER DEFAULT 0,
  pr_late_occurrence_threshold INTEGER DEFAULT 3,
  pr_early_exit_occurrence_threshold INTEGER DEFAULT 3,
  pr_permission_exceeded_action TEXT DEFAULT 'LATE_ONLY',
  pr_is_active INTEGER DEFAULT 1,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  FOREIGN KEY (pr_company_id) REFERENCES pr_company_master (pr_company_id)
);

-- Leave Types
CREATE TABLE IF NOT EXISTS pr_leave_type_master (
  pr_leave_type_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_company_id INTEGER,
  pr_leave_code TEXT,
  pr_leave_name TEXT,
  pr_is_paid INTEGER DEFAULT 1,
  pr_max_per_year INTEGER DEFAULT 0,
  pr_max_per_month INTEGER DEFAULT 0,
  pr_carry_forward_allowed INTEGER DEFAULT 0,
  pr_requires_approval INTEGER DEFAULT 1,
  pr_is_active INTEGER DEFAULT 1,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  UNIQUE(pr_company_id, pr_leave_code)
);

-- Leave Allocation
CREATE TABLE IF NOT EXISTS pr_leave_allocation (
  pr_leave_allocation_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_employee_id INTEGER,
  pr_company_id INTEGER,
  pr_leave_type_id INTEGER,
  pr_total_leaves DECIMAL(5,2),
  pr_used_leaves DECIMAL(5,2) DEFAULT 0.00,
  pr_leave_category TEXT, -- Sick, Casual, etc.
  pr_from_date DATE,
  pr_to_date DATE,
  pr_reason TEXT,
  pr_is_paid INTEGER DEFAULT 1,
  pr_deduct_from_leave_balance INTEGER DEFAULT 1,
  pr_approval_required INTEGER DEFAULT 0,
  pr_approved_by INTEGER,
  pr_approved_at DATETIME,
  pr_remarks TEXT,
  pr_is_active INTEGER DEFAULT 1,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  FOREIGN KEY (pr_employee_id) REFERENCES pr_employee_master (id),
  FOREIGN KEY (pr_leave_type_id) REFERENCES pr_leave_type_master (pr_leave_type_id)
);

-- Employee Leave Entitlement (Annual counts)
CREATE TABLE IF NOT EXISTS pr_employee_leave_entitlement (
  pr_entitlement_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_employee_id INTEGER,
  pr_company_id INTEGER NOT NULL,
  pr_leave_type_id INTEGER,
  pr_year INTEGER NOT NULL,
  pr_total_allocated INTEGER NOT NULL DEFAULT 0,
  pr_used INTEGER NOT NULL DEFAULT 0,
  pr_balance INTEGER NOT NULL DEFAULT 0,
  pr_is_active INTEGER DEFAULT 1,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  UNIQUE(pr_employee_id, pr_leave_type_id, pr_year),
  FOREIGN KEY (pr_employee_id) REFERENCES pr_employee_master (id),
  FOREIGN KEY (pr_leave_type_id) REFERENCES pr_leave_type_master (pr_leave_type_id)
);

-- Leave Request
CREATE TABLE IF NOT EXISTS pr_leave_request (
  pr_leave_request_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_employee_id INTEGER,
  pr_company_id INTEGER,
  pr_leave_type_id INTEGER,
  pr_from_date DATE,
  pr_to_date DATE,
  pr_total_days DECIMAL(5,2),
  pr_leave_duration TEXT DEFAULT 'Full Day',
  pr_reason TEXT,
  pr_status TEXT, -- PENDING, APPROVED, REJECTED
  pr_approved_by TEXT,
  pr_approved_at DATETIME,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  FOREIGN KEY (pr_employee_id) REFERENCES pr_employee_master (id),
  FOREIGN KEY (pr_leave_type_id) REFERENCES pr_leave_type_master (pr_leave_type_id)
);

-- Payroll
CREATE TABLE IF NOT EXISTS pr_payroll (
  pr_payroll_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_company_id INTEGER,
  pr_employee_id INTEGER,
  pr_salary_structure_id INTEGER,
  pr_payroll_month TEXT, -- YYYY-MM or YYYY-MM-DD to YYYY-MM-DD
  pr_payroll_type TEXT DEFAULT 'MONTHLY',
  pr_deduction_basis TEXT DEFAULT 'TOTAL_SALARY',
  pr_from_date TEXT,
  pr_to_date TEXT,
  pr_total_work_hours DECIMAL(10,2) DEFAULT 0.00,
  pr_regular_work_hours DECIMAL(10,2) DEFAULT 0.00,
  pr_hourly_rate DECIMAL(10,2) DEFAULT 0.00,
  pr_total_working_days INTEGER,
  pr_present_days DECIMAL(5,2),
  pr_lop_days DECIMAL(5,2),
  pr_full_present_days DECIMAL(5,2) DEFAULT 0.00,
  pr_half_days DECIMAL(5,2) DEFAULT 0.00,
  pr_week_off_days DECIMAL(5,2) DEFAULT 0.00,
  pr_paid_leave_days DECIMAL(5,2) DEFAULT 0.00,
  pr_eligible_paid_leave_days DECIMAL(5,2) DEFAULT 0.00,
  pr_actual_present_days DECIMAL(5,2) DEFAULT 0.00,
  pr_absent_days DECIMAL(5,2) DEFAULT 0.00,
  pr_unpaid_leave_days DECIMAL(5,2) DEFAULT 0.00,
  pr_late_penalty_days DECIMAL(5,2) DEFAULT 0.00,
  pr_daily_gross_rate DECIMAL(12,2) DEFAULT 0.00,
  pr_lop_deduction DECIMAL(12,2) DEFAULT 0.00,
  pr_basic_salary DECIMAL(12,2),
  pr_hra DECIMAL(12,2),
  pr_conveyance DECIMAL(12,2) DEFAULT 0.00,
  pr_medical DECIMAL(12,2) DEFAULT 0.00,
  pr_da DECIMAL(12,2),
  pr_lta DECIMAL(12,2),
  pr_special_allowance DECIMAL(12,2),
  pr_bonus DECIMAL(12,2),
  pr_ot_amount DECIMAL(12,2),
  pr_ot_hours DECIMAL(10,2) DEFAULT 0.00,
  pr_ot_rate_per_hour DECIMAL(10,2) DEFAULT 0.00,
  pr_system_ot_hours DECIMAL(10,2) DEFAULT 0.00,
  pr_system_ot_amount DECIMAL(12,2) DEFAULT 0.00,
  pr_incentive_amount DECIMAL(12,2) DEFAULT 0.00,
  pr_custom_deduction_amount DECIMAL(12,2) DEFAULT 0.00,
  pr_split_amount DECIMAL(12,2) DEFAULT 0.00,
  pr_split_amount_1 DECIMAL(12,2) DEFAULT 0.00,
  pr_split_amount_2 DECIMAL(12,2) DEFAULT 0.00,
  pr_remaining_amount DECIMAL(12,2) DEFAULT 0.00,
  pr_pf_employee DECIMAL(12,2),
  pr_esi_employee DECIMAL(12,2),
  pr_professional_tax DECIMAL(12,2),
  pr_income_tax DECIMAL(12,2),
  pr_pf_employer DECIMAL(12,2),
  pr_esi_employer DECIMAL(12,2),
  pr_total_deductions DECIMAL(12,2),
  pr_gross_salary DECIMAL(12,2),
  pr_net_salary DECIMAL(12,2),
  pr_ctc_monthly DECIMAL(12,2),
  pr_advance_deduction DECIMAL(12,2) DEFAULT 0.00,
  pr_mess_fees DECIMAL(12,2) DEFAULT 0.00,
  pr_advance_payment DECIMAL(12,2) DEFAULT 0.00,
  pr_payroll_status TEXT, -- GENERATED, APPROVED, PAID
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  FOREIGN KEY (pr_employee_id) REFERENCES pr_employee_master (id),
  FOREIGN KEY (pr_salary_structure_id) REFERENCES pr_salary_structure (pr_salary_structure_id)
);

-- Incentive Type Master
CREATE TABLE IF NOT EXISTS pr_incentive_type_master (
  pr_incentive_type_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_company_id INTEGER,
  pr_incentive_type_code TEXT NOT NULL,
  pr_incentive_type_name TEXT NOT NULL,
  pr_description TEXT,
  pr_is_active INTEGER DEFAULT 1,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  UNIQUE(pr_company_id, pr_incentive_type_code)
);

-- Incentive
CREATE TABLE IF NOT EXISTS pr_incentive (
  pr_incentive_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_employee_id INTEGER,
  pr_incentive_type_id INTEGER,
  pr_incentive_month TEXT, -- YYYY-MM
  pr_incentive_amount DECIMAL(12,2),
  pr_status TEXT, -- PENDING, APPROVED, REJECTED
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  FOREIGN KEY (pr_employee_id) REFERENCES pr_employee_master (id),
  FOREIGN KEY (pr_incentive_type_id) REFERENCES pr_incentive_type_master (pr_incentive_type_id)
);

-- Deduction Type Master
CREATE TABLE IF NOT EXISTS pr_deduction_type_master (
  pr_deduction_type_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_company_id INTEGER,
  pr_deduction_type_code TEXT NOT NULL,
  pr_deduction_type_name TEXT NOT NULL,
  pr_description TEXT,
  pr_is_active INTEGER DEFAULT 1,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  UNIQUE(pr_company_id, pr_deduction_type_code)
);

-- Deduction
CREATE TABLE IF NOT EXISTS pr_deduction (
  pr_deduction_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_employee_id INTEGER,
  pr_deduction_type_id INTEGER,
  pr_deduction_month TEXT, -- YYYY-MM
  pr_deduction_amount DECIMAL(12,2),
  pr_status TEXT,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  pr_company_id INTEGER NOT NULL,
  pr_deduction_type TEXT,
  pr_reason TEXT,
  pr_approved_by TEXT,
  pr_approved_at DATETIME,
  pr_payroll_id INTEGER,
  FOREIGN KEY (pr_employee_id) REFERENCES pr_employee_master (id),
  FOREIGN KEY (pr_deduction_type_id) REFERENCES pr_deduction_type_master (pr_deduction_type_id)
);

-- Bank Details
CREATE TABLE IF NOT EXISTS pr_employee_bank_details (
  pr_bank_detail_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_employee_id INTEGER,
  pr_bank_name TEXT,
  pr_branch_name TEXT,
  pr_account_number TEXT,
  pr_ifsc_code TEXT,
  pr_upi_number TEXT,
  pr_esi_number TEXT,
  pr_pf_number TEXT,
  pr_pf_uan_number TEXT,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  FOREIGN KEY (pr_employee_id) REFERENCES pr_employee_master (id)
);

CREATE TABLE IF NOT EXISTS pr_company_bank_details (
  pr_bank_detail_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_company_id INTEGER,
  pr_bank_name TEXT,
  pr_branch_name TEXT,
  pr_account_number TEXT,
  pr_ifsc_code TEXT,
  pr_upi_number TEXT,
  pr_to_designation TEXT,
  pr_to_bank_name TEXT,
  pr_to_branch_name TEXT,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  FOREIGN KEY (pr_company_id) REFERENCES pr_company_master (pr_company_id)
);

-- Role and Permissions
CREATE TABLE IF NOT EXISTS pr_permission_master (
  pr_permission_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_company_id INTEGER,
  pr_permission_code TEXT,
  pr_permission_name TEXT,
  pr_module_name TEXT,
  pr_description TEXT,
  pr_max_minutes_per_month INTEGER DEFAULT 0,
  pr_max_count_per_month INTEGER DEFAULT 0,
  pr_is_active INTEGER DEFAULT 1,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_modified_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_modified_by TEXT,
  FOREIGN KEY (pr_company_id) REFERENCES pr_company_master (pr_company_id)
);

CREATE TABLE IF NOT EXISTS pr_role_permission (
  pr_role_permission_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_role_name TEXT,
  pr_permission_id INTEGER,
  pr_can_view INTEGER DEFAULT 0,
  pr_can_create INTEGER DEFAULT 0,
  pr_can_edit INTEGER DEFAULT 0,
  pr_can_delete INTEGER DEFAULT 0,
  FOREIGN KEY (pr_permission_id) REFERENCES pr_permission_master (pr_permission_id)
);

CREATE TABLE IF NOT EXISTS roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL
);

CREATE TABLE IF NOT EXISTS user_roles (
  user_id INTEGER NOT NULL,
  role_id INTEGER NOT NULL,
  PRIMARY KEY (user_id, role_id),
  FOREIGN KEY (role_id) REFERENCES roles(id)
);

-- Driver Trips
CREATE TABLE IF NOT EXISTS pr_trip_master (
  pr_trip_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_company_id INTEGER,
  pr_driver_employee_id INTEGER,
  pr_trip_date DATE,
  pr_vehicle_no TEXT,
  pr_trip_end_date DATE,
  pr_from_location TEXT,
  pr_to_location TEXT,
  pr_start_time TEXT,
  pr_end_time TEXT,
  pr_start_km DECIMAL(10,2),
  pr_end_km DECIMAL(10,2),
  pr_total_km DECIMAL(10,2),
  pr_trip_purpose TEXT,
  pr_trip_status TEXT,
  pr_driver_amount DECIMAL(10,2),
  pr_salary_status TEXT,
  pr_fuel_cost DECIMAL(10,2),
  pr_other_expenses DECIMAL(10,2),
  pr_status TEXT, -- PENDING, COMPLETED, CANCELLED
  pr_remarks TEXT,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_updated_by TEXT,
  FOREIGN KEY (pr_company_id) REFERENCES pr_company_master (pr_company_id),
  FOREIGN KEY (pr_driver_employee_id) REFERENCES pr_employee_master (id)
);

-- Permission Entry
CREATE TABLE IF NOT EXISTS pr_permission_entry (
  pr_permission_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_employee_id INTEGER NOT NULL,
  pr_date DATE NOT NULL,
  pr_from_time TEXT,
  pr_to_time TEXT,
  pr_duration_minutes INTEGER,
  pr_reason TEXT,
  pr_permission_category_id INTEGER,
  pr_status TEXT DEFAULT 'APPROVED',
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (pr_employee_id) REFERENCES pr_employee_master (id),
  FOREIGN KEY (pr_permission_category_id) REFERENCES pr_permission_master (pr_permission_id)
);

-- Employee ITD (Income Tax Declarations)
CREATE TABLE IF NOT EXISTS pr_employee_itd (
  pr_itd_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_employee_id INTEGER NOT NULL,
  pr_financial_year TEXT NOT NULL,
  pr_regime TEXT DEFAULT 'NEW',
  pr_80c_amount DECIMAL(12,2) DEFAULT 0,
  pr_80d_amount DECIMAL(12,2) DEFAULT 0,
  pr_hra_amount DECIMAL(12,2) DEFAULT 0,
  pr_lta_amount DECIMAL(12,2) DEFAULT 0,
  pr_other_deductions DECIMAL(12,2) DEFAULT 0,
  pr_total_amount DECIMAL(12,2) DEFAULT 0,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (pr_employee_id) REFERENCES pr_employee_master (id)
);

-- Employee Address
CREATE TABLE IF NOT EXISTS pr_employee_address (
  pr_address_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_employee_id INTEGER NOT NULL,
  pr_address_type TEXT,
  pr_address_line1 TEXT,
  pr_address_line2 TEXT,
  pr_city TEXT,
  pr_district TEXT,
  pr_state TEXT,
  pr_country TEXT,
  pr_pincode TEXT,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  FOREIGN KEY (pr_employee_id) REFERENCES pr_employee_master (id)
);

-- Employee Qualification
CREATE TABLE IF NOT EXISTS pr_employee_qualification (
  pr_qualification_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_employee_id INTEGER NOT NULL,
  pr_qualification_level TEXT,
  pr_degree_name TEXT,
  pr_specialization TEXT,
  pr_institution_name TEXT,
  pr_year_of_passing INTEGER,
  pr_percentage DECIMAL(5,2),
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  FOREIGN KEY (pr_employee_id) REFERENCES pr_employee_master (id)
);

-- Employee Experience
CREATE TABLE IF NOT EXISTS pr_employee_experience (
  pr_experience_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_employee_id INTEGER NOT NULL,
  pr_company_name TEXT,
  pr_department TEXT,
  pr_designation TEXT,
  pr_joining_date DATE,
  pr_exit_date DATE,
  pr_last_drawn_salary TEXT,
  pr_experience_years TEXT,
  pr_is_relevant INTEGER DEFAULT 1,
  pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_created_by TEXT,
  FOREIGN KEY (pr_employee_id) REFERENCES pr_employee_master (id)
);

-- Employee Documents
CREATE TABLE IF NOT EXISTS pr_employee_documents (
  pr_document_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_employee_id INTEGER NOT NULL,
  pr_document_type TEXT,
  pr_document_number TEXT,
  pr_file_path TEXT,
  pr_uploaded_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  pr_uploaded_by TEXT,
  pr_is_active INTEGER DEFAULT 1,
  FOREIGN KEY (pr_employee_id) REFERENCES pr_employee_master (id)
);

-- Face Templates
CREATE TABLE IF NOT EXISTS face_templates (
  template_id TEXT PRIMARY KEY,
  pr_company_id INTEGER,
  employee_id INTEGER,
  pose_label TEXT,
  embedding BLOB,
  model_version TEXT,
  quality_score REAL,
  frame_path TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Login History
CREATE TABLE IF NOT EXISTS pr_login_history (
  pr_login_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_company_id INTEGER,
  pr_user_id INTEGER,
  pr_employee_id INTEGER,
  pr_username TEXT,
  pr_phone TEXT,
  pr_role TEXT,
  pr_device_type TEXT NOT NULL DEFAULT 'DESKTOP',
  pr_login_status TEXT NOT NULL DEFAULT 'SUCCESS',
  pr_failure_reason TEXT,
  pr_ip_address TEXT,
  pr_user_agent TEXT,
  pr_db_name TEXT,
  pr_login_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  pr_logout_at DATETIME,
  total_activity_hours TEXT
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_login_user_time ON pr_login_history (pr_user_id, pr_login_at);
CREATE INDEX IF NOT EXISTS idx_login_company_time ON pr_login_history (pr_company_id, pr_login_at);
CREATE INDEX IF NOT EXISTS idx_login_status_time ON pr_login_history (pr_login_status, pr_login_at);
CREATE INDEX IF NOT EXISTS idx_face_templates_employee ON face_templates (employee_id);
CREATE INDEX IF NOT EXISTS idx_employee_active ON pr_employee_master (pr_is_active, pr_employment_status, pr_company_id);
CREATE INDEX IF NOT EXISTS idx_employee_company ON pr_employee_master (pr_company_id);
CREATE INDEX IF NOT EXISTS idx_salary_structure_active ON pr_salary_structure (pr_employee_id, pr_is_active);
CREATE INDEX IF NOT EXISTS idx_payroll_lookup ON pr_payroll (pr_employee_id, pr_payroll_month);
CREATE INDEX IF NOT EXISTS idx_attendance_lookup ON pr_attendance (pr_employee_id, pr_attendance_date);
CREATE INDEX IF NOT EXISTS idx_shift_assignment_lookup ON pr_shift_assignment (pr_employee_id, pr_from_date, pr_to_date);
CREATE INDEX IF NOT EXISTS idx_biometric_lookup ON biometric_logs (employee_id, pr_company_id, log_time);
CREATE INDEX IF NOT EXISTS idx_attendance_late_early ON pr_attendance (pr_employee_id, pr_attendance_date, pr_is_late, pr_is_early_exit);
CREATE INDEX IF NOT EXISTS idx_permission_date_status ON pr_permission_entry (pr_employee_id, pr_date, pr_status);
CREATE INDEX IF NOT EXISTS idx_leave_alloc_date ON pr_leave_allocation (pr_employee_id, pr_from_date, pr_to_date, pr_is_active);
CREATE INDEX IF NOT EXISTS idx_leave_req_date ON pr_leave_request (pr_employee_id, pr_from_date, pr_to_date, pr_status);
CREATE INDEX IF NOT EXISTS idx_late_penalty_active ON pr_late_penalty_rules (pr_company_id, pr_is_active);
`;


