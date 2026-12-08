/**
 * Form Validation Utilities
 * Contains validation functions and formatters for common form fields
 */

// ==================== FORMATTERS ====================

/**
 * Capitalize first letter of each word (Title Case for names)
 * Example: "john doe" -> "John Doe"
 * Note: Only capitalizes first letter of each word without forcing lowercase
 * on the rest, to avoid cursor position issues during typing.
 */
export const capitalizeWords = (str: string): string => {
    if (!str) return '';
    return str
        .split(' ')
        .map(word => {
            if (word.length === 0) return word;
            return word.charAt(0).toUpperCase() + word.slice(1);
        })
        .join(' ');
};

/**
 * Capitalize first letter only (for single fields)
 * Example: "hello" -> "Hello"
 */
export const capitalizeFirst = (str: string): string => {
    if (!str) return '';
    return str.charAt(0).toUpperCase() + str.slice(1).toLowerCase();
};

/**
 * Convert to uppercase (for codes, PAN, etc.)
 * Example: "abcde1234f" -> "ABCDE1234F"
 */
export const toUpperCase = (str: string): string => {
    if (!str) return '';
    return str.toUpperCase();
};

/**
 * Format phone number (Indian format: 10 digits)
 * Removes non-digits and limits to 10 characters
 */
export const formatPhoneNumber = (phone: string): string => {
    return phone.replace(/\D/g, '').slice(0, 10);
};

/**
 * Format pincode (Indian format: 6 digits)
 */
export const formatPincode = (pincode: string): string => {
    return pincode.replace(/\D/g, '').slice(0, 6);
};

// ==================== VALIDATORS ====================

/**
 * Validate PAN Number (Indian format: AAAAA1234A)
 * Format: 5 letters + 4 digits + 1 letter
 */
export const validatePAN = (pan: string): { isValid: boolean; message: string } => {
    if (!pan) return { isValid: true, message: '' }; // Optional field

    const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
    const isValid = panRegex.test(pan.toUpperCase());

    return {
        isValid,
        message: isValid ? '' : 'PAN format: 5 letters + 4 digits + 1 letter (e.g., ABCDE1234F)'
    };
};

/**
 * Validate GST Number (Indian format: 22AAAAA0000A1Z5)
 * Format: 2 digits (state code) + 10 char PAN + 1 digit + Z + 1 alphanumeric
 */
export const validateGST = (gst: string): { isValid: boolean; message: string } => {
    if (!gst) return { isValid: true, message: '' }; // Optional field

    const gstRegex = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[A-Z0-9]{1}[Z]{1}[A-Z0-9]{1}$/;
    const isValid = gstRegex.test(gst.toUpperCase());

    return {
        isValid,
        message: isValid ? '' : 'GST format: 15 characters (e.g., 22AAAAA0000A1Z5)'
    };
};

/**
 * Normalize document type strings (e.g. "Aadhaar", "aadhar card" -> "AADHAR")
 */
export const normalizeDocumentType = (docType: string): string => {
    const upper = String(docType || '').trim().toUpperCase().replace(/[\s_-]+/g, ' ');
    if (!upper) return '';

    if (
        upper === 'AADHAR' ||
        upper === 'AADHAAR' ||
        upper === 'ADHAR' ||
        upper === 'ADHAAR' ||
        upper === 'AADHAR CARD' ||
        upper === 'AADHAAR CARD' ||
        upper === 'AADHAR NO' ||
        upper === 'AADHAAR NO' ||
        upper === 'AADHAR NUMBER' ||
        upper === 'AADHAAR NUMBER' ||
        upper === 'UID' ||
        upper === 'UIDAI'
    ) {
        return 'AADHAR';
    }
    if (upper === 'PAN' || upper === 'PAN CARD' || upper === 'PAN NO' || upper === 'PAN NUMBER') {
        return 'PAN';
    }
    if (upper === 'PASSPORT') {
        return 'PASSPORT';
    }
    if (upper === 'VOTER ID' || upper === 'VOTER CARD' || upper === 'EPIC') {
        return 'VOTER_ID';
    }
    if (upper === 'DRIVING LICENSE' || upper === 'DRIVING LICENCE' || upper === 'DL' || upper === 'LICENSE' || upper === 'LICENCE') {
        return 'DRIVING_LICENSE';
    }
    return String(docType).trim().toUpperCase();
};

/**
 * Validate Aadhar Number (12 digits)
 */
export const validateAadhar = (aadhar: string): { isValid: boolean; message: string } => {
    if (!aadhar || !String(aadhar).trim()) return { isValid: true, message: '' }; // Optional field

    const cleanAadhar = String(aadhar).replace(/\s+/g, '');
    if (!/^\d+$/.test(cleanAadhar)) {
        return {
            isValid: false,
            message: 'Aadhar number must contain only numbers'
        };
    }

    if (cleanAadhar.length !== 12) {
        return {
            isValid: false,
            message: `Aadhar number must be exactly 12 digits (currently ${cleanAadhar.length})`
        };
    }

    return {
        isValid: true,
        message: ''
    };
};

/**
 * Validate Email
 */
export const validateEmail = (email: string): { isValid: boolean; message: string } => {
    if (!email) return { isValid: true, message: '' }; // Allow empty if optional

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const isValid = emailRegex.test(email.trim());

    return {
        isValid,
        message: isValid ? '' : 'Please enter a valid email address'
    };
};

/**
 * Validate Phone Number (Indian: exactly 10 digits, numeric only)
 */
export const validatePhone = (phone: string): { isValid: boolean; message: string } => {
    if (!phone || !String(phone).trim()) return { isValid: false, message: 'Phone number is required' };

    const trimmed = String(phone).trim();
    if (!/^\d{10}$/.test(trimmed)) {
        return { isValid: false, message: 'Phone number must be numeric and exactly 10 digits' };
    }

    return { isValid: true, message: '' };
};

