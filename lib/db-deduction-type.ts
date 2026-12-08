import 'server-only';
import pool, { RowDataPacket, ResultSetHeader } from './db';

export interface DeductionType {
    pr_deduction_type_id: number;
    pr_company_id: number | null;
    pr_deduction_type_code: string;
    pr_deduction_type_name: string;
    pr_description: string | null;
    pr_is_active: boolean;
    pr_created_at: string;
    pr_created_by: string | null;
    pr_updated_at: string;
    pr_updated_by: string | null;
}

export interface DeductionTypeInput {
    companyId?: number | null;
    deductionTypeCode: string;
    deductionTypeName: string;
    description?: string;
    createdBy?: string;
}

/**
 * Get all active deduction types (optionally filtered by company)
 */
export async function getDeductionTypes(companyId?: number | null): Promise<DeductionType[]> {
    try {
        let query = `SELECT * FROM pr_deduction_type_master WHERE pr_is_active = 1`;
        const params: any[] = [];

        if (companyId !== undefined && companyId !== null) {
            query += ` AND (pr_company_id = ? OR pr_company_id IS NULL)`;
            params.push(companyId);
        }

        query += ` ORDER BY pr_deduction_type_name ASC`;

        const [rows] = await pool.query<RowDataPacket[]>(query, params);
        return rows as DeductionType[];
    } catch (error) {
        console.error('Error fetching deduction types:', error);
        throw error;
    }
}

/**
 * Create a new deduction type
 */
export async function createDeductionType(data: DeductionTypeInput): Promise<number> {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        // Check if code already exists
        const [existing] = await connection.query<RowDataPacket[]>(
            `SELECT pr_deduction_type_id FROM pr_deduction_type_master 
             WHERE pr_deduction_type_code = ? LIMIT 1`,
            [data.deductionTypeCode]
        );

        if (existing.length > 0) {
            await connection.rollback();
            throw new Error('Deduction type code already exists');
        }

        const [result] = await connection.query<ResultSetHeader>(
            `INSERT INTO pr_deduction_type_master (
                pr_company_id, pr_deduction_type_code, pr_deduction_type_name,
                pr_description, pr_is_active, pr_created_by
            ) VALUES (?, ?, ?, ?, 1, ?)`,
            [
                data.companyId || null,
                data.deductionTypeCode,
                data.deductionTypeName,
                data.description || null,
                data.createdBy || 'SYSTEM'
            ]
        );

        await connection.commit();
        return result.insertId;
    } catch (error) {
        await connection.rollback();
        console.error('Error creating deduction type:', error);
        throw error;
    } finally {
        connection.release();
    }
}

/**
 * Update a deduction type
 */
export async function updateDeductionType(
    deductionTypeId: number,
    data: Partial<DeductionTypeInput>,
    updatedBy?: string
): Promise<boolean> {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        const updates: string[] = [];
        const values: any[] = [];

        if (data.deductionTypeName !== undefined) {
            updates.push('pr_deduction_type_name = ?');
            values.push(data.deductionTypeName);
        }
        if (data.description !== undefined) {
            updates.push('pr_description = ?');
            values.push(data.description || null);
        }
        if (updatedBy) {
            updates.push('pr_updated_by = ?');
            values.push(updatedBy);
        }

        if (updates.length === 0) {
            await connection.rollback();
            return false;
        }

        values.push(deductionTypeId);

        await connection.query(
            `UPDATE pr_deduction_type_master SET ${updates.join(', ')}, pr_updated_at = NOW()
             WHERE pr_deduction_type_id = ?`,
            values
        );

        await connection.commit();
        return true;
    } catch (error) {
        await connection.rollback();
        console.error('Error updating deduction type:', error);
        throw error;
    } finally {
        connection.release();
    }
}

/**
 * Delete/Deactivate a deduction type
 */
export async function deleteDeductionType(deductionTypeId: number): Promise<boolean> {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        // Soft delete - set is_active to 0
        await connection.query(
            `UPDATE pr_deduction_type_master SET pr_is_active = 0 WHERE pr_deduction_type_id = ?`,
            [deductionTypeId]
        );

        await connection.commit();
        return true;
    } catch (error) {
        await connection.rollback();
        console.error('Error deleting deduction type:', error);
        throw error;
    } finally {
        connection.release();
    }
}
