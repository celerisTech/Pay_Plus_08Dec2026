import 'server-only';
import { NextResponse } from 'next/server';
import {
    getShiftTransfers,
    createShiftTransfer,
    cancelShiftTransfer,
    checkOverlappingShiftTransfer,
} from '@/lib/db-shift-transfers';
import { verifyAuth, checkPermission } from '../utils/auth';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        if (!(await checkPermission(user, 'SHIFT_TRANSFER', 'view'))) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        const { searchParams } = new URL(request.url);
        const status = searchParams.get('status') || 'all';
        const data = await getShiftTransfers(status);

        return NextResponse.json({ success: true, data });
    } catch (error: any) {
        console.error('Error fetching shift transfers:', error);
        return NextResponse.json(
            { success: false, message: 'Error fetching shift transfers', error: error.message },
            { status: 500 }
        );
    }
}

export async function POST(request: Request) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        if (!(await checkPermission(user, 'SHIFT_TRANSFER', 'create'))) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        const body = await request.json();
        const {
            employeeId,
            fromShiftId,
            toShiftId,
            fromDate,
            toDate,
            replacedEmployeeId,
            reason,
        } = body;

        if (!employeeId || !fromShiftId || !toShiftId || !fromDate || !toDate) {
            return NextResponse.json(
                { success: false, message: 'Employee, From Shift, To Shift, From Date, and To Date are required' },
                { status: 400 }
            );
        }

        if (fromDate > toDate) {
            return NextResponse.json(
                { success: false, message: 'From Date cannot be after To Date' },
                { status: 400 }
            );
        }

        if (Number(fromShiftId) === Number(toShiftId)) {
            return NextResponse.json(
                { success: false, message: 'Target shift must be different from current shift' },
                { status: 400 }
            );
        }

        const hasOverlap = await checkOverlappingShiftTransfer(Number(employeeId), fromDate, toDate);
        if (hasOverlap) {
            return NextResponse.json(
                { success: false, message: 'Employee already has an active shift transfer in this date range' },
                { status: 409 }
            );
        }

        const transferId = await createShiftTransfer({
            employeeId: Number(employeeId),
            fromShiftId: Number(fromShiftId),
            toShiftId: Number(toShiftId),
            fromDate,
            toDate,
            replacedEmployeeId: replacedEmployeeId ? Number(replacedEmployeeId) : null,
            reason: reason || null,
            createdBy: user?.username || user?.email || null,
        });

        await logActivity({
            companyId: user?.companyId || 1,
            employeeId: Number(employeeId),
            moduleName: 'SHIFT_TRANSFER',
            tableName: 'pr_shift_transfer',
            recordId: String(transferId),
            actionType: 'INSERT',
            newData: { employeeId, fromShiftId, toShiftId, fromDate, toDate, replacedEmployeeId, reason },
            changedBy: user?.username || user?.email || 'system',
        }).catch(() => {});

        return NextResponse.json({
            success: true,
            message: 'Shift transfer assigned successfully',
            data: { pr_transfer_id: transferId },
        });
    } catch (error: any) {
        console.error('Error creating shift transfer:', error);
        return NextResponse.json(
            { success: false, message: 'Error creating shift transfer', error: error.message },
            { status: 500 }
        );
    }
}

export async function DELETE(request: Request) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        if (!(await checkPermission(user, 'SHIFT_TRANSFER', 'delete'))) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        const { searchParams } = new URL(request.url);
        const id = searchParams.get('id');
        if (!id) {
            return NextResponse.json({ success: false, message: 'Transfer ID is required' }, { status: 400 });
        }

        const cancelled = await cancelShiftTransfer(Number(id));
        if (!cancelled) {
            return NextResponse.json({ success: false, message: 'Shift transfer not found' }, { status: 404 });
        }

        await logActivity({
            companyId: user?.companyId || 1,
            moduleName: 'SHIFT_TRANSFER',
            tableName: 'pr_shift_transfer',
            recordId: String(id),
            actionType: 'UPDATE',
            newData: { pr_status: 'cancelled' },
            changedBy: user?.username || user?.email || 'system',
        }).catch(() => {});

        return NextResponse.json({ success: true, message: 'Shift transfer cancelled' });
    } catch (error: any) {
        console.error('Error cancelling shift transfer:', error);
        return NextResponse.json(
            { success: false, message: 'Error cancelling shift transfer', error: error.message },
            { status: 500 }
        );
    }
}

