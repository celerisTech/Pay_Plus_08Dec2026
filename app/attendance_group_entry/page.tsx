'use client';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useModal } from '@/components/ModalProvider';
import {
    CalendarCheck, CalendarX, FileText, Building2, Users, ChevronDown, Check, X, Save
} from 'lucide-react';
import InputFocusFix from "@/components/InputFocusFix";
import { focusOnPrimary } from "@/lib/utils/fixInputFocus";
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from "@/app/utils/authHelper";
import { getActiveCompanyId, resolveActiveCompany } from "@/app/utils/companyHelper";
import { matchesEmployeeFilter, getEmployeeDisplayName } from "@/lib/utils/employeeFilter";
import {
    AutoSundayCompanyLike,
    HolidayMasterLike,
    findApplicableHolidayForEmployee,
    holidayStatusAndDetail,
    isAutoSundayWeekOffForDate,
    normalizeHolidayDateStr,
} from '@/lib/holiday-utils';
const get24HourTime = (time12h: string, ampm: string): string => {
    if (!time12h) return "";
    const parts = time12h.split(":");
    let hours = parseInt(parts[0], 10);
    const minutes = parts[1] || "00";
    if (isNaN(hours)) return "";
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
    let hours = parseInt(parts[0], 10);
    const minutes = parts[1] || "00";
    if (isNaN(hours)) return { time12h: "09:00", ampm: "AM" };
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
    let hours = parseInt(parts[0], 10);
    const minutes = parts[1];
    if (isNaN(hours)) return timeStr;
    const ampm = hours >= 12 ? "PM" : "AM";
    hours = hours % 12;
    hours = hours ? hours : 12; // hour '0' should be '12'
    const strHours = hours < 10 ? `0${hours}` : hours.toString();
    return `${strHours}:${minutes} ${ampm}`;
};
const toInputTimeValue = (val: string | null | undefined): string => {
    if (!val || val === '-' || val === '00:00:00' || val === '00:00') return '';
    let str = String(val).trim();
    if (str.includes(' ')) {
        const parts = str.split(' ');
        if (parts[0].includes('-') && parts[1]) {
            str = parts[1];
        } else if (parts[1] === 'AM' || parts[1] === 'PM') {
            return get24HourTime(parts[0], parts[1]);
        }
    }
    const match = str.match(/(\d{1,2}):(\d{2})/);
    if (match) {
        return `${match[1].padStart(2, '0')}:${match[2]}`;
    }
    return '';
};
const extractTimesFromPunches = (punchRecordsStr: string | null | undefined): { inTime?: string; outTime?: string } => {
    if (!punchRecordsStr || punchRecordsStr === '-') return {};
    const trimmed = String(punchRecordsStr).trim();
    if (!trimmed.startsWith('[')) return {};
    try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed) && parsed.length > 0) {
            const validPunches = parsed
                .map((p: any) => p?.time || p?.punch_time || p?.punchTime || '')
                .filter((t: string) => Boolean(t && t !== '-' && t !== '00:00:00'));
            if (validPunches.length === 1) {
                return { inTime: toInputTimeValue(validPunches[0]) };
            } else if (validPunches.length >= 2) {
                return {
                    inTime: toInputTimeValue(validPunches[0]),
                    outTime: toInputTimeValue(validPunches[validPunches.length - 1])
                };
            }
        }
    } catch {
        // Ignore JSON parse error
    }
    return {};
};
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
    const [selectedCompanyId, setSelectedCompanyId] = useState<string>(() => getActiveCompanyId());
    const [loadingEmployees, setLoadingEmployees] = useState<boolean>(true);
    const [activeManualTab, setActiveManualTab] = useState<'group' | 'entry' | 'records'>('group');
    const [departments, setDepartments] = useState<any[]>([]);
    const [selectedDepartmentId, setSelectedDepartmentId] = useState<string>('');
    const [subdepartments, setSubdepartments] = useState<any[]>([]);
    const [selectedSubdepartmentId, setSelectedSubdepartmentId] = useState<string>('');
    const [designations, setDesignations] = useState<any[]>([]);
    const [selectedDesignationId, setSelectedDesignationId] = useState<string>('');
    const [employees, setEmployees] = useState<Employee[]>([]);
    const [selectedEmployeeIds, setSelectedEmployeeIds] = useState<string[]>([]);
    const [selectedEmployeeId, setSelectedEmployeeId] = useState<string>(''); // For records tab backwards compatibility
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

    // New states for Absent/Leave
    const [isAbsent, setIsAbsent] = useState<boolean>(false);
    const [isLeave, setIsLeave] = useState<boolean>(false);
    const [leaveType, setLeaveType] = useState<string>('');
    const [leaveTypes, setLeaveTypes] = useState<{ pr_leave_code: string; pr_leave_name: string }[]>([]);

    // Group Entry States (Monthly Attendance Register)
    const getCurrentMonthStr = () => {
        const today = new Date();
        const year = today.getFullYear();
        const month = String(today.getMonth() + 1).padStart(2, '0');
        return `${year}-${month}`;
    };

    const getTodayDateStr = () => {
        const today = new Date();
        const year = today.getFullYear();
        const month = String(today.getMonth() + 1).padStart(2, '0');
        const day = String(today.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    };

    const getDayName = (dateString: string) => {
        if (!dateString) return '';
        const date = new Date(dateString + 'T00:00:00');
        return isNaN(date.getTime()) ? '' : date.toLocaleDateString('en-US', { weekday: 'long' });
    };

    // Group Entry States (Monthly Attendance Register)
    const [selectedGroupMonth, setSelectedGroupMonth] = useState<string>(getCurrentMonthStr());
    const [bulkActionDate, setBulkActionDate] = useState<string>(getTodayDateStr());
    const [monthlyHolidays, setMonthlyHolidays] = useState<HolidayMasterLike[]>([]);
    const [monthlyHolidaysMap, setMonthlyHolidaysMap] = useState<Map<string, { name: string; type: string }>>(new Map());
    const [groupAttendanceMap, setGroupAttendanceMap] = useState<Map<string, {
        status: string;
        checkIn?: string;
        checkOut?: string;
        leaveType?: string;
        notes?: string;
        punchRecords?: string;
        shiftStart?: string;
        shiftEnd?: string;
        [key: string]: any;
    }>>(new Map());
    const [loadingGroupAttendance, setLoadingGroupAttendance] = useState<boolean>(false);
    const [autoSundayConfig, setAutoSundayConfig] = useState<AutoSundayCompanyLike | null>(null);
    const [groupSearchTerm, setGroupSearchTerm] = useState<string>('');

    const handleMonthChange = (newMonth: string) => {
        setSelectedGroupMonth(newMonth);
        if (!newMonth) return;

        const [yearStr, monthStr] = newMonth.split('-');
        const year = parseInt(yearStr, 10);
        const month = parseInt(monthStr, 10);
        const daysInNewMonth = new Date(year, month, 0).getDate();

        const today = new Date();
        const isCurrentMonth = today.getFullYear() === year && (today.getMonth() + 1) === month;

        let targetDay: number;
        if (isCurrentMonth) {
            targetDay = today.getDate();
        } else {
            const prevDay = bulkActionDate ? parseInt(bulkActionDate.split('-')[2], 10) : today.getDate();
            targetDay = Math.min(Math.max(prevDay || 1, 1), daysInNewMonth);
        }

        const formattedDay = String(targetDay).padStart(2, '0');
        const newDateStr = `${newMonth}-${formattedDay}`;
        setBulkActionDate(newDateStr);
    };

    // Cell Interaction Modal States
    const [cellModalOpen, setCellModalOpen] = useState<boolean>(false);
    const [isBulkMode, setIsBulkMode] = useState<boolean>(false);
    const [selectedCell, setSelectedCell] = useState<{
        employee: Employee;
        day: number;
        dateStr: string;
        currentStatus: string;
        cellRecord?: any;
    } | null>(null);
    const [modalTargetStatus, setModalTargetStatus] = useState<'PRESENT' | 'OD' | 'LEAVE' | 'HALF_DAY' | 'ABSENT' | 'HOLIDAY' | 'WEEK_OFF'>('PRESENT');
    const [modalCheckInTime, setModalCheckInTime] = useState<string>('09:00');
    const [modalCheckOutTime, setModalCheckOutTime] = useState<string>('18:00');
    const [modalLeaveType, setModalLeaveType] = useState<string>('Casual Leave (CL)');
    const [modalLeavePayType, setModalLeavePayType] = useState<'PAID' | 'UNPAID'>('PAID');
    const [customLeaveTypeList, setCustomLeaveTypeList] = useState<string[]>([]);
    const [showCustomLeaveInput, setShowCustomLeaveInput] = useState<boolean>(false);
    const [customLeaveInputText, setCustomLeaveInputText] = useState<string>('');

    const handleAddCustomLeaveType = () => {
        const val = customLeaveInputText.trim();
        if (!val) return;
        if (!customLeaveTypeList.includes(val) && !leaveTypes.some(lt => lt.pr_leave_name === val)) {
            setCustomLeaveTypeList(prev => [...prev, val]);
        }
        setModalLeaveType(val);
        setCustomLeaveInputText('');
        setShowCustomLeaveInput(false);
    };

    const [modalHalfDaySession, setModalHalfDaySession] = useState<'Morning Half' | 'Afternoon Half'>('Morning Half');
    const [modalNotes, setModalNotes] = useState<string>('');
    const [savingCell, setSavingCell] = useState<boolean>(false);
    const [savingBulk, setSavingBulk] = useState<boolean>(false);
    const [bulkTargetStatus, setBulkTargetStatus] = useState<'PRESENT' | 'OD' | 'ABSENT' | 'LEAVE' | 'HALF_DAY' | 'HOLIDAY' | 'WEEK_OFF'>('PRESENT');
    const [bulkApplyEntireMonth, setBulkApplyEntireMonth] = useState<boolean>(false);

    const getEffectiveCellStatus = (
        empId: number,
        dateStr: string,
        isSunday: boolean
    ) => {
        const empObj = employees.find(e => Number(e.pr_employee_id) === Number(empId) || Number(e.id) === Number(empId));
        const cellKey = `${empId}_${dateStr}`;
        const altCellKey = empObj?.id && Number(empObj.id) !== Number(empId) ? `${empObj.id}_${dateStr}` : '';
        const cellRecord = groupAttendanceMap.get(cellKey) || (altCellKey ? groupAttendanceMap.get(altCellKey) : undefined);
        let rawStatus = cellRecord?.status;

        const hasPunches = !!(cellRecord?.checkIn || cellRecord?.checkOut);
        const empDeptId = (empObj as any)?.effective_department_id || (empObj as any)?.pr_department_id;
        const empDeptName = (empObj as any)?.pr_department_name || (
            empDeptId ? departments.find(d => String(d.pr_department_id) === String(empDeptId))?.pr_department_name : undefined
        ) || null;
        const matchedHoliday = findApplicableHolidayForEmployee(monthlyHolidays, dateStr, empDeptName);
        const fallbackHoliday = !matchedHoliday && monthlyHolidaysMap.has(dateStr)
            ? { pr_holiday_name: monthlyHolidaysMap.get(dateStr)!.name, pr_holiday_date: dateStr, pr_applicable_branch: 'ALL', pr_is_active: 1 }
            : null;
        const effectiveHoliday = matchedHoliday || (monthlyHolidays.length === 0 ? fallbackHoliday : null);
        const holidayMapped = effectiveHoliday ? holidayStatusAndDetail(effectiveHoliday.pr_holiday_name) : null;
        const todayStr = getTodayDateStr();
        const isFuture = dateStr > todayStr;

        if (!rawStatus) {
            if (holidayMapped) {
                rawStatus = holidayMapped.status;
            } else if (isSunday && isAutoSundayWeekOffForDate(autoSundayConfig, dateStr)) {
                rawStatus = 'WEEK_OFF';
            } else if (isFuture) {
                rawStatus = 'UPCOMING';
            } else {
                rawStatus = 'ABSENT';
            }
        } else if (!hasPunches && (rawStatus === 'ABSENT' || rawStatus === 'A' || rawStatus === 'MISSING' || rawStatus === 'NOT_RECORDED')) {
            if (holidayMapped) {
                rawStatus = holidayMapped.status;
            } else if (isSunday && isAutoSundayWeekOffForDate(autoSundayConfig, dateStr)) {
                rawStatus = 'WEEK_OFF';
            } else if (isFuture) {
                rawStatus = 'UPCOMING';
            }
        }

        const hasIn = Boolean(cellRecord?.checkIn && cellRecord.checkIn !== '-' && cellRecord.checkIn !== '00:00:00');
        const hasOut = Boolean(cellRecord?.checkOut && cellRecord.checkOut !== '-' && cellRecord.checkOut !== '00:00:00' && cellRecord.checkOut !== cellRecord?.checkIn);
        const upperRaw = (rawStatus || '').toUpperCase().trim();
        const isLeaveStatus =
            upperRaw === 'LEAVE' ||
            String(cellRecord?.leaveType || '').startsWith('On Leave:') ||
            !['', 'P', 'PRESENT', 'A', 'ABSENT', 'HD', 'HALF_DAY', 'OD', 'ON_DUTY', 'HOLIDAY', 'H', 'WEEK_OFF', 'WO', 'WEEKOFF', 'MISSING', 'NOT_RECORDED', 'UPCOMING'].includes(upperRaw);
        const isMissedPunch = !isLeaveStatus && !['HOLIDAY', 'WEEK_OFF', 'WO', 'WEEKOFF', 'LEAVE'].includes(upperRaw) && (
            (hasIn && !hasOut) || (!hasIn && hasOut)
        );

        if (isMissedPunch) {
            const punchTime = (hasIn ? cellRecord?.checkIn : cellRecord?.checkOut) || '00:00:00';
            const cleanT = punchTime.includes(' ') ? punchTime.split(' ')[1] : punchTime;
            const parts = cleanT.split(':');
            const fmtT = parts.length === 2 ? `${cleanT}:00` : cleanT;
            const punchDateObj = new Date(`${dateStr}T${fmtT || '00:00:00'}`);
            if (!isNaN(punchDateObj.getTime())) {
                const diffH = (Date.now() - punchDateObj.getTime()) / (1000 * 60 * 60);
                if (diffH >= 24) {
                    rawStatus = 'ABSENT';
                }
            }
        }

        let badge = getCellBadgeStyle(rawStatus);
        if (isMissedPunch) {
            badge = {
                bg: 'bg-gradient-to-br from-pink-600 via-rose-600 to-pink-700 hover:from-pink-700 hover:to-rose-700 text-white border-pink-800 font-black shadow-xs ring-1 ring-inset ring-pink-300/40',
                label: 'M'
            };
        }

        return { status: rawStatus, badge, cellRecord, isFuture, isMissedPunch };
    };

    // Holiday Calendar Modal States inside Group Entry
    const [isHolidayModalOpen, setIsHolidayModalOpen] = useState<boolean>(false);
    const [isHolidayDeptDropdownOpen, setIsHolidayDeptDropdownOpen] = useState<boolean>(false);
    const [submittingHoliday, setSubmittingHoliday] = useState<boolean>(false);
    const [holidayFormData, setHolidayFormData] = useState<{
        pr_holiday_name: string;
        pr_holiday_date: string;
        pr_holiday_type: 'PAID' | 'UNPAID';
        pr_holiday_session: 'FULL_DAY' | 'MORNING_HALF' | 'EVENING_HALF';
        pr_applicable_branch: string;
        pr_description: string;
    }>({
        pr_holiday_name: '',
        pr_holiday_date: getTodayDateStr(),
        pr_holiday_type: 'PAID',
        pr_holiday_session: 'FULL_DAY',
        pr_applicable_branch: 'ALL',
        pr_description: ''
    });
    const holidayDeptDropdownRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (holidayDeptDropdownRef.current && !holidayDeptDropdownRef.current.contains(event.target as Node)) {
                setIsHolidayDeptDropdownOpen(false);
            }
        };
        if (isHolidayDeptDropdownOpen) {
            document.addEventListener('mousedown', handleClickOutside);
        }
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, [isHolidayDeptDropdownOpen]);

    const openHolidayModal = (targetDate?: string) => {
        const effectiveDate = targetDate || getTodayDateStr();
        setHolidayFormData({
            pr_holiday_name: '',
            pr_holiday_date: effectiveDate,
            pr_holiday_type: 'PAID',
            pr_holiday_session: 'FULL_DAY',
            pr_applicable_branch: 'ALL',
            pr_description: ''
        });
        setIsHolidayDeptDropdownOpen(false);
        setIsHolidayModalOpen(true);
    };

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
        return formatTimeTo12Hour(timeString);
    };

    const formatHoursToHM = (hours: number | string | null | undefined) => {
        if (hours === null || hours === undefined || hours === '') return '-';
        const hrs = typeof hours === 'string' ? parseFloat(hours) : hours;
        if (isNaN(hrs) || hrs === 0) return '0m';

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

    const getStatusIcon = (status: string) => {
        switch (status) {
            case 'PRESENT':
                return (
                    <div className="w-6 h-6 bg-green-100 rounded-full flex items-center justify-center">
                        <svg className="w-4 h-4 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                        </svg>
                    </div>
                );
            case 'ABSENT':
                return (
                    <div className="w-6 h-6 bg-red-100 rounded-full flex items-center justify-center">
                        <svg className="w-4 h-4 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                    </div>
                );
            case 'HALF_DAY':
                return (
                    <div className="w-6 h-6 bg-yellow-100 rounded-full flex items-center justify-center">
                        <svg className="w-4 h-4 text-yellow-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                        </svg>
                    </div>
                );
            default:
                return (
                    <div className="w-6 h-6 bg-blue-100 rounded-full flex items-center justify-center">
                        <svg className="w-4 h-4 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                        </svg>
                    </div>
                );
        }
    };

    const timeToMinutesStr = (t: string) => {
        const parts = t.split(':').map((p) => parseInt(p, 10));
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
                const companyList = Array.isArray(data.data) ? data.data : [];
                setCompanies(companyList);
                const params = new URLSearchParams(window.location.search);
                const queryCompanyId = params.get('companyId');
                let targetComp = null;

                if (queryCompanyId) {
                    setSelectedCompanyId(queryCompanyId);
                    targetComp = companyList.find((c: any) => String(c.pr_company_id) === queryCompanyId);
                } else if (companyList.length > 0) {
                    targetComp = selectedCompanyId
                        ? companyList.find((c: any) => String(c.pr_company_id) === selectedCompanyId) || resolveActiveCompany(companyList)
                        : resolveActiveCompany(companyList);
                    if (targetComp && !selectedCompanyId) {
                        setSelectedCompanyId(String(targetComp.pr_company_id));
                    }
                }

                if (targetComp && targetComp.pr_full_day_hours) {
                    setFullDayHours(parseFloat(targetComp.pr_full_day_hours));
                }
                if (companyList.length === 0) {
                    setLoadingEmployees(false);
                }
            } else {
                setLoadingEmployees(false);
            }
        } catch (err) {
            setLoadingEmployees(false);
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
        setLoadingEmployees(true);
        try {
            const res = await authenticatedFetch(`/api/employee?company_id=${companyId}&date=${dateStr}&exclude_photo=true`);
            const data = await res.json();
            if (res.ok && data.success) {
                setEmployees(Array.isArray(data.data) ? data.data : []);
            }
        } catch (err) {
            console.error('Failed to fetch employees:', err);
        } finally {
            setLoadingEmployees(false);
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

    const fetchExistingAttendance = useCallback(async () => {
        try {
            const res = await authenticatedFetch(`/api/attendance_manual_entry?employeeId=${selectedEmployeeIds[0]}&date=${attendanceDate}`
            );
            const data: { success: boolean; data?: AttendanceData[] } = await res.json();

            if (res.ok && data.success && data.data && data.data.length > 0) {
                const attendance = data.data[0];
                setExistingAttendance(attendance);

                if (attendance.sessions && attendance.sessions.length > 0) {
                    const mappedSessions = attendance.sessions.map((s: any) => {
                        const inTimeStr = s.check_in ? s.check_in.toString() : '';
                        const formattedIn = inTimeStr ? (inTimeStr.includes(' ') ? inTimeStr.split(' ')[1].substring(0, 5) : inTimeStr.substring(0, 5)) : '';

                        const outTimeStr = s.check_out ? s.check_out.toString() : '';
                        const formattedOut = outTimeStr ? (outTimeStr.includes(' ') ? outTimeStr.split(' ')[1].substring(0, 5) : outTimeStr.substring(0, 5)) : '';

                        const parsedIn = parse24HourTime(formattedIn);
                        const parsedOut = parse24HourTime(formattedOut);
                        return {
                            inVal: formattedIn || '',
                            inAmPm: 'AM',
                            outVal: formattedOut || '',
                            outAmPm: 'AM'
                        };
                    });
                    setSessions(mappedSessions);
                } else {
                    const inTimeStr = attendance.pr_check_in ? attendance.pr_check_in.toString() : '';
                    const formattedIn = inTimeStr ? (inTimeStr.includes(' ') ? inTimeStr.split(' ')[1].substring(0, 5) : inTimeStr.substring(0, 5)) : '';

                    const outTimeStr = attendance.pr_check_out ? attendance.pr_check_out.toString() : '';
                    const formattedOut = outTimeStr ? (outTimeStr.includes(' ') ? outTimeStr.split(' ')[1].substring(0, 5) : outTimeStr.substring(0, 5)) : '';

                    const parsedIn = parse24HourTime(formattedIn);
                    const parsedOut = parse24HourTime(formattedOut);
                    setSessions([{
                        inVal: formattedIn || '',
                        inAmPm: 'AM',
                        outVal: formattedOut || '',
                        outAmPm: 'AM'
                    }]);
                }

                const targetComp = companies.find(c => String(c.pr_company_id) === selectedCompanyId);
                const companyDefault = targetComp && targetComp.pr_full_day_hours ? parseFloat(String(targetComp.pr_full_day_hours)) : 0;
                setFullDayHours(attendance.pr_full_day_hours ? parseFloat(String(attendance.pr_full_day_hours)) : companyDefault);

                if (attendance.pr_status === 'ABSENT') {
                    setIsAbsent(false);
                    setIsLeave(false);
                } else if (attendance.pr_status && attendance.pr_status !== 'NOT_RECORDED' && attendance.pr_status !== 'PRESENT' && attendance.pr_status !== 'ABSENT' && attendance.pr_status !== 'HALF_DAY') {
                    // Any dynamic leave code
                    setIsLeave(true);
                    setIsAbsent(false);
                    setLeaveType(attendance.pr_status);
                } else {
                    setIsAbsent(false);
                    setIsLeave(false);
                }

                if (attendance.pr_status !== 'NOT_RECORDED') {
                    setMessage({
                        type: 'info',
                        text: `Found existing attendance record (Status: ${attendance.pr_status})`
                    });
                }
            } else {
                setExistingAttendance(null);
                setSessions([{ inVal: '', inAmPm: 'AM', outVal: '', outAmPm: 'AM' }]);
                setIsAbsent(false);
                setIsLeave(false);
            }
        } catch (err) {
            console.error('Failed to fetch existing attendance:', err);
        }
    }, [selectedEmployeeIds, attendanceDate]);
    useEffect(() => {
        if (selectedDepartmentId) {
            fetchSubdepartments(selectedDepartmentId);
            fetchDesignations(selectedDepartmentId);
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
            const idA = String(a.pr_employee_id ?? a.id ?? '').trim();
            const idB = String(b.pr_employee_id ?? b.id ?? '').trim();
            const comp = idA.localeCompare(idB, undefined, { numeric: true, sensitivity: 'base' });
            if (comp !== 0) return comp;
            return getEmployeeDisplayName(a).localeCompare(getEmployeeDisplayName(b));
        });
    }, [employees, searchTerm, selectedDepartmentId, selectedSubdepartmentId, selectedDesignationId]);

    const memoizedCompanyName = useMemo(() => {
        if (companies.length === 0) return 'Loading...';
        return companies.find(c => String(c.pr_company_id) === String(selectedCompanyId))?.pr_company_name || companies[0].pr_company_name;
    }, [companies, selectedCompanyId]);

    const memoizedSelectedEmployee = useMemo(() => {
        return employees.find(emp => String(emp.pr_employee_id) === String(selectedEmployeeId));
    }, [employees, selectedEmployeeId]);

    const memoizedSelectedEmployeeName = useMemo(() => {
        if (selectedEmployeeIds.length === 0) return '';
        if (selectedEmployeeIds.length === 1) {
            const emp = employees.find(e => String(e.pr_employee_id) === String(selectedEmployeeIds[0]));
            if (!emp) return '';
            return `${getEmployeeDisplayName(emp)} (ID: ${emp.pr_employee_id})`;
        }
        return `${selectedEmployeeIds.length} Employees Selected`;
    }, [employees, selectedEmployeeIds]);

    const memoizedReportStats = useMemo(() => {
        const totalRecords = historyAttendance.length;
        const presentDays = historyAttendance.filter(a => a.status === 'PRESENT').length;
        const totalOTHours = historyAttendance.reduce((acc, a) => acc + parseFloat(a.otHours || '0'), 0);
        const totalOT = totalOTHours;
        const totalWork = historyAttendance.reduce((acc, a) => acc + parseFloat(a.workHours || '0'), 0);
        const avgWorkHours = totalRecords > 0 ? (totalWork / totalRecords) : 0;

        return {
            totalRecords,
            presentDays,
            totalOT,
            avgWorkHours
        };
    }, [historyAttendance]);

    const processedHistory = useMemo(() => {
        return historyAttendance.map(row => {
            let otExplanation = '';
            if (parseFloat(row.otHours) > 0 && row.checkOut && row.shiftEnd) {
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
            // else leave as blue for dynamic leave codes

            return {
                ...row,
                otExplanation,
                isLate,
                isEarly,
                statusColor
            };
        });
    }, [historyAttendance]);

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

    const removeSelectedEmployee = (idToRemove: string) => {
        setSelectedEmployeeIds(prev => prev.filter(id => id !== idToRemove));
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
        const params = new URLSearchParams(window.location.search);
        const dateParam = params.get('date');
        if (dateParam) {
            setAttendanceDate(dateParam);
        }
    }, []);

    useEffect(() => {
        fetchCompanies();
    }, []);

    useEffect(() => {
        if (!selectedCompanyId) return;
        fetchDepartments(selectedCompanyId);
        fetchLeaveTypes(selectedCompanyId);
        setSelectedDepartmentId('');

        const params = new URLSearchParams(window.location.search);
        const queryEmployeeId = params.get('employeeId');

        if (queryEmployeeId && selectedEmployeeIds.length === 0) {
            setSelectedEmployeeIds([queryEmployeeId]);
        } else if (!queryEmployeeId && selectedEmployeeIds.length === 0) {
            setSearchTerm('');
        }
        setIsDropdownOpen(false);
    }, [selectedCompanyId]);

    useEffect(() => {
        if (!selectedCompanyId) return;
        fetchEmployees(selectedCompanyId, attendanceDate || new Date().toISOString().split('T')[0]);
    }, [selectedCompanyId, attendanceDate]);

    useEffect(() => {
        if (!selectedCompanyId || companies.length === 0) return;
        const targetComp = companies.find(c => String(c.pr_company_id) === selectedCompanyId);
        if (targetComp && targetComp.pr_full_day_hours) {
            setFullDayHours(parseFloat(String(targetComp.pr_full_day_hours)));
        }
    }, [selectedCompanyId, companies]);

    // Automatically resolve selected employee ID into employee name, department, and designation
    useEffect(() => {
        if (selectedEmployeeIds.length === 1 && employees.length > 0) {
            const targetId = selectedEmployeeIds[0];
            const emp = employees.find(e =>
                String(e.id) === String(targetId) ||
                String(e.pr_employee_id) === String(targetId)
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
            fetchExistingAttendance();
        } else {
            setExistingAttendance(null);
            setSessions([{ inVal: '', inAmPm: 'AM', outVal: '', outAmPm: 'AM' }]);
            setIsAbsent(false);
            setIsLeave(false);
        }
    }, [selectedEmployeeIds, attendanceDate, fetchExistingAttendance]);

    useEffect(() => {
        if (activeManualTab === 'records' && selectedCompanyId) {
            fetchHistory();
        }
    }, [activeManualTab, selectedCompanyId, selectedEmployeeIds, selectedDepartmentId, historyStartDate, historyEndDate, historyStatus, fetchHistory]);

    useEffect(() => {
        if (isAbsent || isLeave) {
            setSessions([{ inVal: '', inAmPm: 'AM', outVal: '', outAmPm: 'AM' }]);
        }
    }, [isAbsent, isLeave]);

    useEffect(() => {
        const hasTime = sessions.some(s => s.inVal || s.outVal);
        if (hasTime) {
            setIsAbsent(false);
            setIsLeave(false);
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
        if (!hasTime && !isAbsent && !isLeave) {
            setMessage({
                type: 'error',
                text: 'Please enter check-in/check-out times or mark as absent/leave'
            });
            return;
        }

        setSaving(true);
        setMessage(null);
        try {
            const payload: any = {
                pr_employee_id: parseInt(selectedEmployeeIds[0]),
                pr_company_id: parseInt(selectedCompanyId),
                attendance_date: attendanceDate,
                full_day_hours: fullDayHours,
                notes: notes.trim(),
                created_by: user?.userId || 'SYSTEM'
            };

            if (isAbsent) {
                payload.status = 'ABSENT';
                payload.check_in_time = null;
                payload.check_out_time = null;
                payload.sessions = [];
            } else if (isLeave) {
                payload.status = 'LEAVE';
                payload.check_in_time = null;
                payload.check_out_time = null;
                payload.sessions = [];
                payload.leave_type = leaveType;
                if (!notes.includes(leaveType)) {
                    payload.notes = `${notes} ${leaveType} Leave`.trim();
                }
            } else {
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
                fetchExistingAttendance();
                fetchHistory();
                setNotes('');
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
                setNotes('');
                fetchHistory();
                setTimeout(() => focusOnPrimary(), 100);
            } else {
                setMessage({ type: 'error', text: 'Failed to delete attendance record' });
            }
        } catch (err) {
            console.error('Delete error:', err);
            setMessage({ type: 'error', text: 'An error occurred while deleting' });
        }
    };

    // Group Entry Monthly Register Helper Functions
    const getMonthDetails = (yearMonthStr: string) => {
        const [yearStr, monthStr] = yearMonthStr.split('-');
        const year = parseInt(yearStr, 10) || new Date().getFullYear();
        const month = parseInt(monthStr, 10) || (new Date().getMonth() + 1);
        const daysInMonth = new Date(year, month, 0).getDate();
        const dayNames = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

        const days = [];
        for (let d = 1; d <= daysInMonth; d++) {
            const dateObj = new Date(year, month - 1, d);
            const dayOfWeek = dateObj.getDay();
            const dayInitial = dayNames[dayOfWeek];
            const isSunday = dayOfWeek === 0;
            const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
            days.push({ day: d, dayInitial, isSunday, dateStr });
        }
        return { year, month, daysInMonth, days };
    };

    const fetchGroupMonthlyAttendance = useCallback(async (silent: boolean = false) => {
        if (!selectedCompanyId || !selectedGroupMonth) return;
        const [yearStr, monthStr] = selectedGroupMonth.split('-');
        const year = parseInt(yearStr, 10);
        const month = parseInt(monthStr, 10);
        const daysInMonth = new Date(year, month, 0).getDate();
        const startDate = `${selectedGroupMonth}-01`;
        const endDate = `${selectedGroupMonth}-${String(daysInMonth).padStart(2, '0')}`;

        try {
            if (!silent) setLoadingGroupAttendance(true);
            const params = new URLSearchParams();
            params.append('companyId', selectedCompanyId);
            params.append('startDate', startDate);
            params.append('endDate', endDate);

            const [res, holRes, toggleRes] = await Promise.all([
                authenticatedFetch(`/api/attendance?${params.toString()}`, { cache: 'no-store' }),
                authenticatedFetch(`/api/holiday?companyId=${selectedCompanyId}&year=${year}`, { cache: 'no-store' }),
                authenticatedFetch(`/api/company/week-off-toggle?companyId=${selectedCompanyId}`, { cache: 'no-store' })
            ]);

            const data = await res.json();
            const holData = await holRes.json();
            try {
                const toggleData = await toggleRes.json();
                if (toggleData.success) {
                    setAutoSundayConfig({
                        autoSundayWeekOff: Boolean(toggleData.autoSundayWeekOff),
                        autoSundayWeekOffUntil: toggleData.autoSundayWeekOffUntil || null,
                        autoSundayWeekOffHistory: toggleData.autoSundayWeekOffHistory ?? null,
                    });
                } else {
                    setAutoSundayConfig(null);
                }
            } catch {
                setAutoSundayConfig(null);
            }

            // Populate full holiday list + monthlyHolidaysMap
            const monthHolidaysList: HolidayMasterLike[] = [];
            const holidaysMap = new Map<string, { name: string; type: string }>();
            if (holRes.ok && holData.data && Array.isArray(holData.data)) {
                holData.data.forEach((h: any) => {
                    const hDate = normalizeHolidayDateStr(h.pr_holiday_date);
                    if (hDate && hDate.startsWith(selectedGroupMonth)) {
                        monthHolidaysList.push(h);
                        holidaysMap.set(hDate, {
                            name: h.pr_holiday_name,
                            type: h.pr_holiday_type || 'PAID'
                        });
                    }
                });
            }
            setMonthlyHolidays(monthHolidaysList);
            setMonthlyHolidaysMap(holidaysMap);

            if (res.ok && data.data) {
                const newMap = new Map<string, any>();
                data.data.forEach((rec: any) => {
                    const datePart = normalizeHolidayDateStr(rec.date || rec.pr_attendance_date);
                    if (!datePart) return;
                    const entry = {
                        ...rec,
                        status: rec.status,
                        checkIn: rec.checkIn || rec.pr_check_in,
                        checkOut: rec.checkOut || rec.pr_check_out,
                        leaveType: rec.attendanceDetail || rec.pr_status,
                        notes: rec.notes || rec.pr_notes || '',
                        punchRecords: rec.punchRecords || rec.pr_punch_records,
                        shiftStart: rec.shiftStart,
                        shiftEnd: rec.shiftEnd
                    };
                    if (rec.pr_employee_id != null) newMap.set(`${rec.pr_employee_id}_${datePart}`, entry);
                    if (rec.id != null) newMap.set(`${rec.id}_${datePart}`, entry);
                    if (rec.pr_business_id != null) newMap.set(`${rec.pr_business_id}_${datePart}`, entry);
                });
                setGroupAttendanceMap(newMap);
            }
        } catch (err) {
            console.error('Failed to fetch group monthly attendance:', err);
        } finally {
            if (!silent) setLoadingGroupAttendance(false);
        }
    }, [selectedCompanyId, selectedGroupMonth]);

    useEffect(() => {
        if (activeManualTab === 'group' && selectedCompanyId) {
            fetchGroupMonthlyAttendance();
        }
    }, [activeManualTab, selectedCompanyId, selectedGroupMonth, fetchGroupMonthlyAttendance]);

    useEffect(() => {
        if (activeManualTab !== 'group' || !selectedCompanyId) return;

        const handleSilentRefresh = () => {
            if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
            fetchGroupMonthlyAttendance(true);
        };

        const intervalId = setInterval(handleSilentRefresh, 10000);
        window.addEventListener('focus', handleSilentRefresh);
        document.addEventListener('visibilitychange', handleSilentRefresh);

        return () => {
            clearInterval(intervalId);
            window.removeEventListener('focus', handleSilentRefresh);
            document.removeEventListener('visibilitychange', handleSilentRefresh);
        };
    }, [activeManualTab, selectedCompanyId, fetchGroupMonthlyAttendance]);

    useEffect(() => {
        const handleEscModals = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            if (cellModalOpen) {
                e.preventDefault();
                e.stopImmediatePropagation();
                setCellModalOpen(false);
                return;
            }
            if (isHolidayModalOpen) {
                e.preventDefault();
                e.stopImmediatePropagation();
                setIsHolidayModalOpen(false);
            }
        };
        window.addEventListener('keydown', handleEscModals, true);
        return () => window.removeEventListener('keydown', handleEscModals, true);
    }, [cellModalOpen, isHolidayModalOpen]);

    const handleSaveHolidayFromGroupEntry = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!selectedCompanyId) {
            await showAlert('Please select a company first.', 'error');
            return;
        }
        if (!holidayFormData.pr_holiday_name.trim()) {
            await showAlert('Please enter a holiday name.', 'error');
            return;
        }
        if (!holidayFormData.pr_holiday_date) {
            await showAlert('Please select a holiday date.', 'error');
            return;
        }

        setSubmittingHoliday(true);
        try {
            // 1. Save to Holiday Calendar module via POST /api/holiday
            const holidayPayload = {
                pr_company_id: parseInt(selectedCompanyId),
                pr_holiday_name: holidayFormData.pr_holiday_name.trim(),
                pr_holiday_date: holidayFormData.pr_holiday_date,
                pr_holiday_type: holidayFormData.pr_holiday_type,
                pr_holiday_session: holidayFormData.pr_holiday_session,
                pr_applicable_branch: (holidayFormData.pr_applicable_branch || 'ALL').trim(),
                pr_description: holidayFormData.pr_description.trim()
            };

            const holidayRes = await authenticatedFetch('/api/holiday', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(holidayPayload)
            });
            const holidayData = await holidayRes.json();

            if (!holidayRes.ok && holidayRes.status !== 409) {
                await showAlert(holidayData.message || 'Failed to save holiday to Holiday Calendar', 'error');
                setSubmittingHoliday(false);
                return;
            }

            // 2. Mark holiday in Attendance for applicable employees (preserve punched-in employees)
            const targetBranch = holidayFormData.pr_applicable_branch;
            const targetDate = holidayFormData.pr_holiday_date;
            const holidayName = holidayFormData.pr_holiday_name.trim();
            const mappedHol = holidayStatusAndDetail(holidayName);

            const affectedEmployees = employees.filter(emp => {
                const empDeptId = (emp as any).effective_department_id || (emp as any).pr_department_id;
                const empDeptName = (emp as any).pr_department_name || (
                    empDeptId ? departments.find(d => String(d.pr_department_id) === String(empDeptId))?.pr_department_name : undefined
                ) || null;
                return Boolean(findApplicableHolidayForEmployee([{
                    pr_holiday_name: holidayName,
                    pr_holiday_date: targetDate,
                    pr_applicable_branch: targetBranch || 'ALL',
                    pr_is_active: 1,
                }], targetDate, empDeptName));
            });

            const newMap = new Map(groupAttendanceMap);
            const recordsToSave: any[] = [];

            affectedEmployees.forEach(emp => {
                const cellKey = `${emp.pr_employee_id}_${targetDate}`;
                const existingCell = newMap.get(cellKey) || (emp.id ? newMap.get(`${emp.id}_${targetDate}`) : undefined);
                if (existingCell?.checkIn || existingCell?.checkOut) {
                    return;
                }
                newMap.set(cellKey, {
                    status: mappedHol.status,
                    leaveType: mappedHol.detail
                });

                recordsToSave.push({
                    pr_employee_id: emp.pr_employee_id,
                    pr_company_id: parseInt(selectedCompanyId),
                    attendance_date: targetDate,
                    full_day_hours: fullDayHours,
                    status: mappedHol.status,
                    check_in_time: null,
                    check_out_time: null,
                    notes: mappedHol.detail,
                    created_by: user?.userId || 'SYSTEM'
                });
            });

            setGroupAttendanceMap(newMap);

            if (recordsToSave.length > 0) {
                const attRes = await authenticatedFetch('/api/attendance_group_entry', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ records: recordsToSave })
                });
                const attData = await attRes.json();
                if (!attRes.ok || !attData.success) {
                    console.warn('Attendance save notification:', attData.message);
                }
            }

            await showAlert(`✅ Holiday "${holidayName}" saved to Holiday Calendar and applied to attendance for ${affectedEmployees.length} employee(s)!`, 'success');

            setIsHolidayModalOpen(false);
            setBulkTargetStatus('PRESENT');
            setHolidayFormData({
                pr_holiday_name: '',
                pr_holiday_date: getTodayDateStr(),
                pr_holiday_type: 'PAID',
                pr_holiday_session: 'FULL_DAY',
                pr_applicable_branch: 'ALL',
                pr_description: ''
            });

            // Refresh monthly attendance to sync totals & badges
            await fetchGroupMonthlyAttendance();
        } catch (err: any) {
            console.error('Error saving holiday from group entry:', err);
            await showAlert('An error occurred while saving the holiday.', 'error');
        } finally {
            setSubmittingHoliday(false);
        }
    };

    const saveGroupCellAttendance = async (
        empId: number,
        dateStr: string,
        status: string,
        options?: { checkIn?: string; checkOut?: string; leaveType?: string; notes?: string }
    ) => {
        const cellKey = `${empId}_${dateStr}`;
        const empObj = employees.find(e => Number(e.pr_employee_id) === Number(empId) || Number(e.id) === Number(empId));
        const altCellKey = empObj?.id && Number(empObj.id) !== Number(empId) ? `${empObj.id}_${dateStr}` : '';
        setGroupAttendanceMap(prev => {
            const next = new Map(prev);
            const prevEntry = prev.get(cellKey) || (altCellKey ? prev.get(altCellKey) : undefined) || {};
            const updatedEntry = {
                ...prevEntry,
                status,
                checkIn: options?.checkIn,
                checkOut: options?.checkOut,
                leaveType: options?.leaveType,
                notes: options?.notes
            };
            next.set(cellKey, updatedEntry);
            if (altCellKey) next.set(altCellKey, updatedEntry);
            return next;
        });

        try {
            const payload: any = {
                pr_employee_id: empId,
                pr_company_id: parseInt(selectedCompanyId),
                attendance_date: dateStr,
                full_day_hours: fullDayHours,
                notes: options?.notes || `Group Entry: ${status}`,
                created_by: user?.userId || 'SYSTEM'
            };

            if (status === 'ABSENT') {
                payload.status = 'ABSENT';
                payload.check_in_time = null;
                payload.check_out_time = null;
            } else if (status === 'HOLIDAY' || status === 'H') {
                payload.status = 'HOLIDAY';
                payload.check_in_time = null;
                payload.check_out_time = null;
            } else if (status === 'WEEK_OFF' || status === 'WO') {
                payload.status = 'WEEK_OFF';
                payload.check_in_time = null;
                payload.check_out_time = null;
                payload.notes = options?.notes || 'Group Entry: Week-off';
            } else if (status === 'LEAVE') {
                payload.status = 'LEAVE';
                payload.leave_type = options?.leaveType || 'Casual Leave (CL)';
                payload.check_in_time = null;
                payload.check_out_time = null;
            } else if (status === 'OD' || status === 'ON_DUTY') {
                payload.status = 'OD';
                payload.notes = options?.notes || 'Group Entry: On Duty (OD)';
                payload.check_in_time = null;
                payload.check_out_time = null;
            } else if (status === 'HALF_DAY') {
                payload.status = 'HALF_DAY';
                payload.check_in_time = options?.checkIn || null;
                payload.check_out_time = options?.checkOut || null;
            } else {
                payload.status = 'PRESENT';
                payload.check_in_time = options?.checkIn || null;
                payload.check_out_time = options?.checkOut || null;
            }

            const res = await authenticatedFetch('/api/attendance_group_entry', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ records: [payload] })
            });
            const data = await res.json();
            if (!res.ok || !data.success) {
                console.error('Save cell failed:', data.message);
            }
        } catch (err) {
            console.error('Error saving group attendance cell:', err);
        }
    };

    const handleCellClick = (emp: Employee, day: number, dateStr: string) => {
        if (!hasPermission('MANUAL_ATTENDANCE', 'create') && !hasPermission('MANUAL_ATTENDANCE', 'edit')) {
            return;
        }
        const isSunday = new Date(dateStr + 'T00:00:00').getDay() === 0;
        const { status: currentStatus, cellRecord, isMissedPunch } = getEffectiveCellStatus(emp.pr_employee_id, dateStr, isSunday);

        // Determine target status for editing:
        // Open with the employee's current recorded status.
        let targetStatus: 'PRESENT' | 'OD' | 'LEAVE' | 'HALF_DAY' | 'ABSENT' | 'HOLIDAY' | 'WEEK_OFF' = 'PRESENT';
        const curUpper = (currentStatus || '').toUpperCase();
        if (isMissedPunch) {
            targetStatus = 'PRESENT';
        } else if (curUpper === 'P' || curUpper === 'PRESENT') {
            targetStatus = 'PRESENT';
        } else if (curUpper === 'OD' || curUpper === 'ON_DUTY') {
            targetStatus = 'OD';
        } else if (curUpper === 'HD' || curUpper === 'HALF_DAY') {
            targetStatus = 'HALF_DAY';
        } else if (curUpper === 'H' || curUpper === 'HOLIDAY') {
            targetStatus = 'HOLIDAY';
        } else if (curUpper === 'WO' || curUpper === 'WEEK_OFF' || curUpper === 'WEEK-OFF' || curUpper === 'WEEKOFF' || curUpper === 'Week-off') {
            targetStatus = 'WEEK_OFF';
        } else if (curUpper === 'L' || curUpper === 'LEAVE' || curUpper === 'CL' || curUpper === 'SL' || curUpper === 'PL' || isLeaveStatus(curUpper)) {
            targetStatus = 'LEAVE';
        } else if (curUpper === 'A' || curUpper === 'ABSENT') {
            targetStatus = 'ABSENT';
        } else {
            targetStatus = 'PRESENT';
        }

        // Extract original recorded times / punches
        const punchTimes = extractTimesFromPunches(cellRecord?.punchRecords);
        const originalCheckIn = toInputTimeValue(cellRecord?.checkIn) || punchTimes.inTime || '';
        const originalCheckOut = toInputTimeValue(cellRecord?.checkOut) || punchTimes.outTime || '';

        setSelectedCell({ employee: emp, day, dateStr, currentStatus, cellRecord });
        setModalTargetStatus(targetStatus);

        if (targetStatus === 'PRESENT') {
            // Only set times if there are real recorded punches; never force hardcoded 09:00 - 18:00
            setModalCheckInTime(originalCheckIn);
            setModalCheckOutTime(originalCheckOut);
            setModalNotes(cellRecord?.notes || '');
        } else if (targetStatus === 'OD') {
            setModalCheckInTime('');
            setModalCheckOutTime('');
            setModalNotes(cellRecord?.notes || 'On Duty (OD)');
        } else if (targetStatus === 'LEAVE') {
            setModalLeaveType(cellRecord?.leaveType || leaveTypes[0]?.pr_leave_name || 'Casual Leave (CL)');
            if (cellRecord?.notes?.includes('[UNPAID]') || cellRecord?.leaveType?.includes('LOP')) {
                setModalLeavePayType('UNPAID');
            } else {
                setModalLeavePayType('PAID');
            }
            setModalNotes(cellRecord?.notes || '');
        } else if (targetStatus === 'HALF_DAY') {
            const isAfternoon = originalCheckIn && parseInt(originalCheckIn.split(':')[0], 10) >= 12;
            setModalHalfDaySession(isAfternoon ? 'Afternoon Half' : 'Morning Half');
            setModalCheckInTime(originalCheckIn);
            setModalCheckOutTime(originalCheckOut);
            setModalNotes(cellRecord?.notes || '');
        } else if (targetStatus === 'HOLIDAY') {
            setModalCheckInTime('');
            setModalCheckOutTime('');
            setModalNotes(cellRecord?.notes || '');
        } else if (targetStatus === 'WEEK_OFF') {
            setModalCheckInTime('');
            setModalCheckOutTime('');
            setModalNotes(cellRecord?.notes || 'Weekly Off');
        } else if (targetStatus === 'ABSENT') {
            setModalCheckInTime('');
            setModalCheckOutTime('');
            setModalNotes(cellRecord?.notes || '');
        }

        setCellModalOpen(true);
    };

    const handleModalConfirm = async () => {
        setSavingCell(true);

        let formattedCheckIn = modalCheckInTime;
        let formattedCheckOut = modalCheckOutTime;

        if (formattedCheckIn && formattedCheckIn.length === 5) formattedCheckIn += ':00';
        if (formattedCheckOut && formattedCheckOut.length === 5) formattedCheckOut += ':00';

        let finalStatus = modalTargetStatus as string;
        let finalNotes = modalNotes;
        if (modalTargetStatus === 'LEAVE') {
            finalStatus = modalLeaveType || 'LEAVE';
            const payTag = modalLeavePayType === 'PAID' ? '[PAID]' : '[UNPAID]';
            finalNotes = `${payTag} ${modalLeaveType}${modalNotes ? ' - ' + modalNotes : ''}`.trim();
        } else if (modalTargetStatus === 'OD') {
            finalStatus = 'OD';
            formattedCheckIn = '';
            formattedCheckOut = '';
        } else if (modalTargetStatus === 'HOLIDAY') {
            finalStatus = 'HOLIDAY';
            formattedCheckIn = '';
            formattedCheckOut = '';
        } else if (modalTargetStatus === 'WEEK_OFF') {
            finalStatus = 'WEEK_OFF';
            formattedCheckIn = '';
            formattedCheckOut = '';
        }

        if (isBulkMode) {
            await executeBulkMarkGroupStatus(
                modalTargetStatus,
                formattedCheckIn,
                formattedCheckOut,
                modalLeaveType,
                finalNotes
            );
        } else if (selectedCell) {
            await saveGroupCellAttendance(
                selectedCell.employee.pr_employee_id,
                selectedCell.dateStr,
                finalStatus,
                {
                    checkIn: formattedCheckIn,
                    checkOut: formattedCheckOut,
                    leaveType: modalLeaveType,
                    notes: finalNotes
                }
            );
        }

        setSavingCell(false);
        setCellModalOpen(false);
        setIsBulkMode(false);
        setSelectedCell(null);
    };

    const getCellBadgeStyle = (statusStr?: string) => {
        if (!statusStr || statusStr === 'UPCOMING' || statusStr === '-' || statusStr === 'FUTURE') {
            return {
                bg: 'bg-gray-50/70 hover:bg-gray-100 text-gray-400 border-gray-200/60 font-semibold',
                label: '-'
            };
        }
        if (statusStr === 'A' || statusStr === 'ABSENT') {
            return {
                bg: 'bg-red-100/90 hover:bg-red-200 text-red-700 border-red-200/80',
                label: 'A'
            };
        }
        if (statusStr === 'P' || statusStr === 'PRESENT') {
            return {
                bg: 'bg-emerald-100/90 hover:bg-emerald-200 text-emerald-800 border-emerald-200/80',
                label: 'P'
            };
        }
        if (statusStr === 'OD' || statusStr === 'ON_DUTY') {
            return {
                bg: 'bg-purple-100/90 hover:bg-purple-200 text-purple-800 border-purple-300 font-bold',
                label: 'OD'
            };
        }
        if (statusStr === 'HD' || statusStr === 'HALF_DAY') {
            return {
                bg: 'bg-orange-100/90 hover:bg-orange-200 text-orange-800 border-orange-200/80',
                label: 'HD'
            };
        }
        if (statusStr === 'WO' || statusStr === 'WEEK_OFF' || statusStr === 'WEEK-OFF' || statusStr === 'WEEKOFF') {
            return {
                bg: 'bg-blue-100/90 hover:bg-blue-200 text-blue-800 border-blue-300 font-bold',
                label: 'WO'
            };
        }
        if (statusStr === 'H' || statusStr === 'HOLIDAY') {
            return {
                bg: 'bg-indigo-100/90 hover:bg-indigo-200 text-indigo-800 border-indigo-200/80',
                label: 'H'
            };
        }
        let label = 'L';
        const statusLower = statusStr.toLowerCase();
        if (statusStr.includes('CL') || statusStr === 'Casual Leave (CL)' || statusLower.includes('casual')) label = 'CL';
        else if (statusStr.includes('SL') || statusStr === 'Sick Leave (SL)' || statusLower.includes('sick')) label = 'SL';
        else if (statusStr.includes('PL') || statusStr === 'Personal Leave (PL)' || statusLower.includes('personal') || statusLower.includes('privilege')) label = 'PL';

        return {
            bg: 'bg-amber-100/90 hover:bg-amber-200 text-amber-900 border-amber-200/80',
            label
        };
    };

    const isLeaveStatus = (st?: string) => {
        if (!st) return false;
        const upper = st.trim().toUpperCase();
        if (upper === 'OD' || upper === 'ON_DUTY') return false;
        if (upper === 'WO' || upper === 'WEEK_OFF' || upper === 'WEEK-OFF' || upper === 'WEEKOFF') return false;
        if (upper === 'UPCOMING' || upper === '-' || upper === 'FUTURE') return false;
        if (upper === 'L' || upper === 'LEAVE' || upper.startsWith('L') || upper.includes('LEAVE') || upper.includes('CL') || upper.includes('SL') || upper.includes('PL') || upper.includes('EL') || upper.includes('LOP')) return true;
        if (upper === 'P' || upper === 'PRESENT' || upper === 'HD' || upper === 'HALF_DAY' || upper === 'A' || upper === 'ABSENT' || upper === 'H' || upper === 'HOLIDAY') return false;
        return true;
    };
    const executeBulkMarkGroupStatus = async (
        targetStatus: string,
        checkIn: string,
        checkOut: string,
        leaveType: string,
        notesStr: string
    ) => {
        setSavingBulk(true);
        const recordsToSave: any[] = [];
        const newMap = new Map(groupAttendanceMap);
        const targetDate = bulkActionDate || new Date().toISOString().split('T')[0];

        const actionLabel = targetStatus === 'LEAVE' ? leaveType : targetStatus;

        if (bulkApplyEntireMonth) {
            const monthInfo = getMonthDetails(selectedGroupMonth);
            filteredGroupEmployees.forEach(emp => {
                monthInfo.days.forEach(({ isSunday, dateStr }) => {
                    if (targetStatus === 'PRESENT' && isSunday && isAutoSundayWeekOffForDate(autoSundayConfig, dateStr)) return;

                    const cellKey = `${emp.pr_employee_id}_${dateStr}`;
                    newMap.set(cellKey, {
                        status: actionLabel,
                        checkIn: checkIn || undefined,
                        checkOut: checkOut || undefined,
                        leaveType: targetStatus === 'LEAVE' ? leaveType : undefined
                    });

                    recordsToSave.push({
                        pr_employee_id: emp.pr_employee_id,
                        pr_company_id: parseInt(selectedCompanyId),
                        attendance_date: dateStr,
                        full_day_hours: fullDayHours,
                        status: actionLabel,
                        check_in_time: checkIn || null,
                        check_out_time: checkOut || null,
                        notes: notesStr || `Group Entry Bulk: Marked ${actionLabel}`,
                        created_by: user?.userId || 'SYSTEM'
                    });
                });
            });
        } else {
            filteredGroupEmployees.forEach(emp => {
                const cellKey = `${emp.pr_employee_id}_${targetDate}`;
                newMap.set(cellKey, {
                    status: actionLabel,
                    checkIn: checkIn || undefined,
                    checkOut: checkOut || undefined,
                    leaveType: targetStatus === 'LEAVE' ? leaveType : undefined
                });

                recordsToSave.push({
                    pr_employee_id: emp.pr_employee_id,
                    pr_company_id: parseInt(selectedCompanyId),
                    attendance_date: targetDate,
                    full_day_hours: fullDayHours,
                    status: actionLabel,
                    check_in_time: checkIn || null,
                    check_out_time: checkOut || null,
                    notes: notesStr || `Group Entry Bulk Date (${targetDate}): Marked ${actionLabel}`,
                    created_by: user?.userId || 'SYSTEM'
                });
            });
        }

        setGroupAttendanceMap(newMap);

        try {
            const res = await authenticatedFetch('/api/attendance_group_entry', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ records: recordsToSave })
            });
            const data = await res.json();
            if (res.ok && data.success) {
                setMessage({
                    type: 'success',
                    text: `✅ Marked all employees as ${actionLabel} for ${bulkApplyEntireMonth ? selectedGroupMonth : targetDate}!`
                });
            } else {
                setMessage({ type: 'error', text: `Warning: ${data.message || 'Failed to save bulk records'}` });
                await fetchGroupMonthlyAttendance();
            }
        } catch (err: any) {
            console.error('Error during bulk attendance save:', err);
            setMessage({ type: 'error', text: 'An error occurred while saving bulk attendance records.' });
        } finally {
            setSavingBulk(false);
            setCellModalOpen(false);
            setIsBulkMode(false);
        }
    };

    const handleBulkMarkGroupStatus = async (targetStatus: string) => {
        if (filteredGroupEmployees.length === 0) {
            await showAlert('No employees available to update.', 'error');
            return;
        }

        setIsBulkMode(true);
        setSelectedCell(null);
        setModalTargetStatus(targetStatus as any);

        if (targetStatus === 'PRESENT') {
            setModalCheckInTime('09:00');
            setModalCheckOutTime('18:00');
            setModalNotes('');
        } else if (targetStatus === 'OD') {
            setModalCheckInTime('');
            setModalCheckOutTime('');
            setModalNotes('On Duty (OD)');
        } else if (targetStatus === 'LEAVE') {
            setModalLeaveType(leaveTypes[0]?.pr_leave_name || 'Casual Leave (CL)');
            setModalNotes('');
        } else if (targetStatus === 'HALF_DAY') {
            setModalHalfDaySession('Morning Half');
            setModalCheckInTime('09:00');
            setModalCheckOutTime('13:00');
            setModalNotes('');
        } else if (targetStatus === 'HOLIDAY') {
            setModalCheckInTime('');
            setModalCheckOutTime('');
            setModalNotes('');
        } else if (targetStatus === 'WEEK_OFF') {
            setModalCheckInTime('');
            setModalCheckOutTime('');
            setModalNotes('Weekly Off (Sunday)');
        } else {
            setModalNotes('');
        }

        setCellModalOpen(true);
    };

    const handleBulkMarkSingleDate = async (dateStr: string, dayNum: number) => {
        if (filteredGroupEmployees.length === 0) return;

        const confirmMsg = `Do you want to mark all ${filteredGroupEmployees.length} employee(s) as PRESENT for Day ${dayNum} (${dateStr})? Click 'OK' for Present, or cancel to mark Absent.`;
        const isPresent = await showConfirm(confirmMsg);
        const targetStatus = isPresent ? 'PRESENT' : 'ABSENT';

        setSavingBulk(true);
        const recordsToSave: any[] = [];
        const newMap = new Map(groupAttendanceMap);

        filteredGroupEmployees.forEach(emp => {
            const cellKey = `${emp.pr_employee_id}_${dateStr}`;
            newMap.set(cellKey, {
                status: targetStatus,
                checkIn: undefined,
                checkOut: undefined
            });

            recordsToSave.push({
                pr_employee_id: emp.pr_employee_id,
                pr_company_id: parseInt(selectedCompanyId),
                attendance_date: dateStr,
                full_day_hours: fullDayHours,
                status: targetStatus,
                check_in_time: null,
                check_out_time: null,
                notes: `Group Entry Date Bulk: Marked ${targetStatus}`,
                created_by: user?.userId || 'SYSTEM'
            });
        });

        setGroupAttendanceMap(newMap);

        try {
            const res = await authenticatedFetch('/api/attendance_group_entry', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ records: recordsToSave })
            });
            const data = await res.json();
            if (res.ok && data.success) {
                setMessage({
                    type: 'success',
                    text: `✅ Marked all employees as ${targetStatus} for Day ${dayNum}!`
                });
            }
        } catch (err) {
            console.error('Single date bulk error:', err);
        } finally {
            setSavingBulk(false);
        }
    };

    const filteredGroupEmployees = useMemo(() => {
        return employees.filter(emp => {
            const matchesDept = !selectedDepartmentId || String(emp.effective_department_id || emp.pr_department_id) === String(selectedDepartmentId);
            const matchesSubDept = !selectedSubdepartmentId || String(emp.pr_subcategory_id) === String(selectedSubdepartmentId);
            const matchesDesig = !selectedDesignationId || String(emp.pr_designation_id) === String(selectedDesignationId);
            const matchesSearch = matchesEmployeeFilter(emp, groupSearchTerm);

            return matchesDept && matchesSubDept && matchesDesig && matchesSearch;
        }).sort((a, b) => {
            const idA = String(a.pr_employee_id ?? a.id ?? '').trim();
            const idB = String(b.pr_employee_id ?? b.id ?? '').trim();
            const comp = idA.localeCompare(idB, undefined, { numeric: true, sensitivity: 'base' });
            if (comp !== 0) return comp;
            return getEmployeeDisplayName(a).localeCompare(getEmployeeDisplayName(b));
        });
    }, [employees, selectedDepartmentId, selectedSubdepartmentId, selectedDesignationId, groupSearchTerm]);

    const groupMonthlyTotals = useMemo(() => {
        const monthInfo = getMonthDetails(selectedGroupMonth);
        let present = 0;
        let od = 0;
        let absent = 0;
        let leave = 0;
        let halfDay = 0;
        let holiday = 0;
        let weekOff = 0;

        filteredGroupEmployees.forEach(emp => {
            monthInfo.days.forEach(({ isSunday, dateStr }) => {
                const { status: st } = getEffectiveCellStatus(emp.pr_employee_id, dateStr, isSunday);
                if (st === 'P' || st === 'PRESENT') present++;
                else if (st === 'OD' || st === 'ON_DUTY') od++;
                else if (st === 'HD' || st === 'HALF_DAY') halfDay++;
                else if (st === 'H' || st === 'HOLIDAY') holiday++;
                else if (st === 'WO' || st === 'WEEK_OFF' || st === 'WEEK-OFF' || st === 'WEEKOFF') weekOff++;
                else if (isLeaveStatus(st)) leave++;
                else if (st === 'A' || st === 'ABSENT') absent++;
            });
        });

        return { present, od, absent, leave, halfDay, holiday, weekOff, totalEmployees: filteredGroupEmployees.length };
    }, [filteredGroupEmployees, selectedGroupMonth, groupAttendanceMap, monthlyHolidays, monthlyHolidaysMap, autoSundayConfig, employees, departments]);

    if (!hasPermission('MANUAL_ATTENDANCE', 'view')) {
        return (
            <div className="min-h-screen bg-white p-4 md:p-8 flex items-center justify-center">
                <div className="max-w-md w-full text-center">
                    <div className="bg-red-50 p-8 rounded-3xl border border-red-100 shadow-sm">
                        <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
                            <svg className="w-8 h-8 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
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
                    <div className="w-16 h-16 bg-purple-100 rounded-sm flex items-center justify-center mb-6 mx-auto transform rotate-3">
                        <svg className="w-8 h-8 text-purple-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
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
                                className="w-full px-5 py-4 bg-gray-50 border border-gray-200 rounded-sm focus:ring-4 focus:ring-purple-500/10 focus:border-purple-500 outline-none transition-all text-center text-xl tracking-widest font-bold"
                                autoFocus
                            />
                        </div>
                        {authError && (
                            <p className="text-red-500 text-sm text-center font-semibold">{authError}</p>
                        )}
                        <button
                            type="submit"
                            className="w-full py-4 bg-purple-600 text-white font-bold rounded-sm hover:bg-purple-700 transition-all shadow-lg active:scale-95"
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
                            <h1 className="text-lg font-bold text-slate-900 leading-tight">Attendance Manual Entry</h1>
                            <p className="text-xs text-slate-500 mt-0.5">Mark and manage employee manual and group attendance records</p>
                        </div>
                    </div>

                    {/* Segmented Control / Pill Tabs (Same line, left side) */}
                    <div className="bg-slate-100 p-1 rounded-xl flex items-center w-full sm:w-[360px] shrink-0 border border-slate-200/80">
                        <button
                            type="button"
                            className="flex-1 py-2 px-4 rounded-lg text-sm font-bold transition-all flex items-center justify-center gap-2 whitespace-nowrap bg-white text-blue-600 shadow-xs border border-slate-200/60 cursor-pointer"
                        >
                            <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
                            </svg>
                            Group Entry
                        </button>
                        <button
                            type="button"
                            onClick={() => router.push('/attendance_manual_entry')}
                            className="flex-1 py-2 px-4 rounded-lg text-sm font-bold transition-all flex items-center justify-center gap-2 whitespace-nowrap text-slate-600 hover:text-slate-900 cursor-pointer"
                        >
                            <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                            </svg>
                            Manual Entry
                        </button>
                    </div>
                </div>



                <div className="space-y-4">
                    {/* Top Filters & Legend Section */}
                    <div className="bg-white p-5 rounded-sm border border-gray-200 shadow-xs space-y-4">
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                            {/* Month Selector */}
                            <div>
                                <label className="block text-sm font-semibold text-gray-700 mb-1">Select Month</label>
                                <input
                                    type="month"
                                    value={selectedGroupMonth}
                                    onChange={(e) => handleMonthChange(e.target.value)}
                                    className="w-full px-3 py-2 bg-white border border-gray-300 rounded-sm text-sm font-medium text-gray-800 focus:ring-2 focus:ring-blue-500 outline-none"
                                />
                            </div>

                            {/* Department Dropdown */}
                            <div>
                                <label className="block text-sm font-semibold text-gray-700 mb-1">Department</label>
                                <select
                                    value={selectedDepartmentId}
                                    onChange={(e) => {
                                        setSelectedDepartmentId(e.target.value);
                                        setSelectedSubdepartmentId('');
                                        setSelectedDesignationId('');
                                    }}
                                    className="w-full px-3 py-2 bg-white border border-gray-300 rounded-sm text-sm font-medium text-gray-800 focus:ring-2 focus:ring-blue-500 outline-none"
                                >
                                    <option value="">All Departments</option>
                                    {departments.map((dept) => (
                                        <option key={dept.pr_department_id} value={dept.pr_department_id}>
                                            {dept.pr_department_name}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            {/* Sub Department Dropdown */}
                            <div>
                                <label className="block text-sm font-semibold text-gray-700 mb-1">Sub Department</label>
                                <select
                                    value={selectedSubdepartmentId}
                                    onChange={(e) => setSelectedSubdepartmentId(e.target.value)}
                                    className="w-full px-3 py-2 bg-white border border-gray-300 rounded-sm text-sm font-medium text-gray-800 focus:ring-2 focus:ring-blue-500 outline-none"
                                >
                                    <option value="">All Sub-Departments</option>
                                    {subdepartments.map((sub) => (
                                        <option key={sub.pr_subcategory_id} value={sub.pr_subcategory_id}>
                                            {sub.pr_subcategory_name}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            {/* Designation Dropdown */}
                            <div>
                                <label className="block text-sm font-semibold text-gray-700 mb-1">Designation</label>
                                <select
                                    value={selectedDesignationId}
                                    onChange={(e) => setSelectedDesignationId(e.target.value)}
                                    className="w-full px-3 py-2 bg-white border border-gray-300 rounded-sm text-sm font-medium text-gray-800 focus:ring-2 focus:ring-blue-500 outline-none"
                                >
                                    <option value="">All Designations</option>
                                    {designations.map((desig) => (
                                        <option key={desig.pr_designation_id} value={desig.pr_designation_id}>
                                            {desig.pr_designation_name}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            {/* Search Employee Field */}
                            <div>
                                <label className="block text-sm font-semibold text-gray-700 mb-1">Search Employee</label>
                                <div className="relative">
                                    <input
                                        type="text"
                                        placeholder="Search employee by name or ID..."
                                        value={groupSearchTerm}
                                        onChange={(e) => setGroupSearchTerm(e.target.value)}
                                        className="w-full px-3 py-2 pr-8 bg-white border border-gray-300 rounded-sm text-sm font-medium text-gray-800 focus:ring-2 focus:ring-blue-500 outline-none"
                                    />
                                    <svg className="w-4 h-4 text-gray-400 absolute right-2.5 top-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                                    </svg>
                                </div>
                            </div>
                        </div>

                        {/* Bulk Actions, Legend & Monthly Summary Bar */}
                        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pt-3 border-t border-gray-100 text-sm">
                            {/* Left: Bulk Buttons & Legend */}
                            <div className="flex items-center gap-3 flex-wrap">
                                {/* Bulk Action Buttons & Date Selector */}
                                <div className="flex items-center gap-2 pr-3 border-r border-gray-200 flex-wrap">
                                    <div className="flex items-center gap-1.5 bg-gray-50 border border-gray-300 rounded-sm px-2 py-1">
                                        <span className="text-[12px] font-bold text-gray-600 uppercase">Date:</span>
                                        <input
                                            type="date"
                                            value={bulkActionDate}
                                            min={`${selectedGroupMonth}-01`}
                                            max={(() => {
                                                const [y, m] = (selectedGroupMonth || getCurrentMonthStr()).split('-');
                                                const lastDay = new Date(parseInt(y), parseInt(m), 0).getDate();
                                                return `${selectedGroupMonth}-${String(lastDay).padStart(2, '0')}`;
                                            })()}
                                            onChange={(e) => setBulkActionDate(e.target.value)}
                                            className="bg-transparent text-sm font-bold text-gray-800 outline-none cursor-pointer"
                                        />
                                    </div>
                                    <select
                                        value={bulkTargetStatus}
                                        onChange={(e) => {
                                            const val = e.target.value as any;
                                            if (val === 'HOLIDAY') {
                                                openHolidayModal(bulkActionDate);
                                                setBulkTargetStatus('PRESENT');
                                            } else {
                                                setBulkTargetStatus(val);
                                            }
                                        }}
                                        className="px-2 py-1.5 bg-white border border-gray-300 rounded-sm text-sm font-bold text-gray-800 outline-none focus:ring-2 focus:ring-blue-500"
                                    >
                                        <option value="PRESENT">Present</option>
                                        <option value="OD">On Duty (OD)</option>
                                        <option value="WEEK_OFF">Week-off (WO)</option>
                                        <option value="ABSENT">Absent</option>
                                        <option value="LEAVE">Leave</option>
                                        <option value="HALF_DAY">Half Day</option>
                                        <option value="HOLIDAY">Holiday</option>
                                    </select>

                                    {(hasPermission('MANUAL_ATTENDANCE', 'create') || hasPermission('MANUAL_ATTENDANCE', 'edit')) && (
                                        <>
                                            <button
                                                type="button"
                                                disabled={savingBulk || loadingGroupAttendance || filteredGroupEmployees.length === 0}
                                                onClick={() => {
                                                    if (bulkTargetStatus === 'HOLIDAY') {
                                                        openHolidayModal(bulkActionDate);
                                                    } else {
                                                        handleBulkMarkGroupStatus(bulkTargetStatus);
                                                    }
                                                }}
                                                className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-sm shadow-xs transition-all flex items-center gap-1.5 active:scale-95 disabled:opacity-50"
                                                title={`Apply status to all employees for ${bulkActionDate}`}
                                            >
                                                {savingBulk ? (
                                                    <svg className="animate-spin h-3.5 w-3.5 text-white" fill="none" viewBox="0 0 24 24">
                                                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                                                    </svg>
                                                ) : (
                                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                                                    </svg>
                                                )}
                                                Apply to All
                                            </button>

                                            <button
                                                type="button"
                                                onClick={() => openHolidayModal(bulkActionDate)}
                                                className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-sm shadow-xs transition-all flex items-center gap-1.5 active:scale-95 cursor-pointer text-xs"
                                                title={`Add Holiday for ${bulkActionDate}`}
                                            >
                                                <CalendarCheck className="w-3.5 h-3.5" />
                                                Add Holiday
                                            </button>
                                        </>
                                    )}
                                </div>

                                {/* Small Legend */}
                                <div className="flex items-center gap-2 flex-wrap">
                                    <span className="font-bold text-gray-600">Legend:</span>
                                    <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-200/80 font-bold">P = Present</span>
                                    <span className="px-2 py-0.5 rounded bg-purple-100 text-purple-800 border border-purple-300 font-bold">OD = On Duty</span>
                                    <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-800 border border-blue-200/80 font-bold">WO = Week-off</span>
                                    <span className="px-2 py-0.5 rounded bg-red-100 text-red-700 border border-red-200/80 font-bold">A = Absent</span>
                                    <span className="px-2 py-0.5 rounded bg-gradient-to-r from-pink-600 to-rose-600 text-white border border-pink-700 font-bold shadow-2xs">M = Missed</span>
                                    <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-200/80 font-bold">L = Leave</span>
                                    <span className="px-2 py-0.5 rounded bg-orange-100 text-orange-800 border border-orange-200/80 font-bold">HD = Half Day</span>
                                    <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 border border-indigo-200/80 font-bold">H = Holiday</span>
                                    <span className="px-2 py-0.5 rounded bg-gray-100 text-gray-600 border border-gray-300 font-bold">- = Upcoming</span>
                                </div>
                            </div>

                            {/* Automatic Monthly Totals - Responsive balanced card format */}
                            <div className="grid grid-cols-2 sm:grid-cols-4 min-[1650px]:grid-cols-8 gap-2 w-full pt-1">
                                <div className="flex items-center justify-center gap-1.5 px-3 py-1.5 bg-gray-50 hover:bg-gray-100 rounded-md border border-gray-200/90 shadow-2xs text-xs min-h-[36px] transition-colors">
                                    <span className="font-bold text-gray-600 whitespace-nowrap text-xs">Employees:</span>
                                    <strong className="text-gray-900 font-black text-xs sm:text-sm shrink-0">{groupMonthlyTotals.totalEmployees}</strong>
                                </div>
                                <div className="flex items-center justify-center gap-1.5 px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100/80 rounded-md border border-emerald-200/90 shadow-2xs text-xs min-h-[36px] transition-colors">
                                    <span className="font-bold text-emerald-800 whitespace-nowrap text-xs">Present:</span>
                                    <strong className="text-emerald-700 font-black text-xs sm:text-sm shrink-0">{groupMonthlyTotals.present}</strong>
                                </div>
                                <div className="flex items-center justify-center gap-1.5 px-3 py-1.5 bg-purple-50 hover:bg-purple-100/80 rounded-md border border-purple-200/90 shadow-2xs text-xs min-h-[36px] transition-colors">
                                    <span className="font-bold text-purple-800 whitespace-nowrap text-xs">OD:</span>
                                    <strong className="text-purple-700 font-black text-xs sm:text-sm shrink-0">{groupMonthlyTotals.od}</strong>
                                </div>
                                <div className="flex items-center justify-center gap-1.5 px-3 py-1.5 bg-blue-50 hover:bg-blue-100/80 rounded-md border border-blue-200/90 shadow-2xs text-xs min-h-[36px] transition-colors">
                                    <span className="font-bold text-blue-800 whitespace-nowrap text-xs">Week-off:</span>
                                    <strong className="text-blue-700 font-black text-xs sm:text-sm shrink-0">{groupMonthlyTotals.weekOff || 0}</strong>
                                </div>
                                <div className="flex items-center justify-center gap-1.5 px-3 py-1.5 bg-red-50 hover:bg-red-100/80 rounded-md border border-red-200/90 shadow-2xs text-xs min-h-[36px] transition-colors">
                                    <span className="font-bold text-red-800 whitespace-nowrap text-xs">Absent:</span>
                                    <strong className="text-red-600 font-black text-xs sm:text-sm shrink-0">{groupMonthlyTotals.absent}</strong>
                                </div>
                                <div className="flex items-center justify-center gap-1.5 px-3 py-1.5 bg-amber-50 hover:bg-amber-100/80 rounded-md border border-amber-200/90 shadow-2xs text-xs min-h-[36px] transition-colors">
                                    <span className="font-bold text-amber-800 whitespace-nowrap text-xs">Leave:</span>
                                    <strong className="text-amber-700 font-black text-xs sm:text-sm shrink-0">{groupMonthlyTotals.leave}</strong>
                                </div>
                                <div className="flex items-center justify-center gap-1.5 px-3 py-1.5 bg-orange-50 hover:bg-orange-100/80 rounded-md border border-orange-200/90 shadow-2xs text-xs min-h-[36px] transition-colors">
                                    <span className="font-bold text-orange-800 whitespace-nowrap text-xs">Half Day:</span>
                                    <strong className="text-orange-700 font-black text-xs sm:text-sm shrink-0">{groupMonthlyTotals.halfDay}</strong>
                                </div>
                                <div className="flex items-center justify-center gap-1.5 px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100/80 rounded-md border border-indigo-200/90 shadow-2xs text-xs min-h-[36px] transition-colors">
                                    <span className="font-bold text-indigo-800 whitespace-nowrap text-xs">Holiday:</span>
                                    <strong className="text-indigo-700 font-black text-xs sm:text-sm shrink-0">{groupMonthlyTotals.holiday || 0}</strong>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Main Section: Horizontally Scrollable Attendance Table */}
                    <div className="bg-white rounded-sm border border-gray-200 shadow-xs overflow-hidden">
                        {(loadingGroupAttendance || loadingEmployees) ? (
                            <div className="p-8 text-center text-gray-500">
                                <svg className="animate-spin h-6 w-6 text-blue-600 mx-auto mb-2" fill="none" viewBox="0 0 24 24">
                                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                                </svg>
                                Loading attendance register...
                            </div>
                        ) : filteredGroupEmployees.length === 0 ? (
                            <div className="p-8 text-center text-gray-500">
                                No employees found matching the selected filters.
                            </div>
                        ) : (
                            <div className="overflow-auto relative max-h-[680px]">
                                {(() => {
                                    const monthInfo = getMonthDetails(selectedGroupMonth);
                                    return (
                                        <table className="text-sm border-separate border-spacing-0 w-max min-w-full">
                                            <thead>
                                                {/* Header Row 1: Dates 1..N */}
                                                <tr className="bg-gray-100 text-blue-700">
                                                    <th className="sticky top-0 left-0 z-50 bg-gray-100 px-1 py-1 text-center font-bold min-w-[40px] w-[40px] max-w-[40px] border-r border-b border-gray-200 text-[12px] h-[28px] box-border">
                                                        S.No
                                                    </th>
                                                    <th className="sticky top-0 left-[40px] z-50 bg-gray-100 px-2 py-1 text-left font-bold min-w-[180px] w-[180px] max-w-[180px] border-r border-b border-gray-200 text-[12px] h-[28px] truncate box-border">
                                                        Employee Name
                                                    </th>
                                                    <th className="sticky top-0 left-[220px] z-50 bg-gray-100 px-1.5 py-1 text-left font-bold min-w-[75px] w-[75px] max-w-[75px] border-r-2 border-r-gray-300 border-b border-gray-200 shadow-[3px_0_6px_-2px_rgba(0,0,0,0.12)] text-[12px] h-[28px] truncate box-border">
                                                        Emp ID
                                                    </th>

                                                    {/* Date Numbers */}
                                                    {monthInfo.days.map(({ day, isSunday, dateStr }) => {
                                                        const isToday = dateStr === getTodayDateStr();
                                                        const isFuture = dateStr > getTodayDateStr();
                                                        return (
                                                            <th
                                                                key={`head-day-${day}`}
                                                                onClick={() => handleBulkMarkSingleDate(dateStr, day)}
                                                                title={`Click to mark Day ${day} Present/Absent for all employees`}
                                                                className={`sticky top-0 z-30 px-0 py-1 text-center font-bold min-w-[28px] w-[28px] max-w-[28px] border-r border-b border-gray-200 text-[12px] h-[28px] box-border cursor-pointer hover:bg-blue-200 transition-colors ${isToday
                                                                    ? 'text-blue-700 bg-blue-100 font-extrabold ring-1 ring-inset ring-blue-300'
                                                                    : isSunday
                                                                        ? 'text-red-600 bg-red-100 font-bold'
                                                                        : isFuture
                                                                            ? 'text-gray-400 bg-gray-100'
                                                                            : 'text-gray-800 bg-gray-100'
                                                                    }`}
                                                            >
                                                                {day}
                                                            </th>
                                                        );
                                                    })}

                                                    {/* Row Summary Headers */}
                                                    <th className="sticky top-0 z-30 px-0 py-1 text-center font-bold text-emerald-800 bg-emerald-100 min-w-[28px] w-[28px] max-w-[28px] border-r border-b border-gray-200 text-[12px] h-[28px] box-border">P</th>
                                                    <th className="sticky top-0 z-30 px-0 py-1 text-center font-bold text-purple-800 bg-purple-100 min-w-[28px] w-[28px] max-w-[28px] border-r border-b border-gray-200 text-[12px] h-[28px] box-border">OD</th>
                                                    <th className="sticky top-0 z-30 px-0 py-1 text-center font-bold text-blue-800 bg-blue-100 min-w-[28px] w-[28px] max-w-[28px] border-r border-b border-gray-200 text-[12px] h-[28px] box-border">WO</th>
                                                    <th className="sticky top-0 z-30 px-0 py-1 text-center font-bold text-red-700 bg-red-100 min-w-[28px] w-[28px] max-w-[28px] border-r border-b border-gray-200 text-[12px] h-[28px] box-border">A</th>
                                                    <th className="sticky top-0 z-30 px-0 py-1 text-center font-bold text-amber-800 bg-amber-100 min-w-[28px] w-[28px] max-w-[28px] border-r border-b border-gray-200 text-[12px] h-[28px] box-border">L</th>
                                                    <th className="sticky top-0 z-30 px-0 py-1 text-center font-bold text-orange-800 bg-orange-100 min-w-[28px] w-[28px] max-w-[28px] border-r border-b border-gray-200 text-[12px] h-[28px] box-border">HD</th>
                                                    <th className="sticky top-0 z-30 px-0 py-1 text-center font-bold text-indigo-800 bg-indigo-100 min-w-[28px] w-[28px] max-w-[28px] border-b border-gray-200 text-[12px] h-[28px] box-border">H</th>
                                                </tr>

                                                {/* Header Row 2: Day Initials (T, F, S, S...) */}
                                                <tr className="bg-gray-100 text-gray-500">
                                                    <th className="sticky top-[28px] left-0 z-50 bg-gray-100 border-r border-b border-gray-200 min-w-[40px] w-[40px] max-w-[40px] h-[22px] box-border"></th>
                                                    <th className="sticky top-[28px] left-[40px] z-50 bg-gray-100 border-r border-b border-gray-200 min-w-[180px] w-[180px] max-w-[180px] h-[22px] box-border"></th>
                                                    <th className="sticky top-[28px] left-[220px] z-50 bg-gray-100 border-r-2 border-r-gray-300 border-b border-gray-200 shadow-[3px_0_6px_-2px_rgba(0,0,0,0.12)] min-w-[75px] w-[75px] max-w-[75px] h-[22px] box-border"></th>

                                                    {monthInfo.days.map(({ day, dayInitial, isSunday }) => (
                                                        <th
                                                            key={`head-initial-${day}`}
                                                            className={`sticky top-[28px] z-30 px-0 py-0.5 text-center font-bold min-w-[28px] w-[28px] max-w-[28px] border-r border-b border-gray-200 text-[11px] h-[22px] box-border ${isSunday ? 'text-red-600 bg-red-100 font-bold' : 'text-gray-500 bg-gray-100'
                                                                }`}
                                                        >
                                                            {dayInitial}
                                                        </th>
                                                    ))}

                                                    <th className="sticky top-[28px] z-30 bg-emerald-100 min-w-[28px] w-[28px] max-w-[28px] border-r border-b border-gray-200 h-[22px] box-border"></th>
                                                    <th className="sticky top-[28px] z-30 bg-purple-100 min-w-[28px] w-[28px] max-w-[28px] border-r border-b border-gray-200 h-[22px] box-border"></th>
                                                    <th className="sticky top-[28px] z-30 bg-blue-100 min-w-[28px] w-[28px] max-w-[28px] border-r border-b border-gray-200 h-[22px] box-border"></th>
                                                    <th className="sticky top-[28px] z-30 bg-red-100 min-w-[28px] w-[28px] max-w-[28px] border-r border-b border-gray-200 h-[22px] box-border"></th>
                                                    <th className="sticky top-[28px] z-30 bg-amber-100 min-w-[28px] w-[28px] max-w-[28px] border-r border-b border-gray-200 h-[22px] box-border"></th>
                                                    <th className="sticky top-[28px] z-30 bg-orange-100 min-w-[28px] w-[28px] max-w-[28px] border-r border-b border-gray-200 h-[22px] box-border"></th>
                                                    <th className="sticky top-[28px] z-30 bg-indigo-100 min-w-[28px] w-[28px] max-w-[28px] border-b border-gray-200 h-[22px] box-border"></th>
                                                </tr>
                                            </thead>

                                            <tbody>
                                                {filteredGroupEmployees.map((emp, empIdx) => {
                                                    let rowP = 0, rowOD = 0, rowWO = 0, rowA = 0, rowL = 0, rowHD = 0, rowH = 0;

                                                    return (
                                                        <tr key={emp.id || emp.pr_employee_id} className="group hover:bg-blue-50/40 transition-colors">
                                                            {/* Sticky S.No */}
                                                            <td className="sticky left-0 z-20 bg-white group-hover:bg-blue-50/60 px-1 py-0.5 text-center font-medium text-gray-500 border-r border-b border-gray-200 min-w-[40px] w-[40px] max-w-[40px] text-[12px]">
                                                                {empIdx + 1}
                                                            </td>

                                                            {/* Sticky Employee Name */}
                                                            <td className="sticky left-[40px] z-20 bg-white group-hover:bg-blue-50/60 px-2 py-0.5 text-left font-semibold text-gray-900 border-r border-b border-gray-200 min-w-[180px] w-[180px] max-w-[180px] text-[12px] truncate" title={getEmployeeDisplayName(emp)}>
                                                                {getEmployeeDisplayName(emp)}
                                                            </td>

                                                            {/* Sticky Employee ID */}
                                                            <td className="sticky left-[220px] z-20 bg-white group-hover:bg-blue-50/60 px-1.5 py-0.5 text-left font-mono text-gray-600 border-r-2 border-r-gray-300 border-b border-gray-200 shadow-[3px_0_6px_-2px_rgba(0,0,0,0.12)] min-w-[75px] w-[75px] max-w-[75px] text-[12px] truncate" title={String(emp.pr_employee_id)}>
                                                                {emp.pr_employee_id}
                                                            </td>

                                                            {/* Date Cells */}
                                                            {monthInfo.days.map(({ day, isSunday, dateStr }) => {
                                                                const { status: rawStatus, badge, isMissedPunch } = getEffectiveCellStatus(emp.pr_employee_id, dateStr, isSunday);

                                                                if (rawStatus === 'P' || rawStatus === 'PRESENT') rowP++;
                                                                else if (rawStatus === 'OD' || rawStatus === 'ON_DUTY') rowOD++;
                                                                else if (rawStatus === 'HD' || rawStatus === 'HALF_DAY') rowHD++;
                                                                else if (rawStatus === 'H' || rawStatus === 'HOLIDAY') rowH++;
                                                                else if (rawStatus === 'WO' || rawStatus === 'WEEK_OFF' || rawStatus === 'WEEK-OFF' || rawStatus === 'WEEKOFF') rowWO++;
                                                                else if (isLeaveStatus(rawStatus)) rowL++;
                                                                else if (rawStatus === 'A' || rawStatus === 'ABSENT') rowA++;

                                                                return (
                                                                    <td
                                                                        key={`cell-${emp.pr_employee_id}-${day}`}
                                                                        onClick={() => handleCellClick(emp, day, dateStr)}
                                                                        className={`px-0 py-0.5 text-center min-w-[28px] w-[28px] max-w-[28px] border-r border-b border-gray-200 cursor-pointer select-none transition-all ${isSunday && rawStatus === 'WEEK_OFF' ? 'bg-blue-50/20' : ''
                                                                            }`}
                                                                        title={`Click to edit attendance for ${emp.pr_first_name} (${dateStr}) - ${isMissedPunch ? 'MISSED (Missed Punch)' : rawStatus}`}
                                                                    >
                                                                        <div className={`w-full py-0.5 rounded-none text-[12px] font-extrabold border flex items-center justify-center transition-transform active:scale-95 ${badge.bg}`}>
                                                                            {badge.label}
                                                                        </div>
                                                                    </td>
                                                                );
                                                            })}

                                                            {/* Row Totals */}
                                                            <td className="px-0 py-0.5 text-center font-extrabold text-emerald-700 bg-emerald-50/50 min-w-[28px] w-[28px] max-w-[28px] border-r border-b border-gray-200 text-[12px]">{rowP}</td>
                                                            <td className="px-0 py-0.5 text-center font-extrabold text-purple-700 bg-purple-50/50 min-w-[28px] w-[28px] max-w-[28px] border-r border-b border-gray-200 text-[12px]">{rowOD}</td>
                                                            <td className="px-0 py-0.5 text-center font-extrabold text-blue-700 bg-blue-50/50 min-w-[28px] w-[28px] max-w-[28px] border-r border-b border-gray-200 text-[12px]">{rowWO}</td>
                                                            <td className="px-0 py-0.5 text-center font-extrabold text-red-600 bg-red-50/50 min-w-[28px] w-[28px] max-w-[28px] border-r border-b border-gray-200 text-[12px]">{rowA}</td>
                                                            <td className="px-0 py-0.5 text-center font-extrabold text-amber-800 bg-amber-50/50 min-w-[28px] w-[28px] max-w-[28px] border-r border-b border-gray-200 text-[12px]">{rowL}</td>
                                                            <td className="px-0 py-0.5 text-center font-extrabold text-orange-800 bg-orange-50/50 min-w-[28px] w-[28px] max-w-[28px] border-r border-b border-gray-200 text-[12px]">{rowHD}</td>
                                                            <td className="px-0 py-0.5 text-center font-extrabold text-indigo-800 bg-indigo-50/50 min-w-[28px] w-[28px] max-w-[28px] border-b border-gray-200 text-[12px]">{rowH}</td>
                                                        </tr>
                                                    );
                                                })}
                                            </tbody>
                                        </table>
                                    );
                                })()}
                            </div>
                        )}
                    </div>
                </div>
            </div>
            {/* Group Entry Cell Interaction Modal Dialog */}
            {cellModalOpen && (isBulkMode || selectedCell) && (
                <div role="dialog" aria-modal="true" className="fixed inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-center z-50 p-4">
                    <div className="bg-white rounded-md border border-gray-200 shadow-xl max-w-lg sm:max-w-xl w-full p-6 space-y-5">
                        {/* Modal Header */}
                        <div className="flex items-center justify-between border-b border-gray-100 pb-3">
                            <div>
                                <h3 className="text-lg font-bold text-gray-900">
                                    {isBulkMode ? 'Bulk Apply: ' : (selectedCell?.currentStatus && selectedCell.currentStatus !== 'ABSENT' && selectedCell.currentStatus !== '-' && selectedCell.currentStatus !== 'UPCOMING' ? 'Edit ' : 'Mark ')}
                                    {modalTargetStatus === 'PRESENT' ? 'Present' : modalTargetStatus === 'OD' ? 'On Duty (OD)' : modalTargetStatus === 'WEEK_OFF' ? 'Week-off (WO)' : modalTargetStatus === 'LEAVE' ? 'Leave' : modalTargetStatus === 'HALF_DAY' ? 'Half Day' : modalTargetStatus === 'HOLIDAY' ? 'Holiday' : 'Absent'}
                                </h3>
                                <p className="text-sm text-gray-500 mt-0.5">
                                    {selectedCell ? (
                                        `${getEmployeeDisplayName(selectedCell.employee)} (${selectedCell.employee.pr_employee_id}) — ${selectedCell.dateStr}`
                                    ) : (
                                        `Bulk Apply to ${filteredGroupEmployees.length} Employees — ${bulkApplyEntireMonth ? 'Entire Month' : bulkActionDate}`
                                    )}
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setCellModalOpen(false)}
                                className="text-gray-400 hover:text-gray-600 p-1 rounded-sm hover:bg-gray-100 transition-colors"
                            >
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                            </button>
                        </div>

                        {/* Target Status Selector Pills */}
                        <div className="grid grid-cols-7 gap-1.5 p-1.5 bg-gray-100 rounded-md text-xs font-bold">
                            <button
                                type="button"
                                onClick={() => {
                                    setModalTargetStatus('PRESENT');
                                    const punchTimes = extractTimesFromPunches(selectedCell?.cellRecord?.punchRecords);
                                    const inT = toInputTimeValue(selectedCell?.cellRecord?.checkIn) || punchTimes.inTime || '';
                                    const outT = toInputTimeValue(selectedCell?.cellRecord?.checkOut) || punchTimes.outTime || '';
                                    setModalCheckInTime(inT);
                                    setModalCheckOutTime(outT);
                                    setModalNotes(selectedCell?.cellRecord?.notes || '');
                                }}
                                className={`py-2 px-1 rounded-sm transition-all flex flex-col items-center justify-center cursor-pointer ${modalTargetStatus === 'PRESENT' ? 'bg-emerald-600 text-white shadow-xs' : 'text-gray-600 hover:text-gray-900 hover:bg-gray-200/60'}`}
                            >
                                <span className="text-xs font-extrabold leading-none">P</span>
                                <span className="text-[10px] font-medium leading-tight mt-1 whitespace-nowrap">Present</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    setModalTargetStatus('OD');
                                    setModalCheckInTime('');
                                    setModalCheckOutTime('');
                                    setModalNotes(selectedCell?.cellRecord?.notes || 'On Duty (OD)');
                                }}
                                className={`py-2 px-1 rounded-sm transition-all flex flex-col items-center justify-center cursor-pointer ${modalTargetStatus === 'OD' ? 'bg-purple-600 text-white shadow-xs' : 'text-gray-600 hover:text-gray-900 hover:bg-gray-200/60'}`}
                            >
                                <span className="text-xs font-extrabold leading-none">OD</span>
                                <span className="text-[10px] font-medium leading-tight mt-1 whitespace-nowrap">On Duty</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    setModalTargetStatus('WEEK_OFF');
                                    setModalCheckInTime('');
                                    setModalCheckOutTime('');
                                    setModalNotes(selectedCell?.cellRecord?.notes || 'Weekly Off (Sunday)');
                                }}
                                className={`py-2 px-1 rounded-sm transition-all flex flex-col items-center justify-center cursor-pointer ${modalTargetStatus === 'WEEK_OFF' ? 'bg-blue-600 text-white shadow-xs' : 'text-gray-600 hover:text-gray-900 hover:bg-gray-200/60'}`}
                            >
                                <span className="text-xs font-extrabold leading-none">WO</span>
                                <span className="text-[10px] font-medium leading-tight mt-1 whitespace-nowrap">Week-off</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    setModalTargetStatus('LEAVE');
                                    if (selectedCell?.cellRecord?.leaveType) {
                                        setModalLeaveType(selectedCell.cellRecord.leaveType);
                                    }
                                    setModalNotes(selectedCell?.cellRecord?.notes || '');
                                }}
                                className={`py-2 px-1 rounded-sm transition-all flex flex-col items-center justify-center cursor-pointer ${modalTargetStatus === 'LEAVE' ? 'bg-amber-600 text-white shadow-xs' : 'text-gray-600 hover:text-gray-900 hover:bg-gray-200/60'}`}
                            >
                                <span className="text-xs font-extrabold leading-none">L</span>
                                <span className="text-[10px] font-medium leading-tight mt-1 whitespace-nowrap">Leave</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    setModalTargetStatus('HALF_DAY');
                                    const punchTimes = extractTimesFromPunches(selectedCell?.cellRecord?.punchRecords);
                                    const inT = toInputTimeValue(selectedCell?.cellRecord?.checkIn) || punchTimes.inTime || '';
                                    const outT = toInputTimeValue(selectedCell?.cellRecord?.checkOut) || punchTimes.outTime || '';
                                    const isAfternoon = inT && parseInt(inT.split(':')[0], 10) >= 12;
                                    setModalHalfDaySession(isAfternoon ? 'Afternoon Half' : 'Morning Half');
                                    setModalCheckInTime(inT);
                                    setModalCheckOutTime(outT);
                                    setModalNotes(selectedCell?.cellRecord?.notes || '');
                                }}
                                className={`py-2 px-1 rounded-sm transition-all flex flex-col items-center justify-center cursor-pointer ${modalTargetStatus === 'HALF_DAY' ? 'bg-orange-600 text-white shadow-xs' : 'text-gray-600 hover:text-gray-900 hover:bg-gray-200/60'}`}
                            >
                                <span className="text-xs font-extrabold leading-none">HD</span>
                                <span className="text-[10px] font-medium leading-tight mt-1 whitespace-nowrap">Half Day</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    setModalTargetStatus('HOLIDAY');
                                    setModalCheckInTime('');
                                    setModalCheckOutTime('');
                                    setModalNotes(selectedCell?.cellRecord?.notes || '');
                                }}
                                className={`py-2 px-1 rounded-sm transition-all flex flex-col items-center justify-center cursor-pointer ${modalTargetStatus === 'HOLIDAY' ? 'bg-indigo-600 text-white shadow-xs' : 'text-gray-600 hover:text-gray-900 hover:bg-gray-200/60'}`}
                            >
                                <span className="text-xs font-extrabold leading-none">H</span>
                                <span className="text-[10px] font-medium leading-tight mt-1 whitespace-nowrap">Holiday</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    setModalTargetStatus('ABSENT');
                                    setModalNotes(selectedCell?.cellRecord?.notes || '');
                                }}
                                className={`py-2 px-1 rounded-sm transition-all flex flex-col items-center justify-center cursor-pointer ${modalTargetStatus === 'ABSENT' ? 'bg-red-600 text-white shadow-xs' : 'text-gray-600 hover:text-gray-900 hover:bg-gray-200/60'}`}
                            >
                                <span className="text-xs font-extrabold leading-none">A</span>
                                <span className="text-[10px] font-medium leading-tight mt-1 whitespace-nowrap">Absent</span>
                            </button>
                        </div>

                        {/* Form Fields according to selected status */}
                        {modalTargetStatus === 'OD' && (
                            <div className="space-y-4">
                                <div className="p-3 bg-purple-50 border border-purple-200 rounded-sm">
                                    <p className="text-xs font-semibold text-purple-900 mb-1">
                                        On Duty (OD) Policy:
                                    </p>
                                    <p className="text-xs text-purple-700">
                                        Counts as a 100% paid working day ({fullDayHours} hours credited). No biometric punches required.
                                    </p>
                                </div>
                                <div>
                                    <label className="block text-sm font-semibold text-gray-700 mb-1">OD Reason / Client / Location *</label>
                                    <input
                                        type="text"
                                        placeholder="e.g. Client Office Visit, Site Audit, Field Duty..."
                                        value={modalNotes}
                                        onChange={(e) => setModalNotes(e.target.value)}
                                        className="w-full px-3 py-2 bg-gray-50 border border-gray-300 rounded-sm text-sm font-semibold text-gray-800 focus:ring-2 focus:ring-purple-500 outline-none"
                                    />
                                </div>
                            </div>
                        )}

                        {modalTargetStatus === 'PRESENT' && (
                            <div className="space-y-4">
                                {selectedCell && (selectedCell.cellRecord?.checkIn || selectedCell.cellRecord?.checkOut) && (
                                    <div className="text-xs bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-sm p-2 flex items-center justify-between">
                                        <span className="font-semibold">Original Recorded Punch:</span>
                                        <span className="font-bold">
                                            IN: {formatTimeForDisplay(selectedCell.cellRecord.checkIn)} | OUT: {formatTimeForDisplay(selectedCell.cellRecord.checkOut)}
                                        </span>
                                    </div>
                                )}
                                <div className="grid grid-cols-2 gap-3">
                                    <div>
                                        <label className="block text-sm font-semibold text-gray-700 mb-1">Check-In Time</label>
                                        <input
                                            type="time"
                                            value={modalCheckInTime}
                                            onChange={(e) => setModalCheckInTime(e.target.value)}
                                            className="w-full px-3 py-2 bg-gray-50 border border-gray-300 rounded-sm text-sm font-semibold text-gray-800 focus:ring-2 focus:ring-blue-500 outline-none"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-semibold text-gray-700 mb-1">Check-Out Time</label>
                                        <input
                                            type="time"
                                            value={modalCheckOutTime}
                                            onChange={(e) => setModalCheckOutTime(e.target.value)}
                                            className="w-full px-3 py-2 bg-gray-50 border border-gray-300 rounded-sm text-sm font-semibold text-gray-800 focus:ring-2 focus:ring-blue-500 outline-none"
                                        />
                                    </div>
                                </div>
                            </div>
                        )}

                        {modalTargetStatus === 'LEAVE' && (
                            <div className="space-y-4">
                                {/* Paid / Unpaid Selection */}
                                <div>
                                    <label className="block text-sm font-semibold text-gray-700 mb-1.5">
                                        Leave Pay Condition *
                                    </label>
                                    <div className="grid grid-cols-2 gap-2">
                                        <button
                                            type="button"
                                            onClick={() => setModalLeavePayType('PAID')}
                                            className={`py-2 px-3 text-sm font-bold rounded-sm border transition-all flex items-center justify-center gap-2 cursor-pointer ${modalLeavePayType === 'PAID'
                                                ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                                                : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
                                                }`}
                                        >
                                            <span className={`w-2 h-2 rounded-full ${modalLeavePayType === 'PAID' ? 'bg-white' : 'bg-emerald-500'}`} />
                                            Paid Leave
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setModalLeavePayType('UNPAID')}
                                            className={`py-2 px-3 text-sm font-bold rounded-sm border transition-all flex items-center justify-center gap-2 cursor-pointer ${modalLeavePayType === 'UNPAID'
                                                ? 'bg-amber-600 text-white border-amber-600 shadow-xs'
                                                : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
                                                }`}
                                        >
                                            <span className={`w-2 h-2 rounded-full ${modalLeavePayType === 'UNPAID' ? 'bg-white' : 'bg-amber-500'}`} />
                                            Unpaid Leave (LOP)
                                        </button>
                                    </div>
                                </div>

                                {/* Leave Type Dropdown with Add Custom */}
                                <div>
                                    <div className="flex items-center justify-between mb-1">
                                        <label className="block text-sm font-semibold text-gray-700">Select Leave Type *</label>
                                        <button
                                            type="button"
                                            onClick={() => setShowCustomLeaveInput(!showCustomLeaveInput)}
                                            className="text-xs font-bold text-blue-600 hover:text-blue-700 hover:underline flex items-center gap-1 cursor-pointer"
                                        >
                                            + Add Custom
                                        </button>
                                    </div>
                                    <select
                                        value={modalLeaveType}
                                        onChange={(e) => {
                                            if (e.target.value === '__ADD_CUSTOM__') {
                                                setShowCustomLeaveInput(true);
                                            } else {
                                                setModalLeaveType(e.target.value);
                                            }
                                        }}
                                        className="w-full px-3 py-2 bg-gray-50 border border-gray-300 rounded-sm text-sm font-semibold text-gray-800 focus:ring-2 focus:ring-blue-500 outline-none"
                                    >
                                        {leaveTypes.length === 0 && customLeaveTypeList.length === 0 && (
                                            <option value="" disabled>No leave types created</option>
                                        )}
                                        {leaveTypes.length > 0 && (
                                            <optgroup label="Leave Types">
                                                {leaveTypes.map((lt) => (
                                                    <option key={lt.pr_leave_code} value={lt.pr_leave_name}>
                                                        {lt.pr_leave_name}
                                                    </option>
                                                ))}
                                            </optgroup>
                                        )}
                                        {customLeaveTypeList.length > 0 && (
                                            <optgroup label="Custom Added Types">
                                                {customLeaveTypeList.map((cl) => (
                                                    <option key={cl} value={cl}>
                                                        {cl}
                                                    </option>
                                                ))}
                                            </optgroup>
                                        )}
                                        <option value="__ADD_CUSTOM__">+ Add Custom Category...</option>
                                    </select>
                                </div>

                                {/* Custom Leave Type Input Box when Add Custom is toggled */}
                                {showCustomLeaveInput && (
                                    <div className="p-3 bg-blue-50/70 border border-blue-200 rounded-sm space-y-2">
                                        <label className="block text-xs font-bold text-blue-900">Enter Custom Leave Type Name</label>
                                        <div className="flex gap-2">
                                            <input
                                                type="text"
                                                placeholder="e.g. Marriage, Training, Maternity..."
                                                value={customLeaveInputText}
                                                onChange={(e) => setCustomLeaveInputText(e.target.value)}
                                                onKeyDown={(e) => {
                                                    if (e.key === 'Enter') {
                                                        e.preventDefault();
                                                        handleAddCustomLeaveType();
                                                    }
                                                }}
                                                className="flex-1 px-3 py-1.5 bg-white border border-blue-300 rounded-sm text-sm font-medium text-gray-800 outline-none focus:ring-2 focus:ring-blue-500"
                                            />
                                            <button
                                                type="button"
                                                onClick={handleAddCustomLeaveType}
                                                className="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-sm shadow-xs transition-colors cursor-pointer"
                                            >
                                                Add
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setShowCustomLeaveInput(false);
                                                    setCustomLeaveInputText('');
                                                }}
                                                className="px-2.5 py-1.5 bg-gray-200 hover:bg-gray-300 text-gray-700 text-xs font-semibold rounded-sm transition-colors cursor-pointer"
                                            >
                                                Cancel
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}

                        {modalTargetStatus === 'HALF_DAY' && (
                            <div className="space-y-4">
                                {selectedCell && (selectedCell.cellRecord?.checkIn || selectedCell.cellRecord?.checkOut) && (
                                    <div className="text-xs bg-orange-50 border border-orange-200 text-orange-800 rounded-sm p-2 flex items-center justify-between">
                                        <span className="font-semibold">Original Recorded Punch:</span>
                                        <span className="font-bold">
                                            IN: {formatTimeForDisplay(selectedCell.cellRecord.checkIn)} | OUT: {formatTimeForDisplay(selectedCell.cellRecord.checkOut)}
                                        </span>
                                    </div>
                                )}
                                <div>
                                    <label className="block text-sm font-semibold text-gray-700 mb-1">Half Day Session</label>
                                    <div className="grid grid-cols-2 gap-2">
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setModalHalfDaySession('Morning Half');
                                                setModalCheckInTime('09:00');
                                                setModalCheckOutTime('13:00');
                                            }}
                                            className={`py-2 px-3 text-sm font-bold rounded-sm border transition-all ${modalHalfDaySession === 'Morning Half' ? 'bg-orange-500 text-white border-orange-500' : 'bg-gray-50 text-gray-700 border-gray-200'
                                                }`}
                                        >
                                            Morning Half
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setModalHalfDaySession('Afternoon Half');
                                                setModalCheckInTime('13:00');
                                                setModalCheckOutTime('18:00');
                                            }}
                                            className={`py-2 px-3 text-sm font-bold rounded-sm border transition-all ${modalHalfDaySession === 'Afternoon Half' ? 'bg-orange-500 text-white border-orange-500' : 'bg-gray-50 text-gray-700 border-gray-200'
                                                }`}
                                        >
                                            Afternoon Half
                                        </button>
                                    </div>
                                </div>
                                <div className="grid grid-cols-2 gap-3">
                                    <div>
                                        <label className="block text-sm font-semibold text-gray-700 mb-1">Check-In</label>
                                        <input
                                            type="time"
                                            value={modalCheckInTime}
                                            onChange={(e) => setModalCheckInTime(e.target.value)}
                                            className="w-full px-3 py-2 bg-gray-50 border border-gray-300 rounded-sm text-sm font-semibold text-gray-800 outline-none"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-semibold text-gray-700 mb-1">Check-Out</label>
                                        <input
                                            type="time"
                                            value={modalCheckOutTime}
                                            onChange={(e) => setModalCheckOutTime(e.target.value)}
                                            className="w-full px-3 py-2 bg-gray-50 border border-gray-300 rounded-sm text-sm font-semibold text-gray-800 outline-none"
                                        />
                                    </div>
                                </div>
                            </div>
                        )}

                        {modalTargetStatus === 'HOLIDAY' && (
                            <div className="p-4 bg-indigo-50 rounded-sm border border-indigo-100 text-indigo-700 text-sm font-medium flex items-center justify-between">
                                <div>
                                    Employee will be marked as on <strong>Holiday (H)</strong> for this date.
                                </div>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setCellModalOpen(false);
                                        openHolidayModal(selectedCell?.dateStr || bulkActionDate);
                                    }}
                                    className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-sm flex items-center gap-1.5 shadow-xs cursor-pointer"
                                >
                                    <CalendarCheck className="w-3.5 h-3.5" />
                                    Open Holiday Form
                                </button>
                            </div>
                        )}

                        {modalTargetStatus === 'WEEK_OFF' && (
                            <div className="p-4 bg-blue-50 rounded-sm border border-blue-100 text-blue-800 text-sm font-medium">
                                Employee will be marked as on <strong>Week-off (WO)</strong> for this date.
                            </div>
                        )}

                        {modalTargetStatus === 'ABSENT' && (
                            <div className="p-4 bg-red-50 rounded-sm border border-red-100 text-red-700 text-sm font-medium">
                                Employee will be marked as <strong>Absent (A)</strong> for this date.
                            </div>
                        )}

                        {/* Notes */}
                        <div>
                            <label className="block text-sm font-semibold text-gray-700 mb-1">Notes / Remarks (Optional)</label>
                            <input
                                type="text"
                                placeholder="Add notes..."
                                value={modalNotes}
                                onChange={(e) => setModalNotes(e.target.value)}
                                className="w-full px-3 py-2 bg-gray-50 border border-gray-300 rounded-sm text-sm font-medium text-gray-800 outline-none"
                            />
                        </div>

                        {/* Buttons */}
                        <div className="flex items-center justify-end gap-3 pt-3 border-t border-gray-100">
                            <button
                                type="button"
                                onClick={() => setCellModalOpen(false)}
                                className="px-4 py-2 text-sm font-semibold text-gray-700 bg-gray-100 rounded-sm hover:bg-gray-200 transition-colors"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                disabled={savingCell}
                                onClick={handleModalConfirm}
                                className="px-5 py-2 text-sm font-semibold text-white bg-blue-600 rounded-sm hover:bg-blue-700 transition-colors shadow-xs flex items-center gap-1.5"
                            >
                                {savingCell ? 'Saving...' : 'Confirm'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Add Holiday Modal (Matching Holiday Calendar Module) */}
            {isHolidayModalOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
                    <div className="bg-white rounded-2xl shadow-xl border border-slate-200 w-full max-w-xl relative animate-in fade-in zoom-in duration-200">
                        {/* Header */}
                        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 rounded-t-2xl">
                            <div className="flex items-center gap-3">
                                <div className="w-10 h-10 rounded-xl bg-blue-50/80 border border-blue-200/80 text-blue-600 flex items-center justify-center flex-shrink-0">
                                    <CalendarCheck className="w-5 h-5 text-blue-600" />
                                </div>
                                <h3 className="font-bold text-slate-900 text-lg">
                                    Add Holiday
                                </h3>
                            </div>
                            <button
                                type="button"
                                onClick={() => {
                                    setIsHolidayModalOpen(false);
                                    setBulkTargetStatus('PRESENT');
                                }}
                                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        <form onSubmit={handleSaveHolidayFromGroupEntry} className="p-6 space-y-4">
                            {/* Holiday Name */}
                            <div>
                                <label className="block text-xs font-bold text-slate-800 uppercase tracking-wider mb-2">
                                    Holiday Name <span className="text-rose-500">*</span>
                                </label>
                                <div className="flex items-center rounded-xl border border-slate-200 bg-white overflow-hidden focus-within:ring-2 focus-within:ring-blue-500/20 focus-within:border-blue-500 transition-all">
                                    <div className="w-12 h-11 bg-slate-50 border-r border-slate-200 flex items-center justify-center flex-shrink-0 text-slate-400">
                                        <FileText className="w-4 h-4 text-slate-400" />
                                    </div>
                                    <input
                                        type="text"
                                        required
                                        placeholder="Enter holiday name (e.g., 3rd Saturday, Deepavali, New Year)"
                                        value={holidayFormData.pr_holiday_name}
                                        onChange={(e) => setHolidayFormData({ ...holidayFormData, pr_holiday_name: e.target.value })}
                                        className="flex-1 px-3.5 py-2.5 text-sm text-slate-800 placeholder:text-slate-400 bg-transparent outline-none font-medium"
                                    />
                                </div>
                            </div>

                            {/* Row: Holiday Date & Applicable To */}
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                {/* Holiday Date */}
                                <div>
                                    <label className="block text-xs font-bold text-slate-800 uppercase tracking-wider mb-2">
                                        Holiday Date <span className="text-rose-500">*</span>
                                    </label>
                                    <input
                                        type="date"
                                        required
                                        min="1900-01-01"
                                        max="9999-12-31"
                                        value={holidayFormData.pr_holiday_date}
                                        onChange={(e) => setHolidayFormData({ ...holidayFormData, pr_holiday_date: e.target.value })}
                                        className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all text-slate-800 font-medium cursor-pointer"
                                    />
                                    {holidayFormData.pr_holiday_date && (
                                        <p className="text-xs text-slate-500 mt-1.5 font-medium">
                                            Day: {getDayName(holidayFormData.pr_holiday_date)}
                                        </p>
                                    )}
                                </div>

                                {/* Applicable To Custom Spaced Dropdown */}
                                <div className="relative" ref={holidayDeptDropdownRef}>
                                    <label className="block text-xs font-bold text-slate-800 uppercase tracking-wider mb-2">
                                        Applicable To <span className="text-rose-500">*</span>
                                    </label>

                                    {/* Dropdown Trigger */}
                                    <button
                                        type="button"
                                        onClick={() => setIsHolidayDeptDropdownOpen(prev => !prev)}
                                        className={`w-full flex items-center justify-between rounded-xl border bg-white overflow-hidden transition-all text-left cursor-pointer ${isHolidayDeptDropdownOpen
                                            ? 'border-blue-500 ring-2 ring-blue-500/20 shadow-xs'
                                            : 'border-slate-200 hover:border-slate-300'
                                            }`}
                                    >
                                        <div className="w-12 h-11 bg-slate-50 border-r border-slate-200 flex items-center justify-center flex-shrink-0 text-slate-400">
                                            {holidayFormData.pr_applicable_branch === 'ALL' || holidayFormData.pr_applicable_branch === 'Entire Company' ? (
                                                <Building2 className="w-4 h-4 text-blue-600" />
                                            ) : (
                                                <Users className="w-4 h-4 text-slate-600" />
                                            )}
                                        </div>
                                        <div className="flex-1 px-3.5 py-2.5 truncate">
                                            {holidayFormData.pr_applicable_branch === 'ALL' || holidayFormData.pr_applicable_branch === 'Entire Company' ? (
                                                <div className="flex items-center gap-2">
                                                    <span className="text-sm font-semibold text-slate-900">All</span>
                                                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-100 text-blue-700">
                                                        All Employees
                                                    </span>
                                                </div>
                                            ) : (
                                                <div className="flex items-center gap-2">
                                                    <span className="text-sm font-semibold text-slate-900 truncate">
                                                        {holidayFormData.pr_applicable_branch}
                                                    </span>
                                                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">
                                                        Department
                                                    </span>
                                                </div>
                                            )}
                                        </div>
                                        <div className="pr-3 text-slate-400 flex items-center">
                                            <ChevronDown
                                                className={`w-4 h-4 transition-transform duration-200 ${isHolidayDeptDropdownOpen ? 'rotate-180 text-blue-600' : 'text-slate-400'
                                                    }`}
                                            />
                                        </div>
                                    </button>

                                    {/* Custom Floating Popover Menu */}
                                    {isHolidayDeptDropdownOpen && (
                                        <div className="absolute left-0 right-0 top-full mt-2 z-50 bg-white/95 backdrop-blur-md rounded-2xl border border-slate-200 shadow-2xl shadow-slate-900/20 ring-1 ring-black/5 p-3 animate-in fade-in zoom-in-95 duration-150">
                                            <div className="flex items-center justify-between px-1 pb-2 mb-2 border-b border-slate-100">
                                                <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                                                    <Building2 className="w-3.5 h-3.5 text-blue-600" />
                                                    Select Applicability
                                                </span>
                                                <span className="text-[10px] font-semibold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full">
                                                    {departments.length} Departments
                                                </span>
                                            </div>

                                            <div className="flex flex-col gap-2 max-h-60 overflow-y-auto pr-1">
                                                {/* All (Company-Wide) Option */}
                                                {(() => {
                                                    const isEntireSelected = holidayFormData.pr_applicable_branch === 'ALL' || holidayFormData.pr_applicable_branch === 'Entire Company';
                                                    return (
                                                        <div
                                                            onClick={() => {
                                                                setHolidayFormData({ ...holidayFormData, pr_applicable_branch: 'ALL' });
                                                                setIsHolidayDeptDropdownOpen(false);
                                                            }}
                                                            className={`group flex items-center justify-between p-3 rounded-xl cursor-pointer transition-all duration-150 ${isEntireSelected
                                                                ? 'bg-indigo-50/90 border-2 border-indigo-600 shadow-xs'
                                                                : 'bg-gradient-to-r from-slate-50/90 to-indigo-50/40 hover:from-indigo-50/50 hover:to-indigo-50/80 border border-indigo-200/90 hover:border-indigo-400 shadow-2xs'
                                                                }`}
                                                        >
                                                            <div className="flex items-center gap-3 min-w-0">
                                                                <div
                                                                    className={`w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 transition-colors ${isEntireSelected
                                                                        ? 'bg-indigo-600 text-white shadow-xs'
                                                                        : 'bg-white border border-indigo-200 text-indigo-600 group-hover:bg-indigo-600 group-hover:text-white shadow-2xs'
                                                                        }`}
                                                                >
                                                                    <Building2 className="w-4 h-4" />
                                                                </div>
                                                                <div className="flex flex-col min-w-0">
                                                                    <div className="flex items-center gap-2">
                                                                        <span className={`text-sm truncate ${isEntireSelected ? 'font-bold text-indigo-950' : 'font-semibold text-slate-800 group-hover:text-indigo-900'}`}>
                                                                            All
                                                                        </span>
                                                                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700">
                                                                            All Staff
                                                                        </span>
                                                                    </div>
                                                                    <span className="text-[10px] text-slate-500 font-medium">
                                                                        Applies to all employees across all departments
                                                                    </span>
                                                                </div>
                                                            </div>

                                                            {isEntireSelected ? (
                                                                <div className="w-6 h-6 rounded-full bg-indigo-600 flex items-center justify-center text-white flex-shrink-0 shadow-2xs">
                                                                    <Check className="w-3.5 h-3.5 stroke-[3]" />
                                                                </div>
                                                            ) : (
                                                                <div className="w-5 h-5 rounded-full border-2 border-indigo-300 group-hover:border-indigo-500 bg-white flex-shrink-0 transition-colors" />
                                                            )}
                                                        </div>
                                                    );
                                                })()}

                                                {/* Visual Divider */}
                                                <div className="relative my-1">
                                                    <div className="absolute inset-0 flex items-center">
                                                        <div className="w-full border-t border-slate-200" />
                                                    </div>
                                                    <div className="relative flex justify-center text-[10px] uppercase font-bold text-slate-400">
                                                        <span className="bg-white px-2">or by department</span>
                                                    </div>
                                                </div>

                                                {/* Department Options */}
                                                {departments.map((dept: any) => {
                                                    const isSelected = holidayFormData.pr_applicable_branch === dept.pr_department_name;
                                                    return (
                                                        <div
                                                            key={dept.pr_department_id}
                                                            onClick={() => {
                                                                setHolidayFormData({ ...holidayFormData, pr_applicable_branch: dept.pr_department_name });
                                                                setIsHolidayDeptDropdownOpen(false);
                                                            }}
                                                            className={`group flex items-center justify-between p-3 rounded-xl cursor-pointer transition-all duration-150 ${isSelected
                                                                ? 'bg-blue-50/90 border-2 border-blue-600 shadow-xs'
                                                                : 'bg-slate-50/80 hover:bg-blue-50/40 border border-slate-200/90 hover:border-blue-300 shadow-2xs'
                                                                }`}
                                                        >
                                                            <div className="flex items-center gap-3 min-w-0">
                                                                <div
                                                                    className={`w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 transition-colors ${isSelected
                                                                        ? 'bg-blue-600 text-white shadow-xs'
                                                                        : 'bg-white border border-slate-200 text-slate-500 group-hover:border-blue-200 group-hover:text-blue-600 shadow-2xs'
                                                                        }`}
                                                                >
                                                                    <Users className="w-4 h-4" />
                                                                </div>
                                                                <div className="flex flex-col min-w-0">
                                                                    <span className={`text-sm truncate ${isSelected ? 'font-bold text-blue-950' : 'font-semibold text-slate-800 group-hover:text-blue-900'}`}>
                                                                        {dept.pr_department_name}
                                                                    </span>
                                                                    <span className="text-[10px] text-slate-400 group-hover:text-blue-500 font-medium">
                                                                        Department
                                                                    </span>
                                                                </div>
                                                            </div>

                                                            {isSelected ? (
                                                                <div className="w-6 h-6 rounded-full bg-blue-600 flex items-center justify-center text-white flex-shrink-0 shadow-2xs">
                                                                    <Check className="w-3.5 h-3.5 stroke-[3]" />
                                                                </div>
                                                            ) : (
                                                                <div className="w-5 h-5 rounded-full border-2 border-slate-300 group-hover:border-blue-400 bg-white flex-shrink-0 transition-colors" />
                                                            )}
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>

                            {/* Holiday Classification */}
                            <div>
                                <label className="block text-xs font-bold text-slate-800 uppercase tracking-wider mb-2">
                                    Holiday Classification <span className="text-rose-500">*</span>
                                </label>
                                <div className="grid grid-cols-2 gap-3.5">
                                    <label
                                        className={`flex items-center justify-between p-3.5 rounded-2xl border cursor-pointer transition-all ${holidayFormData.pr_holiday_type === 'PAID'
                                            ? 'border-blue-600 bg-blue-50/20 ring-1 ring-blue-500/10'
                                            : 'border-slate-200 bg-white hover:bg-slate-50'
                                            }`}
                                    >
                                        <div className="flex items-center">
                                            <div className="w-11 h-11 rounded-2xl bg-emerald-50 border border-emerald-200/80 text-emerald-600 flex items-center justify-center flex-shrink-0">
                                                <CalendarCheck className="w-5 h-5 text-emerald-600" />
                                            </div>
                                            <span className="font-bold text-sm text-slate-900 ml-3.5">
                                                Paid Holiday
                                            </span>
                                        </div>
                                        <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center transition-all ${holidayFormData.pr_holiday_type === 'PAID'
                                            ? 'border-blue-600 bg-white'
                                            : 'border-slate-300 bg-white'
                                            }`}>
                                            {holidayFormData.pr_holiday_type === 'PAID' && (
                                                <div className="w-2.5 h-2.5 rounded-full bg-blue-600" />
                                            )}
                                        </div>
                                        <input
                                            type="radio"
                                            name="holidayType"
                                            value="PAID"
                                            checked={holidayFormData.pr_holiday_type === 'PAID'}
                                            onChange={() => setHolidayFormData({ ...holidayFormData, pr_holiday_type: 'PAID' })}
                                            className="sr-only"
                                        />
                                    </label>

                                    <label
                                        className={`flex items-center justify-between p-3.5 rounded-2xl border cursor-pointer transition-all ${holidayFormData.pr_holiday_type === 'UNPAID'
                                            ? 'border-blue-600 bg-blue-50/20 ring-1 ring-blue-500/10'
                                            : 'border-slate-200 bg-white hover:bg-slate-50'
                                            }`}
                                    >
                                        <div className="flex items-center">
                                            <div className="w-11 h-11 rounded-2xl bg-orange-50 border border-orange-200/80 text-orange-600 flex items-center justify-center flex-shrink-0">
                                                <CalendarX className="w-5 h-5 text-orange-600" />
                                            </div>
                                            <span className="font-bold text-sm text-slate-900 ml-3.5">
                                                Unpaid Holiday
                                            </span>
                                        </div>
                                        <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center transition-all ${holidayFormData.pr_holiday_type === 'UNPAID'
                                            ? 'border-blue-600 bg-white'
                                            : 'border-slate-300 bg-white'
                                            }`}>
                                            {holidayFormData.pr_holiday_type === 'UNPAID' && (
                                                <div className="w-2.5 h-2.5 rounded-full bg-blue-600" />
                                            )}
                                        </div>
                                        <input
                                            type="radio"
                                            name="holidayType"
                                            value="UNPAID"
                                            checked={holidayFormData.pr_holiday_type === 'UNPAID'}
                                            onChange={() => setHolidayFormData({ ...holidayFormData, pr_holiday_type: 'UNPAID' })}
                                            className="sr-only"
                                        />
                                    </label>
                                </div>
                            </div>

                            {/* Holiday Duration / Session */}
                            <div>
                                <label className="block text-xs font-bold text-slate-800 uppercase tracking-wider mb-2">
                                    Holiday Duration / Session <span className="text-rose-500">*</span>
                                </label>
                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                    {([
                                        { id: 'FULL_DAY', label: 'Full Day', sub: '1.0 Day' },
                                        { id: 'MORNING_HALF', label: 'Morning Half', sub: '0.5 Day (FN)' },
                                        { id: 'EVENING_HALF', label: 'Evening Half', sub: '0.5 Day (AN)' }
                                    ] as const).map(opt => {
                                        const isSelected = holidayFormData.pr_holiday_session === opt.id;
                                        return (
                                            <button
                                                key={opt.id}
                                                type="button"
                                                onClick={() => setHolidayFormData({ ...holidayFormData, pr_holiday_session: opt.id })}
                                                className={`flex items-center justify-between p-3 rounded-xl border-2 transition-all cursor-pointer text-left ${isSelected
                                                    ? 'border-indigo-500 bg-indigo-50/40 ring-2 ring-indigo-500/10'
                                                    : 'border-slate-200 hover:border-slate-300 bg-white'
                                                    }`}
                                            >
                                                <div>
                                                    <div className="text-xs font-bold text-slate-900">{opt.label}</div>
                                                    <div className="text-[11px] font-medium text-slate-500 mt-0.5">{opt.sub}</div>
                                                </div>
                                                <div className={`w-4 h-4 rounded-full border-2 flex items-center justify-center flex-shrink-0 ${isSelected ? 'border-indigo-600 bg-white' : 'border-slate-300 bg-white'
                                                    }`}>
                                                    {isSelected && <div className="w-2 h-2 rounded-full bg-indigo-600" />}
                                                </div>
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>

                            {/* Notes / Description */}
                            <div>
                                <label className="block text-xs font-bold text-slate-800 uppercase tracking-wider mb-2">
                                    Notes / Description
                                </label>
                                <div className="flex items-start rounded-xl border border-slate-200 bg-white overflow-hidden focus-within:ring-2 focus-within:ring-blue-500/20 focus-within:border-blue-500 transition-all">
                                    <div className="w-12 h-20 bg-slate-50 border-r border-slate-200 flex items-start justify-center pt-3 flex-shrink-0 text-slate-400">
                                        <FileText className="w-4 h-4 text-slate-400" />
                                    </div>
                                    <textarea
                                        rows={3}
                                        maxLength={500}
                                        placeholder="Enter optional notes or remarks regarding this holiday..."
                                        value={holidayFormData.pr_description}
                                        onChange={(e) => setHolidayFormData({ ...holidayFormData, pr_description: e.target.value })}
                                        className="flex-1 px-3.5 py-2.5 text-sm text-slate-800 placeholder:text-slate-400 bg-transparent outline-none resize-none h-20 font-medium"
                                    />
                                </div>
                                <div className="text-right text-xs text-slate-400 mt-1">
                                    {holidayFormData.pr_description.length}/500
                                </div>
                            </div>

                            {/* Footer Buttons */}
                            <div className="flex items-center justify-end gap-3 pt-3">
                                <button
                                    type="button"
                                    onClick={() => {
                                        setIsHolidayModalOpen(false);
                                        setBulkTargetStatus('PRESENT');
                                    }}
                                    className="px-5 py-2 text-sm font-semibold text-slate-700 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer border border-slate-200"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={submittingHoliday}
                                    className="flex items-center gap-2 px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-xl shadow-md shadow-blue-600/25 transition-all disabled:opacity-50 cursor-pointer"
                                >
                                    <Save className="w-4 h-4" />
                                    <span>{submittingHoliday ? "Saving..." : "Save Changes"}</span>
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
