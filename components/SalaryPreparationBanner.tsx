'use client';

import React, { useEffect, useState } from 'react';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { Lock, CalendarCheck, ChevronDown, ChevronUp } from 'lucide-react';

export type SalaryPrepBasis = 'Monthly' | 'Weekly' | 'Daily' | 'Hourly';

export interface PreparationSnapshotRow {
    id: number;
    employeeId: number;
    salaryType: SalaryPrepBasis;
    preparationCycle: 'Monthly' | 'Weekly';
    periodStartDate: string;
    periodEndDate: string;
    payrollMonth: string;
    preparedMode: 'MANUAL' | 'AUTO';
    isLocked: boolean;
    preparedAt: string;
    preparedBy: string | null;
    employee: Record<string, unknown> | null;
    payroll: Record<string, unknown> | null;
}

export interface DueScheduleInfo {
    isDueToday: boolean;
    isPrepared: boolean;
    preparationCycle: 'Monthly' | 'Weekly';
    preparedMode: 'MANUAL' | 'AUTO' | null;
    preparedAt: string | null;
    periodStart: string;
    periodEnd: string;
    payrollMonth: string;
}

export interface PreparationStatusState {
    loading: boolean;
    isScheduleEnabled: boolean;
    isDueToday: boolean;
    isPrepared: boolean;
    isPartial?: boolean;
    isExactMatch: boolean;
    isOverlapMatch: boolean;
    preparedMode: 'MANUAL' | 'AUTO' | null;
    preparedAt: string | null;
    preparationCycle: 'Monthly' | 'Weekly' | null;
    lockedPeriodStart: string | null;
    lockedPeriodEnd: string | null;
    dueSchedule: DueScheduleInfo | null;
    snapshotRows: PreparationSnapshotRow[];
}

interface Props {
    companyId: number | string | null | undefined;
    salaryType: SalaryPrepBasis;
    periodStart: string;
    periodEnd: string;
    periodLabel: string;
    onStatusChange?: (status: PreparationStatusState) => void;
    onSelectScheduledPeriod?: (periodStart: string, periodEnd: string) => void;
}

