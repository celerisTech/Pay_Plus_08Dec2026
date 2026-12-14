"use client";

import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { Users, Search, Plus, Edit, Trash2, UserPlus, AlertTriangle, Eye, EyeOff, ArrowLeft, ShieldCheck, RefreshCw, CheckCircle, XCircle, Key, Copy, Smartphone, Monitor, ChevronDown, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { usePermissions } from "@/lib/auth/PermissionsContext";
import { useModal } from "@/components/ModalProvider";
import { authenticatedFetch } from "@/app/utils/authHelper";
import { matchesEmployeeFilter } from "@/lib/utils/employeeFilter";
import InputFocusFix from "@/components/InputFocusFix";
import { focusOnPrimary } from "@/lib/utils/fixInputFocus";
import { validatePhone } from "@/lib/validations";
import { MultiCheckboxDropdown } from "@/components/MultiCheckboxDropdown";
import { resolveActiveCompany } from "@/app/utils/companyHelper";
import { DeviceAccessToken, getDeviceAccessOptionsForCompany } from "@/lib/device-access";

const MODULE_DISPLAY_LABELS: Record<string, string> = {
    EMPLOYEE: 'Employee',
    COMPANY: 'Company',
    USERS: 'Users',
    LEAVE_TYPE: 'Leave Types',
    DESIGNATION: 'Designation',
    SHIFT_MANAGEMENT: 'Shift Master',
    DEPARTMENT: 'Department',
    SUB_DEPARTMENT: 'Sub-Department',
    PERMISSION_MASTER: 'Permission',
    IMPORT: 'Master Setup',
    LEAVE_ALLOCATION: 'Holidays',
    ROLE_PERMISSION: 'Role Management',
    USER_MANAGEMENT: 'User Management',
    RULES: 'Late Penalty Rule',
    BACKUP_RESTORE: 'Backup and Restore',
    ATTENDANCE: 'Attendance',
    BIOMETRIC: 'Bio-metric Sync',
    MANUAL_ATTENDANCE: 'Attendance Manual Entry',
    SHIFT_ASSIGNMENT: 'Shift Change / Assignment',
    OVERTIME_HOURS: 'OT Entry',
    ADVANCE_DEDUCTION: 'Advance & Deduction',
    LEAVE_APPLY: 'Leave Apply',
  EMPLOYEE_LEAVE_ALLOCATION: 'Leave Allocation',
    LEAVE_REQUEST: 'Leave Approval (Team)',
    MY_LEAVE: 'Personal Leave (My Leave)',
    MESS_WHATSAPP: 'Mess Whatsapp Alert',
    TRANSFER_EMPLOYEE: 'Employee Transfers',
    PERMISSIONS: 'Permission Management',
    DRIVER_TRIPS: 'Driver Trips',
    SALARY_STRUCTURE: 'Salary Structure',
    PAYROLL: 'Payroll Dashboard',
    SALARY_CALCULATION: 'Salary Calculation',
    CALCULATE_PAYROLL: 'Calculate Monthly',
    CALCULATE_WEEKLY: 'Calculate Weekly',
    CALCULATE_DAILY: 'Calculate Daily',
    CALCULATE_HOURLY: 'Calculate Hourly',
    CONSOLIDATED_SALARY_SLIP: 'Consolidated Slips',
    OT_AMOUNT: 'OT Report',
    ADVANCE_REPORT: 'Advance Report',
    PF_REPORT: 'PF Report',
    SPLIT_AMOUNT: 'Split Amount',
    TRANSFER_HISTORY: 'Transfer History',
    DEPARTMENT_HISTORY: 'Department History',
    ATTENDANCE_RECORDS: 'Attendance Records & Reports',
    LICENSE: 'Company License',
    MOBILE_ACCESS: 'Allow Employee Mobile Access',
    MOBILE_REGISTRATION: 'Allow Mobile App Account Creation',
    DASHBOARD: 'Dashboard',
    REPORTS: 'Reports',
};

export interface UserPageProps {
    initialMode?: 'list' | 'form';
    editId?: string | null;
}

interface UserPermissionEntry {
    module?: string;
    module_code?: string;
    permission_id?: number | null;
    can_view?: boolean | number;
    can_create?: boolean | number;
    can_edit?: boolean | number;
    can_delete?: boolean | number;
}

interface EmployeeOption {
    id?: number | string | null;
    pr_employee_id?: number | string | null;
    pr_first_name?: string | null;
    pr_middle_name?: string | null;
    pr_last_name?: string | null;
    pr_email?: string | null;
    pr_phone?: string | null;
    pr_department_id?: number | string | null;
    pr_department_name?: string | null;
    pr_username?: string | null;
    pr_role?: string | null;
    role?: string | null;
}

interface ExistingUserRecord {
    pr_user_id?: number | string | null;
    user_id?: number | string | null;
    pr_employee_id?: number | string | null;
    internal_id?: number | string | null;
    pr_username?: string | null;
    username?: string | null;
    full_name?: string | null;
    pr_email?: string | null;
    pr_phone?: string | null;
    pr_role?: string | null;
    pr_department_id?: number | string | null;
    device_access?: string | null;
    pr_device_access?: string | null;
    is_active?: number | boolean | null;
    pr_is_active?: number | boolean | null;
    account_status?: string | null;
    pr_account_status?: string | null;
    plain_password?: string | null;
    pr_plain_password?: string | null;
    permissions?: UserPermissionEntry[];
}

const MODAL_PASSWORD_THEMES = {
    amber: {
        container: "p-4 rounded-xl bg-amber-50/70 border border-amber-200",
        headerRow: "flex items-center justify-between mb-2",
        header: "text-xs font-extrabold text-amber-950 uppercase tracking-wider flex items-center gap-1.5",
        field: "bg-white rounded-lg px-3 py-2 border border-amber-200 flex items-center justify-between gap-2",
        value: "font-mono text-sm font-bold text-gray-900 tracking-wider break-all",
        eyeButton: "text-gray-400 hover:text-amber-700 hover:bg-amber-50 p-1 rounded-md transition-colors focus:outline-none cursor-pointer shrink-0",
    },
    indigo: {
        container: "p-4 rounded-xl bg-indigo-50/70 border border-indigo-200",
        headerRow: "flex items-center justify-between mb-2",
        header: "text-xs font-extrabold text-indigo-950 uppercase tracking-wider flex items-center gap-1.5",
        field: "bg-white rounded-lg px-3 py-2 border border-indigo-200 flex items-center justify-between gap-2",
        value: "font-mono text-sm font-bold text-gray-900 tracking-wider break-all",
        eyeButton: "text-gray-400 hover:text-indigo-700 hover:bg-indigo-50 p-1 rounded-md transition-colors focus:outline-none cursor-pointer shrink-0",
    },
    gray: {
        container: "p-3 rounded-lg bg-gray-50 border border-gray-200",
        headerRow: "flex items-center justify-between mb-1.5",
        header: "text-[10px] font-extrabold uppercase text-gray-400 tracking-wider flex items-center gap-1.5",
        field: "bg-white rounded-lg px-2.5 py-2 border border-gray-200 flex items-center justify-between gap-2",
        value: "font-mono text-xs font-bold text-gray-700 tracking-wider break-all",
        eyeButton: "text-gray-400 hover:text-gray-700 hover:bg-gray-100 p-1 rounded-md transition-colors focus:outline-none cursor-pointer shrink-0",
    },
} as const;

interface ConfirmPasswordBoxProps {
    label: string;
    icon?: string;
    password?: string | null;
    isVisible: boolean;
    onToggleVisibility: () => void;
    onCopy?: (text: string) => void;
    isCopied?: boolean;
    variant: keyof typeof MODAL_PASSWORD_THEMES;
    toggleAriaLabel: { show: string; hide: string };
}

/**
 * Renders a confirmation-modal password box with an inline right-side eye toggle.
 */
function ConfirmPasswordBox({
    label,
    icon,
    password,
    isVisible,
    onToggleVisibility,
    onCopy,
    isCopied,
    variant,
    toggleAriaLabel,
}: ConfirmPasswordBoxProps) {
    const theme = MODAL_PASSWORD_THEMES[variant];

    return (
        <div className={theme.container}>
            <div className={theme.headerRow}>
                <span className={theme.header}>
                    {icon && <span>{icon}</span>}
                    {label}
                </span>
                {onCopy && password && (
                    <button
                        type="button"
                        onClick={() => onCopy(password)}
                        className="px-2 py-1 rounded text-[11px] font-bold bg-white hover:bg-gray-100 text-gray-700 border border-gray-300 transition-all cursor-pointer"
                    >
                        {isCopied ? '✓ Copied' : 'Copy'}
                    </button>
                )}
            </div>

            <div className={theme.field}>
                {isVisible ? (
                    password ? (
                        <span className={theme.value}>{password}</span>
                    ) : (
                        <span className="text-xs italic font-medium text-gray-400">
                            Not available (encrypted only)
                        </span>
                    )
                ) : (
                    <span className={theme.value}>••••••••</span>
                )}
                <button
                    type="button"
                    onClick={onToggleVisibility}
                    className={theme.eyeButton}
                    aria-label={isVisible ? toggleAriaLabel.hide : toggleAriaLabel.show}
                    title={isVisible ? toggleAriaLabel.hide : toggleAriaLabel.show}
                >
                    {isVisible ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
            </div>
        </div>
    );
}

interface BulkEmployeeSelection {
    employeeId: string;
    name: string;
    email: string;
    phone: string;
    deptId: string;
    deptName: string;
    hasAccount: boolean;
}

export default function UserPage(props: any) {
    const {
        initialMode = 'list',
        editId = null
    } = props || {};
    const router = useRouter();
    const { user: currentUser, hasPermission, loading: permissionsLoading } = usePermissions();
    const { showAlert, showConfirm } = useModal();
    const [searchTerm, setSearchTerm] = useState("");
    const [users, setUsers] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);

    // View mode: 'list' for the table view, 'form' for the full page form
    const [viewMode, setViewMode] = useState<'list' | 'form'>(initialMode);
    const [isEditMode, setIsEditMode] = useState(Boolean(editId));
    const [editingEmployeeId, setEditingEmployeeId] = useState<string | null>(editId);
    const [submitting, setSubmitting] = useState(false);
    const [departments, setDepartments] = useState<any[]>([]);
    const [employees, setEmployees] = useState<any[]>([]);
    const [systemRoles, setSystemRoles] = useState<any[]>([]);
    const [permissionsList, setPermissionsList] = useState<any[]>([]);
    const [allRolePermissions, setAllRolePermissions] = useState<any[]>([]);
    const [userPermissionsState, setUserPermissionsState] = useState<Record<string, {
        can_view: boolean;
        can_create: boolean;
        can_edit: boolean;
        can_delete: boolean;
        permission_id?: number | null;
    }>>({});
    const [empSearchTerm, setEmpSearchTerm] = useState("");
    const [empAccountFilter, setEmpAccountFilter] = useState<'all' | 'without_account' | 'has_account'>('all');
    const [selectedBulkEmployees, setSelectedBulkEmployees] = useState<BulkEmployeeSelection[]>([]);
    const [isDropdownOpen, setIsDropdownOpen] = useState(false);
    const [activeIndex, setActiveIndex] = useState(-1);
    const nameDropdownRef = useRef<HTMLDivElement>(null);
    const dropdownSearchRef = useRef<HTMLInputElement>(null);
    const selectAllCheckboxRef = useRef<HTMLInputElement>(null);
    const nameOptionRefs = useRef<Array<HTMLLIElement | null>>([]);
    const employeeUserLookupSeqRef = useRef(0);
    const [showPassword, setShowPassword] = useState(false);
    const [showConfirmPassword, setShowConfirmPassword] = useState(false);
    const [deviceAccess, setDeviceAccess] = useState<string[]>([]);
    const [companyDeviceAccess, setCompanyDeviceAccess] = useState<string>('MOBILE,DESKTOP');
    const [companyDeviceLoaded, setCompanyDeviceLoaded] = useState(false);
    const [formAccountStatus, setFormAccountStatus] = useState<'ACTIVE' | 'INACTIVE'>('ACTIVE');

    const allowedDeviceOptions = useMemo(
        () => getDeviceAccessOptionsForCompany(companyDeviceAccess),
        [companyDeviceAccess]
    );
    const allowedDeviceValues = useMemo(
        () => allowedDeviceOptions.map((o) => o.value),
        [allowedDeviceOptions]
    );
    const allowedDeviceSummary = useMemo(() => {
        if (allowedDeviceOptions.length === 2) return 'Desktop & Mobile';
        return allowedDeviceOptions[0]?.label || 'Desktop & Mobile';
    }, [allowedDeviceOptions]);
    const [selectedAccountStatus, setSelectedAccountStatus] = useState<string>('all');

    type ConfirmModalType =
        | 'APPROVE_ACCOUNT'
        | 'DECLINE_ACCOUNT'
        | 'APPROVE_PASSWORD'
        | 'DECLINE_PASSWORD';

    interface ConfirmModalData {
        isOpen: boolean;
        type: ConfirmModalType;
        user: any;
    }

    const [confirmModal, setConfirmModal] = useState<ConfirmModalData | null>(null);
    const [modalShowPassword, setModalShowPassword] = useState(true);
    const [modalShowCurrentPassword, setModalShowCurrentPassword] = useState(false);
    const [modalCopiedPassword, setModalCopiedPassword] = useState(false);
    const [modalCustomPassword, setModalCustomPassword] = useState('');
    const [modalRole, setModalRole] = useState('');

    const handleModalCopyPassword = (text: string) => {
        if (!text) return;
        navigator.clipboard.writeText(text);
        setModalCopiedPassword(true);
        setTimeout(() => setModalCopiedPassword(false), 2000);
    };

    const openConfirmModal = (type: ConfirmModalType, userObj: any) => {
        setModalShowPassword(true);
        setModalShowCurrentPassword(false);
        setModalCopiedPassword(false);
        setModalCustomPassword(userObj.plain_password || '');
        setModalRole(userObj.pr_role || 'Employee');
        setConfirmModal({
            isOpen: true,
            type,
            user: userObj
        });
    };

    const handleCancelModal = () => {
        setConfirmModal(null);
    };

    const handleConfirmModalAction = async () => {
        if (!confirmModal?.user) return;
        const { type, user: target } = confirmModal;
        const targetUserId = target.pr_user_id || target.user_id;

        setSubmitting(true);
        try {
            if (type === 'APPROVE_ACCOUNT' || type === 'DECLINE_ACCOUNT') {
                const isApprove = type === 'APPROVE_ACCOUNT';
                const approvePayload: any = {
                    user_id: targetUserId,
                    is_active: isApprove ? 1 : 0
                };
                if (isApprove) {
                    if (modalRole) approvePayload.role = modalRole;
                    if (modalCustomPassword && modalCustomPassword.trim()) approvePayload.password = modalCustomPassword.trim();
                    const rawTargetDevices = String(target.device_access || '')
                        .split(',')
                        .map((s: string) => s.trim().toUpperCase())
                        .filter((d: string) => allowedDeviceValues.includes(d as DeviceAccessToken));
                    approvePayload.device_access =
                        rawTargetDevices.length > 0 ? rawTargetDevices.join(',') : allowedDeviceValues.join(',');
                }

                const res = await authenticatedFetch('/api/users', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(approvePayload)
                }).then(r => r.json());

                if (res.success) {
                    setConfirmModal(null);
                    await showAlert(
                        isApprove
                            ? `User account for ${target.full_name} (ID: ${target.pr_employee_id}) approved and activated successfully!`
                            : `User account for ${target.full_name} has been deactivated.`,
                        'success'
                    );
                    fetchUsers();
                    if (typeof window !== 'undefined') {
                        window.dispatchEvent(new CustomEvent('refresh-pending-requests'));
                    }
                } else {
                    await showAlert(res.message || 'Operation failed', 'error');
                }
            } else if (type === 'APPROVE_PASSWORD' || type === 'DECLINE_PASSWORD') {
                const isApprove = type === 'APPROVE_PASSWORD';
                const res = await authenticatedFetch('/api/users', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        user_id: targetUserId,
                        approve_password: isApprove,
                        reject_password: !isApprove
                    })
                }).then(r => r.json());

                if (res.success) {
                    setConfirmModal(null);
                    await showAlert(
                        isApprove
                            ? `Password update for ${target.full_name} approved successfully!`
                            : `Password update request for ${target.full_name} declined.`,
                        'success'
                    );
                    fetchUsers();
                    if (typeof window !== 'undefined') {
                        window.dispatchEvent(new CustomEvent('refresh-pending-requests'));
                    }
                } else {
                    await showAlert(res.message || 'Operation failed', 'error');
                }
            }
        } catch (err: any) {
            console.error("Confirm modal error:", err);
            await showAlert("Failed to process request.", 'error');
        } finally {
            setSubmitting(false);
        }
    };

    const formatLastUpdated = (rawDate?: string | null) => {
        if (!rawDate) return null;
        const normalized = String(rawDate).trim().replace(' ', 'T');
        const parsed = new Date(normalized);
        if (Number.isNaN(parsed.getTime())) return null;
        return {
            date: parsed.toLocaleDateString('en-IN', {
                day: '2-digit',
                month: 'short',
                year: 'numeric',
            }),
            time: parsed.toLocaleTimeString('en-IN', {
                hour: '2-digit',
                minute: '2-digit',
                hour12: true,
            }),
        };
    };

    const pendingCount = useMemo(() => {
        return users.filter(u => u.is_pending).length;
    }, [users]);

    const pendingPasswordCount = useMemo(() => {
        return users.filter(u => u.is_password_pending === 1).length;
    }, [users]);

    const formNameRef = useRef<HTMLInputElement>(null);

    const [formData, setFormData] = useState({
        name: "",
        email: "",
        phone: "",
        role: "",
        deptId: "",
        password: "",
        confirmPassword: "",
        employeeId: editId || ""
    });

    const fetchUsers = useCallback(async () => {
        try {
            setLoading(true);
            const res = await authenticatedFetch('/api/user').then(r => r.json());
            if (res.success) {
                setUsers(res.data);
            }
        } catch (error) {
            console.error("Failed to fetch users", error);
        } finally {
            setLoading(false);
        }
    }, []);

    const fetchEmployees = useCallback(async () => {
        try {
            const res = await authenticatedFetch(`/api/employee?include_drivers=true&exclude_photo=true&t=${Date.now()}`).then(r => r.json());
            if (res.success && Array.isArray(res.data)) {
                setEmployees(res.data);
            }
        } catch (err) {
            console.error("Error fetching employees", err);
        }
    }, []);

    const getEmployeeFullName = useCallback((emp?: Pick<EmployeeOption, 'pr_first_name' | 'pr_middle_name' | 'pr_last_name'> | null) => {
        return [emp?.pr_first_name, emp?.pr_middle_name, emp?.pr_last_name]
            .map((part) => (part || '').trim())
            .filter(Boolean)
            .join(' ');
    }, []);

    const normalizeRoleValue = useCallback((rawRole?: string | null) => {
        const trimmed = (rawRole || '').trim();
        if (!trimmed) return '';
        const upper = trimmed.toUpperCase();
        if (upper === 'DEPARTMENT HEAD' || upper === 'DEPT_HEAD' || upper === 'DEPARTMENT_HEAD') {
            return 'DEPT_HEAD';
        }
        return upper;
    }, []);

    const normalizePhone10 = useCallback((rawPhone?: string | null) => {
        const digits = String(rawPhone || '').replace(/\D/g, '');
        if (digits.length >= 10) return digits.slice(-10);
        return digits || String(rawPhone || '');
    }, []);

    const mapUserPermissionsState = useCallback((permissions?: UserPermissionEntry[]) => {
        const pState: Record<string, {
            can_view: boolean;
            can_create: boolean;
            can_edit: boolean;
            can_delete: boolean;
            permission_id?: number | null;
        }> = {};
        if (Array.isArray(permissions)) {
            permissions.forEach((p) => {
                const mod = (p.module || p.module_code || '').toUpperCase();
                if (mod) {
                    pState[mod] = {
                        can_view: !!p.can_view,
                        can_create: !!p.can_create,
                        can_edit: !!p.can_edit,
                        can_delete: !!p.can_delete,
                        permission_id: p.permission_id || null,
                    };
                }
            });
        }
        return pState;
    }, []);

    const applyExistingUserToForm = useCallback((u: ExistingUserRecord, targetId?: string, empFallback?: EmployeeOption | null) => {
        const existingPassword = u.plain_password || u.pr_plain_password || "";
        const rawDev = u.device_access || u.pr_device_access || allowedDeviceValues.join(',');
        const devArr = rawDev
            ? rawDev
                  .split(',')
                  .map((s) => s.trim().toUpperCase())
                  .filter((d) => !companyDeviceLoaded || allowedDeviceValues.includes(d as DeviceAccessToken))
            : [];
        const fallbackName = getEmployeeFullName(empFallback);

        setFormData({
            name: u.full_name || fallbackName || "",
            email: u.pr_email || empFallback?.pr_email || "",
            phone: normalizePhone10(u.pr_phone || empFallback?.pr_phone || ""),
            role: normalizeRoleValue(u.pr_role),
            deptId: u.pr_department_id
                ? String(u.pr_department_id)
                : (empFallback?.pr_department_id ? String(empFallback.pr_department_id) : ""),
            password: existingPassword,
            confirmPassword: existingPassword,
            employeeId: String(u.pr_employee_id || empFallback?.pr_employee_id || empFallback?.id || "")
        });
        const rawStatus = String(u.account_status || u.pr_account_status || '').trim().toUpperCase();
        const isInactive = rawStatus === 'DEACTIVATED' || rawStatus === 'INACTIVE' || u.is_active === 0 || u.is_active === false || u.pr_is_active === 0 || u.pr_is_active === false;

        setEditingEmployeeId(String(u.pr_user_id || targetId || ""));
        setDeviceAccess(devArr);
        setFormAccountStatus(isInactive ? 'INACTIVE' : 'ACTIVE');
        setShowPassword(false);
        setShowConfirmPassword(false);
        setUserPermissionsState(mapUserPermissionsState(u.permissions));
    }, [allowedDeviceValues, companyDeviceLoaded, getEmployeeFullName, mapUserPermissionsState, normalizePhone10, normalizeRoleValue]);

    const handleAddUserClick = useCallback(() => {
        employeeUserLookupSeqRef.current += 1;
        setFormData({
            name: "",
            email: "",
            phone: "",
            role: "",
            deptId: "",
            password: "",
            confirmPassword: "",
            employeeId: ""
        });
        setDeviceAccess([]);
        setFormAccountStatus('ACTIVE');
        setEmpSearchTerm("");
        setEmpAccountFilter('all');
        setSelectedBulkEmployees([]);
        setIsDropdownOpen(false);
        setActiveIndex(-1);
        setEditingEmployeeId(null);
        setIsEditMode(false);
        setShowPassword(false);
        setShowConfirmPassword(false);
        setUserPermissionsState({});
        setViewMode('form');
        fetchEmployees();
        if (typeof window !== 'undefined') {
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }
        setTimeout(() => {
            formNameRef.current?.focus();
        }, 100);
    }, [fetchEmployees]);

    const populateFormForEdit = useCallback((u: any, targetId: string) => {
        employeeUserLookupSeqRef.current += 1;
        applyExistingUserToForm(u, targetId);
        setEmpSearchTerm("");
        setEmpAccountFilter('all');
        setSelectedBulkEmployees([]);
        setIsDropdownOpen(false);
        setActiveIndex(-1);
        setIsEditMode(true);
        setViewMode('form');
        if (typeof window !== 'undefined') {
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }
        setTimeout(() => {
            formNameRef.current?.focus();
        }, 100);
    }, [applyExistingUserToForm]);

    const handleEditUserById = useCallback(async (targetId: string) => {
        try {
            setLoading(true);
            const userRes = await authenticatedFetch(`/api/user/${targetId}`).then(r => r.json());
            const u = (userRes && userRes.success && userRes.data) ? userRes.data : null;
            if (!u) {
                await showAlert("User details not found.", 'error');
                return;
            }
            populateFormForEdit(u, targetId);
        } catch (err) {
            console.error("Failed to fetch user by id", err);
        } finally {
            setLoading(false);
        }
    }, [populateFormForEdit, showAlert]);

    const fetchCompanyDeviceAccess = useCallback(async () => {
        try {
            const res = await authenticatedFetch('/api/company?lite=true', { cache: 'no-store' });
            const data = await res.json();
            if (data?.success && Array.isArray(data.data) && data.data.length > 0) {
                const active = resolveActiveCompany(data.data);
                if (active) {
                    setCompanyDeviceAccess(active.pr_device_access || 'MOBILE,DESKTOP');
                }
            }
        } catch (err) {
            console.warn("Could not load company device access:", err);
        } finally {
            setCompanyDeviceLoaded(true);
        }
    }, []);

    useEffect(() => {
        fetchCompanyDeviceAccess();
        const handleCompanySwitched = () => {
            fetchCompanyDeviceAccess();
        };
        window.addEventListener('company-switched', handleCompanySwitched);
        return () => window.removeEventListener('company-switched', handleCompanySwitched);
    }, [fetchCompanyDeviceAccess]);

    useEffect(() => {
        if (!companyDeviceLoaded) return;
        setDeviceAccess((prev) => prev.filter((d) => allowedDeviceValues.includes(d as DeviceAccessToken)));
    }, [companyDeviceLoaded, allowedDeviceValues]);

    useEffect(() => {
        if (!permissionsLoading) {
            if (hasPermission('USERS', 'view') || hasPermission('USER', 'view')) {
                fetchUsers();
                fetchEmployees();

                // Fetch departments for DEPT_HEAD role assignments
                authenticatedFetch('/api/department')
                    .then(r => r.json())
                    .then(res => {
                        if (res.success) setDepartments(res.data || []);
                    })
                    .catch(err => console.error("Error fetching departments", err));

                // Fetch all roles from system
                authenticatedFetch('/api/roles')
                    .then(r => r.json())
                    .then(res => {
                        if (res.success && Array.isArray(res.data)) setSystemRoles(res.data);
                    })
                    .catch(err => console.error("Error fetching roles", err));

                // Fetch permissions master modules
                authenticatedFetch('/api/permissions')
                    .then(r => r.json())
                    .then(res => {
                        if (res.success && Array.isArray(res.data)) setPermissionsList(res.data);
                    })
                    .catch(err => console.error("Error fetching permissions list", err));

                // Fetch all role permissions from Role Management
                authenticatedFetch(`/api/role-permissions?t=${Date.now()}`)
                    .then(r => r.json())
                    .then(res => {
                        if (res.success && Array.isArray(res.data)) setAllRolePermissions(res.data);
                    })
                    .catch(err => console.error("Error fetching role permissions", err));
            } else {
                setLoading(false);
            }
        }
    }, [permissionsLoading, hasPermission, fetchUsers, fetchEmployees]);

    // Listen for live permission updates from Role Management
    useEffect(() => {
        const handlePermissionsUpdated = () => {
            authenticatedFetch(`/api/role-permissions?t=${Date.now()}`)
                .then(r => r.json())
                .then(res => {
                    if (res.success && Array.isArray(res.data)) setAllRolePermissions(res.data);
                })
                .catch(() => { });
        };
        window.addEventListener('permissions-updated', handlePermissionsUpdated);
        return () => window.removeEventListener('permissions-updated', handlePermissionsUpdated);
    }, []);

    // Check props or URL parameters on mount
    useEffect(() => {
        if (initialMode === 'form' && editId) {
            handleEditUserById(editId);
        } else if (initialMode === 'form') {
            handleAddUserClick();
        } else if (typeof window !== 'undefined') {
            const params = new URLSearchParams(window.location.search);
            const mode = params.get('mode');
            const idParam = params.get('id');
            const statusParam = params.get('status');
            if (mode === 'add') {
                handleAddUserClick();
            } else if (mode === 'edit' && idParam) {
                handleEditUserById(idParam);
            } else if (statusParam === 'pending' || statusParam === 'password_pending') {
                setSelectedAccountStatus(statusParam);
                setViewMode('list');
            }
        }
    }, [initialMode, editId, handleAddUserClick, handleEditUserById]);

    useEffect(() => {
        const handleStatusFilter = (e: Event) => {
            const detail = (e as CustomEvent<string>).detail;
            if (detail === 'pending' || detail === 'password_pending' || detail === 'all') {
                setSelectedAccountStatus(detail);
                setViewMode('list');
            }
        };
        window.addEventListener('user-status-filter', handleStatusFilter);
        return () => window.removeEventListener('user-status-filter', handleStatusFilter);
    }, []);

    const handleDeleteUser = async (employeeId: string) => {
        const confirmed = await showConfirm("Are you sure? This action cannot be undone.", "Delete User");
        if (!confirmed) return;
        setSubmitting(true);
        try {
            const res = await authenticatedFetch(`/api/user/${employeeId}`, {
                method: 'DELETE'
            }).then(r => r.json());

            if (res.success) {
                await showAlert("User deleted successfully!", 'success');
                fetchUsers();
                setTimeout(() => focusOnPrimary(), 100);
            } else {
                await showAlert("Error: " + res.message, 'error');
            }
        } catch (error: any) {
            console.error("Delete error", error);
            await showAlert("Failed to delete user", 'error');
        } finally {
            setSubmitting(false);
        }
    };

    const allRoleOptions = useMemo(() => {
        const roleMap = new Map<string, string>();
        roleMap.set('OWNER', 'Owner');

        // Dynamic system roles from DB
        systemRoles.forEach(r => {
            const rawName = (r.name || r.pr_role_name || '').trim();
            if (rawName) {
                const upper = rawName.toUpperCase();
                let display = rawName;
                if (upper === 'DEPT_HEAD' || upper === 'DEPARTMENT HEAD' || upper === 'DEPARTMENT_HEAD') {
                    display = 'Department Head';
                    roleMap.set('DEPT_HEAD', display);
                    return;
                }
                display = rawName.charAt(0).toUpperCase() + rawName.slice(1).toLowerCase();
                if (!roleMap.has(upper)) {
                    roleMap.set(upper, display);
                }
            }
        });

        // Ensure current formData.role is always included if present
        if (formData.role) {
            const curUpper = formData.role.toUpperCase();
            if (!roleMap.has(curUpper)) {
                roleMap.set(curUpper, formData.role.charAt(0).toUpperCase() + formData.role.slice(1).toLowerCase());
            }
        }

        return Array.from(roleMap.entries()).map(([key, label]) => ({ key, label }));
    }, [systemRoles, formData.role]);

    // Compute active modules that have permissions granted in Role Management for the selected role
    const activeModulesForRole = useMemo(() => {
        if (!formData.role || allRolePermissions.length === 0 || permissionsList.length === 0) {
            return [];
        }
        const roleUpper = formData.role.toUpperCase();
        const rolePerms = allRolePermissions.filter((rp: any) => rp.pr_role_name?.toUpperCase() === roleUpper);

        const granted = new Map<string, {
            permId: number | null;
            can_view: boolean;
            can_create: boolean;
            can_edit: boolean;
            can_delete: boolean;
            moduleName: string;
        }>();

        rolePerms.forEach((rp: any) => {
            const hasAny = !!rp.pr_can_view || !!rp.pr_can_create || !!rp.pr_can_edit || !!rp.pr_can_delete;
            if (hasAny) {
                const pId = rp.pr_permission_id || rp.pr_module_id;
                const matchedPerm = permissionsList.find((p: any) => p.id === pId || (p.module && (p.module === rp.module_code || p.module === rp.module)));
                const modCode = (matchedPerm?.module || rp.module_code || rp.module || '').toUpperCase();
                if (modCode && !granted.has(modCode)) {
                    granted.set(modCode, {
                        permId: pId || matchedPerm?.id || null,
                        can_view: !!rp.pr_can_view,
                        can_create: !!rp.pr_can_create,
                        can_edit: !!rp.pr_can_edit,
                        can_delete: !!rp.pr_can_delete,
                        moduleName: matchedPerm?.name || MODULE_DISPLAY_LABELS[modCode] || rp.module_name || modCode
                    });
                }
            }
        });

        return Array.from(granted.entries()).map(([modCode, data]) => ({
            module: modCode,
            ...data
        }));
    }, [formData.role, allRolePermissions, permissionsList]);

    const handleTogglePermission = (module: string, action: 'can_view' | 'can_create' | 'can_edit' | 'can_delete') => {
        const item = activeModulesForRole.find(m => m.module === module);
        setUserPermissionsState(prev => {
            const current = prev[module] || (item ? {
                can_view: item.can_view,
                can_create: item.can_create,
                can_edit: item.can_edit,
                can_delete: item.can_delete,
                permission_id: item.permId,
            } : { can_view: false, can_create: false, can_edit: false, can_delete: false, permission_id: null });

            return {
                ...prev,
                [module]: {
                    ...current,
                    [action]: !current[action]
                }
            };
        });
    };

    const handleToggleRow = (module: string, checked: boolean) => {
        const item = activeModulesForRole.find(m => m.module === module);
        setUserPermissionsState(prev => ({
            ...prev,
            [module]: {
                can_view: checked,
                can_create: checked,
                can_edit: checked,
                can_delete: checked,
                permission_id: prev[module]?.permission_id ?? item?.permId ?? null
            }
        }));
    };

    const handleToggleColumn = (action: 'can_view' | 'can_create' | 'can_edit' | 'can_delete', checked: boolean) => {
        setUserPermissionsState(prev => {
            const next = { ...prev };
            activeModulesForRole.forEach(m => {
                const current = next[m.module] || {
                    can_view: m.can_view,
                    can_create: m.can_create,
                    can_edit: m.can_edit,
                    can_delete: m.can_delete,
                    permission_id: m.permId,
                };
                next[m.module] = {
                    ...current,
                    [action]: checked
                };
            });
            return next;
        });
    };

    const handleEditUserClick = async (userObj: any) => {
        try {
            setLoading(true);
            const targetId = userObj.pr_user_id || userObj.user_id || userObj.id || userObj.pr_employee_id;
            const userRes = await authenticatedFetch(`/api/user/${targetId}`).then(r => r.json());
            const u = (userRes && userRes.success && userRes.data) ? userRes.data : userObj;
            populateFormForEdit(u, String(targetId));
        } catch (error) {
            console.error("Failed to fetch user data for edit", error);
            const targetId = String(userObj.pr_user_id || userObj.user_id || userObj.id || userObj.pr_employee_id || "");
            populateFormForEdit(userObj, targetId);
        } finally {
            setLoading(false);
        }
    };

    const findExistingUserForEmployee = useCallback((emp: EmployeeOption | null): ExistingUserRecord | null => {
        if (!emp) return null;
        const empUsername = String(emp.pr_username || '').trim().toLowerCase();
        const empIds = new Set(
            [emp.pr_employee_id, emp.id]
                .filter((val) => val !== null && val !== undefined && val !== '')
                .map((val) => String(val))
        );
        return (users as ExistingUserRecord[]).find((u) => {
            const uUsername = String(u?.pr_username || u?.username || '').trim().toLowerCase();
            if (empUsername && uUsername === empUsername) return true;
            // Only match by employee ID when pr_users actually joined to an employee row (internal_id != null),
            // since GET /api/user coalesces pr_employee_id with pr_user_id for standalone accounts.
            if (u?.internal_id != null) {
                const uEmpId = u.pr_employee_id !== null && u.pr_employee_id !== undefined ? String(u.pr_employee_id) : '';
                const uInternalId = String(u.internal_id);
                if ((uEmpId && empIds.has(uEmpId)) || empIds.has(uInternalId)) return true;
            }
            return false;
        }) || null;
    }, [users]);

    const employeeAccountCounts = useMemo(() => {
        let withAccount = 0;
        let withoutAccount = 0;
        employees.forEach((emp) => {
            const hasAcc = Boolean(emp.pr_username || findExistingUserForEmployee(emp));
            if (hasAcc) withAccount++;
            else withoutAccount++;
        });
        return { withAccount, withoutAccount };
    }, [employees, findExistingUserForEmployee]);

    const filteredEmployees = useMemo(() => {
        const query = empSearchTerm.trim();
        const lower = query.toLowerCase();
        return employees.filter(emp => {
            const hasAccount = Boolean(emp.pr_username || findExistingUserForEmployee(emp));
            if (empAccountFilter === 'without_account' && hasAccount) return false;
            if (empAccountFilter === 'has_account' && !hasAccount) return false;
            if (!query) return true;
            return (
                matchesEmployeeFilter(emp, query) ||
                String(emp.pr_phone || '').toLowerCase().includes(lower) ||
                String(emp.pr_employee_code || '').toLowerCase().includes(lower)
            );
        });
    }, [employees, empSearchTerm, empAccountFilter, findExistingUserForEmployee]);

    const selectedBulkEmployeeIdSet = useMemo(
        () => new Set(selectedBulkEmployees.map((e) => e.employeeId)),
        [selectedBulkEmployees]
    );

    const filteredEmployeeIds = useMemo(
        () => filteredEmployees
            .map((emp) => String(emp.pr_employee_id ?? emp.id ?? '').trim())
            .filter(Boolean),
        [filteredEmployees]
    );

    const allFilteredSelected = useMemo(
        () => filteredEmployeeIds.length > 0 && filteredEmployeeIds.every((id) => selectedBulkEmployeeIdSet.has(id)),
        [filteredEmployeeIds, selectedBulkEmployeeIdSet]
    );

    const someFilteredSelected = useMemo(
        () => filteredEmployeeIds.some((id) => selectedBulkEmployeeIdSet.has(id)),
        [filteredEmployeeIds, selectedBulkEmployeeIdSet]
    );

    useEffect(() => {
        if (selectAllCheckboxRef.current) {
            selectAllCheckboxRef.current.indeterminate = someFilteredSelected && !allFilteredSelected;
        }
    }, [someFilteredSelected, allFilteredSelected, isDropdownOpen]);

    // Close Full Name employee dropdown when clicking outside (keeps scrollbar drag working)
    useEffect(() => {
        if (!isDropdownOpen) return;
        const handleClickOutside = (event: MouseEvent) => {
            if (nameDropdownRef.current && !nameDropdownRef.current.contains(event.target as Node)) {
                setIsDropdownOpen(false);
                setActiveIndex(-1);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [isDropdownOpen]);

    // Keep highlighted employee item visible when navigating via keyboard
    useEffect(() => {
        if (!isDropdownOpen || activeIndex < 0) return;
        nameOptionRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
    }, [activeIndex, isDropdownOpen]);

    const buildBulkSelectionItem = useCallback((emp: EmployeeOption): BulkEmployeeSelection => {
        const existingUser = findExistingUserForEmployee(emp);
        const empIdStr = String(emp.pr_employee_id ?? emp.id ?? '');
        const fullName = getEmployeeFullName(emp) || emp.pr_username || '';
        return {
            employeeId: empIdStr,
            name: fullName,
            email: existingUser?.pr_email || emp.pr_email || '',
            phone: normalizePhone10(existingUser?.pr_phone || emp.pr_phone || ''),
            deptId: existingUser?.pr_department_id
                ? String(existingUser.pr_department_id)
                : (emp.pr_department_id ? String(emp.pr_department_id) : ''),
            deptName: emp.pr_department_name || '',
            hasAccount: Boolean(emp.pr_username || existingUser),
        };
    }, [findExistingUserForEmployee, getEmployeeFullName, normalizePhone10]);

    const loadSingleEmployeeIntoForm = useCallback(async (emp: EmployeeOption) => {
        const lookupSeq = ++employeeUserLookupSeqRef.current;
        const existingUser = findExistingUserForEmployee(emp);

        if (existingUser || emp?.pr_username) {
            const targetUserId = String(existingUser?.pr_user_id || existingUser?.user_id || emp.pr_employee_id || emp.id || "");
            if (existingUser) {
                applyExistingUserToForm(existingUser, targetUserId, emp);
            } else {
                setFormData({
                    name: getEmployeeFullName(emp),
                    email: emp.pr_email || "",
                    phone: normalizePhone10(emp.pr_phone),
                    role: normalizeRoleValue(emp.pr_role || emp.role),
                    deptId: emp.pr_department_id ? String(emp.pr_department_id) : "",
                    password: "",
                    confirmPassword: "",
                    employeeId: String(emp.pr_employee_id || emp.id || ""),
                });
                setDeviceAccess([]);
                setFormAccountStatus('ACTIVE');
                setUserPermissionsState({});
            }

            if (targetUserId) {
                try {
                    const userRes = await authenticatedFetch(`/api/user/${targetUserId}`).then(r => r.json());
                    if (employeeUserLookupSeqRef.current !== lookupSeq) return;
                    if (userRes?.success && userRes?.data) {
                        applyExistingUserToForm(userRes.data, String(userRes.data.pr_user_id || targetUserId), emp);
                    }
                } catch (err) {
                    console.warn("Could not load full existing user details:", err);
                }
            }
            return;
        }

        // Employee has no account yet: fill basic employee info and clear account fields
        setEditingEmployeeId(null);
        setDeviceAccess([]);
        setFormAccountStatus('ACTIVE');
        setUserPermissionsState({});
        setShowPassword(false);
        setShowConfirmPassword(false);
        setFormData({
            name: getEmployeeFullName(emp),
            email: emp.pr_email || "",
            phone: normalizePhone10(emp.pr_phone),
            role: "",
            deptId: emp.pr_department_id ? String(emp.pr_department_id) : "",
            password: "",
            confirmPassword: "",
            employeeId: String(emp.pr_employee_id || emp.id || ""),
        });
    }, [applyExistingUserToForm, findExistingUserForEmployee, getEmployeeFullName, normalizePhone10, normalizeRoleValue]);

    const applyBulkSelectionList = useCallback((nextSelected: BulkEmployeeSelection[]) => {
        setSelectedBulkEmployees(nextSelected);
        if (nextSelected.length === 0) {
            employeeUserLookupSeqRef.current += 1;
            setEditingEmployeeId(null);
            setDeviceAccess([]);
            setFormAccountStatus('ACTIVE');
            setUserPermissionsState({});
            setFormData({
                name: "",
                email: "",
                phone: "",
                role: "",
                deptId: "",
                password: "",
                confirmPassword: "",
                employeeId: "",
            });
            return;
        }

        if (nextSelected.length === 1) {
            const matchedEmp = employees.find((e) => String(e.pr_employee_id ?? e.id ?? '') === nextSelected[0].employeeId);
            if (matchedEmp) {
                loadSingleEmployeeIntoForm(matchedEmp);
            }
            return;
        }

        // 2+ employees selected -> Bulk mode
        employeeUserLookupSeqRef.current += 1;
        const wasLoadedExistingUser = Boolean(editingEmployeeId);
        setEditingEmployeeId(null);
        if (wasLoadedExistingUser) {
            setDeviceAccess([]);
            setFormAccountStatus('ACTIVE');
            setUserPermissionsState({});
            setShowPassword(false);
            setShowConfirmPassword(false);
            setFormData({
                name: "",
                email: "",
                phone: "",
                role: "",
                deptId: "",
                password: "",
                confirmPassword: "",
                employeeId: "",
            });
        } else {
            setFormData((prev) => ({
                ...prev,
                name: "",
                email: "",
                phone: "",
                employeeId: "",
            }));
        }
    }, [editingEmployeeId, employees, loadSingleEmployeeIntoForm]);

    const handleToggleEmployee = useCallback((emp: EmployeeOption) => {
        const empIdStr = String(emp.pr_employee_id ?? emp.id ?? '');
        if (!empIdStr) return;

        const exists = selectedBulkEmployees.some((item) => item.employeeId === empIdStr);
        const nextSelected = exists
            ? selectedBulkEmployees.filter((item) => item.employeeId !== empIdStr)
            : [...selectedBulkEmployees, buildBulkSelectionItem(emp)];

        applyBulkSelectionList(nextSelected);
    }, [applyBulkSelectionList, buildBulkSelectionItem, selectedBulkEmployees]);

    const handleToggleSelectAllFiltered = useCallback(() => {
        if (filteredEmployees.length === 0) return;
        const filteredIdSet = new Set(filteredEmployeeIds);

        if (allFilteredSelected) {
            const nextSelected = selectedBulkEmployees.filter((item) => !filteredIdSet.has(item.employeeId));
            applyBulkSelectionList(nextSelected);
        } else {
            const existingMap = new Map(selectedBulkEmployees.map((item) => [item.employeeId, item]));
            filteredEmployees.forEach((emp) => {
                const empIdStr = String(emp.pr_employee_id ?? emp.id ?? '');
                if (empIdStr && !existingMap.has(empIdStr)) {
                    existingMap.set(empIdStr, buildBulkSelectionItem(emp));
                }
            });
            applyBulkSelectionList(Array.from(existingMap.values()));
        }
    }, [allFilteredSelected, applyBulkSelectionList, buildBulkSelectionItem, filteredEmployeeIds, filteredEmployees, selectedBulkEmployees]);

    const handleSelectEmployee = async (emp: EmployeeOption) => {
        const item = buildBulkSelectionItem(emp);
        setEmpSearchTerm("");
        setActiveIndex(-1);
        setIsDropdownOpen(false);
        setSelectedBulkEmployees([item]);
        await loadSingleEmployeeIntoForm(emp);
    };

    const handleBackToList = () => {
        employeeUserLookupSeqRef.current += 1;
        setIsDropdownOpen(false);
        setActiveIndex(-1);
        setSelectedBulkEmployees([]);
        setEmpSearchTerm("");
        setEmpAccountFilter('all');
        if (initialMode === 'form') {
            router.push('/user');
        } else {
            setViewMode('list');
            setIsEditMode(false);
            setEditingEmployeeId(null);
            setTimeout(() => focusOnPrimary(), 100);
        }
    };

    const handleFormSubmit = async (e: React.FormEvent) => {
        e.preventDefault();

        const isBulkSubmit = !isEditMode && selectedBulkEmployees.length > 1;

        if (isBulkSubmit) {
            for (const empItem of selectedBulkEmployees) {
                if (!empItem.name.trim()) {
                    await showAlert(`Full name is required for Employee ID ${empItem.employeeId}!`, 'error');
                    return;
                }
                if (!empItem.phone.trim()) {
                    await showAlert(`Phone number is required for ${empItem.name} (ID: ${empItem.employeeId})!`, 'error');
                    return;
                }
                const phoneRes = validatePhone(empItem.phone);
                if (!phoneRes.isValid) {
                    await showAlert(`${empItem.name} (ID: ${empItem.employeeId}): ${phoneRes.message}`, 'error');
                    return;
                }
            }

            if (!(formData.role || '').trim()) {
                await showAlert("Please select a role!", 'error');
                return;
            }
            if (formData.role.trim().toUpperCase() === 'DEPT_HEAD' && !formData.deptId) {
                await showAlert("Please choose a department for the Department Head role!", 'error');
                return;
            }

            const effectiveDeviceAccess = deviceAccess.filter((d) => allowedDeviceValues.includes(d as DeviceAccessToken));
            if (formAccountStatus === 'ACTIVE' && effectiveDeviceAccess.length === 0) {
                await showAlert(`Please select at least one Device Access (${allowedDeviceOptions.map((o) => o.label).join(' or ')})!`, 'error');
                return;
            }

            const hasNewEmployeeAccounts = selectedBulkEmployees.some((item) => !item.hasAccount);
            if (hasNewEmployeeAccounts) {
                if (!formData.password) {
                    await showAlert("Password is required for creating new user accounts!", 'error');
                    return;
                }
                if (!formData.confirmPassword) {
                    await showAlert("Please confirm your password!", 'error');
                    return;
                }
            }

            if (formData.password || formData.confirmPassword) {
                if (formData.password !== formData.confirmPassword) {
                    await showAlert("Passwords do not match!", 'error');
                    return;
                }
                if (formData.password.length < 6) {
                    await showAlert("Password must be at least 6 characters long!", 'error');
                    return;
                }
            }

            setSubmitting(true);
            try {
                const permissionsPayload = activeModulesForRole.map(m => {
                    const cur = userPermissionsState[m.module] || {
                        can_view: m.can_view,
                        can_create: m.can_create,
                        can_edit: m.can_edit,
                        can_delete: m.can_delete,
                        permission_id: m.permId
                    };
                    return {
                        module: m.module,
                        permission_id: cur.permission_id ?? m.permId,
                        can_view: cur.can_view ? 1 : 0,
                        can_create: cur.can_create ? 1 : 0,
                        can_edit: cur.can_edit ? 1 : 0,
                        can_delete: cur.can_delete ? 1 : 0,
                    };
                });

                const res = await authenticatedFetch('/api/user/bulk', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        employees: selectedBulkEmployees.map((empItem) => ({
                            employeeId: empItem.employeeId,
                            name: empItem.name.trim(),
                            phone: empItem.phone.trim(),
                            deptId: formData.deptId || empItem.deptId || null,
                        })),
                        role: formData.role,
                        deptId: formData.deptId,
                        password: formData.password,
                        device_access: effectiveDeviceAccess.join(','),
                        is_active: formAccountStatus === 'ACTIVE' ? 1 : 0,
                        account_status: formAccountStatus === 'ACTIVE' ? 'ACTIVE' : 'DEACTIVATED',
                        permissions: permissionsPayload,
                    }),
                }).then(r => r.json());

                if (res.success) {
                    await showAlert(res.message || `${selectedBulkEmployees.length} users saved successfully!`, 'success');
                    setSelectedBulkEmployees([]);
                    if (initialMode === 'form') {
                        router.push('/user');
                    } else {
                        setViewMode('list');
                        fetchUsers();
                        fetchEmployees();
                        setTimeout(() => focusOnPrimary(), 100);
                    }
                } else {
                    await showAlert("Error: " + (res.message || "Bulk save failed"), 'error');
                }
            } catch (error) {
                console.error("Bulk save error:", error);
                await showAlert("Failed to save users. Please check your connection.", 'error');
            } finally {
                setSubmitting(false);
            }
            return;
        }

        if (!formData.name.trim()) {
            await showAlert("Full name is required!", 'error');
            return;
        }
        if (!(formData.role || '').trim()) {
            await showAlert("Please select a role!", 'error');
            return;
        }
        if (formData.role.trim().toUpperCase() === 'DEPT_HEAD' && !formData.deptId) {
            await showAlert("Please choose a department for the Department Head role!", 'error');
            return;
        }

        if (formData.phone) {
            const phoneResult = validatePhone(formData.phone);
            if (!phoneResult.isValid) {
                await showAlert(phoneResult.message, 'error');
                return;
            }
        } else {
            await showAlert("Phone number is required", 'error');
            return;
        }

        const effectiveDeviceAccess = deviceAccess.filter((d) => allowedDeviceValues.includes(d as DeviceAccessToken));
        if (formAccountStatus === 'ACTIVE' && effectiveDeviceAccess.length === 0) {
            await showAlert(`Please select at least one Device Access (${allowedDeviceOptions.map((o) => o.label).join(' or ')})!`, 'error');
            return;
        }

        const isUpdatingUser = isEditMode || Boolean(editingEmployeeId);

        // Password validation: required when creating a new user, optional when editing an existing user
        if (!isUpdatingUser) {
            if (!formData.password) {
                await showAlert("Password is required!", 'error');
                return;
            }
            if (!formData.confirmPassword) {
                await showAlert("Please confirm your password!", 'error');
                return;
            }
        }

        if (formData.password || formData.confirmPassword) {
            if (formData.password !== formData.confirmPassword) {
                await showAlert("Passwords do not match!", 'error');
                return;
            }
            if (formData.password.length < 6) {
                await showAlert("Password must be at least 6 characters long!", 'error');
                return;
            }
        }

        setSubmitting(true);
        try {
            const url = isUpdatingUser ? `/api/user/${editingEmployeeId}` : '/api/user';
            const method = isUpdatingUser ? 'PUT' : 'POST';

            const permissionsPayload = activeModulesForRole.map(m => {
                const cur = userPermissionsState[m.module] || {
                    can_view: m.can_view,
                    can_create: m.can_create,
                    can_edit: m.can_edit,
                    can_delete: m.can_delete,
                    permission_id: m.permId
                };
                return {
                    module: m.module,
                    permission_id: cur.permission_id ?? m.permId,
                    can_view: cur.can_view ? 1 : 0,
                    can_create: cur.can_create ? 1 : 0,
                    can_edit: cur.can_edit ? 1 : 0,
                    can_delete: cur.can_delete ? 1 : 0,
                };
            });

            const res = await authenticatedFetch(url, {
                method: method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ...formData,
                    email: undefined,
                    device_access: effectiveDeviceAccess.join(','),
                    is_active: formAccountStatus === 'ACTIVE' ? 1 : 0,
                    account_status: formAccountStatus === 'ACTIVE' ? 'ACTIVE' : 'DEACTIVATED',
                    permissions: permissionsPayload
                })
            }).then(r => r.json());

            if (res.success) {
                await showAlert(isUpdatingUser ? "User and employee updated successfully!" : "User and employee created successfully!", 'success');
                if (initialMode === 'form') {
                    router.push('/user');
                } else {
                    setViewMode('list');
                    fetchUsers();
                    fetchEmployees();
                    setTimeout(() => focusOnPrimary(), 100);
                }
            } else {
                await showAlert("Error: " + res.message, 'error');
            }
        } catch (error) {
            console.error("Save error:", error);
            await showAlert("Failed to save user. Please check your connection.", 'error');
        } finally {
            setSubmitting(false);
        }
    };

    const filteredUsers = useMemo(() => {
        return users.filter(user => {
            const lower = searchTerm.toLowerCase();
            const matchSearch = !searchTerm || (
                matchesEmployeeFilter(user, searchTerm) ||
                (user.pr_phone || "").toLowerCase().includes(lower) ||
                (user.pr_role || "").toLowerCase().includes(lower) ||
                (user.pr_username || "").toLowerCase().includes(lower) ||
                (user.device_access || "").toLowerCase().includes(lower)
            );

            const matchStatus =
                selectedAccountStatus === 'all' ? true :
                    selectedAccountStatus === 'pending' ? Boolean(user.is_pending) :
                        selectedAccountStatus === 'deactivated' ? Boolean(user.is_deactivated || user.account_status === 'DEACTIVATED') :
                            selectedAccountStatus === 'password_pending' ? Boolean(user.is_password_pending === 1) :
                                selectedAccountStatus === 'password_rejected' ? Boolean(user.password_update_status === 'REJECTED') :
                                    selectedAccountStatus === 'active' ? Boolean(user.is_active && !user.is_pending && user.account_status !== 'DEACTIVATED') :
                                        true;

            return matchSearch && matchStatus;
        });
    }, [users, searchTerm, selectedAccountStatus]);

    const isBulkMode = !isEditMode && selectedBulkEmployees.length > 1;
    const isUpdatingUser = !isBulkMode && (isEditMode || Boolean(editingEmployeeId));
    const isPasswordRequired = isBulkMode
        ? selectedBulkEmployees.some((item) => !item.hasAccount)
        : !isUpdatingUser;

    if (permissionsLoading) return (
        <div className="flex flex-col items-center justify-center min-h-[40vh] w-full bg-white" style={{ fontFamily: "'Times New Roman', Times, serif" }}>
            <div className="w-8 h-8 border-3 border-gray-200 border-t-gray-800 rounded-full animate-spin"></div>
            <p className="mt-2 text-xs font-medium text-gray-600 animate-pulse">Loading permissions...</p>
        </div>
    );

    if (!hasPermission('USERS', 'view') && !hasPermission('USER', 'view')) return (
        <div className="min-h-full p-3 flex items-center justify-center bg-white" style={{ fontFamily: "'Times New Roman', Times, serif" }}>
            <div className="max-w-md w-full text-center">
                <div className="bg-white p-4 rounded border border-gray-300 shadow-sm">
                    <div className="w-10 h-10 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-2">
                        <AlertTriangle className="w-6 h-6 text-red-600" />
                    </div>
                    <h2 className="text-lg font-bold text-gray-900 mb-1">Access Denied</h2>
                    <p className="text-xs text-gray-600">You don't have permission to view Users.</p>
                </div>
            </div>
        </div>
    );

    const isSelfEdit = Boolean(currentUser && editingEmployeeId && (Number(currentUser.userId) === Number(editingEmployeeId) || Number(currentUser.employeeId) === Number(editingEmployeeId)));
    if (viewMode === 'form' && !isUpdatingUser && !hasPermission('USERS', 'create') && !hasPermission('USER', 'create')) {
        return (
            <div className="min-h-full p-3 flex items-center justify-center bg-white" style={{ fontFamily: "'Times New Roman', Times, serif" }}>
                <div className="max-w-md w-full text-center">
                    <div className="bg-white p-4 rounded border border-gray-300 shadow-sm">
                        <h2 className="text-lg font-bold text-gray-900 mb-1">Access Denied</h2>
                        <p className="text-xs text-gray-600">You don&apos;t have permission to create Users.</p>
                    </div>
                </div>
            </div>
        );
    }
    if (viewMode === 'form' && isUpdatingUser && !hasPermission('USERS', 'edit') && !hasPermission('USER', 'edit') && !isSelfEdit) {
        return (
            <div className="min-h-full p-3 flex items-center justify-center bg-white" style={{ fontFamily: "'Times New Roman', Times, serif" }}>
                <div className="max-w-md w-full text-center">
                    <div className="bg-white p-4 rounded border border-gray-300 shadow-sm">
                        <h2 className="text-lg font-bold text-gray-900 mb-1">Access Denied</h2>
                        <p className="text-xs text-gray-600">You don&apos;t have permission to edit Users.</p>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div id="main-content" className="p-4 sm:p-5 w-full pb-28 bg-white [&_*]:![font-family:'Times_New_Roman',Times,serif]" style={{ fontFamily: "'Times New Roman', Times, serif" }}>

            {/* ========================================================
                VIEW MODE: FULL PAGE FORM (Add or Edit User)
               ======================================================== */}
            {viewMode === 'form' ? (
                <div className="space-y-6">
                    {/* Top Navigation & Action Header */}
                    <div className="flex flex-wrap justify-between items-center gap-3 pb-3 border-b border-gray-200">
                        <div className="flex items-center gap-3">
                            <button
                                type="button"
                                onClick={handleBackToList}
                                className="px-3 py-1.5 rounded border border-gray-300 bg-gray-100 hover:bg-gray-200 text-gray-800 text-xs sm:text-sm font-bold transition flex items-center gap-1.5 shadow-xs"
                            >
                                <ArrowLeft size={15} /> Back to User List
                            </button>
                            <h1 className="text-xl sm:text-2xl font-extrabold text-gray-900 tracking-tight">
                                {isUpdatingUser
                                    ? (formData.name ? `Update User: ${formData.name}` : "Update User")
                                    : isBulkMode
                                        ? `Bulk Add Users (${selectedBulkEmployees.length} Selected)`
                                        : "Add New User"}
                            </h1>
                        </div>

                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                onClick={handleBackToList}
                                className="px-3.5 py-1.5 rounded border border-gray-300 bg-white text-gray-700 text-xs sm:text-sm font-semibold hover:bg-gray-50 transition cursor-pointer"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={handleFormSubmit}
                                disabled={submitting}
                                className="px-4 py-1.5 bg-gray-800 hover:bg-gray-900 text-white text-xs sm:text-sm font-semibold rounded shadow transition flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                            >
                                {isUpdatingUser ? <RefreshCw size={15} className={submitting ? "animate-spin" : ""} /> : <UserPlus size={15} />}
                                {submitting
                                    ? (isUpdatingUser ? "Updating..." : "Saving...")
                                    : isUpdatingUser
                                        ? "Update User"
                                        : isBulkMode
                                            ? `Save ${selectedBulkEmployees.length} Users`
                                            : "Create User"}
                            </button>
                        </div>
                    </div>

                    {/* SECTION 1: FULL PAGE FORM CARD */}
                    <div className="bg-white border border-gray-300 shadow-sm overflow-visible rounded-lg">
                        <div className="bg-gray-100 px-4 py-2.5 border-b border-gray-300 flex items-center justify-between rounded-t-lg">
                            <div className="flex items-center gap-2">
                                {isUpdatingUser ? <RefreshCw className="w-4 h-4 text-gray-800" /> : <UserPlus className="w-4 h-4 text-gray-800" />}
                                <h2 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">
                                    {isUpdatingUser ? "Update User Details & Credentials" : "User Information & Credentials"}
                                </h2>
                            </div>
                            <span className="text-xs text-gray-500 font-medium hidden sm:inline">
                                Fields marked with <span className="text-red-500 font-bold">*</span> are mandatory
                            </span>
                        </div>

                        <form onSubmit={handleFormSubmit} noValidate className="p-4 sm:p-6 space-y-5">
                            {/* Main Input Grid */}
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                                {/* Full Name (Searchable Single/Bulk Employee Dropdown in Add Mode) */}
                                <div ref={nameDropdownRef} className="relative">
                                    <div className="flex items-center justify-between mb-1">
                                        <label className="block text-xs font-bold text-gray-800">
                                            {isBulkMode ? 'Selected Employees' : 'Full Name'} <span className="text-red-500">*</span>
                                        </label>
                                        {!isEditMode && selectedBulkEmployees.length > 0 && (
                                            <span className="text-[11px] font-bold text-blue-700 bg-blue-50 border border-blue-200 px-1.5 py-0.5 rounded">
                                                {selectedBulkEmployees.length} Selected
                                            </span>
                                        )}
                                    </div>
                                    <div className="relative">
                                        <input
                                            ref={formNameRef}
                                            type="text"
                                            required={!isBulkMode}
                                            readOnly={isBulkMode}
                                            role={!isEditMode ? "combobox" : undefined}
                                            aria-expanded={!isEditMode ? isDropdownOpen : undefined}
                                            aria-autocomplete={!isEditMode ? "list" : undefined}
                                            className={`w-full pl-3 ${!isEditMode ? ((formData.name || isBulkMode) ? 'pr-14' : 'pr-9') : 'pr-3'} py-2 text-sm border rounded outline-none shadow-sm ${
                                                isBulkMode
                                                    ? 'border-blue-400 bg-blue-50/40 text-blue-900 font-bold cursor-pointer'
                                                    : 'border-gray-300 text-gray-900 bg-white focus:border-gray-500'
                                            }`}
                                            placeholder={!isEditMode ? "Select or search employees (single or bulk)..." : "Enter full name"}
                                            value={isBulkMode ? `${selectedBulkEmployees.length} Employees Selected (Bulk Mode)` : formData.name}
                                            onClick={() => {
                                                if (!isEditMode) {
                                                    setIsDropdownOpen(true);
                                                    setTimeout(() => dropdownSearchRef.current?.focus(), 20);
                                                }
                                            }}
                                            onChange={e => {
                                                if (isBulkMode) return;
                                                const nextName = e.target.value;
                                                if (!isEditMode) {
                                                    employeeUserLookupSeqRef.current += 1;
                                                    const hadLoadedExistingUser = Boolean(editingEmployeeId);
                                                    setSelectedBulkEmployees([]);
                                                    if (hadLoadedExistingUser) {
                                                        setEditingEmployeeId(null);
                                                        setDeviceAccess([]);
                                                        setUserPermissionsState({});
                                                        setFormData({
                                                            name: nextName,
                                                            email: "",
                                                            phone: "",
                                                            role: "",
                                                            deptId: "",
                                                            password: "",
                                                            confirmPassword: "",
                                                            employeeId: "",
                                                        });
                                                    } else {
                                                        setFormData(prev => ({
                                                            ...prev,
                                                            name: nextName,
                                                            employeeId: "",
                                                        }));
                                                    }
                                                    setEmpSearchTerm(nextName);
                                                    setIsDropdownOpen(true);
                                                    setActiveIndex(-1);
                                                } else {
                                                    setFormData(prev => ({
                                                        ...prev,
                                                        name: nextName,
                                                    }));
                                                }
                                            }}
                                            onKeyDown={(e) => {
                                                if (isEditMode || isBulkMode) return;
                                                if (e.key === 'ArrowDown') {
                                                    e.preventDefault();
                                                    if (!isDropdownOpen) {
                                                        setIsDropdownOpen(true);
                                                        setActiveIndex(filteredEmployees.length > 0 ? 0 : -1);
                                                    } else if (filteredEmployees.length > 0) {
                                                        setActiveIndex(prev => (prev + 1) % filteredEmployees.length);
                                                    }
                                                } else if (e.key === 'ArrowUp') {
                                                    e.preventDefault();
                                                    if (isDropdownOpen && filteredEmployees.length > 0) {
                                                        setActiveIndex(prev => (prev <= 0 ? filteredEmployees.length - 1 : prev - 1));
                                                    }
                                                } else if (e.key === 'Enter' && isDropdownOpen && activeIndex >= 0 && filteredEmployees[activeIndex]) {
                                                    e.preventDefault();
                                                    handleSelectEmployee(filteredEmployees[activeIndex]);
                                                } else if (e.key === 'Escape' || e.key === 'Tab') {
                                                    setIsDropdownOpen(false);
                                                    setActiveIndex(-1);
                                                }
                                            }}
                                        />
                                        {!isEditMode && (formData.name || isBulkMode) && (
                                            <button
                                                type="button"
                                                tabIndex={-1}
                                                aria-label="Clear selected employees"
                                                title="Clear selection"
                                                onClick={(e) => {
                                                    e.preventDefault();
                                                    e.stopPropagation();
                                                    applyBulkSelectionList([]);
                                                    setEmpSearchTerm("");
                                                    setActiveIndex(-1);
                                                    setIsDropdownOpen(true);
                                                    setTimeout(() => dropdownSearchRef.current?.focus(), 20);
                                                }}
                                                className="absolute right-8 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700 p-0.5 cursor-pointer"
                                            >
                                                <X className="w-3.5 h-3.5" />
                                            </button>
                                        )}
                                        {!isEditMode && (
                                            <button
                                                type="button"
                                                aria-label="Toggle employee list"
                                                title="Show all employees"
                                                tabIndex={-1}
                                                onClick={(e) => {
                                                    e.preventDefault();
                                                    e.stopPropagation();
                                                    setIsDropdownOpen(prev => {
                                                        const next = !prev;
                                                        if (next) {
                                                            setActiveIndex(-1);
                                                            setTimeout(() => dropdownSearchRef.current?.focus(), 20);
                                                        }
                                                        return next;
                                                    });
                                                }}
                                                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700 cursor-pointer"
                                            >
                                                <ChevronDown className={`w-4 h-4 transition-transform ${isDropdownOpen ? 'rotate-180 text-blue-600' : ''}`} />
                                            </button>
                                        )}
                                    </div>
                                    {!isEditMode && (
                                        <p className={`text-[11px] mt-1 ${isBulkMode || editingEmployeeId ? 'text-blue-600 font-semibold' : 'text-gray-400'}`}>
                                            {isBulkMode
                                                ? `${selectedBulkEmployees.length} employees selected. Review phone numbers below and set shared role & access.`
                                                : editingEmployeeId
                                                    ? 'Existing account details loaded. Check more employees to switch to bulk mode.'
                                                    : 'Click to search & select one or multiple employees in bulk, or type a name.'}
                                        </p>
                                    )}
                                    {!isEditMode && isDropdownOpen && (
                                        <div className="absolute left-0 right-0 sm:min-w-[380px] top-full mt-1 z-50 bg-white border border-gray-300 rounded-lg shadow-xl overflow-hidden flex flex-col max-h-96">
                                            {/* Sticky Search + Filter + Select All Header */}
                                            <div className="bg-gray-50 border-b border-gray-200 p-2.5 space-y-2 shrink-0">
                                                {/* Dedicated Search Input inside dropdown */}
                                                <div className="relative">
                                                    <Search className="w-3.5 h-3.5 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                                                    <input
                                                        ref={dropdownSearchRef}
                                                        type="text"
                                                        value={empSearchTerm}
                                                        onChange={(e) => {
                                                            setEmpSearchTerm(e.target.value);
                                                            setActiveIndex(-1);
                                                        }}
                                                        onKeyDown={(e) => {
                                                            if (e.key === 'Escape') {
                                                                setIsDropdownOpen(false);
                                                            }
                                                        }}
                                                        placeholder="Search employee by name, ID, dept, or phone..."
                                                        className="w-full pl-8 pr-7 py-1.5 text-xs bg-white border border-gray-300 rounded text-gray-900 focus:border-blue-500 outline-none"
                                                    />
                                                    {empSearchTerm && (
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setEmpSearchTerm("");
                                                                dropdownSearchRef.current?.focus();
                                                            }}
                                                            aria-label="Clear search"
                                                            className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700 cursor-pointer"
                                                        >
                                                            <X className="w-3.5 h-3.5" />
                                                        </button>
                                                    )}
                                                </div>

                                                {/* Quick Account Status Filter Pills */}
                                                <div className="flex items-center gap-1 flex-wrap text-[11px]">
                                                    <button
                                                        type="button"
                                                        onClick={() => setEmpAccountFilter('all')}
                                                        className={`px-2 py-0.5 rounded font-semibold border cursor-pointer transition ${
                                                            empAccountFilter === 'all'
                                                                ? 'bg-gray-800 text-white border-gray-800'
                                                                : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-100'
                                                        }`}
                                                    >
                                                        All ({employees.length})
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => setEmpAccountFilter('without_account')}
                                                        className={`px-2 py-0.5 rounded font-semibold border cursor-pointer transition ${
                                                            empAccountFilter === 'without_account'
                                                                ? 'bg-emerald-700 text-white border-emerald-700'
                                                                : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-100'
                                                        }`}
                                                    >
                                                        No Account ({employeeAccountCounts.withoutAccount})
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => setEmpAccountFilter('has_account')}
                                                        className={`px-2 py-0.5 rounded font-semibold border cursor-pointer transition ${
                                                            empAccountFilter === 'has_account'
                                                                ? 'bg-amber-700 text-white border-amber-700'
                                                                : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-100'
                                                        }`}
                                                    >
                                                        Has Account ({employeeAccountCounts.withAccount})
                                                    </button>
                                                </div>

                                                {/* Select All & Selection Counter Row */}
                                                <div className="flex items-center justify-between gap-2 pt-1 border-t border-gray-200 text-[11px]">
                                                    <label className="inline-flex items-center gap-1.5 font-bold text-gray-800 cursor-pointer select-none">
                                                        <input
                                                            ref={selectAllCheckboxRef}
                                                            type="checkbox"
                                                            checked={allFilteredSelected}
                                                            disabled={filteredEmployees.length === 0}
                                                            onChange={handleToggleSelectAllFiltered}
                                                            className="w-3.5 h-3.5 rounded border-gray-300 text-blue-600 focus:ring-0 cursor-pointer"
                                                        />
                                                        <span>
                                                            Select All{empSearchTerm.trim() || empAccountFilter !== 'all' ? ` Filtered (${filteredEmployees.length})` : ` (${filteredEmployees.length})`}
                                                        </span>
                                                    </label>
                                                    <div className="flex items-center gap-2">
                                                        {selectedBulkEmployees.length > 0 && (
                                                            <button
                                                                type="button"
                                                                onClick={() => applyBulkSelectionList([])}
                                                                className="text-rose-600 hover:text-rose-800 font-bold cursor-pointer"
                                                            >
                                                                Clear ({selectedBulkEmployees.length})
                                                            </button>
                                                        )}
                                                        <button
                                                            type="button"
                                                            onClick={() => setIsDropdownOpen(false)}
                                                            className="px-2 py-0.5 rounded bg-blue-600 hover:bg-blue-700 text-white font-bold cursor-pointer"
                                                        >
                                                            Done
                                                        </button>
                                                    </div>
                                                </div>
                                            </div>

                                            {/* Scrollable Employee Checkbox List */}
                                            <div className="overflow-y-auto flex-1 max-h-60">
                                                {filteredEmployees.length > 0 ? (
                                                    <ul className="py-1 divide-y divide-gray-100">
                                                        {filteredEmployees.map((emp, index) => {
                                                            const empIdStr = String(emp.pr_employee_id ?? emp.id ?? '');
                                                            const isChecked = Boolean(
                                                                (empIdStr && selectedBulkEmployeeIdSet.has(empIdStr)) ||
                                                                (!isBulkMode && formData.employeeId && formData.employeeId === empIdStr)
                                                            );
                                                            const isHighlighted = index === activeIndex;
                                                            const empFullName = getEmployeeFullName(emp) || emp.pr_username || '-';
                                                            const hasAccount = Boolean(emp.pr_username || findExistingUserForEmployee(emp));
                                                            return (
                                                                <li
                                                                    key={empIdStr || index}
                                                                    ref={(el) => { nameOptionRefs.current[index] = el; }}
                                                                    className={`px-3 py-2 cursor-pointer flex items-center gap-2.5 transition-colors ${
                                                                        isHighlighted
                                                                            ? 'bg-blue-50'
                                                                            : isChecked
                                                                                ? 'bg-blue-50/70'
                                                                                : 'hover:bg-gray-50'
                                                                    }`}
                                                                    onMouseDown={(e) => {
                                                                        e.preventDefault();
                                                                        handleToggleEmployee(emp);
                                                                    }}
                                                                >
                                                                    <input
                                                                        type="checkbox"
                                                                        checked={isChecked}
                                                                        onChange={() => {}}
                                                                        tabIndex={-1}
                                                                        className="w-4 h-4 rounded border-gray-300 text-blue-600 focus:ring-0 cursor-pointer shrink-0 pointer-events-none"
                                                                    />
                                                                    <div className="min-w-0 flex-1">
                                                                        <div className="flex items-center gap-1.5 flex-wrap">
                                                                            <span className={`text-sm font-bold truncate ${isChecked ? 'text-blue-800' : 'text-gray-800'}`}>
                                                                                {empFullName}
                                                                            </span>
                                                                            {hasAccount && (
                                                                                <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200 shrink-0">
                                                                                    Has Account
                                                                                </span>
                                                                            )}
                                                                        </div>
                                                                        <div className="text-xs text-gray-500 truncate">
                                                                            ID: {empIdStr}
                                                                            {emp.pr_department_name && ` | ${emp.pr_department_name}`}
                                                                            {emp.pr_phone && ` | ${emp.pr_phone}`}
                                                                        </div>
                                                                    </div>
                                                                </li>
                                                            );
                                                        })}
                                                    </ul>
                                                ) : (
                                                    <div className="px-3.5 py-4 text-xs text-gray-500 text-center">
                                                        {employees.length === 0
                                                            ? 'No employees available.'
                                                            : `No employees matching "${empSearchTerm.trim()}" found.`}
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    )}
                                </div>

                                {/* Phone */}
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">
                                        Phone Number {!isBulkMode && <span className="text-red-500">*</span>}
                                    </label>
                                    {isBulkMode ? (
                                        <div className="w-full px-3 py-2 text-xs font-semibold border border-dashed border-gray-300 rounded text-gray-500 bg-gray-50">
                                            Uses each employee&apos;s phone (editable below)
                                        </div>
                                    ) : (
                                        <input
                                            type="tel"
                                            required
                                            maxLength={10}
                                            className="w-full px-3 py-2 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                                            placeholder="10-digit mobile number"
                                            value={formData.phone}
                                            onChange={e => setFormData({ ...formData, phone: e.target.value.replace(/\D/g, '').slice(0, 10) })}
                                        />
                                    )}
                                </div>

                                {/* Role */}
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">
                                        System Role <span className="text-red-500">*</span>
                                    </label>
                                    <select
                                        required
                                        className="w-full px-3 py-2 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                                        value={(formData.role || '').toUpperCase()}
                                        onChange={e => {
                                            const nextRole = e.target.value;
                                            setFormData({ ...formData, role: nextRole, deptId: nextRole === 'DEPT_HEAD' ? formData.deptId : "" });
                                            setUserPermissionsState({});
                                        }}
                                    >
                                        <option value="">Select a system role</option>
                                        {allRoleOptions.map(ro => (
                                            <option key={ro.key} value={ro.key}>
                                                {ro.label}
                                            </option>
                                        ))}
                                    </select>
                                </div>

                                {/* Department Assign (Only if role is DEPT_HEAD) */}
                                {(formData.role || '').toUpperCase() === 'DEPT_HEAD' && (
                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">
                                            Assign Department <span className="text-red-500">*</span>
                                        </label>
                                        <select
                                            required
                                            className="w-full px-3 py-2 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                                            value={formData.deptId}
                                            onChange={e => setFormData({ ...formData, deptId: e.target.value })}
                                        >
                                            <option value="">Choose a department</option>
                                            {departments.map(dept => (
                                                <option key={dept.pr_department_id} value={dept.pr_department_id}>
                                                    {dept.pr_department_name}
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                )}

                                {/* Password */}
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">
                                        {isPasswordRequired ? <>Password <span className="text-red-500">*</span></> : "Password"}
                                    </label>
                                    <div className="relative">
                                        <input
                                            type={showPassword ? "text" : "password"}
                                            required={isPasswordRequired}
                                            className="w-full pl-3 pr-9 py-2 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                                            placeholder={!isPasswordRequired ? "Leave blank to keep current password" : isBulkMode ? "Shared password for selected users (min 6 chars)" : "Enter password (min 6 chars)"}
                                            value={formData.password}
                                            onChange={e => setFormData({ ...formData, password: e.target.value })}
                                        />
                                        <button
                                            type="button"
                                            tabIndex={-1}
                                            onClick={() => setShowPassword(prev => !prev)}
                                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 focus:outline-none p-0.5 cursor-pointer"
                                            aria-label={showPassword ? "Hide password" : "Show password"}
                                            title={showPassword ? "Hide password" : "Show password"}
                                        >
                                            {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                        </button>
                                    </div>
                                </div>

                                {/* Confirm Password */}
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">
                                        {isPasswordRequired ? <>Confirm Password <span className="text-red-500">*</span></> : "Confirm Password"}
                                    </label>
                                    <div className="relative">
                                        <input
                                            type={showConfirmPassword ? "text" : "password"}
                                            required={isPasswordRequired || Boolean(formData.password)}
                                            className="w-full pl-3 pr-9 py-2 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm"
                                            placeholder={!isPasswordRequired ? "Confirm new password" : "Re-enter password"}
                                            value={formData.confirmPassword}
                                            onChange={e => setFormData({ ...formData, confirmPassword: e.target.value })}
                                        />
                                        <button
                                            type="button"
                                            tabIndex={-1}
                                            onClick={() => setShowConfirmPassword(prev => !prev)}
                                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 focus:outline-none p-0.5 cursor-pointer"
                                            aria-label={showConfirmPassword ? "Hide confirm password" : "Show confirm password"}
                                            title={showConfirmPassword ? "Hide confirm password" : "Show confirm password"}
                                        >
                                            {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                        </button>
                                    </div>
                                </div>

                                {/* Device Access */}
                                <div>
                                    <MultiCheckboxDropdown
                                        label={<>Device Access <span className="text-red-500">*</span></>}
                                        placeholder="Select device"
                                        options={allowedDeviceOptions}
                                        selectedValues={deviceAccess.filter((d) => allowedDeviceValues.includes(d as DeviceAccessToken))}
                                        onToggleAction={(val, checked) => {
                                            setDeviceAccess(prev => checked ? (prev.includes(val) ? prev : [...prev, val]) : prev.filter(v => v !== val));
                                        }}
                                        buttonClassName="w-full px-3 py-2 text-sm border border-gray-300 rounded text-gray-900 bg-white focus:border-gray-500 outline-none shadow-sm flex items-center justify-between gap-2 text-left cursor-pointer"
                                        labelClassName="block text-xs font-bold text-gray-800 mb-1"
                                    />
                                    <p className="text-[11px] text-gray-400 mt-1">
                                        Allowed login devices ({allowedDeviceOptions.map((o) => o.label).join(', ')}).
                                    </p>
                                </div>

                                {/* Account Status (Active / Inactive) */}
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">
                                        Account Status <span className="text-red-500">*</span>
                                    </label>
                                    <select
                                        value={formAccountStatus}
                                        onChange={(e) => {
                                            const nextStatus = e.target.value === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';
                                            setFormAccountStatus(nextStatus);
                                            if (nextStatus === 'ACTIVE' && deviceAccess.length === 0) {
                                                setDeviceAccess(allowedDeviceValues);
                                            }
                                        }}
                                        className={`w-full px-3 py-2 text-sm border rounded outline-none shadow-sm font-semibold cursor-pointer ${
                                            formAccountStatus === 'ACTIVE'
                                                ? 'border-emerald-300 bg-emerald-50/40 text-emerald-800 focus:border-emerald-500'
                                                : 'border-rose-300 bg-rose-50/40 text-rose-800 focus:border-rose-500'
                                        }`}
                                    >
                                        <option value="ACTIVE">Active (Grant {allowedDeviceSummary} Access)</option>
                                        <option value="INACTIVE">Inactive (Restrict {allowedDeviceSummary} Access)</option>
                                    </select>
                                    <p className={`text-[11px] mt-1 ${formAccountStatus === 'ACTIVE' ? 'text-emerald-700' : 'text-rose-600'}`}>
                                        {formAccountStatus === 'ACTIVE'
                                            ? `${allowedDeviceSummary} login access granted (as per Device Access).`
                                            : `${allowedDeviceSummary} login access restricted.`}
                                    </p>
                                </div>
                            </div>

                            {/* BULK SELECTED EMPLOYEES REVIEW TABLE */}
                            {isBulkMode && (
                                <div className="pt-4 border-t border-gray-200">
                                    <div className="bg-blue-50/40 border border-blue-200 rounded-lg overflow-hidden shadow-xs">
                                        <div className="bg-blue-50 px-4 py-2.5 border-b border-blue-200 flex flex-wrap items-center justify-between gap-2">
                                            <div className="flex items-center gap-2 flex-wrap">
                                                <Users className="w-4 h-4 text-blue-800" />
                                                <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-blue-950">
                                                    Selected Employees ({selectedBulkEmployees.length})
                                                </h3>
                                                <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                                                    {selectedBulkEmployees.filter((e) => !e.hasAccount).length} New
                                                </span>
                                                {selectedBulkEmployees.some((e) => e.hasAccount) && (
                                                    <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                                                        {selectedBulkEmployees.filter((e) => e.hasAccount).length} Existing (Will Update)
                                                    </span>
                                                )}
                                            </div>
                                            <div className="flex items-center gap-2">
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setIsDropdownOpen(true);
                                                        setTimeout(() => dropdownSearchRef.current?.focus(), 20);
                                                    }}
                                                    className="px-2.5 py-1 text-xs font-semibold rounded border border-blue-300 bg-white hover:bg-blue-50 text-blue-700 transition cursor-pointer flex items-center gap-1"
                                                >
                                                    <Plus size={12} /> Add / Search Employees
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => applyBulkSelectionList([])}
                                                    className="px-2.5 py-1 text-xs font-semibold rounded border border-rose-300 bg-white hover:bg-rose-50 text-rose-700 transition cursor-pointer"
                                                >
                                                    Clear All
                                                </button>
                                            </div>
                                        </div>

                                        <div className="max-h-64 overflow-y-auto bg-white">
                                            <table className="w-full text-left border-collapse text-xs">
                                                <thead className="sticky top-0 z-10 bg-gray-100 border-b border-gray-200 text-gray-800 font-bold uppercase tracking-wider text-[11px]">
                                                    <tr>
                                                        <th className="py-2 px-3 border-r border-gray-200 w-20">Emp ID</th>
                                                        <th className="py-2 px-3 border-r border-gray-200">Employee</th>
                                                        <th className="py-2 px-3 border-r border-gray-200 w-44">Phone Number <span className="text-red-500">*</span></th>
                                                        <th className="py-2 px-3 text-center w-16">Remove</th>
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-gray-200">
                                                    {selectedBulkEmployees.map((empItem) => (
                                                        <tr key={empItem.employeeId} className="hover:bg-gray-50/70">
                                                            <td className="py-2 px-3 border-r border-gray-200 font-bold text-gray-900">
                                                                {empItem.employeeId}
                                                            </td>
                                                            <td className="py-2 px-3 border-r border-gray-200">
                                                                <div className="flex items-center gap-1.5 flex-wrap">
                                                                    <span className="font-bold text-gray-900">{empItem.name}</span>
                                                                    <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                                                                        empItem.hasAccount
                                                                            ? 'bg-amber-50 text-amber-700 border-amber-200'
                                                                            : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                                                    }`}>
                                                                        {empItem.hasAccount ? 'Has Account' : 'New'}
                                                                    </span>
                                                                </div>
                                                                {empItem.deptName && (
                                                                    <div className="text-[11px] text-gray-500">{empItem.deptName}</div>
                                                                )}
                                                            </td>
                                                            <td className="py-1.5 px-2.5 border-r border-gray-200">
                                                                <input
                                                                    type="tel"
                                                                    maxLength={10}
                                                                    value={empItem.phone}
                                                                    onChange={(e) => {
                                                                        const nextVal = e.target.value.replace(/\D/g, '').slice(0, 10);
                                                                        setSelectedBulkEmployees((prev) =>
                                                                            prev.map((item) =>
                                                                                item.employeeId === empItem.employeeId
                                                                                    ? { ...item, phone: nextVal }
                                                                                    : item
                                                                            )
                                                                        );
                                                                    }}
                                                                    placeholder="10-digit number"
                                                                    className={`w-full px-2 py-1 text-xs border rounded outline-none ${
                                                                        empItem.phone.replace(/\D/g, '').length < 10
                                                                            ? 'border-rose-400 bg-rose-50/50'
                                                                            : 'border-gray-300 bg-white focus:border-blue-500'
                                                                    }`}
                                                                />
                                                            </td>
                                                            <td className="py-1.5 px-2 text-center">
                                                                <button
                                                                    type="button"
                                                                    onClick={() => {
                                                                        const nextSelected = selectedBulkEmployees.filter(
                                                                            (item) => item.employeeId !== empItem.employeeId
                                                                        );
                                                                        applyBulkSelectionList(nextSelected);
                                                                    }}
                                                                    title={`Remove ${empItem.name}`}
                                                                    className="p-1 rounded text-gray-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                                                                >
                                                                    <X className="w-3.5 h-3.5" />
                                                                </button>
                                                            </td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* SECTION 2: ROLE-BASED MODULE ACCESS & USER PERMISSIONS */}
                            <div className="pt-4 border-t border-gray-200">
                                <div className="bg-gray-50/80 border border-gray-300 rounded-lg overflow-hidden shadow-xs">
                                    {/* Section Header */}
                                    <div className="bg-gray-100 px-4 py-3 border-b border-gray-300 flex flex-wrap items-center justify-between gap-2">
                                        <div className="flex items-center gap-2">
                                            <ShieldCheck className="w-4 h-4 text-gray-800" />
                                            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">
                                                Role-Based Module Access & Permissions
                                            </h3>
                                            {formData.role && (
                                                <span className="px-2.5 py-0.5 rounded text-[11px] font-bold uppercase bg-gray-800 text-white tracking-wider">
                                                    {formData.role}
                                                </span>
                                            )}
                                        </div>
                                        <div className="flex items-center gap-2">
                                            {activeModulesForRole.length > 0 && (
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setUserPermissionsState({});
                                                        showAlert(`Permissions reset to match Role Management defaults for "${formData.role}".`, 'info');
                                                    }}
                                                    className="px-2.5 py-1 text-xs font-semibold rounded border border-gray-300 bg-white hover:bg-gray-50 text-gray-700 transition flex items-center gap-1 shadow-2xs cursor-pointer"
                                                    title="Reset custom overrides to match Role Management exactly"
                                                >
                                                    <RefreshCw size={12} className="text-blue-600" />
                                                    Reset to Role Defaults
                                                </button>
                                            )}
                                            {activeModulesForRole.length > 0 && (
                                                <span className="text-[11px] font-bold text-gray-700 bg-white px-2.5 py-0.5 rounded border border-gray-300 shadow-2xs">
                                                    {activeModulesForRole.length} Permitted Module{activeModulesForRole.length !== 1 ? 's' : ''}
                                                </span>
                                            )}
                                        </div>
                                    </div>

                                    <div className="p-4">
                                        {!formData.role ? (
                                            <div className="py-8 text-center text-xs text-gray-500 font-medium">
                                                <ShieldCheck className="w-8 h-8 text-gray-300 mx-auto mb-2" />
                                                Please select a <span className="font-bold text-gray-700">System Role</span> above to view the modules and permissions configured for it.
                                            </div>
                                        ) : activeModulesForRole.length === 0 ? (
                                            <div className="py-8 text-center text-xs text-gray-500 font-medium">
                                                <AlertTriangle className="w-8 h-8 text-amber-500 mx-auto mb-2" />
                                                No active module permissions have been assigned to role <span className="font-bold text-gray-700">"{formData.role}"</span> in Role Management.
                                                <p className="text-[11px] text-gray-400 mt-1">
                                                    Go to <span className="font-semibold text-gray-600">Settings &gt; Role Management</span> to configure module access for this role.
                                                </p>
                                            </div>
                                        ) : (
                                            <div className="space-y-2.5">
                                                <div className="flex flex-wrap items-center justify-between text-xs text-gray-600 pb-1 gap-2">
                                                    <p className="text-[11px] text-gray-500 font-medium">
                                                        Only modules granted to <span className="font-bold text-gray-800">"{formData.role}"</span> in Role Management are displayed. You can customize action privileges for this user.
                                                    </p>
                                                </div>

                                                <div className="overflow-x-auto border border-gray-300 rounded-lg bg-white shadow-2xs">
                                                    <table className="w-full text-left border-collapse text-xs">
                                                        <thead className="bg-gray-100 border-b border-gray-300 text-gray-800 font-bold uppercase tracking-wider text-[11px]">
                                                            <tr>
                                                                <th className="py-2.5 px-3.5 border-r border-gray-300">Module Name</th>
                                                                <th className="py-2.5 px-3 border-r border-gray-300 text-center w-24">
                                                                    <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                                                                        <input
                                                                            type="checkbox"
                                                                            className="w-3.5 h-3.5 rounded border-gray-300 text-gray-800 focus:ring-0 cursor-pointer"
                                                                            checked={activeModulesForRole.length > 0 && activeModulesForRole.every(m => (userPermissionsState[m.module]?.can_view ?? m.can_view))}
                                                                            onChange={e => handleToggleColumn('can_view', e.target.checked)}
                                                                        />
                                                                        <span>View</span>
                                                                    </label>
                                                                </th>
                                                                <th className="py-2.5 px-3 border-r border-gray-300 text-center w-24">
                                                                    <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                                                                        <input
                                                                            type="checkbox"
                                                                            className="w-3.5 h-3.5 rounded border-gray-300 text-gray-800 focus:ring-0 cursor-pointer"
                                                                            checked={activeModulesForRole.length > 0 && activeModulesForRole.every(m => (userPermissionsState[m.module]?.can_create ?? m.can_create))}
                                                                            onChange={e => handleToggleColumn('can_create', e.target.checked)}
                                                                        />
                                                                        <span>Create</span>
                                                                    </label>
                                                                </th>
                                                                <th className="py-2.5 px-3 border-r border-gray-300 text-center w-24">
                                                                    <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                                                                        <input
                                                                            type="checkbox"
                                                                            className="w-3.5 h-3.5 rounded border-gray-300 text-gray-800 focus:ring-0 cursor-pointer"
                                                                            checked={activeModulesForRole.length > 0 && activeModulesForRole.every(m => (userPermissionsState[m.module]?.can_edit ?? m.can_edit))}
                                                                            onChange={e => handleToggleColumn('can_edit', e.target.checked)}
                                                                        />
                                                                        <span>Edit</span>
                                                                    </label>
                                                                </th>
                                                                <th className="py-2.5 px-3 text-center w-24">
                                                                    <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                                                                        <input
                                                                            type="checkbox"
                                                                            className="w-3.5 h-3.5 rounded border-gray-300 text-gray-800 focus:ring-0 cursor-pointer"
                                                                            checked={activeModulesForRole.length > 0 && activeModulesForRole.every(m => (userPermissionsState[m.module]?.can_delete ?? m.can_delete))}
                                                                            onChange={e => handleToggleColumn('can_delete', e.target.checked)}
                                                                        />
                                                                        <span>Delete</span>
                                                                    </label>
                                                                </th>
                                                            </tr>
                                                        </thead>
                                                        <tbody className="divide-y divide-gray-200">
                                                            {activeModulesForRole.map((item) => {
                                                                const currentPerm = userPermissionsState[item.module] ?? {
                                                                    can_view: item.can_view,
                                                                    can_create: item.can_create,
                                                                    can_edit: item.can_edit,
                                                                    can_delete: item.can_delete,
                                                                    permission_id: item.permId
                                                                };
                                                                const isRowAll = currentPerm.can_view && currentPerm.can_create && currentPerm.can_edit && currentPerm.can_delete;

                                                                return (
                                                                    <tr key={item.module} className="hover:bg-gray-50/80 transition-colors">
                                                                        <td className="py-2.5 px-3.5 border-r border-gray-300 font-semibold text-gray-900 flex items-center justify-between gap-2">
                                                                            <div className="flex items-center gap-2">
                                                                                <input
                                                                                    type="checkbox"
                                                                                    title="Toggle all permissions for this module"
                                                                                    className="w-3.5 h-3.5 rounded border-gray-300 text-gray-800 focus:ring-0 cursor-pointer"
                                                                                    checked={isRowAll}
                                                                                    onChange={e => handleToggleRow(item.module, e.target.checked)}
                                                                                />
                                                                                <span className="text-xs font-semibold">{item.moduleName}</span>
                                                                            </div>
                                                                            <span className="text-[10px] text-gray-400 font-mono tracking-tight hidden sm:inline">
                                                                                {item.module}
                                                                            </span>
                                                                        </td>
                                                                        <td className="py-2 px-3 border-r border-gray-300 text-center">
                                                                            <input
                                                                                type="checkbox"
                                                                                className="w-4 h-4 rounded border-gray-300 text-gray-800 focus:ring-0 cursor-pointer"
                                                                                checked={!!currentPerm.can_view}
                                                                                onChange={() => handleTogglePermission(item.module, 'can_view')}
                                                                            />
                                                                        </td>
                                                                        <td className="py-2 px-3 border-r border-gray-300 text-center">
                                                                            <input
                                                                                type="checkbox"
                                                                                className="w-4 h-4 rounded border-gray-300 text-gray-800 focus:ring-0 cursor-pointer"
                                                                                checked={!!currentPerm.can_create}
                                                                                onChange={() => handleTogglePermission(item.module, 'can_create')}
                                                                            />
                                                                        </td>
                                                                        <td className="py-2 px-3 border-r border-gray-300 text-center">
                                                                            <input
                                                                                type="checkbox"
                                                                                className="w-4 h-4 rounded border-gray-300 text-gray-800 focus:ring-0 cursor-pointer"
                                                                                checked={!!currentPerm.can_edit}
                                                                                onChange={() => handleTogglePermission(item.module, 'can_edit')}
                                                                            />
                                                                        </td>
                                                                        <td className="py-2 px-3 text-center">
                                                                            <input
                                                                                type="checkbox"
                                                                                className="w-4 h-4 rounded border-gray-300 text-gray-800 focus:ring-0 cursor-pointer"
                                                                                checked={!!currentPerm.can_delete}
                                                                                onChange={() => handleTogglePermission(item.module, 'can_delete')}
                                                                            />
                                                                        </td>
                                                                    </tr>
                                                                );
                                                            })}
                                                        </tbody>
                                                    </table>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>

                            {/* Buttons at bottom of form */}
                            <div className="flex justify-end gap-2.5 pt-4 border-t border-gray-200">
                                <button
                                    type="button"
                                    onClick={handleBackToList}
                                    className="px-4 py-2 rounded border border-gray-300 bg-white text-gray-700 text-xs sm:text-sm font-semibold hover:bg-gray-50 transition cursor-pointer"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={submitting}
                                    className="px-5 py-2 rounded bg-gray-800 hover:bg-gray-900 text-white text-xs sm:text-sm font-semibold shadow transition disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
                                >
                                    {isUpdatingUser ? <RefreshCw size={15} className={submitting ? "animate-spin" : ""} /> : <UserPlus size={15} />}
                                    {submitting
                                        ? (isUpdatingUser ? "Updating..." : "Saving...")
                                        : isUpdatingUser
                                            ? "Update User"
                                            : isBulkMode
                                                ? `Save ${selectedBulkEmployees.length} Users`
                                                : "Create User"}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            ) : (
                /* ========================================================
                    VIEW MODE: USER LIST (Table View)
                   ======================================================== */
                <div className="space-y-6">
                    {/* Top Title & Header Actions Bar */}
                    <div className="flex flex-wrap justify-between items-center gap-3">
                        <div>
                            <h1 className="text-xl sm:text-2xl font-extrabold text-gray-900 tracking-tight">User Management</h1>
                            <p className="text-xs text-gray-500 mt-0.5">Manage user credentials, system roles, device access, and password update requests.</p>
                        </div>
                        <div className="flex items-center gap-2 flex-wrap">
                            <span className="px-2.5 py-1 rounded text-xs font-bold uppercase tracking-wider bg-blue-100 text-blue-900 border border-blue-300">
                                {users.length} User{users.length !== 1 ? 's' : ''}
                            </span>
                            {(hasPermission('USERS', 'create') || hasPermission('USER', 'create')) && (
                                <button
                                    onClick={handleAddUserClick}
                                    className="primary-action px-3.5 py-1.5 bg-gray-800 hover:bg-gray-900 text-white text-xs sm:text-sm font-semibold rounded shadow transition-colors flex items-center gap-1.5"
                                >
                                    <Plus size={15} /> Add User
                                </button>
                            )}
                        </div>
                    </div>

                    {/* Filter & Search Toolbar Card */}
                    <div className="bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg">
                        <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                            <Search className="w-4 h-4 text-gray-800" />
                            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">Filter & Search Users</h3>
                        </div>
                        <div className="p-3.5 flex flex-wrap items-center gap-3">
                            {/* Search Input */}
                            <div className="relative flex-1 min-w-[220px]">
                                <input
                                    type="text"
                                    placeholder="Search by name, ID, dept, designation, phone or role..."
                                    className="w-full bg-white border border-gray-300 rounded pl-9 pr-3 py-1.5 text-sm focus:border-gray-500 outline-none transition-all shadow-sm"
                                    value={searchTerm}
                                    onChange={(e) => setSearchTerm(e.target.value)}
                                />
                                <div className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400">
                                    <Search className="w-4 h-4" />
                                </div>
                            </div>

                            {/* Account Status Filter Dropdown */}
                            <div className="relative min-w-[220px] w-full sm:w-auto">
                                <select
                                    className={`w-full appearance-none border rounded pl-3 pr-8 py-1.5 text-xs sm:text-sm font-bold focus:outline-none focus:ring-1 transition-all cursor-pointer ${selectedAccountStatus === 'deactivated'
                                            ? 'bg-red-50 border-red-300 text-red-900'
                                            : selectedAccountStatus === 'password_pending'
                                                ? 'bg-indigo-50 border-indigo-300 text-indigo-900'
                                                : 'bg-white border-gray-300 text-gray-800 hover:bg-gray-50'
                                        }`}
                                    value={selectedAccountStatus}
                                    onChange={(e) => setSelectedAccountStatus(e.target.value)}
                                >
                                    <option value="all">All Account Statuses</option>
                                    <option value="active">✓ Active / Approved</option>
                                    <option value="deactivated">❌ Deactivated Accounts</option>
                                    <option value="password_pending">
                                        🔑 Pending Password Update {pendingPasswordCount > 0 ? `(${pendingPasswordCount})` : ''}
                                    </option>
                                    <option value="password_rejected">❌ Password Request Declined</option>
                                </select>
                                <div className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none">
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                    </svg>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* User List Table Card */}
                    {loading ? (
                        <div className="bg-white rounded-lg shadow-sm border border-gray-300 p-12 text-center">
                            <div className="w-8 h-8 border-3 border-gray-200 border-t-gray-800 rounded-full animate-spin mx-auto mb-2"></div>
                            <p className="text-xs font-medium text-gray-600 animate-pulse">Loading users...</p>
                        </div>
                    ) : filteredUsers.length > 0 ? (
                        <div className="bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg">
                            <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center justify-between">
                                <div className="flex items-center gap-1.5">
                                    <Users className="w-4 h-4 text-gray-800" />
                                    <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">User List</h3>
                                </div>
                                <span className="text-xs text-gray-500 font-bold">
                                    Showing {filteredUsers.length} of {users.length}
                                </span>
                            </div>
                            <div className="hidden md:block overflow-x-auto">
                                <table className="w-full text-left border-collapse">
                                    <thead className="bg-gray-100 border-b border-gray-300">
                                        <tr>
                                            <th className="px-3.5 py-2.5 text-xs font-bold text-gray-800 uppercase tracking-wider border-r border-gray-300">Emp ID</th>
                                            <th className="px-3.5 py-2.5 text-xs font-bold text-gray-800 uppercase tracking-wider border-r border-gray-300">Name</th>
                                            <th className="px-3.5 py-2.5 text-xs font-bold text-gray-800 uppercase tracking-wider border-r border-gray-300">Department</th>
                                            <th className="px-3.5 py-2.5 text-xs font-bold text-gray-800 uppercase tracking-wider border-r border-gray-300">Designation</th>
                                            <th className="px-3.5 py-2.5 text-xs font-bold text-gray-800 uppercase tracking-wider border-r border-gray-300">Mobile Number</th>
                                            <th className="px-3.5 py-2.5 text-xs font-bold text-gray-800 uppercase tracking-wider border-r border-gray-300 text-center">System Role</th>
                                            <th className="px-3.5 py-2.5 text-xs font-bold text-gray-800 uppercase tracking-wider border-r border-gray-300 text-center">Device Access</th>
                                            <th className="px-3.5 py-2.5 text-xs font-bold text-gray-800 uppercase tracking-wider border-r border-gray-300 text-center">Status</th>
                                            <th className="px-3.5 py-2.5 text-xs font-bold text-gray-800 uppercase tracking-wider border-r border-gray-300 text-center whitespace-nowrap">Actions</th>
                                            <th className="px-3.5 py-2.5 text-xs font-bold text-gray-800 uppercase tracking-wider text-center whitespace-nowrap">Last Update</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-200">
                                        {filteredUsers.map((user, index) => {
                                            const devStr = user.device_access || '';
                                            const devList = devStr ? devStr.split(',').map((s: string) => s.trim().toUpperCase()).filter(Boolean) : [];
                                            const isPendingAccount = Boolean(user.is_pending);
                                            const isPendingPassword = Boolean(user.is_password_pending === 1);
                                            const isDeactivated = Boolean(user.is_deactivated || user.account_status === 'DEACTIVATED');
                                            const isPasswordRejected = Boolean(user.password_update_status === 'REJECTED');
                                            const lastUpdated = formatLastUpdated(user.last_updated_at || user.pr_updated_at || user.password_requested_at || user.pr_created_at);

                                            return (
                                                <tr key={`${user.pr_employee_id || user.pr_user_id}-${index}`} className="hover:bg-gray-50/50 transition-colors group">
                                                    <td className="px-3.5 py-2.5 border-r border-gray-300 text-sm font-bold text-gray-900">
                                                        {user.pr_employee_id || '-'}
                                                    </td>
                                                    <td className="px-3.5 py-2.5 border-r border-gray-300">
                                                        <div className="text-sm font-semibold text-gray-900">{user.full_name || '-'}</div>
                                                        <div className="text-[11px] text-gray-400 font-mono">@{user.pr_username || user.username || '-'}</div>
                                                    </td>
                                                    <td className="px-3.5 py-2.5 border-r border-gray-300 text-xs text-gray-900 font-medium">
                                                        {user.pr_department_name || '-'}
                                                        {user.pr_sub_department_name && (
                                                            <div className="text-[10px] text-gray-500 font-normal">{user.pr_sub_department_name}</div>
                                                        )}
                                                    </td>
                                                    <td className="px-3.5 py-2.5 border-r border-gray-300 text-xs text-gray-900 font-medium">
                                                        {user.pr_designation_name || '-'}
                                                    </td>
                                                    <td className="px-3.5 py-2.5 border-r border-gray-300 text-xs text-gray-900 font-semibold">
                                                        {user.pr_phone || '-'}
                                                    </td>
                                                    <td className="px-3.5 py-2.5 border-r border-gray-300 text-xs text-gray-900 font-semibold text-center">
                                                        <span className="px-2 py-0.5 rounded text-[11px] font-bold uppercase bg-gray-100 text-gray-800 border border-gray-200">
                                                            {user.pr_role || '-'}
                                                        </span>
                                                    </td>
                                                    {/* Device Access Column */}
                                                    <td className="px-3.5 py-2.5 border-r border-gray-300 text-xs text-gray-900 font-medium text-center">
                                                        {devList.length > 0 ? (
                                                            <span className="inline-flex items-center gap-1 font-bold text-gray-800 bg-gray-50 px-2 py-0.5 rounded border border-gray-200 text-[11px]">
                                                                {devList.includes('MOBILE') && <Smartphone size={11} className="text-blue-600" />}
                                                                {devList.includes('DESKTOP') && <Monitor size={11} className="text-gray-700" />}
                                                                <span>{devList.map((d: string) => d === 'MOBILE' ? 'Mobile' : 'Desktop').join(', ')}</span>
                                                            </span>
                                                        ) : (
                                                            <span className="text-gray-400 italic text-[11px]">Select device</span>
                                                        )}
                                                    </td>
                                                    {/* Status Column */}
                                                    <td className="px-3.5 py-2.5 border-r border-gray-300 text-center whitespace-nowrap">
                                                        {isPendingPassword ? (
                                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-indigo-50 text-indigo-800 border border-indigo-200 whitespace-nowrap">
                                                                🔑 Password Pending
                                                            </span>
                                                        ) : isDeactivated ? (
                                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-red-50 text-red-800 border border-red-200 whitespace-nowrap">
                                                                ❌ Deactivated
                                                            </span>
                                                        ) : isPasswordRejected ? (
                                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-rose-50 text-rose-800 border border-rose-200 whitespace-nowrap">
                                                                ❌ Password Declined
                                                            </span>
                                                        ) : user.is_active ? (
                                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-green-50 text-green-800 border border-green-200 whitespace-nowrap">
                                                                ✓ Active
                                                            </span>
                                                        ) : (
                                                            <span className="text-gray-400 text-xs">-</span>
                                                        )}
                                                    </td>
                                                    {/* Actions Column */}
                                                    <td className="px-3 py-2 border-r border-gray-300 text-center whitespace-nowrap">
                                                        <div className="flex flex-col justify-center items-center gap-1.5">
                                                            {/* Row 1: Pending Password Approval Actions */}
                                                            {(hasPermission('USERS', 'edit') || hasPermission('USER', 'edit')) && isPendingPassword && (
                                                                <div className="flex justify-center items-center gap-1.5 flex-nowrap whitespace-nowrap">
                                                                    {(hasPermission('USERS', 'edit') || hasPermission('USER', 'edit')) && isPendingPassword && (
                                                                        <>
                                                                            <button
                                                                                type="button"
                                                                                onClick={() => openConfirmModal('APPROVE_PASSWORD', user)}
                                                                                className="px-2 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded text-[11px] font-bold transition flex items-center gap-1 shadow-xs cursor-pointer whitespace-nowrap"
                                                                                title="Review & Approve Requested Password"
                                                                            >
                                                                                <Key size={12} /> Review Pwd
                                                                            </button>
                                                                            <button
                                                                                type="button"
                                                                                onClick={() => openConfirmModal('DECLINE_PASSWORD', user)}
                                                                                className="px-2 py-1 bg-red-100 hover:bg-red-200 text-red-700 rounded text-[11px] font-bold border border-red-200 transition flex items-center gap-1 cursor-pointer whitespace-nowrap"
                                                                                title="Decline Password Change Request"
                                                                            >
                                                                                <XCircle size={12} /> Decline Pwd
                                                                            </button>
                                                                        </>
                                                                    )}
                                                                </div>
                                                            )}

                                                            {/* Row 2: Edit and Delete Actions */}
                                                            {(hasPermission('USERS', 'edit') || hasPermission('USER', 'edit') || (currentUser && currentUser.userId === user.pr_user_id) || hasPermission('USERS', 'delete') || hasPermission('USER', 'delete')) && (
                                                                <div className="flex justify-center items-center gap-2 flex-nowrap whitespace-nowrap">
                                                                    {(hasPermission('USERS', 'edit') || hasPermission('USER', 'edit') || (currentUser && currentUser.userId === user.pr_user_id)) && (
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => handleEditUserClick(user)}
                                                                            className="p-1 rounded text-gray-600 hover:bg-gray-100 hover:text-gray-900 transition duration-200 cursor-pointer shrink-0"
                                                                            title="Edit User"
                                                                        >
                                                                            <Edit size={14} />
                                                                        </button>
                                                                    )}

                                                                    {(hasPermission('USERS', 'delete') || hasPermission('USER', 'delete')) && (
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => handleDeleteUser(user.pr_user_id || user.user_id || user.id || user.pr_employee_id)}
                                                                            className="p-1 rounded text-red-600 hover:bg-red-50 hover:text-red-700 transition duration-200 cursor-pointer shrink-0"
                                                                            title="Delete User"
                                                                        >
                                                                            <Trash2 size={14} />
                                                                        </button>
                                                                    )}
                                                                </div>
                                                            )}
                                                        </div>
                                                    </td>
                                                    {/* Last Update Column */}
                                                    <td className="px-3.5 py-2 text-center whitespace-nowrap">
                                                        {lastUpdated ? (
                                                            <div className="flex flex-col items-center leading-tight">
                                                                <span className="text-xs font-semibold text-gray-900">{lastUpdated.date}</span>
                                                                <span className="text-[11px] text-gray-500 font-medium">{lastUpdated.time}</span>
                                                            </div>
                                                        ) : (
                                                            <span className="text-gray-400 text-xs">-</span>
                                                        )}
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>

                            {/* Mobile Card Layout */}
                            <div className="block md:hidden divide-y divide-gray-200 bg-gray-50/50">
                                {filteredUsers.map((user, index) => {
                                    const devStr = user.device_access || '';
                                    const devList = devStr ? devStr.split(',').map((s: string) => s.trim().toUpperCase()).filter(Boolean) : [];
                                    const isPendingAccount = Boolean(user.is_pending);
                                    const isPendingPassword = Boolean(user.is_password_pending === 1);
                                    const isDeactivated = Boolean(user.is_deactivated || user.account_status === 'DEACTIVATED');
                                    const lastUpdated = formatLastUpdated(user.last_updated_at || user.pr_updated_at || user.password_requested_at || user.pr_created_at);

                                    return (
                                        <div key={`mob-${user.pr_employee_id || user.pr_user_id}-${index}`} className="p-4 bg-white space-y-2 border-b border-gray-200">
                                            <div className="flex justify-between items-start">
                                                <div>
                                                    <h4 className="font-bold text-gray-900 text-base">{user.full_name || 'Unnamed User'}</h4>
                                                    <p className="text-xs text-gray-500 font-medium">ID: {user.pr_employee_id || '-'}</p>
                                                </div>
                                                <div className="flex flex-col items-end gap-1">
                                                    <span className="px-2.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-blue-100 text-blue-800 border border-blue-200">
                                                        {user.pr_role || 'No Role'}
                                                    </span>
                                                    {isPendingPassword ? (
                                                        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-indigo-50 text-indigo-800 border border-indigo-200">
                                                            🔑 Password Pending
                                                        </span>
                                                    ) : isDeactivated ? (
                                                        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-red-50 text-red-800 border border-red-200">
                                                            ❌ Deactivated
                                                        </span>
                                                    ) : user.is_active ? (
                                                        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-green-50 text-green-800 border border-green-200">
                                                            ✓ Active
                                                        </span>
                                                    ) : null}
                                                </div>
                                            </div>
                                            <div className="grid grid-cols-2 gap-2 text-xs pt-1">
                                                <div>
                                                    <span className="text-gray-400 font-medium">Dept:</span> <span className="font-semibold text-gray-800">{user.pr_department_name || '-'}</span>
                                                </div>
                                                <div>
                                                    <span className="text-gray-400 font-medium">Desig:</span> <span className="font-semibold text-gray-800">{user.pr_designation_name || '-'}</span>
                                                </div>
                                                <div>
                                                    <span className="text-gray-400 font-medium">Phone:</span> <span className="font-semibold text-gray-800">{user.pr_phone || '-'}</span>
                                                </div>
                                                <div>
                                                    <span className="text-gray-400 font-medium">Devices:</span> <span className="font-semibold text-gray-800">{devList.length > 0 ? devList.map((d: string) => d === 'MOBILE' ? 'Mobile' : 'Desktop').join(', ') : 'Select device'}</span>
                                                </div>
                                            </div>
                                            {lastUpdated && (
                                                <div className="text-xs text-gray-600">
                                                    <span className="text-gray-400 font-medium">Last Update:</span>{' '}
                                                    <span className="font-semibold text-gray-800">{lastUpdated.date}, {lastUpdated.time}</span>
                                                </div>
                                            )}
                                            <div className="flex justify-end items-center gap-2 pt-2 border-t border-gray-100 flex-wrap">
                                                {(hasPermission('USERS', 'edit') || hasPermission('USER', 'edit')) && isPendingPassword && (
                                                    <>
                                                        <button
                                                            type="button"
                                                            onClick={() => openConfirmModal('APPROVE_PASSWORD', user)}
                                                            className="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded flex items-center gap-1 transition"
                                                        >
                                                            <Key size={12} /> Review Pwd
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => openConfirmModal('DECLINE_PASSWORD', user)}
                                                            className="px-2.5 py-1 bg-red-100 hover:bg-red-200 text-red-700 text-xs font-bold rounded flex items-center gap-1 transition"
                                                        >
                                                            <XCircle size={12} /> Decline Pwd
                                                        </button>
                                                    </>
                                                )}
                                                {(hasPermission('USERS', 'edit') || hasPermission('USER', 'edit') || (currentUser && currentUser.userId === user.pr_user_id)) && (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleEditUserClick(user)}
                                                        className="px-3 py-1 bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-bold rounded flex items-center gap-1 transition"
                                                    >
                                                        <Edit size={13} /> Edit
                                                    </button>
                                                )}
                                                {(hasPermission('USERS', 'delete') || hasPermission('USER', 'delete')) && (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleDeleteUser(user.pr_user_id || user.user_id || user.id || user.pr_employee_id)}
                                                        className="px-3 py-1 bg-red-50 hover:bg-red-100 text-red-600 text-xs font-bold rounded flex items-center gap-1 transition"
                                                    >
                                                        <Trash2 size={13} /> Delete
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    ) : (
                        <div className="bg-white rounded-lg shadow-sm border border-gray-300 p-8 text-center">
                            <div className="w-14 h-14 bg-gray-50 rounded-full flex items-center justify-center mx-auto mb-4 border border-gray-300">
                                <Users className="w-7 h-7 text-gray-400" />
                            </div>
                            <h3 className="text-base font-bold text-gray-800">No Users Found</h3>
                            <p className="text-xs text-gray-500 mt-1">Try adjusting your search or add a new user to the system.</p>
                        </div>
                    )}
                </div>
            )}

            {/* Approval Confirmation Pop-up Modal */}
            {confirmModal && confirmModal.isOpen && confirmModal.user && (
                <div
                    role="presentation"
                    className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
                    onClick={handleCancelModal}
                >
                    <div
                        role="dialog"
                        aria-modal="true"
                        className="bg-white rounded-2xl shadow-2xl max-w-xl w-full border border-gray-200 overflow-hidden my-6 transform transition-all animate-in zoom-in-95 duration-150"
                        onClick={(e) => e.stopPropagation()}
                    >
                        {/* Modal Header */}
                        <div className={`px-6 py-4 flex items-center justify-between text-white ${confirmModal.type === 'APPROVE_ACCOUNT'
                                ? 'bg-gradient-to-r from-emerald-600 to-green-600'
                                : confirmModal.type === 'APPROVE_PASSWORD'
                                    ? 'bg-gradient-to-r from-indigo-600 to-purple-600'
                                    : 'bg-gradient-to-r from-rose-600 to-red-600'
                            }`}>
                            <div className="flex items-center gap-3">
                                <div className="w-10 h-10 rounded-xl bg-white/20 backdrop-blur-sm flex items-center justify-center text-xl shadow-inner">
                                    {confirmModal.type === 'APPROVE_ACCOUNT' ? '🛡️' : confirmModal.type === 'APPROVE_PASSWORD' ? '🔑' : '⚠️'}
                                </div>
                                <div>
                                    <h3 className="font-extrabold text-base tracking-wide">
                                        {confirmModal.type === 'APPROVE_ACCOUNT' && 'Review & Confirm Account Approval'}
                                        {confirmModal.type === 'DECLINE_ACCOUNT' && 'Confirm Account Decline / Deactivate'}
                                        {confirmModal.type === 'APPROVE_PASSWORD' && 'Review & Confirm Password Update'}
                                        {confirmModal.type === 'DECLINE_PASSWORD' && 'Confirm Password Request Decline'}
                                    </h3>
                                    <p className="text-white/80 text-xs font-medium mt-0.5">
                                        {confirmModal.type.startsWith('APPROVE')
                                            ? 'Please verify employee credentials before confirming'
                                            : 'Please verify employee details before proceeding'}
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={handleCancelModal}
                                className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white/90 hover:text-white transition-colors cursor-pointer text-sm font-bold"
                                title="Close without changes"
                            >
                                ✕
                            </button>
                        </div>

                        {/* Modal Body */}
                        <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
                            {/* Employee Summary Card */}
                            <div className="p-4 rounded-xl bg-gray-50 border border-gray-200 flex items-start gap-3">
                                <div className="w-12 h-12 rounded-xl bg-blue-600 text-white font-extrabold flex items-center justify-center text-sm shadow-md shrink-0">
                                    {String(confirmModal.user.full_name || '??').split(' ').map((n: any) => n[0] || '').join('').toUpperCase().substring(0, 2)}
                                </div>
                                <div className="flex-1 min-w-0">
                                    <div className="flex items-center gap-2 flex-wrap">
                                        <h4 className="font-black text-gray-900 text-base">
                                            {confirmModal.user.full_name}
                                        </h4>
                                        <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-md bg-blue-100 text-blue-800 border border-blue-200">
                                            ID: {confirmModal.user.pr_employee_id}
                                        </span>
                                    </div>

                                    <div className="grid grid-cols-2 gap-x-4 gap-y-1 mt-2 text-xs text-gray-600">
                                        <div>
                                            <span className="text-gray-400 font-bold uppercase text-[10px] block">Department</span>
                                            <span className="font-semibold text-gray-800">{confirmModal.user.pr_department_name || confirmModal.user.department_name || 'None'}</span>
                                        </div>
                                        <div>
                                            <span className="text-gray-400 font-bold uppercase text-[10px] block">Designation</span>
                                            <span className="font-semibold text-gray-800">{confirmModal.user.pr_designation_name || confirmModal.user.designation_name || 'None'}</span>
                                        </div>
                                        <div className="mt-1">
                                            <span className="text-gray-400 font-bold uppercase text-[10px] block">Username</span>
                                            <span className="font-semibold text-blue-700">@{confirmModal.user.pr_username || confirmModal.user.username}</span>
                                        </div>
                                        <div className="mt-1">
                                            <span className="text-gray-400 font-bold uppercase text-[10px] block">Device Access</span>
                                            <span className="font-semibold text-gray-800">{confirmModal.user.device_access || 'Mobile, Desktop'}</span>
                                        </div>
                                    </div>

                                    <div className="flex items-center gap-4 mt-2.5 pt-2 border-t border-gray-200/60 text-xs text-gray-500 font-medium">
                                        <span>📱 {confirmModal.user.pr_phone || 'No phone'}</span>
                                    </div>
                                </div>
                            </div>

                            {/* Password Section for Account Approval */}
                            {(confirmModal.type === 'APPROVE_ACCOUNT' || confirmModal.type === 'DECLINE_ACCOUNT') && (
                                <ConfirmPasswordBox
                                    label="Submitted Registration Password"
                                    icon="🔑"
                                    password={confirmModal.user.plain_password || confirmModal.user.pr_plain_password}
                                    isVisible={modalShowPassword}
                                    onToggleVisibility={() => setModalShowPassword((prev) => !prev)}
                                    onCopy={handleModalCopyPassword}
                                    isCopied={modalCopiedPassword}
                                    variant="amber"
                                    toggleAriaLabel={{ show: "Show password", hide: "Hide password" }}
                                />
                            )}

                            {/* Password Section for Password Update */}
                            {(confirmModal.type === 'APPROVE_PASSWORD' || confirmModal.type === 'DECLINE_PASSWORD') && (
                                <div className="space-y-3">
                                    <ConfirmPasswordBox
                                        label="Requested New Password"
                                        icon="🔑"
                                        password={confirmModal.user.pending_password || confirmModal.user.pr_pending_plain_password}
                                        isVisible={modalShowPassword}
                                        onToggleVisibility={() => setModalShowPassword((prev) => !prev)}
                                        variant="indigo"
                                        toggleAriaLabel={{ show: "Show password", hide: "Hide password" }}
                                    />

                                    {/* Current Active Password Comparison */}
                                    <ConfirmPasswordBox
                                        label="Current Password in Database"
                                        password={confirmModal.user.plain_password || confirmModal.user.pr_plain_password}
                                        isVisible={modalShowCurrentPassword}
                                        onToggleVisibility={() => setModalShowCurrentPassword((prev) => !prev)}
                                        variant="gray"
                                        toggleAriaLabel={{ show: "Show current password", hide: "Hide current password" }}
                                    />
                                </div>
                            )}

                            {/* Safe Guarantee Note */}
                            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 flex items-start gap-2">
                                <span className="text-sm">💡</span>
                                <div>
                                    <span className="font-bold">Cancel Safe Guarantee:</span> Clicking <strong className="text-gray-900">Cancel</strong> will close this dialog immediately with zero changes. The request will remain pending approval.
                                </div>
                            </div>
                        </div>

                        {/* Modal Footer */}
                        <div className="p-4 bg-gray-50 border-t border-gray-200 flex items-center justify-between gap-3">
                            <button
                                type="button"
                                onClick={handleCancelModal}
                                disabled={submitting}
                                className="px-4 py-2 bg-white hover:bg-gray-100 text-gray-700 font-bold rounded-lg border border-gray-300 text-xs uppercase tracking-wider transition-all shadow-xs cursor-pointer disabled:opacity-50"
                            >
                                Cancel
                            </button>

                            <button
                                type="button"
                                onClick={handleConfirmModalAction}
                                disabled={submitting}
                                className={`px-5 py-2 text-white font-extrabold rounded-lg text-xs uppercase tracking-wider shadow-md transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50 ${confirmModal.type === 'APPROVE_ACCOUNT'
                                        ? 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-200'
                                        : confirmModal.type === 'APPROVE_PASSWORD'
                                            ? 'bg-indigo-600 hover:bg-indigo-700 shadow-indigo-200'
                                            : 'bg-red-600 hover:bg-red-700 shadow-red-200'
                                    }`}
                            >
                                {submitting ? "Processing..." : (
                                    confirmModal.type === 'APPROVE_ACCOUNT' ? 'Confirm & Approve' :
                                        confirmModal.type === 'DECLINE_ACCOUNT' ? 'Confirm Decline' :
                                            confirmModal.type === 'APPROVE_PASSWORD' ? 'Confirm & Approve' :
                                                'Confirm Decline'
                                )}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <InputFocusFix />
        </div>
    );
}
