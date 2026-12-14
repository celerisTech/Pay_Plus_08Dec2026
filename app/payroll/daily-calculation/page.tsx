'use client';

import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { fetchWithCache } from '@/lib/apiCache';
import { getActiveCompanyId, resolveActiveCompany } from '@/app/utils/companyHelper';
import SalaryPreparationBanner, { PreparationStatusState } from '@/components/SalaryPreparationBanner';
import { usePayrollCalcToggles } from '@/lib/hooks/usePayrollCalcToggles';
import { useModal } from '@/components/ModalProvider';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { validateCalendarDateRange } from '@/lib/utils/dateValidation';
import { getEmployeeDisplayName } from '@/lib/utils/employeeFilter';
import PeriodCycleSelector, { PrepCycleMode } from '@/components/PeriodCycleSelector';
import { maybePromptPrepareAndLockAfterSave } from '@/lib/utils/promptSalaryPrepare';
import {
    generateSundaySaturdayWeeks,
    resolveDefaultWeekNumber,
    resolveMonthWeekForRange,
    getMonthDateBounds,
    parseYearMonthFromYMD,
} from '@/lib/utils/weeklyPeriod';
import {
    Calendar,
    Search,
    CheckCircle,
    AlertCircle,
    RotateCcw,
    DollarSign,
    Clock,
    UserCheck,
    Save,
    Users
} from 'lucide-react';
import { formatHoursToHM, calculateOvertime, OT_NOT_ASSIGNED_MESSAGE } from '@/lib/payroll-calculator';
import NetSalaryFormulaStrip from '@/components/NetSalaryFormulaStrip';

const PAGE_SIZE = 50;
const BULK_BATCH_SIZE = 250;

interface CalculationEmployee {
    id: number;
    pr_employee_id: number;
    pr_employee_code: string;
    pr_first_name: string;
    pr_middle_name?: string;
    pr_last_name: string;
    pr_company_id: number | string;
    pr_department_name?: string;
    pr_designation_name?: string;
    pr_subcategory_name?: string;
    pr_department_id?: number | string;
    pr_designation_id?: number | string;
    pr_salary_type?: string;
    pr_daily_rate?: number;
    pr_salary_structure_id?: number;
    pr_ot_applicable?: string | null;
    pr_ot_rate_per_hour?: number | string | null;
}

interface Company {
    pr_company_id: number | string;
    pr_company_name: string;
    pr_company_code: string;
    pr_daily_prep_cycle?: string;
    pr_hourly_prep_cycle?: string;
}

interface Department {
    pr_department_id: number;
    pr_department_name: string;
}

interface SubDepartment {
    pr_subcategory_id: number;
    pr_subcategory_name: string;
}

interface Designation {
    pr_designation_id: number;
    pr_designation_name: string;
}

