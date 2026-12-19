'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import InputFocusFix from '@/components/InputFocusFix';
import { focusOnPrimary } from '@/lib/utils/fixInputFocus';
import { useModal } from '@/components/ModalProvider';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from "@/app/utils/authHelper";
import { getActiveCompanyId, resolveActiveCompany } from "@/app/utils/companyHelper";
import { fetchWithCache } from "@/lib/apiCache";
import { matchesEmployeeFilter, getEmployeeDisplayName } from "@/lib/utils/employeeFilter";


const formatDateToYYYYMMDD = (dateInput: any) => {
    if (!dateInput) return '';
    if (typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateInput)) {
        return dateInput;
    }
    const date = new Date(dateInput);
    if (isNaN(date.getTime())) return '';
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

export default function AddPermissionPage() {
    const router = useRouter();
    const { showAlert } = useModal();
    const { hasPermission } = usePermissions();
    const [companies, setCompanies] = useState<any[]>([]);
    const [departments, setDepartments] = useState<any[]>([]);
    const [selectedDepartmentId, setSelectedDepartmentId] = useState<string>('');
    const [subdepartments, setSubdepartments] = useState<any[]>([]);
    const [selectedSubdepartmentId, setSelectedSubdepartmentId] = useState<string>('');
    const [employees, setEmployees] = useState<any[]>([]);
    const [employeeSearchQuery, setEmployeeSearchQuery] = useState('');
    const [showEmployeeDropdown, setShowEmployeeDropdown] = useState(false);
    const [categories, setCategories] = useState<any[]>([]);
    const [selectedCompanyId, setSelectedCompanyId] = useState<string>('');
    const [saving, setSaving] = useState(false);
    const [formData, setFormData] = useState({
        pr_employee_id: '',
        pr_date: formatDateToYYYYMMDD(new Date()),
        pr_from_time: '',
        pr_to_time: '',
        pr_duration_minutes: 0,
        pr_reason: '',
        pr_permission_category_id: '',
        pr_status: 'APPROVED'
    });

    const [quickAddModal, setQuickAddModal] = useState<{
        isOpen: boolean;
        name: string;
        code: string;
        maxMinutes: string;
        maxCount: string;
    }>({ 
        isOpen: false, 
        name: '', 
        code: '', 
        maxMinutes: '0', 
        maxCount: '0' 
    });

    useEffect(() => {
        const activeCompId = getActiveCompanyId();
        if (activeCompId) {
            setSelectedCompanyId(activeCompId);
        }
        fetchCompanies();
        fetchCategories();
    }, []);

    // Escape key handler
    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                router.push('/permissions');
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [router]);

    useEffect(() => {
        if (selectedCompanyId) {
            fetchDepartments(selectedCompanyId);
            fetchEmployees(selectedCompanyId, selectedDepartmentId);
            setFormData({ ...formData, pr_employee_id: '' });
            setEmployeeSearchQuery('');
        }
    }, [selectedCompanyId, selectedDepartmentId]);

    useEffect(() => {
        setSelectedSubdepartmentId('');
        if (selectedDepartmentId) {
            fetchSubdepartments(selectedDepartmentId);
        } else {
            setSubdepartments([]);
        }
    }, [selectedDepartmentId]);

    const handleQuickAddPermission = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!quickAddModal.name.trim() || !quickAddModal.code.trim()) return;

        try {
            const payload = {
                pr_company_id: selectedCompanyId || 1,
                pr_permission_code: quickAddModal.code.toUpperCase(),
                pr_permission_name: quickAddModal.name,
                pr_max_minutes_per_month: parseInt(quickAddModal.maxMinutes || '0', 10),
                pr_max_count_per_month: parseInt(quickAddModal.maxCount || '0', 10),
                pr_created_by: 'Admin',
                pr_is_active: 1
            };

            const response = await authenticatedFetch('/api/permission-master', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });

            const result = await response.json();

            if (result.success) {
                await fetchCategories(true);
                const newId = result.id || result.data?.insertId || result.pr_permission_id;
                if (newId) {
                    setFormData(prev => ({ ...prev, pr_permission_category_id: String(newId) }));
                }
                setQuickAddModal({ isOpen: false, name: '', code: '', maxMinutes: '0', maxCount: '0' });
                await showAlert('Permission Type added successfully', 'success');
            } else {
                await showAlert(result.message || 'Failed to add permission type', 'error');
            }
        } catch (error) {
            console.error(error);
            await showAlert('An error occurred', 'error');
        }
    };

    const fetchCategories = async (forceRefresh = false) => {
        try {
            const data = await fetchWithCache('/api/permission-categories', forceRefresh);
            if (data?.success) {
                setCategories(data.data || []);
            }
        } catch (err) {
            console.error('Failed to fetch categories:', err);
        }
    };

    const fetchCompanies = async () => {
        try {
            const data = await fetchWithCache('/api/company?lite=true');
            const list = data?.data || [];
            setCompanies(list);
            if (list.length > 0) {
                const resolved = resolveActiveCompany(list);
                const resolvedId = String(resolved?.pr_company_id ?? list[0].pr_company_id);
                setSelectedCompanyId((prev) => (prev === resolvedId ? prev : resolvedId));
            }
        } catch (err) {
            console.error('Failed to fetch companies:', err);
        }
    };
    
    const fetchDepartments = async (companyId: string) => {
        try {
            const data = await fetchWithCache(`/api/department?company_id=${companyId}`);
            if (data?.success) {
                setDepartments(data.data || []);
            }
        } catch (err) {
            console.error('Failed to fetch departments:', err);
        }
    };

    const fetchSubdepartments = async (departmentId: string) => {
        try {
            const data = await fetchWithCache(`/api/department-subcategory?departmentId=${departmentId}`);
            if (data?.success) {
                setSubdepartments(data.data || []);
            } else {
                setSubdepartments([]);
            }
        } catch (err) {
            console.error('Failed to fetch subdepartments:', err);
            setSubdepartments([]);
        }
    };

    const fetchEmployees = async (companyId: string, departmentId?: string) => {
        try {
            let url = `/api/employee?company_id=${companyId}&exclude_photo=true&lite=true`;
            if (departmentId) url += `&department_id=${departmentId}`;
            const data = await fetchWithCache(url);
            if (data?.success) {
                setEmployees(data.data || []);
            }
        } catch (err) {
            console.error('Failed to fetch employees:', err);
        }
    };

    const calculateDuration = (from: string, to: string) => {
        if (!from || !to) return 0;
        const fromParts = from.split(':');
        const toParts = to.split(':');
        
        if (fromParts.length < 2 || toParts.length < 2) return 0;
        
        const [fromH, fromM] = fromParts.map(Number);
        const [toH, toM] = toParts.map(Number);
        
        if (isNaN(fromH) || isNaN(fromM) || isNaN(toH) || isNaN(toM)) return 0;
        
        const fromMinutes = fromH * 60 + fromM;
        const toMinutes = toH * 60 + toM;
        return Math.max(0, toMinutes - fromMinutes);
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();

        if (!formData.pr_employee_id) {
            await showAlert('Please select an employee', 'error');
            return;
        }

        if (!formData.pr_permission_category_id) {
            await showAlert('Please select a permission type', 'error');
            return;
        }

        if (!formData.pr_from_time || !formData.pr_to_time) {
            await showAlert('From Time and To Time are required', 'error');
            return;
        }

        if (formData.pr_from_time >= formData.pr_to_time) {
            await showAlert('To Time must be after From Time', 'error');
            return;
        }

        setSaving(true);
        try {
            const res = await authenticatedFetch('/api/permission', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(formData)
            });

            const data = await res.json();
            if (res.ok && data.success) {
                if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('refresh-pending-requests'));
                }
                router.push('/permissions');
            } else {
                await showAlert(data.message || 'Failed to add permission', 'error');
            }
        } catch (err) {
            console.error('Failed to add permission:', err);
            await showAlert('Failed to add permission', 'error');
        } finally {
            setSaving(false);
        }
    };

    const filteredEmployees = employees.filter(emp => {
        if (
            selectedSubdepartmentId &&
            String(emp.pr_subcategory_id ?? emp.pr_subdepartment_id ?? '') !== selectedSubdepartmentId
        ) {
            return false;
        }
        if (!employeeSearchQuery) return true;
        return matchesEmployeeFilter(emp, employeeSearchQuery);
    });

    if (!hasPermission('PERMISSIONS', 'create')) {
        return (
            <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
                <div className="bg-white p-8 rounded-2xl shadow-xl max-w-md w-full text-center">
                    <div className="w-16 h-16 bg-red-100 text-red-500 rounded-full flex items-center justify-center mx-auto mb-4">
                        <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>
                    </div>
                    <h2 className="text-2xl font-bold text-gray-800 mb-2">Access Denied</h2>
                    <p className="text-gray-600 mb-6">You do not have permission to add permissions.</p>
                    <button onClick={() => router.push('/permissions')} className="bg-blue-600 text-white px-6 py-2 rounded-lg font-medium hover:bg-blue-700 transition-colors">
                        Go Back
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-slate-50 p-2 sm:p-4">
            <div className="w-full">
                <div className="bg-white rounded-xl shadow-xs border border-gray-200 overflow-hidden">
                    {/* Header */}
                    <div className="px-5 py-4 border-b border-gray-200 bg-white">
                        <h1 className="text-xl md:text-2xl font-bold text-gray-900 tracking-tight">Add Permission</h1>
                        <p className="text-gray-500 text-xs sm:text-sm mt-0.5">Assign a short-time permission to an employee</p>
                    </div>

                    {/* Form */}
                    <form onSubmit={handleSubmit} className="p-5 space-y-5">
                        {/* Row 1: Department, Sub-Department, Employee, Permission Type */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                            <div>
                                <label className="block text-xs font-bold uppercase tracking-wide text-gray-600 mb-1.5">Filter by Department</label>
                                <select
                                    value={selectedDepartmentId}
                                    onChange={(e) => {
                                        setSelectedDepartmentId(e.target.value);
                                        setSelectedSubdepartmentId('');
                                        setFormData({ ...formData, pr_employee_id: '' });
                                        setEmployeeSearchQuery('');
                                    }}
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none text-sm bg-white h-[38px]"
                                >
                                    <option value="">All Departments</option>
                                    {departments.map(dept => (
                                        <option key={dept.pr_department_id} value={dept.pr_department_id}>
                                            {dept.pr_department_name}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <div>
                                <label className="block text-xs font-bold uppercase tracking-wide text-gray-600 mb-1.5">Sub-Department</label>
                                <select
                                    value={selectedSubdepartmentId}
                                    onChange={(e) => {
                                        setSelectedSubdepartmentId(e.target.value);
                                        setFormData({ ...formData, pr_employee_id: '' });
                                        setEmployeeSearchQuery('');
                                    }}
                                    disabled={!selectedDepartmentId}
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none text-sm bg-white h-[38px] disabled:bg-gray-100 disabled:text-gray-400"
                                >
                                    <option value="">All Sub-Departments</option>
                                    {subdepartments.map((sd: any) => {
                                        const sdId = sd.pr_subcategory_id ?? sd.pr_subdepartment_id ?? sd.id;
                                        const sdName = sd.pr_subcategory_name ?? sd.pr_subdepartment_name ?? sd.name;
                                        return (
                                            <option key={sdId} value={String(sdId)}>
                                                {sdName}
                                            </option>
                                        );
                                    })}
                                </select>
                            </div>

                            <div className="relative">
                                <label className="block text-xs font-bold uppercase tracking-wide text-gray-600 mb-1.5">
                                    Employee <span className="text-red-500">*</span>
                                </label>
                                <div className="relative">
                                    <input
                                        type="text"
                                        placeholder="Search & Select Employee..."
                                        value={employeeSearchQuery}
                                        onChange={(e) => {
                                            setEmployeeSearchQuery(e.target.value);
                                            setShowEmployeeDropdown(true);
                                            if (formData.pr_employee_id) {
                                                setFormData({ ...formData, pr_employee_id: '' });
                                            }
                                        }}
                                        onClick={() => {
                                            if (selectedCompanyId) {
                                                setShowEmployeeDropdown(true);
                                            }
                                        }}
                                        onKeyDown={(e) => { if (e.key === 'Escape') setShowEmployeeDropdown(false); }}
                                        onBlur={() => setTimeout(() => setShowEmployeeDropdown(false), 200)}
                                        className="w-full pl-3 pr-9 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none text-sm bg-white h-[38px] disabled:cursor-not-allowed"
                                        disabled={!selectedCompanyId}
                                    />
                                    <button
                                        type="button"
                                        aria-label="Toggle employee options"
                                        tabIndex={-1}
                                        disabled={!selectedCompanyId}
                                        onClick={(e) => {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            if (selectedCompanyId) {
                                                setShowEmployeeDropdown(prev => !prev);
                                            }
                                        }}
                                        className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center text-gray-400 hover:text-gray-600 disabled:cursor-not-allowed disabled:text-gray-300 cursor-pointer"
                                    >
                                        <svg className={`w-4 h-4 transition-transform ${showEmployeeDropdown ? 'rotate-180 text-blue-600' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                        </svg>
                                    </button>
                                </div>
                                {showEmployeeDropdown && employees.length > 0 && (
                                    <ul className="absolute z-20 w-full mt-1 max-h-60 overflow-y-auto bg-white border border-gray-200 rounded-lg shadow-lg">
                                        {filteredEmployees.length > 0 ? (
                                            filteredEmployees.map(emp => (
                                                <li
                                                    key={emp.id}
                                                    className={`px-3 py-2 cursor-pointer hover:bg-blue-50 text-sm transition-colors ${formData.pr_employee_id === emp.id ? 'bg-blue-50 text-blue-700 font-semibold' : 'text-gray-700'}`}
                                                    onMouseDown={(e) => {
                                                        e.preventDefault();
                                                        setFormData({ ...formData, pr_employee_id: emp.id });
                                                        setEmployeeSearchQuery(`${getEmployeeDisplayName(emp)} (ID: ${emp.pr_employee_id})`);
                                                        setShowEmployeeDropdown(false);
                                                    }}
                                                >
                                                    {getEmployeeDisplayName(emp)} <span className="text-gray-400">(ID: {emp.pr_employee_id})</span>
                                                </li>
                                            ))
                                        ) : (
                                            <li className="px-3 py-2 text-sm text-gray-500 text-center">No employees found</li>
                                        )}
                                    </ul>
                                )}
                            </div>

                            <div>
                                <label className="block text-xs font-bold uppercase tracking-wide text-gray-600 mb-1.5">
                                    Permission Type <span className="text-red-500">*</span>
                                </label>
                                <div className="flex gap-2">
                                    <select
                                        value={formData.pr_permission_category_id}
                                        onChange={(e) => setFormData({ ...formData, pr_permission_category_id: e.target.value })}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none text-sm bg-white h-[38px]"
                                        required
                                    >
                                        <option value="">Select Type</option>
                                        {categories.map((cat) => (
                                            <option key={cat.pr_permission_id} value={cat.pr_permission_id}>
                                                {cat.pr_permission_name} {cat.pr_max_minutes_per_month ? `(Max ${cat.pr_max_minutes_per_month}m)` : ''}
                                            </option>
                                        ))}
                                    </select>
                                    <button
                                        type="button"
                                        onClick={() => setQuickAddModal({
                                            isOpen: true,
                                            name: '',
                                            code: '',
                                            maxMinutes: '0',
                                            maxCount: '0'
                                        })}
                                        className="px-3 bg-blue-50 text-blue-600 border border-blue-200 rounded-lg hover:bg-blue-100 transition-colors flex items-center justify-center shrink-0 h-[38px] cursor-pointer"
                                        title="Add New Permission Type"
                                    >
                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
                                    </button>
                                </div>
                            </div>
                        </div>

                        {/* Row 2: Date, From Time, To Time, Status */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
                            <div>
                                <label className="block text-xs font-bold uppercase tracking-wide text-gray-600 mb-1.5">
                                    Date <span className="text-red-500">*</span>
                                </label>
                                <input
                                    type="date"
                                    min="1900-01-01"
                                    max="9999-12-31"
                                    value={formData.pr_date}
                                    onChange={(e) => setFormData({ ...formData, pr_date: e.target.value })}
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none text-sm bg-white h-[38px]"
                                    required
                                />
                            </div>

                            <div>
                                <label className="block text-xs font-bold uppercase tracking-wide text-gray-600 mb-1.5">From Time</label>
                                <input
                                    type="time"
                                    value={formData.pr_from_time}
                                    onChange={(e) => {
                                        const from = e.target.value;
                                        const duration = calculateDuration(from, formData.pr_to_time);
                                        setFormData({ ...formData, pr_from_time: from, pr_duration_minutes: duration });
                                    }}
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none text-sm bg-white h-[38px]"
                                />
                            </div>

                            <div>
                                <label className="block text-xs font-bold uppercase tracking-wide text-gray-600 mb-1.5">To Time</label>
                                <input
                                    type="time"
                                    value={formData.pr_to_time}
                                    onChange={(e) => {
                                        const to = e.target.value;
                                        const duration = calculateDuration(formData.pr_from_time, to);
                                        setFormData({ ...formData, pr_to_time: to, pr_duration_minutes: duration });
                                    }}
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none text-sm bg-white h-[38px]"
                                />
                            </div>

                            <div>
                                <label className="block text-xs font-bold uppercase tracking-wide text-gray-600 mb-1.5">Status</label>
                                <select
                                    value={formData.pr_status}
                                    onChange={(e) => setFormData({ ...formData, pr_status: e.target.value })}
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none text-sm bg-white h-[38px]"
                                >
                                    <option value="APPROVED">Approved</option>
                                    <option value="PENDING">Pending</option>
                                    <option value="REJECTED">Rejected</option>
                                </select>
                            </div>
                        </div>

                        {/* Duration Banner */}
                        <div className="bg-blue-50/70 border border-blue-100 rounded-lg px-4 py-2.5 flex items-center justify-between">
                            <div className="flex items-center gap-2.5">
                                <div className="p-1.5 bg-blue-100 rounded-md text-blue-600">
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                                </div>
                                <span className="text-sm font-semibold text-blue-900">Total Duration Requested</span>
                            </div>
                            <div>
                                <span className="text-xl font-bold text-blue-700">{formData.pr_duration_minutes || 0}</span>
                                <span className="text-xs text-blue-600 ml-1 font-semibold">mins</span>
                            </div>
                        </div>

                        {/* Reason */}
                        <div>
                            <label className="block text-xs font-bold uppercase tracking-wide text-gray-600 mb-1.5">Reason</label>
                            <textarea
                                value={formData.pr_reason}
                                onChange={(e) => setFormData({ ...formData, pr_reason: e.target.value })}
                                rows={3}
                                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none text-sm resize-none bg-white"
                                placeholder="Enter reason for permission..."
                            />
                        </div>

                        {/* Actions */}
                        <div className="flex justify-end gap-3 pt-4 border-t border-gray-100">
                            <button
                                type="button"
                                onClick={() => router.push('/permissions')}
                                className="px-5 py-2 border border-gray-300 text-gray-700 rounded-lg text-sm font-semibold hover:bg-gray-50 transition-colors cursor-pointer"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                disabled={saving}
                                className="px-6 py-2 bg-blue-600 text-white rounded-lg text-sm font-semibold shadow-xs hover:bg-blue-700 transition-colors disabled:opacity-50 flex items-center gap-2 cursor-pointer"
                            >
                                {saving ? (
                                    <>
                                        <svg className="animate-spin h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                                        Saving...
                                    </>
                                ) : 'Add Permission'}
                            </button>
                        </div>
                    </form>
                </div>
            </div>
            {/* Quick Add Permission Type Modal */}
            {quickAddModal.isOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm px-4">
                    <div className="bg-white rounded-xl shadow-xl w-full max-w-md overflow-hidden animate-in fade-in zoom-in duration-200">
                        <div className="p-4 border-b flex justify-between items-center bg-gray-50">
                            <h3 className="font-semibold text-gray-800">
                                Add New Permission Type
                            </h3>
                            <button
                                onClick={() => setQuickAddModal({ isOpen: false, name: '', code: '', maxMinutes: '0', maxCount: '0' })}
                                className="text-gray-400 hover:text-gray-600 transition-colors"
                            >
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                            </button>
                        </div>
                        <form onSubmit={handleQuickAddPermission} className="p-4 space-y-4">
                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">
                                    Permission Code <span className="text-red-500">*</span>
                                </label>
                                <input
                                    type="text"
                                    required
                                    autoFocus
                                    value={quickAddModal.code}
                                    onChange={(e) => setQuickAddModal(prev => ({ ...prev, code: e.target.value }))}
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none uppercase"
                                    placeholder="e.g. SL"
                                />
                            </div>

                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">
                                    Name <span className="text-red-500">*</span>
                                </label>
                                <input
                                    type="text"
                                    required
                                    value={quickAddModal.name}
                                    onChange={(e) => setQuickAddModal(prev => ({ ...prev, name: e.target.value }))}
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none"
                                    placeholder="e.g. Short Leave"
                                />
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">
                                        Max Minutes/Month
                                    </label>
                                    <input
                                        type="number"
                                        value={quickAddModal.maxMinutes}
                                        onChange={(e) => setQuickAddModal(prev => ({ ...prev, maxMinutes: e.target.value }))}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none"
                                        placeholder="0"
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">
                                        Max Count/Month
                                    </label>
                                    <input
                                        type="number"
                                        value={quickAddModal.maxCount}
                                        onChange={(e) => setQuickAddModal(prev => ({ ...prev, maxCount: e.target.value }))}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none"
                                        placeholder="0"
                                    />
                                </div>
                            </div>

                            <div className="flex gap-3 justify-end mt-6">
                                <button
                                    type="button"
                                    onClick={() => setQuickAddModal({ isOpen: false, name: '', code: '', maxMinutes: '0', maxCount: '0' })}
                                    className="px-4 py-2 text-gray-600 bg-gray-100 rounded-lg hover:bg-gray-200 transition-colors font-medium"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-medium"
                                >
                                    Add
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
            <InputFocusFix />
        </div>
    );
}
