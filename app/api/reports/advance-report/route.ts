import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket } from '@/lib/db';
import { verifyAuth, checkPermission } from '../../utils/auth';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';
import {
    getEligibleReportEmployees,
    prepareReportContext,
    resolveReportPreparationSummary,
} from '@/lib/report-preparation';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated || !user) {
        return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag =
        (await checkPermission(user.userId, 'REPORTS', 'view')) ||
        (await checkPermission(user.userId, 'ADVANCE_DEDUCTION', 'view')) ||
        (await checkPermission(user.userId, 'PAYROLL', 'view'));

    if (!hasPermissionFlag) {
        return NextResponse.json({ success: false, message: 'Permission Denied' }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const rawCompanyId = searchParams.get('companyId') || (user.companyId ? String(user.companyId) : '');
    const companyId = rawCompanyId && !isNaN(parseInt(rawCompanyId, 10)) ? parseInt(rawCompanyId, 10) : null;
    const rawDepartmentId = searchParams.get('departmentId') || '';
    const departmentId = rawDepartmentId && !isNaN(parseInt(rawDepartmentId, 10)) ? parseInt(rawDepartmentId, 10) : null;
    const monthParam = (searchParams.get('month') || '').trim().slice(0, 7);
    const targetMonth = /^\d{4}-\d{2}$/.test(monthParam) ? monthParam : null;

    await prepareReportContext(companyId);

    const connection = await pool.getConnection();
    try {
        const conditions: string[] = ['1=1'];
        const params: any[] = [];

        if (companyId) {
            conditions.push('e.pr_company_id = ?');
            params.push(companyId);
        }

        const roleUpper = (user.role || '').toUpperCase();
        let effectiveDepartmentId: number | null = departmentId;
        if (roleUpper === 'DEPT_USER' || roleUpper === 'DEPT_HEAD' || roleUpper === 'DEPARTMENT HEAD') {
            if (!user.departmentId) {
                conditions.push('1 = 0');
                effectiveDepartmentId = -1;
            } else {
                effectiveDepartmentId = Number(user.departmentId);
                conditions.push('e.pr_department_id = ?');
                params.push(effectiveDepartmentId);
            }
        } else if (departmentId) {
            conditions.push('e.pr_department_id = ?');
            params.push(departmentId);
        }

        const whereClause = conditions.join(' AND ');

        const prepConditions: string[] = ['sp.is_locked = 1'];
        const prepParams: unknown[] = [];
        if (companyId) {
            prepConditions.push('(e.pr_company_id = ? OR sp.pr_company_id = ?)');
            prepParams.push(companyId, companyId);
        }
        if (effectiveDepartmentId === -1) {
            prepConditions.push('1 = 0');
        } else if (effectiveDepartmentId) {
            prepConditions.push('e.pr_department_id = ?');
            prepParams.push(effectiveDepartmentId);
        }

        const [prepRows] = await connection.query<RowDataPacket[]>(
            `SELECT DISTINCT
                e.id AS emp_pk_id,
                LEFT(sp.payroll_month, 7) AS ym,
                DATE_FORMAT(sp.period_start_date, '%Y-%m') AS start_ym,
                DATE_FORMAT(sp.period_end_date, '%Y-%m') AS end_ym
             FROM pr_salary_preparation sp
             INNER JOIN pr_employee_master e
                ON ${sqlEmployeeJoinOn('sp', 'e', { column: 'employee_id', preference: 'business_first' })}
             WHERE ${prepConditions.join(' AND ')}`,
            prepParams
        );

        const lockedEmpMonthPairs = new Set<string>();
        const lockedEmpIdsForTargetMonth = new Set<number>();
        const lockedMonthsAll = new Set<string>();

        for (const r of prepRows || []) {
            const empPkId = Number(r.emp_pk_id);
            if (!empPkId) continue;
            const yms = new Set<string>();
            if (r.ym && /^\d{4}-\d{2}$/.test(String(r.ym))) yms.add(String(r.ym));
            if (r.start_ym && /^\d{4}-\d{2}$/.test(String(r.start_ym))) yms.add(String(r.start_ym));
            if (r.end_ym && /^\d{4}-\d{2}$/.test(String(r.end_ym))) yms.add(String(r.end_ym));
            for (const ym of yms) {
                lockedEmpMonthPairs.add(`${empPkId}|${ym}`);
                lockedMonthsAll.add(ym);
                if (targetMonth && ym === targetMonth) {
                    lockedEmpIdsForTargetMonth.add(empPkId);
                }
            }
        }

        const paymentsQuery = `
            SELECT
                ap.pr_advance_id,
                ap.pr_company_id,
                ap.pr_employee_id,
                ap.pr_amount,
                ap.pr_advance_type,
                ap.pr_date_given,
                DATE_FORMAT(ap.pr_date_given, '%Y-%m') AS tx_ym,
                ap.pr_description,
                ap.pr_no_of_deductions,
                ap.pr_status,
                ap.pr_created_by,
                ap.pr_created_at,
                e.id AS emp_pk_id,
                e.pr_employee_id AS pr_manual_employee_id,
                e.pr_first_name,
                e.pr_middle_name,
                e.pr_last_name,
                e.pr_department_id,
                e.pr_designation_id,
                d.pr_department_name
            FROM pr_advance_payments ap
            JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('ap', 'e', { preference: 'pk_first' })}
            LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
            WHERE ${whereClause}
            ORDER BY ap.pr_date_given DESC, ap.pr_created_at DESC
        `;

        const deductionsQuery = `
            SELECT
                ad.pr_deduction_id,
                ad.pr_company_id,
                ad.pr_employee_id,
                ad.pr_amount,
                ad.pr_advance_type,
                ad.pr_from_date,
                DATE_FORMAT(ad.pr_from_date, '%Y-%m') AS tx_ym,
                ad.pr_to_date,
                ad.pr_description,
                ad.pr_no_of_deductions,
                ad.pr_status,
                ad.pr_created_by,
                ad.pr_created_at,
                e.id AS emp_pk_id,
                e.pr_employee_id AS pr_manual_employee_id,
                e.pr_first_name,
                e.pr_middle_name,
                e.pr_last_name,
                e.pr_department_id,
                e.pr_designation_id,
                d.pr_department_name
            FROM pr_advance_deductions ad
            JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('ad', 'e', { preference: 'pk_first' })}
            LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
            WHERE ${whereClause}
            ORDER BY ad.pr_from_date DESC, ad.pr_created_at DESC
        `;

        const [rawPayments] = await connection.query<RowDataPacket[]>(paymentsQuery, params);
        const [rawDeductions] = await connection.query<RowDataPacket[]>(deductionsQuery, params);

        const payments = (rawPayments || []).filter((p) => {
            const empPk = Number(p.emp_pk_id);
            const ym = String(p.tx_ym || '');
            return Boolean(empPk && ym && lockedEmpMonthPairs.has(`${empPk}|${ym}`));
        });
        const deductions = (rawDeductions || []).filter((d) => {
            const empPk = Number(d.emp_pk_id);
            const ym = String(d.tx_ym || '');
            return Boolean(empPk && ym && lockedEmpMonthPairs.has(`${empPk}|${ym}`));
        });

        let preparationState: 'NOT_CALCULATED' | 'PARTIAL' | 'COMPLETED' =
            lockedMonthsAll.size > 0 ? 'COMPLETED' : 'NOT_CALCULATED';
        let lockedCount = 0;
        let remainingCount = 0;
        let totalEligibleCount = 0;
        let remainingEmployees: Array<{
            emp_db_id: number;
            pr_employee_id: string | number;
            employee_name: string;
            pr_department_id: number | null;
            pr_department_name: string;
        }> = [];
        let lockedEmployeeIds: number[] = [];

        if (targetMonth) {
            const eligibleEmployees =
                effectiveDepartmentId === -1
                    ? []
                    : await getEligibleReportEmployees(companyId, effectiveDepartmentId, connection);
            const prepSummary = resolveReportPreparationSummary(lockedEmpIdsForTargetMonth, eligibleEmployees);
            preparationState = prepSummary.preparationState;
            lockedCount = prepSummary.lockedCount;
            remainingCount = prepSummary.remainingCount;
            totalEligibleCount = prepSummary.totalEligibleCount;
            lockedEmployeeIds = Array.from(lockedEmpIdsForTargetMonth);
            if (prepSummary.preparationState === 'PARTIAL') {
                remainingEmployees = prepSummary.remainingEmployees.map((rem) => ({
                    emp_db_id: rem.emp_db_id,
                    pr_employee_id: rem.pr_employee_id,
                    employee_name: rem.employee_name,
                    pr_department_id: rem.pr_department_id,
                    pr_department_name: rem.pr_department_name,
                }));
            }
        }

        const res = NextResponse.json({
            success: true,
            data: {
                payments: targetMonth && preparationState === 'NOT_CALCULATED' ? [] : payments,
                deductions: targetMonth && preparationState === 'NOT_CALCULATED' ? [] : deductions,
                preparationState,
                lockedCount,
                remainingCount,
                totalEligibleCount,
                lockedEmployeeIds,
                remainingEmployees,
            },
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        return res;
    } catch (error: any) {
        console.error('Advance report fetch error:', error);
        return NextResponse.json({ success: false, message: error.message || 'Failed to load advance report' }, { status: 500 });
    } finally {
        connection.release();
    }
}
