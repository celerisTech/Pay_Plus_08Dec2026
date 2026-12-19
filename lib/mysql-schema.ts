export const MYSQL_SCHEMA = `SET FOREIGN_KEY_CHECKS = 0;

-- Table: pr_company_master
CREATE TABLE IF NOT EXISTS pr_company_master (

  \`pr_company_id\` int NOT NULL AUTO_INCREMENT,
  \`business_id\` int DEFAULT NULL,
  \`pr_company_code\` varchar(50) DEFAULT NULL,
  \`pr_company_name\` varchar(255) DEFAULT NULL,
  \`pr_email\` varchar(255) DEFAULT NULL,
  \`pr_phone\` varchar(50) DEFAULT NULL,
  \`pr_website\` varchar(255) DEFAULT NULL,
  \`pr_address_line1\` text,
  \`pr_address_line2\` text,
  \`pr_city\` varchar(100) DEFAULT NULL,
  \`pr_district\` varchar(100) DEFAULT NULL,
  \`pr_state\` varchar(100) DEFAULT NULL,
  \`pr_country\` varchar(100) DEFAULT NULL,
  \`pr_pincode\` varchar(20) DEFAULT NULL,
  \`pr_pan_number\` varchar(50) DEFAULT NULL,
  \`pr_tan_number\` varchar(20) DEFAULT NULL,
  \`pr_gst_number\` varchar(50) DEFAULT NULL,
  \`pr_pf_number\` varchar(100) DEFAULT NULL,
  \`pr_esi_number\` varchar(100) DEFAULT NULL,
  \`pr_esi_limit\` decimal(10,2) DEFAULT '21000.00',
  \`pr_esi_employer_percent\` decimal(5,2) DEFAULT '3.25',
  \`pr_incorporation_date\` date DEFAULT NULL,
  \`pr_logo_url\` longtext,
  \`pr_payslip_format\` int DEFAULT '1',
  \`pr_working_days_per_month\` int NOT NULL DEFAULT '0',
  \`pr_salary_calculation_basis\` varchar(50) DEFAULT 'calendar_days',
  \`pr_net_payable_rounding\` varchar(20) DEFAULT 'none',
  \`pr_auto_sunday_week_off\` tinyint(1) DEFAULT '0',
  \`pr_auto_sunday_week_off_until\` date DEFAULT NULL,
  \`pr_auto_sunday_week_off_history\` text DEFAULT NULL,
  \`pr_salary_prep_day\` int DEFAULT NULL,
  \`pr_salary_prep_month_type\` varchar(20) NOT NULL DEFAULT 'current',
  \`pr_salary_prep_week_day\` varchar(20) DEFAULT NULL,
  \`pr_daily_prep_cycle\` varchar(20) NOT NULL DEFAULT 'Monthly',
  \`pr_hourly_prep_cycle\` varchar(20) NOT NULL DEFAULT 'Monthly',
  \`pr_export_formats\` text DEFAULT NULL,
  \`pr_salary_components_config\` text DEFAULT NULL,
  \`pr_calc_toggle_prefs\` text DEFAULT NULL,
  \`pr_device_access\` varchar(50) NOT NULL DEFAULT 'MOBILE,DESKTOP',
  \`pr_full_day_hours\` decimal(4,2) DEFAULT '0.00',
  \`pr_theme_color\` varchar(50) DEFAULT '#1f2937',
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  \`pr_is_active\` tinyint DEFAULT '1',
  \`pr_business_type\` varchar(100) DEFAULT NULL,
  \`pr_enable_24h_duty_split\` tinyint(1) NOT NULL DEFAULT '0',
  \`pr_protect_manual_attendance_sync\` tinyint(1) NOT NULL DEFAULT '0',
  PRIMARY KEY (\`pr_company_id\`),
  UNIQUE KEY \`pr_company_code\` (\`pr_company_code\`),
  KEY \`idx_company_business_id\` (\`business_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: biometric_logs
CREATE TABLE IF NOT EXISTS biometric_logs (

  \`biometric_log_id\` int NOT NULL AUTO_INCREMENT,
  \`employee_id\` int DEFAULT NULL,
  \`pr_company_id\` int DEFAULT NULL,
  \`log_time\` datetime DEFAULT NULL,
  \`col1\` varchar(255) DEFAULT NULL,
  \`col2\` varchar(255) DEFAULT NULL,
  \`col3\` varchar(255) DEFAULT NULL,
  \`col4\` varchar(255) DEFAULT NULL,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`biometric_log_id\`),
  UNIQUE KEY \`employee_id\` (\`employee_id\`,\`pr_company_id\`,\`log_time\`),
  KEY \`idx_biometric_lookup\` (\`employee_id\`,\`pr_company_id\`,\`log_time\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_biometric_device_backups
CREATE TABLE IF NOT EXISTS pr_biometric_device_backups (
  \`id\` int NOT NULL AUTO_INCREMENT,
  \`backup_uuid\` varchar(36) DEFAULT NULL,
  \`pr_company_id\` int NOT NULL,
  \`device_ip\` varchar(50) NOT NULL,
  \`device_port\` int NOT NULL DEFAULT 4370,
  \`backup_timestamp\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`total_users\` int DEFAULT 0,
  \`total_logs\` int DEFAULT 0,
  \`total_templates\` int DEFAULT 0,
  \`backup_payload\` longtext NOT NULL,
  \`encryption_algorithm\` varchar(50) DEFAULT 'aes-256-gcm',
  \`key_version\` varchar(50) DEFAULT 'v1-legacy',
  \`algorithm_version\` varchar(50) DEFAULT NULL,
  \`checksum\` varchar(64) NOT NULL,
  \`backup_status\` enum('SUCCESS','PARTIAL','FAILED','NOT_VERIFIED') DEFAULT 'SUCCESS',
  \`created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`uq_backup_uuid\` (\`backup_uuid\`),
  KEY \`idx_bio_backup\` (\`pr_company_id\`, \`device_ip\`, \`backup_timestamp\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_biometric_resync_runs
CREATE TABLE IF NOT EXISTS pr_biometric_resync_runs (
  \`id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`device_ip\` varchar(50) NOT NULL,
  \`backup_id\` int DEFAULT NULL,
  \`current_phase\` enum('IDLE','PROBING','BACKING_UP','COMPLETED','FAILED') DEFAULT 'IDLE',
  \`execution_status\` enum('PENDING','RUNNING','SUCCESS','FAILED') DEFAULT 'PENDING',
  \`total_steps\` int DEFAULT 2,
  \`completed_steps\` int DEFAULT 0,
  \`error_message\` text DEFAULT NULL,
  \`started_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`completed_at\` datetime DEFAULT NULL,
  \`created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`),
  KEY \`idx_resync_runs\` (\`pr_company_id\`, \`device_ip\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: payroll_split_history
CREATE TABLE IF NOT EXISTS payroll_split_history (

  \`id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int NOT NULL,
  \`pr_payroll_month\` varchar(7) NOT NULL,
  \`pr_split_1_amount\` decimal(12,2) DEFAULT '0.00',
  \`pr_split_2_amount\` decimal(12,2) DEFAULT '0.00',
  \`pr_split_1_percent\` decimal(5,2) DEFAULT '0.00',
  \`pr_split_2_percent\` decimal(5,2) DEFAULT '0.00',
  \`pr_split_amount\` decimal(12,2) DEFAULT '0.00',
  \`pr_remaining_amount\` decimal(12,2) DEFAULT '0.00',
  \`pr_net_salary\` decimal(12,2) DEFAULT '0.00',
  \`changed_by\` varchar(100) DEFAULT NULL,
  \`changed_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`),
  KEY \`idx_payroll_split_history_emp\` (\`pr_employee_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_advance_deductions
CREATE TABLE IF NOT EXISTS pr_advance_deductions (

  \`pr_deduction_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int NOT NULL,
  \`pr_amount\` decimal(12,2) NOT NULL,
  \`pr_advance_type\` varchar(50) DEFAULT NULL,
  \`pr_from_date\` date NOT NULL,
  \`pr_to_date\` date NOT NULL,
  \`pr_description\` text,
  \`pr_status\` varchar(50) DEFAULT 'APPROVED',
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(255) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(255) DEFAULT NULL,
  \`pr_no_of_deductions\` int DEFAULT NULL,
  PRIMARY KEY (\`pr_deduction_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`pr_employee_id\` (\`pr_employee_id\`),
  CONSTRAINT \`pr_advance_deductions_ibfk_1\` FOREIGN KEY (\`pr_company_id\`) REFERENCES \`pr_company_master\` (\`pr_company_id\`),
  CONSTRAINT \`pr_advance_deductions_ibfk_2\` FOREIGN KEY (\`pr_employee_id\`) REFERENCES \`pr_employee_master\` (\`id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_advance_payments
CREATE TABLE IF NOT EXISTS pr_advance_payments (

  \`pr_advance_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int NOT NULL,
  \`pr_advance_type\` varchar(255) DEFAULT NULL,
  \`pr_amount\` decimal(12,2) NOT NULL,
  \`pr_date_given\` date NOT NULL,
  \`pr_description\` text,
  \`pr_status\` varchar(50) DEFAULT 'APPROVED',
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(255) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(255) DEFAULT NULL,
  \`pr_no_of_deductions\` int DEFAULT NULL,
  PRIMARY KEY (\`pr_advance_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`pr_employee_id\` (\`pr_employee_id\`),
  CONSTRAINT \`pr_advance_payments_ibfk_1\` FOREIGN KEY (\`pr_company_id\`) REFERENCES \`pr_company_master\` (\`pr_company_id\`),
  CONSTRAINT \`pr_advance_payments_ibfk_2\` FOREIGN KEY (\`pr_employee_id\`) REFERENCES \`pr_employee_master\` (\`id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_attendance
CREATE TABLE IF NOT EXISTS pr_attendance (

  \`pr_attendance_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_employee_id\` int DEFAULT NULL,
  \`pr_company_id\` int NOT NULL,
  \`pr_attendance_date\` date DEFAULT NULL,
  \`pr_check_in\` varchar(20) DEFAULT NULL,
  \`pr_check_out\` varchar(20) DEFAULT NULL,
  \`pr_work_hours\` decimal(5,2) DEFAULT NULL,
  \`pr_full_day_hours\` decimal(4,2) DEFAULT NULL,
  \`pr_overtime_hours\` decimal(5,2) DEFAULT NULL,
  \`pr_status\` varchar(50) DEFAULT NULL,
  \`pr_is_late\` tinyint NOT NULL DEFAULT '0',
  \`pr_is_early_exit\` tinyint DEFAULT '0',
  \`pr_attendance_detail\` text,
  \`pr_permission_usage_count\` varchar(255) DEFAULT NULL,
  \`pr_late_occurrence_count\` varchar(255) DEFAULT NULL,
  \`pr_early_exit_occurrence_count\` varchar(255) DEFAULT NULL,
  \`pr_penalty_days\` decimal(4,2) DEFAULT '0.00',
  \`pr_penalty_reason\` varchar(255) DEFAULT NULL,
  \`pr_pre_penalty_status\` varchar(50) DEFAULT NULL,
  \`pr_pre_penalty_ot_hours\` decimal(5,2) DEFAULT NULL,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  \`pr_punch_records\` text,
  \`pr_daily_rate\` decimal(10,2) DEFAULT NULL,
  \`pr_earned_salary\` decimal(10,2) DEFAULT NULL,
  PRIMARY KEY (\`pr_attendance_id\`),
  UNIQUE KEY \`pr_employee_id\` (\`pr_employee_id\`,\`pr_attendance_date\`),
  KEY \`idx_attendance_lookup\` (\`pr_employee_id\`,\`pr_attendance_date\`),
  KEY \`idx_attendance_late_early\` (\`pr_employee_id\`,\`pr_attendance_date\`,\`pr_is_late\`,\`pr_is_early_exit\`),
  KEY \`fk_attendance_emp_business\` (\`pr_company_id\`,\`pr_employee_id\`),
  CONSTRAINT \`fk_pr_attendance_business_code\` FOREIGN KEY (\`pr_employee_id\`) REFERENCES \`pr_employee_master\` (\`pr_employee_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_attendance_sessions
CREATE TABLE IF NOT EXISTS pr_attendance_sessions (

  \`pr_session_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_attendance_id\` int NOT NULL,
  \`pr_check_in\` varchar(20) DEFAULT NULL,
  \`pr_check_out\` varchar(20) DEFAULT NULL,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`pr_session_id\`),
  KEY \`pr_attendance_id\` (\`pr_attendance_id\`),
  CONSTRAINT \`pr_attendance_sessions_ibfk_1\` FOREIGN KEY (\`pr_attendance_id\`) REFERENCES \`pr_attendance\` (\`pr_attendance_id\`) ON DELETE CASCADE

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_attendance_penalty_logs
CREATE TABLE IF NOT EXISTS pr_attendance_penalty_logs (

  \`pr_penalty_log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int NOT NULL,
  \`pr_attendance_id\` int NOT NULL,
  \`pr_attendance_date\` date NOT NULL,
  \`pr_penalty_type\` varchar(20) NOT NULL,
  \`pr_cycle_target\` int NOT NULL DEFAULT '0',
  \`pr_occurrence_number\` int NOT NULL DEFAULT '0',
  \`pr_penalty_days\` decimal(4,2) NOT NULL DEFAULT '0.00',
  \`pr_reason\` varchar(255) DEFAULT NULL,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`pr_penalty_log_id\`),
  UNIQUE KEY \`uniq_penalty_att_type\` (\`pr_attendance_id\`,\`pr_penalty_type\`),
  KEY \`idx_penalty_emp_date\` (\`pr_company_id\`,\`pr_employee_id\`,\`pr_attendance_date\`),
  CONSTRAINT \`fk_penalty_att\` FOREIGN KEY (\`pr_attendance_id\`) REFERENCES \`pr_attendance\` (\`pr_attendance_id\`) ON DELETE CASCADE

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_company_bank_details
CREATE TABLE IF NOT EXISTS pr_company_bank_details (

  \`pr_bank_detail_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_bank_name\` varchar(255) DEFAULT NULL,
  \`pr_branch_name\` varchar(255) DEFAULT NULL,
  \`pr_account_number\` varchar(100) DEFAULT NULL,
  \`pr_ifsc_code\` varchar(50) DEFAULT NULL,
  \`pr_upi_number\` varchar(100) DEFAULT NULL,
  \`pr_branch_code\` varchar(100) DEFAULT NULL,
  \`pr_to_designation\` varchar(100) DEFAULT NULL,
  \`pr_to_bank_name\` varchar(255) DEFAULT NULL,
  \`pr_to_branch_name\` varchar(255) DEFAULT NULL,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  PRIMARY KEY (\`pr_bank_detail_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  CONSTRAINT \`pr_company_bank_details_ibfk_1\` FOREIGN KEY (\`pr_company_id\`) REFERENCES \`pr_company_master\` (\`pr_company_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_deduction
CREATE TABLE IF NOT EXISTS pr_deduction (

  \`pr_deduction_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_employee_id\` int DEFAULT NULL,
  \`pr_deduction_type_id\` int DEFAULT NULL,
  \`pr_deduction_month\` varchar(50) DEFAULT NULL,
  \`pr_deduction_amount\` decimal(12,2) DEFAULT NULL,
  \`pr_status\` varchar(50) DEFAULT NULL,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  \`pr_company_id\` int NOT NULL,
  \`pr_deduction_type\` varchar(255) DEFAULT NULL,
  \`pr_reason\` text,
  \`pr_approved_by\` varchar(100) DEFAULT NULL,
  \`pr_approved_at\` datetime DEFAULT NULL,
  \`pr_payroll_id\` int DEFAULT NULL,
  PRIMARY KEY (\`pr_deduction_id\`),
  KEY \`pr_employee_id\` (\`pr_employee_id\`),
  KEY \`pr_deduction_type_id\` (\`pr_deduction_type_id\`),
  CONSTRAINT \`pr_deduction_ibfk_1\` FOREIGN KEY (\`pr_employee_id\`) REFERENCES \`pr_employee_master\` (\`id\`),
  CONSTRAINT \`pr_deduction_ibfk_2\` FOREIGN KEY (\`pr_deduction_type_id\`) REFERENCES \`pr_deduction_type_master\` (\`pr_deduction_type_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_deduction_type_master
CREATE TABLE IF NOT EXISTS pr_deduction_type_master (

  \`pr_deduction_type_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_deduction_type_code\` varchar(50) NOT NULL,
  \`pr_deduction_type_name\` varchar(255) NOT NULL,
  \`pr_description\` text,
  \`pr_is_active\` tinyint DEFAULT '1',
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  PRIMARY KEY (\`pr_deduction_type_id\`),
  UNIQUE KEY \`pr_company_id\` (\`pr_company_id\`,\`pr_deduction_type_code\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_department_master
CREATE TABLE IF NOT EXISTS pr_department_master (

  \`pr_department_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_department_code\` varchar(50) DEFAULT NULL,
  \`pr_department_name\` varchar(255) DEFAULT NULL,
  \`pr_department_description\` text,
  \`pr_is_active\` tinyint DEFAULT '1',
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  PRIMARY KEY (\`pr_department_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  CONSTRAINT \`pr_department_master_ibfk_1\` FOREIGN KEY (\`pr_company_id\`) REFERENCES \`pr_company_master\` (\`pr_company_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_department_subcategory_master
CREATE TABLE IF NOT EXISTS pr_department_subcategory_master (

  \`pr_subcategory_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_department_id\` int DEFAULT NULL,
  \`pr_subcategory_code\` varchar(50) DEFAULT NULL,
  \`pr_subcategory_name\` varchar(255) DEFAULT NULL,
  \`pr_subcategory_description\` text,
  \`pr_is_active\` tinyint DEFAULT '1',
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  PRIMARY KEY (\`pr_subcategory_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`pr_department_id\` (\`pr_department_id\`),
  CONSTRAINT \`pr_department_subcategory_master_ibfk_1\` FOREIGN KEY (\`pr_company_id\`) REFERENCES \`pr_company_master\` (\`pr_company_id\`),
  CONSTRAINT \`pr_department_subcategory_master_ibfk_2\` FOREIGN KEY (\`pr_department_id\`) REFERENCES \`pr_department_master\` (\`pr_department_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_designation_master
CREATE TABLE IF NOT EXISTS pr_designation_master (

  \`pr_designation_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_department_id\` int DEFAULT NULL,
  \`pr_designation_code\` varchar(50) DEFAULT NULL,
  \`pr_designation_name\` varchar(255) DEFAULT NULL,
  \`pr_level_no\` varchar(50) DEFAULT NULL,
  \`pr_is_active\` tinyint DEFAULT '1',
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  PRIMARY KEY (\`pr_designation_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`pr_department_id\` (\`pr_department_id\`),
  CONSTRAINT \`pr_designation_master_ibfk_1\` FOREIGN KEY (\`pr_company_id\`) REFERENCES \`pr_company_master\` (\`pr_company_id\`),
  CONSTRAINT \`pr_designation_master_ibfk_2\` FOREIGN KEY (\`pr_department_id\`) REFERENCES \`pr_department_master\` (\`pr_department_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_employee_address
CREATE TABLE IF NOT EXISTS pr_employee_address (

  \`pr_address_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int NOT NULL,
  \`pr_address_type\` varchar(50) DEFAULT NULL,
  \`pr_address_line1\` text,
  \`pr_address_line2\` text,
  \`pr_city\` varchar(100) DEFAULT NULL,
  \`pr_district\` varchar(100) DEFAULT NULL,
  \`pr_state\` varchar(100) DEFAULT NULL,
  \`pr_country\` varchar(100) DEFAULT NULL,
  \`pr_pincode\` varchar(20) DEFAULT NULL,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  PRIMARY KEY (\`pr_address_id\`),
  KEY \`pr_employee_id\` (\`pr_employee_id\`),
  CONSTRAINT \`fk_pr_employee_address_business_code\` FOREIGN KEY (\`pr_employee_id\`) REFERENCES \`pr_employee_master\` (\`pr_employee_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_employee_bank_details
CREATE TABLE IF NOT EXISTS pr_employee_bank_details (

  \`pr_bank_detail_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`pr_bank_name\` varchar(255) DEFAULT NULL,
  \`pr_branch_name\` varchar(255) DEFAULT NULL,
  \`pr_account_number\` varchar(100) DEFAULT NULL,
  \`pr_ifsc_code\` varchar(50) DEFAULT NULL,
  \`pr_upi_number\` varchar(100) DEFAULT NULL,
  \`pr_bank_code\` varchar(100) DEFAULT NULL,
  \`pr_bank_type\` varchar(50) DEFAULT NULL,
  \`pr_esi_number\` varchar(100) DEFAULT NULL,
  \`pr_pf_number\` varchar(100) DEFAULT NULL,
  \`pr_pf_uan_number\` varchar(100) DEFAULT NULL,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  PRIMARY KEY (\`pr_bank_detail_id\`),
  KEY \`pr_employee_id\` (\`pr_employee_id\`),
  CONSTRAINT \`fk_pr_employee_bank_details_business_code\` FOREIGN KEY (\`pr_employee_id\`) REFERENCES \`pr_employee_master\` (\`pr_employee_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_employee_documents
CREATE TABLE IF NOT EXISTS pr_employee_documents (

  \`pr_document_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int NOT NULL,
  \`pr_document_type\` varchar(100) DEFAULT NULL,
  \`pr_document_number\` varchar(100) DEFAULT NULL,
  \`pr_file_path\` longtext,
  \`pr_uploaded_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_uploaded_by\` varchar(100) DEFAULT NULL,
  \`pr_is_active\` tinyint DEFAULT '1',
  PRIMARY KEY (\`pr_document_id\`),
  KEY \`pr_employee_id\` (\`pr_employee_id\`),
  CONSTRAINT \`fk_pr_employee_documents_business_code\` FOREIGN KEY (\`pr_employee_id\`) REFERENCES \`pr_employee_master\` (\`pr_employee_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_employee_experience
CREATE TABLE IF NOT EXISTS pr_employee_experience (

  \`pr_experience_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int NOT NULL,
  \`pr_company_name\` varchar(255) DEFAULT NULL,
  \`pr_department\` varchar(100) DEFAULT NULL,
  \`pr_designation\` varchar(100) DEFAULT NULL,
  \`pr_joining_date\` date DEFAULT NULL,
  \`pr_exit_date\` date DEFAULT NULL,
  \`pr_last_drawn_salary\` varchar(50) DEFAULT NULL,
  \`pr_experience_years\` varchar(50) DEFAULT NULL,
  \`pr_is_relevant\` tinyint DEFAULT '1',
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  PRIMARY KEY (\`pr_experience_id\`),
  KEY \`pr_employee_id\` (\`pr_employee_id\`),
  CONSTRAINT \`fk_pr_employee_experience_business_code\` FOREIGN KEY (\`pr_employee_id\`) REFERENCES \`pr_employee_master\` (\`pr_employee_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_employee_itd
CREATE TABLE IF NOT EXISTS pr_employee_itd (

  \`pr_itd_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int NOT NULL,
  \`pr_financial_year\` varchar(20) NOT NULL,
  \`pr_regime\` varchar(10) DEFAULT 'NEW',
  \`pr_80c_amount\` decimal(12,2) DEFAULT '0.00',
  \`pr_80d_amount\` decimal(12,2) DEFAULT '0.00',
  \`pr_hra_amount\` decimal(12,2) DEFAULT '0.00',
  \`pr_lta_amount\` decimal(12,2) DEFAULT '0.00',
  \`pr_other_deductions\` decimal(12,2) DEFAULT '0.00',
  \`pr_total_amount\` decimal(12,2) DEFAULT '0.00',
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`pr_itd_id\`),
  KEY \`pr_employee_id\` (\`pr_employee_id\`),
  CONSTRAINT \`fk_pr_employee_itd_business_code\` FOREIGN KEY (\`pr_employee_id\`) REFERENCES \`pr_employee_master\` (\`pr_employee_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_employee_leave_entitlement
CREATE TABLE IF NOT EXISTS pr_employee_leave_entitlement (

  \`pr_entitlement_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_employee_id\` int DEFAULT NULL,
  \`pr_company_id\` int NOT NULL,
  \`pr_leave_type_id\` int DEFAULT NULL,
  \`pr_year\` int NOT NULL,
  \`pr_total_allocated\` decimal(10,2) NOT NULL DEFAULT '0.00',
  \`pr_used\` decimal(10,2) NOT NULL DEFAULT '0.00',
  \`pr_balance\` decimal(10,2) NOT NULL DEFAULT '0.00',
  \`pr_is_active\` tinyint DEFAULT '1',
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  PRIMARY KEY (\`pr_entitlement_id\`),
  UNIQUE KEY \`pr_employee_id\` (\`pr_employee_id\`,\`pr_leave_type_id\`,\`pr_year\`),
  KEY \`pr_leave_type_id\` (\`pr_leave_type_id\`),
  CONSTRAINT \`fk_pr_employee_leave_entitlement_business_code\` FOREIGN KEY (\`pr_employee_id\`) REFERENCES \`pr_employee_master\` (\`pr_employee_id\`),
  CONSTRAINT \`pr_employee_leave_entitlement_ibfk_2\` FOREIGN KEY (\`pr_leave_type_id\`) REFERENCES \`pr_leave_type_master\` (\`pr_leave_type_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_employee_master
CREATE TABLE IF NOT EXISTS pr_employee_master (
  \`id\` int NOT NULL,
  \`pr_employee_id\` int NOT NULL,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_code\` varchar(50) DEFAULT NULL,
  \`pr_first_name\` varchar(255) DEFAULT NULL,
  \`pr_middle_name\` varchar(255) DEFAULT NULL,
  \`pr_last_name\` varchar(255) DEFAULT NULL,
  \`pr_gender\` enum('MALE','FEMALE','OTHER') DEFAULT NULL,
  \`pr_dob\` date DEFAULT NULL,
  \`pr_blood_group\` varchar(10) DEFAULT NULL,
  \`pr_email\` varchar(255) DEFAULT NULL,
  \`pr_phone\` varchar(50) DEFAULT NULL,
  \`pr_emergency_contact\` varchar(255) DEFAULT NULL,
  \`pr_department_id\` int DEFAULT NULL,
  \`pr_designation_id\` int DEFAULT NULL,
  \`pr_employee_type\` varchar(100) DEFAULT NULL,
  \`pr_salary_type\` varchar(100) DEFAULT NULL,
  \`pr_date_of_joining\` date DEFAULT NULL,
  \`pr_date_of_releaving\` date DEFAULT NULL,
  \`pr_employment_status\` varchar(50) DEFAULT NULL,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  \`pr_is_active\` tinyint DEFAULT '1',
  \`pr_has_previous_experience\` tinyint DEFAULT '0',
  \`pr_salary_currency\` varchar(10) DEFAULT NULL,
  \`pr_license_expiry\` date DEFAULT NULL,
  \`pr_photo\` longtext,
  \`pr_reason_for_leaving\` text,
  \`pr_license_number\` varchar(100) DEFAULT NULL,
  \`pr_subcategory_id\` int DEFAULT NULL,
  \`pr_enable_custom_hours_salary\` tinyint DEFAULT '0',
  \`pr_more_than_half_day_hours\` decimal(5,2) DEFAULT '0.00',
  \`pr_custom_min_work_hours\` decimal(5,2) DEFAULT '0.00',
  \`pr_custom_work_interval_minutes\` int DEFAULT '0',
  \`pr_auto_half_day_enabled\` tinyint DEFAULT '1',
  \`pr_ot_applicable\` varchar(10) DEFAULT 'NO',
  \`pr_ot_date\` date DEFAULT NULL,
  \`pr_pan_number\` varchar(20) DEFAULT NULL,
  \`pr_reporting_to\` int DEFAULT NULL,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`pr_company_id\` (\`pr_company_id\`,\`pr_employee_id\`),
  UNIQUE KEY \`uq_emp_business_id\` (\`pr_employee_id\`),
  UNIQUE KEY \`pr_employee_code\` (\`pr_employee_code\`),
  KEY \`pr_department_id\` (\`pr_department_id\`),
  KEY \`pr_designation_id\` (\`pr_designation_id\`),
  KEY \`idx_employee_active\` (\`pr_is_active\`,\`pr_employment_status\`,\`pr_company_id\`),
  KEY \`idx_employee_company\` (\`pr_company_id\`),
  KEY \`fk_pr_employee_subcategory\` (\`pr_subcategory_id\`),
  CONSTRAINT \`fk_pr_employee_subcategory\` FOREIGN KEY (\`pr_subcategory_id\`) REFERENCES \`pr_department_subcategory_master\` (\`pr_subcategory_id\`),
  CONSTRAINT \`pr_employee_master_ibfk_1\` FOREIGN KEY (\`pr_company_id\`) REFERENCES \`pr_company_master\` (\`pr_company_id\`),
  CONSTRAINT \`pr_employee_master_ibfk_2\` FOREIGN KEY (\`pr_department_id\`) REFERENCES \`pr_department_master\` (\`pr_department_id\`),
  CONSTRAINT \`pr_employee_master_ibfk_3\` FOREIGN KEY (\`pr_designation_id\`) REFERENCES \`pr_designation_master\` (\`pr_designation_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_employee_qualification
CREATE TABLE IF NOT EXISTS pr_employee_qualification (

  \`pr_qualification_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int NOT NULL,
  \`pr_qualification_level\` varchar(100) DEFAULT NULL,
  \`pr_degree_name\` varchar(100) DEFAULT NULL,
  \`pr_specialization\` varchar(100) DEFAULT NULL,
  \`pr_institution_name\` varchar(255) DEFAULT NULL,
  \`pr_year_of_passing\` int DEFAULT NULL,
  \`pr_percentage\` decimal(5,2) DEFAULT NULL,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  PRIMARY KEY (\`pr_qualification_id\`),
  KEY \`pr_employee_id\` (\`pr_employee_id\`),
  CONSTRAINT \`fk_pr_employee_qualification_business_code\` FOREIGN KEY (\`pr_employee_id\`) REFERENCES \`pr_employee_master\` (\`pr_employee_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_employee_transfer_history
CREATE TABLE IF NOT EXISTS pr_employee_transfer_history (

  \`pr_transfer_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int NOT NULL,
  \`pr_transfer_date\` date NOT NULL,
  \`pr_from_department_id\` int DEFAULT NULL,
  \`pr_to_department_id\` int DEFAULT NULL,
  \`pr_from_subcategory_id\` int DEFAULT NULL,
  \`pr_to_subcategory_id\` int DEFAULT NULL,
  \`pr_from_designation_id\` int DEFAULT NULL,
  \`pr_to_designation_id\` int DEFAULT NULL,
  \`pr_from_shift_id\` int DEFAULT NULL,
  \`pr_to_shift_id\` int DEFAULT NULL,
  \`pr_reason\` text,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_transfer_to_date\` date DEFAULT NULL,
  PRIMARY KEY (\`pr_transfer_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`pr_employee_id\` (\`pr_employee_id\`),
  CONSTRAINT \`pr_employee_transfer_history_ibfk_1\` FOREIGN KEY (\`pr_company_id\`) REFERENCES \`pr_company_master\` (\`pr_company_id\`),
  CONSTRAINT \`pr_employee_transfer_history_ibfk_2\` FOREIGN KEY (\`pr_employee_id\`) REFERENCES \`pr_employee_master\` (\`id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_incentive
CREATE TABLE IF NOT EXISTS pr_incentive (

  \`pr_incentive_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`pr_incentive_type_id\` int DEFAULT NULL,
  \`pr_incentive_month\` varchar(50) DEFAULT NULL,
  \`pr_incentive_amount\` decimal(12,2) DEFAULT NULL,
  \`pr_incentive_type\` varchar(255) DEFAULT NULL,
  \`pr_reason\` text,
  \`pr_approved_by\` varchar(100) DEFAULT NULL,
  \`pr_approved_at\` datetime DEFAULT NULL,
  \`pr_payroll_id\` int DEFAULT NULL,
  \`pr_status\` varchar(50) DEFAULT NULL,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  PRIMARY KEY (\`pr_incentive_id\`),
  KEY \`pr_employee_id\` (\`pr_employee_id\`),
  KEY \`pr_incentive_type_id\` (\`pr_incentive_type_id\`),
  CONSTRAINT \`fk_pr_incentive_business_code\` FOREIGN KEY (\`pr_employee_id\`) REFERENCES \`pr_employee_master\` (\`pr_employee_id\`),
  CONSTRAINT \`pr_incentive_ibfk_2\` FOREIGN KEY (\`pr_incentive_type_id\`) REFERENCES \`pr_incentive_type_master\` (\`pr_incentive_type_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_incentive_type_master
CREATE TABLE IF NOT EXISTS pr_incentive_type_master (

  \`pr_incentive_type_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_incentive_type_code\` varchar(50) NOT NULL,
  \`pr_incentive_type_name\` varchar(255) NOT NULL,
  \`pr_description\` text,
  \`pr_is_active\` tinyint DEFAULT '1',
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  PRIMARY KEY (\`pr_incentive_type_id\`),
  UNIQUE KEY \`pr_company_id\` (\`pr_company_id\`,\`pr_incentive_type_code\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_late_penalty_rules
CREATE TABLE IF NOT EXISTS pr_late_penalty_rules (

  \`pr_rule_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_max_permissions_count\` int DEFAULT '3',
  \`pr_permission_penalty_days\` decimal(4,2) DEFAULT '0.50',
  \`pr_late_grace_period_minutes\` int DEFAULT '5',
  \`pr_early_exit_grace_period_minutes\` int DEFAULT '0',
  \`pr_late_occurrence_threshold\` int DEFAULT '3',
  \`pr_early_exit_occurrence_threshold\` int DEFAULT '3',
  \`pr_permission_exceeded_action\` varchar(100) DEFAULT 'LATE_ONLY',
  \`pr_is_active\` tinyint DEFAULT '1',
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  PRIMARY KEY (\`pr_rule_id\`),
  KEY \`idx_late_penalty_active\` (\`pr_company_id\`,\`pr_is_active\`),
  CONSTRAINT \`pr_late_penalty_rules_ibfk_1\` FOREIGN KEY (\`pr_company_id\`) REFERENCES \`pr_company_master\` (\`pr_company_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_late_penalty_rule_history
CREATE TABLE IF NOT EXISTS pr_late_penalty_rule_history (

  \`pr_history_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_rule_id\` int DEFAULT NULL,
  \`pr_effective_from\` date NOT NULL,
  \`pr_max_permissions_count\` int NOT NULL DEFAULT '0',
  \`pr_permission_penalty_days\` decimal(4,2) NOT NULL DEFAULT '0.00',
  \`pr_late_occurrence_threshold\` int NOT NULL DEFAULT '0',
  \`pr_early_exit_occurrence_threshold\` int NOT NULL DEFAULT '0',
  \`pr_permission_exceeded_action\` varchar(100) DEFAULT 'LATE_ONLY',
  \`pr_is_active\` tinyint NOT NULL DEFAULT '1',
  \`pr_created_by\` int DEFAULT NULL,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`pr_history_id\`),
  UNIQUE KEY \`uniq_company_effective_from\` (\`pr_company_id\`,\`pr_effective_from\`),
  KEY \`idx_penalty_hist_lookup\` (\`pr_company_id\`,\`pr_effective_from\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_leave_allocation
CREATE TABLE IF NOT EXISTS pr_leave_allocation (

  \`pr_leave_allocation_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_employee_id\` int DEFAULT NULL,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_leave_type_id\` int DEFAULT NULL,
  \`pr_total_leaves\` decimal(5,2) DEFAULT NULL,
  \`pr_used_leaves\` decimal(5,2) DEFAULT '0.00',
  \`pr_leave_category\` varchar(100) DEFAULT NULL,
  \`pr_from_date\` date DEFAULT NULL,
  \`pr_to_date\` date DEFAULT NULL,
  \`pr_reason\` text,
  \`pr_is_paid\` tinyint DEFAULT '1',
  \`pr_deduct_from_leave_balance\` tinyint DEFAULT '1',
  \`pr_approval_required\` tinyint DEFAULT '0',
  \`pr_approved_by\` int DEFAULT NULL,
  \`pr_approved_at\` datetime DEFAULT NULL,
  \`pr_remarks\` text,
  \`pr_is_active\` tinyint DEFAULT '1',
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  PRIMARY KEY (\`pr_leave_allocation_id\`),
  KEY \`pr_leave_type_id\` (\`pr_leave_type_id\`),
  KEY \`idx_leave_alloc_date\` (\`pr_employee_id\`,\`pr_from_date\`,\`pr_to_date\`,\`pr_is_active\`),
  KEY \`fk_leave_alloc_emp_business\` (\`pr_company_id\`,\`pr_employee_id\`),
  CONSTRAINT \`fk_pr_leave_allocation_business_code\` FOREIGN KEY (\`pr_employee_id\`) REFERENCES \`pr_employee_master\` (\`pr_employee_id\`),
  CONSTRAINT \`pr_leave_allocation_ibfk_2\` FOREIGN KEY (\`pr_leave_type_id\`) REFERENCES \`pr_leave_type_master\` (\`pr_leave_type_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_leave_request
CREATE TABLE IF NOT EXISTS pr_leave_request (

  \`pr_leave_request_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_employee_id\` int DEFAULT NULL,
  pr_employee_name varchar(255) DEFAULT NULL,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_leave_type_id\` int DEFAULT NULL,
  \`pr_from_date\` date DEFAULT NULL,
  \`pr_to_date\` date DEFAULT NULL,
  \`pr_total_days\` decimal(5,2) DEFAULT NULL,
  \`pr_leave_duration\` varchar(50) DEFAULT 'Full Day',
  \`pr_reason\` text,
  \`pr_rejection_reason\` text,
  \`pr_status\` varchar(50) DEFAULT NULL,
  \`pr_approved_by\` varchar(100) DEFAULT NULL,
  pr_approver_role varchar(50) DEFAULT NULL,
  \`pr_approved_at\` datetime DEFAULT NULL,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  PRIMARY KEY (\`pr_leave_request_id\`),
  KEY \`pr_leave_type_id\` (\`pr_leave_type_id\`),
  KEY \`idx_leave_req_date\` (\`pr_employee_id\`,\`pr_from_date\`,\`pr_to_date\`,\`pr_status\`),
  KEY \`fk_leave_req_emp_business\` (\`pr_company_id\`,\`pr_employee_id\`),
  CONSTRAINT \`fk_pr_leave_request_business_code\` FOREIGN KEY (\`pr_employee_id\`) REFERENCES \`pr_employee_master\` (\`pr_employee_id\`),
  CONSTRAINT \`pr_leave_request_ibfk_2\` FOREIGN KEY (\`pr_leave_type_id\`) REFERENCES \`pr_leave_type_master\` (\`pr_leave_type_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_leave_type_master
CREATE TABLE IF NOT EXISTS pr_leave_type_master (

  \`pr_leave_type_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_leave_code\` varchar(50) DEFAULT NULL,
  \`pr_leave_name\` varchar(255) DEFAULT NULL,
  \`pr_is_paid\` tinyint DEFAULT '1',
  \`pr_max_per_year\` int DEFAULT '0',
  \`pr_max_per_month\` int DEFAULT '0',
  \`pr_carry_forward_allowed\` tinyint DEFAULT '0',
  \`pr_requires_approval\` tinyint DEFAULT '1',
  \`pr_is_active\` tinyint DEFAULT '1',
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  PRIMARY KEY (\`pr_leave_type_id\`),
  UNIQUE KEY \`pr_company_id\` (\`pr_company_id\`,\`pr_leave_code\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_license_registry
CREATE TABLE IF NOT EXISTS pr_license_registry (

  \`pr_license_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_license_key\` varchar(255) DEFAULT NULL,
  \`pr_license_hash\` varchar(255) DEFAULT NULL,
  \`pr_machine_id\` varchar(255) DEFAULT NULL,
  \`pr_start_date\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_expiry_date\` datetime DEFAULT NULL,
  \`pr_validation_days\` int DEFAULT NULL,
  \`pr_is_active\` tinyint DEFAULT '1',
  \`pr_recovery_pin\` int DEFAULT NULL,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (\`pr_license_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_module_master
CREATE TABLE IF NOT EXISTS pr_module_master (

  \`pr_module_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_module_code\` varchar(100) DEFAULT NULL,
  \`pr_module_name\` varchar(255) DEFAULT NULL,
  \`pr_is_active\` tinyint DEFAULT '1',
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`pr_module_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_overtime_rules
CREATE TABLE IF NOT EXISTS pr_overtime_rules (

  \`pr_ot_rule_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`pr_ot_applicable\` varchar(10) DEFAULT 'YES',
  \`pr_is_active\` tinyint DEFAULT '1',
  \`pr_attendance_id\` int DEFAULT NULL,
  \`pr_ot_date\` date DEFAULT NULL,
  \`pr_pan_number\` varchar(20) DEFAULT NULL,
  \`pr_min_working_hours\` decimal(4,2) DEFAULT NULL,
  \`pr_max_ot_hours\` decimal(4,2) DEFAULT NULL,
  \`pr_ot_rate_per_hour\` decimal(10,2) DEFAULT NULL,
  \`pr_total_ot_amount\` decimal(10,2) DEFAULT '0.00',
  \`pr_approval_required\` tinyint DEFAULT '0',
  \`pr_include_pre_shift_ot\` tinyint DEFAULT '0',
  \`pr_ot_interval_minutes\` int DEFAULT NULL,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  PRIMARY KEY (\`pr_ot_rule_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`pr_employee_id\` (\`pr_employee_id\`),
  CONSTRAINT \`fk_pr_overtime_rules_business_code\` FOREIGN KEY (\`pr_employee_id\`) REFERENCES \`pr_employee_master\` (\`pr_employee_id\`),
  CONSTRAINT \`pr_overtime_rules_ibfk_1\` FOREIGN KEY (\`pr_company_id\`) REFERENCES \`pr_company_master\` (\`pr_company_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_payroll
CREATE TABLE IF NOT EXISTS pr_payroll (

  \`pr_payroll_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`pr_salary_structure_id\` int DEFAULT NULL,
  \`pr_payroll_month\` varchar(50) DEFAULT NULL,
  \`pr_payroll_type\` varchar(20) DEFAULT 'MONTHLY',
  \`pr_from_date\` date DEFAULT NULL,
  \`pr_to_date\` date DEFAULT NULL,
  \`pr_total_work_hours\` decimal(10,2) DEFAULT '0.00',
  \`pr_regular_work_hours\` decimal(10,2) DEFAULT '0.00',
  \`pr_hourly_rate\` decimal(10,2) DEFAULT '0.00',
  \`pr_total_working_days\` int DEFAULT NULL,
  \`pr_present_days\` decimal(5,2) DEFAULT NULL,
  \`pr_lop_days\` decimal(5,2) DEFAULT NULL,
  \`pr_full_present_days\` decimal(5,2) DEFAULT '0.00',
  \`pr_half_days\` decimal(5,2) DEFAULT '0.00',
  \`pr_week_off_days\` decimal(5,2) DEFAULT '0.00',
  \`pr_paid_leave_days\` decimal(5,2) DEFAULT '0.00',
  \`pr_eligible_paid_leave_days\` decimal(5,2) DEFAULT '0.00',
  \`pr_actual_present_days\` decimal(5,2) DEFAULT '0.00',
  \`pr_absent_days\` decimal(5,2) DEFAULT '0.00',
  \`pr_unpaid_leave_days\` decimal(5,2) DEFAULT '0.00',
  \`pr_late_penalty_days\` decimal(5,2) DEFAULT '0.00',
  \`pr_daily_gross_rate\` decimal(12,2) DEFAULT '0.00',
  \`pr_lop_deduction\` decimal(12,2) DEFAULT '0.00',
  \`pr_basic_salary\` decimal(12,2) DEFAULT NULL,
  \`pr_hra\` decimal(12,2) DEFAULT NULL,
  \`pr_conveyance\` decimal(12,2) DEFAULT '0.00',
  \`pr_medical\` decimal(12,2) DEFAULT '0.00',
  \`pr_da\` decimal(12,2) DEFAULT NULL,
  \`pr_lta\` decimal(12,2) DEFAULT NULL,
  \`pr_other_allowance\` decimal(12,2) DEFAULT '0.00',
  \`pr_special_allowance\` decimal(12,2) DEFAULT NULL,
  \`pr_bonus\` decimal(12,2) DEFAULT NULL,
  \`pr_ot_amount\` decimal(12,2) DEFAULT NULL,
  \`pr_ot_hours\` decimal(10,2) DEFAULT '0.00',
  \`pr_ot_rate_per_hour\` decimal(10,2) DEFAULT '0.00',
  \`pr_system_ot_hours\` decimal(10,2) DEFAULT '0.00',
  \`pr_system_ot_amount\` decimal(12,2) DEFAULT '0.00',
  \`pr_incentive_amount\` decimal(12,2) DEFAULT '0.00',
  \`pr_custom_deduction_amount\` decimal(12,2) DEFAULT '0.00',
  \`pr_split_amount\` decimal(12,2) DEFAULT '0.00',
  \`pr_split_amount_1\` decimal(12,2) DEFAULT '0.00',
  \`pr_split_amount_2\` decimal(12,2) DEFAULT '0.00',
  \`pr_remaining_amount\` decimal(12,2) DEFAULT '0.00',
  \`pr_pf_employee\` decimal(12,2) DEFAULT NULL,
  \`pr_esi_employee\` decimal(12,2) DEFAULT NULL,
  \`pr_professional_tax\` decimal(12,2) DEFAULT NULL,
  \`pr_income_tax\` decimal(12,2) DEFAULT NULL,
  \`pr_pf_employer\` decimal(12,2) DEFAULT NULL,
  \`pr_esi_employer\` decimal(12,2) DEFAULT NULL,
  \`pr_total_deductions\` decimal(12,2) DEFAULT NULL,
  \`pr_gross_salary\` decimal(12,2) DEFAULT NULL,
  \`pr_net_salary\` decimal(12,2) DEFAULT NULL,
  \`pr_ctc_monthly\` decimal(12,2) DEFAULT NULL,
  \`pr_deduction_basis\` varchar(20) DEFAULT 'TOTAL_SALARY',
  \`pr_payroll_status\` varchar(50) DEFAULT NULL,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  \`pr_advance_deduction\` decimal(12,2) DEFAULT '0.00',
  \`pr_mess_fees\` decimal(12,2) DEFAULT '0.00',
  \`pr_advance_payment\` decimal(12,2) DEFAULT '0.00',
  PRIMARY KEY (\`pr_payroll_id\`),
  KEY \`pr_salary_structure_id\` (\`pr_salary_structure_id\`),
  KEY \`idx_payroll_lookup\` (\`pr_employee_id\`,\`pr_payroll_month\`),
  CONSTRAINT \`fk_pr_payroll_business_code\` FOREIGN KEY (\`pr_employee_id\`) REFERENCES \`pr_employee_master\` (\`pr_employee_id\`),
  CONSTRAINT \`pr_payroll_ibfk_2\` FOREIGN KEY (\`pr_salary_structure_id\`) REFERENCES \`pr_salary_structure\` (\`pr_salary_structure_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_permission_entry
CREATE TABLE IF NOT EXISTS pr_permission_entry (

  \`pr_permission_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int NOT NULL,
  \`pr_date\` date NOT NULL,
  \`pr_from_time\` varchar(20) DEFAULT NULL,
  \`pr_to_time\` varchar(20) DEFAULT NULL,
  \`pr_duration_minutes\` int DEFAULT NULL,
  \`pr_reason\` text,
  \`pr_permission_category_id\` int DEFAULT NULL,
  \`pr_status\` varchar(50) DEFAULT 'APPROVED',
  \`pr_approved_by\` int DEFAULT NULL,
  \`pr_approved_at\` datetime DEFAULT NULL,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`pr_permission_id\`),
  KEY \`pr_permission_category_id\` (\`pr_permission_category_id\`),
  KEY \`idx_permission_date_status\` (\`pr_employee_id\`,\`pr_date\`,\`pr_status\`),
  CONSTRAINT \`fk_pr_permission_entry_business_code\` FOREIGN KEY (\`pr_employee_id\`) REFERENCES \`pr_employee_master\` (\`pr_employee_id\`),
  CONSTRAINT \`pr_permission_entry_ibfk_2\` FOREIGN KEY (\`pr_permission_category_id\`) REFERENCES \`pr_permission_master\` (\`pr_permission_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_permission_master
CREATE TABLE IF NOT EXISTS pr_permission_master (

  \`pr_permission_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_permission_code\` varchar(100) DEFAULT NULL,
  \`pr_permission_name\` varchar(255) DEFAULT NULL,
  \`pr_module_name\` varchar(100) DEFAULT NULL,
  \`pr_description\` text,
  \`pr_max_minutes_per_month\` int DEFAULT '0',
  \`pr_max_count_per_month\` int DEFAULT '0',
  \`pr_is_active\` tinyint DEFAULT '1',
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_modified_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_modified_by\` varchar(100) DEFAULT NULL,
  PRIMARY KEY (\`pr_permission_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  CONSTRAINT \`pr_permission_master_ibfk_1\` FOREIGN KEY (\`pr_company_id\`) REFERENCES \`pr_company_master\` (\`pr_company_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;





-- Table: pr_role_permission
CREATE TABLE IF NOT EXISTS pr_role_permission (

  \`pr_role_permission_id\` int NOT NULL AUTO_INCREMENT,
  \`role_id\` int DEFAULT NULL,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_role_name\` varchar(100) DEFAULT NULL,
  \`pr_module_id\` int DEFAULT NULL,
  \`pr_permission_id\` int DEFAULT NULL,
  \`pr_can_view\` tinyint DEFAULT '0',
  \`pr_can_create\` tinyint DEFAULT '0',
  \`pr_can_edit\` tinyint DEFAULT '0',
  \`pr_can_delete\` tinyint DEFAULT '0',
  PRIMARY KEY (\`pr_role_permission_id\`),
  UNIQUE KEY \`uk_role_perm_mod\` (\`pr_role_name\`,\`pr_permission_id\`),
  KEY \`fk_role_module\` (\`pr_module_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_salary_structure
CREATE TABLE IF NOT EXISTS pr_salary_structure (

  \`pr_salary_structure_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_employee_id\` int DEFAULT NULL,
  \`pr_ctc_annual\` decimal(12,2) DEFAULT NULL,
  \`pr_ctc_monthly\` decimal(12,2) DEFAULT NULL,
  \`pr_total_ctc\` decimal(12,2) DEFAULT NULL,
  \`pr_tax_regime\` varchar(10) DEFAULT NULL,
  \`pr_deduction_basis\` varchar(20) DEFAULT 'TOTAL_SALARY',
  \`pr_has_components_division\` tinyint DEFAULT '1',
  \`pr_daily_rate\` decimal(10,2) DEFAULT NULL,
  \`pr_hourly_rate\` decimal(10,2) DEFAULT NULL,
  \`pr_weekly_rate\` decimal(10,2) DEFAULT NULL,
  \`pr_working_days_per_week\` int DEFAULT '6',
  \`pr_weekly_off_day\` varchar(20) DEFAULT 'Sunday',
  \`pr_working_hours_per_day\` decimal(4,2) DEFAULT '9.00',
  \`pr_basic_percent\` decimal(5,2) DEFAULT NULL,
  \`pr_hra_percent\` decimal(5,2) DEFAULT NULL,
  \`pr_conveyance_percent\` decimal(5,2) DEFAULT '5.00',
  \`pr_medical_percent\` decimal(5,2) DEFAULT '5.00',
  \`pr_da_percent\` decimal(5,2) DEFAULT NULL,
  \`pr_lta_percent\` decimal(5,2) DEFAULT NULL,
  \`pr_other_allowance_percent\` decimal(10,2) DEFAULT '0.00',
  \`pr_special_allowance_percent\` decimal(5,2) DEFAULT NULL,
  \`pr_components_config\` text DEFAULT NULL,
  \`pr_bonus_percent\` decimal(5,2) DEFAULT NULL,
  \`pr_pf_percent\` decimal(5,2) DEFAULT NULL,
  \`pr_pf_amount\` decimal(10,2) DEFAULT '0.00',
  \`pr_pf_include_attendance\` tinyint DEFAULT '1',
  \`pr_esi_percent\` decimal(5,2) DEFAULT NULL,
  \`pr_esi_include_attendance\` tinyint DEFAULT '1',
  \`pr_professional_tax\` decimal(10,2) DEFAULT NULL,
  \`pr_tds\` decimal(10,2) DEFAULT '0.00',
  \`pr_effective_from\` date DEFAULT NULL,
  \`pr_effective_to\` date DEFAULT NULL,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_is_active\` tinyint DEFAULT '1',
  \`pr_salary_type\` varchar(20) DEFAULT 'MONTHLY',
  \`pr_ot_applicable\` varchar(10) DEFAULT 'NO',
  \`pr_ot_rate_per_hour\` decimal(10,2) DEFAULT '0.00',
  \`pr_company_id\` int NOT NULL,
  \`pr_split_amount\` decimal(12,2) DEFAULT NULL,
  \`pr_split_amount_1\` decimal(12,2) DEFAULT NULL,
  \`pr_split_amount_2\` decimal(12,2) DEFAULT NULL,
  \`pr_remaining_amount\` decimal(12,2) DEFAULT NULL,
  PRIMARY KEY (\`pr_salary_structure_id\`),
  KEY \`idx_salary_structure_active\` (\`pr_employee_id\`,\`pr_is_active\`),
  CONSTRAINT \`fk_pr_salary_structure_business_code\` FOREIGN KEY (\`pr_employee_id\`) REFERENCES \`pr_employee_master\` (\`pr_employee_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- Table: pr_shift_assignment
CREATE TABLE IF NOT EXISTS pr_shift_assignment (

  \`pr_shift_assignment_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int NOT NULL,
  \`pr_shift_id\` int NOT NULL,
  \`pr_from_date\` date NOT NULL,
  \`pr_to_date\` date NOT NULL,
  \`pr_is_temporary\` tinyint DEFAULT '0',
  \`pr_is_active\` tinyint DEFAULT '1',
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  PRIMARY KEY (\`pr_shift_assignment_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`pr_shift_id\` (\`pr_shift_id\`),
  KEY \`idx_shift_assignment_lookup\` (\`pr_employee_id\`,\`pr_from_date\`,\`pr_to_date\`),
  CONSTRAINT \`fk_pr_shift_assignment_business_code\` FOREIGN KEY (\`pr_employee_id\`) REFERENCES \`pr_employee_master\` (\`pr_employee_id\`),
  CONSTRAINT \`pr_shift_assignment_ibfk_1\` FOREIGN KEY (\`pr_company_id\`) REFERENCES \`pr_company_master\` (\`pr_company_id\`),
  CONSTRAINT \`pr_shift_assignment_ibfk_3\` FOREIGN KEY (\`pr_shift_id\`) REFERENCES \`pr_shift_master\` (\`pr_shift_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_shift_transfer
CREATE TABLE IF NOT EXISTS pr_shift_transfer (

  \`pr_transfer_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_employee_id\` int NOT NULL,
  \`pr_from_shift_id\` int NOT NULL,
  \`pr_to_shift_id\` int NOT NULL,
  \`pr_from_date\` date NOT NULL,
  \`pr_to_date\` date NOT NULL,
  \`pr_replaced_employee_id\` int DEFAULT NULL,
  \`pr_reason\` varchar(255) DEFAULT NULL,
  \`pr_status\` varchar(20) NOT NULL DEFAULT 'active',
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_created_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`pr_transfer_id\`),
  KEY \`idx_shift_transfer_lookup\` (\`pr_employee_id\`,\`pr_from_date\`,\`pr_to_date\`,\`pr_status\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_shift_master
CREATE TABLE IF NOT EXISTS pr_shift_master (

  \`pr_shift_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_shift_code\` varchar(50) DEFAULT NULL,
  \`pr_shift_name\` varchar(255) DEFAULT NULL,
  \`pr_start_time\` varchar(20) DEFAULT NULL,
  \`pr_end_time\` varchar(20) DEFAULT NULL,
  \`pr_grace_in_minutes\` int DEFAULT '0',
  \`pr_grace_out_minutes\` int DEFAULT '0',
  \`pr_break_minutes\` int DEFAULT '0',
  \`pr_is_night_shift\` tinyint DEFAULT '0',
  \`pr_is_active\` tinyint DEFAULT '1',
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  \`pr_enable_half_day_min_hours\` tinyint DEFAULT '0',
  \`pr_min_work_hours_half_day\` decimal(4,2) DEFAULT NULL,
  \`pr_work_interval_minutes\` int DEFAULT NULL,
  \`pr_min_work_hours_general\` decimal(4,2) DEFAULT NULL,
  \`pr_short_days\` varchar(50) DEFAULT NULL,
  \`pr_is_saturday_short_day\` tinyint(1) DEFAULT '0',
  \`pr_saturday_start_time\` varchar(20) DEFAULT NULL,
  \`pr_saturday_end_time\` varchar(20) DEFAULT NULL,
  \`pr_saturday_break_minutes\` int DEFAULT NULL,
  \`pr_saturday_grace_in_minutes\` int DEFAULT NULL,
  \`pr_saturday_grace_out_minutes\` int DEFAULT NULL,
  \`pr_saturday_full_day_hours\` decimal(4,2) DEFAULT NULL,
  PRIMARY KEY (\`pr_shift_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  CONSTRAINT \`pr_shift_master_ibfk_1\` FOREIGN KEY (\`pr_company_id\`) REFERENCES \`pr_company_master\` (\`pr_company_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;



-- Table: pr_trip_master
CREATE TABLE IF NOT EXISTS pr_trip_master (

  \`pr_trip_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_driver_employee_id\` int DEFAULT NULL,
  \`pr_trip_date\` date DEFAULT NULL,
  \`pr_vehicle_no\` varchar(50) DEFAULT NULL,
  \`pr_trip_end_date\` date DEFAULT NULL,
  \`pr_from_location\` varchar(255) DEFAULT NULL,
  \`pr_to_location\` varchar(255) DEFAULT NULL,
  \`pr_start_time\` varchar(20) DEFAULT NULL,
  \`pr_end_time\` varchar(20) DEFAULT NULL,
  \`pr_start_km\` decimal(10,2) DEFAULT NULL,
  \`pr_end_km\` decimal(10,2) DEFAULT NULL,
  \`pr_total_km\` decimal(10,2) DEFAULT NULL,
  \`pr_trip_purpose\` text,
  \`pr_trip_status\` varchar(50) DEFAULT NULL,
  \`pr_driver_amount\` decimal(10,2) DEFAULT NULL,
  \`pr_salary_status\` varchar(50) DEFAULT NULL,
  \`pr_fuel_cost\` decimal(10,2) DEFAULT NULL,
  \`pr_other_expenses\` decimal(10,2) DEFAULT NULL,
  \`pr_status\` varchar(50) DEFAULT NULL,
  \`pr_remarks\` text,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  PRIMARY KEY (\`pr_trip_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`pr_driver_employee_id\` (\`pr_driver_employee_id\`),
  CONSTRAINT \`fk_pr_trip_master_business_code\` FOREIGN KEY (\`pr_driver_employee_id\`) REFERENCES \`pr_employee_master\` (\`pr_employee_id\`),
  CONSTRAINT \`pr_trip_master_ibfk_1\` FOREIGN KEY (\`pr_company_id\`) REFERENCES \`pr_company_master\` (\`pr_company_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_users
CREATE TABLE IF NOT EXISTS pr_users (

  \`pr_user_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`pr_department_id\` int DEFAULT NULL,
  \`pr_username\` varchar(100) DEFAULT NULL,
  \`pr_email\` varchar(255) DEFAULT NULL,
  \`pr_phone\` varchar(50) DEFAULT NULL,
  \`pr_password_hash\` text NOT NULL,
  \`pr_role\` varchar(100) NOT NULL,
  \`pr_last_login\` datetime DEFAULT NULL,
  \`pr_login_attempts\` int DEFAULT '0',
  \`pr_is_locked\` tinyint DEFAULT '0',
  \`pr_is_active\` tinyint DEFAULT '1',
  \`pr_account_status\` varchar(50) DEFAULT NULL,
  \`pr_device_access\` varchar(100) DEFAULT 'MOBILE,DESKTOP',
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) DEFAULT NULL,
  \`pr_is_setup_needed\` tinyint DEFAULT '0',
  \`pr_plain_password\` varchar(255) DEFAULT NULL,
  \`pr_password_update_status\` varchar(50) DEFAULT NULL,
  \`pr_password_update_requested_at\` datetime DEFAULT NULL,
  \`pr_pending_password_hash\` varchar(255) DEFAULT NULL,
  \`pr_pending_plain_password\` varchar(255) DEFAULT NULL,
  PRIMARY KEY (\`pr_user_id\`),
  UNIQUE KEY \`pr_username\` (\`pr_username\`),
  UNIQUE KEY \`pr_email\` (\`pr_email\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`pr_employee_id\` (\`pr_employee_id\`),
  CONSTRAINT \`fk_pr_users_business_code\` FOREIGN KEY (\`pr_employee_id\`) REFERENCES \`pr_employee_master\` (\`pr_employee_id\`),
  CONSTRAINT \`pr_users_ibfk_1\` FOREIGN KEY (\`pr_company_id\`) REFERENCES \`pr_company_master\` (\`pr_company_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: roles
CREATE TABLE IF NOT EXISTS roles (

  \`id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`name\` varchar(100) NOT NULL,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`name\` (\`name\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: user_roles
CREATE TABLE IF NOT EXISTS user_roles (

  \`user_id\` int NOT NULL,
  \`pr_company_id\` int DEFAULT NULL,
  \`role_id\` int NOT NULL,
  PRIMARY KEY (\`user_id\`,\`role_id\`),
  KEY \`role_id\` (\`role_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_user_permissions
CREATE TABLE IF NOT EXISTS pr_user_permissions (

  \`id\` int NOT NULL AUTO_INCREMENT,
  \`user_id\` int NOT NULL,
  \`pr_company_id\` int DEFAULT NULL,
  \`module_code\` varchar(100) NOT NULL,
  \`permission_id\` int DEFAULT NULL,
  \`can_view\` tinyint(1) DEFAULT '0',
  \`can_create\` tinyint(1) DEFAULT '0',
  \`can_edit\` tinyint(1) DEFAULT '0',
  \`can_delete\` tinyint(1) DEFAULT '0',
  \`created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`uk_user_module\` (\`user_id\`,\`module_code\`),
  KEY \`idx_user_id\` (\`user_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_attendance_activity_logs
CREATE TABLE IF NOT EXISTS pr_attendance_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) DEFAULT NULL,
  \`table_name\` varchar(100) NOT NULL,
  \`record_id\` varchar(100) NOT NULL,
  \`action_type\` varchar(20) NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) DEFAULT NULL,
  \`changed_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  CONSTRAINT \`pr_attendance_activity_logs_ibfk_1\` FOREIGN KEY (\`pr_company_id\`) REFERENCES \`pr_company_master\` (\`pr_company_id\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_attendance_sessions_activity_logs
CREATE TABLE IF NOT EXISTS pr_attendance_sessions_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_company_bank_details_activity_logs
CREATE TABLE IF NOT EXISTS pr_company_bank_details_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_deduction_activity_logs
CREATE TABLE IF NOT EXISTS pr_deduction_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_department_subcategory_master_activity_logs
CREATE TABLE IF NOT EXISTS pr_department_subcategory_master_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_employee_bank_details_activity_logs
CREATE TABLE IF NOT EXISTS pr_employee_bank_details_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_employee_leave_entitlement_activity_logs
CREATE TABLE IF NOT EXISTS pr_employee_leave_entitlement_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_employee_transfer_history_activity_logs
CREATE TABLE IF NOT EXISTS pr_employee_transfer_history_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_incentive_activity_logs
CREATE TABLE IF NOT EXISTS pr_incentive_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_late_penalty_rules_activity_logs
CREATE TABLE IF NOT EXISTS pr_late_penalty_rules_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_leave_allocation_activity_logs
CREATE TABLE IF NOT EXISTS pr_leave_allocation_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_leave_request_activity_logs
CREATE TABLE IF NOT EXISTS pr_leave_request_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_overtime_rules_activity_logs
CREATE TABLE IF NOT EXISTS pr_overtime_rules_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_payroll_activity_logs
CREATE TABLE IF NOT EXISTS pr_payroll_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_payroll_split_activity_logs
CREATE TABLE IF NOT EXISTS pr_payroll_split_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_permission_entry_activity_logs
CREATE TABLE IF NOT EXISTS pr_permission_entry_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_role_permission_activity_logs
CREATE TABLE IF NOT EXISTS pr_role_permission_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_salary_structure_activity_logs
CREATE TABLE IF NOT EXISTS pr_salary_structure_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_shift_transfer_activity_logs
CREATE TABLE IF NOT EXISTS pr_shift_transfer_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_shift_assignment_activity_logs
CREATE TABLE IF NOT EXISTS pr_shift_assignment_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_shift_transfer
CREATE TABLE IF NOT EXISTS pr_shift_transfer (

  \`pr_transfer_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_employee_id\` int NOT NULL,
  \`pr_from_shift_id\` int NOT NULL,
  \`pr_to_shift_id\` int NOT NULL,
  \`pr_from_date\` date NOT NULL,
  \`pr_to_date\` date NOT NULL,
  \`pr_replaced_employee_id\` int DEFAULT NULL,
  \`pr_reason\` varchar(255) DEFAULT NULL,
  \`pr_status\` varchar(20) NOT NULL DEFAULT 'active',
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_created_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`pr_transfer_id\`),
  KEY \`idx_shift_transfer_lookup\` (\`pr_employee_id\`,\`pr_from_date\`,\`pr_to_date\`,\`pr_status\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_shift_master_activity_logs
CREATE TABLE IF NOT EXISTS pr_shift_master_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_users_activity_logs
CREATE TABLE IF NOT EXISTS pr_users_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: roles_activity_logs
CREATE TABLE IF NOT EXISTS roles_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: user_roles_activity_logs
CREATE TABLE IF NOT EXISTS user_roles_activity_logs (

  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)

) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_company_master_activity_logs
CREATE TABLE IF NOT EXISTS pr_company_master_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_employee_master_activity_logs
CREATE TABLE IF NOT EXISTS pr_employee_master_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_advance_payments_activity_logs
CREATE TABLE IF NOT EXISTS pr_advance_payments_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_advance_deductions_activity_logs
CREATE TABLE IF NOT EXISTS pr_advance_deductions_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_user_permissions_activity_logs
CREATE TABLE IF NOT EXISTS pr_user_permissions_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_department_master_activity_logs
CREATE TABLE IF NOT EXISTS pr_department_master_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_designation_master_activity_logs
CREATE TABLE IF NOT EXISTS pr_designation_master_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_leave_type_master_activity_logs
CREATE TABLE IF NOT EXISTS pr_leave_type_master_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_permission_master_activity_logs
CREATE TABLE IF NOT EXISTS pr_permission_master_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_employee_address_activity_logs
CREATE TABLE IF NOT EXISTS pr_employee_address_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_employee_qualification_activity_logs
CREATE TABLE IF NOT EXISTS pr_employee_qualification_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_employee_experience_activity_logs
CREATE TABLE IF NOT EXISTS pr_employee_experience_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_employee_documents_activity_logs
CREATE TABLE IF NOT EXISTS pr_employee_documents_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_trip_master_activity_logs
CREATE TABLE IF NOT EXISTS pr_trip_master_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_deduction_type_master_activity_logs
CREATE TABLE IF NOT EXISTS pr_deduction_type_master_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_incentive_type_master_activity_logs
CREATE TABLE IF NOT EXISTS pr_incentive_type_master_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_mess_settings_activity_logs
CREATE TABLE IF NOT EXISTS pr_mess_settings_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: face_templates
CREATE TABLE IF NOT EXISTS face_templates (
  \`template_id\` char(36) NOT NULL,
  \`pr_company_id\` int DEFAULT NULL,
  \`employee_id\` int DEFAULT NULL,
  \`pose_label\` varchar(10) DEFAULT NULL,
  \`embedding\` blob DEFAULT NULL,
  \`model_version\` varchar(64) DEFAULT NULL,
  \`quality_score\` float DEFAULT NULL,
  \`frame_path\` text DEFAULT NULL,
  \`created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`template_id\`),
  KEY \`idx_face_templates_company\` (\`pr_company_id\`),
  KEY \`idx_face_templates_employee\` (\`employee_id\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;



-- Initial Seed Data
INSERT IGNORE INTO pr_module_master (\`pr_module_id\`, \`pr_module_code\`, \`pr_module_name\`, \`pr_is_active\`, \`pr_created_at\`) VALUES (1,'DASHBOARD','Dashboard',1,'2026-07-06 11:53:37'),(2,'COMPANY','Company',1,'2026-07-06 11:53:37'),(3,'DEPARTMENT','Department',1,'2026-07-06 11:53:37'),(4,'DESIGNATION','Designation',1,'2026-07-06 11:53:37'),(5,'EMPLOYEE','Employee',1,'2026-07-06 11:53:37'),(6,'SHIFT_MANAGEMENT','Shift Management',1,'2026-07-06 11:53:37'),(7,'SHIFT_ASSIGNMENT','Shift Assignment',1,'2026-07-06 11:53:37'),(8,'ATTENDANCE','Attendance',1,'2026-07-06 11:53:37'),(9,'MANUAL_ATTENDANCE','Manual Attendance',1,'2026-07-06 11:53:37'),(10,'BIOMETRIC','Biometric Sync',1,'2026-07-06 11:53:37'),(11,'PERMISSIONS','Permission Requests',1,'2026-07-06 11:53:37'),(12,'PERMISSION_MASTER','Permission Master',1,'2026-07-06 11:53:37'),(13,'LEAVE','Leave Management',1,'2026-07-06 11:53:37'),(14,'LEAVE_TYPE','Leave Type',1,'2026-07-06 11:53:37'),(15,'LEAVE_ALLOCATION','Leave Allocation',1,'2026-07-06 11:53:37'),(16,'LEAVE_ENTITLEMENT','Leave Entitlement',1,'2026-07-06 11:53:37'),(17,'SALARY_STRUCTURE','Salary Structure',1,'2026-07-06 11:53:37'),(18,'PAYROLL','Payroll Processing',1,'2026-07-06 11:53:37'),(19,'INCENTIVE','Incentive Management',1,'2026-07-06 11:53:37'),(20,'TRIP','Trip Tracking',1,'2026-07-06 11:53:37'),(21,'OT_RULES','OT Rules',1,'2026-07-06 11:53:37'),(22,'OT_MANAGEMENT','OT Management',1,'2026-07-06 11:53:37'),(23,'ITD','ITD Declarations',1,'2026-07-06 11:53:37'),(24,'REPORTS','Reports',1,'2026-07-06 11:53:37'),(25,'USER_MANAGEMENT','User Management',1,'2026-07-06 11:53:37'),(26,'ROLE_PERMISSION','Role Permission',1,'2026-07-06 11:53:37'),(27,'LEAVE_REQUEST','Leave Requests',1,'2026-07-06 11:53:37'),(28,'USERS','Users',1,'2026-07-06 11:53:37'),(29,'ATTENDANCE_RECORDS','Attendance Records',1,'2026-07-06 11:53:37'),(30,'OT_AMOUNT','OT Amount',1,'2026-07-06 11:53:37'),(31,'SUB_DEPARTMENT','Sub Departments',1,'2026-07-15 15:45:52'),(32,'ADD_EMPLOYEE','Add Employee',1,'2026-07-15 15:45:52'),(33,'TRANSFER_EMPLOYEE','Transfer Employee',1,'2026-07-15 15:45:52'),(34,'TRANSFER_HISTORY','Transfer History',1,'2026-07-15 15:45:52'),(35,'DEPARTMENT_HISTORY','Department History',1,'2026-07-15 15:45:52'),(36,'DRIVER_TRIPS','Driver Trips',1,'2026-07-15 15:45:52'),(37,'CALCULATE_PAYROLL','Calculate Payroll',1,'2026-07-15 15:45:52'),(38,'CONSOLIDATED_SALARY_SLIP','Consolidated Slips',1,'2026-07-15 15:45:52'),(39,'SPLIT_AMOUNT','Split Amount',1,'2026-07-15 15:45:52'),(40,'RULES','Rules',1,'2026-07-15 15:45:52'),(41,'BACKUP_RESTORE','Backup & Restore',1,'2026-07-15 15:45:52'),(42,'ADVANCE_DEDUCTION','Advance & Deduction',1,'2026-07-30 13:19:16');
-- Table: pr_mess_settings
CREATE TABLE IF NOT EXISTS pr_mess_settings (
  \`id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT '1',
  \`mess_mobile_number\` varchar(50) DEFAULT '',
  \`schedule_time\` varchar(10) DEFAULT '',
  \`is_enabled\` tinyint DEFAULT '0',
  \`last_sent_date\` varchar(20) DEFAULT NULL,
  \`updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_holiday_master
CREATE TABLE IF NOT EXISTS pr_holiday_master (
  \`pr_holiday_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_holiday_name\` varchar(150) NOT NULL,
  \`pr_holiday_date\` date NOT NULL,
  \`pr_holiday_type\` enum('PAID','UNPAID') DEFAULT 'PAID' NOT NULL,
  \`pr_holiday_session\` enum('FULL_DAY','MORNING_HALF','EVENING_HALF') DEFAULT 'FULL_DAY' NOT NULL,
  \`pr_applicable_branch\` varchar(100) DEFAULT 'ALL',
  \`pr_description\` text NULL,
  \`pr_is_active\` tinyint(1) DEFAULT '1' NOT NULL,
  \`pr_created_at\` timestamp DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) NULL,
  \`pr_updated_at\` timestamp DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`pr_updated_by\` varchar(100) NULL,
  PRIMARY KEY (\`pr_holiday_id\`),
  INDEX (\`pr_company_id\`),
  INDEX (\`pr_holiday_date\`),
  UNIQUE KEY \`uq_company_branch_date\` (\`pr_company_id\`, \`pr_applicable_branch\`, \`pr_holiday_date\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_holiday_master_activity_logs
CREATE TABLE IF NOT EXISTS pr_holiday_master_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`module_name\` varchar(100) NULL,
  \`table_name\` varchar(100) NOT NULL,
  \`record_id\` varchar(100) NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) DEFAULT NULL,
  \`changed_at\` timestamp DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  INDEX (\`pr_company_id\`),
  INDEX (\`table_name\`, \`record_id\`),
  INDEX (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_bank_types
CREATE TABLE IF NOT EXISTS pr_bank_types (
  \`pr_bank_type_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_bank_type_name\` varchar(100) NOT NULL,
  \`pr_is_active\` tinyint(1) DEFAULT '1',
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`pr_bank_type_id\`),
  KEY \`idx_bank_types_company\` (\`pr_company_id\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_employment_statuses
CREATE TABLE IF NOT EXISTS pr_employment_statuses (
  \`pr_status_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_status_code\` varchar(50) NOT NULL,
  \`pr_status_name\` varchar(100) NOT NULL,
  \`pr_description\` varchar(255) NULL,
  \`created_at\` timestamp DEFAULT CURRENT_TIMESTAMP,
  \`updated_at\` timestamp DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (\`pr_status_id\`),
  KEY \`idx_emp_status_company\` (\`pr_company_id\`),
  UNIQUE KEY \`pr_status_code\` (\`pr_status_code\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_notifications
CREATE TABLE IF NOT EXISTS pr_notifications (
  \`pr_notification_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_user_id\` int NULL,
  \`pr_employee_id\` int NULL,
  \`pr_company_id\` int DEFAULT '1',
  \`pr_category\` varchar(50) NOT NULL DEFAULT 'ANNOUNCEMENT',
  \`pr_title\` varchar(255) NOT NULL,
  \`pr_message\` text NOT NULL,
  \`pr_is_read\` tinyint(1) DEFAULT '0',
  \`pr_is_deleted\` tinyint(1) DEFAULT '0',
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_related_id\` varchar(100) NULL,
  \`pr_action_route\` varchar(100) NULL,
  PRIMARY KEY (\`pr_notification_id\`),
  INDEX \`idx_notif_user\` (\`pr_user_id\`, \`pr_is_read\`, \`pr_is_deleted\`),
  INDEX \`idx_notif_emp\` (\`pr_employee_id\`, \`pr_is_read\`, \`pr_is_deleted\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_biometric_raw_punches
CREATE TABLE IF NOT EXISTS pr_biometric_raw_punches (
  \`pr_punch_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`pr_device_user_id\` varchar(50) NOT NULL,
  \`pr_punch_time\` datetime NOT NULL,
  \`pr_punch_state\` int DEFAULT NULL,
  \`pr_punch_direction\` varchar(20) NOT NULL DEFAULT 'IN',
  \`pr_verify_method\` varchar(50) DEFAULT NULL,
  \`pr_device_id\` varchar(100) DEFAULT NULL,
  \`pr_device_ip\` varchar(50) DEFAULT NULL,
  \`pr_raw_data\` text DEFAULT NULL,
  \`pr_sync_status\` varchar(20) DEFAULT 'SYNCED',
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`pr_punch_id\`),
  UNIQUE KEY \`uq_device_punch\` (\`pr_company_id\`, \`pr_device_user_id\`, \`pr_punch_time\`),
  KEY \`idx_punch_emp_time\` (\`pr_company_id\`, \`pr_employee_id\`, \`pr_punch_time\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_biometric_device_cache
CREATE TABLE IF NOT EXISTS pr_biometric_device_cache (
  \`pr_cache_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL DEFAULT '0',
  \`pr_ip\` varchar(45) NOT NULL,
  \`pr_port\` int NOT NULL DEFAULT '4370',
  \`pr_comm_key_hash\` varchar(64) DEFAULT NULL,
  \`pr_preferred_method\` enum('node_zklib','zkemkeeper_sdk','direct_socket') DEFAULT NULL,
  \`pr_preferred_transport\` enum('tcp','udp','sdk') DEFAULT NULL,
  \`pr_last_status\` enum('SUCCESS','FAILED','TIMEOUT','AUTH_FAILED') DEFAULT NULL,
  \`pr_last_error\` text DEFAULT NULL,
  \`pr_last_duration_ms\` int DEFAULT NULL,
  \`pr_consecutive_failures\` int NOT NULL DEFAULT '0',
  \`pr_last_success_at\` datetime DEFAULT NULL,
  \`pr_last_attempt_at\` datetime DEFAULT NULL,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (\`pr_cache_id\`),
  UNIQUE KEY \`uq_device_cache\` (\`pr_company_id\`, \`pr_ip\`, \`pr_port\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_biometric_user_mapping
CREATE TABLE IF NOT EXISTS pr_biometric_user_mapping (
  \`pr_mapping_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_device_user_id\` varchar(50) NOT NULL,
  \`pr_employee_id\` int NOT NULL,
  \`pr_device_serial\` varchar(100) DEFAULT NULL,
  \`is_enrolled\` tinyint(1) DEFAULT '0',
  \`pushed_at\` datetime DEFAULT NULL,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  PRIMARY KEY (\`pr_mapping_id\`),
  UNIQUE KEY \`uq_bio_user_map\` (\`pr_company_id\`, \`pr_device_user_id\`),
  KEY \`idx_bio_map_employee\` (\`pr_company_id\`, \`pr_employee_id\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_biometric_device_log
CREATE TABLE IF NOT EXISTS pr_biometric_device_log (
  \`pr_log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_ip\` varchar(45) DEFAULT NULL,
  \`pr_port\` int DEFAULT NULL,
  \`pr_serial\` varchar(100) DEFAULT NULL,
  \`pr_event\` varchar(50) NOT NULL,
  \`pr_status\` varchar(20) NOT NULL,
  \`pr_message\` text,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  PRIMARY KEY (\`pr_log_id\`),
  KEY \`idx_bio_dev_log_time\` (\`pr_created_at\`),
  KEY \`idx_bio_dev_log_ip\` (\`pr_ip\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_biometric_deleted_records
CREATE TABLE IF NOT EXISTS pr_biometric_deleted_records (
  \`id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`device_ip\` varchar(50) NOT NULL,
  \`device_port\` int NOT NULL DEFAULT 4370,
  \`delete_type\` enum('USER','FINGERPRINT','ATTENDANCE_LOG') NOT NULL,
  \`device_user_id\` varchar(50) NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`employee_name\` varchar(150) DEFAULT NULL,
  \`role\` varchar(50) DEFAULT NULL,
  \`card_no\` varchar(50) DEFAULT NULL,
  \`fingerprint_count\` int DEFAULT 0,
  \`deleted_snapshot\` json DEFAULT NULL,
  \`backup_id\` int DEFAULT NULL,
  \`backup_uuid\` varchar(36) DEFAULT NULL,
  \`deleted_by\` varchar(100) NOT NULL,
  \`deleted_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`status\` varchar(20) DEFAULT 'SUCCESS',
  \`notes\` varchar(255) DEFAULT NULL,
  PRIMARY KEY (\`id\`),
  KEY \`idx_del_comp_dev\` (\`pr_company_id\`, \`device_ip\`),
  KEY \`idx_del_dev_user\` (\`device_user_id\`),
  KEY \`idx_del_time\` (\`deleted_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO pr_employment_statuses (\`pr_status_code\`, \`pr_status_name\`, \`pr_description\`) VALUES
('ACTIVE', 'Active', 'Active employee'),
('TERMINATED', 'Terminated', 'Terminated employee'),
('RELIEVED', 'Relieved', 'Relieved employee');

INSERT IGNORE INTO roles (\`pr_company_id\`, \`name\`) SELECT (SELECT pr_company_id FROM pr_company_master WHERE pr_is_active = 1 ORDER BY pr_company_id ASC LIMIT 1), 'OWNER';
-- Table: pr_tds_challan
CREATE TABLE IF NOT EXISTS pr_tds_challan (
  \`id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_payroll_month\` varchar(7) NOT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`pr_challan_no\` varchar(64) DEFAULT NULL,
  \`pr_challan_date\` date DEFAULT NULL,
  \`updated_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`),
  KEY \`idx_tds_challan_lookup\` (\`pr_company_id\`,\`pr_payroll_month\`,\`pr_employee_id\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_tds_challan_activity_logs
CREATE TABLE IF NOT EXISTS pr_tds_challan_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_salary_preparation
CREATE TABLE IF NOT EXISTS pr_salary_preparation (
  \`id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`employee_id\` int NOT NULL,
  \`pr_payroll_id\` int DEFAULT NULL,
  \`pr_salary_structure_id\` int DEFAULT NULL,
  \`pr_employee_code\` varchar(50) DEFAULT NULL,
  \`pr_employee_name\` varchar(150) DEFAULT NULL,
  \`pr_department_name\` varchar(100) DEFAULT NULL,
  \`pr_designation_name\` varchar(100) DEFAULT NULL,
  \`salary_type\` enum('Monthly','Weekly','Daily','Hourly') NOT NULL,
  \`preparation_cycle\` enum('Monthly','Weekly') NOT NULL DEFAULT 'Monthly',
  \`period_start_date\` date NOT NULL,
  \`period_end_date\` date NOT NULL,
  \`payroll_month\` varchar(32) DEFAULT NULL,
  \`pr_deduction_basis\` varchar(50) DEFAULT 'TOTAL_SALARY',
  \`pr_payroll_status\` varchar(30) DEFAULT 'GENERATED',
  \`working_days\` decimal(6,2) NOT NULL DEFAULT '0.00',
  \`paid_days\` decimal(6,2) NOT NULL DEFAULT '0.00',
  \`total_hours\` decimal(8,2) NOT NULL DEFAULT '0.00',
  \`pr_regular_work_hours\` decimal(8,2) NOT NULL DEFAULT '0.00',
  \`pr_hourly_rate\` decimal(10,2) NOT NULL DEFAULT '0.00',
  \`pr_lop_days\` decimal(6,2) NOT NULL DEFAULT '0.00',
  \`pr_full_present_days\` decimal(6,2) NOT NULL DEFAULT '0.00',
  \`pr_half_days\` decimal(6,2) NOT NULL DEFAULT '0.00',
  \`pr_week_off_days\` decimal(6,2) NOT NULL DEFAULT '0.00',
  \`pr_paid_leave_days\` decimal(6,2) NOT NULL DEFAULT '0.00',
  \`pr_eligible_paid_leave_days\` decimal(6,2) NOT NULL DEFAULT '0.00',
  \`pr_actual_present_days\` decimal(6,2) NOT NULL DEFAULT '0.00',
  \`pr_absent_days\` decimal(6,2) NOT NULL DEFAULT '0.00',
  \`pr_unpaid_leave_days\` decimal(6,2) NOT NULL DEFAULT '0.00',
  \`pr_late_penalty_days\` decimal(6,2) NOT NULL DEFAULT '0.00',
  \`pr_daily_gross_rate\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_lop_deduction\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_basic_salary\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_hra\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_conveyance\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_medical\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_da\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_lta\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_special_allowance\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_bonus\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_ot_hours\` decimal(8,2) NOT NULL DEFAULT '0.00',
  \`pr_ot_rate_per_hour\` decimal(10,2) NOT NULL DEFAULT '0.00',
  \`pr_ot_amount\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_system_ot_hours\` decimal(8,2) NOT NULL DEFAULT '0.00',
  \`pr_system_ot_amount\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_incentive_amount\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_custom_deduction_amount\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_advance_deduction\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_mess_fees\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_advance_payment\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_split_amount\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_split_amount_1\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_split_amount_2\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_remaining_amount\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_pf_employee\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_esi_employee\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_professional_tax\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_income_tax\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_pf_employer\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_esi_employer\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`gross_salary\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`total_deductions\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`net_salary\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_ctc_monthly\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`prepared_salary_json\` longtext NOT NULL,
  \`salary_snapshot_json\` longtext,
  \`prepared_mode\` enum('MANUAL','AUTO') NOT NULL,
  \`is_locked\` tinyint(1) NOT NULL DEFAULT '1',
  \`prepared_at\` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  \`prepared_by\` varchar(100) DEFAULT NULL,
  \`created_at\` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  \`updated_at\` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`uq_company_emp_period\` (\`pr_company_id\`,\`employee_id\`,\`salary_type\`,\`period_start_date\`,\`period_end_date\`),
  KEY \`idx_company_period\` (\`pr_company_id\`,\`salary_type\`,\`period_start_date\`,\`period_end_date\`),
  KEY \`idx_emp_overlap\` (\`pr_company_id\`,\`employee_id\`,\`is_locked\`,\`period_start_date\`,\`period_end_date\`),
  KEY \`idx_company_basis_overlap\` (\`pr_company_id\`,\`salary_type\`,\`is_locked\`,\`period_start_date\`,\`period_end_date\`),
  KEY \`idx_prepared_at\` (\`prepared_at\`),
  KEY \`idx_payroll_id\` (\`pr_payroll_id\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_export_templates
CREATE TABLE IF NOT EXISTS pr_export_templates (
  \`pr_template_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_template_name\` varchar(120) NOT NULL,
  \`pr_columns_json\` longtext NOT NULL,
  \`pr_created_by\` varchar(100) DEFAULT NULL,
  \`pr_created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  \`pr_updated_at\` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (\`pr_template_id\`),
  KEY \`idx_export_templates_company\` (\`pr_company_id\`),
  UNIQUE KEY \`uq_template_name\` (\`pr_template_name\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_login_history
CREATE TABLE IF NOT EXISTS pr_login_history (
  \`pr_login_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_user_id\` int DEFAULT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`pr_username\` varchar(100) DEFAULT NULL,
  \`pr_phone\` varchar(50) DEFAULT NULL,
  \`pr_role\` varchar(100) DEFAULT NULL,
  \`pr_device_type\` varchar(20) NOT NULL DEFAULT 'DESKTOP',
  \`pr_login_status\` enum('SUCCESS','FAILED','BLOCKED') NOT NULL DEFAULT 'SUCCESS',
  \`pr_failure_reason\` varchar(255) DEFAULT NULL,
  \`pr_ip_address\` varchar(45) DEFAULT NULL,
  \`pr_user_agent\` varchar(500) DEFAULT NULL,
  \`pr_db_name\` varchar(100) DEFAULT NULL,
  \`pr_login_at\` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  \`pr_logout_at\` datetime DEFAULT NULL,
  \`total_activity_hours\` varchar(50) DEFAULT NULL,
  PRIMARY KEY (\`pr_login_id\`),
  KEY \`idx_login_user_time\` (\`pr_user_id\`,\`pr_login_at\`),
  KEY \`idx_login_company_time\` (\`pr_company_id\`,\`pr_login_at\`),
  KEY \`idx_login_status_time\` (\`pr_login_status\`,\`pr_login_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_ot_ledger
CREATE TABLE IF NOT EXISTS pr_ot_ledger (
  \`id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int NOT NULL,
  \`pr_month\` varchar(7) NOT NULL,
  \`pr_earned_ot_hours\` decimal(10,2) NOT NULL DEFAULT '0.00',
  \`pr_earned_ot_amount\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_paid_ot_amount\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_payout_source\` varchar(50) NOT NULL DEFAULT 'pending',
  \`pr_payout_date\` date DEFAULT NULL,
  \`pr_remarks\` varchar(255) DEFAULT NULL,
  \`created_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  \`updated_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`uniq_company_emp_month\` (\`pr_company_id\`,\`pr_employee_id\`,\`pr_month\`),
  KEY \`idx_company_emp\` (\`pr_company_id\`,\`pr_employee_id\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_ot_payout_history
CREATE TABLE IF NOT EXISTS pr_ot_payout_history (
  \`id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int NOT NULL,
  \`pr_payout_month\` varchar(7) NOT NULL,
  \`pr_payout_amount\` decimal(12,2) NOT NULL,
  \`pr_payout_type\` enum('full','partial') NOT NULL DEFAULT 'full',
  \`pr_payout_channel\` enum('salary_calculation','standalone_page') NOT NULL DEFAULT 'standalone_page',
  \`pr_remarks\` varchar(255) DEFAULT NULL,
  \`created_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`),
  KEY \`idx_payout_company_emp\` (\`pr_company_id\`,\`pr_employee_id\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_approval_hierarchy_tiers
CREATE TABLE IF NOT EXISTS pr_approval_hierarchy_tiers (
  \`pr_tier_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_tier_level\` int NOT NULL,
  \`pr_tier_name\` varchar(100) NOT NULL,
  \`pr_description\` varchar(255) DEFAULT NULL,
  \`pr_can_approve_all\` tinyint(1) NOT NULL DEFAULT '0',
  \`pr_can_approve_subordinates\` tinyint(1) NOT NULL DEFAULT '0',
  \`pr_created_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`pr_tier_id\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_approval_workflows
