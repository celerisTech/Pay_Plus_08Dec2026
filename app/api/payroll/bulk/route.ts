import { NextResponse } from 'next/server';
import { calculatePayrollBulk } from '@/lib/db-payroll';
import { verifyAuth, checkPermission } from '../../utils/auth';
import { validateMonthlyPeriod } from '@/lib/utils/dateValidation';
import pool from '@/lib/db';
import { logActivityBatch, ActivityLogBatchItem } from '@/lib/activity-logger';
import { resolveCanonicalLedgerEmpInfoBatch, reverseOTPayout } from '@/lib/db-ot-ledger';
import {
    assertEmployeesPeriodNotLockedAndRun,
    getMonthPeriodBounds,
    lockSavedEmployeesIfPastPeriod,
    parsePayrollMonthToPeriod,
    SalaryPeriodLockBusyError,
    SalaryPeriodLockedError
} from '@/lib/salary-preparation';

export const dynamic = 'force-dynamic';

/**
 * POST /api/payroll/bulk
 * Calculate and save payroll for multiple employees in high-performance batch
 */
export async function POST(request: Request) {
    // 🛡️ RBAC Check
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = (await checkPermission(user, 'PAYROLL', 'create')) ||
        (await checkPermission(user, 'CALCULATE_PAYROLL', 'create'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot process payroll' }, { status: 403 });
    }

    try {
        const body = await request.json();
        const { employeeIds, year, month, save = true, includeOT = true, includeAdvanceGiven = true, includeAdvanceDeduction = true, includeData } = body;
        const createdBy = user.userId || user.username || 'SYSTEM';

        if (!employeeIds || !Array.isArray(employeeIds) || employeeIds.length === 0) {
            const res = NextResponse.json({
                success: false,
                message: 'Employee IDs array is required'
            }, { status: 400 });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            return res;
        }

        if (!year || !month) {
            const res = NextResponse.json({
                success: false,
                message: 'Year and month are required'
            }, { status: 400 });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            return res;
        }

        const periodCheck = validateMonthlyPeriod(year, month);
        if (!periodCheck.valid) {
            const res = NextResponse.json({
                success: false,
                message: periodCheck.message
            }, { status: 400 });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            return res;
        }

        // Safety guard: cannot calculate payroll for future months
        const now = new Date();
        const currentYear = now.getFullYear();
        const currentMonth = now.getMonth() + 1;
        const targetYear = parseInt(String(year), 10);
        const targetMonth = parseInt(String(month), 10);

        if (targetYear > currentYear || (targetYear === currentYear && targetMonth > currentMonth)) {
            const res = NextResponse.json({
                success: false,
                message: 'Cannot calculate payroll for future months. Future attendance is not available.'
            }, { status: 400 });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            return res;
        }

        // Run batch calculation & save (guarded by period lock when saving)
        const bounds = getMonthPeriodBounds(targetYear, targetMonth);
        const numericEmpIds = employeeIds.map((id: any) => Number(id)).filter((id: number) => Number.isInteger(id) && id > 0);
        const runBulk = () => calculatePayrollBulk({
            employeeIds,
            year: targetYear,
            month: targetMonth,
            save,
            createdBy,
            includeOT,
            includeAdvanceGiven,
            includeAdvanceDeduction,
            includeData: includeData !== undefined ? Boolean(includeData) : !save
        });
        const results = await assertEmployeesPeriodNotLockedAndRun(
            numericEmpIds,
            'Monthly',
            bounds.periodStart,
            bounds.periodEnd,
            runBulk
        );

        let autoLockedPastPeriod = false;
        if (save && results.processed > 0) {
            const failedSet = new Set<number>(
                Array.isArray(results.errors)
                    ? results.errors.map((e: { employeeId?: number | string }) => Number(e.employeeId)).filter((n) => Number.isInteger(n) && n > 0)
                    : []
            );
            const savedIds = numericEmpIds.filter((id: number) => !failedSet.has(id));
            if (savedIds.length > 0) {
                const lockOutcome = await lockSavedEmployeesIfPastPeriod({
                    salaryType: 'Monthly',
                    periodStart: bounds.periodStart,
                    periodEnd: bounds.periodEnd,
                    employeeIds: savedIds,
                    userId: String(createdBy),
                });
                autoLockedPastPeriod = lockOutcome.isPastPeriod && lockOutcome.lockedCount > 0;
            }
        }

        const res = NextResponse.json({
            success: true,
            message: `Processed ${results.processed} employees successfully${results.failed > 0 ? `, ${results.failed} failed` : ''}`,
            data: results,
            autoLockedPastPeriod
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        return res;
    } catch (error: any) {
        if (error instanceof SalaryPeriodLockedError || error instanceof SalaryPeriodLockBusyError) {
            const res = NextResponse.json({
                success: false,
                message: error.message
            }, { status: 409 });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            return res;
        }
        console.error('Error processing bulk payroll:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error processing bulk payroll'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        return res;
    }
}

/**
 * DELETE /api/payroll/bulk
 * Delete payroll records for multiple employees
 */
export async function DELETE(request: Request) {
    // 🛡️ RBAC Check
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = (await checkPermission(user, 'PAYROLL', 'delete')) ||
        (await checkPermission(user, 'CALCULATE_PAYROLL', 'delete'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot delete payroll records' }, { status: 403 });
    }

    try {
        const body = await request.json();
        const { employeeIds, month } = body;

        if (!employeeIds || !Array.isArray(employeeIds) || employeeIds.length === 0) {
            return NextResponse.json({
                success: false,
                message: 'Employee IDs array is required'
            }, { status: 400 });
        }

        if (!month) {
            return NextResponse.json({
                success: false,
                message: 'Payroll month is required'
            }, { status: 400 });
        }

        const validIds = employeeIds
            .map((id: any) => parseInt(String(id), 10))
            .filter((id: number) => !isNaN(id) && id > 0);

        if (validIds.length === 0) {
            return NextResponse.json({
                success: false,
                message: 'No valid employee IDs provided'
            }, { status: 400 });
        }

        // Snapshot rows to delete for activity logging
        const [oldPayrollRows]: any = await pool.query(
            'SELECT * FROM pr_payroll WHERE pr_employee_id IN (?) AND pr_payroll_month = ?',
            [validIds, month]
        ).catch(() => [[]]);

        // Batch delete from pr_payroll (guarded by period lock)
        const parsedPeriod = parsePayrollMonthToPeriod(month);
        const [delResult]: any = parsedPeriod
            ? await assertEmployeesPeriodNotLockedAndRun(
                validIds,
                parsedPeriod.salaryType,
                parsedPeriod.periodStart,
                parsedPeriod.periodEnd,
                () => pool.query(
                    'DELETE FROM pr_payroll WHERE pr_employee_id IN (?) AND pr_payroll_month = ?',
                    [validIds, month]
                )
            )
            : await pool.query(
                'DELETE FROM pr_payroll WHERE pr_employee_id IN (?) AND pr_payroll_month = ?',
                [validIds, month]
            );

        if (Array.isArray(oldPayrollRows) && oldPayrollRows.length > 0) {
            const actorId = user?.userId ? String(user.userId) : (user?.username || 'SYSTEM');
            const deleteLogs: ActivityLogBatchItem[] = oldPayrollRows.map((row: any) => ({
                companyId: row.pr_company_id ? Number(row.pr_company_id) : null,
                moduleName: 'Payroll',
                tableName: 'pr_payroll',
                recordId: row.pr_payroll_id || row.pr_employee_id,
                actionType: 'DELETE',
                oldData: row,
                newData: null,
                changedBy: actorId,
                employeeId: row.pr_employee_id ? Number(row.pr_employee_id) : null,
                logTableName: 'pr_payroll_activity_logs'
            }));
            await logActivityBatch(deleteLogs);
        }

        if (Array.isArray(oldPayrollRows) && oldPayrollRows.length > 0) {
            try {
                const rawIdsToResolve = oldPayrollRows
                    .filter((r: any) => Number(r.pr_ot_amount || 0) > 0 && r.pr_company_id && r.pr_employee_id)
                    .map((r: any) => Number(r.pr_employee_id));
                if (rawIdsToResolve.length > 0) {
                    const { rawToLedgerId } = await resolveCanonicalLedgerEmpInfoBatch(null, rawIdsToResolve);
                    for (const row of oldPayrollRows) {
                        const paidAmt = Number(row.pr_ot_amount || 0);
                        const cid = Number(row.pr_company_id || 0);
                        const rawEmpId = Number(row.pr_employee_id || 0);
                        if (paidAmt <= 0 || !cid || !rawEmpId) continue;
                        const ledgerEmpId = rawToLedgerId.get(rawEmpId) ?? rawEmpId;
                        const payoutMonth = (
                            parsedPeriod?.periodEnd ||
                            String(row.pr_to_date || row.pr_from_date || month)
                        ).slice(0, 7);
                        await reverseOTPayout({
                            companyId: cid,
                            employeeId: ledgerEmpId,
                            payoutMonth,
                            reverseAmount: paidAmt,
                            payoutChannel: 'salary_calculation',
                            changedBy: user?.username || user?.userId || 'SYSTEM',
                        });
                    }
                }
            } catch (ledgerErr) {
                console.error('Failed to reverse OT ledger in bulk delete:', ledgerErr);
            }
        }

        const res = NextResponse.json({
            success: true,
            message: `Deleted ${delResult.affectedRows || validIds.length} payroll records successfully`,
            data: {
                deleted: delResult.affectedRows || validIds.length,
                failed: 0,
                errors: []
            }
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        return res;
    } catch (error: any) {
        if (error instanceof SalaryPeriodLockedError || error instanceof SalaryPeriodLockBusyError) {
            const res = NextResponse.json({
                success: false,
                message: error.message
            }, { status: 409 });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            return res;
        }
        console.error('Error deleting bulk payroll:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error deleting bulk payroll'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        return res;
    }
}

