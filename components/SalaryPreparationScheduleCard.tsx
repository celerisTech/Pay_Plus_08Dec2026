'use client';

import React, { useState, useRef, useEffect } from 'react';
import { CalendarClock, Calendar, ChevronDown } from 'lucide-react';

export type PrepCycle = 'Monthly' | 'Weekly';
export type PrepMonthType = 'current' | 'previous';

export interface SalaryPrepScheduleValues {
    pr_salary_prep_day: string;
    pr_salary_prep_month_type: PrepMonthType;
    pr_salary_prep_week_day: string;
    pr_daily_prep_cycle: PrepCycle;
    pr_hourly_prep_cycle: PrepCycle;
}

export const DEFAULT_SALARY_PREP_VALUES: SalaryPrepScheduleValues = {
    pr_salary_prep_day: '',
    pr_salary_prep_month_type: 'current',
    pr_salary_prep_week_day: '',
    pr_daily_prep_cycle: 'Monthly',
    pr_hourly_prep_cycle: 'Monthly',
};

export function extractSalaryPrepValues(company: Record<string, unknown>): SalaryPrepScheduleValues {
    return {
        pr_salary_prep_day: company?.pr_salary_prep_day != null ? String(company.pr_salary_prep_day) : '',
        pr_salary_prep_month_type: company?.pr_salary_prep_month_type === 'previous' ? 'previous' : 'current',
        pr_salary_prep_week_day: company?.pr_salary_prep_week_day ? String(company.pr_salary_prep_week_day) : '',
        pr_daily_prep_cycle: company?.pr_daily_prep_cycle === 'Weekly' ? 'Weekly' : 'Monthly',
        pr_hourly_prep_cycle: company?.pr_hourly_prep_cycle === 'Weekly' ? 'Weekly' : 'Monthly',
    };
}

