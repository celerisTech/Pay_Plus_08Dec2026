"use client";

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { authenticatedFetch } from "@/app/utils/authHelper";
import { clearApiCache } from "@/lib/apiCache";
import { usePermissions } from "@/lib/auth/PermissionsContext";
import InputFocusFix from "@/components/InputFocusFix";
import { focusOnPrimary } from "@/lib/utils/fixInputFocus";
import { 
    Calendar, 
    Plus, 
    Search, 
    Edit2, 
    Trash2, 
    CheckCircle, 
    AlertCircle, 
    Building2, 
    CalendarDays, 
    FileText, 
    Filter,
    Shield,
    ShieldAlert,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    Check,
    Users,
    CalendarCheck,
    AlertTriangle,
    Clock,
    X
} from "lucide-react";

interface Holiday {
    pr_holiday_id: number;
    pr_company_id: number;
    pr_holiday_name: string;
    pr_holiday_date: string;
    pr_holiday_type: 'PAID' | 'UNPAID';
    pr_holiday_session?: 'FULL_DAY' | 'MORNING_HALF' | 'EVENING_HALF';
    pr_applicable_branch: string;
    pr_description?: string;
    pr_is_active: number;
    pr_company_name?: string;
}

interface HolidaySummary {
    totalHolidays: number;
    paidHolidays: number;
    unpaidHolidays: number;
}

