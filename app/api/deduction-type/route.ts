import { NextResponse } from 'next/server';
import {
    getDeductionTypes,
    createDeductionType,
    updateDeductionType,
    deleteDeductionType,
    DeductionTypeInput
} from '@/lib/db-deduction-type';
import { verifyAuth, checkPermission } from '../utils/auth';
import pool, { RowDataPacket } from '@/lib/db';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

// GET - Fetch deduction types
export async function GET(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = await checkPermission(user, 'PAYROLL', 'view');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const companyId = searchParams.get('companyId');

        const deductionTypes = await getDeductionTypes(
            companyId ? parseInt(companyId) : undefined
        );

        const res = NextResponse.json({
            success: true,
            data: deductionTypes
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error fetching deduction types:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error fetching deduction types'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

// POST - Create a new deduction type
export async function POST(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = await checkPermission(user, 'PAYROLL', 'create');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const body = await request.json();
        const { companyId, deductionTypeCode, deductionTypeName, description, createdBy } = body;

        if (!deductionTypeCode || !deductionTypeName) {
            return NextResponse.json({
                success: false,
                message: 'Deduction type code and name are required'
            }, { status: 400 });
        }

        const deductionTypeData: DeductionTypeInput = {
            companyId: companyId ? parseInt(companyId) : null,
            deductionTypeCode,
            deductionTypeName,
            description,
            createdBy
        };

        const deductionTypeId = await createDeductionType(deductionTypeData);

        try {
            const [newRows] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_deduction_type_master WHERE pr_deduction_type_id = ?', [deductionTypeId]);
            await logActivity(
                deductionTypeData.companyId ?? (newRows[0]?.pr_company_id ? Number(newRows[0].pr_company_id) : null),
                'Deduction Type',
                'pr_deduction_type_master',
                deductionTypeId,
                'INSERT',
                null,
                newRows[0] || deductionTypeData,
                user?.userId ? String(user.userId) : (createdBy || user?.username || 'SYSTEM'),
                null,
                'pr_deduction_type_master_activity_logs'
            );
        } catch (logErr) {
            console.error('[ActivityLogger] Failed to log deduction type INSERT:', logErr);
        }

        const res = NextResponse.json({
            success: true,
            message: 'Deduction type created successfully',
            data: { deductionTypeId }
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error creating deduction type:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error creating deduction type'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

// PUT - Update a deduction type
export async function PUT(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        const res = NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
    const hasPermissionFlag = await checkPermission(user, 'PAYROLL', 'edit');
    if (!hasPermissionFlag) {
        const res = NextResponse.json({ message: 'Permission denied' }, { status: 403 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }

    try {
        const body = await request.json();
        const { deductionTypeId, deductionTypeName, description, updatedBy } = body;

        if (!deductionTypeId) {
            return NextResponse.json({
                success: false,
                message: 'Deduction type ID is required'
            }, { status: 400 });
        }

        const updateData: Partial<DeductionTypeInput> = {};
        if (deductionTypeName !== undefined) updateData.deductionTypeName = deductionTypeName;
        if (description !== undefined) updateData.description = description;

        const [oldRows] = await pool.query<RowDataPacket[]>(
            'SELECT * FROM pr_deduction_type_master WHERE pr_deduction_type_id = ?',
            [parseInt(deductionTypeId)]
        );

        const success = await updateDeductionType(parseInt(deductionTypeId), updateData, updatedBy);

        if (!success) {
            const res = NextResponse.json({
                success: false,
                message: 'Failed to update deduction type'
            }, { status: 400 });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }

        try {
            const [newRows] = await pool.query<RowDataPacket[]>(
                'SELECT * FROM pr_deduction_type_master WHERE pr_deduction_type_id = ?',
                [parseInt(deductionTypeId)]
            );
            if (oldRows.length > 0) {
                await logActivity(
                    oldRows[0].pr_company_id ? Number(oldRows[0].pr_company_id) : (user?.companyId ? Number(user.companyId) : null),
                    'Deduction Type',
                    'pr_deduction_type_master',
                    deductionTypeId,
                    'UPDATE',
                    oldRows[0],
                    newRows[0] || null,
                    user?.userId ? String(user.userId) : (updatedBy || user?.username || 'SYSTEM'),
                    null,
                    'pr_deduction_type_master_activity_logs'
                );
            }
        } catch {}

        const res = NextResponse.json({
            success: true,
            message: 'Deduction type updated successfully'
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error updating deduction type:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error updating deduction type'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

// DELETE - Delete a deduction type
export async function DELETE(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        const res = NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
    const hasPermissionFlag = await checkPermission(user, 'PAYROLL', 'delete');
    if (!hasPermissionFlag) {
        const res = NextResponse.json({ message: 'Permission denied' }, { status: 403 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }

    try {
        const { searchParams } = new URL(request.url);
        const deductionTypeId = searchParams.get('deductionTypeId');

        if (!deductionTypeId) {
            const res = NextResponse.json({
                success: false,
                message: 'Deduction type ID is required'
            }, { status: 400 });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }

        const [oldRows] = await pool.query<RowDataPacket[]>(
            'SELECT * FROM pr_deduction_type_master WHERE pr_deduction_type_id = ?',
            [parseInt(deductionTypeId)]
        );

        const success = await deleteDeductionType(parseInt(deductionTypeId));

        if (!success) {
            return NextResponse.json({
                success: false,
                message: 'Failed to delete deduction type'
            }, { status: 400 });
        }

        try {
            if (oldRows.length > 0) {
                const [newRows] = await pool.query<RowDataPacket[]>(
                    'SELECT * FROM pr_deduction_type_master WHERE pr_deduction_type_id = ?',
                    [parseInt(deductionTypeId)]
                );
                await logActivity(
                    oldRows[0].pr_company_id ? Number(oldRows[0].pr_company_id) : (user?.companyId ? Number(user.companyId) : null),
                    'Deduction Type',
                    'pr_deduction_type_master',
                    deductionTypeId,
                    'DELETE',
                    oldRows[0],
                    newRows[0] || { ...oldRows[0], pr_is_active: 0 },
                    user?.userId ? String(user.userId) : (user?.username || 'SYSTEM'),
                    null,
                    'pr_deduction_type_master_activity_logs'
                );
            }
        } catch {}

        const res = NextResponse.json({
            success: true,
            message: 'Deduction type deleted successfully'
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error deleting deduction type:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error deleting deduction type'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}
