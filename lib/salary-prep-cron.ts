import 'server-only';
import pool, { RowDataPacket, ensureCompanySalaryPrepCols, ensureSalaryPreparationTable, runWithDatabase } from '@/lib/db';
import { ensureCelerisSchema } from '@/lib/celeris-licensing';
import {
    getISTNow,
    ISTNow,
    prepareAndLockSalary,
    resolveScheduleForBasis,
    SalaryPrepType,
} from '@/lib/salary-preparation';

const SALARY_BASES: SalaryPrepType[] = ['Monthly', 'Weekly', 'Daily', 'Hourly'];

export interface CronScheduleItem {
    companyId: number;
    salaryType: SalaryPrepType;
    preparationCycle: 'Monthly' | 'Weekly';
    periodStart: string;
    periodEnd: string;
}

export interface CronSummary {
    prepared: Array<CronScheduleItem & { preparedCount: number }>;
    skippedAlreadyPrepared: CronScheduleItem[];
    skippedOverlap: Array<CronScheduleItem & { reason?: string }>;
    skippedEmpty: CronScheduleItem[];
    errors: Array<Partial<CronScheduleItem> & { error: string }>;
}

async function processDatabaseCompanies(istNow: ISTNow): Promise<CronSummary> {
    await ensureCompanySalaryPrepCols(pool);
    await ensureSalaryPreparationTable(pool);

    const [companies] = await pool.query<RowDataPacket[]>(
        `SELECT pr_company_id, pr_company_name,
                pr_salary_prep_day, pr_salary_prep_month_type,
                pr_salary_prep_week_day,
                pr_daily_prep_cycle, pr_hourly_prep_cycle
         FROM pr_company_master
         WHERE pr_is_active = 1 OR pr_is_active IS NULL`
    );

    const summary: CronSummary = {
        prepared: [],
        skippedAlreadyPrepared: [],
        skippedOverlap: [],
        skippedEmpty: [],
        errors: [],
    };

    for (const company of companies || []) {
        const companyId = Number(company.pr_company_id);

        for (const basis of SALARY_BASES) {
            const resolved = resolveScheduleForBasis(company, basis, istNow);
            if (!resolved?.isEnabled || !resolved.isDueToday) continue;

            const schedMeta: CronScheduleItem = {
                companyId,
                salaryType: basis,
                preparationCycle: resolved.preparationCycle,
                periodStart: resolved.periodStart,
                periodEnd: resolved.periodEnd,
            };

            try {
                const res = await prepareAndLockSalary({
                    companyId,
                    salaryType: basis,
                    preparationCycle: resolved.preparationCycle,
                    periodStart: resolved.periodStart,
                    periodEnd: resolved.periodEnd,
                    mode: 'AUTO',
                    userId: 'SYSTEM_CRON',
                });

                if (res.alreadyPrepared) {
                    summary.skippedAlreadyPrepared.push(schedMeta);
                } else if (res.overlapConflict) {
                    summary.skippedOverlap.push({ ...schedMeta, reason: res.conflictMessage });
                } else if (res.skippedEmpty) {
                    summary.skippedEmpty.push(schedMeta);
                } else {
                    summary.prepared.push({
                        ...schedMeta,
                        preparedCount: res.preparedCount,
                    });
                }
            } catch (err: unknown) {
                summary.errors.push({
                    ...schedMeta,
                    error: err instanceof Error ? err.message : 'Unknown error',
                });
            }
        }
    }

    return summary;
}

export async function runScheduledSalaryPrepCron(istNow: ISTNow = getISTNow()): Promise<{
    istTime: string;
    results: Array<{ database: string; summary: Partial<CronSummary> }>;
}> {
    const results: Array<{ database: string; summary: Partial<CronSummary> }> = [];

    let tenantDbs: string[] = [];
    try {
        const masterPool = await ensureCelerisSchema();
        const [dbRows] = await masterPool.query<RowDataPacket[]>(
            'SELECT DISTINCT db_name FROM payroll_companies WHERE db_name IS NOT NULL AND db_name != ""'
        );
        tenantDbs = (dbRows || []).map((r) => String(r.db_name)).filter(Boolean);
    } catch {
        // Single-database mode fallback
    }

    if (tenantDbs.length > 0) {
        for (const dbName of tenantDbs) {
            try {
                const summary = await runWithDatabase(dbName, () => processDatabaseCompanies(istNow));
                results.push({ database: dbName, summary });
            } catch (dbErr: unknown) {
                results.push({
                    database: dbName,
                    summary: { errors: [{ error: dbErr instanceof Error ? dbErr.message : 'Tenant DB error' }] },
                });
            }
        }
    } else {
        const summary = await processDatabaseCompanies(istNow);
        results.push({ database: 'default', summary });
    }

    return {
        istTime: `${istNow.ymd} ${String(istNow.hour).padStart(2, '0')}:${String(istNow.minute).padStart(2, '0')} IST`,
        results,
    };
}

interface SchedulerState {
    started: boolean;
    inFlight: boolean;
    lastAttemptYmd: string | null;
}

/**
 * Starts a singleton 11:59 PM IST background check on the Node server so due salary
 * preparations run automatically even when triggered internally without external cron.
 */
export function startSalaryPrepAutoScheduler(): void {
    const g = globalThis as unknown as { __salaryPrepScheduler?: SchedulerState };
    if (g.__salaryPrepScheduler?.started) return;

    const state: SchedulerState = {
        started: true,
        inFlight: false,
        lastAttemptYmd: null,
    };
    g.__salaryPrepScheduler = state;

    const timer = setInterval(async () => {
        if (state.inFlight) return;
        const istNow = getISTNow();
        if (istNow.hour !== 23 || istNow.minute < 59) return;
        if (state.lastAttemptYmd === istNow.ymd) return;

        state.inFlight = true;
        state.lastAttemptYmd = istNow.ymd;
        try {
            const output = await runScheduledSalaryPrepCron(istNow);
            console.log('[SalaryPrep Auto-Cron] 11:59 PM IST run complete:', JSON.stringify(output));
        } catch (err) {
            // Allow retry within the same minute only if an unexpected top-level failure occurred
            state.lastAttemptYmd = null;
            console.error('[SalaryPrep Auto-Cron] Failed:', err);
        } finally {
            state.inFlight = false;
        }
    }, 30_000);

    // Avoid keeping short-lived CLI/test scripts alive solely for this timer
    if (typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
        (timer as unknown as { unref: () => void }).unref();
    }
}
