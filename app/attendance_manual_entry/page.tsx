'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { useModal } from '@/components/ModalProvider';
import InputFocusFix from "@/components/InputFocusFix";
import { focusOnPrimary } from "@/lib/utils/fixInputFocus";
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from "@/app/utils/authHelper";
import { matchesEmployeeFilter, getEmployeeDisplayName } from "@/lib/utils/employeeFilter";

const get24HourTime = (time12h: string, ampm: string): string => {
    if (!time12h) return "";
    const parts = time12h.split(":");
    let hours = Number.parseInt(parts[0], 10);
    const minutes = parts[1] || "00";
    if (Number.isNaN(hours)) return "";

    if (ampm === "PM" && hours < 12) {
        hours += 12;
    } else if (ampm === "AM" && hours === 12) {
        hours = 0;
    }

    const strHours = hours < 10 ? `0${hours}` : hours.toString();
    const strMinutes = minutes.padStart(2, "0").slice(0, 2);
    return `${strHours}:${strMinutes}`;
};

const parse24HourTime = (time24h: string): { time12h: string, ampm: string } => {
    if (!time24h) return { time12h: "09:00", ampm: "AM" };
    const parts = time24h.split(":");
    let hours = Number.parseInt(parts[0], 10);
    const minutes = parts[1] || "00";
    if (Number.isNaN(hours)) return { time12h: "09:00", ampm: "AM" };

    const ampm = hours >= 12 ? "PM" : "AM";
    hours = hours % 12;
    hours = hours ? hours : 12; // hour '0' should be '12'
    const strHours = hours < 10 ? `0${hours}` : hours.toString();
    const strMinutes = minutes.padStart(2, "0").slice(0, 2);
    return { time12h: `${strHours}:${strMinutes}`, ampm };
};

const formatTimeTo12Hour = (timeStr: string | null | undefined): string => {
    if (!timeStr) return "-";
    if (timeStr.includes("AM") || timeStr.includes("PM")) return timeStr;
    const parts = timeStr.includes(" ") ? timeStr.split(" ")[1].split(":") : timeStr.split(":");
    if (parts.length < 2) return timeStr;
    let hours = Number.parseInt(parts[0], 10);
    const minutes = parts[1];
    if (Number.isNaN(hours)) return timeStr;
    const ampm = hours >= 12 ? "PM" : "AM";
    hours = hours % 12;
    hours = hours ? hours : 12; // hour '0' should be '12'
    const strHours = hours < 10 ? `0${hours}` : hours.toString();
    return `${strHours}:${minutes} ${ampm}`;
};

const normalizeShiftDetail = (detail: string | null | undefined, shiftStart?: string | null, shiftEnd?: string | null): string => {
    if (!detail) return '';
    let res = detail
        .replace(/Shift\s+(\d{1,2}:\d{2})(?::\d{2})?\s*AM\s*-\s*0?6:30\s*PM/gi, 'Shift $1 - 18:30')
        .replace(/Shift\s+(\d{1,2}:\d{2})(?::\d{2})?\s*AM\s*-\s*0?5:30\s*PM/gi, 'Shift $1 - 17:30')
        .replace(/Shift\s+(\d{1,2}:\d{2})(?::\d{2})?\s*-\s*(\d{1,2}:\d{2}):\d{2}/gi, 'Shift $1 - $2')
        .replace(/Shift\s+(\d{1,2}:\d{2}):\d{2}\s*-\s*(\d{1,2}:\d{2})/gi, 'Shift $1 - $2');

    if (shiftStart && shiftEnd) {
        const s = shiftStart.slice(0, 5);
        const e = shiftEnd.slice(0, 5);
        res = res.replace(/Shift\s+\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}/gi, `Shift ${s} - ${e}`);
    }
    return res;
};

const STANDARD_LEAVE_CATEGORIES = [
    'Casual Leave (CL)',
    'Sick Leave (SL)',
    'Earned Leave (EL)',
    'Personal Leave (PL)',
    'On Duty (OD)',
    'Festivals',
    'Saturday',
    'Sunday',
    'Weekend',
    'General',
    'Emergency',
    'Comp Ops',
    'Other',
];

interface Employee {
    id: number;
    pr_employee_id: number;
    pr_first_name: string;
    pr_last_name: string;
    pr_employee_code: string;
    pr_department_id?: number | null;
    effective_department_id?: number | null;
    pr_subcategory_id?: number | null;
    pr_designation_id?: number | null;
}

interface Company {
    pr_company_id: number;
    pr_company_name: string;
    pr_full_day_hours?: number | string;
}

interface AttendanceHistoryRow {
    pr_attendance_id: number;
    pr_employee_id: number;
    date: string;
    checkIn: string | null;
    checkOut: string | null;
    workHours: string;
    otHours: string;
    status: string;
    attendanceDetail: string;
    pr_is_late: number;
    pr_is_early_exit: number;
    shiftStart: string | null;
    shiftEnd: string | null;
    shiftGraceIn: number;
    shiftGraceOut: number;
    pr_first_name: string;
    pr_last_name: string;
    pr_employee_code: string;
    pr_business_id: number;
    pr_department_name?: string;
    holidayName?: string;
}

interface AttendanceData {
    pr_attendance_id?: number;
    pr_check_in: string | null;
    pr_check_out: string | null;
    pr_work_hours: number;
    pr_full_day_hours: number;
    pr_overtime_hours: string;
    pr_status: string;
    pr_attendance_detail: string;
    pr_is_late: number;
    pr_is_early_exit: number;
    pr_late_occurrence_count: string | null;
    pr_early_exit_occurrence_count: string | null;
    pr_permission_usage_count: string | null;
    shiftStart?: string;
    shiftEnd?: string;
    sessions?: { check_in: string | null; check_out: string | null }[];
    permission?: any;
}

