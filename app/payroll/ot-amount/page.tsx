'use client';

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { formatHalfDayLabel } from '@/lib/half-day-session';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { resolveActiveCompany } from '@/app/utils/companyHelper';
import { fetchWithCache } from '@/lib/apiCache';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { useModal } from '@/components/ModalProvider';
import { matchesEmployeeFilter, getEmployeeDisplayName } from '@/lib/utils/employeeFilter';
import { loadJsPdf, loadStyledXlsx } from '@/lib/lazy-export-libs';
import { formatHoursToHM } from '@/lib/centralized-ot-calculator';
import {
    Clock,
    Search,
    X,
    Download,
    FileSpreadsheet,
    ArrowLeft,
    ChevronDown,
    Users,
    Calendar,
    ChevronRight,
    CheckCircle2,
    Ban,
    IndianRupee
} from 'lucide-react';

interface EmployeeSummaryRow {
    id: number;
    pr_employee_id: number;
    pr_first_name: string;
    pr_middle_name?: string;
    pr_last_name?: string;
    pr_department_name: string;
    pr_subcategory_name?: string;
    pr_designation_name?: string;
    pr_ot_applicable?: string | null;
    assignedMonthsCount: number;
    calculatedMonthsCount?: number;
    hasRemainingUncalculated?: boolean;
    totalMonthsCount: number;
    totalOtHours: number;
    totalOtMinutes: number;
    totalOtAmount: number;
    paidOtAmount?: number;
    remainingOtAmount?: number;
    otRatePerHour: number;
    hasSplitRates: boolean;
    appliedRates: number[];
    monthsData?: OTData[];
}

interface OverviewDisplayRow {
    rowKey: string;
    emp: EmployeeSummaryRow;
    month: string;
    hasOt: boolean;
    isCalculated: boolean;
    otStatus: string;
    otStatusLabel: string;
    otRatePerHour: number;
    hasSplitRates: boolean;
    otMinutes: number;
    otHours: number;
    otAmount: number;
}

interface DailyOTDetail {
    date: string;
    checkIn: string | null;
    checkOut: string | null;
    workHours?: number;
    otHours: number;
    otMinutes?: number;
    rawOtHours?: number;
    rawOtMinutes?: number;
    otRatePerHour?: number;
    otAmount?: number;
    status: string;
    remarks?: string;
}

interface OTData {
    month: string;
    otAmount: number;
    otHours: number;
    otMinutes?: number;
    eligibleOtHours?: number;
    otRatePerHour?: number;
    hasSplitRates?: boolean;
    appliedRates?: number[];
    is_ot_assigned?: boolean;
    is_calculated?: boolean;
    month_has_any_locked?: boolean;
    ot_status?: string;
    ot_status_label?: string;
    ot_message?: string;
    dailyDetails?: DailyOTDetail[];
}

interface Department {
    pr_department_id: number;
    pr_department_name: string;
}

interface Subdepartment {
    pr_subcategory_id: number;
    pr_subcategory_name: string;
}

interface ElectronWindow extends Window {
    electronAPI?: {
        saveFile?: (fileName: string, data: Uint8Array) => void;
    };
}

function saveExportedFile(fileName: string, buffer: ArrayBuffer | Uint8Array): boolean {
    const win = window as ElectronWindow;
    if (win.electronAPI?.saveFile) {
        const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
        win.electronAPI.saveFile(fileName, bytes);
        return true;
    }
    return false;
}

interface MonthPickerProps {
    label: string;
    value: string; // "YYYY-MM"
    onChange: (value: string) => void;
}

