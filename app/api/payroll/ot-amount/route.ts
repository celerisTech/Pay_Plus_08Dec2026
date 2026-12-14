import { NextResponse } from 'next/server';
import pool from '@/lib/db';
import { RowDataPacket } from 'mysql2/promise';
import { verifyAuth, checkPermission } from '@/app/api/utils/auth';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';
import { matchesEmployeeFilter } from '@/lib/utils/employeeFilter';
import {
    calculatePayrollOvertime,
    resolveEffectiveOvertimeRuleForDate,
    OvertimeRuleRecord
} from '@/lib/centralized-ot-calculator';
import { enrichPayrollAttendanceRecords } from '@/lib/payroll-attendance-enrichment';
import {
    prepareReportContext,
    selectAuthoritativePreparedRows,
} from '@/lib/report-preparation';
export const dynamic = 'force-dynamic';

interface EmployeeOTComputationInput {
    empId: number;
    businessEmpId: number | null;
    companyId: number | null;
    isEmpOtApplicable: boolean;
    prOtApplicable: string | null;
    prOtDateStr: string | null;
    defaultFullDayHours: number;
    empCustomHoursEnabled?: number | boolean | null;
    empFullDayHours?: number | string | null;
    companyFullDayHours?: number | string | null;
    otRulesRows: RowDataPacket[];
    companyCompRules: RowDataPacket[];
    shiftAssignments: RowDataPacket[];
    salaryRows: RowDataPacket[];
    payrollRecords: RowDataPacket[];
    monthsWithAnyLock: Set<string>;
    dailyRowsByMonth: Map<string, RowDataPacket[]>;
    months: string[];
    includeDailyDetails: boolean;
    ignoreSalaryPreparation?: boolean;
}

interface ComputedMonthOT {
    month: string;
    otAmount: number;
    otHours: number;
    otMinutes: number;
    eligibleOtHours: number;
    otRatePerHour: number;
    hasSplitRates: boolean;
    appliedRates: number[];
    is_ot_assigned: boolean;
    is_calculated: boolean;
    month_has_any_locked: boolean;
    ot_status: string;
    ot_status_label: string;
    ot_message?: string;
    dailyDetails?: Array<{
        date: string;
        checkIn: string | null;
        checkOut: string | null;
        workHours: number;
        otHours: number;
        otMinutes: number;
        rawOtHours: number;
        rawOtMinutes: number;
        otRatePerHour: number;
        otAmount: number;
        remarks: string;
        status: string;
    }>;
}

function normalizeAttendanceRows(dailyRows: RowDataPacket[]): RowDataPacket[] {
    return dailyRows.map((row) => {
        let workHrs = parseFloat(String(row.pr_work_hours || '0')) || 0;
        if (workHrs <= 0 && row.pr_check_in && row.pr_check_out && row.pr_check_in !== row.pr_check_out) {
            try {
                const [h1, m1] = String(row.pr_check_in).split(':').map(Number);
                const [h2, m2] = String(row.pr_check_out).split(':').map(Number);
                if (!isNaN(h1) && !isNaN(m1) && !isNaN(h2) && !isNaN(m2)) {
                    let diffMins = (h2 * 60 + m2) - (h1 * 60 + m1);
                    if (diffMins < 0) diffMins += 24 * 60;
                    workHrs = Math.round((diffMins / 60) * 100) / 100;
                }
            } catch {}
        }
        return { ...row, pr_work_hours: workHrs };
    });
}

function resolveBaselineCustomRate(
    otRulesRows: RowDataPacket[],
    companyCompRules: RowDataPacket[],
    salaryRows: RowDataPacket[]
): number {
    let fallbackHistoricalRate = 0;
    const activeOtRuleRows = otRulesRows.filter(r => Number(r.pr_is_active) !== 0);
    if (activeOtRuleRows.length > 0) {
        const rWithRate = activeOtRuleRows.find(r => parseFloat(r.pr_ot_rate_per_hour) > 0);
        if (rWithRate) fallbackHistoricalRate = parseFloat(rWithRate.pr_ot_rate_per_hour);
    }
    if (fallbackHistoricalRate <= 0 && activeOtRuleRows.length === 0 && companyCompRules.length > 0) {
        const r = parseFloat(companyCompRules[0].pr_ot_rate_per_hour);
        if (!isNaN(r) && r > 0) {
            fallbackHistoricalRate = r;
        }
    }

    let customRate = fallbackHistoricalRate;

    if (customRate <= 0 && activeOtRuleRows.length === 0 && companyCompRules.length > 0) {
        const r = parseFloat(companyCompRules[0].pr_ot_rate_per_hour);
        if (!isNaN(r) && r > 0) {
            customRate = r;
        }
    }

    if (customRate <= 0 && activeOtRuleRows.length === 0 && salaryRows.length > 0) {
        const salOtRate = parseFloat(salaryRows[0].pr_ot_rate_per_hour || '0');
        const hrRate = parseFloat(salaryRows[0].pr_hourly_rate || '0');
        if (salOtRate > 0) {
            customRate = salOtRate;
        } else if (hrRate > 0) {
            customRate = hrRate;
        } else {
            const basic = parseFloat(salaryRows[0].pr_basic_salary || salaryRows[0].pr_ctc_monthly || '0');
            if (basic > 0) {
                customRate = Math.round((basic / 26 / 8) * 100) / 100;
            }
        }
    }

    return customRate;
}

