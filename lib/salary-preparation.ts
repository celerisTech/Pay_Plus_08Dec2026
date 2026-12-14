import 'server-only';
import crypto from 'crypto';
import pool, { RowDataPacket, ensureCompanySalaryPrepCols, ensurePayrollCols, ensureSalaryPreparationTable, getActiveTenantDatabase } from './db';
import { calculatePayroll, PAYROLL_INSERT_COLUMNS, PayrollCalculationData, buildPayrollInsertRow } from './db-payroll';
import { calculateWeeklyPayroll } from './db-payroll-weekly';
import { calculateDailyPayroll } from './db-payroll-daily';
import { calculateHourlyPayroll } from './db-payroll-hourly';
import { logActivity, logActivityBatch, ActivityLogBatchItem } from './activity-logger';
import { createNotification } from '@/app/api/utils/notifications';
import { sqlEmployeeJoinOn } from './utils/employeeSql';
import { applyNetPayableRounding } from './payroll-calculator';
import {
    SalaryOTSyncItem,
    getOTPayoutMode,
    getSalaryOTDecisions,
    syncSalaryPeriodsOTLedger,
} from './db-ot-ledger';

export type SalaryPrepType = 'Monthly' | 'Weekly' | 'Daily' | 'Hourly';
export type PreparationCycle = 'Monthly' | 'Weekly';
export type PreparedMode = 'MANUAL' | 'AUTO';

export interface QueryExecutor {
    query<T = RowDataPacket[]>(sql: string, params?: unknown[]): Promise<[T, unknown]>;
}

export interface TxExecutor extends QueryExecutor {
    beginTransaction(): Promise<void>;
    commit(): Promise<void>;
    rollback(): Promise<void>;
    release(): void;
}

export type CompanyScheduleRecord = Record<string, unknown>;

export class SalaryPeriodLockedError extends Error {
    statusCode = 409;
    constructor(message = 'Salary for this period (or an overlapping date range) is already prepared and locked.') {
        super(message);
        this.name = 'SalaryPeriodLockedError';
    }
}

export class SalaryPeriodLockBusyError extends Error {
    statusCode = 409;
    constructor(message = 'Salary preparation is currently in progress. Please retry.') {
        super(message);
        this.name = 'SalaryPeriodLockBusyError';
    }
}

export interface ISTNow {
    year: number;
    month: number; // 1-12
    day: number; // 1-31
    hour: number; // 0-23
    minute: number; // 0-59
    ymd: string; // YYYY-MM-DD
    weekdayIndex: number; // 0=Sunday .. 6=Saturday
    weekdayName: string;
}

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

export function getISTNow(referenceDate: Date = new Date()): ISTNow {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    }).formatToParts(referenceDate);

    const getPart = (type: string) => parts.find((p) => p.type === type)?.value || '00';
    const year = parseInt(getPart('year'), 10);
    const month = parseInt(getPart('month'), 10);
    const day = parseInt(getPart('day'), 10);
    const rawHour = parseInt(getPart('hour'), 10);
    const hour = rawHour === 24 ? 0 : rawHour;
    const minute = parseInt(getPart('minute'), 10);
    const ymd = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const weekdayIndex = new Date(Date.UTC(year, month - 1, day)).getUTCDay();

    return {
        year,
        month,
        day,
        hour,
        minute,
        ymd,
        weekdayIndex,
        weekdayName: WEEKDAY_NAMES[weekdayIndex],
    };
}

function addDaysYMD(ymd: string, deltaDays: number): string {
    const [y, m, d] = ymd.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
    const yy = dt.getUTCFullYear();
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    return `${yy}-${mm}-${dd}`;
}

export function getMonthPeriodBounds(year: number, month: number) {
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const ym = `${year}-${String(month).padStart(2, '0')}`;
    return {
        payrollMonth: ym,
        periodStart: `${ym}-01`,
        periodEnd: `${ym}-${String(lastDay).padStart(2, '0')}`,
    };
}

export interface ScheduleResolution {
    salaryBasis: SalaryPrepType;
    preparationCycle: PreparationCycle;
    isEnabled: boolean;
    isDueToday: boolean;
    targetYear: number;
    targetMonth: number;
    fromDate: string;
    toDate: string;
    payrollMonth: string;
    periodStart: string;
    periodEnd: string;
}

function resolveCycleSchedule(
    salaryBasis: SalaryPrepType,
    enabled: boolean,
    cycle: PreparationCycle,
    configuredDay: unknown,
    configuredMonthType: unknown,
    configuredWeekDay: unknown,
    istNow: ISTNow
): ScheduleResolution | null {
    if (!enabled) return null;

    if (cycle === 'Monthly') {
        const dayNum = Number(configuredDay);
        if (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > 31) return null;

        const lastDayOfCurrentMonth = new Date(Date.UTC(istNow.year, istNow.month, 0)).getUTCDate();
        const effectiveDay = Math.min(dayNum, lastDayOfCurrentMonth);
        const isDueToday = istNow.day === effectiveDay;

        const monthType = String(configuredMonthType || 'current').toLowerCase();
        let targetYear = istNow.year;
        let targetMonth = istNow.month;
        if (monthType === 'previous') {
            if (istNow.month === 1) {
                targetYear = istNow.year - 1;
                targetMonth = 12;
            } else {
                targetMonth = istNow.month - 1;
            }
        }

        const bounds = getMonthPeriodBounds(targetYear, targetMonth);
        const payrollMonth =
            salaryBasis === 'Monthly'
                ? bounds.payrollMonth
                : `${bounds.periodStart} to ${bounds.periodEnd}`;

        return {
            salaryBasis,
            preparationCycle: 'Monthly',
            isEnabled: true,
            isDueToday,
            targetYear,
            targetMonth,
            fromDate: bounds.periodStart,
            toDate: bounds.periodEnd,
            payrollMonth,
            periodStart: bounds.periodStart,
            periodEnd: bounds.periodEnd,
        };
    }

    const weekDayStr = String(configuredWeekDay || '').trim();
    if (!weekDayStr) return null;
    const targetWeekdayIndex = WEEKDAY_NAMES.findIndex((d) => d.toLowerCase() === weekDayStr.toLowerCase());
    if (targetWeekdayIndex === -1) return null;

    const isDueToday = istNow.weekdayIndex === targetWeekdayIndex;
    // Standard Sunday–Saturday completed week:
    // Saturday (6) -> [today - 6 (Sunday) .. today (Saturday)]
    // Sunday (0)..Friday (5) -> most recently completed [lastSunday .. lastSaturday]
    const daysBackToSaturday =
        targetWeekdayIndex === 6 && istNow.weekdayIndex === 6
            ? 0
            : istNow.weekdayIndex === 6
                ? 7
                : istNow.weekdayIndex + 1;
    const toDate = addDaysYMD(istNow.ymd, -daysBackToSaturday);
    const fromDate = addDaysYMD(toDate, -6);
    const [yStr, mStr] = fromDate.split('-');

    return {
        salaryBasis,
        preparationCycle: 'Weekly',
        isEnabled: true,
        isDueToday,
        targetYear: parseInt(yStr, 10),
        targetMonth: parseInt(mStr, 10),
        fromDate,
        toDate,
        payrollMonth: `${fromDate} to ${toDate}`,
        periodStart: fromDate,
        periodEnd: toDate,
    };
}

export function resolveMonthlySchedule(company: CompanyScheduleRecord, istNow: ISTNow = getISTNow()): ScheduleResolution | null {
    return resolveCycleSchedule(
        'Monthly',
        Boolean(company?.pr_salary_prep_day),
        'Monthly',
        company?.pr_salary_prep_day,
        company?.pr_salary_prep_month_type,
        null,
        istNow
    );
}

export function resolveWeeklySchedule(company: CompanyScheduleRecord, istNow: ISTNow = getISTNow()): ScheduleResolution | null {
    return resolveCycleSchedule(
        'Weekly',
        Boolean(company?.pr_salary_prep_week_day),
        'Weekly',
        null,
        null,
        company?.pr_salary_prep_week_day,
        istNow
    );
}

export function resolveDailySchedule(company: CompanyScheduleRecord, istNow: ISTNow = getISTNow()): ScheduleResolution | null {
    const cycle: PreparationCycle =
        String(company?.pr_daily_prep_cycle || 'Monthly').toLowerCase() === 'weekly' ? 'Weekly' : 'Monthly';
    const hasSchedule = cycle === 'Weekly' ? Boolean(company?.pr_salary_prep_week_day) : Boolean(company?.pr_salary_prep_day);
    return resolveCycleSchedule(
        'Daily',
        hasSchedule,
        cycle,
        company?.pr_salary_prep_day,
        company?.pr_salary_prep_month_type,
        company?.pr_salary_prep_week_day,
        istNow
    );
}

export function resolveHourlySchedule(company: CompanyScheduleRecord, istNow: ISTNow = getISTNow()): ScheduleResolution | null {
    const cycle: PreparationCycle =
        String(company?.pr_hourly_prep_cycle || 'Monthly').toLowerCase() === 'weekly' ? 'Weekly' : 'Monthly';
    const hasSchedule = cycle === 'Weekly' ? Boolean(company?.pr_salary_prep_week_day) : Boolean(company?.pr_salary_prep_day);
    return resolveCycleSchedule(
        'Hourly',
        hasSchedule,
        cycle,
        company?.pr_salary_prep_day,
        company?.pr_salary_prep_month_type,
        company?.pr_salary_prep_week_day,
        istNow
    );
}

export function resolveScheduleForBasis(
    company: CompanyScheduleRecord,
    salaryType: SalaryPrepType,
    istNow: ISTNow = getISTNow()
): ScheduleResolution | null {
    switch (salaryType) {
        case 'Monthly':
            return resolveMonthlySchedule(company, istNow);
        case 'Weekly':
            return resolveWeeklySchedule(company, istNow);
        case 'Daily':
            return resolveDailySchedule(company, istNow);
        case 'Hourly':
            return resolveHourlySchedule(company, istNow);
    }
}

