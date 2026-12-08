import 'server-only';
import pool, { RowDataPacket, ResultSetHeader } from './db';
import { logActivity } from './activity-logger';

export interface Deduction {
    pr_deduction_id: number;
    pr_employee_id: number;
    pr_payroll_id: number | null;
    pr_deduction_month: string;
    pr_deduction_amount: number;
    pr_deduction_type: string | null;
    pr_reason: string | null;
    pr_approved_by: string | null;
    pr_approved_at: string | null;
    pr_status: 'PENDING' | 'APPROVED' | 'REJECTED';
    pr_created_at: string;
    pr_created_by: string | null;
    pr_updated_at: string;
    pr_updated_by: string | null;
}

export interface DeductionInput {
    employeeId: number;
    payrollMonth: string; // Format: "YYYY-MM"
    deductionAmount: number;
    deductionType?: string;
    reason?: string;
    createdBy?: string;
}

/**
 * Create a new deduction record
 */
export async function createDeduction(data: DeductionInput): Promise<number> {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

        // Ensure amount is rounded to 2 decimal places before inserting
        const roundedAmount = Math.round(data.deductionAmount * 100) / 100;

        const [result] = await connection.query<ResultSetHeader>(
            `INSERT INTO pr_deduction (
                pr_employee_id, pr_deduction_month, pr_deduction_amount,
                pr_deduction_type, pr_reason, pr_status,
                pr_created_at, pr_created_by, pr_company_id
            ) VALUES (?, ?, ?, ?, ?, 'APPROVED', ?, ?, 1)`,
            [
                data.employeeId,
                data.payrollMonth,
                roundedAmount,
                data.deductionType || null,
                data.reason || null,
                now,
                data.createdBy || 'SYSTEM'
            ]
        );

        const [newRows] = await connection.query<RowDataPacket[]>(
            'SELECT * FROM pr_deduction WHERE pr_deduction_id = ? LIMIT 1',
            [result.insertId]
        );
        const [empRows] = await connection.query<RowDataPacket[]>(
            'SELECT pr_company_id FROM pr_employee_master WHERE id = ? OR pr_employee_id = ? LIMIT 1',
            [data.employeeId, data.employeeId]
        );
        const companyId = empRows[0]?.pr_company_id || newRows[0]?.pr_company_id || 1;

        await connection.commit();

        await logActivity(
            companyId,
            'Deduction',
            'pr_deduction',
            result.insertId,
            'INSERT',
            null,
            newRows[0] || { pr_deduction_id: result.insertId, pr_employee_id: data.employeeId, pr_deduction_month: data.payrollMonth, pr_deduction_amount: roundedAmount, pr_deduction_type: data.deductionType || null, pr_reason: data.reason || null },
            data.createdBy || 'SYSTEM',
            data.employeeId,
            'pr_deduction_activity_logs'
        );

        return result.insertId;
    } catch (error) {
        await connection.rollback();
        console.error('Error creating deduction:', error);
        throw error;
    } finally {
        connection.release();
    }
}

/**
 * Get all deductions for an employee for a specific month
 */
export async function getDeductionsByEmployeeMonth(
    employeeId: number,
    payrollMonth: string
): Promise<Deduction[]> {
    try {
        const query = `
            SELECT d.* FROM pr_deduction d
            JOIN pr_employee_master e ON d.pr_employee_id = e.id
            WHERE d.pr_employee_id = ? AND d.pr_deduction_month = ?
            AND e.pr_is_active = 1 AND e.pr_employment_status = 'ACTIVE'
            ORDER BY d.pr_created_at DESC
        `;
        const [rows] = await pool.query<RowDataPacket[]>(query, [employeeId, payrollMonth]);

        return rows as Deduction[];
    } catch (error) {
        console.error('Error fetching deductions:', error);
        throw error;
    }
}

/**
 * Get total approved deduction amount for an employee for a specific month
 */