function computeEmployeeMonthsOT(input: EmployeeOTComputationInput) {
    const {
        prOtApplicable,
        prOtDateStr,
        defaultFullDayHours,
        empCustomHoursEnabled,
        empFullDayHours,
        companyFullDayHours,
        otRulesRows,
        companyCompRules,
        shiftAssignments,
        salaryRows,
        payrollRecords,
        monthsWithAnyLock,
        dailyRowsByMonth,
        months,
        includeDailyDetails,
    } = input;

    const customRate = resolveBaselineCustomRate(otRulesRows, companyCompRules, salaryRows);
    const resultData: ComputedMonthOT[] = [];

    for (const monthStr of months) {
        const [year, month] = monthStr.split('-');
        const yearNum = parseInt(year, 10);
        const monthNum = parseInt(month, 10);
        const startDate = `${year}-${month}-01`;
        const lastDayOfMonth = new Date(yearNum, monthNum, 0).getDate();
        const endDate = `${year}-${month}-${String(lastDayOfMonth).padStart(2, '0')}`;

        const monthPreparedRows = payrollRecords.filter((r) => {
            const pm = String(r.payroll_month || r.pr_payroll_month || '').trim();
            return pm === monthStr || pm.startsWith(monthStr);
        });
        const authoritativePrepared = monthPreparedRows.length > 0
            ? selectAuthoritativePreparedRows(monthPreparedRows, monthStr)
            : [];

        if (authoritativePrepared.length === 0 && !input.ignoreSalaryPreparation) {
            const monthHasAnyLocked = monthsWithAnyLock.has(monthStr);
            resultData.push({
                month: monthStr,
                otAmount: 0,
                otHours: 0,
                otMinutes: 0,
                eligibleOtHours: 0,
                otRatePerHour: 0,
                hasSplitRates: false,
                appliedRates: [],
                is_ot_assigned: false,
                is_calculated: false,
                month_has_any_locked: monthHasAnyLocked,
                ot_status: monthHasAnyLocked ? 'STILL_NOT_CALCULATED' : 'NOT_CALCULATED',
                ot_status_label: monthHasAnyLocked
                    ? 'Still now not calculated on this month'
                    : 'Not Yet calculated on this month',
                ...(includeDailyDetails ? { dailyDetails: [] } : {}),
            });
            continue;
        }

        const savedPayrollOtHours = authoritativePrepared.reduce((s, r) => s + (parseFloat(r.pr_ot_hours) || 0), 0);
        const savedPayrollOtAmount = authoritativePrepared.reduce((s, r) => s + (parseFloat(r.pr_ot_amount) || 0), 0);
        const savedPayrollRate = parseFloat(authoritativePrepared[0]?.pr_ot_rate_per_hour) || 0;
        const savedSystemOtAmount = authoritativePrepared.reduce((s, r) => s + (parseFloat(r.pr_system_ot_amount) || 0), 0);
        const savedSystemOtHours = authoritativePrepared.reduce((s, r) => s + (parseFloat(r.pr_system_ot_hours) || 0), 0);
        const hasPayrollGenerated = true;
        const hasManualPayrollOverride = hasPayrollGenerated && savedSystemOtAmount > 0 && (
            Math.abs(savedPayrollOtAmount - savedSystemOtAmount) > 0.01 ||
            Math.abs(savedPayrollOtHours - savedSystemOtHours) > 0.01
        );

        const normalizedDailyRows = normalizeAttendanceRows(dailyRowsByMonth.get(monthStr) || []);

        const empMasterSummary = {
            pr_ot_applicable: prOtApplicable,
            pr_ot_date: prOtDateStr,
            pr_ot_rate_per_hour: customRate,
            pr_enable_custom_hours_salary: empCustomHoursEnabled ?? null,
            pr_full_day_hours: empFullDayHours ?? null,
            company_full_day_hours: companyFullDayHours ?? defaultFullDayHours
        };

        const payrollOtRes = calculatePayrollOvertime({
            isOtAssigned: (hasPayrollGenerated && normalizedDailyRows.length === 0)
                ? (savedPayrollOtAmount > 0 || savedPayrollOtHours > 0 || savedPayrollRate > 0)
                : undefined,
            pr_ot_applicable: prOtApplicable,
            otRatePerHour: customRate,
            historicalFallbackRate: customRate,
            dailyOtEntries: normalizedDailyRows,
            rulesHistory: otRulesRows as OvertimeRuleRecord[],
            empMaster: empMasterSummary,
            shiftAssignments,
            fullDayHours: defaultFullDayHours,
            periodEndDate: endDate
        });

        let isMonthAssigned = payrollOtRes.isAssigned;
        if (!hasPayrollGenerated && !isMonthAssigned) {
            const startRes = resolveEffectiveOvertimeRuleForDate(
                otRulesRows as OvertimeRuleRecord[],
                startDate,
                { empOtApplicable: prOtApplicable, empOtDate: prOtDateStr, defaultRate: customRate }
            );
            const endRes = resolveEffectiveOvertimeRuleForDate(
                otRulesRows as OvertimeRuleRecord[],
                endDate,
                { empOtApplicable: prOtApplicable, empOtDate: prOtDateStr, defaultRate: customRate }
            );
            if ((startRes.isEligible && startRes.ratePerHour > 0) || (endRes.isEligible && endRes.ratePerHour > 0)) {
                isMonthAssigned = true;
            }
        }

        if (!isMonthAssigned) {
            resultData.push({
                month: monthStr,
                otAmount: 0,
                otHours: 0,
                otMinutes: 0,
                eligibleOtHours: 0,
                otRatePerHour: 0,
                hasSplitRates: false,
                appliedRates: [],
                is_ot_assigned: false,
                is_calculated: true,
                month_has_any_locked: true,
                ot_status: 'NOT_ASSIGNED',
                ot_status_label: 'NOT ASSIGNED',
                ...(includeDailyDetails ? { dailyDetails: [] } : {})
            });
            continue;
        }

        const dailyDetails = (payrollOtRes.dailyBreakdown || [])
            .filter((d) => d.otMinutes > 0 || d.rawOtMinutes > 0)
            .map((d) => ({
                date: d.date,
                checkIn: d.checkIn,
                checkOut: d.checkOut,
                workHours: d.workHours,
                otHours: d.otHours,
                otMinutes: d.otMinutes,
                rawOtHours: d.rawOtHours,
                rawOtMinutes: d.rawOtMinutes,
                otRatePerHour: d.otRatePerHour,
                otAmount: d.otAmount,
                remarks: d.remarks,
                status: d.status
            }));

        const appliedRates = Array.from(
            new Set(
                dailyDetails
                    .map((d) => Math.round((d.otRatePerHour || 0) * 100) / 100)
                    .filter((r) => r > 0)
            )
        );
        const hasSplitRates = appliedRates.length > 1;

        const resolvedMonthEnd = resolveEffectiveOvertimeRuleForDate(
            otRulesRows as OvertimeRuleRecord[],
            endDate,
            { empOtApplicable: prOtApplicable, empOtDate: prOtDateStr, defaultRate: customRate }
        );
        const effectiveRate = (hasManualPayrollOverride && savedPayrollRate > 0 && !hasSplitRates)
            ? savedPayrollRate
            : (payrollOtRes.ratePerHour || resolvedMonthEnd.ratePerHour || customRate);

        let otAmount = payrollOtRes.amount;
        let monthlyOtHours = payrollOtRes.hours;

        if (hasManualPayrollOverride || (normalizedDailyRows.length === 0 && savedPayrollOtAmount > 0)) {
            otAmount = savedPayrollOtAmount;
            if (savedPayrollOtHours > 0) {
                monthlyOtHours = savedPayrollOtHours;
            }
        }

        const finalHours = (hasManualPayrollOverride || (normalizedDailyRows.length === 0 && savedPayrollOtHours > 0))
            ? savedPayrollOtHours
            : monthlyOtHours;
        const eligibleOt = parseFloat(monthlyOtHours.toFixed(2));
        const finalMinutes = Math.round(finalHours * 60);

        resultData.push({
            month: monthStr,
            otAmount: parseFloat(otAmount.toFixed(2)),
            otHours: parseFloat(finalHours.toFixed(2)),
            otMinutes: finalMinutes,
            eligibleOtHours: eligibleOt,
            otRatePerHour: effectiveRate,
            hasSplitRates,
            appliedRates,
            is_ot_assigned: true,
            is_calculated: true,
            month_has_any_locked: true,
            ot_status: eligibleOt > 0 ? 'ASSIGNED_HOURS' : 'ASSIGNED_ZERO',
            ot_status_label: (payrollOtRes.formattedHM && payrollOtRes.formattedHM !== '0m') ? payrollOtRes.formattedHM : (eligibleOt > 0 ? `${eligibleOt.toFixed(2)} hrs` : '0.00 hrs'),
            ot_message: payrollOtRes.otMessage || '',
            ...(includeDailyDetails ? { dailyDetails } : {})
        });
    }

    return resultData;
}

