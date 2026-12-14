import 'server-only';
import pool, { RowDataPacket, ResultSetHeader, isConnectionError, ensureSalaryComponentsCols } from './db';
import { SalaryStructure } from './types';
import { toNullableInt, toSalaryInsertValues } from './payload-parsers';
import { sqlEmployeeJoinOn } from './utils/employeeSql';

interface SalaryStructureRow extends RowDataPacket, SalaryStructure { }

async function resolveSalaryEmployeeRecord(
    queryable: Pick<typeof pool, 'query'>,
    employeeId: number,
    companyId?: number | string | null,
    preferBusinessId: boolean = false
): Promise<{ id: number; pr_employee_id: number; pr_company_id: number; pr_salary_type?: string | null; pr_ot_applicable?: string | null } | null> {
    const numericInputId = Number(employeeId);
    if (!Number.isFinite(numericInputId) || numericInputId <= 0) {
        return null;
    }

    const parsedCompanyId =
        companyId !== undefined && companyId !== null && String(companyId).trim() !== '' && Number(companyId) > 0
            ? Number(companyId)
            : null;

    const params: Array<number | string> = [numericInputId, numericInputId];
    if (parsedCompanyId) {
        params.push(parsedCompanyId);
    }
    params.push(numericInputId, numericInputId);

    const priorityOrder = preferBusinessId && parsedCompanyId
        ? '(pr_employee_id = ?) DESC, (id = ?) DESC'
        : '(id = ?) DESC, (pr_employee_id = ?) DESC';

    const [empRows] = await queryable.query<RowDataPacket[]>(
        `SELECT id, pr_employee_id, pr_company_id, pr_salary_type, pr_ot_applicable, pr_is_active, pr_employment_status
         FROM pr_employee_master
         WHERE (id = ? OR pr_employee_id = ?)
           ${parsedCompanyId ? 'AND pr_company_id = ?' : ''}
         ORDER BY
           ${priorityOrder},
           (pr_is_active = 1 AND pr_employment_status = 'ACTIVE') DESC,
           id ASC
         LIMIT 5`,
        params
    );

    if (!empRows || empRows.length === 0) {
        return null;
    }

    const exactPrimary = preferBusinessId && parsedCompanyId
        ? (empRows.find((r) => Number(r.pr_employee_id) === numericInputId) || empRows.find((r) => Number(r.id) === numericInputId))
        : empRows.find((r) => Number(r.id) === numericInputId);

    const chosen = exactPrimary || empRows[0];
    return {
        id: Number(chosen.id),
        pr_employee_id: Number(chosen.pr_employee_id || chosen.id),
        pr_company_id: Number(chosen.pr_company_id),
        pr_salary_type: chosen.pr_salary_type ? String(chosen.pr_salary_type) : null,
        pr_ot_applicable: chosen.pr_ot_applicable ? String(chosen.pr_ot_applicable) : null,
    };
}

/**
 * Get all salary structures for an employee (History)
 */
export async function getSalaryHistory(employeeId: number, companyId?: number | string | null): Promise<SalaryStructure[]> {
    try {
        const resolvedEmp = await resolveSalaryEmployeeRecord(pool, employeeId, companyId);
        if (!resolvedEmp) {
            return [];
        }

        const [rows] = await pool.query<SalaryStructureRow[]>(
            `SELECT ss.*, e.pr_salary_type AS emp_salary_type,
                    CASE WHEN e.pr_ot_applicable = 'YES' OR ss.pr_ot_applicable = 'YES' THEN 'YES' ELSE COALESCE(e.pr_ot_applicable, ss.pr_ot_applicable, 'NO') END as pr_ot_applicable,
                    COALESCE(otr.pr_ot_rate_per_hour, ss.pr_ot_rate_per_hour, 0) as pr_ot_rate_per_hour
             FROM pr_salary_structure ss
             INNER JOIN pr_employee_master e
               ON ${sqlEmployeeJoinOn('ss', 'e', { preference: 'business_first' })}
             LEFT JOIN (
                 SELECT pr_employee_id, pr_ot_rate_per_hour
                 FROM (
                     SELECT pr_employee_id, pr_ot_rate_per_hour,
                            ROW_NUMBER() OVER (PARTITION BY pr_employee_id ORDER BY COALESCE(pr_ot_date, pr_created_at) DESC, pr_ot_rule_id DESC) as rn
                     FROM pr_overtime_rules
                     WHERE pr_attendance_id IS NULL AND (pr_is_active = 1 OR pr_is_active IS NULL)
                       AND (pr_company_id = ? OR pr_company_id IS NULL)
                 ) t WHERE rn = 1
             ) otr ON (otr.pr_employee_id = e.pr_employee_id OR otr.pr_employee_id = e.id)
             WHERE e.id = ?
               AND e.pr_company_id = ?
               AND (ss.pr_company_id = ? OR ss.pr_company_id IS NULL)
             ORDER BY ss.pr_effective_from DESC, ss.pr_created_at DESC, ss.pr_salary_structure_id DESC`,
            [resolvedEmp.pr_company_id, resolvedEmp.id, resolvedEmp.pr_company_id, resolvedEmp.pr_company_id]
        );

        // Ensure records are uniquely deduplicated by pr_salary_structure_id
        const uniqueRows = Array.from(
            new Map(rows.map(row => [row.pr_salary_structure_id, row])).values()
        );

        return uniqueRows.map(formatSalaryRow);
    } catch (error) {
        console.error('Error fetching salary history:', error);
        throw error;
    }
}

/**
 * Get the active salary structure for an employee
 */
