import pool, { RowDataPacket, ResultSetHeader } from '@/lib/db';

export interface ShiftTransferRecord {
    pr_transfer_id: number;
    pr_employee_id: number;
    pr_from_shift_id: number;
    pr_to_shift_id: number;
    pr_from_date: string;
    pr_to_date: string;
    pr_replaced_employee_id: number | null;
    pr_reason: string | null;
    pr_status: 'active' | 'cancelled';
    pr_created_by: string | null;
    pr_created_at: string;
    employee_name?: string;
    employee_code?: string;
    employee_business_id?: string | number | null;
    department_id?: number | null;
    department_name?: string | null;
    from_shift_name?: string;
    to_shift_name?: string;
    to_shift_start?: string;
    to_shift_end?: string;
    replaced_employee_name?: string;
    replaced_employee_code?: string;
    replaced_employee_business_id?: string | number | null;
}

let tableEnsured = false;

export async function ensureShiftTransferTable(): Promise<void> {
    if (tableEnsured) return;
    await pool.query(`
        CREATE TABLE IF NOT EXISTS pr_shift_transfer (
            pr_transfer_id INT AUTO_INCREMENT PRIMARY KEY,
            pr_employee_id INT NOT NULL,
            pr_from_shift_id INT NOT NULL,
            pr_to_shift_id INT NOT NULL,
            pr_from_date DATE NOT NULL,
            pr_to_date DATE NOT NULL,
            pr_replaced_employee_id INT NULL,
            pr_reason VARCHAR(255) NULL,
            pr_status VARCHAR(20) NOT NULL DEFAULT 'active',
            pr_created_by VARCHAR(100) NULL,
            pr_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    `);
    tableEnsured = true;
}

export async function getShiftTransfers(statusFilter?: string): Promise<ShiftTransferRecord[]> {
    await ensureShiftTransferTable();
    let query = `
        SELECT
            st.pr_transfer_id,
            st.pr_employee_id,
            st.pr_from_shift_id,
            st.pr_to_shift_id,
            DATE_FORMAT(st.pr_from_date, '%Y-%m-%d') AS pr_from_date,
            DATE_FORMAT(st.pr_to_date, '%Y-%m-%d') AS pr_to_date,
            st.pr_replaced_employee_id,
            st.pr_reason,
            st.pr_status,
            st.pr_created_by,
            st.pr_created_at,
            NULLIF(TRIM(CONCAT_WS(' ', e.pr_first_name, e.pr_middle_name, e.pr_last_name)), '') AS employee_name,
            e.pr_employee_code AS employee_code,
            e.pr_employee_id AS employee_business_id,
            e.pr_department_id AS department_id,
            d.pr_department_name AS department_name,
            fs.pr_shift_name AS from_shift_name,
            ts.pr_shift_name AS to_shift_name,
            ts.pr_start_time AS to_shift_start,
            ts.pr_end_time AS to_shift_end,
            NULLIF(TRIM(CONCAT_WS(' ', re.pr_first_name, re.pr_middle_name, re.pr_last_name)), '') AS replaced_employee_name,
            re.pr_employee_code AS replaced_employee_code,
            re.pr_employee_id AS replaced_employee_business_id
        FROM pr_shift_transfer st
        LEFT JOIN pr_employee_master e ON (st.pr_employee_id = e.id OR st.pr_employee_id = e.pr_employee_id)
        LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
        LEFT JOIN pr_shift_master fs ON st.pr_from_shift_id = fs.pr_shift_id
        LEFT JOIN pr_shift_master ts ON st.pr_to_shift_id = ts.pr_shift_id
        LEFT JOIN pr_employee_master re ON (st.pr_replaced_employee_id = re.id OR st.pr_replaced_employee_id = re.pr_employee_id)
        WHERE 1 = 1
    `;
    const params: any[] = [];
    if (statusFilter && statusFilter !== 'all') {
        query += ` AND st.pr_status = ?`;
        params.push(statusFilter);
    }
    query += ` ORDER BY st.pr_from_date DESC, st.pr_transfer_id DESC`;

    const [rows] = await pool.query<RowDataPacket[]>(query, params);
    return rows as ShiftTransferRecord[];
}

export async function checkOverlappingShiftTransfer(
    employeeId: number,
    fromDate: string,
    toDate: string
): Promise<boolean> {
    await ensureShiftTransferTable();
    const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT pr_transfer_id FROM pr_shift_transfer
         WHERE pr_employee_id = ?
           AND pr_status = 'active'
           AND pr_from_date <= ?
           AND pr_to_date >= ?
         LIMIT 1`,
        [employeeId, toDate, fromDate]
    );
    return rows.length > 0;
}

export async function createShiftTransfer(data: {
    employeeId: number;
    fromShiftId: number;
    toShiftId: number;
    fromDate: string;
    toDate: string;
    replacedEmployeeId?: number | null;
    reason?: string | null;
    createdBy?: string | null;
}): Promise<number> {
    await ensureShiftTransferTable();
    const [result] = await pool.query<ResultSetHeader>(
        `INSERT INTO pr_shift_transfer (
            pr_employee_id,
            pr_from_shift_id,
            pr_to_shift_id,
            pr_from_date,
            pr_to_date,
            pr_replaced_employee_id,
            pr_reason,
            pr_status,
            pr_created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
        [
            data.employeeId,
            data.fromShiftId,
            data.toShiftId,
            data.fromDate,
            data.toDate,
            data.replacedEmployeeId || null,
            data.reason || null,
            data.createdBy || null,
        ]
    );
    return result.insertId;
}

export async function cancelShiftTransfer(transferId: number): Promise<boolean> {
    await ensureShiftTransferTable();
    const [result] = await pool.query<ResultSetHeader>(
        `UPDATE pr_shift_transfer SET pr_status = 'cancelled' WHERE pr_transfer_id = ?`,
        [transferId]
    );
    return result.affectedRows > 0;
}

