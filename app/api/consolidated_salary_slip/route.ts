import { NextRequest, NextResponse } from 'next/server';
import { getPayrollHistory } from '@/lib/db-payroll';
import { verifyAuth, checkPermission } from '../utils/auth';

export const dynamic = 'force-dynamic';

/**
 * GET /api/consolidated_salary_slip
 * Fetch all payroll records for a specific month
 */
export async function GET(request: NextRequest) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        const canView =
            (await checkPermission(user, 'CONSOLIDATED_SALARY_SLIP', 'view')) ||
            (await checkPermission(user, 'REPORTS', 'view')) ||
            (await checkPermission(user, 'PAYROLL', 'view'));
        if (!canView) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }
        const { searchParams } = new URL(request.url);
        const month = searchParams.get('month'); // Expecting format YYYY-MM
        const companyId = searchParams.get('companyId');
        const departmentId = searchParams.get('departmentId');
        const subcategoryId = searchParams.get('subcategoryId') || searchParams.get('subcategory_id');
        const designationId = searchParams.get('designationId') || searchParams.get('designation_id');

        if (!month) {
            return NextResponse.json({
                success: false,
                message: 'Month parameter (YYYY-MM) is required'
            }, { status: 400 });
        }

        const payrollRecords = await getPayrollHistory(
            undefined,
            month,
            companyId ? parseInt(companyId) : undefined,
            departmentId ? parseInt(departmentId) : undefined,
            subcategoryId ? parseInt(subcategoryId) : undefined,
            designationId ? parseInt(designationId) : undefined
        );

        return NextResponse.json({
            success: true,
            data: payrollRecords
        });
    } catch (error: any) {
        console.error('Error fetching consolidated payroll:', error);
        return NextResponse.json({
            success: false,
            message: error.message || 'Error fetching consolidated payroll data'
        }, { status: 500 });
    }
}
