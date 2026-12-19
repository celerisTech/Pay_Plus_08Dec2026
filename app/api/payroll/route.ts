import { NextResponse } from 'next/server';
import {
    calculatePayroll,
    savePayroll,
    getPayrollHistory,
    getAttendanceSummary,
    deletePayroll,
    getEmployeeCompanyId
} from '@/lib/db-payroll';
import {
    assertPeriodNotLockedAndRun,
    getMonthPeriodBounds,
    lockSavedEmployeesIfPastPeriod,
    parsePayrollMonthToPeriod,
    SalaryPeriodLockBusyError,
    SalaryPeriodLockedError
} from '@/lib/salary-preparation';
import { verifyAuth, checkPermission } from '../utils/auth';
import { validateMonthlyPeriod } from '@/lib/utils/dateValidation';
import { applyNetPayableRounding } from '@/lib/payroll-calculator';
import pool from '@/lib/db';
import { syncSalaryPeriodsOTLedger } from '@/lib/db-ot-ledger';

export const dynamic = 'force-dynamic';

/**
 * GET /api/payroll
 * Get payroll history with optional filters
 */
export async function GET(request: Request) {
    // 🛡️ RBAC Check
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
 
    const { searchParams } = new URL(request.url);
    const employeeId = searchParams.get('employeeId');

    // Self-Service: Allow any employee to view their OWN payslip without needing company-wide PAYROLL view permission
    const isSelfService = Boolean(
        employeeId &&
        user?.employeeId &&
        String(employeeId) === String(user.employeeId)
    );
    const hasGlobalView = (await checkPermission(user, 'PAYROLL', 'view')) ||
        (await checkPermission(user, 'CALCULATE_PAYROLL', 'view'));

    if (!isSelfService && !hasGlobalView) {
        return NextResponse.json({ message: 'Permission Denied: Cannot view payroll data' }, { status: 403 });
    }

    try {
        let payrollMonth = searchParams.get('payrollMonth');
        const monthParam = searchParams.get('month');
        const yearParam = searchParams.get('year');
        const lockedOnlyParam = searchParams.get('lockedOnly');
        const enforceLockedOnly = (!hasGlobalView && isSelfService) || lockedOnlyParam === '1' || lockedOnlyParam === 'true';

        if (!payrollMonth && monthParam && yearParam) {
            payrollMonth = `${yearParam}-${String(monthParam).padStart(2, '0')}`;
        }

        const companyIdParam = searchParams.get('companyId') || searchParams.get('company_id') || request.headers.get('x-company-id') || (user?.companyId ? String(user.companyId) : undefined);

        let history = await getPayrollHistory(
            employeeId ? parseInt(employeeId) : undefined,
            payrollMonth || undefined,
            companyIdParam ? parseInt(companyIdParam) : undefined
        );

        if (enforceLockedOnly && Array.isArray(history) && history.length > 0) {
            try {
                const lockConds: string[] = ['is_locked = 1'];
                const lockParams: any[] = [];
                if (employeeId) {
                    lockConds.push('employee_id = ?');
                    lockParams.push(parseInt(employeeId));
                }
                if (payrollMonth) {
                    lockConds.push('payroll_month = ?');
                    lockParams.push(payrollMonth);
                }
                if (companyIdParam) {
                    lockConds.push('pr_company_id = ?');
                    lockParams.push(parseInt(companyIdParam));
                }
                const [lockedRows]: any = await pool.query(
                    `SELECT employee_id AS pr_employee_id, payroll_month AS pr_payroll_month, pr_payroll_id FROM pr_salary_preparation WHERE ${lockConds.join(' AND ')}`,
                    lockParams
                );
                const lockedKeys = new Set<string>();
                const lockedPayrollIds = new Set<number>();
                for (const lr of lockedRows || []) {
                    if (lr.pr_payroll_id) lockedPayrollIds.add(Number(lr.pr_payroll_id));
                    if (lr.pr_employee_id && lr.pr_payroll_month) {
                        lockedKeys.add(`${Number(lr.pr_employee_id)}_${String(lr.pr_payroll_month)}`);
                    }
                }
                history = history.filter((h: any) => {
                    const pid = Number(h.pr_payroll_id || 0);
                    const key = `${Number(h.pr_employee_id)}_${String(h.pr_payroll_month || '')}`;
                    return (pid > 0 && lockedPayrollIds.has(pid)) || lockedKeys.has(key);
                });
            } catch (lockErr) {
                console.warn('[GET /api/payroll] Failed to check pr_salary_preparation lock status:', lockErr);
                history = [];
            }
        }

        return NextResponse.json({
            success: true,
            data: history
        });
    } catch (error: any) {
        console.error('Error fetching payroll:', error);
        return NextResponse.json({
            success: false,
            message: error.message || 'Error fetching payroll data'
        }, { status: 500 });
    }
}

