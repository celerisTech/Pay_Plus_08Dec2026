import { NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader } from '@/lib/db';
import { verifyAuth, checkPermission } from '../../utils/auth';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

interface DepartmentInput {
    name?: string;
    departmentName?: string;
    department_name?: string;
    'Department Name'?: string;
    status?: string | number | boolean;
    Status?: string | number | boolean;
    description?: string;
    departmentDescription?: string;
    department_description?: string;
    'Description'?: string;
}

export async function POST(req: Request) {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = await checkPermission(user, 'DEPARTMENT', 'create');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied: Cannot create or import departments' }, { status: 403 });
    }

    try {
        const body = await req.json();
        const { companyId, departments } = body;

        if (!companyId) {
            return NextResponse.json({ success: false, message: 'Company ID is required' }, { status: 400 });
        }

        if (!Array.isArray(departments) || departments.length === 0) {
            return NextResponse.json({ success: false, message: 'No department data provided' }, { status: 400 });
        }

        const compId = parseInt(String(companyId), 10);
        if (isNaN(compId) || compId <= 0) {
            return NextResponse.json({ success: false, message: 'Invalid Company ID' }, { status: 400 });
        }

        // Fetch existing departments for this company to avoid duplicates
        const [existingRows] = await pool.query<RowDataPacket[]>(
            `SELECT pr_department_id, LOWER(TRIM(pr_department_name)) AS norm_name 
             FROM pr_department_master 
             WHERE pr_company_id = ? OR pr_company_id IS NULL`,
            [compId]
        );

        const existingMap = new Map<string, number>();
        existingRows.forEach((row: any) => {
            if (row.norm_name) {
                existingMap.set(row.norm_name, row.pr_department_id);
            }
        });

        let createdCount = 0;
        let updatedCount = 0;
        let skippedCount = 0;
        const createdNames: string[] = [];

        for (const item of departments as DepartmentInput[]) {
            const rawName = item['Department Name'] || item.name || item.departmentName || item.department_name;
            const cleanName = (rawName ? String(rawName).trim() : '');

            if (!cleanName) {
                skippedCount++;
                continue;
            }

            const rawStatus = item.Status ?? item.status;
            let isActive = 1;
            if (rawStatus !== undefined && rawStatus !== null) {
                const sStr = String(rawStatus).toLowerCase().trim();
                if (sStr === 'inactive' || sStr === '0' || sStr === 'false' || sStr === 'no') {
                    isActive = 0;
                }
            }

            const rawDesc = item.Description || item.description || item.departmentDescription || item.department_description;
            const cleanDesc = rawDesc ? String(rawDesc).trim() : '';

            const norm = cleanName.toLowerCase();

            if (existingMap.has(norm)) {
                // Update existing department
                const deptId = existingMap.get(norm)!;
                const [oldRows] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_department_master WHERE pr_department_id = ?', [deptId]);
                await pool.execute<ResultSetHeader>(
                    `UPDATE pr_department_master
                     SET pr_department_description = CASE WHEN ? != '' THEN ? ELSE pr_department_description END,
                         pr_is_active = ?,
                         pr_updated_at = NOW(),
                         pr_updated_by = ?
                     WHERE pr_department_id = ?`,
                    [cleanDesc, cleanDesc, isActive, user?.username || 'import_user', deptId]
                );
                const [newRows] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_department_master WHERE pr_department_id = ?', [deptId]);
                if (oldRows.length > 0 && newRows.length > 0) {
                    await logActivity(
                        compId,
                        'Department',
                        'pr_department_master',
                        deptId,
                        'UPDATE',
                        oldRows[0],
                        newRows[0],
                        user?.userId ? String(user.userId) : (user?.username || 'import_user'),
                        null,
                        'pr_department_master_activity_logs'
                    );
                }
                updatedCount++;
            } else {
                // Create new department
                const [insertRes] = await pool.execute<ResultSetHeader>(
                    `INSERT INTO pr_department_master (
                        pr_company_id,
                        pr_department_code,
                        pr_department_name,
                        pr_department_description,
                        pr_is_active,
                        pr_created_at,
                        pr_created_by
                    ) VALUES (?, NULL, ?, ?, ?, NOW(), ?)`,
                    [compId, cleanName, cleanDesc || null, isActive, user?.username || 'import_user']
                );

                const [newRows] = await pool.query<RowDataPacket[]>('SELECT * FROM pr_department_master WHERE pr_department_id = ?', [insertRes.insertId]);
                await logActivity(
                    compId,
                    'Department',
                    'pr_department_master',
                    insertRes.insertId,
                    'INSERT',
                    null,
                    newRows[0] || { pr_department_id: insertRes.insertId, pr_company_id: compId, pr_department_name: cleanName, pr_department_description: cleanDesc || null, pr_is_active: isActive },
                    user?.userId ? String(user.userId) : (user?.username || 'import_user'),
                    null,
                    'pr_department_master_activity_logs'
                );

                existingMap.set(norm, insertRes.insertId);
                createdCount++;
                createdNames.push(cleanName);
            }
        }

        return NextResponse.json({
            success: true,
            message: `Department import completed successfully: ${createdCount} created, ${updatedCount} updated.`,
            stats: {
                total: departments.length,
                createdCount,
                updatedCount,
                skippedCount,
                createdNames
            }
        });

    } catch (error: any) {
        console.error('Department bulk import error:', error);
        return NextResponse.json({
            success: false,
            message: error.message || 'Internal server error while importing departments'
        }, { status: 500 });
    }
}