export async function getActiveSalaryStructure(employeeId: number, companyId?: number | string | null): Promise<SalaryStructure | null> {
    try {
        const resolvedEmp = await resolveSalaryEmployeeRecord(pool, employeeId, companyId);
        if (!resolvedEmp) {
            return null;
        }

        const [rows] = await pool.query<SalaryStructureRow[]>(
            `SELECT ss.*, e.pr_salary_type AS emp_salary_type,
                    CASE WHEN e.pr_ot_applicable = 'YES' OR ss.pr_ot_applicable = 'YES' THEN 'YES' ELSE COALESCE(e.pr_ot_applicable, ss.pr_ot_applicable, 'NO') END as pr_ot_applicable,
                    COALESCE(otr.pr_ot_rate_per_hour, ss.pr_ot_rate_per_hour, 0) as pr_ot_rate_per_hour
             FROM pr_salary_structure ss
             INNER JOIN pr_employee_master e
               ON ${sqlEmployeeJoinOn('ss', 'e', { preference: 'business_first' })}
             LEFT JOIN (
                 SELECT pr_employee_id, pr_ot_rate_per_hour
                 FROM (
                     SELECT pr_employee_id, pr_ot_rate_per_hour,
                            ROW_NUMBER() OVER (PARTITION BY pr_employee_id ORDER BY COALESCE(pr_ot_date, pr_created_at) DESC, pr_ot_rule_id DESC) as rn
                     FROM pr_overtime_rules
                     WHERE pr_attendance_id IS NULL AND (pr_is_active = 1 OR pr_is_active IS NULL)
                       AND (pr_company_id = ? OR pr_company_id IS NULL)
                 ) t WHERE rn = 1
             ) otr ON (otr.pr_employee_id = e.pr_employee_id OR otr.pr_employee_id = e.id)
             WHERE e.id = ?
               AND e.pr_company_id = ?
               AND (ss.pr_company_id = ? OR ss.pr_company_id IS NULL)
               AND ss.pr_is_active = 1
             ORDER BY (ss.pr_employee_id = ?) DESC, ss.pr_effective_from DESC, ss.pr_created_at DESC, ss.pr_salary_structure_id DESC
             LIMIT 1`,
            [resolvedEmp.pr_company_id, resolvedEmp.id, resolvedEmp.pr_company_id, resolvedEmp.pr_company_id, resolvedEmp.pr_employee_id]
        );

        return rows.length > 0 ? formatSalaryRow(rows[0]) : null;
    } catch (error) {
        console.error('Error fetching active salary structure:', error);
        throw error;
    }
}

export interface SalaryEmployeeQueryOptions {
    companyId?: string;
    departmentId?: string;
    subcategoryId?: string;
    designationId?: string;
    salaryType?: string;
    search?: string;
    includeInactive?: boolean;
    requireRate?: boolean;
    lite?: boolean;
    lookupEmployeeId?: string;
    page?: number;
    limit?: number;
}

