import 'server-only';
import pool, { RowDataPacket, ResultSetHeader } from './db';
import { EmployeeForAssignment, ShiftAssignment } from './types';

/**
 * Get all active employees with department and designation for shift assignment
 */
export async function getEmployeesForAssignment(companyId?: string, departmentId?: string): Promise<EmployeeForAssignment[]> {
    try {
        let query = `
            SELECT 
                e.id as pr_employee_id,
                e.pr_employee_id as pr_business_id,
                e.pr_company_id,
                e.pr_employee_code,
                e.pr_first_name,
                e.pr_middle_name,
                e.pr_last_name,
                e.pr_department_id,
                d.pr_department_name,
                e.pr_designation_id,
                des.pr_designation_name
            FROM pr_employee_master e
            LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
            LEFT JOIN pr_designation_master des ON e.pr_designation_id = des.pr_designation_id
            WHERE e.pr_is_active = 1 AND e.pr_employment_status = 'ACTIVE' AND e.pr_employee_type != 'DRIVER'
        `;
        const params: any[] = [];

        if (companyId) {
            query += ` AND e.pr_company_id = ?`;
            params.push(companyId);
        }

        if (departmentId) {
            query += ` AND e.pr_department_id = ?`;
            params.push(departmentId);
        }

        query += ` ORDER BY e.pr_employee_code`;

        const [rows] = await pool.query<RowDataPacket[]>(query, params);
        return rows as EmployeeForAssignment[];
    } catch (error) {
        console.error('Error fetching employees for assignment:', error);
        throw error;
    }
}

/**
 * Check if there's an overlapping shift assignment for an employee
 */
export async function checkOverlappingAssignment(
    employeeId: number,
    fromDate: string,
    toDate: string,
    excludeAssignmentId?: number
): Promise<boolean> {
    try {
        let query = `
            SELECT COUNT(*) as count
            FROM pr_shift_assignment
            WHERE pr_employee_id = ?
            AND pr_is_active = 1
            AND (
                (pr_from_date <= ? AND pr_to_date >= ?)
                OR (pr_from_date <= ? AND pr_to_date >= ?)
                OR (pr_from_date >= ? AND pr_to_date <= ?)
            )
        `;

        const params: any[] = [
            employeeId,
            fromDate, fromDate,
            toDate, toDate,
            fromDate, toDate
        ];

        if (excludeAssignmentId) {
            query += ' AND pr_shift_assignment_id != ?';
            params.push(excludeAssignmentId);
        }

        const [rows] = await pool.query<RowDataPacket[]>(query, params);
        return (rows[0] as any).count > 0;
    } catch (error) {
        console.error('Error checking overlapping assignment:', error);
        throw error;
    }
}

/**
 * Create a single shift assignment
 */
export async function createShiftAssignment(data: {
    pr_company_id: number;
    pr_employee_id: number;
    pr_shift_id: number;
    pr_from_date: string;
    pr_to_date: string;
    pr_is_temporary?: boolean;
    pr_created_by?: string;
}): Promise<number> {
    const connection = await pool.getConnection();
    try {
        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

        const query = `
            INSERT INTO pr_shift_assignment (
                pr_company_id, pr_employee_id, pr_shift_id,
                pr_from_date, pr_to_date, pr_is_temporary, pr_is_active,
                pr_created_at, pr_created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `;

        const [result] = await connection.execute<ResultSetHeader>(query, [
            data.pr_company_id,
            data.pr_employee_id,
            data.pr_shift_id,
            data.pr_from_date,
            data.pr_to_date,
            data.pr_is_temporary ? 1 : 0,
            1,
            now,
            data.pr_created_by || 'SYSTEM'
        ]);

        try {
            const { logActivity } = await import('@/lib/activity-logger');
            const [newRows] = await connection.query<RowDataPacket[]>(
                'SELECT * FROM pr_shift_assignment WHERE pr_shift_assignment_id = ? LIMIT 1',
                [result.insertId]
            );
            await logActivity(
                data.pr_company_id,
                'Shift Assignment',
                'pr_shift_assignment',
                result.insertId,
                'INSERT',
                null,
                newRows[0] || { ...data, pr_shift_assignment_id: result.insertId },
                data.pr_created_by || 'SYSTEM',
                data.pr_employee_id,
                'pr_shift_assignment_activity_logs'
            );
        } catch (logErr) {
            console.error('[ActivityLogger] Failed to log shift assignment INSERT:', logErr);
        }

        return result.insertId;
    } catch (error) {
        console.error('Error creating shift assignment:', error);
        throw error;
    } finally {
        connection.release();
    }
}

