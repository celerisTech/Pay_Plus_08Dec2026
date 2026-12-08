'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { fetchWithCache } from '@/lib/apiCache';
import { useModal } from '@/components/ModalProvider';
import { loadJsPdf, loadXlsx } from '@/lib/lazy-export-libs';
import { formatEmployeeName, matchesEmployeeFilter } from '@/lib/utils/employeeFilter';
import {
    HandCoins,
    Search,
    Download,
    FileSpreadsheet,
    Building2,
    Calendar,
    Users,
    CheckCircle2,
    Clock,
    TrendingUp,
    TrendingDown,
    Wallet,
    X,
    AlertCircle,
    ArrowUpRight,
    ArrowDownRight,
    Receipt
} from 'lucide-react';

interface AdvancePayment {
    pr_advance_id: number;
    pr_company_id: number;
    pr_employee_id: number;
    emp_pk_id?: number;
    pr_manual_employee_id?: number | string;
    pr_first_name: string;
    pr_middle_name?: string;
    pr_last_name?: string;
    pr_department_id: number;
    pr_department_name?: string;
    pr_amount: number | string;
    pr_advance_type?: string;
    pr_date_given: string;
    pr_description?: string;
    pr_no_of_deductions?: number | null;
    pr_status?: string;
    pr_created_by?: string;
    pr_created_at: string;
}

interface AdvanceDeduction {
    pr_deduction_id: number;
    pr_company_id: number;
    pr_employee_id: number;
    emp_pk_id?: number;
    pr_manual_employee_id?: number | string;
    pr_first_name: string;
    pr_middle_name?: string;
    pr_last_name?: string;
    pr_department_id: number;
    pr_department_name?: string;
    pr_amount: number | string;
    pr_advance_type?: string;
    pr_from_date: string;
    pr_to_date?: string;
    pr_description?: string;
    pr_no_of_deductions?: number | null;
    pr_status?: string;
    pr_created_by?: string;
    pr_created_at: string;
}

type CategoryKey = 'SINGLE' | 'MULTIPLE' | 'MESS';
type ReportTab = 'EMPLOYEE' | 'DEPARTMENT' | 'TRANSACTIONS';

const classifyAdvanceType = (rawType?: string | null): CategoryKey => {
    if (rawType === 'MessFees') return 'MESS';
    if (rawType === 'Old' || rawType === 'Multiple Recovery') return 'MULTIPLE';
    return 'SINGLE';
};

const formatCategoryLabel = (rawType?: string | null) => {
    const cat = classifyAdvanceType(rawType);
    if (cat === 'MESS') return 'Mess Fees';
    if (cat === 'MULTIPLE') return 'Multiple Recovery';
    return 'Single Recovery';
};

