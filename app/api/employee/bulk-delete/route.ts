import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket } from '@/lib/db';
import { verifyAuth, checkPermission } from '@/app/api/utils/auth';
import { logActivity, resolveChangedByName } from '@/lib/activity-logger';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const { authenticated, user } = verifyAuth(request);
  if (!authenticated || !user) {
    return NextResponse.json({ success: false, message: 'Unauthenticated' }, { status: 401 });
  }

  const isAllowed = await checkPermission(user.userId, 'EMPLOYEE', 'delete');
  if (!isAllowed) {
    return NextResponse.json(
      { success: false, message: 'Action denied: You do not have permission to delete employee records.' },
      { status: 403 }
    );
  }

  let body: any = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, message: 'Invalid request body' }, { status: 400 });
  }

  const rawIds = Array.isArray(body?.ids) ? body.ids : [];
  const uniqueIds = Array.from(
    new Set(
      rawIds
        .map((v: any) => Number(v))
        .filter((n: number) => Number.isFinite(n) && n > 0)
    )
  ) as number[];

  if (uniqueIds.length === 0) {
    return NextResponse.json({ success: false, message: 'No valid employee IDs provided' }, { status: 400 });
  }

  const connection = await pool.getConnection();
  const deleteActorName = (await resolveChangedByName(user.username || user.userId)) || 'SYSTEM';

  const safeQuery = async (sql: string, params: any[] = []) => {
    try {
      return await connection.query(sql, params);
    } catch (err: any) {
      if (err.code === 'ER_NO_SUCH_TABLE' || err.errno === 1146) {
        return [[] as any, [] as any];
      }
      throw err;
    }
  };

  const deletedIds: number[] = [];
  const failedIds: number[] = [];

  try {
    for (const empId of uniqueIds) {
      try {
        await connection.beginTransaction();
        await connection.query('SET FOREIGN_KEY_CHECKS = 0');

        const [empDetails] = await connection.query<RowDataPacket[]>(
          'SELECT * FROM pr_employee_master WHERE id = ? OR pr_employee_id = ? LIMIT 1',
          [empId, empId]
        );

        if (!empDetails || empDetails.length === 0) {
          await connection.query('SET FOREIGN_KEY_CHECKS = 1');
          await connection.rollback();
          failedIds.push(empId);
          continue;
        }

        const emp = empDetails[0];
        const primaryId = emp.id;
        const oldPrEmployeeId = emp.pr_employee_id || primaryId;
        const empCompanyId = emp.pr_company_id ?? null;

        let oldOtRules: any[] = [];
        try {
          const [otRows]: any = await connection.query(
            'SELECT * FROM pr_overtime_rules WHERE pr_employee_id = ? AND pr_attendance_id IS NULL',
            [oldPrEmployeeId]
          );
          oldOtRules = otRows || [];
        } catch (err: any) {
          if (err.code !== 'ER_NO_SUCH_TABLE' && err.errno !== 1146) throw err;
        }

        await safeQuery('DELETE FROM pr_users WHERE pr_employee_id = ?', [oldPrEmployeeId]);
        await safeQuery('DELETE FROM pr_overtime_rules WHERE pr_employee_id = ?', [oldPrEmployeeId]);
        await safeQuery('DELETE FROM pr_leave_allocation WHERE pr_employee_id = ?', [oldPrEmployeeId]);
        await safeQuery('DELETE FROM pr_incentive WHERE pr_employee_id = ?', [oldPrEmployeeId]);

        const [oldTripRows]: any = await safeQuery('SELECT * FROM pr_trip_master WHERE pr_driver_employee_id = ?', [oldPrEmployeeId]);
        await safeQuery('DELETE FROM pr_trip_master WHERE pr_driver_employee_id = ?', [oldPrEmployeeId]);
        await safeQuery('DELETE FROM biometric_logs WHERE employee_id = ?', [oldPrEmployeeId]);

        const [oldAddrRows]: any = await safeQuery('SELECT * FROM pr_employee_address WHERE pr_employee_id = ?', [oldPrEmployeeId]);
        const [oldQualRows]: any = await safeQuery('SELECT * FROM pr_employee_qualification WHERE pr_employee_id = ?', [oldPrEmployeeId]);
        const [oldExpRows]: any = await safeQuery('SELECT * FROM pr_employee_experience WHERE pr_employee_id = ?', [oldPrEmployeeId]);
        const [oldDocRows]: any = await safeQuery('SELECT * FROM pr_employee_documents WHERE pr_employee_id = ?', [oldPrEmployeeId]);

        await safeQuery('DELETE FROM pr_employee_address WHERE pr_employee_id = ?', [oldPrEmployeeId]);
        await safeQuery('DELETE FROM pr_employee_qualification WHERE pr_employee_id = ?', [oldPrEmployeeId]);
        await safeQuery('DELETE FROM pr_employee_experience WHERE pr_employee_id = ?', [oldPrEmployeeId]);
        await safeQuery('DELETE FROM pr_employee_documents WHERE pr_employee_id = ?', [oldPrEmployeeId]);

        let oldBankData: any = null;
        try {
          const [bankRows]: any = await connection.query<RowDataPacket[]>(
            'SELECT * FROM pr_employee_bank_details WHERE pr_employee_id = ? LIMIT 1',
            [oldPrEmployeeId]
          );
          oldBankData = bankRows?.[0] ?? null;
        } catch (err: any) {
          if (err.code !== 'ER_NO_SUCH_TABLE' && err.errno !== 1146) throw err;
        }
        await safeQuery('DELETE FROM pr_employee_bank_details WHERE pr_employee_id = ?', [oldPrEmployeeId]);

        await safeQuery('DELETE FROM pr_employee_leave_entitlement WHERE pr_employee_id = ?', [oldPrEmployeeId]);
        await safeQuery('DELETE FROM pr_employee_itd WHERE pr_employee_id = ?', [oldPrEmployeeId]);
        await safeQuery('DELETE FROM pr_permission_entry WHERE pr_employee_id = ?', [oldPrEmployeeId]);
        await safeQuery('DELETE FROM pr_leave_request WHERE pr_employee_id = ?', [oldPrEmployeeId]);
        await safeQuery('DELETE FROM pr_attendance WHERE pr_employee_id = ?', [oldPrEmployeeId]);
        await safeQuery('DELETE FROM pr_payroll WHERE pr_employee_id = ?', [oldPrEmployeeId]);
        await safeQuery('DELETE FROM pr_salary_structure WHERE pr_employee_id = ?', [oldPrEmployeeId]);
        await safeQuery('DELETE FROM pr_shift_assignment WHERE pr_employee_id = ?', [oldPrEmployeeId]);
        await safeQuery(
          'DELETE FROM pr_employee_transfer_history WHERE pr_employee_id = ? OR pr_employee_id = ?',
          [primaryId, oldPrEmployeeId]
        );

        await connection.query(
          'DELETE FROM pr_employee_master WHERE id = ? OR pr_employee_id = ?',
          [primaryId, oldPrEmployeeId]
        );

        await connection.query('SET FOREIGN_KEY_CHECKS = 1');
        await connection.commit();
        deletedIds.push(empId);

        // Activity logs (non-blocking)
        try {
          await logActivity(empCompanyId, 'Employee Master', 'pr_employee_master', primaryId, 'DELETE', emp, null, deleteActorName, oldPrEmployeeId, 'pr_employee_master_activity_logs');
          for (const rule of oldOtRules) {
            await logActivity(empCompanyId, 'Employee Master', 'pr_overtime_rules', rule.pr_ot_rule_id, 'DELETE', rule, null, deleteActorName, oldPrEmployeeId, 'pr_overtime_rules_activity_logs');
          }
          if (oldBankData) {
            await logActivity(empCompanyId, 'Employee Master', 'pr_employee_bank_details', oldBankData.pr_bank_detail_id || oldPrEmployeeId, 'DELETE', oldBankData, null, deleteActorName, oldPrEmployeeId, 'pr_employee_bank_details_activity_logs');
          }
          for (const trip of oldTripRows || []) {
            await logActivity(empCompanyId, 'Driver Trips', 'pr_trip_master', trip.pr_trip_id, 'DELETE', trip, null, deleteActorName, oldPrEmployeeId, 'pr_trip_master_activity_logs');
          }
          for (const addr of oldAddrRows || []) {
            await logActivity(empCompanyId, 'Employee Master', 'pr_employee_address', addr.pr_address_id, 'DELETE', addr, null, deleteActorName, oldPrEmployeeId, 'pr_employee_address_activity_logs');
          }
          for (const qual of oldQualRows || []) {
            await logActivity(empCompanyId, 'Employee Master', 'pr_employee_qualification', qual.pr_qualification_id, 'DELETE', qual, null, deleteActorName, oldPrEmployeeId, 'pr_employee_qualification_activity_logs');
          }
          for (const exp of oldExpRows || []) {
            await logActivity(empCompanyId, 'Employee Master', 'pr_employee_experience', exp.pr_experience_id, 'DELETE', exp, null, deleteActorName, oldPrEmployeeId, 'pr_employee_experience_activity_logs');
          }
          for (const doc of oldDocRows || []) {
            await logActivity(empCompanyId, 'Employee Master', 'pr_employee_documents', doc.pr_document_id, 'DELETE', doc, null, deleteActorName, oldPrEmployeeId, 'pr_employee_documents_activity_logs');
          }
        } catch (logErr) {
          console.error('[Bulk Delete Employee] Activity log warning:', logErr);
        }
      } catch (empErr) {
        try {
          await connection.query('SET FOREIGN_KEY_CHECKS = 1');
          await connection.rollback();
        } catch {}
        console.error(`[Bulk Delete Employee] Failed for ID ${empId}:`, empErr);
        failedIds.push(empId);
      }
    }

    return NextResponse.json({
      success: deletedIds.length > 0,
      deletedCount: deletedIds.length,
      deletedIds,
      failedIds,
      message: `Deleted ${deletedIds.length} employee(s)${failedIds.length > 0 ? ` (${failedIds.length} failed)` : ''}.`
    });
  } finally {
    connection.release();
  }
}
