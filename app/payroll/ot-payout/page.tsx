'use client';

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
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
  Calendar,
  CalendarDays,
  Sun,
} from 'lucide-react';

interface EmployeeOTSummary {
  pr_employee_id: number;
  salaryType?: string;
  departmentId?: number | null;
  subdepartmentId?: number | null;
  name: string;
  department: string;
  designation: string;
  totalEarnedHours: number;
  totalEarnedAmount: number;
  totalPaidAmount: number;
  unpaidBalance: number;
  unpaidMonthsCount: number;
  salaryDecision?: 'full' | 'partial' | 'skip' | null;
  salaryDecisionAmount?: number | null;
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

interface MonthPickerProps {
  label: string;
  value: string; // "YYYY-MM" or ""
  onChange: (value: string) => void;
  placeholder?: string;
}

function MonthPicker({ label, value, onChange, placeholder = 'All Months' }: MonthPickerProps) {
  const [isOpen, setIsOpen] = useState(false);
  const hasValue = Boolean(value && value.includes('-'));
  const [year, month] = hasValue
    ? value.split('-').map(Number)
    : [new Date().getFullYear(), new Date().getMonth() + 1];
  const [currentYear, setCurrentYear] = useState(year);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setCurrentYear(year);
  }, [year]);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    function handleEscapeKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setIsOpen(false);
      }
    }
    document.addEventListener('keydown', handleEscapeKey);
    return () => document.removeEventListener('keydown', handleEscapeKey);
  }, [isOpen]);

  const months = [
    { name: 'Jan', value: '01' },
    { name: 'Feb', value: '02' },
    { name: 'Mar', value: '03' },
    { name: 'Apr', value: '04' },
    { name: 'May', value: '05' },
    { name: 'Jun', value: '06' },
    { name: 'Jul', value: '07' },
    { name: 'Aug', value: '08' },
    { name: 'Sep', value: '09' },
    { name: 'Oct', value: '10' },
    { name: 'Nov', value: '11' },
    { name: 'Dec', value: '12' },
  ];

  const handleMonthSelect = (mVal: string) => {
    onChange(`${currentYear}-${mVal}`);
    setIsOpen(false);
  };

  const formattedValue = hasValue
    ? new Date(year, month - 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
    : placeholder;
  const yearOptions = Array.from({ length: 21 }, (_, i) => new Date().getFullYear() - 10 + i);

  return (
    <div className="relative" ref={containerRef}>
      <div className="flex items-center gap-1.5">
        <span className="text-xs font-semibold text-gray-600">{label}</span>
        <button
          type="button"
          onClick={() => setIsOpen(!isOpen)}
          className={`h-9 min-w-[168px] flex items-center justify-between px-3.5 border rounded-xl focus:outline-none focus:ring-2 focus:ring-purple-500 transition-all text-left text-xs cursor-pointer ${
            hasValue
              ? 'bg-purple-50/70 border-purple-200 text-purple-900 hover:bg-purple-50'
              : 'bg-white border-gray-200 text-gray-600 hover:border-purple-300 hover:bg-gray-50/60'
          }`}
        >
          <span className={`font-semibold truncate ${hasValue ? 'text-purple-900' : 'text-gray-500'}`}>
            {formattedValue}
          </span>
          <Calendar className={`h-4 w-4 shrink-0 ml-2 ${hasValue ? 'text-purple-600' : 'text-gray-400'}`} />
        </button>
      </div>

      {isOpen && (
        <div className="absolute z-50 mt-2 w-72 bg-white border border-purple-100 rounded-2xl shadow-2xl p-4">
          <div className="flex items-center justify-between mb-4 border-b border-slate-100 pb-2">
            <button
              type="button"
              onClick={() => setCurrentYear((prev) => prev - 1)}
              className="p-1.5 hover:bg-slate-100 rounded-lg text-slate-600 transition-colors cursor-pointer"
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
              </svg>
            </button>

            <select
              value={currentYear}
              onChange={(e) => setCurrentYear(Number(e.target.value))}
              className="font-bold text-slate-700 bg-slate-50 border border-slate-200 py-1 px-3 rounded-lg hover:bg-slate-100 cursor-pointer focus:outline-none focus:ring-2 focus:ring-indigo-500 text-base"
            >
              {yearOptions.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => setCurrentYear((prev) => prev + 1)}
              className="p-1.5 hover:bg-slate-100 rounded-lg text-slate-600 transition-colors cursor-pointer"
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
              </svg>
            </button>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {months.map((m) => {
              const isSelected = hasValue && year === currentYear && String(month).padStart(2, '0') === m.value;
              return (
                <button
                  key={m.value}
                  type="button"
                  onClick={() => handleMonthSelect(m.value)}
                  className={`py-2 px-1.5 text-sm font-bold rounded-lg transition-all cursor-pointer ${
                    isSelected
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : 'text-slate-700 hover:bg-indigo-50 hover:text-indigo-600'
                  }`}
                >
                  {m.name}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export default function OTPayoutPage() {
  const router = useRouter();
  const [companyId, setCompanyId] = useState<number>(1);
  const [employees, setEmployees] = useState<EmployeeOTSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [fromMonth, setFromMonth] = useState<string>(() => new Date().toISOString().slice(0, 7));
  const [toMonth, setToMonth] = useState<string>(() => new Date().toISOString().slice(0, 7));
  const [departments, setDepartments] = useState<Array<{ pr_department_id: number; pr_department_name: string }>>([]);
  const [subdepartments, setSubdepartments] = useState<Array<{ pr_subcategory_id: number; pr_subcategory_name: string }>>([]);
  const [selectedDepartment, setSelectedDepartment] = useState<string>('');
  const [selectedSubdepartment, setSelectedSubdepartment] = useState<string>('');
  const [filterMode, setFilterMode] = useState<'all' | 'unpaid' | 'settled'>('all');
  const [orgOtMode, setOrgOtMode] = useState<'auto_include' | 'ask_before_salary' | 'standalone_only'>('ask_before_salary');
  const [activeTab, setActiveTab] = useState<'all' | 'monthly' | 'weekly' | 'daily' | 'hourly'>(() => {
    if (typeof window !== 'undefined') {
      const t = (new URLSearchParams(window.location.search).get('type') || '').toLowerCase();
      if (t === 'monthly' || t === 'weekly' || t === 'daily' || t === 'hourly') return t;
    }
    return 'all';
  });
  const [savingOrgMode, setSavingOrgMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [bulkPartialAmount, setBulkPartialAmount] = useState<string>('');
  const [applyingDecision, setApplyingDecision] = useState(false);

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

  const loadEmployees = useCallback(async (cid: number, from?: string, to?: string) => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ companyId: String(cid) });
      if (from) params.set('fromMonth', from);
      if (to) params.set('toMonth', to);
      const res = await authenticatedFetch(`/api/payroll/ot-payout?${params.toString()}`);
      const data = await res.json();
      if (data.success && Array.isArray(data.employees)) {
        setEmployees(data.employees);
      }
    } catch (err) {
      console.error('Failed to load OT payout list:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  const getMonthsInRange = useCallback((from?: string, to?: string): string[] => {
    if (!from && !to) return [new Date().toISOString().slice(0, 7)];
    if (from && !to) return [from];
    if (!from && to) return [to];
    if (from && to) {
      if (from > to) return [from];
      const result: string[] = [];
      let [y, m] = from.split('-').map(Number);
      const [endY, endM] = to.split('-').map(Number);
      while ((y < endY || (y === endY && m <= endM)) && result.length < 24) {
        result.push(`${y}-${String(m).padStart(2, '0')}`);
        m += 1;
        if (m > 12) {
          m = 1;
          y += 1;
        }
      }
      return result;
    }
    return [new Date().toISOString().slice(0, 7)];
  }, []);

  const syncMonthsFromOTReport = useCallback(async (cid: number, months: string[]) => {
    let syncedCount = 0;
    for (const targetMonth of months) {
      const res = await authenticatedFetch(
        `/api/payroll/ot-amount?companyId=${cid}&month=${encodeURIComponent(targetMonth)}&limit=all&ignoreSalaryPreparation=true`
      );
      const data = await res.json();
      const rows = Array.isArray(data?.employees)
        ? data.employees
        : Array.isArray(data?.data)
          ? data.data
          : [];

      for (const emp of rows) {
        const empId = Number(emp.pr_employee_id || emp.employeeId || emp.id || 0);
        if (!empId) continue;
        const otHours = Number(emp.totalOtHours ?? emp.otHours ?? 0);
        const otAmount = Number(emp.totalOtAmount ?? emp.otAmount ?? 0);

        await authenticatedFetch('/api/payroll/ot-payout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'sync_month',
            companyId: cid,
            employeeId: empId,
            month: targetMonth,
            earnedHours: otHours,
            earnedAmount: otAmount,
            remarks: `Synced from OT Report (${targetMonth})`,
          }),
        });
        syncedCount++;
      }
    }
    return syncedCount;
  }, []);

  const [showLeaveWarningModal, setShowLeaveWarningModal] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (!params.get('returnTo')) return;

    const handleClickCapture = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest('a[href]') as HTMLAnchorElement | null;
      if (anchor && !anchor.href.includes('/payroll/ot-payout')) {
        e.preventDefault();
        e.stopPropagation();
        setShowLeaveWarningModal(true);
      }
    };

    document.addEventListener('click', handleClickCapture, true);
    return () => {
      document.removeEventListener('click', handleClickCapture, true);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const active = getActiveCompany();
      const cid = active?.id ? Number(active.id) : 1;
      if (cancelled) return;
      setCompanyId(cid);
      authenticatedFetch(`/api/payroll/ot-payout/settings?companyId=${cid}`)
        .then(r => r.json())
        .then(d => {
          if (!cancelled && d?.success && d.mode) setOrgOtMode(d.mode);
        })
        .catch(() => {});
      authenticatedFetch(`/api/department?companyId=${cid}`)
        .then(r => r.json())
        .then(d => {
          if (!cancelled && d?.success && Array.isArray(d.data)) {
            setDepartments(d.data);
          }
        })
        .catch(() => {});
      setLoading(true);
      if (!cancelled) {
        await loadEmployees(cid, fromMonth, toMonth);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadEmployees, syncMonthsFromOTReport, getMonthsInRange, fromMonth, toMonth]);

  useEffect(() => {
    setSelectedSubdepartment('');
    if (!selectedDepartment) {
      setSubdepartments([]);
      return;
    }
    let cancelled = false;
    authenticatedFetch(`/api/department-subcategory?department_id=${selectedDepartment}`)
      .then(r => r.json())
      .then(d => {
        if (!cancelled && d?.success && Array.isArray(d.data)) {
          setSubdepartments(d.data);
        } else if (!cancelled) {
          setSubdepartments([]);
        }
      })
      .catch(() => {
        if (!cancelled) setSubdepartments([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedDepartment]);

  const handleSyncFromOTReport = async () => {
    const monthsToSync = getMonthsInRange(fromMonth, toMonth);
    setSyncing(true);
    setSyncMessage(null);
    try {
      const syncedCount = await syncMonthsFromOTReport(companyId, monthsToSync);
      setSyncMessage(`Synced ${syncedCount} employee-month(s) from OT Report (${monthsToSync.join(', ')}).`);
      await loadEmployees(companyId, fromMonth, toMonth);
    } catch (err) {
      console.error('Failed to sync from OT Report:', err);
      setSyncMessage('Failed to sync from OT Report.');
    } finally {
      setSyncing(false);
    }
  };

  const applySalaryDecision = async (
    items: Array<{ employeeId: number; decision: 'full' | 'partial' | 'skip'; amount: number; remarks?: string }>
  ) => {
    if (items.length === 0) return;
    const targetMonth = toMonth || fromMonth || new Date().toISOString().slice(0, 7);
    setApplyingDecision(true);
    try {
      const res = await authenticatedFetch('/api/payroll/ot-payout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'salary_decision',
          companyId,
          salaryMonth: targetMonth,
          items,
        }),
      });
      const data = await res.json();
      if (data.success) {
        setSyncMessage(`Saved salary OT decision for ${items.length} employee(s) (${targetMonth}).`);
        setSelectedIds(new Set());
        setBulkPartialAmount('');
        await loadEmployees(companyId, fromMonth, toMonth);
      }
    } catch (err) {
      console.error('Failed to save salary OT decision:', err);
    } finally {
      setApplyingDecision(false);
    }
  };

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
      const data = await res.json();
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
    const maxBalance = Number(payoutEmp.unpaidBalance.toFixed(2));
    if (amt > maxBalance) {
      setFeedback({
        type: 'error',
        message: `Amount cannot exceed accumulated unpaid balance (₹${maxBalance.toFixed(2)}).`,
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
      const data = await res.json();
      if (!res.ok || !data.success) {
        setFeedback({ type: 'error', message: data.error || 'Failed to record OT payout.' });
      } else {
        setFeedback({
          type: 'success',
          message: `Paid ₹${Number(data.paidAmount).toFixed(2)}. Remaining balance: ₹${Number(data.remainingBalance).toFixed(2)}`,
        });
        await loadEmployees(companyId, fromMonth, toMonth);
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

  const tabEmployees = useMemo(() => {
    if (activeTab === 'all') return employees;
    const target = activeTab.toUpperCase();
    return employees.filter((emp) => (emp.salaryType || 'MONTHLY').toUpperCase() === target);
  }, [employees, activeTab]);

  const tabCounts = useMemo(() => {
    const counts = { all: employees.length, monthly: 0, weekly: 0, daily: 0, hourly: 0 };
    for (const emp of employees) {
      const st = (emp.salaryType || 'MONTHLY').toUpperCase();
      if (st === 'WEEKLY') counts.weekly += 1;
      else if (st === 'DAILY') counts.daily += 1;
      else if (st === 'HOURLY') counts.hourly += 1;
      else counts.monthly += 1;
    }
    return counts;
  }, [employees]);

  const filteredEmployees = useMemo(() => {
    return tabEmployees.filter((emp) => {
      const matchesSearch =
        !searchQuery ||
        emp.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        emp.department.toLowerCase().includes(searchQuery.toLowerCase()) ||
        String(emp.pr_employee_id).includes(searchQuery);

      if (!matchesSearch) return false;
      if (selectedDepartment && String(emp.departmentId || '') !== selectedDepartment) return false;
      if (selectedSubdepartment && String(emp.subdepartmentId || '') !== selectedSubdepartment) return false;
      if (filterMode === 'unpaid') return emp.unpaidBalance > 0.01;
      if (filterMode === 'settled') return emp.unpaidBalance <= 0.01;
      return true;
    });
  }, [tabEmployees, searchQuery, selectedDepartment, selectedSubdepartment, filterMode]);

  const totals = useMemo(() => {
    return tabEmployees.reduce(
      (acc, emp) => {
        acc.earned += emp.totalEarnedAmount;
        acc.paid += emp.totalPaidAmount;
        acc.unpaid += emp.unpaidBalance;
        return acc;
      },
      { earned: 0, paid: 0, unpaid: 0 }
    );
  }, [tabEmployees]);

  return (
    <div className="min-h-screen bg-gray-50 px-2 py-3 sm:px-3 md:px-4 md:py-4">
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
                OT Payout
              </h1>
              <p className="text-xs text-gray-500 mt-0.5">
                See how much OT each employee earned, what is paid, and what is still pending.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex items-center p-1.5 bg-slate-100/95 border border-slate-200/90 rounded-2xl shadow-inner gap-1.5 overflow-x-auto">
              {([
                { id: 'all', label: 'All', Icon: Wallet, activeClass: 'bg-white text-gray-900 shadow-md border border-gray-200 ring-2 ring-gray-400/20', iconActive: 'text-gray-800', iconIdle: 'text-gray-500' },
                { id: 'monthly', label: 'Monthly', Icon: Calendar, activeClass: 'bg-white text-blue-700 shadow-md border border-blue-200/90 ring-2 ring-blue-500/20', iconActive: 'text-blue-600', iconIdle: 'text-blue-500/80' },
                { id: 'weekly', label: 'Weekly', Icon: CalendarDays, activeClass: 'bg-white text-purple-700 shadow-md border border-purple-200/90 ring-2 ring-purple-500/20', iconActive: 'text-purple-600', iconIdle: 'text-purple-500/80' },
                { id: 'daily', label: 'Daily', Icon: Sun, activeClass: 'bg-white text-emerald-700 shadow-md border border-emerald-200/90 ring-2 ring-emerald-500/20', iconActive: 'text-emerald-600', iconIdle: 'text-emerald-500/80' },
                { id: 'hourly', label: 'Hourly', Icon: Clock, activeClass: 'bg-white text-amber-700 shadow-md border border-amber-300 ring-2 ring-amber-500/20', iconActive: 'text-amber-600', iconIdle: 'text-amber-500/80' },
              ] as const).map(({ id, label, Icon, activeClass, iconActive, iconIdle }) => {
                const isActive = activeTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setActiveTab(id);
                      setSelectedIds(new Set());
                    }}
                    className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold transition-all duration-200 select-none whitespace-nowrap ${
                      isActive ? activeClass : 'text-slate-600 hover:text-slate-900 hover:bg-white/70'
                    }`}
                  >
                    <Icon className={`w-4 h-4 ${isActive ? iconActive : iconIdle}`} />
                    <span>{label}</span>
                    <span className={`px-1.5 py-0.5 text-[10px] rounded-full ${isActive ? 'bg-slate-100 text-slate-800' : 'bg-slate-200/80 text-slate-600'}`}>
                      {tabCounts[id]}
                    </span>
                  </button>
                );
              })}
            </div>
            {typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('returnTo') && (
            <button
              type="button"
              onClick={() => {
                const rt = new URLSearchParams(window.location.search).get('returnTo') || '/payroll/calculate';
                const safeRt = rt.startsWith('/payroll') ? rt : '/payroll/calculate';
                const sep = safeRt.includes('?') ? '&' : '?';
                window.location.href = `${safeRt}${sep}from=ot-payout`;
              }}
              className="px-5 py-2.5 text-sm font-bold rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 shadow-md hover:shadow-lg transition-all flex items-center gap-2 animate-pulse"
            >
              <CheckCircle2 className="w-4 h-4" />
              Done → Back to Salary Calculation
            </button>
          )}
          </div>
        </div>
        {syncMessage && (
          <div className="bg-purple-50 border border-purple-200 text-purple-800 text-xs font-medium px-4 py-2.5 rounded-xl">
            {syncMessage}
          </div>
        )}

        {/* Organization OT Payout Mode */}
        <div className="bg-white p-4 rounded-2xl border border-gray-200 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <div className="text-xs font-bold text-gray-800 uppercase tracking-wide">Salary OT Setting</div>
            <p className="text-xs text-gray-500 mt-0.5">
              Choose whether to ask before adding OT to salary, or always skip OT in salary.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {([
              { id: 'auto_include', label: 'Auto Include' },
              { id: 'ask_before_salary', label: 'Ask Every Month' },
              { id: 'standalone_only', label: 'Always Skip in Salary' },
            ] as const).map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={savingOrgMode}
                onClick={async () => {
                  setOrgOtMode(opt.id);
                  setSavingOrgMode(true);
                  try {
                    await authenticatedFetch('/api/payroll/ot-payout/settings', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ companyId, mode: opt.id }),
                    });
                  } finally {
                    setSavingOrgMode(false);
                  }
                }}
                className={`px-3.5 py-2 text-xs font-semibold rounded-xl border transition-all ${
                  orgOtMode === opt.id
                    ? 'bg-purple-600 text-white border-purple-600 shadow-sm'
                    : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Summary Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-white p-5 rounded-2xl border border-gray-200 shadow-sm">
            <div className="text-xs font-medium text-gray-500 uppercase">Total OT Earned</div>
            <div className="text-2xl font-bold text-gray-900 mt-1 flex items-center gap-1">
              <IndianRupee className="w-5 h-5 text-gray-500" />
              {totals.earned.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
          </div>
          <div className="bg-white p-5 rounded-2xl border border-gray-200 shadow-sm">
            <div className="text-xs font-medium text-gray-500 uppercase">Total OT Paid</div>
            <div className="text-2xl font-bold text-emerald-600 mt-1 flex items-center gap-1">
              <IndianRupee className="w-5 h-5 text-emerald-500" />
              {totals.paid.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
          </div>
          <div className="bg-white p-5 rounded-2xl border border-purple-200 bg-purple-50/40 shadow-sm">
            <div className="text-xs font-medium text-purple-700 uppercase">Total Pending (To Pay)</div>
            <div className="text-2xl font-bold text-purple-700 mt-1 flex items-center gap-1">
              <IndianRupee className="w-5 h-5 text-purple-600" />
              {totals.unpaid.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
          </div>
        </div>

        {/* Filters */}
        <div className="flex flex-col xl:flex-row gap-3 items-stretch xl:items-center justify-between bg-white p-4 rounded-2xl border border-gray-200 shadow-sm">
          <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2.5">
            <div className="relative w-full sm:w-72">
              <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search employee name, ID, department..."
                className="w-full pl-9 pr-3 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-purple-500"
              />
            </div>
            <select
              value={selectedDepartment}
              onChange={(e) => {
                setSelectedDepartment(e.target.value);
                setSelectedIds(new Set());
              }}
              className="px-3 py-2 text-sm border border-gray-200 rounded-xl bg-white text-gray-700 focus:outline-none focus:ring-2 focus:ring-purple-500 min-w-[170px]"
            >
              <option value="">All Departments</option>
              {departments.map((dept) => (
                <option key={dept.pr_department_id} value={String(dept.pr_department_id)}>
                  {dept.pr_department_name}
                </option>
              ))}
            </select>
            <select
              value={selectedSubdepartment}
              onChange={(e) => {
                setSelectedSubdepartment(e.target.value);
                setSelectedIds(new Set());
              }}
              disabled={!selectedDepartment || subdepartments.length === 0}
              className="px-3 py-2 text-sm border border-gray-200 rounded-xl bg-white text-gray-700 focus:outline-none focus:ring-2 focus:ring-purple-500 min-w-[175px] disabled:bg-gray-50 disabled:text-gray-400"
            >
              <option value="">All Sub-Departments</option>
              {subdepartments.map((sub) => (
                <option key={sub.pr_subcategory_id} value={String(sub.pr_subcategory_id)}>
                  {sub.pr_subcategory_name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <MonthPicker
                label="Month"
                value={fromMonth}
                onChange={(val) => {
                  setFromMonth(val);
                  setToMonth(val);
                }}
                placeholder="All Months"
              />
              <button
                type="button"
                onClick={handleSyncFromOTReport}
                disabled={syncing}
                className="px-4 py-2 text-xs font-semibold rounded-xl bg-purple-600 text-white hover:bg-purple-700 shadow-sm hover:shadow transition-all disabled:opacity-50 flex items-center gap-1.5"
              >
                {syncing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Clock className="w-4 h-4" />}
                {syncing ? 'Calculating...' : `Calculate OT (${toMonth || fromMonth || new Date().toISOString().slice(0, 7)})`}
              </button>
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
                {mode === 'all' ? 'All' : mode === 'unpaid' ? 'Pending' : 'Paid'}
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
            <div>
              {selectedIds.size > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-purple-50 border-b border-purple-200">
                  <div className="text-xs font-semibold text-purple-900">
                    {selectedIds.size} employee(s) selected for {toMonth || fromMonth || new Date().toISOString().slice(0, 7)}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      disabled={applyingDecision}
                      onClick={() => {
                        const items = filteredEmployees
                          .filter((e) => selectedIds.has(e.pr_employee_id))
                          .map((e) => ({
                            employeeId: e.pr_employee_id,
                            decision: 'full' as const,
                            amount: e.unpaidBalance,
                          }));
                        applySalaryDecision(items);
                      }}
                      className="px-3 py-1.5 text-xs font-medium rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      Apply Full
                    </button>
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder="Partial ₹"
                        value={bulkPartialAmount}
                        onChange={(e) => setBulkPartialAmount(e.target.value)}
                        className="w-24 px-2 py-1 text-xs border border-purple-300 rounded-lg bg-white"
                      />
                      <button
                        disabled={applyingDecision || !bulkPartialAmount || Number(bulkPartialAmount) <= 0}
                        onClick={() => {
                          const amt = Number(bulkPartialAmount);
                          const items = filteredEmployees
                            .filter((e) => selectedIds.has(e.pr_employee_id))
                            .map((e) => ({
                              employeeId: e.pr_employee_id,
                              decision: 'partial' as const,
                              amount: Math.min(amt, e.unpaidBalance),
                            }));
                          applySalaryDecision(items);
                        }}
                        className="px-3 py-1.5 text-xs font-medium rounded-lg bg-purple-600 text-white hover:bg-purple-700 disabled:opacity-50"
                      >
                        Apply Partial
                      </button>
                    </div>
                    <button
                      disabled={applyingDecision}
                      onClick={() => {
                        const items = filteredEmployees
                          .filter((e) => selectedIds.has(e.pr_employee_id))
                          .map((e) => ({
                            employeeId: e.pr_employee_id,
                            decision: 'skip' as const,
                            amount: 0,
                          }));
                        applySalaryDecision(items);
                      }}
                      className="px-3 py-1.5 text-xs font-medium rounded-lg bg-amber-500 text-white hover:bg-amber-600 disabled:opacity-50"
                    >
                      Skip for This Month
                    </button>
                    <button
                      onClick={() => setSelectedIds(new Set())}
                      className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-gray-300 text-gray-600 hover:bg-white"
                    >
                      Clear
                    </button>
                  </div>
                </div>
              )}
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-gray-50 text-xs uppercase text-gray-500 border-b border-gray-200">
                    <tr>
                      <th className="px-4 py-3 w-10">
                        <input
                          type="checkbox"
                          checked={
                            filteredEmployees.length > 0 &&
                            filteredEmployees.every((e) => selectedIds.has(e.pr_employee_id))
                          }
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedIds(new Set(filteredEmployees.map((emp) => emp.pr_employee_id)));
                            } else {
                              setSelectedIds(new Set());
                            }
                          }}
                          className="rounded border-gray-300 text-purple-600 focus:ring-purple-500"
                        />
                      </th>
                      <th className="px-4 py-3">Employee</th>
                      <th className="px-4 py-3">Department</th>
                      <th className="px-4 py-3 text-right">Pending Months</th>
                      <th className="px-4 py-3 text-right">Earned</th>
                      <th className="px-4 py-3 text-right">Paid</th>
                      <th className="px-4 py-3 text-right">Pending</th>
                      <th className="px-4 py-3 text-center">This Month</th>
                      <th className="px-4 py-3 text-center">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {filteredEmployees.map((emp) => (
                      <tr key={emp.pr_employee_id} className="hover:bg-gray-50/70">
                        <td className="px-4 py-3">
                          <input
                            type="checkbox"
                            checked={selectedIds.has(emp.pr_employee_id)}
                            onChange={(e) => {
                              const next = new Set(selectedIds);
                              if (e.target.checked) {
                                next.add(emp.pr_employee_id);
                              } else {
                                next.delete(emp.pr_employee_id);
                              }
                              setSelectedIds(next);
                            }}
                            className="rounded border-gray-300 text-purple-600 focus:ring-purple-500"
                          />
                        </td>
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
                        {emp.salaryDecision === 'full' ? (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-100 text-emerald-800">
                            Full (₹{Number(emp.salaryDecisionAmount || 0).toFixed(2)})
                          </span>
                        ) : emp.salaryDecision === 'partial' ? (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-purple-100 text-purple-800">
                            Partial (₹{Number(emp.salaryDecisionAmount || 0).toFixed(2)})
                          </span>
                        ) : emp.salaryDecision === 'skip' ? (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-800">
                            Skipped
                          </span>
                        ) : (
                          <span className="text-gray-400 text-xs">-</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <div className="flex items-center justify-center gap-2">
                          <button
                            type="button"
                            disabled={emp.unpaidBalance <= 0.01}
                            onClick={() => openPayoutModal(emp)}
                            className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-purple-200 text-purple-700 hover:bg-purple-50 disabled:opacity-40 flex items-center gap-1"
                            title={emp.unpaidBalance > 0.01 ? 'Settle unpaid OT directly' : 'No unpaid OT balance'}
                          >
                            <Wallet className="w-3.5 h-3.5" />
                            Settle
                          </button>
                          <button
                            onClick={() => openDetailsModal(emp)}
                            className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-gray-200 text-gray-700 hover:bg-gray-100 flex items-center gap-1"
                          >
                            <History className="w-3.5 h-3.5" />
                            History
                          </button>
                          <button
                            disabled={applyingDecision}
                            onClick={() =>
                              applySalaryDecision([
                                { employeeId: emp.pr_employee_id, decision: 'skip', amount: 0 },
                              ])
                            }
                            className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-amber-200 text-amber-700 hover:bg-amber-50 disabled:opacity-50"
                          >
                            Skip
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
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
                  max={Number(payoutEmp.unpaidBalance.toFixed(2))}
                  value={payoutAmount}
                  onChange={(e) => setPayoutAmount(e.target.value)}
                  disabled={payoutMode === 'full'}
                  required
                  className={`w-full px-3 py-2 border rounded-xl text-sm focus:outline-none focus:ring-2 disabled:bg-gray-100 ${
                    payoutAmount !== '' && !isNaN(Number(payoutAmount)) && Number(payoutAmount) > Number(payoutEmp.unpaidBalance.toFixed(2))
                      ? 'border-red-400 focus:ring-red-500 text-red-700'
                      : 'border-gray-200 focus:ring-purple-500'
                  }`}
                />
                {payoutAmount !== '' && !isNaN(Number(payoutAmount)) && Number(payoutAmount) > Number(payoutEmp.unpaidBalance.toFixed(2)) && (
                  <p className="mt-1 text-xs text-red-600">
                    Amount cannot exceed accumulated unpaid balance (₹{payoutEmp.unpaidBalance.toFixed(2)}).
                  </p>
                )}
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
                  disabled={
                    submitting ||
                    Number(payoutEmp.unpaidBalance.toFixed(2)) <= 0 ||
                    (payoutAmount !== '' && !isNaN(Number(payoutAmount)) && Number(payoutAmount) > Number(payoutEmp.unpaidBalance.toFixed(2)))
                  }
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

      {/* Leave Warning Modal */}
      {showLeaveWarningModal && (
        <div className="fixed inset-0 md:left-64 bg-black/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl p-6 shadow-2xl max-w-md w-full border border-gray-200 space-y-4 animate-in fade-in zoom-in-95 duration-200">
            <div className="flex items-start gap-3">
              <div className="p-2.5 rounded-xl bg-amber-100 text-amber-700">
                <Clock className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-gray-900">Action Required</h3>
                <p className="text-xs text-gray-500 mt-1">
                  Please click <span className="font-semibold text-emerald-700">Done → Back to Salary Calculation</span> before leaving this page so your OT changes are applied.
                </p>
              </div>
            </div>
            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setShowLeaveWarningModal(false)}
                className="px-5 py-2 text-xs font-semibold rounded-xl bg-purple-600 text-white hover:bg-purple-700 transition-colors"
              >
                OK
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Details / History Modal */}
      {detailEmp && (
        <div className="fixed inset-0 md:left-64 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-4xl w-full p-6 shadow-xl space-y-4 max-h-[85vh] overflow-y-auto">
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
              <div>
                  <div className="overflow-x-auto border border-gray-200 rounded-xl">
                    <table className="w-full text-xs">
                      <thead className="bg-gray-50 text-gray-500 border-b border-gray-200">
                        <tr>
                          <th className="px-3 py-2.5 text-left">Month</th>
                          <th className="px-3 py-2.5 text-right">OT Hours</th>
                          <th className="px-3 py-2.5 text-right">Rate/Hr</th>
                          <th className="px-3 py-2.5 text-right">Earned</th>
                          <th className="px-3 py-2.5 text-right">Paid</th>
                          <th className="px-3 py-2.5 text-right">Pending</th>
                          <th className="px-3 py-2.5 text-left">Status & Payouts</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {detailMonths.length === 0 ? (
                          <tr className="hover:bg-gray-50/70 align-top">
                            <td className="px-3 py-2.5 font-semibold text-gray-800 whitespace-nowrap">
                              {toMonth || fromMonth || new Date().toISOString().slice(0, 7)}
                            </td>
                            <td className="px-3 py-2.5 text-right text-gray-700 whitespace-nowrap">0.00h</td>
                            <td className="px-3 py-2.5 text-right text-gray-600 whitespace-nowrap">-</td>
                            <td className="px-3 py-2.5 text-right font-medium text-gray-800 whitespace-nowrap">₹0.00</td>
                            <td className="px-3 py-2.5 text-right font-medium text-emerald-600 whitespace-nowrap">₹0.00</td>
                            <td className="px-3 py-2.5 text-right font-bold text-purple-700 whitespace-nowrap">₹0.00</td>
                            <td className="px-3 py-2.5 text-gray-500">-</td>
                          </tr>
                        ) : (
                          detailMonths.map((m) => {
                          const hrs = Number(m.pr_earned_ot_hours || 0);
                          const earned = Number(m.pr_earned_ot_amount || 0);
                          const paid = Number(m.pr_paid_ot_amount || 0);
                          const rem = Math.max(0, earned - paid);
                          const ratePerHrRaw = hrs > 0 ? earned / hrs : 0;
                          const ratePerHr = Math.abs(ratePerHrRaw - Math.round(ratePerHrRaw)) < 0.5 ? Math.round(ratePerHrRaw) : ratePerHrRaw;
                          const monthPayouts = detailHistory.filter((h) => h.pr_payout_month === m.pr_month);
                          return (
                            <tr key={m.id} className="hover:bg-gray-50/70 align-top">
                              <td className="px-3 py-2.5 font-semibold text-gray-800 whitespace-nowrap">{m.pr_month}</td>
                              <td className="px-3 py-2.5 text-right text-gray-700 whitespace-nowrap">
                                {(() => {
                                  const totalMins = Math.round(hrs * 60);
                                  const h = Math.floor(totalMins / 60);
                                  const m = totalMins % 60;
                                  return `${h}h ${m}m`;
                                })()}
                              </td>
                              <td className="px-3 py-2.5 text-right text-gray-600 whitespace-nowrap">
                                {ratePerHr > 0 ? `₹${ratePerHr.toFixed(2)}` : '-'}
                              </td>
                              <td className="px-3 py-2.5 text-right font-medium text-gray-800 whitespace-nowrap">₹{earned.toFixed(2)}</td>
                              <td className="px-3 py-2.5 text-right font-medium text-emerald-600 whitespace-nowrap">₹{paid.toFixed(2)}</td>
                              <td className="px-3 py-2.5 text-right font-bold text-purple-700 whitespace-nowrap">₹{rem.toFixed(2)}</td>
                              <td className="px-3 py-2.5">
                                <div className="capitalize text-gray-600 font-medium">{m.pr_payout_source.replace('_', ' ')}</div>
                                {monthPayouts.length > 0 && (
                                  <div className="mt-1 space-y-0.5">
                                    {monthPayouts.map((h) => (
                                      <div key={h.id} className="text-[11px] text-emerald-700">
                                        • ₹{Number(h.pr_payout_amount).toFixed(2)} ({h.pr_payout_type}, {h.pr_payout_channel.replace('_', ' ')})
                                        {h.pr_remarks ? ` — ${h.pr_remarks}` : ''}
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })
                        )}
                      </tbody>
                    </table>
                  </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