function buildEmployeesForSalaryQuery(options: SalaryEmployeeQueryOptions, mode: 'rows' | 'count' | 'ids') {
    const params: any[] = [];
    const ssSalaryTypeExpr = `CASE 
        WHEN NULLIF(TRIM(e.pr_salary_type), '') IS NOT NULL THEN TRIM(e.pr_salary_type)
        WHEN COALESCE(ss_biz.pr_hourly_rate, ss_id.pr_hourly_rate) IS NOT NULL AND COALESCE(ss_biz.pr_hourly_rate, ss_id.pr_hourly_rate) > 0 THEN 'HOURLY'
        WHEN COALESCE(ss_biz.pr_daily_rate, ss_id.pr_daily_rate) IS NOT NULL AND COALESCE(ss_biz.pr_daily_rate, ss_id.pr_daily_rate) > 0 THEN 'DAILY'
        WHEN COALESCE(ss_biz.pr_weekly_rate, ss_id.pr_weekly_rate) IS NOT NULL AND COALESCE(ss_biz.pr_weekly_rate, ss_id.pr_weekly_rate) > 0 THEN 'WEEKLY'
        WHEN COALESCE(ss_biz.pr_ctc_monthly, ss_id.pr_ctc_monthly) IS NOT NULL AND COALESCE(ss_biz.pr_ctc_monthly, ss_id.pr_ctc_monthly) > 0 THEN 'MONTHLY'
        WHEN COALESCE(ss_biz.pr_salary_structure_id, ss_id.pr_salary_structure_id) IS NOT NULL THEN 'MONTHLY'
        ELSE NULL
    END`;

    const includeOtJoin = !options.lite && mode === 'rows';
    const includeLookupMasterNames = mode === 'rows' || Boolean(options.search && options.search.trim());

    let selectClause: string;
    if (mode === 'count') {
        selectClause = 'SELECT COUNT(*) AS total';
    } else if (mode === 'ids') {
        selectClause = 'SELECT  COALESCE(e.pr_employee_id,e.id)AS id';
    } else {
        const otRateExpr = includeOtJoin
            ? 'COALESCE(otr_biz.pr_ot_rate_per_hour, otr_id.pr_ot_rate_per_hour, ss_biz.pr_ot_rate_per_hour, ss_id.pr_ot_rate_per_hour, 0)'
            : 'COALESCE(ss_biz.pr_ot_rate_per_hour, ss_id.pr_ot_rate_per_hour, 0)';
        selectClause = `SELECT e.id, e.pr_employee_id, e.pr_employee_code, e.pr_first_name, e.pr_middle_name, e.pr_last_name,
                            e.pr_company_id, e.pr_department_id, e.pr_subcategory_id, e.pr_designation_id,
                            ${ssSalaryTypeExpr} as pr_salary_type,
                            e.pr_employee_type,
                            dept.pr_department_name, desig.pr_designation_name, sub.pr_subcategory_name,
                            COALESCE(ss_biz.pr_ctc_monthly, ss_id.pr_ctc_monthly) AS pr_ctc_monthly,
                            COALESCE(ss_biz.pr_total_ctc, ss_id.pr_total_ctc) AS pr_total_ctc,
                            COALESCE(ss_biz.pr_basic_percent, ss_id.pr_basic_percent) AS pr_basic_percent,
                            COALESCE(ss_biz.pr_salary_structure_id, ss_id.pr_salary_structure_id) AS pr_salary_structure_id,
                            COALESCE(ss_biz.pr_hourly_rate, ss_id.pr_hourly_rate) AS pr_hourly_rate,
                            COALESCE(ss_biz.pr_daily_rate, ss_id.pr_daily_rate) AS pr_daily_rate,
                            COALESCE(ss_biz.pr_weekly_rate, ss_id.pr_weekly_rate) AS pr_weekly_rate,
                            ${otRateExpr} AS pr_ot_rate_per_hour,
                            CASE
                                WHEN e.pr_ot_applicable = 'YES' OR COALESCE(ss_biz.pr_ot_applicable, ss_id.pr_ot_applicable) = 'YES' THEN 'YES'
                                ELSE COALESCE(e.pr_ot_applicable, COALESCE(ss_biz.pr_ot_applicable, ss_id.pr_ot_applicable), 'NO')
                            END AS pr_ot_applicable`;
    }

    let fromClause = `
        FROM pr_employee_master e
        ${includeLookupMasterNames ? `
        LEFT JOIN pr_department_master dept ON e.pr_department_id = dept.pr_department_id
        LEFT JOIN pr_designation_master desig ON e.pr_designation_id = desig.pr_designation_id
        LEFT JOIN pr_department_subcategory_master sub ON e.pr_subcategory_id = sub.pr_subcategory_id` : ''}
        LEFT JOIN (
            SELECT ss1.*
            FROM pr_salary_structure ss1
            INNER JOIN (
                SELECT COALESCE(pr_company_id, 0) AS comp_key,
                       pr_employee_id,
                       MAX(pr_salary_structure_id) AS best_id
                FROM pr_salary_structure
                WHERE pr_is_active = 1
                GROUP BY COALESCE(pr_company_id, 0), pr_employee_id
            ) latest_ss_biz ON ss1.pr_salary_structure_id = latest_ss_biz.best_id
        ) ss_biz ON (
            ss_biz.pr_employee_id = e.pr_employee_id
            AND (ss_biz.pr_company_id = e.pr_company_id OR ss_biz.pr_company_id IS NULL)
        )
        LEFT JOIN (
            SELECT ss1.*
            FROM pr_salary_structure ss1
            INNER JOIN (
                SELECT COALESCE(pr_company_id, 0) AS comp_key,
                       pr_employee_id,
                       MAX(pr_salary_structure_id) AS best_id
                FROM pr_salary_structure
                WHERE pr_is_active = 1
                GROUP BY COALESCE(pr_company_id, 0), pr_employee_id
            ) latest_ss_id ON ss1.pr_salary_structure_id = latest_ss_id.best_id
        ) ss_id ON (
            e.id <> e.pr_employee_id
            AND ss_id.pr_employee_id = e.id
            AND (ss_id.pr_company_id = e.pr_company_id OR ss_id.pr_company_id IS NULL)
            AND NOT EXISTS (
                SELECT 1 FROM pr_employee_master _ep
                WHERE _ep.pr_employee_id = e.id
                  AND (_ep.pr_company_id = e.pr_company_id OR _ep.pr_company_id IS NULL)
            )
        )`;

    if (includeOtJoin) {
        const otWhereCompany = options.companyId ? ' AND (pr_company_id = ? OR pr_company_id IS NULL)' : '';
        if (options.companyId) {
            params.push(options.companyId, options.companyId);
        }
        fromClause += `
        LEFT JOIN (
            SELECT pr_employee_id, pr_ot_rate_per_hour
            FROM (
                SELECT pr_employee_id, pr_ot_rate_per_hour,
                       ROW_NUMBER() OVER (PARTITION BY pr_employee_id ORDER BY COALESCE(pr_ot_date, pr_created_at) DESC, pr_ot_rule_id DESC) as rn
                FROM pr_overtime_rules
                WHERE pr_attendance_id IS NULL AND (pr_is_active = 1 OR pr_is_active IS NULL)${otWhereCompany}
            ) t1 WHERE rn = 1
        ) otr_biz ON otr_biz.pr_employee_id = e.pr_employee_id
        LEFT JOIN (
            SELECT pr_employee_id, pr_ot_rate_per_hour
            FROM (
                SELECT pr_employee_id, pr_ot_rate_per_hour,
                       ROW_NUMBER() OVER (PARTITION BY pr_employee_id ORDER BY COALESCE(pr_ot_date, pr_created_at) DESC, pr_ot_rule_id DESC) as rn
                FROM pr_overtime_rules
                WHERE pr_attendance_id IS NULL AND (pr_is_active = 1 OR pr_is_active IS NULL)${otWhereCompany}
            ) t2 WHERE rn = 1
        ) otr_id ON otr_id.pr_employee_id = e.id AND e.id <> e.pr_employee_id`;
    }

    let whereClause = ' WHERE 1=1';

    if (options.lookupEmployeeId) {
        whereClause += ' AND (e.id = ? OR e.pr_employee_id = ?)';
        params.push(options.lookupEmployeeId, options.lookupEmployeeId);
    }

    if (options.companyId) {
        whereClause += ' AND e.pr_company_id = ?';
        params.push(options.companyId);
    }

    if (options.departmentId) {
        if (options.departmentId === 'UNASSIGNED') {
            whereClause += ' AND (e.pr_department_id IS NULL OR e.pr_department_id = 0)';
        } else {
            whereClause += ' AND e.pr_department_id = ?';
            params.push(options.departmentId);
        }
    }

    if (options.subcategoryId) {
        whereClause += ' AND e.pr_subcategory_id = ?';
        params.push(options.subcategoryId);
    }

    if (options.designationId) {
        whereClause += ' AND e.pr_designation_id = ?';
        params.push(options.designationId);
    }

    if (options.salaryType) {
        const normalizedType = options.salaryType.trim().toUpperCase();
        if (normalizedType === 'MONTHLY') {
            whereClause += ` AND COALESCE(ss_biz.pr_salary_structure_id, ss_id.pr_salary_structure_id) IS NOT NULL
                             AND (COALESCE(ss_biz.pr_ctc_monthly, ss_id.pr_ctc_monthly, 0) > 0 OR COALESCE(ss_biz.pr_total_ctc, ss_id.pr_total_ctc, 0) > 0)
                             AND UPPER(TRIM(COALESCE(${ssSalaryTypeExpr}, ''))) = 'MONTHLY'`;
        } else {
            whereClause += ` AND UPPER(TRIM(COALESCE(${ssSalaryTypeExpr}, ''))) = ?`;
            params.push(normalizedType);
            if (options.requireRate) {
                if (normalizedType === 'WEEKLY') {
                    whereClause += ` AND COALESCE(ss_biz.pr_weekly_rate, ss_id.pr_weekly_rate, 0) > 0`;
                } else if (normalizedType === 'DAILY') {
                    whereClause += ` AND COALESCE(ss_biz.pr_daily_rate, ss_id.pr_daily_rate, 0) > 0`;
                } else if (normalizedType === 'HOURLY') {
                    whereClause += ` AND COALESCE(ss_biz.pr_hourly_rate, ss_id.pr_hourly_rate, 0) > 0`;
                }
            }
        }
    }

    if (!options.includeInactive) {
        whereClause += ` AND (e.pr_is_active = 1 OR e.pr_is_active IS NULL)
                         AND (e.pr_employment_status IS NULL OR TRIM(e.pr_employment_status) = '' OR UPPER(TRIM(e.pr_employment_status)) NOT IN ('INACTIVE', 'TERMINATED', 'RELIEVED', 'RESIGNED'))`;
    }

    if (options.search && options.search.trim()) {
        const raw = options.search.trim();
        const lower = raw.toLowerCase();
        const strippedNumber = lower.replace(/^(?:emp\s*id|emp|id|#)[\s:#_-]*/i, '').trim();
        const isNumericSearch = strippedNumber.length > 0 && /^\d+$/.test(strippedNumber);

        if (isNumericSearch) {
            const numVal = parseInt(strippedNumber, 10);
            const likeNum = `%${strippedNumber}%`;
            whereClause += ` AND (
                COALESCE(NULLIF(e.pr_employee_id, 0), e.id) = ?
                OR CAST(COALESCE(NULLIF(e.pr_employee_id, 0), e.id) AS CHAR) LIKE ?
            )`;
            params.push(numVal, likeNum);
        } else {
            const parenIdMatch = lower.match(/\((?:emp\s*id|id)[\s:#_-]*(\d+)\)/i);
            const cleanSearch = lower.replace(/\s*\((?:emp\s*id|id)[\s:#_-]*\d+\)/i, '').trim();
            const likeVal = `%${cleanSearch || lower}%`;
            if (parenIdMatch) {
                const pId = parseInt(parenIdMatch[1], 10);
                whereClause += ` AND (
                    e.pr_employee_id = ? OR e.id = ?
                    OR LOWER(COALESCE(e.pr_employee_code, '')) LIKE ?
                    OR LOWER(CONCAT_WS(' ', NULLIF(TRIM(e.pr_first_name), ''), NULLIF(TRIM(e.pr_middle_name), ''), NULLIF(TRIM(e.pr_last_name), ''))) LIKE ?
                    OR LOWER(COALESCE(dept.pr_department_name, '')) LIKE ?
                    OR LOWER(COALESCE(sub.pr_subcategory_name, '')) LIKE ?
                    OR LOWER(COALESCE(desig.pr_designation_name, '')) LIKE ?
                )`;
                params.push(pId, pId, likeVal, likeVal, likeVal, likeVal, likeVal);
            } else {
                whereClause += ` AND (
                    LOWER(COALESCE(e.pr_employee_code, '')) LIKE ?
                    OR LOWER(CAST(e.pr_employee_id AS CHAR)) LIKE ?
                    OR LOWER(CONCAT_WS(' ', NULLIF(TRIM(e.pr_first_name), ''), NULLIF(TRIM(e.pr_middle_name), ''), NULLIF(TRIM(e.pr_last_name), ''))) LIKE ?
                    OR LOWER(COALESCE(dept.pr_department_name, '')) LIKE ?
                    OR LOWER(COALESCE(sub.pr_subcategory_name, '')) LIKE ?
                    OR LOWER(COALESCE(desig.pr_designation_name, '')) LIKE ?
                )`;
                params.push(likeVal, likeVal, likeVal, likeVal, likeVal, likeVal);
            }
        }
    }

    const orderClause = mode === 'count'
        ? ''
        : ' ORDER BY CAST(e.pr_employee_id AS UNSIGNED) ASC, e.pr_employee_id ASC, e.id ASC';

    let limitClause = '';
    if (mode === 'rows' && options.limit && options.limit > 0) {
        const page = Math.max(1, options.page || 1);
        const offset = (page - 1) * options.limit;
        limitClause = ' LIMIT ? OFFSET ?';
        params.push(options.limit, offset);
    }

    return {
        sql: `${selectClause}${fromClause}${whereClause}${orderClause}${limitClause}`,
        params
    };
}

/**
 * List all employees with salary metadata
 */
export async function getEmployeesForSalary(options: SalaryEmployeeQueryOptions = {}): Promise<any[]> {
    try {
        const { sql, params } = buildEmployeesForSalaryQuery(options, 'rows');
        const [rows] = await pool.query<RowDataPacket[]>(sql, params);
        return rows;
    } catch (error) {
        console.error('Error fetching employees for salary:', error);
        throw error;
    }
}

/**
 * Paginated employee list with total count for high-scale payroll pages
 */
export async function getEmployeesForSalaryPaginated(options: SalaryEmployeeQueryOptions = {}): Promise<{
    rows: any[];
    total: number;
    page: number;
    limit: number;
}> {
    try {
        const limit = Math.min(500, Math.max(1, options.limit || 50));
        const page = Math.max(1, options.page || 1);
        const rowsQuery = buildEmployeesForSalaryQuery({ ...options, page, limit }, 'rows');
        const countQuery = buildEmployeesForSalaryQuery(options, 'count');

        const [[rows], [countRows]] = await Promise.all([
            pool.query<RowDataPacket[]>(rowsQuery.sql, rowsQuery.params),
            pool.query<RowDataPacket[]>(countQuery.sql, countQuery.params)
        ]);

        const total = Number(countRows[0]?.total || 0);
        return { rows, total, page, limit };
    } catch (error) {
        console.error('Error fetching paginated employees for salary:', error);
        throw error;
    }
}

/**
 * Fetch only matching employee IDs (lightweight Select-All support for 10k+ employees)
 */
export async function getEmployeeIdsForSalary(options: SalaryEmployeeQueryOptions = {}): Promise<number[]> {
    try {
        const { sql, params } = buildEmployeesForSalaryQuery(options, 'ids');
        const [rows] = await pool.query<RowDataPacket[]>(sql, params);
        return rows.map(r => Number(r.id)).filter(id => !isNaN(id) && id > 0);
    } catch (error) {
        console.error('Error fetching employee IDs for salary:', error);
        throw error;
    }
}

const ensuredSalaryOtColDbs = new Set<string>();

/**
 * Ensure OT columns exist on pr_salary_structure once per DB outside transactions,
 * preventing DDL implicit commits and wasted queries on every employee save.
 */
async function ensureSalaryStructureOtCols(): Promise<void> {
    const dbKey = pool.getActiveTenantDatabase() || process.env.DB_NAME || 'default';
    if (ensuredSalaryOtColDbs.has(dbKey)) return;

    try {
        const [cols]: any = await pool.query('SHOW COLUMNS FROM pr_salary_structure');
        const existing = new Set((cols || []).map((c: any) => String(c.Field || '').toLowerCase()));
        if (!existing.has('pr_ot_applicable')) {
            try {
                await pool.query(`ALTER TABLE pr_salary_structure ADD COLUMN pr_ot_applicable VARCHAR(10) DEFAULT 'NO'`);
            } catch { }
        }
        if (!existing.has('pr_ot_rate_per_hour')) {
            try {
                await pool.query(`ALTER TABLE pr_salary_structure ADD COLUMN pr_ot_rate_per_hour DECIMAL(10,2) DEFAULT '0.00'`);
            } catch { }
        }
        ensuredSalaryOtColDbs.add(dbKey);
    } catch (err) {
        console.warn('[Salary] Notice verifying OT columns on pr_salary_structure:', err);
    }
}

async function executeSaveSalaryStructure(
    data: Partial<SalaryStructure>,
    userId?: string
): Promise<{
    insertId: number;
    targetCompanyId: number;
    employeeId: number;
    oldStructure: any;
    newStructure: any;
    empBefore: any;
    empAfter: any;
    insertedOtRule?: any;
}> {
    const connection = await pool.getConnection();
    let commitAttempted = false;
    try {
        await connection.beginTransaction();

        const employeeId = Number(data.pr_employee_id);
        if (!employeeId) throw new Error('Employee ID is required');

        // Resolve valid companyId from payload or employee record
        let targetCompanyId = toNullableInt(data.pr_company_id);
        if (!targetCompanyId || targetCompanyId <= 0) {
            const fallbackEmp = await resolveSalaryEmployeeRecord(connection, employeeId, null, true);
            targetCompanyId = fallbackEmp?.pr_company_id && fallbackEmp.pr_company_id > 0
                ? fallbackEmp.pr_company_id
                : null;
        }
        if (!targetCompanyId || targetCompanyId <= 0) {
            const err: any = new Error('Company ID could not be resolved for salary structure.');
            err.status = 400;
            throw err;
        }

        // Resolve canonical employee record within targetCompanyId
        const resolvedEmp = await resolveSalaryEmployeeRecord(connection, employeeId, targetCompanyId, true);
        const resolvedEmployeeId = resolvedEmp ? resolvedEmp.pr_employee_id : employeeId;
        const resolvedEmpPk = resolvedEmp ? resolvedEmp.id : null;
        const hasDistinctPkFallback = Boolean(resolvedEmpPk && resolvedEmpPk !== resolvedEmployeeId);

        const matchEmployeeScopeSql = hasDistinctPkFallback
            ? `(pr_employee_id = ? OR (pr_employee_id = ? AND NOT EXISTS (SELECT 1 FROM pr_employee_master _ep WHERE _ep.pr_employee_id = ? AND _ep.pr_company_id = ?)))`
            : `pr_employee_id = ?`;
        const matchEmployeeScopeParams = hasDistinctPkFallback
            ? [resolvedEmployeeId, resolvedEmpPk, resolvedEmpPk, targetCompanyId]
            : [resolvedEmployeeId];

        // Fetch old structure before deactivating (strictly scoped to targetCompanyId)
        const [oldStructureRows]: any = await connection.query(
            `SELECT * FROM pr_salary_structure
             WHERE (pr_company_id = ? OR pr_company_id IS NULL)
               AND ${matchEmployeeScopeSql}
               AND pr_is_active = 1
             ORDER BY (pr_employee_id = ?) DESC, pr_salary_structure_id DESC
             LIMIT 1`,
            [targetCompanyId, ...matchEmployeeScopeParams, resolvedEmployeeId]
        );
        const oldStructure = oldStructureRows.length > 0 ? oldStructureRows[0] : null;

        // Deactivate all previous records for this employee within targetCompanyId only
        await connection.query(
            `UPDATE pr_salary_structure
             SET pr_is_active = 0
             WHERE (pr_company_id = ? OR pr_company_id IS NULL)
               AND ${matchEmployeeScopeSql}`,
            [targetCompanyId, ...matchEmployeeScopeParams]
        );
        // Resolve salary type from payload, rates, or existing employee master
        const explicitType = (data as any).pr_salary_type || (data as any).salaryFrequency || (data as any).salaryType;
        let derivedSalaryType: string | null = null;
        if (explicitType && ['MONTHLY', 'WEEKLY', 'DAILY', 'HOURLY', 'TRIP'].includes(String(explicitType).toUpperCase().trim())) {
            derivedSalaryType = String(explicitType).toUpperCase().trim();
        } else if (data.pr_hourly_rate && Number(data.pr_hourly_rate) > 0) {
            derivedSalaryType = 'HOURLY';
        } else if (data.pr_daily_rate && Number(data.pr_daily_rate) > 0) {
            derivedSalaryType = 'DAILY';
        } else if (data.pr_weekly_rate && Number(data.pr_weekly_rate) > 0) {
            derivedSalaryType = 'WEEKLY';
        } else {
            const currentType = resolvedEmp?.pr_salary_type;
            if (currentType && ['MONTHLY', 'WEEKLY', 'DAILY', 'HOURLY', 'TRIP'].includes(String(currentType).toUpperCase().trim())) {
                derivedSalaryType = String(currentType).toUpperCase().trim();
            } else {
                derivedSalaryType = 'MONTHLY';
            }
        }

        (data as any).pr_salary_type = derivedSalaryType;

        // Insert new record
        const query = `
            INSERT INTO pr_salary_structure (
                pr_company_id, pr_employee_id, pr_ctc_annual, pr_ctc_monthly, pr_tax_regime,
                pr_basic_percent, pr_hra_percent, pr_conveyance_percent, pr_medical_percent, pr_da_percent, pr_lta_percent, pr_other_allowance_percent,
                pr_special_allowance_percent, pr_components_config, pr_bonus_percent, pr_pf_percent, pr_pf_amount,
                pr_pf_include_attendance, pr_esi_percent, pr_esi_include_attendance, pr_professional_tax, pr_tds, pr_split_amount, pr_total_ctc,
                pr_deduction_basis, pr_has_components_division, pr_daily_rate, pr_hourly_rate, pr_weekly_rate,
                pr_working_days_per_week, pr_weekly_off_day, pr_working_hours_per_day,
                pr_effective_from, pr_effective_to, pr_salary_type, pr_ot_applicable, pr_ot_rate_per_hour, pr_is_active, pr_created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NOW())
        `;

        const values = toSalaryInsertValues(Number(targetCompanyId), resolvedEmployeeId, data);

        const [result] = await connection.query<ResultSetHeader>(query, values);

        const empBefore = resolvedEmp
            ? {
                id: resolvedEmp.id,
                pr_employee_id: resolvedEmp.pr_employee_id,
                pr_salary_type: resolvedEmp.pr_salary_type,
                pr_ot_applicable: resolvedEmp.pr_ot_applicable,
            }
            : null;
        let empAfter: any = null;
        let insertedOtRule: any = null;

        const empUpdateWhere = resolvedEmpPk
            ? 'id = ?'
            : 'pr_company_id = ? AND pr_employee_id = ?';
        const empUpdateWhereParams = resolvedEmpPk
            ? [resolvedEmpPk]
            : [targetCompanyId, resolvedEmployeeId];

        if (derivedSalaryType) {
            await connection.query(
                `UPDATE pr_employee_master SET pr_salary_type = ? WHERE ${empUpdateWhere}`,
                [derivedSalaryType, ...empUpdateWhereParams]
            );
        }

        if ((data as any).pr_ot_applicable !== undefined && (data as any).pr_ot_applicable !== null && String((data as any).pr_ot_applicable).trim() !== '') {
            const otApplicable = String((data as any).pr_ot_applicable).toUpperCase() === 'YES' ? 'YES' : 'NO';
            const otRate = otApplicable === 'YES' ? (Number((data as any).pr_ot_rate_per_hour) || 0) : 0;

            await connection.query(
                `UPDATE pr_employee_master SET pr_ot_applicable = ? WHERE ${empUpdateWhere}`,
                [otApplicable, ...empUpdateWhereParams]
            );

            if (otApplicable === 'YES' && otRate > 0) {
                const [ruleRows]: any = await connection.query(
                    `SELECT pr_ot_rule_id FROM pr_overtime_rules
                     WHERE (pr_company_id = ? OR pr_company_id IS NULL)
                       AND ${matchEmployeeScopeSql}
                       AND pr_attendance_id IS NULL AND (pr_is_active = 1 OR pr_is_active IS NULL)
                     ORDER BY pr_ot_rule_id DESC LIMIT 1`,
                    [targetCompanyId, ...matchEmployeeScopeParams]
                );
                if (ruleRows.length > 0) {
                    await connection.query(
                        'UPDATE pr_overtime_rules SET pr_ot_rate_per_hour = ? WHERE pr_ot_rule_id = ?',
                        [otRate, ruleRows[0].pr_ot_rule_id]
                    );
                } else {
                    const [otInsRes]: any = await connection.query(
                        `INSERT INTO pr_overtime_rules (pr_company_id, pr_employee_id, pr_ot_applicable, pr_is_active, pr_ot_rate_per_hour, pr_approval_required, pr_created_at)
                         VALUES (?, ?, 'YES', 1, ?, 0, NOW())`,
                        [Number(targetCompanyId), resolvedEmployeeId, otRate]
                    );
                    insertedOtRule = {
                        pr_ot_rule_id: otInsRes?.insertId,
                        pr_company_id: Number(targetCompanyId),
                        pr_employee_id: resolvedEmployeeId,
                        pr_ot_applicable: 'YES',
                        pr_is_active: 1,
                        pr_ot_rate_per_hour: otRate,
                        pr_approval_required: 0
                    };
                }
            } else if (otApplicable === 'NO') {
                await connection.query(
                    `UPDATE pr_overtime_rules SET pr_is_active = 0
                     WHERE (pr_company_id = ? OR pr_company_id IS NULL)
                       AND ${matchEmployeeScopeSql}
                       AND pr_attendance_id IS NULL`,
                    [targetCompanyId, ...matchEmployeeScopeParams]
                );
            }
        }

        if (empBefore) {
            const [empAfterRows]: any = await connection.query(
                'SELECT id, pr_employee_id, pr_salary_type, pr_ot_applicable FROM pr_employee_master WHERE id = ? LIMIT 1',
                [empBefore.id]
            );
            empAfter = empAfterRows?.[0] || null;
        }

        let newStructure: any = null;
        if (userId) {
            const [newStructureRows]: any = await connection.query(
                'SELECT * FROM pr_salary_structure WHERE pr_salary_structure_id = ?',
                [result.insertId]
            );
            newStructure = newStructureRows.length > 0 ? newStructureRows[0] : null;
        }

        commitAttempted = true;
        await connection.commit();

        return {
            insertId: result.insertId,
            targetCompanyId: Number(targetCompanyId),
            employeeId: resolvedEmployeeId,
            oldStructure,
            newStructure,
            empBefore,
            empAfter,
            insertedOtRule,
        };
    } catch (error: any) {
        try {
            await connection.rollback();
        } catch { }
        if (error && typeof error === 'object') {
            error.__commitAttempted = commitAttempted;
        }
        throw error;
    } finally {
        connection.release();
    }
}

/**
 * Save a new salary structure (deactivates previous ones)
 */
export async function saveSalaryStructure(data: Partial<SalaryStructure>, userId?: string): Promise<number> {
    await ensureSalaryStructureOtCols();
    await ensureSalaryComponentsCols(pool);

    let saved: Awaited<ReturnType<typeof executeSaveSalaryStructure>>;
    try {
        saved = await executeSaveSalaryStructure(data, userId);
    } catch (error: any) {
        // Retry once on a fresh connection if the remote socket dropped prior to COMMIT
        if (!error?.__commitAttempted && isConnectionError(error)) {
            console.warn('[MySQL] Transient connection error during saveSalaryStructure. Retrying once...', error.code || error.message);
            await new Promise(resolve => setTimeout(resolve, 250));
            try {
                saved = await executeSaveSalaryStructure(data, userId);
            } catch (retryError) {
                console.error('Error saving salary structure:', retryError);
                throw retryError;
            }
        } else {
            console.error('Error saving salary structure:', error);
            throw error;
        }
    }

    if (userId) {
        const { logActivity } = await import('@/lib/activity-logger');
        await logActivity(
            saved.targetCompanyId,
            'Employee Management',
            'pr_salary_structure',
            saved.insertId,
            saved.oldStructure ? 'UPDATE' : 'INSERT',
            saved.oldStructure || null,
            saved.newStructure,
            userId,
            saved.employeeId,
            'pr_salary_structure_activity_logs'
        );

        if (saved.insertedOtRule?.pr_ot_rule_id) {
            await logActivity(
                saved.targetCompanyId,
                'Overtime Rules',
                'pr_overtime_rules',
                saved.insertedOtRule.pr_ot_rule_id,
                'INSERT',
                null,
                saved.insertedOtRule,
                userId,
                saved.employeeId,
                'pr_overtime_rules_activity_logs'
            );
        }

        if (
            saved.empBefore &&
            saved.empAfter &&
            (saved.empBefore.pr_salary_type !== saved.empAfter.pr_salary_type ||
                saved.empBefore.pr_ot_applicable !== saved.empAfter.pr_ot_applicable)
        ) {
            await logActivity(
                saved.targetCompanyId,
                'Salary Structure',
                'pr_employee_master',
                saved.empBefore.id,
                'UPDATE',
                { pr_salary_type: saved.empBefore.pr_salary_type, pr_ot_applicable: saved.empBefore.pr_ot_applicable },
                { pr_salary_type: saved.empAfter.pr_salary_type, pr_ot_applicable: saved.empAfter.pr_ot_applicable },
                userId,
                saved.empBefore.pr_employee_id || saved.employeeId,
                'pr_employee_master_activity_logs'
            );
        }
    }

    return saved.insertId;
}

/**
 * Deactivate a specific salary structure
 */
export async function deactivateSalaryStructure(id: number, userId?: string): Promise<boolean> {
    try {
        const [oldStructureRows]: any = await pool.query('SELECT * FROM pr_salary_structure WHERE pr_salary_structure_id = ?', [id]);
        const oldStructure = oldStructureRows.length > 0 ? oldStructureRows[0] : null;

        const [result] = await pool.query<ResultSetHeader>(
            `UPDATE pr_salary_structure SET pr_is_active = 0 WHERE pr_salary_structure_id = ?`,
            [id]
        );

        if (result.affectedRows > 0 && userId && oldStructure) {
            const { logActivity } = await import('@/lib/activity-logger');
            await logActivity(
                oldStructure.pr_company_id,
                'Employee Management',
                'pr_salary_structure',
                id,
                'DELETE',
                oldStructure,
                null,
                userId,
                oldStructure.pr_employee_id,
                'pr_salary_structure_activity_logs'
            );
        }

        return result.affectedRows > 0;
    } catch (error) {
        console.error('Error deactivating salary structure:', error);
        throw error;
    }
}

/**
 * Format database row into SalaryStructure type
 */
function formatSalaryRow(row: SalaryStructureRow): SalaryStructure {
    return {
        ...row,
        pr_salary_structure_id: Number(row.pr_salary_structure_id) || 0,
        pr_employee_id: Number(row.pr_employee_id) || 0,
        pr_company_id: Number(row.pr_company_id) || 0,
        pr_ctc_annual: Number(row.pr_ctc_annual) || 0,
        pr_ctc_monthly: Number(row.pr_ctc_monthly) || 0,
        pr_daily_rate: row.pr_daily_rate !== null && row.pr_daily_rate !== undefined ? Number(row.pr_daily_rate) : undefined,
        pr_hourly_rate: row.pr_hourly_rate !== null && row.pr_hourly_rate !== undefined ? Number(row.pr_hourly_rate) : undefined,
        pr_weekly_rate: row.pr_weekly_rate !== null && row.pr_weekly_rate !== undefined ? Number(row.pr_weekly_rate) : undefined,
        pr_basic_percent: row.pr_basic_percent !== null && row.pr_basic_percent !== undefined ? Number(row.pr_basic_percent) : 40,
        pr_hra_percent: row.pr_hra_percent !== null && row.pr_hra_percent !== undefined ? Number(row.pr_hra_percent) : 20,
        pr_conveyance_percent: (row as any).pr_conveyance_percent !== null && (row as any).pr_conveyance_percent !== undefined ? Number((row as any).pr_conveyance_percent) : 5,
        pr_medical_percent: (row as any).pr_medical_percent !== null && (row as any).pr_medical_percent !== undefined ? Number((row as any).pr_medical_percent) : 5,
        pr_da_percent: row.pr_da_percent !== null && row.pr_da_percent !== undefined ? Number(row.pr_da_percent) : 0,
        pr_lta_percent: row.pr_lta_percent !== null && row.pr_lta_percent !== undefined ? Number(row.pr_lta_percent) : 10,
        pr_other_allowance_percent: (row as any).pr_other_allowance_percent !== null && (row as any).pr_other_allowance_percent !== undefined ? Number((row as any).pr_other_allowance_percent) : 0,
        pr_special_allowance_percent: row.pr_special_allowance_percent !== null && row.pr_special_allowance_percent !== undefined ? Number(row.pr_special_allowance_percent) : 0,
        pr_components_config: (row as any).pr_components_config || null,
        pr_bonus_percent: 0,
        pr_deduction_basis: ((row as any).pr_deduction_basis as any) || 'TOTAL_SALARY',
        pr_pf_percent: row.pr_pf_percent !== null && row.pr_pf_percent !== undefined ? Number(row.pr_pf_percent) : 0,
        pr_pf_amount: row.pr_pf_amount !== null && row.pr_pf_amount !== undefined ? Number(row.pr_pf_amount) : 0,
        pr_pf_include_attendance: row.pr_pf_include_attendance !== undefined && row.pr_pf_include_attendance !== null ? Number(row.pr_pf_include_attendance) : 0,
        pr_esi_percent: row.pr_esi_percent !== null && row.pr_esi_percent !== undefined ? Number(row.pr_esi_percent) : 0.75,
        pr_esi_include_attendance: row.pr_esi_include_attendance !== undefined && row.pr_esi_include_attendance !== null ? Number(row.pr_esi_include_attendance) : 0,
        pr_professional_tax: Number(row.pr_professional_tax) || 0,
        pr_tds: Number(row.pr_tds) || 0,
        pr_split_amount: Number(row.pr_split_amount) || 0,
        pr_total_ctc: row.pr_total_ctc !== null ? Number(row.pr_total_ctc) : undefined,
        pr_ot_applicable: (row as any).pr_ot_applicable || 'NO',
        pr_ot_rate_per_hour: Number((row as any).pr_ot_rate_per_hour) || 0,
        pr_is_active: Number(row.pr_is_active) === 1
    };
}

/**
 * Get all employees with their active salary structures for export report
 */
export async function getSalaryStructureReport(options: {
    companyId?: string,
    departmentId?: string,
    subcategoryId?: string
} = {}): Promise<any[]> {
    try {
        let query = `
            SELECT 
                e.pr_employee_id, e.pr_employee_code, e.pr_first_name, e.pr_middle_name, e.pr_last_name,
                dept.pr_department_name, desig.pr_designation_name,
                ss.*,
                comp.pr_esi_limit, comp.pr_esi_employer_percent
            FROM pr_employee_master e
            LEFT JOIN pr_department_master dept ON e.pr_department_id = dept.pr_department_id
            LEFT JOIN pr_designation_master desig ON e.pr_designation_id = desig.pr_designation_id
            LEFT JOIN pr_salary_structure ss ON ${sqlEmployeeJoinOn('ss', 'e', { preference: 'business_first' })} AND ss.pr_is_active = 1
            LEFT JOIN pr_company_master comp ON e.pr_company_id = comp.pr_company_id
            WHERE (e.pr_is_active = 1 OR e.pr_is_active IS NULL)
        `;
        const params: any[] = [];

        if (options.companyId) {
            query += ' AND e.pr_company_id = ?';
            params.push(options.companyId);
        }
        if (options.departmentId) {
            if (options.departmentId === 'UNASSIGNED') {
                query += ' AND (e.pr_department_id IS NULL OR e.pr_department_id = 0)';
            } else {
                query += ' AND e.pr_department_id = ?';
                params.push(options.departmentId);
            }
        }
        if (options.subcategoryId) {
            query += ' AND e.pr_subcategory_id = ?';
            params.push(options.subcategoryId);
        }

        query += ' ORDER BY CAST(e.pr_employee_id AS UNSIGNED) ASC, e.pr_employee_id ASC, e.id ASC';

        const [rows] = await pool.query<RowDataPacket[]>(query, params);
        return rows;
    } catch (error) {
        console.error('Error fetching salary structure report:', error);
        throw error;
    }
}
