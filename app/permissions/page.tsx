'use client';

import { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import InputFocusFix from '@/components/InputFocusFix';
import { focusOnPrimary } from '@/lib/utils/fixInputFocus';
import { useModal } from '@/components/ModalProvider';
import { authenticatedFetch } from "@/app/utils/authHelper";
import { matchesEmployeeFilter, getEmployeeDisplayName } from "@/lib/utils/employeeFilter";


interface Permission {
    pr_permission_id: number;
    pr_employee_id: number;
    pr_date: string;
    pr_from_time: string | null;
    pr_to_time: string | null;
    pr_duration_minutes: number;
    pr_reason: string | null;
    pr_status: 'PENDING' | 'APPROVED' | 'REJECTED';
    pr_created_at: string;
    pr_first_name: string;
    pr_last_name: string;
    pr_employee_code: string;
    pr_company_name: string;
    pr_category_name?: string;
    pr_permission_category_id?: number | string | null;
}

const formatTime = (timeString: string | null) => {
    if (!timeString) return '-';
    return timeString.split(':').slice(0, 2).join(':');
};

const getStatusBadge = (status: string) => {
    switch (status) {
        case 'APPROVED':
            return 'bg-green-100 text-green-800';
        case 'REJECTED':
            return 'bg-red-100 text-red-800';
        default:
            return 'bg-yellow-100 text-yellow-800';
    }
};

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

const formatDateForDisplay = (dateInput: any) => {
    if (!dateInput) return '';
    if (typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateInput)) {
        const [year, month, day] = dateInput.split('-').map(Number);
        return new Date(year, month - 1, day).toLocaleDateString('en-US', {
            weekday: 'short',
            month: 'short',
            day: 'numeric'
        });
    }
    const date = new Date(dateInput);
    if (isNaN(date.getTime())) return '';
    return date.toLocaleDateString('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric'
    });
};