/**
 * Create multiple shift assignments in a transaction
 * Returns array of { employeeId, success, assignmentId?, error? }
 */
export async function bulkCreateShiftAssignments(
    assignments: Array<{
        pr_company_id: number;
        pr_employee_id: number;
        pr_shift_id: number;
        pr_from_date: string;
        pr_to_date: string;
        pr_is_temporary?: boolean;
        pr_created_by?: string;
    }>
): Promise<Array<{
    employeeId: number;
    success: boolean;
    assignmentId?: number;
    error?: string;
}>> {
    const connection = await pool.getConnection();
    const results: Array<{
        employeeId: number;
        success: boolean;
        assignmentId?: number;
        error?: string;
    }> = [];

    const pendingLogs: Array<{
        companyId: number;
        employeeId: number;
        recordId: number;
        newData: any;
        changedBy: string;
    }> = [];

    try {
        await connection.beginTransaction();

        for (const assignment of assignments) {
            try {
                // Resolve business pr_employee_id to avoid FK constraint failures when primary key id is passed
                const [empRows]: any = await connection.execute(
                    'SELECT pr_employee_id FROM pr_employee_master WHERE id = ? OR pr_employee_id = ? LIMIT 1',
                    [assignment.pr_employee_id, assignment.pr_employee_id]
                );
                const actualPrEmployeeId = empRows[0]?.pr_employee_id;

                // Deactivate prior overlapping active assignments for this employee to allow new shift assignment
                await connection.execute(
                    `UPDATE pr_shift_assignment 
                     SET pr_is_active = 0 
                     WHERE pr_employee_id = ? 
                       AND pr_is_active = 1 
                       AND (
                           (pr_from_date <= ? AND pr_to_date >= ?)
                           OR (pr_from_date <= ? AND pr_to_date >= ?)
                           OR (pr_from_date >= ? AND pr_to_date <= ?)
                       )`,
                    [
                        actualPrEmployeeId,
                        assignment.pr_from_date, assignment.pr_from_date,
                        assignment.pr_to_date, assignment.pr_to_date,
                        assignment.pr_from_date, assignment.pr_to_date
                    ]
                );

                // Create assignment
                const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

                const query = `
                    INSERT INTO pr_shift_assignment (
                        pr_company_id, pr_employee_id, pr_shift_id,
                        pr_from_date, pr_to_date, pr_is_temporary, pr_is_active,
                        pr_created_at, pr_created_by
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                `;

                const [result] = await connection.execute<ResultSetHeader>(query, [
                    assignment.pr_company_id,
                    actualPrEmployeeId,
                    assignment.pr_shift_id,
                    assignment.pr_from_date,
                    assignment.pr_to_date,
                    assignment.pr_is_temporary ? 1 : 0,
                    1,
                    now,
                    assignment.pr_created_by || 'SYSTEM'
                ]);

                pendingLogs.push({
                    companyId: assignment.pr_company_id,
                    employeeId: actualPrEmployeeId,
                    recordId: result.insertId,
                    newData: {
                        pr_shift_assignment_id: result.insertId,
                        pr_company_id: assignment.pr_company_id,
                        pr_employee_id: actualPrEmployeeId,
                        pr_shift_id: assignment.pr_shift_id,
                        pr_from_date: assignment.pr_from_date,
                        pr_to_date: assignment.pr_to_date,
                        pr_is_temporary: assignment.pr_is_temporary ? 1 : 0,
                        pr_is_active: 1
                    },
                    changedBy: assignment.pr_created_by || 'SYSTEM'
                });

                results.push({
                    employeeId: assignment.pr_employee_id,
                    success: true,
                    assignmentId: result.insertId
                });
            } catch (error: any) {
                results.push({
                    employeeId: assignment.pr_employee_id,
                    success: false,
                    error: error.message
                });
            }
        }

        await connection.commit();

        if (pendingLogs.length > 0) {
            const { logActivity } = await import('@/lib/activity-logger');
            for (const item of pendingLogs) {
                await logActivity(
                    item.companyId,
                    'Shift Assignment',
                    'pr_shift_assignment',
                    item.recordId,
                    'INSERT',
                    null,
                    item.newData,
                    item.changedBy,
                    item.employeeId,
                    'pr_shift_assignment_activity_logs'
                );
            }
        }
        return results;
    } catch (error) {
        await connection.rollback();
        console.error('Error in bulk shift assignment:', error);
        throw error;
    } finally {
        connection.release();
    }
}

