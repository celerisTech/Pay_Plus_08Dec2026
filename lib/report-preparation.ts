import 'server-only';
import { RowDataPacket } from 'mysql2/promise';
import pool from '@/lib/db';
import { syncPastSavedPayrollLocks } from '@/lib/salary-preparation';
import { formatEmployeeName } from '@/lib/utils/employeeFilter';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';

export type ReportPreparationState = 'NOT_CALCULATED' | 'PARTIAL' | 'COMPLETED';

export interface EligibleReportEmployee {
    emp_db_id: number;
    pr_employee_id: string | number;
    pr_employee_code: string;
    employee_name: string;
    pr_first_name: string;
    pr_middle_name: string | null;
    pr_last_name: string;
    pr_department_id: number | null;
    pr_department_name: string;
    pr_designation_name: string;
    pr_pf_uan_number: string;
    pr_pf_number: string;
    pr_esi_number: string;
    pr_pan_number: string;
}

export interface QueryableConn {
    query<T = RowDataPacket[]>(sql: string, params?: unknown[]): Promise<[T, unknown]>;
}

/**
 * Ensures pr_salary_preparation table exists and any past saved pr_payroll records
 * are locked into pr_salary_preparation before report queries run.
 */
export async function prepareReportContext(companyId?: number | null): Promise<void> {
    await syncPastSavedPayrollLocks(companyId);
}

/**
 * Fetches active, non-driver employees eligible for payroll (with an active salary structure)
 * scoped to optional companyId and departmentId, deduplicated by emp_db_id.
 */
export async function getEligibleReportEmployees(
    companyId?: number | null,
    departmentId?: number | null,
    conn: QueryableConn = pool
): Promise<EligibleReportEmployee[]> {
    let query = `
        SELECT
            e.id AS emp_db_id,
            e.pr_employee_id,
            e.pr_employee_code,
            e.pr_first_name,
            e.pr_middle_name,
            e.pr_last_name,
            e.pr_department_id,
            d.pr_department_name,
            des.pr_designation_name,
            e.pr_pan_number,
            eb.pr_pf_uan_number,
            eb.pr_pf_number,
            eb.pr_esi_number
        FROM pr_employee_master e
        LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
        LEFT JOIN pr_designation_master des ON e.pr_designation_id = des.pr_designation_id
        LEFT JOIN pr_employee_bank_details eb ON ${sqlEmployeeJoinOn('eb', 'e', { preference: 'pk_first' })}
        WHERE (e.pr_is_active = 1 OR e.pr_is_active IS NULL)
          AND (
              UPPER(COALESCE(e.pr_employment_status, '')) = 'ACTIVE'
              OR e.pr_employment_status IS NULL
              OR e.pr_employment_status = ''
          )
          AND (e.pr_employee_type != 'DRIVER' OR e.pr_employee_type IS NULL)
          AND EXISTS (
              SELECT 1
              FROM pr_salary_structure s
              WHERE (s.pr_employee_id = e.pr_employee_id OR s.pr_employee_id = e.id)
                AND s.pr_is_active = 1
          )
    `;
    const params: unknown[] = [];

    if (companyId) {
        query += ` AND e.pr_company_id = ?`;
        params.push(companyId);
    }
    if (departmentId) {
        query += ` AND e.pr_department_id = ?`;
        params.push(departmentId);
    }

    query += ` ORDER BY CASE WHEN e.pr_employee_id REGEXP '^[0-9]+$' THEN CAST(e.pr_employee_id AS UNSIGNED) ELSE 999999999 END ASC, e.pr_employee_id ASC, e.id ASC`;

    const [rows] = await conn.query<RowDataPacket[]>(query, params);
    const seen = new Set<number>();
    const result: EligibleReportEmployee[] = [];

    for (const r of rows || []) {
        const empDbId = Number(r.emp_db_id);
        if (!empDbId || seen.has(empDbId)) continue;
        seen.add(empDbId);
        result.push({
            emp_db_id: empDbId,
            pr_employee_id: r.pr_employee_id || empDbId,
            pr_employee_code: String(r.pr_employee_code || ''),
            employee_name: formatEmployeeName(r.pr_first_name, r.pr_middle_name, r.pr_last_name),
            pr_first_name: String(r.pr_first_name || ''),
            pr_middle_name: r.pr_middle_name ? String(r.pr_middle_name) : null,
            pr_last_name: String(r.pr_last_name || ''),
            pr_department_id: r.pr_department_id ? Number(r.pr_department_id) : null,
            pr_department_name: String(r.pr_department_name || 'No Department'),
            pr_designation_name: String(r.pr_designation_name || '-'),
            pr_pf_uan_number: String(r.pr_pf_uan_number || '').trim(),
            pr_pf_number: String(r.pr_pf_number || '').trim(),
            pr_esi_number: String(r.pr_esi_number || '').trim(),
            pr_pan_number: String(r.pr_pan_number || '').trim().toUpperCase(),
        });
    }

    return result;
}

