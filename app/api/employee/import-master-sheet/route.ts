import { verifyAuth, checkPermission } from '../../utils/auth';
import { NextResponse } from 'next/server';
import pool from '@/lib/db';
import * as XLSX from 'xlsx';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

function parseExcelDate(val: any): string | null {
    if (!val) return null;
    if (typeof val === 'number') {
        try {
            const parsed = XLSX.SSF.parse_date_code(val);
            if (parsed && parsed.y && parsed.m && parsed.d) {
                const yyyy = String(parsed.y).padStart(4, '0');
                const mm = String(parsed.m).padStart(2, '0');
                const dd = String(parsed.d).padStart(2, '0');
                return `${yyyy}-${mm}-${dd}`;
            }
        } catch (e) {
            return null;
        }
    }
    if (typeof val === 'string') {
        const str = val.trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
        const d = new Date(str);
        if (!isNaN(d.getTime())) {
            const yyyy = d.getFullYear();
            const mm = String(d.getMonth() + 1).padStart(2, '0');
            const dd = String(d.getDate()).padStart(2, '0');
            return `${yyyy}-${mm}-${dd}`;
        }
    }
    return null;
}

function cleanString(val: any): string | null {
    if (val === undefined || val === null) return null;
    const str = String(val).trim();
    return str.length > 0 ? str : null;
}