/**
 * Validate Phone Number (Optional - only validates if provided, numeric only 10 digits)
 */
export const validatePhoneOptional = (phone: string): { isValid: boolean; message: string } => {
    if (!phone || !String(phone).trim()) return { isValid: true, message: '' }; // Optional field

    const trimmed = String(phone).trim();
    if (!/^\d{10}$/.test(trimmed)) {
        return { isValid: false, message: 'Phone number must be numeric and exactly 10 digits' };
    }

    return { isValid: true, message: '' };
};

/**
 * Validate Pincode (Indian: exactly 6 numeric digits)
 */
export const validatePincode = (pincode: string): { isValid: boolean; message: string } => {
    if (!pincode || !String(pincode).trim()) return { isValid: true, message: '' }; // Allow empty if optional

    const trimmed = String(pincode).trim();
    if (!/^\d{6}$/.test(trimmed)) {
        const digitsOnly = trimmed.replace(/\D/g, '');
        return {
            isValid: false,
            message: /^\d+$/.test(trimmed)
                ? `Pincode must be exactly 6 digits (currently ${digitsOnly.length})`
                : 'Pincode must be numeric and exactly 6 digits'
        };
    }

    return { isValid: true, message: '' };
};

/**
 * Validate PF Number (EPFO Member ID format: alphanumeric with slashes, e.g., TN/MAS/0012345/000/0001234)
 */