export default function LeaveAllocationPage() {
    const { hasPermission } = usePermissions();

    const canView = hasPermission('LEAVE_ALLOCATION', 'view') || hasPermission('HOLIDAY', 'view');
    const canCreate = hasPermission('LEAVE_ALLOCATION', 'create') || hasPermission('HOLIDAY', 'create');
    const canEdit = hasPermission('LEAVE_ALLOCATION', 'edit') || hasPermission('HOLIDAY', 'edit');
    const canDelete = hasPermission('LEAVE_ALLOCATION', 'delete') || hasPermission('HOLIDAY', 'delete');

    const currentYear = new Date().getFullYear();
    const [selectedYear, setSelectedYear] = useState<number>(currentYear);
    const [companies, setCompanies] = useState<any[]>([]);
    const [departments, setDepartments] = useState<any[]>([]);
    const [selectedCompanyId, setSelectedCompanyId] = useState<string>("");
    const [holidays, setHolidays] = useState<Holiday[]>([]);
    const [summary, setSummary] = useState<HolidaySummary>({ totalHolidays: 0, paidHolidays: 0, unpaidHolidays: 0 });
    const [loading, setLoading] = useState<boolean>(true);
    const [searchQuery, setSearchQuery] = useState<string>("");
    const [typeFilter, setTypeFilter] = useState<'ALL' | 'PAID' | 'UNPAID'>('ALL');
    const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

    useEffect(() => {
        if (!message) return;
        const timer = setTimeout(() => {
            setMessage(null);
        }, 4000);
        return () => clearTimeout(timer);
    }, [message]);

    // Modal state
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [isEditMode, setIsEditMode] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [deleteModalOpen, setDeleteModalOpen] = useState(false);
    const [holidayToDelete, setHolidayToDelete] = useState<Holiday | null>(null);

    const getTodayDateStr = () => {
        const now = new Date();
        const y = now.getFullYear();
        const m = String(now.getMonth() + 1).padStart(2, '0');
        const d = String(now.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    };

    const [formData, setFormData] = useState({
        pr_holiday_id: 0,
        pr_company_id: "",
        pr_holiday_name: "Emergency",
        pr_from_date: getTodayDateStr(),
        pr_to_date: getTodayDateStr(),
        pr_holiday_date: getTodayDateStr(),
        pr_holiday_type: "PAID" as "PAID" | "UNPAID",
        pr_holiday_session: "FULL_DAY" as "FULL_DAY" | "MORNING_HALF" | "EVENING_HALF",
        pr_applicable_branch: "ALL",
        pr_description: ""
    });

    // Sunday Week-Off Toggle state
    const [autoSundayWeekOff, setAutoSundayWeekOff] = useState<boolean>(false);
    const [autoSundayWeekOffUntil, setAutoSundayWeekOffUntil] = useState<string | null>(null);
    const [toggleLoading, setToggleLoading] = useState<boolean>(false);

    // Holiday Name custom dropdown state
    const [isHolidayDropdownOpen, setIsHolidayDropdownOpen] = useState(false);
    const [isCustomHoliday, setIsCustomHoliday] = useState(false);
    const [customHolidayName, setCustomHolidayName] = useState("");
    const holidayDropdownRef = useRef<HTMLDivElement>(null);

    const HOLIDAY_PRESETS = useMemo(() => [
        {
            id: "Emergency",
            title: "Emergency",
            badge: "Urgent Off",
            badgeClass: "bg-rose-100 text-rose-700 border-rose-200",
            iconClass: "text-rose-600 bg-rose-50 border-rose-200",
            description: "Unplanned emergency leave/closure for staff"
        },
        {
            id: "Comp Off",
            title: "Comp Off",
            badge: "Compensatory Off",
            badgeClass: "bg-emerald-100 text-emerald-700 border-emerald-200",
            iconClass: "text-emerald-600 bg-emerald-50 border-emerald-200",
            description: "Compensatory off earned for working on off-days"
        },
        {
            id: "Week-Off",
            title: "Week-Off",
            badge: "Weekly Off",
            badgeClass: "bg-purple-100 text-purple-700 border-purple-200",
            iconClass: "text-purple-600 bg-purple-50 border-purple-200",
            description: "Company customized weekly off day for employees"
        }
    ], []);

    // Year dropdown state
    const [isYearDropdownOpen, setIsYearDropdownOpen] = useState(false);
    const [yearSearchTerm, setYearSearchTerm] = useState("");
    const yearDropdownRef = useRef<HTMLDivElement>(null);

    // Month filter state (0 = All Months, 1..12 = specific month)
    const MONTH_NAMES = useMemo(() => [
        "January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December"
    ], []);
    const [selectedMonth, setSelectedMonth] = useState<number>(0);
    const [isMonthDropdownOpen, setIsMonthDropdownOpen] = useState(false);
    const monthDropdownRef = useRef<HTMLDivElement>(null);

    // Applicable To (Department) custom dropdown and multi-select state
    const [isDeptDropdownOpen, setIsDeptDropdownOpen] = useState(false);
    const [selectedDepts, setSelectedDepts] = useState<string[]>(['ALL']);
    const [deptSearchTerm, setDeptSearchTerm] = useState<string>("");
    const deptDropdownRef = useRef<HTMLDivElement>(null);

    const toggleDept = (deptName: string) => {
        setSelectedDepts(prev => {
            const withoutAll = prev.filter(d => d !== 'ALL');
            if (withoutAll.includes(deptName)) {
                const next = withoutAll.filter(d => d !== deptName);
                return next.length === 0 ? ['ALL'] : next;
            } else {
                return [...withoutAll, deptName];
            }
        });
    };

    const selectAllDepts = () => {
        setSelectedDepts(['ALL']);
    };

    const filteredDepts = useMemo(() => {
        if (!deptSearchTerm.trim()) return departments;
        return departments.filter((d: any) =>
            d.pr_department_name?.toLowerCase().includes(deptSearchTerm.toLowerCase())
        );
    }, [departments, deptSearchTerm]);

    // Close dropdowns on click outside
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (yearDropdownRef.current && !yearDropdownRef.current.contains(e.target as Node)) {
                setIsYearDropdownOpen(false);
            }
            if (monthDropdownRef.current && !monthDropdownRef.current.contains(e.target as Node)) {
                setIsMonthDropdownOpen(false);
            }
            if (deptDropdownRef.current && !deptDropdownRef.current.contains(e.target as Node)) {
                setIsDeptDropdownOpen(false);
            }
            if (holidayDropdownRef.current && !holidayDropdownRef.current.contains(e.target as Node)) {
                setIsHolidayDropdownOpen(false);
            }
        };
        if (isYearDropdownOpen || isMonthDropdownOpen || isDeptDropdownOpen || isHolidayDropdownOpen) {
            document.addEventListener("mousedown", handleClickOutside);
        }
        return () => {
            document.removeEventListener("mousedown", handleClickOutside);
        };
    }, [isYearDropdownOpen, isMonthDropdownOpen, isDeptDropdownOpen, isHolidayDropdownOpen]);

    // Available years: wide range (descending order e.g. 2035 down to 2010), matching user's image
    const availableYears = useMemo(() => {
        const list: number[] = [];
        const start = Math.max(currentYear + 10, selectedYear + 5);
        const end = Math.min(currentYear - 20, selectedYear - 5);
        for (let y = start; y >= end; y--) {
            list.push(y);
        }
        if (!list.includes(selectedYear)) {
            list.push(selectedYear);
            list.sort((a, b) => b - a);
        }
        return list;
    }, [currentYear, selectedYear]);

    const filteredYears = useMemo(() => {
        const term = yearSearchTerm.trim();
        if (!term) return availableYears;
        const matches = availableYears.filter(y => String(y).includes(term));
        const parsed = Number.parseInt(term, 10);
        if (!Number.isNaN(parsed) && parsed > 1900 && parsed < 2200 && !matches.includes(parsed)) {
            return [parsed, ...matches];
        }
        return matches;
    }, [availableYears, yearSearchTerm]);

    // Fetch companies on mount
    useEffect(() => {
        async function fetchCompanies() {
            try {
                const res = await authenticatedFetch('/api/company');
                const data = await res.json();
                if (data.success && data.data && data.data.length > 0) {
                    setCompanies(data.data);
                    setSelectedCompanyId(String(data.data[0].pr_company_id));
                }
            } catch (err) {
                console.error("Error fetching companies:", err);
            }
        }
        void fetchCompanies();
    }, []);

    // Fetch departments whenever company changes
    useEffect(() => {
        async function fetchDepartments() {
            if (!selectedCompanyId) return;
            try {
                const res = await authenticatedFetch(`/api/department?companyId=${selectedCompanyId}`);
                const data = await res.json();
                if (data.success && data.data) {
                    const depts = data.data || [];
                    setDepartments(depts);
                }
            } catch (err) {
                console.error("Error fetching departments:", err);
            }
        }
        void fetchDepartments();
    }, [selectedCompanyId, isEditMode]);

    // Fetch holidays
    const fetchHolidays = useCallback(async () => {
        if (!selectedCompanyId) return;
        setLoading(true);
        try {
            let url = `/api/holiday?companyId=${selectedCompanyId}&year=${selectedYear}`;
            if (selectedMonth > 0) {
                url += `&month=${selectedMonth}`;
            }
            if (searchQuery.trim()) {
                url += `&search=${encodeURIComponent(searchQuery.trim())}`;
            }
            if (typeFilter !== 'ALL') {
                url += `&type=${typeFilter}`;
            }
            const res = await authenticatedFetch(url);
            const data = await res.json();
            if (data.success) {
                setHolidays(data.data || []);
                if (data.summary) {
                    setSummary(data.summary);
                }
            } else {
                setMessage({ type: 'error', text: data.message || 'Failed to load holidays' });
            }
        } catch (err: any) {
            console.error("Error loading holidays:", err);
            setMessage({ type: 'error', text: 'Error connecting to holiday service' });
        } finally {
            setLoading(false);
        }
    }, [selectedCompanyId, selectedYear, selectedMonth, searchQuery, typeFilter]);

    useEffect(() => {
        void fetchHolidays();
    }, [fetchHolidays]);

    // Format dates nicely
    const formatDisplayDate = (dateStr: string) => {
        if (!dateStr) return "-";
        const date = new Date(dateStr + "T00:00:00Z");
        return date.toLocaleDateString('en-IN', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
            timeZone: 'UTC'
        });
    };

    const getDayName = (dateStr: string) => {
        if (!dateStr) return "";
        const date = new Date(dateStr + "T00:00:00Z");
        return date.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
    };

    const calcDurationText = (fromStr: string, toStr: string) => {
        if (!fromStr || !toStr) return "";
        if (fromStr === toStr) return "1 Day";
        const d1 = new Date(`${fromStr}T00:00:00Z`).getTime();
        const d2 = new Date(`${toStr}T00:00:00Z`).getTime();
        if (isNaN(d1) || isNaN(d2) || d2 < d1) return "";
        const days = Math.round((d2 - d1) / (1000 * 3600 * 24)) + 1;
        return `${days} Days`;
    };

    // Fetch Week-Off toggle state for company (defaults to false / OFF)
    const fetchWeekOffToggle = useCallback(async (companyId: string) => {
        if (!companyId) {
            setAutoSundayWeekOff(false);
            setAutoSundayWeekOffUntil(null);
            return;
        }
        setAutoSundayWeekOff(false);
        setAutoSundayWeekOffUntil(null);
        try {
            const res = await authenticatedFetch(`/api/company/week-off-toggle?companyId=${companyId}`, { cache: 'no-store' });
            const data = await res.json();
            if (data.success && data.autoSundayWeekOff !== undefined) {
                setAutoSundayWeekOff(Boolean(data.autoSundayWeekOff));
                setAutoSundayWeekOffUntil(data.autoSundayWeekOffUntil || null);
            } else {
                setAutoSundayWeekOff(false);
                setAutoSundayWeekOffUntil(null);
            }
        } catch (e) {
            console.error("Failed to fetch week-off toggle", e);
            setAutoSundayWeekOff(false);
            setAutoSundayWeekOffUntil(null);
        }
    }, []);

    useEffect(() => {
        if (selectedCompanyId) {
            void fetchWeekOffToggle(selectedCompanyId);
        } else {
            setAutoSundayWeekOff(false);
            setAutoSundayWeekOffUntil(null);
        }
    }, [selectedCompanyId, fetchWeekOffToggle]);

    const handleToggleSundayWeekOff = async () => {
        if (!selectedCompanyId || toggleLoading) return;
        const newVal = !autoSundayWeekOff;
        setToggleLoading(true);
        try {
            const res = await authenticatedFetch('/api/company/week-off-toggle', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ companyId: parseInt(selectedCompanyId, 10), autoSundayWeekOff: newVal })
            });
            const data = await res.json();
            if (data.success) {
                setAutoSundayWeekOff(newVal);
                setAutoSundayWeekOffUntil(data.autoSundayWeekOffUntil || null);
                clearApiCache('/api/company');
                setMessage({
                    type: 'success',
                    text: data.message || `Sunday Week-Off ${newVal ? 'Enabled' : 'Disabled'}`
                });
            } else {
                setMessage({ type: 'error', text: data.message || 'Failed to update week-off toggle' });
            }
        } catch (err: any) {
            setMessage({ type: 'error', text: err.message || 'Error updating week-off toggle' });
        } finally {
            setToggleLoading(false);
        }
    };

    const handleOpenAddModal = () => {
        setIsEditMode(false);
        setIsDeptDropdownOpen(false);
        setIsHolidayDropdownOpen(false);
        setIsCustomHoliday(false);
        setSelectedDepts(['ALL']);
        setDeptSearchTerm("");
        setCustomHolidayName("");
        if (selectedCompanyId) {
            authenticatedFetch(`/api/department?companyId=${selectedCompanyId}`)
                .then(res => res.json())
                .then(data => {
                    if (data.success && data.data) {
                        setDepartments(data.data);
                    }
                })
                .catch(() => {});
        }
        const todayDate = getTodayDateStr();
        setFormData({
            pr_holiday_id: 0,
            pr_company_id: selectedCompanyId,
            pr_holiday_name: "Emergency",
            pr_from_date: todayDate,
            pr_to_date: todayDate,
            pr_holiday_date: todayDate,
            pr_holiday_type: "PAID",
            pr_holiday_session: "FULL_DAY",
            pr_applicable_branch: "ALL",
            pr_description: ""
        });
        setIsModalOpen(true);
        setTimeout(() => focusOnPrimary(), 100);
    };

    const handleOpenEditModal = (h: Holiday) => {
        setIsEditMode(true);
        setIsDeptDropdownOpen(false);
        setIsHolidayDropdownOpen(false);
        setDeptSearchTerm("");
        const isPreset = ['Emergency', 'Comp Off', 'Week-Off'].includes(h.pr_holiday_name);
        setIsCustomHoliday(!isPreset);
        setCustomHolidayName(isPreset ? "" : h.pr_holiday_name);
        if (!h.pr_applicable_branch || h.pr_applicable_branch === 'ALL' || h.pr_applicable_branch.toLowerCase() === 'entire company') {
            setSelectedDepts(['ALL']);
        } else {
            const list = h.pr_applicable_branch.split(',').map(s => s.trim()).filter(Boolean);
            setSelectedDepts(list.length > 0 ? list : ['ALL']);
        }
        if (selectedCompanyId) {
            authenticatedFetch(`/api/department?companyId=${selectedCompanyId}`)
                .then(res => res.json())
                .then(data => {
                    if (data.success && data.data) {
                        setDepartments(data.data);
                    }
                })
                .catch(() => {});
        }
        setFormData({
            pr_holiday_id: h.pr_holiday_id,
            pr_company_id: String(h.pr_company_id),
            pr_holiday_name: h.pr_holiday_name,
            pr_from_date: h.pr_holiday_date,
            pr_to_date: h.pr_holiday_date,
            pr_holiday_date: h.pr_holiday_date,
            pr_holiday_type: h.pr_holiday_type,
            pr_holiday_session: (h.pr_holiday_session as "FULL_DAY" | "MORNING_HALF" | "EVENING_HALF") || "FULL_DAY",
            pr_applicable_branch: h.pr_applicable_branch || "ALL",
            pr_description: h.pr_description || ""
        });
        setIsModalOpen(true);
        setTimeout(() => focusOnPrimary(), 100);
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        const fromDate = (formData.pr_from_date || formData.pr_holiday_date || '').trim();
        const toDate = (formData.pr_to_date || fromDate || '').trim();
        if (!formData.pr_holiday_name.trim() || !fromDate) {
            setMessage({ type: 'error', text: 'Holiday Name and Date are required.' });
            return;
        }

        const finalApplicableBranch = selectedDepts.includes('ALL') || selectedDepts.length === 0
            ? 'ALL'
            : selectedDepts.join(', ');

        setSubmitting(true);
        setMessage(null);

        try {
            const method = isEditMode ? 'PUT' : 'POST';
            const res = await authenticatedFetch('/api/holiday', {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ...formData,
                    pr_from_date: fromDate,
                    pr_to_date: toDate,
                    pr_holiday_date: fromDate,
                    pr_holiday_session: fromDate !== toDate ? 'FULL_DAY' : formData.pr_holiday_session,
                    pr_applicable_branch: finalApplicableBranch,
                    pr_company_id: Number.parseInt(formData.pr_company_id || selectedCompanyId, 10)
                })
            });

            const data = await res.json();
            if (data.success) {
                setMessage({
                    type: 'success',
                    text: data.message || (isEditMode ? 'Holiday updated successfully!' : 'Holiday added successfully!')
                });
                setIsModalOpen(false);
                void fetchHolidays();
            } else {
                setMessage({ type: 'error', text: data.message || 'Operation failed' });
            }
        } catch (err: any) {
            console.error("Save holiday error:", err);
            setMessage({ type: 'error', text: 'Network or server error while saving holiday.' });
        } finally {
            setSubmitting(false);
        }
    };

    const handleDelete = async () => {
        if (!holidayToDelete) return;
        setSubmitting(true);
        try {
            const res = await authenticatedFetch(`/api/holiday?id=${holidayToDelete.pr_holiday_id}`, {
                method: 'DELETE'
            });
            const data = await res.json();
            if (data.success) {
                setMessage({ type: 'success', text: 'Holiday deleted successfully.' });
                setDeleteModalOpen(false);
                setHolidayToDelete(null);
                void fetchHolidays();
            } else {
                setMessage({ type: 'error', text: data.message || 'Failed to delete holiday' });
            }
        } catch (err) {
            console.error("Delete holiday error:", err);
            setMessage({ type: 'error', text: 'Error deleting holiday.' });
        } finally {
            setSubmitting(false);
        }
    };

    if (!canView) {
        return (
            <div className="min-h-screen bg-slate-50/60 p-6 flex items-center justify-center">
                <div className="bg-white p-8 rounded-2xl shadow-sm border border-slate-200 text-center max-w-md">
                    <ShieldAlert className="w-12 h-12 text-rose-500 mx-auto mb-3" />
                    <h2 className="text-lg font-bold text-slate-800">Permission Required</h2>
                    <p className="text-xs text-slate-500 mt-1">You do not have permission to view holiday calendar or leave allocations.</p>
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-slate-50/60 p-6 space-y-6">
            <InputFocusFix />

            {/* Header section */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-5 rounded-2xl shadow-sm border border-slate-200">
                <div className="flex items-center gap-3">
                    <div className="w-12 h-12 rounded-xl bg-gradient-to-tr from-blue-600 to-indigo-600 flex items-center justify-center text-white shadow-md shadow-blue-500/20">
                        <Calendar className="w-6 h-6" />
                    </div>
                    <div>
                        <div className="flex items-center gap-2">
                            <h1 className="text-xl font-bold text-slate-800 tracking-tight">Holiday Calendar & Leave Allocation</h1>
                            <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200">
                                {selectedYear}
                            </span>
                        </div>
                        <p className="text-xs text-slate-500 mt-0.5">
                            Configure company-wide and department-specific paid & unpaid holidays and allocations
                        </p>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                    {/* Company selector if multiple */}
                    {companies.length > 1 && (
                        <div className="flex items-center gap-2">
                            <label htmlFor="company-select" className="text-xs font-semibold text-slate-600">Company:</label>
                            <select
                                id="company-select"
                                value={selectedCompanyId}
                                onChange={(e) => setSelectedCompanyId(e.target.value)}
                                className="text-sm bg-white border border-slate-200 rounded-lg px-3 py-2 text-slate-700 outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                            >
                                {companies.map((c) => (
                                    <option key={c.pr_company_id} value={c.pr_company_id}>
                                        {c.pr_company_name}
                                    </option>
                                ))}
                            </select>
                        </div>
                    )}

                    {/* Year Selector Controls (Without any restriction) */}
                    <div className="relative flex items-center gap-1.5" ref={yearDropdownRef}>
                        {/* Previous Year Button (<) - Unrestricted navigation */}
                        <button
                            type="button"
                            onClick={() => setSelectedYear(prev => prev - 1)}
                            title="Previous Year (No restriction)"
                            className="w-9 h-9 flex items-center justify-center bg-white border border-slate-200 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-all shadow-xs cursor-pointer"
                        >
                            <ChevronLeft className="w-4 h-4" />
                        </button>

                        {/* Current Year Dropdown Trigger Button */}
                        <button
                            type="button"
                            onClick={() => {
                                setIsYearDropdownOpen(prev => !prev);
                                setYearSearchTerm("");
                            }}
                            className="h-9 px-3 flex items-center gap-1.5 bg-white border border-slate-200 rounded-lg text-slate-800 font-bold text-sm hover:bg-slate-50 transition-all shadow-xs cursor-pointer"
                        >
                            <span>{selectedYear}</span>
                            <ChevronDown className={`w-3.5 h-3.5 text-slate-400 transition-transform ${isYearDropdownOpen ? 'rotate-180 text-blue-600' : ''}`} />
                        </button>

                        {/* Next Year Button (>) - Unrestricted navigation */}
                        <button
                            type="button"
                            onClick={() => setSelectedYear(prev => prev + 1)}
                            title="Next Year (No restriction)"
                            className="w-9 h-9 flex items-center justify-center bg-white border border-slate-200 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-all shadow-xs cursor-pointer"
                        >
                            <ChevronRight className="w-4 h-4" />
                        </button>

                        {/* Searchable Year Dropdown Popover */}
                        {isYearDropdownOpen && (
                            <div className="absolute top-full left-0 mt-1.5 w-48 bg-white rounded-xl shadow-xl border border-slate-200 p-2 z-50 animate-in fade-in zoom-in-95 duration-100">
                                {/* Search Year Input */}
                                <div className="flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg mb-1.5 focus-within:border-blue-500 focus-within:bg-white focus-within:ring-2 focus-within:ring-blue-500/20 transition-all">
                                    <Search className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
                                    <input
                                        type="text"
                                        placeholder="Search year..."
                                        value={yearSearchTerm}
                                        onChange={(e) => setYearSearchTerm(e.target.value)}
                                        className="w-full text-xs bg-transparent outline-none text-slate-800 placeholder:text-slate-400"
                                    />
                                    {yearSearchTerm && (
                                        <button 
                                            type="button" 
                                            onClick={() => setYearSearchTerm("")} 
                                            className="text-slate-400 hover:text-slate-600 cursor-pointer"
                                        >
                                            <X className="w-3 h-3" />
                                        </button>
                                    )}
                                </div>

                                {/* Scrollable List of Years */}
                                <div className="max-h-56 overflow-y-auto space-y-0.5 pr-0.5 custom-scrollbar">
                                    {filteredYears.length > 0 ? (
                                        filteredYears.map((y) => {
                                            const isSelected = selectedYear === y;
                                            return (
                                                <button
                                                    key={y}
                                                    type="button"
                                                    onClick={() => {
                                                        setSelectedYear(y);
                                                        setIsYearDropdownOpen(false);
                                                        setYearSearchTerm("");
                                                    }}
                                                    className={`w-full text-left flex items-center justify-between px-3 py-1.5 rounded-lg text-xs transition-colors cursor-pointer ${
                                                        isSelected
                                                            ? "bg-blue-50 text-blue-600 font-bold"
                                                            : "text-slate-700 hover:bg-slate-50 font-medium hover:text-slate-900"
                                                    }`}
                                                >
                                                    <span>{y}</span>
                                                    {isSelected && <Check className="w-3.5 h-3.5 text-blue-600" />}
                                                </button>
                                            );
                                        })
                                    ) : (
                                        <div className="py-3 text-center text-xs text-slate-400">
                                            No years found
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Month Selector Controls */}
                    <div className="relative flex items-center gap-1.5" ref={monthDropdownRef}>
                        {selectedMonth > 0 && (
                            <button
                                type="button"
                                onClick={() => setSelectedMonth(prev => prev === 1 ? 12 : prev - 1)}
                                title="Previous Month"
                                className="w-9 h-9 flex items-center justify-center bg-white border border-slate-200 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-all shadow-xs cursor-pointer"
                            >
                                <ChevronLeft className="w-4 h-4" />
                            </button>
                        )}

                        <button
                            type="button"
                            onClick={() => setIsMonthDropdownOpen(prev => !prev)}
                            className={`h-9 px-3 flex items-center gap-2 bg-white border rounded-lg font-semibold text-xs transition-all shadow-xs cursor-pointer ${
                                selectedMonth !== 0 
                                    ? 'border-blue-500 text-blue-700 bg-blue-50/50 ring-1 ring-blue-500/20' 
                                    : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                            }`}
                        >
                            <CalendarDays className={`w-4 h-4 ${selectedMonth !== 0 ? 'text-blue-600' : 'text-slate-500'}`} />
                            <span>Month: {selectedMonth === 0 ? 'All Months' : MONTH_NAMES[selectedMonth - 1]}</span>
                            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isMonthDropdownOpen ? 'rotate-180 text-blue-600' : 'text-slate-400'}`} />
                        </button>

                        {selectedMonth > 0 && (
                            <button
                                type="button"
                                onClick={() => setSelectedMonth(prev => prev === 12 ? 1 : prev + 1)}
                                title="Next Month"
                                className="w-9 h-9 flex items-center justify-center bg-white border border-slate-200 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-all shadow-xs cursor-pointer"
                            >
                                <ChevronRight className="w-4 h-4" />
                            </button>
                        )}

                        {/* Month Dropdown Popover */}
                        {isMonthDropdownOpen && (
                            <div className="absolute top-full right-0 mt-1.5 w-64 bg-white rounded-xl shadow-xl border border-slate-200 p-2.5 z-50 animate-in fade-in zoom-in-95 duration-100">
                                <div className="flex items-center justify-between pb-2 mb-2 border-b border-slate-100 text-xs font-bold text-slate-700">
                                    <span>Filter by Month ({selectedYear})</span>
                                    {selectedMonth !== 0 && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setSelectedMonth(0);
                                                setIsMonthDropdownOpen(false);
                                            }}
                                            className="text-[11px] text-blue-600 hover:text-blue-700 font-bold cursor-pointer"
                                        >
                                            Show All
                                        </button>
                                    )}
                                </div>

                                <button
                                    type="button"
                                    onClick={() => {
                                        setSelectedMonth(0);
                                        setIsMonthDropdownOpen(false);
                                    }}
                                    className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-semibold transition-all mb-2 cursor-pointer ${
                                        selectedMonth === 0
                                            ? 'bg-blue-600 text-white shadow-xs'
                                            : 'bg-slate-50 text-slate-700 hover:bg-slate-100'
                                    }`}
                                >
                                    <div className="flex items-center gap-2">
                                        <Calendar className="w-3.5 h-3.5" />
                                        <span>All Months (Full Year)</span>
                                    </div>
                                    {selectedMonth === 0 && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                                </button>

                                <div className="grid grid-cols-3 gap-1.5">
                                    {MONTH_NAMES.map((name, idx) => {
                                        const mNum = idx + 1;
                                        const isSelected = selectedMonth === mNum;
                                        return (
                                            <button
                                                key={name}
                                                type="button"
                                                onClick={() => {
                                                    setSelectedMonth(mNum);
                                                    setIsMonthDropdownOpen(false);
                                                }}
                                                className={`py-1.5 px-2 rounded-lg text-xs font-semibold text-center transition-all cursor-pointer ${
                                                    isSelected
                                                        ? 'bg-blue-600 text-white shadow-xs'
                                                        : 'bg-white hover:bg-blue-50 text-slate-700 hover:text-blue-700 border border-slate-100'
                                                }`}
                                            >
                                                {name.slice(0, 3)}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Sunday Week-Off Toggle */}
                    <div className="flex items-center gap-2.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white shadow-xs">
                        <div className="flex flex-col text-left">
                            <div className="flex items-center gap-1.5">
                                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                                    Sunday Week-Off
                                </span>
                                <span className={`text-[10px] font-bold px-1.5 py-0.2 rounded-md ${
                                    autoSundayWeekOff
                                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                        : 'bg-amber-50 text-amber-700 border border-amber-200'
                                }`}>
                                    {autoSundayWeekOff ? 'Auto Sundays' : 'Customized'}
                                </span>
                            </div>
                            <span className="text-[11px] text-slate-500 font-medium hidden sm:inline">
                                {autoSundayWeekOff
                                    ? 'Sundays auto-marked as Week-Off'
                                    : autoSundayWeekOffUntil
                                        ? `Custom only (past Sundays ≤ ${autoSundayWeekOffUntil} kept)`
                                        : 'Only custom allocated days apply'}
                            </span>
                        </div>
                        <button
                            type="button"
                            disabled={toggleLoading || !selectedCompanyId}
                            onClick={handleToggleSundayWeekOff}
                            aria-label="Toggle Sunday Week-Off"
                            title={autoSundayWeekOff 
                                ? "Auto Sunday Week-Off is enabled: Every Sunday is automatically marked as Week-Off in attendance & payroll. Click to disable."
                                : autoSundayWeekOffUntil
                                    ? `Auto Sunday Week-Off is disabled from today: Past Sundays up to ${autoSundayWeekOffUntil} remain Week-Off, and going forward only custom allocated Week-Off days apply. Click to enable.`
                                    : "Auto Sunday Week-Off is disabled: Sundays are not automatic week-offs. Only custom allocated Week-Off days apply for this company. Click to enable."}
                            className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition-colors cursor-pointer focus:outline-none ${
                                autoSundayWeekOff ? 'bg-emerald-500' : 'bg-slate-300'
                            } ${toggleLoading ? 'opacity-50 cursor-not-allowed' : ''}`}
                        >
                            <span
                                className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform ${
                                    autoSundayWeekOff ? 'translate-x-6' : 'translate-x-1'
                                }`}
                            />
                        </button>
                    </div>

                    {/* Add Holiday Button */}
                    {canCreate && (
                        <button
                            onClick={handleOpenAddModal}
                            className="flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-sm font-semibold shadow-md shadow-blue-600/20 transition-all cursor-pointer"
                        >
                            <Plus className="w-4 h-4" />
                            Add Holiday
                        </button>
                    )}
                </div>
            </div>

            {/* Alert Message Toast */}
            {message && (
                <div
                    className={`flex items-center justify-between p-4 rounded-xl text-sm font-medium border ${
                        message.type === 'success'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : 'bg-rose-50 text-rose-800 border-rose-200'
                    }`}
                >
                    <div className="flex items-center gap-2">
                        {message.type === 'success' ? (
                            <CheckCircle className="w-5 h-5 text-emerald-600" />
                        ) : (
                            <AlertCircle className="w-5 h-5 text-rose-600" />
                        )}
                        <span>{message.text}</span>
                    </div>
                    <button onClick={() => setMessage(null)} className="text-slate-400 hover:text-slate-600">
                        <X className="w-4 h-4" />
                    </button>
                </div>
            )}

            {/* Metric Summary Cards (Interactive Filtration Mode) */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                {/* Total Holidays Filter Card */}
                <button
                    type="button"
                    onClick={() => setTypeFilter('ALL')}
                    className={`p-5 rounded-2xl border text-left transition-all duration-200 cursor-pointer shadow-sm relative overflow-hidden group ${
                        typeFilter === 'ALL'
                            ? 'bg-gradient-to-br from-blue-50/90 to-white border-blue-500 ring-2 ring-blue-500/20 shadow-blue-500/10'
                            : 'bg-white hover:bg-slate-50/80 border-slate-200 hover:border-blue-300'
                    }`}
                >
                    <div className="flex items-center justify-between">
                        <div className="flex-1 min-w-0 pr-3">
                            <div className="flex items-center gap-2">
                                <p className="text-xs font-bold text-slate-600 uppercase tracking-wider">Total Holidays</p>
                                {typeFilter === 'ALL' && (
                                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-600 text-white">
                                        Filtering: All
                                    </span>
                                )}
                            </div>
                            <h3 className="text-2xl font-black text-slate-800 mt-1">{summary.totalHolidays}</h3>
                            <p className="text-xs text-slate-500 mt-1 font-medium truncate">
                                {selectedMonth > 0 ? `${MONTH_NAMES[selectedMonth - 1]} ${selectedYear}` : `Calendar year ${selectedYear}`} • Click to show all
                            </p>
                        </div>
                        <div className={`w-12 h-12 rounded-xl border flex items-center justify-center flex-shrink-0 transition-transform group-hover:scale-105 ${
                            typeFilter === 'ALL'
                                ? 'bg-blue-600 border-blue-600 text-white shadow-md shadow-blue-500/30'
                                : 'bg-blue-50 border-blue-100 text-blue-600'
                        }`}>
                            <CalendarDays className="w-6 h-6" />
                        </div>
                    </div>
                </button>

                {/* Paid Holidays Filter Card */}
                <button
                    type="button"
                    onClick={() => setTypeFilter(typeFilter === 'PAID' ? 'ALL' : 'PAID')}
                    className={`p-5 rounded-2xl border text-left transition-all duration-200 cursor-pointer shadow-sm relative overflow-hidden group ${
                        typeFilter === 'PAID'
                            ? 'bg-gradient-to-br from-emerald-50/90 to-white border-emerald-500 ring-2 ring-emerald-500/20 shadow-emerald-500/10'
                            : 'bg-white hover:bg-emerald-50/30 border-slate-200 hover:border-emerald-300'
                    }`}
                >
                    <div className="flex items-center justify-between">
                        <div className="flex-1 min-w-0 pr-3">
                            <div className="flex items-center gap-2">
                                <p className="text-xs font-bold text-emerald-700 uppercase tracking-wider">Paid Holidays</p>
                                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                                {typeFilter === 'PAID' && (
                                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-600 text-white">
                                        Active Filter
                                    </span>
                                )}
                            </div>
                            <h3 className="text-2xl font-black text-emerald-900 mt-1">{summary.paidHolidays}</h3>
                            <p className="text-xs text-emerald-600/90 mt-1 font-medium truncate">
                                Full salary credit • Click to filter Paid only
                            </p>
                        </div>
                        <div className={`w-12 h-12 rounded-xl border flex items-center justify-center flex-shrink-0 transition-transform group-hover:scale-105 ${
                            typeFilter === 'PAID'
                                ? 'bg-emerald-600 border-emerald-600 text-white shadow-md shadow-emerald-500/30'
                                : 'bg-emerald-100/60 border-emerald-200 text-emerald-700'
                        }`}>
                            <CheckCircle className="w-6 h-6" />
                        </div>
                    </div>
                </button>

                {/* Unpaid Holidays Filter Card */}
                <button
                    type="button"
                    onClick={() => setTypeFilter(typeFilter === 'UNPAID' ? 'ALL' : 'UNPAID')}
                    className={`p-5 rounded-2xl border text-left transition-all duration-200 cursor-pointer shadow-sm relative overflow-hidden group ${
                        typeFilter === 'UNPAID'
                            ? 'bg-gradient-to-br from-amber-50/90 to-white border-amber-500 ring-2 ring-amber-500/20 shadow-amber-500/10'
                            : 'bg-white hover:bg-amber-50/30 border-slate-200 hover:border-amber-300'
                    }`}
                >
                    <div className="flex items-center justify-between">
                        <div className="flex-1 min-w-0 pr-3">
                            <div className="flex items-center gap-2">
                                <p className="text-xs font-bold text-amber-700 uppercase tracking-wider">Unpaid Holidays</p>
                                <span className="w-2 h-2 rounded-full bg-amber-500" />
                                {typeFilter === 'UNPAID' && (
                                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-600 text-white">
                                        Active Filter
                                    </span>
                                )}
                            </div>
                            <h3 className="text-2xl font-black text-amber-900 mt-1">{summary.unpaidHolidays}</h3>
                            <p className="text-xs text-amber-600/90 mt-1 font-medium truncate">
                                Company LOP policy • Click to filter Unpaid only
                            </p>
                        </div>
                        <div className={`w-12 h-12 rounded-xl border flex items-center justify-center flex-shrink-0 transition-transform group-hover:scale-105 ${
                            typeFilter === 'UNPAID'
                                ? 'bg-amber-600 border-amber-600 text-white shadow-md shadow-amber-500/30'
                                : 'bg-amber-100/60 border-amber-200 text-amber-700'
                        }`}>
                            <ShieldAlert className="w-6 h-6" />
                        </div>
                    </div>
                </button>
            </div>

            {/* Controls Bar: Search, Active Filters */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
                <div className="relative flex-1 max-w-md">
                    <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input
                        type="text"
                        placeholder="Search holiday name, branch, or notes..."
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        className="w-full pl-10 pr-4 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg outline-none focus:bg-white focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all text-slate-700 placeholder-slate-400"
                    />
                </div>

                <div className="flex items-center gap-2">
                    <Filter className="w-4 h-4 text-slate-400" />
                    <span className="text-xs font-semibold text-slate-600">Filter:</span>
                    <div className="flex bg-slate-100 p-1 rounded-lg">
                        {(['ALL', 'PAID', 'UNPAID'] as const).map((t) => {
                            let filterLabel = 'All';
                            if (t === 'PAID') {
                                filterLabel = 'Paid Only';
                            } else if (t === 'UNPAID') {
                                filterLabel = 'Unpaid Only';
                            }
                            return (
                                <button
                                    key={t}
                                    onClick={() => setTypeFilter(t)}
                                    className={`px-3 py-1 rounded text-xs font-bold transition-all cursor-pointer ${
                                        typeFilter === t
                                            ? "bg-white text-slate-800 shadow-xs"
                                            : "text-slate-500 hover:text-slate-800"
                                    }`}
                                >
                                    {filterLabel}
                                </button>
                            );
                        })}
                    </div>

                    {(searchQuery || typeFilter !== 'ALL' || selectedMonth !== 0) && (
                        <button
                            type="button"
                            onClick={() => {
                                setSearchQuery("");
                                setTypeFilter('ALL');
                                setSelectedMonth(0);
                            }}
                            className="text-xs text-blue-600 hover:text-blue-800 font-semibold ml-2 underline cursor-pointer"
                        >
                            Reset Filters
                        </button>
                    )}
                </div>
            </div>

            {/* Holiday Table Card */}
            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                        <thead>
                            <tr className="bg-slate-50/80 border-b border-slate-200 text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                                <th className="px-6 py-3.5">Holiday Date</th>
                                <th className="px-6 py-3.5">Day</th>
                                <th className="px-6 py-3.5">Holiday Name</th>
                                <th className="px-6 py-3.5">Classification</th>
                                <th className="px-6 py-3.5">Applicability</th>
                                <th className="px-6 py-3.5">Description</th>
                                <th className="px-6 py-3.5 text-center">Actions</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 text-sm">
                            {(() => {
                                if (loading) {
                                    return (
                                        <tr>
                                            <td colSpan={7} className="px-6 py-12 text-center text-slate-400">
                                                <div className="flex flex-col items-center justify-center gap-2">
                                                    <div className="w-6 h-6 border-2 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
                                                    <span>Loading holidays...</span>
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                }
                                if (holidays.length === 0) {
                                    let emptyMessage = `No holidays configured for year ${selectedYear}. Click "Add Holiday" to create one.`;
                                    if (searchQuery) {
                                        emptyMessage = "No matching holidays match your search query.";
                                    } else if (selectedMonth > 0) {
                                        emptyMessage = `No holidays configured for ${MONTH_NAMES[selectedMonth - 1]} ${selectedYear}.`;
                                    }

                                    return (
                                        <tr>
                                            <td colSpan={7} className="px-6 py-16 text-center text-slate-400">
                                                <div className="flex flex-col items-center justify-center gap-2">
                                                    <Calendar className="w-10 h-10 text-slate-300 stroke-[1.5]" />
                                                    <span className="font-semibold text-slate-600 text-base">No holidays found</span>
                                                    <span className="text-xs text-slate-400">
                                                        {emptyMessage}
                                                    </span>
                                                    {(selectedMonth > 0 || typeFilter !== 'ALL' || searchQuery) && (
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setSelectedMonth(0);
                                                                setTypeFilter('ALL');
                                                                setSearchQuery("");
                                                            }}
                                                            className="mt-2 text-xs font-semibold text-blue-600 hover:text-blue-700 underline cursor-pointer"
                                                        >
                                                            Show all holidays for {selectedYear}
                                                        </button>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                }
                                return holidays.map((h) => {
                                    const dayName = getDayName(h.pr_holiday_date);
                                    const isWeekend = dayName === 'Saturday' || dayName === 'Sunday';

                                    return (
                                        <tr key={h.pr_holiday_id} className="hover:bg-slate-50/80 transition-colors">
                                            <td className="px-6 py-4 font-semibold text-slate-900 whitespace-nowrap">
                                                {formatDisplayDate(h.pr_holiday_date)}
                                            </td>
                                            <td className="px-6 py-4 whitespace-nowrap">
                                                <span
                                                    className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold ${
                                                        isWeekend
                                                            ? 'bg-purple-50 text-purple-700 border border-purple-200'
                                                            : 'bg-slate-100 text-slate-700'
                                                    }`}
                                                >
                                                    {dayName}
                                                </span>
                                            </td>
                                            <td className="px-6 py-4 font-medium text-slate-800">
                                                {h.pr_holiday_name}
                                            </td>
                                            <td className="px-6 py-4 whitespace-nowrap">
                                                <div className="flex flex-wrap items-center gap-1.5">
                                                    {h.pr_holiday_type === 'PAID' ? (
                                                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                                            <CheckCircle className="w-3.5 h-3.5" />
                                                            Paid Holiday
                                                        </span>
                                                    ) : (
                                                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-700 border border-amber-200">
                                                            <ShieldAlert className="w-3.5 h-3.5" />
                                                            Unpaid Holiday
                                                        </span>
                                                    )}
                                                    {h.pr_holiday_session === 'MORNING_HALF' && (
                                                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                                                            Morning Half (0.5d)
                                                        </span>
                                                    )}
                                                    {h.pr_holiday_session === 'EVENING_HALF' && (
                                                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-violet-50 text-violet-700 border border-violet-200">
                                                            Evening Half (0.5d)
                                                        </span>
                                                    )}
                                                </div>
                                            </td>
                                            <td className="px-6 py-4 whitespace-nowrap text-slate-600">
                                                {h.pr_applicable_branch === 'ALL' || !h.pr_applicable_branch || h.pr_applicable_branch.toLowerCase() === 'entire company' ? (
                                                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                                                        <Users className="w-3.5 h-3.5 text-blue-600" />
                                                        All
                                                    </span>
                                                ) : (
                                                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-purple-50 text-purple-700 border border-purple-200">
                                                        <Users className="w-3 h-3 text-purple-500" />
                                                        {h.pr_applicable_branch}
                                                    </span>
                                                )}
                                            </td>
                                            <td className="px-6 py-4 text-slate-500 max-w-xs truncate text-xs">
                                                {h.pr_description || "-"}
                                            </td>
                                            <td className="px-6 py-4 whitespace-nowrap text-center">
                                                <div className="flex items-center justify-center gap-2">
                                                    {canEdit && (
                                                        <button
                                                            onClick={() => handleOpenEditModal(h)}
                                                            className="p-1.5 rounded-lg text-blue-600 hover:bg-blue-50 transition-colors"
                                                            title="Edit Holiday"
                                                        >
                                                            <Edit2 className="w-4 h-4" />
                                                        </button>
                                                    )}
                                                    {canDelete && (
                                                        <button
                                                            onClick={() => {
                                                                setHolidayToDelete(h);
                                                                setDeleteModalOpen(true);
                                                            }}
                                                            className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 transition-colors"
                                                            title="Delete Holiday"
                                                        >
                                                            <Trash2 className="w-4 h-4" />
                                                        </button>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                });
                            })()}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* ADD / EDIT COMPANY HOLIDAY MODAL (Redesigned per reference design) */}
            {isModalOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4 overflow-y-auto">
                    <div className="bg-white rounded-2xl md:rounded-3xl shadow-2xl border border-slate-200 w-full max-w-2xl relative animate-in fade-in zoom-in-95 duration-200 my-auto">
                        {/* Header */}
                        <div className="flex items-center justify-between px-6 py-5 bg-white border-b border-slate-100 rounded-t-2xl md:rounded-t-3xl">
                            <div className="flex items-center gap-3.5">
                                <div className="w-10 h-10 rounded-xl bg-blue-50 border border-blue-100 text-blue-600 flex items-center justify-center flex-shrink-0">
                                    <CalendarCheck className="w-5 h-5 text-blue-600" />
                                </div>
                                <h3 className="font-bold text-slate-900 text-lg">
                                    {isEditMode ? "Edit Company Holiday" : "Add Company Holiday"}
                                </h3>
                            </div>
                            <button
                                type="button"
                                onClick={() => setIsModalOpen(false)}
                                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
                                aria-label="Close modal"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        <form onSubmit={handleSubmit} className="p-6 md:p-7 space-y-4 bg-white rounded-b-2xl md:rounded-b-3xl">
                            {/* HOLIDAY NAME CUSTOM DROPDOWN / TEXT INPUT */}
                            <div className="relative" ref={holidayDropdownRef}>
                                <div className="flex items-center justify-between mb-1.5">
                                    <label htmlFor={isCustomHoliday ? "custom-holiday-input" : "holiday-name-dropdown-btn"} className="block text-xs font-bold text-slate-800">
                                        Holiday Name <span className="text-rose-500">*</span>
                                    </label>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            if (isCustomHoliday) {
                                                setIsCustomHoliday(false);
                                                setIsHolidayDropdownOpen(false);
                                                if (!['Emergency', 'Comp Off', 'Week-Off'].includes(formData.pr_holiday_name)) {
                                                    setFormData(prev => ({ ...prev, pr_holiday_name: 'Emergency' }));
                                                }
                                            } else {
                                                setIsCustomHoliday(true);
                                                setIsHolidayDropdownOpen(false);
                                                setFormData(prev => ({
                                                    ...prev,
                                                    pr_holiday_name: customHolidayName || ""
                                                }));
                                            }
                                        }}
                                        className="text-xs font-bold text-blue-600 hover:text-blue-800 underline underline-offset-2 cursor-pointer transition-colors"
                                    >
                                        {isCustomHoliday ? "← Presets" : "+ Add Custom"}
                                    </button>
                                </div>

                                {isCustomHoliday ? (
                                    /* CUSTOM TEXT INPUT MODE: "whatever the leave you want just type here" */
                                    <div className="flex items-center rounded-xl border border-slate-200 bg-white overflow-hidden focus-within:ring-2 focus-within:ring-blue-500/20 focus-within:border-blue-500 transition-all h-11">
                                        <div className="w-11 h-11 bg-slate-50 border-r border-slate-200 flex items-center justify-center flex-shrink-0 text-slate-400">
                                            <FileText className="w-4 h-4 text-blue-600" />
                                        </div>
                                        <input
                                            id="custom-holiday-input"
                                            type="text"
                                            required
                                            autoFocus
                                            placeholder="Type any holiday or leave name (e.g., Diwali, Pongal, New Year)"
                                            value={formData.pr_holiday_name}
                                            onChange={(e) => {
                                                const val = e.target.value;
                                                setFormData(prev => ({ ...prev, pr_holiday_name: val }));
                                                setCustomHolidayName(val);
                                            }}
                                            className="flex-1 px-3.5 py-2.5 text-sm font-semibold text-slate-800 placeholder:text-slate-400 bg-transparent outline-none"
                                        />
                                        {formData.pr_holiday_name && (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setFormData(prev => ({ ...prev, pr_holiday_name: '' }));
                                                    setCustomHolidayName('');
                                                }}
                                                className="p-2 text-slate-400 hover:text-slate-600 transition-colors"
                                                title="Clear"
                                            >
                                                <X className="w-4 h-4" />
                                            </button>
                                        )}
                                    </div>
                                ) : (
                                    /* PRESETS DROPDOWN MODE */
                                    <>
                                        <button
                                            id="holiday-name-dropdown-btn"
                                            type="button"
                                            onClick={() => setIsHolidayDropdownOpen(prev => !prev)}
                                            className={`w-full h-11 flex items-center rounded-xl border bg-white overflow-hidden text-left cursor-pointer transition-all ${
                                                isHolidayDropdownOpen
                                                    ? 'border-blue-500 ring-2 ring-blue-500/20'
                                                    : 'border-slate-200 hover:border-slate-300'
                                            }`}
                                        >
                                            {/* Left icon box matching screenshot style */}
                                            <div className="w-11 h-11 bg-slate-50 border-r border-slate-200 flex items-center justify-center flex-shrink-0">
                                                {formData.pr_holiday_name === 'Emergency' && <AlertTriangle className="w-4 h-4 text-rose-600" />}
                                                {formData.pr_holiday_name === 'Comp Off' && <Clock className="w-4 h-4 text-emerald-600" />}
                                                {formData.pr_holiday_name === 'Week-Off' && <Calendar className="w-4 h-4 text-purple-600" />}
                                                {!['Emergency', 'Comp Off', 'Week-Off'].includes(formData.pr_holiday_name) && <FileText className="w-4 h-4 text-blue-600" />}
                                            </div>
                                            <div className="flex-1 flex items-center justify-between px-3.5 py-2 min-w-0">
                                                <div className="flex items-center gap-2 truncate">
                                                    {formData.pr_holiday_name === 'Emergency' && (
                                                        <>
                                                            <span className="text-sm font-bold text-slate-900">Emergency</span>
                                                            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 border border-rose-200">
                                                                Urgent Off
                                                            </span>
                                                        </>
                                                    )}
                                                    {formData.pr_holiday_name === 'Comp Off' && (
                                                        <>
                                                            <span className="text-sm font-bold text-slate-900">Comp Off</span>
                                                            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 border border-emerald-200">
                                                                Compensatory Off
                                                            </span>
                                                        </>
                                                    )}
                                                    {formData.pr_holiday_name === 'Week-Off' && (
                                                        <>
                                                            <span className="text-sm font-bold text-slate-900">Week-Off</span>
                                                            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-purple-100 text-purple-700 border border-purple-200">
                                                                Weekly Off
                                                            </span>
                                                        </>
                                                    )}
                                                    {!['Emergency', 'Comp Off', 'Week-Off'].includes(formData.pr_holiday_name) && (
                                                        <>
                                                            <span className="text-sm font-bold text-slate-900 truncate">
                                                                {formData.pr_holiday_name || "Select Holiday / Off Type"}
                                                            </span>
                                                            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-blue-100 text-blue-700 border border-blue-200">
                                                                Custom Holiday
                                                            </span>
                                                        </>
                                                    )}
                                                </div>
                                                <ChevronDown
                                                    className={`w-4 h-4 text-blue-600 transition-transform duration-200 flex-shrink-0 ${
                                                        isHolidayDropdownOpen ? 'rotate-180' : ''
                                                    }`}
                                                />
                                            </div>
                                        </button>

                                        {/* Dropdown Popover Card (ONLY Presets, bottom Add Custom field removed) */}
                                        {isHolidayDropdownOpen && (
                                            <div className="absolute top-full left-0 w-full mt-2 bg-white rounded-2xl border border-slate-200 shadow-2xl p-3 flex flex-col gap-2 z-50 animate-in fade-in zoom-in-95 duration-150">
                                                <div className="flex items-center justify-between px-1 pt-0.5 text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                                                    <span>Select Holiday / Leave Type</span>
                                                    <span className="text-[10px] font-bold text-slate-600 bg-slate-100 px-2.5 py-0.5 rounded-full">
                                                        3 Presets
                                                    </span>
                                                </div>

                                                <div className="flex flex-col gap-1.5">
                                                    {HOLIDAY_PRESETS.map((opt) => {
                                                        const isSelected = formData.pr_holiday_name === opt.id;
                                                        return (
                                                            <button
                                                                type="button"
                                                                key={opt.id}
                                                                onClick={() => {
                                                                    setFormData(prev => ({ ...prev, pr_holiday_name: opt.id }));
                                                                    setIsHolidayDropdownOpen(false);
                                                                }}
                                                                className={`w-full flex items-center justify-between p-2.5 rounded-xl border cursor-pointer transition-all text-left ${
                                                                    isSelected
                                                                        ? 'bg-blue-50/70 border-blue-400 ring-1 ring-blue-400/30'
                                                                        : 'border-slate-200 hover:bg-slate-50 hover:border-slate-300'
                                                                }`}
                                                            >
                                                                <div className="flex items-center gap-3 min-w-0">
                                                                    <div className={`w-9 h-9 rounded-xl border flex items-center justify-center flex-shrink-0 ${opt.iconClass}`}>
                                                                        {opt.id === 'Emergency' && <AlertTriangle className="w-4 h-4" />}
                                                                        {opt.id === 'Comp Off' && <Clock className="w-4 h-4" />}
                                                                        {opt.id === 'Week-Off' && <Calendar className="w-4 h-4" />}
                                                                    </div>
                                                                    <div className="min-w-0">
                                                                        <div className="flex items-center gap-2">
                                                                            <span className="text-xs font-bold text-slate-900">{opt.title}</span>
                                                                            <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${opt.badgeClass}`}>
                                                                                {opt.badge}
                                                                            </span>
                                                                        </div>
                                                                        <p className="text-[11px] text-slate-500 truncate">{opt.description}</p>
                                                                    </div>
                                                                </div>
                                                                {isSelected && (
                                                                    <div className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center flex-shrink-0">
                                                                        <Check className="w-3 h-3 stroke-[3]" />
                                                                    </div>
                                                                )}
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                            </div>
                                        )}
                                    </>
                                )}
                            </div>

                            {/* ROW: FROM & TO DATE CALENDAR */}
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-start">
                                {/* FROM DATE */}
                                <div>
                                    <label htmlFor="holiday-from-date" className="block text-xs font-bold text-slate-800 mb-1.5">
                                        From Date <span className="text-rose-500">*</span>
                                    </label>
                                    <input
                                        id="holiday-from-date"
                                        type="date"
                                        required
                                        min="1900-01-01"
                                        max="9999-12-31"
                                        value={formData.pr_from_date}
                                        onChange={(e) => {
                                            const newFrom = e.target.value;
                                            setFormData(prev => ({
                                                ...prev,
                                                pr_from_date: newFrom,
                                                pr_to_date: (!prev.pr_to_date || prev.pr_to_date < newFrom) ? newFrom : prev.pr_to_date,
                                                pr_holiday_date: newFrom
                                            }));
                                        }}
                                        className="w-full h-11 px-3.5 py-2 text-sm bg-white border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 text-slate-800 font-medium transition-all"
                                    />
                                    {formData.pr_from_date && (
                                        <p className="text-xs text-slate-500 mt-1 font-medium">
                                            Day: {getDayName(formData.pr_from_date)}
                                        </p>
                                    )}
                                </div>

                                {/* TO DATE */}
                                <div>
                                    <label htmlFor="holiday-to-date" className="block text-xs font-bold text-slate-800 mb-1.5">
                                        To Date <span className="text-rose-500">*</span>
                                    </label>
                                    <input
                                        id="holiday-to-date"
                                        type="date"
                                        required
                                        min={formData.pr_from_date || "1900-01-01"}
                                        max="9999-12-31"
                                        value={formData.pr_to_date}
                                        onChange={(e) => {
                                            const newTo = e.target.value;
                                            setFormData(prev => ({
                                                ...prev,
                                                pr_to_date: newTo
                                            }));
                                        }}
                                        className="w-full h-11 px-3.5 py-2 text-sm bg-white border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 text-slate-800 font-medium transition-all"
                                    />
                                    {formData.pr_to_date && (
                                        <p className="text-xs text-slate-500 mt-1 font-medium flex items-center gap-1.5">
                                            <span>Day: {getDayName(formData.pr_to_date)}</span>
                                            {formData.pr_from_date && formData.pr_to_date && (
                                                <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 font-bold text-[10px] border border-blue-100">
                                                    {formData.pr_from_date === formData.pr_to_date && formData.pr_holiday_session !== 'FULL_DAY'
                                                        ? '0.5 Day'
                                                        : calcDurationText(formData.pr_from_date, formData.pr_to_date)}
                                                </span>
                                            )}
                                        </p>
                                    )}
                                </div>
                            </div>

                                {/* APPLICABLE TO */}
                                <div className="relative" ref={deptDropdownRef}>
                                    <label htmlFor="dept-dropdown-btn-la" className="block text-xs font-bold text-slate-800 mb-1.5">
                                        Applicable To <span className="text-rose-500">*</span>
                                    </label>

                                    {/* Dropdown Trigger Button */}
                                    <button
                                        id="dept-dropdown-btn-la"
                                        type="button"
                                        onClick={() => setIsDeptDropdownOpen(prev => !prev)}
                                        className={`w-full h-11 flex items-center rounded-xl border bg-white overflow-hidden text-left cursor-pointer transition-all ${
                                            isDeptDropdownOpen
                                                ? 'border-blue-500 ring-2 ring-blue-500/20'
                                                : 'border-slate-200 hover:border-slate-300'
                                        }`}
                                    >
                                        <div className="w-11 h-11 bg-slate-50 border-r border-slate-200 flex items-center justify-center flex-shrink-0 text-blue-600">
                                            <Users className="w-4 h-4 text-blue-600" />
                                        </div>
                                        <div className="flex-1 flex items-center justify-between px-3.5 py-2 min-w-0">
                                            <div className="flex items-center gap-2 truncate">
                                                {selectedDepts.includes('ALL') || selectedDepts.length === 0 ? (
                                                    <>
                                                        <span className="text-sm font-bold text-slate-800">All Departments</span>
                                                        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-blue-100 text-blue-700">
                                                            All Staff
                                                        </span>
                                                    </>
                                                ) : (
                                                    <div className="flex items-center gap-1.5 truncate">
                                                        {selectedDepts.slice(0, 2).map((dept) => (
                                                            <span
                                                                key={dept}
                                                                className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-bold bg-blue-50 text-blue-700 border border-blue-200 truncate"
                                                            >
                                                                {dept}
                                                            </span>
                                                        ))}
                                                        {selectedDepts.length > 2 && (
                                                            <span className="text-[11px] font-bold text-slate-600 bg-slate-100 px-2 py-0.5 rounded-md flex-shrink-0">
                                                                +{selectedDepts.length - 2} more
                                                            </span>
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                            <ChevronDown
                                                className={`w-4 h-4 text-blue-600 transition-transform duration-200 flex-shrink-0 ${
                                                    isDeptDropdownOpen ? 'rotate-180' : ''
                                                }`}
                                            />
                                        </div>
                                    </button>

                                    {/* Redesigned Dropdown Popover (Clean, Full-Width, Elegant) */}
                                    {isDeptDropdownOpen && (
                                        <div className="absolute top-full left-0 w-full mt-2 bg-white rounded-2xl border border-slate-200 shadow-2xl p-3 flex flex-col gap-2 z-50 animate-in fade-in zoom-in-95 duration-150">
                                            {/* Header with Title & Quick Select All / Reset */}
                                            <div className="flex items-center justify-between px-1 pt-0.5 text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                                                <span>Select Applicability</span>
                                                <div className="flex items-center gap-2">
                                                    <button
                                                        type="button"
                                                        onClick={selectAllDepts}
                                                        className={`text-[11px] font-bold px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                                                            selectedDepts.includes('ALL')
                                                                ? 'bg-blue-100 text-blue-700'
                                                                : 'text-blue-600 hover:bg-blue-50'
                                                        }`}
                                                    >
                                                        All Staff
                                                    </button>
                                                    {!selectedDepts.includes('ALL') && (
                                                        <button
                                                            type="button"
                                                            onClick={selectAllDepts}
                                                            className="text-[11px] font-semibold text-slate-400 hover:text-slate-600 cursor-pointer"
                                                        >
                                                            Reset
                                                        </button>
                                                    )}
                                                </div>
                                            </div>

                                            {/* Top Card: Company-Wide All Staff */}
                                            {(() => {
                                                const isAllSelected = selectedDepts.includes('ALL');
                                                return (
                                                    <button
                                                        type="button"
                                                        onClick={selectAllDepts}
                                                        className={`w-full flex items-center justify-between p-2.5 rounded-xl border cursor-pointer transition-all text-left ${
                                                            isAllSelected
                                                                ? 'bg-blue-50/80 border-blue-400 ring-1 ring-blue-400/30'
                                                                : 'border-slate-200 hover:bg-slate-50 hover:border-slate-300'
                                                        }`}
                                                    >
                                                        <div className="flex items-center gap-3 min-w-0">
                                                            <div className={`w-9 h-9 rounded-xl border flex items-center justify-center flex-shrink-0 ${
                                                                isAllSelected
                                                                    ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                                                                    : 'bg-blue-50 text-blue-600 border-blue-200'
                                                            }`}>
                                                                <Building2 className="w-4 h-4" />
                                                            </div>
                                                            <div className="min-w-0">
                                                                <div className="flex items-center gap-2">
                                                                    <span className="text-xs font-bold text-slate-900">All Departments</span>
                                                                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-blue-100 text-blue-700 border border-blue-200">
                                                                        All Staff
                                                                    </span>
                                                                </div>
                                                                <p className="text-[11px] text-slate-500 truncate">Applies to all employees across the entire company</p>
                                                            </div>
                                                        </div>
                                                        {isAllSelected && (
                                                            <div className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center flex-shrink-0">
                                                                <Check className="w-3 h-3 stroke-[3]" />
                                                            </div>
                                                        )}
                                                    </button>
                                                );
                                            })()}

                                            {/* Optional compact search if > 3 departments */}
                                            {departments.length > 3 && (
                                                <div className="flex items-center rounded-xl border border-slate-200 bg-white px-3 py-1.5 focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-500/20">
                                                    <Search className="w-3.5 h-3.5 text-slate-400 mr-2 flex-shrink-0" />
                                                    <input
                                                        type="text"
                                                        value={deptSearchTerm}
                                                        onChange={(e) => setDeptSearchTerm(e.target.value)}
                                                        placeholder="Search department..."
                                                        className="w-full text-xs text-slate-800 placeholder:text-slate-400 outline-none bg-transparent"
                                                    />
                                                    {deptSearchTerm && (
                                                        <button
                                                            type="button"
                                                            onClick={() => setDeptSearchTerm('')}
                                                            className="text-slate-400 hover:text-slate-600 p-0.5"
                                                        >
                                                            <X className="w-3.5 h-3.5" />
                                                        </button>
                                                    )}
                                                </div>
                                            )}

                                            {/* Department Items Section */}
                                            <div className="pt-1">
                                                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-1 mb-1.5">
                                                    Or Specific Departments ({departments.length})
                                                </div>

                                                <div className="flex flex-col gap-1 max-h-40 overflow-y-auto pr-1" style={{ scrollbarWidth: 'thin' }}>
                                                    {filteredDepts.length === 0 ? (
                                                        <div className="py-3 text-center text-xs text-slate-400 font-medium">
                                                            No departments found
                                                        </div>
                                                    ) : (
                                                        filteredDepts.map((dept: any) => {
                                                            const isSelected = selectedDepts.includes(dept.pr_department_name) && !selectedDepts.includes('ALL');
                                                            return (
                                                                <button
                                                                    type="button"
                                                                    key={dept.pr_department_id}
                                                                    onClick={() => toggleDept(dept.pr_department_name)}
                                                                    className={`w-full flex items-center justify-between px-3 py-2 rounded-xl cursor-pointer transition-all text-left ${
                                                                        isSelected
                                                                            ? 'bg-blue-50/80 border border-blue-300'
                                                                            : 'bg-white hover:bg-slate-50 border border-slate-100'
                                                                    }`}
                                                                >
                                                                    <div className="flex items-center gap-2.5 min-w-0">
                                                                        <div
                                                                            className={`w-4 h-4 rounded border flex items-center justify-center transition-colors flex-shrink-0 ${
                                                                                isSelected
                                                                                    ? 'bg-blue-600 border-blue-600 text-white'
                                                                                    : 'border-slate-300 bg-white'
                                                                            }`}
                                                                        >
                                                                            {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
                                                                        </div>
                                                                        <Users className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
                                                                        <span className="text-xs font-bold text-slate-800 truncate">
                                                                            {dept.pr_department_name}
                                                                        </span>
                                                                    </div>
                                                                    {isSelected && (
                                                                        <span className="text-[10px] font-semibold text-blue-600 bg-blue-100/60 px-2 py-0.5 rounded-full">
                                                                            Included
                                                                        </span>
                                                                    )}
                                                                </button>
                                                            );
                                                        })
                                                    )}
                                                </div>
                                            </div>

                                            {/* Footer with status summary & Done button */}
                                            <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-xs mt-1">
                                                <span className="text-slate-500 text-[11px] font-medium">
                                                    {selectedDepts.includes('ALL') || selectedDepts.length === 0
                                                        ? 'All staff selected'
                                                        : `${selectedDepts.length} department${selectedDepts.length === 1 ? '' : 's'} selected`}
                                                </span>
                                                <button
                                                    type="button"
                                                    onClick={() => setIsDeptDropdownOpen(false)}
                                                    className="px-4 py-1.5 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-xl shadow-xs transition-colors cursor-pointer"
                                                >
                                                    Done
                                                </button>
                                            </div>
                                        </div>
                                    )}
                                </div>

                            {/* HOLIDAY CLASSIFICATION (SIDE-BY-SIDE CARDS) */}
                            <div>
                                <span className="block text-xs font-bold text-slate-800 mb-1.5">
                                    Holiday Classification <span className="text-rose-500">*</span>
                                </span>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                    {/* Paid Holiday Card */}
                                    <button
                                        type="button"
                                        onClick={() => setFormData({ ...formData, pr_holiday_type: 'PAID' })}
                                        className={`flex items-center justify-between p-3.5 rounded-xl border-2 transition-all cursor-pointer text-left ${
                                            formData.pr_holiday_type === 'PAID'
                                                ? 'border-blue-500 bg-white ring-2 ring-blue-500/10'
                                                : 'border-slate-200 hover:border-slate-300 bg-white'
                                        }`}
                                    >
                                        <div className="flex items-center gap-3">
                                            <div className="w-11 h-11 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center flex-shrink-0">
                                                <CalendarCheck className="w-5 h-5 text-emerald-600" />
                                            </div>
                                            <span className="text-sm font-bold text-slate-900">
                                                Paid Holiday
                                            </span>
                                        </div>
                                        {/* Radio Circle */}
                                        <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center flex-shrink-0 transition-colors ${
                                            formData.pr_holiday_type === 'PAID'
                                                ? 'border-blue-600 bg-white'
                                                : 'border-slate-300 bg-white'
                                        }`}>
                                            {formData.pr_holiday_type === 'PAID' && (
                                                <div className="w-2.5 h-2.5 rounded-full bg-blue-600" />
                                            )}
                                        </div>
                                    </button>

                                    {/* Unpaid Holiday Card */}
                                    <button
                                        type="button"
                                        onClick={() => setFormData({ ...formData, pr_holiday_type: 'UNPAID' })}
                                        className={`flex items-center justify-between p-3.5 rounded-xl transition-all cursor-pointer text-left ${
                                            formData.pr_holiday_type === 'UNPAID'
                                                ? 'border-2 border-amber-500 bg-amber-50/40 ring-2 ring-amber-500/10'
                                                : 'border border-amber-300 bg-amber-50/20 hover:bg-amber-50/40'
                                        }`}
                                    >
                                        <div className="flex items-center gap-3">
                                            <div className="w-11 h-11 rounded-xl bg-amber-100/70 border border-amber-200 text-amber-700 flex items-center justify-center flex-shrink-0">
                                                <Shield className="w-5 h-5 text-amber-700" />
                                            </div>
                                            <span className="text-sm font-bold text-slate-900">
                                                Unpaid Holiday
                                            </span>
                                        </div>
                                        {/* Radio Circle */}
                                        <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center flex-shrink-0 transition-colors ${
                                            formData.pr_holiday_type === 'UNPAID'
                                                ? 'border-amber-600 bg-white'
                                                : 'border-slate-300 bg-white'
                                        }`}>
                                            {formData.pr_holiday_type === 'UNPAID' && (
                                                <div className="w-2.5 h-2.5 rounded-full bg-amber-600" />
                                            )}
                                        </div>
                                    </button>
                                </div>
                            </div>

                            {/* HOLIDAY DURATION / SESSION */}
                            <div>
                                <div className="flex items-center justify-between mb-1.5">
                                    <span className="block text-xs font-bold text-slate-800">
                                        Holiday Duration / Session <span className="text-rose-500">*</span>
                                    </span>
                                    {formData.pr_from_date && formData.pr_to_date && formData.pr_from_date !== formData.pr_to_date && (
                                        <span className="text-[11px] font-medium text-amber-600">
                                            Half-day applies to single-day holidays only
                                        </span>
                                    )}
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                    {([
                                        { id: 'FULL_DAY', label: 'Full Day', sub: '1.0 Day' },
                                        { id: 'MORNING_HALF', label: 'Morning Half', sub: '0.5 Day (FN)' },
                                        { id: 'EVENING_HALF', label: 'Evening Half', sub: '0.5 Day (AN)' }
                                    ] as const).map(opt => {
                                        const isMultiDay = Boolean(
                                            formData.pr_from_date && formData.pr_to_date && formData.pr_from_date !== formData.pr_to_date
                                        );
                                        const isDisabled = isMultiDay && opt.id !== 'FULL_DAY';
                                        const effectiveSession = isMultiDay ? 'FULL_DAY' : formData.pr_holiday_session;
                                        const isSelected = effectiveSession === opt.id;
                                        return (
                                            <button
                                                key={opt.id}
                                                type="button"
                                                disabled={isDisabled}
                                                onClick={() => {
                                                    if (!isDisabled) {
                                                        setFormData({ ...formData, pr_holiday_session: opt.id });
                                                    }
                                                }}
                                                className={`flex items-center justify-between p-3 rounded-xl border-2 transition-all text-left ${
                                                    isDisabled
                                                        ? 'border-slate-100 bg-slate-50 opacity-50 cursor-not-allowed'
                                                        : isSelected
                                                          ? 'border-indigo-500 bg-indigo-50/40 ring-2 ring-indigo-500/10 cursor-pointer'
                                                          : 'border-slate-200 hover:border-slate-300 bg-white cursor-pointer'
                                                }`}
                                            >
                                                <div>
                                                    <div className="text-xs font-bold text-slate-900">{opt.label}</div>
                                                    <div className="text-[11px] font-medium text-slate-500 mt-0.5">{opt.sub}</div>
                                                </div>
                                                <div className={`w-4 h-4 rounded-full border-2 flex items-center justify-center flex-shrink-0 ${
                                                    isSelected ? 'border-indigo-600 bg-white' : 'border-slate-300 bg-white'
                                                }`}>
                                                    {isSelected && <div className="w-2 h-2 rounded-full bg-indigo-600" />}
                                                </div>
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>

                            {/* NOTES / DESCRIPTION */}
                            <div>
                                <label htmlFor="holiday-description" className="block text-xs font-bold text-slate-800 mb-1.5">
                                    Notes / Description
                                </label>
                                <div className="flex items-stretch rounded-xl border border-slate-200 bg-white overflow-hidden focus-within:ring-2 focus-within:ring-blue-500/20 focus-within:border-blue-500 transition-all">
                                    <div className="w-11 bg-slate-50 border-r border-slate-200 flex items-start justify-center pt-3 flex-shrink-0 text-slate-400">
                                        <FileText className="w-4 h-4 text-slate-400" />
                                    </div>
                                    <div className="flex-1 flex flex-col justify-between p-3 min-h-[96px]">
                                        <textarea
                                            id="holiday-description"
                                            rows={3}
                                            maxLength={250}
                                            placeholder="Enter optional notes or remarks regarding this holiday..."
                                            value={formData.pr_description}
                                            onChange={(e) => setFormData({ ...formData, pr_description: e.target.value })}
                                            className="w-full text-sm text-slate-800 placeholder:text-slate-400 bg-transparent outline-none resize-none h-16"
                                        />
                                        <div className="text-right text-xs text-slate-400 font-sans">
                                            {formData.pr_description.length}/250
                                        </div>
                                    </div>
                                </div>
                            </div>

                            {/* FOOTER */}
                            <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-100">
                                <button
                                    type="button"
                                    onClick={() => setIsModalOpen(false)}
                                    className="px-6 py-2.5 text-sm font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-xl transition-colors cursor-pointer"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={submitting}
                                    className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-xl shadow-xs transition-colors disabled:opacity-50 cursor-pointer"
                                >
                                    {(() => {
                                        if (submitting) return "Saving...";
                                        if (isEditMode) return "Save Changes";
                                        return "Add Holiday";
                                    })()}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Inline Delete Confirmation Dialog */}
            {deleteModalOpen && holidayToDelete && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
                    <div className="bg-white rounded-2xl shadow-xl border border-slate-200 max-w-md w-full p-6 space-y-4 animate-in fade-in zoom-in duration-200">
                        <div className="flex items-center gap-3">
                            <div className="w-11 h-11 rounded-full bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600 flex-shrink-0">
                                <Trash2 className="w-5 h-5" />
                            </div>
                            <div>
                                <h3 className="font-bold text-slate-900 text-base">Delete Holiday?</h3>
                                <p className="text-xs text-slate-500 mt-0.5">
                                    Are you sure you want to remove <strong className="text-slate-800">{holidayToDelete.pr_holiday_name}</strong> on {formatDisplayDate(holidayToDelete.pr_holiday_date)}?
                                </p>
                            </div>
                        </div>

                        <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-800 flex items-start gap-2">
                            <AlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
                            <span>
                                Deleting this holiday will not alter historical finalized payslips, but subsequent recalculations will treat this as an ordinary working day.
                            </span>
                        </div>

                        <div className="flex items-center justify-end gap-3 pt-2">
                            <button
                                onClick={() => {
                                    setDeleteModalOpen(false);
                                    setHolidayToDelete(null);
                                }}
                                className="px-4 py-2 text-sm font-semibold text-slate-600 hover:text-slate-800 hover:bg-slate-100 rounded-xl transition-colors"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={handleDelete}
                                disabled={submitting}
                                className="px-5 py-2 bg-rose-600 hover:bg-rose-700 text-white text-sm font-semibold rounded-xl shadow-md shadow-rose-600/20 transition-all disabled:opacity-50"
                            >
                                {submitting ? "Deleting..." : "Yes, Delete"}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}