import { NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader } from '@/lib/db';
import { verifyAuth, checkPermission } from '../../utils/auth';
import { saveSalaryStructure } from '@/lib/db-salary';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    try {
        const body = await req.json();
        const { companyId, module: rawModule, rows } = body;

        if (!companyId) {
            return NextResponse.json({ success: false, message: 'Company ID is required' }, { status: 400 });
        }

        if (!Array.isArray(rows) || rows.length === 0) {
            return NextResponse.json({ success: false, message: 'No rows provided to import' }, { status: 400 });
        }

        const compId = parseInt(String(companyId), 10);
        if (isNaN(compId) || compId <= 0) {
            return NextResponse.json({ success: false, message: 'Invalid Company ID' }, { status: 400 });
        }

        const targetModule = String(rawModule || 'department').toLowerCase().trim();
        const createdBy = user?.username || 'import_user';

        // =========================================================================
        // 1. DEPARTMENT
        // =========================================================================
        if (targetModule === 'department') {
            const hasPerm = await checkPermission(user, 'DEPARTMENT', 'create');
            if (!hasPerm) return NextResponse.json({ message: 'Permission denied: Cannot create departments' }, { status: 403 });

            const [existing] = await pool.query<RowDataPacket[]>(
                `SELECT pr_department_id, LOWER(TRIM(pr_department_name)) AS norm_name 
                 FROM pr_department_master 
                 WHERE pr_company_id = ? OR pr_company_id IS NULL`,
                [compId]
            );
            const deptMap = new Map<string, number>();
            existing.forEach((r: any) => { if (r.norm_name) deptMap.set(r.norm_name, r.pr_department_id); });

            let createdCount = 0;
            let updatedCount = 0;

            for (const r of rows) {
                const name = String(r['Department Name'] || r.name || r.department_name || '').trim();
                if (!name) continue;

                const rawStatus = String(r.Status || r.status || 'Active').trim().toLowerCase();
                const isActive = (rawStatus === 'inactive' || rawStatus === '0' || rawStatus === 'false') ? 0 : 1;
                const desc = String(r.Description || r.description || '').trim();
                const norm = name.toLowerCase();

                if (deptMap.has(norm)) {
                    const deptId = deptMap.get(norm)!;
                    const [oldRows] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_department_master WHERE pr_department_id = ?', [deptId]);
                    await pool.execute<ResultSetHeader>(
                        `UPDATE pr_department_master
                         SET pr_department_description = CASE WHEN ? != '' THEN ? ELSE pr_department_description END,
                             pr_is_active = ?,
                             pr_updated_at = NOW(),
                             pr_updated_by = ?
                         WHERE pr_department_id = ?`,
                        [desc, desc, isActive, createdBy, deptId]
                    );
                    const [newRows] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_department_master WHERE pr_department_id = ?', [deptId]);
                    if (oldRows.length > 0 && newRows.length > 0) {
                        await logActivity(compId, 'Department', 'pr_department_master', deptId, 'UPDATE', oldRows[0], newRows[0], user?.userId || createdBy, null, 'pr_department_master_activity_logs');
                    }
                    updatedCount++;
                } else {
                    const [res] = await pool.execute<ResultSetHeader>(
                        `INSERT INTO pr_department_master (pr_company_id, pr_department_code, pr_department_name, pr_department_description, pr_is_active, pr_created_at, pr_created_by)
                         VALUES (?, NULL, ?, ?, ?, NOW(), ?)`,
                        [compId, name, desc || null, isActive, createdBy]
                    );
                    const [newDeptRows] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_department_master WHERE pr_department_id = ?', [res.insertId]);
                    await logActivity(compId, 'Department', 'pr_department_master', res.insertId, 'INSERT', null, newDeptRows[0] || { pr_department_id: res.insertId, pr_company_id: compId, pr_department_name: name, pr_department_description: desc || null, pr_is_active: isActive }, user?.userId || createdBy, null, 'pr_department_master_activity_logs');
                    deptMap.set(norm, res.insertId);
                    createdCount++;
                }
            }

            return NextResponse.json({
                success: true,
                message: `Departments: ${createdCount} created, ${updatedCount} updated successfully.`,
                stats: { createdCount, updatedCount }
            });
        }

        // =========================================================================
        // 2. DESIGNATION
        // =========================================================================
        if (targetModule === 'designation') {
            const hasPerm = await checkPermission(user, 'DESIGNATION', 'create');
            if (!hasPerm) return NextResponse.json({ message: 'Permission denied: Cannot create designations' }, { status: 403 });

            // Fetch departments for company
            const [depts] = await pool.query<RowDataPacket[]>(
                `SELECT pr_department_id, LOWER(TRIM(pr_department_name)) AS norm_name FROM pr_department_master WHERE pr_company_id = ? OR pr_company_id IS NULL`,
                [compId]
            );
            const deptMap = new Map<string, number>();
            depts.forEach((d: any) => { if (d.norm_name) deptMap.set(d.norm_name, d.pr_department_id); });

            // Fetch existing designations for company
            const [desgs] = await pool.query<RowDataPacket[]>(
                `SELECT pr_designation_id, LOWER(TRIM(pr_designation_name)) AS norm_name, pr_department_id FROM pr_designation_master WHERE pr_company_id = ? OR pr_company_id IS NULL`,
                [compId]
            );
            const desgMap = new Map<string, number>();
            desgs.forEach((d: any) => {
                if (d.norm_name) desgMap.set(`${d.norm_name}__${d.pr_department_id || 0}`, d.pr_designation_id);
            });

            let createdCount = 0;
            let updatedCount = 0;

            for (const r of rows) {
                const desgName = String(r['Designation Name'] || r.designation || r.name || '').trim();
                if (!desgName) continue;

                const deptName = String(r['Department Name'] || r.department || r.Department || '').trim();
                let deptId: number | null = null;

                if (deptName) {
                    const normDept = deptName.toLowerCase();
                    if (deptMap.has(normDept)) {
                        deptId = deptMap.get(normDept)!;
                    } else {
                        // Auto-create department if not found
                        const [newDept] = await pool.execute<ResultSetHeader>(
                            `INSERT INTO pr_department_master (pr_company_id, pr_department_name, pr_is_active, pr_created_at, pr_created_by) VALUES (?, ?, 1, NOW(), ?)`,
                            [compId, deptName, createdBy]
                        );
                        deptId = newDept.insertId;
                        const [newDeptRows] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_department_master WHERE pr_department_id = ?', [deptId]);
                        await logActivity(compId, 'Department', 'pr_department_master', deptId, 'INSERT', null, newDeptRows[0] || { pr_department_id: deptId, pr_company_id: compId, pr_department_name: deptName, pr_is_active: 1 }, user?.userId || createdBy, null, 'pr_department_master_activity_logs');
                        deptMap.set(normDept, deptId);
                    }
                }

                const rawStatus = String(r.Status || r.status || 'Active').trim().toLowerCase();
                const isActive = (rawStatus === 'inactive' || rawStatus === '0' || rawStatus === 'false') ? 0 : 1;
                const key = `${desgName.toLowerCase()}__${deptId || 0}`;

                if (desgMap.has(key)) {
                    const existingDesgId = desgMap.get(key)!;
                    const [oldDesgRows] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_designation_master WHERE pr_designation_id = ?', [existingDesgId]);
                    await pool.execute(
                        `UPDATE pr_designation_master SET pr_is_active = ?, pr_updated_at = NOW(), pr_updated_by = ? WHERE pr_designation_id = ?`,
                        [isActive, createdBy, existingDesgId]
                    );
                    const [newDesgRows] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_designation_master WHERE pr_designation_id = ?', [existingDesgId]);
                    if (oldDesgRows.length > 0 && newDesgRows.length > 0) {
                        await logActivity(compId, 'Designation', 'pr_designation_master', existingDesgId, 'UPDATE', oldDesgRows[0], newDesgRows[0], user?.userId || createdBy, null, 'pr_designation_master_activity_logs');
                    }
                    updatedCount++;
                } else {
                    const [insDesg] = await pool.execute<ResultSetHeader>(
                        `INSERT INTO pr_designation_master (pr_company_id, pr_department_id, pr_designation_code, pr_designation_name, pr_is_active, pr_created_at, pr_created_by)
                         VALUES (?, ?, NULL, ?, ?, NOW(), ?)`,
                        [compId, deptId, desgName, isActive, createdBy]
                    );
                    const [newDesgRows] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_designation_master WHERE pr_designation_id = ?', [insDesg.insertId]);
                    await logActivity(compId, 'Designation', 'pr_designation_master', insDesg.insertId, 'INSERT', null, newDesgRows[0] || { pr_designation_id: insDesg.insertId, pr_company_id: compId, pr_department_id: deptId, pr_designation_name: desgName, pr_is_active: isActive }, user?.userId || createdBy, null, 'pr_designation_master_activity_logs');
                    desgMap.set(key, insDesg.insertId);
                    createdCount++;
                }
            }

            return NextResponse.json({
                success: true,
                message: `Designations: ${createdCount} created, ${updatedCount} updated successfully.`,
                stats: { createdCount, updatedCount }
            });
        }

        // =========================================================================
        // 3. SUB-DEPARTMENT
        // =========================================================================
        if (targetModule === 'subdepartment' || targetModule === 'sub-department') {
            const hasPerm = await checkPermission(user, 'SUB_DEPARTMENT', 'create');
            if (!hasPerm) return NextResponse.json({ message: 'Permission denied: Cannot create sub-departments' }, { status: 403 });

            const [depts] = await pool.query<RowDataPacket[]>(
                `SELECT pr_department_id, LOWER(TRIM(pr_department_name)) AS norm_name FROM pr_department_master WHERE pr_company_id = ? OR pr_company_id IS NULL`,
                [compId]
            );
            const deptMap = new Map<string, number>();
            depts.forEach((d: any) => { if (d.norm_name) deptMap.set(d.norm_name, d.pr_department_id); });

            let createdCount = 0;
            let updatedCount = 0;

            for (const r of rows) {
                const subName = String(r['Sub-Department Name'] || r.subdepartment || r.name || '').trim();
                if (!subName) continue;

                const deptName = String(r['Department Name'] || r.department || r.Department || '').trim();
                let deptId: number | null = null;
                if (deptName) {
                    const normDept = deptName.toLowerCase();
                    if (deptMap.has(normDept)) {
                        deptId = deptMap.get(normDept)!;
                    } else {
                        const [newDept] = await pool.execute<ResultSetHeader>(
                            `INSERT INTO pr_department_master (pr_company_id, pr_department_name, pr_is_active, pr_created_at, pr_created_by) VALUES (?, ?, 1, NOW(), ?)`,
                            [compId, deptName, createdBy]
                        );
                        deptId = newDept.insertId;
                        const [newDeptRows] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_department_master WHERE pr_department_id = ?', [deptId]);
                        await logActivity(compId, 'Department', 'pr_department_master', deptId, 'INSERT', null, newDeptRows[0] || { pr_department_id: deptId, pr_company_id: compId, pr_department_name: deptName, pr_is_active: 1 }, user?.userId || createdBy, null, 'pr_department_master_activity_logs');
                        deptMap.set(normDept, deptId);
                    }
                }

                const rawStatus = String(r.Status || r.status || 'Active').trim().toLowerCase();
                const isActive = (rawStatus === 'inactive' || rawStatus === '0' || rawStatus === 'false') ? 0 : 1;
                const desc = String(r.Description || r.description || '').trim();

                const [existingSub]: any = await pool.execute(
                    `SELECT * FROM pr_department_subcategory_master
                     WHERE pr_company_id = ? AND LOWER(pr_subcategory_name) = ?
                       AND (pr_department_id = ? OR (? IS NULL AND pr_department_id IS NULL))`,
                    [compId, subName.toLowerCase(), deptId, deptId]
                );

                if (existingSub.length > 0) {
                    await pool.execute(
                        `UPDATE pr_department_subcategory_master
                         SET pr_department_id = COALESCE(?, pr_department_id),
                             pr_subcategory_description = CASE WHEN ? != '' THEN ? ELSE pr_subcategory_description END,
                             pr_is_active = ?
                         WHERE pr_subcategory_id = ?`,
                        [deptId, desc, desc, isActive, existingSub[0].pr_subcategory_id]
                    );
                    const [newSubRows] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_department_subcategory_master WHERE pr_subcategory_id = ?', [existingSub[0].pr_subcategory_id]);
                    await logActivity(compId, 'Department Subcategory', 'pr_department_subcategory_master', existingSub[0].pr_subcategory_id, 'UPDATE', existingSub[0], newSubRows[0] || null, user?.userId || createdBy, null, 'pr_department_subcategory_master_activity_logs');
                    updatedCount++;
                } else {
                    const [insSub] = await pool.execute<ResultSetHeader>(
                        `INSERT INTO pr_department_subcategory_master (pr_company_id, pr_department_id, pr_subcategory_code, pr_subcategory_name, pr_subcategory_description, pr_is_active, pr_created_at, pr_created_by)
                         VALUES (?, ?, NULL, ?, ?, ?, NOW(), ?)`,
                        [compId, deptId, subName, desc || null, isActive, createdBy]
                    );
                    const [newSubRows] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_department_subcategory_master WHERE pr_subcategory_id = ?', [insSub.insertId]);
                    await logActivity(compId, 'Department Subcategory', 'pr_department_subcategory_master', insSub.insertId, 'INSERT', null, newSubRows[0] || { pr_subcategory_id: insSub.insertId, pr_company_id: compId, pr_department_id: deptId, pr_subcategory_name: subName, pr_subcategory_description: desc || null, pr_is_active: isActive }, user?.userId || createdBy, null, 'pr_department_subcategory_master_activity_logs');
                    createdCount++;
                }
            }

            return NextResponse.json({
                success: true,
                message: `Sub-Departments: ${createdCount} created, ${updatedCount} updated successfully.`,
                stats: { createdCount, updatedCount }
            });
        }

        // =========================================================================
        // 4. LEAVE TYPES
        // =========================================================================
        if (targetModule === 'leavetype' || targetModule === 'leave_type') {
            const hasPerm = await checkPermission(user, 'LEAVE_TYPE', 'create');
            if (!hasPerm) return NextResponse.json({ message: 'Permission denied: Cannot create leave types' }, { status: 403 });

            let createdCount = 0;
            let updatedCount = 0;

            for (const r of rows) {
                const leaveName = String(r['Leave Name'] || r['Leave Type Name'] || r.leave_name || r.name || '').trim();
                const leaveCode = String(r['Leave Code'] || r.leave_code || (leaveName ? leaveName.substring(0, 3).toUpperCase() : '')).trim();
                if (!leaveName && !leaveCode) continue;

                const rawMaxYear = r['No. of Days (Per Year)'] ?? r['Days Allowed'] ?? r.max_days ?? r.pr_max_per_year;
                const maxPerYear = (rawMaxYear !== undefined && rawMaxYear !== null && String(rawMaxYear).trim() !== '' && !isNaN(Number(rawMaxYear)))
                    ? parseInt(String(rawMaxYear), 10)
                    : 12;
                const rawMaxMonth = r['Max Days / Month'] ?? r.max_per_month ?? r.pr_max_per_month;
                const maxPerMonth = (rawMaxMonth !== undefined && rawMaxMonth !== null && String(rawMaxMonth).trim() !== '' && !isNaN(Number(rawMaxMonth)))
                    ? parseInt(String(rawMaxMonth), 10)
                    : 0;

                const rawPaid = String(r['Paid Leave'] || r['Is Paid Leave'] || r.is_paid || 'Yes').toLowerCase().trim();
                const isPaid = (rawPaid === 'no' || rawPaid === '0' || rawPaid === 'false') ? 0 : 1;

                const rawCarryForward = String(r['Carry Forward'] || r.carry_forward || r.pr_carry_forward_allowed || 'No').toLowerCase().trim();
                const carryForward = (rawCarryForward === 'yes' || rawCarryForward === '1' || rawCarryForward === 'true') ? 1 : 0;

                const rawNeedsApproval = String(r['Needs Approval'] || r.needs_approval || r.pr_requires_approval || 'Yes').toLowerCase().trim();
                const requiresApproval = (rawNeedsApproval === 'no' || rawNeedsApproval === '0' || rawNeedsApproval === 'false') ? 0 : 1;

                const rawStatus = String(r.Status || r['Active Status'] || r.status || 'Active').trim().toLowerCase();
                const isActive = (rawStatus === 'inactive' || rawStatus === '0' || rawStatus === 'false') ? 0 : 1;

                const [existing]: any = await pool.execute(
                    `SELECT * FROM pr_leave_type_master WHERE pr_company_id = ? AND (LOWER(pr_leave_code) = ? OR LOWER(pr_leave_name) = ?)`,
                    [compId, leaveCode.toLowerCase(), (leaveName || leaveCode).toLowerCase()]
                );

                if (existing.length > 0) {
                    await pool.execute(
                        `UPDATE pr_leave_type_master 
                         SET pr_leave_name = COALESCE(?, pr_leave_name),
                             pr_max_per_year = ?,
                             pr_max_per_month = ?,
                             pr_is_paid = ?,
                             pr_carry_forward_allowed = ?,
                             pr_requires_approval = ?,
                             pr_is_active = ?,
                             pr_updated_at = NOW(),
                             pr_updated_by = ?
                         WHERE pr_leave_type_id = ?`,
                        [leaveName || null, maxPerYear, maxPerMonth, isPaid, carryForward, requiresApproval, isActive, createdBy, existing[0].pr_leave_type_id]
                    );
                    const [newLtRows]: any = await pool.query('SELECT * FROM pr_leave_type_master WHERE pr_leave_type_id = ?', [existing[0].pr_leave_type_id]);
                    await logActivity(compId, 'Leave Type', 'pr_leave_type_master', existing[0].pr_leave_type_id, 'UPDATE', existing[0], newLtRows[0] || null, user?.userId || createdBy, null, 'pr_leave_type_master_activity_logs');
                    updatedCount++;
                } else {
                    const [insLt] = await pool.execute<ResultSetHeader>(
                        `INSERT INTO pr_leave_type_master (
                            pr_company_id, pr_leave_code, pr_leave_name, pr_is_paid, 
                            pr_max_per_year, pr_max_per_month, pr_carry_forward_allowed, 
                            pr_requires_approval, pr_is_active, pr_created_at, pr_created_by
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)`,
                        [compId, leaveCode, leaveName || leaveCode, isPaid, maxPerYear, maxPerMonth, carryForward, requiresApproval, isActive, createdBy]
                    );
                    const [newLtRows]: any = await pool.query('SELECT * FROM pr_leave_type_master WHERE pr_leave_type_id = ?', [insLt.insertId]);
                    await logActivity(compId, 'Leave Type', 'pr_leave_type_master', insLt.insertId, 'INSERT', null, newLtRows[0] || { pr_leave_type_id: insLt.insertId, pr_company_id: compId, pr_leave_code: leaveCode, pr_leave_name: leaveName || leaveCode, pr_is_paid: isPaid, pr_max_per_year: maxPerYear, pr_max_per_month: maxPerMonth, pr_carry_forward_allowed: carryForward, pr_requires_approval: requiresApproval, pr_is_active: isActive }, user?.userId || createdBy, null, 'pr_leave_type_master_activity_logs');
                    createdCount++;
                }
            }

            return NextResponse.json({
                success: true,
                message: `Leave Types: ${createdCount} created, ${updatedCount} updated successfully.`,
                stats: { createdCount, updatedCount }
            });
        }

        // =========================================================================
        // 5. SHIFT MASTER
        // =========================================================================
        if (targetModule === 'shift' || targetModule === 'shift_master') {
            const hasPerm = await checkPermission(user, 'SHIFT_MANAGEMENT', 'create');
            if (!hasPerm) return NextResponse.json({ message: 'Permission denied: Cannot create shifts' }, { status: 403 });

            let createdCount = 0;
            let updatedCount = 0;

            for (const r of rows) {
                const shiftName = String(r['Shift Name'] || r.shift_name || r.name || '').trim();
                if (!shiftName) continue;

                const shiftCode = String(r['Shift Code'] || r.shift_code || r.code || '').trim() || null;
                const startTime = String(r['Start Time'] || r.start_time || '09:00:00').trim();
                const endTime = String(r['End Time'] || r.end_time || '18:00:00').trim();
                const pickInt = (candidates: any[], fallback: number) => {
                    for (const c of candidates) {
                        if (c !== undefined && c !== null && String(c).trim() !== '' && !isNaN(Number(c))) {
                            return parseInt(String(c), 10);
                        }
                    }
                    return fallback;
                };
                const breakMins = pickInt([r['Break Duration (Mins)'], r['Break Duration'], r['Break Minutes'], r.break_minutes], 30);
                const graceIn = pickInt([r['Grace In (Mins)'], r.grace_in], 15);
                const graceOut = pickInt([r['Grace Out (Mins)'], r.grace_out], 0);

                const rawNight = String(r['Night Shift'] || r.night_shift || r.is_night_shift || '').trim().toLowerCase();
                let isNight = (rawNight === 'yes' || rawNight === '1' || rawNight === 'true' || rawNight === 'y') ? 1 : 0;
                // Auto-detect if shift time crosses midnight
                if (!isNight && startTime && endTime && endTime < startTime) {
                    isNight = 1;
                }

                const rawStatus = String(r.Status || r.status || r.Active || r.active || 'Active').trim().toLowerCase();
                const isActive = (rawStatus === 'inactive' || rawStatus === '0' || rawStatus === 'false' || rawStatus === 'no') ? 0 : 1;

                const rawSatShort = String(r['Saturday Short Day'] || r.is_saturday_short_day || r['Short Day'] || '').trim().toLowerCase();
                const isSatShort = (rawSatShort === 'yes' || rawSatShort === '1' || rawSatShort === 'true') ? 1 : 0;

                let existing: any[] = [];
                if (shiftCode) {
                    const [byCode]: any = await pool.execute(
                        `SELECT pr_shift_id FROM pr_shift_master WHERE pr_company_id = ? AND LOWER(pr_shift_code) = ?`,
                        [compId, shiftCode.toLowerCase()]
                    );
                    if (byCode && byCode.length > 0) {
                        existing = byCode;
                    }
                }
                if (existing.length === 0) {
                    const [byName]: any = await pool.execute(
                        `SELECT pr_shift_id FROM pr_shift_master WHERE pr_company_id = ? AND LOWER(pr_shift_name) = ?`,
                        [compId, shiftName.toLowerCase()]
                    );
                    existing = byName;
                }

                if (existing.length > 0) {
                    const [oldShiftRows]: any = await pool.query('SELECT * FROM pr_shift_master WHERE pr_shift_id = ?', [existing[0].pr_shift_id]);
                    await pool.execute(
                        `UPDATE pr_shift_master
                         SET pr_shift_code = COALESCE(?, pr_shift_code),
                             pr_shift_name = ?,
                             pr_start_time = ?,
                             pr_end_time = ?,
                             pr_break_minutes = ?,
                             pr_grace_in_minutes = ?,
                             pr_grace_out_minutes = ?,
                             pr_is_night_shift = ?,
                             pr_is_active = ?,
                             pr_updated_at = NOW(),
                             pr_updated_by = ?
                         WHERE pr_shift_id = ?`,
                        [shiftCode, shiftName, startTime, endTime, breakMins, graceIn, graceOut, isNight, isActive, createdBy, existing[0].pr_shift_id]
                    );
                    const [newShiftRows]: any = await pool.query('SELECT * FROM pr_shift_master WHERE pr_shift_id = ?', [existing[0].pr_shift_id]);
                    if (oldShiftRows?.[0]) {
                        await logActivity(compId, 'Shift Master', 'pr_shift_master', existing[0].pr_shift_id, 'UPDATE', oldShiftRows[0], newShiftRows?.[0] || null, user?.userId || createdBy, null, 'pr_shift_master_activity_logs');
                    }
                    updatedCount++;
                } else {
                    const [insShift] = await pool.execute<ResultSetHeader>(
                        `INSERT INTO pr_shift_master (pr_company_id, pr_shift_code, pr_shift_name, pr_start_time, pr_end_time, pr_break_minutes, pr_grace_in_minutes, pr_grace_out_minutes, pr_is_night_shift, pr_is_active, pr_is_saturday_short_day, pr_created_at, pr_created_by)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)`,
                        [compId, shiftCode, shiftName, startTime, endTime, breakMins, graceIn, graceOut, isNight, isActive, isSatShort, createdBy]
                    );
                    const [newShiftRows]: any = await pool.query('SELECT * FROM pr_shift_master WHERE pr_shift_id = ?', [insShift.insertId]);
                    await logActivity(compId, 'Shift Master', 'pr_shift_master', insShift.insertId, 'INSERT', null, newShiftRows[0] || { pr_shift_id: insShift.insertId, pr_company_id: compId, pr_shift_code: shiftCode, pr_shift_name: shiftName, pr_start_time: startTime, pr_end_time: endTime }, user?.userId || createdBy, null, 'pr_shift_master_activity_logs');
                    createdCount++;
                }
            }

            return NextResponse.json({
                success: true,
                message: `Shifts: ${createdCount} created, ${updatedCount} updated successfully.`,
                stats: { createdCount, updatedCount }
            });
        }

        // =========================================================================
        // 6. SALARY STRUCTURE (4 Fields: Employee ID, Name, Salary Type, CTC)
        // =========================================================================
        if (targetModule === 'salary_structure' || targetModule === 'salary' || targetModule === 'salary-structure') {
            const hasPerm = (await checkPermission(user, 'SALARY_STRUCTURE', 'create')) || (await checkPermission(user, 'EMPLOYEE', 'create'));
            if (!hasPerm) return NextResponse.json({ message: 'Permission denied: Cannot configure salary structure' }, { status: 403 });

            // Fetch company parameters for rate conversions
            let fullDayHours = 8;
            let workingDays = 30;
            const [compSettings]: any = await pool.query(
                `SELECT pr_full_day_hours, pr_working_days_per_month FROM pr_company_master WHERE pr_company_id = ? LIMIT 1`,
                [compId]
            );
            if (compSettings.length > 0) {
                if (compSettings[0].pr_full_day_hours && Number(compSettings[0].pr_full_day_hours) > 0) {
                    fullDayHours = Number(compSettings[0].pr_full_day_hours);
                }
                if (compSettings[0].pr_working_days_per_month && Number(compSettings[0].pr_working_days_per_month) > 0) {
                    workingDays = Number(compSettings[0].pr_working_days_per_month);
                }
            }

            const [empRows] = await pool.query<RowDataPacket[]>(
                `SELECT id, pr_employee_id, pr_employee_code, pr_first_name, pr_middle_name, pr_last_name, pr_company_id, pr_salary_type
                 FROM pr_employee_master
                 WHERE pr_company_id = ? OR pr_company_id IS NULL
                 ORDER BY CASE WHEN pr_company_id = ? THEN 0 ELSE 1 END ASC`,
                [compId, compId]
            );

            const empMap = new Map<string, any>();
            empRows.forEach((e: any) => {
                const setIfAbsent = (k: string) => {
                    if (k && !empMap.has(k)) empMap.set(k, e);
                };
                if (e.pr_employee_id) setIfAbsent(String(e.pr_employee_id).toLowerCase().trim());
                if (e.pr_employee_code) setIfAbsent(String(e.pr_employee_code).toLowerCase().trim());
                if (e.id) setIfAbsent(String(e.id).toLowerCase().trim());
                const fullName = [e.pr_first_name, e.pr_middle_name, e.pr_last_name].filter(Boolean).join(' ').toLowerCase().trim();
                if (fullName) setIfAbsent(fullName);
                if (e.pr_first_name) setIfAbsent(String(e.pr_first_name).toLowerCase().trim());
            });

            let createdCount = 0;
            let updatedCount = 0;
            let skippedCount = 0;

            const now = new Date();
            const defaultEffectiveFrom = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;

            for (const r of rows) {
                const rawEmpId = String(r['Employee ID'] || r['Emp ID'] || r['Emp Code'] || r['Employee Code'] || r.employee_id || r.employeeId || r.emp_id || r.id || '').toLowerCase().trim();
                const rawEmpName = String(r['Name'] || r['Employee Name'] || r.name || r.employee_name || r['Full Name'] || '').toLowerCase().trim();

                let matchedEmp = null;
                if (rawEmpId && empMap.has(rawEmpId)) {
                    matchedEmp = empMap.get(rawEmpId);
                } else if (rawEmpName && empMap.has(rawEmpName)) {
                    matchedEmp = empMap.get(rawEmpName);
                }

                if (!matchedEmp) {
                    skippedCount++;
                    continue;
                }

                const empTargetId = matchedEmp.pr_employee_id || matchedEmp.id;

                // 1. Process Salary Type (Monthly, Daily, Weekly, Hourly)
                const rawSalaryType = String(r['Salary Type'] || r.salary_type || r.salaryType || r['Salary type'] || r['SalaryType'] || '').trim().toUpperCase();
                let salaryType = 'MONTHLY';
                if (rawSalaryType.includes('DAY') || rawSalaryType === 'DAILY') {
                    salaryType = 'DAILY';
                } else if (rawSalaryType.includes('HOUR') || rawSalaryType === 'HOURLY') {
                    salaryType = 'HOURLY';
                } else if (rawSalaryType.includes('WEEK') || rawSalaryType === 'WEEKLY') {
                    salaryType = 'WEEKLY';
                } else if (rawSalaryType.includes('MONTH') || rawSalaryType === 'MONTHLY') {
                    salaryType = 'MONTHLY';
                } else if (matchedEmp.pr_salary_type) {
                    salaryType = String(matchedEmp.pr_salary_type).toUpperCase();
                }

                // Update pr_salary_type in pr_employee_master
                if (String(matchedEmp.pr_salary_type || '').toUpperCase() !== salaryType) {
                    await pool.query(
                        `UPDATE pr_employee_master SET pr_salary_type = ? WHERE id = ? OR pr_employee_id = ?`,
                        [salaryType, matchedEmp.id, matchedEmp.pr_employee_id]
                    );
                    await logActivity(
                        compId,
                        'Salary Structure',
                        'pr_employee_master',
                        matchedEmp.id,
                        'UPDATE',
                        { pr_salary_type: matchedEmp.pr_salary_type || null },
                        { pr_salary_type: salaryType },
                        user?.userId || createdBy,
                        empTargetId,
                        'pr_employee_master_activity_logs'
                    );
                } else {
                    await pool.query(
                        `UPDATE pr_employee_master SET pr_salary_type = ? WHERE id = ? OR pr_employee_id = ?`,
                        [salaryType, matchedEmp.id, matchedEmp.pr_employee_id]
                    );
                }

                // 2. Process CTC Amount
                const rawCtc = parseFloat(String(r['CTC'] || r['Monthly CTC'] || r.ctc || r.monthly_ctc || r.Salary || r.salary || '0')) || 0;
                if (rawCtc <= 0) {
                    skippedCount++;
                    continue;
                }

                let monthlyCtc = rawCtc;
                let dailyRate: number | undefined = undefined;
                let hourlyRate: number | undefined = undefined;
                let weeklyRate: number | undefined = undefined;

                if (salaryType === 'DAILY') {
                    dailyRate = rawCtc;
                    hourlyRate = fullDayHours > 0 ? Math.round((dailyRate / fullDayHours) * 100) / 100 : undefined;
                    monthlyCtc = Math.round(dailyRate * 30);
                    weeklyRate = Math.round((dailyRate * 7) * 100) / 100;
                } else if (salaryType === 'HOURLY') {
                    hourlyRate = rawCtc;
                    dailyRate = Math.round(hourlyRate * fullDayHours * 100) / 100;
                    monthlyCtc = Math.round(dailyRate * 30);
                    weeklyRate = Math.round((dailyRate * 7) * 100) / 100;
                } else if (salaryType === 'WEEKLY') {
                    weeklyRate = rawCtc;
                    dailyRate = Math.round((weeklyRate / 7) * 100) / 100;
                    monthlyCtc = Math.round((dailyRate * 30) * 100) / 100;
                    hourlyRate = (dailyRate && fullDayHours > 0) ? Math.round((dailyRate / fullDayHours) * 100) / 100 : undefined;
                } else {
                    // MONTHLY
                    monthlyCtc = rawCtc;
                    dailyRate = Math.round((monthlyCtc / 30) * 100) / 100;
                    hourlyRate = (dailyRate && fullDayHours > 0) ? Math.round((dailyRate / fullDayHours) * 100) / 100 : undefined;
                    weeklyRate = dailyRate ? Math.round((dailyRate * 7) * 100) / 100 : undefined;
                }

                const annualCtc = monthlyCtc * 12;

                // Check existing salary structure to preserve custom breakdown or use clean defaults
                const [existingRows] = await pool.query<RowDataPacket[]>(
                    `SELECT * FROM pr_salary_structure WHERE pr_employee_id = ? AND pr_is_active = 1 LIMIT 1`,
                    [empTargetId]
                );
                const existing = existingRows.length > 0 ? existingRows[0] : null;

                const basicPct = existing?.pr_basic_percent !== null && existing?.pr_basic_percent !== undefined
                    ? Number(existing.pr_basic_percent)
                    : 40;
                const hraPct = existing?.pr_hra_percent !== null && existing?.pr_hra_percent !== undefined
                    ? Number(existing.pr_hra_percent)
                    : 20;
                const conveyancePct = existing?.pr_conveyance_percent !== null && existing?.pr_conveyance_percent !== undefined
                    ? Number(existing.pr_conveyance_percent)
                    : 5;
                const medicalPct = existing?.pr_medical_percent !== null && existing?.pr_medical_percent !== undefined
                    ? Number(existing.pr_medical_percent)
                    : 5;
                const splPct = existing?.pr_special_allowance_percent !== null && existing?.pr_special_allowance_percent !== undefined
                    ? Number(existing.pr_special_allowance_percent)
                    : 30;
                const pfPercent = existing?.pr_pf_percent !== null && existing?.pr_pf_percent !== undefined
                    ? Number(existing.pr_pf_percent)
                    : 0;
                const pfAmt = existing?.pr_pf_amount !== null && existing?.pr_pf_amount !== undefined
                    ? Number(existing.pr_pf_amount)
                    : 0;
                const esiPct = existing?.pr_esi_percent !== null && existing?.pr_esi_percent !== undefined
                    ? Number(existing.pr_esi_percent)
                    : 0.75;
                const pt = existing?.pr_professional_tax !== null && existing?.pr_professional_tax !== undefined
                    ? Number(existing.pr_professional_tax)
                    : 0;
                const tds = existing?.pr_tds !== null && existing?.pr_tds !== undefined
                    ? Number(existing.pr_tds)
                    : 0;
                const taxRegime = existing?.pr_tax_regime || 'NEW';

                await saveSalaryStructure({
                    pr_company_id: compId,
                    pr_employee_id: empTargetId,
                    pr_salary_type: salaryType as any,
                    pr_ctc_monthly: monthlyCtc,
                    pr_ctc_annual: annualCtc,
                    pr_total_ctc: annualCtc,
                    pr_daily_rate: dailyRate,
                    pr_hourly_rate: hourlyRate,
                    pr_weekly_rate: weeklyRate,
                    pr_basic_percent: basicPct,
                    pr_hra_percent: hraPct,
                    pr_conveyance_percent: conveyancePct,
                    pr_medical_percent: medicalPct,
                    pr_special_allowance_percent: splPct,
                    pr_bonus_percent: 0,
                    pr_pf_percent: pfPercent,
                    pr_pf_amount: pfAmt,
                    pr_esi_percent: esiPct,
                    pr_professional_tax: pt,
                    pr_tds: tds,
                    pr_tax_regime: taxRegime,
                    pr_effective_from: defaultEffectiveFrom,
                }, String(user?.userId || ''));

                if (existing) {
                    updatedCount++;
                } else {
                    createdCount++;
                }
            }

            return NextResponse.json({
                success: true,
                message: `Salary Structure: ${createdCount} created, ${updatedCount} updated successfully${skippedCount > 0 ? ` (${skippedCount} skipped due to missing ID/CTC)` : ''}.`,
                stats: { createdCount, updatedCount, skippedCount }
            });
        }

        // =========================================================================
        // 7. PERMISSION MASTER
        // =========================================================================
        if (targetModule === 'permission' || targetModule === 'permission_master') {
            const hasPerm = await checkPermission(user, 'PERMISSION_MASTER', 'create');
            if (!hasPerm) return NextResponse.json({ message: 'Permission denied: Cannot create permission types' }, { status: 403 });

            const [existing] = await pool.query<RowDataPacket[]>(
                `SELECT pr_permission_id, LOWER(TRIM(pr_permission_code)) AS norm_code, LOWER(TRIM(pr_permission_name)) AS norm_name
                 FROM pr_permission_master
                 WHERE pr_company_id = ? OR pr_company_id IS NULL`,
                [compId]
            );
            const codeMap = new Map<string, number>();
            const nameMap = new Map<string, number>();
            existing.forEach((r: any) => {
                if (r.norm_code) codeMap.set(r.norm_code, r.pr_permission_id);
                if (r.norm_name) nameMap.set(r.norm_name, r.pr_permission_id);
            });

            let createdCount = 0;
            let updatedCount = 0;

            for (const r of rows) {
                const permName = String(r['Permission Name'] || r.permission_name || r.name || '').trim();
                const permCode = String(r['Permission Code'] || r.permission_code || r.code || '').trim();
                if (!permName && !permCode) continue;

                const finalName = permName || permCode;
                const finalCode = permCode || finalName.toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 20);
                const maxMins = Math.max(0, parseInt(String(r['Max Minutes/Month'] ?? r.max_minutes_per_month ?? r.max_minutes ?? 0), 10) || 0);
                const maxCount = Math.max(0, parseInt(String(r['Max Count/Month'] ?? r.max_count_per_month ?? r.max_count ?? 0), 10) || 0);
                const rawStatus = String(r.Status || r.status || 'Active').trim().toLowerCase();
                const isActive = (rawStatus === 'inactive' || rawStatus === '0' || rawStatus === 'false') ? 0 : 1;

                const existingId = codeMap.get(finalCode.toLowerCase()) || nameMap.get(finalName.toLowerCase());
                if (existingId) {
                    const [oldPermRows]: any = await pool.query('SELECT * FROM pr_permission_master WHERE pr_permission_id = ?', [existingId]);
                    await pool.execute<ResultSetHeader>(
                        `UPDATE pr_permission_master
                         SET pr_permission_code = ?,
                             pr_permission_name = ?,
                             pr_max_minutes_per_month = ?,
                             pr_max_count_per_month = ?,
                             pr_is_active = ?
                         WHERE pr_permission_id = ?`,
                        [finalCode, finalName, maxMins, maxCount, isActive, existingId]
                    );
                    const [newPermRows]: any = await pool.query('SELECT * FROM pr_permission_master WHERE pr_permission_id = ?', [existingId]);
                    if (oldPermRows?.[0]) {
                        await logActivity(compId, 'Permission Master', 'pr_permission_master', existingId, 'UPDATE', oldPermRows[0], newPermRows?.[0] || null, user?.userId || createdBy, null, 'pr_permission_master_activity_logs');
                    }
                    updatedCount++;
                } else {
                    const [res] = await pool.execute<ResultSetHeader>(
                        `INSERT INTO pr_permission_master (
                            pr_company_id, pr_permission_code, pr_permission_name,
                            pr_max_minutes_per_month, pr_max_count_per_month, pr_created_by, pr_is_active
                        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
                        [compId, finalCode, finalName, maxMins, maxCount, createdBy, isActive]
                    );
                    const [newPermRows]: any = await pool.query('SELECT * FROM pr_permission_master WHERE pr_permission_id = ?', [res.insertId]);
                    await logActivity(compId, 'Permission Master', 'pr_permission_master', res.insertId, 'INSERT', null, newPermRows[0] || { pr_permission_id: res.insertId, pr_company_id: compId, pr_permission_code: finalCode, pr_permission_name: finalName, pr_max_minutes_per_month: maxMins, pr_max_count_per_month: maxCount, pr_is_active: isActive }, user?.userId || createdBy, null, 'pr_permission_master_activity_logs');
                    codeMap.set(finalCode.toLowerCase(), res.insertId);
                    nameMap.set(finalName.toLowerCase(), res.insertId);
                    createdCount++;
                }
            }

            return NextResponse.json({
                success: true,
                message: `Permissions: ${createdCount} created, ${updatedCount} updated successfully.`,
                stats: { createdCount, updatedCount }
            });
        }

        return NextResponse.json({ success: false, message: `Unsupported module: ${targetModule}` }, { status: 400 });

    } catch (error: any) {
        console.error('Master bulk import error:', error);
        return NextResponse.json({
            success: false,
            message: error.message || 'Server error while importing master data'
        }, { status: 500 });
    }
}

function parseDateToISO(val: any): string | null {
    if (val === null || val === undefined) return null;
    const str = String(val).trim();
    if (!str) return null;

    // Excel serial number (e.g. 45200)
    const num = Number(str);
    if (!isNaN(num) && num > 20000 && num < 100000) {
        const d = new Date(Math.round((num - 25569) * 86400 * 1000));
        if (!isNaN(d.getTime())) {
            const yyyy = d.getUTCFullYear();
            const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
            const dd = String(d.getUTCDate()).padStart(2, '0');
            return `${yyyy}-${mm}-${dd}`;
        }
    }

    // YYYY-MM-DD
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;

    // YYYY/MM/DD or YYYY.MM.DD
    const ymdMatch = str.match(/^(\d{4})[-/. ](\d{1,2})[-/. ](\d{1,2})/);
    if (ymdMatch && !str.includes('T')) {
        return `${ymdMatch[1]}-${ymdMatch[2].padStart(2, '0')}-${ymdMatch[3].padStart(2, '0')}`;
    }

    // DD-MM-YYYY or DD/MM/YYYY or DD.MM.YYYY
    const dmyMatch = str.match(/^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4})/);
    if (dmyMatch) {
        return `${dmyMatch[3]}-${dmyMatch[2].padStart(2, '0')}-${dmyMatch[1].padStart(2, '0')}`;
    }

    const d = new Date(str);
    if (!isNaN(d.getTime())) {
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    return null;
}
