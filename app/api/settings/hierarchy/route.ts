import { NextRequest, NextResponse } from 'next/server';
import pool, { ensureEmployeeReportingToCol, ensureApprovalHierarchyTables } from '@/lib/db';
import { verifyAuth, checkPermission } from '@/app/api/utils/auth';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated || !user) {
        return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }

    const connection = await pool.getConnection();
    try {
        await ensureEmployeeReportingToCol(connection);
        await ensureApprovalHierarchyTables(connection);

        const companyId = user.companyId || user.pr_company_id || null;
        const isSuperAdmin = (await checkPermission(user, 'USERS', 'view')) || (await checkPermission(user, 'ROLE_PERMISSION', 'view'));

        let query = `
            SELECT
                e.pr_employee_id,
                e.pr_employee_code,
                TRIM(CONCAT_WS(' ', NULLIF(TRIM(e.pr_first_name), ''), NULLIF(TRIM(e.pr_middle_name), ''), NULLIF(TRIM(e.pr_last_name), ''))) AS pr_employee_name,
                e.pr_company_id,
                e.pr_department_id,
                e.pr_designation_id,
                e.pr_reporting_to,
                d.pr_department_name,
                des.pr_designation_name,
                u.pr_user_id,
                u.pr_role
            FROM pr_employee_master e
            LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
            LEFT JOIN pr_designation_master des ON e.pr_designation_id = des.pr_designation_id
            LEFT JOIN pr_users u ON u.pr_employee_id = e.pr_employee_id
            WHERE 1=1
        `;
        const params: any[] = [];
        if (!isSuperAdmin && companyId) {
            query += ` AND (e.pr_company_id = ? OR e.pr_company_id IS NULL)`;
            params.push(companyId);
        }
        query += ` ORDER BY pr_employee_name ASC`;

        // Also include top-level users (e.g. Owner/Admin) who exist in pr_users without a pr_employee_master record
        let ownerUsersQuery = `
            SELECT
                -u.pr_user_id AS pr_employee_id,
                CONCAT('USR', u.pr_user_id) AS pr_employee_code,
                u.pr_username AS pr_employee_name,
                u.pr_company_id,
                NULL AS pr_department_id,
                NULL AS pr_designation_id,
                NULL AS pr_reporting_to,
                NULL AS pr_department_name,
                NULL AS pr_designation_name,
                u.pr_user_id,
                u.pr_role
            FROM pr_users u
            WHERE u.pr_employee_id IS NULL
              AND COALESCE(u.pr_is_active, 1) = 1
        `;
        const ownerParams: any[] = [];
        if (!isSuperAdmin && companyId) {
            ownerUsersQuery += ` AND (u.pr_company_id = ? OR u.pr_company_id IS NULL)`;
            ownerParams.push(companyId);
        }

        const [[empRows], [ownerRows], [tiers], [workflows]]: any = await Promise.all([
            connection.query(query, params),
            connection.query(ownerUsersQuery, ownerParams),
            connection.query(`SELECT * FROM pr_approval_hierarchy_tiers ORDER BY pr_tier_level ASC, pr_tier_id ASC`),
            connection.query(`SELECT * FROM pr_approval_workflows ORDER BY pr_request_type ASC, pr_requester_tier_level DESC`),
        ]);
        const rows = [...(ownerRows || []), ...(empRows || [])];

        return NextResponse.json({
            success: true,
            data: rows || [],
            tiers: tiers || [],
            workflows: workflows || [],
        });
    } catch (error: any) {
        console.error('[settings/hierarchy] GET error:', error);
        return NextResponse.json(
            { success: false, message: 'Failed to load approval hierarchy', error: error?.message },
            { status: 500 }
        );
    } finally {
        connection.release();
    }
}

