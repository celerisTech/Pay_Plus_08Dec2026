/**
 * Universal employee search filter utility:
 *
 * 1. If user inputs an ID / number (e.g. "11", "ID: 11", "emp 11", "#11"):
 *    - Strictly matches the Employee ID given at employee creation time (pr_employee_id or id).
 *    - NEVER matches pr_employee_code (e.g. EMP20011 will NOT match 11).
 *
 * 2. If user inputs text (e.g. "Venmathi", "Dakshin", "Accounts"):
 *    - Matches employee name (first/middle/last/full name), department name, designation name.
 *    - NEVER matches pr_employee_code.
 */
export function matchesEmployeeFilter(
    emp: any,
    searchTerm: string,
    options?: { nameAndIdOnly?: boolean }
): boolean {
    if (!searchTerm || !emp) return true;
    const raw = String(searchTerm).trim();
    if (!raw) return true;

    const lower = raw.toLowerCase();

    // Check if user is searching by ID / number:
    // Strip common user-typed prefixes like "id:", "id ", "emp id:", "emp ", "#", etc.
    const strippedNumber = lower.replace(/^(?:emp\s*id|emp|id|#)[\s:#_-]*/i, '').trim();
    const isNumericSearch = strippedNumber.length > 0 && /^\d+$/.test(strippedNumber);

    if (isNumericSearch) {
        const numNoZero = strippedNumber.replace(/^0+/, '') || '0';

        const empIdVal = emp.pr_employee_id ?? emp.employee_id ?? emp.employeeId ?? emp.id;
        const empIdStr = empIdVal != null ? String(empIdVal).trim() : '';
        const empIdNoZero = empIdStr.replace(/^0+/, '') || '0';

        const internalIdStr = emp.id != null ? String(emp.id).trim() : '';
        const internalIdNoZero = internalIdStr.replace(/^0+/, '') || '0';

        return (
            empIdStr === strippedNumber ||
            empIdNoZero === numNoZero ||
            internalIdStr === strippedNumber ||
            internalIdNoZero === numNoZero
        );
    }

    // Text search: matches by name, department, designation, etc. (NO EMP code matching)
    const firstName = String(emp.pr_first_name || '').toLowerCase();
    const middleName = String(emp.pr_middle_name || '').toLowerCase();
    const lastName = String(emp.pr_last_name || '').toLowerCase();
    const fallbackFullName = [firstName, middleName, lastName].filter(Boolean).join(' ');
    const fullName = String(emp.employee_name || emp.full_name || emp.name || fallbackFullName).replace(/\s+/g, ' ').toLowerCase();

    const deptName = String(emp.pr_department_name || emp.department_name || emp.department || '').toLowerCase();
    const subDeptName = String(emp.pr_subcategory_name || emp.pr_sub_department_name || emp.subcategory_name || '').toLowerCase();
    const desigName = String(emp.pr_designation_name || emp.designation_name || emp.designation || '').toLowerCase();

    // If user selected from dropdown format like "Venmathi (Emp ID: 11)"
    const parenIdMatch = lower.match(/\((?:emp\s*id|id)[\s:#_-]*(\d+)\)/i);
    if (parenIdMatch) {
        const pId = parenIdMatch[1];
        const empIdStr = String(emp.pr_employee_id ?? emp.id ?? '').trim();
        const internalIdStr = String(emp.id ?? '').trim();
        if (empIdStr === pId || internalIdStr === pId) return true;
    }

    const cleanSearch = lower.replace(/\s*\((?:emp\s*id|id)[\s:#_-]*\d+\)/i, '').trim();

    const nameMatched =
        fullName.includes(lower) ||
        (cleanSearch.length > 0 && fullName.includes(cleanSearch)) ||
        (fullName.length > 0 && lower.includes(fullName)) ||
        firstName.includes(lower) ||
        middleName.includes(lower) ||
        lastName.includes(lower);

    if (options?.nameAndIdOnly) {
        return nameMatched;
    }

    return (
        nameMatched ||
        deptName.includes(lower) ||
        subDeptName.includes(lower) ||
        desigName.includes(lower)
    );
}

/**
 * Clean a single employee name part, filtering out empty strings and stringified 'null'/'undefined'.
 */
function cleanNamePart(val?: string | null): string {
    if (val === undefined || val === null) return '';
    const s = String(val).trim();
    const low = s.toLowerCase();
    return low === 'null' || low === 'undefined' ? '' : s;
}

/**
 * Format First, Middle, and Last name parts consistently across UI and APIs.
 */
export function formatEmployeeName(
    first?: string | null,
    middle?: string | null,
    last?: string | null
): string {
    return [cleanNamePart(first), cleanNamePart(middle), cleanNamePart(last)]
        .filter(Boolean)
        .join(' ')
        .trim();
}

/**
 * Resolve display name from any employee / record object, preferring pr_first_name + pr_middle_name + pr_last_name.
 */
export function getEmployeeDisplayName(emp: any, fallback = ''): string {
    if (!emp) return fallback;
    const fromParts = formatEmployeeName(emp.pr_first_name, emp.pr_middle_name, emp.pr_last_name);
    if (fromParts) return fromParts;
    const candidates = [emp.full_name, emp.employee_name, emp.pr_employee_name, emp.pr_name, emp.name];
    for (const c of candidates) {
        const cleaned = cleanNamePart(c);
        if (cleaned) return cleaned;
    }
    return fallback;
}
