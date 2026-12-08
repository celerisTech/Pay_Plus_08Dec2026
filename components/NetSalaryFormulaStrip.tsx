'use client';

import React from 'react';

interface NetSalaryFormulaStripProps {
  grossSalary: number;
  totalDeductions: number;
  otAmount: number;
  netSalary: number;
  netLabel?: string;
  useIndianFormat?: boolean;
}

export default function NetSalaryFormulaStrip({
  grossSalary,
  totalDeductions,
  otAmount,
  netSalary,
  netLabel = 'Net Salary',
  useIndianFormat = false,
}: NetSalaryFormulaStripProps) {
  const fmt = (val: number) => {
    const num = Number(val) || 0;
    return useIndianFormat
      ? `₹ ${num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : `₹${num.toFixed(2)}`;
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="bg-white/90 border border-emerald-200 rounded-lg px-3 py-1.5 shadow-2xs">
        <span className="block text-[11px] font-semibold uppercase tracking-wide text-gray-500">
          Gross Salary
        </span>
        <span className="text-sm font-bold text-emerald-700">{fmt(grossSalary)}</span>
      </div>

      <span className="text-base font-black text-gray-500 px-0.5">&minus;</span>

      <div className="bg-white/90 border border-rose-200 rounded-lg px-3 py-1.5 shadow-2xs">
        <span className="block text-[11px] font-semibold uppercase tracking-wide text-gray-500">
          Total Deductions
        </span>
        <span className="text-sm font-bold text-rose-600">{fmt(totalDeductions)}</span>
      </div>

      {otAmount > 0 && (
        <>
          <span className="text-base font-black text-gray-500 px-0.5">+</span>
          <div className="bg-white/90 border border-blue-200 rounded-lg px-3 py-1.5 shadow-2xs">
            <span className="block text-[11px] font-semibold uppercase tracking-wide text-gray-500">
              Overtime (OT)
            </span>
            <span className="text-sm font-bold text-blue-600">{fmt(otAmount)}</span>
          </div>
        </>
      )}

      <span className="text-base font-black text-gray-500 px-0.5">=</span>

      <div className="bg-emerald-600 text-white rounded-lg px-3.5 py-1.5 shadow-xs">
        <span className="block text-[11px] font-semibold uppercase tracking-wide text-emerald-100">
          {netLabel}
        </span>
        <span className="text-sm sm:text-base font-black">{fmt(netSalary)}</span>
      </div>
    </div>
  );
}

