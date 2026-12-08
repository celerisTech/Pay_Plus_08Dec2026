import { verifyAuth, checkPermission } from '../../utils/auth';
import { NextResponse } from 'next/server';
import pool, { enterDatabaseContext } from '@/lib/db';
import { formatToISODateString } from '@/lib/utils/excelEmployeeParser';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }

    const headerDb = request.headers.get('x-database-name');
    if (headerDb) {
        try { enterDatabaseContext(headerDb); } catch {}
    }

    const hasPermissionFlag = await checkPermission(user.userId, 'EMPLOYEE', 'create');
    if (!hasPermissionFlag) {
        return NextResponse.json({ success: false, message: 'Permission Denied: Cannot perform employee import' }, { status: 403 });
    }

    let connection: any = null;

    try {
        connection = await pool.getConnection();
        const { employees, companyId, createdBy } = await request.json();

        if (!companyId || !Array.isArray(employees)) {
            return NextResponse.json({ success: false, message: 'Invalid data' }, { status: 400 });
        }

        const compId = parseInt(String(companyId), 10);
        await connection.beginTransaction();

        // Temporarily disable foreign key checks during batch import
        await connection.query("SET FOREIGN_KEY_CHECKS = 0");

        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
        const todayDate = now.slice(0, 10);
        const results = {
            updated: 0,
            created: 0,
            errors: [] as string[]
        };

        // 1. Get global max id and global max pr_employee_id to prevent duplicate key errors
        const [maxPkRows]: any = await connection.query('SELECT COALESCE(MAX(id), 0) AS max_id FROM pr_employee_master');
        let currentPk = parseInt(maxPkRows[0]?.max_id || '0', 10);

        const [maxEmpIdRows]: any = await connection.query('SELECT COALESCE(MAX(pr_employee_id), 0) AS max_emp_id FROM pr_employee_master');
        let currentEmpBusinessId = parseInt(maxEmpIdRows[0]?.max_emp_id || '0', 10);

        // 2. Cache existing departments
        const [deptRows]: any = await connection.query(
            'SELECT pr_department_id, UPPER(TRIM(pr_department_name)) AS dept_name FROM pr_department_master WHERE pr_company_id = ? OR pr_company_id IS NULL',
            [compId]
        );
        const deptMap = new Map<string, number>();
        deptRows.forEach((d: any) => {
            if (d.dept_name) deptMap.set(d.dept_name, d.pr_department_id);
        });

        // 3. Cache existing subdepartments
        const [subDeptRows]: any = await connection.query(
            'SELECT pr_subcategory_id, pr_department_id, UPPER(TRIM(pr_subcategory_name)) AS sub_name FROM pr_department_subcategory_master WHERE pr_company_id = ? OR pr_company_id IS NULL',
            [compId]
        );
        const subDeptMap = new Map<string, number>();
        subDeptRows.forEach((s: any) => {
            if (s.sub_name) {
                subDeptMap.set(`${s.pr_department_id || 0}:${s.sub_name}`, s.pr_subcategory_id);
                subDeptMap.set(s.sub_name, s.pr_subcategory_id);
            }
        });

        // 4. Cache existing designations
        const [desigRows]: any = await connection.query(
            'SELECT pr_designation_id, pr_department_id, UPPER(TRIM(pr_designation_name)) AS desig_name FROM pr_designation_master WHERE pr_company_id = ? OR pr_company_id IS NULL',
            [compId]
        );
        const desigMap = new Map<string, number>();
        desigRows.forEach((d: any) => {
            if (d.desig_name) {
                desigMap.set(`${d.pr_department_id || 0}:${d.desig_name}`, d.pr_designation_id);
                desigMap.set(d.desig_name, d.pr_designation_id);
            }
        });

        // 5. Cache existing shifts
        const [shiftRows]: any = await connection.query(
            'SELECT pr_shift_id, UPPER(TRIM(pr_shift_name)) AS s_name, UPPER(TRIM(COALESCE(pr_shift_code, ""))) AS s_code FROM pr_shift_master WHERE pr_company_id = ? OR pr_company_id IS NULL',
            [compId]
        );
        const shiftMap = new Map<string, number>();
        shiftRows.forEach((s: any) => {
            if (s.s_name) shiftMap.set(s.s_name, s.pr_shift_id);
            if (s.s_code) shiftMap.set(s.s_code, s.pr_shift_id);
        });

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

        const pendingLogs: Array<{
            companyId: number;
            moduleName: string;
            tableName: string;
            recordId: string | number;
            actionType: 'INSERT' | 'UPDATE' | 'DELETE';
            oldData: any;
            newData: any;
            employeeId: number | null;
            logTableName: string;
        }> = [];

        for (const emp of employees) {
            try {
                const rawEmpId = getVal(emp, ['pr_employee_id', 'Employee ID', 'Employee_ID', 'ID', 'EmployeeID', 'id', 'Emp ID', 'Pay Code', 'PayCode']);
                const firstName = getVal(emp, ['pr_first_name', 'First Name', 'First_Name', 'FirstName', 'Name', 'first_name', 'Employee Name']);
                const middleName = getVal(emp, ['pr_middle_name', 'Middle Name', 'Middle_Name', 'MiddleName', 'middle_name']);
                const lastName = getVal(emp, ['pr_last_name', 'Last Name', 'Last_Name', 'LastName', 'last_name', 'Surname']);

                if (!firstName && !rawEmpId) {
                    continue;
                }

                const empFirstName = firstName || `Employee_${rawEmpId}`;

                const rawGender = getVal(emp, ['pr_gender', 'Gender', 'Sex', 'gender']).toUpperCase();
                const gender = (rawGender === 'FEMALE' || rawGender === 'F') ? 'FEMALE' : ((rawGender === 'OTHER' || rawGender === 'O') ? 'OTHER' : 'MALE');

                const rawDob = getVal(emp, ['pr_dob', 'Date of Birth', 'Date_Of_Birth', 'DOB', 'Birth Date', 'dob']);
                const dob = rawDob ? (formatToISODateString(rawDob) || rawDob) : null;

                const bloodGroup = getVal(emp, ['pr_blood_group', 'Blood Group', 'Blood_Group', 'BloodGroup', 'blood_group']) || null;
                const email = getVal(emp, ['pr_email', 'Email', 'Email ID', 'Email_ID', 'Email Address', 'email']) || null;
                const phone = getVal(emp, ['pr_phone', 'Phone', 'Phone No', 'Phone_No', 'Mobile', 'Mobile No', 'Mobile_No', 'Contact', 'phone']) || null;
                const emergencyContact = getVal(emp, ['pr_emergency_contact', 'Emergency Contact', 'Emergency_Contact', 'Emergency Contact No', 'Emergency Phone', 'emergency_contact']) || null;

                const rawEmpType = getVal(emp, ['pr_employee_type', 'Employee Type', 'Employee_Type', 'Employment Type', 'type']).toUpperCase().replace(/[\s-]+/g, '_');
                const empType = ['PERMANENT', 'TEMPORARY', 'CONTRACT', 'DAILY_WAGE', 'DRIVER'].includes(rawEmpType) ? rawEmpType : 'PERMANENT';

                const rawSalaryType = getVal(emp, ['pr_salary_type', 'Salary Type', 'Salary_Type', 'salary_type']).toUpperCase();
                const salaryType = ['MONTHLY', 'WEEKLY', 'DAILY', 'HOURLY', 'TRIP'].includes(rawSalaryType) ? rawSalaryType : 'MONTHLY';

                const rawDoj = getVal(emp, ['pr_date_of_joining', 'Date of Joining', 'Date_Of_Joining', 'DOJ', 'Joining Date', 'date_of_joining']);
                const doj = rawDoj ? (formatToISODateString(rawDoj) || rawDoj) : todayDate;

                const rawStatus = getVal(emp, ['pr_employment_status', 'Employment Status', 'Employment_Status', 'Status', 'employment_status']).toUpperCase();
                const empStatus = ['ACTIVE', 'TERMINATED', 'RELIEVED', 'INACTIVE'].includes(rawStatus) ? rawStatus : 'ACTIVE';
                const isActive = empStatus === 'ACTIVE' ? 1 : 0;

                // Department
                const deptName = getVal(emp, ['pr_department_name', 'Department', 'DEPT', 'Dept', 'department', 'Category', 'category']);
                let deptId: number | null = null;
                if (deptName) {
                    const cleanDept = deptName.trim();
                    const normDept = cleanDept.toUpperCase();
                    if (deptMap.has(normDept)) {
                        deptId = deptMap.get(normDept)!;
                    } else {
                        try {
                            let deptCode = cleanDept.toUpperCase().replace(/[^A-Z0-9]/g, '_').slice(0, 30);
                            if (!deptCode) deptCode = 'DEPT';
                            const [insDept]: any = await connection.query(
                                'INSERT INTO pr_department_master (pr_company_id, pr_department_code, pr_department_name, pr_is_active, pr_created_at, pr_created_by) VALUES (?, ?, ?, 1, NOW(), ?)',
                                [compId, deptCode, cleanDept, createdBy || 'EXCEL_IMPORT']
                            );
                            deptId = insDept.insertId;
                            pendingLogs.push({
                                companyId: compId,
                                moduleName: 'Employee Bulk Import',
                                tableName: 'pr_department_master',
                                recordId: deptId!,
                                actionType: 'INSERT',
                                oldData: null,
                                newData: { pr_department_id: deptId, pr_company_id: compId, pr_department_code: deptCode, pr_department_name: cleanDept, pr_is_active: 1 },
                                employeeId: null,
                                logTableName: 'pr_department_master_activity_logs',
                            });
                            deptMap.set(normDept, deptId as number);
                            deptMap.set(cleanDept, deptId as number);
                        } catch (deptErr) {
                            console.warn('[Import] Department insert notice:', deptErr);
                        }
                    }
                }

                // Sub Department
                const subDeptName = getVal(emp, ['pr_subcategory_name', 'Sub Department', 'Sub_Department', 'SubDepartment', 'Sub Category', 'subdepartment', 'subcategory']);
                let subDeptId: number | null = null;
                if (subDeptName) {
                    const cleanSub = subDeptName.trim();
                    const normSub = cleanSub.toUpperCase();
                    const subKey = `${deptId || 0}:${normSub}`;
                    if (subDeptMap.has(subKey)) {
                        subDeptId = subDeptMap.get(subKey)!;
                    } else if (subDeptMap.has(normSub)) {
                        subDeptId = subDeptMap.get(normSub)!;
                    } else {
                        try {
                            let subCode = cleanSub.toUpperCase().replace(/[^A-Z0-9]/g, '_').slice(0, 30);
                            if (!subCode) subCode = 'SUB';
                            const [insSub]: any = await connection.query(
                                'INSERT INTO pr_department_subcategory_master (pr_company_id, pr_department_id, pr_subcategory_code, pr_subcategory_name, pr_is_active, pr_created_at, pr_created_by) VALUES (?, ?, ?, ?, 1, NOW(), ?)',
                                [compId, deptId, subCode, cleanSub, createdBy || 'EXCEL_IMPORT']
                            );
                            subDeptId = insSub.insertId;
                            pendingLogs.push({
                                companyId: compId,
                                moduleName: 'Employee Bulk Import',
                                tableName: 'pr_department_subcategory_master',
                                recordId: subDeptId!,
                                actionType: 'INSERT',
                                oldData: null,
                                newData: { pr_subcategory_id: subDeptId, pr_company_id: compId, pr_department_id: deptId, pr_subcategory_code: subCode, pr_subcategory_name: cleanSub, pr_is_active: 1 },
                                employeeId: null,
                                logTableName: 'pr_department_subcategory_master_activity_logs',
                            });
                            subDeptMap.set(subKey, subDeptId as number);
                            subDeptMap.set(normSub, subDeptId as number);
                            subDeptMap.set(cleanSub, subDeptId as number);
                        } catch (subErr) {
                            console.warn('[Import] Subdepartment insert notice:', subErr);
                        }
                    }
                }

                // Designation
                const desigName = getVal(emp, ['pr_designation_name', 'Designation', 'Desig', 'designation', 'Role', 'role']);
                let desigId: number | null = null;
                if (desigName) {
                    const cleanDesig = desigName.trim();
                    const normDesig = cleanDesig.toUpperCase();
                    const desigKey = `${deptId || 0}:${normDesig}`;
                    if (desigMap.has(desigKey)) {
                        desigId = desigMap.get(desigKey)!;
                    } else if (desigMap.has(normDesig)) {
                        desigId = desigMap.get(normDesig)!;
                    } else {
                        try {
                            let desigCode = cleanDesig.toUpperCase().replace(/[^A-Z0-9]/g, '_').slice(0, 30);
                            if (!desigCode) desigCode = 'DESIG';
                            const [insDesig]: any = await connection.query(
                                'INSERT INTO pr_designation_master (pr_company_id, pr_department_id, pr_designation_code, pr_designation_name, pr_is_active, pr_created_at, pr_created_by) VALUES (?, ?, ?, ?, 1, NOW(), ?)',
                                [compId, deptId, desigCode, cleanDesig, createdBy || 'EXCEL_IMPORT']
                            );
                            desigId = insDesig.insertId;
                            pendingLogs.push({
                                companyId: compId,
                                moduleName: 'Employee Bulk Import',
                                tableName: 'pr_designation_master',
                                recordId: desigId!,
                                actionType: 'INSERT',
                                oldData: null,
                                newData: { pr_designation_id: desigId, pr_company_id: compId, pr_department_id: deptId, pr_designation_code: desigCode, pr_designation_name: cleanDesig, pr_is_active: 1 },
                                employeeId: null,
                                logTableName: 'pr_designation_master_activity_logs',
                            });
                            desigMap.set(desigKey, desigId as number);
                            desigMap.set(normDesig, desigId as number);
                            desigMap.set(cleanDesig, desigId as number);
                        } catch (desigErr) {
                            console.warn('[Import] Designation insert notice:', desigErr);
                        }
                    }
                }

                // Shift
                const shiftRaw = getVal(emp, ['pr_shift_name', 'Shift', 'Shifts', 'Shift Name', 'Shift_Name', 'shift']);
                let shiftId: number | null = null;
                if (shiftRaw) {
                    const normShift = shiftRaw.toUpperCase().trim();
                    if (shiftMap.has(normShift)) {
                        shiftId = shiftMap.get(normShift)!;
                    } else {
                        // Auto-create new shift in Shift Master (without time)
                        try {
                            const cleanShiftName = shiftRaw.trim();
                            // Generate shift code e.g. EVENING or SHIFT_EVENING
                            let shiftCode = cleanShiftName.toUpperCase().replace(/[^A-Z0-9]/g, '_').slice(0, 30);
                            if (!shiftCode) shiftCode = 'SHIFT';

                            // Ensure unique shift code
                            let uniqueCode = shiftCode;
                            let codeCounter = 1;
                            while (shiftMap.has(uniqueCode)) {
                                uniqueCode = `${shiftCode}_${codeCounter}`;
                                codeCounter++;
                            }

                            const [insShift]: any = await connection.query(
                                `INSERT INTO pr_shift_master (
                                    pr_company_id, pr_shift_code, pr_shift_name,
                                    pr_start_time, pr_end_time, pr_break_minutes,
                                    pr_grace_in_minutes, pr_grace_out_minutes,
                                    pr_is_night_shift, pr_is_active,
                                    pr_created_at, pr_created_by
                                ) VALUES (?, ?, ?, NULL, NULL, 0, 0, 0, 0, 1, NOW(), ?)`,
                                [compId, uniqueCode, cleanShiftName, createdBy || 'EXCEL_IMPORT']
                            );

                            shiftId = insShift.insertId;
                            pendingLogs.push({
                                companyId: compId,
                                moduleName: 'Employee Bulk Import',
                                tableName: 'pr_shift_master',
                                recordId: shiftId!,
                                actionType: 'INSERT',
                                oldData: null,
                                newData: { pr_shift_id: shiftId, pr_company_id: compId, pr_shift_code: uniqueCode, pr_shift_name: cleanShiftName, pr_is_active: 1 },
                                employeeId: null,
                                logTableName: 'pr_shift_master_activity_logs',
                            });
                            // Add to cache so subsequent rows reuse this newly created shift
                            shiftMap.set(normShift, shiftId as number);
                            shiftMap.set(uniqueCode, shiftId as number);
                            shiftMap.set(cleanShiftName.toUpperCase().trim(), shiftId as number);
                        } catch (shiftCreateErr) {
                            console.error('[Import] Error auto-creating shift in Shift Master:', shiftCreateErr);
                        }
                    }
                }

                // Check if employee already exists in this company (by Employee ID / Code alone)
                let targetDbEmp: any = null;
                if (rawEmpId) {
                    const [matched]: any = await connection.query(
                        'SELECT id, pr_employee_id, pr_employee_code FROM pr_employee_master WHERE pr_company_id = ? AND (pr_employee_id = ? OR pr_employee_code = ?)',
                        [compId, rawEmpId, rawEmpId]
                    );
                    if (matched && matched.length > 0) {
                        targetDbEmp = matched[0];
                    }
                }

                let savedEmployeeId: any = null;

                if (targetDbEmp) {
                    // Update existing employee (Personal Info only)
                    savedEmployeeId = targetDbEmp.pr_employee_id;
                    const [oldEmpRows]: any = await connection.query('SELECT * FROM pr_employee_master WHERE id = ? LIMIT 1', [targetDbEmp.id]);

                    await connection.query(
                        `UPDATE pr_employee_master 
                         SET pr_first_name = ?,
                             pr_middle_name = ?,
                             pr_last_name = ?,
                             pr_gender = ?,
                             pr_dob = COALESCE(?, pr_dob),
                             pr_blood_group = COALESCE(?, pr_blood_group),
                             pr_email = COALESCE(?, pr_email),
                             pr_phone = COALESCE(?, pr_phone),
                             pr_emergency_contact = COALESCE(?, pr_emergency_contact),
                             pr_department_id = COALESCE(?, pr_department_id),
                             pr_subcategory_id = COALESCE(?, pr_subcategory_id),
                             pr_designation_id = COALESCE(?, pr_designation_id),
                             pr_employee_type = COALESCE(?, pr_employee_type),
                             pr_salary_type = COALESCE(?, pr_salary_type),
                             pr_date_of_joining = COALESCE(?, pr_date_of_joining),
                             pr_employment_status = COALESCE(?, pr_employment_status),
                             pr_is_active = ?,
                             pr_updated_at = NOW(),
                             pr_updated_by = ?
                         WHERE id = ? AND pr_company_id = ?`,
                        [
                            empFirstName,
                            middleName || null,
                            lastName || '',
                            gender,
                            dob,
                            bloodGroup,
                            email,
                            phone,
                            emergencyContact,
                            deptId,
                            subDeptId,
                            desigId,
                            empType,
                            salaryType,
                            doj,
                            empStatus,
                            isActive,
                            createdBy || 'EXCEL_IMPORT',
                            targetDbEmp.id,
                            compId
                        ]
                    );
                    const [newEmpRows]: any = await connection.query('SELECT * FROM pr_employee_master WHERE id = ? LIMIT 1', [targetDbEmp.id]);
                    pendingLogs.push({
                        companyId: compId,
                        moduleName: 'Employee Bulk Import',
                        tableName: 'pr_employee_master',
                        recordId: targetDbEmp.id,
                        actionType: 'UPDATE',
                        oldData: oldEmpRows?.[0] || null,
                        newData: newEmpRows?.[0] || null,
                        employeeId: savedEmployeeId,
                        logTableName: 'pr_employee_master_activity_logs',
                    });
                    results.updated++;
                } else {
                    // Generate guaranteed unique primary key id
                    currentPk++;
                    const newPk = currentPk;

                    // Generate guaranteed unique business pr_employee_id
                    let businessEmpId: number;
                    const parsedNum = rawEmpId ? parseInt(rawEmpId, 10) : NaN;
                    if (!isNaN(parsedNum) && parsedNum > 0) {
                        // Check if already taken globally
                        const [chk]: any = await connection.query('SELECT id FROM pr_employee_master WHERE pr_employee_id = ?', [parsedNum]);
                        if (!chk || chk.length === 0) {
                            businessEmpId = parsedNum;
                        } else {
                            currentEmpBusinessId++;
                            businessEmpId = currentEmpBusinessId;
                        }
                    } else {
                        currentEmpBusinessId++;
                        businessEmpId = currentEmpBusinessId;
                    }

                    // Generate unique employee code (preserve custom non-numeric code if unused)
                    let generatedCode: string;
                    if (rawEmpId && isNaN(parsedNum)) {
                        const [chkRawCode]: any = await connection.query('SELECT id FROM pr_employee_master WHERE pr_employee_code = ?', [rawEmpId]);
                        if (!chkRawCode || chkRawCode.length === 0) {
                            generatedCode = rawEmpId.slice(0, 50);
                        } else {
                            let codeSeq = businessEmpId;
                            generatedCode = `EMP${compId}${String(codeSeq).padStart(4, '0')}`;
                            while (true) {
                                const [chkCode]: any = await connection.query('SELECT id FROM pr_employee_master WHERE pr_employee_code = ?', [generatedCode]);
                                if (!chkCode || chkCode.length === 0) break;
                                codeSeq++;
                                generatedCode = `EMP${compId}${String(codeSeq).padStart(4, '0')}`;
                            }
                        }
                    } else {
                        let codeSeq = businessEmpId;
                        generatedCode = `EMP${compId}${String(codeSeq).padStart(4, '0')}`;
                        while (true) {
                            const [chkCode]: any = await connection.query('SELECT id FROM pr_employee_master WHERE pr_employee_code = ?', [generatedCode]);
                            if (!chkCode || chkCode.length === 0) break;
                            codeSeq++;
                            generatedCode = `EMP${compId}${String(codeSeq).padStart(4, '0')}`;
                        }
                    }

                    await connection.query(
                        `INSERT INTO pr_employee_master (
                            id, pr_employee_id, pr_company_id, pr_employee_code,
                            pr_first_name, pr_middle_name, pr_last_name,
                            pr_gender, pr_dob, pr_blood_group, pr_email, pr_phone, pr_emergency_contact,
                            pr_department_id, pr_subcategory_id, pr_designation_id,
                            pr_employee_type, pr_salary_type, pr_date_of_joining,
                            pr_employment_status, pr_is_active,
                            pr_created_at, pr_created_by, pr_salary_currency
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?, 'INR')`,
                        [
                            newPk,
                            businessEmpId,
                            compId,
                            generatedCode,
                            empFirstName,
                            middleName || null,
                            lastName || '',
                            gender,
                            dob,
                            bloodGroup,
                            email,
                            phone,
                            emergencyContact,
                            deptId,
                            subDeptId,
                            desigId,
                            empType,
                            salaryType,
                            doj,
                            empStatus,
                            isActive,
                            createdBy || 'EXCEL_IMPORT'
                        ]
                    );
                    savedEmployeeId = businessEmpId;
                    const [newEmpRows]: any = await connection.query('SELECT * FROM pr_employee_master WHERE id = ? LIMIT 1', [newPk]);
                    pendingLogs.push({
                        companyId: compId,
                        moduleName: 'Employee Bulk Import',
                        tableName: 'pr_employee_master',
                        recordId: newPk,
                        actionType: 'INSERT',
                        oldData: null,
                        newData: newEmpRows?.[0] || { id: newPk, pr_employee_id: businessEmpId, pr_company_id: compId, pr_employee_code: generatedCode, pr_first_name: empFirstName, pr_last_name: lastName || '' },
                        employeeId: savedEmployeeId,
                        logTableName: 'pr_employee_master_activity_logs',
                    });
                    results.created++;
                }

                // If shift was identified, assign shift in pr_shift_assignment
                if (shiftId && savedEmployeeId) {
                    try {
                        const [existingShiftAssign]: any = await connection.query(
                            'SELECT pr_shift_assignment_id FROM pr_shift_assignment WHERE pr_company_id = ? AND pr_employee_id = ? AND pr_is_active = 1 LIMIT 1',
                            [compId, savedEmployeeId]
                        );

                        if (existingShiftAssign && existingShiftAssign.length > 0) {
                            await connection.query(
                                'UPDATE pr_shift_assignment SET pr_shift_id = ?, pr_updated_at = NOW(), pr_updated_by = ? WHERE pr_shift_assignment_id = ?',
                                [shiftId, createdBy || 'EXCEL_IMPORT', existingShiftAssign[0].pr_shift_assignment_id]
                            );
                        } else {
                            const [saRes]: any = await connection.query(
                                `INSERT INTO pr_shift_assignment (
                                    pr_company_id, pr_employee_id, pr_shift_id,
                                    pr_from_date, pr_to_date, pr_is_temporary, pr_is_active,
                                    pr_created_at, pr_created_by
                                ) VALUES (?, ?, ?, ?, '2099-12-31', 0, 1, NOW(), ?)`,
                                [compId, savedEmployeeId, shiftId, doj || todayDate, createdBy || 'EXCEL_IMPORT']
                            );
                            pendingLogs.push({
                                companyId: compId,
                                moduleName: 'Employee Bulk Import',
                                tableName: 'pr_shift_assignment',
                                recordId: saRes.insertId,
                                actionType: 'INSERT',
                                oldData: null,
                                newData: { pr_shift_assignment_id: saRes.insertId, pr_company_id: compId, pr_employee_id: savedEmployeeId, pr_shift_id: shiftId, pr_from_date: doj || todayDate, pr_to_date: '2099-12-31' },
                                employeeId: savedEmployeeId,
                                logTableName: 'pr_shift_assignment_activity_logs',
                            });
                        }
                    } catch (shiftErr) {
                        console.warn('[Import] Shift assignment notice:', shiftErr);
                    }
                }

            } catch (rowErr: any) {
                console.error(`Error importing row:`, rowErr);
                results.errors.push(`Row error (${emp.pr_first_name || emp.pr_employee_id || 'Employee'}): ${rowErr.message}`);
            }
        }

        // Re-enable foreign key checks
        await connection.query("SET FOREIGN_KEY_CHECKS = 1");

        // If every row failed, rollback and inform the user
        if (results.created === 0 && results.updated === 0 && results.errors.length > 0) {
            await connection.rollback();
            return NextResponse.json({
                success: false,
                message: `Import failed: ${results.errors[0]}`,
                results
            }, { status: 400 });
        }

        await connection.commit();

        const actorId = user?.userId ? String(user.userId) : (createdBy || user?.username || 'EXCEL_IMPORT');
        for (const item of pendingLogs) {
            await logActivity(
                item.companyId,
                item.moduleName,
                item.tableName,
                item.recordId,
                item.actionType,
                item.oldData,
                item.newData,
                actorId,
                item.employeeId,
                item.logTableName
            );
        }

        const warnMsg = results.errors.length > 0 ? ` (${results.errors.length} row(s) had errors)` : '';
        return NextResponse.json({
            success: true,
            message: `Import completed: ${results.created} employee(s) created, ${results.updated} updated.${warnMsg}`,
            results
        });

    } catch (error: any) {
        try {
            if (connection) await connection.query("SET FOREIGN_KEY_CHECKS = 1");
        } catch (_) {}
        if (connection) await connection.rollback();
        console.error('Personal info import error:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    } finally {
        if (connection) connection.release();
    }
}
