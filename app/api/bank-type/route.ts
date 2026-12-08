import { NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader, resolveActiveCompanyId } from '@/lib/db';
import { verifyAuth } from '../utils/auth';
import { ensureOnce } from '@/lib/ensure-once';

export const dynamic = 'force-dynamic';

// Ensure pr_bank_types table exists (once per process per tenant DB)
async function ensureBankTypesTable(connection: any) {
    try {
        await ensureOnce('pr_bank_types', async () => {
            const [tables]: any = await connection.query("SHOW TABLES LIKE 'pr_bank_types'");
            if (!tables || tables.length === 0) {
                await connection.query(`
                    CREATE TABLE pr_bank_types (
                        pr_bank_type_id INT AUTO_INCREMENT PRIMARY KEY,
                        pr_company_id INT DEFAULT NULL,
                        pr_bank_type_name VARCHAR(100) NOT NULL,
                        pr_is_active TINYINT(1) DEFAULT 1,
                        pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                        INDEX idx_bank_types_company (pr_company_id)
                    )
                `);
                // Table created without hardcoded defaults
                console.log('[MySQL] Created pr_bank_types table');
            } else {
                const [compCols]: any = await connection.query("SHOW COLUMNS FROM pr_bank_types LIKE 'pr_company_id'");
                if (!compCols || compCols.length === 0) {
                    await connection.query("ALTER TABLE pr_bank_types ADD COLUMN pr_company_id INT DEFAULT NULL AFTER pr_bank_type_id, ADD INDEX idx_bank_types_company (pr_company_id)");
                }
            }
        });
    } catch (e) {
        console.error('Error ensuring pr_bank_types table:', e);
    }
}

// GET - Fetch all bank types
export async function GET(request: Request) {
    const { authenticated } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const connection = await pool.getConnection();
    try {
        await ensureBankTypesTable(connection);
        const [rows] = await connection.query<RowDataPacket[]>(
            'SELECT * FROM pr_bank_types WHERE pr_is_active = 1 ORDER BY pr_bank_type_name ASC'
        );
        const res = NextResponse.json({ success: true, data: rows });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        return res;
    } catch (error: any) {
        console.error('Error fetching bank types:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    } finally {
        connection.release();
    }
}

// POST - Create a new bank type
export async function POST(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const connection = await pool.getConnection();
    try {
        await ensureBankTypesTable(connection);
        const body = await request.json();
        const { name } = body;
        const companyId = await resolveActiveCompanyId(body?.pr_company_id || body?.companyId || user?.companyId, connection);

        if (!name || !name.trim()) {
            return NextResponse.json({ success: false, message: 'Account type name is required' }, { status: 400 });
        }

        // Check for duplicate
        const [existing] = await connection.query<RowDataPacket[]>(
            'SELECT * FROM pr_bank_types WHERE pr_bank_type_name = ? AND pr_is_active = 1',
            [name.trim()]
        );
        if (existing.length > 0) {
            return NextResponse.json({ success: false, message: 'Account type already exists' }, { status: 400 });
        }

        const [result] = await connection.query<ResultSetHeader>(
            'INSERT INTO pr_bank_types (pr_company_id, pr_bank_type_name) VALUES (?, ?)',
            [companyId, name.trim()]
        );

        return NextResponse.json({
            success: true,
            data: { pr_bank_type_id: result.insertId, pr_company_id: companyId, pr_bank_type_name: name.trim() }
        });
    } catch (error: any) {
        console.error('Error creating bank type:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    } finally {
        connection.release();
    }
}