export async function POST(request: NextRequest) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated || !user) {
        return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }
    if (!(await checkPermission(user, 'USERS', 'create'))) {
        return NextResponse.json({ success: false, message: 'Permission Denied' }, { status: 403 });
    }

    const connection = await pool.getConnection();
    try {
        await ensureApprovalHierarchyTables(connection);
        const body = await request.json();

        if (body?.action === 'ADD_TIER') {
            const level = Number(body.tierLevel);
            const name = String(body.tierName || '').trim();
            const description = String(body.description || '').trim();
            const canApproveAll = body.canApproveAll ? 1 : 0;
            const canApproveSubordinates = body.canApproveSubordinates ? 1 : 0;

            if (!name || !Number.isFinite(level) || level < 1) {
                return NextResponse.json({ success: false, message: 'Valid tier level and name are required' }, { status: 400 });
            }

            const [tierRes]: any = await connection.query(
                `INSERT INTO pr_approval_hierarchy_tiers (pr_tier_level, pr_tier_name, pr_description, pr_can_approve_all, pr_can_approve_subordinates)
                 VALUES (?, ?, ?, ?, ?)`,
                [level, name, description || null, canApproveAll, canApproveSubordinates]
            );
            await logActivity(
                user?.companyId ?? null,
                'Approval Hierarchy',
                'pr_approval_hierarchy_tiers',
                tierRes?.insertId || `${level}_${name}`,
                'INSERT',
                null,
                { pr_tier_id: tierRes?.insertId, pr_tier_level: level, pr_tier_name: name, pr_description: description || null, pr_can_approve_all: canApproveAll, pr_can_approve_subordinates: canApproveSubordinates },
                user?.username || user?.userId || 'SYSTEM',
                null,
                'pr_approval_hierarchy_tiers_activity_logs'
            );
            return NextResponse.json({ success: true, message: 'Hierarchy tier added' });
        }

        if (body?.action === 'ADD_WORKFLOW') {
            const requestType = String(body.requestType || '').trim().toUpperCase();
            const requesterTierLevel = Number(body.requesterTierLevel);
            const approverScope = String(body.approverScope || 'BOTH').trim().toUpperCase();
            if (!requestType || !Number.isFinite(requesterTierLevel)) {
                return NextResponse.json({ success: false, message: 'Invalid workflow rule' }, { status: 400 });
            }
            const [wfRes]: any = await connection.query(
                `INSERT INTO pr_approval_workflows (pr_request_type, pr_requester_tier_level, pr_approver_scope, pr_is_active)
                 VALUES (?, ?, ?, 1)`,
                [requestType, requesterTierLevel, approverScope]
            );
            await logActivity(
                user?.companyId ?? null,
                'Approval Hierarchy',
                'pr_approval_workflows',
                wfRes?.insertId || `${requestType}_${requesterTierLevel}`,
                'INSERT',
                null,
                { pr_workflow_id: wfRes?.insertId, pr_request_type: requestType, pr_requester_tier_level: requesterTierLevel, pr_approver_scope: approverScope, pr_is_active: 1 },
                user?.username || user?.userId || 'SYSTEM',
                null,
                'pr_approval_workflows_activity_logs'
            );
            return NextResponse.json({ success: true, message: 'Workflow rule added' });
        }

        return NextResponse.json({ success: false, message: 'Unknown action' }, { status: 400 });
    } catch (error: any) {
        console.error('[settings/hierarchy] POST error:', error);
        return NextResponse.json({ success: false, message: error?.message || 'Failed to add item' }, { status: 500 });
    } finally {
        connection.release();
    }
}

