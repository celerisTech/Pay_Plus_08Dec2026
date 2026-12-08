import { NextResponse } from 'next/server';
import {
    createIncentive,
    getIncentivesByEmployeeMonth,
    updateIncentive,
    deleteIncentive,
    getIncentiveById,
    IncentiveInput
} from '@/lib/db-incentive';
import { verifyAuth, checkPermission } from '../utils/auth';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

async function hasIncentivePermission(userOrId: any, action: 'view' | 'create' | 'edit' | 'delete') {
    for (const mod of ['INCENTIVE', 'PAYROLL', 'CALCULATE_PAYROLL', 'CALCULATE_WEEKLY']) {
        if (await checkPermission(userOrId, mod, action)) return true;
    }
    return false;
}

// GET - Fetch incentives for an employee and month
export async function GET(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = await hasIncentivePermission(user, 'view');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const employeeId = searchParams.get('employeeId');
        const payrollMonth = searchParams.get('payrollMonth');
        const incentiveId = searchParams.get('incentiveId');

        if (incentiveId) {
            // Get specific incentive
            const incentive = await getIncentiveById(parseInt(incentiveId));
            if (!incentive) {
                return NextResponse.json({
                    success: false,
                    message: 'Incentive not found'
                }, { status: 404 });
            }
            return NextResponse.json({
                success: true,
                data: incentive
            });
        }

        if (!employeeId || !payrollMonth) {
            return NextResponse.json({
                success: false,
                message: 'Employee ID and payroll month are required'
            }, { status: 400 });
        }

        const incentives = await getIncentivesByEmployeeMonth(
            parseInt(employeeId),
            payrollMonth
        );

        const res = NextResponse.json({
            success: true,
            data: incentives
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
    } catch (error: any) {
        console.error('Error fetching incentives:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error fetching incentives'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
    }
}

// POST - Create a new incentive
export async function POST(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = await hasIncentivePermission(user, 'create');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const body = await request.json();
        const { employeeId, payrollMonth, incentiveAmount, incentiveType, reason, createdBy } = body;

        if (!employeeId || !payrollMonth || incentiveAmount === undefined) {
            return NextResponse.json({
                success: false,
                message: 'Employee ID, payroll month, and incentive amount are required'
            }, { status: 400 });
        }

        if (incentiveAmount <= 0) {
            return NextResponse.json({
                success: false,
                message: 'Incentive amount must be greater than 0'
            }, { status: 400 });
        }

        // Ensure proper decimal precision - round to 2 decimal places
        const amount = Math.round(parseFloat(incentiveAmount) * 100) / 100;

        const incentiveData: IncentiveInput = {
            employeeId: parseInt(employeeId),
            payrollMonth,
            incentiveAmount: amount,
            incentiveType,
            reason,
            createdBy
        };

        const incentiveId = await createIncentive(incentiveData);

        const res = NextResponse.json({
            success: true,
            message: 'Incentive created successfully',
            data: { incentiveId }
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
    } catch (error: any) {
        console.error('Error creating incentive:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error creating incentive'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
    }
}

// PUT - Update an incentive
export async function PUT(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = await hasIncentivePermission(user, 'edit');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const body = await request.json();
        const { incentiveId, incentiveAmount, incentiveType, reason, updatedBy } = body;

        if (!incentiveId) {
            return NextResponse.json({
                success: false,
                message: 'Incentive ID is required'
            }, { status: 400 });
        }

        const updateData: Partial<IncentiveInput> = {};
        if (incentiveAmount !== undefined) updateData.incentiveAmount = parseFloat(incentiveAmount);
        if (incentiveType !== undefined) updateData.incentiveType = incentiveType;
        if (reason !== undefined) updateData.reason = reason;

        const oldIncentive = await getIncentiveById(parseInt(incentiveId));
        const success = await updateIncentive(parseInt(incentiveId), updateData, updatedBy);

        if (success && oldIncentive) {
            const newIncentive = await getIncentiveById(parseInt(incentiveId));
            await logActivity(
                user.companyId || 1,
                'Incentive',
                'pr_incentive',
                incentiveId,
                'UPDATE',
                oldIncentive,
                newIncentive,
                user.userId,
                oldIncentive.pr_employee_id,
                'pr_incentive_activity_logs'
            );
        }

        if (!success) {
            const res = NextResponse.json({
                success: false,
                message: 'Failed to update incentive'
            }, { status: 400 });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
        }

        const res = NextResponse.json({
            success: true,
            message: 'Incentive updated successfully'
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
    } catch (error: any) {
        console.error('Error updating incentive:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error updating incentive'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
    }
}

// DELETE - Delete an incentive
export async function DELETE(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = await hasIncentivePermission(user, 'delete');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const incentiveId = searchParams.get('incentiveId');

        if (!incentiveId) {
            return NextResponse.json({
                success: false,
                message: 'Incentive ID is required'
            }, { status: 400 });
        }

        const oldIncentive = await getIncentiveById(parseInt(incentiveId));
        const success = await deleteIncentive(parseInt(incentiveId));

        if (success && oldIncentive) {
            await logActivity(
                user.companyId || 1,
                'Incentive',
                'pr_incentive',
                incentiveId,
                'DELETE',
                oldIncentive,
                null,
                user.userId,
                oldIncentive.pr_employee_id,
                'pr_incentive_activity_logs'
            );
        }

        if (!success) {
            const res = NextResponse.json({
                success: false,
                message: 'Failed to delete incentive'
            }, { status: 400 });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
        }

        const res = NextResponse.json({
            success: true,
            message: 'Incentive deleted successfully'
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
    } catch (error: any) {
        console.error('Error deleting incentive:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error deleting incentive'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
    }
}

