import 'server-only';
import pool, { RowDataPacket, ResultSetHeader } from './db';
import { sqlEmployeeJoinOn } from './utils/employeeSql';
import { logActivity } from './activity-logger';

export interface Incentive {
    pr_incentive_id: number;
    pr_employee_id: number;
    pr_payroll_id: number | null;
    pr_incentive_month: string;
    pr_incentive_amount: number;
    pr_incentive_type: string | null;
    pr_reason: string | null;
    pr_approved_by: string | null;
    pr_approved_at: string | null;
    pr_status: 'PENDING' | 'APPROVED' | 'REJECTED';
    pr_created_at: string;
    pr_created_by: string | null;
    pr_updated_at: string;
    pr_updated_by: string | null;
}

export interface IncentiveInput {
    employeeId: number;
    payrollMonth: string; // Format: "YYYY-MM"
    incentiveAmount: number;
    incentiveType?: string;
    reason?: string;
    createdBy?: string;
}

/**
 * Create a new incentive record
 */
export async function createIncentive(data: IncentiveInput): Promise<number> {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

        // Ensure amount is rounded to 2 decimal places before inserting
        const roundedAmount = Math.round(data.incentiveAmount * 100) / 100;

        const [result] = await connection.query<ResultSetHeader>(
            `INSERT INTO pr_incentive (
                pr_employee_id, pr_incentive_month, pr_incentive_amount,
                pr_incentive_type, pr_reason, pr_status,
                pr_created_at, pr_created_by
            ) VALUES (?, ?, ?, ?, ?, 'APPROVED', ?, ?)`,
            [
                data.employeeId,
                data.payrollMonth,
                roundedAmount,
                data.incentiveType || null,
                data.reason || null,
                now,
                data.createdBy || 'SYSTEM'
            ]
        );

        const [newRows] = await connection.query<RowDataPacket[]>(
            'SELECT * FROM pr_incentive WHERE pr_incentive_id = ? LIMIT 1',
            [result.insertId]
        );
        const [empRows] = await connection.query<RowDataPacket[]>(
            'SELECT pr_company_id FROM pr_employee_master WHERE id = ? OR pr_employee_id = ? LIMIT 1',
            [data.employeeId, data.employeeId]
        );
        const companyId = empRows[0]?.pr_company_id || null;

        await connection.commit();

        await logActivity(
            companyId,
            'Incentive',
            'pr_incentive',
            result.insertId,
            'INSERT',
            null,
            newRows[0] || { pr_incentive_id: result.insertId, pr_employee_id: data.employeeId, pr_incentive_month: data.payrollMonth, pr_incentive_amount: roundedAmount, pr_incentive_type: data.incentiveType || null, pr_reason: data.reason || null },
            data.createdBy || 'SYSTEM',
            data.employeeId,
            'pr_incentive_activity_logs'
        );

        return result.insertId;
    } catch (error) {
        await connection.rollback();
        console.error('Error creating incentive:', error);
        throw error;
    } finally {
        connection.release();
    }
}

/**
 * Get all incentives for an employee for a specific month
 */
export async function getIncentivesByEmployeeMonth(
    employeeId: number,
    payrollMonth: string
): Promise<Incentive[]> {
    try {
        const query = `
            SELECT i.* FROM pr_incentive i
            JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('i', 'e', { preference: 'pk_first' })}
            WHERE i.pr_employee_id = ? AND i.pr_incentive_month = ?
            AND e.pr_is_active = 1 AND e.pr_employment_status = 'ACTIVE'
            ORDER BY i.pr_created_at DESC
        `;
        const [rows] = await pool.query<RowDataPacket[]>(query, [employeeId, payrollMonth]);

        return rows as Incentive[];
    } catch (error) {
        console.error('Error fetching incentives:', error);
        throw error;
    }
}

/**
 * Get total approved incentive amount for an employee for a specific month
 */
export async function getTotalIncentiveAmount(
    employeeId: number,
    payrollMonth: string
): Promise<number> {
    try {
        const query = `
            SELECT COALESCE(SUM(pr_incentive_amount), 0) as total
            FROM pr_incentive i
            JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('i', 'e', { preference: 'pk_first' })}
            WHERE i.pr_employee_id = ? 
            AND i.pr_incentive_month = ?
            AND i.pr_status = 'APPROVED'
            AND e.pr_is_active = 1 AND e.pr_employment_status = 'ACTIVE'
        `;
        const [rows] = await pool.query<RowDataPacket[]>(query, [employeeId, payrollMonth]);

        return parseFloat(rows[0]?.total || '0') || 0;
    } catch (error) {
        console.error('Error fetching total incentive:', error);
        return 0;
    }
}

/**
 * Update an incentive record
 */
export async function updateIncentive(
    incentiveId: number,
    data: Partial<IncentiveInput>,
    updatedBy?: string
): Promise<boolean> {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        const updates: string[] = [];
        const values: any[] = [];

        if (data.incentiveAmount !== undefined) {
            updates.push('pr_incentive_amount = ?');
            values.push(data.incentiveAmount);
        }
        if (data.incentiveType !== undefined) {
            updates.push('pr_incentive_type = ?');
            values.push(data.incentiveType || null);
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

        values.push(incentiveId);

        await connection.query(
            `UPDATE pr_incentive SET ${updates.join(', ')}, pr_updated_at = NOW()
             WHERE pr_incentive_id = ?`,
            values
        );

        await connection.commit();
        return true;
    } catch (error) {
        await connection.rollback();
        console.error('Error updating incentive:', error);
        throw error;
    } finally {
        connection.release();
    }
}

/**
 * Delete an incentive record
 */
export async function deleteIncentive(incentiveId: number): Promise<boolean> {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        await connection.query(
            `DELETE FROM pr_incentive WHERE pr_incentive_id = ?`,
            [incentiveId]
        );

        await connection.commit();
        return true;
    } catch (error) {
        await connection.rollback();
        console.error('Error deleting incentive:', error);
        throw error;
    } finally {
        connection.release();
    }
}

/**
 * Get incentive by ID
 */
export async function getIncentiveById(incentiveId: number): Promise<Incentive | null> {
    try {
        const [rows] = await pool.query<RowDataPacket[]>(
            `SELECT * FROM pr_incentive WHERE pr_incentive_id = ?`,
            [incentiveId]
        );

        return rows.length > 0 ? (rows[0] as Incentive) : null;
    } catch (error) {
        console.error('Error fetching incentive:', error);
        throw error;
    }
}

