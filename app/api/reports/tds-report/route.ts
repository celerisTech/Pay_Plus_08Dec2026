import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader } from '@/lib/db';
import { verifyAuth, checkPermission } from '../../utils/auth';
import { formatEmployeeName } from '@/lib/utils/employeeFilter';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';
import { logActivity } from '@/lib/activity-logger';
import {
  getEligibleReportEmployees,
  prepareReportContext,
  resolveReportPreparationSummary,
  selectAuthoritativePreparedRows,
} from '@/lib/report-preparation';

export const dynamic = 'force-dynamic';

interface MonthlyTdsRecord {
  emp_db_id: number;
  pr_employee_id: string | number;
  pr_employee_code: string;
  employee_name: string;
  pr_pan_number: string;
  pr_department_id: number | null;
  pr_department_name: string;
  pr_designation_name: string;
  pr_gross_salary: number;
  payroll_tds: number;
  manual_tds: number;
  total_tds: number;
  pr_net_salary: number;
  challan_no: string;
  challan_date: string;
  is_calculated: boolean;
  calculation_status: 'LOCKED' | 'NOT_CALCULATED';
}

interface LedgerTdsRecord {
  emp_db_id: number;
  pr_employee_id: string | number;
  pr_employee_code: string;
  employee_name: string;
  pr_pan_number: string;
  pr_department_id: number | null;
  pr_department_name: string;
  months: Record<string, number>;
  fy_total: number;
}

let tdsSchemaEnsured = false;

async function ensureTdsSchema(): Promise<void> {
  if (tdsSchemaEnsured) return;
  try {
    const [panCols] = await pool.query<RowDataPacket[]>(
      `SELECT COLUMN_NAME
       FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME = 'pr_employee_master'
         AND COLUMN_NAME = 'pr_pan_number'
       LIMIT 1`
    );
    if (panCols.length === 0) {
      await pool.query(
        `ALTER TABLE pr_employee_master ADD COLUMN pr_pan_number VARCHAR(20) NULL DEFAULT NULL`
      );
    }

    const [tanCols] = await pool.query<RowDataPacket[]>(
      `SELECT COLUMN_NAME
       FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME = 'pr_company_master'
         AND COLUMN_NAME = 'pr_tan_number'
       LIMIT 1`
    );
    if (tanCols.length === 0) {
      await pool.query(
        `ALTER TABLE pr_company_master ADD COLUMN pr_tan_number VARCHAR(20) NULL DEFAULT NULL`
      );
    }

    await pool.query(`
      CREATE TABLE IF NOT EXISTS pr_tds_challan (
        id INT AUTO_INCREMENT PRIMARY KEY,
        pr_company_id INT NOT NULL,
        pr_payroll_month VARCHAR(7) NOT NULL,
        pr_employee_id INT NULL DEFAULT NULL,
        pr_challan_no VARCHAR(64) NULL DEFAULT NULL,
        pr_challan_date DATE NULL DEFAULT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_tds_challan_lookup (pr_company_id, pr_payroll_month, pr_employee_id)
      )
    `);
    tdsSchemaEnsured = true;
  } catch (err) {
    console.error('Error ensuring TDS schema:', err);
  }
}

function getDefaultFyStartYear(now: Date): number {
  const month = now.getMonth() + 1;
  return month >= 4 ? now.getFullYear() : now.getFullYear() - 1;
}

function buildFyMonths(startYear: number): { key: string; label: string }[] {
  const shortNames = ['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar'];
  return shortNames.map((label, idx) => {
    const monthNum = ((idx + 3) % 12) + 1;
    const yr = monthNum >= 4 ? startYear : startYear + 1;
    return {
      key: `${yr}-${String(monthNum).padStart(2, '0')}`,
      label,
    };
  });
}