export const validatePF = (pf: string): { isValid: boolean; message: string } => {
    if (!pf || !String(pf).trim()) return { isValid: true, message: '' }; // Optional field

    const trimmed = String(pf).trim().toUpperCase();
    if (!/^[A-Z0-9/]+$/.test(trimmed)) {
        return {
            isValid: false,
            message: 'PF number can only contain uppercase letters, numbers, and slashes'
        };
    }

    const clean = trimmed.replace(/\//g, '');
    if (clean.length < 5 || clean.length > 22 || trimmed.length > 26) {
        return {
            isValid: false,
            message: 'PF number must be 5-26 characters (e.g., TN/MAS/1234567/000/1234567)'
        };
    }

    return { isValid: true, message: '' };
};

/**
 * Validate ESI Number (17 numeric digits)
 */
export const validateESI = (esi: string): { isValid: boolean; message: string } => {
    if (!esi || !String(esi).trim()) return { isValid: true, message: '' }; // Optional field

    const trimmed = String(esi).trim();
    if (!/^\d+$/.test(trimmed)) {
        return { isValid: false, message: 'ESI number must contain only numbers' };
    }

    if (trimmed.length !== 17) {
        return {
            isValid: false,
            message: `ESI number must be exactly 17 digits (currently ${trimmed.length})`
        };
    }

    return { isValid: true, message: '' };
};

/**
 * Validate PF UAN Number (Universal Account Number: exactly 12 numeric digits)
 */
export const validateUAN = (uan: string): { isValid: boolean; message: string } => {
    if (!uan || !String(uan).trim()) return { isValid: true, message: '' }; // Optional field

    const trimmed = String(uan).trim();
    if (!/^\d+$/.test(trimmed)) {
        return { isValid: false, message: 'UAN must contain only numbers' };
    }

    if (trimmed.length !== 12) {
        return {
            isValid: false,
            message: `UAN must be exactly 12 digits (currently ${trimmed.length})`
        };
    }

    return { isValid: true, message: '' };
};

/**
 * Validate Bank Name (letters, spaces, and standard punctuation)
 */
export const validateBankName = (bankName: string): { isValid: boolean; message: string } => {
    if (!bankName || !String(bankName).trim()) return { isValid: true, message: '' }; // Optional

    const trimmed = String(bankName).trim();
    if (trimmed.length < 2) {
        return { isValid: false, message: 'Bank name must be at least 2 characters' };
    }
    if (trimmed.length > 100) {
        return { isValid: false, message: 'Bank name cannot exceed 100 characters' };
    }
    if (!/^[A-Za-z\s.\-&']+$/.test(trimmed)) {
        return { isValid: false, message: 'Bank name should only contain letters and spaces' };
    }

    return { isValid: true, message: '' };
};

/**
 * Validate Branch Name
 */
export const validateBranchName = (branchName: string): { isValid: boolean; message: string } => {
    if (!branchName || !String(branchName).trim()) return { isValid: true, message: '' }; // Optional

    const trimmed = String(branchName).trim();
    if (trimmed.length < 2) {
        return { isValid: false, message: 'Branch name must be at least 2 characters' };
    }
    if (trimmed.length > 100) {
        return { isValid: false, message: 'Branch name cannot exceed 100 characters' };
    }
    if (!/^[A-Za-z0-9\s.\-,/()]+$/.test(trimmed)) {
        return { isValid: false, message: 'Branch name contains invalid characters' };
    }

    return { isValid: true, message: '' };
};

/**
 * Validate Bank Code (Optional alphanumeric code)
 */
export const validateBankCode = (code: string): { isValid: boolean; message: string } => {
    if (!code || !String(code).trim()) return { isValid: true, message: '' }; // Optional

    const trimmed = String(code).trim().toUpperCase();
    if (!/^[A-Z0-9_-]+$/.test(trimmed)) {
        return { isValid: false, message: 'Bank code must be alphanumeric (hyphens/underscores allowed)' };
    }
    if (trimmed.length < 2 || trimmed.length > 20) {
        return { isValid: false, message: 'Bank code must be 2-20 characters' };
    }

    return { isValid: true, message: '' };
};

/**
 * Validate IFSC Code (Indian format: 4 letters + 0 + 6 alphanumeric characters, exactly 11 characters)
 */
export const validateIFSC = (ifsc: string): { isValid: boolean; message: string } => {
    if (!ifsc || !String(ifsc).trim()) return { isValid: true, message: '' }; // Optional

    const trimmed = String(ifsc).trim().toUpperCase();
    if (trimmed.length !== 11) {
        return { isValid: false, message: `IFSC code must be exactly 11 characters (currently ${trimmed.length})` };
    }

    const ifscRegex = /^[A-Z]{4}0[A-Z0-9]{6}$/;
    const isValid = ifscRegex.test(trimmed);
    return {
        isValid,
        message: isValid ? '' : 'IFSC format: 4 letters + 0 + 6 characters (e.g., SBIN0001234)'
    };
};

/**
 * Validate Bank Account Number (9-18 digits numeric)
 */
export const validateAccountNumber = (account: string): { isValid: boolean; message: string } => {
    if (!account || !String(account).trim()) return { isValid: true, message: '' }; // Optional

    const trimmed = String(account).trim();
    if (!/^\d+$/.test(trimmed)) {
        return { isValid: false, message: 'Account number must contain only numbers' };
    }

    if (trimmed.length < 9 || trimmed.length > 18) {
        return {
            isValid: false,
            message: `Account number must be 9-18 digits (currently ${trimmed.length})`
        };
    }

    return { isValid: true, message: '' };
};

/**
 * Validate UPI ID (format: name@bank or 10-digit mobile number)
 */
export const validateUPI = (upi: string): { isValid: boolean; message: string } => {
    if (!upi || !String(upi).trim()) return { isValid: true, message: '' }; // Optional

    const trimmed = String(upi).trim();
    const upiRegex = /^[a-zA-Z0-9.\-_]{2,64}@[a-zA-Z]{2,32}$/;
    const phoneRegex = /^\d{10}$/;
    const isValid = upiRegex.test(trimmed) || phoneRegex.test(trimmed);
    return {
        isValid,
        message: isValid ? '' : 'Invalid UPI format (e.g., name@bank or 9876543210@upi)'
    };
};

/**
 * Validate all Bank Details fields collectively
 */
export const validateBankDetails = (bankDetails: any): { isValid: boolean; errors: { [key: string]: string }; firstError: string } => {
    const errors: { [key: string]: string } = {};

    if (!bankDetails) return { isValid: true, errors, firstError: '' };

    if (bankDetails.pr_bank_name) {
        const res = validateBankName(bankDetails.pr_bank_name);
        if (!res.isValid) errors.pr_bank_name = res.message;
    }

    if (bankDetails.pr_branch_name) {
        const res = validateBranchName(bankDetails.pr_branch_name);
        if (!res.isValid) errors.pr_branch_name = res.message;
    }

    if (bankDetails.pr_account_number) {
        const res = validateAccountNumber(bankDetails.pr_account_number);
        if (!res.isValid) errors.pr_account_number = res.message;
    }

    if (bankDetails.pr_ifsc_code) {
        const res = validateIFSC(bankDetails.pr_ifsc_code);
        if (!res.isValid) errors.pr_ifsc_code = res.message;
    }

    if (bankDetails.pr_upi_number) {
        const res = validateUPI(bankDetails.pr_upi_number);
        if (!res.isValid) errors.pr_upi_number = res.message;
    }

    if (bankDetails.pr_bank_code) {
        const res = validateBankCode(bankDetails.pr_bank_code);
        if (!res.isValid) errors.pr_bank_code = res.message;
    }

    if (bankDetails.pr_esi_number) {
        const res = validateESI(bankDetails.pr_esi_number);
        if (!res.isValid) errors.pr_esi_number = res.message;
    }

    if (bankDetails.pr_pf_number) {
        const res = validatePF(bankDetails.pr_pf_number);
        if (!res.isValid) errors.pr_pf_number = res.message;
    }

    if (bankDetails.pr_pf_uan_number) {
        const res = validateUAN(bankDetails.pr_pf_uan_number);
        if (!res.isValid) errors.pr_pf_uan_number = res.message;
    }

    const firstError = Object.values(errors)[0] || '';
    return {
        isValid: Object.keys(errors).length === 0,
        errors,
        firstError
    };
};

/**
 * Validate Employee Code (alphanumeric, no special chars except hyphen/underscore)
 */
export const validateEmployeeCode = (code: string): { isValid: boolean; message: string } => {
    if (!code) return { isValid: false, message: 'Employee code is required' };

    const codeRegex = /^[A-Za-z0-9_-]+$/;
    const isValid = codeRegex.test(code) && code.length >= 2 && code.length <= 20;

    return {
        isValid,
        message: isValid ? '' : 'Employee code: 2-20 alphanumeric characters (hyphen/underscore allowed)'
    };
};

/**
 * Validate Name (letters, spaces, and common name characters)
 * Requires minimum 2 characters
 */
export const validateName = (name: string, fieldName: string = 'Name'): { isValid: boolean; message: string } => {
    if (!name || !name.trim()) return { isValid: false, message: `${fieldName} is required` };

    const trimmedName = name.trim();

    // Check minimum length first
    if (trimmedName.length < 1) {
        return { isValid: false, message: `${fieldName} is required` };
    }

    // Allow letters, spaces, dots, and hyphens (for names like O'Brien, Jr., etc.)
    const nameRegex = /^[A-Za-z\s.\-']+$/;
    const isValid = nameRegex.test(trimmedName);

    return {
        isValid,
        message: isValid ? '' : `${fieldName} should only contain letters`
    };
};

/**
 * Validate Name (Optional)
 */
export const validateNameOptional = (name: string, fieldName: string = 'Name'): { isValid: boolean; message: string } => {
    if (!name || !name.trim()) return { isValid: true, message: '' };
    return validateName(name, fieldName);
};

/**
 * Validate Alphabetic only (for City, District, State, Country)
 */
export const validateAlphabetic = (value: string, fieldName: string): { isValid: boolean; message: string } => {
    if (!value || !value.trim()) return { isValid: true, message: '' }; // Optional check handled by caller
    
    const alphaRegex = /^[A-Za-z\s]+$/;
    const isValid = alphaRegex.test(value);
    
    return {
        isValid,
        message: isValid ? '' : `${fieldName} should only contain alphabetic characters`
    };
};

/**
 * Validate Calendar Date format and components
 * Enforces:
 * - Date/Day: 2 digits (01-31)
 * - Month: 2 digits (01-12)
 * - Year: 4 digits (1900-9999)
 * - Valid day for the specified month and year (leap year aware)
 * Accepts YYYY-MM-DD (standard HTML input type="date") or DD/MM/YYYY or DD-MM-YYYY
 */
export const validateCalendarDate = (dateStr: string, fieldName: string = 'Date'): { isValid: boolean; message: string; formattedDate?: string } => {
    if (!dateStr || !String(dateStr).trim()) {
        return { isValid: true, message: '' }; // Handled by required checks
    }

    const trimmed = String(dateStr).trim();

    // Check if ISO format YYYY-MM-DD or YYYY/MM/DD
    const isoMatch = trimmed.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
    // Check if DD-MM-YYYY or DD/MM/YYYY format
    const dmyMatch = trimmed.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);

    let yearStr = '';
    let monthStr = '';
    let dayStr = '';

    if (isoMatch) {
        yearStr = isoMatch[1];
        monthStr = isoMatch[2];
        dayStr = isoMatch[3];
    } else if (dmyMatch) {
        dayStr = dmyMatch[1];
        monthStr = dmyMatch[2];
        yearStr = dmyMatch[3];
    } else {
        return {
            isValid: false,
            message: `${fieldName} must be a valid date with 2-digit day (01-31), 2-digit month (01-12), and 4-digit year (YYYY)`
        };
    }

    // Check year 4 digits
    if (yearStr.length !== 4) {
        return {
            isValid: false,
            message: `${fieldName} year must be exactly 4 digits (e.g. 1995, 2024)`
        };
    }
    const year = parseInt(yearStr, 10);
    if (year < 1900 || year > 9999) {
        return {
            isValid: false,
            message: `${fieldName} must have a valid 4-digit year (YYYY, 1900 or later)`
        };
    }

    // Check month 2 digits (01-12)
    const month = parseInt(monthStr, 10);
    if (month < 1 || month > 12) {
        return {
            isValid: false,
            message: `${fieldName} month must be 2 digits between 01 and 12`
        };
    }

    // Days in month logic (leap year aware)
    const isLeapYear = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    const daysInMonths = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    const maxDays = daysInMonths[month - 1];

    const day = parseInt(dayStr, 10);
    if (day < 1 || day > maxDays) {
        return {
            isValid: false,
            message: `${fieldName} day must be 2 digits between 01 and ${String(maxDays).padStart(2, '0')} for month ${String(month).padStart(2, '0')}`
        };
    }

    const paddedMonth = String(month).padStart(2, '0');
    const paddedDay = String(day).padStart(2, '0');
    const standardIso = `${year}-${paddedMonth}-${paddedDay}`;

    return {
        isValid: true,
        message: '',
        formattedDate: standardIso
    };
};

/**
 * Get local today's date in YYYY-MM-DD format
 */
export const getTodayISODate = (): string => {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

/**
 * Validate Date is not in the future (for DOB, Date of Joining, Incorporation Date)
 * Enforces calendar format (2-digit day, 2-digit month, 4-digit year) + not a future date
 */
export const validatePastCalendarDate = (dateStr: string, fieldName: string = 'Date'): { isValid: boolean; message: string } => {
    if (!dateStr || !String(dateStr).trim()) return { isValid: true, message: '' };

    const calResult = validateCalendarDate(dateStr, fieldName);
    if (!calResult.isValid) return calResult;

    const selectedIso = calResult.formattedDate || String(dateStr).trim();
    const todayIso = getTodayISODate();

    if (selectedIso > todayIso) {
        return {
            isValid: false,
            message: `${fieldName} cannot be a future date`
        };
    }

    return { isValid: true, message: '' };
};

/**
 * Validate Employee Date of Birth:
 * Must be 2-digit day, 2-digit month, 4-digit year, past date, and employee must be at least 18 years old
 */
export const validateEmployeeDOB = (dobStr: string): { isValid: boolean; message: string } => {
    if (!dobStr || !String(dobStr).trim()) return { isValid: true, message: '' };

    const pastResult = validatePastCalendarDate(dobStr, 'Date of Birth');
    if (!pastResult.isValid) return pastResult;

    const calResult = validateCalendarDate(dobStr, 'Date of Birth');
    const iso = calResult.formattedDate || String(dobStr).trim();
    const [dobYear, dobMonth, dobDay] = iso.split('-').map(Number);
    const today = new Date();
    let age = today.getFullYear() - dobYear;
    const m = (today.getMonth() + 1) - dobMonth;
    if (m < 0 || (m === 0 && today.getDate() < dobDay)) {
        age--;
    }

    if (age < 18) {
        return {
            isValid: false,
            message: `Employee must be at least 18 years of age (current age is ${age} years)`
        };
    }

    return { isValid: true, message: '' };
};

/**
 * Validate Date Range (From Date must be <= To Date)
 */
export const validateDateRange = (
    fromDateStr: string,
    toDateStr: string,
    fromFieldName: string = 'From Date',
    toFieldName: string = 'To Date'
): { isValid: boolean; message: string } => {
    if (!fromDateStr || !toDateStr) return { isValid: true, message: '' };

    const fromVal = validateCalendarDate(fromDateStr, fromFieldName);
    if (!fromVal.isValid) return fromVal;

    const toVal = validateCalendarDate(toDateStr, toFieldName);
    if (!toVal.isValid) return toVal;

    const fromDate = new Date(fromVal.formattedDate || fromDateStr);
    const toDate = new Date(toVal.formattedDate || toDateStr);

    if (fromDate > toDate) {
        return {
            isValid: false,
            message: `${fromFieldName} cannot be after ${toFieldName}`
        };
    }
    return { isValid: true, message: '' };
};

/**
 * Legacy alias for validatePastCalendarDate
 */
export const validatePastDate = validatePastCalendarDate;

/**
 * Validate Driving License Number (Indian format)
 * Standard MoRTH / Parivahan: 2 state letters + RTO digits + year + unique number (e.g., TN0120200001234 or TN-01-2020-0001234)
 */
export const validateLicenseNumber = (license: string): { isValid: boolean; message: string } => {
    if (!license || !String(license).trim()) return { isValid: true, message: '' }; // Optional field

    const trimmed = String(license).trim().toUpperCase();

    // 1. Must start with 2 letters (state code: TN, KA, DL, MH, etc.)
    if (!/^[A-Z]{2}/.test(trimmed)) {
        return {
            isValid: false,
            message: 'License must start with a 2-letter state code (e.g., TN0120200001234)'
        };
    }

    // 2. Only alphanumeric, hyphen, slash, and space allowed
    if (!/^[A-Z0-9\s\/-]+$/.test(trimmed)) {
        return {
            isValid: false,
            message: 'License can only contain letters, numbers, hyphens, and slashes'
        };
    }

    // 3. Length check on alphanumeric characters (standard Indian DL is 15-16 chars, allowing 10-16 for legacy formats)
    const cleanChars = trimmed.replace(/[\s\/-]/g, '');
    if (cleanChars.length < 10 || cleanChars.length > 16 || trimmed.length > 20) {
        return {
            isValid: false,
            message: `License number must be 10-16 alphanumeric characters (currently ${cleanChars.length})`
        };
    }

    return {
        isValid: true,
        message: ''
    };
};

/**
 * Format Vehicle Registration Number (converts to uppercase, removes invalid characters, max 13 characters)
 * Example: "tn01ab1234" -> "TN01AB1234"
 */
export const formatVehicleNumber = (val: string): string => {
    if (!val) return '';
    return val.toUpperCase().replace(/[^A-Z0-9 -]/g, '').slice(0, 13);
};

/**
 * Validate Vehicle Registration Number (Indian format)
 * Enforces standard Indian vehicle registration numbers (e.g., TN01AB1234, TN 01 AB 1234, TN-01-AB-1234, 22BH1234AA)
 * - Must be 6 to 10 alphanumeric characters (clean) or max 13 with spaces/hyphens
 * - Must start with 2-letter state code (or 2-digit year for BH series)
 * - Must end with digits (or letters for BH)
 */
export const validateVehicleNumber = (vehicleNo: string): { isValid: boolean; message: string } => {
    if (!vehicleNo || !String(vehicleNo).trim()) {
        return { isValid: true, message: '' }; // Optional check handled by caller
    }

    const trimmed = String(vehicleNo).trim().toUpperCase();
    const clean = trimmed.replace(/[\s-]/g, '');

    if (clean.length < 6 || clean.length > 10 || trimmed.length > 13) {
        return {
            isValid: false,
            message: `Vehicle number must be 6-10 alphanumeric characters (e.g. TN01AB1234 or TN 01 AB 1234)`
        };
    }

    // Standard Indian Vehicle Reg: State (2 letters) + District/RTO (1-2 digits) + Series (0-3 letters) + Number (1-4 digits)
    // Or BH series: Year (2 digits) + BH + 4 digits + 1-2 letters
    const standardRegex = /^[A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{1,4}$/;
    const bhRegex = /^[0-9]{2}BH[0-9]{4}[A-Z]{1,2}$/;

    if (!standardRegex.test(clean) && !bhRegex.test(clean)) {
        return {
            isValid: false,
            message: 'Invalid vehicle number format (e.g. TN 01 AB 1234 or TN01AB1234)'
        };
    }

    return { isValid: true, message: '' };
};

// ==================== FIELD-SPECIFIC HANDLERS ====================

/**
 * Get formatter function based on field name
 */
export const getFormatter = (fieldName: string): ((value: string) => string) | null => {
    const formatters: { [key: string]: (value: string) => string } = {
        // Name fields - capitalize words (Title Case)
        'pr_first_name': capitalizeWords,
        'pr_middle_name': capitalizeWords,
        'pr_last_name': capitalizeWords,
        'pr_company_name': capitalizeWords,
        'pr_city': capitalizeWords,
        'pr_state': capitalizeWords,
        'pr_country': capitalizeWords,

        // Department / Designation / Leave - Title Case
        'pr_department_name': capitalizeWords,
        'pr_designation_name': capitalizeWords,
        'pr_leave_name': capitalizeWords,

        // Bank details - Title Case
        'pr_bank_name': capitalizeWords,
        'pr_branch_name': capitalizeWords,
        'pr_district': capitalizeWords,
        'pr_from_location': capitalizeWords,
        'pr_to_location': capitalizeWords,
        'pr_to_designation': capitalizeWords,
        'pr_to_bank_name': capitalizeWords,
        'pr_to_branch_name': capitalizeWords,

        // Address fields - Title Case
        'pr_address_line1': capitalizeWords,
        'pr_address_line2': capitalizeWords,

        // Qualification / Experience - Title Case
        'pr_degree_name': capitalizeWords,
        'pr_specialization': capitalizeWords,
        'pr_institution_name': capitalizeWords,
        'pr_company_name_exp': capitalizeWords,
        'pr_department': capitalizeWords,
        'pr_designation': capitalizeWords,

        // Document fields - uppercase
        'pr_pan_number': toUpperCase,
        'pr_gst_number': toUpperCase,
        'pr_company_code': toUpperCase,
        'pr_employee_code': toUpperCase,
        'pr_department_code': toUpperCase,
        'pr_license_number': toUpperCase,
        'pr_vehicle_no': formatVehicleNumber,
        'pr_leave_code': toUpperCase,
        'pr_ifsc_code': toUpperCase,
        'pr_bank_code': toUpperCase,
        'pr_pf_number': toUpperCase,
        'pr_account_number': (v: string) => v.replace(/\D/g, ''),
        'pr_esi_number': (v: string) => v.replace(/\D/g, ''),
        'pr_pf_uan_number': (v: string) => v.replace(/\D/g, ''),

        // Phone fields - numbers only
        'pr_phone': formatPhoneNumber,
        'pr_emergency_contact': formatPhoneNumber,

        // Pincode - 6 digits
        'pr_pincode': formatPincode,
    };

    return formatters[fieldName] || null;
};

/**
 * Get validator function based on field name
 */
export const getValidator = (fieldName: string): ((value: string) => { isValid: boolean; message: string }) | null => {
    const validators: { [key: string]: (value: string) => { isValid: boolean; message: string } } = {
        'pr_pan_number': validatePAN,
        'pr_gst_number': validateGST,
        'pr_email': validateEmail,
        'pr_phone': validatePhone,
        'pr_emergency_contact': validatePhoneOptional,
        'pr_pincode': validatePincode,
        'pr_pf_number': validatePF,
        'pr_esi_number': validateESI,
        'pr_employee_code': validateEmployeeCode,
        'pr_first_name': (v) => validateName(v, 'First name'),
        'pr_last_name': (v) => validateName(v, 'Last name'),
        'pr_license_number': validateLicenseNumber,
        'pr_vehicle_no': validateVehicleNumber,
        'pr_city': (v) => validateAlphabetic(v, 'City'),
        'pr_district': (v) => validateAlphabetic(v, 'District'),
        'pr_state': (v) => validateAlphabetic(v, 'State'),
        'pr_country': (v) => validateAlphabetic(v, 'Country'),
        'pr_dob': (v) => validateEmployeeDOB(v),
        'pr_date_of_joining': (v) => validatePastCalendarDate(v, 'Date of Joining'),
        'pr_date_of_releaving': (v) => validateCalendarDate(v, 'Date of Relieving'),
        'pr_confirmation_date': (v) => validateCalendarDate(v, 'Confirmation Date'),
        'pr_from_date': (v) => validateCalendarDate(v, 'From Date'),
        'pr_to_date': (v) => validateCalendarDate(v, 'To Date'),
        'pr_effective_from': (v) => validateCalendarDate(v, 'Effective From Date'),
        'pr_effective_to': (v) => validateCalendarDate(v, 'Effective To Date'),
        'pr_incorporation_date': (v) => validatePastCalendarDate(v, 'Incorporation Date'),
        'pr_contact_number': validatePhoneOptional,
        'pr_bank_name': validateBankName,
        'pr_branch_name': validateBranchName,
        'pr_bank_code': validateBankCode,
        'pr_ifsc_code': validateIFSC,
        'pr_account_number': validateAccountNumber,
        'pr_upi_number': validateUPI,
        'pr_pf_uan_number': validateUAN,
        'pr_salary_type': (v) => (!v || !String(v).trim() ? { isValid: false, message: 'Salary type is required' } : { isValid: true, message: '' }),
        'pr_shift_id': (v) => (!v || !String(v).trim() ? { isValid: false, message: 'Shift is required' } : { isValid: true, message: '' }),
    };

    return validators[fieldName] || null;
};

/**
 * Validate document number based on document type
 */
export const validateDocumentNumber = (docType: string, docNumber: string): { isValid: boolean; message: string } => {
    if (!docNumber || !String(docNumber).trim()) return { isValid: true, message: '' };

    const normalizedType = normalizeDocumentType(docType);
    const trimmedNumber = String(docNumber).trim();

    switch (normalizedType) {
        case 'AADHAR':
            return validateAadhar(trimmedNumber);
        case 'PAN':
            return validatePAN(trimmedNumber);
        case 'DRIVING_LICENSE':
            return validateLicenseNumber(trimmedNumber);
        case 'PASSPORT': {
            // Passport: 1 letter + 7 digits
            const passportRegex = /^[A-Z][0-9]{7}$/;
            const isValid = passportRegex.test(trimmedNumber.toUpperCase());
            return {
                isValid,
                message: isValid ? '' : 'Passport format: 1 letter + 7 digits (e.g., A1234567)'
            };
        }
        case 'VOTER_ID': {
            // Voter ID: 3 letters + 7 digits
            const voterRegex = /^[A-Z]{3}[0-9]{7}$/;
            const isValid = voterRegex.test(trimmedNumber.toUpperCase());
            return {
                isValid,
                message: isValid ? '' : 'Voter ID format: 3 letters + 7 digits (e.g., ABC1234567)'
            };
        }
        case 'OTHER': {
            const isValid = /^[A-Za-z0-9\s/.-]{2,50}$/.test(trimmedNumber);
            return {
                isValid,
                message: isValid ? '' : 'Document number must be 2-50 characters (letters, numbers, spaces, /, ., -)'
            };
        }
        default:
            return { isValid: true, message: '' };
    }
};

/**
 * Format document number based on document type
 */
export const formatDocumentNumber = (docType: string, docNumber: string): string => {
    if (!docNumber) return '';

    const normalizedType = normalizeDocumentType(docType);

    switch (normalizedType) {
        case 'AADHAR': {
            // Format as XXXX XXXX XXXX
            const cleanAadhar = docNumber.replace(/\D/g, '').slice(0, 12);
            return cleanAadhar.replace(/(\d{4})(?=\d)/g, '$1 ').trim();
        }
        case 'PAN':
        case 'PASSPORT':
        case 'VOTER_ID':
        case 'DRIVING_LICENSE':
            return docNumber.toUpperCase();
        default:
            return docNumber;
    }
};

export interface DocumentValidationInput {
    pr_document_type?: string | null;
    pr_document_number?: string | null;
    pr_file_path?: string | null;
    file?: unknown;
}

/**
 * Validate an employee's documents list (used by UI and API routes)
 */
export const validateEmployeeDocuments = (
    documents: DocumentValidationInput[] | null | undefined
): { isValid: boolean; errors: { [key: string]: string }; stepErrors: Array<{ field: string; message: string }>; firstError: string } => {
    const errors: { [key: string]: string } = {};
    const stepErrors: Array<{ field: string; message: string }> = [];

    if (!Array.isArray(documents)) {
        return { isValid: true, errors, stepErrors, firstError: '' };
    }

    documents.forEach((doc, index) => {
        const docNumber = doc?.pr_document_number ? String(doc.pr_document_number).trim() : '';
        const docType = doc?.pr_document_type ? String(doc.pr_document_type).trim() : '';
        const hasFile = Boolean(doc?.pr_file_path && String(doc.pr_file_path).trim()) || Boolean(doc?.file);
        const hasData = Boolean(docNumber || hasFile);

        if (hasData) {
            if (!docType) {
                errors[`doc_${index}_type`] = 'Document Type is required';
                stepErrors.push({ field: `doc_${index}_type`, message: `Document ${index + 1}: Document Type is required` });
            }
            if (docType && docNumber) {
                const docRes = validateDocumentNumber(docType, docNumber);
                if (!docRes.isValid) {
                    errors[`doc_${index}_number`] = docRes.message;
                    stepErrors.push({ field: `doc_${index}_number`, message: `Document ${index + 1} (${docType}): ${docRes.message}` });
                }
            }
        }
    });

    return {
        isValid: stepErrors.length === 0,
        errors,
        stepErrors,
        firstError: stepErrors[0]?.message || '',
    };
};

export const formatYear = (val: string | number): string => {
    return String(val || '').replace(/\D/g, '').slice(0, 4);
};

export const validateYearOfPassing = (val: string | number | null | undefined, fieldName: string = 'Year of passing'): { isValid: boolean; message: string } => {
    if (!val) {
        return { isValid: false, message: `${fieldName} is required` };
    }
    const str = String(val).trim();
    if (!/^\d{4}$/.test(str)) {
        return { isValid: false, message: `${fieldName} must be a 4-digit year (YYYY)` };
    }
    const yr = parseInt(str, 10);
    const currentYear = new Date().getFullYear();
    if (yr < 1950 || yr > currentYear + 1) {
        return { isValid: false, message: `${fieldName} must be between 1950 and ${currentYear + 1}` };
    }
    return { isValid: true, message: '' };
};

/**
 * Shared validation for Employee Master fields (used by API routes on create/update)
 */
export const validateEmployeeMasterInput = (
    employee: any,
    addresses?: any[],
    qualifications?: any[],
    bankDetails?: any,
    documents?: DocumentValidationInput[]
): { isValid: boolean; module: string; stepIndex: number; mobileStepIndex: number; message: string } => {
    if (employee) {
        if (employee.pr_salary_type !== undefined && (!employee.pr_salary_type || !String(employee.pr_salary_type).trim())) {
            return {
                isValid: false,
                module: 'Salary Details',
                stepIndex: 7,
                mobileStepIndex: 10,
                message: 'Salary Type is required',
            };
        }

        // Note: Shift assignment is non-blocking / warning-level, not a hard blocking error.
        // If unassigned, the system alerts the user with a warning modal while preserving saved data.

        if (employee.pr_dob !== undefined && employee.pr_dob !== null && String(employee.pr_dob).trim() !== '') {
            const dobResult = validateEmployeeDOB(String(employee.pr_dob).trim());
            if (!dobResult.isValid) {
                return {
                    isValid: false,
                    module: 'Personal Details',
                    stepIndex: 0,
                    mobileStepIndex: 1,
                    message: dobResult.message,
                };
            }
        }

        if (employee.pr_date_of_joining !== undefined && employee.pr_date_of_joining !== null && String(employee.pr_date_of_joining).trim() !== '') {
            const dojResult = validatePastCalendarDate(String(employee.pr_date_of_joining).trim(), 'Date of Joining');
            if (!dojResult.isValid) {
                return {
                    isValid: false,
                    module: 'Personal Details',
                    stepIndex: 0,
                    mobileStepIndex: 1,
                    message: dojResult.message,
                };
            }
        }

        if (employee.pr_phone !== undefined && employee.pr_phone !== null && String(employee.pr_phone).trim() !== '') {
            const phoneResult = validatePhone(String(employee.pr_phone).trim());
            if (!phoneResult.isValid) {
                return {
                    isValid: false,
                    module: 'Personal Details',
                    stepIndex: 0,
                    mobileStepIndex: 1,
                    message: phoneResult.message,
                };
            }
        }

        if (employee.pr_emergency_contact !== undefined && employee.pr_emergency_contact !== null && String(employee.pr_emergency_contact).trim() !== '') {
            const emergencyResult = validatePhoneOptional(String(employee.pr_emergency_contact).trim());
            if (!emergencyResult.isValid) {
                return {
                    isValid: false,
                    module: 'Personal Details',
                    stepIndex: 0,
                    mobileStepIndex: 1,
                    message: `Emergency Contact: ${emergencyResult.message}`,
                };
            }
        }

        if (employee.pr_ot_applicable === 'YES') {
            // When OT Allocation is Yes: individual rate is optional.
            // If individual rate is omitted, Company OT Rule will automatically apply.
            if (employee.pr_ot_rate_per_hour !== undefined && employee.pr_ot_rate_per_hour !== null && String(employee.pr_ot_rate_per_hour).trim() !== '') {
                const otRate = parseFloat(String(employee.pr_ot_rate_per_hour));
                if (isNaN(otRate) || otRate < 0) {
                    return {
                        isValid: false,
                        module: 'OT Allocation',
                        stepIndex: 6,
                        mobileStepIndex: 7,
                        message: 'OT Rate Per Hour must be a valid non-negative number',
                    };
                }
            }
        }

        if (employee.pr_employee_type === 'DRIVER') {
            if (!employee.pr_license_number || !String(employee.pr_license_number).trim()) {
                return {
                    isValid: false,
                    module: 'Personal Details',
                    stepIndex: 0,
                    mobileStepIndex: 1,
                    message: 'License number is required for drivers',
                };
            }
            const licResult = validateLicenseNumber(String(employee.pr_license_number).trim());
            if (!licResult.isValid) {
                return {
                    isValid: false,
                    module: 'Personal Details',
                    stepIndex: 0,
                    mobileStepIndex: 1,
                    message: licResult.message,
                };
            }
        } else if (employee.pr_license_number && String(employee.pr_license_number).trim() !== '') {
            const licResult = validateLicenseNumber(String(employee.pr_license_number).trim());
            if (!licResult.isValid) {
                return {
                    isValid: false,
                    module: 'Personal Details',
                    stepIndex: 0,
                    mobileStepIndex: 1,
                    message: licResult.message,
                };
            }
        }
    }

    if (Array.isArray(addresses)) {
        for (let i = 0; i < addresses.length; i++) {
            const addr = addresses[i];
            if (addr?.pr_pincode !== undefined && addr?.pr_pincode !== null && String(addr.pr_pincode).trim() !== '') {
                const pinResult = validatePincode(String(addr.pr_pincode).trim());
                if (!pinResult.isValid) {
                    return {
                        isValid: false,
                        module: 'Address Details',
                        stepIndex: 1,
                        mobileStepIndex: 2,
                        message: `Address ${i + 1}: ${pinResult.message}`,
                    };
                }
            }
        }
    }

    if (Array.isArray(documents)) {
        const docValidation = validateEmployeeDocuments(documents);
        if (!docValidation.isValid) {
            return {
                isValid: false,
                module: 'Documents',
                stepIndex: 4,
                mobileStepIndex: 5,
                message: docValidation.firstError,
            };
        }
    }

    if (bankDetails) {
        const bankData = Array.isArray(bankDetails) ? (bankDetails.length > 0 ? bankDetails[0] : null) : bankDetails;
        if (bankData) {
            const bankRes = validateBankDetails(bankData);
            if (!bankRes.isValid) {
                return {
                    isValid: false,
                    module: 'Bank Details',
                    stepIndex: 5,
                    mobileStepIndex: 6,
                    message: bankRes.firstError,
                };
            }
        }
    }

    return {
        isValid: true,
        module: '',
        stepIndex: 0,
        mobileStepIndex: 1,
        message: '',
    };
};

/**
 * Calculates total years of experience (rounded to 1 decimal place) from
 * YYYY-MM-DD joining and exit dates. Returns '' if either date is missing,
 * invalid, or exitDate is earlier than joiningDate.
 */
export const calculateExperienceYears = (
    joiningDate?: string | null,
    exitDate?: string | null
): string => {
    const joinStr = typeof joiningDate === 'string' ? joiningDate.trim() : '';
    const exitStr = typeof exitDate === 'string' ? exitDate.trim() : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(joinStr) || !/^\d{4}-\d{2}-\d{2}$/.test(exitStr)) {
        return '';
    }

    const [jy, jm, jd] = joinStr.split('-').map(Number);
    const [ey, em, ed] = exitStr.split('-').map(Number);

    const joinUtc = new Date(Date.UTC(jy, jm - 1, jd));
    const exitUtc = new Date(Date.UTC(ey, em - 1, ed));

    if (
        joinUtc.getUTCFullYear() !== jy ||
        joinUtc.getUTCMonth() !== jm - 1 ||
        joinUtc.getUTCDate() !== jd ||
        exitUtc.getUTCFullYear() !== ey ||
        exitUtc.getUTCMonth() !== em - 1 ||
        exitUtc.getUTCDate() !== ed
    ) {
        return '';
    }

    if (exitUtc.getTime() < joinUtc.getTime()) {
        return '';
    }
    if (exitUtc.getTime() === joinUtc.getTime()) {
        return '0.0';
    }

    let years = ey - jy;
    let months = em - jm;
    let days = ed - jd;

    if (days < 0) {
        months -= 1;
        // Days in the month immediately preceding exit month
        const prevMonthDays = new Date(Date.UTC(ey, em - 1, 0)).getUTCDate();
        days += prevMonthDays;
    }

    if (months < 0) {
        years -= 1;
        months += 12;
    }

    const rawYears = years + months / 12 + days / 365;
    const rounded = Math.max(0.1, Math.round(rawYears * 10) / 10);
    return rounded.toFixed(1);
};