export function resolvePreparationCycleForCompany(
    company: CompanyScheduleRecord | null | undefined,
    salaryType: SalaryPrepType
): PreparationCycle {
    if (salaryType === 'Weekly') return 'Weekly';
    if (salaryType === 'Daily') {
        return String(company?.pr_daily_prep_cycle || 'Monthly').toLowerCase() === 'weekly' ? 'Weekly' : 'Monthly';
    }
    if (salaryType === 'Hourly') {
        return String(company?.pr_hourly_prep_cycle || 'Monthly').toLowerCase() === 'weekly' ? 'Weekly' : 'Monthly';
    }
    return 'Monthly';
}

/**
 * Returns true when (periodStart, periodEnd) is a completed past period whose
 * salary preparation window has already passed relative to istNow and the company's schedule.
 * Never returns true for the current active period, today's due period, or an upcoming scheduled period.
 */
export function isPastPeriodForPreparation(
    company: CompanyScheduleRecord | null | undefined,
    salaryType: SalaryPrepType,
    periodStart: string,
    periodEnd: string,
    istNow: ISTNow = getISTNow()
): boolean {
    if (!periodStart || !periodEnd) return false;
    const resolved = company ? resolveScheduleForBasis(company, salaryType, istNow) : null;

    if (resolved && resolved.isEnabled) {
        if (periodEnd < resolved.periodStart) {
            return true;
        }
        if (periodStart === resolved.periodStart && periodEnd === resolved.periodEnd) {
            if (resolved.isDueToday) return false;
            if (resolved.preparationCycle === 'Monthly') {
                const dayNum = Number(company?.pr_salary_prep_day);
                if (!Number.isInteger(dayNum) || dayNum < 1) return periodEnd < istNow.ymd;
                const lastDayOfCurrentMonth = new Date(Date.UTC(istNow.year, istNow.month, 0)).getUTCDate();
                const effectiveDay = Math.min(dayNum, lastDayOfCurrentMonth);
                return istNow.day > effectiveDay;
            }
            const weekDayStr = String(company?.pr_salary_prep_week_day || '').trim();
            const targetWeekdayIndex = WEEKDAY_NAMES.findIndex((d) => d.toLowerCase() === weekDayStr.toLowerCase());
            if (targetWeekdayIndex === -1) return periodEnd < istNow.ymd;
            const prepDayYmd =
                targetWeekdayIndex === 6
                    ? resolved.toDate
                    : addDaysYMD(resolved.toDate, targetWeekdayIndex + 1);
            return istNow.ymd > prepDayYmd;
        }
        return false;
    }

    return periodEnd < istNow.ymd;
}

function buildPayrollMonthSlug(salaryType: SalaryPrepType, periodStart: string, periodEnd: string): string {
    if (salaryType === 'Monthly') return periodStart.slice(0, 7);
    return periodStart === periodEnd ? periodStart : `${periodStart} to ${periodEnd}`;
}

/**
 * Deterministic <=64-char MySQL advisory lock name scoped at company level so overlapping date
 * ranges and cross-cycle writes for the same company/employees serialize cleanly.
 */
export function buildCompanyPayrollLockName(companyId: number): string {
    const digest = crypto
        .createHash('sha256')
        .update(`company:${companyId}`)
        .digest('hex')
        .slice(0, 40);
    return `sp_${digest}`;
}

function formatSqlDate(val: unknown): string {
    if (!val) return '';
    if (val instanceof Date) {
        const y = val.getFullYear();
        const m = String(val.getMonth() + 1).padStart(2, '0');
        const d = String(val.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }
    return String(val).slice(0, 10);
}

export interface PeriodLockStatus {
    isPrepared: boolean;
    isPartial?: boolean;
    isExactMatch: boolean;
    isOverlapMatch: boolean;
    preparedMode: PreparedMode | null;
    preparedAt: string | null;
    preparationCycle: PreparationCycle | null;
    lockedPeriodStart: string | null;
    lockedPeriodEnd: string | null;
}

export async function getPeriodOrOverlapStatusInConn(
    conn: QueryExecutor,
    companyId: number,
    salaryType: SalaryPrepType,
    periodStart: string,
    periodEnd: string
): Promise<PeriodLockStatus> {
    const [rows] = await conn.query<RowDataPacket[]>(
        `SELECT preparation_cycle, period_start_date, period_end_date, prepared_mode, prepared_at
         FROM pr_salary_preparation
         WHERE pr_company_id = ?
           AND salary_type = ?
           AND is_locked = 1
           AND period_start_date <= ?
           AND period_end_date >= ?
         ORDER BY (period_start_date = ? AND period_end_date = ?) DESC, prepared_at DESC
         LIMIT 1`,
        [companyId, salaryType, periodEnd, periodStart, periodStart, periodEnd]
    );
    if (!rows || rows.length === 0) {
        return {
            isPrepared: false,
            isExactMatch: false,
            isOverlapMatch: false,
            preparedMode: null,
            preparedAt: null,
            preparationCycle: null,
            lockedPeriodStart: null,
            lockedPeriodEnd: null,
        };
    }

    const row = rows[0];
    const lockedStart = formatSqlDate(row.period_start_date);
    const lockedEnd = formatSqlDate(row.period_end_date);
    const isExactMatch = lockedStart === periodStart && lockedEnd === periodEnd;

    let isPartial = false;
    if (isExactMatch) {
        const eligible = await getEligibleEmployeesForPreparation(conn, companyId, salaryType);
        if (eligible.length > 0) {
            const [lockedRows] = await conn.query<RowDataPacket[]>(
                `SELECT DISTINCT employee_id
                 FROM pr_salary_preparation
                 WHERE pr_company_id = ?
                   AND salary_type = ?
                   AND period_start_date = ?
                   AND period_end_date = ?
                   AND is_locked = 1`,
                [companyId, salaryType, periodStart, periodEnd]
            );
            const lockedSet = new Set<number>((lockedRows || []).map((r) => Number(r.employee_id)));
            const hasRemaining = eligible.some((e) => !lockedSet.has(e.pr_employee_id));
            if (hasRemaining) {
                isPartial = true;
            }
        }
    }

    return {
        isPrepared: !isPartial,
        isPartial,
        isExactMatch,
        isOverlapMatch: !isExactMatch,
        preparedMode: row.prepared_mode as PreparedMode,
        preparedAt: row.prepared_at ? String(row.prepared_at) : null,
        preparationCycle: (row.preparation_cycle as PreparationCycle) || null,
        lockedPeriodStart: lockedStart,
        lockedPeriodEnd: lockedEnd,
    };
}

export async function findOverlappingEmployeeLockInConn(
    conn: QueryExecutor,
    companyId: number,
    employeeIds: number[],
    periodStart: string,
    periodEnd: string
): Promise<{
    hasOverlap: boolean;
    employeeId?: number;
    salaryType?: SalaryPrepType;
    preparationCycle?: PreparationCycle;
    lockedPeriodStart?: string;
    lockedPeriodEnd?: string;
}> {
    if (!employeeIds || employeeIds.length === 0) return { hasOverlap: false };
    const [rows] = await conn.query<RowDataPacket[]>(
        `SELECT employee_id, salary_type, preparation_cycle, period_start_date, period_end_date
         FROM pr_salary_preparation
         WHERE pr_company_id = ?
           AND employee_id IN (?)
           AND is_locked = 1
           AND period_start_date <= ?
           AND period_end_date >= ?
         LIMIT 1`,
        [companyId, employeeIds, periodEnd, periodStart]
    );
    if (!rows || rows.length === 0) return { hasOverlap: false };
    const row = rows[0];
    return {
        hasOverlap: true,
        employeeId: Number(row.employee_id),
        salaryType: row.salary_type as SalaryPrepType,
        preparationCycle: row.preparation_cycle as PreparationCycle,
        lockedPeriodStart: formatSqlDate(row.period_start_date),
        lockedPeriodEnd: formatSqlDate(row.period_end_date),
    };
}

/**
 * Acquires company-scoped MySQL GET_LOCK on a single dedicated connection,
 * runs `fn(conn)`, and releases RELEASE_LOCK in `finally`.
 */
export async function withCompanyPayrollLock<T>(
    companyId: number,
    fn: (conn: TxExecutor) => Promise<T>
): Promise<T> {
    const conn = (await pool.getConnection()) as unknown as TxExecutor;
    const lockName = buildCompanyPayrollLockName(companyId);
    let lockAcquired = false;

    try {
        await ensureCompanySalaryPrepCols(conn);
        await ensureSalaryPreparationTable(conn);

        const [lockRows] = await conn.query<RowDataPacket[]>('SELECT GET_LOCK(?, 10) AS acquired', [lockName]);
        if (Number(lockRows?.[0]?.acquired) !== 1) {
            throw new SalaryPeriodLockBusyError();
        }
        lockAcquired = true;

        return await fn(conn);
    } finally {
        if (lockAcquired) {
            try {
                await conn.query('SELECT RELEASE_LOCK(?)', [lockName]);
            } catch (releaseErr) {
                console.error('[SalaryPrep] Failed to release advisory lock:', releaseErr);
            }
        }
        conn.release();
    }
}

/**
 * Wraps any payroll write or recalculation operation with the company lock and checks BOTH
 * company+basis date overlap and per-employee cross-cycle date overlap.
 */
export async function assertPeriodNotLockedAndRun<T>(
    companyId: number,
    salaryType: SalaryPrepType,
    periodStart: string,
    periodEnd: string,
    fn: (conn: TxExecutor) => Promise<T>,
    employeeIds?: number[]
): Promise<T> {
    return withCompanyPayrollLock(companyId, async (conn) => {
        const status = await getPeriodOrOverlapStatusInConn(conn, companyId, salaryType, periodStart, periodEnd);
        if (status.isPrepared) {
            throw new SalaryPeriodLockedError(
                `Salary for ${salaryType} (${status.lockedPeriodStart} to ${status.lockedPeriodEnd}) is already prepared and locked.`
            );
        }

        if (employeeIds && employeeIds.length > 0) {
            const empOverlap = await findOverlappingEmployeeLockInConn(conn, companyId, employeeIds, periodStart, periodEnd);
            if (empOverlap.hasOverlap) {
                throw new SalaryPeriodLockedError(
                    `Employee #${empOverlap.employeeId} already has a locked ${empOverlap.salaryType} (${empOverlap.preparationCycle}) salary preparation overlapping ${empOverlap.lockedPeriodStart} to ${empOverlap.lockedPeriodEnd}.`
                );
            }
        }

        return fn(conn);
    });
}

export function parsePayrollMonthToPeriod(
    payrollMonth: string,
    hintType?: SalaryPrepType
): {
    salaryType: SalaryPrepType;
    periodStart: string;
    periodEnd: string;
} | null {
    const trimmed = String(payrollMonth || '').trim();
    if (/^\d{4}-\d{2}$/.test(trimmed)) {
        const [y, m] = trimmed.split('-').map(Number);
        const bounds = getMonthPeriodBounds(y, m);
        return { salaryType: hintType || 'Monthly', periodStart: bounds.periodStart, periodEnd: bounds.periodEnd };
    }
    const rangeMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})\s+to\s+(\d{4}-\d{2}-\d{2})$/);
    if (rangeMatch) {
        return { salaryType: hintType || 'Weekly', periodStart: rangeMatch[1], periodEnd: rangeMatch[2] };
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
        return { salaryType: hintType || 'Daily', periodStart: trimmed, periodEnd: trimmed };
    }
    return null;
}