export async function PUT(request: NextRequest) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated || !user) {
        return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }

    if (!(await checkPermission(user, 'USERS', 'edit'))) {
        return NextResponse.json(
            { success: false, message: 'Permission Denied' },
            { status: 403 }
        );
    }

    const connection = await pool.getConnection();
    try {
        await ensureEmployeeReportingToCol(connection);
        await ensureApprovalHierarchyTables(connection);
        const body = await request.json();

        if (body?.action === 'BULK_DEPARTMENT') {
            const departmentName = String(body.departmentName || '').trim();
            const reportingTo = body.reportingTo ? Number(body.reportingTo) : null;
            const employeeIds: number[] = Array.isArray(body.employeeIds)
                ? body.employeeIds.map(Number).filter((id: number) => Number.isFinite(id) && id > 0)
                : [];
            if (!departmentName && employeeIds.length === 0) {
                return NextResponse.json({ success: false, message: 'Department or employees required' }, { status: 400 });
            }
            let result: any;
            if (employeeIds.length > 0) {
                [result] = await connection.query(
                    `UPDATE pr_employee_master
                     SET pr_reporting_to = ?
                     WHERE pr_employee_id IN (?)
                       AND (? IS NULL OR pr_employee_id != ?)`,
                    [reportingTo, employeeIds, reportingTo, reportingTo]
                );
            } else {
                [result] = await connection.query(
                    `UPDATE pr_employee_master e
                     INNER JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
                     SET e.pr_reporting_to = ?
                     WHERE d.pr_department_name = ?
                       AND (? IS NULL OR e.pr_employee_id != ?)`,
                    [reportingTo, departmentName, reportingTo, reportingTo]
                );
            }
            return NextResponse.json({
                success: true,
                message: `Updated Reporting To for ${result?.affectedRows || 0} employee(s)`,
            });
        }

        if (body?.action === 'UPDATE_TIER') {
            const tierId = Number(body.tierId);
            const tierLevel = Number(body.tierLevel);
            const tierName = body.tierName !== undefined ? String(body.tierName).trim() : undefined;
            const description = body.description !== undefined ? String(body.description).trim() : undefined;
            if (!Number.isFinite(tierId) || !Number.isFinite(tierLevel) || tierLevel < 1) {
                return NextResponse.json({ success: false, message: 'Invalid tierId or tierLevel' }, { status: 400 });
            }
            const [oldTierRows]: any = await connection.query(`SELECT * FROM pr_approval_hierarchy_tiers WHERE pr_tier_id = ? LIMIT 1`, [tierId]);
            if (tierName !== undefined) {
                await connection.query(
                    `UPDATE pr_approval_hierarchy_tiers SET pr_tier_level = ?, pr_tier_name = ?, pr_description = ? WHERE pr_tier_id = ?`,
                    [tierLevel, tierName, description || null, tierId]
                );
            } else {
                await connection.query(
                    `UPDATE pr_approval_hierarchy_tiers SET pr_tier_level = ? WHERE pr_tier_id = ?`,
                    [tierLevel, tierId]
                );
            }
            const [newTierRows]: any = await connection.query(`SELECT * FROM pr_approval_hierarchy_tiers WHERE pr_tier_id = ? LIMIT 1`, [tierId]);
            await logActivity(
                user?.companyId ?? null,
                'Approval Hierarchy',
                'pr_approval_hierarchy_tiers',
                tierId,
                'UPDATE',
                oldTierRows?.[0] ?? null,
                newTierRows?.[0] ?? null,
                user?.username || user?.userId || 'SYSTEM',
                null,
                'pr_approval_hierarchy_tiers_activity_logs'
            );
            return NextResponse.json({ success: true, message: 'Tier updated' });
        }

        if (body?.action === 'UPDATE_WORKFLOW') {
            const workflowId = Number(body.workflowId);
            const approverScope = String(body.approverScope || 'BOTH').toUpperCase();
            const isActive = body.isActive ? 1 : 0;
            const [oldWfRows]: any = await connection.query(`SELECT * FROM pr_approval_workflows WHERE pr_workflow_id = ? LIMIT 1`, [workflowId]);
            await connection.query(
                `UPDATE pr_approval_workflows SET pr_approver_scope = ?, pr_is_active = ? WHERE pr_workflow_id = ?`,
                [approverScope, isActive, workflowId]
            );
            const [newWfRows]: any = await connection.query(`SELECT * FROM pr_approval_workflows WHERE pr_workflow_id = ? LIMIT 1`, [workflowId]);
            await logActivity(
                user?.companyId ?? null,
                'Approval Hierarchy',
                'pr_approval_workflows',
                workflowId,
                'UPDATE',
                oldWfRows?.[0] ?? null,
                newWfRows?.[0] ?? null,
                user?.username || user?.userId || 'SYSTEM',
                null,
                'pr_approval_workflows_activity_logs'
            );
            return NextResponse.json({ success: true, message: 'Workflow rule updated' });
        }

        const updates: Array<{ employeeId: number; reportingTo: number | null }> = Array.isArray(body?.updates)
            ? body.updates
            : [];

        if (updates.length === 0) {
            return NextResponse.json({ success: false, message: 'No hierarchy updates provided' }, { status: 400 });
        }

        for (const item of updates) {
            const empId = Number(item.employeeId);
            const repId = item.reportingTo !== null && item.reportingTo !== undefined && item.reportingTo !== ('' as any)
                ? Number(item.reportingTo)
                : null;
            if (!Number.isFinite(empId) || empId <= 0) {
                return NextResponse.json({ success: false, message: 'Invalid employeeId in updates' }, { status: 400 });
            }
            if (repId !== null && repId === empId) {
                return NextResponse.json(
                    { success: false, message: 'An employee cannot report to themselves' },
                    { status: 400 }
                );
            }
        }

        await connection.beginTransaction();
        for (const item of updates) {
            const empId = Number(item.employeeId);
            const repId = item.reportingTo !== null && item.reportingTo !== undefined && item.reportingTo !== ('' as any)
                ? Number(item.reportingTo)
                : null;
            await connection.query(
                `UPDATE pr_employee_master SET pr_reporting_to = ? WHERE pr_employee_id = ?`,
                [repId, empId]
            );
        }
        await connection.commit();

        return NextResponse.json({
            success: true,
            message: `Updated reporting hierarchy for ${updates.length} employee(s)`,
        });
    } catch (error: any) {
        try { await connection.rollback(); } catch {}
        console.error('[settings/hierarchy] PUT error:', error);
        return NextResponse.json(
            { success: false, message: 'Failed to save approval hierarchy', error: error?.message },
            { status: 500 }
        );
    } finally {
        connection.release();
    }
}

