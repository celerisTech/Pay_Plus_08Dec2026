import { NextResponse } from 'next/server';
import { getAttendanceSummary, getPaidLeaveDetails, getLeaveApplications } from '@/lib/db-payroll';
import { verifyAuth, checkPermission } from '../../utils/auth';

export const dynamic = 'force-dynamic';

/**
 * GET /api/payroll/attendance
 * Get attendance summary for payroll calculation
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
            (await checkPermission(user, 'SALARY_CALCULATION', 'view'));
        if (!canView) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }
        const { searchParams } = new URL(request.url);
        const employeeId = searchParams.get('employeeId');
        const year = searchParams.get('year');
        const month = searchParams.get('month');

        if (!employeeId || !year || !month) {
            return NextResponse.json({
                success: false,
                message: 'Employee ID, year, and month are required'
            }, { status: 400 });
        }

        const [attendance, paidLeaveDetails, leaveApplications] = await Promise.all([
            getAttendanceSummary(
                parseInt(employeeId),
                parseInt(year),
                parseInt(month)
            ),
            getPaidLeaveDetails(
                parseInt(employeeId),
                parseInt(year),
                parseInt(month)
            ),
            getLeaveApplications(
                parseInt(employeeId),
                parseInt(year),
                parseInt(month)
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
        console.error('Error fetching attendance summary:', error);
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