const toDateKey = (dateStr?: string | null): string => {
    if (!dateStr) return '';
    const str = String(dateStr);
    if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10);
    const d = new Date(str);
    if (isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const formatDisplayDate = (dateStr?: string | null): string => {
    const key = toDateKey(dateStr);
    if (!key) return '-';
    const [y, m, d] = key.split('-');
    return `${d}-${m}-${y}`;
};

const formatDateList = (dates?: string[]): string => {
    if (!dates || dates.length === 0) return '';
    const formatted = dates.map(formatDisplayDate);
    if (formatted.length <= 2) return formatted.join(', ');
    return `${formatted.slice(0, 2).join(', ')} +${formatted.length - 2}`;
};

const formatINR = (val: number) =>
    `₹${Number(val || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const formatPdfCurrency = (val: number) =>
    `Rs. ${Number(val || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function AdvanceReportPage() {
    const { hasPermission, user } = usePermissions();
    const { showAlert } = useModal();

    const [companies, setCompanies] = useState<any[]>(() => {
        if (typeof window !== 'undefined') {
            try {
                const cached = localStorage.getItem('sidebar-company-info');
                if (cached) {
                    const parsed = JSON.parse(cached);
                    if (parsed?.pr_company_id) return [parsed];
                }
            } catch {}
        }
        return [];
    });

    const [selectedCompanyId, setSelectedCompanyId] = useState<string>(() => {
        if (typeof window !== 'undefined') {
            try {
                const savedBiz = localStorage.getItem('selectedBusiness');
                if (savedBiz) {
                    const parsed = JSON.parse(savedBiz);
                    if (parsed?.id || parsed?.pr_company_id) return String(parsed.id || parsed.pr_company_id);
                }
                const savedSidebar = localStorage.getItem('sidebar-company-info');
                if (savedSidebar) {
                    const parsed = JSON.parse(savedSidebar);
                    if (parsed?.pr_company_id || parsed?.id) return String(parsed.pr_company_id || parsed.id);
                }
            } catch {}
        }
        return '';
    });

    const [departments, setDepartments] = useState<any[]>([]);
    const [selectedDepartmentId, setSelectedDepartmentId] = useState<string>('');
    const [dateMode, setDateMode] = useState<'MONTH' | 'CUSTOM' | 'ALL'>('MONTH');
    const [reportMonth, setReportMonth] = useState<number>(() => new Date().getMonth() + 1);
    const [reportYear, setReportYear] = useState<number>(() => new Date().getFullYear());
    const [fromDate, setFromDate] = useState<string>('');
    const [toDate, setToDate] = useState<string>('');
    const [fromDateError, setFromDateError] = useState<string>('');
    const [toDateError, setToDateError] = useState<string>('');
    const [advanceTypeFilter, setAdvanceTypeFilter] = useState<'ALL' | 'SINGLE' | 'MULTIPLE' | 'MESS'>('ALL');
    const [statusFilter, setStatusFilter] = useState<'ALL' | 'PENDING' | 'SETTLED'>('ALL');
    const [searchTerm, setSearchTerm] = useState<string>('');
    const [activeTab, setActiveTab] = useState<ReportTab>('EMPLOYEE');

    const [payments, setPayments] = useState<AdvancePayment[]>([]);
    const [deductions, setDeductions] = useState<AdvanceDeduction[]>([]);
    const [preparationState, setPreparationState] = useState<'NOT_CALCULATED' | 'PARTIAL' | 'COMPLETED'>('NOT_CALCULATED');
    const [prepCounts, setPrepCounts] = useState<{ lockedCount: number; remainingCount: number; totalEligibleCount: number }>({
        lockedCount: 0,
        remainingCount: 0,
        totalEligibleCount: 0,
    });
    const [lockedEmployeeIds, setLockedEmployeeIds] = useState<number[]>([]);
    const [remainingEmployees, setRemainingEmployees] = useState<Array<{
        emp_db_id: number;
        pr_employee_id: string | number;
        employee_name: string;
        pr_department_id: number | null;
        pr_department_name: string;
    }>>([]);
    const [loading, setLoading] = useState<boolean>(false);
    const [ledgerEmployeeKey, setLedgerEmployeeKey] = useState<string | null>(null);

    const isDeptScopedUser = useMemo(() => {
        const role = (user?.role || '').toUpperCase();
        return (role === 'DEPT_HEAD' || role === 'DEPT_USER' || role === 'DEPARTMENT HEAD') && Boolean(user?.departmentId);
    }, [user]);

    useEffect(() => {
        if (isDeptScopedUser && user?.departmentId) {
            setSelectedDepartmentId(String(user.departmentId));
        }
    }, [isDeptScopedUser, user]);

    useEffect(() => {
        const handleCompanySwitched = (e: any) => {
            const newId = e.detail?.id || e.detail?.pr_company_id;
            if (newId) setSelectedCompanyId(String(newId));
        };
        window.addEventListener('company-switched', handleCompanySwitched as EventListener);
        return () => window.removeEventListener('company-switched', handleCompanySwitched as EventListener);
    }, []);

    useEffect(() => {
        const loadCompanies = async () => {
            try {
                const data = await fetchWithCache('/api/company');
                if (data?.data && Array.isArray(data.data)) {
                    setCompanies(data.data);
                    setSelectedCompanyId(prev => prev || (data.data.length > 0 ? String(data.data[0].pr_company_id) : ''));
                }
            } catch (err) {
                console.error('Failed to fetch companies:', err);
            }
        };
        loadCompanies();
    }, []);

    useEffect(() => {
        const loadDepartments = async () => {
            if (!selectedCompanyId) {
                setDepartments([]);
                return;
            }
            try {
                const data = await fetchWithCache(`/api/department?companyId=${selectedCompanyId}`);
                if (data?.success && Array.isArray(data.data)) {
                    setDepartments(data.data);
                }
            } catch (err) {
                console.error('Failed to fetch departments:', err);
            }
        };
        loadDepartments();
    }, [selectedCompanyId]);

    const fetchReportData = useCallback(async () => {
        if (!user) return;
        setLoading(true);
        try {
            const params = new URLSearchParams();
            if (selectedCompanyId) params.set('companyId', selectedCompanyId);
            if (selectedDepartmentId) params.set('departmentId', selectedDepartmentId);
            if (dateMode === 'MONTH') {
                params.set('month', `${reportYear}-${String(reportMonth).padStart(2, '0')}`);
            }
            const res = await authenticatedFetch(`/api/reports/advance-report?${params.toString()}`, { cache: 'no-store' });
            const json = await res.json();
            if (res.ok && json.success) {
                setPayments(json.data?.payments || []);
                setDeductions(json.data?.deductions || []);
                setPreparationState(json.data?.preparationState || 'NOT_CALCULATED');
                setPrepCounts({
                    lockedCount: Number(json.data?.lockedCount || 0),
                    remainingCount: Number(json.data?.remainingCount || 0),
                    totalEligibleCount: Number(json.data?.totalEligibleCount || 0),
                });
                setLockedEmployeeIds(Array.isArray(json.data?.lockedEmployeeIds) ? json.data.lockedEmployeeIds.map(Number) : []);
                setRemainingEmployees(Array.isArray(json.data?.remainingEmployees) ? json.data.remainingEmployees : []);
            } else {
                setPayments([]);
                setDeductions([]);
                setPreparationState('NOT_CALCULATED');
                setLockedEmployeeIds([]);
                setRemainingEmployees([]);
                await showAlert(json.message || 'Failed to load advance report', 'error');
            }
        } catch (err) {
            console.error('Error fetching advance report:', err);
            await showAlert('Failed to load advance report data', 'error');
        } finally {
            setLoading(false);
        }
    }, [user, selectedCompanyId, selectedDepartmentId, dateMode, reportMonth, reportYear, showAlert]);

    useEffect(() => {
        fetchReportData();
    }, [fetchReportData]);

    const isValidReportDate = (val: string) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(val)) return false;
        const year = Number(val.split('-')[0]);
        return year >= 2000 && year <= 9999;
    };

    const handleFromDateBlur = () => {
        if (!fromDate) {
            setFromDateError('');
            return;
        }
        if (!isValidReportDate(fromDate)) {
            setFromDateError('Enter a valid 4-digit year (2000 or later)');
            return;
        }
        setFromDateError('');
        if (toDate && isValidReportDate(toDate) && fromDate > toDate) {
            setToDateError('To Date cannot be earlier than From Date');
        } else {
            setToDateError('');
        }
    };

    const handleToDateBlur = () => {
        if (!toDate) {
            setToDateError('');
            return;
        }
        if (!isValidReportDate(toDate)) {
            setToDateError('Enter a valid 4-digit year (2000 or later)');
            return;
        }
        if (fromDate && isValidReportDate(fromDate) && toDate < fromDate) {
            setToDateError('To Date cannot be earlier than From Date');
            return;
        }
        setToDateError('');
    };

    const applyPresetRange = (preset: 'ALL' | 'THIS_MONTH' | 'LAST_MONTH') => {
        setFromDateError('');
        setToDateError('');
        if (preset === 'ALL') {
            setFromDate('');
            setToDate('');
            return;
        }
        const now = new Date();
        if (preset === 'THIS_MONTH') {
            const y = now.getFullYear();
            const m = now.getMonth() + 1;
            const lastDay = new Date(y, m, 0).getDate();
            setFromDate(`${y}-${String(m).padStart(2, '0')}-01`);
            setToDate(`${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`);
        } else {
            const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
            const y = prev.getFullYear();
            const m = prev.getMonth() + 1;
            const lastDay = new Date(y, m, 0).getDate();
            setFromDate(`${y}-${String(m).padStart(2, '0')}-01`);
            setToDate(`${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`);
        }
    };

    const monthFromDate = useMemo(() => {
        const m = String(reportMonth).padStart(2, '0');
        return `${reportYear}-${m}-01`;
    }, [reportMonth, reportYear]);

    const monthToDate = useMemo(() => {
        const m = String(reportMonth).padStart(2, '0');
        const lastDay = new Date(reportYear, reportMonth, 0).getDate();
        return `${reportYear}-${m}-${String(lastDay).padStart(2, '0')}`;
    }, [reportMonth, reportYear]);

    const activeFromDate =
        dateMode === 'MONTH' ? monthFromDate : dateMode === 'CUSTOM' && isValidReportDate(fromDate) ? fromDate : '';
    const activeToDate =
        dateMode === 'MONTH' ? monthToDate : dateMode === 'CUSTOM' && isValidReportDate(toDate) ? toDate : '';
    const hasDateFilter = Boolean(activeFromDate || activeToDate);

    // Build per-employee summaries respecting department, advanceType, date range, search & status
    const employeeSummaries = useMemo(() => {
        if (dateMode === 'MONTH' && preparationState === 'NOT_CALCULATED') {
            return [];
        }

        const lockedSet = new Set<number>(lockedEmployeeIds);
        const enforceMonthLockedEmp = dateMode === 'MONTH' && preparationState === 'PARTIAL';

        const map = new Map<string, any>();

        const getOrCreate = (rec: AdvancePayment | AdvanceDeduction) => {
            const key = String(rec.emp_pk_id || rec.pr_employee_id);
            if (!map.has(key)) {
                map.set(key, {
                    key,
                    empPkId: Number(rec.emp_pk_id || 0),
                    empId: rec.pr_employee_id,
                    manualEmpId: rec.pr_manual_employee_id || rec.pr_employee_id,
                    name: formatEmployeeName(rec.pr_first_name, rec.pr_middle_name, rec.pr_last_name),
                    departmentId: rec.pr_department_id ? String(rec.pr_department_id) : '',
                    departmentName: rec.pr_department_name || 'Unassigned',
                    openingGiven: 0,
                    openingRecovered: 0,
                    singleGiven: 0,
                    singleRecovered: 0,
                    multipleGiven: 0,
                    multipleRecovered: 0,
                    messFees: 0,
                    periodGiven: 0,
                    periodRecovered: 0,
                    totalGivenAll: 0,
                    totalRecoveredAll: 0,
                    latestDate: '',
                    openingGivenDates: new Set<string>(),
                    givenDates: new Set<string>(),
                    recoveredDates: new Set<string>(),
                    transactions: [] as any[],
                    isCalculated: true,
                });
            }
            return map.get(key);
        };

        for (const p of payments) {
            const cat = classifyAdvanceType(p.pr_advance_type);
            if (advanceTypeFilter !== 'ALL' && cat !== advanceTypeFilter) continue;

            const dKey = toDateKey(p.pr_date_given);
            const amount = Number(p.pr_amount) || 0;
            const entry = getOrCreate(p);

            entry.totalGivenAll += amount;
            if (dKey && (!entry.latestDate || dKey > entry.latestDate)) entry.latestDate = dKey;

            const isBeforeFrom = Boolean(activeFromDate && dKey && dKey < activeFromDate);
            const isAfterTo = Boolean(activeToDate && dKey && dKey > activeToDate);

            if (isBeforeFrom) {
                entry.openingGiven += amount;
                if (dKey) entry.openingGivenDates.add(dKey);
            } else if (!isAfterTo) {
                entry.periodGiven += amount;
                if (dKey) entry.givenDates.add(dKey);
                if (cat === 'MULTIPLE') entry.multipleGiven += amount;
                else entry.singleGiven += amount;

                entry.transactions.push({
                    id: `P-${p.pr_advance_id}`,
                    kind: 'GIVEN',
                    date: dKey,
                    category: formatCategoryLabel(p.pr_advance_type),
                    amount,
                    installments: p.pr_no_of_deductions || null,
                    description: p.pr_description || '-',
                    createdAt: p.pr_created_at,
                });
            }
        }

        for (const d of deductions) {
            const cat = classifyAdvanceType(d.pr_advance_type);
            if (advanceTypeFilter !== 'ALL' && cat !== advanceTypeFilter) continue;

            const dKey = toDateKey(d.pr_from_date);
            const amount = Number(d.pr_amount) || 0;
            const entry = getOrCreate(d);

            if (cat !== 'MESS') {
                entry.totalRecoveredAll += amount;
            }
            if (dKey && (!entry.latestDate || dKey > entry.latestDate)) entry.latestDate = dKey;

            const isBeforeFrom = Boolean(activeFromDate && dKey && dKey < activeFromDate);
            const isAfterTo = Boolean(activeToDate && dKey && dKey > activeToDate);

            if (isBeforeFrom) {
                if (cat !== 'MESS') entry.openingRecovered += amount;
            } else if (!isAfterTo) {
                if (cat === 'MESS') {
                    entry.messFees += amount;
                } else {
                    entry.periodRecovered += amount;
                    if (dKey) entry.recoveredDates.add(dKey);
                    if (cat === 'MULTIPLE') entry.multipleRecovered += amount;
                    else entry.singleRecovered += amount;
                }

                entry.transactions.push({
                    id: `D-${d.pr_deduction_id}`,
                    kind: 'DEDUCTION',
                    date: dKey,
                    category: formatCategoryLabel(d.pr_advance_type),
                    amount,
                    installments: d.pr_no_of_deductions || null,
                    description: d.pr_description || '-',
                    createdAt: d.pr_created_at,
                });
            }
        }

        const list = Array.from(map.values())
            .map(item => {
                const openingBalance = Math.max(0, item.openingGiven - item.openingRecovered);
                const pendingBalance = Math.max(
                    0,
                    hasDateFilter
                        ? openingBalance + item.periodGiven - item.periodRecovered
                        : item.totalGivenAll - item.totalRecoveredAll
                );
                const overallPending = Math.max(0, item.totalGivenAll - item.totalRecoveredAll);
                const status: 'PENDING' | 'SETTLED' = pendingBalance > 0 ? 'PENDING' : 'SETTLED';

                item.transactions.sort((a: any, b: any) => {
                    if (a.date !== b.date) return a.date.localeCompare(b.date);
                    return new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime();
                });

                return {
                    ...item,
                    openingGivenDates: Array.from(item.openingGivenDates as Set<string>).sort(),
                    givenDates: Array.from(item.givenDates as Set<string>).sort(),
                    recoveredDates: Array.from(item.recoveredDates as Set<string>).sort(),
                    openingBalance,
                    pendingBalance,
                    overallPending,
                    status,
                };
            })
            .filter(item => {
                if (enforceMonthLockedEmp && item.empPkId && !lockedSet.has(item.empPkId)) {
                    return false;
                }
                if (hasDateFilter && item.openingBalance === 0 && item.periodGiven === 0 && item.periodRecovered === 0 && item.messFees === 0) {
                    return false;
                }
                if (selectedDepartmentId && item.departmentId !== selectedDepartmentId) return false;
                if (statusFilter !== 'ALL' && item.status !== statusFilter) return false;
                if (searchTerm.trim()) {
                    const matches = matchesEmployeeFilter(
                        {
                            pr_employee_id: item.manualEmpId,
                            id: item.empId,
                            name: item.name,
                            pr_department_name: item.departmentName,
                        },
                        searchTerm,
                        { nameAndIdOnly: true }
                    );
                    if (!matches) return false;
                }
                return true;
            })
            .sort((a, b) => b.pendingBalance - a.pendingBalance || a.name.localeCompare(b.name));

        if (dateMode === 'MONTH' && preparationState === 'PARTIAL' && statusFilter === 'ALL') {
            for (const rem of remainingEmployees) {
                const deptIdStr = rem.pr_department_id ? String(rem.pr_department_id) : '';
                if (selectedDepartmentId && deptIdStr !== selectedDepartmentId) continue;
                if (searchTerm.trim()) {
                    const matches = matchesEmployeeFilter(
                        {
                            pr_employee_id: rem.pr_employee_id,
                            id: rem.emp_db_id,
                            name: rem.employee_name,
                            pr_department_name: rem.pr_department_name,
                        },
                        searchTerm,
                        { nameAndIdOnly: true }
                    );
                    if (!matches) continue;
                }
                list.push({
                    key: `rem-${rem.emp_db_id}`,
                    empPkId: rem.emp_db_id,
                    empId: rem.pr_employee_id,
                    manualEmpId: rem.pr_employee_id,
                    name: rem.employee_name,
                    departmentId: deptIdStr,
                    departmentName: rem.pr_department_name || 'Unassigned',
                    openingGiven: 0,
                    openingRecovered: 0,
                    singleGiven: 0,
                    singleRecovered: 0,
                    multipleGiven: 0,
                    multipleRecovered: 0,
                    messFees: 0,
                    periodGiven: 0,
                    periodRecovered: 0,
                    totalGivenAll: 0,
                    totalRecoveredAll: 0,
                    latestDate: '',
                    openingGivenDates: [],
                    givenDates: [],
                    recoveredDates: [],
                    transactions: [],
                    openingBalance: 0,
                    pendingBalance: 0,
                    overallPending: 0,
                    status: 'NOT_CALCULATED',
                    isCalculated: false,
                });
            }
        }

        return list;
    }, [
        payments,
        deductions,
        advanceTypeFilter,
        activeFromDate,
        activeToDate,
        hasDateFilter,
        selectedDepartmentId,
        statusFilter,
        searchTerm,
        dateMode,
        preparationState,
        lockedEmployeeIds,
        remainingEmployees,
    ]);

    const calculatedEmployeeSummaries = useMemo(
        () => employeeSummaries.filter(e => e.isCalculated !== false),
        [employeeSummaries]
    );

    // Department summary grouped from calculated employeeSummaries
    const departmentSummaries = useMemo(() => {
        const deptMap = new Map<string, any>();
        for (const emp of calculatedEmployeeSummaries) {
            const dKey = emp.departmentId || 'unassigned';
            if (!deptMap.has(dKey)) {
                deptMap.set(dKey, {
                    departmentId: dKey,
                    departmentName: emp.departmentName,
                    employeeCount: 0,
                    pendingEmployees: 0,
                    periodGiven: 0,
                    periodRecovered: 0,
                    messFees: 0,
                    pendingBalance: 0,
                });
            }
            const d = deptMap.get(dKey);
            d.employeeCount += 1;
            if (emp.pendingBalance > 0) d.pendingEmployees += 1;
            d.periodGiven += emp.periodGiven;
            d.periodRecovered += emp.periodRecovered;
            d.messFees += emp.messFees;
            d.pendingBalance += emp.pendingBalance;
        }
        return Array.from(deptMap.values()).sort((a, b) => b.pendingBalance - a.pendingBalance);
    }, [calculatedEmployeeSummaries]);

    const groupedByDepartment = useMemo(() => {
        const groups = new Map<string, {
            departmentId: string;
            departmentName: string;
            employees: any[];
            totalOpening: number;
            totalGiven: number;
            totalRecovered: number;
            totalPending: number;
            totalSingleGiven: number;
            totalSingleRecovered: number;
            totalMultipleGiven: number;
            totalMultipleRecovered: number;
            totalMessFees: number;
        }>();

        for (const emp of employeeSummaries) {
            const dKey = emp.departmentId || 'unassigned';
            if (!groups.has(dKey)) {
                groups.set(dKey, {
                    departmentId: dKey,
                    departmentName: emp.departmentName || 'Unassigned',
                    employees: [],
                    totalOpening: 0,
                    totalGiven: 0,
                    totalRecovered: 0,
                    totalPending: 0,
                    totalSingleGiven: 0,
                    totalSingleRecovered: 0,
                    totalMultipleGiven: 0,
                    totalMultipleRecovered: 0,
                    totalMessFees: 0,
                });
            }
            const g = groups.get(dKey)!;
            g.employees.push(emp);
            if (emp.isCalculated !== false) {
                g.totalOpening += Number(emp.openingBalance) || 0;
                g.totalGiven += Number(emp.periodGiven) || 0;
                g.totalRecovered += Number(emp.periodRecovered) || 0;
                g.totalPending += Number(emp.pendingBalance) || 0;
                g.totalSingleGiven += Number(emp.singleGiven) || 0;
                g.totalSingleRecovered += Number(emp.singleRecovered) || 0;
                g.totalMultipleGiven += Number(emp.multipleGiven) || 0;
                g.totalMultipleRecovered += Number(emp.multipleRecovered) || 0;
                g.totalMessFees += Number(emp.messFees) || 0;
            }
        }

        return Array.from(groups.values())
            .map(g => ({
                ...g,
                employees: [...g.employees].sort((a, b) => {
                    if (a.isCalculated !== false && b.isCalculated === false) return -1;
                    if (a.isCalculated === false && b.isCalculated !== false) return 1;
                    return a.name.localeCompare(b.name);
                }),
            }))
            .sort((a, b) => a.departmentName.localeCompare(b.departmentName));
    }, [employeeSummaries]);

    // Flat chronological transaction log from calculated employeeSummaries
    const transactionLog = useMemo(() => {
        const rows: any[] = [];
        for (const emp of calculatedEmployeeSummaries) {
            for (const tx of emp.transactions) {
                rows.push({
                    ...tx,
                    empKey: emp.key,
                    manualEmpId: emp.manualEmpId,
                    employeeName: emp.name,
                    departmentName: emp.departmentName,
                });
            }
        }
        return rows.sort((a, b) => {
            if (a.date !== b.date) return b.date.localeCompare(a.date);
            return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
        });
    }, [calculatedEmployeeSummaries]);

    // KPI totals
    const kpis = useMemo(() => {
        let totalGiven = 0;
        let totalRecovered = 0;
        let totalPending = 0;
        let totalMessFees = 0;
        let pendingCount = 0;

        for (const emp of calculatedEmployeeSummaries) {
            totalGiven += emp.periodGiven;
            totalRecovered += emp.periodRecovered;
            totalPending += emp.pendingBalance;
            totalMessFees += emp.messFees;
            if (emp.pendingBalance > 0) pendingCount += 1;
        }
        return { totalGiven, totalRecovered, totalPending, totalMessFees, pendingCount, employeeCount: calculatedEmployeeSummaries.length };
    }, [calculatedEmployeeSummaries]);

    const activeLedgerEmployee = useMemo(
        () => employeeSummaries.find(e => e.key === ledgerEmployeeKey) || null,
        [employeeSummaries, ledgerEmployeeKey]
    );

    const activeCompany = useMemo(
        () => companies.find(comp => String(comp.pr_company_id) === String(selectedCompanyId)) || null,
        [companies, selectedCompanyId]
    );

    const activeCompanyName = activeCompany?.pr_company_name || 'All Companies';

    const activeCompanyAddress = useMemo(() => {
        if (!activeCompany) return '';
        const parts: string[] = [];
        const addr1 = String(activeCompany.pr_address_line1 || activeCompany.pr_company_address || '').trim();
        const addr2 = String(activeCompany.pr_address_line2 || activeCompany.pr_company_address_line2 || '').trim();
        if (addr1) parts.push(addr1);
        if (addr2) parts.push(addr2);

        const city = String(activeCompany.pr_city || activeCompany.pr_company_city || '').trim();
        const pin = String(activeCompany.pr_pincode || activeCompany.pr_company_pincode || '').trim();
        if (city && pin) parts.push(`${city} - ${pin}`);
        else if (city) parts.push(city);
        else if (pin) parts.push(pin);

        const district = String(activeCompany.pr_district || activeCompany.pr_company_district || '').trim();
        if (district && district.toLowerCase() !== city.toLowerCase()) parts.push(district);

        const state = String(activeCompany.pr_state || activeCompany.pr_company_state || '').trim();
        if (state) parts.push(state);

        const country = String(activeCompany.pr_country || activeCompany.pr_company_country || '').trim();
        if (country) parts.push(country);

        return parts.join(', ');
    }, [activeCompany]);

    const handleDownloadExcel = async () => {
        if (employeeSummaries.length === 0) {
            await showAlert('No records to export', 'info');
            return;
        }
        const XLSX = await loadXlsx();

        const empSheetData: Record<string, any>[] = [];
        let grandOpening = 0;

        for (const grp of groupedByDepartment) {
            empSheetData.push({
                'S.No': '',
                'Emp ID': '',
                'Employee Name': `DEPARTMENT: ${grp.departmentName.toUpperCase()} (${grp.employees.length})`,
                'Department': '',
                ...(hasDateFilter ? { 'Opening Balance': '' } : {}),
                'Single Adv Given': '',
                'Single Adv Recovered': '',
                'Multiple Adv Given': '',
                'Multiple Adv Recovered': '',
                'Total Given': '',
                'Total Recovered': '',
                'Mess Fees': '',
                'Pending Balance': '',
                'Status': '',
            });

            grp.employees.forEach((e, idx) => {
                const isCalc = e.isCalculated !== false;
                if (isCalc) grandOpening += Number(e.openingBalance) || 0;
                empSheetData.push({
                    'S.No': idx + 1,
                    'Emp ID': e.manualEmpId,
                    'Employee Name': e.name,
                    'Department': e.departmentName,
                    ...(hasDateFilter ? { 'Opening Balance': isCalc ? e.openingBalance : '-' } : {}),
                    'Single Adv Given': isCalc ? e.singleGiven : '-',
                    'Single Adv Recovered': isCalc ? e.singleRecovered : '-',
                    'Multiple Adv Given': isCalc ? e.multipleGiven : '-',
                    'Multiple Adv Recovered': isCalc ? e.multipleRecovered : '-',
                    'Total Given': isCalc ? e.periodGiven : '-',
                    'Total Recovered': isCalc ? e.periodRecovered : '-',
                    'Mess Fees': isCalc ? e.messFees : '-',
                    'Pending Balance': isCalc ? e.pendingBalance : '-',
                    'Status': isCalc ? e.status : 'Still now not calculated on this month',
                });
            });

            empSheetData.push({
                'S.No': '',
                'Emp ID': '',
                'Employee Name': `${grp.departmentName} Subtotal`,
                'Department': '',
                ...(hasDateFilter ? { 'Opening Balance': grp.totalOpening } : {}),
                'Single Adv Given': grp.totalSingleGiven,
                'Single Adv Recovered': grp.totalSingleRecovered,
                'Multiple Adv Given': grp.totalMultipleGiven,
                'Multiple Adv Recovered': grp.totalMultipleRecovered,
                'Total Given': grp.totalGiven,
                'Total Recovered': grp.totalRecovered,
                'Mess Fees': grp.totalMessFees,
                'Pending Balance': grp.totalPending,
                'Status': '',
            });

            empSheetData.push({});
        }

        empSheetData.push({
            'S.No': '',
            'Emp ID': '',
            'Employee Name': 'GRAND TOTAL',
            'Department': '',
            ...(hasDateFilter ? { 'Opening Balance': grandOpening } : {}),
            'Single Adv Given': groupedByDepartment.reduce((s, g) => s + g.totalSingleGiven, 0),
            'Single Adv Recovered': groupedByDepartment.reduce((s, g) => s + g.totalSingleRecovered, 0),
            'Multiple Adv Given': groupedByDepartment.reduce((s, g) => s + g.totalMultipleGiven, 0),
            'Multiple Adv Recovered': groupedByDepartment.reduce((s, g) => s + g.totalMultipleRecovered, 0),
            'Total Given': kpis.totalGiven,
            'Total Recovered': kpis.totalRecovered,
            'Mess Fees': kpis.totalMessFees,
            'Pending Balance': kpis.totalPending,
            'Status': '',
        });

        const deptSheetData = departmentSummaries.map((d, idx) => ({
            'S.No': idx + 1,
            'Department': d.departmentName,
            'Employees': d.employeeCount,
            'Pending Employees': d.pendingEmployees,
            'Total Given': d.periodGiven,
            'Total Recovered': d.periodRecovered,
            'Mess Fees': d.messFees,
            'Pending Balance': d.pendingBalance,
        }));

        const txSheetData = transactionLog.map((t, idx) => ({
            'S.No': idx + 1,
            'Date': formatDisplayDate(t.date),
            'Emp ID': t.manualEmpId,
            'Employee Name': t.employeeName,
            'Department': t.departmentName,
            'Type': t.kind === 'GIVEN' ? 'Advance Given' : 'Deduction',
            'Category': t.category,
            'Amount': t.amount,
            'Description': t.description,
        }));

        const dateSubtitle =
            dateMode === 'MONTH'
                ? `ADVANCE REPORT - ${new Date(reportYear, reportMonth - 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }).toUpperCase()}`
                : hasDateFilter
                  ? `ADVANCE REPORT (${formatDisplayDate(activeFromDate) || 'Start'} TO ${formatDisplayDate(activeToDate) || 'Present'})`
                  : 'ADVANCE REPORT (ALL TIME)';

        const createReportSheet = (
            rows: Record<string, any>[],
            sheetTitle: string,
            fallbackHeaders: string[]
        ) => {
            const headerRows: string[][] = [[activeCompanyName.toUpperCase()]];
            if (activeCompanyAddress) {
                headerRows.push([activeCompanyAddress]);
            }
            headerRows.push([`${dateSubtitle} - ${sheetTitle}`]);
            headerRows.push([]);

            const ws = XLSX.utils.aoa_to_sheet(headerRows);
            const dataOrigin = `A${headerRows.length + 1}`;
            if (rows.length > 0) {
                XLSX.utils.sheet_add_json(ws, rows, { origin: dataOrigin });
            } else {
                XLSX.utils.sheet_add_aoa(ws, [fallbackHeaders], { origin: dataOrigin });
            }

            const colCount = Math.max(
                1,
                rows.length > 0 ? Object.keys(rows[0]).length : fallbackHeaders.length
            );
            ws['!merges'] = Array.from({ length: headerRows.length - 1 }, (_, r) => ({
                s: { r, c: 0 },
                e: { r, c: colCount - 1 },
            }));
            return ws;
        };

        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(
            wb,
            createReportSheet(empSheetData, 'Employee Summary', [
                'S.No',
                'Emp ID',
                'Employee Name',
                'Department',
                ...(hasDateFilter ? ['Opening Balance'] : []),
                'Single Adv Given',
                'Single Adv Recovered',
                'Multiple Adv Given',
                'Multiple Adv Recovered',
                'Total Given',
                'Total Recovered',
                'Mess Fees',
                'Pending Balance',
                'Status',
            ]),
            'Employee Summary'
        );
        XLSX.utils.book_append_sheet(
            wb,
            createReportSheet(deptSheetData, 'Department Summary', [
                'S.No',
                'Department',
                'Employees',
                'Pending Employees',
                'Total Given',
                'Total Recovered',
                'Mess Fees',
                'Pending Balance',
            ]),
            'Department Summary'
        );
        XLSX.utils.book_append_sheet(
            wb,
            createReportSheet(txSheetData, 'Transactions', [
                'S.No',
                'Date',
                'Emp ID',
                'Employee Name',
                'Department',
                'Type',
                'Category',
                'Amount',
                'Description',
            ]),
            'Transactions'
        );

        const now = new Date();
        const dateStamp = `${String(now.getDate()).padStart(2, '0')}-${String(now.getMonth() + 1).padStart(2, '0')}-${now.getFullYear()}`;
        const fileName = `Advance_Report_${activeFromDate || 'All'}_to_${activeToDate || 'Present'}_${dateStamp}.xlsx`;

        try {
            if ((window as any).electronAPI?.saveFile) {
                const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
                const payload = wbout instanceof Uint8Array ? wbout : new Uint8Array(wbout);
                const res = await (window as any).electronAPI.saveFile(fileName, payload);
                if (!res?.success && !res?.canceled) {
                    const msg = String(res?.error || '');
                    if (msg.includes('EBUSY') || msg.toLowerCase().includes('locked')) {
                        await showAlert('This file is currently open in Excel or another program. Please close it or save with a different name.', 'warning');
                    } else {
                        await showAlert('Unable to save the Excel file. Please try saving to a different location or file name.', 'error');
                    }
                }
            } else {
                XLSX.writeFile(wb, fileName);
            }
        } catch (err: any) {
            console.error('Excel export error:', err);
            await showAlert('Unable to export Excel file. Please try again.', 'error');
        }
    };

    const handleDownloadPDF = async () => {
        if (employeeSummaries.length === 0) {
            await showAlert('No records to export', 'info');
            return;
        }
        const { jsPDF, autoTable } = await loadJsPdf();
        const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
        const pageWidth = doc.internal.pageSize.getWidth();
        const pageHeight = doc.internal.pageSize.getHeight();
        const now = new Date();
        const dateStamp = `${String(now.getDate()).padStart(2, '0')}-${String(now.getMonth() + 1).padStart(2, '0')}-${now.getFullYear()}`;
        const timeStamp = now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });

        // Standard Centered Report Header
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(15);
        doc.setTextColor(15, 23, 42);
        doc.text(activeCompanyName.toUpperCase(), pageWidth / 2, 13, { align: 'center' });

        let cursorY = 18.5;
        if (activeCompanyAddress) {
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(8.5);
            doc.setTextColor(100, 116, 139);
            const addrLines = doc.splitTextToSize(activeCompanyAddress, pageWidth - 60);
            doc.text(addrLines, pageWidth / 2, cursorY, { align: 'center' });
            cursorY += addrLines.length * 4 + 1.5;
        }

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10.5);
        doc.setTextColor(51, 65, 85);
        const dateSubtitle =
            dateMode === 'MONTH'
                ? `ADVANCE REPORT - ${new Date(reportYear, reportMonth - 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }).toUpperCase()}`
                : hasDateFilter
                  ? `ADVANCE REPORT (${formatDisplayDate(activeFromDate) || 'Start'} TO ${formatDisplayDate(activeToDate) || 'Present'})`
                  : 'ADVANCE REPORT (ALL TIME)';
        doc.text(dateSubtitle, pageWidth / 2, cursorY, { align: 'center' });
        cursorY += 6;

        const selectedDeptName = selectedDepartmentId
            ? departments.find(d => String(d.pr_department_id) === String(selectedDepartmentId))?.pr_department_name || 'Selected'
            : 'All Departments';

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8.5);
        doc.setTextColor(100, 116, 139);
        doc.text(`Department: ${selectedDeptName}   |   Status: ${statusFilter}`, 14, cursorY);
        doc.text(`Generated: ${dateStamp} ${timeStamp}`, pageWidth - 14, cursorY, { align: 'right' });
        cursorY += 2.5;

        doc.setDrawColor(203, 213, 225);
        doc.setLineWidth(0.3);
        doc.line(14, cursorY, pageWidth - 14, cursorY);
        cursorY += 2.5;

        // Summary Strip
        const totalOpening = employeeSummaries.reduce((sum, e) => sum + (Number(e.openingBalance) || 0), 0);
        doc.setFillColor(248, 250, 252);
        doc.setDrawColor(226, 232, 240);
        doc.roundedRect(14, cursorY, pageWidth - 28, 9, 1.5, 1.5, 'FD');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.setTextColor(30, 41, 59);
        const summaryLine = hasDateFilter
            ? `Employees: ${kpis.employeeCount}     |     Opening: ${formatPdfCurrency(totalOpening)}     |     Given: ${formatPdfCurrency(kpis.totalGiven)}     |     Recovered: ${formatPdfCurrency(kpis.totalRecovered)}     |     Pending Balance: ${formatPdfCurrency(kpis.totalPending)}`
            : `Employees: ${kpis.employeeCount}     |     Total Given: ${formatPdfCurrency(kpis.totalGiven)}     |     Total Recovered: ${formatPdfCurrency(kpis.totalRecovered)}     |     Pending Balance: ${formatPdfCurrency(kpis.totalPending)}`;
        doc.text(summaryLine, pageWidth / 2, cursorY + 5.8, { align: 'center' });
        cursorY += 12;

        const commonTableConfig = {
            startY: cursorY,
            theme: 'grid' as const,
            margin: { left: 14, right: 14, bottom: 16 },
            styles: {
                fontSize: 8.5,
                cellPadding: 2.8,
                lineColor: [226, 232, 240] as [number, number, number],
                lineWidth: 0.2,
                textColor: [30, 41, 59] as [number, number, number],
                valign: 'middle' as const,
            },
            headStyles: {
                fillColor: [30, 41, 59] as [number, number, number],
                textColor: [255, 255, 255] as [number, number, number],
                fontStyle: 'bold' as const,
                fontSize: 8.5,
            },
            alternateRowStyles: {
                fillColor: [248, 250, 252] as [number, number, number],
            },
            didDrawPage: () => {
                doc.setFont('helvetica', 'normal');
                doc.setFontSize(7.5);
                doc.setTextColor(148, 163, 184);
                doc.text('Pay+ Payroll System', 14, pageHeight - 7);
            },
        };

        if (activeTab === 'DEPARTMENT') {
            const rightCols = new Set([4, 5, 6, 7]);
            const centerCols = new Set([0, 2, 3]);
            const totalRowIdx = departmentSummaries.length;

            autoTable(doc, {
                ...commonTableConfig,
                head: [['S.No', 'Department', 'Employees', 'Pending Emp', 'Total Given', 'Total Recovered', 'Mess Fees', 'Pending Balance']],
                body: [
                    ...departmentSummaries.map((d, i) => [
                        i + 1,
                        d.departmentName,
                        d.employeeCount,
                        d.pendingEmployees,
                        formatPdfCurrency(d.periodGiven),
                        formatPdfCurrency(d.periodRecovered),
                        formatPdfCurrency(d.messFees),
                        formatPdfCurrency(d.pendingBalance),
                    ]),
                    [
                        '',
                        'TOTAL',
                        kpis.employeeCount,
                        kpis.pendingCount,
                        formatPdfCurrency(kpis.totalGiven),
                        formatPdfCurrency(kpis.totalRecovered),
                        formatPdfCurrency(kpis.totalMessFees),
                        formatPdfCurrency(kpis.totalPending),
                    ],
                ],
                columnStyles: {
                    0: { halign: 'center', cellWidth: 14 },
                    1: { halign: 'left' },
                    2: { halign: 'center', cellWidth: 24 },
                    3: { halign: 'center', cellWidth: 26 },
                    4: { halign: 'right' },
                    5: { halign: 'right' },
                    6: { halign: 'right' },
                    7: { halign: 'right' },
                },
                didParseCell: data => {
                    if (data.section === 'head') {
                        if (rightCols.has(data.column.index)) data.cell.styles.halign = 'right';
                        else if (centerCols.has(data.column.index)) data.cell.styles.halign = 'center';
                    }
                    if (data.section === 'body' && data.row.index === totalRowIdx) {
                        data.cell.styles.fontStyle = 'bold';
                        data.cell.styles.fillColor = [241, 245, 249];
                        data.cell.styles.textColor = [15, 23, 42];
                    }
                },
            });
        } else if (activeTab === 'TRANSACTIONS') {
            const rightCols = new Set([7]);
            const centerCols = new Set([0, 1, 2, 5]);

            autoTable(doc, {
                ...commonTableConfig,
                head: [['S.No', 'Date', 'Emp ID', 'Employee Name', 'Department', 'Type', 'Category', 'Amount', 'Description']],
                body: transactionLog.map((t, i) => [
                    i + 1,
                    formatDisplayDate(t.date),
                    t.manualEmpId,
                    t.employeeName,
                    t.departmentName,
                    t.kind === 'GIVEN' ? 'Given' : 'Deduction',
                    t.category,
                    formatPdfCurrency(t.amount),
                    t.description,
                ]),
                columnStyles: {
                    0: { halign: 'center', cellWidth: 12 },
                    1: { halign: 'center', cellWidth: 24 },
                    2: { halign: 'center', cellWidth: 18 },
                    5: { halign: 'center', cellWidth: 22 },
                    7: { halign: 'right', cellWidth: 30 },
                },
                didParseCell: data => {
                    if (data.section === 'head') {
                        if (rightCols.has(data.column.index)) data.cell.styles.halign = 'right';
                        else if (centerCols.has(data.column.index)) data.cell.styles.halign = 'center';
                    }
                },
            });
        } else {
            const headers = hasDateFilter
                ? ['S.No', 'Emp ID', 'Employee Name', 'Department', 'Opening', 'Given', 'Recovered', 'Pending', 'Status']
                : ['S.No', 'Emp ID', 'Employee Name', 'Department', 'Single (G / R)', 'Multiple (G / R)', 'Total Given', 'Recovered', 'Pending', 'Status'];

            const colCount = headers.length;
            const body: any[] = [];
            const subtotalRowIdxs = new Set<number>();

            for (const grp of groupedByDepartment) {
                body.push([
                    {
                        content: `${grp.departmentName} (${grp.employees.length} ${grp.employees.length === 1 ? 'Employee' : 'Employees'})`,
                        colSpan: colCount,
                        styles: {
                            fillColor: [224, 231, 255],
                            textColor: [30, 27, 75],
                            fontStyle: 'bold',
                            halign: 'left',
                        },
                    },
                ]);

                grp.employees.forEach((e, i) => {
                    const isCalc = e.isCalculated !== false;
                    if (!isCalc) {
                        body.push([
                            i + 1,
                            e.manualEmpId,
                            e.name,
                            e.departmentName,
                            {
                                content: 'Still now not calculated on this month',
                                colSpan: hasDateFilter ? 5 : 6,
                                styles: { halign: 'center', textColor: [180, 83, 9], fontStyle: 'italic' },
                            },
                        ]);
                        return;
                    }
                    body.push(
                        hasDateFilter
                            ? [
                                  i + 1,
                                  e.manualEmpId,
                                  e.name,
                                  e.departmentName,
                                  formatPdfCurrency(e.openingBalance),
                                  formatPdfCurrency(e.periodGiven),
                                  formatPdfCurrency(e.periodRecovered),
                                  formatPdfCurrency(e.pendingBalance),
                                  e.status,
                              ]
                            : [
                                  i + 1,
                                  e.manualEmpId,
                                  e.name,
                                  e.departmentName,
                                  `${e.singleGiven.toLocaleString('en-IN')} / ${e.singleRecovered.toLocaleString('en-IN')}`,
                                  `${e.multipleGiven.toLocaleString('en-IN')} / ${e.multipleRecovered.toLocaleString('en-IN')}`,
                                  formatPdfCurrency(e.periodGiven),
                                  formatPdfCurrency(e.periodRecovered),
                                  formatPdfCurrency(e.pendingBalance),
                                  e.status,
                              ]
                    );
                });

                subtotalRowIdxs.add(body.length);
                body.push(
                    hasDateFilter
                        ? [
                              '',
                              '',
                              `${grp.departmentName} Subtotal`,
                              '',
                              formatPdfCurrency(grp.totalOpening),
                              formatPdfCurrency(grp.totalGiven),
                              formatPdfCurrency(grp.totalRecovered),
                              formatPdfCurrency(grp.totalPending),
                              '',
                          ]
                        : [
                              '',
                              '',
                              `${grp.departmentName} Subtotal`,
                              '',
                              '',
                              '',
                              formatPdfCurrency(grp.totalGiven),
                              formatPdfCurrency(grp.totalRecovered),
                              formatPdfCurrency(grp.totalPending),
                              '',
                          ]
                );
            }

            const totalRow = hasDateFilter
                ? [
                      '',
                      '',
                      'GRAND TOTAL',
                      '',
                      formatPdfCurrency(totalOpening),
                      formatPdfCurrency(kpis.totalGiven),
                      formatPdfCurrency(kpis.totalRecovered),
                      formatPdfCurrency(kpis.totalPending),
                      '',
                  ]
                : ['', '', 'GRAND TOTAL', '', '', '', formatPdfCurrency(kpis.totalGiven), formatPdfCurrency(kpis.totalRecovered), formatPdfCurrency(kpis.totalPending), ''];

            const rightCols = hasDateFilter ? new Set([4, 5, 6, 7]) : new Set([4, 5, 6, 7, 8]);
            const centerCols = hasDateFilter ? new Set([0, 1, 8]) : new Set([0, 1, 9]);
            const totalRowIdx = body.length;

            autoTable(doc, {
                ...commonTableConfig,
                head: [headers],
                body: [...body, totalRow],
                columnStyles: hasDateFilter
                    ? {
                          0: { halign: 'center', cellWidth: 14 },
                          1: { halign: 'center', cellWidth: 20 },
                          2: { halign: 'left' },
                          3: { halign: 'left' },
                          4: { halign: 'right', cellWidth: 30 },
                          5: { halign: 'right', cellWidth: 30 },
                          6: { halign: 'right', cellWidth: 30 },
                          7: { halign: 'right', cellWidth: 30 },
                          8: { halign: 'center', cellWidth: 24 },
                      }
                    : {
                          0: { halign: 'center', cellWidth: 12 },
                          1: { halign: 'center', cellWidth: 18 },
                          2: { halign: 'left' },
                          3: { halign: 'left' },
                          4: { halign: 'right' },
                          5: { halign: 'right' },
                          6: { halign: 'right' },
                          7: { halign: 'right' },
                          8: { halign: 'right' },
                          9: { halign: 'center', cellWidth: 22 },
                      },
                didParseCell: data => {
                    if (data.section === 'head') {
                        if (rightCols.has(data.column.index)) data.cell.styles.halign = 'right';
                        else if (centerCols.has(data.column.index)) data.cell.styles.halign = 'center';
                    }
                    if (data.section === 'body') {
                        if (subtotalRowIdxs.has(data.row.index)) {
                            data.cell.styles.fontStyle = 'bold';
                            data.cell.styles.fillColor = [248, 250, 252];
                            data.cell.styles.textColor = [51, 65, 85];
                        } else if (data.row.index === totalRowIdx) {
                            data.cell.styles.fontStyle = 'bold';
                            data.cell.styles.fillColor = [241, 245, 249];
                            data.cell.styles.textColor = [15, 23, 42];
                        }
                    }
                },
            });
        }

        // Add Page X of Y footer across all pages
        const totalPages = doc.getNumberOfPages();
        for (let p = 1; p <= totalPages; p++) {
            doc.setPage(p);
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(7.5);
            doc.setTextColor(148, 163, 184);
            doc.text(`Page ${p} of ${totalPages}`, pageWidth - 14, pageHeight - 7, { align: 'right' });
        }

        const fileName = `Advance_Report_${activeFromDate || 'All'}_to_${activeToDate || 'Present'}_${dateStamp}.pdf`;
        try {
            if ((window as any).electronAPI?.saveFile) {
                const pdfBytes = doc.output('arraybuffer');
                const res = await (window as any).electronAPI.saveFile(fileName, new Uint8Array(pdfBytes));
                if (!res?.success && !res?.canceled) {
                    const msg = String(res?.error || '');
                    if (msg.includes('EBUSY') || msg.toLowerCase().includes('locked')) {
                        await showAlert('This file is currently open in a PDF viewer. Please close it or save with a different name.', 'warning');
                    } else {
                        await showAlert('Unable to save the PDF file. Please try saving to a different location or file name.', 'error');
                    }
                }
            } else {
                doc.save(fileName);
            }
        } catch (err: any) {
            console.error('PDF export error:', err);
            await showAlert('Unable to export PDF file. Please try again.', 'error');
        }
    };

    if (!user) return null;

    const canView =
        hasPermission('ADVANCE_REPORT', 'view') ||
        hasPermission('REPORTS', 'view') ||
        hasPermission('ADVANCE_DEDUCTION', 'view') ||
        hasPermission('PAYROLL', 'view');

    if (!canView) {
        return (
            <div className="flex min-h-[500px] items-center justify-center p-8">
                <div className="bg-white text-slate-800 p-8 rounded-2xl border border-slate-200 shadow-sm max-w-md text-center">
                    <div className="w-12 h-12 bg-rose-50 text-rose-600 rounded-full flex items-center justify-center mx-auto mb-3">
                        <AlertCircle className="w-6 h-6" />
                    </div>
                    <h2 className="text-lg font-bold text-slate-900">Access Denied</h2>
                    <p className="text-sm text-slate-500 mt-1">You do not have permission to view the Advance Report.</p>
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-slate-50/70 px-4 py-2 md:px-5 md:py-3 space-y-3">
            {/* Header */}
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 bg-white px-4 py-3 rounded-2xl border border-slate-200/80 shadow-xs">
                <div className="flex items-center gap-3.5">
                    <div className="w-11 h-11 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-sm">
                        <HandCoins className="w-6 h-6" />
                    </div>
                    <div>
                        <h1 className="text-xl font-bold text-slate-900 tracking-tight">Advance Report</h1>
                        <p className="text-xs text-slate-500 mt-0.5">
                            Employee-wise advance ledger, department balances & recovery tracking
                        </p>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                    <button
                        type="button"
                        onClick={handleDownloadExcel}
                        disabled={loading || employeeSummaries.length === 0}
                        className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 disabled:opacity-50 transition-colors cursor-pointer"
                    >
                        <FileSpreadsheet className="w-4 h-4" />
                        Export Excel
                    </button>
                    <button
                        type="button"
                        onClick={handleDownloadPDF}
                        disabled={loading || employeeSummaries.length === 0}
                        className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 shadow-xs disabled:opacity-50 transition-colors cursor-pointer"
                    >
                        <Download className="w-4 h-4" />
                        Export PDF
                    </button>
                </div>
            </div>

            {/* Filters Bar */}
            <div className="bg-white p-3.5 rounded-2xl border border-slate-200/80 shadow-xs">
                <div className="flex flex-wrap items-end gap-3">
                    <div className="w-full sm:w-52">
                        <label className="block text-[11px] font-semibold text-slate-500 uppercase mb-1">Department</label>
                        <select
                            value={selectedDepartmentId}
                            onChange={e => setSelectedDepartmentId(e.target.value)}
                            disabled={isDeptScopedUser}
                            className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-60"
                        >
                            <option value="">All Departments</option>
                            {departments.map(d => (
                                <option key={d.pr_department_id} value={String(d.pr_department_id)}>
                                    {d.pr_department_name}
                                </option>
                            ))}
                        </select>
                    </div>

                    {dateMode === 'MONTH' && (
                        <div className="w-full sm:w-60">
                            <label className="block text-[11px] font-semibold text-slate-500 uppercase mb-1">Select Month & Year</label>
                            <div className="grid grid-cols-2 gap-1.5">
                                <select
                                    value={reportMonth}
                                    onChange={e => setReportMonth(Number(e.target.value))}
                                    className="w-full px-2.5 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                >
                                    {[
                                        'January', 'February', 'March', 'April', 'May', 'June',
                                        'July', 'August', 'September', 'October', 'November', 'December',
                                    ].map((name, idx) => (
                                        <option key={name} value={idx + 1}>
                                            {name}
                                        </option>
                                    ))}
                                </select>
                                <select
                                    value={reportYear}
                                    onChange={e => setReportYear(Number(e.target.value))}
                                    className="w-full px-2.5 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                >
                                    {Array.from({ length: Math.max(1, new Date().getFullYear() - 2020 + 2) }, (_, i) => new Date().getFullYear() + 1 - i).map(yr => (
                                        <option key={yr} value={yr}>
                                            {yr}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        </div>
                    )}

                    {dateMode === 'CUSTOM' && (
                        <>
                            <div className="w-full sm:w-44">
                                <label className="block text-[11px] font-semibold text-slate-500 uppercase mb-1">From Date</label>
                                <div className="relative">
                                    <Calendar className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                                    <input
                                        type="date"
                                        value={fromDate}
                                        min="2000-01-01"
                                        max={activeToDate || '9999-12-31'}
                                        onChange={e => {
                                            const val = e.target.value;
                                            setFromDate(val);
                                            if (!val || isValidReportDate(val)) setFromDateError('');
                                            if (val && toDate && isValidReportDate(val) && isValidReportDate(toDate)) {
                                                setToDateError(toDate < val ? 'To Date cannot be earlier than From Date' : '');
                                            }
                                        }}
                                        onBlur={handleFromDateBlur}
                                        className={`w-full pl-9 pr-3 py-2 text-sm bg-slate-50 border rounded-xl text-slate-800 focus:outline-none focus:ring-2 ${
                                            fromDateError ? 'border-rose-400 focus:ring-rose-500' : 'border-slate-200 focus:ring-indigo-500'
                                        }`}
                                    />
                                </div>
                                {fromDateError && <p className="text-[11px] text-rose-600 mt-1 font-medium">{fromDateError}</p>}
                            </div>

                            <div className="w-full sm:w-44">
                                <label className="block text-[11px] font-semibold text-slate-500 uppercase mb-1">To Date</label>
                                <div className="relative">
                                    <Calendar className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                                    <input
                                        type="date"
                                        value={toDate}
                                        min={activeFromDate || '2000-01-01'}
                                        max="9999-12-31"
                                        onChange={e => {
                                            const val = e.target.value;
                                            setToDate(val);
                                            if (!val) {
                                                setToDateError('');
                                            } else if (isValidReportDate(val)) {
                                                if (fromDate && isValidReportDate(fromDate) && val < fromDate) {
                                                    setToDateError('To Date cannot be earlier than From Date');
                                                } else {
                                                    setToDateError('');
                                                }
                                            }
                                        }}
                                        onBlur={handleToDateBlur}
                                        className={`w-full pl-9 pr-3 py-2 text-sm bg-slate-50 border rounded-xl text-slate-800 focus:outline-none focus:ring-2 ${
                                            toDateError ? 'border-rose-400 focus:ring-rose-500' : 'border-slate-200 focus:ring-indigo-500'
                                        }`}
                                    />
                                </div>
                                {toDateError && <p className="text-[11px] text-rose-600 mt-1 font-medium">{toDateError}</p>}
                            </div>
                        </>
                    )}

                    <div className="w-full sm:w-56">
                        <label className="block text-[11px] font-semibold text-slate-500 uppercase mb-1">Type & Status</label>
                        <div className="grid grid-cols-2 gap-1.5">
                            <select
                                value={advanceTypeFilter}
                                onChange={e => setAdvanceTypeFilter(e.target.value as any)}
                                className="w-full px-2 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            >
                                <option value="ALL">All Types</option>
                                <option value="SINGLE">Single</option>
                                <option value="MULTIPLE">Multiple</option>
                                <option value="MESS">Mess Fees</option>
                            </select>
                            <select
                                value={statusFilter}
                                onChange={e => setStatusFilter(e.target.value as any)}
                                className="w-full px-2 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            >
                                <option value="ALL">All Status</option>
                                <option value="PENDING">Pending</option>
                                <option value="SETTLED">Settled</option>
                            </select>
                        </div>
                    </div>

                    <div className="w-full sm:w-64">
                        <label className="block text-[11px] font-semibold text-slate-500 uppercase mb-1">Search Employee</label>
                        <div className="relative">
                            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                                type="text"
                                value={searchTerm}
                                onChange={e => setSearchTerm(e.target.value)}
                                placeholder="Name or ID..."
                                className="w-full pl-9 pr-8 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                            {searchTerm && (
                                <button
                                    type="button"
                                    onClick={() => setSearchTerm('')}
                                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                                    title="Clear search"
                                >
                                    <X className="w-3.5 h-3.5" />
                                </button>
                            )}
                        </div>
                    </div>

                    <div className="ml-auto inline-flex items-center bg-slate-100 p-1 rounded-xl gap-1">
                        <button
                            type="button"
                            onClick={() => {
                                setDateMode('MONTH');
                                setFromDateError('');
                                setToDateError('');
                            }}
                            className={`px-3.5 py-1.5 rounded-lg text-sm font-semibold transition-colors cursor-pointer ${
                                dateMode === 'MONTH' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                            }`}
                        >
                            Month Report
                        </button>
                        <button
                            type="button"
                            onClick={() => setDateMode('CUSTOM')}
                            className={`px-3.5 py-1.5 rounded-lg text-sm font-semibold transition-colors cursor-pointer ${
                                dateMode === 'CUSTOM' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                            }`}
                        >
                            Custom Date
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                setDateMode('ALL');
                                setFromDate('');
                                setToDate('');
                                setFromDateError('');
                                setToDateError('');
                            }}
                            className={`px-3.5 py-1.5 rounded-lg text-sm font-semibold transition-colors cursor-pointer ${
                                dateMode === 'ALL' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                            }`}
                        >
                            All Time
                        </button>
                    </div>
                </div>
            </div>

            {/* KPI Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs flex items-center justify-between">
                    <div>
                        <p className="text-xs font-medium text-slate-500">Total Advance Given</p>
                        <p className="text-xl font-bold text-slate-900 mt-1">{formatINR(kpis.totalGiven)}</p>
                        <p className="text-[11px] text-slate-400 mt-0.5">{kpis.employeeCount} employees</p>
                    </div>
                    <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
                        <TrendingUp className="w-5 h-5" />
                    </div>
                </div>

                <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs flex items-center justify-between">
                    <div>
                        <p className="text-xs font-medium text-slate-500">Total Recovered</p>
                        <p className="text-xl font-bold text-emerald-600 mt-1">{formatINR(kpis.totalRecovered)}</p>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                            {kpis.totalGiven > 0 ? `${Math.round((kpis.totalRecovered / kpis.totalGiven) * 100)}% recovery` : '0% recovery'}
                        </p>
                    </div>
                    <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                        <TrendingDown className="w-5 h-5" />
                    </div>
                </div>

                <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs flex items-center justify-between">
                    <div>
                        <p className="text-xs font-medium text-slate-500">Pending Balance</p>
                        <p className="text-xl font-bold text-rose-600 mt-1">{formatINR(kpis.totalPending)}</p>
                        <p className="text-[11px] text-slate-400 mt-0.5">{kpis.pendingCount} with pending balance</p>
                    </div>
                    <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center">
                        <Wallet className="w-5 h-5" />
                    </div>
                </div>

                <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs flex items-center justify-between">
                    <div>
                        <p className="text-xs font-medium text-slate-500">Mess Fees Deducted</p>
                        <p className="text-xl font-bold text-indigo-600 mt-1">{formatINR(kpis.totalMessFees)}</p>
                        <p className="text-[11px] text-slate-400 mt-0.5">{transactionLog.length} total transactions</p>
                    </div>
                    <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                        <Receipt className="w-5 h-5" />
                    </div>
                </div>
            </div>

            {/* Tabs + Table Card */}
            <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-200/80 bg-slate-50/50">
                    <div className="flex items-center gap-1.5">
                        <button
                            type="button"
                            onClick={() => setActiveTab('EMPLOYEE')}
                            className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                                activeTab === 'EMPLOYEE'
                                    ? 'bg-indigo-600 text-white shadow-xs'
                                    : 'text-slate-600 hover:bg-slate-100'
                            }`}
                        >
                            <span className="inline-flex items-center gap-1.5">
                                <Users className="w-3.5 h-3.5" />
                                Employee Ledger ({employeeSummaries.length})
                            </span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setActiveTab('DEPARTMENT')}
                            className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                                activeTab === 'DEPARTMENT'
                                    ? 'bg-indigo-600 text-white shadow-xs'
                                    : 'text-slate-600 hover:bg-slate-100'
                            }`}
                        >
                            <span className="inline-flex items-center gap-1.5">
                                <Building2 className="w-3.5 h-3.5" />
                                Department Summary ({departmentSummaries.length})
                            </span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setActiveTab('TRANSACTIONS')}
                            className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                                activeTab === 'TRANSACTIONS'
                                    ? 'bg-indigo-600 text-white shadow-xs'
                                    : 'text-slate-600 hover:bg-slate-100'
                            }`}
                        >
                            <span className="inline-flex items-center gap-1.5">
                                <Receipt className="w-3.5 h-3.5" />
                                Transaction Log ({transactionLog.length})
                            </span>
                        </button>
                    </div>

                    {activeTab === 'EMPLOYEE' && (
                        <p className="text-[11px] text-slate-400">Click any employee row to view detailed ledger</p>
                    )}
                </div>

                {loading ? (
                    <div className="py-16 text-center text-sm text-slate-500">Loading advance report...</div>
                ) : employeeSummaries.length === 0 ? (
                    <div className="py-16 text-center text-sm text-slate-500">
                        {dateMode === 'MONTH' && preparationState === 'NOT_CALCULATED' ? (
                            <div className="space-y-1">
                                <div className="font-semibold text-amber-700">Not Yet calculated on this month</div>
                                <div className="text-xs text-slate-500">
                                    Advance Report for {new Date(reportYear, reportMonth - 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })} will appear once salary is calculated and locked (&ldquo;Yes, Prepare &amp; Lock&rdquo; or Auto Payroll).
                                </div>
                            </div>
                        ) : preparationState === 'NOT_CALCULATED' ? (
                            <div className="font-semibold text-amber-700">Not Yet calculated on this month</div>
                        ) : (
                            'No advance records match the selected filters.'
                        )}
                    </div>
                ) : activeTab === 'EMPLOYEE' ? (
                    <div className="overflow-x-auto">
                        {dateMode === 'MONTH' && preparationState === 'PARTIAL' && (
                            <div className="mx-5 my-3 px-4 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
                                <strong>Partial Salary Preparation:</strong> {prepCounts.lockedCount} employee(s) locked and shown. {prepCounts.remainingCount} remaining employee(s) show <em>&ldquo;Still now not calculated on this month&rdquo;</em> until manual lock or 11:59 PM auto payroll.
                            </div>
                        )}
                        <table className="w-full text-left border-collapse">
                            <thead>
                                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                                    <th className="py-3 px-4">Emp ID</th>
                                    <th className="py-3 px-4">Employee</th>
                                    <th className="py-3 px-4">Department</th>
                                    {hasDateFilter && <th className="py-3 px-4 text-right">Opening</th>}
                                    {!hasDateFilter && <th className="py-3 px-4 text-right">Single (G / R)</th>}
                                    {!hasDateFilter && <th className="py-3 px-4 text-right">Multiple (G / R)</th>}
                                    <th className="py-3 px-4 text-right">Given</th>
                                    <th className="py-3 px-4 text-right">Recovered</th>
                                    <th className="py-3 px-4 text-right">Pending</th>
                                    <th className="py-3 px-4 text-center">Status</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 text-sm">
                                {groupedByDepartment.map(grp => (
                                    <React.Fragment key={grp.departmentId}>
                                        <tr className="bg-indigo-50/70 border-y border-indigo-100">
                                            <td colSpan={hasDateFilter ? 8 : 9} className="py-2.5 px-4">
                                                <div className="flex items-center justify-between">
                                                    <span className="inline-flex items-center gap-2 text-sm font-bold text-indigo-900 uppercase tracking-wide">
                                                        <Building2 className="w-4 h-4 text-indigo-600" />
                                                        {grp.departmentName}
                                                    </span>
                                                    <span className="text-[11px] font-semibold text-indigo-700 bg-white px-2 py-0.5 rounded-full border border-indigo-200">
                                                        {grp.employees.length} {grp.employees.length === 1 ? 'Employee' : 'Employees'}
                                                    </span>
                                                </div>
                                            </td>
                                        </tr>
                                        {grp.employees.map(emp => {
                                            const isCalc = emp.isCalculated !== false;
                                            if (!isCalc) {
                                                return (
                                                    <tr
                                                        key={emp.key}
                                                        className="bg-amber-50/30 transition-colors"
                                                    >
                                                        <td className="py-3 px-4 font-mono text-xs text-slate-600">{emp.manualEmpId}</td>
                                                        <td className="py-3 px-4 font-semibold text-slate-900">{emp.name}</td>
                                                        <td className="py-3 px-4 text-slate-700 text-sm font-medium">{emp.departmentName}</td>
                                                        <td colSpan={hasDateFilter ? 5 : 6} className="py-3 px-4 text-center">
                                                            <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-800 border border-amber-200">
                                                                Still now not calculated on this month
                                                            </span>
                                                        </td>
                                                    </tr>
                                                );
                                            }
                                            return (
                                            <tr
                                                key={emp.key}
                                                onClick={() => setLedgerEmployeeKey(emp.key)}
                                                className="hover:bg-indigo-50/40 transition-colors cursor-pointer"
                                            >
                                                <td className="py-3 px-4 font-mono text-xs text-slate-600">{emp.manualEmpId}</td>
                                                <td className="py-3 px-4 font-semibold text-slate-900">{emp.name}</td>
                                                <td className="py-3 px-4 text-slate-700 text-sm font-medium">{emp.departmentName}</td>
                                                {hasDateFilter && (
                                                    <td className="py-3 px-4 text-right text-slate-700 font-medium">
                                                        <div>{formatINR(emp.openingBalance)}</div>
                                                        {emp.openingBalance > 0 && emp.openingGivenDates?.length > 0 && (
                                                            <div
                                                                className="text-[11px] font-medium text-indigo-600 mt-0.5"
                                                                title={emp.openingGivenDates.map(formatDisplayDate).join(', ')}
                                                            >
                                                                {formatDateList(emp.openingGivenDates)}
                                                            </div>
                                                        )}
                                                    </td>
                                                )}
                                                {!hasDateFilter && (
                                                    <td className="py-3 px-4 text-right text-xs text-slate-600">
                                                        {formatINR(emp.singleGiven)} / {formatINR(emp.singleRecovered)}
                                                    </td>
                                                )}
                                                {!hasDateFilter && (
                                                    <td className="py-3 px-4 text-right text-xs text-slate-600">
                                                        {formatINR(emp.multipleGiven)} / {formatINR(emp.multipleRecovered)}
                                                    </td>
                                                )}
                                                <td className="py-3 px-4 text-right font-medium text-slate-900">
                                                    <div>{formatINR(emp.periodGiven)}</div>
                                                    {emp.periodGiven > 0 && emp.givenDates?.length > 0 && (
                                                        <div
                                                            className="text-[11px] font-medium text-indigo-600 mt-0.5"
                                                            title={emp.givenDates.map(formatDisplayDate).join(', ')}
                                                        >
                                                            {formatDateList(emp.givenDates)}
                                                        </div>
                                                    )}
                                                </td>
                                                <td className="py-3 px-4 text-right font-medium text-emerald-600">
                                                    <div>{formatINR(emp.periodRecovered)}</div>
                                                    {emp.periodRecovered > 0 && emp.recoveredDates?.length > 0 && (
                                                        <div
                                                            className="text-[11px] font-medium text-emerald-700 mt-0.5"
                                                            title={emp.recoveredDates.map(formatDisplayDate).join(', ')}
                                                        >
                                                            {formatDateList(emp.recoveredDates)}
                                                        </div>
                                                    )}
                                                </td>
                                                <td className="py-3 px-4 text-right font-bold text-rose-600">
                                                    {formatINR(emp.pendingBalance)}
                                                </td>
                                                <td className="py-3 px-4 text-center">
                                                    {emp.status === 'PENDING' ? (
                                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                                                            <Clock className="w-3 h-3" />
                                                            Pending
                                                        </span>
                                                    ) : (
                                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                                            <CheckCircle2 className="w-3 h-3" />
                                                            Settled
                                                        </span>
                                                    )}
                                                </td>
                                            </tr>
                                            );
                                        })}
                                        {grp.employees.some((e: any) => e.isCalculated !== false) && (
                                        <tr className="bg-slate-50/90 border-b border-slate-200 text-xs font-bold text-slate-700">
                                            <td colSpan={3} className="py-2.5 px-4 text-right uppercase tracking-wide">
                                                {grp.departmentName} Subtotal
                                            </td>
                                            {hasDateFilter ? (
                                                <td className="py-2.5 px-4 text-right">{formatINR(grp.totalOpening)}</td>
                                            ) : (
                                                <>
                                                    <td className="py-2.5 px-4 text-right text-[11px]">
                                                        {formatINR(grp.totalSingleGiven)} / {formatINR(grp.totalSingleRecovered)}
                                                    </td>
                                                    <td className="py-2.5 px-4 text-right text-[11px]">
                                                        {formatINR(grp.totalMultipleGiven)} / {formatINR(grp.totalMultipleRecovered)}
                                                    </td>
                                                </>
                                            )}
                                            <td className="py-2.5 px-4 text-right">{formatINR(grp.totalGiven)}</td>
                                            <td className="py-2.5 px-4 text-right text-emerald-600">{formatINR(grp.totalRecovered)}</td>
                                            <td className="py-2.5 px-4 text-right text-rose-600">{formatINR(grp.totalPending)}</td>
                                            <td />
                                        </tr>
                                        )}
                                    </React.Fragment>
                                ))}
                            </tbody>
                            <tfoot>
                                <tr className="bg-slate-100 border-t-2 border-slate-300 text-sm font-bold text-slate-900">
                                    <td colSpan={3} className="py-3 px-4 text-right">
                                        GRAND TOTAL
                                    </td>
                                    {hasDateFilter ? (
                                        <td className="py-3 px-4 text-right">
                                            {formatINR(groupedByDepartment.reduce((s, g) => s + g.totalOpening, 0))}
                                        </td>
                                    ) : (
                                        <td colSpan={2} />
                                    )}
                                    <td className="py-3 px-4 text-right">{formatINR(kpis.totalGiven)}</td>
                                    <td className="py-3 px-4 text-right text-emerald-600">{formatINR(kpis.totalRecovered)}</td>
                                    <td className="py-3 px-4 text-right text-rose-600">{formatINR(kpis.totalPending)}</td>
                                    <td />
                                </tr>
                            </tfoot>
                        </table>
                    </div>
                ) : activeTab === 'DEPARTMENT' ? (
                    <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse">
                            <thead>
                                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                                    <th className="py-3 px-4">Department</th>
                                    <th className="py-3 px-4 text-center">Employees</th>
                                    <th className="py-3 px-4 text-center">Pending Employees</th>
                                    <th className="py-3 px-4 text-right">Total Given</th>
                                    <th className="py-3 px-4 text-right">Total Recovered</th>
                                    <th className="py-3 px-4 text-right">Mess Fees</th>
                                    <th className="py-3 px-4 text-right">Pending Balance</th>
                                    <th className="py-3 px-4 text-right">Recovery %</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 text-sm">
                                {departmentSummaries.length === 0 ? (
                                    <tr>
                                        <td colSpan={8} className="py-12 text-center text-sm text-slate-500">
                                            No calculated advance records found for any department in the selected filters.
                                        </td>
                                    </tr>
                                ) : departmentSummaries.map(d => {
                                    const pct = d.periodGiven > 0 ? Math.round((d.periodRecovered / d.periodGiven) * 100) : 0;
                                    return (
                                        <tr key={d.departmentId} className="hover:bg-slate-50/70">
                                            <td className="py-3 px-4 font-semibold text-slate-900">{d.departmentName}</td>
                                            <td className="py-3 px-4 text-center text-slate-600">{d.employeeCount}</td>
                                            <td className="py-3 px-4 text-center text-amber-700 font-medium">{d.pendingEmployees}</td>
                                            <td className="py-3 px-4 text-right font-medium text-slate-900">{formatINR(d.periodGiven)}</td>
                                            <td className="py-3 px-4 text-right font-medium text-emerald-600">{formatINR(d.periodRecovered)}</td>
                                            <td className="py-3 px-4 text-right text-indigo-600">{formatINR(d.messFees)}</td>
                                            <td className="py-3 px-4 text-right font-bold text-rose-600">{formatINR(d.pendingBalance)}</td>
                                            <td className="py-3 px-4 text-right text-xs font-semibold text-slate-600">{pct}%</td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse">
                            <thead>
                                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                                    <th className="py-3 px-4">Date</th>
                                    <th className="py-3 px-4">Emp ID</th>
                                    <th className="py-3 px-4">Employee</th>
                                    <th className="py-3 px-4">Department</th>
                                    <th className="py-3 px-4">Type</th>
                                    <th className="py-3 px-4">Category</th>
                                    <th className="py-3 px-4 text-right">Amount</th>
                                    <th className="py-3 px-4">Description</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 text-sm">
                                {transactionLog.length === 0 ? (
                                    <tr>
                                        <td colSpan={8} className="py-12 text-center text-sm text-slate-500">
                                            No calculated advance transactions found in the selected filters.
                                        </td>
                                    </tr>
                                ) : transactionLog.map(tx => (
                                    <tr key={tx.id} className="hover:bg-slate-50/70">
                                        <td className="py-3 px-4 text-xs font-medium text-slate-700 whitespace-nowrap">
                                            {formatDisplayDate(tx.date)}
                                        </td>
                                        <td className="py-3 px-4 font-mono text-xs text-slate-600">{tx.manualEmpId}</td>
                                        <td className="py-3 px-4 font-semibold text-slate-900">{tx.employeeName}</td>
                                        <td className="py-3 px-4 text-xs text-slate-600">{tx.departmentName}</td>
                                        <td className="py-3 px-4">
                                            {tx.kind === 'GIVEN' ? (
                                                <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 bg-amber-50 px-2 py-0.5 rounded-md">
                                                    <ArrowUpRight className="w-3.5 h-3.5" />
                                                    Given
                                                </span>
                                            ) : (
                                                <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md">
                                                    <ArrowDownRight className="w-3.5 h-3.5" />
                                                    Deduction
                                                </span>
                                            )}
                                        </td>
                                        <td className="py-3 px-4 text-xs text-slate-600">{tx.category}</td>
                                        <td className="py-3 px-4 text-right font-semibold text-slate-900">{formatINR(tx.amount)}</td>
                                        <td className="py-3 px-4 text-xs text-slate-500 max-w-xs truncate">{tx.description}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {/* Employee Ledger Modal */}
            {activeLedgerEmployee && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
                    <div className="bg-white rounded-2xl shadow-xl border border-slate-200 w-full max-w-3xl max-h-[85vh] flex flex-col overflow-hidden">
                        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 bg-slate-50">
                            <div>
                                <h3 className="text-base font-bold text-slate-900">
                                    {activeLedgerEmployee.name}{' '}
                                    <span className="text-xs font-mono font-normal text-slate-500">
                                        ({activeLedgerEmployee.manualEmpId})
                                    </span>
                                </h3>
                                <p className="text-xs text-slate-500 mt-0.5">
                                    {activeLedgerEmployee.departmentName} • Pending Balance:{' '}
                                    <span className="font-bold text-rose-600">
                                        {formatINR(activeLedgerEmployee.pendingBalance)}
                                    </span>
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setLedgerEmployeeKey(null)}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 cursor-pointer"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        <div className="overflow-y-auto p-5">
                            {activeLedgerEmployee.transactions.length === 0 ? (
                                <p className="text-sm text-slate-500 text-center py-8">No transactions in selected period.</p>
                            ) : (
                                <table className="w-full text-left border-collapse text-sm">
                                    <thead>
                                        <tr className="border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase">
                                            <th className="py-2 px-3">Date</th>
                                            <th className="py-2 px-3">Type</th>
                                            <th className="py-2 px-3">Category</th>
                                            <th className="py-2 px-3 text-right">Given</th>
                                            <th className="py-2 px-3 text-right">Deducted</th>
                                            <th className="py-2 px-3 text-right">Running Bal</th>
                                            <th className="py-2 px-3">Remarks</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100">
                                        {(() => {
                                            let running = activeLedgerEmployee.openingBalance;
                                            return activeLedgerEmployee.transactions.map((tx: any) => {
                                                if (tx.kind === 'GIVEN') running += tx.amount;
                                                else if (tx.category !== 'Mess Fees') running = Math.max(0, running - tx.amount);
                                                return (
                                                    <tr key={tx.id}>
                                                        <td className="py-2.5 px-3 text-xs text-slate-700 whitespace-nowrap">
                                                            {formatDisplayDate(tx.date)}
                                                        </td>
                                                        <td className="py-2.5 px-3 text-xs font-semibold">
                                                            {tx.kind === 'GIVEN' ? (
                                                                <span className="text-amber-700">Given</span>
                                                            ) : (
                                                                <span className="text-emerald-700">Deduction</span>
                                                            )}
                                                        </td>
                                                        <td className="py-2.5 px-3 text-xs text-slate-600">{tx.category}</td>
                                                        <td className="py-2.5 px-3 text-right text-amber-700 font-medium">
                                                            {tx.kind === 'GIVEN' ? formatINR(tx.amount) : '-'}
                                                        </td>
                                                        <td className="py-2.5 px-3 text-right text-emerald-600 font-medium">
                                                            {tx.kind === 'DEDUCTION' ? formatINR(tx.amount) : '-'}
                                                        </td>
                                                        <td className="py-2.5 px-3 text-right font-bold text-slate-900">
                                                            {formatINR(running)}
                                                        </td>
                                                        <td className="py-2.5 px-3 text-xs text-slate-500">{tx.description}</td>
                                                    </tr>
                                                );
                                            });
                                        })()}
                                    </tbody>
                                </table>
                            )}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
