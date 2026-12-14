"use client";

import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { usePermissions } from "@/lib/auth/PermissionsContext";
import InputFocusFix from "@/components/InputFocusFix";
import { focusOnPrimary } from "@/lib/utils/fixInputFocus";
import { useEscapeHandler } from "@/lib/hooks/useEscapeHandler";
import { authenticatedFetch } from "@/app/utils/authHelper";
import { clearApiCache } from "@/lib/apiCache";
import { MultiCheckboxDropdown } from "@/components/MultiCheckboxDropdown";
import { WEEKDAYS, parseShortDays, serializeShortDays, formatShortDaysLabel } from "@/lib/shift-days";

function getStoredCompanyId(): string {
    if (typeof window === 'undefined') return '';
    try {
        const direct = localStorage.getItem('selected_company_id');
        if (direct && direct.trim()) return direct.trim();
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
    } catch { }
    return '';
}

export interface Shift {
    pr_shift_id: string;
    pr_company_id?: string;
    pr_shift_code?: string | null;
    pr_shift_name: string;
    pr_start_time: string;
    pr_end_time: string;
    pr_grace_in_minutes: number;
    pr_grace_out_minutes: number;
    pr_break_minutes: number;
    pr_is_night_shift: boolean | number;
    pr_is_active: boolean | number;
    pr_is_saturday_short_day?: boolean | number;
    pr_short_days?: string | null;
    pr_saturday_start_time?: string;
    pr_saturday_end_time?: string;
    pr_saturday_break_minutes?: number;
    pr_saturday_grace_in_minutes?: number | null;
    pr_saturday_grace_out_minutes?: number | null;
    pr_saturday_full_day_hours?: number;
}

interface Company {
    pr_company_id: string | number;
    pr_company_name: string;
}

export interface ShiftMasterViewProps {
    companyIdOverride?: string;
    embedded?: boolean;
    refreshTrigger?: number;
    onOpenImport?: () => void;
}

const formatShiftTime = (timeStr: string | null | undefined): string => {
    if (!timeStr || timeStr === "-") return "-";
    const clean = timeStr.trim();
    if (clean.includes("AM") || clean.includes("PM")) return clean;
    const timePart = clean.includes(" ") ? clean.split(" ")[1] : clean;
    const parts = timePart.split(":");
    if (parts.length < 2) return timeStr;
    let hours = parseInt(parts[0], 10);
    const minutes = parts[1].padStart(2, '0');
    if (isNaN(hours)) return timeStr;
    const ampm = hours >= 12 ? "PM" : "AM";
    hours = hours % 12;
    hours = hours ? hours : 12;
    const strHours = hours < 10 ? `0${hours}` : hours.toString();
    return `${strHours}:${minutes} ${ampm}`;
};

const isNightShift = (startTime: string, endTime: string): boolean => {
    if (!startTime || !endTime) return false;
    return endTime < startTime;
};

