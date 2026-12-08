'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import AttendanceHeader from '@/components/AttendanceHeader';
import { eachDayOfInterval, format } from 'date-fns';
import { useModal } from '@/components/ModalProvider';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from "@/app/utils/authHelper";
import { matchesEmployeeFilter, getEmployeeDisplayName } from "@/lib/utils/employeeFilter";
import { getActiveCompany, resolveActiveCompany } from "@/app/utils/companyHelper";
import { calculateOT } from '@/lib/centralized-ot-calculator';

interface Company {
    pr_company_id: number;
    pr_company_name: string;
    pr_full_day_hours?: number | string;
}

interface Employee {
    id: number;
    pr_employee_id: number;
    pr_first_name: string;
    pr_middle_name?: string;
    pr_last_name: string;
    pr_employee_code: string;
    pr_department_id?: number | null;
    effective_department_id?: number | null;
    pr_department_name?: string | null;
    pr_subcategory_id?: number | null;
    pr_subcategory_name?: string | null;
    pr_designation_id?: number | null;
    pr_designation_name?: string | null;
}

interface OTEntryRow {
    date: string;
    inTime: string;
    outTime: string;
    otHours: string;
    selected?: boolean;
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

const parseYMD = (str: string) => {
    if (!str) return new Date();
    const [y, m, d] = str.split('-').map(Number);
    return new Date(y, m - 1, d);
};

const formatDecimalHours = (decimal: string | number) => {
    const val = parseFloat(String(decimal)) || 0;
    if (val === 0) return '-';
    const h = Math.floor(val);
    const m = Math.round((val - h) * 60);
    return `${h}h ${m}m`;
};

function DayBox({ day, status, detail }: { day: Date, status: string, detail?: string }) {
    const colorMap: any = {
        P: 'bg-emerald-100/90 text-emerald-800 border border-emerald-200',
        PRESENT: 'bg-emerald-100/90 text-emerald-800 border border-emerald-200',
        A: 'bg-red-100/90 text-red-700 border border-red-200',
        ABSENT: 'bg-red-100/90 text-red-700 border border-red-200',
        OD: 'bg-purple-100/90 text-purple-800 border border-purple-300 font-bold',
        ON_DUTY: 'bg-purple-100/90 text-purple-800 border border-purple-300 font-bold',
        H: 'bg-indigo-100/90 text-indigo-800 border border-indigo-200',
        HOLIDAY: 'bg-indigo-100/90 text-indigo-800 border border-indigo-200',
        HD: 'bg-orange-100/90 text-orange-800 border border-orange-200',
        HALF_DAY: 'bg-orange-100/90 text-orange-800 border border-orange-200',
        W: 'bg-blue-100/90 text-blue-800 border border-blue-300 font-bold',
        WO: 'bg-blue-100/90 text-blue-800 border border-blue-300 font-bold',
        WEEK_OFF: 'bg-blue-100/90 text-blue-800 border border-blue-300 font-bold',
        'Weekly Off': 'bg-blue-100/90 text-blue-800 border border-blue-300 font-bold',
        'WEEK OFF': 'bg-blue-100/90 text-blue-800 border border-blue-300 font-bold',
        'Saturday': 'bg-blue-100/90 text-blue-800 border border-blue-300 font-bold',
        'Sunday': 'bg-blue-100/90 text-blue-800 border border-blue-300 font-bold',
        L: 'bg-amber-100/90 text-amber-900 border border-amber-200',
        LEAVE: 'bg-amber-100/90 text-amber-900 border border-amber-200'
    };

    const isAllocatedOff = (detail || '').toLowerCase().includes('allocated off');
    const upperStatus = (status || '').toUpperCase();
    const displayLetter = upperStatus === 'WEEK OFF' || upperStatus === 'WEEK_OFF' || upperStatus === 'WEEKLY OFF' ? 'W' : (status || 'W').charAt(0).toUpperCase();
    const currentStatus = status === 'PRESENT' ? 'P' : status === 'ABSENT' ? 'A' : status === 'HOLIDAY' ? 'H' : status === 'HALF_DAY' ? 'HD' : (['W', 'WEEK_OFF', 'WEEKLY OFF', 'WEEK OFF', 'SATURDAY', 'SUNDAY', 'WEEKEND', 'FESTIVAL', 'GENERAL', 'EMERGENCY', 'COMPOFF'].includes(upperStatus) || isAllocatedOff) ? displayLetter : (status || '').charAt(0).toUpperCase();

    return (
        <div className={`flex flex-col items-center border-r border-gray-300 last:border-r-0 flex-1 min-w-[28px] max-w-[45px] py-1 ${colorMap[status] || 'bg-[#eef0f2] text-gray-500'}`}>
            <span className="text-[10px] font-bold opacity-70">{format(day, 'd')}</span>
            <span className="text-[10px] font-black uppercase">{format(day, 'EEEEEE')}</span>
            <div className="h-px w-full bg-gray-300 my-1"></div>
            <span className="text-xs font-black">{currentStatus}</span>
        </div>
    );
}

function LegendItem({ label, color }: { label: string, color: string }) {
    return (
        <div className="flex items-center gap-2">
            <div className={`w-3 h-3 rounded-md ${color} border border-black/5`} />
            <span className="text-[10px] font-bold text-gray-500">{label}</span>
        </div>
    );
}


export default function ManualOTEntryPage() {
    const { hasPermission } = usePermissions();
    const { showAlert, showConfirm } = useModal();

    useEffect(() => {
        if (typeof window === 'undefined') return;

        const mainEl = document.getElementById('main-content');
        if (mainEl) {
            mainEl.scrollTop = 0;
        }
    }, []);

    const [companies, setCompanies] = useState<Company[]>([]);
    const [selectedCompanyId, setSelectedCompanyId] = useState<string>(() => {
        if (typeof window !== 'undefined') {
            try {
                const active = getActiveCompany();
                if (active?.id) return String(active.id);
                const cached = localStorage.getItem('sidebar-company-info');
                if (cached) {
                    const parsed = JSON.parse(cached);
                    if (parsed.pr_company_id) return String(parsed.pr_company_id);
                }
            } catch (e) {}
        }
        return '';
    });
    const [departments, setDepartments] = useState<any[]>([]);
    const [selectedDepartmentId, setSelectedDepartmentId] = useState<string>('');
    const [subdepartments, setSubdepartments] = useState<any[]>([]);
    const [selectedSubdepartmentId, setSelectedSubdepartmentId] = useState<string>('');
    const [designations, setDesignations] = useState<any[]>([]);
    const [selectedDesignationId, setSelectedDesignationId] = useState<string>('');

    const [employees, setEmployees] = useState<Employee[]>([]);
    const [selectedEmployeeId, setSelectedEmployeeId] = useState<string>('');
    const [searchTerm, setSearchTerm] = useState<string>('');
    const [isDropdownOpen, setIsDropdownOpen] = useState<boolean>(false);

    const [selectedMonthDate, setSelectedMonthDate] = useState<Date>(new Date());

    const fromDate = useMemo(() => {
        return format(new Date(selectedMonthDate.getFullYear(), selectedMonthDate.getMonth(), 1), 'yyyy-MM-dd');
    }, [selectedMonthDate]);

    const toDate = useMemo(() => {
        return format(new Date(selectedMonthDate.getFullYear(), selectedMonthDate.getMonth() + 1, 0), 'yyyy-MM-dd');
    }, [selectedMonthDate]);

    const handlePrevMonth = () => {
        setSelectedMonthDate(prev => new Date(prev.getFullYear(), prev.getMonth() - 1, 1));
    };

    const handleNextMonth = () => {
        setSelectedMonthDate(prev => new Date(prev.getFullYear(), prev.getMonth() + 1, 1));
    };
    const [fullDayHours, setFullDayHours] = useState<number>(0);
    const [shiftTiming, setShiftTiming] = useState<{ start: string | null, end: string | null }>({ start: null, end: null });
    const [hasAssignedShift, setHasAssignedShift] = useState(false);
    const [availableShifts, setAvailableShifts] = useState<any[]>([]);

    const [entries, setEntries] = useState<OTEntryRow[]>([]);
    const [saving, setSaving] = useState(false);
    const [bulkInTime, setBulkInTime] = useState<string>('');
    const [bulkOutTime, setBulkOutTime] = useState<string>('');
    const [bulkOtHours, setBulkOtHours] = useState<string>('');
    const [otCalcMode, setOtCalcMode] = useState<'separate' | 'included'>('separate');

    const selectedEmployeeObj = useMemo(() => {
        return employees.find(e =>
            String(e.id || e.pr_employee_id) === selectedEmployeeId ||
            String(e.pr_employee_id) === selectedEmployeeId
        );
    }, [employees, selectedEmployeeId]);

    const selectedEmployeeName = useMemo(() => {
        if (!selectedEmployeeObj) return '';
        return getEmployeeDisplayName(selectedEmployeeObj);
    }, [selectedEmployeeObj]);

    const calculateOtFromTimes = useCallback((inTimeStr: string, outTimeStr: string, shiftHrs: number) => {
        if (!inTimeStr || !outTimeStr) return '';
        const [inH, inM] = inTimeStr.split(':').map(Number);
        const [outH, outM] = outTimeStr.split(':').map(Number);
        if (isNaN(inH) || isNaN(inM) || isNaN(outH) || isNaN(outM)) return '';

        let inMins = inH * 60 + inM;
        let outMins = outH * 60 + outM;
        if (outMins < inMins) outMins += 24 * 60;

        if (shiftTiming.start && shiftTiming.end) {
            const [sInH, sInM] = shiftTiming.start.split(':').map(Number);
            const [sOutH, sOutM] = shiftTiming.end.split(':').map(Number);
            let sInMins = sInH * 60 + sInM;
            let sOutMins = sOutH * 60 + sOutM;
            if (sOutMins < sInMins) sOutMins += 24 * 60;

            const postShiftMins = outMins > sOutMins ? outMins - sOutMins : 0;
            const preShiftAllowed = (selectedEmployeeObj as any)?.pr_include_pre_shift_ot === 1;
            const preShiftMins = (preShiftAllowed && inMins < sInMins) ? sInMins - inMins : 0;
            const totalOtMins = postShiftMins + preShiftMins;
            const ot = totalOtMins / 60;
            return ot >= 0.25 ? (Math.round(ot * 100) / 100).toFixed(2) : '0';
        }

        const totalHrs = (outMins - inMins) / 60;
        const ot = Math.max(0, totalHrs - shiftHrs);
        return ot > 0 ? (Math.round(ot * 100) / 100).toFixed(2) : '0';
    }, [shiftTiming, selectedEmployeeObj]);

    const [activeManualTab, setActiveManualTab] = useState<'entry' | 'records'>('entry');
    const [historyAttendance, setHistoryAttendance] = useState<AttendanceHistoryRow[]>([]);
    const [loadingHistory, setLoadingHistory] = useState(false);
    const [historyStatus, setHistoryStatus] = useState<string>('');
    const [expandedEmployeeId, setExpandedEmployeeId] = useState<number | null>(null);

    // Fetch initial companies and listen to company switch events
    useEffect(() => {
        fetchCompanies();

        const handleCompanySwitched = (e: any) => {
            const newId = e.detail?.id || e.detail?.pr_company_id;
            if (newId) {
                setSelectedCompanyId(String(newId));
            }
        };

        const handleStorageOrAuth = () => {
            const active = getActiveCompany();
            if (active && active.id) {
                setSelectedCompanyId(String(active.id));
            }
        };

        window.addEventListener('company-switched', handleCompanySwitched as EventListener);
        window.addEventListener('storage', handleStorageOrAuth);
        window.addEventListener('auth-change', handleStorageOrAuth);
        return () => {
            window.removeEventListener('company-switched', handleCompanySwitched as EventListener);
            window.removeEventListener('storage', handleStorageOrAuth);
            window.removeEventListener('auth-change', handleStorageOrAuth);
        };
    }, []);

    // When company changes, reset selections and fetch new company's data
    useEffect(() => {
        if (selectedCompanyId) {
            fetchEmployees(selectedCompanyId);
            fetchDepartments(selectedCompanyId);

            const targetComp = companies.find(c => String(c.pr_company_id) === selectedCompanyId);
            if (targetComp && targetComp.pr_full_day_hours) {
                setFullDayHours(parseFloat(String(targetComp.pr_full_day_hours)));
            }

            const fetchShifts = async () => {
                try {
                    const res = await authenticatedFetch(`/api/shift?active=1`);
                    const data = await res.json();
                    if (data.success) {
                        setAvailableShifts(data.data.filter((s: any) => String(s.pr_company_id) === selectedCompanyId));
                    }
                } catch (err) {
                    console.error('Failed to fetch shifts:', err);
                }
            };
            fetchShifts();
        }

        setSelectedDepartmentId('');
        setSelectedSubdepartmentId('');
        setSelectedDesignationId('');
        setSelectedEmployeeId('');
        setSearchTerm('');
        setEntries([]);
        setSubdepartments([]);
        setDesignations([]);
        setShiftTiming({ start: null, end: null });
        setHasAssignedShift(false);
    }, [selectedCompanyId, companies]);

    // Fetch subdepartments and designations when department changes (WITHOUT resetting employee selection)
    useEffect(() => {
        if (selectedDepartmentId) {
            fetchSubdepartments(selectedDepartmentId);
            fetchDesignations(selectedDepartmentId);
        } else {
            setSubdepartments([]);
            setDesignations([]);
        }
    }, [selectedDepartmentId, selectedCompanyId]);

    const handleDepartmentChange = (deptId: string) => {
        setSelectedDepartmentId(deptId);
        setSelectedSubdepartmentId('');
        setSelectedDesignationId('');
        setSelectedEmployeeId('');
        setSearchTerm('');
        setEntries([]);
        setShiftTiming({ start: null, end: null });
        setHasAssignedShift(false);
    };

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

    const fetchCompanies = async () => {
        try {
            const res = await authenticatedFetch('/api/company');
            const data = await res.json();
            if (res.ok && data.data) {
                const list = Array.isArray(data.data) ? data.data : [];
                setCompanies(list);
                if (list.length > 0) {
                    const resolved = resolveActiveCompany(list);
                    if (resolved) {
                        setSelectedCompanyId(String(resolved.pr_company_id));
                        if (resolved.pr_full_day_hours) {
                            setFullDayHours(parseFloat(String(resolved.pr_full_day_hours)));
                        }
                    } else if (!selectedCompanyId) {
                        const firstComp = list[0];
                        setSelectedCompanyId(String(firstComp.pr_company_id));
                        if (firstComp.pr_full_day_hours) {
                            setFullDayHours(parseFloat(String(firstComp.pr_full_day_hours)) );
                        }
                    }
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
            const companyParam = selectedCompanyId ? `&company_id=${selectedCompanyId}` : '';
            const res = await authenticatedFetch(`/api/designation?department_id=${departmentId}${companyParam}`);
            const data = await res.json();
            if (res.ok && data.success) {
                setDesignations(data.data || []);
            }
        } catch (err) {
            console.error('Failed to fetch designations:', err);
        }
    };

    const fetchEmployees = async (companyId: string) => {
        try {
            const res = await authenticatedFetch(`/api/employee?company_id=${companyId}`);
            const data = await res.json();
            if (res.ok && data.success) {
                setEmployees(Array.isArray(data.data) ? data.data : []);
            }
        } catch (err) {
            console.error('Failed to fetch employees:', err);
        }
    };

    const filteredEmployees = useMemo(() => {
        return employees.filter((emp) => {
            const matchesSearch = matchesEmployeeFilter(emp, searchTerm);
            const matchesDepartment = !selectedDepartmentId || String(emp.effective_department_id || emp.pr_department_id) === String(selectedDepartmentId);
            const matchesSubdepartment = !selectedSubdepartmentId || String(emp.pr_subcategory_id) === String(selectedSubdepartmentId);
            const matchesDesignation = !selectedDesignationId || String(emp.pr_designation_id) === String(selectedDesignationId);

            return matchesSearch && matchesDepartment && matchesSubdepartment && matchesDesignation;
        }).sort((a, b) => getEmployeeDisplayName(a).localeCompare(getEmployeeDisplayName(b)));
    }, [employees, searchTerm, selectedDepartmentId, selectedSubdepartmentId, selectedDesignationId]);

    const handleEmployeeSelect = async (employeeId: string) => {
        const emp = employees.find(e =>
            String(e.id || e.pr_employee_id) === String(employeeId) ||
            String(e.pr_employee_id) === String(employeeId)
        );

        if (!emp) {
            setSelectedEmployeeId('');
            setSearchTerm('');
            setSelectedDepartmentId('');
            setSelectedSubdepartmentId('');
            setSelectedDesignationId('');
            setIsDropdownOpen(false);
            setEntries([]);
            setShiftTiming({ start: null, end: null });
            setHasAssignedShift(false);
            return;
        }

        if ((emp as any).pr_ot_applicable !== 'YES') {
            await showAlert('OT is not given for this employee', 'info', 'OT Notice');
            setSelectedEmployeeId('');
            setSearchTerm('');
            setSelectedDepartmentId('');
            setSelectedSubdepartmentId('');
            setSelectedDesignationId('');
            setIsDropdownOpen(false);
            setEntries([]);
            setShiftTiming({ start: null, end: null });
            setHasAssignedShift(false);
            return;
        }

        const chosenEmpId = String(emp.id || emp.pr_employee_id);
        setSelectedEmployeeId(chosenEmpId);
        const fullName = getEmployeeDisplayName(emp);
        const empCode = emp.pr_employee_id || emp.pr_employee_code || '';
        setSearchTerm(`${fullName}${empCode ? ` (Emp ID: ${empCode})` : ''}`);
        setIsDropdownOpen(false);
        setEntries([]);
        setShiftTiming({ start: null, end: null });
        setHasAssignedShift(false);

        const depId = emp.effective_department_id || emp.pr_department_id;
        const subId = emp.pr_subcategory_id ? String(emp.pr_subcategory_id) : '';
        const desigId = emp.pr_designation_id ? String(emp.pr_designation_id) : '';

        if (depId) {
            const depIdStr = String(depId);
            setSelectedDepartmentId(depIdStr);

            // Fetch subdepartments and designations for this department so options are populated in the selects
            const subPromise = authenticatedFetch(`/api/department-subcategory?departmentId=${depIdStr}`)
                .then(r => r.json())
                .then(res => {
                    if (res.success && Array.isArray(res.data)) {
                        setSubdepartments(res.data);
                    }
                })
                .catch(err => console.error('Failed to fetch subdepartments:', err));

            const companyParam = selectedCompanyId ? `&company_id=${selectedCompanyId}` : '';
            const desigPromise = authenticatedFetch(`/api/designation?department_id=${depIdStr}${companyParam}`)
                .then(r => r.json())
                .then(res => {
                    if (res.success && Array.isArray(res.data)) {
                        setDesignations(res.data);
                    }
                })
                .catch(err => console.error('Failed to fetch designations:', err));

            await Promise.allSettled([subPromise, desigPromise]);

            // Ensure department option exists
            if (emp.pr_department_name) {
                setDepartments(prev => {
                    if (!prev.some(d => String(d.pr_department_id) === depIdStr)) {
                        return [...prev, { pr_department_id: depId, pr_department_name: emp.pr_department_name }];
                    }
                    return prev;
                });
            }

            // Ensure subdepartment option exists
            if (subId && emp.pr_subcategory_name) {
                setSubdepartments(prev => {
                    if (!prev.some(s => String(s.pr_subcategory_id) === subId)) {
                        return [...prev, { pr_subcategory_id: emp.pr_subcategory_id, pr_subcategory_name: emp.pr_subcategory_name, pr_department_id: depId }];
                    }
                    return prev;
                });
            }

            // Ensure designation option exists
            if (desigId && emp.pr_designation_name) {
                setDesignations(prev => {
                    if (!prev.some(d => String(d.pr_designation_id) === desigId)) {
                        return [...prev, { pr_designation_id: emp.pr_designation_id, pr_designation_name: emp.pr_designation_name, pr_department_id: depId }];
                    }
                    return prev;
                });
            }

            setSelectedSubdepartmentId(subId);
            setSelectedDesignationId(desigId);
        } else {
            setSelectedDepartmentId('');
            setSelectedSubdepartmentId('');
            setSelectedDesignationId('');
            setSubdepartments([]);
            setDesignations([]);
        }

        // Fetch shift details
        if (chosenEmpId && selectedCompanyId) {
            const fetchShift = async () => {
                try {
                    const today = new Date().toISOString().split('T')[0];
                    const res = await authenticatedFetch(`/api/attendance_manual_entry?company_id=${selectedCompanyId}&employeeId=${chosenEmpId}&date=${today}`);
                    const data = await res.json();
                    if (data.success && data.data && data.data.length > 0 && data.data[0].shiftStart) {
                        setShiftTiming({
                            start: data.data[0].shiftStart,
                            end: data.data[0].shiftEnd
                        });
                        setHasAssignedShift(true);
                    } else {
                        setHasAssignedShift(false);
                    }
                } catch (err) {
                    console.error('Error fetching shift:', err);
                    setHasAssignedShift(false);
                }
            };
            fetchShift();
        }
    };

    const fetchHistory = useCallback(async () => {
        if (!selectedCompanyId) return;

        try {
            setLoadingHistory(true);
            const params = new URLSearchParams();
            params.append('companyId', selectedCompanyId);
            if (selectedEmployeeId) params.append('employeeId', selectedEmployeeId);
            if (selectedDepartmentId) params.append('departmentId', selectedDepartmentId);
            if (selectedSubdepartmentId) params.append('subdepartmentId', selectedSubdepartmentId);
            if (historyStatus) params.append('status', historyStatus);
            params.append('startDate', fromDate);
            params.append('endDate', toDate);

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
    }, [selectedCompanyId, selectedEmployeeId, historyStatus, fromDate, toDate, selectedDepartmentId, selectedSubdepartmentId]);

    const processedHistory = useMemo(() => {
        let base = employees.filter(emp => {
            const matchesDept = !selectedDepartmentId || String(emp.effective_department_id || emp.pr_department_id) === String(selectedDepartmentId);
            const matchesSubdept = !selectedSubdepartmentId || String(emp.pr_subcategory_id) === String(selectedSubdepartmentId);

            if (selectedEmployeeId) {
                return matchesDept && matchesSubdept && String(emp.id) === selectedEmployeeId;
            }

            const matchesSearch = matchesEmployeeFilter(emp, searchTerm);
            return matchesDept && matchesSubdept && matchesSearch;
        });

        return base.map(emp => {
            const records = historyAttendance.filter(a => String(a.pr_employee_id) === String(emp.pr_employee_id));

            const hdCount = records.filter(r => r.status === 'HALF_DAY').length;
            const pCount = records.filter(r => r.status === 'PRESENT').length;
            const aCount = records.filter(r => (r.status === 'ABSENT' || !r.status)).length;
            const totalDays = eachDayOfInterval({
                start: parseYMD(fromDate),
                end: parseYMD(toDate)
            }).length;

            const weekOffKeywords = ['W', 'WEEK_OFF', 'WEEKLY OFF', 'WEEK OFF', 'SATURDAY', 'SUNDAY', 'WEEKEND', 'FESTIVAL', 'GENERAL', 'EMERGENCY', 'COMPOFF'];
            const wCount = records.filter(r => {
                const statusVal = (r.status || '').toUpperCase();
                const detail = (r.attendanceDetail || '').toLowerCase();
                return weekOffKeywords.includes(statusVal) || detail.includes('allocated off');
            }).length;

            const oCount = records.filter(r => {
                const statusVal = (r.status || '').toUpperCase();
                const detail = (r.attendanceDetail || '').toLowerCase();
                const isWeekOff = weekOffKeywords.includes(statusVal) || detail.includes('allocated off');
                return statusVal && !['PRESENT', 'ABSENT', 'HALF_DAY', 'NOT_MARKED', 'P', 'A', 'HD'].includes(statusVal) && !isWeekOff;
            }).length;

            const notMarked = totalDays - (pCount + aCount + hdCount + wCount + oCount);
            const finalAbsentCount = aCount + notMarked;
            const totalHours = records.reduce((sum, r) => sum + (parseFloat(r.workHours) || 0), 0);

            return {
                ...emp,
                totalDays,
                p: pCount,
                a: finalAbsentCount,
                hd: hdCount,
                w: wCount,
                o: oCount,
                hours: totalHours.toFixed(1),
                records
            };
        }).sort((a: any, b: any) => {
            const nameA = getEmployeeDisplayName(a).toLowerCase();
            const nameB = getEmployeeDisplayName(b).toLowerCase();
            return nameA.localeCompare(nameB);
        });
    }, [employees, historyAttendance, selectedDepartmentId, searchTerm, fromDate, toDate, selectedEmployeeId, selectedSubdepartmentId]);

    const generateRows = async () => {
        if (!selectedEmployeeId) {
            showAlert('Please select an employee first.', 'error');
            return;
        }
        if (!fromDate || !toDate) {
            showAlert('Please select a valid date range.', 'error');
            return;
        }
        if (new Date(fromDate) > new Date(toDate)) {
            showAlert('From Date cannot be later than To Date.', 'error');
            return;
        }

        const dates = [];
        let curr = new Date(fromDate);
        const last = new Date(toDate);
        while (curr <= last) {
            dates.push(curr.toISOString().split('T')[0]);
            curr.setDate(curr.getDate() + 1);
        }

        try {
            const empParam = selectedEmployeeObj?.pr_employee_id || selectedEmployeeId;
            const res = await authenticatedFetch(`/api/attendance?companyId=${selectedCompanyId}&employeeId=${empParam}&startDate=${fromDate}&endDate=${toDate}`);
            const data = await res.json();
            const existingRecords = (data.success && Array.isArray(data.data)) ? data.data : [];

            const newEntries: OTEntryRow[] = dates.map(d => {
                const existing = existingRecords.find((r: any) => r.date === d);
                let inTimeStr = '';
                let outTimeStr = '';

                if (existing) {
                    if (existing.checkIn) {
                        const parts = existing.checkIn.split(':');
                        if (parts.length >= 2) inTimeStr = `${parts[0]}:${parts[1]}`;
                    }
                    if (existing.checkOut) {
                        const parts = existing.checkOut.split(':');
                        if (parts.length >= 2) outTimeStr = `${parts[0]}:${parts[1]}`;
                    }
                }

                return {
                    date: d,
                    inTime: inTimeStr,
                    outTime: outTimeStr,
                    otHours: existing?.otHours ? String(existing.otHours) : '',
                    selected: true
                };
            });

            setEntries(newEntries);
        } catch (err) {
            console.error('Error fetching existing attendance:', err);
            const newEntries: OTEntryRow[] = dates.map(d => ({
                date: d,
                inTime: '',
                outTime: '',
                otHours: '',
                selected: true
            }));
            setEntries(newEntries);
        }
    };

    const handleSelectAll = (checked: boolean) => {
        setEntries(prev => prev.map(e => ({ ...e, selected: checked })));
    };

    const handleToggleRowSelect = (index: number, checked: boolean) => {
        setEntries(prev => {
            const copy = [...prev];
            copy[index] = { ...copy[index], selected: checked };
            return copy;
        });
    };

    const handleApplyToChecked = () => {
        const checkedRows = entries.filter(e => e.selected);
        if (checkedRows.length === 0) {
            showAlert('Please check at least one row to apply values.', 'error');
            return;
        }
        if (!bulkInTime && !bulkOutTime && !bulkOtHours) {
            showAlert('Please enter at least Check In, Check Out, or OT Hours in the bulk bar above.', 'error');
            return;
        }

        setEntries(prev => prev.map(entry => {
            if (!entry.selected) return entry;
            const newInTime = bulkInTime !== '' ? bulkInTime : entry.inTime;
            const newOutTime = bulkOutTime !== '' ? bulkOutTime : entry.outTime;
            let newOtHours = entry.otHours;

            if (otCalcMode === 'included') {
                newOtHours = calculateOtFromTimes(newInTime, newOutTime, fullDayHours);
            } else if (bulkOtHours !== '') {
                newOtHours = bulkOtHours;
            }

            return {
                ...entry,
                inTime: newInTime,
                outTime: newOutTime,
                otHours: newOtHours
            };
        }));

        showAlert(`Applied values to ${checkedRows.length} checked row(s).`, 'success');
    };

    const handleEntryChange = (index: number, field: keyof OTEntryRow, value: any) => {
        const newEntries = [...entries];
        const updatedRow = { ...newEntries[index], [field]: value };

        if (otCalcMode === 'included' && (field === 'inTime' || field === 'outTime')) {
            updatedRow.otHours = calculateOtFromTimes(updatedRow.inTime, updatedRow.outTime, fullDayHours );
        }

        newEntries[index] = updatedRow;
        setEntries(newEntries);
    };

    const formatTimeTo12Hour = (time24h: string): { time12h: string, ampm: string } => {
        if (!time24h) return { time12h: '', ampm: 'AM' };
        const parts = time24h.split(":");
        let hours = parseInt(parts[0], 10);
        const minutes = parts[1] || "00";
        if (isNaN(hours)) return { time12h: '', ampm: 'AM' };

        const ampm = hours >= 12 ? "PM" : "AM";
        hours = hours % 12;
        hours = hours ? hours : 12;
        const strHours = hours < 10 ? `0${hours}` : hours.toString();
        const strMinutes = minutes.padStart(2, "0").slice(0, 2);
        return { time12h: `${strHours}:${strMinutes}`, ampm };
    };

    const handleBulkSave = async () => {
        if ((selectedEmployeeObj as any)?.pr_ot_applicable !== 'YES') {
            await showAlert('OT is not given for this employee', 'info', 'OT Notice');
            return;
        }

        const validEntries = entries.filter(e => e.inTime || e.outTime || e.otHours);
        if (validEntries.length === 0) {
            showAlert('No valid entries to save. Please enter time or OT hours.', 'error');
            return;
        }

        setSaving(true);
        let successCount = 0;
        let failCount = 0;

        for (const entry of validEntries) {
            try {
                const rawOt = otCalcMode === 'included'
                    ? calculateOtFromTimes(entry.inTime, entry.outTime, fullDayHours)
                    : entry.otHours;
                let numOt = parseFloat(rawOt) || 0;
                // If user entered minutes (e.g. 15 for 15 mins), convert to hours (0.25h)
                if (numOt > 12 && numOt <= 720) {
                    numOt = numOt / 60;
                }
                const effectiveOtHours = numOt > 0 ? (Math.round(numOt * 100) / 100).toFixed(2) : undefined;

                const empIdNum = selectedEmployeeObj?.pr_employee_id
                    ? Number(selectedEmployeeObj.pr_employee_id)
                    : parseInt(selectedEmployeeId);

                const payload: any = {
                    pr_employee_id: empIdNum,
                    pr_company_id: parseInt(selectedCompanyId),
                    attendance_date: entry.date,
                    full_day_hours: fullDayHours,
                    notes: 'Manual OT Entry',
                    manual_ot_hours: effectiveOtHours || undefined
                };

                // Add sessions if times exist
                if (entry.inTime || entry.outTime) {
                    payload.sessions = [{
                        check_in_time: entry.inTime ? `${entry.inTime}:00` : null,
                        check_out_time: entry.outTime ? `${entry.outTime}:00` : null
                    }];
                    payload.check_in_time = payload.sessions[0].check_in_time;
                    payload.check_out_time = payload.sessions[0].check_out_time;
                }

                const res = await authenticatedFetch('/api/attendance_manual_entry', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });

                if (res.ok) {
                    successCount++;
                } else {
                    failCount++;
                }
            } catch (err) {
                console.error('Error saving entry:', err);
                failCount++;
            }
        }

        setSaving(false);
        if (failCount === 0) {
            showAlert(`Successfully saved ${successCount} entries!`, 'success');
            setEntries([]); // Clear after save
        } else {
            showAlert(`Saved ${successCount} entries, but ${failCount} failed.`, 'error');
        }
    };

    const activeCompName = useMemo(() => {
        return companies.find(c => String(c.pr_company_id) === String(selectedCompanyId))?.pr_company_name || '';
    }, [companies, selectedCompanyId]);

    const totalCalculatedOt = useMemo(() => {
        const rawEntries = entries.map(entry => {
            return otCalcMode === 'included'
                ? calculateOtFromTimes(entry.inTime, entry.outTime, fullDayHours)
                : entry.otHours;
        });
        return calculateOT(rawEntries, 0);
    }, [entries, otCalcMode, fullDayHours, calculateOtFromTimes]);

    const totalCalculatedOtHours = totalCalculatedOt.display;

    const getRowDayInfo = (dateStr: string) => {
        try {
            const d = new Date(dateStr);
            const day = d.getDay();
            const isSunday = day === 0;
            const isSaturday = day === 6;
            const dayName = d.toLocaleDateString('en-US', { weekday: 'short' });
            const formattedDate = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
            return { isSunday, isSaturday, isWeekend: isSunday || isSaturday, dayName, formattedDate };
        } catch {
            return { isSunday: false, isSaturday: false, isWeekend: false, dayName: '', formattedDate: dateStr };
        }
    };

    if (!hasPermission('OVERTIME_HOURS', 'view') && !hasPermission('ATTENDANCE', 'view')) {
        return (
            <div className="flex items-center justify-center h-full bg-slate-50">
                <div className="text-center p-8 bg-white rounded-xl shadow-sm border border-gray-100 max-w-md">
                    <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
                        <svg className="w-8 h-8 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>
                    </div>
                    <h2 className="text-xl font-bold text-gray-800 mb-2">Access Denied</h2>
                    <p className="text-gray-600 mb-6">You do not have permission to view or manage attendance.</p>
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-full bg-slate-50/60 p-4 md:p-6 lg:p-8 flex flex-col">
            <AttendanceHeader activeTab="ot" />

            <div className="w-full flex-1 flex flex-col space-y-6">
                {/* 1. Filter & Employee Selection Card */}
                <div className="bg-white rounded-2xl border border-gray-200/90 shadow-sm p-5 md:p-6">
                    {/* Header */}
                    <div className="flex flex-wrap items-center justify-between gap-3 pb-4 mb-4 border-b border-gray-100">
                        <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center font-bold shadow-xs">
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                                </svg>
                            </div>
                            <div>
                                <h2 className="text-base font-bold text-gray-900">Select Employee & Period</h2>
                                <p className="text-xs text-gray-500 flex items-center gap-1.5 flex-wrap">
                                    <span>Filter and choose an employee to record overtime entries</span>
                                    {activeCompName && (
                                        <span className="font-semibold text-blue-700 bg-blue-50 px-2 py-0.5 rounded border border-blue-200/70 text-[11px]">
                                            {activeCompName}
                                        </span>
                                    )}
                                </p>
                            </div>
                        </div>

                        {selectedEmployeeId && (
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200/60">
                                    <span className="w-2 h-2 rounded-full bg-blue-600"></span>
                                    {selectedEmployeeName || 'Employee Selected'}
                                </span>
                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-gray-50 text-gray-700 border border-gray-200">
                                    <svg className="w-3.5 h-3.5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                                    Standard Day: {fullDayHours} hrs
                                </span>
                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-gray-50 text-gray-700 border border-gray-200">
                                    Shift: {shiftTiming.start && shiftTiming.end ? `${shiftTiming.start.substring(0, 5)} - ${shiftTiming.end.substring(0, 5)}` : 'No shift'}
                                </span>
                            </div>
                        )}
                    </div>

                    {/* Filter Inputs Grid */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3.5 items-end">
                        {/* Employee Search */}
                        <div className="sm:col-span-2 lg:col-span-4 employee-dropdown-container relative">
                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">
                                Employee <span className="text-red-500">*</span>
                            </label>
                            <div className="relative">
                                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-gray-400">
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                                    </svg>
                                </div>
                                <input
                                    type="text"
                                    placeholder="Search by employee name or code..."
                                    value={searchTerm}
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        setSearchTerm(val);
                                        setIsDropdownOpen(true);
                                        if (selectedEmployeeId || val === '') {
                                            setSelectedEmployeeId('');
                                            setSelectedDepartmentId('');
                                            setSelectedSubdepartmentId('');
                                            setSelectedDesignationId('');
                                            setEntries([]);
                                            setShiftTiming({ start: null, end: null });
                                            setHasAssignedShift(false);
                                        }
                                    }}
                                    onClick={() => {
                                        if (selectedCompanyId) {
                                            setIsDropdownOpen(true);
                                        }
                                    }}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Escape') setIsDropdownOpen(false);
                                        if (e.key === 'Enter') {
                                            e.preventDefault();
                                            if (filteredEmployees.length > 0) {
                                                void handleEmployeeSelect(String(filteredEmployees[0].id || filteredEmployees[0].pr_employee_id));
                                            }
                                        }
                                    }}
                                    className="w-full pl-9 pr-9 py-2 bg-white border border-gray-300 rounded-xl text-sm font-medium text-gray-800 placeholder-gray-400 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-all hover:border-gray-400 shadow-2xs"
                                />
                                {selectedEmployeeId || searchTerm ? (
                                    <button
                                        type="button"
                                        aria-label="Clear employee search"
                                        className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 z-10 cursor-pointer"
                                        onMouseDown={(e) => {
                                            e.preventDefault();
                                            setSearchTerm('');
                                            setSelectedEmployeeId('');
                                            setSelectedDepartmentId('');
                                            setSelectedSubdepartmentId('');
                                            setSelectedDesignationId('');
                                            setEntries([]);
                                            setShiftTiming({ start: null, end: null });
                                            setHasAssignedShift(false);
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
                                        className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 cursor-pointer disabled:cursor-not-allowed"
                                    >
                                        <svg className={`w-4 h-4 transition-transform ${isDropdownOpen ? 'rotate-180 text-blue-600' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                        </svg>
                                    </button>
                                )}
                            </div>
                            {isDropdownOpen && selectedCompanyId && filteredEmployees.length > 0 && (
                                <div className="absolute z-50 w-full mt-1 bg-white border border-gray-300 rounded-xl shadow-xl max-h-60 overflow-auto">
                                    <div className="p-1.5 space-y-0.5">
                                        {filteredEmployees.map((emp) => {
                                            const empKey = String(emp.id || emp.pr_employee_id);
                                            const isSelected = selectedEmployeeId === empKey || selectedEmployeeId === String(emp.pr_employee_id);
                                            return (
                                                <button
                                                    key={empKey}
                                                    type="button"
                                                    onClick={() => void handleEmployeeSelect(empKey)}
                                                    className={`w-full text-left px-3 py-2 rounded-lg hover:bg-blue-50/70 transition-colors ${isSelected ? 'bg-blue-50 text-blue-700 font-semibold' : 'text-gray-700'}`}
                                                >
                                                    <div className="flex items-center gap-2.5">
                                                        <div className="w-8 h-8 bg-blue-100 rounded-full flex items-center justify-center flex-shrink-0 text-blue-700 font-bold text-xs">
                                                            {emp.pr_first_name?.[0] || 'E'}
                                                        </div>
                                                        <div className="flex-1 min-w-0">
                                                            <p className="text-sm font-semibold truncate leading-tight">
                                                                {getEmployeeDisplayName(emp)}
                                                            </p>
                                                            <p className="text-[11px] text-gray-500 truncate">
                                                                ID: {emp.pr_employee_id || emp.id || emp.pr_employee_code || '-'}
                                                            </p>
                                                        </div>
                                                    </div>
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Department */}
                        <div className="lg:col-span-2">
                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">Department</label>
                            <select
                                value={selectedDepartmentId}
                                onChange={(e) => handleDepartmentChange(e.target.value)}
                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-xl text-sm font-medium text-gray-800 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-all hover:border-gray-400 shadow-2xs"
                            >
                                <option value="">All Departments</option>
                                {departments.map((dept) => (
                                    <option key={dept.pr_department_id} value={dept.pr_department_id}>
                                        {dept.pr_department_name}
                                    </option>
                                ))}
                            </select>
                        </div>

                        {/* Sub Department */}
                        <div className="lg:col-span-2">
                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">Sub Department</label>
                            <select
                                value={selectedSubdepartmentId}
                                onChange={(e) => {
                                    setSelectedSubdepartmentId(e.target.value);
                                    setSelectedEmployeeId('');
                                    setSearchTerm('');
                                    setEntries([]);
                                    setShiftTiming({ start: null, end: null });
                                    setHasAssignedShift(false);
                                }}
                                disabled={!selectedDepartmentId}
                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-xl text-sm font-medium text-gray-800 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-all hover:border-gray-400 shadow-2xs disabled:bg-gray-100 disabled:opacity-70"
                            >
                                <option value="">All Sub-Depts</option>
                                {subdepartments.map((sub) => (
                                    <option key={sub.pr_subcategory_id} value={sub.pr_subcategory_id}>
                                        {sub.pr_subcategory_name}
                                    </option>
                                ))}
                            </select>
                        </div>

                        {/* Designation */}
                        <div className="lg:col-span-2">
                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">Designation</label>
                            <select
                                value={selectedDesignationId}
                                onChange={(e) => {
                                    setSelectedDesignationId(e.target.value);
                                    setSelectedEmployeeId('');
                                    setSearchTerm('');
                                    setEntries([]);
                                    setShiftTiming({ start: null, end: null });
                                    setHasAssignedShift(false);
                                }}
                                disabled={!selectedDepartmentId}
                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-xl text-sm font-medium text-gray-800 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-all hover:border-gray-400 shadow-2xs disabled:bg-gray-100 disabled:opacity-70"
                            >
                                <option value="">All Designations</option>
                                {designations.map((desig) => (
                                    <option key={desig.pr_designation_id} value={desig.pr_designation_id}>
                                        {desig.pr_designation_name}
                                    </option>
                                ))}
                            </select>
                        </div>

                        {/* Month Navigator */}
                        <div className="lg:col-span-2">
                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">Period</label>
                            <div className="flex items-center bg-white border border-gray-300 rounded-xl shadow-2xs h-[38px] overflow-hidden focus-within:ring-2 focus-within:ring-blue-500 focus-within:border-blue-500 transition-all hover:border-gray-400">
                                <button onClick={handlePrevMonth} title="Previous Month" className="px-2.5 h-full flex items-center justify-center text-gray-500 hover:bg-gray-100 hover:text-blue-600 transition-colors border-r border-gray-200">
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M15 19l-7-7 7-7" /></svg>
                                </button>
                                <div className="flex-1 flex items-center justify-center gap-1.5 px-2 text-center">
                                    <span className="font-bold text-xs text-gray-800 truncate">
                                        {format(selectedMonthDate, 'MMM yyyy')}
                                    </span>
                                </div>
                                <button onClick={handleNextMonth} title="Next Month" className="px-2.5 h-full flex items-center justify-center text-gray-500 hover:bg-gray-100 hover:text-blue-600 transition-colors border-l border-gray-200">
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M9 5l7 7-7 7" /></svg>
                                </button>
                            </div>
                        </div>
                    </div>

                    {/* Bottom Action Row */}
                    <div className="flex flex-wrap items-center justify-between gap-3 mt-4 pt-3.5 border-t border-gray-100">
                        <div className="flex items-center gap-2 text-xs text-gray-500">
                            <svg className="w-4 h-4 text-blue-500 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                            </svg>
                            {selectedEmployeeId ? (
                                <span>Ready to generate overtime entries for <strong className="text-gray-800">{selectedEmployeeName}</strong></span>
                            ) : (
                                <span>Please search and select an employee above to generate daily overtime rows</span>
                            )}
                        </div>

                        <button
                            onClick={generateRows}
                            disabled={!selectedEmployeeId}
                            className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-200 disabled:text-gray-400 text-white rounded-xl text-sm font-bold shadow-xs hover:shadow transition-all flex items-center gap-2 cursor-pointer disabled:cursor-not-allowed active:scale-[0.98]"
                        >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M4 6h16M4 12h16m-7 6h7" />
                            </svg>
                            Generate Rows
                        </button>
                    </div>
                </div>

                {/* 2. Overtime Sheet Table Section OR Empty State */}
                {activeManualTab === 'entry' && (
                    <>
                        {entries.length > 0 ? (
                            <div className="bg-white rounded-2xl border border-gray-200/90 shadow-sm p-5 md:p-6">
                                {/* Card Header with Summary and Save */}
                                <div className="flex flex-wrap items-center justify-between gap-4 pb-4 mb-4 border-b border-gray-100">
                                    <div className="flex items-center gap-3">
                                        <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center font-bold shadow-xs">
                                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
                                            </svg>
                                        </div>
                                        <div>
                                            <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
                                                Daily Overtime Sheet
                                                <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700">
                                                    {format(selectedMonthDate, 'MMMM yyyy')}
                                                </span>
                                            </h3>
                                            <div className="flex flex-wrap items-center gap-2 mt-1">
                                                <span className="text-xs text-gray-500 font-medium">
                                                    Total Days: <strong className="text-gray-800">{entries.length}</strong>
                                                </span>
                                                <span className="text-gray-300">•</span>
                                                <span className="text-xs text-blue-600 font-medium">
                                                    Selected: <strong>{entries.filter(e => e.selected).length}</strong>
                                                </span>
                                                <span className="text-gray-300">•</span>
                                                <span className="text-xs text-emerald-700 font-bold bg-emerald-50 px-2.5 py-0.5 rounded-md border border-emerald-200/60">
                                                    Total OT: {totalCalculatedOtHours} hrs
                                                </span>
                                            </div>
                                        </div>
                                    </div>

                                    {(hasPermission('OVERTIME_HOURS', 'create') || hasPermission('OVERTIME_HOURS', 'edit') || hasPermission('ATTENDANCE', 'create') || hasPermission('ATTENDANCE', 'edit')) && (
                                        <button
                                            onClick={handleBulkSave}
                                            disabled={saving}
                                            className="px-6 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold shadow-sm hover:shadow transition-all disabled:opacity-50 flex items-center gap-2 text-sm cursor-pointer active:scale-[0.98]"
                                        >
                                            {saving ? (
                                                <>
                                                    <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
                                                    <span>Saving...</span>
                                                </>
                                            ) : (
                                                <>
                                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M5 13l4 4L19 7" /></svg>
                                                    <span>Save All Entries</span>
                                                </>
                                            )}
                                        </button>
                                    )}
                                </div>

                                {/* Quick Bulk Action Bar */}
                                <div className="bg-gradient-to-r from-blue-50/70 via-indigo-50/40 to-slate-50 border border-blue-200/60 rounded-xl p-3.5 mb-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                                    <div className="flex flex-wrap items-center gap-3">
                                        <span className="text-xs font-bold text-blue-900 uppercase tracking-wider flex items-center gap-1.5">
                                            <svg className="w-4 h-4 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
                                            Apply to Checked:
                                        </span>

                                        {/* OT Mode Selection Toggle */}
                                        <div className="flex items-center bg-white p-0.5 rounded-lg border border-blue-200 shadow-2xs">
                                            <button
                                                type="button"
                                                onClick={() => setOtCalcMode('separate')}
                                                className={`px-3 py-1 rounded-md text-xs font-bold transition-all cursor-pointer ${otCalcMode === 'separate' ? 'bg-blue-600 text-white shadow-2xs' : 'text-gray-600 hover:bg-gray-100'}`}
                                                title="OT Hours is entered as a separate independent field"
                                            >
                                                Separate OT
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setOtCalcMode('included')}
                                                className={`px-3 py-1 rounded-md text-xs font-bold transition-all cursor-pointer ${otCalcMode === 'included' ? 'bg-blue-600 text-white shadow-2xs' : 'text-gray-600 hover:bg-gray-100'}`}
                                                title="OT is included in Check Out timestamp (Auto-calculated)"
                                            >
                                                OT in Punch Times
                                            </button>
                                        </div>

                                        <div className="flex items-center gap-2">
                                            <div>
                                                <input
                                                    type="time"
                                                    aria-label="Bulk Check In"
                                                    value={bulkInTime}
                                                    onChange={(e) => {
                                                        const inT = e.target.value;
                                                        setBulkInTime(inT);
                                                        if (otCalcMode === 'included' && inT && bulkOutTime) {
                                                            setBulkOtHours(calculateOtFromTimes(inT, bulkOutTime, fullDayHours));
                                                        }
                                                    }}
                                                    className="h-8 px-2.5 bg-white border border-blue-200 rounded-lg text-xs font-medium text-gray-800 outline-none focus:ring-2 focus:ring-blue-500 shadow-2xs"
                                                />
                                            </div>
                                            <span className="text-xs text-gray-400">to</span>
                                            <div>
                                                <input
                                                    type="time"
                                                    aria-label="Bulk Check Out"
                                                    value={bulkOutTime}
                                                    onChange={(e) => {
                                                        const outT = e.target.value;
                                                        setBulkOutTime(outT);
                                                        if (otCalcMode === 'included' && bulkInTime && outT) {
                                                            setBulkOtHours(calculateOtFromTimes(bulkInTime, outT, fullDayHours));
                                                        }
                                                    }}
                                                    className="h-8 px-2.5 bg-white border border-blue-200 rounded-lg text-xs font-medium text-gray-800 outline-none focus:ring-2 focus:ring-blue-500 shadow-2xs"
                                                />
                                            </div>
                                        </div>

                                        <div className="flex items-center gap-1.5">
                                            <input
                                                type="number"
                                                step="0.25"
                                                min="0"
                                                placeholder="OT Hrs"
                                                value={bulkOtHours}
                                                onChange={(e) => setBulkOtHours(e.target.value)}
                                                readOnly={otCalcMode === 'included'}
                                                className={`h-8 w-20 px-2.5 border border-blue-200 rounded-lg text-xs font-bold outline-none focus:ring-2 focus:ring-blue-500 shadow-2xs ${otCalcMode === 'included' ? 'bg-blue-100/60 text-blue-900 cursor-not-allowed' : 'bg-white text-gray-800'}`}
                                            />
                                            <span className="text-xs text-gray-500">hrs</span>
                                        </div>
                                    </div>

                                    <button
                                        type="button"
                                        onClick={handleApplyToChecked}
                                        className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold shadow-xs hover:shadow transition-all flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap active:scale-[0.98]"
                                    >
                                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" /></svg>
                                        Apply to Selected ({entries.filter(e => e.selected).length})
                                    </button>
                                </div>

                                {/* Table View */}
                                <div className="overflow-x-auto rounded-xl border border-gray-200 shadow-2xs">
                                    <table className="w-full text-sm text-left">
                                        <thead className="bg-slate-50/90 text-slate-700 font-bold uppercase text-xs border-b border-gray-200">
                                            <tr>
                                                <th className="px-4 py-3.5 w-12 text-center">
                                                    <input
                                                        type="checkbox"
                                                        checked={entries.length > 0 && entries.every(e => e.selected)}
                                                        onChange={(e) => handleSelectAll(e.target.checked)}
                                                        className="w-4 h-4 text-blue-600 rounded border-gray-300 focus:ring-blue-500 cursor-pointer"
                                                        title="Select/Deselect All Rows"
                                                    />
                                                </th>
                                                <th className="px-5 py-3.5 text-left">Date & Day</th>
                                                <th className="px-5 py-3.5 text-left">Check In</th>
                                                <th className="px-5 py-3.5 text-left">Check Out</th>
                                                <th className="px-5 py-3.5 text-left">OT Hours</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-gray-100 bg-white">
                                            {entries.map((entry, index) => {
                                                const dayInfo = getRowDayInfo(entry.date);
                                                return (
                                                    <tr
                                                        key={entry.date}
                                                        className={`hover:bg-blue-50/40 transition-colors ${entry.selected ? 'bg-blue-50/30' : ''}`}
                                                    >
                                                        <td className="px-4 py-3.5 text-center">
                                                            <input
                                                                type="checkbox"
                                                                checked={!!entry.selected}
                                                                onChange={(e) => handleToggleRowSelect(index, e.target.checked)}
                                                                className="w-4 h-4 text-blue-600 rounded border-gray-300 focus:ring-blue-500 cursor-pointer"
                                                            />
                                                        </td>
                                                        <td className="px-5 py-3.5">
                                                            <div className="flex items-center gap-2.5">
                                                                <span className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                                                                    dayInfo.isSunday ? 'bg-red-50 text-red-700 border border-red-200' :
                                                                    dayInfo.isSaturday ? 'bg-amber-50 text-amber-700 border border-amber-200' :
                                                                    'bg-slate-100 text-slate-700'
                                                                }`}>
                                                                    {dayInfo.dayName}
                                                                </span>
                                                                <span className="font-semibold text-gray-800 text-sm">
                                                                    {dayInfo.formattedDate}
                                                                </span>
                                                            </div>
                                                        </td>
                                                        <td className="px-5 py-3.5">
                                                            <input
                                                                type="time"
                                                                value={entry.inTime}
                                                                onChange={(e) => handleEntryChange(index, 'inTime', e.target.value)}
                                                                className="h-9 px-3 bg-white border border-gray-300 rounded-lg text-sm text-gray-800 font-medium focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none transition-all hover:border-gray-400"
                                                            />
                                                        </td>
                                                        <td className="px-5 py-3.5">
                                                            <input
                                                                type="time"
                                                                value={entry.outTime}
                                                                onChange={(e) => handleEntryChange(index, 'outTime', e.target.value)}
                                                                className="h-9 px-3 bg-white border border-gray-300 rounded-lg text-sm text-gray-800 font-medium focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none transition-all hover:border-gray-400"
                                                            />
                                                        </td>
                                                        <td className="px-5 py-3.5">
                                                            {(() => {
                                                                const rowOt = otCalcMode === 'included'
                                                                    ? calculateOtFromTimes(entry.inTime, entry.outTime, fullDayHours )
                                                                    : entry.otHours;
                                                                return (
                                                                    <div className="flex items-center gap-1.5">
                                                                        <input
                                                                            type="number"
                                                                            step="0.25"
                                                                            min="0"
                                                                            placeholder="0.0"
                                                                            value={rowOt}
                                                                            onChange={(e) => handleEntryChange(index, 'otHours', e.target.value)}
                                                                            readOnly={otCalcMode === 'included'}
                                                                            className={`h-9 w-28 px-3 border rounded-lg text-sm font-bold outline-none transition-all ${
                                                                                otCalcMode === 'included'
                                                                                    ? 'bg-blue-50/70 border-blue-200 text-blue-900 cursor-not-allowed'
                                                                                    : 'bg-white border-gray-300 text-gray-800 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 hover:border-gray-400'
                                                                            }`}
                                                                        />
                                                                        <span className="text-xs text-gray-400 font-medium">hrs</span>
                                                                    </div>
                                                                );
                                                            })()}
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        ) : (
                            <div className="bg-white rounded-2xl border border-dashed border-gray-300 p-12 text-center shadow-2xs">
                                <div className="w-16 h-16 rounded-2xl bg-blue-50 text-blue-600 mx-auto mb-4 flex items-center justify-center">
                                    <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                                    </svg>
                                </div>
                                <h3 className="text-base font-bold text-gray-800 mb-1">No Overtime Entries Generated Yet</h3>
                                <p className="text-sm text-gray-500 max-w-md mx-auto mb-5">
                                    Select an employee and the desired period above, then click <strong>Generate Rows</strong> to load and enter daily overtime hours.
                                </p>
                            </div>
                        )}
                    </>
                )}

                    {activeManualTab === 'records' && (
                        <div className="mt-2">
                            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
                                <div>
                                    <h2 className="text-xl font-bold text-gray-900">Month-Wise Attendance</h2>
                                    <p className="text-gray-500 text-sm">Select filters to view history</p>
                                </div>
                                <div className="flex flex-wrap items-center gap-3">
                                    <div className="flex gap-2">
                                        <button
                                            onClick={fetchHistory}
                                            disabled={loadingHistory || !selectedCompanyId}
                                            className="px-4 py-2 bg-blue-600 text-white rounded-lg font-bold text-sm hover:bg-blue-700 transition-colors disabled:opacity-50"
                                        >
                                            {loadingHistory ? 'Wait...' : 'Apply Filters'}
                                        </button>
                                    </div>
                                </div>
                            </div>

                            <div className="bg-white border border-gray-300 rounded-lg overflow-hidden shadow-sm">
                                <div className="overflow-x-auto">
                                    <table className="w-full text-left border-collapse">
                                        <thead className="bg-[#f8f9fa] border-b border-gray-300 divide-x divide-gray-300">
                                            <tr>
                                                <th className="px-3 py-3 text-[11px] font-black text-gray-600 uppercase tracking-widest w-10 text-center border-r border-gray-300 bg-[#eef0f2]"></th>
                                                <th className="px-3 py-3 text-[11px] font-black text-gray-600 uppercase tracking-widest border-r border-gray-300 bg-[#eef0f2]">Employee</th>
                                                <th className="px-3 py-3 text-[11px] font-black text-gray-600 uppercase tracking-widest text-center border-r border-gray-300 bg-[#eef0f2]">Total Days</th>
                                                <th className="px-3 py-3 text-[11px] font-black text-green-700 uppercase tracking-widest text-center border-r border-gray-300 bg-[#eef0f2]">Present</th>
                                                <th className="px-3 py-3 text-[11px] font-black text-red-700 uppercase tracking-widest text-center border-r border-gray-300 bg-[#eef0f2]">Absent</th>
                                                <th className="px-3 py-3 text-[11px] font-black text-yellow-700 uppercase tracking-widest text-center border-r border-gray-300 bg-[#eef0f2]">Half Day</th>
                                                <th className="px-3 py-3 text-[11px] font-black text-gray-600 uppercase tracking-widest text-center border-r border-gray-300 bg-[#eef0f2]">Weekly Off</th>
                                                <th className="px-3 py-3 text-[11px] font-black text-purple-700 uppercase tracking-widest text-center border-r border-gray-300 bg-[#eef0f2]">Other</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-gray-300">
                                            {loadingHistory ? (
                                                <tr>
                                                    <td colSpan={8} className="px-6 py-12 text-center text-gray-500 font-medium italic">
                                                        <div className="flex flex-col items-center gap-3">
                                                            <div className="w-10 h-10 border-4 border-blue-100 border-t-blue-600 rounded-full animate-spin"></div>
                                                            Fetching attendance records...
                                                        </div>
                                                    </td>
                                                </tr>
                                            ) : processedHistory.length > 0 ? (
                                                processedHistory.map((row) => (
                                                    <React.Fragment key={row.id}>
                                                        <tr
                                                            className={`hover:bg-[#f8f9fa] transition-colors group cursor-pointer divide-x divide-gray-300 ${expandedEmployeeId === row.id ? 'bg-[#eef0f2]' : 'bg-white'}`}
                                                            onClick={() => setExpandedEmployeeId(expandedEmployeeId === row.id ? null : row.id)}
                                                        >
                                                            <td className="px-3 py-2 text-center align-middle">
                                                                {expandedEmployeeId === row.id ? (
                                                                    <svg className="w-4 h-4 text-blue-600 mx-auto" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" /></svg>
                                                                ) : (
                                                                    <svg className="w-4 h-4 text-gray-400 mx-auto group-hover:text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
                                                                )}
                                                            </td>
                                                            <td className="px-3 py-3 align-middle">
                                                                <div className="flex items-center gap-3">
                                                                    <div className="w-10 h-10 rounded-full bg-blue-50 flex items-center justify-center font-bold text-sm flex-shrink-0 text-blue-600 border border-blue-100">
                                                                        {row.pr_first_name?.charAt(0) || ''}{row.pr_last_name?.charAt(0) || ''}
                                                                    </div>
                                                                    <div className="flex flex-col">
                                                                        <span className="text-sm font-bold text-gray-900">{getEmployeeDisplayName(row)}</span>
                                                                        <span className="text-[10px] text-gray-500 font-mono">ID: {row.pr_employee_id}</span>
                                                                    </div>
                                                                </div>
                                                            </td>
                                                            <td className="px-3 py-3 text-center text-sm font-bold text-gray-700 align-middle">{row.totalDays}</td>
                                                            <td className="px-3 py-3 text-center text-sm font-bold text-green-700 align-middle">{row.p}</td>
                                                            <td className="px-3 py-3 text-center text-sm font-bold text-red-700 align-middle">{row.a}</td>
                                                            <td className="px-3 py-3 text-center text-sm font-bold text-yellow-700 align-middle">{row.hd}</td>
                                                            <td className="px-3 py-3 text-center text-sm font-bold text-gray-500 align-middle">{row.w}</td>
                                                            <td className="px-3 py-3 text-center text-sm font-bold text-purple-700 align-middle">{row.o}</td>
                                                        </tr>
                                                        {expandedEmployeeId === row.id && (
                                                            <tr>
                                                                <td colSpan={8} className="bg-gray-50/50 p-6 border-b border-gray-100">
                                                                    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden animate-slide-in">
                                                                        <div className="px-6 py-4 border-b border-gray-50 flex items-center justify-between">
                                                                            <h3 className="text-xs font-black text-gray-400 uppercase tracking-widest">Daily Breakdown - {format(parseYMD(fromDate), 'MMMM yyyy')}</h3>
                                                                            <div className="flex items-center gap-4">
                                                                                <LegendItem label="Present" color="bg-emerald-100" />
                                                                                <LegendItem label="On Duty" color="bg-purple-100" />
                                                                                <LegendItem label="Week-Off" color="bg-blue-100" />
                                                                                <LegendItem label="Absent" color="bg-red-100" />
                                                                                <LegendItem label="Leave" color="bg-amber-100" />
                                                                                <LegendItem label="Half-Day" color="bg-orange-100" />
                                                                                <LegendItem label="Holiday" color="bg-indigo-100" />
                                                                            </div>
                                                                        </div>
                                                                        <div className="p-4 overflow-x-auto">
                                                                            <div className="flex w-full min-w-[850px] border border-gray-300 bg-white">
                                                                                {eachDayOfInterval({ start: parseYMD(fromDate), end: parseYMD(toDate) }).map((day, i) => {
                                                                                    const record = row.records.find((r: any) => r.date === format(day, 'yyyy-MM-dd'));
                                                                                    let status = record?.status || 'ABSENT';
                                                                                    return <DayBox key={i} day={day} status={status} detail={record?.attendanceDetail || ''} />;
                                                                                })}
                                                                            </div>
                                                                        </div>
                                                                    </div>
                                                                </td>
                                                            </tr>
                                                        )}
                                                    </React.Fragment>
                                                ))
                                            ) : (
                                                <tr>
                                                    <td colSpan={8} className="px-6 py-12 text-center text-gray-500 italic">
                                                        No attendance records found for the selected period.
                                                    </td>
                                                </tr>
                                            )}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        </div>
                    )}
            </div>
        </div>
    );
}