export async function getTotalDeductionAmount(
    employeeId: number,
    payrollMonth: string
): Promise<number> {
    try {
        const query = `
            SELECT COALESCE(SUM(pr_deduction_amount), 0) as total
            FROM pr_deduction d
            JOIN pr_employee_master e ON d.pr_employee_id = e.id
            WHERE d.pr_employee_id = ? 
            AND d.pr_deduction_month = ?
            AND d.pr_status = 'APPROVED'
            AND e.pr_is_active = 1 AND e.pr_employment_status = 'ACTIVE'
        `;
        const [rows] = await pool.query<RowDataPacket[]>(query, [employeeId, payrollMonth]);

        return parseFloat(rows[0]?.total || '0') || 0;
    } catch (error) {
        console.error('Error fetching total deduction:', error);
        return 0;
    }
}

/**
 * Update a deduction record
 */
export async function updateDeduction(
    deductionId: number,
    data: Partial<DeductionInput>,
    updatedBy?: string
): Promise<boolean> {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        const [oldRecords] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_deduction WHERE pr_deduction_id = ?', [deductionId]);
        const oldData = oldRecords.length > 0 ? oldRecords[0] : null;

        const updates: string[] = [];
        const values: any[] = [];

        if (data.deductionAmount !== undefined) {
            updates.push('pr_deduction_amount = ?');
            values.push(data.deductionAmount);
        }
        if (data.deductionType !== undefined) {
            updates.push('pr_deduction_type = ?');
            values.push(data.deductionType || null);
        }
        if (data.reason !== undefined) {
            updates.push('pr_reason = ?');
            values.push(data.reason || null);
        }
        if (updatedBy) {
            updates.push('pr_updated_by = ?');
            values.push(updatedBy);
        }

        if (updates.length === 0) {
            await connection.rollback();
            return false;
        }

        values.push(deductionId);

        await connection.query(
            `UPDATE pr_deduction SET ${updates.join(', ')}, pr_updated_at = NOW()
             WHERE pr_deduction_id = ?`,
            values
        );

        await connection.commit();

        if (oldData) {
            try {
                const [newRecords] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_deduction WHERE pr_deduction_id = ?', [deductionId]);
                await logActivity(
                    oldData.pr_company_id,
                    'Deductions',
                    'pr_deduction',
                    deductionId,
                    'UPDATE',
                    oldData,
                    newRecords.length > 0 ? newRecords[0] : null,
                    updatedBy || 'SYSTEM',
                    oldData.pr_employee_id,
                    'pr_deduction_activity_logs'
                );
            } catch (logErr) {
                console.error('Error logging deduction update:', logErr);
            }
        }

        return true;
    } catch (error) {
        await connection.rollback();
        console.error('Error updating deduction:', error);
        throw error;
    } finally {
        connection.release();
    }
}

/**
 * Delete a deduction record
 */
export async function deleteDeduction(deductionId: number, deletedBy: string = 'SYSTEM'): Promise<boolean> {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        const [oldRecords] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_deduction WHERE pr_deduction_id = ?', [deductionId]);
        const oldData = oldRecords.length > 0 ? oldRecords[0] : null;

        await connection.query(
            `DELETE FROM pr_deduction WHERE pr_deduction_id = ?`,
            [deductionId]
        );

        await connection.commit();

        if (oldData) {
            try {
                await logActivity(
                    oldData.pr_company_id,
                    'Deductions',
                    'pr_deduction',
                    deductionId,
                    'DELETE',
                    oldData,
                    null,
                    deletedBy,
                    oldData.pr_employee_id,
                    'pr_deduction_activity_logs'
                );
            } catch (logErr) {
                console.error('Error logging deduction deletion:', logErr);
            }
        }

        return true;
    } catch (error) {
        await connection.rollback();
        console.error('Error deleting deduction:', error);
        throw error;
    } finally {
        connection.release();
    }
}

/**
 * Get deduction by ID
 */
export async function getDeductionById(deductionId: number): Promise<Deduction | null> {
    try {
        const [rows] = await pool.query<RowDataPacket[]>(
            `SELECT * FROM pr_deduction WHERE pr_deduction_id = ?`,
            [deductionId]
        );

        return rows.length > 0 ? (rows[0] as Deduction) : null;
    } catch (error) {
        console.error('Error fetching deduction:', error);
        throw error;
    }
}
