import 'server-only';
import { NextResponse } from 'next/server';
import pool from '@/lib/db';
import {
    getHolidays,
    getHolidaySummary,
    getHolidayById,
    checkDuplicateHoliday,
    createHoliday,
    updateHoliday,
    deleteHoliday
} from '@/lib/db-holidays';
import { verifyAuth, checkPermission } from '../utils/auth';
import { logActivity, logActivityBatch, ActivityLogBatchItem } from '@/lib/activity-logger';
import { RowDataPacket } from 'mysql2';
import {
    normalizeHolidayDateStr,
    holidayStatusAndDetail,
    doesHolidayApplyToDepartment,
    isHolidayWeekOff,
    hasAttendancePunchTime,
} from '@/lib/holiday-utils';

async function syncHolidayToAttendance(
    companyId: number,
    dateStr: string,
    holidayName: string,
    branch: string,
    holidaySession: 'FULL_DAY' | 'MORNING_HALF' | 'EVENING_HALF' = 'FULL_DAY'
) {
    const cleanDate = normalizeHolidayDateStr(dateStr);
    if (!cleanDate) return;

    const { status: statusToSet, detail: baseDetail } = holidayStatusAndDetail(holidayName);
    const sessionSuffix =
        holidaySession === 'MORNING_HALF'
            ? ' (Morning Half)'
            : holidaySession === 'EVENING_HALF'
              ? ' (Evening Half)'
              : '';
    const detailToSet = `${baseDetail}${sessionSuffix}`;

    // 1. Inspect employees and existing attendance rows for this company & date in parallel
    const [empRows] = await pool.query<RowDataPacket[]>(`
        SELECT
            e.id,
            e.pr_employee_id,
            e.pr_date_of_joining,
            d.pr_department_name,
            COALESCE(NULLIF(comp.pr_full_day_hours, 0), 0) AS fullDayHours
        FROM pr_employee_master e
        LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
        LEFT JOIN pr_company_master comp ON comp.pr_company_id = e.pr_company_id
        WHERE e.pr_company_id = ?
          AND (e.pr_is_active = 1 OR e.pr_is_active IS NULL)
          AND (e.pr_employee_type IS NULL OR e.pr_employee_type != 'DRIVER')
          AND (e.pr_date_of_joining IS NULL OR DATE(e.pr_date_of_joining) <= ?)
    `, [companyId, cleanDate]);

    const matchingEmps = empRows.filter((e) =>
        doesHolidayApplyToDepartment(branch, e.pr_department_name)
    );
    if (matchingEmps.length === 0) return;

    const [attRows] = await pool.query<RowDataPacket[]>(`
        SELECT pr_attendance_id, pr_employee_id, pr_status, pr_check_in, pr_check_out
        FROM pr_attendance
        WHERE pr_company_id = ?
          AND pr_attendance_date = ?
    `, [companyId, cleanDate]);

    const existingEmpIds = new Set<string>();
    const attIdsToUpdate: number[] = [];
    const matchingEmpKeySet = new Set<string>();
    for (const e of matchingEmps) {
        if (e.id != null) matchingEmpKeySet.add(String(e.id));
        if (e.pr_employee_id != null && e.pr_employee_id !== '') matchingEmpKeySet.add(String(e.pr_employee_id));
    }

    for (const row of attRows) {
        if (row.pr_employee_id != null) existingEmpIds.add(String(row.pr_employee_id));
        if (!matchingEmpKeySet.has(String(row.pr_employee_id))) continue;
        if (hasAttendancePunchTime(row.pr_check_in) || hasAttendancePunchTime(row.pr_check_out)) continue;

        const st = String(row.pr_status || '').toUpperCase().trim();
        if (['ABSENT', 'MISSING', 'NOT_RECORDED', 'HOLIDAY', 'WEEK_OFF', ''].includes(st)) {
            attIdsToUpdate.push(Number(row.pr_attendance_id));
        }
    }

    if (attIdsToUpdate.length > 0) {
        await pool.query(
            `UPDATE pr_attendance
             SET pr_status = ?, pr_attendance_detail = ?
             WHERE pr_attendance_id IN (?)`,
            [statusToSet, detailToSet, attIdsToUpdate]
        );
    }

    // 2. Insert missing attendance rows so Day / Week / Month / Report queries reflect the holiday immediately
    const missingValues: any[] = [];
    for (const e of matchingEmps) {
        const hasExisting =
            (e.id != null && existingEmpIds.has(String(e.id))) ||
            (e.pr_employee_id != null && e.pr_employee_id !== '' && existingEmpIds.has(String(e.pr_employee_id)));
        if (hasExisting) continue;

        const empAttKey = e.pr_employee_id != null && e.pr_employee_id !== '' ? e.pr_employee_id : e.id;
        missingValues.push([
            empAttKey,
            companyId,
            cleanDate,
            statusToSet,
            detailToSet,
            Number(e.fullDayHours ),
            'HOLIDAY_SYNC',
        ]);
    }

    if (missingValues.length > 0) {
        await pool.query(
            `INSERT IGNORE INTO pr_attendance (
                pr_employee_id,
                pr_company_id,
                pr_attendance_date,
                pr_status,
                pr_attendance_detail,
                pr_full_day_hours,
                pr_created_by
            ) VALUES ?`,
            [missingValues]
        );
        try {
            const insertedEmpKeys = missingValues.map((v) => v[0]);
            const [insertedAttRows] = await pool.query<RowDataPacket[]>(
                `SELECT * FROM pr_attendance
                 WHERE pr_company_id = ? AND DATE(pr_attendance_date) = ? AND pr_employee_id IN (?)`,
                [companyId, cleanDate, insertedEmpKeys]
            );
            const attLogs: ActivityLogBatchItem[] = (insertedAttRows || []).map((r: any) => ({
                companyId,
                moduleName: 'Holiday Calendar',
                tableName: 'pr_attendance',
                recordId: r.pr_attendance_id,
                actionType: 'INSERT',
                oldData: null,
                newData: r,
                changedBy: 'HOLIDAY_SYNC',
                employeeId: r.pr_employee_id,
                logTableName: 'pr_attendance_activity_logs'
            }));
            if (attLogs.length > 0) {
                await logActivityBatch(attLogs);
            }
        } catch (logErr) {
            console.error('[ActivityLogger] Failed to log holiday attendance INSERTs:', logErr);
        }
    }
}

