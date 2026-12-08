import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket, ensureCompanySalaryPrepCols } from '@/lib/db';
import { verifyAuth, checkPermission } from '@/app/api/utils/auth';
import { validateCalendarDateRange } from '@/lib/utils/dateValidation';
import {
    CalcToggleOptions,
    getISTNow,
    isPastPeriodForPreparation,
    prepareAndLockSalary,
    resolvePreparationCycleForCompany,
    resolveScheduleForBasis,
    SalaryPeriodLockBusyError,
    SalaryPeriodLockedError,
    SalaryPrepType,
} from '@/lib/salary-preparation';

export const dynamic = 'force-dynamic';

const VALID_TYPES: SalaryPrepType[] = ['Monthly', 'Weekly', 'Daily', 'Hourly'];

export async function POST(request: NextRequest) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated || !user) {
            return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
        }

        const canCreate =
            (await checkPermission(user, 'PAYROLL', 'create')) ||
            (await checkPermission(user, 'CALCULATE_PAYROLL', 'create')) ||
            (await checkPermission(user, 'CALCULATE_WEEKLY', 'create')) ||
            (await checkPermission(user, 'CALCULATE_DAILY', 'create')) ||
            (await checkPermission(user, 'CALCULATE_HOURLY', 'create'));
        if (!canCreate) {
            return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
        }

        const body = await request.json();
        const companyId = Number(body?.companyId || user?.companyId);
        const salaryTypeRaw = String(body?.salaryType || 'Monthly');
        const salaryType: SalaryPrepType = VALID_TYPES.includes(salaryTypeRaw as SalaryPrepType)
            ? (salaryTypeRaw as SalaryPrepType)
            : 'Monthly';
        const periodStart = String(body?.periodStart || '').trim();
        const periodEnd = String(body?.periodEnd || '').trim();

        if (!Number.isInteger(companyId) || companyId <= 0 || !periodStart || !periodEnd) {
            return NextResponse.json(
                { success: false, message: 'companyId, salaryType, periodStart, and periodEnd are required' },
                { status: 400 }
            );
        }

        const rangeCheck = validateCalendarDateRange(periodStart, periodEnd, 'Period Start', 'Period End');
        if (!rangeCheck.valid) {
            return NextResponse.json({ success: false, message: rangeCheck.message }, { status: 400 });
        }

        await ensureCompanySalaryPrepCols(pool);
        const [companyRows] = await pool.query<RowDataPacket[]>(
            `SELECT pr_company_id,
                    pr_salary_prep_day, pr_salary_prep_month_type,
                    pr_salary_prep_week_day,
                    pr_daily_prep_cycle, pr_hourly_prep_cycle
             FROM pr_company_master
             WHERE pr_company_id = ?
             LIMIT 1`,
            [companyId]
        );
        const company = companyRows?.[0];
        if (!company) {
            return NextResponse.json({ success: false, message: 'Company not found' }, { status: 404 });
        }

        const istNow = getISTNow();
        const resolved = resolveScheduleForBasis(company, salaryType, istNow);
        const isPastPeriod = isPastPeriodForPreparation(company, salaryType, periodStart, periodEnd, istNow);
        const isDueMatch = Boolean(
            resolved?.isEnabled &&
                resolved.isDueToday &&
                resolved.periodStart === periodStart &&
                resolved.periodEnd === periodEnd
        );

        if (!isDueMatch && !isPastPeriod) {
            if (!resolved || !resolved.isEnabled) {
                return NextResponse.json(
                    { success: false, message: `${salaryType} salary preparation schedule is disabled for this company.` },
                    { status: 400 }
                );
            }
            return NextResponse.json(
                { success: false, message: 'Selected period does not match today’s scheduled salary preparation period.' },
                { status: 400 }
            );
        }

        const preparationCycle = isDueMatch && resolved
            ? resolved.preparationCycle
            : resolvePreparationCycleForCompany(company, salaryType);

        const toggleOverrides: Partial<CalcToggleOptions> = {};
        if (typeof body?.includeOT === 'boolean') toggleOverrides.includeOT = body.includeOT;
        if (typeof body?.includeAdvanceGiven === 'boolean') toggleOverrides.includeAdvanceGiven = body.includeAdvanceGiven;
        if (typeof body?.includeAdvanceDeduction === 'boolean') toggleOverrides.includeAdvanceDeduction = body.includeAdvanceDeduction;

        const userId = String(user.userId || user.username || 'ADMIN');
        const result = await prepareAndLockSalary({
            companyId,
            salaryType,
            preparationCycle,
            periodStart,
            periodEnd,
            mode: 'MANUAL',
            userId,
            toggleOverrides,
        });

        if (result.alreadyPrepared || result.overlapConflict) {
            return NextResponse.json(
                {
                    success: false,
                    message: result.conflictMessage || 'Salary for this period is already prepared and locked.',
                },
                { status: 409 }
            );
        }

        if (result.skippedEmpty) {
            return NextResponse.json({
                success: true,
                skippedEmpty: true,
                preparedCount: 0,
                message: `No eligible active ${salaryType} employees with salary structure found for this period.`,
            });
        }

        const preservedCount = Number(result.preservedCount || 0);
        const autoCalculatedCount = Number(result.autoCalculatedCount || 0);
        const detailSuffix =
            preservedCount > 0 && autoCalculatedCount > 0
                ? ` (${preservedCount} preserved from saved payroll, ${autoCalculatedCount} auto-calculated & saved)`
                : preservedCount > 0
                    ? ` (preserved from saved payroll)`
                    : '';

        return NextResponse.json({
            success: true,
            preparedCount: result.preparedCount,
            preservedCount,
            autoCalculatedCount,
            preparedMode: result.preparedMode,
            preparationCycle: result.preparationCycle,
            payrollMonth: result.payrollMonth,
            message: `Prepared and locked ${salaryType} (${result.preparationCycle}) salary for ${result.preparedCount} employee(s)${detailSuffix}.`,
        });
    } catch (error: unknown) {
        if (error instanceof SalaryPeriodLockedError || error instanceof SalaryPeriodLockBusyError) {
            return NextResponse.json({ success: false, message: error.message }, { status: 409 });
        }
        const message = error instanceof Error ? error.message : 'Error preparing salary';
        console.error('Error in POST /api/payroll/prepare:', error);
        return NextResponse.json(
            { success: false, message },
            { status: 500 }
        );
    }
}
