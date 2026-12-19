'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { useModal } from '@/components/ModalProvider';
import { matchesEmployeeFilter, getEmployeeDisplayName } from '@/lib/utils/employeeFilter';
import { AutoSundayCompanyLike, isAutoSundayWeekOffForDate } from '@/lib/holiday-utils';
import { 
    Calendar, 
    CheckCircle2, 
    XCircle, 
    AlertTriangle, 
    Briefcase, 
    Layers,
    Search,
    ShieldAlert,
    Plus
} from 'lucide-react';

interface LeaveEntitlementItem {
    pr_leave_type_id: number;
    pr_leave_code: string;
    pr_leave_name: string;
    pr_is_paid: number;
    pr_year: number;
    pr_total_allocated: number;
    pr_used: number;
    pr_balance: number;
}

interface LeaveRequest {
    pr_leave_request_id: number;
    pr_employee_id: number;
    pr_first_name: string;
    pr_middle_name?: string;
    pr_last_name: string;
    pr_employee_code: string;
    pr_leave_name: string | null;
    pr_leave_type_id: number | null;
    pr_leave_code?: string | null;
    pr_is_paid?: number | null;
    pr_from_date: string;
    pr_to_date: string;
    pr_total_days: number;
    pr_status: string;
    pr_leave_duration?: string;
    pr_reason?: string;
    pr_rejection_reason?: string;
    pr_created_by?: string;
    pr_created_at?: string;
    pr_approved_by?: string;
    pr_approver_role?: string;
    pr_approved_at?: string;
    pr_department_id?: number;
    pr_department_name?: string;
    pr_subcategory_id?: number;
    pr_subcategory_name?: string;
    pr_designation_id?: number;
    pr_designation_name?: string;
    pr_total_allocated?: number;
    pr_used?: number;
    pr_balance?: number;
    pr_balance_before?: number;
    pr_used_before?: number;
    pr_balance_after?: number;
    pr_used_after?: number;
    all_entitlements?: LeaveEntitlementItem[];
}