/**
 * Get shift assignment history with employee and shift details
 * Returns assignments sorted by: active first (by to_date desc), then completed (by to_date desc)
 */
export async function getShiftAssignmentHistory(companyId?: string, departmentId?: string): Promise<Array<{
    pr_shift_assignment_id: number;
    pr_employee_id: number;
    pr_company_id?: number;
    pr_employee_code: string;
    pr_first_name: string;
    pr_middle_name?: string;
    pr_last_name: string;
    pr_shift_id: number;
    pr_shift_code?: string | null;
    pr_shift_name: string;
    pr_from_date: string;
    pr_to_date: string;
    pr_is_temporary: boolean;
    pr_is_active: boolean;
    pr_created_at: string;
    pr_created_by?: string;
    is_completed: boolean; // true if to_date < current date
}>> {
    try {
        let query = `
            SELECT 
                sa.pr_shift_assignment_id,
                sa.pr_employee_id,
                sa.pr_company_id,
                e.pr_employee_id as pr_business_id,
                e.pr_employee_code,
                e.pr_first_name,
                e.pr_middle_name,
                e.pr_last_name,
                sa.pr_shift_id,
                s.pr_shift_code,
                s.pr_shift_name,
                DATE_FORMAT(sa.pr_from_date, '%Y-%m-%d') as pr_from_date,
                DATE_FORMAT(sa.pr_to_date, '%Y-%m-%d') as pr_to_date,
                sa.pr_is_temporary,
                sa.pr_is_active,
                sa.pr_created_at,
                sa.pr_created_by,
                e.pr_department_id,
                d.pr_department_name,
                CASE 
                    WHEN sa.pr_to_date < CURDATE() THEN 1 
                    ELSE 0 
                END as is_completed
            FROM pr_shift_assignment sa
            INNER JOIN pr_employee_master e ON (sa.pr_employee_id = e.id OR sa.pr_employee_id = e.pr_employee_id) 
                AND e.pr_is_active = 1 
                AND (LOWER(e.pr_employment_status) = 'active' OR e.pr_employment_status IS NULL) 
                AND (e.pr_employee_type != 'DRIVER' OR e.pr_employee_type IS NULL)
            INNER JOIN pr_shift_master s ON sa.pr_shift_id = s.pr_shift_id
            LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
            WHERE 1=1
        `;
        const params: any[] = [];

        if (companyId) {
            query += ` AND sa.pr_company_id = ?`;
            params.push(companyId);
        }

        if (departmentId) {
            query += ` AND e.pr_department_id = ?`;
            params.push(departmentId);
        }

        query += `
            ORDER BY 
                is_completed ASC,
                sa.pr_to_date DESC,
                sa.pr_created_at DESC
        `;

        const [rows] = await pool.query<RowDataPacket[]>(query, params);

        // Convert dates to strings explicitly to avoid timezone issues
        const formattedRows = rows.map((row: any) => ({
            ...row,
            pr_from_date: row.pr_from_date ? String(row.pr_from_date).split('T')[0].split(' ')[0] : '',
            pr_to_date: row.pr_to_date ? String(row.pr_to_date).split('T')[0].split(' ')[0] : '',
        }));

        return formattedRows as Array<{
            pr_shift_assignment_id: number;
            pr_employee_id: number;
            pr_company_id?: number;
            pr_employee_code: string;
            pr_first_name: string;
            pr_middle_name?: string;
            pr_last_name: string;
            pr_shift_id: number; // INT - references pr_shift_master.pr_shift_id
            pr_shift_code?: string | null;
            pr_shift_name: string;
            pr_from_date: string;
            pr_to_date: string;
            pr_is_temporary: boolean;
            pr_is_active: boolean;
            pr_created_at: string;
            pr_created_by?: string;
            is_completed: boolean;
        }>;
    } catch (error) {
        console.error('Error fetching shift assignment history:', error);
        throw error;
    }
}

