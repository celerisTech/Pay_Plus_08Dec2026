import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader } from '@/lib/db';
import { verifyAuth, checkPermission } from '../utils/auth';
import { logActivity } from '@/lib/activity-logger';
import { formatDateYMD } from '@/lib/centralized-ot-calculator';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = (await checkPermission(user.userId, 'OT_RULES', 'view')) || (await checkPermission(user.userId, 'EMPLOYEE', 'view')) || (await checkPermission(user.userId, 'ATTENDANCE', 'view'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const companyId = searchParams.get('companyId');
    const employeeId = searchParams.get('employeeId');
    const historyEmployeeId = searchParams.get('historyEmployeeId');

    if (historyEmployeeId) {
        try {
            const [logs] = await pool.query<RowDataPacket[]>(
                `SELECT *
                 FROM pr_employee_master_activity_logs
                 WHERE (pr_employee_id = ? OR record_id = ?)
                   AND module_name = 'Overtime Rules'
                 LIMIT 50`,
                [historyEmployeeId, String(historyEmployeeId)]
            ).catch(() => [[] as RowDataPacket[]]);
            return Response.json({ success: true, activityLogs: logs });
        } catch {
            return Response.json({ success: true, activityLogs: [] });
        }
    }

    try {
        let query = `
            SELECT 
                r.pr_ot_rule_id,
                r.pr_company_id,
                r.pr_employee_id,
                DATE_FORMAT(r.pr_ot_date, '%Y-%m-%d') as pr_ot_date,
                DATE_FORMAT(r.pr_ot_date, '%Y-%m-%d') as pr_ot_date_str,
                r.pr_ot_applicable,
                r.pr_is_active,
                r.pr_min_working_hours,
                r.pr_max_ot_hours,
                r.pr_ot_rate_per_hour,
                r.pr_approval_required,
                r.pr_include_pre_shift_ot,
                r.pr_ot_interval_minutes,
                r.pr_created_at,
                r.pr_updated_at,
                c.pr_company_name,
                e.id as emp_db_id,
                COALESCE(e.pr_ot_applicable, 'NO') as emp_ot_applicable,
                e.pr_employee_code,
                e.pr_first_name,
                e.pr_middle_name,
                e.pr_last_name,
                e.pr_department_id
            FROM pr_overtime_rules r
            LEFT JOIN pr_company_master c ON r.pr_company_id = c.pr_company_id
            LEFT JOIN pr_employee_master e ON r.pr_employee_id IS NOT NULL AND (${sqlEmployeeJoinOn('r', 'e', { preference: 'pk_first' })})
            WHERE r.pr_attendance_id IS NULL
        `;
        const params: any[] = [];

        const departmentId = searchParams.get('departmentId');

        if (companyId) {
            query += ` AND r.pr_company_id = ?`;
            params.push(companyId);
        }

        if (employeeId) {
            query += ` AND r.pr_employee_id = ?`;
            params.push(employeeId);
        }

        if (departmentId) {
            query += ` AND e.pr_department_id = ?`;
            params.push(departmentId);
        }

        query += ` ORDER BY r.pr_company_id, r.pr_employee_id, r.pr_created_at DESC`;

        const [rows] = await pool.query<RowDataPacket[]>(query, params);

        return Response.json({
            success: true,
            data: rows
        });
    } catch (error: any) {
        console.error('Error fetching OT rules:', error);
        return Response.json({
            success: false,
            message: error.message || 'Failed to fetch OT rules'
        }, { status: 500 });
    }
}

export async function POST(req: NextRequest) {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = (await checkPermission(user.userId, 'OT_RULES', 'create')) || (await checkPermission(user.userId, 'EMPLOYEE', 'create')) || (await checkPermission(user.userId, 'ATTENDANCE', 'create'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const body = await req.json();
        const {
            pr_company_id,
            pr_employee_id,      // Legacy single selection
            pr_employee_ids,     // New multi-selection array
            include_company_wide, // New flag for company-wide rule
            pr_ot_date,
            pr_min_working_hours,
            pr_max_ot_hours,
            pr_ot_rate_per_hour,
            pr_approval_required,
            pr_include_pre_shift_ot,
            pr_ot_interval_minutes
        } = body;

        if (!pr_company_id) {
            return Response.json({
                success: false,
                message: 'Company ID is required'
            }, { status: 400 });
        }

        const effectiveDateStr = pr_ot_date ? String(pr_ot_date).trim().split('T')[0] : '';
        if (!effectiveDateStr) {
            return Response.json({
                success: false,
                message: 'From Date (Effective From) is mandatory'
            }, { status: 400 });
        }

        // Validate inputs
        if (pr_min_working_hours !== null && pr_min_working_hours !== undefined) {
            const minHours = parseFloat(pr_min_working_hours);
            if (isNaN(minHours) || minHours < 0 || minHours > 24) {
                return Response.json({ success: false, message: 'Minimum working hours must be between 0 and 24' }, { status: 400 });
            }
        }
        if (pr_max_ot_hours !== null && pr_max_ot_hours !== undefined) {
            const maxHours = parseFloat(pr_max_ot_hours);
            if (isNaN(maxHours) || maxHours < 0 || maxHours > 24) {
                return Response.json({ success: false, message: 'Maximum OT hours must be between 0 and 24' }, { status: 400 });
            }
        }

        if (pr_ot_rate_per_hour === null || pr_ot_rate_per_hour === undefined || isNaN(parseFloat(pr_ot_rate_per_hour))) {
            return Response.json({ success: false, message: 'OT Rate Per Hour is mandatory' }, { status: 400 });
        }
        const otRate = parseFloat(pr_ot_rate_per_hour);
        if (otRate <= 0) {
            return Response.json({ success: false, message: 'OT Rate Per Hour must be greater than 0' }, { status: 400 });
        }

        const employeeIdsToProcess: (number | null)[] = [];

        // Logic to determine which rules to create
        if (pr_employee_ids && Array.isArray(pr_employee_ids) && pr_employee_ids.length > 0) {
            // Multi-select mode
            // Add specific employees
            pr_employee_ids.forEach((id: any) => employeeIdsToProcess.push(parseInt(id)));

            // Add company-wide if requested
            if (include_company_wide) {
                employeeIdsToProcess.push(null);
            }
        } else {
            // Single select mode (Legacy/Default)
            if (pr_employee_id) {
                employeeIdsToProcess.push(parseInt(pr_employee_id));
            } else {
                // If no specific employee and no multi-select, it's a company-wide rule
                // (Unless include_company_wide is explicitly false in a multi-select context, but here accessing legacy "Company Wide" dropdown selection)
                employeeIdsToProcess.push(null);
            }
        }

        const nowUtc = new Date();
        const istTime = new Date(nowUtc.getTime() + (5.5 * 60 * 60 * 1000));
        const todayStr = istTime.toISOString().slice(0, 10);
        const isFutureRule = Boolean(effectiveDateStr && effectiveDateStr > todayStr);

        let createdCount = 0;
        let skippedCount = 0;

        // Process each required rule
        for (const empId of employeeIdsToProcess) {
            // Check existence of an active or scheduled YES rule for same effective date
            let checkQuery = `
                SELECT pr_ot_rule_id FROM pr_overtime_rules 
                WHERE pr_company_id = ? AND pr_attendance_id IS NULL AND DATE(pr_ot_date) = ?
                  AND pr_ot_applicable = 'YES' AND (pr_is_active = 1 OR DATE(pr_ot_date) > ?)
            `;
            const checkParams: any[] = [pr_company_id, effectiveDateStr, todayStr];

            if (empId) {
                checkQuery += ` AND pr_employee_id = ?`;
                checkParams.push(empId);
            } else {
                checkQuery += ` AND pr_employee_id IS NULL`;
            }

            const [existing] = await pool.query<RowDataPacket[]>(checkQuery, checkParams);

            if (existing.length > 0) {
                skippedCount++;
                continue; // Skip if exists for this effective date
            }

            // When creating a new active company-wide rule, mark existing active company-wide rules as inactive
            if (!empId && !isFutureRule) {
                await pool.query(
                    `UPDATE pr_overtime_rules
                     SET pr_is_active = 0
                     WHERE pr_company_id = ? AND pr_employee_id IS NULL AND pr_attendance_id IS NULL AND pr_is_active = 1`,
                    [pr_company_id]
                );
            }

            // Insert new rule
            const insertQuery = `
                INSERT INTO pr_overtime_rules (
                    pr_company_id,
                    pr_employee_id,
                    pr_attendance_id,
                    pr_ot_applicable,
                    pr_is_active,
                    pr_ot_date,
                    pr_min_working_hours,
                    pr_max_ot_hours,
                    pr_ot_rate_per_hour,
                    pr_approval_required,
                    pr_include_pre_shift_ot,
                    pr_ot_interval_minutes,
                    pr_created_at,
                    pr_created_by
                ) VALUES (?, ?, NULL, 'YES', ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)
            `;

            const [insRes] = await pool.query<ResultSetHeader>(insertQuery, [
                pr_company_id,
                empId || null,
                isFutureRule ? 0 : 1,
                effectiveDateStr,
                pr_min_working_hours || null,
                pr_max_ot_hours || null,
                otRate,
                pr_approval_required ? 1 : 0,
                pr_include_pre_shift_ot ? 1 : 0,
                pr_ot_interval_minutes ? parseInt(pr_ot_interval_minutes) : null,
                user.userId
            ]);

            try {
                const [newOtRows] = await pool.query<RowDataPacket[]>(
                    'SELECT * FROM pr_overtime_rules WHERE pr_ot_rule_id = ?',
                    [insRes.insertId]
                );
                await logActivity(
                    Number(pr_company_id),
                    'Overtime Rules',
                    'pr_overtime_rules',
                    insRes.insertId,
                    'INSERT',
                    null,
                    newOtRows[0] || { pr_ot_rule_id: insRes.insertId, pr_company_id, pr_employee_id: empId || null, pr_ot_date: effectiveDateStr, pr_ot_rate_per_hour: otRate },
                    user.userId,
                    empId ? Number(empId) : null,
                    'pr_overtime_rules_activity_logs'
                );
            } catch (logErr) {
                console.error('[ActivityLogger] Failed to log overtime rule INSERT:', logErr);
            }

            if (empId) {
                const [empLookup]: any = await pool.query(
                    "SELECT id, pr_employee_id FROM pr_employee_master WHERE id = ? OR pr_employee_id = ? LIMIT 1",
                    [empId, empId]
                ).catch(() => [[]]);
                const empDbId = empLookup?.[0]?.id ?? empId;
                const empBizId = empLookup?.[0]?.pr_employee_id ?? empId;

                if (!isFutureRule) {
                    const [oldEmpLookup]: any = await pool.query(
                        "SELECT id, pr_employee_id, pr_ot_applicable, DATE_FORMAT(pr_ot_date, '%Y-%m-%d') as pr_ot_date FROM pr_employee_master WHERE id = ? OR pr_employee_id = ? LIMIT 1",
                        [empDbId, empBizId]
                    ).catch(() => [[]]);
                    await pool.query("UPDATE pr_employee_master SET pr_ot_applicable = 'YES', pr_ot_date = ? WHERE id = ? OR pr_employee_id = ?", [effectiveDateStr, empDbId, empBizId]);
                    if (oldEmpLookup?.[0]) {
                        await logActivity(
                            pr_company_id,
                            'Overtime Rules',
                            'pr_employee_master',
                            empDbId,
                            'UPDATE',
                            { pr_ot_applicable: oldEmpLookup[0].pr_ot_applicable, pr_ot_date: oldEmpLookup[0].pr_ot_date },
                            { pr_ot_applicable: 'YES', pr_ot_date: effectiveDateStr },
                            user.userId,
                            empBizId,
                            'pr_employee_master_activity_logs'
                        );
                    }
                    await pool.query(
                        "UPDATE pr_salary_structure SET pr_ot_applicable = 'YES', pr_ot_rate_per_hour = ? WHERE (pr_employee_id = ? OR pr_employee_id = ?) AND pr_is_active = 1",
                        [otRate, empDbId, empBizId]
                    ).catch(() => {});
                    try {
                        // Deactivate older/other rules for this employee
                        await pool.query(
                            "UPDATE pr_overtime_rules SET pr_is_active = 0 WHERE pr_company_id = ? AND (pr_employee_id = ? OR pr_employee_id = ?) AND pr_attendance_id IS NULL AND pr_ot_rule_id != ?",
                            [pr_company_id, empDbId, empBizId, insRes.insertId]
                        );
                    } catch (deactErr) {
                        console.warn('Could not deactivate older OT rules in overtime-rules POST:', deactErr);
                    }
                }
                try {
                    const { recalculateEmployeeAttendanceOvertime } = await import('@/lib/shift-attendance');
                    await recalculateEmployeeAttendanceOvertime(pool, pr_company_id, empDbId, empBizId, 'YES', effectiveDateStr);
                } catch (syncErr) {
                    console.error('Failed to sync attendance OT on rule create:', syncErr);
                }
            } else if (!isFutureRule) {
                await pool.query(
                    "UPDATE pr_overtime_rules SET pr_is_active = 0 WHERE pr_company_id = ? AND pr_employee_id IS NULL AND pr_attendance_id IS NULL AND pr_ot_rule_id != ?",
                    [pr_company_id, insRes.insertId]
                ).catch(() => {});
                try {
                    // Company-wide rule applies ONLY to employees with pr_ot_applicable = 'YES'
                    // (recalculateEmployeeAttendanceOvertime prioritizes individual rules over company-wide rules)
                    const [yesEmps]: any = await pool.query(
                        "SELECT id, pr_employee_id FROM pr_employee_master WHERE pr_company_id = ? AND pr_ot_applicable = 'YES' AND pr_is_active = 1",
                        [pr_company_id]
                    );
                    const { recalculateEmployeeAttendanceOvertime } = await import('@/lib/shift-attendance');
                    for (const emp of yesEmps) {
                        await recalculateEmployeeAttendanceOvertime(pool, pr_company_id, emp.id, emp.pr_employee_id, 'YES', effectiveDateStr);
                    }
                } catch (syncErr) {
                    console.error('Failed to sync company-wide attendance OT on rule create:', syncErr);
                }
            }
            createdCount++;
        }

        if (createdCount === 0 && skippedCount > 0) {
            return Response.json({
                success: false, // Return failure if we tried to create but all already existed
                message: 'OT rules already exist for the selected selection. Please edit them instead.'
            }, { status: 400 }); // Client can handle this
        }


        return Response.json({
            success: true,
            message: `Successfully created ${createdCount} OT rules. (${skippedCount} skipped as they already exist)`,
            data: { createdCount, skippedCount }
        });

    } catch (error: any) {
        console.error('Error creating OT rule:', error);
        return Response.json({
            success: false,
            message: error.message || 'Failed to create OT rule'
        }, { status: 500 });
    }
}

export async function PUT(req: NextRequest) {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = (await checkPermission(user.userId, 'OT_RULES', 'edit')) || (await checkPermission(user.userId, 'EMPLOYEE', 'edit')) || (await checkPermission(user.userId, 'ATTENDANCE', 'edit'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const body = await req.json();
        const {
            pr_ot_rule_id,
            pr_ot_date,
            pr_min_working_hours,
            pr_max_ot_hours,
            pr_ot_rate_per_hour,
            pr_approval_required,
            pr_include_pre_shift_ot,
            pr_ot_interval_minutes
        } = body;

        if (!pr_ot_rule_id) {
            return Response.json({
                success: false,
                message: 'OT Rule ID is required'
            }, { status: 400 });
        }

        const effectiveDateStr = pr_ot_date ? String(pr_ot_date).trim().split('T')[0] : '';
        if (!effectiveDateStr) {
            return Response.json({
                success: false,
                message: 'From Date (Effective From) is mandatory'
            }, { status: 400 });
        }

        // Validate min and max hours
        if (pr_min_working_hours !== null && pr_min_working_hours !== undefined) {
            const minHours = parseFloat(pr_min_working_hours);
            if (isNaN(minHours) || minHours < 0 || minHours > 24) {
                return Response.json({
                    success: false,
                    message: 'Minimum working hours must be between 0 and 24'
                }, { status: 400 });
            }
        }

        if (pr_max_ot_hours !== null && pr_max_ot_hours !== undefined) {
            const maxHours = parseFloat(pr_max_ot_hours);
            if (isNaN(maxHours) || maxHours < 0 || maxHours > 24) {
                return Response.json({
                    success: false,
                    message: 'Maximum OT hours must be between 0 and 24'
                }, { status: 400 });
            }
        }

        if (pr_ot_rate_per_hour === null || pr_ot_rate_per_hour === undefined || isNaN(parseFloat(pr_ot_rate_per_hour))) {
            return Response.json({ success: false, message: 'OT Rate Per Hour is mandatory' }, { status: 400 });
        }
        const otRateUpdate = parseFloat(pr_ot_rate_per_hour);
        if (otRateUpdate <= 0) {
            return Response.json({ success: false, message: 'OT Rate Per Hour must be greater than 0' }, { status: 400 });
        }

        // Update rule
        const [oldRule]: any = await pool.query('SELECT *, DATE_FORMAT(pr_ot_date, "%Y-%m-%d") as pr_ot_date_str FROM pr_overtime_rules WHERE pr_ot_rule_id = ? AND pr_attendance_id IS NULL', [pr_ot_rule_id]);

        const nowUtc = new Date();
        const istTime = new Date(nowUtc.getTime() + (5.5 * 60 * 60 * 1000));
        const todayStr = istTime.toISOString().slice(0, 10);
        const isFutureRule = Boolean(effectiveDateStr && effectiveDateStr > todayStr);

        const updateQuery = `
            UPDATE pr_overtime_rules SET
                pr_ot_date = ?,
                pr_is_active = ?,
                pr_min_working_hours = ?,
                pr_max_ot_hours = ?,
                pr_ot_rate_per_hour = ?,
                pr_approval_required = ?,
                pr_include_pre_shift_ot = ?,
                pr_ot_interval_minutes = ?,
                pr_updated_at = NOW(),
                pr_updated_by = ?
            WHERE pr_ot_rule_id = ? AND pr_attendance_id IS NULL
        `;

        await pool.query(updateQuery, [
            effectiveDateStr,
            isFutureRule ? 0 : 1,
            pr_min_working_hours || null,
            pr_max_ot_hours || null,
            otRateUpdate,
            pr_approval_required ? 1 : 0,
            pr_include_pre_shift_ot ? 1 : 0,
            pr_ot_interval_minutes ? parseInt(pr_ot_interval_minutes) : null,
            user.userId,
            pr_ot_rule_id
        ]);

        const [newRule]: any = await pool.query('SELECT *, DATE_FORMAT(pr_ot_date, "%Y-%m-%d") as pr_ot_date_str FROM pr_overtime_rules WHERE pr_ot_rule_id = ? AND pr_attendance_id IS NULL', [pr_ot_rule_id]);

        if (oldRule.length > 0 && newRule.length > 0) {
            await logActivity(
                oldRule[0].pr_company_id || 1,
                'Overtime Rules',
                'pr_overtime_rules',
                pr_ot_rule_id,
                'UPDATE',
                oldRule[0],
                newRule[0],
                user.userId,
                oldRule[0].pr_employee_id,
                'pr_overtime_rules_activity_logs'
            );

            if (oldRule[0]?.pr_employee_id) {
                try {
                    const [empLookup]: any = await pool.query(
                        "SELECT id, pr_employee_id FROM pr_employee_master WHERE id = ? OR pr_employee_id = ? LIMIT 1",
                        [oldRule[0].pr_employee_id, oldRule[0].pr_employee_id]
                    ).catch(() => [[]]);
                    const empDbId = empLookup?.[0]?.id ?? oldRule[0].pr_employee_id;
                    const empBizId = empLookup?.[0]?.pr_employee_id ?? oldRule[0].pr_employee_id;

                    const oldDateStr = formatDateYMD(oldRule[0].pr_ot_date_str || oldRule[0].pr_ot_date);
                    const otFromDate = formatDateYMD(newRule[0].pr_ot_date_str || newRule[0].pr_ot_date) || effectiveDateStr;
                    if (!isFutureRule) {
                        await pool.query(
                            "UPDATE pr_overtime_rules SET pr_is_active = 0 WHERE pr_company_id = ? AND (pr_employee_id = ? OR pr_employee_id = ?) AND pr_attendance_id IS NULL AND pr_ot_rule_id != ?",
                            [oldRule[0].pr_company_id || 1, empDbId, empBizId, pr_ot_rule_id]
                        ).catch(() => {});
                        const [oldEmpOt]: any = await pool.query(
                            "SELECT id, pr_employee_id, pr_ot_applicable, DATE_FORMAT(pr_ot_date, '%Y-%m-%d') as pr_ot_date FROM pr_employee_master WHERE id = ? OR pr_employee_id = ? LIMIT 1",
                            [empDbId, empBizId]
                        ).catch(() => [[]]);
                        await pool.query(
                            "UPDATE pr_employee_master SET pr_ot_applicable = 'YES', pr_ot_date = ? WHERE id = ? OR pr_employee_id = ?",
                            [otFromDate, empDbId, empBizId]
                        ).catch(() => {});
                        if (oldEmpOt?.[0]) {
                            await logActivity(
                                oldRule[0].pr_company_id || 1,
                                'Overtime Rules',
                                'pr_employee_master',
                                empDbId,
                                'UPDATE',
                                { pr_ot_applicable: oldEmpOt[0].pr_ot_applicable, pr_ot_date: oldEmpOt[0].pr_ot_date },
                                { pr_ot_applicable: 'YES', pr_ot_date: otFromDate },
                                user.userId,
                                empBizId,
                                'pr_employee_master_activity_logs'
                            );
                        }
                        await pool.query(
                            "UPDATE pr_salary_structure SET pr_ot_applicable = 'YES', pr_ot_rate_per_hour = ? WHERE (pr_employee_id = ? OR pr_employee_id = ?) AND pr_is_active = 1",
                            [otRateUpdate, empDbId, empBizId]
                        ).catch(() => {});
                    }
                    const recalcStart = (oldDateStr && oldDateStr < otFromDate) ? oldDateStr : otFromDate;
                    const { recalculateEmployeeAttendanceOvertime } = await import('@/lib/shift-attendance');
                    await recalculateEmployeeAttendanceOvertime(
                        pool,
                        oldRule[0].pr_company_id || 1,
                        empDbId,
                        empBizId,
                        'YES',
                        recalcStart
                    );
                } catch (syncErr) {
                    console.error('Failed to immediately sync attendance OT:', syncErr);
                }
                } else {
                // Company-wide rule update: sync attendance OT only for employees in this company who have pr_ot_applicable = 'YES'
                try {
                    const cId = oldRule[0].pr_company_id || 1;
                    const otFromDate = formatDateYMD(newRule[0].pr_ot_date_str || newRule[0].pr_ot_date) || effectiveDateStr;
                    const [yesEmps]: any = await pool.query(
                        "SELECT id, pr_employee_id FROM pr_employee_master WHERE pr_company_id = ? AND pr_ot_applicable = 'YES' AND pr_is_active = 1",
                        [cId]
                    );
                    const { recalculateEmployeeAttendanceOvertime } = await import('@/lib/shift-attendance');
                    for (const emp of yesEmps) {
                        await recalculateEmployeeAttendanceOvertime(pool, cId, emp.id, emp.pr_employee_id, 'YES', otFromDate);
                    }
                } catch (syncErr) {
                    console.error('Failed to sync company-wide attendance OT on update:', syncErr);
                }
            }
        }

        return Response.json({
            success: true,
            message: 'OT rule updated successfully'
        });
    } catch (error: any) {
        console.error('Error updating OT rule:', error);
        return Response.json({
            success: false,
            message: error.message || 'Failed to update OT rule'
        }, { status: 500 });
    }
}

export async function DELETE(req: NextRequest) {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = (await checkPermission(user.userId, 'OT_RULES', 'delete')) || (await checkPermission(user.userId, 'EMPLOYEE', 'delete')) || (await checkPermission(user.userId, 'ATTENDANCE', 'delete'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(req.url);
        const ruleId = searchParams.get('id');

        if (!ruleId) {
            return Response.json({
                success: false,
                message: 'Rule ID is required'
            }, { status: 400 });
        }

        const [oldRule]: any = await pool.query('SELECT * FROM pr_overtime_rules WHERE pr_ot_rule_id = ? AND pr_attendance_id IS NULL', [ruleId]);

        // Only delete master rules (not per-attendance records)
        const deleteQuery = `
            DELETE FROM pr_overtime_rules 
            WHERE pr_ot_rule_id = ? AND pr_attendance_id IS NULL
        `;

        await pool.query(deleteQuery, [ruleId]);

        // Note: Do NOT set pr_ot_applicable = 'NO' in pr_employee_master on rule deletion.
        // The OT Allocation rule is only for salary calculation and should not disable attendance OT.

        if (oldRule.length > 0) {
            await logActivity(
                oldRule[0].pr_company_id || 1,
                'Overtime Rules',
                'pr_overtime_rules',
                ruleId,
                'DELETE',
                oldRule[0],
                null,
                user.userId,
                oldRule[0].pr_employee_id,
                'pr_overtime_rules_activity_logs'
            );

            if (oldRule[0]?.pr_employee_id) {
                try {
                    const [empLookup]: any = await pool.query(
                        "SELECT id, pr_employee_id FROM pr_employee_master WHERE id = ? OR pr_employee_id = ? LIMIT 1",
                        [oldRule[0].pr_employee_id, oldRule[0].pr_employee_id]
                    ).catch(() => [[]]);
                    const empDbId = empLookup?.[0]?.id ?? oldRule[0].pr_employee_id;
                    const empBizId = empLookup?.[0]?.pr_employee_id ?? oldRule[0].pr_employee_id;

                    const { recalculateEmployeeAttendanceOvertime } = await import('@/lib/shift-attendance');
                    await recalculateEmployeeAttendanceOvertime(
                        pool,
                        oldRule[0].pr_company_id || 1,
                        empDbId,
                        empBizId
                    );
                } catch (syncErr) {
                    console.error('Failed to immediately sync attendance OT:', syncErr);
                }
                 } else {
                // Company-wide rule deleted: sync attendance OT only for employees in this company who have pr_ot_applicable = 'YES'
                try {
                    const cId = oldRule[0].pr_company_id || 1;
                    const oldDate = formatDateYMD(oldRule[0].pr_ot_date_str || oldRule[0].pr_ot_date);
                    const [yesEmps]: any = await pool.query(
                        "SELECT id, pr_employee_id FROM pr_employee_master WHERE pr_company_id = ? AND pr_ot_applicable = 'YES' AND pr_is_active = 1",
                        [cId]
                    );
                    const { recalculateEmployeeAttendanceOvertime } = await import('@/lib/shift-attendance');
                    for (const emp of yesEmps) {
                        await recalculateEmployeeAttendanceOvertime(pool, cId, emp.id, emp.pr_employee_id, 'YES', oldDate);
                    }
                } catch (syncErr) {
                    console.error('Failed to sync company-wide attendance OT on delete:', syncErr);
                }
            }
        }

        return Response.json({
            success: true,
            message: 'OT rule deleted successfully'
        });
    } catch (error: any) {
        console.error('Error deleting OT rule:', error);
        return Response.json({
            success: false,
            message: error.message || 'Failed to delete OT rule'
        }, { status: 500 });
    }
}

export async function PATCH(req: NextRequest) {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = (await checkPermission(user.userId, 'OT_RULES', 'edit')) || (await checkPermission(user.userId, 'EMPLOYEE', 'edit')) || (await checkPermission(user.userId, 'ATTENDANCE', 'edit'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const body = await req.json();
        const { companyId, employeeIds, otApplicable, effectiveDate } = body;

        const companyIdNum = Number(companyId);
        if (!companyIdNum || Number.isNaN(companyIdNum)) {
            return Response.json({ success: false, message: 'Company ID is required' }, { status: 400 });
        }
        if (!Array.isArray(employeeIds) || employeeIds.length === 0) {
            return Response.json({ success: false, message: 'At least one employee must be selected' }, { status: 400 });
        }

        const targetApplicable = String(otApplicable || '').trim().toUpperCase();
        if (targetApplicable !== 'YES' && targetApplicable !== 'NO') {
            return Response.json({ success: false, message: "otApplicable must be 'YES' or 'NO'" }, { status: 400 });
        }

        const effectiveDateStr = formatDateYMD(effectiveDate) || formatDateYMD(new Date());
        const uniqueIds = Array.from(new Set(employeeIds.map((id: any) => Number(id)).filter((id: number) => !Number.isNaN(id) && id > 0)));
        if (uniqueIds.length === 0) {
            return Response.json({ success: false, message: 'No valid employee IDs provided' }, { status: 400 });
        }

        const { recalculateEmployeeAttendanceOvertime } = await import('@/lib/shift-attendance');

        // Look up the current active Company OT Rule (used when re-enabling OT so company rule applies)
        let companyOtRate: number | null = null;
        if (targetApplicable === 'YES') {
            const [compRuleRows]: any = await pool.query(
                "SELECT pr_ot_rate_per_hour FROM pr_overtime_rules WHERE pr_company_id = ? AND pr_employee_id IS NULL AND pr_attendance_id IS NULL AND pr_is_active = 1 ORDER BY pr_ot_date DESC, pr_ot_rule_id DESC LIMIT 1",
                [companyIdNum]
            ).catch(() => [[]]);
            if (compRuleRows?.[0] && compRuleRows[0].pr_ot_rate_per_hour !== undefined) {
                companyOtRate = compRuleRows[0].pr_ot_rate_per_hour;
            }
        }

        let updatedCount = 0;

        for (const empId of uniqueIds) {
            const [empRows]: any = await pool.query(
                "SELECT id, pr_employee_id, COALESCE(pr_ot_applicable, 'NO') as pr_ot_applicable, DATE_FORMAT(pr_ot_date, '%Y-%m-%d') as pr_ot_date FROM pr_employee_master WHERE pr_company_id = ? AND (id = ? OR pr_employee_id = ?) LIMIT 1",
                [companyIdNum, empId, empId]
            );
            const emp = empRows?.[0];
            if (!emp) continue;

            const empDbId = emp.id;
            const empBizId = emp.pr_employee_id;
            const oldApplicable = String(emp.pr_ot_applicable || 'NO').trim().toUpperCase();
            const newOtDate = targetApplicable === 'YES' ? effectiveDateStr : emp.pr_ot_date;

            if (targetApplicable === 'YES') {
                await pool.query(
                    "UPDATE pr_employee_master SET pr_ot_applicable = 'YES', pr_ot_date = ? WHERE id = ?",
                    [effectiveDateStr, empDbId]
                );
            } else {
                await pool.query(
                    "UPDATE pr_employee_master SET pr_ot_applicable = 'NO' WHERE id = ?",
                    [empDbId]
                );
                // Permanently stop/deactivate any individual OT rules for this employee (including legacy NULL pr_is_active).
                // Once inactive (pr_is_active = 0), it will never become active again;
                // re-enabling OT later will apply the current Company OT Rule.
                await pool.query(
                    "UPDATE pr_overtime_rules SET pr_is_active = 0, pr_ot_applicable = 'NO' WHERE pr_company_id = ? AND (pr_employee_id = ? OR pr_employee_id = ?) AND pr_attendance_id IS NULL AND (pr_is_active = 1 OR pr_is_active IS NULL)",
                    [companyIdNum, empDbId, empBizId]
                ).catch(() => {});
            }

            if (oldApplicable !== targetApplicable) {
                await logActivity(
                    companyIdNum,
                    'Overtime Rules',
                    'pr_employee_master',
                    empDbId,
                    'UPDATE',
                    { pr_ot_applicable: oldApplicable, pr_ot_date: emp.pr_ot_date },
                    { pr_ot_applicable: targetApplicable, pr_ot_date: newOtDate },
                    user.userId,
                    empBizId,
                    'pr_employee_master_activity_logs'
                );
            }

            if (targetApplicable === 'YES') {
                const [activeIndRows]: any = await pool.query(
                    "SELECT pr_ot_rate_per_hour FROM pr_overtime_rules WHERE pr_company_id = ? AND (pr_employee_id = ? OR pr_employee_id = ?) AND pr_attendance_id IS NULL AND pr_is_active = 1 AND (pr_ot_applicable IS NULL OR UPPER(pr_ot_applicable) = 'YES') ORDER BY pr_ot_date DESC, pr_ot_rule_id DESC LIMIT 1",
                    [companyIdNum, empDbId, empBizId]
                ).catch(() => [[]]);
                const effectiveRate = activeIndRows?.[0] ? activeIndRows[0].pr_ot_rate_per_hour : companyOtRate;
                await pool.query(
                    "UPDATE pr_salary_structure SET pr_ot_applicable = 'YES', pr_ot_rate_per_hour = ? WHERE (pr_employee_id = ? OR pr_employee_id = ?) AND pr_is_active = 1",
                    [effectiveRate, empDbId, empBizId]
                ).catch(() => {});
            } else {
                await pool.query(
                    "UPDATE pr_salary_structure SET pr_ot_applicable = 'NO', pr_ot_rate_per_hour = NULL WHERE (pr_employee_id = ? OR pr_employee_id = ?) AND pr_is_active = 1",
                    [empDbId, empBizId]
                ).catch(() => {});
            }

            try {
                await recalculateEmployeeAttendanceOvertime(
                    pool,
                    companyIdNum,
                    empDbId,
                    empBizId,
                    targetApplicable,
                    effectiveDateStr
                );
            } catch (syncErr) {
                console.error('Failed to sync attendance OT on bulk status update:', syncErr);
            }

            updatedCount++;
        }

        return Response.json({
            success: true,
            updatedCount,
            otApplicable: targetApplicable,
            message: `OT ${targetApplicable === 'YES' ? 'enabled' : 'disabled'} for ${updatedCount} employee${updatedCount === 1 ? '' : 's'}`
        });
    } catch (error: any) {
        console.error('Error updating bulk OT applicability:', error);
        return Response.json({
            success: false,
            message: error.message || 'Failed to update OT applicability'
        }, { status: 500 });
    }
}