/**
 * Resolves distinct company IDs for a batch of employee IDs, acquires locks in sorted order
 * to prevent deadlocks, checks both company+basis and per-employee overlaps, and runs `fn`.
 */
export async function assertEmployeesPeriodNotLockedAndRun<T>(
    employeeIds: number[],
    salaryType: SalaryPrepType,
    periodStart: string,
    periodEnd: string,
    fn: () => Promise<T>
): Promise<T> {
    const validIds = Array.from(new Set(employeeIds.filter((id) => Number.isInteger(id) && id > 0)));
    if (validIds.length === 0) {
        return fn();
    }

    const [rows] = await pool.query<RowDataPacket[]>(
        'SELECT pr_employee_id, pr_company_id FROM pr_employee_master WHERE pr_employee_id IN (?) AND pr_company_id IS NOT NULL ORDER BY pr_company_id ASC',
        [validIds]
    );
    const byCompany = new Map<number, number[]>();
    for (const r of rows || []) {
        const cid = Number(r.pr_company_id);
        const eid = Number(r.pr_employee_id);
        if (cid > 0 && eid > 0) {
            if (!byCompany.has(cid)) byCompany.set(cid, []);
            byCompany.get(cid)!.push(eid);
        }
    }
    const companyIds = Array.from(byCompany.keys()).sort((a, b) => a - b);
    if (companyIds.length === 0) {
        return fn();
    }

    const runNested = async (index: number): Promise<T> => {
        if (index >= companyIds.length) {
            return fn();
        }
        const cid = companyIds[index];
        return assertPeriodNotLockedAndRun(
            cid,
            salaryType,
            periodStart,
            periodEnd,
            () => runNested(index + 1),
            byCompany.get(cid)
        );
    };

    return runNested(0);
}

export interface SnapshotEmployeeInfo {
    pr_employee_id: number;
    pr_employee_code: string;
    pr_first_name: string;
    pr_middle_name?: string;
    pr_last_name: string;
    pr_department_name?: string;
    pr_designation_name?: string;
    pr_salary_type?: string;
}

export interface PreparedSnapshotItem {
    id: number;
    employeeId: number;
    salaryType: SalaryPrepType;
    preparationCycle: PreparationCycle;
    periodStartDate: string;
    periodEndDate: string;
    payrollMonth: string;
    preparedMode: PreparedMode;
    isLocked: boolean;
    preparedAt: string;
    preparedBy: string | null;
    employee: SnapshotEmployeeInfo | null;
    payroll: PayrollCalculationData | null;
}

