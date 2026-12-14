'use client';

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  format,
  addDays,
  subDays,
  startOfWeek,
  endOfWeek,
  startOfMonth,
  endOfMonth,
  addWeeks,
  subWeeks,
  addMonths,
  subMonths,
  eachDayOfInterval,
} from 'date-fns';
import {
  Users,
  UserCheck,
  UserX,
  Calendar,
  Search,
  ChevronLeft,
  ChevronRight,
  Download,
  Edit2,
  ChevronDown,
  ChevronUp,
  FileText,
  FileSpreadsheet,
  Clock,
  RefreshCw,
  Trash2,
  Fingerprint,
  Layers,
  ListFilter,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { useModal } from '@/components/ModalProvider';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from '@/app/utils/authHelper';
import {
  getActiveCompanyId,
  resolveActiveCompany,
} from '@/app/utils/companyHelper';
import { matchesEmployeeFilter, getEmployeeDisplayName } from '@/lib/utils/employeeFilter';
import {
  FloatingTableScrollbar,
  useFloatingHorizontalScroll,
} from '@/components/FloatingTableScrollbar';
import { formatHalfDayLabel } from '@/lib/half-day-session';
import {
  getMissedPunchInfo,
  hasMissedPunchElapsed24h,
  hasExplicitDirectionInRecords,
} from '@/lib/punch-normalization';
import { computeAttendanceRowOtHours } from '@/lib/centralized-ot-calculator';
import {
  AutoSundayCompanyLike,
  findApplicableHolidayForEmployee,
  holidayStatusAndDetail,
  HolidayMasterLike,
  buildSingleEmployeeDateRangeRows,
  isAutoSundayWeekOffForDate,
} from '@/lib/holiday-utils';
import { loadJsPdf, loadStyledXlsx, loadXlsx } from '@/lib/lazy-export-libs';
import {
  CompanyItem,
  DepartmentItem,
  SubdepartmentItem,
  DesignationItem,
  EmployeeItem,
  AttendanceRowData,
  MultiplePunchItem,
  PeriodMode,
  TableDensity,
  CustomViewMode,
  StatusFilterValue,
  WEEK_OFF_KEYWORDS,
  parseYMD,
  sanitizeDateTo4DigitYear,
  getRecordDateStr,
  formatDisplayDate,
  formatFullDateWithDay,
  getDisplayEmployeeId,
  formatTime24Short,
  formatTime12h,
  formatDecimalHours,
  resolveShiftTimes,
  extractPunchTimes,
  parsePunchRecords,
  formatPunchRecordsText,
  calculateInsideOutsideTime,
  isNightShiftRecord,
  calculateEffectiveWorkHours,
  computeReportEffectiveWorkHours,
  computeRowOtHours,
  getRecordEffectiveStatus,
  summarizeEmployeePeriod,
  buildMonthlyPunchLogRows,
} from '@/lib/attendance-ui-utils';
import {
  advancePenaltyCounters,
  hasAttendancePenaltyDemotion,
  parsePersistedOccurrenceCount,
} from '@/lib/late-penalty-calc';
import {
  StatusBadge,
  DayBox,
  LegendItem,
  WeekDayStatusIcon,
} from '@/components/attendance/AttendanceStatusBadges';
import {
  DailySummaryData,
  DailySummaryReportModal,
  DeleteAttendanceModal,
  EmployeePhotoPreviewModal,
  MultiplePunchesModal,
  PreviewPhotoData,
} from '@/components/attendance/AttendanceModals';

interface WeekOrMonthRow extends EmployeeItem {
  totalDays: number;
  p: number;
  a: number;
  hd: number;
  w: number;
  o: number;
  h: number;
  notMarked: number;
  hours: string;
  otHours: number;
  totalPunches: number;
  records: AttendanceRowData[];
}

interface EvaluatedAttendanceRow {
  raw: AttendanceRowData;
  empIdKey: string;
  displayEmpId: string | number;
  displayName: string;
  deptId: string;
  deptName: string;
  dateStr: string;
  inTime: string;
  outTime: string;
  hasIn: boolean;
  hasOut: boolean;
  isNight: boolean;
  isMissed: boolean;
  isPastDate: boolean;
  missedElapsed24h: boolean;
  missedInfo: ReturnType<typeof getMissedPunchInfo> | null;
  effectiveStatus: string;
  workedHoursRecords: number;
  workedHoursReport: string;
  otHours: number;
  otApplicable: boolean;
  insideOutside: { inside: string; outside: string };
  parsedRecordsMode: ReturnType<typeof parsePunchRecords>;
  parsedReportMode: ReturnType<typeof parsePunchRecords>;
  punchSources: string[];
  punchSource: string | null;
  remarks: string;
  remarksText: string;
  currentLateCount: number | null;
  currentEarlyExitCount: number | null;
  penaltyDays: number;
  penaltyReason: string | null;
  isLate: boolean;
  isEarlyExit: boolean;
}

function doesRowMatchStatusFilter(
  row: EvaluatedAttendanceRow,
  filter: StatusFilterValue
): boolean {
  if (!filter) return true;
  const st = (row.effectiveStatus || '').toUpperCase();
  switch (filter) {
    case 'PRESENT':
      return st === 'PRESENT' || row.isMissed;
    case 'HALF_DAY':
      return st === 'HALF_DAY';
    case 'ABSENT':
      return st === 'ABSENT' && !row.isMissed;
    case 'HOLIDAY':
      return st === 'HOLIDAY' || st === 'H';
    case 'WEEK_OFF':
      return (
        st === 'WEEK_OFF' ||
        st === 'WO' ||
        st === 'WEEKOFF' ||
        WEEK_OFF_KEYWORDS.includes(st)
      );
    case 'HOLIDAY_WO':
      return (
        st === 'HOLIDAY' ||
        st === 'H' ||
        st === 'WEEK_OFF' ||
        st === 'WO' ||
        st === 'WEEKOFF' ||
        WEEK_OFF_KEYWORDS.includes(st)
      );
    case 'OD':
      return st === 'OD' || st === 'ON_DUTY';
    case 'LEAVE':
      return (
        st === 'LEAVE' ||
        Boolean(row.raw.leaveName) ||
        (!['PRESENT', 'ABSENT', 'HALF_DAY', 'HOLIDAY', 'H', 'WEEK_OFF', 'WO', 'WEEKOFF', 'OD', 'ON_DUTY', 'NOT_MARKED', 'PENDING'].includes(st) &&
          !WEEK_OFF_KEYWORDS.includes(st))
      );
    case 'MISSED':
      return row.isMissed;
    default:
      return true;
  }
}

export default function UnifiedAttendanceWorkspace() {
  const { hasPermission } = usePermissions();
  const { showAlert } = useModal();
  const router = useRouter();

  const canView =
    hasPermission('ATTENDANCE_RECORDS', 'view') || hasPermission('ATTENDANCE', 'view');
  const canDelete =
    hasPermission('ATTENDANCE_RECORDS', 'delete') || hasPermission('ATTENDANCE', 'delete');

  // Unified Period & View State
  const [periodMode, setPeriodMode] = useState<PeriodMode>('day');
  const [tableDensity, setTableDensity] = useState<TableDensity>('simple');
  const effectiveTableDensity: TableDensity =
    periodMode === 'custom' ? 'detailed' : tableDensity;
  const [selectedDate, setSelectedDate] = useState<Date>(() => new Date());
  const [customStartDate, setCustomStartDate] = useState<string>(() =>
    format(new Date(), 'yyyy-MM-dd')
  );
  const [customEndDate, setCustomEndDate] = useState<string>(() =>
    format(new Date(), 'yyyy-MM-dd')
  );
  const [customViewMode] = useState<CustomViewMode>('all');
  const [currentDateIndex, setCurrentDateIndex] = useState<number>(0);

  // Organization & Filters
  const [companies, setCompanies] = useState<CompanyItem[]>([]);
  const [selectedCompanyId, setSelectedCompanyId] = useState<string>(() =>
    getActiveCompanyId()
  );
  const [departments, setDepartments] = useState<DepartmentItem[]>([]);
  const [selectedDepartmentId, setSelectedDepartmentId] = useState<string>('');
  const [subdepartments, setSubdepartments] = useState<SubdepartmentItem[]>([]);
  const [selectedSubdepartmentId, setSelectedSubdepartmentId] = useState<string>('');
  const [designations, setDesignations] = useState<DesignationItem[]>([]);
  const [selectedDesignationId, setSelectedDesignationId] = useState<string>('');
  const [employees, setEmployees] = useState<EmployeeItem[]>([]);

  // Unified Search / Single-Employee Combo Filter
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string>('');
  const [employeeSearchTerm, setEmployeeSearchTerm] = useState<string>('');
  const [isEmployeeDropdownOpen, setIsEmployeeDropdownOpen] = useState<boolean>(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilterValue>('');
  const [includeUnmarkedInDay, setIncludeUnmarkedInDay] = useState<boolean>(true);
  const [includeUnmarkedInCustom, setIncludeUnmarkedInCustom] = useState<boolean>(false);

  // Data State
  const [loading, setLoading] = useState<boolean>(false);
  const [attendance, setAttendance] = useState<AttendanceRowData[]>([]);
  const [companyHolidays, setCompanyHolidays] = useState<HolidayMasterLike[]>([]);
  const [expandedEmployeeId, setExpandedEmployeeId] = useState<number | string | null>(null);

  // Menus, Popovers & Modals
  const [showExportMenu, setShowExportMenu] = useState<boolean>(false);
  const [showFiltersPanel, setShowFiltersPanel] = useState<boolean>(false);
  const [isSummaryModalOpen, setIsSummaryModalOpen] = useState<boolean>(false);
  const [showDeleteModal, setShowDeleteModal] = useState<boolean>(false);
  const [deleteStartDate, setDeleteStartDate] = useState<string>('');
  const [deleteEndDate, setDeleteEndDate] = useState<string>('');
  const [deleteLoading, setDeleteLoading] = useState<boolean>(false);

  // Multiple Punches Modal State
  const [showMultiplePunchesModal, setShowMultiplePunchesModal] = useState<boolean>(false);
  const [multiplePunches, setMultiplePunches] = useState<MultiplePunchItem[]>([]);
  const [loadingMultiplePunches, setLoadingMultiplePunches] = useState<boolean>(false);
  const [multiplePunchesSearch, setMultiplePunchesSearch] = useState<string>('');
  const [multiplePunchesStartDate, setMultiplePunchesStartDate] = useState<string>('');
  const [multiplePunchesEndDate, setMultiplePunchesEndDate] = useState<string>('');
  const [previewPhoto, setPreviewPhoto] = useState<PreviewPhotoData | null>(null);

  const dropdownSearchInputRef = useRef<HTMLInputElement>(null);
  const attendanceFetchSeqRef = useRef<number>(0);
  const monthLogScrollRef = useRef<HTMLDivElement>(null);
  const monthEmployeeRowRefs = useRef<Map<string, HTMLTableRowElement>>(new Map());
  const pendingScrollToExpandedRef = useRef<number | string | null>(null);
  const hasRestoredCompanyRef = useRef<boolean>(false);
  const pendingRestoreScrollRef = useRef<{
    mainScrollTop: number;
    tableScrollLeft: number;
    monthLogScrollTop: number;
  } | null>(null);

  // Restore exact view state when returning from Manual Entry (e.g. via Esc / Back),
  // otherwise handle legacy bookmark URL query (?tab=reports)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const rawSaved = sessionStorage.getItem('attendance_records_return_state');
    if (rawSaved) {
      try {
        const saved = JSON.parse(rawSaved);
        if (saved && (!saved.savedAt || Date.now() - saved.savedAt < 3600000)) {
          if (saved.periodMode) setPeriodMode(saved.periodMode);
          if (saved.tableDensity) setTableDensity(saved.tableDensity);
          if (saved.selectedDate) {
            const parsedDate = parseYMD(saved.selectedDate);
            if (!Number.isNaN(parsedDate.getTime())) {
              setSelectedDate(parsedDate);
            }
          }
          if (saved.customStartDate) setCustomStartDate(saved.customStartDate);
          if (saved.customEndDate) setCustomEndDate(saved.customEndDate);
          if (typeof saved.currentDateIndex === 'number') setCurrentDateIndex(saved.currentDateIndex);
          if (saved.selectedCompanyId) {
            hasRestoredCompanyRef.current = true;
            setSelectedCompanyId(String(saved.selectedCompanyId));
          }
          if (typeof saved.selectedDepartmentId === 'string') setSelectedDepartmentId(saved.selectedDepartmentId);
          if (typeof saved.selectedSubdepartmentId === 'string') setSelectedSubdepartmentId(saved.selectedSubdepartmentId);
          if (typeof saved.selectedDesignationId === 'string') setSelectedDesignationId(saved.selectedDesignationId);
          if (typeof saved.selectedEmployeeId === 'string') setSelectedEmployeeId(saved.selectedEmployeeId);
          if (typeof saved.employeeSearchTerm === 'string') setEmployeeSearchTerm(saved.employeeSearchTerm);
          if (typeof saved.statusFilter === 'string') setStatusFilter(saved.statusFilter as StatusFilterValue);
          if (typeof saved.includeUnmarkedInDay === 'boolean') setIncludeUnmarkedInDay(saved.includeUnmarkedInDay);
          if (typeof saved.includeUnmarkedInCustom === 'boolean') setIncludeUnmarkedInCustom(saved.includeUnmarkedInCustom);
          if (typeof saved.showFiltersPanel === 'boolean') setShowFiltersPanel(saved.showFiltersPanel);
          if (saved.expandedEmployeeId !== undefined) setExpandedEmployeeId(saved.expandedEmployeeId);

          pendingRestoreScrollRef.current = {
            mainScrollTop: Number(saved.mainScrollTop) || 0,
            tableScrollLeft: Number(saved.tableScrollLeft) || 0,
            monthLogScrollTop: Number(saved.monthLogScrollTop) || 0,
          };

          const cleanupTimer = setTimeout(() => {
            sessionStorage.removeItem('attendance_records_return_state');
          }, 1000);
          return () => clearTimeout(cleanupTimer);
        }
      } catch {
        sessionStorage.removeItem('attendance_records_return_state');
      }
    }

    const params = new URLSearchParams(window.location.search);
    const tab = params.get('tab');
    if (tab === 'reports' || tab === 'report') {
      setPeriodMode('custom');
      setTableDensity('detailed');
    }
  }, []);

  // Outside click handlers for dropdowns and popovers
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (!target.closest('.employee-dropdown-container')) {
        setIsEmployeeDropdownOpen(false);
      }
      if (!target.closest('.export-menu-container')) {
        setShowExportMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const selectedCompany = useMemo(
    () => companies.find((c) => String(c.pr_company_id) === String(selectedCompanyId)),
    [companies, selectedCompanyId]
  );

  const autoSundayWO: AutoSundayCompanyLike | null = useMemo(() => {
    return selectedCompany
      ? {
          pr_auto_sunday_week_off: selectedCompany.pr_auto_sunday_week_off,
          pr_auto_sunday_week_off_until: selectedCompany.pr_auto_sunday_week_off_until,
          pr_auto_sunday_week_off_history: selectedCompany.pr_auto_sunday_week_off_history,
        }
      : null;
  }, [selectedCompany]);

  // Derived active date range based on Period Mode
  const dateRange = useMemo(() => {
    if (periodMode === 'day') {
      const d = format(selectedDate, 'yyyy-MM-dd');
      return { start: d, end: d };
    }
    if (periodMode === 'week') {
      return {
        start: format(startOfWeek(selectedDate, { weekStartsOn: 1 }), 'yyyy-MM-dd'),
        end: format(endOfWeek(selectedDate, { weekStartsOn: 1 }), 'yyyy-MM-dd'),
      };
    }
    if (periodMode === 'month') {
      return {
        start: format(startOfMonth(selectedDate), 'yyyy-MM-dd'),
        end: format(endOfMonth(selectedDate), 'yyyy-MM-dd'),
      };
    }
    return {
      start: customStartDate,
      end: customEndDate,
    };
  }, [periodMode, selectedDate, customStartDate, customEndDate]);

  // API Fetchers
  const fetchCompanies = useCallback(async () => {
    try {
      const res = await authenticatedFetch('/api/company');
      const data = await res.json();
      if (res.ok && data?.data) {
        const companyList = Array.isArray(data.data) ? data.data : [];
        setCompanies(companyList);
        if (companyList.length > 0 && !hasRestoredCompanyRef.current) {
          const resolved = resolveActiveCompany(companyList);
          if (resolved) {
            setSelectedCompanyId(String(resolved.pr_company_id));
          }
        }
      }
    } catch (err) {
      console.error('Failed to fetch companies:', err);
    }
  }, []);

  const fetchDepartments = useCallback(async (companyId: string) => {
    try {
      const res = await authenticatedFetch(`/api/department?companyId=${companyId}`);
      const data = await res.json();
      if (res.ok && data.success) {
        setDepartments(data.data || []);
      }
    } catch (err) {
      console.error('Failed to fetch departments:', err);
    }
  }, []);

  const fetchSubdepartments = useCallback(async (departmentId: string) => {
    try {
      const res = await authenticatedFetch(
        `/api/department-subcategory?departmentId=${departmentId}`
      );
      const data = await res.json();
      if (res.ok && data.success) {
        setSubdepartments(data.data || []);
      }
    } catch (err) {
      console.error('Failed to fetch subdepartments:', err);
    }
  }, []);

  const fetchDesignations = useCallback(async (departmentId: string) => {
    try {
      const res = await authenticatedFetch(`/api/designation?department_id=${departmentId}`);
      const data = await res.json();
      if (res.ok && data.success) {
        setDesignations(data.data || []);
      }
    } catch (err) {
      console.error('Failed to fetch designations:', err);
    }
  }, []);

  const fetchEmployees = useCallback(async (companyId: string) => {
    try {
      const res = await authenticatedFetch(`/api/employee?company_id=${companyId}`);
      const data = await res.json();
      if (res.ok && data.success) {
        setEmployees(data.data || []);
      }
    } catch (err) {
      console.error('Failed to fetch employees:', err);
    }
  }, []);

  const fetchHolidays = useCallback(
    async (companyId: string, startStr: string, endStr: string) => {
      if (!companyId || !startStr || !endStr) {
        setCompanyHolidays([]);
        return;
      }
      try {
        const years = Array.from(
          new Set([startStr.slice(0, 4), endStr.slice(0, 4)].filter(Boolean))
        );
        const responses = await Promise.all(
          years.map((yr) =>
            authenticatedFetch(`/api/holiday?companyId=${companyId}&year=${yr}`)
          )
        );
        const allHolidays: HolidayMasterLike[] = [];
        for (const res of responses) {
          if (!res.ok) continue;
          const data = await res.json();
          if (data.success && Array.isArray(data.data)) {
            allHolidays.push(...data.data);
          }
        }
        setCompanyHolidays(allHolidays);
      } catch (err) {
        console.error('Failed to fetch holidays:', err);
      }
    },
    []
  );

  const fetchAttendance = useCallback(
    async (overrides?: {
      startDate?: string;
      endDate?: string;
      employeeId?: string;
      departmentId?: string;
      subdepartmentId?: string;
      designationId?: string;
    }) => {
      if (!selectedCompanyId) return;
      const start = overrides?.startDate ?? dateRange.start;
      const end = overrides?.endDate ?? dateRange.end;
      if (!start || !end) return;

      const empId = overrides?.employeeId !== undefined ? overrides.employeeId : selectedEmployeeId;
      const deptId =
        overrides?.departmentId !== undefined ? overrides.departmentId : selectedDepartmentId;
      const subDeptId =
        overrides?.subdepartmentId !== undefined
          ? overrides.subdepartmentId
          : selectedSubdepartmentId;
      const desigId =
        overrides?.designationId !== undefined ? overrides.designationId : selectedDesignationId;

      const fetchSeq = ++attendanceFetchSeqRef.current;
      setLoading(true);
      try {
        const params = new URLSearchParams();
        params.append('companyId', selectedCompanyId);
        params.append('startDate', start);
        params.append('endDate', end);
        if (periodMode === 'custom' && empId) params.append('employeeId', empId);
        if (deptId) params.append('departmentId', deptId);
        if (subDeptId) params.append('subdepartmentId', subDeptId);
        if (desigId) params.append('designationId', desigId);

        const holidayPromise = fetchHolidays(selectedCompanyId, start, end);
        const res = await authenticatedFetch(`/api/attendance?${params.toString()}`);
        const data = await res.json();
        await holidayPromise;

        if (attendanceFetchSeqRef.current !== fetchSeq) return;
        if (res.ok) {
          setAttendance(data.data || []);
        }
      } catch (err) {
        if (attendanceFetchSeqRef.current !== fetchSeq) return;
        console.error('Failed to fetch attendance:', err);
      } finally {
        if (attendanceFetchSeqRef.current === fetchSeq) {
          setLoading(false);
        }
      }
    },
    [
      selectedCompanyId,
      dateRange.start,
      dateRange.end,
      periodMode,
      selectedEmployeeId,
      selectedDepartmentId,
      selectedSubdepartmentId,
      selectedDesignationId,
      fetchHolidays,
    ]
  );

  // Initial mount + company-switched listener
  useEffect(() => {
    fetchCompanies();
    const handleCompanySwitched = (e: CustomEvent<{ id?: number | string; pr_company_id?: number | string }>) => {
      const newId = e.detail?.id || e.detail?.pr_company_id;
      if (newId) {
        setSelectedCompanyId(String(newId));
        setSelectedDepartmentId('');
        setSelectedSubdepartmentId('');
        setSelectedDesignationId('');
        setSelectedEmployeeId('');
        setEmployeeSearchTerm('');
        setIsEmployeeDropdownOpen(false);
      }
    };
    window.addEventListener('company-switched', handleCompanySwitched as EventListener);
    return () =>
      window.removeEventListener('company-switched', handleCompanySwitched as EventListener);
  }, [fetchCompanies]);

  useEffect(() => {
    if (selectedCompanyId) {
      fetchDepartments(selectedCompanyId);
      fetchEmployees(selectedCompanyId);
    } else {
      setCompanyHolidays([]);
    }
  }, [selectedCompanyId, fetchDepartments, fetchEmployees]);

  useEffect(() => {
    if (selectedDepartmentId) {
      fetchSubdepartments(selectedDepartmentId);
      fetchDesignations(selectedDepartmentId);
    } else {
      setSubdepartments([]);
      setDesignations([]);
    }
  }, [selectedDepartmentId, fetchSubdepartments, fetchDesignations]);

  // Auto-fetch in Day / Week / Month modes, and on switch / company / org changes in Custom mode
  useEffect(() => {
    if (!selectedCompanyId) return;
    fetchAttendance();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectedCompanyId,
    periodMode,
    selectedDate,
    selectedDepartmentId,
    selectedSubdepartmentId,
    selectedDesignationId,
  ]);

  // Derived Lookup Maps
  const employeesByEmpId = useMemo(() => {
    const map = new Map<string, EmployeeItem>();
    employees.forEach((emp) => {
      if (emp?.pr_employee_id != null) map.set(String(emp.pr_employee_id), emp);
      if (emp?.id != null && !map.has(String(emp.id))) map.set(String(emp.id), emp);
    });
    return map;
  }, [employees]);

  const deptNameById = useMemo(() => {
    const map = new Map<string, string>();
    departments.forEach((d) => {
      if (d?.pr_department_id != null && d?.pr_department_name) {
        map.set(String(d.pr_department_id), String(d.pr_department_name));
      }
    });
    return map;
  }, [departments]);

  const getEmpDepartmentName = useCallback(
    (emp: { pr_department_name?: string | null; pr_department_id?: number | string | null } | null | undefined) =>
      emp?.pr_department_name || deptNameById.get(String(emp?.pr_department_id)) || null,
    [deptNameById]
  );

  // Org-filtered sorted employees
  const orgFilteredEmployees = useMemo(() => {
    return employees
      .filter((emp) => {
        const matchesDept =
          !selectedDepartmentId || String(emp.pr_department_id) === String(selectedDepartmentId);
        const matchesSubdept =
          !selectedSubdepartmentId ||
          String(emp.pr_subcategory_id) === String(selectedSubdepartmentId);
        const matchesDesig =
          !selectedDesignationId ||
          String(emp.pr_designation_id) === String(selectedDesignationId);
        return matchesDept && matchesSubdept && matchesDesig;
      })
      .sort((a, b) => {
        const idA = String(a.pr_employee_id ?? a.id ?? '').trim();
        const idB = String(b.pr_employee_id ?? b.id ?? '').trim();
        const comp = idA.localeCompare(idB, undefined, { numeric: true, sensitivity: 'base' });
        if (comp !== 0) return comp;
        return getEmployeeDisplayName(a).localeCompare(getEmployeeDisplayName(b));
      });
  }, [employees, selectedDepartmentId, selectedSubdepartmentId, selectedDesignationId]);

  const selectedEmployee = useMemo(
    () => employees.find((emp) => String(emp.pr_employee_id) === String(selectedEmployeeId)),
    [employees, selectedEmployeeId]
  );

  const dropdownFilteredEmployees = useMemo(() => {
    if (!employeeSearchTerm.trim()) return orgFilteredEmployees;
    return orgFilteredEmployees.filter((emp) =>
      matchesEmployeeFilter(emp, employeeSearchTerm, { nameAndIdOnly: true })
    );
  }, [orgFilteredEmployees, employeeSearchTerm]);

  const activeMatchingEmployees = useMemo(() => {
    if (selectedEmployeeId) {
      return orgFilteredEmployees.filter(
        (emp) => String(emp.pr_employee_id) === String(selectedEmployeeId)
      );
    }
    if (employeeSearchTerm.trim()) {
      return orgFilteredEmployees.filter((emp) =>
        matchesEmployeeFilter(emp, employeeSearchTerm, { nameAndIdOnly: true })
      );
    }
    return orgFilteredEmployees;
  }, [orgFilteredEmployees, selectedEmployeeId, employeeSearchTerm]);

  const attendanceByEmployee = useMemo(() => {
    const map = new Map<string, AttendanceRowData[]>();
    attendance.forEach((rec) => {
      const key = String(rec.pr_employee_id);
      const list = map.get(key);
      if (list) list.push(rec);
      else map.set(key, [rec]);
    });
    return map;
  }, [attendance]);

  const customRangeDayCount = useMemo(() => {
    if (!customStartDate || !customEndDate) return 0;
    const s = parseYMD(customStartDate);
    const e = parseYMD(customEndDate);
    if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || s > e) return 0;
    return Math.floor((e.getTime() - s.getTime()) / (1000 * 60 * 60 * 24)) + 1;
  }, [customStartDate, customEndDate]);

  // ───────────────────────────────────────────────────────────────────────────
  // 1) DAY & CUSTOM RANGE UNIFIED ROWS (shared by Simple View & Detailed 21-Col View)
  // ───────────────────────────────────────────────────────────────────────────
  const rawDayOrCustomRows = useMemo<AttendanceRowData[]>(() => {
    if (periodMode === 'week' || periodMode === 'month') return [];

    const enrichWithEmployee = (
      rec: Partial<AttendanceRowData> & { date: string },
      fallbackEmp?: EmployeeItem
    ): AttendanceRowData => {
      const emp =
        fallbackEmp ||
        employeesByEmpId.get(String(rec.pr_employee_id)) ||
        employeesByEmpId.get(String(rec.id));
      return {
        ...emp,
        ...rec,
        date: rec.date,
        pr_photo: rec.pr_photo ?? emp?.pr_photo ?? null,
        pr_department_id: rec.pr_department_id ?? emp?.pr_department_id,
        pr_department_name:
          rec.pr_department_name || getEmpDepartmentName(emp) || emp?.pr_department_name || '',
        pr_ot_applicable: rec.pr_ot_applicable ?? emp?.pr_ot_applicable,
        pr_full_day_hours: rec.pr_full_day_hours ?? emp?.pr_full_day_hours ?? selectedCompany?.pr_full_day_hours ?? 0,
      };
    };

    if (periodMode === 'day') {
      const targetDateStr = dateRange.start;
      if (!includeUnmarkedInDay) {
        return attendance
          .filter((a) => {
            if (selectedEmployeeId) return String(a.pr_employee_id) === String(selectedEmployeeId);
            if (employeeSearchTerm.trim()) {
              return matchesEmployeeFilter(a, employeeSearchTerm, { nameAndIdOnly: true });
            }
            return true;
          })
          .map((a) => enrichWithEmployee(a));
      }

      return activeMatchingEmployees.map((emp) => {
        const recs = attendanceByEmployee.get(String(emp.pr_employee_id)) || [];
        const record = recs[0];
        if (record) {
          return enrichWithEmployee(record, emp);
        }
        const empDeptName = getEmpDepartmentName(emp);
        const matchedHol = findApplicableHolidayForEmployee(
          companyHolidays,
          targetDateStr,
          empDeptName
        );
        const effStatus = getRecordEffectiveStatus(
          undefined,
          targetDateStr,
          empDeptName,
          companyHolidays,
          autoSundayWO
        );
        let detail = 'No detailed remarks';
        if (matchedHol && (effStatus === 'HOLIDAY' || effStatus === 'WEEK_OFF')) {
          detail = holidayStatusAndDetail(matchedHol.pr_holiday_name).detail;
        } else if (effStatus === 'WEEK_OFF') {
          detail = 'Sunday Week-Off';
        }
        return {
          ...emp,
          pr_employee_id: emp.pr_employee_id,
          pr_business_id: emp.pr_employee_id,
          pr_department_name: empDeptName || emp.pr_department_name || '',
          date: targetDateStr,
          checkIn: null,
          checkOut: null,
          punchRecords: '',
          workHours: 0,
          otHours: 0,
          pr_full_day_hours: emp.pr_full_day_hours || selectedCompany?.pr_full_day_hours || 0,
          status: effStatus,
          attendanceDetail: detail,
        };
      });
    }

    // Custom Range mode
    if (selectedEmployeeId && selectedEmployee && customStartDate && customEndDate) {
      const dbRecordsMap = new Map<string, AttendanceRowData>();
      attendance.forEach((a) => {
        if (String(a.pr_employee_id) !== String(selectedEmployeeId)) return;
        const dStr = getRecordDateStr(a.date);
        if (dStr) dbRecordsMap.set(dStr, a);
      });
      const built = buildSingleEmployeeDateRangeRows({
        employee: selectedEmployee,
        departments,
        companies,
        selectedCompanyId,
        holidays: companyHolidays,
        startDate: customStartDate,
        endDate: customEndDate,
        selectedStatus: '',
        dbRecordsMap,
      });
      return built.map((r) => enrichWithEmployee(r as AttendanceRowData, selectedEmployee));
    }

    if (
      includeUnmarkedInCustom &&
      customStartDate &&
      customEndDate &&
      customRangeDayCount > 0 &&
      customRangeDayCount <= 31
    ) {
      const days = eachDayOfInterval({
        start: parseYMD(customStartDate),
        end: parseYMD(customEndDate),
      });
      const recMap = new Map<string, AttendanceRowData>();
      attendance.forEach((r) => {
        const dStr = getRecordDateStr(r.date);
        if (dStr && r.pr_employee_id != null) {
          recMap.set(`${r.pr_employee_id}|${dStr}`, r);
        }
      });

      const merged: AttendanceRowData[] = [];
      days.forEach((day) => {
        const dStr = format(day, 'yyyy-MM-dd');
        activeMatchingEmployees.forEach((emp) => {
          const existing = recMap.get(`${emp.pr_employee_id}|${dStr}`);
          if (existing) {
            merged.push(enrichWithEmployee(existing, emp));
          } else {
            const empDeptName = getEmpDepartmentName(emp);
            const matchedHol = findApplicableHolidayForEmployee(
              companyHolidays,
              dStr,
              empDeptName
            );
            const effStatus = getRecordEffectiveStatus(
              undefined,
              dStr,
              empDeptName,
              companyHolidays,
              autoSundayWO
            );
            let detail = 'No Attendance Data Found';
            if (matchedHol && (effStatus === 'HOLIDAY' || effStatus === 'WEEK_OFF')) {
              detail = holidayStatusAndDetail(matchedHol.pr_holiday_name).detail;
            } else if (effStatus === 'WEEK_OFF') {
              detail = 'Sunday Week-Off';
            }
            merged.push({
              ...emp,
              pr_attendance_id: `v-${emp.pr_employee_id}-${dStr}`,
              pr_employee_id: emp.pr_employee_id,
              pr_business_id: emp.pr_employee_id,
              pr_department_name: empDeptName || emp.pr_department_name || '',
              date: dStr,
              checkIn: null,
              checkOut: null,
              punchRecords: '',
              workHours: 0,
              otHours: 0,
              pr_full_day_hours: emp.pr_full_day_hours || selectedCompany?.pr_full_day_hours || 0,
              status: effStatus,
              attendanceDetail: detail,
            });
          }
        });
      });
      return merged;
    }

    const base =
      employeeSearchTerm && !selectedEmployeeId
        ? attendance.filter((a) =>
            matchesEmployeeFilter(a, employeeSearchTerm, { nameAndIdOnly: true })
          )
        : attendance;
    return base.map((a) => enrichWithEmployee(a));
  }, [
    periodMode,
    dateRange.start,
    includeUnmarkedInDay,
    includeUnmarkedInCustom,
    customRangeDayCount,
    attendance,
    activeMatchingEmployees,
    attendanceByEmployee,
    selectedEmployeeId,
    selectedEmployee,
    employeeSearchTerm,
    customStartDate,
    customEndDate,
    departments,
    companies,
    selectedCompany,
    selectedCompanyId,
    companyHolidays,
    autoSundayWO,
    employeesByEmpId,
    getEmpDepartmentName,
  ]);

  // Sequential late & early exit counts per employee + canonical evaluation
  const evaluatedDayOrCustomRows: EvaluatedAttendanceRow[] = useMemo(() => {
    if (rawDayOrCustomRows.length === 0) return [];

    const employeeCounts = new Map<string, { lateCount: number; earlyExitCount: number }>();
    const sorted = [...rawDayOrCustomRows].sort((a, b) => {
      const idA = String(a.pr_employee_id ?? a.pr_business_id ?? a.id ?? '').trim();
      const idB = String(b.pr_employee_id ?? b.pr_business_id ?? b.id ?? '').trim();
      const idCmp = idA.localeCompare(idB, undefined, { numeric: true, sensitivity: 'base' });
      if (idCmp !== 0) return idCmp;
      return getRecordDateStr(a.date).localeCompare(getRecordDateStr(b.date));
    });

    const todayStr = format(new Date(), 'yyyy-MM-dd');

    return sorted.map((row) => {
      const empIdKey = String(row.pr_employee_id ?? row.id ?? '');
      const rowDateStr = getRecordDateStr(row.date || row.pr_attendance_date || dateRange.start);
      const rowMonth = rowDateStr.slice(0, 7);
      const empMonthKey = `${empIdKey}|${rowMonth}`;
      if (!employeeCounts.has(empMonthKey)) {
        employeeCounts.set(empMonthKey, { lateCount: 0, earlyExitCount: 0 });
      }
      const counts = employeeCounts.get(empMonthKey)!;
      const isLate = Boolean(
        row.pr_is_late === 1 || (row.attendanceDetail && /\[LATE(?:\s|\])/i.test(String(row.attendanceDetail)))
      );
      const isEarlyExit = Boolean(
        row.pr_is_early_exit === 1 ||
          (row.attendanceDetail && /\[EARLY EXIT(?:\s|\])/i.test(String(row.attendanceDetail)))
      );

      const persistedLate = parsePersistedOccurrenceCount(row.pr_late_occurrence_count);
      const persistedEarly = parsePersistedOccurrenceCount(row.pr_early_exit_occurrence_count);
      const persistedPenaltyDays = Number(row.pr_penalty_days || 0);

      let currentLateCount: number | null = null;
      let currentEarlyExitCount: number | null = null;
      let penaltyDays = persistedPenaltyDays;
      const penaltyReason: string | null = row.pr_penalty_reason ? String(row.pr_penalty_reason) : null;

      if ((isLate && persistedLate === null) || (isEarlyExit && persistedEarly === null)) {
        const ruleCfg = {
          hasRule: row.pr_late_occurrence_threshold != null || row.pr_early_exit_occurrence_threshold != null,
          maxFreeCount: Number(row.pr_max_permissions_count ?? 0),
          penaltyDays: Number(row.pr_permission_penalty_days ?? 0),
          lateThreshold: Number(row.pr_late_occurrence_threshold ?? 0),
          earlyExitThreshold: Number(row.pr_early_exit_occurrence_threshold ?? 0),
        };
        const step = advancePenaltyCounters(
          { lateCounter: counts.lateCount, earlyExitCounter: counts.earlyExitCount },
          { isLate, isEarlyExit, baseStatus: String(row.status || 'PRESENT') },
          ruleCfg
        );
        counts.lateCount = step.nextState.lateCounter;
        counts.earlyExitCount = step.nextState.earlyExitCounter;
        currentLateCount = isLate ? (persistedLate !== null ? persistedLate : step.displayLateCount) : null;
        currentEarlyExitCount = isEarlyExit ? (persistedEarly !== null ? persistedEarly : step.displayEarlyExitCount) : null;
        if (penaltyDays <= 0 && step.appliedPenaltyDays > 0) {
          penaltyDays = step.appliedPenaltyDays;
        }
      } else {
        if (isLate) {
          currentLateCount = persistedLate;
          counts.lateCount = persistedLate ?? 0;
        }
        if (isEarlyExit) {
          currentEarlyExitCount = persistedEarly;
          counts.earlyExitCount = persistedEarly ?? 0;
        }
      }

      const isPastDate = Boolean(rowDateStr && rowDateStr < todayStr);
      const isTodayOrFuture = Boolean(rowDateStr && rowDateStr >= todayStr);
      const isNight = isNightShiftRecord(row);
      const deptName = getEmpDepartmentName(row) || row.pr_department_name || 'Unassigned';

      // Canonical check-in / check-out extraction
      const resolvedRec = resolveShiftTimes(row.punchRecords, row.checkIn, row.checkOut, isNight);
      const hasExplicitTags = hasExplicitDirectionInRecords(row.punchRecords);
      const recIn =
        resolvedRec.inTime !== '-'
          ? resolvedRec.inTime
          : hasExplicitTags
            ? '-'
            : row.checkIn && row.checkIn !== '00:00:00' && row.checkIn !== '-'
              ? row.checkIn
              : '-';
      const recOut =
        resolvedRec.outTime !== '-'
          ? resolvedRec.outTime
          : hasExplicitTags
            ? '-'
            : row.checkOut && row.checkOut !== '00:00:00' && row.checkOut !== '-'
              ? row.checkOut
              : '-';

      const reportExtracted = extractPunchTimes(
        row.punchRecords,
        isNight,
        row.checkIn,
        row.checkOut,
        true
      );
      const effIn = effectiveTableDensity === 'detailed' ? reportExtracted.inTime : recIn;
      const effOut = effectiveTableDensity === 'detailed' ? reportExtracted.outTime : recOut;

      const hasIn = Boolean(effIn && effIn !== '-' && effIn !== '00:00:00');
      const hasOut = Boolean(
        effOut && effOut !== '-' && effOut !== '00:00:00' && effOut !== effIn
      );

      const parsedRecordsMode = parsePunchRecords(
        row.punchRecords,
        recIn,
        recOut,
        rowDateStr,
        'records'
      );
      const parsedReportMode = parsePunchRecords(
        row.punchRecords,
        row.checkIn,
        row.checkOut,
        rowDateStr,
        'report'
      );

      const isSingleInToday = isTodayOrFuture && hasIn && !hasOut;
      const isMissed =
        ![
          'HOLIDAY',
          'H',
          'WEEK_OFF',
          'WO',
          'WEEKOFF',
          'WEEKLY OFF',
          'WEEKLY_OFF',
          'LEAVE',
          'OD',
          'ON_DUTY',
          'NOT_MARKED',
        ].includes(String(row.status || '').toUpperCase().trim()) &&
        (!hasIn || !hasOut) &&
        (hasIn || hasOut) &&
        !isSingleInToday;

      const activeParsed = effectiveTableDensity === 'detailed' ? parsedReportMode : parsedRecordsMode;
      const missedElapsed24h = isMissed
        ? hasMissedPunchElapsed24h(
            rowDateStr,
            hasIn ? effIn : effOut,
            activeParsed.punches[0]?.time
          )
        : false;
      const missedInfo = isMissed ? getMissedPunchInfo(activeParsed.punches, hasIn, hasOut) : null;

      const workedHoursRecords = calculateEffectiveWorkHours(
        row.workHours,
        recIn,
        recOut,
        row.punchRecords,
        row.attendanceDetail
      );
      const workedHoursReport = computeReportEffectiveWorkHours(
        parsedReportMode.punches,
        row.workHours,
        reportExtracted.inTime,
        reportExtracted.outTime,
        isMissed
      );

      let effectiveStatus = getRecordEffectiveStatus(
        row,
        rowDateStr,
        deptName,
        companyHolidays,
        autoSundayWO
      );

      if (isMissed) {
        effectiveStatus = missedElapsed24h
          ? 'ABSENT'
          : hasIn && !hasOut
            ? isPastDate
              ? 'MISSED_OUT'
              : 'MISSING_OUT'
            : !hasIn && hasOut
              ? isPastDate
                ? 'MISSED_IN'
                : 'MISSING_IN'
              : isPastDate
                ? 'MISSED'
                : 'MISSING';
      } else if (
        hasIn &&
        hasOut &&
        ![
          'HOLIDAY',
          'WEEK_OFF',
          'WO',
          'WEEKOFF',
          'LEAVE',
          'OD',
          'ON_DUTY',
        ].includes(String(row.status || '').toUpperCase().trim()) &&
        !row.leaveName
      ) {
        const rawStUpper = String(row.status || '').toUpperCase().trim();
        const hasPenaltyDemotion = hasAttendancePenaltyDemotion(row);
        if (hasPenaltyDemotion) {
          effectiveStatus = rawStUpper;
        } else {
          const fullTarget = parseFloat(String(row.pr_full_day_hours ?? selectedCompany?.pr_full_day_hours ?? '')) || 0;
          const workedH =
            effectiveTableDensity === 'detailed'
              ? parseFloat(workedHoursReport) || 0
              : workedHoursRecords;
          if (fullTarget > 0) {
            const halfTarget = fullTarget * 0.5;
            const hasPaidHalfHoliday =
              Boolean((row as any).isPaidHalfHoliday) ||
              String(row.attendanceDetail || '').includes('0.5d Paid Holiday');
            const detailLower = String(row.attendanceDetail || '').toLowerCase();
            const isBackendPresentWithGraceOrRule =
              rawStUpper === 'PRESENT' &&
              !detailLower.includes('active workday in progress') &&
              (detailLower.includes('grace applied') || workedH >= halfTarget);
            if (workedH >= fullTarget || isBackendPresentWithGraceOrRule) effectiveStatus = 'PRESENT';
            else if (workedH >= halfTarget) {
              effectiveStatus = hasPaidHalfHoliday ? 'PRESENT' : 'HALF_DAY';
            }
            else effectiveStatus = 'ABSENT';
          }
        }
      }

      const workedHForOt =
        effectiveTableDensity === 'detailed'
          ? parseFloat(workedHoursReport) || 0
          : workedHoursRecords;
      const otApplicable =
        row.pr_ot_applicable === undefined ||
        row.pr_ot_applicable === null ||
        row.pr_ot_applicable === 'YES';

      let otHours = 0;
      if (otApplicable && !isMissed && hasIn && hasOut) {
        const backendWorkH = parseFloat(String(row.workHours ?? 0)) || 0;
        const workHoursRecomputed = Math.abs(workedHForOt - backendWorkH) > 0.005;
        const isManualOverride = String(row.attendanceDetail || '').includes('Manual OT Override');
        if (
          effectiveTableDensity === 'detailed' &&
          !isManualOverride &&
          !workHoursRecomputed &&
          typeof row.eligibleOtMinutes === 'number' &&
          !Number.isNaN(row.eligibleOtMinutes)
        ) {
          otHours = row.eligibleOtMinutes > 0 ? row.eligibleOtMinutes / 60 : 0;
        } else {
          otHours = computeRowOtHours(row, workedHForOt, effectiveStatus);
        }
      }

      const insideOutside = calculateInsideOutsideTime(
        row.punchRecords,
        row.checkIn,
        row.checkOut
      );

      const matchedHoliday = findApplicableHolidayForEmployee(
        companyHolidays,
        rowDateStr,
        deptName
      );
      let remarks = row.attendanceDetail || '';
      if (!remarks && matchedHoliday && (effectiveStatus === 'HOLIDAY' || effectiveStatus === 'WEEK_OFF')) {
        remarks = holidayStatusAndDetail(matchedHoliday.pr_holiday_name).detail;
      }
      if (!remarks) {
        remarks = effectiveTableDensity === 'detailed' ? '-' : 'No detailed remarks';
      }
      if (remarks.includes('Worked 0') && workedHoursRecords > 0) {
        const h = Math.floor(workedHoursRecords);
        const m = Math.round((workedHoursRecords - h) * 60);
        const hmStr = h > 0 && m > 0 ? `${h}h ${m}m` : h > 0 ? `${h}h` : `${m}m`;
        remarks = remarks.replace('Worked 0', `Worked ${hmStr}`);
      }

      const apiPunchSources = Array.isArray(row.punchSources)
        ? row.punchSources.map((s) => String(s).trim()).filter(Boolean)
        : [];
      const createdByUpper = String((row as any).pr_created_by || '').toUpperCase().trim();
      const updatedByUpper = String((row as any).pr_updated_by || '').toUpperCase().trim();
      const detailUpper = String(row.attendanceDetail || '').toUpperCase();
      const isManualFallback =
        createdByUpper === 'MANUAL_ENTRY' ||
        createdByUpper === 'GROUP_ENTRY' ||
        createdByUpper === 'MANUAL_PUNCH_EDIT' ||
        updatedByUpper === 'MANUAL_ENTRY' ||
        updatedByUpper === 'GROUP_ENTRY' ||
        updatedByUpper === 'MANUAL_PUNCH_EDIT' ||
        detailUpper.includes('MANUAL ENTRY') ||
        detailUpper.includes('GROUP ENTRY') ||
        detailUpper.includes('MANUAL PUNCH EDIT');
      const hasAnyPunch = parsedRecordsMode.count > 0 || hasIn || hasOut || isManualFallback;

      let punchSources: string[] = [];
      if (apiPunchSources.length > 0) {
        punchSources = apiPunchSources;
      } else if (typeof row.punchSource === 'string' && row.punchSource.trim()) {
        punchSources = row.punchSource.split('+').map((s) => s.trim()).filter(Boolean);
      } else if (hasAnyPunch) {
        const fallbackSet = new Set<string>();
        if (isManualFallback) fallbackSet.add('Manual Entry');
        if (createdByUpper === 'MOBILE_FACE' || updatedByUpper === 'MOBILE_FACE') {
          fallbackSet.add('Face App');
        }
        if (
          createdByUpper === 'BIOMETRIC_DIRECT_SYNC' ||
          createdByUpper === 'FIND_DEVICE_IMPORT' ||
          createdByUpper === 'DAT_UPLOAD' ||
          createdByUpper === 'BIOMETRIC_SYNC' ||
          updatedByUpper === 'BIOMETRIC_DIRECT_SYNC' ||
          updatedByUpper === 'FIND_DEVICE_IMPORT' ||
          updatedByUpper === 'DAT_UPLOAD' ||
          updatedByUpper === 'BIOMETRIC_SYNC'
        ) {
          fallbackSet.add('Biometric');
        }
        punchSources = Array.from(fallbackSet);
      }
      const punchSource = punchSources.length > 0 ? punchSources.join(' + ') : null;
      const remarksText = remarks;
      const isPlaceholderRemark = !remarks || remarks === '-' || remarks === 'No detailed remarks';
      const combinedRemarks = punchSource
        ? isPlaceholderRemark
          ? punchSource
          : `[${punchSource}] ${remarks}`
        : remarks;

      return {
        raw: row,
        empIdKey,
        displayEmpId: getDisplayEmployeeId(row),
        displayName: getEmployeeDisplayName(row, `Emp #${getDisplayEmployeeId(row)}`),
        deptId: String(row.pr_department_id || ''),
        deptName,
        dateStr: rowDateStr,
        inTime: effIn,
        outTime: effOut,
        hasIn,
        hasOut,
        isNight,
        isMissed,
        isPastDate,
        missedElapsed24h,
        missedInfo,
        effectiveStatus,
        workedHoursRecords,
        workedHoursReport,
        otHours,
        otApplicable,
        insideOutside,
        parsedRecordsMode,
        parsedReportMode,
        punchSources,
        punchSource,
        remarks: combinedRemarks,
        remarksText,
        currentLateCount,
        currentEarlyExitCount,
        penaltyDays,
        penaltyReason,
        isLate,
        isEarlyExit,
      };
    });
  }, [
    rawDayOrCustomRows,
    dateRange.start,
    getEmpDepartmentName,
    effectiveTableDensity,
    companyHolidays,
    autoSundayWO,
    selectedCompany,
  ]);

  // Date pagination for Custom Range Date-Wise view
  const uniqueDates = useMemo(() => {
    const set = new Set<string>();
    evaluatedDayOrCustomRows.forEach((r) => {
      if (r.dateStr) set.add(r.dateStr);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [evaluatedDayOrCustomRows]);

  const safeDateIndex = useMemo(() => {
    if (uniqueDates.length === 0) return 0;
    return Math.max(0, Math.min(currentDateIndex, uniqueDates.length - 1));
  }, [currentDateIndex, uniqueDates]);

  const currentDateStr = uniqueDates[safeDateIndex] || '';

  // Rows in current active date slice (before statusFilter, so KPI cards show accurate day/range counts)
  const sliceBeforeStatusFilter = useMemo(() => {
    if (periodMode === 'custom' && customViewMode === 'date-wise' && uniqueDates.length > 0) {
      return evaluatedDayOrCustomRows.filter((r) => r.dateStr === currentDateStr);
    }
    return evaluatedDayOrCustomRows;
  }, [periodMode, customViewMode, uniqueDates.length, evaluatedDayOrCustomRows, currentDateStr]);

  const displayedDayOrCustomRows = useMemo(() => {
    if (!statusFilter) return sliceBeforeStatusFilter;
    return sliceBeforeStatusFilter.filter((r) => doesRowMatchStatusFilter(r, statusFilter));
  }, [sliceBeforeStatusFilter, statusFilter]);

  // Grouped rows for Day & Custom Range tables
  const groupedDayOrCustomRows = useMemo(() => {
    if (selectedDepartmentId) {
      const dept = departments.find(
        (d) => String(d.pr_department_id) === String(selectedDepartmentId)
      );
      return [
        {
          deptName: dept?.pr_department_name || '',
          rows: displayedDayOrCustomRows,
        },
      ];
    }

    const grouped = new Map<string, EvaluatedAttendanceRow[]>();
    displayedDayOrCustomRows.forEach((row) => {
      const dName = row.deptName || 'Unassigned';
      if (!grouped.has(dName)) grouped.set(dName, []);
      grouped.get(dName)!.push(row);
    });

    const sortedDepts = Array.from(grouped.keys()).sort((a, b) => {
      if (a === 'Unassigned' || a === 'Other / Unassigned') return 1;
      if (b === 'Unassigned' || b === 'Other / Unassigned') return -1;
      return a.localeCompare(b);
    });

    return sortedDepts.map((deptName) => ({
      deptName,
      rows: grouped.get(deptName)!,
    }));
  }, [displayedDayOrCustomRows, selectedDepartmentId, departments]);

  // ───────────────────────────────────────────────────────────────────────────
  // 2) WEEK & MONTH AGGREGATED ROWS
  // ───────────────────────────────────────────────────────────────────────────
  const weekOrMonthRows = useMemo(() => {
    if (periodMode !== 'week' && periodMode !== 'month') return [];

    return activeMatchingEmployees.map((emp) => {
      const records = attendanceByEmployee.get(String(emp.pr_employee_id)) || [];
      const empDeptName = getEmpDepartmentName(emp);
      const summary = summarizeEmployeePeriod(
        records,
        dateRange.start,
        dateRange.end,
        empDeptName,
        companyHolidays,
        autoSundayWO
      );

      const totalHours = records.reduce(
        (sum, r) =>
          sum +
          calculateEffectiveWorkHours(
            r.workHours,
            r.checkIn,
            r.checkOut,
            r.punchRecords,
            r.attendanceDetail
          ),
        0
      );
      const totalPunches = records.reduce(
        (sum, r) => sum + parsePunchRecords(r.punchRecords, r.checkIn, r.checkOut).count,
        0
      );
      const otApplicable = records.some((r) => r.pr_ot_applicable === 'YES')
        ? 'YES'
        : records[0]?.pr_ot_applicable ?? emp.pr_ot_applicable;
      const totalOtMinutes = records.reduce((sum, r) => {
        const rResolved = resolveShiftTimes(
          r.punchRecords,
          r.checkIn,
          r.checkOut,
          isNightShiftRecord(r)
        );
        const rIn = rResolved.inTime !== '-' ? rResolved.inTime : r.checkIn || '-';
        const rOut = rResolved.outTime !== '-' ? rResolved.outTime : r.checkOut || '-';
        const rWorked = calculateEffectiveWorkHours(
          r.workHours,
          rIn,
          rOut,
          r.punchRecords,
          r.attendanceDetail
        );
        const rStatus = getRecordEffectiveStatus(
          r,
          r.date,
          empDeptName,
          companyHolidays,
          autoSundayWO
        );
        const backendWorkH = parseFloat(String(r.workHours ?? 0)) || 0;
        const workHoursRecomputed = Math.abs(rWorked - backendWorkH) > 0.005;
        const isManualOverride = String(r.attendanceDetail || '').includes('Manual OT Override');
        const rOtApplicable =
          r.pr_ot_applicable === undefined ||
          r.pr_ot_applicable === null ||
          r.pr_ot_applicable === 'YES';

        if (
          rOtApplicable &&
          !isManualOverride &&
          !workHoursRecomputed &&
          typeof r.eligibleOtMinutes === 'number' &&
          !Number.isNaN(r.eligibleOtMinutes)
        ) {
          const hasIn = rIn !== '-' && rIn !== '';
          const hasOut = rOut !== '-' && rOut !== '' && rOut !== rIn;
          const isMissed = String(rStatus || '').toUpperCase().includes('MISSED');
          if (!isMissed && hasIn && hasOut) {
            return sum + (r.eligibleOtMinutes > 0 ? r.eligibleOtMinutes : 0);
          }
          return sum;
        }

        const rowOtH = computeAttendanceRowOtHours({
          row: { ...emp, ...r },
          effCheckIn: rIn,
          effCheckOut: rOut,
          workedHours: rWorked,
          effectiveStatus: rStatus,
        });
        return sum + Math.round((Number(rowOtH) || 0) * 60);
      }, 0);
      const totalOtHours = totalOtMinutes / 60;

      return {
        ...emp,
        pr_department_name: empDeptName || emp.pr_department_name,
        pr_ot_applicable: otApplicable,
        totalDays: summary.totalDays,
        p: summary.pCount,
        a: summary.aCount,
        hd: summary.hdCount,
        w: summary.wCount,
        o: summary.oCount,
        h: summary.hCount,
        notMarked: summary.notMarked,
        hours: totalHours.toFixed(1),
        otHours: totalOtHours,
        totalPunches,
        records,
      };
    });
  }, [
    periodMode,
    activeMatchingEmployees,
    attendanceByEmployee,
    getEmpDepartmentName,
    dateRange.start,
    dateRange.end,
    companyHolidays,
    autoSundayWO,
    selectedCompany,
  ]);

  const groupedWeekOrMonthRows = useMemo(() => {
    if (selectedDepartmentId) {
      return [{ deptName: '', emps: weekOrMonthRows }];
    }
    const groups: { deptName: string; emps: WeekOrMonthRow[] }[] = [];
    departments.forEach((dept) => {
      const emps = weekOrMonthRows.filter(
        (emp) => String(emp.pr_department_id) === String(dept.pr_department_id)
      );
      if (emps.length > 0) {
        groups.push({ deptName: dept.pr_department_name, emps });
      }
    });
    const unknownEmps = weekOrMonthRows.filter(
      (emp) => !departments.some((d) => String(d.pr_department_id) === String(emp.pr_department_id))
    );
    if (unknownEmps.length > 0) {
      groups.push({ deptName: 'Other / Unassigned', emps: unknownEmps });
    }
    return groups;
  }, [weekOrMonthRows, departments, selectedDepartmentId]);

  // ───────────────────────────────────────────────────────────────────────────
  // 3) UNIFIED 7 KPI STATS (Total, Present, Half Day, Holidays & WO, Absent, Total OT, Punches)
  // ───────────────────────────────────────────────────────────────────────────
  const kpiStats = useMemo(() => {
    if (periodMode === 'week' || periodMode === 'month') {
      let present = 0;
      let absent = 0;
      let halfDay = 0;
      let holiday = 0;
      let weekOff = 0;
      let totalOtMins = 0;
      let totalPunches = 0;

      weekOrMonthRows.forEach((r) => {
        present += r.p || 0;
        absent += r.a || 0;
        halfDay += r.hd || 0;
        holiday += r.h || 0;
        weekOff += r.w || 0;
        totalOtMins += Math.round((Number(r.otHours) || 0) * 60);
        totalPunches += r.totalPunches || 0;
      });

      const otH = Math.floor(totalOtMins / 60);
      const otM = totalOtMins % 60;
      return {
        totalLabel: 'Total Employees',
        total: weekOrMonthRows.length,
        present,
        halfDay,
        holiday,
        weekOff,
        absent,
        otFormatted: `${otH}h ${String(otM).padStart(2, '0')}m`,
        totalPunches,
      };
    }

    let present = 0;
    let absent = 0;
    let halfDay = 0;
    let holiday = 0;
    let weekOff = 0;
    let totalOtMins = 0;
    let totalPunches = 0;

    sliceBeforeStatusFilter.forEach((row) => {
      const st = (row.effectiveStatus || '').toUpperCase();
      if (st === 'PRESENT') present++;
      else if (st === 'HALF_DAY') halfDay++;
      else if (st === 'ABSENT') absent++;
      else if (st === 'HOLIDAY' || st === 'H') holiday++;
      else if (st === 'WEEK_OFF' || st === 'WO' || st === 'WEEKOFF' || WEEK_OFF_KEYWORDS.includes(st)) {
        weekOff++;
      }

      if (row.otHours > 0) {
        totalOtMins += Math.round(row.otHours * 60);
      }
      totalPunches += row.parsedReportMode.count;
    });

    const otH = Math.floor(totalOtMins / 60);
    const otM = totalOtMins % 60;

    return {
      totalLabel: periodMode === 'day' ? 'Total Employees' : 'Total Records',
      total: sliceBeforeStatusFilter.length,
      present,
      halfDay,
      holiday,
      weekOff,
      absent,
      otFormatted: `${otH}h ${String(otM).padStart(2, '0')}m`,
      totalPunches,
    };
  }, [periodMode, weekOrMonthRows, sliceBeforeStatusFilter]);

  // ───────────────────────────────────────────────────────────────────────────
  // 4) DAILY SUMMARY MODAL DATA (works in Day mode or Custom single-day/Date-Wise)
  // ───────────────────────────────────────────────────────────────────────────
  const targetSummaryDate = useMemo(() => {
    if (periodMode === 'day') return selectedDate;
    if (periodMode === 'custom') {
      const d = currentDateStr || customStartDate;
      return d ? parseYMD(d) : new Date();
    }
    return selectedDate;
  }, [periodMode, selectedDate, currentDateStr, customStartDate]);

  const { dailySummary, dailySummaryCounts }: {
    dailySummary: DailySummaryData | null;
    dailySummaryCounts: { present: number; holiday: number; absent: number };
  } = useMemo(() => {
    if (periodMode === 'week' || periodMode === 'month') {
      return {
        dailySummary: null,
        dailySummaryCounts: { present: 0, holiday: 0, absent: 0 },
      };
    }

    const targetDateStr = format(targetSummaryDate, 'yyyy-MM-dd');
    const presentList: EmployeeItem[] = [];
    const absentList: EmployeeItem[] = [];
    const holidayList: EmployeeItem[] = [];
    let allPresentCount = 0;
    let allHolidayCount = 0;
    let allAbsentCount = 0;

    activeMatchingEmployees.forEach((emp) => {
      const recs = attendanceByEmployee.get(String(emp.pr_employee_id)) || [];
      const rec = recs.find((r) => getRecordDateStr(r.date) === targetDateStr);
      const empDeptName = getEmpDepartmentName(emp);
      const st = getRecordEffectiveStatus(
        rec,
        targetDateStr,
        empDeptName,
        companyHolidays,
        autoSundayWO
      ).toUpperCase();

      if (st === 'NOT_MARKED') return;

      const isMissedRec = (() => {
        if (!rec) return false;
        const rawSt = String(rec.status || '').toUpperCase().trim();
        if (
          [
            'HOLIDAY',
            'H',
            'WEEK_OFF',
            'WO',
            'WEEKOFF',
            'WEEKLY OFF',
            'WEEKLY_OFF',
            'LEAVE',
            'OD',
            'ON_DUTY',
            'NOT_MARKED',
          ].includes(rawSt) ||
          WEEK_OFF_KEYWORDS.includes(st)
        ) {
          return false;
        }
        if (st === 'PENDING') return true;
        const resolved = resolveShiftTimes(
          rec.punchRecords,
          rec.checkIn,
          rec.checkOut,
          isNightShiftRecord(rec)
        );
        const hasExplicitTags = hasExplicitDirectionInRecords(rec.punchRecords);
        const effIn =
          resolved.inTime !== '-'
            ? resolved.inTime
            : hasExplicitTags
              ? '-'
              : rec.checkIn && rec.checkIn !== '00:00:00' && rec.checkIn !== '-'
                ? rec.checkIn
                : '-';
        const effOut =
          resolved.outTime !== '-'
            ? resolved.outTime
            : hasExplicitTags
              ? '-'
              : rec.checkOut && rec.checkOut !== '00:00:00' && rec.checkOut !== '-'
                ? rec.checkOut
                : '-';
        const hasIn = effIn !== '-';
        const hasOut = effOut !== '-';
        const todaySummaryStr = format(new Date(), 'yyyy-MM-dd');
        const isTodayOrFutureRec = Boolean(targetDateStr && targetDateStr >= todaySummaryStr);
        if (isTodayOrFutureRec && hasIn && !hasOut) return false;
        return (!hasIn || !hasOut) && (hasIn || hasOut);
      })();

      const isPresentOrMissed = st === 'PRESENT' || st === 'HALF_DAY' || isMissedRec;

      if (isPresentOrMissed) allPresentCount += 1;
      else if (st === 'HOLIDAY' || st === 'H' || WEEK_OFF_KEYWORDS.includes(st)) allHolidayCount += 1;
      else if (st === 'ABSENT' || st === 'A') allAbsentCount += 1;
      else allHolidayCount += 1;

      if (statusFilter) {
        const matchesStatus = (() => {
          switch (statusFilter) {
            case 'PRESENT':
              return st === 'PRESENT' || isMissedRec;
            case 'HALF_DAY':
              return st === 'HALF_DAY';
            case 'ABSENT':
              return (st === 'ABSENT' || st === 'A') && !isMissedRec;
            case 'HOLIDAY_WO':
              return st === 'HOLIDAY' || st === 'H' || WEEK_OFF_KEYWORDS.includes(st);
            case 'OD':
              return st === 'OD' || st === 'ON_DUTY';
            case 'LEAVE':
              return (
                st === 'LEAVE' ||
                Boolean(rec?.leaveName) ||
                (!['PRESENT', 'ABSENT', 'A', 'HALF_DAY', 'HOLIDAY', 'H', 'WEEK_OFF', 'WO', 'WEEKOFF', 'OD', 'ON_DUTY', 'NOT_MARKED', 'PENDING'].includes(st) &&
                  !WEEK_OFF_KEYWORDS.includes(st))
              );
            case 'MISSED':
              return isMissedRec;
            default:
              return true;
          }
        })();
        if (!matchesStatus) return;
      }

      const item = { ...emp, status: isMissedRec ? 'PRESENT' : st };
      if (isPresentOrMissed) presentList.push(item);
      else if (st === 'HOLIDAY' || st === 'H' || WEEK_OFF_KEYWORDS.includes(st)) holidayList.push(item);
      else if (st === 'ABSENT' || st === 'A') absentList.push(item);
      else holidayList.push(item);
    });

    const deptSummaries: DailySummaryData['departments'] = [];
    departments.forEach((dept) => {
      const dId = String(dept.pr_department_id);
      const p = presentList.filter((e) => String(e.pr_department_id) === dId);
      const h = holidayList.filter((e) => String(e.pr_department_id) === dId);
      const a = absentList.filter((e) => String(e.pr_department_id) === dId);
      if (p.length > 0 || h.length > 0 || a.length > 0) {
        deptSummaries.push({
          deptId: dId,
          deptName: dept.pr_department_name,
          present: p,
          holiday: h,
          absent: a,
        });
      }
    });

    const deptIds = new Set(departments.map((d) => String(d.pr_department_id)));
    const uP = presentList.filter((e) => !deptIds.has(String(e.pr_department_id)));
    const uH = holidayList.filter((e) => !deptIds.has(String(e.pr_department_id)));
    const uA = absentList.filter((e) => !deptIds.has(String(e.pr_department_id)));
    if (uP.length > 0 || uH.length > 0 || uA.length > 0) {
      deptSummaries.push({
        deptId: 'unassigned',
        deptName: 'Other / Unassigned',
        present: uP,
        holiday: uH,
        absent: uA,
      });
    }

    return {
      dailySummary: {
        overall: { present: presentList, holiday: holidayList, absent: absentList },
        departments: deptSummaries,
      },
      dailySummaryCounts: {
        present: allPresentCount,
        holiday: allHolidayCount,
        absent: allAbsentCount,
      },
    };
  }, [
    periodMode,
    targetSummaryDate,
    activeMatchingEmployees,
    attendanceByEmployee,
    getEmpDepartmentName,
    companyHolidays,
    autoSundayWO,
    departments,
    statusFilter,
  ]);

  // Floating horizontal scrollbar sync
  const {
    tableScrollRef: recordsTableScrollRef,
    bottomScrollRef,
    canScrollLeft: canScrollRecordsLeft,
    canScrollRight: canScrollRecordsRight,
    barInfo: bottomBarInfo,
    scrollLeft: scrollRecordsLeft,
    scrollRight: scrollRecordsRight,
    handleTableScroll,
    handleBottomScroll,
  } = useFloatingHorizontalScroll(
    true,
    `${periodMode}:${effectiveTableDensity}:${customViewMode}:${loading}:${displayedDayOrCustomRows.length}:${weekOrMonthRows.length}:${expandedEmployeeId ?? ''}:${currentDateStr}`
  );

  // Fixed table heading when scrolling the outer page (cards above scroll away, only <thead> stays fixed)
  const tableHeadRef = useRef<HTMLTableSectionElement>(null);
  const stickyHeaderScrollRef = useRef<HTMLDivElement>(null);
  const stickyHeaderTableRef = useRef<HTMLTableElement>(null);
  const [stickyHeader, setStickyHeader] = useState<{
    visible: boolean;
    top: number;
    left: number;
    width: number;
    tableWidth: number;
  }>({ visible: false, top: 0, left: 0, width: 0, tableWidth: 0 });

  useEffect(() => {
    const updateStickyHeader = () => {
      const tableContainer = recordsTableScrollRef.current;
      const theadEl = tableHeadRef.current;
      const tableEl = theadEl?.closest('table');
      if (!tableContainer || !theadEl || !tableEl) {
        setStickyHeader((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }

      const mainEl = document.getElementById('main-content');
      const stickyTop = mainEl ? Math.max(0, mainEl.getBoundingClientRect().top) : 0;
      const theadRect = theadEl.getBoundingClientRect();
      const tableRect = tableEl.getBoundingClientRect();
      const containerRect = tableContainer.getBoundingClientRect();

      const shouldShow =
        theadRect.top < stickyTop &&
        tableRect.bottom > stickyTop + theadRect.height + 8 &&
        containerRect.width > 0;

      if (!shouldShow) {
        setStickyHeader((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }

      setStickyHeader((prev) =>
        prev.visible &&
        Math.abs(prev.top - stickyTop) < 1 &&
        Math.abs(prev.left - containerRect.left) < 1 &&
        Math.abs(prev.width - containerRect.width) < 1 &&
        Math.abs(prev.tableWidth - tableRect.width) < 1
          ? prev
          : {
              visible: true,
              top: stickyTop,
              left: containerRect.left,
              width: containerRect.width,
              tableWidth: tableRect.width,
            }
      );

      if (stickyHeaderScrollRef.current) {
        stickyHeaderScrollRef.current.scrollLeft = tableContainer.scrollLeft;
      }
    };

    let rafId = 0;
    const onScrollOrResize = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        updateStickyHeader();
      });
    };

    updateStickyHeader();
    const mainEl = document.getElementById('main-content');
    const tableContainer = recordsTableScrollRef.current;
    window.addEventListener('scroll', onScrollOrResize, { passive: true });
    window.addEventListener('resize', onScrollOrResize);
    mainEl?.addEventListener('scroll', onScrollOrResize, { passive: true });
    tableContainer?.addEventListener('scroll', onScrollOrResize, { passive: true });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(onScrollOrResize);
      if (mainEl) ro.observe(mainEl);
      if (tableContainer) ro.observe(tableContainer);
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', onScrollOrResize);
      window.removeEventListener('resize', onScrollOrResize);
      mainEl?.removeEventListener('scroll', onScrollOrResize);
      tableContainer?.removeEventListener('scroll', onScrollOrResize);
      ro?.disconnect();
    };
  }, [
    recordsTableScrollRef,
    periodMode,
    effectiveTableDensity,
    customViewMode,
    loading,
    displayedDayOrCustomRows.length,
    weekOrMonthRows.length,
    expandedEmployeeId,
    currentDateStr,
  ]);

  useEffect(() => {
    if (!stickyHeader.visible || !tableHeadRef.current || !stickyHeaderTableRef.current) return;
    const sourceThead = tableHeadRef.current;
    const targetTable = stickyHeaderTableRef.current;
    const clonedThead = sourceThead.cloneNode(true) as HTMLTableSectionElement;
    const sourceThs = sourceThead.querySelectorAll('th');
    const clonedThs = clonedThead.querySelectorAll('th');
    sourceThs.forEach((th, idx) => {
      const clonedTh = clonedThs[idx];
      if (!clonedTh) return;
      const w = `${th.getBoundingClientRect().width}px`;
      clonedTh.style.width = w;
      clonedTh.style.minWidth = w;
      clonedTh.style.maxWidth = w;
    });
    targetTable.replaceChildren(clonedThead);
    if (stickyHeaderScrollRef.current && recordsTableScrollRef.current) {
      stickyHeaderScrollRef.current.scrollLeft = recordsTableScrollRef.current.scrollLeft;
    }
  }, [
    stickyHeader.visible,
    stickyHeader.tableWidth,
    recordsTableScrollRef,
    periodMode,
    effectiveTableDensity,
    dateRange.start,
    dateRange.end,
  ]);

  // Handlers
  const handleSwitchPeriod = (nextMode: PeriodMode) => {
    if (nextMode === periodMode) return;
    setExpandedEmployeeId(null);
    if (nextMode === 'custom') {
      setCustomStartDate(dateRange.start);
      setCustomEndDate(dateRange.end);
      setCurrentDateIndex(0);
    }
    setPeriodMode(nextMode);
  };

  const handlePrevPeriod = () => {
    if (periodMode === 'day') setSelectedDate((prev) => subDays(prev, 1));
    else if (periodMode === 'week') setSelectedDate((prev) => subWeeks(prev, 1));
    else if (periodMode === 'month') setSelectedDate((prev) => subMonths(prev, 1));
    setExpandedEmployeeId(null);
  };

  const handleNextPeriod = () => {
    if (periodMode === 'day') setSelectedDate((prev) => addDays(prev, 1));
    else if (periodMode === 'week') setSelectedDate((prev) => addWeeks(prev, 1));
    else if (periodMode === 'month') setSelectedDate((prev) => addMonths(prev, 1));
    setExpandedEmployeeId(null);
  };

  const handleEmployeeSelect = (empId: string) => {
    setSelectedEmployeeId(empId);
    setEmployeeSearchTerm('');
    setIsEmployeeDropdownOpen(false);
    setCurrentDateIndex(0);
    if (periodMode === 'custom') {
      fetchAttendance({ employeeId: empId });
    }
  };

  const handleResetFilters = () => {
    const today = format(new Date(), 'yyyy-MM-dd');
    setSelectedDepartmentId('');
    setSelectedSubdepartmentId('');
    setSelectedDesignationId('');
    setSelectedEmployeeId('');
    setEmployeeSearchTerm('');
    setIsEmployeeDropdownOpen(false);
    setStatusFilter('');
    setSelectedDate(new Date());
    setCustomStartDate(today);
    setCustomEndDate(today);
    setCurrentDateIndex(0);
    if (periodMode === 'custom') {
      fetchAttendance({
        startDate: today,
        endDate: today,
        employeeId: '',
        departmentId: '',
        subdepartmentId: '',
        designationId: '',
      });
    }
  };

  useEffect(() => {
    if (loading || !pendingRestoreScrollRef.current) return;
    if ((periodMode === 'week' || periodMode === 'month') && employees.length === 0) return;

    const pending = pendingRestoreScrollRef.current;
    pendingRestoreScrollRef.current = null;

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const mainEl = document.getElementById('main-content');
        if (mainEl && pending.mainScrollTop > 0) {
          mainEl.scrollTop = pending.mainScrollTop;
        }
        if (recordsTableScrollRef.current && pending.tableScrollLeft > 0) {
          recordsTableScrollRef.current.scrollLeft = pending.tableScrollLeft;
        }
        if (monthLogScrollRef.current && pending.monthLogScrollTop > 0) {
          monthLogScrollRef.current.scrollTop = pending.monthLogScrollTop;
        }
      });
    });
  }, [loading, employees.length, periodMode, expandedEmployeeId, recordsTableScrollRef]);

  // Smoothly bring clicked employee row to the top (right below the table header) when expanded in Month view
  useEffect(() => {
    if (periodMode !== 'month' || expandedEmployeeId == null) return;
    if (pendingScrollToExpandedRef.current !== expandedEmployeeId) return;
    pendingScrollToExpandedRef.current = null;

    const targetId = String(expandedEmployeeId);
    let raf1 = 0;
    let raf2 = 0;

    raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        const rowEl = monthEmployeeRowRefs.current.get(targetId);
        if (!rowEl || !rowEl.isConnected) return;

        const mainEl = document.getElementById('main-content');
        if (!mainEl) {
          rowEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }

        const mainRect = mainEl.getBoundingClientRect();
        const rowRect = rowEl.getBoundingClientRect();
        const theadHeight = tableHeadRef.current
          ? tableHeadRef.current.getBoundingClientRect().height
          : 0;
        const targetScrollTop = Math.max(
          0,
          mainEl.scrollTop + (rowRect.top - (mainRect.top + theadHeight))
        );
        mainEl.scrollTo({ top: targetScrollTop, behavior: 'smooth' });
      });
    });

    return () => {
      if (raf1) cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [expandedEmployeeId, periodMode]);

  const saveReturnState = () => {
    if (typeof window === 'undefined') return;
    try {
      const mainEl = document.getElementById('main-content');
      sessionStorage.setItem(
        'attendance_records_return_state',
        JSON.stringify({
          periodMode,
          tableDensity,
          selectedDate: format(selectedDate, 'yyyy-MM-dd'),
          customStartDate,
          customEndDate,
          currentDateIndex,
          selectedCompanyId,
          selectedDepartmentId,
          selectedSubdepartmentId,
          selectedDesignationId,
          selectedEmployeeId,
          employeeSearchTerm,
          statusFilter,
          includeUnmarkedInDay,
          includeUnmarkedInCustom,
          showFiltersPanel,
          expandedEmployeeId,
          mainScrollTop: mainEl?.scrollTop || 0,
          tableScrollLeft: recordsTableScrollRef.current?.scrollLeft || 0,
          monthLogScrollTop: monthLogScrollRef.current?.scrollTop || 0,
          savedAt: Date.now(),
        })
      );
    } catch {
      // Ignore storage quota errors
    }
  };

  const handleEdit = (employeeId: string | number, date?: string) => {
    saveReturnState();
    const params = new URLSearchParams();
    params.append('employeeId', String(employeeId));
    if (selectedCompanyId) params.append('companyId', selectedCompanyId);
    params.append('date', date || dateRange.start);
    router.push(`/attendance_manual_entry?${params.toString()}`);
  };

  const handleKpiClick = (targetFilter: StatusFilterValue) => {
    if (periodMode === 'week' || periodMode === 'month') return;
    setStatusFilter((prev) => (prev === targetFilter ? '' : targetFilter));
  };

  // Helper to build a styled department-grouped Excel worksheet
  const buildDepartmentGroupedExcelSheet = (
    XLSX: Awaited<ReturnType<typeof loadStyledXlsx>>,
    headers: string[],
    groups: { deptLabel: string; countLabel: string; rows: (string | number)[][] }[]
  ) => {
    const aoa: (string | number)[][] = [headers];
    const bannerRowIndices = new Set<number>();
    const merges: { s: { r: number; c: number }; e: { r: number; c: number } }[] = [];
    const colWidths = headers.map((h) => Math.max(h.length + 4, 12));

    for (const group of groups) {
      if (group.rows.length === 0) continue;
      if (group.deptLabel) {
        const bannerRowIdx = aoa.length;
        bannerRowIndices.add(bannerRowIdx);
        const bannerText = `${group.deptLabel} (${group.countLabel})`;
        const bannerRow: (string | number)[] = [bannerText, ...Array(headers.length - 1).fill('')];
        aoa.push(bannerRow);
        if (headers.length > 1) {
          merges.push({ s: { r: bannerRowIdx, c: 0 }, e: { r: bannerRowIdx, c: headers.length - 1 } });
        }
      }
      for (const row of group.rows) {
        aoa.push(row);
        row.forEach((cell, cIdx) => {
          const len = String(cell ?? '').length + 3;
          if (len > colWidths[cIdx]) {
            colWidths[cIdx] = Math.min(len, 42);
          }
        });
      }
    }

    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = colWidths.map((wch) => ({ wch }));
    if (merges.length > 0) {
      ws['!merges'] = merges;
    }

    const borderAll = {
      top: { style: 'thin', color: { rgb: 'CBD5E1' } },
      bottom: { style: 'thin', color: { rgb: 'CBD5E1' } },
      left: { style: 'thin', color: { rgb: 'CBD5E1' } },
      right: { style: 'thin', color: { rgb: 'CBD5E1' } },
    };

    for (let c = 0; c < headers.length; c++) {
      const addr = XLSX.utils.encode_cell({ r: 0, c });
      if (ws[addr]) {
        ws[addr].s = {
          font: { bold: true, sz: 11, color: { rgb: 'FFFFFF' } },
          fill: { fgColor: { rgb: '1E3A8A' } },
          alignment: { vertical: 'center', horizontal: 'center' },
          border: borderAll,
        };
      }
    }

    let dataRowCounter = 0;
    for (let r = 1; r < aoa.length; r++) {
      const isBanner = bannerRowIndices.has(r);
      if (!isBanner) dataRowCounter++;
      const fillRgb = isBanner ? 'DBEAFE' : dataRowCounter % 2 === 0 ? 'F8FAFC' : 'FFFFFF';
      for (let c = 0; c < headers.length; c++) {
        const addr = XLSX.utils.encode_cell({ r, c });
        if (ws[addr]) {
          ws[addr].s = isBanner
            ? {
                font: { bold: true, sz: 11, color: { rgb: '1E3A8A' } },
                fill: { fgColor: { rgb: fillRgb } },
                alignment: { vertical: 'center', horizontal: 'left' },
                border: borderAll,
              }
            : {
                font: { sz: 10, color: { rgb: '0F172A' } },
                fill: { fgColor: { rgb: fillRgb } },
                alignment: { vertical: 'center', horizontal: c === 0 ? 'center' : 'left' },
                border: borderAll,
              };
        }
      }
    }

    return ws;
  };

  // Excel Exports (Current View + Full 20-Column Report)
  const handleDownloadCurrentViewExcel = async () => {
    setShowExportMenu(false);
    const XLSX = await loadStyledXlsx();
    const companyName = selectedCompany?.pr_company_name || 'Attendance';
    const selectedDeptName = selectedDepartmentId
      ? departments.find((d) => String(d.pr_department_id) === String(selectedDepartmentId))
          ?.pr_department_name || 'Selected Department'
      : '';

    if (periodMode === 'week' || periodMode === 'month') {
      if (weekOrMonthRows.length === 0) {
        await showAlert('No records to download', 'info');
        return;
      }
      const headers = [
        'S.No',
        'Employee ID',
        'Name',
        'Department',
        'Total Days',
        'Present',
        'Absent',
        'Half Day',
        'Weekly Off',
        'Holiday',
        ...(periodMode === 'month' ? ['Total Punches'] : []),
        'Total Hours',
        'OT Hours',
      ];
      let sNo = 1;
      const groups = groupedWeekOrMonthRows
        .filter((g) => g.emps.length > 0)
        .map((group) => {
          const deptLabel = group.deptName || selectedDeptName || 'Unassigned';
          return {
            deptLabel,
            countLabel: `${group.emps.length} ${group.emps.length === 1 ? 'employee' : 'employees'}`,
            rows: group.emps.map((row) => [
              sNo++,
              row.pr_employee_id || '-',
              getEmployeeDisplayName(row, row.pr_name || '-'),
              deptLabel,
              row.totalDays ?? '-',
              row.p ?? 0,
              row.a ?? 0,
              row.hd ?? 0,
              row.w ?? 0,
              row.o ?? 0,
              ...(periodMode === 'month' ? [row.totalPunches || 0] : []),
              `${row.hours || 0}h`,
              row.pr_ot_applicable !== undefined &&
              row.pr_ot_applicable !== null &&
              row.pr_ot_applicable !== 'YES'
                ? 'Not Assigned'
                : Number(row.otHours || 0) > 0
                  ? formatDecimalHours(row.otHours, true)
                  : '-',
            ]),
          };
        });

      const ws = buildDepartmentGroupedExcelSheet(XLSX, headers, groups);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, `${periodMode.toUpperCase()} Summary`);
      XLSX.writeFile(
        wb,
        `${companyName}_${periodMode}_Attendance_${format(selectedDate, 'yyyy-MM-dd')}.xlsx`
      );
      return;
    }

    if (effectiveTableDensity === 'detailed') {
      await handleDownloadDetailedExcel();
      return;
    }

    // Simple Day / Custom Excel (department-wise)
    if (displayedDayOrCustomRows.length === 0) {
      await showAlert('No records to download', 'info');
      return;
    }
    const headers = [
      'S.No',
      'Employee ID',
      'Name',
      'Department',
      ...(showDateColumn ? ['Date'] : []),
      'Status',
      'In time',
      'Out time',
      'Total In time',
      'OT Hours',
      'Punch Records',
      'Remarks',
    ];
    let sNo = 1;
    const groups = groupedDayOrCustomRows
      .filter((g) => g.rows.length > 0)
      .map((group) => {
        const deptLabel = group.deptName || selectedDeptName || 'Unassigned';
        return {
          deptLabel,
          countLabel: `${group.rows.length} ${group.rows.length === 1 ? 'record' : 'records'}`,
          rows: group.rows.map((row) => {
            const p = row.parsedRecordsMode;
            let punchStr = '-';
            if (p.count > 0) {
              if (p.dateGroups.length > 1) {
                punchStr = p.dateGroups
                  .map(
                    (g) =>
                      `${g.date}: ${g.punches.map((pt) => `${pt.time}${pt.tag ? ` (${pt.tag})` : ''}`).join(', ')}`
                  )
                  .join(' | ');
              } else {
                punchStr = p.punches
                  .map((pt) => `${pt.time}${pt.tag ? ` (${pt.tag})` : ''}`)
                  .join(', ');
              }
            }
            return [
              sNo++,
              row.displayEmpId,
              row.displayName,
              deptLabel,
              ...(showDateColumn ? [formatDisplayDate(row.dateStr)] : []),
              row.effectiveStatus || '-',
              row.hasIn ? formatTime24Short(row.inTime) : '-',
              row.hasOut ? formatTime24Short(row.outTime) : '-',
              formatDecimalHours(row.workedHoursRecords, true),
              !row.otApplicable
                ? 'Not Assigned'
                : row.otHours > 0
                  ? formatDecimalHours(row.otHours, true)
                  : '-',
              punchStr,
              row.remarks || '-',
            ];
          }),
        };
      });

    const ws = buildDepartmentGroupedExcelSheet(XLSX, headers, groups);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Attendance');
    XLSX.writeFile(wb, `${companyName}_${periodMode}_Attendance_${dateRange.start}.xlsx`);
  };

  const handleDownloadDetailedExcel = async () => {
    setShowExportMenu(false);
    const XLSX = await loadStyledXlsx();
    const selectedDeptName = selectedDepartmentId
      ? departments.find((d) => String(d.pr_department_id) === String(selectedDepartmentId))
          ?.pr_department_name || 'Selected Department'
      : '';

    const hasGroupedRows = groupedDayOrCustomRows.some((g) => g.rows.length > 0);
    if (!hasGroupedRows && attendance.length === 0) {
      await showAlert('No attendance records to download', 'info');
      return;
    }

    const headers = [
      'ID',
      'Employee ID',
      'Employee',
      'Department',
      'Company ID',
      'Date',
      'Check In',
      'Check Out',
      'Punch Records',
      'Work Hours',
      'Full Day Hours',
      'OT Hours',
      'Status',
      'Late Count',
      'Early Exit Count',
      'Penalty Days',
      'Attendance Detail',
    ];

    const mapDetailedRow = (
      item: {
        raw: (typeof attendance)[number];
        displayEmpId: string | number;
        displayName: string;
        dateStr: string;
        inTime: string;
        outTime: string;
        hasIn: boolean;
        hasOut: boolean;
        workedHoursReport: string;
        otHours: number;
        otApplicable: boolean;
        effectiveStatus: string;
        isLate: boolean | string;
        isEarlyExit: boolean | string;
        insideOutside: { inside: string; outside: string };
        remarks: string;
        currentLateCount?: number | null;
        currentEarlyExitCount?: number | null;
        penaltyDays?: number;
      },
      deptLabel: string,
      idx: number
    ): (string | number)[] => {
      const r = item.raw;
      let detailText = item.remarks || '-';
      if (r.shiftStart && r.shiftEnd) {
        detailText += ` (Shift: ${formatTime12h(String(r.shiftStart))} - ${formatTime12h(String(r.shiftEnd))})`;
      }
      return [
        r.pr_attendance_id ?? idx + 1,
        item.displayEmpId,
        item.displayName,
        deptLabel,
        r.pr_company_id || selectedCompanyId || '-',
        formatDisplayDate(item.dateStr),
        formatTime12h(item.inTime),
        formatTime12h(item.outTime),
        formatPunchRecordsText(r.punchRecords, r.checkIn, r.checkOut, item.dateStr),
        formatDecimalHours(item.workedHoursReport),
        r.pr_full_day_hours || '-',
        !item.otApplicable
          ? 'Not Assigned'
          : !item.hasIn || !item.hasOut || String(item.effectiveStatus).includes('MISSED')
            ? '-'
            : item.otHours > 0
              ? formatDecimalHours(item.otHours)
              : '-',
        String(item.effectiveStatus || 'ABSENT').replace('_', ' '),
        item.currentLateCount !== null && item.currentLateCount !== undefined
          ? item.currentLateCount
          : r.pr_late_occurrence_count !== null && r.pr_late_occurrence_count !== undefined && r.pr_late_occurrence_count !== ''
            ? r.pr_late_occurrence_count
            : '-',
        item.currentEarlyExitCount !== null && item.currentEarlyExitCount !== undefined
          ? item.currentEarlyExitCount
          : r.pr_early_exit_occurrence_count !== null && r.pr_early_exit_occurrence_count !== undefined && r.pr_early_exit_occurrence_count !== ''
            ? r.pr_early_exit_occurrence_count
            : '-',
        (item.penaltyDays ?? Number(r.pr_penalty_days || 0)) > 0
          ? Number(item.penaltyDays ?? r.pr_penalty_days).toFixed(2)
          : 0,
        detailText,
      ];
    };

    let groups: { deptLabel: string; countLabel: string; rows: (string | number)[][] }[] = [];
    if (hasGroupedRows) {
      let idx = 0;
      groups = groupedDayOrCustomRows
        .filter((g) => g.rows.length > 0)
        .map((group) => {
          const deptLabel = group.deptName || selectedDeptName || 'Unassigned';
          return {
            deptLabel,
            countLabel: `${group.rows.length} ${group.rows.length === 1 ? 'record' : 'records'}`,
            rows: group.rows.map((item) => mapDetailedRow(item, deptLabel, idx++)),
          };
        });
    } else {
      const fallbackByDept = new Map<string, (typeof attendance)[number][]>();
      attendance.forEach((row) => {
        const dName = getEmpDepartmentName(row) || row.pr_department_name || 'Unassigned';
        if (!fallbackByDept.has(dName)) fallbackByDept.set(dName, []);
        fallbackByDept.get(dName)!.push(row);
      });
      let idx = 0;
      groups = Array.from(fallbackByDept.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([deptLabel, deptRows]) => ({
          deptLabel,
          countLabel: `${deptRows.length} ${deptRows.length === 1 ? 'record' : 'records'}`,
          rows: deptRows.map((row) => {
            const item = {
              raw: row,
              displayEmpId: getDisplayEmployeeId(row),
              displayName: getEmployeeDisplayName(row, `Emp #${getDisplayEmployeeId(row)}`),
              dateStr: getRecordDateStr(row.date),
              inTime: row.checkIn || '-',
              outTime: row.checkOut || '-',
              hasIn: Boolean(row.checkIn && row.checkIn !== '-' && row.checkIn !== '00:00:00'),
              hasOut: Boolean(row.checkOut && row.checkOut !== '-' && row.checkOut !== '00:00:00'),
              workedHoursReport: String(row.workHours || 0),
              otHours: computeRowOtHours(row, parseFloat(String(row.workHours ?? '')) || 0, row.status || undefined),
              otApplicable:
                row.pr_ot_applicable === undefined ||
                row.pr_ot_applicable === null ||
                row.pr_ot_applicable === 'YES',
              effectiveStatus: row.status || 'ABSENT',
              isLate:
                row.pr_is_late === 1 ||
                Boolean(row.attendanceDetail && String(row.attendanceDetail).includes('[LATE]')),
              isEarlyExit:
                row.pr_is_early_exit === 1 ||
                Boolean(row.attendanceDetail && String(row.attendanceDetail).includes('[EARLY EXIT]')),
              insideOutside: calculateInsideOutsideTime(row.punchRecords, row.checkIn, row.checkOut),
              remarks: row.attendanceDetail || '-',
            };
            return mapDetailedRow(item, deptLabel, idx++);
          }),
        }));
    }

    const ws = buildDepartmentGroupedExcelSheet(XLSX, headers, groups);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Attendance Records');
    XLSX.writeFile(wb, `Attendance_Complete_${dateRange.start}_to_${dateRange.end}.xlsx`);
  };

  // PDF Exports
  const handleDownloadDetailedPDF = async () => {
    setShowExportMenu(false);
    if (!selectedCompanyId) {
      await showAlert('Please select a company first', 'warning');
      return;
    }
    if (attendance.length === 0 && employees.length === 0) {
      await showAlert('No attendance records to download', 'info');
      return;
    }
    try {
      const { downloadCustomAttendancePDF } = await import(
        '@/app/attendance/attendance-pdf-generator'
      );
      await downloadCustomAttendancePDF({
        companyId: selectedCompanyId,
        startDate: dateRange.start,
        endDate: dateRange.end,
        employeeId: selectedEmployeeId,
        departmentId: selectedDepartmentId,
        subdepartmentId: selectedSubdepartmentId,
        showAlert,
      });
    } catch (err: unknown) {
      console.error(err);
      const message = err instanceof Error ? err.message : 'Unknown error';
      await showAlert('Failed to generate custom PDF: ' + message, 'error');
    }
  };

  const handleDownloadSummaryPDF = async () => {
    setShowExportMenu(false);
    if (!dailySummary) return;
    const { jsPDF, autoTable } = await loadJsPdf();

    const companyName = selectedCompany?.pr_company_name || 'Attendance';
    const reportDateStr = format(targetSummaryDate, 'dd MMM yyyy');
    const safeCompanyName = companyName.replace(/[<>:"/\\|?*]+/g, '_').trim() || 'Attendance';
    const hasPresent = dailySummary.overall.present.length > 0;
    const hasAbsent = dailySummary.overall.absent.length > 0;
    const hasHoliday = dailySummary.overall.holiday.length > 0;
    const isPresentOnly =
      statusFilter === 'PRESENT' || (hasPresent && !hasAbsent && !hasHoliday);
    const isAbsentOnly =
      statusFilter === 'ABSENT' || (!hasPresent && hasAbsent && !hasHoliday);
    const isHolidayOnly =
      statusFilter === 'HOLIDAY_WO' ||
      statusFilter === 'HOLIDAY' ||
      statusFilter === 'WEEK_OFF' ||
      (!hasPresent && !hasAbsent && hasHoliday);
    const summarySlug = isPresentOnly
      ? 'Present_Summary'
      : isAbsentOnly
        ? 'Absent_Summary'
        : isHolidayOnly
          ? 'Holiday_Summary'
          : 'Present_Absent_Summary';
    const summaryHeading = isPresentOnly
      ? 'Daily Present Summary'
      : isAbsentOnly
        ? 'Daily Absent Summary'
        : isHolidayOnly
          ? 'Daily Holiday Summary'
          : 'Daily Attendance Summary';
    const fileName = `${safeCompanyName}_${summarySlug}_${format(targetSummaryDate, 'yyyy-MM-dd')}`;
    const doc = new jsPDF('p', 'mm', 'a4');

    doc.setFontSize(18);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(31, 41, 55);
    doc.text(`${companyName}`, 14, 15);

    doc.setFontSize(14);
    doc.setFont('helvetica', 'normal');
    doc.text(`${summaryHeading} - ${reportDateStr}`, 14, 22);

    doc.setFontSize(10);
    doc.setTextColor(107, 114, 128);
    doc.text(`Generated: ${format(new Date(), 'dd MMM yyyy HH:mm')}`, 14, 27);

    autoTable(doc, {
      head: [['Total Employees', 'Present Count', 'Holiday / Off', 'Absent Count']],
      body: [
        [
          String(
            dailySummaryCounts.present +
              dailySummaryCounts.holiday +
              dailySummaryCounts.absent
          ),
          String(dailySummaryCounts.present),
          String(dailySummaryCounts.holiday),
          String(dailySummaryCounts.absent),
        ],
      ],
      startY: 32,
      theme: 'grid',
      styles: { fontSize: 10, halign: 'center' },
      headStyles: { fillColor: [59, 130, 246] },
    });

    let yPos = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 12;

    const pageHeight = doc.internal.pageSize.getHeight();
    const bottomMargin = 14;
    const maxY = pageHeight - bottomMargin;
    const cardHeight = 96;

    const drawEmployeeGrid = (title: string, employeesList: EmployeeItem[], startY: number) => {
      const neededStartHeight = employeesList.length === 0 ? 14 : 6 + cardHeight;
      if (startY + neededStartHeight > maxY) {
        doc.addPage();
        startY = 20;
      }
      doc.setFontSize(14);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(31, 41, 55);
      doc.text(title, 14, startY);

      if (employeesList.length === 0) {
        doc.setFontSize(9);
        doc.setFont('helvetica', 'italic');
        doc.setTextColor(156, 163, 175);
        doc.text('None', 14, startY + 6);
        return startY + 14;
      }

      let currentY = startY + 6;
      employeesList.forEach((emp) => {
        if (currentY + cardHeight > maxY) {
          doc.addPage();
          currentY = 20;
          doc.setFontSize(14);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(31, 41, 55);
          doc.text(`${title} (Cont.)`, 14, currentY);
          currentY += 8;
        }

        const cardX = 14;
        const cardWidth = 182;
        doc.setDrawColor(209, 240, 224);
        doc.setLineWidth(0.6);
        doc.setFillColor(255, 255, 255);
        doc.roundedRect(cardX, currentY, cardWidth, cardHeight, 5, 5, 'FD');

        const badgeText = (
          emp.pr_subcategory_name ||
          emp.pr_department_name ||
          'EMPLOYEE'
        ).toUpperCase();
        doc.setFontSize(8);
        doc.setFont('helvetica', 'bold');
        const badgeWidth = Math.max(doc.getTextWidth(badgeText) + 8, 20);
        doc.setFillColor(238, 242, 255);
        doc.setDrawColor(224, 231, 255);
        doc.setLineWidth(0.3);
        doc.roundedRect(cardX + 12, currentY + 10, badgeWidth, 6.5, 2, 2, 'FD');
        doc.setTextColor(79, 70, 229);
        doc.text(badgeText, cardX + 12 + badgeWidth / 2, currentY + 14.5, { align: 'center' });

        doc.setFontSize(15);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(17, 24, 39);
        doc.text(getEmployeeDisplayName(emp).toUpperCase(), cardX + 12, currentY + 42);

        doc.setFontSize(11);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(107, 114, 128);
        doc.text(`ID: ${emp.pr_employee_id || ''}`, cardX + 12, currentY + 62);

        const photoWidth = 62;
        const photoHeight = 76;
        const photoX = cardX + cardWidth - photoWidth - 12;
        const photoY = currentY + (cardHeight - photoHeight) / 2;

        if (emp.pr_photo) {
          try {
            const base64Data = String(emp.pr_photo).startsWith('data:image/')
              ? emp.pr_photo
              : `data:image/jpeg;base64,${emp.pr_photo}`;
            let imgFormat = 'JPEG';
            if (base64Data.startsWith('data:image/png')) imgFormat = 'PNG';
            else if (base64Data.startsWith('data:image/webp')) imgFormat = 'WEBP';
            doc.setDrawColor(229, 231, 235);
            doc.setLineWidth(0.4);
            doc.rect(photoX - 0.5, photoY - 0.5, photoWidth + 1, photoHeight + 1, 'S');
            doc.addImage(base64Data, imgFormat, photoX, photoY, photoWidth, photoHeight);
          } catch {
            doc.setFillColor(243, 244, 246);
            doc.setDrawColor(229, 231, 235);
            doc.rect(photoX, photoY, photoWidth, photoHeight, 'FD');
            doc.setFontSize(14);
            doc.setTextColor(156, 163, 175);
            const initials = `${emp.pr_first_name?.charAt(0) || ''}${emp.pr_last_name?.charAt(0) || ''}`;
            doc.text(initials, photoX + photoWidth / 2, photoY + photoHeight / 2, {
              align: 'center',
              baseline: 'middle',
            });
          }
        } else {
          doc.setFillColor(243, 244, 246);
          doc.setDrawColor(229, 231, 235);
          doc.rect(photoX, photoY, photoWidth, photoHeight, 'FD');
          doc.setFontSize(16);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(156, 163, 175);
          const initials = `${emp.pr_first_name?.charAt(0) || ''}${emp.pr_last_name?.charAt(0) || ''}`;
          doc.text(initials, photoX + photoWidth / 2, photoY + photoHeight / 2, {
            align: 'center',
            baseline: 'middle',
          });
        }

        currentY += cardHeight + 12;
      });

      return currentY;
    };

    if (dailySummary.overall.present.length > 0 || !statusFilter) {
      yPos = drawEmployeeGrid(
        `Present Employees (${dailySummary.overall.present.length})`,
        dailySummary.overall.present,
        yPos
      );
    }
    if (dailySummary.overall.holiday.length > 0) {
      yPos = drawEmployeeGrid(
        `Holiday / Off (${dailySummary.overall.holiday.length})`,
        dailySummary.overall.holiday,
        yPos
      );
    }
    if (dailySummary.overall.absent.length > 0 || !statusFilter) {
      drawEmployeeGrid(
        `Absent Employees (${dailySummary.overall.absent.length})`,
        dailySummary.overall.absent,
        yPos
      );
    }

    doc.setProperties({ title: `${fileName}.pdf` });
    doc.save(`${fileName}.pdf`);
  };

  // Delete Attendance Handler
  const handleDeleteAttendance = async () => {
    if (!selectedCompanyId) {
      await showAlert('Please select a company first', 'warning');
      return;
    }
    if (!deleteStartDate || !deleteEndDate) {
      await showAlert('Please select both From Date and To Date before deleting', 'warning');
      return;
    }
    if (deleteStartDate > deleteEndDate) {
      await showAlert('From Date must be on or before To Date', 'warning');
      return;
    }

    setDeleteLoading(true);
    try {
      const res = await authenticatedFetch('/api/attendance', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId: selectedCompanyId,
          startDate: deleteStartDate,
          endDate: deleteEndDate,
          employeeIds: selectedEmployeeId ? [selectedEmployeeId] : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message);
      await showAlert('Attendance records deleted successfully', 'success');
      setShowDeleteModal(false);
      fetchAttendance();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      await showAlert('Delete failed: ' + message, 'error');
    } finally {
      setDeleteLoading(false);
    }
  };

  // Multiple Punches Modal Handlers
  const fetchMultiplePunches = async (customStart?: string, customEnd?: string) => {
    if (!selectedCompanyId) {
      await showAlert('Please select a company first', 'warning');
      return;
    }
    try {
      setLoadingMultiplePunches(true);
      const start = customStart !== undefined ? customStart : multiplePunchesStartDate;
      const end = customEnd !== undefined ? customEnd : multiplePunchesEndDate;

      const params = new URLSearchParams();
      params.append('companyId', selectedCompanyId);
      if (start) params.append('startDate', start);
      if (end) params.append('endDate', end);
      if (selectedEmployeeId) params.append('employeeId', selectedEmployeeId);
      if (selectedDepartmentId) params.append('departmentId', selectedDepartmentId);
      if (selectedSubdepartmentId) params.append('subdepartmentId', selectedSubdepartmentId);

      const res = await authenticatedFetch(`/api/reports/multiple-punches?${params.toString()}`);
      const data = await res.json();
      if (res.ok && data.success) {
        setMultiplePunches(data.data || []);
      } else {
        setMultiplePunches([]);
        await showAlert(data.message || 'Failed to fetch multiple punches report', 'error');
      }
    } catch (err) {
      console.error('Failed to fetch multiple punches:', err);
      await showAlert('An error occurred while fetching report data', 'error');
    } finally {
      setLoadingMultiplePunches(false);
    }
  };

  const handleOpenMultiplePunches = () => {
    setMultiplePunchesStartDate(dateRange.start);
    setMultiplePunchesEndDate(dateRange.end);
    setMultiplePunchesSearch('');
    setShowMultiplePunchesModal(true);
    fetchMultiplePunches(dateRange.start, dateRange.end);
  };

  const filteredMultiplePunches = useMemo(() => {
    const search = multiplePunchesSearch.toLowerCase().trim();
    if (!search) return multiplePunches;
    return multiplePunches.filter((row) => {
      const dateStr = String(row.punch_date || '').toLowerCase();
      if (dateStr.includes(search)) return true;
      return matchesEmployeeFilter(row, multiplePunchesSearch);
    });
  }, [multiplePunches, multiplePunchesSearch]);

  const handleDownloadMultiplePunchesExcel = async () => {
    const XLSX = await loadXlsx();
    if (filteredMultiplePunches.length === 0) {
      await showAlert('No multiple punch records to download', 'info');
      return;
    }
    const dataRows = filteredMultiplePunches.map((row) => ({
      'Employee ID': row.pr_employee_id,
      Name: getEmployeeDisplayName(row, `Emp #${row.pr_employee_id}`),
      Date: row.punch_date ? String(row.punch_date).split('T')[0] : '',
      'Punch Count': row.punch_count,
      Punches: String(row.punches || '')
        .split(', ')
        .map((time: string, i: number) => {
          let isIN = i % 2 === 0;
          const upperTime = time.toUpperCase();
          if (upperTime.includes('(I)')) isIN = true;
          else if (upperTime.includes('(O)')) isIN = false;
          const cleanTime = time
            .replace(/\([IiOo]\)/g, '')
            .replace(/(AM|PM|am|pm)/gi, '')
            .trim();
          return `${cleanTime} (${isIN ? 'IN' : 'OUT'})`;
        })
        .join(', '),
    }));
    const ws = XLSX.utils.json_to_sheet(dataRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Multiple Punches');
    XLSX.writeFile(
      wb,
      `Multiple_Punches_Report_${multiplePunchesStartDate}_to_${multiplePunchesEndDate}.xlsx`
    );
  };

  if (!canView) {
    return (
      <div className="min-h-screen bg-white p-8 flex items-center justify-center">
        <div className="max-w-md w-full text-center bg-red-50 p-8 rounded-2xl border border-red-100 shadow-sm">
          <h2 className="text-xl font-bold text-red-700 mb-2">Access Denied</h2>
          <p className="text-sm text-gray-600">
            You do not have permission to view Attendance Records &amp; Reports.
          </p>
        </div>
      </div>
    );
  }

  const showDateColumn = periodMode === 'custom' && customViewMode === 'all';
  const showDailySummaryButton = periodMode === 'day';
  const isRowViewMode = periodMode === 'day' || periodMode === 'custom';
  const activeFilterCount =
    (selectedDepartmentId ? 1 : 0) +
    (selectedSubdepartmentId ? 1 : 0) +
    (selectedDesignationId ? 1 : 0) +
    (isRowViewMode && statusFilter ? 1 : 0);
  const hasAnyFilter = Boolean(activeFilterCount > 0 || selectedEmployeeId || employeeSearchTerm);

  const renderDateCellContent = (dateStr: string) => {
    const parsed = parseYMD(dateStr);
    if (isNaN(parsed.getTime())) {
      return <div className="text-xs font-semibold text-blue-600">{formatDisplayDate(dateStr)}</div>;
    }
    return (
      <div className="flex flex-col leading-tight">
        <span className="text-xs font-semibold text-blue-600">{format(parsed, 'MMM d, yyyy')}</span>
        <span className="text-[11px] font-medium text-slate-500 mt-0.5">{format(parsed, 'EEEE')}</span>
      </div>
    );
  };

  const getEmployeePhotoSrc = (photo: string) =>
    String(photo).startsWith('data:image/') ? photo : `data:image/jpeg;base64,${photo}`;

  const renderEmployeeAvatar = (params: {
    photo?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    displayName: string;
    empId?: string | number | null;
    fallbackBgClass: string;
  }) => {
    const { photo, firstName, lastName, displayName, empId, fallbackBgClass } = params;
    const initials = `${firstName?.charAt(0) || ''}${lastName?.charAt(0) || ''}` || 'E';

    if (photo) {
      const src = getEmployeePhotoSrc(photo);
      return (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setPreviewPhoto({ src, name: displayName, empId });
          }}
          title="Click to view full photo"
          className="w-10 h-10 rounded-lg bg-white border border-slate-200 p-0.5 overflow-hidden flex items-center justify-center flex-shrink-0 shadow-xs cursor-pointer hover:border-blue-400 hover:scale-105 transition-all"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={src}
            alt={displayName}
            className="w-full h-full object-contain rounded-[5px]"
          />
        </button>
      );
    }

    return (
      <div
        className={`w-10 h-10 rounded-full overflow-hidden flex items-center justify-center font-bold text-xs flex-shrink-0 ${fallbackBgClass}`}
      >
        {initials}
      </div>
    );
  };

  const renderRowCellsSimple = (item: EvaluatedAttendanceRow) => {
    const row = item.raw;
    const { inTime, outTime, hasIn, hasOut, isMissed, isPastDate, missedElapsed24h, missedInfo } =
      item;

    return (
      <>
        <td
          className={`px-3.5 py-2.5 align-middle w-[220px] min-w-[210px] whitespace-nowrap sticky left-0 z-10 shadow-[4px_0_6px_-2px_rgba(0,0,0,0.04)] ${
            isMissed
              ? 'bg-pink-50 group-hover:bg-pink-100/80 border-l-4 border-l-pink-600'
              : 'bg-white group-hover:bg-slate-50/90'
          }`}
        >
          <div className="flex items-center gap-2.5">
            {renderEmployeeAvatar({
              photo: row.pr_photo,
              firstName: row.pr_first_name,
              lastName: row.pr_last_name,
              displayName: item.displayName,
              empId: item.displayEmpId,
              fallbackBgClass:
                item.effectiveStatus === 'PRESENT'
                  ? 'bg-emerald-100 text-emerald-700'
                  : item.effectiveStatus === 'ABSENT'
                    ? 'bg-rose-100 text-rose-700'
                    : item.effectiveStatus === 'HOLIDAY'
                      ? 'bg-indigo-100 text-indigo-700'
                      : 'bg-blue-100 text-blue-700',
            })}
            <div className="flex flex-col min-w-0">
              <span className="text-[13px] font-semibold text-slate-900 truncate">
                {item.displayName}
              </span>
              <span className="text-[11px] text-slate-500 font-mono">ID: {item.displayEmpId}</span>
            </div>
          </div>
        </td>

        {showDateColumn && (
          <td className="px-2.5 py-2.5 align-middle whitespace-nowrap w-[100px] min-w-[95px]">
            {renderDateCellContent(item.dateStr)}
          </td>
        )}

        <td className="px-3 py-2.5 text-center align-middle">
          {isMissed && missedInfo ? (
            missedElapsed24h ? (
              <div className="flex flex-col items-center gap-0.5">
                <StatusBadge
                  status="ABSENT"
                  inTime={inTime}
                  outTime={outTime}
                  detail={item.remarks}
                  leaveDuration={row.leaveDuration}
                  shiftStart={row.shiftStart}
                  shiftEnd={row.shiftEnd}
                />
                <span className="text-[10px] font-semibold text-pink-700" title={missedInfo.absentReason}>
                  {missedInfo.absentReason}
                </span>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-0.5">
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wide border bg-gradient-to-r from-pink-600 via-rose-600 to-pink-700 text-white border-pink-800 shadow-2xs">
                  {missedInfo.pendingLabel}
                </span>
                {missedInfo.sameTagNote && (
                  <span className="text-[10px] font-semibold text-pink-800">
                    {missedInfo.sameTagNote}
                  </span>
                )}
              </div>
            )
          ) : (
            <StatusBadge
              status={item.effectiveStatus}
              inTime={inTime}
              outTime={outTime}
              detail={item.remarks}
              leaveDuration={row.leaveDuration}
              shiftStart={row.shiftStart}
              shiftEnd={row.shiftEnd}
            />
          )}
        </td>

        <td className="px-3 py-2.5 align-middle whitespace-nowrap">
          <div className="flex flex-col">
            {hasIn ? (
              <span className="text-[12.5px] font-semibold text-slate-800 tabular-nums">
                {formatTime12h(inTime)}
              </span>
            ) : isMissed && hasOut ? (
              <span className="inline-flex items-center justify-center text-center whitespace-normal leading-tight px-1.5 py-0.5 rounded text-[10px] font-bold bg-pink-100 text-pink-800 border border-pink-300">
                {isPastDate ? 'Missed Check-in' : 'Missing Check-in'}
              </span>
            ) : (
              <span className="text-xs text-slate-300">-</span>
            )}
            {item.isNight && hasIn && (
              <span className="text-[11px] text-slate-500">
                In: {format(parseYMD(item.dateStr), 'dd MMM')}
              </span>
            )}
          </div>
        </td>

        <td className="px-3 py-2.5 align-middle whitespace-nowrap">
          <div className="flex flex-col">
            <div className="flex items-center gap-1 flex-wrap">
              {hasOut ? (
                <span className="text-[12.5px] font-semibold text-slate-800 tabular-nums">
                  {formatTime12h(outTime)}
                </span>
              ) : isMissed && hasIn ? (
                <span className="inline-flex items-center justify-center text-center whitespace-normal leading-tight px-1.5 py-0.5 rounded text-[10px] font-bold bg-pink-100 text-pink-800 border border-pink-300">
                  {isPastDate ? 'Missed Check-out' : 'Missing Check-out'}
                </span>
              ) : (
                <span className="text-xs text-slate-300">-</span>
              )}
              {item.isNight && hasIn && hasOut && (
                <span
                  className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200"
                  title="Night Shift (+1 Day checkout)"
                >
                  +1d
                </span>
              )}
            </div>
            {item.isNight && hasOut && (
              <span className="text-[11px] text-indigo-700 font-medium">
                Out: {format(addDays(parseYMD(item.dateStr), 1), 'dd MMM')}
              </span>
            )}
          </div>
        </td>

        <td className="px-3 py-2.5 align-middle min-w-[140px]">
          {item.parsedRecordsMode.count === 0 ? (
            <span className="text-xs text-slate-300">-</span>
          ) : (
            <div className="flex flex-col items-start gap-1">
              <span
                className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold ${
                  item.parsedRecordsMode.count > 2
                    ? 'bg-amber-50 text-amber-800 border border-amber-200'
                    : 'bg-slate-100 text-slate-700 border border-slate-200'
                }`}
              >
                {item.parsedRecordsMode.count}{' '}
                {item.parsedRecordsMode.count === 1 ? 'Punch' : 'Punches'}
                {item.parsedRecordsMode.count > 2 ? ' (Multi)' : ''}
              </span>

              <div className="flex flex-col gap-0.5 font-mono text-[11px]">
                {item.parsedRecordsMode.dateGroups
                  .flatMap((grp) => grp.lines)
                  .map((line, lIdx) => (
                    <span
                      key={lIdx}
                      className={`leading-tight whitespace-nowrap ${
                        line.includes('— IN')
                          ? 'text-emerald-700 font-semibold'
                          : line.includes('— OUT')
                            ? 'text-amber-700 font-semibold'
                            : 'text-slate-700'
                      }`}
                    >
                      {line}
                    </span>
                  ))}
              </div>
            </div>
          )}
        </td>

        <td className="px-3 py-2.5 text-center align-middle whitespace-nowrap">
          <span className="text-[12.5px] font-bold text-slate-900 tabular-nums">
            {formatDecimalHours(item.workedHoursRecords, true)}
          </span>
        </td>

        <td className="px-3 py-2.5 text-center align-middle whitespace-nowrap">
          {!item.otApplicable ? (
            <span className="text-xs text-slate-300" title="Overtime not assigned">
              -
            </span>
          ) : item.isMissed || !hasIn || !hasOut ? (
            <span className="text-xs text-slate-300">-</span>
          ) : item.otHours > 0 ? (
            <span className="px-2 py-0.5 rounded-md font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 text-xs inline-block tabular-nums">
              {formatDecimalHours(item.otHours, true)}
            </span>
          ) : (
            <span className="text-xs text-slate-300">-</span>
          )}
        </td>

        <td className="px-3 py-2.5 align-middle min-w-[240px] max-w-md">
          <div className="flex flex-col items-start gap-1">
            {item.punchSources.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                {item.punchSources.map((src) => (
                  <span
                    key={src}
                    className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold border ${
                      src === 'Face App'
                        ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                        : src === 'Manual Entry'
                          ? 'bg-amber-50 text-amber-800 border-amber-200'
                          : 'bg-sky-50 text-sky-700 border-sky-200'
                    }`}
                  >
                    {src}
                  </span>
                ))}
              </div>
            )}
            {(!item.punchSources.length ||
              (item.remarksText &&
                item.remarksText !== '-' &&
                item.remarksText !== 'No detailed remarks')) && (
              <p className="text-xs text-slate-600 whitespace-normal break-words leading-relaxed">
                {item.remarksText || '-'}
              </p>
            )}
          </div>
        </td>

        <td className="px-3 py-2.5 text-center align-middle min-w-[90px] whitespace-nowrap sticky right-0 z-10 bg-white group-hover:bg-slate-50/90 shadow-[-4px_0_6px_-2px_rgba(0,0,0,0.04)]">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleEdit(row.id ?? row.pr_employee_id ?? '', item.dateStr);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-blue-700 bg-blue-50/80 hover:bg-blue-100 border border-blue-200/80 rounded-lg transition-colors cursor-pointer"
            title="Edit attendance in Manual Entry"
          >
            <Edit2 className="w-3 h-3" />
            <span>Edit</span>
          </button>
        </td>
      </>
    );
  };

  const renderRowCellsDetailed = (item: EvaluatedAttendanceRow, serialNo: number) => {
    const row = item.raw;
    const {
      inTime,
      outTime,
      hasIn,
      hasOut,
      isMissed,
      isPastDate,
      missedElapsed24h,
      missedInfo,
      parsedReportMode,
      insideOutside,
    } = item;

    return (
      <>
        <td
          className={`px-3 py-2 text-center text-xs font-bold border-r border-b sticky left-0 z-10 shadow-[4px_0_6px_-2px_rgba(0,0,0,0.06)] ${
            isMissed
              ? 'bg-gradient-to-r from-pink-200 to-pink-200 group-hover:from-pink-300 group-hover:to-pink-300 border-pink-300 text-pink-950 border-l-4 border-l-pink-700 font-extrabold'
              : 'bg-white group-hover:bg-[#f8f9fa] border-gray-300 text-gray-500'
          }`}
        >
          {serialNo}
        </td>

        <td className="px-3 py-2 text-center text-xs font-bold text-gray-800 font-mono border-r border-b border-gray-300">
          {item.displayEmpId}
        </td>

        <td className="px-3 py-2 border-r border-b border-gray-300 whitespace-nowrap">
          <div className="font-bold text-gray-900 text-xs uppercase tracking-wide">
            {item.displayName}
          </div>
        </td>

        <td className="px-2.5 py-2 border-r border-b border-gray-300 whitespace-nowrap w-[100px] min-w-[95px]">
          {renderDateCellContent(item.dateStr)}
        </td>

        <td
          className={`px-3 py-2 text-center text-xs font-bold font-mono border-r border-b whitespace-nowrap ${
            isMissed ? 'border-pink-300' : 'border-gray-300'
          } ${isMissed && !hasIn ? 'text-pink-800' : 'text-gray-800'}`}
        >
          {!hasIn && isMissed ? (
            <span className="px-2 py-0.5 rounded bg-pink-700 text-white text-[10px] font-black shadow-2xs">
              {isPastDate ? 'Missed Check-in' : 'Missing Check-in'}
            </span>
          ) : (
            formatTime12h(inTime)
          )}
        </td>

        <td
          className={`px-3 py-2 text-center text-xs font-bold font-mono border-r border-b whitespace-nowrap ${
            isMissed ? 'border-pink-300' : 'border-gray-300'
          } ${isMissed && !hasOut ? 'text-pink-800' : 'text-gray-800'}`}
        >
          {isMissed && !hasOut ? (
            <span className="px-2 py-0.5 rounded bg-pink-700 text-white text-[10px] font-black shadow-2xs">
              {isPastDate ? 'Missed Check-out' : 'Missing Check-out'}
            </span>
          ) : (
            formatTime12h(outTime)
          )}
        </td>

        <td className="px-2 py-2 border-r border-b border-gray-300 text-xs w-[125px] min-w-[120px] max-w-[130px]">
          {parsedReportMode.count === 0 ? (
            <span className="text-gray-400 font-mono">-</span>
          ) : (
            <div className="flex flex-col gap-1">
              <span
                className={`inline-flex items-center w-fit px-1.5 py-0.5 rounded text-[11px] font-bold ${
                  parsedReportMode.count > 2
                    ? 'bg-amber-100 text-amber-900 border border-amber-300'
                    : 'bg-blue-50 text-blue-700 border border-blue-200'
                }`}
              >
                {parsedReportMode.count}{' '}
                {parsedReportMode.count === 1 ? 'Punch' : 'Punches'}{' '}
                {parsedReportMode.count > 2 ? '(Multiple)' : ''}
              </span>
              {parsedReportMode.dateGroups.map((grp, gIdx) => (
                <div key={gIdx} className="flex flex-col gap-0.5">
                  <span className="text-blue-600 font-bold text-[11px] tracking-wide">
                    {grp.date}
                  </span>
                  <span className="text-[11px] text-gray-700 whitespace-pre-line leading-relaxed">
                    {grp.lines.flatMap((line) => line.split(/,\s*/)).join('\n')}
                  </span>
                </div>
              ))}
            </div>
          )}
        </td>

        <td className="px-2 py-2 text-center border-r border-b border-gray-300 text-[11px] font-medium text-gray-700 whitespace-nowrap">
          {insideOutside?.inside || '-'}
        </td>
        <td className="px-2 py-2 text-center border-r border-b border-gray-300 text-[11px] font-medium text-gray-700 whitespace-nowrap">
          {insideOutside?.outside || '-'}
        </td>

        <td
          className={`px-2 py-2 text-center border-r border-b w-[125px] min-w-[115px] max-w-[135px] ${
            isMissed && !missedElapsed24h ? 'border-pink-300' : 'border-gray-300'
          }`}
        >
          {isMissed && missedInfo ? (
            missedElapsed24h ? (
              <div className="flex flex-col items-center gap-0.5">
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase inline-block border bg-red-100 text-red-700 border-red-200">
                  ABSENT
                </span>
                <span className="text-[10px] font-bold text-pink-700" title={missedInfo.absentReason}>
                  {missedInfo.absentReason}
                </span>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-0.5">
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-black uppercase inline-block border bg-gradient-to-r from-pink-600 via-rose-600 to-pink-700 text-white border-pink-800 shadow-xs">
                  {missedInfo.pendingLabel}
                </span>
                {missedInfo.sameTagNote && (
                  <span className="text-[10px] font-bold text-pink-800">
                    {missedInfo.sameTagNote}
                  </span>
                )}
              </div>
            )
          ) : (
            <span
              className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase inline-block border leading-tight ${
                item.effectiveStatus === 'PRESENT'
                  ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                  : item.effectiveStatus === 'ABSENT'
                    ? 'bg-red-100 text-red-700 border-red-200'
                    : item.effectiveStatus === 'HALF_DAY'
                      ? 'bg-blue-100 text-blue-800 border-blue-200'
                      : item.effectiveStatus === 'HOLIDAY'
                        ? 'bg-indigo-100 text-indigo-800 border-indigo-200'
                        : item.effectiveStatus === 'WEEK_OFF' || item.effectiveStatus === 'WO'
                          ? 'bg-blue-100 text-blue-800 border-blue-300 font-bold'
                          : item.effectiveStatus === 'OD' || item.effectiveStatus === 'ON_DUTY'
                            ? 'bg-purple-100 text-purple-800 border-purple-300 font-bold'
                            : 'bg-amber-100 text-amber-900 border-amber-200'
              }`}
            >
              {item.effectiveStatus === 'WEEK_OFF' || item.effectiveStatus === 'WO'
                ? 'WEEK OFF'
                : item.effectiveStatus === 'OD' || item.effectiveStatus === 'ON_DUTY'
                  ? 'ON DUTY'
                  : item.effectiveStatus === 'HALF_DAY'
                    ? formatHalfDayLabel(
                        item.effectiveStatus,
                        inTime !== '-' ? inTime : row.checkIn,
                        outTime !== '-' ? outTime : row.checkOut,
                        row.attendanceDetail || row.remarks,
                        row.leaveDuration,
                        row.shiftStart,
                        row.shiftEnd
                      )
                    : item.effectiveStatus === 'PRESENT' ||
                        item.effectiveStatus === 'ABSENT' ||
                        item.effectiveStatus === 'HOLIDAY'
                      ? item.effectiveStatus.replace('_', ' ')
                      : item.effectiveStatus || 'LEAVE'}
            </span>
          )}
        </td>

        <td className="px-2 py-2 text-center border-r border-b border-gray-300 whitespace-nowrap w-[78px] min-w-[74px] max-w-[84px]">
          <span className="px-2 py-0.5 rounded font-bold text-gray-900 bg-blue-50 border border-blue-200 text-xs inline-block">
            {formatDecimalHours(item.workedHoursReport)}
          </span>
        </td>

        <td className="px-2 py-2 text-center text-xs font-medium text-gray-700 border-r border-b border-gray-300 whitespace-nowrap w-[84px] min-w-[78px] max-w-[90px]">
          {row.pr_full_day_hours ? formatDecimalHours(row.pr_full_day_hours) : '8h 0m'}
        </td>

        <td className="px-3 py-2 text-center border-r border-b border-gray-300 whitespace-nowrap">
          {!item.otApplicable ? (
            <span className="text-[11px] text-gray-400 font-medium italic">Not Assigned</span>
          ) : isMissed || !hasIn || !hasOut ? (
            <span className="text-gray-400 text-xs">-</span>
          ) : item.otHours > 0 ? (
            <span className="text-xs font-bold text-green-700 bg-green-50 px-2 py-0.5 rounded border border-green-200 inline-block">
              {formatDecimalHours(item.otHours)}
            </span>
          ) : (
            <span className="text-gray-400 text-xs">-</span>
          )}
        </td>

        <td className="px-3 py-2 border-r border-b border-gray-300 whitespace-nowrap text-xs text-gray-700">
          {row.leaveName ? (
            <span className="font-medium bg-gray-100 px-2 py-0.5 rounded">
              {row.leaveName}{' '}
              {row.leaveDuration && row.leaveDuration !== 'Full Day' ? `(${row.leaveDuration})` : ''}
            </span>
          ) : (
            <span className="text-gray-400">-</span>
          )}
        </td>

        <td className="px-3 py-2 text-center border-r border-b border-gray-300 whitespace-nowrap text-xs">
          {item.currentLateCount !== null && item.currentLateCount !== undefined ? (
            <span className={`px-1.5 py-0.5 rounded font-semibold ${item.currentLateCount === 0 ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-gray-100 text-gray-700'}`}>
              {item.currentLateCount}
            </span>
          ) : row.pr_late_occurrence_count !== null && row.pr_late_occurrence_count !== undefined && row.pr_late_occurrence_count !== '' ? (
            <span className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 font-semibold">
              {row.pr_late_occurrence_count}
            </span>
          ) : (
            <span className="text-gray-400">-</span>
          )}
        </td>

        <td className="px-3 py-2 text-center border-r border-b border-gray-300 whitespace-nowrap text-xs">
          {item.currentEarlyExitCount !== null && item.currentEarlyExitCount !== undefined ? (
            <span className={`px-1.5 py-0.5 rounded font-semibold ${item.currentEarlyExitCount === 0 ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-gray-100 text-gray-700'}`}>
              {item.currentEarlyExitCount}
            </span>
          ) : row.pr_early_exit_occurrence_count !== null && row.pr_early_exit_occurrence_count !== undefined && row.pr_early_exit_occurrence_count !== '' ? (
            <span className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 font-semibold">
              {row.pr_early_exit_occurrence_count}
            </span>
          ) : (
            <span className="text-gray-400">-</span>
          )}
        </td>

        <td className="px-3 py-2 text-center border-r border-b border-gray-300 whitespace-nowrap text-xs">
          {item.penaltyDays > 0 ? (
            <span
              title={item.penaltyReason || 'Late/Early Exit Penalty'}
              className="px-1.5 py-0.5 rounded bg-red-100 text-red-800 border border-red-200 font-bold"
            >
              {item.penaltyDays.toFixed(2)}
            </span>
          ) : (
            <span className="text-gray-500 font-medium">0</span>
          )}
        </td>

        <td className="px-3 py-2 border-r border-b border-gray-300 text-xs text-gray-700 min-w-[280px] max-w-md whitespace-normal break-words leading-relaxed">
          <div className="flex flex-col items-start gap-1">
            {item.punchSources.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                {item.punchSources.map((src) => (
                  <span
                    key={src}
                    className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                      src === 'Face App'
                        ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                        : src === 'Manual Entry'
                          ? 'bg-amber-50 text-amber-800 border-amber-200'
                          : 'bg-sky-50 text-sky-700 border-sky-200'
                    }`}
                  >
                    {src}
                  </span>
                ))}
              </div>
            )}
            {(!item.punchSources.length ||
              (row.attendanceDetail &&
                row.attendanceDetail !== '-' &&
                row.attendanceDetail !== 'No detailed remarks')) && (
              <span>{row.attendanceDetail || item.remarksText || '-'}</span>
            )}
          </div>
        </td>

        <td className="px-3 py-2 text-center border-r-0 border-b border-gray-300 whitespace-nowrap sticky right-0 bg-white group-hover:bg-[#f8f9fa] shadow-[-4px_0_6px_-2px_rgba(0,0,0,0.06)] z-10">
          <Link
            href={`/attendance_manual_entry?companyId=${
              row.pr_company_id || selectedCompanyId || ''
            }&employeeId=${row.pr_employee_id || row.id || row.pr_business_id || ''}&date=${
              item.dateStr
            }`}
            onClick={saveReturnState}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-50 hover:bg-blue-100 text-blue-700 hover:text-blue-900 border border-blue-200 font-bold transition-colors text-xs shadow-2xs"
          >
            <span>Edit</span>
            <Edit2 className="w-3 h-3" />
          </Link>
        </td>
      </>
    );
  };

  return (
    <div className="min-h-screen bg-slate-50/70 px-4 pt-2 pb-16 md:px-6 md:pt-2.5">
      <div className="max-w-[1600px] mx-auto space-y-2.5">
        {/* 1. CLEAN HEADER & PRIMARY ACTIONS */}
        <div className="bg-white rounded-xl border border-slate-200 px-4 py-2 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 bg-blue-50 border border-blue-100 rounded-lg flex items-center justify-center flex-shrink-0">
              <Calendar className="w-4 h-4 text-blue-600" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-lg md:text-xl font-bold text-slate-900 tracking-tight leading-tight">
                  Attendance Records &amp; Reports
                </h1>
                <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200/80">
                  {periodMode === 'week' || periodMode === 'month'
                    ? `${weekOrMonthRows.length} Employees`
                    : `${displayedDayOrCustomRows.length} Records`}
                </span>
              </div>
              <p className="text-xs text-slate-500 truncate">
                {periodMode === 'day'
                  ? formatFullDateWithDay(dateRange.start)
                  : periodMode === 'week'
                    ? `Weekly summary · ${formatDisplayDate(dateRange.start)} – ${formatDisplayDate(dateRange.end)}`
                    : periodMode === 'month'
                      ? `Monthly summary · ${format(selectedDate, 'MMMM yyyy')}`
                      : `${formatDisplayDate(dateRange.start)} – ${formatDisplayDate(dateRange.end)} · ${evaluatedDayOrCustomRows.length} total records`}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 flex-shrink-0">
            {/* Unified Export Dropdown (Excel + PDF) */}
            <div className="relative export-menu-container">
              <button
                type="button"
                onClick={() => {
                  setShowExportMenu((prev) => !prev);
                }}
                className="h-8 px-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[13px] font-semibold transition-colors flex items-center gap-1.5 shadow-2xs cursor-pointer"
                title="Export Excel or PDF reports"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export</span>
                <ChevronDown className="w-3.5 h-3.5 opacity-80" />
              </button>
              {showExportMenu && (
                <div className="absolute right-0 top-9 z-50 w-72 bg-white border border-slate-200 rounded-xl shadow-lg py-1.5 text-sm">
                  <div className="px-3 py-1 text-xs font-bold uppercase tracking-wider text-slate-400">
                    Excel
                  </div>
                  <button
                    type="button"
                    onClick={handleDownloadCurrentViewExcel}
                    className="w-full text-left px-3 py-2 hover:bg-emerald-50 text-slate-700 font-medium flex items-center justify-between cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                      <span>Current View</span>
                    </span>
                    <span className="text-[11px] uppercase text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">
                      {periodMode}
                    </span>
                  </button>

                  <div className="my-1 border-t border-slate-100" />
                  <div className="px-3 py-1 text-xs font-bold uppercase tracking-wider text-slate-400">
                    PDF
                  </div>
                  <button
                    type="button"
                    onClick={handleDownloadDetailedPDF}
                    className="w-full text-left px-3 py-2 hover:bg-blue-50 text-slate-700 font-medium flex items-center gap-2 cursor-pointer"
                  >
                    <FileText className="w-4 h-4 text-blue-600" />
                    <span>Detailed Attendance Register</span>
                  </button>
                  {dailySummary && (
                    <button
                      type="button"
                      onClick={handleDownloadSummaryPDF}
                      className="w-full text-left px-3 py-2 hover:bg-blue-50 text-slate-700 font-medium flex items-center gap-2 cursor-pointer"
                    >
                      <FileText className="w-4 h-4 text-blue-600" />
                      <span>Daily Photo Summary</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => fetchAttendance()}
              className="h-8 w-8 border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 rounded-lg transition-colors flex items-center justify-center cursor-pointer"
              title="Refresh attendance data"
              aria-label="Refresh attendance data"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-blue-600' : ''}`} />
            </button>

            {showDailySummaryButton && (
              <button
                type="button"
                onClick={() => setIsSummaryModalOpen(true)}
                className="h-8 px-2.5 border border-indigo-200 bg-indigo-50/70 hover:bg-indigo-100 text-indigo-700 rounded-lg text-[13px] font-semibold transition-colors flex items-center gap-1.5 cursor-pointer"
                title="Daily Summary Report"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Daily Summary Report</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleOpenMultiplePunches}
              className="h-8 px-2.5 border border-amber-200 bg-amber-50/70 hover:bg-amber-100 text-amber-800 rounded-lg text-[13px] font-semibold transition-colors flex items-center gap-1.5 cursor-pointer"
              title="Multi-Punch Employees"
            >
              <Fingerprint className="w-3.5 h-3.5 text-amber-600" />
              <span>Multi-Punch Employees</span>
            </button>
          </div>
        </div>

        {/* 2. COMPACT PERIOD + SEARCH + COLLAPSIBLE FILTERS BAR */}
        <div className="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            {/* Left: Period + Date Picker(s) */}
            <div className="flex flex-wrap items-center gap-2.5">
              {/* Period Segmented Switcher */}
            <div className="inline-flex bg-slate-100 p-0.5 rounded-lg border border-slate-200/80">
              {(
                [
                  { id: 'day', label: 'Day' },
                  { id: 'week', label: 'Week' },
                  { id: 'month', label: 'Month' },
                  { id: 'custom', label: 'Custom' },
                ] as const
              ).map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => handleSwitchPeriod(mode.id)}
                  className={`px-3 py-1.5 rounded-md text-[13px] font-semibold transition-all cursor-pointer ${
                    periodMode === mode.id
                      ? 'bg-white text-blue-600 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {mode.label}
                </button>
              ))}
            </div>

            {/* Period Date Picker(s) */}
            {periodMode !== 'custom' ? (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handlePrevPeriod}
                  className="h-9 w-8 bg-white hover:bg-slate-50 rounded-lg border border-slate-200 text-slate-600 flex items-center justify-center cursor-pointer"
                  title="Previous"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <input
                  type={periodMode === 'month' ? 'month' : 'date'}
                  min="1900-01-01"
                  max={periodMode === 'month' ? '9999-12' : '9999-12-31'}
                  value={
                    periodMode === 'month'
                      ? format(selectedDate, 'yyyy-MM')
                      : format(selectedDate, 'yyyy-MM-dd')
                  }
                  onChange={(e) => {
                    if (!e.target.value) return;
                    const sanitized = sanitizeDateTo4DigitYear(e.target.value);
                    const ymd = sanitized.length === 7 ? `${sanitized}-01` : sanitized;
                    const parsed = parseYMD(ymd);
                    if (!Number.isNaN(parsed.getTime())) {
                      setSelectedDate(parsed);
                    }
                  }}
                  className="h-9 px-2.5 bg-white border border-slate-200 focus:border-blue-500 text-slate-800 text-[13px] font-semibold rounded-lg outline-none cursor-pointer"
                />
                <button
                  type="button"
                  onClick={handleNextPeriod}
                  className="h-9 w-8 bg-white hover:bg-slate-50 rounded-lg border border-slate-200 text-slate-600 flex items-center justify-center cursor-pointer"
                  title="Next"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  type="date"
                  min="1900-01-01"
                  max="9999-12-31"
                  aria-label="From Date"
                  value={customStartDate}
                  onChange={(e) => setCustomStartDate(sanitizeDateTo4DigitYear(e.target.value))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      setCurrentDateIndex(0);
                      fetchAttendance();
                    }
                  }}
                  className="h-9 px-2.5 bg-white border border-slate-200 rounded-lg text-[13px] font-medium text-slate-800 focus:border-blue-500 outline-none"
                />
                <span className="text-[13px] text-slate-400 font-medium">to</span>
                <input
                  type="date"
                  min="1900-01-01"
                  max="9999-12-31"
                  aria-label="To Date"
                  value={customEndDate}
                  onChange={(e) => setCustomEndDate(sanitizeDateTo4DigitYear(e.target.value))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      setCurrentDateIndex(0);
                      fetchAttendance();
                    }
                  }}
                  className="h-9 px-2.5 bg-white border border-slate-200 rounded-lg text-[13px] font-medium text-slate-800 focus:border-blue-500 outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    setCurrentDateIndex(0);
                    fetchAttendance();
                  }}
                  disabled={loading || !selectedCompanyId || !customStartDate || !customEndDate}
                  className="h-9 px-3 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-[13px] font-semibold transition-colors disabled:opacity-50 cursor-pointer"
                >
                  Apply
                </button>
                {process.env.NODE_ENV === 'development' && canDelete && (
                  <button
                    type="button"
                    onClick={() => {
                      setDeleteStartDate(customStartDate || dateRange.start || '');
                      setDeleteEndDate(customEndDate || dateRange.end || '');
                      setShowDeleteModal(true);
                    }}
                    disabled={!selectedCompanyId}
                    className="h-9 px-3 border border-rose-200 bg-rose-50/70 hover:bg-rose-100 text-rose-600 rounded-lg text-[13px] font-semibold transition-colors flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                    title="Bulk Delete Records"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Bulk Delete</span>
                  </button>
                )}
              </div>
            )}
            </div>

            {/* Right: Employee Search + Filters */}
            <div className="flex flex-wrap items-center gap-2.5 w-full lg:w-auto lg:ml-auto">
              {/* Day Present / Absent Filter & Export Toggle */}
              {periodMode === 'day' && (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleKpiClick('PRESENT')}
                    className={`h-9 px-3 rounded-lg border text-[13px] font-semibold transition-colors flex items-center gap-1.5 cursor-pointer ${
                      statusFilter === 'PRESENT'
                        ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                        : 'border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-700'
                    }`}
                    title="Filter & export Present employees for this day"
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    <span>Present</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleKpiClick('ABSENT')}
                    className={`h-9 px-3 rounded-lg border text-[13px] font-semibold transition-colors flex items-center gap-1.5 cursor-pointer ${
                      statusFilter === 'ABSENT'
                        ? 'bg-rose-600 text-white border-rose-600 shadow-xs'
                        : 'border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700'
                    }`}
                    title="Filter & export Absent employees for this day"
                  >
                    <UserX className="w-3.5 h-3.5" />
                    <span>Absent</span>
                  </button>
                </div>
              )}

              {/* Employee Search Combo */}
              <div className="relative employee-dropdown-container w-full sm:w-64 md:w-72">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  ref={dropdownSearchInputRef}
                  placeholder={
                    selectedCompanyId
                      ? 'Search employee by name or ID...'
                      : 'Select company first'
                  }
                  value={
                    selectedEmployee
                      ? `${getEmployeeDisplayName(selectedEmployee)} (ID: ${getDisplayEmployeeId(selectedEmployee)})`
                      : employeeSearchTerm
                  }
                  onChange={(e) => {
                    if (selectedEmployeeId) setSelectedEmployeeId('');
                    setEmployeeSearchTerm(e.target.value);
                    setIsEmployeeDropdownOpen(true);
                  }}
                  onFocus={() => {
                    if (selectedCompanyId) setIsEmployeeDropdownOpen(true);
                  }}
                  disabled={!selectedCompanyId}
                  className="w-full h-9 pl-8 pr-8 bg-slate-50/70 focus:bg-white border border-slate-200 rounded-lg text-[13px] text-slate-800 focus:ring-2 focus:ring-blue-500/15 focus:border-blue-500 outline-none transition-all disabled:bg-slate-100"
                />
                {(selectedEmployeeId || employeeSearchTerm) && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedEmployeeId('');
                      setEmployeeSearchTerm('');
                      setIsEmployeeDropdownOpen(false);
                      if (periodMode === 'custom') fetchAttendance({ employeeId: '' });
                    }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 p-0.5 rounded-full hover:bg-slate-200/70 cursor-pointer"
                    title="Clear employee filter"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {isEmployeeDropdownOpen && selectedCompanyId && (
                <div className="absolute z-50 w-full mt-1.5 bg-white border border-slate-200 rounded-xl shadow-xl max-h-64 overflow-auto">
                  <div className="p-1.5 border-b border-slate-100">
                    <button
                      type="button"
                      onClick={() => handleEmployeeSelect('')}
                      className={`w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50 transition-colors text-xs font-semibold ${
                        !selectedEmployeeId ? 'bg-blue-50 text-blue-700' : 'text-slate-700'
                      }`}
                    >
                      All Employees ({orgFilteredEmployees.length})
                    </button>
                  </div>
                  <div className="p-1">
                    {dropdownFilteredEmployees.map((emp) => (
                      <button
                        key={emp.pr_employee_id || emp.id}
                        type="button"
                        onClick={() => handleEmployeeSelect(String(emp.pr_employee_id))}
                        className={`w-full text-left px-2.5 py-2 rounded-lg hover:bg-slate-50 transition-colors ${
                          String(emp.pr_employee_id) === selectedEmployeeId
                            ? 'bg-blue-50 text-blue-700 font-semibold'
                            : 'text-slate-700'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <div className="w-7 h-7 bg-blue-100 rounded-full flex items-center justify-center flex-shrink-0">
                            <span className="text-xs font-bold text-blue-700">
                              {emp.pr_first_name?.[0] || 'E'}
                            </span>
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-xs font-semibold truncate">
                              {getEmployeeDisplayName(emp)}
                            </p>
                            <p className="text-[11px] text-slate-500 truncate">
                              ID: {emp.pr_employee_id}
                            </p>
                          </div>
                        </div>
                      </button>
                    ))}
                    {dropdownFilteredEmployees.length === 0 && (
                      <div className="p-3 text-center text-xs text-slate-500">
                        No matching employees
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Filters Drawer Toggle + Conditional Reset */}
            <button
              type="button"
              onClick={() => setShowFiltersPanel((prev) => !prev)}
              className={`h-9 px-3 rounded-lg border text-[13px] font-semibold transition-colors flex items-center gap-1.5 cursor-pointer ${
                showFiltersPanel || activeFilterCount > 0
                  ? 'border-blue-300 bg-blue-50 text-blue-700'
                  : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Filters</span>
              {activeFilterCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[11px] font-bold bg-blue-600 text-white">
                  {activeFilterCount}
                </span>
              )}
            </button>

            {hasAnyFilter && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="h-9 px-2.5 text-[13px] font-medium text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                title="Clear all filters"
              >
                Clear
              </button>
            )}
            </div>
          </div>

          {/* Collapsible Secondary Filters */}
          {showFiltersPanel && (
            <div className="mt-3 pt-3 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
                  Department
                </label>
                <select
                  value={selectedDepartmentId}
                  onChange={(e) => {
                    setSelectedDepartmentId(e.target.value);
                    setSelectedSubdepartmentId('');
                    setSelectedDesignationId('');
                    setSelectedEmployeeId('');
                    setEmployeeSearchTerm('');
                  }}
                  disabled={!selectedCompanyId}
                  className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-800 focus:border-blue-500 outline-none disabled:bg-slate-50"
                >
                  <option value="">All Departments</option>
                  {departments.map((d) => (
                    <option key={d.pr_department_id} value={d.pr_department_id}>
                      {d.pr_department_name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
                  Sub-Department
                </label>
                <select
                  value={selectedSubdepartmentId}
                  onChange={(e) => setSelectedSubdepartmentId(e.target.value)}
                  disabled={!selectedDepartmentId}
                  className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-800 focus:border-blue-500 outline-none disabled:bg-slate-100 disabled:text-slate-400"
                >
                  <option value="">All Sub-Departments</option>
                  {subdepartments.map((sub) => (
                    <option key={sub.pr_subcategory_id} value={sub.pr_subcategory_id}>
                      {sub.pr_subcategory_name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
                  Designation
                </label>
                <select
                  value={selectedDesignationId}
                  onChange={(e) => setSelectedDesignationId(e.target.value)}
                  disabled={!selectedDepartmentId}
                  className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-800 focus:border-blue-500 outline-none disabled:bg-slate-100 disabled:text-slate-400"
                >
                  <option value="">All Designations</option>
                  {designations.map((desig) => (
                    <option key={desig.pr_designation_id} value={desig.pr_designation_id}>
                      {desig.pr_designation_name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
                  Status
                </label>
                <select
                  value={isRowViewMode ? statusFilter : ''}
                  onChange={(e) => setStatusFilter(e.target.value as StatusFilterValue)}
                  disabled={!isRowViewMode}
                  title={
                    isRowViewMode
                      ? 'Filter rows by attendance status'
                      : 'Status filter applies to Day and Custom views'
                  }
                  className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-800 focus:border-blue-500 outline-none disabled:bg-slate-100 disabled:text-slate-400"
                >
                  <option value="">{isRowViewMode ? 'All Status' : 'All (Summary)'}</option>
                  <option value="PRESENT">Present</option>
                  <option value="ABSENT">Absent</option>
                  <option value="HALF_DAY">Half Day</option>
                  <option value="LEAVE">Leave</option>
                  <option value="HOLIDAY">Holiday</option>
                  <option value="WEEK_OFF">Week Off</option>
                  <option value="OD">On Duty</option>
                  <option value="MISSED">Missed Punch</option>
                </select>
              </div>

              {(periodMode === 'day' ||
                (periodMode === 'custom' &&
                  !selectedEmployeeId &&
                  customRangeDayCount > 0 &&
                  customRangeDayCount <= 31)) && (
                <div className="sm:col-span-2 lg:col-span-4 flex items-center justify-between pt-1">
                  {periodMode === 'day' ? (
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={includeUnmarkedInDay}
                        onChange={(e) => setIncludeUnmarkedInDay(e.target.checked)}
                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      <span>Show All Active Staff (including unmarked)</span>
                    </label>
                  ) : (
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={includeUnmarkedInCustom}
                        onChange={(e) => setIncludeUnmarkedInCustom(e.target.checked)}
                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      <span>Include Unmarked Staff</span>
                    </label>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 3. COMPACT KPI SUMMARY CARDS */}
        <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-7 gap-2.5">
          {(
            [
              {
                key: '' as StatusFilterValue,
                label: periodMode === 'day' ? 'All Staff' : 'Records',
                value: kpiStats.total,
                icon: <Users className="w-4 h-4" />,
                iconCls: 'bg-blue-50 text-blue-600',
                activeCls: 'border-blue-400 ring-1 ring-blue-500/30 bg-blue-50/40',
                clickable: isRowViewMode,
              },
              {
                key: 'PRESENT' as StatusFilterValue,
                label: 'Present',
                value: kpiStats.present,
                icon: <UserCheck className="w-4 h-4" />,
                iconCls: 'bg-emerald-50 text-emerald-600',
                activeCls: 'border-emerald-400 ring-1 ring-emerald-500/30 bg-emerald-50/40',
                clickable: isRowViewMode,
              },
              {
                key: 'HALF_DAY' as StatusFilterValue,
                label: 'Half Day',
                value: kpiStats.halfDay,
                icon: <Clock className="w-4 h-4" />,
                iconCls: 'bg-amber-50 text-amber-600',
                activeCls: 'border-amber-400 ring-1 ring-amber-500/30 bg-amber-50/40',
                clickable: isRowViewMode,
              },
              {
                key: 'HOLIDAY_WO' as StatusFilterValue,
                label: 'Holiday / WO',
                value: kpiStats.holiday + kpiStats.weekOff,
                sub:
                  kpiStats.holiday > 0 || kpiStats.weekOff > 0
                    ? `${kpiStats.holiday}H + ${kpiStats.weekOff}W`
                    : undefined,
                icon: <Calendar className="w-4 h-4" />,
                iconCls: 'bg-indigo-50 text-indigo-600',
                activeCls: 'border-indigo-400 ring-1 ring-indigo-500/30 bg-indigo-50/40',
                clickable: isRowViewMode,
              },
              {
                key: 'ABSENT' as StatusFilterValue,
                label: 'Absent',
                value: kpiStats.absent,
                icon: <UserX className="w-4 h-4" />,
                iconCls: 'bg-rose-50 text-rose-600',
                activeCls: 'border-rose-400 ring-1 ring-rose-500/30 bg-rose-50/40',
                clickable: isRowViewMode,
              },
              {
                key: null,
                label: 'OT Hours',
                value: kpiStats.otFormatted,
                icon: <Clock className="w-4 h-4" />,
                iconCls: 'bg-teal-50 text-teal-600',
                activeCls: '',
                clickable: false,
              },
              {
                key: null,
                label: 'Punches',
                value: kpiStats.totalPunches,
                icon: <Fingerprint className="w-4 h-4" />,
                iconCls: 'bg-purple-50 text-purple-600',
                activeCls: '',
                clickable: false,
              },
            ] as const
          ).map((card) => {
            const isActive =
              card.clickable && card.key !== null && card.key !== '' && statusFilter === card.key;
            const Tag = card.clickable ? 'button' : 'div';
            return (
              <Tag
                key={card.label}
                type={card.clickable ? 'button' : undefined}
                onClick={
                  card.clickable && card.key !== null
                    ? () => handleKpiClick(card.key)
                    : undefined
                }
                className={`w-full text-left bg-white rounded-xl border px-3 py-2.5 shadow-2xs flex items-center justify-between gap-2 transition-all ${
                  card.clickable ? 'cursor-pointer hover:border-slate-300 hover:shadow-xs' : ''
                } ${isActive ? card.activeCls : 'border-slate-200'}`}
              >
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider whitespace-nowrap">
                    {card.label}
                  </div>
                  <div className="flex items-baseline gap-1.5 mt-0.5 flex-wrap">
                    <span className="text-lg font-bold text-slate-900 tabular-nums leading-tight">
                      {card.value}
                    </span>
                    {'sub' in card && card.sub && (
                      <span className="text-[10px] font-semibold text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded border border-indigo-200 whitespace-nowrap">
                        {card.sub}
                      </span>
                    )}
                  </div>
                </div>
                <div
                  className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${card.iconCls}`}
                >
                  {card.icon}
                </div>
              </Tag>
            );
          })}
        </div>

        {/* Floating Horizontal Scrollbar Docked to Screen Bottom */}
        <FloatingTableScrollbar
          barInfo={bottomBarInfo}
          bottomScrollRef={bottomScrollRef}
          onScroll={(e) => {
            handleBottomScroll(e);
            if (stickyHeaderScrollRef.current && recordsTableScrollRef.current) {
              stickyHeaderScrollRef.current.scrollLeft = recordsTableScrollRef.current.scrollLeft;
            }
          }}
        />

        {/* Fixed Table Header Bar (visible only when page scrolls past table header) */}
        {stickyHeader.visible && (
          <div
            className="fixed z-40 bg-slate-50 border-b border-slate-200 shadow-sm overflow-hidden pointer-events-none"
            style={{
              top: stickyHeader.top,
              left: stickyHeader.left,
              width: stickyHeader.width,
            }}
          >
            <div ref={stickyHeaderScrollRef} className="overflow-x-auto no-scrollbar">
              <table
                ref={stickyHeaderTableRef}
                className="text-left border-collapse"
                style={{ width: stickyHeader.tableWidth }}
              />
            </div>
          </div>
        )}

        {/* 4. UNIFIED TABLE WORKSPACE */}
        <div className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden">
          {/* Single Clean Table Toolbar (Day mode only) */}
          {isRowViewMode && periodMode !== 'custom' && (
            <div className="px-3.5 py-2.5 bg-slate-50/80 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
              {/* Left: View Density + Active Filter Chips */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
                    <button
                      type="button"
                      onClick={() => setTableDensity('simple')}
                      className={`px-2.5 py-1 text-[13px] font-semibold rounded-md transition-all flex items-center gap-1.5 cursor-pointer ${
                        tableDensity === 'simple'
                          ? 'bg-blue-600 text-white shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                      }`}
                    >
                      <Layers className="w-3.5 h-3.5" />
                      <span>Simple View</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setTableDensity('detailed')}
                      className={`px-2.5 py-1 text-[13px] font-semibold rounded-md transition-all flex items-center gap-1.5 cursor-pointer ${
                        tableDensity === 'detailed'
                          ? 'bg-blue-600 text-white shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                      }`}
                    >
                      <ListFilter className="w-3.5 h-3.5" />
                    <span>Detailed (21 Cols)</span>
                  </button>
                </div>

                {selectedDepartmentId && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedDepartmentId('');
                      setSelectedSubdepartmentId('');
                      setSelectedDesignationId('');
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200 hover:bg-slate-200/70 cursor-pointer"
                  >
                    <span>
                      Dept:{' '}
                      {departments.find(
                        (d) => String(d.pr_department_id) === String(selectedDepartmentId)
                      )?.pr_department_name || selectedDepartmentId}
                    </span>
                    <X className="w-3 h-3" />
                  </button>
                )}

                {selectedSubdepartmentId && (
                  <button
                    type="button"
                    onClick={() => setSelectedSubdepartmentId('')}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200 hover:bg-slate-200/70 cursor-pointer"
                  >
                    <span>
                      Sub-Dept:{' '}
                      {subdepartments.find(
                        (s) => String(s.pr_subcategory_id) === String(selectedSubdepartmentId)
                      )?.pr_subcategory_name || selectedSubdepartmentId}
                    </span>
                    <X className="w-3 h-3" />
                  </button>
                )}

                {selectedDesignationId && (
                  <button
                    type="button"
                    onClick={() => setSelectedDesignationId('')}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200 hover:bg-slate-200/70 cursor-pointer"
                  >
                    <span>
                      Role:{' '}
                      {designations.find(
                        (d) => String(d.pr_designation_id) === String(selectedDesignationId)
                      )?.pr_designation_name || selectedDesignationId}
                    </span>
                    <X className="w-3 h-3" />
                  </button>
                )}

                {statusFilter && (
                  <button
                    type="button"
                    onClick={() => setStatusFilter('')}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100 cursor-pointer"
                  >
                    <span>Status: {statusFilter.replace('_', ' ')}</span>
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>

              {/* Right: Optional Detailed Scroll Controls */}
              <div className="flex flex-wrap items-center gap-2">
                {effectiveTableDensity === 'detailed' && (canScrollRecordsLeft || canScrollRecordsRight) && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={scrollRecordsLeft}
                      disabled={!canScrollRecordsLeft}
                      className="h-8 px-2 rounded-md bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-35 text-xs font-semibold flex items-center gap-0.5 cursor-pointer"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>Left</span>
                    </button>
                    <button
                      type="button"
                      onClick={scrollRecordsRight}
                      disabled={!canScrollRecordsRight}
                      className="h-8 px-2 rounded-md bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-35 text-xs font-semibold flex items-center gap-0.5 cursor-pointer"
                    >
                      <span>Right</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Desktop / Tablet Data Table */}
          <div
            className={
              isRowViewMode && effectiveTableDensity === 'detailed'
                ? 'hidden md:block'
                : 'block'
            }
          >
            <div
              ref={recordsTableScrollRef}
              onScroll={() => {
                handleTableScroll();
                if (stickyHeaderScrollRef.current && recordsTableScrollRef.current) {
                  stickyHeaderScrollRef.current.scrollLeft = recordsTableScrollRef.current.scrollLeft;
                }
              }}
              className={bottomBarInfo.visible ? 'overflow-x-auto no-scrollbar' : 'overflow-x-auto'}
            >
              {isRowViewMode && effectiveTableDensity === 'detailed' ? (
                /* 21-Column Detailed Report Table */
                <table className="w-full text-left border-collapse">
                  <thead
                    ref={tableHeadRef}
                    className="bg-slate-50 border-b border-slate-200"
                  >
                    <tr className="divide-x divide-slate-200">
                      <th className="px-3 py-2.5 text-[10px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 w-16 whitespace-nowrap sticky left-0 z-40 shadow-[4px_0_6px_-2px_rgba(0,0,0,0.04)]">
                        S.NO
                      </th>
                      <th className="px-3 py-2.5 text-[10px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 w-16 whitespace-nowrap">
                        ID
                      </th>
                      <th className="px-3 py-2.5 text-[10px] font-semibold text-slate-600 uppercase tracking-wider bg-slate-50 min-w-[150px] whitespace-nowrap">
                        NAME
                      </th>
                      <th className="px-2.5 py-2.5 text-[10px] font-semibold text-slate-600 uppercase tracking-wider bg-slate-50 w-[100px] min-w-[95px] whitespace-nowrap">
                        DATE
                      </th>
                      <th className="px-3 py-2.5 text-[10px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 min-w-[90px] whitespace-nowrap">
                        CHECK IN
                      </th>
                      <th className="px-3 py-2.5 text-[10px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 min-w-[90px] whitespace-nowrap">
                        CHECK OUT
                      </th>
                      <th className="px-2 py-2.5 text-[10px] font-semibold text-slate-600 uppercase tracking-wider bg-slate-50 w-[125px] min-w-[120px] max-w-[130px] whitespace-nowrap">
                        PUNCH RECORDS
                      </th>
                      <th className="px-2 py-2.5 text-[10px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 min-w-[95px] whitespace-nowrap">
                        TOTAL TIME INSIDE
                      </th>
                      <th className="px-2 py-2.5 text-[10px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 min-w-[95px] whitespace-nowrap">
                        TOTAL TIME OUTSIDE
                      </th>
                      <th className="px-2 py-2.5 text-[10px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 w-[125px] min-w-[115px] max-w-[135px] whitespace-nowrap">
                        STATUS
                      </th>
                      <th className="px-2 py-2 text-[10px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 w-[78px] min-w-[74px] max-w-[84px] leading-tight">
                        WORK HOURS
                      </th>
                      <th className="px-2 py-2 text-[10px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 w-[84px] min-w-[78px] max-w-[90px] leading-tight">
                        FULL DAY HOURS
                      </th>
                      <th className="px-3 py-2.5 text-[10px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 min-w-[90px] whitespace-nowrap">
                        OT HOURS
                      </th>
                      <th className="px-3 py-2.5 text-[10px] font-semibold text-slate-600 uppercase tracking-wider bg-slate-50 min-w-[110px] whitespace-nowrap">
                        LEAVE TYPE
                      </th>
                      <th className="px-3 py-2.5 text-[10px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 min-w-[90px] whitespace-nowrap">
                        LATE COUNT
                      </th>
                      <th className="px-3 py-2.5 text-[10px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 min-w-[110px] whitespace-nowrap">
                        EARLY EXIT COUNT
                      </th>
                      <th className="px-3 py-2.5 text-[10px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 min-w-[100px] whitespace-nowrap">
                        PENALTY DAYS
                      </th>
                      <th className="px-3 py-2.5 text-[10px] font-semibold text-slate-600 uppercase tracking-wider bg-slate-50 min-w-[280px] whitespace-nowrap">
                        ATTENDANCE DETAIL
                      </th>
                      <th className="px-3 py-2.5 text-[10px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 min-w-[100px] whitespace-nowrap sticky right-0 z-40 shadow-[-4px_0_6px_-2px_rgba(0,0,0,0.04)]">
                        ACTIONS
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-300">
                    {loading ? (
                      <tr>
                        <td colSpan={17} className="px-4 py-12 text-center">
                          <div className="flex flex-col items-center gap-3">
                            <div className="w-10 h-10 border-4 border-blue-100 border-t-blue-600 rounded-full animate-spin" />
                            <span className="text-gray-500 font-medium italic">
                              Loading attendance records...
                            </span>
                          </div>
                        </td>
                      </tr>
                    ) : displayedDayOrCustomRows.length > 0 ? (
                      (() => {
                        let serialNo = 0;
                        return groupedDayOrCustomRows.map((group, gIdx) => (
                          <React.Fragment key={`det-grp-${gIdx}`}>
                            {group.deptName && (
                              <tr className="bg-[#f0f4f8] border-b border-gray-300">
                                <td
                                  colSpan={17}
                                  className="px-3 py-2 text-[12px] font-black text-blue-800 uppercase tracking-wider bg-blue-50/70 sticky left-0 z-10"
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-2">
                                      <span>{group.deptName}</span>
                                      <span className="px-2 py-0.5 rounded-md bg-white border border-blue-200 text-[11px] text-blue-700 font-bold">
                                        {group.rows.length}{' '}
                                        {group.rows.length === 1 ? 'record' : 'records'}
                                      </span>
                                    </div>
                                  </div>
                                </td>
                              </tr>
                            )}
                            {group.rows.map((item, idx) => {
                              serialNo++;
                              return (
                                <tr
                                  key={`det-${item.raw.pr_attendance_id || item.empIdKey}-${item.dateStr}-${idx}`}
                                  className={`transition-colors group divide-x ${
                                    item.isMissed
                                      ? 'bg-gradient-to-r from-pink-200/90 via-pink-100 to-pink-200/90 hover:from-pink-300/90 hover:via-pink-200 hover:to-pink-300 divide-pink-300 border-b border-pink-300 text-pink-950'
                                      : 'bg-white hover:bg-[#f8f9fa] divide-gray-300 border-b border-gray-300'
                                  }`}
                                >
                                  {renderRowCellsDetailed(item, serialNo)}
                                </tr>
                              );
                            })}
                          </React.Fragment>
                        ));
                      })()
                    ) : (
                      <tr>
                        <td colSpan={17} className="px-6 py-14 text-center text-gray-400 italic">
                          No attendance records found for this filter.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              ) : isRowViewMode ? (
                /* Simple View Table (Day or Custom Range) */
                <table className="w-full min-w-[980px] text-left border-collapse">
                  <thead
                    ref={tableHeadRef}
                    className="bg-slate-50 border-b border-slate-200"
                  >
                    <tr className="bg-slate-50 border-b border-slate-200 divide-x divide-slate-100">
                      <th className="px-3.5 py-2.5 text-[11px] font-semibold text-slate-600 uppercase tracking-wider bg-slate-50 w-[220px] min-w-[210px] whitespace-nowrap sticky left-0 z-40 shadow-[4px_0_6px_-2px_rgba(0,0,0,0.04)]">
                        Employee
                      </th>
                      {showDateColumn && (
                        <th className="px-2.5 py-2.5 text-[11px] font-semibold text-slate-600 uppercase tracking-wider bg-slate-50 w-[100px] min-w-[95px] whitespace-nowrap">
                          Date
                        </th>
                      )}
                      <th className="px-3 py-2.5 text-[11px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 min-w-[140px] whitespace-nowrap">
                        Status
                      </th>
                      <th className="px-3 py-2.5 text-[11px] font-semibold text-slate-600 uppercase tracking-wider bg-slate-50 min-w-[90px] whitespace-nowrap">
                        In Time
                      </th>
                      <th className="px-3 py-2.5 text-[11px] font-semibold text-slate-600 uppercase tracking-wider bg-slate-50 min-w-[95px] whitespace-nowrap">
                        Out Time
                      </th>
                      <th className="px-3 py-2.5 text-[11px] font-semibold text-slate-600 uppercase tracking-wider bg-slate-50 min-w-[130px] whitespace-nowrap">
                        Punches
                      </th>
                      <th className="px-3 py-2.5 text-[11px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 min-w-[80px] whitespace-nowrap">
                        Hours
                      </th>
                      <th className="px-3 py-2.5 text-[11px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 min-w-[85px] whitespace-nowrap">
                        OT Hours
                      </th>
                      <th className="px-3 py-2.5 text-[11px] font-semibold text-slate-600 uppercase tracking-wider bg-slate-50 min-w-[240px] whitespace-nowrap">
                        Remarks
                      </th>
                      <th className="px-3 py-2.5 text-[11px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 min-w-[90px] whitespace-nowrap sticky right-0 z-40 shadow-[-4px_0_6px_-2px_rgba(0,0,0,0.04)]">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {loading ? (
                      <tr>
                        <td colSpan={showDateColumn ? 10 : 9} className="px-4 py-12 text-center">
                          <div className="flex flex-col items-center gap-3">
                            <div className="w-8 h-8 border-4 border-blue-100 border-t-blue-600 rounded-full animate-spin" />
                            <span className="text-xs text-slate-500 font-medium">
                              Fetching attendance records...
                            </span>
                          </div>
                        </td>
                      </tr>
                    ) : displayedDayOrCustomRows.length > 0 ? (
                      groupedDayOrCustomRows.map((group, gIdx) => (
                        <React.Fragment key={`simp-grp-${gIdx}`}>
                          {group.deptName && !selectedDepartmentId && (
                            <tr className="bg-slate-50/90 border-y border-slate-200/80">
                              <td
                                colSpan={showDateColumn ? 10 : 9}
                                className="px-3.5 py-2 text-[11px] font-bold text-slate-600 uppercase tracking-wider"
                              >
                                <span className="sticky left-4 inline-flex items-center gap-2">
                                  <span>{group.deptName}</span>
                                  <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[11px] text-slate-600 font-semibold">
                                    {group.rows.length}
                                  </span>
                                </span>
                              </td>
                            </tr>
                          )}
                          {group.rows.map((item, idx) => (
                            <tr
                              key={`simp-${item.raw.pr_attendance_id || item.empIdKey}-${item.dateStr}-${idx}`}
                              className={`transition-colors group divide-x ${
                                item.isMissed
                                  ? 'bg-pink-50/70 hover:bg-pink-100/70 divide-pink-200 border-b border-pink-200 text-pink-950'
                                  : 'bg-white hover:bg-slate-50/90 divide-slate-100'
                              }`}
                            >
                              {renderRowCellsSimple(item)}
                            </tr>
                          ))}
                        </React.Fragment>
                      ))
                    ) : (
                      <tr>
                        <td
                          colSpan={showDateColumn ? 10 : 9}
                          className="px-6 py-14 text-center text-slate-400 text-xs font-medium"
                        >
                          No attendance records found for this period.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              ) : (
                /* Week & Month Aggregated Matrix Table */
                <table
                  className={`w-full ${
                    periodMode === 'week' ? 'min-w-[960px]' : 'min-w-[1100px]'
                  } text-left border-collapse`}
                >
                  <thead
                    ref={tableHeadRef}
                    className="bg-slate-50 border-b border-slate-200"
                  >
                    <tr className="bg-slate-50 border-b border-slate-200 divide-x divide-slate-100">
                      <th className="px-3.5 py-2.5 text-[11px] font-semibold text-slate-600 uppercase tracking-wider bg-slate-50 w-[205px] min-w-[200px] whitespace-nowrap sticky left-0 z-40 shadow-[4px_0_6px_-2px_rgba(0,0,0,0.04)]">
                        Employee
                      </th>
                      {periodMode === 'week' && (
                        <>
                          {eachDayOfInterval({
                            start: parseYMD(dateRange.start),
                            end: parseYMD(dateRange.end),
                          }).map((day, i) => (
                            <th
                              key={i}
                              className="px-1.5 py-2 text-center bg-slate-50 min-w-[68px] whitespace-nowrap"
                            >
                              <div className="text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                                {format(day, 'EEE')}
                              </div>
                              <div className="text-[11px] font-medium text-slate-400 uppercase tracking-wider mt-0.5">
                                {format(day, 'dd MMM')}
                              </div>
                            </th>
                          ))}
                          <th className="px-2 py-2.5 text-[11px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 w-[125px] min-w-[120px] max-w-[130px] whitespace-nowrap">
                            Week Summary
                          </th>
                        </>
                      )}
                      {periodMode === 'month' && (
                        <>
                          <th className="px-3 py-2.5 text-[11px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 min-w-[100px] whitespace-nowrap">
                            Total Days
                          </th>
                          <th className="px-3 py-2.5 text-[11px] font-semibold text-emerald-700 uppercase tracking-wider text-center bg-slate-50 min-w-[100px] whitespace-nowrap">
                            Present
                          </th>
                          <th className="px-3 py-2.5 text-[11px] font-semibold text-rose-700 uppercase tracking-wider text-center bg-slate-50 min-w-[100px] whitespace-nowrap">
                            Absent
                          </th>
                          <th className="px-3 py-2.5 text-[11px] font-semibold text-amber-700 uppercase tracking-wider text-center bg-slate-50 min-w-[100px] whitespace-nowrap">
                            Half Day
                          </th>
                          <th className="px-3 py-2.5 text-[11px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 min-w-[100px] whitespace-nowrap">
                            Weekly Off
                          </th>
                          <th className="px-3 py-2.5 text-[11px] font-semibold text-indigo-700 uppercase tracking-wider text-center bg-slate-50 min-w-[100px] whitespace-nowrap">
                            Holiday
                          </th>
                          <th className="px-3 py-2.5 text-[11px] font-semibold text-blue-700 uppercase tracking-wider text-center bg-slate-50 min-w-[115px] whitespace-nowrap">
                            Total Punches
                          </th>
                        </>
                      )}
                      <th className="px-2 py-2.5 text-[11px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 min-w-[75px] whitespace-nowrap">
                        Hours
                      </th>
                      <th className="px-2.5 py-2.5 text-[11px] font-semibold text-slate-600 uppercase tracking-wider text-center bg-slate-50 min-w-[90px] whitespace-nowrap">
                        OT Hours
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-300">
                    {loading ? (
                      <tr>
                        <td
                          colSpan={periodMode === 'week' ? 11 : 10}
                          className="px-4 py-12 text-center"
                        >
                          <div className="flex flex-col items-center gap-3">
                            <div className="w-10 h-10 border-4 border-blue-100 border-t-blue-600 rounded-full animate-spin" />
                            <span className="text-gray-500 font-medium italic">
                              Fetching attendance records...
                            </span>
                          </div>
                        </td>
                      </tr>
                    ) : groupedWeekOrMonthRows.length > 0 ? (
                      groupedWeekOrMonthRows.map((group, gIdx) => (
                        <React.Fragment key={`wm-grp-${gIdx}`}>
                          {group.deptName && (
                            <tr className="bg-[#f0f2f5] border-y border-gray-300">
                              <td
                                colSpan={periodMode === 'week' ? 11 : 10}
                                className="px-3 py-2 text-[12px] font-black text-gray-600 uppercase tracking-widest"
                              >
                                <span className="sticky left-4 inline-flex items-center">
                                  {group.deptName}
                                  <span className="ml-2 px-2 py-0.5 rounded-md bg-white border border-gray-300 text-[12px] text-gray-600">
                                    {group.emps.length}
                                  </span>
                                </span>
                              </td>
                            </tr>
                          )}
                          {group.emps.map((row, idx) => {
                            const rowDept = getEmpDepartmentName(row);
                            return (
                              <React.Fragment key={row.id || row.pr_employee_id || idx}>
                                <tr
                                  ref={(el) => {
                                    if (row.id == null) return;
                                    const key = String(row.id);
                                    if (el && periodMode === 'month') {
                                      monthEmployeeRowRefs.current.set(key, el);
                                    } else {
                                      monthEmployeeRowRefs.current.delete(key);
                                    }
                                  }}
                                  onClick={() => {
                                    if (periodMode !== 'month') return;
                                    const nextId =
                                      expandedEmployeeId === row.id ? null : (row.id ?? null);
                                    pendingScrollToExpandedRef.current = nextId;
                                    setExpandedEmployeeId(nextId);
                                  }}
                                  className={`transition-colors group divide-x border-b ${
                                    periodMode === 'month' ? 'cursor-pointer' : ''
                                  } ${
                                    expandedEmployeeId === row.id
                                      ? 'bg-[#eef0f2] hover:bg-[#eef0f2] divide-gray-300 border-gray-300'
                                      : 'bg-white hover:bg-[#f8f9fa] divide-gray-300 border-gray-300'
                                  }`}
                                >
                                  <td
                                    className={`px-3 py-2 align-middle w-[205px] min-w-[200px] whitespace-nowrap sticky left-0 z-10 shadow-[4px_0_6px_-2px_rgba(0,0,0,0.06)] ${
                                      expandedEmployeeId === row.id
                                        ? 'bg-[#eef0f2]'
                                        : 'bg-white group-hover:bg-[#f8f9fa]'
                                    }`}
                                  >
                                    <div className="flex items-center gap-3">
                                      {renderEmployeeAvatar({
                                        photo: row.pr_photo,
                                        firstName: row.pr_first_name,
                                        lastName: row.pr_last_name,
                                        displayName: getEmployeeDisplayName(row),
                                        empId: row.pr_employee_id,
                                        fallbackBgClass:
                                          'bg-blue-100 text-blue-700 border border-gray-200',
                                      })}
                                      <div className="flex flex-col min-w-0">
                                        <span className="text-[12px] font-bold text-gray-900 truncate">
                                          {getEmployeeDisplayName(row)}
                                        </span>
                                        <span className="text-[11px] text-gray-500 font-mono">
                                          ID: {row.pr_employee_id}
                                        </span>
                                      </div>
                                      {periodMode === 'month' && (
                                        <span className="ml-auto pl-2">
                                          {expandedEmployeeId === row.id ? (
                                            <ChevronUp className="w-4 h-4 text-blue-600" />
                                          ) : (
                                            <ChevronDown className="w-4 h-4 text-gray-400" />
                                          )}
                                        </span>
                                      )}
                                    </div>
                                  </td>

                                  {periodMode === 'week' && (
                                    <>
                                      {eachDayOfInterval({
                                        start: parseYMD(dateRange.start),
                                        end: parseYMD(dateRange.end),
                                      }).map((day, i) => {
                                        const dayStr = format(day, 'yyyy-MM-dd');
                                        const record = row.records.find(
                                          (r) => r.date === dayStr
                                        );
                                        const st = getRecordEffectiveStatus(
                                          record,
                                          dayStr,
                                          rowDept,
                                          companyHolidays,
                                          autoSundayWO
                                        );
                                        const matchedHol = findApplicableHolidayForEmployee(
                                          companyHolidays,
                                          dayStr,
                                          rowDept
                                        );
                                        const isSunday = day.getDay() === 0;
                                        const cellDetail =
                                          record?.attendanceDetail ||
                                          (matchedHol
                                            ? holidayStatusAndDetail(matchedHol.pr_holiday_name)
                                                .detail
                                            : isSunday && isAutoSundayWeekOffForDate(autoSundayWO, dayStr)
                                              ? 'Sunday Week-Off'
                                              : '');
                                        return (
                                          <td
                                            key={i}
                                            className="px-1 py-2 text-center align-middle"
                                          >
                                            <WeekDayStatusIcon status={st} detail={cellDetail} />
                                          </td>
                                        );
                                      })}
                                      <td className="px-2 py-1.5 text-center align-middle w-[125px] max-w-[130px]">
                                        <div className="flex flex-col gap-0.5 text-[11px] leading-snug font-medium text-gray-600 w-[104px] mx-auto text-left tabular-nums">
                                          <div className="flex justify-between gap-2">
                                            <span>Present</span>
                                            <span className="font-bold text-gray-900">{row.p}</span>
                                          </div>
                                          <div className="flex justify-between gap-2">
                                            <span>Absent</span>
                                            <span className="font-bold text-gray-900">{row.a}</span>
                                          </div>
                                          <div className="flex justify-between gap-2">
                                            <span>Half Day</span>
                                            <span className="font-bold text-gray-900">
                                              {row.hd}
                                            </span>
                                          </div>
                                          <div className="flex justify-between gap-2">
                                            <span>Weekly Off</span>
                                            <span className="font-bold text-gray-900">{row.w}</span>
                                          </div>
                                          <div className="flex justify-between gap-2">
                                            <span>Holiday</span>
                                            <span className="font-bold text-gray-900">{row.o}</span>
                                          </div>
                                        </div>
                                      </td>
                                    </>
                                  )}

                                  {periodMode === 'month' && (
                                    <>
                                      <td className="px-3 py-2 text-center text-[12px] font-bold text-gray-700 align-middle">
                                        {row.totalDays}
                                      </td>
                                      <td className="px-3 py-2 text-center text-[12px] font-bold text-green-700 align-middle">
                                        {row.p}
                                      </td>
                                      <td className="px-3 py-2 text-center text-[12px] font-bold text-red-700 align-middle">
                                        {row.a}
                                      </td>
                                      <td className="px-3 py-2 text-center text-[12px] font-bold text-yellow-700 align-middle">
                                        {row.hd}
                                      </td>
                                      <td className="px-3 py-2 text-center text-[12px] font-bold text-gray-500 align-middle">
                                        {row.w}
                                      </td>
                                      <td className="px-3 py-2 text-center text-[12px] font-bold text-purple-700 align-middle">
                                        {row.o}
                                      </td>
                                      <td className="px-3 py-2 text-center align-middle">
                                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[12px] font-black bg-blue-50 text-blue-700 border border-blue-200">
                                          {row.totalPunches || 0}
                                        </span>
                                      </td>
                                    </>
                                  )}

                                  <td className="px-2 py-2 text-center align-middle whitespace-nowrap">
                                    <span className="text-[12px] font-extrabold text-gray-900">
                                      {row.hours}h
                                    </span>
                                  </td>
                                  <td className="px-2.5 py-2 text-center align-middle whitespace-nowrap">
                                    {row.pr_ot_applicable !== undefined &&
                                    row.pr_ot_applicable !== null &&
                                    row.pr_ot_applicable !== 'YES' ? (
                                      <span className="text-[11px] text-gray-400 font-medium italic">
                                        Not Assigned
                                      </span>
                                    ) : Number(row.otHours || 0) > 0 ? (
                                      <span className="px-2 py-0.5 rounded font-bold text-green-700 bg-green-50 border border-green-200 text-[12px] inline-block">
                                        {formatDecimalHours(row.otHours, true)}
                                      </span>
                                    ) : (
                                      <span className="text-[12px] text-gray-400">-</span>
                                    )}
                                  </td>
                                </tr>

                                {periodMode === 'month' && expandedEmployeeId === row.id && (
                                  <tr>
                                    <td colSpan={10} className="bg-gray-50/50 p-5 border-b border-gray-200">
                                      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
                                        <div className="px-6 py-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
                                          <h3 className="text-[12px] font-black text-gray-400 uppercase tracking-widest">
                                            Daily Breakdown - {format(selectedDate, 'MMMM yyyy')}
                                          </h3>
                                          <div className="flex items-center gap-3 flex-wrap">
                                            <LegendItem label="Present" color="bg-emerald-100" />
                                            <LegendItem label="On Duty" color="bg-purple-100" />
                                            <LegendItem label="Week-Off" color="bg-blue-100" />
                                            <LegendItem label="Absent" color="bg-red-100" />
                                            <LegendItem label="Leave" color="bg-amber-100" />
                                            <LegendItem label="Half-Day" color="bg-orange-100" />
                                            <LegendItem label="Holiday" color="bg-fuchsia-100" />
                                          </div>
                                        </div>

                                        <div className="p-4 overflow-x-auto">
                                          <div className="flex w-full min-w-[850px] border border-gray-300 bg-white">
                                            {eachDayOfInterval({
                                              start: parseYMD(dateRange.start),
                                              end: parseYMD(dateRange.end),
                                            }).map((day, i) => {
                                              const dayStr = format(day, 'yyyy-MM-dd');
                                              const record = row.records.find(
                                                (r) => r.date === dayStr
                                              );
                                              const st = getRecordEffectiveStatus(
                                                record,
                                                dayStr,
                                                rowDept,
                                                companyHolidays,
                                                autoSundayWO
                                              );
                                              const matchedHol = findApplicableHolidayForEmployee(
                                                companyHolidays,
                                                dayStr,
                                                rowDept
                                              );
                                              const isSunday = day.getDay() === 0;
                                              const cellDetail =
                                                record?.attendanceDetail ||
                                                (matchedHol
                                                  ? holidayStatusAndDetail(
                                                      matchedHol.pr_holiday_name
                                                    ).detail
                                                  : isSunday && isAutoSundayWeekOffForDate(autoSundayWO, dayStr)
                                                    ? 'Sunday Week-Off'
                                                    : '');
                                              return (
                                                <DayBox
                                                  key={i}
                                                  day={day}
                                                  status={st}
                                                  detail={cellDetail}
                                                  inTime={record?.inTime || record?.checkIn}
                                                  outTime={record?.outTime || record?.checkOut}
                                                />
                                              );
                                            })}
                                          </div>
                                        </div>

                                        {/* Month Biometric Punch Records & Logs */}
                                        <div className="p-5 border-t border-gray-100 bg-[#FAFCFF]">
                                          {(() => {
                                            const monthlyLogRows = buildMonthlyPunchLogRows(
                                              row.records,
                                              dateRange.start,
                                              dateRange.end,
                                              rowDept,
                                              companyHolidays,
                                              autoSundayWO
                                            );
                                            const activeDaysCount = monthlyLogRows.filter(
                                              (item) =>
                                                item.hasPunch ||
                                                item.effStatus === 'PRESENT' ||
                                                item.effStatus === 'HALF_DAY'
                                            ).length;
                                            const holidayOffCount = monthlyLogRows.filter(
                                              (item) => item.isHolidayOrOff && !item.hasPunch
                                            ).length;
                                            return (
                                              <>
                                                <div className="flex flex-wrap items-center justify-between mb-3 gap-2">
                                                  <div className="flex items-center gap-3">
                                                    <h4 className="text-[12px] font-black text-gray-800 uppercase tracking-wider flex items-center gap-2">
                                                      <div className="w-2 h-2 rounded-full bg-blue-600 animate-pulse" />
                                                      Biometric Punch Records &amp; Logs
                                                    </h4>
                                                  </div>
                                                  <div className="flex items-center gap-2 text-[11px] font-bold text-gray-500">
                                                    <span>
                                                      {activeDaysCount} Active{' '}
                                                      {activeDaysCount === 1 ? 'Day' : 'Days'}
                                                    </span>
                                                    {holidayOffCount > 0 && (
                                                      <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
                                                        {holidayOffCount}{' '}
                                                        {holidayOffCount === 1
                                                          ? 'Holiday / Off'
                                                          : 'Holidays / Off'}
                                                      </span>
                                                    )}
                                                  </div>
                                                </div>

                                                <div
                                                  ref={monthLogScrollRef}
                                                  className="overflow-x-auto max-h-[400px] overflow-y-auto border border-gray-200 rounded-xl bg-white shadow-sm"
                                                >
                                                  <table className="w-full text-left text-[12px]">
                                                    <thead className="bg-[#F1F5F9] text-gray-700 uppercase text-[11px] font-black sticky top-0 border-b border-gray-200 z-10">
                                                      <tr>
                                                        <th className="px-4 py-2.5">Date</th>
                                                        <th className="px-3 py-2.5 text-center">
                                                          Status
                                                        </th>
                                                        <th className="px-3 py-2.5">In Time</th>
                                                        <th className="px-3 py-2.5">Out Time</th>
                                                        <th className="px-4 py-2.5">
                                                          Punch Records 
                                                        </th>
                                                        <th className="px-3 py-2.5">Work Hours</th>
                                                        <th className="px-3 py-2.5 text-center">
                                                          OT Hours
                                                        </th>
                                                        <th className="px-4 py-2.5">Remarks</th>
                                                        <th className="px-3 py-2.5 text-center">
                                                          Action
                                                        </th>
                                                      </tr>
                                                    </thead>
                                                    <tbody className="divide-y divide-gray-100">
                                                      {monthlyLogRows.map(
                                                        ({
                                                          record: r,
                                                          effStatus,
                                                          holDetail,
                                                          isHolidayOrOff,
                                                        }) => {
                                                          const isNight = isNightShiftRecord(r);
                                                          const resolved = resolveShiftTimes(
                                                            r.punchRecords,
                                                            r.checkIn,
                                                            r.checkOut,
                                                            isNight
                                                          );
                                                          const parsed = parsePunchRecords(
                                                            r.punchRecords,
                                                            resolved.inTime,
                                                            resolved.outTime,
                                                            r.date
                                                          );
                                                          let resolvedDetail = r.attendanceDetail || '';
                                                          if (
                                                            isHolidayOrOff &&
                                                            holDetail &&
                                                            (!resolvedDetail ||
                                                              resolvedDetail === '-' ||
                                                              resolvedDetail
                                                                .toLowerCase()
                                                                .includes('absent'))
                                                          ) {
                                                            resolvedDetail = holDetail;
                                                          }
                                                          if (!resolvedDetail) {
                                                            resolvedDetail = holDetail || '-';
                                                          }
                                                          const calcH = calculateEffectiveWorkHours(
                                                            r.workHours,
                                                            r.checkIn,
                                                            r.checkOut,
                                                            r.punchRecords,
                                                            resolvedDetail
                                                          );
                                                          const hasInRow = Boolean(
                                                            resolved.inTime &&
                                                              resolved.inTime !== '-' &&
                                                              resolved.inTime !== '00:00:00'
                                                          );
                                                          const hasOutRow = Boolean(
                                                            resolved.outTime &&
                                                              resolved.outTime !== '-' &&
                                                              resolved.outTime !== '00:00:00'
                                                          );
                                                          const isPastRow =
                                                            Boolean(
                                                              r.date &&
                                                                r.date <
                                                                  format(new Date(), 'yyyy-MM-dd')
                                                            );
                                                          const isMissedRow =
                                                            !isHolidayOrOff &&
                                                            (!hasInRow || !hasOutRow) &&
                                                            (hasInRow || hasOutRow) &&
                                                            (isPastRow || !hasInRow);
                                                          const rowMissedInfo = isMissedRow
                                                            ? getMissedPunchInfo(
                                                                parsed.punches,
                                                                hasInRow,
                                                                hasOutRow
                                                              )
                                                            : null;
                                                          const isRowAbsent24h =
                                                            isMissedRow &&
                                                            (effStatus === 'ABSENT' ||
                                                              hasMissedPunchElapsed24h(
                                                                r.date,
                                                                hasInRow
                                                                  ? resolved.inTime
                                                                  : resolved.outTime,
                                                                parsed.punches[0]?.time
                                                              ));
                                                          const rowOtApplicable =
                                                            row.pr_ot_applicable === undefined ||
                                                            row.pr_ot_applicable === null ||
                                                            row.pr_ot_applicable === 'YES';
                                                          const rInForOt =
                                                            resolved.inTime !== '-'
                                                              ? resolved.inTime
                                                              : r.checkIn || '-';
                                                          const rOutForOt =
                                                            resolved.outTime !== '-'
                                                              ? resolved.outTime
                                                              : r.checkOut || '-';
                                                          const rowOtHours =
                                                            computeAttendanceRowOtHours({
                                                              row: { ...row, ...r },
                                                              effCheckIn: rInForOt,
                                                              effCheckOut: rOutForOt,
                                                              workedHours: calcH,
                                                              effectiveStatus: effStatus,
                                                            });

                                                          return (
                                                            <tr
                                                              key={r.date}
                                                              className={
                                                                isHolidayOrOff &&
                                                                parsed.count === 0
                                                                  ? 'bg-indigo-50/30 hover:bg-indigo-50/60'
                                                                  : effStatus === 'ABSENT' &&
                                                                      parsed.count === 0
                                                                    ? 'bg-rose-50/25 hover:bg-rose-50/50'
                                                                    : 'hover:bg-blue-50/50'
                                                              }
                                                            >
                                                              <td className="px-4 py-2.5 font-bold text-blue-600 whitespace-nowrap">
                                                                {format(
                                                                  parseYMD(r.date),
                                                                  'dd MMM yyyy (EEE)'
                                                                )}
                                                              </td>
                                                              <td className="px-3 py-2.5 text-center">
                                                                {isMissedRow && rowMissedInfo ? (
                                                                  isRowAbsent24h ? (
                                                                    <div className="flex flex-col items-center gap-0.5">
                                                                      <StatusBadge
                                                                        status="ABSENT"
                                                                        inTime={resolved.inTime}
                                                                        outTime={resolved.outTime}
                                                                        detail={resolvedDetail}
                                                                        leaveDuration={
                                                                          r.leaveDuration
                                                                        }
                                                                      />
                                                                      <span className="text-[10px] font-bold text-pink-700">
                                                                        {rowMissedInfo.absentReason}
                                                                      </span>
                                                                    </div>
                                                                  ) : (
                                                                    <span className="inline-flex items-center px-3 py-0.5 rounded-full text-[11px] font-black uppercase border bg-gradient-to-r from-pink-600 via-rose-600 to-pink-700 text-white border-pink-800">
                                                                      {rowMissedInfo.pendingLabel}
                                                                    </span>
                                                                  )
                                                                ) : (
                                                                  <StatusBadge
                                                                    status={effStatus}
                                                                    inTime={resolved.inTime}
                                                                    outTime={resolved.outTime}
                                                                    detail={resolvedDetail}
                                                                    leaveDuration={r.leaveDuration}
                                                                  />
                                                                )}
                                                              </td>
                                                              <td className="px-3 py-2.5 font-bold text-gray-700 whitespace-nowrap">
                                                                {hasInRow ? (
                                                                  formatTime24Short(resolved.inTime)
                                                                ) : isMissedRow && hasOutRow ? (
                                                                  <span className="px-2 py-0.5 rounded text-[11px] font-black bg-pink-100 text-pink-800 border border-pink-300">
                                                                    {isPastRow
                                                                      ? 'Missed Check-in'
                                                                      : 'Missing Check-in'}
                                                                  </span>
                                                                ) : (
                                                                  '-'
                                                                )}
                                                              </td>
                                                              <td className="px-3 py-2.5 font-bold text-gray-700 whitespace-nowrap">
                                                                {hasOutRow ? (
                                                                  formatTime24Short(
                                                                    resolved.outTime
                                                                  )
                                                                ) : isMissedRow && hasInRow ? (
                                                                  <span className="px-2 py-0.5 rounded text-[11px] font-black bg-pink-100 text-pink-800 border border-pink-300">
                                                                    {isPastRow
                                                                      ? 'Missed Check-out'
                                                                      : 'Missing Check-out'}
                                                                  </span>
                                                                ) : (
                                                                  '-'
                                                                )}
                                                              </td>
                                                              <td className="px-4 py-2.5 text-[11px] font-mono text-gray-700 max-w-[300px]">
                                                                {parsed.count === 0 ? (
                                                                  '-'
                                                                ) : (
                                                                  <div className="flex flex-wrap gap-x-3 gap-y-0.5">
                                                                    {parsed.dateGroups
                                                                      .flatMap((g) => g.lines)
                                                                      .map((line, lIdx) => (
                                                                        <span
                                                                          key={lIdx}
                                                                          className={
                                                                            line.includes('— IN')
                                                                              ? 'text-emerald-700 font-semibold whitespace-nowrap'
                                                                              : line.includes('— OUT')
                                                                                ? 'text-amber-700 font-semibold whitespace-nowrap'
                                                                                : 'text-gray-700 whitespace-nowrap'
                                                                          }
                                                                        >
                                                                          {line}
                                                                        </span>
                                                                      ))}
                                                                  </div>
                                                                )}
                                                              </td>
                                                              <td className="px-3 py-2.5 font-black text-gray-900 whitespace-nowrap">
                                                                {formatDecimalHours(calcH, true)}
                                                              </td>
                                                              <td className="px-3 py-2.5 text-center whitespace-nowrap">
                                                                {!rowOtApplicable ? (
                                                                  <span
                                                                    className="text-[11px] text-gray-400"
                                                                    title="Overtime not assigned"
                                                                  >
                                                                    -
                                                                  </span>
                                                                ) : isMissedRow ||
                                                                  !hasInRow ||
                                                                  !hasOutRow ? (
                                                                  <span className="text-[12px] text-gray-400">
                                                                    -
                                                                  </span>
                                                                ) : rowOtHours > 0 ? (
                                                                  <span className="px-2 py-0.5 rounded font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 text-[11px] inline-block">
                                                                    {formatDecimalHours(
                                                                      rowOtHours,
                                                                      true
                                                                    )}
                                                                  </span>
                                                                ) : (
                                                                  <span className="text-[12px] text-gray-400">
                                                                    -
                                                                  </span>
                                                                )}
                                                              </td>
                                                              <td className="px-4 py-2.5 text-[11px] text-gray-600 italic min-w-[200px] max-w-sm whitespace-normal break-words leading-relaxed">
                                                                {resolvedDetail}
                                                              </td>
                                                              <td className="px-3 py-2.5 text-center whitespace-nowrap">
                                                                <button
                                                                  type="button"
                                                                  onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    handleEdit(
                                                                      row.id ?? row.pr_employee_id ?? '',
                                                                      r.date
                                                                    );
                                                                  }}
                                                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md"
                                                                >
                                                                  <Edit2 className="w-3 h-3" />
                                                                  Edit
                                                                </button>
                                                              </td>
                                                            </tr>
                                                          );
                                                        }
                                                      )}
                                                      {monthlyLogRows.length === 0 && (
                                                        <tr>
                                                          <td
                                                            colSpan={9}
                                                            className="px-6 py-8 text-center text-gray-400 italic"
                                                          >
                                                            No punch or holiday records found for
                                                            this month.
                                                          </td>
                                                        </tr>
                                                      )}
                                                    </tbody>
                                                  </table>
                                                </div>
                                              </>
                                            );
                                          })()}
                                        </div>
                                      </div>
                                    </td>
                                  </tr>
                                )}
                              </React.Fragment>
                            );
                          })}
                        </React.Fragment>
                      ))
                    ) : (
                      <tr>
                        <td
                          colSpan={periodMode === 'week' ? 11 : 10}
                          className="px-6 py-16 text-center text-gray-400 italic font-medium"
                        >
                          No attendance records found for this period.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          {/* Mobile Card List View (< 768px) for Detailed Report mode */}
          {isRowViewMode && effectiveTableDensity === 'detailed' && (
            <div className="block md:hidden divide-y divide-gray-200 bg-white">
              {displayedDayOrCustomRows.length > 0 ? (
                displayedDayOrCustomRows.map((item, idx) => (
                  <div
                    key={`mob-${item.raw.pr_attendance_id || item.empIdKey}-${item.dateStr}-${idx}`}
                    className={`p-4 space-y-2 ${
                      item.isMissed && !item.missedElapsed24h
                        ? 'bg-pink-50 border-l-4 border-l-pink-600'
                        : 'bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="text-sm font-bold text-gray-900">{item.displayName}</div>
                        <div className="text-xs text-blue-600 font-semibold">
                          ID: {item.displayEmpId} | {formatDisplayDate(item.dateStr)}
                        </div>
                      </div>
                      <StatusBadge
                        status={item.effectiveStatus}
                        inTime={item.inTime}
                        outTime={item.outTime}
                        detail={item.remarks}
                        leaveDuration={item.raw.leaveDuration}
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-xs text-gray-600 bg-gray-50 p-2.5 rounded-lg border border-gray-100">
                      <div>
                        Check In:{' '}
                        <span className="font-bold text-gray-900">
                          {item.hasIn ? formatTime12h(item.inTime) : '-'}
                        </span>
                      </div>
                      <div>
                        Check Out:{' '}
                        <span className="font-bold text-gray-900">
                          {item.hasOut ? formatTime12h(item.outTime) : '-'}
                        </span>
                      </div>
                      <div>
                        Work Hours:{' '}
                        <span className="font-bold text-gray-900">
                          {formatDecimalHours(item.workedHoursReport)}
                        </span>
                      </div>
                      <div>
                        OT Hours:{' '}
                        <span className="font-bold text-gray-900">
                          {item.otHours > 0 ? formatDecimalHours(item.otHours) : '-'}
                        </span>
                      </div>
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => handleEdit(item.raw.id ?? item.raw.pr_employee_id ?? '', item.dateStr)}
                        className="text-xs font-bold text-blue-600 hover:text-blue-800"
                      >
                        Edit Record →
                      </button>
                    </div>
                  </div>
                ))
              ) : (
                <div className="p-6 text-center text-gray-500 text-xs">
                  No attendance records found.
                </div>
              )}
            </div>
          )}

          {/* Bottom Date Pagination Bar (Custom Range Date-Wise) */}
          {periodMode === 'custom' &&
            customViewMode === 'date-wise' &&
            uniqueDates.length > 1 && (
              <div className="px-4 py-2.5 bg-slate-50/80 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs text-slate-600">
                  Showing <strong className="text-slate-900">{displayedDayOrCustomRows.length}</strong>{' '}
                  records · <strong className="text-slate-900">{formatDisplayDate(currentDateStr)}</strong>{' '}
                  (Day {safeDateIndex + 1} of {uniqueDates.length})
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCurrentDateIndex((p) => Math.max(0, p - 1))}
                    disabled={safeDateIndex === 0}
                    className="h-8 px-2.5 border border-slate-200 bg-white rounded-md text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 flex items-center gap-1 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>Prev</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setCurrentDateIndex((p) => Math.min(uniqueDates.length - 1, p + 1))
                    }
                    disabled={safeDateIndex >= uniqueDates.length - 1}
                    className="h-8 px-2.5 border border-slate-200 bg-white rounded-md text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 flex items-center gap-1 cursor-pointer"
                  >
                    <span>Next</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
        </div>
      </div>

      {/* Modals */}
      <DailySummaryReportModal
        open={isSummaryModalOpen}
        onClose={() => setIsSummaryModalOpen(false)}
        targetDate={targetSummaryDate}
        dailySummary={dailySummary}
        overallCounts={dailySummaryCounts}
        onDownloadPdf={handleDownloadSummaryPDF}
      />

      {process.env.NODE_ENV === 'development' && (
        <DeleteAttendanceModal
          open={showDeleteModal}
          onClose={() => setShowDeleteModal(false)}
          onConfirm={handleDeleteAttendance}
          loading={deleteLoading}
          companyName={selectedCompany?.pr_company_name || 'Selected'}
          startDate={deleteStartDate}
          endDate={deleteEndDate}
          onStartDateChange={setDeleteStartDate}
          onEndDateChange={setDeleteEndDate}
          employeeLabel={
            selectedEmployee ? getEmployeeDisplayName(selectedEmployee) : 'All Employees'
          }
        />
      )}

      <MultiplePunchesModal
        open={showMultiplePunchesModal}
        onClose={() => setShowMultiplePunchesModal(false)}
        loading={loadingMultiplePunches}
        rows={filteredMultiplePunches}
        search={multiplePunchesSearch}
        onSearchChange={setMultiplePunchesSearch}
        startDate={multiplePunchesStartDate}
        endDate={multiplePunchesEndDate}
        onStartDateChange={setMultiplePunchesStartDate}
        onEndDateChange={setMultiplePunchesEndDate}
        onApplyFilters={() => fetchMultiplePunches()}
        onExportExcel={handleDownloadMultiplePunchesExcel}
      />

      <EmployeePhotoPreviewModal
        photo={previewPhoto}
        onClose={() => setPreviewPhoto(null)}
      />
    </div>
  );
}
