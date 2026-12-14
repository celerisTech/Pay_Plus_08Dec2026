
import { NextRequest, NextResponse } from 'next/server';
export const dynamic = "force-dynamic";
import pool, { RowDataPacket, ResultSetHeader } from '@/lib/db';
import { verifyAuth, checkPermission } from '../utils/auth';
import { logActivity } from '@/lib/activity-logger';

// GET - Fetch all permission assignments
export async function GET(request: NextRequest) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        const canView =
            (await checkPermission(user, 'PERMISSION_MASTER', 'view')) ||
            (await checkPermission(user, 'PERMISSIONS', 'view')) ||
            (await checkPermission(user, 'ATTENDANCE_RECORDS', 'view')) ||
            (await checkPermission(user, 'MY_LEAVE', 'view')) ||
            (await checkPermission(user, 'MY_LEAVE', 'create')) ||
            (await checkPermission(user, 'LEAVE_REQUEST', 'view')) ||
            (await checkPermission(user, 'LEAVE', 'view'));
        if (!canView) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        const { searchParams } = new URL(request.url);
        const companyId = searchParams.get('company_id');
        const viewAll = searchParams.get('view') === 'all';

        let query = `
            SELECT 
                pm.*,
                c.pr_company_name
            FROM pr_permission_master pm
            LEFT JOIN pr_company_master c ON pm.pr_company_id = c.pr_company_id
        `;

        const params: any[] = [];
        const conditions: string[] = [];

        if (companyId) {
            conditions.push('(pm.pr_company_id = ? OR pm.pr_company_id IS NULL)');
            params.push(companyId);
        }

        if (!viewAll) {
            conditions.push('pm.pr_is_active = 1');
        }

        if (conditions.length > 0) {
            query += ' WHERE ' + conditions.join(' AND ');
        }

        query += ' ORDER BY pm.pr_permission_name ASC';

        const [rows] = await pool.query<RowDataPacket[]>(query, params);
        const res = NextResponse.json({ success: true, data: rows });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error fetching permission master:', error);
        const res = NextResponse.json({ success: false, message: error.message }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

// POST - Create new permission type
export async function POST(request: NextRequest) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        if (!(await checkPermission(user, 'PERMISSION_MASTER', 'create'))) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }
        const body = await request.json();
        const {
            pr_company_id,
            pr_permission_code,
            pr_permission_name,
            pr_max_minutes_per_month,
            pr_max_count_per_month,
            pr_created_by,
            pr_is_active = 1
        } = body;

        const query = `
            INSERT INTO pr_permission_master (
                pr_company_id,
                pr_permission_code,
                pr_permission_name,
                pr_max_minutes_per_month,
                pr_max_count_per_month,
                pr_created_by,
                pr_is_active
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `;

        const resolvedCode = String(pr_permission_code || '').trim()
            || String(pr_permission_name || '').trim().replace(/[^a-zA-Z0-9]/g, '').slice(0, 10).toUpperCase()
            || 'PERM';

        const [result] = await pool.query<ResultSetHeader>(query, [
            pr_company_id,
            resolvedCode,
            pr_permission_name,
            pr_max_minutes_per_month,
            pr_max_count_per_month,
            pr_created_by,
            pr_is_active
        ]);

        try {
            const [newRows] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_permission_master WHERE pr_permission_id = ?', [result.insertId]);
            await logActivity(
                pr_company_id ? Number(pr_company_id) : (user?.companyId ? Number(user.companyId) : null),
                'Permission Master',
                'pr_permission_master',
                result.insertId,
                'INSERT',
                null,
                newRows[0] || { pr_permission_id: result.insertId, pr_company_id, pr_permission_code, pr_permission_name, pr_max_minutes_per_month, pr_max_count_per_month, pr_is_active },
                user?.userId ? String(user.userId) : (pr_created_by || user?.username || 'SYSTEM'),
                null,
                'pr_permission_master_activity_logs'
            );
        } catch (logErr) {
            console.error('[ActivityLogger] Failed to log permission master INSERT:', logErr);
        }

        return NextResponse.json({
            success: true,
            message: 'Permission type created successfully',
            id: result.insertId
        });
    } catch (error: any) {
        console.error('Error creating permission type:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    }
}

// PUT - Update permission type
export async function PUT(request: NextRequest) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        if (!(await checkPermission(user, 'PERMISSION_MASTER', 'edit'))) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }
        const body = await request.json();
        const {
            pr_permission_id,
            pr_company_id,
            pr_permission_code,
            pr_permission_name,
            pr_max_minutes_per_month,
            pr_max_count_per_month,
            pr_modified_by,
            pr_is_active
        } = body;

        const query = `
            UPDATE pr_permission_master SET
                pr_company_id = ?,
                pr_permission_code = ?,
                pr_permission_name = ?,
                pr_max_minutes_per_month = ?,
                pr_max_count_per_month = ?,
                pr_modified_by = ?,
                pr_is_active = ?,
                pr_modified_at = CURRENT_TIMESTAMP
            WHERE pr_permission_id = ?
        `;

        const [oldRows] = await pool.query<RowDataPacket[]>(
            'SELECT * FROM pr_permission_master WHERE pr_permission_id = ?',
            [pr_permission_id]
        );

        await pool.query(query, [
            pr_company_id,
            pr_permission_code,
            pr_permission_name,
            pr_max_minutes_per_month,
            pr_max_count_per_month,
            pr_modified_by,
            pr_is_active !== undefined ? pr_is_active : 1,
            pr_permission_id
        ]);

        const [newRows] = await pool.query<RowDataPacket[]>(
            'SELECT * FROM pr_permission_master WHERE pr_permission_id = ?',
            [pr_permission_id]
        );
        if (oldRows.length > 0) {
            await logActivity(
                pr_company_id ? Number(pr_company_id) : (oldRows[0].pr_company_id ? Number(oldRows[0].pr_company_id) : null),
                'Permission Master',
                'pr_permission_master',
                pr_permission_id,
                'UPDATE',
                oldRows[0],
                newRows[0] || null,
                user?.userId ? String(user.userId) : (pr_modified_by || user?.username || 'SYSTEM'),
                null,
                'pr_permission_master_activity_logs'
            );
        }

        const res = NextResponse.json({ success: true, message: 'Permission type updated successfully' });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error updating permission type:', error);
        const res = NextResponse.json({ success: false, message: error.message }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

// DELETE - Soft delete permission type
export async function DELETE(request: NextRequest) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }
        if (!(await checkPermission(user, 'PERMISSION_MASTER', 'delete'))) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }
        const { searchParams } = new URL(request.url);
        const id = searchParams.get('id');

        if (!id) {
            return NextResponse.json({ success: false, message: 'ID is required' }, { status: 400 });
        }

        const [oldRows] = await pool.query<RowDataPacket[]>(
            'SELECT * FROM pr_permission_master WHERE pr_permission_id = ?',
            [id]
        );

        await pool.query(
            'DELETE FROM pr_permission_master WHERE pr_permission_id = ?',
            [id]
        );

        if (oldRows.length > 0) {
            await logActivity(
                oldRows[0].pr_company_id ? Number(oldRows[0].pr_company_id) : (user?.companyId ? Number(user.companyId) : null),
                'Permission Master',
                'pr_permission_master',
                id,
                'DELETE',
                oldRows[0],
                null,
                user?.userId ? String(user.userId) : (user?.username || 'SYSTEM'),
                null,
                'pr_permission_master_activity_logs'
            );
        }

        const res = NextResponse.json({ success: true, message: 'Permission type deleted successfully' });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error deleting permission type:', error);
        const res = NextResponse.json({ success: false, message: error.message }, { status: 500 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}