export async function getPreparedSnapshots(
    companyId: number,
    salaryType: SalaryPrepType,
    periodStart: string,
    periodEnd: string
): Promise<PreparedSnapshotItem[]> {
    await ensureSalaryPreparationTable(pool);
    const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT id, employee_id, salary_type, preparation_cycle,
                DATE_FORMAT(period_start_date, '%Y-%m-%d') AS period_start_date,
                DATE_FORMAT(period_end_date, '%Y-%m-%d') AS period_end_date,
                payroll_month, working_days, paid_days, total_hours,
                gross_salary, total_deductions, net_salary,
                prepared_salary_json, prepared_mode, is_locked, prepared_at, prepared_by
         FROM pr_salary_preparation
         WHERE pr_company_id = ?
           AND salary_type = ?
           AND period_start_date = ?
           AND period_end_date = ?
         ORDER BY employee_id ASC`,
        [companyId, salaryType, periodStart, periodEnd]
    );
    return (rows || []).map((r) => {
        let parsedSnapshot: { employee?: SnapshotEmployeeInfo; payroll?: PayrollCalculationData } | null = null;
        try {
            parsedSnapshot = JSON.parse(String(r.prepared_salary_json));
        } catch {}
        return {
            id: Number(r.id),
            employeeId: Number(r.employee_id),
            salaryType: r.salary_type as SalaryPrepType,
            preparationCycle: r.preparation_cycle as PreparationCycle,
            periodStartDate: String(r.period_start_date),
            periodEndDate: String(r.period_end_date),
            payrollMonth: String(r.payroll_month || ''),
            preparedMode: r.prepared_mode as PreparedMode,
            isLocked: Number(r.is_locked) === 1,
            preparedAt: String(r.prepared_at || ''),
            preparedBy: r.prepared_by ? String(r.prepared_by) : null,
            employee: parsedSnapshot?.employee || null,
            payroll: parsedSnapshot?.payroll || null,
        };
    });
}

interface EligibleEmployeeRow {
    pr_employee_id: number;
    pr_employee_code: string;
    pr_first_name: string;
    pr_middle_name?: string | null;
    pr_last_name: string;
    pr_salary_type?: string | null;
    pr_department_name?: string | null;
    pr_designation_name?: string | null;
}

async function getEligibleEmployeesForPreparation(
    conn: QueryExecutor,
    companyId: number,
    salaryType: SalaryPrepType
): Promise<EligibleEmployeeRow[]> {
    let typeCondition = "LOWER(COALESCE(NULLIF(TRIM(e.pr_salary_type), ''), 'monthly')) = 'monthly'";
    if (salaryType === 'Weekly') {
        typeCondition = "LOWER(COALESCE(e.pr_salary_type, '')) = 'weekly'";
    } else if (salaryType === 'Daily') {
        typeCondition = "LOWER(COALESCE(e.pr_salary_type, '')) = 'daily'";
    } else if (salaryType === 'Hourly') {
        typeCondition = "LOWER(COALESCE(e.pr_salary_type, '')) = 'hourly'";
    }

    const [rows] = await conn.query<RowDataPacket[]>(
        `SELECT DISTINCT
            e.pr_employee_id,
            e.pr_employee_code,
            e.pr_first_name,
            e.pr_middle_name,
            e.pr_last_name,
            e.pr_salary_type,
            d.pr_department_name,
            dg.pr_designation_name
         FROM pr_employee_master e
         INNER JOIN pr_salary_structure s
            ON s.pr_employee_id = e.pr_employee_id AND s.pr_is_active = 1
         LEFT JOIN pr_department_master d
            ON d.pr_department_id = e.pr_department_id
         LEFT JOIN pr_designation_master dg
            ON dg.pr_designation_id = e.pr_designation_id
         WHERE e.pr_company_id = ?
           AND (e.pr_is_active = 1 OR e.pr_is_active IS NULL)
           AND (e.pr_employment_status IS NULL OR e.pr_employment_status = '' OR UPPER(e.pr_employment_status) = 'ACTIVE')
           AND ${typeCondition}
         ORDER BY e.pr_employee_id ASC`,
        [companyId]
    );
    return (rows || []) as unknown as EligibleEmployeeRow[];
}

export interface PrepareSalaryParams {
    companyId: number;
    salaryType: SalaryPrepType;
    preparationCycle: PreparationCycle;
    periodStart: string;
    periodEnd: string;
    mode: PreparedMode;
    userId: string;
    toggleOverrides?: Partial<CalcToggleOptions>;
}

export interface CalcToggleOptions {
    includeOT: boolean;
    includeAdvanceGiven: boolean;
    includeAdvanceDeduction: boolean;
}

export function resolveCalcTogglePrefs(rawPrefs: unknown, salaryType: SalaryPrepType): CalcToggleOptions {
    const modeKey = salaryType.toLowerCase();
    if (typeof rawPrefs === 'string' && rawPrefs.trim()) {
        try {
            const parsed = JSON.parse(rawPrefs);
            if (parsed && typeof parsed === 'object') {
                const modePrefs = (parsed as Record<string, Record<string, unknown>>)[modeKey];
                if (modePrefs && typeof modePrefs === 'object') {
                    return {
                        includeOT: Boolean(modePrefs.includeOT),
                        includeAdvanceGiven: Boolean(modePrefs.includeAdvanceGiven),
                        includeAdvanceDeduction: Boolean(modePrefs.includeAdvanceDeduction),
                    };
                }
            }
        } catch {}
    }
    return {
        includeOT: false,
        includeAdvanceGiven: false,
        includeAdvanceDeduction: false,
    };
}

export interface PrepareSalaryResult {
    alreadyPrepared: boolean;
    overlapConflict: boolean;
    conflictMessage?: string;
    skippedEmpty: boolean;
    preparedCount: number;
    preservedCount?: number;
    autoCalculatedCount?: number;
    preparedMode: PreparedMode;
    preparationCycle: PreparationCycle;
    payrollMonth: string;
}

const DB_PAYROLL_TYPE_MAP: Record<SalaryPrepType, 'MONTHLY' | 'WEEKLY' | 'DAILY' | 'HOURLY'> = {
    Monthly: 'MONTHLY',
    Weekly: 'WEEKLY',
    Daily: 'DAILY',
    Hourly: 'HOURLY',
};

function mapSavedPayrollRowToCalculationData(
    row: RowDataPacket,
    fromDate: string,
    toDate: string,
    payrollMonth: string
): PayrollCalculationData {
    const otHours = Number(row.pr_ot_hours || 0);
    const otAmount = Number(row.pr_ot_amount || 0);
    const otRatePerHour = Number(row.pr_ot_rate_per_hour || 0);
    const isOtAssigned = otHours > 0 || otAmount > 0 || otRatePerHour > 0;
    const netSalary = Number(row.pr_net_salary || 0);
    const splitAmount = Number(row.pr_split_amount || 0);

    return {
        companyId: row.pr_company_id != null ? Number(row.pr_company_id) : undefined,
        employeeId: Number(row.pr_employee_id),
        payrollMonth: String(row.pr_payroll_month || payrollMonth),
        fromDate: formatSqlDate(row.pr_from_date) || fromDate,
        toDate: formatSqlDate(row.pr_to_date) || toDate,
        deductionBasis: row.pr_deduction_basis ? String(row.pr_deduction_basis) : 'TOTAL_SALARY',
        salaryStructureId: Number(row.pr_salary_structure_id || 0),
        totalWorkingDays: Number(row.pr_total_working_days || 0),
        presentDays: Number(row.pr_present_days || 0),
        actualPresentDays: row.pr_actual_present_days != null ? Number(row.pr_actual_present_days) : Number(row.pr_present_days || 0),
        lopDays: Number(row.pr_lop_days || 0),
        fullPresentDays: Number(row.pr_full_present_days || 0),
        halfDays: Number(row.pr_half_days || 0),
        weekOffDays: Number(row.pr_week_off_days || 0),
        paidLeaveDays: Number(row.pr_paid_leave_days || 0),
        basicSalary: Number(row.pr_basic_salary || 0),
        hra: Number(row.pr_hra || 0),
        conveyance: Number(row.pr_conveyance || 0),
        medical: Number(row.pr_medical || 0),
        da: Number(row.pr_da || 0),
        lta: Number(row.pr_lta || 0),
        specialAllowance: Number(row.pr_special_allowance || 0),
        bonus: Number(row.pr_bonus || 0),
        isOtAssigned,
        otStatus: !isOtAssigned ? 'NOT_ASSIGNED' : (otHours > 0 ? 'ASSIGNED_HOURS' : 'ASSIGNED_ZERO'),
        otStatusLabel: !isOtAssigned ? 'NOT ASSIGNED' : `${otHours.toFixed(2)} hrs`,
        otAmount,
        otHours,
        otEligibleHours: otHours,
        otTotalHours: otHours,
        otRatePerHour,
        otSystemHours: row.pr_system_ot_hours != null ? Number(row.pr_system_ot_hours) : otHours,
        otSystemAmount: row.pr_system_ot_amount != null ? Number(row.pr_system_ot_amount) : otAmount,
        incentiveAmount: Number(row.pr_incentive_amount || 0),
        customDeductionAmount: Number(row.pr_custom_deduction_amount || 0),
        advanceDeductionAmount: Number(row.pr_advance_deduction || 0),
        messDeductionAmount: Number(row.pr_mess_fees || 0),
        advancePaymentAmount: Number(row.pr_advance_payment || 0),
        pfEmployee: Number(row.pr_pf_employee || 0),
        esiEmployee: Number(row.pr_esi_employee || 0),
        professionalTax: Number(row.pr_professional_tax || 0),
        incomeTax: Number(row.pr_income_tax || 0),
        pfEmployer: Number(row.pr_pf_employer || 0),
        esiEmployer: Number(row.pr_esi_employer || 0),
        totalDeductions: Number(row.pr_total_deductions || 0),
        grossSalary: Number(row.pr_gross_salary || 0),
        netSalary,
        ctcMonthly: Number(row.pr_ctc_monthly || 0),
        splitAmount,
        splitAmount1: Number(row.pr_split_amount_1 || 0),
        splitAmount2: Number(row.pr_split_amount_2 || 0),
        remainingAmount: row.pr_remaining_amount != null ? Number(row.pr_remaining_amount) : Math.max(0, netSalary - splitAmount),
        absentDaysBreakdown: Number(row.pr_absent_days || 0),
        unpaidLeaveDaysBreakdown: Number(row.pr_unpaid_leave_days || 0),
        latePenaltyDaysBreakdown: Number(row.pr_late_penalty_days || 0),
        dailyGrossRate: Number(row.pr_daily_gross_rate || 0),
        lopDeduction: Number(row.pr_lop_deduction || 0),
        totalWorkHours: Number(row.pr_total_work_hours || 0),
        regularWorkHours: Number(row.pr_regular_work_hours || 0),
        hourlyRate: Number(row.pr_hourly_rate || 0),
    };
}

async function insertPreparedSnapshotInConn(
    conn: QueryExecutor,
    params: {
        companyId: number;
        employee: EligibleEmployeeRow;
        payroll: PayrollCalculationData;
        payrollId: number | null;
        payrollStatus: string;
        salaryType: SalaryPrepType;
        preparationCycle: PreparationCycle;
        periodStart: string;
        periodEnd: string;
        payrollMonth: string;
        mode: PreparedMode;
        userId: string;
    }
): Promise<void> {
    const {
        companyId,
        employee,
        payroll,
        payrollId,
        payrollStatus,
        salaryType,
        preparationCycle,
        periodStart,
        periodEnd,
        payrollMonth,
        mode,
        userId,
    } = params;
    const expectedPayrollType = DB_PAYROLL_TYPE_MAP[salaryType];

    const snapshotJson = JSON.stringify({
        employee: {
            pr_employee_id: employee.pr_employee_id,
            pr_employee_code: employee.pr_employee_code,
            pr_first_name: employee.pr_first_name,
            pr_middle_name: employee.pr_middle_name || '',
            pr_last_name: employee.pr_last_name,
            pr_department_name: employee.pr_department_name || '',
            pr_designation_name: employee.pr_designation_name || '',
            pr_salary_type: employee.pr_salary_type || salaryType,
        },
        payroll,
    });

    const employeeFullName = [employee.pr_first_name, employee.pr_middle_name, employee.pr_last_name]
        .filter(Boolean)
        .join(' ')
        .trim();
    const actualPresentDays =
        payroll.actualPresentDays !== undefined && payroll.actualPresentDays !== null
            ? payroll.actualPresentDays
            : payroll.fullPresentDays !== undefined && payroll.fullPresentDays !== null
                ? Number(payroll.fullPresentDays || 0) + Number(payroll.halfDays || 0) * 0.5
                : payroll.presentDays;
    const eligibleOtHours = payroll.otEligibleHours ?? payroll.otHours ?? 0;
    const systemOtHours = payroll.otSystemHours ?? eligibleOtHours;
    const systemOtAmount = payroll.otSystemAmount ?? payroll.otAmount ?? 0;
    const splitAmt = payroll.splitAmount || 0;
    const remainingAmt =
        payroll.remainingAmount !== undefined
            ? payroll.remainingAmount
            : Math.max(0, (payroll.netSalary || 0) - splitAmt);
    const conveyanceVal =
        payroll.conveyance ?? (expectedPayrollType === 'MONTHLY' || expectedPayrollType === 'WEEKLY' ? payroll.da : 0) ?? 0;
    const medicalVal =
        payroll.medical ?? (expectedPayrollType === 'MONTHLY' || expectedPayrollType === 'WEEKLY' ? payroll.lta : 0) ?? 0;
    const advanceDedVal =
        payroll.advanceDeductionAmount ?? (payroll as unknown as { advanceDeduction?: number }).advanceDeduction ?? 0;

    const prepColumns = [
        'pr_company_id', 'employee_id', 'pr_payroll_id', 'pr_salary_structure_id',
        'pr_employee_code', 'pr_employee_name', 'pr_department_name', 'pr_designation_name',
        'salary_type', 'preparation_cycle', 'period_start_date', 'period_end_date', 'payroll_month',
        'pr_deduction_basis', 'pr_payroll_status',
        'working_days', 'paid_days', 'total_hours', 'pr_regular_work_hours', 'pr_hourly_rate',
        'pr_lop_days', 'pr_full_present_days', 'pr_half_days', 'pr_week_off_days',
        'pr_paid_leave_days', 'pr_eligible_paid_leave_days', 'pr_actual_present_days',
        'pr_absent_days', 'pr_unpaid_leave_days', 'pr_late_penalty_days',
        'pr_daily_gross_rate', 'pr_lop_deduction',
        'pr_basic_salary', 'pr_hra', 'pr_conveyance', 'pr_medical', 'pr_da', 'pr_lta',
        'pr_special_allowance', 'pr_bonus',
        'pr_ot_hours', 'pr_ot_rate_per_hour', 'pr_ot_amount', 'pr_system_ot_hours', 'pr_system_ot_amount',
        'pr_incentive_amount', 'pr_custom_deduction_amount', 'pr_advance_deduction', 'pr_mess_fees', 'pr_advance_payment',
        'pr_split_amount', 'pr_split_amount_1', 'pr_split_amount_2', 'pr_remaining_amount',
        'pr_pf_employee', 'pr_esi_employee', 'pr_professional_tax', 'pr_income_tax',
        'pr_pf_employer', 'pr_esi_employer',
        'gross_salary', 'total_deductions', 'net_salary', 'pr_ctc_monthly',
        'prepared_salary_json', 'prepared_mode', 'is_locked', 'prepared_by',
    ];
    const prepValues = [
        companyId,
        employee.pr_employee_id,
        payrollId,
        payroll.salaryStructureId || null,
        employee.pr_employee_code || '',
        employeeFullName,
        employee.pr_department_name || '',
        employee.pr_designation_name || '',
        salaryType,
        preparationCycle,
        periodStart,
        periodEnd,
        payrollMonth,
        payroll.deductionBasis || 'TOTAL_SALARY',
        payrollStatus,
        Number(payroll.totalWorkingDays || 0),
        Number(payroll.presentDays || 0),
        Number(payroll.totalWorkHours || 0),
        Number(payroll.regularWorkHours || 0),
        Number(payroll.hourlyRate || 0),
        Number(payroll.lopDays || 0),
        Number(payroll.fullPresentDays ?? 0),
        Number(payroll.halfDays ?? 0),
        Number(payroll.weekOffDays ?? 0),
        Number(payroll.paidLeaveDays ?? 0),
        Number(payroll.paidLeaveDays ?? 0),
        Number(actualPresentDays || 0),
        Number(payroll.absentDaysBreakdown ?? payroll.lopDays ?? 0),
        Number(payroll.unpaidLeaveDaysBreakdown ?? 0),
        Number(payroll.latePenaltyDaysBreakdown ?? 0),
        Number(payroll.dailyGrossRate ?? 0),
        Number(payroll.lopDeduction ?? 0),
        Number(payroll.basicSalary || 0),
        Number(payroll.hra || 0),
        Number(conveyanceVal || 0),
        Number(medicalVal || 0),
        Number(payroll.da || 0),
        Number(payroll.lta || 0),
        Number(payroll.specialAllowance || 0),
        Number(payroll.bonus || 0),
        Number(eligibleOtHours || 0),
        Number(payroll.otRatePerHour || 0),
        Number(payroll.otAmount || 0),
        Number(systemOtHours || 0),
        Number(systemOtAmount || 0),
        Number(payroll.incentiveAmount || 0),
        Number(payroll.customDeductionAmount || 0),
        Number(advanceDedVal || 0),
        Number(payroll.messDeductionAmount || 0),
        Number(payroll.advancePaymentAmount || 0),
        Number(splitAmt || 0),
        Number(payroll.splitAmount1 || 0),
        Number(payroll.splitAmount2 || 0),
        Number(remainingAmt || 0),
        Number(payroll.pfEmployee || 0),
        Number(payroll.esiEmployee || 0),
        Number(payroll.professionalTax || 0),
        Number(payroll.incomeTax || 0),
        Number(payroll.pfEmployer || 0),
        Number(payroll.esiEmployer || 0),
        Number(payroll.grossSalary || 0),
        Number(payroll.totalDeductions || 0),
        Number(payroll.netSalary || 0),
        Number(payroll.ctcMonthly || 0),
        snapshotJson,
        mode,
        1,
        userId,
    ];

    const [prepInsertRes]: any = await conn.query(
        `INSERT INTO pr_salary_preparation (${prepColumns.join(', ')}) VALUES (${prepColumns.map(() => '?').join(', ')})`,
        prepValues
    );

    await logActivity(
        companyId,
        'Salary Preparation',
        'pr_salary_preparation',
        prepInsertRes?.insertId || `${employee.pr_employee_id}_${payrollMonth}`,
        'INSERT',
        null,
        {
            pr_company_id: companyId,
            employee_id: employee.pr_employee_id,
            payroll_month: payrollMonth,
            salary_type: expectedPayrollType,
            period_start: periodStart,
            period_end: periodEnd,
            prepared_mode: mode,
            gross_salary: Number(payroll.grossSalary || 0),
            total_deductions: Number(payroll.totalDeductions || 0),
            net_salary: Number(payroll.netSalary || 0),
            is_locked: 1,
        },
        userId,
        employee.pr_employee_id,
        'pr_salary_preparation_activity_logs'
    );
}

async function notifyLockedPayslips(items: Array<{
    companyId: number;
    employeeId: number;
    salaryType: SalaryPrepType;
    payrollMonth: string;
    netSalary: number;
}>) {
    if (!items || items.length === 0) return;
    try {
        const empIds = Array.from(new Set(items.map((i) => Number(i.employeeId)).filter((id) => id > 0)));
        const userByEmpId = new Map<number, number>();
        if (empIds.length > 0) {
            try {
                const [uRows]: any = await pool.query(
                    `SELECT pr_user_id, pr_employee_id FROM pr_users WHERE pr_employee_id IN (?)`,
                    [empIds]
                );
                for (const u of uRows || []) {
                    if (u.pr_employee_id && u.pr_user_id) {
                        userByEmpId.set(Number(u.pr_employee_id), Number(u.pr_user_id));
                    }
                }
            } catch {
                // ignore user lookup failure; pr_employee_id still matches in GET /api/notifications
            }
        }

        await Promise.allSettled(
            items.map((item) => {
                const netFormatted = Number(item.netSalary || 0).toLocaleString('en-IN');
                return (createNotification as any)({
                    userId: userByEmpId.get(Number(item.employeeId)) ?? null,
                    employeeId: Number(item.employeeId),
                    companyId: item.companyId || 1,
                    category: 'PAYROLL',
                    title: `Payslip Ready (${item.payrollMonth})`,
                    message: `Your ${item.salaryType} salary for ${item.payrollMonth} has been finalized and locked (Net Pay: ₹${netFormatted}). Tap to view your payslip.`,
                    relatedId: `payslip_${item.employeeId}_${item.payrollMonth}`,
                    actionRoute: 'Payroll',
                });
            })
        );
    } catch (err) {
        console.error('Failed to send locked payslip notifications:', err);
    }
}

export async function prepareAndLockSalary(params: PrepareSalaryParams): Promise<PrepareSalaryResult> {
    const { companyId, salaryType, preparationCycle, periodStart, periodEnd, mode, userId, toggleOverrides } = params;
    const payrollMonth =
        salaryType === 'Monthly'
            ? periodStart.slice(0, 7)
            : periodStart === periodEnd
                ? periodStart
                : `${periodStart} to ${periodEnd}`;
    const expectedPayrollType = DB_PAYROLL_TYPE_MAP[salaryType];

    return withCompanyPayrollLock(companyId, async (conn) => {
        // Ensure pr_payroll columns before opening transaction (DDL causes implicit commit in MySQL)
        await ensurePayrollCols(conn as unknown as Parameters<typeof ensurePayrollCols>[0]);

        const status = await getPeriodOrOverlapStatusInConn(conn, companyId, salaryType, periodStart, periodEnd);
        if (status.isOverlapMatch) {
            return {
                alreadyPrepared: false,
                overlapConflict: true,
                conflictMessage: `${salaryType} period overlaps with locked period ${status.lockedPeriodStart} to ${status.lockedPeriodEnd}.`,
                skippedEmpty: false,
                preparedCount: 0,
                preparedMode: status.preparedMode || mode,
                preparationCycle: status.preparationCycle || preparationCycle,
                payrollMonth,
            };
        }

        const eligibleEmployees = await getEligibleEmployeesForPreparation(conn, companyId, salaryType);
        if (eligibleEmployees.length === 0) {
            return {
                alreadyPrepared: false,
                overlapConflict: false,
                skippedEmpty: true,
                preparedCount: 0,
                preparedMode: mode,
                preparationCycle,
                payrollMonth,
            };
        }

        // Support partial preparation: if this exact period already has some locked employees,
        // only process the remaining eligible employees who are not yet in pr_salary_preparation.
        let targetEmployees = eligibleEmployees;
        if (status.isExactMatch) {
            const [lockedEmpRows] = await conn.query<RowDataPacket[]>(
                `SELECT employee_id
                 FROM pr_salary_preparation
                 WHERE pr_company_id = ?
                   AND salary_type = ?
                   AND period_start_date = ?
                   AND period_end_date = ?
                   AND is_locked = 1`,
                [companyId, salaryType, periodStart, periodEnd]
            );
            const lockedEmpIds = new Set<number>((lockedEmpRows || []).map((r) => Number(r.employee_id)));
            targetEmployees = eligibleEmployees.filter((e) => !lockedEmpIds.has(e.pr_employee_id));
            if (targetEmployees.length === 0) {
                return {
                    alreadyPrepared: true,
                    overlapConflict: false,
                    skippedEmpty: false,
                    preparedCount: 0,
                    preparedMode: status.preparedMode || mode,
                    preparationCycle: status.preparationCycle || preparationCycle,
                    payrollMonth,
                };
            }
        }

        const empIds = targetEmployees.map((e) => e.pr_employee_id);
        const empOverlap = await findOverlappingEmployeeLockInConn(conn, companyId, empIds, periodStart, periodEnd);
        if (empOverlap.hasOverlap) {
            return {
                alreadyPrepared: false,
                overlapConflict: true,
                conflictMessage: `Employee #${empOverlap.employeeId} already has a locked ${empOverlap.salaryType} (${empOverlap.preparationCycle}) preparation overlapping ${empOverlap.lockedPeriodStart} to ${empOverlap.lockedPeriodEnd}.`,
                skippedEmpty: false,
                preparedCount: 0,
                preparedMode: mode,
                preparationCycle,
                payrollMonth,
            };
        }

        // Fetch any records already saved by HR in pr_payroll for this exact period & salary type
        const [existingPayrollRows] = await conn.query<RowDataPacket[]>(
            `SELECT * FROM pr_payroll
             WHERE pr_employee_id IN (?)
               AND pr_payroll_month = ?
             ORDER BY pr_payroll_id DESC`,
            [empIds, payrollMonth]
        );
        const savedByEmpId = new Map<number, RowDataPacket>();
        for (const r of existingPayrollRows || []) {
            const rowType = String(r.pr_payroll_type || '').trim().toUpperCase();
            if (rowType && rowType !== expectedPayrollType) continue;
            const eid = Number(r.pr_employee_id);
            if (eid > 0 && !savedByEmpId.has(eid)) {
                savedByEmpId.set(eid, r);
            }
        }

        // Read company's saved calculation toggle preferences for this salary type (falling back to overrides if supplied)
        const [companyPrefRows] = await conn.query<RowDataPacket[]>(
            'SELECT pr_calc_toggle_prefs FROM pr_company_master WHERE pr_company_id = ? LIMIT 1',
            [companyId]
        );
        const savedToggles = resolveCalcTogglePrefs(companyPrefRows?.[0]?.pr_calc_toggle_prefs, salaryType);
        const otPayoutMode = await getOTPayoutMode(companyId).catch(() => 'ask_before_salary' as const);
        const defaultOtToggle =
            otPayoutMode === 'standalone_only'
                ? false
                : otPayoutMode === 'auto_include'
                    ? true
                    : savedToggles.includeOT;
        const effectiveToggles: CalcToggleOptions = {
            includeOT: typeof toggleOverrides?.includeOT === 'boolean' ? toggleOverrides.includeOT : defaultOtToggle,
            includeAdvanceGiven:
                typeof toggleOverrides?.includeAdvanceGiven === 'boolean'
                    ? toggleOverrides.includeAdvanceGiven
                    : savedToggles.includeAdvanceGiven,
            includeAdvanceDeduction:
                typeof toggleOverrides?.includeAdvanceDeduction === 'boolean'
                    ? toggleOverrides.includeAdvanceDeduction
                    : savedToggles.includeAdvanceDeduction,
        };
        const decisionMonthStr = periodEnd.slice(0, 7);
        const otDecisionsMap = effectiveToggles.includeOT
            ? await getSalaryOTDecisions(companyId, decisionMonthStr).catch(() => new Map())
            : new Map();

        // Hybrid resolution: preserve already-saved pr_payroll rows, auto-calculate missing employees before DB writes.
        const preparedItems: Array<{
            employee: EligibleEmployeeRow;
            payroll: PayrollCalculationData;
            fromSavedPayroll: boolean;
            savedPayrollId?: number | null;
            savedPayrollStatus?: string;
        }> = [];
        const [yearStr, monthStr] = periodStart.split('-');
        const targetYear = parseInt(yearStr, 10);
        const targetMonth = parseInt(monthStr, 10);
        let preservedCount = 0;
        let autoCalculatedCount = 0;

        for (const emp of targetEmployees) {
            const savedRow = savedByEmpId.get(emp.pr_employee_id);
            if (savedRow) {
                preparedItems.push({
                    employee: emp,
                    payroll: mapSavedPayrollRowToCalculationData(savedRow, periodStart, periodEnd, payrollMonth),
                    fromSavedPayroll: true,
                    savedPayrollId: Number(savedRow.pr_payroll_id || 0) || null,
                    savedPayrollStatus: String(savedRow.pr_payroll_status || 'GENERATED'),
                });
                preservedCount += 1;
                continue;
            }

            // On manual "YES", only lock the employees HR actually calculated & saved in pr_payroll.
            // Remaining uncalculated employees stay open until HR calculates them or 11:59 PM AUTO cron runs.
            if (mode === 'MANUAL') {
                continue;
            }

            let payroll: PayrollCalculationData | null = null;
            if (salaryType === 'Monthly') {
                payroll = await calculatePayroll(
                    emp.pr_employee_id,
                    targetYear,
                    targetMonth,
                    effectiveToggles.includeOT,
                    effectiveToggles.includeAdvanceGiven,
                    effectiveToggles.includeAdvanceDeduction
                );
            } else if (salaryType === 'Weekly') {
                payroll = await calculateWeeklyPayroll(
                    emp.pr_employee_id,
                    periodStart,
                    periodEnd,
                    effectiveToggles.includeOT,
                    effectiveToggles.includeAdvanceGiven,
                    effectiveToggles.includeAdvanceDeduction
                );
            } else if (salaryType === 'Daily') {
                payroll = await calculateDailyPayroll(
                    emp.pr_employee_id,
                    periodStart,
                    periodEnd,
                    effectiveToggles.includeOT,
                    effectiveToggles.includeAdvanceGiven,
                    effectiveToggles.includeAdvanceDeduction
                );
            } else if (salaryType === 'Hourly') {
                payroll = await calculateHourlyPayroll(
                    emp.pr_employee_id,
                    periodStart,
                    periodEnd,
                    effectiveToggles.includeOT,
                    effectiveToggles.includeAdvanceGiven,
                    effectiveToggles.includeAdvanceDeduction
                );
            }

            if (!payroll) {
                throw new Error(`Salary calculation returned empty result for employee ${emp.pr_employee_code || emp.pr_employee_id}`);
            }

            const empDec = otDecisionsMap.get(Number(emp.pr_employee_id));
            if (effectiveToggles.includeOT && empDec) {
                const prevOt = Number(payroll.otAmount || 0);
                if (empDec.decision === 'skip') {
                    payroll.otAmount = 0;
                    payroll.otHours = 0;
                    payroll.otEligibleHours = 0;
                    payroll.otSystemHours = 0;
                    payroll.otSystemAmount = 0;
                    payroll.otRatePerHour = 0;
                    if (prevOt > 0) {
                        payroll.grossSalary = Math.round((payroll.grossSalary - prevOt) * 100) / 100;
                        payroll.netSalary = applyNetPayableRounding(
                            Math.max(0, payroll.grossSalary - payroll.totalDeductions),
                            payroll.netPayableRounding
                        );
                        if (payroll.remainingAmount !== undefined) {
                            payroll.remainingAmount = Math.max(0, Math.round((payroll.netSalary - (payroll.splitAmount || 0)) * 100) / 100);
                        }
                    }
                } else if (empDec.decision === 'partial') {
                    const partialAmt = Math.max(0, Math.round(Number(empDec.amount || 0) * 100) / 100);
                    const diff = partialAmt - prevOt;
                    payroll.otAmount = partialAmt;
                    payroll.grossSalary = Math.round((payroll.grossSalary + diff) * 100) / 100;
                    payroll.netSalary = applyNetPayableRounding(
                        Math.max(0, payroll.grossSalary - payroll.totalDeductions),
                        payroll.netPayableRounding
                    );
                    if (payroll.remainingAmount !== undefined) {
                        payroll.remainingAmount = Math.max(0, Math.round((payroll.netSalary - (payroll.splitAmount || 0)) * 100) / 100);
                    }
                }
            }

            preparedItems.push({ employee: emp, payroll, fromSavedPayroll: false });
            autoCalculatedCount += 1;
        }

        if (preparedItems.length === 0) {
            return {
                alreadyPrepared: false,
                overlapConflict: false,
                skippedEmpty: true,
                preparedCount: 0,
                preparedMode: mode,
                preparationCycle,
                payrollMonth,
            };
        }

        const nowSql = new Date().toISOString().slice(0, 19).replace('T', ' ');
        const insertPayrollColsSql = PAYROLL_INSERT_COLUMNS.join(', ');
        const insertPayrollPlaceholders = PAYROLL_INSERT_COLUMNS.map(() => '?').join(', ');

        await conn.beginTransaction();
        const pendingPayrollLogs: ActivityLogBatchItem[] = [];
        try {
            for (const item of preparedItems) {
                const { employee, payroll, fromSavedPayroll, savedPayrollId, savedPayrollStatus } = item;
                let payrollId: number | null = savedPayrollId ?? null;
                const payrollStatus = savedPayrollStatus || 'GENERATED';

                if (!fromSavedPayroll) {
                    const [payrollInsRes]: any = await conn.query(
                        `INSERT INTO pr_payroll (${insertPayrollColsSql}) VALUES (${insertPayrollPlaceholders})`,
                        buildPayrollInsertRow(payroll, {
                            payrollType: expectedPayrollType,
                            createdBy: userId,
                            now: nowSql,
                            companyId,
                            fromDate: periodStart,
                            toDate: periodEnd,
                            payrollMonth,
                        })
                    );
                    const insertedId = Number(payrollInsRes?.insertId || 0);
                    if (insertedId > 0) {
                        payrollId = insertedId;
                    }
                    pendingPayrollLogs.push({
                        companyId,
                        moduleName: 'Salary Preparation',
                        tableName: 'pr_payroll',
                        recordId: payrollInsRes?.insertId || `${employee.pr_employee_id}_${payrollMonth}`,
                        actionType: 'INSERT',
                        oldData: null,
                        newData: payroll,
                        changedBy: userId,
                        employeeId: Number(employee.pr_employee_id) || null,
                        logTableName: 'pr_payroll_activity_logs',
                    });

                    if (salaryType === 'Monthly' && payroll.autoCLDays && payroll.autoCLDays > 0) {
                        const [clTypes] = await conn.query<RowDataPacket[]>(
                            "SELECT pr_leave_type_id FROM pr_leave_type_master WHERE (pr_leave_code = 'CL' OR pr_leave_name LIKE '%Casual%') AND pr_is_active = 1 LIMIT 1"
                        );
                        if (clTypes.length > 0) {
                            await conn.query(
                                `UPDATE pr_employee_leave_entitlement
                                 SET pr_used = pr_used + ?, pr_balance = pr_balance - ?, pr_updated_at = ?, pr_updated_by = ?
                                 WHERE pr_employee_id = ? AND pr_leave_type_id = ? AND pr_year = ? AND pr_is_active = 1`,
                                [payroll.autoCLDays, payroll.autoCLDays, nowSql, userId, employee.pr_employee_id, clTypes[0].pr_leave_type_id, targetYear]
                            );
                        }
                    }
                }

                await insertPreparedSnapshotInConn(conn, {
                    companyId,
                    employee,
                    payroll,
                    payrollId,
                    payrollStatus,
                    salaryType,
                    preparationCycle,
                    periodStart,
                    periodEnd,
                    payrollMonth,
                    mode,
                    userId,
                });
            }

            await conn.commit();
            if (pendingPayrollLogs.length > 0) {
                await logActivityBatch(pendingPayrollLogs);
            }
            await notifyLockedPayslips(
                preparedItems.map((it) => ({
                    companyId,
                    employeeId: Number(it.payroll.employeeId || it.employee.pr_employee_id),
                    salaryType,
                    payrollMonth,
                    netSalary: Number(it.payroll.netSalary || 0),
                }))
            );
            const autoLedgerItems: SalaryOTSyncItem[] = preparedItems
                .filter((it) => !it.fromSavedPayroll)
                .map((it) => ({
                    companyId,
                    rawEmployeeId: Number(it.payroll.employeeId || it.employee.pr_employee_id),
                    payrollType: expectedPayrollType,
                    fromDate: periodStart,
                    toDate: periodEnd,
                    prevPaidAmount: 0,
                    paidAmount: Number(it.payroll.otAmount || 0),
                    earnedHoursInPeriod: Number(it.payroll.otSystemHours ?? it.payroll.otEligibleHours ?? it.payroll.otHours ?? 0),
                    earnedAmountInPeriod: Number(it.payroll.otSystemAmount ?? it.payroll.otAmount ?? 0),
                    knownFullMonthEarned: expectedPayrollType === 'MONTHLY' && effectiveToggles.includeOT && otDecisionsMap.get(Number(it.employee.pr_employee_id))?.decision !== 'skip',
                    remarks: `Auto-prepared ${salaryType} Salary (${payrollMonth})`,
                }));
            if (autoLedgerItems.length > 0) {
                try {
                    await syncSalaryPeriodsOTLedger(autoLedgerItems);
                } catch (ledgerErr) {
                    console.error('Failed to sync OT ledger on salary preparation:', ledgerErr);
                }
            }
            return {
                alreadyPrepared: false,
                overlapConflict: false,
                skippedEmpty: false,
                preparedCount: preparedItems.length,
                preservedCount,
                autoCalculatedCount,
                preparedMode: mode,
                preparationCycle,
                payrollMonth,
            };
        } catch (err) {
            await conn.rollback();
            throw err;
        }
    });
}