CREATE TABLE IF NOT EXISTS pr_approval_workflows (
  \`pr_workflow_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_request_type\` varchar(50) NOT NULL,
  \`pr_requester_tier_level\` int NOT NULL,
  \`pr_approver_scope\` varchar(50) NOT NULL DEFAULT 'BOTH',
  \`pr_is_active\` tinyint(1) NOT NULL DEFAULT '1',
  \`pr_updated_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (\`pr_workflow_id\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_ot_payout_settings
CREATE TABLE IF NOT EXISTS pr_ot_payout_settings (
  \`pr_company_id\` int NOT NULL,
  \`pr_ot_payout_mode\` enum('auto_include','ask_before_salary','standalone_only') NOT NULL DEFAULT 'ask_before_salary',
  \`updated_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (\`pr_company_id\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: pr_ot_salary_decisions
CREATE TABLE IF NOT EXISTS pr_ot_salary_decisions (
  \`id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`pr_employee_id\` int NOT NULL,
  \`pr_salary_month\` varchar(7) NOT NULL,
  \`pr_decision\` enum('full','partial','skip') NOT NULL,
  \`pr_amount\` decimal(12,2) NOT NULL DEFAULT '0.00',
  \`pr_remarks\` varchar(255) DEFAULT NULL,
  \`updated_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`uniq_comp_emp_month\` (\`pr_company_id\`,\`pr_employee_id\`,\`pr_salary_month\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: face_attendance
CREATE TABLE IF NOT EXISTS face_attendance (
  \`face_attendance_id\` bigint NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int NOT NULL,
  \`employee_id\` varchar(50) NOT NULL,
  \`punch_date\` date NOT NULL,
  \`punch_in\` varchar(20) DEFAULT NULL,
  \`punch_out\` varchar(20) DEFAULT NULL,
  \`punch_records\` text DEFAULT NULL,
  \`created_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  \`updated_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (\`face_attendance_id\`),
  UNIQUE KEY \`uniq_emp_date\` (\`pr_company_id\`,\`employee_id\`,\`punch_date\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: sync_timing
CREATE TABLE IF NOT EXISTS sync_timing (
  \`id\` int NOT NULL AUTO_INCREMENT,
  \`sync_type\` varchar(50) NOT NULL,
  \`sync_date\` date NOT NULL,
  \`sync_time\` time NOT NULL,
  \`created_by\` varchar(100) DEFAULT NULL,
  \`created_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`),
  KEY \`idx_sync_type\` (\`sync_type\`),
  KEY \`idx_sync_date_time\` (\`sync_date\`,\`sync_time\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Table: attendance_temporary
CREATE TABLE IF NOT EXISTS attendance_temporary (
  \`id\` int NOT NULL AUTO_INCREMENT,
  \`sync_id\` int NOT NULL,
  \`employee_ID\` varchar(50) NOT NULL,
  \`punch_date\` date NOT NULL,
  \`punch_time\` time NOT NULL,
  \`sync_date\` date NOT NULL,
  \`sync_time\` time NOT NULL,
  \`punch_type\` varchar(20) DEFAULT NULL,
  \`device_id\` varchar(50) DEFAULT NULL,
  \`created_by\` varchar(100) DEFAULT NULL,
  \`created_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`),
  KEY \`idx_sync_id\` (\`sync_id\`),
  KEY \`idx_emp_date\` (\`employee_ID\`,\`punch_date\`),
  KEY \`idx_sync_date\` (\`sync_date\`),
  KEY \`idx_punch_dt\` (\`punch_date\`,\`punch_time\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- Activity log tables for additional business/config tables
CREATE TABLE IF NOT EXISTS pr_salary_preparation_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pr_employee_itd_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pr_ot_ledger_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pr_ot_payout_history_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pr_ot_payout_settings_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pr_ot_salary_decisions_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pr_approval_workflows_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pr_approval_hierarchy_tiers_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pr_export_templates_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS face_templates_activity_logs (
  \`log_id\` int NOT NULL AUTO_INCREMENT,
  \`pr_company_id\` int DEFAULT NULL,
  \`pr_employee_id\` int DEFAULT NULL,
  \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  \`old_data\` json DEFAULT NULL,
  \`new_data\` json DEFAULT NULL,
  \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`log_id\`),
  KEY \`pr_company_id\` (\`pr_company_id\`),
  KEY \`table_name\` (\`table_name\`,\`record_id\`),
  KEY \`changed_at\` (\`changed_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET FOREIGN_KEY_CHECKS = 1;
`;