/**
 * POST /api/payroll
 * Calculate and save payroll for an employee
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
        const { employeeId, year, month, save = false, includeOT = true, includeAdvanceGiven = true, includeAdvanceDeduction = true, approvedOtAmount, approvedOtHours } = body;
        const createdBy = user.userId || user.username || 'SYSTEM';

        if (!employeeId || !year || !month) {
            return NextResponse.json({
                success: false,
                message: 'Employee ID, year, and month are required'
            }, { status: 400 });
        }

        const periodCheck = validateMonthlyPeriod(year, month);
        if (!periodCheck.valid) {
            return NextResponse.json({
                success: false,
                message: periodCheck.message
            }, { status: 400 });
        }

        // Safety guard: cannot calculate payroll for future months
        const now = new Date();
        const currentYear = now.getFullYear();
        const currentMonth = now.getMonth() + 1;
        const targetYear = parseInt(year);
        const targetMonth = parseInt(month);

        if (targetYear > currentYear || (targetYear === currentYear && targetMonth > currentMonth)) {
            return NextResponse.json({
                success: false,
                message: 'Cannot calculate payroll for future months. Future attendance is not available.'
            }, { status: 400 });
        }

        const numericEmpId = parseInt(employeeId);
        const empCompanyId = await getEmployeeCompanyId(numericEmpId);
        const bounds = getMonthPeriodBounds(targetYear, targetMonth);

        const runMonthlyCalcAndSave = async () => {
        // Calculate payroll
        const payrollData = await calculatePayroll(
            numericEmpId,
            targetYear,
            targetMonth,
            includeOT,
            includeAdvanceGiven,
            includeAdvanceDeduction
        );

        if (!payrollData) {
            return NextResponse.json({
                success: false,
                message: 'Failed to calculate payroll'
            }, { status: 400 });
        }

        const rawOtAmountForLedger = Number(payrollData.otAmount || 0);
        const rawOtHoursForLedger = Number(payrollData.otEligibleHours || payrollData.otHours || 0);

        // Apply approved OT override if provided and OT is included
        if (includeOT && approvedOtAmount !== undefined && approvedOtAmount !== null) {
            const newOtAmount = parseFloat(String(approvedOtAmount));
            if (!isNaN(newOtAmount)) {
                const oldOtAmount = payrollData.otAmount || 0;
                const diff = newOtAmount - oldOtAmount;
                payrollData.otAmount = Math.round(newOtAmount * 100) / 100;
                if (approvedOtHours !== undefined && approvedOtHours !== null) {
                    const newHours = parseFloat(String(approvedOtHours));
                    if (!isNaN(newHours)) {
                        payrollData.otEligibleHours = Math.round(newHours * 100) / 100;
                        payrollData.otHours = payrollData.otEligibleHours;
                    }
                }
                payrollData.grossSalary = Math.round((payrollData.grossSalary + diff) * 100) / 100;
                payrollData.netSalary = applyNetPayableRounding(
                    Math.max(0, payrollData.grossSalary - payrollData.totalDeductions),
                    payrollData.netPayableRounding
                );
                if (payrollData.remainingAmount !== undefined) {
                    payrollData.remainingAmount = Math.max(0, Math.round((payrollData.netSalary - (payrollData.splitAmount || 0)) * 100) / 100);
                }
            }
        } else if (!includeOT) {
            const oldOt = payrollData.otAmount || 0;
            payrollData.otAmount = 0;
            payrollData.otHours = 0;
            payrollData.otEligibleHours = 0;
            payrollData.otSystemAmount = 0;
            payrollData.otSystemHours = 0;
            payrollData.otRatePerHour = 0;
            if (oldOt > 0) {
                payrollData.grossSalary = Math.round((payrollData.grossSalary - oldOt) * 100) / 100;
                payrollData.netSalary = applyNetPayableRounding(
                    Math.max(0, payrollData.grossSalary - payrollData.totalDeductions),
                    payrollData.netPayableRounding
                );
                if (payrollData.remainingAmount !== undefined) {
                    payrollData.remainingAmount = Math.max(0, Math.round((payrollData.netSalary - (payrollData.splitAmount || 0)) * 100) / 100);
                }
            }
        }

        // Save to database if requested
        let payrollId = null;
        if (save) {
            try {
                let prevPaidOt = 0;
                try {
                    const [prevRows]: any = await pool.query(
                        'SELECT pr_ot_amount FROM pr_payroll WHERE pr_employee_id = ? AND pr_payroll_month = ? LIMIT 1',
                        [payrollData.employeeId, payrollData.payrollMonth]
                    );
                    prevPaidOt = Number(prevRows?.[0]?.pr_ot_amount || 0);
                } catch {}

                payrollId = await savePayroll(payrollData, createdBy);
                if (empCompanyId) {
                    try {
                        const monthStr = `${targetYear}-${String(targetMonth).padStart(2, '0')}`;
                        await syncSalaryPeriodsOTLedger([
                            {
                                companyId: empCompanyId,
                                rawEmployeeId: payrollData.employeeId,
                                payrollType: 'MONTHLY',
                                fromDate: bounds.periodStart,
                                toDate: bounds.periodEnd,
                                prevPaidAmount: prevPaidOt,
                                paidAmount: Number(payrollData.otAmount || 0),
                                earnedHoursInPeriod: rawOtHoursForLedger,
                                earnedAmountInPeriod: rawOtAmountForLedger,
                                knownFullMonthEarned: includeOT,
                                remarks: `Paid via Monthly Salary (${monthStr})`,
                            }
                        ]);
                    } catch (ledgerErr) {
                        console.error('Failed to sync OT payout ledger on payroll save:', ledgerErr);
                    }
                }
            } catch (error: any) {
                // Check if error is about duplicate payroll
                if (error.message && error.message.includes('already exists')) {
                    return NextResponse.json({
                        success: false,
                        message: `Payroll already exists for this employee for ${payrollData.payrollMonth}. Please update the existing record instead.`,
                        error: 'DUPLICATE_PAYROLL'
                    }, { status: 409 });
                }
                throw error;
            }
        }

        return NextResponse.json({
            success: true,
            message: save ? 'Payroll calculated and saved successfully' : 'Payroll calculated successfully',
            data: payrollData,
            payrollId
        });
        };

        const resultPayload = empCompanyId
            ? await assertPeriodNotLockedAndRun(
                empCompanyId,
                'Monthly',
                bounds.periodStart,
                bounds.periodEnd,
                runMonthlyCalcAndSave,
                [numericEmpId]
            )
            : await runMonthlyCalcAndSave();

        if (save && resultPayload.status === 200) {
            const bodyJson = await resultPayload.clone().json().catch(() => null);
            if (bodyJson?.success && bodyJson?.payrollId) {
                const lockOutcome = await lockSavedEmployeesIfPastPeriod({
                    salaryType: 'Monthly',
                    periodStart: bounds.periodStart,
                    periodEnd: bounds.periodEnd,
                    employeeIds: [numericEmpId],
                    userId: String(createdBy),
                });
                if (lockOutcome.isPastPeriod && lockOutcome.lockedCount > 0) {
                    return NextResponse.json({
                        ...bodyJson,
                        autoLockedPastPeriod: true,
                    });
                }
            }
        }
        return resultPayload;
    } catch (error: any) {
        if (error instanceof SalaryPeriodLockedError || error instanceof SalaryPeriodLockBusyError) {
            return NextResponse.json({
                success: false,
                message: error.message,
                error: 'PERIOD_LOCKED'
            }, { status: 409 });
        }
        console.error('Error calculating payroll:', error);
        const isValidationError = error.message && (
            error.message.includes('No active salary structure') || 
            error.message.includes('company not found')
        );
        return NextResponse.json({
            success: false,
            message: error.message || 'Error calculating payroll'
        }, { status: isValidationError ? 400 : 500 });
    }
}

/**
 * DELETE /api/payroll
 * Delete a payroll record 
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
        const { searchParams } = new URL(request.url);
        const employeeId = searchParams.get('employeeId');
        const payrollMonth = searchParams.get('payrollMonth');

        if (!employeeId || !payrollMonth) {
            return NextResponse.json({
                success: false,
                message: 'Employee ID and payroll month are required'
            }, { status: 400 });
        }

        const deletedBy = user.userId || user.username || 'SYSTEM';
        const parsedPeriod = parsePayrollMonthToPeriod(payrollMonth);
        const companyId = await getEmployeeCompanyId(parseInt(employeeId));
        const deleted = companyId && parsedPeriod
            ? await assertPeriodNotLockedAndRun(
                companyId,
                parsedPeriod.salaryType,
                parsedPeriod.periodStart,
                parsedPeriod.periodEnd,
                async () => deletePayroll(parseInt(employeeId), payrollMonth, deletedBy),
                [parseInt(employeeId)]
            )
            : await deletePayroll(parseInt(employeeId), payrollMonth, deletedBy);

        if (!deleted) {
            return NextResponse.json({
                success: false,
                message: 'Payroll record not found'
            }, { status: 404 });
        }

        const res = NextResponse.json({
            success: true,
            message: 'Payroll record deleted successfully'
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        if (error instanceof SalaryPeriodLockedError || error instanceof SalaryPeriodLockBusyError) {
            return NextResponse.json({
                success: false,
                message: error.message
            }, { status: 409 });
        }
        console.error('Error deleting payroll:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error deleting payroll'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}


