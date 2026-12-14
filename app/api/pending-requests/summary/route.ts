import { NextResponse } from 'next/server';
import { verifyAuth } from '../../utils/auth';
import { executeQuery } from '../../utils/db';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
    try {
        const { authenticated, user } = verifyAuth(req);
        if (!authenticated || !user) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }

        const companyId = user.companyId || user.pr_company_id || null;
        const role = (user.role || user.pr_role || '').toUpperCase();
        const isSuperAdmin = role === 'OWNER' || role === 'SUPERADMIN' || role === 'MASTER' || user.userId === 1;
        const managerEmployeeId = user.employeeId || user.pr_employee_id || null;

        // 1. Pending Leave Requests (pr_status = 'PENDING')
        let leaveQuery = `
            SELECT COUNT(*) as count 
            FROM pr_leave_request lr
            LEFT JOIN pr_employee_master emp ON lr.pr_employee_id = emp.pr_employee_id
            WHERE lr.pr_status = 'PENDING'
        `;
        const leaveParams: any[] = [];
        if (!isSuperAdmin) {
            if (companyId) {
                leaveQuery += ` AND (lr.pr_company_id = ? OR lr.pr_company_id IS NULL)`;
                leaveParams.push(companyId);
            }
            if (managerEmployeeId) {
                leaveQuery += ` AND emp.pr_reporting_to = ?`;
                leaveParams.push(managerEmployeeId);
            }
        }
        // 2. Pending Password Change Requests (Users requested password update from mobile: pr_password_update_status = 'PENDING')
        let passwordQuery = `
            SELECT COUNT(*) as count
            FROM pr_users u
            LEFT JOIN pr_employee_master emp ON u.pr_employee_id = emp.pr_employee_id
            WHERE u.pr_password_update_status = 'PENDING'
        `;
        const passwordParams: any[] = [];
        if (!isSuperAdmin) {
            if (companyId) {
                passwordQuery += ` AND (u.pr_company_id = ? OR u.pr_company_id IS NULL)`;
                passwordParams.push(companyId);
            }
            if (managerEmployeeId) {
                passwordQuery += ` AND emp.pr_reporting_to = ?`;
                passwordParams.push(managerEmployeeId);
            }
        }

        // Independent counts: run in parallel
        const [leaveResult, passwordResult]: any[] = await Promise.all([
            executeQuery(leaveQuery, leaveParams),
            executeQuery(passwordQuery, passwordParams).catch((pwErr: any) => {
                console.warn('[pending-requests/summary] Password requests count skipped:', pwErr);
                return [];
            }),
        ]);
        const leaveRequests = Number(leaveResult?.[0]?.count || 0);
        const accountRequests = 0;
        const passwordRequests = Number(passwordResult?.[0]?.count || 0);

        const totalPending = leaveRequests + passwordRequests;

        const res = NextResponse.json({
            success: true,
            data: {
                leaveRequests,
                accountRequests,
                passwordRequests,
                totalPending
            }
        });

        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('[pending-requests/summary] Error fetching pending counts:', error);
        return NextResponse.json({
            success: false,
            message: 'Failed to fetch pending requests summary',
            error: error?.message || 'Server error'
        }, { status: 500 });
    }
}
