import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket, ensureCompanyAutoSundayCol } from '@/lib/db';
import { verifyAuth, checkPermission } from '../../utils/auth';
import { formatEmployeeName } from '@/lib/utils/employeeFilter';
import {
    resolveEffectiveOvertimeRuleForDate,
    evaluateDailyAttendanceOvertime,
    OvertimeRuleRecord,
    CentralizedShiftPolicy,
} from '@/lib/centralized-ot-calculator';
import {
    AutoSundayCompanyLike,
    findApplicableHolidayForEmployee,
    holidayStatusAndDetail,
    isAutoSundayWeekOffForDate,
    isSundayDateStr,
    normalizeHolidayDateStr,
    hasAttendancePunchTime,
    HolidayMasterLike,
} from '@/lib/holiday-utils';
import {
    buildManualPunchRecordsJson,
    normalizeDirectionalPunches,
    RawDirectionalPunch,
} from '@/lib/punch-normalization';
import {
    getShiftNightCutoffMinutes,
    shiftYMD,
    toEffectiveShiftTiming,
} from '@/lib/shift-attendance';

export const dynamic = 'force-dynamic';

type ShiftRow = RowDataPacket & {
    pr_employee_id: number | string | null;
    from_date: string;
    to_date: string;
    shiftStart: string | null;
    shiftEnd: string | null;
    shiftGraceOut: number | string | null;
    pr_is_night_shift?: number | boolean | null;
    pr_is_saturday_short_day?: number | boolean | null;
    pr_short_days?: string | number[] | null;
    pr_saturday_start_time?: string | null;
    pr_saturday_end_time?: string | null;
    pr_saturday_grace_out_minutes?: number | string | null;
    pr_saturday_full_day_hours?: number | string | null;
};

interface ReportSegment {
    employee_id: number | string;
    employee_code: string | null;
    employee_name: string;
    department_id: number | string;
    department_name: string;
    subcategory_id: number | string | null;
    subcategory_name: string | null;
    designation_id: number | string | null;
    designation_name: string | null;
    from_date: string;
    to_date: string | null;
    status: string;
    salary: number;
    base_monthly_salary: number;
    duration_days: number;
    presentDays?: number;
    absentDays?: number;
    halfDays?: number;
    paidLeaveDays?: number;
    payableDays?: number;
    otHours?: number;
    otAmount?: number;
    baseSalary?: number;
}

const getStringMapValue = (map: Map<string, string>, key: unknown): string | undefined =>
    key != null ? map.get(String(key)) : undefined;

const parseMinutes = (t: string) => {
    const clean = t.replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
    const parts = clean.split(':').map(Number);
    return (parts[0] || 0) * 60 + (parts[1] || 0);
};

const toLocalYMD = (dateObj: Date) =>
    `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, '0')}-${String(dateObj.getDate()).padStart(2, '0')}`;