export default function DailyPayrollCalculatePage() {
    const router = useRouter();
    const searchParams = useSearchParams();
    const { showAlert, showConfirm } = useModal();
    const { hasPermission } = usePermissions();

    const initialEmpId = searchParams?.get('employeeId') || '';
    const initialFromParam = searchParams?.get('fromDate') || '';
    const initialToParam = searchParams?.get('toDate') || '';
    const nowDate = new Date();
    const initialMatchedWeek = resolveMonthWeekForRange(initialFromParam, initialToParam);
    const initialMonthYM = parseYearMonthFromYMD(initialFromParam);
    const defaultYear = initialMatchedWeek?.year ?? initialMonthYM?.year ?? nowDate.getFullYear();
    const defaultMonth = initialMatchedWeek?.month ?? initialMonthYM?.month ?? (nowDate.getMonth() + 1);
    const defaultWeekNum =
        initialMatchedWeek?.weekNumber ??
        resolveDefaultWeekNumber(generateSundaySaturdayWeeks(defaultYear, defaultMonth));

    // Period selection state (driven by company Daily Prep Cycle: Monthly vs Weekly)
    const [selectedYear, setSelectedYear] = useState<number>(defaultYear);
    const [selectedMonth, setSelectedMonth] = useState<number>(defaultMonth);
    const [selectedWeekNumber, setSelectedWeekNumber] = useState<number>(defaultWeekNum);
    const [companiesLoaded, setCompaniesLoaded] = useState<boolean>(false);

    // Filter controls
    const [companies, setCompanies] = useState<Company[]>([]);
    const [selectedCompany, setSelectedCompany] = useState<string>(() => getActiveCompanyId());
    const [departments, setDepartments] = useState<Department[]>([]);
    const [selectedDepartment, setSelectedDepartment] = useState<string>('');
    const [subdepartments, setSubdepartments] = useState<SubDepartment[]>([]);
    const [selectedSubdepartment, setSelectedSubdepartment] = useState<string>('');
    const [designations, setDesignations] = useState<Designation[]>([]);
    const [selectedDesignation, setSelectedDesignation] = useState<string>('');

    // Employee List, Search & Pagination
    const [allEmployees, setAllEmployees] = useState<CalculationEmployee[]>([]);
    const [selectedEmployeeIds, setSelectedEmployeeIds] = useState<string[]>(initialEmpId ? [initialEmpId] : []);
    const [employeeSearch, setEmployeeSearch] = useState<string>('');
    const [debouncedSearch, setDebouncedSearch] = useState<string>('');
    const [currentPage, setCurrentPage] = useState<number>(1);
    const [totalEmployees, setTotalEmployees] = useState<number>(0);
    const [totalPages, setTotalPages] = useState<number>(1);
    const [selectingAll, setSelectingAll] = useState<boolean>(false);
    const [bulkProgress, setBulkProgress] = useState<{ completed: number; total: number } | null>(null);
    const employeeCacheRef = useRef<Map<string, CalculationEmployee>>(new Map());
    const empFetchSeqRef = useRef<number>(0);
    const [employeeCacheVersion, setEmployeeCacheVersion] = useState<number>(0);

    // Wage & Option toggles
    const {
        includeOT,
        includeAdvanceGiven,
        includeAdvanceDeduction,
        setIncludeOT,
        setIncludeAdvanceGiven,
        setIncludeAdvanceDeduction,
    } = usePayrollCalcToggles(selectedCompany, 'daily');

    // Calculation states
    const [loading, setLoading] = useState(false);
    const [calculating, setCalculating] = useState(false);
    const [saving, setSaving] = useState(false);
    const [payrollData, setPayrollData] = useState<any | null>(null);
    const [accumulatedUnpaidOt, setAccumulatedUnpaidOt] = useState<number>(0);
    const [otPayoutChoice, setOtPayoutChoice] = useState<'full' | 'partial' | 'skip'>('full');
    const [partialOtInput, setPartialOtInput] = useState<string>('');
    const [otPayoutMode, setOtPayoutMode] = useState<'auto_include' | 'ask_before_salary' | 'standalone_only'>('ask_before_salary');
    const [showOtPromptModal, setShowOtPromptModal] = useState(false);
    const [otPromptHandledMonth, setOtPromptHandledMonth] = useState<string>('');
    const otReturnSkipMonthRef = useRef<string | null>(null);
    const [prepStatus, setPrepStatus] = useState<PreparationStatusState | null>(null);
    const isSalaryPrepDateToday = Boolean(
        prepStatus && !prepStatus.loading && prepStatus.isScheduleEnabled && prepStatus.isDueToday
    );

    useEffect(() => {
        if (!selectedCompany) return;
        const monthKey = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
        const hasFromParam = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('from') === 'ot-payout';
        if (hasFromParam && otReturnSkipMonthRef.current === null) {
            otReturnSkipMonthRef.current = monthKey;
        }
        const skipPopupForReturn = hasFromParam && otReturnSkipMonthRef.current === monthKey;
        let cancelled = false;
        authenticatedFetch(`/api/payroll/ot-payout/settings?companyId=${selectedCompany}`)
            .then(r => r.json())
            .then(d => {
                if (cancelled || !d?.success || !d.mode) return;
                setOtPayoutMode(d.mode);
                if (d.mode === 'auto_include') {
                    setIncludeOT(true);
                    setShowOtPromptModal(false);
                } else if (d.mode === 'standalone_only') {
                    setIncludeOT(false);
                    setOtPayoutChoice('skip');
                    const savedChoice = typeof window !== 'undefined'
                        ? sessionStorage.getItem(`otPromptHandled_${selectedCompany}_daily_${monthKey}`)
                        : null;
                    if (!savedChoice && otPromptHandledMonth !== monthKey && !skipPopupForReturn) {
                        setShowOtPromptModal(isSalaryPrepDateToday);
                    } else if (savedChoice || skipPopupForReturn) {
                        setOtPromptHandledMonth(monthKey);
                        setShowOtPromptModal(false);
                    }
                } else if (d.mode === 'ask_before_salary') {
                    const savedChoice = typeof window !== 'undefined'
                        ? sessionStorage.getItem(`otPromptHandled_${selectedCompany}_daily_${monthKey}`)
                        : null;
                    if (savedChoice === 'yes') {
                        setIncludeOT(true);
                        setOtPromptHandledMonth(monthKey);
                        setShowOtPromptModal(false);
                    } else if (savedChoice === 'no') {
                        setIncludeOT(false);
                        setOtPayoutChoice('skip');
                        setOtPromptHandledMonth(monthKey);
                        setShowOtPromptModal(false);
                    } else if (otPromptHandledMonth !== monthKey && !skipPopupForReturn) {
                        setShowOtPromptModal(isSalaryPrepDateToday);
                    } else if (skipPopupForReturn) {
                        setOtPromptHandledMonth(monthKey);
                        setShowOtPromptModal(false);
                    }
                }
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [selectedCompany, selectedYear, selectedMonth, otPromptHandledMonth, setIncludeOT, isSalaryPrepDateToday]);

    useEffect(() => {
        const empId = payrollData?.employeeId || (selectedEmployeeIds.length === 1 ? Number(selectedEmployeeIds[0]) : 0);
        if (!empId || !selectedCompany) {
            setAccumulatedUnpaidOt(0);
            return;
        }
        const monthStr = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
        let cancelled = false;
        (async () => {
            try {
                const res = await authenticatedFetch(
                    `/api/payroll/ot-payout?companyId=${selectedCompany}&employeeId=${empId}&month=${monthStr}`
                );
                const data = await res.json();
                if (!cancelled && data.success) {
                    setAccumulatedUnpaidOt(Number(data.unpaidBalance || 0));
                    if (data.salaryDecision === 'skip') {
                        setOtPayoutChoice('skip');
                    } else if (data.salaryDecision === 'partial') {
                        setOtPayoutChoice('partial');
                        setPartialOtInput(String(data.salaryDecisionAmount ?? 0));
                    } else if (data.salaryDecision === 'full') {
                        setOtPayoutChoice('full');
                    }
                }
            } catch {
                // ignore
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [payrollData?.employeeId, selectedEmployeeIds, selectedCompany, selectedYear, selectedMonth]);
    const isPeriodLocked = Boolean(prepStatus?.isPrepared);
    const lockedEmployeeIdSet = useMemo(() => {
        const set = new Set<number>();
        for (const row of prepStatus?.snapshotRows || []) {
            if (row.isLocked) set.add(Number(row.employeeId));
        }
        return set;
    }, [prepStatus]);

    useEffect(() => {
        if (!isPeriodLocked) return;
        if (selectedEmployeeIds.length === 1 && prepStatus?.isExactMatch) {
            const empId = Number(selectedEmployeeIds[0]);
            const match = (prepStatus?.snapshotRows || []).find((r) => Number(r.employeeId) === empId);
            setPayrollData(match?.payroll || null);
        } else {
            setPayrollData(null);
        }
    }, [isPeriodLocked, prepStatus, selectedEmployeeIds]);

    const selectedIdSet = useMemo(() => new Set(selectedEmployeeIds), [selectedEmployeeIds]);

    // Debounce employee search to avoid querying on every keystroke
    useEffect(() => {
        const delay = employeeSearch.trim() === '' ? 0 : 250;
        const timer = setTimeout(() => {
            setDebouncedSearch(employeeSearch.trim());
            setCurrentPage(1);
        }, delay);
        return () => clearTimeout(timer);
    }, [employeeSearch]);

    // Initial data fetch
    useEffect(() => {
        fetchCompanies();
        fetchDepartments();
        fetchDesignations();
    }, []);

    // Fetch subdepartments when department changes
    useEffect(() => {
        if (selectedDepartment && selectedDepartment !== 'UNASSIGNED') {
            fetchWithCache(`/api/department-subcategory?department_id=${selectedDepartment}`)
                .then(data => {
                    if (data?.success) setSubdepartments(data.data || []);
                    else setSubdepartments([]);
                })
                .catch(() => setSubdepartments([]));
        } else {
            setSubdepartments([]);
        }
        setSelectedSubdepartment('');
    }, [selectedDepartment]);

    useEffect(() => {
        fetchEmployees();
    }, [selectedCompany, selectedDepartment, selectedSubdepartment, selectedDesignation, debouncedSearch, currentPage]);

    // Ensure deep-linked employee details are cached even when not on page 1
    useEffect(() => {
        if (!selectedCompany || !initialEmpId || employeeCacheRef.current.has(String(initialEmpId))) return;
        authenticatedFetch(`/api/salary?companyId=${encodeURIComponent(selectedCompany)}&lookupEmployeeId=${encodeURIComponent(initialEmpId)}&lite=true&limit=1`)
            .then(r => r.json())
            .then(data => {
                if (data?.success && Array.isArray(data.data) && data.data.length > 0) {
                    employeeCacheRef.current.set(String(data.data[0].id), data.data[0]);
                    setEmployeeCacheVersion(v => v + 1);
                }
            })
            .catch(() => {});
    }, [selectedCompany, initialEmpId]);

    const fetchCompanies = async () => {
        try {
            const data = await fetchWithCache('/api/company?lite=true', true);
            if (data?.success) {
                const list = data.data || [];
                setCompanies(list);
                if (list.length > 0) {
                    const resolved = resolveActiveCompany(list);
                    const hasCurrent = selectedCompany && list.some((c: any) => String(c.pr_company_id) === String(selectedCompany));
                    if (!hasCurrent) {
                        setSelectedCompany(String(resolved?.pr_company_id || list[0].pr_company_id));
                    }
                }
            }
        } catch (e) {
            console.error('Failed to fetch companies:', e);
        } finally {
            setCompaniesLoaded(true);
        }
    };

    const activeCompanyObj = useMemo(
        () => companies.find(c => String(c.pr_company_id) === String(selectedCompany)) || null,
        [companies, selectedCompany]
    );
    const prepCycle: PrepCycleMode = activeCompanyObj?.pr_daily_prep_cycle === 'Weekly' ? 'Weekly' : 'Monthly';
    const weekOptions = useMemo(
        () => (prepCycle === 'Weekly' ? generateSundaySaturdayWeeks(selectedYear, selectedMonth) : []),
        [prepCycle, selectedYear, selectedMonth]
    );
    const activeWeek = useMemo(
        () => weekOptions.find(w => w.weekNumber === selectedWeekNumber) || weekOptions[0] || null,
        [weekOptions, selectedWeekNumber]
    );
    const monthBounds = useMemo(
        () => getMonthDateBounds(selectedYear, selectedMonth),
        [selectedYear, selectedMonth]
    );
    const fromDate = !companiesLoaded ? '' : (prepCycle === 'Weekly' ? (activeWeek?.fromDate || '') : monthBounds.fromDate);
    const toDate = !companiesLoaded ? '' : (prepCycle === 'Weekly' ? (activeWeek?.toDate || '') : monthBounds.toDate);

    const fetchDepartments = async () => {
        try {
            const data = await fetchWithCache('/api/department');
            if (data?.success) setDepartments(data.data || []);
        } catch (e) {
            console.error('Failed to fetch departments:', e);
        }
    };

    const fetchDesignations = async () => {
        try {
            const data = await fetchWithCache('/api/designation');
            if (data?.success) setDesignations(data.data || []);
        } catch (e) {
            console.error('Failed to fetch designations:', e);
        }
    };

    const buildSalaryQueryParams = (extra?: Record<string, string | number>) => {
        const params = new URLSearchParams();
        if (selectedCompany) params.set('companyId', selectedCompany);
        params.set('salaryType', 'Daily');
        params.set('requireRate', 'true');
        params.set('lite', 'true');
        if (selectedDepartment) params.set('departmentId', selectedDepartment);
        if (selectedSubdepartment) params.set('subcategoryId', selectedSubdepartment);
        if (selectedDesignation) params.set('designationId', selectedDesignation);
        if (debouncedSearch) params.set('search', debouncedSearch);
        if (extra) {
            Object.entries(extra).forEach(([k, v]) => params.set(k, String(v)));
        }
        return params.toString();
    };

    const fetchEmployees = async () => {
        if (!selectedCompany) return;
        const seq = ++empFetchSeqRef.current;
        try {
            setLoading(true);
            const qs = buildSalaryQueryParams({ page: currentPage, limit: PAGE_SIZE });
            const res = await authenticatedFetch(`/api/salary?${qs}`);
            const data = await res.json();
            if (seq !== empFetchSeqRef.current) return;
            if (data.success) {
                const rows: CalculationEmployee[] = data.data || [];
                rows.forEach(emp => employeeCacheRef.current.set(String(emp.id), emp));
                setAllEmployees(rows);
                setTotalEmployees(Number(data.total ?? rows.length));
                setTotalPages(Math.max(1, Number(data.totalPages ?? 1)));
                setEmployeeCacheVersion(v => v + 1);
            }
        } catch (e) {
            console.error('Failed to fetch employees:', e);
        } finally {
            if (seq === empFetchSeqRef.current) {
                setLoading(false);
            }
        }
    };

    const dailyEmployees = allEmployees;
    const filteredEmployees = allEmployees;

    const selectedEmployee = selectedEmployeeIds.length === 1
        ? (allEmployees.find(e => String(e.id) === String(selectedEmployeeIds[0])) || employeeCacheRef.current.get(String(selectedEmployeeIds[0])))
        : undefined;
    void employeeCacheVersion;

    const allFilteredSelected =
        totalEmployees > 0 &&
        filteredEmployees.length > 0 &&
        selectedEmployeeIds.length >= totalEmployees &&
        filteredEmployees.every(e => selectedIdSet.has(String(e.id)));

    const handleEmployeeClick = (emp: CalculationEmployee) => {
        const idStr = String(emp.id);
        employeeCacheRef.current.set(idStr, emp);
        setSelectedEmployeeIds(prev =>
            prev.includes(idStr) ? prev.filter(x => x !== idStr) : [...prev, idStr]
        );
        setPayrollData(null);
    };

    const toggleAllEmployees = async () => {
        if (allFilteredSelected) {
            setSelectedEmployeeIds([]);
            setPayrollData(null);
            return;
        }
        if (totalEmployees <= filteredEmployees.length && currentPage === 1) {
            setSelectedEmployeeIds(filteredEmployees.map(e => String(e.id)));
            setPayrollData(null);
            return;
        }
        try {
            setSelectingAll(true);
            const qs = buildSalaryQueryParams({ idsOnly: 'true' });
            const res = await authenticatedFetch(`/api/salary?${qs}`);
            const data = await res.json();
            if (data?.success && Array.isArray(data.data)) {
                setSelectedEmployeeIds(data.data.map((id: any) => String(id)));
            }
        } catch (e) {
            console.error('Failed to select all employees:', e);
        } finally {
            setSelectingAll(false);
            setPayrollData(null);
        }
    };

    const scrollToTop = () => {
        if (typeof window !== 'undefined') {
            const mainEl = document.getElementById('main-content');
            if (mainEl) {
                mainEl.scrollTo({ top: 0, behavior: 'smooth' });
                mainEl.scrollTop = 0;
            }
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }
    };

    // Single Calculate
    const handleCalculate = async () => {
        if (isPeriodLocked) return;
        const dateCheck = validateCalendarDateRange(fromDate, toDate, 'From Date (Start Date)', 'To Date (End Date)');
        if (!dateCheck.valid) {
            showAlert(dateCheck.message!, 'warning');
            return;
        }

        if (selectedEmployeeIds.length === 0) {
            showAlert('Please select an employee to calculate daily wages', 'warning');
            return;
        }

        scrollToTop();
        const empId = selectedEmployeeIds[0];
        setCalculating(true);
        try {
            const res = await authenticatedFetch('/api/payroll/daily', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    employeeId: parseInt(empId),
                    fromDate,
                    toDate,
                    includeOT,
                    includeAdvanceGiven,
                    includeAdvanceDeduction,
                    save: false
                })
            });
            const data = await res.json();
            if (data.success && data.data) {
                setPayrollData(data.data);
                showAlert('Daily payroll calculated successfully', 'success');
                setTimeout(() => {
                    scrollToTop();
                }, 50);
            } else {
                showAlert(data.message || 'Failed to calculate daily payroll', 'error');
                setPayrollData(null);
            }
        } catch (err: any) {
            console.error('Calculation failed:', err);
            showAlert(`Calculation error: ${err.message}`, 'error');
            setPayrollData(null);
        } finally {
            setCalculating(false);
        }
    };

    // Single Save
    const handleSave = async () => {
        if (isPeriodLocked) return;
        if (!payrollData || selectedEmployeeIds.length === 0) return;
        const confirmed = await showConfirm(`Are you sure you want to save the daily payroll for ${getEmployeeDisplayName(selectedEmployee)}?`);
        if (!confirmed) return;

        setSaving(true);
        const effectiveIncludeOT = includeOT && otPayoutChoice !== 'skip';
        const rawOtAmt = Number(payrollData.otAmount || 0);
        const effectiveApprovedOt = !effectiveIncludeOT
            ? 0
            : otPayoutChoice === 'partial'
                ? Math.max(0, Number(partialOtInput || 0))
                : rawOtAmt;
        try {
            const res = await authenticatedFetch('/api/payroll/daily', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    employeeId: parseInt(selectedEmployeeIds[0]),
                    fromDate,
                    toDate,
                    includeOT: effectiveIncludeOT,
                    includeAdvanceGiven,
                    includeAdvanceDeduction,
                    approvedOtAmount: effectiveApprovedOt,
                    approvedOtHours: effectiveApprovedOt > 0 ? (payrollData.otEligibleHours || payrollData.otHours || 0) : 0,
                    save: true
                })
            });
            const data = await res.json();
            if (data.success) {
                const yearVal = new Date(fromDate).getFullYear();
                const monthVal = new Date(fromDate).getMonth() + 1;
                const slipUrl = `/consolidated_salary_slip?month=${monthVal}&year=${yearVal}&type=DAILY&daily=${encodeURIComponent(fromDate)}`;
                const prepOutcome = await maybePromptPrepareAndLockAfterSave({
                    prepStatus,
                    companyId: selectedCompany,
                    salaryType: 'Daily',
                    periodStart: fromDate,
                    periodEnd: toDate,
                    calcToggles: { includeOT, includeAdvanceGiven, includeAdvanceDeduction },
                    showConfirm,
                    showAlert,
                });
                if (prepOutcome.prompted) {
                    router.push(slipUrl);
                } else {
                    showAlert('Daily payroll record saved successfully! Redirecting to consolidated slips...', 'success');
                    setTimeout(() => {
                        router.push(slipUrl);
                    }, 800);
                }
            } else {
                showAlert(data.message || 'Failed to save daily payroll', 'error');
            }
        } catch (err: any) {
            showAlert(`Save error: ${err.message}`, 'error');
        } finally {
            setSaving(false);
        }
    };

    // Bulk Calculate & Save
    const handleBulkCalculate = async () => {
        if (isPeriodLocked) return;
        const dateCheck = validateCalendarDateRange(fromDate, toDate, 'From Date (Start Date)', 'To Date (End Date)');
        if (!dateCheck.valid) {
            showAlert(dateCheck.message!, 'warning');
            return;
        }

        if (selectedEmployeeIds.length === 0) {
            showAlert('Please select at least 1 employee for bulk calculation', 'warning');
            return;
        }

        const confirmed = await showConfirm(
            `Are you sure you want to bulk calculate and save daily payroll for ${selectedEmployeeIds.length} employee(s) from ${fromDate} to ${toDate}?`
        );
        if (!confirmed) return;

        setCalculating(true);
        setBulkProgress({ completed: 0, total: selectedEmployeeIds.length });
        let successCount = 0;
        let failCount = 0;
        let completedCount = 0;

        for (let i = 0; i < selectedEmployeeIds.length; i += BULK_BATCH_SIZE) {
            const batchIds = selectedEmployeeIds.slice(i, i + BULK_BATCH_SIZE);
            try {
                const res = await authenticatedFetch('/api/payroll/daily/bulk', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        employeeIds: batchIds.map(id => parseInt(id, 10)).filter(id => !isNaN(id)),
                        fromDate,
                        toDate,
                        includeOT,
                        includeAdvanceGiven,
                        includeAdvanceDeduction,
                        save: true,
                        includeData: false
                    })
                });
                const data = await res.json();
                if (data?.success && data.data) {
                    successCount += Number(data.data.processed || 0);
                    failCount += Number(data.data.failed || 0);
                } else {
                    failCount += batchIds.length;
                }
            } catch (err) {
                failCount += batchIds.length;
            }
            completedCount += batchIds.length;
            setBulkProgress({ completed: Math.min(completedCount, selectedEmployeeIds.length), total: selectedEmployeeIds.length });
        }

        setCalculating(false);
        setBulkProgress(null);
        if (successCount > 0) {
            const yearVal = new Date(fromDate).getFullYear();
            const monthVal = new Date(fromDate).getMonth() + 1;
            const slipUrl = `/consolidated_salary_slip?month=${monthVal}&year=${yearVal}&type=DAILY&daily=${encodeURIComponent(fromDate)}`;
            const prepOutcome = await maybePromptPrepareAndLockAfterSave({
                prepStatus,
                companyId: selectedCompany,
                salaryType: 'Daily',
                periodStart: fromDate,
                periodEnd: toDate,
                calcToggles: { includeOT, includeAdvanceGiven, includeAdvanceDeduction },
                showConfirm,
                showAlert,
            });
            if (prepOutcome.prompted) {
                router.push(slipUrl);
            } else if (failCount === 0) {
                showAlert(`Successfully processed and saved daily wages for all ${successCount} employee(s)! Redirecting to consolidated slips...`, 'success');
                setTimeout(() => {
                    router.push(slipUrl);
                }, 800);
            } else {
                showAlert(`Bulk calculation completed: ${successCount} succeeded, ${failCount} failed. Redirecting to consolidated slips...`, 'info');
                setTimeout(() => {
                    router.push(slipUrl);
                }, 1000);
            }
        } else {
            showAlert(`Bulk calculation failed. No records were updated.`, 'error');
        }
    };

    const canViewDaily = hasPermission("CALCULATE_DAILY", "view") || hasPermission("CALCULATE_PAYROLL", "view") || hasPermission("PAYROLL", "view");
    const canCreateDaily = hasPermission("CALCULATE_DAILY", "create") || hasPermission("CALCULATE_PAYROLL", "create") || hasPermission("PAYROLL", "create");

    if (!canViewDaily) {
        return (
            <div className="p-8 flex items-center justify-center min-h-[60vh]">
                <div className="bg-white border border-gray-200 rounded-xl p-6 text-center max-w-md w-full shadow-sm">
                    <h2 className="text-lg font-bold text-gray-900 mb-1">Access Denied</h2>
                    <p className="text-sm text-gray-600">You do not have permission to view Daily Payroll Calculation.</p>
                </div>
            </div>
        );
    }

    return (
        <div className="p-4 sm:p-6 bg-gray-50 min-h-screen">
            <div className="w-full max-w-[1680px] mx-auto">
                {/* Section Header */}
                <div className="flex items-center justify-between mb-6">
                    <h1 className="text-2xl font-semibold text-gray-800">Daily Payroll Calculation</h1>
                    {dailyEmployees.length === 0 && allEmployees.length > 0 && (
                        <span className="text-xs font-semibold px-3 py-1 bg-amber-50 text-amber-800 border border-amber-200 rounded-full">
                            Tip: Assign Salary Type &ldquo;DAILY&rdquo; to employees under Master &rarr; Employee
                        </span>
                    )}
                </div>

                <SalaryPreparationBanner
                    companyId={selectedCompany}
                    salaryType="Daily"
                    periodStart={fromDate}
                    periodEnd={toDate}
                    periodLabel={
                        prepCycle === 'Weekly' && activeWeek
                            ? activeWeek.label
                            : (fromDate && toDate ? `${fromDate} to ${toDate}` : '')
                    }
                    onStatusChange={setPrepStatus}
                    onSelectScheduledPeriod={(start, end) => {
                        if (prepCycle === 'Weekly') {
                            const matched = resolveMonthWeekForRange(start, end, selectedYear, selectedMonth);
                            if (matched) {
                                setSelectedYear(matched.year);
                                setSelectedMonth(matched.month);
                                setSelectedWeekNumber(matched.weekNumber);
                                setPayrollData(null);
                            }
                        } else {
                            const ym = parseYearMonthFromYMD(start);
                            if (ym) {
                                setSelectedYear(ym.year);
                                setSelectedMonth(ym.month);
                                setPayrollData(null);
                            }
                        }
                    }}
                />

                {/* 2-Column Responsive Layout */}
                <div className="flex flex-col xl:flex-row gap-6 items-start w-full">
                    {/* Left Column: Select Period & Calculate */}
                    <div className="w-full xl:w-1/3 flex flex-col gap-6">
                        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
                            <h2 className="text-lg font-semibold text-gray-800 mb-4">Select Period &amp; Calculate</h2>

                            <div className="flex flex-col gap-4">
                                {/* Selected Employee Info Card */}
                                {selectedEmployeeIds.length > 0 && (
                                    <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg flex items-center justify-between">
                                        <div className="flex-1">
                                            <div className="text-xs text-emerald-800 font-medium mb-0.5">
                                                {selectedEmployeeIds.length === 1 ? 'Selected Employee' : 'Selected Employees'}
                                            </div>
                                            <div className="font-semibold text-gray-900 text-sm">
                                                {selectedEmployeeIds.length === 1 && selectedEmployee ? (
                                                    <>
                                                        {selectedEmployee.pr_employee_id || selectedEmployee.id} - {[selectedEmployee.pr_first_name, selectedEmployee.pr_middle_name, selectedEmployee.pr_last_name].filter(Boolean).join(' ')}
                                                        <span className="text-xs font-normal text-gray-600 ml-1.5">
                                                            ({selectedEmployee.pr_department_name || 'No Dept'})
                                                        </span>
                                                    </>
                                                ) : (
                                                    <span>{selectedEmployeeIds.length} Employees Selected</span>
                                                )}
                                            </div>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setSelectedEmployeeIds([]);
                                                setPayrollData(null);
                                            }}
                                            className="ml-3 p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                                            title="Clear selection"
                                        >
                                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                            </svg>
                                        </button>
                                    </div>
                                )}

                                {/* Company-Driven Period Selection (Monthly vs Weekly) */}
                                <PeriodCycleSelector
                                    cycle={prepCycle}
                                    year={selectedYear}
                                    month={selectedMonth}
                                    weekNumber={selectedWeekNumber}
                                    isLoadingCycle={!companiesLoaded}
                                    onChangeAction={({ year, month, weekNumber }) => {
                                        setSelectedYear(year);
                                        setSelectedMonth(month);
                                        setSelectedWeekNumber(weekNumber);
                                        setPayrollData(null);
                                    }}
                                />
                            </div>

                            {/* Toggle 1: Include Overtime (Blue) */}
                            <div className={`mt-5 p-4 bg-gray-50 rounded-lg border border-gray-200 ${isPeriodLocked ? 'opacity-60' : ''}`}>
                                <label className={`flex items-center gap-3 group ${isPeriodLocked ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
                                    <div className="relative">
                                        <input
                                            type="checkbox"
                                            checked={includeOT}
                                            disabled={isPeriodLocked}
                                            onChange={e => {
                                                if (isPeriodLocked) return;
                                                setIncludeOT(e.target.checked);
                                                setPayrollData(null);
                                            }}
                                            className="sr-only peer"
                                        />
                                        <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-blue-300 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-600"></div>
                                    </div>
                                    <span className="text-sm font-medium text-gray-700 group-hover:text-blue-600 transition-colors">
                                        Include Overtime (OT) in Calculation
                                    </span>
                                </label>
                                <p className="text-xs text-gray-500 mt-2 ml-14">
                                    {includeOT
                                        ? 'Overtime amount will be calculated and added to the gross salary.'
                                        : 'Overtime will be excluded. The OT amount will show as ₹0.00 in the results.'}
                                </p>
                            </div>

                            {/* Toggle 2: Include Advance Given (Green) */}
                            <div className={`mt-3 p-4 bg-gray-50 rounded-lg border border-gray-200 ${isPeriodLocked ? 'opacity-60' : ''}`}>
                                <label className={`flex items-center gap-3 group ${isPeriodLocked ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
                                    <div className="relative">
                                        <input
                                            type="checkbox"
                                            checked={includeAdvanceGiven}
                                            disabled={isPeriodLocked}
                                            onChange={e => {
                                                if (isPeriodLocked) return;
                                                setIncludeAdvanceGiven(e.target.checked);
                                                setPayrollData(null);
                                            }}
                                            className="sr-only peer"
                                        />
                                        <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-green-300 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-green-600"></div>
                                    </div>
                                    <span className="text-sm font-medium text-gray-700 group-hover:text-green-600 transition-colors">
                                        Include Advance Given (Added to Gross)
                                    </span>
                                </label>
                                <p className="text-xs text-gray-500 mt-2 ml-14">
                                    {includeAdvanceGiven
                                        ? 'Advance given during this period will be added to the gross salary.'
                                        : 'Advance given will be excluded from the gross salary calculation.'}
                                </p>
                            </div>

                            {/* Toggle 3: Include Advance Deduction (Red) */}
                            <div className={`mt-3 p-4 bg-gray-50 rounded-lg border border-gray-200 ${isPeriodLocked ? 'opacity-60' : ''}`}>
                                <label className={`flex items-center gap-3 group ${isPeriodLocked ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
                                    <div className="relative">
                                        <input
                                            type="checkbox"
                                            checked={includeAdvanceDeduction}
                                            disabled={isPeriodLocked}
                                            onChange={e => {
                                                if (isPeriodLocked) return;
                                                setIncludeAdvanceDeduction(e.target.checked);
                                                setPayrollData(null);
                                            }}
                                            className="sr-only peer"
                                        />
                                        <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-red-300 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-red-600"></div>
                                    </div>
                                    <span className="text-sm font-medium text-gray-700 group-hover:text-red-600 transition-colors">
                                        Include Advance Deduction (Deducted from Net)
                                    </span>
                                </label>
                                <p className="text-xs text-gray-500 mt-2 ml-14">
                                    {includeAdvanceDeduction
                                        ? 'Advance deductions recorded during this period will be subtracted from net salary.'
                                        : 'Advance deductions will be excluded from the salary calculation.'}
                                </p>
                            </div>

                            {/* Action Buttons */}
                            <div className="mt-5 flex flex-wrap gap-3">
                                {selectedEmployeeIds.length === 1 ? (
                                    <>
                                        <button
                                            type="button"
                                            onClick={handleCalculate}
                                            disabled={calculating || saving || isPeriodLocked}
                                            className="px-6 py-2.5 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 disabled:bg-gray-400 disabled:cursor-not-allowed font-medium text-sm transition-colors shadow-xs"
                                        >
                                            {calculating ? 'Calculating...' : 'Calculate Preview'}
                                        </button>
                                        {canCreateDaily && (
                                            <button
                                                type="button"
                                                onClick={handleBulkCalculate}
                                                disabled={calculating || saving || isPeriodLocked}
                                                className="px-6 py-2.5 bg-teal-600 text-white rounded-lg hover:bg-teal-700 disabled:bg-gray-400 disabled:cursor-not-allowed font-medium text-sm transition-colors shadow-sm"
                                            >
                                                {calculating ? 'Processing...' : 'Calculate & Save'}
                                            </button>
                                        )}
                                    </>
                                ) : (
                                    canCreateDaily && (
                                        <button
                                            type="button"
                                            onClick={handleBulkCalculate}
                                            disabled={selectedEmployeeIds.length === 0 || calculating || isPeriodLocked}
                                            className="px-6 py-2.5 flex items-center gap-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 disabled:bg-gray-400 disabled:cursor-not-allowed font-medium text-sm transition-colors shadow-md"
                                        >
                                            <RotateCcw className={`w-4 h-4 ${calculating ? 'animate-spin' : ''}`} />
                                            <span>
                                                {calculating
                                                    ? (bulkProgress
                                                        ? `Processing (${bulkProgress.completed}/${bulkProgress.total})...`
                                                        : 'Processing Bulk Calculation...')
                                                    : `Bulk Calculate & Save (${selectedEmployeeIds.length})`}
                                            </span>
                                        </button>
                                    )
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Right Column: Select Employee */}
                    <div className="w-full xl:w-2/3 flex flex-col gap-6">
                        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
                            <div className="flex items-center justify-between mb-4">
                                <h2 className="text-lg font-semibold text-gray-800">Select Employee</h2>
                                <span className="text-xs text-gray-500 font-medium">
                                    {totalEmployees > filteredEmployees.length
                                        ? `Showing ${(currentPage - 1) * PAGE_SIZE + 1}-${Math.min(currentPage * PAGE_SIZE, totalEmployees)} of ${totalEmployees} employee(s)`
                                        : `Showing ${totalEmployees} employee(s)`}
                                </span>
                            </div>

                            {/* Filters Row */}
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-3">
                                {/* Department */}
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">
                                        Department Filter
                                    </label>
                                    <select
                                        value={selectedDepartment}
                                        onChange={e => {
                                            setSelectedDepartment(e.target.value);
                                            setCurrentPage(1);
                                            setSelectedEmployeeIds([]);
                                            setPayrollData(null);
                                        }}
                                        className="w-full px-3.5 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-white"
                                    >
                                        <option value="">All Departments</option>
                                        <option value="UNASSIGNED">No Department (Unassigned)</option>
                                        {departments.map(d => (
                                            <option key={d.pr_department_id} value={d.pr_department_id}>
                                                {d.pr_department_name}
                                            </option>
                                        ))}
                                    </select>
                                </div>

                                {/* Sub Department */}
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">
                                        Sub Department Filter
                                    </label>
                                    <select
                                        value={selectedSubdepartment}
                                        onChange={e => {
                                            setSelectedSubdepartment(e.target.value);
                                            setCurrentPage(1);
                                            setSelectedEmployeeIds([]);
                                            setPayrollData(null);
                                        }}
                                        disabled={!selectedDepartment || selectedDepartment === 'UNASSIGNED'}
                                        className="w-full px-3.5 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-white disabled:bg-gray-50"
                                    >
                                        <option value="">All Sub Departments</option>
                                        {subdepartments.map(s => (
                                            <option key={s.pr_subcategory_id} value={s.pr_subcategory_id}>
                                                {s.pr_subcategory_name}
                                            </option>
                                        ))}
                                    </select>
                                </div>

                                {/* Designation */}
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">
                                        Designation Filter
                                    </label>
                                    <select
                                        value={selectedDesignation}
                                        onChange={e => {
                                            setSelectedDesignation(e.target.value);
                                            setCurrentPage(1);
                                            setSelectedEmployeeIds([]);
                                            setPayrollData(null);
                                        }}
                                        className="w-full px-3.5 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-white"
                                    >
                                        <option value="">All Designations</option>
                                        {designations.map(d => (
                                            <option key={d.pr_designation_id} value={d.pr_designation_id}>
                                                {d.pr_designation_name}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            </div>

                            {/* Search Bar */}
                            <div className="mb-4">
                                <label className="block text-sm font-medium text-gray-700 mb-1">
                                    Search Employee
                                </label>
                                <div className="relative">
                                    <input
                                        type="text"
                                        placeholder="Search employee by ID, name, department, sub-department, or designation..."
                                        value={employeeSearch}
                                        onChange={e => setEmployeeSearch(e.target.value)}
                                        className="w-full pl-9 pr-4 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                                    />
                                    <Search className="w-4 h-4 text-gray-400 absolute left-3 top-2.5" />
                                </div>
                            </div>

                            {/* Employee Table */}
                            {loading ? (
                                <div className="text-center py-8 text-gray-500 text-sm">Loading employees...</div>
                            ) : filteredEmployees.length === 0 ? (
                                <div className="text-center py-12 px-4 bg-gray-50/50 rounded-lg border border-dashed border-gray-300">
                                    <div className="w-10 h-10 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto mb-2.5">
                                        <Users className="w-5 h-5" />
                                    </div>
                                    <p className="text-sm font-semibold text-gray-800">No Daily Wage Employees Found</p>
                                    <p className="text-xs text-gray-500 mt-1 max-w-sm mx-auto">
                                        Only employees configured with Salary Type <span className="font-bold text-emerald-700">&ldquo;Daily&rdquo;</span> appear under this module.
                                    </p>
                                    <p className="text-xs text-gray-400 mt-2">
                                        To assign an employee, edit them under Master &rarr; Employee &rarr; Salary Type: Daily.
                                    </p>
                                </div>
                            ) : (
                                <div className="border border-gray-200 rounded-lg overflow-hidden">
                                    <div className="overflow-x-auto max-h-[480px] overflow-y-auto">
                                        <table className="w-full text-left text-sm">
                                            <thead className="bg-gray-50 sticky top-0 z-10 text-xs font-semibold text-gray-700 uppercase tracking-wider">
                                                <tr>
                                                    <th className="px-4 py-3 w-12 border-b border-gray-200 border-r">
                                                        <input
                                                            type="checkbox"
                                                            className="w-4 h-4 text-emerald-600 rounded border-gray-300 focus:ring-emerald-500 disabled:opacity-50"
                                                            onChange={toggleAllEmployees}
                                                            disabled={selectingAll}
                                                            checked={allFilteredSelected}
                                                            title={selectingAll ? 'Selecting all matching employees...' : 'Select all matching employees across pages'}
                                                        />
                                                    </th>
                                                    <th className="px-4 py-3 border-b border-gray-200 border-r">
                                                        EMPLOYEE ID
                                                    </th>
                                                    <th className="px-4 py-3 border-b border-gray-200 border-r">
                                                        EMPLOYEE NAME
                                                    </th>
                                                    <th className="px-4 py-3 border-b border-gray-200 border-r">
                                                        DEPARTMENT
                                                    </th>
                                                    <th className="px-4 py-3 border-b border-gray-200 border-r">
                                                        SUB DEPARTMENT
                                                    </th>
                                                    <th className="px-4 py-3 border-b border-gray-200">
                                                        DESIGNATION
                                                    </th>
                                                </tr>
                                            </thead>
                                            <tbody className="bg-white divide-y divide-gray-200">
                                                {filteredEmployees.map(emp => {
                                                    const isSelected = selectedIdSet.has(String(emp.id));
                                                    const isEmpLocked = lockedEmployeeIdSet.has(Number(emp.id));
                                                    return (
                                                        <tr
                                                            key={emp.id}
                                                            onClick={() => handleEmployeeClick(emp)}
                                                            className={`cursor-pointer transition-colors ${
                                                                isSelected
                                                                    ? 'bg-emerald-50 hover:bg-emerald-100/80 font-medium'
                                                                    : 'hover:bg-gray-50'
                                                            }`}
                                                        >
                                                            <td
                                                                className="px-4 py-3 border-r border-gray-100"
                                                                onClick={e => e.stopPropagation()}
                                                            >
                                                                <input
                                                                    type="checkbox"
                                                                    className="w-4 h-4 text-emerald-600 rounded border-gray-300 focus:ring-emerald-500"
                                                                    checked={isSelected}
                                                                    onChange={() => handleEmployeeClick(emp)}
                                                                />
                                                            </td>
                                                            <td className="px-4 py-3 border-r border-gray-100 font-semibold text-gray-900">
                                                                {emp.pr_employee_id || emp.id}
                                                            </td>
                                                            <td className="px-4 py-3 border-r border-gray-100 text-gray-800">
                                                                <div className="flex items-center gap-2">
                                                                    <span>{[emp.pr_first_name, emp.pr_middle_name, emp.pr_last_name].filter(Boolean).join(' ')}</span>
                                                                    {isEmpLocked && (
                                                                        <span
                                                                            title="Locked in Salary Preparation"
                                                                            className="inline-flex items-center gap-1 rounded-full bg-amber-100 border border-amber-300 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-800 shrink-0"
                                                                        >
                                                                            Locked
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            </td>
                                                            <td className="px-4 py-3 border-r border-gray-100 text-gray-600">
                                                                {emp.pr_department_name || '-'}
                                                            </td>
                                                            <td className="px-4 py-3 border-r border-gray-100 text-gray-600">
                                                                {emp.pr_subcategory_name || '-'}
                                                            </td>
                                                            <td className="px-4 py-3 text-gray-600">
                                                                {emp.pr_designation_name || '-'}
                                                            </td>
                                                        </tr>
                                                    );
                                                })}
                                            </tbody>
                                        </table>
                                    </div>
                                    {totalPages > 1 && (
                                        <div className="flex items-center justify-between px-4 py-2.5 bg-gray-50 border-t border-gray-200 text-xs text-gray-600">
                                            <span>
                                                Page {currentPage} of {totalPages} ({totalEmployees} total)
                                            </span>
                                            <div className="flex items-center gap-1.5">
                                                <button
                                                    type="button"
                                                    disabled={currentPage <= 1 || loading}
                                                    onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                                                    className="px-2.5 py-1 rounded border border-gray-300 bg-white hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed font-medium"
                                                >
                                                    Prev
                                                </button>
                                                <button
                                                    type="button"
                                                    disabled={currentPage >= totalPages || loading}
                                                    onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                                                    className="px-2.5 py-1 rounded border border-gray-300 bg-white hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed font-medium"
                                                >
                                                    Next
                                                </button>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                {/* Calculation Detailed Results View */}
                {payrollData && (
                    <div className="mt-8 space-y-6">
                        {/* PARTITION 1: Employee Information || Attendance Summary */}
                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
                            {/* Employee Information */}
                            <div className="bg-white rounded-xl shadow-xs border border-gray-200 p-4 flex flex-col justify-between">
                                <div className="flex items-center justify-between mb-3 pb-2 border-b border-gray-100 gap-2">
                                    <h2 className="text-base font-bold text-gray-800 uppercase tracking-wide flex items-center gap-2 shrink-0">
                                        <UserCheck className="w-5 h-5 text-purple-600 shrink-0" />
                                        <span>Employee Information</span>
                                    </h2>
                                    {selectedEmployee && (companies.find(c => String(c.pr_company_id) === String(selectedEmployee.pr_company_id))?.pr_company_name) && (
                                        <span
                                            className="text-xs sm:text-sm font-semibold text-gray-700 bg-gray-100 px-3 py-0.5 rounded-full border border-gray-200 truncate max-w-[260px]"
                                        >
                                            {companies.find(c => String(c.pr_company_id) === String(selectedEmployee.pr_company_id))?.pr_company_name}
                                        </span>
                                    )}
                                </div>
                                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-[auto_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] gap-3 sm:gap-3.5 items-start">
                                    <div className="col-span-1 min-w-0">
                                        <p className="text-xs text-gray-500 font-semibold uppercase tracking-wider">Employee ID</p>
                                        <p className="text-base font-bold text-gray-900 mt-0.5 break-words">{selectedEmployee?.pr_employee_id || selectedEmployee?.id || '-'}</p>
                                    </div>
                                    <div className="col-span-1 min-w-0">
                                        <p className="text-xs text-gray-500 font-semibold uppercase tracking-wider">Name</p>
                                        <p className="text-base font-bold text-gray-900 mt-0.5 break-words" title={[selectedEmployee?.pr_first_name, selectedEmployee?.pr_middle_name, selectedEmployee?.pr_last_name].filter(Boolean).join(' ')}>
                                            {[selectedEmployee?.pr_first_name, selectedEmployee?.pr_middle_name, selectedEmployee?.pr_last_name].filter(Boolean).join(' ')}
                                        </p>
                                    </div>
                                    <div className="col-span-1 min-w-0">
                                        <p className="text-xs text-gray-500 font-semibold uppercase tracking-wider">Department</p>
                                        <p className="text-base font-bold text-gray-900 mt-0.5 break-words" title={selectedEmployee?.pr_department_name || '-'}>
                                            {selectedEmployee?.pr_department_name || '-'}
                                        </p>
                                    </div>
                                    <div className="col-span-1 min-w-0">
                                        <p className="text-xs text-gray-500 font-semibold uppercase tracking-wider">Sub Department</p>
                                        <p className="text-base font-bold text-gray-900 mt-0.5 break-words" title={selectedEmployee?.pr_subcategory_name || '-'}>
                                            {selectedEmployee?.pr_subcategory_name || '-'}
                                        </p>
                                    </div>
                                    <div className="col-span-2 sm:col-span-1 min-w-0">
                                        <p className="text-xs text-gray-500 font-semibold uppercase tracking-wider">Designation</p>
                                        <p className="text-base font-bold text-gray-900 mt-0.5 break-words" title={selectedEmployee?.pr_designation_name || '-'}>
                                            {selectedEmployee?.pr_designation_name || '-'}
                                        </p>
                                    </div>
                                </div>
                            </div>

                            {/* Attendance Summary */}
                            <div className="bg-white rounded-xl shadow-xs border border-gray-200 p-4 flex flex-col justify-between">
                                <div className="flex items-center justify-between mb-3 pb-2 border-b border-gray-100">
                                    <h2 className="text-base font-bold text-gray-800 uppercase tracking-wide flex items-center gap-2">
                                        <Calendar className="w-5 h-5 text-blue-600" />
                                        Attendance Summary ({fromDate} to {toDate})
                                    </h2>
                                </div>
                                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5 text-center">
                                    <div className="bg-gray-50/90 p-2.5 rounded-lg border border-gray-100">
                                        <p className="text-xs text-gray-600 font-semibold block uppercase tracking-wider">Total Days</p>
                                        <p className="text-xl sm:text-2xl font-black text-gray-800 mt-1 block">{payrollData.totalWorkingDays}</p>
                                    </div>
                                    <div className="bg-green-50/90 p-2.5 rounded-lg border border-green-100">
                                        <p className="text-xs text-green-700 font-semibold block uppercase tracking-wider">Present</p>
                                        <p className="text-xl sm:text-2xl font-black text-green-600 mt-1 block">{payrollData.fullPresentDays ?? payrollData.presentDays}</p>
                                    </div>
                                    <div className="bg-orange-50/90 p-2.5 rounded-lg border border-orange-100">
                                        <p className="text-xs text-orange-700 font-semibold block uppercase tracking-wider">Half Days</p>
                                        <p className="text-xl sm:text-2xl font-black text-orange-600 mt-1 block">{payrollData.halfDays ?? 0}</p>
                                    </div>
                                    <div className="bg-purple-50/90 p-2.5 rounded-lg border border-purple-100">
                                        <p className="text-xs text-purple-700 font-semibold block uppercase tracking-wider">Paid Leaves</p>
                                        <p className="text-xl sm:text-2xl font-black text-purple-600 mt-1 block">{Number(payrollData.paidLeaveDays ?? 0).toFixed(1)}</p>
                                    </div>
                                    <div className="bg-indigo-50/90 p-2.5 rounded-lg border border-indigo-100">
                                        <p className="text-xs text-indigo-700 font-semibold block uppercase tracking-wider">Week Offs</p>
                                        <p className="text-xl sm:text-2xl font-black text-indigo-600 mt-1 block">{payrollData.weekOffDays ?? 0}</p>
                                    </div>
                                    <div className="bg-red-50/90 p-2.5 rounded-lg border border-red-100">
                                        <p className="text-xs text-red-700 font-semibold block uppercase tracking-wider">Absent (LOP)</p>
                                        <p className="text-xl sm:text-2xl font-black text-red-600 mt-1 block">{payrollData.lopDays || 0}</p>
                                    </div>
                                    {(() => {
                                        const displayOtHours = payrollData.otEligibleHours ?? payrollData.otHours ?? 0;
                                        return (
                                            <div className={`p-2.5 rounded-lg border text-center flex flex-col justify-between ${
                                                displayOtHours > 0
                                                    ? 'bg-blue-50/90 border-blue-100'
                                                    : 'bg-gray-50/90 border-gray-100'
                                            }`}>
                                                <p className={`text-xs font-semibold block uppercase tracking-wider ${
                                                    displayOtHours > 0
                                                        ? 'text-blue-700'
                                                        : 'text-gray-600'
                                                }`}>OT Hours</p>
                                                <div className="mt-1 flex flex-col items-center justify-center flex-1">
                                                    {payrollData.isOtAssigned === false ? (
                                                        <span className="text-[11px] sm:text-xs text-gray-500 font-medium text-center">OT Not Assigned to this Employee</span>
                                                    ) : (
                                                        <p className={`text-xl sm:text-2xl font-black ${
                                                            displayOtHours > 0
                                                                ? 'text-blue-600'
                                                                : 'text-gray-600'
                                                        }`}>
                                                            {formatHoursToHM(displayOtHours)}
                                                        </p>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })()}
                                </div>
                            </div>
                        </div>

                        {/* PARTITION 2 & 3: Earnings / Deductions + Net Salary */}
                        {(() => {
                            const dispBasic = payrollData.fixedBasicSalary ?? payrollData.basicSalary ?? 0;
                            const dispHra = payrollData.fixedHra ?? payrollData.hra ?? 0;
                            const dispConveyance = payrollData.fixedConveyance ?? payrollData.conveyance ?? 0;
                            const dispMedical = payrollData.fixedMedical ?? payrollData.medical ?? 0;
                            const dispDa = payrollData.fixedDa ?? payrollData.da ?? 0;
                            const dispLta = payrollData.fixedLta ?? payrollData.lta ?? 0;
                            const dispSpecial = payrollData.fixedSpecialAllowance ?? payrollData.specialAllowance ?? 0;
                            const dispBonus = payrollData.fixedBonus ?? payrollData.bonus ?? 0;
                            const rawOtAmount = Number(payrollData.otAmount || 0);
                            const effectiveIncludeOT = includeOT && otPayoutChoice !== 'skip';
                            const dispOtAmount = !effectiveIncludeOT
                                ? 0
                                : otPayoutChoice === 'partial'
                                    ? Math.max(0, Number(partialOtInput || 0))
                                    : rawOtAmount;
                            const dispGross = payrollData.fixedGrossSalary ?? Math.max(0, Math.round(((payrollData.grossSalary || 0) - rawOtAmount) * 100) / 100);
                            const dispLop = payrollData.lopDeduction || 0;
                            const dispTotalDed = payrollData.displayTotalDeductions ?? Math.round(((payrollData.totalDeductions || 0) + dispLop) * 100) / 100;
                            const afterDedAmount = Math.max(0, Math.round((dispGross - dispTotalDed) * 100) / 100);
                            const adjustedNetSalary = otPayoutChoice === 'full' && effectiveIncludeOT
                                ? Number(payrollData.netSalary || 0)
                                : Math.max(0, Math.round((Number(payrollData.grossSalary || 0) - rawOtAmount - Number(payrollData.totalDeductions || 0) + dispOtAmount) * 100) / 100);

                            return (
                                <>
                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
                            {/* Earnings Card */}
                            <div className="bg-white rounded-xl shadow-xs border border-gray-200 p-4 flex flex-col justify-between">
                                <div>
                                    <div className="flex items-center justify-between mb-3 pb-2 border-b border-gray-100">
                                        <h2 className="text-base font-bold text-gray-800 uppercase tracking-wide flex items-center gap-2">
                                            <span className="w-2.5 h-2.5 rounded-full bg-green-500"></span>
                                            Earnings
                                        </h2>
                                    </div>
                                    <div className="divide-y divide-gray-100 text-sm">
                                        <div className="flex justify-between items-center py-1.5">
                                            <span className="text-gray-700 font-medium">Basic Wage (Daily attendance)</span>
                                            <span className="text-base font-bold text-gray-900">₹{dispBasic.toFixed(2)}</span>
                                        </div>
                                        {payrollData.hasComponentsDivision !== false && (
                                            <>
                                                {dispHra > 0 && (
                                                    <div className="flex justify-between items-center py-1.5">
                                                        <span className="text-gray-700 font-medium">HRA Component</span>
                                                        <span className="text-base font-bold text-gray-900">₹{dispHra.toFixed(2)}</span>
                                                    </div>
                                                )}
                                                {dispConveyance > 0 && (
                                                    <div className="flex justify-between items-center py-1.5">
                                                        <span className="text-gray-700 font-medium">Conveyance / Travel</span>
                                                        <span className="text-base font-bold text-gray-900">₹{Number(dispConveyance).toFixed(2)}</span>
                                                    </div>
                                                )}
                                                {dispMedical > 0 && (
                                                    <div className="flex justify-between items-center py-1.5">
                                                        <span className="text-gray-700 font-medium">Medical Allowance</span>
                                                        <span className="text-base font-bold text-gray-900">₹{Number(dispMedical).toFixed(2)}</span>
                                                    </div>
                                                )}
                                                {dispDa > 0 && (
                                                    <div className="flex justify-between items-center py-1.5">
                                                        <span className="text-gray-700 font-medium">DA</span>
                                                        <span className="text-base font-bold text-gray-900">₹{dispDa.toFixed(2)}</span>
                                                    </div>
                                                )}
                                                {dispLta > 0 && dispLta !== dispMedical && (
                                                    <div className="flex justify-between items-center py-1.5">
                                                        <span className="text-gray-700 font-medium">LTA</span>
                                                        <span className="text-base font-bold text-gray-900">₹{dispLta.toFixed(2)}</span>
                                                    </div>
                                                )}
                                                {dispSpecial > 0 && (
                                                    <div className="flex justify-between items-center py-1.5">
                                                        <span className="text-gray-700 font-medium">Special Allowance</span>
                                                        <span className="text-base font-bold text-gray-900">₹{dispSpecial.toFixed(2)}</span>
                                                    </div>
                                                )}
                                                {dispBonus > 0 && (
                                                    <div className="flex justify-between items-center py-1.5">
                                                        <span className="text-gray-700 font-medium">Bonus</span>
                                                        <span className="text-base font-bold text-gray-900">₹{dispBonus.toFixed(2)}</span>
                                                    </div>
                                                )}
                                            </>
                                        )}
                                        {payrollData.incentiveAmount > 0 && (
                                            <div className="flex justify-between items-center py-1.5">
                                                <span className="text-gray-700 font-medium">Incentives</span>
                                                <span className="text-base font-bold text-purple-600">₹{payrollData.incentiveAmount?.toFixed(2)}</span>
                                            </div>
                                        )}
                                        {payrollData.advancePaymentAmount > 0 && (
                                            <div className="flex justify-between items-center py-1.5">
                                                <span className="text-gray-700 font-medium flex items-center">
                                                    Advance Given
                                                    <span className="ml-2 text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded font-semibold">Added to Gross</span>
                                                </span>
                                                <span className="text-base font-bold text-green-600">₹{payrollData.advancePaymentAmount?.toFixed(2)}</span>
                                            </div>
                                        )}
                                    </div>
                                </div>
                                <div className="flex justify-between items-center py-2.5 mt-3 border-t-2 border-emerald-200 bg-emerald-50/70 -mx-4 -mb-4 px-4 rounded-b-xl">
                                    <span className="text-base font-extrabold text-gray-800">Gross Salary</span>
                                    <span className="text-2xl font-black text-emerald-600">₹{dispGross.toFixed(2)}</span>
                                </div>
                            </div>

                            {/* Deductions Card */}
                            <div className="bg-white rounded-xl shadow-xs border border-gray-200 p-4 flex flex-col justify-between">
                                <div>
                                    <div className="flex items-center justify-between mb-3 pb-2 border-b border-gray-100">
                                        <h2 className="text-base font-bold text-gray-800 uppercase tracking-wide flex items-center gap-2">
                                            <span className="w-2.5 h-2.5 rounded-full bg-red-500"></span>
                                            Deductions
                                        </h2>
                                    </div>
                                    <div className="divide-y divide-gray-100 text-sm">
                                        {dispLop > 0 && (
                                            <div className="flex justify-between items-center py-2 px-2.5 -mx-2.5 mb-1 rounded-lg bg-red-50/70 border border-red-100">
                                                <div>
                                                    <span className="text-red-700 font-bold block">Loss of Pay (LOP)</span>
                                                    <span className="text-xs text-red-600/80 font-medium">
                                                        {Number(payrollData.lopDays || 0).toFixed(2)} days absent / unpaid{payrollData.dailyGrossRate && payrollData.dailyGrossRate > 0 ? ` (@ ₹${payrollData.dailyGrossRate.toFixed(2)}/day)` : ''}
                                                    </span>
                                                </div>
                                                <span className="text-base font-extrabold text-red-600">₹{dispLop.toFixed(2)}</span>
                                            </div>
                                        )}
                                        {payrollData.hasComponentsDivision !== false && (
                                            <>
                                                <div className="flex justify-between items-center py-1.5">
                                                    <span className="text-gray-700 font-medium">Employee PF</span>
                                                    <span className="text-base font-bold text-gray-900">₹{payrollData.pfEmployee?.toFixed(2) || '0.00'}</span>
                                                </div>
                                                <div className="flex justify-between items-center py-1.5">
                                                    <span className="text-gray-700 font-medium">Employee ESI</span>
                                                    <span className="text-base font-bold text-gray-900">₹{payrollData.esiEmployee?.toFixed(2) || '0.00'}</span>
                                                </div>
                                                {payrollData.professionalTax > 0 && (
                                                    <div className="flex justify-between items-center py-1.5">
                                                        <span className="text-gray-700 font-medium">Professional Tax</span>
                                                        <span className="text-base font-bold text-gray-900">₹{payrollData.professionalTax?.toFixed(2)}</span>
                                                    </div>
                                                )}
                                                {payrollData.incomeTax > 0 && (
                                                    <div className="flex justify-between items-center py-1.5">
                                                        <span className="text-gray-700 font-medium">Income Tax</span>
                                                        <span className="text-base font-bold text-gray-900">₹{payrollData.incomeTax?.toFixed(2)}</span>
                                                    </div>
                                                )}
                                            </>
                                        )}
                                        {payrollData.advanceDeductionAmount > 0 && (
                                            <div className="flex justify-between items-center py-1.5">
                                                <span className="text-gray-700 font-medium flex items-center">
                                                    Advance Deduction
                                                    <span className="ml-2 text-xs bg-red-100 text-red-700 px-2 py-0.5 rounded font-semibold">Auto</span>
                                                </span>
                                                <span className="text-base font-bold text-red-600">₹{payrollData.advanceDeductionAmount?.toFixed(2)}</span>
                                            </div>
                                        )}
                                        {payrollData.messDeductionAmount > 0 && (
                                            <div className="flex justify-between items-center py-1.5">
                                                <span className="text-gray-700 font-medium flex items-center">
                                                    Mess Deduction
                                                    <span className="ml-2 text-xs bg-orange-100 text-orange-600 px-2 py-0.5 rounded font-semibold">Auto</span>
                                                </span>
                                                <span className="text-base font-bold text-red-600">₹{payrollData.messDeductionAmount?.toFixed(2)}</span>
                                            </div>
                                        )}
                                    </div>
                                </div>
                                <div className="flex justify-between items-center py-2.5 mt-3 border-t-2 border-red-200 bg-red-50/70 -mx-4 -mb-4 px-4 rounded-b-xl">
                                    <span className="text-base font-extrabold text-gray-800">Total Deductions</span>
                                    <span className="text-2xl font-black text-red-600">₹{dispTotalDed.toFixed(2)}</span>
                                </div>
                            </div>
                        </div>

                        {/* OVERTIME BAR (Post-Deduction Addition - Excluded from Fixed Gross) */}
                        {payrollData.isOtAssigned === false ? (
                            <div className="bg-white rounded-xl shadow-xs border border-gray-200 px-4 py-3 flex items-center justify-between gap-3">
                                <div className="flex items-center gap-2.5">
                                    <span className="w-2.5 h-2.5 rounded-full bg-gray-400 shrink-0" />
                                    <div>
                                        <span className="text-sm font-bold text-gray-800 uppercase tracking-wide block">Overtime Amount</span>
                                        <span className="text-xs text-gray-500 italic">{OT_NOT_ASSIGNED_MESSAGE}</span>
                                    </div>
                                </div>
                                <span className="text-xs sm:text-sm text-gray-600 font-semibold bg-gray-100 border border-gray-200 px-3 py-1 rounded-lg shrink-0">
                                    Not Assigned
                                </span>
                            </div>
                        ) : (
                            <div className="bg-blue-50/70 rounded-xl shadow-xs border border-blue-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                                <div className="flex items-center gap-2.5">
                                    <span className="w-2.5 h-2.5 rounded-full bg-blue-600 shrink-0" />
                                    <div>
                                        <span className="text-sm font-bold text-gray-900 uppercase tracking-wide flex items-center gap-2 flex-wrap">
                                            Overtime Amount
                                            <span className="text-xs font-semibold bg-blue-100 text-blue-700 px-2 py-0.5 rounded">Added After LOP / Deductions</span>
                                            {otPayoutChoice === 'partial' && effectiveIncludeOT && (
                                                <span className="text-xs bg-purple-100 text-purple-700 px-2 py-0.5 rounded font-semibold">Partial OT Payout</span>
                                            )}
                                            {otPayoutChoice === 'skip' && (
                                                <span className="text-xs bg-amber-100 text-amber-800 px-2 py-0.5 rounded font-semibold">Skipped (Carried Forward)</span>
                                            )}
                                        </span>
                                        <span className="text-xs text-blue-700 font-medium block mt-0.5">
                                            {payrollData.otRatePerHour && payrollData.otRatePerHour > 0
                                                ? `${formatHoursToHM(payrollData.otHours || 0)} @ ${payrollData.hasSplitRates && payrollData.appliedRates && payrollData.appliedRates.length > 1 ? `Split Rates ₹${payrollData.appliedRates.join(' / ₹')}` : `₹${payrollData.otRatePerHour.toFixed(2)}/hr`}`
                                                : payrollData.otMessage || 'Calculated overtime pay (excluded from fixed Gross Salary)'}
                                        </span>
                                        {accumulatedUnpaidOt > 0 && (
                                            <span className="text-xs font-semibold text-purple-700 bg-purple-100 px-2 py-0.5 rounded inline-block mt-1">
                                                Accumulated Unpaid OT: ₹{accumulatedUnpaidOt.toFixed(2)}
                                                {dispOtAmount > 0 && ` → Remaining after pay: ₹${Math.max(0, accumulatedUnpaidOt - dispOtAmount).toFixed(2)}`}
                                                {' '}(Manage in OT Payout)
                                            </span>
                                        )}
                                    </div>
                                </div>
                                <span className="text-xl sm:text-2xl font-black text-blue-600 shrink-0">+ ₹{dispOtAmount.toFixed(2)}</span>
                            </div>
                        )}

                        {/* PARTITION 3: Net Salary (Take Home) */}
                        <div className="bg-gradient-to-r from-blue-50 to-indigo-50/60 rounded-2xl border-2 border-blue-200 p-4 sm:p-5 shadow-sm">
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-center">
                                <div className="space-y-1">
                                    <div className="text-xs sm:text-sm font-bold text-blue-900 uppercase tracking-wider">
                                        Net Salary (Take Home)
                                    </div>
                                    <div className="text-3xl sm:text-4xl font-black text-green-600">
                                        ₹{adjustedNetSalary.toFixed(2)}
                                    </div>
                                    <div className="text-xs text-gray-600 font-medium">
                                        Based on {payrollData.presentDays} paid days
                                    </div>
                                </div>
                                <div className="bg-white/90 backdrop-blur rounded-xl border border-blue-100 p-3 text-center sm:text-left shadow-2xs">
                                    <div className="text-xs font-bold text-gray-700 uppercase tracking-wider mb-2">
                                        Daily Gross Rate
                                    </div>
                                    <div className="text-xl sm:text-2xl font-bold text-emerald-700">
                                        ₹{payrollData.dailyGrossRate?.toFixed(2) || '0.00'}
                                    </div>
                                    <div className="text-xs text-gray-500 mt-1">
                                        Per day standard rate
                                    </div>
                                </div>
                                <div className="text-left md:text-right">
                                    <div className="text-sm font-bold text-gray-700 uppercase tracking-wider mb-1">
                                        Gross Wage
                                    </div>
                                    <div className="text-2xl sm:text-3xl font-black text-gray-900">
                                        ₹{dispGross.toFixed(2)}
                                    </div>
                                    <div className="text-xs sm:text-sm text-gray-600 mt-1 font-medium">
                                        Fixed period earnings
                                    </div>
                                </div>
                            </div>
                            <div className="mt-3.5 pt-3 border-t border-blue-200/80 flex flex-wrap items-center justify-between gap-3">
                                <NetSalaryFormulaStrip
                                    grossSalary={dispGross}
                                    totalDeductions={dispTotalDed}
                                    otAmount={dispOtAmount}
                                    netSalary={adjustedNetSalary}
                                    netLabel="Net Payable"
                                />
                                {canCreateDaily && (
                                    <button
                                        type="button"
                                        onClick={handleSave}
                                        disabled={saving || isPeriodLocked}
                                        className="px-5 py-2 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white font-black text-sm rounded-lg shadow transition-colors flex items-center gap-2"
                                    >
                                        <Save className="w-4 h-4" />
                                        {saving ? "Saving..." : "Save Daily Payroll"}
                                    </button>
                                )}
                            </div>
                        </div>
                                </>
                            );
                        })()}

                        
                    </div>
                )}

                {/* OT Payout Prompt Modal (ask_before_salary mode) */}
                {showOtPromptModal && (
                    <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
                        <div className="bg-white rounded-2xl p-6 shadow-2xl max-w-md w-full border border-gray-200 space-y-4">
                            <div className="flex items-start gap-3">
                                <div className="p-2.5 rounded-xl bg-purple-100 text-purple-700">
                                    <Clock className="w-5 h-5" />
                                </div>
                                <div>
                                    <h3 className="text-base font-bold text-gray-900">
                                        {otPayoutMode === 'standalone_only'
                                            ? `OT is Skipped for ${selectedYear}-${String(selectedMonth).padStart(2, '0')}`
                                            : `Include OT Payout for ${selectedYear}-${String(selectedMonth).padStart(2, '0')}?`}
                                    </h3>
                                    <p className="text-xs text-gray-500 mt-1">
                                        {otPayoutMode === 'standalone_only'
                                            ? 'OT is currently set to Skip for this month. Do you want to keep it skipped, or go to OT Payout to manage it?'
                                            : 'Choose whether to manage and pay OT now, or skip and carry forward the earned OT balance to future months.'}
                                    </p>
                                </div>
                            </div>
                            <div className="flex flex-col sm:flex-row gap-2 pt-2">
                                {otPayoutMode === 'standalone_only' ? (
                                    <>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                const monthKey = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
                                                if (typeof window !== 'undefined') {
                                                    sessionStorage.setItem(`otPromptHandled_${selectedCompany}_daily_${monthKey}`, 'no');
                                                }
                                                setOtPromptHandledMonth(monthKey);
                                                setShowOtPromptModal(false);
                                                setIncludeOT(false);
                                                setOtPayoutChoice('skip');
                                                // Auto-sync earned OT to OT Payout ledger in a single server call
                                                authenticatedFetch('/api/payroll/ot-payout', {
                                                    method: 'POST',
                                                    headers: { 'Content-Type': 'application/json' },
                                                    body: JSON.stringify({
                                                        action: 'sync_company_month',
                                                        companyId: selectedCompany,
                                                        month: monthKey,
                                                    }),
                                                }).catch(() => {});
                                            }}
                                            className="flex-1 px-4 py-2.5 text-xs font-semibold rounded-xl bg-purple-600 text-white hover:bg-purple-700 transition-colors"
                                        >
                                            Yes, Keep Skipped
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                const monthKey = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
                                                if (typeof window !== 'undefined') {
                                                    sessionStorage.setItem(`otPromptHandled_${selectedCompany}_daily_${monthKey}`, 'yes');
                                                }
                                                setOtPromptHandledMonth(monthKey);
                                                setShowOtPromptModal(false);
                                                const rtPath = typeof window !== 'undefined' && window.location.pathname.startsWith('/payroll/salary-calculation')
                                                    ? '/payroll/salary-calculation?type=daily'
                                                    : '/payroll/daily-calculation';
                                                router.push(`/payroll/ot-payout?type=daily&returnTo=${encodeURIComponent(rtPath)}`);
                                            }}
                                            className="flex-1 px-4 py-2.5 text-xs font-semibold rounded-xl bg-gray-100 text-gray-700 hover:bg-gray-200 transition-colors"
                                        >
                                            No, Manage OT Payout
                                        </button>
                                    </>
                                ) : (
                                    <>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                const monthKey = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
                                                if (typeof window !== 'undefined') {
                                                    sessionStorage.setItem(`otPromptHandled_${selectedCompany}_daily_${monthKey}`, 'yes');
                                                }
                                                setOtPromptHandledMonth(monthKey);
                                                setShowOtPromptModal(false);
                                                setIncludeOT(true);
                                                const rtPath = typeof window !== 'undefined' && window.location.pathname.startsWith('/payroll/salary-calculation')
                                                    ? '/payroll/salary-calculation?type=daily'
                                                    : '/payroll/daily-calculation';
                                                router.push(`/payroll/ot-payout?type=daily&returnTo=${encodeURIComponent(rtPath)}`);
                                            }}
                                            className="flex-1 px-4 py-2.5 text-xs font-semibold rounded-xl bg-purple-600 text-white hover:bg-purple-700 transition-colors"
                                        >
                                            Yes, Manage OT Payout
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                const monthKey = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
                                                if (typeof window !== 'undefined') {
                                                    sessionStorage.setItem(`otPromptHandled_${selectedCompany}_daily_${monthKey}`, 'no');
                                                }
                                                setOtPromptHandledMonth(monthKey);
                                                setShowOtPromptModal(false);
                                                setIncludeOT(false);
                                                setOtPayoutChoice('skip');
                                                // Auto-sync earned OT to OT Payout ledger in a single server call
                                                authenticatedFetch('/api/payroll/ot-payout', {
                                                    method: 'POST',
                                                    headers: { 'Content-Type': 'application/json' },
                                                    body: JSON.stringify({
                                                        action: 'sync_company_month',
                                                        companyId: selectedCompany,
                                                        month: monthKey,
                                                    }),
                                                }).catch(() => {});
                                            }}
                                            className="flex-1 px-4 py-2.5 text-xs font-semibold rounded-xl bg-gray-100 text-gray-700 hover:bg-gray-200 transition-colors"
                                        >
                                            No, Skip & Carry Forward
                                        </button>
                                    </>
                                )}
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
