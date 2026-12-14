import { NextResponse } from 'next/server';
import { calculateWeeklyPayroll, saveWeeklyPayroll } from '@/lib/db-payroll-weekly';
import { verifyAuth, checkPermission } from '../../utils/auth';
import { validateCalendarDateRange } from '@/lib/utils/dateValidation';
import { applyNetPayableRounding } from '@/lib/payroll-calculator';
import { getEmployeeCompanyId } from '@/lib/db-payroll';
import pool from '@/lib/db';
import { syncSalaryPeriodsOTLedger } from '@/lib/db-ot-ledger';
import {
    assertPeriodNotLockedAndRun,
    lockSavedEmployeesIfPastPeriod,
    SalaryPeriodLockBusyError,
    SalaryPeriodLockedError
} from '@/lib/salary-preparation';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
    // 🛡️ RBAC Check
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
 
    const hasPermissionFlag = (await checkPermission(user, 'CALCULATE_WEEKLY', 'create')) ||
        (await checkPermission(user, 'PAYROLL', 'create'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot process payroll' }, { status: 403 });
    }

    try {
        const body = await request.json();
        const { employeeId, fromDate, toDate, save = false, createdBy = 'SYSTEM', includeOT = true, includeAdvanceGiven = true, includeAdvanceDeduction = true, approvedOtAmount, approvedOtHours } = body;

        if (!employeeId || !fromDate || !toDate) {
            return NextResponse.json({
                success: false,
                message: 'Employee ID, fromDate, and toDate are required'
            }, { status: 400 });
        }

        const dateCheck = validateCalendarDateRange(fromDate, toDate, 'From Date', 'To Date');
        if (!dateCheck.valid) {
            return NextResponse.json({
                success: false,
                message: dateCheck.message
            }, { status: 400 });
        }

        const numericEmpId = parseInt(employeeId);
        const empCompanyId = await getEmployeeCompanyId(numericEmpId);
        const runWeeklyCalcAndSave = async () => {
        // Calculate payroll
        const payrollData = await calculateWeeklyPayroll(
            numericEmpId,
            fromDate,
            toDate,
            includeOT,
            includeAdvanceGiven,
            includeAdvanceDeduction
        );

        if (!payrollData) {
            return NextResponse.json({
                success: false,
                message: 'Failed to calculate weekly payroll'
            }, { status: 400 });
        }

        const rawOtAmountForLedger = Number(payrollData.otAmount || 0);
        const rawOtHoursForLedger = Number(payrollData.otEligibleHours || payrollData.otHours || 0);

        // Enforce toggle preferences
        if (!includeOT) {
            const oldOtAmount = payrollData.otAmount || 0;
            if (oldOtAmount > 0) {
                payrollData.grossSalary = Math.round((payrollData.grossSalary - oldOtAmount) * 100) / 100;
                payrollData.netSalary = applyNetPayableRounding(
                    Math.max(0, payrollData.grossSalary - payrollData.totalDeductions),
                    payrollData.netPayableRounding
                );
                if (payrollData.remainingAmount !== undefined) {
                    payrollData.remainingAmount = Math.max(0, Math.round((payrollData.netSalary - (payrollData.splitAmount || 0)) * 100) / 100);
                }
            }
            payrollData.otAmount = 0;
            payrollData.otHours = 0;
            payrollData.otEligibleHours = 0;
            payrollData.otSystemHours = 0;
            payrollData.otSystemAmount = 0;
            payrollData.otRatePerHour = 0;
        } else if (approvedOtAmount !== undefined && approvedOtAmount !== null) {
            // Apply approved OT override only when OT is enabled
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
        }

        if (!includeAdvanceGiven) {
            const oldAdvGiven = payrollData.advancePaymentAmount || 0;
            if (oldAdvGiven > 0) {
                payrollData.grossSalary = Math.round((payrollData.grossSalary - oldAdvGiven) * 100) / 100;
                if (payrollData.fixedGrossSalary !== undefined) {
                    payrollData.fixedGrossSalary = Math.round((payrollData.fixedGrossSalary - oldAdvGiven) * 100) / 100;
                }
                payrollData.netSalary = applyNetPayableRounding(
                    Math.max(0, payrollData.grossSalary - payrollData.totalDeductions),
                    payrollData.netPayableRounding
                );
            }
            payrollData.advancePaymentAmount = 0;
        }

        if (!includeAdvanceDeduction) {
            const oldAdvDed = payrollData.advanceDeductionAmount || 0;
            if (oldAdvDed > 0) {
                payrollData.totalDeductions = Math.round((payrollData.totalDeductions - oldAdvDed) * 100) / 100;
                if (payrollData.displayTotalDeductions !== undefined) {
                    payrollData.displayTotalDeductions = Math.round((payrollData.displayTotalDeductions - oldAdvDed) * 100) / 100;
                }
                payrollData.netSalary = applyNetPayableRounding(
                    Math.max(0, payrollData.grossSalary - payrollData.totalDeductions),
                    payrollData.netPayableRounding
                );
            }
            payrollData.advanceDeductionAmount = 0;
        }

        let payrollId = null;
        if (save) {
            try {
                let prevPaidOt = 0;
                try {
                    const [prevRows]: any = await pool.query(
                        'SELECT pr_ot_amount FROM pr_payroll WHERE pr_employee_id = ? AND pr_payroll_month = ? LIMIT 1',
                        [payrollData.employeeId, `${fromDate} to ${toDate}`]
                    );
                    prevPaidOt = Number(prevRows?.[0]?.pr_ot_amount || 0);
                } catch {}

                payrollId = await saveWeeklyPayroll(payrollData, fromDate, toDate, createdBy);
                if (empCompanyId) {
                    try {
                        await syncSalaryPeriodsOTLedger([
                            {
                                companyId: empCompanyId,
                                rawEmployeeId: payrollData.employeeId,
                                payrollType: 'WEEKLY',
                                fromDate,
                                toDate,
                                prevPaidAmount: prevPaidOt,
                                paidAmount: Number(payrollData.otAmount || 0),
                                earnedHoursInPeriod: rawOtHoursForLedger,
                                earnedAmountInPeriod: rawOtAmountForLedger,
                                knownFullMonthEarned: false,
                                remarks: `Paid via Weekly Salary (${fromDate} to ${toDate})`,
                            }
                        ]);
                    } catch (ledgerErr) {
                        console.error('Failed to sync OT payout ledger on weekly payroll save:', ledgerErr);
                    }
                }
            } catch (error: any) {
                return NextResponse.json({
                    success: false,
                    message: error.message || 'Error saving payroll'
                }, { status: 500 });
            }
        }

        return NextResponse.json({
            success: true,
            message: save ? 'Weekly payroll calculated and saved successfully' : 'Weekly payroll calculated successfully',
            data: payrollData,
            payrollId
        });
        };

        const resultPayload = empCompanyId
            ? await assertPeriodNotLockedAndRun(
                empCompanyId,
                'Weekly',
                fromDate,
                toDate,
                runWeeklyCalcAndSave,
                [numericEmpId]
            )
            : await runWeeklyCalcAndSave();

        if (save && resultPayload.status === 200) {
            const bodyJson = await resultPayload.clone().json().catch(() => null);
            if (bodyJson?.success && bodyJson?.payrollId) {
                const lockOutcome = await lockSavedEmployeesIfPastPeriod({
                    salaryType: 'Weekly',
                    periodStart: fromDate,
                    periodEnd: toDate,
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
                message: error.message
            }, { status: 409 });
        }
        console.error('Error calculating weekly payroll:', error);
        return NextResponse.json({
            success: false,
            message: error.message || 'Error calculating weekly payroll'
        }, { status: 500 });
    }
}
