import 'server-only';
import pool, { RowDataPacket, ResultSetHeader } from './db';

export interface IncentiveType {
    pr_incentive_type_id: number;
    pr_company_id: number | null;
    pr_incentive_type_code: string;
    pr_incentive_type_name: string;
    pr_description: string | null;
    pr_is_active: boolean;
    pr_created_at: string;
    pr_created_by: string | null;
    pr_updated_at: string;
    pr_updated_by: string | null;
}

export interface IncentiveTypeInput {
    companyId?: number | null;
    incentiveTypeCode: string;
    incentiveTypeName: string;
    description?: string;
    createdBy?: string;
}

/**
 * Get all active incentive types (optionally filtered by company)
 */
export async function getIncentiveTypes(companyId?: number | null): Promise<IncentiveType[]> {
    try {
        let query = `SELECT * FROM pr_incentive_type_master WHERE pr_is_active = 1`;
        const params: any[] = [];

        if (companyId !== undefined && companyId !== null) {
            query += ` AND (pr_company_id = ? OR pr_company_id IS NULL)`;
            params.push(companyId);
        }

        query += ` ORDER BY pr_incentive_type_name ASC`;

        const [rows] = await pool.query<RowDataPacket[]>(query, params);
        return rows as IncentiveType[];
    } catch (error) {
        console.error('Error fetching incentive types:', error);
        throw error;
    }
}

/**
 * Create a new incentive type
 */
export async function createIncentiveType(data: IncentiveTypeInput): Promise<number> {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        // Check if code already exists
        const [existing] = await connection.query<RowDataPacket[]>(
            `SELECT pr_incentive_type_id FROM pr_incentive_type_master 
             WHERE pr_incentive_type_code = ? LIMIT 1`,
            [data.incentiveTypeCode]
        );

        if (existing.length > 0) {
            await connection.rollback();
            throw new Error('Incentive type code already exists');
        }

        const [result] = await connection.query<ResultSetHeader>(
            `INSERT INTO pr_incentive_type_master (
                pr_company_id, pr_incentive_type_code, pr_incentive_type_name,
                pr_description, pr_is_active, pr_created_by
            ) VALUES (?, ?, ?, ?, 1, ?)`,
            [
                data.companyId || null,
                data.incentiveTypeCode,
                data.incentiveTypeName,
                data.description || null,
                data.createdBy || 'SYSTEM'
            ]
        );

        await connection.commit();
        return result.insertId;
    } catch (error) {
        await connection.rollback();
        console.error('Error creating incentive type:', error);
        throw error;
    } finally {
        connection.release();
    }
}

/**
 * Update an incentive type
 */
export async function updateIncentiveType(
    incentiveTypeId: number,
    data: Partial<IncentiveTypeInput>,
    updatedBy?: string
): Promise<boolean> {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        const updates: string[] = [];
        const values: any[] = [];

        if (data.incentiveTypeName !== undefined) {
            updates.push('pr_incentive_type_name = ?');
            values.push(data.incentiveTypeName);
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

        values.push(incentiveTypeId);

        await connection.query(
            `UPDATE pr_incentive_type_master SET ${updates.join(', ')}, pr_updated_at = NOW()
             WHERE pr_incentive_type_id = ?`,
            values
        );

        await connection.commit();
        return true;
    } catch (error) {
        await connection.rollback();
        console.error('Error updating incentive type:', error);
        throw error;
    } finally {
        connection.release();
    }
}

/**
 * Delete/Deactivate an incentive type
 */
export async function deleteIncentiveType(incentiveTypeId: number): Promise<boolean> {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        // Soft delete - set is_active to 0
        await connection.query(
            `UPDATE pr_incentive_type_master SET pr_is_active = 0 WHERE pr_incentive_type_id = ?`,
            [incentiveTypeId]
        );

        await connection.commit();
        return true;
    } catch (error) {
        await connection.rollback();
        console.error('Error deleting incentive type:', error);
        throw error;
    } finally {
        connection.release();
    }
}