export default function SalaryPreparationBanner({
    companyId,
    salaryType,
    periodStart,
    periodEnd,
    periodLabel,
    onStatusChange,
    onSelectScheduledPeriod,
}: Props) {
    const [status, setStatus] = useState<PreparationStatusState>({
        loading: false,
        isScheduleEnabled: false,
        isDueToday: false,
        isPrepared: false,
        isPartial: false,
        isExactMatch: false,
        isOverlapMatch: false,
        preparedMode: null,
        preparedAt: null,
        preparationCycle: null,
        lockedPeriodStart: null,
        lockedPeriodEnd: null,
        dueSchedule: null,
        snapshotRows: [],
    });

    const [showLockedList, setShowLockedList] = useState(false);

    useEffect(() => {
        let cancelled = false;

        const run = async () => {
            await Promise.resolve();
            if (cancelled) return;

            if (!companyId) {
                const emptyState: PreparationStatusState = {
                    loading: false,
                    isScheduleEnabled: false,
                    isDueToday: false,
                    isPrepared: false,
                    isPartial: false,
                    isExactMatch: false,
                    isOverlapMatch: false,
                    preparedMode: null,
                    preparedAt: null,
                    preparationCycle: null,
                    lockedPeriodStart: null,
                    lockedPeriodEnd: null,
                    dueSchedule: null,
                    snapshotRows: [],
                };
                setStatus(emptyState);
                onStatusChange?.(emptyState);
                return;
            }

            setStatus((prev) => ({ ...prev, loading: true }));
            try {
                const params = new URLSearchParams({
                    companyId: String(companyId),
                    salaryType,
                });
                if (periodStart) params.set('periodStart', periodStart);
                if (periodEnd) params.set('periodEnd', periodEnd);

                const res = await authenticatedFetch(`/api/payroll/preparation-status?${params.toString()}`);
                const json = await res.json();
                if (cancelled) return;
                if (res.ok && json.success) {
                    const nextState: PreparationStatusState = {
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
                    setStatus(nextState);
                    onStatusChange?.(nextState);
                } else {
                    setStatus((prev) => ({ ...prev, loading: false }));
                }
            } catch {
                if (!cancelled) {
                    setStatus((prev) => ({ ...prev, loading: false }));
                }
            }
        };

        void run();
        return () => {
            cancelled = true;
        };
    }, [companyId, salaryType, periodStart, periodEnd, onStatusChange]);

    const showSelectedLocked = status.isPrepared;
    const showPartialNotice = !status.isPrepared && Boolean(status.isPartial) && status.snapshotRows.length > 0;
    const showDueNotice =
        status.isScheduleEnabled &&
        status.dueSchedule?.isDueToday &&
        !status.dueSchedule?.isPrepared;

    const dueLabel = status.dueSchedule?.payrollMonth || periodLabel;

    return (
        <>
            {showSelectedLocked && (
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-amber-900 shadow-sm">
                    <div className="flex items-center gap-2.5">
                        <Lock className="w-5 h-5 text-amber-700 shrink-0" />
                        <div className="text-sm sm:text-[15px] leading-snug">
                            <span className="font-bold">
                                {status.isOverlapMatch
                                    ? `Overlapping Period Locked (${status.lockedPeriodStart} to ${status.lockedPeriodEnd})`
                                    : `Period Locked (${periodLabel})`}
                            </span>
                            <span className="mx-1.5">—</span>
                            <span>
                                Prepared via{' '}
                                <strong>{status.preparedMode === 'AUTO' ? 'Auto 11:59 PM Cron' : 'Manual Confirmation'}</strong>
                                {status.preparationCycle ? ` (${status.preparationCycle} Cycle)` : ''}
                                {status.preparedAt
                                    ? ` on ${new Date(status.preparedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`
                                    : ''}
                                . Recalculation, saving &amp; edits are disabled.
                            </span>
                        </div>
                    </div>
                    <div className="flex items-center gap-2">
                        {status.isOverlapMatch &&
                            status.lockedPeriodStart &&
                            status.lockedPeriodEnd &&
                            onSelectScheduledPeriod && (
                                <button
                                    type="button"
                                    onClick={() => onSelectScheduledPeriod(status.lockedPeriodStart!, status.lockedPeriodEnd!)}
                                    className="px-2.5 py-1 text-[11px] font-bold rounded-lg bg-amber-200 hover:bg-amber-300 text-amber-950 transition-colors"
                                >
                                    View Locked Snapshot
                                </button>
                            )}
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-200/80 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-amber-900">
                            <Lock className="w-3 h-3" /> Read-Only
                        </span>
                    </div>
                </div>
            )}

            {showPartialNotice && (
                <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-2.5 text-amber-900 shadow-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                            <Lock className="w-4 h-4 text-amber-700 shrink-0" />
                            <div className="text-sm leading-snug">
                                <span className="font-bold">
                                    Partial Salary Lock ({periodLabel}):
                                </span>{' '}
                                <span>
                                    {status.snapshotRows.length} employee(s) are locked in Salary Preparation. Remaining uncalculated employees can still be calculated and saved.
                                </span>
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={() => setShowLockedList((prev) => !prev)}
                            className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-100/80 px-2.5 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-200/80 transition-colors shrink-0"
                        >
                            {showLockedList ? 'Hide Locked' : `View Locked (${status.snapshotRows.length})`}
                            {showLockedList ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        </button>
                    </div>
                    {showLockedList && (
                        <div className="mt-2.5 pt-2.5 border-t border-amber-200/80 flex flex-wrap gap-1.5">
                            {status.snapshotRows.map((row) => {
                                const emp = row.employee as {
                                    pr_employee_id?: number | string;
                                    pr_first_name?: string;
                                    pr_middle_name?: string;
                                    pr_last_name?: string;
                                    pr_department_name?: string;
                                } | null;
                                const employeeIdLabel = String(emp?.pr_employee_id ?? row.employeeId);
                                const name = [emp?.pr_first_name, emp?.pr_middle_name, emp?.pr_last_name]
                                    .filter(Boolean)
                                    .join(' ')
                                    .trim();
                                const dept = emp?.pr_department_name;
                                return (
                                    <span
                                        key={row.id ?? row.employeeId}
                                        className="inline-flex items-center gap-1.5 rounded-md border border-amber-300/80 bg-white/90 px-2.5 py-1 text-xs font-medium text-amber-950"
                                    >
                                        <Lock className="w-3 h-3 text-amber-600 shrink-0" />
                                        <span className="font-semibold">{employeeIdLabel}</span>
                                        {name && <span>- {name}</span>}
                                        {dept && <span className="text-amber-700">({dept})</span>}
                                    </span>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}

            {showDueNotice && (
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-purple-200 bg-purple-50/80 px-4 py-2.5 text-purple-950 shadow-xs">
                    <div className="flex items-center gap-2.5">
                        <CalendarCheck className="w-5 h-5 text-purple-700 shrink-0" />
                        <div className="text-sm sm:text-[15px] leading-snug">
                            <span className="font-bold">
                                {salaryType} Salary Preparation Day ({dueLabel}):
                            </span>{' '}
                            <span className="text-purple-800">
                                Complete Calculate &amp; Save to lock salaries now, or any pending salaries will be prepared automatically tonight at 11:59 PM.
                            </span>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}
