/**
 * Utility to identify which module/step caused an error during Employee Creation or Editing.
 * Provides user-friendly module attribution and guidance so users know exactly which section to check.
 */

export interface ParsedModuleError {
    moduleName: string;
    desktopStep: number;
    mobileStep: number;
    displayMessage: string;
    shortTitle: string;
    field?: string;
    originalError: string;
}

export function parseModuleError(error: any): ParsedModuleError {
    const rawMsg = typeof error === 'string'
        ? error
        : error?.message || error?.error || error?.data?.message || JSON.stringify(error || '');

    const lower = (rawMsg || '').toLowerCase();

    // 1. Documents & Attachments (Desktop Step 4, Mobile Step 5)
    if (
        lower.includes('pr_file_path') ||
        lower.includes('pr_employee_documents') ||
        lower.includes('pr_document') ||
        lower.includes('document') ||
        lower.includes('attachment') ||
        lower.includes('aadhaar_doc') ||
        lower.includes('pan_doc') ||
        lower.includes('file_path')
    ) {
        let explanation = 'There was an issue processing uploaded documents or document numbers.';
        if (lower.includes('data too long for column') && lower.includes('pr_file_path')) {
            explanation = "Uploaded document file data is too large for the storage column ('pr_file_path'). Please upload compressed/smaller image or PDF documents.";
        } else if (lower.includes('duplicate')) {
            explanation = 'A document with this number already exists. Please verify the document numbers entered.';
        }
        return {
            moduleName: 'Documents & Attachments',
            desktopStep: 4,
            mobileStep: 5,
            field: 'pr_file_path',
            shortTitle: 'Documents & Attachments Error',
            displayMessage: `[Documents & Attachments Module Error]\n\n${explanation}\n\nTechnical Error: ${rawMsg}`,
            originalError: rawMsg
        };
    }

    // 2. Address Details (Desktop Step 1, Mobile Step 2)
    if (
        lower.includes('pr_employee_address') ||
        lower.includes('pr_address') ||
        lower.includes('address_line') ||
        lower.includes('pr_pincode') ||
        lower.includes('pincode') ||
        lower.includes('pr_city') ||
        lower.includes('pr_district') ||
        lower.includes('pr_state') ||
        lower.includes('pr_country')
    ) {
        return {
            moduleName: 'Address Details',
            desktopStep: 1,
            mobileStep: 2,
            shortTitle: 'Address Details Error',
            displayMessage: `[Address Details Module Error]\n\nPlease check the Address section. Ensure address line, city, district, state, country, and 6-digit pincode are valid.\n\nTechnical Error: ${rawMsg}`,
            originalError: rawMsg
        };
    }

    // 3. Qualifications (Desktop Step 2, Mobile Step 3)
    if (
        lower.includes('pr_employee_qualifications') ||
        lower.includes('pr_qualification') ||
        lower.includes('pr_degree') ||
        lower.includes('institution') ||
        lower.includes('degree_name') ||
        lower.includes('year_of_passing')
    ) {
        return {
            moduleName: 'Qualifications',
            desktopStep: 2,
            mobileStep: 3,
            shortTitle: 'Qualifications Error',
            displayMessage: `[Qualifications Module Error]\n\nPlease check the Qualifications section. Ensure degree, institution, and passing year details are entered accurately.\n\nTechnical Error: ${rawMsg}`,
            originalError: rawMsg
        };
    }

    // 4. Experience (Desktop Step 3, Mobile Step 4)
    if (
        lower.includes('pr_employee_experience') ||
        lower.includes('pr_experience') ||
        lower.includes('last_drawn_salary') ||
        lower.includes('exit_date') ||
        lower.includes('company_name_exp')
    ) {
        return {
            moduleName: 'Experience',
            desktopStep: 3,
            mobileStep: 4,
            shortTitle: 'Experience Error',
            displayMessage: `[Experience Module Error]\n\nPlease check the Experience section. Ensure company name, designation, and valid employment dates are entered.\n\nTechnical Error: ${rawMsg}`,
            originalError: rawMsg
        };
    }

    // 5. Bank Details (Desktop Step 5, Mobile Step 6)
    if (
        lower.includes('pr_employee_bank_details') ||
        lower.includes('pr_bank') ||
        lower.includes('pr_account_number') ||
        lower.includes('pr_ifsc') ||
        lower.includes('pr_upi') ||
        lower.includes('account number') ||
        lower.includes('ifsc') ||
        lower.includes('bank_name') ||
        lower.includes('payment_mode')
    ) {
        return {
            moduleName: 'Bank Details',
            desktopStep: 5,
            mobileStep: 6,
            shortTitle: 'Bank Details Error',
            displayMessage: `[Bank Details Module Error]\n\nPlease check the Bank Details section. Ensure bank name, account number (9-18 digits), and IFSC code are correct.\n\nTechnical Error: ${rawMsg}`,
            originalError: rawMsg
        };
    }

    // 6. Leave Entitlements (Desktop Step 6, Mobile Step 7)
    if (
        lower.includes('pr_employee_leave') ||
        lower.includes('pr_leave') ||
        lower.includes('leave_code') ||
        lower.includes('leave_name') ||
        lower.includes('max_per_year')
    ) {
        return {
            moduleName: 'Leave Entitlements',
            desktopStep: 6,
            mobileStep: 7,
            shortTitle: 'Leave Entitlements Error',
            displayMessage: `[Leave Entitlements Module Error]\n\nPlease check the Leave Entitlements section. Ensure leave codes and allocated days per year are valid.\n\nTechnical Error: ${rawMsg}`,
            originalError: rawMsg
        };
    }

    // 7. OT Allocation (Desktop Step 7, Mobile Step 8)
    if (
        lower.includes('pr_ot_') ||
        lower.includes('overtime') ||
        lower.includes('ot_rate') ||
        lower.includes('min_working_hours') ||
        lower.includes('max_ot_hours')
    ) {
        return {
            moduleName: 'OT Allocation',
            desktopStep: 7,
            mobileStep: 8,
            shortTitle: 'OT Allocation Error',
            displayMessage: `[OT Allocation Module Error]\n\nPlease check the OT Allocation section. Ensure minimum working hours and overtime rates are properly configured.\n\nTechnical Error: ${rawMsg}`,
            originalError: rawMsg
        };
    }

    // 8. Shift Assignment (Desktop Step 8, Mobile Step 9)
    if (
        lower.includes('pr_shift') ||
        lower.includes('shift_assignment') ||
        lower.includes('shift_id') ||
        lower.includes('weekly_off') ||
        lower.includes('grace_in')
    ) {
        return {
            moduleName: 'Shift Assignment',
            desktopStep: 8,
            mobileStep: 9,
            shortTitle: 'Shift Assignment Error',
            displayMessage: `[Shift Assignment Module Error]\n\nPlease check the Shift Assignment section. Ensure shift timing, from date, and to date are valid.\n\nTechnical Error: ${rawMsg}`,
            originalError: rawMsg
        };
    }

    // Employee Type belongs to Personal Details (Desktop Step 0, Mobile Step 1)
    if (lower.includes('employee type') || lower.includes('pr_employee_type')) {
        return {
            moduleName: 'Personal Info',
            desktopStep: 0,
            mobileStep: 1,
            field: 'pr_employee_type',
            shortTitle: 'Personal Info Warning',
            displayMessage: 'Employee Type is required',
            originalError: rawMsg
        };
    }

    // Salary Type belongs to Salary Details (Desktop Step 7, Mobile Step 10)
    if (lower.includes('salary type') || lower.includes('pr_salary_type')) {
        return {
            moduleName: 'Salary Details',
            desktopStep: 7,
            mobileStep: 10,
            field: 'pr_salary_type',
            shortTitle: 'Salary Details Warning',
            displayMessage: 'Salary Type is required',
            originalError: rawMsg
        };
    }

    // 9. Salary Details (Desktop Step 9, Mobile Step 10)
    if (
        lower.includes('pr_salary') ||
        lower.includes('salary_structure') ||
        lower.includes('ctc') ||
        lower.includes('basic_percent') ||
        lower.includes('hra_percent') ||
        lower.includes('pf_amount') ||
        lower.includes('esi_percent') ||
        lower.includes('professional_tax')
    ) {
        return {
            moduleName: 'Salary Details',
            desktopStep: 9,
            mobileStep: 10,
            shortTitle: 'Salary Details Error',
            displayMessage: `[Salary Details Module Error]\n\nPlease check the Salary Details section and ensure component percentages total exactly 100%.\n\nTechnical Error: ${rawMsg}`,
            originalError: rawMsg
        };
    }

    // 10. Personal Details (Desktop Step 0, Mobile Step 1)
    if (
        lower.includes('pr_employee_master') ||
        lower.includes('pr_employee_code') ||
        lower.includes('pr_first_name') ||
        lower.includes('pr_last_name') ||
        lower.includes('pr_phone') ||
        lower.includes('pr_emergency_contact') ||
        lower.includes('pr_email') ||
        lower.includes('pr_dob') ||
        lower.includes('pr_date_of_joining') ||
        lower.includes('pr_date_of_releaving') ||
        lower.includes('pr_employment_status') ||
        lower.includes('pr_gender') ||
        lower.includes('pr_department_id') ||
        lower.includes('pr_company_id') ||
        lower.includes('pr_photo') ||
        lower.includes('duplicate entry')
    ) {
        let explanation = 'Please check the Personal Info section.';
        if (lower.includes('duplicate entry') && lower.includes('pr_employee_code')) {
            explanation = 'Employee Code already exists. Please choose a unique Employee Code.';
        } else if (lower.includes('duplicate entry') && lower.includes('pr_phone')) {
            explanation = 'Phone number is already registered with another employee.';
        } else if (lower.includes('pr_phone') || lower.includes('phone')) {
            explanation = 'Phone number must be numeric and exactly 10 digits.';
        } else if (lower.includes('pr_dob') || lower.includes('birth')) {
            explanation = 'Date of birth must be a valid calendar date with 2-digit day (01-31), 2-digit month (01-12), and 4-digit year (YYYY, 1900 or later).';
        }
        return {
            moduleName: 'Personal Details',
            desktopStep: 0,
            mobileStep: 1,
            shortTitle: 'Personal Details Error',
            displayMessage: `[Personal Details Module Error]\n\n${explanation}\n\nTechnical Error: ${rawMsg}`,
            originalError: rawMsg
        };
    }

    // Default / Fallback
    return {
        moduleName: 'Employee Form',
        desktopStep: 0,
        mobileStep: 1,
        shortTitle: 'Employee Registration Error',
        displayMessage: `[Employee Form Error]\n\n${rawMsg}`,
        originalError: rawMsg
    };
}
