import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader } from '@/lib/db';
import { verifyAuth, checkPermission } from '../utils/auth';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

// GET - Fetch ITD entries
export async function GET(request: NextRequest) {
    // 🛡️ RBAC Check
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
 
    const hasPermissionFlag = (await checkPermission(user.userId, 'ITD', 'view')) || (await checkPermission(user.userId, 'PAYROLL', 'view')) || (await checkPermission(user.userId, 'SALARY_STRUCTURE', 'view'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot view tax declarations' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const companyId = searchParams.get('companyId');
        const employeeId = searchParams.get('employeeId');
        const financialYear = searchParams.get('financialYear');
        const departmentId = searchParams.get('departmentId');

        let query = `
      SELECT 
        i.*,
        ROUND(COALESCE(i.pr_total_amount, (
          COALESCE(i.pr_80c_amount, 0) + 
          COALESCE(i.pr_80d_amount, 0) + 
          COALESCE(i.pr_hra_amount, 0) + 
          COALESCE(i.pr_lta_amount, 0) + 
          COALESCE(i.pr_other_deductions, 0)
        )), 2) AS pr_total_amount,
        e.pr_first_name,
        e.pr_middle_name,
        e.pr_last_name,
        e.pr_employee_code,
        e.pr_department_id,
        c.pr_company_name
      FROM pr_employee_itd i
      JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('i', 'e', { preference: 'pk_first' })} AND e.pr_is_active = 1 AND e.pr_employment_status = 'ACTIVE'
      JOIN pr_company_master c ON e.pr_company_id = c.pr_company_id
      WHERE 1=1
    `;
        const params: any[] = [];

        if (companyId) {
            query += ' AND e.pr_company_id = ?';
            params.push(companyId);
        }

        if (departmentId) {
            query += ' AND e.pr_department_id = ?';
            params.push(departmentId);
        }

        if (employeeId) {
            query += ' AND i.pr_employee_id = ?';
            params.push(employeeId);
        }

        if (financialYear) {
            query += ' AND i.pr_financial_year = ?';
            params.push(financialYear);
        }

        query += ' ORDER BY i.pr_financial_year DESC, e.pr_first_name';

        const [rows] = await pool.query<RowDataPacket[]>(query, params);
        const res = NextResponse.json({ success: true, data: rows });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error fetching ITD entries:', error);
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

// POST - Create or update ITD entry
export async function POST(request: NextRequest) {
    // 🛡️ RBAC Check
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
 
    const hasPermissionFlag = (await checkPermission(user.userId, 'ITD', 'create')) || (await checkPermission(user.userId, 'PAYROLL', 'create')) || (await checkPermission(user.userId, 'SALARY_STRUCTURE', 'create'));
    if (!hasPermissionFlag) {
        // Also check EDIT since POST handles both create and update
        const hasEditPermission = (await checkPermission(user.userId, 'ITD', 'edit')) || (await checkPermission(user.userId, 'PAYROLL', 'edit')) || (await checkPermission(user.userId, 'SALARY_STRUCTURE', 'edit'));
        if (!hasEditPermission) {
            return NextResponse.json({ message: 'Permission Denied: Cannot save tax declarations' }, { status: 403 });
        }
    }

    try {
        const body = await request.json();
        const {
            pr_employee_id,
            pr_financial_year,
            pr_regime = 'NEW',
            pr_80c_amount = 0,
            pr_80d_amount = 0,
            pr_hra_amount = 0,
            pr_lta_amount = 0,
            pr_other_deductions = 0
        } = body;

        const num80c = Number(pr_80c_amount) || 0;
        const num80d = Number(pr_80d_amount) || 0;
        const numHra = Number(pr_hra_amount) || 0;
        const numLta = Number(pr_lta_amount) || 0;
        const numOther = Number(pr_other_deductions) || 0;
        const totalAmount = Math.round((num80c + num80d + numHra + numLta + numOther) * 100) / 100;

        if (!pr_employee_id || !pr_financial_year) {
            return NextResponse.json(
                { success: false, message: 'Employee ID and financial year are required' },
                { status: 400 }
            );
        }

        // Check if entry exists for this employee and year
        const [existing] = await pool.query<RowDataPacket[]>(
            'SELECT * FROM pr_employee_itd WHERE pr_employee_id = ? AND pr_financial_year = ?',
            [pr_employee_id, pr_financial_year]
        );
        const [empRows] = await pool.query<RowDataPacket[]>(
            'SELECT id, pr_company_id FROM pr_employee_master WHERE pr_employee_id = ? OR id = ? LIMIT 1',
            [pr_employee_id, pr_employee_id]
        );
        const empCompanyId = empRows?.[0]?.pr_company_id ?? null;
        const empNumericId = empRows?.[0]?.id ?? (Number.isFinite(Number(pr_employee_id)) ? Number(pr_employee_id) : null);
        const actor = user?.username || user?.userId || 'SYSTEM';

        if (existing.length > 0) {
            // Update existing
            await pool.query(
                `UPDATE pr_employee_itd SET
          pr_regime = ?,
          pr_80c_amount = ?,
          pr_80d_amount = ?,
          pr_hra_amount = ?,
          pr_lta_amount = ?,
          pr_other_deductions = ?,
          pr_total_amount = ?
         WHERE pr_employee_id = ? AND pr_financial_year = ?`,
                [pr_regime, num80c, num80d, numHra, numLta, numOther, totalAmount, pr_employee_id, pr_financial_year]
            );

            await logActivity(
                empCompanyId,
                'ITD',
                'pr_employee_itd',
                existing[0].pr_itd_id,
                'UPDATE',
                existing[0],
                {
                    ...existing[0],
                    pr_regime,
                    pr_80c_amount: num80c,
                    pr_80d_amount: num80d,
                    pr_hra_amount: numHra,
                    pr_lta_amount: numLta,
                    pr_other_deductions: numOther,
                    pr_total_amount: totalAmount,
                },
                actor,
                empNumericId,
                'pr_employee_itd_activity_logs'
            );

            const res = NextResponse.json({
                success: true,
                message: 'ITD entry updated successfully'
            });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        } else {
            // Insert new
            const [result] = await pool.query<ResultSetHeader>(
                `INSERT INTO pr_employee_itd 
         (pr_employee_id, pr_financial_year, pr_regime, pr_80c_amount, pr_80d_amount, pr_hra_amount, pr_lta_amount, pr_other_deductions, pr_total_amount)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [pr_employee_id, pr_financial_year, pr_regime, num80c, num80d, numHra, numLta, numOther, totalAmount]
            );

            await logActivity(
                empCompanyId,
                'ITD',
                'pr_employee_itd',
                result.insertId,
                'INSERT',
                null,
                {
                    pr_itd_id: result.insertId,
                    pr_employee_id,
                    pr_financial_year,
                    pr_regime,
                    pr_80c_amount: num80c,
                    pr_80d_amount: num80d,
                    pr_hra_amount: numHra,
                    pr_lta_amount: numLta,
                    pr_other_deductions: numOther,
                    pr_total_amount: totalAmount,
                },
                actor,
                empNumericId,
                'pr_employee_itd_activity_logs'
            );

            const res = NextResponse.json({
                success: true,
                message: 'ITD entry created successfully',
                data: { pr_itd_id: result.insertId }
            });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }
    } catch (error: any) {
        console.error('Error saving ITD entry:', error);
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

// DELETE - Delete ITD entry
export async function DELETE(request: NextRequest) {
    // 🛡️ RBAC Check
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
 
    const hasPermissionFlag = (await checkPermission(user.userId, 'ITD', 'delete')) || (await checkPermission(user.userId, 'PAYROLL', 'delete')) || (await checkPermission(user.userId, 'SALARY_STRUCTURE', 'delete'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot delete tax declarations' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const itdId = searchParams.get('id');

        if (!itdId) {
            return NextResponse.json(
                { success: false, message: 'ITD ID is required' },
                { status: 400 }
            );
        }

        const [oldItdRows] = await pool.query<RowDataPacket[]>(
            'SELECT * FROM pr_employee_itd WHERE pr_itd_id = ? LIMIT 1',
            [itdId]
        );
        await pool.query('DELETE FROM pr_employee_itd WHERE pr_itd_id = ?', [itdId]);

        if (oldItdRows.length > 0) {
            const oldItd = oldItdRows[0];
            const [empRows] = await pool.query<RowDataPacket[]>(
                'SELECT id, pr_company_id FROM pr_employee_master WHERE pr_employee_id = ? OR id = ? LIMIT 1',
                [oldItd.pr_employee_id, oldItd.pr_employee_id]
            );
            await logActivity(
                empRows?.[0]?.pr_company_id ?? null,
                'ITD',
                'pr_employee_itd',
                itdId,
                'DELETE',
                oldItd,
                null,
                user?.username || user?.userId || 'SYSTEM',
                empRows?.[0]?.id ?? (Number.isFinite(Number(oldItd.pr_employee_id)) ? Number(oldItd.pr_employee_id) : null),
                'pr_employee_itd_activity_logs'
            );
        }

        const res = NextResponse.json({
            success: true,
            message: 'ITD entry deleted successfully'
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error deleting ITD entry:', error);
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
