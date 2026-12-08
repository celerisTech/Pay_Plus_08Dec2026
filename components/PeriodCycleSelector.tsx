'use client';

import React, { useMemo } from 'react';
import MonthYearPicker from '@/components/MonthYearPicker';
import {
    generateSundaySaturdayWeeks,
    resolveDefaultWeekNumber,
    getMonthDateBounds,
} from '@/lib/utils/weeklyPeriod';

export type PrepCycleMode = 'Monthly' | 'Weekly';

interface PeriodCycleSelectorProps {
    cycle: PrepCycleMode;
    year: number;
    month: number;
    weekNumber: number;
    isLoadingCycle?: boolean;
    onChangeAction: (next: { year: number; month: number; weekNumber: number }) => void;
}

/**
 * Period selector that renders Month & Year (+ Sunday–Saturday weeks when Weekly)
 * matching the company's configured Daily/Hourly preparation cycle.
 */
export default function PeriodCycleSelector({
    cycle,
    year,
    month,
    weekNumber,
    isLoadingCycle = false,
    onChangeAction,
}: PeriodCycleSelectorProps) {
    const weekOptions = useMemo(
        () => (cycle === 'Weekly' ? generateSundaySaturdayWeeks(year, month) : []),
        [cycle, year, month]
    );

    const activeWeek = useMemo(
        () => weekOptions.find((w) => w.weekNumber === weekNumber) || weekOptions[0] || null,
        [weekOptions, weekNumber]
    );

    const monthBounds = useMemo(() => getMonthDateBounds(year, month), [year, month]);

    if (isLoadingCycle) {
        return (
            <div className="space-y-3 animate-pulse">
                <div className="h-4 w-32 bg-gray-200 rounded" />
                <div className="h-10 w-full bg-gray-100 rounded-lg border border-gray-200" />
            </div>
        );
    }

    return (
        <div className="space-y-3">
            <div>
                <div className="flex items-center justify-between mb-1">
                    <label className="block text-sm font-medium text-gray-700">
                        Month &amp; Year <span className="text-red-500">*</span>
                    </label>
                    <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-purple-50 text-purple-700 border border-purple-200">
                        {cycle} Cycle
                    </span>
                </div>
                <MonthYearPicker
                    year={year}
                    month={month}
                    onChange={(nextYear, nextMonth) => {
                        const nextWeeks = generateSundaySaturdayWeeks(nextYear, nextMonth);
                        onChangeAction({
                            year: nextYear,
                            month: nextMonth,
                            weekNumber: resolveDefaultWeekNumber(nextWeeks),
                        });
                    }}
                />
            </div>

            {cycle === 'Weekly' ? (
                <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1.5">
                        Select Week (Sunday–Saturday) <span className="text-red-500">*</span>
                    </label>
                    <div className="grid grid-cols-1 gap-1.5">
                        {weekOptions.map((w) => {
                            const isActive = activeWeek?.weekNumber === w.weekNumber;
                            return (
                                <button
                                    key={w.weekNumber}
                                    type="button"
                                    onClick={() =>
                                        onChangeAction({
                                            year,
                                            month,
                                            weekNumber: w.weekNumber,
                                        })
                                    }
                                    className={`w-full flex items-center justify-between px-3 py-2 rounded-lg border text-xs sm:text-sm transition-colors ${
                                        isActive
                                            ? 'bg-purple-50 border-purple-500 text-purple-900 font-bold shadow-2xs'
                                            : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50 font-medium'
                                    }`}
                                >
                                    <span>{w.ordinalLabel}</span>
                                    <span className={`text-xs ${isActive ? 'text-purple-700' : 'text-gray-500'}`}>
                                        {w.shortRangeLabel}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                </div>
            ) : (
                <div className="flex items-center justify-between px-3 py-2 rounded-lg bg-gray-50 border border-gray-200 text-xs text-gray-600">
                    <span className="font-medium text-gray-700">Selected Period</span>
                    <span className="font-semibold text-gray-900">
                        {monthBounds.shortRangeLabel}
                    </span>
                </div>
            )}
        </div>
    );
}

