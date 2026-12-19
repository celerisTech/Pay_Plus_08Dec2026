'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import InputFocusFix from '@/components/InputFocusFix';
import { focusOnPrimary } from '@/lib/utils/fixInputFocus';
import { useModal } from '@/components/ModalProvider';
import { CheckCircle2, XCircle } from 'lucide-react';
import { authenticatedFetch } from "@/app/utils/authHelper";
import { getActiveCompanyId, resolveActiveCompany } from "@/app/utils/companyHelper";
import { fetchWithCache } from "@/lib/apiCache";
import { parseJsonSafely } from "@/lib/safeJson";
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

function parsePermissionReason(rawReason: string | null): { reasonText: string; rejectionNote: string | null } {
    if (!rawReason) return { reasonText: '', rejectionNote: null };
    const match = rawReason.match(/\[Rejection Reason:\s*([^\]]+)\]/);
    if (!match) return { reasonText: rawReason, rejectionNote: null };
    const cleaned = rawReason.replace(/\s*\[Rejection Reason:[^\]]*\]/g, '').trim();
    return { reasonText: cleaned, rejectionNote: match[1].trim() };
}

interface PermissionPendingActionsProps {
    perm: Permission;
    canEdit: boolean;
    canDelete: boolean;
    isMobile?: boolean;
    onEdit: () => void;
    onApprove: () => void;
    onReject: () => void;
    onCancel: () => void;
}