function MonthPicker({ label, value, onChange }: MonthPickerProps) {
    const [isOpen, setIsOpen] = useState(false);
    const [year, month] = value.split('-').map(Number);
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

    const formattedValue = new Date(year, month - 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const yearOptions = Array.from({ length: 21 }, (_, i) => new Date().getFullYear() - 10 + i);

    return (
        <div className="relative" ref={containerRef}>
            <label className="block text-[11px] font-semibold text-slate-600 uppercase tracking-wider mb-1">
                {label}
            </label>
            <button
                type="button"
                onClick={() => setIsOpen(!isOpen)}
                className="w-full h-9 flex items-center justify-between px-3 border border-slate-200 rounded-lg bg-slate-50 hover:bg-white hover:border-slate-300 focus:outline-none focus:ring-2 focus:ring-indigo-500 transition-colors text-left text-slate-800 text-sm cursor-pointer"
            >
                <span className="font-medium truncate">{formattedValue}</span>
                <Calendar className="h-4 w-4 text-slate-400 shrink-0 ml-2" />
            </button>

            {isOpen && (
                <div className="absolute z-50 mt-2 w-72 bg-white border border-slate-200 rounded-xl shadow-xl p-4">
                    <div className="flex items-center justify-between mb-4 border-b border-slate-100 pb-2">
                        <button
                            type="button"
                            onClick={() => setCurrentYear(prev => prev - 1)}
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
                            {yearOptions.map(y => (
                                <option key={y} value={y}>{y}</option>
                            ))}
                        </select>

                        <button
                            type="button"
                            onClick={() => setCurrentYear(prev => prev + 1)}
                            className="p-1.5 hover:bg-slate-100 rounded-lg text-slate-600 transition-colors cursor-pointer"
                        >
                            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                            </svg>
                        </button>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                        {months.map((m) => {
                            const isSelected = year === currentYear && String(month).padStart(2, '0') === m.value;
                            return (
                                <button
                                    key={m.value}
                                    type="button"
                                    onClick={() => handleMonthSelect(m.value)}
                                    className={`py-2 px-1.5 text-sm font-bold rounded-lg transition-all cursor-pointer ${isSelected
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

const roundCurrency = (val: number) =>
    Math.round((Number(val || 0) + Number.EPSILON) * 100) / 100;

const formatINR = (val: number) =>
    `₹${roundCurrency(val).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const formatRs = (val: number) =>
    `Rs. ${roundCurrency(val).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const getDailyRowDerived = (monthData: OTData, day: DailyOTDetail) => {
    const eligibleHours = monthData.eligibleOtHours !== undefined ? monthData.eligibleOtHours : monthData.otHours;
    const fallbackRate = (monthData.otRatePerHour && monthData.otRatePerHour > 0)
        ? monthData.otRatePerHour
        : (eligibleHours > 0 ? (monthData.otAmount / eligibleHours) : 0);
    const hourlyRate = (day.otRatePerHour && day.otRatePerHour > 0) ? day.otRatePerHour : fallbackRate;
    const dailyAmount = roundCurrency(day.otAmount !== undefined ? day.otAmount : (day.otHours * hourlyRate));
    const rawOtMins = day.rawOtMinutes ?? Math.round((day.rawOtHours ?? day.otHours) * 60);
    const eligOtMins = day.otMinutes ?? Math.round((day.otHours || 0) * 60);
    const workHours = day.workHours !== undefined ? day.workHours : 0;
    const statusLabel = day.status === 'HALF_DAY'
        ? formatHalfDayLabel(day.status, day.checkIn, day.checkOut)
        : (day.status || 'PRESENT');

    return {
        hourlyRate,
        dailyAmount,
        rawOtMins,
        eligOtMins,
        workHours,
        statusLabel,
    };
};

const getMonthTotalAmount = (monthData: OTData): number => {
    if (monthData.otAmount > 0) {
        return roundCurrency(monthData.otAmount);
    }
    if (!monthData.dailyDetails || monthData.dailyDetails.length === 0) {
        return 0;
    }
    const dailySum = monthData.dailyDetails.reduce(
        (sum, d) => sum + getDailyRowDerived(monthData, d).dailyAmount,
        0
    );
    return roundCurrency(dailySum);
};

const formatMonthLabel = (monthStr: string) => {
    if (!monthStr || !monthStr.includes('-')) return monthStr;
    const [year, month] = monthStr.split('-');
    const date = new Date(parseInt(year, 10), parseInt(month, 10) - 1);
    return date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
};

const formatMonthShort = (monthStr: string) => {
    if (!monthStr || !monthStr.includes('-')) return monthStr;
    const [year, month] = monthStr.split('-');
    const date = new Date(parseInt(year, 10), parseInt(month, 10) - 1);
    return date.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
};

const formatOverviewPeriodLabel = (fromStr: string, toStr: string) => {
    const [effFrom, effTo] = fromStr <= toStr ? [fromStr, toStr] : [toStr, fromStr];
    return effFrom === effTo
        ? formatMonthLabel(effFrom)
        : `${formatMonthLabel(effFrom)} – ${formatMonthLabel(effTo)}`;
};

const flattenSummaryRows = (
    summaries: EmployeeSummaryRow[],
    fromStr: string,
    toStr: string
): OverviewDisplayRow[] => {
    const [effFrom, effTo] = fromStr <= toStr ? [fromStr, toStr] : [toStr, fromStr];
    const isMultiMonthRange = effFrom !== effTo;
    const rows: OverviewDisplayRow[] = [];

    for (const emp of summaries) {
        const monthsList = Array.isArray(emp.monthsData) ? emp.monthsData : [];
        if (isMultiMonthRange && monthsList.length > 0) {
            for (const m of monthsList) {
                const otMins = m.otMinutes ?? Math.round((m.otHours || 0) * 60);
                const isCalc = m.is_calculated !== false;
                rows.push({
                    rowKey: `${emp.id}-${m.month}`,
                    emp,
                    month: m.month,
                    hasOt: isCalc && m.is_ot_assigned === true,
                    isCalculated: isCalc,
                    otStatus: m.ot_status || (isCalc ? (m.is_ot_assigned ? 'ASSIGNED_HOURS' : 'NOT_ASSIGNED') : 'STILL_NOT_CALCULATED'),
                    otStatusLabel: m.ot_status_label || (isCalc ? (m.is_ot_assigned ? 'Assigned' : 'Not Assigned') : 'Still now not calculated on this month'),
                    otRatePerHour: isCalc ? (m.otRatePerHour || 0) : 0,
                    hasSplitRates: isCalc && Boolean(m.hasSplitRates),
                    otMinutes: isCalc ? otMins : 0,
                    otHours: isCalc ? (m.otHours || 0) : 0,
                    otAmount: isCalc ? roundCurrency(m.otAmount || 0) : 0,
                });
            }
        } else {
            const singleMonthData = monthsList.length === 1 ? monthsList[0] : null;
            const isCalc = singleMonthData ? singleMonthData.is_calculated !== false : (emp.calculatedMonthsCount ?? 1) > 0;
            const otMins = singleMonthData
                ? (singleMonthData.otMinutes ?? Math.round((singleMonthData.otHours || 0) * 60))
                : (emp.totalOtMinutes || 0);
            const otAmt = singleMonthData
                ? roundCurrency(singleMonthData.otAmount || 0)
                : roundCurrency(emp.totalOtAmount || 0);
            rows.push({
                rowKey: `${emp.id}-${effFrom}`,
                emp,
                month: singleMonthData?.month || effFrom,
                hasOt: isCalc && (singleMonthData ? singleMonthData.is_ot_assigned === true : emp.assignedMonthsCount > 0),
                isCalculated: isCalc,
                otStatus: singleMonthData?.ot_status || (isCalc ? (emp.assignedMonthsCount > 0 ? 'ASSIGNED_HOURS' : 'NOT_ASSIGNED') : 'STILL_NOT_CALCULATED'),
                otStatusLabel: singleMonthData?.ot_status_label || (isCalc ? (emp.assignedMonthsCount > 0 ? 'Assigned' : 'Not Assigned') : 'Still now not calculated on this month'),
                otRatePerHour: isCalc ? (singleMonthData ? (singleMonthData.otRatePerHour || 0) : (emp.otRatePerHour || 0)) : 0,
                hasSplitRates: isCalc && (singleMonthData ? Boolean(singleMonthData.hasSplitRates) : Boolean(emp.hasSplitRates)),
                otMinutes: isCalc ? otMins : 0,
                otHours: isCalc ? (singleMonthData ? (singleMonthData.otHours || 0) : (emp.totalOtHours || 0)) : 0,
                otAmount: isCalc ? otAmt : 0,
            });
        }
    }

    return rows;
};

const getMonthOffsetStr = (offsetMonths: number) => {
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() + offsetMonths);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

export default function OTReportPage() {
    const { hasPermission } = usePermissions();
    const { showAlert } = useModal();

    const searchInputRef = useRef<HTMLInputElement>(null);
    const searchContainerRef = useRef<HTMLDivElement>(null);
    const subdepartmentSelectRef = useRef<HTMLSelectElement>(null);
    const summarySeqRef = useRef<number>(0);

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

    const [companyName, setCompanyName] = useState<string>(() => {
        if (typeof window !== 'undefined') {
            try {
                const savedBiz = localStorage.getItem('selectedBusiness');
                if (savedBiz) {
                    const parsed = JSON.parse(savedBiz);
                    if (parsed?.pr_company_name || parsed?.name || parsed?.companyName) {
                        return String(parsed.pr_company_name || parsed.name || parsed.companyName);
                    }
                }
                const savedSidebar = localStorage.getItem('sidebar-company-info');
                if (savedSidebar) {
                    const parsed = JSON.parse(savedSidebar);
                    if (parsed?.pr_company_name || parsed?.name || parsed?.companyName) {
                        return String(parsed.pr_company_name || parsed.name || parsed.companyName);
                    }
                }
            } catch {}
        }
        return 'Company';
    });

    const [companyLogoUrl, setCompanyLogoUrl] = useState<string>(() => {
        if (typeof window !== 'undefined') {
            try {
                const savedBiz = localStorage.getItem('selectedBusiness');
                if (savedBiz) {
                    const parsed = JSON.parse(savedBiz);
                    if (parsed?.pr_logo_url || parsed?.logo_url) {
                        return String(parsed.pr_logo_url || parsed.logo_url);
                    }
                }
                const savedSidebar = localStorage.getItem('sidebar-company-info');
                if (savedSidebar) {
                    const parsed = JSON.parse(savedSidebar);
                    if (parsed?.pr_logo_url || parsed?.logo_url) {
                        return String(parsed.pr_logo_url || parsed.logo_url);
                    }
                }
            } catch {}
        }
        return '';
    });

    const [allSummaries, setAllSummaries] = useState<EmployeeSummaryRow[]>([]);
    const [allEmployeeOptions, setAllEmployeeOptions] = useState<EmployeeSummaryRow[]>([]);
    const [loadingSummary, setLoadingSummary] = useState<boolean>(true);
    const [summaryError, setSummaryError] = useState<string | null>(null);
    const [preparationState, setPreparationState] = useState<'NOT_CALCULATED' | 'PARTIAL' | 'COMPLETED'>('NOT_CALCULATED');
    const [prepCounts, setPrepCounts] = useState<{ lockedCount: number; remainingCount: number; totalEligibleCount: number }>({
        lockedCount: 0,
        remainingCount: 0,
        totalEligibleCount: 0,
    });

    const [currentPage, setCurrentPage] = useState<number>(1);
    const [pageSize, setPageSize] = useState<number>(20);
    const [totalEmployees, setTotalEmployees] = useState<number>(0);
    const [totalPages, setTotalPages] = useState<number>(1);

    const [departments, setDepartments] = useState<Department[]>([]);
    const [selectedDepartment, setSelectedDepartment] = useState<string>('');
    const [subdepartments, setSubdepartments] = useState<Subdepartment[]>([]);
    const [selectedSubdepartment, setSelectedSubdepartment] = useState<string>('');
    const [otStatusFilter, setOtStatusFilter] = useState<'ALL' | 'WITH_OT' | 'NO_OT'>('ALL');

    const [searchQuery, setSearchQuery] = useState('');
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [showSuggestions, setShowSuggestions] = useState(false);
    const [highlightedEmpIdx, setHighlightedEmpIdx] = useState<number>(-1);

    const [selectedEmployee, setSelectedEmployee] = useState<EmployeeSummaryRow | null>(null);
    const [otData, setOtData] = useState<OTData[]>([]);
    const [loadingDetail, setLoadingDetail] = useState<boolean>(false);
    const [detailError, setDetailError] = useState<string | null>(null);
    const [selectedMonthKey, setSelectedMonthKey] = useState<string | null>(null);
    const [showUnassignedMonths, setShowUnassignedMonths] = useState<boolean>(false);

    const [overviewFromMonth, setOverviewFromMonth] = useState<string>(() => getMonthOffsetStr(0));
    const [overviewToMonth, setOverviewToMonth] = useState<string>(() => getMonthOffsetStr(0));
    const [fromMonth, setFromMonth] = useState<string>(() => `${new Date().getFullYear()}-01`);
    const [toMonth, setToMonth] = useState<string>(() => getMonthOffsetStr(0));

    // Keep company synced if user switches company in sidebar/topbar
    useEffect(() => {
        fetchWithCache('/api/company')
            .then((res) => {
                if (res?.success && Array.isArray(res.data)) {
                    const resolved = resolveActiveCompany(res.data);
                    if (resolved?.pr_company_name) {
                        setCompanyName(String(resolved.pr_company_name));
                    }
                    if (resolved?.pr_logo_url) {
                        setCompanyLogoUrl(String(resolved.pr_logo_url));
                    }
                }
            })
            .catch(() => {});

        const handleCompanySwitched = (event: Event) => {
            const detail = (event as CustomEvent<{ id?: number | string; pr_company_id?: number | string; pr_company_name?: string; name?: string; companyName?: string; pr_logo_url?: string; logo_url?: string }>).detail;
            const newId = detail?.id || detail?.pr_company_id;
            const newName = detail?.pr_company_name || detail?.name || detail?.companyName;
            const newLogo = detail?.pr_logo_url || detail?.logo_url;
            if (newName) setCompanyName(String(newName));
            if (newLogo !== undefined) setCompanyLogoUrl(String(newLogo || ''));
            if (newId) {
                setSelectedCompanyId(String(newId));
                setSelectedEmployee(null);
                setSearchQuery('');
                setDebouncedSearch('');
                setCurrentPage(1);
            }
        };
        window.addEventListener('company-switched', handleCompanySwitched);
        return () => window.removeEventListener('company-switched', handleCompanySwitched);
    }, []);

    // Debounce search input for backend paginated queries when in overview mode
    useEffect(() => {
        if (selectedEmployee) return;
        const timer = setTimeout(() => {
            setDebouncedSearch(searchQuery.trim());
            setCurrentPage(1);
        }, 250);
        return () => clearTimeout(timer);
    }, [searchQuery, selectedEmployee]);

    // Close employee dropdown on outside click
    useEffect(() => {
        function handleClickOutside(event: MouseEvent) {
            if (searchContainerRef.current && !searchContainerRef.current.contains(event.target as Node)) {
                setShowSuggestions(false);
            }
        }
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    const fetchDepartments = useCallback(async () => {
        try {
            const url = selectedCompanyId ? `/api/department?companyId=${selectedCompanyId}` : '/api/department';
            const response = await authenticatedFetch(url);
            const result = await response.json();
            if (result.success) {
                setDepartments(result.data || []);
            }
        } catch (error) {
            console.error('Error fetching departments:', error);
        }
    }, [selectedCompanyId]);

    useEffect(() => {
        fetchDepartments();
    }, [fetchDepartments]);

    useEffect(() => {
        const selectedDeptObj = departments.find(d => d.pr_department_name === selectedDepartment);
        const selectedDeptId = selectedDeptObj ? selectedDeptObj.pr_department_id : null;

        if (selectedDeptId) {
            authenticatedFetch(`/api/department-subcategory?department_id=${selectedDeptId}`)
                .then(r => r.json())
                .then(data => {
                    if (data?.success) {
                        setSubdepartments(data.data || []);
                    } else {
                        setSubdepartments([]);
                    }
                })
                .catch(error => {
                    console.error('Failed to fetch sub-departments:', error);
                    setSubdepartments([]);
                });
        } else {
            setSubdepartments([]);
        }
        setSelectedSubdepartment('');
    }, [selectedDepartment, departments]);

    const fetchEmployeeOptions = useCallback(async () => {
        try {
            const params = new URLSearchParams();
            params.set('exclude_photo', 'true');
            if (selectedCompanyId) params.set('companyId', selectedCompanyId);
            params.set('t', String(Date.now()));
            const response = await authenticatedFetch(`/api/employee?${params.toString()}`, { cache: 'no-store' });
            const result = await response.json();
            if (result.success) {
                setAllEmployeeOptions(result.data || []);
            }
        } catch (error) {
            console.error('Error fetching employee options:', error);
        }
    }, [selectedCompanyId]);

    useEffect(() => {
        fetchEmployeeOptions();
    }, [fetchEmployeeOptions]);

    const buildOverviewParams = useCallback((overrides?: { limit?: string | number; page?: number }) => {
        const params = new URLSearchParams();
        const [effFrom, effTo] = overviewFromMonth <= overviewToMonth
            ? [overviewFromMonth, overviewToMonth]
            : [overviewToMonth, overviewFromMonth];
        params.set('fromMonth', effFrom);
        params.set('toMonth', effTo);
        params.set('page', String(overrides?.page ?? currentPage));
        params.set('limit', String(overrides?.limit ?? pageSize));
        if (selectedCompanyId) params.set('companyId', selectedCompanyId);
        if (selectedDepartment) params.set('department', selectedDepartment);
        if (selectedSubdepartment) params.set('subdepartment', selectedSubdepartment);
        if (otStatusFilter !== 'ALL') params.set('otStatus', otStatusFilter);
        if (debouncedSearch) params.set('search', debouncedSearch);
        params.set('t', String(Date.now()));
        return params;
    }, [overviewFromMonth, overviewToMonth, currentPage, pageSize, selectedCompanyId, selectedDepartment, selectedSubdepartment, otStatusFilter, debouncedSearch]);

    const fetchAllEmployeesOT = useCallback(async () => {
        const seq = ++summarySeqRef.current;
        setLoadingSummary(true);
        setSummaryError(null);
        try {
            const params = buildOverviewParams();
            const response = await authenticatedFetch(`/api/payroll/ot-amount?${params.toString()}`, { cache: 'no-store' });
            const result = await response.json();
            if (seq !== summarySeqRef.current) return;

            if (result.success) {
                setAllSummaries(result.data || []);
                setTotalEmployees(Number(result.total ?? (result.data?.length || 0)));
                setTotalPages(Math.max(1, Number(result.totalPages ?? 1)));
                setPreparationState(result.preparationState || (result.data?.length ? 'COMPLETED' : 'NOT_CALCULATED'));
                setPrepCounts({
                    lockedCount: Number(result.lockedCount || 0),
                    remainingCount: Number(result.remainingCount || 0),
                    totalEligibleCount: Number(result.totalEligibleCount || 0),
                });
            } else {
                setSummaryError(result.message || 'Failed to load OT report');
                setPreparationState('NOT_CALCULATED');
                setPrepCounts({ lockedCount: 0, remainingCount: 0, totalEligibleCount: 0 });
            }
        } catch (err: unknown) {
            if (seq !== summarySeqRef.current) return;
            setSummaryError(err instanceof Error ? err.message : 'Error loading OT report');
        } finally {
            if (seq === summarySeqRef.current) {
                setLoadingSummary(false);
            }
        }
    }, [buildOverviewParams]);

    const fetchEmployeeOTDetail = useCallback(async (employeeId: number, from?: string, to?: string, preferredMonth?: string) => {
        setLoadingDetail(true);
        setDetailError(null);
        try {
            const params = new URLSearchParams();
            params.set('employeeId', String(employeeId));
            params.set('fromMonth', from || fromMonth);
            params.set('toMonth', to || toMonth);
            params.set('t', String(Date.now()));

            const response = await authenticatedFetch(`/api/payroll/ot-amount?${params.toString()}`, { cache: 'no-store' });
            const result = await response.json();

            if (result.success) {
                const rows: OTData[] = result.data || [];
                setOtData(rows);
                const preferred = preferredMonth
                    ? rows.find(d => d.month === preferredMonth && d.is_ot_assigned === true)
                    : null;
                // Auto-select preferred or latest OT-assigned month so daily breakdown shows immediately
                const latestAssigned = [...rows].reverse().find(d => d.is_ot_assigned === true);
                setSelectedMonthKey(preferred ? preferred.month : (latestAssigned ? latestAssigned.month : (rows[0]?.month || null)));
            } else {
                setDetailError(result.message || 'Failed to fetch OT data');
            }
        } catch (err: unknown) {
            setDetailError(err instanceof Error ? err.message : 'Error fetching OT data');
        } finally {
            setLoadingDetail(false);
        }
    }, [fromMonth, toMonth]);

    useEffect(() => {
        fetchAllEmployeesOT();
    }, [fetchAllEmployeesOT]);

    const handleOverviewRangeChange = (changed: 'from' | 'to', newVal: string) => {
        if (changed === 'from') {
            setOverviewFromMonth(newVal);
            if (newVal > overviewToMonth) {
                setOverviewToMonth(newVal);
            }
        } else {
            setOverviewToMonth(newVal);
            if (newVal < overviewFromMonth) {
                setOverviewFromMonth(newVal);
            }
        }
        setCurrentPage(1);
    };

    const handleRangeChange = (newFrom: string, newTo: string) => {
        setFromMonth(newFrom);
        setToMonth(newTo);
        if (selectedEmployee) {
            fetchEmployeeOTDetail(selectedEmployee.id, newFrom, newTo);
        }
    };

    // Dropdown candidates (uses full employee list so quick-jump works across all pages)
    const dropdownEmployees = useMemo(() => {
        const sourceList = allEmployeeOptions.length > 0 ? allEmployeeOptions : allSummaries;
        const selectedDisplayLabel = selectedEmployee
            ? `${getEmployeeDisplayName(selectedEmployee)} (ID: ${selectedEmployee.pr_employee_id})`
            : '';
        const effectiveQuery = selectedEmployee && searchQuery === selectedDisplayLabel ? '' : searchQuery;

        return sourceList
            .filter(emp => {
                const matchesDept = !selectedDepartment || emp.pr_department_name === selectedDepartment;
                const matchesSub = !selectedSubdepartment || emp.pr_subcategory_name === selectedSubdepartment;
                const matchesQuery = matchesEmployeeFilter(emp, effectiveQuery);
                return matchesDept && matchesSub && matchesQuery;
            })
            .sort((a, b) => getEmployeeDisplayName(a).localeCompare(getEmployeeDisplayName(b)));
    }, [allEmployeeOptions, allSummaries, selectedDepartment, selectedSubdepartment, searchQuery, selectedEmployee]);

    const filteredSummaries = allSummaries;

    const overviewPeriodLabel = useMemo(
        () => formatOverviewPeriodLabel(overviewFromMonth, overviewToMonth),
        [overviewFromMonth, overviewToMonth]
    );

    const overviewDisplayRows = useMemo(
        () => flattenSummaryRows(filteredSummaries, overviewFromMonth, overviewToMonth),
        [filteredSummaries, overviewFromMonth, overviewToMonth]
    );

    // Current page KPIs
    const overviewKpis = useMemo(() => {
        let totalMinutes = 0;
        let totalAmount = 0;
        let withOtCount = 0;

        for (const emp of filteredSummaries) {
            totalMinutes += emp.totalOtMinutes || 0;
            totalAmount += emp.totalOtAmount || 0;
            if (emp.assignedMonthsCount > 0) withOtCount += 1;
        }

        return {
            employeeCount: totalEmployees,
            pageCount: filteredSummaries.length,
            rowCount: overviewDisplayRows.length,
            withOtCount,
            totalMinutes,
            totalAmount: roundCurrency(totalAmount),
        };
    }, [filteredSummaries, overviewDisplayRows.length, totalEmployees]);

    const handleSelectEmployee = (emp: EmployeeSummaryRow, focusMonth?: string) => {
        const [effFrom, effTo] = overviewFromMonth <= overviewToMonth
            ? [overviewFromMonth, overviewToMonth]
            : [overviewToMonth, overviewFromMonth];
        const isMultiMonth = effFrom !== effTo;
        const [selYear] = effTo.split('-');
        const currentYear = String(new Date().getFullYear());
        const detailFrom = isMultiMonth ? effFrom : `${selYear}-01`;
        const detailTo = isMultiMonth ? effTo : (selYear === currentYear ? getMonthOffsetStr(0) : `${selYear}-12`);

        setSelectedEmployee(emp);
        setFromMonth(detailFrom);
        setToMonth(detailTo);
        setSearchQuery(`${getEmployeeDisplayName(emp)} (ID: ${emp.pr_employee_id})`);
        setShowSuggestions(false);
        setShowUnassignedMonths(false);
        fetchEmployeeOTDetail(emp.id, detailFrom, detailTo, focusMonth || (isMultiMonth ? undefined : effTo));
    };

    const handleReturnToAllEmployees = useCallback(() => {
        setSelectedEmployee(null);
        setOtData([]);
        setSelectedMonthKey(null);
        setDetailError(null);
        setSearchQuery('');
        setDebouncedSearch('');
        setCurrentPage(1);
        setShowSuggestions(false);
        setHighlightedEmpIdx(-1);
    }, []);

    // Escape key navigation: close dropdown first, then return from Employee Detail -> All Employees OT Report
    useEffect(() => {
        const handleDocumentKeyDown = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            if (e.defaultPrevented) return;
            if (document.querySelector('[role="dialog"]')) return;
            const target = e.target as HTMLElement | null;
            if (target?.closest('[data-search-bar="true"]')) return;

            if (showSuggestions) {
                e.preventDefault();
                e.stopPropagation();
                setShowSuggestions(false);
                return;
            }

            if (selectedEmployee) {
                e.preventDefault();
                e.stopPropagation();
                handleReturnToAllEmployees();
            }
        };

        document.addEventListener('keydown', handleDocumentKeyDown);
        return () => document.removeEventListener('keydown', handleDocumentKeyDown);
    }, [showSuggestions, selectedEmployee, handleReturnToAllEmployees]);

    // Detail view derived values
    const assignedDetailMonths = useMemo(
        () => otData.filter(d => d.is_ot_assigned === true),
        [otData]
    );
    const unassignedDetailCount = otData.length - assignedDetailMonths.length;

    const visibleDetailMonths = useMemo(
        () => (showUnassignedMonths ? otData : assignedDetailMonths),
        [otData, assignedDetailMonths, showUnassignedMonths]
    );

    const activeMonthData = useMemo(
        () => otData.find(d => d.month === selectedMonthKey && d.is_ot_assigned === true) || null,
        [otData, selectedMonthKey]
    );

    const detailTotals = useMemo(() => {
        const totalEligMinutes = assignedDetailMonths.reduce(
            (sum, d) => sum + (d.otMinutes ?? Math.round((d.otHours || 0) * 60)),
            0
        );
        const hoursDisplay = formatHoursToHM(totalEligMinutes / 60);
        const totalAmount = roundCurrency(
            assignedDetailMonths.reduce((sum, d) => sum + getMonthTotalAmount(d), 0)
        );
        return { hoursDisplay, totalAmount };
    }, [assignedDetailMonths]);

    const fetchAllOverviewRowsForExport = async (): Promise<EmployeeSummaryRow[]> => {
        const params = buildOverviewParams({ limit: 'all', page: 1 });
        const response = await authenticatedFetch(`/api/payroll/ot-amount?${params.toString()}`, { cache: 'no-store' });
        const result = await response.json();
        return result.success ? (result.data || []) : [];
    };

    const loadLogoAsPngDataUrl = useCallback(async (rawUrl: string): Promise<string | null> => {
        if (!rawUrl) return null;
        try {
            return await new Promise<string | null>((resolve) => {
                const img = new Image();
                img.crossOrigin = 'anonymous';
                img.onload = () => {
                    try {
                        const canvas = document.createElement('canvas');
                        canvas.width = img.naturalWidth || 128;
                        canvas.height = img.naturalHeight || 128;
                        const ctx = canvas.getContext('2d');
                        if (!ctx) {
                            resolve(null);
                            return;
                        }
                        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                        resolve(canvas.toDataURL('image/png'));
                    } catch {
                        resolve(null);
                    }
                };
                img.onerror = () => resolve(null);
                img.src = rawUrl;
            });
        } catch {
            return null;
        }
    }, []);

    // Export PDF: Overview (all filtered employees across pages) OR Specific Employee
    const handleExportPDF = async (targetMonth?: string) => {
        const { jsPDF, autoTable } = await loadJsPdf();

        if (!selectedEmployee) {
            const exportList = await fetchAllOverviewRowsForExport();
            const exportRows = flattenSummaryRows(exportList, overviewFromMonth, overviewToMonth);
            if (exportRows.length === 0) {
                await showAlert('No employee OT records match the current filters.', 'info', 'OT Report');
                return;
            }

            const [effFrom, effTo] = overviewFromMonth <= overviewToMonth
                ? [overviewFromMonth, overviewToMonth]
                : [overviewToMonth, overviewFromMonth];
            const periodText = formatOverviewPeriodLabel(effFrom, effTo);
            const isMultiMonth = effFrom !== effTo;
            const doc = new jsPDF({
                orientation: isMultiMonth ? 'portrait' : 'landscape',
                unit: 'mm',
                format: 'a4'
            });
            const pageWidth = doc.internal.pageSize.getWidth();

            const headerHeight = isMultiMonth ? 20 : 24;
            doc.setFillColor(24, 43, 73);
            doc.rect(0, 0, pageWidth, headerHeight, 'F');

            const logoPng = await loadLogoAsPngDataUrl(companyLogoUrl);

            doc.setTextColor(255, 255, 255);
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(isMultiMonth ? 14 : 16);
            doc.text('OT REPORT — ALL EMPLOYEES SUMMARY', 14, isMultiMonth ? 9.5 : 12);
            const nameFontSize = isMultiMonth ? 10 : 11;
            doc.setFontSize(nameFontSize);
            const upperName = companyName.toUpperCase();
            const nameY = isMultiMonth ? 9.5 : 12;
            doc.text(upperName, pageWidth - 14, nameY, { align: 'right' });
            if (logoPng) {
                try {
                    const logoSize = isMultiMonth ? 9 : 11;
                    const nameWidth = doc.getTextWidth(upperName);
                    const logoX = pageWidth - 14 - nameWidth - logoSize - 3;
                    const logoY = isMultiMonth ? 3.5 : 4.5;
                    doc.setFillColor(255, 255, 255);
                    doc.roundedRect(logoX - 0.8, logoY - 0.8, logoSize + 1.6, logoSize + 1.6, 1.5, 1.5, 'F');
                    doc.addImage(logoPng, 'PNG', logoX, logoY, logoSize, logoSize);
                } catch {}
            }

            doc.setFont('helvetica', 'normal');
            doc.setFontSize(isMultiMonth ? 8.5 : 9);
            const deptLabel = selectedDepartment ? `Department: ${selectedDepartment}` : 'All Departments';
            doc.text(
                `${isMultiMonth ? 'Period' : 'Month'}: ${periodText}  |  ${deptLabel}  |  Generated: ${new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}`,
                14,
                isMultiMonth ? 15.5 : 19
            );

            let expTotalMinutes = 0;
            let expTotalAmount = 0;
            const assignedEmpIds = new Set<number>();

            if (isMultiMonth) {
                const pageHeight = doc.internal.pageSize.getHeight();
                const topMargin = 10;
                const bottomMargin = 11;
                const multiColStyles = {
                    0: { cellWidth: 11, halign: 'center' as const },
                    1: { cellWidth: 52 },
                    2: { cellWidth: 30, halign: 'center' as const },
                    3: { cellWidth: 28, halign: 'right' as const },
                    4: { cellWidth: 28, halign: 'right' as const, fontStyle: 'bold' as const },
                    5: { cellWidth: 33, halign: 'right' as const, fontStyle: 'bold' as const },
                };

                let cursorY = 24;
                let hasRenderedFirstEmployee = false;

                for (const emp of exportList) {
                    const empRows = exportRows.filter(r => r.emp.id === emp.id);
                    if (empRows.length === 0) continue;

                    const deptText = [emp.pr_department_name, emp.pr_subcategory_name].filter(Boolean).join(' / ') || 'Unassigned';
                    const desigText = emp.pr_designation_name ? ` (${emp.pr_designation_name})` : '';

                    // Keep the entire employee block on one page whenever it fits (~115mm for 12 months => 2 employees/page);
                    // if a single employee spans >1 page (e.g. 20+ months), `head` repeats their banner automatically.
                    const estimatedHeight = 25 + empRows.length * 7.6;
                    if (hasRenderedFirstEmployee && cursorY + estimatedHeight > pageHeight - bottomMargin) {
                        doc.addPage();
                        cursorY = topMargin;
                    }

                    const empBodyRows: any[] = [];
                    let empTotalMinutes = 0;
                    let empTotalAmount = 0;
                    let empAssignedCount = 0;

                    empRows.forEach((row, mIdx) => {
                        empTotalMinutes += row.otMinutes || 0;
                        empTotalAmount += row.otAmount || 0;
                        if (row.hasOt) empAssignedCount += 1;
                        expTotalMinutes += row.otMinutes || 0;
                        expTotalAmount += row.otAmount || 0;
                        if (row.hasOt) assignedEmpIds.add(emp.id);

                        const rateText = !row.isCalculated
                            ? '-'
                            : row.hasSplitRates
                                ? 'Split Rates'
                                : row.otRatePerHour > 0
                                    ? `Rs. ${row.otRatePerHour.toFixed(2)}/hr`
                                    : '-';
                        const statusText = !row.isCalculated
                            ? row.otStatusLabel
                            : row.hasOt ? 'Assigned' : 'Not Assigned';

                        empBodyRows.push([
                            String(mIdx + 1),
                            formatMonthLabel(row.month),
                            statusText,
                            rateText,
                            row.isCalculated ? formatHoursToHM(row.otMinutes / 60) : '-',
                            row.isCalculated ? formatRs(row.otAmount) : '-'
                        ]);
                    });

                    empBodyRows.push([
                        {
                            content: `Grand Total (${getEmployeeDisplayName(emp)})`,
                            colSpan: 2,
                            styles: { fillColor: [241, 245, 249], textColor: [15, 23, 42], fontStyle: 'bold', halign: 'left' }
                        },
                        {
                            content: `${empAssignedCount}/${empRows.length} Assigned`,
                            styles: { fillColor: [241, 245, 249], textColor: [51, 65, 85], fontStyle: 'bold', halign: 'center' }
                        },
                        { content: '', styles: { fillColor: [241, 245, 249] } },
                        {
                            content: formatHoursToHM(empTotalMinutes / 60),
                            styles: { fillColor: [241, 245, 249], textColor: [30, 58, 138], fontStyle: 'bold', halign: 'right' }
                        },
                        {
                            content: formatRs(empTotalAmount),
                            styles: { fillColor: [241, 245, 249], textColor: [4, 120, 87], fontStyle: 'bold', halign: 'right' }
                        }
                    ]);

                    autoTable(doc, {
                        startY: cursorY,
                        margin: { top: topMargin, bottom: bottomMargin, left: 14, right: 14 },
                        head: [
                            [
                                {
                                    content: `Emp ID: ${emp.pr_employee_id}   |   ${getEmployeeDisplayName(emp)}   |   ${deptText}${desigText}`,
                                    colSpan: 6,
                                    styles: {
                                        halign: 'left',
                                        fillColor: [224, 231, 255],
                                        textColor: [30, 41, 59],
                                        fontStyle: 'bold',
                                        fontSize: 8.2,
                                        cellPadding: { top: 2.2, bottom: 2.2, left: 3, right: 3 },
                                    }
                                }
                            ],
                            ['S.No', 'Month', 'OT Status', 'OT Rate', 'OT Hours', 'OT Amount']
                        ],
                        showHead: 'everyPage',
                        body: empBodyRows,
                        theme: 'grid',
                        headStyles: { fillColor: [24, 43, 73], textColor: 255, fontSize: 8.0, fontStyle: 'bold', cellPadding: { top: 2.0, bottom: 2.0, left: 2.5, right: 2.5 } },
                        bodyStyles: { fontSize: 7.9, textColor: 40, cellPadding: { top: 2.0, bottom: 2.0, left: 2.5, right: 2.5 } },
                        columnStyles: multiColStyles,
                    });

                    hasRenderedFirstEmployee = true;
                    const lastTableY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY;
                    cursorY = (lastTableY ?? cursorY) + 4.5;
                }

                if (cursorY + 12 > pageHeight - bottomMargin) {
                    doc.addPage();
                    cursorY = topMargin;
                }

                autoTable(doc, {
                    startY: cursorY,
                    margin: { top: topMargin, bottom: bottomMargin, left: 14, right: 14 },
                    body: [[
                        {
                            content: `OVERALL GRAND TOTAL (${exportList.length} Employees)`,
                            colSpan: 2,
                            styles: { halign: 'left' }
                        },
                        `${assignedEmpIds.size} Assigned`,
                        '',
                        formatHoursToHM(expTotalMinutes / 60),
                        formatRs(expTotalAmount)
                    ]],
                    theme: 'grid',
                    bodyStyles: {
                        fillColor: [24, 43, 73],
                        textColor: 255,
                        fontSize: 8.2,
                        fontStyle: 'bold',
                        cellPadding: 2.5,
                    },
                    columnStyles: multiColStyles,
                });

                const totalPagesCount = doc.getNumberOfPages();
                for (let p = 1; p <= totalPagesCount; p++) {
                    doc.setPage(p);
                    doc.setFontSize(8);
                    doc.setTextColor(120);
                    doc.text(`Page ${p} of ${totalPagesCount}`, pageWidth - 32, pageHeight - 6);
                }
            } else {
                const bodyRows = exportRows.map((row, idx) => {
                    expTotalMinutes += row.otMinutes || 0;
                    expTotalAmount += row.otAmount || 0;
                    if (row.hasOt) assignedEmpIds.add(row.emp.id);

                    const deptText = [row.emp.pr_department_name, row.emp.pr_subcategory_name].filter(Boolean).join(' / ') || 'Unassigned';
                    const rateText = !row.isCalculated
                        ? '-'
                        : row.hasSplitRates
                            ? 'Split Rates'
                            : row.otRatePerHour > 0
                                ? `Rs. ${row.otRatePerHour.toFixed(2)}/hr`
                                : '-';
                    const statusText = !row.isCalculated
                        ? row.otStatusLabel
                        : row.hasOt ? 'Assigned' : 'Not Assigned';

                    return [
                        String(idx + 1),
                        String(row.emp.pr_employee_id),
                        getEmployeeDisplayName(row.emp),
                        deptText,
                        formatMonthLabel(row.month),
                        statusText,
                        rateText,
                        row.isCalculated ? formatHoursToHM(row.otMinutes / 60) : '-',
                        row.isCalculated ? formatRs(row.otAmount) : '-'
                    ];
                });

                const footerRow = [
                    '',
                    '',
                    `GRAND TOTAL (${exportList.length} Employees)`,
                    '',
                    periodText,
                    `${assignedEmpIds.size} Assigned`,
                    '',
                    formatHoursToHM(expTotalMinutes / 60),
                    formatRs(expTotalAmount)
                ];

                autoTable(doc, {
                    startY: 30,
                    head: [['S.No', 'Emp ID', 'Employee Name', 'Department', 'Month', 'OT Status', 'OT Rate', 'OT Hours', 'OT Amount']],
                    body: bodyRows,
                    foot: [footerRow],
                    showFoot: 'lastPage',
                    theme: 'grid',
                    headStyles: { fillColor: [24, 43, 73], textColor: 255, fontSize: 8.5, fontStyle: 'bold' },
                    bodyStyles: { fontSize: 8, textColor: 40, cellPadding: 2.5 },
                    footStyles: { fillColor: [240, 243, 248], textColor: [15, 23, 42], fontSize: 8.5, fontStyle: 'bold' },
                    columnStyles: {
                        0: { cellWidth: 10, halign: 'center' },
                        1: { cellWidth: 18, halign: 'center' },
                        2: { cellWidth: 48 },
                        3: { cellWidth: 48 },
                        4: { cellWidth: 32 },
                        5: { cellWidth: 26, halign: 'center' },
                        6: { cellWidth: 26, halign: 'right' },
                        7: { cellWidth: 28, halign: 'right', fontStyle: 'bold' },
                        8: { cellWidth: 32, halign: 'right', fontStyle: 'bold' },
                    },
                    didDrawPage: () => {
                        const pageCount = doc.getNumberOfPages();
                        doc.setFontSize(8);
                        doc.setTextColor(120);
                        doc.text(`Page ${pageCount}`, pageWidth - 20, doc.internal.pageSize.getHeight() - 8);
                    }
                });
            }

            const fileSuffix = isMultiMonth ? `${effFrom}_to_${effTo}` : effFrom;
            const fileName = `OT_Report_All_Employees_${fileSuffix}.pdf`;
            if (!saveExportedFile(fileName, doc.output('arraybuffer'))) {
                doc.save(fileName);
            }
            return;
        }

        // Specific Employee PDF Export
        if (!otData || otData.length === 0) return;

        const monthsToInclude = targetMonth
            ? otData.filter(d => d.month === targetMonth && d.is_ot_assigned === true)
            : assignedDetailMonths;

        if (monthsToInclude.length === 0) {
            await showAlert('No assigned OT records found for the selected period to export.', 'info', 'OT Report');
            return;
        }

        const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
        const pageWidth = doc.internal.pageSize.getWidth();

        doc.setFillColor(24, 43, 73);
        doc.rect(0, 0, pageWidth, 24, 'F');

        const empLogoPng = await loadLogoAsPngDataUrl(companyLogoUrl);

        doc.setTextColor(255, 255, 255);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(16);
        doc.text('OT REPORT', 14, 12);
        doc.setFontSize(11);
        const empUpperName = companyName.toUpperCase();
        doc.text(empUpperName, pageWidth - 14, 12, { align: 'right' });
        if (empLogoPng) {
            try {
                const logoSize = 11;
                const nameWidth = doc.getTextWidth(empUpperName);
                const logoX = pageWidth - 14 - nameWidth - logoSize - 3;
                const logoY = 4.5;
                doc.setFillColor(255, 255, 255);
                doc.roundedRect(logoX - 0.8, logoY - 0.8, logoSize + 1.6, logoSize + 1.6, 1.5, 1.5, 'F');
                doc.addImage(empLogoPng, 'PNG', logoX, logoY, logoSize, logoSize);
            } catch {}
        }

        const periodText = targetMonth
            ? `Month: ${formatMonthLabel(targetMonth)}`
            : `Period: ${formatMonthLabel(fromMonth)} to ${formatMonthLabel(toMonth)}`;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.text(`${periodText}  |  Generated: ${new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}`, 14, 19);

        let yPos = 30;
        doc.setFillColor(245, 247, 250);
        doc.rect(10, yPos, pageWidth - 20, 22, 'F');
        doc.setDrawColor(220, 225, 230);
        doc.rect(10, yPos, pageWidth - 20, 22, 'S');

        doc.setTextColor(30, 41, 59);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        const empName = getEmployeeDisplayName(selectedEmployee);
        doc.text(`Employee Name: ${empName}`, 14, yPos + 7);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.text(`Employee ID: ${selectedEmployee.pr_employee_id}`, 14, yPos + 15);
        doc.text(
            `Department: ${selectedEmployee.pr_department_name || '-'}${selectedEmployee.pr_subcategory_name ? ' / ' + selectedEmployee.pr_subcategory_name : ''}`,
            100,
            yPos + 7
        );
        doc.text(`Designation: ${selectedEmployee.pr_designation_name || '-'}`, 100, yPos + 15);

        let totalRawOtMins = 0;
        let totalEligOtMins = 0;
        let totalWorkMins = 0;
        let totalOtAmt = 0;
        let totalEntries = 0;
        const tableRows: string[][] = [];

        monthsToInclude.forEach(m => {
            totalOtAmt = roundCurrency(totalOtAmt + getMonthTotalAmount(m));

            if (m.dailyDetails && m.dailyDetails.length > 0) {
                m.dailyDetails.forEach(d => {
                    const derived = getDailyRowDerived(m, d);

                    totalRawOtMins += derived.rawOtMins;
                    totalEligOtMins += derived.eligOtMins;
                    totalWorkMins += Math.round(derived.workHours * 60);
                    totalEntries++;

                    const [y, mon, day] = d.date.split('-');
                    const formattedDate = new Date(parseInt(y), parseInt(mon) - 1, parseInt(day)).toLocaleDateString('en-US', {
                        weekday: 'short',
                        month: 'short',
                        day: '2-digit',
                        year: 'numeric'
                    });

                    const remarkBase = d.remarks
                        ? `${d.remarks}${m.hasSplitRates && derived.hourlyRate > 0 ? ` @ Rs. ${derived.hourlyRate}/hr` : ''}`
                        : '';
                    const remarksAndElig = [remarkBase, `Eligible: ${formatHoursToHM(derived.eligOtMins / 60)}`]
                        .filter(Boolean)
                        .join('  |  ');

                    tableRows.push([
                        totalEntries.toString(),
                        empName,
                        formattedDate,
                        derived.statusLabel,
                        d.checkIn || '-',
                        d.checkOut || '-',
                        formatHoursToHM(derived.rawOtMins / 60),
                        formatHoursToHM(derived.workHours),
                        remarksAndElig,
                        formatRs(derived.dailyAmount)
                    ]);
                });
            } else {
                const monthEligMins = m.otMinutes ?? Math.round((m.otHours || 0) * 60);
                const monthAmt = getMonthTotalAmount(m);
                if (monthAmt > 0 || monthEligMins > 0) {
                    totalRawOtMins += monthEligMins;
                    totalEligOtMins += monthEligMins;
                    totalEntries++;
                    tableRows.push([
                        totalEntries.toString(),
                        empName,
                        formatMonthLabel(m.month),
                        'Monthly OT',
                        '-',
                        '-',
                        formatHoursToHM(monthEligMins / 60),
                        '-',
                        `${m.ot_message || 'Monthly OT Summary'}  |  Eligible: ${formatHoursToHM(monthEligMins / 60)}`,
                        formatRs(monthAmt)
                    ]);
                }
            }
        });

        doc.setFont('helvetica', 'bold');
        doc.text(`Total OT Days: ${totalEntries}   |   Eligible OT: ${formatHoursToHM(totalEligOtMins / 60)}`, 200, yPos + 7);
        doc.text(`Total OT Amount: ${formatRs(totalOtAmt)}`, 200, yPos + 15);

        yPos += 27;

        const drawPageNumber = () => {
            const pageCount = doc.getNumberOfPages();
            doc.setFontSize(8);
            doc.setTextColor(120);
            doc.text(`Page ${pageCount}`, pageWidth - 20, doc.internal.pageSize.getHeight() - 8);
        };

        if (!targetMonth && monthsToInclude.length > 1) {
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(10);
            doc.setTextColor(24, 43, 73);
            doc.text(`MONTHLY SUMMARY (${monthsToInclude.length} OT-Assigned Months)`, 10, yPos);
            yPos += 3;

            let summaryTotalMins = 0;
            let summaryTotalAmt = 0;
            const summaryBody = monthsToInclude.map((m, idx) => {
                const mMins = m.otMinutes ?? Math.round((m.otHours || 0) * 60);
                const mAmt = getMonthTotalAmount(m);
                summaryTotalMins += mMins;
                summaryTotalAmt = roundCurrency(summaryTotalAmt + mAmt);
                const rateText = m.hasSplitRates
                    ? 'Split Rates'
                    : (m.otRatePerHour ? formatRs(m.otRatePerHour) : '-');
                const daysCount = m.dailyDetails ? m.dailyDetails.length : 0;
                return [
                    String(idx + 1),
                    formatMonthLabel(m.month),
                    String(daysCount),
                    rateText,
                    formatHoursToHM(mMins / 60),
                    formatRs(mAmt),
                ];
            });

            autoTable(doc, {
                startY: yPos,
                margin: { left: 10, right: 10 },
                head: [['S.No', 'Month', 'OT Days', 'OT Rate (/hr)', 'Eligible OT', 'OT Amount']],
                body: summaryBody,
                foot: [[
                    '',
                    `TOTAL (${monthsToInclude.length} Months)`,
                    String(totalEntries),
                    '',
                    formatHoursToHM(summaryTotalMins / 60),
                    formatRs(summaryTotalAmt),
                ]],
                theme: 'grid',
                headStyles: { fillColor: [24, 43, 73], textColor: 255, fontSize: 8.5, fontStyle: 'bold', halign: 'center' },
                bodyStyles: { fontSize: 8.5, textColor: 40, cellPadding: 2.2 },
                columnStyles: {
                    0: { cellWidth: 12, halign: 'center' },
                    1: { cellWidth: 70, fontStyle: 'bold' },
                    2: { cellWidth: 30, halign: 'center' },
                    3: { cellWidth: 50, halign: 'right' },
                    4: { cellWidth: 55, halign: 'right', fontStyle: 'bold' },
                    5: { cellWidth: 60, halign: 'right', fontStyle: 'bold' },
                },
                footStyles: { fillColor: [240, 243, 248], textColor: [15, 23, 42], fontSize: 8.5, fontStyle: 'bold' },
                didDrawPage: drawPageNumber,
            });

            const lastTableY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY;
            yPos = (lastTableY ?? yPos) + 9;
            if (yPos > doc.internal.pageSize.getHeight() - 35) {
                doc.addPage();
                yPos = 15;
            }
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(10);
            doc.setTextColor(24, 43, 73);
            const activeDailyMonthLabels = monthsToInclude
                .filter((m) => (m.dailyDetails?.length || 0) > 0)
                .map((m) => formatMonthLabel(m.month));
            const zeroOtMonths = monthsToInclude
                .filter((m) => (m.dailyDetails?.length || 0) === 0)
                .map((m) => formatMonthLabel(m.month));
            const dayWord = totalEntries === 1 ? 'Day' : 'Days';
            const breakdownHeading = activeDailyMonthLabels.length > 0
                ? `DAILY OVERTIME BREAKDOWN — ${activeDailyMonthLabels.join(', ')} (${totalEntries} ${dayWord})`
                : 'DAILY OVERTIME BREAKDOWN';
            doc.text(breakdownHeading, 10, yPos);
            if (zeroOtMonths.length > 0) {
                yPos += 4;
                doc.setFont('helvetica', 'normal');
                doc.setFontSize(8);
                doc.setTextColor(100, 116, 139);
                doc.text(`Note: ${zeroOtMonths.join(', ')} omitted (0 OT days recorded).`, 10, yPos);
            }
            yPos += 3;
        }

        const headers = [['S.No', 'Name', 'Date', 'Status', 'Punch In', 'Punch Out', 'Raw OT', 'Total Time', 'Remarks & Eligible OT', 'OT Amount']];
        const footerRow = [
            '',
            'TOTAL',
            `${totalEntries} ${totalEntries === 1 ? 'Day' : 'Days'}`,
            '',
            '',
            '',
            formatHoursToHM(totalRawOtMins / 60),
            formatHoursToHM(totalWorkMins / 60),
            `Eligible: ${formatHoursToHM(totalEligOtMins / 60)}`,
            formatRs(totalOtAmt)
        ];

        autoTable(doc, {
            startY: yPos,
            margin: { left: 10, right: 10 },
            head: headers,
            body: tableRows,
            foot: [footerRow],
            theme: 'grid',
            headStyles: { fillColor: [24, 43, 73], textColor: 255, fontSize: 8.5, fontStyle: 'bold', halign: 'center' },
            bodyStyles: { fontSize: 8, textColor: 40, cellPadding: 2.2 },
            columnStyles: {
                0: { cellWidth: 13, halign: 'center' },
                1: { cellWidth: 32 },
                2: { cellWidth: 31 },
                3: { cellWidth: 22, halign: 'center' },
                4: { cellWidth: 19, halign: 'center' },
                5: { cellWidth: 19, halign: 'center' },
                6: { cellWidth: 20, halign: 'right', fontStyle: 'bold' },
                7: { cellWidth: 21, halign: 'right', fontStyle: 'bold' },
                8: { cellWidth: 66, halign: 'left' },
                9: { cellWidth: 34, halign: 'right', fontStyle: 'bold' }
            },
            footStyles: { fillColor: [240, 243, 248], textColor: [15, 23, 42], fontSize: 8.5, fontStyle: 'bold' },
            didDrawPage: drawPageNumber
        });

        const fileName = targetMonth
            ? `OT_Report_${empName.replace(/\s+/g, '_')}_${targetMonth}.pdf`
            : `OT_Report_${empName.replace(/\s+/g, '_')}_${fromMonth}_to_${toMonth}.pdf`;

        if (!saveExportedFile(fileName, doc.output('arraybuffer'))) {
            doc.save(fileName);
        }
    };

    // Export Excel: Overview OR Specific Employee
    const handleExportExcel = async () => {
        const XLSX = await loadStyledXlsx();
        const wb = XLSX.utils.book_new();

        const styleRowCells = (
            sheet: Record<string, unknown>,
            rowIdx: number,
            colCount: number,
            cellStyle: Record<string, unknown>
        ) => {
            for (let c = 0; c < colCount; c++) {
                const addr = XLSX.utils.encode_cell({ r: rowIdx, c });
                const cell = sheet[addr] as Record<string, unknown> | undefined;
                if (cell) {
                    cell.s = cellStyle;
                }
            }
        };

        const companyTitleStyle = {
            font: { bold: true, sz: 15, color: { rgb: '0F172A' } },
        };
        const reportTitleStyle = {
            font: { bold: true, sz: 13, color: { rgb: '1E293B' } },
        };
        const tableHeaderStyle = {
            font: { bold: true, sz: 11, color: { rgb: '0F172A' } },
            alignment: { vertical: 'center' },
        };
        const totalRowStyle = {
            font: { bold: true, sz: 10, color: { rgb: '0F172A' } },
        };

        if (!selectedEmployee) {
            const exportList = await fetchAllOverviewRowsForExport();
            const exportRows = flattenSummaryRows(exportList, overviewFromMonth, overviewToMonth);
            if (exportRows.length === 0) {
                await showAlert('No employee OT records match the current filters.', 'info', 'OT Report');
                return;
            }

            const [effFrom, effTo] = overviewFromMonth <= overviewToMonth
                ? [overviewFromMonth, overviewToMonth]
                : [overviewToMonth, overviewFromMonth];
            const periodText = formatOverviewPeriodLabel(effFrom, effTo);
            const isMultiMonth = effFrom !== effTo;
            let expTotalMinutes = 0;
            let expTotalAmount = 0;
            const assignedEmpIds = new Set<number>();

            let ws;
            if (isMultiMonth) {
                const aoa: Array<Array<string | number>> = [
                    [companyName.toUpperCase(), '', '', '', '', ''],
                    ['OT REPORT — ALL EMPLOYEES SUMMARY', '', '', '', '', ''],
                    [`Period: ${periodText}`, '', '', '', '', ''],
                    [],
                    ['S.No', 'Month', 'OT Status', 'OT Rate (Rs./hr)', 'OT Hours', 'OT Amount (Rs.)'],
                ];
                const merges: Array<{ s: { r: number; c: number }; e: { r: number; c: number } }> = [
                    { s: { r: 0, c: 0 }, e: { r: 0, c: 5 } },
                    { s: { r: 1, c: 0 }, e: { r: 1, c: 5 } },
                    { s: { r: 2, c: 0 }, e: { r: 2, c: 5 } },
                ];

                for (const emp of exportList) {
                    const empRows = exportRows.filter(r => r.emp.id === emp.id);
                    if (empRows.length === 0) continue;

                    const deptText = [emp.pr_department_name, emp.pr_subcategory_name].filter(Boolean).join(' / ') || 'Unassigned';
                    const desigText = emp.pr_designation_name ? ` (${emp.pr_designation_name})` : '';
                    const headerRowIdx = aoa.length;
                    aoa.push([`Emp ID: ${emp.pr_employee_id}  |  ${getEmployeeDisplayName(emp)}  |  ${deptText}${desigText}`, '', '', '', '', '']);
                    merges.push({ s: { r: headerRowIdx, c: 0 }, e: { r: headerRowIdx, c: 5 } });

                    let empTotalMinutes = 0;
                    let empTotalAmount = 0;
                    let empAssignedCount = 0;

                    empRows.forEach((row, mIdx) => {
                        empTotalMinutes += row.otMinutes || 0;
                        empTotalAmount += row.otAmount || 0;
                        if (row.hasOt) empAssignedCount += 1;
                        expTotalMinutes += row.otMinutes || 0;
                        expTotalAmount += row.otAmount || 0;
                        if (row.hasOt) assignedEmpIds.add(emp.id);

                        aoa.push([
                            mIdx + 1,
                            formatMonthLabel(row.month),
                            !row.isCalculated ? row.otStatusLabel : (row.hasOt ? 'Assigned' : 'Not Assigned'),
                            !row.isCalculated ? '-' : (row.hasSplitRates ? 'Split Rates' : row.otRatePerHour > 0 ? row.otRatePerHour : 0),
                            row.isCalculated ? formatHoursToHM(row.otMinutes / 60) : '-',
                            row.isCalculated ? roundCurrency(row.otAmount) : '-',
                        ]);
                    });

                    aoa.push([
                        '',
                        `Grand Total (${getEmployeeDisplayName(emp)})`,
                        `${empAssignedCount}/${empRows.length} Assigned`,
                        '',
                        formatHoursToHM(empTotalMinutes / 60),
                        roundCurrency(empTotalAmount),
                    ]);

                    aoa.push([]);
                }

                aoa.push([
                    '',
                    `OVERALL GRAND TOTAL (${exportList.length} Employees)`,
                    `${assignedEmpIds.size} Assigned`,
                    '',
                    formatHoursToHM(expTotalMinutes / 60),
                    roundCurrency(expTotalAmount),
                ]);

                ws = XLSX.utils.aoa_to_sheet(aoa);
                ws['!merges'] = merges;
                ws['!cols'] = [
                    { wch: 8 },
                    { wch: 36 },
                    { wch: 20 },
                    { wch: 18 },
                    { wch: 14 },
                    { wch: 18 },
                ];
                styleRowCells(ws as unknown as Record<string, unknown>, 0, 6, companyTitleStyle);
                styleRowCells(ws as unknown as Record<string, unknown>, 1, 6, reportTitleStyle);
                styleRowCells(ws as unknown as Record<string, unknown>, 4, 6, tableHeaderStyle);
                styleRowCells(ws as unknown as Record<string, unknown>, aoa.length - 1, 6, totalRowStyle);
            } else {
                const rows: Array<Record<string, string | number>> = exportRows.map((row, idx) => {
                    expTotalMinutes += row.otMinutes || 0;
                    expTotalAmount += row.otAmount || 0;
                    if (row.hasOt) assignedEmpIds.add(row.emp.id);

                    return {
                        'S.No': idx + 1,
                        'Emp ID': row.emp.pr_employee_id,
                        'Employee Name': getEmployeeDisplayName(row.emp),
                        'Department': row.emp.pr_department_name || 'Unassigned',
                        'Sub Department': row.emp.pr_subcategory_name || '-',
                        'Designation': row.emp.pr_designation_name || '-',
                        'Month': formatMonthLabel(row.month),
                        'OT Status': !row.isCalculated ? row.otStatusLabel : (row.hasOt ? 'Assigned' : 'Not Assigned'),
                        'OT Rate (Rs./hr)': !row.isCalculated ? '-' : (row.hasSplitRates ? 'Split Rates' : row.otRatePerHour > 0 ? row.otRatePerHour : 0),
                        'OT Hours': row.isCalculated ? formatHoursToHM(row.otMinutes / 60) : '-',
                        'OT Amount (Rs.)': row.isCalculated ? roundCurrency(row.otAmount) : '-',
                    };
                });

                rows.push({
                    'S.No': '',
                    'Emp ID': '',
                    'Employee Name': `GRAND TOTAL (${exportList.length} Employees)`,
                    'Department': '',
                    'Sub Department': '',
                    'Designation': '',
                    'Month': periodText,
                    'OT Status': `${assignedEmpIds.size} Assigned`,
                    'OT Rate (Rs./hr)': '',
                    'OT Hours': formatHoursToHM(expTotalMinutes / 60),
                    'OT Amount (Rs.)': roundCurrency(expTotalAmount),
                });

                ws = XLSX.utils.aoa_to_sheet([
                    [companyName.toUpperCase()],
                    ['OT REPORT — ALL EMPLOYEES SUMMARY'],
                    [`Period: ${periodText}`],
                    [],
                ]);
                XLSX.utils.sheet_add_json(ws, rows, { origin: 'A5' });
                ws['!merges'] = [
                    { s: { r: 0, c: 0 }, e: { r: 0, c: 10 } },
                    { s: { r: 1, c: 0 }, e: { r: 1, c: 10 } },
                    { s: { r: 2, c: 0 }, e: { r: 2, c: 10 } },
                ];
                ws['!cols'] = [
                    { wch: 6 },
                    { wch: 10 },
                    { wch: 24 },
                    { wch: 24 },
                    { wch: 22 },
                    { wch: 16 },
                    { wch: 16 },
                    { wch: 14 },
                    { wch: 16 },
                    { wch: 12 },
                    { wch: 16 },
                ];
                styleRowCells(ws as unknown as Record<string, unknown>, 0, 11, companyTitleStyle);
                styleRowCells(ws as unknown as Record<string, unknown>, 1, 11, reportTitleStyle);
                styleRowCells(ws as unknown as Record<string, unknown>, 4, 11, tableHeaderStyle);
                styleRowCells(ws as unknown as Record<string, unknown>, 4 + rows.length, 11, totalRowStyle);
            }

            XLSX.utils.book_append_sheet(wb, ws, 'All Employees OT');
            const fileSuffix = isMultiMonth ? `${effFrom}_to_${effTo}` : effFrom;
            const fileName = `OT_Report_All_Employees_${fileSuffix}.xlsx`;
            const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
            if (!saveExportedFile(fileName, new Uint8Array(buf))) {
                XLSX.writeFile(wb, fileName);
            }
            return;
        }

        if (assignedDetailMonths.length === 0) {
            await showAlert('No assigned OT records found for this employee to export.', 'info', 'OT Report');
            return;
        }

        const empName = getEmployeeDisplayName(selectedEmployee);
        const empPeriodLabel = formatOverviewPeriodLabel(fromMonth, toMonth);
        let monthlyTotalMins = 0;
        let monthlyTotalAmt = 0;
        let monthlyTotalDays = 0;

        const combinedAoa: Array<Array<string | number>> = [
            [companyName.toUpperCase()],
            [`OT REPORT — ${empName} (Emp ID: ${selectedEmployee.pr_employee_id})`],
            [`Period: ${empPeriodLabel}`],
            [],
            [`MONTHLY SUMMARY (${assignedDetailMonths.length} OT-Assigned Months)`],
            ['S.No', 'Month', 'OT Days', 'OT Rate (Rs./hr)', 'Eligible OT', 'OT Amount (Rs.)'],
        ];
        const merges: Array<{ s: { r: number; c: number }; e: { r: number; c: number } }> = [
            { s: { r: 0, c: 0 }, e: { r: 0, c: 10 } },
            { s: { r: 1, c: 0 }, e: { r: 1, c: 10 } },
            { s: { r: 2, c: 0 }, e: { r: 2, c: 10 } },
            { s: { r: 4, c: 0 }, e: { r: 4, c: 10 } },
        ];

        assignedDetailMonths.forEach((m, idx) => {
            const mMins = m.otMinutes ?? Math.round((m.otHours || 0) * 60);
            const mAmt = getMonthTotalAmount(m);
            const daysCount = m.dailyDetails ? m.dailyDetails.length : 0;
            monthlyTotalMins += mMins;
            monthlyTotalAmt = roundCurrency(monthlyTotalAmt + mAmt);
            monthlyTotalDays += daysCount;
            combinedAoa.push([
                idx + 1,
                formatMonthLabel(m.month),
                daysCount,
                m.hasSplitRates ? 'Split Rates' : (m.otRatePerHour || 0),
                formatHoursToHM(mMins / 60),
                mAmt,
            ]);
        });
        combinedAoa.push([
            '',
            `TOTAL (${assignedDetailMonths.length} Months)`,
            monthlyTotalDays,
            '',
            formatHoursToHM(monthlyTotalMins / 60),
            roundCurrency(monthlyTotalAmt),
        ]);

        let dailyRawOtMins = 0;
        let dailyEligOtMins = 0;
        let dailyWorkMins = 0;
        let dailyMatchedTotalAmt = 0;
        const dailyAoaRows: Array<Array<string | number>> = [];
        assignedDetailMonths.forEach(m => {
            dailyMatchedTotalAmt = roundCurrency(dailyMatchedTotalAmt + getMonthTotalAmount(m));
            (m.dailyDetails || []).forEach((d) => {
                const derived = getDailyRowDerived(m, d);
                dailyRawOtMins += derived.rawOtMins;
                dailyEligOtMins += derived.eligOtMins;
                dailyWorkMins += Math.round(derived.workHours * 60);
                const remarkText = d.remarks
                    ? `${d.remarks}${m.hasSplitRates && derived.hourlyRate > 0 ? ` @ Rs. ${derived.hourlyRate}/hr` : ''}`
                    : '-';
                dailyAoaRows.push([
                    dailyAoaRows.length + 1,
                    formatMonthLabel(m.month),
                    d.date,
                    derived.statusLabel,
                    d.checkIn || '-',
                    d.checkOut || '-',
                    formatHoursToHM(derived.rawOtMins / 60),
                    formatHoursToHM(derived.workHours),
                    formatHoursToHM(derived.eligOtMins / 60),
                    remarkText,
                    derived.dailyAmount,
                ]);
            });
        });

        if (dailyAoaRows.length > 0) {
            const totalDailyCount = dailyAoaRows.length;
            const activeDailyLabels = assignedDetailMonths
                .filter((m) => (m.dailyDetails?.length || 0) > 0)
                .map((m) => formatMonthLabel(m.month));
            const zeroOtLabels = assignedDetailMonths
                .filter((m) => (m.dailyDetails?.length || 0) === 0)
                .map((m) => formatMonthLabel(m.month));
            const dayWord = totalDailyCount === 1 ? 'Day' : 'Days';
            const dailyHeading = activeDailyLabels.length > 0
                ? `DAILY OVERTIME BREAKDOWN — ${activeDailyLabels.join(', ')} (${totalDailyCount} ${dayWord})`
                : `DAILY OVERTIME BREAKDOWN (${totalDailyCount} ${dayWord})`;

            combinedAoa.push([]);
            const dailyHeadingRowIdx = combinedAoa.length;
            combinedAoa.push([dailyHeading]);
            merges.push({ s: { r: dailyHeadingRowIdx, c: 0 }, e: { r: dailyHeadingRowIdx, c: 10 } });

            if (zeroOtLabels.length > 0) {
                const noteRowIdx = combinedAoa.length;
                combinedAoa.push([`Note: ${zeroOtLabels.join(', ')} omitted (0 OT days recorded).`]);
                merges.push({ s: { r: noteRowIdx, c: 0 }, e: { r: noteRowIdx, c: 10 } });
            }

            combinedAoa.push(['S.No', 'Month', 'Date', 'Status', 'Punch In', 'Punch Out', 'Raw OT', 'Total Time', 'Eligible OT', 'Remarks', 'Amount (Rs.)']);
            dailyAoaRows.forEach((row) => combinedAoa.push(row));
            combinedAoa.push([
                '',
                `TOTAL (${totalDailyCount} ${dayWord})`,
                '',
                '',
                '',
                '',
                formatHoursToHM(dailyRawOtMins / 60),
                formatHoursToHM(dailyWorkMins / 60),
                formatHoursToHM(dailyEligOtMins / 60),
                '',
                roundCurrency(dailyMatchedTotalAmt),
            ]);
        }

        const wsCombined = XLSX.utils.aoa_to_sheet(combinedAoa);
        wsCombined['!merges'] = merges;
        wsCombined['!cols'] = [
            { wch: 6 },
            { wch: 22 },
            { wch: 14 },
            { wch: 18 },
            { wch: 14 },
            { wch: 18 },
            { wch: 12 },
            { wch: 12 },
            { wch: 12 },
            { wch: 32 },
            { wch: 14 },
        ];
        const wsObj = wsCombined as unknown as Record<string, unknown>;
        styleRowCells(wsObj, 0, 11, companyTitleStyle);
        styleRowCells(wsObj, 1, 11, reportTitleStyle);
        styleRowCells(wsObj, 4, 6, reportTitleStyle);
        styleRowCells(wsObj, 5, 6, tableHeaderStyle);
        const monthlyTotalRowIdx = 6 + assignedDetailMonths.length;
        styleRowCells(wsObj, monthlyTotalRowIdx, 6, totalRowStyle);
        if (dailyAoaRows.length > 0) {
            const dailyHeaderRowIdx = combinedAoa.findIndex((r) => r[0] === 'S.No' && r[2] === 'Date');
            if (dailyHeaderRowIdx >= 0) {
                const headingRow = dailyHeaderRowIdx - 1;
                if (String(combinedAoa[headingRow]?.[0] || '').startsWith('Note:')) {
                    styleRowCells(wsObj, headingRow - 1, 11, reportTitleStyle);
                } else {
                    styleRowCells(wsObj, headingRow, 11, reportTitleStyle);
                }
                styleRowCells(wsObj, dailyHeaderRowIdx, 11, tableHeaderStyle);
                styleRowCells(wsObj, combinedAoa.length - 1, 11, totalRowStyle);
            }
        }
        XLSX.utils.book_append_sheet(wb, wsCombined, 'OT Report');

        const fileName = `OT_Report_${empName.replace(/\s+/g, '_')}_${fromMonth}_to_${toMonth}.xlsx`;
        const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
        if (!saveExportedFile(fileName, new Uint8Array(buf))) {
            XLSX.writeFile(wb, fileName);
        }
    };

    if (!hasPermission('OT_AMOUNT', 'view')) {
        return (
            <div className="flex items-center justify-center h-full p-8">
                <div className="text-center p-8 bg-white rounded-2xl shadow-sm border border-rose-100 max-w-md">
                    <div className="mx-auto flex items-center justify-center h-12 w-12 rounded-full bg-rose-100 mb-4">
                        <Ban className="h-6 w-6 text-rose-600" />
                    </div>
                    <h3 className="text-lg font-bold text-slate-900 mb-1">Access Denied</h3>
                    <p className="text-sm text-slate-500">You do not have permission to view this page.</p>
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-slate-50/70 px-4 py-2.5 md:px-6 md:py-3 space-y-2.5">
            {/* Header Card */}
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2.5 bg-white px-4 py-2.5 rounded-xl border border-slate-200/80 shadow-xs">
                <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-lg bg-indigo-600 text-white flex items-center justify-center shadow-sm shrink-0">
                        <Clock className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                        <div className="flex items-center gap-2.5 flex-wrap">
                            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">OT Report</h1>
                            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                                {selectedEmployee
                                    ? `Employee Detail • ID: ${selectedEmployee.pr_employee_id}`
                                    : `${overviewPeriodLabel} • All Employees`}
                            </span>
                        </div>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    {selectedEmployee && (
                        <button
                            type="button"
                            onClick={handleReturnToAllEmployees}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold bg-slate-100 text-slate-700 border border-slate-200 hover:bg-slate-200/70 transition-colors cursor-pointer"
                        >
                            <ArrowLeft className="w-4 h-4" />
                            All Employees
                        </button>
                    )}

                    <button
                        type="button"
                        onClick={handleExportExcel}
                        disabled={selectedEmployee ? (loadingDetail || assignedDetailMonths.length === 0) : (loadingSummary || filteredSummaries.length === 0)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 disabled:opacity-50 transition-colors cursor-pointer"
                    >
                        <FileSpreadsheet className="w-4 h-4" />
                        Export Excel
                    </button>

                    <button
                        type="button"
                        onClick={() => handleExportPDF()}
                        disabled={selectedEmployee ? (loadingDetail || assignedDetailMonths.length === 0) : (loadingSummary || filteredSummaries.length === 0)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 shadow-xs disabled:opacity-50 transition-colors cursor-pointer"
                    >
                        <Download className="w-4 h-4" />
                        Export PDF
                    </button>
                </div>
            </div>

            {/* Unified Filters Bar */}
            <div className="bg-white px-4 py-2.5 rounded-xl border border-slate-200/80 shadow-xs space-y-2">
                {/* Filter Fields Row */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 items-end">
                    {!selectedEmployee ? (
                        <>
                            <div className="lg:col-span-2">
                                <MonthPicker
                                    label="From Month"
                                    value={overviewFromMonth}
                                    onChange={(val) => handleOverviewRangeChange('from', val)}
                                />
                            </div>
                            <div className="lg:col-span-2">
                                <MonthPicker
                                    label="To Month"
                                    value={overviewToMonth}
                                    onChange={(val) => handleOverviewRangeChange('to', val)}
                                />
                            </div>
                        </>
                    ) : (
                        <>
                            <div className="lg:col-span-2">
                                <MonthPicker
                                    label="From Month"
                                    value={fromMonth}
                                    onChange={(val) => handleRangeChange(val, toMonth)}
                                />
                            </div>
                            <div className="lg:col-span-2">
                                <MonthPicker
                                    label="To Month"
                                    value={toMonth}
                                    onChange={(val) => handleRangeChange(fromMonth, val)}
                                />
                            </div>
                        </>
                    )}

                    <div className="lg:col-span-2">
                        <label className="block text-[11px] font-semibold text-slate-600 uppercase tracking-wider mb-1">
                            Department
                        </label>
                        <select
                            value={selectedDepartment}
                            onChange={(e) => {
                                const val = e.target.value;
                                setSelectedDepartment(val);
                                setSelectedSubdepartment('');
                                setCurrentPage(1);
                                if (val) {
                                    setTimeout(() => subdepartmentSelectRef.current?.focus(), 50);
                                }
                            }}
                            className="w-full h-9 px-3 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        >
                            <option value="">All Departments</option>
                            {departments.map(dept => (
                                <option key={dept.pr_department_id} value={dept.pr_department_name}>
                                    {dept.pr_department_name}
                                </option>
                            ))}
                        </select>
                    </div>

                    <div className="lg:col-span-2">
                        <label className="block text-[11px] font-semibold text-slate-600 uppercase tracking-wider mb-1">
                            Sub Department
                        </label>
                        <select
                            ref={subdepartmentSelectRef}
                            value={selectedSubdepartment}
                            onChange={(e) => {
                                setSelectedSubdepartment(e.target.value);
                                setCurrentPage(1);
                            }}
                            disabled={!selectedDepartment}
                            className="w-full h-9 px-3 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:bg-slate-100 disabled:text-slate-400"
                        >
                            <option value="">All Sub Departments</option>
                            {subdepartments.map(sub => (
                                <option key={sub.pr_subcategory_id} value={sub.pr_subcategory_name}>
                                    {sub.pr_subcategory_name}
                                </option>
                            ))}
                        </select>
                    </div>

                    <div ref={searchContainerRef} className="sm:col-span-2 lg:col-span-4 relative z-20">
                        <label className="block text-[11px] font-semibold text-slate-600 uppercase tracking-wider mb-1">
                            Search / Select Employee
                        </label>
                        <div className="relative">
                            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                                ref={searchInputRef}
                                data-search-input="true"
                                type="text"
                                className="w-full h-9 pl-9 pr-14 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 transition-colors"
                                placeholder="Search by ID or Name..."
                                value={searchQuery}
                                onChange={(e) => {
                                    const val = e.target.value;
                                    if (selectedEmployee) {
                                        setSelectedEmployee(null);
                                        setOtData([]);
                                        setSelectedMonthKey(null);
                                    }
                                    setSearchQuery(val);
                                    setHighlightedEmpIdx(val.trim() ? 0 : -1);
                                    setShowSuggestions(true);
                                }}
                                onFocus={() => {
                                    setShowSuggestions(true);
                                    setHighlightedEmpIdx(-1);
                                }}
                                onClick={() => setShowSuggestions(true)}
                                onKeyDown={(e) => {
                                    if (e.key === 'ArrowDown') {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        if (!showSuggestions) {
                                            setShowSuggestions(true);
                                            setHighlightedEmpIdx(0);
                                        } else if (dropdownEmployees.length > 0) {
                                            setHighlightedEmpIdx(prev => (prev < dropdownEmployees.length - 1 ? prev + 1 : 0));
                                        }
                                        return;
                                    }
                                    if (e.key === 'ArrowUp') {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        if (!showSuggestions) {
                                            setShowSuggestions(true);
                                            setHighlightedEmpIdx(Math.max(0, dropdownEmployees.length - 1));
                                        } else if (dropdownEmployees.length > 0) {
                                            setHighlightedEmpIdx(prev => (prev > 0 ? prev - 1 : dropdownEmployees.length - 1));
                                        }
                                        return;
                                    }
                                    if (e.key === 'Enter') {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        if (showSuggestions && dropdownEmployees.length > 0 && (highlightedEmpIdx >= 0 || searchQuery.trim().length > 0)) {
                                            const idx = highlightedEmpIdx >= 0 && highlightedEmpIdx < dropdownEmployees.length ? highlightedEmpIdx : 0;
                                            handleSelectEmployee(dropdownEmployees[idx]);
                                            return;
                                        }
                                        setShowSuggestions(false);
                                        const root = document.getElementById('main-content') || document.body;
                                        const focusables = Array.from(root.querySelectorAll('input:not([type="hidden"]), select, textarea, button, [href], [tabindex]:not([tabindex="-1"])')) as HTMLElement[];
                                        const visible = focusables.filter(el => !el.hasAttribute('disabled') && el.getAttribute('data-enter-skip') !== 'true' && el.getClientRects().length > 0);
                                        const curIdx = visible.indexOf(e.currentTarget);
                                        if (curIdx > -1 && curIdx < visible.length - 1) {
                                            visible[curIdx + 1].focus();
                                        }
                                        return;
                                    }
                                    if (e.key === 'Escape') {
                                        if (showSuggestions) {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            setShowSuggestions(false);
                                        }
                                    }
                                }}
                            />
                            <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
                                {(searchQuery || selectedEmployee) && (
                                    <button
                                        type="button"
                                        tabIndex={-1}
                                        data-enter-skip="true"
                                        onClick={() => {
                                            handleReturnToAllEmployees();
                                            searchInputRef.current?.focus();
                                        }}
                                        className="p-1 text-slate-400 hover:text-slate-700 rounded-md hover:bg-slate-200/60 cursor-pointer"
                                        title="Clear & show all employees"
                                    >
                                        <X className="w-3.5 h-3.5" />
                                    </button>
                                )}
                                <button
                                    type="button"
                                    tabIndex={-1}
                                    data-enter-skip="true"
                                    onClick={() => setShowSuggestions(prev => !prev)}
                                    className="p-1 text-slate-400 hover:text-slate-700 rounded-md hover:bg-slate-200/60 cursor-pointer"
                                    title="Select employee"
                                >
                                    <ChevronDown className={`w-4 h-4 transition-transform ${showSuggestions ? 'rotate-180' : ''}`} />
                                </button>
                            </div>
                        </div>

                        {showSuggestions && (
                            <div className="absolute z-50 mt-1.5 right-0 w-full min-w-[340px] sm:min-w-[390px] bg-white rounded-xl shadow-xl border border-slate-200 overflow-hidden">
                                <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-100 flex items-center justify-between text-sm">
                                    <span className="font-semibold text-slate-500">Quick Jump to Employee</span>
                                    <button
                                        type="button"
                                        onClick={handleReturnToAllEmployees}
                                        className="font-semibold text-indigo-600 hover:underline cursor-pointer"
                                    >
                                        All Employees
                                    </button>
                                </div>
                                <div className="max-h-64 overflow-y-auto">
                                    {dropdownEmployees.length > 0 ? (
                                        <ul className="divide-y divide-slate-100">
                                            {dropdownEmployees.map((emp, empIdx) => {
                                                const deptLabel = [emp.pr_department_name, emp.pr_subcategory_name].filter(Boolean).join(' / ');
                                                const subtitle = [deptLabel, emp.pr_designation_name].filter(Boolean).join(' • ');
                                                const displayName = getEmployeeDisplayName(emp);
                                                const isActiveEmp = selectedEmployee?.id === emp.id;
                                                const isHighlighted = empIdx === highlightedEmpIdx;

                                                return (
                                                    <li
                                                        key={emp.id}
                                                        onClick={() => handleSelectEmployee(emp)}
                                                        onMouseEnter={() => setHighlightedEmpIdx(empIdx)}
                                                        className={`px-4 py-3 hover:bg-indigo-50/70 cursor-pointer flex justify-between items-center gap-3 transition-colors ${
                                                            isHighlighted ? 'bg-indigo-100/80' : isActiveEmp ? 'bg-indigo-50' : ''
                                                        }`}
                                                    >
                                                        <div className="min-w-0 flex-1">
                                                            <div className="text-base font-semibold text-slate-900 truncate">
                                                                {displayName}
                                                            </div>
                                                            {subtitle && (
                                                                <div className="text-sm text-slate-500 mt-0.5 truncate">
                                                                    {subtitle}
                                                                </div>
                                                            )}
                                                        </div>
                                                        <span className="text-sm font-semibold bg-slate-100 px-2.5 py-0.5 rounded-md text-slate-700 whitespace-nowrap shrink-0">
                                                            ID: {emp.pr_employee_id}
                                                        </span>
                                                    </li>
                                                );
                                            })}
                                        </ul>
                                    ) : (
                                        <div className="p-4 text-center text-sm text-slate-500">No employees found</div>
                                    )}
                                </div>
                            </div>
                        )}
                    </div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2.5">
                    {!selectedEmployee ? (
                        <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-slate-600">OT Status:</span>
                            <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-lg gap-0.5">
                                {(['ALL', 'WITH_OT', 'NO_OT'] as const).map(status => (
                                    <button
                                        key={status}
                                        type="button"
                                        onClick={() => {
                                            setOtStatusFilter(status);
                                            setCurrentPage(1);
                                        }}
                                        className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                                            otStatusFilter === status
                                                ? 'bg-indigo-600 text-white shadow-xs'
                                                : 'text-slate-600 hover:text-slate-900'
                                        }`}
                                    >
                                        {status === 'ALL' ? 'All' : status === 'WITH_OT' ? 'Has OT' : 'No OT'}
                                    </button>
                                ))}
                            </div>
                        </div>
                    ) : (
                        <label className="inline-flex items-center gap-2 text-xs sm:text-sm font-medium text-slate-700 cursor-pointer select-none">
                            <input
                                type="checkbox"
                                checked={showUnassignedMonths}
                                onChange={(e) => setShowUnassignedMonths(e.target.checked)}
                                className="w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                            />
                            <span>Show unassigned months ({unassignedDetailCount})</span>
                        </label>
                    )}
                </div>
            </div>

            {/* ============================================================== */}
            {/* VIEW 1 (DEFAULT): ALL EMPLOYEES OT REPORT                      */}
            {/* ============================================================== */}
            {!selectedEmployee ? (
                <div className="space-y-2.5">
                    {/* 3 Summary KPI Cards */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div className="bg-white px-4 py-3 rounded-xl border border-slate-200/80 shadow-xs flex items-center justify-between">
                            <div>
                                <p className="text-xs font-medium text-slate-500">Employees in Report</p>
                                <p className="text-xl sm:text-2xl font-bold text-slate-900 mt-0.5 tabular-nums">{overviewKpis.employeeCount}</p>
                                <p className="text-xs text-emerald-600 font-medium mt-0.5">
                                    Showing {overviewKpis.pageCount} on page {currentPage} of {totalPages}
                                </p>
                            </div>
                            <div className="w-9 h-9 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                                <Users className="w-4 h-4" />
                            </div>
                        </div>

                        <div className="bg-white px-4 py-3 rounded-xl border border-slate-200/80 shadow-xs flex items-center justify-between">
                            <div>
                                <p className="text-xs font-medium text-slate-500">
                                    {totalPages > 1 ? 'OT Hours (This Page)' : 'Total OT Hours'}
                                </p>
                                <p className="text-xl sm:text-2xl font-bold text-slate-900 mt-0.5 tabular-nums">
                                    {formatHoursToHM(overviewKpis.totalMinutes / 60)}
                                </p>
                                <p className="text-xs text-slate-500 mt-0.5">
                                    {overviewPeriodLabel}
                                </p>
                            </div>
                            <div className="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
                                <Clock className="w-4 h-4" />
                            </div>
                        </div>

                        <div className="bg-white px-4 py-3 rounded-xl border border-slate-200/80 shadow-xs flex items-center justify-between">
                            <div>
                                <p className="text-xs font-medium text-slate-500">
                                    {totalPages > 1 ? 'OT Amount (This Page)' : 'Total OT Amount'}
                                </p>
                                <p className="text-xl sm:text-2xl font-bold text-emerald-600 mt-0.5 tabular-nums">
                                    {formatINR(overviewKpis.totalAmount)}
                                </p>
                                <p className="text-xs text-slate-500 mt-0.5">
                                    {overviewKpis.withOtCount} assigned on this page
                                </p>
                            </div>
                            <div className="w-9 h-9 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                                <IndianRupee className="w-4 h-4" />
                            </div>
                        </div>
                    </div>

                    {/* Employee-wise OT Summary Table */}
                    <div className="bg-white rounded-xl border border-slate-200/80 shadow-xs overflow-hidden">
                        <div className="px-4 py-2.5 border-b border-slate-200/80 bg-slate-50/50 flex flex-wrap items-center justify-between gap-2">
                            <div>
                                <h2 className="text-base sm:text-lg font-bold text-slate-900">Employee-wise OT Summary — {overviewPeriodLabel}</h2>
                            </div>
                            <div className="flex items-center gap-3">
                                <label className="inline-flex items-center gap-2 text-sm text-slate-600 font-medium">
                                    <span>Rows:</span>
                                    <select
                                        value={pageSize}
                                        onChange={(e) => {
                                            setPageSize(Number(e.target.value));
                                            setCurrentPage(1);
                                        }}
                                        className="px-2.5 py-1 text-sm font-semibold bg-white border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
                                    >
                                        <option value={10}>10</option>
                                        <option value={20}>20</option>
                                        <option value={50}>50</option>
                                    </select>
                                </label>
                                <span className="text-sm font-semibold px-3 py-1 rounded-full bg-white border border-slate-200 text-slate-700">
                                    {totalEmployees} {totalEmployees === 1 ? 'Employee' : 'Employees'}
                                </span>
                            </div>
                        </div>

                        {loadingSummary ? (
                            <div className="py-16 text-center">
                                <div className="inline-block animate-spin rounded-full h-8 w-8 border-4 border-slate-200 border-t-indigo-600 mb-3"></div>
                                <p className="text-base text-slate-500 font-medium">Loading OT report...</p>
                            </div>
                        ) : summaryError ? (
                            <div className="p-6 text-center text-base text-rose-600 font-medium">{summaryError}</div>
                        ) : filteredSummaries.length === 0 ? (
                            <div className="py-16 text-center text-base text-slate-500">
                                {preparationState === 'NOT_CALCULATED' ? (
                                    <div className="space-y-1.5">
                                        <div className="font-semibold text-amber-700">Not Yet calculated on this month</div>
                                        <div className="text-xs text-slate-500">
                                            OT Report for {overviewPeriodLabel} will appear once salary is calculated and locked (&ldquo;Yes, Prepare &amp; Lock&rdquo; or Auto Payroll).
                                        </div>
                                    </div>
                                ) : (
                                    'No employee OT records match the selected filters.'
                                )}
                            </div>
                        ) : (
                            <>
                                {preparationState === 'PARTIAL' && (
                                    <div className="mx-4 my-3 px-4 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
                                        <strong>Partial Salary Preparation ({overviewPeriodLabel}):</strong> {prepCounts.lockedCount} employee(s) locked and shown. {prepCounts.remainingCount} remaining employee(s) show <em>&ldquo;Still now not calculated on this month&rdquo;</em> until manual lock or 11:59 PM auto payroll.
                                    </div>
                                )}
                                {/* Desktop Table */}
                                <div className="hidden md:block overflow-x-auto">
                                    {overviewFromMonth !== overviewToMonth ? (
                                        <table className="w-full text-left border-collapse border-t border-slate-300">
                                            <thead>
                                                <tr className="bg-slate-50 border-b border-slate-300 divide-x divide-slate-300 text-xs sm:text-sm font-bold text-slate-600 uppercase tracking-wider">
                                                    <th className="py-3.5 px-4 w-14 text-center">#</th>
                                                    <th className="py-3.5 px-4">Month</th>
                                                    <th className="py-3.5 px-3 text-center">OT Status</th>
                                                    <th className="py-3.5 px-3 text-center">OT Rate</th>
                                                    <th className="py-3.5 px-3 text-center">OT Hours</th>
                                                    <th className="py-3.5 px-4 text-center">OT Amount</th>
                                                    <th className="py-3.5 px-4 text-center">Paid OT</th>
                                                    <th className="py-3.5 px-4 text-center">Remaining</th>
                                                    <th className="py-3.5 px-4 text-right">Details</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-slate-300 text-base">
                                                {filteredSummaries.map(emp => {
                                                    const empRows = overviewDisplayRows.filter(r => r.emp.id === emp.id);
                                                    if (empRows.length === 0) return null;
                                                    const deptText = [emp.pr_department_name, emp.pr_subcategory_name].filter(Boolean).join(' / ') || 'Unassigned';

                                                    return (
                                                        <React.Fragment key={`grp-${emp.id}`}>
                                                            <tr
                                                                onClick={() => handleSelectEmployee(emp)}
                                                                className="bg-indigo-50/75 border-t-2 border-indigo-200/80 hover:bg-indigo-100/70 transition-colors cursor-pointer"
                                                            >
                                                                <td colSpan={6} className="py-2.5 px-4">
                                                                    <div className="flex flex-wrap items-center gap-2.5">
                                                                        <span className="font-mono text-xs font-bold px-2.5 py-0.5 rounded-md bg-white text-indigo-700 border border-indigo-200">
                                                                            ID: {emp.pr_employee_id}
                                                                        </span>
                                                                        <span className="font-bold text-slate-900 text-sm sm:text-base">
                                                                            {getEmployeeDisplayName(emp)}
                                                                        </span>
                                                                        <span className="text-xs sm:text-sm text-slate-600">
                                                                            • {deptText}{emp.pr_designation_name ? ` (${emp.pr_designation_name})` : ''}
                                                                        </span>
                                                                    </div>
                                                                </td>
                                                                <td className="py-2.5 px-4 text-right whitespace-nowrap">
                                                                    <span className="inline-flex items-center gap-1 text-xs sm:text-sm font-semibold text-indigo-700">
                                                                        View
                                                                        <ChevronRight className="w-4 h-4" />
                                                                    </span>
                                                                </td>
                                                            </tr>
                                                            {empRows.map((row, mIdx) => {
                                                                const { month: rowMonth, hasOt, otRatePerHour, hasSplitRates, otMinutes, otAmount } = row;
                                                                const rateLabel = hasSplitRates
                                                                    ? 'Split Rates'
                                                                    : otRatePerHour > 0
                                                                        ? `₹${otRatePerHour.toFixed(2)}/hr`
                                                                        : '—';

                                                                return (
                                                                    <tr
                                                                        key={row.rowKey}
                                                                        tabIndex={0}
                                                                        role="button"
                                                                        onClick={() => handleSelectEmployee(emp, rowMonth)}
                                                                        onKeyDown={(e) => {
                                                                            if (e.key === 'Enter' || e.key === ' ') {
                                                                                e.preventDefault();
                                                                                handleSelectEmployee(emp, rowMonth);
                                                                            }
                                                                        }}
                                                                        className="divide-x divide-slate-300 hover:bg-indigo-50/40 focus:bg-indigo-50/70 focus:outline-none transition-colors cursor-pointer group"
                                                                    >
                                                                        <td className="py-3 px-4 text-center font-mono text-xs font-semibold text-slate-400">
                                                                            {mIdx + 1}
                                                                        </td>
                                                                        <td className="py-3 px-4 text-sm font-medium text-slate-700 whitespace-nowrap">
                                                                            {formatMonthLabel(rowMonth)}
                                                                        </td>
                                                                        <td className="py-3 px-3 text-center whitespace-nowrap">
                                                                            {!row.isCalculated ? (
                                                                                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800 border border-amber-200">
                                                                                    {row.otStatusLabel}
                                                                                </span>
                                                                            ) : hasOt ? (
                                                                                <span className="inline-flex items-center gap-1 px-3 py-0.5 rounded-full text-xs sm:text-sm font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                                                                    Assigned
                                                                                </span>
                                                                            ) : (
                                                                                <span className="inline-flex items-center px-3 py-0.5 rounded-full text-xs sm:text-sm font-medium bg-slate-100 text-slate-500 border border-slate-200">
                                                                                    Not Assigned
                                                                                </span>
                                                                            )}
                                                                        </td>
                                                                        <td className="py-3 px-3 text-center text-sm text-slate-600 tabular-nums whitespace-nowrap">
                                                                            {row.isCalculated ? rateLabel : '—'}
                                                                        </td>
                                                                        <td className="py-3 px-3 text-center font-bold text-slate-900 tabular-nums whitespace-nowrap">
                                                                            {row.isCalculated ? formatHoursToHM(otMinutes / 60) : '—'}
                                                                        </td>
                                                                        <td className={`py-3 px-4 text-center font-bold tabular-nums whitespace-nowrap ${hasOt ? 'text-emerald-600' : 'text-slate-400'}`}>
                                                                            {row.isCalculated ? formatINR(otAmount) : '—'}
                                                                        </td>
                                                                        <td className="py-3 px-4 text-center font-semibold tabular-nums whitespace-nowrap text-blue-600">
                                                                            {row.isCalculated ? formatINR(emp.paidOtAmount || 0) : '—'}
                                                                        </td>
                                                                        <td className={`py-3 px-4 text-center font-bold tabular-nums whitespace-nowrap ${(emp.remainingOtAmount ?? otAmount) > 0 ? 'text-amber-600' : 'text-slate-400'}`}>
                                                                            {row.isCalculated ? formatINR(emp.remainingOtAmount ?? otAmount) : '—'}
                                                                        </td>
                                                                        <td className="py-3 px-4 text-right whitespace-nowrap">
                                                                            <span className="inline-flex items-center gap-1 text-xs sm:text-sm font-semibold text-indigo-600 group-hover:translate-x-0.5 transition-transform">
                                                                                Details
                                                                                <ChevronRight className="w-4 h-4" />
                                                                            </span>
                                                                        </td>
                                                                    </tr>
                                                                );
                                                            })}
                                                            {(() => {
                                                                const empTotalMins = empRows.reduce((s, r) => s + (r.otMinutes || 0), 0);
                                                                const empTotalAmt = roundCurrency(empRows.reduce((s, r) => s + (r.otAmount || 0), 0));
                                                                const empAssignedCnt = empRows.filter(r => r.hasOt).length;
                                                                return (
                                                                    <tr className="bg-slate-50/90 border-b border-slate-300 divide-x divide-slate-300 font-bold text-sm text-slate-900">
                                                                        <td />
                                                                        <td className="py-2.5 px-4 text-slate-800">
                                                                            Employee Grand Total
                                                                        </td>
                                                                        <td className="py-2.5 px-3 text-center text-xs text-slate-600">
                                                                            {empAssignedCnt}/{empRows.length} Assigned
                                                                        </td>
                                                                        <td />
                                                                        <td className="py-2.5 px-3 text-center text-indigo-700 tabular-nums whitespace-nowrap">
                                                                            {formatHoursToHM(empTotalMins / 60)}
                                                                        </td>
                                                                        <td className="py-2.5 px-4 text-center text-emerald-700 tabular-nums whitespace-nowrap">
                                                                            {formatINR(empTotalAmt)}
                                                                        </td>
                                                                        <td />
                                                                    </tr>
                                                                );
                                                            })()}
                                                        </React.Fragment>
                                                    );
                                                })}
                                            </tbody>
                                            <tfoot>
                                                <tr className="bg-indigo-50/90 border-t-2 border-indigo-200 divide-x divide-slate-300 text-base font-bold text-slate-900">
                                                    <td colSpan={4} className="py-4 px-4">
                                                        <div className="flex items-center gap-2.5">
                                                            <span className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-indigo-600 text-white text-xs font-bold uppercase tracking-wider">
                                                                {totalPages > 1 ? 'Page Total' : 'Grand Total'}
                                                            </span>
                                                            <span className="text-sm font-semibold text-slate-700">
                                                                ({filteredSummaries.length}{totalPages > 1 ? ` of ${totalEmployees}` : ''} {filteredSummaries.length === 1 ? 'Employee' : 'Employees'})
                                                            </span>
                                                        </div>
                                                    </td>
                                                    <td className="py-4 px-3 text-center text-indigo-800 tabular-nums whitespace-nowrap">
                                                        {formatHoursToHM(overviewKpis.totalMinutes / 60)}
                                                    </td>
                                                    <td className="py-4 px-4 text-center text-emerald-700 tabular-nums whitespace-nowrap">
                                                        {formatINR(overviewKpis.totalAmount)}
                                                    </td>
                                                    <td />
                                                </tr>
                                            </tfoot>
                                        </table>
                                    ) : (
                                        <table className="w-full text-left border-collapse border-t border-slate-300">
                                            <thead>
                                                <tr className="bg-slate-50 border-b border-slate-300 divide-x divide-slate-300 text-xs sm:text-sm font-bold text-slate-600 uppercase tracking-wider">
                                                    <th className="py-3.5 px-4">Emp ID</th>
                                                    <th className="py-3.5 px-4">Employee</th>
                                                    <th className="py-3.5 px-4">Department</th>
                                                    <th className="py-3.5 px-4">Month</th>
                                                    <th className="py-3.5 px-3 text-center">OT Status</th>
                                                    <th className="py-3.5 px-3 text-center">OT Rate</th>
                                                    <th className="py-3.5 px-3 text-center">OT Hours</th>
                                                    <th className="py-3.5 px-4 text-center">OT Amount</th>
                                                    <th className="py-3.5 px-4 text-center">Paid OT</th>
                                                    <th className="py-3.5 px-4 text-center">Remaining</th>
                                                    <th className="py-3.5 px-4 text-right">Details</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-slate-300 text-base">
                                                {overviewDisplayRows.map((row) => {
                                                    const { emp, month: rowMonth, hasOt, otRatePerHour, hasSplitRates, otMinutes, otAmount } = row;
                                                    const deptText = [emp.pr_department_name, emp.pr_subcategory_name].filter(Boolean).join(' / ') || 'Unassigned';
                                                    const rateLabel = hasSplitRates
                                                        ? 'Split Rates'
                                                        : otRatePerHour > 0
                                                            ? `₹${otRatePerHour.toFixed(2)}/hr`
                                                            : '—';

                                                    return (
                                                        <tr
                                                            key={row.rowKey}
                                                            tabIndex={0}
                                                            role="button"
                                                            onClick={() => handleSelectEmployee(emp, rowMonth)}
                                                            onKeyDown={(e) => {
                                                                if (e.key === 'Enter' || e.key === ' ') {
                                                                    e.preventDefault();
                                                                    handleSelectEmployee(emp, rowMonth);
                                                                }
                                                            }}
                                                            className="divide-x divide-slate-300 hover:bg-indigo-50/40 focus:bg-indigo-50/70 focus:outline-none transition-colors cursor-pointer group"
                                                        >
                                                            <td className="py-3.5 px-4 font-mono text-sm font-semibold text-slate-600 whitespace-nowrap">
                                                                {emp.pr_employee_id}
                                                            </td>
                                                            <td className="py-3.5 px-4">
                                                                <div className="min-w-0">
                                                                    <div className="font-semibold text-slate-900 truncate">
                                                                        {getEmployeeDisplayName(emp)}
                                                                    </div>
                                                                    {emp.pr_designation_name && (
                                                                        <div className="text-sm text-slate-500 truncate">
                                                                            {emp.pr_designation_name}
                                                                        </div>
                                                                    )}
                                                                </div>
                                                            </td>
                                                            <td className="py-3.5 px-4 text-sm text-slate-600">
                                                                {deptText}
                                                            </td>
                                                            <td className="py-3.5 px-4 text-sm font-medium text-slate-700 whitespace-nowrap">
                                                                {formatMonthLabel(rowMonth)}
                                                            </td>
                                                            <td className="py-3.5 px-3 text-center whitespace-nowrap">
                                                                {!row.isCalculated ? (
                                                                    <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-800 border border-amber-200">
                                                                        {row.otStatusLabel}
                                                                    </span>
                                                                ) : hasOt ? (
                                                                    <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-sm font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                                                        Assigned
                                                                    </span>
                                                                ) : (
                                                                    <span className="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-slate-100 text-slate-500 border border-slate-200">
                                                                        Not Assigned
                                                                    </span>
                                                                )}
                                                            </td>
                                                            <td className="py-3.5 px-3 text-center text-sm text-slate-600 tabular-nums whitespace-nowrap">
                                                                {row.isCalculated ? rateLabel : '—'}
                                                            </td>
                                                            <td className="py-3.5 px-3 text-center font-bold text-slate-900 tabular-nums whitespace-nowrap">
                                                                {row.isCalculated ? formatHoursToHM(otMinutes / 60) : '—'}
                                                            </td>
                                                            <td className={`py-3.5 px-4 text-center font-bold tabular-nums whitespace-nowrap ${hasOt ? 'text-emerald-600' : 'text-slate-400'}`}>
                                                                {row.isCalculated ? formatINR(otAmount) : '—'}
                                                            </td>
                                                            <td className="py-3.5 px-4 text-center font-semibold tabular-nums whitespace-nowrap text-blue-600">
                                                                {row.isCalculated ? formatINR(emp.paidOtAmount || 0) : '—'}
                                                            </td>
                                                            <td className={`py-3.5 px-4 text-center font-bold tabular-nums whitespace-nowrap ${(emp.remainingOtAmount ?? otAmount) > 0 ? 'text-amber-600' : 'text-slate-400'}`}>
                                                                {row.isCalculated ? formatINR(emp.remainingOtAmount ?? otAmount) : '—'}
                                                            </td>
                                                            <td className="py-3.5 px-4 text-right whitespace-nowrap">
                                                                <span className="inline-flex items-center gap-1 text-sm font-semibold text-indigo-600 group-hover:translate-x-0.5 transition-transform">
                                                                    View
                                                                    <ChevronRight className="w-4 h-4" />
                                                                </span>
                                                            </td>
                                                        </tr>
                                                    );
                                                })}
                                            </tbody>
                                            <tfoot>
                                                <tr className="bg-indigo-50/90 border-t-2 border-indigo-200 divide-x divide-slate-300 text-base font-bold text-slate-900">
                                                    <td colSpan={6} className="py-4 px-4">
                                                        <div className="flex items-center gap-2.5">
                                                            <span className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-indigo-600 text-white text-xs font-bold uppercase tracking-wider">
                                                                {totalPages > 1 ? 'Page Total' : 'Grand Total'}
                                                            </span>
                                                            <span className="text-sm font-semibold text-slate-700">
                                                                ({filteredSummaries.length}{totalPages > 1 ? ` of ${totalEmployees}` : ''} {filteredSummaries.length === 1 ? 'Employee' : 'Employees'})
                                                            </span>
                                                        </div>
                                                    </td>
                                                    <td className="py-4 px-3 text-center text-indigo-800 tabular-nums whitespace-nowrap">
                                                        {formatHoursToHM(overviewKpis.totalMinutes / 60)}
                                                    </td>
                                                    <td className="py-4 px-4 text-center text-emerald-700 tabular-nums whitespace-nowrap">
                                                        {formatINR(overviewKpis.totalAmount)}
                                                    </td>
                                                    <td />
                                                </tr>
                                            </tfoot>
                                        </table>
                                    )}
                                </div>

                                {/* Mobile Cards */}
                                <div className="block md:hidden divide-y divide-slate-100">
                                    {overviewFromMonth !== overviewToMonth ? (
                                        filteredSummaries.map(emp => {
                                            const empRows = overviewDisplayRows.filter(r => r.emp.id === emp.id);
                                            if (empRows.length === 0) return null;
                                            const deptText = [emp.pr_department_name, emp.pr_subcategory_name].filter(Boolean).join(' / ') || 'Unassigned';
                                            return (
                                                <div key={`mob-grp-${emp.id}`} className="p-4 space-y-2.5 bg-white">
                                                    <div
                                                        onClick={() => handleSelectEmployee(emp)}
                                                        className="flex items-center justify-between gap-2 pb-2 border-b border-indigo-100 cursor-pointer"
                                                    >
                                                        <div className="min-w-0">
                                                            <div className="font-bold text-slate-900 text-base truncate">{getEmployeeDisplayName(emp)}</div>
                                                            <div className="text-xs text-slate-500 truncate">{deptText}</div>
                                                        </div>
                                                        <span className="text-xs font-mono font-bold bg-indigo-50 px-2.5 py-0.5 rounded text-indigo-700 border border-indigo-200 whitespace-nowrap shrink-0">
                                                            ID: {emp.pr_employee_id}
                                                        </span>
                                                    </div>
                                                    <div className="divide-y divide-slate-100">
                                                        {empRows.map(row => (
                                                            <div
                                                                key={row.rowKey}
                                                                onClick={() => handleSelectEmployee(emp, row.month)}
                                                                className="flex items-center justify-between text-sm py-2 cursor-pointer"
                                                            >
                                                                <span className="text-slate-700 font-medium">{formatMonthLabel(row.month)}</span>
                                                                {!row.isCalculated ? (
                                                                    <span className="text-amber-700 font-semibold text-xs px-2 py-0.5 rounded-full bg-amber-100 border border-amber-200">
                                                                        {row.otStatusLabel}
                                                                    </span>
                                                                ) : (
                                                                    <span className={row.hasOt ? 'text-emerald-700 font-semibold text-xs' : 'text-slate-400 text-xs'}>
                                                                        {row.hasOt ? 'Assigned' : 'Not Assigned'}
                                                                    </span>
                                                                )}
                                                                <div className="flex items-center gap-3 font-bold tabular-nums">
                                                                    <span className="text-slate-900">{row.isCalculated ? formatHoursToHM(row.otMinutes / 60) : '—'}</span>
                                                                    <span className={row.hasOt ? 'text-emerald-600' : 'text-slate-400'}>{row.isCalculated ? formatINR(row.otAmount) : '—'}</span>
                                                                </div>
                                                            </div>
                                                        ))}
                                                    </div>
                                                    {(() => {
                                                        const empTotalMins = empRows.reduce((s, r) => s + (r.otMinutes || 0), 0);
                                                        const empTotalAmt = roundCurrency(empRows.reduce((s, r) => s + (r.otAmount || 0), 0));
                                                        return (
                                                            <div className="flex items-center justify-between text-sm pt-2 mt-1 border-t border-slate-200 font-bold">
                                                                <span className="text-slate-700">Employee Grand Total ({empRows.length} mos)</span>
                                                                <div className="flex items-center gap-3 tabular-nums">
                                                                    <span className="text-indigo-700">{formatHoursToHM(empTotalMins / 60)}</span>
                                                                    <span className="text-emerald-700">{formatINR(empTotalAmt)}</span>
                                                                </div>
                                                            </div>
                                                        );
                                                    })()}
                                                </div>
                                            );
                                        })
                                    ) : (
                                        overviewDisplayRows.map(row => {
                                            const { emp, month: rowMonth, hasOt, otMinutes, otAmount } = row;
                                            const deptText = [emp.pr_department_name, emp.pr_subcategory_name].filter(Boolean).join(' / ') || 'Unassigned';
                                            return (
                                                <div
                                                    key={row.rowKey}
                                                    tabIndex={0}
                                                    role="button"
                                                    onClick={() => handleSelectEmployee(emp, rowMonth)}
                                                    onKeyDown={(e) => {
                                                        if (e.key === 'Enter' || e.key === ' ') {
                                                            e.preventDefault();
                                                            handleSelectEmployee(emp, rowMonth);
                                                        }
                                                    }}
                                                    className="p-4 hover:bg-indigo-50/40 focus:bg-indigo-50/70 focus:outline-none cursor-pointer space-y-2"
                                                >
                                                    <div className="flex items-center justify-between gap-2">
                                                        <div className="min-w-0">
                                                            <div className="font-bold text-slate-900 text-base truncate">{getEmployeeDisplayName(emp)}</div>
                                                            <div className="text-sm text-slate-500 truncate">{deptText}</div>
                                                        </div>
                                                        <span className="text-sm font-mono font-semibold bg-slate-100 px-2.5 py-0.5 rounded text-slate-700 whitespace-nowrap shrink-0">
                                                            ID: {emp.pr_employee_id}
                                                        </span>
                                                    </div>
                                                    <div className="flex items-center justify-between text-sm pt-1">
                                                        <span className="text-slate-500 font-medium">{formatMonthLabel(rowMonth)}</span>
                                                        {!row.isCalculated ? (
                                                            <span className="text-amber-700 font-semibold text-xs px-2 py-0.5 rounded-full bg-amber-100 border border-amber-200">
                                                                {row.otStatusLabel}
                                                            </span>
                                                        ) : (
                                                            <span className={hasOt ? 'text-emerald-700 font-semibold' : 'text-slate-400'}>
                                                                {hasOt ? 'Assigned' : 'Not Assigned'}
                                                            </span>
                                                        )}
                                                        <div className="flex items-center gap-3 font-bold tabular-nums">
                                                            <span className="text-slate-900">{row.isCalculated ? formatHoursToHM(otMinutes / 60) : '—'}</span>
                                                            <span className={hasOt ? 'text-emerald-600' : 'text-slate-400'}>{row.isCalculated ? formatINR(otAmount) : '—'}</span>
                                                        </div>
                                                    </div>
                                                </div>
                                            );
                                        })
                                    )}
                                </div>

                                {/* Pagination Footer */}
                                {totalEmployees > 0 && (
                                    <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 bg-slate-50/80 border-t border-slate-200 text-sm text-slate-600">
                                        <span>
                                            Showing <span className="font-semibold text-slate-900">{(currentPage - 1) * pageSize + 1}</span>
                                            {' – '}
                                            <span className="font-semibold text-slate-900">{Math.min(currentPage * pageSize, totalEmployees)}</span>
                                            {' of '}
                                            <span className="font-semibold text-slate-900">{totalEmployees}</span> employees
                                        </span>

                                        {totalPages > 1 && (
                                            <div className="flex items-center gap-1.5">
                                                <button
                                                    type="button"
                                                    disabled={currentPage <= 1 || loadingSummary}
                                                    onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                                                    className="px-3.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed font-semibold text-slate-700 cursor-pointer"
                                                >
                                                    Prev
                                                </button>

                                                {(() => {
                                                    const pages: Array<number | 'ellipsis'> = [];
                                                    for (let p = 1; p <= totalPages; p++) {
                                                        if (p === 1 || p === totalPages || Math.abs(p - currentPage) <= 1) {
                                                            pages.push(p);
                                                        } else if (pages[pages.length - 1] !== 'ellipsis') {
                                                            pages.push('ellipsis');
                                                        }
                                                    }
                                                    return pages.map((item, idx) =>
                                                        item === 'ellipsis' ? (
                                                            <span key={`el-${idx}`} className="px-1.5 text-slate-400">...</span>
                                                        ) : (
                                                            <button
                                                                key={item}
                                                                type="button"
                                                                disabled={loadingSummary}
                                                                onClick={() => setCurrentPage(item)}
                                                                className={`min-w-[34px] px-2.5 py-1.5 rounded-lg border font-semibold cursor-pointer transition-colors ${
                                                                    item === currentPage
                                                                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                                                                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                                                                }`}
                                                            >
                                                                {item}
                                                            </button>
                                                        )
                                                    );
                                                })()}

                                                <button
                                                    type="button"
                                                    disabled={currentPage >= totalPages || loadingSummary}
                                                    onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                                                    className="px-3.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed font-semibold text-slate-700 cursor-pointer"
                                                >
                                                    Next
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </>
                        )}
                    </div>
                </div>
            ) : (
                /* ============================================================== */
                /* VIEW 2: SPECIFIC EMPLOYEE OT DETAILS                           */
                /* ============================================================== */
                <div className="space-y-2.5">
                    {/* Calm Employee Identity + 3 KPI Summary Cards */}
                    <div className="grid grid-cols-1 xl:grid-cols-12 gap-3">
                        <div className="xl:col-span-5 bg-white border border-slate-200/80 rounded-xl px-4 py-3 shadow-xs flex flex-wrap sm:flex-nowrap items-center justify-between gap-3">
                            <div className="min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                    <h2 className="text-lg sm:text-xl font-bold text-slate-900 truncate">
                                        {getEmployeeDisplayName(selectedEmployee)}
                                    </h2>
                                    <span className="text-sm font-semibold px-2.5 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200 whitespace-nowrap">
                                        ID: {selectedEmployee.pr_employee_id}
                                    </span>
                                </div>
                                <p className="text-sm text-slate-500 mt-1 truncate">
                                    {[[selectedEmployee.pr_department_name, selectedEmployee.pr_subcategory_name].filter(Boolean).join(' / '), selectedEmployee.pr_designation_name].filter(Boolean).join(' • ') || 'Employee'}
                                </p>
                            </div>

                            {assignedDetailMonths.length > 0 ? (
                                <span className="inline-flex items-center gap-1.5 text-sm font-semibold px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 whitespace-nowrap shrink-0">
                                    <CheckCircle2 className="w-4 h-4" />
                                    OT Active
                                </span>
                            ) : (
                                <span className="inline-flex items-center gap-1.5 text-sm font-semibold px-3 py-1 rounded-full bg-slate-100 text-slate-500 border border-slate-200 whitespace-nowrap shrink-0">
                                    Not Assigned
                                </span>
                            )}
                        </div>

                        <div className="xl:col-span-7 grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <div className="bg-white border border-slate-200/80 rounded-xl px-4 py-3 shadow-xs flex flex-col justify-between min-w-0">
                                <span className="text-xs font-medium text-slate-500">Total OT Hours</span>
                                <span className="text-xl sm:text-2xl font-bold text-slate-900 tabular-nums whitespace-nowrap mt-0.5">
                                    {detailTotals.hoursDisplay}
                                </span>
                                <span className="text-xs text-slate-500 mt-0.5 truncate">
                                    {formatMonthShort(fromMonth)} – {formatMonthShort(toMonth)}
                                </span>
                            </div>

                            <div className="bg-white border border-slate-200/80 rounded-xl px-4 py-3 shadow-xs flex flex-col justify-between min-w-0">
                                <span className="text-xs font-medium text-slate-500">Total OT Amount</span>
                                <span className="text-xl sm:text-2xl font-bold text-emerald-600 tabular-nums whitespace-nowrap mt-0.5">
                                    {formatINR(detailTotals.totalAmount)}
                                </span>
                                <span className="text-xs text-slate-500 mt-0.5 truncate">
                                    {selectedEmployee.hasSplitRates
                                        ? 'Split rates'
                                        : selectedEmployee.otRatePerHour > 0
                                            ? `₹${selectedEmployee.otRatePerHour.toFixed(2)}/hr`
                                            : 'Calculated OT'}
                                </span>
                            </div>

                            <div className="bg-white border border-slate-200/80 rounded-xl px-4 py-3 shadow-xs flex flex-col justify-between min-w-0">
                                <span className="text-xs font-medium text-slate-500">OT Assigned Months</span>
                                <span className="text-xl sm:text-2xl font-bold text-slate-900 tabular-nums whitespace-nowrap mt-0.5">
                                    {assignedDetailMonths.length}{' '}
                                    <span className="text-sm font-medium text-slate-400">/ {otData.length}</span>
                                </span>
                                <span className="text-xs text-slate-500 mt-0.5 truncate">in range</span>
                            </div>
                        </div>
                    </div>

                    {/* Master-Detail Content */}
                    {loadingDetail ? (
                        <div className="bg-white rounded-2xl shadow-xs border border-slate-200/80 p-12 text-center">
                            <div className="inline-block animate-spin rounded-full h-8 w-8 border-4 border-slate-200 border-t-indigo-600 mb-3"></div>
                            <p className="text-base text-slate-500 font-medium">Loading employee OT details...</p>
                        </div>
                    ) : detailError ? (
                        <div className="bg-rose-50 text-rose-700 p-4 rounded-2xl border border-rose-200 text-base font-medium">
                            {detailError}
                        </div>
                    ) : (
                        <div className="flex flex-col lg:flex-row gap-4 items-start">
                            {/* Left Rail: Compact Monthly Summary */}
                            <div className="w-full lg:w-[275px] shrink-0 bg-white border border-slate-200/80 rounded-2xl shadow-xs overflow-hidden">
                                <div className="px-4 py-3.5 border-b border-slate-200/80 bg-slate-50/50 flex items-center justify-between gap-2">
                                    <div>
                                        <h3 className="text-base sm:text-lg font-bold text-slate-900">Monthly Summary</h3>
                                        <p className="text-sm text-slate-500">Select a month to inspect daily logs</p>
                                    </div>
                                    <span className="text-sm font-semibold px-3 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                                        {assignedDetailMonths.length} Assigned
                                    </span>
                                </div>

                                <div className="p-3 space-y-2.5 max-h-[540px] overflow-y-auto">
                                    {visibleDetailMonths.length === 0 ? (
                                        <div className="p-6 text-center text-sm text-slate-500">
                                            {otData.length > 0 && otData.every(d => d.is_calculated === false) ? (
                                                <span className="font-semibold text-amber-700">
                                                    {otData.some(d => d.ot_status === 'STILL_NOT_CALCULATED')
                                                        ? 'Still now not calculated on this month'
                                                        : 'Not Yet calculated on this month'}
                                                </span>
                                            ) : (
                                                <>OT is not assigned for this employee in the selected range. Check &ldquo;Show unassigned months&rdquo; above to see all months.</>
                                            )}
                                        </div>
                                    ) : (
                                        visibleDetailMonths.map((m) => {
                                            const currentMonthStr = getMonthOffsetStr(0);
                                            const isAssigned = m.is_ot_assigned === true;
                                            const isSelected = isAssigned && selectedMonthKey === m.month;

                                            if (!isAssigned) {
                                                const isNotCalc = m.is_calculated === false;
                                                return (
                                                    <div
                                                        key={m.month}
                                                        className={`px-3.5 py-3 rounded-xl border border-dashed flex items-center justify-between gap-2 text-sm ${
                                                            isNotCalc
                                                                ? 'border-amber-200 bg-amber-50/60'
                                                                : 'border-slate-200 bg-slate-50/60'
                                                        }`}
                                                    >
                                                        <span className="font-medium text-slate-600">{formatMonthLabel(m.month)}</span>
                                                        <span className={isNotCalc ? 'text-amber-700 font-semibold text-xs text-right' : 'text-slate-400 font-medium'}>
                                                            {isNotCalc ? (m.ot_status_label || 'Not Yet calculated on this month') : 'OT Not Assigned'}
                                                        </span>
                                                    </div>
                                                );
                                            }

                                            return (
                                                <button
                                                    key={m.month}
                                                    type="button"
                                                    onClick={() => setSelectedMonthKey(m.month)}
                                                    className={`w-full text-left p-4 rounded-xl border transition-all cursor-pointer ${
                                                        isSelected
                                                            ? 'border-indigo-500 bg-indigo-50/50 ring-1 ring-indigo-500 shadow-xs'
                                                            : 'border-slate-200 bg-white hover:bg-slate-50 hover:border-slate-300'
                                                    }`}
                                                >
                                                    <div className="flex items-center justify-between gap-2 flex-wrap">
                                                        <span className="text-base font-bold text-slate-900">
                                                            {formatMonthLabel(m.month)}
                                                        </span>
                                                        <div className="flex items-center gap-1.5">
                                                            {m.month === currentMonthStr && (
                                                                <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-indigo-600 text-white uppercase tracking-wider">
                                                                    Current
                                                                </span>
                                                            )}
                                                            <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                                                                Assigned
                                                            </span>
                                                        </div>
                                                    </div>

                                                    <div className="mt-2.5 flex items-center justify-between text-sm">
                                                        <div>
                                                            <span className="text-slate-500">Hours:</span>
                                                            <span className="font-bold text-slate-900 ml-1 tabular-nums">
                                                                {formatHoursToHM(m.otMinutes !== undefined ? m.otMinutes / 60 : m.otHours)}
                                                            </span>
                                                        </div>
                                                        <div>
                                                            <span className="text-slate-500">Pay:</span>
                                                            <span className="font-bold text-emerald-600 ml-1 tabular-nums">
                                                                {formatINR(getMonthTotalAmount(m))}
                                                            </span>
                                                        </div>
                                                    </div>

                                                    <div className="mt-1.5 flex items-center justify-between text-xs sm:text-sm text-slate-500">
                                                        <span>
                                                            {m.hasSplitRates && m.appliedRates && m.appliedRates.length > 1
                                                                ? `Split Rates (${m.appliedRates.map(r => `₹${r}`).join(' / ')})`
                                                                : m.otRatePerHour && m.otRatePerHour > 0
                                                                    ? `₹${m.otRatePerHour.toFixed(2)} / hr`
                                                                    : 'Calculated OT'}
                                                        </span>
                                                        {m.otAmount === 0 && m.otHours > 0 && (
                                                            <span className="text-amber-600 font-medium">Payroll pending</span>
                                                        )}
                                                    </div>
                                                </button>
                                            );
                                        })
                                    )}
                                </div>
                            </div>

                            {/* Right Main Pane: Daily Overtime Breakdown */}
                            <div className="w-full lg:flex-1 min-w-0 bg-white border border-slate-200/80 rounded-2xl shadow-xs overflow-hidden">
                                <div className="px-5 py-4 border-b border-slate-200/80 bg-slate-50/50 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                                    <div>
                                        <div className="flex items-center gap-2.5 flex-wrap">
                                            <h3 className="text-base sm:text-lg font-bold text-slate-900">
                                                {activeMonthData
                                                    ? `Daily Overtime Breakdown — ${formatMonthLabel(activeMonthData.month)}`
                                                    : 'Daily Overtime Breakdown'}
                                            </h3>
                                            {activeMonthData && (
                                                <span className="text-xs sm:text-sm font-semibold px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                                                    OT Assigned
                                                </span>
                                            )}
                                        </div>
                                        <p className="text-sm text-slate-500 mt-0.5">
                                            {activeMonthData
                                                ? `${activeMonthData.dailyDetails?.length || 0} overtime days recorded`
                                                : 'Select an OT-assigned month on the left to inspect daily logs'}
                                        </p>
                                    </div>

                                    {activeMonthData && (
                                        <button
                                            type="button"
                                            onClick={() => handleExportPDF(activeMonthData.month)}
                                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-semibold bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 transition-colors cursor-pointer self-start sm:self-auto"
                                        >
                                            <Download className="w-4 h-4" />
                                            Month PDF
                                        </button>
                                    )}
                                </div>

                                {!activeMonthData ? (
                                    <div className="py-14 text-center text-base text-slate-500">
                                        {otData.length > 0 && otData.every(d => d.is_calculated === false) ? (
                                            <span className="font-semibold text-amber-700">
                                                {otData.some(d => d.ot_status === 'STILL_NOT_CALCULATED')
                                                    ? 'Still now not calculated on this month'
                                                    : 'Not Yet calculated on this month'}
                                            </span>
                                        ) : (
                                            'No assigned OT month selected.'
                                        )}
                                    </div>
                                ) : !activeMonthData.dailyDetails || activeMonthData.dailyDetails.length === 0 ? (
                                    <div className="py-14 text-center text-base text-slate-500">
                                        No daily overtime entries found for {formatMonthLabel(activeMonthData.month)} in attendance logs.
                                    </div>
                                ) : (
                                    <>
                                        {/* Desktop Daily Table */}
                                        <div className="hidden md:block overflow-x-auto">
                                            <table className="w-full text-left border-collapse border-t border-slate-300">
                                                <thead>
                                                    <tr className="bg-slate-50 border-b border-slate-300 divide-x divide-slate-300 text-xs sm:text-sm font-bold text-slate-600 uppercase tracking-wider">
                                                        <th className="py-3.5 px-4">Date</th>
                                                        <th className="py-3.5 px-3">Status</th>
                                                        <th className="py-3.5 px-3 text-center">Punch In</th>
                                                        <th className="py-3.5 px-3 text-center">Punch Out</th>
                                                        <th className="py-3.5 px-3 text-right">Raw OT</th>
                                                        <th className="py-3.5 px-3 text-right">Total Time</th>
                                                        <th className="py-3.5 px-3 text-center">Remarks &amp; Eligible OT</th>
                                                        <th className="py-3.5 px-4 text-right">Est. Amount</th>
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-slate-300 text-sm sm:text-base">
                                                    {activeMonthData.dailyDetails.map((day, dIdx) => {
                                                        const derived = getDailyRowDerived(activeMonthData, day);

                                                        const [y, m, d] = day.date.split('-');
                                                        const formattedDate = new Date(parseInt(y), parseInt(m) - 1, parseInt(d)).toLocaleDateString('en-US', {
                                                            weekday: 'short',
                                                            month: 'short',
                                                            day: '2-digit',
                                                            year: 'numeric'
                                                        });

                                                        return (
                                                            <tr key={dIdx} className="divide-x divide-slate-300 hover:bg-slate-50/80 transition-colors">
                                                                <td className="py-3.5 px-4 font-semibold text-slate-900 whitespace-nowrap">{formattedDate}</td>
                                                                <td className="py-3.5 px-3">
                                                                    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs sm:text-sm font-semibold ${
                                                                        day.status === 'PRESENT'
                                                                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                                                            : day.status === 'HALF_DAY'
                                                                                ? 'bg-amber-50 text-amber-700 border border-amber-200'
                                                                                : 'bg-slate-100 text-slate-700'
                                                                    }`}>
                                                                        {derived.statusLabel}
                                                                    </span>
                                                                </td>
                                                                <td className="py-3.5 px-3 text-center text-slate-600 whitespace-nowrap">{day.checkIn || '-'}</td>
                                                                <td className="py-3.5 px-3 text-center text-slate-600 whitespace-nowrap">{day.checkOut || '-'}</td>
                                                                <td className="py-3.5 px-3 text-right font-bold text-indigo-700 tabular-nums whitespace-nowrap">
                                                                    {formatHoursToHM(derived.rawOtMins / 60)}
                                                                </td>
                                                                <td className="py-3.5 px-3 text-right font-semibold text-slate-800 tabular-nums whitespace-nowrap">
                                                                    {formatHoursToHM(derived.workHours)}
                                                                </td>
                                                                <td className="py-3.5 px-3 text-center">
                                                                    <div className="flex flex-col items-center gap-1">
                                                                        {day.remarks ? (
                                                                            <span className={`inline-flex items-center px-2.5 py-0.5 rounded text-xs sm:text-sm font-medium ${
                                                                                day.remarks === 'Valid'
                                                                                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                                                                    : day.remarks.includes('Below min')
                                                                                        ? 'bg-orange-50 text-orange-700 border border-orange-200'
                                                                                        : day.remarks.includes('Capped')
                                                                                            ? 'bg-blue-50 text-blue-700 border border-blue-200'
                                                                                            : 'bg-amber-50 text-amber-700 border border-amber-200'
                                                                            }`}>
                                                                                {day.remarks}{activeMonthData.hasSplitRates && derived.hourlyRate > 0 ? ` @ ₹${derived.hourlyRate}/hr` : ''}
                                                                            </span>
                                                                        ) : (
                                                                            <span className="text-slate-400">-</span>
                                                                        )}
                                                                        <span className="text-xs sm:text-sm font-semibold text-indigo-700">
                                                                            Eligible: {formatHoursToHM(derived.eligOtMins / 60)}
                                                                        </span>
                                                                    </div>
                                                                </td>
                                                                <td className="py-3.5 px-4 text-right font-bold text-emerald-600 tabular-nums whitespace-nowrap">
                                                                    {formatINR(derived.dailyAmount)}
                                                                </td>
                                                            </tr>
                                                        );
                                                    })}
                                                </tbody>
                                                <tfoot>
                                                    <tr className="border-t-2 border-indigo-200 bg-indigo-50/90 font-bold text-sm sm:text-base text-slate-900">
                                                        <td className="py-4 px-4" colSpan={4}>
                                                            <div className="flex items-center gap-2.5">
                                                                <span className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-indigo-600 text-white text-xs font-bold uppercase tracking-wider">
                                                                    Total
                                                                </span>
                                                                <span className="text-slate-700 font-semibold">
                                                                    {activeMonthData.dailyDetails.length} {activeMonthData.dailyDetails.length === 1 ? 'Day' : 'Days'}
                                                                </span>
                                                            </div>
                                                        </td>
                                                        <td className="py-4 px-3 text-right text-indigo-800 tabular-nums whitespace-nowrap">
                                                            {formatHoursToHM(
                                                                activeMonthData.dailyDetails.reduce(
                                                                    (sum, d) => sum + getDailyRowDerived(activeMonthData, d).rawOtMins,
                                                                    0
                                                                ) / 60
                                                            )}
                                                        </td>
                                                        <td className="py-4 px-3 text-right text-slate-800 tabular-nums whitespace-nowrap">
                                                            {formatHoursToHM(
                                                                activeMonthData.dailyDetails.reduce(
                                                                    (sum, d) => sum + Math.round(getDailyRowDerived(activeMonthData, d).workHours * 60),
                                                                    0
                                                                ) / 60
                                                            )}
                                                        </td>
                                                        <td className="py-4 px-3 text-center">
                                                            <span className="inline-flex items-center px-3 py-0.5 rounded-full bg-white border border-indigo-200 text-indigo-700 font-bold">
                                                                Eligible: {formatHoursToHM(
                                                                    activeMonthData.dailyDetails.reduce(
                                                                        (sum, d) => sum + getDailyRowDerived(activeMonthData, d).eligOtMins,
                                                                        0
                                                                    ) / 60
                                                                )}
                                                            </span>
                                                        </td>
                                                        <td className="py-4 px-4 text-right whitespace-nowrap">
                                                            <span className="inline-flex items-center px-3 py-1 rounded-lg bg-emerald-600 text-white text-base sm:text-lg font-bold tabular-nums shadow-2xs">
                                                                {formatINR(getMonthTotalAmount(activeMonthData))}
                                                            </span>
                                                        </td>
                                                    </tr>
                                                </tfoot>
                                            </table>
                                        </div>

                                        {/* Mobile Daily Breakdown Cards */}
                                        <div className="block md:hidden divide-y divide-slate-100 p-4">
                                            {activeMonthData.dailyDetails.map((day, dIdx) => {
                                                const derived = getDailyRowDerived(activeMonthData, day);

                                                return (
                                                    <div key={dIdx} className="py-3.5 space-y-1.5">
                                                        <div className="flex items-center justify-between">
                                                            <span className="font-bold text-slate-900 text-base">{day.date}</span>
                                                            <span className="text-sm font-bold text-emerald-600">{formatINR(derived.dailyAmount)}</span>
                                                        </div>
                                                        <div className="text-sm text-slate-600 flex justify-between gap-2">
                                                            <span>Punch: {day.checkIn || '-'} to {day.checkOut || '-'}</span>
                                                            <span>Raw: {formatHoursToHM(derived.rawOtMins / 60)} | Elig: {formatHoursToHM(derived.eligOtMins / 60)}</span>
                                                        </div>
                                                        {day.remarks && (
                                                            <p className="text-xs sm:text-sm text-amber-700">
                                                                {day.remarks}{activeMonthData.hasSplitRates && derived.hourlyRate > 0 ? ` @ ₹${derived.hourlyRate}/hr` : ''}
                                                            </p>
                                                        )}
                                                    </div>
                                                );
                                            })}
                                            <div className="mt-3 px-4 py-3 rounded-xl border-2 border-indigo-200 bg-indigo-50/90 flex justify-between items-center text-sm font-bold">
                                                <div className="flex items-center gap-2">
                                                    <span className="px-2.5 py-0.5 rounded bg-indigo-600 text-white text-xs uppercase tracking-wider">Total</span>
                                                    <span className="text-indigo-700">
                                                        Eligible: {formatHoursToHM(
                                                            activeMonthData.dailyDetails.reduce(
                                                                (sum, d) => sum + getDailyRowDerived(activeMonthData, d).eligOtMins,
                                                                0
                                                            ) / 60
                                                        )}
                                                    </span>
                                                </div>
                                                <span className="px-2.5 py-1 rounded-md bg-emerald-600 text-white tabular-nums">{formatINR(getMonthTotalAmount(activeMonthData))}</span>
                                            </div>
                                        </div>
                                    </>
                                )}
                            </div>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