function formatDateOnly(val: unknown): string {
  if (!val) return '';
  if (val instanceof Date) {
    if (isNaN(val.getTime())) return '';
    return `${val.getFullYear()}-${String(val.getMonth() + 1).padStart(2, '0')}-${String(val.getDate()).padStart(2, '0')}`;
  }
  const str = String(val);
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10);
  const d = new Date(str);
  if (isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export async function GET(request: NextRequest) {
  const { authenticated, user } = verifyAuth(request);
  if (!authenticated) {
    return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
  }

  const hasPermissionFlag =
    (await checkPermission(user, 'REPORTS', 'view')) ||
    (await checkPermission(user, 'TDS_REPORT', 'view')) ||
    (await checkPermission(user, 'PF_REPORT', 'view')) ||
    (await checkPermission(user, 'PAYROLL', 'view')) ||
    (await checkPermission(user, 'CONSOLIDATED_SALARY_SLIP', 'view'));

  if (!hasPermissionFlag) {
    return NextResponse.json({ success: false, message: 'Permission Denied: Cannot view TDS Report' }, { status: 403 });
  }

  try {
    await ensureTdsSchema();

    const { searchParams } = new URL(request.url);
    const rawMode = searchParams.get('mode');
    const mode = rawMode === 'ledger' ? 'ledger' : rawMode === 'employee' ? 'employee' : 'monthly';

    const rawCompanyId =
      searchParams.get('companyId') ||
      searchParams.get('company_id') ||
      request.headers.get('x-company-id') ||
      (user?.companyId ? String(user.companyId) : '');
    const rawDepartmentId = searchParams.get('departmentId') || '';

    // Resolve Company
    let company: RowDataPacket | null = null;
    if (rawCompanyId && !isNaN(parseInt(rawCompanyId, 10))) {
      const [companyRows] = await pool.query<RowDataPacket[]>(
        `SELECT pr_company_id, pr_company_code, pr_company_name, pr_email,
                pr_address_line1, pr_address_line2, pr_city, pr_state, pr_pincode,
                pr_pan_number, pr_tan_number
         FROM pr_company_master
         WHERE pr_company_id = ?
         LIMIT 1`,
        [parseInt(rawCompanyId, 10)]
      );
      if (companyRows.length > 0) company = companyRows[0];
    }

    if (!company) {
      const [defaultCompanyRows] = await pool.query<RowDataPacket[]>(
        `SELECT pr_company_id, pr_company_code, pr_company_name, pr_email,
                pr_address_line1, pr_address_line2, pr_city, pr_state, pr_pincode,
                pr_pan_number, pr_tan_number
         FROM pr_company_master
         ORDER BY pr_is_active DESC, pr_company_id ASC
         LIMIT 1`
      );
      if (defaultCompanyRows.length > 0) company = defaultCompanyRows[0];
    }

    const effectiveCompanyId = company?.pr_company_id ? Number(company.pr_company_id) : null;

    // Enforce department scope for DEPT_HEAD / DEPT_USER
    const roleUpper = (user?.role || '').toUpperCase();
    const isDeptScoped = (roleUpper === 'DEPT_HEAD' || roleUpper === 'DEPT_USER') && user?.departmentId;
    const effectiveDepartmentId = isDeptScoped
      ? Number(user.departmentId)
      : (rawDepartmentId && !isNaN(parseInt(rawDepartmentId, 10)) ? parseInt(rawDepartmentId, 10) : null);

    const now = new Date();
    await prepareReportContext(effectiveCompanyId);

    if (mode === 'employee') {
      const empDbId = parseInt(searchParams.get('empDbId') || '0', 10);
      if (!empDbId) {
        return NextResponse.json({ success: false, message: 'Employee ID is required' }, { status: 400 });
      }

      const [empRows] = await pool.query<RowDataPacket[]>(
        `SELECT e.id AS emp_db_id, e.pr_employee_id, e.pr_employee_code,
                e.pr_first_name, e.pr_middle_name, e.pr_last_name,
                e.pr_pan_number, e.pr_department_id
         FROM pr_employee_master e
         WHERE e.id = ?
         LIMIT 1`,
        [empDbId]
      );
      if (empRows.length === 0) {
        return NextResponse.json({ success: false, message: 'Employee not found' }, { status: 404 });
      }
      const emp = empRows[0];
      if (effectiveDepartmentId && Number(emp.pr_department_id) !== effectiveDepartmentId) {
        return NextResponse.json({ success: false, message: 'Permission Denied' }, { status: 403 });
      }

      let empPayrollQuery = `
        SELECT
          sp.id,
          sp.payroll_month,
          sp.salary_type,
          DATE_FORMAT(sp.period_start_date, '%Y-%m-%d') AS period_start_str,
          DATE_FORMAT(sp.period_end_date, '%Y-%m-%d') AS period_end_str,
          sp.prepared_at,
          LEFT(sp.payroll_month, 7) AS ym,
          sp.pr_income_tax
        FROM pr_salary_preparation sp
        INNER JOIN pr_employee_master e
          ON ${sqlEmployeeJoinOn('sp', 'e', { column: 'employee_id', preference: 'business_first' })}
        WHERE sp.is_locked = 1
          AND e.id = ?
      `;
      const empPayrollParams: (string | number)[] = [empDbId];
      if (effectiveCompanyId) {
        empPayrollQuery += ` AND (e.pr_company_id = ? OR sp.pr_company_id = ?)`;
        empPayrollParams.push(effectiveCompanyId, effectiveCompanyId);
      }
      const [empPayrollRows] = await pool.query<RowDataPacket[]>(empPayrollQuery, empPayrollParams);

      let empAdvQuery = `
        SELECT DATE_FORMAT(ad.pr_from_date, '%Y-%m') AS ym, COALESCE(SUM(ad.pr_amount), 0) AS manual_tds
        FROM pr_advance_deductions ad
        INNER JOIN pr_employee_master e
          ON ${sqlEmployeeJoinOn('ad', 'e', { preference: 'pk_first', castAsChar: true })}
        WHERE e.id = ? AND UPPER(COALESCE(ad.pr_advance_type, '')) LIKE '%TDS%'
      `;
      const empAdvParams: (string | number)[] = [empDbId];
      if (effectiveCompanyId) {
        empAdvQuery += ` AND (e.pr_company_id = ? OR ad.pr_company_id = ?)`;
        empAdvParams.push(effectiveCompanyId, effectiveCompanyId);
      }
      empAdvQuery += ` GROUP BY ym`;
      const [empAdvRows] = await pool.query<RowDataPacket[]>(empAdvQuery, empAdvParams);

      const monthlyCommonMap = new Map<string, { challan_no: string; challan_date: string }>();
      const empOverrideMap = new Map<string, { challan_no: string; challan_date: string }>();
      if (effectiveCompanyId) {
        const [challanRows] = await pool.query<RowDataPacket[]>(
          `SELECT pr_payroll_month, pr_employee_id, pr_challan_no, pr_challan_date
           FROM pr_tds_challan
           WHERE pr_company_id = ? AND (pr_employee_id IS NULL OR pr_employee_id = ?)`,
          [effectiveCompanyId, empDbId]
        );
        for (const c of challanRows) {
          const ym = String(c.pr_payroll_month || '').slice(0, 7);
          const item = {
            challan_no: String(c.pr_challan_no || '').trim(),
            challan_date: formatDateOnly(c.pr_challan_date),
          };
          if (c.pr_employee_id === null || c.pr_employee_id === undefined) {
            monthlyCommonMap.set(ym, item);
          } else {
            empOverrideMap.set(ym, item);
          }
        }
      }

      const rowsByMonth = new Map<string, RowDataPacket[]>();
      for (const r of empPayrollRows) {
        const ym = String(r.ym || '');
        if (!ym) continue;
        if (!rowsByMonth.has(ym)) rowsByMonth.set(ym, []);
        rowsByMonth.get(ym)!.push(r);
      }

      const monthTdsMap = new Map<string, number>();
      for (const [ym, ymRows] of rowsByMonth.entries()) {
        const authoritative = selectAuthoritativePreparedRows(ymRows, ym);
        const sumTds = authoritative.reduce((acc, r) => acc + Math.round(parseFloat(r.pr_income_tax) || 0), 0);
        monthTdsMap.set(ym, sumTds);
      }
      for (const r of empAdvRows) {
        const ym = String(r.ym || '');
        const amt = Math.round(parseFloat(r.manual_tds) || 0);
        if (!ym || amt <= 0 || !monthTdsMap.has(ym)) continue;
        monthTdsMap.set(ym, (monthTdsMap.get(ym) || 0) + amt);
      }

      const empName = formatEmployeeName(emp.pr_first_name, emp.pr_middle_name, emp.pr_last_name);
      const empPan = String(emp.pr_pan_number || '').trim().toUpperCase();
      const sortedMonths = Array.from(monthTdsMap.keys()).sort();

      const records = sortedMonths.map((ym) => {
        const override = empOverrideMap.get(ym);
        const common = monthlyCommonMap.get(ym);
        return {
          emp_db_id: empDbId,
          pr_employee_id: emp.pr_employee_id || empDbId,
          pr_employee_code: emp.pr_employee_code || '',
          employee_name: empName,
          pr_pan_number: empPan,
          month: ym,
          total_tds: monthTdsMap.get(ym) || 0,
          challan_no: override?.challan_no ?? common?.challan_no ?? '',
          challan_date: override?.challan_date ?? common?.challan_date ?? '',
        };
      });

      const res = NextResponse.json({
        success: true,
        data: {
          company: company || {
            pr_company_id: effectiveCompanyId,
            pr_company_name: 'Company',
            pr_pan_number: '',
          },
          employee: {
            emp_db_id: empDbId,
            pr_employee_id: emp.pr_employee_id || empDbId,
            employee_name: empName,
            pr_pan_number: empPan,
          },
          records,
        },
      });
      res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      return res;
    }

    if (mode === 'monthly') {
      const monthParam = searchParams.get('month');
      const yearParam = searchParams.get('year');

      let payrollMonth = '';
      if (monthParam && monthParam.includes('-')) {
        payrollMonth = monthParam.slice(0, 7);
      } else {
        const yearNum = parseInt(yearParam || String(now.getFullYear()), 10);
        const monthNum = parseInt(monthParam || String(now.getMonth() + 1), 10);
        if (isNaN(yearNum) || isNaN(monthNum) || monthNum < 1 || monthNum > 12) {
          return NextResponse.json({ success: false, message: 'Invalid month or year parameter' }, { status: 400 });
        }
        payrollMonth = `${yearNum}-${String(monthNum).padStart(2, '0')}`;
      }

      let payrollQuery = `
        SELECT
          sp.id,
          sp.payroll_month,
          sp.salary_type,
          DATE_FORMAT(sp.period_start_date, '%Y-%m-%d') AS period_start_str,
          DATE_FORMAT(sp.period_end_date, '%Y-%m-%d') AS period_end_str,
          sp.prepared_at,
          sp.gross_salary AS pr_gross_salary,
          sp.pr_income_tax,
          sp.net_salary AS pr_net_salary,
          e.id AS emp_db_id,
          e.pr_employee_id,
          e.pr_employee_code,
          e.pr_first_name,
          e.pr_middle_name,
          e.pr_last_name,
          e.pr_pan_number,
          e.pr_department_id,
          d.pr_department_name,
          des.pr_designation_name
        FROM pr_salary_preparation sp
        INNER JOIN pr_employee_master e
          ON ${sqlEmployeeJoinOn('sp', 'e', { column: 'employee_id', preference: 'business_first' })}
          AND e.pr_is_active = 1
          AND (UPPER(COALESCE(e.pr_employment_status, '')) = 'ACTIVE' OR e.pr_employment_status IS NULL OR e.pr_employment_status = '')
          AND (e.pr_employee_type != 'DRIVER' OR e.pr_employee_type IS NULL)
        LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
        LEFT JOIN pr_designation_master des ON e.pr_designation_id = des.pr_designation_id
        WHERE sp.is_locked = 1
          AND (sp.payroll_month = ? OR sp.payroll_month LIKE ?)
      `;
      const payrollParams: (string | number)[] = [payrollMonth, `${payrollMonth}%`];

      if (effectiveCompanyId) {
        payrollQuery += ` AND (e.pr_company_id = ? OR sp.pr_company_id = ?)`;
        payrollParams.push(effectiveCompanyId, effectiveCompanyId);
      }
      if (effectiveDepartmentId) {
        payrollQuery += ` AND e.pr_department_id = ?`;
        payrollParams.push(effectiveDepartmentId);
      }
      payrollQuery += ` ORDER BY CAST(e.pr_employee_id AS UNSIGNED) ASC, e.pr_employee_id ASC, e.id ASC`;

      const [payrollRows] = await pool.query<RowDataPacket[]>(payrollQuery, payrollParams);

      let advQuery = `
        SELECT
          e.id AS emp_db_id,
          e.pr_employee_id,
          e.pr_employee_code,
          e.pr_first_name,
          e.pr_middle_name,
          e.pr_last_name,
          e.pr_pan_number,
          e.pr_department_id,
          d.pr_department_name,
          des.pr_designation_name,
          COALESCE(SUM(ad.pr_amount), 0) AS manual_tds
        FROM pr_advance_deductions ad
        INNER JOIN pr_employee_master e
          ON ${sqlEmployeeJoinOn('ad', 'e', { preference: 'pk_first', castAsChar: true })}
          AND e.pr_is_active = 1
          AND (UPPER(COALESCE(e.pr_employment_status, '')) = 'ACTIVE' OR e.pr_employment_status IS NULL OR e.pr_employment_status = '')
          AND (e.pr_employee_type != 'DRIVER' OR e.pr_employee_type IS NULL)
        LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
        LEFT JOIN pr_designation_master des ON e.pr_designation_id = des.pr_designation_id
        WHERE UPPER(COALESCE(ad.pr_advance_type, '')) LIKE '%TDS%'
          AND DATE_FORMAT(ad.pr_from_date, '%Y-%m') = ?
      `;
      const advParams: (string | number)[] = [payrollMonth];
      if (effectiveCompanyId) {
        advQuery += ` AND (e.pr_company_id = ? OR ad.pr_company_id = ?)`;
        advParams.push(effectiveCompanyId, effectiveCompanyId);
      }
      if (effectiveDepartmentId) {
        advQuery += ` AND e.pr_department_id = ?`;
        advParams.push(effectiveDepartmentId);
      }
      advQuery += ` GROUP BY e.id, e.pr_employee_id, e.pr_employee_code, e.pr_first_name, e.pr_middle_name, e.pr_last_name, e.pr_pan_number, e.pr_department_id, d.pr_department_name, des.pr_designation_name`;

      const [advRows] = await pool.query<RowDataPacket[]>(advQuery, advParams);

      // Load Challan entries for this company + month
      let monthlyChallanNo = '';
      let monthlyChallanDate = '';
      const empChallanMap = new Map<number, { challan_no: string; challan_date: string }>();

      if (effectiveCompanyId) {
        const [challanRows] = await pool.query<RowDataPacket[]>(
          `SELECT pr_employee_id, pr_challan_no, pr_challan_date
           FROM pr_tds_challan
           WHERE pr_company_id = ? AND pr_payroll_month = ?`,
          [effectiveCompanyId, payrollMonth]
        );
        for (const c of challanRows) {
          const cNo = String(c.pr_challan_no || '').trim();
          const cDate = formatDateOnly(c.pr_challan_date);
          if (c.pr_employee_id === null || c.pr_employee_id === undefined) {
            monthlyChallanNo = cNo;
            monthlyChallanDate = cDate;
          } else {
            empChallanMap.set(Number(c.pr_employee_id), { challan_no: cNo, challan_date: cDate });
          }
        }
      }

      const rawByEmployee = new Map<number, RowDataPacket[]>();
      for (const row of payrollRows) {
        const empDbId = Number(row.emp_db_id);
        if (!rawByEmployee.has(empDbId)) rawByEmployee.set(empDbId, []);
        rawByEmployee.get(empDbId)!.push(row);
      }

      const employeeMap = new Map<number, MonthlyTdsRecord>();

      for (const [empDbId, empRows] of rawByEmployee.entries()) {
        const authoritativeRows = selectAuthoritativePreparedRows(empRows, payrollMonth);
        for (const row of authoritativeRows) {
          const gross = Math.round(parseFloat(row.pr_gross_salary) || 0);
          const payrollTds = Math.round(parseFloat(row.pr_income_tax) || 0);
          const net = Math.round(parseFloat(row.pr_net_salary) || 0);
          const override = empChallanMap.get(empDbId);

          const existing = employeeMap.get(empDbId);
          if (!existing) {
            employeeMap.set(empDbId, {
              emp_db_id: empDbId,
              pr_employee_id: row.pr_employee_id || empDbId,
              pr_employee_code: row.pr_employee_code || '',
              employee_name: formatEmployeeName(row.pr_first_name, row.pr_middle_name, row.pr_last_name),
              pr_pan_number: String(row.pr_pan_number || '').trim().toUpperCase(),
              pr_department_id: row.pr_department_id ? Number(row.pr_department_id) : null,
              pr_department_name: row.pr_department_name || 'No Department',
              pr_designation_name: row.pr_designation_name || '-',
              pr_gross_salary: gross,
              payroll_tds: payrollTds,
              manual_tds: 0,
              total_tds: payrollTds,
              pr_net_salary: net,
              challan_no: override?.challan_no ?? monthlyChallanNo,
              challan_date: override?.challan_date ?? monthlyChallanDate,
              is_calculated: true,
              calculation_status: 'LOCKED',
            });
          } else {
            existing.pr_gross_salary += gross;
            existing.payroll_tds += payrollTds;
            existing.total_tds = existing.payroll_tds + existing.manual_tds;
            existing.pr_net_salary += net;
          }
        }
      }

      // Only apply manual TDS adjustments for employees whose salary is locked in pr_salary_preparation
      for (const row of advRows) {
        const empDbId = Number(row.emp_db_id);
        const manualTds = Math.round(parseFloat(row.manual_tds) || 0);
        if (manualTds <= 0) continue;

        const existing = employeeMap.get(empDbId);
        if (existing) {
          existing.manual_tds += manualTds;
          existing.total_tds = existing.payroll_tds + existing.manual_tds;
        }
      }

      const eligibleEmployees = await getEligibleReportEmployees(effectiveCompanyId, effectiveDepartmentId);
      const lockedEmpDbIds = new Set<number>(employeeMap.keys());
      const prepSummary = resolveReportPreparationSummary(lockedEmpDbIds, eligibleEmployees);

      const records = Array.from(employeeMap.values());
      if (prepSummary.preparationState === 'PARTIAL') {
        for (const rem of prepSummary.remainingEmployees) {
          records.push({
            emp_db_id: rem.emp_db_id,
            pr_employee_id: rem.pr_employee_id,
            pr_employee_code: rem.pr_employee_code,
            employee_name: rem.employee_name,
            pr_pan_number: rem.pr_pan_number,
            pr_department_id: rem.pr_department_id,
            pr_department_name: rem.pr_department_name,
            pr_designation_name: rem.pr_designation_name,
            pr_gross_salary: 0,
            payroll_tds: 0,
            manual_tds: 0,
            total_tds: 0,
            pr_net_salary: 0,
            challan_no: '',
            challan_date: '',
            is_calculated: false,
            calculation_status: 'NOT_CALCULATED',
          });
        }
      }

      records.sort((a, b) => Number(a.pr_employee_id) - Number(b.pr_employee_id));

      const res = NextResponse.json({
        success: true,
        data: {
          company: company || {
            pr_company_id: effectiveCompanyId,
            pr_company_name: 'Company',
            pr_pan_number: '',
          },
          month: payrollMonth,
          preparationState: prepSummary.preparationState,
          lockedCount: prepSummary.lockedCount,
          remainingCount: prepSummary.remainingCount,
          totalEligibleCount: prepSummary.totalEligibleCount,
          monthlyChallan: {
            challan_no: monthlyChallanNo,
            challan_date: monthlyChallanDate,
          },
          records: prepSummary.preparationState === 'NOT_CALCULATED' ? [] : records,
        },
      });
      res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      return res;
    }

    // Ledger mode: Financial Year (Apr - Mar)
    const fyParam = searchParams.get('fy');
    let fyStartYear = getDefaultFyStartYear(now);
    if (fyParam) {
      const parsed = parseInt(fyParam.slice(0, 4), 10);
      if (!isNaN(parsed) && parsed >= 2000 && parsed <= 3000) {
        fyStartYear = parsed;
      }
    }
    const fyMonths = buildFyMonths(fyStartYear);
    const fyStart = fyMonths[0].key;
    const fyEnd = fyMonths[fyMonths.length - 1].key;

    let fyPayrollQuery = `
      SELECT
        sp.id,
        sp.payroll_month,
        sp.salary_type,
        DATE_FORMAT(sp.period_start_date, '%Y-%m-%d') AS period_start_str,
        DATE_FORMAT(sp.period_end_date, '%Y-%m-%d') AS period_end_str,
        sp.prepared_at,
        LEFT(sp.payroll_month, 7) AS ym,
        sp.pr_income_tax,
        e.id AS emp_db_id,
        e.pr_employee_id,
        e.pr_employee_code,
        e.pr_first_name,
        e.pr_middle_name,
        e.pr_last_name,
        e.pr_pan_number,
        e.pr_department_id,
        d.pr_department_name
      FROM pr_salary_preparation sp
      INNER JOIN pr_employee_master e
        ON ${sqlEmployeeJoinOn('sp', 'e', { column: 'employee_id', preference: 'business_first' })}
        AND e.pr_is_active = 1
        AND (UPPER(COALESCE(e.pr_employment_status, '')) = 'ACTIVE' OR e.pr_employment_status IS NULL OR e.pr_employment_status = '')
        AND (e.pr_employee_type != 'DRIVER' OR e.pr_employee_type IS NULL)
      LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
      WHERE sp.is_locked = 1
        AND LEFT(sp.payroll_month, 7) BETWEEN ? AND ?
    `;
    const fyPayrollParams: (string | number)[] = [fyStart, fyEnd];
    if (effectiveCompanyId) {
      fyPayrollQuery += ` AND (e.pr_company_id = ? OR sp.pr_company_id = ?)`;
      fyPayrollParams.push(effectiveCompanyId, effectiveCompanyId);
    }
    if (effectiveDepartmentId) {
      fyPayrollQuery += ` AND e.pr_department_id = ?`;
      fyPayrollParams.push(effectiveDepartmentId);
    }

    const [fyPayrollRows] = await pool.query<RowDataPacket[]>(fyPayrollQuery, fyPayrollParams);

    let fyAdvQuery = `
      SELECT
        DATE_FORMAT(ad.pr_from_date, '%Y-%m') AS ym,
        COALESCE(SUM(ad.pr_amount), 0) AS manual_tds,
        e.id AS emp_db_id,
        e.pr_employee_id,
        e.pr_employee_code,
        e.pr_first_name,
        e.pr_middle_name,
        e.pr_last_name,
        e.pr_pan_number,
        e.pr_department_id,
        d.pr_department_name
      FROM pr_advance_deductions ad
      INNER JOIN pr_employee_master e
        ON ${sqlEmployeeJoinOn('ad', 'e', { preference: 'pk_first', castAsChar: true })}
        AND e.pr_is_active = 1
        AND (UPPER(COALESCE(e.pr_employment_status, '')) = 'ACTIVE' OR e.pr_employment_status IS NULL OR e.pr_employment_status = '')
        AND (e.pr_employee_type != 'DRIVER' OR e.pr_employee_type IS NULL)
      LEFT JOIN pr_department_master d ON e.pr_department_id = d.pr_department_id
      WHERE UPPER(COALESCE(ad.pr_advance_type, '')) LIKE '%TDS%'
        AND DATE_FORMAT(ad.pr_from_date, '%Y-%m') BETWEEN ? AND ?
    `;
    const fyAdvParams: (string | number)[] = [fyStart, fyEnd];
    if (effectiveCompanyId) {
      fyAdvQuery += ` AND (e.pr_company_id = ? OR ad.pr_company_id = ?)`;
      fyAdvParams.push(effectiveCompanyId, effectiveCompanyId);
    }
    if (effectiveDepartmentId) {
      fyAdvQuery += ` AND e.pr_department_id = ?`;
      fyAdvParams.push(effectiveDepartmentId);
    }
    fyAdvQuery += ` GROUP BY ym, e.id, e.pr_employee_id, e.pr_employee_code, e.pr_first_name, e.pr_middle_name, e.pr_last_name, e.pr_pan_number, e.pr_department_id, d.pr_department_name`;

    const [fyAdvRows] = await pool.query<RowDataPacket[]>(fyAdvQuery, fyAdvParams);

    const ledgerMap = new Map<number, LedgerTdsRecord>();

    const ensureLedgerRow = (row: RowDataPacket): LedgerTdsRecord => {
      const empDbId = Number(row.emp_db_id);
      let entry = ledgerMap.get(empDbId);
      if (!entry) {
        const monthsInit: Record<string, number> = {};
        for (const m of fyMonths) monthsInit[m.key] = 0;
        entry = {
          emp_db_id: empDbId,
          pr_employee_id: row.pr_employee_id || empDbId,
          pr_employee_code: row.pr_employee_code || '',
          employee_name: formatEmployeeName(row.pr_first_name, row.pr_middle_name, row.pr_last_name),
          pr_pan_number: String(row.pr_pan_number || '').trim().toUpperCase(),
          pr_department_id: row.pr_department_id ? Number(row.pr_department_id) : null,
          pr_department_name: row.pr_department_name || 'No Department',
          months: monthsInit,
          fy_total: 0,
        };
        ledgerMap.set(empDbId, entry);
      }
      return entry;
    };

    const fyGrouped = new Map<string, RowDataPacket[]>();
    const lockedEmpMonthSet = new Set<string>();
    const lockedEmpsByMonth = new Map<string, Set<number>>();
    for (const row of fyPayrollRows) {
      const empDbId = Number(row.emp_db_id);
      const ym = String(row.ym || '');
      if (!ym) continue;
      const key = `${empDbId}|${ym}`;
      if (!fyGrouped.has(key)) fyGrouped.set(key, []);
      fyGrouped.get(key)!.push(row);
      lockedEmpMonthSet.add(key);
      if (!lockedEmpsByMonth.has(ym)) lockedEmpsByMonth.set(ym, new Set());
      lockedEmpsByMonth.get(ym)!.add(empDbId);
    }

    for (const [key, empMonthRows] of fyGrouped.entries()) {
      const [, ym] = key.split('|');
      const authoritative = selectAuthoritativePreparedRows(empMonthRows, ym);
      for (const row of authoritative) {
        const tds = Math.round(parseFloat(row.pr_income_tax) || 0);
        const entry = ensureLedgerRow(row);
        if (ym in entry.months) {
          entry.months[ym] += tds;
          entry.fy_total += tds;
        }
      }
    }

    for (const row of fyAdvRows) {
      const tds = Math.round(parseFloat(row.manual_tds) || 0);
      const empDbId = Number(row.emp_db_id);
      const ym = String(row.ym || '');
      if (tds <= 0 || !lockedEmpMonthSet.has(`${empDbId}|${ym}`)) continue;
      const entry = ensureLedgerRow(row);
      if (ym in entry.months) {
        entry.months[ym] += tds;
        entry.fy_total += tds;
      }
    }

    const eligibleEmployees = await getEligibleReportEmployees(effectiveCompanyId, effectiveDepartmentId);
    const monthStates: Record<string, 'NOT_CALCULATED' | 'PARTIAL' | 'COMPLETED'> = {};
    for (const m of fyMonths) {
      const lockedSet = lockedEmpsByMonth.get(m.key) || new Set<number>();
      monthStates[m.key] = resolveReportPreparationSummary(lockedSet, eligibleEmployees).preparationState;
    }

    // Include remaining eligible employees in FY ledger if at least one month in the FY is locked
    const anyFyLocked = lockedEmpMonthSet.size > 0;
    if (anyFyLocked) {
      for (const rem of eligibleEmployees) {
        if (!ledgerMap.has(rem.emp_db_id)) {
          const monthsInit: Record<string, number> = {};
          for (const m of fyMonths) monthsInit[m.key] = 0;
          ledgerMap.set(rem.emp_db_id, {
            emp_db_id: rem.emp_db_id,
            pr_employee_id: rem.pr_employee_id,
            pr_employee_code: rem.pr_employee_code,
            employee_name: rem.employee_name,
            pr_pan_number: rem.pr_pan_number,
            pr_department_id: rem.pr_department_id,
            pr_department_name: rem.pr_department_name,
            months: monthsInit,
            fy_total: 0,
          });
        }
      }
    }

    const ledger = Array.from(ledgerMap.values()).sort(
      (a, b) => Number(a.pr_employee_id) - Number(b.pr_employee_id)
    );

    const res = NextResponse.json({
      success: true,
      data: {
        company: company || {
          pr_company_id: effectiveCompanyId,
          pr_company_name: 'Company',
          pr_pan_number: '',
        },
        fy: `${fyStartYear}-${String((fyStartYear + 1) % 100).padStart(2, '0')}`,
        fyStartYear,
        fyMonths,
        monthStates,
        lockedMonthsByEmployee: Object.fromEntries(
          Array.from(ledgerMap.keys()).map((empId) => [
            empId,
            fyMonths.filter((m) => lockedEmpMonthSet.has(`${empId}|${m.key}`)).map((m) => m.key),
          ])
        ),
        preparationState: anyFyLocked ? 'COMPLETED' : 'NOT_CALCULATED',
        ledger,
      },
    });
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res;
  } catch (error: unknown) {
    console.error('Error in TDS report GET:', error);
    const message = error instanceof Error ? error.message : 'Failed to load TDS report';
    return NextResponse.json(
      { success: false, message },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const { authenticated, user } = verifyAuth(request);
  if (!authenticated) {
    return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
  }

  const hasPermissionFlag =
    (await checkPermission(user, 'REPORTS', 'edit')) ||
    (await checkPermission(user, 'TDS_REPORT', 'edit')) ||
    (await checkPermission(user, 'PAYROLL', 'edit')) ||
    (await checkPermission(user, 'REPORTS', 'view'));

  if (!hasPermissionFlag) {
    return NextResponse.json({ success: false, message: 'Permission Denied: Cannot update TDS Challan/PAN' }, { status: 403 });
  }

  try {
    await ensureTdsSchema();
    const body = await request.json();
    const action = String(body?.action || '');
    const companyId = Number(body?.companyId || user?.companyId || 0);
    const month = String(body?.month || '').slice(0, 7);

    if (action === 'save-monthly-challan') {
      if (!companyId || !month) {
        return NextResponse.json({ success: false, message: 'Company and month are required' }, { status: 400 });
      }
      const challanNo = String(body?.challanNo || '').trim() || null;
      const challanDate = String(body?.challanDate || '').trim() || null;

      const [existing] = await pool.query<RowDataPacket[]>(
        `SELECT * FROM pr_tds_challan
         WHERE pr_company_id = ? AND pr_payroll_month = ? AND pr_employee_id IS NULL
         LIMIT 1`,
        [companyId, month]
      );

      if (existing.length > 0) {
        await pool.query(
          `UPDATE pr_tds_challan SET pr_challan_no = ?, pr_challan_date = ? WHERE id = ?`,
          [challanNo, challanDate, existing[0].id]
        );
        await logActivity(
          companyId,
          'TDS Report',
          'pr_tds_challan',
          existing[0].id,
          'UPDATE',
          existing[0],
          { ...existing[0], pr_challan_no: challanNo, pr_challan_date: challanDate },
          user?.userId ? String(user.userId) : (user?.username || 'SYSTEM'),
          null,
          'pr_tds_challan_activity_logs'
        );
      } else {
        const [insRes] = await pool.query<ResultSetHeader>(
          `INSERT INTO pr_tds_challan (pr_company_id, pr_payroll_month, pr_employee_id, pr_challan_no, pr_challan_date)
           VALUES (?, ?, NULL, ?, ?)`,
          [companyId, month, challanNo, challanDate]
        );
        await logActivity(
          companyId,
          'TDS Report',
          'pr_tds_challan',
          insRes.insertId,
          'INSERT',
          null,
          { id: insRes.insertId, pr_company_id: companyId, pr_payroll_month: month, pr_employee_id: null, pr_challan_no: challanNo, pr_challan_date: challanDate },
          user?.userId ? String(user.userId) : (user?.username || 'SYSTEM'),
          null,
          'pr_tds_challan_activity_logs'
        );
      }

      return NextResponse.json({ success: true, message: 'Monthly TDS Challan updated successfully' });
    }

    if (action === 'save-employee-details') {
      const empDbId = Number(body?.empDbId || 0);
      if (!empDbId) {
        return NextResponse.json({ success: false, message: 'Employee ID is required' }, { status: 400 });
      }

      if (companyId && month) {
        const challanNo = String(body?.challanNo || '').trim() || null;
        const challanDate = String(body?.challanDate || '').trim() || null;

        if (!challanNo && !challanDate) {
          const [oldRows] = await pool.query<RowDataPacket[]>(
            `SELECT * FROM pr_tds_challan WHERE pr_company_id = ? AND pr_payroll_month = ? AND pr_employee_id = ?`,
            [companyId, month, empDbId]
          );
          await pool.query(
            `DELETE FROM pr_tds_challan WHERE pr_company_id = ? AND pr_payroll_month = ? AND pr_employee_id = ?`,
            [companyId, month, empDbId]
          );
          for (const oldRow of oldRows) {
            await logActivity(
              companyId,
              'TDS Report',
              'pr_tds_challan',
              oldRow.id,
              'DELETE',
              oldRow,
              null,
              user?.userId ? String(user.userId) : (user?.username || 'SYSTEM'),
              empDbId,
              'pr_tds_challan_activity_logs'
            );
          }
        } else {
          const [existing] = await pool.query<RowDataPacket[]>(
            `SELECT * FROM pr_tds_challan
             WHERE pr_company_id = ? AND pr_payroll_month = ? AND pr_employee_id = ?
             LIMIT 1`,
            [companyId, month, empDbId]
          );
          if (existing.length > 0) {
            await pool.query(
              `UPDATE pr_tds_challan SET pr_challan_no = ?, pr_challan_date = ? WHERE id = ?`,
              [challanNo, challanDate, existing[0].id]
            );
            await logActivity(
              companyId,
              'TDS Report',
              'pr_tds_challan',
              existing[0].id,
              'UPDATE',
              existing[0],
              { ...existing[0], pr_challan_no: challanNo, pr_challan_date: challanDate },
              user?.userId ? String(user.userId) : (user?.username || 'SYSTEM'),
              empDbId,
              'pr_tds_challan_activity_logs'
            );
          } else {
            const [insRes] = await pool.query<ResultSetHeader>(
              `INSERT INTO pr_tds_challan (pr_company_id, pr_payroll_month, pr_employee_id, pr_challan_no, pr_challan_date)
               VALUES (?, ?, ?, ?, ?)`,
              [companyId, month, empDbId, challanNo, challanDate]
            );
            await logActivity(
              companyId,
              'TDS Report',
              'pr_tds_challan',
              insRes.insertId,
              'INSERT',
              null,
              { id: insRes.insertId, pr_company_id: companyId, pr_payroll_month: month, pr_employee_id: empDbId, pr_challan_no: challanNo, pr_challan_date: challanDate },
              user?.userId ? String(user.userId) : (user?.username || 'SYSTEM'),
              empDbId,
              'pr_tds_challan_activity_logs'
            );
          }
        }
      }

      return NextResponse.json({ success: true, message: 'Employee PAN & Challan updated successfully' });
    }

    if (action === 'save-company-tan') {
      if (!companyId) {
        return NextResponse.json({ success: false, message: 'Company ID is required' }, { status: 400 });
      }
      const tanNumber = String(body?.tanNumber || '').trim().toUpperCase() || null;
      await pool.query(
        `UPDATE pr_company_master SET pr_tan_number = ? WHERE pr_company_id = ?`,
        [tanNumber, companyId]
      );
      return NextResponse.json({ success: true, message: 'Company TAN updated successfully' });
    }

    return NextResponse.json({ success: false, message: 'Invalid action' }, { status: 400 });
  } catch (error: unknown) {
    console.error('Error in TDS report POST:', error);
    const message = error instanceof Error ? error.message : 'Failed to update TDS details';
    return NextResponse.json({ success: false, message }, { status: 500 });
  }
}
