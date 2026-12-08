import 'server-only';
import pool, { RowDataPacket, ResultSetHeader } from './db';
import { Shift } from './types';

/**
 * Get all shifts from the database
 */
export async function getAllShifts(companyId?: number): Promise<Shift[]> {
    try {
        const whereClause = companyId ? 'WHERE (s.pr_company_id = ? OR s.pr_company_id IS NULL)' : '';
        const params = companyId ? [companyId] : [];
        const [rows] = await pool.query<RowDataPacket[]>(
            `SELECT 
                s.*,
                COUNT(DISTINCT sa.pr_employee_id) AS member_count
            FROM pr_shift_master s
            LEFT JOIN pr_shift_assignment sa ON s.pr_shift_id = sa.pr_shift_id AND sa.pr_is_active = 1
            ${whereClause}
            GROUP BY s.pr_shift_id
            ORDER BY s.pr_shift_id ASC`,
            params
        );
        return rows as Shift[];
    } catch (error) {
        console.error('Error fetching all shifts:', error);
        throw error;
    }
}

/**
 * Get only active shifts
 */
export async function getActiveShifts(companyId?: number): Promise<Shift[]> {
    try {
        const whereClause = companyId 
            ? 'WHERE s.pr_is_active = 1 AND (s.pr_company_id = ? OR s.pr_company_id IS NULL)' 
            : 'WHERE s.pr_is_active = 1';
        const params = companyId ? [companyId] : [];
        const [rows] = await pool.query<RowDataPacket[]>(
            `SELECT 
                s.*,
                COUNT(DISTINCT sa.pr_employee_id) AS member_count
            FROM pr_shift_master s
            LEFT JOIN pr_shift_assignment sa ON s.pr_shift_id = sa.pr_shift_id AND sa.pr_is_active = 1
            ${whereClause}
            GROUP BY s.pr_shift_id
            ORDER BY s.pr_shift_id ASC`,
            params
        );
        return rows as Shift[];
    } catch (error) {
        console.error('Error fetching active shifts:', error);
        throw error;
    }
}

/**
 * Get a single shift by ID
 */
export async function getShiftById(shiftId: number): Promise<Shift | null> {
    try {
        const [rows] = await pool.query<RowDataPacket[]>(
            'SELECT * FROM pr_shift_master WHERE pr_shift_id = ?',
            [shiftId]
        );
        return rows.length > 0 ? (rows[0] as Shift) : null;
    } catch (error) {
        console.error('Error fetching shift by ID:', error);
        throw error;
    }
}

/**
 * Create a new shift
 * 
 * Night Shift Logic:
 * - Night shift is determined by time comparison: if pr_end_time < pr_start_time, shift crosses midnight
 * - Example: 22:00 to 06:00 → Night Shift (06:00 < 22:00)
 * - Example: 09:00 to 18:00 → Day Shift (18:00 > 09:00)
 * - The pr_is_night_shift flag should be validated before calling this function
 */
export interface ShiftWriteInput {
    pr_shift_code?: string | null;
    pr_shift_name: string;
    pr_start_time: string;
    pr_end_time: string;
    pr_grace_in_minutes?: number | null;
    pr_grace_out_minutes?: number | null;
    pr_break_minutes?: number | null;
    pr_is_night_shift?: boolean | number | null;
    pr_is_active?: boolean | number | null;
    pr_is_saturday_short_day?: boolean | number | null;
    pr_short_days?: string | null;
    pr_saturday_start_time?: string | null;
    pr_saturday_end_time?: string | null;
    pr_saturday_break_minutes?: number | null;
    pr_saturday_grace_in_minutes?: number | null;
    pr_saturday_grace_out_minutes?: number | null;
    pr_saturday_full_day_hours?: number | null;
}

function toNullableFlag(val: boolean | number | null | undefined): 0 | 1 | null {
    if (val === undefined || val === null) return null;
    return val ? 1 : 0;
}

