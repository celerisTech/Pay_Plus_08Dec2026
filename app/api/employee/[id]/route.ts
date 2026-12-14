import { NextRequest, NextResponse } from "next/server";
export const dynamic = "force-dynamic";
import pool, { RowDataPacket, ResultSetHeader, ensureCustomHoursCols, ensureBankCodeCol, ensureBankTypeCol } from '@/lib/db';
import { formatToISODateString } from '@/lib/utils/excelEmployeeParser';
import { validateEmployeeMasterInput, calculateExperienceYears } from '@/lib/validations';
import { formatDateYMD } from '@/lib/centralized-ot-calculator';
import { formatEmployeeName } from '@/lib/utils/employeeFilter';
import { logActivity, resolveChangedByName } from '@/lib/activity-logger';

function normalizeChildRecordForDiff(row: any, ignoredKeys: Set<string>): string {
  if (!row || typeof row !== 'object') return '';
  const normalized: Record<string, any> = {};
  for (const key of Object.keys(row).sort()) {
    if (ignoredKeys.has(key)) continue;
    let val = row[key];
    if (val instanceof Date) {
      val = val.toISOString().slice(0, 10);
    } else if (val === undefined || val === '') {
      val = null;
    } else if (typeof val === 'number' || (typeof val === 'string' && /^-?\d+(\.\d+)?$/.test(val.trim()) && key.includes('year'))) {
      val = Number(val);
    }
    normalized[key] = val;
  }
  return JSON.stringify(normalized);
}

async function diffAndLogChildRows(params: {
  companyId: number;
  employeeId: number;
  changedBy: string;
  tableName: string;
  logTableName: string;
  pkField: string;
  oldRows: any[];
  newRows: any[];
}) {
  const { companyId, employeeId, changedBy, tableName, logTableName, pkField, oldRows, newRows } = params;
  const ignored = new Set([pkField, 'pr_created_at', 'pr_created_by', 'pr_uploaded_at', 'pr_uploaded_by', 'pr_company_id', 'pr_employee_id']);

  const oldEntries = oldRows.map((row) => ({ row, sig: normalizeChildRecordForDiff(row, ignored), matched: false }));
  const newEntries = newRows.map((row) => ({ row, sig: normalizeChildRecordForDiff(row, ignored), matched: false }));

  for (const newItem of newEntries) {
    const match = oldEntries.find((o) => !o.matched && o.sig === newItem.sig);
    if (match) {
      match.matched = true;
      newItem.matched = true;
    }
  }

  const unmatchedOld = oldEntries.filter((o) => !o.matched).map((o) => o.row);
  const unmatchedNew = newEntries.filter((n) => !n.matched).map((n) => n.row);
  const pairCount = Math.min(unmatchedOld.length, unmatchedNew.length);

  for (let i = 0; i < pairCount; i++) {
    await logActivity(
      companyId,
      'Employee Management',
      tableName,
      unmatchedNew[i]?.[pkField] || unmatchedOld[i]?.[pkField] || employeeId,
      'UPDATE',
      unmatchedOld[i],
      unmatchedNew[i],
      changedBy,
      employeeId,
      logTableName
    );
  }
  for (let i = pairCount; i < unmatchedOld.length; i++) {
    await logActivity(
      companyId,
      'Employee Management',
      tableName,
      unmatchedOld[i]?.[pkField] || employeeId,
      'DELETE',
      unmatchedOld[i],
      null,
      changedBy,
      employeeId,
      logTableName
    );
  }
  for (let i = pairCount; i < unmatchedNew.length; i++) {
    await logActivity(
      companyId,
      'Employee Management',
      tableName,
      unmatchedNew[i]?.[pkField] || employeeId,
      'INSERT',
      null,
      unmatchedNew[i],
      changedBy,
      employeeId,
      logTableName
    );
  }
}