function renderPermissionPendingActions({
    perm,
    canEdit,
    canDelete,
    isMobile = false,
    onEdit,
    onApprove,
    onReject,
    onCancel,
}: PermissionPendingActionsProps) {
    if (perm.pr_status !== 'PENDING') return null;

    const editClass = isMobile
        ? 'flex-1 py-2 text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors text-center'
        : 'px-3 py-1.5 text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors shadow-xs inline-flex items-center gap-1';
    const approveClass = isMobile
        ? 'flex-1 py-2 text-xs font-bold text-white bg-green-600 hover:bg-green-700 rounded-lg transition-colors inline-flex items-center justify-center gap-1'
        : 'px-3 py-1.5 text-xs font-bold text-white bg-green-600 hover:bg-green-700 rounded-lg transition-colors shadow-xs inline-flex items-center gap-1';
    const rejectClass = isMobile
        ? 'flex-1 py-2 text-xs font-bold text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors inline-flex items-center justify-center gap-1'
        : 'px-3 py-1.5 text-xs font-bold text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors shadow-xs inline-flex items-center gap-1';
    const cancelClass = isMobile
        ? 'px-3 py-2 text-xs font-semibold text-red-600 bg-red-50 hover:bg-red-100 rounded-lg transition-colors border border-red-200'
        : 'px-3 py-1.5 text-xs font-semibold text-red-600 bg-red-50 hover:bg-red-100 rounded-lg transition-colors border border-red-200';

    return (
        <div className={isMobile ? 'flex flex-wrap gap-2 pt-1' : 'inline-flex items-center justify-end gap-1.5'}>
            {canEdit && (
                <>
                    <button
                        onClick={onEdit}
                        className={editClass}
                        title="Edit Permission Request"
                    >
                        Edit
                    </button>
                    <button
                        onClick={onApprove}
                        className={approveClass}
                        title="Approve Permission Request"
                    >
                        <CheckCircle2 className="w-3.5 h-3.5" /> Approve
                    </button>
                    <button
                        onClick={onReject}
                        className={rejectClass}
                        title="Reject Permission Request"
                    >
                        <XCircle className="w-3.5 h-3.5" /> Reject
                    </button>
                </>
            )}
            {canDelete && (
                <button
                    onClick={onCancel}
                    className={cancelClass}
                    title="Cancel Permission Request"
                >
                    Cancel
                </button>
            )}
        </div>
    );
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

function buildEditPermissionModalState(perm: Permission, reasonText: string) {
    return {
        isOpen: true,
        pr_permission_id: perm.pr_permission_id,
        pr_employee_name: getEmployeeDisplayName(perm),
        pr_date: formatDateToYYYYMMDD(perm.pr_date),
        pr_from_time: perm.pr_from_time ? perm.pr_from_time.slice(0, 5) : '09:00',
        pr_to_time: perm.pr_to_time ? perm.pr_to_time.slice(0, 5) : '09:30',
        pr_duration_minutes: perm.pr_duration_minutes,
        pr_reason: reasonText,
        pr_permission_category_id: perm.pr_permission_category_id || '',
        pr_status: perm.pr_status || 'PENDING',
    };
}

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
    const [permissionCategories, setPermissionCategories] = useState<any[]>([]);
    const [permissionSaving, setPermissionSaving] = useState(false);
    const [approvalModalPermission, setApprovalModalPermission] = useState<Permission | null>(null);
    const [rejectionModalPermission, setRejectionModalPermission] = useState<Permission | null>(null);
    const [rejectionReasonText, setRejectionReasonText] = useState('');
    const [actionLoading, setActionLoading] = useState(false);
    const fetchPermissionsRef = useRef<((overrides?: { status?: string; startDate?: string; endDate?: string }) => Promise<void>) | null>(null);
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
            if (approvalModalPermission) {
                event.preventDefault();
                event.stopImmediatePropagation();
                setApprovalModalPermission(null);
                return;
            }
            if (rejectionModalPermission) {
                event.preventDefault();
                event.stopImmediatePropagation();
                setRejectionModalPermission(null);
                setRejectionReasonText('');
                return;
            }
            if (editPermissionModal.isOpen) {
                event.preventDefault();
                event.stopImmediatePropagation();
                setEditPermissionModal((prev: any) => ({ ...prev, isOpen: false }));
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
    }, [router, approvalModalPermission, rejectionModalPermission, editPermissionModal.isOpen, isEmployeeDropdownOpen]);

    // Sync status filter from URL (?status=PENDING), start immediately with active company, and preload metadata
    useEffect(() => {
        const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
        const statusParam = params?.get('status')?.toUpperCase() || '';
        if (statusParam === 'PENDING' || statusParam === 'APPROVED' || statusParam === 'REJECTED') {
            setSelectedStatus(statusParam);
            setStartDate('');
            setEndDate('');
        } else {
            const now = new Date();
            const firstDay = new Date(now.getFullYear(), now.getMonth(), 1);
            const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0);
            setStartDate(formatDateToYYYYMMDD(firstDay));
            setEndDate(formatDateToYYYYMMDD(lastDay));
        }

        const activeCompId = getActiveCompanyId();
        if (activeCompId) {
            setSelectedCompanyId(activeCompId);
        }

        void fetchCompanies();
        void fetchPermissionCategories();
    }, []);

    // Listen for in-page notification clicks and browser history navigation
    useEffect(() => {
        const handleStatusFilter = (e: Event) => {
            const detail = (e as CustomEvent<string>).detail?.toUpperCase();
            if (detail === 'PENDING' || detail === 'APPROVED' || detail === 'REJECTED') {
                setSelectedStatus(detail);
                setStartDate('');
                setEndDate('');
                if (selectedCompanyId) {
                    void fetchPermissionsRef.current?.({ status: detail, startDate: '', endDate: '' });
                }
            }
        };
        const handlePopState = () => {
            const params = new URLSearchParams(window.location.search);
            const statusParam = params.get('status')?.toUpperCase() || '';
            if (statusParam === 'PENDING' || statusParam === 'APPROVED' || statusParam === 'REJECTED') {
                setSelectedStatus(statusParam);
                setStartDate('');
                setEndDate('');
                if (selectedCompanyId) {
                    void fetchPermissionsRef.current?.({ status: statusParam, startDate: '', endDate: '' });
                }
            }
        };
        window.addEventListener('permission-status-filter', handleStatusFilter);
        window.addEventListener('popstate', handlePopState);
        return () => {
            window.removeEventListener('permission-status-filter', handleStatusFilter);
            window.removeEventListener('popstate', handlePopState);
        };
    }, [selectedCompanyId]);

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
            const data = await fetchWithCache(`/api/department?companyId=${companyId}`);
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
            if (departmentId) {
                url += `&department_id=${departmentId}`;
            }
            const data = await fetchWithCache(url);
            if (data?.success) {
                setEmployees(data.data || []);
            }
        } catch (err) {
            console.error('Failed to fetch employees:', err);
        }
    };

    const fetchPermissions = async (overrides?: {
        status?: string;
        startDate?: string;
        endDate?: string;
    }) => {
        try {
            setLoading(true);
            const params = new URLSearchParams();
            const effectiveStatus = overrides?.status !== undefined ? overrides.status : selectedStatus;
            const effectiveStartDate = overrides?.startDate !== undefined ? overrides.startDate : startDate;
            const effectiveEndDate = overrides?.endDate !== undefined ? overrides.endDate : endDate;
            if (selectedCompanyId) params.append('companyId', selectedCompanyId);
            if (selectedDepartmentId) params.append('departmentId', selectedDepartmentId);
            if (selectedEmployeeId) params.append('employeeId', selectedEmployeeId);
            if (effectiveStatus) params.append('status', effectiveStatus);
            if (effectiveStartDate) params.append('startDate', effectiveStartDate);
            if (effectiveEndDate) params.append('endDate', effectiveEndDate);

            const url = `/api/permission?${params.toString()}`;

            const res = await authenticatedFetch(url);
            const data = await parseJsonSafely(res);
            
            if (res.ok && data.success) {
                let list = data.data || [];
                if (selectedSubdepartmentId && !selectedEmployeeId) {
                    const allowedEmpIds = new Set(
                        employees
                            .filter((emp: any) => String(emp.pr_subcategory_id ?? emp.pr_subdepartment_id ?? '') === selectedSubdepartmentId)
                            .map((emp: any) => String(emp.pr_employee_id ?? emp.id))
                    );
                    list = list.filter((p: any) => allowedEmpIds.has(String(p.pr_employee_id)));
                }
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
    fetchPermissionsRef.current = fetchPermissions;

    const handleCancelPermission = async (id: number) => {
        const confirmed = await showConfirm(
            'Are you sure you want to cancel and delete this pending permission request?',
            'Cancel Permission Request'
        );
        if (!confirmed) return;

        setActionLoading(true);
        try {
            const res = await authenticatedFetch(`/api/permission?id=${id}`, { method: 'DELETE' });
            const data = await parseJsonSafely(res);
            if (res.ok && data.success) {
                await showAlert('Permission request cancelled', 'success');
                fetchPermissions();
                if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('refresh-pending-requests'));
                }
                setTimeout(() => focusOnPrimary(), 100);
            } else {
                await showAlert(data.message || 'Failed to cancel permission', 'error');
            }
        } catch (err) {
            console.error('Failed to cancel permission:', err);
            await showAlert('Failed to cancel permission', 'error');
        } finally {
            setActionLoading(false);
        }
    };

    const handleUpdateStatus = async (
        id: number,
        status: 'APPROVED' | 'REJECTED',
        rejectionRemarks = ''
    ) => {
        setActionLoading(true);
        try {
            const res = await authenticatedFetch('/api/permission', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pr_permission_id: id,
                    pr_status: status,
                    ...(status === 'REJECTED' && rejectionRemarks.trim()
                        ? { pr_rejection_reason: rejectionRemarks.trim() }
                        : {})
                })
            });

            const data = await parseJsonSafely(res);
            if (res.ok && data.success) {
                await showAlert(
                    `Permission request ${status === 'APPROVED' ? 'approved' : 'rejected'} successfully`,
                    'success'
                );
                setApprovalModalPermission(null);
                setRejectionModalPermission(null);
                setRejectionReasonText('');
                fetchPermissions();
                if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('refresh-pending-requests'));
                }
                setTimeout(() => focusOnPrimary(), 100);
            } else {
                await showAlert(data.message || 'Failed to update status', 'error');
            }
        } catch (err) {
            console.error('Failed to update status:', err);
            await showAlert('Failed to update status', 'error');
        } finally {
            setActionLoading(false);
        }
    };

    const fetchPermissionCategories = async () => {
        try {
            const data = await fetchWithCache('/api/permission-categories');
            if (data?.success) setPermissionCategories(data.data || []);
        } catch (err) { console.error(err); }
    };

    const calcDuration = (from: string, to: string) => {
        if (!from || !to) return 0;
        const [fh, fm] = from.split(':').map(Number);
        const [th, tm] = to.split(':').map(Number);
        return Math.max(0, (th * 60 + tm) - (fh * 60 + fm));
    };

    const submitEditPermission = async (overrideStatus?: string) => {
        if (!editPermissionModal.pr_permission_id) {
            await showAlert('Permission record ID is missing. Please reopen and try again.', 'error');
            return;
        }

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

        const targetStatus = overrideStatus || editPermissionModal.pr_status;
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
                    pr_status: targetStatus,
                })
            });
            const data = await parseJsonSafely(res);
            if (res.ok && data.success) {
                await showAlert(
                    overrideStatus === 'APPROVED'
                        ? 'Permission updated and approved successfully!'
                        : 'Permission updated successfully!',
                    'success'
                );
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
                if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('refresh-pending-requests'));
                }
            } else {
                await showAlert(data.message || `Failed to update permission (HTTP ${res.status})`, 'error');
            }
        } catch (err: unknown) {
            console.error('Failed to update permission:', err);
            const message = err instanceof Error && err.message ? err.message : 'Error updating permission';
            await showAlert(message, 'error');
        } finally {
            setPermissionSaving(false);
        }
    };

    const handleUpdatePermission = async (e: React.FormEvent) => {
        e.preventDefault();
        await submitEditPermission();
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

        return permissions.map((perm) => {
            const { reasonText, rejectionNote } = parsePermissionReason(perm.pr_reason);
            return (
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
                        <p className="text-sm text-gray-600 max-w-xs truncate" title={reasonText || undefined}>
                            {reasonText || '-'}
                        </p>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap border border-gray-200">
                        <span className={`px-3 py-1 rounded-full text-xs font-semibold ${getStatusBadge(perm.pr_status)}`}>
                            {perm.pr_status}
                        </span>
                        {perm.pr_status === 'REJECTED' && rejectionNote && (
                            <div
                                className="text-[11px] text-red-600 mt-1 max-w-[160px] whitespace-normal leading-tight"
                                title={rejectionNote}
                            >
                                Reason: {rejectionNote}
                            </div>
                        )}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap border border-gray-200 text-right">
                        {renderPermissionPendingActions({
                            perm,
                            canEdit: hasPermission('PERMISSIONS', 'edit'),
                            canDelete: hasPermission('PERMISSIONS', 'delete'),
                            isMobile: false,
                            onEdit: () => setEditPermissionModal(buildEditPermissionModalState(perm, reasonText)),
                            onApprove: () => setApprovalModalPermission(perm),
                            onReject: () => {
                                setRejectionReasonText('');
                                setRejectionModalPermission(perm);
                            },
                            onCancel: () => handleCancelPermission(perm.pr_permission_id),
                        })}
                    </td>
                </tr>
            );
        });
    }, [permissions, hasPermission]);

    return (
        <div className="min-h-screen bg-white px-4 md:px-6 lg:px-8 pt-2 md:pt-3 pb-4 md:pb-6">
            <div className="w-full">
                {/* Header */}
                <div className="mb-4">

                    <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
                        <div>
                            <h1 className="text-2xl md:text-2xl font-bold text-gray-900">Permission Management</h1>
                            <p className="text-gray-600 mt-1">Manage employee short-time permissions</p>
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
                                    onClick={() => fetchPermissions()}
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
                                        <th className="px-6 py-3.5 text-right text-xs font-semibold text-gray-700 uppercase tracking-wider border border-gray-200">Actions</th>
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
                            permissions.map((perm) => {
                                const { reasonText, rejectionNote } = parsePermissionReason(perm.pr_reason);
                                return (
                                    <div key={perm.pr_permission_id} className="py-3 space-y-2.5">
                                        <div className="flex items-start justify-between gap-2">
                                            <div>
                                                <div className="font-bold text-gray-900 text-sm">{getEmployeeDisplayName(perm)}</div>
                                                <div className="text-xs text-gray-500 flex items-center gap-2 mt-0.5">
                                                    <span>ID: {perm.pr_employee_id}</span>
                                                    {perm.pr_category_name && (
                                                        <span className="px-1.5 py-0.5 bg-blue-50 text-blue-700 rounded font-medium text-[11px]">
                                                            {perm.pr_category_name}
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                            <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${getStatusBadge(perm.pr_status)}`}>
                                                {perm.pr_status}
                                            </span>
                                        </div>
                                        <div className="text-xs text-gray-600 flex justify-between">
                                            <span>Date: {formatDateForDisplay(perm.pr_date)}</span>
                                            <span>{formatTime(perm.pr_from_time)} - {formatTime(perm.pr_to_time)} ({perm.pr_duration_minutes} mins)</span>
                                        </div>
                                        {reasonText && (
                                            <div className="text-xs text-gray-600 bg-gray-50 p-2 rounded">{reasonText}</div>
                                        )}
                                        {perm.pr_status === 'REJECTED' && rejectionNote && (
                                            <div className="text-xs text-red-600 bg-red-50 border border-red-100 p-2 rounded">
                                                Rejection Reason: {rejectionNote}
                                            </div>
                                        )}
                                        {renderPermissionPendingActions({
                                            perm,
                                            canEdit: hasPermission('PERMISSIONS', 'edit'),
                                            canDelete: hasPermission('PERMISSIONS', 'delete'),
                                            isMobile: true,
                                            onEdit: () => setEditPermissionModal(buildEditPermissionModalState(perm, reasonText)),
                                            onApprove: () => setApprovalModalPermission(perm),
                                            onReject: () => {
                                                setRejectionReasonText('');
                                                setRejectionModalPermission(perm);
                                            },
                                            onCancel: () => handleCancelPermission(perm.pr_permission_id),
                                        })}
                                    </div>
                                );
                            })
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

                            <div className="pt-4 border-t flex flex-wrap justify-end gap-2.5">
                                <button
                                    type="button"
                                    onClick={() => setEditPermissionModal((prev: any) => ({ ...prev, isOpen: false }))}
                                    className="px-4 py-2 border border-gray-300 rounded-lg text-gray-700 font-semibold hover:bg-gray-50 transition-colors text-sm"
                                >
                                    Cancel
                                </button>
                                {editPermissionModal.pr_status === 'PENDING' ? (
                                    <>
                                        <button
                                            type="submit"
                                            disabled={permissionSaving}
                                            className="px-4 py-2 bg-blue-600 text-white rounded-lg font-semibold hover:bg-blue-700 transition-colors disabled:opacity-50 text-sm"
                                        >
                                            {permissionSaving ? 'Saving...' : 'Save Only'}
                                        </button>
                                        <button
                                            type="button"
                                            disabled={permissionSaving}
                                            onClick={() => submitEditPermission('APPROVED')}
                                            className="px-4 py-2 bg-green-600 text-white rounded-lg font-bold hover:bg-green-700 transition-colors disabled:opacity-50 inline-flex items-center gap-1.5 text-sm"
                                        >
                                            <CheckCircle2 className="w-4 h-4" />
                                            {permissionSaving ? 'Saving...' : 'Save & Approve'}
                                        </button>
                                    </>
                                ) : (
                                    <button
                                        type="submit"
                                        disabled={permissionSaving}
                                        className="px-4 py-2 bg-purple-600 text-white rounded-lg font-semibold hover:bg-purple-700 transition-colors disabled:opacity-50 text-sm"
                                    >
                                        {permissionSaving ? 'Saving...' : 'Save Changes'}
                                    </button>
                                )}
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Approval Confirmation Modal */}
            {approvalModalPermission && (() => {
                const { reasonText } = parsePermissionReason(approvalModalPermission.pr_reason);
                const matchedCat = permissionCategories.find(
                    (cat: {
                        pr_permission_id: number | string;
                        pr_max_count_per_month?: number;
                        pr_max_minutes_per_month?: number;
                    }) => String(cat.pr_permission_id) === String(approvalModalPermission.pr_permission_category_id)
                );
                return (
                    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
                        <div className="bg-white rounded-2xl shadow-2xl border border-gray-200 max-w-lg w-full overflow-hidden">
                            <div className="px-6 py-4 bg-gradient-to-r from-green-50 to-emerald-50 border-b border-green-100 flex items-center justify-between">
                                <div className="flex items-center gap-2.5">
                                    <CheckCircle2 className="w-5 h-5 text-green-600" />
                                    <h3 className="text-lg font-bold text-gray-900">Review & Approve Permission Request</h3>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setApprovalModalPermission(null)}
                                    className="p-1 text-gray-400 hover:text-gray-600 rounded-lg transition-colors"
                                    aria-label="Close approval modal"
                                >
                                    <XCircle className="w-5 h-5" />
                                </button>
                            </div>

                            <div className="p-6 space-y-4">
                                <div className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-xl p-4">
                                    <div className="flex items-center gap-3">
                                        <div className="w-10 h-10 bg-blue-100 rounded-full flex items-center justify-center text-blue-700 font-bold text-sm">
                                            {approvalModalPermission.pr_first_name?.[0] || 'E'}
                                        </div>
                                        <div>
                                            <div className="font-bold text-gray-900">
                                                {getEmployeeDisplayName(approvalModalPermission)}
                                            </div>
                                            <div className="text-xs text-gray-500">
                                                ID: {approvalModalPermission.pr_employee_id}
                                                {approvalModalPermission.pr_employee_code
                                                    ? ` (${approvalModalPermission.pr_employee_code})`
                                                    : ''}
                                            </div>
                                        </div>
                                    </div>
                                    <span className="px-2.5 py-1 text-xs font-semibold bg-blue-100 text-blue-800 rounded-lg">
                                        {approvalModalPermission.pr_category_name || 'Standard'}
                                    </span>
                                </div>

                                <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 space-y-2.5 text-sm">
                                    <div className="flex justify-between">
                                        <span className="text-gray-500">Date</span>
                                        <span className="font-semibold text-gray-900">
                                            {formatDateForDisplay(approvalModalPermission.pr_date)}
                                        </span>
                                    </div>
                                    <div className="flex justify-between">
                                        <span className="text-gray-500">Time</span>
                                        <span className="font-semibold text-gray-900">
                                            {formatTime(approvalModalPermission.pr_from_time)} - {formatTime(approvalModalPermission.pr_to_time)}
                                        </span>
                                    </div>
                                    <div className="flex justify-between">
                                        <span className="text-gray-500">Duration</span>
                                        <span className="px-2 py-0.5 bg-purple-100 text-purple-800 font-bold rounded text-xs">
                                            {approvalModalPermission.pr_duration_minutes} mins
                                        </span>
                                    </div>
                                    {matchedCat && (
                                        <div className="flex justify-between">
                                            <span className="text-gray-500">Category Monthly Limit</span>
                                            <span className="text-xs font-semibold text-slate-700">
                                                {matchedCat.pr_max_count_per_month} req / {matchedCat.pr_max_minutes_per_month} mins
                                            </span>
                                        </div>
                                    )}
                                    <div className="pt-2 border-t border-gray-200">
                                        <div className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1">Reason</div>
                                        <div className="text-sm text-gray-700 bg-white border border-gray-200 rounded-lg p-2.5">
                                            {reasonText || 'No reason provided'}
                                        </div>
                                    </div>
                                </div>
                            </div>

                            <div className="px-6 py-4 bg-gray-50 border-t border-gray-200 flex justify-end gap-3">
                                <button
                                    type="button"
                                    disabled={actionLoading}
                                    onClick={() => setApprovalModalPermission(null)}
                                    className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    disabled={actionLoading}
                                    onClick={() => handleUpdateStatus(approvalModalPermission.pr_permission_id, 'APPROVED')}
                                    className="px-5 py-2 text-sm font-bold text-white bg-green-600 hover:bg-green-700 rounded-lg transition-colors disabled:opacity-50 inline-flex items-center gap-1.5"
                                >
                                    <CheckCircle2 className="w-4 h-4" />
                                    {actionLoading ? 'Approving...' : 'Confirm & Approve Permission'}
                                </button>
                            </div>
                        </div>
                    </div>
                );
            })()}

            {/* Rejection Remarks Modal */}
            {rejectionModalPermission && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
                    <div className="bg-white rounded-2xl shadow-2xl border border-gray-200 max-w-md w-full overflow-hidden">
                        <div className="px-6 py-4 bg-red-50 border-b border-red-100 flex items-center justify-between">
                            <div className="flex items-center gap-2">
                                <XCircle className="w-5 h-5 text-red-600" />
                                <h3 className="text-lg font-bold text-gray-900">Reject Permission Request</h3>
                            </div>
                            <button
                                type="button"
                                onClick={() => {
                                    setRejectionModalPermission(null);
                                    setRejectionReasonText('');
                                }}
                                className="p-1 text-gray-400 hover:text-gray-600 rounded-lg transition-colors"
                                aria-label="Close rejection modal"
                            >
                                <XCircle className="w-5 h-5" />
                            </button>
                        </div>

                        <div className="p-6 space-y-4">
                            <div className="bg-gray-50 border border-gray-200 rounded-xl p-3 text-sm">
                                <div className="font-bold text-gray-900">{getEmployeeDisplayName(rejectionModalPermission)}</div>
                                <div className="text-xs text-gray-600 mt-0.5">
                                    {formatDateForDisplay(rejectionModalPermission.pr_date)} &middot; {formatTime(rejectionModalPermission.pr_from_time)} - {formatTime(rejectionModalPermission.pr_to_time)} ({rejectionModalPermission.pr_duration_minutes} mins)
                                </div>
                            </div>

                            <div>
                                <label className="block text-sm font-semibold text-gray-700 mb-1.5">
                                    Rejection Remarks / Reason <span className="text-xs font-normal text-gray-400">(Optional)</span>
                                </label>
                                <textarea
                                    rows={3}
                                    value={rejectionReasonText}
                                    onChange={(e) => setRejectionReasonText(e.target.value)}
                                    placeholder="Provide a reason for rejecting this permission request..."
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                                />
                            </div>
                        </div>

                        <div className="px-6 py-4 bg-gray-50 border-t border-gray-200 flex justify-end gap-3">
                            <button
                                type="button"
                                disabled={actionLoading}
                                onClick={() => {
                                    setRejectionModalPermission(null);
                                    setRejectionReasonText('');
                                }}
                                className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                disabled={actionLoading}
                                onClick={() =>
                                    handleUpdateStatus(
                                        rejectionModalPermission.pr_permission_id,
                                        'REJECTED',
                                        rejectionReasonText
                                    )
                                }
                                className="px-5 py-2 text-sm font-bold text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors disabled:opacity-50 inline-flex items-center gap-1.5"
                            >
                                <XCircle className="w-4 h-4" />
                                {actionLoading ? 'Rejecting...' : 'Confirm Rejection'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
            <InputFocusFix />
        </div>
    );
}