export default function PermissionsPage() {
    const { hasPermission } = usePermissions();
    const router = useRouter();
    const { showAlert, showConfirm } = useModal();
    const [permissions, setPermissions] = useState<Permission[]>([]);
    const [loading, setLoading] = useState(false);
    const [companies, setCompanies] = useState<any[]>([]);
    const [employees, setEmployees] = useState<any[]>([]);
    const [departments, setDepartments] = useState<any[]>([]);
    const [subdepartments, setSubdepartments] = useState<any[]>([]);
    const [selectedCompanyId, setSelectedCompanyId] = useState<string>('');
    const [selectedDepartmentId, setSelectedDepartmentId] = useState<string>('');
    const [selectedSubdepartmentId, setSelectedSubdepartmentId] = useState<string>('');
    const [selectedEmployeeId, setSelectedEmployeeId] = useState<string>('');
    const [employeeSearchTerm, setEmployeeSearchTerm] = useState('');
    const [isEmployeeDropdownOpen, setIsEmployeeDropdownOpen] = useState(false);
    const [selectedStatus, setSelectedStatus] = useState<string>('');
    const [startDate, setStartDate] = useState<string>('');
    const [endDate, setEndDate] = useState<string>('');
    const [deleteModalOpen, setDeleteModalOpen] = useState(false);
    const [idToDelete, setIdToDelete] = useState<number | null>(null);
    const [deleting, setDeleting] = useState(false);
    const [permissionCategories, setPermissionCategories] = useState<any[]>([]);
    const [permissionSaving, setPermissionSaving] = useState(false);
    const [editPermissionModal, setEditPermissionModal] = useState<any>({
        isOpen: false,
        pr_permission_id: '',
        pr_employee_name: '',
        pr_date: '',
        pr_from_time: '',
        pr_to_time: '',
        pr_duration_minutes: 0,
        pr_reason: '',
        pr_permission_category_id: '',
        pr_status: 'APPROVED',
    });

    const filteredEmployees = useMemo(() => {
        return employees.filter((emp: any) => {
            if (
                selectedSubdepartmentId &&
                String(emp.pr_subcategory_id ?? emp.pr_subdepartment_id ?? '') !== selectedSubdepartmentId
            ) {
                return false;
            }
            return matchesEmployeeFilter(emp, employeeSearchTerm);
        });
    }, [employees, employeeSearchTerm, selectedSubdepartmentId]);

    if (!hasPermission('PERMISSIONS', 'view')) {
        return <div className="p-8 text-center text-red-500 font-bold">Access Denied</div>;
    }

    // Fetch permissions automatically on company change (loads data on page load)
    useEffect(() => {
        if (selectedCompanyId) {
            fetchPermissions();
        }
    }, [selectedCompanyId]);

    useEffect(() => {
        setSelectedSubdepartmentId('');
        setSelectedEmployeeId('');
        if (selectedDepartmentId) {
            fetchSubdepartments(selectedDepartmentId);
        } else {
            setSubdepartments([]);
        }
    }, [selectedDepartmentId]);

    // Escape key handler: close open modal/dropdown first, otherwise navigate back
    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            if (editPermissionModal.isOpen) {
                event.preventDefault();
                event.stopImmediatePropagation();
                setEditPermissionModal((prev: any) => ({ ...prev, isOpen: false }));
                return;
            }
            if (deleteModalOpen) {
                event.preventDefault();
                event.stopImmediatePropagation();
                setDeleteModalOpen(false);
                setIdToDelete(null);
                return;
            }
            if (isEmployeeDropdownOpen) {
                event.preventDefault();
                event.stopImmediatePropagation();
                setIsEmployeeDropdownOpen(false);
                return;
            }
            event.preventDefault();
            router.push('/');
        };
        window.addEventListener('keydown', handleKeyDown, true);
        return () => window.removeEventListener('keydown', handleKeyDown, true);
    }, [router, editPermissionModal.isOpen, deleteModalOpen, isEmployeeDropdownOpen]);

    // Set default dates to current month
    useEffect(() => {
        const now = new Date();
        const firstDay = new Date(now.getFullYear(), now.getMonth(), 1);
        const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0);
        setStartDate(formatDateToYYYYMMDD(firstDay));
        setEndDate(formatDateToYYYYMMDD(lastDay));
    }, []);

    // Close dropdown when clicking outside
    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            const target = event.target as HTMLElement;
            if (!target.closest('.employee-dropdown-container')) {
                setIsEmployeeDropdownOpen(false);
            }
        };

        if (isEmployeeDropdownOpen) {
            document.addEventListener('mousedown', handleClickOutside);
            return () => document.removeEventListener('mousedown', handleClickOutside);
        }
    }, [isEmployeeDropdownOpen]);

    useEffect(() => {
        fetchCompanies();
        fetchPermissionCategories();
    }, []);

    useEffect(() => {
        if (selectedCompanyId) {
            fetchDepartments(selectedCompanyId);
            fetchEmployees(selectedCompanyId);
            setSelectedDepartmentId('');
            setSelectedEmployeeId('');
        }
    }, [selectedCompanyId]);

    useEffect(() => {
        if (selectedCompanyId) {
            fetchEmployees(selectedCompanyId, selectedDepartmentId);
            setSelectedEmployeeId('');
        }
    }, [selectedDepartmentId]);

    // Fetched manually via Apply Filters
    /*
    useEffect(() => {
        fetchPermissions();
    }, [selectedCompanyId, selectedDepartmentId, selectedEmployeeId, selectedStatus, startDate, endDate]);
    */

    const fetchCompanies = async () => {
        try {
            const res = await authenticatedFetch('/api/company');
            const data = await res.json();
            if (res.ok) {
                setCompanies(data.data || []);
                if (data.data?.length > 0) {
                    setSelectedCompanyId(String(data.data[0].pr_company_id));
                }
            }
        } catch (err) {
            console.error('Failed to fetch companies:', err);
        }
    };

    const fetchDepartments = async (companyId: string) => {
        try {
            const res = await authenticatedFetch(`/api/department?companyId=${companyId}`);
            const data = await res.json();
            if (res.ok && data.success) {
                setDepartments(data.data || []);
            }
        } catch (err) {
            console.error('Failed to fetch departments:', err);
        }
    };

    const fetchSubdepartments = async (departmentId: string) => {
        try {
            const res = await authenticatedFetch(`/api/department-subcategory?departmentId=${departmentId}`);
            const data = await res.json();
            if (res.ok && data.success) {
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
            let url = `/api/employee?company_id=${companyId}`;
            if (departmentId) {
                url += `&department_id=${departmentId}`;
            }
            const res = await authenticatedFetch(url);
            const data = await res.json();
            if (res.ok && data.success) {
                setEmployees(data.data || []);
            }
        } catch (err) {
            console.error('Failed to fetch employees:', err);
        }
    };

    const fetchPermissions = async () => {
        try {
            setLoading(true);
            const params = new URLSearchParams();
            if (selectedCompanyId) params.append('companyId', selectedCompanyId);
            if (selectedDepartmentId) params.append('departmentId', selectedDepartmentId);
            if (selectedEmployeeId) params.append('employeeId', selectedEmployeeId);
            if (selectedStatus) params.append('status', selectedStatus);
            if (startDate) params.append('startDate', startDate);
            if (endDate) params.append('endDate', endDate);

            const url = `/api/permission?${params.toString()}`;
            console.log('Fetching permissions from:', url);
            
            const res = await authenticatedFetch(url);
            const data = await res.json();
            
            if (res.ok) {
                let list = data.data || [];
                if (selectedSubdepartmentId && !selectedEmployeeId) {
                    const allowedEmpIds = new Set(
                        employees
                            .filter((emp: any) => String(emp.pr_subcategory_id ?? emp.pr_subdepartment_id ?? '') === selectedSubdepartmentId)
                            .map((emp: any) => String(emp.pr_employee_id ?? emp.id))
                    );
                    list = list.filter((p: any) => allowedEmpIds.has(String(p.pr_employee_id)));
                }
                console.log('Fetched permissions successfully:', list.length || 0, 'records');
                setPermissions(list);
            } else {
                console.error('Failed to fetch permissions:', data.message);
                await showAlert(data.message || 'Failed to fetch permissions', 'error');
            }
        } catch (err: any) {
            console.error('Failed to fetch permissions:', err);
            await showAlert('Error connecting to server: ' + err.message, 'error');
        } finally {
            setLoading(false);
        }
    };

    const handleDeletePermission = async () => {
        if (!idToDelete) return;
        setDeleting(true);
        try {
            const res = await authenticatedFetch(`/api/permission?id=${idToDelete}`, { method: 'DELETE' });
            const data = await res.json();
            if (res.ok && data.success) {
                fetchPermissions();
                setDeleteModalOpen(false);
                setIdToDelete(null);
                setTimeout(() => focusOnPrimary(), 100);
            } else {
                await showAlert(data.message || 'Failed to delete permission', 'error');
                setDeleteModalOpen(false);
            }
        } catch (err) {
            console.error('Failed to delete permission:', err);
            setDeleteModalOpen(false);
        } finally {
            setDeleting(false);
        }
    };

    const handleUpdateStatus = async (id: number, status: string) => {
        try {
            const res = await authenticatedFetch('/api/permission', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ pr_permission_id: id, pr_status: status })
            });

            const data = await res.json();
            if (res.ok && data.success) {
                fetchPermissions();
                setTimeout(() => focusOnPrimary(), 100);
            } else {
                await showAlert(data.message || 'Failed to update status', 'error');
            }
        } catch (err) {
            console.error('Failed to update status:', err);
        }
    };

    const fetchPermissionCategories = async () => {
        try {
            const res = await authenticatedFetch('/api/permission-categories');
            const data = await res.json();
            if (data.success) setPermissionCategories(data.data || []);
        } catch (err) { console.error(err); }
    };

    const calcDuration = (from: string, to: string) => {
        if (!from || !to) return 0;
        const [fh, fm] = from.split(':').map(Number);
        const [th, tm] = to.split(':').map(Number);
        return Math.max(0, (th * 60 + tm) - (fh * 60 + fm));
    };

    const handleUpdatePermission = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!editPermissionModal.pr_permission_category_id) {
            await showAlert('Please select a permission type', 'error');
            return;
        }

        if (!editPermissionModal.pr_from_time || !editPermissionModal.pr_to_time) {
            await showAlert('From Time and To Time are required', 'error');
            return;
        }

        if (editPermissionModal.pr_from_time >= editPermissionModal.pr_to_time) {
            await showAlert('To Time must be after From Time', 'error');
            return;
        }

        setPermissionSaving(true);
        try {
            const res = await authenticatedFetch('/api/permission', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pr_permission_id: editPermissionModal.pr_permission_id,
                    pr_date: editPermissionModal.pr_date,
                    pr_from_time: editPermissionModal.pr_from_time,
                    pr_to_time: editPermissionModal.pr_to_time,
                    pr_duration_minutes: editPermissionModal.pr_duration_minutes,
                    pr_reason: editPermissionModal.pr_reason,
                    pr_permission_category_id: editPermissionModal.pr_permission_category_id,
                    pr_status: editPermissionModal.pr_status,
                })
            });
            const data = await res.json();
            if (data.success) {
                await showAlert('Permission updated successfully!', 'success');
                setEditPermissionModal({
                    isOpen: false,
                    pr_permission_id: '',
                    pr_employee_name: '',
                    pr_date: '',
                    pr_from_time: '',
                    pr_to_time: '',
                    pr_duration_minutes: 0,
                    pr_reason: '',
                    pr_permission_category_id: '',
                    pr_status: 'APPROVED',
                });
                fetchPermissions();
            } else {
                await showAlert(data.message || 'Failed to update permission', 'error');
            }
        } catch (err) {
            await showAlert('Error updating permission', 'error');
        } finally {
            setPermissionSaving(false);
        }
    };

    const memoizedCompanyName = useMemo(() => {
        if (companies.length === 0) return 'Loading...';
        return companies.find(c => String(c.pr_company_id) === String(selectedCompanyId))?.pr_company_name || companies[0].pr_company_name;
    }, [companies, selectedCompanyId]);

    const memoizedEmployeeOptions = useMemo(() => {
        return employees.map((emp) => (
            <option key={emp.id} value={emp.id}>
                {getEmployeeDisplayName(emp)}
            </option>
        ));
    }, [employees]);

    const memoizedStats = useMemo(() => {
        return {
            total: permissions.length,
            pending: permissions.filter(p => p.pr_status === 'PENDING').length,
            approved: permissions.filter(p => p.pr_status === 'APPROVED').length,
            rejected: permissions.filter(p => p.pr_status === 'REJECTED').length
        };
    }, [permissions]);

    const memoizedTableRows = useMemo(() => {
        if (permissions.length === 0) return null;

        return permissions.map((perm) => (
            <tr key={perm.pr_permission_id} className="hover:bg-gray-50/50 transition-colors">
                <td className="px-6 py-4 whitespace-nowrap border border-gray-200">
                    <div className="flex items-center gap-3">
                        <div className="w-8 h-8 bg-blue-100 rounded-full flex items-center justify-center">
                            <span className="text-sm font-bold text-blue-700">
                                {perm.pr_first_name?.[0] || 'E'}
                            </span>
                        </div>
                        <div>
                            <p className="text-sm font-medium text-gray-900">
                                {getEmployeeDisplayName(perm)}
                            </p>
                            <p className="text-xs text-gray-500">ID: {perm.pr_employee_id}</p>
                        </div>
                    </div>
                </td>
                <td className="px-6 py-4 whitespace-nowrap border border-gray-200">
                    <p className="text-sm font-medium text-gray-900">
                        {formatDateForDisplay(perm.pr_date)}
                    </p>
                </td>
                <td className="px-6 py-4 whitespace-nowrap border border-gray-200">
                    <p className="text-sm text-gray-900">
                        {formatTime(perm.pr_from_time)} - {formatTime(perm.pr_to_time)}
                    </p>
                </td>
                <td className="px-6 py-4 whitespace-nowrap border border-gray-200">
                    <span className="px-2 py-1 bg-gray-100 rounded text-sm font-medium text-gray-800">
                        {perm.pr_duration_minutes} mins
                    </span>
                </td>
                <td className="px-6 py-4 whitespace-nowrap border border-gray-200">
                    <span className="text-sm text-gray-700">
                        {perm.pr_category_name || '-'}
                    </span>
                </td>
                <td className="px-6 py-4 border border-gray-200">
                    <p className="text-sm text-gray-600 max-w-xs truncate">
                        {perm.pr_reason || '-'}
                    </p>
                </td>
                <td className="px-6 py-4 whitespace-nowrap border border-gray-200">
                    <span className={`px-3 py-1 rounded-full text-xs font-semibold ${getStatusBadge(perm.pr_status)}`}>
                        {perm.pr_status}
                    </span>
                </td>
                <td className="px-6 py-4 whitespace-nowrap border border-gray-200">
                    <div className="flex items-center gap-2">
                        {hasPermission('PERMISSIONS', 'edit') && (
                            <button
                                onClick={() => setEditPermissionModal({
                                    isOpen: true,
                                    pr_permission_id: perm.pr_permission_id,
                                    pr_employee_name: getEmployeeDisplayName(perm),
                                    pr_date: formatDateToYYYYMMDD(perm.pr_date),
                                    pr_from_time: perm.pr_from_time ? perm.pr_from_time.slice(0, 5) : '09:00',
                                    pr_to_time: perm.pr_to_time ? perm.pr_to_time.slice(0, 5) : '09:30',
                                    pr_duration_minutes: perm.pr_duration_minutes,
                                    pr_reason: perm.pr_reason || '',
                                    pr_permission_category_id: perm.pr_permission_category_id || '',
                                    pr_status: perm.pr_status || 'PENDING',
                                })}
                                className="p-2 text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                                title="Edit"
                            >
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                                </svg>
                            </button>
                        )}
                        {perm.pr_status === 'PENDING' && (
                            <>
                                {hasPermission('PERMISSIONS', 'edit') && (
                                    <button
                                        onClick={() => handleUpdateStatus(perm.pr_permission_id, 'APPROVED')}
                                        className="p-2 text-green-600 hover:bg-green-50 rounded-lg transition-colors"
                                        title="Approve"
                                    >
                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                                        </svg>
                                    </button>
                                )}
                                {hasPermission('PERMISSIONS', 'edit') && (
                                    <button
                                        onClick={() => handleUpdateStatus(perm.pr_permission_id, 'REJECTED')}
                                        className="p-2 text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                                        title="Reject"
                                    >
                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                        </svg>
                                    </button>
                                )}
                            </>
                        )}
                        {hasPermission('PERMISSIONS', 'delete') && (
                            <button
                                onClick={() => {
                                    setIdToDelete(perm.pr_permission_id);
                                    setDeleteModalOpen(true);
                                }}
                                className="p-2 text-gray-600 hover:bg-gray-100 rounded-lg transition-colors"
                                title="Delete"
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
    }, [permissions]);

    return (
        <div className="min-h-screen bg-white p-4 md:p-6 lg:p-8">
            <div className="w-full">
                {/* Header */}
                <div className="mb-8">

                    <div className="mt-2 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
                        <div>
                            <h1 className="text-2xl md:text-2xl font-bold text-gray-900">Permission Management</h1>
                            <p className="text-gray-600 mt-2">Manage employee short-time permissions</p>
                        </div>
                        {hasPermission('PERMISSIONS', 'create') ? (
                            <Link
                                href="/permissions/add"
                                className="primary-action px-6 py-3 bg-blue-600 text-white rounded-lg font-semibold text-sm hover:bg-blue-700 transition-colors shadow-sm flex items-center gap-2"
                            >
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                                </svg>
                                Add Permission
                            </Link>
                        ) : (
                            <div className="px-3 py-1.5 bg-red-50 text-red-600 border border-red-100 text-xs font-bold rounded-lg uppercase">Read Only</div>
                        )}
                    </div>
                </div>

                {/* Main Container */}
                <div className="bg-white overflow-hidden">

                    {/* Inline Delete Confirmation */}
                    {deleteModalOpen && (
                        <div className="m-6 border border-red-200 rounded-lg bg-red-50">
                            <div className="flex items-center gap-3 mb-3">
                                <div className="w-10 h-10 bg-red-100 rounded-full flex items-center justify-center flex-shrink-0 text-red-600">
                                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
                                    </svg>
                                </div>
                                <div>
                                    <h3 className="text-lg font-bold text-gray-900">Delete Permission</h3>
                                    <p className="text-gray-600 text-sm">Are you sure you want to delete this permission? This action cannot be undone.</p>
                                </div>
                            </div>
                            <div className="flex gap-3">
                                <button
                                    onClick={handleDeletePermission}
                                    disabled={deleting}
                                    className="bg-red-600 text-white font-bold px-6 py-2 rounded-lg hover:bg-red-700 transition-colors disabled:opacity-50"
                                >
                                    {deleting ? 'Deleting...' : 'Yes, Delete'}
                                </button>
                                <button
                                    onClick={() => {
                                        setDeleteModalOpen(false);
                                        setIdToDelete(null);
                                        setTimeout(() => focusOnPrimary(), 100);
                                    }}
                                    className="px-6 py-2 bg-white border border-gray-300 text-gray-700 font-bold rounded-lg hover:bg-gray-100 transition-colors"
                                >
                                    Cancel
                                </button>
                            </div>
                        </div>
                    )}

                    {/* Filters */}
                    <div className="p-2 border-b border-gray-200">
                        <h3 className="text-lg font-semibold text-gray-800 mb-2">Filters</h3>
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-7 gap-3 items-end">
                             {/* Department Filter */}
                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-2">Department</label>
                                <select
                                    value={selectedDepartmentId}
                                    onChange={(e) => setSelectedDepartmentId(e.target.value)}
                                    className="w-full px-3 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none text-sm"
                                    disabled={!selectedCompanyId}
                                >
                                    <option value="">All Departments</option>
                                    {departments.map((dept) => (
                                        <option key={dept.pr_department_id} value={dept.pr_department_id}>
                                            {dept.pr_department_name}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            {/* Sub-Department Filter */}
                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-2">Sub-Department</label>
                                <select
                                    value={selectedSubdepartmentId}
                                    onChange={(e) => {
                                        setSelectedSubdepartmentId(e.target.value);
                                        setSelectedEmployeeId('');
                                    }}
                                    disabled={!selectedCompanyId || !selectedDepartmentId}
                                    className="w-full px-3 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none text-sm disabled:bg-gray-100 disabled:text-gray-400"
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

                            {/* Employee Filter */}
                            <div className="relative employee-dropdown-container">
                                <label className="block text-sm font-medium text-gray-700 mb-2">Employee</label>
                                <div className="relative">
                                    <input
                                        type="text"
                                        placeholder={selectedCompanyId ? "Search Employee..." : "Select Company First"}
                                        value={
                                            isEmployeeDropdownOpen 
                                                ? employeeSearchTerm 
                                                : selectedEmployeeId 
                                                    ? getEmployeeDisplayName(employees.find(e => String(e.id) === String(selectedEmployeeId)))
                                                    : 'All Employees'
                                        }
                                        onChange={(e) => {
                                            setEmployeeSearchTerm(e.target.value);
                                            setIsEmployeeDropdownOpen(true);
                                        }}
                                        onFocus={(e) => {
                                            if (selectedCompanyId) {
                                                setEmployeeSearchTerm('');
                                                setIsEmployeeDropdownOpen(true);
                                            }
                                        }}
                                        onKeyDown={(e) => { if (e.key === 'Escape') setIsEmployeeDropdownOpen(false); }}
                                        className={`w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none text-sm ${!selectedCompanyId ? 'bg-gray-50 text-gray-400' : 'bg-white cursor-text'} pr-10`}
                                        disabled={!selectedCompanyId}
                                    />
                                    {selectedEmployeeId && (
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                setSelectedEmployeeId('');
                                                setEmployeeSearchTerm('');
                                                setIsEmployeeDropdownOpen(false);
                                            }}
                                            className="absolute right-8 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                                            title="Clear Selection"
                                        >
                                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                            </svg>
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        aria-label="Toggle employee list"
                                        tabIndex={-1}
                                        disabled={!selectedCompanyId}
                                        onClick={(e) => {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            if (selectedCompanyId) {
                                                setIsEmployeeDropdownOpen(prev => !prev);
                                            }
                                        }}
                                        className="absolute inset-y-0 right-0 flex items-center pr-3 text-gray-400 hover:text-gray-600 disabled:cursor-not-allowed disabled:text-gray-300 cursor-pointer"
                                    >
                                        <svg className={`h-4 w-4 transition-transform ${isEmployeeDropdownOpen ? 'rotate-180 text-blue-600' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                        </svg>
                                    </button>

                                    {isEmployeeDropdownOpen && (
                                        <div className="absolute z-50 w-full mt-1 bg-white border border-gray-200 rounded-lg shadow-lg max-h-60 overflow-y-auto">
                                            <div
                                                className="px-4 py-2 hover:bg-blue-50 cursor-pointer text-sm text-gray-700 border-b border-gray-100"
                                                onClick={() => {
                                                    setSelectedEmployeeId('');
                                                    setEmployeeSearchTerm('');
                                                    setIsEmployeeDropdownOpen(false);
                                                }}
                                            >
                                                All Employees
                                            </div>
                                            {filteredEmployees.length > 0 ? (
                                                filteredEmployees.map(emp => (
                                                    <div
                                                        key={emp.id}
                                                        className="px-4 py-2 hover:bg-blue-50 cursor-pointer text-sm text-gray-700"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            setSelectedEmployeeId(String(emp.pr_employee_id));
                                                            setEmployeeSearchTerm('');
                                                            setIsEmployeeDropdownOpen(false);
                                                        }}
                                                    >
                                                        {getEmployeeDisplayName(emp)} (ID: {emp.pr_employee_id})
                                                    </div>
                                                ))
                                            ) : (
                                                <div className="px-4 py-3 text-sm text-gray-500 text-center">No employees found</div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            </div>

                            {/* Status Filter */}
                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-2">Status</label>
                                <select
                                    value={selectedStatus}
                                    onChange={(e) => setSelectedStatus(e.target.value)}
                                    className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none text-sm"
                                >
                                    <option value="">All Status</option>
                                    <option value="PENDING">Pending</option>
                                    <option value="APPROVED">Approved</option>
                                    <option value="REJECTED">Rejected</option>
                                </select>
                            </div>

                            {/* Start Date */}
                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-2">From Date</label>
                                <input
                                    type="date"
                                    min="1900-01-01"
                                    max="9999-12-31"
                                    value={startDate}
                                    onChange={(e) => setStartDate(e.target.value)}
                                    className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none text-sm"
                                />
                            </div>

                            {/* End Date */}
                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-2">To Date</label>
                                <input
                                    type="date"
                                    min="1900-01-01"
                                    max="9999-12-31"
                                    value={endDate}
                                    onChange={(e) => setEndDate(e.target.value)}
                                    className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none text-sm"
                                />
                            </div>

                            <div className="flex items-end">
                                <button
                                    onClick={fetchPermissions}
                                    disabled={loading || !selectedCompanyId}
                                    className="w-full px-4 py-2.5 bg-blue-600 text-white rounded-lg font-bold hover:bg-blue-700 transition-all shadow-sm disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
                                >
                                    {loading ? (
                                        <svg className="animate-spin h-4 w-4 text-white" fill="none" viewBox="0 0 24 24">
                                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                                        </svg>
                                    ) : (
                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                                        </svg>
                                    )}
                                    Apply Filters
                                </button>
                            </div>
                        </div>
                    </div>

                    {/* Stats */}
                    <div className="p-6 border-b border-gray-200">
                        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                            <div className="bg-blue-50 rounded-xl p-4">
                                <p className="text-sm font-medium text-blue-600">Total</p>
                                <p className="text-2xl font-bold text-blue-900">{memoizedStats.total}</p>
                            </div>
                            <div className="bg-yellow-50 rounded-xl p-4">
                                <p className="text-sm font-medium text-yellow-600">Pending</p>
                                <p className="text-2xl font-bold text-yellow-900">
                                    {memoizedStats.pending}
                                </p>
                            </div>
                            <div className="bg-green-50 rounded-xl p-4">
                                <p className="text-sm font-medium text-green-600">Approved</p>
                                <p className="text-2xl font-bold text-green-900">
                                    {memoizedStats.approved}
                                </p>
                            </div>
                            <div className="bg-red-50 rounded-xl p-4">
                                <p className="text-sm font-medium text-red-600">Rejected</p>
                                <p className="text-2xl font-bold text-red-900">
                                    {memoizedStats.rejected}
                                </p>
                            </div>
                        </div>
                    </div>

                    {/* Table */}
                    <div className="hidden md:block p-4">
                        {loading ? (
                            <div className="p-12 text-center">
                                <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
                                <p className="mt-4 text-gray-600">Loading permissions...</p>
                            </div>
                        ) : (
                            <div className="overflow-x-auto border border-gray-300 rounded-lg">
                            <table className="w-full border-collapse">
                                <thead className="bg-gray-50">
                                    <tr>
                                        <th className="px-6 py-3.5 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider border border-gray-200">Employee</th>
                                        <th className="px-6 py-3.5 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider border border-gray-200">Date</th>
                                        <th className="px-6 py-3.5 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider border border-gray-200">Time</th>
                                        <th className="px-6 py-3.5 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider border border-gray-200">Duration</th>
                                        <th className="px-6 py-3.5 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider border border-gray-200">Type</th>
                                        <th className="px-6 py-3.5 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider border border-gray-200">Reason</th>
                                        <th className="px-6 py-3.5 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider border border-gray-200">Status</th>
                                        <th className="px-6 py-3.5 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider border border-gray-200">Actions</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-200">
                                    {memoizedTableRows || (
                                        <tr>
                                            <td colSpan={8} className="px-6 py-12 text-center">
                                                <div className="mx-auto max-w-xs">
                                                    <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-4">
                                                        <svg className="w-8 h-8 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                                                        </svg>
                                                    </div>
                                                    <p className="text-gray-500 font-medium">No results to show</p>
                                                    <p className="text-gray-400 text-sm mt-1">Set your filters and click <strong>Apply Filters</strong> to view records.</p>
                                                </div>
                                            </td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                            </div>
                        )}
                    </div>

                    {/* Mobile Cards */}
                    <div className="block md:hidden divide-y divide-gray-200 p-4">
                        {loading ? (
                            <div className="p-8 text-center text-gray-500">Loading permissions...</div>
                        ) : permissions.length === 0 ? (
                            <div className="p-8 text-center text-gray-500">No permissions found.</div>
                        ) : (
                            permissions.map((perm) => (
                                <div key={perm.pr_permission_id} className="py-3 space-y-2">
                                    <div className="flex items-center justify-between">
                                        <div className="font-bold text-gray-900 text-sm">{getEmployeeDisplayName(perm)}</div>
                                        <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${getStatusBadge(perm.pr_status)}`}>
                                            {perm.pr_status}
                                        </span>
                                    </div>
                                    <div className="text-xs text-gray-600 flex justify-between">
                                        <span>Date: {formatDateForDisplay(perm.pr_date)}</span>
                                        <span>{formatTime(perm.pr_from_time)} - {formatTime(perm.pr_to_time)} ({perm.pr_duration_minutes}m)</span>
                                    </div>
                                    {perm.pr_reason && (
                                        <div className="text-xs text-gray-500 bg-gray-50 p-2 rounded">{perm.pr_reason}</div>
                                    )}
                                </div>
                            ))
                        )}
                    </div>
                </div>
            </div>
            {/* Edit Permission Modal */}
            {editPermissionModal.isOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm px-4">
                    <div className="bg-white rounded-xl shadow-xl w-full max-w-lg overflow-hidden animate-in fade-in zoom-in duration-200">
                        <div className="p-4 border-b flex justify-between items-center bg-gray-50">
                            <h3 className="font-bold text-gray-800 flex items-center gap-2">
                                <svg className="w-5 h-5 text-purple-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                                </svg>
                                Edit Permission Entry
                            </h3>
                            <button
                                onClick={() => setEditPermissionModal((prev: any) => ({ ...prev, isOpen: false }))}
                                className="text-gray-400 hover:text-gray-600 transition-colors"
                            >
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                            </button>
                        </div>
                        <form onSubmit={handleUpdatePermission} className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
                            <div>
                                <label className="block text-sm font-semibold text-gray-500 mb-1">Employee</label>
                                <div className="text-sm font-medium text-gray-800 bg-gray-50 px-3 py-2 rounded-lg border">
                                    {editPermissionModal.pr_employee_name}
                                </div>
                            </div>

                            <div>
                                <label className="block text-sm font-semibold text-gray-700 mb-1">Permission Type <span className="text-red-500">*</span></label>
                                <select 
                                    required 
                                    value={editPermissionModal.pr_permission_category_id} 
                                    onChange={e => setEditPermissionModal({
                                        ...editPermissionModal, 
                                        pr_permission_category_id: e.target.value
                                    })} 
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 bg-white text-sm"
                                >
                                    <option value="">Select Type</option>
                                    {permissionCategories.map((cat: any) => (
                                        <option key={cat.pr_permission_id} value={cat.pr_permission_id}>
                                            {cat.pr_permission_name}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            
                            <div>
                                <label className="block text-sm font-semibold text-gray-700 mb-1">Date <span className="text-red-500">*</span></label>
                                <input 
                                    type="date" 
                                    required 
                                    min="1900-01-01"
                                    max="9999-12-31"
                                    value={editPermissionModal.pr_date} 
                                    onChange={e => setEditPermissionModal({
                                        ...editPermissionModal, 
                                        pr_date: e.target.value
                                    })} 
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 bg-white text-sm" 
                                />
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-sm font-semibold text-gray-700 mb-1">From Time <span className="text-red-500">*</span></label>
                                    <input 
                                        type="time" 
                                        required 
                                        value={editPermissionModal.pr_from_time} 
                                        onChange={e => {
                                            const from = e.target.value;
                                            const duration = calcDuration(from, editPermissionModal.pr_to_time);
                                            setEditPermissionModal({
                                                ...editPermissionModal, 
                                                pr_from_time: from,
                                                pr_duration_minutes: duration
                                            });
                                        }} 
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 bg-white text-sm" 
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-semibold text-gray-700 mb-1">To Time <span className="text-red-500">*</span></label>
                                    <input 
                                        type="time" 
                                        required 
                                        value={editPermissionModal.pr_to_time} 
                                        onChange={e => {
                                            const to = e.target.value;
                                            const duration = calcDuration(editPermissionModal.pr_from_time, to);
                                            setEditPermissionModal({
                                                ...editPermissionModal, 
                                                pr_to_time: to,
                                                pr_duration_minutes: duration
                                            });
                                        }} 
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 bg-white text-sm" 
                                    />
                                </div>
                            </div>

                            <div className="bg-gradient-to-r from-purple-50 to-indigo-50 border border-purple-100 rounded-xl p-4 flex items-center justify-between shadow-sm">
                                <div className="flex items-center gap-3">
                                    <div className="p-2 bg-purple-100 rounded-lg text-purple-600">
                                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                                        </svg>
                                    </div>
                                    <span className="text-sm font-semibold text-purple-900">Total Duration</span>
                                </div>
                                <div className="text-right">
                                    <span className="text-2xl font-bold text-purple-700">{editPermissionModal.pr_duration_minutes || 0}</span>
                                    <span className="text-sm text-purple-600 ml-1 font-semibold">mins</span>
                                </div>
                            </div>

                            <div>
                                <label className="block text-sm font-semibold text-gray-700 mb-1">Reason</label>
                                <textarea 
                                    value={editPermissionModal.pr_reason} 
                                    onChange={e => setEditPermissionModal({
                                        ...editPermissionModal, 
                                        pr_reason: e.target.value
                                    })} 
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 bg-white text-sm" 
                                    rows={2}
                                    placeholder="Enter reason for permission..."
                                />
                            </div>

                            <div>
                                <label className="block text-sm font-semibold text-gray-700 mb-1">Status</label>
                                <select 
                                    value={editPermissionModal.pr_status} 
                                    onChange={e => setEditPermissionModal({
                                        ...editPermissionModal, 
                                        pr_status: e.target.value
                                    })} 
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 bg-white text-sm"
                                >
                                    <option value="APPROVED">Approved</option>
                                    <option value="PENDING">Pending</option>
                                    <option value="REJECTED">Rejected</option>
                                </select>
                            </div>

                            <div className="pt-4 border-t flex justify-end gap-3">
                                <button
                                    type="button"
                                    onClick={() => setEditPermissionModal((prev: any) => ({ ...prev, isOpen: false }))}
                                    className="px-4 py-2 border border-gray-300 rounded-lg text-gray-700 font-semibold hover:bg-gray-50 transition-colors"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={permissionSaving}
                                    className="px-4 py-2 bg-purple-600 text-white rounded-lg font-semibold hover:bg-purple-700 transition-colors disabled:opacity-50"
                                >
                                    {permissionSaving ? 'Saving...' : 'Save Changes'}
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
