import { NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader } from '@/lib/db';
import { verifyAuth, checkPermission } from '../utils/auth';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = (await checkPermission(user, 'SUB_DEPARTMENT', 'view')) || (await checkPermission(user, 'DEPARTMENT', 'view'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const departmentId = searchParams.get("department_id") || searchParams.get("departmentId");
        const companyId = searchParams.get("company_id") || searchParams.get("companyId");
        const id = searchParams.get("id");
        const viewAll = searchParams.get("view") === 'all';

        const params: any[] = [];

        let baseQuery = `
            SELECT 
                sub.pr_subcategory_id,
                sub.pr_subcategory_code,
                sub.pr_subcategory_name,
                sub.pr_subcategory_description,
                sub.pr_is_active,
                sub.pr_created_at,
                sub.pr_department_id,
                dep.pr_department_name,
                dep.pr_company_id,
                c.pr_company_name
            FROM pr_department_subcategory_master sub
            LEFT JOIN pr_department_master dep ON sub.pr_department_id = dep.pr_department_id
            LEFT JOIN pr_company_master c ON dep.pr_company_id = c.pr_company_id
            WHERE 1=1
        `;

        if (!viewAll) {
            baseQuery += " AND sub.pr_is_active = 1 AND (dep.pr_is_active = 1 OR dep.pr_is_active IS NULL)";
        }

        if (id) {
            baseQuery += " AND sub.pr_subcategory_id = ?";
            params.push(parseInt(id));
        }

        if (companyId) {
            baseQuery += " AND (sub.pr_company_id = ? OR sub.pr_company_id IS NULL OR dep.pr_company_id = ? OR dep.pr_company_id IS NULL)";
            params.push(parseInt(companyId), parseInt(companyId));
        }

        if (departmentId) {
            baseQuery += " AND sub.pr_department_id = ?";
            params.push(parseInt(departmentId));
        }

        baseQuery += " ORDER BY sub.pr_subcategory_name ASC";

        const [rows] = await pool.execute(baseQuery, params);
        const response = NextResponse.json({ success: true, data: rows });
        response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        return response;

    } catch (error: any) {
        console.error("Error fetching sub-departments:", error);
        return NextResponse.json(
            { success: false, message: "Error fetching sub-departments", error: error.message },
            { status: 500 }
        );
    }
}

