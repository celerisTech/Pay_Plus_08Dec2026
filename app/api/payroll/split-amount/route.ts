import { NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader } from '@/lib/db';
import {
    assertEmployeesPeriodNotLockedAndRun,
    parsePayrollMonthToPeriod,
    SalaryPeriodLockBusyError,
    SalaryPeriodLockedError
} from '@/lib/salary-preparation';
import { verifyAuth, checkPermission } from '../../utils/auth';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';
import { resolveChangedByName } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

/**
 * GET /api/payroll/split-amount
 * Get active employees with split amounts for active salary structures and processed payrolls.
 */
export async function GET(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = (await checkPermission(user.userId, 'SPLIT_AMOUNT', 'view')) ||
        (await checkPermission(user.userId, 'PAYROLL', 'view'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot view split amount data' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const month = searchParams.get('month') || new Date().toISOString().slice(0, 7); // Default to current YYYY-MM
        const companyId = searchParams.get('companyId');
        const departmentId = searchParams.get('departmentId');
        const subDepartmentId = searchParams.get('subDepartmentId');

        let query = `
            SELECT 
                e.id, 
                e.pr_employee_id,
                e.pr_employee_code, 
                e.pr_first_name, 
                e.pr_middle_name, 
                e.pr_last_name,
                d.pr_department_name,
                sub.pr_subcategory_name,
                des.pr_designation_name,
                ss.pr_salary_structure_id,
                0 AS base_split_amount,
                0 AS base_split_amount_1,
                0 AS base_split_amount_2,
                COALESCE(p.pr_split_amount, 0) AS payroll_split_amount,
                COALESCE(p.pr_split_amount_1, 0) AS payroll_split_amount_1,
                COALESCE(p.pr_split_amount_2, 0) AS payroll_split_amount_2,
                p.pr_payroll_id,
                COALESCE(p.pr_net_salary, 0) AS pr_net_salary,
                p.pr_payroll_status,
                COALESCE(hist.pr_split_1_percent, 0) AS pr_split_1_percent,
                COALESCE(hist.pr_split_2_percent, 0) AS pr_split_2_percent
            FROM pr_employee_master e
            LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
            LEFT JOIN pr_department_subcategory_master sub ON e.pr_subcategory_id = sub.pr_subcategory_id
            LEFT JOIN pr_designation_master des ON e.pr_designation_id = des.pr_designation_id
            LEFT JOIN pr_salary_structure ss ON ${sqlEmployeeJoinOn('ss', 'e', { preference: 'pk_first' })} AND ss.pr_is_active = 1
            LEFT JOIN pr_payroll p ON ${sqlEmployeeJoinOn('p', 'e', { preference: 'pk_first' })} AND p.pr_payroll_month = ?
            LEFT JOIN (
                SELECT h1.pr_employee_id, h1.pr_split_1_percent, h1.pr_split_2_percent
                FROM payroll_split_history h1
                INNER JOIN (
                    SELECT pr_employee_id, MAX(id) as max_id
                    FROM payroll_split_history
                    ${companyId ? 'WHERE pr_employee_id IN (SELECT id FROM pr_employee_master WHERE pr_company_id = ? AND pr_is_active = 1)' : ''}
                    GROUP BY pr_employee_id
                ) h2 ON h1.id = h2.max_id
            ) hist ON e.id = hist.pr_employee_id
            WHERE e.pr_is_active = 1 AND e.pr_employment_status = 'ACTIVE' AND e.pr_employee_type != 'DRIVER'
        `;

        const params: any[] = companyId ? [month, companyId] : [month];

        if (companyId) {
            query += ` AND e.pr_company_id = ?`;
            params.push(companyId);
        }

        if (departmentId) {
            query += ` AND e.pr_department_id = ?`;
            params.push(departmentId);
        }

        if (subDepartmentId) {
            query += ` AND e.pr_subcategory_id = ?`;
            params.push(subDepartmentId);
        }

        query += ` ORDER BY e.pr_employee_code ASC`;

        const [rows] = await pool.query<RowDataPacket[]>(query, params);

        return NextResponse.json({
            success: true,
            data: rows.map(row => ({
                ...row,
                id: Number(row.id),
                base_split_amount: parseFloat(row.base_split_amount) || 0,
                base_split_amount_1: parseFloat(row.base_split_amount_1) || 0,
                base_split_amount_2: parseFloat(row.base_split_amount_2) || 0,
                payroll_split_amount: parseFloat(row.payroll_split_amount) || 0,
                payroll_split_amount_1: parseFloat(row.payroll_split_amount_1) || 0,
                payroll_split_amount_2: parseFloat(row.payroll_split_amount_2) || 0,
                pr_net_salary: parseFloat(row.pr_net_salary) || 0,
                pr_split_1_percent: parseFloat(row.pr_split_1_percent) || 0,
                pr_split_2_percent: parseFloat(row.pr_split_2_percent) || 0
            }))
        });
    } catch (error: any) {
        console.error('Error fetching split amounts:', error);
        return NextResponse.json({
            success: false,
            message: error.message || 'Error fetching split amount data'
        }, { status: 500 });
    }
}

/**
 * POST /api/payroll/split-amount
 * Update split amount on active structure and/or processed payroll records.
 */
export async function POST(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = (await checkPermission(user.userId, 'SPLIT_AMOUNT', 'create')) ||
        (await checkPermission(user.userId, 'SPLIT_AMOUNT', 'edit')) ||
        (await checkPermission(user.userId, 'PAYROLL', 'create'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot edit split amount data' }, { status: 403 });
    }

    try {
        const body = await request.json();
        const {
            splits, // Array of splits for bulk/batch update
            employeeId, // Fallback for single update
            splitAmount,
            splitAmount1,
            splitAmount2,
            splitPercent1 = 0,
            splitPercent2 = 0,
            month,
            updateSalaryStructure = true,
            updatePayroll = true
        } = body;

        let itemsToUpdate: any[] = [];

        if (Array.isArray(splits)) {
            itemsToUpdate = splits;
        } else {
            if (employeeId === undefined || splitAmount === undefined) {
                return NextResponse.json({
                    success: false,
                    message: 'Employee ID and Split Amount are required'
                }, { status: 400 });
            }
            itemsToUpdate = [{
                employeeId,
                splitAmount,
                splitAmount1,
                splitAmount2,
                splitPercent1,
                splitPercent2
            }];
        }

        const runSplitUpdate = async () => {
        const connection = await pool.getConnection();

        try {
            await connection.beginTransaction();

            for (const item of itemsToUpdate) {
                const {
                    employeeId: empId,
                    splitAmount: sAmt,
                    splitAmount1: sAmt1,
                    splitAmount2: sAmt2,
                    splitPercent1: sPct1 = 0,
                    splitPercent2: sPct2 = 0
                } = item;
                const numericSplitAmount = parseFloat(sAmt) || 0;
                const numericSplitAmount1 = sAmt1 !== undefined ? (parseFloat(sAmt1) || 0) : numericSplitAmount;
                const numericSplitAmount2 = parseFloat(sAmt2) || 0;
                const numericSplitPercent1 = parseFloat(sPct1) || 0;
                const numericSplitPercent2 = parseFloat(sPct2) || 0;

                if (updateSalaryStructure) {
                    // Do not save split values in pr_salary_structure table
                }

                if (updatePayroll && month) {
                    await connection.query(
                        `UPDATE pr_payroll 
                         SET pr_split_amount = ?, pr_split_amount_1 = ?, pr_split_amount_2 = ?
                         WHERE pr_employee_id = ? AND pr_payroll_month = ?`,
                        [numericSplitAmount, numericSplitAmount1, numericSplitAmount2, empId, month]
                    );
                }

                // Fetch net salary from pr_payroll or pr_salary_structure for history logging
                let netSalary = 0;
                if (month) {
                    const [payRows]: any = await connection.query(
                        `SELECT pr_net_salary FROM pr_payroll WHERE pr_employee_id = ? AND pr_payroll_month = ?`,
                        [empId, month]
                    );
                    if (payRows.length > 0) {
                        netSalary = parseFloat(payRows[0].pr_net_salary) || 0;
                    }
                }
                if (netSalary === 0) {
                    const [salRows]: any = await connection.query(
                        `SELECT pr_ctc_monthly FROM pr_salary_structure WHERE pr_employee_id = ? AND pr_is_active = 1`,
                        [empId]
                    );
                    if (salRows.length > 0) {
                        netSalary = parseFloat(salRows[0].pr_ctc_monthly) || 0;
                    }
                }

                const targetMonth = month || new Date().toISOString().slice(0, 7);

                // Check if history already exists for this month and employee
                const [existingHistory]: any = await connection.query(
                    `SELECT id FROM payroll_split_history WHERE pr_employee_id = ? AND pr_payroll_month = ?`,
                    [empId, targetMonth]
                );

                let historyId;
                let actionType = 'UPDATE';

                if (existingHistory.length > 0) {
                    historyId = existingHistory[0].id;
                    await connection.query(
                        `UPDATE payroll_split_history SET
                            pr_split_1_amount = ?, 
                            pr_split_2_amount = ?, 
                            pr_split_1_percent = ?, 
                            pr_split_2_percent = ?, 
                            pr_split_amount = ?,
                            pr_remaining_amount = ?,
                            pr_net_salary = ?, 
                            changed_by = ?,
                            changed_at = CURRENT_TIMESTAMP
                        WHERE id = ?`,
                        [
                            numericSplitAmount1,
                            numericSplitAmount2,
                            numericSplitPercent1,
                            numericSplitPercent2,
                            numericSplitAmount,
                            Math.max(0, netSalary - numericSplitAmount),
                            netSalary,
                            user.username || 'System',
                            historyId
                        ]
                    );
                } else {
                    const [historyResult]: any = await connection.query(
                        `INSERT INTO payroll_split_history (
                            pr_employee_id, 
                            pr_payroll_month, 
                            pr_split_1_amount, 
                            pr_split_2_amount, 
                            pr_split_1_percent, 
                            pr_split_2_percent, 
                            pr_split_amount,
                            pr_remaining_amount,
                            pr_net_salary, 
                            changed_by
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                        [
                            empId,
                            targetMonth,
                            numericSplitAmount1,
                            numericSplitAmount2,
                            numericSplitPercent1,
                            numericSplitPercent2,
                            numericSplitAmount,
                            Math.max(0, netSalary - numericSplitAmount),
                            netSalary,
                            user.username || 'System'
                        ]
                    );
                    historyId = historyResult.insertId;
                    actionType = 'INSERT';
                }

                // Log into pr_payroll_split_activity_logs for both INSERT and UPDATE
                const [empCompanyRows]: any = await connection.query(`SELECT pr_company_id FROM pr_employee_master WHERE id = ?`, [empId]);
                const pr_company_id = empCompanyRows.length > 0 ? empCompanyRows[0].pr_company_id : 0;

                await connection.query(
                    `INSERT INTO pr_payroll_split_activity_logs
                   (pr_company_id, pr_employee_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [
                        pr_company_id,
                        empId,
                        'Payroll Split',
                        'payroll_split_history',
                        historyId,
                        actionType,
                        null,
                        JSON.stringify({
                            pr_payroll_month: targetMonth,
                            pr_split_1_amount: numericSplitAmount1,
                            pr_split_2_amount: numericSplitAmount2,
                            pr_split_amount: numericSplitAmount
                        }),
                        (await resolveChangedByName(user.username || user.userId)) || 'System'
                    ]
                );
            }

            await connection.commit();
        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }
        };

        const parsedPeriod = updatePayroll && month ? parsePayrollMonthToPeriod(String(month)) : null;
        if (parsedPeriod) {
            const empIds = itemsToUpdate.map((i: any) => Number(i.employeeId)).filter((id: number) => Number.isInteger(id) && id > 0);
            try {
                await assertEmployeesPeriodNotLockedAndRun(
                    empIds,
                    parsedPeriod.salaryType,
                    parsedPeriod.periodStart,
                    parsedPeriod.periodEnd,
                    runSplitUpdate
                );
            } catch (lockErr: any) {
                if (lockErr instanceof SalaryPeriodLockedError || lockErr instanceof SalaryPeriodLockBusyError) {
                    return NextResponse.json({ success: false, message: lockErr.message }, { status: 409 });
                }
                throw lockErr;
            }
        } else {
            await runSplitUpdate();
        }

        return NextResponse.json({
            success: true,
            message: 'Split amounts updated successfully'
        });
    } catch (error: any) {
        console.error('Error saving split amount:', error);
        return NextResponse.json({
            success: false,
            message: error.message || 'Error saving split amount'
        }, { status: 500 });
    }
}