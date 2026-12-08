'use client';

import { authenticatedFetch } from '@/app/utils/authHelper';
import type { PreparationStatusState, SalaryPrepBasis } from '@/components/SalaryPreparationBanner';

type AlertType = 'alert' | 'confirm' | 'success' | 'error' | 'info' | 'prompt' | 'warning';

export interface PostSavePrepareParams {
    prepStatus: PreparationStatusState | null;
    companyId: string | number | null | undefined;
    salaryType: SalaryPrepBasis;
    periodStart: string;
    periodEnd: string;
    calcToggles: {
        includeOT: boolean;
        includeAdvanceGiven: boolean;
        includeAdvanceDeduction: boolean;
    };
    showConfirm: (message: string, title?: string, confirmText?: string, cancelText?: string) => Promise<boolean>;
    showAlert: (message: string, type?: AlertType, title?: string) => Promise<void>;
}

export interface PostSavePrepareOutcome {
    prompted: boolean;
    locked: boolean;
}

/**
 * Prompts HR to prepare & lock salaries right after Calculate & Save completes on the scheduled
 * preparation day for that period, before navigating to Consolidated Salary Slips.
 */
export async function maybePromptPrepareAndLockAfterSave(
    params: PostSavePrepareParams
): Promise<PostSavePrepareOutcome> {
    const {
        prepStatus,
        companyId,
        salaryType,
        periodStart,
        periodEnd,
        calcToggles,
        showConfirm,
        showAlert,
    } = params;

    if (!companyId || !periodStart || !periodEnd) {
        return { prompted: false, locked: false };
    }

    let resolvedStatus = prepStatus;
    if (!resolvedStatus || resolvedStatus.loading) {
        try {
            const qs = new URLSearchParams({
                companyId: String(companyId),
                salaryType,
                periodStart,
                periodEnd,
            });
            const res = await authenticatedFetch(`/api/payroll/preparation-status?${qs.toString()}`);
            const json = await res.json();
            if (res.ok && json?.success) {
                resolvedStatus = {
                    loading: false,
                    isScheduleEnabled: Boolean(json.isScheduleEnabled),
                    isDueToday: Boolean(json.isDueToday),
                    isPrepared: Boolean(json.isPrepared),
                    isPartial: Boolean(json.isPartial),
                    isExactMatch: Boolean(json.isExactMatch),
                    isOverlapMatch: Boolean(json.isOverlapMatch),
                    preparedMode: json.preparedMode || null,
                    preparedAt: json.preparedAt || null,
                    preparationCycle: json.preparationCycle || null,
                    lockedPeriodStart: json.lockedPeriodStart || null,
                    lockedPeriodEnd: json.lockedPeriodEnd || null,
                    dueSchedule: json.dueSchedule || null,
                    snapshotRows: Array.isArray(json.snapshotRows) ? json.snapshotRows : [],
                };
            }
        } catch {
            return { prompted: false, locked: false };
        }
    }

    const due = resolvedStatus?.dueSchedule;
    const isMatchingDuePeriod =
        Boolean(resolvedStatus?.isScheduleEnabled) &&
        Boolean(due?.isDueToday) &&
        !due?.isPrepared &&
        due?.periodStart === periodStart &&
        due?.periodEnd === periodEnd;

    if (!isMatchingDuePeriod || !due) {
        return { prompted: false, locked: false };
    }

    const dueLabel = due.payrollMonth || `${periodStart} to ${periodEnd}`;
    const confirmed = await showConfirm(
        `Your calculation has been saved.\n\nToday is ${salaryType} Salary Preparation Day for ${dueLabel}. Would you like to prepare and lock the calculated salaries now?\n\n• Only the employees you have calculated and saved will be locked in Salary Preparation.\n• Remaining uncalculated employees can still be calculated before 11:59 PM, or they will be auto-calculated tonight at 11:59 PM.\n\nIf you choose "Not Now", you can keep editing until 11:59 PM.`,
        `Finalize & Lock ${salaryType} Salaries (${dueLabel})`,
        'Yes, Prepare & Lock',
        'Not Now'
    );

    if (!confirmed) {
        return { prompted: true, locked: false };
    }

    try {
        const res = await authenticatedFetch('/api/payroll/prepare', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                companyId: Number(companyId),
                salaryType,
                periodStart: due.periodStart,
                periodEnd: due.periodEnd,
                includeOT: calcToggles.includeOT,
                includeAdvanceGiven: calcToggles.includeAdvanceGiven,
                includeAdvanceDeduction: calcToggles.includeAdvanceDeduction,
            }),
        });
        const json = await res.json();
        if (res.ok && json?.success) {
            await showAlert(json.message || 'Salary prepared and locked successfully.', 'success');
            return { prompted: true, locked: true };
        }
        await showAlert(
            json?.message || 'Failed to prepare salary.',
            res.status === 409 ? 'warning' : 'error'
        );
        return { prompted: true, locked: false };
    } catch (err: unknown) {
        await showAlert(err instanceof Error ? err.message : 'Error preparing salary.', 'error');
        return { prompted: true, locked: false };
    }
}

