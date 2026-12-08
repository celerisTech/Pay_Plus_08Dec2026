
import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader } from '@/lib/db';
import { verifyAuth, checkPermission } from '../utils/auth';
import { logActivity, logActivityBatch, ActivityLogBatchItem } from '@/lib/activity-logger';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';
import { recalculateEmployeePenaltyTimeline } from '@/lib/late-penalty-service';

export const dynamic = 'force-dynamic';

// GET: Fetch data (companies, employees, or history)
export async function GET(request: NextRequest) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = await checkPermission(user.userId, 'LEAVE_ALLOCATION', 'view');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const companyId = searchParams.get('companyId');
        const view = searchParams.get('view');

        if (view === 'history') {
            // Fetch allocation history
            let query = `
                SELECT 
                    la.pr_leave_allocation_id,
                    la.pr_leave_allocation_id as pr_leave_id,
                    la.pr_leave_category as leave_category,
                    la.pr_from_date as from_date,
                    la.pr_to_date as to_date,
                    la.pr_total_leaves as number_of_days,
                    la.pr_reason as reason,
                    la.pr_is_paid as is_paid,
                    la.pr_created_at as created_at,
                    em.pr_first_name,
                    em.pr_middle_name,
                    em.pr_last_name,
                    em.pr_employee_id,
                    em.pr_employee_code,
                    dept.pr_department_name,
                    sub.pr_subcategory_name,
                    desig.pr_designation_name
                FROM pr_leave_allocation la
                JOIN pr_employee_master em ON ${sqlEmployeeJoinOn('la', 'em', { preference: 'pk_first' })} AND em.pr_employee_type != 'DRIVER'
                LEFT JOIN pr_department_master dept ON em.pr_department_id = dept.pr_department_id
                LEFT JOIN pr_department_subcategory_master sub ON em.pr_subcategory_id = sub.pr_subcategory_id
                LEFT JOIN pr_designation_master desig ON em.pr_designation_id = desig.pr_designation_id
            `;

            const page = parseInt(searchParams.get('page') || '1') || 1;
            const limit = parseInt(searchParams.get('limit') || '100') || 100;
            const offset = (page - 1) * limit;

            const departmentId = searchParams.get('departmentId');
            const subdepartmentId = searchParams.get('subdepartmentId');
            const designationId = searchParams.get('designationId');
            const params: any[] = [];
            let whereClauses = [];

            if (companyId) {
                whereClauses.push(`la.pr_company_id = ?`);
                params.push(parseInt(companyId));
            }

            if (departmentId) {
                whereClauses.push(`em.pr_department_id = ?`);
                params.push(parseInt(departmentId));
            }

            if (subdepartmentId) {
                whereClauses.push(`em.pr_subcategory_id = ?`);
                params.push(parseInt(subdepartmentId));
            }

            if (designationId) {
                whereClauses.push(`em.pr_designation_id = ?`);
                params.push(parseInt(designationId));
            }

            let countQuery = `
                SELECT COUNT(*) as total
                FROM pr_leave_allocation la
                JOIN pr_employee_master em ON ${sqlEmployeeJoinOn('la', 'em', { preference: 'pk_first' })} AND em.pr_employee_type != 'DRIVER'
            `;
            if (whereClauses.length > 0) {
                countQuery += ` WHERE ` + whereClauses.join(' AND ');
            }
            const [countResult] = await pool.query<RowDataPacket[]>(countQuery, params);
            const totalCount = countResult[0].total || 0;

            if (whereClauses.length > 0) {
                query += ` WHERE ` + whereClauses.join(' AND ');
            }

            query += ` ORDER BY la.pr_created_at DESC LIMIT ? OFFSET ?`;

            const [history] = await pool.query<RowDataPacket[]>(query, [...params, limit, offset]);
            return NextResponse.json({ history, totalCount });
        }

        if (companyId) {
            // Fetch employees for a specific company
            const departmentId = searchParams.get('departmentId');
            const subdepartmentId = searchParams.get('subdepartmentId');
            const designationId = searchParams.get('designationId');
            let query = `SELECT em.id, em.pr_employee_id, em.pr_first_name, em.pr_middle_name, em.pr_last_name, em.pr_employee_code, em.pr_department_id, em.pr_designation_id, em.pr_subcategory_id,
                                dept.pr_department_name, sub.pr_subcategory_name, desig.pr_designation_name
                         FROM pr_employee_master em
                         LEFT JOIN pr_department_master dept ON em.pr_department_id = dept.pr_department_id
                         LEFT JOIN pr_department_subcategory_master sub ON em.pr_subcategory_id = sub.pr_subcategory_id
                         LEFT JOIN pr_designation_master desig ON em.pr_designation_id = desig.pr_designation_id
                         WHERE em.pr_company_id = ? AND em.pr_employment_status = 'ACTIVE' AND em.pr_is_active = 1 AND em.pr_employee_type != 'DRIVER'`;
            const params: any[] = [parseInt(companyId)];

            if (departmentId) {
                query += ` AND em.pr_department_id = ?`;
                params.push(parseInt(departmentId));
            }

            if (subdepartmentId) {
                query += ` AND em.pr_subcategory_id = ?`;
                params.push(parseInt(subdepartmentId));
            }

            if (designationId) {
                query += ` AND em.pr_designation_id = ?`;
                params.push(parseInt(designationId));
            }

            query += ` ORDER BY em.pr_first_name ASC`;

            const [employees] = await pool.query<RowDataPacket[]>(query, params);

            return NextResponse.json({ employees });
        } else {
            // Fetch all companies
            const [companies] = await pool.query<RowDataPacket[]>(
                `SELECT pr_company_id, pr_company_name, pr_company_code 
         FROM pr_company_master 
         WHERE pr_is_active = 1 
         ORDER BY pr_company_name ASC`
            );

            const res = NextResponse.json({ companies });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }
    } catch (error: unknown) {
        console.error('Error fetching data:', error);
        const res = NextResponse.json(
            { error: 'Failed to fetch data', detail: error instanceof Error ? error.message : 'Unknown error' },
            { status: 500 }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

// POST: Allocate leave and update attendance
export async function POST(request: NextRequest) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = await checkPermission(user.userId, 'LEAVE_ALLOCATION', 'create');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    const connection = await pool.getConnection();
    try {
        const body = await request.json();

        const {
            pr_company_id,
            pr_employee_ids, // Expecting an array of employee IDs
            leave_category,
            from_date,
            to_date,
            number_of_days,
            reason,
            is_paid,
            deduct_from_leave_balance,
            approval_required,
            approved_by,
            remarks,
            created_by,
            selected_days_of_week
        } = body;

        // Validate required fields
        if (!pr_company_id || !pr_employee_ids || !Array.isArray(pr_employee_ids) || pr_employee_ids.length === 0 || !from_date || !to_date) {
            return NextResponse.json(
                { error: 'Missing required fields or employee IDs' },
                { status: 400 }
            );
        }

        await connection.beginTransaction();

        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
        const hasSelectedDays = Array.isArray(selected_days_of_week) && selected_days_of_week.length > 0;
        const pendingAllocLogs: ActivityLogBatchItem[] = [];
        const allocActorId = user?.userId ? String(user.userId) : (created_by ? created_by.toString() : (user?.username || 'SYSTEM'));

        for (const employeeId of pr_employee_ids) {
            if (hasSelectedDays) {
                // Generate and iterate only over matching dates
                const allowedDays = selected_days_of_week.map((x: any) => parseInt(x));
                const d = new Date(from_date);
                const end = new Date(to_date);

                while (d <= end) {
                    if (allowedDays.includes(d.getDay())) {
                        const year = d.getFullYear();
                        const month = String(d.getMonth() + 1).padStart(2, '0');
                        const day = String(d.getDate()).padStart(2, '0');
                        const targetDate = `${year}-${month}-${day}`;

                        // Check overlapping
                        const [overlapping] = await connection.query<RowDataPacket[]>(
                            `SELECT pr_leave_allocation_id FROM pr_leave_allocation 
                             WHERE pr_employee_id = ? AND pr_company_id = ? AND pr_from_date <= ? AND pr_to_date >= ?`,
                            [employeeId, pr_company_id, targetDate, targetDate]
                        );

                        if (overlapping.length > 0) {
                            await connection.rollback();
                            return NextResponse.json(
                                { error: `Overlapping leave detected. Employee ID ${employeeId} already has leave allocated on ${targetDate}.` },
                                { status: 400 }
                            );
                        }

                        // Create allocation for single matching date
                        const leaveQuery = `
                            INSERT INTO pr_leave_allocation (
                              pr_company_id, pr_employee_id, pr_leave_category, 
                              pr_from_date, pr_to_date, pr_total_leaves, pr_reason, pr_is_paid, 
                              pr_deduct_from_leave_balance, pr_approval_required, pr_approved_by, 
                              pr_approved_at, pr_is_active, pr_remarks, pr_created_by, pr_created_at, pr_updated_at
                            ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
                        `;

                        const approvalDate = approval_required && approved_by ? now : null;
                        const approvedByVal = approval_required && approved_by ? parseInt(approved_by) : null;

                        const [leaveInsRes] = await connection.query<ResultSetHeader>(leaveQuery, [
                            parseInt(pr_company_id),
                            parseInt(employeeId),
                            leave_category,
                            targetDate,
                            targetDate,
                            reason,
                            is_paid ? 1 : 0,
                            deduct_from_leave_balance ? 1 : 0,
                            approval_required ? 1 : 0,
                            approvedByVal,
                            approvalDate,
                            remarks,
                            created_by ? created_by.toString() : '1',
                            now,
                            now
                        ]);
                        pendingAllocLogs.push({
                            companyId: parseInt(pr_company_id),
                            moduleName: 'Leave Allocation',
                            tableName: 'pr_leave_allocation',
                            recordId: leaveInsRes.insertId,
                            actionType: 'INSERT',
                            oldData: null,
                            newData: { pr_leave_allocation_id: leaveInsRes.insertId, pr_company_id: parseInt(pr_company_id), pr_employee_id: parseInt(employeeId), pr_leave_category: leave_category, pr_from_date: targetDate, pr_to_date: targetDate, pr_total_leaves: 1, pr_reason: reason },
                            changedBy: allocActorId,
                            employeeId: parseInt(employeeId),
                            logTableName: 'pr_leave_allocation_activity_logs'
                        });

                        // Update or Create attendance
                        const [existing] = await connection.query<RowDataPacket[]>(
                            'SELECT pr_attendance_id FROM pr_attendance WHERE pr_employee_id = ? AND pr_attendance_date = ?',
                            [employeeId, targetDate]
                        );

                        if (existing.length > 0) {
                            await connection.query(
                                `UPDATE pr_attendance 
                                 SET pr_status = ?, pr_work_hours = 0, pr_overtime_hours = 0, pr_attendance_detail = ?,
                                     pr_is_late = 0, pr_is_early_exit = 0, pr_late_occurrence_count = NULL, pr_early_exit_occurrence_count = NULL,
                                     pr_penalty_days = 0, pr_penalty_reason = NULL, pr_pre_penalty_status = NULL, pr_pre_penalty_ot_hours = NULL
                                 WHERE pr_attendance_id = ?`,
                                [leave_category || 'Leave', `Allocated Off: ${leave_category || 'Leave'}`, existing[0].pr_attendance_id]
                            );
                            await recalculateEmployeePenaltyTimeline({
                                companyId: parseInt(pr_company_id),
                                employeeId,
                                fromDate: targetDate,
                                conn: connection,
                            });
                        } else {
                            const [attInsRes] = await connection.query<ResultSetHeader>(
                                `INSERT INTO pr_attendance (
                                  pr_employee_id, pr_company_id, pr_attendance_date, pr_status, 
                                  pr_work_hours, pr_overtime_hours, pr_attendance_detail, pr_created_at, pr_created_by
                                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                                [
                                    employeeId,
                                    parseInt(pr_company_id),
                                    targetDate,
                                    leave_category || 'Leave',
                                    0,
                                    0,
                                    `Allocated Off: ${leave_category || 'Leave'}`,
                                    now,
                                    created_by ? created_by.toString() : '1'
                                ]
                            );
                            pendingAllocLogs.push({
                                companyId: parseInt(pr_company_id),
                                moduleName: 'Leave Allocation',
                                tableName: 'pr_attendance',
                                recordId: attInsRes.insertId,
                                actionType: 'INSERT',
                                oldData: null,
                                newData: { pr_attendance_id: attInsRes.insertId, pr_employee_id: employeeId, pr_company_id: parseInt(pr_company_id), pr_attendance_date: targetDate, pr_status: leave_category || 'Leave', pr_attendance_detail: `Allocated Off: ${leave_category || 'Leave'}` },
                                changedBy: allocActorId,
                                employeeId: parseInt(employeeId),
                                logTableName: 'pr_attendance_activity_logs'
                            });
                        }
                    }
                    d.setDate(d.getDate() + 1);
                }
            } else {
                // 0. Check for overlapping dates
                const [overlapping] = await connection.query<RowDataPacket[]>(
                    `SELECT pr_leave_allocation_id 
                      FROM pr_leave_allocation 
                      WHERE pr_employee_id = ? 
                      AND pr_company_id = ?
                      AND pr_from_date <= ? 
                      AND pr_to_date >= ?`,
                    [employeeId, pr_company_id, to_date, from_date]
                );

                if (overlapping.length > 0) {
                    await connection.rollback();
                    return NextResponse.json(
                        { error: `Overlapping leave detected. Employee ID ${employeeId} already has leave allocated during this period.` },
                        { status: 400 }
                    );
                }

                // 1. Create leave allocation
                const leaveQuery = `
                    INSERT INTO pr_leave_allocation (
                      pr_company_id, pr_employee_id, pr_leave_category, 
                      pr_from_date, pr_to_date, pr_total_leaves, pr_reason, pr_is_paid, 
                      pr_deduct_from_leave_balance, pr_approval_required, pr_approved_by, 
                      pr_approved_at, pr_is_active, pr_remarks, pr_created_by, pr_created_at, pr_updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `;

                const approvalDate = approval_required && approved_by ? now : null;
                const approvedByVal = approval_required && approved_by ? parseInt(approved_by) : null;

                const [leaveRangeRes] = await connection.query<ResultSetHeader>(leaveQuery, [
                    parseInt(pr_company_id),
                    parseInt(employeeId),
                    leave_category,
                    from_date,
                    to_date,
                    number_of_days || 0,
                    reason,
                    is_paid ? 1 : 0,
                    deduct_from_leave_balance ? 1 : 0,
                    approval_required ? 1 : 0,
                    approvedByVal,
                    approvalDate,
                    1,
                    remarks,
                    created_by ? created_by.toString() : '1',
                    now,
                    now
                ]);
                pendingAllocLogs.push({
                    companyId: parseInt(pr_company_id),
                    moduleName: 'Leave Allocation',
                    tableName: 'pr_leave_allocation',
                    recordId: leaveRangeRes.insertId,
                    actionType: 'INSERT',
                    oldData: null,
                    newData: { pr_leave_allocation_id: leaveRangeRes.insertId, pr_company_id: parseInt(pr_company_id), pr_employee_id: parseInt(employeeId), pr_leave_category: leave_category, pr_from_date: from_date, pr_to_date: to_date, pr_total_leaves: number_of_days || 0, pr_reason: reason },
                    changedBy: allocActorId,
                    employeeId: parseInt(employeeId),
                    logTableName: 'pr_leave_allocation_activity_logs'
                });

                // 2. Update attendance records for each date
                const startDate = new Date(from_date);
                const endDate = new Date(to_date);

                for (let d = new Date(startDate); d <= endDate; d.setDate(d.getDate() + 1)) {
                    const year = d.getFullYear();
                    const month = String(d.getMonth() + 1).padStart(2, '0');
                    const day = String(d.getDate()).padStart(2, '0');
                    const attendanceDate = `${year}-${month}-${day}`;

                    const [existing] = await connection.query<RowDataPacket[]>(
                        'SELECT pr_attendance_id FROM pr_attendance WHERE pr_employee_id = ? AND pr_attendance_date = ?',
                        [employeeId, attendanceDate]
                    );

                    if (existing.length > 0) {
                        await connection.query(
                            `UPDATE pr_attendance 
                             SET pr_status = ?, pr_work_hours = 0, pr_overtime_hours = 0, pr_attendance_detail = ?,
                                 pr_is_late = 0, pr_is_early_exit = 0, pr_late_occurrence_count = NULL, pr_early_exit_occurrence_count = NULL,
                                 pr_penalty_days = 0, pr_penalty_reason = NULL, pr_pre_penalty_status = NULL, pr_pre_penalty_ot_hours = NULL
                             WHERE pr_attendance_id = ?`,
                            [leave_category || 'Leave', `Allocated Off: ${leave_category || 'Leave'}`, existing[0].pr_attendance_id]
                        );
                        await recalculateEmployeePenaltyTimeline({
                            companyId: parseInt(pr_company_id),
                            employeeId,
                            fromDate: attendanceDate,
                            conn: connection,
                        });
                    } else {
                        const [attRangeRes] = await connection.query<ResultSetHeader>(
                            `INSERT INTO pr_attendance (
                              pr_employee_id, pr_company_id, pr_attendance_date, pr_status, 
                              pr_work_hours, pr_overtime_hours, pr_attendance_detail, pr_created_at, pr_created_by
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                            [
                                employeeId,
                                parseInt(pr_company_id),
                                attendanceDate,
                                leave_category || 'Leave',
                                0,
                                0,
                                `Allocated Off: ${leave_category || 'Leave'}`,
                                now,
                                created_by ? created_by.toString() : '1'
                            ]
                        );
                        pendingAllocLogs.push({
                            companyId: parseInt(pr_company_id),
                            moduleName: 'Leave Allocation',
                            tableName: 'pr_attendance',
                            recordId: attRangeRes.insertId,
                            actionType: 'INSERT',
                            oldData: null,
                            newData: { pr_attendance_id: attRangeRes.insertId, pr_employee_id: employeeId, pr_company_id: parseInt(pr_company_id), pr_attendance_date: attendanceDate, pr_status: leave_category || 'Leave', pr_attendance_detail: `Allocated Off: ${leave_category || 'Leave'}` },
                            changedBy: allocActorId,
                            employeeId: parseInt(employeeId),
                            logTableName: 'pr_attendance_activity_logs'
                        });
                    }
                }
            }
        }

        await connection.commit();

        if (pendingAllocLogs.length > 0) {
            await logActivityBatch(pendingAllocLogs);
        }

        const res = NextResponse.json({
            success: true,
            message: `Leave allocated successfully for ${pr_employee_ids.length} employees`
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: unknown) {
        if (connection) await connection.rollback();
        console.error('Error allocating leave:', error);
        const res = NextResponse.json(
            { error: 'Failed to allocate leave', detail: error instanceof Error ? error.message : 'Unknown error' },
            { status: 500 }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } finally {
        connection.release();
    }
}

// DELETE: Remove leave allocation records and revert attendance
export async function DELETE(request: NextRequest) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = await checkPermission(user.userId, 'LEAVE_ALLOCATION', 'delete');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    const connection = await pool.getConnection();
    try {
        const body = await request.json();
        const { ids } = body; // Array of pr_leave_allocation_id

        if (!ids || !Array.isArray(ids) || ids.length === 0) {
            return NextResponse.json(
                { error: 'No allocation IDs provided' },
                { status: 400 }
            );
        }

        await connection.beginTransaction();

        let totalDeleted = 0;
        let attendanceReverted = 0;

        for (const allocationId of ids) {
            // 1. Fetch the allocation details to know employee and date range
            const [allocation] = await connection.query<RowDataPacket[]>(
                `SELECT pr_employee_id, pr_from_date, pr_to_date, pr_company_id, pr_leave_category 
                 FROM pr_leave_allocation 
                 WHERE pr_leave_allocation_id = ?`,
                [allocationId]
            );

            if (allocation.length > 0) {
                const { pr_employee_id, pr_from_date, pr_to_date, pr_company_id, pr_leave_category } = allocation[0];

                // 2. Delete attendance records that were marked as 'Leave' or the specific category for this allocation's date range
                const [deleteResult] = await connection.query<ResultSetHeader>(
                    `DELETE FROM pr_attendance 
                     WHERE pr_employee_id = ? 
                     AND pr_company_id = ?
                     AND pr_attendance_date BETWEEN ? AND ?
                     AND (pr_status = ? OR pr_status = 'Leave')`,
                    [pr_employee_id, pr_company_id, pr_from_date, pr_to_date, pr_leave_category || 'Leave']
                );
                attendanceReverted += deleteResult.affectedRows;

                // 3. Delete the leave allocation record
                await connection.query(
                    `DELETE FROM pr_leave_allocation WHERE pr_leave_allocation_id = ?`,
                    [allocationId]
                );

                await logActivity(
                    pr_company_id,
                    'Leave Allocation',
                    'pr_leave_allocation',
                    allocationId,
                    'DELETE',
                    allocation[0],
                    null,
                    user.userId,
                    pr_employee_id,
                    'pr_leave_allocation_activity_logs'
                );

                totalDeleted++;
            }
        }

        await connection.commit();

         const res = NextResponse.json({
            success: true,
            message: `Deleted ${totalDeleted} allocation(s) and reverted ${attendanceReverted} attendance record(s)`
        });
         res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: unknown) {
        if (connection) await connection.rollback();
        console.error('Error deleting leave allocation:', error);
        const res = NextResponse.json(
            { error: 'Failed to delete leave allocation', detail: error instanceof Error ? error.message : 'Unknown error' },
            { status: 500 }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } finally {
        connection.release();
    }
}

// PUT: Edit an existing leave allocation
export async function PUT(request: NextRequest) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = await checkPermission(user.userId, 'LEAVE_ALLOCATION', 'edit');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    const connection = await pool.getConnection();
    try {
        const body = await request.json();
        const {
            pr_leave_allocation_id,
            leave_category,
            from_date,
            to_date,
            number_of_days,
            reason,
            is_paid,
            deduct_from_leave_balance,
            approval_required,
            approved_by,
            remarks,
            updated_by
        } = body;

        if (!pr_leave_allocation_id || !from_date || !to_date) {
            return NextResponse.json(
                { error: 'Missing required fields' },
                { status: 400 }
            );
        }

        await connection.beginTransaction();

        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

        // 1. Fetch existing allocation
        const [oldRows] = await connection.query<RowDataPacket[]>(
            `SELECT * FROM pr_leave_allocation WHERE pr_leave_allocation_id = ?`,
            [pr_leave_allocation_id]
        );

        if (oldRows.length === 0) {
            await connection.rollback();
            return NextResponse.json({ error: 'Leave allocation not found' }, { status: 404 });
        }

        const oldAllocation = oldRows[0];
        const employeeId = oldAllocation.pr_employee_id;
        const companyId = oldAllocation.pr_company_id;

        // 2. Check for overlapping dates (excluding current allocation)
        const [overlapping] = await connection.query<RowDataPacket[]>(
            `SELECT pr_leave_allocation_id 
             FROM pr_leave_allocation 
             WHERE pr_employee_id = ? 
             AND pr_company_id = ?
             AND pr_leave_allocation_id != ?
             AND pr_from_date <= ? 
             AND pr_to_date >= ?`,
            [employeeId, companyId, pr_leave_allocation_id, to_date, from_date]
        );

        if (overlapping.length > 0) {
            await connection.rollback();
            return NextResponse.json(
                { error: 'Overlapping leave detected. Employee already has another leave allocated during this period.' },
                { status: 400 }
            );
        }

        // 3. Delete attendance records for the old date range that were marked as 'Leave' or the old leave category
        await connection.query(
            `DELETE FROM pr_attendance 
             WHERE pr_employee_id = ? 
             AND pr_company_id = ?
             AND pr_attendance_date BETWEEN ? AND ?
             AND (pr_status = ? OR pr_status = 'Leave')`,
            [employeeId, companyId, oldAllocation.pr_from_date, oldAllocation.pr_to_date, oldAllocation.pr_leave_category || 'Leave']
        );

        // 4. Update the leave allocation record
        const updateQuery = `
            UPDATE pr_leave_allocation SET
                pr_leave_category = ?,
                pr_from_date = ?,
                pr_to_date = ?,
                pr_total_leaves = ?,
                pr_reason = ?,
                pr_is_paid = ?,
                pr_deduct_from_leave_balance = ?,
                pr_approval_required = ?,
                pr_approved_by = ?,
                pr_remarks = ?,
                pr_updated_at = ?
            WHERE pr_leave_allocation_id = ?
        `;

        const approvedByVal = approval_required && approved_by ? parseInt(approved_by) : oldAllocation.pr_approved_by;

        await connection.query(updateQuery, [
            leave_category,
            from_date,
            to_date,
            number_of_days || 0,
            reason,
            is_paid ? 1 : 0,
            deduct_from_leave_balance ? 1 : 0,
            approval_required ? 1 : 0,
            approvedByVal,
            remarks,
            now,
            pr_leave_allocation_id
        ]);

        // 5. Create new attendance records for the new date range
        const startDate = new Date(from_date);
        const endDate = new Date(to_date);

        for (let d = new Date(startDate); d <= endDate; d.setDate(d.getDate() + 1)) {
            const year = d.getFullYear();
            const month = String(d.getMonth() + 1).padStart(2, '0');
            const day = String(d.getDate()).padStart(2, '0');
            const attendanceDate = `${year}-${month}-${day}`;

            const [existing] = await connection.query<RowDataPacket[]>(
                'SELECT pr_attendance_id FROM pr_attendance WHERE pr_employee_id = ? AND pr_attendance_date = ?',
                [employeeId, attendanceDate]
            );

            if (existing.length > 0) {
                await connection.query(
                    `UPDATE pr_attendance 
                     SET pr_status = ?, pr_work_hours = 0, pr_overtime_hours = 0, pr_attendance_detail = ?,
                         pr_is_late = 0, pr_is_early_exit = 0, pr_late_occurrence_count = NULL, pr_early_exit_occurrence_count = NULL,
                         pr_penalty_days = 0, pr_penalty_reason = NULL, pr_pre_penalty_status = NULL, pr_pre_penalty_ot_hours = NULL
                     WHERE pr_attendance_id = ?`,
                    [leave_category || 'Leave', `Allocated Off: ${leave_category || 'Leave'}`, existing[0].pr_attendance_id]
                );
                await recalculateEmployeePenaltyTimeline({
                    companyId: Number(companyId),
                    employeeId,
                    fromDate: attendanceDate,
                    conn: connection,
                });
            } else {
                const [attPutRes] = await connection.query<ResultSetHeader>(
                    `INSERT INTO pr_attendance (
                        pr_employee_id, pr_company_id, pr_attendance_date, pr_status, 
                        pr_work_hours, pr_overtime_hours, pr_attendance_detail, pr_created_at, pr_created_by
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [
                        employeeId,
                        companyId,
                        attendanceDate,
                        leave_category || 'Leave',
                        0,
                        0,
                        `Allocated Off: ${leave_category || 'Leave'}`,
                        now,
                        updated_by ? updated_by.toString() : '1'
                    ]
                );
                await logActivity(
                    companyId,
                    'Leave Allocation',
                    'pr_attendance',
                    attPutRes.insertId,
                    'INSERT',
                    null,
                    { pr_attendance_id: attPutRes.insertId, pr_employee_id: employeeId, pr_company_id: companyId, pr_attendance_date: attendanceDate, pr_status: leave_category || 'Leave' },
                    user.userId,
                    employeeId,
                    'pr_attendance_activity_logs'
                );
            }
        }

        // 6. Fetch updated record and log activity
        const [newRows] = await connection.query<RowDataPacket[]>(
            `SELECT * FROM pr_leave_allocation WHERE pr_leave_allocation_id = ?`,
            [pr_leave_allocation_id]
        );

        await logActivity(
            companyId,
            'Leave Allocation',
            'pr_leave_allocation',
            pr_leave_allocation_id,
            'UPDATE',
            oldAllocation,
            newRows[0],
            user.userId,
            employeeId,
            'pr_leave_allocation_activity_logs'
        );

        await connection.commit();

        const res = NextResponse.json({
            success: true,
            message: 'Leave allocation updated successfully'
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;

    } catch (error: unknown) {
        if (connection) await connection.rollback();
        console.error('Error updating leave allocation:', error);
        const res = NextResponse.json(
            { error: 'Failed to update leave allocation', detail: error instanceof Error ? error.message : 'Unknown error' },
            { status: 500 }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } finally {
        connection.release();
    }
}