export default function ShiftMasterView({
    companyIdOverride,
    embedded = false,
    refreshTrigger = 0
}: ShiftMasterViewProps) {
    const { hasPermission } = usePermissions();

    const [shifts, setShifts] = useState<Shift[]>([]);
    const [companies, setCompanies] = useState<Company[]>([]);
    const [internalCompanyId, setInternalCompanyId] = useState<string>(() => getStoredCompanyId());
    const [loading, setLoading] = useState(true);
    const [message, setMessage] = useState("");
    const [messageType, setMessageType] = useState<"success" | "error" | "info">("info");

    const [isModalOpen, setIsModalOpen] = useState(false);
    const [isEditing, setIsEditing] = useState(false);
    const [deleteModalOpen, setDeleteModalOpen] = useState(false);
    const [idToDelete, setIdToDelete] = useState<string | null>(null);
    const [nameToDelete, setNameToDelete] = useState("");
    const [submitting, setSubmitting] = useState(false);

    const formCodeRef = useRef<HTMLInputElement>(null);

    const handleEscapeClose = useCallback(() => {
        if (deleteModalOpen) {
            setDeleteModalOpen(false);
            setIdToDelete(null);
            setNameToDelete("");
            setTimeout(() => focusOnPrimary(), 100);
        } else if (isModalOpen) {
            setIsModalOpen(false);
            setTimeout(() => focusOnPrimary(), 100);
        }
    }, [deleteModalOpen, isModalOpen]);

    useEscapeHandler(isModalOpen || deleteModalOpen, handleEscapeClose);

    const effectiveCompanyId = useMemo(() => {
        if (companyIdOverride && String(companyIdOverride).trim()) {
            return String(companyIdOverride).trim();
        }
        return internalCompanyId;
    }, [companyIdOverride, internalCompanyId]);

    const getInitialShiftForm = useCallback((companyId = "") => ({
        pr_shift_id: "",
        pr_company_id: companyId,
        pr_shift_code: "",
        pr_shift_name: "",
        pr_start_time: "",
        pr_end_time: "",
        pr_grace_in_minutes: "" as number | string,
        pr_grace_out_minutes: "" as number | string,
        pr_break_minutes: "" as number | string,
        pr_is_night_shift: false,
        pr_is_active: true,
        pr_is_saturday_short_day: false,
        pr_short_days: [6] as number[],
        pr_saturday_start_time: "",
        pr_saturday_end_time: "",
        pr_saturday_break_minutes: "" as number | string,
        pr_saturday_grace_in_minutes: "" as number | string,
        pr_saturday_grace_out_minutes: "" as number | string,
        pr_saturday_full_day_hours: "" as number | string,
    }), []);

    const [formData, setFormData] = useState(getInitialShiftForm(effectiveCompanyId));

    const showMessage = (msg: string, type: "success" | "error" | "info" = "info") => {
        setMessage(msg);
        setMessageType(type);
        setTimeout(() => {
            setMessage("");
        }, type === "error" ? 7000 : 5000);
    };

    const fetchCompanies = useCallback(async () => {
        try {
            const res = await authenticatedFetch("/api/company", { cache: "no-store" });
            const data = await res.json();
            if (data.success) {
                const companyList: Company[] = data.data || [];
                setCompanies(companyList);
                if (companyList.length > 0) {
                    setInternalCompanyId(prev => {
                        const stored = getStoredCompanyId();
                        if (stored && companyList.some(c => String(c.pr_company_id) === stored)) {
                            return stored;
                        }
                        return prev || String(companyList[0].pr_company_id);
                    });
                } else {
                    setLoading(false);
                }
            } else {
                setLoading(false);
            }
        } catch (error) {
            console.error("Error fetching companies:", error);
            setLoading(false);
        }
    }, []);

    const fetchShifts = useCallback(async (compId?: string) => {
        const targetCompanyId = compId !== undefined ? compId : effectiveCompanyId;
        if (!targetCompanyId) {
            setShifts([]);
            setLoading(false);
            return;
        }

        try {
            setLoading(true);
            const res = await authenticatedFetch(`/api/shift?company_id=${targetCompanyId}`, { cache: "no-store" });
            const data = await res.json();
            if (data.success) {
                setShifts(data.data || []);
            } else {
                setShifts([]);
            }
        } catch (error) {
            console.error("Error fetching shifts:", error);
            showMessage("Error loading shifts", "error");
            setShifts([]);
        } finally {
            setLoading(false);
        }
    }, [effectiveCompanyId]);

    useEffect(() => {
        fetchCompanies();

        const handleCompanySwitched = (e: Event) => {
            const customEvent = e as CustomEvent<{ id?: number | string; pr_company_id?: number | string }>;
            const compId = customEvent.detail?.id || customEvent.detail?.pr_company_id;
            if (compId) {
                setInternalCompanyId(String(compId));
            }
        };

        window.addEventListener('company-switched', handleCompanySwitched as EventListener);
        return () => window.removeEventListener('company-switched', handleCompanySwitched as EventListener);
    }, [fetchCompanies]);

    useEffect(() => {
        if (effectiveCompanyId) {
            fetchShifts(effectiveCompanyId);
        }
    }, [effectiveCompanyId, refreshTrigger, fetchShifts]);

    const handleInputChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        const { name, value, type } = e.target;
        const checked = (e.target as HTMLInputElement).checked;

        let val: string | number | boolean = value;
        if (type === "checkbox") {
            val = checked;
        } else if (type === "number") {
            if (value === "") {
                val = "";
            } else if (name.includes('hours')) {
                const parsed = parseFloat(value);
                val = isNaN(parsed) ? value : parsed;
            } else {
                const parsed = parseInt(value, 10);
                val = isNaN(parsed) ? value : parsed;
            }
        }

        setFormData(prev => {
            const updated = {
                ...prev,
                [name]: val
            };

            if (name === "pr_is_saturday_short_day" && checked && (!prev.pr_short_days || prev.pr_short_days.length === 0)) {
                updated.pr_short_days = [6];
            }

            if (name === "pr_start_time" || name === "pr_end_time") {
                const startTime = name === "pr_start_time" ? value : prev.pr_start_time;
                const endTime = name === "pr_end_time" ? value : prev.pr_end_time;
                if (startTime && endTime) {
                    updated.pr_is_night_shift = isNightShift(startTime, endTime);
                }
            }

            return updated;
        });
    };

    const handleToggleShortDay = (dayValue: string, checked: boolean) => {
        const numericDay = Number(dayValue);
        setFormData(prev => {
            const current = Array.isArray(prev.pr_short_days) ? prev.pr_short_days : [];
            const next = checked
                ? [...current, numericDay]
                : current.filter(d => d !== numericDay);
            return {
                ...prev,
                pr_short_days: parseShortDays(next, false),
            };
        });
    };

    const handleAddClick = () => {
        setFormData(getInitialShiftForm(effectiveCompanyId));
        setIsEditing(false);
        setIsModalOpen(true);
        setTimeout(() => formCodeRef.current?.focus(), 50);
    };

    const handleEdit = (shift: Shift) => {
        setFormData({
            pr_shift_id: shift.pr_shift_id,
            pr_company_id: shift.pr_company_id || effectiveCompanyId,
            pr_shift_code: shift.pr_shift_code || "",
            pr_shift_name: shift.pr_shift_name,
            pr_start_time: shift.pr_start_time ? shift.pr_start_time.substring(0, 5) : "",
            pr_end_time: shift.pr_end_time ? shift.pr_end_time.substring(0, 5) : "",
            pr_grace_in_minutes: shift.pr_grace_in_minutes != null ? Number(shift.pr_grace_in_minutes) : "",
            pr_grace_out_minutes: shift.pr_grace_out_minutes != null ? Number(shift.pr_grace_out_minutes) : "",
            pr_break_minutes: shift.pr_break_minutes != null ? Number(shift.pr_break_minutes) : "",
            pr_is_night_shift: !!shift.pr_is_night_shift,
            pr_is_active: !!shift.pr_is_active,
            pr_is_saturday_short_day: !!shift.pr_is_saturday_short_day,
            pr_short_days: parseShortDays(shift.pr_short_days, shift.pr_is_saturday_short_day),
            pr_saturday_start_time: shift.pr_saturday_start_time ? shift.pr_saturday_start_time.substring(0, 5) : "",
            pr_saturday_end_time: shift.pr_saturday_end_time ? shift.pr_saturday_end_time.substring(0, 5) : "",
            pr_saturday_break_minutes: shift.pr_saturday_break_minutes != null ? Number(shift.pr_saturday_break_minutes) : "",
            pr_saturday_grace_in_minutes: shift.pr_saturday_grace_in_minutes != null ? Number(shift.pr_saturday_grace_in_minutes) : "",
            pr_saturday_grace_out_minutes: shift.pr_saturday_grace_out_minutes != null ? Number(shift.pr_saturday_grace_out_minutes) : "",
            pr_saturday_full_day_hours: shift.pr_saturday_full_day_hours != null ? Number(shift.pr_saturday_full_day_hours) : "",
        });
        setIsEditing(true);
        setIsModalOpen(true);
        setMessage("");
        setTimeout(() => formCodeRef.current?.focus(), 50);
    };

    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault();
        const targetCompany = formData.pr_company_id || effectiveCompanyId;
        const missing: string[] = [];
        if (!targetCompany) missing.push("Company");
        if (!String(formData.pr_shift_name || "").trim()) missing.push("Shift Name");
        if (!formData.pr_start_time) missing.push("Start Time");
        if (!formData.pr_end_time) missing.push("End Time");
        if (formData.pr_is_saturday_short_day) {
            if (!formData.pr_short_days || formData.pr_short_days.length === 0) missing.push("Day");
            if (!formData.pr_saturday_start_time) missing.push("Short-Day Start Time");
            if (!formData.pr_saturday_end_time) missing.push("Short-Day End Time");
            if (formData.pr_saturday_full_day_hours === "" || formData.pr_saturday_full_day_hours === null || formData.pr_saturday_full_day_hours === undefined) {
                missing.push("Short-Day Full Day Hours");
            }
        }
        if (missing.length > 0) {
            showMessage(`Please provide the required fields: ${missing.join(", ")}`, "error");
            return;
        }

        if (formData.pr_is_saturday_short_day) {
            const satHours = Number(formData.pr_saturday_full_day_hours);
            if (!Number.isFinite(satHours) || satHours <= 0 || satHours > 24) {
                showMessage("Full Day Hours Req. must be greater than 0 and at most 24.", "error");
                return;
            }
        }

        const isActuallyNightShift = isNightShift(formData.pr_start_time, formData.pr_end_time);
        if (formData.pr_is_night_shift && !isActuallyNightShift) {
            showMessage("Night shift must end on the next day. Please check start and end times.", "error");
            return;
        }

        const finalNightShift = isActuallyNightShift ? true : formData.pr_is_night_shift;

        const payload = {
            ...formData,
            pr_company_id: targetCompany,
            pr_shift_code: String(formData.pr_shift_code || "").trim() || null,
            pr_shift_name: String(formData.pr_shift_name).trim(),
            pr_grace_in_minutes: formData.pr_grace_in_minutes === "" ? null : Number(formData.pr_grace_in_minutes),
            pr_grace_out_minutes: formData.pr_grace_out_minutes === "" ? null : Number(formData.pr_grace_out_minutes),
            pr_break_minutes: formData.pr_break_minutes === "" ? null : Number(formData.pr_break_minutes),
            pr_saturday_start_time: formData.pr_saturday_start_time === "" ? null : formData.pr_saturday_start_time,
            pr_saturday_end_time: formData.pr_saturday_end_time === "" ? null : formData.pr_saturday_end_time,
            pr_saturday_break_minutes: formData.pr_saturday_break_minutes === "" ? null : Number(formData.pr_saturday_break_minutes),
            pr_saturday_grace_in_minutes: formData.pr_saturday_grace_in_minutes === "" ? null : Number(formData.pr_saturday_grace_in_minutes),
            pr_saturday_grace_out_minutes: formData.pr_saturday_grace_out_minutes === "" ? null : Number(formData.pr_saturday_grace_out_minutes),
            pr_saturday_full_day_hours: formData.pr_saturday_full_day_hours === "" ? null : Number(formData.pr_saturday_full_day_hours),
            pr_short_days: serializeShortDays(formData.pr_short_days),
            pr_is_night_shift: finalNightShift
        };

        setSubmitting(true);
        try {
            const url = "/api/shift";
            const method = isEditing ? "PUT" : "POST";

            const res = await authenticatedFetch(url, {
                method,
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload)
            });

            const data = await res.json();

            if (data.success) {
                clearApiCache('/api/shift');
                clearApiCache('/api/employee');
                showMessage(data.message || (isEditing ? "Shift updated successfully" : "Shift created successfully"), "success");
                setIsModalOpen(false);
                await fetchShifts();
                setTimeout(() => focusOnPrimary(), 100);
            } else {
                showMessage(data.message || "Error saving shift", "error");
            }
        } catch (error) {
            console.error("Error saving shift:", error);
            showMessage("Error saving shift", "error");
        } finally {
            setSubmitting(false);
        }
    };

    const handleDelete = async () => {
        if (!idToDelete) return;
        setSubmitting(true);
        try {
            const res = await authenticatedFetch(`/api/shift?id=${idToDelete}`, {
                method: 'DELETE',
            });

            const data = await res.json();

            if (res.ok && data.success) {
                clearApiCache('/api/shift');
                clearApiCache('/api/employee');
                showMessage("Shift deleted successfully", "success");
                await fetchShifts();
                setDeleteModalOpen(false);
                setIdToDelete(null);
                setTimeout(() => focusOnPrimary(), 100);
            } else {
                showMessage(data.message || "Error deleting shift", "error");
                setDeleteModalOpen(false);
            }
        } catch (error) {
            console.error("Error deleting shift:", error);
            showMessage("Error deleting shift", "error");
            setDeleteModalOpen(false);
        } finally {
            setSubmitting(false);
        }
    };

    const memoizedCompanyName = useMemo(() => {
        if (companies.length === 0) return 'Loading...';
        return companies.find(c => String(c.pr_company_id) === String(effectiveCompanyId))?.pr_company_name || companies[0].pr_company_name;
    }, [companies, effectiveCompanyId]);

    const isAutoNightShift = useMemo(() =>
        !!(formData.pr_start_time && formData.pr_end_time && isNightShift(formData.pr_start_time, formData.pr_end_time)),
        [formData.pr_start_time, formData.pr_end_time]
    );

    if (!hasPermission('SHIFT_MANAGEMENT', 'view')) {
        return (
            <div className={`${embedded ? 'py-12' : 'min-h-screen'} bg-white p-4 md:p-8 flex items-center justify-center`}>
                <div className="max-w-md w-full text-center">
                    <div className="bg-red-50 p-8 rounded-3xl border border-red-100 shadow-sm">
                        <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
                            <svg className="w-8 h-8 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
                            </svg>
                        </div>
                        <h2 className="text-2xl font-bold text-gray-900 mb-2">Access Denied</h2>
                        <p className="text-gray-600">You don&apos;t have permission to view Shift Management.</p>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div
            id={embedded ? undefined : "main-content"}
            className={`${embedded ? 'p-3 sm:p-4 w-full' : 'p-4 md:p-8 min-h-screen'} bg-white`}
        >
            <div className="w-full">
                {/* Header matching user image 263edc8e */}
                <div className={`flex flex-col md:flex-row md:items-center justify-between ${embedded ? 'mb-3.5 pb-3' : 'mb-6 pb-4'} border-b border-gray-200 gap-3`}>
                    <div>
                        <h1 className={`${embedded ? 'text-xl' : 'text-2xl sm:text-3xl'} font-bold text-gray-900`}>Shift Management</h1>
                        <p className="text-gray-500 text-xs sm:text-sm mt-0.5">Configure and manage employee work schedules</p>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                        {!embedded && (
                            <div className="px-3 py-1.5 border border-gray-300 rounded-lg bg-gray-50 text-xs font-semibold text-gray-700 shadow-2xs">
                                {memoizedCompanyName}
                            </div>
                        )}
                        <input type="hidden" value={effectiveCompanyId ?? ""} />

                        {hasPermission('SHIFT_MANAGEMENT', 'create') && (
                            <button
                                type="button"
                                onClick={handleAddClick}
                                className="primary-action bg-blue-600 hover:bg-blue-700 text-white px-5 py-2 rounded-lg font-bold shadow-sm transition inline-flex items-center gap-1.5 text-sm cursor-pointer"
                            >
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
                                </svg>
                                Add New Shift
                            </button>
                        )}
                    </div>
                </div>

                {message && (
                    <div className={`mb-6 p-4 rounded-xl border flex items-center gap-3 animate-in fade-in slide-in-from-top-2 duration-300 ${
                        messageType === 'success' ? 'bg-green-50 border-green-200 text-green-700' :
                        messageType === 'error' ? 'bg-red-50 border-red-200 text-red-700' :
                        'bg-blue-50 border-blue-200 text-blue-700'
                    }`}>
                        <div className={`w-2 h-2 rounded-full ${
                            messageType === 'success' ? 'bg-green-500' :
                            messageType === 'error' ? 'bg-red-500' :
                            'bg-blue-500'
                        }`} />
                        <p className="font-medium text-sm">{message}</p>
                    </div>
                )}

                {/* Modern Modal Add/Edit Form Overlay */}
                {isModalOpen && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm px-4 py-6">
                        <div
                            role="dialog"
                            aria-modal="true"
                            className="bg-white rounded-2xl shadow-2xl border border-gray-200 w-full max-w-3xl overflow-hidden animate-in fade-in zoom-in duration-200 flex flex-col max-h-[90vh]"
                        >
                            <div className="p-6 border-b border-gray-100 flex justify-between items-center bg-gray-50/50">
                                <div>
                                    <h2 className="text-xl font-bold text-gray-900">
                                        {isEditing ? "Edit Shift" : "Add New Shift"}
                                    </h2>
                                    <p className="text-xs text-gray-500 mt-0.5">
                                        {isEditing ? "Update existing shift configuration" : "Define a new work schedule"}
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    data-enter-skip="true"
                                    onClick={() => {
                                        setIsModalOpen(false);
                                        setTimeout(() => focusOnPrimary(), 100);
                                    }}
                                    className="text-gray-400 hover:text-gray-600 p-2 rounded-lg hover:bg-gray-100 transition"
                                >
                                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                    </svg>
                                </button>
                            </div>

                            <form onSubmit={handleSave} noValidate className="p-6 space-y-4 overflow-y-auto">
                                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                    <div>
                                        <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">Company</label>
                                        <div className="w-full px-3 py-2 text-sm bg-gray-50 border border-gray-200 rounded-lg text-gray-700 font-medium">
                                            {memoizedCompanyName}
                                        </div>
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                                            Shift Code <span className="text-gray-400 font-normal lowercase">(optional)</span>
                                        </label>
                                        <input
                                            ref={formCodeRef}
                                            type="text"
                                            name="pr_shift_code"
                                            value={formData.pr_shift_code}
                                            onChange={handleInputChange}
                                            placeholder="e.g. 01, SHF-01"
                                            className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white font-medium"
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                                            Shift Name <span className="text-red-500">*</span>
                                        </label>
                                        <input
                                            type="text"
                                            name="pr_shift_name"
                                            value={formData.pr_shift_name}
                                            onChange={handleInputChange}
                                            required
                                            placeholder="e.g. Morning, General"
                                            className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white font-medium"
                                        />
                                    </div>

                                    <div>
                                        <div className="flex items-center justify-between mb-1">
                                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider">
                                                Start Time <span className="text-red-500">*</span>
                                            </label>
                                            {formData.pr_start_time ? (
                                                <span className="text-[10px] font-bold text-blue-600 bg-blue-50 px-1.5 py-0.2 rounded border border-blue-200">
                                                    {formatShiftTime(formData.pr_start_time)}
                                                </span>
                                            ) : null}
                                        </div>
                                        <input
                                            type="time"
                                            name="pr_start_time"
                                            value={formData.pr_start_time}
                                            onChange={handleInputChange}
                                            required
                                            className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white font-medium"
                                        />
                                    </div>

                                    <div>
                                        <div className="flex items-center justify-between mb-1">
                                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider">
                                                End Time <span className="text-red-500">*</span>
                                            </label>
                                            {formData.pr_end_time ? (
                                                <span className="text-[10px] font-bold text-blue-600 bg-blue-50 px-1.5 py-0.2 rounded border border-blue-200">
                                                    {formatShiftTime(formData.pr_end_time)}
                                                </span>
                                            ) : null}
                                        </div>
                                        <input
                                            type="time"
                                            name="pr_end_time"
                                            value={formData.pr_end_time}
                                            onChange={handleInputChange}
                                            required
                                            className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white font-medium"
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">Break Duration (Mins)</label>
                                        <input
                                            type="number"
                                            name="pr_break_minutes"
                                            value={formData.pr_break_minutes}
                                            onChange={handleInputChange}
                                            onFocus={(e) => e.target.select()}
                                            min="0"
                                            placeholder="e.g. 30"
                                            className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white font-medium"
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">Grace In (Mins)</label>
                                        <input
                                            type="number"
                                            name="pr_grace_in_minutes"
                                            value={formData.pr_grace_in_minutes}
                                            onChange={handleInputChange}
                                            onFocus={(e) => e.target.select()}
                                            min="0"
                                            placeholder="e.g. 15"
                                            className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white font-medium"
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">Grace Out (Mins)</label>
                                        <input
                                            type="number"
                                            name="pr_grace_out_minutes"
                                            value={formData.pr_grace_out_minutes}
                                            onChange={handleInputChange}
                                            onFocus={(e) => e.target.select()}
                                            min="0"
                                            placeholder="e.g. 0"
                                            className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white font-medium"
                                        />
                                    </div>

                                    <div className="flex flex-col justify-end gap-1.5 pb-1">
                                        <div className="flex items-center gap-6">
                                            <label className="flex items-center gap-2 cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    name="pr_is_night_shift"
                                                    checked={formData.pr_is_night_shift}
                                                    onChange={handleInputChange}
                                                    disabled={isAutoNightShift}
                                                    className="w-4 h-4 text-blue-600 rounded border-gray-300 focus:ring-blue-500"
                                                />
                                                <span className="text-xs font-bold text-gray-700">Night Shift</span>
                                            </label>
                                            <label className="flex items-center gap-2 cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    name="pr_is_active"
                                                    checked={formData.pr_is_active}
                                                    onChange={handleInputChange}
                                                    className="w-4 h-4 text-green-600 rounded border-gray-300 focus:ring-green-500"
                                                />
                                                <span className="text-xs font-bold text-gray-700">Active</span>
                                            </label>
                                        </div>
                                        {isAutoNightShift && (
                                            <span className="text-[10px] text-blue-600 font-bold uppercase tracking-wider">Auto-detected: Night Shift</span>
                                        )}
                                    </div>
                                </div>

                                {/* Custom Short-Day Schedule Configuration */}
                                <div className="border border-blue-100 bg-blue-50/40 rounded-xl p-4 space-y-3">
                                    <div className="flex items-center justify-between border-b border-blue-100 pb-2.5">
                                        <div className="flex items-center gap-2">
                                            <div className="px-2 min-w-[28px] h-7 rounded-lg bg-blue-600 text-white flex items-center justify-center text-xs font-bold shadow-xs">
                                                {formatShortDaysLabel(formData.pr_short_days, false, true) || "Day"}
                                            </div>
                                            <div>
                                                <h4 className="text-sm font-bold text-slate-800">Recurring Short-Day Schedule</h4>
                                                <p className="text-[11px] text-slate-500">
                                                    Automatically schedules eligible employees on selected day(s) for short-day hours with Full Day credit.
                                                </p>
                                            </div>
                                        </div>
                                        <label className="flex items-center gap-2 cursor-pointer bg-white px-3 py-1 rounded-lg border border-blue-200 shadow-xs">
                                            <input
                                                type="checkbox"
                                                name="pr_is_saturday_short_day"
                                                checked={formData.pr_is_saturday_short_day}
                                                onChange={handleInputChange}
                                                className="w-4 h-4 text-blue-600 rounded border-gray-300 focus:ring-blue-500"
                                            />
                                            <span className="text-xs font-bold text-slate-700">Enable</span>
                                        </label>
                                    </div>

                                    {formData.pr_is_saturday_short_day && (
                                        <div className="space-y-3 pt-1 animate-in fade-in duration-150">
                                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                                <div>
                                                    <MultiCheckboxDropdown
                                                        label={
                                                            <span>
                                                                Day <span className="text-red-500">*</span>
                                                            </span>
                                                        }
                                                        options={WEEKDAYS.map((d) => ({
                                                            value: String(d.value),
                                                            label: d.label,
                                                        }))}
                                                        selectedValues={(formData.pr_short_days || []).map(String)}
                                                        onToggleAction={handleToggleShortDay}
                                                        placeholder="Select Days"
                                                        labelClassName="block text-xs font-semibold text-slate-700 mb-1"
                                                        buttonClassName="w-full px-2.5 py-1.5 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white font-medium h-[32px] flex items-center justify-between gap-2 text-left text-gray-900"
                                                    />
                                                </div>
                                                <div>
                                                    <div className="flex items-center justify-between mb-1">
                                                        <label className="block text-xs font-semibold text-slate-700">
                                                            Start Time <span className="text-red-500">*</span>
                                                        </label>
                                                        {formData.pr_saturday_start_time ? (
                                                            <span className="text-[11px] font-bold text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded border border-blue-200">
                                                                {formatShiftTime(formData.pr_saturday_start_time)}
                                                            </span>
                                                        ) : null}
                                                    </div>
                                                    <input
                                                        type="time"
                                                        name="pr_saturday_start_time"
                                                        value={formData.pr_saturday_start_time}
                                                        onChange={handleInputChange}
                                                        className="w-full px-2.5 py-1.5 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white font-medium h-[32px]"
                                                    />
                                                </div>
                                                <div>
                                                    <div className="flex items-center justify-between mb-1">
                                                        <label className="block text-xs font-semibold text-slate-700">
                                                            Scheduled End Time <span className="text-red-500">*</span>
                                                        </label>
                                                        {formData.pr_saturday_end_time ? (
                                                            <span className="text-[11px] font-bold text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded border border-blue-200">
                                                                {formatShiftTime(formData.pr_saturday_end_time)}
                                                            </span>
                                                        ) : null}
                                                    </div>
                                                    <input
                                                        type="time"
                                                        name="pr_saturday_end_time"
                                                        value={formData.pr_saturday_end_time}
                                                        onChange={handleInputChange}
                                                        className="w-full px-2.5 py-1.5 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white font-medium h-[32px]"
                                                    />
                                                </div>
                                            </div>

                                            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
                                                <div>
                                                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                                                        Break Duration (Mins)
                                                    </label>
                                                    <input
                                                        type="number"
                                                        name="pr_saturday_break_minutes"
                                                        value={formData.pr_saturday_break_minutes}
                                                        onChange={handleInputChange}
                                                        onFocus={(e) => e.target.select()}
                                                        min="0"
                                                        placeholder="e.g. 30"
                                                        className="w-full px-2.5 py-1.5 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white font-medium"
                                                    />
                                                </div>
                                                <div>
                                                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                                                        Full Day Hours Req. <span className="text-red-500">*</span>
                                                    </label>
                                                    <input
                                                        type="number"
                                                        step="0.5"
                                                        name="pr_saturday_full_day_hours"
                                                        value={formData.pr_saturday_full_day_hours}
                                                        onChange={handleInputChange}
                                                        onFocus={(e) => e.target.select()}
                                                        min="1"
                                                        max="12"
                                                        className="w-full px-2.5 py-1.5 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white font-medium"
                                                    />
                                                </div>
                                                <div>
                                                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                                                        Short-Day Grace In (Mins)
                                                    </label>
                                                    <input
                                                        type="number"
                                                        name="pr_saturday_grace_in_minutes"
                                                        value={formData.pr_saturday_grace_in_minutes}
                                                        onChange={handleInputChange}
                                                        onFocus={(e) => e.target.select()}
                                                        min="0"
                                                        placeholder="e.g. 15"
                                                        className="w-full px-2.5 py-1.5 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white font-medium"
                                                    />
                                                </div>
                                                <div>
                                                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                                                        Short-Day Grace Out (Mins)
                                                    </label>
                                                    <input
                                                        type="number"
                                                        name="pr_saturday_grace_out_minutes"
                                                        value={formData.pr_saturday_grace_out_minutes}
                                                        onChange={handleInputChange}
                                                        onFocus={(e) => e.target.select()}
                                                        min="0"
                                                        placeholder="e.g. 0"
                                                        className="w-full px-2.5 py-1.5 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white font-medium"
                                                    />
                                                </div>
                                            </div>
                                        </div>
                                    )}
                                </div>

                                <div className="flex justify-end gap-3 pt-3 border-t border-gray-100">
                                    <button
                                        type="button"
                                        data-enter-skip="true"
                                        onClick={() => {
                                            setIsModalOpen(false);
                                            setTimeout(() => focusOnPrimary(), 100);
                                        }}
                                        className="px-5 py-2.5 rounded-xl border border-gray-300 text-gray-700 text-sm font-semibold hover:bg-gray-50 transition"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="submit"
                                        disabled={submitting}
                                        className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-sm font-semibold shadow-sm transition disabled:opacity-50"
                                    >
                                        {submitting ? "Saving..." : isEditing ? "Update Shift" : "Save Shift"}
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>
                )}

                {/* Delete Confirmation Modal */}
                {deleteModalOpen && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm px-4">
                        <div
                            role="dialog"
                            aria-modal="true"
                            className="bg-white rounded-2xl shadow-xl max-w-md w-full p-6 text-center animate-in fade-in zoom-in duration-200"
                        >
                            <div className="w-12 h-12 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4 text-red-600">
                                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
                                </svg>
                            </div>
                            <h3 className="text-lg font-bold text-gray-900 mb-2">Delete Shift</h3>
                            <p className="text-sm text-gray-600 mb-6">
                                Are you sure you want to delete <span className="font-semibold text-gray-900">&quot;{nameToDelete}&quot;</span>? This will permanently remove it from the database.
                            </p>
                            <div className="flex justify-center gap-3">
                                <button
                                    type="button"
                                    onClick={() => {
                                        setDeleteModalOpen(false);
                                        setIdToDelete(null);
                                        setNameToDelete("");
                                    }}
                                    className="px-5 py-2.5 rounded-xl border border-gray-300 text-gray-700 font-semibold hover:bg-gray-50 transition text-sm"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    onClick={handleDelete}
                                    disabled={submitting}
                                    className="px-5 py-2.5 bg-red-600 hover:bg-red-700 text-white font-semibold rounded-xl transition text-sm shadow-sm disabled:opacity-50"
                                >
                                    {submitting ? "Deleting..." : "Yes, Delete"}
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                {/* Table View Matching Image 263edc8e */}
                <div className="overflow-x-auto border border-gray-200 rounded-xl shadow-2xs">
                    <table className="w-full min-w-full divide-y divide-gray-200 text-sm">
                        <thead className="bg-[#fcfdfd]">
                            <tr className="divide-x divide-gray-200">
                                <th className="px-4 py-3.5 text-center text-[11px] font-semibold text-gray-500 uppercase tracking-wider w-14">
                                    S.No
                                </th>
                                <th className="px-6 py-3.5 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                                    Shift Name
                                </th>
                                <th className="px-6 py-3.5 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                                    Schedule
                                </th>
                                <th className="px-5 py-3.5 text-center text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                                    Grace (In / Out)
                                </th>
                                <th className="px-5 py-3.5 text-center text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                                    Break
                                </th>
                                <th className="px-6 py-3.5 text-center text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                                    Shift Type
                                </th>
                                <th className="px-6 py-3.5 text-center text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                                    Status
                                </th>
                                <th className="px-6 py-3.5 text-center text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                                    Actions
                                </th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-200 bg-white">
                            {loading ? (
                                <tr>
                                    <td colSpan={8} className="px-4 py-12 text-center text-gray-500">
                                        <div className="flex flex-col items-center justify-center min-h-[140px] w-full">
                                            <div className="w-9 h-9 border-3 border-gray-200 border-t-blue-600 rounded-full animate-spin"></div>
                                            <p className="mt-3 text-xs font-semibold text-gray-500 animate-pulse">Loading shifts...</p>
                                        </div>
                                    </td>
                                </tr>
                            ) : shifts.length === 0 ? (
                                <tr>
                                    <td colSpan={8} className="px-4 py-12 text-center text-gray-500">
                                        <div className="flex flex-col items-center justify-center">
                                            <svg className="w-10 h-10 text-gray-300 mb-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                                            </svg>
                                            <p className="font-semibold text-sm text-gray-600">No shifts found</p>
                                            <p className="text-xs text-gray-400 mt-0.5">Click &quot;+ Add New Shift&quot; above to create one.</p>
                                        </div>
                                    </td>
                                </tr>
                            ) : (
                                shifts.map((shift, index) => (
                                    <tr key={shift.pr_shift_id} className="hover:bg-gray-50/70 transition-colors divide-x divide-gray-200">
                                        <td className="px-4 py-3.5 text-center text-gray-600 font-medium w-14">
                                            {index + 1}
                                        </td>
                                        <td className="px-6 py-3.5 whitespace-nowrap">
                                            <div className="font-semibold text-gray-900">{shift.pr_shift_name}</div>
                                            {shift.pr_shift_code && (
                                                <div className="text-xs text-gray-500 font-normal">{shift.pr_shift_code}</div>
                                            )}
                                        </td>
                                        <td className="px-6 py-3.5 whitespace-nowrap">
                                            <div className="flex items-center gap-2">
                                                <span className="bg-gray-100 text-gray-700 px-2.5 py-0.5 rounded text-xs font-semibold">
                                                    {formatShiftTime(shift.pr_start_time)}
                                                </span>
                                                <span className="text-gray-400">→</span>
                                                <span className="bg-gray-100 text-gray-700 px-2.5 py-0.5 rounded text-xs font-semibold">
                                                    {formatShiftTime(shift.pr_end_time)}
                                                </span>
                                            </div>
                                            {shift.pr_is_saturday_short_day ? (
                                                <div className="mt-1 flex items-center gap-1.5 text-[11px] text-blue-700 font-medium">
                                                    <span className="w-1.5 h-1.5 rounded-full bg-blue-500"></span>
                                                    <span>{formatShortDaysLabel(shift.pr_short_days, shift.pr_is_saturday_short_day, true) || 'Sat'}: {formatShiftTime(shift.pr_saturday_start_time || '09:30')} - {formatShiftTime(shift.pr_saturday_end_time || '16:00')} (Full Day)</span>
                                                </div>
                                            ) : null}
                                        </td>
                                        <td className="px-5 py-3.5 whitespace-nowrap text-center">
                                            <div className="inline-flex items-center gap-1.5 text-xs font-semibold">
                                                <span className="bg-blue-50 text-blue-700 px-2 py-0.5 rounded">
                                                    In: {shift.pr_grace_in_minutes ?? 0}m
                                                </span>
                                                <span className="bg-indigo-50 text-indigo-700 px-2 py-0.5 rounded">
                                                    Out: {shift.pr_grace_out_minutes ?? 0}m
                                                </span>
                                            </div>
                                        </td>
                                        <td className="px-5 py-3.5 whitespace-nowrap text-center">
                                            <span className="bg-amber-50 text-amber-700 px-2.5 py-0.5 rounded text-xs font-semibold">
                                                {shift.pr_break_minutes ?? 0} mins
                                            </span>
                                        </td>
                                        <td className="px-6 py-3.5 whitespace-nowrap text-center">
                                            {shift.pr_is_night_shift ? (
                                                <span className="bg-purple-100 text-purple-700 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider">
                                                    Night
                                                </span>
                                            ) : (
                                                <span className="bg-orange-100 text-orange-700 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider">
                                                    Day
                                                </span>
                                            )}
                                        </td>
                                        <td className="px-6 py-3.5 whitespace-nowrap text-center">
                                            <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                                                shift.pr_is_active ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"
                                            }`}>
                                                {shift.pr_is_active ? "Active" : "Inactive"}
                                            </span>
                                        </td>
                                        <td className="px-6 py-3.5 whitespace-nowrap text-center">
                                            <div className="flex items-center justify-center gap-2">
                                                {hasPermission('SHIFT_MANAGEMENT', 'edit') && (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleEdit(shift)}
                                                        className="p-1 rounded text-blue-600 hover:bg-blue-50 transition"
                                                        title="Edit Shift"
                                                    >
                                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                                                        </svg>
                                                    </button>
                                                )}
                                                {hasPermission('SHIFT_MANAGEMENT', 'delete') && (
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setIdToDelete(shift.pr_shift_id);
                                                            setNameToDelete(shift.pr_shift_name);
                                                            setDeleteModalOpen(true);
                                                        }}
                                                        className="p-1 rounded text-red-600 hover:bg-red-50 transition"
                                                        title="Delete Shift"
                                                    >
                                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                                        </svg>
                                                    </button>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>
            </div>
            <InputFocusFix />
        </div>
    );
}
