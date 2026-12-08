import { NextResponse } from 'next/server';
import {
    getIncentiveTypes,
    createIncentiveType,
    updateIncentiveType,
    deleteIncentiveType,
    IncentiveTypeInput
} from '@/lib/db-incentive-type';
import { verifyAuth, checkPermission } from '../utils/auth';
import pool, { RowDataPacket } from '@/lib/db';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

// GET - Fetch incentive types
export async function GET(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = (await checkPermission(user, 'INCENTIVE', 'view')) || (await checkPermission(user, 'CALCULATE_PAYROLL', 'view')) || (await checkPermission(user, 'PAYROLL', 'view'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const companyId = searchParams.get('companyId');

        const incentiveTypes = await getIncentiveTypes(
            companyId ? parseInt(companyId) : undefined
        );

        const res = NextResponse.json({
            success: true,
            data: incentiveTypes
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error fetching incentive types:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error fetching incentive types'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

// POST - Create a new incentive type
export async function POST(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = (await checkPermission(user, 'INCENTIVE', 'create')) || (await checkPermission(user, 'CALCULATE_PAYROLL', 'create')) || (await checkPermission(user, 'PAYROLL', 'create'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const body = await request.json();
        const { companyId, incentiveTypeCode, incentiveTypeName, description, createdBy } = body;

        if (!incentiveTypeCode || !incentiveTypeName) {
            return NextResponse.json({
                success: false,
                message: 'Incentive type code and name are required'
            }, { status: 400 });
        }

        const incentiveTypeData: IncentiveTypeInput = {
            companyId: companyId ? parseInt(companyId) : null,
            incentiveTypeCode,
            incentiveTypeName,
            description,
            createdBy
        };

        const incentiveTypeId = await createIncentiveType(incentiveTypeData);

        try {
            const [newRows] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_incentive_type_master WHERE pr_incentive_type_id = ?', [incentiveTypeId]);
            await logActivity(
                incentiveTypeData.companyId ?? (newRows[0]?.pr_company_id ? Number(newRows[0].pr_company_id) : null),
                'Incentive Type',
                'pr_incentive_type_master',
                incentiveTypeId,
                'INSERT',
                null,
                newRows[0] || incentiveTypeData,
                user?.userId ? String(user.userId) : (createdBy || user?.username || 'SYSTEM'),
                null,
                'pr_incentive_type_master_activity_logs'
            );
        } catch (logErr) {
            console.error('[ActivityLogger] Failed to log incentive type INSERT:', logErr);
        }

        const res = NextResponse.json({
            success: true,
            message: 'Incentive type created successfully',
            data: { incentiveTypeId }
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error creating incentive type:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error creating incentive type'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

// PUT - Update an incentive type
export async function PUT(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        const res = NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
    const hasPermissionFlag = (await checkPermission(user, 'INCENTIVE', 'edit')) || (await checkPermission(user, 'CALCULATE_PAYROLL', 'edit')) || (await checkPermission(user, 'PAYROLL', 'edit'));
    if (!hasPermissionFlag) {
        const res = NextResponse.json({ message: 'Permission denied' }, { status: 403 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }

    try {
        const body = await request.json();
        const { incentiveTypeId, incentiveTypeName, description, updatedBy } = body;

        if (!incentiveTypeId) {
            return NextResponse.json({
                success: false,
                message: 'Incentive type ID is required'
            }, { status: 400 });
        }

        const updateData: Partial<IncentiveTypeInput> = {};
        if (incentiveTypeName !== undefined) updateData.incentiveTypeName = incentiveTypeName;
        if (description !== undefined) updateData.description = description;

        const [oldRows] = await pool.query<RowDataPacket[]>(
            'SELECT * FROM pr_incentive_type_master WHERE pr_incentive_type_id = ?',
            [parseInt(incentiveTypeId)]
        );

        const success = await updateIncentiveType(parseInt(incentiveTypeId), updateData, updatedBy);

        if (!success) {
            const res = NextResponse.json({
                success: false,
                message: 'Failed to update incentive type'
            }, { status: 400 });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }

        try {
            const [newRows] = await pool.query<RowDataPacket[]>(
                'SELECT * FROM pr_incentive_type_master WHERE pr_incentive_type_id = ?',
                [parseInt(incentiveTypeId)]
            );
            if (oldRows.length > 0) {
                await logActivity(
                    oldRows[0].pr_company_id ? Number(oldRows[0].pr_company_id) : (user?.companyId ? Number(user.companyId) : null),
                    'Incentive Type',
                    'pr_incentive_type_master',
                    incentiveTypeId,
                    'UPDATE',
                    oldRows[0],
                    newRows[0] || null,
                    user?.userId ? String(user.userId) : (updatedBy || user?.username || 'SYSTEM'),
                    null,
                    'pr_incentive_type_master_activity_logs'
                );
            }
        } catch {}

        const res = NextResponse.json({
            success: true,
            message: 'Incentive type updated successfully'
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error updating incentive type:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error updating incentive type'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

// DELETE - Delete an incentive type
export async function DELETE(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        const res = NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
    const hasPermissionFlag = (await checkPermission(user, 'INCENTIVE', 'delete')) || (await checkPermission(user, 'CALCULATE_PAYROLL', 'delete')) || (await checkPermission(user, 'PAYROLL', 'delete'));
    if (!hasPermissionFlag) {
        const res = NextResponse.json({ message: 'Permission denied' }, { status: 403 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }

    try {
        const { searchParams } = new URL(request.url);
        const incentiveTypeId = searchParams.get('incentiveTypeId');

        if (!incentiveTypeId) {
            const res = NextResponse.json({
                success: false,
                message: 'Incentive type ID is required'
            }, { status: 400 });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }

        const [oldRows] = await pool.query<RowDataPacket[]>(
            'SELECT * FROM pr_incentive_type_master WHERE pr_incentive_type_id = ?',
            [parseInt(incentiveTypeId)]
        );

        const success = await deleteIncentiveType(parseInt(incentiveTypeId));

        if (!success) {
            return NextResponse.json({
                success: false,
                message: 'Failed to delete incentive type'
            }, { status: 400 });
        }

        try {
            if (oldRows.length > 0) {
                const [newRows] = await pool.query<RowDataPacket[]>(
                    'SELECT * FROM pr_incentive_type_master WHERE pr_incentive_type_id = ?',
                    [parseInt(incentiveTypeId)]
                );
                await logActivity(
                    oldRows[0].pr_company_id ? Number(oldRows[0].pr_company_id) : (user?.companyId ? Number(user.companyId) : null),
                    'Incentive Type',
                    'pr_incentive_type_master',
                    incentiveTypeId,
                    'DELETE',
                    oldRows[0],
                    newRows[0] || { ...oldRows[0], pr_is_active: 0 },
                    user?.userId ? String(user.userId) : (user?.username || 'SYSTEM'),
                    null,
                    'pr_incentive_type_master_activity_logs'
                );
            }
        } catch {}

        const res = NextResponse.json({
            success: true,
            message: 'Incentive type deleted successfully'
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error deleting incentive type:', error);
        const res = NextResponse.json({
            success: false,
            message: error.message || 'Error deleting incentive type'
        }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

