import 'server-only';
import pool, { RowDataPacket, ResultSetHeader } from './db';
import { Department } from './types';

/**
 * Get all departments
 */
export async function getAllDepartments(companyId?: number, viewAll: boolean = false): Promise<Department[]> {
    try {
        let query = `
            SELECT 
                d.*,
                COUNT(e.pr_employee_id) AS employee_count
            FROM pr_department_master d
            LEFT JOIN pr_employee_master e ON e.pr_department_id = d.pr_department_id AND (e.pr_is_active = 1 OR e.pr_is_active IS NULL)
            WHERE 1=1
        `;
        const params: any[] = [];

        if (companyId) {
            query += ' AND (d.pr_company_id = ? OR d.pr_company_id IS NULL)';
            params.push(companyId);
        }

        if (!viewAll) {
            query += ' AND (d.pr_is_active = 1 OR d.pr_is_active IS NULL)';
        }

        query += ' GROUP BY d.pr_department_id ORDER BY d.pr_department_name ASC';

        const [rows] = await pool.query<RowDataPacket[]>(query, params);

        return rows as Department[];
    } catch (error) {
        console.error('Error fetching departments:', error);
        throw error;
    }
}

/**
 * Get a single department by ID
 */
export async function getDepartmentById(id: number): Promise<Department | null> {
    try {
        const [rows] = await pool.query<RowDataPacket[]>(
            `SELECT 
                d.*,
                COUNT(e.pr_employee_id) AS employee_count
            FROM pr_department_master d
            LEFT JOIN pr_employee_master e ON e.pr_department_id = d.pr_department_id AND (e.pr_is_active = 1 OR e.pr_is_active IS NULL)
            WHERE d.pr_department_id = ?
            GROUP BY d.pr_department_id`,
            [id]
        );
        return rows.length > 0 ? (rows[0] as Department) : null;
    } catch (error) {
        console.error('Error fetching department by ID:', error);
        throw error;
    }
}

/**
 * Create a new department
 */
export async function createDepartment(data: Partial<Department>): Promise<number> {
    try {
        const query = `
            INSERT INTO pr_department_master (
                pr_company_id,
                pr_department_code,
                pr_department_name,
                pr_department_description,
                pr_created_at,
                pr_created_by,
                pr_is_active
            )
            VALUES (?, ?, ?, ?, NOW(), ?, ?)
        `;

        const values = [
            data.pr_company_id || null,
            data.pr_department_code || null,
            data.pr_department_name,
            data.pr_department_description || null,
            data.pr_created_by || null,
            data.pr_is_active !== undefined ? (data.pr_is_active ? 1 : 0) : 1,
        ];

        const [result] = await pool.execute<ResultSetHeader>(query, values);
        return result.insertId;
    } catch (error) {
        console.error('Error creating department:', error);
        throw error;
    }
}

/**
 * Update a department
 */
export async function updateDepartment(id: number, data: Partial<Department>): Promise<boolean> {
    try {
        const query = `
            UPDATE pr_department_master
            SET
                pr_company_id = ?,
                pr_department_code = ?,
                pr_department_name = ?,
                pr_department_description = ?,
                pr_is_active = ?,
                pr_updated_at = NOW(),
                pr_updated_by = ?
            WHERE pr_department_id = ?
        `;

        const values = [
            data.pr_company_id || null,
            data.pr_department_code || null,
            data.pr_department_name,
            data.pr_department_description || null,
            data.pr_is_active !== undefined ? (data.pr_is_active ? 1 : 0) : 1,
            data.pr_updated_by || null,
            id,
        ];

        const [result] = await pool.execute<ResultSetHeader>(query, values);
        return result.affectedRows > 0;
    } catch (error) {
        console.error('Error updating department:', error);
        throw error;
    }
}

/**
 * Delete a department
 */
export async function deleteDepartment(id: number): Promise<boolean> {
    try {
        const [result] = await pool.execute<ResultSetHeader>(
            'DELETE FROM pr_department_master WHERE pr_department_id = ?',
            [id]
        );
        return result.affectedRows > 0;
    } catch (error) {
        console.error('Error deleting department:', error);
        throw error;
    }
}

/**
 * Check for duplicate department code or name
 */
export async function checkDuplicateDepartment(
    code?: string | null,
    name?: string,
    companyId?: number,
    excludeId?: number
): Promise<boolean> {
    try {
        let query: string;
        const params: any[] = [];

        if (code && code.trim()) {
            query = `SELECT pr_department_id FROM pr_department_master WHERE (pr_department_code = ? OR pr_department_name = ?)`;
            params.push(code.trim(), (name || '').trim());
        } else {
            query = `SELECT pr_department_id FROM pr_department_master WHERE pr_department_name = ?`;
            params.push((name || '').trim());
        }

        if (companyId) {
            query += ' AND pr_company_id = ?';
            params.push(companyId);
        }

        if (excludeId) {
            query += ' AND pr_department_id != ?';
            params.push(excludeId);
        }

        const [rows]: any = await pool.execute(query, params);
        return rows.length > 0;
    } catch (error) {
        console.error('Error checking duplicate department:', error);
        throw error;
    }
}
