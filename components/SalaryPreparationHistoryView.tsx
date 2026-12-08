'use client';

import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { Lock, RefreshCw, History, Search, X } from 'lucide-react';

interface HistoryRow {
    id: number;
    pr_company_id: number;
    company_name: string;
    employee_id: number;
    employee_code: string;
    employee_name: string;
    salary_type: 'Monthly' | 'Weekly' | 'Daily' | 'Hourly';
    preparation_cycle: 'Monthly' | 'Weekly';
    period_start_date: string;
    period_end_date: string;
    payroll_month: string;
    working_days: number;
    paid_days: number;
    total_hours: number;
    gross_salary: number;
    total_deductions: number;
    net_salary: number;
    prepared_mode: 'MANUAL' | 'AUTO';
    is_locked: number;
    prepared_at: string;
    prepared_by: string | null;
}

const fmtCurrency = (n: number | string | null | undefined) => {
    const num = Number(n || 0);
    return `₹${num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

export default function SalaryPreparationHistoryView() {
    const [rows, setRows] = useState<HistoryRow[]>([]);
    const [loading, setLoading] = useState(true);
    const [salaryTypeFilter, setSalaryTypeFilter] = useState<string>('');
    const [cycleFilter, setCycleFilter] = useState<string>('');
    const [modeFilter, setModeFilter] = useState<string>('');
    const [periodFilter, setPeriodFilter] = useState<string>('');
    const [searchFilter, setSearchFilter] = useState<string>('');
    const [debouncedSearch, setDebouncedSearch] = useState<string>('');

    useEffect(() => {
        const timer = setTimeout(() => {
            setDebouncedSearch(searchFilter.trim());
        }, 300);
        return () => clearTimeout(timer);
    }, [searchFilter]);

    const fetchHistory = useCallback(async () => {
        setLoading(true);
        try {
            const params = new URLSearchParams();
            if (salaryTypeFilter) params.set('salaryType', salaryTypeFilter);
            if (cycleFilter) params.set('preparationCycle', cycleFilter);
            if (modeFilter) params.set('mode', modeFilter);
            if (periodFilter.trim()) params.set('period', periodFilter.trim());
            if (debouncedSearch) params.set('search', debouncedSearch);
            const res = await authenticatedFetch(`/api/payroll/preparation-history?${params.toString()}`);
            const json = await res.json();
            if (res.ok && json.success) {
                setRows(Array.isArray(json.data) ? json.data : []);
            }
        } catch (err) {
            console.error('Error loading preparation history:', err);
        } finally {
            setLoading(false);
        }
    }, [salaryTypeFilter, cycleFilter, modeFilter, periodFilter, debouncedSearch]);

    useEffect(() => {
        fetchHistory();
    }, [fetchHistory]);

    const filteredRows = useMemo(() => {
        const q = searchFilter.trim().toLowerCase();
        if (!q) return rows;
        return rows.filter((row) => {
            const name = (row.employee_name || '').toLowerCase();
            const code = (row.employee_code || '').toLowerCase();
            const idStr = String(row.employee_id || '').toLowerCase();
            return name.includes(q) || code.includes(q) || idStr.includes(q);
        });
    }, [rows, searchFilter]);

    return (
        <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                <div className="flex items-center gap-2">
                    <History className="w-5 h-5 text-purple-600" />
                    <div>
                        <h2 className="text-base font-bold text-gray-900">Salary Preparation History</h2>
                        <p className="text-xs text-gray-500">
                            Immutable finalized salary snapshots across Monthly, Weekly, Daily, and Hourly employees
                        </p>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                        <Search className="w-3.5 h-3.5 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                            type="text"
                            value={searchFilter}
                            onChange={(e) => setSearchFilter(e.target.value)}
                            placeholder="Search employee..."
                            aria-label="Search employee"
                            className="pl-8 pr-7 py-1.5 text-xs border border-gray-300 rounded-lg bg-white text-gray-800 outline-none focus:border-purple-500 w-44"
                        />
                        {searchFilter && (
                            <button
                                type="button"
                                onClick={() => setSearchFilter('')}
                                title="Clear employee search"
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700"
                            >
                                <X className="w-3.5 h-3.5" />
                            </button>
                        )}
                    </div>
                    <select
                        value={salaryTypeFilter}
                        onChange={(e) => setSalaryTypeFilter(e.target.value)}
                        className="px-2.5 py-1.5 text-xs border border-gray-300 rounded-lg bg-white text-gray-800 outline-none"
                    >
                        <option value="">All Salary Bases</option>
                        <option value="Monthly">Monthly</option>
                        <option value="Weekly">Weekly</option>
                        <option value="Daily">Daily</option>
                        <option value="Hourly">Hourly</option>
                    </select>
                    <select
                        value={cycleFilter}
                        onChange={(e) => setCycleFilter(e.target.value)}
                        className="px-2.5 py-1.5 text-xs border border-gray-300 rounded-lg bg-white text-gray-800 outline-none"
                    >
                        <option value="">All Prep Cycles</option>
                        <option value="Monthly">Monthly Cycle</option>
                        <option value="Weekly">Weekly Cycle</option>
                    </select>
                    <div className="relative flex items-center">
                        <input
                            type="month"
                            value={periodFilter}
                            onChange={(e) => setPeriodFilter(e.target.value)}
                            aria-label="Filter by month"
                            className="px-2.5 py-1.5 text-xs border border-gray-300 rounded-lg bg-white text-gray-800 outline-none focus:border-purple-500"
                        />
                        {periodFilter && (
                            <button
                                type="button"
                                onClick={() => setPeriodFilter('')}
                                title="Clear month filter"
                                className="ml-1 p-1 text-gray-400 hover:text-gray-700 rounded"
                            >
                                <X className="w-3.5 h-3.5" />
                            </button>
                        )}
                    </div>
                    <select
                        value={modeFilter}
                        onChange={(e) => setModeFilter(e.target.value)}
                        className="px-2.5 py-1.5 text-xs border border-gray-300 rounded-lg bg-white text-gray-800 outline-none"
                    >
                        <option value="">All Modes</option>
                        <option value="MANUAL">MANUAL</option>
                        <option value="AUTO">AUTO</option>
                    </select>
                    <button
                        type="button"
                        onClick={fetchHistory}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-gray-300 bg-white text-gray-700 hover:bg-gray-50"
                    >
                        <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                        Refresh
                    </button>
                </div>
            </div>

            <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                    <thead>
                        <tr className="border-b border-gray-200 bg-gray-50 text-gray-700 font-bold uppercase tracking-wider text-[11px] whitespace-nowrap">
                            <th className="py-2.5 px-3">Employee Name</th>
                            <th className="py-2.5 px-3">Salary Basis</th>
                            <th className="py-2.5 px-3">Prep Cycle</th>
                            <th className="py-2.5 px-3">Period Start</th>
                            <th className="py-2.5 px-3">Period End</th>
                            <th className="py-2.5 px-3 text-right">Work Days</th>
                            <th className="py-2.5 px-3 text-right">Paid Days</th>
                            <th className="py-2.5 px-3 text-right">Total Hours</th>
                            <th className="py-2.5 px-3 text-right">Gross Salary</th>
                            <th className="py-2.5 px-3 text-right">Deductions</th>
                            <th className="py-2.5 px-3 text-right">Net Salary</th>
                            <th className="py-2.5 px-3">Mode</th>
                            <th className="py-2.5 px-3">Prepared Date &amp; Time</th>
                            <th className="py-2.5 px-3">Lock Status</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                        {loading ? (
                            <tr>
                                <td colSpan={14} className="py-8 text-center text-gray-400">
                                    Loading preparation history...
                                </td>
                            </tr>
                        ) : filteredRows.length === 0 ? (
                            <tr>
                                <td colSpan={14} className="py-8 text-center text-gray-400">
                                    {searchFilter.trim() || periodFilter || salaryTypeFilter || cycleFilter || modeFilter
                                        ? 'No matching salary records found.'
                                        : 'No prepared salary records found yet.'}
                                </td>
                            </tr>
                        ) : (
                            filteredRows.map((row) => (
                                <tr key={row.id} className="hover:bg-gray-50/80 whitespace-nowrap">
                                    <td className="py-2.5 px-3">
                                        <div className="font-semibold text-gray-900">
                                            {row.employee_name || `Employee #${row.employee_id}`}
                                        </div>
                                        <div className="text-[11px] text-gray-500">
                                            {row.employee_code ? `${row.employee_code} · ` : ''}
                                            {row.company_name}
                                        </div>
                                    </td>
                                    <td className="py-2.5 px-3">
                                        <span className="inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold bg-blue-50 text-blue-700">
                                            {row.salary_type}
                                        </span>
                                    </td>
                                    <td className="py-2.5 px-3">
                                        <span className="inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-50 text-indigo-700">
                                            {row.preparation_cycle || (row.salary_type === 'Weekly' ? 'Weekly' : 'Monthly')}
                                        </span>
                                    </td>
                                    <td className="py-2.5 px-3 font-mono text-gray-700">{row.period_start_date}</td>
                                    <td className="py-2.5 px-3 font-mono text-gray-700">{row.period_end_date}</td>
                                    <td className="py-2.5 px-3 text-right text-gray-800">{Number(row.working_days || 0)}</td>
                                    <td className="py-2.5 px-3 text-right text-gray-800">{Number(row.paid_days || 0)}</td>
                                    <td className="py-2.5 px-3 text-right text-gray-800">
                                        {row.salary_type === 'Hourly' ? Number(row.total_hours || 0).toFixed(2) : '-'}
                                    </td>
                                    <td className="py-2.5 px-3 text-right font-medium text-gray-900">
                                        {fmtCurrency(row.gross_salary)}
                                    </td>
                                    <td className="py-2.5 px-3 text-right text-red-700">
                                        {fmtCurrency(row.total_deductions)}
                                    </td>
                                    <td className="py-2.5 px-3 text-right font-bold text-gray-900">
                                        {fmtCurrency(row.net_salary)}
                                    </td>
                                    <td className="py-2.5 px-3">
                                        <span
                                            className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-bold ${
                                                row.prepared_mode === 'AUTO'
                                                    ? 'bg-purple-100 text-purple-800'
                                                    : 'bg-emerald-100 text-emerald-800'
                                            }`}
                                        >
                                            {row.prepared_mode}
                                        </span>
                                    </td>
                                    <td className="py-2.5 px-3 text-gray-600">
                                        {row.prepared_at
                                            ? new Date(row.prepared_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })
                                            : '-'}
                                    </td>
                                    <td className="py-2.5 px-3">
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900">
                                            <Lock className="w-3 h-3" />
                                            {Number(row.is_locked) === 1 ? 'Locked' : 'Unlocked'}
                                        </span>
                                    </td>
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </div>
        </div>
    );
}