const formatDate = (dateStr: string | undefined | null) => {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getDate().toString().padStart(2, '0')}-${(d.getMonth() + 1).toString().padStart(2, '0')}-${d.getFullYear()}`;
};

const formatDateTime = (dateStr: string | undefined | null) => {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getDate().toString().padStart(2, '0')}-${(d.getMonth() + 1).toString().padStart(2, '0')}-${d.getFullYear()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
};

export default function LeaveRequestPage() {
    const { user, hasPermission } = usePermissions();
    const { showAlert, showConfirm } = useModal();
    const [leaveRequests, setLeaveRequests] = useState<LeaveRequest[]>([]);
    const [loading, setLoading] = useState(true);

    const [searchTerm, setSearchTerm] = useState('');
    const [statusFilter, setStatusFilter] = useState('');
    const [payFilter, setPayFilter] = useState('');
    const [departmentFilter, setDepartmentFilter] = useState('');
    const [designationFilter, setDesignationFilter] = useState('');
    const [fromDateFilter, setFromDateFilter] = useState('');
    const [toDateFilter, setToDateFilter] = useState('');

    // Modal States for Approval & Rejection & All Balances Drawer
    const [approvalModalLeave, setApprovalModalLeave] = useState<LeaveRequest | null>(null);
    const [splitRows, setSplitRows] = useState<Array<{ key: string; pr_leave_type_id: string; days: string }>>([]);
    const [rejectionModalLeave, setRejectionModalLeave] = useState<LeaveRequest | null>(null);
    const [rejectionReasonText, setRejectionReasonText] = useState('');
    const [viewingEntitlementsEmp, setViewingEntitlementsEmp] = useState<LeaveRequest | null>(null);
    const [actionLoading, setActionLoading] = useState(false);

    // Edit Leave Request Modal States (matching Mobile rules)
    const [editModalLeave, setEditModalLeave] = useState<LeaveRequest | null>(null);
    const [editFromDate, setEditFromDate] = useState('');
    const [editToDate, setEditToDate] = useState('');
    const [editDuration, setEditDuration] = useState<'Full Day' | 'Half Day (Forenoon)' | 'Half Day (Afternoon)'>('Full Day');
    const [editSaving, setEditSaving] = useState(false);

    // Record Leave for Employee Modal States (Manager/Admin Entry)
    const [isRecordModalOpen, setIsRecordModalOpen] = useState(false);
    const [recordEmployeeId, setRecordEmployeeId] = useState('');
    const [recordLeavePayType, setRecordLeavePayType] = useState<'PAID' | 'UNPAID'>('PAID');
    const [recordLeaveType, setRecordLeaveType] = useState('Casual Leave (CL)');
    const [recordCustomTypeList, setRecordCustomTypeList] = useState<string[]>([]);
    const [recordShowCustomInput, setRecordShowCustomInput] = useState(false);
    const [recordCustomInputText, setRecordCustomInputText] = useState('');
    const getTodayStr = () => {
        const d = new Date();
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    };

    const [recordFromDate, setRecordFromDate] = useState(() => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    });
    const [recordToDate, setRecordToDate] = useState(() => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    });

    const handleRecordFromDateChange = (val: string) => {
        setRecordFromDate(val);
        // Automatically ensure To Date is never earlier than the selected From Date
        if (!recordToDate || (val && recordToDate && /^\d{4}-\d{2}-\d{2}$/.test(val) && recordToDate < val)) {
            setRecordToDate(val);
        }
    };

    const handleRecordToDateChange = (val: string) => {
        setRecordToDate(val);
    };
    const [recordDuration, setRecordDuration] = useState('Full Day');
    const [recordReason, setRecordReason] = useState('');
    const [recordSubmitting, setRecordSubmitting] = useState(false);
    const [employeesList, setEmployeesList] = useState<any[]>([]);
    const [leaveTypesList, setLeaveTypesList] = useState<any[]>([]);
    const [holidaysList, setHolidaysList] = useState<any[]>([]);
    const [autoSundayByCompany, setAutoSundayByCompany] = useState<Record<string, AutoSundayCompanyLike>>({});
    const [recordEmpSearch, setRecordEmpSearch] = useState('');
    const [recordEmpEntitlements, setRecordEmpEntitlements] = useState<any[]>([]);

    useEffect(() => {
        try {
            const saved = localStorage.getItem('payplus_custom_leave_types');
            if (saved) {
                const parsed = JSON.parse(saved);
                if (Array.isArray(parsed)) setRecordCustomTypeList(parsed);
            }
        } catch { }
    }, []);

    // Load entitlements for currently selected employee in Record Modal
    useEffect(() => {
        if (!recordEmployeeId) return;
        const currentYear = new Date().getFullYear();
        authenticatedFetch(`/api/leave-entitlements?employeeId=${recordEmployeeId}&year=${currentYear}`)
            .then(res => res.json())
            .then(data => {
                const ents = Array.isArray(data) ? data : data?.data || [];
                setRecordEmpEntitlements(ents);
            })
            .catch(() => setRecordEmpEntitlements([]));
    }, [recordEmployeeId]);

    useEffect(() => {
        void loadEmployeesAndTypes();
    }, []);

    const loadEmployeesAndTypes = async () => {
        try {
            const [empRes, ltRes, holRes, compRes] = await Promise.all([
                authenticatedFetch('/api/employee'),
                authenticatedFetch('/api/leave-type'),
                authenticatedFetch('/api/holiday'),
                authenticatedFetch('/api/company')
            ]);
            if (empRes.ok) {
                const empData = await empRes.json();
                const emps = Array.isArray(empData) ? empData : empData.data || [];
                setEmployeesList(emps);
                if (emps.length > 0 && !recordEmployeeId) {
                    setRecordEmployeeId(String(emps[0].id || emps[0].pr_employee_id));
                }
            }
            if (ltRes.ok) {
                const ltData = await ltRes.json();
                const lts = Array.isArray(ltData) ? ltData : ltData.data || [];
                setLeaveTypesList(lts);
            }
            if (holRes?.ok) {
                const holData = await holRes.json();
                const hols = Array.isArray(holData) ? holData : holData.data || [];
                setHolidaysList(hols);
            }
            if (compRes?.ok) {
                const compData = await compRes.json();
                const comps = Array.isArray(compData) ? compData : compData.data || [];
                const map: Record<string, AutoSundayCompanyLike> = {};
                comps.forEach((c: any) => {
                    if (c?.pr_company_id != null) {
                        map[String(c.pr_company_id)] = {
                            pr_auto_sunday_week_off: c.pr_auto_sunday_week_off,
                            pr_auto_sunday_week_off_until: c.pr_auto_sunday_week_off_until || null,
                            pr_auto_sunday_week_off_history: c.pr_auto_sunday_week_off_history ?? null,
                        };
                    }
                });
                setAutoSundayByCompany(map);
            }
        } catch (e) {
            console.error('Failed to load employees/leave types/holidays', e);
        }
    };

    // Helper: Detect if a date is a Predefined Week-off or Holiday
    const getPredefinedDateInfo = (dateStr: string) => {
        if (!dateStr) return null;
        const d = new Date(dateStr + 'T00:00:00');
        if (Number.isNaN(d.getTime())) return null;

        const selectedEmp = employeesList.find((e: any) => String(e.id || e.pr_employee_id) === String(recordEmployeeId));
        const compId = selectedEmp?.pr_company_id != null ? String(selectedEmp.pr_company_id) : '';
        const autoSundayCfg = compId ? autoSundayByCompany[compId] : null;

        if (d.getDay() === 0 && isAutoSundayWeekOffForDate(autoSundayCfg, dateStr)) {
            return {
                type: 'WEEK_OFF' as const,
                title: 'Predefined Week-off',
                label: 'Predefined Week-off (Sunday)',
                desc: 'Sunday is a predefined Weekly Off'
            };
        }

        const matched = holidaysList.find((h: any) => {
            const hDate = (h.pr_holiday_date || '').substring(0, 10);
            return hDate === dateStr;
        });

        if (matched) {
            return {
                type: 'HOLIDAY' as const,
                title: 'Predefined Holiday',
                label: `Predefined Holiday: "${matched.pr_holiday_name}"`,
                desc: `This date is already predefined as a Company Holiday ("${matched.pr_holiday_name}") by Admin/Management`
            };
        }

        return null;
    };

    // Helper matching My Leave page: Check if a leave entitlement's limit is completed or exceeded
    const isEntitlementExceededOrCompleted = (ent: any): boolean => {
        if (!ent) return true;
        const totalAllocated = Number(ent.pr_total_allocated || 0);
        const used = Number(ent.pr_used || 0);
        const balance = Number(
            ent.pr_balance !== undefined && ent.pr_balance !== null
                ? ent.pr_balance
                : (totalAllocated - used)
        );
        const companyMaxPerYear = Number(ent.pr_max_per_year || 0);

        // 1. MUST have an allocated limit (> 0)
        if (totalAllocated <= 0) return true;

        // 2. If balance <= 0, leave limit is exhausted / exceeded
        if (balance <= 0) return true;

        // 3. If used >= totalAllocated
        if (used >= totalAllocated) return true;

        // 4. If companyMaxPerYear > 0 and used >= companyMaxPerYear
        if (companyMaxPerYear > 0 && used >= companyMaxPerYear) return true;

        return false;
    };

    const allRecordLeaveOptions = useMemo(() => {
        const eligibleNames: string[] = [];
        const seen = new Set<string>();

        if (recordEmployeeId && recordEmpEntitlements && recordEmpEntitlements.length > 0) {
            // Whatever the leave types are created to the employee that only need to show
            // If the limit has exceeded need to remove that from the leave types (same as in My Leave page)
            recordEmpEntitlements.forEach(e => {
                const name = (e.pr_leave_name || '').trim();
                if (name && !seen.has(name.toLowerCase())) {
                    seen.add(name.toLowerCase());
                    if (!isEntitlementExceededOrCompleted(e)) {
                        eligibleNames.push(name);
                    }
                }
            });
        } else if (!recordEmployeeId) {
            const activeTypes = leaveTypesList.filter(lt => (lt.pr_is_active === 1 || lt.pr_is_active === '1' || lt.pr_is_active === true));
            activeTypes.forEach(lt => {
                const name = (lt.pr_leave_name || '').trim();
                if (name && !seen.has(name.toLowerCase())) {
                    seen.add(name.toLowerCase());
                    eligibleNames.push(name);
                }
            });
        }

        // Preserve any custom leave categories already added
        const customNames = recordCustomTypeList.filter(ct => !seen.has(ct.toLowerCase()));
        return [...eligibleNames, ...customNames];
    }, [leaveTypesList, recordEmpEntitlements, recordEmployeeId, recordCustomTypeList]);

    // Handle auto-switching to Add Custom Leave when current paid leave is exceeded
    // "if the custom is exist don't make any chnages on that"
    useEffect(() => {
        if (!recordEmployeeId) return;

        // Check if custom leave already exists or is in use
        const isCustomExisting =
            recordCustomTypeList.includes(recordLeaveType) ||
            recordLeaveType === '__ADD_CUSTOM__' ||
            recordShowCustomInput ||
            recordCustomInputText.trim().length > 0;

        if (isCustomExisting) {
            // "if the custom is exist don't make any chnages on that" -> preserve it without changes!
            return;
        }

        // Check if current selection is an exceeded paid leave
        const currentIsExceeded = recordEmpEntitlements.some(e => {
            const matches = (e.pr_leave_name || '').trim().toLowerCase() === (recordLeaveType || '').trim().toLowerCase();
            return matches && isEntitlementExceededOrCompleted(e);
        });

        if (currentIsExceeded || (allRecordLeaveOptions.length > 0 && !allRecordLeaveOptions.includes(recordLeaveType)) || allRecordLeaveOptions.length === 0) {
            if (allRecordLeaveOptions.length > 0) {
                setRecordLeaveType(allRecordLeaveOptions[0]);
                setRecordShowCustomInput(false);
            } else if (recordCustomTypeList.length > 0) {
                setRecordLeaveType(recordCustomTypeList[0]);
                setRecordShowCustomInput(false);
            } else {
                setRecordLeaveType('__ADD_CUSTOM__');
                setRecordShowCustomInput(true);
            }
        }
    }, [recordEmpEntitlements, recordEmployeeId, recordLeaveType, allRecordLeaveOptions, recordCustomTypeList, recordShowCustomInput, recordCustomInputText]);

    const handleAddRecordCustomType = () => {
        const trimmed = recordCustomInputText.trim();
        if (!trimmed) return;
        if (!recordCustomTypeList.includes(trimmed)) {
            const updated = [...recordCustomTypeList, trimmed];
            setRecordCustomTypeList(updated);
            try {
                localStorage.setItem('payplus_custom_leave_types', JSON.stringify(updated));
            } catch { }
        }
        setRecordLeaveType(trimmed);
        setRecordCustomInputText('');
        setRecordShowCustomInput(false);
    };

    const recordTotalDays = useMemo(() => {
        if (!recordFromDate || !recordToDate) return 1;
        const d1 = new Date(recordFromDate);
        const d2 = new Date(recordToDate);
        if (Number.isNaN(d1.getTime()) || Number.isNaN(d2.getTime()) || d2 < d1) return 1;
        if (recordDuration === 'First Half' || recordDuration === 'Second Half') return 0.5;
        const diffMs = d2.getTime() - d1.getTime();
        return Math.floor(diffMs / (1000 * 60 * 60 * 24)) + 1;
    }, [recordFromDate, recordToDate, recordDuration]);

    const handleRecordSubmit = async (status: 'APPROVED' | 'PENDING') => {
        if (!recordEmployeeId) {
            await showAlert('Please select an employee.', 'alert');
            return;
        }
        if (!recordFromDate || !recordToDate) {
            await showAlert('Please select valid From and To dates.', 'alert');
            return;
        }
        if (recordToDate < recordFromDate) {
            await showAlert('To Date cannot be earlier than From Date.', 'alert');
            return;
        }

        // 🛡️ Predefined Week-off & Holiday Validation: Block submission on Week-offs or Holidays!
        if (recordFromDate === recordToDate) {
            const singlePre = getPredefinedDateInfo(recordFromDate);
            if (singlePre) {
                await showAlert(
                    `Cannot apply leave: The selected date (${recordFromDate}) is a ${singlePre.label}. Leave cannot be applied on a Week-off or Holiday.`,
                    'alert'
                );
                return;
            }
        } else {
            const startPre = getPredefinedDateInfo(recordFromDate);
            if (startPre) {
                await showAlert(
                    `Cannot apply leave: Start date (${recordFromDate}) is a ${startPre.label}. Leave cannot start on a non-working day. Please choose your next working day.`,
                    'alert'
                );
                return;
            }

            const endPre = getPredefinedDateInfo(recordToDate);
            if (endPre) {
                await showAlert(
                    `Cannot apply leave: End date (${recordToDate}) is a ${endPre.label}. Leave cannot end on a non-working day. Please choose your previous working day.`,
                    'alert'
                );
                return;
            }

            let cur = new Date(recordFromDate + 'T00:00:00');
            const end = new Date(recordToDate + 'T00:00:00');
            let allNonWorking = true;
            const nonWorkingDetails: string[] = [];
            while (cur <= end) {
                const y = cur.getFullYear();
                const m = String(cur.getMonth() + 1).padStart(2, '0');
                const day = String(cur.getDate()).padStart(2, '0');
                const dStr = `${y}-${m}-${day}`;
                const pre = getPredefinedDateInfo(dStr);
                if (!pre) {
                    allNonWorking = false;
                    break;
                } else {
                    nonWorkingDetails.push(`${dStr}: ${pre.label}`);
                }
                cur.setDate(cur.getDate() + 1);
            }
            if (allNonWorking) {
                await showAlert(
                    `Cannot apply leave: All selected dates (${recordFromDate} to ${recordToDate}) fall on predefined Week-offs or Holidays:\n${nonWorkingDetails.join('\n')}\n\nLeave cannot be applied.`,
                    'alert'
                );
                return;
            }
        }

        setRecordSubmitting(true);
        try {
            const effectiveLeaveType = (recordShowCustomInput && recordCustomInputText.trim())
                ? recordCustomInputText.trim()
                : (recordLeaveType === '__ADD_CUSTOM__' ? (recordCustomTypeList[0] || 'Custom Leave') : recordLeaveType);

            const matchingLt = leaveTypesList.find(
                lt => (lt.pr_leave_name || '').toLowerCase() === effectiveLeaveType.toLowerCase() ||
                      (lt.pr_leave_code || '').toLowerCase() === effectiveLeaveType.toLowerCase()
            );
            const leaveTypeId = matchingLt?.pr_leave_type_id || leaveTypesList[0]?.pr_leave_type_id || 1;

            const selectedEmp = employeesList.find(e => String(e.id || e.pr_employee_id) === String(recordEmployeeId));
            const empName = selectedEmp ? getEmployeeDisplayName(selectedEmp) : null;

            const payPrefix = recordLeavePayType === 'UNPAID' ? '[UNPAID]' : '[PAID]';
            const isCustom = recordShowCustomInput || recordCustomTypeList.includes(effectiveLeaveType) || recordLeaveType === '__ADD_CUSTOM__';
            const composedReason = `${payPrefix} [${effectiveLeaveType}${isCustom ? ' (Custom)' : ''}] ${recordReason ? recordReason.trim() : 'Applied by Manager/Admin'}`;

            const payload = {
                pr_employee_id: recordEmployeeId,
                pr_employee_name: empName,
                pr_leave_type_id: leaveTypeId,
                pr_from_date: recordFromDate,
                pr_to_date: recordToDate,
                pr_total_days: recordTotalDays,
                pr_leave_duration: recordDuration,
                pr_status: status,
                pr_reason: composedReason,
                pr_created_by: user?.username ? user.username.toUpperCase() : 'MANAGER'
            };

            const res = await authenticatedFetch('/api/leave-request', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });

            const data = await res.json();
            if (res.ok && data.success) {
                await showAlert(`Leave request recorded successfully (${status}).`, 'success');
                setIsRecordModalOpen(false);
                setRecordReason('');
                void fetchLeaves();
                if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('refresh-pending-requests'));
                }
            } else {
                await showAlert(`Failed to record leave: ${data.message || 'Server error'}`, 'error');
            }
        } catch (err: any) {
            await showAlert(`Error recording leave: ${err.message}`, 'error');
        } finally {
            setRecordSubmitting(false);
        }
    };

    const userRole = (user?.role || '').toUpperCase();
    const canApproveRejectLeave = hasPermission('LEAVE_REQUEST', 'edit') || hasPermission('LEAVE_APPLY', 'edit');
    const canDeleteLeave = hasPermission('LEAVE_REQUEST', 'delete') || hasPermission('LEAVE_APPLY', 'delete');
    const isManagerOrAdmin = canApproveRejectLeave;
    const isOwnerOrAdmin = ['OWNER', 'ADMIN', 'MASTER', 'SUPERADMIN'].includes(userRole);

    // Extract unique departments from the data for the filter dropdown
    const departmentList = useMemo(() => {
        const deptMap = new Map<string, string>();
        leaveRequests.forEach(l => {
            if (l.pr_department_id && l.pr_department_name) {
                deptMap.set(String(l.pr_department_id), l.pr_department_name);
            }
        });
        return Array.from(deptMap.entries()).map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
    }, [leaveRequests]);

    const designationList = useMemo(() => {
        const desigMap = new Map<string, string>();
        leaveRequests.forEach(l => {
            if (l.pr_designation_id && l.pr_designation_name) {
                desigMap.set(String(l.pr_designation_id), l.pr_designation_name);
            }
        });
        return Array.from(desigMap.entries()).map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
    }, [leaveRequests]);

    const filteredLeaves = useMemo(() => {
        return leaveRequests.filter(leave => {
            const matchesSearch = !searchTerm ||
                matchesEmployeeFilter(leave, searchTerm) ||
                String(leave.pr_leave_name || '').toLowerCase().includes(searchTerm.toLowerCase().trim());
            const matchesStatus = !statusFilter || leave.pr_status === statusFilter;
            const matchesPay = !payFilter || (payFilter === 'PAID' ? leave.pr_is_paid === 1 : leave.pr_is_paid === 0);
            const matchesDept = !departmentFilter || String(leave.pr_department_id) === departmentFilter;
            const matchesDesignation = !designationFilter || String(leave.pr_designation_id) === designationFilter;
            const matchesFrom = !fromDateFilter || new Date(leave.pr_from_date) >= new Date(fromDateFilter);
            const matchesTo = !toDateFilter || new Date(leave.pr_from_date) <= new Date(toDateFilter);
            return matchesSearch && matchesStatus && matchesPay && matchesDept && matchesDesignation && matchesFrom && matchesTo;
        });
    }, [leaveRequests, searchTerm, statusFilter, payFilter, departmentFilter, designationFilter, fromDateFilter, toDateFilter]);

    useEffect(() => {
        const syncStatusFromUrl = () => {
            if (typeof window !== 'undefined') {
                const params = new URLSearchParams(window.location.search);
                const status = params.get('status');
                if (status) {
                    setStatusFilter(status.toUpperCase());
                }
            }
        };
        const handleStatusFilter = (e: Event) => {
            const detail = (e as CustomEvent<string>).detail;
            if (detail) {
                setStatusFilter(detail.toUpperCase());
            }
        };
        syncStatusFromUrl();
        window.addEventListener('popstate', syncStatusFromUrl);
        window.addEventListener('leave-status-filter', handleStatusFilter);
        return () => {
            window.removeEventListener('popstate', syncStatusFromUrl);
            window.removeEventListener('leave-status-filter', handleStatusFilter);
        };
    }, []);

    useEffect(() => {
        if (user) {
            void fetchLeaves();
        }
    }, [user]);

    const fetchLeaves = async () => {
        setLoading(true);
        try {
            const res = await authenticatedFetch('/api/leave-request');
            const data = await res.json();
            if (res.ok && data.success) {
                setLeaveRequests(data.data || []);
            } else {
                console.error('Failed to fetch leaves:', data.message);
            }
        } catch (error) {
            console.error('Error fetching leaves:', error);
        } finally {
            setLoading(false);
        }
    };

    const openEditLeaveModal = (leave: LeaveRequest) => {
        const fDate = String(leave.pr_from_date || '').split('T')[0];
        const tDate = String(leave.pr_to_date || fDate).split('T')[0];
        const durRaw = String(leave.pr_leave_duration || '').toLowerCase();
        let dur: 'Full Day' | 'Half Day (Forenoon)' | 'Half Day (Afternoon)' = 'Full Day';
        if (durRaw.includes('afternoon') || durRaw.includes('second') || durRaw.includes('2nd')) {
            dur = 'Half Day (Afternoon)';
        } else if (durRaw.includes('forenoon') || durRaw.includes('morning') || durRaw.includes('first') || durRaw.includes('1st') || durRaw.includes('half')) {
            dur = 'Half Day (Forenoon)';
        }
        setEditModalLeave(leave);
        setEditFromDate(fDate);
        setEditToDate(tDate);
        setEditDuration(dur);
    };

    const computeEditDays = (fromD: string, toD: string, dur: string) => {
        if (!fromD || !toD || toD < fromD) return 0;
        if (fromD === toD && dur !== 'Full Day') return 0.5;
        let count = 0;
        const cur = new Date(`${fromD}T00:00:00`);
        const end = new Date(`${toD}T00:00:00`);
        let guard = 0;
        while (cur <= end && guard < 120) {
            if (cur.getDay() !== 0) count++;
            cur.setDate(cur.getDate() + 1);
            guard++;
        }
        return count > 0 ? count : 1;
    };

    const computeToDateForEditDays = (fromD: string, targetDays: number) => {
        if (!fromD || targetDays <= 0) return fromD;
        const needed = Math.max(1, Math.round(targetDays));
        const cur = new Date(`${fromD}T00:00:00`);
        let counted = cur.getDay() !== 0 ? 1 : 0;
        let guard = 0;
        while (counted < needed && guard < 120) {
            cur.setDate(cur.getDate() + 1);
            if (cur.getDay() !== 0) counted++;
            guard++;
        }
        const y = cur.getFullYear();
        const m = String(cur.getMonth() + 1).padStart(2, '0');
        const d = String(cur.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    };

    const editComputedDays = computeEditDays(editFromDate, editToDate, editDuration);
    const editWholeRequested = Math.max(1, Math.round(Number(editModalLeave?.pr_total_days || 1)));

    const handleSaveEditedLeave = async (approveNow: boolean) => {
        if (!editModalLeave) return;
        if (!editFromDate || !editToDate || editToDate < editFromDate) {
            await showAlert('To Date cannot be earlier than From Date.', 'error');
            return;
        }
        setEditSaving(true);
        try {
            const roleUpper = (user?.role || '').toUpperCase();
            const approverRole = roleUpper === 'MANAGER' ? 'MANAGER' : 'ADMIN';
            const res = await authenticatedFetch('/api/leave-request', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pr_leave_request_id: editModalLeave.pr_leave_request_id,
                    pr_leave_type_id: editModalLeave.pr_leave_type_id,
                    pr_from_date: editFromDate,
                    pr_to_date: editToDate,
                    pr_total_days: editComputedDays,
                    pr_leave_duration: editFromDate === editToDate ? editDuration : 'Full Day',
                    pr_status: approveNow ? 'APPROVED' : editModalLeave.pr_status,
                    pr_approver_role: approverRole,
                }),
            });
            const data = await res.json();
            if (res.ok && data.success) {
                setEditModalLeave(null);
                const rejCount = Number(data?.rejectedDays || 0);
                const appCount = Number(data?.approvedDays ?? editComputedDays);
                await showAlert(
                    approveNow
                        ? rejCount > 0
                            ? `${appCount} day(s) approved and ${rejCount} day(s) rejected.`
                            : `Leave updated to ${appCount} day(s) and approved.`
                        : `Leave request updated to ${editComputedDays} day(s).`,
                    'success'
                );
                void fetchLeaves();
                if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('refresh-pending-requests'));
                }
            } else {
                await showAlert(data?.message || 'Failed to update leave request.', 'error');
            }
        } catch (err: any) {
            await showAlert(err?.message || 'Error updating leave request.', 'error');
        } finally {
            setEditSaving(false);
        }
    };

    const getActiveCompanyLeaveTypes = () => {
        return (leaveTypesList || []).filter(
            (lt: any) => lt.pr_is_active === 1 || lt.pr_is_active === '1' || lt.pr_is_active === true
        );
    };

    const getDefaultUnpaidLeaveType = () => {
        const actives = getActiveCompanyLeaveTypes();
        return actives.find((lt: any) => Number(lt.pr_is_paid) === 0) || null;
    };

    const getLeaveTypeQuotaInfo = (leave: LeaveRequest, leaveTypeId: number) => {
        const lt = (leaveTypesList || []).find((t: any) => Number(t.pr_leave_type_id) === Number(leaveTypeId));
        if (!lt) {
            return {
                lt: null,
                name: 'Unknown',
                isPaid: false,
                yearlyAllocated: 0,
                yearlyBalance: 0,
                hasMonthlyCap: false,
                maxPerMonth: 0,
                usedInMonth: 0,
                remainingInMonth: Infinity,
                usableLimit: 0,
            };
        }
        const isPaid = Number(lt.pr_is_paid) === 1;
        const ent = (leave.all_entitlements || []).find((e) => Number(e.pr_leave_type_id) === Number(leaveTypeId));
        const yearlyAllocated = ent ? Number(ent.pr_total_allocated || 0) : Number(lt.pr_max_per_year || 0);
        const yearlyBalance = ent ? Number(ent.pr_balance ?? 0) : Number(lt.pr_max_per_year || 0);

        const carryFwd = Number(lt.pr_carry_forward_allowed || 0);
        const maxPerMonth = Number(lt.pr_max_per_month || 0);
        const hasMonthlyCap = isPaid && carryFwd === 0 && maxPerMonth > 0;

        let usedInMonth = 0;
        let remainingInMonth = Infinity;
        if (hasMonthlyCap && leave.pr_from_date) {
            const targetYm = String(leave.pr_from_date).slice(0, 7);
            usedInMonth = leaveRequests
                .filter((lr) => {
                    if (lr.pr_leave_request_id === leave.pr_leave_request_id) return false;
                    if (String(lr.pr_status || '').toUpperCase() === 'REJECTED') return false;
                    if (String(lr.pr_employee_id) !== String(leave.pr_employee_id)) return false;
                    if (Number(lr.pr_leave_type_id) !== Number(leaveTypeId)) return false;
                    return String(lr.pr_from_date || '').slice(0, 7) === targetYm;
                })
                .reduce((sum, lr) => sum + (Number(lr.pr_total_days) || 0), 0);
            usedInMonth = Number(usedInMonth.toFixed(2));
            remainingInMonth = Math.max(0, Number((maxPerMonth - usedInMonth).toFixed(2)));
        }

        const usableLimit = isPaid
            ? Number(Math.max(0, Math.min(yearlyBalance, remainingInMonth)).toFixed(2))
            : Infinity;

        return {
            lt,
            name: String(lt.pr_leave_name || 'Leave'),
            isPaid,
            yearlyAllocated,
            yearlyBalance,
            hasMonthlyCap,
            maxPerMonth,
            usedInMonth,
            remainingInMonth,
            usableLimit,
        };
    };

    const openApprovalModal = (leave: LeaveRequest) => {
        setApprovalModalLeave(leave);
        setSplitRows([
            {
                key: `row-${Date.now()}`,
                pr_leave_type_id: leave.pr_leave_type_id ? String(leave.pr_leave_type_id) : '',
                days: String(Number(leave.pr_total_days || 0)),
            },
        ]);
        if (!leaveTypesList || leaveTypesList.length === 0) {
            void loadEmployeesAndTypes();
        }
    };

    const approvalValidation = useMemo(() => {
        if (!approvalModalLeave) {
            return { isValid: false, errors: [] as string[], totalAssigned: 0, targetDays: 0, canAutoSplit: null as null | { rowIdx: number; cappedDays: number; excessDays: number; unpaidId: string; unpaidName: string; typeName: string } };
        }
        const targetDays = Number((Number(approvalModalLeave.pr_total_days) || 0).toFixed(2));
        const errors: string[] = [];
        let totalAssigned = 0;
        const grouped = new Map<number, number>();
        let canAutoSplit: null | { rowIdx: number; cappedDays: number; excessDays: number; unpaidId: string; unpaidName: string; typeName: string } = null;
        const unpaidType = getDefaultUnpaidLeaveType();

        splitRows.forEach((row, idx) => {
            const ltId = Number(row.pr_leave_type_id);
            const d = Number(row.days);
            if (!ltId || Number.isNaN(ltId)) {
                errors.push(`Row ${idx + 1}: Please select a Leave Type.`);
                return;
            }
            if (!d || Number.isNaN(d) || d <= 0) {
                errors.push(`Row ${idx + 1}: Days must be greater than 0.`);
                return;
            }
            totalAssigned = Number((totalAssigned + d).toFixed(2));
            grouped.set(ltId, Number(((grouped.get(ltId) || 0) + d).toFixed(2)));
        });

        for (const [ltId, assigned] of grouped.entries()) {
            const info = getLeaveTypeQuotaInfo(approvalModalLeave, ltId);
            if (!info.isPaid) continue;
            if (assigned > info.yearlyBalance + 0.001) {
                errors.push(
                    `${info.name}: Available yearly balance is only ${info.yearlyBalance.toFixed(2)} day(s), but ${assigned.toFixed(2)} day(s) assigned.`
                );
            }
            if (info.hasMonthlyCap && assigned > info.remainingInMonth + 0.001) {
                errors.push(
                    `${info.name}: Monthly limit is ${info.maxPerMonth} day(s)/month (${info.usedInMonth} used, ${info.remainingInMonth.toFixed(2)} left this month), but ${assigned.toFixed(2)} day(s) assigned.`
                );
            }
            if (!canAutoSplit && unpaidType && Number(unpaidType.pr_leave_type_id) !== ltId && assigned > info.usableLimit + 0.001) {
                const rowIdx = splitRows.findIndex((r) => Number(r.pr_leave_type_id) === ltId);
                if (rowIdx >= 0) {
                    const excessDays = Number((assigned - info.usableLimit).toFixed(2));
                    canAutoSplit = {
                        rowIdx,
                        cappedDays: Math.max(0, info.usableLimit),
                        excessDays,
                        unpaidId: String(unpaidType.pr_leave_type_id),
                        unpaidName: String(unpaidType.pr_leave_name || 'Unpaid Leave'),
                        typeName: info.name,
                    };
                }
            }
        }

        if (Math.abs(totalAssigned - targetDays) > 0.001) {
            const diff = Number((targetDays - totalAssigned).toFixed(2));
            errors.push(
                diff > 0
                    ? `Total assigned (${totalAssigned}) is ${diff} day(s) short of requested (${targetDays}).`
                    : `Total assigned (${totalAssigned}) exceeds requested (${targetDays}) by ${Math.abs(diff)} day(s).`
            );
        }

        return {
            isValid: errors.length === 0 && splitRows.length > 0,
            errors,
            totalAssigned,
            targetDays,
            canAutoSplit,
        };
    }, [approvalModalLeave, splitRows, leaveTypesList, leaveRequests]);

    const handleConfirmSplitApproval = async () => {
        if (!approvalModalLeave || !approvalValidation.isValid) return;
        setActionLoading(true);
        try {
            let approverRole = 'ADMIN';
            if (!isOwnerOrAdmin && userRole === 'MANAGER') {
                approverRole = 'MANAGER';
            }
            const cleanSplits = splitRows.map((r) => ({
                pr_leave_type_id: Number(r.pr_leave_type_id),
                pr_total_days: Number(r.days),
                pr_leave_duration: approvalModalLeave.pr_leave_duration || 'Full Day',
            }));

            const payload: any = {
                pr_leave_request_id: approvalModalLeave.pr_leave_request_id,
                pr_status: 'APPROVED',
                pr_leave_type_id: cleanSplits[0].pr_leave_type_id,
                pr_from_date: approvalModalLeave.pr_from_date,
                pr_to_date: approvalModalLeave.pr_to_date,
                pr_total_days: approvalModalLeave.pr_total_days,
                pr_leave_duration: approvalModalLeave.pr_leave_duration || 'Full Day',
                pr_approver_role: approverRole,
            };
            if (cleanSplits.length > 1) {
                payload.split_allocations = cleanSplits;
            }

            const res = await authenticatedFetch('/api/leave-request', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            const data = await res.json();
            if (res.ok && data.success) {
                await showAlert(data.message || 'Leave request approved successfully.', 'success');
                setApprovalModalLeave(null);
                setSplitRows([]);
                void fetchLeaves();
                if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('refresh-pending-requests'));
                }
            } else {
                await showAlert(data.message || 'Failed to approve leave request.', 'error');
            }
        } catch (err: any) {
            await showAlert(`Error: ${err.message}`, 'error');
        } finally {
            setActionLoading(false);
        }
    };

    const handleUpdateStatus = async (id: number, newStatus: string, rejectionRemarks: string = '') => {
        setActionLoading(true);
        try {
            const req = leaveRequests.find(l => l.pr_leave_request_id === id);
            if (!req) return;

            let approverRole = 'ADMIN';
            if (!isOwnerOrAdmin && userRole === 'MANAGER') {
                approverRole = 'MANAGER';
            }

            const res = await authenticatedFetch('/api/leave-request', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pr_leave_request_id: id,
                    pr_status: newStatus,
                    pr_leave_type_id: req.pr_leave_type_id,
                    pr_from_date: req.pr_from_date,
                    pr_to_date: req.pr_to_date,
                    pr_total_days: req.pr_total_days,
                    pr_leave_duration: req.pr_leave_duration,
                    pr_rejection_reason: rejectionRemarks || undefined,
                    pr_approver_role: approverRole
                })
            });

            const data = await res.json();
            if (res.ok && data.success) {
                await showAlert(`Leave request has been marked as ${newStatus} successfully.`, 'success');
                setApprovalModalLeave(null);
                setRejectionModalLeave(null);
                setRejectionReasonText('');
                void fetchLeaves();
                if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('refresh-pending-requests'));
                }
            } else {
                await showAlert(`Failed to update leave request: ${data.message}`, 'error');
            }
        } catch (error: any) {
            await showAlert(`Error: ${error.message}`, 'error');
        } finally {
            setActionLoading(false);
        }
    };

    const handleDelete = async (id: number) => {
        if (!(await showConfirm('Are you sure you want to cancel/delete this leave request?'))) return;
        try {
            const res = await authenticatedFetch(`/api/leave-request?id=${id}`, {
                method: 'DELETE'
            });
            const data = await res.json();
            if (res.ok && data.success) {
                await showAlert('Leave request cancelled.', 'success');
                void fetchLeaves();
                if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('refresh-pending-requests'));
                }
            } else {
                await showAlert(`Failed to cancel: ${data.message}`, 'error');
            }
        } catch (error: any) {
            await showAlert(`Error: ${error.message}`, 'error');
        }
    };

    const getStatusStyle = (status: string) => {
        switch (status) {
            case 'APPROVED': return 'bg-green-100 text-green-800 border-green-200';
            case 'REJECTED': return 'bg-red-100 text-red-800 border-red-200';
            default: return 'bg-yellow-100 text-yellow-800 border-yellow-200';
        }
    };

    if (!hasPermission('LEAVE_REQUEST', 'view') && !hasPermission('LEAVE_APPLY', 'view') && !isManagerOrAdmin) {
        return (
            <div className="flex h-full items-center justify-center p-8 biometric-modal-font">
                <div className="bg-red-50 text-red-600 p-6 rounded-xl border border-red-100 shadow-sm flex items-center gap-3 text-sm font-medium">
                    <ShieldAlert className="w-6 h-6" />
                    <span>Access Denied: You do not have permission to view leave requests.</span>
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-full p-4 lg:p-6 space-y-5 bg-slate-50/40 biometric-modal-font antialiased">
            {/* Header */}
            <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-white p-5 rounded-xl border border-slate-200 shadow-xs">
                <div>
                    <h1 className="text-xl lg:text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-2.5">
                        <Calendar className="w-6 h-6 text-blue-600" />
                        Leave Approval
                    </h1>
                    <p className="text-slate-500 mt-1 text-xs sm:text-sm font-normal">
                        Review employee leave applications, verify yearly quotas, and manage approvals with automated balance deduction.
                    </p>
                </div>
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={() => void fetchLeaves()}
                        className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors border border-slate-200 shadow-xs flex items-center gap-1.5 cursor-pointer"
                    >
                        Refresh List
                    </button>

                </div>
            </div>

            {/* Filters Bar */}
            <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-xs">
                <div className="grid grid-cols-1 md:grid-cols-8 gap-3.5">
                    <div className="md:col-span-2">
                        <label htmlFor="filter-leave-search" className="block text-xs font-semibold text-gray-600 mb-1">Search Employee / Type</label>
                        <div className="relative">
                            <Search className="w-4 h-4 text-gray-400 absolute left-2.5 top-2.5" />
                            <input
                                id="filter-leave-search"
                                type="text"
                                placeholder="Search name, code, type..."
                                value={searchTerm}
                                onChange={(e) => setSearchTerm(e.target.value)}
                                className="w-full pl-8 pr-3 py-1.5 border border-gray-300 rounded-lg text-sm outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
                            />
                        </div>
                    </div>
                    <div>
                        <label htmlFor="filter-leave-status" className="block text-xs font-semibold text-gray-600 mb-1">Status</label>
                        <select
                            id="filter-leave-status"
                            value={statusFilter}
                            onChange={(e) => setStatusFilter(e.target.value)}
                            className="w-full px-2.5 py-1.5 border border-gray-300 rounded-lg text-sm outline-none focus:border-blue-500"
                        >
                            <option value="">All Statuses</option>
                            <option value="PENDING">Pending Review</option>
                            <option value="APPROVED">Approved</option>
                            <option value="REJECTED">Rejected</option>
                        </select>
                    </div>
                    <div>
                        <label htmlFor="filter-leave-pay" className="block text-xs font-semibold text-gray-600 mb-1">Pay Condition</label>
                        <select
                            id="filter-leave-pay"
                            value={payFilter}
                            onChange={(e) => setPayFilter(e.target.value)}
                            className="w-full px-2.5 py-1.5 border border-gray-300 rounded-lg text-sm outline-none focus:border-blue-500"
                        >
                            <option value="">All (Paid / Unpaid)</option>
                            <option value="PAID">Paid Leave Only</option>
                            <option value="UNPAID">Unpaid / LOP Only</option>
                        </select>
                    </div>
                    <div>
                        <label htmlFor="filter-leave-dept" className="block text-xs font-semibold text-gray-600 mb-1">Department</label>
                        <select
                            id="filter-leave-dept"
                            value={departmentFilter}
                            onChange={(e) => setDepartmentFilter(e.target.value)}
                            className="w-full px-2.5 py-1.5 border border-gray-300 rounded-lg text-sm outline-none focus:border-blue-500"
                        >
                            <option value="">All Departments</option>
                            {departmentList.map(d => (
                                <option key={d.id} value={d.id}>{d.name}</option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label htmlFor="filter-leave-desig" className="block text-xs font-semibold text-gray-600 mb-1">Designation</label>
                        <select
                            id="filter-leave-desig"
                            value={designationFilter}
                            onChange={(e) => setDesignationFilter(e.target.value)}
                            className="w-full px-2.5 py-1.5 border border-gray-300 rounded-lg text-sm outline-none focus:border-blue-500"
                        >
                            <option value="">All Designations</option>
                            {designationList.map(dg => (
                                <option key={dg.id} value={dg.id}>{dg.name}</option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label htmlFor="filter-leave-from-date" className="block text-xs font-semibold text-gray-600 mb-1">From Date</label>
                        <input
                            id="filter-leave-from-date"
                            type="date"
                            min="1900-01-01"
                            max="9999-12-31"
                            value={fromDateFilter}
                            onChange={(e) => setFromDateFilter(e.target.value)}
                            className="w-full px-2 py-1.5 border border-gray-300 rounded-lg text-sm outline-none focus:border-blue-500"
                        />
                    </div>
                    <div>
                        <label htmlFor="filter-leave-to-date" className="block text-xs font-semibold text-gray-600 mb-1">To Date</label>
                        <input
                            id="filter-leave-to-date"
                            type="date"
                            min="1900-01-01"
                            max="9999-12-31"
                            value={toDateFilter}
                            onChange={(e) => setToDateFilter(e.target.value)}
                            className="w-full px-2 py-1.5 border border-gray-300 rounded-lg text-sm outline-none focus:border-blue-500"
                        />
                    </div>
                </div>
            </div>

            {/* Content Table / Cards */}
            <div className="bg-white border border-gray-300 rounded-xl shadow-xs overflow-hidden">
                {loading ? (
                    <div className="p-12 text-center text-gray-500 font-medium">Loading leave requests and balance quotas...</div>
                ) : filteredLeaves.length === 0 ? (
                    <div className="p-12 text-center text-gray-500">
                        <Calendar className="w-12 h-12 text-gray-300 mx-auto mb-2" />
                        <p className="font-semibold text-gray-700">No leave requests found</p>
                        <p className="text-xs text-gray-400 mt-1">Adjust filters or search criteria above.</p>
                    </div>
                ) : (
                    <>
                        {/* Desktop Table View */}
                        <div className="hidden lg:block overflow-x-auto">
                            <table className="w-full text-left border-collapse">
                                <thead>
                                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-600 font-semibold">
                                        <th className="px-4 py-3 border-r border-slate-200/80">Employee</th>
                                        <th className="px-4 py-3 border-r border-slate-200/80">Department / Role</th>
                                        <th className="px-4 py-3 border-r border-slate-200/80">Leave Type & Condition</th>
                                        <th className="px-4 py-3 border-r border-slate-200/80 text-center">Days</th>
                                        <th className="px-4 py-3 border-r border-slate-200/80">Yearly Quota & Balance</th>
                                        <th className="px-4 py-3 border-r border-slate-200/80 text-center">Status</th>
                                        <th className="px-4 py-3 border-r border-slate-200/80">Timeline / Creator</th>
                                        <th className="px-4 py-3 text-right">Actions</th>
                                    </tr>
                                </thead>
                                <tbody className="text-[13px] divide-y divide-slate-200/80">
                                    {filteredLeaves.map((leave) => {
                                        const isUnassigned = !leave.pr_leave_type_id;
                                        const isPaid = !isUnassigned && leave.pr_is_paid === 1;
                                        const curBal = Number(leave.pr_balance ?? 0);
                                        const totAllocated = Number(leave.pr_total_allocated ?? 0);
                                        const usedDays = Number(leave.pr_used ?? 0);
                                        const reqDays = Number(leave.pr_total_days ?? 0);
                                        const remBal = leave.pr_balance_after !== undefined ? Number(leave.pr_balance_after) : Math.max(0, curBal - reqDays);
                                        const projectedBal = curBal - reqDays;
                                        const isInsufficient = isPaid && reqDays > curBal && leave.pr_status === 'PENDING';

                                        return (
                                            <tr key={leave.pr_leave_request_id} className="hover:bg-blue-50/50 even:bg-slate-50/40 transition-colors">
                                                {/* 1. Employee */}
                                                <td className="px-4 py-3.5 border-r border-slate-200/80 align-top">
                                                    <div className="font-semibold text-slate-900 text-[13.5px] leading-snug">{getEmployeeDisplayName(leave)}</div>
                                                    <div className="text-xs text-slate-500 mt-0.5 tabular-nums">
                                                        ID: <span className="font-medium text-slate-700">{leave.pr_employee_id}</span>
                                                    </div>
                                                </td>

                                                {/* 2. Department & Designation */}
                                                <td className="px-4 py-3.5 border-r border-slate-200/80 align-top">
                                                    <div className="font-semibold text-slate-800 text-xs leading-snug">{leave.pr_department_name || '-'}</div>
                                                    {leave.pr_subcategory_name && (
                                                        <div className="text-xs text-slate-500 mt-0.5">{leave.pr_subcategory_name}</div>
                                                    )}
                                                    {leave.pr_designation_name && (
                                                        <div className="text-[10.5px] text-purple-700 font-semibold uppercase tracking-wide mt-1 bg-purple-50 inline-block px-2 py-0.5 rounded border border-purple-200">
                                                            {leave.pr_designation_name}
                                                        </div>
                                                    )}
                                                </td>

                                                {/* 3. Leave Type & Pay Status */}
                                                <td className="px-4 py-3.5 border-r border-slate-200/80 align-top">
                                                    <div className="flex items-center gap-1.5 flex-wrap">
                                                        {isUnassigned ? (
                                                            <>
                                                                <span className="font-semibold text-slate-900 text-[13px]">Leave Request</span>
                                                                <span className="px-1.5 py-0.5 text-[10px] font-bold rounded bg-blue-100 text-blue-800 border border-blue-200">
                                                                    TYPE PENDING
                                                                </span>
                                                            </>
                                                        ) : (
                                                            <>
                                                                <span className="font-semibold text-slate-900 text-[13px]">{leave.pr_leave_name}</span>
                                                                {isPaid ? (
                                                                    <span className="px-1.5 py-0.5 text-[10px] font-bold rounded bg-emerald-100 text-emerald-800 border border-emerald-200">
                                                                        PAID
                                                                    </span>
                                                                ) : (
                                                                    <span className="px-1.5 py-0.5 text-[10px] font-bold rounded bg-amber-100 text-amber-800 border border-amber-200">
                                                                        UNPAID (LOP)
                                                                    </span>
                                                                )}
                                                            </>
                                                        )}
                                                    </div>
                                                    <div className="text-xs text-slate-600 mt-1 tabular-nums">
                                                        {formatDate(leave.pr_from_date)} <span className="text-slate-400 mx-0.5">→</span> {formatDate(leave.pr_to_date)}
                                                    </div>
                                                    {leave.pr_leave_duration && leave.pr_leave_duration !== 'Full Day' && (
                                                        <span className="mt-1 inline-block px-2 py-0.5 bg-blue-50 text-blue-700 rounded text-[11px] font-semibold border border-blue-200">
                                                            {leave.pr_leave_duration}
                                                        </span>
                                                    )}
                                                    {leave.pr_reason && (() => {
                                                        const leavePrefix = (leave.pr_leave_name || '').trim();
                                                        let cleanReason = String(leave.pr_reason).trim();
                                                        if (leavePrefix && cleanReason.toLowerCase().startsWith(`${leavePrefix.toLowerCase()} - `)) {
                                                            cleanReason = cleanReason.slice(leavePrefix.length + 3).trim();
                                                        } else if (leavePrefix && cleanReason.toLowerCase().startsWith(`${leavePrefix.toLowerCase()}-`)) {
                                                            cleanReason = cleanReason.slice(leavePrefix.length + 1).trim();
                                                        }
                                                        if (!cleanReason) return null;
                                                        return (
                                                            <div
                                                                className="mt-1.5 w-full max-w-[260px] inline-flex flex-wrap items-start gap-1.5 bg-amber-50 border border-amber-200 text-amber-900 rounded-md px-2.5 py-1 text-xs font-medium shadow-2xs"
                                                                title={cleanReason}
                                                            >
                                                                <span className="font-bold text-amber-700 shrink-0">Reason:</span>
                                                                <span className="break-words min-w-0">{cleanReason}</span>
                                                            </div>
                                                        );
                                                    })()}
                                                </td>

                                                {/* 4. Total Days */}
                                                <td className="px-4 py-3.5 border-r border-slate-200/80 align-top text-center">
                                                    <span className="inline-block px-2.5 py-1 bg-slate-100 text-slate-900 font-bold rounded-md text-xs sm:text-[13px] border border-slate-200 tabular-nums">
                                                        {leave.pr_total_days}
                                                    </span>
                                                </td>

                                                {/* 5. Yearly Quota & Available Balance */}
                                                <td className="px-4 py-3.5 border-r border-slate-200/80 align-top">
                                                    {isUnassigned ? (
                                                        <div className="space-y-1">
                                                            <div className="text-[11px] font-semibold text-blue-700 bg-blue-50 border border-blue-200 px-2 py-1 rounded inline-block">
                                                                Assign Leave Type on Approve
                                                            </div>
                                                            {leave.all_entitlements && leave.all_entitlements.length > 0 && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => setViewingEntitlementsEmp(leave)}
                                                                    className="text-[11px] text-purple-700 hover:text-purple-900 underline font-semibold flex items-center gap-1 mt-1 cursor-pointer"
                                                                >
                                                                    <Layers className="w-3.5 h-3.5" />
                                                                    View Balances ({leave.all_entitlements.length})
                                                                </button>
                                                            )}
                                                        </div>
                                                    ) : (
                                                    <div className="space-y-1">
                                                        <div className="flex items-baseline gap-1 text-xs tabular-nums">
                                                            <span className="text-slate-500">Available:</span>
                                                            <span className={`font-bold text-sm ${curBal <= 0 ? 'text-red-600' : 'text-emerald-700'}`}>
                                                                {curBal.toFixed(1)}
                                                            </span>
                                                            <span className="text-slate-400">/ {totAllocated.toFixed(1)} Yearly</span>
                                                        </div>
                                                        <div className="text-xs text-slate-500 tabular-nums">
                                                            {leave.pr_status === 'APPROVED' ? 'Total Used:' : 'Already Used:'} <span className="font-semibold text-slate-700">{usedDays.toFixed(1)}</span> day(s)
                                                        </div>

                                                        {leave.pr_status === 'PENDING' && (
                                                            isInsufficient ? (
                                                                <div className="text-[11px] font-semibold text-red-700 bg-red-50 border border-red-200 px-2 py-0.5 rounded inline-block mt-0.5">
                                                                    ⚠️ Exceeds Available Quota
                                                                </div>
                                                            ) : (
                                                                <div className="text-[11px] text-blue-700 font-medium tabular-nums">
                                                                    After Approval: <span className="font-bold">{projectedBal.toFixed(1)}</span> day(s)
                                                                </div>
                                                            )
                                                        )}

                                                        {leave.all_entitlements && leave.all_entitlements.length > 0 && (
                                                            <button
                                                                type="button"
                                                                onClick={() => setViewingEntitlementsEmp(leave)}
                                                                className="text-[11px] text-purple-700 hover:text-purple-900 underline font-semibold flex items-center gap-1 mt-1 cursor-pointer"
                                                            >
                                                                <Layers className="w-3.5 h-3.5" />
                                                                View All Leaves ({leave.all_entitlements.length})
                                                            </button>
                                                        )}
                                                    </div>
                                                    )}
                                                </td>

                                                {/* 6. Status */}
                                                <td className="px-4 py-3.5 border-r border-slate-200/80 align-top text-center">
                                                    <span className={`px-2.5 py-1 text-[11px] uppercase font-bold tracking-wide rounded-md border inline-block ${getStatusStyle(leave.pr_status)}`}>
                                                        {leave.pr_status}
                                                    </span>
                                                    {leave.pr_status === 'REJECTED' && leave.pr_rejection_reason && (
                                                        <div className="text-[11px] text-red-600 mt-1.5 max-w-[220px] mx-auto whitespace-normal break-words leading-snug">
                                                            Reason: {leave.pr_rejection_reason}
                                                        </div>
                                                    )}
                                                </td>

                                                {/* 7. Created & Action By */}
                                                <td className="px-4 py-3.5 border-r border-slate-200/80 align-top text-xs">
                                                    <div className="text-xs text-slate-800 font-medium">
                                                        By: {(() => {
                                                            const empClean = [leave.pr_first_name, leave.pr_middle_name, leave.pr_last_name]
                                                                .filter(Boolean)
                                                                .filter((part, idx, arr) => idx === 0 || String(part).toLowerCase() !== String(arr[idx - 1]).toLowerCase())
                                                                .join(' ')
                                                                .trim();
                                                            const createdBy = (leave.pr_created_by || '').trim();
                                                            if (!createdBy || (empClean && createdBy.toLowerCase().includes(String(leave.pr_first_name || '').toLowerCase()))) {
                                                                return empClean || createdBy || 'EMPLOYEE';
                                                            }
                                                            return createdBy;
                                                        })()}
                                                    </div>
                                                    <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">{formatDateTime(leave.pr_created_at)}</div>
                                                    {leave.pr_status !== 'PENDING' && (
                                                        <div className="mt-1.5 pt-1.5 border-t border-slate-200/80 text-[11px]">
                                                            <div className="flex items-center flex-wrap gap-1">
                                                                <span className="font-medium text-slate-600">
                                                                    {leave.pr_status === 'APPROVED' ? 'Approved by:' : 'Rejected by:'}
                                                                </span>
                                                                <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                                                                    (leave.pr_approver_role || '').toUpperCase() === 'MANAGER' ? 'bg-purple-100 text-purple-700 border border-purple-200' : 'bg-blue-100 text-blue-700 border border-blue-200'
                                                                }`}>
                                                                    {(leave.pr_approver_role || '').toUpperCase() === 'MANAGER' ? 'Manager' : 'Admin'}
                                                                </span>
                                                                <span className="font-semibold text-slate-900">{leave.pr_approved_by || 'SYSTEM'}</span>
                                                            </div>
                                                            {leave.pr_approved_at && (
                                                                <div className="text-slate-500 text-[11px] mt-0.5 tabular-nums">{formatDateTime(leave.pr_approved_at)}</div>
                                                            )}
                                                        </div>
                                                    )}
                                                </td>

                                                {/* 8. Action Buttons */}
                                                <td className="px-3.5 py-3 align-top text-right space-x-1.5 whitespace-nowrap">
                                                    {leave.pr_status === 'PENDING' && (
                                                        <>
                                                            {isManagerOrAdmin && (
                                                                <>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => openEditLeaveModal(leave)}
                                                                        className="px-3 py-1.5 text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors shadow-xs inline-flex items-center gap-1"
                                                                    >
                                                                        Edit
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => openApprovalModal(leave)}
                                                                        className="px-3 py-1.5 text-xs font-bold text-white bg-green-600 hover:bg-green-700 rounded-lg transition-colors shadow-xs inline-flex items-center gap-1"
                                                                    >
                                                                        <CheckCircle2 className="w-3.5 h-3.5" />
                                                                        Approve
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => {
                                                                            setRejectionModalLeave(leave);
                                                                            setRejectionReasonText('');
                                                                        }}
                                                                        className="px-3 py-1.5 text-xs font-bold text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors shadow-xs inline-flex items-center gap-1"
                                                                    >
                                                                        <XCircle className="w-3.5 h-3.5" />
                                                                        Reject
                                                                    </button>
                                                                </>
                                                            )}
                                                            {(canDeleteLeave || (userRole === 'DEPT_USER' && leave.pr_employee_id === user?.employeeId)) && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => handleDelete(leave.pr_leave_request_id)}
                                                                    className="px-3 py-1.5 text-xs font-semibold text-red-600 bg-red-50 hover:bg-red-100 rounded-lg transition-colors border border-red-200"
                                                                >
                                                                    Cancel
                                                                </button>
                                                            )}
                                                        </>
                                                    )}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>

                        {/* Mobile Cards View */}
                        <div className="block lg:hidden divide-y divide-gray-200">
                            {filteredLeaves.map((leave) => {
                                const isPaid = leave.pr_is_paid === 1;
                                const curBal = Number(leave.pr_balance ?? 0);
                                const totAllocated = Number(leave.pr_total_allocated ?? 0);
                                const usedDays = Number(leave.pr_used ?? 0);
                                const reqDays = Number(leave.pr_total_days ?? 0);
                                const remBal = leave.pr_balance_after !== undefined ? Number(leave.pr_balance_after) : Math.max(0, curBal - reqDays);
                                const projectedBal = curBal - reqDays;
                                const isInsufficient = isPaid && reqDays > curBal && leave.pr_status === 'PENDING';

                                return (
                                    <div key={`mobile-leave-${leave.pr_leave_request_id}`} className="p-4 space-y-3.5 bg-white">
                                        <div className="flex items-start justify-between">
                                            <div>
                                                <div className="text-base font-bold text-gray-900">
                                                    {getEmployeeDisplayName(leave)}
                                                </div>
                                                <div className="text-xs text-gray-500 font-mono">
                                                    ID: {leave.pr_employee_id}
                                                </div>
                                                {(leave.pr_department_name || leave.pr_designation_name) && (
                                                    <div className="text-xs text-gray-600 mt-0.5">
                                                        {[leave.pr_department_name, leave.pr_subcategory_name, leave.pr_designation_name].filter(Boolean).join(' · ')}
                                                    </div>
                                                )}
                                            </div>
                                            <span className={`px-2.5 py-0.5 text-xs uppercase font-bold rounded-sm border ${getStatusStyle(leave.pr_status)}`}>
                                                {leave.pr_status}
                                            </span>
                                        </div>

                                        <div className="bg-gray-50 p-3.5 rounded-xl border border-gray-200 space-y-2 text-xs">
                                            <div className="flex justify-between items-center">
                                                <span className="text-gray-500">Leave Type:</span>
                                                <span className="font-bold text-gray-800 flex items-center gap-1.5">
                                                    {leave.pr_leave_name}
                                                    {isPaid ? (
                                                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                                                            PAID
                                                        </span>
                                                    ) : (
                                                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300">
                                                            UNPAID (LOP)
                                                        </span>
                                                    )}
                                                </span>
                                            </div>

                                            <div className="flex justify-between items-center">
                                                <span className="text-gray-500">Period:</span>
                                                <span className="font-medium text-gray-800">
                                                    {formatDate(leave.pr_from_date)} → {formatDate(leave.pr_to_date)}
                                                </span>
                                            </div>

                                            <div className="flex justify-between items-center">
                                                <span className="text-gray-500">Requested Days:</span>
                                                <span className="font-extrabold text-gray-900 text-sm">
                                                    {leave.pr_total_days} Day(s) {leave.pr_leave_duration ? `(${leave.pr_leave_duration})` : ''}
                                                </span>
                                            </div>

                                            <div className="pt-2 border-t border-gray-200/80">
                                                <div className="flex justify-between items-center">
                                                    <span className="text-gray-500">Yearly Quota / Used:</span>
                                                    <span className="font-semibold text-gray-700">
                                                        {totAllocated.toFixed(1)} Total • {usedDays.toFixed(1)} Used
                                                    </span>
                                                </div>
                                                <div className="flex justify-between items-center mt-1">
                                                    <span className="text-gray-500">Available Balance:</span>
                                                    <span className={`font-bold text-sm ${curBal <= 0 ? 'text-red-600' : 'text-emerald-700'}`}>
                                                        {curBal.toFixed(1)} Days
                                                    </span>
                                                </div>
                                                {leave.pr_status === 'PENDING' && (
                                                    <div className="flex justify-between items-center mt-1">
                                                        <span className="text-gray-500">After Approval:</span>
                                                        <span className={`font-bold ${isInsufficient ? 'text-red-600' : 'text-blue-700'}`}>
                                                            {isInsufficient ? '⚠️ Insufficient Quota' : `${projectedBal.toFixed(1)} Days Left`}
                                                        </span>
                                                    </div>
                                                )}
                                            </div>

                                            {leave.all_entitlements && leave.all_entitlements.length > 0 && (
                                                <button
                                                    type="button"
                                                    onClick={() => setViewingEntitlementsEmp(leave)}
                                                    className="w-full text-center text-purple-700 font-bold underline text-[11px] pt-1"
                                                >
                                                    View All Leave Balances ({leave.all_entitlements.length})
                                                </button>
                                            )}
                                        </div>

                                        {leave.pr_status !== 'PENDING' && (
                                            <div className={`p-2.5 rounded-lg border text-xs ${leave.pr_status === 'APPROVED' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-800'}`}>
                                                <div className="font-bold flex items-center gap-1.5 flex-wrap">
                                                    <span>{leave.pr_status === 'APPROVED' ? 'Approved by' : 'Rejected by'}</span>
                                                    <span className={`px-1.5 py-0.5 rounded text-[9px] font-extrabold uppercase ${
                                                        (leave.pr_approver_role || '').toUpperCase() === 'MANAGER' ? 'bg-purple-100 text-purple-700 border border-purple-200' : 'bg-blue-100 text-blue-700 border border-blue-200'
                                                    }`}>
                                                        {(leave.pr_approver_role || '').toUpperCase() === 'MANAGER' ? 'Manager' : 'Admin'}
                                                    </span>
                                                    <span>({leave.pr_approved_by || 'SYSTEM'})</span>
                                                </div>
                                                {leave.pr_status === 'REJECTED' && leave.pr_rejection_reason && (
                                                    <div className="text-[11px] mt-1 text-red-700 font-medium">
                                                        Remarks: {leave.pr_rejection_reason}
                                                    </div>
                                                )}
                                                {leave.pr_approved_at && (
                                                    <div className="text-[10px] text-gray-500 mt-1">
                                                        Processed on: {formatDateTime(leave.pr_approved_at)}
                                                    </div>
                                                )}
                                            </div>
                                        )}

                                        {leave.pr_status === 'PENDING' && (
                                            <div className="flex items-center justify-end gap-2 pt-1">
                                                {isManagerOrAdmin && (
                                                    <>
                                                        <button
                                                            type="button"
                                                            onClick={() => openEditLeaveModal(leave)}
                                                            className="flex-1 px-3 py-2 text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors flex items-center justify-center gap-1 shadow-xs"
                                                        >
                                                            Edit
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => openApprovalModal(leave)}
                                                            className="flex-1 px-3 py-2 text-xs font-bold text-white bg-green-600 hover:bg-green-700 rounded-lg transition-colors flex items-center justify-center gap-1 shadow-xs"
                                                        >
                                                            <CheckCircle2 className="w-4 h-4" />
                                                            Approve
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setRejectionModalLeave(leave);
                                                                setRejectionReasonText('');
                                                            }}
                                                            className="flex-1 px-3 py-2 text-xs font-bold text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors flex items-center justify-center gap-1 shadow-xs"
                                                        >
                                                            <XCircle className="w-4 h-4" />
                                                            Reject
                                                        </button>
                                                    </>
                                                )}
                                                {(canDeleteLeave || (userRole === 'DEPT_USER' && leave.pr_employee_id === user?.employeeId)) && (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleDelete(leave.pr_leave_request_id)}
                                                        className="px-3 py-1.5 text-xs font-semibold text-red-600 bg-red-50 hover:bg-red-100 rounded-lg transition-colors border border-red-200"
                                                    >
                                                        Cancel
                                                    </button>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </>
                )}
            </div>

            {/* ========================================================= */}
            {/* 1. APPROVAL & SPLIT LEAVE TYPE ASSIGNMENT MODAL           */}
            {/* ========================================================= */}
            {approvalModalLeave && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs animate-in fade-in">
                    <div className="bg-white rounded-2xl shadow-2xl border border-gray-200 max-w-2xl w-full overflow-hidden flex flex-col max-h-[92vh]">
                        {/* Modal Header */}
                        <div className="bg-emerald-600 px-6 py-4 text-white flex items-center justify-between">
                            <div className="flex items-center gap-2.5">
                                <CheckCircle2 className="w-6 h-6 text-emerald-100" />
                                <div>
                                    <h3 className="font-extrabold text-base tracking-tight">Approve &amp; Assign Leave Type (Split Supported)</h3>
                                    <p className="text-xs text-emerald-100">Assign leave type or split multi-day requests with automatic balance validation</p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setApprovalModalLeave(null)}
                                className="text-emerald-100 hover:text-white text-lg font-bold p-1 cursor-pointer"
                            >
                                ✕
                            </button>
                        </div>

                        {/* Modal Body */}
                        <div className="p-6 overflow-y-auto space-y-5 text-sm">
                            {/* Employee Info Header */}
                            <div className="flex items-center gap-3.5 bg-gray-50 p-3.5 rounded-xl border border-gray-200">
                                <div className="w-10 h-10 rounded-full bg-blue-100 text-blue-700 flex items-center justify-center font-extrabold text-sm">
                                    {approvalModalLeave.pr_first_name?.[0] || 'E'}
                                </div>
                                <div className="flex-1">
                                    <div className="font-bold text-gray-900 text-base">
                                        {getEmployeeDisplayName(approvalModalLeave)}
                                    </div>
                                    <div className="text-xs text-gray-500 font-mono">
                                        ID: <span className="font-semibold text-gray-800">{approvalModalLeave.pr_employee_id}</span>
                                        {approvalModalLeave.pr_department_name && ` • ${approvalModalLeave.pr_department_name}`}
                                        {approvalModalLeave.pr_designation_name && ` • ${approvalModalLeave.pr_designation_name}`}
                                    </div>
                                </div>
                                <div className="text-right">
                                    <div className="text-[10px] font-bold uppercase text-gray-500">Requested</div>
                                    <div className="text-lg font-extrabold text-blue-900 tabular-nums">
                                        {approvalModalLeave.pr_total_days} Day(s)
                                    </div>
                                </div>
                            </div>

                            {/* Request Details */}
                            <div className="bg-blue-50/70 p-3.5 rounded-xl border border-blue-200 space-y-2 text-xs">
                                <div className="flex justify-between items-center">
                                    <span className="text-gray-600 font-medium">Leave Period:</span>
                                    <span className="font-semibold text-gray-900 tabular-nums">
                                        {formatDate(approvalModalLeave.pr_from_date)} → {formatDate(approvalModalLeave.pr_to_date)}
                                        {approvalModalLeave.pr_leave_duration ? ` (${approvalModalLeave.pr_leave_duration})` : ''}
                                    </span>
                                </div>
                                {approvalModalLeave.pr_reason && (
                                    <div className="pt-1.5 border-t border-blue-200/80">
                                        <span className="text-gray-600 font-medium block mb-0.5">Employee Reason:</span>
                                        <p className="text-xs text-gray-800 italic bg-white/80 p-2 rounded border border-blue-100">
                                            "{approvalModalLeave.pr_reason}"
                                        </p>
                                    </div>
                                )}
                            </div>

                            {/* Employee's Available Leave Balances */}
                            <div>
                                <span className="text-xs font-bold text-gray-700 uppercase block mb-2">
                                    Employee Available Leave Balances:
                                </span>
                                <div className="flex flex-wrap gap-2">
                                    {getActiveCompanyLeaveTypes().map((lt: any) => {
                                        const info = getLeaveTypeQuotaInfo(approvalModalLeave, Number(lt.pr_leave_type_id));
                                        return (
                                            <div
                                                key={lt.pr_leave_type_id}
                                                className={`text-[11px] px-2.5 py-1.5 rounded-lg border font-medium ${
                                                    info.isPaid
                                                        ? (info.usableLimit <= 0 ? 'bg-red-50 text-red-800 border-red-200' : 'bg-emerald-50 text-emerald-900 border-emerald-200')
                                                        : 'bg-amber-50 text-amber-900 border-amber-200'
                                                }`}
                                            >
                                                <span className="font-bold">{info.name}</span>:{' '}
                                                {info.isPaid ? (
                                                    <>
                                                        <span className="font-extrabold">{info.yearlyBalance.toFixed(1)}</span>/{info.yearlyAllocated.toFixed(1)} yr
                                                        {info.hasMonthlyCap && (
                                                            <span className="ml-1 text-[10px] opacity-80">
                                                                (Month left: {info.remainingInMonth.toFixed(1)}/{info.maxPerMonth})
                                                            </span>
                                                        )}
                                                    </>
                                                ) : (
                                                    <span className="font-bold">Unpaid • No Limit</span>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>

                            {/* Split / Assign Leave Types Editor */}
                            <div className="border border-gray-200 rounded-xl overflow-hidden">
                                <div className="bg-gray-100 px-4 py-2.5 border-b border-gray-200 flex items-center justify-between">
                                    <h4 className="text-xs font-bold uppercase tracking-wider text-gray-700 flex items-center gap-1.5">
                                        <Briefcase className="w-4 h-4 text-gray-700" />
                                        Assign / Split Leave Days
                                    </h4>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const remaining = Math.max(0, Number((approvalValidation.targetDays - approvalValidation.totalAssigned).toFixed(2)));
                                            const unpaid = getDefaultUnpaidLeaveType();
                                            setSplitRows((prev) => [
                                                ...prev,
                                                {
                                                    key: `row-${Date.now()}-${prev.length}`,
                                                    pr_leave_type_id: unpaid ? String(unpaid.pr_leave_type_id) : '',
                                                    days: remaining > 0 ? String(remaining) : '',
                                                },
                                            ]);
                                        }}
                                        className="px-2.5 py-1 text-[11px] font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md flex items-center gap-1 cursor-pointer"
                                    >
                                        <Plus className="w-3.5 h-3.5" /> Add Split Row
                                    </button>
                                </div>

                                <div className="p-3 space-y-2.5">
                                    {splitRows.map((row, idx) => {
                                        const info = row.pr_leave_type_id
                                            ? getLeaveTypeQuotaInfo(approvalModalLeave, Number(row.pr_leave_type_id))
                                            : null;
                                        const rowDays = Number(row.days || 0);
                                        const overLimit = info && info.isPaid && rowDays > info.usableLimit + 0.001;
                                        return (
                                            <div key={row.key} className="grid grid-cols-12 gap-2 items-center bg-gray-50 p-2.5 rounded-lg border border-gray-200">
                                                <div className="col-span-6">
                                                    <select
                                                        value={row.pr_leave_type_id}
                                                        onChange={(e) => {
                                                            const nextId = e.target.value;
                                                            setSplitRows((prev) =>
                                                                prev.map((r, i) => (i === idx ? { ...r, pr_leave_type_id: nextId } : r))
                                                            );
                                                        }}
                                                        className="w-full px-2.5 py-1.5 text-xs font-semibold bg-white border border-gray-300 rounded-md focus:ring-2 focus:ring-emerald-500 outline-none"
                                                    >
                                                        <option value="">-- Select Leave Type --</option>
                                                        {getActiveCompanyLeaveTypes().map((lt: any) => {
                                                            const li = getLeaveTypeQuotaInfo(approvalModalLeave, Number(lt.pr_leave_type_id));
                                                            return (
                                                                <option key={lt.pr_leave_type_id} value={String(lt.pr_leave_type_id)}>
                                                                    {li.name} ({li.isPaid ? `Paid • ${li.usableLimit.toFixed(1)}d left` : 'Unpaid'})
                                                                </option>
                                                            );
                                                        })}
                                                    </select>
                                                </div>
                                                <div className="col-span-3">
                                                    <input
                                                        type="number"
                                                        step="0.5"
                                                        min="0.5"
                                                        max={approvalValidation.targetDays}
                                                        value={row.days}
                                                        onChange={(e) => {
                                                            const val = e.target.value;
                                                            setSplitRows((prev) =>
                                                                prev.map((r, i) => (i === idx ? { ...r, days: val } : r))
                                                            );
                                                        }}
                                                        placeholder="Days"
                                                        className={`w-full px-2.5 py-1.5 text-xs font-bold bg-white border rounded-md focus:ring-2 outline-none tabular-nums ${
                                                            overLimit ? 'border-red-400 text-red-700 focus:ring-red-400' : 'border-gray-300 text-gray-900 focus:ring-emerald-500'
                                                        }`}
                                                    />
                                                </div>
                                                <div className="col-span-2 text-right text-[10.5px] font-semibold">
                                                    {info ? (
                                                        info.isPaid ? (
                                                            <span className={overLimit ? 'text-red-600 font-bold' : 'text-emerald-700'}>
                                                                Max {info.usableLimit.toFixed(1)}d
                                                            </span>
                                                        ) : (
                                                            <span className="text-amber-700">Unpaid</span>
                                                        )
                                                    ) : (
                                                        <span className="text-gray-400">-</span>
                                                    )}
                                                </div>
                                                <div className="col-span-1 text-right">
                                                    {splitRows.length > 1 && (
                                                        <button
                                                            type="button"
                                                            onClick={() => setSplitRows((prev) => prev.filter((_, i) => i !== idx))}
                                                            className="text-red-500 hover:text-red-700 font-bold text-xs px-1 cursor-pointer"
                                                            title="Remove row"
                                                        >
                                                            ✕
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })}

                                    {/* Summary Strip */}
                                    <div className="flex items-center justify-between pt-2 px-1 text-xs border-t border-gray-200 tabular-nums">
                                        <span className="text-gray-600 font-medium">
                                            Requested: <strong className="text-gray-900">{approvalValidation.targetDays}d</strong>
                                        </span>
                                        <span className={`font-bold ${Math.abs(approvalValidation.totalAssigned - approvalValidation.targetDays) < 0.001 ? 'text-emerald-700' : 'text-red-600'}`}>
                                            Assigned: {approvalValidation.totalAssigned}d / {approvalValidation.targetDays}d
                                        </span>
                                    </div>
                                </div>
                            </div>

                            {/* Hard Validation Warning Box + 1-Click Auto-Split Helper */}
                            {approvalValidation.errors.length > 0 && (
                                <div className="p-3.5 bg-red-50 border border-red-200 rounded-xl text-red-700 text-xs space-y-2">
                                    <div className="flex items-start gap-2">
                                        <AlertTriangle className="w-5 h-5 text-red-500 shrink-0 mt-0.5" />
                                        <div className="space-y-1 flex-1">
                                            <div className="font-bold text-red-800">Cannot Approve — Please fix the following:</div>
                                            <ul className="list-disc pl-4 space-y-0.5">
                                                {approvalValidation.errors.map((errMsg, i) => (
                                                    <li key={i}>{errMsg}</li>
                                                ))}
                                            </ul>
                                        </div>
                                    </div>
                                    {approvalValidation.canAutoSplit && (
                                        <div className="pt-1 pl-7">
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    const auto = approvalValidation.canAutoSplit!;
                                                    setSplitRows((prev) => {
                                                        const next: Array<{ key: string; pr_leave_type_id: string; days: string }> = [];
                                                        prev.forEach((r, i) => {
                                                            if (i === auto.rowIdx) {
                                                                if (auto.cappedDays > 0) {
                                                                    next.push({ ...r, days: String(auto.cappedDays) });
                                                                }
                                                            } else {
                                                                next.push(r);
                                                            }
                                                        });
                                                        next.push({
                                                            key: `row-auto-unpaid-${Date.now()}`,
                                                            pr_leave_type_id: auto.unpaidId,
                                                            days: String(auto.excessDays),
                                                        });
                                                        return next;
                                                    });
                                                }}
                                                className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-[11px] font-bold shadow-xs cursor-pointer"
                                            >
                                                Auto-Split: {approvalValidation.canAutoSplit.cappedDays > 0 ? `${approvalValidation.canAutoSplit.cappedDays}d ${approvalValidation.canAutoSplit.typeName} + ` : ''}{approvalValidation.canAutoSplit.excessDays}d {approvalValidation.canAutoSplit.unpaidName}
                                            </button>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>

                        {/* Modal Footer */}
                        <div className="bg-gray-50 px-6 py-3.5 border-t border-gray-200 flex justify-end gap-2.5">
                            <button
                                type="button"
                                onClick={() => setApprovalModalLeave(null)}
                                disabled={actionLoading}
                                className="px-4 py-2 text-xs font-semibold text-gray-700 bg-white hover:bg-gray-100 border border-gray-300 rounded-lg transition-colors cursor-pointer"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={handleConfirmSplitApproval}
                                disabled={actionLoading || !approvalValidation.isValid}
                                className="px-5 py-2 text-xs font-bold text-white bg-green-600 hover:bg-green-700 disabled:bg-gray-400 disabled:cursor-not-allowed rounded-lg transition-colors shadow-sm flex items-center gap-1.5 cursor-pointer"
                            >
                                {actionLoading ? (
                                    <span>Processing Approval...</span>
                                ) : (
                                    <>
                                        <CheckCircle2 className="w-4 h-4" />
                                        Confirm &amp; Approve Leave
                                    </>
                                )}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Edit Leave Request Modal (matching Mobile rules) */}
            {editModalLeave && (
                <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
                    <div className="bg-white rounded-2xl shadow-xl border border-gray-200 w-full max-w-md overflow-hidden">
                        <div className="px-5 py-4 bg-blue-600 text-white flex items-center justify-between">
                            <div>
                                <h3 className="text-base font-bold">Edit Leave Request</h3>
                                <p className="text-xs text-blue-100 mt-0.5">
                                    {(editModalLeave as any).pr_employee_name || [editModalLeave.pr_first_name, editModalLeave.pr_last_name].filter(Boolean).join(' ') || `Employee #${editModalLeave.pr_employee_id}`} · Requested: {editModalLeave.pr_total_days} day(s) → Approving: {editComputedDays} day(s)
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => !editSaving && setEditModalLeave(null)}
                                className="text-blue-100 hover:text-white text-lg font-bold p-1"
                            >
                                ✕
                            </button>
                        </div>

                        <div className="p-5 space-y-4 text-sm">
                            {/* Approve Days Stepper (Capped to requested days, supports 0.5 Half Day) */}
                            <div className="bg-gray-50 border border-gray-200 rounded-xl p-3 flex items-center justify-between gap-3">
                                <div>
                                    <div className="text-xs font-bold text-gray-800">Approve Days</div>
                                    <div className="text-[11px] text-gray-500">Adjust days (max {editWholeRequested})</div>
                                </div>
                                <div className="flex items-center gap-2">
                                    <button
                                        type="button"
                                        disabled={editComputedDays <= 0.5}
                                        onClick={() => {
                                            if (editComputedDays === 1 && editFromDate === editToDate) {
                                                setEditDuration('Half Day (Forenoon)');
                                            } else {
                                                const nextDays = Math.max(1, Math.floor(editComputedDays) - 1);
                                                setEditToDate(computeToDateForEditDays(editFromDate, nextDays));
                                                setEditDuration('Full Day');
                                            }
                                        }}
                                        className="w-8 h-8 rounded-lg border border-blue-200 bg-blue-50 text-blue-700 font-bold disabled:opacity-40"
                                    >
                                        -
                                    </button>
                                    <span className="min-w-[48px] text-center text-xs font-bold text-gray-900 bg-white border border-gray-300 rounded-lg py-1.5 px-2">
                                        {editComputedDays} d
                                    </span>
                                    <button
                                        type="button"
                                        disabled={editComputedDays >= editWholeRequested}
                                        onClick={() => {
                                            if (editComputedDays < 1) {
                                                setEditDuration('Full Day');
                                            } else {
                                                const nextDays = Math.min(editWholeRequested, Math.max(1, Math.ceil(editComputedDays) + 1));
                                                setEditToDate(computeToDateForEditDays(editFromDate, nextDays));
                                                setEditDuration('Full Day');
                                            }
                                        }}
                                        className="w-8 h-8 rounded-lg border border-blue-200 bg-blue-50 text-blue-700 font-bold disabled:opacity-40"
                                    >
                                        +
                                    </button>
                                </div>
                            </div>

                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs font-semibold text-gray-700 mb-1">From Date</label>
                                    <input
                                        type="date"
                                        value={editFromDate}
                                        onChange={(e) => {
                                            const val = e.target.value;
                                            if (computeEditDays(val, editToDate, editDuration) <= editWholeRequested || val > editFromDate) {
                                                setEditFromDate(val);
                                                if (val > editToDate) setEditToDate(val);
                                            }
                                        }}
                                        className="w-full px-3 py-2 text-xs border border-gray-300 rounded-lg"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-semibold text-gray-700 mb-1">To Date</label>
                                    <input
                                        type="date"
                                        value={editToDate}
                                        min={editFromDate}
                                        onChange={(e) => {
                                            const val = e.target.value;
                                            if (computeEditDays(editFromDate, val, editDuration) <= editWholeRequested) {
                                                setEditToDate(val);
                                            }
                                        }}
                                        className="w-full px-3 py-2 text-xs border border-gray-300 rounded-lg"
                                    />
                                </div>
                            </div>

                            {editFromDate === editToDate && editComputedDays > 0 && (
                                <div className="grid grid-cols-3 gap-2">
                                    {(['Full Day', 'Half Day (Forenoon)', 'Half Day (Afternoon)'] as const).map((opt) => (
                                        <button
                                            key={opt}
                                            type="button"
                                            onClick={() => setEditDuration(opt)}
                                            className={`py-2 px-2 text-xs font-semibold rounded-lg border transition-colors ${
                                                editDuration === opt
                                                    ? 'bg-blue-600 text-white border-blue-600'
                                                    : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
                                            }`}
                                        >
                                            {opt === 'Full Day' ? 'Full' : opt.includes('Forenoon') ? '1st Half' : '2nd Half'}
                                        </button>
                                    ))}
                                </div>
                            )}

                            <div className="flex items-center justify-end gap-2 pt-2 border-t border-gray-100">
                                <button
                                    type="button"
                                    disabled={editSaving || editComputedDays <= 0}
                                    onClick={() => handleSaveEditedLeave(false)}
                                    className="px-4 py-2 text-xs font-semibold text-gray-700 bg-white hover:bg-gray-100 border border-gray-300 rounded-lg disabled:opacity-50"
                                >
                                    Save Only
                                </button>
                                <button
                                    type="button"
                                    disabled={editSaving || editComputedDays <= 0}
                                    onClick={() => handleSaveEditedLeave(true)}
                                    className="px-4 py-2 text-xs font-bold text-white bg-green-600 hover:bg-green-700 rounded-lg disabled:opacity-50"
                                >
                                    {editSaving ? 'Saving...' : 'Save & Approve'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* ========================================================= */}
            {/* 2. REJECTION REMARKS MODAL */}
            {/* ========================================================= */}
            {rejectionModalLeave && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs animate-in fade-in">
                    <div className="bg-white rounded-2xl shadow-2xl border border-gray-200 max-w-md w-full overflow-hidden flex flex-col">
                        <div className="bg-red-600 px-6 py-4 text-white flex items-center justify-between">
                            <div className="flex items-center gap-2">
                                <XCircle className="w-6 h-6 text-red-100" />
                                <div>
                                    <h3 className="font-extrabold text-base">Reject Leave Request</h3>
                                    <p className="text-xs text-red-100">Specify reason for leave rejection</p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setRejectionModalLeave(null)}
                                className="text-red-100 hover:text-white text-lg font-bold p-1"
                            >
                                ✕
                            </button>
                        </div>

                        <div className="p-6 space-y-4 text-sm">
                            <p className="text-gray-700 font-medium">
                                Are you sure you want to reject the leave request for{' '}
                                <span className="font-bold text-gray-900">
                                    {getEmployeeDisplayName(rejectionModalLeave)}
                                </span>{' '}
                                ({rejectionModalLeave.pr_leave_name}, {rejectionModalLeave.pr_total_days} Day(s))?
                            </p>

                            <div>
                                <label htmlFor="rejection-reason-notes" className="block text-xs font-semibold text-gray-700 mb-1.5">
                                    Rejection Remarks / Reason (Optional):
                                </label>
                                <textarea
                                    id="rejection-reason-notes"
                                    rows={3}
                                    placeholder="Enter reason for rejection (e.g. operational urgency, duplicate request)..."
                                    value={rejectionReasonText}
                                    onChange={(e) => setRejectionReasonText(e.target.value)}
                                    className="w-full p-2.5 border border-gray-300 rounded-lg text-sm outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500"
                                />
                            </div>
                        </div>

                        <div className="bg-gray-50 px-6 py-3.5 border-t border-gray-200 flex justify-end gap-2.5">
                            <button
                                type="button"
                                onClick={() => setRejectionModalLeave(null)}
                                disabled={actionLoading}
                                className="px-4 py-2 text-xs font-semibold text-gray-700 bg-white hover:bg-gray-100 border border-gray-300 rounded-lg transition-colors"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={() => handleUpdateStatus(rejectionModalLeave.pr_leave_request_id, 'REJECTED', rejectionReasonText)}
                                disabled={actionLoading}
                                className="px-5 py-2 text-xs font-bold text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors shadow-sm flex items-center gap-1.5"
                            >
                                {actionLoading ? 'Processing...' : 'Confirm Rejection'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* ========================================================= */}
            {/* 3. ALL LEAVE BALANCES OVERVIEW DRAWER / MODAL */}
            {/* ========================================================= */}
            {viewingEntitlementsEmp && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs animate-in fade-in">
                    <div className="bg-white rounded-2xl shadow-2xl border border-gray-200 max-w-lg w-full overflow-hidden flex flex-col max-h-[85vh]">
                        <div className="bg-purple-700 px-6 py-4 text-white flex items-center justify-between">
                            <div className="flex items-center gap-2.5">
                                <Layers className="w-5 h-5 text-purple-200" />
                                <div>
                                    <h3 className="font-extrabold text-base">Employee Leave Entitlements</h3>
                                    <p className="text-xs text-purple-200">
                                        {getEmployeeDisplayName(viewingEntitlementsEmp)} ({viewingEntitlementsEmp.pr_employee_id})
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setViewingEntitlementsEmp(null)}
                                className="text-purple-200 hover:text-white text-lg font-bold p-1"
                            >
                                ✕
                            </button>
                        </div>

                        <div className="p-6 overflow-y-auto space-y-4">
                            <p className="text-xs text-gray-500">
                                Breakdown of yearly leave quotas configured during employee creation / master setup:
                            </p>
                            <div className="border border-gray-200 rounded-xl overflow-hidden">
                                <table className="w-full text-left text-xs">
                                    <thead className="bg-gray-100 border-b border-gray-200 font-bold text-gray-700 uppercase">
                                        <tr>
                                            <th className="p-2.5">Leave Type</th>
                                            <th className="p-2.5">Condition</th>
                                            <th className="p-2.5 text-center">Allocated</th>
                                            <th className="p-2.5 text-center">Used</th>
                                            <th className="p-2.5 text-right">Available</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-200">
                                        {viewingEntitlementsEmp.all_entitlements?.map(ent => (
                                            <tr key={ent.pr_leave_type_id} className="hover:bg-gray-50">
                                                <td className="p-2.5 font-bold text-gray-900">
                                                    {ent.pr_leave_name}
                                                    <span className="text-[10px] text-gray-400 font-normal ml-1">({ent.pr_leave_code})</span>
                                                </td>
                                                <td className="p-2.5">
                                                    {ent.pr_is_paid ? (
                                                        <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                                                            PAID
                                                        </span>
                                                    ) : (
                                                        <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                                                            UNPAID
                                                        </span>
                                                    )}
                                                </td>
                                                <td className="p-2.5 text-center font-medium text-gray-700">
                                                    {ent.pr_total_allocated}
                                                </td>
                                                <td className="p-2.5 text-center text-gray-600 font-medium">
                                                    {ent.pr_used}
                                                </td>
                                                <td className="p-2.5 text-right font-extrabold text-emerald-700 text-sm">
                                                    {ent.pr_balance}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>

                        <div className="bg-gray-50 px-6 py-3 border-t border-gray-200 flex justify-end">
                            <button
                                type="button"
                                onClick={() => setViewingEntitlementsEmp(null)}
                                className="px-4 py-1.5 text-xs font-semibold text-gray-700 bg-white hover:bg-gray-100 border border-gray-300 rounded-lg transition-colors"
                            >
                                Close
                            </button>
                        </div>
                    </div>
                </div>
            )}
            {/* ========================================================= */}
            {/* 4. RECORD LEAVE FOR EMPLOYEE MODAL (MANAGER/ADMIN ENTRY)  */}
            {/* ========================================================= */}
            {isRecordModalOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs animate-in fade-in overflow-y-auto">
                    <div className="bg-white rounded-2xl shadow-2xl border border-gray-200 max-w-lg w-full overflow-hidden flex flex-col my-8">
                        {/* Modal Header */}
                        <div className="bg-blue-600 px-6 py-4 text-white flex items-center justify-between">
                            <div className="flex items-center gap-2.5">
                                <Calendar className="w-5 h-5 text-blue-100" />
                                <div>
                                    <h3 className="font-extrabold text-base">Record Leave for Employee</h3>
                                    <p className="text-xs text-blue-100">
                                        Enter employee leave with Paid/Unpaid selection & custom leave categories.
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setIsRecordModalOpen(false)}
                                className="text-blue-100 hover:text-white text-lg font-bold p-1"
                            >
                                ✕
                            </button>
                        </div>

                        {/* Modal Body */}
                        <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
                            {/* Employee Selection */}
                            <div>
                                <label htmlFor="record-employee-id" className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                                    Select Employee *
                                </label>
                                {employeesList.length > 5 && (
                                    <input
                                        type="text"
                                        placeholder="Filter by name or code..."
                                        value={recordEmpSearch}
                                        onChange={(e) => setRecordEmpSearch(e.target.value)}
                                        className="w-full mb-1.5 px-3 py-1.5 text-xs border border-gray-300 rounded-lg outline-none focus:border-blue-500"
                                    />
                                )}
                                <select
                                    id="record-employee-id"
                                    value={recordEmployeeId}
                                    onChange={(e) => setRecordEmployeeId(e.target.value)}
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-semibold outline-none focus:border-blue-500 bg-white"
                                >
                                    <option value="" disabled>Choose Employee...</option>
                                    {employeesList
                                        .filter(emp => {
                                            if (!recordEmpSearch) return true;
                                            return matchesEmployeeFilter(emp, recordEmpSearch);
                                        })
                                        .map((emp) => {
                                            const id = String(emp.id || emp.pr_employee_id);
                                            return (
                                                <option key={id} value={id}>
                                                    {emp.pr_employee_id ? `[${emp.pr_employee_id}] ` : ''}
                                                    {getEmployeeDisplayName(emp)}
                                                    {emp.pr_department_name ? ` (${emp.pr_department_name})` : ''}
                                                </option>
                                            );
                                        })}
                                </select>
                            </div>

                            {/* Paid / Unpaid Condition Selector */}
                            <div className="bg-gray-50 border border-gray-200 rounded-xl p-3.5 space-y-2">
                                <span className="block text-xs font-bold text-gray-700 uppercase tracking-wider">
                                    Pay Condition *
                                </span>
                                <div className="grid grid-cols-2 gap-2">
                                    <button
                                        type="button"
                                        onClick={() => setRecordLeavePayType('PAID')}
                                        className={`py-2 px-3 rounded-lg text-xs font-extrabold flex items-center justify-center gap-2 border transition-all ${
                                            recordLeavePayType === 'PAID'
                                                ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                                                : 'bg-white text-emerald-800 border-emerald-300 hover:bg-emerald-50'
                                        }`}
                                    >
                                        <span className={`w-2 h-2 rounded-full ${recordLeavePayType === 'PAID' ? 'bg-white' : 'bg-emerald-500'}`} />
                                        <span>Paid Leave</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setRecordLeavePayType('UNPAID')}
                                        className={`py-2 px-3 rounded-lg text-xs font-extrabold flex items-center justify-center gap-2 border transition-all ${
                                            recordLeavePayType === 'UNPAID'
                                                ? 'bg-amber-600 text-white border-amber-600 shadow-xs'
                                                : 'bg-white text-amber-800 border-amber-300 hover:bg-amber-50'
                                        }`}
                                    >
                                        <span className={`w-2 h-2 rounded-full ${recordLeavePayType === 'UNPAID' ? 'bg-white' : 'bg-amber-500'}`} />
                                        <span>Unpaid Leave (LOP)</span>
                                    </button>
                                </div>
                                <p className="text-[11px] text-gray-500">
                                    {recordLeavePayType === 'PAID'
                                        ? '✓ Employee will receive full pay. Deducts from yearly paid entitlement quota.'
                                        : '⚠ Loss of Pay (LOP) deduction will apply during salary calculation.'}
                                </p>
                            </div>

                            {/* Leave Type Dropdown with Add Custom */}
                            <div>
                                <div className="flex items-center justify-between mb-1">
                                    <label htmlFor="record-leave-type-select" className="text-xs font-bold text-gray-700 uppercase tracking-wider">
                                        Leave Type / Category *
                                    </label>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setRecordShowCustomInput(!recordShowCustomInput);
                                            setRecordCustomInputText('');
                                        }}
                                        className="text-xs font-bold text-blue-600 hover:text-blue-800 underline underline-offset-2"
                                    >
                                        + Add Custom
                                    </button>
                                </div>

                                <select
                                    id="record-leave-type-select"
                                    value={recordShowCustomInput ? '__ADD_CUSTOM__' : recordLeaveType}
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        if (val === '__ADD_CUSTOM__') {
                                            setRecordShowCustomInput(true);
                                            setRecordLeaveType('__ADD_CUSTOM__');
                                        } else {
                                            setRecordLeaveType(val);
                                            setRecordShowCustomInput(false);
                                        }
                                    }}
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-semibold outline-none focus:border-blue-500 bg-white"
                                >
                                    <option value="" disabled>
                                        {allRecordLeaveOptions.length === 0
                                            ? 'No leave balance available for this employee'
                                            : 'Select Leave Type...'}
                                    </option>
                                    {allRecordLeaveOptions.map((opt) => (
                                        <option key={opt} value={opt}>
                                            {opt}
                                        </option>
                                    ))}
                                    <option value="__ADD_CUSTOM__" className="font-bold text-blue-600 bg-blue-50">
                                        + Add Custom Category...
                                    </option>
                                </select>

                                {/* Live Available Quota Badge for Selected Leave Type */}
                                {(() => {
                                    const matchedEnt = recordEmpEntitlements.find(e => 
                                        (e.pr_leave_name || '').trim().toLowerCase() === (recordLeaveType || '').trim().toLowerCase()
                                    );
                                    if (!matchedEnt) return null;
                                    const alloc = Number(matchedEnt.pr_total_allocated || 0);
                                    const used = Number(matchedEnt.pr_used || 0);
                                    const bal = Number(matchedEnt.pr_balance !== undefined && matchedEnt.pr_balance !== null ? matchedEnt.pr_balance : (alloc - used));
                                    return (
                                        <div className="mt-2 p-2 bg-blue-50/60 border border-blue-200 rounded-lg flex items-center justify-between text-xs">
                                            <span className="text-gray-600">
                                                Yearly Quota: <strong className="text-gray-900">{alloc.toFixed(1)}d</strong> • Already Used: <strong className="text-gray-800">{used.toFixed(1)}d</strong>
                                            </span>
                                            <span className="text-gray-600">
                                                Available: <strong className={bal <= 0 ? 'text-red-600 font-extrabold' : 'text-emerald-700 font-extrabold'}>{bal.toFixed(1)}d</strong>
                                            </span>
                                        </div>
                                    );
                                })()}

                                {/* Custom Leave Type Inline Creator */}
                                {recordShowCustomInput && (
                                    <div className="mt-2.5 p-3 bg-blue-50/70 border border-blue-200 rounded-lg shadow-xs space-y-2">
                                        <label htmlFor="record-custom-type-input" className="block text-xs font-bold text-blue-900">
                                            Enter Custom Leave Category:
                                        </label>
                                        <div className="flex items-center gap-2">
                                            <input
                                                id="record-custom-type-input"
                                                type="text"
                                                value={recordCustomInputText}
                                                onChange={(e) => setRecordCustomInputText(e.target.value)}
                                                placeholder="e.g. Bereavement, Maternity, Paternity, Study..."
                                                className="flex-1 px-3 py-1.5 text-xs border border-gray-300 rounded-md outline-none focus:border-blue-500"
                                                onKeyDown={(e) => {
                                                    if (e.key === 'Enter') {
                                                        e.preventDefault();
                                                        handleAddRecordCustomType();
                                                    }
                                                }}
                                            />
                                            <button
                                                type="button"
                                                onClick={handleAddRecordCustomType}
                                                disabled={!recordCustomInputText.trim()}
                                                className="px-3 py-1.5 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-md shadow-xs transition-colors"
                                            >
                                                Add
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setRecordShowCustomInput(false);
                                                    setRecordCustomInputText('');
                                                }}
                                                className="px-2.5 py-1.5 text-xs font-medium text-gray-600 hover:text-gray-800 bg-gray-100 hover:bg-gray-200 rounded-md"
                                            >
                                                Cancel
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>

                            {/* Dates & Duration Grid */}
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label htmlFor="record-from-date" className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                                        From Date *
                                    </label>
                                    <input
                                        id="record-from-date"
                                        type="date"
                                        min="1900-01-01"
                                        max="9999-12-31"
                                        value={recordFromDate}
                                        onChange={(e) => handleRecordFromDateChange(e.target.value)}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-semibold outline-none focus:border-blue-500"
                                    />
                                </div>
                                <div>
                                    <label htmlFor="record-to-date" className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                                        To Date *
                                    </label>
                                    <input
                                        id="record-to-date"
                                        type="date"
                                        min={recordFromDate || "1900-01-01"}
                                        max="9999-12-31"
                                        value={recordToDate}
                                        onChange={(e) => handleRecordToDateChange(e.target.value)}
                                        onBlur={(e) => {
                                            const val = e.target.value;
                                            if (val && /^\d{4}-\d{2}-\d{2}$/.test(val)) {
                                                if (recordFromDate && val < recordFromDate) {
                                                    void showAlert('To Date cannot be earlier than From Date.', 'alert');
                                                    setRecordToDate(recordFromDate);
                                                }
                                            }
                                        }}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-semibold outline-none focus:border-blue-500"
                                    />
                                </div>
                            </div>

                            {/* Predefined Week-off or Holiday Warning Banner */}
                            {(() => {
                                const fromPre = getPredefinedDateInfo(recordFromDate);
                                const toPre = recordFromDate !== recordToDate ? getPredefinedDateInfo(recordToDate) : null;
                                if (!fromPre && !toPre) return null;
                                return (
                                    <div className="bg-red-50 border border-red-200 rounded-lg p-2.5 text-xs text-red-700 flex items-start gap-2">
                                        <span className="font-bold text-sm">⚠️</span>
                                        <div>
                                            {fromPre && (
                                                <p><span className="font-semibold">{recordFromDate === recordToDate ? 'Selected Date' : 'From Date'} ({recordFromDate}):</span> {fromPre.label}</p>
                                            )}
                                            {toPre && (
                                                <p><span className="font-semibold">To Date ({recordToDate}):</span> {toPre.label}</p>
                                            )}
                                            <p className="mt-1 font-semibold text-red-600">Leave cannot be applied for predefined Week-offs or Holidays.</p>
                                        </div>
                                    </div>
                                );
                            })()}

                            {/* Duration & Total Days Summary */}
                            <div className="grid grid-cols-2 gap-3 items-center">
                                <div>
                                    <label htmlFor="record-duration-select" className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                                        Duration *
                                    </label>
                                    <select
                                        id="record-duration-select"
                                        value={recordDuration}
                                        onChange={(e) => setRecordDuration(e.target.value)}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-semibold outline-none focus:border-blue-500 bg-white"
                                    >
                                        <option value="Full Day">Full Day</option>
                                        <option value="First Half">First Half</option>
                                        <option value="Second Half">Second Half</option>
                                    </select>
                                </div>
                                <div>
                                    <span className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                                        Calculated Days
                                    </span>
                                    <div className="px-3 py-2 bg-blue-50 border border-blue-200 rounded-lg text-sm font-extrabold text-blue-700 text-center">
                                        {recordTotalDays} Day{recordTotalDays > 1 ? 's' : ''}
                                    </div>
                                </div>
                            </div>

                            {/* Reason / Remarks */}
                            <div>
                                <label htmlFor="record-reason-notes" className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                                    Reason / Manager Notes
                                </label>
                                <textarea
                                    id="record-reason-notes"
                                    value={recordReason}
                                    onChange={(e) => setRecordReason(e.target.value)}
                                    rows={2}
                                    placeholder="Enter leave reason or approval remarks..."
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm outline-none focus:border-blue-500"
                                />
                            </div>
                        </div>

                        {/* Modal Footer Actions */}
                        <div className="bg-gray-50 px-6 py-3.5 border-t border-gray-200 flex items-center justify-between gap-2">
                            <button
                                type="button"
                                onClick={() => setIsRecordModalOpen(false)}
                                className="px-4 py-2 text-xs font-semibold text-gray-700 bg-white hover:bg-gray-100 border border-gray-300 rounded-lg transition-colors"
                            >
                                Cancel
                            </button>
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => handleRecordSubmit('PENDING')}
                                    disabled={recordSubmitting}
                                    className="px-4 py-2 text-xs font-bold text-gray-800 bg-gray-200 hover:bg-gray-300 rounded-lg transition-colors disabled:opacity-50"
                                >
                                    Submit as Pending
                                </button>
                                <button
                                    type="button"
                                    onClick={() => handleRecordSubmit('APPROVED')}
                                    disabled={recordSubmitting}
                                    className="px-4 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors shadow-xs flex items-center gap-1.5 disabled:opacity-50"
                                >
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    {recordSubmitting ? 'Recording...' : 'Record & Approve'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