/**
 * Automatically locks calculated & saved pr_payroll rows into pr_salary_preparation
 * whenever a completed past period is calculated & saved.
 */
export async function lockSavedEmployeesIfPastPeriod(params: {
    salaryType: SalaryPrepType;
    periodStart: string;
    periodEnd: string;
    employeeIds: number[];
    userId: string;
}): Promise<{ isPastPeriod: boolean; lockedCount: number }> {
    const validIds = Array.from(new Set(params.employeeIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)));
    if (validIds.length === 0) {
        return { isPastPeriod: false, lockedCount: 0 };
    }

    await ensureCompanySalaryPrepCols(pool);
    await ensureSalaryPreparationTable(pool);

    const [empRows] = await pool.query<RowDataPacket[]>(
        `SELECT DISTINCT
                e.id AS emp_pk_id,
                e.pr_employee_id,
                e.pr_company_id,
                e.pr_employee_code,
                e.pr_first_name,
                e.pr_middle_name,
                e.pr_last_name,
                e.pr_salary_type,
                d.pr_department_name,
                dg.pr_designation_name
         FROM pr_employee_master e
         LEFT JOIN pr_department_master d ON d.pr_department_id = e.pr_department_id
         LEFT JOIN pr_designation_master dg ON dg.pr_designation_id = e.pr_designation_id
         WHERE (e.id IN (?) OR e.pr_employee_id IN (?))
           AND e.pr_company_id IS NOT NULL`,
        [validIds, validIds]
    );

    if (!empRows || empRows.length === 0) {
        return { isPastPeriod: false, lockedCount: 0 };
    }

    const byCompany = new Map<number, Array<EligibleEmployeeRow & { emp_pk_id: number }>>();
    const seenEmpPerCompany = new Set<string>();
    for (const r of empRows) {
        const cid = Number(r.pr_company_id);
        const bizId = Number(r.pr_employee_id);
        const pkId = Number(r.emp_pk_id);
        if (cid <= 0 || bizId <= 0) continue;
        const dedupKey = `${cid}:${bizId}`;
        if (seenEmpPerCompany.has(dedupKey)) continue;
        seenEmpPerCompany.add(dedupKey);
        if (!byCompany.has(cid)) byCompany.set(cid, []);
        byCompany.get(cid)!.push({
            emp_pk_id: pkId,
            pr_employee_id: bizId,
            pr_employee_code: String(r.pr_employee_code || ''),
            pr_first_name: String(r.pr_first_name || ''),
            pr_middle_name: r.pr_middle_name ? String(r.pr_middle_name) : null,
            pr_last_name: String(r.pr_last_name || ''),
            pr_salary_type: r.pr_salary_type ? String(r.pr_salary_type) : null,
            pr_department_name: r.pr_department_name ? String(r.pr_department_name) : null,
            pr_designation_name: r.pr_designation_name ? String(r.pr_designation_name) : null,
        });
    }

    const istNow = getISTNow();
    const payrollMonth = buildPayrollMonthSlug(params.salaryType, params.periodStart, params.periodEnd);
    const expectedPayrollType = DB_PAYROLL_TYPE_MAP[params.salaryType];
    let anyPast = false;
    let totalLocked = 0;

    for (const [companyId, employees] of Array.from(byCompany.entries()).sort((a, b) => a[0] - b[0])) {
        const [compRows] = await pool.query<RowDataPacket[]>(
            `SELECT pr_company_id, pr_salary_prep_day, pr_salary_prep_month_type,
                    pr_salary_prep_week_day, pr_daily_prep_cycle, pr_hourly_prep_cycle
             FROM pr_company_master
             WHERE pr_company_id = ?
             LIMIT 1`,
            [companyId]
        );
        const company = compRows?.[0] || null;
        if (!isPastPeriodForPreparation(company, params.salaryType, params.periodStart, params.periodEnd, istNow)) {
            continue;
        }
        anyPast = true;
        const preparationCycle = resolvePreparationCycleForCompany(company, params.salaryType);

        const lockedForCompany = await withCompanyPayrollLock(companyId, async (conn) => {
            await ensurePayrollCols(conn as unknown as Parameters<typeof ensurePayrollCols>[0]);

            const bizIds = employees.map((e) => e.pr_employee_id);
            const allLookupIds = Array.from(new Set(employees.flatMap((e) => [e.pr_employee_id, e.emp_pk_id])));

            const [existingLocks] = await conn.query<RowDataPacket[]>(
                `SELECT DISTINCT employee_id
                 FROM pr_salary_preparation
                 WHERE pr_company_id = ?
                   AND employee_id IN (?)
                   AND is_locked = 1
                   AND period_start_date <= ?
                   AND period_end_date >= ?`,
                [companyId, bizIds, params.periodEnd, params.periodStart]
            );
            const alreadyLockedSet = new Set<number>((existingLocks || []).map((r) => Number(r.employee_id)));
            const unlockedEmployees = employees.filter((e) => !alreadyLockedSet.has(e.pr_employee_id));
            if (unlockedEmployees.length === 0) return 0;

            const [payrollRows] = await conn.query<RowDataPacket[]>(
                `SELECT * FROM pr_payroll
                 WHERE pr_employee_id IN (?)
                   AND pr_payroll_month = ?
                 ORDER BY pr_payroll_id DESC`,
                [allLookupIds, payrollMonth]
            );

            const savedById = new Map<number, RowDataPacket>();
            for (const row of payrollRows || []) {
                const rowType = String(row.pr_payroll_type || '').trim().toUpperCase();
                if (rowType && rowType !== expectedPayrollType) continue;
                const rowEmpId = Number(row.pr_employee_id);
                if (rowEmpId > 0 && !savedById.has(rowEmpId)) {
                    savedById.set(rowEmpId, row);
                }
            }

            let count = 0;
            const lockedNotifyItems: Array<{
                companyId: number;
                employeeId: number;
                salaryType: SalaryPrepType;
                payrollMonth: string;
                netSalary: number;
            }> = [];
            await conn.beginTransaction();
            try {
                for (const emp of unlockedEmployees) {
                    const savedRow = savedById.get(emp.pr_employee_id) || savedById.get(emp.emp_pk_id);
                    if (!savedRow) continue;

                    const mapped = mapSavedPayrollRowToCalculationData(
                        savedRow,
                        params.periodStart,
                        params.periodEnd,
                        payrollMonth
                    );
                    mapped.employeeId = emp.pr_employee_id;

                    await insertPreparedSnapshotInConn(conn, {
                        companyId,
                        employee: emp,
                        payroll: mapped,
                        payrollId: Number(savedRow.pr_payroll_id || 0) || null,
                        payrollStatus: String(savedRow.pr_payroll_status || 'GENERATED'),
                        salaryType: params.salaryType,
                        preparationCycle,
                        periodStart: params.periodStart,
                        periodEnd: params.periodEnd,
                        payrollMonth,
                        mode: 'MANUAL',
                        userId: params.userId,
                    });
                    lockedNotifyItems.push({
                        companyId,
                        employeeId: Number(emp.pr_employee_id),
                        salaryType: params.salaryType,
                        payrollMonth,
                        netSalary: Number(mapped.netSalary || 0),
                    });
                    count += 1;
                }
                await conn.commit();
                if (lockedNotifyItems.length > 0) {
                    await notifyLockedPayslips(lockedNotifyItems);
                }
                return count;
            } catch (err) {
                await conn.rollback();
                throw err;
            }
        });

        totalLocked += lockedForCompany;
    }

    return { isPastPeriod: anyPast, lockedCount: totalLocked };
}

