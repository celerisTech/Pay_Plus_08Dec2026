"use client";

import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { getFormatter } from "@/lib/validations";
import InputFocusFix from "@/components/InputFocusFix";
import { focusOnPrimary } from "@/lib/utils/fixInputFocus";
import { useEscapeHandler } from "@/lib/hooks/useEscapeHandler";
import { usePermissions } from "@/lib/auth/PermissionsContext";
import { authenticatedFetch } from "@/app/utils/authHelper";
import { clearApiCache } from "@/lib/apiCache";
import { parseJsonSafely } from "@/lib/safeJson";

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

export interface LeaveType {
    pr_leave_type_id: string;
    pr_leave_code: string;
    pr_leave_name: string;
    pr_is_paid: number;
    pr_max_per_year: number;
    pr_max_per_month: number;
    pr_carry_forward_allowed: number;
    pr_requires_approval: number;
    pr_is_active: number;
}

interface Company {
    pr_company_id: number;
    pr_company_name: string;
}

interface ApiResponse {
    success: boolean;
    data: LeaveType[];
}

export interface LeaveTypeMasterViewProps {
    companyIdOverride?: string;
    embedded?: boolean;
    refreshTrigger?: number;
    onOpenImport?: () => void;
}

export default function LeaveTypeMasterView({
    companyIdOverride,
    embedded = false,
    refreshTrigger = 0
}: LeaveTypeMasterViewProps) {
    const { hasPermission } = usePermissions();

    const [data, setData] = useState<LeaveType[]>([]);
    const [companies, setCompanies] = useState<Company[]>([]);
    const [internalCompanyId, setInternalCompanyId] = useState<string>(() => getStoredCompanyId());
    const [loading, setLoading] = useState<boolean>(true);
    const [message, setMessage] = useState("");
    const [messageType, setMessageType] = useState<"success" | "error">("success");

    // Modal & Form State
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [isEditMode, setIsEditMode] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [deleteModalOpen, setDeleteModalOpen] = useState(false);
    const [idToDelete, setIdToDelete] = useState<string | null>(null);
    const [nameToDelete, setNameToDelete] = useState("");
    const [deleting, setDeleting] = useState(false);

    const [formData, setFormData] = useState<{
        pr_leave_type_id: string;
        pr_leave_code: string;
        pr_leave_name: string;
        pr_is_paid: number;
        pr_max_per_year: number | string;
        pr_max_per_month: number | string;
        pr_carry_forward_allowed: number;
        pr_requires_approval: number;
        pr_is_active: number;
    }>({
        pr_leave_type_id: "",
        pr_leave_code: "",
        pr_leave_name: "",
        pr_is_paid: 0,
        pr_max_per_year: "",
        pr_max_per_month: "",
        pr_carry_forward_allowed: 0,
        pr_requires_approval: 0,
        pr_is_active: 1
    });

    const [errors, setErrors] = useState<{ pr_leave_code?: string }>({});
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

    // Effective Company ID
    const effectiveCompanyId = useMemo(() => {
        if (companyIdOverride && String(companyIdOverride).trim()) {
            return String(companyIdOverride).trim();
        }
        return internalCompanyId;
    }, [companyIdOverride, internalCompanyId]);

    // Fetch Companies
    const fetchCompanies = useCallback(async () => {
        try {
            const res = await authenticatedFetch("/api/company", { cache: "no-store" });
            const json = await res.json();
            if (json.success) {
                const companyList: Company[] = json.data || [];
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
        } catch (err) {
            console.error("Error fetching companies:", err);
            setLoading(false);
        }
    }, []);

    const fetchLeaveTypes = useCallback(async (compId?: string) => {
        const targetCompanyId = compId !== undefined ? compId : effectiveCompanyId;
        if (!targetCompanyId) {
            setData([]);
            setLoading(false);
            return;
        }

        setLoading(true);
        try {
            const res = await authenticatedFetch(`/api/leave-type?pr_company_id=${targetCompanyId}`, { cache: "no-store" });
            const json: ApiResponse = await res.json();
            if (json.success) {
                setData(Array.isArray(json.data) ? json.data : []);
            } else {
                setData([]);
            }
        } catch (error) {
            console.error("Failed to load leave types", error);
            setData([]);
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
            fetchLeaveTypes(effectiveCompanyId);
        }
    }, [effectiveCompanyId, refreshTrigger, fetchLeaveTypes]);

    const showStatusMessage = (msg: string, type: "success" | "error") => {
        setMessage(msg);
        setMessageType(type);
        setTimeout(() => {
            setMessage("");
        }, type === "error" ? 7000 : 5000);
    };

    const handleAddClick = () => {
        setIsEditMode(false);
        setFormData({
            pr_leave_type_id: "",
            pr_leave_code: "",
            pr_leave_name: "",
            pr_is_paid: 1,
            pr_max_per_year: 12,
            pr_max_per_month: "",
            pr_carry_forward_allowed: 0,
            pr_requires_approval: 1,
            pr_is_active: 1
        });
        setErrors({});
        setIsModalOpen(true);
        setTimeout(() => formCodeRef.current?.focus(), 50);
    };

    const handleEditClick = (item: LeaveType) => {
        setIsEditMode(true);
        setFormData({
            pr_leave_type_id: item.pr_leave_type_id,
            pr_leave_code: item.pr_leave_code,
            pr_leave_name: item.pr_leave_name,
            pr_is_paid: item.pr_is_paid,
            pr_max_per_year: item.pr_max_per_year != null ? Number(item.pr_max_per_year) : "",
            pr_max_per_month: item.pr_max_per_month != null ? Number(item.pr_max_per_month) : "",
            pr_carry_forward_allowed: item.pr_carry_forward_allowed,
            pr_requires_approval: item.pr_requires_approval,
            pr_is_active: item.pr_is_active
        });
        setErrors({});
        setIsModalOpen(true);
        setTimeout(() => formCodeRef.current?.focus(), 50);
    };

    const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        const { name, value, type } = e.target;
        let finalValue: string | number = value;

        if (type === 'checkbox') {
            finalValue = (e.target as HTMLInputElement).checked ? 1 : 0;
        } else if (type === 'number') {
            if (value === '') {
                finalValue = '';
            } else {
                const parsed = parseInt(value, 10);
                finalValue = isNaN(parsed) ? '' : Math.max(0, parsed);
            }
        } else {
            const formatter = getFormatter(name);
            if (formatter) {
                finalValue = formatter(value);
            }
        }

        setFormData(prev => {
            const newData = { ...prev, [name]: finalValue };

            // Duplicate code check
            if (name === 'pr_leave_code') {
                const codeStr = String(finalValue).trim().toLowerCase();
                const exists = data.some(item =>
                    item.pr_leave_code.toLowerCase() === codeStr &&
                    item.pr_leave_type_id !== newData.pr_leave_type_id
                );
                setErrors({
                    pr_leave_code: exists ? 'Leave Code already exists!' : ''
                });
            }
            return newData;
        });
    };

    const handleDeleteClick = (item: LeaveType) => {
        setIdToDelete(String(item.pr_leave_type_id));
        setNameToDelete(`${item.pr_leave_name} (${item.pr_leave_code})`);
        setDeleteModalOpen(true);
    };

    const handleConfirmDelete = async () => {
        if (!idToDelete) return;
        setDeleting(true);
        try {
            const res = await authenticatedFetch(`/api/leave-type?id=${encodeURIComponent(idToDelete)}`, {
                method: "DELETE",
            });
            const json = await parseJsonSafely(res);

            if (res.ok && json.success) {
                setData(prev => prev.filter(item => String(item.pr_leave_type_id) !== String(idToDelete)));
                if (isEditMode && String(formData.pr_leave_type_id) === String(idToDelete)) {
                    setIsModalOpen(false);
                }
                clearApiCache('/api/leave-type');
                clearApiCache('/api/employee');
                await fetchLeaveTypes();
                setDeleteModalOpen(false);
                setIdToDelete(null);
                setNameToDelete("");
                showStatusMessage("Leave type deleted successfully!", "success");
                setTimeout(() => focusOnPrimary(), 100);
            } else {
                showStatusMessage(json.message || "Failed to delete leave type", "error");
                setDeleteModalOpen(false);
            }
        } catch {
            showStatusMessage("Error deleting leave type", "error");
            setDeleteModalOpen(false);
        } finally {
            setDeleting(false);
        }
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (errors.pr_leave_code) return;
        setSubmitting(true);
        setMessage("");

        try {
            const res = await authenticatedFetch("/api/leave-type", {
                method: isEditMode ? "PUT" : "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    ...formData,
                    pr_max_per_year: formData.pr_max_per_year === "" ? 0 : Number(formData.pr_max_per_year),
                    pr_max_per_month: formData.pr_max_per_month === "" ? 0 : Number(formData.pr_max_per_month),
                    pr_company_id: effectiveCompanyId
                }),
            });

            const json = await parseJsonSafely(res);
            if (res.ok && json.success) {
                clearApiCache('/api/leave-type');
                clearApiCache('/api/employee');
                showStatusMessage(isEditMode ? "Leave type updated successfully!" : "Leave type created successfully!", "success");
                setIsModalOpen(false);
                await fetchLeaveTypes();

                setTimeout(() => focusOnPrimary(), 100);
            } else {
                showStatusMessage(`Error: ${json.message || "Failed to save leave type"}`, "error");
            }
        } catch {
            showStatusMessage("Error saving leave type", "error");
        } finally {
            setSubmitting(false);
        }
    };

    const memoizedCompanyName = useMemo(() => {
        if (companies.length === 0) return 'Loading...';
        return companies.find(c => String(c.pr_company_id) === String(effectiveCompanyId))?.pr_company_name || companies[0].pr_company_name;
    }, [companies, effectiveCompanyId]);

    // Badge Render Helper
    const renderBooleanBadge = (value: number) => (
        <span
            className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                value === 1
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/60'
                    : 'bg-red-50 text-red-600 border border-red-200/60'
            }`}
        >
            {value === 1 ? 'Yes' : 'No'}
        </span>
    );

    if (!hasPermission('LEAVE_TYPE', 'view')) {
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
                        <p className="text-gray-600">You don&apos;t have permission to view Leave Types.</p>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div
            id={embedded ? undefined : "main-content"}
            className={`${embedded ? 'p-3 sm:p-4 w-full' : 'min-h-screen p-4 md:p-8'} bg-white`}
        >
            <div className="w-full">
                <div className="bg-white p-0">
                    {/* Header matching user image */}
                    <div className={`flex flex-col md:flex-row justify-between items-center ${embedded ? 'mb-3.5' : 'mb-6'} gap-3`}>
                        <div>
                            <h1 className={`${embedded ? 'text-xl' : 'text-2xl'} font-bold text-gray-900`}>Leave Types</h1>
                        </div>

                        <div className="flex flex-wrap items-center gap-3">
                            {/* Company display badge (standalone only) */}
                            {!embedded && (
                                <div className="px-3.5 py-1.5 border border-gray-300 rounded-lg bg-gray-50 text-xs font-semibold text-gray-700 shadow-2xs">
                                    {memoizedCompanyName}
                                </div>
                            )}
                            <input type="hidden" value={effectiveCompanyId ?? ""} />

                            {hasPermission('LEAVE_TYPE', 'create') && (
                                <button
                                    type="button"
                                    onClick={handleAddClick}
                                    className="primary-action bg-blue-600 hover:bg-blue-700 text-white px-5 py-2 rounded-lg font-semibold transition shadow-sm cursor-pointer text-sm inline-flex items-center gap-1.5"
                                >
                                    + Add Leave Type
                                </button>
                            )}
                        </div>
                    </div>

                    {message && (
                        <div
                            className={`mb-6 p-4 rounded-xl border flex items-center gap-3 ${
                                messageType === "success"
                                    ? "bg-green-50 border-green-200 text-green-700"
                                    : "bg-red-50 border-red-200 text-red-700"
                            }`}
                        >
                            <div
                                className={`w-2 h-2 rounded-full ${
                                    messageType === "success" ? "bg-green-500" : "bg-red-500"
                                }`}
                            />
                            <p className="font-medium text-sm">{message}</p>
                        </div>
                    )}

                    {/* Modern Modal Add/Edit Form Overlay */}
                    {isModalOpen && (
                        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm px-4 py-6">
                            <div
                                role="dialog"
                                aria-modal="true"
                                className="bg-white rounded-2xl shadow-2xl border border-gray-200 w-full max-w-2xl overflow-hidden animate-in fade-in zoom-in duration-200 flex flex-col max-h-[90vh]"
                            >
                                <div className="p-6 border-b border-gray-100 flex justify-between items-center bg-gray-50/50">
                                    <div>
                                        <h2 className="text-xl font-bold text-gray-900">
                                            {isEditMode ? "Edit Leave Type" : "Add New Leave Type"}
                                        </h2>
                                        <p className="text-xs text-gray-500 mt-0.5">
                                            {isEditMode ? "Update leave balance and rules" : "Define a new category of leave"}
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

                                <form onSubmit={handleSubmit} className="p-6 space-y-4 overflow-y-auto">
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                        <div>
                                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">Company</label>
                                            <div className="w-full px-4 py-2 bg-gray-50 border border-gray-200 rounded-lg text-gray-700 font-medium text-sm">
                                                {memoizedCompanyName}
                                            </div>
                                        </div>

                                        <div>
                                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                                                Leave Code <span className="text-red-500">*</span>
                                            </label>
                                            <input
                                                ref={formCodeRef}
                                                type="text"
                                                name="pr_leave_code"
                                                value={formData.pr_leave_code}
                                                onChange={handleChange}
                                                required
                                                placeholder="e.g. CL, AL"
                                                className={`w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white text-sm font-medium ${
                                                    errors.pr_leave_code ? 'border-red-500 bg-red-50' : 'border-gray-300'
                                                }`}
                                            />
                                            {errors.pr_leave_code && (
                                                <p className="text-red-500 text-[10px] mt-1 font-bold italic">{errors.pr_leave_code}</p>
                                            )}
                                        </div>

                                        <div className="md:col-span-2">
                                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                                                Leave Name <span className="text-red-500">*</span>
                                            </label>
                                            <input
                                                type="text"
                                                name="pr_leave_name"
                                                value={formData.pr_leave_name}
                                                onChange={handleChange}
                                                required
                                                placeholder="e.g. Casual Leave"
                                                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white text-sm font-medium"
                                            />
                                        </div>

                                        <div>
                                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                                                No. of Days (Per Year)
                                            </label>
                                            <input
                                                type="number"
                                                name="pr_max_per_year"
                                                value={formData.pr_max_per_year}
                                                onChange={handleChange}
                                                onFocus={(e) => e.target.select()}
                                                min={0}
                                                placeholder="e.g. 12"
                                                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white text-sm font-medium"
                                            />
                                        </div>

                                        <div>
                                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                                                Max Days / Month <span className="text-gray-400 font-normal lowercase">(optional)</span>
                                            </label>
                                            <input
                                                type="number"
                                                name="pr_max_per_month"
                                                value={formData.pr_max_per_month}
                                                onChange={handleChange}
                                                onFocus={(e) => e.target.select()}
                                                min={0}
                                                placeholder="e.g. 2"
                                                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white text-sm font-medium"
                                            />
                                        </div>
                                    </div>

                                    {/* Flags Grid */}
                                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-gray-50/70 p-3.5 rounded-xl border border-gray-200/70">
                                        <label className="flex items-center gap-2 cursor-pointer">
                                            <input
                                                type="checkbox"
                                                id="pr_is_paid"
                                                name="pr_is_paid"
                                                checked={formData.pr_is_paid === 1}
                                                onChange={handleChange}
                                                className="w-4 h-4 rounded text-blue-600 focus:ring-blue-500"
                                            />
                                            <span className="text-xs font-semibold text-gray-700">Paid Leave</span>
                                        </label>

                                        <label className="flex items-center gap-2 cursor-pointer">
                                            <input
                                                type="checkbox"
                                                id="pr_carry_forward_allowed"
                                                name="pr_carry_forward_allowed"
                                                checked={formData.pr_carry_forward_allowed === 1}
                                                onChange={handleChange}
                                                className="w-4 h-4 rounded text-blue-600 focus:ring-blue-500"
                                            />
                                            <span className="text-xs font-semibold text-gray-700">Carry Forward</span>
                                        </label>

                                        <label className="flex items-center gap-2 cursor-pointer">
                                            <input
                                                type="checkbox"
                                                id="pr_requires_approval"
                                                name="pr_requires_approval"
                                                checked={formData.pr_requires_approval === 1}
                                                onChange={handleChange}
                                                className="w-4 h-4 rounded text-blue-600 focus:ring-blue-500"
                                            />
                                            <span className="text-xs font-semibold text-gray-700">Needs Approval</span>
                                        </label>

                                        <label className="flex items-center gap-2 cursor-pointer">
                                            <input
                                                type="checkbox"
                                                id="pr_is_active"
                                                name="pr_is_active"
                                                checked={formData.pr_is_active === 1}
                                                onChange={handleChange}
                                                className="w-4 h-4 rounded text-blue-600 focus:ring-blue-500"
                                            />
                                            <span className="text-xs font-semibold text-gray-700">Active Status</span>
                                        </label>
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
                                            disabled={submitting || !!errors.pr_leave_code}
                                            className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-sm font-semibold shadow-sm transition disabled:opacity-50"
                                        >
                                            {submitting ? "Saving..." : isEditMode ? "Update Leave" : "Create Leave"}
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
                                <h3 className="text-lg font-bold text-gray-900 mb-2">Delete Leave Type</h3>
                                <p className="text-sm text-gray-600 mb-6">
                                    Are you sure you want to delete <span className="font-semibold text-gray-900">{nameToDelete}</span>? This will permanently remove it from the database.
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
                                        onClick={handleConfirmDelete}
                                        disabled={deleting}
                                        className="px-5 py-2.5 bg-red-600 hover:bg-red-700 text-white font-semibold rounded-xl transition text-sm shadow-sm disabled:opacity-50"
                                    >
                                        {deleting ? "Deleting..." : "Yes, Delete"}
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Table View Matching Image cf28cc75 */}
                    <div className="overflow-x-auto border border-gray-200 rounded-xl shadow-2xs">
                        <table className="w-full min-w-full divide-y divide-gray-200 text-sm">
                            <thead className="bg-[#fcfdfd]">
                                <tr className="divide-x divide-gray-200">
                                    <th className="px-4 py-3.5 text-center text-[11px] font-semibold text-gray-500 uppercase tracking-wider w-14">
                                        S.No
                                    </th>
                                    <th className="px-4 py-3.5 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                                        Code
                                    </th>
                                    <th className="px-4 py-3.5 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                                        Name
                                    </th>
                                    <th className="px-4 py-3.5 text-center text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                                        Days / Year
                                    </th>
                                    <th className="px-4 py-3.5 text-center text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                                        Paid
                                    </th>
                                    <th className="px-4 py-3.5 text-center text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                                        Carry Forward
                                    </th>
                                    <th className="px-4 py-3.5 text-center text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                                        Requires Approval
                                    </th>
                                    <th className="px-4 py-3.5 text-center text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                                        Status
                                    </th>
                                    <th className="px-4 py-3.5 text-center text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                                        Action
                                    </th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-200 bg-white">
                                {loading ? (
                                    <tr>
                                        <td colSpan={9} className="px-4 py-12 text-center text-gray-500">
                                            <div className="flex flex-col items-center justify-center min-h-[140px] w-full">
                                                <div className="w-9 h-9 border-3 border-gray-200 border-t-blue-600 rounded-full animate-spin"></div>
                                                <p className="mt-3 text-xs font-semibold text-gray-500 animate-pulse">Loading leave types...</p>
                                            </div>
                                        </td>
                                    </tr>
                                ) : data.length === 0 ? (
                                    <tr>
                                        <td colSpan={9} className="px-4 py-12 text-center text-gray-500">
                                            <div className="flex flex-col items-center justify-center">
                                                <svg className="w-10 h-10 text-gray-300 mb-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                                </svg>
                                                <p className="font-semibold text-sm text-gray-600">No leave types found</p>
                                                <p className="text-xs text-gray-400 mt-0.5">Click &quot;+ Add Leave Type&quot; above to create one.</p>
                                            </div>
                                        </td>
                                    </tr>
                                ) : (
                                    data.map((item, index) => (
                                        <tr key={item.pr_leave_type_id} className="hover:bg-gray-50/70 transition-colors divide-x divide-gray-200">
                                            <td className="px-4 py-3.5 text-center text-gray-600 font-medium w-14">
                                                {index + 1}
                                            </td>
                                            <td className="px-4 py-3.5 text-gray-800 font-medium">
                                                {item.pr_leave_code}
                                            </td>
                                            <td className="px-4 py-3.5 font-semibold text-gray-900">
                                                {item.pr_leave_name}
                                            </td>
                                            <td className="px-4 py-3.5 text-center font-bold text-gray-900">
                                                {item.pr_max_per_year ?? 0}
                                                {Number(item.pr_max_per_month) > 0 && (
                                                    <span className="text-xs font-normal text-gray-500 ml-1">
                                                        ({item.pr_max_per_month}/mo)
                                                    </span>
                                                )}
                                            </td>
                                            <td className="px-4 py-3.5 text-center">
                                                {renderBooleanBadge(item.pr_is_paid)}
                                            </td>
                                            <td className="px-4 py-3.5 text-center">
                                                {renderBooleanBadge(item.pr_carry_forward_allowed)}
                                            </td>
                                            <td className="px-4 py-3.5 text-center">
                                                {renderBooleanBadge(item.pr_requires_approval)}
                                            </td>
                                            <td className="px-4 py-3.5 text-center">
                                                <span
                                                    className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                                                        item.pr_is_active
                                                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/60'
                                                            : 'bg-red-50 text-red-700 border border-red-200/60'
                                                    }`}
                                                >
                                                    {item.pr_is_active ? 'Active' : 'Inactive'}
                                                </span>
                                            </td>
                                            <td className="px-4 py-3.5 text-center">
                                                <div className="flex items-center justify-center gap-2">
                                                    {hasPermission('LEAVE_TYPE', 'edit') && (
                                                        <button
                                                            type="button"
                                                            onClick={() => handleEditClick(item)}
                                                            className="p-1 rounded text-blue-600 hover:bg-blue-50 transition"
                                                            title="Edit Leave Type"
                                                        >
                                                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                                                            </svg>
                                                        </button>
                                                    )}
                                                    {hasPermission('LEAVE_TYPE', 'delete') && (
                                                        <button
                                                            type="button"
                                                            onClick={() => handleDeleteClick(item)}
                                                            className="p-1 rounded text-red-600 hover:bg-red-50 transition"
                                                            title="Delete Leave Type"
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
            </div>
            <InputFocusFix />
        </div>
    );
}
