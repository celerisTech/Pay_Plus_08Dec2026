import { NextResponse } from 'next/server';
import { getAttendanceSummaryWeekly, getPaidLeaveDetailsWeekly, getLeaveApplicationsWeekly } from '@/lib/db-payroll-weekly';
import { verifyAuth, checkPermission } from '../../utils/auth';

export const dynamic = 'force-dynamic';

/**
 * GET /api/payroll/weekly-attendance
 * Get attendance summary for weekly payroll calculation
 */
export async function GET(request: Request) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        const canView =
            (await checkPermission(user, 'CALCULATE_WEEKLY', 'view')) ||
            (await checkPermission(user, 'PAYROLL', 'view')) ||
            (await checkPermission(user, 'SALARY_CALCULATION', 'view'));
        if (!canView) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }
        const { searchParams } = new URL(request.url);
        const employeeId = searchParams.get('employeeId');
        const fromDate = searchParams.get('fromDate');
        const toDate = searchParams.get('toDate');

        if (!employeeId || !fromDate || !toDate) {
            return NextResponse.json({
                success: false,
                message: 'Employee ID, fromDate, and toDate are required'
            }, { status: 400 });
        }

        const [attendance, paidLeaveDetails, leaveApplications] = await Promise.all([
            getAttendanceSummaryWeekly(
                parseInt(employeeId),
                fromDate,
                toDate
            ),
            getPaidLeaveDetailsWeekly(
                parseInt(employeeId),
                fromDate,
                toDate
            ),
            getLeaveApplicationsWeekly(
                parseInt(employeeId),
                fromDate,
                toDate
            )
        ]);

        const res = NextResponse.json({
            success: true,
            data: {
                ...attendance,
                paidLeaveDetails,
                leaveApplications
            }
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error fetching weekly attendance summary:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error fetching attendance data'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}