export async function DELETE(request: NextRequest) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated || !user) {
        return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }
    if (!(await checkPermission(user, 'USERS', 'delete'))) {
        return NextResponse.json({ success: false, message: 'Permission Denied' }, { status: 403 });
    }

    const connection = await pool.getConnection();
    try {
        const { searchParams } = new URL(request.url);
        const tierId = searchParams.get('tierId');
        const workflowId = searchParams.get('workflowId');

        if (tierId) {
            const [oldTierRows]: any = await connection.query(`SELECT * FROM pr_approval_hierarchy_tiers WHERE pr_tier_id = ? LIMIT 1`, [Number(tierId)]);
            await connection.query(`DELETE FROM pr_approval_hierarchy_tiers WHERE pr_tier_id = ?`, [Number(tierId)]);
            await logActivity(
                user?.companyId ?? null,
                'Approval Hierarchy',
                'pr_approval_hierarchy_tiers',
                Number(tierId),
                'DELETE',
                oldTierRows?.[0] ?? null,
                null,
                user?.username || user?.userId || 'SYSTEM',
                null,
                'pr_approval_hierarchy_tiers_activity_logs'
            );
            return NextResponse.json({ success: true, message: 'Tier deleted' });
        }
        if (workflowId) {
            const [oldWfRows]: any = await connection.query(`SELECT * FROM pr_approval_workflows WHERE pr_workflow_id = ? LIMIT 1`, [Number(workflowId)]);
            await connection.query(`DELETE FROM pr_approval_workflows WHERE pr_workflow_id = ?`, [Number(workflowId)]);
            await logActivity(
                user?.companyId ?? null,
                'Approval Hierarchy',
                'pr_approval_workflows',
                Number(workflowId),
                'DELETE',
                oldWfRows?.[0] ?? null,
                null,
                user?.username || user?.userId || 'SYSTEM',
                null,
                'pr_approval_workflows_activity_logs'
            );
            return NextResponse.json({ success: true, message: 'Workflow rule deleted' });
        }
        return NextResponse.json({ success: false, message: 'Missing tierId or workflowId' }, { status: 400 });
    } catch (error: any) {
        console.error('[settings/hierarchy] DELETE error:', error);
        return NextResponse.json({ success: false, message: error?.message || 'Delete failed' }, { status: 500 });
    } finally {
        connection.release();
    }
}