async function revertAndResyncHolidayDate(
    companyId: number,
    dateStr: string,
    branch: string,
    holidayName: string
) {
    const cleanDate = normalizeHolidayDateStr(dateStr);
    if (!cleanDate) return;

    const targetStatus = isHolidayWeekOff(holidayName) ? 'WEEK_OFF' : 'HOLIDAY';

    const [empRows] = await pool.query<RowDataPacket[]>(`
        SELECT e.id, e.pr_employee_id, d.pr_department_name
        FROM pr_employee_master e
        LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
        WHERE e.pr_company_id = ?
    `, [companyId]);

    const matchingEmpKeySet = new Set<string>();
    for (const e of empRows) {
        if (!doesHolidayApplyToDepartment(branch, e.pr_department_name)) continue;
        if (e.id != null) matchingEmpKeySet.add(String(e.id));
        if (e.pr_employee_id != null && e.pr_employee_id !== '') matchingEmpKeySet.add(String(e.pr_employee_id));
    }

    const [attRows] = await pool.query<RowDataPacket[]>(`
        SELECT pr_attendance_id, pr_employee_id, pr_status, pr_check_in, pr_check_out, pr_created_by
        FROM pr_attendance
        WHERE pr_company_id = ?
          AND pr_attendance_date = ?
          AND pr_status = ?
    `, [companyId, cleanDate, targetStatus]);

    const idsToDelete: number[] = [];
    const idsToRevert: number[] = [];

    for (const row of attRows) {
        if (matchingEmpKeySet.size > 0 && !matchingEmpKeySet.has(String(row.pr_employee_id))) continue;
        if (hasAttendancePunchTime(row.pr_check_in) || hasAttendancePunchTime(row.pr_check_out)) continue;

        if (row.pr_created_by === 'HOLIDAY_SYNC') {
            idsToDelete.push(Number(row.pr_attendance_id));
        } else {
            idsToRevert.push(Number(row.pr_attendance_id));
        }
    }

    if (idsToDelete.length > 0) {
        await pool.query(`DELETE FROM pr_attendance WHERE pr_attendance_id IN (?)`, [idsToDelete]);
    }
    if (idsToRevert.length > 0) {
        await pool.query(
            `UPDATE pr_attendance SET pr_status = 'ABSENT', pr_attendance_detail = NULL WHERE pr_attendance_id IN (?)`,
            [idsToRevert]
        );
    }

    // Re-apply any other still-active holidays on the same company & date (e.g., if 'IT' was deleted while 'ALL' remains)
    const [remainingHolidays] = await pool.query<RowDataPacket[]>(`
        SELECT pr_holiday_name, pr_applicable_branch
        FROM pr_holiday_master
        WHERE pr_company_id = ?
          AND pr_holiday_date = ?
          AND pr_is_active = 1
        ORDER BY CASE WHEN pr_applicable_branch IN ('ALL', 'Entire Company') THEN 0 ELSE 1 END ASC
    `, [companyId, cleanDate]);

    for (const rh of remainingHolidays) {
        await syncHolidayToAttendance(
            companyId,
            cleanDate,
            String(rh.pr_holiday_name || ''),
            String(rh.pr_applicable_branch || 'ALL')
        );
    }
}

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    // Allow local desktop/service calls if token exists or local mode
    if (!authenticated) {
        return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }

    const isSelfServiceEmployee = Boolean((user as any)?.employeeId || (user as any)?.employee_id);
    const hasPermissionFlag = 
        (await checkPermission(user, 'HOLIDAY', 'view')) || 
        (await checkPermission(user, 'LEAVE_ALLOCATION', 'view')) ||
        (await checkPermission(user, 'MY_LEAVE', 'view')) ||
        (await checkPermission(user, 'LEAVE_REQUEST', 'view')) ||
        isSelfServiceEmployee;
    if (!hasPermissionFlag) {
        return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const companyIdParam = searchParams.get('companyId') || searchParams.get('company_id');
        const companyId = companyIdParam ? parseInt(companyIdParam) : undefined;
        const yearParam = searchParams.get('year');
        const year = yearParam ? parseInt(yearParam) : new Date().getFullYear();
        const monthParam = searchParams.get('month');
        const month = monthParam && parseInt(monthParam, 10) > 0 && parseInt(monthParam, 10) <= 12 
            ? parseInt(monthParam, 10) 
            : undefined;
        const search = searchParams.get('search') || undefined;
        const type = (searchParams.get('type') as 'PAID' | 'UNPAID') || undefined;
        const id = searchParams.get('id');

        if (id) {
            const holiday = await getHolidayById(parseInt(id));
            return NextResponse.json({ success: true, data: holiday ? [holiday] : [] });
        }

        const [holidays, summary] = await Promise.all([
            getHolidays({ companyId, year, month, search, type }),
            getHolidaySummary(companyId, year, month)
        ]);

        const res = NextResponse.json({
            success: true,
            data: holidays,
            summary
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        return res;
    } catch (error: any) {
        console.error('Error fetching holidays:', error);
        return NextResponse.json(
            { success: false, message: 'Error fetching holidays', error: error.message },
            { status: 500 }
        );
    }
}

export async function POST(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = 
        (await checkPermission(user, 'HOLIDAY', 'create')) || 
        (await checkPermission(user, 'LEAVE_ALLOCATION', 'create'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
    }

    try {
        const body = await request.json();
        const {
            pr_company_id,
            pr_holiday_name,
            pr_holiday_date,
            pr_holiday_type,
            pr_holiday_session,
            pr_applicable_branch,
            pr_description
        } = body;

        const fromDateStr = (body.pr_from_date || pr_holiday_date || '').trim();
        const toDateStr = (body.pr_to_date || fromDateStr || '').trim();

        if (!pr_company_id) {
            return NextResponse.json({ success: false, message: 'Company is required' }, { status: 400 });
        }
        if (!pr_holiday_name || !pr_holiday_name.trim()) {
            return NextResponse.json({ success: false, message: 'Holiday name is required' }, { status: 400 });
        }
        if (!fromDateStr) {
            return NextResponse.json({ success: false, message: 'Holiday Date (From Date) is required' }, { status: 400 });
        }
        const holidayType = pr_holiday_type && ['PAID', 'UNPAID'].includes(pr_holiday_type) ? pr_holiday_type : 'PAID';

        const companyId = parseInt(pr_company_id);
        const branch = (pr_applicable_branch || 'ALL').trim();
        const currentUserId = user?.userId || user?.pr_user_id || user?.id || 'SYSTEM';

        // Calculate all dates in the range
        const startD = new Date(`${fromDateStr}T00:00:00Z`);
        const endD = new Date(`${toDateStr}T00:00:00Z`);

        if (isNaN(startD.getTime()) || isNaN(endD.getTime())) {
            return NextResponse.json({ success: false, message: 'Invalid From or To date format' }, { status: 400 });
        }
        if (startD > endD) {
            return NextResponse.json({ success: false, message: 'From Date cannot be later than To Date' }, { status: 400 });
        }

        const diffDays = Math.round((endD.getTime() - startD.getTime()) / (1000 * 3600 * 24));
        if (diffDays > 60) {
            return NextResponse.json({ success: false, message: 'Date range cannot exceed 60 days' }, { status: 400 });
        }

        const dateList: string[] = [];
        const curr = new Date(startD);
        while (curr <= endD) {
            dateList.push(curr.toISOString().slice(0, 10));
            curr.setUTCDate(curr.getUTCDate() + 1);
        }

        const requestedSession = ['FULL_DAY', 'MORNING_HALF', 'EVENING_HALF'].includes(pr_holiday_session)
            ? (pr_holiday_session as 'FULL_DAY' | 'MORNING_HALF' | 'EVENING_HALF')
            : 'FULL_DAY';
        const holidaySession: 'FULL_DAY' | 'MORNING_HALF' | 'EVENING_HALF' =
            dateList.length > 1 ? 'FULL_DAY' : requestedSession;

        const createdIds: number[] = [];
        const skippedDuplicates: string[] = [];

        for (const dateStr of dateList) {
            const isDuplicate = await checkDuplicateHoliday(companyId, dateStr, branch);
            if (isDuplicate) {
                skippedDuplicates.push(dateStr);
                continue;
            }

            const holidayId = await createHoliday({
                pr_company_id: companyId,
                pr_holiday_name: pr_holiday_name.trim(),
                pr_holiday_date: dateStr,
                pr_holiday_type: holidayType,
                pr_holiday_session: holidaySession,
                pr_applicable_branch: branch,
                pr_description,
                pr_created_by: String(currentUserId)
            });
            createdIds.push(holidayId);

            await logActivity(
                companyId,
                'Holiday Calendar',
                'pr_holiday_master',
                holidayId,
                'INSERT',
                null,
                {
                    pr_holiday_id: holidayId,
                    pr_company_id: companyId,
                    pr_holiday_name: pr_holiday_name.trim(),
                    pr_holiday_date: dateStr,
                    pr_holiday_type: holidayType,
                    pr_holiday_session: holidaySession,
                    pr_applicable_branch: branch,
                    pr_description
                },
                String(currentUserId),
                null,
                'pr_holiday_master_activity_logs'
            );

            // Auto-sync attendance records (update empty rows and insert missing rows) for matching employees
            try {
                await syncHolidayToAttendance(
                    companyId,
                    dateStr,
                    pr_holiday_name.trim(),
                    branch,
                    holidaySession
                );
            } catch (attErr) {
                console.error(`Failed to sync holiday to attendance for ${dateStr}:`, attErr);
            }
        }

        if (createdIds.length === 0 && skippedDuplicates.length > 0) {
            return NextResponse.json(
                {
                    success: false,
                    message: `Holiday(s) already configured for date(s): ${skippedDuplicates.join(', ')} (Branch: '${branch}').`
                },
                { status: 409 }
            );
        }

        return NextResponse.json(
            {
                success: true,
                message: createdIds.length === 1 
                    ? `${pr_holiday_name} allocated successfully for ${dateList[0]}.`
                    : `${pr_holiday_name} allocated successfully for ${createdIds.length} days (${dateList[0]} to ${dateList[dateList.length - 1]}).${skippedDuplicates.length > 0 ? ` (${skippedDuplicates.length} dates skipped as duplicates)` : ''}`,
                holidayId: createdIds[0],
                createdCount: createdIds.length
            },
            { status: 201 }
        );
    } catch (error: any) {
        console.error('Error creating holiday:', error);
        return NextResponse.json(
            { success: false, message: 'Error creating holiday', error: error.message },
            { status: 500 }
        );
    }
}

export async function PUT(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = 
        (await checkPermission(user, 'HOLIDAY', 'edit')) || 
        (await checkPermission(user, 'LEAVE_ALLOCATION', 'edit'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
    }

    try {
        const body = await request.json();
        const {
            pr_holiday_id,
            pr_holiday_name,
            pr_holiday_date,
            pr_holiday_type,
            pr_holiday_session,
            pr_applicable_branch,
            pr_description
        } = body;

        if (!pr_holiday_id) {
            return NextResponse.json({ success: false, message: 'Holiday ID is required' }, { status: 400 });
        }
        if (!pr_holiday_name || !pr_holiday_name.trim()) {
            return NextResponse.json({ success: false, message: 'Holiday name is required' }, { status: 400 });
        }
        if (!pr_holiday_date) {
            return NextResponse.json({ success: false, message: 'Holiday date is required' }, { status: 400 });
        }
        if (!pr_holiday_type || !['PAID', 'UNPAID'].includes(pr_holiday_type)) {
            return NextResponse.json({ success: false, message: 'Holiday type must be PAID or UNPAID' }, { status: 400 });
        }

        const holidayId = parseInt(pr_holiday_id);
        const oldHoliday = await getHolidayById(holidayId);
        if (!oldHoliday) {
            return NextResponse.json({ success: false, message: 'Holiday not found' }, { status: 404 });
        }

        const branch = (pr_applicable_branch || 'ALL').trim();

        // Check for duplicate excluding this holiday ID
        const isDuplicate = await checkDuplicateHoliday(
            Number(oldHoliday.pr_company_id),
            pr_holiday_date,
            branch,
            holidayId
        );
        if (isDuplicate) {
            return NextResponse.json(
                {
                    success: false,
                    message: `Another holiday is already configured for date ${pr_holiday_date} and branch '${branch}'.`
                },
                { status: 409 }
            );
        }

        const currentUserId = user?.userId || user?.pr_user_id || user?.id || 'SYSTEM';
        const holidaySession: 'FULL_DAY' | 'MORNING_HALF' | 'EVENING_HALF' =
            ['FULL_DAY', 'MORNING_HALF', 'EVENING_HALF'].includes(pr_holiday_session)
                ? pr_holiday_session
                : 'FULL_DAY';

        const updated = await updateHoliday(holidayId, {
            pr_holiday_name,
            pr_holiday_date,
            pr_holiday_type,
            pr_holiday_session: holidaySession,
            pr_applicable_branch: branch,
            pr_description,
            pr_updated_by: String(currentUserId)
        });

        if (updated) {
            await logActivity(
                Number(oldHoliday.pr_company_id),
                'Holiday Calendar',
                'pr_holiday_master',
                holidayId,
                'UPDATE',
                oldHoliday,
                {
                    ...oldHoliday,
                    pr_holiday_name,
                    pr_holiday_date,
                    pr_holiday_type,
                    pr_holiday_session: holidaySession,
                    pr_applicable_branch: branch,
                    pr_description
                },
                String(currentUserId),
                null,
                'pr_holiday_master_activity_logs'
            );

            // Revert old holiday date/branch and sync updated holiday to matching employees
            try {
                const oldDateStr = normalizeHolidayDateStr(oldHoliday.pr_holiday_date);
                const newDateStr = normalizeHolidayDateStr(pr_holiday_date);
                const oldBranch = String(oldHoliday.pr_applicable_branch || 'ALL').trim();

                if (oldDateStr) {
                    await revertAndResyncHolidayDate(
                        Number(oldHoliday.pr_company_id),
                        oldDateStr,
                        oldBranch,
                        String(oldHoliday.pr_holiday_name || '')
                    );
                }

                await syncHolidayToAttendance(
                    Number(oldHoliday.pr_company_id),
                    newDateStr || oldDateStr,
                    String(pr_holiday_name || '').trim(),
                    branch,
                    holidaySession
                );
            } catch (attErr) {
                console.error('Failed to sync updated holiday to attendance:', attErr);
            }
        }

        return NextResponse.json({
            success: true,
            message: 'Holiday updated successfully'
        });
    } catch (error: any) {
        console.error('Error updating holiday:', error);
        return NextResponse.json(
            { success: false, message: 'Error updating holiday', error: error.message },
            { status: 500 }
        );
    }
}

export async function DELETE(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = 
        (await checkPermission(user, 'HOLIDAY', 'delete')) || 
        (await checkPermission(user, 'LEAVE_ALLOCATION', 'delete'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        let id = searchParams.get('id');

        if (!id) {
            try {
                const body = await request.json();
                id = body.pr_holiday_id || body.id;
            } catch {}
        }

        if (!id) {
            return NextResponse.json({ success: false, message: 'Holiday ID is required' }, { status: 400 });
        }

        const holidayId = parseInt(id);
        const oldHoliday = await getHolidayById(holidayId);
        if (!oldHoliday) {
            return NextResponse.json({ success: false, message: 'Holiday not found' }, { status: 404 });
        }

        const currentUserId = user?.userId || user?.pr_user_id || user?.id || 'SYSTEM';
        await deleteHoliday(holidayId, String(currentUserId));

        await logActivity(
            Number(oldHoliday.pr_company_id),
            'Holiday Calendar',
            'pr_holiday_master',
            holidayId,
            'DELETE',
            oldHoliday,
            { ...oldHoliday, pr_is_active: 0 },
            String(currentUserId),
            null,
            'pr_holiday_master_activity_logs'
        );

        // Revert attendance records for this deleted holiday date & branch (and re-apply overlapping holidays)
        try {
            const oldDateStr = normalizeHolidayDateStr(oldHoliday.pr_holiday_date);
            const oldBranch = String(oldHoliday.pr_applicable_branch || 'ALL').trim();
            if (oldDateStr) {
                await revertAndResyncHolidayDate(
                    Number(oldHoliday.pr_company_id),
                    oldDateStr,
                    oldBranch,
                    String(oldHoliday.pr_holiday_name || '')
                );
            }
        } catch (attErr) {
            console.error('Failed to revert holiday attendance on delete:', attErr);
        }

        return NextResponse.json({
            success: true,
            message: 'Holiday deleted successfully'
        });
    } catch (error: any) {
        console.error('Error deleting holiday:', error);
        return NextResponse.json(
            { success: false, message: 'Error deleting holiday', error: error.message },
            { status: 500 }
        );
    }
}
