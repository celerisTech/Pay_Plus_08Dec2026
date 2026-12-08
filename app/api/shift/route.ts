import 'server-only';
import { NextResponse } from 'next/server';
import { logActivity } from '@/lib/activity-logger';
import { verifyAuth, verifyToken, checkPermission } from '@/app/api/utils/auth';
import { parseShiftWritePayload } from '@/lib/payload-parsers';
import {
    getAllShifts,
    getActiveShifts,
    createShift,
    updateShift,
    deleteShift,
    getShiftById,
    toggleShiftStatus
} from '@/lib/db-shifts';

export const dynamic = 'force-dynamic';

/**
 * GET /api/shift
 * Query params: active=1 to get only active shifts
 */
export async function GET(request: Request) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        const canView =
            (await checkPermission(user, 'SHIFT_MANAGEMENT', 'view')) ||
            (await checkPermission(user, 'SHIFT_ASSIGNMENT', 'view')) ||
            (await checkPermission(user, 'TRANSFER_EMPLOYEE', 'view')) ||
            (await checkPermission(user, 'EMPLOYEE', 'view')) ||
            (await checkPermission(user, 'MANUAL_ATTENDANCE', 'view')) ||
            (await checkPermission(user, 'ATTENDANCE_RECORDS', 'view')) ||
            (await checkPermission(user, 'OVERTIME_HOURS', 'view'));
        if (!canView) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        const { searchParams } = new URL(request.url);
        const activeOnly = searchParams.get('active') === '1';
        const companyIdParam = searchParams.get('companyId') || searchParams.get('company_id') || request.headers.get('x-company-id');
        const companyId = companyIdParam ? parseInt(companyIdParam) : undefined;

        const shifts = activeOnly ? await getActiveShifts(companyId) : await getAllShifts(companyId);

        const res = NextResponse.json({
            success: true,
            data: shifts
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error fetching shifts:', error);
        const res = NextResponse.json(
            {
                success: false,
                message: 'Error fetching shifts',
                error: error.message
            },
            { status: 500 }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

/**
 * POST /api/shift
 * Create a new shift
 */
export async function POST(request: Request) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        if (!(await checkPermission(user, 'SHIFT_MANAGEMENT', 'create'))) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        const body = await request.json();
        const parsed = parseShiftWritePayload(body, { requireCompany: true });
        if (!parsed.ok) {
            return NextResponse.json(
                {
                    success: false,
                    message: parsed.message
                },
                { status: 400 }
            );
        }

        let currentUserId: any = 'SYSTEM';
        try {
            const authHeader = request.headers.get('authorization') || request.headers.get('Authorization');
            if (authHeader && authHeader.startsWith('Bearer ')) {
                const token = authHeader.split(' ')[1];
                const payload = verifyToken(token);
                if (payload) {
                    currentUserId = payload.userId || payload.pr_user_id || payload.id || currentUserId;
                }
            }
        } catch (e) {
            console.error('Token extraction failed in POST shift:', e);
        }
        if (currentUserId === 'SYSTEM' && body.pr_created_by && body.pr_created_by !== 'SYSTEM') {
            currentUserId = body.pr_created_by;
        }

        const newData = {
            ...parsed.data,
            pr_company_id: parsed.data.pr_company_id!,
            pr_created_by: currentUserId,
        };

        const shiftId = await createShift(newData);

        if (shiftId) {
            try {
                const createdShift = await getShiftById(shiftId);
                await logActivity(
                    newData.pr_company_id ?? (createdShift?.pr_company_id ? Number(createdShift.pr_company_id) : null),
                    'Shift Master',
                    'pr_shift_master',
                    shiftId,
                    'INSERT',
                    null,
                    createdShift || newData,
                    currentUserId,
                    null,
                    'pr_shift_master_activity_logs'
                );
            } catch (logErr) {
                console.error('[ActivityLogger] Failed to log shift INSERT:', logErr);
            }
        }

        const res = NextResponse.json(
            {
                success: true,
                message: 'Shift created successfully',
                shiftId: shiftId.toString()
            },
            { status: 201 }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error creating shift:', error);
        console.error('Error stack:', error.stack);
        console.error('Error details:', JSON.stringify(error, null, 2));
        const res = NextResponse.json(
            {
                success: false,
                message: 'Error creating shift',
                error: error.message,
                details: error.toString()
            },
            { status: 500 }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

/**
 * PUT /api/shift
 * Update an existing shift
 */
export async function PUT(request: Request) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        if (!(await checkPermission(user, 'SHIFT_MANAGEMENT', 'edit'))) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        const body = await request.json();

        const {
            pr_shift_id,
            pr_shift_name,
            pr_start_time,
            pr_end_time,
            pr_is_active,
            pr_updated_by,
        } = body;

        // Validation
        if (!pr_shift_id) {
            return NextResponse.json(
                {
                    success: false,
                    message: 'Shift ID is required'
                },
                { status: 400 }
            );
        }

        let currentUserId: any = 'SYSTEM';
        try {
            const authHeader = request.headers.get('authorization') || request.headers.get('Authorization');
            if (authHeader && authHeader.startsWith('Bearer ')) {
                const token = authHeader.split(' ')[1];
                const payload = verifyToken(token);
                if (payload) {
                    currentUserId = payload.userId || payload.pr_user_id || payload.id || currentUserId;
                }
            }
        } catch (e) {
            console.error('Token extraction failed in PUT shift:', e);
        }
        if (currentUserId === 'SYSTEM' && pr_updated_by && pr_updated_by !== 'SYSTEM') {
            currentUserId = pr_updated_by;
        }

        // Handle partial update for status toggle
        if (pr_is_active !== undefined && pr_shift_name === undefined && pr_start_time === undefined && pr_end_time === undefined) {
            const oldShift = await getShiftById(parseInt(pr_shift_id));
            if (!oldShift) {
                return NextResponse.json(
                    { success: false, message: 'Shift not found' },
                    { status: 404 }
                );
            }

            const updated = await toggleShiftStatus(parseInt(pr_shift_id), !!pr_is_active, currentUserId);
            if (updated) {
                await logActivity(
                    Number(oldShift.pr_company_id),
                    'Shift Master',
                    'pr_shift_master',
                    pr_shift_id,
                    'UPDATE',
                    oldShift,
                    { ...oldShift, pr_is_active: !!pr_is_active },
                    currentUserId,
                    null,
                    'pr_shift_master_activity_logs'
                );
            }

            return NextResponse.json({
                success: true,
                message: `Shift status changed to ${pr_is_active ? 'Active' : 'Inactive'} successfully`,
                pr_is_active: !!pr_is_active
            });
        }

        const parsed = parseShiftWritePayload(body, { requireCompany: false });
        if (!parsed.ok) {
            const res = NextResponse.json(
                {
                    success: false,
                    message: parsed.message
                },
                { status: 400 }
            );
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }

        // Fetch old shift for logging
        const oldShift = await getShiftById(parseInt(pr_shift_id));
        if (!oldShift) {
            return NextResponse.json(
                {
                    success: false,
                    message: 'Shift not found'
                },
                { status: 404 }
            );
        }

        if (currentUserId === 'SYSTEM' && pr_updated_by && pr_updated_by !== 'SYSTEM') {
            currentUserId = pr_updated_by;
        }

        const { pr_company_id: _ignoredCompanyId, ...shiftUpdateFields } = parsed.data;
        const newData = {
            ...shiftUpdateFields,
            pr_updated_by: currentUserId,
        };

        const updated = await updateShift(parseInt(pr_shift_id), newData);

        if (updated) {
            await logActivity(
                Number(oldShift.pr_company_id),
                'Shift Master',
                'pr_shift_master',
                pr_shift_id,
                'UPDATE',
                oldShift,
                { ...oldShift, ...newData },
                currentUserId,
                null,
                'pr_shift_master_activity_logs'
            );
        }

        return NextResponse.json({
            success: true,
            message: 'Shift updated successfully'
        });
    } catch (error: any) {
        console.error('Error updating shift:', error);
        return NextResponse.json(
            {
                success: false,
                message: 'Error updating shift',
                error: error.message
            },
            { status: 500 }
        );
    }
}

/**
 * DELETE /api/shift
 * Delete a shift by ID
 */
export async function DELETE(request: Request) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        if (!(await checkPermission(user, 'SHIFT_MANAGEMENT', 'delete'))) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        const { searchParams } = new URL(request.url);
        const shiftId = searchParams.get('id');

        if (!shiftId) {
            return NextResponse.json(
                {
                    success: false,
                    message: 'Shift ID is required'
                },
                { status: 400 }
            );
        }

        const oldShift = await getShiftById(parseInt(shiftId));
        if (!oldShift) {
            return NextResponse.json(
                {
                    success: false,
                    message: 'Shift not found'
                },
                { status: 404 }
            );
        }

        let currentUserId: any = 'SYSTEM';
        try {
            const authHeader = request.headers.get('authorization') || request.headers.get('Authorization');
            if (authHeader && authHeader.startsWith('Bearer ')) {
                const token = authHeader.split(' ')[1];
                const payload = verifyToken(token);
                if (payload) {
                    currentUserId = payload.userId || payload.pr_user_id || payload.id || currentUserId;
                }
            }
        } catch (e) {
            console.error('Token extraction failed in DELETE shift:', e);
        }

        const deleted = await deleteShift(parseInt(shiftId));

        if (deleted) {
            await logActivity(
                Number(oldShift.pr_company_id),
                'Shift Master',
                'pr_shift_master',
                shiftId,
                'DELETE',
                oldShift,
                null,
                currentUserId,
                null,
                'pr_shift_master_activity_logs'
            );
        }

        const res = NextResponse.json({
            success: true,
            message: 'Shift deleted successfully'
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error deleting shift:', error);
        
        let message = 'Error deleting shift';
        let status = 500;
        
        if (error.code === 'ER_ROW_IS_REFERENCED_2') {
            message = 'Cannot delete this shift because it is currently assigned to one or more employees.';
            status = 409;
        }

        const res = NextResponse.json(
            {
                success: false,
                message: message,
                error: error.message
            },
            { status: status }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

/**
 * PATCH /api/shift
 * Partial update / toggle status
 */
export async function PATCH(request: Request) {
    return PUT(request);
}

