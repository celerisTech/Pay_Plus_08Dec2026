import { NextResponse } from 'next/server';
import {
    createDeduction,
    getDeductionsByEmployeeMonth,
    updateDeduction,
    deleteDeduction,
    getDeductionById,
    DeductionInput
} from '@/lib/db-deduction';
import { verifyAuth, checkPermission } from '../utils/auth';

export const dynamic = 'force-dynamic';

async function hasDeductionPermission(userOrId: any, action: 'view' | 'create' | 'edit' | 'delete') {
    for (const mod of ['PAYROLL', 'CALCULATE_PAYROLL', 'CALCULATE_WEEKLY']) {
        if (await checkPermission(userOrId, mod, action)) return true;
    }
    return false;
}

// GET - Fetch deductions for an employee and month
export async function GET(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = await hasDeductionPermission(user, 'view');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const employeeId = searchParams.get('employeeId');
        const payrollMonth = searchParams.get('payrollMonth');
        const deductionId = searchParams.get('deductionId');

        if (deductionId) {
            // Get specific deduction
            const deduction = await getDeductionById(parseInt(deductionId));
            if (!deduction) {
                return NextResponse.json({
                    success: false,
                    message: 'Deduction not found'
                }, { status: 404 });
            }
            return NextResponse.json({
                success: true,
                data: deduction
            });
        }

        if (!employeeId || !payrollMonth) {
            return NextResponse.json({
                success: false,
                message: 'Employee ID and payroll month are required'
            }, { status: 400 });
        }

        const deductions = await getDeductionsByEmployeeMonth(
            parseInt(employeeId),
            payrollMonth
        );

        const res = NextResponse.json({
            success: true,
            data: deductions
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error fetching deductions:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error fetching deductions'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

// POST - Create a new deduction
export async function POST(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = await hasDeductionPermission(user, 'create');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const body = await request.json();
        const { employeeId, payrollMonth, deductionAmount, deductionType, reason, createdBy } = body;

        if (!employeeId || !payrollMonth || deductionAmount === undefined) {
            return NextResponse.json({
                success: false,
                message: 'Employee ID, payroll month, and deduction amount are required'
            }, { status: 400 });
        }

        if (deductionAmount <= 0) {
            return NextResponse.json({
                success: false,
                message: 'Deduction amount must be greater than 0'
            }, { status: 400 });
        }

        // Ensure proper decimal precision - round to 2 decimal places
        const amount = Math.round(parseFloat(deductionAmount) * 100) / 100;

        const deductionData: DeductionInput = {
            employeeId: parseInt(employeeId),
            payrollMonth,
            deductionAmount: amount,
            deductionType,
            reason,
            createdBy: createdBy || (user.userId ? String(user.userId) : user.username)
        };

        const deductionId = await createDeduction(deductionData);

        const res = NextResponse.json({
            success: true,
            message: 'Deduction created successfully',
            data: { deductionId }
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error creating deduction:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error creating deduction'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

// PUT - Update a deduction
export async function PUT(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = await hasDeductionPermission(user, 'edit');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const body = await request.json();
        const { deductionId, deductionAmount, deductionType, reason, updatedBy } = body;

        if (!deductionId) {
            return NextResponse.json({
                success: false,
                message: 'Deduction ID is required'
            }, { status: 400 });
        }

        const updateData: Partial<DeductionInput> = {};
        if (deductionAmount !== undefined) updateData.deductionAmount = parseFloat(deductionAmount);
        if (deductionType !== undefined) updateData.deductionType = deductionType;
        if (reason !== undefined) updateData.reason = reason;

        const actualUpdatedBy = updatedBy || (user.userId ? String(user.userId) : user.username);
        const success = await updateDeduction(parseInt(deductionId), updateData, actualUpdatedBy);

        if (!success) {
            const res = NextResponse.json({
                success: false,
                message: 'Failed to update deduction'
            }, { status: 400 });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }

        const res = NextResponse.json({
            success: true,
            message: 'Deduction updated successfully'
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error updating deduction:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error updating deduction'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

// DELETE - Delete a deduction
export async function DELETE(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = await hasDeductionPermission(user, 'delete');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const deductionId = searchParams.get('deductionId');

        if (!deductionId) {
            return NextResponse.json({
                success: false,
                message: 'Deduction ID is required'
            }, { status: 400 });
        }

        const deletedBy = user.userId ? String(user.userId) : user.username;
        const success = await deleteDeduction(parseInt(deductionId), deletedBy);

        if (!success) {
            const res = NextResponse.json({
                success: false,
                message: 'Failed to delete deduction'
            }, { status: 400 });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }

        const res = NextResponse.json({
            success: true,
            message: 'Deduction deleted successfully'
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error deleting deduction:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error deleting deduction'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}