export async function POST(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = (await checkPermission(user, 'SUB_DEPARTMENT', 'create')) || (await checkPermission(user, 'DEPARTMENT', 'create'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const body = await request.json();
        const { pr_department_id, pr_company_id, pr_subcategory_code, pr_subcategory_name, pr_subcategory_description } = body;

        if (!pr_department_id || !pr_subcategory_name) {
            return NextResponse.json(
                { message: 'Department and Sub Department name are required' },
                { status: 400 }
            );
        }

        const subCode = pr_subcategory_code?.trim() || null;

        let duplicateQuery = `SELECT pr_subcategory_id FROM pr_department_subcategory_master WHERE pr_subcategory_name = ? AND pr_department_id = ?`;
        let duplicateValues: any[] = [pr_subcategory_name.trim(), parseInt(pr_department_id)];

        if (subCode) {
            duplicateQuery = `SELECT pr_subcategory_id FROM pr_department_subcategory_master WHERE (pr_subcategory_name = ? OR pr_subcategory_code = ?) AND pr_department_id = ?`;
            duplicateValues = [pr_subcategory_name.trim(), subCode, parseInt(pr_department_id)];
        }

        const [existing]: any = await pool.execute(duplicateQuery, duplicateValues);

        if (existing.length > 0) {
            return NextResponse.json(
                { message: subCode ? "Sub Department Name or Code already exists in this Department." : "Sub Department Name already exists in this Department." },
                { status: 409 }
            );
        }

        const pr_created_by = user.username || 'system';
        const pr_is_active = body.pr_is_active !== undefined ? (body.pr_is_active ? 1 : 0) : 1;

        const [result] = await pool.execute<ResultSetHeader>(
            `INSERT INTO pr_department_subcategory_master 
            (
                pr_company_id,
                pr_department_id,
                pr_subcategory_code,
                pr_subcategory_name,
                pr_subcategory_description,
                pr_created_at,
                pr_created_by,
                pr_is_active
            ) 
            VALUES (?, ?, ?, ?, ?, NOW(), ?, ?)`,
            [
                pr_company_id ? parseInt(pr_company_id) : null,
                parseInt(pr_department_id),
                subCode,
                pr_subcategory_name.trim(),
                pr_subcategory_description ?? null,
                pr_created_by,
                pr_is_active
            ]
        );

        const pr_subcategory_id = result.insertId;

        try {
            const [newRows] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_department_subcategory_master WHERE pr_subcategory_id = ?', [pr_subcategory_id]);
            await logActivity(
                pr_company_id ? parseInt(pr_company_id) : null,
                'Department Subcategory',
                'pr_department_subcategory_master',
                pr_subcategory_id,
                'INSERT',
                null,
                newRows[0] || { pr_subcategory_id, pr_company_id: pr_company_id ? parseInt(pr_company_id) : null, pr_department_id: parseInt(pr_department_id), pr_subcategory_code: subCode, pr_subcategory_name: pr_subcategory_name.trim(), pr_subcategory_description: pr_subcategory_description ?? null, pr_is_active },
                user?.userId ? String(user.userId) : pr_created_by,
                null,
                'pr_department_subcategory_master_activity_logs'
            );
        } catch (logErr) {
            console.error('[ActivityLogger] Failed to log subcategory INSERT:', logErr);
        }

        return NextResponse.json(
            {
                success: true,
                message: 'Sub Department created successfully',
                pr_subcategory_id,
                data: {
                    insertId: pr_subcategory_id,
                    pr_subcategory_id,
                    pr_subcategory_name: pr_subcategory_name.trim(),
                    pr_department_id: parseInt(pr_department_id)
                }
            },
            { status: 201 }
        );
    } catch (error: any) {
        console.error('Error creating sub-department:', error);
        return NextResponse.json({
            success: false,
            message: 'Error creating sub-department',
            error: error.message,
            sqlError: error.sqlMessage
        }, { status: 500 });
    }
}

export async function PUT(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = (await checkPermission(user, 'SUB_DEPARTMENT', 'edit')) || (await checkPermission(user, 'DEPARTMENT', 'edit'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const body = await request.json();
        const { pr_subcategory_id, pr_department_id, pr_company_id, pr_subcategory_code, pr_subcategory_name, pr_subcategory_description } = body;

        if (!pr_subcategory_id || !pr_department_id || !pr_subcategory_name) {
            return NextResponse.json(
                { message: 'Sub Department ID, Department, and Sub Department name are required' },
                { status: 400 }
            );
        }

        const subCode = pr_subcategory_code?.trim() || null;

        let duplicateQuery = `SELECT pr_subcategory_id FROM pr_department_subcategory_master WHERE pr_subcategory_name = ? AND pr_department_id = ? AND pr_subcategory_id != ?`;
        let duplicateValues: any[] = [pr_subcategory_name.trim(), parseInt(pr_department_id), parseInt(pr_subcategory_id)];

        if (subCode) {
            duplicateQuery = `SELECT pr_subcategory_id FROM pr_department_subcategory_master WHERE (pr_subcategory_name = ? OR pr_subcategory_code = ?) AND pr_department_id = ? AND pr_subcategory_id != ?`;
            duplicateValues = [pr_subcategory_name.trim(), subCode, parseInt(pr_department_id), parseInt(pr_subcategory_id)];
        }

        const [existing]: any = await pool.execute(duplicateQuery, duplicateValues);

        if (existing.length > 0) {
            return NextResponse.json(
                { message: subCode ? "Sub Department Name or Code already exists in this Department." : "Sub Department Name already exists in this Department." },
                { status: 409 }
            );
        }

        const pr_updated_by = user.username || 'system';
        const pr_is_active = body.pr_is_active !== undefined ? (body.pr_is_active ? 1 : 0) : 1;

        // Fetch old data
        const [oldRows]: any = await pool.execute('SELECT * FROM pr_department_subcategory_master WHERE pr_subcategory_id = ?', [parseInt(pr_subcategory_id)]);

        await pool.execute(
            `UPDATE pr_department_subcategory_master SET 
                pr_company_id = ?,
                pr_department_id = ?,
                pr_subcategory_code = ?,
                pr_subcategory_name = ?,
                pr_subcategory_description = ?,
                pr_is_active = ?,
                pr_updated_by = ?,
                pr_updated_at = NOW()
            WHERE pr_subcategory_id = ?`,
            [
                pr_company_id ? parseInt(pr_company_id) : null,
                parseInt(pr_department_id),
                subCode,
                pr_subcategory_name.trim(),
                pr_subcategory_description ?? null,
                pr_is_active,
                pr_updated_by,
                parseInt(pr_subcategory_id)
            ]
        );

        if (oldRows.length > 0) {
            const [newRows]: any = await pool.execute('SELECT * FROM pr_department_subcategory_master WHERE pr_subcategory_id = ?', [parseInt(pr_subcategory_id)]);
            await logActivity(
                pr_company_id ? parseInt(pr_company_id) : (oldRows[0].pr_company_id || 1),
                'Department Subcategory',
                'pr_department_subcategory_master',
                pr_subcategory_id,
                'UPDATE',
                oldRows[0],
                newRows[0],
                user.userId,
                null,
                'pr_department_subcategory_master_activity_logs'
            );
        }

        return NextResponse.json({
            success: true,
            message: 'Sub Department updated successfully'
        });
    } catch (error: any) {
        console.error('Error updating sub-department:', error);
        return NextResponse.json({
            success: false,
            message: 'Error updating sub-department',
            error: error.message,
            sqlError: error.sqlMessage
        }, { status: 500 });
    }
}

export async function DELETE(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = (await checkPermission(user, 'SUB_DEPARTMENT', 'delete')) || (await checkPermission(user, 'DEPARTMENT', 'delete'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const id = searchParams.get('id');

        if (!id) {
            return NextResponse.json({ message: 'Sub Department ID is required' }, { status: 400 });
        }

        // Fetch old data
        const [oldRows]: any = await pool.execute('SELECT * FROM pr_department_subcategory_master WHERE pr_subcategory_id = ?', [parseInt(id)]);

        await pool.execute(
            `DELETE FROM pr_department_subcategory_master WHERE pr_subcategory_id = ?`,
            [parseInt(id)]
        );

        if (oldRows.length > 0) {
            await logActivity(
                oldRows[0].pr_company_id || 1,
                'Department Subcategory',
                'pr_department_subcategory_master',
                id,
                'DELETE',
                oldRows[0],
                null,
                user.userId,
                null,
                'pr_department_subcategory_master_activity_logs'
            );
        }

        return NextResponse.json({
            success: true,
            message: 'Sub Department deleted successfully'
        });
    } catch (error: any) {
        console.error('Error deleting sub-department:', error);
        if (
            error.code === 'ER_ROW_IS_REFERENCED_2' || 
            error.code === 'SQLITE_CONSTRAINT_FOREIGNKEY' || 
            error.code === 'SQLITE_CONSTRAINT' || 
            (error.message && error.message.toLowerCase().includes('foreign key constraint'))
        ) {
            return NextResponse.json({
                success: false,
                message: "Sub Department is used so you can't delete",
            }, { status: 409 });
        }

        return NextResponse.json({
            success: false,
            message: 'Error deleting sub-department',
            error: error.message,
            sqlError: error.sqlMessage
        }, { status: 500 });
    }
}

