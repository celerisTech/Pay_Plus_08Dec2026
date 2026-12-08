"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import InputFocusFix from "@/components/InputFocusFix";
import { focusOnPrimary } from "@/lib/utils/fixInputFocus";
import { usePermissions } from "@/lib/auth/PermissionsContext";
import { authenticatedFetch } from "@/app/utils/authHelper";
import { matchesEmployeeFilter, getEmployeeDisplayName } from "@/lib/utils/employeeFilter";

interface Shift {
    pr_shift_id: string | number;
    pr_company_id?: string | number | null;
    pr_shift_name: string;
    pr_start_time?: string | null;
    pr_end_time?: string | null;
}

interface Employee {
    pr_employee_id: string | number;
    pr_business_id?: string | number | null;
    pr_company_id?: string | number | null;
    pr_employee_code: string;
    pr_first_name: string;
    pr_middle_name?: string | null;
    pr_last_name: string;
    pr_department_id?: string | number | null;
    pr_department_name?: string | null;
    pr_designation_id?: string | number | null;
    pr_designation_name?: string | null;
}

interface Department {
    pr_department_id: string | number;
    pr_department_name: string;
}

interface Company {
    pr_company_id: string | number;
    pr_company_name: string;
}

interface ShiftAssignmentHistory {
    pr_shift_assignment_id: string | number;
    pr_employee_id: string | number;
    pr_business_id?: string | number | null;
    pr_employee_code: string;
    pr_first_name: string;
    pr_middle_name?: string | null;
    pr_last_name: string;
    pr_shift_id: string | number;
    pr_shift_name: string;
    pr_from_date: string;
    pr_to_date: string;
    pr_is_temporary: boolean;
    pr_is_active: boolean;
    pr_created_at: string;
    pr_created_by?: string | null;
    pr_department_id?: string | number | null;
    pr_department_name?: string | null;
    is_completed: boolean;
}

interface SaveDetailItem {
    employeeId: string | number;
    success: boolean;
    error?: string;
}

type AssignmentStatusFilter = "all" | "assigned" | "unassigned";

interface ConfirmModalState {
    shiftLabel: string;
    overwriteList: Array<{
        empKey: string;
        empName: string;
        existingShifts: ShiftAssignmentHistory[];
    }>;
    freshList: Array<{
        empKey: string;
        empName: string;
    }>;
}

function formatShortTime(timeStr?: string | null): string {
    if (!timeStr) return "";
    const parts = String(timeStr).trim().split(":");
    if (parts.length >= 2) {
        return `${parts[0].padStart(2, "0")}:${parts[1].padStart(2, "0")}`;
    }
    return String(timeStr).trim();
}

function formatReadableDate(dateStr?: string | null): string {
    if (!dateStr) return "-";
    const normalized = String(dateStr).split("T")[0].split(" ")[0];
    const parts = normalized.split("-");
    if (parts.length === 3) {
        const year = Number(parts[0]);
        const month = Number(parts[1]) - 1;
        const day = Number(parts[2]);
        const dt = new Date(year, month, day);
        if (!isNaN(dt.getTime())) {
            return dt.toLocaleDateString("en-GB", {
                day: "2-digit",
                month: "short",
                year: "numeric",
            });
        }
    }
    const fallback = new Date(dateStr);
    return isNaN(fallback.getTime()) ? String(dateStr) : fallback.toLocaleDateString("en-GB");
}