export async function GET(request: Request) {
  try {
    const { verifyAuth, checkPermission } = await import('@/app/api/utils/auth');
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated || !user) {
      return NextResponse.json({ success: false, message: "Unauthorized access" }, { status: 401 });
    }
    const canViewEmployee =
      (await checkPermission(user, 'EMPLOYEE', 'view')) ||
      (await checkPermission(user, 'ATTENDANCE_RECORDS', 'view')) ||
      (await checkPermission(user, 'MANUAL_ATTENDANCE', 'view')) ||
      (await checkPermission(user, 'LEAVE_APPLY', 'view'));

    // ✅ Extract ID from URL (safe & supported)
    const url = new URL(request.url);
    const employeeId = url.pathname.replace(/\/+$/, "").split("/").pop();

    if (!employeeId) {
      return NextResponse.json(
        { message: "Employee ID missing" },
        { status: 400 }
      );
    }

    /* ---------------- Employee Master ---------------- */
    const numericId = !isNaN(Number(employeeId)) ? parseInt(employeeId) : -1;
    const [employeeRows]: any = await pool.query(
      `SELECT e.*, c.pr_company_name, d.pr_department_name, sub.pr_subcategory_name, ds.pr_designation_name,
              rm.pr_first_name as rm_first_name, rm.pr_middle_name as rm_middle_name, rm.pr_last_name as rm_last_name
       FROM pr_employee_master e
       LEFT JOIN pr_company_master c ON e.pr_company_id = c.pr_company_id
       LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
       LEFT JOIN pr_department_subcategory_master sub ON e.pr_subcategory_id = sub.pr_subcategory_id
       LEFT JOIN pr_designation_master ds ON e.pr_designation_id = ds.pr_designation_id
       LEFT JOIN pr_employee_master rm ON (e.pr_reporting_to = rm.pr_employee_id OR e.pr_reporting_to = rm.id)
       WHERE e.id = ? OR e.pr_employee_id = ? OR e.pr_employee_code = ?
       ORDER BY (e.pr_employee_id = ?) DESC, (e.id = ?) DESC
   LIMIT 1`,
      [numericId, numericId, employeeId, numericId, numericId]
    );

    if (employeeRows.length === 0) {
      return NextResponse.json(
        { success: false, message: "Employee not found" },
        { status: 404 }
      );
    }

    const actualPrEmployeeId = employeeRows[0].pr_employee_id || employeeRows[0].id;
    const isSelfEmployee = Boolean(
      user?.employeeId &&
      (Number(user.employeeId) === Number(employeeRows[0].id) || Number(user.employeeId) === Number(employeeRows[0].pr_employee_id))
    );
    if (!canViewEmployee && !isSelfEmployee) {
      return NextResponse.json({ success: false, message: "Permission denied" }, { status: 403 });
    }

    /* ---------------- Fetch Child Records in Parallel ---------------- */
    const [
      addressRes,
      qualificationRes,
      experienceRes,
      documentRes,
      leaveEntitlementRes,
      leaveHistoryRes,
      bankRes,
      shiftRes,
      otRes,
      faceTemplateRes,
      salaryRes,
    ]: any = await Promise.all([
      pool.query(`SELECT * FROM pr_employee_address WHERE pr_employee_id = ? `, [actualPrEmployeeId]).catch(() => [[]]),
      pool.query(`SELECT * FROM pr_employee_qualification WHERE pr_employee_id = ? `, [actualPrEmployeeId]).catch(() => [[]]),
      pool.query(`SELECT * FROM pr_employee_experience WHERE pr_employee_id = ? `, [actualPrEmployeeId]).catch(() => [[]]),
      pool.query(`SELECT * FROM pr_employee_documents WHERE pr_employee_id = ? `, [actualPrEmployeeId]).catch(() => [[]]),
      pool.query(
        `SELECT
          e.pr_entitlement_id,
          e.pr_employee_id,
          e.pr_year,
          e.pr_total_allocated,
          e.pr_used,
          e.pr_balance,
          e.pr_is_active,
          l.pr_leave_type_id,
          l.pr_leave_code,
          l.pr_leave_name,
          l.pr_is_paid,
          l.pr_requires_approval
        FROM pr_employee_leave_entitlement e
        JOIN pr_leave_type_master l
            ON e.pr_leave_type_id = l.pr_leave_type_id
        WHERE e.pr_employee_id = ?
          AND e.pr_is_active = 1
          AND l.pr_is_active = 1
        ORDER BY l.pr_leave_name;`,
        [actualPrEmployeeId]
      ).catch(() => [[]]),
      pool.query(
        `SELECT
          lr.pr_leave_request_id, lr.pr_employee_id, lr.pr_leave_type_id, DATE_FORMAT(lr.pr_from_date, '%Y-%m-%d') as pr_from_date, DATE_FORMAT(lr.pr_to_date, '%Y-%m-%d') as pr_to_date, lr.pr_total_days, lr.pr_leave_duration, lr.pr_status, lr.pr_approved_by, lr.pr_approved_at, lr.pr_created_at, lr.pr_created_by, lt.pr_leave_name
        FROM pr_leave_request lr
        JOIN pr_leave_type_master lt ON lr.pr_leave_type_id = lt.pr_leave_type_id
        WHERE lr.pr_employee_id = ?
        ORDER BY lr.pr_from_date DESC`,
        [actualPrEmployeeId]
      ).catch(() => [[]]),
      pool.query(`SELECT * FROM pr_employee_bank_details WHERE pr_employee_id = ? LIMIT 1`, [actualPrEmployeeId]).catch(() => [[]]),
      pool.query(
        `SELECT sa.*, s.*
         FROM pr_shift_assignment sa
         JOIN pr_shift_master s ON sa.pr_shift_id = s.pr_shift_id
         WHERE (sa.pr_employee_id = ? OR sa.pr_employee_id = ?) AND sa.pr_is_active = 1
         ORDER BY (CURDATE() BETWEEN sa.pr_from_date AND sa.pr_to_date) DESC, sa.pr_to_date DESC, sa.pr_from_date DESC
         LIMIT 1`,
        [actualPrEmployeeId, employeeRows[0].id]
      ).catch(() => [[]]),
      pool.query(
        `SELECT *, DATE_FORMAT(pr_ot_date, '%Y-%m-%d') as pr_ot_date_str, DATE_FORMAT(pr_created_at, '%Y-%m-%d') as pr_created_at_str
         FROM pr_overtime_rules 
         WHERE (pr_employee_id = ? OR pr_employee_id = ?) AND pr_attendance_id IS NULL
         ORDER BY CASE WHEN pr_ot_date IS NOT NULL THEN 0 ELSE 1 END ASC, COALESCE(DATE(pr_ot_date), DATE(pr_created_at)) DESC, pr_ot_rule_id DESC`,
        [actualPrEmployeeId, numericId]
      ).catch(() => [[]]),
      pool.query(
        `SELECT template_id, pose_label, model_version, quality_score, frame_path, created_at
         FROM face_templates 
         WHERE employee_id = ? OR employee_id = ?`,
        [actualPrEmployeeId, employeeId]
      ).catch((ftErr) => {
        console.warn("Face templates lookup error in employee detail API:", ftErr);
        return [[]];
      }),
      pool.query(
        `SELECT * FROM pr_salary_structure 
         WHERE (pr_company_id = ? OR pr_company_id IS NULL)
           AND (
             pr_employee_id = ?
             OR (
               pr_employee_id = ?
               AND NOT EXISTS (
                 SELECT 1 FROM pr_employee_master _ep
                 WHERE _ep.pr_employee_id = ? AND _ep.pr_company_id = ?
               )
             )
           )
           AND pr_is_active = 1 
         ORDER BY (pr_employee_id = ?) DESC, pr_effective_from DESC, pr_salary_structure_id DESC
         LIMIT 1`,
        [employeeRows[0].pr_company_id, actualPrEmployeeId, employeeRows[0].id, employeeRows[0].id, employeeRows[0].pr_company_id, actualPrEmployeeId]
      ).catch((salErr) => {
        console.warn("Salary structure lookup error in employee detail API:", salErr);
        return [[]];
      }),
    ]);

    const addressRows = addressRes[0] || [];
    const qualificationRows = qualificationRes[0] || [];
    const experienceRows = experienceRes[0] || [];
    const documentRows = documentRes[0] || [];
    const leaveEntitlementRows = leaveEntitlementRes[0] || [];
    const leaveHistoryRows = leaveHistoryRes[0] || [];
    const bankRows = bankRes[0] || [];
    const shiftRows = shiftRes[0] || [];
    const otRows = otRes[0] || [];
    const faceTemplateRows = faceTemplateRes[0] || [];
    const salaryRows = salaryRes?.[0] || [];

    const employeeObj = { ...employeeRows[0] };
    if (employeeObj.pr_date_of_joining) {
      employeeObj.pr_date_of_joining = formatToISODateString(employeeObj.pr_date_of_joining) || employeeObj.pr_date_of_joining;
    }
    if (employeeObj.pr_dob) {
      employeeObj.pr_dob = formatToISODateString(employeeObj.pr_dob) || employeeObj.pr_dob;
    }
    if (employeeObj.pr_date_of_releaving) {
      employeeObj.pr_date_of_releaving = formatToISODateString(employeeObj.pr_date_of_releaving) || employeeObj.pr_date_of_releaving;
    }
    if (employeeObj.pr_license_expiry) {
      employeeObj.pr_license_expiry = formatToISODateString(employeeObj.pr_license_expiry) || employeeObj.pr_license_expiry;
    }

    if (shiftRows.length > 0) {
      employeeObj.pr_shift_id = shiftRows[0].pr_shift_id ? String(shiftRows[0].pr_shift_id) : '';
      employeeObj.pr_shift_code = shiftRows[0].pr_shift_code || '';
      employeeObj.pr_shift_name = shiftRows[0].pr_shift_name || '';
      employeeObj.pr_shift_start_time = shiftRows[0].pr_start_time ? shiftRows[0].pr_start_time.slice(0, 5) : '';
      employeeObj.pr_shift_end_time = shiftRows[0].pr_end_time ? shiftRows[0].pr_end_time.slice(0, 5) : '';
      employeeObj.pr_grace_in_minutes = shiftRows[0].pr_grace_in_minutes || 0;
      employeeObj.pr_grace_out_minutes = shiftRows[0].pr_grace_out_minutes || 0;
      employeeObj.pr_is_night_shift = !!shiftRows[0].pr_is_night_shift;
    } else {
      employeeObj.pr_shift_id = '';
      employeeObj.pr_shift_code = '';
      employeeObj.pr_shift_name = '';
      employeeObj.pr_shift_start_time = '';
      employeeObj.pr_shift_end_time = '';
      employeeObj.pr_grace_in_minutes = 0;
      employeeObj.pr_grace_out_minutes = 0;
      employeeObj.pr_is_night_shift = false;
    }

    const nowUtcForGet = new Date();
    const istTimeForGet = new Date(nowUtcForGet.getTime() + (5.5 * 60 * 60 * 1000));
    const todayStrForGet = istTimeForGet.toISOString().slice(0, 10);

    const eligibleGetRules = otRows.filter((r: any) => {
      const rDate = formatDateYMD(r.pr_ot_date_str) || formatDateYMD(r.pr_ot_date) || formatDateYMD(r.pr_created_at_str) || formatDateYMD(r.pr_created_at) || '';
      return (!rDate || rDate <= todayStrForGet) && (r.pr_ot_applicable || 'YES').toUpperCase() === 'YES';
    });

    const activeFlagGetRules = eligibleGetRules.filter((r: any) => Number(r.pr_is_active) === 1);
    const currentEffectiveRule = activeFlagGetRules[0] ||
      eligibleGetRules.find((r: any) => r.pr_is_active === null || r.pr_is_active === undefined) ||
      null;

    const storedOtApplicable = (employeeRows[0].pr_ot_applicable || 'NO').toUpperCase();
    const isOtActive = storedOtApplicable === 'YES' && currentEffectiveRule && (Number(currentEffectiveRule.pr_is_active) === 1 || (currentEffectiveRule.pr_is_active !== 0 && (currentEffectiveRule.pr_ot_applicable || 'YES').toUpperCase() === 'YES'));

    employeeObj.pr_ot_applicable = storedOtApplicable === 'YES' ? 'YES' : 'NO';
    employeeObj.pr_ot_date = currentEffectiveRule
      ? (formatDateYMD(currentEffectiveRule.pr_ot_date_str) || formatDateYMD(currentEffectiveRule.pr_ot_date) || formatToISODateString(employeeObj.pr_ot_date))
      : formatToISODateString(employeeObj.pr_ot_date);

    if (currentEffectiveRule) {
      employeeObj.pr_ot_rate_per_hour = (currentEffectiveRule.pr_ot_rate_per_hour !== null && currentEffectiveRule.pr_ot_rate_per_hour !== undefined) ? currentEffectiveRule.pr_ot_rate_per_hour.toString() : '';
      employeeObj.pr_max_ot_hours = (currentEffectiveRule.pr_max_ot_hours !== null && currentEffectiveRule.pr_max_ot_hours !== undefined && parseFloat(currentEffectiveRule.pr_max_ot_hours) > 0) ? currentEffectiveRule.pr_max_ot_hours.toString() : '';
      employeeObj.pr_min_working_hours = (currentEffectiveRule.pr_min_working_hours !== null && currentEffectiveRule.pr_min_working_hours !== undefined && parseFloat(currentEffectiveRule.pr_min_working_hours) > 0) ? currentEffectiveRule.pr_min_working_hours.toString() : '';
      employeeObj.pr_approval_required = !!currentEffectiveRule.pr_approval_required;
      employeeObj.pr_include_pre_shift_ot = !!currentEffectiveRule.pr_include_pre_shift_ot;
      employeeObj.pr_ot_interval_minutes = (currentEffectiveRule.pr_ot_interval_minutes !== null && currentEffectiveRule.pr_ot_interval_minutes !== undefined) ? currentEffectiveRule.pr_ot_interval_minutes.toString() : '';
    } else {
      employeeObj.pr_ot_rate_per_hour = '';
      employeeObj.pr_max_ot_hours = '';
      employeeObj.pr_min_working_hours = '';
      employeeObj.pr_approval_required = false;
      employeeObj.pr_include_pre_shift_ot = false;
      employeeObj.pr_ot_interval_minutes = '';
    }

    /* ---------------- Flatten Convenience Fields on employeeObj ---------------- */
    if (bankRows.length > 0) {
      const b = bankRows[0];
      employeeObj.pr_bank_name = b.pr_bank_name || '';
      employeeObj.pr_branch_name = b.pr_branch_name || '';
      employeeObj.pr_account_number = b.pr_account_number || '';
      employeeObj.pr_account_no = b.pr_account_number || '';
      employeeObj.pr_ifsc_code = b.pr_ifsc_code || '';
      employeeObj.pr_upi_number = b.pr_upi_number || '';
      employeeObj.pr_upi_id = b.pr_upi_number || '';
      employeeObj.pr_esi_number = b.pr_esi_number || '';
      employeeObj.pr_esi_no = b.pr_esi_number || '';
      employeeObj.pr_pf_number = b.pr_pf_number || '';
      employeeObj.pr_pf_uan_number = b.pr_pf_uan_number || '';
      employeeObj.pr_uan_no = b.pr_pf_uan_number || '';
      employeeObj.pr_bank_code = b.pr_bank_code || '';
      employeeObj.pr_bank_type = b.pr_bank_type || '';
    }

    if (addressRows.length > 0) {
      const perm = addressRows.find((a: any) => a.pr_address_type === 'PERMANENT') || addressRows[0];
      const addrLines = [perm.pr_address_line1, perm.pr_address_line2, perm.pr_city, perm.pr_district, perm.pr_state, perm.pr_pincode ? `- ${perm.pr_pincode}` : ''].filter(Boolean).join(', ');
      employeeObj.pr_address = addrLines;
      employeeObj.pr_city = perm.pr_city || '';
      employeeObj.pr_district = perm.pr_district || '';
      employeeObj.pr_state = perm.pr_state || '';
      employeeObj.pr_pincode = perm.pr_pincode || '';
      employeeObj.pr_country = perm.pr_country || '';
    }

    if (salaryRows.length > 0) {
      const s = salaryRows[0];
      employeeObj.pr_ctc_monthly = s.pr_ctc_monthly || 0;
      employeeObj.pr_ctc_annual = s.pr_ctc_annual || 0;
      employeeObj.pr_total_ctc = s.pr_total_ctc || 0;
      employeeObj.pr_daily_rate = s.pr_daily_rate || 0;
      employeeObj.pr_hourly_rate = s.pr_hourly_rate || 0;
      employeeObj.pr_weekly_rate = s.pr_weekly_rate || 0;
      employeeObj.salaryStructure = s;
      if (s.pr_salary_type) {
        employeeObj.pr_salary_type = s.pr_salary_type;
      }
    }

    if (currentEffectiveRule) {
      employeeObj.pr_ot_date = formatDateYMD(currentEffectiveRule.pr_ot_date_str) || formatDateYMD(currentEffectiveRule.pr_ot_date) || employeeObj.pr_ot_date;
      if (currentEffectiveRule.pr_min_working_hours !== null && currentEffectiveRule.pr_min_working_hours !== undefined) employeeObj.pr_min_working_hours = currentEffectiveRule.pr_min_working_hours;
      if (currentEffectiveRule.pr_max_ot_hours !== null && currentEffectiveRule.pr_max_ot_hours !== undefined) employeeObj.pr_max_ot_hours = currentEffectiveRule.pr_max_ot_hours;
      if (currentEffectiveRule.pr_ot_rate_per_hour !== null && currentEffectiveRule.pr_ot_rate_per_hour !== undefined) employeeObj.pr_ot_rate_per_hour = currentEffectiveRule.pr_ot_rate_per_hour;
      if (currentEffectiveRule.pr_approval_required !== null && currentEffectiveRule.pr_approval_required !== undefined) employeeObj.pr_approval_required = currentEffectiveRule.pr_approval_required;
      if (currentEffectiveRule.pr_include_pre_shift_ot !== null && currentEffectiveRule.pr_include_pre_shift_ot !== undefined) employeeObj.pr_include_pre_shift_ot = currentEffectiveRule.pr_include_pre_shift_ot;
      if (currentEffectiveRule.pr_ot_interval_minutes !== null && currentEffectiveRule.pr_ot_interval_minutes !== undefined) employeeObj.pr_ot_interval_minutes = currentEffectiveRule.pr_ot_interval_minutes;
    }

    const nowUtc = new Date();
    const istTime = new Date(nowUtc.getTime() + (5.5 * 60 * 60 * 1000));
    const todayStr = istTime.toISOString().slice(0, 10);

    const eligibleMapRules = otRows.filter((r: any) => {
      const rDate = formatDateYMD(r.pr_ot_date_str) || formatDateYMD(r.pr_ot_date) || '';
      return (!rDate || rDate <= todayStr) && (r.pr_ot_applicable || 'YES').toUpperCase() === 'YES';
    });
    const activeMapRules = eligibleMapRules.filter((r: any) => Number(r.pr_is_active) === 1);
    const currentActiveRule = activeMapRules[0] ||
      eligibleMapRules.find((r: any) => r.pr_is_active === null || r.pr_is_active === undefined) ||
      (storedOtApplicable === 'YES' ? eligibleMapRules[0] : null) ||
      null;

    const mappedOtRules = otRows.map((r: any) => {
      const ruleDate = formatDateYMD(r.pr_ot_date_str) || formatDateYMD(r.pr_ot_date) || '';
      const isFuture = Boolean(ruleDate && ruleDate > todayStr && storedOtApplicable !== 'NO');
      const isCurrentActive = Boolean(
        currentActiveRule &&
        r.pr_ot_rule_id === currentActiveRule.pr_ot_rule_id &&
        isOtActive &&
        (r.pr_ot_applicable || 'YES').toUpperCase() === 'YES'
      );
      return {
        ...r,
        pr_ot_date_str: ruleDate,
        raw_ot_applicable: r.pr_ot_applicable || 'YES',
        pr_is_active: isCurrentActive ? 1 : 0,
        is_scheduled: isFuture,
        status_display: storedOtApplicable === 'NO' ? 'Inactive' : (isCurrentActive ? 'Active' : (isFuture ? 'Scheduled' : 'Inactive'))
      };
    });

    return NextResponse.json({
      success: true,
      data: {
        employee: employeeObj,
        address: addressRows,
        qualifications: qualificationRows,
        experiences: experienceRows,
        documents: documentRows,
        bankDetails: bankRows[0] || null,
        leaveEntitlements: leaveEntitlementRows,
        leaveHistory: leaveHistoryRows,
        faceTemplates: faceTemplateRows,
        otRules: mappedOtRules,
        salaryStructure: salaryRows[0] || null,
      },
    });
  } catch (error) {
    console.error("Employee Detail API Error:", error);
    return NextResponse.json(
      { message: "Internal server error" },
      { status: 500 }
    );
  }
}

