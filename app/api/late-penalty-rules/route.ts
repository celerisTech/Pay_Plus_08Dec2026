import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader } from '@/lib/db';
import { verifyAuth, checkPermission } from '../utils/auth';
import { logActivity } from '@/lib/activity-logger';
import {
    ensurePenaltySchema,
    recalculateCompanyPenaltyTimelines,
    recordPenaltyRuleHistoryChange,
} from '@/lib/late-penalty-service';

export const dynamic = 'force-dynamic';

function normalizeOptionalFromDate(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim().split('T')[0].split(' ')[0];
    return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : null;
}

// GET - Fetch late penalty rules
export async function GET(request: NextRequest) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = (await checkPermission(user, 'RULES', 'view')) || (await checkPermission(user, 'SETTINGS', 'view'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const companyId = searchParams.get('companyId');

        let query = `
      SELECT 
        r.*,
        c.pr_company_name
      FROM pr_late_penalty_rules r
      JOIN pr_company_master c ON r.pr_company_id = c.pr_company_id
      WHERE 1=1
    `;
        const params: any[] = [];

        if (companyId) {
            query += ' AND r.pr_company_id = ?';
            params.push(companyId);
        }

        query += ' ORDER BY c.pr_company_name';

        const [rows] = await pool.query<RowDataPacket[]>(query, params);

        await ensurePenaltySchema();
        let historyQuery = `
      SELECT h.*, DATE_FORMAT(h.pr_effective_from, '%Y-%m-%d') AS pr_effective_from
      FROM pr_late_penalty_rule_history h
      WHERE 1=1
    `;
        const historyParams: any[] = [];
        if (companyId) {
            historyQuery += ' AND h.pr_company_id = ?';
            historyParams.push(companyId);
        }
        historyQuery += ' ORDER BY h.pr_effective_from DESC, h.pr_history_id DESC LIMIT 50';
        const [historyRows] = await pool.query<RowDataPacket[]>(historyQuery, historyParams);

        const res = NextResponse.json({ success: true, data: rows, history: historyRows });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error fetching late penalty rules:', error);
        const res = NextResponse.json(
            { success: false, message: error.message },
            { status: 500 }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

// POST - Create or update late penalty rules
export async function POST(request: NextRequest) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        const res = NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
    const hasPermissionFlag = (await checkPermission(user, 'RULES', 'create')) || (await checkPermission(user, 'RULES', 'edit')) || (await checkPermission(user, 'SETTINGS', 'edit'));
    if (!hasPermissionFlag) {
        const res = NextResponse.json({ message: 'Permission denied' }, { status: 403 });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }

    try {
        const { searchParams } = new URL(request.url);
        const body = await request.json();
        const {
            pr_company_id,
            pr_max_permissions_count = 0,
            pr_permission_penalty_days = 0,
            pr_late_occurrence_threshold = 0,
            pr_early_exit_occurrence_threshold = 0,
            pr_permission_exceeded_action = 'LATE_ONLY',
            pr_is_active = true,
            recalculateFromDate
        } = body;
        const fromDate = normalizeOptionalFromDate(
            searchParams.get('recalculateFromDate') || recalculateFromDate
        );

        if (!pr_company_id) {
            return NextResponse.json(
                { success: false, message: 'Company ID is required' },
                { status: 400 }
            );
        }

        // Check if rule exists for this company
        const [existing] = await pool.query<RowDataPacket[]>(
            'SELECT pr_rule_id FROM pr_late_penalty_rules WHERE pr_company_id = ?',
            [Number(pr_company_id)]
        );

        if (existing.length > 0) {
            const [oldRows]: any = await pool.query('SELECT * FROM pr_late_penalty_rules WHERE pr_company_id = ?', [Number(pr_company_id)]);

            // Update existing
            await pool.query(
                `UPDATE pr_late_penalty_rules SET
          pr_max_permissions_count = ?,
          pr_permission_penalty_days = ?,
          pr_late_grace_period_minutes = ?,
          pr_early_exit_grace_period_minutes = ?,
          pr_late_occurrence_threshold = ?,
          pr_early_exit_occurrence_threshold = ?,
          pr_permission_exceeded_action = ?,
          pr_is_active = ?
         WHERE pr_company_id = ?`,
                [
                    Number(pr_max_permissions_count),
                    Number(pr_permission_penalty_days),
                    0,
                    0,
                    Number(pr_late_occurrence_threshold),
                    Number(pr_early_exit_occurrence_threshold),
                    pr_permission_exceeded_action,
                    pr_is_active ? 1 : 0,
                    Number(pr_company_id)
                ]
            );

            const [newRows]: any = await pool.query('SELECT * FROM pr_late_penalty_rules WHERE pr_company_id = ?', [Number(pr_company_id)]);
            if (oldRows.length > 0 && newRows.length > 0) {
                await logActivity(
                    Number(pr_company_id),
                    'Late Penalty Rules',
                    'pr_late_penalty_rules',
                    existing[0].pr_rule_id,
                    'UPDATE',
                    oldRows[0],
                    newRows[0],
                    user.userId,
                    null,
                    'pr_late_penalty_rules_activity_logs'
                );
            }

            await recordPenaltyRuleHistoryChange({
                companyId: Number(pr_company_id),
                ruleId: Number(existing[0].pr_rule_id),
                effectiveFromDate: fromDate,
                previousRule: oldRows[0] || null,
                nextRule: {
                    maxFreeCount: Number(pr_max_permissions_count),
                    penaltyDays: Number(pr_permission_penalty_days),
                    lateThreshold: Number(pr_late_occurrence_threshold),
                    earlyExitThreshold: Number(pr_early_exit_occurrence_threshold),
                    permissionExceededAction: pr_permission_exceeded_action,
                    isActive: Boolean(pr_is_active),
                },
                userId: Number(user.userId) || null,
            });

            const recalcResult = await recalculateCompanyPenaltyTimelines({
                companyId: Number(pr_company_id),
                fromDate,
            });

            return NextResponse.json({
                success: true,
                message: 'Late penalty rules updated successfully',
                recalculatedEmployees: recalcResult.employeesRecalculated
            });
        } else {
            // Insert new
            const [result] = await pool.query<ResultSetHeader>(
                `INSERT INTO pr_late_penalty_rules 
         (pr_company_id, pr_max_permissions_count, pr_permission_penalty_days, pr_late_grace_period_minutes, pr_early_exit_grace_period_minutes, pr_late_occurrence_threshold, pr_early_exit_occurrence_threshold, pr_permission_exceeded_action, pr_is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    Number(pr_company_id),
                    Number(pr_max_permissions_count),
                    Number(pr_permission_penalty_days),
                    0,
                    0,
                    Number(pr_late_occurrence_threshold),
                    Number(pr_early_exit_occurrence_threshold),
                    pr_permission_exceeded_action,
                    pr_is_active ? 1 : 0
                ]
            );

            const [newRows] = await pool.query<RowDataPacket[]>(
                'SELECT * FROM pr_late_penalty_rules WHERE pr_rule_id = ?',
                [result.insertId]
            );
            if (newRows.length > 0) {
                await logActivity(
                    Number(pr_company_id),
                    'Late Penalty Rules',
                    'pr_late_penalty_rules',
                    result.insertId,
                    'INSERT',
                    null,
                    newRows[0],
                    user.userId,
                    null,
                    'pr_late_penalty_rules_activity_logs'
                );
            }

            await recordPenaltyRuleHistoryChange({
                companyId: Number(pr_company_id),
                ruleId: Number(result.insertId),
                effectiveFromDate: fromDate,
                previousRule: null,
                nextRule: {
                    maxFreeCount: Number(pr_max_permissions_count),
                    penaltyDays: Number(pr_permission_penalty_days),
                    lateThreshold: Number(pr_late_occurrence_threshold),
                    earlyExitThreshold: Number(pr_early_exit_occurrence_threshold),
                    permissionExceededAction: pr_permission_exceeded_action,
                    isActive: Boolean(pr_is_active),
                },
                userId: Number(user.userId) || null,
            });

            const recalcResult = await recalculateCompanyPenaltyTimelines({
                companyId: Number(pr_company_id),
                fromDate,
            });

            const res = NextResponse.json({
                success: true,
                message: 'Late penalty rules created successfully',
                data: { pr_rule_id: result.insertId },
                recalculatedEmployees: recalcResult.employeesRecalculated
            });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }
    } catch (error: any) {
        console.error('Error saving late penalty rules:', error);
        const res = NextResponse.json(
            { success: false, message: error.message },
            { status: 500 }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

// PUT - Update late penalty rules
export async function PUT(request: NextRequest) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = (await checkPermission(user, 'RULES', 'edit')) || (await checkPermission(user, 'SETTINGS', 'edit'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const body = await request.json();
        const { searchParams } = new URL(request.url);
        const ruleId = searchParams.get('id');

        const {
            pr_max_permissions_count,
            pr_permission_penalty_days,
            pr_late_occurrence_threshold,
            pr_early_exit_occurrence_threshold,
            pr_permission_exceeded_action = 'LATE_ONLY',
            pr_is_active,
            recalculateFromDate
        } = body;
        const fromDate = normalizeOptionalFromDate(
            searchParams.get('recalculateFromDate') || recalculateFromDate
        );

        if (!ruleId) {
            return NextResponse.json(
                { success: false, message: 'Rule ID is required' },
                { status: 400 }
            );
        }

        const [oldRows]: any = await pool.query('SELECT * FROM pr_late_penalty_rules WHERE pr_rule_id = ?', [ruleId]);

        await pool.query(
            `UPDATE pr_late_penalty_rules SET
        pr_max_permissions_count = ?,
        pr_permission_penalty_days = ?,
        pr_late_grace_period_minutes = ?,
        pr_early_exit_grace_period_minutes = ?,
        pr_late_occurrence_threshold = ?,
        pr_early_exit_occurrence_threshold = ?,
        pr_permission_exceeded_action = ?,
        pr_is_active = ?
       WHERE pr_rule_id = ?`,
            [
                Number(pr_max_permissions_count),
                Number(pr_permission_penalty_days),
                0,
                0,
                Number(pr_late_occurrence_threshold),
                Number(pr_early_exit_occurrence_threshold),
                pr_permission_exceeded_action,
                pr_is_active ? 1 : 0,
                ruleId
            ]
        );

        let recalculatedEmployees = 0;
        if (oldRows.length > 0) {
            const [newRows]: any = await pool.query('SELECT * FROM pr_late_penalty_rules WHERE pr_rule_id = ?', [ruleId]);
            await logActivity(
                oldRows[0].pr_company_id,
                'Late Penalty Rules',
                'pr_late_penalty_rules',
                ruleId,
                'UPDATE',
                oldRows[0],
                newRows[0],
                user.userId,
                null,
                'pr_late_penalty_rules_activity_logs'
            );
            await recordPenaltyRuleHistoryChange({
                companyId: Number(oldRows[0].pr_company_id),
                ruleId: Number(ruleId),
                effectiveFromDate: fromDate,
                previousRule: oldRows[0],
                nextRule: {
                    maxFreeCount: Number(pr_max_permissions_count),
                    penaltyDays: Number(pr_permission_penalty_days),
                    lateThreshold: Number(pr_late_occurrence_threshold),
                    earlyExitThreshold: Number(pr_early_exit_occurrence_threshold),
                    permissionExceededAction: pr_permission_exceeded_action,
                    isActive: Boolean(pr_is_active),
                },
                userId: Number(user.userId) || null,
            });
            const recalcResult = await recalculateCompanyPenaltyTimelines({
                companyId: Number(oldRows[0].pr_company_id),
                fromDate,
            });
            recalculatedEmployees = recalcResult.employeesRecalculated;
        }

        const res = NextResponse.json({
            success: true,
            message: 'Late penalty rules updated successfully',
            recalculatedEmployees
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error updating late penalty rules:', error);
        const res = NextResponse.json(
            { success: false, message: error.message },
            { status: 500 }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}

// DELETE - Delete late penalty rules
export async function DELETE(request: NextRequest) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = (await checkPermission(user, 'RULES', 'delete')) || (await checkPermission(user, 'SETTINGS', 'delete'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission denied' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const ruleId = searchParams.get('id');

        if (!ruleId) {
            return NextResponse.json(
                { success: false, message: 'Rule ID is required' },
                { status: 400 }
            );
        }

        const [oldRows]: any = await pool.query('SELECT * FROM pr_late_penalty_rules WHERE pr_rule_id = ?', [ruleId]);

        await pool.query('DELETE FROM pr_late_penalty_rules WHERE pr_rule_id = ?', [ruleId]);

        const fromDate = normalizeOptionalFromDate(searchParams.get('recalculateFromDate'));
        let recalculatedEmployees = 0;
        if (oldRows.length > 0) {
            await logActivity(
                oldRows[0].pr_company_id,
                'Late Penalty Rules',
                'pr_late_penalty_rules',
                ruleId,
                'DELETE',
                oldRows[0],
                null,
                user.userId,
                null,
                'pr_late_penalty_rules_activity_logs'
            );
            await recordPenaltyRuleHistoryChange({
                companyId: Number(oldRows[0].pr_company_id),
                ruleId: Number(ruleId),
                effectiveFromDate: fromDate,
                previousRule: oldRows[0],
                nextRule: null,
                userId: Number(user.userId) || null,
            });
            const recalcResult = await recalculateCompanyPenaltyTimelines({
                companyId: Number(oldRows[0].pr_company_id),
                fromDate,
            });
            recalculatedEmployees = recalcResult.employeesRecalculated;
        }

        const res = NextResponse.json({
            success: true,
            message: 'Late penalty rule deleted successfully',
            recalculatedEmployees
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error deleting late penalty rule:', error);
        const res = NextResponse.json(
            { success: false, message: error.message },
            { status: 500 }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}