const pastSyncCache = new Set<string>();

function mapPayrollTypeToSalaryPrepType(rawType: unknown, payrollMonth: string): SalaryPrepType {
    const upper = String(rawType || '').trim().toUpperCase();
    if (upper === 'WEEKLY') return 'Weekly';
    if (upper === 'DAILY') return 'Daily';
    if (upper === 'HOURLY') return 'Hourly';
    if (upper === 'MONTHLY') return 'Monthly';
    const parsed = parsePayrollMonthToPeriod(payrollMonth);
    return parsed?.salaryType || 'Monthly';
}

/**
 * Ensures any already-saved pr_payroll records belonging to strictly past periods are
 * locked into pr_salary_preparation (never locks current or upcoming due periods).
 */
export async function syncPastSavedPayrollLocks(companyIdFilter?: number | null): Promise<number> {
    const istNow = getISTNow();
    const activeDb = getActiveTenantDatabase() || 'default';
    const cacheKey = `${activeDb}:${companyIdFilter || 'all'}:${istNow.ymd}`;
    if (pastSyncCache.has(cacheKey)) {
        return 0;
    }

    await ensureCompanySalaryPrepCols(pool);
    await ensureSalaryPreparationTable(pool);

    const companyWhere = companyIdFilter ? 'WHERE pr_company_id = ?' : '';
    const companyParams = companyIdFilter ? [companyIdFilter] : [];
    const [companyRows] = await pool.query<RowDataPacket[]>(
        `SELECT pr_company_id, pr_salary_prep_day, pr_salary_prep_month_type,
                pr_salary_prep_week_day, pr_daily_prep_cycle, pr_hourly_prep_cycle
         FROM pr_company_master ${companyWhere}`,
        companyParams
    );
    const companyMap = new Map<number, RowDataPacket>();
    for (const c of companyRows || []) {
        companyMap.set(Number(c.pr_company_id), c);
    }

    let candidateSql = `
        SELECT DISTINCT
            COALESCE(NULLIF(p.pr_company_id, 0), e.pr_company_id) AS resolved_company_id,
            p.pr_payroll_month,
            p.pr_payroll_type,
            DATE_FORMAT(p.pr_from_date, '%Y-%m-%d') AS from_date_str,
            DATE_FORMAT(p.pr_to_date, '%Y-%m-%d') AS to_date_str
        FROM pr_payroll p
        INNER JOIN pr_employee_master e
            ON ${sqlEmployeeJoinOn('p', 'e', { preference: 'pk_first' })}
        WHERE COALESCE(NULLIF(p.pr_company_id, 0), e.pr_company_id) IS NOT NULL
          AND p.pr_payroll_month IS NOT NULL
          AND p.pr_payroll_month != ''
    `;
    const candidateParams: unknown[] = [];
    if (companyIdFilter) {
        candidateSql += ` AND COALESCE(NULLIF(p.pr_company_id, 0), e.pr_company_id) = ?`;
        candidateParams.push(companyIdFilter);
    }

    const [candidatePeriods] = await pool.query<RowDataPacket[]>(candidateSql, candidateParams);
    let totalSynced = 0;

    // Group past periods by company
    const periodsByCompany = new Map<
        number,
        Array<{ salaryType: SalaryPrepType; payrollMonth: string; periodStart: string; periodEnd: string }>
    >();

    for (const row of candidatePeriods || []) {
        const cid = Number(row.resolved_company_id);
        if (!cid) continue;
        const payrollMonth = String(row.pr_payroll_month || '').trim();
        const salaryType = mapPayrollTypeToSalaryPrepType(row.pr_payroll_type, payrollMonth);
        const parsed = parsePayrollMonthToPeriod(payrollMonth, salaryType);
        const periodStart = row.from_date_str ? String(row.from_date_str) : (parsed?.periodStart || '');
        const periodEnd = row.to_date_str ? String(row.to_date_str) : (parsed?.periodEnd || '');
        if (!periodStart || !periodEnd) continue;

        const company = companyMap.get(cid) || null;
        if (!isPastPeriodForPreparation(company, salaryType, periodStart, periodEnd, istNow)) {
            continue;
        }

        if (!periodsByCompany.has(cid)) periodsByCompany.set(cid, []);
        const list = periodsByCompany.get(cid)!;
        if (!list.some((x) => x.salaryType === salaryType && x.periodStart === periodStart && x.periodEnd === periodEnd && x.payrollMonth === payrollMonth)) {
            list.push({ salaryType, payrollMonth, periodStart, periodEnd });
        }
    }

    for (const [cid, periodList] of Array.from(periodsByCompany.entries()).sort((a, b) => a[0] - b[0])) {
        const company = companyMap.get(cid) || null;
        const syncedForCompany = await withCompanyPayrollLock(cid, async (conn) => {
            await ensurePayrollCols(conn as unknown as Parameters<typeof ensurePayrollCols>[0]);
            let count = 0;

            for (const period of periodList) {
                const { salaryType, payrollMonth, periodStart, periodEnd } = period;
                const expectedPayrollType = DB_PAYROLL_TYPE_MAP[salaryType];
                const preparationCycle = resolvePreparationCycleForCompany(company, salaryType);

                const [rows] = await conn.query<RowDataPacket[]>(
                    `SELECT p.*,
                            e.pr_employee_id AS master_emp_id,
                            e.pr_employee_code,
                            e.pr_first_name,
                            e.pr_middle_name,
                            e.pr_last_name,
                            e.pr_salary_type,
                            d.pr_department_name,
                            dg.pr_designation_name
                     FROM pr_payroll p
                     INNER JOIN pr_employee_master e
                        ON ${sqlEmployeeJoinOn('p', 'e', { preference: 'pk_first' })}
                     LEFT JOIN pr_department_master d ON d.pr_department_id = e.pr_department_id
                     LEFT JOIN pr_designation_master dg ON dg.pr_designation_id = e.pr_designation_id
                     WHERE COALESCE(p.pr_company_id, e.pr_company_id) = ?
                       AND p.pr_payroll_month = ?
                     ORDER BY p.pr_payroll_id DESC`,
                    [cid, payrollMonth]
                );

                const latestByEmpId = new Map<number, RowDataPacket>();
                for (const r of rows || []) {
                    const rowType = String(r.pr_payroll_type || '').trim().toUpperCase();
                    if (rowType && rowType !== expectedPayrollType) continue;
                    const bizEmpId = Number(r.master_emp_id || 0);
                    if (bizEmpId > 0 && !latestByEmpId.has(bizEmpId)) {
                        latestByEmpId.set(bizEmpId, r);
                    }
                }
                if (latestByEmpId.size === 0) continue;

                const bizIds = Array.from(latestByEmpId.keys());
                const [existingLocks] = await conn.query<RowDataPacket[]>(
                    `SELECT DISTINCT employee_id
                     FROM pr_salary_preparation
                     WHERE pr_company_id = ?
                       AND employee_id IN (?)
                       AND is_locked = 1
                       AND period_start_date <= ?
                       AND period_end_date >= ?`,
                    [cid, bizIds, periodEnd, periodStart]
                );
                const lockedSet = new Set<number>((existingLocks || []).map((r) => Number(r.employee_id)));

                const toInsert = bizIds.filter((id) => !lockedSet.has(id));
                if (toInsert.length === 0) continue;

                await conn.beginTransaction();
                try {
                    for (const bizId of toInsert) {
                        const row = latestByEmpId.get(bizId)!;
                        const empInfo: EligibleEmployeeRow = {
                            pr_employee_id: bizId,
                            pr_employee_code: String(row.pr_employee_code || ''),
                            pr_first_name: String(row.pr_first_name || ''),
                            pr_middle_name: row.pr_middle_name ? String(row.pr_middle_name) : null,
                            pr_last_name: String(row.pr_last_name || ''),
                            pr_salary_type: row.pr_salary_type ? String(row.pr_salary_type) : null,
                            pr_department_name: row.pr_department_name ? String(row.pr_department_name) : null,
                            pr_designation_name: row.pr_designation_name ? String(row.pr_designation_name) : null,
                        };
                        const mapped = mapSavedPayrollRowToCalculationData(row, periodStart, periodEnd, payrollMonth);
                        mapped.employeeId = bizId;

                        await insertPreparedSnapshotInConn(conn, {
                            companyId: cid,
                            employee: empInfo,
                            payroll: mapped,
                            payrollId: Number(row.pr_payroll_id || 0) || null,
                            payrollStatus: String(row.pr_payroll_status || 'GENERATED'),
                            salaryType,
                            preparationCycle,
                            periodStart,
                            periodEnd,
                            payrollMonth,
                            mode: 'MANUAL',
                            userId: 'SYSTEM_PAST_SYNC',
                        });
                        count += 1;
                    }
                    await conn.commit();
                } catch (err) {
                    await conn.rollback();
                    throw err;
                }
            }

            return count;
        });

        totalSynced += syncedForCompany;
    }

    pastSyncCache.add(cacheKey);
    return totalSynced;
}