export default function ShiftAssignmentPage() {
    const router = useRouter();
    const { hasPermission } = usePermissions();

    const [shifts, setShifts] = useState<Shift[]>([]);
    const [employees, setEmployees] = useState<Employee[]>([]);
    const [departments, setDepartments] = useState<Department[]>([]);
    const [companies, setCompanies] = useState<Company[]>([]);
    const [selectedEmployees, setSelectedEmployees] = useState<Set<string>>(new Set());
    const [employeeActiveAssignments, setEmployeeActiveAssignments] = useState<Map<string, ShiftAssignmentHistory[]>>(new Map());
    const [message, setMessage] = useState("");
    const [messageType, setMessageType] = useState<"success" | "error" | "info">("info");
    const [showPopup, setShowPopup] = useState(false);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [confirmModal, setConfirmModal] = useState<ConfirmModalState | null>(null);

    // Form state
    const [fromDate, setFromDate] = useState("");
    const [toDate, setToDate] = useState("");
    const [selectedShift, setSelectedShift] = useState("");
    const [selectedCompany, setSelectedCompany] = useState("");
    const [isTemporary, setIsTemporary] = useState(false);

    // Filter state
    const [searchTerm, setSearchTerm] = useState("");
    const [departmentFilter, setDepartmentFilter] = useState("");
    const [statusFilter, setStatusFilter] = useState<AssignmentStatusFilter>("all");

    const popupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const showMessage = useCallback((msg: string, type: "success" | "error" | "info" = "info") => {
        if (popupTimerRef.current) {
            clearTimeout(popupTimerRef.current);
        }
        setMessage(msg);
        setMessageType(type);
        setShowPopup(true);
        popupTimerRef.current = setTimeout(() => {
            setShowPopup(false);
        }, type === "error" ? 7000 : 5000);
    }, []);

    const fetchDepartments = useCallback(async (companyId: string) => {
        try {
            const res = await authenticatedFetch(`/api/department?companyId=${companyId}`);
            const data = await res.json();
            if (res.ok && data.success) {
                setDepartments(data.data || []);
            } else {
                setDepartments([]);
            }
        } catch (error) {
            console.error("Error fetching departments:", error);
            setDepartments([]);
        }
    }, []);

    const fetchEmployees = useCallback(async (companyId?: string, departmentId?: string) => {
        try {
            let url = "/api/shift-assignment";
            const params = new URLSearchParams();
            if (companyId) params.append("companyId", companyId);
            if (departmentId) params.append("departmentId", departmentId);

            const queryString = params.toString();
            if (queryString) url += `?${queryString}`;

            const res = await authenticatedFetch(url);
            const data = await res.json();
            if (data.success) {
                setEmployees(data.data || []);
            }
        } catch (error) {
            console.error("Error fetching employees:", error);
        }
    }, []);

    const fetchAssignmentHistory = useCallback(async () => {
        try {
            let url = "/api/shift-assignment?history=1";
            if (selectedCompany) url += `&companyId=${selectedCompany}`;
            if (departmentFilter) url += `&departmentId=${departmentFilter}`;

            const res = await authenticatedFetch(url);
            const data = await res.json();
            if (data.success) {
                const activeMap = new Map<string, ShiftAssignmentHistory[]>();
                const pushUnique = (key: string, assignment: ShiftAssignmentHistory) => {
                    if (!key) return;
                    const existing = activeMap.get(key) || [];
                    if (!existing.some(item => String(item.pr_shift_assignment_id) === String(assignment.pr_shift_assignment_id))) {
                        activeMap.set(key, [...existing, assignment]);
                    }
                };

                (data.data as ShiftAssignmentHistory[]).forEach((assignment) => {
                    if (!assignment.is_completed && assignment.pr_is_active) {
                        pushUnique(String(assignment.pr_employee_id), assignment);
                        if (assignment.pr_business_id !== undefined && assignment.pr_business_id !== null) {
                            pushUnique(String(assignment.pr_business_id), assignment);
                        }
                    }
                });
                setEmployeeActiveAssignments(activeMap);
            }
        } catch (error) {
            console.error("Error fetching assignment history:", error);
        }
    }, [selectedCompany, departmentFilter]);

    useEffect(() => {
        const fetchInitialData = async () => {
            try {
                setLoading(true);
                const [shiftsRes, companyRes] = await Promise.all([
                    authenticatedFetch("/api/shift?active=1"),
                    authenticatedFetch("/api/company"),
                ]);
                const [shiftsData, companyData] = await Promise.all([
                    shiftsRes.json(),
                    companyRes.json(),
                ]);

                if (shiftsData.success) {
                    setShifts(shiftsData.data || []);
                }

                if (companyData.success) {
                    const companyList: Company[] = companyData.data || [];
                    setCompanies(companyList);
                    if (companyList.length > 0) {
                        const firstCompanyId = String(companyList[0].pr_company_id);
                        setSelectedCompany(prev => prev || firstCompanyId);
                        fetchDepartments(firstCompanyId);
                    }
                }
            } catch (error) {
                console.error("Error fetching data:", error);
                showMessage("Error loading data", "error");
            } finally {
                setLoading(false);
            }
        };

        fetchInitialData();
    }, [fetchDepartments, showMessage]);

    useEffect(() => {
        if (selectedCompany) {
            fetchAssignmentHistory();
            fetchEmployees(selectedCompany, departmentFilter);
        }
    }, [selectedCompany, departmentFilter, fetchAssignmentHistory, fetchEmployees]);

    const getActiveAssignmentInfo = useCallback((emp: Employee): ShiftAssignmentHistory[] => {
        const byPk = employeeActiveAssignments.get(String(emp.pr_employee_id));
        if (byPk && byPk.length > 0) return byPk;
        if (emp.pr_business_id !== undefined && emp.pr_business_id !== null) {
            return employeeActiveAssignments.get(String(emp.pr_business_id)) || [];
        }
        return [];
    }, [employeeActiveAssignments]);

    const handleEmployeeToggle = (employeeId: string) => {
        setSelectedEmployees(prev => {
            const newSet = new Set(prev);
            if (newSet.has(employeeId)) {
                newSet.delete(employeeId);
            } else {
                newSet.add(employeeId);
            }
            return newSet;
        });
    };

    const handleRemoveEmployee = (employeeId: string) => {
        setSelectedEmployees(prev => {
            const newSet = new Set(prev);
            newSet.delete(employeeId);
            return newSet;
        });
    };

    useEffect(() => {
        if (!confirmModal) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                if (!saving) setConfirmModal(null);
            }
        };
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [confirmModal, saving]);

    const executeSave = async (employeeIdsToAssign: string[]) => {
        try {
            setSaving(true);
            const res = await authenticatedFetch("/api/shift-assignment", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    pr_company_id: selectedCompany,
                    pr_shift_id: selectedShift,
                    pr_from_date: fromDate,
                    pr_to_date: toDate,
                    employee_ids: employeeIdsToAssign,
                    pr_is_temporary: isTemporary,
                    pr_created_by: "SYSTEM",
                }),
            });

            const data = await res.json();

            if (data.success) {
                const { successful, failed, details } = data.data as {
                    successful: number;
                    failed: number;
                    details: SaveDetailItem[];
                };

                if (failed > 0) {
                    const failedEmployees = details
                        .filter((d) => !d.success)
                        .map((d) => {
                            const emp = employees.find(e => String(e.pr_employee_id) === String(d.employeeId));
                            return `${emp?.pr_business_id || emp?.pr_employee_id || d.employeeId} (${d.error})`;
                        })
                        .join(", ");

                    showMessage(`${successful} employee(s) assigned, but ${failed} failed: ${failedEmployees}`, "error");
                } else {
                    const shiftName = confirmModal?.shiftLabel || "Shift";
                    showMessage(
                        `${shiftName} assigned to ${successful} employee${successful === 1 ? "" : "s"} (${formatReadableDate(fromDate)} – ${formatReadableDate(toDate)}).`,
                        "success"
                    );
                }

                // Reset assignment fields & filters back to normal view while keeping active company bound
                setConfirmModal(null);
                setFromDate("");
                setToDate("");
                setSelectedShift("");
                setIsTemporary(false);
                setSelectedEmployees(new Set());
                setSearchTerm("");
                setDepartmentFilter("");
                setStatusFilter("all");

                fetchAssignmentHistory();
                setTimeout(() => focusOnPrimary(), 100);
            } else {
                showMessage(data.message || "Error creating assignments", "error");
            }
        } catch (error) {
            console.error("Error saving assignments:", error);
            showMessage("Error saving assignments", "error");
        } finally {
            setSaving(false);
        }
    };

    const handleSave = () => {
        if (!selectedCompany) {
            showMessage("Please select a company", "error");
            return;
        }
        if (!fromDate) {
            showMessage("From Date is required", "error");
            return;
        }
        if (!toDate) {
            showMessage("To Date is required", "error");
            return;
        }
        if (!selectedShift) {
            showMessage("Please select a shift", "error");
            return;
        }
        if (selectedEmployees.size === 0) {
            showMessage("Please select at least one employee", "error");
            return;
        }
        if (new Date(fromDate) > new Date(toDate)) {
            showMessage("From Date must be less than or equal to To Date", "error");
            return;
        }

        const chosenShift = filteredShifts.find(s => String(s.pr_shift_id) === String(selectedShift));
        const chosenTiming = shiftTimingById.get(String(selectedShift));
        const shiftLabel = chosenShift
            ? `${chosenShift.pr_shift_name}${chosenTiming ? ` (${chosenTiming})` : ""}`
            : "Selected Shift";

        const overwriteList: ConfirmModalState["overwriteList"] = [];
        const freshList: ConfirmModalState["freshList"] = [];

        selectedEmployeesList.forEach(emp => {
            const empKey = String(emp.pr_employee_id);
            const empName = `${getEmployeeDisplayName(emp)} (#${emp.pr_business_id || emp.pr_employee_id})`;
            const activeList = getActiveAssignmentInfo(emp);
            const overlapping = activeList.filter(a => a.pr_from_date <= toDate && a.pr_to_date >= fromDate);

            if (overlapping.length > 0) {
                overwriteList.push({ empKey, empName, existingShifts: overlapping });
            } else {
                freshList.push({ empKey, empName });
            }
        });

        setConfirmModal({ shiftLabel, overwriteList, freshList });
    };

    const shiftTimingById = useMemo(() => {
        const map = new Map<string, string>();
        shifts.forEach(shift => {
            const start = formatShortTime(shift.pr_start_time);
            const end = formatShortTime(shift.pr_end_time);
            if (start && end) {
                map.set(String(shift.pr_shift_id), `${start} – ${end}`);
            }
        });
        return map;
    }, [shifts]);

    const filteredEmployees = useMemo(() => {
        return employees.filter(emp => {
            const matchesCompany = !selectedCompany || String(emp.pr_company_id) === selectedCompany;
            if (!matchesCompany) return false;
            const matchesDepartment = departmentFilter === "" || String(emp.pr_department_id) === departmentFilter;
            if (!matchesDepartment) return false;

            const activeList = getActiveAssignmentInfo(emp);
            if (statusFilter === "assigned" && activeList.length === 0) return false;
            if (statusFilter === "unassigned" && activeList.length > 0) return false;

            return matchesEmployeeFilter(emp, searchTerm);
        });
    }, [employees, selectedCompany, searchTerm, departmentFilter, statusFilter, getActiveAssignmentInfo]);

    const selectedEmployeesList = useMemo(() =>
        employees.filter(emp => selectedEmployees.has(String(emp.pr_employee_id))),
        [employees, selectedEmployees]
    );

    const filteredShifts = useMemo(() => {
        if (!selectedCompany) return shifts;
        const selectedCompanyStr = String(selectedCompany).trim();
        const selectedCompanyNum = parseInt(selectedCompanyStr, 10);
        return shifts.filter(shift => {
            const shiftCompanyId = String(shift.pr_company_id || "").trim();
            if (!shiftCompanyId) return true;
            if (shiftCompanyId === selectedCompanyStr) return true;
            const shiftCompanyIdNum = parseInt(shiftCompanyId, 10);
            return !isNaN(shiftCompanyIdNum) && !isNaN(selectedCompanyNum) && shiftCompanyIdNum === selectedCompanyNum;
        });
    }, [shifts, selectedCompany]);

    const allFilteredSelected = useMemo(() => {
        return filteredEmployees.length > 0 && filteredEmployees.every(emp => selectedEmployees.has(String(emp.pr_employee_id)));
    }, [filteredEmployees, selectedEmployees]);

    const overlapNotice = useMemo(() => {
        if (selectedEmployeesList.length === 0) return null;

        const hasDateRange = Boolean(fromDate && toDate && fromDate <= toDate);
        let activeCount = 0;
        let overlapCount = 0;

        selectedEmployeesList.forEach(emp => {
            const activeList = getActiveAssignmentInfo(emp);
            if (activeList.length > 0) {
                activeCount++;
                if (hasDateRange) {
                    const overlaps = activeList.some(a => a.pr_from_date <= toDate && a.pr_to_date >= fromDate);
                    if (overlaps) overlapCount++;
                }
            }
        });

        if (hasDateRange && overlapCount > 0) {
            return `${overlapCount} selected employee${overlapCount === 1 ? "" : "s"} already ${overlapCount === 1 ? "has" : "have"} an active shift overlapping these dates — saving will replace it.`;
        }
        if (!hasDateRange && activeCount > 0) {
            return `${activeCount} selected employee${activeCount === 1 ? "" : "s"} currently ${activeCount === 1 ? "has" : "have"} an active shift assignment. Any overlapping dates will be replaced on save.`;
        }
        return null;
    }, [selectedEmployeesList, fromDate, toDate, getActiveAssignmentInfo]);

    const isDateOrderInvalid = Boolean(fromDate && toDate && new Date(fromDate) > new Date(toDate));
    const canSubmit = Boolean(
        !saving &&
        selectedCompany &&
        selectedEmployees.size > 0 &&
        selectedShift &&
        fromDate &&
        toDate &&
        !isDateOrderInvalid
    );

    const primaryButtonLabel = useMemo(() => {
        if (saving) return "Assigning Shift...";
        if (selectedEmployees.size === 0) return "Select at least 1 employee";
        if (!selectedShift) return "Select a shift to continue";
        if (!fromDate || !toDate) return "Choose From & To dates";
        if (isDateOrderInvalid) return "From Date must be before To Date";
        return `Assign Shift to ${selectedEmployees.size} Employee${selectedEmployees.size === 1 ? "" : "s"}`;
    }, [saving, selectedEmployees.size, selectedShift, fromDate, toDate, isDateOrderInvalid]);

    if (!hasPermission("SHIFT_ASSIGNMENT", "view")) {
        return (
            <div className="min-h-screen bg-white p-4 md:p-8 flex items-center justify-center">
                <div className="max-w-md w-full text-center">
                    <div className="bg-red-50 p-8 rounded-3xl border border-red-100 shadow-sm">
                        <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
                            <svg className="w-8 h-8 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
                            </svg>
                        </div>
                        <h2 className="text-2xl font-bold text-gray-900 mb-2">Access Denied</h2>
                        <p className="text-gray-600">You don&apos;t have permission to view Shift Assignment.</p>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="p-4 sm:p-5 bg-gray-50 min-h-screen">
            <div className="w-full space-y-4">
                {/* Header */}
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-gray-200">
                    <div>
                        <h1 className="text-xl sm:text-2xl font-bold text-gray-900 tracking-tight">Shift Assignment</h1>
                        <p className="text-xs text-gray-500 mt-0.5">
                            Step 1: Select employees on the left &rarr; Step 2: Choose shift &amp; dates on the right to assign
                        </p>
                    </div>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => router.push("/import?module=shift")}
                            className="px-3.5 py-2 border border-gray-300 bg-white text-gray-700 rounded-lg hover:bg-gray-50 text-xs font-semibold transition-colors whitespace-nowrap shadow-2xs cursor-pointer"
                        >
                            Manage Shifts
                        </button>
                        <button
                            type="button"
                            onClick={() => router.push("/shift-assignment/history")}
                            className="px-3.5 py-2 border border-gray-300 bg-white text-gray-700 rounded-lg hover:bg-gray-50 text-xs font-semibold transition-colors whitespace-nowrap shadow-2xs cursor-pointer"
                        >
                            View History
                        </button>
                    </div>
                </div>

                {/* Inline Status Banner */}
                {showPopup && message && (
                    <div
                        role="status"
                        className={`rounded-xl border px-4 py-3 flex items-center justify-between gap-3 shadow-2xs ${
                            messageType === "error"
                                ? "bg-red-50 border-red-200 text-red-900"
                                : messageType === "success"
                                    ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                                    : "bg-blue-50 border-blue-200 text-blue-900"
                        }`}
                    >
                        <div className="flex items-center gap-2.5 min-w-0">
                            <span
                                className={`w-6 h-6 rounded-full flex items-center justify-center flex-shrink-0 ${
                                    messageType === "error"
                                        ? "bg-red-100 text-red-600"
                                        : messageType === "success"
                                            ? "bg-emerald-100 text-emerald-600"
                                            : "bg-blue-100 text-blue-600"
                                }`}
                            >
                                {messageType === "error" ? (
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" />
                                    </svg>
                                ) : messageType === "success" ? (
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                                    </svg>
                                ) : (
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M13 16h-1v-4h-1m1-4h.01M12 2a10 10 0 100 20 10 10 0 000-20z" />
                                    </svg>
                                )}
                            </span>
                            <div className="text-xs sm:text-sm font-medium truncate sm:whitespace-normal">
                                <span className="font-bold mr-1.5">
                                    {messageType === "error" ? "Error:" : messageType === "success" ? "Shift Assigned:" : "Notice:"}
                                </span>
                                {message}
                            </div>
                        </div>
                        <button
                            type="button"
                            aria-label="Dismiss message"
                            onClick={() => setShowPopup(false)}
                            className="text-gray-500 hover:text-gray-800 p-1 rounded cursor-pointer flex-shrink-0"
                        >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                            </svg>
                        </button>
                    </div>
                )}

                {/* Main 2-Column Natural Left-to-Right Flow */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                    {/* STEP 1 (LEFT PANEL) - Select Employees */}
                    <div className="lg:col-span-7 xl:col-span-8 bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
                        <div className="p-4 border-b border-gray-200 bg-gray-50/70 space-y-3">
                            <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                    <span className="w-6 h-6 rounded-full bg-blue-600 text-white text-xs font-bold flex items-center justify-center flex-shrink-0">
                                        1
                                    </span>
                                    <h2 className="text-base font-bold text-gray-900">Select Employees</h2>
                                </div>
                                <span className="text-xs font-semibold text-gray-500">
                                    {filteredEmployees.length} employee{filteredEmployees.length === 1 ? "" : "s"}
                                </span>
                            </div>

                            {/* Compact Single-Row Filter Bar */}
                            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                                <div className="sm:col-span-6 relative">
                                    <input
                                        type="text"
                                        placeholder="Search by ID, name, or designation..."
                                        value={searchTerm}
                                        onChange={(e) => setSearchTerm(e.target.value)}
                                        className="w-full px-3 py-2 border border-gray-300 bg-white rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 text-xs sm:text-sm"
                                    />
                                </div>
                                <div className="sm:col-span-3">
                                    <select
                                        aria-label="Filter by Department"
                                        value={departmentFilter}
                                        onChange={(e) => {
                                            setDepartmentFilter(e.target.value);
                                            setSelectedEmployees(new Set());
                                        }}
                                        disabled={!selectedCompany}
                                        className="w-full px-2.5 py-2 border border-gray-300 bg-white rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 text-xs font-medium text-gray-800 disabled:bg-gray-100 cursor-pointer"
                                    >
                                        <option value="">All Departments</option>
                                        {departments.map(dept => (
                                            <option key={dept.pr_department_id} value={String(dept.pr_department_id)}>
                                                {dept.pr_department_name}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                                <div className="sm:col-span-3">
                                    <select
                                        aria-label="Filter by Assignment Status"
                                        value={statusFilter}
                                        onChange={(e) => setStatusFilter(e.target.value as AssignmentStatusFilter)}
                                        className="w-full px-2.5 py-2 border border-gray-300 bg-white rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 text-xs font-medium text-gray-800 cursor-pointer"
                                    >
                                        <option value="all">All Status</option>
                                        <option value="assigned">Has Active Shift</option>
                                        <option value="unassigned">Not Assigned</option>
                                    </select>
                                </div>
                            </div>
                        </div>

                        <div className="overflow-auto" style={{ maxHeight: "560px" }}>
                            {loading ? (
                                <div className="p-12 text-center text-gray-500">
                                    <div className="inline-block h-8 w-8 animate-spin rounded-full border-4 border-blue-600 border-t-transparent"></div>
                                    <p className="mt-2 font-medium text-sm">Loading employees...</p>
                                </div>
                            ) : companies.length === 0 ? (
                                <div className="p-12 text-center text-gray-500 bg-gray-50">
                                    <p className="text-sm">No company found. Please create a company first.</p>
                                    <button
                                        type="button"
                                        onClick={() => router.push("/company/create")}
                                        className="mt-4 text-blue-600 font-semibold hover:text-blue-800 text-sm"
                                    >
                                        Go to Create Company
                                    </button>
                                </div>
                            ) : !selectedCompany ? (
                                <div className="p-8 text-center text-gray-500 text-sm">
                                    Loading company employees...
                                </div>
                            ) : filteredEmployees.length === 0 ? (
                                <div className="p-12 text-center text-gray-500 text-sm">
                                    No employees match the current filters.
                                </div>
                            ) : (
                                <table className="w-full text-left border-collapse text-xs sm:text-sm">
                                    <thead className="bg-gray-50 sticky top-0 z-10 border-b border-gray-200 text-gray-600 text-xs uppercase">
                                        <tr>
                                            <th className="px-3.5 py-2.5 text-center w-11">
                                                <input
                                                    type="checkbox"
                                                    aria-label="Select all visible employees"
                                                    checked={allFilteredSelected}
                                                    onChange={(e) => {
                                                        const checked = e.target.checked;
                                                        setSelectedEmployees(prev => {
                                                            const next = new Set(prev);
                                                            filteredEmployees.forEach(emp => {
                                                                const key = String(emp.pr_employee_id);
                                                                if (checked) next.add(key);
                                                                else next.delete(key);
                                                            });
                                                            return next;
                                                        });
                                                    }}
                                                    className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500 cursor-pointer"
                                                />
                                            </th>
                                            <th className="px-3.5 py-2.5 font-semibold">Employee</th>
                                            <th className="px-3.5 py-2.5 font-semibold">Department</th>
                                            <th className="px-3.5 py-2.5 font-semibold">Current Shift</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-200">
                                        {filteredEmployees.map(emp => {
                                            const empKey = String(emp.pr_employee_id);
                                            const isChecked = selectedEmployees.has(empKey);
                                            const activeList = getActiveAssignmentInfo(emp);
                                            const primaryAssign = activeList[0];
                                            const shiftTiming = primaryAssign
                                                ? shiftTimingById.get(String(primaryAssign.pr_shift_id))
                                                : undefined;

                                            return (
                                                <tr
                                                    key={empKey}
                                                    onClick={() => handleEmployeeToggle(empKey)}
                                                    className={`cursor-pointer transition-colors ${
                                                        isChecked ? "bg-blue-50/70 hover:bg-blue-50" : "hover:bg-gray-50"
                                                    }`}
                                                >
                                                    <td
                                                        className="px-3.5 py-2.5 text-center"
                                                        onClick={(e) => e.stopPropagation()}
                                                    >
                                                        <input
                                                            type="checkbox"
                                                            checked={isChecked}
                                                            onChange={() => handleEmployeeToggle(empKey)}
                                                            className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500 cursor-pointer"
                                                        />
                                                    </td>
                                                    <td className="px-3.5 py-2.5">
                                                        <div className="font-semibold text-gray-900">
                                                            {getEmployeeDisplayName(emp)}{" "}
                                                            <span className="text-xs font-medium text-gray-500">
                                                                #{emp.pr_business_id || emp.pr_employee_id}
                                                            </span>
                                                        </div>
                                                        {emp.pr_designation_name && (
                                                            <div className="text-xs text-gray-500">
                                                                {emp.pr_designation_name}
                                                            </div>
                                                        )}
                                                    </td>
                                                    <td className="px-3.5 py-2.5 text-xs sm:text-sm text-gray-700">
                                                        {emp.pr_department_name || "-"}
                                                    </td>
                                                    <td className="px-3.5 py-2.5">
                                                        {primaryAssign ? (
                                                            <div className="space-y-0.5">
                                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                                                                    {primaryAssign.pr_shift_name}
                                                                    {shiftTiming ? ` (${shiftTiming})` : ""}
                                                                </span>
                                                                <div className="text-xs text-gray-500">
                                                                    {formatReadableDate(primaryAssign.pr_from_date)} &ndash; {formatReadableDate(primaryAssign.pr_to_date)}
                                                                    {activeList.length > 1 ? ` (+${activeList.length - 1} more)` : ""}
                                                                </div>
                                                            </div>
                                                        ) : (
                                                            <span className="text-xs text-gray-400 font-medium">Not Assigned</span>
                                                        )}
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            )}
                        </div>
                    </div>

                    {/* STEP 2 (RIGHT PANEL) - Assign Shift & Schedule */}
                    <div className="lg:col-span-5 xl:col-span-4 bg-white rounded-xl shadow-sm border border-gray-200 p-4 sm:p-5 space-y-4 lg:sticky lg:top-4">
                        <div className="flex items-center justify-between gap-2 pb-3 border-b border-gray-200">
                            <div className="flex items-center gap-2">
                                <span className="w-6 h-6 rounded-full bg-blue-600 text-white text-xs font-bold flex items-center justify-center flex-shrink-0">
                                    2
                                </span>
                                <h2 className="text-base font-bold text-gray-900">Assign Shift &amp; Schedule</h2>
                            </div>
                            {selectedEmployees.size > 0 && (
                                <button
                                    type="button"
                                    onClick={() => setSelectedEmployees(new Set())}
                                    className="text-xs font-semibold text-red-600 hover:text-red-700 hover:underline cursor-pointer"
                                >
                                    Clear all
                                </button>
                            )}
                        </div>

                        {/* Selected Employees Chips */}
                        <div className="space-y-1.5">
                            <div className="flex items-center justify-between text-xs">
                                <span className="font-semibold text-gray-700">Selected Employees</span>
                                <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 font-bold">
                                    {selectedEmployees.size} selected
                                </span>
                            </div>
                            <div className="min-h-[52px] max-h-[128px] overflow-y-auto p-2.5 rounded-lg border border-dashed border-gray-300 bg-gray-50 flex flex-wrap gap-1.5 items-center">
                                {selectedEmployeesList.length === 0 ? (
                                    <span className="text-xs text-gray-400">
                                        Click any employee row on the left to add
                                    </span>
                                ) : (
                                    selectedEmployeesList.map(emp => {
                                        const empKey = String(emp.pr_employee_id);
                                        return (
                                            <span
                                                key={empKey}
                                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white border border-gray-200 shadow-2xs text-xs font-medium text-gray-800"
                                            >
                                                <span>{getEmployeeDisplayName(emp)}</span>
                                                <button
                                                    type="button"
                                                    onClick={() => handleRemoveEmployee(empKey)}
                                                    className="text-gray-400 hover:text-red-600 font-bold leading-none cursor-pointer"
                                                    title="Remove employee"
                                                >
                                                    &times;
                                                </button>
                                            </span>
                                        );
                                    })
                                )}
                            </div>
                        </div>

                        {/* Shift Picker */}
                        <div className="space-y-1.5">
                            <label htmlFor="shift-select" className="block text-xs font-semibold text-gray-700">
                                Shift <span className="text-red-500">*</span>
                            </label>
                            <select
                                id="shift-select"
                                value={selectedShift}
                                onChange={(e) => setSelectedShift(e.target.value)}
                                disabled={!selectedCompany}
                                className="w-full px-3 py-2 text-xs sm:text-sm font-medium border border-gray-300 rounded-lg bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 disabled:bg-gray-100 cursor-pointer"
                            >
                                <option value="">{selectedCompany ? "Choose a shift..." : "Loading shifts..."}</option>
                                {filteredShifts.map(shift => {
                                    const start = formatShortTime(shift.pr_start_time);
                                    const end = formatShortTime(shift.pr_end_time);
                                    const timingLabel = start && end ? ` (${start} – ${end})` : "";
                                    return (
                                        <option key={shift.pr_shift_id} value={String(shift.pr_shift_id)}>
                                            {shift.pr_shift_name}{timingLabel}
                                        </option>
                                    );
                                })}
                            </select>
                        </div>

                        {/* Date Inputs */}
                        <div className="space-y-2">
                            <span className="block text-xs font-semibold text-gray-700">
                                Date Range <span className="text-red-500">*</span>
                            </span>

                            <div className="grid grid-cols-2 gap-2.5">
                                <div>
                                    <label htmlFor="from-date" className="block text-xs text-gray-500 mb-1">
                                        From Date
                                    </label>
                                    <input
                                        id="from-date"
                                        type="date"
                                        min="1900-01-01"
                                        max="9999-12-31"
                                        value={fromDate}
                                        onChange={(e) => setFromDate(e.target.value)}
                                        className="w-full px-2.5 py-2 text-xs sm:text-sm border border-gray-300 rounded-lg bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                                    />
                                </div>
                                <div>
                                    <label htmlFor="to-date" className="block text-xs text-gray-500 mb-1">
                                        To Date
                                    </label>
                                    <input
                                        id="to-date"
                                        type="date"
                                        min="1900-01-01"
                                        max="9999-12-31"
                                        value={toDate}
                                        onChange={(e) => setToDate(e.target.value)}
                                        className="w-full px-2.5 py-2 text-xs sm:text-sm border border-gray-300 rounded-lg bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                                    />
                                </div>
                            </div>
                        </div>

                        {/* Temporary Toggle */}
                        <label
                            htmlFor="isTemporary"
                            className="flex items-start gap-2.5 p-3 rounded-lg border border-gray-200 bg-gray-50 hover:bg-gray-100/70 transition-colors cursor-pointer"
                        >
                            <input
                                type="checkbox"
                                id="isTemporary"
                                checked={isTemporary}
                                onChange={(e) => setIsTemporary(e.target.checked)}
                                className="mt-0.5 w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                            />
                            <div>
                                <div className="text-xs font-semibold text-gray-800">Temporary Assignment</div>
                                <div className="text-xs text-gray-500">
                                    Mark as short-term rotation or cover shift in history
                                </div>
                            </div>
                        </label>

                        {/* Overlap Notice */}
                        {overlapNotice && (
                            <div className="p-3 rounded-lg border border-amber-300 bg-amber-50 text-xs space-y-0.5">
                                <div className="font-bold text-amber-800">Active Shift Notice</div>
                                <div className="text-amber-900">{overlapNotice}</div>
                            </div>
                        )}

                        {/* Primary Save CTA */}
                        {hasPermission("SHIFT_ASSIGNMENT", "create") ? (
                            <button
                                type="button"
                                onClick={handleSave}
                                disabled={!canSubmit}
                                className="primary-action w-full py-2.5 px-4 bg-blue-600 text-white rounded-lg hover:bg-blue-700 text-xs sm:text-sm font-semibold transition-colors disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer shadow-xs"
                            >
                                {primaryButtonLabel}
                            </button>
                        ) : (
                            <div className="w-full py-2.5 px-4 bg-gray-100 text-gray-600 rounded-lg text-xs sm:text-sm font-medium border border-gray-200 text-center">
                                READ ONLY
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* Confirmation Modal before assigning / overwriting shifts */}
            {confirmModal && (
                <div
                    className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/50 backdrop-blur-xs p-4"
                    onClick={() => {
                        if (!saving) setConfirmModal(null);
                    }}
                >
                    <div
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="shift-confirm-title"
                        className={`bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden border ${
                            confirmModal.overwriteList.length > 0 ? "border-amber-200" : "border-blue-200"
                        }`}
                        onClick={(e) => e.stopPropagation()}
                    >
                        {/* Modal Header */}
                        <div
                            className={`px-5 py-4 border-b flex items-center gap-3 ${
                                confirmModal.overwriteList.length > 0
                                    ? "bg-amber-50 border-amber-200"
                                    : "bg-blue-50 border-blue-200"
                            }`}
                        >
                            <div
                                className={`w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0 ${
                                    confirmModal.overwriteList.length > 0
                                        ? "bg-amber-100 text-amber-700 border border-amber-300"
                                        : "bg-blue-100 text-blue-700 border border-blue-300"
                                }`}
                            >
                                {confirmModal.overwriteList.length > 0 ? (
                                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
                                    </svg>
                                ) : (
                                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8.228 9c.549-1.165 2.03-2 3.772-2 2.21 0 4 1.343 4 3 0 1.4-1.278 2.575-3.006 2.907-.542.104-.994.54-.994 1.093m0 3h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                                    </svg>
                                )}
                            </div>
                            <div>
                                <h3 id="shift-confirm-title" className="text-base font-bold text-gray-900">
                                    {confirmModal.overwriteList.length > 0
                                        ? "Overwrite Existing Shift?"
                                        : "Confirm Shift Assignment"}
                                </h3>
                                <p className="text-xs text-gray-600 mt-0.5">
                                    {confirmModal.overwriteList.length > 0
                                        ? "An active shift is already assigned for overlapping dates."
                                        : "Please confirm before saving this shift assignment."}
                                </p>
                            </div>
                        </div>

                        {/* Modal Body */}
                        <div className="p-5 space-y-3.5 text-xs sm:text-sm text-gray-700">
                            <p className="font-medium text-gray-800">
                                {confirmModal.overwriteList.length > 0
                                    ? `Do you want to overwrite the existing shift assignment${confirmModal.overwriteList.length > 1 ? "s" : ""} and assign the new shift?`
                                    : `Are you sure you want to assign this shift to the selected employee${confirmModal.freshList.length > 1 ? "s" : ""}?`}
                            </p>

                            {/* Assignment Summary */}
                            <div className="p-3 rounded-lg bg-gray-50 border border-gray-200 space-y-1 text-xs">
                                <div className="flex justify-between gap-2">
                                    <span className="text-gray-500 font-medium">New Shift:</span>
                                    <span className="font-bold text-gray-900 text-right">{confirmModal.shiftLabel}</span>
                                </div>
                                <div className="flex justify-between gap-2">
                                    <span className="text-gray-500 font-medium">Date Range:</span>
                                    <span className="font-semibold text-gray-800 text-right">
                                        {formatReadableDate(fromDate)} &ndash; {formatReadableDate(toDate)}
                                    </span>
                                </div>
                                {isTemporary && (
                                    <div className="flex justify-between gap-2">
                                        <span className="text-gray-500 font-medium">Type:</span>
                                        <span className="font-semibold text-blue-700">Temporary Assignment</span>
                                    </div>
                                )}
                            </div>

                            {/* Overwrite Employee List */}
                            {confirmModal.overwriteList.length > 0 && (
                                <div className="space-y-1.5">
                                    <div className="text-xs font-bold text-amber-800 uppercase tracking-wide">
                                        Will Overwrite ({confirmModal.overwriteList.length})
                                    </div>
                                    <div className="max-h-36 overflow-y-auto divide-y divide-amber-100 rounded-lg border border-amber-200 bg-amber-50/50">
                                        {confirmModal.overwriteList.map(item => (
                                            <div key={item.empKey} className="px-3 py-2 text-xs">
                                                <div className="font-semibold text-gray-900">{item.empName}</div>
                                                {item.existingShifts.map(ex => (
                                                    <div key={String(ex.pr_shift_assignment_id)} className="text-amber-900">
                                                        Current: {ex.pr_shift_name} ({formatReadableDate(ex.pr_from_date)} &ndash; {formatReadableDate(ex.pr_to_date)})
                                                    </div>
                                                ))}
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}

                            {/* Fresh Assignment List */}
                            {confirmModal.freshList.length > 0 && (
                                <div className="space-y-1.5">
                                    <div className="text-xs font-bold text-gray-600 uppercase tracking-wide">
                                        {confirmModal.overwriteList.length > 0
                                            ? `New Assignment (${confirmModal.freshList.length})`
                                            : `Selected Employees (${confirmModal.freshList.length})`}
                                    </div>
                                    <div className="max-h-28 overflow-y-auto p-2.5 rounded-lg border border-gray-200 bg-gray-50 flex flex-wrap gap-1.5">
                                        {confirmModal.freshList.map(item => (
                                            <span
                                                key={item.empKey}
                                                className="px-2 py-0.5 rounded bg-white border border-gray-200 text-xs font-medium text-gray-800"
                                            >
                                                {item.empName}
                                            </span>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Modal Footer */}
                        <div className="px-5 py-3.5 bg-gray-50 border-t border-gray-200 flex flex-wrap items-center justify-end gap-2">
                            <button
                                type="button"
                                data-enter-skip="true"
                                disabled={saving}
                                onClick={() => setConfirmModal(null)}
                                className="px-4 py-2 rounded-lg border border-gray-300 bg-white text-gray-700 text-xs font-semibold hover:bg-gray-100 transition-colors disabled:opacity-50 cursor-pointer"
                            >
                                Cancel
                            </button>
                            {confirmModal.overwriteList.length > 0 && confirmModal.freshList.length > 0 && (
                                <button
                                    type="button"
                                    data-enter-skip="true"
                                    disabled={saving}
                                    onClick={() => executeSave(confirmModal.freshList.map(f => f.empKey))}
                                    className="px-3.5 py-2 rounded-lg border border-blue-300 bg-blue-50 text-blue-700 text-xs font-semibold hover:bg-blue-100 transition-colors disabled:opacity-50 cursor-pointer"
                                >
                                    {saving ? "Saving..." : `Skip Overwrite & Assign ${confirmModal.freshList.length} New`}
                                </button>
                            )}
                            <button
                                type="button"
                                autoFocus
                                disabled={saving}
                                onClick={() => executeSave(Array.from(selectedEmployees))}
                                className={`primary-action px-4 py-2 rounded-lg text-white text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer ${
                                    confirmModal.overwriteList.length > 0
                                        ? "bg-amber-600 hover:bg-amber-700"
                                        : "bg-blue-600 hover:bg-blue-700"
                                }`}
                            >
                                {saving
                                    ? "Assigning..."
                                    : confirmModal.overwriteList.length > 0
                                        ? "Yes, Overwrite & Assign"
                                        : "Yes, Assign"}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <InputFocusFix />
        </div>
    );
}