export function resolveReportPreparationSummary(
    lockedEmpDbIds: Set<number>,
    eligibleEmployees: EligibleReportEmployee[]
): {
    preparationState: ReportPreparationState;
    lockedCount: number;
    remainingCount: number;
    totalEligibleCount: number;
    remainingEmployees: EligibleReportEmployee[];
} {
    if (lockedEmpDbIds.size === 0) {
        return {
            preparationState: 'NOT_CALCULATED',
            lockedCount: 0,
            remainingCount: eligibleEmployees.length,
            totalEligibleCount: eligibleEmployees.length,
            remainingEmployees: eligibleEmployees,
        };
    }

    const remainingEmployees = eligibleEmployees.filter((e) => !lockedEmpDbIds.has(e.emp_db_id));
    const totalEligibleCount = Math.max(eligibleEmployees.length, lockedEmpDbIds.size + remainingEmployees.length);
    const preparationState: ReportPreparationState =
        remainingEmployees.length > 0 ? 'PARTIAL' : 'COMPLETED';

    return {
        preparationState,
        lockedCount: lockedEmpDbIds.size,
        remainingCount: remainingEmployees.length,
        totalEligibleCount,
        remainingEmployees,
    };
}

/**
 * Deduplicates / resolves overlapping prepared rows for a single employee within a YYYY-MM month:
 * Monthly supersedes partial/range runs; otherwise keeps newest non-overlapping runs.
 */
export function selectAuthoritativePreparedRows(
    empRows: RowDataPacket[],
    payrollMonth: string
): RowDataPacket[] {
    const rowTimestamp = (row: RowDataPacket): number => {
        const t = row.prepared_at ? new Date(row.prepared_at).getTime() : 0;
        return Number.isFinite(t) ? t : 0;
    };

    const parseDateRange = (row: RowDataPacket): { from: string; to: string } | null => {
        if (row.period_start_str && row.period_end_str) {
            return { from: String(row.period_start_str), to: String(row.period_end_str) };
        }
        const m = String(row.payroll_month || '').match(/(\d{4}-\d{2}-\d{2})\s+to\s+(\d{4}-\d{2}-\d{2})/i);
        if (m) return { from: m[1], to: m[2] };
        return null;
    };

    const byLatest = [...empRows].sort((a, b) => {
        const timeDiff = rowTimestamp(b) - rowTimestamp(a);
        if (timeDiff !== 0) return timeDiff;
        return Number(b.id || 0) - Number(a.id || 0);
    });

    const monthlyRows = byLatest.filter(
        (r) =>
            String(r.payroll_month || '').trim() === payrollMonth ||
            String(r.salary_type || '').toUpperCase() === 'MONTHLY'
    );
    if (monthlyRows.length > 0) {
        return [monthlyRows[0]];
    }

    const kept: RowDataPacket[] = [];
    const keptMonths = new Set<string>();
    const keptRanges: Array<{ from: string; to: string }> = [];

    for (const row of byLatest) {
        const monthKey = String(row.payroll_month || '').trim();
        if (keptMonths.has(monthKey)) continue;

        const range = parseDateRange(row);
        if (range) {
            const overlaps = keptRanges.some((kr) => range.from <= kr.to && range.to >= kr.from);
            if (overlaps) continue;
            keptRanges.push(range);
        }

        keptMonths.add(monthKey);
        kept.push(row);
    }

    return kept;
}

