import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket, runWithDatabase } from '@/lib/db';
import { verifyAuth } from '../utils/auth';
import { sqlEmployeeFullName } from '@/lib/utils/employeeSql';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
    try {
        const { authenticated, user } = verifyAuth(request);
        const targetDb = request.headers.get('x-database-name')?.trim() || user?.dbName;

        const { searchParams } = new URL(request.url);
        const q = (searchParams.get('q') || '').trim();
        const companyIdParam = searchParams.get('company_id') || request.headers.get('x-company-id') || request.headers.get('x-business-id') || user?.companyId;

        if (!q || q.length === 0) {
            return NextResponse.json({
                success: true,
                employees: [],
                departments: [],
                designations: [],
                companies: [],
            });
        }

        const searchTerm = `%${q}%`;
        const companyId = companyIdParam ? parseInt(String(companyIdParam)) : null;
        const strippedNumber = q.toLowerCase().replace(/^(?:emp\s*id|emp|id|#)[\s:#_-]*/i, '').trim();
        const isPureEmpId = /^\d+$/.test(strippedNumber);
        const numericId = isPureEmpId ? parseInt(strippedNumber, 10) : null;

        // 1. Search Employees (Strictly by user-given Employee ID when numeric, or by Name/Dept/Desig when text)
        let employeeWhereClause = '';
        const employeeParams: any[] = [];

        if (numericId !== null) {
            employeeWhereClause = `(e.pr_employee_id = ?)`;
            employeeParams.push(numericId);
        } else {
            employeeWhereClause = `(
                e.pr_first_name LIKE ? OR
                e.pr_middle_name LIKE ? OR
                e.pr_last_name LIKE ? OR
                ${sqlEmployeeFullName('e')} LIKE ? OR
                e.pr_phone LIKE ? OR
                e.pr_email LIKE ? OR
                dept.pr_department_name LIKE ? OR
                desig.pr_designation_name LIKE ?
            )`;
            employeeParams.push(
                searchTerm, searchTerm, searchTerm, searchTerm,
                searchTerm, searchTerm, searchTerm, searchTerm
            );
        }

        let employeeQuery = `
            SELECT 
                e.pr_employee_id,
                e.pr_employee_code,
                CONCAT_WS(' ', NULLIF(TRIM(e.pr_first_name), ''), NULLIF(TRIM(e.pr_middle_name), ''), NULLIF(TRIM(e.pr_last_name), '')) AS full_name,
                e.pr_first_name,
                e.pr_middle_name,
                e.pr_last_name,
                e.pr_phone,
                e.pr_email,
                e.pr_employment_status,
                e.pr_is_active,
                dept.pr_department_name,
                desig.pr_designation_name
            FROM pr_employee_master e
            LEFT JOIN pr_department_master dept ON e.pr_department_id = dept.pr_department_id
            LEFT JOIN pr_designation_master desig ON e.pr_designation_id = desig.pr_designation_id
            WHERE ${employeeWhereClause}
        `;

        if (companyId && !isNaN(companyId)) {
            employeeQuery += ` AND e.pr_company_id = ?`;
            employeeParams.push(companyId);
        }

        if (numericId !== null) {
            employeeQuery += `
                ORDER BY 
                    CASE 
                        WHEN e.pr_employee_id = ? THEN 1
                        ELSE 2
                    END,
                    e.pr_employee_id ASC
                LIMIT 10
            `;
            employeeParams.push(numericId);
        } else {
            employeeQuery += `
                ORDER BY 
                    CASE 
                        WHEN e.pr_first_name LIKE ? THEN 1
                        WHEN dept.pr_department_name LIKE ? THEN 2
                        ELSE 3
                    END,
                    e.pr_employee_id ASC
                LIMIT 10
            `;
            employeeParams.push(`${q}%`, `${q}%`);
        }

        const runSearch = async () => {
            const [employeesPromise, departmentsPromise, designationsPromise, companiesPromise] = await Promise.allSettled([
                pool.query<RowDataPacket[]>(employeeQuery, employeeParams),
                pool.query<RowDataPacket[]>(
                    `SELECT pr_department_id, pr_department_name 
                     FROM pr_department_master 
                     WHERE pr_department_name LIKE ?
                     ${companyId ? 'AND (pr_company_id = ? OR pr_company_id IS NULL)' : ''}
                     LIMIT 5`,
                    companyId ? [searchTerm, companyId] : [searchTerm]
                ),
                pool.query<RowDataPacket[]>(
                    `SELECT pr_designation_id, pr_designation_name 
                     FROM pr_designation_master 
                     WHERE pr_designation_name LIKE ?
                     ${companyId ? 'AND (pr_company_id = ? OR pr_company_id IS NULL)' : ''}
                     LIMIT 5`,
                    companyId ? [searchTerm, companyId] : [searchTerm]
                ),
                pool.query<RowDataPacket[]>(
                    `SELECT pr_company_id, pr_company_name, pr_company_code 
                     FROM pr_company_master 
                     WHERE (pr_company_name LIKE ? OR pr_company_code LIKE ?)
                     LIMIT 5`,
                    [searchTerm, searchTerm]
                ),
            ]);

            const employees = employeesPromise.status === 'fulfilled' ? employeesPromise.value[0] : [];
            const departments = departmentsPromise.status === 'fulfilled' ? departmentsPromise.value[0] : [];
            const designations = designationsPromise.status === 'fulfilled' ? designationsPromise.value[0] : [];
            const companies = companiesPromise.status === 'fulfilled' ? companiesPromise.value[0] : [];

            return { employees, departments, designations, companies };
        };

        const results = targetDb ? await runWithDatabase(targetDb, runSearch) : await runSearch();

        return NextResponse.json({
            success: true,
            query: q,
            ...results
        });
    } catch (error: any) {
        console.error('[API /api/search] Error:', error);
        return NextResponse.json({
            success: true,
            employees: [],
            departments: [],
            designations: [],
            companies: []
        });
    }
}
