import * as XLSX from 'xlsx';

export interface ParsedEmployee {
  pr_employee_id: string; // Business ID
  pr_first_name: string;
  pr_middle_name: string | null;
  pr_last_name: string;
  pr_gender: string;
  pr_dob?: string | null;
  pr_blood_group?: string | null;
  pr_email?: string | null;
  pr_phone?: string | null;
  pr_emergency_contact?: string | null;
  pr_department_name?: string;
  pr_subcategory_name?: string;
  pr_designation_name?: string;
  pr_employee_type?: string;
  pr_salary_type?: string;
  pr_date_of_joining: string;
  pr_employment_status?: string;
  pr_shift_name?: string;
}

export function formatToISODateString(val: any): string | null {
  if (val === null || val === undefined) return null;
  const str = String(val).trim();
  if (!str) return null;

  // 1. Excel serial number (e.g., 43286, 43286.0)
  const num = Number(str);
  if (!isNaN(num) && num > 20000 && num < 100000) {
    try {
      const parsed = XLSX.SSF.parse_date_code(num);
      if (parsed && parsed.y && parsed.m && parsed.d) {
        return `${String(parsed.y).padStart(4, '0')}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
      }
    } catch (e) {}
    const d = new Date(Math.round((num - 25569) * 86400 * 1000));
    if (!isNaN(d.getTime())) {
      const yyyy = d.getUTCFullYear();
      const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
      const dd = String(d.getUTCDate()).padStart(2, '0');
      return `${yyyy}-${mm}-${dd}`;
    }
  }

  // 2. Exact YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    return str;
  }

  // 3. DD-MM-YYYY or DD/MM/YYYY or DD.MM.YYYY
  const dmyMatch = str.match(/^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4})/);
  if (dmyMatch) {
    const dd = dmyMatch[1].padStart(2, '0');
    const mm = dmyMatch[2].padStart(2, '0');
    const yyyy = dmyMatch[3];
    return `${yyyy}-${mm}-${dd}`;
  }

  // 4. YYYY-MM-DD or YYYY/MM/DD
  const ymdMatch = str.match(/^(\d{4})[-/. ](\d{1,2})[-/. ](\d{1,2})/);
  if (ymdMatch) {
    const yyyy = ymdMatch[1];
    const mm = ymdMatch[2].padStart(2, '0');
    const dd = ymdMatch[3].padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  // 5. Fallback JS Date
  const d = new Date(str);
  if (!isNaN(d.getTime())) {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  return null;
}

/**
 * Parses an Excel file with a specific block-based layout.
 * Optimized to be more flexible with cell layout and spacing.
 */
export function parseEmployeeExcel(workbookBuffer: ArrayBuffer | Buffer): ParsedEmployee[] {
  const dataArray = new Uint8Array(workbookBuffer as ArrayBuffer);
  const workbook = XLSX.read(dataArray, { type: 'array' });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) return [];
  const sheet = workbook.Sheets[sheetName];
  if (!sheet) return [];

  // 1. Try standard tabular sheet parsing first
  const jsonRows = XLSX.utils.sheet_to_json(sheet, { defval: '' }) as Record<string, any>[];

  if (jsonRows && jsonRows.length > 0) {
    const getVal = (row: any, keys: string[]) => {
      for (const k of keys) {
        if (row[k] !== undefined && row[k] !== null && String(row[k]).trim() !== '') {
          return String(row[k]).trim();
        }
      }
      const rowKeys = Object.keys(row);
      for (const target of keys) {
        const cleanTarget = target.toLowerCase().replace(/[^a-z0-9]/g, '');
        const matchedKey = rowKeys.find(rk => rk.toLowerCase().replace(/[^a-z0-9]/g, '') === cleanTarget);
        if (matchedKey && row[matchedKey] !== undefined && row[matchedKey] !== null && String(row[matchedKey]).trim() !== '') {
          return String(row[matchedKey]).trim();
        }
      }
      return '';
    };

    const tabularEmployees: ParsedEmployee[] = [];
    for (const row of jsonRows) {
      const empId = getVal(row, ['pr_employee_id', 'Pay Code', 'PayCode', 'Pay_Code', 'Pay ID', 'paycode', 'pay', 'Employee ID', 'Employee_ID', 'ID', 'EmployeeID', 'id', 'Emp ID']);
      const firstName = getVal(row, ['pr_first_name', 'First Name', 'First_Name', 'FirstName', 'Name', 'first_name']);

      if (firstName || empId) {
        const middleName = getVal(row, ['pr_middle_name', 'Middle Name', 'Middle_Name', 'MiddleName', 'middle_name']);
        const lastName = getVal(row, ['pr_last_name', 'Last Name', 'Last_Name', 'LastName', 'last_name', 'Surname']);
        const rawGender = getVal(row, ['pr_gender', 'Gender', 'Sex', 'gender']).toUpperCase();
        const gender = (rawGender === 'FEMALE' || rawGender === 'F') ? 'FEMALE' : ((rawGender === 'OTHER' || rawGender === 'O') ? 'OTHER' : 'MALE');
        
        const rawDob = getVal(row, ['pr_dob', 'Date of Birth', 'Date_Of_Birth', 'DOB', 'Birth Date', 'Birth_Date', 'dob']);
        const dob = rawDob ? formatToISODateString(rawDob) || rawDob : null;

        const bloodGroup = getVal(row, ['pr_blood_group', 'Blood Group', 'Blood_Group', 'BloodGroup', 'blood_group']);
        const email = getVal(row, ['pr_email', 'Email', 'Email ID', 'Email_ID', 'Email Address', 'email']);
        const phone = getVal(row, ['pr_phone', 'Phone', 'Phone No', 'Phone_No', 'Phone Number', 'Mobile', 'Mobile No', 'Mobile_No', 'Contact', 'phone']);
        const emergencyContact = getVal(row, ['pr_emergency_contact', 'Emergency Contact', 'Emergency_Contact', 'Emergency Contact No', 'Emergency Phone', 'Emergency Mobile', 'emergency_contact']);

        const deptName = getVal(row, ['pr_department_name', 'Department', 'DEPT', 'Dept', 'department', 'Category', 'category']);
        const subDeptName = getVal(row, ['pr_subcategory_name', 'Sub Department', 'Sub_Department', 'SubDepartment', 'Sub Category', 'Sub_Category', 'subdepartment', 'subcategory']);
        const desigName = getVal(row, ['pr_designation_name', 'Designation', 'Desig', 'designation', 'Role', 'role']);

        const rawEmpType = getVal(row, ['pr_employee_type', 'Employee Type', 'Employee_Type', 'Employment Type', 'type']).toUpperCase().replace(/[\s-]+/g, '_');
        const empType = ['PERMANENT', 'TEMPORARY', 'CONTRACT', 'DAILY_WAGE', 'DRIVER'].includes(rawEmpType) ? rawEmpType : (rawEmpType || 'PERMANENT');

        const rawSalaryType = getVal(row, ['pr_salary_type', 'Salary Type', 'Salary_Type', 'salary_type']).toUpperCase();
        const salaryType = ['MONTHLY', 'WEEKLY', 'DAILY', 'HOURLY', 'TRIP'].includes(rawSalaryType) ? rawSalaryType : (rawSalaryType || 'MONTHLY');

        const rawDoj = getVal(row, ['pr_date_of_joining', 'Date of Joining', 'Date_Of_Joining', 'DOJ', 'Joining Date', 'date_of_joining']);
        let doj = rawDoj;
        if (rawDoj) {
          doj = formatToISODateString(rawDoj) || rawDoj;
        }

        const rawStatus = getVal(row, ['pr_employment_status', 'Employment Status', 'Employment_Status', 'Status', 'employment_status']).toUpperCase();
        const employmentStatus = ['ACTIVE', 'TERMINATED', 'RELIEVED', 'INACTIVE'].includes(rawStatus) ? rawStatus : (rawStatus || 'ACTIVE');

        const shiftName = getVal(row, ['pr_shift_name', 'Shift', 'Shifts', 'Shift Name', 'Shift_Name', 'shift']);

        tabularEmployees.push({
          pr_employee_id: empId,
          pr_first_name: firstName,
          pr_middle_name: middleName || null,
          pr_last_name: lastName || '',
          pr_gender: gender,
          pr_dob: dob,
          pr_blood_group: bloodGroup || null,
          pr_email: email || null,
          pr_phone: phone || null,
          pr_emergency_contact: emergencyContact || null,
          pr_department_name: deptName || undefined,
          pr_subcategory_name: subDeptName || undefined,
          pr_designation_name: desigName || undefined,
          pr_employee_type: empType,
          pr_salary_type: salaryType,
          pr_date_of_joining: doj,
          pr_employment_status: employmentStatus,
          pr_shift_name: shiftName || undefined,
        });
      }
    }
    if (tabularEmployees.length > 0) return tabularEmployees;
  }

  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' }) as any[][];
  const parsedData: ParsedEmployee[] = [];
  let currentEmployee: Partial<ParsedEmployee> = {};

  const finalizeEmployee = () => {
    if (currentEmployee.pr_employee_id && currentEmployee.pr_first_name) {
      parsedData.push(currentEmployee as ParsedEmployee);
    }
  };

  console.log(`[Parser] Starting extraction from ${rows.length} rows...`);

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    for (let c = 0; c < row.length; c++) {
      const cellValue = String(row[c]).trim();
      if (!cellValue) continue;

      const empMatch = cellValue.match(/Employee:\s*([\d\w]+)\s*:\s*([^(\n\r:]+)(?:\(([^)]*)\))?/i);
      if (empMatch) {
        finalizeEmployee();
        const empId = empMatch[1].trim();
        let fullName = empMatch[2].trim();
        fullName = fullName.split(/(Email|Contact|Ph:|Mobile|DOJ|D\.O\.J|DOC|D\.O\.C|DOR|Employment|Location)/i)[0].replace(/[:.\s]+$/, '').trim();
        const gender = (empMatch[3] || 'MALE').trim().toUpperCase();
        const nameParts = fullName.split(/\s+/).filter(Boolean);
        const firstName = nameParts[0] || '';
        const lastName = nameParts.length > 1 ? nameParts[nameParts.length - 1] : '';
        const middleName = nameParts.length > 2 ? nameParts.slice(1, -1).join(' ') : null;
        currentEmployee = {
          pr_employee_id: empId,
          pr_first_name: firstName,
          pr_middle_name: middleName,
          pr_last_name: lastName,
          pr_gender: gender,
        };
      }

      const dojMatch = cellValue.match(/\b(DOJ|D\.O\.J|JOINING|DATE\s+OF\s+JOINING)\b\s*:\s*([^\n\r:]+)/i);
      let dojValue = '';
      if (dojMatch) {
        dojValue = dojMatch[2].trim();
      } else if (/\b(DOJ|D\.O\.J|JOINING|DATE\s+OF\s+JOINING)\b/i.test(cellValue) && row[c + 1]) {
        dojValue = String(row[c + 1]).trim();
      }

      if (dojValue) {
        currentEmployee.pr_date_of_joining = formatToISODateString(dojValue) || dojValue;
      }

      // 3. Employment Type Match (Handled spelling: Employement)
      const typeMatch = cellValue.match(/(Employment|Employement)\s+Type\s*:\s*([^\n\r:]+)/i);
      if (typeMatch) {
        currentEmployee.pr_employee_type = typeMatch[2].trim().toUpperCase();
      } else if (/(Employment|Employement)\s+Type/i.test(cellValue) && row[c + 1]) {
        currentEmployee.pr_employee_type = String(row[c + 1]).trim().toUpperCase();
      }

      // 4. Department Match
      if (/Department/i.test(cellValue) && !currentEmployee.pr_department_name) {
        let val = '';
        if (cellValue.includes(':')) {
          val = cellValue.split(':')[1].trim();
        } else {
          // Look for the next non-empty cell in the SAME row that isn't another label
          for (let i = c + 1; i < row.length; i++) {
            const nextVal = String(row[i]).trim();
            if (nextVal && !/Company|Category|Designation|Location/i.test(nextVal)) {
              val = nextVal;
              break;
            }
          }
        }
        if (val) {
          val = val.split(/(Designation)/i)[0].replace(/[:.\s]+$/, '').trim();
          if (val && val.toLowerCase() !== 'department') {
            currentEmployee.pr_department_name = val.toUpperCase();
          }
        }
      }

      // 5. Designation Match
      if (/Designation/i.test(cellValue) && !currentEmployee.pr_designation_name) {
        let val = '';
        if (cellValue.includes(':')) {
          val = cellValue.split(':')[1].trim();
        } else {
          for (let i = c + 1; i < row.length; i++) {
            const nextVal = String(row[i]).trim();
            if (nextVal && !/DOB|Department|Category/i.test(nextVal)) {
              val = nextVal;
              break;
            }
          }
        }
        if (val) {
          val = val.replace(/[:.\s]+$/, '').trim();
          if (val && val.toLowerCase() !== 'designation') {
            currentEmployee.pr_designation_name = val.toUpperCase();
          }
        }
      }
    }
  }

  finalizeEmployee(); // Finalize last employee
  console.log(`[Parser] Extraction finished. Total found: ${parsedData.length}`);
  return parsedData;
}

export const EMPLOYEE_TEMPLATE_HEADERS = [
  'Employee ID',
  'First Name',
  'Middle Name',
  'Last Name',
  'Gender',
  'Date of Birth',
  'Blood Group',
  'Email',
  'Phone',
  'Emergency Contact',
  'Department',
  'Sub Department',
  'Designation',
  'Employee Type',
  'Salary Type',
  'Date of Joining',
  'Employment Status',
  'Shift'
];

export function createEmployeeTemplateData() {
  return [
    EMPLOYEE_TEMPLATE_HEADERS.reduce((acc, header) => {
      acc[header] = '';
      return acc;
    }, {} as Record<string, string>)
  ];
}
