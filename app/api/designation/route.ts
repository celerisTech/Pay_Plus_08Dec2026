import { NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader } from '@/lib/db';
import { verifyAuth, checkPermission } from '../utils/auth';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = await checkPermission(user, 'DESIGNATION', 'create');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const body = await request.json();
        const { pr_department_id, pr_designation_name, pr_designation_code, pr_level_no } = body;

        if (!pr_department_id || !pr_designation_name) {
            return NextResponse.json(
                { message: 'Department and Designation name are required' },
                { status: 400 }
            );
        }

        const desigCode = pr_designation_code?.trim() || null;

        let duplicateQuery = `SELECT pr_designation_id FROM pr_designation_master WHERE pr_designation_name = ? AND pr_department_id = ?`;
        let duplicateValues: any[] = [pr_designation_name.trim(), parseInt(pr_department_id)];

        if (desigCode) {
            duplicateQuery = `SELECT pr_designation_id FROM pr_designation_master WHERE (pr_designation_name = ? OR pr_designation_code = ?) AND pr_department_id = ?`;
            duplicateValues = [pr_designation_name.trim(), desigCode, parseInt(pr_department_id)];
        }

        const [existing]: any = await pool.execute(duplicateQuery, duplicateValues);

        if (existing.length > 0) {
            return NextResponse.json(
                { message: desigCode ? "Designation Name or Code already exists in this Department." : "Designation Name already exists in this Department." },
                { status: 409 }
            );
        }

        const pr_created_by = user.username || 'system';
        const pr_is_active = body.pr_is_active !== undefined ? (body.pr_is_active ? 1 : 0) : 1;

        let resolvedCompanyId: number | null = body.pr_company_id ? Number(body.pr_company_id) : null;
        if (!resolvedCompanyId) {
            const [deptRows] = await pool.query<RowDataPacket[]>(
                'SELECT pr_company_id FROM pr_department_master WHERE pr_department_id = ? LIMIT 1',
                [parseInt(pr_department_id)]
            );
            resolvedCompanyId = deptRows[0]?.pr_company_id ? Number(deptRows[0].pr_company_id) : (user?.companyId ? Number(user.companyId) : null);
        }

        const [result] = await pool.execute<ResultSetHeader>(
            `INSERT INTO pr_designation_master 
            (
                pr_company_id,
                pr_department_id,
                pr_designation_code,
                pr_designation_name,
                pr_level_no,
                pr_created_at,
                pr_created_by,
                pr_is_active
            ) 
            VALUES (?, ?, ?, ?, ?, NOW(), ?, ?)`,
            [
                resolvedCompanyId,
                parseInt(pr_department_id),
                desigCode,
                pr_designation_name.trim(),
                pr_level_no ?? null,
                pr_created_by,
                pr_is_active
            ]
        );

        const pr_designation_id = result.insertId;

        try {
            const [newRows] = await pool.query<RowDataPacket[]>(
                `SELECT d.*, dep.pr_company_id AS dept_company_id
                 FROM pr_designation_master d
                 LEFT JOIN pr_department_master dep ON d.pr_department_id = dep.pr_department_id
                 WHERE d.pr_designation_id = ?`,
                [pr_designation_id]
            );
            const compId = newRows[0]?.pr_company_id ?? newRows[0]?.dept_company_id ?? user?.companyId ?? null;
            await logActivity(
                compId ? Number(compId) : null,
                'Designation',
                'pr_designation_master',
                pr_designation_id,
                'INSERT',
                null,
                newRows[0] || { pr_designation_id, pr_department_id: parseInt(pr_department_id), pr_designation_code: desigCode, pr_designation_name: pr_designation_name.trim(), pr_level_no: pr_level_no ?? null, pr_is_active },
                user?.userId ? String(user.userId) : pr_created_by,
                null,
                'pr_designation_master_activity_logs'
            );
        } catch (logErr) {
            console.error('[ActivityLogger] Failed to log designation INSERT:', logErr);
        }

        return NextResponse.json(
            {
                message: 'Designation created successfully',
                pr_designation_id
            },
            { status: 201 }
        );
    } catch (error: any) {
        console.error('Error creating designation:', error);
        return NextResponse.json({
            message: 'Error creating designation',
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
    const hasPermissionFlag = await checkPermission(user, 'DESIGNATION', 'edit');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const body = await request.json();

        const {
            pr_designation_id,
            pr_department_id,
            pr_designation_name,
            pr_designation_code,
            pr_level_no,
            pr_is_active,
            pr_updated_by
        } = body;

        // 🔴 Validation
        if (!pr_designation_id) {
            return NextResponse.json(
                { message: "Designation ID is required" },
                { status: 400 }
            );
        }

        if (!pr_department_id || !pr_designation_name) {
            return NextResponse.json(
                { message: "Department and Designation name are required" },
                { status: 400 }
            );
        }

        const desigCode = pr_designation_code?.trim() || null;

        let duplicateQuery = `SELECT pr_designation_id FROM pr_designation_master WHERE pr_designation_name = ? AND pr_department_id = ? AND pr_designation_id != ?`;
        let duplicateValues: any[] = [pr_designation_name.trim(), parseInt(pr_department_id), parseInt(pr_designation_id)];

        if (desigCode) {
            duplicateQuery = `SELECT pr_designation_id FROM pr_designation_master WHERE (pr_designation_name = ? OR pr_designation_code = ?) AND pr_department_id = ? AND pr_designation_id != ?`;
            duplicateValues = [pr_designation_name.trim(), desigCode, parseInt(pr_department_id), parseInt(pr_designation_id)];
        }

        const [existing]: any = await pool.execute(duplicateQuery, duplicateValues);

        if (existing.length > 0) {
            return NextResponse.json(
                { message: desigCode ? "Designation Name or Code already exists in this Department." : "Designation Name already exists in this Department." },
                { status: 409 }
            );
        }

        const [oldRows] = await pool.query<RowDataPacket[]>(
            `SELECT d.*, dep.pr_company_id AS dept_company_id
             FROM pr_designation_master d
             LEFT JOIN pr_department_master dep ON d.pr_department_id = dep.pr_department_id
             WHERE d.pr_designation_id = ?`,
            [parseInt(pr_designation_id)]
        );

        let resolvedUpdateCompanyId: number | null = body.pr_company_id ? Number(body.pr_company_id) : (oldRows[0]?.pr_company_id ? Number(oldRows[0].pr_company_id) : (oldRows[0]?.dept_company_id ? Number(oldRows[0].dept_company_id) : null));
        if (!resolvedUpdateCompanyId) {
            const [deptRows] = await pool.query<RowDataPacket[]>(
                'SELECT pr_company_id FROM pr_department_master WHERE pr_department_id = ? LIMIT 1',
                [parseInt(pr_department_id)]
            );
            resolvedUpdateCompanyId = deptRows[0]?.pr_company_id ? Number(deptRows[0].pr_company_id) : (user?.companyId ? Number(user.companyId) : null);
        }

        const query = `
            UPDATE pr_designation_master
            SET
                pr_company_id = COALESCE(?, pr_company_id),
                pr_department_id = ?,
                pr_designation_code = ?,
                pr_designation_name = ?,
                pr_level_no = ?,
                pr_is_active = ?,
                pr_updated_at = NOW(),
                pr_updated_by = ?
            WHERE pr_designation_id = ?
        `;

        const values = [
            resolvedUpdateCompanyId,
            parseInt(pr_department_id),
            desigCode,
            pr_designation_name.trim(),
            pr_level_no ?? null,
            pr_is_active !== undefined ? (pr_is_active ? 1 : 0) : 1,
            user.username || pr_updated_by || 'system',
            parseInt(pr_designation_id)
        ];

        const [result]: any = await pool.execute(query, values);

        if (result.affectedRows === 0) {
            return NextResponse.json(
                { message: "Designation not found" },
                { status: 404 }
            );
        }

        try {
            const [newRows] = await pool.query<RowDataPacket[]>(
                `SELECT d.*, dep.pr_company_id AS dept_company_id
                 FROM pr_designation_master d
                 LEFT JOIN pr_department_master dep ON d.pr_department_id = dep.pr_department_id
                 WHERE d.pr_designation_id = ?`,
                [parseInt(pr_designation_id)]
            );
            if (oldRows.length > 0 && newRows.length > 0) {
                const compId = newRows[0].pr_company_id ?? newRows[0].dept_company_id ?? oldRows[0].pr_company_id ?? oldRows[0].dept_company_id ?? user?.companyId ?? null;
                await logActivity(
                    compId ? Number(compId) : null,
                    'Designation',
                    'pr_designation_master',
                    pr_designation_id,
                    'UPDATE',
                    oldRows[0],
                    newRows[0],
                    user?.userId ? String(user.userId) : (user.username || pr_updated_by || 'system'),
                    null,
                    'pr_designation_master_activity_logs'
                );
            }
        } catch {}

        return NextResponse.json({
            message: "Designation updated successfully"
        });

    } catch (error: any) {
        console.error("Error updating designation:", error);
        return NextResponse.json({
            message: "Error updating designation",
            error: error.message,
            sqlError: error.sqlMessage
        }, { status: 500 });
    }
}

export async function GET(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = await checkPermission(user, 'DESIGNATION', 'view');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const departmentId = searchParams.get("department_id");
        const companyId = searchParams.get("company_id");
        const id = searchParams.get("id");
        const viewAll = searchParams.get("view") === 'all';

        const params: any[] = [];

        // Base query with join
        let baseQuery = `
            SELECT 
                d.pr_designation_id,
                d.pr_designation_code,
                d.pr_designation_name,
                d.pr_level_no,
                d.pr_is_active,
                d.pr_created_at,
                d.pr_department_id,
                dep.pr_department_name,
                dep.pr_company_id,
                c.pr_company_name
            FROM pr_designation_master d
            LEFT JOIN pr_department_master dep ON d.pr_department_id = dep.pr_department_id
            LEFT JOIN pr_company_master c ON dep.pr_company_id = c.pr_company_id
            WHERE 1=1
        `;

        if (!viewAll) {
            baseQuery += " AND d.pr_is_active = 1 AND (dep.pr_is_active = 1 OR dep.pr_is_active IS NULL)";
        }

        if (id) {
            baseQuery += " AND d.pr_designation_id = ?";
            params.push(id);
        }

        if (companyId) {
            baseQuery += " AND (d.pr_company_id = ? OR d.pr_company_id IS NULL OR dep.pr_company_id = ? OR dep.pr_company_id IS NULL)";
            params.push(companyId, companyId);
        }

        if (departmentId) {
            baseQuery += " AND d.pr_department_id = ?";
            params.push(departmentId);
        }

        baseQuery += " ORDER BY d.pr_designation_name ASC";

        const [rows] = await pool.execute(baseQuery, params);
        return NextResponse.json({ success: true, data: rows });

    } catch (error: any) {
        console.error("Error fetching designations:", error);
        return NextResponse.json(
            { message: "Error fetching designations", error: error.message },
            { status: 500 }
        );
    }
}


