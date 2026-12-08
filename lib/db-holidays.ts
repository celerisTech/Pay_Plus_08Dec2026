import 'server-only';
import pool, { RowDataPacket, ResultSetHeader } from './db';
import { Holiday } from './types';

export interface HolidayQueryParams {
    companyId?: number;
    year?: number;
    month?: number;
    search?: string;
    type?: 'PAID' | 'UNPAID';
    activeOnly?: boolean;
}

export interface HolidaySummary {
    totalHolidays: number;
    paidHolidays: number;
    unpaidHolidays: number;
}

/**
 * Get holidays matching query filters
 */
export async function getHolidays(params: HolidayQueryParams): Promise<Holiday[]> {
    try {
        let query = `
            SELECT 
                h.pr_holiday_id,
                h.pr_company_id,
                h.pr_holiday_name,
                DATE_FORMAT(h.pr_holiday_date, '%Y-%m-%d') AS pr_holiday_date,
                h.pr_holiday_type,
                COALESCE(h.pr_holiday_session, 'FULL_DAY') AS pr_holiday_session,
                h.pr_applicable_branch,
                h.pr_description,
                h.pr_is_active,
                h.pr_created_by,
                h.pr_updated_by,
                h.pr_created_at,
                h.pr_updated_at,
                c.pr_company_name
            FROM pr_holiday_master h
            LEFT JOIN pr_company_master c ON c.pr_company_id = h.pr_company_id
            WHERE 1=1
        `;
        const sqlParams: any[] = [];

        if (params.companyId) {
            query += ' AND h.pr_company_id = ?';
            sqlParams.push(params.companyId);
        }

        if (params.year) {
            query += ' AND YEAR(h.pr_holiday_date) = ?';
            sqlParams.push(params.year);
        }

        if (params.month) {
            query += ' AND MONTH(h.pr_holiday_date) = ?';
            sqlParams.push(params.month);
        }

        if (params.type) {
            query += ' AND h.pr_holiday_type = ?';
            sqlParams.push(params.type);
        }

        if (params.activeOnly !== false) {
            query += ' AND h.pr_is_active = 1';
        }

        if (params.search && params.search.trim()) {
            query += ' AND (h.pr_holiday_name LIKE ? OR h.pr_applicable_branch LIKE ? OR h.pr_description LIKE ?)';
            const term = `%${params.search.trim()}%`;
            sqlParams.push(term, term, term);
        }

        query += ' ORDER BY h.pr_holiday_date ASC';

        const [rows] = await pool.query<RowDataPacket[]>(query, sqlParams);
        return rows as Holiday[];
    } catch (error) {
        console.error('Error fetching holidays:', error);
        throw error;
    }
}

/**
 * Get holiday summary counts for a specific company, year, and optional month
 */
export async function getHolidaySummary(companyId?: number, year?: number, month?: number): Promise<HolidaySummary> {
    try {
        let query = `
            SELECT 
                COUNT(*) AS totalHolidays,
                SUM(CASE WHEN pr_holiday_type = 'PAID' THEN 1 ELSE 0 END) AS paidHolidays,
                SUM(CASE WHEN pr_holiday_type = 'UNPAID' THEN 1 ELSE 0 END) AS unpaidHolidays
            FROM pr_holiday_master
            WHERE pr_is_active = 1
        `;
        const sqlParams: any[] = [];

        if (companyId) {
            query += ' AND pr_company_id = ?';
            sqlParams.push(companyId);
        }

        if (year) {
            query += ' AND YEAR(pr_holiday_date) = ?';
            sqlParams.push(year);
        }

        if (month) {
            query += ' AND MONTH(pr_holiday_date) = ?';
            sqlParams.push(month);
        }

        const [rows] = await pool.query<RowDataPacket[]>(query, sqlParams);
        const res = rows[0] || {};
        return {
            totalHolidays: Number(res.totalHolidays || 0),
            paidHolidays: Number(res.paidHolidays || 0),
            unpaidHolidays: Number(res.unpaidHolidays || 0)
        };
    } catch (error) {
        console.error('Error getting holiday summary:', error);
        throw error;
    }
}

/**
 * Get holiday by ID
 */
export async function getHolidayById(id: number): Promise<Holiday | null> {
    try {
        const [rows] = await pool.query<RowDataPacket[]>(
            `SELECT 
                pr_holiday_id,
                pr_company_id,
                pr_holiday_name,
                DATE_FORMAT(pr_holiday_date, '%Y-%m-%d') AS pr_holiday_date,
                pr_holiday_type,
                COALESCE(pr_holiday_session, 'FULL_DAY') AS pr_holiday_session,
                pr_applicable_branch,
                pr_description,
                pr_is_active,
                pr_created_by,
                pr_updated_by,
                pr_created_at,
                pr_updated_at
            FROM pr_holiday_master 
            WHERE pr_holiday_id = ?`,
            [id]
        );
        return rows.length > 0 ? (rows[0] as Holiday) : null;
    } catch (error) {
        console.error('Error fetching holiday by ID:', error);
        throw error;
    }
}

