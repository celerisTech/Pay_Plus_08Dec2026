"use client";

import { useEffect, useState, useMemo, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { fetchWithCache, prefetchWithCache, getCachedData, clearApiCache, subscribeApiCache } from "@/lib/apiCache";
import InputFocusFix from "@/components/InputFocusFix";
import { usePermissions } from "@/lib/auth/PermissionsContext";
import { useEscapeHandler } from "@/lib/hooks/useEscapeHandler";
import { authenticatedFetch } from "@/app/utils/authHelper";
import { matchesEmployeeFilter, getEmployeeDisplayName } from "@/lib/utils/employeeFilter";
import { EMPLOYEE_TEMPLATE_HEADERS } from "@/lib/utils/excelEmployeeParser";
import { loadJsPdf, loadStyledXlsx } from "@/lib/lazy-export-libs";
import { useModal } from "@/components/ModalProvider";
import {
    loadEmployeeMasterState,
    saveEmployeeMasterState,
    clearLastEditedEmployeeId,
    syncEmployeePageInUrl,
    buildEmployeeNavigationUrl,
} from "@/lib/utils/employeeListState";

function getStoredCompanyId(): string {
    if (typeof window === 'undefined') return '';
    try {
        const sidebar = localStorage.getItem('sidebar-company-info');
        if (sidebar) {
            const p = JSON.parse(sidebar);
            const id = p.pr_company_id || p.id;
            if (id) return String(id);
        }
        const biz = localStorage.getItem('selectedBusiness');
        if (biz) {
            const p = JSON.parse(biz);
            const id = p.pr_company_id || p.id;
            if (id) return String(id);
        }
        const authUser = localStorage.getItem('auth_user');
        if (authUser) {
            const p = JSON.parse(authUser);
            const id = p.companyId || p.pr_company_id;
            if (id) return String(id);
        }
    } catch (e) {}
    return '';
}

export interface Employee {
    id: number;
    pr_employee_id: string;
    pr_first_name: string;
    pr_middle_name: string | null;
    pr_last_name: string;
    pr_gender: string;
    pr_email: string;
    pr_phone: string;
    pr_employee_type: string;
    pr_employment_status: string;
    pr_date_of_joining: string;
    pr_dob?: string | null;
    pr_blood_group?: string | null;
    pr_emergency_contact?: string | null;
    pr_shift_name?: string | null;
    pr_is_active: number;
    pr_department_id?: number | string;
    pr_department_name?: string;
    pr_subcategory_id?: number | string;
    pr_subcategory_name?: string;
    pr_designation_id?: number | string;
    pr_designation_name?: string;
    pr_salary_type?: string | null;
    pr_hourly_rate?: number | string | null;
    pr_daily_rate?: number | string | null;
    pr_weekly_rate?: number | string | null;
    pr_total_ctc?: number | string | null;
    pr_ctc_monthly?: number | string | null;
}

function formatEmployeeSalary(emp: any): string {
    const rawType = String(emp.pr_salary_type || emp.salary_type || '').toUpperCase().trim();
    const hourlyRate = Number(emp.pr_hourly_rate) || 0;
    const dailyRate = Number(emp.pr_daily_rate) || 0;
    const weeklyRate = Number(emp.pr_weekly_rate) || 0;
    const tripRate = Number(emp.pr_trip_rate) || 0;
    const monthlyAmt = Number(emp.pr_ctc_monthly) || Number(emp.pr_total_ctc) || 0;

    const fmt = (val: number) => {
        if (!val || val <= 0) return '';
        return val % 1 === 0 ? Math.round(val).toLocaleString('en-IN') : val.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    };

    let freq = rawType;
    if (!freq) {
        if (tripRate > 0 || emp.pr_employee_type === 'DRIVER') freq = 'TRIP';
        else if (hourlyRate > 0) freq = 'HOURLY';
        else if (dailyRate > 0) freq = 'DAILY';
        else if (weeklyRate > 0) freq = 'WEEKLY';
        else if (monthlyAmt > 0) freq = 'MONTHLY';
    }

    if (freq === 'HOURLY') {
        const fullDay = 9;
        const rate = hourlyRate > 0 ? hourlyRate : (monthlyAmt > 0 ? Math.round(((monthlyAmt / 30) / fullDay) * 100) / 100 : 0);
        return rate > 0 ? `₹${fmt(rate)} (H)` : '-';
    }

    if (freq === 'DAILY') {
        const rate = dailyRate > 0 ? dailyRate : (monthlyAmt > 0 ? Math.round((monthlyAmt / 30) * 100) / 100 : 0);
        return rate > 0 ? `₹${fmt(rate)} (D)` : '-';
    }

    if (freq === 'WEEKLY') {
        const rate = weeklyRate > 0 ? weeklyRate : (monthlyAmt > 0 ? Math.round(((monthlyAmt / 30) * 7) * 100) / 100 : 0);
        return rate > 0 ? `₹${fmt(rate)} (W)` : '-';
    }

    if (freq === 'TRIP') {
        return tripRate > 0 ? `₹${fmt(tripRate)} (T)` : '-';
    }

    if (freq === 'MONTHLY') {
        return monthlyAmt > 0 ? `₹${fmt(monthlyAmt)} (M)` : '-';
    }

    if (hourlyRate > 0) return `₹${fmt(hourlyRate)} (H)`;
    if (dailyRate > 0) return `₹${fmt(dailyRate)} (D)`;
    if (weeklyRate > 0) return `₹${fmt(weeklyRate)} (W)`;
    if (tripRate > 0) return `₹${fmt(tripRate)} (T)`;
    if (monthlyAmt > 0) return `₹${fmt(monthlyAmt)} (M)`;

    return '-';
}

function getEmployeeStatusLabel(emp: Employee): string {
    const rawStatus = (emp.pr_employment_status || '').trim().toUpperCase();
    return rawStatus || (emp.pr_is_active === 1 ? 'ACTIVE' : 'INACTIVE');
}

function formatExportDate(value: string | null | undefined, emptyFallback: string): string {
    if (!value) return emptyFallback;
    const raw = String(value).trim();
    if (!raw) return emptyFallback;
    if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) return raw;
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`;
}

interface Company {
    pr_company_id: number;
    pr_company_name: string;
}

interface EmployeeMasterViewProps {
    companyIdOverride?: string;
    embedded?: boolean;
    refreshTrigger?: number;
}

/**
 * Reusable Employee Master list, search, filter, and CRUD actions view.
 * Used standalone at `/employee` and embedded as the default Employee Master view in `/import`.
 */
export default function EmployeeMasterView({
    companyIdOverride,
    embedded = false,
    refreshTrigger = 0,
}: EmployeeMasterViewProps) {
    const router = useRouter();
    const { hasPermission } = usePermissions();
    const { showAlert, showConfirm } = useModal();
    const canDeleteEmployees = hasPermission('EMPLOYEE', 'delete');
    const [selectedEmployeeIds, setSelectedEmployeeIds] = useState<Set<number>>(new Set());
    const [bulkDeleting, setBulkDeleting] = useState(false);
    const [deletePopup, setDeletePopup] = useState<{
        employee: Employee;
        phase: 'confirm' | 'deleting' | 'success' | 'error';
        message?: string;
    } | null>(null);

    const openDeleteModal = useCallback((emp: Employee) => {
        setDeletePopup({ employee: emp, phase: 'confirm' });
    }, []);

    const closeDeleteModal = useCallback(() => {
        setDeletePopup(prev => (prev?.phase === 'deleting' ? prev : null));
    }, []);

    useEscapeHandler(Boolean(deletePopup && deletePopup.phase !== 'deleting'), closeDeleteModal);

    useEffect(() => {
        if (deletePopup?.phase !== 'success') return;
        const timer = setTimeout(() => {
            setDeletePopup(null);
        }, 1400);
        return () => clearTimeout(timer);
    }, [deletePopup?.phase]);

    const handleConfirmDelete = async () => {
        if (!deletePopup || deletePopup.phase === 'deleting') return;
        const target = deletePopup.employee;
        setDeletePopup({ employee: target, phase: 'deleting' });
        try {
            const res = await authenticatedFetch(`/api/employee/${target.id}`, { method: 'DELETE' });
            const result = await res.json();
            if (result.success) {
                setEmployees(prev => prev.filter(p => p.id !== target.id));
                clearApiCache('/api/employee');
                setDeletePopup({
                    employee: target,
                    phase: 'success',
                    message: result.message || 'Employee deleted successfully!',
                });
            } else {
                setDeletePopup({
                    employee: target,
                    phase: 'error',
                    message: result.message || 'Failed to delete employee.',
                });
            }
        } catch {
            setDeletePopup({
                employee: target,
                phase: 'error',
                message: 'An error occurred while deleting.',
            });
        }
    };

    const deletingEmployeeId = deletePopup?.phase === 'deleting' ? deletePopup.employee.id : null;

    const initialCompanyId = useMemo(() => companyIdOverride || getStoredCompanyId(), [companyIdOverride]);
    const [restoredInit] = useState(() => loadEmployeeMasterState(initialCompanyId));
    const [internalCompanyId, setInternalCompanyId] = useState<string>(() => initialCompanyId);

    const selectedCompanyId = companyIdOverride !== undefined && companyIdOverride !== ''
        ? companyIdOverride
        : internalCompanyId;

    const [companies, setCompanies] = useState<Company[]>(() => {
        if (typeof window !== 'undefined') {
            try {
                const cached = localStorage.getItem('sidebar-company-info');
                if (cached) {
                    const parsed = JSON.parse(cached);
                    return parsed.pr_company_id ? [parsed] : [];
                }
            } catch (e) {}
        }
        return [];
    });

    const initialEmpUrl = selectedCompanyId ? `/api/employee?company_id=${selectedCompanyId}&status=ALL&include_drivers=true&exclude_photo=true` : '';
    const initialCached = initialEmpUrl ? getCachedData(initialEmpUrl) : null;

    const [employees, setEmployees] = useState<Employee[]>(() => {
        if (initialCached?.data && Array.isArray(initialCached.data)) {
            return initialCached.data;
        }
        return [];
    });

    const [departments, setDepartments] = useState<any[]>(() => {
        const d = selectedCompanyId ? getCachedData(`/api/department?companyId=${selectedCompanyId}`) : null;
        return d?.data || [];
    });
    const [selectedDepartmentId, setSelectedDepartmentId] = useState<string>(() => restoredInit.departmentId);

    const [subdepartments, setSubdepartments] = useState<any[]>(() => {
        const s = selectedCompanyId ? getCachedData(`/api/department-subcategory?company_id=${selectedCompanyId}`) : null;
        return s?.data || (Array.isArray(s) ? s : []);
    });
    const [selectedSubdepartmentId, setSelectedSubdepartmentId] = useState<string>(() => restoredInit.subdepartmentId);

    const [designations, setDesignations] = useState<any[]>(() => {
        const dg = selectedCompanyId ? getCachedData(`/api/designation?company_id=${selectedCompanyId}`) : null;
        return Array.isArray(dg?.data) ? dg.data : (Array.isArray(dg) ? dg : []);
    });
    const [selectedDesignationId, setSelectedDesignationId] = useState<string>(() => restoredInit.designationId);

    const [selectedStatus, setSelectedStatus] = useState<string>(() => restoredInit.status);
    const [searchQuery, setSearchQuery] = useState(() => restoredInit.search);
    const [loading, setLoading] = useState(!initialCached?.data);
    const [currentPage, setCurrentPage] = useState<number>(() => restoredInit.page);
    const [pageSize, setPageSize] = useState<number>(() => restoredInit.pageSize);
    const [highlightedEmployeeId, setHighlightedEmployeeId] = useState<number | null>(() => restoredInit.lastEditedEmployeeId ?? null);
    const [showExportMenu, setShowExportMenu] = useState(false);
    const [exportingFormat, setExportingFormat] = useState<'excel' | 'pdf' | null>(null);
    const exportMenuRef = useRef<HTMLDivElement | null>(null);

    const selectedCompanyIdRef = useRef(selectedCompanyId);
    selectedCompanyIdRef.current = selectedCompanyId;
    const isDeletingRef = useRef(false);
    isDeletingRef.current = deletePopup?.phase === 'deleting';
    const isRefreshingRef = useRef(false);
    const lastRefreshAtRef = useRef(0);
    const hasEmployeesRef = useRef(employees.length > 0);
    hasEmployeesRef.current = employees.length > 0;
    const hasLoadedOnceRef = useRef<boolean>(Boolean(initialCached?.data && Array.isArray(initialCached.data)));
    const prevCompanyIdRef = useRef<string>(initialCompanyId);
    const buildFilterSignature = useCallback(
        (f: { dept: string; sub: string; desig: string; status: string; search: string; size: number }) =>
            JSON.stringify(f),
        []
    );
    const lastFilterSignatureRef = useRef<string>(
        buildFilterSignature({
            dept: restoredInit.departmentId,
            sub: restoredInit.subdepartmentId,
            desig: restoredInit.designationId,
            status: restoredInit.status,
            search: restoredInit.search,
            size: restoredInit.pageSize,
        })
    );

    // Restore saved state when company resolves initially; reset filters & page only when switching between two companies
    useEffect(() => {
        if (!selectedCompanyId) return;
        const prevComp = prevCompanyIdRef.current;
        if (prevComp === selectedCompanyId) return;

        prevCompanyIdRef.current = selectedCompanyId;
        if (!prevComp) {
            const restored = loadEmployeeMasterState(selectedCompanyId);
            lastFilterSignatureRef.current = buildFilterSignature({
                dept: restored.departmentId,
                sub: restored.subdepartmentId,
                desig: restored.designationId,
                status: restored.status,
                search: restored.search,
                size: restored.pageSize,
            });
            setSelectedDepartmentId(restored.departmentId);
            setSelectedSubdepartmentId(restored.subdepartmentId);
            setSelectedDesignationId(restored.designationId);
            setSelectedStatus(restored.status);
            setSearchQuery(restored.search);
            setPageSize(restored.pageSize);
            setCurrentPage(restored.page);
            setHighlightedEmployeeId(restored.lastEditedEmployeeId ?? null);
        } else {
            lastFilterSignatureRef.current = buildFilterSignature({
                dept: '',
                sub: '',
                desig: '',
                status: 'ACTIVE',
                search: '',
                size: pageSize,
            });
            setSelectedDepartmentId('');
            setSelectedSubdepartmentId('');
            setSelectedDesignationId('');
            setSelectedStatus('ACTIVE');
            setSearchQuery('');
            setCurrentPage(1);
            setHighlightedEmployeeId(null);
        }
    }, [selectedCompanyId, pageSize, buildFilterSignature]);

    // Fetch companies & listen for company switches when managing company internally
    useEffect(() => {
        if (companyIdOverride !== undefined && companyIdOverride !== '') {
            return;
        }

        const updateCompanyFromStorage = () => {
            const compId = getStoredCompanyId();
            if (compId) {
                setInternalCompanyId(compId);
            }
        };

        fetchWithCache("/api/company")
            .then(data => {
                if (data.success) {
                    const companyList = data.data || [];
                    setCompanies(companyList);
                    if (companyList.length > 0) {
                        setInternalCompanyId(prev => prev || String(companyList[0].pr_company_id));
                    }
                }
            })
            .catch(error => {
                console.error('Failed to fetch companies:', error);
            });

        const handleCompanySwitched = (e: any) => {
            if (e.detail) {
                const compId = e.detail.pr_company_id || e.detail.id;
                if (compId) {
                    setInternalCompanyId(String(compId));
                    setSelectedDepartmentId('');
                    setSelectedSubdepartmentId('');
                    setSelectedDesignationId('');
                }
            } else {
                updateCompanyFromStorage();
            }
        };

        window.addEventListener('company-switched', handleCompanySwitched as EventListener);
        window.addEventListener('storage', updateCompanyFromStorage);
        return () => {
            window.removeEventListener('company-switched', handleCompanySwitched as EventListener);
            window.removeEventListener('storage', updateCompanyFromStorage);
        };
    }, [companyIdOverride]);

    const applyEmployeesIfChanged = useCallback((nextList: Employee[]) => {
        setEmployees(prev => {
            if (prev.length === nextList.length) {
                try {
                    if (JSON.stringify(prev) === JSON.stringify(nextList)) {
                        return prev;
                    }
                } catch {}
            }
            return nextList;
        });
    }, []);

    // Load dropdown metadata (departments, designations, sub-departments)
    const loadMetadata = useCallback((companyId: string, force = false) => {
        if (!companyId) return;

        fetchWithCache(`/api/department?companyId=${companyId}`, force)
            .then(data => {
                if (data?.success) setDepartments(data.data || []);
            })
            .catch(() => {});

        fetchWithCache(`/api/designation?company_id=${companyId}`, force)
            .then(data => {
                const list = Array.isArray(data?.data) ? data.data : (Array.isArray(data) ? data : []);
                setDesignations(list);
            })
            .catch(() => {});

        fetchWithCache(`/api/department-subcategory?company_id=${companyId}`, force)
            .then(data => {
                if (data?.success) setSubdepartments(data.data || []);
                else if (Array.isArray(data)) setSubdepartments(data);
            })
            .catch(() => {});
    }, []);

    // Load employee data function (instant cached render + silent background revalidation)
    const loadEmployeeData = useCallback((companyId: string, force = false, silent = false) => {
        if (!companyId) {
            setEmployees([]);
            setLoading(false);
            return;
        }

        const url = `/api/employee?company_id=${companyId}&status=ALL&include_drivers=true&exclude_photo=true`;

        if (!force) {
            const cached = getCachedData(url);
            if (cached?.data && Array.isArray(cached.data)) {
                applyEmployeesIfChanged(cached.data);
                hasLoadedOnceRef.current = true;
                setLoading(false);
                // Revalidate in background so navigating back always catches server/mobile updates
                isRefreshingRef.current = true;
                fetchWithCache(url, true)
                    .then(fresh => {
                        if (selectedCompanyIdRef.current !== companyId) return;
                        if (fresh?.data && Array.isArray(fresh.data)) {
                            applyEmployeesIfChanged(fresh.data);
                        }
                        lastRefreshAtRef.current = Date.now();
                    })
                    .catch(() => {})
                    .finally(() => {
                        isRefreshingRef.current = false;
                    });
                return;
            }
        }

        if (!silent) {
            hasLoadedOnceRef.current = false;
            setLoading(true);
        }
        isRefreshingRef.current = true;
        fetchWithCache(url, force)
            .then(data => {
                if (selectedCompanyIdRef.current !== companyId) return;
                applyEmployeesIfChanged(Array.isArray(data?.data) ? data.data : []);
                hasLoadedOnceRef.current = true;
                lastRefreshAtRef.current = Date.now();
                setLoading(false);
            })
            .catch(() => {
                hasLoadedOnceRef.current = true;
                setLoading(false);
            })
            .finally(() => {
                isRefreshingRef.current = false;
            });
    }, [applyEmployeesIfChanged]);

    const triggerSilentRefresh = useCallback((refreshMetadata = false) => {
        const compId = selectedCompanyIdRef.current;
        if (!compId || isDeletingRef.current || isRefreshingRef.current) return;
        loadEmployeeData(compId, true, true);
        if (refreshMetadata) {
            loadMetadata(compId, true);
        }
    }, [loadEmployeeData, loadMetadata]);

    // Fetch employees & metadata when company or explicit refreshTrigger changes
    useEffect(() => {
        if (!selectedCompanyId) {
            setEmployees([]);
            setLoading(false);
            return;
        }

        const isExplicitRefresh = refreshTrigger > 0;
        const cached = getCachedData(`/api/employee?company_id=${selectedCompanyId}&status=ALL&include_drivers=true&exclude_photo=true`);
        const canRefreshSilently = isExplicitRefresh && (hasEmployeesRef.current || Boolean(cached?.data));

        loadEmployeeData(selectedCompanyId, isExplicitRefresh, canRefreshSilently);
        loadMetadata(selectedCompanyId, isExplicitRefresh);
    }, [selectedCompanyId, loadEmployeeData, loadMetadata, refreshTrigger]);

    // Auto-refresh employees on interval (when visible), window focus, visibility change, biometric sync, and cache invalidations
    useEffect(() => {
        if (!selectedCompanyId) return;

        const AUTO_REFRESH_INTERVAL_MS = 15000;
        const FOCUS_THROTTLE_MS = 2000;

        const intervalId = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden) return;
            triggerSilentRefresh(false);
        }, AUTO_REFRESH_INTERVAL_MS);

        const handleFocusOrVisible = () => {
            if (typeof document !== 'undefined' && document.hidden) return;
            if (Date.now() - lastRefreshAtRef.current < FOCUS_THROTTLE_MS) return;
            triggerSilentRefresh(true);
        };

        const handleBiometricSyncCompleted = () => {
            clearApiCache('/api/employee');
            triggerSilentRefresh(false);
        };

        window.addEventListener('focus', handleFocusOrVisible);
        document.addEventListener('visibilitychange', handleFocusOrVisible);
        window.addEventListener('biometric-sync-completed', handleBiometricSyncCompleted);

        const unsubEmployee = subscribeApiCache('/api/employee', (event) => {
            const compId = selectedCompanyIdRef.current;
            if (!compId) return;
            const targetUrl = `/api/employee?company_id=${compId}&status=ALL&include_drivers=true&exclude_photo=true`;

            if (event.type === 'update') {
                if (event.url === targetUrl && Array.isArray(event.data?.data)) {
                    applyEmployeesIfChanged(event.data.data);
                    lastRefreshAtRef.current = Date.now();
                    setLoading(false);
                }
            } else if (event.type === 'invalidate') {
                triggerSilentRefresh(false);
            }
        });

        const unsubMeta = subscribeApiCache('/api/department', (event) => {
            if (event.type === 'invalidate') triggerSilentRefresh(true);
        });
        const unsubDesig = subscribeApiCache('/api/designation', (event) => {
            if (event.type === 'invalidate') triggerSilentRefresh(true);
        });
        const unsubSalary = subscribeApiCache('/api/salary', (event) => {
            if (event.type === 'invalidate') triggerSilentRefresh(false);
        });
        const unsubShift = subscribeApiCache('/api/shift', (event) => {
            if (event.type === 'invalidate') triggerSilentRefresh(false);
        });

        return () => {
            clearInterval(intervalId);
            window.removeEventListener('focus', handleFocusOrVisible);
            document.removeEventListener('visibilitychange', handleFocusOrVisible);
            window.removeEventListener('biometric-sync-completed', handleBiometricSyncCompleted);
            unsubEmployee();
            unsubMeta();
            unsubDesig();
            unsubSalary();
            unsubShift();
        };
    }, [selectedCompanyId, triggerSilentRefresh, applyEmployeesIfChanged]);

    // Subdepartment & designation options filtered by selected department client-side
    const availableSubdepartments = useMemo(() => {
        if (!selectedDepartmentId || selectedDepartmentId === 'DRIVERS') return subdepartments;
        return subdepartments.filter(s => !s.pr_department_id || String(s.pr_department_id) === String(selectedDepartmentId));
    }, [subdepartments, selectedDepartmentId]);

    const availableDesignations = useMemo(() => {
        if (!selectedDepartmentId || selectedDepartmentId === 'DRIVERS') return designations;
        return designations.filter(d => !d.pr_department_id || String(d.pr_department_id) === String(selectedDepartmentId));
    }, [designations, selectedDepartmentId]);

    const availableStatuses = useMemo(() => {
        const set = new Set<string>();
        employees.forEach(emp => {
            if (emp.pr_employment_status) {
                const s = emp.pr_employment_status.toUpperCase();
                if (!['ACTIVE', 'TERMINATED', 'RELIEVED', 'INACTIVE'].includes(s)) {
                    set.add(s);
                }
            }
        });
        return Array.from(set);
    }, [employees]);

    // Reset pagination to page 1 only when filters or page size change from their committed values
    useEffect(() => {
        const sig = buildFilterSignature({
            dept: selectedDepartmentId,
            sub: selectedSubdepartmentId,
            desig: selectedDesignationId,
            status: selectedStatus,
            search: searchQuery,
            size: pageSize,
        });
        if (sig === lastFilterSignatureRef.current) return;
        lastFilterSignatureRef.current = sig;
        setCurrentPage(1);
    }, [selectedDepartmentId, selectedSubdepartmentId, selectedDesignationId, selectedStatus, searchQuery, pageSize, buildFilterSignature]);

    const persistListState = useCallback(
        (lastEditedEmpId?: number | null) => {
            if (!selectedCompanyId) return;
            saveEmployeeMasterState({
                companyId: selectedCompanyId,
                page: currentPage,
                pageSize,
                departmentId: selectedDepartmentId,
                subdepartmentId: selectedSubdepartmentId,
                designationId: selectedDesignationId,
                status: selectedStatus,
                search: searchQuery,
                lastEditedEmployeeId: lastEditedEmpId !== undefined ? lastEditedEmpId : highlightedEmployeeId,
            });
        },
        [selectedCompanyId, currentPage, pageSize, selectedDepartmentId, selectedSubdepartmentId, selectedDesignationId, selectedStatus, searchQuery, highlightedEmployeeId]
    );

    useEffect(() => {
        if (!selectedCompanyId) return;
        persistListState();
        syncEmployeePageInUrl(currentPage);
    }, [selectedCompanyId, currentPage, persistListState]);

    const navigateToEmployee = useCallback(
        (empId: number, target: 'view' | 'edit') => {
            persistListState(empId);
            const basePath = target === 'edit' ? `/employee/edit/${empId}` : `/employee/${empId}`;
            router.push(buildEmployeeNavigationUrl(basePath, currentPage));
        },
        [persistListState, router, currentPage]
    );

    const hasActiveFilters = Boolean(
        selectedDepartmentId ||
        selectedSubdepartmentId ||
        selectedDesignationId ||
        selectedStatus !== 'ACTIVE' ||
        searchQuery
    );

    const handleResetFilters = () => {
        setSelectedDepartmentId('');
        setSelectedSubdepartmentId('');
        setSelectedDesignationId('');
        setSelectedEmployeeIds(new Set());
        setSelectedStatus('ACTIVE');
        setSearchQuery('');
    };

    const filteredEmployees = useMemo(() => {
        let base = employees;

        // 1. Department Filter
        if (selectedDepartmentId) {
            if (selectedDepartmentId === 'DRIVERS') {
                base = base.filter(emp => emp.pr_employee_type === 'DRIVER');
            } else {
                const selectedDept = departments.find(d => String(d.pr_department_id) === String(selectedDepartmentId));
                const selectedDeptName = selectedDept?.pr_department_name?.trim().toLowerCase();
                base = base.filter(emp => {
                    const empDeptId = (emp as any).pr_department_id?.toString();
                    const empDeptName = emp.pr_department_name?.trim().toLowerCase();
                    return (
                        (empDeptId && empDeptId === selectedDepartmentId) ||
                        (selectedDeptName && empDeptName === selectedDeptName)
                    );
                });
            }
        }

        // 2. Sub Department Filter
        if (selectedSubdepartmentId) {
            const selectedSub = subdepartments.find(s => String(s.pr_subcategory_id) === String(selectedSubdepartmentId));
            const selectedSubName = selectedSub?.pr_subcategory_name?.trim().toLowerCase();
            base = base.filter(emp => {
                const empSubId = ((emp as any).pr_subcategory_id || (emp as any).pr_sub_department_id)?.toString();
                const empSubName = emp.pr_subcategory_name?.trim().toLowerCase();
                return (
                    (empSubId && empSubId === selectedSubdepartmentId) ||
                    (selectedSubName && empSubName === selectedSubName)
                );
            });
        }

        // 3. Designation Filter
        if (selectedDesignationId) {
            const selectedDesig = designations.find(d => String(d.pr_designation_id) === String(selectedDesignationId));
            const selectedDesigName = selectedDesig?.pr_designation_name?.trim().toLowerCase();
            base = base.filter(emp => {
                const empDesigId = (emp as any).pr_designation_id?.toString();
                const empDesigName = (emp.pr_designation_name || (emp as any).pr_designation_name)?.trim().toLowerCase();
                return (
                    (empDesigId && empDesigId === selectedDesignationId) ||
                    (selectedDesigName && empDesigName === selectedDesigName)
                );
            });
        }

        // 4. Status Filter
        if (selectedStatus === 'ACTIVE') {
            base = base.filter(emp => {
                const st = (emp.pr_employment_status || '').trim().toUpperCase();
                const isActive = emp.pr_is_active !== 0;
                if (!isActive) return false;
                if (['INACTIVE', 'TERMINATED', 'RELIEVED', 'RESIGNED'].includes(st)) return false;
                return st === 'ACTIVE' || !st;
            });
        } else if (selectedStatus === 'INACTIVE') {
            base = base.filter(emp => {
                const st = (emp.pr_employment_status || '').trim().toUpperCase();
                return st === 'INACTIVE' || (!emp.pr_employment_status && emp.pr_is_active === 0);
            });
        } else if (selectedStatus === 'TERMINATED') {
            base = base.filter(emp => (emp.pr_employment_status || '').trim().toUpperCase() === 'TERMINATED');
        } else if (selectedStatus === 'RELIEVED') {
            base = base.filter(emp => (emp.pr_employment_status || '').trim().toUpperCase() === 'RELIEVED');
        } else if (selectedStatus && selectedStatus !== 'ALL') {
            base = base.filter(emp => (emp.pr_employment_status || '').trim().toUpperCase() === selectedStatus.toUpperCase());
        }

        // 5. Search Query
        const result = searchQuery ? base.filter(emp => matchesEmployeeFilter(emp, searchQuery)) : [...base];

        // 6. Natural numeric-aware sort by EMP ID (e.g. 1, 2, 3... 10)
        return result.sort((a, b) => {
            const idA = a.pr_employee_id !== null && a.pr_employee_id !== undefined ? String(a.pr_employee_id).trim() : '';
            const idB = b.pr_employee_id !== null && b.pr_employee_id !== undefined ? String(b.pr_employee_id).trim() : '';
            if (!idA && !idB) return 0;
            if (!idA) return 1;
            if (!idB) return -1;
            return idA.localeCompare(idB, undefined, { numeric: true, sensitivity: 'base' });
        });
    }, [employees, searchQuery, selectedDepartmentId, selectedSubdepartmentId, selectedDesignationId, selectedStatus, departments, subdepartments, designations]);

    // Pagination calculations
    const totalItems = filteredEmployees.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
    useEffect(() => {
        if (loading || !hasLoadedOnceRef.current) return;
        if (currentPage > totalPages) {
            setCurrentPage(totalPages);
        }
    }, [loading, currentPage, totalPages]);
    const startIndex = (currentPage - 1) * pageSize;
    const endIndex = Math.min(startIndex + pageSize, totalItems);
    const paginatedEmployees = useMemo(() => {
        return filteredEmployees.slice(startIndex, endIndex);
    }, [filteredEmployees, startIndex, endIndex]);

    useEffect(() => {
        if (!highlightedEmployeeId || loading) return;
        if (!paginatedEmployees.some(emp => emp.id === highlightedEmployeeId)) return;

        clearLastEditedEmployeeId();
        const frameId = window.requestAnimationFrame(() => {
            const els = Array.from(
                document.querySelectorAll(`[data-employee-row-id="${highlightedEmployeeId}"]`)
            ) as HTMLElement[];
            const visibleEl = els.find(el => el.offsetParent !== null) || els[0];
            visibleEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
        const timerId = window.setTimeout(() => {
            setHighlightedEmployeeId(null);
        }, 2600);

        return () => {
            window.cancelAnimationFrame(frameId);
            window.clearTimeout(timerId);
        };
    }, [highlightedEmployeeId, loading, paginatedEmployees]);

    const pageEmployeeIds = useMemo(
        () => paginatedEmployees.map(emp => emp.id).filter((id): id is number => Boolean(id)),
        [paginatedEmployees]
    );
    const allPageSelected = pageEmployeeIds.length > 0 && pageEmployeeIds.every(id => selectedEmployeeIds.has(id));
    const somePageSelected = !allPageSelected && pageEmployeeIds.some(id => selectedEmployeeIds.has(id));

    const toggleSelectEmployee = useCallback((empId: number) => {
        setSelectedEmployeeIds(prev => {
            const next = new Set(prev);
            if (next.has(empId)) next.delete(empId);
            else next.add(empId);
            return next;
        });
    }, []);

    const toggleSelectPage = useCallback(() => {
        setSelectedEmployeeIds(prev => {
            const next = new Set(prev);
            if (allPageSelected) {
                for (const id of pageEmployeeIds) next.delete(id);
            } else {
                for (const id of pageEmployeeIds) next.add(id);
            }
            return next;
        });
    }, [allPageSelected, pageEmployeeIds]);

    const selectAllFilteredEmployees = useCallback(() => {
        setSelectedEmployeeIds(new Set(filteredEmployees.map(e => e.id).filter((id): id is number => Boolean(id))));
    }, [filteredEmployees]);

    const clearSelectedEmployees = useCallback(() => {
        setSelectedEmployeeIds(new Set());
    }, []);

    const handleBulkDelete = async () => {
        if (!canDeleteEmployees || selectedEmployeeIds.size === 0 || bulkDeleting) return;
        const count = selectedEmployeeIds.size;
        const confirmed = await showConfirm(
            `Are you sure you want to permanently delete ${count} selected employee${count !== 1 ? 's' : ''}?\n\nThis will also remove their attendance, payroll, leave, and salary records. This action cannot be undone.`,
            `Delete ${count} Employee${count !== 1 ? 's' : ''}`,
            'Delete Selected',
            'Cancel'
        );
        if (!confirmed) return;

        setBulkDeleting(true);
        try {
            const ids = Array.from(selectedEmployeeIds);
            const res = await authenticatedFetch('/api/employee/bulk-delete', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ids }),
            });
            const result = await res.json();
            if (result.success) {
                const deletedSet = new Set<number>(Array.isArray(result.deletedIds) ? result.deletedIds : ids);
                setEmployees(prev => prev.filter(emp => !deletedSet.has(emp.id)));
                setSelectedEmployeeIds(new Set());
                clearApiCache('/api/employee');
                await showAlert(result.message || `Deleted ${deletedSet.size} employee(s) successfully!`, 'success');
            } else {
                await showAlert(result.message || 'Failed to delete selected employees.', 'error');
            }
        } catch (err: any) {
            await showAlert(err?.message || 'Error deleting selected employees.', 'error');
        } finally {
            setBulkDeleting(false);
        }
    };

    useEffect(() => {
        if (!showExportMenu) return;
        const handleClickOutside = (event: MouseEvent) => {
            if (exportMenuRef.current && !exportMenuRef.current.contains(event.target as Node)) {
                setShowExportMenu(false);
            }
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setShowExportMenu(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [showExportMenu]);

    const activeCompanyName = useMemo(() => {
        const matched = companies.find(c => String(c.pr_company_id) === String(selectedCompanyId));
        if (matched?.pr_company_name) return matched.pr_company_name;
        if (typeof window !== 'undefined') {
            try {
                const cached = localStorage.getItem('sidebar-company-info');
                if (cached) {
                    const parsed = JSON.parse(cached);
                    if (parsed?.pr_company_name) return String(parsed.pr_company_name);
                }
            } catch {}
        }
        return 'Company';
    }, [companies, selectedCompanyId]);

    const getExportMetadata = useCallback(() => {
        const now = new Date();
        const dateStr = now.toISOString().split('T')[0];
        const safeCompany = activeCompanyName.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'Company';

        const filterParts: string[] = [];
        if (selectedDepartmentId === 'DRIVERS') {
            filterParts.push('Dept: Drivers');
        } else if (selectedDepartmentId) {
            const dept = departments.find(d => String(d.pr_department_id) === String(selectedDepartmentId));
            if (dept?.pr_department_name) filterParts.push(`Dept: ${dept.pr_department_name}`);
        }
        if (selectedSubdepartmentId) {
            const sub = subdepartments.find(s => String(s.pr_subcategory_id) === String(selectedSubdepartmentId));
            if (sub?.pr_subcategory_name) filterParts.push(`Sub-Dept: ${sub.pr_subcategory_name}`);
        }
        if (selectedDesignationId) {
            const desig = designations.find(d => String(d.pr_designation_id) === String(selectedDesignationId));
            if (desig?.pr_designation_name) filterParts.push(`Designation: ${desig.pr_designation_name}`);
        }
        filterParts.push(`Status: ${selectedStatus === 'ALL' ? 'All' : selectedStatus}`);
        if (searchQuery.trim()) {
            filterParts.push(`Search: "${searchQuery.trim()}"`);
        }

        return {
            dateStr,
            safeCompany,
            generatedAt: now.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
            filterSummary: filterParts.join(' | '),
        };
    }, [activeCompanyName, selectedDepartmentId, selectedSubdepartmentId, selectedDesignationId, selectedStatus, searchQuery, departments, subdepartments, designations]);

    const buildTemplateExportRows = useCallback((emptyFallback = '') => {
        const val = (v: string | number | null | undefined) => {
            if (v === null || v === undefined) return emptyFallback;
            const trimmed = String(v).trim();
            return trimmed || emptyFallback;
        };

        return filteredEmployees.map((emp) => [
            val(emp.pr_employee_id),
            val(emp.pr_first_name),
            val(emp.pr_middle_name),
            val(emp.pr_last_name),
            val(emp.pr_gender),
            formatExportDate(emp.pr_dob, emptyFallback),
            val(emp.pr_blood_group),
            val(emp.pr_email),
            val(emp.pr_phone),
            val(emp.pr_emergency_contact),
            val(emp.pr_department_name),
            val(emp.pr_subcategory_name),
            val(emp.pr_designation_name),
            val(emp.pr_employee_type),
            val(emp.pr_salary_type),
            formatExportDate(emp.pr_date_of_joining, emptyFallback),
            getEmployeeStatusLabel(emp),
            val(emp.pr_shift_name),
        ]);
    }, [filteredEmployees]);

    const handleExportBasicExcel = async () => {
        if (filteredEmployees.length === 0 || exportingFormat) return;
        setShowExportMenu(false);
        setExportingFormat('excel');
        try {
            const XLSX = await loadStyledXlsx();
            const { dateStr, safeCompany } = getExportMetadata();
            const headers = [...EMPLOYEE_TEMPLATE_HEADERS];
            const rows = buildTemplateExportRows('');

            const sheetData = [
                headers,
                ...rows,
            ];

            const ws = XLSX.utils.aoa_to_sheet(sheetData);
            ws['!cols'] = headers.map((header) => {
                if (header === 'Email') return { wch: 26 };
                if (header === 'First Name' || header === 'Department' || header === 'Sub Department' || header === 'Designation') {
                    return { wch: 20 };
                }
                return { wch: Math.max(header.length + 5, 15) };
            });

            const borderAll = {
                top: { style: 'thin', color: { rgb: 'CBD5E1' } },
                bottom: { style: 'thin', color: { rgb: 'CBD5E1' } },
                left: { style: 'thin', color: { rgb: 'CBD5E1' } },
                right: { style: 'thin', color: { rgb: 'CBD5E1' } },
            };

            for (let c = 0; c < headers.length; c++) {
                const headerAddr = XLSX.utils.encode_cell({ r: 0, c });
                if (ws[headerAddr]) {
                    ws[headerAddr].s = {
                        font: { bold: true, sz: 11, color: { rgb: 'FFFFFF' } },
                        fill: { fgColor: { rgb: '1E3A8A' } },
                        alignment: { vertical: 'center', horizontal: 'center' },
                        border: borderAll,
                    };
                }
            }

            const centerCols = new Set([0, 4, 5, 6, 13, 14, 15, 16]);
            for (let r = 0; r < rows.length; r++) {
                const rowIdx = 1 + r;
                const fillRgb = r % 2 === 1 ? 'F8FAFC' : 'FFFFFF';
                for (let c = 0; c < headers.length; c++) {
                    const addr = XLSX.utils.encode_cell({ r: rowIdx, c });
                    if (ws[addr]) {
                        ws[addr].s = {
                            font: { sz: 10, color: { rgb: '0F172A' } },
                            fill: { fgColor: { rgb: fillRgb } },
                            alignment: { vertical: 'center', horizontal: centerCols.has(c) ? 'center' : 'left' },
                            border: borderAll,
                        };
                    }
                }
            }

            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, 'Employee');
            XLSX.writeFile(wb, `Employee_${safeCompany}_${dateStr}.xlsx`);
        } catch (err) {
            console.error('Failed to export employee Excel:', err);
        } finally {
            setExportingFormat(null);
        }
    };

    const handleExportBasicPdf = async () => {
        if (filteredEmployees.length === 0 || exportingFormat) return;
        setShowExportMenu(false);
        setExportingFormat('pdf');
        try {
            const { jsPDF, autoTable } = await loadJsPdf();
            const { dateStr, safeCompany, generatedAt, filterSummary } = getExportMetadata();
            const headers = [[...EMPLOYEE_TEMPLATE_HEADERS]];
            const body = buildTemplateExportRows('-').map(row => row.map(cell => String(cell)));

            const doc = new jsPDF('l', 'mm', 'a4');
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(13);
            doc.setTextColor(15, 23, 42);
            doc.text(`${activeCompanyName} - Employee Details`, 8, 12);

            doc.setFont('helvetica', 'normal');
            doc.setFontSize(8.5);
            doc.setTextColor(71, 85, 105);
            doc.text(`Total Employees: ${body.length}  |  ${filterSummary}  |  Generated: ${generatedAt}`, 8, 18);

            autoTable(doc, {
                head: headers,
                body,
                startY: 22,
                margin: { left: 7, right: 7 },
                theme: 'grid',
                styles: {
                    fontSize: 6.2,
                    cellPadding: 1.4,
                    overflow: 'linebreak',
                    textColor: [15, 23, 42],
                    lineColor: [203, 213, 225],
                    lineWidth: 0.2,
                },
                headStyles: {
                    fillColor: [30, 58, 138],
                    textColor: [255, 255, 255],
                    fontStyle: 'bold',
                    halign: 'center',
                    fontSize: 6.2,
                },
                columnStyles: {
                    0: { halign: 'center', cellWidth: 12 },
                    1: { cellWidth: 18 },
                    2: { cellWidth: 12 },
                    3: { cellWidth: 14 },
                    4: { halign: 'center', cellWidth: 11 },
                    5: { halign: 'center', cellWidth: 15 },
                    6: { halign: 'center', cellWidth: 10 },
                    7: { cellWidth: 26 },
                    8: { cellWidth: 17 },
                    9: { cellWidth: 17 },
                    10: { cellWidth: 18 },
                    11: { cellWidth: 17 },
                    12: { cellWidth: 18 },
                    13: { halign: 'center', cellWidth: 16 },
                    14: { halign: 'center', cellWidth: 14 },
                    15: { halign: 'center', cellWidth: 15 },
                    16: { halign: 'center', cellWidth: 15 },
                    17: { cellWidth: 18 },
                },
                alternateRowStyles: {
                    fillColor: [248, 250, 252],
                },
            });

            doc.save(`Employee_${safeCompany}_${dateStr}.pdf`);
        } catch (err) {
            console.error('Failed to export employee PDF:', err);
        } finally {
            setExportingFormat(null);
        }
    };

    // Table Rows matching Employee Master layout
    const memoizedTableRows = useMemo(() => {
        return paginatedEmployees.map((emp, index) => (
            <tr
                key={`${emp.id}-${index}`}
                data-employee-row-id={emp.id}
                onClick={() => navigateToEmployee(emp.id, 'view')}
                onMouseEnter={() => {
                    router.prefetch(`/employee/${emp.id}`);
                    router.prefetch(`/employee/edit/${emp.id}`);
                    if (emp.id) prefetchWithCache(`/api/employee/${emp.id}`);
                }}
                className={
                    deletingEmployeeId === emp.id
                        ? "bg-blue-50/80 opacity-50 pointer-events-none transition-all duration-300"
                        : highlightedEmployeeId === emp.id
                        ? "bg-amber-50 hover:bg-amber-100/70 ring-1 ring-inset ring-amber-300 cursor-pointer transition-colors group"
                        : selectedEmployeeIds.has(emp.id)
                        ? "bg-blue-50/70 hover:bg-blue-100/60 cursor-pointer transition-colors group"
                        : "hover:bg-blue-50/50 cursor-pointer transition-colors group"
                }
            >
                {canDeleteEmployees && (
                    <td
                        className="px-3 py-2 border-r border-gray-300 text-center w-10"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <input
                            type="checkbox"
                            aria-label={`Select ${emp.pr_first_name || ''} ${emp.pr_last_name || ''}`}
                            checked={selectedEmployeeIds.has(emp.id)}
                            onChange={() => toggleSelectEmployee(emp.id)}
                            className="w-4 h-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500 cursor-pointer align-middle"
                        />
                    </td>
                )}
                <td className="px-3 py-2 border-r border-gray-300 text-sm font-medium text-gray-700 text-center">
                    {startIndex + index + 1}
                </td>
                <td className="px-3 py-2 border-r border-gray-300 text-sm font-bold text-gray-900">
                    {emp.pr_employee_id || '-'}
                </td>
                <td className="px-3 py-2 border-r border-gray-300">
                    <div className="text-sm font-semibold text-gray-900 group-hover:text-blue-700 transition-colors flex items-center gap-1.5">
                        <span>{emp.pr_first_name} {emp.pr_middle_name ? emp.pr_middle_name + " " : ""}{emp.pr_last_name}</span>
                        {(emp as any).is_face_enrolled > 0 && (
                            <span
                                title="Face Enrolled"
                                className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-emerald-100 text-emerald-700 border border-emerald-300 text-[10px] font-bold shadow-xs select-none"
                            >
                                ✓
                            </span>
                        )}
                    </div>
                </td>
                <td className="px-3 py-2 border-r border-gray-300 text-sm text-gray-900 font-medium">
                    {emp.pr_department_name || '-'}
                </td>
                <td className="px-3 py-2 border-r border-gray-300 text-sm text-gray-900 font-medium text-center">
                    {emp.pr_subcategory_name || '-'}
                </td>
                <td className="px-3 py-2 border-r border-gray-300 text-sm text-gray-900 font-medium">
                    {(emp as any).pr_designation_name || '-'}
                </td>
                <td className="px-3 py-2 border-r border-gray-300 text-sm text-gray-900 font-medium text-center">
                    {emp.pr_gender || '-'}
                </td>
                <td className="px-3 py-2 border-r border-gray-300 text-sm text-gray-900 font-medium">
                    {emp.pr_phone || '-'}
                </td>
                <td className="px-3 py-2 border-r border-gray-300 text-sm text-gray-900 font-medium text-center">
                    {emp.pr_employee_type || '-'}
                </td>
                <td className="px-3 py-2 border-r border-gray-300 text-sm font-semibold text-gray-900 text-center whitespace-nowrap">
                    {formatEmployeeSalary(emp)}
                </td>
                <td className="px-3 py-2 border-r border-gray-300 text-sm font-medium text-center">
                    {(() => {
                        const rawStatus = (emp.pr_employment_status || '').trim().toUpperCase();
                        const isActive = emp.pr_is_active !== 0 && (rawStatus === 'ACTIVE' || (!rawStatus && emp.pr_is_active === 1));
                        const isTerminated = rawStatus === 'TERMINATED';
                        const isRelieved = rawStatus === 'RELIEVED';
                        const isInactive = rawStatus === 'INACTIVE' || emp.pr_is_active === 0;

                        const badgeClass = isActive
                            ? 'bg-green-100 text-green-800 border border-green-300'
                            : isTerminated
                            ? 'bg-red-100 text-red-800 border border-red-300'
                            : isRelieved
                            ? 'bg-amber-100 text-amber-800 border border-amber-300'
                            : isInactive
                            ? 'bg-gray-100 text-gray-700 border border-gray-300'
                            : 'bg-blue-100 text-blue-800 border border-blue-300';

                        const displayText = getEmployeeStatusLabel(emp);

                        return (
                            <span className={`inline-block px-2 py-0.5 rounded text-xs font-bold ${badgeClass}`}>
                                {displayText}
                            </span>
                        );
                    })()}
                </td>
                <td className="px-3 py-2 text-center">
                    <div className="flex justify-center items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                        <button
                            onClick={(e) => {
                                e.stopPropagation();
                                navigateToEmployee(emp.id, 'view');
                            }}
                            className="p-1 rounded text-blue-600 hover:bg-blue-50 hover:text-blue-700 transition duration-200"
                            title="View Employee Profile"
                        >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                            </svg>
                        </button>
                        {hasPermission('EMPLOYEE', 'edit') && (
                            <button
                                onClick={(e) => {
                                    e.stopPropagation();
                                    navigateToEmployee(emp.id, 'edit');
                                }}
                                onMouseEnter={() => {
                                    router.prefetch(`/employee/edit/${emp.id}`);
                                    if (emp.id) prefetchWithCache(`/api/employee/${emp.id}`);
                                }}
                                className="p-1 rounded text-gray-600 hover:bg-gray-100 hover:text-gray-900 transition duration-200"
                                title="Edit Employee"
                            >
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                                </svg>
                            </button>
                        )}
                        {hasPermission('EMPLOYEE', 'delete') && (
                            <button
                                type="button"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    openDeleteModal(emp);
                                }}
                                className="p-1 rounded text-red-600 hover:bg-red-50 hover:text-red-700 transition duration-200"
                                title="Delete Employee"
                            >
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                </svg>
                            </button>
                        )}
                    </div>
                </td>
            </tr>
        ));
    }, [paginatedEmployees, startIndex, router, navigateToEmployee, hasPermission, openDeleteModal, deletingEmployeeId, highlightedEmployeeId, canDeleteEmployees, selectedEmployeeIds, toggleSelectEmployee]);

    if (!hasPermission('EMPLOYEE', 'view')) {
        return (
            <div className={`${embedded ? 'py-12' : 'min-h-screen'} bg-white p-4 md:p-8 flex items-center justify-center [&_*]:![font-family:'Times_New_Roman',Times,serif]`} style={{ fontFamily: "'Times New Roman', Times, serif" }}>
                <div className="max-w-md w-full text-center">
                    <div className="bg-white p-6 rounded border border-gray-300 shadow-sm">
                        <div className="w-12 h-12 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-3">
                            <svg className="w-6 h-6 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
                            </svg>
                        </div>
                        <h2 className="text-lg font-bold text-gray-900 mb-1">Access Denied</h2>
                        <p className="text-xs text-gray-600">You don&apos;t have permission to view Employee Details.</p>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div
            id={embedded ? undefined : "main-content"}
            className={`${embedded ? 'p-3 sm:p-4 pb-4' : 'p-4 sm:p-5 pb-28'} w-full bg-white [&_*]:![font-family:'Times_New_Roman',Times,serif]`}
            style={{ fontFamily: "'Times New Roman', Times, serif" }}
        >
            {/* Top Title & Header Actions Bar */}
            <div className="flex flex-row justify-between items-center mb-3 gap-2">
                <h1 className="text-lg sm:text-xl font-extrabold text-gray-900 tracking-tight">Employee Details</h1>
                <div className="flex items-center gap-2">
                    <span className="px-2.5 py-1 rounded text-xs font-bold uppercase tracking-wider bg-blue-100 text-blue-900 border border-blue-300">
                        {filteredEmployees.length} Employee{filteredEmployees.length !== 1 ? 's' : ''}
                    </span>
                    <button
                        type="button"
                        onClick={() => {
                            loadEmployeeData(selectedCompanyId, true, false);
                            loadMetadata(selectedCompanyId, true);
                        }}
                        title="Reload Employee List"
                        className="p-1.5 text-gray-600 hover:text-blue-700 hover:bg-blue-50 border border-gray-300 rounded shadow-2xs transition-colors cursor-pointer"
                    >
                        <svg className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-blue-600' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                        </svg>
                    </button>
                    <div className="relative" ref={exportMenuRef}>
                        <button
                            type="button"
                            onClick={() => setShowExportMenu(prev => !prev)}
                            disabled={filteredEmployees.length === 0 || exportingFormat !== null}
                            title={filteredEmployees.length === 0 ? "No employees to export" : "Export basic employee details"}
                            className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:bg-gray-300 disabled:cursor-not-allowed text-white text-xs sm:text-sm font-semibold rounded shadow-2xs transition-colors flex items-center gap-1.5 cursor-pointer"
                        >
                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                            </svg>
                            <span>{exportingFormat ? 'Exporting...' : 'Export'}</span>
                            <svg className="w-3 h-3 opacity-85" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M19 9l-7 7-7-7" />
                            </svg>
                        </button>
                        {showExportMenu && (
                            <div className="absolute right-0 mt-1.5 w-48 bg-white border border-gray-300 rounded-lg shadow-lg py-1 z-50">
                                <button
                                    type="button"
                                    onClick={handleExportBasicExcel}
                                    className="w-full text-left px-3 py-2 text-xs sm:text-sm font-semibold text-gray-800 hover:bg-emerald-50 hover:text-emerald-800 flex items-center gap-2 transition-colors cursor-pointer"
                                >
                                    <svg className="w-4 h-4 text-emerald-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                    </svg>
                                    <span>Export Excel (.xlsx)</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={handleExportBasicPdf}
                                    className="w-full text-left px-3 py-2 text-xs sm:text-sm font-semibold text-gray-800 hover:bg-blue-50 hover:text-blue-800 flex items-center gap-2 transition-colors cursor-pointer"
                                >
                                    <svg className="w-4 h-4 text-blue-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
                                    </svg>
                                    <span>Export PDF (.pdf)</span>
                                </button>
                            </div>
                        )}
                    </div>
                    {canDeleteEmployees && selectedEmployeeIds.size > 0 && (
                        <div className="flex items-center gap-1.5">
                            <button
                                type="button"
                                onClick={handleBulkDelete}
                                disabled={bulkDeleting}
                                className="px-3 py-1.5 bg-red-600 hover:bg-red-700 disabled:bg-red-300 text-white text-xs sm:text-sm font-semibold rounded shadow-2xs transition-colors flex items-center gap-1.5 cursor-pointer"
                            >
                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                </svg>
                                <span>{bulkDeleting ? 'Deleting...' : `Delete Selected (${selectedEmployeeIds.size})`}</span>
                            </button>
                            <button
                                type="button"
                                onClick={clearSelectedEmployees}
                                disabled={bulkDeleting}
                                className="px-2 py-1.5 bg-white hover:bg-gray-100 text-gray-700 border border-gray-300 text-xs font-semibold rounded shadow-2xs transition-colors cursor-pointer"
                            >
                                Clear
                            </button>
                        </div>
                    )}
                    {hasPermission('EMPLOYEE', 'create') && (
                        <button
                            type="button"
                            onClick={() => router.push("/employee/add")}
                            className="primary-action px-3.5 py-1.5 bg-gray-800 hover:bg-gray-900 text-white text-xs sm:text-sm font-semibold rounded shadow transition-colors flex items-center gap-1.5"
                        >
                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
                            </svg>
                            Add Employee
                        </button>
                    )}
                </div>
            </div>

            {/* Compact Single-Row Search & Filters Bar */}
            <div className="bg-gray-50/80 border border-gray-300 shadow-2xs rounded-lg p-2.5 mb-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2 items-center">
                    <div className={`relative ${hasActiveFilters ? 'lg:col-span-3' : 'lg:col-span-4'}`}>
                        <div className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none flex items-center justify-center">
                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                            </svg>
                        </div>
                        <input
                            type="text"
                            aria-label="Search employees"
                            placeholder="Search name, ID, dept, designation, phone..."
                            className="w-full bg-white border border-gray-300 rounded-md pl-8 pr-7 py-1.5 text-xs sm:text-sm focus:border-blue-500 focus:ring-2 focus:ring-blue-100 outline-none transition-all shadow-2xs"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                        />
                        {searchQuery && (
                            <button
                                type="button"
                                onClick={() => setSearchQuery('')}
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 p-0.5"
                                title="Clear search"
                            >
                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" />
                                </svg>
                            </button>
                        )}
                    </div>

                    {/* Department Filter */}
                    <div className="lg:col-span-2">
                        <select
                            aria-label="Filter by Department"
                            value={selectedDepartmentId}
                            onChange={(e) => {
                                const val = e.target.value;
                                setSelectedDepartmentId(val);
                                setSelectedSubdepartmentId('');
                                setSelectedDesignationId('');
                            }}
                            className="w-full bg-white border border-gray-300 rounded-md px-2.5 py-1.5 text-xs font-semibold text-gray-800 hover:border-gray-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-100 outline-none transition-all cursor-pointer shadow-2xs disabled:bg-gray-100 disabled:cursor-not-allowed"
                            disabled={!selectedCompanyId}
                        >
                            <option value="">All Departments</option>
                            {departments.map((dept: any) => (
                                <option key={dept.pr_department_id} value={String(dept.pr_department_id)}>
                                    {dept.pr_department_name}
                                </option>
                            ))}
                        </select>
                    </div>

                    {/* Sub-Department Filter */}
                    <div className="lg:col-span-2">
                        <select
                            aria-label="Filter by Sub-Department"
                            value={selectedSubdepartmentId}
                            onChange={(e) => setSelectedSubdepartmentId(e.target.value)}
                            className="w-full bg-white border border-gray-300 rounded-md px-2.5 py-1.5 text-xs font-semibold text-gray-800 hover:border-gray-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-100 outline-none transition-all cursor-pointer shadow-2xs disabled:bg-gray-100 disabled:cursor-not-allowed"
                            disabled={!selectedCompanyId || selectedDepartmentId === 'DRIVERS'}
                        >
                            <option value="">All Sub-Departments</option>
                            {availableSubdepartments.map((sub: any) => (
                                <option key={sub.pr_subcategory_id} value={String(sub.pr_subcategory_id)}>
                                    {sub.pr_subcategory_name}
                                </option>
                            ))}
                        </select>
                    </div>

                    {/* Designation Filter */}
                    <div className="lg:col-span-2">
                        <select
                            aria-label="Filter by Designation"
                            value={selectedDesignationId}
                            onChange={(e) => setSelectedDesignationId(e.target.value)}
                            className="w-full bg-white border border-gray-300 rounded-md px-2.5 py-1.5 text-xs font-semibold text-gray-800 hover:border-gray-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-100 outline-none transition-all cursor-pointer shadow-2xs disabled:bg-gray-100 disabled:cursor-not-allowed"
                            disabled={!selectedCompanyId}
                        >
                            <option value="">All Designations</option>
                            {availableDesignations.map((desig: any) => (
                                <option key={desig.pr_designation_id} value={String(desig.pr_designation_id)}>
                                    {desig.pr_designation_name}
                                </option>
                            ))}
                        </select>
                    </div>

                    {/* Status Filter */}
                    <div className="lg:col-span-2">
                        <select
                            aria-label="Filter by Status"
                            value={selectedStatus}
                            onChange={(e) => setSelectedStatus(e.target.value)}
                            className="w-full bg-white border border-gray-300 rounded-md px-2.5 py-1.5 text-xs font-semibold text-gray-800 hover:border-gray-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-100 outline-none transition-all cursor-pointer shadow-2xs disabled:bg-gray-100 disabled:cursor-not-allowed"
                            disabled={!selectedCompanyId}
                        >
                            <option value="ALL">All Statuses</option>
                            <option value="ACTIVE">Status: Active</option>
                            <option value="INACTIVE">Status: Inactive</option>
                            <option value="TERMINATED">Status: Terminated</option>
                            <option value="RELIEVED">Status: Relieved</option>
                            {availableStatuses.map(st => (
                                <option key={st} value={st}>
                                    Status: {st.split('_').map((w: string) => w.charAt(0) + w.slice(1).toLowerCase()).join(' ')}
                                </option>
                            ))}
                        </select>
                    </div>

                    {hasActiveFilters && (
                        <div className="lg:col-span-1 flex justify-end">
                            <button
                                type="button"
                                onClick={handleResetFilters}
                                className="w-full lg:w-auto px-2.5 py-1.5 rounded-md border border-red-200 bg-white text-xs font-semibold text-red-600 hover:bg-red-50 hover:text-red-800 flex items-center justify-center gap-1 cursor-pointer transition-colors whitespace-nowrap"
                                title="Reset all filters"
                            >
                                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                                </svg>
                                Reset
                            </button>
                        </div>
                    )}
                </div>
            </div>

            {/* Table Section Card */}
            {loading ? (
                embedded ? (
                    <div className="bg-white border border-gray-300 rounded-lg py-16 flex flex-col items-center justify-center">
                        <div className="w-8 h-8 border-3 border-gray-200 border-t-gray-800 rounded-full animate-spin"></div>
                        <p className="mt-2 text-xs font-medium text-gray-600 animate-pulse">Loading Employees...</p>
                    </div>
                ) : (
                    <div className="fixed inset-0 z-40 flex flex-col items-center justify-center bg-white/80">
                        <div className="w-8 h-8 border-3 border-gray-200 border-t-gray-800 rounded-full animate-spin"></div>
                        <p className="mt-2 text-xs font-medium text-gray-600 animate-pulse">Loading Employees...</p>
                    </div>
                )
            ) : filteredEmployees.length > 0 ? (
                <div className="bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg">
                    <div className="bg-gray-100 px-3.5 py-1.5 border-b border-gray-300 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                            <svg className="w-4 h-4 text-gray-800" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z" />
                            </svg>
                            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">Employee List</h3>
                        </div>
                        <span className="text-[11px] font-semibold text-gray-600">
                            Showing {totalItems > 0 ? startIndex + 1 : 0}–{endIndex} of {totalItems}
                        </span>
                    </div>
                    {canDeleteEmployees && allPageSelected && filteredEmployees.length > pageEmployeeIds.length && selectedEmployeeIds.size < filteredEmployees.length && (
                        <div className="bg-blue-50 border-b border-blue-200 px-3.5 py-1.5 flex items-center justify-between text-xs text-blue-900">
                            <span>
                                All {pageEmployeeIds.length} employees on this page are selected.
                            </span>
                            <button
                                type="button"
                                onClick={selectAllFilteredEmployees}
                                className="font-bold text-blue-700 hover:underline cursor-pointer"
                            >
                                Select all {filteredEmployees.length} matching employees
                            </button>
                        </div>
                    )}
                    {/* Desktop Table View (>= 768px) */}
                    <div className="overflow-x-auto hidden md:block">
                        <table className="w-full text-left border-collapse">
                            <thead className="bg-gray-100 border-b border-gray-300">
                                <tr>
                                    {canDeleteEmployees && (
                                        <th className="px-3 py-2 border-r border-gray-300 text-center w-10">
                                            <input
                                                type="checkbox"
                                                aria-label="Select all employees on this page"
                                                checked={allPageSelected}
                                                ref={(el) => {
                                                    if (el) el.indeterminate = somePageSelected;
                                                }}
                                                onChange={toggleSelectPage}
                                                className="w-4 h-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500 cursor-pointer align-middle"
                                            />
                                        </th>
                                    )}
                                    <th className="px-3 py-2 text-xs font-bold text-blue-700 uppercase tracking-wider border-r border-gray-300 text-center">S.NO</th>
                                    <th className="px-3 py-2 text-xs font-bold text-blue-700 uppercase tracking-wider border-r border-gray-300">EMP ID</th>
                                    <th className="px-3 py-2 text-xs font-bold text-blue-700 uppercase tracking-wider border-r border-gray-300">NAME</th>
                                    <th className="px-3 py-2 text-xs font-bold text-blue-700 uppercase tracking-wider border-r border-gray-300">DEPARTMENT</th>
                                    <th className="px-3 py-2 text-xs font-bold text-blue-700 uppercase tracking-wider border-r border-gray-300">SUB-DEPARTMENT</th>
                                    <th className="px-3 py-2 text-xs font-bold text-blue-700 uppercase tracking-wider border-r border-gray-300">DESIGNATION</th>
                                    <th className="px-3 py-2 text-xs font-bold text-blue-700 uppercase tracking-wider border-r border-gray-300 text-center">GENDER</th>
                                    <th className="px-3 py-2 text-xs font-bold text-blue-700 uppercase tracking-wider border-r border-gray-300">PHONE</th>
                                    <th className="px-3 py-2 text-xs font-bold text-blue-700 uppercase tracking-wider border-r border-gray-300 text-center">TYPE</th>
                                    <th className="px-3 py-2 text-xs font-bold text-blue-700 uppercase tracking-wider border-r border-gray-300 text-center">SALARY</th>
                                    <th className="px-3 py-2 text-xs font-bold text-blue-700 uppercase tracking-wider border-r border-gray-300 text-center">STATUS</th>
                                    <th className="px-3 py-2 text-xs font-bold text-blue-700 uppercase tracking-wider text-center">ACTIONS</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-200">
                                {memoizedTableRows}
                            </tbody>
                        </table>
                    </div>

                    {/* Mobile Employee Card List View (< 768px) */}
                    <div className="block md:hidden divide-y divide-gray-200">
                        {paginatedEmployees.map(emp => (
                            <div
                                key={emp.id}
                                data-employee-row-id={emp.id}
                                className={`p-4 space-y-2.5 transition-colors ${
                                    highlightedEmployeeId === emp.id
                                        ? 'bg-amber-50 ring-1 ring-inset ring-amber-300'
                                        : 'bg-white hover:bg-gray-50'
                                }`}
                            >
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-2.5">
                                        {canDeleteEmployees && (
                                            <input
                                                type="checkbox"
                                                aria-label={`Select ${emp.pr_first_name || ''} ${emp.pr_last_name || ''}`}
                                                checked={selectedEmployeeIds.has(emp.id)}
                                                onChange={() => toggleSelectEmployee(emp.id)}
                                                className="w-4 h-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500 cursor-pointer shrink-0"
                                            />
                                        )}
                                        <div>
                                            <div className="text-sm font-bold text-gray-900">
                                                {emp.pr_first_name} {emp.pr_middle_name || ''} {emp.pr_last_name}
                                            </div>
                                            <div className="text-xs text-blue-600 font-semibold">
                                                ID: {emp.pr_employee_id}
                                            </div>
                                        </div>
                                    </div>
                                    {(() => {
                                        const rawStatus = (emp.pr_employment_status || '').trim().toUpperCase();
                                        const isActive = emp.pr_is_active !== 0 && (rawStatus === 'ACTIVE' || (!rawStatus && emp.pr_is_active === 1));
                                        const isTerminated = rawStatus === 'TERMINATED';
                                        const isRelieved = rawStatus === 'RELIEVED';
                                        const isInactive = rawStatus === 'INACTIVE' || emp.pr_is_active === 0;

                                        const badgeClass = isActive
                                            ? 'bg-green-100 text-green-800 border border-green-200'
                                            : isTerminated
                                            ? 'bg-red-100 text-red-800 border border-red-200'
                                            : isRelieved
                                            ? 'bg-amber-100 text-amber-800 border border-amber-200'
                                            : isInactive
                                            ? 'bg-gray-100 text-gray-700 border border-gray-200'
                                            : 'bg-blue-100 text-blue-800 border border-blue-200';

                                        const displayText = getEmployeeStatusLabel(emp);

                                        return (
                                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${badgeClass}`}>
                                                {displayText}
                                            </span>
                                        );
                                    })()}
                                </div>

                                <div className="grid grid-cols-2 gap-2 text-xs text-gray-600 pt-1 border-t border-gray-100">
                                    <div>
                                        <span className="font-semibold text-gray-700">Dept: </span>
                                        {emp.pr_department_name || '-'}
                                    </div>
                                    <div>
                                        <span className="font-semibold text-gray-700">Sub Dept: </span>
                                        {emp.pr_subcategory_name || '-'}
                                    </div>
                                    <div>
                                        <span className="font-semibold text-gray-700">Gender: </span>
                                        {emp.pr_gender || '-'}
                                    </div>
                                    <div>
                                        <span className="font-semibold text-gray-700">Phone: </span>
                                        {emp.pr_phone || '-'}
                                    </div>
                                    <div className="col-span-2 flex justify-between items-center pt-1 border-t border-gray-100">
                                        <div>
                                            <span className="font-semibold text-gray-700">Type: </span>
                                            {emp.pr_employee_type || '-'}
                                        </div>
                                        <div className="text-right">
                                            <span className="font-semibold text-gray-700">Salary: </span>
                                            <span className="font-bold text-gray-900">
                                                {formatEmployeeSalary(emp)}
                                            </span>
                                        </div>
                                    </div>
                                </div>

                                {/* Actions */}
                                <div className="flex items-center justify-end gap-3 pt-2 border-t border-gray-100">
                                    {hasPermission('EMPLOYEE', 'edit') && (
                                        <button
                                            type="button"
                                            onClick={() => navigateToEmployee(emp.id, 'edit')}
                                            onMouseEnter={() => {
                                                router.prefetch(`/employee/edit/${emp.id}`);
                                                if (emp.id) prefetchWithCache(`/api/employee/${emp.id}`);
                                            }}
                                            className="px-3 py-1 bg-blue-50 text-blue-700 hover:bg-blue-100 rounded text-xs font-semibold transition-colors flex items-center gap-1"
                                        >
                                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                                            </svg>
                                            Edit
                                        </button>
                                    )}

                                    {hasPermission('EMPLOYEE', 'delete') && (
                                        <button
                                            type="button"
                                            onClick={() => openDeleteModal(emp)}
                                            className="px-3 py-1 bg-red-50 text-red-700 hover:bg-red-100 rounded text-xs font-semibold transition-colors flex items-center gap-1"
                                        >
                                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                            </svg>
                                            Delete
                                        </button>
                                    )}
                                </div>
                            </div>
                        ))}
                    </div>

                    {/* Pagination Controls Bar */}
                    <div className="bg-gray-50 border-t border-gray-300 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-gray-700">
                        <div className="flex items-center gap-2">
                            <span>Showing</span>
                            <span className="font-bold text-gray-900">{totalItems > 0 ? startIndex + 1 : 0}</span>
                            <span>to</span>
                            <span className="font-bold text-gray-900">{endIndex}</span>
                            <span>of</span>
                            <span className="font-bold text-gray-900">{totalItems}</span>
                            <span>employees</span>
                            {filteredEmployees.length !== employees.length && (
                                <span className="text-gray-500 text-[11px]">(filtered from {employees.length} total)</span>
                            )}
                        </div>

                        <div className="flex items-center gap-3 ml-auto">
                            {/* Rows per page selector */}
                            <div className="flex items-center gap-1.5">
                                <span className="text-gray-600">Rows:</span>
                                <select
                                    value={pageSize}
                                    onChange={(e) => setPageSize(Number(e.target.value))}
                                    className="bg-white border border-gray-300 rounded px-2 py-1 text-xs font-semibold text-gray-800 outline-none focus:border-blue-500 cursor-pointer"
                                >
                                    <option value={10}>10</option>
                                    <option value={25}>25</option>
                                    <option value={50}>50</option>
                                    <option value={100}>100</option>
                                </select>
                            </div>

                            {/* Page Navigation */}
                            <div className="flex items-center gap-1">
                                <button
                                    type="button"
                                    onClick={() => setCurrentPage(1)}
                                    disabled={currentPage === 1}
                                    className={`px-2 py-1 rounded border text-xs font-semibold transition-colors ${
                                        currentPage === 1
                                            ? 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed'
                                            : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-100 cursor-pointer'
                                    }`}
                                    title="First Page"
                                >
                                    «
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
                                    disabled={currentPage === 1}
                                    className={`px-2.5 py-1 rounded border text-xs font-semibold transition-colors ${
                                        currentPage === 1
                                            ? 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed'
                                            : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-100 cursor-pointer'
                                    }`}
                                    title="Previous Page"
                                >
                                    ‹ Prev
                                </button>

                                <span className="px-2 font-medium text-gray-700 whitespace-nowrap">
                                    Page <span className="font-bold text-gray-900">{currentPage}</span> of <span className="font-bold text-gray-900">{totalPages}</span>
                                </span>

                                <button
                                    type="button"
                                    onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}
                                    disabled={currentPage === totalPages}
                                    className={`px-2.5 py-1 rounded border text-xs font-semibold transition-colors ${
                                        currentPage === totalPages
                                            ? 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed'
                                            : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-100 cursor-pointer'
                                    }`}
                                    title="Next Page"
                                >
                                    Next ›
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setCurrentPage(totalPages)}
                                    disabled={currentPage === totalPages}
                                    className={`px-2 py-1 rounded border text-xs font-semibold transition-colors ${
                                        currentPage === totalPages
                                            ? 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed'
                                            : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-100 cursor-pointer'
                                    }`}
                                    title="Last Page"
                                >
                                    »
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            ) : (
                <div className="bg-white border border-gray-300 rounded-lg p-8 text-center text-gray-500">
                    No employees found matching your filter criteria.
                </div>
            )}
            {deletePopup && (
                <div
                    className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4 animate-in fade-in duration-150"
                    onClick={closeDeleteModal}
                >
                    <div
                        role="dialog"
                        aria-modal="true"
                        onClick={(e) => e.stopPropagation()}
                        className="bg-white rounded-2xl shadow-2xl border border-blue-200 w-full max-w-sm overflow-hidden animate-in fade-in zoom-in-95 duration-200"
                        style={{ fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif' }}
                    >
                        {deletePopup.phase === 'confirm' && (
                            <>
                                <div className="p-4 border-b border-blue-100 bg-blue-50/80 flex items-center justify-between">
                                    <div className="flex items-center gap-2.5">
                                        <div className="w-9 h-9 rounded-full bg-blue-100 border border-blue-200 flex items-center justify-center text-blue-600 shadow-xs">
                                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                            </svg>
                                        </div>
                                        <h3 className="text-base font-bold text-blue-950">Delete Employee</h3>
                                    </div>
                                    <button
                                        type="button"
                                        data-enter-skip="true"
                                        onClick={closeDeleteModal}
                                        className="text-blue-400 hover:text-blue-700 hover:bg-blue-100 rounded-full p-1 transition-colors"
                                        aria-label="Close"
                                    >
                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                        </svg>
                                    </button>
                                </div>
                                <div className="p-5 space-y-2">
                                    <p className="text-sm text-gray-700 leading-relaxed">
                                        Are you sure you want to delete{' '}
                                        <span className="font-bold text-gray-900">{getEmployeeDisplayName(deletePopup.employee)}</span>
                                        {deletePopup.employee.pr_employee_id ? (
                                            <span className="ml-1 inline-block px-1.5 py-0.5 text-xs font-semibold bg-blue-50 text-blue-700 rounded">
                                                {deletePopup.employee.pr_employee_id}
                                            </span>
                                        ) : null}
                                        ?
                                    </p>
                                    <p className="text-xs text-blue-700 font-medium">
                                        This action cannot be undone and removes linked employee records.
                                    </p>
                                </div>
                                <div className="px-5 py-3.5 bg-gray-50 border-t border-gray-100 flex justify-end gap-2.5">
                                    <button
                                        type="button"
                                        data-enter-skip="true"
                                        onClick={closeDeleteModal}
                                        className="px-4 py-2 bg-white border border-gray-300 text-gray-700 rounded-xl text-sm font-semibold hover:bg-gray-100 transition-colors"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="button"
                                        autoFocus
                                        onClick={handleConfirmDelete}
                                        className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-sm font-semibold shadow-sm transition-colors"
                                    >
                                        Yes, Delete
                                    </button>
                                </div>
                            </>
                        )}

                        {deletePopup.phase === 'deleting' && (
                            <div className="p-6 text-center space-y-4">
                                <div className="relative w-16 h-16 mx-auto flex items-center justify-center">
                                    <div className="absolute inset-0 rounded-full border-4 border-blue-100 border-t-blue-600 animate-spin" />
                                    <div className="w-11 h-11 rounded-full bg-blue-50 flex items-center justify-center text-blue-600 animate-pulse">
                                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                        </svg>
                                    </div>
                                </div>
                                <div className="space-y-1">
                                    <h3 className="text-base font-bold text-gray-900">Deleting Employee...</h3>
                                    <p className="text-xs text-gray-600">
                                        Removing <span className="font-semibold text-gray-800">{getEmployeeDisplayName(deletePopup.employee)}</span>
                                        {deletePopup.employee.pr_employee_id ? ` (${deletePopup.employee.pr_employee_id})` : ''}
                                    </p>
                                </div>
                                <div className="w-full h-1.5 bg-blue-100 rounded-full overflow-hidden">
                                    <div className="h-full w-2/3 bg-gradient-to-r from-blue-400 via-blue-600 to-blue-400 rounded-full animate-pulse" />
                                </div>
                            </div>
                        )}

                        {deletePopup.phase === 'success' && (
                            <div className="p-6 text-center space-y-3 animate-in fade-in zoom-in-95 duration-200">
                                <div className="w-14 h-14 mx-auto rounded-full bg-emerald-100 border border-emerald-200 flex items-center justify-center text-emerald-600 animate-bounce">
                                    <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                                    </svg>
                                </div>
                                <div className="space-y-1">
                                    <h3 className="text-base font-bold text-emerald-900">Deleted Successfully</h3>
                                    <p className="text-xs text-gray-600">
                                        <span className="font-semibold text-gray-800">{getEmployeeDisplayName(deletePopup.employee)}</span> — {deletePopup.message}
                                    </p>
                                </div>
                                <div className="pt-1">
                                    <button
                                        type="button"
                                        autoFocus
                                        onClick={closeDeleteModal}
                                        className="px-5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-semibold shadow-sm transition-colors"
                                    >
                                        OK
                                    </button>
                                </div>
                            </div>
                        )}

                        {deletePopup.phase === 'error' && (
                            <div className="p-6 text-center space-y-3 animate-in fade-in zoom-in-95 duration-200">
                                <div className="w-14 h-14 mx-auto rounded-full bg-red-100 border border-red-200 flex items-center justify-center text-red-600">
                                    <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                                    </svg>
                                </div>
                                <div className="space-y-1">
                                    <h3 className="text-base font-bold text-red-900">Delete Failed</h3>
                                    <p className="text-xs text-gray-600">{deletePopup.message}</p>
                                </div>
                                <div className="pt-1">
                                    <button
                                        type="button"
                                        autoFocus
                                        onClick={closeDeleteModal}
                                        className="px-5 py-1.5 bg-gray-800 hover:bg-gray-900 text-white rounded-xl text-xs font-semibold shadow-sm transition-colors"
                                    >
                                        Close
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            )}

            <InputFocusFix />
        </div>
    );
}
