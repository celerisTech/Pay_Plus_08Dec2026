"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import { usePermissions } from "@/lib/auth/PermissionsContext";
import InputFocusFix from "@/components/InputFocusFix";
import { focusOnPrimary } from "@/lib/utils/fixInputFocus";
import { authenticatedFetch } from "@/app/utils/authHelper";

export interface PermissionType {
    pr_permission_id: number;
    pr_company_id: number;
    pr_permission_code: string;
    pr_permission_name: string;
    pr_company_name: string;
    pr_max_minutes_per_month: number;
    pr_max_count_per_month: number;
    pr_is_active: number;
}

interface Company {
    pr_company_id: number | string;
    pr_company_name: string;
}

export interface PermissionMasterViewProps {
    companyIdOverride?: string;
    embedded?: boolean;
    refreshTrigger?: number;
}

export default function PermissionMasterView({
    companyIdOverride,
    embedded = false,
    refreshTrigger = 0,
}: PermissionMasterViewProps) {
    const { hasPermission } = usePermissions();
    const router = useRouter();
    const [permissions, setPermissions] = useState<PermissionType[]>([]);
    const [companies, setCompanies] = useState<Company[]>([]);
    const [selectedCompanyId, setSelectedCompanyId] = useState<string>(companyIdOverride || "");
    const [loading, setLoading] = useState(true);
    const [message, setMessage] = useState("");
    const [messageType, setMessageType] = useState<"success" | "error">("success");

    // Modal & Form State
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [isEditing, setIsEditing] = useState(false);
    const [deleteModalOpen, setDeleteModalOpen] = useState(false);
    const [idToDelete, setIdToDelete] = useState<number | null>(null);
    const [nameToDelete, setNameToDelete] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const formCodeRef = useRef<HTMLInputElement>(null);

    const [formData, setFormData] = useState({
        pr_permission_id: 0,
        pr_company_id: companyIdOverride || "",
        pr_permission_code: "",
        pr_permission_name: "",
        pr_max_minutes_per_month: 0,
        pr_max_count_per_month: 0,
        pr_is_active: 1,
    });

    const effectiveCompanyId = companyIdOverride || selectedCompanyId;

    const handleCloseModal = useCallback(() => {
        setIsModalOpen(false);
    }, []);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                if (deleteModalOpen) {
                    setDeleteModalOpen(false);
                    setIdToDelete(null);
                    setNameToDelete("");
                } else if (isModalOpen) {
                    handleCloseModal();
                } else if (!embedded) {
                    router.push("/");
                }
            }
        };

        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [router, isModalOpen, deleteModalOpen, embedded, handleCloseModal]);

    const fetchCompanies = useCallback(async () => {
        try {
            const res = await authenticatedFetch("/api/company");
            const data = await res.json();
            if (res.ok) {
                const list: Company[] = data.data || [];
                setCompanies(list);
                if (!companyIdOverride && !selectedCompanyId && list.length > 0) {
                    setSelectedCompanyId(String(list[0].pr_company_id));
                }
            }
        } catch (err) {
            console.error("Failed to fetch companies:", err);
        }
    }, [companyIdOverride, selectedCompanyId]);

    const fetchPermissions = useCallback(async () => {
        try {
            setLoading(true);
            let url = "/api/permission-master";
            if (effectiveCompanyId) {
                url += `?company_id=${effectiveCompanyId}&view=all`;
            } else {
                url += `?view=all`;
            }
            const res = await authenticatedFetch(url);
            const data = await res.json();
            if (data.success) {
                setPermissions(data.data || []);
            } else {
                setMessageType("error");
                setMessage("Failed to load permissions: " + data.message);
            }
        } catch (error) {
            console.error("Error fetching permissions:", error);
            setMessageType("error");
            setMessage("Error loading permissions");
        } finally {
            setLoading(false);
        }
    }, [effectiveCompanyId]);

    useEffect(() => {
        fetchCompanies();
    }, [fetchCompanies]);

    useEffect(() => {
        fetchPermissions();
    }, [fetchPermissions, refreshTrigger]);

    if (!hasPermission("PERMISSION_MASTER", "view")) {
        return <div className="p-8 text-center text-red-500 font-bold">Access Denied</div>;
    }

    const handleFormKeyDown = (e: React.KeyboardEvent<HTMLFormElement>) => {
        if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") {
            const form = e.currentTarget;
            const index = Array.from(form.elements).indexOf(e.target as Element);
            if (index > -1) {
                const nextElement = form.elements[index + 1] as HTMLElement;
                if (nextElement && (nextElement.tagName === "INPUT" || nextElement.tagName === "SELECT" || nextElement.tagName === "BUTTON")) {
                    e.preventDefault();
                    nextElement.focus();
                }
            }
        }
    };

    const handleOpenModal = (perm?: PermissionType) => {
        setMessage("");
        if (perm) {
            setIsEditing(true);
            setFormData({
                pr_permission_id: perm.pr_permission_id,
                pr_company_id: String(perm.pr_company_id),
                pr_permission_code: perm.pr_permission_code,
                pr_permission_name: perm.pr_permission_name,
                pr_max_minutes_per_month: perm.pr_max_minutes_per_month,
                pr_max_count_per_month: perm.pr_max_count_per_month,
                pr_is_active: perm.pr_is_active,
            });
        } else {
            setIsEditing(false);
            setFormData({
                pr_permission_id: 0,
                pr_company_id: effectiveCompanyId,
                pr_permission_code: "",
                pr_permission_name: "",
                pr_max_minutes_per_month: 0,
                pr_max_count_per_month: 0,
                pr_is_active: 1,
            });
        }
        setIsModalOpen(true);
        setTimeout(() => formCodeRef.current?.focus(), 50);
    };

    const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        const { name, value } = e.target;
        setFormData((prev) => ({
            ...prev,
            [name]: name === "pr_is_active" ? parseInt(value, 10) : value,
        }));
    };

    const handleNumericChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const { name, value } = e.target;
        const cleanValue = value.replace(/\D/g, "");
        const numericValue = cleanValue === "" ? 0 : parseInt(cleanValue, 10);

        setFormData((prev) => ({
            ...prev,
            [name]: numericValue,
        }));
    };

    const handleFocus = (e: React.FocusEvent<HTMLInputElement>) => {
        e.target.select();
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setSubmitting(true);
        try {
            const method = isEditing ? "PUT" : "POST";
            const payload = {
                ...formData,
                pr_created_by: "Admin",
                pr_modified_by: "Admin",
            };

            const res = await authenticatedFetch("/api/permission-master", {
                method,
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
            });

            const result = await res.json();

            if (result.success) {
                setMessageType("success");
                setMessage(isEditing ? "Permission updated successfully!" : "Permission created successfully!");
                handleCloseModal();
                fetchPermissions();

                setTimeout(() => {
                    focusOnPrimary();
                }, 100);
            } else {
                setMessageType("error");
                setMessage("Error: " + result.message);
            }
        } catch (error) {
            console.error("Error saving permission:", error);
            setMessageType("error");
            setMessage("Error saving permission");
        } finally {
            setSubmitting(false);
        }
    };

    const handleDelete = async () => {
        if (!idToDelete) return;
        setSubmitting(true);
        try {
            const res = await authenticatedFetch(`/api/permission-master?id=${idToDelete}`, {
                method: "DELETE",
            });
            const result = await res.json();

            if (result.success) {
                setMessageType("success");
                setMessage("Permission deleted successfully!");
                fetchPermissions();
                setDeleteModalOpen(false);
                setIdToDelete(null);
                setNameToDelete("");

                setTimeout(() => {
                    focusOnPrimary();
                }, 100);
            } else {
                setMessageType("error");
                setMessage("Error: " + result.message);
                setDeleteModalOpen(false);
            }
        } catch {
            setMessageType("error");
            setMessage("Error deleting permission");
            setDeleteModalOpen(false);
        } finally {
            setSubmitting(false);
        }
    };

    const activeCompanyName =
        companies.find((c) => String(c.pr_company_id) === String(effectiveCompanyId))?.pr_company_name ||
        companies[0]?.pr_company_name ||
        "Loading...";

    return (
        <div
            id={embedded ? undefined : "main-content"}
            className={`${embedded ? "p-3 sm:p-4 w-full" : "min-h-screen p-4 md:p-8"} bg-white`}
        >
            <div className="w-full">
                <div className="bg-white p-0">
                    {/* Header matching other Master views */}
                    <div className={`flex flex-col md:flex-row justify-between items-center ${embedded ? "mb-3.5" : "mb-6"} gap-3`}>
                        <div>
                            <h1 className={`${embedded ? "text-xl" : "text-2xl"} font-bold text-gray-900`}>
                                Permission Master
                            </h1>
                        </div>

                        <div className="flex flex-wrap items-center gap-3">
                            {!embedded && (
                                <div className="px-3.5 py-1.5 border border-gray-300 rounded-lg bg-gray-50 text-xs font-semibold text-gray-700 shadow-2xs">
                                    {activeCompanyName}
                                </div>
                            )}
                            <input type="hidden" value={effectiveCompanyId ?? ""} />

                            {hasPermission("PERMISSION_MASTER", "create") ? (
                                <button
                                    type="button"
                                    onClick={() => handleOpenModal()}
                                    className="primary-action bg-blue-600 hover:bg-blue-700 text-white px-5 py-2 rounded-lg font-semibold transition shadow-sm cursor-pointer text-sm inline-flex items-center gap-1.5"
                                >
                                    + Add Permission Type
                                </button>
                            ) : (
                                <div className="px-3 py-1.5 bg-red-50 text-red-600 border border-red-100 text-xs font-bold rounded-lg uppercase">
                                    Read Only
                                </div>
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
                                            {isEditing ? "Edit Permission" : "Add New Permission"}
                                        </h2>
                                        <p className="text-xs text-gray-500 mt-0.5">
                                            {isEditing ? "Update existing permission rules" : "Define a new category of permission"}
                                        </p>
                                    </div>
                                    <button
                                        type="button"
                                        data-enter-skip="true"
                                        onClick={() => {
                                            handleCloseModal();
                                            setTimeout(() => focusOnPrimary(), 100);
                                        }}
                                        className="text-gray-400 hover:text-gray-600 p-2 rounded-lg hover:bg-gray-100 transition cursor-pointer"
                                    >
                                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                        </svg>
                                    </button>
                                </div>

                                <form onSubmit={handleSubmit} onKeyDown={handleFormKeyDown} className="p-6 space-y-4 overflow-y-auto">
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                        <div>
                                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                                                Company
                                            </label>
                                            <div className="w-full px-4 py-2 bg-gray-50 border border-gray-200 rounded-lg text-gray-700 font-medium text-sm">
                                                {activeCompanyName}
                                            </div>
                                            <input type="hidden" name="pr_company_id" value={formData.pr_company_id} />
                                        </div>

                                        <div>
                                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                                                Permission Code <span className="text-red-500">*</span>
                                            </label>
                                            <input
                                                ref={formCodeRef}
                                                type="text"
                                                name="pr_permission_code"
                                                value={formData.pr_permission_code}
                                                onChange={handleChange}
                                                required
                                                placeholder="e.g. SL"
                                                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white text-sm font-medium uppercase"
                                            />
                                        </div>

                                        <div className="md:col-span-2">
                                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                                                Permission Name <span className="text-red-500">*</span>
                                            </label>
                                            <input
                                                type="text"
                                                name="pr_permission_name"
                                                value={formData.pr_permission_name}
                                                onChange={handleChange}
                                                required
                                                placeholder="e.g. Short Leave"
                                                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white text-sm font-medium"
                                            />
                                        </div>

                                        <div>
                                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                                                Max Minutes / Month
                                            </label>
                                            <input
                                                type="text"
                                                inputMode="numeric"
                                                name="pr_max_minutes_per_month"
                                                value={formData.pr_max_minutes_per_month}
                                                onChange={handleNumericChange}
                                                onFocus={handleFocus}
                                                placeholder="0"
                                                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white text-sm font-medium"
                                            />
                                        </div>

                                        <div>
                                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                                                Max Count / Month
                                            </label>
                                            <input
                                                type="text"
                                                inputMode="numeric"
                                                name="pr_max_count_per_month"
                                                value={formData.pr_max_count_per_month}
                                                onChange={handleNumericChange}
                                                onFocus={handleFocus}
                                                placeholder="0"
                                                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white text-sm font-medium"
                                            />
                                        </div>

                                        <div className="md:col-span-2">
                                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                                                Status
                                            </label>
                                            <select
                                                name="pr_is_active"
                                                value={formData.pr_is_active}
                                                onChange={handleChange}
                                                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white text-sm font-medium"
                                            >
                                                <option value={1}>Active</option>
                                                <option value={0}>Inactive</option>
                                            </select>
                                        </div>
                                    </div>

                                    <div className="flex justify-end gap-3 pt-3 border-t border-gray-100">
                                        <button
                                            type="button"
                                            data-enter-skip="true"
                                            onClick={() => {
                                                handleCloseModal();
                                                setTimeout(() => focusOnPrimary(), 100);
                                            }}
                                            className="px-5 py-2.5 rounded-xl border border-gray-300 text-gray-700 text-sm font-semibold hover:bg-gray-50 transition cursor-pointer"
                                        >
                                            Cancel
                                        </button>
                                        <button
                                            type="submit"
                                            disabled={submitting}
                                            className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-sm font-semibold shadow-sm transition disabled:opacity-50 cursor-pointer"
                                        >
                                            {submitting ? "Saving..." : isEditing ? "Update Permission" : "Create Permission"}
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
                                <h3 className="text-lg font-bold text-gray-900 mb-2">Delete Permission</h3>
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
                                        className="px-5 py-2.5 rounded-xl border border-gray-300 text-gray-700 font-semibold hover:bg-gray-50 transition text-sm cursor-pointer"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handleDelete}
                                        disabled={submitting}
                                        className="px-5 py-2.5 bg-red-600 hover:bg-red-700 text-white font-semibold rounded-xl transition text-sm shadow-sm disabled:opacity-50 cursor-pointer"
                                    >
                                        {submitting ? "Deleting..." : "Yes, Delete"}
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Table View matching other Master views */}
                    {loading ? (
                        <div className="flex flex-col items-center justify-center min-h-[200px] w-full">
                            <div className="w-10 h-10 border-4 border-gray-200 border-t-blue-600 rounded-full animate-spin"></div>
                            <p className="mt-4 text-sm font-semibold text-gray-500 animate-pulse">Loading permissions...</p>
                        </div>
                    ) : permissions.length === 0 ? (
                        <div className="text-center py-12 border border-gray-200 rounded-xl text-sm text-gray-500">
                            No permission types found.
                        </div>
                    ) : (
                        <>
                            <div className="hidden md:block overflow-x-auto border border-gray-200 rounded-xl shadow-2xs">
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
                                                Max Mins / Month
                                            </th>
                                            <th className="px-4 py-3.5 text-center text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                                                Max Count / Month
                                            </th>
                                            <th className="px-4 py-3.5 text-center text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                                                Status
                                            </th>
                                            <th className="px-4 py-3.5 text-center text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                                                Actions
                                            </th>
                                        </tr>
                                    </thead>
                                    <tbody className="bg-white divide-y divide-gray-200">
                                        {permissions.map((perm, index) => (
                                            <tr key={perm.pr_permission_id} className="divide-x divide-gray-200 hover:bg-gray-50/70 transition-colors">
                                                <td className="px-4 py-3 whitespace-nowrap text-center font-medium text-gray-600 w-14">
                                                    {index + 1}
                                                </td>
                                                <td className="px-4 py-3 whitespace-nowrap font-mono text-xs font-semibold text-gray-700">
                                                    {perm.pr_permission_code}
                                                </td>
                                                <td className="px-4 py-3 whitespace-nowrap font-medium text-gray-900">
                                                    {perm.pr_permission_name}
                                                </td>
                                                <td className="px-4 py-3 whitespace-nowrap text-center text-gray-700">
                                                    {perm.pr_max_minutes_per_month}
                                                </td>
                                                <td className="px-4 py-3 whitespace-nowrap text-center text-gray-700">
                                                    {perm.pr_max_count_per_month}
                                                </td>
                                                <td className="px-4 py-3 whitespace-nowrap text-center">
                                                    <span
                                                        className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                                                            perm.pr_is_active ? "bg-green-100 text-green-800" : "bg-red-100 text-red-800"
                                                        }`}
                                                    >
                                                        {perm.pr_is_active ? "Active" : "Inactive"}
                                                    </span>
                                                </td>
                                                <td className="px-4 py-3 whitespace-nowrap text-sm font-medium text-center">
                                                    <div className="flex items-center justify-center gap-2">
                                                        {hasPermission("PERMISSION_MASTER", "edit") && (
                                                            <button
                                                                type="button"
                                                                onClick={() => handleOpenModal(perm)}
                                                                className="p-1.5 rounded-lg text-blue-600 hover:bg-blue-50 transition cursor-pointer"
                                                                title="Edit Permission"
                                                            >
                                                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                                                                </svg>
                                                            </button>
                                                        )}
                                                        {hasPermission("PERMISSION_MASTER", "delete") && (
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    setIdToDelete(perm.pr_permission_id);
                                                                    setNameToDelete(perm.pr_permission_name);
                                                                    setDeleteModalOpen(true);
                                                                }}
                                                                className="p-1.5 rounded-lg text-red-600 hover:bg-red-50 transition cursor-pointer"
                                                                title="Delete Permission"
                                                            >
                                                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                                                </svg>
                                                            </button>
                                                        )}
                                                    </div>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>

                            {/* Mobile Card List */}
                            <div className="block md:hidden divide-y divide-gray-200 border border-gray-200 rounded-xl">
                                {permissions.map((perm) => (
                                    <div key={perm.pr_permission_id} className="p-4 space-y-2">
                                        <div className="flex items-center justify-between">
                                            <div>
                                                <span className="font-bold text-gray-900 text-sm">{perm.pr_permission_name}</span>
                                                <span className="ml-2 font-mono text-xs text-gray-500">({perm.pr_permission_code})</span>
                                            </div>
                                            <span
                                                className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                                                    perm.pr_is_active ? "bg-green-100 text-green-800" : "bg-red-100 text-red-800"
                                                }`}
                                            >
                                                {perm.pr_is_active ? "Active" : "Inactive"}
                                            </span>
                                        </div>
                                        <div className="text-xs text-gray-600 flex justify-between bg-gray-50 p-2 rounded">
                                            <span>Max Mins: {perm.pr_max_minutes_per_month}</span>
                                            <span>Max Count: {perm.pr_max_count_per_month}</span>
                                        </div>
                                        <div className="flex justify-end gap-3 pt-1">
                                            {hasPermission("PERMISSION_MASTER", "edit") && (
                                                <button type="button" onClick={() => handleOpenModal(perm)} className="text-xs text-blue-600 font-semibold">
                                                    Edit
                                                </button>
                                            )}
                                            {hasPermission("PERMISSION_MASTER", "delete") && (
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setIdToDelete(perm.pr_permission_id);
                                                        setNameToDelete(perm.pr_permission_name);
                                                        setDeleteModalOpen(true);
                                                    }}
                                                    className="text-xs text-red-600 font-semibold"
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
