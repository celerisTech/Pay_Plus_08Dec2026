'use client';

import React, { useState, useRef, useEffect } from 'react';
import { Calendar, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const MONTHS_FULL = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
] as const;

interface MonthYearPickerProps {
    year: number;
    month: number; // 1-12
    onChange: (year: number, month: number) => void;
    minYear?: number;
    maxYear?: number;
}

export default function MonthYearPicker({
    year,
    month,
    onChange,
    minYear,
    maxYear,
}: MonthYearPickerProps) {
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;
    const effectiveMinYear = minYear ?? currentYear - 10;
    const effectiveMaxYear = maxYear ?? currentYear;

    const [open, setOpen] = useState(false);
    const [browseYear, setBrowseYear] = useState(year);
    const containerRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!open) return;
        const handleOutside = (e: MouseEvent) => {
            if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
                setOpen(false);
            }
        };
        document.addEventListener('mousedown', handleOutside);
        return () => document.removeEventListener('mousedown', handleOutside);
    }, [open]);

    const handleToggle = () => {
        if (!open) setBrowseYear(year);
        setOpen((prev) => !prev);
    };

    return (
        <div ref={containerRef} className="relative">
            <button
                type="button"
                onClick={handleToggle}
                className={`w-full flex items-center justify-between px-3 py-2 bg-white border rounded-lg text-sm font-medium text-gray-900 outline-none transition-colors ${
                    open
                        ? 'border-purple-500 ring-2 ring-purple-500/20'
                        : 'border-gray-300 hover:border-gray-400'
                }`}
            >
                <span className="flex items-center gap-2">
                    <Calendar className="w-4 h-4 text-purple-600 shrink-0" />
                    <span>
                        {MONTHS_FULL[month - 1]} {year}
                    </span>
                </span>
                <ChevronDown className={`w-4 h-4 text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`} />
            </button>

            {open && (
                <div className="absolute left-0 top-full mt-1.5 z-50 w-64 bg-white border border-gray-200 rounded-xl shadow-xl p-3">
                    <div className="flex items-center justify-between mb-2.5 pb-2 border-b border-gray-100">
                        <button
                            type="button"
                            disabled={browseYear <= effectiveMinYear}
                            onClick={() => setBrowseYear((y) => Math.max(effectiveMinYear, y - 1))}
                            className="p-1 rounded-md text-gray-600 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed"
                            aria-label="Previous year"
                        >
                            <ChevronLeft className="w-4 h-4" />
                        </button>
                        <span className="text-sm font-bold text-gray-900">{browseYear}</span>
                        <button
                            type="button"
                            disabled={browseYear >= effectiveMaxYear}
                            onClick={() => setBrowseYear((y) => Math.min(effectiveMaxYear, y + 1))}
                            className="p-1 rounded-md text-gray-600 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed"
                            aria-label="Next year"
                        >
                            <ChevronRight className="w-4 h-4" />
                        </button>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5">
                        {MONTHS_SHORT.map((label, idx) => {
                            const mNum = idx + 1;
                            const isSelected = browseYear === year && mNum === month;
                            const isFutureMonth =
                                browseYear > currentYear ||
                                (browseYear === currentYear && mNum > currentMonth);

                            return (
                                <button
                                    key={label}
                                    type="button"
                                    disabled={isFutureMonth}
                                    onClick={() => {
                                        onChange(browseYear, mNum);
                                        setOpen(false);
                                    }}
                                    className={`py-2 rounded-lg text-xs font-semibold transition-colors ${
                                        isSelected
                                            ? 'bg-purple-600 text-white shadow-xs'
                                            : isFutureMonth
                                                ? 'text-gray-300 cursor-not-allowed'
                                                : 'text-gray-700 hover:bg-purple-50 hover:text-purple-700'
                                    }`}
                                >
                                    {label}
                                </button>
                            );
                        })}
                    </div>
                </div>
            )}
        </div>
    );
}