export async function POST(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = await checkPermission(user.userId, 'EMPLOYEE', 'create');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot perform employee import' }, { status: 403 });
    }

    const connection = await pool.getConnection();

    try {
        const { rows, companyId, createdBy } = await request.json();

        if (!companyId || !Array.isArray(rows)) {
            return NextResponse.json({ success: false, message: 'Invalid data payload' }, { status: 400 });
        }

        const compId = parseInt(companyId, 10);
        await connection.beginTransaction();

        await connection.query("SET FOREIGN_KEY_CHECKS = 0");

        // Fetch existing employees
        const [dbEmps]: any = await connection.query(
            "SELECT id, pr_employee_id, pr_employee_code, pr_first_name, pr_last_name FROM pr_employee_master WHERE pr_company_id = ?",
            [compId]
        );

        // Fetch departments & designations maps
        const [depts]: any = await connection.query("SELECT pr_department_id, pr_department_name FROM pr_department_master WHERE pr_company_id = ?", [compId]);
        const deptMap = new Map<string, number>();
        depts.forEach((d: any) => deptMap.set(d.pr_department_name.toUpperCase().trim(), d.pr_department_id));

        const [desgs]: any = await connection.query("SELECT pr_designation_id, pr_designation_name FROM pr_designation_master WHERE pr_company_id = ?", [compId]);
        const desgMap = new Map<string, number>();
        desgs.forEach((d: any) => desgMap.set(d.pr_designation_name.toUpperCase().trim(), d.pr_designation_id));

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

        async function getOrCreateDept(categoryRaw: string | null) {
            let catName = cleanString(categoryRaw) || 'WORKERS';
            catName = catName.toUpperCase().trim();
            if (catName.includes('WORKER')) catName = 'WORKERS';
            if (catName.includes('STAFF')) catName = 'STAFF';

            if (deptMap.has(catName)) return deptMap.get(catName)!;

            const [res]: any = await connection.query(
                `INSERT INTO pr_department_master (pr_company_id, pr_department_code, pr_department_name, pr_is_active, pr_created_at, pr_created_by)
                 VALUES (?, ?, ?, 1, NOW(), ?)`,
                [compId, null, catName, createdBy || 'master_import']
            );
            const newId = res.insertId;
            pendingLogs.push({
                companyId: compId,
                moduleName: 'Master Sheet Import',
                tableName: 'pr_department_master',
                recordId: newId,
                actionType: 'INSERT',
                oldData: null,
                newData: { pr_department_id: newId, pr_company_id: compId, pr_department_name: catName, pr_is_active: 1 },
                employeeId: null,
                logTableName: 'pr_department_master_activity_logs',
            });
            deptMap.set(catName, newId);
            return newId;
        }

        async function getOrCreateDesg(desgRaw: string | null, deptId: number | null) {
            if (!desgRaw) return null;
            const desgName = desgRaw.trim().toUpperCase();
            if (desgMap.has(desgName)) return desgMap.get(desgName)!;

            const [res]: any = await connection.query(
                `INSERT INTO pr_designation_master (pr_company_id, pr_department_id, pr_designation_code, pr_designation_name, pr_is_active, pr_created_at, pr_created_by)
                 VALUES (?, ?, ?, ?, 1, NOW(), ?)`,
                [compId, deptId || null, null, desgName, createdBy || 'master_import']
            );
            const newId = res.insertId;
            pendingLogs.push({
                companyId: compId,
                moduleName: 'Master Sheet Import',
                tableName: 'pr_designation_master',
                recordId: newId,
                actionType: 'INSERT',
                oldData: null,
                newData: { pr_designation_id: newId, pr_company_id: compId, pr_department_id: deptId || null, pr_designation_name: desgName, pr_is_active: 1 },
                employeeId: null,
                logTableName: 'pr_designation_master_activity_logs',
            });
            desgMap.set(desgName, newId);
            return newId;
        }

        let updatedCount = 0;
        let createdCount = 0;
        let bankCount = 0;
        let addressCount = 0;
        let docCount = 0;
        let maxDbId = 200;

        dbEmps.forEach((e: any) => {
            if (e.id > maxDbId) maxDbId = e.id;
        });

        const matchedDbIds = new Set<number>();

        for (const r of rows) {
            const rawName = cleanString(r['Employee Name'] || r['Tamil Name']);
            const rawEmpId = cleanString(r['Employee ID']);

            if (!rawName && !rawEmpId) continue;
            if (rawEmpId === 'C5077' || rawName === 'BIKASH LAKRA') continue;

            const categoryRaw = cleanString(r['Employee Category']);
            const deptId = await getOrCreateDept(categoryRaw);

            const desgRaw = cleanString(r['Designation Name']);
            const desgId = await getOrCreateDesg(desgRaw, deptId);

            const gender = cleanString(r['Sex']) ? String(r['Sex']).toUpperCase().trim() : 'MALE';
            const validatedGender = ['MALE', 'FEMALE', 'OTHER'].includes(gender) ? gender : 'MALE';

            const dob = parseExcelDate(r['DateOfBirth']);
            const doj = parseExcelDate(r['DateOfJoining']) || '2026-01-01';
            const phone = cleanString(r['Phone No']);
            const bloodGroup = cleanString(r['Blood Group']);
            const aadhar = cleanString(r['Aadhar No']);
            const pan = cleanString(r['PANNo']);
            const empCategory = cleanString(r['Employee Category']) || 'WORKER';

            let targetEmpId: number | null = null;
            if (rawEmpId && !isNaN(parseInt(rawEmpId, 10))) {
                targetEmpId = parseInt(rawEmpId, 10);
            }

            // Find matching existing employee by exact code/ID or name
            const firstToken = rawName ? rawName.split(/[\s()]+/)[0].toLowerCase() : '';
            let targetDbEmp: any = null;

            if (rawEmpId) {
                targetDbEmp = dbEmps.find((e: any) => !matchedDbIds.has(e.id) && String(e.pr_employee_id).trim() === String(rawEmpId).trim());
            }

            if (!targetDbEmp && firstToken) {
                targetDbEmp = dbEmps.find((e: any) => {
                    if (matchedDbIds.has(e.id)) return false;
                    const dbFirst = String(e.pr_first_name).trim().split(/[\s()]+/)[0].toLowerCase();
                    const dbLast = String(e.pr_last_name).trim().split(/[\s()]+/)[0].toLowerCase();
                    return dbFirst === firstToken || dbLast === firstToken;
                });
            }

            let empPrId: number = targetEmpId || 0;
            let empDbPk: number = 0;

            if (targetDbEmp) {
                matchedDbIds.add(targetDbEmp.id);
                empDbPk = targetDbEmp.id;
                const oldPrId = targetDbEmp.pr_employee_id;
                empPrId = targetEmpId || targetDbEmp.pr_employee_id || targetDbEmp.id;

                const [oldEmpRows]: any = await connection.query('SELECT * FROM pr_employee_master WHERE id = ? LIMIT 1', [targetDbEmp.id]);
                await connection.query(
                    `UPDATE pr_employee_master SET
                        pr_employee_id = ?,
                        pr_first_name = ?,
                        pr_last_name = '',
                        pr_gender = ?,
                        pr_dob = COALESCE(?, pr_dob),
                        pr_blood_group = COALESCE(?, pr_blood_group),
                        pr_phone = COALESCE(?, pr_phone),
                        pr_department_id = ?,
                        pr_designation_id = ?,
                        pr_employee_type = ?,
                        pr_date_of_joining = COALESCE(?, pr_date_of_joining),
                        pr_updated_at = NOW(),
                        pr_updated_by = ?
                     WHERE id = ? AND pr_company_id = ?`,
                    [
                        empPrId,
                        rawName,
                        validatedGender,
                        dob,
                        bloodGroup,
                        phone,
                        deptId,
                        desgId,
                        empCategory,
                        doj,
                        createdBy || 'master_import',
                        targetDbEmp.id,
                        compId
                    ]
                );
                const [newEmpRows]: any = await connection.query('SELECT * FROM pr_employee_master WHERE id = ? LIMIT 1', [targetDbEmp.id]);
                pendingLogs.push({
                    companyId: compId,
                    moduleName: 'Master Sheet Import',
                    tableName: 'pr_employee_master',
                    recordId: targetDbEmp.id,
                    actionType: 'UPDATE',
                    oldData: oldEmpRows?.[0] || null,
                    newData: newEmpRows?.[0] || null,
                    employeeId: empPrId,
                    logTableName: 'pr_employee_master_activity_logs',
                });

                if (oldPrId && oldPrId !== empPrId) {
                    const childTables = [
                        'pr_employee_address',
                        'pr_employee_bank_details',
                        'pr_employee_documents',
                        'pr_employee_experience',
                        'pr_employee_qualification',
                        'pr_employee_leave_entitlement',
                        'pr_employee_itd',
                        'pr_attendance',
                        'pr_payroll',
                        'pr_shift_assignment',
                        'pr_leave_request',
                        'pr_leave_allocation'
                    ];
                    for (const table of childTables) {
                        try {
                            await connection.query(`UPDATE ${table} SET pr_employee_id = ? WHERE pr_employee_id = ?`, [empPrId, oldPrId]);
                        } catch (e) {}
                    }
                }

                updatedCount++;
            } else {
                maxDbId++;
                empDbPk = maxDbId;
                empPrId = targetEmpId || maxDbId;
                const generatedCode = `EMP${compId}${String(empPrId).padStart(4, '0')}`;

                await connection.query(
                    `INSERT INTO pr_employee_master (
                        id, pr_employee_id, pr_company_id, pr_employee_code,
                        pr_first_name, pr_last_name, pr_gender, pr_dob,
                        pr_blood_group, pr_phone, pr_department_id, pr_designation_id,
                        pr_employee_type, pr_salary_type, pr_date_of_joining,
                        pr_employment_status, pr_is_active,
                        pr_created_at, pr_created_by
                    ) VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, 'MONTHLY', ?, 'ACTIVE', 1, NOW(), ?)`,
                    [
                        empDbPk,
                        empPrId,
                        compId,
                        rawEmpId || generatedCode,
                        rawName,
                        validatedGender,
                        dob,
                        bloodGroup,
                        phone,
                        deptId,
                        desgId,
                        empCategory,
                        doj,
                        createdBy || 'master_import'
                    ]
                );
                const [newEmpRows]: any = await connection.query('SELECT * FROM pr_employee_master WHERE id = ? LIMIT 1', [empDbPk]);
                pendingLogs.push({
                    companyId: compId,
                    moduleName: 'Master Sheet Import',
                    tableName: 'pr_employee_master',
                    recordId: empDbPk,
                    actionType: 'INSERT',
                    oldData: null,
                    newData: newEmpRows?.[0] || { id: empDbPk, pr_employee_id: empPrId, pr_company_id: compId, pr_employee_code: rawEmpId || generatedCode, pr_first_name: rawName },
                    employeeId: empPrId,
                    logTableName: 'pr_employee_master_activity_logs',
                });
                createdCount++;
            }

            // Sync Aadhar document in pr_employee_documents
            if (aadhar) {
                const [oldAadharDocs]: any = await connection.query(
                    `SELECT * FROM pr_employee_documents WHERE pr_company_id = ? AND pr_employee_id = ? AND pr_document_type = 'AADHAR'`,
                    [compId, empPrId]
                );
                await connection.query(
                    `DELETE FROM pr_employee_documents WHERE pr_company_id = ? AND pr_employee_id = ? AND pr_document_type = 'AADHAR'`,
                    [compId, empPrId]
                );
                const [insAadhar]: any = await connection.query(
                    `INSERT INTO pr_employee_documents (
                        pr_company_id, pr_employee_id, pr_document_type, pr_document_number,
                        pr_uploaded_at, pr_uploaded_by, pr_is_active
                    ) VALUES (?, ?, 'AADHAR', ?, NOW(), ?, 1)`,
                    [compId, empPrId, aadhar, createdBy || 'master_import']
                );
                pendingLogs.push({
                    companyId: compId,
                    moduleName: 'Master Sheet Import',
                    tableName: 'pr_employee_documents',
                    recordId: insAadhar.insertId,
                    actionType: oldAadharDocs?.length > 0 ? 'UPDATE' : 'INSERT',
                    oldData: oldAadharDocs?.length > 0 ? oldAadharDocs[0] : null,
                    newData: { pr_document_id: insAadhar.insertId, pr_company_id: compId, pr_employee_id: empPrId, pr_document_type: 'AADHAR', pr_document_number: aadhar },
                    employeeId: empPrId,
                    logTableName: 'pr_employee_documents_activity_logs',
                });
                docCount++;
            }

            // Sync PAN document in pr_employee_documents
            if (pan) {
                const [oldPanDocs]: any = await connection.query(
                    `SELECT * FROM pr_employee_documents WHERE pr_company_id = ? AND pr_employee_id = ? AND pr_document_type = 'PAN'`,
                    [compId, empPrId]
                );
                await connection.query(
                    `DELETE FROM pr_employee_documents WHERE pr_company_id = ? AND pr_employee_id = ? AND pr_document_type = 'PAN'`,
                    [compId, empPrId]
                );
                const [insPan]: any = await connection.query(
                    `INSERT INTO pr_employee_documents (
                        pr_company_id, pr_employee_id, pr_document_type, pr_document_number,
                        pr_uploaded_at, pr_uploaded_by, pr_is_active
                    ) VALUES (?, ?, 'PAN', ?, NOW(), ?, 1)`,
                    [compId, empPrId, pan, createdBy || 'master_import']
                );
                pendingLogs.push({
                    companyId: compId,
                    moduleName: 'Master Sheet Import',
                    tableName: 'pr_employee_documents',
                    recordId: insPan.insertId,
                    actionType: oldPanDocs?.length > 0 ? 'UPDATE' : 'INSERT',
                    oldData: oldPanDocs?.length > 0 ? oldPanDocs[0] : null,
                    newData: { pr_document_id: insPan.insertId, pr_company_id: compId, pr_employee_id: empPrId, pr_document_type: 'PAN', pr_document_number: pan },
                    employeeId: empPrId,
                    logTableName: 'pr_employee_documents_activity_logs',
                });
                docCount++;
            }

            // Sync Bank details
            const bankName = cleanString(r['Bank Name']);
            const acNo = cleanString(r['ACNo']);
            const ifsc = cleanString(r['IFSCCode']);
            const branchName = cleanString(r['Bank Branch Name']);
            const pfNo = cleanString(r['PFNo']);
            const esiNo = cleanString(r['ESINo']);

            if (bankName || acNo || ifsc || pfNo || esiNo) {
                const [oldBankRows]: any = await connection.query("SELECT * FROM pr_employee_bank_details WHERE pr_company_id = ? AND pr_employee_id = ?", [compId, empPrId]);
                await connection.query("DELETE FROM pr_employee_bank_details WHERE pr_company_id = ? AND pr_employee_id = ?", [compId, empPrId]);
                const [insBank]: any = await connection.query(
                    `INSERT INTO pr_employee_bank_details (
                        pr_company_id, pr_employee_id, pr_bank_name, pr_branch_name,
                        pr_account_number, pr_ifsc_code, pr_pf_number, pr_esi_number,
                        pr_created_at, pr_created_by
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)`,
                    [compId, empPrId, bankName, branchName, acNo, ifsc, pfNo, esiNo, createdBy || 'master_import']
                );
                pendingLogs.push({
                    companyId: compId,
                    moduleName: 'Master Sheet Import',
                    tableName: 'pr_employee_bank_details',
                    recordId: insBank.insertId,
                    actionType: oldBankRows?.length > 0 ? 'UPDATE' : 'INSERT',
                    oldData: oldBankRows?.length > 0 ? oldBankRows[0] : null,
                    newData: { pr_bank_detail_id: insBank.insertId, pr_company_id: compId, pr_employee_id: empPrId, pr_bank_name: bankName, pr_branch_name: branchName, pr_account_number: acNo, pr_ifsc_code: ifsc, pr_pf_number: pfNo, pr_esi_number: esiNo },
                    employeeId: empPrId,
                    logTableName: 'pr_employee_bank_details_activity_logs',
                });
                bankCount++;
            }

            // Sync Address details
            const addr1 = cleanString(r['Address1']);
            const addr2 = cleanString(r['Address2']);
            const city = cleanString(r['City']);
            const dist = cleanString(r['District']);
            const state = cleanString(r['State']);
            const pin = cleanString(r['Pincode']);

            if (addr1 || city || dist || state || pin) {
                const [oldAddrs]: any = await connection.query("SELECT * FROM pr_employee_address WHERE pr_company_id = ? AND pr_employee_id = ?", [compId, empPrId]);
                await connection.query("DELETE FROM pr_employee_address WHERE pr_company_id = ? AND pr_employee_id = ?", [compId, empPrId]);
                const [insAddr]: any = await connection.query(
                    `INSERT INTO pr_employee_address (
                        pr_company_id, pr_employee_id, pr_address_type,
                        pr_address_line1, pr_address_line2, pr_city, pr_district,
                        pr_state, pr_country, pr_pincode, pr_created_at, pr_created_by
                    ) VALUES (?, ?, 'PERMANENT', ?, ?, ?, ?, ?, 'India', ?, NOW(), ?)`,
                    [compId, empPrId, addr1, addr2, city, dist, state, pin, createdBy || 'master_import']
                );
                pendingLogs.push({
                    companyId: compId,
                    moduleName: 'Master Sheet Import',
                    tableName: 'pr_employee_address',
                    recordId: insAddr.insertId,
                    actionType: oldAddrs?.length > 0 ? 'UPDATE' : 'INSERT',
                    oldData: oldAddrs?.length > 0 ? oldAddrs[0] : null,
                    newData: { pr_address_id: insAddr.insertId, pr_company_id: compId, pr_employee_id: empPrId, pr_address_type: 'PERMANENT', pr_address_line1: addr1, pr_address_line2: addr2, pr_city: city, pr_district: dist, pr_state: state, pr_country: 'India', pr_pincode: pin },
                    employeeId: empPrId,
                    logTableName: 'pr_employee_address_activity_logs',
                });
                addressCount++;
            }

            // Sync Salary structure
            const grossSalary = parseFloat(r['Salary']) || parseFloat(r['Emp Basic']) || 0;
            if (grossSalary > 0) {
                const annualSalary = grossSalary * 12;
                const [oldSsRows]: any = await connection.query("SELECT * FROM pr_salary_structure WHERE pr_company_id = ? AND pr_employee_id = ?", [compId, empPrId]);
                await connection.query("DELETE FROM pr_salary_structure WHERE pr_company_id = ? AND pr_employee_id = ?", [compId, empPrId]);
                const [insSs]: any = await connection.query(
                    `INSERT INTO pr_salary_structure (
                        pr_employee_id, pr_company_id, pr_ctc_monthly, pr_ctc_annual,
                        pr_total_ctc, pr_created_at, pr_created_by, pr_is_active
                    ) VALUES (?, ?, ?, ?, ?, NOW(), ?, 1)`,
                    [empPrId, compId, grossSalary, annualSalary, annualSalary, createdBy || 'master_import']
                );
                pendingLogs.push({
                    companyId: compId,
                    moduleName: 'Master Sheet Import',
                    tableName: 'pr_salary_structure',
                    recordId: insSs.insertId,
                    actionType: oldSsRows?.length > 0 ? 'UPDATE' : 'INSERT',
                    oldData: oldSsRows?.length > 0 ? oldSsRows[0] : null,
                    newData: { pr_salary_id: insSs.insertId, pr_employee_id: empPrId, pr_company_id: compId, pr_ctc_monthly: grossSalary, pr_ctc_annual: annualSalary, pr_total_ctc: annualSalary },
                    employeeId: empPrId,
                    logTableName: 'pr_salary_structure_activity_logs',
                });
            }
        }

        await connection.query("SET FOREIGN_KEY_CHECKS = 1");
        await connection.commit();

        const actorId = user?.userId ? String(user.userId) : (createdBy || user?.username || 'master_import');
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

        return NextResponse.json({
            success: true,
            message: `Master sheet import complete: ${createdCount} created, ${updatedCount} updated, ${bankCount} bank records, ${addressCount} addresses, ${docCount} documents synced.`,
            stats: { createdCount, updatedCount, bankCount, addressCount, docCount }
        });

    } catch (error: any) {
        await connection.query("SET FOREIGN_KEY_CHECKS = 1");
        if (connection) await connection.rollback();
        console.error('Master sheet import error:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    } finally {
        if (connection) connection.release();
    }
}
