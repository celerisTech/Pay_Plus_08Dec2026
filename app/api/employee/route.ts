import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader, DBConnection, ensureCustomHoursCols, ensureBankCodeCol, ensureBankTypeCol, ensureEmployeeReportingToCol } from '@/lib/db';
import { verifyAuth, checkPermission } from '../utils/auth';
import { formatToISODateString } from '@/lib/utils/excelEmployeeParser';
import { parseModuleError } from '@/lib/errorModuleParser';
import { validateEmployeeMasterInput, calculateExperienceYears } from '@/lib/validations';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
    // 🛡️ RBAC Check
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = await checkPermission(user, 'EMPLOYEE', 'create');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot create employees' }, { status: 403 });
    }

    const connection = await pool.getConnection();

    try {
        const data = await request.json();
        await connection.beginTransaction();

        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
        const currentUserId = user.userId ? String(user.userId) : (user.username || 'SYSTEM');
        const pendingInsertLogs: Array<{
            companyId: number | null;
            moduleName: string;
            tableName: string;
            recordId: string | number;
            newData: any;
            employeeId: number | null;
            logTableName: string;
        }> = [];

        // Check if manual employee ID is provided and merge any mobile otDetails
        const employeeRaw = data.employee || data;
        const otDetails = data.otDetails || {};
        const employee = {
            ...employeeRaw,
            ...otDetails,
            pr_ot_applicable: (otDetails.pr_ot_applicable || employeeRaw.pr_ot_applicable || 'NO').toUpperCase() === 'YES' ? 'YES' : 'NO',
            pr_include_pre_shift_ot: ((otDetails.pr_ot_applicable || employeeRaw.pr_ot_applicable || 'NO').toUpperCase() === 'YES')
                ? (otDetails.pr_include_pre_shift_ot !== undefined ? otDetails.pr_include_pre_shift_ot : employeeRaw.pr_include_pre_shift_ot)
                : 0,
        };

        const validation = validateEmployeeMasterInput(
            {
                ...employee,
                pr_dob: employee?.pr_dob ? (formatToISODateString(employee.pr_dob) ?? employee.pr_dob) : employee?.pr_dob,
                pr_date_of_joining: employee?.pr_date_of_joining
                    ? (formatToISODateString(employee.pr_date_of_joining) ?? employee.pr_date_of_joining)
                    : employee?.pr_date_of_joining,
            },
            data.addresses,
            data.qualifications,
            data.bankDetails,
            data.documents
        );
        if (!validation.isValid) {
            await connection.rollback();
            return NextResponse.json(
                {
                    success: false,
                    module: validation.module,
                    stepIndex: validation.stepIndex,
                    mobileStepIndex: validation.mobileStepIndex,
                    message: `[${validation.module} Module Error]\n\n${validation.message}`
                },
                { status: 400 }
            );
        }
        let nextEmployeeId = employee?.pr_employee_id
            ? parseInt(employee.pr_employee_id)
            : null;

        let companyId = parseInt(employee?.pr_company_id || '0') || 0;
        if (companyId > 0) {
            const [compCheck] = await connection.query<RowDataPacket[]>(
                'SELECT pr_company_id FROM pr_company_master WHERE pr_company_id = ?',
                [companyId]
            );
            if (compCheck.length === 0) {
                companyId = 0;
            }
        }
        if (companyId <= 0) {
            const [defaultComp] = await connection.query<RowDataPacket[]>(
                'SELECT pr_company_id FROM pr_company_master ORDER BY pr_company_id ASC LIMIT 1'
            );
            companyId = defaultComp[0]?.pr_company_id || 2;
        }

        // Check or generate pr_employee_id
        if (nextEmployeeId) {
            const [existing] = await connection.query<RowDataPacket[]>(
                'SELECT pr_employee_id FROM pr_employee_master WHERE pr_company_id = ? AND pr_employee_id = ?',
                [companyId, nextEmployeeId]
            );
            if (existing.length > 0) {
                await connection.rollback();
                return NextResponse.json(
                    {
                        success: false,
                        module: 'Personal Details',
                        stepIndex: 0,
                        mobileStepIndex: 1,
                        message: `[Personal Details Module Error]\n\nEmployee ID ${nextEmployeeId} already exists for this company. Please use a different ID.`
                    },
                    { status: 400 }
                );
            }
        } else {
            const [maxIdResult] = await connection.query<RowDataPacket[]>(
                'SELECT COALESCE(MAX(pr_employee_id), 0) as maxId FROM pr_employee_master WHERE pr_company_id = ?',
                [companyId]
            );
            nextEmployeeId = (maxIdResult[0].maxId || 0) + 1;
        }

        // Check if phone number is already used by another employee
        const trimmedPhone = employee.pr_phone ? String(employee.pr_phone).trim() : '';
        if (trimmedPhone) {
            const [existingPhone] = await connection.query<RowDataPacket[]>(
                'SELECT pr_employee_id FROM pr_employee_master WHERE pr_phone = ? LIMIT 1',
                [trimmedPhone]
            );
            if (existingPhone.length > 0) {
                await connection.rollback();
                return NextResponse.json(
                    {
                        success: false,
                        module: 'Personal Details',
                        stepIndex: 0,
                        mobileStepIndex: 1,
                        message: `[Personal Details Module Error]\n\nPhone number ${trimmedPhone} is already registered to another employee. Please use a unique mobile number.`
                    },
                    { status: 400 }
                );
            }
        }

        // Auto-generate employee code if empty or not provided
        let employeeCode = employee.pr_employee_code?.trim() || '';

        if (!employeeCode) {
            // Generate employee code: EMP + Company ID + Sequential number
            const prefix = `EMP${companyId}`;
            const [maxCodeResult] = await connection.query<RowDataPacket[]>(
                `SELECT pr_employee_code FROM pr_employee_master 
                 WHERE pr_company_id = ? 
                 AND pr_employee_code LIKE ?
                 ORDER BY pr_employee_code DESC
                 LIMIT 1`,
                [companyId, `${prefix}%`]
            );

            let candidateNum = 1;
            if (maxCodeResult.length > 0) {
                const lastCode = maxCodeResult[0].pr_employee_code || '';
                const numberPart = lastCode.substring(prefix.length);
                candidateNum = (parseInt(numberPart, 10) || 0) + 1;
            }
            employeeCode = `${prefix}${String(candidateNum).padStart(4, '0')}`;
            while (true) {
                const [checkCode] = await connection.query<RowDataPacket[]>(
                    'SELECT id FROM pr_employee_master WHERE pr_employee_code = ?',
                    [employeeCode]
                );
                if (checkCode.length === 0) break;
                candidateNum++;
                employeeCode = `${prefix}${String(candidateNum).padStart(4, '0')}`;
            }
        } else {
            // Check if the provided employee code already exists globally (since pr_employee_code has a UNIQUE key)
            const [existingCode] = await connection.query<RowDataPacket[]>(
                'SELECT id FROM pr_employee_master WHERE pr_employee_code = ?',
                [employeeCode]
            );
            if (existingCode.length > 0) {
                await connection.rollback();
                return NextResponse.json(
                    { success: false, message: `Employee code "${employeeCode}" already exists. Please use a different code.` },
                    { status: 400 }
                );
            }
        }

        await ensureCustomHoursCols(connection);
        await ensureBankCodeCol(connection);
        await ensureBankTypeCol(connection);
        try {
            const [panCols] = await connection.query<RowDataPacket[]>(
                `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pr_employee_master' AND COLUMN_NAME = 'pr_pan_number'
                 LIMIT 1`
            );
            if (panCols.length === 0) {
                await connection.query(`ALTER TABLE pr_employee_master ADD COLUMN pr_pan_number VARCHAR(20) NULL DEFAULT NULL`);
            }
        } catch { }

        const rawPan = String(employee.pr_pan_number || '').trim().toUpperCase();
        if (rawPan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(rawPan)) {
            await connection.rollback();
            return NextResponse.json(
                { success: false, message: 'Invalid PAN Number format (e.g., ABCDE1234F).' },
                { status: 400 }
            );
        }

        const empStatus = (employee.pr_employment_status || 'ACTIVE').toUpperCase();
        if (['INACTIVE', 'TERMINATED', 'RELIEVED'].includes(empStatus)) {
            if (!employee.pr_date_of_releaving) {
                await connection.rollback();
                const label = empStatus === 'TERMINATED' ? 'Termination date' : 'Relieving date';
                return NextResponse.json(
                    { success: false, message: `${label} is mandatory when employee status is ${empStatus}.` },
                    { status: 400 }
                );
            }
        }
        const isStatusActive = empStatus === 'ACTIVE';

        // Build INSERT query - pr_employee_id is now always provided (calculated if missing)
        const employeeQuery = ` 
                INSERT INTO pr_employee_master (
                id, pr_employee_id, pr_company_id, pr_employee_code, pr_first_name,
                pr_middle_name, pr_last_name, pr_gender, pr_dob, pr_blood_group,
                pr_email, pr_phone, pr_emergency_contact, pr_department_id,
                pr_subcategory_id, pr_designation_id, pr_employee_type,
                pr_salary_type, pr_date_of_joining, pr_employment_status,
                pr_created_at, pr_created_by, pr_is_active, pr_has_previous_experience,
                pr_salary_currency, pr_license_number, pr_license_expiry, pr_photo, pr_date_of_releaving,
                pr_reason_for_leaving,
                pr_enable_custom_hours_salary, pr_more_than_half_day_hours, pr_custom_min_work_hours, pr_custom_work_interval_minutes, pr_auto_half_day_enabled,
                pr_ot_applicable, pr_pan_number, pr_reporting_to
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `;

        await ensureEmployeeReportingToCol(connection);
        const customHoursEnabled = Boolean(employee.pr_enable_custom_hours_salary);
        const employeeParams = [
            nextEmployeeId,
            nextEmployeeId,
            companyId,
            employeeCode,
            employee.pr_first_name,
            employee.pr_middle_name || null,
            employee.pr_last_name,
            employee.pr_gender?.trim() || null,
            formatToISODateString(employee.pr_dob),
            employee.pr_blood_group || null,
            employee.pr_email || null,
            employee.pr_phone || null,
            employee.pr_emergency_contact || null,
            employee.pr_department_id ? parseInt(employee.pr_department_id) : null,
            employee.pr_subcategory_id ? parseInt(employee.pr_subcategory_id) : null,
            employee.pr_designation_id ? parseInt(employee.pr_designation_id) : null,
            employee.pr_employee_type,
            employee.pr_salary_type,
            formatToISODateString(employee.pr_date_of_joining),
            empStatus,
            now,
            currentUserId,
            isStatusActive ? 1 : 0,
            employee.pr_has_previous_experience || (Array.isArray(data.experiences) && data.experiences.some((exp: any) => Boolean(
                exp?.pr_company_name?.trim?.() ||
                exp?.pr_department?.trim?.() ||
                exp?.pr_designation?.trim?.() ||
                (exp?.pr_joining_date && String(exp.pr_joining_date).trim()) ||
                (exp?.pr_exit_date && String(exp.pr_exit_date).trim()) ||
                exp?.pr_last_drawn_salary ||
                (exp?.pr_experience_years !== undefined && exp?.pr_experience_years !== null && String(exp.pr_experience_years).trim() !== '')
            ))) ? 1 : 0,
            employee.pr_salary_currency || 'INR',
            employee.pr_license_number || null,
            formatToISODateString(employee.pr_license_expiry),
            employee.pr_photo || null,
            formatToISODateString(employee.pr_date_of_releaving),
            employee.pr_reason_for_leaving || null,
            customHoursEnabled ? 1 : 0,
            customHoursEnabled && employee.pr_more_than_half_day_hours ? parseFloat(employee.pr_more_than_half_day_hours) : 0.00,
            customHoursEnabled && employee.pr_custom_min_work_hours ? parseFloat(employee.pr_custom_min_work_hours) : 0.00,
            customHoursEnabled && employee.pr_custom_work_interval_minutes ? parseInt(employee.pr_custom_work_interval_minutes) : 0,
            customHoursEnabled && employee.pr_auto_half_day_enabled ? 1 : 0,
            employee.pr_ot_applicable === 'YES' ? 'YES' : 'NO',
            rawPan || null,
            employee.pr_reporting_to ? parseInt(employee.pr_reporting_to) : null,
        ];

        const [employeeResult] = await connection.query<ResultSetHeader>(employeeQuery, employeeParams);

        const employeeId = nextEmployeeId!;
        const [newEmpRows] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_employee_master WHERE id = ? LIMIT 1', [employeeId]);
        pendingInsertLogs.push({
            companyId,
            moduleName: 'Employee Master',
            tableName: 'pr_employee_master',
            recordId: employeeId,
            newData: newEmpRows[0] || { id: employeeId, pr_employee_id: employeeId, pr_company_id: companyId, pr_employee_code: employeeCode, pr_first_name: employee.pr_first_name, pr_last_name: employee.pr_last_name },
            employeeId,
            logTableName: 'pr_employee_master_activity_logs'
        });

        // Insert addresses
        if (data.addresses && data.addresses.length > 0) {
            for (const address of data.addresses) {
                const addressQuery = `
          INSERT INTO pr_employee_address(
                pr_company_id, pr_employee_id, pr_address_type, pr_address_line1,
                pr_address_line2, pr_city, pr_district, pr_state, pr_country, pr_pincode,
                pr_created_at, pr_created_by
            ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `;

                const [addrRes] = await connection.query<ResultSetHeader>(addressQuery, [
                    companyId,
                    employeeId,
                    address.pr_address_type,
                    address.pr_address_line1 || null,
                    address.pr_address_line2 || null,
                    address.pr_city || null,
                    address.pr_district || null,
                    address.pr_state || null,
                    address.pr_country || null,
                    address.pr_pincode || null,
                    now,
                    currentUserId
                ]);
                const [newAddrRows] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_employee_address WHERE pr_address_id = ? LIMIT 1', [addrRes.insertId]);
                pendingInsertLogs.push({
                    companyId,
                    moduleName: 'Employee Master',
                    tableName: 'pr_employee_address',
                    recordId: addrRes.insertId,
                    newData: newAddrRows[0] || address,
                    employeeId,
                    logTableName: 'pr_employee_address_activity_logs'
                });
            }
        }

        // Insert qualifications
        if (data.qualifications && data.qualifications.length > 0) {
            for (const qual of data.qualifications) {
                const hasQualData = qual.pr_degree_name?.trim?.() || qual.pr_institution_name?.trim?.() || qual.pr_specialization?.trim?.() || (qual.pr_year_of_passing !== undefined && qual.pr_year_of_passing !== null && String(qual.pr_year_of_passing).trim() !== '');
                if (!hasQualData) continue;

                const qualQuery = `
          INSERT INTO pr_employee_qualification(
                    pr_company_id, pr_employee_id, pr_qualification_level,
                    pr_degree_name, pr_specialization, pr_institution_name,
                    pr_year_of_passing, pr_percentage, pr_created_at, pr_created_by
                ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    `;

                const passingYear = qual.pr_year_of_passing ? parseInt(String(qual.pr_year_of_passing), 10) : null;

                const [qualRes] = await connection.query<ResultSetHeader>(qualQuery, [
                    companyId,
                    employeeId,
                    qual.pr_qualification_level,
                    qual.pr_degree_name,
                    qual.pr_specialization || null,
                    qual.pr_institution_name,
                    passingYear,
                    qual.pr_percentage || null,
                    now,
                    currentUserId
                ]);
                const [newQualRows] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_employee_qualification WHERE pr_qualification_id = ? LIMIT 1', [qualRes.insertId]);
                pendingInsertLogs.push({
                    companyId,
                    moduleName: 'Employee Master',
                    tableName: 'pr_employee_qualification',
                    recordId: qualRes.insertId,
                    newData: newQualRows[0] || qual,
                    employeeId,
                    logTableName: 'pr_employee_qualification_activity_logs'
                });
            }
        }

        // Insert experiences
        if (data.experiences && data.experiences.length > 0) {
            for (const exp of data.experiences) {
                const joinDate = exp.pr_joining_date && typeof exp.pr_joining_date === 'string' && exp.pr_joining_date.trim() !== '' ? exp.pr_joining_date.trim() : null;
                const exitDate = exp.pr_exit_date && typeof exp.pr_exit_date === 'string' && exp.pr_exit_date.trim() !== '' ? exp.pr_exit_date.trim() : null;
                const rawYears = exp.pr_experience_years !== undefined && exp.pr_experience_years !== null ? String(exp.pr_experience_years).trim() : '';
                const hasExpData = Boolean(
                    exp.pr_company_name?.trim?.() ||
                    exp.pr_department?.trim?.() ||
                    exp.pr_designation?.trim?.() ||
                    joinDate ||
                    exitDate ||
                    exp.pr_last_drawn_salary ||
                    rawYears
                );
                if (!hasExpData) continue;

                const resolvedYears = rawYears || calculateExperienceYears(joinDate, exitDate) || null;
                const expQuery = `
          INSERT INTO pr_employee_experience(
                        pr_company_id, pr_employee_id, pr_company_name, pr_department,
                        pr_designation, pr_joining_date, pr_exit_date, pr_last_drawn_salary,
                        pr_experience_years, pr_is_relevant, pr_created_at
                    ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        `;

                const [expRes] = await connection.query<ResultSetHeader>(expQuery, [
                    companyId,
                    employeeId,
                    exp.pr_company_name || '',
                    exp.pr_department || null,
                    exp.pr_designation || null,
                    joinDate,
                    exitDate,
                    exp.pr_last_drawn_salary || null,
                    resolvedYears,
                    exp.pr_is_relevant === false || exp.pr_is_relevant === 0 ? 0 : 1,
                    now
                ]);
                const [newExpRows] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_employee_experience WHERE pr_experience_id = ? LIMIT 1', [expRes.insertId]);
                pendingInsertLogs.push({
                    companyId,
                    moduleName: 'Employee Master',
                    tableName: 'pr_employee_experience',
                    recordId: expRes.insertId,
                    newData: newExpRows[0] || exp,
                    employeeId,
                    logTableName: 'pr_employee_experience_activity_logs'
                });
            }
        }

        // Insert bank details
        const bankData = Array.isArray(data.bankDetails)
            ? (data.bankDetails.length > 0 ? data.bankDetails[0] : null)
            : data.bankDetails;

        if (bankData && (bankData.pr_account_number || bankData.pr_bank_name)) {
            const bankQuery = `
          INSERT INTO pr_employee_bank_details(
                    pr_company_id, pr_employee_id, pr_bank_name, pr_branch_name,
                    pr_account_number, pr_ifsc_code, pr_upi_number, pr_esi_number, pr_pf_number, pr_pf_uan_number, pr_bank_code, pr_bank_type,
                    pr_created_at, pr_created_by
                ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    `;

            const [bankRes] = await connection.query<ResultSetHeader>(bankQuery, [
                companyId,
                employeeId,
                bankData.pr_bank_name || null,
                bankData.pr_branch_name || null,
                bankData.pr_account_number || null,
                bankData.pr_ifsc_code || null,
                bankData.pr_upi_number || null,
                bankData.pr_esi_number || null,
                bankData.pr_pf_number || null,
                bankData.pr_pf_uan_number || null,
                bankData.pr_bank_code || null,
                bankData.pr_bank_type || null,
                now,
                currentUserId
            ]);
            const [newBankRows] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_employee_bank_details WHERE pr_bank_detail_id = ? LIMIT 1', [bankRes.insertId]);
            pendingInsertLogs.push({
                companyId,
                moduleName: 'Employee Master',
                tableName: 'pr_employee_bank_details',
                recordId: bankRes.insertId,
                newData: newBankRows[0] || bankData,
                employeeId,
                logTableName: 'pr_employee_bank_details_activity_logs'
            });
        }

        // Insert leave entitlements
        if (data.leaveEntitlements && data.leaveEntitlements.length > 0) {
            const seenPostLeaveKeys = new Set<string>();
            for (const entitlement of data.leaveEntitlements) {
                let leaveTypeId = parseInt(entitlement.pr_leave_type_id);
                if (isNaN(leaveTypeId)) {
                    const leaveCode = (entitlement.pr_leave_code || 'CL').trim();
                    const [ltRows] = await connection.query<RowDataPacket[]>(
                        'SELECT pr_leave_type_id FROM pr_leave_type_master WHERE (pr_company_id = ? OR pr_company_id IS NULL) AND pr_leave_code = ? LIMIT 1',
                        [companyId, leaveCode]
                    );
                    if (ltRows && ltRows.length > 0) {
                        leaveTypeId = ltRows[0].pr_leave_type_id;
                    } else {
                        const [anyCodeLt] = await connection.query<RowDataPacket[]>(
                            'SELECT pr_leave_type_id FROM pr_leave_type_master WHERE pr_leave_code = ? LIMIT 1',
                            [leaveCode]
                        );
                        if (anyCodeLt && anyCodeLt.length > 0) {
                            leaveTypeId = anyCodeLt[0].pr_leave_type_id;
                        } else {
                            const [newLt] = await connection.query<ResultSetHeader>(
                                `INSERT INTO pr_leave_type_master (
                                    pr_company_id, pr_leave_code, pr_leave_name, pr_is_paid,
                                    pr_max_per_year, pr_is_active, pr_created_at, pr_created_by
                                ) VALUES (?, ?, ?, ?, ?, 1, NOW(), ?)`,
                                [
                                    companyId,
                                    leaveCode,
                                    entitlement.pr_leave_name || leaveCode,
                                    entitlement.pr_is_paid_leave !== undefined ? (entitlement.pr_is_paid_leave ? 1 : 0) : 1,
                                    parseFloat(entitlement.pr_max_per_year) || 12,
                                    currentUserId
                                ]
                            );
                            leaveTypeId = newLt.insertId;
                            const [newLtRows] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_leave_type_master WHERE pr_leave_type_id = ? LIMIT 1', [leaveTypeId]);
                            pendingInsertLogs.push({
                                companyId,
                                moduleName: 'Leave Type',
                                tableName: 'pr_leave_type_master',
                                recordId: leaveTypeId,
                                newData: newLtRows[0] || { pr_leave_type_id: leaveTypeId, pr_company_id: companyId, pr_leave_code: leaveCode },
                                employeeId: null,
                                logTableName: 'pr_leave_type_master_activity_logs'
                            });
                        }
                    }
                }

                const entitlementYear = entitlement.pr_year || new Date().getFullYear();
                const leaveKey = `${leaveTypeId}-${entitlementYear}`;
                if (seenPostLeaveKeys.has(leaveKey)) {
                    continue;
                }
                seenPostLeaveKeys.add(leaveKey);

                const totalAllocated = parseFloat(entitlement.pr_total_allocated || entitlement.pr_max_per_year) || 0;
                const used = parseFloat(entitlement.pr_used) || 0;
                const balance = totalAllocated - used;

                const entitlementQuery = `
                    INSERT INTO pr_employee_leave_entitlement(
                        pr_employee_id, pr_leave_type_id, pr_company_id,
                        pr_year, pr_total_allocated, pr_used, pr_balance,
                        pr_created_at, pr_created_by, pr_is_active
                    ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON DUPLICATE KEY UPDATE
                        pr_total_allocated = VALUES(pr_total_allocated),
                        pr_used = VALUES(pr_used),
                        pr_balance = VALUES(pr_balance),
                        pr_is_active = 1
                `;

                const [entRes] = await connection.query<ResultSetHeader>(entitlementQuery, [
                    employeeId,
                    leaveTypeId,
                    companyId,
                    entitlementYear,
                    totalAllocated,
                    used,
                    balance,
                    now,
                    currentUserId,
                    1
                ]);
                const [newEntRows] = await connection.query<RowDataPacket[]>(
                    'SELECT * FROM pr_employee_leave_entitlement WHERE pr_employee_id = ? AND pr_leave_type_id = ? AND pr_year = ? LIMIT 1',
                    [employeeId, leaveTypeId, entitlementYear]
                );
                const entId = newEntRows[0]?.pr_entitlement_id || entRes.insertId;
                pendingInsertLogs.push({
                    companyId,
                    moduleName: 'Employee Master',
                    tableName: 'pr_employee_leave_entitlement',
                    recordId: entId,
                    newData: newEntRows[0] || { pr_employee_id: employeeId, pr_leave_type_id: leaveTypeId, pr_year: entitlementYear, pr_total_allocated: totalAllocated, pr_used: used, pr_balance: balance },
                    employeeId,
                    logTableName: 'pr_employee_leave_entitlement_activity_logs'
                });
            }
        }

        // Insert documents
        if (data.documents && data.documents.length > 0) {
            for (const doc of data.documents) {
                const hasDocType = Boolean(doc?.pr_document_type && String(doc.pr_document_type).trim());
                const hasDocData = Boolean(
                    (doc?.pr_document_number && String(doc.pr_document_number).trim()) ||
                    (doc?.pr_file_path && String(doc.pr_file_path).trim())
                );
                if (!hasDocType || !hasDocData) continue;
                const docQuery = `
                    INSERT INTO pr_employee_documents(
                        pr_company_id, pr_employee_id, pr_document_type,
                        pr_document_number, pr_file_path, pr_uploaded_at, pr_uploaded_by
                    ) VALUES(?, ?, ?, ?, ?, ?, ?)
                `;
                const [docRes] = await connection.query<ResultSetHeader>(docQuery, [
                    companyId,
                    employeeId,
                    doc.pr_document_type,
                    doc.pr_document_number || null,
                    doc.pr_file_path || null,
                    now,
                    currentUserId
                ]);
                const [newDocRows] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_employee_documents WHERE pr_document_id = ? LIMIT 1', [docRes.insertId]);
                pendingInsertLogs.push({
                    companyId,
                    moduleName: 'Employee Master',
                    tableName: 'pr_employee_documents',
                    recordId: docRes.insertId,
                    newData: newDocRows[0] || doc,
                    employeeId,
                    logTableName: 'pr_employee_documents_activity_logs'
                });
            }
        }

        // Insert shift assignment
        let shiftId: number | null = null;
        if (employee.pr_shift_id) {
            const parsedShiftId = parseInt(String(employee.pr_shift_id), 10);
            if (!isNaN(parsedShiftId)) {
                const [matchedShifts] = await connection.query<RowDataPacket[]>(
                    'SELECT pr_shift_id FROM pr_shift_master WHERE pr_company_id = ? AND pr_shift_id = ?',
                    [companyId, parsedShiftId]
                );
                if (matchedShifts.length > 0) {
                    shiftId = matchedShifts[0].pr_shift_id;
                }
            }
        }
        if (!shiftId && employee.pr_shift_code) {
            const shiftCode = employee.pr_shift_code.trim();
            const shiftName = employee.pr_shift_name ? employee.pr_shift_name.trim() : shiftCode;

            // Check if shift code already exists for the company
            const [existingShifts] = await connection.query<RowDataPacket[]>(
                'SELECT pr_shift_id FROM pr_shift_master WHERE pr_company_id = ? AND pr_shift_code = ?',
                [companyId, shiftCode]
            );

            if (existingShifts.length > 0) {
                shiftId = existingShifts[0].pr_shift_id;
            } else {
                // Insert a new shift
                const [insertResult] = await connection.query<ResultSetHeader>(
                    `INSERT INTO pr_shift_master (
                        pr_company_id, pr_shift_code, pr_shift_name, pr_start_time, pr_end_time,
                        pr_grace_in_minutes, pr_grace_out_minutes, pr_break_minutes, pr_is_night_shift, pr_is_active,
                        pr_created_at, pr_created_by
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 1, ?, ?)`,
                    [
                        companyId,
                        shiftCode,
                        shiftName,
                        employee.pr_shift_start_time || '09:00:00',
                        employee.pr_shift_end_time || '18:00:00',
                        parseInt(employee.pr_grace_in_minutes) || 0,
                        parseInt(employee.pr_grace_out_minutes) || 0,
                        employee.pr_is_night_shift ? 1 : 0,
                        now,
                        currentUserId
                    ]
                );
                shiftId = insertResult.insertId;
                const [newShiftRows] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_shift_master WHERE pr_shift_id = ? LIMIT 1', [shiftId]);
                pendingInsertLogs.push({
                    companyId,
                    moduleName: 'Shift Master',
                    tableName: 'pr_shift_master',
                    recordId: shiftId,
                    newData: newShiftRows[0] || { pr_shift_id: shiftId, pr_company_id: companyId, pr_shift_code: shiftCode, pr_shift_name: shiftName },
                    employeeId: null,
                    logTableName: 'pr_shift_master_activity_logs'
                });
            }
        }

        if (shiftId) {
            const shiftAssignmentQuery = `
                INSERT INTO pr_shift_assignment (
                    pr_company_id, pr_employee_id, pr_shift_id,
                    pr_from_date, pr_to_date, pr_is_temporary, pr_is_active,
                    pr_created_at, pr_created_by
                ) VALUES (?, ?, ?, ?, '2099-12-31', 0, 1, ?, ?)
            `;
            // Use pr_date_of_joining as from_date, fallback to current date (formatted as YYYY-MM-DD)
            const fromDate = employee.pr_date_of_joining && typeof employee.pr_date_of_joining === 'string' && employee.pr_date_of_joining.trim() !== ''
                ? employee.pr_date_of_joining
                : now.slice(0, 10);

            const [saRes] = await connection.query<ResultSetHeader>(shiftAssignmentQuery, [
                companyId,
                employeeId,
                shiftId,
                fromDate,
                now,
                currentUserId
            ]);
            const [newSaRows] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_shift_assignment WHERE pr_shift_assignment_id = ? LIMIT 1', [saRes.insertId]);
            pendingInsertLogs.push({
                companyId,
                moduleName: 'Shift Assignment',
                tableName: 'pr_shift_assignment',
                recordId: saRes.insertId,
                newData: newSaRows[0] || { pr_shift_assignment_id: saRes.insertId, pr_company_id: companyId, pr_employee_id: employeeId, pr_shift_id: shiftId, pr_from_date: fromDate },
                employeeId,
                logTableName: 'pr_shift_assignment_activity_logs'
            });
        }

        // Insert overtime rules
        if (employee.pr_ot_applicable === 'YES') {
            const otRate = parseFloat(employee.pr_ot_rate_per_hour);
            const maxOtHours = (employee.pr_max_ot_hours !== undefined && employee.pr_max_ot_hours !== null && employee.pr_max_ot_hours !== '') ? parseFloat(employee.pr_max_ot_hours) : null;
            const minWorkingHours = (employee.pr_min_working_hours !== undefined && employee.pr_min_working_hours !== null && employee.pr_min_working_hours !== '') ? parseFloat(employee.pr_min_working_hours) : null;
            const approvalRequired = employee.pr_approval_required ? 1 : 0;
            const includePreShiftOt = employee.pr_include_pre_shift_ot ? 1 : 0;
            const otIntervalMinutes = employee.pr_ot_interval_minutes ? parseInt(employee.pr_ot_interval_minutes) : null;

            const otFromDate = employee.pr_ot_date ? String(employee.pr_ot_date).trim().split('T')[0] : now.slice(0, 10);

            // Do not auto-create an individual rule in pr_overtime_rules;
            // the active Company OT Rule will apply by default.
            if (false && !isNaN(otRate) && otRate > 0) {
                const otRuleQuery = `
                    INSERT INTO pr_overtime_rules (
                        pr_company_id, pr_employee_id, pr_attendance_id,
                        pr_ot_applicable, pr_is_active, pr_ot_date, pr_min_working_hours, pr_max_ot_hours,
                        pr_ot_rate_per_hour, pr_approval_required, pr_include_pre_shift_ot, pr_ot_interval_minutes, pr_created_at, pr_created_by
                    ) VALUES (?, ?, NULL, 'YES', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `;

                let otInsertId: number | null = null;
                try {
                    const [otRes] = await connection.query<ResultSetHeader>(otRuleQuery, [
                        companyId,
                        employeeId,
                        otFromDate,
                        minWorkingHours,
                        maxOtHours,
                        otRate,
                        approvalRequired,
                        includePreShiftOt,
                        otIntervalMinutes,
                        now,
                        currentUserId
                    ]);
                    otInsertId = otRes.insertId;
                } catch (colErr: any) {
                    if (colErr.message?.includes('pr_is_active')) {
                        const fallbackQuery = `
                            INSERT INTO pr_overtime_rules (
                                pr_company_id, pr_employee_id, pr_attendance_id,
                                pr_ot_applicable, pr_ot_date, pr_min_working_hours, pr_max_ot_hours,
                                pr_ot_rate_per_hour, pr_approval_required, pr_include_pre_shift_ot, pr_ot_interval_minutes, pr_created_at, pr_created_by
                            ) VALUES (?, ?, NULL, 'YES', ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        `;
                        const [otRes] = await connection.query<ResultSetHeader>(fallbackQuery, [
                            companyId,
                            employeeId,
                            otFromDate,
                            minWorkingHours,
                            maxOtHours,
                            otRate,
                            approvalRequired,
                            includePreShiftOt,
                            otIntervalMinutes,
                            now,
                            currentUserId
                        ]);
                        otInsertId = otRes.insertId;
                    } else {
                        throw colErr;
                    }
                }
                if (otInsertId) {
                    const [newOtRows] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_overtime_rules WHERE pr_ot_rule_id = ? LIMIT 1', [otInsertId]);
                    pendingInsertLogs.push({
                        companyId,
                        moduleName: 'Overtime Rules',
                        tableName: 'pr_overtime_rules',
                        recordId: Number(otInsertId),
                        newData: newOtRows[0] || { pr_ot_rule_id: otInsertId, pr_company_id: companyId, pr_employee_id: employeeId, pr_ot_rate_per_hour: otRate },
                        employeeId,
                        logTableName: 'pr_overtime_rules_activity_logs'
                    });
                }
            }
        }

        // Immediately recalculate and sync any existing attendance records for this employee with no delay
        try {
            const otFromDate = employee.pr_ot_date ? String(employee.pr_ot_date).trim().split('T')[0] : null;
            const { recalculateEmployeeAttendanceOvertime } = await import('@/lib/shift-attendance');
            await recalculateEmployeeAttendanceOvertime(
                connection,
                companyId,
                employeeId || employeeResult.insertId,
                employeeResult.insertId,
                employee.pr_ot_applicable,
                otFromDate
            );
        } catch (syncErr) {
            console.error('Failed to immediately sync attendance OT on employee creation:', syncErr);
        }

        // Insert salary structure if provided
        if (data.salaryStructure && (data.salaryStructure.pr_ctc_monthly || data.salaryStructure.pr_ctc_annual || data.salaryStructure.pr_hourly_rate || data.salaryStructure.pr_daily_rate || data.salaryStructure.pr_weekly_rate)) {
            const ss = data.salaryStructure;
            const salaryType = ss.pr_salary_type || employee.pr_salary_type || (ss.pr_hourly_rate ? 'HOURLY' : ss.pr_daily_rate ? 'DAILY' : ss.pr_weekly_rate ? 'WEEKLY' : 'MONTHLY');
            await connection.query(
                'UPDATE pr_salary_structure SET pr_is_active = 0 WHERE pr_employee_id = ? AND (pr_company_id = ? OR pr_company_id IS NULL)',
                [employeeId, companyId]
            ); const salaryQuery = `
                INSERT INTO pr_salary_structure (
                    pr_company_id, pr_employee_id, pr_salary_type, pr_ctc_annual, pr_ctc_monthly, pr_tax_regime,
                    pr_basic_percent, pr_hra_percent, pr_da_percent, pr_lta_percent,
                    pr_special_allowance_percent, pr_bonus_percent, pr_pf_percent, pr_pf_amount,
                    pr_pf_include_attendance, pr_esi_percent, pr_esi_include_attendance, pr_professional_tax, pr_tds, pr_split_amount, pr_total_ctc,
                    pr_daily_rate, pr_hourly_rate, pr_weekly_rate,
                    pr_effective_from, pr_effective_to, pr_is_active, pr_created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NOW())
            `;
            const [ssRes] = await connection.query<ResultSetHeader>(salaryQuery, [
                companyId,
                employeeId,
                salaryType,
                ss.pr_ctc_annual || 0,
                ss.pr_ctc_monthly || 0,
                ss.pr_tax_regime || 'NEW',
                ss.pr_basic_percent || 0,
                ss.pr_hra_percent || 0,
                ss.pr_da_percent || 0,
                ss.pr_lta_percent || 0,
                ss.pr_special_allowance_percent || 0,
                ss.pr_bonus_percent || 0,
                ss.pr_pf_percent || 0,
                ss.pr_pf_amount || 0,
                ss.pr_pf_include_attendance !== undefined ? ss.pr_pf_include_attendance : 1,
                ss.pr_esi_percent || 0,
                ss.pr_esi_include_attendance !== undefined ? ss.pr_esi_include_attendance : 1,
                ss.pr_professional_tax || 0,
                ss.pr_tds || 0,
                ss.pr_split_amount || 0,
                ss.pr_total_ctc || ss.pr_ctc_monthly || null,
                ss.pr_daily_rate || null,
                ss.pr_hourly_rate || null,
                ss.pr_weekly_rate || null,
                ss.pr_effective_from || null,
                ss.pr_effective_to || null
            ]);
            const [newSsRows] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_salary_structure WHERE pr_salary_structure_id = ? LIMIT 1', [ssRes.insertId]);
            pendingInsertLogs.push({
                companyId,
                moduleName: 'Employee Management',
                tableName: 'pr_salary_structure',
                recordId: ssRes.insertId,
                newData: newSsRows[0] || ss,
                employeeId,
                logTableName: 'pr_salary_structure_activity_logs'
            });
        }

        await connection.commit();

        for (const item of pendingInsertLogs) {
            await logActivity(
                item.companyId,
                item.moduleName,
                item.tableName,
                item.recordId,
                'INSERT',
                null,
                item.newData,
                currentUserId,
                item.employeeId,
                item.logTableName
            );
        }

        // Check if an active shift is assigned to the employee
        const [assignedShift] = await connection.query<RowDataPacket[]>(
            'SELECT pr_shift_id FROM pr_shift_assignment WHERE pr_employee_id = ? AND pr_is_active = 1 LIMIT 1',
            [employeeId]
        );
        const hasActiveShift = (assignedShift.length > 0 && assignedShift[0].pr_shift_id) || Boolean(employee?.pr_shift_id && String(employee.pr_shift_id).trim());

        let warning: string | undefined = undefined;
        if (!hasActiveShift) {
            const isPreShiftEnabled = Boolean(employee?.pr_include_pre_shift_ot || otDetails?.pr_include_pre_shift_ot);
            if (isPreShiftEnabled) {
                warning = "Shift is needed one for Pre-shift assign.";
            }
        }

        return NextResponse.json({
            success: true,
            message: 'Employee created successfully',
            employeeId,
            id: employeeResult.insertId,
            employeeCode,
            hasShiftAssigned: !!hasActiveShift,
            warning
        });
    } catch (error: any) {
        await connection.rollback();
        console.error('Employee creation error:', error);
        const parsed = parseModuleError(error);
        return NextResponse.json({
            success: false,
            module: parsed.moduleName,
            stepIndex: parsed.desktopStep,
            mobileStepIndex: parsed.mobileStep,
            message: parsed.displayMessage,
            error: parsed.displayMessage,
            rawMessage: error.message
        }, { status: 500 });
    } finally {
        connection.release();
    }
}

