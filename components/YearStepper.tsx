'use client';

import { useMemo } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

interface YearStepperProps {
  value: number;
  onChange: (year: number) => void;
  minYear?: number;
  maxYear?: number;
  className?: string;
}

/**
 * Dynamic year stepper (< [Year Dropdown] >) with no hardcoded year buttons.
 */
export default function YearStepper({
  value,
  onChange,
  minYear,
  maxYear,
  className = '',
}: YearStepperProps) {
  const currentYear = new Date().getFullYear();
  const effectiveMin = minYear ?? currentYear - 10;
  const effectiveMax = maxYear ?? currentYear + 2;

  const years = useMemo(() => {
    const list: number[] = [];
    for (let y = effectiveMax; y >= effectiveMin; y--) {
      list.push(y);
    }
    if (!list.includes(value)) {
      list.push(value);
      list.sort((a, b) => b - a);
    }
    return list;
  }, [effectiveMin, effectiveMax, value]);

  const canDecrement = value > effectiveMin;
  const canIncrement = value < effectiveMax;

  return (
    <div
      className={`inline-flex items-center w-full bg-white border border-gray-300 rounded-lg overflow-hidden focus-within:border-blue-500 focus-within:ring-1 focus-within:ring-blue-500 transition-colors ${className}`}
    >
      <button
        type="button"
        onClick={() => canDecrement && onChange(value - 1)}
        disabled={!canDecrement}
        aria-label="Previous year"
        title="Previous year"
        className="px-2.5 py-2 text-gray-600 hover:bg-gray-100 hover:text-gray-900 disabled:opacity-40 disabled:cursor-not-allowed border-r border-gray-200 transition-colors cursor-pointer"
      >
        <ChevronLeft className="w-4 h-4" />
      </button>

      <select
        value={value}
        onChange={(e) => onChange(parseInt(e.target.value, 10))}
        aria-label="Select year"
        className="flex-1 min-w-0 px-3 py-2 bg-transparent text-sm font-medium text-gray-900 text-center outline-none cursor-pointer"
      >
        {years.map((yr) => (
          <option key={yr} value={yr}>
            {yr}
          </option>
        ))}
      </select>

      <button
        type="button"
        onClick={() => canIncrement && onChange(value + 1)}
        disabled={!canIncrement}
        aria-label="Next year"
        title="Next year"
        className="px-2.5 py-2 text-gray-600 hover:bg-gray-100 hover:text-gray-900 disabled:opacity-40 disabled:cursor-not-allowed border-l border-gray-200 transition-colors cursor-pointer"
      >
        <ChevronRight className="w-4 h-4" />
      </button>
    </div>
  );
}