export async function GET(request: NextRequest) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = await checkPermission(user, 'DEPARTMENT_HISTORY', 'view');
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied' }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const companyId = searchParams.get('companyId');

    if (!companyId) {
        return NextResponse.json({ success: false, message: 'Company ID is required' }, { status: 400 });
    }

    const companyIdNum = parseInt(companyId, 10);
    if (isNaN(companyIdNum)) {
        return NextResponse.json({ success: false, message: 'Invalid Company ID' }, { status: 400 });
    }

    const now = new Date();
    const month = parseInt(searchParams.get('month') || (now.getMonth() + 1).toString(), 10);
    const year = parseInt(searchParams.get('year') || now.getFullYear().toString(), 10);
    const monthDays = new Date(year, month, 0).getDate();
    const monthStartStr = `${year}-${String(month).padStart(2, '0')}-01`;
    const monthEndStr = `${year}-${String(month).padStart(2, '0')}-${String(monthDays).padStart(2, '0')}`;
    const todayIso = now.toLocaleDateString('en-CA');

    try {
        await ensureCompanyAutoSundayCol(pool);

        const empQuery = `
            SELECT
                e.id,
                e.pr_employee_id,
                e.pr_employee_code,
                e.pr_first_name,
                e.pr_middle_name,
                e.pr_last_name,
                DATE_FORMAT(e.pr_date_of_joining, '%Y-%m-%d') AS pr_date_of_joining,
                e.pr_employment_status,
                e.pr_is_active,
                e.pr_employee_type,
                e.pr_department_id AS current_department_id,
                e.pr_subcategory_id AS current_subcategory_id,
                e.pr_designation_id AS current_designation_id,
                e.pr_enable_custom_hours_salary,
                COALESCE(e.pr_ot_applicable, 'NO') AS emp_ot_applicable,
                DATE_FORMAT(e.pr_ot_date, '%Y-%m-%d') AS emp_ot_date
            FROM pr_employee_master e
            WHERE e.pr_company_id = ?
        `;

        const transferQuery = `
            SELECT
                th.pr_employee_id,
                th.pr_transfer_date,
                th.pr_transfer_to_date,
                th.pr_from_department_id,
                th.pr_to_department_id,
                th.pr_from_subcategory_id,
                th.pr_to_subcategory_id,
                th.pr_from_designation_id,
                th.pr_to_designation_id
            FROM pr_employee_transfer_history th
            WHERE th.pr_company_id = ?
            ORDER BY th.pr_employee_id, th.pr_transfer_date ASC
        `;

        const salaryQuery = `
            SELECT
                ss.pr_employee_id,
                ss.pr_ctc_monthly AS pr_gross_salary,
                ss.pr_ot_rate_per_hour,
                ss.pr_is_active
            FROM pr_salary_structure ss
            WHERE ss.pr_company_id = ?
            ORDER BY ss.pr_is_active DESC, ss.pr_effective_from DESC, ss.pr_salary_structure_id DESC
        `;

        const deptQuery = `
            SELECT pr_department_id, pr_department_name
            FROM pr_department_master
            WHERE pr_company_id = ? OR pr_company_id IS NULL
        `;

        const subDeptQuery = `
            SELECT pr_subcategory_id, pr_subcategory_name
            FROM pr_department_subcategory_master
            WHERE pr_company_id = ? OR pr_company_id IS NULL
        `;

        const desigQuery = `
            SELECT d.pr_designation_id, d.pr_designation_name
            FROM pr_designation_master d
            LEFT JOIN pr_department_master dep ON d.pr_department_id = dep.pr_department_id
            WHERE d.pr_company_id = ? OR d.pr_company_id IS NULL OR dep.pr_company_id = ? OR dep.pr_company_id IS NULL
        `;

        const companyQuery = `
            SELECT
                pr_company_id,
                pr_full_day_hours,
                pr_auto_sunday_week_off,
                DATE_FORMAT(pr_auto_sunday_week_off_until, '%Y-%m-%d') AS pr_auto_sunday_week_off_until,
                pr_auto_sunday_week_off_history
            FROM pr_company_master
            WHERE pr_company_id = ?
            LIMIT 1
        `;

        const attendanceQuery = `
            SELECT
                a.pr_attendance_id,
                a.pr_employee_id,
                DATE_FORMAT(a.pr_attendance_date, '%Y-%m-%d') AS date,
                a.pr_check_in AS checkIn,
                a.pr_check_out AS checkOut,
                a.pr_work_hours AS workHours,
                COALESCE(a.pr_overtime_hours, 0) AS pr_overtime_hours,
                a.pr_full_day_hours,
                a.pr_status AS status,
                a.pr_attendance_detail AS attendanceDetail,
                a.pr_punch_records AS punchRecords,
                a.pr_created_by,
                a.pr_updated_by
            FROM pr_attendance a
            WHERE a.pr_company_id = ?
              AND a.pr_attendance_date >= ?
              AND a.pr_attendance_date <= ?
        `;

        const holidayQuery = `
            SELECT
                pr_holiday_id,
                pr_company_id,
                pr_holiday_name,
                DATE_FORMAT(pr_holiday_date, '%Y-%m-%d') AS pr_holiday_date,
                pr_holiday_type,
                pr_applicable_branch,
                pr_is_active
            FROM pr_holiday_master
            WHERE pr_is_active = 1
              AND pr_company_id = ?
              AND pr_holiday_date >= ?
              AND pr_holiday_date <= ?
        `;

        const otRuleQuery = `
            SELECT
                otr.*,
                DATE_FORMAT(otr.pr_ot_date, '%Y-%m-%d') AS pr_ot_date_str,
                DATE_FORMAT(otr.pr_created_at, '%Y-%m-%d') AS pr_created_at_str
            FROM pr_overtime_rules otr
            WHERE otr.pr_attendance_id IS NULL
              AND (otr.pr_company_id = ? OR otr.pr_company_id IS NULL)
            ORDER BY CASE WHEN otr.pr_ot_date IS NOT NULL THEN 0 ELSE 1 END ASC,
                     COALESCE(DATE(otr.pr_ot_date), DATE(otr.pr_created_at)) DESC,
                     otr.pr_ot_rule_id DESC
        `;

        const shiftQuery = `
            SELECT
                sa.pr_employee_id,
                DATE_FORMAT(sa.pr_from_date, '%Y-%m-%d') AS from_date,
                DATE_FORMAT(sa.pr_to_date, '%Y-%m-%d') AS to_date,
                s.pr_start_time AS shiftStart,
                s.pr_end_time AS shiftEnd,
                COALESCE(s.pr_grace_out_minutes, 0) AS shiftGraceOut,
                s.pr_is_night_shift,
                s.pr_is_saturday_short_day,
                s.pr_short_days,
                s.pr_saturday_start_time,
                s.pr_saturday_end_time,
                s.pr_saturday_grace_out_minutes,
                s.pr_saturday_full_day_hours
            FROM pr_shift_assignment sa
            INNER JOIN pr_shift_master s ON s.pr_shift_id = sa.pr_shift_id AND s.pr_is_active = 1
            WHERE (sa.pr_company_id = ? OR sa.pr_company_id IS NULL)
              AND sa.pr_is_active = 1
              AND sa.pr_from_date <= ?
              AND sa.pr_to_date >= ?
            ORDER BY sa.pr_from_date DESC
        `;

        const runShiftQuery = async () => {
            try {
                return await pool.query<ShiftRow[]>(shiftQuery, [companyIdNum, monthEndStr, monthStartStr]);
            } catch (err: unknown) {
                const sqlErr = err as { code?: string; errno?: number };
                if (sqlErr?.code === 'ER_BAD_FIELD_ERROR' || sqlErr?.errno === 1054) {
                    const fallbackSql = shiftQuery
                        .replace('s.pr_short_days,', '')
                        .replace('s.pr_saturday_grace_out_minutes,', '')
                        .replace('s.pr_saturday_full_day_hours,', '');
                    return await pool.query<ShiftRow[]>(fallbackSql, [companyIdNum, monthEndStr, monthStartStr]);
                }
                throw err;
            }
        };

        const runSessionsQuery = async (): Promise<[RowDataPacket[], unknown]> => {
            try {
                return await pool.query<RowDataPacket[]>(
                    `SELECT s.pr_attendance_id, s.pr_check_in, s.pr_check_out
                     FROM pr_attendance_sessions s
                     INNER JOIN pr_attendance a ON a.pr_attendance_id = s.pr_attendance_id
                     WHERE a.pr_company_id = ?
                       AND a.pr_attendance_date >= ?
                       AND a.pr_attendance_date <= ?
                     ORDER BY s.pr_session_id ASC`,
                    [companyIdNum, monthStartStr, monthEndStr]
                );
            } catch {
                return [[], null];
            }
        };

        const [
            [employees],
            [transfers],
            [salaries],
            [departments],
            [subdepartments],
            [designations],
            [companyRows],
            [attendanceRows],
            [holidayRows],
            [otRuleRows],
            [shiftRows],
            [sessionRows],
        ] = await Promise.all([
            pool.query<RowDataPacket[]>(empQuery, [companyIdNum]),
            pool.query<RowDataPacket[]>(transferQuery, [companyIdNum]),
            pool.query<RowDataPacket[]>(salaryQuery, [companyIdNum]),
            pool.query<RowDataPacket[]>(deptQuery, [companyIdNum]),
            pool.query<RowDataPacket[]>(subDeptQuery, [companyIdNum]),
            pool.query<RowDataPacket[]>(desigQuery, [companyIdNum, companyIdNum]),
            pool.query<RowDataPacket[]>(companyQuery, [companyIdNum]),
            pool.query<RowDataPacket[]>(attendanceQuery, [companyIdNum, monthStartStr, monthEndStr]),
            pool.query<RowDataPacket[]>(holidayQuery, [companyIdNum, monthStartStr, monthEndStr]),
            pool.query<RowDataPacket[]>(otRuleQuery, [companyIdNum]),
            runShiftQuery(),
            runSessionsQuery(),
        ]);

        const deptMap = new Map<string, string>();
        departments.forEach((d: RowDataPacket) => {
            if (d.pr_department_id != null) {
                deptMap.set(String(d.pr_department_id), String(d.pr_department_name || ''));
            }
        });

        const subDeptMap = new Map<string, string>();
        subdepartments.forEach((s: RowDataPacket) => {
            if (s.pr_subcategory_id != null) {
                subDeptMap.set(String(s.pr_subcategory_id), String(s.pr_subcategory_name || ''));
            }
        });

        const desigMap = new Map<string, string>();
        designations.forEach((d: RowDataPacket) => {
            if (d.pr_designation_id != null) {
                desigMap.set(String(d.pr_designation_id), String(d.pr_designation_name || ''));
            }
        });

        const salaryMap = new Map<string, number>();
        const fallbackRateByEmpKey = new Map<string, number>();
        salaries.forEach((s: RowDataPacket) => {
            if (s.pr_employee_id == null || s.pr_employee_id === '') return;
            const empKey = String(s.pr_employee_id);
            if (Number(s.pr_is_active) === 1 && !salaryMap.has(empKey)) {
                salaryMap.set(empKey, Number(s.pr_gross_salary) || 0);
            }
            const rateVal = parseFloat(String(s.pr_ot_rate_per_hour || 0));
            if (!isNaN(rateVal) && rateVal > 0 && !fallbackRateByEmpKey.has(empKey)) {
                fallbackRateByEmpKey.set(empKey, rateVal);
            }
        });

        const empTransfersMap = new Map<string, RowDataPacket[]>();
        transfers.forEach((t: RowDataPacket) => {
            if (t.pr_employee_id == null) return;
            const empKey = String(t.pr_employee_id);
            if (!empTransfersMap.has(empKey)) {
                empTransfersMap.set(empKey, []);
            }
            empTransfersMap.get(empKey)!.push(t);
        });

        const monthStartObj = new Date(year, month - 1, 1);
        const monthEndObj = new Date(year, month, 0, 23, 59, 59, 999);
        const monthStartMs = monthStartObj.getTime();
        const monthEndMs = monthEndObj.getTime();

        const reportData: ReportSegment[] = [];

        const pushSegment = (
            empId: number | string,
            empCode: string | null,
            empName: string,
            deptId: number | string,
            deptName: string,
            subDeptId: number | string | null,
            subDeptName: string | null,
            desigId: number | string | null,
            desigName: string | null,
            status: string,
            grossSalary: number,
            dailySalary: number,
            segStartStr: string,
            segEndStr: string | null
        ) => {
            const segStartMs = new Date(segStartStr).getTime();
            const segEndMs = segEndStr ? new Date(segEndStr).getTime() : Number.MAX_SAFE_INTEGER;
            const effectiveStartMs = Math.max(segStartMs, monthStartMs);
            const effectiveEndMs = Math.min(segEndMs, monthEndMs);

            if (effectiveStartMs <= effectiveEndMs) {
                const daysInMonth = Math.max(0, Math.floor((effectiveEndMs - effectiveStartMs) / (1000 * 60 * 60 * 24)) + 1);
                const durationSalary = dailySalary * daysInMonth;

                const startDate = new Date(effectiveStartMs);
                const effStartStr = toLocalYMD(startDate);
                const endDate = new Date(effectiveEndMs);
                const effEndStr = toLocalYMD(endDate);
                const displayToDate = !segEndStr && effectiveEndMs >= monthEndMs ? null : effEndStr;

                reportData.push({
                    employee_id: empId,
                    employee_code: empCode,
                    employee_name: empName,
                    department_id: deptId,
                    department_name: deptName,
                    subcategory_id: subDeptId,
                    subcategory_name: subDeptName,
                    designation_id: desigId,
                    designation_name: desigName,
                    from_date: effStartStr,
                    to_date: displayToDate,
                    status,
                    salary: durationSalary,
                    base_monthly_salary: grossSalary,
                    duration_days: daysInMonth,
                });
            }
        };

        employees.forEach((emp: RowDataPacket) => {
            const empId = emp.pr_employee_id;
            const empIdKey = String(empId ?? '');
            const empCode = emp.pr_employee_code;
            const empName = formatEmployeeName(emp.pr_first_name, emp.pr_middle_name, emp.pr_last_name);
            const empTransfers = empTransfersMap.get(empIdKey) || [];
            const grossSalary = salaryMap.get(empIdKey) || 0;
            const dailySalary = grossSalary / 30;
            const joinDate = emp.pr_date_of_joining ? normalizeHolidayDateStr(emp.pr_date_of_joining) : null;

            if (empTransfers.length === 0) {
                if (emp.current_department_id && joinDate) {
                    pushSegment(
                        empId,
                        empCode,
                        empName,
                        emp.current_department_id,
                        getStringMapValue(deptMap, emp.current_department_id) || 'Unknown',
                        emp.current_subcategory_id,
                        getStringMapValue(subDeptMap, emp.current_subcategory_id) || '—',
                        emp.current_designation_id,
                        getStringMapValue(desigMap, emp.current_designation_id) || '—',
                        emp.pr_employment_status,
                        grossSalary,
                        dailySalary,
                        joinDate,
                        null
                    );
                }
            } else {
                let currentDeptId = empTransfers[0].pr_from_department_id;
                let currentSubDeptId = empTransfers[0].pr_from_subcategory_id;
                let currentDesigId = empTransfers[0].pr_from_designation_id;
                let currentFromDate = joinDate || '1900-01-01';

                empTransfers.forEach((t: RowDataPacket) => {
                    const transferDate = new Date(t.pr_transfer_date);
                    const toDateObj = new Date(transferDate);
                    toDateObj.setDate(toDateObj.getDate() - 1);
                    const toDateStr = toLocalYMD(toDateObj);

                    pushSegment(
                        empId,
                        empCode,
                        empName,
                        currentDeptId,
                        getStringMapValue(deptMap, currentDeptId) || 'Unknown',
                        currentSubDeptId,
                        getStringMapValue(subDeptMap, currentSubDeptId) || '—',
                        currentDesigId,
                        getStringMapValue(desigMap, currentDesigId) || '—',
                        emp.pr_employment_status,
                        grossSalary,
                        dailySalary,
                        currentFromDate,
                        toDateStr
                    );

                    currentDeptId = t.pr_to_department_id;
                    currentSubDeptId = t.pr_to_subcategory_id;
                    currentDesigId = t.pr_to_designation_id;
                    currentFromDate = toLocalYMD(transferDate);
                });

                pushSegment(
                    empId,
                    empCode,
                    empName,
                    currentDeptId,
                    getStringMapValue(deptMap, currentDeptId) || 'Unknown',
                    currentSubDeptId,
                    getStringMapValue(subDeptMap, currentSubDeptId) || '—',
                    currentDesigId,
                    getStringMapValue(desigMap, currentDesigId) || '—',
                    emp.pr_employment_status,
                    grossSalary,
                    dailySalary,
                    currentFromDate,
                    null
                );
            }
        });

        // Filter early for department head / department user so attendance/OT work is skipped for other departments
        let finalReportData = reportData;
        const roleUpper = user.role?.toUpperCase();
        if ((roleUpper === 'DEPT_HEAD' || roleUpper === 'DEPT_USER') && user.departmentId) {
            const userDeptId = Number(user.departmentId);
            finalReportData = reportData.filter((item) => Number(item.department_id) === userDeptId);
        }

        // Build employee lookup maps (business_first preference matching sqlEmployeeJoinOn)
        const empByBizId = new Map<string, RowDataPacket>();
        const empByPk = new Map<string, RowDataPacket>();
        for (const emp of employees) {
            if (emp.pr_employee_id != null) empByBizId.set(String(emp.pr_employee_id), emp);
            if (emp.id != null) empByPk.set(String(emp.id), emp);
        }
        const resolveEmployee = (rawEmpId: unknown): RowDataPacket | null => {
            if (rawEmpId == null) return null;
            const k = String(rawEmpId);
            return empByBizId.get(k) ?? empByPk.get(k) ?? null;
        };

        const neededEmpBizIds = new Set<string>(finalReportData.map((r) => String(r.employee_id)));

        // Company config for fullDayHours and auto-Sunday week-off
        const compRow = companyRows[0] || null;
        const compFullDayHours = Number(compRow?.pr_full_day_hours || 0);
        const autoSundayCfg: AutoSundayCompanyLike | null = compRow
            ? {
                  pr_auto_sunday_week_off: Number(compRow.pr_auto_sunday_week_off || 0) === 1 ? 1 : 0,
                  pr_auto_sunday_week_off_until: compRow.pr_auto_sunday_week_off_until || null,
                  pr_auto_sunday_week_off_history: compRow.pr_auto_sunday_week_off_history ?? null,
              }
            : null;

        // Holidays for this company/month
        const compHolidays: HolidayMasterLike[] = [];
        const holidayDatesSet = new Set<string>();
        for (const h of holidayRows) {
            const hDate = normalizeHolidayDateStr(h.pr_holiday_date);
            if (!hDate) continue;
            compHolidays.push({ ...h, pr_holiday_date: hDate });
            holidayDatesSet.add(hDate);
        }

        // OT rules grouped by employee / company-wide
        const rulesByEmpKey = new Map<string, OvertimeRuleRecord[]>();
        const companyWideRules: OvertimeRuleRecord[] = [];
        for (const rule of otRuleRows) {
            if (rule.pr_employee_id != null && rule.pr_employee_id !== '') {
                const key = String(rule.pr_employee_id);
                if (!rulesByEmpKey.has(key)) rulesByEmpKey.set(key, []);
                rulesByEmpKey.get(key)!.push(rule as OvertimeRuleRecord);
            } else {
                companyWideRules.push(rule as OvertimeRuleRecord);
            }
        }

        const empRulesCache = new Map<string, { rules: OvertimeRuleRecord[]; fallbackRate: number }>();
        const getEmpRulesAndFallback = (emp: RowDataPacket | null, rawAttEmpId: unknown) => {
            const cacheKey = emp ? String(emp.pr_employee_id ?? emp.id) : `raw:${String(rawAttEmpId)}`;
            const hit = empRulesCache.get(cacheKey);
            if (hit) return hit;

            const keys = emp ? [emp.id, emp.pr_employee_id, rawAttEmpId] : [rawAttEmpId];
            const deduped = new Map<number, OvertimeRuleRecord>();
            let fallbackRate = 0;

            for (const rawKey of keys) {
                if (rawKey == null || rawKey === '') continue;
                const k = String(rawKey);
                const list = rulesByEmpKey.get(k) || [];
                for (const r of list) {
                    if (r.pr_company_id && Number(r.pr_company_id) !== companyIdNum) continue;
                    const rid = r.pr_ot_rule_id != null ? Number(r.pr_ot_rule_id) : -1;
                    if (rid > 0) deduped.set(rid, r);
                }
                if (fallbackRate <= 0 && fallbackRateByEmpKey.has(k)) {
                    fallbackRate = fallbackRateByEmpKey.get(k)!;
                }
            }
            for (const cr of companyWideRules) {
                const rid = cr.pr_ot_rule_id != null ? Number(cr.pr_ot_rule_id) : -1;
                if (rid > 0 && !deduped.has(rid)) deduped.set(rid, cr);
            }
            const rules = Array.from(deduped.values());
            if (fallbackRate <= 0) {
                const rateRule = rules.find(
                    (r) => Number(r.pr_is_active) !== 0 && parseFloat(String(r.pr_ot_rate_per_hour || 0)) > 0
                );
                if (rateRule) fallbackRate = parseFloat(String(rateRule.pr_ot_rate_per_hour || 0));
            }
            const res = { rules, fallbackRate };
            empRulesCache.set(cacheKey, res);
            return res;
        };

        // Group shift assignments by employee key (already ordered by pr_from_date DESC)
        const shiftsByEmpKey = new Map<string, ShiftRow[]>();
        for (const sr of shiftRows as ShiftRow[]) {
            if (sr.pr_employee_id == null) continue;
            const k = String(sr.pr_employee_id);
            if (!shiftsByEmpKey.has(k)) shiftsByEmpKey.set(k, []);
            shiftsByEmpKey.get(k)!.push(sr);
        }
        const findShiftForRow = (emp: RowDataPacket | null, rawAttEmpId: unknown, dStr: string): CentralizedShiftPolicy | null => {
            const keys = emp ? [rawAttEmpId, emp.id, emp.pr_employee_id] : [rawAttEmpId];
            let best: ShiftRow | null = null;
            for (const rawKey of keys) {
                if (rawKey == null || rawKey === '') continue;
                const list = shiftsByEmpKey.get(String(rawKey));
                if (!list) continue;
                for (const s of list) {
                    if (dStr >= s.from_date && dStr <= s.to_date) {
                        if (!best || s.from_date > best.from_date) {
                            best = s;
                        }
                        break; // list is sorted by from_date DESC
                    }
                }
            }
            if (!best || !best.shiftStart || !best.shiftEnd) return null;
            return {
                pr_start_time: best.shiftStart,
                pr_end_time: best.shiftEnd,
                pr_grace_out_minutes: Number(best.shiftGraceOut) || 0,
                pr_is_night_shift: best.pr_is_night_shift,
                pr_is_saturday_short_day: best.pr_is_saturday_short_day,
                pr_short_days: best.pr_short_days,
                pr_saturday_start_time: best.pr_saturday_start_time,
                pr_saturday_end_time: best.pr_saturday_end_time,
                pr_saturday_grace_out_minutes:
                    best.pr_saturday_grace_out_minutes != null ? Number(best.pr_saturday_grace_out_minutes) : null,
                pr_saturday_full_day_hours:
                    best.pr_saturday_full_day_hours != null ? Number(best.pr_saturday_full_day_hours) : null,
            };
        };

        // Group saved sessions by pr_attendance_id
        const sessionsByAttId = new Map<number, Array<{ pr_check_in: string | null; pr_check_out: string | null }>>();
        for (const s of sessionRows) {
            const attId = Number(s.pr_attendance_id);
            if (!sessionsByAttId.has(attId)) sessionsByAttId.set(attId, []);
            sessionsByAttId.get(attId)!.push({
                pr_check_in: s.pr_check_in,
                pr_check_out: s.pr_check_out,
            });
        }

        // Normalize attendance rows & determine if any incomplete rows need biometric_logs lookup
        type AttSummaryRow = {
            empBizId: string;
            date: string;
            status: string;
            otHours: number;
            otMinutes: number;
            pr_full_day_hours: number;
        };
        const attByEmpBizId = new Map<string, AttSummaryRow[]>();
        const existingEmpDates = new Set<string>();

        const eligibleAttRows: Array<{ a: RowDataPacket; emp: RowDataPacket | null; empBizId: string }> = [];
        const bioLookupEmpKeys = new Set<string>();
        let bioMinDate = '';
        let bioMaxDate = '';

        for (const a of attendanceRows) {
            const emp = resolveEmployee(a.pr_employee_id);
            if (emp) {
                if (emp.pr_employee_type === 'DRIVER') continue;
                if (emp.pr_is_active != null && Number(emp.pr_is_active) !== 1) continue;

                if (emp.pr_date_of_joining) {
                    const doj = normalizeHolidayDateStr(emp.pr_date_of_joining);
                    if (doj && a.date < doj) {
                        const stRaw = String(a.status || '').toUpperCase().trim();
                        const det = String(a.attendanceDetail || '');
                        const keepPreDoj =
                            (a.checkIn != null && a.checkIn !== '') ||
                            ['PRESENT', 'HALF_DAY', 'OD', 'ON_DUTY', 'HOLIDAY', 'WEEK_OFF', 'WO'].includes(stRaw) ||
                            !['ABSENT', 'NOT_RECORDED', 'MISSING'].includes(stRaw) ||
                            det.includes('Manual Entry') ||
                            det.includes('Group Entry');
                        if (!keepPreDoj) continue;
                    }
                }
            }

            const empBizId = String(emp?.pr_employee_id ?? a.pr_employee_id);
            if (!neededEmpBizIds.has(empBizId) && !neededEmpBizIds.has(String(a.pr_employee_id))) {
                continue;
            }

            eligibleAttRows.push({ a, emp, empBizId });

            // Only query biometric_logs when an attendance row lacks stored punchRecords or has incomplete/missed punch state
            const hasIn = hasAttendancePunchTime(a.checkIn);
            const hasOut = hasAttendancePunchTime(a.checkOut);
            const stUpper = String(a.status || '').toUpperCase().trim();
            const hasSavedSessions = sessionsByAttId.has(Number(a.pr_attendance_id));
            const needsBioRecovery =
                !hasSavedSessions &&
                (!a.punchRecords || a.punchRecords === '') &&
                (hasIn !== hasOut ||
                    ((hasIn || hasOut) &&
                        ['ABSENT', 'MISSING', 'MISSED_IN', 'MISSED_OUT', 'MISSING_IN', 'MISSING_OUT', 'NOT_RECORDED', ''].includes(stUpper)));

            if (needsBioRecovery) {
                if (emp?.pr_employee_id != null) {
                    bioLookupEmpKeys.add(String(emp.pr_employee_id));
                } else if (emp?.id != null) {
                    bioLookupEmpKeys.add(String(emp.id));
                }
                if (a.pr_employee_id != null) bioLookupEmpKeys.add(String(a.pr_employee_id));
                if (!bioMinDate || a.date < bioMinDate) bioMinDate = a.date;
                if (!bioMaxDate || a.date > bioMaxDate) bioMaxDate = a.date;
            }
        }

        // Targeted biometric_logs query ONLY for the small subset of incomplete rows (0 queries in the common case)
        const bioLogsByKey = new Map<string, { id: number; seq: number; label: string; time: string; tag: string; mins: number }[]>();
        if (bioLookupEmpKeys.size > 0 && bioMinDate && bioMaxDate) {
            const [logs] = await pool.query<RowDataPacket[]>(
                `SELECT biometric_log_id, employee_id,
                        DATE_FORMAT(log_time, '%Y-%m-%d') AS logDate,
                        TIME_FORMAT(log_time, '%H:%i:%s') AS punchTime,
                        CASE
                          WHEN UPPER(col1) IN ('OUT', 'O') OR col4 = '1' THEN 'OUT'
                          WHEN UPPER(col1) IN ('IN', 'I') OR (col4 = '0' AND col1 != '0') THEN 'IN'
                          WHEN UPPER(col1) LIKE '%BREAK%OUT%' THEN 'BREAK_OUT'
                          WHEN UPPER(col1) LIKE '%BREAK%IN%' THEN 'BREAK_IN'
                          WHEN UPPER(col1) LIKE '%OT%OUT%' THEN 'OT_OUT'
                          WHEN UPPER(col1) LIKE '%OT%IN%' THEN 'OT_IN'
                          ELSE ''
                        END AS punchTag,
                        CONCAT(
                          TIME(log_time),
                          CASE
                            WHEN UPPER(col1) IN ('OUT', 'O') OR col4 = '1' THEN ' (OUT)'
                            WHEN UPPER(col1) IN ('IN', 'I') OR (col4 = '0' AND col1 != '0') THEN ' (IN)'
                            WHEN UPPER(col1) LIKE '%BREAK%OUT%' THEN ' (BREAK_OUT)'
                            WHEN UPPER(col1) LIKE '%BREAK%IN%' THEN ' (BREAK_IN)'
                            WHEN UPPER(col1) LIKE '%OT%OUT%' THEN ' (OT_OUT)'
                            WHEN UPPER(col1) LIKE '%OT%IN%' THEN ' (OT_IN)'
                            ELSE ''
                          END
                        ) AS label
                 FROM biometric_logs
                 WHERE pr_company_id = ?
                   AND employee_id IN (?)
                   AND log_time >= ?
                   AND log_time < DATE_ADD(?, INTERVAL 2 DAY)
                 ORDER BY log_time ASC, biometric_log_id ASC`,
                [companyIdNum, Array.from(bioLookupEmpKeys), bioMinDate, bioMaxDate]
            );
            logs.forEach((l, seq) => {
                const key = `${l.employee_id}|${l.logDate}`;
                const list = bioLogsByKey.get(key);
                const pTime = String(l.punchTime || '');
                const entry = { id: l.biometric_log_id, seq, label: l.label, time: pTime, tag: l.punchTag, mins: parseMinutes(pTime) };
                if (list) list.push(entry);
                else bioLogsByKey.set(key, [entry]);
            });
        }

        // Evaluate status & OT for each eligible attendance row
        for (const { a, emp, empBizId } of eligibleAttRows) {
            const rDate = normalizeHolidayDateStr(a.date) || String(a.date || '');
            const fullDayHours =
                emp && Number(emp.pr_enable_custom_hours_salary) === 1 && Number(emp.pr_full_day_hours) > 0
                    ? Number(emp.pr_full_day_hours)
                    : compFullDayHours || Number(a.pr_full_day_hours) || Number(emp?.pr_full_day_hours) || 0;

            const shiftPolicy = findShiftForRow(emp, a.pr_employee_id, rDate);
            const effectiveShiftTiming = shiftPolicy
                ? toEffectiveShiftTiming(
                    {
                        pr_start_time: shiftPolicy.pr_start_time,
                        pr_end_time: shiftPolicy.pr_end_time,
                        pr_is_night_shift: shiftPolicy.pr_is_night_shift,
                        pr_is_saturday_short_day: shiftPolicy.pr_is_saturday_short_day,
                        pr_short_days: shiftPolicy.pr_short_days != null ? String(shiftPolicy.pr_short_days) : null,
                        pr_saturday_start_time: shiftPolicy.pr_saturday_start_time,
                        pr_saturday_end_time: shiftPolicy.pr_saturday_end_time,
                    },
                    rDate
                )
                : null;
            const detailLowerInit = String(a.attendanceDetail || '').toLowerCase();
            const isNightShift =
                Boolean(effectiveShiftTiming && getShiftNightCutoffMinutes(effectiveShiftTiming) !== null) ||
                detailLowerInit.includes('night') ||
                detailLowerInit.includes('+1 day') ||
                Boolean(hasAttendancePunchTime(a.checkIn) && hasAttendancePunchTime(a.checkOut) && parseMinutes(String(a.checkOut)) < parseMinutes(String(a.checkIn)));
            const nightCutoffMins = isNightShift
                ? (getShiftNightCutoffMinutes(effectiveShiftTiming) ?? 720)
                : null;

            let checkIn: string | null = a.checkIn || null;
            let checkOut: string | null = a.checkOut || null;
            let workHours = parseFloat(String(a.workHours || 0)) || 0;
            let punchRecords: string | null = a.punchRecords || null;

            // Initial SQL-equivalent status derivation
            const rawStatus = String(a.status || '').trim();
            const rawStatusUpper = rawStatus.toUpperCase();
            const hasInInit = hasAttendancePunchTime(checkIn);
            const hasOutInit = hasAttendancePunchTime(checkOut);
            let status = rawStatus;
            if (['HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'OD', 'ON_DUTY'].includes(rawStatusUpper)) {
                status = rawStatus;
            } else if (rDate === todayIso && hasInInit && !hasOutInit) {
                status = rawStatusUpper === 'ABSENT' ? 'PRESENT' : rawStatus || 'PRESENT';
            } else if (
                ((hasInInit && (!hasOutInit || checkOut === checkIn)) || (hasOutInit && !hasInInit)) &&
                (!punchRecords || (!punchRecords.includes(',') && !punchRecords.includes('"time"')))
            ) {
                status = hasInInit ? 'MISSED_OUT' : 'MISSED_IN';
            }

            // Apply saved sessions / punchRecords normalization
            const attIdNum = Number(a.pr_attendance_id);
            const savedSessions = Number.isInteger(attIdNum) ? sessionsByAttId.get(attIdNum) || [] : [];
            const detailStr = String(a.attendanceDetail || '');
            const updatedByStr = String(a.pr_updated_by || '').toUpperCase();
            const createdByStr = String(a.pr_created_by || '').toUpperCase();
            const stUpperNow = String(status || '').toUpperCase().trim();
            const isPunchStatus = [
                '',
                'PRESENT',
                'HALF_DAY',
                'MISSED_IN',
                'MISSED_OUT',
                'MISSING_IN',
                'MISSING_OUT',
                'MISSING',
                'NOT_RECORDED',
            ].includes(stUpperNow);
            const isManualOrEdited =
                savedSessions.length > 0 ||
                updatedByStr === 'MANUAL_ENTRY' ||
                updatedByStr === 'GROUP_ENTRY' ||
                updatedByStr === 'MANUAL_PUNCH_EDIT' ||
                createdByStr === 'MANUAL_ENTRY' ||
                createdByStr === 'GROUP_ENTRY' ||
                detailStr.includes('Manual Entry') ||
                detailStr.includes('Group Entry') ||
                detailStr.includes('Manual Punch Edit');

            const resolveDeptHistoryStatus = (currStatus: string, hrs: number) => {
                const hoursStatus = hrs >= fullDayHours ? 'PRESENT' : hrs >= fullDayHours * 0.5 ? 'HALF_DAY' : 'ABSENT';
                const hasPenaltyNote = /Late Penalty|Early Exit Penalty|Exceeded Late Limit|Exceeded Early Exit Limit|Permission Limit Exceeded/i.test(detailStr);
                if (!hasPenaltyNote) return hoursStatus;
                if (currStatus === 'PRESENT' && hoursStatus !== 'PRESENT') return hoursStatus;
                if (currStatus === 'HALF_DAY' && hoursStatus === 'ABSENT') return 'ABSENT';
                return currStatus;
            };

            if (savedSessions.length > 0 && isPunchStatus) {
                const sessionJson = buildManualPunchRecordsJson({
                    hasNoPunches: false,
                    sessions: savedSessions.map((s) => ({
                        check_in_time: s.pr_check_in,
                        check_out_time: s.pr_check_out,
                    })),
                    checkIn,
                    checkOut,
                });
                if (sessionJson) {
                    punchRecords = sessionJson;
                    const parsed = JSON.parse(sessionJson) as Array<{ time: string; tag: 'IN' | 'OUT' }>;
                    let sOff = 0;
                    let sPrevM: number | null = null;
                    const norm = normalizeDirectionalPunches(
                        parsed.map((p) => {
                            const m = parseMinutes(p.time);
                            if (sPrevM !== null && m < sPrevM - 1) sOff += 1;
                            sPrevM = m;
                            return { time: p.time, tag: p.tag, dayOffset: sOff };
                        }),
                        { isNight: isNightShift || sOff > 0 }
                    );
                    if (norm.firstIn) checkIn = norm.firstIn;
                    if (norm.lastOut) checkOut = norm.lastOut;
                    if (norm.firstIn && norm.lastOut) {
                        const workedHrs = Math.round((norm.insideSeconds / 3600) * 100) / 100;
                        workHours = workedHrs;
                        status = resolveDeptHistoryStatus(stUpperNow, workedHrs);
                    }
                }
            } else if (!isManualOrEdited && (!punchRecords || punchRecords === '') && (hasInInit || hasOutInit)) {
                const empKeys = [...new Set([emp?.pr_employee_id ?? emp?.id, a.pr_employee_id].filter((v) => v != null))];
                const seen = new Set<number>();
                const nextRDate = isNightShift ? shiftYMD(rDate, 1) : '';
                const bioLogs = empKeys
                    .flatMap((ek) => {
                        const dayLogs = (bioLogsByKey.get(`${ek}|${rDate}`) || [])
                            .filter((l) => nightCutoffMins === null || l.mins >= nightCutoffMins)
                            .map((l) => ({ ...l, dayOffset: 0 }));
                        if (!isNightShift || !nextRDate) return dayLogs;
                        const morningLogs = (bioLogsByKey.get(`${ek}|${nextRDate}`) || [])
                            .filter((l) => l.mins < (nightCutoffMins ?? 720))
                            .map((l) => ({ ...l, dayOffset: 1 }));
                        return dayLogs.concat(morningLogs);
                    })
                    .filter((l) => (seen.has(l.id) ? false : (seen.add(l.id), true)))
                    .sort((x, y) => (x.dayOffset - y.dayOffset) || (x.seq - y.seq));
                if (bioLogs.length > 0) {
                    punchRecords = bioLogs.map((l) => l.label).join(', ');
                }
            }

            if (punchRecords && punchRecords !== '-' && !savedSessions.length) {
                let partsWithOff: Array<{ label: string; explicitOffset?: number }> = [];
                const prTrimmed = String(punchRecords).trim();
                if (prTrimmed.startsWith('[')) {
                    try {
                        const parsedArr = JSON.parse(prTrimmed);
                        if (Array.isArray(parsedArr)) {
                            partsWithOff = parsedArr
                                .map((p: { time?: string; punch_time?: string; tag?: string; direction?: string; dayOffset?: number; date?: string; punch_date?: string }): { label: string; explicitOffset?: number } | null => {
                                    const t = p?.time || p?.punch_time || '';
                                    const d = (p?.tag || p?.direction || '').toString().toUpperCase();
                                    const tag = d === 'OUT' || d === 'O' ? 'OUT' : d === 'IN' || d === 'I' ? 'IN' : '';
                                    if (!t) return null;
                                    const expOff = typeof p?.dayOffset === 'number' && p.dayOffset > 0
                                        ? p.dayOffset
                                        : ((p?.date || p?.punch_date) && String(p?.date || p?.punch_date).split('T')[0] > rDate ? 1 : undefined);
                                    return { label: tag ? `${t} (${tag})` : String(t), explicitOffset: expOff };
                                })
                                .filter((x): x is { label: string; explicitOffset?: number } => x !== null);
                        }
                    } catch {}
                }
                if (partsWithOff.length === 0) {
                    partsWithOff = prTrimmed.split(',').map((s) => s.trim()).filter(Boolean).map((label) => ({ label }));
                }
                const parts = partsWithOff.map((x) => x.label);
                if (parts.length > 0) {
                    let curPartOff = 0;
                    let prevPartM: number | null = null;
                    const parsedDirectional = partsWithOff
                        .map(({ label: partStr, explicitOffset }): RawDirectionalPunch | null => {
                            const u = partStr.toUpperCase();
                            const isOut = u.includes('(OUT)') || u.includes('(O)');
                            const isIn = u.includes('(IN)') || u.includes('(I)');
                            const t = partStr.replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
                            if (!t) return null;
                            const m = parseMinutes(t);
                            if (typeof explicitOffset === 'number') curPartOff = explicitOffset;
                            else if (isNightShift && nightCutoffMins !== null) curPartOff = m < nightCutoffMins ? 1 : 0;
                            else if (prevPartM !== null && m < prevPartM - 1) curPartOff += 1;
                            prevPartM = m;
                            return { time: t, tag: isOut ? 'OUT' : isIn ? 'IN' : '', dayOffset: curPartOff };
                        })
                        .filter((p): p is RawDirectionalPunch => p !== null);
                    const allExplicit = parsedDirectional.length > 0 && parsedDirectional.every((p) => p.tag === 'IN' || p.tag === 'OUT');
                    const normBio = allExplicit
                        ? normalizeDirectionalPunches(parsedDirectional, {
                            isNight: isNightShift || parsedDirectional.some((p) => (p.dayOffset || 0) > 0),
                        })
                        : null;

                    if (normBio) {
                        if (normBio.firstIn) {
                            if (!checkIn || checkIn === '-' || checkIn === '00:00:00') checkIn = normBio.firstIn;
                        } else if (normBio.lastOut) {
                            checkIn = null;
                        }
                        if (normBio.lastOut) {
                            if (!checkOut || checkOut === '-' || checkOut === '00:00:00') checkOut = normBio.lastOut;
                        } else if (normBio.firstIn) {
                            checkOut = null;
                        }
                    } else {
                        const firstIsOut = parts[0].toUpperCase().includes('(OUT)') || parts[0].toUpperCase().includes('(O)');
                        const firstPunch = parts[0].replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
                        const lastPunch = parts[parts.length - 1].replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();

                        if (parts.length === 1) {
                            if (firstIsOut) {
                                if (!checkOut || checkOut === '-' || checkOut === '00:00:00') checkOut = firstPunch;
                                if (checkIn === firstPunch) checkIn = null;
                            } else if (!checkIn || checkIn === '-' || checkIn === '00:00:00') {
                                checkIn = firstPunch;
                            }
                        } else {
                            if ((!checkIn || checkIn === '-' || checkIn === '00:00:00') && !firstIsOut) checkIn = firstPunch;
                            const hasExplicitOut = parts.some((p) => p.toUpperCase().includes('(OUT)') || p.toUpperCase().includes('(O)'));
                            if ((!checkOut || checkOut === '-' || checkOut === '00:00:00') && hasExplicitOut) {
                                const outPart = parts.slice().reverse().find((p) => p.toUpperCase().includes('(OUT)') || p.toUpperCase().includes('(O)'));
                                if (outPart) {
                                    const cleanOut = outPart.replace(/\([IiOo]\)/g, '').replace(/\(IN\)/gi, '').replace(/\(OUT\)/gi, '').trim();
                                    if (cleanOut && (cleanOut !== firstPunch || firstIsOut)) checkOut = cleanOut;
                                }
                            } else if (!checkOut || checkOut === '-' || checkOut === '00:00:00') {
                                const lastIsExplicitIn = /\((IN|I)\)/i.test(parts[parts.length - 1] || '');
                                if (lastPunch && lastPunch !== firstPunch && !lastIsExplicitIn) checkOut = lastPunch;
                            }
                        }
                    }

                    if (checkIn && checkOut && checkIn !== '-' && checkOut !== '-' && checkIn !== checkOut) {
                        let hrs = 0;
                        if (normBio && normBio.sessions.length > 0) {
                            hrs = Math.round((normBio.insideSeconds / 3600) * 100) / 100;
                        } else {
                            let diff = parseMinutes(checkOut) - parseMinutes(checkIn);
                            if (diff < 0) diff += 1440;
                            hrs = Math.round((diff / 60) * 100) / 100;
                        }
                        const currSt = String(status || '').toUpperCase().trim();
                        const wasMissed = ['MISSED_IN', 'MISSED_OUT', 'MISSING_IN', 'MISSING_OUT', 'MISSING'].includes(currSt);
                        if (wasMissed || !workHours || workHours === 0 || Math.abs(hrs - workHours) > 0.005) {
                            workHours = hrs;
                        }
                        if (['PRESENT', 'HALF_DAY', 'ABSENT', 'MISSING', 'MISSED_IN', 'MISSED_OUT', 'MISSING_IN', 'MISSING_OUT', 'NOT_RECORDED', 'NOT_MARKED', ''].includes(currSt)) {
                            status = resolveDeptHistoryStatus(currSt, workHours);
                        }
                    } else if (
                        (checkIn && (!checkOut || checkOut === '-' || checkOut === '00:00:00')) ||
                        (checkOut && (!checkIn || checkIn === '-' || checkIn === '00:00:00'))
                    ) {
                        const currSt = String(status || '').toUpperCase().trim();
                        if (!['HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'LEAVE', 'OD', 'ON_DUTY'].includes(currSt)) {
                            const isPastBio = Boolean(rDate && rDate < todayIso);
                            if (checkIn && (!checkOut || checkOut === '-' || checkOut === '00:00:00') && !isPastBio) {
                                status = 'PRESENT';
                            } else {
                                status = checkIn ? 'MISSED_OUT' : 'MISSED_IN';
                            }
                            workHours = 0;
                        }
                    }
                }
            }

            // Holiday & Auto-Sunday overrides for empty-punch rows
            const empDeptName = emp?.current_department_id ? deptMap.get(emp.current_department_id) || null : null;
            const matchedHoliday = findApplicableHolidayForEmployee(compHolidays, rDate, empDeptName);
            const hasPunch = hasAttendancePunchTime(checkIn) || hasAttendancePunchTime(checkOut);
            const stAfterBio = String(status || '').toUpperCase().trim();

            if (matchedHoliday) {
                if (!hasPunch && ['ABSENT', 'MISSING', 'NOT_RECORDED', 'HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', ''].includes(stAfterBio)) {
                    status = holidayStatusAndDetail(matchedHoliday.pr_holiday_name).status;
                }
            } else if (
                !hasPunch &&
                ['ABSENT', 'MISSING', 'NOT_RECORDED', ''].includes(stAfterBio) &&
                isSundayDateStr(rDate) &&
                isAutoSundayWeekOffForDate(autoSundayCfg, rDate)
            ) {
                status = 'WEEK_OFF';
            }

            // Final single-punch status check (today's IN-only punch stays PRESENT until day ends)
            const hasInFinal = hasAttendancePunchTime(checkIn);
            const hasOutFinal = hasAttendancePunchTime(checkOut);
            const isPast = Boolean(rDate && rDate < todayIso);
            if ((hasInFinal && !hasOutFinal) || (!hasInFinal && hasOutFinal)) {
                const stFinal = String(status || '').toUpperCase().trim();
                if (!['HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'LEAVE', 'OD', 'ON_DUTY'].includes(stFinal)) {
                    if (hasInFinal && !hasOutFinal && !isPast) {
                        status = 'PRESENT';
                    } else {
                        status = hasInFinal ? 'MISSED_OUT' : isPast ? 'MISSED_IN' : 'MISSING_IN';
                    }
                }
            }

            // Evaluate OT via centralized evaluator
            const { rules: empRules, fallbackRate } = getEmpRulesAndFallback(emp, a.pr_employee_id);
            const resolvedRule = resolveEffectiveOvertimeRuleForDate(empRules, rDate, {
                empOtApplicable: emp?.emp_ot_applicable ?? 'NO',
                empOtDate: emp?.emp_ot_date ?? null,
                storedOtHours: a.pr_overtime_hours,
                defaultRate: fallbackRate,
            });
            const otEval = evaluateDailyAttendanceOvertime({
                date: rDate,
                status,
                checkIn,
                checkOut,
                workHours,
                storedOtHours: a.pr_overtime_hours,
                fullDayHours,
                attendanceDetail: a.attendanceDetail,
                shift: shiftPolicy,
                resolvedRule,
            });

            if (!attByEmpBizId.has(empBizId)) attByEmpBizId.set(empBizId, []);
            attByEmpBizId.get(empBizId)!.push({
                empBizId,
                date: rDate,
                status,
                otHours: otEval.eligibleOtHours,
                otMinutes: otEval.eligibleOtMinutes ?? Math.round((otEval.eligibleOtHours || 0) * 60),
                pr_full_day_hours: fullDayHours,
            });

            existingEmpDates.add(`${empBizId}|${rDate}`);
            if (emp?.id != null) existingEmpDates.add(`${emp.id}|${rDate}`);
            if (a.pr_employee_id != null) existingEmpDates.add(`${a.pr_employee_id}|${rDate}`);
        }

        // Synthesize holiday entries for active non-driver employees without a pr_attendance row on holiday dates
        if (holidayDatesSet.size > 0) {
            for (const emp of employees) {
                if (emp.pr_employee_type === 'DRIVER') continue;
                if (emp.pr_is_active != null && Number(emp.pr_is_active) !== 1) continue;

                const empBizId = String(emp.pr_employee_id ?? emp.id);
                if (!neededEmpBizIds.has(empBizId)) continue;

                const empDoj = emp.pr_date_of_joining ? normalizeHolidayDateStr(emp.pr_date_of_joining) : null;
                const empDeptName = emp.current_department_id ? deptMap.get(emp.current_department_id) || null : null;
                const fullDayHours =
                    Number(emp.pr_enable_custom_hours_salary) === 1 && Number(emp.pr_full_day_hours) > 0
                        ? Number(emp.pr_full_day_hours)
                        : compFullDayHours || Number(emp.pr_full_day_hours) || 0;

                for (const hDate of holidayDatesSet) {
                    if (empDoj && hDate < empDoj) continue;
                    if (
                        existingEmpDates.has(`${empBizId}|${hDate}`) ||
                        (emp.id != null && existingEmpDates.has(`${emp.id}|${hDate}`))
                    ) {
                        continue;
                    }
                    const matchedHoliday = findApplicableHolidayForEmployee(compHolidays, hDate, empDeptName);
                    if (!matchedHoliday) continue;

                    const holInfo = holidayStatusAndDetail(matchedHoliday.pr_holiday_name);
                    if (!attByEmpBizId.has(empBizId)) attByEmpBizId.set(empBizId, []);
                    attByEmpBizId.get(empBizId)!.push({
                        empBizId,
                        date: hDate,
                        status: holInfo.status,
                        otHours: 0,
                        otMinutes: 0,
                        pr_full_day_hours: fullDayHours,
                    });
                    existingEmpDates.add(`${empBizId}|${hDate}`);
                }
            }
        }

        // Merge attendance metrics into each report segment
        finalReportData = finalReportData.map((row) => {
            const empAtt = attByEmpBizId.get(String(row.employee_id)) || [];
            const segStart = row.from_date;
            const segEnd = row.to_date || monthEndStr;

            let presentDays = 0;
            let absentDays = 0;
            let halfDays = 0;
            let paidLeaveDays = 0;
            let totalOtMinutes = 0;
            let totalOtAmount = 0;

            for (const rec of empAtt) {
                if (rec.date >= segStart && rec.date <= segEnd) {
                    const st = String(rec.status || '').toUpperCase();
                    if (st === 'PRESENT') {
                        presentDays++;
                    } else if (st === 'ABSENT') {
                        absentDays++;
                    } else if (st === 'HALF_DAY') {
                        halfDays++;
                    } else if (
                        ['LEAVE', 'PAID_LEAVE', 'HOLIDAY', 'WEEK_OFF', 'PRESENT_ON_HOLIDAY', 'PRESENT_ON_WEEK_OFF'].includes(st) ||
                        st.includes('LEAVE')
                    ) {
                        paidLeaveDays++;
                    }

                    const otMins = Number(rec.otMinutes) || Math.round((Number(rec.otHours) || 0) * 60);
                    if (otMins > 0) {
                        totalOtMinutes += otMins;
                        const otHoursExact = otMins / 60;
                        const fdh = rec.pr_full_day_hours > 0 ? rec.pr_full_day_hours : 0;
                        if (fdh > 0) {
                            const dailyRate = (row.base_monthly_salary || 0) / 30;
                            const hourlyRate = dailyRate / fdh;
                            totalOtAmount += otHoursExact * hourlyRate;
                        }
                    }
                }
            }

            const totalOtHours = totalOtMinutes / 60;

            const payableDays = presentDays + paidLeaveDays + halfDays * 0.5;
            const dailySalary = (row.base_monthly_salary || 0) / 30;
            const baseSalary = dailySalary * payableDays;
            const earnedSalary = baseSalary + totalOtAmount;

            return {
                ...row,
                presentDays,
                absentDays,
                halfDays,
                paidLeaveDays,
                payableDays,
                otHours: totalOtHours,
                otAmount: totalOtAmount,
                baseSalary,
                salary: earnedSalary,
            };
        });

        // Sort by department name, then employee name, then from_date
        finalReportData.sort((a, b) => {
            if (a.department_name !== b.department_name) {
                return a.department_name.localeCompare(b.department_name);
            }
            if (a.employee_name !== b.employee_name) {
                return a.employee_name.localeCompare(b.employee_name);
            }
            return a.from_date < b.from_date ? -1 : a.from_date > b.from_date ? 1 : 0;
        });

        return NextResponse.json({ success: true, data: finalReportData });
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Failed to load department history report';
        console.error('Department History Report Error:', error);
        return NextResponse.json({ success: false, message }, { status: 500 });
    }
}