/**
 * Get active shift assignments for a specific employee
 * Used to check if employee already has an active assignment
 */
export async function getActiveAssignmentsForEmployee(employeeId: number): Promise<Array<{
    pr_shift_assignment_id: number;
    pr_shift_id: number;
    pr_shift_name: string;
    pr_from_date: string;
    pr_to_date: string;
    pr_is_temporary: boolean;
    pr_is_active: boolean;
    is_completed: boolean;
}>> {
    try {
        const query = `
            SELECT 
                sa.pr_shift_assignment_id,
                sa.pr_shift_id,
                s.pr_shift_name,
                DATE_FORMAT(sa.pr_from_date, '%Y-%m-%d') as pr_from_date,
                DATE_FORMAT(sa.pr_to_date, '%Y-%m-%d') as pr_to_date,
                sa.pr_is_temporary,
                sa.pr_is_active,
                CASE 
                    WHEN sa.pr_to_date < CURDATE() THEN 1 
                    ELSE 0 
                END as is_completed
            FROM pr_shift_assignment sa
            INNER JOIN pr_shift_master s ON sa.pr_shift_id = s.pr_shift_id
            WHERE (sa.pr_employee_id = ? OR sa.pr_employee_id IN (SELECT pr_employee_id FROM pr_employee_master WHERE id = ?))
            ORDER BY 
                sa.pr_is_active DESC,
                is_completed ASC,
                sa.pr_to_date DESC,
                sa.pr_from_date DESC
        `;

        const [rows] = await pool.query<RowDataPacket[]>(query, [employeeId, employeeId]);

        // Convert dates to strings explicitly to avoid timezone issues
        const formattedRows = rows.map((row: any) => ({
            ...row,
            pr_is_temporary: !!row.pr_is_temporary,
            pr_is_active: !!row.pr_is_active,
            is_completed: !!row.is_completed,
            pr_from_date: row.pr_from_date ? String(row.pr_from_date).split('T')[0].split(' ')[0] : '',
            pr_to_date: row.pr_to_date ? String(row.pr_to_date).split('T')[0].split(' ')[0] : '',
        }));

        return formattedRows as Array<{
            pr_shift_assignment_id: number;
            pr_shift_id: number;
            pr_shift_name: string;
            pr_from_date: string;
            pr_to_date: string;
            pr_is_temporary: boolean;
            pr_is_active: boolean;
            is_completed: boolean;
        }>;
    } catch (error) {
        console.error('Error fetching active assignments for employee:', error);
        throw error;
    }
}

/**
 * Update a shift assignment
 */
export async function updateShiftAssignment(
    assignmentId: number,
    data: {
        pr_shift_id: number;
        pr_from_date: string;
        pr_to_date: string;
        pr_is_temporary?: boolean;
        pr_updated_by?: string;
    }
): Promise<boolean> {
    const connection = await pool.getConnection();
    try {
        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

        const query = `
            UPDATE pr_shift_assignment
            SET pr_shift_id = ?,
                pr_from_date = ?,
                pr_to_date = ?,
                pr_is_temporary = ?,
                pr_updated_at = ?,
                pr_updated_by = ?
            WHERE pr_shift_assignment_id = ?
        `;

        const [result] = await connection.execute<ResultSetHeader>(query, [
            data.pr_shift_id,
            data.pr_from_date,
            data.pr_to_date,
            data.pr_is_temporary ? 1 : 0,
            now,
            data.pr_updated_by || 'SYSTEM',
            assignmentId
        ]);

        return result.affectedRows > 0;
    } catch (error) {
        console.error('Error updating shift assignment:', error);
        throw error;
    } finally {
        connection.release();
    }
}

/**
 * Delete a shift assignment by ID
 */
export async function deleteShiftAssignment(assignmentId: number): Promise<boolean> {
    const connection = await pool.getConnection();
    try {
        const query = `DELETE FROM pr_shift_assignment WHERE pr_shift_assignment_id = ?`;

        const [result] = await connection.execute<ResultSetHeader>(query, [assignmentId]);

        return result.affectedRows > 0;
    } catch (error) {
        console.error('Error deleting shift assignment:', error);
        throw error;
    } finally {
        connection.release();
    }
}
