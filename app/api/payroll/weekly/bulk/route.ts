import { NextResponse } from 'next/server';
import { calculateWeeklyPayrollBulk } from '@/lib/db-payroll-range-bulk';
import { verifyAuth, checkPermission } from '../../../utils/auth';
import { validateCalendarDateRange } from '@/lib/utils/dateValidation';
import {
    assertEmployeesPeriodNotLockedAndRun,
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

    const hasPermissionFlag = (await checkPermission(user, 'CALCULATE_WEEKLY', 'create')) ||
        (await checkPermission(user, 'PAYROLL', 'create'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot process payroll' }, { status: 403 });
    }

    try {
        const body = await request.json();
        const {
            employeeIds,
            fromDate,
            toDate,
            save = true,
            includeOT = true,
            includeAdvanceGiven = true,
            includeAdvanceDeduction = true,
            includeData
        } = body;
        const createdBy = String(body.createdBy || user.userId || user.username || 'SYSTEM');

        if (!employeeIds || !Array.isArray(employeeIds) || employeeIds.length === 0) {
            return NextResponse.json({
                success: false,
                message: 'Employee IDs array is required'
            }, { status: 400 });
        }

        if (!fromDate || !toDate) {
            return NextResponse.json({
                success: false,
                message: 'fromDate and toDate are required'
            }, { status: 400 });
        }

        const dateCheck = validateCalendarDateRange(fromDate, toDate, 'From Date', 'To Date');
        if (!dateCheck.valid) {
            return NextResponse.json({
                success: false,
                message: dateCheck.message
            }, { status: 400 });
        }

        const numericIds = employeeIds.map((id: unknown) => Number(id)).filter((id: number) => Number.isInteger(id) && id > 0);
        const results = await assertEmployeesPeriodNotLockedAndRun(
            numericIds,
            'Weekly',
            fromDate,
            toDate,
            () => calculateWeeklyPayrollBulk({
                employeeIds,
                fromDate,
                toDate,
                save,
                createdBy,
                includeOT,
                includeAdvanceGiven,
                includeAdvanceDeduction,
                includeData: includeData !== undefined ? Boolean(includeData) : !save
            })
        );

        let autoLockedPastPeriod = false;
        if (save && results.processed > 0) {
            const failedSet = new Set<number>(
                Array.isArray(results.errors)
                    ? results.errors.map((e: { employeeId?: number | string }) => Number(e.employeeId)).filter((n) => Number.isInteger(n) && n > 0)
                    : []
            );
            const savedIds = numericIds.filter((id: number) => !failedSet.has(id));
            if (savedIds.length > 0) {
                const lockOutcome = await lockSavedEmployeesIfPastPeriod({
                    salaryType: 'Weekly',
                    periodStart: fromDate,
                    periodEnd: toDate,
                    employeeIds: savedIds,
                    userId: createdBy,
                });
                autoLockedPastPeriod = lockOutcome.isPastPeriod && lockOutcome.lockedCount > 0;
            }
        }

        const res = NextResponse.json({
            success: true,
            message: `Processed ${results.processed} weekly payrolls${results.failed > 0 ? `, ${results.failed} failed` : ''}`,
            data: results,
            autoLockedPastPeriod
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        return res;
    } catch (error: unknown) {
        if (error instanceof SalaryPeriodLockedError || error instanceof SalaryPeriodLockBusyError) {
            return NextResponse.json({
                success: false,
                message: error.message
            }, { status: 409 });
        }
        console.error('Error in Weekly Bulk Payroll API:', error);
        return NextResponse.json({
            success: false,
            message: error instanceof Error ? error.message : 'Error processing weekly bulk payroll'
        }, { status: 500 });
    }
}
