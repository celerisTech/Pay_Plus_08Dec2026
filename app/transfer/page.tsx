"use client";

import { useEffect, useState, useMemo } from "react";
import { useRouter } from "next/navigation";
import InputFocusFix from "@/components/InputFocusFix";
import { usePermissions } from "@/lib/auth/PermissionsContext";
import { authenticatedFetch } from "@/app/utils/authHelper";
import { matchesEmployeeFilter, getEmployeeDisplayName } from "@/lib/utils/employeeFilter";
import { clearApiCache } from "@/lib/apiCache";

const formatDateDDMMYYYY = (val: any): string => {
    if (!val) return '-';
    if (typeof val === 'string') {
        const datePart = val.split(/[T ]/)[0].trim();
        const parts = datePart.split('-');
        if (parts.length === 3 && parts[0].length === 4) {
            return `${parts[2].padStart(2, '0')}-${parts[1].padStart(2, '0')}-${parts[0]}`;
        }
    }
    const d = new Date(val);
    if (isNaN(d.getTime())) return String(val);
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${dd}-${mm}-${yyyy}`;
};

export default function TransferEmployeePage() {
    const router = useRouter();
    const { hasPermission } = usePermissions();

    const [employees, setEmployees] = useState<any[]>([]);
    const [companies, setCompanies] = useState<any[]>([]);
    const [selectedCompany, setSelectedCompany] = useState<string>("");
    
    const [searchTerm, setSearchTerm] = useState("");
    const [selectedEmployee, setSelectedEmployee] = useState<any | null>(null);

    const [departments, setDepartments] = useState<any[]>([]);
    const [designations, setDesignations] = useState<any[]>([]);
    const [shifts, setShifts] = useState<any[]>([]);

    const [subdepartments, setSubdepartments] = useState<any[]>([]);

    const [editTransferDesignations, setEditTransferDesignations] = useState<any[]>([]);
    const [editTransferSubdepartments, setEditTransferSubdepartments] = useState<any[]>([]);

    const [form, setForm] = useState({
        toDepartmentId: "",
        toSubcategoryId: "",
        toDesignationId: "",
        toShiftId: "",
        transferDate: new Date().toISOString().split("T")[0],
        transferToDate: "",
        reason: ""
    });
    const [loading, setLoading] = useState(false);
    const [employeeHistory, setEmployeeHistory] = useState<any[]>([]);
    const [loadingHistory, setLoadingHistory] = useState(false);
    const [editTransferModal, setEditTransferModal] = useState<any>(null);
    const [message, setMessage] = useState("");
    const [messageType, setMessageType] = useState<"success" | "error" | "info">("info");

    useEffect(() => {
        fetchInitialData();
    }, []);

    const fetchInitialData = async () => {
        try {
            const companyRes = await authenticatedFetch("/api/company");
            const companyData = await companyRes.json();
            if (companyData.success && companyData.data?.length > 0) {
                setCompanies(companyData.data);
                const firstCompanyId = String(companyData.data[0].pr_company_id);
                setSelectedCompany(firstCompanyId);
                fetchEmployees(firstCompanyId);
            }
        } catch (error) {
            console.error("Error fetching companies:", error);
        }
    };

    const fetchEmployees = async (companyId: string) => {
        try {
            const res = await authenticatedFetch(`/api/employee?company_id=${companyId}`);
            const data = await res.json();
            if (data.success) {
                setEmployees(data.data || []);
            }
        } catch (error) {
            console.error("Error fetching employees:", error);
        }
    };

    useEffect(() => {
        if (selectedCompany) {
            fetchEmployees(selectedCompany);
            setSelectedEmployee(null);
        }
    }, [selectedCompany]);

    const fetchHistoryForEmployee = async (companyId?: string, empId?: string) => {
        if (!companyId || !empId) {
            if (!selectedEmployee) return;
            companyId = selectedEmployee.pr_company_id;
            empId = selectedEmployee.id || selectedEmployee.pr_employee_id;
        }
        
        setLoadingHistory(true);
        try {
            const r = await authenticatedFetch(`/api/transfer-history?company_id=${companyId}&employee_id=${empId}`);
            const data = await r.json();
            setEmployeeHistory(data.data || []);
        } catch (e) {
            setEmployeeHistory([]);
        } finally {
            setLoadingHistory(false);
        }
    };

    const handleEditTransferClick = (transfer: any) => {
        setEditTransferModal({
            transferId: transfer.pr_transfer_id,
            toDepartmentId: transfer.pr_to_department_id || '',
            toSubcategoryId: transfer.pr_to_subcategory_id || '',
            toDesignationId: transfer.pr_to_designation_id || '',
            toShiftId: transfer.pr_to_shift_id || '',
            transferDate: transfer.pr_transfer_date ? transfer.pr_transfer_date.split('T')[0] : '',
            transferToDate: transfer.pr_transfer_to_date ? transfer.pr_transfer_to_date.split('T')[0] : '',
            reason: transfer.pr_reason || ''
        });
    };

    const handleDeleteTransfer = async (transferId: number) => {
        if (!hasPermission('TRANSFER_EMPLOYEE', 'delete')) {
            showMessage("You don't have permission to delete transfers", "error");
            return;
        }
        
        const confirmDelete = window.confirm("Are you sure you want to delete this transfer history record?");
        if (!confirmDelete) return;

        try {
            const empId = selectedEmployee.id || selectedEmployee.pr_employee_id;
            const res = await authenticatedFetch(`/api/employee/${empId}/transfer-history`, {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ transferId })
            });
            const data = await res.json();
            
            if (res.ok && data.success) {
                showMessage("Transfer record deleted successfully", "success");
                fetchHistoryForEmployee();
            } else {
                showMessage(data.message || "Failed to delete transfer record", "error");
            }
        } catch (error) {
            console.error("Error deleting transfer:", error);
            showMessage("Error deleting transfer record", "error");
        }
    };

    const handleUpdateTransfer = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!hasPermission('TRANSFER_EMPLOYEE', 'edit')) {
            showMessage("You don't have permission to edit transfers", "error");
            return;
        }

        try {
            const empId = selectedEmployee.id || selectedEmployee.pr_employee_id;
            const res = await authenticatedFetch(`/api/employee/${empId}/transfer-history`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(editTransferModal)
            });
            const data = await res.json();
            
            if (res.ok && data.success) {
                showMessage("Transfer record updated successfully", "success");
                setEditTransferModal(null);
                fetchHistoryForEmployee();
            } else {
                showMessage(data.message || "Failed to update transfer record", "error");
            }
        } catch (error) {
            console.error("Error updating transfer:", error);
            showMessage("Error updating transfer record", "error");
        }
    };

    useEffect(() => {
        if (selectedEmployee) {
            const companyId = selectedEmployee.pr_company_id;
            const empId = selectedEmployee.id || selectedEmployee.pr_employee_id;
            
            authenticatedFetch(`/api/department?company_id=${companyId}`).then(r => r.json()).then(r => setDepartments(r.data || []));
            authenticatedFetch(`/api/shift?company_id=${companyId}`).then(r => r.json()).then(r => setShifts(r.data || []));
            
            fetchHistoryForEmployee(companyId, empId);

            // Reset form when employee changes
            setForm({
                toDepartmentId: "",
                toSubcategoryId: "",
                toDesignationId: "",
                toShiftId: "",
                transferDate: new Date().toISOString().split("T")[0],
                transferToDate: "",
                reason: ""
            });
            setDesignations([]);
            setSubdepartments([]);
        }
    }, [selectedEmployee]);

    useEffect(() => {
        if (!form.toDepartmentId) {
            setDesignations([]);
            setSubdepartments([]);
            return;
        }
        authenticatedFetch(`/api/designation?department_id=${form.toDepartmentId}`).then(r => r.json()).then(r => setDesignations(r.data || []));
        authenticatedFetch(`/api/department-subcategory?department_id=${form.toDepartmentId}`).then(r => r.json()).then(r => setSubdepartments(r.data || []));
    }, [form.toDepartmentId]);

    useEffect(() => {
        if (!editTransferModal?.toDepartmentId) {
            setEditTransferDesignations([]);
            setEditTransferSubdepartments([]);
            return;
        }
        authenticatedFetch(`/api/designation?department_id=${editTransferModal.toDepartmentId}`)
            .then(r => r.json())
            .then(r => setEditTransferDesignations(r.data || []))
            .catch(err => {
                console.error("Failed to fetch edit transfer designations:", err);
                setEditTransferDesignations([]);
            });

        authenticatedFetch(`/api/department-subcategory?department_id=${editTransferModal.toDepartmentId}`)
            .then(r => r.json())
            .then(r => setEditTransferSubdepartments(r.data || []))
            .catch(err => {
                console.error("Failed to fetch edit transfer sub-departments:", err);
                setEditTransferSubdepartments([]);
            });
    }, [editTransferModal?.toDepartmentId]);

    const showMessage = (msg: string, type: "success" | "error" | "info" = "info") => {
        setMessage(msg);
        setMessageType(type);
        setTimeout(() => setMessage(""), 5000);
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!selectedEmployee) return;
        
        setLoading(true);
        try {
            const res = await authenticatedFetch('/api/employee/transfer', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ 
                    employeeId: selectedEmployee.id || selectedEmployee.pr_employee_id, 
                    ...form 
                })
            });
            const data = await res.json();
            if (data.success) {
                clearApiCache('/api/employee');
                showMessage("Employee transferred successfully!", "success");
                setSelectedEmployee(null);
                setForm({
                    toDepartmentId: "",
                    toSubcategoryId: "",
                    toDesignationId: "",
                    toShiftId: "",
                    transferDate: new Date().toISOString().split("T")[0],
                    transferToDate: "",
                    reason: ""
                });
                fetchEmployees(selectedCompany); // Refresh employee list
            } else {
                showMessage(data.message || "Failed to transfer employee.", "error");
            }
        } catch (e) {
            showMessage("An error occurred during transfer.", "error");
        } finally {
            setLoading(false);
        }
    };

    const filteredEmployees = useMemo(() => {
        if (!searchTerm) return employees;
        return employees.filter(emp => matchesEmployeeFilter(emp, searchTerm));
    }, [employees, searchTerm]);

    if (!hasPermission('TRANSFER_EMPLOYEE', 'view')) {
        return (
            <div className="min-h-screen bg-gray-50 p-4 flex items-center justify-center">
                <div className="bg-red-50 p-8 rounded-2xl border border-red-100 text-center">
                    <h2 className="text-2xl font-bold text-gray-900 mb-2">Access Denied</h2>
                    <p className="text-gray-600">You don't have permission to view the employee transfer module.</p>
                </div>
            </div>
        );
    }

    return (
        <div className="p-4 sm:p-6 bg-gray-50 min-h-screen w-full">
            <div className="w-full">
                {/* Header */}
                <div className="flex items-center justify-between mb-6">
                    <h1 className="text-2xl font-semibold text-gray-800">Transfer Employee</h1>
                    <button 
                        onClick={() => router.push('/transfer-history')}
                        className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-100 font-medium"
                    >
                        View Transfer History
                    </button>
                </div>

                {message && (
                    <div className={`mb-6 p-4 rounded-lg border ${messageType === 'success' ? 'bg-green-50 border-green-200 text-green-800' : 'bg-red-50 border-red-200 text-red-800'}`}>
                        {message}
                    </div>
                )}

                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                    {/* Left Column: Selection */}
                    <div className="lg:col-span-1 space-y-6">
                        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-5">
                            <h2 className="text-lg font-semibold text-gray-800 mb-4">1. Select Organization</h2>
                            <select
                                value={selectedCompany}
                                onChange={(e) => setSelectedCompany(e.target.value)}
                                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                            >
                                {companies.map(c => (
                                    <option key={c.pr_company_id} value={c.pr_company_id}>{c.pr_company_name}</option>
                                ))}
                            </select>
                        </div>

                        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-5 flex flex-col" style={{ maxHeight: '600px' }}>
                            <h2 className="text-lg font-semibold text-gray-800 mb-4">2. Select Employee</h2>
                            <input
                                type="text"
                                placeholder="Search by name or ID..."
                                value={searchTerm}
                                onChange={e => setSearchTerm(e.target.value)}
                                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 mb-4"
                            />
                            
                            <div className="flex-1 overflow-y-auto pr-2 space-y-2">
                                {filteredEmployees.length === 0 ? (
                                    <p className="text-gray-500 text-center py-4">No employees found.</p>
                                ) : (
                                    filteredEmployees.map(emp => (
                                        <div 
                                            key={emp.pr_employee_id || emp.id}
                                            onClick={() => setSelectedEmployee(emp)}
                                            className={`p-3 rounded-lg border cursor-pointer transition-colors ${selectedEmployee?.id === (emp.id || emp.pr_employee_id) ? 'bg-blue-50 border-blue-500' : 'hover:bg-gray-50 border-gray-200'}`}
                                        >
                                            <div className="font-medium text-gray-900">{getEmployeeDisplayName(emp)}</div>
                                            <div className="text-sm text-gray-500">{emp.pr_employee_id || emp.id} - {emp.pr_department_name || 'No Dept'}</div>
                                        </div>
                                    ))
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Right Column: Transfer Form */}
                    <div className="lg:col-span-2">
                        <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
                            <div className="px-6 py-4 border-b border-gray-200 bg-gray-50">
                                <h2 className="text-lg font-semibold text-gray-800">
                                    3. Transfer Details
                                </h2>
                            </div>
                            
                            {!selectedEmployee ? (
                                <div className="p-12 text-center text-gray-500">
                                    <svg className="w-16 h-16 mx-auto mb-4 text-gray-300" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                                    </svg>
                                    <p className="text-lg">Select an employee from the list to initiate a transfer.</p>
                                </div>
                            ) : (
                                <form onSubmit={handleSubmit} className="p-6">
                                    {/* Current Status Box */}
                                    <div className="bg-blue-50/50 rounded-lg p-4 mb-6 border border-blue-100">
                                        <h3 className="text-sm font-semibold text-blue-900 mb-3 uppercase tracking-wider">Current Assignment</h3>
                                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                            <div>
                                                <div className="text-xs text-blue-600 mb-1">Department</div>
                                                <div className="font-medium text-gray-800">{selectedEmployee.pr_department_name || "—"}</div>
                                            </div>
                                            <div>
                                                <div className="text-xs text-blue-600 mb-1">Sub-Dept</div>
                                                <div className="font-medium text-gray-800">{selectedEmployee.pr_subcategory_name || "—"}</div>
                                            </div>
                                            <div>
                                                <div className="text-xs text-blue-600 mb-1">Designation</div>
                                                <div className="font-medium text-gray-800">{selectedEmployee.pr_designation_name || "—"}</div>
                                            </div>
                                        </div>
                                    </div>

                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-6">
                                        <div>
                                            <label className="block text-sm font-medium text-gray-700 mb-1">New Department <span className="text-red-500">*</span></label>
                                            <select required value={form.toDepartmentId} onChange={e => setForm({...form, toDepartmentId: e.target.value})} className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500">
                                                <option value="">Select Department</option>
                                                {departments.map(d => <option key={d.pr_department_id} value={d.pr_department_id}>{d.pr_department_name}</option>)}
                                            </select>
                                        </div>
                                        
                                        <div>
                                            <label className="block text-sm font-medium text-gray-700 mb-1">New Sub-Department <span className="text-gray-400 font-normal">(Optional)</span></label>
                                            <select value={form.toSubcategoryId} onChange={e => setForm({...form, toSubcategoryId: e.target.value})} className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500" disabled={!form.toDepartmentId}>
                                                <option value="">Select Sub-Department</option>
                                                {subdepartments.map((sub: any) => <option key={sub.pr_subcategory_id} value={sub.pr_subcategory_id}>{sub.pr_subcategory_name}</option>)}
                                            </select>
                                        </div>
                                        
                                        <div>
                                            <label className="block text-sm font-medium text-gray-700 mb-1">New Designation <span className="text-gray-400 font-normal">(Optional)</span></label>
                                            <select value={form.toDesignationId} onChange={e => setForm({...form, toDesignationId: e.target.value})} className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500" disabled={!form.toDepartmentId}>
                                                <option value="">Select Designation</option>
                                                {designations.map(d => <option key={d.pr_designation_id} value={d.pr_designation_id}>{d.pr_designation_name}</option>)}
                                            </select>
                                        </div>

                                        <div>
                                            <label className="block text-sm font-medium text-gray-700 mb-1">New Shift <span className="text-red-500">*</span></label>
                                            <select required value={form.toShiftId} onChange={e => setForm({...form, toShiftId: e.target.value})} className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500">
                                                <option value="">Select Shift</option>
                                                {shifts.map(s => <option key={s.pr_shift_id} value={s.pr_shift_id}>{s.pr_shift_name}</option>)}
                                            </select>
                                        </div>

                                        <div>
                                            <label className="block text-sm font-medium text-gray-700 mb-1 truncate" title="Effective Transfer Date">Start Date <span className="text-red-500">*</span></label>
                                            <input type="date" min="1900-01-01" max="9999-12-31" required value={form.transferDate} onChange={e => setForm({...form, transferDate: e.target.value})} className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm" />
                                        </div>
                                        
                                        <div>
                                            <label className="block text-sm font-medium text-gray-700 mb-1 truncate" title="Transfer End Date">End Date <span className="text-gray-400 font-normal text-xs">(Opt)</span></label>
                                            <input type="date" min="1900-01-01" max="9999-12-31" value={form.transferToDate} onChange={e => setForm({...form, transferToDate: e.target.value})} className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm" />
                                        </div>
                                    </div>

                                    <div className="mb-8">
                                        <label className="block text-sm font-medium text-gray-700 mb-1">Reason for Transfer <span className="text-gray-400 font-normal">(Optional)</span></label>
                                        <textarea 
                                            value={form.reason} 
                                            onChange={e => setForm({...form, reason: e.target.value})} 
                                            rows={3}
                                            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                                            placeholder="Enter reason for this transfer..."
                                        ></textarea>
                                    </div>

                                    <div className="flex justify-end pt-4 border-t border-gray-100 gap-4 items-center">
                                        {!hasPermission('TRANSFER_EMPLOYEE', 'create') && (
                                            <span className="text-xs text-red-500 font-medium">Read-only access</span>
                                        )}
                                        <button
                                            type="submit"
                                            disabled={loading || !hasPermission('TRANSFER_EMPLOYEE', 'create')}
                                            className="px-6 py-2.5 bg-blue-600 text-white font-medium rounded-lg hover:bg-blue-700 focus:ring-4 focus:ring-blue-200 transition-colors disabled:opacity-50 flex items-center"
                                        >
                                            {loading && (
                                                <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-white" fill="none" viewBox="0 0 24 24">
                                                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                                                </svg>
                                            )}
                                            Execute Transfer
                                        </button>
                                    </div>
                                </form>
                            )}
                        </div>

                        {/* 4. Employee Transfer History */}
                        {selectedEmployee && (
                            <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden mt-6">
                                <div className="px-6 py-4 border-b border-gray-200 bg-gray-50">
                                    <h2 className="text-lg font-semibold text-gray-800">
                                        4. Transfer History
                                    </h2>
                                </div>
                                <div className="p-6">
                                    {loadingHistory ? (
                                        <div className="text-center text-gray-500 py-6">
                                            <div className="inline-block h-6 w-6 animate-spin rounded-full border-2 border-gray-300 border-t-blue-600 mb-2"></div>
                                            <p>Loading history...</p>
                                        </div>
                                    ) : employeeHistory.length === 0 ? (
                                        <div className="p-8 text-center text-gray-500 border-2 border-dashed border-gray-200 rounded-lg">
                                            No transfer history recorded for this employee.
                                        </div>
                                    ) : (
                                        <div className="space-y-4">
                                            {employeeHistory.map((th: any) => (
                                                <div key={th.pr_transfer_id} className="p-4 border border-gray-200 rounded-lg bg-gray-50 text-sm">
                                                    <div className="flex justify-between items-start mb-2">
                                                        <span className="font-semibold text-gray-800">
                                                            {formatDateDDMMYYYY(th.pr_transfer_date)}
                                                            {th.pr_transfer_to_date && ` - ${formatDateDDMMYYYY(th.pr_transfer_to_date)}`}
                                                        </span>
                                                        <div className="flex items-center gap-3">
                                                            <span className="text-xs text-gray-500">By: {th.pr_created_by}</span>
                                                            {hasPermission('TRANSFER_EMPLOYEE', 'edit') && (
                                                                <button onClick={() => handleEditTransferClick(th)} className="text-blue-600 hover:text-blue-800 p-1 bg-blue-50 hover:bg-blue-100 rounded transition-colors" title="Edit Transfer">
                                                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /></svg>
                                                                </button>
                                                            )}
                                                            {hasPermission('TRANSFER_EMPLOYEE', 'delete') && (
                                                                <button onClick={() => handleDeleteTransfer(th.pr_transfer_id)} className="text-red-600 hover:text-red-800 p-1 bg-red-50 hover:bg-red-100 rounded transition-colors" title="Delete Transfer">
                                                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                                                                </button>
                                                            )}
                                                        </div>
                                                    </div>
                                                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mt-3">
                                                        <div>
                                                            <p className="text-gray-500 text-xs">From Department</p>
                                                            <p className="font-medium text-gray-800">{th.from_department_name || 'N/A'}</p>
                                                        </div>
                                                        <div>
                                                            <p className="text-gray-500 text-xs">To Department</p>
                                                            <p className="font-medium text-gray-800">{th.to_department_name || 'N/A'}</p>
                                                        </div>
                                                        <div>
                                                            <p className="text-gray-500 text-xs">From Sub-Dept</p>
                                                            <p className="font-medium text-gray-800">{th.from_subcategory_name || 'N/A'}</p>
                                                        </div>
                                                        <div>
                                                            <p className="text-gray-500 text-xs">To Sub-Dept</p>
                                                            <p className="font-medium text-gray-800">{th.to_subcategory_name || 'N/A'}</p>
                                                        </div>
                                                        <div>
                                                            <p className="text-gray-500 text-xs">From Designation</p>
                                                            <p className="font-medium text-gray-800">{th.from_designation_name || 'N/A'}</p>
                                                        </div>
                                                        <div>
                                                            <p className="text-gray-500 text-xs">To Designation</p>
                                                            <p className="font-medium text-gray-800">{th.to_designation_name || 'N/A'}</p>
                                                        </div>
                                                        <div>
                                                            <p className="text-gray-500 text-xs">From Shift</p>
                                                            <p className="font-medium text-gray-800">{th.from_shift_name || 'N/A'}</p>
                                                        </div>
                                                        <div>
                                                            <p className="text-gray-500 text-xs">To Shift</p>
                                                            <p className="font-medium text-gray-800">{th.to_shift_name || 'N/A'}</p>
                                                        </div>
                                                    </div>
                                                    {th.pr_reason && (
                                                        <div className="mt-3 text-gray-600 bg-white p-2.5 rounded border border-gray-100">
                                                            <span className="font-medium text-gray-700">Reason:</span> {th.pr_reason}
                                                        </div>
                                                    )}
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            </div>
            <InputFocusFix />
            
            {/* Edit Transfer Modal */}
            {editTransferModal && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm px-4">
                    <div className="bg-white rounded-xl shadow-xl w-full max-w-2xl overflow-hidden animate-in fade-in zoom-in duration-200">
                        <div className="p-4 border-b flex justify-between items-center bg-gray-50">
                            <h3 className="font-semibold text-gray-800 flex items-center gap-2">
                                <svg className="w-5 h-5 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /></svg>
                                Edit Transfer History Record
                            </h3>
                            <button
                                onClick={() => setEditTransferModal(null)}
                                className="text-gray-400 hover:text-gray-600 transition-colors"
                            >
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                            </button>
                        </div>
                        <form onSubmit={handleUpdateTransfer} className="p-5 space-y-4 text-left">
                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-sm font-semibold text-gray-700 mb-1">Department <span className="text-red-500">*</span></label>
                                    <select 
                                        required 
                                        value={editTransferModal.toDepartmentId} 
                                        onChange={e => setEditTransferModal({...editTransferModal, toDepartmentId: e.target.value})} 
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                                    >
                                        <option value="">Select Department</option>
                                        {departments.map((d: any) => <option key={d.pr_department_id} value={d.pr_department_id}>{d.pr_department_name}</option>)}
                                    </select>
                                </div>
                                
                                <div>
                                    <label className="block text-sm font-semibold text-gray-700 mb-1">Sub-Department</label>
                                    <select 
                                        value={editTransferModal.toSubcategoryId} 
                                        onChange={e => setEditTransferModal({...editTransferModal, toSubcategoryId: e.target.value})} 
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm" 
                                    >
                                        <option value="">Select Sub-Department</option>
                                        {editTransferSubdepartments.map((sub: any) => <option key={sub.pr_subcategory_id} value={sub.pr_subcategory_id}>{sub.pr_subcategory_name}</option>)}
                                    </select>
                                </div>

                                <div>
                                    <label className="block text-sm font-semibold text-gray-700 mb-1">Designation</label>
                                    <select 
                                        value={editTransferModal.toDesignationId} 
                                        onChange={e => setEditTransferModal({...editTransferModal, toDesignationId: e.target.value})} 
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm" 
                                    >
                                        <option value="">Select Designation</option>
                                        {editTransferDesignations.map((d: any) => <option key={d.pr_designation_id} value={d.pr_designation_id}>{d.pr_designation_name}</option>)}
                                    </select>
                                </div>

                                <div>
                                    <label className="block text-sm font-semibold text-gray-700 mb-1">Shift <span className="text-red-500">*</span></label>
                                    <select 
                                        required 
                                        value={editTransferModal.toShiftId} 
                                        onChange={e => setEditTransferModal({...editTransferModal, toShiftId: e.target.value})} 
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                                    >
                                        <option value="">Select Shift</option>
                                        {shifts.map((s: any) => <option key={s.pr_shift_id} value={s.pr_shift_id}>{s.pr_shift_name}</option>)}
                                    </select>
                                </div>

                                <div>
                                    <label className="block text-sm font-semibold text-gray-700 mb-1">Start Date <span className="text-red-500">*</span></label>
                                    <input 
                                        type="date" 
                                        required 
                                        min="1900-01-01"
                                        max="9999-12-31"
                                        value={editTransferModal.transferDate} 
                                        onChange={e => setEditTransferModal({...editTransferModal, transferDate: e.target.value})} 
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm" 
                                    />
                                </div>
                                
                                <div>
                                    <label className="block text-sm font-semibold text-gray-700 mb-1">End Date</label>
                                    <input 
                                        type="date" 
                                        min="1900-01-01"
                                        max="9999-12-31"
                                        value={editTransferModal.transferToDate} 
                                        onChange={e => setEditTransferModal({...editTransferModal, transferToDate: e.target.value})} 
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm" 
                                    />
                                </div>
                            </div>

                            <div>
                                <label className="block text-sm font-semibold text-gray-700 mb-1">Reason for Transfer</label>
                                <textarea 
                                    value={editTransferModal.reason} 
                                    onChange={e => setEditTransferModal({...editTransferModal, reason: e.target.value})} 
                                    rows={2}
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                                    placeholder="Enter reason..."
                                ></textarea>
                            </div>

                            <div className="flex gap-3 justify-end pt-4 border-t border-gray-100">
                                <button
                                    type="button"
                                    onClick={() => setEditTransferModal(null)}
                                    className="px-4 py-2 text-gray-600 bg-gray-100 rounded-lg hover:bg-gray-200 transition-colors font-semibold"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-semibold shadow-md"
                                >
                                    Update Transfer
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </div>
    );
}