export async function PUT(request: Request) {
  const connection = await pool.getConnection();

  try {
    const url = new URL(request.url);
    const employeeId = url.pathname.split("/").pop();

    if (!employeeId) {
      return NextResponse.json({ message: "Employee ID missing" }, { status: 400 });
    }

    const data = await request.json();
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

    // Try to get the logged-in user
    const { verifyAuth, checkPermission } = await import('@/app/api/utils/auth');
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated || !user) {
      return NextResponse.json({ success: false, message: "Unauthorized access" }, { status: 401 });
    }
    const canEditEmployee = await checkPermission(user, 'EMPLOYEE', 'edit');
    if (!canEditEmployee) {
      return NextResponse.json({ success: false, message: "Permission denied: Cannot edit employee" }, { status: 403 });
    }
    const currentUserId = user.userId ? String(user.userId) : (user.username || 'SYSTEM');
    const currentActorName = (await resolveChangedByName(user.username || currentUserId)) || currentUserId;

    await connection.beginTransaction();
    // Fetch old employee row before update (support either primary key id or pr_employee_id)
    const [oldEmpRows] = await connection.query<RowDataPacket[]>(
      'SELECT * FROM pr_employee_master WHERE id = ? OR pr_employee_id = ? ORDER BY (id = ?) DESC LIMIT 1',
      [parseInt(employeeId), parseInt(employeeId), parseInt(employeeId)]
    );

    if (!oldEmpRows || oldEmpRows.length === 0) {
      await connection.rollback();
      return NextResponse.json({ success: false, message: "Employee not found" }, { status: 404 });
    }
    const oldDbId = oldEmpRows[0].id;
    const oldPrEmployeeId = oldEmpRows[0].pr_employee_id;
    const existingCompanyId = oldEmpRows[0].pr_company_id;
    const empDataRaw = data.employee || data;
    const otDetails = data.otDetails || {};
    const effectiveMasterOt = data.masterOtApplicable !== undefined && data.masterOtApplicable !== null && data.masterOtApplicable !== ''
      ? (String(data.masterOtApplicable).toUpperCase().trim() === 'YES' ? 'YES' : 'NO')
      : null;
    const empData = {
      ...empDataRaw,
      ...otDetails,
      pr_ot_applicable: (
        (otDetails.pr_ot_applicable !== undefined && otDetails.pr_ot_applicable !== '')
          ? otDetails.pr_ot_applicable
          : ((empDataRaw.pr_ot_applicable !== undefined && empDataRaw.pr_ot_applicable !== '')
              ? empDataRaw.pr_ot_applicable
              : (effectiveMasterOt || oldEmpRows[0].pr_ot_applicable || 'NO'))
      ).toUpperCase() === 'YES' ? 'YES' : 'NO',
      pr_include_pre_shift_ot: ((otDetails.pr_ot_applicable || empDataRaw.pr_ot_applicable || oldEmpRows[0].pr_ot_applicable || 'NO').toUpperCase() === 'YES')
        ? (otDetails.pr_include_pre_shift_ot !== undefined ? (otDetails.pr_include_pre_shift_ot ? 1 : 0) : (empDataRaw.pr_include_pre_shift_ot ? 1 : 0))
        : 0,
    };
    const newPrEmployeeId = empData?.pr_employee_id ? parseInt(empData.pr_employee_id) : oldPrEmployeeId;

    // Validate companyId against pr_company_master to avoid foreign key violation
    let companyId = existingCompanyId;
    if (empData?.pr_company_id) {
      const candidateId = parseInt(empData.pr_company_id);
      if (!isNaN(candidateId) && candidateId > 0) {
        const [compCheck] = await connection.query<RowDataPacket[]>(
          'SELECT pr_company_id FROM pr_company_master WHERE pr_company_id = ?',
          [candidateId]
        );
        if (compCheck.length > 0) {
          companyId = candidateId;
        }
      }
    }
    if (!companyId) {
      const [defaultComp] = await connection.query<RowDataPacket[]>(
        'SELECT pr_company_id FROM pr_company_master ORDER BY pr_company_id ASC LIMIT 1'
      );
      companyId = defaultComp[0]?.pr_company_id || 2;
    }

    // Check for duplicate pr_employee_id for the same company (excluding this employee)
    const [existing] = await connection.query<RowDataPacket[]>(
      'SELECT id FROM pr_employee_master WHERE pr_company_id = ? AND pr_employee_id = ? AND id != ?',
      [companyId, newPrEmployeeId, oldDbId]
    );

    if (existing.length > 0) {
      await connection.rollback();
      return NextResponse.json(
        { success: false, message: `Employee ID ${newPrEmployeeId} already exists for this company.` },
        { status: 400 }
      );
    }

    const validationInput = {
      ...empData,
      pr_dob: empData?.pr_dob ? (formatToISODateString(empData.pr_dob) ?? empData.pr_dob) : empData?.pr_dob,
      pr_date_of_joining: empData?.pr_date_of_joining
        ? (formatToISODateString(empData.pr_date_of_joining) ?? empData.pr_date_of_joining)
        : empData?.pr_date_of_joining,
    };
    const shouldUpdateOt = !data.skipOtUpdate && Boolean(
      data.isOtUpdate ||
      data.otDetails !== undefined ||
      (empDataRaw.pr_ot_applicable !== undefined && empDataRaw.pr_ot_applicable !== '') ||
      (empDataRaw.pr_ot_rate_per_hour !== undefined && empDataRaw.pr_ot_rate_per_hour !== '')
    );
    if (shouldUpdateOt || data.isOtUpdate) {
      delete (validationInput as any).pr_shift_id;
      delete (validationInput as any).pr_salary_type;
    } else {
      delete (validationInput as any).pr_ot_applicable;
      delete (validationInput as any).pr_ot_date;
      delete (validationInput as any).pr_ot_rate_per_hour;
    }
    if (data.redirect === false) {
      delete (validationInput as any).pr_salary_type;
    }

    const validation = validateEmployeeMasterInput(
      validationInput,
      data.addresses,
      data.qualifications,
      data.bankDetails,
      data.documents
    );
    if (!validation.isValid) {
      await connection.rollback();
      return NextResponse.json(
        {
          success: false,
          module: validation.module,
          stepIndex: validation.stepIndex,
          mobileStepIndex: validation.mobileStepIndex,
          message: validation.message,
        },
        { status: 400 }
      );
    }

    // 1. Fetch old child rows & delete existing child records using the old business key (to avoid foreign key constraint issues on UPDATE)
    const [oldAddresses] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_employee_address WHERE pr_employee_id = ?', [oldPrEmployeeId]);
    const [oldQualifications] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_employee_qualification WHERE pr_employee_id = ?', [oldPrEmployeeId]);
    const [oldExperiences] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_employee_experience WHERE pr_employee_id = ?', [oldPrEmployeeId]);
    const [oldDocuments] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_employee_documents WHERE pr_employee_id = ?', [oldPrEmployeeId]);
    await connection.query('DELETE FROM pr_employee_address WHERE pr_employee_id = ?', [oldPrEmployeeId]);
    await connection.query('DELETE FROM pr_employee_qualification WHERE pr_employee_id = ?', [oldPrEmployeeId]);
    await connection.query('DELETE FROM pr_employee_experience WHERE pr_employee_id = ?', [oldPrEmployeeId]);
    await connection.query('DELETE FROM pr_employee_documents WHERE pr_employee_id = ?', [oldPrEmployeeId]);
    // Fetch actual bank detail data before deleting
    const [oldBankRows] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_employee_bank_details WHERE pr_employee_id = ?', [oldPrEmployeeId]);
    const oldBankData = oldBankRows.length > 0 ? oldBankRows[0] : null;

    await connection.query('DELETE FROM pr_employee_bank_details WHERE pr_employee_id = ?', [oldPrEmployeeId]);

    // Fetch old leave entitlements before deleting
    const [oldLeaveEntitlements] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_employee_leave_entitlement WHERE pr_employee_id = ?', [oldPrEmployeeId]);
    await connection.query('DELETE FROM pr_employee_leave_entitlement WHERE pr_employee_id = ?', [oldPrEmployeeId]);

    await ensureCustomHoursCols(connection);
    await ensureBankCodeCol(connection);
    await ensureBankTypeCol(connection);

    const empStatus = (empData.pr_employment_status || 'ACTIVE').toUpperCase();
    if (['INACTIVE', 'TERMINATED', 'RELIEVED'].includes(empStatus)) {
      if (!empData.pr_date_of_releaving) {
        await connection.rollback();
        const label = empStatus === 'TERMINATED' ? 'Termination date' : 'Relieving date';
        return NextResponse.json(
          { success: false, message: `${label} is mandatory when employee status is ${empStatus}.` },
          { status: 400 }
        );
      }
    }
    const isStatusActive = empStatus === 'ACTIVE';

    // Ensure valid unique employee code (never allow empty string '')
    let finalEmployeeCode = empData?.pr_employee_code?.trim() || '';
    if (!finalEmployeeCode) {
      finalEmployeeCode = oldEmpRows[0]?.pr_employee_code?.trim() || '';
    }
    if (!finalEmployeeCode) {
      const prefix = `EMP${companyId}`;
      let candidate = `${prefix}${String(newPrEmployeeId).padStart(4, '0')}`;
      let counter = 1;
      while (true) {
        const [dup] = await connection.query<RowDataPacket[]>(
          'SELECT id FROM pr_employee_master WHERE pr_employee_code = ? AND id != ?',
          [candidate, oldDbId]
        );
        if (dup.length === 0) break;
        candidate = `${prefix}${String(newPrEmployeeId + counter).padStart(4, '0')}`;
        counter++;
      }
      finalEmployeeCode = candidate;
    } else {
      const [dup] = await connection.query<RowDataPacket[]>(
        'SELECT id FROM pr_employee_master WHERE pr_employee_code = ? AND id != ?',
        [finalEmployeeCode, oldDbId]
      );
      if (dup.length > 0) {
        await connection.rollback();
        return NextResponse.json(
          { success: false, message: `Employee code "${finalEmployeeCode}" already exists. Please use a unique code.` },
          { status: 400 }
        );
      }
    }

    // 2. Update Employee Master
    const updateEmployeeQuery = `
            UPDATE pr_employee_master SET
  pr_employee_id = ?,
  pr_company_id = ?,
  pr_employee_code = ?,
  pr_first_name = ?,
  pr_middle_name = ?,
  pr_last_name = ?,
  pr_gender = ?,
  pr_dob = ?,
  pr_blood_group = ?,
  pr_email = ?,
  pr_phone = ?,
  pr_emergency_contact = ?,
  pr_department_id = ?,
  pr_subcategory_id = ?,
  pr_designation_id = ?,
  pr_reporting_to = ?,
  pr_employee_type = ?,
  pr_salary_type = ?,
  pr_date_of_joining = ?,
  pr_employment_status = ?,
  pr_is_active = ?,
  pr_has_previous_experience = ?,
  pr_salary_currency = ?,
  pr_license_number = ?,
  pr_license_expiry = ?,
  pr_photo = ?,
  pr_date_of_releaving = ?,
  pr_reason_for_leaving = ?,
  pr_enable_custom_hours_salary = ?,
  pr_more_than_half_day_hours = ?,
  pr_custom_min_work_hours = ?,
  pr_custom_work_interval_minutes = ?,
  pr_auto_half_day_enabled = ?,
  pr_ot_applicable = ?,
  pr_pan_number = ?
    WHERE id = ?
      `;

    try {
      const [panCols] = await connection.query<RowDataPacket[]>(
        `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pr_employee_master' AND COLUMN_NAME = 'pr_pan_number'
         LIMIT 1`
      );
      if (panCols.length === 0) {
        await connection.query(`ALTER TABLE pr_employee_master ADD COLUMN pr_pan_number VARCHAR(20) NULL DEFAULT NULL`);
      }
    } catch {}

    const rawPan = String(empData.pr_pan_number || '').trim().toUpperCase();
    if (rawPan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(rawPan)) {
      await connection.rollback();
      return NextResponse.json({ success: false, message: 'Invalid PAN Number format (e.g., ABCDE1234F).' }, { status: 400 });
    }

    const customHoursEnabled = Boolean(empData.pr_enable_custom_hours_salary);
    await connection.query(updateEmployeeQuery, [
      newPrEmployeeId,
      companyId,
      finalEmployeeCode,
      empData.pr_first_name,
      empData.pr_middle_name || null,
      empData.pr_last_name,
      empData.pr_gender?.trim() || null,
      empData.pr_dob ? formatToISODateString(empData.pr_dob) : null,
      empData.pr_blood_group || null,
      empData.pr_email || null,
      empData.pr_phone || null,
      empData.pr_emergency_contact || null,
      empData.pr_department_id ? parseInt(empData.pr_department_id) : null,
      empData.pr_subcategory_id ? parseInt(empData.pr_subcategory_id) : null,
      empData.pr_designation_id ? parseInt(empData.pr_designation_id) : null,
      empData.pr_reporting_to ? parseInt(empData.pr_reporting_to) : null,
      empData.pr_employee_type,
      empData.pr_salary_type,
      empData.pr_date_of_joining ? formatToISODateString(empData.pr_date_of_joining) : null,
      empStatus,
      isStatusActive ? 1 : 0,
      empData.pr_has_previous_experience || (Array.isArray(data.experiences) && data.experiences.some((exp: any) => Boolean(
        exp?.pr_company_name?.trim?.() ||
        exp?.pr_department?.trim?.() ||
        exp?.pr_designation?.trim?.() ||
        (exp?.pr_joining_date && String(exp.pr_joining_date).trim()) ||
        (exp?.pr_exit_date && String(exp.pr_exit_date).trim()) ||
        exp?.pr_last_drawn_salary ||
        (exp?.pr_experience_years !== undefined && exp?.pr_experience_years !== null && String(exp.pr_experience_years).trim() !== '')
      ))) ? 1 : 0,
      empData.pr_salary_currency || 'INR',
      empData.pr_license_number || null,
      empData.pr_license_expiry ? formatToISODateString(empData.pr_license_expiry) : null,
      empData.pr_photo || null,
      empData.pr_date_of_releaving ? formatToISODateString(empData.pr_date_of_releaving) : null,
      empData.pr_reason_for_leaving || null,
      customHoursEnabled ? 1 : 0,
      customHoursEnabled && empData.pr_more_than_half_day_hours ? parseFloat(empData.pr_more_than_half_day_hours) : 0.00,
      customHoursEnabled && empData.pr_custom_min_work_hours ? parseFloat(empData.pr_custom_min_work_hours) : 0.00,
      customHoursEnabled && empData.pr_custom_work_interval_minutes ? parseInt(empData.pr_custom_work_interval_minutes) : 0,
      customHoursEnabled && empData.pr_auto_half_day_enabled ? 1 : 0,
      empData.pr_ot_applicable === 'YES' ? 'YES' : 'NO',
      rawPan || null,
      oldDbId
    ]);

    // Sync active salary structure's salary type and company if defined (strictly within company)
    await connection.query(
      'UPDATE pr_salary_structure SET pr_salary_type = COALESCE(?, pr_salary_type), pr_company_id = ? WHERE (pr_company_id = ? OR pr_company_id IS NULL) AND (pr_employee_id = ? OR pr_employee_id = ?) AND pr_is_active = 1',
      [empData.pr_salary_type || null, companyId, companyId, oldPrEmployeeId, newPrEmployeeId]
    ).catch(() => {});

    // Keep cached employee name snapshot on leave requests in sync with Employee Master
    const updatedFullName = formatEmployeeName(
      empData.pr_first_name,
      empData.pr_middle_name,
      empData.pr_last_name
    );
    if (updatedFullName) {
      await connection.query(
        `UPDATE pr_leave_request
         SET pr_employee_name = ?
         WHERE pr_employee_id IN (?, ?, ?)
           AND (pr_company_id = ? OR pr_company_id IS NULL)`,
        [updatedFullName, oldDbId, oldPrEmployeeId, newPrEmployeeId, companyId]
      ).catch(() => {});
    }

    // 3. Insert Addresses
    if (data.addresses && data.addresses.length > 0) {
      for (const address of data.addresses) {
        const addressQuery = `
                    INSERT INTO pr_employee_address(
         pr_company_id, pr_employee_id, pr_address_type, pr_address_line1,
         pr_address_line2, pr_city, pr_district, pr_state, pr_country, pr_pincode,
         pr_created_at, pr_created_by
       ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         `;
        await connection.query(addressQuery, [
          companyId,
          newPrEmployeeId,
          address.pr_address_type,
          address.pr_address_line1 || null,
          address.pr_address_line2 || null,
          address.pr_city || null,
          address.pr_district || null,
          address.pr_state || null,
          address.pr_country || null,
          address.pr_pincode || null,
          now,
          currentUserId
        ]);
      }
    }

    // 4. Insert Qualifications
    if (data.qualifications && data.qualifications.length > 0) {
      for (const qual of data.qualifications) {
        const hasQualData = qual.pr_degree_name?.trim?.() || qual.pr_institution_name?.trim?.() || qual.pr_specialization?.trim?.() || (qual.pr_year_of_passing !== undefined && qual.pr_year_of_passing !== null && String(qual.pr_year_of_passing).trim() !== '');
        if (!hasQualData) continue;

        const qualQuery = `
                    INSERT INTO pr_employee_qualification(
          pr_company_id, pr_employee_id, pr_qualification_level,
          pr_degree_name, pr_specialization, pr_institution_name,
          pr_year_of_passing, pr_percentage, pr_created_at, pr_created_by
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `;

        const passingYear = qual.pr_year_of_passing ? parseInt(String(qual.pr_year_of_passing), 10) : null;

        await connection.query(qualQuery, [
          companyId,
          newPrEmployeeId,
          qual.pr_qualification_level,
          qual.pr_degree_name,
          qual.pr_specialization || null,
          qual.pr_institution_name,
          passingYear,
          qual.pr_percentage || null,
          now,
          currentUserId
        ]);
      }
    }

    // 5. Insert Experiences
    if (Array.isArray(data.experiences) && data.experiences.length > 0) {
      for (const exp of data.experiences) {
        const joinDate = exp.pr_joining_date && typeof exp.pr_joining_date === 'string' && exp.pr_joining_date.trim() !== '' ? exp.pr_joining_date.trim() : null;
        const exitDate = exp.pr_exit_date && typeof exp.pr_exit_date === 'string' && exp.pr_exit_date.trim() !== '' ? exp.pr_exit_date.trim() : null;
        const rawYears = exp.pr_experience_years !== undefined && exp.pr_experience_years !== null ? String(exp.pr_experience_years).trim() : '';
        const hasExpData = Boolean(
          exp.pr_company_name?.trim?.() ||
          exp.pr_department?.trim?.() ||
          exp.pr_designation?.trim?.() ||
          joinDate ||
          exitDate ||
          exp.pr_last_drawn_salary ||
          rawYears
        );
        if (!hasExpData) continue;

        const resolvedYears = rawYears || calculateExperienceYears(joinDate, exitDate) || null;
        const expQuery = `
                    INSERT INTO pr_employee_experience(
            pr_company_id, pr_employee_id, pr_company_name, pr_department,
            pr_designation, pr_joining_date, pr_exit_date, pr_last_drawn_salary,
            pr_experience_years, pr_is_relevant, pr_created_at
          ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `;
        await connection.query(expQuery, [
          companyId,
          newPrEmployeeId,
          exp.pr_company_name || '',
          exp.pr_department || null,
          exp.pr_designation || null,
          joinDate,
          exitDate,
          exp.pr_last_drawn_salary || null,
          resolvedYears,
          exp.pr_is_relevant === false || exp.pr_is_relevant === 0 ? 0 : 1,
          now
        ]);
      }
    }

    // 6. Insert Documents
    if (data.documents && data.documents.length > 0) {
      for (const doc of data.documents) {
        const docQuery = `
                    INSERT INTO pr_employee_documents(
              pr_company_id, pr_employee_id, pr_document_type,
              pr_document_number, pr_file_path, pr_uploaded_at, pr_uploaded_by
            ) VALUES(?, ?, ?, ?, ?, ?, ?)
              `;
        await connection.query(docQuery, [
          companyId,
          newPrEmployeeId,
          doc.pr_document_type,
          doc.pr_document_number || null,
          doc.pr_file_path || null,
          now,
          currentUserId
        ]);
      }
    }

    // 7. Insert Bank Details
    const bankData = Array.isArray(data.bankDetails)
      ? (data.bankDetails.length > 0 ? data.bankDetails[0] : null)
      : data.bankDetails;

    if (bankData && (bankData.pr_account_number || bankData.pr_bank_name)) {
      const bankQuery = `
                INSERT INTO pr_employee_bank_details(
                pr_company_id, pr_employee_id, pr_bank_name, pr_branch_name,
                pr_account_number, pr_ifsc_code, pr_upi_number, pr_esi_number, pr_pf_number, pr_pf_uan_number, pr_bank_code, pr_bank_type,
                pr_created_at, pr_created_by
              ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `;
      const [bankResult] = await connection.query<ResultSetHeader>(bankQuery, [
        companyId,
        newPrEmployeeId,
        bankData.pr_bank_name || null,
        bankData.pr_branch_name || null,
        bankData.pr_account_number || null,
        bankData.pr_ifsc_code || null,
        bankData.pr_upi_number || null,
        bankData.pr_esi_number || null,
        bankData.pr_pf_number || null,
        bankData.pr_pf_uan_number || null,
        bankData.pr_bank_code || null,
        bankData.pr_bank_type || null,
        now,
        currentUserId
      ]);

      const [newBankRows] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_employee_bank_details WHERE pr_bank_detail_id = ?', [bankResult.insertId]);

      await connection.query(`INSERT INTO pr_employee_bank_details_activity_logs 
        (pr_company_id, pr_employee_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [companyId, parseInt(employeeId), 'Employee Master', 'pr_employee_bank_details', oldBankData ? oldBankData.pr_bank_detail_id : bankResult.insertId, oldBankData ? 'UPDATE' : 'INSERT', oldBankData ? JSON.stringify(oldBankData) : null, JSON.stringify(newBankRows[0]), currentActorName]
      );
    } else if (oldBankData) {
      await connection.query(`INSERT INTO pr_employee_bank_details_activity_logs 
        (pr_company_id, pr_employee_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [companyId, parseInt(employeeId), 'Employee Master', 'pr_employee_bank_details', oldBankData.pr_bank_detail_id, 'DELETE', JSON.stringify(oldBankData), null, currentActorName]
      );
    }

    // 8. Insert Leave Entitlements
    const processedOldEntitlementIds = new Set<number>();
    const seenLeaveTypeKeys = new Set<string>();

    if (data.leaveEntitlements && data.leaveEntitlements.length > 0) {
      for (const entitlement of data.leaveEntitlements) {
        let leaveTypeId = parseInt(entitlement.pr_leave_type_id);
        if (isNaN(leaveTypeId)) {
          const leaveCode = (entitlement.pr_leave_code || 'CL').trim();
          const [ltRows] = await connection.query<RowDataPacket[]>(
            'SELECT pr_leave_type_id FROM pr_leave_type_master WHERE (pr_company_id = ? OR pr_company_id IS NULL) AND pr_leave_code = ? LIMIT 1',
            [companyId, leaveCode]
          );
          if (ltRows && ltRows.length > 0) {
            leaveTypeId = ltRows[0].pr_leave_type_id;
          } else {
            // Check across any company for this code
            const [anyCodeLt] = await connection.query<RowDataPacket[]>(
              'SELECT pr_leave_type_id FROM pr_leave_type_master WHERE pr_leave_code = ? LIMIT 1',
              [leaveCode]
            );
            if (anyCodeLt && anyCodeLt.length > 0) {
              leaveTypeId = anyCodeLt[0].pr_leave_type_id;
            } else {
              // Create leave type automatically to prevent duplicate fallback collision
              const [newLt] = await connection.query<ResultSetHeader>(
                `INSERT INTO pr_leave_type_master (
                  pr_company_id, pr_leave_code, pr_leave_name, pr_is_paid,
                  pr_max_per_year, pr_is_active, pr_created_at, pr_created_by
                ) VALUES (?, ?, ?, ?, ?, 1, NOW(), ?)`,
                [
                  companyId,
                  leaveCode,
                  entitlement.pr_leave_name || leaveCode,
                  entitlement.pr_is_paid_leave !== undefined ? (entitlement.pr_is_paid_leave ? 1 : 0) : 1,
                  parseFloat(entitlement.pr_max_per_year) || 12,
                  currentUserId
                ]
              );
              leaveTypeId = newLt.insertId;
              const [newLtRows] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_leave_type_master WHERE pr_leave_type_id = ? LIMIT 1', [leaveTypeId]);
              await logActivity(
                companyId,
                'Leave Type',
                'pr_leave_type_master',
                leaveTypeId,
                'INSERT',
                null,
                newLtRows[0] || { pr_leave_type_id: leaveTypeId, pr_company_id: companyId, pr_leave_code: leaveCode },
                currentUserId,
                null,
                'pr_leave_type_master_activity_logs'
              );
            }
          }
        }

        const entitlementYear = entitlement.pr_year || new Date().getFullYear();
        const leaveKey = `${leaveTypeId}-${entitlementYear}`;
        if (seenLeaveTypeKeys.has(leaveKey)) {
          continue; // Prevent duplicate leave type in the same update request
        }
        seenLeaveTypeKeys.add(leaveKey);

        const totalAllocated = parseFloat(entitlement.pr_total_allocated || entitlement.pr_max_per_year) || 0;
        const used = parseFloat(entitlement.pr_used) || 0;
        const balance = totalAllocated - used;

        const entitlementQuery = `
          INSERT INTO pr_employee_leave_entitlement(
            pr_employee_id, pr_company_id, pr_leave_type_id,
            pr_year, pr_total_allocated, pr_used, pr_balance,
            pr_created_at, pr_created_by, pr_is_active
          ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON DUPLICATE KEY UPDATE
            pr_total_allocated = VALUES(pr_total_allocated),
            pr_used = VALUES(pr_used),
            pr_balance = VALUES(pr_balance),
            pr_is_active = 1
        `;

        const [entitlementResult] = await connection.query<ResultSetHeader>(entitlementQuery, [
          newPrEmployeeId,
          companyId,
          leaveTypeId,
          entitlementYear,
          totalAllocated,
          used,
          balance,
          now,
          currentUserId,
          1
        ]);

        const oldEntitlement = oldLeaveEntitlements.find(
          (e: any) => e.pr_leave_type_id == leaveTypeId && e.pr_year == entitlementYear
        );

        if (oldEntitlement) {
          processedOldEntitlementIds.add(oldEntitlement.pr_entitlement_id);

          const insertedId = entitlementResult.insertId || oldEntitlement.pr_entitlement_id;
          const [newEntitlementRows] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_employee_leave_entitlement WHERE pr_entitlement_id = ?', [insertedId]);

          // Log UPDATE only if values actually changed
          const oldAllocated = parseFloat(oldEntitlement.pr_total_allocated) || 0;
          const oldUsed = parseFloat(oldEntitlement.pr_used) || 0;
          const oldBalance = parseFloat(oldEntitlement.pr_balance) || 0;

          if (oldAllocated !== totalAllocated || oldUsed !== used || oldBalance !== balance) {
            await connection.query(`INSERT INTO pr_employee_leave_entitlement_activity_logs 
              (pr_company_id, pr_employee_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                companyId,
                oldDbId,
                'Employee Master',
                'pr_employee_leave_entitlement',
                oldEntitlement.pr_entitlement_id,
                'UPDATE',
                JSON.stringify(oldEntitlement),
                newEntitlementRows && newEntitlementRows[0] ? JSON.stringify(newEntitlementRows[0]) : null,
                currentActorName
              ]
            );
          }
        } else {
          const insertedId = entitlementResult.insertId;
          const [newEntitlementRows] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_employee_leave_entitlement WHERE pr_entitlement_id = ?', [insertedId]);
          const entRecordId = newEntitlementRows?.[0]?.pr_entitlement_id || insertedId;
          await connection.query(`INSERT INTO pr_employee_leave_entitlement_activity_logs 
            (pr_company_id, pr_employee_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              companyId,
              oldDbId,
              'Employee Master',
              'pr_employee_leave_entitlement',
              entRecordId,
              'INSERT',
              null,
              newEntitlementRows && newEntitlementRows[0] ? JSON.stringify(newEntitlementRows[0]) : JSON.stringify({ pr_employee_id: newPrEmployeeId, pr_leave_type_id: leaveTypeId, pr_year: entitlementYear, pr_total_allocated: totalAllocated, pr_used: used, pr_balance: balance }),
              currentActorName
            ]
          );
        }
      }
    }

    // Log DELETE for any entitlements that were not re-inserted
    for (const oldEntitlement of oldLeaveEntitlements) {
      if (!processedOldEntitlementIds.has(oldEntitlement.pr_entitlement_id)) {
        await connection.query(`INSERT INTO pr_employee_leave_entitlement_activity_logs 
          (pr_company_id, pr_employee_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            companyId,
            oldDbId,
            'Employee Master',
            'pr_employee_leave_entitlement',
            oldEntitlement.pr_entitlement_id,
            'DELETE',
            JSON.stringify(oldEntitlement),
            null,
            currentActorName
          ]
        );
      }
    }

    // Insert shift assignment
    let shiftId: number | null = null;
    if (empData.pr_shift_id) {
      const parsedShiftId = parseInt(String(empData.pr_shift_id), 10);
      if (!isNaN(parsedShiftId)) {
        const [matchedShifts] = await connection.query<RowDataPacket[]>(
          'SELECT pr_shift_id FROM pr_shift_master WHERE pr_company_id = ? AND pr_shift_id = ?',
          [companyId, parsedShiftId]
        );
        if (matchedShifts.length > 0) {
          shiftId = matchedShifts[0].pr_shift_id;
        }
      }
    }
    if (!shiftId && empData.pr_shift_code) {
      const shiftCode = empData.pr_shift_code.trim();
      const shiftName = empData.pr_shift_name ? empData.pr_shift_name.trim() : shiftCode;

      // Check if shift code already exists for the company
      const [existingShifts] = await connection.query<RowDataPacket[]>(
        'SELECT pr_shift_id FROM pr_shift_master WHERE pr_company_id = ? AND pr_shift_code = ?',
        [companyId, shiftCode]
      );

      if (existingShifts.length > 0) {
        shiftId = existingShifts[0].pr_shift_id;
      } else {
        // Insert a new shift
        const [insertResult] = await connection.query<ResultSetHeader>(
          `INSERT INTO pr_shift_master (
            pr_company_id, pr_shift_code, pr_shift_name, pr_start_time, pr_end_time,
            pr_grace_in_minutes, pr_grace_out_minutes, pr_break_minutes, pr_is_night_shift, pr_is_active,
            pr_created_at, pr_created_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 1, ?, ?)`,
          [
            companyId,
            shiftCode,
            shiftName,
            empData.pr_shift_start_time || '09:00:00',
            empData.pr_shift_end_time || '18:00:00',
            parseInt(empData.pr_grace_in_minutes) || 0,
            parseInt(empData.pr_grace_out_minutes) || 0,
            empData.pr_is_night_shift ? 1 : 0,
            now,
            currentUserId
          ]
        );
        shiftId = insertResult.insertId;
        const [newShiftRows] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_shift_master WHERE pr_shift_id = ? LIMIT 1', [shiftId]);
        await logActivity(
          companyId,
          'Shift Master',
          'pr_shift_master',
          shiftId,
          'INSERT',
          null,
          newShiftRows[0] || { pr_shift_id: shiftId, pr_company_id: companyId, pr_shift_code: shiftCode, pr_shift_name: shiftName },
          currentUserId,
          null,
          'pr_shift_master_activity_logs'
        );
      }
    }

    if (shiftId) {
      const fromDate = empData.pr_date_of_joining && typeof empData.pr_date_of_joining === 'string' && empData.pr_date_of_joining.trim() !== ''
        ? empData.pr_date_of_joining
        : now.slice(0, 10);

      const [existingAssignments] = await connection.query<RowDataPacket[]>(
        'SELECT pr_shift_assignment_id FROM pr_shift_assignment WHERE pr_employee_id = ? AND pr_is_active = 1',
        [newPrEmployeeId]
      );

      if (existingAssignments.length > 0) {
        // Update first active assignment
        await connection.query(
          'UPDATE pr_shift_assignment SET pr_shift_id = ?, pr_from_date = ?, pr_to_date = ?, pr_company_id = ?, pr_updated_at = ?, pr_updated_by = ? WHERE pr_shift_assignment_id = ?',
          [shiftId, fromDate, '2099-12-31', companyId, now, currentUserId, existingAssignments[0].pr_shift_assignment_id]
        );
        // Deactivate any extra duplicate active assignments if more than one exists
        if (existingAssignments.length > 1) {
          const extraIds = existingAssignments.slice(1).map((a: any) => a.pr_shift_assignment_id);
          await connection.query(
            'UPDATE pr_shift_assignment SET pr_is_active = 0, pr_updated_at = ?, pr_updated_by = ? WHERE pr_shift_assignment_id IN (?)',
            [now, currentUserId, extraIds]
          );
        }
      } else {
        const shiftAssignmentQuery = `
          INSERT INTO pr_shift_assignment (
            pr_company_id, pr_employee_id, pr_shift_id,
            pr_from_date, pr_to_date, pr_is_temporary, pr_is_active,
            pr_created_at, pr_created_by
          ) VALUES (?, ?, ?, ?, '2099-12-31', 0, 1, ?, ?)
        `;
        const [saRes] = await connection.query<ResultSetHeader>(shiftAssignmentQuery, [
          companyId,
          newPrEmployeeId,
          shiftId,
          fromDate,
          now,
          currentUserId
        ]);
        const [newSaRows] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_shift_assignment WHERE pr_shift_assignment_id = ? LIMIT 1', [saRes.insertId]);
        await logActivity(
          companyId,
          'Shift Assignment',
          'pr_shift_assignment',
          saRes.insertId,
          'INSERT',
          null,
          newSaRows[0] || { pr_shift_assignment_id: saRes.insertId, pr_company_id: companyId, pr_employee_id: newPrEmployeeId, pr_shift_id: shiftId, pr_from_date: fromDate },
          currentUserId,
          newPrEmployeeId,
          'pr_shift_assignment_activity_logs'
        );
      }
    }

    if (shouldUpdateOt) {
      // Fetch all existing rules for this employee (ordered by active flag & effective date DESC)
      const [existingOtRules]: any = await connection.query(
        `SELECT *, DATE_FORMAT(pr_ot_date, '%Y-%m-%d') as pr_ot_date_str, DATE_FORMAT(pr_created_at, '%Y-%m-%d') as pr_created_at_str
         FROM pr_overtime_rules
         WHERE (pr_employee_id = ? OR pr_employee_id = ?) AND pr_attendance_id IS NULL
         ORDER BY pr_is_active DESC, CASE WHEN pr_ot_date IS NOT NULL THEN 0 ELSE 1 END ASC, COALESCE(DATE(pr_ot_date), DATE(pr_created_at)) DESC, pr_ot_rule_id DESC`,
        [oldPrEmployeeId, oldDbId]
      );
      const oldActiveOtRule = existingOtRules.find((r: any) => Number(r.pr_is_active) === 1) || null;
      const oldOtRule = oldActiveOtRule || (existingOtRules.length > 0 ? existingOtRules[0] : null);
      const oldActiveEffDate = oldActiveOtRule ? (formatDateYMD(oldActiveOtRule.pr_ot_date_str) || formatDateYMD(oldActiveOtRule.pr_ot_date)) : null;

      const editingOtRuleId = data.editingOtRuleId ? parseInt(String(data.editingOtRuleId), 10) : null;
      const rawOtDate = empData.pr_ot_date ? String(empData.pr_ot_date).trim().split('T')[0] : '';
      const getTodayYMD = () => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      };
      const otFromDate = rawOtDate || getTodayYMD();

      let targetRuleId: number | null = null;

      if (empData.pr_ot_applicable === 'YES') {
        const otRate = parseFloat(empData.pr_ot_rate_per_hour);
        const maxOtHours = (empData.pr_max_ot_hours !== undefined && empData.pr_max_ot_hours !== null && empData.pr_max_ot_hours !== '') ? parseFloat(empData.pr_max_ot_hours) : null;
        const minWorkingHours = (empData.pr_min_working_hours !== undefined && empData.pr_min_working_hours !== null && empData.pr_min_working_hours !== '') ? parseFloat(empData.pr_min_working_hours) : null;
        const approvalRequired = empData.pr_approval_required ? 1 : 0;
        const includePreShiftOt = empData.pr_include_pre_shift_ot ? 1 : 0;
        const otIntervalMinutes = empData.pr_ot_interval_minutes ? parseInt(empData.pr_ot_interval_minutes) : null;

        // If user clicked Edit on a specific OT rule in History, update that exact rule (including its pr_ot_date!)
        const hasCustomIndividualRate = !isNaN(otRate) && otRate > 0;
        const editedRuleRow = editingOtRuleId
          ? existingOtRules.find((r: any) => Number(r.pr_ot_rule_id) === editingOtRuleId)
          : null;
        const sameDateRule = editedRuleRow || (hasCustomIndividualRate ? existingOtRules.find((r: any) => {
          const rDate = formatDateYMD(r.pr_ot_date_str) || formatDateYMD(r.pr_ot_date);
          return rDate === otFromDate && (r.pr_ot_applicable || 'YES').toUpperCase() === 'YES';
        }) : null);

        const nowUtcForOt = new Date();
        const istTimeForOt = new Date(nowUtcForOt.getTime() + (5.5 * 60 * 60 * 1000));
        const todayStrForOt = istTimeForOt.toISOString().slice(0, 10);
        const isFutureRule = Boolean(otFromDate && otFromDate > todayStrForOt);

        if (sameDateRule && (hasCustomIndividualRate || editingOtRuleId)) {
          try {
            await connection.query(
              `UPDATE pr_overtime_rules SET
                pr_ot_applicable = 'YES',
                pr_is_active = ?,
                pr_ot_date = ?,
                pr_min_working_hours = ?,
                pr_max_ot_hours = ?,
                pr_ot_rate_per_hour = ?,
                pr_approval_required = ?,
                pr_include_pre_shift_ot = ?,
                pr_ot_interval_minutes = ?,
                pr_updated_at = ?,
                pr_updated_by = ?
               WHERE pr_ot_rule_id = ?`,
              [
                isFutureRule ? 0 : 1,
                otFromDate,
                minWorkingHours,
                maxOtHours,
                !isNaN(otRate) ? otRate : null,
                approvalRequired,
                includePreShiftOt,
                otIntervalMinutes,
                now,
                currentUserId,
                sameDateRule.pr_ot_rule_id
              ]
            );
          } catch (colErr: any) {
            if (colErr.message?.includes('pr_is_active')) {
              await connection.query(
                `UPDATE pr_overtime_rules SET
                  pr_ot_applicable = 'YES',
                  pr_ot_date = ?,
                  pr_min_working_hours = ?,
                  pr_max_ot_hours = ?,
                  pr_ot_rate_per_hour = ?,
                  pr_approval_required = ?,
                  pr_include_pre_shift_ot = ?,
                  pr_ot_interval_minutes = ?,
                  pr_updated_at = ?,
                  pr_updated_by = ?
                 WHERE pr_ot_rule_id = ?`,
                [
                  otFromDate,
                  minWorkingHours,
                  maxOtHours,
                  !isNaN(otRate) ? otRate : null,
                  approvalRequired,
                  includePreShiftOt,
                  otIntervalMinutes,
                  now,
                  currentUserId,
                  sameDateRule.pr_ot_rule_id
                ]
              );
            } else {
              throw colErr;
            }
          }
          targetRuleId = sameDateRule.pr_ot_rule_id;
        } else if (false && !isNaN(otRate) && otRate > 0) {
          // Insert new effective rule. Crucial: rules with date < otFromDate remain intact for past months!
          try {
            const [insertResult]: any = await connection.query(
              `INSERT INTO pr_overtime_rules (
                pr_company_id, pr_employee_id, pr_attendance_id,
                pr_ot_applicable, pr_is_active, pr_ot_date, pr_min_working_hours, pr_max_ot_hours,
                pr_ot_rate_per_hour, pr_approval_required, pr_include_pre_shift_ot, pr_ot_interval_minutes, pr_created_at, pr_created_by
              ) VALUES (?, ?, NULL, 'YES', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                companyId,
                newPrEmployeeId,
                isFutureRule ? 0 : 1,
                otFromDate,
                minWorkingHours,
                maxOtHours,
                !isNaN(otRate) ? otRate : null,
                approvalRequired,
                includePreShiftOt,
                otIntervalMinutes,
                now,
                currentUserId
              ]
            );
            targetRuleId = insertResult.insertId;
          } catch (colErr: any) {
            if (colErr.message?.includes('pr_is_active')) {
              const [insertResult]: any = await connection.query(
                `INSERT INTO pr_overtime_rules (
                  pr_company_id, pr_employee_id, pr_attendance_id,
                  pr_ot_applicable, pr_ot_date, pr_min_working_hours, pr_max_ot_hours,
                  pr_ot_rate_per_hour, pr_approval_required, pr_include_pre_shift_ot, pr_ot_interval_minutes, pr_created_at, pr_created_by
                ) VALUES (?, ?, NULL, 'YES', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                  companyId,
                  newPrEmployeeId,
                  otFromDate,
                  minWorkingHours,
                  maxOtHours,
                  !isNaN(otRate) ? otRate : null,
                  approvalRequired,
                  includePreShiftOt,
                  otIntervalMinutes,
                  now,
                  currentUserId
                ]
              );
              targetRuleId = insertResult.insertId;
            } else {
              throw colErr;
            }
          }
        }

        // If the rule just submitted is effective today (not a future scheduled rule),
        // THIS rule is the one the user just gave and MUST be the active rule!
        let todayEffectiveRule: any = null;
        if (!isFutureRule && targetRuleId) {
          const [savedRules]: any = await connection.query(
            `SELECT *, DATE_FORMAT(pr_ot_date, '%Y-%m-%d') as pr_ot_date_str FROM pr_overtime_rules WHERE pr_ot_rule_id = ?`,
            [targetRuleId]
          );
          if (savedRules.length > 0) todayEffectiveRule = savedRules[0];
        }

        if (!todayEffectiveRule && isFutureRule) {
          const [allCurrentRules]: any = await connection.query(
            `SELECT *, DATE_FORMAT(pr_ot_date, '%Y-%m-%d') as pr_ot_date_str, DATE_FORMAT(pr_created_at, '%Y-%m-%d') as pr_created_at_str
             FROM pr_overtime_rules
             WHERE (pr_employee_id = ? OR pr_employee_id = ?) AND pr_attendance_id IS NULL
             ORDER BY pr_is_active DESC, COALESCE(pr_updated_at, pr_created_at) DESC, pr_ot_rule_id DESC`,
            [newPrEmployeeId, oldDbId]
          );
          todayEffectiveRule = allCurrentRules.find((r: any) => {
            const rDate = formatDateYMD(r.pr_ot_date_str) || formatDateYMD(r.pr_ot_date) || '';
            return Number(r.pr_is_active) === 1 && (!rDate || rDate <= todayStrForOt) && (r.pr_ot_applicable || 'YES').toUpperCase() === 'YES';
          }) || null;
        }

        // If employee ALREADY has an active individual rule and user saved YES without entering a new custom rate,
        // keep their existing individual rule active and do NOT pull them back into the Company Rule.
        if (!todayEffectiveRule && !isFutureRule && !hasCustomIndividualRate && oldActiveOtRule && (oldActiveOtRule.pr_ot_applicable || 'YES').toUpperCase() === 'YES') {
          todayEffectiveRule = oldActiveOtRule;
        }

        // Ensure currently effective rule is active in DB, and all other rules (future scheduled and past) are inactive
        if (todayEffectiveRule) {
          try {
            await connection.query(
              `UPDATE pr_overtime_rules SET pr_is_active = 1 WHERE pr_ot_rule_id = ?`,
              [todayEffectiveRule.pr_ot_rule_id]
            );
            await connection.query(
              `UPDATE pr_overtime_rules SET pr_is_active = 0 WHERE (pr_employee_id = ? OR pr_employee_id = ?) AND pr_ot_rule_id != ? AND pr_attendance_id IS NULL`,
              [newPrEmployeeId, oldDbId, todayEffectiveRule.pr_ot_rule_id]
            );
          } catch (deactErr) {
            console.warn('Could not sync active status in pr_overtime_rules:', deactErr);
          }
        } else {
          try {
            await connection.query(
              `UPDATE pr_overtime_rules SET pr_is_active = 0 WHERE (pr_employee_id = ? OR pr_employee_id = ?) AND pr_attendance_id IS NULL`,
              [newPrEmployeeId, oldDbId]
            );
          } catch (deactErr) {
            console.warn('Could not sync active status in pr_overtime_rules:', deactErr);
          }
        }

        // Update pr_employee_master with the currently active date and status.
        // If using Company Rule (no individual rule) and user did not enter an explicit From Date, keep pr_ot_date NULL
        // so the Company Rule's own effective date governs from day 1.
        const activeEffDate = todayEffectiveRule
          ? (formatDateYMD(todayEffectiveRule.pr_ot_date_str) || formatDateYMD(todayEffectiveRule.pr_ot_date) || rawOtDate || null)
          : (rawOtDate || null);
        await connection.query(
          `UPDATE pr_employee_master SET pr_ot_applicable = 'YES', pr_ot_date = ? WHERE id = ? OR pr_employee_id = ?`,
          [activeEffDate, newPrEmployeeId, oldDbId]
        );

        // Sync active salary structure with current active rate (preserve existing rate when falling back to Company Rule)
        if (todayEffectiveRule || (!isNaN(otRate) && otRate > 0)) {
          const activeRateVal = todayEffectiveRule ? parseFloat(String(todayEffectiveRule.pr_ot_rate_per_hour || 0)) : otRate;
          await connection.query(
            `UPDATE pr_salary_structure SET pr_ot_applicable = 'YES', pr_ot_rate_per_hour = ? WHERE (pr_company_id = ? OR pr_company_id IS NULL) AND (pr_employee_id = ? OR pr_employee_id = ?) AND pr_is_active = 1`,
            [activeRateVal, companyId, newPrEmployeeId, oldDbId]
          );
        } else {
          await connection.query(
            `UPDATE pr_salary_structure SET pr_ot_applicable = 'YES' WHERE (pr_company_id = ? OR pr_company_id IS NULL) AND (pr_employee_id = ? OR pr_employee_id = ?) AND pr_is_active = 1`,
            [companyId, newPrEmployeeId, oldDbId]
          );
        }

        if (targetRuleId) {
          const [newOtRules]: any = await connection.query('SELECT * FROM pr_overtime_rules WHERE pr_ot_rule_id = ?', [targetRuleId]);
          const newOtRule = newOtRules.length > 0 ? newOtRules[0] : null;
          const { logActivity } = await import('@/lib/activity-logger');
          await logActivity(
            companyId,
            'Employee Management',
            'pr_overtime_rules',
            targetRuleId,
            oldOtRule ? 'UPDATE' : 'INSERT',
            oldOtRule || null,
            newOtRule,
            currentUserId,
            newPrEmployeeId,
            'pr_overtime_rules_activity_logs'
          );
        }
      } else {
        // empData.pr_ot_applicable === 'NO'
        // If employee never had an OT rule (e.g. default NO), do NOT insert any rule into pr_overtime_rules!
        if (oldOtRule) {
          // Employee previously had OT (YES) -> now changed to NO: preserve history as INACTIVE
          const sameDateRule = existingOtRules.find((r: any) => {
            const rDate = formatDateYMD(r.pr_ot_date_str) || formatDateYMD(r.pr_ot_date);
            return rDate === otFromDate;
          });

          if (sameDateRule) {
            try {
              await connection.query(
                `UPDATE pr_overtime_rules SET
                  pr_ot_applicable = 'NO',
                  pr_is_active = 0,
                  pr_updated_at = ?,
                  pr_updated_by = ?
                 WHERE pr_ot_rule_id = ?`,
                [now, currentUserId, sameDateRule.pr_ot_rule_id]
              );
            } catch (colErr: any) {
              if (colErr.message?.includes('pr_is_active')) {
                await connection.query(
                  `UPDATE pr_overtime_rules SET
                    pr_ot_applicable = 'NO',
                    pr_updated_at = ?,
                    pr_updated_by = ?
                   WHERE pr_ot_rule_id = ?`,
                  [now, currentUserId, sameDateRule.pr_ot_rule_id]
                );
              } else {
                throw colErr;
              }
            }
            targetRuleId = sameDateRule.pr_ot_rule_id;
          } else {
            // Insert a new disable record for otFromDate so all past date rules remain intact!
            try {
              const [insertResult]: any = await connection.query(
                `INSERT INTO pr_overtime_rules (
                  pr_company_id, pr_employee_id, pr_attendance_id,
                  pr_ot_applicable, pr_is_active, pr_ot_date,
                  pr_min_working_hours, pr_max_ot_hours, pr_ot_rate_per_hour,
                  pr_approval_required, pr_include_pre_shift_ot, pr_ot_interval_minutes,
                  pr_created_at, pr_created_by
                ) VALUES (?, ?, NULL, 'NO', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                  companyId,
                  newPrEmployeeId,
                  otFromDate,
                  oldOtRule.pr_min_working_hours,
                  oldOtRule.pr_max_ot_hours,
                  oldOtRule.pr_ot_rate_per_hour,
                  oldOtRule.pr_approval_required,
                  oldOtRule.pr_include_pre_shift_ot,
                  oldOtRule.pr_ot_interval_minutes,
                  now,
                  currentUserId
                ]
              );
              targetRuleId = insertResult.insertId;
            } catch (colErr: any) {
              if (colErr.message?.includes('pr_is_active')) {
                const [insertResult]: any = await connection.query(
                  `INSERT INTO pr_overtime_rules (
                    pr_company_id, pr_employee_id, pr_attendance_id,
                    pr_ot_applicable, pr_ot_date,
                    pr_min_working_hours, pr_max_ot_hours, pr_ot_rate_per_hour,
                    pr_approval_required, pr_include_pre_shift_ot, pr_ot_interval_minutes,
                    pr_created_at, pr_created_by
                  ) VALUES (?, ?, NULL, 'NO', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                  [
                    companyId,
                    newPrEmployeeId,
                    otFromDate,
                    oldOtRule.pr_min_working_hours,
                    oldOtRule.pr_max_ot_hours,
                    oldOtRule.pr_ot_rate_per_hour,
                    oldOtRule.pr_approval_required,
                    oldOtRule.pr_include_pre_shift_ot,
                    oldOtRule.pr_ot_interval_minutes,
                    now,
                    currentUserId
                  ]
                );
                targetRuleId = insertResult.insertId;
              } else {
                throw colErr;
              }
            }
          }
        }

        // Update pr_employee_master with 'NO' and effective date
        await connection.query(
          `UPDATE pr_employee_master SET pr_ot_applicable = 'NO', pr_ot_date = ? WHERE id = ? OR pr_employee_id = ?`,
          [otFromDate, newPrEmployeeId, oldDbId]
        );

        // Deactivate all rules for this employee in pr_overtime_rules
        try {
          await connection.query(
            `UPDATE pr_overtime_rules 
             SET pr_is_active = 0 
             WHERE (pr_employee_id = ? OR pr_employee_id = ?) 
               AND pr_attendance_id IS NULL`,
            [newPrEmployeeId, oldDbId]
          );
        } catch (deactErr) {
          console.warn('Could not deactivate all OT rules in pr_overtime_rules on disable:', deactErr);
        }

        // Sync active salary structure (set applicable to NO and clear old individual rate so Company Rule applies if re-enabled)
        await connection.query(
          `UPDATE pr_salary_structure SET pr_ot_applicable = 'NO', pr_ot_rate_per_hour = NULL WHERE (pr_company_id = ? OR pr_company_id IS NULL) AND (pr_employee_id = ? OR pr_employee_id = ?) AND pr_is_active = 1`,
          [companyId, newPrEmployeeId, oldDbId]
        );

        if (oldOtRule && targetRuleId) {
          const [newOtRules]: any = await connection.query('SELECT * FROM pr_overtime_rules WHERE pr_ot_rule_id = ?', [targetRuleId]);
          const newOtRule = newOtRules.length > 0 ? newOtRules[0] : null;
          const { logActivity } = await import('@/lib/activity-logger');
          await logActivity(
            companyId,
            'Employee Management',
            'pr_overtime_rules',
            targetRuleId,
            'UPDATE',
            oldOtRule,
            newOtRule,
            currentUserId,
            newPrEmployeeId,
            'pr_overtime_rules_activity_logs'
          );
        }
      }

      // Immediately recalculate and sync existing attendance records starting from the effective date
      // (or the earlier of old vs new active date if an active rule's start date moved forward).
      // When enabling OT ('YES') with no custom date & no custom individual rule, pass null so the Company Rule's effective date governs.
      const recalcStartDate = (empData.pr_ot_applicable === 'YES' && !rawOtDate && !targetRuleId && !oldActiveEffDate)
        ? null
        : ((oldActiveEffDate && otFromDate && oldActiveEffDate < otFromDate) ? oldActiveEffDate : otFromDate);
      try {
        const { recalculateEmployeeAttendanceOvertime } = await import('@/lib/shift-attendance');
        await recalculateEmployeeAttendanceOvertime(
          connection,
          companyId,
          newPrEmployeeId,
          oldDbId,
          empData.pr_ot_applicable,
          recalcStartDate
        );
      } catch (syncErr) {
        console.error('Failed to immediately sync attendance OT:', syncErr);
      }
    } else if (effectiveMasterOt !== null && effectiveMasterOt !== (oldEmpRows[0].pr_ot_applicable || 'NO').toUpperCase()) {
      const todayYMD = new Date().toISOString().slice(0, 10);
      const [indRules]: any = await connection.query(
        `SELECT pr_ot_rule_id, pr_ot_applicable, pr_is_active, pr_ot_rate_per_hour, pr_max_ot_hours, pr_min_working_hours, pr_ot_interval_minutes
         FROM pr_overtime_rules 
         WHERE (pr_employee_id = ? OR pr_employee_id = ?) AND pr_attendance_id IS NULL
         ORDER BY pr_is_active DESC, COALESCE(pr_updated_at, pr_created_at) DESC, pr_ot_rule_id DESC`,
        [newPrEmployeeId, oldDbId]
      );
      const configuredIndRule = indRules.find((r: any) =>
        Number(r.pr_ot_rate_per_hour || 0) > 0 ||
        Number(r.pr_max_ot_hours || 0) > 0 ||
        Number(r.pr_min_working_hours || 0) > 0 ||
        Number(r.pr_ot_interval_minutes || 0) > 0
      ) || null;

      if (effectiveMasterOt === 'YES') {
        const [activeIndRows]: any = await connection.query(
          `SELECT pr_ot_rate_per_hour FROM pr_overtime_rules
           WHERE pr_company_id = ? AND (pr_employee_id = ? OR pr_employee_id = ?) AND pr_attendance_id IS NULL AND pr_is_active = 1
           ORDER BY pr_ot_date DESC, pr_ot_rule_id DESC LIMIT 1`,
          [companyId, newPrEmployeeId, oldDbId]
        ).catch(() => [[]]);
        let effectiveOtRate: number | null = activeIndRows?.[0] ? activeIndRows[0].pr_ot_rate_per_hour : null;
        if (!activeIndRows?.[0]) {
          // No active individual rule: reset pr_ot_date to NULL so Company Rule effective date applies by default
          await connection.query(
            `UPDATE pr_employee_master SET pr_ot_date = NULL WHERE id = ? OR pr_employee_id = ?`,
            [oldDbId, newPrEmployeeId]
          ).catch(() => {});
          const [compRuleRows]: any = await connection.query(
            `SELECT pr_ot_rate_per_hour FROM pr_overtime_rules
             WHERE pr_company_id = ? AND pr_employee_id IS NULL AND pr_attendance_id IS NULL AND pr_is_active = 1
             ORDER BY pr_ot_date DESC, pr_ot_rule_id DESC LIMIT 1`,
            [companyId]
          ).catch(() => [[]]);
          if (compRuleRows?.[0] && compRuleRows[0].pr_ot_rate_per_hour !== undefined) {
            effectiveOtRate = compRuleRows[0].pr_ot_rate_per_hour;
          }
        }
        await connection.query(
          `UPDATE pr_salary_structure 
           SET pr_ot_applicable = 'YES', pr_ot_rate_per_hour = ? 
           WHERE (pr_company_id = ? OR pr_company_id IS NULL) AND (pr_employee_id = ? OR pr_employee_id = ?) AND pr_is_active = 1`,
          [effectiveOtRate, companyId, newPrEmployeeId, oldDbId]
        ).catch(() => {});
      } else {
        await connection.query(
          `UPDATE pr_salary_structure 
           SET pr_ot_applicable = 'NO', pr_ot_rate_per_hour = NULL 
           WHERE (pr_company_id = ? OR pr_company_id IS NULL) AND (pr_employee_id = ? OR pr_employee_id = ?) AND pr_is_active = 1`,
          [companyId, newPrEmployeeId, oldDbId]
        ).catch(() => {});

        if (indRules.length > 0) {
          await connection.query(
            `UPDATE pr_overtime_rules 
             SET pr_is_active = 0, pr_ot_applicable = 'NO', pr_updated_at = ?, pr_updated_by = ? 
             WHERE (pr_employee_id = ? OR pr_employee_id = ?) AND pr_attendance_id IS NULL`,
            [now, currentUserId, newPrEmployeeId, oldDbId]
          );
        }
      }

      try {
        const { recalculateEmployeeAttendanceOvertime } = await import('@/lib/shift-attendance');
        await recalculateEmployeeAttendanceOvertime(
          connection,
          companyId,
          newPrEmployeeId,
          oldDbId,
          effectiveMasterOt,
          effectiveMasterOt === 'NO' ? todayYMD : null
        );
      } catch (syncErr) {
        console.error('Failed to immediately sync attendance OT from Personal Info:', syncErr);
      }
    }


    // Insert or update salary structure if provided
    if (data.salaryStructure && (data.salaryStructure.pr_ctc_monthly || data.salaryStructure.pr_ctc_annual || data.salaryStructure.pr_hourly_rate || data.salaryStructure.pr_daily_rate || data.salaryStructure.pr_weekly_rate)) {
      const ss = data.salaryStructure;
      const salaryType = ss.pr_salary_type || empData.pr_salary_type || (ss.pr_hourly_rate ? 'HOURLY' : ss.pr_daily_rate ? 'DAILY' : ss.pr_weekly_rate ? 'WEEKLY' : 'MONTHLY');
      await connection.query('UPDATE pr_salary_structure SET pr_is_active = 0 WHERE pr_employee_id = ? AND (pr_company_id = ? OR pr_company_id IS NULL)', [newPrEmployeeId, companyId]);
      const salaryQuery = `
        INSERT INTO pr_salary_structure (
          pr_company_id, pr_employee_id, pr_salary_type, pr_ctc_annual, pr_ctc_monthly, pr_tax_regime,
          pr_basic_percent, pr_hra_percent, pr_da_percent, pr_lta_percent,
          pr_special_allowance_percent, pr_bonus_percent, pr_pf_percent, pr_pf_amount,
          pr_pf_include_attendance, pr_esi_percent, pr_esi_include_attendance, pr_professional_tax, pr_tds, pr_split_amount, pr_total_ctc,
          pr_daily_rate, pr_hourly_rate, pr_weekly_rate,
          pr_effective_from, pr_effective_to, pr_is_active, pr_created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NOW())
      `;
      const [ssRes] = await connection.query<ResultSetHeader>(salaryQuery, [
        companyId,
        newPrEmployeeId,
        salaryType,
        ss.pr_ctc_annual || 0,
        ss.pr_ctc_monthly || 0,
        ss.pr_tax_regime || 'NEW',
        ss.pr_basic_percent || 0,
        ss.pr_hra_percent || 0,
        ss.pr_da_percent || 0,
        ss.pr_lta_percent || 0,
        ss.pr_special_allowance_percent || 0,
        ss.pr_bonus_percent || 0,
        ss.pr_pf_percent || 0,
        ss.pr_pf_amount || 0,
        ss.pr_pf_include_attendance !== undefined ? ss.pr_pf_include_attendance : 1,
        ss.pr_esi_percent || 0,
        ss.pr_esi_include_attendance !== undefined ? ss.pr_esi_include_attendance : 1,
        ss.pr_professional_tax || 0,
        ss.pr_tds || 0,
        ss.pr_split_amount || 0,
        ss.pr_total_ctc || ss.pr_ctc_monthly || null,
        ss.pr_daily_rate || null,
        ss.pr_hourly_rate || null,
        ss.pr_weekly_rate || null,
        ss.pr_effective_from || null,
        ss.pr_effective_to || null
      ]);
      const [newSsRows] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_salary_structure WHERE pr_salary_structure_id = ? LIMIT 1', [ssRes.insertId]);
      await logActivity(
        companyId,
        'Employee Management',
        'pr_salary_structure',
        ssRes.insertId,
        'INSERT',
        null,
        newSsRows[0] || ss,
        currentUserId,
        newPrEmployeeId,
        'pr_salary_structure_activity_logs'
      );
    }

    await connection.commit();

    try {
      const [newEmpRows] = await connection.query<RowDataPacket[]>(
        'SELECT * FROM pr_employee_master WHERE id = ? LIMIT 1',
        [oldDbId]
      );
      const newEmpData = newEmpRows[0] || null;
      const empIgnored = new Set(['pr_updated_at', 'pr_updated_by', 'pr_created_at', 'pr_created_by']);
      if (newEmpData && normalizeChildRecordForDiff(oldEmpRows[0], empIgnored) !== normalizeChildRecordForDiff(newEmpData, empIgnored)) {
        await logActivity(
          companyId,
          'Employee Management',
          'pr_employee_master',
          oldDbId,
          'UPDATE',
          oldEmpRows[0],
          newEmpData,
          currentUserId,
          newPrEmployeeId,
          'pr_employee_master_activity_logs'
        );
      }

      const [newAddresses] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_employee_address WHERE pr_employee_id = ?', [newPrEmployeeId]);
      const [newQualifications] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_employee_qualification WHERE pr_employee_id = ?', [newPrEmployeeId]);
      const [newExperiences] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_employee_experience WHERE pr_employee_id = ?', [newPrEmployeeId]);
      const [newDocuments] = await connection.query<RowDataPacket[]>('SELECT * FROM pr_employee_documents WHERE pr_employee_id = ?', [newPrEmployeeId]);

      await diffAndLogChildRows({
        companyId,
        employeeId: newPrEmployeeId,
        changedBy: currentUserId,
        tableName: 'pr_employee_address',
        logTableName: 'pr_employee_address_activity_logs',
        pkField: 'pr_address_id',
        oldRows: oldAddresses,
        newRows: newAddresses,
      });
      await diffAndLogChildRows({
        companyId,
        employeeId: newPrEmployeeId,
        changedBy: currentUserId,
        tableName: 'pr_employee_qualification',
        logTableName: 'pr_employee_qualification_activity_logs',
        pkField: 'pr_qualification_id',
        oldRows: oldQualifications,
        newRows: newQualifications,
      });
      await diffAndLogChildRows({
        companyId,
        employeeId: newPrEmployeeId,
        changedBy: currentUserId,
        tableName: 'pr_employee_experience',
        logTableName: 'pr_employee_experience_activity_logs',
        pkField: 'pr_experience_id',
        oldRows: oldExperiences,
        newRows: newExperiences,
      });
      await diffAndLogChildRows({
        companyId,
        employeeId: newPrEmployeeId,
        changedBy: currentUserId,
        tableName: 'pr_employee_documents',
        logTableName: 'pr_employee_documents_activity_logs',
        pkField: 'pr_document_id',
        oldRows: oldDocuments,
        newRows: newDocuments,
      });
    } catch (logErr) {
      console.warn('[Employee PUT] Activity log warning:', logErr);
    }

    // Check if an active shift is assigned to the employee
    const [assignedShift] = await connection.query<RowDataPacket[]>(
      'SELECT pr_shift_id FROM pr_shift_assignment WHERE pr_employee_id = ? AND pr_is_active = 1 LIMIT 1',
      [newPrEmployeeId]
    );
    const hasActiveShift = (assignedShift.length > 0 && assignedShift[0].pr_shift_id) || Boolean(empData?.pr_shift_id && String(empData.pr_shift_id).trim());

    let warning: string | undefined = undefined;
    if (!hasActiveShift) {
      const isPreShiftEnabled = Boolean(
        data.isOtUpdate
          ? (data.otDetails?.pr_include_pre_shift_ot ?? empData?.pr_include_pre_shift_ot)
          : empData?.pr_include_pre_shift_ot
      );
      if (isPreShiftEnabled) {
        warning = "Shift is needed one for Pre-shift assign.";
      } else if (data.isOtUpdate) {
        warning = "Shift is not assigned to this employee.\n\nOT settings have been saved successfully, but please assign a shift to this employee so overtime hours can be accurately calculated from attendance punch records.";
      }
    }

    return NextResponse.json({
      success: true,
      message: data.isOtUpdate ? "OT settings saved successfully" : "Employee updated successfully",
      employeeCode: finalEmployeeCode,
      hasShiftAssigned: !!hasActiveShift,
      warning
    });

  } catch (error: any) {
    await connection.rollback();
    console.error("Update employee error:", error);
    return NextResponse.json(
      { success: false, message: error.message },
      { status: 500 }
    );
  } finally {
    connection.release();
  }
}

export async function DELETE(request: Request) {
  const connection = await pool.getConnection();

  try {
    const url = new URL(request.url);
    const employeeId = url.pathname.split("/").pop();

    if (!employeeId) {
      return NextResponse.json({ message: "Employee ID missing" }, { status: 400 });
    }

    // 🔒 Security: Verify back-end permissions before deleting
    const { verifyAuth, checkPermission } = await import('@/app/api/utils/auth');
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated || !user) {
      return NextResponse.json({ message: "Unauthenticated" }, { status: 401 });
    }

    const isAllowed = await checkPermission(user.userId, 'EMPLOYEE', 'delete');
    if (!isAllowed) {
      console.warn(`[RBAC/API] User ${user.username} (ID: ${user.userId}) attempted unauthorized deletion of employee ${employeeId}`);
      return NextResponse.json({
        success: false,
        message: "Action denied: You do not have permission to delete employee records."
      }, { status: 403 });
    }

    const deleteActorName = (await resolveChangedByName(user.username || user.userId)) || 'SYSTEM';
    await connection.beginTransaction();
    await connection.query('SET FOREIGN_KEY_CHECKS = 0');

    // Fetch old pr_employee_id and primary key before delete (needed to delete child records)
    const numericId = !isNaN(Number(employeeId)) ? parseInt(employeeId) : -1;
    const [empDetails] = await connection.query<RowDataPacket[]>(
      'SELECT * FROM pr_employee_master WHERE id = ? OR pr_employee_id = ? OR pr_employee_code = ?',
      [numericId, numericId, employeeId]
    );
    if (!empDetails || empDetails.length === 0) {
      await connection.query('SET FOREIGN_KEY_CHECKS = 1');
      await connection.rollback();
      return NextResponse.json({ success: false, message: "Employee not found." }, { status: 404 });
    }
    const primaryId = empDetails[0].id;
    const oldPrEmployeeId = empDetails[0].pr_employee_id || primaryId;

    // Helper to safely execute delete/log queries even if optional or newly added tables don't exist yet
    const safeQuery = async (sql: string, params: any[] = []) => {
      try {
        return await connection.query(sql, params);
      } catch (err: any) {
        if (err.code === 'ER_NO_SUCH_TABLE' || err.errno === 1146) {
          console.warn(`[Delete Employee] Skipping non-existent table: ${err.sqlMessage || err.message}`);
          return [[] as any, [] as any];
        }
        throw err;
      }
    };

    // Fetch old overtime rules before deleting to log it
    let oldOtRules: any[] = [];
    try {
      const [otRows]: any = await connection.query('SELECT * FROM pr_overtime_rules WHERE pr_employee_id = ? AND pr_attendance_id IS NULL', [oldPrEmployeeId]);
      oldOtRules = otRows || [];
    } catch (err: any) {
      if (err.code !== 'ER_NO_SUCH_TABLE' && err.errno !== 1146) throw err;
    }

    // Delete existing child records using the business key
    await safeQuery('DELETE FROM pr_users WHERE pr_employee_id = ?', [oldPrEmployeeId]);

    for (const oldOtRule of oldOtRules) {
      await safeQuery(`INSERT INTO pr_overtime_rules_activity_logs 
          (pr_company_id, pr_employee_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [empDetails[0].pr_company_id, parseInt(employeeId), 'Employee Master', 'pr_overtime_rules', oldOtRule.pr_ot_rule_id, 'DELETE', JSON.stringify(oldOtRule), null, deleteActorName]
      );
    }

    await safeQuery('DELETE FROM pr_overtime_rules WHERE pr_employee_id = ?', [oldPrEmployeeId]);
    await safeQuery('DELETE FROM pr_leave_allocation WHERE pr_employee_id = ?', [oldPrEmployeeId]);
    await safeQuery(`INSERT INTO pr_leave_allocation_activity_logs 
      (pr_company_id, pr_employee_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [empDetails[0].pr_company_id, parseInt(employeeId), 'Employee Master', 'pr_leave_allocation', oldPrEmployeeId, 'DELETE', JSON.stringify({ employee_id: oldPrEmployeeId, note: 'Deleted due to employee deletion' }), null, deleteActorName]
    );
    await safeQuery('DELETE FROM pr_incentive WHERE pr_employee_id = ?', [oldPrEmployeeId]);
    await safeQuery(`INSERT INTO pr_incentive_activity_logs 
      (pr_company_id, pr_employee_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [empDetails[0].pr_company_id, parseInt(employeeId), 'Employee Master', 'pr_incentive', oldPrEmployeeId, 'DELETE', JSON.stringify({ employee_id: oldPrEmployeeId, note: 'Deleted due to employee deletion' }), null, deleteActorName]
    );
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

    // Fetch actual bank detail data before deleting
    let oldBankRows: any[] = [];
    try {
      const [bankRows]: any = await connection.query<RowDataPacket[]>('SELECT * FROM pr_employee_bank_details WHERE pr_employee_id = ?', [oldPrEmployeeId]);
      oldBankRows = bankRows || [];
    } catch (err: any) {
      if (err.code !== 'ER_NO_SUCH_TABLE' && err.errno !== 1146) throw err;
    }
    const oldBankData = oldBankRows.length > 0 ? oldBankRows[0] : null;
    const oldBankId = oldBankData ? oldBankData.pr_bank_detail_id : oldPrEmployeeId;

    await safeQuery('DELETE FROM pr_employee_bank_details WHERE pr_employee_id = ?', [oldPrEmployeeId]);

    if (oldBankData) {
      await safeQuery(`INSERT INTO pr_employee_bank_details_activity_logs 
        (pr_company_id, pr_employee_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [empDetails[0].pr_company_id, parseInt(employeeId), 'Employee Master', 'pr_employee_bank_details', oldBankId, 'DELETE', JSON.stringify(oldBankData), null, deleteActorName]
      );
    }
    await safeQuery('DELETE FROM pr_employee_leave_entitlement WHERE pr_employee_id = ?', [oldPrEmployeeId]);
    await safeQuery(`INSERT INTO pr_employee_leave_entitlement_activity_logs 
      (pr_company_id, pr_employee_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [empDetails[0].pr_company_id, parseInt(employeeId), 'Employee Master', 'pr_employee_leave_entitlement', oldPrEmployeeId, 'DELETE', JSON.stringify({ employee_id: oldPrEmployeeId, note: 'Deleted due to employee deletion' }), null, deleteActorName]
    );
    await safeQuery('DELETE FROM pr_employee_itd WHERE pr_employee_id = ?', [oldPrEmployeeId]);
    await safeQuery(`INSERT INTO pr_employee_itd_activity_logs 
      (pr_company_id, pr_employee_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [empDetails[0].pr_company_id, parseInt(employeeId), 'Employee Master', 'pr_employee_itd', oldPrEmployeeId, 'DELETE', JSON.stringify({ employee_id: oldPrEmployeeId, note: 'Deleted due to employee deletion' }), null, deleteActorName]
    );
    await safeQuery('DELETE FROM pr_permission_entry WHERE pr_employee_id = ?', [oldPrEmployeeId]);
    await safeQuery('DELETE FROM pr_leave_request WHERE pr_employee_id = ?', [oldPrEmployeeId]);
    await safeQuery(`INSERT INTO pr_leave_request_activity_logs 
      (pr_company_id, pr_employee_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [empDetails[0].pr_company_id, parseInt(employeeId), 'Employee Master', 'pr_leave_request', oldPrEmployeeId, 'DELETE', JSON.stringify({ employee_id: oldPrEmployeeId, note: 'Deleted due to employee deletion' }), null, deleteActorName]
    );
    await safeQuery('DELETE FROM pr_attendance WHERE pr_employee_id = ?', [oldPrEmployeeId]);
    await safeQuery('DELETE FROM pr_payroll WHERE pr_employee_id = ?', [oldPrEmployeeId]);
    await safeQuery('DELETE FROM pr_salary_structure WHERE pr_employee_id = ? AND (pr_company_id = ? OR pr_company_id IS NULL)', [oldPrEmployeeId, empDetails[0].pr_company_id]);
    await safeQuery(`INSERT INTO pr_salary_structure_activity_logs 
      (pr_company_id, pr_employee_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [empDetails[0].pr_company_id, parseInt(employeeId), 'Employee Master', 'pr_salary_structure', oldPrEmployeeId, 'DELETE', JSON.stringify({ employee_id: oldPrEmployeeId, note: 'Deleted due to employee deletion' }), null, deleteActorName]
    );
    await safeQuery('DELETE FROM pr_shift_assignment WHERE pr_employee_id = ?', [oldPrEmployeeId]);
    await safeQuery(`INSERT INTO pr_shift_assignment_activity_logs 
      (pr_company_id, pr_employee_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [empDetails[0].pr_company_id, parseInt(employeeId), 'Employee Master', 'pr_shift_assignment', oldPrEmployeeId, 'DELETE', JSON.stringify({ employee_id: oldPrEmployeeId, note: 'Deleted due to employee deletion' }), null, deleteActorName]
    );
    await safeQuery('DELETE FROM pr_employee_transfer_history WHERE pr_employee_id = ? OR pr_employee_id = ?', [primaryId, oldPrEmployeeId]);
    await safeQuery(`INSERT INTO pr_employee_transfer_history_activity_logs 
      (pr_company_id, pr_employee_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [empDetails[0].pr_company_id, primaryId, 'Employee Master', 'pr_employee_transfer_history', String(primaryId), 'DELETE', JSON.stringify({ employee_id: primaryId, pr_employee_id: oldPrEmployeeId, note: 'Deleted due to employee deletion' }), null, deleteActorName]
    );

    // Delete Employee Master
    await connection.query('DELETE FROM pr_employee_master WHERE id = ? OR pr_employee_id = ?', [primaryId, oldPrEmployeeId]);

    await connection.query('SET FOREIGN_KEY_CHECKS = 1');
    await connection.commit();

    try {
      const deletedBy = user.userId ? String(user.userId) : (user.username || 'SYSTEM');
      const empCompanyId = empDetails[0].pr_company_id;
      await logActivity(
        empCompanyId,
        'Employee Master',
        'pr_employee_master',
        primaryId,
        'DELETE',
        empDetails[0],
        null,
        deletedBy,
        oldPrEmployeeId,
        'pr_employee_master_activity_logs'
      );
      for (const trip of oldTripRows || []) {
        await logActivity(empCompanyId, 'Driver Trips', 'pr_trip_master', trip.pr_trip_id, 'DELETE', trip, null, deletedBy, oldPrEmployeeId, 'pr_trip_master_activity_logs');
      }
      for (const addr of oldAddrRows || []) {
        await logActivity(empCompanyId, 'Employee Master', 'pr_employee_address', addr.pr_address_id, 'DELETE', addr, null, deletedBy, oldPrEmployeeId, 'pr_employee_address_activity_logs');
      }
      for (const qual of oldQualRows || []) {
        await logActivity(empCompanyId, 'Employee Master', 'pr_employee_qualification', qual.pr_qualification_id, 'DELETE', qual, null, deletedBy, oldPrEmployeeId, 'pr_employee_qualification_activity_logs');
      }
      for (const exp of oldExpRows || []) {
        await logActivity(empCompanyId, 'Employee Master', 'pr_employee_experience', exp.pr_experience_id, 'DELETE', exp, null, deletedBy, oldPrEmployeeId, 'pr_employee_experience_activity_logs');
      }
      for (const doc of oldDocRows || []) {
        await logActivity(empCompanyId, 'Employee Master', 'pr_employee_documents', doc.pr_document_id, 'DELETE', doc, null, deletedBy, oldPrEmployeeId, 'pr_employee_documents_activity_logs');
      }
    } catch (logErr) {
      console.warn('[Employee DELETE] Activity log warning:', logErr);
    }

    return NextResponse.json({
      success: true,
      message: "Employee deleted successfully"
    });

  } catch (error: any) {
    try {
      await connection.query('SET FOREIGN_KEY_CHECKS = 1');
    } catch (_) { }
    await connection.rollback();
    console.error("Delete employee error:", error);
    return NextResponse.json(
      { success: false, message: error.message },
      { status: 500 }
    );
  } finally {
    connection.release();
  }
}

export async function PATCH(request: Request) {
  const { verifyAuth, checkPermission } = await import('@/app/api/utils/auth');
  const { authenticated, user } = verifyAuth(request as any);
  if (!authenticated) {
    return NextResponse.json({ message: "Unauthorized access" }, { status: 401 });
  }

  const hasPermissionFlag = await checkPermission(user, 'EMPLOYEE', 'edit');
  if (!hasPermissionFlag) {
    return NextResponse.json({ message: "Permission Denied: Cannot edit employee" }, { status: 403 });
  }

  const connection = await pool.getConnection();

  try {
    const url = new URL(request.url);
    const employeeId = url.pathname.replace(/\/+$/, "").split("/").pop();

    if (!employeeId) {
      return NextResponse.json({ message: "Employee ID missing" }, { status: 400 });
    }

    const data = await request.json();
    const numericId = !isNaN(Number(employeeId)) ? parseInt(employeeId) : -1;

    // Fetch employee
    const [empRows]: any = await connection.query(
      `SELECT id, pr_employee_id, pr_company_id, pr_first_name, pr_last_name, pr_ot_applicable, pr_ot_date 
       FROM pr_employee_master 
       WHERE id = ? OR pr_employee_id = ? 
       LIMIT 1`,
      [numericId, employeeId]
    );

    if (!empRows || empRows.length === 0) {
      return NextResponse.json({ success: false, message: "Employee not found" }, { status: 404 });
    }

    const emp = empRows[0];
    const targetPrEmpId = emp.pr_employee_id;
    const targetDbId = emp.id;
    const companyId = emp.pr_company_id;
    const currentUserId = user.userId ? String(user.userId) : (user.username || 'SYSTEM');
    const currentActorName = (await resolveChangedByName(user.username || currentUserId)) || currentUserId;

    await connection.beginTransaction();

    if (data.pr_ot_applicable !== undefined) {
      const newOtApplicable = String(data.pr_ot_applicable).toUpperCase().trim() === 'YES' ? 'YES' : 'NO';
      const todayYMD = new Date().toISOString().slice(0, 10);

      // Check if employee has an active individual rule in pr_overtime_rules
      const [indRules]: any = await connection.query(
        `SELECT pr_ot_rule_id, pr_ot_applicable, pr_is_active, pr_ot_rate_per_hour, pr_ot_date 
         FROM pr_overtime_rules 
         WHERE (pr_employee_id = ? OR pr_employee_id = ?) AND pr_attendance_id IS NULL
         ORDER BY pr_is_active DESC, COALESCE(pr_updated_at, pr_created_at) DESC, pr_ot_rule_id DESC`,
        [targetPrEmpId, targetDbId]
      );

      const ratedIndRule = indRules.find((r: any) => Number(r.pr_ot_rate_per_hour || 0) > 0) || null;
      const hasIndividualRule = Boolean(ratedIndRule);

      if (newOtApplicable === 'YES') {
        // Look up effective OT rate: active individual rule if one exists, otherwise active Company OT Rule
        const activeIndRule = indRules.find((r: any) => Number(r.pr_is_active) === 1) || null;

        // Update pr_employee_master (when no active individual rule, clear pr_ot_date so Company Rule effective date applies by default)
        await connection.query(
          `UPDATE pr_employee_master 
           SET pr_ot_applicable = 'YES', 
               ${activeIndRule ? '' : 'pr_ot_date = NULL,'}
               pr_updated_at = NOW(), 
               pr_updated_by = ? 
           WHERE id = ? OR pr_employee_id = ?`,
          [currentUserId, targetDbId, targetPrEmpId]
        );

        let effectiveOtRate: number | null = activeIndRule ? activeIndRule.pr_ot_rate_per_hour : null;
        if (!activeIndRule) {
          const [compRuleRows]: any = await connection.query(
            `SELECT pr_ot_rate_per_hour FROM pr_overtime_rules
             WHERE pr_company_id = ? AND pr_employee_id IS NULL AND pr_attendance_id IS NULL AND pr_is_active = 1
             ORDER BY pr_ot_date DESC, pr_ot_rule_id DESC LIMIT 1`,
            [emp.pr_company_id]
          ).catch(() => [[]]);
          if (compRuleRows?.[0] && compRuleRows[0].pr_ot_rate_per_hour !== undefined) {
            effectiveOtRate = compRuleRows[0].pr_ot_rate_per_hour;
          }
        }

        // Update pr_salary_structure (never reactivate inactive pr_is_active = 0 individual rules)
        await connection.query(
          `UPDATE pr_salary_structure 
           SET pr_ot_applicable = 'YES', pr_ot_rate_per_hour = ? 
           WHERE (pr_company_id = ? OR pr_company_id IS NULL) AND (pr_employee_id = ? OR pr_employee_id = ?) AND pr_is_active = 1`,
          [effectiveOtRate, companyId, targetPrEmpId, targetDbId]
        );
      } else {
        // newOtApplicable === 'NO'
        // Update pr_employee_master
        await connection.query(
          `UPDATE pr_employee_master 
           SET pr_ot_applicable = 'NO', 
               pr_updated_at = NOW(), 
               pr_updated_by = ? 
           WHERE id = ? OR pr_employee_id = ?`,
          [currentUserId, targetDbId, targetPrEmpId]
        );

        // Update pr_salary_structure
        await connection.query(
          `UPDATE pr_salary_structure 
           SET pr_ot_applicable = 'NO', pr_ot_rate_per_hour = NULL 
           WHERE (pr_company_id = ? OR pr_company_id IS NULL) AND (pr_employee_id = ? OR pr_employee_id = ?) AND pr_is_active = 1`,
          [companyId, targetPrEmpId, targetDbId]
        );

        // Deactivate individual rules
        if (indRules.length > 0) {
          await connection.query(
            `UPDATE pr_overtime_rules 
             SET pr_is_active = 0, pr_ot_applicable = 'NO', pr_updated_at = NOW(), pr_updated_by = ? 
             WHERE (pr_employee_id = ? OR pr_employee_id = ?) AND pr_attendance_id IS NULL`,
            [currentUserId, targetPrEmpId, targetDbId]
          );
        }
      }

      try {
        const { recalculateEmployeeAttendanceOvertime } = await import('@/lib/shift-attendance');
        await recalculateEmployeeAttendanceOvertime(
          connection,
          companyId,
          targetPrEmpId,
          targetDbId,
          newOtApplicable,
          newOtApplicable === 'NO' ? todayYMD : null
        );
      } catch (syncErr) {
        console.error('Failed to sync attendance OT in PATCH:', syncErr);
      }

      await connection.commit();

      // Log activity
      try {
        await logActivity(
          companyId,
          'Employee Management',
          'pr_employee_master',
          targetDbId,
          'UPDATE',
          { pr_ot_applicable: emp.pr_ot_applicable },
          { pr_ot_applicable: newOtApplicable },
          currentUserId,
          targetPrEmpId,
          'pr_employee_master_activity_logs'
        );
      } catch (_) {}

      return NextResponse.json({
        success: true,
        message: newOtApplicable === 'YES' 
          ? (hasIndividualRule ? 'OT enabled. Individual OT rule will apply.' : 'OT enabled. Company OT rule will apply.')
          : 'OT disabled.',
        pr_ot_applicable: newOtApplicable,
        ruleType: hasIndividualRule ? 'individual' : 'company'
      });
    }

    await connection.commit();
    return NextResponse.json({ success: true, message: "Nothing updated" });

  } catch (error: any) {
    await connection.rollback();
    console.error("PATCH employee error:", error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  } finally {
    connection.release();
  }
}
