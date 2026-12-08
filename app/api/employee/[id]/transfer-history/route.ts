import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket } from '@/lib/db';
import { verifyAuth, checkPermission } from '../../../utils/auth';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const { id } = await params;
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const canView = (await checkPermission(user, 'TRANSFER_HISTORY', 'view')) || (await checkPermission(user, 'TRANSFER_EMPLOYEE', 'view'));
    if (!canView) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const query = `
            SELECT 
                t.*,
                fd.pr_department_name as from_department_name,
                td.pr_department_name as to_department_name,
                fsub.pr_subcategory_name as from_subcategory_name,
                tsub.pr_subcategory_name as to_subcategory_name,
                fdes.pr_designation_name as from_designation_name,
                tdes.pr_designation_name as to_designation_name,
                fs.pr_shift_name as from_shift_name,
                ts.pr_shift_name as to_shift_name
            FROM pr_employee_transfer_history t
            LEFT JOIN pr_department_master fd ON t.pr_from_department_id = fd.pr_department_id
            LEFT JOIN pr_department_master td ON t.pr_to_department_id = td.pr_department_id
            LEFT JOIN pr_department_subcategory_master fsub ON t.pr_from_subcategory_id = fsub.pr_subcategory_id
            LEFT JOIN pr_department_subcategory_master tsub ON t.pr_to_subcategory_id = tsub.pr_subcategory_id
            LEFT JOIN pr_designation_master fdes ON t.pr_from_designation_id = fdes.pr_designation_id
            LEFT JOIN pr_designation_master tdes ON t.pr_to_designation_id = tdes.pr_designation_id
            LEFT JOIN pr_shift_master fs ON t.pr_from_shift_id = fs.pr_shift_id
            LEFT JOIN pr_shift_master ts ON t.pr_to_shift_id = ts.pr_shift_id
            WHERE t.pr_employee_id = ?
            ORDER BY t.pr_transfer_date DESC, t.pr_created_at DESC
        `;

        const [rows] = await pool.query<RowDataPacket[]>(query, [id]);

        return NextResponse.json({ success: true, data: rows });
    } catch (error: any) {
        console.error('Fetch transfer history error:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    }
}

export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const { id } = await params;
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated || !user) return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    if (!(await checkPermission(user, 'TRANSFER_EMPLOYEE', 'delete'))) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const body = await request.json();
        const { transferId } = body;

        if (!transferId) return NextResponse.json({ success: false, message: 'Transfer ID required' }, { status: 400 });

        const connection = await pool.getConnection();
        try {
            await connection.beginTransaction();

            // Fetch the transfer details before deleting
            const [transferRows]: any = await connection.query(
                'SELECT * FROM pr_employee_transfer_history WHERE pr_transfer_id = ? AND pr_employee_id = ?',
                [transferId, id]
            );

            if (transferRows.length === 0) {
                await connection.rollback();
                return NextResponse.json({ success: false, message: 'Transfer record not found' }, { status: 404 });
            }

            const deletedTransfer = transferRows[0];

            // Delete the transfer record
            await connection.query(
                'DELETE FROM pr_employee_transfer_history WHERE pr_transfer_id = ? AND pr_employee_id = ?',
                [transferId, id]
            );

            await logActivity(
                user.companyId || deletedTransfer.pr_company_id || 1,
                'Employee Transfer',
                'pr_employee_transfer_history',
                transferId,
                'DELETE',
                deletedTransfer,
                null,
                user.userId,
                parseInt(id),
                'pr_employee_transfer_history_activity_logs'
            );

            // Fetch the new latest transfer
            const [latestRows]: any = await connection.query(
                `SELECT * FROM pr_employee_transfer_history 
                 WHERE pr_employee_id = ? 
                 ORDER BY pr_transfer_date DESC, pr_created_at DESC LIMIT 1`,
                [id]
            );

            const [oldEmpRows]: any = await connection.query('SELECT * FROM pr_employee_master WHERE id = ?', [id]);

            if (latestRows.length > 0) {
                const latest = latestRows[0];
                await connection.query(
                    `UPDATE pr_employee_master 
                     SET pr_department_id = ?, pr_subcategory_id = ?, pr_designation_id = ? 
                     WHERE id = ?`,
                    [latest.pr_to_department_id, latest.pr_to_subcategory_id, latest.pr_to_designation_id, id]
                );

                // Sync active shift assignment
                const [shiftRows]: any = await connection.query(
                    `SELECT * FROM pr_shift_assignment 
                     WHERE pr_employee_id = ? AND pr_is_active = 1 
                     ORDER BY pr_from_date DESC LIMIT 1`,
                    [id]
                );
                if (shiftRows.length > 0) {
                    const activeShift = shiftRows[0];
                    if (String(activeShift.pr_shift_id) !== String(latest.pr_to_shift_id)) {
                        await connection.query(
                            `UPDATE pr_shift_assignment SET pr_shift_id = ? WHERE pr_shift_assignment_id = ?`,
                            [latest.pr_to_shift_id, activeShift.pr_shift_assignment_id]
                        );
                        
                        const [updatedShiftRows]: any = await connection.query(`SELECT * FROM pr_shift_assignment WHERE pr_shift_assignment_id = ?`, [activeShift.pr_shift_assignment_id]);
                        if (updatedShiftRows.length > 0) {
                            await logActivity(
                                user.companyId || 1,
                                'Employee Transfer',
                                'pr_shift_assignment',
                                activeShift.pr_shift_assignment_id,
                                'UPDATE',
                                activeShift,
                                updatedShiftRows[0],
                                user.userId,
                                parseInt(id),
                                'pr_shift_assignment_activity_logs'
                            );
                        }
                    }
                }
            } else {
                // No transfers left. Restore original values from the deleted transfer's FROM fields
                await connection.query(
                    `UPDATE pr_employee_master 
                     SET pr_department_id = ?, pr_subcategory_id = ?, pr_designation_id = ? 
                     WHERE id = ?`,
                    [
                        deletedTransfer.pr_from_department_id,
                        deletedTransfer.pr_from_subcategory_id,
                        deletedTransfer.pr_from_designation_id,
                        id
                    ]
                );

                // Restore active shift assignment to from_shift_id
                const [shiftRows]: any = await connection.query(
                    `SELECT * FROM pr_shift_assignment 
                     WHERE pr_employee_id = ? AND pr_is_active = 1 
                     ORDER BY pr_from_date DESC LIMIT 1`,
                    [id]
                );
                if (shiftRows.length > 0) {
                    const activeShift = shiftRows[0];
                    if (String(activeShift.pr_shift_id) !== String(deletedTransfer.pr_from_shift_id)) {
                        await connection.query(
                            `UPDATE pr_shift_assignment SET pr_shift_id = ? WHERE pr_shift_assignment_id = ?`,
                            [deletedTransfer.pr_from_shift_id, activeShift.pr_shift_assignment_id]
                        );
                        const [updatedShiftRows]: any = await connection.query(`SELECT * FROM pr_shift_assignment WHERE pr_shift_assignment_id = ?`, [activeShift.pr_shift_assignment_id]);
                        if (updatedShiftRows.length > 0) {
                            await logActivity(
                                user.companyId || 1,
                                'Employee Transfer',
                                'pr_shift_assignment',
                                activeShift.pr_shift_assignment_id,
                                'UPDATE',
                                activeShift,
                                updatedShiftRows[0],
                                user.userId,
                                parseInt(id),
                                'pr_shift_assignment_activity_logs'
                            );
                        }
                    }
                }
            }

            const [newEmpRows]: any = await connection.query('SELECT * FROM pr_employee_master WHERE id = ?', [id]);
            await connection.commit();

            if (oldEmpRows?.length > 0 && newEmpRows?.length > 0) {
                await logActivity(
                    user.companyId || newEmpRows[0].pr_company_id || 1,
                    'Employee Transfer',
                    'pr_employee_master',
                    id,
                    'UPDATE',
                    oldEmpRows[0],
                    newEmpRows[0],
                    user.userId,
                    newEmpRows[0].pr_employee_id || parseInt(id),
                    'pr_employee_master_activity_logs'
                );
            }
            return NextResponse.json({ success: true, message: 'Transfer record deleted and master synced successfully' });
        } catch (err) {
            await connection.rollback();
            throw err;
        } finally {
            connection.release();
        }
    } catch (error: any) {
        console.error('Delete transfer history error:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    }
}

export async function PUT(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const { id } = await params;
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated || !user) return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    if (!(await checkPermission(user, 'TRANSFER_EMPLOYEE', 'edit'))) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const body = await request.json();
        const { transferId, transferDate, transferToDate, toDepartmentId, toSubcategoryId, pr_subcategory_id, toDesignationId, toShiftId, reason } = body;

        if (!transferId || !transferDate || !toDepartmentId || !toShiftId) {
            return NextResponse.json({ success: false, message: 'Missing required transfer details' }, { status: 400 });
        }

        const subcategoryId = pr_subcategory_id !== undefined ? pr_subcategory_id : toSubcategoryId;

        const connection = await pool.getConnection();
        try {
            await connection.beginTransaction();

            // Fetch the old transfer details
            const [oldTransferRows]: any = await connection.query(
                'SELECT * FROM pr_employee_transfer_history WHERE pr_transfer_id = ? AND pr_employee_id = ?',
                [transferId, id]
            );

            // Update the transfer record
            await connection.query(
                `UPDATE pr_employee_transfer_history 
                 SET pr_transfer_date = ?, pr_transfer_to_date = ?, 
                     pr_to_department_id = ?, pr_to_subcategory_id = ?, 
                     pr_to_designation_id = ?, pr_to_shift_id = ?, pr_reason = ? 
                 WHERE pr_transfer_id = ? AND pr_employee_id = ?`,
                [
                    transferDate, transferToDate || null,
                    toDepartmentId, subcategoryId === "" ? null : (subcategoryId || null),
                    toDesignationId || null, toShiftId,
                    reason || null,
                    transferId, id
                ]
            );

            // Fetch the updated transfer details
            const [updatedTransferRows]: any = await connection.query(
                'SELECT * FROM pr_employee_transfer_history WHERE pr_transfer_id = ? AND pr_employee_id = ?',
                [transferId, id]
            );

            if (oldTransferRows.length > 0 && updatedTransferRows.length > 0) {
                await logActivity(
                    user.companyId || oldTransferRows[0].pr_company_id || 1,
                    'Employee Transfer',
                    'pr_employee_transfer_history',
                    transferId,
                    'UPDATE',
                    oldTransferRows[0],
                    updatedTransferRows[0],
                    user.userId,
                    parseInt(id),
                    'pr_employee_transfer_history_activity_logs'
                );
            }

            // Fetch the new latest transfer to update the master record
            const [latestRows]: any = await connection.query(
                `SELECT * FROM pr_employee_transfer_history 
                 WHERE pr_employee_id = ? 
                 ORDER BY pr_transfer_date DESC, pr_created_at DESC LIMIT 1`,
                [id]
            );

            const [oldEmpRows]: any = await connection.query('SELECT * FROM pr_employee_master WHERE id = ?', [id]);

            if (latestRows.length > 0) {
                const latest = latestRows[0];
                await connection.query(
                    `UPDATE pr_employee_master 
                     SET pr_department_id = ?, pr_subcategory_id = ?, pr_designation_id = ? 
                     WHERE id = ?`,
                    [latest.pr_to_department_id, latest.pr_to_subcategory_id, latest.pr_to_designation_id, id]
                );

                // Sync active shift assignment
                const [shiftRows]: any = await connection.query(
                    `SELECT * FROM pr_shift_assignment 
                     WHERE pr_employee_id = ? AND pr_is_active = 1 
                     ORDER BY pr_from_date DESC LIMIT 1`,
                    [id]
                );
                if (shiftRows.length > 0) {
                    const activeShift = shiftRows[0];
                    if (String(activeShift.pr_shift_id) !== String(latest.pr_to_shift_id)) {
                        await connection.query(
                            `UPDATE pr_shift_assignment SET pr_shift_id = ? WHERE pr_shift_assignment_id = ?`,
                            [latest.pr_to_shift_id, activeShift.pr_shift_assignment_id]
                        );
                        const [updatedShiftRows]: any = await connection.query(`SELECT * FROM pr_shift_assignment WHERE pr_shift_assignment_id = ?`, [activeShift.pr_shift_assignment_id]);
                        if (updatedShiftRows.length > 0) {
                            await logActivity(
                                user.companyId || 1,
                                'Employee Transfer',
                                'pr_shift_assignment',
                                activeShift.pr_shift_assignment_id,
                                'UPDATE',
                                activeShift,
                                updatedShiftRows[0],
                                user.userId,
                                parseInt(id),
                                'pr_shift_assignment_activity_logs'
                            );
                        }
                    }
                }
            }

            const [newEmpRows]: any = await connection.query('SELECT * FROM pr_employee_master WHERE id = ?', [id]);
            await connection.commit();

            if (latestRows.length > 0 && oldEmpRows?.length > 0 && newEmpRows?.length > 0) {
                await logActivity(
                    user.companyId || newEmpRows[0].pr_company_id || 1,
                    'Employee Transfer',
                    'pr_employee_master',
                    id,
                    'UPDATE',
                    oldEmpRows[0],
                    newEmpRows[0],
                    user.userId,
                    newEmpRows[0].pr_employee_id || parseInt(id),
                    'pr_employee_master_activity_logs'
                );
            }
            return NextResponse.json({ success: true, message: 'Transfer updated and master synced successfully' });
        } catch (err) {
            await connection.rollback();
            throw err;
        } finally {
            connection.release();
        }
    } catch (error: any) {
        console.error('Update transfer history error:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    }
}
