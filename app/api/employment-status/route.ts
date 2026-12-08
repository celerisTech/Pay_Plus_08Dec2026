import { NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader, resolveActiveCompanyId } from '@/lib/db';
import { verifyAuth } from '../utils/auth';
import { ensureOnce } from '@/lib/ensure-once';

export interface EmploymentStatusRow {
    pr_status_id: number;
    pr_status_code: string;
    pr_status_name: string;
    pr_description: string | null;
}

const DEFAULT_EMPLOYMENT_STATUSES: Array<{
    pr_status_code: string;
    pr_status_name: string;
    pr_description: string;
}> = [
    { pr_status_code: 'ACTIVE', pr_status_name: 'Active', pr_description: 'Active employee' },
    { pr_status_code: 'INACTIVE', pr_status_name: 'Inactive', pr_description: 'Inactive employee' },
    { pr_status_code: 'TERMINATED', pr_status_name: 'Terminated', pr_description: 'Terminated employee' },
    { pr_status_code: 'RELIEVED', pr_status_name: 'Relieved', pr_description: 'Relieved employee' },
];

function normalizeStatusCode(value: string): string {
    return value
        .trim()
        .toUpperCase()
        .replace(/\s+/g, '_')
        .replace(/[^A-Z0-9_]/g, '')
        .slice(0, 50);
}

function formatStatusName(code: string): string {
    return code
        .toLowerCase()
        .split('_')
        .filter(Boolean)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ');
}

function getErrorMessage(error: unknown, fallback: string): string {
    return error instanceof Error && error.message ? error.message : fallback;
}

function buildFallbackStatuses(): EmploymentStatusRow[] {
    return DEFAULT_EMPLOYMENT_STATUSES.map((item, idx) => ({
        pr_status_id: idx + 1,
        pr_status_code: item.pr_status_code,
        pr_status_name: item.pr_status_name,
        pr_description: item.pr_description,
    }));
}

async function ensureEmploymentStatusesTable(fallbackCompanyId?: unknown): Promise<void> {
    await ensureOnce('pr_employment_statuses', async () => {
        const connection = await pool.getConnection();
        try {
            const seedCompanyId = await resolveActiveCompanyId(fallbackCompanyId, connection);

            await connection.query(`
                CREATE TABLE IF NOT EXISTS pr_employment_statuses (
                    pr_status_id INT AUTO_INCREMENT PRIMARY KEY,
                    pr_company_id INT DEFAULT NULL,
                    pr_status_code VARCHAR(50) NOT NULL UNIQUE,
                    pr_status_name VARCHAR(100) NOT NULL,
                    pr_description VARCHAR(255) NULL,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                    INDEX idx_emp_status_company (pr_company_id)
                )
            `);

            const [compCols] = await connection.query<RowDataPacket[]>(
                "SHOW COLUMNS FROM pr_employment_statuses LIKE 'pr_company_id'"
            );
            if (compCols.length === 0) {
                await connection.query(
                    "ALTER TABLE pr_employment_statuses ADD COLUMN pr_company_id INT DEFAULT NULL AFTER pr_status_id, ADD INDEX idx_emp_status_company (pr_company_id)"
                );
            }

            for (const item of DEFAULT_EMPLOYMENT_STATUSES) {
                await connection.query(
                    `INSERT IGNORE INTO pr_employment_statuses (pr_company_id, pr_status_code, pr_status_name, pr_description)
                     VALUES (?, ?, ?, ?)`,
                    [seedCompanyId, item.pr_status_code, item.pr_status_name, item.pr_description]
                );
            }

            try {
                const [existingRows] = await connection.query<RowDataPacket[]>(
                    `SELECT DISTINCT TRIM(pr_employment_status) AS status_val
                     FROM pr_employee_master
                     WHERE pr_employment_status IS NOT NULL AND TRIM(pr_employment_status) <> ''`
                );

                for (const row of existingRows) {
                    const rawVal = String(row.status_val || '').trim();
                    const code = normalizeStatusCode(rawVal);
                    if (!code) continue;

                    const name = formatStatusName(code) || rawVal.slice(0, 100);
                    await connection.query(
                        `INSERT IGNORE INTO pr_employment_statuses (pr_company_id, pr_status_code, pr_status_name, pr_description)
                         VALUES (?, ?, ?, ?)`,
                        [seedCompanyId, code, name, null]
                    );
                }
            } catch (syncError) {
                console.warn('Warning syncing employment statuses from pr_employee_master:', syncError);
            }
        } catch (ddlError) {
            // Allow GET to still fall back cleanly if DDL is restricted in this DB environment
            console.warn('Warning ensuring pr_employment_statuses table:', ddlError);
        } finally {
            connection.release();
        }
    });
}

