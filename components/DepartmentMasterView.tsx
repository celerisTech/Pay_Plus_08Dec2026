"use client";

import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import { getFormatter } from "@/lib/validations";
import InputFocusFix from "@/components/InputFocusFix";
import { focusOnPrimary } from "@/lib/utils/fixInputFocus";
import { useEscapeHandler } from "@/lib/hooks/useEscapeHandler";
import { usePermissions } from "@/lib/auth/PermissionsContext";
import { authenticatedFetch } from "@/app/utils/authHelper";
import { useModal } from "@/components/ModalProvider";
import { clearApiCache } from "@/lib/apiCache";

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

export interface Department {
    pr_department_id: string;   // UUID or numeric string
    pr_company_id: string;
    pr_department_name: string;
    pr_department_description: string;
    pr_is_active: number;
    pr_created_at?: string;
}

interface Company {
    pr_company_id: number;
    pr_company_name: string;
}

export interface DepartmentMasterViewProps {
    companyIdOverride?: string;
    embedded?: boolean;
    refreshTrigger?: number;
    onOpenImport?: () => void;
    showImportButton?: boolean;
}

export default function DepartmentMasterView({
    companyIdOverride,
    embedded = false,
    refreshTrigger = 0,
    onOpenImport,
    showImportButton = !embedded
}: DepartmentMasterViewProps) {
    const router = useRouter();
    const { hasPermission } = usePermissions();
    const { showAlert } = useModal();

    const [departments, setDepartments] = useState<Department[]>([]);
    const [companies, setCompanies] = useState<Company[]>([]);
    const [internalCompanyId, setInternalCompanyId] = useState<string>(() => getStoredCompanyId());
    const [loading, setLoading] = useState(true);
    const [message, setMessage] = useState("");
    const [searchQuery, setSearchQuery] = useState("");

    // Modal & Form State
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [isEditMode, setIsEditMode] = useState(false);
    const [deleteModalOpen, setDeleteModalOpen] = useState(false);
    const [deptToDelete, setDeptToDelete] = useState<string | null>(null);
    const [submitting, setSubmitting] = useState(false);
    const [formData, setFormData] = useState({
        pr_department_id: "",
        pr_company_id: "",
        pr_department_name: "",
        pr_department_description: "",
        pr_is_active: 1
    });

    const formNameRef = useRef<HTMLInputElement>(null);

    const handleEscapeClose = useCallback(() => {
        if (deleteModalOpen) {
            setDeleteModalOpen(false);
            setDeptToDelete(null);
            setTimeout(() => focusOnPrimary(), 100);
        } else if (isModalOpen) {
            setIsModalOpen(false);
            setTimeout(() => focusOnPrimary(), 100);
        }
    }, [deleteModalOpen, isModalOpen]);

    useEscapeHandler(isModalOpen || deleteModalOpen, handleEscapeClose);

    const effectiveCompanyId = companyIdOverride !== undefined && companyIdOverride !== ''
        ? companyIdOverride
        : internalCompanyId;

    // Fetch Departments for target company
    const fetchDepartments = useCallback(async (compId?: string) => {
        const targetCompanyId = compId !== undefined ? compId : effectiveCompanyId;
        if (!targetCompanyId) {
            setDepartments([]);
            setLoading(false);
            return;
        }

        try {
            setLoading(true);
            const res = await authenticatedFetch(`/api/department?view=all&company_id=${targetCompanyId}`, { cache: "no-store" });
            const data = await res.json();
            if (data && data.success) {
                setDepartments(data.data || []);
            } else {
                setDepartments([]);
            }
        } catch (error) {
            console.error("Error fetching departments:", error);
            setMessage("Error loading departments");
        } finally {
            setLoading(false);
        }
    }, [effectiveCompanyId]);

    // Fetch Companies if not provided via override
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

    useEffect(() => {
        if (!companyIdOverride) {
            fetchCompanies();
        }
    }, [companyIdOverride, fetchCompanies]);

    // Listen to company switched events across the app
    useEffect(() => {
        if (companyIdOverride !== undefined && companyIdOverride !== '') {
            return;
        }

        const handleCompanySwitched = (e: Event) => {
            const customEvent = e as CustomEvent<{ pr_company_id?: number | string; id?: number | string }>;
            const compId = customEvent.detail?.pr_company_id || customEvent.detail?.id;
            if (compId) {
                setInternalCompanyId(String(compId));
            }
        };

        window.addEventListener('company-switched', handleCompanySwitched as EventListener);
        return () => window.removeEventListener('company-switched', handleCompanySwitched as EventListener);
    }, [companyIdOverride]);

    // Trigger fetch on company or refreshTrigger change
    useEffect(() => {
        if (effectiveCompanyId) {
            fetchDepartments(effectiveCompanyId);
        } else if (!companyIdOverride) {
            setLoading(false);
        }
    }, [effectiveCompanyId, refreshTrigger, fetchDepartments, companyIdOverride]);

    const handleAddClick = () => {
        setIsEditMode(false);
        setFormData({
            pr_department_id: "",
            pr_company_id: effectiveCompanyId,
            pr_department_name: "",
            pr_department_description: "",
            pr_is_active: 1
        });
        setIsModalOpen(true);
        setTimeout(() => {
            formNameRef.current?.focus();
        }, 50);
    };

    const handleEditClick = (dept: Department) => {
        setIsEditMode(true);
        setFormData({
            pr_department_id: dept.pr_department_id,
            pr_company_id: dept.pr_company_id,
            pr_department_name: dept.pr_department_name,
            pr_department_description: dept.pr_department_description || "",
            pr_is_active: dept.pr_is_active
        });
        setIsModalOpen(true);
        setTimeout(() => {
            formNameRef.current?.focus();
        }, 50);
    };

    const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
        const { name, value } = e.target;
        let formattedValue = value;
        const formatter = getFormatter(name);
        if (formatter) {
            formattedValue = formatter(value);
        }
        setFormData(prev => ({
            ...prev,
            [name]: name === 'pr_is_active' ? parseInt(value, 10) : formattedValue
        }));
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();

        if (!formData.pr_department_name?.trim()) {
            await showAlert("Department Name is required.", "error");
            return;
        }

        setSubmitting(true);
        setMessage("");

        try {
            const res = await authenticatedFetch("/api/department", {
                method: isEditMode ? "PUT" : "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    ...formData,
                    pr_company_id: formData.pr_company_id || effectiveCompanyId
                }),
            });

            const data = await res.json();

            if (res.ok) {
                clearApiCache('/api/department');
                clearApiCache('/api/employee');
                setMessage(isEditMode ? "Department updated successfully!" : "Department created successfully!");
                setIsModalOpen(false);
                fetchDepartments(effectiveCompanyId);
                setTimeout(() => focusOnPrimary(), 100);
            } else {
                await showAlert(data.message || "Error saving department", "error");
            }
        } catch {
            await showAlert("Error saving department. Please try again.", "error");
        } finally {
            setSubmitting(false);
        }
    };

    const handleDelete = async () => {
        if (!deptToDelete) return;
        setSubmitting(true);

        try {
            const res = await authenticatedFetch(`/api/department?id=${deptToDelete}`, {
                method: "DELETE",
            });

            const data = await res.json();

            if (res.ok) {
                clearApiCache('/api/department');
                clearApiCache('/api/employee');
                setMessage("Department deleted successfully!");
                fetchDepartments(effectiveCompanyId);
                setDeleteModalOpen(false);
                setDeptToDelete(null);
                setTimeout(() => focusOnPrimary(), 100);
            } else {
                setDeleteModalOpen(false);
                await showAlert(data.message || data.sqlError || "Error deleting department", "error");
            }
        } catch {
            setDeleteModalOpen(false);
            await showAlert("Error deleting department. Please try again.", "error");
        } finally {
            setSubmitting(false);
        }
    };

    const memoizedTableRows = useMemo(() => {
        const filtered = departments.filter((dept) => {
            const query = searchQuery.toLowerCase().trim();
            if (!query) return true;
            return (
                dept.pr_department_name?.toLowerCase().includes(query) ||
                (dept.pr_department_description && dept.pr_department_description.toLowerCase().includes(query))
            );
        });

        return filtered.map((dept, index) => (
            <tr key={dept.pr_department_id} className="hover:bg-gray-50 transition-colors">
                <td className="px-4 py-4 whitespace-nowrap text-center font-medium text-gray-600 border-r border-gray-200 w-16">
                    {index + 1}
                </td>
                <td className="px-6 py-4 whitespace-nowrap font-medium text-gray-900 border-r border-gray-200">
                    {dept.pr_department_name}
                </td>
                <td className="px-6 py-4 text-gray-500 max-w-xs truncate border-r border-gray-200">
                    {dept.pr_department_description || "-"}
                </td>
                <td className="px-6 py-4 whitespace-nowrap border-r border-gray-200 text-center">
                    <span
                        className={`px-2 py-1 rounded-full text-xs font-semibold ${dept.pr_is_active
                            ? "bg-green-100 text-green-800"
                            : "bg-red-100 text-red-800"
                            }`}
                    >
                        {dept.pr_is_active ? "Active" : "Inactive"}
                    </span>
                </td>
                <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-center">
                    <div className="flex items-center justify-center gap-4">
                        {hasPermission('DEPARTMENT', 'edit') && (
                            <button
                                type="button"
                                onClick={() => handleEditClick(dept)}
                                className="p-1.5 rounded-lg text-blue-600 hover:bg-blue-100 transition duration-200"
                                title="Edit Department"
                            >
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                                </svg>
                            </button>
                        )}
                        {hasPermission('DEPARTMENT', 'delete') && (
                            <button
                                type="button"
                                onClick={() => {
                                    setDeptToDelete(dept.pr_department_id);
                                    setDeleteModalOpen(true);
                                }}
                                className="p-1.5 rounded-lg text-red-600 hover:bg-red-100 transition duration-200"
                                title="Delete Department"
                            >
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                </svg>
                            </button>
                        )}
                    </div>
                </td>
            </tr>
        ));
    }, [departments, hasPermission, searchQuery]);

    if (!hasPermission('DEPARTMENT', 'view')) {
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
                        <p className="text-gray-600">You don&apos;t have permission to view Departments.</p>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div
            id={embedded ? undefined : "main-content"}
            className={`${embedded ? 'p-3 sm:p-4 w-full' : 'min-h-screen px-4 py-6'} bg-white`}
        >
            <div>
                <div className="bg-white p-0">
                    {/* Header */}
                    <div className={`flex flex-col md:flex-row justify-between items-center ${embedded ? 'mb-3.5' : 'mb-6'} gap-3`}>
                        <div>
                            <h1 className={`${embedded ? 'text-xl' : 'text-2xl'} font-bold text-gray-800`}>Departments</h1>
                        </div>

                        <div className="flex flex-wrap items-center gap-3">
                            <input type="hidden" value={effectiveCompanyId ?? ""} />

                            {/* Search Input with magnifying glass Search Button */}
                            <div className="relative flex items-center">
                                <input
                                    type="text"
                                    value={searchQuery}
                                    onChange={(e) => setSearchQuery(e.target.value)}
                                    placeholder="Search departments..."
                                    className="pl-3.5 pr-10 py-2 border border-gray-300 rounded-md text-sm outline-none focus:ring focus:ring-blue-500/20 focus:border-blue-500 transition-all w-60"
                                />
                                <button
                                    type="button"
                                    className="absolute right-0 top-0 bottom-0 px-3 flex items-center justify-center text-gray-400 hover:text-blue-600 transition-colors"
                                    title="Search"
                                >
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                                    </svg>
                                </button>
                            </div>

                            {hasPermission('DEPARTMENT', 'create') && (
                                <>
                                    {showImportButton && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                if (onOpenImport) {
                                                    onOpenImport();
                                                } else {
                                                    router.push('/import?module=department&action=import');
                                                }
                                            }}
                                            className="border border-gray-300 text-gray-700 bg-white hover:bg-gray-50 px-4 py-2 rounded-lg font-semibold transition inline-flex items-center gap-1.5 shadow-2xs text-sm cursor-pointer"
                                            title="Import Departments from Excel"
                                        >
                                            <svg className="w-4 h-4 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                                            </svg>
                                            Import
                                        </button>
                                    )}

                                    <button
                                        type="button"
                                        onClick={handleAddClick}
                                        className="primary-action bg-blue-600 text-white px-6 py-2 rounded-lg font-semibold hover:bg-blue-700 transition inline-block shadow-sm cursor-pointer"
                                    >
                                        + Add
                                    </button>
                                </>
                            )}
                        </div>
                    </div>

                    {message && (
                        <div className={`mb-4 p-3 rounded ${message.includes("Error") ? "bg-red-100 text-red-700" : "bg-green-100 text-green-700"}`}>
                            {message}
                        </div>
                    )}

                    {/* Modern Add/Edit Modal */}
                    {isModalOpen && (
                        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm px-4 py-6">
                            <div
                                role="dialog"
                                aria-modal="true"
                                className="relative w-full max-w-2xl rounded-3xl bg-white shadow-2xl overflow-hidden animate-scaleIn"
                            >
                                {/* Header */}
                                <div className="bg-blue-100 px-6 py-5 flex items-center justify-between">
                                    <div>
                                        <h2 className="text-2xl font-bold text-gray-800">
                                            {isEditMode ? "Edit Department" : "Add Department"}
                                        </h2>
                                    </div>

                                    <button
                                        type="button"
                                        data-enter-skip="true"
                                        onClick={() => {
                                            setIsModalOpen(false);
                                            setTimeout(() => focusOnPrimary(), 100);
                                        }}
                                        className="w-10 h-10 rounded-full bg-white/20 hover:bg-white/30 transition flex items-center justify-center"
                                    >
                                        <svg
                                            className="w-5 h-5 text-red-500"
                                            fill="none"
                                            stroke="currentColor"
                                            viewBox="0 0 24 24"
                                        >
                                            <path
                                                strokeLinecap="round"
                                                strokeLinejoin="round"
                                                strokeWidth={2}
                                                d="M6 18L18 6M6 6l12 12"
                                            />
                                        </svg>
                                    </button>
                                </div>

                                {/* Form */}
                                <form
                                    onSubmit={handleSubmit}
                                    className="bg-gray-50 p-6 space-y-5"
                                >
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                                        {/* Department Name */}
                                        <div>
                                            <label className="block text-sm font-semibold text-gray-700 mb-2">
                                                Department Name
                                            </label>

                                            <input
                                                ref={formNameRef}
                                                type="text"
                                                name="pr_department_name"
                                                value={formData.pr_department_name ?? ""}
                                                onChange={handleChange}
                                                required
                                                placeholder="Enter department name"
                                                className="w-full px-4 py-3 rounded-xl border border-gray-300 bg-white outline-none transition-all duration-200 focus:border-blue-500 focus:ring-4 focus:ring-blue-100"
                                            />
                                        </div>

                                        {/* Status */}
                                        <div>
                                            <label className="block text-sm font-semibold text-gray-700 mb-2">
                                                Status
                                            </label>

                                            <select
                                                name="pr_is_active"
                                                value={formData.pr_is_active ?? 1}
                                                onChange={handleChange}
                                                className="w-full px-4 py-3 rounded-xl border border-gray-300 bg-white outline-none transition-all duration-200 focus:border-blue-500 focus:ring-4 focus:ring-blue-100"
                                            >
                                                <option value={1}>Active</option>
                                                <option value={0}>Inactive</option>
                                            </select>
                                        </div>
                                    </div>

                                    {/* Description */}
                                    <div>
                                        <label className="block text-sm font-semibold text-gray-700 mb-2">
                                            Description
                                        </label>

                                        <textarea
                                            name="pr_department_description"
                                            value={formData.pr_department_description ?? ""}
                                            onChange={handleChange}
                                            rows={4}
                                            placeholder="Enter description"
                                            className="w-full px-4 py-3 rounded-xl border border-gray-300 bg-white outline-none resize-none transition-all duration-200 focus:border-blue-500 focus:ring-4 focus:ring-blue-100"
                                        />
                                    </div>

                                    {/* Buttons */}
                                    <div className="flex justify-end gap-4 pt-2">
                                        <button
                                            type="button"
                                            data-enter-skip="true"
                                            onClick={() => {
                                                setIsModalOpen(false);
                                                setTimeout(() => focusOnPrimary(), 100);
                                            }}
                                            className="px-6 py-3 rounded-xl border border-gray-300 bg-white text-gray-700 font-semibold hover:bg-gray-100 transition"
                                        >
                                            Cancel
                                        </button>

                                        <button
                                            type="submit"
                                            disabled={submitting}
                                            className="px-8 py-3 rounded-xl bg-blue-600 text-white font-semibold shadow-lg hover:bg-blue-700 transition disabled:opacity-50"
                                        >
                                            {submitting
                                                ? "Saving..."
                                                : isEditMode
                                                    ? "Update"
                                                    : "Create"}
                                        </button>
                                    </div>
                                </form>
                            </div>
                        </div>
                    )}

                    {/* Inline Delete Confirmation */}
                    {deleteModalOpen && (
                        <div className="mb-6 border border-red-200 rounded-lg bg-red-50 p-5">
                            <div className="flex items-center gap-3 mb-3">
                                <div className="w-10 h-10 bg-red-100 rounded-full flex items-center justify-center flex-shrink-0 text-red-600">
                                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
                                    </svg>
                                </div>
                                <div>
                                    <h3 className="text-lg font-bold text-gray-900">Delete Department</h3>
                                    <p className="text-gray-600 text-sm">Are you sure? This action cannot be undone.</p>
                                </div>
                            </div>
                            <div className="flex gap-3">
                                <button
                                    type="button"
                                    onClick={handleDelete}
                                    disabled={submitting}
                                    className="bg-red-600 text-white font-bold px-6 py-2 rounded-lg hover:bg-red-700 transition-colors disabled:opacity-50"
                                >
                                    {submitting ? "Deleting..." : "Yes, Delete"}
                                </button>
                                <button
                                    type="button"
                                    data-enter-skip="true"
                                    onClick={() => {
                                        setDeleteModalOpen(false);
                                        setDeptToDelete(null);
                                        setTimeout(() => focusOnPrimary(), 100);
                                    }}
                                    className="px-6 py-2 bg-white border border-gray-300 text-gray-700 font-bold rounded-lg hover:bg-gray-100 transition-colors"
                                >
                                    Cancel
                                </button>
                            </div>
                        </div>
                    )}

                    {/* Table */}
                    {loading ? (
                        <div className="flex flex-col items-center justify-center min-h-[200px] w-full">
                            <div className="w-10 h-10 border-4 border-gray-200 border-t-blue-600 rounded-full animate-spin"></div>
                            <p className="mt-4 text-sm font-semibold text-gray-500 animate-pulse">Loading departments...</p>
                        </div>
                    ) : (!companyIdOverride && companies.length === 0) ? (
                        <div className="text-center py-12 bg-gray-50 rounded-lg">
                            <p className="text-gray-500">No company found. Please create a company first.</p>
                            <button
                                type="button"
                                onClick={() => router.push("/company/create")}
                                className="mt-4 text-blue-600 font-semibold hover:text-blue-800"
                            >
                                Go to Create Company
                            </button>
                        </div>
                    ) : departments.length === 0 ? (
                        <div className="text-center py-12 rounded-lg">
                            <p className="text-gray-500">No departments found for the selected company.</p>
                        </div>
                    ) : (
                        <>
                            <div className="hidden md:block overflow-x-auto border border-gray-200 rounded-lg">
                                <table className="w-full">
                                    <thead className="bg-gray-50">
                                        <tr>
                                            <th className="px-4 py-3 text-center text-xs font-medium text-gray-500 uppercase tracking-wider border-r border-gray-200 w-16">S.No</th>
                                            <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider border-r border-gray-200">Name</th>
                                            <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider border-r border-gray-200">Description</th>
                                            <th className="px-6 py-3 text-center text-xs font-medium text-gray-500 uppercase tracking-wider border-r border-gray-200">Status</th>
                                            <th className="px-6 py-3 text-center text-xs font-medium text-gray-500 uppercase tracking-wider">Actions</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-200">
                                        {memoizedTableRows}
                                    </tbody>
                                </table>
                            </div>

                            {/* Mobile Card Layout */}
                            <div className="block md:hidden space-y-3">
                                {departments.filter((dept) => {
                                    const query = searchQuery.toLowerCase().trim();
                                    if (!query) return true;
                                    return (
                                        dept.pr_department_name?.toLowerCase().includes(query) ||
                                        (dept.pr_department_description && dept.pr_department_description.toLowerCase().includes(query))
                                    );
                                }).map((dept) => (
                                    <div key={`mob-dept-${dept.pr_department_id}`} className="bg-white border border-gray-200 rounded-xl p-4 shadow-sm space-y-2">
                                        <div className="flex justify-between items-start">
                                            <div>
                                                <h4 className="font-bold text-gray-900 text-base">{dept.pr_department_name}</h4>
                                            </div>
                                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${dept.pr_is_active ? "bg-green-100 text-green-800" : "bg-red-100 text-red-800"}`}>
                                                {dept.pr_is_active ? "Active" : "Inactive"}
                                            </span>
                                        </div>
                                        {dept.pr_department_description && (
                                            <p className="text-xs text-gray-600 line-clamp-2">{dept.pr_department_description}</p>
                                        )}
                                        <div className="flex justify-end gap-2 pt-2 border-t border-gray-100">
                                            {hasPermission('DEPARTMENT', 'edit') && (
                                                <button
                                                    type="button"
                                                    onClick={() => handleEditClick(dept)}
                                                    className="px-3 py-1 bg-blue-50 text-blue-600 font-bold rounded-lg text-xs hover:bg-blue-100 transition"
                                                >
                                                    Edit
                                                </button>
                                            )}
                                            {hasPermission('DEPARTMENT', 'delete') && (
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setDeptToDelete(dept.pr_department_id);
                                                        setDeleteModalOpen(true);
                                                    }}
                                                    className="px-3 py-1 bg-red-50 text-red-600 font-bold rounded-lg text-xs hover:bg-red-100 transition"
                                                >
                                                    Delete
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </>
                    )}
                </div>
            </div>
            <InputFocusFix />
        </div>
    );
}