function mapCommonShiftValues(data: ShiftWriteInput) {
    return [
        data.pr_shift_code?.trim() || null,
        data.pr_shift_name,
        data.pr_start_time,
        data.pr_end_time,
        data.pr_grace_in_minutes ?? null,
        data.pr_grace_out_minutes ?? null,
        data.pr_break_minutes ?? null,
        data.pr_is_night_shift ? 1 : 0,
        toNullableFlag(data.pr_is_active),
        toNullableFlag(data.pr_is_saturday_short_day),
        data.pr_short_days?.trim() || null,
        data.pr_saturday_start_time?.trim() || null,
        data.pr_saturday_end_time?.trim() || null,
        data.pr_saturday_break_minutes ?? null,
        data.pr_saturday_grace_in_minutes ?? null,
        data.pr_saturday_grace_out_minutes ?? null,
        data.pr_saturday_full_day_hours ?? null,
    ];
}

export async function createShift(data: ShiftWriteInput & {
    pr_company_id: number;
    pr_created_by?: string;
}): Promise<number> {
    const connection = await pool.getConnection();
    try {
        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

        const query = `
            INSERT INTO pr_shift_master (
                pr_company_id, pr_shift_code, pr_shift_name,
                pr_start_time, pr_end_time, pr_grace_in_minutes, pr_grace_out_minutes,
                pr_break_minutes, pr_is_night_shift, pr_is_active,
                pr_is_saturday_short_day, pr_short_days, pr_saturday_start_time, pr_saturday_end_time,
                pr_saturday_break_minutes, pr_saturday_grace_in_minutes, pr_saturday_grace_out_minutes,
                pr_saturday_full_day_hours,
                pr_created_at, pr_created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `;

        const [result] = await connection.execute<ResultSetHeader>(query, [
            data.pr_company_id,
            ...mapCommonShiftValues(data),
            now,
            data.pr_created_by || 'SYSTEM'
        ]);

        return result.insertId;
    } catch (error) {
        console.error('Error creating shift:', error);
        throw error;
    } finally {
        connection.release();
    }
}

/**
 * Update an existing shift
 */
export async function updateShift(
    shiftId: number,
    data: ShiftWriteInput & {
        pr_updated_by?: string;
    }
): Promise<boolean> {
    const connection = await pool.getConnection();
    try {
        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

        const query = `
            UPDATE pr_shift_master
            SET pr_shift_code = ?, pr_shift_name = ?, pr_start_time = ?,
                pr_end_time = ?, pr_grace_in_minutes = ?, pr_grace_out_minutes = ?,
                pr_break_minutes = ?, pr_is_night_shift = ?, pr_is_active = ?,
                pr_is_saturday_short_day = ?, pr_short_days = ?, pr_saturday_start_time = ?, pr_saturday_end_time = ?,
                pr_saturday_break_minutes = ?, pr_saturday_grace_in_minutes = ?, pr_saturday_grace_out_minutes = ?,
                pr_saturday_full_day_hours = ?,
                pr_updated_at = ?, pr_updated_by = ?
            WHERE pr_shift_id = ?
        `;

        const [result] = await connection.execute<ResultSetHeader>(query, [
            ...mapCommonShiftValues(data),
            now,
            data.pr_updated_by || 'SYSTEM',
            shiftId
        ]);

        return result.affectedRows > 0;
    } catch (error) {
        console.error('Error updating shift:', error);
        throw error;
    } finally {
        connection.release();
    }
}

/**
 * Toggle shift active status
 */
export async function toggleShiftStatus(
    shiftId: number,
    isActive: boolean,
    updatedBy?: string
): Promise<boolean> {
    const connection = await pool.getConnection();
    try {
        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

        const query = `
            UPDATE pr_shift_master
            SET pr_is_active = ?, pr_updated_at = ?, pr_updated_by = ?
            WHERE pr_shift_id = ?
        `;

        const [result] = await connection.execute<ResultSetHeader>(query, [
            isActive ? 1 : 0,
            now,
            updatedBy || 'SYSTEM',
            shiftId
        ]);

        return result.affectedRows > 0;
    } catch (error) {
        console.error('Error toggling shift status:', error);
        throw error;
    } finally {
        connection.release();
    }
}

/**
 * Delete a shift by ID
 */
export async function deleteShift(shiftId: number): Promise<boolean> {
    const connection = await pool.getConnection();
    try {
        const query = `DELETE FROM pr_shift_master WHERE pr_shift_id = ?`;

        const [result] = await connection.execute<ResultSetHeader>(query, [shiftId]);

        return result.affectedRows > 0;
    } catch (error) {
        console.error('Error deleting shift:', error);
        throw error;
    } finally {
        connection.release();
    }
}
