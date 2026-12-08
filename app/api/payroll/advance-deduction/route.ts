import { NextResponse } from 'next/server';
import pool from '@/lib/db';
import { verifyAuth, checkPermission } from '../../utils/auth';
import { validateCalendarDate } from '@/lib/validations';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';
import { logActivity } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = (await checkPermission(user.userId, 'ADVANCE_DEDUCTION', 'view')) || (await checkPermission(user.userId, 'PAYROLL', 'view'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied' }, { status: 403 });
    }

    try {
        const connection = await pool.getConnection();

        let baseCondition = '1=1';
        let params: any[] = [];
        if (user.role === 'DEPT_USER' || user.role === 'DEPARTMENT HEAD' || user.role === 'Department Head') {
            if (!user.departmentId) {
                baseCondition += ' AND 1 = 0';
            } else {
                baseCondition += ' AND e.pr_department_id = ?';
                params.push(user.departmentId);
            }
        }

        const paymentsQuery = `
            SELECT ap.*, e.pr_first_name, e.pr_middle_name, e.pr_last_name, e.pr_department_id, d.pr_department_name, e.pr_employee_id AS pr_manual_employee_id
            FROM pr_advance_payments ap
            JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('ap', 'e', { preference: 'pk_first' })}
            LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
            WHERE ${baseCondition}
            ORDER BY ap.pr_created_at DESC
        `;

        const deductionsQuery = `
            SELECT ad.*, e.pr_first_name, e.pr_middle_name, e.pr_last_name, e.pr_department_id, d.pr_department_name, e.pr_employee_id AS pr_manual_employee_id
            FROM pr_advance_deductions ad
            JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('ad', 'e', { preference: 'pk_first' })}
            LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
            WHERE ${baseCondition}
            ORDER BY ad.pr_created_at DESC
        `;

        const [payments] = await connection.query(paymentsQuery, params);
        const [deductions] = await connection.query(deductionsQuery, params);
        connection.release();

        const res = NextResponse.json({ success: true, data: { payments, deductions } });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        return res;
    } catch (error: any) {
        console.error('Fetch advance/deductions error:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    }
}

export async function POST(req: Request) {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = (await checkPermission(user.userId, 'ADVANCE_DEDUCTION', 'create')) || (await checkPermission(user.userId, 'PAYROLL', 'create'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot add advances' }, { status: 403 });
    }

    const connection = await pool.getConnection();
    try {
        const body = await req.json();
        const { pr_company_id, pr_employee_id, type, pr_amount, pr_description, pr_advance_type, pr_no_of_deductions } = body;

        if (!pr_company_id || !pr_employee_id || !type || !pr_amount) {
            return NextResponse.json({ success: false, message: 'Missing required fields' }, { status: 400 });
        }

        const safeDate = (d: string) => {
            if (!d || !d.includes('T')) return d;
            const dateObj = new Date(d);
            const istOffset = 5.5 * 60 * 60 * 1000;
            return new Date(dateObj.getTime() + istOffset).toISOString().split('T')[0];
        };

        if (type === 'PAYMENT') {
            const { pr_date_given } = body;
            if (!pr_date_given) return NextResponse.json({ success: false, message: 'Missing date given' }, { status: 400 });
            
            const dateGivenFormatted = safeDate(pr_date_given);
            const dateCheck = validateCalendarDate(dateGivenFormatted, 'Date Given');
            if (!dateCheck.isValid) {
                connection.release();
                return NextResponse.json({ success: false, message: dateCheck.message }, { status: 400 });
            }

            const [result]: any = await connection.query(`
                INSERT INTO pr_advance_payments (pr_company_id, pr_employee_id, pr_amount, pr_advance_type, pr_date_given, pr_description, pr_created_by, pr_no_of_deductions)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `, [pr_company_id, pr_employee_id, pr_amount, pr_advance_type, dateGivenFormatted, pr_description, user.username, pr_no_of_deductions || null]);

            const [newPayRows]: any = await connection.query('SELECT * FROM pr_advance_payments WHERE pr_advance_id = ? LIMIT 1', [result.insertId]).catch(() => [[]]);
            connection.release();

            await logActivity(
                pr_company_id ? Number(pr_company_id) : null,
                'Advance Payment',
                'pr_advance_payments',
                result.insertId,
                'INSERT',
                null,
                newPayRows?.[0] || { pr_advance_id: result.insertId, pr_company_id, pr_employee_id, pr_amount, pr_advance_type, pr_date_given: dateGivenFormatted, pr_description, pr_no_of_deductions: pr_no_of_deductions || null },
                user?.userId ? String(user.userId) : (user.username || 'SYSTEM'),
                pr_employee_id ? Number(pr_employee_id) : null,
                'pr_advance_payments_activity_logs'
            );

            return NextResponse.json({ success: true, message: 'Advance Payment recorded', id: result.insertId });

        } else if (type === 'DEDUCTION') {
            const { pr_date } = body;
            if (!pr_date) return NextResponse.json({ success: false, message: 'Missing date' }, { status: 400 });

            const dateFormatted = safeDate(pr_date);
            const dateCheck = validateCalendarDate(dateFormatted, 'Deduction Date');
            if (!dateCheck.isValid) {
                connection.release();
                return NextResponse.json({ success: false, message: dateCheck.message }, { status: 400 });
            }

            const advDateCheck = await validateDeductionDateAgainstAdvance(
                connection,
                pr_employee_id,
                pr_advance_type,
                dateFormatted
            );
            if (!advDateCheck.isValid) {
                connection.release();
                return NextResponse.json({ success: false, message: advDateCheck.message }, { status: 400 });
            }

            const balanceCheck = await validateDeductionNotExceedingBalance(
                connection,
                pr_employee_id,
                pr_advance_type,
                pr_amount
            );
            if (!balanceCheck.isValid) {
                connection.release();
                return NextResponse.json({ success: false, message: balanceCheck.message }, { status: 400 });
            }

            const [result]: any = await connection.query(`
                INSERT INTO pr_advance_deductions (pr_company_id, pr_employee_id, pr_amount, pr_advance_type, pr_from_date, pr_to_date, pr_description, pr_created_by, pr_no_of_deductions)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            `, [pr_company_id, pr_employee_id, pr_amount, pr_advance_type, dateFormatted, dateFormatted, pr_description, user.username, pr_no_of_deductions || null]);

            const [newDedRows]: any = await connection.query('SELECT * FROM pr_advance_deductions WHERE pr_deduction_id = ? LIMIT 1', [result.insertId]).catch(() => [[]]);
            connection.release();

            await logActivity(
                pr_company_id ? Number(pr_company_id) : null,
                'Advance Deduction',
                'pr_advance_deductions',
                result.insertId,
                'INSERT',
                null,
                newDedRows?.[0] || { pr_deduction_id: result.insertId, pr_company_id, pr_employee_id, pr_amount, pr_advance_type, pr_from_date: dateFormatted, pr_to_date: dateFormatted, pr_description, pr_no_of_deductions: pr_no_of_deductions || null },
                user?.userId ? String(user.userId) : (user.username || 'SYSTEM'),
                pr_employee_id ? Number(pr_employee_id) : null,
                'pr_advance_deductions_activity_logs'
            );

            return NextResponse.json({ success: true, message: 'Deduction recorded', id: result.insertId });
        } else {
            connection.release();
            return NextResponse.json({ success: false, message: 'Invalid type' }, { status: 400 });
        }
    } catch (error: any) {
        connection.release();
        console.error('Record advance/deduction error:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    }
}

async function validateDeductionDateAgainstAdvance(
    connection: any,
    employeeId: number | string,
    advanceType: string | undefined | null,
    deductionDateFormatted: string
): Promise<{ isValid: boolean; message?: string }> {
    if (advanceType === 'Mess Fees' || advanceType === 'MessFees') {
        return { isValid: true };
    }

    const isMultiple = advanceType === 'Old' || advanceType === 'Multiple Recovery';
    const typeCondition = isMultiple
        ? `pr_advance_type IN ('Old', 'Multiple Recovery')`
        : `(pr_advance_type IN ('Newly', 'Single Recovery') OR pr_advance_type IS NULL OR pr_advance_type = '')`;

    const [rows]: any = await connection.query(
        `SELECT DATE_FORMAT(MIN(DATE(pr_date_given)), '%Y-%m-%d') AS min_date
         FROM pr_advance_payments
         WHERE pr_employee_id = ? AND ${typeCondition}`,
        [employeeId]
    );

    const minDate = rows?.[0]?.min_date ? String(rows[0].min_date).slice(0, 10) : '';
    if (minDate && deductionDateFormatted < minDate) {
        const [y, m, d] = minDate.split('-');
        return {
            isValid: false,
            message: `Deduction date cannot be earlier than the advance given date (${d}-${m}-${y}).`
        };
    }

    return { isValid: true };
}

async function validateDeductionNotExceedingBalance(
    connection: any,
    employeeId: number | string,
    advanceType: string | undefined | null,
    deductionAmount: number | string,
    excludeDeductionId?: number | string | null
): Promise<{ isValid: boolean; message?: string }> {
    if (advanceType === 'Mess Fees' || advanceType === 'MessFees') {
        return { isValid: true };
    }

    const amt = Number(deductionAmount) || 0;
    if (amt <= 0) return { isValid: true };

    const isMultiple = advanceType === 'Old' || advanceType === 'Multiple Recovery';
    const typeCondition = isMultiple
        ? `pr_advance_type IN ('Old', 'Multiple Recovery')`
        : `(pr_advance_type IN ('Newly', 'Single Recovery') OR pr_advance_type IS NULL OR pr_advance_type = '')`;

    const [payRows]: any = await connection.query(
        `SELECT COALESCE(SUM(pr_amount), 0) AS total_given
         FROM pr_advance_payments
         WHERE pr_employee_id = ? AND ${typeCondition}`,
        [employeeId]
    );

    const dedParams: any[] = [employeeId];
    let excludeClause = '';
    if (excludeDeductionId) {
        excludeClause = ' AND pr_deduction_id != ?';
        dedParams.push(excludeDeductionId);
    }

    const [dedRows]: any = await connection.query(
        `SELECT COALESCE(SUM(pr_amount), 0) AS total_recovered
         FROM pr_advance_deductions
         WHERE pr_employee_id = ? AND ${typeCondition}${excludeClause}`,
        dedParams
    );

    const totalGiven = Number(payRows?.[0]?.total_given || 0);
    const totalRecovered = Number(dedRows?.[0]?.total_recovered || 0);
    const availableBalance = Math.max(0, totalGiven - totalRecovered);

    if (amt > availableBalance + 0.01) {
        return {
            isValid: false,
            message: `Deduction amount (₹${amt.toFixed(2)}) exceeds pending balance (₹${availableBalance.toFixed(2)}).`
        };
    }

    return { isValid: true };
}

async function hasPaymentRecoveryStarted(connection: any, paymentRow: any): Promise<boolean> {
    if (!paymentRow) return false;
    const isMultiple = paymentRow.pr_advance_type === 'Old' || paymentRow.pr_advance_type === 'Multiple Recovery';
    const typeCondition = isMultiple
        ? `pr_advance_type IN ('Old', 'Multiple Recovery')`
        : `(pr_advance_type IN ('Newly', 'Single Recovery') OR pr_advance_type IS NULL OR pr_advance_type = '')`;

    const [rows]: any = await connection.query(
        `SELECT COUNT(*) AS cnt
         FROM pr_advance_deductions
         WHERE pr_employee_id = ?
           AND ${typeCondition}
           AND COALESCE(pr_amount, 0) > 0
           AND (? IS NULL OR DATE(pr_from_date) >= DATE(?))`,
        [paymentRow.pr_employee_id, paymentRow.pr_date_given || null, paymentRow.pr_date_given || null]
    );
    return Number(rows?.[0]?.cnt || 0) > 0;
}

export async function DELETE(req: Request) {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = (await checkPermission(user.userId, 'ADVANCE_DEDUCTION', 'delete')) || (await checkPermission(user.userId, 'PAYROLL', 'delete'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot delete advances' }, { status: 403 });
    }

    const connection = await pool.getConnection();
    try {
        const url = new URL(req.url);
        const id = url.searchParams.get('id');
        const type = url.searchParams.get('type');

        if (!id || !type) {
            connection.release();
            return NextResponse.json({ success: false, message: 'Missing ID or type' }, { status: 400 });
        }

        if (type === 'PAYMENT') {
            const [oldRows]: any = await connection.query('SELECT * FROM pr_advance_payments WHERE pr_advance_id = ?', [id]);
            if (oldRows && oldRows.length > 0 && (await hasPaymentRecoveryStarted(connection, oldRows[0]))) {
                connection.release();
                return NextResponse.json(
                    { success: false, message: 'Cannot delete: Recovery already started for this advance.' },
                    { status: 409 }
                );
            }
            await connection.query('DELETE FROM pr_advance_payments WHERE pr_advance_id = ?', [id]);
            connection.release();
            if (oldRows && oldRows.length > 0) {
                await logActivity(
                    Number(oldRows[0].pr_company_id),
                    'Advance & Deduction',
                    'pr_advance_payments',
                    id,
                    'DELETE',
                    oldRows[0],
                    null,
                    user?.userId ? String(user.userId) : user.username,
                    oldRows[0].pr_employee_id ? Number(oldRows[0].pr_employee_id) : null,
                    'pr_advance_payments_activity_logs'
                );
            }
            return NextResponse.json({ success: true, message: 'Record deleted successfully' });
        } else if (type === 'DEDUCTION') {
            const [oldRows]: any = await connection.query('SELECT * FROM pr_advance_deductions WHERE pr_deduction_id = ?', [id]);
            await connection.query('DELETE FROM pr_advance_deductions WHERE pr_deduction_id = ?', [id]);
            connection.release();
            if (oldRows && oldRows.length > 0) {
                await logActivity(
                    Number(oldRows[0].pr_company_id),
                    'Advance & Deduction',
                    'pr_advance_deductions',
                    id,
                    'DELETE',
                    oldRows[0],
                    null,
                    user?.userId ? String(user.userId) : user.username,
                    oldRows[0].pr_employee_id ? Number(oldRows[0].pr_employee_id) : null,
                    'pr_advance_deductions_activity_logs'
                );
            }
            return NextResponse.json({ success: true, message: 'Record deleted successfully' });
        } else {
            connection.release();
            return NextResponse.json({ success: false, message: 'Invalid type' }, { status: 400 });
        }
    } catch (error: any) {
        connection.release();
        console.error('Delete advance/deduction error:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    }
}

export async function PUT(req: Request) {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = (await checkPermission(user.userId, 'ADVANCE_DEDUCTION', 'edit')) || (await checkPermission(user.userId, 'PAYROLL', 'edit'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot edit advances' }, { status: 403 });
    }

    const connection = await pool.getConnection();
    try {
        const body = await req.json();
        const { id, type, pr_employee_id, pr_amount, pr_advance_type, pr_description, pr_no_of_deductions } = body;

        if (!id || !type || !pr_employee_id || !pr_amount) {
            return NextResponse.json({ success: false, message: 'Missing required fields' }, { status: 400 });
        }

        const safeDate = (d: string) => {
            if (!d || !d.includes('T')) return d;
            const dateObj = new Date(d);
            const istOffset = 5.5 * 60 * 60 * 1000;
            return new Date(dateObj.getTime() + istOffset).toISOString().split('T')[0];
        };

        if (type === 'PAYMENT') {
            const { pr_date_given } = body;
            if (!pr_date_given) return NextResponse.json({ success: false, message: 'Missing date given' }, { status: 400 });
            
            const dateGivenFormatted = safeDate(pr_date_given);
            const dateCheck = validateCalendarDate(dateGivenFormatted, 'Date Given');
            if (!dateCheck.isValid) {
                connection.release();
                return NextResponse.json({ success: false, message: dateCheck.message }, { status: 400 });
            }

            const [oldRows]: any = await connection.query('SELECT * FROM pr_advance_payments WHERE pr_advance_id = ?', [id]);
            if (oldRows && oldRows.length > 0 && (await hasPaymentRecoveryStarted(connection, oldRows[0]))) {
                connection.release();
                return NextResponse.json(
                    { success: false, message: 'Cannot edit: Recovery already started for this advance.' },
                    { status: 409 }
                );
            }
            await connection.query(`
                UPDATE pr_advance_payments 
                SET pr_employee_id=?, pr_amount=?, pr_advance_type=?, pr_date_given=?, pr_description=?, pr_no_of_deductions=?
                WHERE pr_advance_id=?
            `, [pr_employee_id, pr_amount, pr_advance_type, dateGivenFormatted, pr_description, pr_no_of_deductions || null, id]);

            const [newRows]: any = await connection.query('SELECT * FROM pr_advance_payments WHERE pr_advance_id = ?', [id]);
            connection.release();

            if (oldRows && oldRows.length > 0) {
                await logActivity(
                    Number(oldRows[0].pr_company_id),
                    'Advance & Deduction',
                    'pr_advance_payments',
                    id,
                    'UPDATE',
                    oldRows[0],
                    newRows[0] || null,
                    user?.userId ? String(user.userId) : user.username,
                    Number(pr_employee_id),
                    'pr_advance_payments_activity_logs'
                );
            }
            return NextResponse.json({ success: true, message: 'Advance Payment updated' });

        } else if (type === 'DEDUCTION') {
            const { pr_date } = body;
            if (!pr_date) return NextResponse.json({ success: false, message: 'Missing date' }, { status: 400 });

            const dateFormatted = safeDate(pr_date);
            const dateCheck = validateCalendarDate(dateFormatted, 'Deduction Date');
            if (!dateCheck.isValid) {
                connection.release();
                return NextResponse.json({ success: false, message: dateCheck.message }, { status: 400 });
            }

            const advDateCheck = await validateDeductionDateAgainstAdvance(
                connection,
                pr_employee_id,
                pr_advance_type,
                dateFormatted
            );
            if (!advDateCheck.isValid) {
                connection.release();
                return NextResponse.json({ success: false, message: advDateCheck.message }, { status: 400 });
            }

            const balanceCheck = await validateDeductionNotExceedingBalance(
                connection,
                pr_employee_id,
                pr_advance_type,
                pr_amount,
                id
            );
            if (!balanceCheck.isValid) {
                connection.release();
                return NextResponse.json({ success: false, message: balanceCheck.message }, { status: 400 });
            }

            const [oldRows]: any = await connection.query('SELECT * FROM pr_advance_deductions WHERE pr_deduction_id = ?', [id]);
            await connection.query(`
                UPDATE pr_advance_deductions 
                SET pr_employee_id=?, pr_amount=?, pr_advance_type=?, pr_from_date=?, pr_to_date=?, pr_description=?, pr_no_of_deductions=?
                WHERE pr_deduction_id=?
            `, [pr_employee_id, pr_amount, pr_advance_type, dateFormatted, dateFormatted, pr_description, pr_no_of_deductions || null, id]);

            const [newRows]: any = await connection.query('SELECT * FROM pr_advance_deductions WHERE pr_deduction_id = ?', [id]);
            connection.release();

            if (oldRows && oldRows.length > 0) {
                await logActivity(
                    Number(oldRows[0].pr_company_id),
                    'Advance & Deduction',
                    'pr_advance_deductions',
                    id,
                    'UPDATE',
                    oldRows[0],
                    newRows[0] || null,
                    user?.userId ? String(user.userId) : user.username,
                    Number(pr_employee_id),
                    'pr_advance_deductions_activity_logs'
                );
            }
            return NextResponse.json({ success: true, message: 'Deduction updated' });
        } else {
            connection.release();
            return NextResponse.json({ success: false, message: 'Invalid type' }, { status: 400 });
        }
    } catch (error: any) {
        connection.release();
        console.error('Update advance/deduction error:', error);
        return NextResponse.json({ success: false, message: error.message }, { status: 500 });
    }
}
