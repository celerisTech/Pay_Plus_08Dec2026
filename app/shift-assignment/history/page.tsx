"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useModal } from "@/components/ModalProvider";
import { usePermissions } from "@/lib/auth/PermissionsContext";
import { authenticatedFetch } from "@/app/utils/authHelper";
import { matchesEmployeeFilter, getEmployeeDisplayName } from "@/lib/utils/employeeFilter";


interface Shift {
    pr_shift_id: string;
    pr_shift_name: string;
}

interface ShiftAssignmentHistory {
    pr_shift_assignment_id: string;
    pr_employee_id: string;
    pr_company_id?: string;
    pr_employee_code: string;
    pr_business_id: string;
    pr_first_name: string;
    pr_middle_name?: string;
    pr_last_name: string;
    pr_shift_id: string;
    pr_shift_name: string;
    pr_from_date: string;
    pr_to_date: string;
    pr_is_temporary: boolean;
    pr_is_active: boolean;
    pr_created_at: string;
    pr_created_by?: string;
    pr_department_id?: string;
    is_completed: boolean;
}

export default function ShiftAssignmentHistoryPage() {
    const { showConfirm } = useModal();
    const router = useRouter();
    const { hasPermission } = usePermissions();

    const [assignmentHistory, setAssignmentHistory] = useState<ShiftAssignmentHistory[]>([]);
    const [shifts, setShifts] = useState<Shift[]>([]);
    const [companies, setCompanies] = useState<Array<{ pr_company_id: string; pr_company_name: string }>>([]);
    const [departments, setDepartments] = useState<Array<{ pr_department_id: string; pr_department_name: string }>>([]);
    const [loading, setLoading] = useState(true);
    const [selectedAssignments, setSelectedAssignments] = useState<Set<string>>(new Set());

    // History filters
    const [historySearchTerm, setHistorySearchTerm] = useState("");
    const [historyStatusFilter, setHistoryStatusFilter] = useState<"all" | "active" | "completed">("all");
    const [historyShiftFilter, setHistoryShiftFilter] = useState("");
    const [historyCompanyFilter, setHistoryCompanyFilter] = useState("");
    const [historyDepartmentFilter, setHistoryDepartmentFilter] = useState("");

    // Edit modal state
    const [editingAssignment, setEditingAssignment] = useState<ShiftAssignmentHistory | null>(null);
    const [editFormData, setEditFormData] = useState({
        pr_shift_id: "",
        pr_from_date: "",
        pr_to_date: "",
        pr_is_temporary: false,
    });
    const [message, setMessage] = useState("");
    const [messageType, setMessageType] = useState<"success" | "error" | "info">("info");
    const [showPopup, setShowPopup] = useState(false);

    useEffect(() => {
        fetchData();
    }, []);

    // Handle ESC key to close modal
    useEffect(() => {
        const handleEsc = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && editingAssignment) {
                setEditingAssignment(null);
            }
        };
        window.addEventListener('keydown', handleEsc);
        return () => window.removeEventListener('keydown', handleEsc);
    }, [editingAssignment]);

    const fetchData = async () => {
        try {
            setLoading(true);

            // Fetch active shifts for filter
            const shiftsRes = await authenticatedFetch("/api/shift?active=1");
            const shiftsData = await shiftsRes.json();
            if (shiftsData.success) {
                setShifts(shiftsData.data || []);
            }

            // Fetch companies for filter
            const companyRes = await authenticatedFetch("/api/company");
            const companyData = await companyRes.json();
            if (companyData.success) {
                const companyList = companyData.data || [];
                setCompanies(companyList);
                // Auto-select first company (single company mode)
                if (companyList.length > 0) {
                    setHistoryCompanyFilter(String(companyList[0].pr_company_id));
                }
            }

            // Fetch departments for filter
            const deptRes = await authenticatedFetch("/api/department");
            const deptData = await deptRes.json();
            if (deptData.success) {
                setDepartments(deptData.data || []);
            }

            // Fetch shift assignment history
            const historyRes = await authenticatedFetch("/api/shift-assignment?history=1");
            const historyData = await historyRes.json();
            if (historyData.success) {
                const history = historyData.data || [];
                setAssignmentHistory(history);
                // Debug: Log first assignment to check company_id
                if (history.length > 0) {
                    console.log("Sample assignment:", {
                        employee: history[0].pr_employee_id,
                        company_id: history[0].pr_company_id
                    });
                }
            }
        } catch (error) {
            console.error("Error fetching data:", error);
        } finally {
            setLoading(false);
        }
    };

    // Filter history based on search and filters
    const filteredHistory = assignmentHistory.filter(assignment => {
        // Company filter - check if company_id matches (handle both string and numeric cases)
        const matchesCompany = historyCompanyFilter === "" ||
            !assignment.pr_company_id ||
            String(assignment.pr_company_id) === String(historyCompanyFilter);
            
        // Department filter
        const matchesDepartment = historyDepartmentFilter === "" ||
            (assignment.pr_department_id && String(assignment.pr_department_id) === String(historyDepartmentFilter));

        // Search filter
        const matchesSearch = historySearchTerm === "" ||
            matchesEmployeeFilter(assignment, historySearchTerm) ||
            assignment.pr_shift_name.toLowerCase().includes(historySearchTerm.toLowerCase());

        // Status filter
        const matchesStatus = historyStatusFilter === "all" ||
            (historyStatusFilter === "active" && !assignment.is_completed && assignment.pr_is_active) ||
            (historyStatusFilter === "completed" && (assignment.is_completed || !assignment.pr_is_active));

        // Shift filter
        const matchesShift = historyShiftFilter === "" || String(assignment.pr_shift_id) === String(historyShiftFilter);

        return matchesCompany && matchesDepartment && matchesSearch && matchesStatus && matchesShift;
    });

    const filteredActiveAssignments = filteredHistory.filter(a => !a.is_completed && a.pr_is_active);
    const filteredCompletedAssignments = filteredHistory.filter(a => a.is_completed || !a.pr_is_active);

    const showMessage = (msg: string, type: "success" | "error" | "info" = "info") => {
        setMessage(msg);
        setMessageType(type);
        setShowPopup(true);
        setTimeout(() => {
            setShowPopup(false);
        }, type === "error" ? 7000 : 5000);
    };

    const formatDateForInput = (dateValue: any): string => {
        if (!dateValue) return '';

        // Convert to string first
        const dateString = String(dateValue);

        // Debug: Log what we're receiving
        console.log('formatDateForInput received:', dateValue, 'as string:', dateString);

        // If already in YYYY-MM-DD format (exact match) - this is what we expect from database
        const dateMatch = dateString.match(/^(\d{4}-\d{2}-\d{2})/);
        if (dateMatch) {
            return dateMatch[1];
        }

        // If it's a Date object, extract the date part without timezone conversion
        if (dateValue instanceof Date) {
            const year = dateValue.getFullYear();
            const month = String(dateValue.getMonth() + 1).padStart(2, '0');
            const day = String(dateValue.getDate()).padStart(2, '0');
            return `${year}-${month}-${day}`;
        }

        // Last resort: return empty to prevent wrong dates
        console.warn('Unexpected date format:', dateValue, 'type:', typeof dateValue);
        return '';
    };

    const handleEdit = (assignment: ShiftAssignmentHistory, e: React.MouseEvent) => {
        e.stopPropagation(); // Prevent row click

        // Debug: Log the assignment data
        console.log('Editing assignment:', {
            pr_from_date: assignment.pr_from_date,
            pr_to_date: assignment.pr_to_date,
            from_date_type: typeof assignment.pr_from_date,
            to_date_type: typeof assignment.pr_to_date,
        });

        setEditingAssignment(assignment);

        const fromDate = formatDateForInput(assignment.pr_from_date);
        const toDate = formatDateForInput(assignment.pr_to_date);

        console.log('Formatted dates:', { fromDate, toDate });

        setEditFormData({
            pr_shift_id: assignment.pr_shift_id,
            pr_from_date: fromDate,
            pr_to_date: toDate,
            pr_is_temporary: !!assignment.pr_is_temporary,
        });
    };

    const handleDelete = async (assignmentId: string, employeeName: string, e: React.MouseEvent) => {
        e.stopPropagation(); // Prevent row click
        if (!(await showConfirm(`Are you sure you want to delete the shift assignment for "${employeeName}"? This action cannot be undone.`))) {
            return;
        }

        try {
            const res = await authenticatedFetch(`/api/shift-assignment?id=${assignmentId}`, {
                method: 'DELETE',
            });

            const data = await res.json();

            if (res.ok && data.success) {
                showMessage("Shift assignment deleted successfully", "success");
                fetchData();
            } else {
                showMessage(data.message || "Error deleting assignment", "error");
            }
        } catch (error) {
            console.error("Error deleting assignment:", error);
            showMessage("Error deleting assignment", "error");
        }
    };

    const handleDeleteAll = async () => {
        if (selectedAssignments.size === 0) return;
        
        const assignmentsToDelete = filteredHistory.filter(a => selectedAssignments.has(a.pr_shift_assignment_id));

        if (assignmentsToDelete.length === 0) return;
        
        const actionText = `the ${assignmentsToDelete.length} selected`;

        if (!(await showConfirm(`Are you sure you want to delete ${actionText} shift assignments? This action cannot be undone.`))) {
            return;
        }

        try {
            setLoading(true);
            let successCount = 0;
            let errorCount = 0;

            for (const assignment of assignmentsToDelete) {
                const res = await authenticatedFetch(`/api/shift-assignment?id=${assignment.pr_shift_assignment_id}`, {
                    method: 'DELETE',
                });
                if (res.ok) {
                    successCount++;
                } else {
                    errorCount++;
                }
            }

            if (errorCount === 0) {
                showMessage(`Successfully deleted ${successCount} assignments`, "success");
            } else {
                showMessage(`Deleted ${successCount} assignments. Failed to delete ${errorCount}.`, "error");
            }
            
            setSelectedAssignments(new Set());
            await fetchData();
        } catch (error) {
            console.error("Error bulk deleting assignments:", error);
            showMessage("Error during bulk delete operation", "error");
            setLoading(false);
        }
    };

    const handleEditSave = async () => {
        if (!editingAssignment) return;

        try {
            const res = await authenticatedFetch("/api/shift-assignment", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    pr_shift_assignment_id: editingAssignment.pr_shift_assignment_id,
                    ...editFormData,
                }),
            });

            const data = await res.json();

            if (res.ok && data.success) {
                showMessage("Shift assignment updated successfully", "success");
                setEditingAssignment(null);
                fetchData();
            } else {
                showMessage(data.message || "Error updating assignment", "error");
            }
        } catch (error) {
            console.error("Error updating assignment:", error);
            showMessage("Error updating assignment", "error");
        }
    };

    if (!hasPermission('SHIFT_ASSIGNMENT', 'view')) {
        return (
            <div className="p-8 text-center text-red-500 font-bold">
                Access Denied
            </div>
        );
    }

    return (
        <div className="p-6 bg-gray-50 min-h-screen">
            <div className="w-full">
                {/* Desktop App Popup Notification */}
                {showPopup && message && (
                    <div className="fixed top-24 right-6 z-[9999] animate-slide-in">
                        <div className={`min-w-[400px] max-w-md rounded-lg shadow-2xl border-2 ${messageType === "error"
                            ? "bg-white border-red-500"
                            : messageType === "success"
                                ? "bg-white border-green-500"
                                : "bg-white border-blue-500"
                            }`}>
                            <div className="p-4">
                                <div className="flex items-start">
                                    <div className={`flex-shrink-0 mr-3 ${messageType === "error"
                                        ? "text-red-500"
                                        : messageType === "success"
                                            ? "text-green-500"
                                            : "text-blue-500"
                                        }`}>
                                        {messageType === "error" ? (
                                            <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 20 20">
                                                <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                                            </svg>
                                        ) : messageType === "success" ? (
                                            <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 20 20">
                                                <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                                            </svg>
                                        ) : (
                                            <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 20 20">
                                                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
                                            </svg>
                                        )}
                                    </div>
                                    <div className="flex-1">
                                        <p className={`font-semibold text-sm ${messageType === "error"
                                            ? "text-red-800"
                                            : messageType === "success"
                                                ? "text-green-800"
                                                : "text-blue-800"
                                            }`}>
                                            {messageType === "error" ? "Error" : messageType === "success" ? "Success" : "Information"}
                                        </p>
                                        <p className="text-sm text-gray-700 mt-1">{message}</p>
                                    </div>
                                    <button
                                        onClick={() => setShowPopup(false)}
                                        className="ml-3 flex-shrink-0 text-gray-400 hover:text-gray-600"
                                    >
                                        <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
                                            <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                                        </svg>
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {/* Professional Desktop App Style Edit Modal */}
                {editingAssignment && (
                    <div
                        className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-backdrop-fade-in"
                        style={{ backgroundColor: 'rgba(0, 0, 0, 0.6)', backdropFilter: 'blur(4px)' }}
                        onClick={(e) => {
                            if (e.target === e.currentTarget) {
                                setEditingAssignment(null);
                            }
                        }}
                    >
                        <div
                            className="bg-white rounded-lg shadow-2xl w-full max-w-lg animate-modal-fade-in"
                            style={{
                                boxShadow: '0 20px 60px rgba(0, 0, 0, 0.3), 0 0 0 1px rgba(0, 0, 0, 0.1)'
                            }}
                            onClick={(e) => e.stopPropagation()}
                        >
                            {/* Title Bar */}
                            <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200 bg-gradient-to-r from-gray-50 to-white">
                                <h3 className="text-xl font-semibold text-gray-800">Edit Shift Assignment</h3>
                                <button
                                    onClick={() => setEditingAssignment(null)}
                                    className="text-gray-400 hover:text-gray-600 transition-colors p-1 rounded hover:bg-gray-100"
                                    title="Close (ESC)"
                                >
                                    <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
                                        <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                                    </svg>
                                </button>
                            </div>

                            {/* Modal Content */}
                            <div className="p-6">
                                <div className="space-y-5">
                                    {/* Employee Info (Read-only) */}
                                    <div>
                                        <label className="block text-sm font-semibold text-gray-700 mb-2">
                                            Employee
                                        </label>
                                        <div className="px-4 py-3 bg-gray-50 border border-gray-200 rounded-lg">
                                            <div className="flex items-center justify-between">
                                                <div>
                                                    <p className="text-sm font-medium text-gray-900">
                                                        {editingAssignment.pr_first_name} {editingAssignment.pr_middle_name ? editingAssignment.pr_middle_name + " " : ""}{editingAssignment.pr_last_name}
                                                    </p>
                                                    <p className="text-xs text-gray-500 mt-0.5">
                                                        ID: {editingAssignment.pr_business_id}
                                                    </p>
                                                </div>
                                                <div className="px-2 py-1 bg-blue-100 text-blue-700 rounded text-xs font-medium">
                                                    {editingAssignment.is_completed ? 'Completed' : 'Active'}
                                                </div>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Shift Selection */}
                                    <div>
                                        <label className="block text-sm font-semibold text-gray-700 mb-2">
                                            Shift <span className="text-red-500">*</span>
                                        </label>
                                        <select
                                            value={editFormData.pr_shift_id}
                                            onChange={(e) => setEditFormData({ ...editFormData, pr_shift_id: e.target.value })}
                                            className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all text-sm"
                                        >
                                            <option value="">-- Select Shift --</option>
                                            {shifts.map(shift => (
                                                <option key={shift.pr_shift_id} value={shift.pr_shift_id}>
                                                    {shift.pr_shift_name}
                                                </option>
                                            ))}
                                        </select>
                                    </div>

                                    {/* Date Range */}
                                    <div className="grid grid-cols-2 gap-4">
                                        <div>
                                            <label className="block text-sm font-semibold text-gray-700 mb-2">
                                                From Date <span className="text-red-500">*</span>
                                            </label>
                                            <input
                                                type="date"
                                                min="1900-01-01"
                                                max="9999-12-31"
                                                value={editFormData.pr_from_date}
                                                onChange={(e) => setEditFormData({ ...editFormData, pr_from_date: e.target.value })}
                                                className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all text-sm"
                                            />
                                        </div>
                                        <div>
                                            <label className="block text-sm font-semibold text-gray-700 mb-2">
                                                To Date <span className="text-red-500">*</span>
                                            </label>
                                            <input
                                                type="date"
                                                min="1900-01-01"
                                                max="9999-12-31"
                                                value={editFormData.pr_to_date}
                                                onChange={(e) => setEditFormData({ ...editFormData, pr_to_date: e.target.value })}
                                                className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all text-sm"
                                            />
                                        </div>
                                    </div>

                                    {/* Temporary Assignment Checkbox */}
                                    <div className="flex items-center p-4 bg-yellow-50 border border-yellow-200 rounded-lg">
                                        <input
                                            type="checkbox"
                                            id="temp-assignment"
                                            checked={editFormData.pr_is_temporary}
                                            onChange={(e) => setEditFormData({ ...editFormData, pr_is_temporary: e.target.checked })}
                                            className="w-4 h-4 text-yellow-600 border-gray-300 rounded focus:ring-yellow-500"
                                        />
                                        <label htmlFor="temp-assignment" className="ml-3 text-sm font-medium text-gray-700 cursor-pointer">
                                            Temporary Assignment
                                        </label>
                                    </div>
                                </div>

                                {/* Action Buttons */}
                                <div className="flex justify-end gap-3 mt-6 pt-6 border-t border-gray-200">
                                    <button
                                        onClick={() => setEditingAssignment(null)}
                                        className="px-6 py-2.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-gray-500 focus:ring-offset-2 transition-all"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        onClick={handleEditSave}
                                        disabled={!editFormData.pr_shift_id || !editFormData.pr_from_date || !editFormData.pr_to_date}
                                        className="px-6 py-2.5 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 disabled:bg-gray-300 disabled:cursor-not-allowed transition-all shadow-sm hover:shadow"
                                    >
                                        Save Changes
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                )}
                {/* Header */}
                <div className="flex items-center justify-between mb-6">
                    <div>
                        <h1 className="text-2xl font-semibold text-gray-800">Shift Assignment History</h1>
                        <p className="text-sm text-gray-500 mt-1">View and track employee shift assignment details</p>
                    </div>
                    {hasPermission('SHIFT_ASSIGNMENT', 'delete') && selectedAssignments.size > 0 && (
                        <button
                            onClick={handleDeleteAll}
                            className="px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 font-medium shadow-sm transition-colors flex items-center gap-2"
                        >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                            </svg>
                            Delete Selected ({selectedAssignments.size})
                        </button>
                    )}
                </div>

                {/* Filters */}
                <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-4 mb-6">
                    <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
                        {/* Company Filter */}
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">
                                Company
                            </label>
                            <select
                                value={historyCompanyFilter}
                                onChange={(e) => setHistoryCompanyFilter(e.target.value)}
                                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                            >
                                <option value="">All Companies</option>
                                {companies.map(company => (
                                    <option key={company.pr_company_id} value={company.pr_company_id}>
                                        {company.pr_company_name}
                                    </option>
                                ))}
                            </select>
                        </div>
                        
                        {/* Department Filter */}
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">
                                Department
                            </label>
                            <select
                                value={historyDepartmentFilter}
                                onChange={(e) => setHistoryDepartmentFilter(e.target.value)}
                                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                            >
                                <option value="">All Departments</option>
                                {departments.map(dept => (
                                    <option key={dept.pr_department_id} value={dept.pr_department_id}>
                                        {dept.pr_department_name}
                                    </option>
                                ))}
                            </select>
                        </div>

                        {/* Search */}
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">
                                Search
                            </label>
                            <input
                                type="text"
                                placeholder="Search by employee, code, or shift..."
                                value={historySearchTerm}
                                onChange={(e) => setHistorySearchTerm(e.target.value)}
                                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                            />
                        </div>

                        {/* Status Filter */}
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">
                                Status
                            </label>
                            <select
                                value={historyStatusFilter}
                                onChange={(e) => setHistoryStatusFilter(e.target.value as "all" | "active" | "completed")}
                                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                            >
                                <option value="all">All Status</option>
                                <option value="active">Active Only</option>
                                <option value="completed">Completed Only</option>
                            </select>
                        </div>

                        {/* Shift Filter */}
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">
                                Shift
                            </label>
                            <select
                                value={historyShiftFilter}
                                onChange={(e) => setHistoryShiftFilter(e.target.value)}
                                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                            >
                                <option value="">All Shifts</option>
                                {shifts.map(shift => (
                                    <option key={shift.pr_shift_id} value={shift.pr_shift_id}>
                                        {shift.pr_shift_name}
                                    </option>
                                ))}
                            </select>
                        </div>
                    </div>
                </div>

                {/* History Table */}
                <div className="bg-white rounded-lg shadow-sm border border-gray-200">
                    <div className="px-6 py-4 border-b border-gray-200 bg-gray-50">
                        <div className="flex items-center justify-between">
                            <h2 className="text-lg font-semibold text-gray-800">Assignments</h2>
                            <div className="text-sm text-gray-600">
                                Showing {filteredHistory.length} of {assignmentHistory.length} assignments
                            </div>
                        </div>
                    </div>

                    {loading ? (
                        <div className="p-6 text-center text-gray-500">Loading history...</div>
                    ) : filteredHistory.length === 0 ? (
                        <div className="p-6 text-center text-gray-500">No shift assignments found</div>
                    ) : (
                        <div className="overflow-x-auto">
                            <table className="w-full text-sm">
                                <thead className="bg-gray-50">
                                    <tr className="text-gray-600 text-xs uppercase">
                                        <th className="px-4 py-3 text-center w-12 border-r border-gray-200">
                                            <input
                                                type="checkbox"
                                                checked={filteredHistory.length > 0 && selectedAssignments.size === filteredHistory.length}
                                                onChange={(e) => {
                                                    if (e.target.checked) {
                                                        setSelectedAssignments(new Set(filteredHistory.map(a => a.pr_shift_assignment_id)));
                                                    } else {
                                                        setSelectedAssignments(new Set());
                                                    }
                                                }}
                                                className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500 cursor-pointer"
                                            />
                                        </th>
                                        <th className="px-4 py-3 text-left">Employee ID</th>
                                        <th className="px-4 py-3 text-left">Employee Name</th>
                                        <th className="px-4 py-3 text-left">Shift</th>
                                        <th className="px-4 py-3 text-left">From Date</th>
                                        <th className="px-4 py-3 text-left">To Date</th>
                                        <th className="px-4 py-3 text-center">Status</th>
                                        <th className="px-4 py-3 text-center">Temporary</th>
                                        <th className="px-4 py-3 text-center">Actions</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-200">
                                    {/* Active Assignments First */}
                                    {filteredActiveAssignments.map((assignment) => (
                                        <tr
                                            key={assignment.pr_shift_assignment_id}
                                            className="hover:bg-gray-50 bg-green-50 cursor-pointer"
                                            onClick={() => router.push(`/shift-assignment/history/${assignment.pr_employee_id}`)}
                                        >
                                            <td className="px-4 py-3 text-center border-r border-gray-200" onClick={(e) => e.stopPropagation()}>
                                                <input
                                                    type="checkbox"
                                                    checked={selectedAssignments.has(assignment.pr_shift_assignment_id)}
                                                    onChange={(e) => {
                                                        const newSet = new Set(selectedAssignments);
                                                        if (e.target.checked) {
                                                            newSet.add(assignment.pr_shift_assignment_id);
                                                        } else {
                                                            newSet.delete(assignment.pr_shift_assignment_id);
                                                        }
                                                        setSelectedAssignments(newSet);
                                                    }}
                                                    className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500 cursor-pointer"
                                                />
                                            </td>
                                            <td className="px-4 py-3 font-medium text-gray-700">
                                                {assignment.pr_business_id}
                                            </td>
                                            <td className="px-4 py-3 text-gray-800">
                                                {assignment.pr_first_name} {assignment.pr_middle_name ? assignment.pr_middle_name + " " : ""}{assignment.pr_last_name}
                                            </td>
                                            <td className="px-4 py-3 text-gray-600">
                                                {assignment.pr_shift_name}
                                            </td>
                                            <td className="px-4 py-3 text-gray-600">
                                                {new Date(assignment.pr_from_date).toLocaleDateString()}
                                            </td>
                                            <td className="px-4 py-3 text-gray-600">
                                                {new Date(assignment.pr_to_date).toLocaleDateString()}
                                            </td>
                                            <td className="px-4 py-3 text-center">
                                                <span className="inline-block px-2 py-1 rounded text-xs font-medium bg-green-100 text-green-700">
                                                    Active
                                                </span>
                                            </td>
                                            <td className="px-4 py-3 text-center">
                                                {assignment.pr_is_temporary ? (
                                                    <span className="text-yellow-600">Yes</span>
                                                ) : (
                                                    <span className="text-gray-400">No</span>
                                                )}
                                            </td>
                                            <td className="px-4 py-3 text-center" onClick={(e) => e.stopPropagation()}>
                                                <div className="flex items-center justify-center gap-2">
                                                    {hasPermission('SHIFT_ASSIGNMENT', 'edit') && (
                                                        <button
                                                            onClick={(e) => handleEdit(assignment, e)}
                                                            className="px-3 py-1 text-xs text-blue-600 hover:bg-blue-50 rounded font-medium"
                                                        >
                                                            Edit
                                                        </button>
                                                    )}
                                                    {hasPermission('SHIFT_ASSIGNMENT', 'delete') && (
                                                        <button
                                                            onClick={(e) => handleDelete(assignment.pr_shift_assignment_id, getEmployeeDisplayName(assignment), e)}
                                                            className="px-3 py-1 text-xs text-red-600 hover:bg-red-50 rounded font-medium"
                                                        >
                                                            Delete
                                                        </button>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    ))}

                                    {/* Completed Assignments Last */}
                                    {filteredCompletedAssignments.map((assignment) => (
                                        <tr
                                            key={assignment.pr_shift_assignment_id}
                                            className="hover:bg-gray-50 cursor-pointer"
                                            onClick={() => router.push(`/shift-assignment/history/${assignment.pr_employee_id}`)}
                                        >
                                            <td className="px-4 py-3 text-center border-r border-gray-200" onClick={(e) => e.stopPropagation()}>
                                                <input
                                                    type="checkbox"
                                                    checked={selectedAssignments.has(assignment.pr_shift_assignment_id)}
                                                    onChange={(e) => {
                                                        const newSet = new Set(selectedAssignments);
                                                        if (e.target.checked) {
                                                            newSet.add(assignment.pr_shift_assignment_id);
                                                        } else {
                                                            newSet.delete(assignment.pr_shift_assignment_id);
                                                        }
                                                        setSelectedAssignments(newSet);
                                                    }}
                                                    className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500 cursor-pointer"
                                                />
                                            </td>
                                            <td className="px-4 py-3 font-medium text-gray-700">
                                                {assignment.pr_business_id}
                                            </td>
                                            <td className="px-4 py-3 text-gray-800">
                                                {assignment.pr_first_name} {assignment.pr_middle_name ? assignment.pr_middle_name + " " : ""}{assignment.pr_last_name}
                                            </td>
                                            <td className="px-4 py-3 text-gray-600">
                                                {assignment.pr_shift_name}
                                            </td>
                                            <td className="px-4 py-3 text-gray-600">
                                                {new Date(assignment.pr_from_date).toLocaleDateString()}
                                            </td>
                                            <td className="px-4 py-3 text-gray-600">
                                                {new Date(assignment.pr_to_date).toLocaleDateString()}
                                            </td>
                                            <td className="px-4 py-3 text-center">
                                                <span className="inline-block px-2 py-1 rounded text-xs font-medium bg-gray-100 text-gray-600">
                                                    Completed
                                                </span>
                                            </td>
                                            <td className="px-4 py-3 text-center">
                                                {assignment.pr_is_temporary ? (
                                                    <span className="text-yellow-600">Yes</span>
                                                ) : (
                                                    <span className="text-gray-400">No</span>
                                                )}
                                            </td>
                                            <td className="px-4 py-3 text-center" onClick={(e) => e.stopPropagation()}>
                                                <div className="flex items-center justify-center gap-2">
                                                    {hasPermission('SHIFT_ASSIGNMENT', 'edit') && (
                                                        <button
                                                            onClick={(e) => handleEdit(assignment, e)}
                                                            className="px-3 py-1 text-xs text-blue-600 hover:bg-blue-50 rounded font-medium"
                                                        >
                                                            Edit
                                                        </button>
                                                    )}
                                                    {hasPermission('SHIFT_ASSIGNMENT', 'delete') && (
                                                        <button
                                                            onClick={(e) => handleDelete(assignment.pr_shift_assignment_id, getEmployeeDisplayName(assignment), e)}
                                                            className="px-3 py-1 text-xs text-red-600 hover:bg-red-50 rounded font-medium"
                                                        >
                                                            Delete
                                                        </button>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}

