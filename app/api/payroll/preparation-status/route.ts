import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket, ensureCompanySalaryPrepCols, ensureSalaryPreparationTable } from '@/lib/db';
import { verifyAuth, checkPermission } from '@/app/api/utils/auth';
import {
    getISTNow,
    getPeriodOrOverlapStatusInConn,
    getPreparedSnapshots,
    PreparedSnapshotItem,
    resolveScheduleForBasis,
    SalaryPrepType,
    syncPastSavedPayrollLocks,
} from '@/lib/salary-preparation';

export const dynamic = 'force-dynamic';

const VALID_TYPES: SalaryPrepType[] = ['Monthly', 'Weekly', 'Daily', 'Hourly'];

export async function GET(request: NextRequest) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated || !user) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }

        const canView =
            (await checkPermission(user, 'PAYROLL', 'view')) ||
            (await checkPermission(user, 'CALCULATE_PAYROLL', 'view')) ||
            (await checkPermission(user, 'CALCULATE_WEEKLY', 'view')) ||
            (await checkPermission(user, 'CALCULATE_DAILY', 'view')) ||
            (await checkPermission(user, 'CALCULATE_HOURLY', 'view'));
        if (!canView) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        const { searchParams } = new URL(request.url);
        const companyIdParam = searchParams.get('companyId') || user?.companyId;
        const salaryTypeRaw = searchParams.get('salaryType') || 'Monthly';
        const periodStart = (searchParams.get('periodStart') || '').trim();
        const periodEnd = (searchParams.get('periodEnd') || '').trim();

        const companyId = Number(companyIdParam);
        const salaryType: SalaryPrepType = VALID_TYPES.includes(salaryTypeRaw as SalaryPrepType)
            ? (salaryTypeRaw as SalaryPrepType)
            : 'Monthly';

        if (!Number.isInteger(companyId) || companyId <= 0) {
            return NextResponse.json(
                { success: false, message: 'Valid companyId is required' },
                { status: 400 }
            );
        }

        await ensureCompanySalaryPrepCols(pool);
        await ensureSalaryPreparationTable(pool);
        await syncPastSavedPayrollLocks(companyId);

        const [companyRows] = await pool.query<RowDataPacket[]>(
            `SELECT pr_company_id, pr_company_name,
                    pr_salary_prep_day, pr_salary_prep_month_type,
                    pr_salary_prep_week_day,
                    pr_daily_prep_cycle, pr_hourly_prep_cycle
             FROM pr_company_master
             WHERE pr_company_id = ?
             LIMIT 1`,
            [companyId]
        );
        const company = companyRows?.[0] || null;
        if (!company) {
            return NextResponse.json({ success: false, message: 'Company not found' }, { status: 404 });
        }

        const istNow = getISTNow();
        const resolved = resolveScheduleForBasis(company, salaryType, istNow);
        const isScheduleEnabled = Boolean(resolved?.isEnabled);

        let dueSchedule: {
            isDueToday: boolean;
            isPrepared: boolean;
            preparationCycle: 'Monthly' | 'Weekly';
            preparedMode: 'MANUAL' | 'AUTO' | null;
            preparedAt: string | null;
            periodStart: string;
            periodEnd: string;
            payrollMonth: string;
        } | null = null;

        if (resolved?.isEnabled) {
            const dueLockStatus = await getPeriodOrOverlapStatusInConn(
                pool,
                companyId,
                salaryType,
                resolved.periodStart,
                resolved.periodEnd
            );
            dueSchedule = {
                isDueToday: resolved.isDueToday,
                isPrepared: dueLockStatus.isPrepared,
                preparationCycle: resolved.preparationCycle,
                preparedMode: dueLockStatus.preparedMode,
                preparedAt: dueLockStatus.preparedAt,
                periodStart: resolved.periodStart,
                periodEnd: resolved.periodEnd,
                payrollMonth: resolved.payrollMonth,
            };
        }

        let isPrepared = false;
        let isPartial = false;
        let isExactMatch = false;
        let isOverlapMatch = false;
        let preparedMode: 'MANUAL' | 'AUTO' | null = null;
        let preparedAt: string | null = null;
        let preparationCycle: 'Monthly' | 'Weekly' | null = resolved?.preparationCycle || null;
        let lockedPeriodStart: string | null = null;
        let lockedPeriodEnd: string | null = null;
        let snapshotRows: PreparedSnapshotItem[] = [];

        if (periodStart && periodEnd) {
            const lockStatus = await getPeriodOrOverlapStatusInConn(pool, companyId, salaryType, periodStart, periodEnd);
            isPrepared = lockStatus.isPrepared;
            isPartial = Boolean(lockStatus.isPartial);
            isExactMatch = lockStatus.isExactMatch;
            isOverlapMatch = lockStatus.isOverlapMatch;
            preparedMode = lockStatus.preparedMode;
            preparedAt = lockStatus.preparedAt;
            preparationCycle = lockStatus.preparationCycle || preparationCycle;
            lockedPeriodStart = lockStatus.lockedPeriodStart;
            lockedPeriodEnd = lockStatus.lockedPeriodEnd;

            if ((isPrepared || lockStatus.isPartial) && isExactMatch) {
                snapshotRows = await getPreparedSnapshots(companyId, salaryType, periodStart, periodEnd);
            }
        }

        return NextResponse.json({
            success: true,
            isScheduleEnabled,
            isDueToday: Boolean(dueSchedule?.isDueToday),
            isPrepared,
            isPartial,
            isExactMatch,
            isOverlapMatch,
            preparedMode,
            preparedAt,
            preparationCycle,
            lockedPeriodStart,
            lockedPeriodEnd,
            dueSchedule,
            scheduledTargetPeriod: resolved
                ? {
                      periodStart: resolved.periodStart,
                      periodEnd: resolved.periodEnd,
                      payrollMonth: resolved.payrollMonth,
                      preparationCycle: resolved.preparationCycle,
                  }
                : null,
            snapshotRows,
        });
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Error fetching preparation status';
        console.error('Error fetching preparation status:', error);
        return NextResponse.json(
            { success: false, message },
            { status: 500 }
        );
    }
}
