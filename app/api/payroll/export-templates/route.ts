import { NextRequest, NextResponse } from 'next/server';
import pool, { resolveActiveCompanyId } from '@/lib/db';
import { RowDataPacket, ResultSetHeader } from 'mysql2';
import { verifyAuth, checkPermission } from '../../utils/auth';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

async function ensureExportTemplatesTable() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS pr_export_templates (
            pr_template_id INT AUTO_INCREMENT PRIMARY KEY,
            pr_company_id INT DEFAULT NULL,
            pr_template_name VARCHAR(120) NOT NULL,
            pr_columns_json LONGTEXT NOT NULL,
            pr_created_by VARCHAR(100) NULL,
            pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            INDEX idx_export_templates_company (pr_company_id),
            UNIQUE KEY uq_template_name (pr_template_name)
        )
    `);
    try {
        const [compCols] = await pool.query<RowDataPacket[]>("SHOW COLUMNS FROM pr_export_templates LIKE 'pr_company_id'");
        if (!compCols || compCols.length === 0) {
            await pool.query("ALTER TABLE pr_export_templates ADD COLUMN pr_company_id INT DEFAULT NULL AFTER pr_template_id, ADD INDEX idx_export_templates_company (pr_company_id)");
        }
    } catch {}
}

export async function GET(request: NextRequest) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        const canView =
            (await checkPermission(user, 'CONSOLIDATED_SALARY_SLIP', 'view')) ||
            (await checkPermission(user, 'REPORTS', 'view')) ||
            (await checkPermission(user, 'PAYROLL', 'view'));
        if (!canView) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        await ensureExportTemplatesTable();
        const [rows] = await pool.query<RowDataPacket[]>(
            `SELECT pr_template_id, pr_template_name, pr_columns_json, pr_updated_at
             FROM pr_export_templates
             ORDER BY pr_template_name ASC`
        );

        const data = rows.map(r => {
            let columns = [];
            try {
                columns = JSON.parse(r.pr_columns_json || '[]');
            } catch {
                columns = [];
            }
            return {
                id: r.pr_template_id,
                name: r.pr_template_name,
                columns,
                updatedAt: r.pr_updated_at
            };
        });

        return NextResponse.json({ success: true, data });
    } catch (error: any) {
        console.error('Error fetching export templates:', error);
        return NextResponse.json({ success: false, message: error.message || 'Failed to fetch templates' }, { status: 500 });
    }
}

export async function POST(request: NextRequest) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        const canView =
            (await checkPermission(user, 'CONSOLIDATED_SALARY_SLIP', 'view')) ||
            (await checkPermission(user, 'REPORTS', 'view')) ||
            (await checkPermission(user, 'PAYROLL', 'view'));
        if (!canView) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        const body = await request.json();
        const name = String(body.name || '').trim();
        const columns = Array.isArray(body.columns) ? body.columns : [];

        if (!name) {
            return NextResponse.json({ success: false, message: 'Template name is required' }, { status: 400 });
        }
        if (columns.length === 0) {
            return NextResponse.json({ success: false, message: 'At least one column is required' }, { status: 400 });
        }

        await ensureExportTemplatesTable();
        const colsJson = JSON.stringify(columns);
        const createdBy = user?.username || user?.email || String(user?.userId || 'system');
        const companyId = await resolveActiveCompanyId(body.pr_company_id || body.companyId || user?.companyId);

        const [oldTplRows] = await pool.query<RowDataPacket[]>(
            `SELECT * FROM pr_export_templates WHERE pr_template_name = ? LIMIT 1`,
            [name]
        );
        const [result] = await pool.query<ResultSetHeader>(
            `INSERT INTO pr_export_templates (pr_company_id, pr_template_name, pr_columns_json, pr_created_by)
             VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
                pr_company_id = COALESCE(VALUES(pr_company_id), pr_company_id),
                pr_columns_json = VALUES(pr_columns_json),
                pr_updated_at = CURRENT_TIMESTAMP`,
            [companyId, name, colsJson, createdBy]
        );

        const oldTpl = oldTplRows?.[0] ?? null;
        await logActivity(
            companyId,
            'Export Templates',
            'pr_export_templates',
            oldTpl?.pr_template_id || result.insertId || name,
            oldTpl ? 'UPDATE' : 'INSERT',
            oldTpl,
            { pr_template_id: oldTpl?.pr_template_id || result.insertId, pr_company_id: companyId, pr_template_name: name, pr_columns_json: columns, pr_created_by: createdBy },
            user?.username || user?.userId || 'SYSTEM',
            null,
            'pr_export_templates_activity_logs'
        );

        return NextResponse.json({
            success: true,
            message: `Template "${name}" saved`,
            data: { id: result.insertId, name, columns }
        });
    } catch (error: any) {
        console.error('Error saving export template:', error);
        return NextResponse.json({ success: false, message: error.message || 'Failed to save template' }, { status: 500 });
    }
}

export async function DELETE(request: NextRequest) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        const canView =
            (await checkPermission(user, 'CONSOLIDATED_SALARY_SLIP', 'view')) ||
            (await checkPermission(user, 'REPORTS', 'view')) ||
            (await checkPermission(user, 'PAYROLL', 'view'));
        if (!canView) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        const { searchParams } = new URL(request.url);
        const name = searchParams.get('name');
        if (!name) {
            return NextResponse.json({ success: false, message: 'Template name is required' }, { status: 400 });
        }

        await ensureExportTemplatesTable();
        const [oldTplRows] = await pool.query<RowDataPacket[]>(
            `SELECT * FROM pr_export_templates WHERE pr_template_name = ? LIMIT 1`,
            [name]
        );
        await pool.query(`DELETE FROM pr_export_templates WHERE pr_template_name = ?`, [name]);
        if (oldTplRows.length > 0) {
            await logActivity(
                oldTplRows[0].pr_company_id ?? null,
                'Export Templates',
                'pr_export_templates',
                oldTplRows[0].pr_template_id || name,
                'DELETE',
                oldTplRows[0],
                null,
                user?.username || user?.userId || 'SYSTEM',
                null,
                'pr_export_templates_activity_logs'
            );
        }
        return NextResponse.json({ success: true, message: 'Template deleted' });
    } catch (error: any) {
        console.error('Error deleting export template:', error);
        return NextResponse.json({ success: false, message: error.message || 'Failed to delete template' }, { status: 500 });
    }
}
