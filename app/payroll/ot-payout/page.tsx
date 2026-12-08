'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { getActiveCompany } from '@/app/utils/companyHelper';
import {
  ArrowLeft,
  Clock,
  IndianRupee,
  Search,
  CheckCircle2,
  Wallet,
  History,
  X,
  Loader2,
  AlertCircle,
} from 'lucide-react';

interface EmployeeOTSummary {
  pr_employee_id: number;
  name: string;
  department: string;
  designation: string;
  totalEarnedHours: number;
  totalEarnedAmount: number;
  totalPaidAmount: number;
  unpaidBalance: number;
  unpaidMonthsCount: number;
}

interface OTLedgerMonth {
  id: number;
  pr_month: string;
  pr_earned_ot_hours: number;
  pr_earned_ot_amount: number;
  pr_paid_ot_amount: number;
  pr_payout_source: string;
  pr_payout_date: string | null;
  pr_remarks: string | null;
}

interface PayoutHistoryItem {
  id: number;
  pr_payout_month: string;
  pr_payout_amount: number;
  pr_payout_type: 'full' | 'partial';
  pr_payout_channel: 'salary_calculation' | 'standalone_page';
  pr_remarks: string | null;
  created_at: string;
}

export default function OTPayoutPage() {
  const router = useRouter();
  const [companyId, setCompanyId] = useState<number>(1);
  const [employees, setEmployees] = useState<EmployeeOTSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedMonth, setSelectedMonth] = useState<string>('');
  const [filterMode, setFilterMode] = useState<'all' | 'unpaid' | 'settled'>('all');

  // Payout modal state
  const [payoutEmp, setPayoutEmp] = useState<EmployeeOTSummary | null>(null);
  const [payoutMode, setPayoutMode] = useState<'full' | 'partial'>('full');
  const [payoutAmount, setPayoutAmount] = useState<string>('');
  const [payoutMonth, setPayoutMonth] = useState<string>(() => new Date().toISOString().slice(0, 7));
  const [payoutRemarks, setPayoutRemarks] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Details modal state
  const [detailEmp, setDetailEmp] = useState<EmployeeOTSummary | null>(null);
  const [detailMonths, setDetailMonths] = useState<OTLedgerMonth[]>([]);
  const [detailHistory, setDetailHistory] = useState<PayoutHistoryItem[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);

  const parseJsonSafe = async (res: Response) => {
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      const text = await res.text().catch(() => '');
      throw new Error(`Unexpected response (${res.status}): ${text.slice(0, 120)}`);
    }
    return res.json();
  };

  const loadEmployees = useCallback(async (cid: number, month?: string) => {
    setLoading(true);
    try {
      const monthParam = month ? `&month=${encodeURIComponent(month)}` : '';
      const res = await authenticatedFetch(`/api/payroll/ot-payout?companyId=${cid}${monthParam}`);
      const data = await parseJsonSafe(res);
      if (data.success && Array.isArray(data.employees)) {
        setEmployees(data.employees);
      }
    } catch (err) {
      console.error('Failed to load OT payout list:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const active = getActiveCompany();
    const cid = active?.id ? Number(active.id) : 1;
    setCompanyId(cid);
    loadEmployees(cid, selectedMonth);
  }, [loadEmployees, selectedMonth]);

  const openPayoutModal = (emp: EmployeeOTSummary) => {
    setPayoutEmp(emp);
    setPayoutMode('full');
    setPayoutAmount(emp.unpaidBalance.toFixed(2));
    setPayoutRemarks('');
    setFeedback(null);
  };

  const openDetailsModal = async (emp: EmployeeOTSummary) => {
    setDetailEmp(emp);
    setDetailLoading(true);
    try {
      const res = await authenticatedFetch(
        `/api/payroll/ot-payout?companyId=${companyId}&employeeId=${emp.pr_employee_id}`
      );
      const data = await parseJsonSafe(res);
      if (data.success) {
        setDetailMonths(data.months || []);
        setDetailHistory(data.history || []);
      }
    } catch (err) {
      console.error('Failed to load employee OT details:', err);
    } finally {
      setDetailLoading(false);
    }
  };

  const handlePayoutSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payoutEmp) return;
    const amt = Number(payoutAmount);
    if (isNaN(amt) || amt <= 0) {
      setFeedback({ type: 'error', message: 'Please enter a valid payout amount greater than 0.' });
      return;
    }
    if (amt > payoutEmp.unpaidBalance + 0.01) {
      setFeedback({
        type: 'error',
        message: `Amount cannot exceed unpaid balance (₹${payoutEmp.unpaidBalance.toFixed(2)}).`,
      });
      return;
    }

    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await authenticatedFetch('/api/payroll/ot-payout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'payout',
          companyId,
          employeeId: payoutEmp.pr_employee_id,
          payoutMonth,
          payoutAmount: amt,
          payoutChannel: 'standalone_page',
          remarks: payoutRemarks || undefined,
        }),
      });
      const data = await parseJsonSafe(res);
      if (!res.ok || !data.success) {
        setFeedback({ type: 'error', message: data.error || 'Failed to record OT payout.' });
      } else {
        setFeedback({
          type: 'success',
          message: `Paid ₹${Number(data.paidAmount).toFixed(2)}. Remaining balance: ₹${Number(data.remainingBalance).toFixed(2)}`,
        });
        await loadEmployees(companyId);
        setTimeout(() => {
          setPayoutEmp(null);
          setFeedback(null);
        }, 1000);
      }
    } catch (err) {
      setFeedback({ type: 'error', message: 'Network error while recording payout.' });
    } finally {
      setSubmitting(false);
    }
  };

  const filteredEmployees = useMemo(() => {
    return employees.filter((emp) => {
      const matchesSearch =
        !searchQuery ||
        emp.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        emp.department.toLowerCase().includes(searchQuery.toLowerCase()) ||
        String(emp.pr_employee_id).includes(searchQuery);

      if (!matchesSearch) return false;
      if (filterMode === 'unpaid') return emp.unpaidBalance > 0.01;
      if (filterMode === 'settled') return emp.unpaidBalance <= 0.01;
      return true;
    });
  }, [employees, searchQuery, filterMode]);

  const totals = useMemo(() => {
    return employees.reduce(
      (acc, emp) => {
        acc.earned += emp.totalEarnedAmount;
        acc.paid += emp.totalPaidAmount;
        acc.unpaid += emp.unpaidBalance;
        return acc;
      },
      { earned: 0, paid: 0, unpaid: 0 }
    );
  }, [employees]);

  return (
    <div className="min-h-screen bg-gray-50 px-2 py-3 md:px-3 md:py-4">
      <div className="w-full space-y-5">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-white p-5 rounded-2xl border border-gray-200 shadow-sm">
          <div className="flex items-center gap-3">
            <button
              onClick={() => router.back()}
              className="p-2 rounded-xl border border-gray-200 hover:bg-gray-100 text-gray-600"
              title="Back"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div>
              <h1 className="text-xl font-bold text-gray-900 flex items-center gap-2">
                <Wallet className="w-6 h-6 text-purple-600" />
                OT Accumulation & Payout Settlement
              </h1>
              <p className="text-xs text-gray-500 mt-0.5">
                Track monthly earned OT, accumulated unpaid balances (e.g. 3-month holds), and process full or partial payouts.
              </p>
            </div>
          </div>
        </div>

        {/* Summary Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-white p-5 rounded-2xl border border-gray-200 shadow-sm">
            <div className="text-xs font-medium text-gray-500 uppercase">Total Earned OT</div>
            <div className="text-2xl font-bold text-gray-900 mt-1 flex items-center gap-1">
              <IndianRupee className="w-5 h-5 text-gray-500" />
              {totals.earned.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
          </div>
          <div className="bg-white p-5 rounded-2xl border border-gray-200 shadow-sm">
            <div className="text-xs font-medium text-gray-500 uppercase">Total Paid OT</div>
            <div className="text-2xl font-bold text-emerald-600 mt-1 flex items-center gap-1">
              <IndianRupee className="w-5 h-5 text-emerald-500" />
              {totals.paid.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
          </div>
          <div className="bg-white p-5 rounded-2xl border border-purple-200 bg-purple-50/40 shadow-sm">
            <div className="text-xs font-medium text-purple-700 uppercase">Accumulated Unpaid OT</div>
            <div className="text-2xl font-bold text-purple-700 mt-1 flex items-center gap-1">
              <IndianRupee className="w-5 h-5 text-purple-600" />
              {totals.unpaid.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
          </div>
        </div>

        {/* Filters */}
        <div className="flex flex-col sm:flex-row gap-3 items-center justify-between bg-white p-4 rounded-2xl border border-gray-200 shadow-sm">
          <div className="relative w-full sm:w-80">
            <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search employee name, ID, department..."
              className="w-full pl-9 pr-3 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-purple-500"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5">
              <input
                type="month"
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(e.target.value)}
                className="px-3 py-1.5 text-xs border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-purple-500 bg-white"
                title="Filter by Month"
              />
              {selectedMonth && (
                <button
                  type="button"
                  onClick={() => setSelectedMonth('')}
                  className="px-2.5 py-1.5 text-xs font-medium rounded-xl bg-gray-100 text-gray-600 hover:bg-gray-200"
                >
                  All Months
                </button>
              )}
            </div>
            {(['all', 'unpaid', 'settled'] as const).map((mode) => (
              <button
                key={mode}
                onClick={() => setFilterMode(mode)}
                className={`px-3 py-1.5 rounded-xl text-xs font-medium capitalize transition ${
                  filterMode === mode
                    ? 'bg-purple-600 text-white'
                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}
              >
                {mode === 'all' ? 'All Employees' : mode === 'unpaid' ? 'Has Unpaid OT' : 'Settled'}
              </button>
            ))}
          </div>
        </div>

        {/* Table */}
        <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
          {loading ? (
            <div className="flex items-center justify-center py-16 text-gray-500 gap-2">
              <Loader2 className="w-5 h-5 animate-spin text-purple-600" />
              Loading OT ledger...
            </div>
          ) : filteredEmployees.length === 0 ? (
            <div className="text-center py-16 text-gray-500 text-sm">
              No employees found matching your filter.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-gray-50 text-xs uppercase text-gray-500 border-b border-gray-200">
                  <tr>
                    <th className="px-4 py-3">Employee</th>
                    <th className="px-4 py-3">Department</th>
                    <th className="px-4 py-3 text-right">Unpaid Months</th>
                    <th className="px-4 py-3 text-right">Total Earned</th>
                    <th className="px-4 py-3 text-right">Total Paid</th>
                    <th className="px-4 py-3 text-right">Unpaid Balance</th>
                    <th className="px-4 py-3 text-center">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {filteredEmployees.map((emp) => (
                    <tr key={emp.pr_employee_id} className="hover:bg-gray-50/70">
                      <td className="px-4 py-3">
                        <div className="font-medium text-gray-900">{emp.name}</div>
                        <div className="text-xs text-gray-400">ID: {emp.pr_employee_id}</div>
                      </td>
                      <td className="px-4 py-3 text-gray-600">{emp.department || '-'}</td>
                      <td className="px-4 py-3 text-right">
                        {emp.unpaidMonthsCount > 0 ? (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-800">
                            {emp.unpaidMonthsCount} mo
                          </span>
                        ) : (
                          <span className="text-gray-400">0</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-medium text-gray-800">
                        ₹{emp.totalEarnedAmount.toFixed(2)}
                      </td>
                      <td className="px-4 py-3 text-right text-emerald-600 font-medium">
                        ₹{emp.totalPaidAmount.toFixed(2)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <span
                          className={`font-bold ${
                            emp.unpaidBalance > 0.01 ? 'text-purple-700' : 'text-gray-400'
                          }`}
                        >
                          ₹{emp.unpaidBalance.toFixed(2)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-center">
                        <div className="flex items-center justify-center gap-2">
                          <button
                            onClick={() => openDetailsModal(emp)}
                            className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-gray-200 text-gray-700 hover:bg-gray-100 flex items-center gap-1"
                          >
                            <History className="w-3.5 h-3.5" />
                            History
                          </button>
                          {emp.unpaidBalance > 0.01 && (
                            <button
                              onClick={() => openPayoutModal(emp)}
                              className="px-3 py-1.5 text-xs font-medium rounded-lg bg-purple-600 text-white hover:bg-purple-700 flex items-center gap-1"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Pay OT
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Payout Modal */}
      {payoutEmp && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-gray-900">Settle OT Payment</h2>
              <button onClick={() => setPayoutEmp(null)} className="text-gray-400 hover:text-gray-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="bg-purple-50 border border-purple-100 rounded-xl p-3 text-sm">
              <div className="font-semibold text-gray-900">{payoutEmp.name}</div>
              <div className="text-purple-700 mt-0.5">
                Accumulated Unpaid Balance: <span className="font-bold">₹{payoutEmp.unpaidBalance.toFixed(2)}</span>
              </div>
            </div>

            <form onSubmit={handlePayoutSubmit} className="space-y-4">
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setPayoutMode('full');
                    setPayoutAmount(payoutEmp.unpaidBalance.toFixed(2));
                  }}
                  className={`flex-1 py-2 rounded-xl text-xs font-semibold border ${
                    payoutMode === 'full'
                      ? 'bg-purple-600 text-white border-purple-600'
                      : 'bg-white text-gray-700 border-gray-200'
                  }`}
                >
                  Full Pay
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPayoutMode('partial');
                    setPayoutAmount('');
                  }}
                  className={`flex-1 py-2 rounded-xl text-xs font-semibold border ${
                    payoutMode === 'partial'
                      ? 'bg-purple-600 text-white border-purple-600'
                      : 'bg-white text-gray-700 border-gray-200'
                  }`}
                >
                  Partial Pay
                </button>
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Payout Amount (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  max={payoutEmp.unpaidBalance}
                  value={payoutAmount}
                  onChange={(e) => setPayoutAmount(e.target.value)}
                  disabled={payoutMode === 'full'}
                  required
                  className="w-full px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-purple-500 disabled:bg-gray-100"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Payout Month</label>
                <input
                  type="month"
                  value={payoutMonth}
                  onChange={(e) => setPayoutMonth(e.target.value)}
                  required
                  className="w-full px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-purple-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Remarks (Optional)</label>
                <input
                  type="text"
                  value={payoutRemarks}
                  onChange={(e) => setPayoutRemarks(e.target.value)}
                  placeholder="e.g. 3-month OT settlement"
                  className="w-full px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-purple-500"
                />
              </div>

              {feedback && (
                <div
                  className={`p-3 rounded-xl text-xs flex items-center gap-2 ${
                    feedback.type === 'success'
                      ? 'bg-emerald-50 text-emerald-700'
                      : 'bg-red-50 text-red-700'
                  }`}
                >
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  {feedback.message}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPayoutEmp(null)}
                  className="px-4 py-2 text-xs font-medium text-gray-600 hover:bg-gray-100 rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-xs font-semibold bg-purple-600 text-white rounded-xl hover:bg-purple-700 disabled:opacity-50 flex items-center gap-1.5"
                >
                  {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Confirm Payout
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Details / History Modal */}
      {detailEmp && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-6 shadow-xl space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold text-gray-900">{detailEmp.name} — OT Ledger</h2>
                <p className="text-xs text-gray-500">Monthly earned vs. paid breakdown & payout history</p>
              </div>
              <button onClick={() => setDetailEmp(null)} className="text-gray-400 hover:text-gray-600">
                <X className="w-5 h-5" />
              </button>
            </div>

            {detailLoading ? (
              <div className="py-10 flex justify-center">
                <Loader2 className="w-6 h-6 animate-spin text-purple-600" />
              </div>
            ) : (
              <div className="space-y-5">
                <div>
                  <h3 className="text-xs font-semibold uppercase text-gray-500 mb-2">Monthly OT Breakdown</h3>
                  {detailMonths.length === 0 ? (
                    <p className="text-xs text-gray-400">No monthly OT records yet.</p>
                  ) : (
                    <table className="w-full text-xs border border-gray-200 rounded-xl overflow-hidden">
                      <thead className="bg-gray-50 text-gray-500">
                        <tr>
                          <th className="px-3 py-2 text-left">Month</th>
                          <th className="px-3 py-2 text-right">Earned</th>
                          <th className="px-3 py-2 text-right">Paid</th>
                          <th className="px-3 py-2 text-right">Remaining</th>
                          <th className="px-3 py-2 text-left">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {detailMonths.map((m) => {
                          const rem = Math.max(0, m.pr_earned_ot_amount - m.pr_paid_ot_amount);
                          return (
                            <tr key={m.id}>
                              <td className="px-3 py-2 font-medium">{m.pr_month}</td>
                              <td className="px-3 py-2 text-right">₹{m.pr_earned_ot_amount.toFixed(2)}</td>
                              <td className="px-3 py-2 text-right text-emerald-600">₹{m.pr_paid_ot_amount.toFixed(2)}</td>
                              <td className="px-3 py-2 text-right font-semibold text-purple-700">₹{rem.toFixed(2)}</td>
                              <td className="px-3 py-2 capitalize text-gray-500">{m.pr_payout_source.replace('_', ' ')}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>

                <div>
                  <h3 className="text-xs font-semibold uppercase text-gray-500 mb-2">Payout History</h3>
                  {detailHistory.length === 0 ? (
                    <p className="text-xs text-gray-400">No payouts recorded yet.</p>
                  ) : (
                    <table className="w-full text-xs border border-gray-200 rounded-xl overflow-hidden">
                      <thead className="bg-gray-50 text-gray-500">
                        <tr>
                          <th className="px-3 py-2 text-left">Payout Month</th>
                          <th className="px-3 py-2 text-right">Amount</th>
                          <th className="px-3 py-2 text-left">Type</th>
                          <th className="px-3 py-2 text-left">Channel</th>
                          <th className="px-3 py-2 text-left">Remarks</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {detailHistory.map((h) => (
                          <tr key={h.id}>
                            <td className="px-3 py-2 font-medium">{h.pr_payout_month}</td>
                            <td className="px-3 py-2 text-right font-semibold text-emerald-700">
                              ₹{Number(h.pr_payout_amount).toFixed(2)}
                            </td>
                            <td className="px-3 py-2 capitalize">{h.pr_payout_type}</td>
                            <td className="px-3 py-2 capitalize">{h.pr_payout_channel.replace('_', ' ')}</td>
                            <td className="px-3 py-2 text-gray-500">{h.pr_remarks || '-'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