export function validateSalaryPrepValues(values: SalaryPrepScheduleValues): Record<string, string> {
    const errors: Record<string, string> = {};
    const dayNum = Number(values.pr_salary_prep_day);
    if (!values.pr_salary_prep_day || !Number.isInteger(dayNum) || dayNum < 1 || dayNum > 31) {
        errors.pr_salary_prep_day = 'Monthly Preparation Date (1–31) is required';
    }
    if (!values.pr_salary_prep_week_day) {
        errors.pr_salary_prep_week_day = 'Weekly Preparation Day is required';
    }
    if (values.pr_daily_prep_cycle !== 'Monthly' && values.pr_daily_prep_cycle !== 'Weekly') {
        errors.pr_daily_prep_cycle = 'Select Monthly or Weekly';
    }
    if (values.pr_hourly_prep_cycle !== 'Monthly' && values.pr_hourly_prep_cycle !== 'Weekly') {
        errors.pr_hourly_prep_cycle = 'Select Monthly or Weekly';
    }
    return errors;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

interface Props {
    values: SalaryPrepScheduleValues;
    errors?: Record<string, string>;
    onChange: (patch: Partial<SalaryPrepScheduleValues>) => void;
}

export default function SalaryPreparationScheduleCard({ values, errors = {}, onChange }: Props) {
    const [calendarOpen, setCalendarOpen] = useState(false);
    const pickerRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!calendarOpen) return;
        const handleOutsideClick = (e: MouseEvent) => {
            if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
                setCalendarOpen(false);
            }
        };
        document.addEventListener('mousedown', handleOutsideClick);
        return () => document.removeEventListener('mousedown', handleOutsideClick);
    }, [calendarOpen]);

    const selectedDayNum = Number(values.pr_salary_prep_day);

    const monthlyHint = values.pr_salary_prep_day
        ? `Day ${values.pr_salary_prep_day} (${values.pr_salary_prep_month_type === 'previous' ? 'Prev' : 'Curr'})`
        : 'Uses Monthly';

    const weeklyHint = values.pr_salary_prep_week_day
        ? `Every ${values.pr_salary_prep_week_day}`
        : 'Uses Weekly';

    return (
        <div className="mt-8 bg-white border border-gray-300 shadow-sm rounded-lg">
            <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 rounded-t-lg flex items-center gap-1.5">
                <CalendarClock className="w-4 h-4 text-gray-800" />
                <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">
                    Salary Preparation Schedule
                </h3>
            </div>
            <div className="p-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5 items-start">
                    {/* 1. Monthly Date */}
                    <div ref={pickerRef} className="relative">
                        <label className="block text-xs font-bold text-gray-800 mb-1">
                            Monthly Prep Date <span className="text-red-500">*</span>
                        </label>
                        <button
                            type="button"
                            onClick={() => setCalendarOpen((prev) => !prev)}
                            className={`w-full flex items-center justify-between px-2.5 py-1.5 text-sm border rounded bg-white text-left outline-none shadow-sm transition-colors ${
                                errors.pr_salary_prep_day
                                    ? 'border-red-500 bg-red-50/30'
                                    : calendarOpen
                                        ? 'border-gray-500'
                                        : 'border-gray-300 hover:border-gray-400'
                            }`}
                        >
                            <span className="flex items-center gap-1.5 truncate">
                                <Calendar className="w-3.5 h-3.5 text-gray-500 shrink-0" />
                                <span className={values.pr_salary_prep_day ? 'text-gray-900' : 'text-gray-400'}>
                                    {values.pr_salary_prep_day ? `Day ${values.pr_salary_prep_day}` : 'Select (1–31)'}
                                </span>
                            </span>
                            <ChevronDown className={`w-3.5 h-3.5 text-gray-400 shrink-0 transition-transform ${calendarOpen ? 'rotate-180' : ''}`} />
                        </button>

                        {calendarOpen && (
                            <div className="absolute left-0 top-full mt-1.5 z-50 w-60 bg-white border border-gray-200 rounded-xl shadow-xl p-2.5">
                                <div className="flex items-center justify-between mb-2 pb-1 border-b border-gray-100">
                                    <span className="text-[11px] font-bold uppercase tracking-wider text-gray-700">
                                        Monthly Day
                                    </span>
                                    {values.pr_salary_prep_day && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                onChange({ pr_salary_prep_day: '' });
                                                setCalendarOpen(false);
                                            }}
                                            className="text-[11px] font-semibold text-red-500 hover:text-red-700"
                                        >
                                            Clear
                                        </button>
                                    )}
                                </div>
                                <div className="grid grid-cols-7 gap-1">
                                    {Array.from({ length: 31 }, (_, idx) => idx + 1).map((dayNum) => (
                                        <button
                                            key={dayNum}
                                            type="button"
                                            onClick={() => {
                                                onChange({ pr_salary_prep_day: String(dayNum) });
                                                setCalendarOpen(false);
                                            }}
                                            className={`h-7 w-full rounded-md text-xs font-semibold transition-colors flex items-center justify-center ${
                                                selectedDayNum === dayNum
                                                    ? 'bg-blue-600 text-white shadow-sm'
                                                    : 'text-gray-700 hover:bg-blue-50 hover:text-blue-700'
                                            }`}
                                        >
                                            {dayNum}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}
                        {errors.pr_salary_prep_day && (
                            <p className="text-red-500 text-xs mt-0.5">{errors.pr_salary_prep_day}</p>
                        )}
                    </div>

                    {/* 2. Monthly Target Month */}
                    <div>
                        <label className="block text-xs font-bold text-gray-800 mb-1">
                            Monthly Salary Type <span className="text-red-500">*</span>
                        </label>
                        <select
                            value={values.pr_salary_prep_month_type}
                            onChange={(e) => onChange({ pr_salary_prep_month_type: e.target.value as PrepMonthType })}
                            className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                        >
                            <option value="current">Current Month</option>
                            <option value="previous">Previous Month</option>
                        </select>
                    </div>

                    {/* 3. Weekly Prep Day */}
                    <div>
                        <label className="block text-xs font-bold text-gray-800 mb-1">
                            Weekly Prep Day <span className="text-red-500">*</span>
                        </label>
                        <select
                            value={values.pr_salary_prep_week_day}
                            onChange={(e) => onChange({ pr_salary_prep_week_day: e.target.value })}
                            className={`w-full px-2.5 py-1.5 text-sm border rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm ${
                                errors.pr_salary_prep_week_day ? 'border-red-500 bg-red-50/30' : 'border-gray-300'
                            }`}
                        >
                            <option value="">Select Weekday</option>
                            {WEEKDAYS.map((day) => (
                                <option key={day} value={day}>
                                    {day}
                                </option>
                            ))}
                        </select>
                        {errors.pr_salary_prep_week_day && (
                            <p className="text-red-500 text-xs mt-0.5">{errors.pr_salary_prep_week_day}</p>
                        )}
                    </div>

                    {/* 4. Daily Cycle */}
                    <div>
                        <label className="block text-xs font-bold text-gray-800 mb-1">
                            Daily Prep Cycle <span className="text-red-500">*</span>
                        </label>
                        <select
                            value={values.pr_daily_prep_cycle}
                            onChange={(e) => onChange({ pr_daily_prep_cycle: e.target.value as PrepCycle })}
                            className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                        >
                            <option value="Monthly">Monthly</option>
                            <option value="Weekly">Weekly</option>
                        </select>
                        <p className="text-[11px] text-gray-500 mt-0.5">
                            {values.pr_daily_prep_cycle === 'Weekly' ? weeklyHint : monthlyHint}
                        </p>
                    </div>

                    {/* 5. Hourly Cycle */}
                    <div>
                        <label className="block text-xs font-bold text-gray-800 mb-1">
                            Hourly Prep Cycle <span className="text-red-500">*</span>
                        </label>
                        <select
                            value={values.pr_hourly_prep_cycle}
                            onChange={(e) => onChange({ pr_hourly_prep_cycle: e.target.value as PrepCycle })}
                            className="w-full px-2.5 py-1.5 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                        >
                            <option value="Monthly">Monthly</option>
                            <option value="Weekly">Weekly</option>
                        </select>
                        <p className="text-[11px] text-gray-500 mt-0.5">
                            {values.pr_hourly_prep_cycle === 'Weekly' ? weeklyHint : monthlyHint}
                        </p>
                    </div>
                </div>
            </div>
        </div>
    );
}