// GET /api/employment-status - Fetch all employment statuses
export async function GET(request: Request) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json(
                { success: false, message: 'Unauthorized' },
                { status: 401 }
            );
        }

        await ensureEmploymentStatusesTable(user?.companyId ? Number(user.companyId) : undefined);

        const connection = await pool.getConnection();
        try {
            const [rows] = await connection.query<RowDataPacket[]>(
                `SELECT pr_status_id, pr_status_code, pr_status_name, pr_description
                 FROM pr_employment_statuses
                 ORDER BY pr_status_id ASC`
            );

            const data: EmploymentStatusRow[] =
                rows.length > 0
                    ? rows.map((row) => ({
                          pr_status_id: Number(row.pr_status_id),
                          pr_status_code: String(row.pr_status_code),
                          pr_status_name: String(row.pr_status_name),
                          pr_description: row.pr_description != null ? String(row.pr_description) : null,
                      }))
                    : buildFallbackStatuses();

            return NextResponse.json(
                { success: true, data },
                { headers: { 'Cache-Control': 'no-store' } }
            );
        } catch (queryError: unknown) {
            if ((queryError as { code?: string })?.code === 'ER_NO_SUCH_TABLE') {
                return NextResponse.json(
                    { success: true, data: buildFallbackStatuses() },
                    { headers: { 'Cache-Control': 'no-store' } }
                );
            }
            throw queryError;
        } finally {
            connection.release();
        }
    } catch (error: unknown) {
        console.error('Error fetching employment statuses:', error);
        return NextResponse.json(
            { success: false, message: getErrorMessage(error, 'Failed to fetch employment statuses') },
            { status: 500 }
        );
    }
}

// POST /api/employment-status - Create a new employment status
export async function POST(request: Request) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json(
                { success: false, message: 'Unauthorized' },
                { status: 401 }
            );
        }

        let body: Record<string, unknown>;
        try {
            body = (await request.json()) as Record<string, unknown>;
        } catch {
            return NextResponse.json(
                { success: false, message: 'Invalid JSON request body' },
                { status: 400 }
            );
        }

        const companyId = await resolveActiveCompanyId(body.pr_company_id || body.companyId || user?.companyId);
        const rawName = String(body.pr_status_name ?? body.name ?? '').trim();
        const rawCode = String(body.pr_status_code ?? body.code ?? '').trim();
        const rawDesc = body.pr_description ?? body.description;
        const description =
            rawDesc != null && String(rawDesc).trim() !== ''
                ? String(rawDesc).trim().slice(0, 255)
                : null;

        if (!rawName) {
            return NextResponse.json(
                { success: false, message: 'Employment status name is required' },
                { status: 400 }
            );
        }

        const statusName = rawName.slice(0, 100);
        const statusCode = normalizeStatusCode(rawCode || statusName);

        if (!statusCode) {
            return NextResponse.json(
                { success: false, message: 'Employment status code must contain alphanumeric characters' },
                { status: 400 }
            );
        }

        await ensureEmploymentStatusesTable(companyId);

        const connection = await pool.getConnection();
        try {
            const [existing] = await connection.query<RowDataPacket[]>(
                `SELECT pr_status_id
                 FROM pr_employment_statuses
                 WHERE pr_status_code = ? OR LOWER(pr_status_name) = LOWER(?)
                 LIMIT 1`,
                [statusCode, statusName]
            );

            if (existing.length > 0) {
                return NextResponse.json(
                    { success: false, message: 'Employment status already exists' },
                    { status: 409 }
                );
            }

            const [result] = await connection.query<ResultSetHeader>(
                `INSERT INTO pr_employment_statuses (pr_company_id, pr_status_code, pr_status_name, pr_description)
                 VALUES (?, ?, ?, ?)`,
                [companyId, statusCode, statusName, description]
            );

            return NextResponse.json(
                {
                    success: true,
                    message: 'Employment status created successfully',
                    data: {
                        pr_status_id: result.insertId,
                        pr_company_id: companyId,
                        pr_status_code: statusCode,
                        pr_status_name: statusName,
                        pr_description: description,
                    },
                },
                { status: 201 }
            );
        } finally {
            connection.release();
        }
    } catch (error: unknown) {
        console.error('Error creating employment status:', error);
        return NextResponse.json(
            { success: false, message: getErrorMessage(error, 'Failed to create employment status') },
            { status: 500 }
        );
    }
}