export async function DELETE(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = await checkPermission(user, 'DESIGNATION', 'delete');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const id = searchParams.get('id');

        if (!id) {
            return NextResponse.json({ message: 'Designation ID is required' }, { status: 400 });
        }

        const [oldRows] = await pool.query<RowDataPacket[]>(
            `SELECT d.*, dep.pr_company_id AS dept_company_id
             FROM pr_designation_master d
             LEFT JOIN pr_department_master dep ON d.pr_department_id = dep.pr_department_id
             WHERE d.pr_designation_id = ?`,
            [id]
        );

        await pool.execute('DELETE FROM pr_designation_master WHERE pr_designation_id = ?', [id]);

        if (oldRows.length > 0) {
            try {
                const compId = oldRows[0].pr_company_id ?? oldRows[0].dept_company_id ?? user?.companyId ?? null;
                await logActivity(
                    compId ? Number(compId) : null,
                    'Designation',
                    'pr_designation_master',
                    id,
                    'DELETE',
                    oldRows[0],
                    null,
                    user?.userId ? String(user.userId) : (user?.username || 'system'),
                    null,
                    'pr_designation_master_activity_logs'
                );
            } catch {}
        }

        return NextResponse.json({ message: 'Designation deleted successfully' });
    } catch (error: any) {
        console.error('Error deleting designation:', error);
        if (
            error.code === 'ER_ROW_IS_REFERENCED_2' || 
            error.code === 'SQLITE_CONSTRAINT_FOREIGNKEY' || 
            error.code === 'SQLITE_CONSTRAINT' || 
            (error.message && error.message.toLowerCase().includes('foreign key constraint'))
        ) {
            return NextResponse.json({
                message: "Designation is used so you can't delete",
            }, { status: 409 });
        }

        return NextResponse.json({
            message: 'Error deleting designation',
            error: error.message,
            sqlError: error.sqlMessage
        }, { status: 500 });
    }
}
