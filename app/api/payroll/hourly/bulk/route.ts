import { NextResponse } from 'next/server';
import { calculateHourlyPayrollBulk } from '@/lib/db-payroll-range-bulk';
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

    const hasPermissionFlag = (await checkPermission(user, 'CALCULATE_HOURLY', 'create')) ||
        (await checkPermission(user, 'CALCULATE_PAYROLL', 'create')) ||
        (await checkPermission(user, 'PAYROLL', 'create'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot process hourly payroll' }, { status: 403 });
    }

    try {
        const body = await request.json();
        const {
            employeeIds,
            fromDate,
            toDate,
            customHourlyRate,
            otMultiplier = 1.0,
            save = true,
            includeOT = true,
            includeAdvanceGiven = true,
            includeAdvanceDeduction = true,
            includeData
        } = body;
        const createdBy = String(body.createdBy || user.username || user.userId || 'SYSTEM');

        if (!employeeIds || !Array.isArray(employeeIds) || employeeIds.length === 0) {
            return NextResponse.json({
                success: false,
                message: 'Employee IDs array is required'
            }, { status: 400 });
        }

        if (!fromDate) {
            return NextResponse.json({
                success: false,
                message: 'fromDate is required'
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

        const numericIds = employeeIds.map((id: unknown) => Number(id)).filter((id: number) => Number.isInteger(id) && id > 0);
        const results = await assertEmployeesPeriodNotLockedAndRun(
            numericIds,
            'Hourly',
            fromDate,
            effectiveToDate,
            () => calculateHourlyPayrollBulk({
                employeeIds,
                fromDate,
                toDate: effectiveToDate,
                save,
                createdBy,
                includeOT,
                includeAdvanceGiven,
                includeAdvanceDeduction,
                customRate: customHourlyRate ? parseFloat(String(customHourlyRate)) : undefined,
                otMultiplier: parseFloat(String(otMultiplier)) || 1.0,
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
                    salaryType: 'Hourly',
                    periodStart: fromDate,
                    periodEnd: effectiveToDate,
                    employeeIds: savedIds,
                    userId: createdBy,
                });
                autoLockedPastPeriod = lockOutcome.isPastPeriod && lockOutcome.lockedCount > 0;
            }
        }

        const res = NextResponse.json({
            success: true,
            message: `Processed ${results.processed} hourly payrolls${results.failed > 0 ? `, ${results.failed} failed` : ''}`,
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
        console.error('Error in Hourly Bulk Payroll API:', error);
        return NextResponse.json({
            success: false,
            message: error instanceof Error ? error.message : 'Internal server error calculating hourly bulk payroll'
        }, { status: 500 });
    }
}
