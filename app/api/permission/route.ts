import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader } from '@/lib/db';
import { getEmployeeShiftForDate, shiftYMD, timeToMinutes } from '@/lib/shift-attendance';
import { logActivity } from '@/lib/activity-logger';
import { verifyAuth, checkPermission } from '../utils/auth';
import { syncApprovedPermissionToAttendance } from '@/lib/permission-attendance-sync';

export const dynamic = 'force-dynamic';

/**
 * Fetches a permission entry along with its resolved company ID using LEFT JOINs
 * so records displayed by GET remain editable/deletable even if the employee link does not match.
 */
async function fetchPermissionEntryWithCompany(permissionId: number | string): Promise<RowDataPacket | null> {
    const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT p.*, COALESCE(e_pk.pr_company_id, e_biz.pr_company_id, p.pr_company_id) as pr_company_id
         FROM pr_permission_entry p
         LEFT JOIN pr_employee_master e_pk
           ON p.pr_employee_id = e_pk.id
          AND (p.pr_company_id = e_pk.pr_company_id OR p.pr_company_id IS NULL OR e_pk.pr_company_id IS NULL)
         LEFT JOIN pr_employee_master e_biz
           ON e_pk.id IS NULL
          AND p.pr_employee_id = e_biz.pr_employee_id
          AND (p.pr_company_id = e_biz.pr_company_id OR p.pr_company_id IS NULL OR e_biz.pr_company_id IS NULL)
         WHERE p.pr_permission_id = ?
         LIMIT 1`,
        [permissionId]
    );
    return rows.length > 0 ? rows[0] : null;
}

// GET - Fetch permissions with filters
export async function GET(request: NextRequest) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        let hasGlobalView = await checkPermission(user, 'PERMISSIONS', 'view');
        if (!hasGlobalView) {
            const [attRec, manualAtt, leaveReq] = await Promise.all([
                checkPermission(user, 'ATTENDANCE_RECORDS', 'view'),
                checkPermission(user, 'MANUAL_ATTENDANCE', 'view'),
                checkPermission(user, 'LEAVE_REQUEST', 'view'),
            ]);
            hasGlobalView = attRec || manualAtt || leaveReq;
        }
        let hasSelfView = false;
        if (!hasGlobalView) {
            const [myLeaveView, myLeaveCreate] = await Promise.all([
                checkPermission(user, 'MY_LEAVE', 'view'),
                checkPermission(user, 'MY_LEAVE', 'create'),
            ]);
            hasSelfView = myLeaveView || myLeaveCreate;
        }
        if (!hasGlobalView && !hasSelfView) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        const { searchParams } = new URL(request.url);
        const companyId = searchParams.get('companyId');
        const employeeId = hasGlobalView
            ? searchParams.get('employeeId')
            : (user?.employeeId ? String(user.employeeId) : searchParams.get('employeeId'));
        const status = searchParams.get('status');
        const startDate = searchParams.get('startDate');
        const endDate = searchParams.get('endDate');
        const departmentId = searchParams.get('departmentId');

        let query = `
      SELECT 
        p.pr_permission_id,
        p.pr_employee_id,
        DATE_FORMAT(p.pr_date, '%Y-%m-%d') as pr_date,
        p.pr_from_time,
        p.pr_to_time,
        p.pr_duration_minutes,
        p.pr_reason,
        p.pr_permission_category_id,
        p.pr_status,
        p.pr_approved_by,
        p.pr_approved_at,
        COALESCE(e_pk.pr_first_name, e_biz.pr_first_name) as pr_first_name,
        COALESCE(e_pk.pr_middle_name, e_biz.pr_middle_name) as pr_middle_name,
        COALESCE(e_pk.pr_last_name, e_biz.pr_last_name) as pr_last_name,
        COALESCE(e_pk.pr_employee_code, e_biz.pr_employee_code) as pr_employee_code,
        c.pr_company_name,
        pm.pr_permission_name as pr_category_name
      FROM pr_permission_entry p
      LEFT JOIN pr_employee_master e_pk
        ON p.pr_employee_id = e_pk.id
       AND (p.pr_company_id = e_pk.pr_company_id OR p.pr_company_id IS NULL OR e_pk.pr_company_id IS NULL)
      LEFT JOIN pr_employee_master e_biz
        ON e_pk.id IS NULL
       AND p.pr_employee_id = e_biz.pr_employee_id
       AND (p.pr_company_id = e_biz.pr_company_id OR p.pr_company_id IS NULL OR e_biz.pr_company_id IS NULL)
      LEFT JOIN pr_company_master c ON COALESCE(e_pk.pr_company_id, e_biz.pr_company_id) = c.pr_company_id
      LEFT JOIN pr_permission_master pm ON p.pr_permission_category_id = pm.pr_permission_id
      WHERE (
        COALESCE(e_pk.pr_employee_type, e_biz.pr_employee_type) IS NULL
        OR COALESCE(e_pk.pr_employee_type, e_biz.pr_employee_type) != 'DRIVER'
      )
    `;
        const params: Array<string | number> = [];

        if (companyId) {
            query += ' AND (e_pk.pr_company_id = ? OR (e_pk.id IS NULL AND e_biz.pr_company_id = ?))';
            params.push(companyId, companyId);
        }

        if (employeeId) {
            query += ' AND p.pr_employee_id = ?';
            params.push(employeeId);
        }

        if (departmentId) {
            query += ' AND (e_pk.pr_department_id = ? OR (e_pk.id IS NULL AND e_biz.pr_department_id = ?))';
            params.push(departmentId, departmentId);
        }

        if (status) {
            query += ' AND p.pr_status = ?';
            params.push(status);
        }

        if (startDate) {
            query += ' AND p.pr_date >= ?';
            params.push(startDate);
        }

        if (endDate) {
            query += ' AND p.pr_date <= ?';
            params.push(endDate);
        }

        query += ' ORDER BY p.pr_date DESC, p.pr_created_at DESC';

        const [rows] = await pool.query<RowDataPacket[]>(query, params);

        const res = NextResponse.json({ success: true, data: rows });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error fetching permissions:', error);
        const res = NextResponse.json(
            { success: false, message: error.message },
            { status: 500 }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

// POST - Create a new permission entry
export async function POST(request: NextRequest) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        const canCreate =
            (await checkPermission(user, 'PERMISSIONS', 'create')) ||
            (await checkPermission(user, 'ATTENDANCE', 'create')) ||
            (await checkPermission(user, 'MY_LEAVE', 'create')) ||
            (await checkPermission(user, 'LEAVE_REQUEST', 'create'));
        if (!canCreate) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        const body = await request.json();
        let {
            pr_employee_id,
            pr_date,
            pr_from_time,
            pr_to_time,
            pr_duration_minutes,
            pr_reason,
            pr_permission_category_id,
            pr_status = 'APPROVED'
        } = body;

        if (!pr_employee_id || !pr_date) {
            return NextResponse.json(
                { success: false, message: 'Employee ID and date are required' },
                { status: 400 }
            );
        }

        // --- OVERNIGHT SHIFT LOGICAL DATE MAPPING ---
        // If an employee applies for an early morning permission (e.g. 01:00 AM) that technically
        // belongs to the previous calendar day's night shift, automatically overwrite pr_date.
        if (pr_from_time && pr_date && pr_employee_id) {
            const reqFromMins = timeToMinutes(pr_from_time);
            
            // If the permission starts between Midnight (0) and 12:00 PM (720)
            if (reqFromMins >= 0 && reqFromMins <= 720) {
                // Determine the previous calendar date without local-timezone drift
                const cleanPermDate = typeof pr_date === 'string' ? pr_date.split('T')[0] : String(pr_date);
                const prevDateStr = shiftYMD(cleanPermDate, -1);
                
                // Check if they were scheduled for a cross-midnight shift on the previous day
                const prevShift = await getEmployeeShiftForDate(pr_employee_id, prevDateStr);
                
                if (prevShift) {
                    const shiftStartMins = timeToMinutes(prevShift.pr_start_time);
                    const shiftEndMins = timeToMinutes(prevShift.pr_end_time);
                    
                    // Is this explicitly a night shift OR does the end time cross midnight (e.g., 18:00 to 06:00)?
                    const isCrossMidnight = prevShift.pr_is_night_shift || (shiftEndMins < shiftStartMins);
                    
                    if (isCrossMidnight) {
                        // In a cross-midnight shift, the shift end time in minutes (e.g. 06:00 AM = 360) 
                        // is absolute since the day breaks. If requested time happens before the shift ends...
                        if (reqFromMins <= shiftEndMins) {
                            console.log(`[Permission Override] Mapping permission from ${pr_date} to logical shift date ${prevDateStr} for employee ${pr_employee_id}`);
                            pr_date = prevDateStr;
                        }
                    }
                }
            }
        }

        // --- OVERLAPPING TIMINGS VALIDATION ---
        if (pr_from_time && pr_to_time && pr_status !== 'REJECTED') {
            const resolvedDateStr = typeof pr_date === 'string' ? pr_date.split('T')[0] : pr_date;
            const [existingPerms]: any = await pool.query(
                `SELECT pr_permission_id, pr_from_time, pr_to_time 
                 FROM pr_permission_entry 
                 WHERE pr_employee_id = ? 
                   AND pr_date = ? 
                   AND pr_status != 'REJECTED'`,
                [pr_employee_id, resolvedDateStr]
            );

            for (const perm of existingPerms) {
                if (pr_from_time < perm.pr_to_time && pr_to_time > perm.pr_from_time) {
                    const res = NextResponse.json({
                        success: false,
                        message: `Timing overlaps with an existing permission (${perm.pr_from_time} - ${perm.pr_to_time})`
                    }, { status: 400 });
                    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                    res.headers.set('Pragma', 'no-cache');
                    res.headers.set('Expires', '0');
                    return res;
                }
            }
        }

        // 1. Validate Limit Checks
        if (pr_permission_category_id) {
            // Get Category Limits
            const [limits] = await pool.query<RowDataPacket[]>(
                'SELECT pr_max_minutes_per_month, pr_max_count_per_month FROM pr_permission_master WHERE pr_permission_id = ? AND pr_is_active = 1',
                [pr_permission_category_id]
            );

            if (limits.length > 0) {
                const maxMinutes = limits[0].pr_max_minutes_per_month;
                const maxCount = limits[0].pr_max_count_per_month;
                const reqDate = new Date(pr_date);
                const startOfMonth = new Date(reqDate.getFullYear(), reqDate.getMonth(), 1).toISOString().slice(0, 10);
                const endOfMonth = new Date(reqDate.getFullYear(), reqDate.getMonth() + 1, 0).toISOString().slice(0, 10);

                // Get Current Usage
                const [usage] = await pool.query<RowDataPacket[]>(`
                    SELECT 
                        COUNT(*) as count, 
                        COALESCE(SUM(pr_duration_minutes), 0) as total_minutes 
                    FROM pr_permission_entry 
                    WHERE pr_employee_id = ? 
                    AND pr_permission_category_id = ?
                    AND pr_status != 'REJECTED'
                    AND pr_date BETWEEN ? AND ?
                `, [pr_employee_id, pr_permission_category_id, startOfMonth, endOfMonth]);

                const currentCount = usage[0].count;
                const currentMinutes = Number(usage[0].total_minutes);
                const requestedMinutes = pr_duration_minutes || 0;

                if (currentCount >= maxCount) {
                    const res = NextResponse.json({
                        success: false,
                        message: `Monthly permission count limit exceeded (${currentCount}/${maxCount})`
                    }, { status: 400 });
                    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                    res.headers.set('Pragma', 'no-cache');
                    res.headers.set('Expires', '0');
                    return res;
                }

                if ((currentMinutes + requestedMinutes) > maxMinutes) {
                    const res = NextResponse.json({
                        success: false,
                        message: `Monthly permission duration limit exceeded (${currentMinutes + requestedMinutes}/${maxMinutes} mins)`
                    }, { status: 400 });
                    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                    res.headers.set('Pragma', 'no-cache');
                    res.headers.set('Expires', '0');
                    return res;
                }
            }
        }

        const [result] = await pool.query<ResultSetHeader>(
            `INSERT INTO pr_permission_entry 
       (pr_employee_id, pr_date, pr_from_time, pr_to_time, pr_duration_minutes, pr_reason, pr_permission_category_id, pr_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                pr_employee_id,
                pr_date,
                pr_from_time,
                pr_to_time,
                pr_duration_minutes || 0,
                pr_reason,
                pr_permission_category_id || null,
                pr_status
            ]
        );

        try {
            const [empRows] = await pool.query<RowDataPacket[]>(
                'SELECT pr_company_id FROM pr_employee_master WHERE id = ? OR pr_employee_id = ? LIMIT 1',
                [pr_employee_id, pr_employee_id]
            );
            const empCompanyId = empRows[0]?.pr_company_id ? Number(empRows[0].pr_company_id) : (user?.companyId ? Number(user.companyId) : null);
            const [newPermRows] = await pool.query<RowDataPacket[]>(
                'SELECT * FROM pr_permission_entry WHERE pr_permission_id = ? LIMIT 1',
                [result.insertId]
            );
            await logActivity(
                empCompanyId,
                'Permission Entry',
                'pr_permission_entry',
                result.insertId,
                'INSERT',
                null,
                newPermRows[0] || { pr_permission_id: result.insertId, pr_employee_id, pr_date, pr_from_time, pr_to_time, pr_duration_minutes: pr_duration_minutes || 0, pr_reason, pr_permission_category_id: pr_permission_category_id || null, pr_status },
                user?.userId ? String(user.userId) : (user?.username || 'SYSTEM'),
                Number(pr_employee_id) || null,
                'pr_permission_entry_activity_logs'
            );
        } catch (logErr) {
            console.error('[ActivityLogger] Failed to log permission entry INSERT:', logErr);
        }

        if (String(pr_status || '').toUpperCase() === 'APPROVED') {
            try {
                await syncApprovedPermissionToAttendance({
                    employeeId: pr_employee_id,
                    date: pr_date,
                    fromTime: pr_from_time,
                    toTime: pr_to_time,
                    durationMinutes: pr_duration_minutes,
                });
            } catch (syncErr) {
                console.error('[PermissionSync] Failed to apply approved permission to attendance (POST):', syncErr);
            }
        }

        const res = NextResponse.json({
            success: true,
            message: 'Permission created successfully',
            data: { pr_permission_id: result.insertId }
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error creating permission:', error);
        const res = NextResponse.json(
            { success: false, message: error.message },
            { status: 500 }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

// PUT - Update permission status
export async function PUT(request: NextRequest) {
    try {
        const body = await request.json();
        const {
            pr_permission_id,
            pr_status,
            pr_reason,
            pr_rejection_reason,
            pr_from_time,
            pr_to_time,
            pr_duration_minutes,
            pr_date,
            pr_permission_category_id
        } = body;

        const normalizedStatus = pr_status ? String(pr_status).toUpperCase() : undefined;
        if (normalizedStatus && !['PENDING', 'APPROVED', 'REJECTED'].includes(normalizedStatus)) {
            return NextResponse.json(
                { success: false, message: 'Invalid permission status' },
                { status: 400 }
            );
        }

        if (!pr_permission_id) {
            return NextResponse.json(
                { success: false, message: 'Permission ID is required' },
                { status: 400 }
            );
        }

        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        if (!(await checkPermission(user, 'PERMISSIONS', 'edit')) && !(await checkPermission(user, 'LEAVE_REQUEST', 'edit'))) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        const oldData = await fetchPermissionEntryWithCompany(pr_permission_id);

        if (!oldData) {
            return NextResponse.json(
                { success: false, message: 'Permission record not found' },
                { status: 404 }
            );
        }

        const targetEmployeeId = oldData.pr_employee_id;
        const targetDate = pr_date || oldData.pr_date;
        const targetFromTime = pr_from_time || oldData.pr_from_time;

        // --- OVERNIGHT SHIFT LOGICAL DATE MAPPING ---
        let resolvedDate = targetDate;
        if (targetFromTime && targetDate && targetEmployeeId) {
            const reqFromMins = timeToMinutes(targetFromTime);
            
            // If the permission starts between Midnight (0) and 12:00 PM (720)
            if (reqFromMins >= 0 && reqFromMins <= 720) {
                // Determine the previous calendar date without local-timezone drift
                const cleanTargetDate = typeof targetDate === 'string'
                    ? targetDate.split('T')[0]
                    : new Date(targetDate).toISOString().split('T')[0];
                const prevDateStr = shiftYMD(cleanTargetDate, -1);
                
                // Check if they were scheduled for a cross-midnight shift on the previous day
                const prevShift = await getEmployeeShiftForDate(targetEmployeeId, prevDateStr);
                
                if (prevShift) {
                    const shiftStartMins = timeToMinutes(prevShift.pr_start_time);
                    const shiftEndMins = timeToMinutes(prevShift.pr_end_time);
                    
                    // Is this explicitly a night shift OR does the end time cross midnight (e.g., 18:00 to 06:00)?
                    const isCrossMidnight = prevShift.pr_is_night_shift || (shiftEndMins < shiftStartMins);
                    
                    if (isCrossMidnight) {
                        // In a cross-midnight shift, the shift end time in minutes (e.g. 06:00 AM = 360) 
                        // is absolute since the day breaks. If requested time happens before the shift ends...
                        if (reqFromMins <= shiftEndMins) {
                            console.log(`[Permission Override PUT] Mapping permission from ${targetDate} to logical shift date ${prevDateStr} for employee ${targetEmployeeId}`);
                            resolvedDate = prevDateStr;
                        }
                    }
                }
            }
        }

        // --- OVERLAPPING TIMINGS VALIDATION ---
        const statusToCheck = normalizedStatus || oldData.pr_status;
        const targetToTime = pr_to_time || oldData.pr_to_time;
        if (statusToCheck !== 'REJECTED' && targetFromTime && targetToTime) {
            const resolvedDateStr = typeof resolvedDate === 'string' ? resolvedDate.split('T')[0] : resolvedDate;
            const [existingPerms]: any = await pool.query(
                `SELECT pr_permission_id, pr_from_time, pr_to_time 
                 FROM pr_permission_entry 
                 WHERE pr_employee_id = ? 
                   AND pr_date = ? 
                   AND pr_status != 'REJECTED'
                   AND pr_permission_id != ?`,
                [targetEmployeeId, resolvedDateStr, pr_permission_id]
            );

            for (const perm of existingPerms) {
                if (targetFromTime < perm.pr_to_time && targetToTime > perm.pr_from_time) {
                    const res = NextResponse.json({
                        success: false,
                        message: `Timing overlaps with an existing permission (${perm.pr_from_time} - ${perm.pr_to_time})`
                    }, { status: 400 });
                    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                    res.headers.set('Pragma', 'no-cache');
                    res.headers.set('Expires', '0');
                    return res;
                }
            }
        }

        // Limit Checks
        const categoryIdToCheck = pr_permission_category_id !== undefined ? pr_permission_category_id : oldData.pr_permission_category_id;
        const durationToCheck = pr_duration_minutes !== undefined ? pr_duration_minutes : oldData.pr_duration_minutes;
        const dateToCheck = resolvedDate ? (typeof resolvedDate === 'string' ? resolvedDate.split('T')[0] : resolvedDate) : oldData.pr_date;
        
        if (statusToCheck !== 'REJECTED' && categoryIdToCheck) {
            // Get Category Limits
            const [limits] = await pool.query<RowDataPacket[]>(
                'SELECT pr_max_minutes_per_month, pr_max_count_per_month FROM pr_permission_master WHERE pr_permission_id = ? AND pr_is_active = 1',
                [categoryIdToCheck]
            );

            if (limits.length > 0) {
                const maxMinutes = limits[0].pr_max_minutes_per_month;
                const maxCount = limits[0].pr_max_count_per_month;
                const reqDate = new Date(dateToCheck);
                const startOfMonth = new Date(reqDate.getFullYear(), reqDate.getMonth(), 1).toISOString().slice(0, 10);
                const endOfMonth = new Date(reqDate.getFullYear(), reqDate.getMonth() + 1, 0).toISOString().slice(0, 10);

                // Get Current Usage, excluding the record being edited
                const [usage] = await pool.query<RowDataPacket[]>(`
                    SELECT 
                        COUNT(*) as count, 
                        COALESCE(SUM(pr_duration_minutes), 0) as total_minutes 
                    FROM pr_permission_entry 
                    WHERE pr_employee_id = ? 
                    AND pr_permission_category_id = ?
                    AND pr_status != 'REJECTED'
                    AND pr_permission_id != ?
                    AND pr_date BETWEEN ? AND ?
                `, [targetEmployeeId, categoryIdToCheck, pr_permission_id, startOfMonth, endOfMonth]);

                const currentCount = usage[0].count;
                const currentMinutes = Number(usage[0].total_minutes);
                const requestedMinutes = durationToCheck || 0;

                if (currentCount >= maxCount) {
                    const res = NextResponse.json({
                        success: false,
                        message: `Monthly permission count limit exceeded (${currentCount}/${maxCount})`
                    }, { status: 400 });
                    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                    res.headers.set('Pragma', 'no-cache');
                    res.headers.set('Expires', '0');
                    return res;
                }

                if ((currentMinutes + requestedMinutes) > maxMinutes) {
                    const res = NextResponse.json({
                        success: false,
                        message: `Monthly permission duration limit exceeded (${currentMinutes + requestedMinutes}/${maxMinutes} mins)`
                    }, { status: 400 });
                    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                    res.headers.set('Pragma', 'no-cache');
                    res.headers.set('Expires', '0');
                    return res;
                }
            }
        }

        const updates: string[] = [];
        const params: unknown[] = [];

        if (normalizedStatus) {
            updates.push('pr_status = ?');
            params.push(normalizedStatus);

            if (normalizedStatus === 'APPROVED' || normalizedStatus === 'REJECTED') {
                const parsedApproverId =
                    authenticated && user?.userId !== undefined && user?.userId !== null && !Number.isNaN(Number(user.userId))
                        ? Number(user.userId)
                        : null;
                updates.push('pr_approved_by = ?', 'pr_approved_at = NOW()');
                params.push(parsedApproverId);
            } else {
                updates.push('pr_approved_by = NULL', 'pr_approved_at = NULL');
            }
        }

        const trimmedRejectionReason =
            typeof pr_rejection_reason === 'string' ? pr_rejection_reason.trim() : '';
        let resolvedReason: string | undefined = pr_reason;
        if (normalizedStatus === 'REJECTED' && trimmedRejectionReason) {
            const baseReason = (resolvedReason !== undefined ? String(resolvedReason) : String(oldData.pr_reason || ''))
                .replace(/\s*\[Rejection Reason:[^\]]*\]/g, '')
                .trim();
            resolvedReason = baseReason
                ? `${baseReason} [Rejection Reason: ${trimmedRejectionReason}]`
                : `[Rejection Reason: ${trimmedRejectionReason}]`;
        }

        if (resolvedReason !== undefined) {
            updates.push('pr_reason = ?');
            params.push(resolvedReason);
        }
        if (pr_from_time) {
            updates.push('pr_from_time = ?');
            params.push(pr_from_time);
        }
        if (pr_to_time) {
            updates.push('pr_to_time = ?');
            params.push(pr_to_time);
        }
        if (pr_duration_minutes !== undefined) {
            updates.push('pr_duration_minutes = ?');
            params.push(pr_duration_minutes);
        }
        if (pr_date) {
            updates.push('pr_date = ?');
            params.push(resolvedDate);
        }
        if (pr_permission_category_id !== undefined) {
            updates.push('pr_permission_category_id = ?');
            params.push(pr_permission_category_id);
        }

        if (updates.length === 0) {
            return NextResponse.json(
                { success: false, message: 'No fields to update' },
                { status: 400 }
            );
        }

        params.push(pr_permission_id);

        await pool.query(
            `UPDATE pr_permission_entry SET ${updates.join(', ')} WHERE pr_permission_id = ?`,
            params
        );

        const newData = await fetchPermissionEntryWithCompany(pr_permission_id);

        if (oldData && newData) {
            await logActivity(
                oldData.pr_company_id,
                'Permission Entry',
                'pr_permission_entry',
                pr_permission_id,
                'UPDATE',
                oldData,
                newData,
                authenticated && user?.userId ? String(user.userId) : (user?.username || 'SYSTEM'),
                oldData.pr_employee_id,
                'pr_permission_entry_activity_logs'
            );
        }

        if (newData && String(newData.pr_status || '').toUpperCase() === 'APPROVED') {
            try {
                await syncApprovedPermissionToAttendance({
                    employeeId: newData.pr_employee_id,
                    date: newData.pr_date,
                    fromTime: newData.pr_from_time,
                    toTime: newData.pr_to_time,
                    durationMinutes: newData.pr_duration_minutes,
                });
            } catch (syncErr) {
                console.error('[PermissionSync] Failed to apply approved permission to attendance (PUT):', syncErr);
            }
        }

        const res = NextResponse.json({
            success: true,
            message: 'Permission updated successfully'
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: unknown) {
        console.error('Error updating permission:', error);
        const res = NextResponse.json(
            { success: false, message: 'Failed to update permission' },
            { status: 500 }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

// DELETE - Delete a permission entry
export async function DELETE(request: NextRequest) {
    try {
        const { searchParams } = new URL(request.url);
        const permissionId = searchParams.get('id');

        if (!permissionId) {
            return NextResponse.json(
                { success: false, message: 'Permission ID is required' },
                { status: 400 }
            );
        }

        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        if (!(await checkPermission(user, 'PERMISSIONS', 'delete'))) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        const oldData = await fetchPermissionEntryWithCompany(permissionId);

        await pool.query('DELETE FROM pr_permission_entry WHERE pr_permission_id = ?', [permissionId]);

        if (oldData) {
            await logActivity(
                oldData.pr_company_id,
                'Permission Entry',
                'pr_permission_entry',
                permissionId,
                'DELETE',
                oldData,
                null,
                authenticated && user?.userId ? String(user.userId) : (user?.username || 'SYSTEM'),
                oldData.pr_employee_id,
                'pr_permission_entry_activity_logs'
            );
        }

        const res = NextResponse.json({
            success: true,
            message: 'Permission deleted successfully'
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error deleting permission:', error);
        const res = NextResponse.json(
            { success: false, message: error.message },
            { status: 500 }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}