/**
 * Check if a duplicate holiday already exists for the company, branch, and date
 */
export async function checkDuplicateHoliday(
    companyId: number,
    holidayDate: string,
    branch: string = 'ALL',
    excludeId?: number
): Promise<boolean> {
    try {
        let query = `
            SELECT pr_holiday_id 
            FROM pr_holiday_master 
            WHERE pr_company_id = ? 
              AND pr_holiday_date = ? 
              AND pr_applicable_branch = ?
              AND pr_is_active = 1
        `;
        const params: any[] = [companyId, holidayDate, branch || 'ALL'];

        if (excludeId) {
            query += ' AND pr_holiday_id != ?';
            params.push(excludeId);
        }

        const [rows] = await pool.query<RowDataPacket[]>(query, params);
        return rows.length > 0;
    } catch (error) {
        console.error('Error checking duplicate holiday:', error);
        throw error;
    }
}

/**
 * Create a new holiday
 */
export async function createHoliday(data: {
    pr_company_id: number;
    pr_holiday_name: string;
    pr_holiday_date: string;
    pr_holiday_type: 'PAID' | 'UNPAID';
    pr_holiday_session?: 'FULL_DAY' | 'MORNING_HALF' | 'EVENING_HALF';
    pr_applicable_branch?: string;
    pr_description?: string;
    pr_created_by?: string;
}): Promise<number> {
    try {
        const [result] = await pool.query<ResultSetHeader>(
            `INSERT INTO pr_holiday_master (
                pr_company_id,
                pr_holiday_name,
                pr_holiday_date,
                pr_holiday_type,
                pr_holiday_session,
                pr_applicable_branch,
                pr_description,
                pr_is_active,
                pr_created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
            [
                data.pr_company_id,
                data.pr_holiday_name.trim(),
                data.pr_holiday_date,
                data.pr_holiday_type || 'PAID',
                data.pr_holiday_session || 'FULL_DAY',
                data.pr_applicable_branch ? data.pr_applicable_branch.trim() : 'ALL',
                data.pr_description ? data.pr_description.trim() : null,
                data.pr_created_by || 'SYSTEM'
            ]
        );
        return result.insertId;
    } catch (error) {
        console.error('Error creating holiday:', error);
        throw error;
    }
}

/**
 * Update an existing holiday
 */
export async function updateHoliday(
    holidayId: number,
    data: {
        pr_holiday_name: string;
        pr_holiday_date: string;
        pr_holiday_type: 'PAID' | 'UNPAID';
        pr_holiday_session?: 'FULL_DAY' | 'MORNING_HALF' | 'EVENING_HALF';
        pr_applicable_branch?: string;
        pr_description?: string;
        pr_updated_by?: string;
    }
): Promise<boolean> {
    try {
        const [result] = await pool.query<ResultSetHeader>(
            `UPDATE pr_holiday_master SET
                pr_holiday_name = ?,
                pr_holiday_date = ?,
                pr_holiday_type = ?,
                pr_holiday_session = ?,
                pr_applicable_branch = ?,
                pr_description = ?,
                pr_updated_by = ?
            WHERE pr_holiday_id = ?`,
            [
                data.pr_holiday_name.trim(),
                data.pr_holiday_date,
                data.pr_holiday_type,
                data.pr_holiday_session || 'FULL_DAY',
                data.pr_applicable_branch ? data.pr_applicable_branch.trim() : 'ALL',
                data.pr_description ? data.pr_description.trim() : null,
                data.pr_updated_by || 'SYSTEM',
                holidayId
            ]
        );
        return result.affectedRows > 0;
    } catch (error) {
        console.error('Error updating holiday:', error);
        throw error;
    }
}

/**
 * Delete a holiday (soft-delete by default, setting pr_is_active = 0)
 */
export async function deleteHoliday(holidayId: number, updatedBy: string = 'SYSTEM'): Promise<boolean> {
    try {
        const [result] = await pool.query<ResultSetHeader>(
            `UPDATE pr_holiday_master SET pr_is_active = 0, pr_updated_by = ? WHERE pr_holiday_id = ?`,
            [updatedBy, holidayId]
        );
        return result.affectedRows > 0;
    } catch (error) {
        console.error('Error deleting holiday:', error);
        throw error;
    }
}