export default function ManualAttendanceEntryPage() {
    const { hasPermission } = usePermissions();
    const { showAlert, showConfirm } = useModal();
    const router = useRouter();

    useEffect(() => {
        if (typeof window === 'undefined') return;

        const mainEl = document.getElementById('main-content');
        if (mainEl) {
            mainEl.scrollTop = 0;
        }
    }, []);

        const [companies, setCompanies] = useState<Company[]>([]);
    const [selectedCompanyId, setSelectedCompanyId] = useState<string>('');
    const [activeManualTab, setActiveManualTab] = useState<'entry' | 'records'>('entry');
    const [departments, setDepartments] = useState<any[]>([]);
    const [selectedDepartmentId, setSelectedDepartmentId] = useState<string>('');
    const [subdepartments, setSubdepartments] = useState<any[]>([]);
    const [selectedSubdepartmentId, setSelectedSubdepartmentId] = useState<string>('');
    const [designations, setDesignations] = useState<any[]>([]);
    const [selectedDesignationId, setSelectedDesignationId] = useState<string>('');
    const [employees, setEmployees] = useState<Employee[]>([]);
    const [selectedEmployeeIds, setSelectedEmployeeIds] = useState<string[]>([]);
    const [attendanceDate, setAttendanceDate] = useState<string>(new Date().toISOString().split('T')[0]);
    const [sessions, setSessions] = useState<{
        inVal: string;
        inAmPm: string;
        outVal: string;
        outAmPm: string;
    }[]>([{ inVal: '', inAmPm: 'AM', outVal: '', outAmPm: 'AM' }]);
    const [fullDayHours, setFullDayHours] = useState<number>(8);
    const [notes, setNotes] = useState<string>('');

    const [saving, setSaving] = useState(false);
    const [message, setMessage] = useState<{ type: 'success' | 'error' | 'info', text: string } | null>(null);
    const [existingAttendance, setExistingAttendance] = useState<AttendanceData | null>(null);
    const [searchTerm, setSearchTerm] = useState<string>('');
    const [isDropdownOpen, setIsDropdownOpen] = useState<boolean>(false);

    // States for Absent/Leave/OD/Holiday/Week-Off/Half-Day
    const [isAbsent, setIsAbsent] = useState<boolean>(false);
    const [isLeave, setIsLeave] = useState<boolean>(false);
    const [isOD, setIsOD] = useState<boolean>(false);
    const [isHoliday, setIsHoliday] = useState<boolean>(false);
    const [holidayName, setHolidayName] = useState<string>('');
    const [isWeekOff, setIsWeekOff] = useState<boolean>(false);
    const [isHalfDay, setIsHalfDay] = useState<boolean>(false);
    const [odReason, setOdReason] = useState<string>('');
    const [leaveType, setLeaveType] = useState<string>('');
    const [leaveTypes, setLeaveTypes] = useState<{ pr_leave_code: string; pr_leave_name: string }[]>([]);
    const [employeeEntitlements, setEmployeeEntitlements] = useState<any[]>([]);
    const [leavePayType, setLeavePayType] = useState<'PAID' | 'UNPAID'>('PAID');
    const [customLeaveTypeList, setCustomLeaveTypeList] = useState<string[]>([]);
    const [showCustomLeaveInput, setShowCustomLeaveInput] = useState<boolean>(false);
    const [customLeaveInputText, setCustomLeaveInputText] = useState<string>('');

    useEffect(() => {
        try {
            const saved = localStorage.getItem('payplus_custom_leave_types');
            if (saved) {
                const parsed = JSON.parse(saved);
                if (Array.isArray(parsed)) setCustomLeaveTypeList(parsed);
            }
        } catch { }
    }, []);

    const handleAddCustomLeaveType = (customName?: string) => {
        const nameToAdd = (customName || customLeaveInputText).trim();
        if (!nameToAdd) return;
        if (!customLeaveTypeList.includes(nameToAdd)) {
            const updated = [...customLeaveTypeList, nameToAdd];
            setCustomLeaveTypeList(updated);
            try {
                localStorage.setItem('payplus_custom_leave_types', JSON.stringify(updated));
            } catch { }
        }
        setLeaveType(nameToAdd);
        setCustomLeaveInputText('');
        setShowCustomLeaveInput(false);
    };

    // Load leave entitlements for selected employee (matching My Leave page)
    useEffect(() => {
        if (!selectedEmployeeIds || selectedEmployeeIds.length !== 1 || !selectedEmployeeIds[0]) {
            setEmployeeEntitlements([]);
            return;
        }
        const empId = selectedEmployeeIds[0];
        const year = attendanceDate ? new Date(attendanceDate).getFullYear() : new Date().getFullYear();
        authenticatedFetch(`/api/leave-entitlements?employeeId=${empId}&year=${year}`)
            .then(res => res.json())
            .then(data => {
                const ents = Array.isArray(data) ? data : data?.data || [];
                setEmployeeEntitlements(ents);
            })
            .catch(() => setEmployeeEntitlements([]));
    }, [selectedEmployeeIds, attendanceDate]);

    // Helper matching My Leave page: Check if leave limit has completed or exceeded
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

    const allAvailableLeaveOptions = useMemo(() => {
        const eligibleNames: string[] = [];
        const seen = new Set<string>();

        if (selectedEmployeeIds.length === 1 && employeeEntitlements.length > 0) {
            // Whatever the leave types are created to the employee that only need to show
            // If the limit has exceeded need to remove that from the leave types (same as in My Leave page)
            employeeEntitlements.forEach(e => {
                const name = (e.pr_leave_name || '').trim();
                if (name && !seen.has(name.toLowerCase())) {
                    seen.add(name.toLowerCase());
                    if (!isEntitlementExceededOrCompleted(e)) {
                        eligibleNames.push(name);
                    }
                }
            });
        } else if (selectedEmployeeIds.length === 0 || selectedEmployeeIds.length > 1) {
            leaveTypes.forEach(lt => {
                const name = (lt.pr_leave_name || '').trim();
                if (name && !seen.has(name.toLowerCase())) {
                    seen.add(name.toLowerCase());
                    eligibleNames.push(name);
                }
            });
        }

        // Include any custom leave categories already added
        customLeaveTypeList.forEach(c => {
            if (c && !seen.has(c.toLowerCase())) {
                seen.add(c.toLowerCase());
                eligibleNames.push(c);
            }
        });

        return eligibleNames;
    }, [selectedEmployeeIds, employeeEntitlements, leaveTypes, customLeaveTypeList]);

    // Keep leaveType synchronized
    useEffect(() => {
        if (selectedEmployeeIds.length === 1 && employeeEntitlements.length > 0) {
            const isCustom = customLeaveTypeList.includes(leaveType) || showCustomLeaveInput;
            if (!isCustom) {
                if (allAvailableLeaveOptions.length > 0) {
                    const match = allAvailableLeaveOptions.find(o => o.toLowerCase() === (leaveType || '').toLowerCase());
                    if (!match) {
                        setLeaveType(allAvailableLeaveOptions[0]);
                    }
                } else {
                    setLeaveType('');
                }
            }
        }
    }, [allAvailableLeaveOptions, employeeEntitlements, selectedEmployeeIds]);

    // History Report States
    const [historyAttendance, setHistoryAttendance] = useState<AttendanceHistoryRow[]>([]);
    const [loadingHistory, setLoadingHistory] = useState(false);
    const [historyStartDate, setHistoryStartDate] = useState<string>('');
    const [historyEndDate, setHistoryEndDate] = useState<string>('');
    const [historyStatus, setHistoryStatus] = useState<string>('');
    const [showDeleteModal, setShowDeleteModal] = useState(false);
    const [deleteLoading, setDeleteLoading] = useState(false);
    const [isUnlocked, setIsUnlocked] = useState(false);
    const [authPassword, setAuthPassword] = useState('');
    const [authError, setAuthError] = useState('');

    // Date-based Pagination States for Attendance Records Tab
    const [currentDatePageIndex, setCurrentDatePageIndex] = useState<number>(0);
    const [viewAllDates, setViewAllDates] = useState<boolean>(false);

    const { user } = usePermissions();
    const isOwner = useMemo(() => {
        if (!user) return false;
        const roleUpper = user.role?.toUpperCase();
        return user.userId === 1 || roleUpper === 'OWNER' || roleUpper === 'ADMIN';
    }, [user]);

    const handleUnlock = (e: React.FormEvent) => {
        e.preventDefault();
        // You can change the password here or make it dynamic
        if (authPassword === 'admin@123') {
            setIsUnlocked(true);
            setAuthError('');
        } else {
            setAuthError('Incorrect password. Please try again.');
        }
    };

    const formatTimeForDisplay = (timeString: string | null | undefined) => {
        if (!timeString) return "-";
        const clean = timeString.trim().split(" ")[0];
        const parts = clean.split(":");
        if (parts.length >= 2) {
            return `${parts[0].padStart(2, '0')}:${parts[1].padStart(2, '0')}`;
        }
        return timeString;
    };

    const formatHoursToHM = (hours: number | string | null | undefined) => {
        if (hours === null || hours === undefined || hours === '') return '-';
        const hrs = typeof hours === 'string' ? Number.parseFloat(hours) : hours;
        if (Number.isNaN(hrs) || hrs === 0) return '0m';

        const totalMinutes = Math.round(hrs * 60);
        const h = Math.floor(totalMinutes / 60);
        const m = totalMinutes % 60;

        if (h === 0) return `${m}m`;
        if (m === 0) return `${h}h`;
        return `${h}h ${m}m`;
    };

    const handleDeleteAttendance = async () => {
        if (!selectedCompanyId) {
            await showAlert('Please select a company first', 'error');
            return;
        }
        if (!historyStartDate && !historyEndDate && selectedEmployeeIds.length === 0) {
            await showAlert('Please set at least one filter (date range or employee) before deleting', 'error');
            return;
        }

        setDeleteLoading(true);
        try {
            const res = await authenticatedFetch('/api/attendance_manual_entry', {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    companyId: selectedCompanyId,
                    employeeId: selectedEmployeeIds.length === 1 ? selectedEmployeeIds[0] : undefined,
                    startDate: historyStartDate || undefined,
                    endDate: historyEndDate || undefined,
                    deleted_by: user?.userId || 'SYSTEM'
                })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.message);
            setMessage({ type: 'success', text: `✅ ${data.message}` });
            setShowDeleteModal(false);
            if (selectedEmployeeIds.length > 0 && historyStartDate && historyEndDate) {
                setHistoryAttendance([]);
            }
        } catch (err: any) {
            await showAlert('Delete failed: ' + err.message, 'error');
        } finally {
            setDeleteLoading(false);
        }
    };

    const getHolidayDisplayName = (row: any) => {
        if (row.holidayName) return row.holidayName;
        if (!row.attendanceDetail) return 'Holiday';
        let text = row.attendanceDetail.replace(/^(?:Manual Entry:\s*)?Holiday:?\s*/i, '').trim();
        if (text.endsWith(')')) {
            const pIdx = text.lastIndexOf('(');
            if (pIdx > 0) text = text.substring(0, pIdx).trim();
        }
        return text || 'Holiday';
    };

    const renderStatusBadge = (status: string) => {
        const upper = (status || '').toUpperCase();
        switch (upper) {
            case 'OD':
            case 'ON_DUTY':
                return (
                    <span className="bg-purple-100 text-purple-800 px-2.5 py-0.5 rounded-full font-bold border border-purple-300">
                        OD
                    </span>
                );
            case 'HOLIDAY':
                return (
                    <span className="bg-indigo-100 text-indigo-800 px-2.5 py-0.5 rounded-full font-bold border border-indigo-200">
                        HOLIDAY
                    </span>
                );
            case 'WEEK_OFF':
            case 'WO':
                return (
                    <span className="bg-blue-100 text-blue-800 px-2.5 py-0.5 rounded-full font-bold border border-blue-300">
                        WEEK OFF
                    </span>
                );
            case 'HALF_DAY':
                return (
                    <span className="bg-orange-100 text-orange-800 px-2.5 py-0.5 rounded-full font-bold border border-orange-200">
                        HALF DAY
                    </span>
                );
            case 'PRESENT':
                return (
                    <span className="bg-emerald-100 text-emerald-800 px-2.5 py-0.5 rounded-full font-bold border border-emerald-200">
                        PRESENT
                    </span>
                );
            case 'ABSENT':
                return (
                    <span className="bg-red-100 text-red-700 px-2.5 py-0.5 rounded-full font-bold border border-red-200">
                        ABSENT
                    </span>
                );
            default:
                return (
                    <span className="bg-amber-100 text-amber-900 px-2.5 py-0.5 rounded-full font-bold border border-amber-200">
                        {status}
                    </span>
                );
        }
    };

    const renderExtraStatusBadge = (row: any) => {
        if (row.status === 'OD' || row.status === 'ON_DUTY') {
            return (
                <span className="text-[10px] font-bold text-purple-700 bg-purple-50 px-2 py-1 rounded border border-purple-200">
                    On Duty
                </span>
            );
        }
        if (row.status === 'HOLIDAY') {
            return (
                <span className="text-[10px] font-bold text-purple-800 bg-purple-50 px-2 py-1 rounded border border-purple-200">
                    {getHolidayDisplayName(row)}
                </span>
            );
        }
        if (row.status === 'WEEK_OFF' || row.status === 'WO') {
            return (
                <span className="text-[10px] font-bold text-blue-800 bg-blue-100 px-2 py-0.5 rounded border border-blue-300">
                    Week-off
                </span>
            );
        }
        if (row.status && row.status !== 'PRESENT' && row.status !== 'ABSENT' && row.status !== 'HALF_DAY') {
            return (
                <span className="text-[10px] font-black uppercase tracking-widest text-blue-600 bg-blue-50 px-2 py-1 rounded">
                    {row.status}
                </span>
            );
        }
        return null;
    };

    const timeToMinutesStr = (t: string) => {
        const parts = t.split(':').map((p) => Number.parseInt(p, 10));
        const h = parts[0] || 0;
        const m = parts[1] || 0;
        return h * 60 + m;
    };

    const minutesToHHMMStr = (mins: number) => {
        const mm = ((mins % 60) + 60) % 60;
        const hh = Math.floor(((mins - mm) / 60) % 24 + 24) % 24;
        return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    };

    const addMinutesToTimeStr = (time: string, add: number) => {
        const base = timeToMinutesStr(time);
        const total = (base + add + 1440) % 1440;
        return minutesToHHMMStr(total);
    };

    const diffMinutesAcrossMidnightStr = (endTime: string, startTime: string) => {
        const end = timeToMinutesStr(endTime);
        const start = timeToMinutesStr(startTime);
        let diff = end - start;
        if (diff < 0) diff += 1440;
        return diff;
    };

    const fetchCompanies = async () => {
        try {
            const res = await authenticatedFetch('/api/company');
            const data = await res.json();
            if (res.ok && data.data) {
                setCompanies(Array.isArray(data.data) ? data.data : []);
                const params = new URLSearchParams(window.location.search);
                const queryCompanyId = params.get('companyId');
                let targetComp = null;

                if (queryCompanyId) {
                    setSelectedCompanyId(queryCompanyId);
                    targetComp = data.data.find((c: any) => String(c.pr_company_id) === queryCompanyId);
                } else if (data.data.length > 0 && !selectedCompanyId) {
                    targetComp = data.data[0];
                    setSelectedCompanyId(String(targetComp.pr_company_id));
                }
                if (targetComp && targetComp.pr_full_day_hours) {
                    setFullDayHours(Number.parseFloat(targetComp.pr_full_day_hours));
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
            }
        } catch (err) {
            console.error('Failed to fetch subdepartments:', err);
        }
    };
    const fetchDesignations = async (departmentId: string) => {
        try {
            const res = await authenticatedFetch(`/api/designation?department_id=${departmentId}`);
            const data = await res.json();
            if (res.ok && data.success) {
                setDesignations(data.data || []);
            }
        } catch (err) {
            console.error('Failed to fetch designations:', err);
        }
    };
    const fetchEmployees = async (companyId: string, dateStr: string) => {
        try {
            const res = await authenticatedFetch(`/api/employee?company_id=${companyId}&date=${dateStr}`);
            const data = await res.json();
            if (res.ok && data.success) {
                setEmployees(Array.isArray(data.data) ? data.data : []);
            }
        } catch (err) {
            console.error('Failed to fetch employees:', err);
        }
    };
    const fetchLeaveTypes = async (companyId: string) => {
        try {
            const res = await authenticatedFetch(`/api/leave-type?pr_company_id=${companyId}`);
            const data = await res.json();
            if (res.ok && data.success) {
                setLeaveTypes(Array.isArray(data.data) ? data.data : []);
                if (data.data && data.data.length > 0) {
                    setLeaveType(data.data[0].pr_leave_name);
                }
            }
        } catch (err) {
            console.error('Failed to fetch leave types:', err);
        }
    };
    const fetchHistory = useCallback(async () => {
        if (!selectedCompanyId) return;
        try {
            setLoadingHistory(true);
            const params = new URLSearchParams();
            params.append('companyId', selectedCompanyId);
            if (selectedEmployeeIds.length === 1) params.append('employeeId', selectedEmployeeIds[0]);
            if (selectedDepartmentId) params.append('departmentId', selectedDepartmentId);
            if (selectedSubdepartmentId) params.append('subdepartmentId', selectedSubdepartmentId);
            if (historyStatus) params.append('status', historyStatus);
            if (historyStartDate) params.append('startDate', historyStartDate);
            if (historyEndDate) params.append('endDate', historyEndDate);
            const res = await authenticatedFetch(`/api/attendance?${params.toString()}`);
            const data: { success: boolean; data?: AttendanceHistoryRow[] } = await res.json();
            if (res.ok) {
                setHistoryAttendance(data.data || []);
            }
        } catch (err) {
            console.error('Failed to fetch history:', err);
        } finally {
            setLoadingHistory(false);
        }
    }, [selectedCompanyId, selectedEmployeeIds, historyStatus, historyStartDate, historyEndDate, selectedDepartmentId, selectedSubdepartmentId]);
    const formatToHHMM = (val: any): string => {
        if (!val) return '';
        const str = String(val).trim();
        const timePart = str.includes(' ') ? str.split(' ')[1] : str;
        const match = timePart.match(/^(\d{1,2}):(\d{2})/);
        if (match) {
            return `${match[1].padStart(2, '0')}:${match[2]}`;
        }
        return '';
    };

    const fetchExistingAttendance = useCallback(async () => {
        if (!selectedEmployeeIds || selectedEmployeeIds.length === 0 || !selectedEmployeeIds[0] || !attendanceDate) {
            return;
        }
        try {
            const compQuery = selectedCompanyId ? `&companyId=${selectedCompanyId}` : '';
            const res = await authenticatedFetch(
                `/api/attendance_manual_entry?employeeId=${selectedEmployeeIds[0]}&date=${attendanceDate}${compQuery}`
            );
            const data: { success: boolean; data?: any[] } = await res.json();

            if (res.ok && data.success && data.data && data.data.length > 0) {
                const attendance: any = data.data[0];
                setExistingAttendance(attendance);

                // Auto-fill employee display if not already shown
                if (attendance.pr_first_name && (!searchTerm || searchTerm === '')) {
                    const empName = `${getEmployeeDisplayName(attendance)} (Emp ID: ${attendance.pr_employee_id || ''})`;
                    setSearchTerm(empName);
                }
                if (attendance.pr_department_id && !selectedDepartmentId) {
                    setSelectedDepartmentId(String(attendance.pr_department_id));
                }
                if (attendance.pr_subcategory_id && !selectedSubdepartmentId) {
                    setSelectedSubdepartmentId(String(attendance.pr_subcategory_id));
                }
                if (attendance.pr_designation_id && !selectedDesignationId) {
                    setSelectedDesignationId(String(attendance.pr_designation_id));
                }

                // 1. Parse Sessions / Punches
                let mappedSessions: { inVal: string; inAmPm: string; outVal: string; outAmPm: string }[] = [];

                if (attendance.sessions && Array.isArray(attendance.sessions) && attendance.sessions.length > 0) {
                    mappedSessions = attendance.sessions.map((s: any) => ({
                        inVal: formatToHHMM(s.check_in),
                        inAmPm: 'AM',
                        outVal: formatToHHMM(s.check_out),
                        outAmPm: 'AM'
                    }));
                } else if (attendance.pr_punch_records) {
                    try {
                        const rawPunches = typeof attendance.pr_punch_records === 'string'
                            ? JSON.parse(attendance.pr_punch_records)
                            : attendance.pr_punch_records;
                        if (Array.isArray(rawPunches) && rawPunches.length > 0) {
                            const inPunches = rawPunches.filter((p: any) => (p.tag || p.direction || '').toUpperCase() === 'IN');
                            const outPunches = rawPunches.filter((p: any) => (p.tag || p.direction || '').toUpperCase() === 'OUT');
                            const maxPunches = Math.max(inPunches.length, outPunches.length);
                            if (maxPunches > 0) {
                                for (let i = 0; i < maxPunches; i++) {
                                    mappedSessions.push({
                                        inVal: formatToHHMM(inPunches[i]?.time),
                                        inAmPm: 'AM',
                                        outVal: formatToHHMM(outPunches[i]?.time),
                                        outAmPm: 'AM'
                                    });
                                }
                            }
                        }
                    } catch (e) {
                        console.error('Failed to parse pr_punch_records:', e);
                    }
                }

                if (mappedSessions.length === 0) {
                    const formattedIn = formatToHHMM(attendance.pr_check_in);
                    const formattedOut = formatToHHMM(attendance.pr_check_out);
                    mappedSessions = [{
                        inVal: formattedIn || '',
                        inAmPm: 'AM',
                        outVal: formattedOut || '',
                        outAmPm: 'AM'
                    }];
                }

                setSessions(mappedSessions);

                // 2. Full day hours
                const targetComp = companies.find(c => String(c.pr_company_id) === selectedCompanyId);
                const companyDefault = targetComp && targetComp.pr_full_day_hours ? Number.parseFloat(String(targetComp.pr_full_day_hours)) : 0;
                setFullDayHours(attendance.pr_full_day_hours ? Number.parseFloat(String(attendance.pr_full_day_hours)) : companyDefault);

                // 3. Status handling
                const hasTimes = mappedSessions.some(s => s.inVal || s.outVal);
                const existingStatusUpper = (attendance.pr_status || '').toUpperCase();

                if (existingStatusUpper === 'ABSENT') {
                    // Only mark absent checkbox if there are no punches/times
                    setIsAbsent(!hasTimes);
                    setIsLeave(false);
                    setIsOD(false);
                    setIsHoliday(false);
                    setIsWeekOff(false);
                    setIsHalfDay(false);
                } else if (existingStatusUpper === 'HOLIDAY') {
                    setIsHoliday(true);
                    setIsAbsent(false);
                    setIsLeave(false);
                    setIsOD(false);
                    setIsWeekOff(false);
                    setIsHalfDay(false);
                    const detail = attendance.pr_attendance_detail || (attendance as any).holiday?.pr_holiday_name || '';
                    let cleanedHoliday = detail.replace(/^(?:Manual Entry:\s*)?Holiday:?\s*/i, '').trim();
                    if (cleanedHoliday.endsWith(')')) {
                        const pIdx = cleanedHoliday.lastIndexOf('(');
                        if (pIdx > 0) cleanedHoliday = cleanedHoliday.substring(0, pIdx).trim();
                    }
                    setHolidayName(cleanedHoliday);
                } else if (existingStatusUpper === 'WEEK_OFF' || existingStatusUpper === 'WO') {
                    setIsWeekOff(true);
                    setIsAbsent(false);
                    setIsLeave(false);
                    setIsOD(false);
                    setIsHoliday(false);
                    setIsHalfDay(false);
                } else if (existingStatusUpper === 'HALF_DAY') {
                    setIsHalfDay(true);
                    setIsAbsent(false);
                    setIsLeave(false);
                    setIsOD(false);
                    setIsHoliday(false);
                    setIsWeekOff(false);
                } else if (existingStatusUpper === 'OD' || existingStatusUpper === 'ON_DUTY') {
                    setIsOD(true);
                    setIsAbsent(false);
                    setIsLeave(false);
                    setIsHoliday(false);
                    setIsWeekOff(false);
                    setIsHalfDay(false);
                    const detail = attendance.pr_attendance_detail || '';
                    setOdReason(detail.replace(/^Manual Entry:\s*On Duty\s*\(OD\)[^:]*:\s*|^On Duty\s*\(OD\):\s*/i, '').trim());
                } else if (existingStatusUpper && existingStatusUpper !== 'NOT_RECORDED' && existingStatusUpper !== 'PRESENT') {
                    // Dynamic leave code
                    setIsLeave(true);
                    setIsAbsent(false);
                    setIsOD(false);
                    setIsHoliday(false);
                    setIsWeekOff(false);
                    setIsHalfDay(false);
                    setLeaveType(attendance.pr_status);
                    const noteStr = attendance.pr_attendance_detail || (attendance as any).notes || '';
                    if (noteStr.includes('[UNPAID]') || noteStr.includes('UNPAID')) {
                        setLeavePayType('UNPAID');
                    } else {
                        setLeavePayType('PAID');
                    }
                } else {
                    setIsAbsent(false);
                    setIsLeave(false);
                    setIsOD(false);
                    setIsHoliday(false);
                    setIsWeekOff(false);
                    setIsHalfDay(false);
                }

                // 4. Notes / detail
                setNotes(attendance.pr_attendance_detail || (attendance as any).notes || '');

                if (attendance.pr_status && attendance.pr_status !== 'NOT_RECORDED') {
                    const holidayObj = (attendance as any).holiday;
                    const isVirtualHoliday = !attendance.pr_attendance_id && (holidayObj?.pr_holiday_name || existingStatusUpper === 'HOLIDAY' || existingStatusUpper === 'WEEK_OFF');
                    setMessage({
                        type: 'info',
                        text: isVirtualHoliday
                            ? `${holidayObj?.pr_holiday_name ? `Company Holiday: ${holidayObj.pr_holiday_name}` : `Status: ${attendance.pr_status}`} (Auto-selected)`
                            : `Found existing attendance record (Status: ${attendance.pr_status})`
                    });
                } else {
                    setMessage(null);
                }
            } else {
                setExistingAttendance(null);
                setSessions([{ inVal: '', inAmPm: 'AM', outVal: '', outAmPm: 'AM' }]);
                setIsAbsent(false);
                setIsLeave(false);
                setIsOD(false);
                setIsHoliday(false);
                setIsWeekOff(false);
                setIsHalfDay(false);
                setHolidayName('');
                setOdReason('');
                setNotes('');
            }
        } catch (err) {
            console.error('Failed to fetch existing attendance:', err);
        }
    }, [selectedEmployeeIds, attendanceDate, selectedCompanyId, companies, searchTerm, selectedDepartmentId, selectedSubdepartmentId, selectedDesignationId]);
    useEffect(() => {
        if (selectedDepartmentId) {
            void fetchSubdepartments(selectedDepartmentId);
            void fetchDesignations(selectedDepartmentId);
        } else {
            setSubdepartments([]);
            setDesignations([]);
        }
    }, [selectedDepartmentId]);

    const filteredEmployees = useMemo(() => {
        return employees.filter((emp) => {
            const matchesSearch = matchesEmployeeFilter(emp, searchTerm);
            const matchesDepartment = !selectedDepartmentId || String(emp.effective_department_id || emp.pr_department_id) === String(selectedDepartmentId);
            const matchesSubdepartment = !selectedSubdepartmentId || String(emp.pr_subcategory_id) === String(selectedSubdepartmentId);
            const matchesDesignation = !selectedDesignationId || String(emp.pr_designation_id) === String(selectedDesignationId);

            return matchesSearch && matchesDepartment && matchesSubdepartment && matchesDesignation;
        }).sort((a, b) => {
            const idA = String(a.pr_employee_id ?? a.pr_employee_code ?? a.id ?? '').trim();
            const idB = String(b.pr_employee_id ?? b.pr_employee_code ?? b.id ?? '').trim();
            const comp = idA.localeCompare(idB, undefined, { numeric: true, sensitivity: 'base' });
            if (comp !== 0) return comp;
            return getEmployeeDisplayName(a).localeCompare(getEmployeeDisplayName(b));
        });
    }, [employees, searchTerm, selectedDepartmentId, selectedSubdepartmentId, selectedDesignationId]);

    const memoizedSelectedEmployeeName = useMemo(() => {
        if (selectedEmployeeIds.length === 0) return '';
        if (selectedEmployeeIds.length === 1) {
            const emp = employees.find(e => String(e.pr_employee_id) === String(selectedEmployeeIds[0]));
            if (!emp) return '';
            return `${getEmployeeDisplayName(emp)} (ID: ${emp.pr_employee_id})`;
        }
        return `${selectedEmployeeIds.length} Employees Selected`;
    }, [employees, selectedEmployeeIds]);

    const processedHistory = useMemo(() => {
        return historyAttendance.map(row => {
            let otExplanation = '';
            if (Number.parseFloat(row.otHours) > 0 && row.checkOut && row.shiftEnd) {
                const grace = Number(row.shiftGraceOut || 0);
                const otStart = addMinutesToTimeStr(String(row.shiftEnd), grace);
                const actualOut = String(row.checkOut);
                const minutes = diffMinutesAcrossMidnightStr(formatTimeForDisplay(actualOut), otStart);
                otExplanation = `${formatTimeForDisplay(actualOut)} − ${otStart} = ${minutes}m`;
            }

            const isLate = row.pr_is_late === 1 || (row.attendanceDetail && row.attendanceDetail.includes('[LATE]'));
            const isEarly = row.pr_is_early_exit === 1 || (row.attendanceDetail && row.attendanceDetail.includes('[EARLY EXIT]'));

            let statusColor = 'text-blue-600';
            if (row.status === 'PRESENT') statusColor = 'text-green-600';
            else if (row.status === 'ABSENT') statusColor = 'text-red-600';
            else if (row.status === 'HALF_DAY') statusColor = 'text-yellow-600';
            else if (row.status === 'OD' || row.status === 'ON_DUTY') statusColor = 'text-purple-600 font-bold';
            else if (row.status === 'HOLIDAY') statusColor = 'text-purple-700 font-bold';
            else if (row.status === 'WEEK_OFF' || row.status === 'WO') statusColor = 'text-indigo-600 font-bold';
            // else leave as blue for dynamic leave codes

            return {
                ...row,
                attendanceDetail: normalizeShiftDetail(row.attendanceDetail, row.shiftStart, row.shiftEnd),
                otExplanation,
                isLate,
                isEarly,
                statusColor
            };
        });
    }, [historyAttendance]);

    // Helper to get YYYY-MM-DD from row.date
    const getRowDateKey = useCallback((dateVal: any) => {
        if (!dateVal) return '';
        if (typeof dateVal === 'string') return dateVal.split('T')[0];
        const d = new Date(dateVal);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }, []);

    // Extract sorted unique dates (most recent first)
    const uniqueHistoryDates = useMemo(() => {
        const set = new Set<string>();
        processedHistory.forEach(r => {
            const k = getRowDateKey(r.date);
            if (k) set.add(k);
        });
        return Array.from(set).sort((a, b) => b.localeCompare(a));
    }, [processedHistory, getRowDateKey]);

    // Reset date page index when dates list changes
    useEffect(() => {
        setCurrentDatePageIndex(0);
    }, [uniqueHistoryDates.length, historyStartDate, historyEndDate, historyStatus, selectedCompanyId, selectedDepartmentId, selectedEmployeeIds]);

    // Safe active date for the current page
    const activeDateKey = useMemo(() => {
        if (uniqueHistoryDates.length === 0) return null;
        if (currentDatePageIndex >= uniqueHistoryDates.length) return uniqueHistoryDates[0];
        return uniqueHistoryDates[currentDatePageIndex];
    }, [uniqueHistoryDates, currentDatePageIndex]);

    // Rows to display on current page (1 date per page)
    const displayedHistoryRows = useMemo(() => {
        if (viewAllDates || !activeDateKey) {
            return processedHistory;
        }
        return processedHistory.filter(r => getRowDateKey(r.date) === activeDateKey);
    }, [processedHistory, activeDateKey, viewAllDates, getRowDateKey]);

    // Summary stats for the active date page
    const activeDateStats = useMemo(() => {
        const rows = displayedHistoryRows;
        let present = 0, absent = 0, weekOff = 0, holiday = 0, halfDay = 0, od = 0, leave = 0;
        rows.forEach(r => {
            const st = (r.status || '').toUpperCase();
            if (st === 'PRESENT') present++;
            else if (st === 'ABSENT') absent++;
            else if (st === 'WEEK_OFF' || st === 'WO') weekOff++;
            else if (st === 'HOLIDAY') holiday++;
            else if (st === 'HALF_DAY') halfDay++;
            else if (st === 'OD' || st === 'ON_DUTY') od++;
            else leave++;
        });
        return { total: rows.length, present, absent, weekOff, holiday, halfDay, od, leave };
    }, [displayedHistoryRows]);

    const handleEmployeeSelect = (employeeId: string) => {
        setSelectedEmployeeIds([employeeId]);
        const emp = employees.find(e => String(e.id) === employeeId);
        if (emp) {
            setSearchTerm(`${getEmployeeDisplayName(emp)} (Emp ID: ${emp.pr_employee_id || ''})`);
            const depId = emp.effective_department_id || emp.pr_department_id;
            if (depId) {
                setSelectedDepartmentId(String(depId));
            }
            if (emp.pr_subcategory_id) {
                setSelectedSubdepartmentId(String(emp.pr_subcategory_id));
            }
            if (emp.pr_designation_id) {
                setSelectedDesignationId(String(emp.pr_designation_id));
            }
        } else {
            setSearchTerm('');
            setSelectedDepartmentId('');
            setSelectedSubdepartmentId('');
            setSelectedDesignationId('');
        }
        setIsDropdownOpen(false);
    };

    useEffect(() => {
        const now = new Date();
        const firstDay = new Date(now.getFullYear(), now.getMonth(), 1);
        const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0);
        setHistoryStartDate(firstDay.toISOString().split('T')[0]);
        setHistoryEndDate(lastDay.toISOString().split('T')[0]);
    }, []);

    useEffect(() => {
        const timeout = setTimeout(() => {
            const firstInput = document.querySelector('.employee-dropdown-container input') as HTMLElement;
            if (firstInput) firstInput.focus();
        }, 500);
        return () => clearTimeout(timeout);
    }, []);

    useEffect(() => {
        if (typeof window === 'undefined') return;
        const params = new URLSearchParams(window.location.search);
        const dateParam = params.get('date');
        if (dateParam) {
            setAttendanceDate(dateParam);
        }
        const queryEmployeeId = params.get('employeeId');
        if (queryEmployeeId) {
            setSelectedEmployeeIds([queryEmployeeId]);
        }
        const queryCompanyId = params.get('companyId');
        if (queryCompanyId) {
            setSelectedCompanyId(queryCompanyId);
        }
        const tabParam = params.get('tab');
        if (tabParam === 'records') {
            setActiveManualTab('records');
            void fetchHistory();
        }
    }, []);

    useEffect(() => {
        void fetchCompanies();
    }, []);

    useEffect(() => {
        if (selectedCompanyId) {
            void fetchEmployees(selectedCompanyId, attendanceDate || new Date().toISOString().split('T')[0]);
            void fetchDepartments(selectedCompanyId);
            void fetchLeaveTypes(selectedCompanyId);
            setSelectedDepartmentId('');

            const params = new URLSearchParams(window.location.search);
            const queryEmployeeId = params.get('employeeId');

            if (queryEmployeeId && selectedEmployeeIds.length === 0) {
                setSelectedEmployeeIds([queryEmployeeId]);
            } else if (!queryEmployeeId && selectedEmployeeIds.length === 0) {
                setSearchTerm('');
            }
            setIsDropdownOpen(false);

            const targetComp = companies.find(c => String(c.pr_company_id) === selectedCompanyId);
            if (targetComp && targetComp.pr_full_day_hours) {
                setFullDayHours(Number.parseFloat(String(targetComp.pr_full_day_hours)));
            }
        }
    }, [selectedCompanyId, attendanceDate, companies]);

    // Automatically resolve selected employee ID into employee name, department, and designation
    useEffect(() => {
        if (selectedEmployeeIds.length === 1 && employees.length > 0) {
            const targetId = selectedEmployeeIds[0];
            const emp = employees.find(e =>
                String(e.id) === String(targetId) ||
                String(e.pr_employee_id) === String(targetId) ||
                String(e.pr_employee_code) === String(targetId)
            );
            if (emp) {
                const empNameStr = `${getEmployeeDisplayName(emp)} (Emp ID: ${emp.pr_employee_id || ''})`;
                if (searchTerm !== empNameStr) {
                    setSearchTerm(empNameStr);
                }
                const depId = emp.effective_department_id || emp.pr_department_id;
                if (depId && !selectedDepartmentId) {
                    setSelectedDepartmentId(String(depId));
                }
                if (emp.pr_subcategory_id && !selectedSubdepartmentId) {
                    setSelectedSubdepartmentId(String(emp.pr_subcategory_id));
                }
                if (emp.pr_designation_id && !selectedDesignationId) {
                    setSelectedDesignationId(String(emp.pr_designation_id));
                }
                if (String(emp.id) !== targetId) {
                    setSelectedEmployeeIds([String(emp.id)]);
                }
            }
        }
    }, [selectedEmployeeIds, employees]);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            const target = event.target as HTMLElement;
            if (!target.closest('.employee-dropdown-container')) {
                setIsDropdownOpen(false);
            }
        };

        if (isDropdownOpen) {
            document.addEventListener('mousedown', handleClickOutside);
            return () => document.removeEventListener('mousedown', handleClickOutside);
        }
    }, [isDropdownOpen]);

    useEffect(() => {
        if (selectedEmployeeIds.length === 1 && attendanceDate) {
            void fetchExistingAttendance();
        } else {
            setExistingAttendance(null);
            setSessions([{ inVal: '', inAmPm: 'AM', outVal: '', outAmPm: 'AM' }]);
            setIsAbsent(false);
            setIsLeave(false);
            setIsOD(false);
            setOdReason('');
        }
    }, [selectedEmployeeIds, attendanceDate, fetchExistingAttendance]);

    useEffect(() => {
        if (activeManualTab === 'records' && selectedCompanyId) {
            void fetchHistory();
        }
    }, [activeManualTab, selectedCompanyId, selectedEmployeeIds, selectedDepartmentId, historyStartDate, historyEndDate, historyStatus, fetchHistory]);

    // Note: Checkbox onChange handlers already handle session reset on user interaction.

    useEffect(() => {
        const hasTime = sessions.some(s => s.inVal || s.outVal);
        if (hasTime) {
            setIsAbsent(false);
            setIsLeave(false);
            setIsOD(false);
            setIsHoliday(false);
            setIsWeekOff(false);
        }
    }, [sessions]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();

        if (selectedEmployeeIds.length === 0 || !selectedCompanyId || !attendanceDate) {
            setMessage({
                type: 'error',
                text: 'Please select company, employee, and date'
            });
            return;
        }

        const hasTime = sessions.some(s => s.inVal || s.outVal);
        if (!hasTime && !isAbsent && !isLeave && !isOD && !isHoliday && !isWeekOff && !isHalfDay) {
            setMessage({
                type: 'error',
                text: 'Please enter check-in/check-out times or select a status (Present, Absent, Leave, On Duty, Holiday, Week-off)'
            });
            return;
        }

        setSaving(true);
        setMessage(null);

        try {
            const payload: any = {
                pr_employee_id: Number.parseInt(selectedEmployeeIds[0], 10),
                pr_company_id: Number.parseInt(selectedCompanyId, 10),
                attendance_date: attendanceDate,
                full_day_hours: fullDayHours,
                notes: notes.trim(),
                created_by: user?.userId || 'SYSTEM'
            };

            if (isHoliday) {
                payload.status = 'HOLIDAY';
                payload.check_in_time = null;
                payload.check_out_time = null;
                payload.sessions = [];
                payload.notes = holidayName ? holidayName.trim() : (notes.trim() || 'Holiday');
            } else if (isWeekOff) {
                payload.status = 'WEEK_OFF';
                payload.check_in_time = null;
                payload.check_out_time = null;
                payload.sessions = [];
                payload.notes = notes.trim() || 'Weekly Off';
            } else if (isAbsent) {
                payload.status = 'ABSENT';
                payload.check_in_time = null;
                payload.check_out_time = null;
                payload.sessions = [];
            } else if (isHalfDay) {
                payload.status = 'HALF_DAY';
                if (!hasTime) {
                    payload.check_in_time = null;
                    payload.check_out_time = null;
                    payload.sessions = [];
                } else {
                    payload.sessions = sessions.filter(s => s.inVal || s.outVal).map(s => ({
                        check_in_time: s.inVal ? s.inVal : null,
                        check_out_time: s.outVal ? s.outVal : null
                    }));
                    payload.check_in_time = payload.sessions[0]?.check_in_time || null;
                    payload.check_out_time = payload.sessions[0]?.check_out_time || null;
                }
            } else if (isLeave) {
                payload.status = 'LEAVE';
                payload.check_in_time = null;
                payload.check_out_time = null;
                payload.sessions = [];
                payload.leave_type = leaveType || 'Leave';
                payload.leave_pay_type = leavePayType;
                const payPrefix = leavePayType === 'UNPAID' ? '[UNPAID]' : '[PAID]';
                const leaveLabel = leaveType ? `${leaveType} Leave` : 'Leave';
                if (!notes.includes(leaveLabel)) {
                    payload.notes = `${payPrefix} ${notes ? `${notes} - ` : ''}${leaveLabel}`.trim();
                } else {
                    payload.notes = `${payPrefix} ${notes}`.trim();
                }
            } else if (isOD) {
                payload.status = 'OD';
                payload.check_in_time = null;
                payload.check_out_time = null;
                payload.sessions = [];
                const fullNotes = odReason ? `OD Reason: ${odReason}. ${notes}`.trim() : notes;
                payload.notes = fullNotes;
            } else {
                payload.status = 'PRESENT';
                payload.sessions = sessions.filter(s => s.inVal || s.outVal).map(s => ({
                    check_in_time: s.inVal ? s.inVal : null,
                    check_out_time: s.outVal ? s.outVal : null
                }));
                const firstSession = payload.sessions[0];
                payload.check_in_time = firstSession ? firstSession.check_in_time : null;
                payload.check_out_time = firstSession ? firstSession.check_out_time : null;
            }

            const res = await authenticatedFetch('/api/attendance_manual_entry', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });

            const data = await res.json();

            if (res.ok && data.success) {
                setMessage({ type: 'success', text: 'Attendance saved successfully!' });
                void fetchExistingAttendance();
                void fetchHistory();
                setNotes('');
                setHolidayName('');
                setOdReason('');
                setTimeout(() => focusOnPrimary(), 100);
            } else {
                setMessage({ type: 'error', text: data.message || 'Failed to save attendance' });
            }
        } catch (err) {
            setMessage({ type: 'error', text: 'An error occurred while saving attendance' });
            console.error(err);
        } finally {
            setSaving(false);
        }
    };

    const handleReset = () => {
        setSessions([{ inVal: '', inAmPm: 'AM', outVal: '', outAmPm: 'AM' }]);
        setIsAbsent(false);
        setIsLeave(false);
        setIsOD(false);
        setIsHoliday(false);
        setIsWeekOff(false);
        setIsHalfDay(false);
        setHolidayName('');
        setOdReason('');
        if (leaveTypes.length > 0) {
            setLeaveType(leaveTypes[0].pr_leave_name);
        } else {
            setLeaveType('');
        }
        setNotes('');
        setMessage(null);
    };

    const handleDelete = async () => {
        if (!existingAttendance?.pr_attendance_id) return;

        if (!(await showConfirm('Are you sure you want to delete this attendance record?'))) {
            return;
        }

        try {
            const userId = user?.userId || 'SYSTEM';
            const res = await authenticatedFetch(`/api/attendance_manual_entry?id=${existingAttendance.pr_attendance_id}&deletedBy=${encodeURIComponent(userId)}`, {
                method: 'DELETE'
            });

            if (res.ok) {
                setMessage({ type: 'success', text: 'Attendance record deleted successfully!' });
                setExistingAttendance(null);
                setSessions([{ inVal: '', inAmPm: 'AM', outVal: '', outAmPm: 'AM' }]);
                setIsAbsent(false);
                setIsLeave(false);
                setIsOD(false);
                setOdReason('');
                setNotes('');
                void fetchHistory();
                setTimeout(() => focusOnPrimary(), 100);
            } else {
                setMessage({ type: 'error', text: 'Failed to delete attendance record' });
            }
        } catch (err) {
            console.error('Delete error:', err);
            setMessage({ type: 'error', text: 'An error occurred while deleting' });
        }
    };

    if (!hasPermission('MANUAL_ATTENDANCE', 'view')) {
        return (
            <div className="min-h-screen bg-white p-4 md:p-8 flex items-center justify-center">
                <div className="max-w-md w-full text-center">
                    <div className="bg-red-50 p-8 rounded-3xl border border-red-100 shadow-sm">
                        <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
                            <svg className="w-8 h-8 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
                            </svg>
                        </div>
                        <h2 className="text-2xl font-bold text-gray-900 mb-2">Access Denied</h2>
                        <p className="text-gray-600">You don't have permission to view Manual Attendance Entry.</p>
                    </div>
                </div>
            </div>
        );
    }

    if (!isOwner && !isUnlocked) {
        return (
            <div className="min-h-screen bg-white flex items-center justify-center p-4">
                <div className="max-w-md w-full bg-white rounded-3xl border border-gray-100 shadow-2xl p-8 animate-slide-in">
                    <div className="w-16 h-16 bg-purple-100 rounded-2xl flex items-center justify-center mb-6 mx-auto transform rotate-3">
                        <svg className="w-8 h-8 text-purple-600" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                        </svg>
                    </div>
                    <h2 className="text-2xl font-bold text-center text-gray-900 mb-2">Password Required</h2>
                    <p className="text-center text-gray-500 mb-8">Please enter the administrative password to access Manual Entry.</p>

                    <form onSubmit={handleUnlock} className="space-y-4">
                        <div>
                            <input
                                type="password"
                                value={authPassword}
                                onChange={(e) => setAuthPassword(e.target.value)}
                                placeholder="Enter Password"
                                className="w-full px-5 py-4 bg-gray-50 border border-gray-200 rounded-2xl focus:ring-4 focus:ring-purple-500/10 focus:border-purple-500 outline-none transition-all text-center text-xl tracking-widest font-bold"
                            />
                        </div>
                        {authError && (
                            <p className="text-red-500 text-sm text-center font-semibold">{authError}</p>
                        )}
                        <button
                            type="submit"
                            className="w-full py-4 bg-purple-600 text-white font-bold rounded-2xl hover:bg-purple-700 transition-all shadow-lg active:scale-95"
                        >
                            Unlock Access
                        </button>
                        <button
                            type="button"
                            onClick={() => router.push('/attendance')}
                            className="w-full py-2 text-gray-500 font-medium hover:text-gray-700 transition-all"
                        >
                            Cancel
                        </button>
                    </form>
                </div>
            </div>
        );
    }

    const activeStatusSummary = isAbsent
        ? { label: 'Absent', badgeClass: 'bg-red-50 text-red-700 border-red-200' }
        : isLeave
          ? { label: `Leave (${leavePayType})`, badgeClass: 'bg-blue-50 text-blue-700 border-blue-200' }
          : isOD
            ? { label: 'On Duty (OD)', badgeClass: 'bg-purple-50 text-purple-700 border-purple-200' }
            : isHoliday
              ? { label: 'Holiday', badgeClass: 'bg-purple-50 text-purple-800 border-purple-200' }
              : isWeekOff
                ? { label: 'Week-Off (WO)', badgeClass: 'bg-indigo-50 text-indigo-800 border-indigo-200' }
                : isHalfDay
                  ? { label: 'Half Day', badgeClass: 'bg-amber-50 text-amber-800 border-amber-200' }
                  : { label: 'Present', badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200' };

    return (
        <div id="main-content" className="min-h-screen bg-slate-50/80 px-4 py-3 md:px-5 md:py-4">
            <div className="w-full space-y-3.5">
                {/* Unified Top Header Card */}
                <div className="bg-white rounded-xl border border-slate-200/90 shadow-2xs px-4 py-3 flex flex-col lg:flex-row lg:items-center gap-3 lg:gap-6">
                    <div className="flex items-center gap-3 shrink-0">
                        <div className="w-10 h-10 rounded-xl bg-blue-50 border border-blue-100 text-blue-600 flex items-center justify-center shrink-0">
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                            </svg>
                        </div>
                        <div>
                            <h1 className="text-xl font-bold text-slate-900 leading-tight">Attendance Manual Entry</h1>
                            <p className="text-sm text-slate-500 mt-0.5">Mark and manage employee manual and group attendance records</p>
                        </div>
                    </div>

                    {/* Segmented Control / Pill Tabs (Same line, left side) */}
                    <div className="bg-slate-100 p-1 rounded-xl flex items-center w-full sm:w-[370px] shrink-0 border border-slate-200/80">
                        <button
                            type="button"
                            onClick={() => {
                                router.push('/attendance_group_entry');
                            }}
                            className="flex-1 py-2 px-4 rounded-lg text-[15px] font-bold transition-all flex items-center justify-center gap-2 whitespace-nowrap text-slate-600 hover:text-slate-900 cursor-pointer"
                        >
                            <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
                            </svg>
                            Group Entry
                        </button>
                        <button
                            type="button"
                            onClick={() => setActiveManualTab('entry')}
                            className={`flex-1 py-2 px-4 rounded-lg text-[15px] font-bold transition-all flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer ${activeManualTab === 'entry'
                                    ? 'bg-white text-blue-600 shadow-xs border border-slate-200/60'
                                    : 'text-slate-600 hover:text-slate-900'
                                }`}
                        >
                            <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                            </svg>
                            Manual Entry
                        </button>
                    </div>
                </div>

                {activeManualTab === 'entry' && (
                    <form onSubmit={handleSubmit} className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 items-start">
                        {/* Company ID (hidden - auto-selected) */}
                        <input type="hidden" value={selectedCompanyId} />

                        {/* Left Main Entry Card */}
                        <div className="lg:col-span-9 bg-white rounded-xl border border-slate-200/90 shadow-2xs overflow-hidden">
                            <div className="px-4 py-2.5 border-b border-slate-100 bg-slate-50/70 flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                    <span className="w-1.5 h-4 rounded-full bg-blue-600" />
                                    <div>
                                        <h2 className="text-base font-bold text-slate-900">Enter Attendance Details</h2>
                                        <p className="text-slate-500 text-xs">Select employee, date, status, and punch times</p>
                                    </div>
                                </div>
                                {existingAttendance ? (
                                    <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-blue-50 text-blue-700 border border-blue-200 shrink-0">
                                        Editing Existing Record
                                    </span>
                                ) : (
                                    <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200 shrink-0">
                                        New Entry
                                    </span>
                                )}
                            </div>

                            <div className="p-4 space-y-4">
                                {/* Section 1: Employee & Organization Filters */}
                                <div className="space-y-2.5">
                                    <div className="flex items-center gap-2">
                                        <span className="w-5 h-5 rounded-md bg-slate-100 text-slate-600 text-xs font-bold flex items-center justify-center">1</span>
                                        <span className="text-sm font-bold text-slate-700 uppercase tracking-wide">Employee &amp; Schedule</span>
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                                    {/* Department Selection */}
                                    <div>
                                        <label htmlFor="dept-select" className="block text-xs font-semibold uppercase tracking-wide text-slate-500 mb-1">Department</label>
                                        <select
                                            id="dept-select"
                                            value={selectedDepartmentId}
                                            onChange={(e) => {
                                                const val = e.target.value;
                                                setSelectedDepartmentId(val);
                                                setSelectedSubdepartmentId('');
                                                setSelectedDesignationId('');
                                                setSelectedEmployeeIds([]);
                                                setSearchTerm('');
                                            }}
                                            disabled={!selectedCompanyId}
                                            className="w-full h-10 px-2.5 bg-white border border-slate-300 rounded-lg text-sm font-medium text-slate-700 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none disabled:bg-slate-100"
                                        >
                                            <option value="">All Departments</option>
                                            {departments.map((dept) => (
                                                <option key={dept.pr_department_id} value={dept.pr_department_id}>
                                                    {dept.pr_department_name}
                                                </option>
                                            ))}
                                        </select>
                                    </div>

                                    {/* Sub Department Selection */}
                                    <div>
                                        <label htmlFor="subdept-select" className="block text-xs font-semibold uppercase tracking-wide text-slate-500 mb-1">Sub Department</label>
                                        <select
                                            id="subdept-select"
                                            value={selectedSubdepartmentId}
                                            onChange={(e) => {
                                                setSelectedSubdepartmentId(e.target.value);
                                                setSelectedEmployeeIds([]);
                                                setSearchTerm('');
                                            }}
                                            disabled={!selectedDepartmentId}
                                            className="w-full h-10 px-2.5 bg-white border border-slate-300 rounded-lg text-sm font-medium text-slate-700 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none disabled:bg-slate-100 disabled:text-slate-400"
                                        >
                                            <option value="">All Sub-Departments</option>
                                            {subdepartments.map((sub) => (
                                                <option key={sub.pr_subcategory_id} value={sub.pr_subcategory_id}>
                                                    {sub.pr_subcategory_name}
                                                </option>
                                            ))}
                                        </select>
                                    </div>

                                    {/* Designation Selection */}
                                    <div>
                                        <label htmlFor="desig-select" className="block text-xs font-semibold uppercase tracking-wide text-slate-500 mb-1">Designation</label>
                                        <select
                                            id="desig-select"
                                            value={selectedDesignationId}
                                            onChange={(e) => {
                                                setSelectedDesignationId(e.target.value);
                                                setSelectedEmployeeIds([]);
                                                setSearchTerm('');
                                            }}
                                            disabled={!selectedDepartmentId}
                                            className="w-full h-10 px-2.5 bg-white border border-slate-300 rounded-lg text-sm font-medium text-slate-700 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none disabled:bg-slate-100 disabled:text-slate-400"
                                        >
                                            <option value="">All Designations</option>
                                            {designations.map((desig) => (
                                                <option key={desig.pr_designation_id} value={desig.pr_designation_id}>
                                                    {desig.pr_designation_name}
                                                </option>
                                            ))}
                                        </select>
                                    </div>

                                    {/* Employee Selection */}
                                    <div className="employee-dropdown-container">
                                        <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500 mb-1">Employee *</label>
                                        <div className="relative">
                                            <input
                                                type="text"
                                                placeholder="Search name or ID..."
                                                value={searchTerm}
                                                onChange={(e) => {
                                                    const val = e.target.value;
                                                    setSearchTerm(val);
                                                    setIsDropdownOpen(true);
                                                    if (selectedEmployeeIds.length > 0 || val === '') {
                                                        setSelectedEmployeeIds([]);
                                                        setSelectedDepartmentId('');
                                                        setSelectedSubdepartmentId('');
                                                        setSelectedDesignationId('');
                                                    }
                                                }}
                                                onClick={() => {
                                                    if (selectedCompanyId) {
                                                        setIsDropdownOpen(true);
                                                    }
                                                }}
                                                onBlur={() => {
                                                    setTimeout(() => {
                                                        if (selectedEmployeeIds.length === 1) {
                                                            const emp = employees.find(e => String(e.id) === selectedEmployeeIds[0] || String(e.pr_employee_id) === selectedEmployeeIds[0] || String(e.pr_employee_code) === selectedEmployeeIds[0]);
                                                            if (emp) setSearchTerm(`${getEmployeeDisplayName(emp)} (Emp ID: ${emp.pr_employee_id || ''})`);
                                                        }
                                                    }, 200);
                                                }}
                                                disabled={!selectedCompanyId}
                                                onKeyDown={(e) => { if (e.key === 'Escape') setIsDropdownOpen(false); }}
                                                className="w-full h-10 px-2.5 pr-8 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none text-sm font-medium text-slate-800 disabled:bg-slate-100 disabled:cursor-not-allowed"
                                                required
                                            />
                                            {selectedEmployeeIds.length > 0 || searchTerm ? (
                                                <button
                                                    type="button"
                                                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 z-10"
                                                    onMouseDown={(e) => {
                                                        e.preventDefault();
                                                        setSearchTerm('');
                                                        setSelectedEmployeeIds([]);
                                                        setSelectedDepartmentId('');
                                                        setSelectedSubdepartmentId('');
                                                        setSelectedDesignationId('');
                                                    }}
                                                >
                                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                                    </svg>
                                                </button>
                                            ) : (
                                                <button
                                                    type="button"
                                                    aria-label="Toggle employee dropdown"
                                                    tabIndex={-1}
                                                    disabled={!selectedCompanyId}
                                                    onClick={(e) => {
                                                        e.preventDefault();
                                                        e.stopPropagation();
                                                        if (selectedCompanyId) {
                                                            setIsDropdownOpen(prev => !prev);
                                                        }
                                                    }}
                                                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer disabled:cursor-not-allowed"
                                                >
                                                    <svg className={`w-3.5 h-3.5 transition-transform ${isDropdownOpen ? 'rotate-180 text-blue-600' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                                    </svg>
                                                </button>
                                            )}

                                            {isDropdownOpen && selectedCompanyId && filteredEmployees.length > 0 && (
                                                <div className="absolute z-50 w-full mt-1 bg-white border border-slate-200 rounded-lg shadow-lg max-h-56 overflow-auto">
                                                    <div className="p-1.5">
                                                        {filteredEmployees.map((emp) => (
                                                            <button
                                                                key={emp.id}
                                                                type="button"
                                                                onClick={() => handleEmployeeSelect(String(emp.id))}
                                                                className={`w-full text-left px-2.5 py-1.5 rounded-md hover:bg-slate-100 transition-colors ${selectedEmployeeIds.includes(String(emp.id))
                                                                    ? 'bg-blue-50 text-blue-700 font-medium'
                                                                    : 'text-slate-700'
                                                                    }`}
                                                            >
                                                                <div className="flex items-center gap-2">
                                                                    <div className="w-6 h-6 bg-blue-100 rounded-full flex items-center justify-center flex-shrink-0">
                                                                        <span className="text-xs font-bold text-blue-700">
                                                                            {emp.pr_first_name?.[0] || 'E'}
                                                                        </span>
                                                                    </div>
                                                                    <div className="flex-1 min-w-0">
                                                                        <p className="text-sm font-semibold truncate">
                                                                            {getEmployeeDisplayName(emp)}
                                                                        </p>
                                                                        <p className="text-xs text-slate-500 truncate font-mono">
                                                                            ID: {emp.pr_employee_id}
                                                                        </p>
                                                                    </div>
                                                                </div>
                                                            </button>
                                                        ))}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                {/* Section 2: Date, Full Day Hours, Shift Time */}
                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                                    <div>
                                        <label htmlFor="attendance-date-input" className="block text-xs font-semibold uppercase tracking-wide text-slate-500 mb-1">Attendance Date *</label>
                                        <input
                                            id="attendance-date-input"
                                            type="date"
                                            min="1900-01-01"
                                            max="9999-12-31"
                                            value={attendanceDate}
                                            onChange={(e) => setAttendanceDate(e.target.value)}
                                            className="w-full h-10 px-2.5 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none text-sm font-medium text-slate-800"
                                            required
                                        />
                                    </div>

                                    <div>
                                        <label htmlFor="full-day-hours-input" className="block text-xs font-semibold uppercase tracking-wide text-slate-500 mb-1">Full Day Hours</label>
                                        <input
                                            id="full-day-hours-input"
                                            type="number"
                                            step="0.5"
                                            min="1"
                                            max="12"
                                            value={fullDayHours}
                                            onChange={(e) => setFullDayHours(Number.parseFloat(e.target.value))}
                                            readOnly={true}
                                            title="Hours considered as full work day"
                                            className="w-full h-10 px-2.5 bg-slate-50 border border-slate-200 text-slate-600 rounded-lg cursor-not-allowed outline-none text-sm font-semibold"
                                            disabled={isAbsent || isLeave}
                                        />
                                    </div>

                                    <div>
                                        <label htmlFor="shift-time-preview" className="block text-xs font-semibold uppercase tracking-wide text-slate-500 mb-1">Shift Time</label>
                                        <div id="shift-time-preview" className="h-10 px-2.5 border border-slate-200 rounded-lg bg-slate-50 text-sm text-slate-700 font-semibold flex items-center">
                                            {existingAttendance?.shiftStart && existingAttendance?.shiftEnd
                                                ? `${existingAttendance.shiftStart.slice(0, 5)} - ${existingAttendance.shiftEnd.slice(0, 5)}`
                                                : 'No shift assigned'
                                            }
                                        </div>
                                    </div>
                                </div>

                                </div>

                                {/* Section 3: Status Selection Pills */}
                                <div className="pt-3.5 border-t border-slate-100 space-y-2.5">
                                    <div className="flex items-center gap-2">
                                        <span className="w-5 h-5 rounded-md bg-slate-100 text-slate-600 text-xs font-bold flex items-center justify-center">2</span>
                                        <span className="text-sm font-bold text-slate-700 uppercase tracking-wide">Attendance Status</span>
                                    </div>
                                    <div className="flex flex-wrap gap-2">
                                        <label className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-sm font-semibold cursor-pointer transition-all ${isAbsent ? 'bg-red-50 border-red-300 text-red-700 shadow-2xs' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'}`}>
                                            <input
                                                type="checkbox"
                                                checked={isAbsent}
                                                onChange={(e) => {
                                                    setIsAbsent(e.target.checked);
                                                    if (e.target.checked) {
                                                        setIsLeave(false);
                                                        setIsOD(false);
                                                        setIsHoliday(false);
                                                        setIsWeekOff(false);
                                                        setIsHalfDay(false);
                                                    }
                                                }}
                                                className="w-4 h-4 text-red-600 rounded focus:ring-red-500"
                                            />
                                            <span>Absent</span>
                                        </label>

                                        <label className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-sm font-semibold cursor-pointer transition-all ${isLeave ? 'bg-blue-50 border-blue-300 text-blue-700 shadow-2xs' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'}`}>
                                            <input
                                                type="checkbox"
                                                checked={isLeave}
                                                onChange={(e) => {
                                                    setIsLeave(e.target.checked);
                                                    if (e.target.checked) {
                                                        setIsAbsent(false);
                                                        setIsOD(false);
                                                        setIsHoliday(false);
                                                        setIsWeekOff(false);
                                                        setIsHalfDay(false);
                                                    }
                                                }}
                                                className="w-4 h-4 text-blue-600 rounded focus:ring-blue-500"
                                            />
                                            <span>Leave</span>
                                        </label>

                                        <label className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-sm font-semibold cursor-pointer transition-all ${isOD ? 'bg-purple-50 border-purple-300 text-purple-700 shadow-2xs' : 'bg-white border-slate-200 text-purple-700 hover:bg-purple-50/60'}`}>
                                            <input
                                                type="checkbox"
                                                checked={isOD}
                                                onChange={(e) => {
                                                    setIsOD(e.target.checked);
                                                    if (e.target.checked) {
                                                        setIsAbsent(false);
                                                        setIsLeave(false);
                                                        setIsHoliday(false);
                                                        setIsWeekOff(false);
                                                        setIsHalfDay(false);
                                                    }
                                                }}
                                                className="w-4 h-4 text-purple-600 rounded focus:ring-purple-500"
                                            />
                                            <span>OD (On Duty)</span>
                                        </label>

                                        <label className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-sm font-semibold cursor-pointer transition-all ${isHoliday ? 'bg-purple-50 border-purple-300 text-purple-800 shadow-2xs' : 'bg-white border-slate-200 text-purple-800 hover:bg-purple-50/60'}`}>
                                            <input
                                                type="checkbox"
                                                checked={isHoliday}
                                                onChange={(e) => {
                                                    setIsHoliday(e.target.checked);
                                                    if (e.target.checked) {
                                                        setIsAbsent(false);
                                                        setIsLeave(false);
                                                        setIsOD(false);
                                                        setIsWeekOff(false);
                                                        setIsHalfDay(false);
                                                    }
                                                }}
                                                className="w-4 h-4 text-purple-600 rounded focus:ring-purple-500"
                                            />
                                            <span>🎉 Holiday</span>
                                        </label>

                                        <label className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-sm font-semibold cursor-pointer transition-all ${isWeekOff ? 'bg-indigo-50 border-indigo-300 text-indigo-800 shadow-2xs' : 'bg-white border-slate-200 text-indigo-800 hover:bg-indigo-50/60'}`}>
                                            <input
                                                type="checkbox"
                                                checked={isWeekOff}
                                                onChange={(e) => {
                                                    setIsWeekOff(e.target.checked);
                                                    if (e.target.checked) {
                                                        setIsAbsent(false);
                                                        setIsLeave(false);
                                                        setIsOD(false);
                                                        setIsHoliday(false);
                                                        setIsHalfDay(false);
                                                    }
                                                }}
                                                className="w-4 h-4 text-indigo-600 rounded focus:ring-indigo-500"
                                            />
                                            <span>📅 Week-Off (WO)</span>
                                        </label>

                                        <label className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-sm font-semibold cursor-pointer transition-all ${isHalfDay ? 'bg-amber-50 border-amber-300 text-amber-800 shadow-2xs' : 'bg-white border-slate-200 text-amber-800 hover:bg-amber-50/60'}`}>
                                            <input
                                                type="checkbox"
                                                checked={isHalfDay}
                                                onChange={(e) => {
                                                    setIsHalfDay(e.target.checked);
                                                    if (e.target.checked) {
                                                        setIsAbsent(false);
                                                        setIsLeave(false);
                                                        setIsOD(false);
                                                        setIsHoliday(false);
                                                        setIsWeekOff(false);
                                                    }
                                                }}
                                                className="w-4 h-4 text-amber-600 rounded focus:ring-amber-500"
                                            />
                                            <span>Half Day</span>
                                        </label>
                                    </div>

                                    {isHoliday && (
                                        <div className="bg-purple-50 border border-purple-200 rounded-lg p-3">
                                            <label htmlFor="holiday-name-input" className="block text-sm font-semibold text-purple-900 mb-1">
                                                Holiday Name / Occasion *
                                            </label>
                                            <input
                                                id="holiday-name-input"
                                                type="text"
                                                placeholder="e.g. Gokulashtami, Regional Festival, Special Holiday..."
                                                value={holidayName}
                                                onChange={(e) => setHolidayName(e.target.value)}
                                                className="w-full h-10 px-3 border border-purple-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-purple-500 outline-none text-sm bg-white"
                                            />
                                            <p className="text-xs text-purple-600 mt-1">
                                                Marking as Holiday reflects across all attendance reports and mobile applications with purple Holiday badge.
                                            </p>
                                        </div>
                                    )}

                                    {isWeekOff && (
                                        <div className="bg-blue-50 border border-blue-200 rounded-lg p-2.5">
                                            <p className="text-sm text-blue-700 font-medium">
                                                📅 Week-Off (WO): Employee is marked off duty (e.g. Sunday or scheduled weekly off). No biometric punch required.
                                            </p>
                                        </div>
                                    )}

                                    {isOD && (
                                        <div className="bg-purple-50 border border-purple-200 rounded-lg p-3">
                                            <label htmlFor="od-reason-input" className="block text-sm font-semibold text-purple-900 mb-1">
                                                OD Reason / Client / Location *
                                            </label>
                                            <input
                                                id="od-reason-input"
                                                type="text"
                                                placeholder="e.g. Client Office Visit, Government Department Audit, Site Work..."
                                                value={odReason}
                                                onChange={(e) => setOdReason(e.target.value)}
                                                className="w-full h-10 px-3 border border-purple-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-purple-500 outline-none text-sm bg-white"
                                            />
                                            <p className="text-xs text-purple-600 mt-1">
                                                On Duty (OD) is counted as full-day present (100% pay, {fullDayHours}h credited). No biometric punches required.
                                            </p>
                                        </div>
                                    )}

                                    {isLeave && (
                                        <div className="bg-blue-50/60 border border-blue-200 rounded-xl p-3 space-y-3">
                                            <div>
                                                <span className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                                                    Pay Condition *
                                                </span>
                                                <div className="grid grid-cols-2 gap-2 max-w-md">
                                                    <button
                                                        type="button"
                                                        onClick={() => setLeavePayType('PAID')}
                                                        className={`py-2 px-3 rounded-lg text-sm font-extrabold flex items-center justify-center gap-2 border transition-all ${
                                                            leavePayType === 'PAID'
                                                                ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                                                                : 'bg-white text-emerald-800 border-emerald-300 hover:bg-emerald-50'
                                                        }`}
                                                    >
                                                        <span className={`w-2 h-2 rounded-full ${leavePayType === 'PAID' ? 'bg-white' : 'bg-emerald-500'}`} />
                                                        Paid Leave
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => setLeavePayType('UNPAID')}
                                                        className={`py-2 px-3 rounded-lg text-sm font-extrabold flex items-center justify-center gap-2 border transition-all ${
                                                            leavePayType === 'UNPAID'
                                                                ? 'bg-amber-600 text-white border-amber-600 shadow-xs'
                                                                : 'bg-white text-amber-800 border-amber-300 hover:bg-amber-50'
                                                        }`}
                                                    >
                                                        <span className={`w-2 h-2 rounded-full ${leavePayType === 'UNPAID' ? 'bg-white' : 'bg-amber-500'}`} />
                                                        Unpaid Leave (LOP)
                                                    </button>
                                                </div>
                                                <p className="text-xs text-slate-500 mt-1">
                                                    {leavePayType === 'PAID'
                                                        ? '✓ Salary will be credited normally for this leave.'
                                                        : '⚠ Loss of Pay (LOP) deduction will apply during salary calculation.'}
                                                </p>
                                            </div>

                                            <div className="max-w-md">
                                                <div className="flex items-center justify-between mb-1">
                                                    <label className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                                                        Leave Type / Category *
                                                    </label>
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setShowCustomLeaveInput(!showCustomLeaveInput);
                                                            setCustomLeaveInputText('');
                                                        }}
                                                        className="text-sm font-bold text-blue-600 hover:text-blue-800 flex items-center gap-1 underline underline-offset-2"
                                                    >
                                                        + Add Custom
                                                    </button>
                                                </div>

                                                <select
                                                    value={leaveType}
                                                    onChange={(e) => {
                                                        const val = e.target.value;
                                                        if (val === '__ADD_CUSTOM__') {
                                                            setShowCustomLeaveInput(true);
                                                        } else {
                                                            setLeaveType(val);
                                                            setShowCustomLeaveInput(false);
                                                        }
                                                    }}
                                                    className="w-full h-10 px-2.5 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none text-sm bg-white font-medium text-slate-900"
                                                >
                                                    <option value="" disabled>
                                                        {allAvailableLeaveOptions.length === 0
                                                            ? 'No leave balance available for this employee'
                                                            : 'Select Leave Type / Category...'}
                                                    </option>
                                                    {allAvailableLeaveOptions.map((opt) => (
                                                        <option key={opt} value={opt}>
                                                            {opt}
                                                        </option>
                                                    ))}
                                                    <option value="__ADD_CUSTOM__" className="font-bold text-blue-600 bg-blue-50">
                                                        + Add Custom Category...
                                                    </option>
                                                </select>

                                                {showCustomLeaveInput && (
                                                    <div className="mt-2 p-2.5 bg-white border border-blue-300 rounded-lg shadow-xs space-y-2">
                                                        <label className="block text-sm font-bold text-blue-900">
                                                            Enter Custom Leave Type:
                                                        </label>
                                                        <div className="flex items-center gap-2">
                                                            <input
                                                                type="text"
                                                                value={customLeaveInputText}
                                                                onChange={(e) => setCustomLeaveInputText(e.target.value)}
                                                                placeholder="e.g. Bereavement, Maternity, Paternity..."
                                                                className="flex-1 h-9 px-2.5 text-sm border border-slate-300 rounded-md outline-none focus:border-blue-500"
                                                                onKeyDown={(e) => {
                                                                    if (e.key === 'Enter') {
                                                                        e.preventDefault();
                                                                        handleAddCustomLeaveType();
                                                                    }
                                                                }}
                                                                autoFocus
                                                            />
                                                            <button
                                                                type="button"
                                                                onClick={() => handleAddCustomLeaveType()}
                                                                disabled={!customLeaveInputText.trim()}
                                                                className="h-9 px-3 text-sm font-bold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-md shadow-xs transition-colors"
                                                            >
                                                                Add
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    setShowCustomLeaveInput(false);
                                                                    setCustomLeaveInputText('');
                                                                }}
                                                                className="h-9 px-2.5 text-sm font-medium text-slate-600 hover:text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-md"
                                                            >
                                                                Cancel
                                                            </button>
                                                        </div>
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    )}
                                </div>

                                {/* Section 4: Attendance Sessions & Notes */}
                                <div className="pt-3.5 border-t border-slate-100 space-y-2.5">
                                    <div className="flex items-center gap-2">
                                        <span className="w-5 h-5 rounded-md bg-slate-100 text-slate-600 text-xs font-bold flex items-center justify-center">3</span>
                                        <span className="text-sm font-bold text-slate-700 uppercase tracking-wide">Punch Sessions &amp; Remarks</span>
                                    </div>
                                    <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5 items-start">
                                        {/* Sessions */}
                                        <div className={`md:col-span-6 space-y-2 ${isAbsent || isLeave || isOD || isHoliday || isWeekOff ? 'opacity-50 pointer-events-none' : ''}`}>
                                            <div className="flex items-center justify-between">
                                                <span className="block text-xs font-semibold uppercase tracking-wide text-slate-500">Attendance Sessions</span>
                                                <button
                                                    type="button"
                                                    onClick={() => setSessions([...sessions, { inVal: '', inAmPm: 'AM', outVal: '', outAmPm: 'AM' }])}
                                                    className="text-sm font-semibold text-blue-600 hover:text-blue-800 inline-flex items-center gap-1 px-2 py-0.5 hover:bg-blue-50 rounded-md transition-colors cursor-pointer"
                                                    disabled={isAbsent || isLeave || isOD}
                                                >
                                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                                                    </svg>
                                                    Add Session
                                                </button>
                                            </div>
                                            <div className="space-y-2">
                                                {sessions.map((session, index) => (
                                                    <div key={index} className="grid grid-cols-2 sm:grid-cols-[1fr_1fr_auto] gap-2 items-end bg-slate-50/80 p-2.5 rounded-lg border border-slate-200/80">
                                                        <div>
                                                            <label htmlFor={`session-in-${index}`} className="block text-xs font-semibold text-slate-600 mb-1">Check-In {sessions.length > 1 ? `#${index + 1}` : ''}</label>
                                                            <input
                                                                id={`session-in-${index}`}
                                                                type="time"
                                                                value={session.inVal}
                                                                onChange={(e) => {
                                                                    const newSessions = [...sessions];
                                                                    newSessions[index].inVal = e.target.value;
                                                                    setSessions(newSessions);
                                                                }}
                                                                className="w-full h-10 px-2.5 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none text-sm font-medium bg-white"
                                                                disabled={isAbsent || isLeave || isOD}
                                                            />
                                                        </div>
                                                        <div>
                                                            <label htmlFor={`session-out-${index}`} className="block text-xs font-semibold text-slate-600 mb-1">Check-Out {sessions.length > 1 ? `#${index + 1}` : ''}</label>
                                                            <input
                                                                id={`session-out-${index}`}
                                                                type="time"
                                                                value={session.outVal}
                                                                onChange={(e) => {
                                                                    const newSessions = [...sessions];
                                                                    newSessions[index].outVal = e.target.value;
                                                                    setSessions(newSessions);
                                                                }}
                                                                className="w-full h-10 px-2.5 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none text-sm font-medium bg-white"
                                                                disabled={isAbsent || isLeave || isOD}
                                                            />
                                                        </div>
                                                        {sessions.length > 1 && (
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    const newSessions = [...sessions];
                                                                    newSessions.splice(index, 1);
                                                                    setSessions(newSessions);
                                                                }}
                                                                className="col-span-2 sm:col-span-1 h-10 px-2 text-red-500 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors border border-transparent hover:border-red-100 flex items-center justify-center"
                                                                title="Remove Session"
                                                                disabled={isAbsent || isLeave || isOD}
                                                            >
                                                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                                                </svg>
                                                            </button>
                                                        )}
                                                    </div>
                                                ))}
                                            </div>
                                        </div>

                                        {/* Notes */}
                                        <div className="md:col-span-6">
                                            <label htmlFor="notes-textarea" className="block text-xs font-semibold uppercase tracking-wide text-slate-500 mb-1.5">Additional Notes</label>
                                            <textarea
                                                id="notes-textarea"
                                                value={notes}
                                                onChange={(e) => setNotes(e.target.value)}
                                                placeholder="Enter any notes..."
                                                rows={3}
                                                className="w-full h-[84px] px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none text-sm resize-none bg-white"
                                            />
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* Right Summary & Actions Panel */}
                        <div className="lg:col-span-3 space-y-3 lg:sticky lg:top-4">
                            <div className="bg-white rounded-xl border border-slate-200/90 shadow-2xs overflow-hidden">
                                <div className="px-4 py-2.5 border-b border-slate-100 bg-slate-50/70 flex items-center justify-between gap-2">
                                    <h3 className="text-sm font-bold uppercase tracking-wider text-slate-600">Summary &amp; Actions</h3>
                                    <span className={`px-2 py-0.5 rounded-full text-xs font-bold border ${activeStatusSummary.badgeClass}`}>
                                        {activeStatusSummary.label}
                                    </span>
                                </div>

                                <div className="p-4 space-y-3">
                                    <div className="flex items-center gap-2.5 pb-3 border-b border-slate-100">
                                        <div className="w-9 h-9 rounded-lg bg-blue-50 border border-blue-100 text-blue-700 font-bold text-sm flex items-center justify-center shrink-0">
                                            {memoizedSelectedEmployeeName
                                                ? memoizedSelectedEmployeeName.split(' ').slice(0, 2).map(w => w[0]).join('').toUpperCase()
                                                : 'E'}
                                        </div>
                                        <div className="min-w-0">
                                            <p className="text-sm font-bold text-slate-900 truncate">
                                                {memoizedSelectedEmployeeName || 'No employee selected'}
                                            </p>
                                            <p className="text-xs text-slate-500 font-mono">
                                                {attendanceDate ? `Date: ${attendanceDate}` : 'Select date'}
                                            </p>
                                        </div>
                                    </div>

                                    {/* Permission Alert */}
                                    {existingAttendance?.permission && (
                                        <div className="bg-amber-50 border border-amber-200 rounded-lg p-2.5 flex items-start gap-2">
                                            <svg className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                                            </svg>
                                            <div className="text-xs text-amber-800">
                                                <p className="font-bold">Approved Permission</p>
                                                <p className="mt-0.5">
                                                    {formatTimeForDisplay(existingAttendance.permission.pr_from_time)} - {formatTimeForDisplay(existingAttendance.permission.pr_to_time)}
                                                </p>
                                                {existingAttendance.permission.pr_reason && (
                                                    <p className="mt-0.5 text-amber-700">{existingAttendance.permission.pr_reason}</p>
                                                )}
                                            </div>
                                        </div>
                                    )}

                                    {/* Existing Data Preview */}
                                    {existingAttendance ? (
                                        <div className="bg-slate-50 rounded-lg p-2.5 border border-slate-200/80">
                                            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">Current Record Preview</h4>
                                            <div className="grid grid-cols-2 gap-2">
                                                <div className="bg-white rounded-md p-2 border border-slate-100">
                                                    <span className="text-xs uppercase font-bold text-slate-400 block">Status</span>
                                                    <span className={`text-sm font-bold ${existingAttendance.pr_status === 'ABSENT' ? 'text-red-600' : 'text-emerald-600'}`}>
                                                        {existingAttendance.pr_status}
                                                    </span>
                                                </div>
                                                <div className="bg-white rounded-md p-2 border border-slate-100">
                                                    <span className="text-xs uppercase font-bold text-slate-400 block">Late Count</span>
                                                    <span className="text-sm font-bold text-slate-800">{existingAttendance.pr_late_occurrence_count || '0'}</span>
                                                </div>
                                                <div className="bg-white rounded-md p-2 border border-slate-100">
                                                    <span className="text-xs uppercase font-bold text-slate-400 block">Early Exit</span>
                                                    <span className="text-sm font-bold text-slate-800">{existingAttendance.pr_early_exit_occurrence_count || '0'}</span>
                                                </div>
                                                <div className="bg-white rounded-md p-2 border border-slate-100">
                                                    <span className="text-xs uppercase font-bold text-slate-400 block">Permissions</span>
                                                    <span className="text-sm font-bold text-slate-800">{existingAttendance.pr_permission_usage_count || '0'}</span>
                                                </div>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="bg-slate-50 rounded-lg p-2.5 border border-dashed border-slate-200 text-xs text-slate-500 leading-relaxed">
                                            Select an employee and date to view existing punches or create a new attendance record.
                                        </div>
                                    )}

                                    {message && (
                                        <div className={`p-2.5 rounded-lg text-sm font-medium ${message.type === 'success' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : message.type === 'error' ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-blue-50 text-blue-700 border border-blue-200'}`}>
                                            {message.text}
                                        </div>
                                    )}

                                    {/* Actions */}
                                    <div className="space-y-2 pt-2 border-t border-slate-100">
                                        {(existingAttendance ? hasPermission('MANUAL_ATTENDANCE', 'edit') : hasPermission('MANUAL_ATTENDANCE', 'create')) ? (
                                            <button
                                                type="submit"
                                                disabled={saving || selectedEmployeeIds.length === 0}
                                                className="primary-action w-full h-10 bg-blue-600 text-white text-sm font-bold rounded-lg hover:bg-blue-700 shadow-xs transition-colors disabled:opacity-50 cursor-pointer"
                                            >
                                                {saving ? 'Saving...' : existingAttendance ? 'Update Attendance' : 'Save Attendance'}
                                            </button>
                                        ) : (
                                            <div className="w-full h-10 px-3 bg-red-50 text-red-600 border border-red-100 text-sm font-bold rounded-lg flex items-center justify-center">READ ONLY</div>
                                        )}
                                        <div className="flex gap-2">
                                            <button
                                                type="button"
                                                onClick={handleReset}
                                                className="flex-1 h-10 px-3 bg-slate-100 text-slate-700 text-sm font-bold rounded-lg hover:bg-slate-200 transition-colors cursor-pointer"
                                            >
                                                Reset Form
                                            </button>
                                            {existingAttendance && hasPermission('MANUAL_ATTENDANCE', 'delete') && (
                                                <button
                                                    type="button"
                                                    onClick={handleDelete}
                                                    className="flex-1 h-10 px-3 bg-red-50 text-red-600 text-sm font-bold rounded-lg hover:bg-red-100 border border-red-100 transition-colors cursor-pointer"
                                                >
                                                    Delete
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </form>
                )}

                {activeManualTab === 'records' && (
                    <div className="mt-2">
                        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
                            <div>
                                <h2 className="text-2xl font-bold text-gray-900">Attendance Report</h2>
                                <p className="text-gray-500 text-sm">{memoizedSelectedEmployeeName ? `History for ${memoizedSelectedEmployeeName}` : 'Select an employee to see history'}</p>
                            </div>
                            <div className="flex flex-wrap items-center gap-3">
                                <div className="flex items-center gap-2 bg-gray-50 border border-gray-200 rounded-lg px-2">
                                    <span className="text-sm font-bold text-gray-500 pl-2">From</span>
                                    <input
                                        type="date"
                                        min="1900-01-01"
                                        max="9999-12-31"
                                        value={historyStartDate}
                                        onChange={(e) => setHistoryStartDate(e.target.value)}
                                        className="px-2 py-2 bg-transparent text-sm font-semibold outline-none text-gray-800"
                                    />
                                </div>
                                <div className="flex items-center gap-2 bg-gray-50 border border-gray-200 rounded-lg px-2">
                                    <span className="text-sm font-bold text-gray-500 pl-2">To</span>
                                    <input
                                        type="date"
                                        min="1900-01-01"
                                        max="9999-12-31"
                                        value={historyEndDate}
                                        onChange={(e) => setHistoryEndDate(e.target.value)}
                                        className="px-2 py-2 bg-transparent text-sm font-semibold outline-none text-gray-800"
                                    />
                                </div>
                                <div className="flex items-center gap-2 bg-gray-50 border border-gray-200 rounded-lg px-2">
                                    <span className="text-sm font-bold text-gray-500 pl-2">Status</span>
                                    <select
                                        value={historyStatus}
                                        onChange={(e) => setHistoryStatus(e.target.value)}
                                        className="px-2 py-2 bg-transparent text-sm font-semibold outline-none text-gray-800"
                                    >
                                        <option value="">All Statuses</option>
                                        <option value="PRESENT">Present</option>
                                        <option value="OD">On Duty (OD)</option>
                                        <option value="HOLIDAY">Holiday</option>
                                        <option value="WEEK_OFF">Week-Off (WO)</option>
                                        <option value="ABSENT">Absent</option>
                                        <option value="HALF_DAY">Half Day</option>
                                        <option value="LEAVE">Leave</option>
                                    </select>
                                </div>
                                <div className="flex gap-2">
                                    <button
                                        onClick={fetchHistory}
                                        disabled={loadingHistory || !selectedCompanyId}
                                        className="px-4 py-2 bg-gray-800 text-white rounded-lg font-bold text-sm hover:bg-gray-900 transition-colors disabled:opacity-50"
                                    >
                                        {loadingHistory ? 'Wait...' : 'Apply Filters'}
                                    </button>
                                    {processedHistory.length > 0 && hasPermission('MANUAL_ATTENDANCE', 'delete') && (
                                        <button
                                            onClick={() => setShowDeleteModal(true)}
                                            className="px-4 py-2 bg-red-50 text-red-600 border border-red-200 rounded-lg font-bold text-sm hover:bg-red-100 transition-colors"
                                        >
                                            Delete Filtered Records
                                        </button>
                                    )}
                                </div>
                            </div>
                        </div>

                        {/* Date Pagination Controls Header */}
                        {processedHistory.length > 0 && (
                            <div className="bg-white border border-gray-300 rounded-xl p-4 mb-4 shadow-xs">
                                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                                    {/* Date Title & Info */}
                                    <div className="flex items-center gap-3 flex-wrap">
                                        <div className="bg-blue-50 text-blue-700 p-2.5 rounded-lg border border-blue-200">
                                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                                            </svg>
                                        </div>
                                        <div>
                                            <div className="flex items-center gap-2">
                                                <h3 className="text-lg font-bold text-gray-900">
                                                    {(() => {
                                                        if (viewAllDates) return 'All Dates Combined';
                                                        if (activeDateKey) {
                                                            return new Date(activeDateKey + 'T00:00:00').toLocaleDateString('en-US', {
                                                                weekday: 'long',
                                                                month: 'long',
                                                                day: 'numeric',
                                                                year: 'numeric'
                                                            });
                                                        }
                                                        return 'No Records';
                                                    })()}
                                                </h3>
                                                {!viewAllDates && uniqueHistoryDates.length > 0 && (
                                                    <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-blue-100 text-blue-800 border border-blue-200">
                                                        Page {currentDatePageIndex + 1} of {uniqueHistoryDates.length}
                                                    </span>
                                                )}
                                            </div>
                                            <p className="text-xs text-gray-500 mt-0.5">
                                                Showing <span className="font-bold text-gray-800">{displayedHistoryRows.length}</span> records
                                                {!viewAllDates && uniqueHistoryDates.length > 1 && (
                                                    <span> across {uniqueHistoryDates.length} unique dates</span>
                                                )}
                                            </p>
                                        </div>
                                    </div>

                                    {/* Quick Date Switcher & Nav Buttons */}
                                    <div className="flex items-center gap-2 flex-wrap">
                                        {!viewAllDates && uniqueHistoryDates.length > 1 && (
                                            <>
                                                <div className="flex items-center gap-1 bg-gray-50 border border-gray-300 rounded-lg p-1">
                                                    <button
                                                        type="button"
                                                        onClick={() => setCurrentDatePageIndex(0)}
                                                        disabled={currentDatePageIndex === 0}
                                                        className="px-2.5 py-1.5 text-xs font-bold rounded text-gray-700 hover:bg-white disabled:opacity-30 disabled:cursor-not-allowed transition"
                                                        title="First / Latest Date"
                                                    >
                                                        « Latest
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => setCurrentDatePageIndex(prev => Math.max(0, prev - 1))}
                                                        disabled={currentDatePageIndex === 0}
                                                        className="px-2.5 py-1.5 text-xs font-bold rounded text-gray-700 hover:bg-white disabled:opacity-30 disabled:cursor-not-allowed transition flex items-center gap-1"
                                                        title="Previous Date"
                                                    >
                                                        ‹ Prev Date
                                                    </button>

                                                    {/* Date Selector Dropdown */}
                                                    <select
                                                        value={activeDateKey || ''}
                                                        onChange={(e) => {
                                                            const idx = uniqueHistoryDates.indexOf(e.target.value);
                                                            if (idx !== -1) setCurrentDatePageIndex(idx);
                                                        }}
                                                        className="px-2 py-1.5 bg-white border border-gray-300 rounded text-xs font-bold text-gray-800 outline-none focus:border-blue-500 cursor-pointer"
                                                    >
                                                        {uniqueHistoryDates.map((dStr, idx) => {
                                                            const dObj = new Date(dStr + 'T00:00:00');
                                                            const label = dObj.toLocaleDateString('en-US', {
                                                                month: 'short',
                                                                day: 'numeric',
                                                                year: 'numeric',
                                                                weekday: 'short'
                                                            });
                                                            return (
                                                                <option key={dStr} value={dStr}>
                                                                    {idx + 1}. {label}
                                                                </option>
                                                            );
                                                        })}
                                                    </select>

                                                    <button
                                                        type="button"
                                                        onClick={() => setCurrentDatePageIndex(prev => Math.min(uniqueHistoryDates.length - 1, prev + 1))}
                                                        disabled={currentDatePageIndex >= uniqueHistoryDates.length - 1}
                                                        className="px-2.5 py-1.5 text-xs font-bold rounded text-gray-700 hover:bg-white disabled:opacity-30 disabled:cursor-not-allowed transition flex items-center gap-1"
                                                        title="Next Date"
                                                    >
                                                        Next Date ›
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => setCurrentDatePageIndex(uniqueHistoryDates.length - 1)}
                                                        disabled={currentDatePageIndex >= uniqueHistoryDates.length - 1}
                                                        className="px-2.5 py-1.5 text-xs font-bold rounded text-gray-700 hover:bg-white disabled:opacity-30 disabled:cursor-not-allowed transition"
                                                        title="Last / Oldest Date"
                                                    >
                                                        Oldest »
                                                    </button>
                                                </div>
                                            </>
                                        )}

                                        {/* Toggle View: 1 Date per Page vs All Dates */}
                                        <button
                                            type="button"
                                            onClick={() => setViewAllDates(!viewAllDates)}
                                            className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition ${viewAllDates
                                                ? 'bg-blue-600 text-white border-blue-600'
                                                : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
                                                }`}
                                        >
                                            {viewAllDates ? '✓ All Dates View' : '📄 Date Pagination (1 Day/Page)'}
                                        </button>
                                    </div>
                                </div>

                                {/* Active Date Quick Status Breakdown Chips */}
                                <div className="mt-3 pt-3 border-t border-gray-100 flex items-center gap-2 flex-wrap text-xs">
                                    <span className="font-semibold text-gray-500 mr-1">Date Breakdown:</span>
                                    <span className="px-2 py-0.5 rounded bg-gray-100 text-gray-800 font-bold">
                                        Total: {activeDateStats.total}
                                    </span>
                                    {activeDateStats.present > 0 && (
                                        <span className="px-2 py-0.5 rounded bg-green-100 text-green-800 font-bold border border-green-200">
                                            Present: {activeDateStats.present}
                                        </span>
                                    )}
                                    {activeDateStats.weekOff > 0 && (
                                        <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-800 font-bold border border-blue-200">
                                            Week-off: {activeDateStats.weekOff}
                                        </span>
                                    )}
                                    {activeDateStats.holiday > 0 && (
                                        <span className="px-2 py-0.5 rounded bg-purple-100 text-purple-800 font-bold border border-purple-200">
                                            Holiday: {activeDateStats.holiday}
                                        </span>
                                    )}
                                    {activeDateStats.absent > 0 && (
                                        <span className="px-2 py-0.5 rounded bg-red-100 text-red-800 font-bold border border-red-200">
                                            Absent: {activeDateStats.absent}
                                        </span>
                                    )}
                                    {activeDateStats.halfDay > 0 && (
                                        <span className="px-2 py-0.5 rounded bg-yellow-100 text-yellow-800 font-bold border border-yellow-200">
                                            Half Day: {activeDateStats.halfDay}
                                        </span>
                                    )}
                                    {activeDateStats.od > 0 && (
                                        <span className="px-2 py-0.5 rounded bg-purple-100 text-purple-800 font-bold border border-purple-200">
                                            On Duty: {activeDateStats.od}
                                        </span>
                                    )}
                                    {activeDateStats.leave > 0 && (
                                        <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-800 font-bold border border-blue-200">
                                            Leave: {activeDateStats.leave}
                                        </span>
                                    )}
                                </div>
                            </div>
                        )}

                        <div className="bg-white border border-gray-300 rounded-lg overflow-hidden mb-8 shadow-sm">
                            <div className="overflow-x-auto">
                                <table className="w-full text-left">
                                    <thead className="bg-gray-50 border-b border-gray-300">
                                        <tr>
                                            <th className="px-6 py-3 text-xs font-black uppercase tracking-wider">Date</th>
                                            <th className="px-6 py-3 text-xs font-black uppercase tracking-wider">Emp ID</th>
                                            <th className="px-6 py-3 text-xs font-black uppercase tracking-wider">Name</th>
                                            <th className="px-6 py-3 text-xs font-black uppercase tracking-wider">Department</th>
                                            <th className="px-6 py-3 text-xs font-black uppercase tracking-wider">In/Out</th>
                                            <th className="px-6 py-3 text-xs font-black uppercase tracking-wider">Hours</th>
                                            <th className="px-6 py-3 text-xs font-black uppercase tracking-wider">Status</th>
                                            <th className="px-6 py-3 text-xs font-black uppercase tracking-wider">Leave Type</th>
                                            <th className="px-6 py-3 text-xs font-black uppercase tracking-wider">Note</th>
                                            <th className="px-6 py-3 text-xs font-black uppercase tracking-wider text-right">Actions</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-200">
                                        {displayedHistoryRows.length > 0 ? (
                                            displayedHistoryRows.map((row) => {
                                                const hasIn = Boolean(row.checkIn && row.checkIn !== '-' && row.checkIn !== '00:00:00');
                                                const hasOut = Boolean(row.checkOut && row.checkOut !== '-' && row.checkOut !== '00:00:00' && row.checkOut !== row.checkIn);
                                                const isMissed = !['HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'LEAVE'].includes(row.status) &&
                                                    (!hasIn || !hasOut) && (hasIn || hasOut);
                                                let effStatus = row.status;
                                                if (isMissed && row.date) {
                                                    const pTime = (hasIn ? row.checkIn : (hasOut ? row.checkOut : '00:00:00')) || '00:00:00';
                                                    const cleanT = pTime.includes(' ') ? pTime.split(' ')[1] : pTime;
                                                    const parts = cleanT.split(':');
                                                    const fmtT = parts.length === 2 ? `${cleanT}:00` : cleanT;
                                                    const punchDateObj = new Date(`${row.date.split('T')[0]}T${fmtT || '00:00:00'}`);
                                                    if (!isNaN(punchDateObj.getTime())) {
                                                        const diffH = (Date.now() - punchDateObj.getTime()) / (1000 * 60 * 60);
                                                        if (diffH >= 24) effStatus = 'ABSENT';
                                                    }
                                                }
                                                if (hasIn && hasOut && !isMissed && !['HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'LEAVE', 'OD', 'ON_DUTY'].includes(row.status)) {
                                                    const fullTarget = parseFloat(String((row as any).pr_full_day_hours || (row as any).fullDayHours ));
                                                    const workedH = parseFloat(String(row.workHours || 0)) || 0;
                                                    if (workedH >= (fullTarget * 0.65) || workedH >= (fullTarget - 0.5)) {
                                                        effStatus = 'PRESENT';
                                                    } else if (workedH >= (fullTarget * 0.5) || workedH > 0) {
                                                        effStatus = 'HALF_DAY';
                                                    } else {
                                                        effStatus = 'PRESENT';
                                                    }
                                                }
                                                return (
                                                <tr key={row.pr_attendance_id} className={`transition-colors ${isMissed ? 'bg-gradient-to-r from-pink-200/90 via-pink-100 to-pink-200/90 hover:from-pink-300/90 hover:via-pink-200 hover:to-pink-300 border-b border-pink-300 border-l-4 border-l-pink-700 text-pink-950 font-medium' : 'hover:bg-gray-50'}`}>
                                                    <td className="px-6 py-4">
                                                        <p className="text-sm font-bold text-gray-900">{new Date(row.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</p>
                                                        <p className="text-[10px] text-gray-400">{new Date(row.date).toLocaleDateString('en-US', { weekday: 'short' })}</p>
                                                    </td>
                                                    <td className="px-6 py-4">
                                                        <span className="text-sm font-bold text-blue-600">
                                                            {row.pr_business_id || row.pr_employee_id}
                                                        </span>
                                                    </td>
                                                    <td className="px-6 py-4">
                                                        <div className="flex flex-col">
                                                            <span className="text-sm font-bold text-gray-900 truncate max-w-[150px]">
                                                                {getEmployeeDisplayName(row, 'Unnamed Employee')}
                                                            </span>
                                                            <span className="text-[10px] text-gray-500 font-medium">
                                                                Emp ID: {row.pr_business_id || row.pr_employee_id}
                                                            </span>
                                                        </div>
                                                    </td>
                                                    <td className="px-6 py-4">
                                                        <span className="text-sm font-medium text-gray-700">
                                                            {row.pr_department_name || '-'}
                                                        </span>
                                                    </td>
                                                    <td className="px-6 py-4">
                                                        <div className="flex flex-col text-sm">
                                                            <span>{formatTimeForDisplay(row.checkIn)}</span>
                                                            <span className="text-gray-400">{formatTimeForDisplay(row.checkOut)}</span>
                                                        </div>
                                                    </td>
                                                    <td className="px-6 py-4">
                                                        <span className="text-sm font-bold text-gray-900">{formatHoursToHM(row.workHours)}</span>
                                                        {Number.parseFloat(row.otHours) > 0 && <span className="ml-2 text-[10px] font-bold text-green-600">+{formatHoursToHM(row.otHours)} OT</span>}
                                                    </td>
                                                    <td className="px-6 py-4">
                                                        {isMissed ? (
                                                            <span className="bg-gradient-to-r from-pink-600 via-rose-600 to-pink-700 text-white px-2.5 py-0.5 rounded-full font-black border border-pink-800 text-[10px] w-fit shadow-xs">
                                                                Missed
                                                            </span>
                                                        ) : (
                                                            <span className={`text-[10px] font-black uppercase tracking-widest ${row.statusColor}`}>
                                                                {renderStatusBadge(effStatus)}
                                                            </span>
                                                        )}
                                                    </td>
                                                    <td className="px-6 py-4">
                                                        {renderExtraStatusBadge(row)}
                                                    </td>
                                                    <td className="px-6 py-4">
                                                        <p className="text-xs text-gray-500 italic truncate max-w-[150px]" title={row.attendanceDetail}>
                                                            {row.attendanceDetail || '-'}
                                                        </p>
                                                    </td>
                                                    <td className="px-6 py-4 text-right">
                                                        {hasPermission('MANUAL_ATTENDANCE', 'edit') && (
                                                            <button
                                                                onClick={() => {
                                                                    setSelectedEmployeeIds([String(row.pr_employee_id)]);
                                                                    setAttendanceDate(row.date.split('T')[0]);
                                                                    setActiveManualTab('entry');
                                                                    window.scrollTo({ top: 0, behavior: 'smooth' });
                                                                }}
                                                                className="text-blue-600 hover:text-blue-800 text-sm font-bold"
                                                            >
                                                                Edit
                                                            </button>
                                                        )}
                                                    </td>
                                                </tr>
                                                );
                                            })
                                        ) : (
                                            <tr>
                                                <td colSpan={10} className="px-6 py-12 text-center text-gray-500 italic">
                                                    No attendance records found for the selected period.
                                                </td>
                                            </tr>
                                        )}
                                    </tbody>
                                </table>
                            </div>

                            {/* Bottom Pagination Footer */}
                            {!viewAllDates && uniqueHistoryDates.length > 1 && (
                                <div className="bg-gray-50 px-6 py-4 border-t border-gray-200 flex flex-col sm:flex-row items-center justify-between gap-4">
                                    <div className="text-xs text-gray-600">
                                        Showing records for <span className="font-bold text-gray-900">{activeDateKey ? new Date(activeDateKey + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : '-'}</span> ({displayedHistoryRows.length} employees) — Page <span className="font-bold text-gray-900">{currentDatePageIndex + 1}</span> of <span className="font-bold text-gray-900">{uniqueHistoryDates.length}</span>
                                    </div>
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                        <button
                                            type="button"
                                            onClick={() => setCurrentDatePageIndex(0)}
                                            disabled={currentDatePageIndex === 0}
                                            className="px-2.5 py-1 text-xs font-bold rounded border bg-white text-gray-700 hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed"
                                        >
                                            « First
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setCurrentDatePageIndex(prev => Math.max(0, prev - 1))}
                                            disabled={currentDatePageIndex === 0}
                                            className="px-2.5 py-1 text-xs font-bold rounded border bg-white text-gray-700 hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed"
                                        >
                                            ‹ Prev Date
                                        </button>

                                        {/* Page pill buttons */}
                                        {Array.from({ length: Math.min(5, uniqueHistoryDates.length) }).map((_, i) => {
                                            let pageIdx = i;
                                            if (uniqueHistoryDates.length > 5) {
                                                if (currentDatePageIndex >= 3 && currentDatePageIndex <= uniqueHistoryDates.length - 3) {
                                                    pageIdx = currentDatePageIndex - 2 + i;
                                                } else if (currentDatePageIndex > uniqueHistoryDates.length - 3) {
                                                    pageIdx = uniqueHistoryDates.length - 5 + i;
                                                }
                                            }
                                            return (
                                                <button
                                                    key={pageIdx}
                                                    type="button"
                                                    onClick={() => setCurrentDatePageIndex(pageIdx)}
                                                    className={`w-7 h-7 text-xs font-bold rounded-md transition ${pageIdx === currentDatePageIndex
                                                        ? 'bg-blue-600 text-white'
                                                        : 'bg-white border text-gray-700 hover:bg-gray-100'
                                                        }`}
                                                >
                                                    {pageIdx + 1}
                                                </button>
                                            );
                                        })}

                                        <button
                                            type="button"
                                            onClick={() => setCurrentDatePageIndex(prev => Math.min(uniqueHistoryDates.length - 1, prev + 1))}
                                            disabled={currentDatePageIndex >= uniqueHistoryDates.length - 1}
                                            className="px-2.5 py-1 text-xs font-bold rounded border bg-white text-gray-700 hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed"
                                        >
                                            Next Date ›
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setCurrentDatePageIndex(uniqueHistoryDates.length - 1)}
                                            disabled={currentDatePageIndex >= uniqueHistoryDates.length - 1}
                                            className="px-2.5 py-1 text-xs font-bold rounded border bg-white text-gray-700 hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed"
                                        >
                                            Last »
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                )}
            </div>

            {showDeleteModal && (
                <div role="dialog" aria-modal="true" className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
                    <div className="bg-white rounded-lg shadow-xl max-w-md w-full p-6">
                        <h3 className="text-lg font-bold text-red-600 mb-4">Delete Attendance</h3>
                        <p className="text-sm text-gray-600 mb-6">Are you sure you want to delete all attendance records for {memoizedSelectedEmployeeName || 'this employee'} in the selected date range?</p>
                        <div className="flex justify-end gap-3">
                            <button
                                onClick={() => setShowDeleteModal(false)}
                                className="px-4 py-2 bg-gray-100 text-gray-700 rounded font-bold"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={handleDeleteAttendance}
                                disabled={deleteLoading}
                                className="px-4 py-2 bg-red-600 text-white rounded font-bold hover:bg-red-700 disabled:opacity-50"
                            >
                                {deleteLoading ? 'Deleting...' : 'Yes, Delete'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <InputFocusFix />
        </div>
    );
}