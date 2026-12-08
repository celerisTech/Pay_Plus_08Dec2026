import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket } from '@/lib/db';
import { verifyAuth, checkPermission } from '../../utils/auth';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';
import {
  resolveEffectiveOvertimeRuleForDate,
  evaluateDailyAttendanceOvertime,
  findShiftForDate,
  OvertimeRuleRecord,
} from '@/lib/centralized-ot-calculator';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  // 🛡️ RBAC Check
  const { authenticated, user } = verifyAuth(req);
  if (!authenticated) {
    return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
  }

  const hasPermissionFlag = (await checkPermission(user.userId, 'ATTENDANCE', 'view')) ||
    (await checkPermission(user.userId, 'ATTENDANCE_RECORDS', 'view'));
  if (!hasPermissionFlag) {
    return NextResponse.json({ message: 'Permission Denied: Cannot view attendance data' }, { status: 403 });
  }

  try {
    const { searchParams } = new URL(req.url);
    const companyId = searchParams.get('companyId');
    const employeeId = searchParams.get('employeeId');
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');
    const departmentId = searchParams.get('departmentId');
    const subdepartmentId = searchParams.get('subdepartmentId');

    if (!companyId || !startDate || !endDate) {
      return NextResponse.json(
        { message: 'Missing required parameters: companyId, startDate, endDate' },
        { status: 400 }
      );
    }

    // 1. Fetch Company Info
    const [companyRows] = await pool.query<RowDataPacket[]>(
      `SELECT pr_company_name, pr_address_line1, pr_address_line2, pr_city, pr_state, pr_pincode, pr_auto_sunday_week_off, pr_logo_url 
       FROM pr_company_master WHERE pr_company_id = ?`,
      [parseInt(companyId)]
    );
    const company = companyRows[0] || null;

    // 2. Fetch Employees matching filters
    let empQuery = `
      SELECT 
        e.id, 
        e.pr_employee_id, 
        e.pr_employee_code, 
        e.pr_first_name, 
        e.pr_middle_name,
        e.pr_last_name,
        e.pr_department_id,
        e.pr_date_of_joining,
        COALESCE(e.pr_ot_applicable, 'NO') as pr_ot_applicable,
        d.pr_department_name
    FROM pr_employee_master e
    LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
    WHERE e.pr_company_id = ? 
      AND e.pr_is_active = 1 
      AND e.pr_employment_status = 'ACTIVE' 
      AND e.pr_employee_type != 'DRIVER'
    `;
    const empParams: any[] = [parseInt(companyId)];

    if (employeeId) {
      empQuery += ` AND e.id = ?`;
      empParams.push(parseInt(employeeId));
    }
    if (departmentId) {
      empQuery += ` AND e.pr_department_id = ?`;
      empParams.push(parseInt(departmentId));
    }
    if (subdepartmentId) {
      empQuery += ` AND e.pr_subcategory_id = ?`;
      empParams.push(parseInt(subdepartmentId));
    }

    empQuery += ` ORDER BY e.pr_employee_code ASC`;
    const [employees] = await pool.query<RowDataPacket[]>(empQuery, empParams);

    if (employees.length === 0) {
      return NextResponse.json({
        success: true,
        company,
        employees: [],
        attendance: [],
        entitlements: [],
        allocations: [],
        permissions: [],
        holidays: []
      });
    }

    const employeeIds = employees.map(emp => emp.id);
    const businessIds = employees.map(emp => emp.pr_employee_id);
    const lookupAttIds = Array.from(
      new Set([...employeeIds, ...businessIds].filter(v => v !== null && v !== undefined && v !== ''))
    );

    // 3. Fetch Attendance Records for selected employees in range
    const [rawAttendanceRecords] = await pool.query<RowDataPacket[]>(
      `
        SELECT 
          a.pr_attendance_id,
          a.pr_employee_id,
          a.pr_company_id,
          e.id as employee_db_id,
          e.pr_employee_id as emp_business_id,
          DATE_FORMAT(a.pr_attendance_date, "%Y-%m-%d") as date,
          a.pr_check_in as checkIn,
          a.pr_check_out as checkOut,
          a.pr_work_hours as workHours,
          COALESCE(
            NULLIF(comp.pr_full_day_hours, 0),
            NULLIF(a.pr_full_day_hours, 0),
            8
          ) as pr_full_day_hours,
          COALESCE(e.pr_ot_applicable, 'NO') as emp_ot_applicable,
          DATE_FORMAT(e.pr_ot_date, '%Y-%m-%d') as emp_ot_date,
          COALESCE(a.pr_overtime_hours, 0) as pr_overtime_hours,
          COALESCE(a.pr_overtime_hours, 0) as otHours,
          a.pr_status as status,
          a.pr_attendance_detail as attendanceDetail,
          a.pr_punch_records as punchRecords,
          a.pr_is_late,
          a.pr_is_early_exit,
          a.pr_permission_usage_count,
          a.pr_late_occurrence_count,
          a.pr_early_exit_occurrence_count,
          COALESCE(a.pr_penalty_days, 0) as pr_penalty_days
        FROM pr_attendance a
        LEFT JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('a', 'e', { preference: 'business_first' })}
        LEFT JOIN pr_company_master comp ON a.pr_company_id = comp.pr_company_id
        WHERE a.pr_company_id = ? 
          AND a.pr_attendance_date >= ? 
          AND a.pr_attendance_date <= ?
          AND a.pr_employee_id IN (?)
      `,
      [parseInt(companyId), startDate, endDate, lookupAttIds]
    );

    // 3b. Resolve date-aware OT rules & shift assignments so PDF OT matches Attendance and Payroll 100%
    const [otRuleRows] = await pool.query<RowDataPacket[]>(
      `SELECT *,
              DATE_FORMAT(pr_ot_date, '%Y-%m-%d') as pr_ot_date_str,
              DATE_FORMAT(pr_created_at, '%Y-%m-%d') as pr_created_at_str
       FROM pr_overtime_rules
       WHERE pr_attendance_id IS NULL
         AND (pr_company_id = ? OR pr_company_id IS NULL)
         AND (pr_employee_id IN (?) OR pr_employee_id IS NULL)
       ORDER BY CASE WHEN pr_employee_id IS NOT NULL THEN 0 ELSE 1 END ASC, CASE WHEN pr_ot_date IS NOT NULL THEN 0 ELSE 1 END ASC, COALESCE(DATE(pr_ot_date), DATE(pr_created_at)) DESC, pr_ot_rule_id DESC`,
      [parseInt(companyId), lookupAttIds]
    );

    const [salRateRows] = await pool.query<RowDataPacket[]>(
      `SELECT pr_employee_id, pr_ot_rate_per_hour
       FROM pr_salary_structure
       WHERE pr_company_id = ? AND pr_ot_rate_per_hour > 0 AND pr_employee_id IN (?)
         AND pr_is_active = 1
         AND (pr_ot_applicable IS NULL OR UPPER(pr_ot_applicable) = 'YES')
      ORDER BY pr_effective_from DESC, pr_salary_structure_id DESC`,
      
    );

    let shiftRows: RowDataPacket[] = [];
    const shiftSql = `
      SELECT sa.pr_employee_id, sa.pr_from_date, sa.pr_to_date,
             s.pr_shift_id, s.pr_start_time, s.pr_end_time,
             s.pr_grace_in_minutes, s.pr_grace_out_minutes,
             s.pr_break_minutes, s.pr_is_night_shift,
             s.pr_is_saturday_short_day, s.pr_short_days,
             s.pr_saturday_start_time, s.pr_saturday_end_time,
             s.pr_saturday_grace_out_minutes, s.pr_saturday_full_day_hours
      FROM pr_shift_assignment sa
      JOIN pr_shift_master s ON sa.pr_shift_id = s.pr_shift_id AND s.pr_is_active = 1
      WHERE sa.pr_is_active = 1
        AND sa.pr_from_date <= ? AND sa.pr_to_date >= ?
        AND sa.pr_employee_id IN (?)
      ORDER BY sa.pr_from_date DESC`;
    try {
      const [res] = await pool.query<RowDataPacket[]>(shiftSql, [endDate, startDate, lookupAttIds]);
      shiftRows = res;
    } catch (err: any) {
      if (err?.code === 'ER_BAD_FIELD_ERROR' || err?.errno === 1054) {
        const fallbackShiftSql = shiftSql
          .replace('s.pr_short_days,', '')
          .replace('s.pr_saturday_grace_out_minutes,', '')
          .replace('s.pr_saturday_full_day_hours', 'NULL as pr_saturday_full_day_hours');
        const [res] = await pool.query<RowDataPacket[]>(fallbackShiftSql, [endDate, startDate, lookupAttIds]);
        shiftRows = res;
      } else {
        throw err;
      }
    }

    const rulesByEmp = new Map<string, OvertimeRuleRecord[]>();
    const companyRulesForPdf: OvertimeRuleRecord[] = [];
    for (const r of otRuleRows) {
      if (r.pr_employee_id != null) {
        const k = String(r.pr_employee_id);
        if (!rulesByEmp.has(k)) rulesByEmp.set(k, []);
        rulesByEmp.get(k)!.push(r as OvertimeRuleRecord);
      } else {
        companyRulesForPdf.push(r as OvertimeRuleRecord);
      }
    }
    const rateByEmp = new Map<string, number>();
    for (const s of salRateRows) {
      const k = String(s.pr_employee_id);
      const val = parseFloat(String(s.pr_ot_rate_per_hour || 0));
      if (!isNaN(val) && val > 0 && !rateByEmp.has(k)) rateByEmp.set(k, val);
    }
    const shiftsByEmp = new Map<string, any[]>();
    for (const sh of shiftRows) {
      const k = String(sh.pr_employee_id);
      if (!shiftsByEmp.has(k)) shiftsByEmp.set(k, []);
      shiftsByEmp.get(k)!.push(sh);
    }

    const attendanceRecords = rawAttendanceRecords.map((rec) => {
      const keys = [rec.employee_db_id, rec.emp_business_id, rec.pr_employee_id].filter((v) => v != null && v !== '');
      const dedupRules = new Map<number, OvertimeRuleRecord>();
      let fallbackRate = 0;
      const empShifts: any[] = [];
      for (const key of keys) {
        const k = String(key);
        for (const r of (rulesByEmp.get(k) || [])) {
          if (r.pr_ot_rule_id != null) dedupRules.set(Number(r.pr_ot_rule_id), r);
        }
        if (fallbackRate <= 0 && rateByEmp.has(k)) fallbackRate = rateByEmp.get(k)!;
        if (shiftsByEmp.has(k)) empShifts.push(...shiftsByEmp.get(k)!);
      }
      for (const cr of companyRulesForPdf) {
        if (cr.pr_ot_rule_id != null && !dedupRules.has(Number(cr.pr_ot_rule_id))) {
          dedupRules.set(Number(cr.pr_ot_rule_id), cr);
        }
      }
      const empRules = Array.from(dedupRules.values());
      if (fallbackRate <= 0) {
        const rateRule = empRules.find((r) => Number(r.pr_is_active) !== 0 && parseFloat(String(r.pr_ot_rate_per_hour || 0)) > 0);
        if (rateRule) fallbackRate = parseFloat(String(rateRule.pr_ot_rate_per_hour || 0));
      }

      const resolvedRule = resolveEffectiveOvertimeRuleForDate(empRules, rec.date, {
        empOtApplicable: rec.emp_ot_applicable,
        empOtDate: rec.emp_ot_date,
        storedOtHours: rec.pr_overtime_hours,
        defaultRate: fallbackRate,
      });
      const shift = findShiftForDate(empShifts, rec.date);
      const otEval = evaluateDailyAttendanceOvertime({
        date: rec.date,
        status: rec.status,
        checkIn: rec.checkIn,
        checkOut: rec.checkOut,
        workHours: rec.workHours,
        storedOtHours: rec.pr_overtime_hours,
        fullDayHours: rec.pr_full_day_hours,
        attendanceDetail: rec.attendanceDetail,
        shift,
        resolvedRule,
      });

      return {
        ...rec,
        pr_ot_applicable: resolvedRule.isEligible ? 'YES' : 'NO',
        is_ot_assigned: otEval.isAssigned ? 1 : 0,
        otHours: otEval.eligibleOtHours,
        otRatePerHour: otEval.ratePerHour,
        otAmount: otEval.otAmount,
      };
    });

    // 4. Fetch Leave Entitlements for the selected range year
    const startYear = new Date(startDate).getFullYear();
    const [entitlementRows] = await pool.query<RowDataPacket[]>(
      `
        SELECT
          e.pr_employee_id,
          e.pr_year,
          e.pr_total_allocated,
          e.pr_used,
          e.pr_balance,
          l.pr_leave_code,
          l.pr_leave_name
        FROM pr_employee_leave_entitlement e
        JOIN pr_leave_type_master l ON e.pr_leave_type_id = l.pr_leave_type_id
        WHERE e.pr_employee_id IN (?)
          AND e.pr_year = ?
          AND e.pr_is_active = 1
          AND l.pr_is_active = 1
      `,
      [businessIds, startYear]
    );

    // 5. Fetch Leave Allocations in range
    const [allocationRows] = await pool.query<RowDataPacket[]>(
      `
        SELECT 
          pr_employee_id,
          pr_leave_category as category,
          DATE_FORMAT(pr_from_date, "%Y-%m-%d") as fromDate,
          DATE_FORMAT(pr_to_date, "%Y-%m-%d") as toDate,
          pr_total_leaves as leaves,
          pr_is_paid as isPaid
        FROM pr_leave_allocation
        WHERE pr_employee_id IN (?)
          AND pr_is_active = 1
          AND ((pr_from_date <= ? AND pr_to_date >= ?) OR (pr_from_date >= ? AND pr_from_date <= ?))
      `,
      [businessIds, endDate, startDate, startDate, endDate]
    );

    // 6. Fetch Permissions in range
    const [permissionRows] = await pool.query<RowDataPacket[]>(
      `
        SELECT 
          pr_employee_id,
          DATE_FORMAT(pr_date, "%Y-%m-%d") as date,
          pr_from_time as fromTime,
          pr_to_time as toTime
        FROM pr_permission_entry
        WHERE pr_employee_id IN (?)
          AND pr_date >= ?
          AND pr_date <= ?
          AND pr_status = 'APPROVED'
      `,
      [employeeIds, startDate, endDate]
    );

    // 7. Fetch Active Leave Types
    const [leaveTypes] = await pool.query<RowDataPacket[]>(
      `SELECT pr_leave_code, pr_leave_name FROM pr_leave_type_master WHERE pr_is_active = 1`
    );

    // 8. Fetch Biometric Punch Counts per employee and date from biometric_logs
    const [biometricPunches] = await pool.query<RowDataPacket[]>(
      `
        SELECT 
          e.id AS employee_db_id,
          DATE_FORMAT(b.log_time, "%Y-%m-%d") AS date,
          COUNT(b.log_time) AS punch_count
        FROM biometric_logs b
        JOIN pr_employee_master e ON (
          b.employee_id = e.pr_employee_id 
          OR TRIM(LEADING '0' FROM b.employee_id) = TRIM(LEADING '0' FROM e.pr_employee_id)
        ) AND b.pr_company_id = e.pr_company_id
        WHERE b.pr_company_id = ?
          AND b.log_time >= ?
          AND b.log_time <= ?
          AND e.id IN (?)
        GROUP BY e.id, DATE_FORMAT(b.log_time, "%Y-%m-%d")
      `,
      [parseInt(companyId), startDate + ' 00:00:00', endDate + ' 23:59:59', employeeIds]
    );

    const [holidayRows] = await pool.query<RowDataPacket[]>(
      `SELECT pr_holiday_id, pr_company_id, pr_holiday_name,
              DATE_FORMAT(pr_holiday_date, "%Y-%m-%d") as pr_holiday_date,
              pr_holiday_type, pr_applicable_branch, pr_is_active
       FROM pr_holiday_master
       WHERE pr_company_id = ?
         AND pr_holiday_date >= ?
         AND pr_holiday_date <= ?
         AND pr_is_active = 1`,
      [parseInt(companyId), startDate, endDate]
    );

    return NextResponse.json({
      success: true,
      company,
      employees,
      attendance: attendanceRecords,
      entitlements: entitlementRows,
      allocations: allocationRows,
      permissions: permissionRows,
      leaveTypes,
      biometricPunches,
      holidays: holidayRows
    });
  } catch (error: any) {
    console.error('PDF Details API Error:', error);
    return NextResponse.json(
      { message: 'Internal Server Error', error: error.message },
      { status: 500 }
    );
  }
}
