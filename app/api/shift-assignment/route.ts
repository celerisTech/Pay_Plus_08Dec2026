import 'server-only';
import { NextResponse } from 'next/server';
import {
    getEmployeesForAssignment,
    bulkCreateShiftAssignments,
    getShiftAssignmentHistory,
    getActiveAssignmentsForEmployee,
    updateShiftAssignment,
    deleteShiftAssignment,
    checkOverlappingAssignment
} from '@/lib/db-shift-assignments';
import { verifyAuth, checkPermission } from '../utils/auth';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

/**
 * GET /api/shift-assignment
 * Query params:
 * - history=1: Get shift assignment history
 * - employeeId=<id>: Get active assignments for specific employee
 * Default: Get all active employees for shift assignment
 */
export async function GET(request: Request) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        if (!(await checkPermission(user, 'SHIFT_ASSIGNMENT', 'view'))) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        const { searchParams } = new URL(request.url);
        const history = searchParams.get('history') === '1';
        const employeeId = searchParams.get('employeeId');

        const companyId = searchParams.get('companyId');
        const departmentId = searchParams.get('departmentId');

        if (history) {
            // Get shift assignment history
            const assignments = await getShiftAssignmentHistory(companyId || undefined, departmentId || undefined);
            return NextResponse.json({
                success: true,
                data: assignments
            });
        }

        if (employeeId) {
            // Get active assignments for specific employee
            const assignments = await getActiveAssignmentsForEmployee(parseInt(employeeId));
            return NextResponse.json({
                success: true,
                data: assignments
            });
        }

        // Default: Get all active employees for shift assignment
        const employees = await getEmployeesForAssignment(companyId || undefined, departmentId || undefined);
        const res = NextResponse.json({
            success: true,
            data: employees
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error fetching shift assignment data:', error);
        const res = NextResponse.json(
            {
                success: false,
                message: 'Error fetching data',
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
 * POST /api/shift-assignment
 * Create shift assignments for multiple employees
 */
export async function POST(request: Request) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        if (!(await checkPermission(user, 'SHIFT_ASSIGNMENT', 'create'))) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        const body = await request.json();

        const {
            pr_company_id,
            pr_shift_id,
            pr_from_date,
            pr_to_date,
            employee_ids,
            pr_is_temporary,
            pr_created_by
        } = body;

        // Validation
        const companyIdStr = pr_company_id ? String(pr_company_id).trim() : '';
        if (!companyIdStr || companyIdStr === '00000000-0000-0000-0000-000000000000') {
            return NextResponse.json(
                {
                    success: false,
                    message: 'Company is required'
                },
                { status: 400 }
            );
        }
        if (!pr_shift_id || !pr_from_date || !pr_to_date) {
            return NextResponse.json(
                {
                    success: false,
                    message: 'Shift, from date, and to date are required'
                },
                { status: 400 }
            );
        }

        if (!employee_ids || !Array.isArray(employee_ids) || employee_ids.length === 0) {
            return NextResponse.json(
                {
                    success: false,
                    message: 'At least one employee must be selected'
                },
                { status: 400 }
            );
        }

        // Validate date range
        if (new Date(pr_from_date) > new Date(pr_to_date)) {
            return NextResponse.json(
                {
                    success: false,
                    message: 'From date must be less than or equal to To date'
                },
                { status: 400 }
            );
        }

        // Create assignments array
        const actorId = user?.userId ? String(user.userId) : (pr_created_by || user?.username || 'SYSTEM');
        const assignments = employee_ids.map((employeeId: string) => ({
            pr_company_id: parseInt(pr_company_id),
            pr_employee_id: parseInt(employeeId),
            pr_shift_id: parseInt(pr_shift_id),
            pr_from_date,
            pr_to_date,
            pr_is_temporary,
            pr_created_by: actorId
        }));

        // Bulk create with overlap checking
        const results = await bulkCreateShiftAssignments(assignments);

        // Separate successful and failed assignments
        const successful = results.filter(r => r.success);
        const failed = results.filter(r => !r.success);

        const res = NextResponse.json({
            success: true,
            message: `${successful.length} assignment(s) created successfully`,
            data: {
                successful: successful.length,
                failed: failed.length,
                details: results
            }
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error creating shift assignments:', error);
        const res = NextResponse.json(
            {
                success: false,
                message: 'Error creating shift assignments',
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
 * PUT /api/shift-assignment
 * Update an existing shift assignment
 */
export async function PUT(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }
    if (!(await checkPermission(user, 'SHIFT_ASSIGNMENT', 'edit'))) {
        return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
    }
    try {
        const body = await request.json();

        const {
            pr_shift_assignment_id,
            pr_shift_id,
            pr_from_date,
            pr_to_date,
            pr_is_temporary,
            pr_updated_by
        } = body;

        // Validation
        if (!pr_shift_assignment_id) {
            return NextResponse.json(
                {
                    success: false,
                    message: 'Assignment ID is required'
                },
                { status: 400 }
            );
        }

        if (!pr_shift_id || !pr_from_date || !pr_to_date) {
            return NextResponse.json(
                {
                    success: false,
                    message: 'Shift, from date, and to date are required'
                },
                { status: 400 }
            );
        }

        // Validate date range
        if (new Date(pr_from_date) > new Date(pr_to_date)) {
            return NextResponse.json(
                {
                    success: false,
                    message: 'From date must be less than or equal to To date'
                },
                { status: 400 }
            );
        }

        // Check for overlapping assignments (excluding current assignment)
        // First, get the employee_id for this assignment
        const history = await getShiftAssignmentHistory();
        const currentAssignment = history.find(a => a.pr_shift_assignment_id === pr_shift_assignment_id);

        if (!currentAssignment) {
            return NextResponse.json(
                {
                    success: false,
                    message: 'Assignment not found'
                },
                { status: 404 }
            );
        }

        const hasOverlap = await checkOverlappingAssignment(
            currentAssignment.pr_employee_id,
            pr_from_date,
            pr_to_date,
            pr_shift_assignment_id
        );

        if (hasOverlap) {
            return NextResponse.json(
                {
                    success: false,
                    message: 'Overlapping shift assignment exists for this employee'
                },
                { status: 400 }
            );
        }

        const updated = await updateShiftAssignment(parseInt(pr_shift_assignment_id), {
            pr_shift_id: parseInt(pr_shift_id),
            pr_from_date,
            pr_to_date,
            pr_is_temporary,
            pr_updated_by
        });

        if (!updated) {
            return NextResponse.json(
                {
                    success: false,
                    message: 'Assignment not found'
                },
                { status: 404 }
            );
        }

        const newHistory = await getShiftAssignmentHistory();
        const updatedAssignment = newHistory.find(a => a.pr_shift_assignment_id === pr_shift_assignment_id);

        if (updatedAssignment && currentAssignment.pr_company_id) {
            await logActivity(
                currentAssignment.pr_company_id,
                'Shift Assignment',
                'pr_shift_assignment',
                pr_shift_assignment_id,
                'UPDATE',
                currentAssignment,
                updatedAssignment,
                authenticated ? user?.userId : (pr_updated_by || 'SYSTEM'),
                currentAssignment.pr_employee_id,
                'pr_shift_assignment_activity_logs'
            );
        }

        const res = NextResponse.json({
            success: true,
            message: 'Shift assignment updated successfully'
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error updating shift assignment:', error);
        const res = NextResponse.json(
            {
                success: false,
                message: 'Error updating shift assignment',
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
 * DELETE /api/shift-assignment
 * Delete a shift assignment by ID
 */
export async function DELETE(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }
    if (!(await checkPermission(user, 'SHIFT_ASSIGNMENT', 'delete'))) {
        return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
    }
    try {
        const { searchParams } = new URL(request.url);
        const assignmentId = searchParams.get('id');

        if (!assignmentId) {
            return NextResponse.json(
                {
                    success: false,
                    message: 'Assignment ID is required'
                },
                { status: 400 }
            );
        }

        const history = await getShiftAssignmentHistory();
        const currentAssignment = history.find(a => a.pr_shift_assignment_id === parseInt(assignmentId));

        const deleted = await deleteShiftAssignment(parseInt(assignmentId));

        if (deleted && currentAssignment && currentAssignment.pr_company_id) {
            await logActivity(
                currentAssignment.pr_company_id,
                'Shift Assignment',
                'pr_shift_assignment',
                assignmentId,
                'DELETE',
                currentAssignment,
                null,
                authenticated ? user?.userId : 'SYSTEM',
                currentAssignment.pr_employee_id,
                'pr_shift_assignment_activity_logs'
            );
        }

        if (!deleted) {
            return NextResponse.json(
                {
                    success: false,
                    message: 'Assignment not found'
                },
                { status: 404 }
            );
        }

        const res = NextResponse.json({
            success: true,
            message: 'Shift assignment deleted successfully'
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error deleting shift assignment:', error);
        const res = NextResponse.json(
            {
                success: false,
                message: 'Error deleting shift assignment',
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
