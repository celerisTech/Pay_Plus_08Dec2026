import { NextRequest, NextResponse } from 'next/server';
import { getPayrollDetails, getAttendanceSummary, getPaidLeaveDetails } from '@/lib/db-payroll';
import pool from '@/lib/db';
import { verifyAuth, checkPermission } from '../../utils/auth';

export const dynamic = 'force-dynamic';

/**
 * GET /api/payroll/details
 * Get detailed payroll information for an employee
 */
export async function GET(request: Request) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        const canView =
            (await checkPermission(user, 'PAYROLL', 'view')) ||
            (await checkPermission(user, 'CALCULATE_PAYROLL', 'view')) ||
            (await checkPermission(user, 'SALARY_CALCULATION', 'view')) ||
            (await checkPermission(user, 'CALCULATE_WEEKLY', 'view')) ||
            (await checkPermission(user, 'CALCULATE_DAILY', 'view')) ||
            (await checkPermission(user, 'CALCULATE_HOURLY', 'view')) ||
            (await checkPermission(user, 'CONSOLIDATED_SALARY_SLIP', 'view')) ||
            (await checkPermission(user, 'REPORTS', 'view'));
        const { searchParams } = new URL(request.url);
        const employeeId = searchParams.get('employeeId');
        const month = searchParams.get('month');
        const lockedOnlyParam = searchParams.get('lockedOnly');
        const isSelf = Boolean(user?.employeeId && employeeId && Number(user.employeeId) === Number(employeeId));
        if (!canView && !isSelf) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        if (!employeeId || !month) {
            const res = NextResponse.json({
                success: false,
                message: 'Employee ID and month are required'
            }, { status: 400 });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }

        const enforceLockedOnly = (!canView && isSelf) || lockedOnlyParam === '1' || lockedOnlyParam === 'true';
        if (enforceLockedOnly) {
            const [lockedRows]: any = await pool.query(
                `SELECT 1 FROM pr_salary_preparation WHERE pr_employee_id = ? AND pr_payroll_month = ? AND pr_is_locked = 1 LIMIT 1`,
                [parseInt(employeeId), month]
            );
            if (!lockedRows || lockedRows.length === 0) {
                return NextResponse.json(
                    { success: false, message: 'Payslip is not finalized and locked yet.' },
                    { status: 403 }
                );
            }
        }

        const details = await getPayrollDetails(parseInt(employeeId), month);

        if (!details) {
            return NextResponse.json({
                success: false,
                message: 'Payroll not found for this employee and month'
            }, { status: 404 });
        }
        


        const res = NextResponse.json({
            success: true,
            data: details
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error fetching payroll details:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error fetching payroll details'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

