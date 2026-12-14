import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader } from '@/lib/db';
import { verifyAuth, checkPermission } from '../../utils/auth';
import { logActivity, resolveChangedByName } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    if (!(await checkPermission(user, 'TRANSFER_EMPLOYEE', 'create'))) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    const connection = await pool.getConnection();

    try {
        const data = await request.json();
        const { employeeId, toDepartmentId, toDesignationId, toShiftId, transferDate, transferToDate, reason } = data;

        if (!employeeId || !toDepartmentId || !toShiftId || !transferDate) {
            return NextResponse.json({ success: false, message: 'Missing required transfer details' }, { status: 400 });
        }

        await connection.beginTransaction();

        // 0. Check for existing transfer on the same date
        const [existingTransfer] = await connection.query<RowDataPacket[]>(
            'SELECT pr_transfer_id FROM pr_employee_transfer_history WHERE pr_employee_id = ? AND pr_transfer_date = ?',
            [employeeId, transferDate]
        );

        if (existingTransfer.length > 0) {
            await connection.rollback();
            return NextResponse.json({ success: false, message: 'A transfer has already been executed on this date. Please select a different date.' }, { status: 400 });
        }

        // 1. Fetch current employee data
        const [empRows] = await connection.query<RowDataPacket[]>(
            'SELECT * FROM pr_employee_master WHERE id = ?',
            [employeeId]
        );

        if (empRows.length === 0) {
            throw new Error('Employee not found');
        }

        const emp = empRows[0];
        const companyId = emp.pr_company_id;
        const fromDeptId = emp.pr_department_id;
        const fromSubcategoryId = emp.pr_subcategory_id;
        const fromDesigId = emp.pr_designation_id;

        let finalDesignationId = toDesignationId || fromDesigId;
        if (finalDesignationId === "") finalDesignationId = null;

        // 2. Fetch current active shift
        const [shiftRows] = await connection.query<RowDataPacket[]>(
            `SELECT * 
             FROM pr_shift_assignment 
             WHERE pr_employee_id = ? AND pr_is_active = 1 
             AND pr_from_date <= ? AND pr_to_date >= ?
             ORDER BY pr_from_date DESC LIMIT 1`,
            [employeeId, transferDate, transferDate]
        );

        const targetSubcategoryId = data.pr_subcategory_id !== undefined ? data.pr_subcategory_id : data.toSubcategoryId;
        const finalSubcategoryId = targetSubcategoryId === "" ? null : (targetSubcategoryId || fromSubcategoryId);
        const normId = (v: any) => (v === null || v === undefined || v === '' ? null : Number(v));
        const currentShiftId = shiftRows.length > 0 ? shiftRows[0].pr_shift_id : null;

        if (
            normId(fromDeptId) === normId(toDepartmentId) &&
            normId(fromSubcategoryId) === normId(finalSubcategoryId) &&
            normId(fromDesigId) === normId(finalDesignationId) &&
            normId(currentShiftId) === normId(toShiftId)
        ) {
            await connection.rollback();
            return NextResponse.json(
                {
                    success: false,
                    message: 'No changes detected: Department, Sub-Department, Designation, and Shift are already the same.'
                },
                { status: 400 }
            );
        }

        let fromShiftId = null;
        if (shiftRows.length > 0) {
            fromShiftId = shiftRows[0].pr_shift_id;

            // Calculate transferDate - 1 day for closing the old shift
            const tDate = new Date(transferDate);
            tDate.setDate(tDate.getDate() - 1);
            const closeDate = tDate.toISOString().split('T')[0];

            // Close current shift
            await connection.query(
                'UPDATE pr_shift_assignment SET pr_to_date = ? WHERE pr_shift_assignment_id = ?',
                [closeDate, shiftRows[0].pr_shift_assignment_id]
            );

            // Fetch the updated shift to log
            const [updatedShiftRows] = await connection.query<RowDataPacket[]>(
                'SELECT * FROM pr_shift_assignment WHERE pr_shift_assignment_id = ?',
                [shiftRows[0].pr_shift_assignment_id]
            );

            if (shiftRows.length > 0 && updatedShiftRows.length > 0) {
                await connection.query(`
                    INSERT INTO pr_shift_assignment_activity_logs (
                        pr_company_id, pr_employee_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                `, [
                    companyId || 1,
                    employeeId,
                    'Employee Transfer',
                    'pr_shift_assignment',
                    shiftRows[0].pr_shift_assignment_id,
                    'UPDATE',
                    JSON.stringify(shiftRows[0]),
                    JSON.stringify(updatedShiftRows[0]),
                    (await resolveChangedByName(user.username || user.userId)) || 'SYSTEM'
                ]);
            }
        }

        // 3. Insert into transfer history
        const finalToDate = transferToDate || null;
        const historyQuery = `
            INSERT INTO pr_employee_transfer_history (
                pr_company_id, pr_employee_id, pr_transfer_date, pr_transfer_to_date,
                pr_from_department_id, pr_to_department_id,
                pr_from_subcategory_id, pr_to_subcategory_id,
                pr_from_designation_id, pr_to_designation_id,
                pr_from_shift_id, pr_to_shift_id, pr_reason,
                pr_created_at, pr_created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)
        `;
        const [historyRes]: any = await connection.query(historyQuery, [
            companyId, employeeId, transferDate, finalToDate,
            fromDeptId, toDepartmentId,
            fromSubcategoryId, finalSubcategoryId,
            fromDesigId, finalDesignationId,
            fromShiftId, toShiftId, reason || null,
            user?.username || 'SYSTEM'
        ]);
        const [newHistoryRows] = await connection.query<RowDataPacket[]>(
            'SELECT * FROM pr_employee_transfer_history WHERE pr_transfer_id = ? LIMIT 1',
            [historyRes.insertId]
        );

        // 4. Update employee master
        let updateQuery = 'UPDATE pr_employee_master SET pr_department_id = ?, pr_designation_id = ?';
        let updateParams: any[] = [toDepartmentId, finalDesignationId];

        if (targetSubcategoryId !== undefined) {
            updateQuery += ', pr_subcategory_id = ?';
            updateParams.push(targetSubcategoryId === "" ? null : targetSubcategoryId);
        }

        updateQuery += ' WHERE id = ?';
        updateParams.push(employeeId);

        await connection.query(updateQuery, updateParams);
        const [updatedEmpRows] = await connection.query<RowDataPacket[]>(
            'SELECT * FROM pr_employee_master WHERE id = ?',
            [employeeId]
        );

        // 5. Insert new shift
        const shiftToDate = transferToDate || '2099-12-31';
        const newShiftQuery = `
            INSERT INTO pr_shift_assignment (
                pr_company_id, pr_employee_id, pr_shift_id,
                pr_from_date, pr_to_date, pr_is_active, pr_created_by
            ) VALUES (?, ?, ?, ?, ?, 1, ?)
        `;
        const [newShiftRes]: any = await connection.query(newShiftQuery, [
            companyId, employeeId, toShiftId, transferDate, shiftToDate, user?.username || 'SYSTEM'
        ]);
        const [newShiftAssignRows] = await connection.query<RowDataPacket[]>(
            'SELECT * FROM pr_shift_assignment WHERE pr_shift_assignment_id = ? LIMIT 1',
            [newShiftRes.insertId]
        );

        await connection.commit();

        const actorId = user?.userId ? String(user.userId) : (user?.username || 'SYSTEM');
        const empBizId = emp.pr_employee_id || Number(employeeId);

        await logActivity(
            companyId,
            'Employee Transfer',
            'pr_employee_transfer_history',
            historyRes.insertId,
            'INSERT',
            null,
            newHistoryRows[0] || { pr_transfer_id: historyRes.insertId, pr_company_id: companyId, pr_employee_id: employeeId, pr_transfer_date: transferDate, pr_to_department_id: toDepartmentId, pr_to_designation_id: finalDesignationId, pr_to_shift_id: toShiftId },
            actorId,
            empBizId,
            'pr_employee_transfer_history_activity_logs'
        );

        await logActivity(
            companyId,
            'Employee Transfer',
            'pr_shift_assignment',
            newShiftRes.insertId,
            'INSERT',
            null,
            newShiftAssignRows[0] || { pr_shift_assignment_id: newShiftRes.insertId, pr_company_id: companyId, pr_employee_id: employeeId, pr_shift_id: toShiftId, pr_from_date: transferDate, pr_to_date: shiftToDate },
            actorId,
            empBizId,
            'pr_shift_assignment_activity_logs'
        );

        if (updatedEmpRows.length > 0) {
            await logActivity(
                companyId,
                'Employee Transfer',
                'pr_employee_master',
                employeeId,
                'UPDATE',
                emp,
                updatedEmpRows[0],
                actorId,
                empBizId,
                'pr_employee_master_activity_logs'
            );
        }

        return NextResponse.json({ success: true, message: 'Employee transferred successfully' });
    } catch (error: any) {
        await connection.rollback();
        console.error('Transfer error:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    } finally {
        connection.release();
    }
}
