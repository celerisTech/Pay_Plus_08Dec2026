import { NextResponse } from 'next/server';
import { calculateDailyPayroll, saveDailyPayroll, dailyPayrollExists } from '@/lib/db-payroll-daily';
import { verifyAuth, checkPermission } from '../../utils/auth';
import { validateCalendarDateRange } from '@/lib/utils/dateValidation';
import { applyNetPayableRounding } from '@/lib/payroll-calculator';
import { getEmployeeCompanyId } from '@/lib/db-payroll';
import {
    assertPeriodNotLockedAndRun,
    lockSavedEmployeesIfPastPeriod,
    SalaryPeriodLockBusyError,
    SalaryPeriodLockedError
} from '@/lib/salary-preparation';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = (await checkPermission(user, 'CALCULATE_DAILY', 'create')) ||
        (await checkPermission(user, 'CALCULATE_PAYROLL', 'create')) ||
        (await checkPermission(user, 'PAYROLL', 'create'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot process daily payroll' }, { status: 403 });
    }

    try {
        const body = await request.json();
        const {
            employeeId,
            fromDate,
            toDate,
            customDailyRate,
            save = false,
            createdBy = user.username || 'SYSTEM',
            includeOT = true,
            includeAdvanceGiven = true,
            includeAdvanceDeduction = true,
            approvedOtAmount,
            approvedOtHours
        } = body;

        if (!employeeId || !fromDate) {
            return NextResponse.json({
                success: false,
                message: 'Employee ID and fromDate are required'
            }, { status: 400 });
        }

        const effectiveToDate = toDate || fromDate;

        const dateCheck = validateCalendarDateRange(fromDate, effectiveToDate, 'From Date', 'To Date');
        if (!dateCheck.valid) {
            return NextResponse.json({
                success: false,
                message: dateCheck.message
            }, { status: 400 });
        }

        const numericEmployeeId = parseInt(employeeId);
        const empCompanyId = await getEmployeeCompanyId(numericEmployeeId);
        const runDailyCalcAndSave = async () => {
        const payrollData = await calculateDailyPayroll(
            numericEmployeeId,
            fromDate,
            effectiveToDate,
            includeOT,
            includeAdvanceGiven,
            includeAdvanceDeduction,
            customDailyRate ? parseFloat(String(customDailyRate)) : undefined
        );

        if (!payrollData) {
            return NextResponse.json({
                success: false,
                message: 'Failed to calculate daily payroll'
            }, { status: 400 });
        }

        if (!includeOT) {
            const oldOt = payrollData.otAmount || 0;
            if (oldOt > 0) {
                payrollData.grossSalary = Math.round((payrollData.grossSalary - oldOt) * 100) / 100;
                payrollData.netSalary = applyNetPayableRounding(
                    Math.max(0, payrollData.grossSalary - payrollData.totalDeductions),
                    payrollData.netPayableRounding
                );
            }
            payrollData.otAmount = 0;
            payrollData.otHours = 0;
        } else if (approvedOtAmount !== undefined && approvedOtAmount !== null) {
            const newOtAmount = parseFloat(String(approvedOtAmount));
            if (!isNaN(newOtAmount)) {
                const oldOtAmount = payrollData.otAmount || 0;
                const diff = newOtAmount - oldOtAmount;
                payrollData.otAmount = Math.round(newOtAmount * 100) / 100;
                if (approvedOtHours !== undefined && approvedOtHours !== null) {
                    payrollData.otHours = parseFloat(String(approvedOtHours));
                }
                payrollData.grossSalary = Math.round((payrollData.grossSalary + diff) * 100) / 100;
                payrollData.netSalary = applyNetPayableRounding(
                    Math.max(0, payrollData.grossSalary - payrollData.totalDeductions),
                    payrollData.netPayableRounding
                );
            }
        }

        let payrollId = null;
        if (save) {
            try {
                payrollId = await saveDailyPayroll(payrollData, fromDate, effectiveToDate, createdBy);
            } catch (err: any) {
                console.error('Error saving daily payroll record:', err);
                return NextResponse.json({
                    success: false,
                    message: `Failed to save daily payroll: ${err.message}`
                }, { status: 500 });
            }
        }

        return NextResponse.json({
            success: true,
            data: payrollData,
            payrollId,
            message: save ? 'Daily payroll saved successfully' : 'Daily payroll calculated successfully'
        });
        };

        const resultPayload = empCompanyId
            ? await assertPeriodNotLockedAndRun(
                empCompanyId,
                'Daily',
                fromDate,
                effectiveToDate,
                runDailyCalcAndSave,
                [numericEmployeeId]
            )
            : await runDailyCalcAndSave();

        if (save && resultPayload.status === 200) {
            const bodyJson = await resultPayload.clone().json().catch(() => null);
            if (bodyJson?.success && bodyJson?.payrollId) {
                const lockOutcome = await lockSavedEmployeesIfPastPeriod({
                    salaryType: 'Daily',
                    periodStart: fromDate,
                    periodEnd: effectiveToDate,
                    employeeIds: [numericEmployeeId],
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
        console.error('API Error in Daily Payroll:', error);
        return NextResponse.json({
            success: false,
            message: error.message || 'Internal server error calculating daily payroll'
        }, { status: 500 });
    }
}

export async function GET(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const employeeId = searchParams.get('employeeId');
        const fromDate = searchParams.get('fromDate');

        if (!employeeId || !fromDate) {
            return NextResponse.json({ message: 'Employee ID and fromDate required' }, { status: 400 });
        }

        const toDate = searchParams.get('toDate') || fromDate;
        const exists = await dailyPayrollExists(parseInt(employeeId), fromDate, toDate);
        return NextResponse.json({ success: true, exists });
    } catch (error: any) {
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    }
}