export async function GET(request: Request) {
    // 🛡️ RBAC Check
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
        return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
    }
    const hasPermissionFlag = (await checkPermission(user.userId, 'OT_AMOUNT', 'view')) ||
        (await checkPermission(user.userId, 'PAYROLL', 'view'));
    if (!hasPermissionFlag) {
        return NextResponse.json({ message: 'Permission Denied: Cannot view payroll data' }, { status: 403 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const employeeId = searchParams.get('employeeId');
        const singleMonthParam = searchParams.get('month');
        const fromMonthParam = searchParams.get('fromMonth');
        const toMonthParam = searchParams.get('toMonth');
        const ignoreSalaryPreparation = searchParams.get('ignoreSalaryPreparation') === 'true';

        const months: string[] = [];
        if (singleMonthParam && /^\d{4}-\d{2}$/.test(singleMonthParam)) {
            months.push(singleMonthParam);
        } else {
            let toDate = new Date();
            if (toMonthParam) {
                const [year, month] = toMonthParam.split('-');
                toDate = new Date(parseInt(year), parseInt(month) - 1, 1);
            } else {
                toDate = new Date(toDate.getFullYear(), toDate.getMonth(), 1);
            }

            let fromDate = new Date(toDate.getFullYear(), toDate.getMonth() - 2, 1);
            if (fromMonthParam) {
                const [year, month] = fromMonthParam.split('-');
                fromDate = new Date(parseInt(year), parseInt(month) - 1, 1);
            }

            // Swap if out of order
            if (fromDate > toDate) {
                const temp = fromDate;
                fromDate = toDate;
                toDate = temp;
            }

            const current = new Date(fromDate.getFullYear(), fromDate.getMonth(), 1);
            let safetyCount = 0;
            while (current <= toDate && safetyCount < 24) {
                const year = current.getFullYear();
                const month = String(current.getMonth() + 1).padStart(2, '0');
                months.push(`${year}-${month}`);
                current.setMonth(current.getMonth() + 1);
                safetyCount++;
            }
        }

        const connection = await pool.getConnection();
        try {
            // Mode A: All Employees Summary (default OT Report overview with server-side pagination)
            if (!employeeId) {
                const reqCompanyId = searchParams.get('companyId') || searchParams.get('company_id') || request.headers.get('x-company-id');
                const isSuperUser = ['ADMIN', 'SUPERADMIN', 'OWNER'].includes((user.role || '').toUpperCase());
                const effectiveCompanyId = reqCompanyId || (!isSuperUser && user.companyId ? user.companyId : null);
                const parsedCompanyId = effectiveCompanyId ? parseInt(String(effectiveCompanyId), 10) : null;
                await prepareReportContext(parsedCompanyId);

                const roleUpper = (user.role || '').toUpperCase();
                const isDeptScoped = ['DEPT_USER', 'DEPT_HEAD', 'DEPARTMENT HEAD'].includes(roleUpper);

                const departmentFilter = (searchParams.get('department') || '').trim();
                const subdepartmentFilter = (searchParams.get('subdepartment') || '').trim();
                const searchFilter = (searchParams.get('search') || '').trim();
                const otStatusFilter = (searchParams.get('otStatus') || 'ALL').toUpperCase();
                const limitParam = searchParams.get('limit');
                const isAllExport = limitParam === 'all' || searchParams.get('all') === 'true';
                const pageSize = isAllExport ? 0 : Math.min(100, Math.max(1, parseInt(limitParam || '20', 10) || 20));
                const requestedPage = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1);

                const monthsWithAnyLock = new Set<string>();
                if (months.length > 0) {
                    const monthLikes = months.map(() => 'LEFT(sp.payroll_month, 7) = ?').join(' OR ');
                    const lockQueryParams: Array<string | number> = [...months];
                    let lockSql = `
                        SELECT DISTINCT LEFT(sp.payroll_month, 7) AS ym
                        FROM pr_salary_preparation sp
                        WHERE sp.is_locked = 1
                          AND (${monthLikes})
                    `;
                    if (parsedCompanyId) {
                        lockSql += ` AND sp.pr_company_id = ?`;
                        lockQueryParams.push(parsedCompanyId);
                    }
                    const [lockRows] = await connection.query<RowDataPacket[]>(lockSql, lockQueryParams);
                    for (const lr of lockRows || []) {
                        if (lr.ym) monthsWithAnyLock.add(String(lr.ym));
                    }
                }

                if (monthsWithAnyLock.size === 0 && !ignoreSalaryPreparation) {
                    const emptyPrepRes = NextResponse.json({
                        success: true,
                        mode: 'summary',
                        months,
                        preparationState: 'NOT_CALCULATED',
                        lockedCount: 0,
                        remainingCount: 0,
                        page: 1,
                        limit: pageSize || 0,
                        total: 0,
                        totalPages: 1,
                        data: []
                    });
                    emptyPrepRes.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                    emptyPrepRes.headers.set('Pragma', 'no-cache');
                    emptyPrepRes.headers.set('Expires', '0');
                    return emptyPrepRes;
                }

                const empConditions: string[] = [
                    '(e.pr_is_active = 1 OR e.pr_is_active IS NULL)',
                    "(UPPER(e.pr_employment_status) = 'ACTIVE' OR e.pr_employment_status IS NULL OR e.pr_employment_status = '' OR UPPER(e.pr_employment_status) NOT IN ('TERMINATED', 'RELIEVED', 'INACTIVE', 'RESIGNED'))",
                    "(e.pr_employee_type != 'DRIVER' OR e.pr_employee_type IS NULL)",
                    "(EXISTS (SELECT 1 FROM pr_salary_structure s WHERE (s.pr_employee_id = e.pr_employee_id OR s.pr_employee_id = e.id) AND s.pr_is_active = 1) OR EXISTS (SELECT 1 FROM pr_salary_preparation sp WHERE sp.is_locked = 1 AND (sp.pr_company_id = e.pr_company_id OR e.pr_company_id IS NULL) AND sp.employee_id = e.pr_employee_id))"
                ];
                const empParams: Array<string | number> = [];

                if (effectiveCompanyId) {
                    empConditions.push('e.pr_company_id = ?');
                    empParams.push(parseInt(String(effectiveCompanyId), 10));
                }
                if (isDeptScoped) {
                    if (!user.departmentId) {
                        empConditions.push('1 = 0');
                    } else {
                        empConditions.push('e.pr_department_id = ?');
                        empParams.push(user.departmentId);
                    }
                }
                if (departmentFilter) {
                    empConditions.push('dept.pr_department_name = ?');
                    empParams.push(departmentFilter);
                }
                if (subdepartmentFilter) {
                    empConditions.push('sub.pr_subcategory_name = ?');
                    empParams.push(subdepartmentFilter);
                }

                const [empMasterRows] = await connection.query<RowDataPacket[]>(
                    `SELECT e.id, e.pr_employee_id, e.pr_company_id,
                            e.pr_first_name, e.pr_middle_name, e.pr_last_name,
                            COALESCE(e.pr_ot_applicable, 'NO') AS pr_ot_applicable,
                            DATE_FORMAT(e.pr_ot_date, '%Y-%m-%d') as pr_ot_date_str,
                            dept.pr_department_name,
                            sub.pr_subcategory_name,
                            desig.pr_designation_name,
                            e.pr_enable_custom_hours_salary,
                            c.pr_full_day_hours as company_full_day_hours,
                            COALESCE(
                              NULLIF(c.pr_full_day_hours, 0),
                              0
                            ) as full_day_hours
                     FROM pr_employee_master e
                     LEFT JOIN pr_company_master c ON e.pr_company_id = c.pr_company_id
                     LEFT JOIN pr_department_master dept ON e.pr_department_id = dept.pr_department_id
                     LEFT JOIN pr_department_subcategory_master sub ON e.pr_subcategory_id = sub.pr_subcategory_id
                     LEFT JOIN pr_designation_master desig ON e.pr_designation_id = desig.pr_designation_id
                     WHERE ${empConditions.join(' AND ')}
                     ORDER BY CASE WHEN e.pr_employee_id REGEXP '^[0-9]+$' THEN CAST(e.pr_employee_id AS UNSIGNED) ELSE 999999999 END ASC, e.pr_employee_id ASC, e.id ASC`,
                    empParams
                );

                // Deduplicate canonical employees by pr_employee_id || id, then apply search filter
                const seenEmpKeys = new Set<string>();
                const matchedEmployees = empMasterRows.filter((emp) => {
                    const key = String(emp.pr_employee_id || emp.id || '');
                    if (!key || seenEmpKeys.has(key)) return false;
                    seenEmpKeys.add(key);
                    if (searchFilter && !matchesEmployeeFilter(emp, searchFilter)) return false;
                    return true;
                });

                if (matchedEmployees.length === 0 || months.length === 0) {
                    const emptyRes = NextResponse.json({
                        success: true,
                        mode: 'summary',
                        months,
                        page: 1,
                        limit: pageSize || 0,
                        total: 0,
                        totalPages: 1,
                        data: []
                    });
                    emptyRes.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                    return emptyRes;
                }

                // When otStatus === 'ALL' and paginated, slice to ONLY the current page's employees BEFORE running heavy OT queries!
                const canPrePaginate = !isAllExport && otStatusFilter === 'ALL';
                const preTotal = matchedEmployees.length;
                const preTotalPages = canPrePaginate ? Math.max(1, Math.ceil(preTotal / pageSize)) : 1;
                const preSafePage = canPrePaginate ? Math.min(requestedPage, preTotalPages) : requestedPage;
                const targetEmployees = canPrePaginate
                    ? matchedEmployees.slice((preSafePage - 1) * pageSize, preSafePage * pageSize)
                    : matchedEmployees;

                const targetEmpIds = targetEmployees.map(e => Number(e.id));
                const empIdPlaceholders = targetEmpIds.map(() => '?').join(',');

                const rangeStart = `${months[0]}-01`;
                const [lastY, lastM] = months[months.length - 1].split('-').map(Number);
                const rangeEnd = `${months[months.length - 1]}-${String(new Date(lastY, lastM, 0).getDate()).padStart(2, '0')}`;

                // Bulk fetch OT rules scoped to targetEmployees + company-wide rules
                const [allOtRules] = await connection.query<RowDataPacket[]>(
                    `SELECT r.*,
                            DATE_FORMAT(r.pr_ot_date, '%Y-%m-%d') as pr_ot_date_str,
                            DATE_FORMAT(r.pr_created_at, '%Y-%m-%d') as pr_created_at_str,
                            e.id as resolved_emp_pk
                     FROM pr_overtime_rules r
                     LEFT JOIN pr_employee_master e ON (r.pr_employee_id IS NOT NULL AND ${sqlEmployeeJoinOn('r', 'e', { preference: 'pk_first' })})
                     WHERE r.pr_attendance_id IS NULL
                       AND (r.pr_employee_id IS NULL OR e.id IN (${empIdPlaceholders}))
                     ORDER BY CASE WHEN r.pr_employee_id IS NOT NULL THEN 0 ELSE 1 END ASC,
                              CASE WHEN r.pr_ot_date IS NOT NULL THEN 0 ELSE 1 END ASC,
                              COALESCE(DATE(r.pr_ot_date), DATE(r.pr_created_at)) DESC,
                              r.pr_ot_rule_id DESC`,
                    targetEmpIds
                );

                const empRulesMap = new Map<number, RowDataPacket[]>();
                const compRulesMap = new Map<number, RowDataPacket[]>();
                const compActiveRulesMap = new Map<number, RowDataPacket[]>();

                for (const r of allOtRules) {
                    if (r.pr_employee_id !== null && r.pr_employee_id !== undefined) {
                        if (r.resolved_emp_pk) {
                            const pk = Number(r.resolved_emp_pk);
                            if (!empRulesMap.has(pk)) empRulesMap.set(pk, []);
                            empRulesMap.get(pk)!.push(r);
                        }
                    } else if (r.pr_company_id) {
                        const cid = Number(r.pr_company_id);
                        if (!compRulesMap.has(cid)) compRulesMap.set(cid, []);
                        compRulesMap.get(cid)!.push(r);
                        if (Number(r.pr_is_active) === 1 || r.pr_is_active === null) {
                            if (!compActiveRulesMap.has(cid)) compActiveRulesMap.set(cid, []);
                            compActiveRulesMap.get(cid)!.push(r);
                        }
                    }
                }

                // Bulk fetch active shift assignments scoped to targetEmployees
                let allShiftAssignments: RowDataPacket[] = [];
                try {
                    const [saRows] = await connection.query<RowDataPacket[]>(
                        `SELECT sa.pr_shift_assignment_id, sa.pr_employee_id,
                                DATE_FORMAT(sa.pr_from_date, '%Y-%m-%d') as pr_from_date,
                                DATE_FORMAT(sa.pr_to_date, '%Y-%m-%d') as pr_to_date,
                                s.pr_start_time, s.pr_end_time, s.pr_grace_out_minutes, s.pr_break_minutes,
                                s.pr_is_night_shift, s.pr_is_saturday_short_day, s.pr_short_days,
                                s.pr_saturday_start_time, s.pr_saturday_end_time, s.pr_saturday_break_minutes,
                                s.pr_saturday_grace_out_minutes, s.pr_saturday_full_day_hours,
                                e.id as resolved_emp_pk
                         FROM pr_shift_assignment sa
                         INNER JOIN pr_shift_master s ON sa.pr_shift_id = s.pr_shift_id
                         INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('sa', 'e', { preference: 'business_first', companyCheck: false })}
                         WHERE sa.pr_is_active = 1 AND s.pr_is_active = 1
                           AND e.id IN (${empIdPlaceholders})
                         ORDER BY sa.pr_from_date DESC, sa.pr_shift_assignment_id DESC`,
                        targetEmpIds
                    );
                    allShiftAssignments = saRows || [];
                } catch {
                    try {
                        const [saRows] = await connection.query<RowDataPacket[]>(
                            `SELECT sa.pr_shift_assignment_id, sa.pr_employee_id,
                                    DATE_FORMAT(sa.pr_from_date, '%Y-%m-%d') as pr_from_date,
                                    DATE_FORMAT(sa.pr_to_date, '%Y-%m-%d') as pr_to_date,
                                    s.pr_start_time, s.pr_end_time, s.pr_grace_out_minutes, s.pr_break_minutes,
                                    s.pr_is_night_shift,
                                    e.id as resolved_emp_pk
                             FROM pr_shift_assignment sa
                             INNER JOIN pr_shift_master s ON sa.pr_shift_id = s.pr_shift_id
                             INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('sa', 'e', { preference: 'business_first', companyCheck: false })}
                             WHERE sa.pr_is_active = 1 AND s.pr_is_active = 1
                               AND e.id IN (${empIdPlaceholders})
                             ORDER BY sa.pr_from_date DESC, sa.pr_shift_assignment_id DESC`,
                            targetEmpIds
                        );
                        allShiftAssignments = saRows || [];
                    } catch {}
                }

                const shiftMap = new Map<number, RowDataPacket[]>();
                for (const sa of allShiftAssignments) {
                    const pk = Number(sa.resolved_emp_pk);
                    if (!shiftMap.has(pk)) shiftMap.set(pk, []);
                    shiftMap.get(pk)!.push(sa);
                }

                // Bulk fetch salary structures scoped to targetEmployees
                const salaryMap = new Map<number, RowDataPacket[]>();
                try {
                    const [salRows] = await connection.query<RowDataPacket[]>(
                        `SELECT ss.pr_hourly_rate, ss.pr_basic_salary, ss.pr_ctc_monthly, ss.pr_ot_rate_per_hour,
                                e.id as resolved_emp_pk
                         FROM pr_salary_structure ss
                         INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('ss', 'e', { preference: 'pk_first' })}
                         WHERE e.id IN (${empIdPlaceholders})
                         ORDER BY ss.pr_is_active DESC, ss.pr_salary_structure_id DESC`,
                        targetEmpIds
                    );
                    for (const row of salRows || []) {
                        const pk = Number(row.resolved_emp_pk);
                        if (!salaryMap.has(pk)) salaryMap.set(pk, []);
                        salaryMap.get(pk)!.push(row);
                    }
                } catch {}

                // Bulk fetch locked pr_salary_preparation rows for months in range & targetEmployees
                const payrollMap = new Map<number, RowDataPacket[]>();
                const monthPlaceholders = months.map(() => '?').join(',');
                try {
                    const [pRows] = await connection.query<RowDataPacket[]>(
                        `SELECT sp.id, sp.payroll_month, sp.salary_type,
                                DATE_FORMAT(sp.period_start_date, '%Y-%m-%d') AS period_start_str,
                                DATE_FORMAT(sp.period_end_date, '%Y-%m-%d') AS period_end_str,
                                sp.prepared_at,
                                sp.pr_ot_hours, sp.pr_ot_amount, sp.pr_ot_rate_per_hour,
                                sp.pr_system_ot_hours, sp.pr_system_ot_amount,
                                e.id as resolved_emp_pk
                         FROM pr_salary_preparation sp
                         INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('sp', 'e', { column: 'employee_id', preference: 'business_first' })}
                         WHERE sp.is_locked = 1
                           AND LEFT(sp.payroll_month, 7) IN (${monthPlaceholders})
                           AND e.id IN (${empIdPlaceholders})`,
                        [...months, ...targetEmpIds]
                    );
                    for (const row of pRows || []) {
                        const pk = Number(row.resolved_emp_pk);
                        if (!payrollMap.has(pk)) payrollMap.set(pk, []);
                        payrollMap.get(pk)!.push(row);
                    }
                } catch {}

                // Bulk fetch daily attendance across the month range for targetEmployees only
                const [allDailyRows] = await connection.query<RowDataPacket[]>(
                    `SELECT a.pr_attendance_id,
                            a.pr_employee_id,
                            COALESCE(a.pr_company_id, e.pr_company_id) as pr_company_id,
                            DATE_FORMAT(a.pr_attendance_date, '%Y-%m-%d') as pr_attendance_date,
                            a.pr_check_in,
                            a.pr_check_out,
                            COALESCE(a.pr_work_hours, 0) as pr_work_hours,
                            COALESCE(a.pr_overtime_hours, 0) as pr_overtime_hours,
                            a.pr_attendance_detail,
                            a.pr_punch_records,
                            a.pr_created_by,
                            a.pr_updated_by,
                            COALESCE(
                              NULLIF(c.pr_full_day_hours, 0),
                              NULLIF(a.pr_full_day_hours, 0),
                              0
                            ) as pr_full_day_hours,
                            a.pr_status,
                            e.id as resolved_emp_pk
                     FROM pr_attendance a
                     INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('a', 'e', { preference: 'business_first' })}
                     LEFT JOIN pr_company_master c ON COALESCE(a.pr_company_id, e.pr_company_id) = c.pr_company_id
                     WHERE a.pr_attendance_date >= ?
                       AND a.pr_attendance_date <= ?
                       AND e.id IN (${empIdPlaceholders})
                     ORDER BY a.pr_attendance_date ASC`,
                    [rangeStart, rangeEnd, ...targetEmpIds]
                );

                const empByPkMap = new Map<number, RowDataPacket>();
                for (const emp of targetEmployees) {
                    empByPkMap.set(Number(emp.id), emp);
                }

                await enrichPayrollAttendanceRecords({
                    rows: allDailyRows || [],
                    getEmpContext: (row) => {
                        const pk = Number(row.resolved_emp_pk);
                        const emp = empByPkMap.get(pk);
                        return {
                            empKeys: [pk, emp?.pr_employee_id, row.pr_employee_id],
                            companyId: Number(row.pr_company_id ?? emp?.pr_company_id ?? 0) || null,
                            empMaster: emp ? {
                                pr_enable_custom_hours_salary: emp.pr_enable_custom_hours_salary,
                                pr_full_day_hours: emp.emp_full_day_hours,
                                company_full_day_hours: emp.company_full_day_hours
                            } : null,
                            shiftAssignments: shiftMap.get(pk) || []
                        };
                    }
                });

                const attendanceMap = new Map<number, Map<string, RowDataPacket[]>>();
                for (const row of allDailyRows || []) {
                    const pk = Number(row.resolved_emp_pk);
                    const monthKey = String(row.pr_attendance_date || '').slice(0, 7);
                    if (!monthKey) continue;
                    if (!attendanceMap.has(pk)) attendanceMap.set(pk, new Map());
                    const empAttMap = attendanceMap.get(pk)!;
                    if (!empAttMap.has(monthKey)) empAttMap.set(monthKey, []);
                    empAttMap.get(monthKey)!.push(row);
                }

                const paidByEmpMap = new Map<string, number>();
                if (months.length > 0) {
                    try {
                        const ledgerSql = parsedCompanyId
                            ? `SELECT pr_company_id, pr_employee_id, COALESCE(SUM(pr_paid_ot_amount), 0) AS paid_amount
                               FROM pr_ot_ledger
                               WHERE pr_company_id = ? AND pr_month IN (?)
                               GROUP BY pr_company_id, pr_employee_id`
                            : `SELECT pr_company_id, pr_employee_id, COALESCE(SUM(pr_paid_ot_amount), 0) AS paid_amount
                               FROM pr_ot_ledger
                               WHERE pr_month IN (?)
                               GROUP BY pr_company_id, pr_employee_id`;
                        const ledgerParams = parsedCompanyId ? [parsedCompanyId, months] : [months];
                        const [ledgerRows] = await pool.query<RowDataPacket[]>(ledgerSql, ledgerParams);
                        for (const lr of ledgerRows) {
                            const key = `${Number(lr.pr_company_id || 0)}:${Number(lr.pr_employee_id)}`;
                            paidByEmpMap.set(key, Number(lr.paid_amount || 0));
                        }
                    } catch {
                        // pr_ot_ledger may not exist yet
                    }
                }

                const computedRows = targetEmployees.map((emp) => {
                    const empPk = Number(emp.id);
                    const companyId = emp.pr_company_id ? Number(emp.pr_company_id) : null;
                    const combinedRules = [
                        ...(empRulesMap.get(empPk) || []),
                        ...(companyId ? (compRulesMap.get(companyId) || []) : [])
                    ];
                    const companyActiveRules = companyId ? (compActiveRulesMap.get(companyId) || []) : [];

                    const monthlyResults = computeEmployeeMonthsOT({
                        empId: empPk,
                        businessEmpId: emp.pr_employee_id || null,
                        companyId,
                        isEmpOtApplicable: (emp.pr_ot_applicable || 'NO').toUpperCase() === 'YES',
                        prOtApplicable: emp.pr_ot_applicable,
                        prOtDateStr: emp.pr_ot_date_str || null,
                        defaultFullDayHours: parseFloat(String(emp.full_day_hours || '0')) || 0,
                        empCustomHoursEnabled: emp.pr_enable_custom_hours_salary,
                        empFullDayHours: emp.emp_full_day_hours,
                        companyFullDayHours: emp.company_full_day_hours,
                        otRulesRows: combinedRules,
                        companyCompRules: companyActiveRules,
                        shiftAssignments: shiftMap.get(empPk) || [],
                        salaryRows: salaryMap.get(empPk) || [],
                        payrollRecords: payrollMap.get(empPk) || [],
                        monthsWithAnyLock,
                        dailyRowsByMonth: attendanceMap.get(empPk) || new Map(),
                        months,
                        includeDailyDetails: false,
                        ignoreSalaryPreparation
                    });

                    const calculatedMonths = monthlyResults.filter(m => m.is_calculated === true);
                    const hasRemainingUncalculated = monthlyResults.some(m => m.ot_status === 'STILL_NOT_CALCULATED');
                    const assignedMonths = calculatedMonths.filter(m => m.is_ot_assigned === true);
                    const totalOtMinutes = assignedMonths.reduce((sum, m) => sum + (m.otMinutes || 0), 0);
                    const totalOtHours = parseFloat((totalOtMinutes / 60).toFixed(2));
                    const totalOtAmount = parseFloat(assignedMonths.reduce((sum, m) => sum + (m.otAmount || 0), 0).toFixed(2));
                    const uniqueRates = Array.from(
                        new Set(
                            assignedMonths
                                .flatMap(m => (m.appliedRates && m.appliedRates.length > 0 ? m.appliedRates : (m.otRatePerHour > 0 ? [Math.round(m.otRatePerHour * 100) / 100] : [])))
                                .filter((r: number) => r > 0)
                        )
                    );
                    const hasSplitRates = uniqueRates.length > 1 || assignedMonths.some(m => m.hasSplitRates);
                    const latestAssignedRate = assignedMonths.length > 0
                        ? (assignedMonths[assignedMonths.length - 1].otRatePerHour || uniqueRates[uniqueRates.length - 1] || 0)
                        : 0;

                    const empNumericId = Number(emp.pr_employee_id || empPk);
                    const compKey = Number(companyId || 0);
                    const paidOtAmount = Math.round(
                        (paidByEmpMap.get(`${compKey}:${empNumericId}`) ??
                         paidByEmpMap.get(`${compKey}:${empPk}`) ??
                         0) * 100
                    ) / 100;
                    const remainingOtAmount = Math.max(0, Math.round((totalOtAmount - paidOtAmount) * 100) / 100);

                    return {
                        id: empPk,
                        pr_employee_id: emp.pr_employee_id,
                        pr_first_name: emp.pr_first_name,
                        pr_middle_name: emp.pr_middle_name || '',
                        pr_last_name: emp.pr_last_name || '',
                        pr_department_name: emp.pr_department_name || '',
                        pr_subcategory_name: emp.pr_subcategory_name || '',
                        pr_designation_name: emp.pr_designation_name || '',
                        pr_ot_applicable: emp.pr_ot_applicable || 'NO',
                        assignedMonthsCount: assignedMonths.length,
                        calculatedMonthsCount: calculatedMonths.length,
                        hasRemainingUncalculated,
                        totalMonthsCount: months.length,
                        totalOtHours,
                        totalOtMinutes,
                        totalOtAmount,
                        paidOtAmount,
                        remainingOtAmount,
                        otRatePerHour: latestAssignedRate,
                        hasSplitRates,
                        appliedRates: uniqueRates,
                        monthsData: monthlyResults,
                    };
                });

                const statusFilteredRows = computedRows.filter(row => {
                    if (otStatusFilter === 'WITH_OT') return row.assignedMonthsCount > 0;
                    if (otStatusFilter === 'NO_OT') return row.assignedMonthsCount === 0 && row.calculatedMonthsCount > 0;
                    return true;
                });

                const matchedIdsAll = matchedEmployees.map((e) => Number(e.id));
                let lockedCountOverview = 0;
                let remainingCountOverview = 0;
                if (matchedIdsAll.length > 0 && months.length > 0) {
                    const [lockedAllRows] = await connection.query<RowDataPacket[]>(
                        `SELECT DISTINCT e.id AS emp_pk_id, LEFT(sp.payroll_month, 7) AS ym
                         FROM pr_salary_preparation sp
                         INNER JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('sp', 'e', { column: 'employee_id', preference: 'business_first' })}
                         WHERE sp.is_locked = 1
                           AND LEFT(sp.payroll_month, 7) IN (${monthPlaceholders})
                           AND e.id IN (${matchedIdsAll.map(() => '?').join(',')})`,
                        [...months, ...matchedIdsAll]
                    );
                    const lockedKeySet = new Set((lockedAllRows || []).map((r) => `${Number(r.emp_pk_id)}|${String(r.ym)}`));
                    const activeMonths = months.filter((m) => monthsWithAnyLock.has(m));
                    const lockedEmpIds = new Set<number>();
                    const remEmpIds = new Set<number>();
                    for (const eid of matchedIdsAll) {
                        const allLockedForEmp = activeMonths.length > 0 && activeMonths.every((m) => lockedKeySet.has(`${eid}|${m}`));
                        const anyLockedForEmp = activeMonths.some((m) => lockedKeySet.has(`${eid}|${m}`));
                        if (anyLockedForEmp) lockedEmpIds.add(eid);
                        if (!allLockedForEmp) remEmpIds.add(eid);
                    }
                    lockedCountOverview = lockedEmpIds.size;
                    remainingCountOverview = remEmpIds.size;
                }

                const preparationState =
                    monthsWithAnyLock.size === 0
                        ? 'NOT_CALCULATED'
                        : remainingCountOverview > 0
                            ? 'PARTIAL'
                            : 'COMPLETED';

                const finalTotal = canPrePaginate ? preTotal : statusFilteredRows.length;
                const finalTotalPages = isAllExport
                    ? 1
                    : canPrePaginate
                        ? preTotalPages
                        : Math.max(1, Math.ceil(finalTotal / pageSize));
                const finalPage = isAllExport
                    ? 1
                    : canPrePaginate
                        ? preSafePage
                        : Math.min(requestedPage, finalTotalPages);
                const finalRows = (isAllExport || canPrePaginate)
                    ? statusFilteredRows
                    : statusFilteredRows.slice((finalPage - 1) * pageSize, finalPage * pageSize);

                const summaryRes = NextResponse.json({
                    success: true,
                    mode: 'summary',
                    months,
                    preparationState,
                    lockedCount: lockedCountOverview,
                    remainingCount: remainingCountOverview,
                    totalEligibleCount: matchedEmployees.length,
                    page: finalPage,
                    limit: isAllExport ? finalRows.length : pageSize,
                    total: finalTotal,
                    totalPages: finalTotalPages,
                    data: finalRows
                });
                summaryRes.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                summaryRes.headers.set('Pragma', 'no-cache');
                summaryRes.headers.set('Expires', '0');
                return summaryRes;
            }

            // Mode B: Specific Employee Detail (monthly + daily breakdown)
            // 1. Fetch employee's company ID, business ID, and OT applicability
            const [empRows] = await connection.query<RowDataPacket[]>(
                `SELECT id, pr_company_id, pr_employee_id, pr_ot_applicable, DATE_FORMAT(pr_ot_date, '%Y-%m-%d') as pr_ot_date_str FROM pr_employee_master WHERE id = ? OR pr_employee_id = ? ORDER BY (id = ?) DESC LIMIT 1`,
                [employeeId, employeeId, employeeId]
            );
            if (empRows.length === 0) {
                return NextResponse.json({
                    success: false,
                    message: 'Employee not found'
                }, { status: 404 });
            }
            const isEmpOtApplicable = (empRows[0].pr_ot_applicable || 'NO').toUpperCase() === 'YES';
            const companyId = empRows[0].pr_company_id || null;
            const businessEmpId = empRows[0].pr_employee_id || null;
            await prepareReportContext(companyId ? Number(companyId) : null);

            const detailMonthsWithAnyLock = new Set<string>();
            if (months.length > 0) {
                const detailMonthLikes = months.map(() => 'LEFT(sp.payroll_month, 7) = ?').join(' OR ');
                const detailLockParams: Array<string | number> = [...months];
                let detailLockSql = `
                    SELECT DISTINCT LEFT(sp.payroll_month, 7) AS ym
                    FROM pr_salary_preparation sp
                    WHERE sp.is_locked = 1
                      AND (${detailMonthLikes})
                `;
                if (companyId) {
                    detailLockSql += ` AND sp.pr_company_id = ?`;
                    detailLockParams.push(Number(companyId));
                }
                const [dlRows] = await connection.query<RowDataPacket[]>(detailLockSql, detailLockParams);
                for (const dl of dlRows || []) {
                    if (dl.ym) detailMonthsWithAnyLock.add(String(dl.ym));
                }
            }

            // 2. Fetch all Overtime rules for this employee + company-wide rules
            const otRuleParams: Array<string | number> = [empRows[0]?.id ?? employeeId, businessEmpId || employeeId];
            if (companyId) otRuleParams.push(companyId);
            const [otRulesRows] = await connection.query<RowDataPacket[]>(
                `SELECT *, 
                        DATE_FORMAT(pr_ot_date, '%Y-%m-%d') as pr_ot_date_str, 
                        DATE_FORMAT(pr_created_at, '%Y-%m-%d') as pr_created_at_str 
                 FROM pr_overtime_rules 
                 WHERE pr_attendance_id IS NULL
                 AND (
                     (pr_employee_id = ? OR pr_employee_id = ?)
                     ${companyId ? 'OR (pr_employee_id IS NULL AND pr_company_id = ?)' : ''}
                 )
                 ORDER BY CASE WHEN pr_employee_id IS NOT NULL THEN 0 ELSE 1 END ASC, CASE WHEN pr_ot_date IS NOT NULL THEN 0 ELSE 1 END ASC, COALESCE(DATE(pr_ot_date), DATE(pr_created_at)) DESC, pr_ot_rule_id DESC`,
                otRuleParams
            );

            // 2b. Fetch all active shift assignments for the employee
            let shiftAssignments: RowDataPacket[] = [];
            try {
                const [saRows] = await connection.query<RowDataPacket[]>(
                    `SELECT sa.pr_shift_assignment_id, sa.pr_employee_id,
                            DATE_FORMAT(sa.pr_from_date, '%Y-%m-%d') as pr_from_date,
                            DATE_FORMAT(sa.pr_to_date, '%Y-%m-%d') as pr_to_date,
                            s.pr_start_time, s.pr_end_time, s.pr_grace_out_minutes, s.pr_break_minutes,
                            s.pr_is_night_shift, s.pr_is_saturday_short_day, s.pr_short_days,
                            s.pr_saturday_start_time, s.pr_saturday_end_time, s.pr_saturday_break_minutes,
                            s.pr_saturday_grace_out_minutes, s.pr_saturday_full_day_hours
                     FROM pr_shift_assignment sa
                     INNER JOIN pr_shift_master s ON sa.pr_shift_id = s.pr_shift_id
                     WHERE (sa.pr_employee_id = ? OR sa.pr_employee_id = ?)
                       AND sa.pr_is_active = 1 AND s.pr_is_active = 1
                     ORDER BY sa.pr_from_date DESC, sa.pr_shift_assignment_id DESC`,
                    [empRows[0]?.id ?? employeeId, businessEmpId || employeeId]
                );
                shiftAssignments = saRows || [];
            } catch {
                try {
                    const [saRows] = await connection.query<RowDataPacket[]>(
                        `SELECT sa.pr_shift_assignment_id, sa.pr_employee_id,
                                DATE_FORMAT(sa.pr_from_date, '%Y-%m-%d') as pr_from_date,
                                DATE_FORMAT(sa.pr_to_date, '%Y-%m-%d') as pr_to_date,
                                s.pr_start_time, s.pr_end_time, s.pr_grace_out_minutes, s.pr_break_minutes,
                                s.pr_is_night_shift
                         FROM pr_shift_assignment sa
                         INNER JOIN pr_shift_master s ON sa.pr_shift_id = s.pr_shift_id
                         WHERE (sa.pr_employee_id = ? OR sa.pr_employee_id = ?)
                           AND sa.pr_is_active = 1 AND s.pr_is_active = 1
                         ORDER BY sa.pr_from_date DESC, sa.pr_shift_assignment_id DESC`,
                        [empRows[0]?.id ?? employeeId, businessEmpId || employeeId]
                    );
                    shiftAssignments = saRows || [];
                } catch {}
            }

            // 2c. Fetch company/employee full-day hours target
            let defaultFullDayHours = 0;
            let empCustomHoursEnabled: number | null = null;
            let empFullDayHours: number | null = null;
            let companyFullDayHours: number | null = null;
            try {
                const [fdRows] = await connection.query<RowDataPacket[]>(
                    `SELECT e.pr_enable_custom_hours_salary,
                            c.pr_full_day_hours as company_full_day_hours,
                            COALESCE(
                              NULLIF(c.pr_full_day_hours, 0),
                              0
                            ) as full_day_hours
                     FROM pr_employee_master e
                     LEFT JOIN pr_company_master c ON e.pr_company_id = c.pr_company_id
                     WHERE e.id = ? OR e.pr_employee_id = ? LIMIT 1`,
                    [empRows[0]?.id ?? employeeId, businessEmpId || employeeId]
                );
                if (fdRows?.[0]) {
                    empCustomHoursEnabled = fdRows[0].pr_enable_custom_hours_salary ?? null;
                    empFullDayHours = fdRows[0].emp_full_day_hours != null ? parseFloat(String(fdRows[0].emp_full_day_hours)) : null;
                    companyFullDayHours = fdRows[0].company_full_day_hours != null ? parseFloat(String(fdRows[0].company_full_day_hours)) : null;
                    if (fdRows[0].full_day_hours) {
                        defaultFullDayHours = parseFloat(String(fdRows[0].full_day_hours)) || 0;
                    }
                }
            } catch {}

            let companyCompRules: RowDataPacket[] = [];
            if (otRulesRows.length === 0 && companyId) {
                try {
                    const [compRules] = await connection.query<RowDataPacket[]>(
                        `SELECT * FROM pr_overtime_rules
                         WHERE pr_attendance_id IS NULL
                         AND pr_company_id = ?
                         AND pr_employee_id IS NULL
                         AND (pr_is_active = 1 OR pr_is_active IS NULL)
                         ORDER BY pr_ot_rule_id DESC
                         LIMIT 1`,
                        [companyId]
                    );
                    companyCompRules = compRules || [];
                } catch {}
            }

            let salaryRows: RowDataPacket[] = [];
            if (otRulesRows.length === 0) {
                try {
                    const [salRows] = await connection.query<RowDataPacket[]>(
                        `SELECT pr_hourly_rate, pr_basic_salary, pr_ctc_monthly, pr_ot_rate_per_hour FROM pr_salary_structure 
                         WHERE (pr_employee_id = ? OR pr_employee_id = ?)
                         ORDER BY pr_is_active DESC, pr_salary_structure_id DESC LIMIT 1`,
                        [employeeId, businessEmpId || employeeId]
                    );
                    salaryRows = salRows || [];
                } catch {}
            }

            // 3. Pre-fetch locked pr_salary_preparation records for this employee
            let payrollRecords: RowDataPacket[] = [];
            try {
                const [pRows] = await connection.query<RowDataPacket[]>(
                    `SELECT sp.id, sp.payroll_month, sp.salary_type,
                            DATE_FORMAT(sp.period_start_date, '%Y-%m-%d') AS period_start_str,
                            DATE_FORMAT(sp.period_end_date, '%Y-%m-%d') AS period_end_str,
                            sp.prepared_at,
                            sp.pr_ot_hours, sp.pr_ot_amount, sp.pr_ot_rate_per_hour,
                            sp.pr_system_ot_hours, sp.pr_system_ot_amount
                     FROM pr_salary_preparation sp
                     WHERE sp.is_locked = 1
                       ${companyId ? 'AND sp.pr_company_id = ?' : ''}
                       AND (sp.employee_id = ? OR sp.employee_id = ?)`,
                    companyId
                        ? [Number(companyId), empRows[0]?.id ?? employeeId, businessEmpId || employeeId]
                        : [empRows[0]?.id ?? employeeId, businessEmpId || employeeId]
                );
                payrollRecords = pRows || [];
            } catch {}

            // 4. Fetch daily attendance for the whole range once and bucket by YYYY-MM
            const dailyRowsByMonth = new Map<string, RowDataPacket[]>();
            if (months.length > 0) {
                const rangeStart = `${months[0]}-01`;
                const [lastY, lastM] = months[months.length - 1].split('-').map(Number);
                const rangeEnd = `${months[months.length - 1]}-${String(new Date(lastY, lastM, 0).getDate()).padStart(2, '0')}`;
                const [dailyRows] = await connection.query<RowDataPacket[]>(
                    `SELECT a.pr_attendance_id,
                            a.pr_employee_id,
                            COALESCE(a.pr_company_id, e.pr_company_id) as pr_company_id,
                            DATE_FORMAT(a.pr_attendance_date, '%Y-%m-%d') as pr_attendance_date,
                            a.pr_check_in,
                            a.pr_check_out,
                            COALESCE(a.pr_work_hours, 0) as pr_work_hours,
                            COALESCE(a.pr_overtime_hours, 0) as pr_overtime_hours,
                            a.pr_attendance_detail,
                            a.pr_punch_records,
                            a.pr_created_by,
                            a.pr_updated_by,
                            COALESCE(
                              NULLIF(c.pr_full_day_hours, 0),
                              NULLIF(a.pr_full_day_hours, 0),
                              ?
                            ) as pr_full_day_hours,
                            a.pr_status
                     FROM pr_attendance a
                     LEFT JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('a', 'e', { preference: 'business_first' })}
                     LEFT JOIN pr_company_master c ON COALESCE(a.pr_company_id, e.pr_company_id) = c.pr_company_id
                     WHERE (a.pr_employee_id = ? OR a.pr_employee_id = ?)
                       AND a.pr_attendance_date >= ?
                       AND a.pr_attendance_date <= ?
                     ORDER BY a.pr_attendance_date ASC`,
                    [defaultFullDayHours, empRows[0]?.id ?? employeeId, businessEmpId || employeeId, rangeStart, rangeEnd]
                );

                await enrichPayrollAttendanceRecords({
                    rows: dailyRows || [],
                    defaultCompanyId: companyId,
                    getEmpContext: () => ({
                        empKeys: [empRows[0]?.id ?? employeeId, businessEmpId],
                        companyId,
                        empMaster: {
                            pr_enable_custom_hours_salary: empCustomHoursEnabled,
                            pr_full_day_hours: empFullDayHours,
                            company_full_day_hours: companyFullDayHours
                        },
                        shiftAssignments
                    })
                });

                for (const row of dailyRows || []) {
                    const monthKey = String(row.pr_attendance_date || '').slice(0, 7);
                    if (!monthKey) continue;
                    if (!dailyRowsByMonth.has(monthKey)) dailyRowsByMonth.set(monthKey, []);
                    dailyRowsByMonth.get(monthKey)!.push(row);
                }
            }

            const resultData = computeEmployeeMonthsOT({
                empId: Number(empRows[0]?.id ?? employeeId),
                businessEmpId,
                companyId,
                isEmpOtApplicable,
                prOtApplicable: empRows[0].pr_ot_applicable,
                prOtDateStr: empRows[0].pr_ot_date_str || null,
                defaultFullDayHours,
                empCustomHoursEnabled,
                empFullDayHours,
                companyFullDayHours,
                otRulesRows,
                companyCompRules,
                shiftAssignments,
                salaryRows,
                payrollRecords,
                monthsWithAnyLock: detailMonthsWithAnyLock,
                dailyRowsByMonth,
                months,
                includeDailyDetails: true
            });

            const res = NextResponse.json({
                success: true,
                data: resultData
            });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        } finally {
            connection.release();
        }

    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Error fetching OT data';
        console.error('Error fetching OT amount data:', error);
        return NextResponse.json({
            success: false,
            message
        }, { status: 500 });
    }
}