export async function GET(request: NextRequest) {
    // 🛡️ RBAC Check
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const clientTypeHeader = (request.headers.get('x-client-type') || '').toLowerCase();
    const isMobileClient = clientTypeHeader === 'mobile';

    const hasPermissionFlag = await checkPermission(user, 'EMPLOYEE', 'view');
    let ownEmployeeOnly = false;
    if (!hasPermissionFlag && !isMobileClient) {
        // If regular employee on desktop without company-wide employee viewing permission, allow them to view only their own record
        if (user && (user.employeeId || user.userId)) {
            ownEmployeeOnly = true;
        } else {
            return NextResponse.json({ message: 'Permission Denied: Cannot view employee data' }, { status: 403 });
        }
    }

    try {
        const { searchParams } = new URL(request.url);
        const isLite = searchParams.get('lite') === 'true';

        if (!isLite) {
            await ensureCustomHoursCols(pool).catch(() => { });
            await ensureBankCodeCol(pool).catch(() => { });
            await ensureBankTypeCol(pool).catch(() => { });
        }

        const companyId = searchParams.get('company_id') || searchParams.get('companyId');
        const departmentId = searchParams.get('department_id') || searchParams.get('departmentId');
        const includeInactive = searchParams.get('include_inactive') === 'true' || searchParams.get('includeInactive') === 'true';
        const includeDrivers = searchParams.get('include_drivers') === 'true' || searchParams.get('includeDrivers') === 'true';
        const excludePhoto = isLite || searchParams.get('exclude_photo') === 'true' || searchParams.get('excludePhoto') === 'true';

        const empCols = excludePhoto
            ? `e.id, e.pr_employee_id, e.pr_company_id, e.pr_employee_code, e.pr_first_name, e.pr_middle_name, e.pr_last_name,
               e.pr_gender, e.pr_dob, e.pr_blood_group, e.pr_email, e.pr_phone, e.pr_emergency_contact, e.pr_department_id,
               e.pr_designation_id, e.pr_employee_type,
               COALESCE(NULLIF(s_biz.pr_salary_type, ''), NULLIF(s_id.pr_salary_type, ''), NULLIF(e.pr_salary_type, '')) AS pr_salary_type,
               e.pr_date_of_joining,
               e.pr_date_of_releaving, e.pr_employment_status, e.pr_created_at, e.pr_created_by, e.pr_updated_at, e.pr_updated_by,
               e.pr_is_active, e.pr_has_previous_experience, e.pr_salary_currency, e.pr_license_expiry, e.pr_reason_for_leaving,
               e.pr_license_number, e.pr_subcategory_id, e.pr_enable_custom_hours_salary,
               e.pr_more_than_half_day_hours, e.pr_custom_min_work_hours, e.pr_custom_work_interval_minutes, e.pr_auto_half_day_enabled,
               COALESCE(e.pr_ot_applicable, 'NO') AS pr_ot_applicable,
               e.pr_ot_date,
               NULL AS pr_photo, (CASE WHEN e.pr_photo IS NOT NULL AND e.pr_photo != '' THEN 1 ELSE 0 END) AS has_photo`
            : `e.*, COALESCE(NULLIF(s_biz.pr_salary_type, ''), NULLIF(s_id.pr_salary_type, ''), NULLIF(e.pr_salary_type, '')) AS pr_salary_type, COALESCE(e.pr_ot_applicable, 'NO') AS pr_ot_applicable`;

        let query = isLite
            ? `SELECT e.id, e.pr_employee_id, e.pr_company_id, e.pr_employee_code,
                      e.pr_first_name, e.pr_middle_name, e.pr_last_name,
                      e.pr_department_id, e.pr_subcategory_id, e.pr_designation_id,
                      e.pr_employee_type, e.pr_employment_status, e.pr_is_active,
                      dept.pr_department_name, sub.pr_subcategory_name, desig.pr_designation_name
               FROM pr_employee_master e
               LEFT JOIN pr_department_master dept ON e.pr_department_id = dept.pr_department_id
               LEFT JOIN pr_department_subcategory_master sub ON e.pr_subcategory_id = sub.pr_subcategory_id
               LEFT JOIN pr_designation_master desig ON e.pr_designation_id = desig.pr_designation_id
               WHERE 1=1`
            : `SELECT ${empCols}, dept.pr_department_name, sub.pr_subcategory_name, desig.pr_designation_name,
                            u.pr_role, u.pr_role AS role, u.pr_username,
                            COALESCE(
                                NULLIF(s_biz.pr_ctc_monthly, 0),
                                NULLIF(s_biz.pr_total_ctc, 0),
                                ROUND(s_biz.pr_ctc_annual / 12, 2),
                                NULLIF(s_id.pr_ctc_monthly, 0),
                                NULLIF(s_id.pr_total_ctc, 0),
                                ROUND(s_id.pr_ctc_annual / 12, 2)
                            ) AS pr_ctc_monthly,
                            COALESCE(s_biz.pr_hourly_rate, s_id.pr_hourly_rate) AS pr_hourly_rate,
                            COALESCE(s_biz.pr_daily_rate, s_id.pr_daily_rate) AS pr_daily_rate,
                            COALESCE(s_biz.pr_weekly_rate, s_id.pr_weekly_rate) AS pr_weekly_rate,
                            COALESCE(s_biz.pr_total_ctc, s_id.pr_total_ctc) AS pr_total_ctc,
                            b.pr_bank_name, b.pr_branch_name, b.pr_account_number, b.pr_account_number AS pr_account_no,
                            b.pr_ifsc_code, b.pr_upi_number, b.pr_upi_number AS pr_upi_id,
                            b.pr_esi_number, b.pr_esi_number AS pr_esi_no,
                            b.pr_pf_number, b.pr_pf_uan_number, b.pr_pf_uan_number AS pr_uan_no,
                            b.pr_bank_code, b.pr_bank_type,
                            sm.pr_shift_name, sm.pr_shift_code, sm.pr_start_time AS pr_shift_start_time, sm.pr_end_time AS pr_shift_end_time,
                            addr.pr_address_line1, addr.pr_address_line2, addr.pr_city, addr.pr_district, addr.pr_state, addr.pr_country, addr.pr_pincode,
                            CONCAT_WS(', ', NULLIF(TRIM(addr.pr_address_line1), ''), NULLIF(TRIM(addr.pr_city), ''), NULLIF(TRIM(addr.pr_state), ''), NULLIF(TRIM(addr.pr_pincode), '')) AS pr_address,
                            COALESCE(ft.face_count, 0) AS is_face_enrolled
                     FROM pr_employee_master e
                     LEFT JOIN pr_department_master dept ON e.pr_department_id = dept.pr_department_id
                     LEFT JOIN pr_department_subcategory_master sub ON e.pr_subcategory_id = sub.pr_subcategory_id
                     LEFT JOIN pr_designation_master desig ON e.pr_designation_id = desig.pr_designation_id
                     LEFT JOIN pr_users u ON (e.pr_employee_id = u.pr_employee_id)
                     LEFT JOIN (
                         SELECT ss1.*
                         FROM pr_salary_structure ss1
                         INNER JOIN (
                                SELECT COALESCE(pr_company_id, 0) AS comp_key, 
                                pr_employee_id,                                   
                                COALESCE(
                                        MAX(CASE WHEN pr_is_active = 1 THEN pr_salary_structure_id END),
                                        MAX(pr_salary_structure_id)
                                    ) AS best_id
                             FROM pr_salary_structure
                             GROUP BY COALESCE(pr_company_id, 0), pr_employee_id    
                     ) latest_ss ON ss1.pr_salary_structure_id = latest_ss.best_id
) s_biz ON (
                         s_biz.pr_employee_id = e.pr_employee_id
                         AND (s_biz.pr_company_id = e.pr_company_id OR s_biz.pr_company_id IS NULL)
                     )
                     LEFT JOIN (
                         SELECT ss1.*
                         FROM pr_salary_structure ss1
                         INNER JOIN (
                             SELECT COALESCE(pr_company_id, 0) AS comp_key,
                                    pr_employee_id, 
                                    COALESCE(
                                        MAX(CASE WHEN pr_is_active = 1 THEN pr_salary_structure_id END),
                                        MAX(pr_salary_structure_id)
                                    ) AS best_id
                             FROM pr_salary_structure
                             GROUP BY COALESCE(pr_company_id, 0), pr_employee_id
                         ) latest_ss_id ON ss1.pr_salary_structure_id = latest_ss_id.best_id
                     ) s_id ON (
                         s_biz.pr_salary_structure_id IS NULL
                         AND e.id <> e.pr_employee_id
                         AND s_id.pr_employee_id = e.id
                         AND (s_id.pr_company_id = e.pr_company_id OR s_id.pr_company_id IS NULL)
                         AND NOT EXISTS (
                             SELECT 1 FROM pr_employee_master _ep
                             WHERE _ep.pr_employee_id = e.id
                               AND (_ep.pr_company_id = e.pr_company_id OR _ep.pr_company_id IS NULL)
                         )
                     )                     LEFT JOIN pr_employee_bank_details b ON (e.pr_employee_id = b.pr_employee_id)
                     LEFT JOIN (
                         SELECT sa1.*
                         FROM pr_shift_assignment sa1
                         INNER JOIN (
                             SELECT pr_employee_id, MAX(pr_shift_assignment_id) AS max_id
                             FROM pr_shift_assignment
                             WHERE pr_is_active = 1
                             GROUP BY pr_employee_id
                         ) latest_sa ON sa1.pr_shift_assignment_id = latest_sa.max_id
                     ) sa ON (e.pr_employee_id = sa.pr_employee_id)
                     LEFT JOIN pr_shift_master sm ON sa.pr_shift_id = sm.pr_shift_id
                     LEFT JOIN pr_employee_address addr ON (e.pr_employee_id = addr.pr_employee_id AND (addr.pr_address_type = 'PERMANENT' OR addr.pr_address_type IS NULL))
                     LEFT JOIN (
                         SELECT employee_id, COUNT(*) AS face_count 
                         FROM face_templates 
                         GROUP BY employee_id
                     ) ft ON (ft.employee_id = CAST(e.pr_employee_id AS CHAR))
                     WHERE 1=1`;
        const params: any[] = [];

        if (ownEmployeeOnly) {
            query += ' AND (e.pr_employee_id = ? OR e.id = ?)';
            params.push(user.employeeId || user.userId, user.employeeId || user.userId);
        }

        const statusParam = searchParams.get('status')?.toUpperCase();
        if (statusParam === 'ALL') {
            // Include ALL employees without active/inactive restriction
        } else if (statusParam) {
            if (statusParam === 'ACTIVE') {
                query += ' AND (e.pr_is_active = 1 OR e.pr_is_active IS NULL) AND (UPPER(e.pr_employment_status) = \'ACTIVE\' OR e.pr_employment_status IS NULL OR e.pr_employment_status = \'\' OR UPPER(e.pr_employment_status) NOT IN (\'TERMINATED\', \'RELIEVED\', \'INACTIVE\', \'RESIGNED\'))';
            } else if (statusParam === 'INACTIVE') {
                query += ' AND (UPPER(e.pr_employment_status) = \'INACTIVE\' OR (e.pr_is_active = 0 AND (e.pr_employment_status IS NULL OR e.pr_employment_status = \'\')))';
            } else if (statusParam === 'ALL_INACTIVE') {
                query += ' AND (e.pr_is_active = 0 OR UPPER(e.pr_employment_status) IN (\'INACTIVE\', \'TERMINATED\', \'RESIGNED\', \'RELIEVED\'))';
            } else if (statusParam === 'RELIEVED') {
                query += ' AND (UPPER(e.pr_employment_status) = \'RELIEVED\' OR UPPER(e.pr_employment_status) = \'RESIGNED\')';
            } else if (statusParam === 'TERMINATED') {
                query += ' AND UPPER(e.pr_employment_status) = \'TERMINATED\'';
            } else {
                query += ' AND UPPER(e.pr_employment_status) = ?';
                params.push(statusParam);
            }
        } else if (includeInactive) {
            query += ' AND (e.pr_is_active = 0 OR UPPER(e.pr_employment_status) IN (\'INACTIVE\', \'TERMINATED\', \'RESIGNED\', \'RELIEVED\'))';
        } else {
            query += ' AND (e.pr_is_active = 1 OR e.pr_is_active IS NULL) AND (UPPER(e.pr_employment_status) = \'ACTIVE\' OR e.pr_employment_status IS NULL OR e.pr_employment_status = \'\' OR UPPER(e.pr_employment_status) NOT IN (\'TERMINATED\', \'RELIEVED\', \'INACTIVE\', \'RESIGNED\'))';
        }

        if (!includeDrivers && !includeInactive) {
            query += ' AND (e.pr_employee_type != \'DRIVER\' OR e.pr_employee_type IS NULL)';
        }

        // Exclude any Owner user accounts from the Employee List
        query += ` AND NOT EXISTS (
            SELECT 1 FROM pr_users u
            WHERE (u.pr_employee_id = e.pr_employee_id OR u.pr_employee_id = e.id)
              AND UPPER(TRIM(u.pr_role)) = 'OWNER'
        )`;

        const reqCompanyId = searchParams.get('company_id') || searchParams.get('companyId') || request.headers.get('x-company-id');
        const isSuperUser = ['ADMIN', 'SUPERADMIN', 'OWNER'].includes((user.role || '').toUpperCase());
        const effectiveCompanyId = reqCompanyId || (!isSuperUser && user.companyId ? user.companyId : null);

        if (effectiveCompanyId) {
            query += ' AND e.pr_company_id = ?';
            params.push(parseInt(String(effectiveCompanyId)));
        }

        if (departmentId) {
            query += ' AND e.pr_department_id = ?';
            params.push(parseInt(departmentId));
        }

        const subcategoryId = searchParams.get('subcategory_id') || searchParams.get('subcategoryId');
        if (subcategoryId) {
            query += ' AND e.pr_subcategory_id = ?';
            params.push(parseInt(subcategoryId));
        }

        const designationId = searchParams.get('designation_id') || searchParams.get('designationId');
        if (designationId) {
            query += ' AND e.pr_designation_id = ?';
            params.push(parseInt(designationId));
        }

        query += ' ORDER BY CASE WHEN e.pr_employee_id REGEXP \'^[0-9]+$\' THEN CAST(e.pr_employee_id AS UNSIGNED) ELSE 999999999 END ASC, e.pr_employee_id ASC, e.id ASC';

        let rows: any[];
        try {
            const [result] = await pool.query<RowDataPacket[]>(query, params);
            rows = result;
        } catch (queryErr: any) {
            if (queryErr.code === 'ER_BAD_FIELD_ERROR') {
                const msg = queryErr.sqlMessage || queryErr.message || '';
                console.warn('Main employee query ER_BAD_FIELD_ERROR notice, running fallback query:', msg);
                let fallbackQuery = query;
                if (msg.includes('pr_subcategory_id')) {
                    fallbackQuery = fallbackQuery.replace('LEFT JOIN pr_department_subcategory_master sub ON e.pr_subcategory_id = sub.pr_subcategory_id', '');
                }
                if (msg.includes('pr_ot_applicable')) {
                    fallbackQuery = fallbackQuery.replace(/COALESCE\(e\.pr_ot_applicable,\s*'NO'\)\s*AS\s*pr_ot_applicable/g, "'NO' AS pr_ot_applicable");
                    ensureCustomHoursCols(pool).catch(() => { });
                }
                if (fallbackQuery !== query) {
                    const [fallbackResult] = await pool.query<RowDataPacket[]>(fallbackQuery, params);
                    rows = fallbackResult;
                } else {
                    throw queryErr;
                }
            } else {
                throw queryErr;
            }
        }

        const formattedRows = isLite
            ? rows
            : rows.map((emp: any) => {
                const formatted: any = {
                    ...emp,
                    pr_date_of_joining: emp.pr_date_of_joining ? (formatToISODateString(emp.pr_date_of_joining) || emp.pr_date_of_joining) : null,
                    pr_dob: emp.pr_dob ? (formatToISODateString(emp.pr_dob) || emp.pr_dob) : null,
                    pr_license_expiry: emp.pr_license_expiry ? (formatToISODateString(emp.pr_license_expiry) || emp.pr_license_expiry) : null,
                    pr_date_of_releaving: emp.pr_date_of_releaving ? (formatToISODateString(emp.pr_date_of_releaving) || emp.pr_date_of_releaving) : null,
                };
                if (excludePhoto) {
                    formatted.has_photo = Boolean(emp.has_photo || (emp.pr_photo && emp.pr_photo.trim()));
                    formatted.pr_photo = null;
                }
                return formatted;
            });

        // Ensure distinct employees by employee ID
        const seenEmpIds = new Set<string>();
        const uniqueFormattedRows = formattedRows.filter((emp: any) => {
            const key = String(emp.pr_employee_id || emp.id || '');
            if (!key || seenEmpIds.has(key)) return false;
            seenEmpIds.add(key);
            return true;
        });

        return NextResponse.json({ success: true, data: uniqueFormattedRows });
    } catch (error: any) {
        console.error('Fetch employees error:', error);
        return NextResponse.json({
            success: false,
            message: error.message
        }, { status: 500 });
    }
}
