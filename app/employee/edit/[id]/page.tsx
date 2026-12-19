'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter, useParams } from 'next/navigation';
import { getFormatter, getValidator, capitalizeWords, validateAlphabetic, validatePastDate, validatePastCalendarDate, validateEmployeeDOB, getTodayISODate, validateName, validateNameOptional, validateEmail, validatePhone, validatePhoneOptional, validatePincode, validateYearOfPassing, formatYear, validateIFSC, validateAccountNumber, validateUPI, validateLicenseNumber, formatDocumentNumber, normalizeDocumentType, validateEmployeeDocuments, validateCalendarDate, validateBankDetails, calculateExperienceYears } from '@/lib/validations';
import { parseModuleError } from '@/lib/errorModuleParser';
import { useModal } from '@/components/ModalProvider';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from "@/app/utils/authHelper";
import { clearApiCache, fetchWithCache, getCachedData } from "@/lib/apiCache";
import { parseJsonSafely } from "@/lib/safeJson";
import { formatEmployeeName } from "@/lib/utils/employeeFilter";
import { getEmployeeMasterReturnUrl } from "@/lib/utils/employeeListState";
import { SalaryStructureForm, SalaryStructureFormHandle } from '@/components/SalaryStructureForm';
import { LeaveCheckboxDropdown } from '@/components/LeaveCheckboxDropdown';
import { EmployeeBottomActionBar } from '@/components/EmployeeBottomActionBar';
import { ScanFace, Camera, ShieldCheck, Clock, Trash2 } from 'lucide-react';
import {
    lookupPincode,
    INDIAN_STATES,
    getDistrictsForState,
    sanitizeAlphabeticLocation,
    type PincodeStatus
} from '@/lib/indiaLocations';

const isStandardInterval = (val: string | number | null | undefined) => {
    if (val === null || val === undefined) return true;
    const s = val.toString();
    return ['', '0', '15', '30', '45', '60'].includes(s);
};

const formatHoursToHM = (hours: number | string | null | undefined) => {
    if (hours === null || hours === undefined || hours === '') return '-';
    const hrs = typeof hours === 'string' ? parseFloat(hours) : hours;
    if (isNaN(hrs) || hrs === 0) return '-';

    const totalMinutes = Math.round(hrs * 60);
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;

    if (h === 0) return `${m}m`;
    if (m === 0) return `${h}h`;
    return `${h}h ${m}m`;
};

const formatDateToYYYYMMDD = (dateInput: any) => {
    if (!dateInput) return '';
    if (typeof dateInput === 'string') {
        const s = dateInput.trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
        if (s.includes('T')) return s.split('T')[0];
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
        return new Date(year, month - 1, day).toLocaleDateString('en-GB');
    }
    const date = new Date(dateInput);
    if (isNaN(date.getTime())) return '';
    return date.toLocaleDateString('en-GB');
};

const parseDateLocal = (dateInput: any) => {
    const yyyymmdd = formatDateToYYYYMMDD(dateInput);
    if (!yyyymmdd) return new Date(0);
    const [year, month, day] = yyyymmdd.split('-').map(Number);
    return new Date(year, month - 1, day);
};

export default function EditEmployeePage() {
    const router = useRouter();
    const params = useParams();
    const id = (Array.isArray(params?.id) ? params.id[0] : params?.id) as string | undefined;
    const { showAlert, showConfirm } = useModal();
    const { hasPermission } = usePermissions();


    const [loading, setLoading] = useState(true); // Start loading true
    const [saving, setSaving] = useState(false);
    const [stepSavedMessage, setStepSavedMessage] = useState('');
    const [currentStep, setCurrentStep] = useState(0);
    const [viewMode, setViewMode] = useState<'steps' | 'scroll'>('steps');
    const isClickScrolling = useRef(false);
    const [todayStr, setTodayStr] = useState('');

    // Face Templates & Biometric Enrolment State
    const [faceTemplates, setFaceTemplates] = useState<any[]>([]);
    const [isDeletingFace, setIsDeletingFace] = useState(false);
    const [showDeleteFaceModal, setShowDeleteFaceModal] = useState(false);
    const [targetDeleteTemplateId, setTargetDeleteTemplateId] = useState<string | null>(null);

    const fetchFaceTemplates = useCallback((empId: string) => {
        authenticatedFetch(`/api/face-templates?employee_id=${encodeURIComponent(empId)}`)
            .then((res) => res.json())
            .then((res) => {
                if (res?.data && Array.isArray(res.data)) {
                    setFaceTemplates(res.data);
                }
            })
            .catch((err) => console.error('Error fetching face templates:', err));
    }, []);

    const handleDeleteFaceTemplates = async (singleTemplateId?: string) => {
        setIsDeletingFace(true);
        try {
            const empIdOrPrId = employee?.pr_employee_id || id || '';
            const url = singleTemplateId
                ? `/api/face-templates?template_id=${encodeURIComponent(singleTemplateId)}`
                : `/api/face-templates?employee_id=${encodeURIComponent(empIdOrPrId)}`;

            const res = await authenticatedFetch(url, { method: 'DELETE' });
            const result = await res.json();

            if (res.ok && result.success) {
                clearApiCache('/api/employee');
                if (singleTemplateId) {
                    setFaceTemplates(prev => prev.filter(t => t.template_id !== singleTemplateId));
                } else {
                    setFaceTemplates([]);
                }
            } else {
                await showAlert(result.message || 'Failed to delete face templates', 'error');
            }
        } catch (err: any) {
            console.error('Error deleting face templates:', err);
            await showAlert('Error deleting face templates', 'error');
        } finally {
            setIsDeletingFace(false);
            setShowDeleteFaceModal(false);
            setTargetDeleteTemplateId(null);
        }
    };

    useEffect(() => {
        setTodayStr(getTodayISODate());
    }, []);

    useEffect(() => {
        // 1. Center active step pill tab
        const pill = document.getElementById(`step-pill-edit-${currentStep}`);
        if (pill) {
            pill.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
        }

        // 2. Reset scroll to top in steps wizard mode, or scroll to section in scroll mode
        if (viewMode === 'steps') {
            const mainContainer = document.getElementById('main-content') || document.querySelector('.overflow-y-auto');
            if (mainContainer) {
                mainContainer.scrollTo({ top: 0, behavior: 'smooth' });
            }
            window.scrollTo({ top: 0, behavior: 'smooth' });
        } else if (isClickScrolling.current) {
            const elem = document.getElementById(`edit-step-${currentStep}`);
            if (elem) {
                let parent = elem.parentElement;
                while (parent) {
                    const style = window.getComputedStyle(parent);
                    const isScrollable = (style.overflowY === 'auto' || style.overflowY === 'scroll') && parent.scrollHeight > parent.clientHeight;
                    if (isScrollable) {
                        const topOffset = 107;
                        const elementTop = elem.getBoundingClientRect().top;
                        const parentTop = parent.getBoundingClientRect().top;
                        parent.scrollTo({
                            top: parent.scrollTop + (elementTop - parentTop) - topOffset,
                            behavior: 'smooth'
                        });
                        break;
                    }
                    parent = parent.parentElement;
                }

                const yOffset = -107;
                const y = elem.getBoundingClientRect().top + window.pageYOffset + yOffset;
                window.scrollTo({ top: y, behavior: 'smooth' });
            }
            setTimeout(() => {
                isClickScrolling.current = false;
            }, 600);
        }
    }, [currentStep, viewMode]);

    // Scroll spy: Update active step pill when scrolling manually
    useEffect(() => {
        if (viewMode !== 'scroll') return;

        const handleScroll = () => {
            if (isClickScrolling.current) return;
            const sectionIds = ['edit-step-0', 'edit-step-1', 'edit-step-2', 'edit-step-3', 'edit-step-4', 'edit-step-5', 'edit-step-6', 'edit-step-7'];

            for (let i = sectionIds.length - 1; i >= 0; i--) {
                const elem = document.getElementById(sectionIds[i]);
                if (elem) {
                    const elemTop = elem.getBoundingClientRect().top;
                    if (elemTop <= 160) {
                        setCurrentStep(i);
                        break;
                    }
                }
            }
        };

        const container = document.querySelector('.overflow-y-auto') || window;
        container.addEventListener('scroll', handleScroll, { passive: true });
        return () => container.removeEventListener('scroll', handleScroll);
    }, [viewMode]);
    const [companies, setCompanies] = useState<any[]>([]);
    const [departments, setDepartments] = useState<any[]>([]);
    const [subdepartments, setSubdepartments] = useState<any[]>([]);
    const [designations, setDesignations] = useState<any[]>([]);
    const [reportingOptions, setReportingOptions] = useState<any[]>([]);

    useEffect(() => {
        const loadHierarchyApprovers = async () => {
            try {
                const res = await authenticatedFetch('/api/settings/hierarchy');
                const json = await res.json();
                if (json?.success && Array.isArray(json.data)) {
                    const tiers: any[] = Array.isArray(json.tiers) ? json.tiers : [];
                    const assignedNames = new Set<string>();
                    for (const t of tiers) {
                        const desc = t.pr_description || '';
                        const match = desc.match(/Assigned:\s*([^·]+)/i);
                        if (match && match[1]) {
                            assignedNames.add(match[1].trim().toLowerCase());
                        }
                    }
                    const list = json.data.filter((emp: any) =>
                        assignedNames.has((emp.pr_employee_name || '').trim().toLowerCase())
                    );
                    setReportingOptions(list);
                }
            } catch {}
        };
        loadHierarchyApprovers();
    }, []);

    const [employee, setEmployee] = useState({
        pr_employee_id: '',
        pr_company_id: '',
        pr_employee_code: '',
        pr_first_name: '',
        pr_middle_name: '',
        pr_last_name: '',
        pr_gender: '',
        pr_dob: '',
        pr_blood_group: '',
        pr_email: '',
        pr_phone: '',
        pr_emergency_contact: '',
        pr_department_id: '',
        pr_subcategory_id: '',
        pr_subcategory_name: '',
        pr_designation_id: '',
        pr_reporting_to: '',
        pr_department_name: '',
        pr_designation_name: '',
        pr_employee_type: '',
        pr_salary_type: '',
        pr_date_of_joining: '',
        pr_has_previous_experience: false,
        pr_salary_currency: 'INR',
        pr_employment_status: 'ACTIVE',
        pr_is_active: 1,
        pr_license_number: '',
        pr_license_expiry: '',
        pr_photo: '',
        pr_date_of_releaving: '',
        pr_reason_for_leaving: '',
        // Shift Allocation
        pr_shift_id: '',
        pr_shift_code: '',
        pr_shift_name: '',
        pr_shift_start_time: '',
        pr_shift_end_time: '',
        pr_grace_in_minutes: 0,
        pr_grace_out_minutes: 0,
        pr_is_night_shift: false,
        pr_weekly_off: '',
        // Salary Allocation
        pr_payment_mode: '',
        pr_pay_cycle: '',
        pr_salary_effective_from: '',
        pr_salary_category: '',
        pr_pan_number: '',
        pr_aadhaar_number: '',
        pr_pf_number: '',
        pr_esi_number: '',
        // OT Time Details
        pr_ot_applicable: '',
        pr_ot_date: '',
        pr_min_working_hours: '',
        pr_max_ot_hours: '',
        pr_ot_rate_per_hour: '',
        pr_approval_required: false,
        pr_include_pre_shift_ot: false,
        pr_ot_interval_minutes: '',
        // Total Hours & Half-Day Salary Calculation (Employee-wise)
        pr_enable_custom_hours_salary: false,
        pr_more_than_half_day_hours: '',
        pr_custom_min_work_hours: '',
        pr_custom_work_interval_minutes: '',
        pr_auto_half_day_enabled: false,
    });

    const [addresses, setAddresses] = useState([
        {
            pr_address_type: 'PERMANENT',
            pr_address_line1: '',
            pr_address_line2: '',
            pr_city: '',
            pr_district: '',
            pr_state: '',
            pr_country: '',
            pr_pincode: '',
        }
    ]);
    const [pincodeLoading, setPincodeLoading] = useState<Record<number, boolean>>({});
    const [pincodeStatus, setPincodeStatus] = useState<Record<number, PincodeStatus>>({});
    const pincodeLookupSeqRef = useRef<Record<number, number>>({});

    const [qualifications, setQualifications] = useState<any[]>([]);
    const [experiences, setExperiences] = useState<any[]>([]);
    const [documents, setDocuments] = useState<any[]>([]);
    const [leaveTypes, setLeaveTypes] = useState<any[]>([]);
    const [shifts, setShifts] = useState<any[]>([]);
    const [otRules, setOtRules] = useState<any[]>([]);
    const [leaveEntitlements, setLeaveEntitlements] = useState<any[]>([]);

    // Shift Assignment state
    const [shiftAssignments, setShiftAssignments] = useState<any[]>([]);
    const [shiftAssignmentLoading, setShiftAssignmentLoading] = useState(false);
    const [shiftAssignmentSaving, setShiftAssignmentSaving] = useState(false);
    const [newAssignment, setNewAssignment] = useState({
        pr_shift_id: '',
        pr_from_date: '',
        pr_to_date: '',
        pr_is_temporary: false,
    });

    // --- Permission Step State ---
    const [permissionCategories, setPermissionCategories] = useState<any[]>([]);
    const [permissionHistory, setPermissionHistory] = useState<any[]>([]);
    const [permissionLoading, setPermissionLoading] = useState(false);
    const [permissionSaving, setPermissionSaving] = useState(false);
    const [permForm, setPermForm] = useState({
        pr_date: formatDateToYYYYMMDD(new Date()),
        pr_from_time: '09:00',
        pr_to_time: '09:30',
        pr_duration_minutes: 30,
        pr_reason: '',
        pr_permission_category_id: '',
        pr_status: 'APPROVED',
    });

    const [editPermissionModal, setEditPermissionModal] = useState<any>({
        isOpen: false,
        pr_permission_id: '',
        pr_date: '',
        pr_from_time: '',
        pr_to_time: '',
        pr_duration_minutes: 0,
        pr_reason: '',
        pr_permission_category_id: '',
        pr_status: 'APPROVED',
    });

    // --- Leave Application Step State ---
    const [empLeaveTypes, setEmpLeaveTypes] = useState<any[]>([]);
    const [empLeaveEntitlements, setEmpLeaveEntitlements] = useState<any[]>([]);
    const [originalEmpLeaveEntitlements, setOriginalEmpLeaveEntitlements] = useState<any[]>([]);
    const [empLeaveHistory, setEmpLeaveHistory] = useState<any[]>([]);
    const [leaveAppTab, setLeaveAppTab] = useState<'entitlements' | 'history'>('entitlements');
    const [leaveAppLoading, setLeaveAppLoading] = useState(false);
    const [leaveAppSaving, setLeaveAppSaving] = useState(false);
    const [leaveForm, setLeaveForm] = useState({
        pr_leave_type_id: '',
        pr_from_date: '',
        pr_to_date: '',
        pr_status: 'PENDING',
        pr_leave_duration: 'Full Day',
    });
    const [leaveTotalDays, setLeaveTotalDays] = useState(0);
    const [editingLeave, setEditingLeave] = useState<any>(null);
    const [editLeaveData, setEditLeaveData] = useState<any>({
        pr_leave_request_id: '',
        pr_leave_type_id: '',
        pr_from_date: '',
        pr_to_date: '',
        pr_total_days: 0,
        pr_status: 'PENDING',
        pr_leave_duration: 'Full Day',
    });
    const salaryStructureRef = useRef<SalaryStructureFormHandle>(null);
    const [salaryDetails, setSalaryDetails] = useState<any>({
        ctc: '',
        isMonthly: true,
        pr_tax_regime: 'NEW' as 'OLD' | 'NEW',
        pr_formula_mode: 'OLD' as 'OLD' | 'NEW',
        pr_basic_percent: 40,
        pr_hra_percent: 20,
        pr_da_percent: 10,
        pr_lta_percent: 5,
        pr_special_allowance_percent: 15,
        pr_bonus_percent: 10,
        pr_pf_percent: 0,
        pr_pf_amount: 0,
        pr_pf_include_attendance: 0,
        pr_esi_percent: 0,
        pr_esi_include_attendance: 0,
        epfApplicable: false,
        esiApplicable: false,
        pr_professional_tax: 0,
        pr_tds: 0,
        pr_split_amount: 0,
        pr_effective_from: new Date().toISOString().split('T')[0],
        pr_effective_to: '',
    });
    const [existingEmployees, setExistingEmployees] = useState<any[]>([]);
    const [errors, setErrors] = useState<{ [key: string]: string }>({});
    const [bankDetails, setBankDetails] = useState({
        pr_bank_name: '',
        pr_branch_name: '',
        pr_account_number: '',
        pr_ifsc_code: '',
        pr_upi_number: '',
        pr_esi_number: '',
        pr_pf_number: '',
        pr_pf_uan_number: '',
        pr_bank_code: '',
        pr_bank_type: '',
    });
    const [bankTypes, setBankTypes] = useState<any[]>([]);
    const [bankTypeModal, setBankTypeModal] = useState({ isOpen: false, name: '' });
    const [employmentStatuses, setEmploymentStatuses] = useState<any[]>(() => {
        const cached = getCachedData('/api/employment-status');
        return Array.isArray(cached?.data) ? cached.data : (Array.isArray(cached) ? cached : []);
    });
    const [quickAddModal, setQuickAddModal] = useState<{
        isOpen: boolean;
        type: 'DEPARTMENT' | 'SUBDEPARTMENT' | 'DESIGNATION' | 'PERMISSION_TYPE' | 'EMPLOYMENT_STATUS';
        name: string;
        code: string;
        description: string;
        levelNo: string;
        maxMinutes?: string;
        maxCount?: string;
    }>({ isOpen: false, type: 'DEPARTMENT', name: '', code: '', description: '', levelNo: '', maxMinutes: '0', maxCount: '0' });

    const [quickAddLeaveModal, setQuickAddLeaveModal] = useState<{
        isOpen: boolean;
        code: string;
        name: string;
        isPaid: number;
        maxPerYear: string;
        carryForwardAllowed: number;
        requiresApproval: number;
        isActive: number;
    }>({
        isOpen: false,
        code: '',
        name: '',
        isPaid: 1,
        maxPerYear: '0',
        carryForwardAllowed: 0,
        requiresApproval: 0,
        isActive: 1
    });

    const [quickAddShiftModal, setQuickAddShiftModal] = useState<{
        isOpen: boolean;
        name: string;
        startTime: string;
        endTime: string;
        graceIn: string;
        graceOut: string;
        breakMinutes: string;
        isNightShift: boolean;
        isActive: boolean;
    }>({
        isOpen: false,
        name: '',
        startTime: '',
        endTime: '',
        graceIn: '0',
        graceOut: '0',
        breakMinutes: '0',
        isNightShift: false,
        isActive: true
    });

    const [transferForm, setTransferForm] = useState({
        toDepartmentId: "",
        pr_subcategory_id: "",
        toDesignationId: "",
        toShiftId: "",
        transferDate: new Date().toISOString().split("T")[0],
        transferToDate: "",
        reason: ""
    });
    const [transferDesignations, setTransferDesignations] = useState<any[]>([]);
    const [transferSubdepartments, setTransferSubdepartments] = useState<any[]>([]);
    const [transferHistory, setTransferHistory] = useState<any[]>([]);
    const [transferHistoryLoading, setTransferHistoryLoading] = useState(false);
    const [otHistory, setOtHistory] = useState<any[]>([]);
    const [otHistoryLoading, setOtHistoryLoading] = useState(false);
    const [editingOtRule, setEditingOtRule] = useState(false);
    const [editingOtRuleId, setEditingOtRuleId] = useState<number | null>(null);
    const [savedOtApplicable, setSavedOtApplicable] = useState<string>('NO');
    const [personalOtApplicable, setPersonalOtApplicable] = useState<string>('NO');
    const emptyOtFields = {
        pr_ot_applicable: '',
        pr_ot_date: '',
        pr_min_working_hours: '',
        pr_max_ot_hours: '',
        pr_ot_rate_per_hour: '',
        pr_approval_required: false,
        pr_include_pre_shift_ot: false,
        pr_ot_interval_minutes: '',
    };
    const [executingTransfer, setExecutingTransfer] = useState(false);
    const [editTransferModal, setEditTransferModal] = useState<any>({
        isOpen: false,
        transferId: "",
        transferDate: "",
        transferToDate: "",
        toDepartmentId: "",
        pr_subcategory_id: "",
        toDesignationId: "",
        toShiftId: "",
        reason: ""
    });
    const [editTransferDesignations, setEditTransferDesignations] = useState<any[]>([]);
    const [editTransferSubdepartments, setEditTransferSubdepartments] = useState<any[]>([]);
    const [timelineMonth, setTimelineMonth] = useState(new Date().getMonth() + 1);
    const [timelineYear, setTimelineYear] = useState(new Date().getFullYear());
    const [timelineAttendance, setTimelineAttendance] = useState<any[]>([]);
    const [timelineAttendanceLoading, setTimelineAttendanceLoading] = useState(false);

    // Helper to ensure values are strings (not null/undefined)
    const ensureString = (val: any) => val === null || val === undefined ? '' : val;
    // Helper for date inputs (YYYY-MM-DD from ISO)
    const ensureDate = (val: any) => {
        if (!val) return '';
        if (val instanceof Date && !isNaN(val.getTime())) {
            return `${val.getFullYear()}-${String(val.getMonth() + 1).padStart(2, '0')}-${String(val.getDate()).padStart(2, '0')}`;
        }
        const s = String(val).trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
        if (/^\d{4}-\d{2}-\d{2}[ T]/.test(s)) return s.slice(0, 10);
        return s;
    };

    const fetchBankTypes = useCallback(async () => {
        try {
            const res = await fetch('/api/bank-type', { headers: { 'Authorization': `Bearer ${localStorage.getItem('auth_token')}` } });
            const data = await parseJsonSafely(res);
            if (data.success) setBankTypes(data.data);
        } catch (e) { console.error('Error fetching bank types:', e); }
    }, []);

    const fetchEmploymentStatuses = useCallback(async (force = false) => {
        try {
            const res = await fetchWithCache('/api/employment-status', force);
            if (res && res.success && Array.isArray(res.data)) {
                setEmploymentStatuses(res.data);
                return res.data;
            }
        } catch (e) {
            console.error('Error fetching employment statuses:', e);
        }
        return [];
    }, []);

    useEffect(() => {
        const loadData = async () => {
            await Promise.all([
                fetchCompanies(),
                fetchDepartments(),
                fetchBankTypes(),
                fetchEmploymentStatuses(),
                id ? fetchEmployeeData(id as string) : Promise.resolve(),
            ]);
            // Background load existing employees for duplicate validation without delaying page render
            setTimeout(() => {
                fetchEmployees();
            }, 600);
        };
        loadData();
    }, [id]);

    // Fetch designations and sub-departments when department changes
    useEffect(() => {
        if (employee.pr_department_id) {
            fetchDesignations(employee.pr_department_id);
            fetchSubdepartments(employee.pr_department_id);
        } else {
            setDesignations([]);
            setSubdepartments([]);
        }
    }, [employee.pr_department_id]);


    useEffect(() => {
        if (!transferForm.toDepartmentId) {
            setTransferDesignations([]);
            setTransferSubdepartments([]);
            return;
        }
        authenticatedFetch(`/api/designation?department_id=${transferForm.toDepartmentId}`)
            .then(parseJsonSafely)
            .then(r => setTransferDesignations(r.data || []))
            .catch(err => {
                console.error("Failed to fetch transfer designations:", err);
                setTransferDesignations([]);
            });
        authenticatedFetch(`/api/department-subcategory?department_id=${transferForm.toDepartmentId}`)
            .then(parseJsonSafely)
            .then(r => setTransferSubdepartments(r.data || []))
            .catch(err => {
                console.error("Failed to fetch transfer subdepartments:", err);
                setTransferSubdepartments([]);
            });
    }, [transferForm.toDepartmentId]);

    useEffect(() => {
        if (editTransferModal.isOpen && editTransferModal.toDepartmentId) {
            authenticatedFetch(`/api/designation?department_id=${editTransferModal.toDepartmentId}`)
                .then(parseJsonSafely)
                .then(r => setEditTransferDesignations(r.data || []))
                .catch(err => {
                    console.error("Failed to fetch edit transfer designations:", err);
                    setEditTransferDesignations([]);
                });
            authenticatedFetch(`/api/department-subcategory?department_id=${editTransferModal.toDepartmentId}`)
                .then(parseJsonSafely)
                .then(r => setEditTransferSubdepartments(r.data || []))
                .catch(err => {
                    console.error("Failed to fetch edit transfer subdepartments:", err);
                    setEditTransferSubdepartments([]);
                });
        } else {
            setEditTransferDesignations([]);
            setEditTransferSubdepartments([]);
        }
    }, [editTransferModal.toDepartmentId, editTransferModal.isOpen]);

    const fetchTimelineAttendance = async (empId: string, month: number, year: number) => {
        setTimelineAttendanceLoading(true);
        try {
            const startDateStr = `${year}-${String(month).padStart(2, '0')}-01`;
            const endDateStr = `${year}-${String(month).padStart(2, '0')}-${new Date(year, month, 0).getDate()}`;
            const response = await authenticatedFetch(`/api/attendance?employeeId=${empId}&startDate=${startDateStr}&endDate=${endDateStr}`);
            const result = await parseJsonSafely(response);
            if (result.success) {
                setTimelineAttendance(result.data || []);
            }
        } catch (error) {
            console.error('Failed to fetch timeline attendance:', error);
        } finally {
            setTimelineAttendanceLoading(false);
        }
    };

    const fetchTransferHistory = async (empId: string) => {
        setTransferHistoryLoading(true);
        try {
            const response = await authenticatedFetch(`/api/employee/${empId}/transfer-history`);
            const result = await parseJsonSafely(response);
            if (result.success) {
                setTransferHistory(result.data || []);
            }
        } catch (error) {
            console.error('Failed to fetch transfer history:', error);
        } finally {
            setTransferHistoryLoading(false);
        }
    };

    const fetchOtHistory = async (empId: string) => {
        setOtHistoryLoading(true);
        try {
            const response = await authenticatedFetch(`/api/employee/${empId}/overtime-history`);
            const result = await parseJsonSafely(response);
            if (result.success) {
                setOtHistory(result.data || []);
            }
        } catch (error) {
            console.error('Failed to fetch OT rule history:', error);
        } finally {
            setOtHistoryLoading(false);
        }
    };

    const formatOtDurationDisplay = (val: any) => {
        if (val === null || val === undefined || val === '') return '0 hrs 0 mins';
        const num = typeof val === 'string' ? parseFloat(val) : Number(val);
        if (isNaN(num)) return '0 hrs 0 mins';
        const totalMins = Math.round(num * 60);
        const h = Math.floor(totalMins / 60);
        const m = totalMins % 60;
        const hStr = h === 1 ? '1 hr' : `${h} hrs`;
        const mStr = `${m} mins`;
        return `${hStr} ${mStr}`;
    };

    const handleEditOTHistory = (logData: any) => {
        setEmployee((prev: any) => ({
            ...prev,
            pr_ot_applicable: logData.raw_ot_applicable || (logData.pr_ot_applicable === 'NO' ? 'NO' : 'YES'),
            pr_ot_date: ensureDate(logData.pr_ot_date_str || logData.pr_ot_date),
            pr_min_working_hours: logData.pr_min_working_hours !== null && logData.pr_min_working_hours !== undefined ? String(logData.pr_min_working_hours) : '',
            pr_max_ot_hours: logData.pr_max_ot_hours !== null && logData.pr_max_ot_hours !== undefined ? String(logData.pr_max_ot_hours) : '',
            pr_ot_rate_per_hour: logData.pr_ot_rate_per_hour !== null && logData.pr_ot_rate_per_hour !== undefined ? String(logData.pr_ot_rate_per_hour) : '',
            pr_ot_interval_minutes: logData.pr_ot_interval_minutes !== null && logData.pr_ot_interval_minutes !== undefined ? String(logData.pr_ot_interval_minutes) : '',
            pr_approval_required: !!logData.pr_approval_required,
            pr_include_pre_shift_ot: !!logData.pr_include_pre_shift_ot,
        }));
        setEditingOtRule(true);
        setEditingOtRuleId(logData.pr_ot_rule_id ? Number(logData.pr_ot_rule_id) : null);
        setErrors(prev => {
            const next = { ...prev };
            delete next.pr_ot_applicable;
            delete next.pr_ot_date;
            delete next.pr_ot_rate_per_hour;
            delete next.pr_include_pre_shift_ot;
            return next;
        });
        if (viewMode === 'steps' && currentStep !== 6) {
            setCurrentStep(6);
        }
        setTimeout(() => {
            const otSection = document.getElementById('ot-rule-settings-card') || document.getElementById('edit-step-6');
            if (otSection) {
                otSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        }, 50);
    };

    const handleDeleteOTHistory = async (logId: string) => {
        const confirmed = await showConfirm('Are you sure you want to delete this rule configuration? This action cannot be undone.');
        if (!confirmed) return;

        try {
            const ruleId = logId.replace('initial-', '');
            const res = await authenticatedFetch(`/api/employee/${id}/overtime-history?logId=initial-${ruleId}`, {
                method: 'DELETE',
            });
            const data = await parseJsonSafely(res);
            if (data.success) {
                showAlert('OT rule deleted successfully.', 'success');
                if (String(logId).startsWith('initial-')) {
                    setEditingOtRule(false);
                    setEditingOtRuleId(null);
                    setEmployee((prev: any) => ({
                        ...prev,
                        ...emptyOtFields,
                    }));
                }
                if (id && typeof id === 'string') {
                    fetchOtHistory(id);
                }
            } else {
                showAlert(data.message || 'Failed to delete OT rule.', 'error');
            }
        } catch (error) {
            console.error('Failed to delete OT history:', error);
            showAlert('An error occurred while deleting.', 'error');
        }
    };

    const fetchEmployeeData = async (employeeId: string) => {
        try {
            const response = await authenticatedFetch(`/api/employee/${employeeId}`);
            const result = await parseJsonSafely(response);

            if (response.ok && result.data) {
                const data = result.data;
                const emp = data.employee;

                const normalizedOtStatus = (emp.pr_ot_applicable || 'NO').toUpperCase() === 'YES' ? 'YES' : 'NO';
                setSavedOtApplicable(normalizedOtStatus);
                setPersonalOtApplicable(normalizedOtStatus);
                setEmployee({
                    ...emp,
                    pr_employee_id: ensureString(emp.pr_employee_id),
                    pr_company_id: ensureString(emp.pr_company_id),
                    pr_employee_code: ensureString(emp.pr_employee_code),
                    pr_first_name: capitalizeWords(ensureString(emp.pr_first_name)),
                    pr_middle_name: capitalizeWords(ensureString(emp.pr_middle_name)),
                    pr_last_name: capitalizeWords(ensureString(emp.pr_last_name)),
                    pr_gender: ensureString(emp.pr_gender),
                    pr_dob: ensureDate(emp.pr_dob),
                    pr_blood_group: ensureString(emp.pr_blood_group),
                    pr_email: ensureString(emp.pr_email),
                    pr_phone: ensureString(emp.pr_phone),
                    pr_emergency_contact: ensureString(emp.pr_emergency_contact),
                    pr_department_id: ensureString(emp.pr_department_id),
                    pr_subcategory_id: ensureString(emp.pr_subcategory_id),
                    pr_subcategory_name: ensureString(emp.pr_subcategory_name),
                    pr_designation_id: ensureString(emp.pr_designation_id),
                    pr_reporting_to: ensureString(emp.pr_reporting_to),
                    pr_employee_type: ensureString(emp.pr_employee_type),
                    pr_salary_type: (data.salaryStructure?.pr_salary_type ? String(data.salaryStructure.pr_salary_type).toUpperCase().trim() : '') || ensureString(emp.pr_salary_type).toUpperCase().trim() || (Number(data.salaryStructure?.pr_hourly_rate) > 0 ? 'HOURLY' : Number(data.salaryStructure?.pr_daily_rate) > 0 ? 'DAILY' : Number(data.salaryStructure?.pr_weekly_rate) > 0 ? 'WEEKLY' : (Number(data.salaryStructure?.pr_ctc_monthly) > 0 ? 'MONTHLY' : '')),
                    pr_date_of_joining: ensureDate(emp.pr_date_of_joining),
                    pr_has_previous_experience: !!emp.pr_has_previous_experience,
                    pr_salary_currency: ensureString(emp.pr_salary_currency) || 'INR',
                    pr_employment_status: ensureString(emp.pr_employment_status),
                    pr_is_active: emp.pr_is_active !== undefined ? (Number(emp.pr_is_active) || 0) : 1,
                    pr_date_of_releaving: ensureDate(emp.pr_date_of_releaving),
                    pr_reason_for_leaving: ensureString(emp.pr_reason_for_leaving),
                    pr_license_number: ensureString(emp.pr_license_number),
                    pr_license_expiry: ensureDate(emp.pr_license_expiry),
                    pr_photo: ensureString(emp.pr_photo),
                    // Shift Allocation
                    pr_shift_id: ensureString(emp.pr_shift_id),
                    pr_shift_code: ensureString(emp.pr_shift_code),
                    pr_shift_name: ensureString(emp.pr_shift_name),
                    pr_shift_start_time: ensureString(emp.pr_shift_start_time),
                    pr_shift_end_time: ensureString(emp.pr_shift_end_time),
                    pr_grace_in_minutes: emp.pr_grace_in_minutes || 0,
                    pr_grace_out_minutes: emp.pr_grace_out_minutes || 0,
                    pr_is_night_shift: !!emp.pr_is_night_shift,
                    pr_weekly_off: ensureString(emp.pr_weekly_off),
                    // Salary Allocation
                    pr_payment_mode: ensureString(emp.pr_payment_mode),
                    pr_pay_cycle: ensureString(emp.pr_pay_cycle),
                    pr_salary_effective_from: ensureDate(emp.pr_salary_effective_from),
                    pr_salary_category: ensureString(emp.pr_salary_category),
                    pr_pan_number: ensureString(emp.pr_pan_number),
                    pr_aadhaar_number: ensureString(emp.pr_aadhaar_number || emp.pr_aadhar_number),
                    pr_pf_number: ensureString(emp.pr_pf_number || emp.pr_uan_number),
                    pr_esi_number: ensureString(emp.pr_esi_number),
                    // OT Time Details - keep fresh/empty by default until user clicks Edit on a rule or adds a new one
                    ...emptyOtFields,
                    // Total Hours & Half-Day Salary Calculation (Employee-wise)
                    pr_enable_custom_hours_salary: Number(emp.pr_enable_custom_hours_salary) === 1,
                    pr_more_than_half_day_hours: (emp.pr_more_than_half_day_hours !== null && emp.pr_more_than_half_day_hours !== undefined && parseFloat(emp.pr_more_than_half_day_hours) > 0) ? String(emp.pr_more_than_half_day_hours) : '',
                    pr_custom_min_work_hours: (emp.pr_custom_min_work_hours !== null && emp.pr_custom_min_work_hours !== undefined && parseFloat(emp.pr_custom_min_work_hours) > 0) ? String(emp.pr_custom_min_work_hours) : '',
                    pr_custom_work_interval_minutes: (emp.pr_custom_work_interval_minutes !== null && emp.pr_custom_work_interval_minutes !== undefined && parseInt(emp.pr_custom_work_interval_minutes, 10) > 0) ? String(emp.pr_custom_work_interval_minutes) : '',
                    pr_auto_half_day_enabled: Number(emp.pr_enable_custom_hours_salary) === 1 ? Number(emp.pr_auto_half_day_enabled) === 1 : false,
                });

                // Update CustomTitleBar
                const titleName = formatEmployeeName(
                    ensureString(emp.pr_first_name),
                    ensureString(emp.pr_middle_name),
                    ensureString(emp.pr_last_name)
                );
                window.dispatchEvent(new CustomEvent('update-title', {
                    detail: titleName ? `Edit Employee: ${titleName}` : 'Edit Employee'
                }));

                if (data.address && data.address.length > 0) {
                    setAddresses(data.address.map((addr: any) => ({
                        pr_address_id: addr.pr_address_id,
                        pr_address_type: addr.pr_address_type,
                        pr_address_line1: capitalizeWords(ensureString(addr.pr_address_line1)),
                        pr_address_line2: capitalizeWords(ensureString(addr.pr_address_line2)),
                        pr_city: capitalizeWords(ensureString(addr.pr_city)),
                        pr_district: capitalizeWords(ensureString(addr.pr_district)),
                        pr_state: capitalizeWords(ensureString(addr.pr_state)),
                        pr_country: capitalizeWords(ensureString(addr.pr_country)),
                        pr_pincode: ensureString(addr.pr_pincode),
                    })));
                }

                if (data.qualifications) {
                    setQualifications(data.qualifications.map((q: any) => ({
                        pr_qualification_level: ensureString(q.pr_qualification_level),
                        pr_degree_name: ensureString(q.pr_degree_name),
                        pr_specialization: ensureString(q.pr_specialization),
                        pr_institution_name: ensureString(q.pr_institution_name),
                        pr_year_of_passing: q.pr_year_of_passing,
                        pr_percentage: ensureString(q.pr_percentage),
                    })));
                }

                if (data.experiences && data.experiences.length > 0) {
                    setExperiences(data.experiences.map((e: any) => {
                        const joinDate = ensureDate(e.pr_joining_date);
                        const exitDate = ensureDate(e.pr_exit_date);
                        const savedYears = ensureString(e.pr_experience_years);
                        return {
                            pr_company_name: ensureString(e.pr_company_name),
                            pr_department: ensureString(e.pr_department),
                            pr_designation: ensureString(e.pr_designation),
                            pr_joining_date: joinDate,
                            pr_exit_date: exitDate,
                            pr_last_drawn_salary: ensureString(e.pr_last_drawn_salary),
                            pr_experience_years: savedYears || calculateExperienceYears(joinDate, exitDate),
                            pr_is_relevant: !!e.pr_is_relevant,
                        };
                    }));
                } else {
                    setExperiences([{
                        pr_company_name: '',
                        pr_department: '',
                        pr_designation: '',
                        pr_joining_date: '',
                        pr_exit_date: '',
                        pr_last_drawn_salary: '',
                        pr_experience_years: ''
                    }]);
                }

                if (data.documents) {
                    const standardTypes = ['AADHAR', 'PAN', 'PASSPORT', 'VOTER_ID', 'DRIVING_LICENSE', 'OTHER'];
                    setDocuments(data.documents.map((d: any) => {
                        const filePath = ensureString(d.pr_file_path);
                        const rawType = ensureString(d.pr_document_type);
                        const normType = normalizeDocumentType(rawType);
                        return {
                            pr_document_type: standardTypes.includes(normType) ? normType : rawType,
                            pr_document_number: ensureString(d.pr_document_number),
                            pr_file_path: filePath,
                            file: null,
                            preview: filePath.startsWith('data:image/') ? filePath : '',
                            uploading: false,
                        };
                    }));
                }

                if (data.leaveEntitlements) {
                    const mappedEnts = data.leaveEntitlements.map((le: any) => ({
                        pr_entitlement_id: ensureString(le.pr_entitlement_id),
                        pr_leave_type_id: ensureString(le.pr_leave_type_id),
                        pr_year: le.pr_year,
                        pr_total_allocated: le.pr_total_allocated || '',
                        pr_used: le.pr_used || 0,
                        pr_balance: le.pr_balance || '',
                    }));
                    setLeaveEntitlements(mappedEnts);
                    setEmpLeaveEntitlements(JSON.parse(JSON.stringify(mappedEnts)));
                    setOriginalEmpLeaveEntitlements(JSON.parse(JSON.stringify(mappedEnts)));
                }

                if (data.leaveHistory) {
                    setEmpLeaveHistory(data.leaveHistory || []);
                }

                if (data.bankDetails) {
                    setBankDetails({
                        pr_bank_name: ensureString(data.bankDetails.pr_bank_name),
                        pr_branch_name: ensureString(data.bankDetails.pr_branch_name),
                        pr_account_number: ensureString(data.bankDetails.pr_account_number),
                        pr_ifsc_code: ensureString(data.bankDetails.pr_ifsc_code),
                        pr_upi_number: ensureString(data.bankDetails.pr_upi_number),
                        pr_esi_number: ensureString(data.bankDetails.pr_esi_number),
                        pr_pf_number: ensureString(data.bankDetails.pr_pf_number),
                        pr_pf_uan_number: ensureString(data.bankDetails.pr_pf_uan_number),
                        pr_bank_code: ensureString(data.bankDetails.pr_bank_code),
                        pr_bank_type: ensureString(data.bankDetails.pr_bank_type),
                    });
                }

                if (data.otRules && data.otRules.length > 0) {
                    setOtHistory(data.otRules);
                }
                fetchOtHistory(employeeId);

                if (emp.pr_department_id) {
                    fetchDesignations(emp.pr_department_id);
                    fetchSubdepartments(emp.pr_department_id);
                }
                if (emp.pr_company_id) {
                    fetchShifts(emp.pr_company_id);
                    fetchOtRules(emp.pr_company_id);
                    fetchLeaveTypes(emp.pr_company_id);
                }

                // Load historical tables in background without blocking initial page display
                fetchTransferHistory(employeeId);
                if (Array.isArray(data.faceTemplates)) {
                    setFaceTemplates(data.faceTemplates);
                } else {
                    fetchFaceTemplates(employeeId);
                }
            } else {
                await showAlert("Failed to load employee data", "error");
                router.push(getEmployeeMasterReturnUrl());
            }
        } catch (error) {
            console.error(error);
            await showAlert("Error loading employee data", "error");
        } finally {
            setLoading(false);
        }
    };

    const fetchCompanies = async () => {
        try {
            const response = await authenticatedFetch('/api/company');
            const result = await parseJsonSafely(response);
            if (result.success) {
                setCompanies(result.data);
            }
        } catch (error) {
            console.error('Failed to fetch companies:', error);
        }
    };

    const fetchDepartments = async () => {
        try {
            const response = await authenticatedFetch('/api/department', { cache: 'no-store' });
            const result = await parseJsonSafely(response);
            setDepartments(result?.data || []);
        } catch (error) {
            console.error('Failed to fetch departments:', error);
        }
    };

    const fetchDesignations = async (departmentId: string) => {
        try {
            const response = await authenticatedFetch(`/api/designation?department_id=${departmentId}&_t=${Date.now()}`, { cache: 'no-store' });
            const result = await parseJsonSafely(response);
            setDesignations(result?.data || []);
        } catch (error) {
            console.error('Failed to fetch designations:', error);
        }
    };

    const fetchSubdepartments = async (departmentId: string) => {
        try {
            const response = await authenticatedFetch(`/api/department-subcategory?department_id=${departmentId}&_t=${Date.now()}`, { cache: 'no-store' });
            const result = await parseJsonSafely(response);
            const list = result?.data || [];
            setSubdepartments(list);
            return list;
        } catch (error) {
            console.error('Failed to fetch sub-departments:', error);
            return [];
        }
    };
    const fetchLeaveTypes = async (companyId?: string) => {
        const targetCompanyId = companyId || employee.pr_company_id;
        if (!targetCompanyId) return;

        try {
            const response = await authenticatedFetch(`/api/leave-type?pr_company_id=${targetCompanyId}`);
            const result = await parseJsonSafely(response);
            if (result.success || response.ok) {
                const types = result.data || [];
                setLeaveTypes(types);
                setEmpLeaveTypes(types);
            }
        } catch (error) {
            console.error('Failed to fetch leave types:', error);
        }
    };

    const fetchShifts = async (companyId?: string) => {
        const targetCompanyId = companyId || employee.pr_company_id;
        if (!targetCompanyId) return;

        try {
            const response = await authenticatedFetch(`/api/shift?active=1`);
            const result = await parseJsonSafely(response);
            if (result.success) {
                const companyShifts = (result.data || []).filter(
                    (s: any) => String(s.pr_company_id) === String(targetCompanyId)
                );
                setShifts(companyShifts);
            }
        } catch (error) {
            console.error('Failed to fetch shifts:', error);
        }
    };

    const fetchOtRules = async (companyId?: string) => {
        const targetCompanyId = companyId || employee.pr_company_id;
        if (!targetCompanyId) return;

        try {
            const response = await authenticatedFetch(`/api/overtime-rules?companyId=${targetCompanyId}`);
            const result = await parseJsonSafely(response);
            if (result.success) {
                const companyRules = (result.data || []).filter(
                    (r: any) => !r.pr_employee_id
                );
                setOtRules(companyRules);
            }
        } catch (error) {
            console.error('Failed to fetch OT rules:', error);
        }
    };

    // Fetch shifts, OT rules and leave types when company changes
    useEffect(() => {
        if (employee.pr_company_id) {
            fetchShifts();
            fetchOtRules();
            fetchLeaveTypes();
        } else {
            setShifts([]);
            setOtRules([]);
            setLeaveTypes([]);
            setEmpLeaveTypes([]);
        }
    }, [employee.pr_company_id]);

    // Fetch shift assignments, permission data
    useEffect(() => {
        if (id) {
            fetchEmployeeShiftAssignments(id as string);
            fetchPermissionCategories();
            fetchEmployeePermissions(id as string);
        }
    }, [id]);

    const fetchPermissionCategories = async () => {
        try {
            const res = await authenticatedFetch('/api/permission-categories');
            const data = await parseJsonSafely(res);
            if (data.success) setPermissionCategories(data.data || []);
        } catch (err) { console.error(err); }
    };

    const fetchEmployeePermissions = async (empId: string) => {
        setPermissionLoading(true);
        try {
            const res = await authenticatedFetch(`/api/permission?employeeId=${empId}`);
            const data = await parseJsonSafely(res);
            if (data.success) setPermissionHistory(data.data || []);
        } catch (err) { console.error(err); }
        finally { setPermissionLoading(false); }
    };

    const calcDuration = (from: string, to: string) => {
        if (!from || !to) return 0;
        const [fh, fm] = from.split(':').map(Number);
        const [th, tm] = to.split(':').map(Number);
        return Math.max(0, (th * 60 + tm) - (fh * 60 + fm));
    };

    const handlePermissionSave = async () => {
        if (!permForm.pr_permission_category_id) {
            await showAlert('Please select a permission type', 'error');
            return;
        }

        if (!permForm.pr_from_time || !permForm.pr_to_time) {
            await showAlert('From Time and To Time are required', 'error');
            return;
        }

        if (permForm.pr_from_time >= permForm.pr_to_time) {
            await showAlert('To Time must be after From Time', 'error');
            return;
        }

        setPermissionSaving(true);
        try {
            const res = await authenticatedFetch('/api/permission', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pr_employee_id: String(id),
                    pr_date: permForm.pr_date,
                    pr_from_time: permForm.pr_from_time,
                    pr_to_time: permForm.pr_to_time,
                    pr_duration_minutes: permForm.pr_duration_minutes,
                    pr_reason: permForm.pr_reason,
                    pr_permission_category_id: permForm.pr_permission_category_id,
                    pr_status: permForm.pr_status,
                })
            });
            const data = await parseJsonSafely(res);
            if (data.success) {
                await showAlert('Permission added successfully!', 'success');
                setPermForm({ pr_date: formatDateToYYYYMMDD(new Date()), pr_from_time: '09:00', pr_to_time: '09:30', pr_duration_minutes: 30, pr_reason: '', pr_permission_category_id: '', pr_status: 'APPROVED' });
                await fetchEmployeePermissions(id as string);
            } else {
                await showAlert(data.message || 'Failed to add permission', 'error');
            }
        } catch (err) {
            await showAlert('Error saving permission', 'error');
        } finally { setPermissionSaving(false); }
    };

    const handleDeletePermission = async (permId: string) => {
        if (!(await showConfirm('Delete this permission entry?'))) return;
        try {
            const res = await authenticatedFetch(`/api/permission?id=${permId}`, { method: 'DELETE' });
            const data = await parseJsonSafely(res);
            if (data.success) {
                await showAlert('Permission deleted!', 'success');
                await fetchEmployeePermissions(id as string);
            } else {
                await showAlert(data.message || 'Failed to delete', 'error');
            }
        } catch { await showAlert('Error deleting permission', 'error'); }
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
            const data = await parseJsonSafely(res);
            if (data.success) {
                await showAlert('Permission updated successfully!', 'success');
                setEditPermissionModal({
                    isOpen: false,
                    pr_permission_id: '',
                    pr_date: '',
                    pr_from_time: '',
                    pr_to_time: '',
                    pr_duration_minutes: 0,
                    pr_reason: '',
                    pr_permission_category_id: '',
                    pr_status: 'APPROVED',
                });
                await fetchEmployeePermissions(id as string);
            } else {
                await showAlert(data.message || 'Failed to update permission', 'error');
            }
        } catch (err) {
            await showAlert('Error updating permission', 'error');
        } finally {
            setPermissionSaving(false);
        }
    };

    const fetchEmpLeaveTypes = async () => {
        await fetchLeaveTypes();
    };

    const fetchEmpLeaveData = async (empId: string) => {
        setLeaveAppLoading(true);
        try {
            const res = await authenticatedFetch(`/api/employee/${empId}`);
            const data = await parseJsonSafely(res);
            if (res.ok && data.data) {
                const ents = data.data.leaveEntitlements || [];
                setEmpLeaveEntitlements(JSON.parse(JSON.stringify(ents)));
                setOriginalEmpLeaveEntitlements(JSON.parse(JSON.stringify(ents)));
                setEmpLeaveHistory(data.data.leaveHistory || []);
            }
        } catch (err) { console.error(err); }
        finally { setLeaveAppLoading(false); }
    };

    const hasEntitlementsChanged = () => {
        return empLeaveEntitlements.some((ent) => {
            const orig = originalEmpLeaveEntitlements.find(o => String(o.pr_entitlement_id) === String(ent.pr_entitlement_id));
            if (!orig) return false;
            return (
                Number(ent.pr_total_allocated) !== Number(orig.pr_total_allocated) ||
                Number(ent.pr_used) !== Number(orig.pr_used)
            );
        });
    };

    const handleSaveAllEntitlements = async () => {
        const changedEnts = empLeaveEntitlements.filter(ent => {
            const orig = originalEmpLeaveEntitlements.find(o => String(o.pr_entitlement_id) === String(ent.pr_entitlement_id));
            return orig && (
                Number(ent.pr_total_allocated) !== Number(orig.pr_total_allocated) ||
                Number(ent.pr_used) !== Number(orig.pr_used)
            );
        });

        if (changedEnts.length === 0) return;

        setLeaveAppSaving(true);
        try {
            let hasError = false;
            for (const ent of changedEnts) {
                const res = await authenticatedFetch('/api/leave-entitlements', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        pr_entitlement_id: ent.pr_entitlement_id,
                        pr_total_allocated: ent.pr_total_allocated,
                        pr_used: ent.pr_used,
                        pr_balance: ent.pr_balance,
                    })
                });
                const data = await parseJsonSafely(res);
                if (!data.success) {
                    hasError = true;
                    await showAlert(`Failed to update ${ent.pr_leave_name}: ${data.message}`, 'error');
                }
            }
            if (!hasError) {
                await showAlert('All leave entitlements updated successfully!', 'success');
                await fetchEmpLeaveData(id as string);
            }
        } catch (err) {
            await showAlert('Error saving entitlements', 'error');
        } finally {
            setLeaveAppSaving(false);
        }
    };

    const handleCancelEntitlementChanges = () => {
        setEmpLeaveEntitlements(JSON.parse(JSON.stringify(originalEmpLeaveEntitlements)));
    };


    const calcLeaveDays = (from: string, to: string) => {
        if (!from || !to) return 0;
        const start = parseDateLocal(from);
        const end = parseDateLocal(to);
        if (end < start) return 0;
        const diffTime = Math.abs(end.getTime() - start.getTime());
        const diffDays = Math.round(diffTime / 86400000) + 1;
        return diffDays > 0 ? diffDays : 0;
    };

    const handleEditLeave = (leave: any) => {
        setEditingLeave(leave);
        setEditLeaveData({
            pr_leave_request_id: leave.pr_leave_request_id,
            pr_leave_type_id: leave.pr_leave_type_id,
            pr_from_date: formatDateToYYYYMMDD(leave.pr_from_date),
            pr_to_date: formatDateToYYYYMMDD(leave.pr_to_date),
            pr_total_days: Number(leave.pr_total_days),
            pr_status: leave.pr_status,
            pr_leave_duration: leave.pr_leave_duration || 'Full Day',
        });
    };

    const handleEditLeaveDurationChange = (duration: string) => {
        let totalDays = editLeaveData.pr_total_days;
        let toDate = editLeaveData.pr_to_date;

        if (duration === 'Morning Half' || duration === 'Evening Half') {
            totalDays = 0.5;
            if (editLeaveData.pr_from_date) {
                toDate = editLeaveData.pr_from_date;
            }
        } else {
            totalDays = calcLeaveDays(editLeaveData.pr_from_date, editLeaveData.pr_to_date);
        }

        setEditLeaveData((prev: any) => ({
            ...prev,
            pr_leave_duration: duration,
            pr_to_date: toDate,
            pr_total_days: totalDays,
        }));
    };

    const handleEditFromDateChange = (val: string) => {
        const isHalfDay = editLeaveData.pr_leave_duration === 'Morning Half' || editLeaveData.pr_leave_duration === 'Evening Half';
        const toDate = isHalfDay ? val : editLeaveData.pr_to_date;
        const d = isHalfDay ? 0.5 : calcLeaveDays(val, toDate);
        setEditLeaveData((prev: any) => ({
            ...prev,
            pr_from_date: val,
            pr_to_date: toDate,
            pr_total_days: d,
        }));
    };

    const handleEditToDateChange = (val: string) => {
        const isHalfDay = editLeaveData.pr_leave_duration === 'Morning Half' || editLeaveData.pr_leave_duration === 'Evening Half';
        if (isHalfDay) {
            setEditLeaveData((prev: any) => ({
                ...prev,
                pr_to_date: prev.pr_from_date,
                pr_total_days: 0.5,
            }));
        } else {
            const d = calcLeaveDays(editLeaveData.pr_from_date, val);
            setEditLeaveData((prev: any) => ({
                ...prev,
                pr_to_date: val,
                pr_total_days: d,
            }));
        }
    };

    const handleSaveEditLeave = async () => {
        try {
            setLeaveAppSaving(true);
            const response = await authenticatedFetch('/api/leave-request', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(editLeaveData),
            });
            const result = await parseJsonSafely(response);
            if (result.success) {
                await showAlert('Leave updated successfully!', 'success');
                setEditingLeave(null);
                await fetchEmpLeaveData(id as string);
            } else {
                await showAlert('Error: ' + result.message, 'error');
            }
        } catch (error: any) {
            console.error('Update error', error);
            await showAlert('Failed to update leave', 'error');
        } finally {
            setLeaveAppSaving(false);
        }
    };

    const isCasualLeaveSelected = true;

    const handleLeaveDurationChange = (duration: string) => {
        let totalDays = leaveTotalDays;
        let toDate = leaveForm.pr_to_date;

        if (duration === 'Morning Half' || duration === 'Evening Half') {
            totalDays = 0.5;
            if (leaveForm.pr_from_date) {
                toDate = leaveForm.pr_from_date;
            }
        } else {
            totalDays = calcLeaveDays(leaveForm.pr_from_date, leaveForm.pr_to_date);
        }

        setLeaveForm(prev => ({
            ...prev,
            pr_leave_duration: duration,
            pr_to_date: toDate
        }));
        setLeaveTotalDays(totalDays);
    };

    const handleFromDateChange = (val: string) => {
        const isHalfDay = leaveForm.pr_leave_duration === 'Morning Half' || leaveForm.pr_leave_duration === 'Evening Half';
        let toDate = isHalfDay ? val : leaveForm.pr_to_date;
        if (!isHalfDay && val > toDate && toDate !== '') {
            toDate = val;
        }
        const d = isHalfDay ? 0.5 : calcLeaveDays(val, toDate);
        setLeaveForm(prev => ({
            ...prev,
            pr_from_date: val,
            pr_to_date: toDate
        }));
        setLeaveTotalDays(d);
    };

    const handleToDateChange = (val: string) => {
        const isHalfDay = leaveForm.pr_leave_duration === 'Morning Half' || leaveForm.pr_leave_duration === 'Evening Half';
        if (isHalfDay) {
            setLeaveForm(prev => ({
                ...prev,
                pr_to_date: prev.pr_from_date
            }));
            setLeaveTotalDays(0.5);
        } else {
            if (val < leaveForm.pr_from_date) {
                showAlert('To Date cannot be earlier than From Date', 'error');
                return;
            }
            const d = calcLeaveDays(leaveForm.pr_from_date, val);
            setLeaveForm(prev => ({
                ...prev,
                pr_to_date: val
            }));
            setLeaveTotalDays(d);
        }
    };

    const handleLeaveApply = async () => {
        if (!leaveForm.pr_leave_type_id || !leaveForm.pr_from_date || !leaveForm.pr_to_date) {
            await showAlert('Please fill all required fields', 'error');
            return;
        }
        if (leaveForm.pr_from_date > leaveForm.pr_to_date) {
            await showAlert('From Date cannot be later than To Date', 'error');
            return;
        }
        setLeaveAppSaving(true);
        try {
            const res = await authenticatedFetch('/api/leave-request', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pr_employee_id: String(id),
                    pr_company_id: employee.pr_company_id,
                    pr_leave_type_id: leaveForm.pr_leave_type_id,
                    pr_from_date: leaveForm.pr_from_date,
                    pr_to_date: leaveForm.pr_to_date,
                    pr_total_days: leaveTotalDays,
                    pr_status: leaveForm.pr_status,
                    pr_leave_duration: leaveForm.pr_leave_duration,
                    pr_created_by: 'ADMIN',
                })
            });
            const data = await parseJsonSafely(res);
            if (data.success) {
                await showAlert('Leave applied successfully!', 'success');
                setLeaveForm({ pr_leave_type_id: '', pr_from_date: '', pr_to_date: '', pr_status: 'PENDING', pr_leave_duration: 'Full Day' });
                setLeaveTotalDays(0);
                await fetchEmpLeaveData(id as string);
            } else {
                await showAlert(data.message || 'Failed to apply leave', 'error');
            }
        } catch (err) {
            await showAlert('Error applying leave', 'error');
        } finally { setLeaveAppSaving(false); }
    };

    const handleDeleteLeave = async (leaveId: number) => {
        if (!(await showConfirm('Cancel/Delete this leave request?'))) return;
        try {
            const res = await authenticatedFetch(`/api/leave-request?id=${leaveId}`, { method: 'DELETE' });
            const data = await parseJsonSafely(res);
            if (data.success) {
                await showAlert('Leave request cancelled!', 'success');
                await fetchEmpLeaveData(id as string);
            } else {
                await showAlert(data.message || 'Failed to delete', 'error');
            }
        } catch { await showAlert('Error deleting leave', 'error'); }
    };

    const fetchEmployeeShiftAssignments = async (empId: string) => {
        setShiftAssignmentLoading(true);
        try {
            const res = await authenticatedFetch(`/api/shift-assignment?employeeId=${empId}`);
            const data = await parseJsonSafely(res);
            if (data.success) {
                setShiftAssignments(data.data || []);
            }
        } catch (err) {
            console.error('Failed to fetch shift assignments:', err);
        } finally {
            setShiftAssignmentLoading(false);
        }
    };

    const handleShiftAssignmentSave = async () => {
        if (!newAssignment.pr_shift_id) {
            await showAlert('Please select a shift', 'error');
            return;
        }
        if (!newAssignment.pr_from_date || !newAssignment.pr_to_date) {
            await showAlert('From Date and To Date are required', 'error');
            return;
        }
        if (new Date(newAssignment.pr_from_date) > new Date(newAssignment.pr_to_date)) {
            await showAlert('From Date must be before or equal to To Date', 'error');
            return;
        }
        setShiftAssignmentSaving(true);
        try {
            const res = await authenticatedFetch('/api/shift-assignment', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pr_company_id: employee.pr_company_id,
                    pr_shift_id: newAssignment.pr_shift_id,
                    pr_from_date: newAssignment.pr_from_date,
                    pr_to_date: newAssignment.pr_to_date,
                    employee_ids: [String(id)],
                    pr_is_temporary: newAssignment.pr_is_temporary,
                    pr_created_by: 'SYSTEM',
                })
            });
            const data = await parseJsonSafely(res);
            if (data.success) {
                const { successful, failed, details } = data.data;
                if (failed > 0) {
                    const failedDetails = details.filter((d: any) => !d.success).map((d: any) => d.error).join(', ');
                    await showAlert(`Assignment failed: ${failedDetails}`, 'error');
                } else {
                    await showAlert('Shift assignment created successfully!', 'success');
                    setNewAssignment({ pr_shift_id: '', pr_from_date: '', pr_to_date: '', pr_is_temporary: false });
                    await fetchEmployeeShiftAssignments(id as string);
                }
            } else {
                await showAlert(data.message || 'Failed to create shift assignment', 'error');
            }
        } catch (err) {
            await showAlert('Error saving shift assignment', 'error');
        } finally {
            setShiftAssignmentSaving(false);
        }
    };

    const handleDeleteShiftAssignment = async (assignmentId: string) => {
        const confirmed = await showConfirm('Are you sure you want to delete this shift assignment?');
        if (!confirmed) return;
        try {
            const res = await authenticatedFetch(`/api/shift-assignment?id=${assignmentId}`, { method: 'DELETE' });
            const data = await parseJsonSafely(res);
            if (data.success) {
                await showAlert('Shift assignment deleted successfully!', 'success');
                await fetchEmployeeShiftAssignments(id as string);
                const remaining = shiftAssignments.filter(a => String(a.pr_shift_assignment_id || a.id) !== String(assignmentId));
                const hasShift = Boolean(employee.pr_shift_id && String(employee.pr_shift_id).trim()) || remaining.length > 0;
                if (!hasShift && employee.pr_include_pre_shift_ot) {
                    setEmployee(prev => ({ ...prev, pr_include_pre_shift_ot: false }));
                    await showAlert('Shift is needed one for Pre-shift assign.', 'warning', 'Shift Required');
                }
            } else {
                await showAlert(data.message || 'Failed to delete shift assignment', 'error');
            }
        } catch (err) {
            await showAlert('Error deleting shift assignment', 'error');
        }
    };

    // Scroll window to top when step changes
    useEffect(() => {
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }, [currentStep]);

    const fetchEmployees = async (companyId?: string) => {
        try {
            const targetCompany = companyId || employee.pr_company_id;
            const url = targetCompany
                ? `/api/employee?company_id=${targetCompany}&exclude_photo=true`
                : '/api/employee?exclude_photo=true';
            const response = await authenticatedFetch(url);
            const result = await parseJsonSafely(response);
            if (result && result.success) {
                setExistingEmployees(result.data || []);
            }
        } catch (error) {
            console.error('Failed to fetch existing employees:', error);
        }
    };



    const handleQuickAdd = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!quickAddModal.name.trim()) return;

        try {
            if (quickAddModal.type === 'EMPLOYMENT_STATUS') {
                const payload = {
                    pr_status_name: quickAddModal.name.trim(),
                    pr_status_code: quickAddModal.code.trim().toUpperCase() || quickAddModal.name.trim().toUpperCase().replace(/\s+/g, '_').replace(/[^A-Z0-9_]/g, ''),
                    pr_description: quickAddModal.description.trim() || null
                };
                const response = await authenticatedFetch('/api/employment-status', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });
                const result = await parseJsonSafely(response);
                if (response.ok && result.success) {
                    clearApiCache('/api/employment-status');
                    await fetchEmploymentStatuses(true);
                    const newStatusCode = result.data?.pr_status_code || payload.pr_status_code;
                    setEmployee(prev => ({ ...prev, pr_employment_status: newStatusCode }));
                    setQuickAddModal({ isOpen: false, type: 'DEPARTMENT', name: '', code: '', description: '', levelNo: '', maxMinutes: '0', maxCount: '0' });
                    await showAlert('Employment Status added successfully', 'success');
                    return;
                } else {
                    await showAlert(result.message || 'Failed to add employment status', 'error');
                    return;
                }
            }

            const endpoint = quickAddModal.type === 'DEPARTMENT'
                ? '/api/department'
                : quickAddModal.type === 'SUBDEPARTMENT'
                    ? '/api/department-subcategory'
                    : quickAddModal.type === 'DESIGNATION'
                        ? '/api/designation'
                        : '/api/permission-master';

            const payload = quickAddModal.type === 'DEPARTMENT'
                ? {
                    pr_department_name: quickAddModal.name,
                    pr_department_code: null,
                    pr_department_description: quickAddModal.description,
                    pr_company_id: employee.pr_company_id
                }
                : quickAddModal.type === 'SUBDEPARTMENT'
                    ? {
                        pr_subcategory_name: quickAddModal.name,
                        pr_subcategory_code: null,
                        pr_subcategory_description: quickAddModal.description,
                        pr_department_id: employee.pr_department_id,
                        pr_company_id: employee.pr_company_id
                    }
                    : quickAddModal.type === 'DESIGNATION'
                        ? {
                            pr_designation_name: quickAddModal.name,
                            pr_department_id: employee.pr_department_id,
                            pr_level_no: quickAddModal.levelNo ? parseInt(quickAddModal.levelNo) : null
                        }
                        : {
                            pr_company_id: employee.pr_company_id || 1,
                            pr_permission_code: quickAddModal.code.toUpperCase(),
                            pr_permission_name: quickAddModal.name,
                            pr_max_minutes_per_month: parseInt(quickAddModal.maxMinutes || '0', 10),
                            pr_max_count_per_month: parseInt(quickAddModal.maxCount || '0', 10),
                            pr_created_by: 'Admin',
                            pr_is_active: 1
                        };

            const response = await authenticatedFetch(endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });

            const result = await parseJsonSafely(response);

            if (response.ok || result.success) {
                if (quickAddModal.type === 'DEPARTMENT') {
                    clearApiCache('/api/department');
                    const newDeptId = String(result.data?.insertId || result.departmentId || result.pr_department_id || '');
                    if (newDeptId) {
                        setDepartments(prev => {
                            if (prev.some(d => String(d.pr_department_id) === newDeptId)) return prev;
                            const newItem = {
                                pr_department_id: newDeptId,
                                pr_department_name: quickAddModal.name.trim(),
                                pr_is_active: 1
                            };
                            return [...prev, newItem].sort((a, b) => (a.pr_department_name || '').localeCompare(b.pr_department_name || ''));
                        });
                        setEmployee(prev => ({ ...prev, pr_department_id: newDeptId }));
                    }
                    await fetchDepartments();
                    if (newDeptId) {
                        setEmployee(prev => ({ ...prev, pr_department_id: newDeptId }));
                    }
                } else if (quickAddModal.type === 'SUBDEPARTMENT') {
                    clearApiCache('/api/department-subcategory');
                    const newSubId = String(result.pr_subcategory_id || result.data?.insertId || result.insertId || '');
                    if (newSubId) {
                        setSubdepartments(prev => {
                            if (prev.some(s => String(s.pr_subcategory_id) === newSubId)) return prev;
                            const newItem = {
                                pr_subcategory_id: newSubId,
                                pr_subcategory_name: quickAddModal.name.trim(),
                                pr_department_id: employee.pr_department_id,
                                pr_is_active: 1
                            };
                            return [...prev, newItem].sort((a, b) => (a.pr_subcategory_name || '').localeCompare(b.pr_subcategory_name || ''));
                        });
                        setEmployee(prev => ({ ...prev, pr_subcategory_id: newSubId }));
                    }
                    await fetchSubdepartments(employee.pr_department_id);
                    if (newSubId) {
                        setEmployee(prev => ({ ...prev, pr_subcategory_id: newSubId }));
                    }
                } else if (quickAddModal.type === 'DESIGNATION') {
                    clearApiCache('/api/designation');
                    const newDesigId = String(result.data?.insertId || result.designationId || result.pr_designation_id || '');
                    if (newDesigId) {
                        setDesignations(prev => {
                            if (prev.some(d => String(d.pr_designation_id) === newDesigId)) return prev;
                            const newItem = {
                                pr_designation_id: newDesigId,
                                pr_designation_name: quickAddModal.name.trim(),
                                pr_department_id: employee.pr_department_id,
                                pr_level_no: quickAddModal.levelNo ? parseInt(quickAddModal.levelNo) : null,
                                pr_is_active: 1
                            };
                            return [...prev, newItem].sort((a, b) => (a.pr_designation_name || '').localeCompare(b.pr_designation_name || ''));
                        });
                        setEmployee(prev => ({ ...prev, pr_designation_id: newDesigId }));
                    }
                    await fetchDesignations(employee.pr_department_id);
                    if (newDesigId) {
                        setEmployee(prev => ({ ...prev, pr_designation_id: newDesigId }));
                    }
                } else if (quickAddModal.type === 'PERMISSION_TYPE') {
                    await fetchPermissionCategories();
                    const newId = result.id || result.data?.insertId || result.pr_permission_id;
                    if (newId) {
                        setPermForm(prev => ({ ...prev, pr_permission_category_id: String(newId) }));
                    }
                }
                setQuickAddModal({ isOpen: false, type: 'DEPARTMENT', name: '', code: '', description: '', levelNo: '', maxMinutes: '0', maxCount: '0' });
                await showAlert(`${quickAddModal.type === 'DEPARTMENT' ? 'Department' : quickAddModal.type === 'SUBDEPARTMENT' ? 'Sub Department' : quickAddModal.type === 'DESIGNATION' ? 'Designation' : 'Permission Type'} added successfully`, 'success');
            } else {
                await showAlert(result.message || 'Failed to add', 'error');
            }
        } catch (error) {
            console.error(error);
            await showAlert('An error occurred', 'error');
        }
    };

    const handleQuickAddLeaveType = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!quickAddLeaveModal.name.trim() || !quickAddLeaveModal.code.trim()) return;

        try {
            const payload = {
                pr_company_id: employee.pr_company_id,
                pr_leave_code: quickAddLeaveModal.code.toUpperCase(),
                pr_leave_name: quickAddLeaveModal.name,
                pr_is_paid: quickAddLeaveModal.isPaid,
                pr_max_per_year: parseInt(quickAddLeaveModal.maxPerYear || '0', 10),
                pr_carry_forward_allowed: quickAddLeaveModal.carryForwardAllowed,
                pr_requires_approval: quickAddLeaveModal.requiresApproval,
                pr_is_active: quickAddLeaveModal.isActive,
                pr_created_by: 'Admin'
            };

            const response = await authenticatedFetch('/api/leave-type', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });

            const result = await parseJsonSafely(response);

            if (response.ok || result.success) {
                await fetchLeaveTypes();
                const newId = result.pr_leave_type_id;
                if (newId) {
                    addLeaveEntitlement(newId);
                }
                setQuickAddLeaveModal({
                    isOpen: false,
                    code: '',
                    name: '',
                    isPaid: 1,
                    maxPerYear: '0',
                    carryForwardAllowed: 0,
                    requiresApproval: 0,
                    isActive: 1
                });
                await showAlert('Leave Type added successfully', 'success');
            } else {
                await showAlert(result.message || 'Failed to add leave type', 'error');
            }
        } catch (error) {
            console.error(error);
            await showAlert('An error occurred while saving the leave type', 'error');
        }
    };

    const handleQuickAddShift = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!employee.pr_company_id) {
            await showAlert('Please select a company first', 'error');
            return;
        }
        if (!quickAddShiftModal.name.trim() || !quickAddShiftModal.startTime || !quickAddShiftModal.endTime) {
            await showAlert('Please fill all required fields', 'error');
            return;
        }

        const isActuallyNightShift = quickAddShiftModal.endTime < quickAddShiftModal.startTime;
        const finalNightShift = isActuallyNightShift ? true : quickAddShiftModal.isNightShift;

        try {
            const payload = {
                pr_company_id: employee.pr_company_id,
                pr_shift_code: null,
                pr_shift_name: quickAddShiftModal.name,
                pr_start_time: quickAddShiftModal.startTime,
                pr_end_time: quickAddShiftModal.endTime,
                pr_grace_in_minutes: parseInt(quickAddShiftModal.graceIn || '0', 10),
                pr_grace_out_minutes: parseInt(quickAddShiftModal.graceOut || '0', 10),
                pr_break_minutes: parseInt(quickAddShiftModal.breakMinutes || '0', 10),
                pr_is_night_shift: finalNightShift ? 1 : 0,
                pr_is_active: quickAddShiftModal.isActive ? 1 : 0,
                pr_created_by: 'Admin'
            };

            const response = await authenticatedFetch('/api/shift', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });

            const result = await parseJsonSafely(response);

            if (result.success) {
                await fetchShifts();
                const newId = result.shiftId;
                if (newId) {
                    setNewAssignment(prev => ({ ...prev, pr_shift_id: String(newId) }));
                }
                setQuickAddShiftModal({
                    isOpen: false,
                    name: '',
                    startTime: '',
                    endTime: '',
                    graceIn: '0',
                    graceOut: '0',
                    breakMinutes: '0',
                    isNightShift: false,
                    isActive: true
                });
                await showAlert('Shift added successfully', 'success');
            } else {
                await showAlert(result.message || 'Failed to add shift', 'error');
            }
        } catch (error) {
            console.error(error);
            await showAlert('An error occurred while saving the shift', 'error');
        }
    };

    const handleEmployeeChange = useCallback((e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        const { name, value, type } = e.target;

        // Limit year to 4 digits for date inputs
        let formattedValue = value;
        if (type === 'date' && value) {
            const parts = value.split('-');
            if (parts[0] && parts[0].length > 4) {
                formattedValue = parts[0].slice(0, 4) + '-' + parts.slice(1).join('-');
            }
        }
        const formatter = getFormatter(name);
        if (formatter && type !== 'checkbox') {
            formattedValue = formatter(formattedValue);
        }

        setEmployee(prev => {
            const updates: any = { [name]: type === 'checkbox' ? (e.target as HTMLInputElement).checked : formattedValue };

            // Handle Employee Type changes
            if (name === 'pr_employee_type') {
                if (value === 'DRIVER') {
                    updates.pr_salary_type = 'TRIP';
                } else if (prev.pr_employee_type === 'DRIVER' && prev.pr_salary_type === 'TRIP') {
                    updates.pr_salary_type = ''; // Reset when switching away from Driver
                }
            }

            // Handle Employment Status changes
            if (name === 'pr_employment_status' && value === 'ACTIVE') {
                updates.pr_date_of_releaving = '';
                updates.pr_reason_for_leaving = '';
            }

            // Sync Shift Master details when Shift dropdown changes
            if (name === 'pr_shift_id') {
                const selectedShift = shifts.find((s: any) => String(s.pr_shift_id) === String(value));
                if (selectedShift) {
                    updates.pr_shift_code = selectedShift.pr_shift_code || '';
                    updates.pr_shift_name = selectedShift.pr_shift_name || '';
                    updates.pr_shift_start_time = selectedShift.pr_start_time ? selectedShift.pr_start_time.slice(0, 5) : '';
                    updates.pr_shift_end_time = selectedShift.pr_end_time ? selectedShift.pr_end_time.slice(0, 5) : '';
                    updates.pr_grace_in_minutes = selectedShift.pr_grace_in_minutes || 0;
                    updates.pr_grace_out_minutes = selectedShift.pr_grace_out_minutes || 0;
                    updates.pr_is_night_shift = !!selectedShift.pr_is_night_shift;
                } else {
                    updates.pr_shift_code = '';
                    updates.pr_shift_name = '';
                    updates.pr_shift_start_time = '';
                    updates.pr_shift_end_time = '';
                    updates.pr_grace_in_minutes = 0;
                    updates.pr_grace_out_minutes = 0;
                    updates.pr_is_night_shift = false;

                    const hasShiftAssignment = Boolean(shiftAssignments && shiftAssignments.length > 0);
                    if (prev.pr_include_pre_shift_ot && !hasShiftAssignment) {
                        updates.pr_include_pre_shift_ot = false;
                        setTimeout(() => {
                            showAlert('Shift is needed one for Pre-shift assign.', 'warning', 'Shift Required');
                        }, 0);
                    }
                }
            }

            // Auto-detect night shift when start_time or end_time changes
            if (name === 'pr_shift_start_time' || name === 'pr_shift_end_time') {
                const startTime = name === 'pr_shift_start_time' ? value : prev.pr_shift_start_time;
                const endTime = name === 'pr_shift_end_time' ? value : prev.pr_shift_end_time;
                if (startTime && endTime) {
                    updates.pr_is_night_shift = endTime < startTime;
                }
            }
            // OT settings & auto-defaulting
            if (name === 'pr_ot_applicable') {
                if (value !== 'YES') {
                    updates.pr_include_pre_shift_ot = false;
                }
            }
            // Pre-Shift OT requires an assigned shift
            if (name === 'pr_include_pre_shift_ot') {
                const isChecked = (e.target as HTMLInputElement).checked;
                if (isChecked) {
                    const hasShift = Boolean(prev.pr_shift_id && String(prev.pr_shift_id).trim()) || Boolean(shiftAssignments && shiftAssignments.length > 0);
                    if (!hasShift) {
                        updates.pr_include_pre_shift_ot = false;
                        setTimeout(() => {
                            showAlert('Shift is needed one for Pre-shift assign.', 'warning', 'Shift Required');
                        }, 0);
                    }
                }
            }

            return { ...prev, ...updates };
        });

        let errorMsg = '';
        if (name === 'pr_date_of_joining' && !formattedValue) {
            errorMsg = 'Joining date is required';
        } else {
            const validator = getValidator(name);
            if (validator && type !== 'checkbox') {
                const result = validator(formattedValue);
                errorMsg = result.message;
            }
        }

        // Real-time Employee ID duplicate validation
        if (name === 'pr_employee_id' && formattedValue) {
            const exists = existingEmployees.some(emp =>
                String(emp.pr_employee_id) === String(formattedValue) &&
                String(emp.pr_company_id) === String(employee.pr_company_id) &&
                String(emp.id) !== String(id)
            );
            if (exists) {
                errorMsg = 'Employee ID already exists in this company.';
            }
        }

        // Always update errors to clear them when field becomes valid
        setErrors(prev => {
            const nextErrors = { ...prev, [name]: errorMsg };
            if (name === 'pr_date_of_releaving' && formattedValue) {
                delete nextErrors.pr_date_of_releaving;
            }
            if (name === 'pr_employment_status' && formattedValue === 'ACTIVE') {
                delete nextErrors.pr_date_of_releaving;
            }
            if (name === 'pr_ot_applicable') {
                delete nextErrors.pr_ot_applicable;
                if (formattedValue !== 'YES') {
                    delete nextErrors.pr_ot_rate_per_hour;
                    delete nextErrors.pr_ot_date;
                } else {
                    delete nextErrors.pr_ot_date;
                }
            }
            if (name === 'pr_ot_date' && formattedValue && formattedValue.trim()) {
                delete nextErrors.pr_ot_date;
            }
            if (name === 'pr_ot_rate_per_hour' && parseFloat(formattedValue) > 0) {
                delete nextErrors.pr_ot_rate_per_hour;
            }
            return nextErrors;
        });
    }, [existingEmployees, employee.pr_company_id, employee.pr_ot_applicable, id, shifts, shiftAssignments]);

    const addAddress = () => {
        setAddresses([...addresses, {
            pr_address_type: 'TEMPORARY',
            pr_address_line1: '',
            pr_address_line2: '',
            pr_city: '',
            pr_district: '',
            pr_state: '',
            pr_country: '',
            pr_pincode: '',
        }]);
    };

    const removeAddress = (index: number) => {
        const newAddresses = addresses.filter((_, i) => i !== index);
        setAddresses(newAddresses);
        setPincodeLoading({});
        setPincodeStatus({});
        pincodeLookupSeqRef.current = {};
    };

    const handleAddressPincodeChange = async (index: number, rawValue: string) => {
        const cleanedPincode = rawValue.replace(/\D/g, '').slice(0, 6);
        setAddresses(prev => prev.map((addr, i) => (
            i === index ? { ...addr, pr_pincode: cleanedPincode } : addr
        )));

        const pinResult = validatePincode(cleanedPincode);
        setErrors(prev => {
            const nextErrors = { ...prev };
            if (pinResult.isValid) {
                delete nextErrors[`address_${index}_pincode`];
            } else {
                nextErrors[`address_${index}_pincode`] = pinResult.message;
            }
            return nextErrors;
        });

        const seq = (pincodeLookupSeqRef.current[index] || 0) + 1;
        pincodeLookupSeqRef.current[index] = seq;

        if (cleanedPincode.length < 6) {
            setPincodeLoading(prev => ({ ...prev, [index]: false }));
            setPincodeStatus(prev => ({ ...prev, [index]: { type: '', text: '' } }));
            return;
        }

        if (!/^[1-9][0-9]{5}$/.test(cleanedPincode)) {
            setPincodeLoading(prev => ({ ...prev, [index]: false }));
            setPincodeStatus(prev => ({
                ...prev,
                [index]: {
                    type: 'warn',
                    text: 'Pincode not auto-detected. Please select State & District manually.'
                }
            }));
            return;
        }

        setPincodeLoading(prev => ({ ...prev, [index]: true }));
        setPincodeStatus(prev => ({ ...prev, [index]: { type: '', text: '' } }));

        const result = await lookupPincode(cleanedPincode);
        if (pincodeLookupSeqRef.current[index] !== seq) return;

        setPincodeLoading(prev => ({ ...prev, [index]: false }));

        if (result && (result.state || result.district || result.country)) {
            const detectedCountry = capitalizeWords(sanitizeAlphabeticLocation(result.country || 'India') || 'India');
            const detectedState = capitalizeWords(sanitizeAlphabeticLocation(result.state));
            const detectedDistrict = capitalizeWords(sanitizeAlphabeticLocation(result.district));

            setAddresses(prev => prev.map((addr, i) => {
                if (i !== index || addr.pr_pincode !== cleanedPincode) return addr;
                return {
                    ...addr,
                    pr_country: detectedCountry || addr.pr_country,
                    pr_state: detectedState || addr.pr_state,
                    pr_district: detectedDistrict || addr.pr_district,
                };
            }));

            setErrors(prev => {
                const nextErrors = { ...prev };
                if (detectedCountry) {
                    const res = validateAlphabetic(detectedCountry, 'Country');
                    if (res.isValid) delete nextErrors[`address_${index}_country`];
                    else nextErrors[`address_${index}_country`] = res.message;
                }
                if (detectedState) {
                    const res = validateAlphabetic(detectedState, 'State');
                    if (res.isValid) delete nextErrors[`address_${index}_state`];
                    else nextErrors[`address_${index}_state`] = res.message;
                }
                if (detectedDistrict) {
                    const res = validateAlphabetic(detectedDistrict, 'District');
                    if (res.isValid) delete nextErrors[`address_${index}_district`];
                    else nextErrors[`address_${index}_district`] = res.message;
                }
                return nextErrors;
            });

            setPincodeStatus(prev => ({
                ...prev,
                [index]: {
                    type: '',
                    text: ''
                }
            }));
        } else {
            setPincodeStatus(prev => ({
                ...prev,
                [index]: {
                    type: 'warn',
                    text: 'Pincode not auto-detected. Please select State & District manually.'
                }
            }));
        }
    };

    const addQualification = () => {
        setQualifications([...qualifications, {
            pr_qualification_level: 'UG',
            pr_degree_name: '',
            pr_specialization: '',
            pr_institution_name: '',
            pr_year_of_passing: new Date().getFullYear(),
            pr_percentage: '',
        }]);
    };

    const addExperience = () => {
        setExperiences([...experiences, {
            pr_company_name: '',
            pr_department: '',
            pr_designation: '',
            pr_joining_date: '',
            pr_exit_date: '',
            pr_last_drawn_salary: '',
            pr_experience_years: '',
            pr_is_relevant: true,
        }]);
    };

    const syncDocumentErrors = (updatedDocs: typeof documents) => {
        const { errors: docErrors } = validateEmployeeDocuments(updatedDocs);
        setErrors(prev => {
            const next = { ...prev };
            Object.keys(next).forEach(k => {
                if (k.startsWith('doc_')) delete next[k];
            });
            return { ...next, ...docErrors };
        });
    };

    const updateDocumentField = (
        index: number,
        field: 'pr_document_type' | 'pr_document_number',
        value: string
    ) => {
        const newDocs = [...documents];
        const updatedDoc = { ...newDocs[index] };

        if (field === 'pr_document_type') {
            updatedDoc.pr_document_type = value;
        } else {
            const normType = normalizeDocumentType(updatedDoc.pr_document_type);
            updatedDoc.pr_document_number = normType
                ? formatDocumentNumber(normType, value)
                : value;
        }

        newDocs[index] = updatedDoc;
        setDocuments(newDocs);
        syncDocumentErrors(newDocs);
    };

    const removeDocument = (index: number) => {
        const newDocs = documents.filter((_, i) => i !== index);
        if (documents[index]?.preview?.startsWith('blob:')) {
            URL.revokeObjectURL(documents[index].preview);
        }
        setDocuments(newDocs);
        syncDocumentErrors(newDocs);
    };

    const addDocument = () => {
        setDocuments([...documents, {
            pr_document_type: '',
            pr_document_number: '',
            pr_file_path: '',
            file: null,
            preview: '',
            uploading: false,
        }]);
    };

    const handleFileUpload = async (index: number, file: File) => {
        if (!file) return;

        // Validate file type
        const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp', 'application/pdf'];
        if (!allowedTypes.includes(file.type)) {
            await showAlert('Invalid file type. Only images (JPEG, PNG, GIF, WEBP) and PDF are allowed', 'error');
            return;
        }

        // Validate file size (max 5MB)
        const maxSize = 5 * 1024 * 1024; // 5MB
        if (file.size > maxSize) {
            await showAlert('File size exceeds 5MB limit', 'error');
            return;
        }

        // Convert to Base64
        const reader = new FileReader();
        reader.onloadend = () => {
            const base64String = reader.result as string;

            const newDocs = [...documents];
            newDocs[index].file = file;
            newDocs[index].preview = file.type.startsWith('image/') ? base64String : '';
            newDocs[index].pr_file_path = base64String;
            newDocs[index].uploading = false;
            setDocuments(newDocs);
        };

        const newDocs = [...documents];
        newDocs[index].uploading = true;
        setDocuments(newDocs);

        reader.readAsDataURL(file);
    };

    const removeFile = (index: number) => {
        const newDocs = [...documents];
        if (newDocs[index]?.preview?.startsWith('blob:')) {
            URL.revokeObjectURL(newDocs[index].preview);
        }
        newDocs[index] = {
            ...newDocs[index],
            file: null,
            preview: '',
            pr_file_path: '',
        };
        setDocuments(newDocs);
        syncDocumentErrors(newDocs);
    };

    const handleViewDocument = (filePath: string) => {
        if (!filePath) return;

        if (filePath.startsWith('data:')) {
            const parts = filePath.split(';base64,');
            if (parts.length < 2) return;
            const contentType = parts[0].split(':')[1];
            const raw = window.atob(parts[1]);
            const rawLength = raw.length;
            const uInt8Array = new Uint8Array(rawLength);

            for (let i = 0; i < rawLength; ++i) {
                uInt8Array[i] = raw.charCodeAt(i);
            }

            const blob = new Blob([uInt8Array], { type: contentType });
            const blobUrl = URL.createObjectURL(blob);
            window.open(blobUrl, '_blank');
            setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
        } else {
            window.open(filePath.startsWith('http') ? filePath : `/${filePath}`, '_blank');
        }
    };

    const handleBankDetailsChange = useCallback((e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        const { name, value } = e.target;
        let formattedValue = value;

        // Apply formatter if exists
        const formatter = getFormatter(name);
        if (formatter) {
            formattedValue = formatter(value);
        }

        setBankDetails(prev => ({
            ...prev,
            [name]: formattedValue
        }));

        // Validate field if validator exists
        const validator = getValidator(name);
        if (validator) {
            const result = validator(formattedValue);
            setErrors(prev => ({
                ...prev,
                [name]: result.message
            }));
        }
    }, []);

    const addLeaveEntitlement = (leaveTypeId: string = '') => {
        setLeaveEntitlements([...leaveEntitlements, {
            pr_leave_type_id: leaveTypeId,
            pr_year: new Date().getFullYear(),
            pr_total_allocated: '',
            pr_used: 0,
            pr_balance: '',
        }]);
    };

    const handleToggleLeaveType = (leaveType: any, checked: boolean) => {
        const leaveTypeId = leaveType.pr_leave_type_id;
        if (checked) {
            setLeaveEntitlements(prev => {
                if (prev.some(e => String(e.pr_leave_type_id) === String(leaveTypeId))) {
                    return prev;
                }
                const defaultAllocated = leaveType.pr_max_per_year ? String(leaveType.pr_max_per_year) : '';
                return [
                    ...prev,
                    {
                        pr_leave_type_id: leaveTypeId,
                        pr_year: new Date().getFullYear(),
                        pr_total_allocated: defaultAllocated,
                        pr_used: 0,
                        pr_balance: defaultAllocated,
                    }
                ];
            });
        } else {
            setLeaveEntitlements(prev =>
                prev.filter(e => String(e.pr_leave_type_id) !== String(leaveTypeId))
            );
        }
    };



    const validateForm = (): boolean => {
        const newErrors: { [key: string]: string } = {};

        // Personal Info Validation
        if (!employee.pr_employee_id) newErrors.pr_employee_id = 'Employee ID is required';

        const firstNameResult = validateName(employee.pr_first_name, 'First name');
        if (!firstNameResult.isValid) newErrors.pr_first_name = firstNameResult.message;

        if (!employee.pr_phone || !employee.pr_phone.trim()) {
            newErrors.pr_phone = 'Phone number is required';
        } else {
            const phoneResult = validatePhone(employee.pr_phone);
            if (!phoneResult.isValid) newErrors.pr_phone = phoneResult.message;
        }

        if (employee.pr_dob) {
            const dobResult = validateEmployeeDOB(employee.pr_dob);
            if (!dobResult.isValid) newErrors.pr_dob = dobResult.message;
        }

        if (!employee.pr_date_of_joining || !String(employee.pr_date_of_joining).trim()) {
            newErrors.pr_date_of_joining = 'Joining date is required';
        } else {
            const joinResult = validatePastCalendarDate(employee.pr_date_of_joining, 'Date of Joining');
            if (!joinResult.isValid) newErrors.pr_date_of_joining = joinResult.message;
        }

        if (employee.pr_email) {
            const emailResult = validateEmail(employee.pr_email);
            if (!emailResult.isValid) newErrors.pr_email = emailResult.message;
        }

        // Address Validation
        addresses.forEach((addr, idx) => {
            if (addr.pr_city.trim()) {
                const cityRes = validateAlphabetic(addr.pr_city, 'City');
                if (!cityRes.isValid) newErrors[`address_${idx}_city`] = cityRes.message;
            }

            if (addr.pr_state.trim()) {
                const stateRes = validateAlphabetic(addr.pr_state, 'State');
                if (!stateRes.isValid) newErrors[`address_${idx}_state`] = stateRes.message;
            }

            if (addr.pr_country.trim()) {
                const countryRes = validateAlphabetic(addr.pr_country, 'Country');
                if (!countryRes.isValid) newErrors[`address_${idx}_country`] = countryRes.message;
            }

            if (addr.pr_district) {
                const distRes = validateAlphabetic(addr.pr_district, 'District');
                if (!distRes.isValid) newErrors[`address_${idx}_district`] = distRes.message;
            }

            if (addr.pr_pincode.trim()) {
                const pinRes = validatePincode(addr.pr_pincode);
                if (!pinRes.isValid) newErrors[`address_${idx}_pincode`] = pinRes.message;
            }
        });

        // Bank validations
        if (bankDetails.pr_account_number) {
            const res = validateAccountNumber(bankDetails.pr_account_number);
            if (!res.isValid) newErrors.pr_account_number = res.message;
        }
        if (bankDetails.pr_ifsc_code) {
            const res = validateIFSC(bankDetails.pr_ifsc_code);
            if (!res.isValid) newErrors.pr_ifsc_code = res.message;
        }
        if (bankDetails.pr_upi_number) {
            const res = validateUPI(bankDetails.pr_upi_number);
            if (!res.isValid) newErrors.pr_upi_number = res.message;
        }

        // Qualifications validation
        qualifications.forEach((qual, idx) => {
            const hasData = Boolean(
                qual.pr_degree_name?.trim() ||
                qual.pr_institution_name?.trim() ||
                qual.pr_specialization?.trim() ||
                (qual.pr_year_of_passing !== undefined && qual.pr_year_of_passing !== null && String(qual.pr_year_of_passing).trim() !== '') ||
                (qual.pr_percentage !== undefined && qual.pr_percentage !== null && String(qual.pr_percentage).trim() !== '')
            );
            if (hasData || qualifications.length > 0) {
                const yearRes = validateYearOfPassing(qual.pr_year_of_passing, 'Year of passing');
                if (!yearRes.isValid) {
                    newErrors[`qual_${idx}_year`] = yearRes.message;
                }
            }
        });

        setErrors(newErrors);
        return Object.keys(newErrors).length === 0;
    };

    interface StepValidationError {
        field?: string;
        message: string;
    }

    // Returns array of validation error objects for a given step index (0 to 7)
    const getStepValidationErrors = (stepIdx: number): StepValidationError[] => {
        const errs: StepValidationError[] = [];

        switch (stepIdx) {
            case 0: { // Personal Info
                // 1. Company
                if (companies.length > 1 && (!employee.pr_company_id || !String(employee.pr_company_id).trim())) {
                    errs.push({ field: 'pr_company_id', message: 'Company is required' });
                }

                // 2. Employee ID
                if (!employee.pr_employee_id || !String(employee.pr_employee_id).trim()) {
                    errs.push({ field: 'pr_employee_id', message: 'Employee ID is required' });
                } else if (errors.pr_employee_id) {
                    errs.push({ field: 'pr_employee_id', message: errors.pr_employee_id });
                }

                // 3. First Name
                if (!employee.pr_first_name || !employee.pr_first_name.trim()) {
                    errs.push({ field: 'pr_first_name', message: 'First Name is required' });
                } else {
                    const firstNameResult = validateName(employee.pr_first_name, 'First Name');
                    if (!firstNameResult.isValid) {
                        errs.push({ field: 'pr_first_name', message: firstNameResult.message });
                    }
                }

                // 4. Last Name (optional, validate if provided)
                if (employee.pr_last_name && employee.pr_last_name.trim()) {
                    const lastNameResult = validateNameOptional(employee.pr_last_name, 'Last Name');
                    if (!lastNameResult.isValid) {
                        errs.push({ field: 'pr_last_name', message: lastNameResult.message });
                    }
                }

                // 5. DOB (optional, validate min 18 years if provided)
                if (employee.pr_dob) {
                    const dobResult = validateEmployeeDOB(employee.pr_dob);
                    if (!dobResult.isValid) {
                        errs.push({ field: 'pr_dob', message: dobResult.message });
                    }
                }

                // 6. Phone (required, 10 digits)
                if (!employee.pr_phone || !employee.pr_phone.trim()) {
                    errs.push({ field: 'pr_phone', message: 'Phone number is required (10 digits)' });
                } else {
                    const phoneResult = validatePhone(employee.pr_phone);
                    if (!phoneResult.isValid) {
                        errs.push({ field: 'pr_phone', message: phoneResult.message });
                    }
                }

                 // 6b. PAN Number (optional, validate format if provided)
                const panVal = (employee.pr_pan_number || '').trim().toUpperCase();
                if (panVal && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(panVal)) {
                    errs.push({ field: 'pr_pan_number', message: 'Invalid PAN Number format (e.g., ABCDE1234F)' });
                }

                // 7. Email (optional, validate format if provided)
                if (employee.pr_email && employee.pr_email.trim()) {
                    const emailResult = validateEmail(employee.pr_email);
                    if (!emailResult.isValid) {
                        errs.push({ field: 'pr_email', message: emailResult.message });
                    }
                }

                // 8. Emergency contact (optional, validate 10 digits if provided)
                if (employee.pr_emergency_contact && employee.pr_emergency_contact.trim()) {
                    const emergencyResult = validatePhoneOptional(employee.pr_emergency_contact);
                    if (!emergencyResult.isValid) {
                        errs.push({ field: 'pr_emergency_contact', message: emergencyResult.message });
                    }
                }

                // 9. Employee Type (required)
                if (!employee.pr_employee_type || !String(employee.pr_employee_type).trim()) {
                    errs.push({ field: 'pr_employee_type', message: 'Employee Type is required' });
                }

                // 10. Date of Joining (required, cannot be future)
                if (!employee.pr_date_of_joining || !String(employee.pr_date_of_joining).trim()) {
                    errs.push({ field: 'pr_date_of_joining', message: 'Date of Joining is required' });
                } else {
                    const joinResult = validatePastCalendarDate(employee.pr_date_of_joining, 'Date of Joining');
                    if (!joinResult.isValid) {
                        errs.push({ field: 'pr_date_of_joining', message: joinResult.message });
                    }
                }

                // 12. Relieving / Termination Date (situational)
                if (['INACTIVE', 'TERMINATED', 'RELIEVED'].includes(employee.pr_employment_status)) {
                    const label = employee.pr_employment_status === 'TERMINATED' ? 'Termination Date' : 'Relieving Date';
                    if (!employee.pr_date_of_releaving || !String(employee.pr_date_of_releaving).trim()) {
                        errs.push({ field: 'pr_date_of_releaving', message: `${label} is required when status is ${employee.pr_employment_status}` });
                    } else {
                        const relResult = validateCalendarDate(employee.pr_date_of_releaving, label);
                        if (!relResult.isValid) {
                            errs.push({ field: 'pr_date_of_releaving', message: relResult.message });
                        }
                    }
                }

                // 11. Driver License (situational)
                if (employee.pr_employee_type === 'DRIVER') {
                    if (!employee.pr_license_number || !employee.pr_license_number.trim()) {
                        errs.push({ field: 'pr_license_number', message: 'License Number is required for drivers' });
                    } else {
                        const licNumResult = validateLicenseNumber(employee.pr_license_number);
                        if (!licNumResult.isValid) {
                            errs.push({ field: 'pr_license_number', message: licNumResult.message });
                        }
                    }
                } else if (employee.pr_license_number) {
                    const licNumResult = validateLicenseNumber(employee.pr_license_number);
                    if (!licNumResult.isValid) {
                        errs.push({ field: 'pr_license_number', message: licNumResult.message });
                    }
                }

                if (employee.pr_license_expiry) {
                    const licResult = validateCalendarDate(employee.pr_license_expiry, 'License Expiry Date');
                    if (!licResult.isValid) {
                        errs.push({ field: 'pr_license_expiry', message: licResult.message });
                    }
                }
                break;
            }

            case 1: { // Address
                addresses.forEach((address, index) => {
                    if (address.pr_city && address.pr_city.trim()) {
                        const alphaResult = validateAlphabetic(address.pr_city, 'City');
                        if (!alphaResult.isValid) {
                            errs.push({ field: `address_${index}_city`, message: `Address ${index + 1}: City should only contain letters` });
                        }
                    }
                    if (address.pr_district && address.pr_district.trim()) {
                        const alphaResult = validateAlphabetic(address.pr_district, 'District');
                        if (!alphaResult.isValid) {
                            errs.push({ field: `address_${index}_district`, message: `Address ${index + 1}: District should only contain letters` });
                        }
                    }
                    if (address.pr_state && address.pr_state.trim()) {
                        const alphaResult = validateAlphabetic(address.pr_state, 'State');
                        if (!alphaResult.isValid) {
                            errs.push({ field: `address_${index}_state`, message: `Address ${index + 1}: State should only contain letters` });
                        }
                    }
                    if (address.pr_country && address.pr_country.trim()) {
                        const alphaResult = validateAlphabetic(address.pr_country, 'Country');
                        if (!alphaResult.isValid) {
                            errs.push({ field: `address_${index}_country`, message: `Address ${index + 1}: Country should only contain letters` });
                        }
                    }
                    if (address.pr_pincode && address.pr_pincode.trim()) {
                        const pinResult = validatePincode(address.pr_pincode);
                        if (!pinResult.isValid) {
                            errs.push({ field: `address_${index}_pincode`, message: `Address ${index + 1}: ${pinResult.message}` });
                        }
                    }
                });
                break;
            }

            case 2: { // Qualifications
                qualifications.forEach((qual, index) => {
                    const hasUserInput = Boolean(
                        qual.pr_degree_name?.trim() ||
                        qual.pr_institution_name?.trim() ||
                        qual.pr_specialization?.trim() ||
                        (qual.pr_percentage !== undefined && qual.pr_percentage !== null && String(qual.pr_percentage).trim() !== '')
                    );
                    if (hasUserInput) {
                        if (!qual.pr_degree_name?.trim()) {
                            errs.push({ field: `qual_${index}_degree`, message: `Qualification ${index + 1}: Degree Name is required` });
                        }
                        if (qual.pr_year_of_passing !== undefined && qual.pr_year_of_passing !== null && String(qual.pr_year_of_passing).trim() !== '') {
                            const yearResult = validateYearOfPassing(qual.pr_year_of_passing, 'Year of passing');
                            if (!yearResult.isValid) {
                                errs.push({ field: `qual_${index}_year`, message: `Qualification ${index + 1}: ${yearResult.message}` });
                            }
                        }
                    }
                });
                break;
            }

            case 3: { // Experience
                experiences.forEach((exp, index) => {
                    const hasData = Boolean(
                        exp.pr_company_name?.trim() ||
                        exp.pr_department?.trim() ||
                        exp.pr_designation?.trim() ||
                        exp.pr_joining_date ||
                        exp.pr_exit_date ||
                        exp.pr_last_drawn_salary ||
                        String(exp.pr_experience_years ?? '').trim()
                    );
                    if (employee.pr_has_previous_experience || hasData) {
                        if (!exp.pr_company_name?.trim()) {
                            errs.push({ field: `exp_${index}_company`, message: `Experience ${index + 1}: Company Name is required` });
                        }
                        if (exp.pr_joining_date) {
                            const joinCal = validateCalendarDate(exp.pr_joining_date, 'Joining Date');
                            if (!joinCal.isValid) {
                                errs.push({ field: `exp_${index}_joining`, message: `Experience ${index + 1}: ${joinCal.message}` });
                            }
                        }
                        if (exp.pr_exit_date) {
                            const exitCal = validateCalendarDate(exp.pr_exit_date, 'Exit Date');
                            if (!exitCal.isValid) {
                                errs.push({ field: `exp_${index}_dates`, message: `Experience ${index + 1}: ${exitCal.message}` });
                            }
                        }
                        if (exp.pr_joining_date && exp.pr_exit_date && exp.pr_joining_date > exp.pr_exit_date) {
                            errs.push({ field: `exp_${index}_dates`, message: `Experience ${index + 1}: Exit Date cannot be before Joining Date` });
                        }
                    }
                });
                break;
            }

            case 4: { // Documents
                const docValidation = validateEmployeeDocuments(documents);
                errs.push(...docValidation.stepErrors);
                break;
            }

            case 5: { // Bank Details
                const bankRes = validateBankDetails(bankDetails);
                if (!bankRes.isValid) {
                    Object.entries(bankRes.errors).forEach(([field, message]) => {
                        errs.push({ field, message });
                    });
                }
                break;
            }

            case 6: { // Salary Details
                if (!employee.pr_salary_type || !String(employee.pr_salary_type).trim()) {
                    errs.push({ field: 'pr_salary_type', message: 'Salary Type is required' });
                }
                if (salaryStructureRef.current?.hasSalaryData()) {
                    if (salaryStructureRef.current.getValidationResult) {
                        const res = salaryStructureRef.current.getValidationResult();
                        if (!res.isValid) {
                            errs.push({ field: 'ctc', message: res.message });
                        }
                    } else {
                        const isValid = salaryStructureRef.current.validate(false);
                        if (!isValid) {
                            errs.push({ field: 'ctc', message: 'Salary Details contains errors' });
                        }
                    }
                }
                break;
            }
        }

        return errs;
    };

    const validateStep0 = (): boolean => {
        const errs = getStepValidationErrors(0);
        const newErrors: Record<string, string> = {};
        errs.forEach(e => { if (e.field) newErrors[e.field] = e.message; });
        setErrors(prev => {
            const updated = { ...prev, ...newErrors };
            const personalKeys = ['pr_company_id', 'pr_employee_id', 'pr_first_name', 'pr_last_name', 'pr_dob', 'pr_employee_type', 'pr_email', 'pr_phone', 'pr_pan_number', 'pr_emergency_contact', 'pr_date_of_joining', 'pr_date_of_releaving', 'pr_license_number', 'pr_license_expiry'];
            personalKeys.forEach(k => {
                if (!newErrors[k]) delete updated[k];
            });
            return updated;
        });

        return errs.length === 0;
    };

    const validateStep1 = (): boolean => {
        const errs = getStepValidationErrors(1);
        const newErrors: Record<string, string> = {};
        errs.forEach(e => { if (e.field) newErrors[e.field] = e.message; });
        setErrors(prev => {
            const updated = { ...prev, ...newErrors };
            Object.keys(updated).forEach(k => {
                if (k.startsWith('address_') && !newErrors[k]) {
                    delete updated[k];
                }
            });
            return updated;
        });

        return errs.length === 0;
    };

    const validateStep2 = (): boolean => {
        const errs = getStepValidationErrors(2);
        const newErrors: Record<string, string> = {};
        errs.forEach(e => { if (e.field) newErrors[e.field] = e.message; });
        setErrors(prev => {
            const updated = { ...prev, ...newErrors };
            Object.keys(updated).forEach(k => {
                if (k.startsWith('qual_') && !newErrors[k]) {
                    delete updated[k];
                }
            });
            return updated;
        });

        return errs.length === 0;
    };

    const validateCurrentStep = async (): Promise<boolean> => {
        const stepErrors = getStepValidationErrors(currentStep);
        const newErrorsObj: Record<string, string> = {};
        stepErrors.forEach(e => {
            if (e.field) newErrorsObj[e.field] = e.message;
        });

        setErrors(prev => {
            const next = { ...prev };
            if (currentStep === 4) {
                Object.keys(next).forEach(k => {
                    if (k.startsWith('doc_')) delete next[k];
                });
            }
            return { ...next, ...newErrorsObj };
        });

        if (stepErrors.length > 0) {

            const stepName = steps[currentStep] || `Step ${currentStep + 1}`;
            let warningMessage = '';
            if (stepErrors.length === 1) {
                warningMessage = `In "${stepName}" step: ${stepErrors[0].message}`;
            } else {
                warningMessage = `In "${stepName}" step, the following required fields are not filled:\n\n` +
                    stepErrors.map(e => `• ${e.message}`).join('\n');
            }

            await showAlert(warningMessage, 'warning', `Validation Warning - ${stepName}`);

            setTimeout(() => {
                const firstField = stepErrors[0].field;
                if (firstField) {
                    const el = document.querySelector(`[name="${firstField}"]`) as HTMLElement;
                    if (el) {
                        el.focus();
                        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    }
                }
            }, 300);

            return false;
        }

        return true;
    };

    const handleSaveAndNext = async () => {
        if (saving) return;
        if (!await validateCurrentStep()) return;

        const saved = await handleSubmit(undefined, false, false, false, true);
        if (!saved) return;
        isClickScrolling.current = true;
        setCurrentStep(prev => Math.min(steps.length - 1, prev + 1));
        setStepSavedMessage('Saved');
        setTimeout(() => setStepSavedMessage(''), 2500);
        setEditingOtRule(false);
        if (id && typeof id === 'string') {
            fetchOtHistory(id);
        }
    };

    const validateEmployeeForm = async (): Promise<boolean> => {
        for (let stepIdx = 0; stepIdx < steps.length; stepIdx++) {
            const stepErrors = getStepValidationErrors(stepIdx);
            if (stepIdx === 4) {
                const docErrsObj: Record<string, string> = {};
                stepErrors.forEach(e => {
                    if (e.field) docErrsObj[e.field] = e.message;
                });
                setErrors(prev => {
                    const next = { ...prev };
                    Object.keys(next).forEach(k => {
                        if (k.startsWith('doc_')) delete next[k];
                    });
                    return { ...next, ...docErrsObj };
                });
            }
            if (stepErrors.length > 0) {
                const newErrorsObj: Record<string, string> = {};
                stepErrors.forEach(e => {
                    if (e.field) newErrorsObj[e.field] = e.message;
                });
                setErrors(prev => ({ ...prev, ...newErrorsObj }));

                const stepName = steps[stepIdx] || `Step ${stepIdx + 1}`;

                // Automatically switch to the first failing step
                isClickScrolling.current = true;
                setCurrentStep(stepIdx);

                let warningMessage = '';
                if (stepErrors.length === 1) {
                    warningMessage = `In "${stepName}" step: ${stepErrors[0].message}`;
                } else {
                    warningMessage = `In "${stepName}" step, the following required fields are not filled:\n\n` +
                        stepErrors.map(e => `• ${e.message}`).join('\n');
                }

                await showAlert(warningMessage, 'warning', `Validation Warning - ${stepName}`);

                setTimeout(() => {
                    const firstField = stepErrors[0].field;
                    if (firstField) {
                        const el = document.querySelector(`[name="${firstField}"]`) as HTMLElement;
                        if (el) {
                            el.focus();
                            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }
                    }
                }, stepIdx === 6 ? 100 : 300);

                return false;
            }
        }
        return true;
    };

    const getTimelineSegments = () => {
        const segments: any[] = [];
        const joinDate = employee.pr_date_of_joining;
        if (!joinDate) return segments;

        const monthStartObj = new Date(timelineYear, timelineMonth - 1, 1);
        const monthEndObj = new Date(timelineYear, timelineMonth, 0, 23, 59, 59, 999);
        const monthStartMs = monthStartObj.getTime();
        const monthEndMs = monthEndObj.getTime();

        const sorted = [...transferHistory].sort((a, b) => new Date(a.pr_transfer_date).getTime() - new Date(b.pr_transfer_date).getTime());

        // Get monthly gross salary (CTC)
        let grossSalary = 0;
        if (salaryDetails.ctc) {
            const rawCtc = parseFloat(salaryDetails.ctc);
            if (!isNaN(rawCtc)) {
                grossSalary = salaryDetails.isMonthly ? rawCtc : rawCtc / 12;
            }
        }
        const dailySalary = grossSalary / 30;

        const pushSegment = (deptId: string, deptName: string, subdeptName: string, desigName: string, shiftName: string, segStartStr: string, segEndStr: string | null) => {
            const segStartMs = new Date(segStartStr).getTime();
            const segEndMs = segEndStr ? new Date(segEndStr).getTime() : Number.MAX_SAFE_INTEGER;

            const effectiveStartMs = Math.max(segStartMs, monthStartMs);
            const capEndMs = monthEndMs;
            const effectiveEndMs = Math.min(segEndMs, capEndMs);

            if (effectiveStartMs <= effectiveEndMs) {
                const daysInMonth = Math.max(0, Math.floor((effectiveEndMs - effectiveStartMs) / (1000 * 60 * 60 * 24)) + 1);

                const startDate = new Date(effectiveStartMs);
                const effStartStr = `${startDate.getFullYear()}-${String(startDate.getMonth() + 1).padStart(2, '0')}-${String(startDate.getDate()).padStart(2, '0')}`;

                const endDate = new Date(effectiveEndMs);
                const effEndStr = `${endDate.getFullYear()}-${String(endDate.getMonth() + 1).padStart(2, '0')}-${String(endDate.getDate()).padStart(2, '0')}`;

                const displayToDate = (!segEndStr && effectiveEndMs >= capEndMs) ? null : effEndStr;

                // Calculate attendance within this segment
                let presentDays = 0;
                let absentDays = 0;
                let halfDays = 0;
                let paidLeaveDays = 0;
                let totalOtHours = 0;
                let totalOtAmount = 0;

                timelineAttendance.forEach((rec: any) => {
                    const recTime = new Date(rec.date).getTime();
                    if (recTime >= effectiveStartMs && recTime <= effectiveEndMs) {
                        const status = String(rec.status).toUpperCase();
                        if (status === 'PRESENT') {
                            presentDays++;
                        } else if (status === 'ABSENT') {
                            absentDays++;
                        } else if (status === 'HALF_DAY') {
                            halfDays++;
                        } else if (['LEAVE', 'PAID_LEAVE', 'HOLIDAY', 'WEEK_OFF', 'PRESENT_ON_HOLIDAY', 'PRESENT_ON_WEEK_OFF'].includes(status) || status.includes('LEAVE')) {
                            paidLeaveDays++;
                        }

                        // Calculate OT
                        const otHours = parseFloat(rec.otHours) || 0;
                        if (otHours > 0) {
                            totalOtHours += otHours;
                            const fullDayHours = parseFloat(rec.pr_full_day_hours);
                            const dailyRate = grossSalary / 30;
                            const hourlyRate = dailyRate / fullDayHours;
                            totalOtAmount += (otHours * hourlyRate);
                        }
                    }
                });

                const payableDays = presentDays + paidLeaveDays + (halfDays * 0.5);
                const baseSalary = dailySalary * payableDays;
                const earnedSalary = baseSalary + totalOtAmount;

                segments.push({
                    department_name: deptName,
                    subcategory_name: subdeptName,
                    designation_name: desigName,
                    shift_name: shiftName,
                    from_date: effStartStr,
                    to_date: displayToDate,
                    payableDays,
                    otHours: totalOtHours,
                    otAmount: totalOtAmount,
                    baseSalary,
                    salary: earnedSalary,
                    duration_days: daysInMonth
                });
            }
        };

        if (sorted.length === 0) {
            const currentDept = departments.find(d => String(d.pr_department_id) === String(employee.pr_department_id));
            const currentSubDept = subdepartments.find(sub => String(sub.pr_subcategory_id) === String(employee.pr_subcategory_id));
            const currentDesig = designations.find(d => String(d.pr_designation_id) === String(employee.pr_designation_id));
            pushSegment(
                employee.pr_department_id,
                currentDept?.pr_department_name || employee.pr_department_name || 'No Dept',
                currentSubDept?.pr_subcategory_name || employee.pr_subcategory_name || '—',
                currentDesig?.pr_designation_name || employee.pr_designation_name || 'No Designation',
                employee.pr_shift_name || 'No Shift',
                joinDate,
                null
            );
            return segments;
        }

        // First segment: Join Date -> Day before first transfer
        const firstTransfer = sorted[0];
        const firstTransferDate = new Date(firstTransfer.pr_transfer_date);
        const dayBeforeFirst = new Date(firstTransferDate);
        dayBeforeFirst.setDate(dayBeforeFirst.getDate() - 1);

        if (dayBeforeFirst >= new Date(joinDate)) {
            pushSegment(
                firstTransfer.from_department_id,
                firstTransfer.from_department_name || 'No Dept',
                firstTransfer.from_subcategory_name || '—',
                firstTransfer.from_designation_name || 'No Designation',
                firstTransfer.from_shift_name || 'No Shift',
                joinDate,
                dayBeforeFirst.toISOString().split('T')[0]
            );
        }

        // Middle segments
        for (let i = 0; i < sorted.length; i++) {
            const t = sorted[i];
            let toDate = null;
            if (i < sorted.length - 1) {
                const nextTransferDate = new Date(sorted[i + 1].pr_transfer_date);
                const dayBeforeNext = new Date(nextTransferDate);
                dayBeforeNext.setDate(dayBeforeNext.getDate() - 1);
                toDate = dayBeforeNext.toISOString().split('T')[0];
            } else if (t.pr_transfer_to_date) {
                toDate = t.pr_transfer_to_date.split('T')[0];
            }

            pushSegment(
                t.to_department_id,
                t.to_department_name || 'No Dept',
                t.to_subcategory_name || '—',
                t.to_designation_name || 'No Designation',
                t.to_shift_name || 'No Shift',
                t.pr_transfer_date.split('T')[0],
                toDate
            );
        }

        return segments;
    };

    const handleExecuteTransfer = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!transferForm.toDepartmentId || !transferForm.toShiftId || !transferForm.transferDate) {
            await showAlert("Please fill in all required transfer details.", "error");
            return;
        }

        setExecutingTransfer(true);
        try {
            const res = await authenticatedFetch('/api/employee/transfer', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    employeeId: id,
                    ...transferForm
                })
            });
            const data = await parseJsonSafely(res);
            if (data.success) {
                await showAlert("Employee transferred successfully!", "success");
                setTransferForm({
                    toDepartmentId: "",
                    pr_subcategory_id: "",
                    toDesignationId: "",
                    toShiftId: "",
                    transferDate: new Date().toISOString().split("T")[0],
                    transferToDate: "",
                    reason: ""
                });
                setTransferDesignations([]);
                setTransferSubdepartments([]);
                clearApiCache('/api/employee');
                await fetchEmployeeData(id as string);
            } else {
                await showAlert(data.message || "Failed to transfer employee.", "error");
            }
        } catch (error) {
            console.error("Execute transfer error:", error);
            await showAlert("An error occurred during transfer.", "error");
        } finally {
            setExecutingTransfer(false);
        }
    };



    const handleDeleteTransfer = async (transferId: string) => {
        const confirmed = await showConfirm("Are you sure you want to delete this transfer history record?");
        if (!confirmed) return;
        try {
            const res = await authenticatedFetch(`/api/employee/${id}/transfer-history`, {
                method: "DELETE",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ transferId })
            });
            const data = await parseJsonSafely(res);
            if (data.success) {
                clearApiCache('/api/employee');
                await showAlert("Transfer record deleted successfully!", "success");
                await fetchTransferHistory(id as string);
                await fetchEmployeeData(id as string); // Refresh current assignment details
                if (id && currentStep === 9) {
                    await fetchTimelineAttendance(id as string, timelineMonth, timelineYear);
                }
            } else {
                await showAlert(data.message || "Failed to delete transfer record.", "error");
            }
        } catch (error) {
            console.error("Delete transfer error:", error);
            await showAlert("An error occurred while deleting the transfer record.", "error");
        }
    };

    const handleUpdateTransfer = async (e: React.FormEvent) => {
        e.preventDefault();
        try {
            const res = await authenticatedFetch(`/api/employee/${id}/transfer-history`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    transferId: editTransferModal.transferId,
                    transferDate: editTransferModal.transferDate,
                    transferToDate: editTransferModal.transferToDate,
                    toDepartmentId: editTransferModal.toDepartmentId,
                    pr_subcategory_id: editTransferModal.pr_subcategory_id,
                    toDesignationId: editTransferModal.toDesignationId,
                    toShiftId: editTransferModal.toShiftId,
                    reason: editTransferModal.reason
                })
            });
            const data = await parseJsonSafely(res);
            if (data.success) {
                clearApiCache('/api/employee');
                await showAlert("Transfer record updated successfully!", "success");
                setEditTransferModal({
                    isOpen: false,
                    transferId: "",
                    transferDate: "",
                    transferToDate: "",
                    toDepartmentId: "",
                    pr_subcategory_id: "",
                    toDesignationId: "",
                    toShiftId: "",
                    reason: ""
                });
                await fetchTransferHistory(id as string);
                await fetchEmployeeData(id as string); // Refresh current assignment details
                if (id && currentStep === 9) {
                    await fetchTimelineAttendance(id as string, timelineMonth, timelineYear);
                }
            } else {
                await showAlert(data.message || "Failed to update transfer record.", "error");
            }
        } catch (error) {
            console.error("Update transfer error:", error);
            await showAlert("An error occurred while updating the transfer record.", "error");
        }
    };

    const handleSubmit = async (
        e?: React.FormEvent,
        redirect: boolean = true,
        isOtUpdate: boolean = false,
        showSuccessAlert: boolean = true,
        skipConfirm: boolean = false
    ): Promise<boolean> => {
        if (e && e.preventDefault) e.preventDefault();

        // Only validate the entire form across all steps on final submission / save all changes (when redirect is true)
        // Never block intermediate step navigation ("Save & Next")
        if (isOtUpdate) {
            const otErrors: Array<{ field: string; message: string }> = [];
            if (employee.pr_ot_applicable === 'YES') {
                if (employee.pr_ot_rate_per_hour && String(employee.pr_ot_rate_per_hour).trim() !== '') {
                    const rate = parseFloat(String(employee.pr_ot_rate_per_hour || ''));
                    if (isNaN(rate) || rate < 0) {
                        otErrors.push({
                            field: 'pr_ot_rate_per_hour',
                            message: 'OT Rate Per Hour must be a valid non-negative number'
                        });
                    }
                }
                const hasShiftAssigned = Boolean(employee.pr_shift_id && String(employee.pr_shift_id).trim()) || Boolean(shiftAssignments && shiftAssignments.length > 0);
                if (employee.pr_include_pre_shift_ot && !hasShiftAssigned) {
                    otErrors.push({
                        field: 'pr_include_pre_shift_ot',
                        message: 'Shift is needed one for Pre-shift assign.'
                    });
                }
            }
            if (otErrors.length > 0) {
                const newErrs: Record<string, string> = {};
                otErrors.forEach(err => { newErrs[err.field] = err.message; });
                setErrors(prev => ({ ...prev, ...newErrs }));
                const preShiftErr = otErrors.find(e => e.field === 'pr_include_pre_shift_ot');
                if (preShiftErr) {
                    await showAlert(preShiftErr.message, 'warning', 'Shift Required');
                }
                setTimeout(() => {
                    const el = document.querySelector(`[name="${otErrors[0].field}"]`) as HTMLElement;
                    if (el) {
                        el.focus();
                        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    }
                }, 50);
                return false;
            }
        }
        if (redirect && !isOtUpdate) {
            if (!await validateEmployeeForm()) {
                return false;
            }
            const isDriverEmp = employee.pr_employee_type === 'DRIVER' || employee.pr_salary_type === 'TRIP';
            if (!isDriverEmp && employee.pr_salary_type && !salaryStructureRef.current?.hasSalaryData()) {
                const goToSalary = await showConfirm(
                    'Salary amount (CTC / Rate) is not entered in Step 7 (Salary Details).\n\nWithout a salary amount, this employee will not appear in Salary Calculation.\n\nWould you like to enter Salary Details now?',
                    'Salary Details Not Entered',
                    'Enter Salary Now',
                    'Save Without Salary'
                );
                if (goToSalary) {
                    isClickScrolling.current = true;
                    setCurrentStep(6);
                    setTimeout(() => {
                        const el = document.querySelector('[name="ctc"]') as HTMLElement;
                        if (el) {
                            el.focus();
                            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }
                    }, 150);
                    return false;
                }
            }
        }

        // Prompt confirmation before saving/updating database table
        if (!skipConfirm && (redirect || isOtUpdate)) {
            const confirmTitle = isOtUpdate ? "Save OT Settings" : "Save Employee Details";
            const confirmMsg = isOtUpdate
                ? "Are you sure you want to save these overtime settings?"
                : "Are you sure you want to save the employee details?";

            const confirmed = await showConfirm(confirmMsg, confirmTitle, "OK", "Cancel");
            if (!confirmed) {
                // User clicked Cancel: do NOT call API, do NOT insert or update database table
                return false;
            }
        }

        setSaving(true);

        try {
            const cleanedQualifications = qualifications
                .filter(qual => Boolean(
                    qual.pr_degree_name?.trim() ||
                    qual.pr_institution_name?.trim() ||
                    qual.pr_specialization?.trim() ||
                    (qual.pr_year_of_passing !== undefined && qual.pr_year_of_passing !== null && String(qual.pr_year_of_passing).trim() !== '') ||
                    (qual.pr_percentage !== undefined && qual.pr_percentage !== null && String(qual.pr_percentage).trim() !== '')
                ))
                .map(qual => ({
                    ...qual,
                    pr_year_of_passing: qual.pr_year_of_passing ? parseInt(String(qual.pr_year_of_passing), 10) : null
                }));

            const cleanedExperiences = experiences
                .filter(exp => Boolean(
                    exp.pr_company_name?.trim() ||
                    exp.pr_department?.trim() ||
                    exp.pr_designation?.trim() ||
                    exp.pr_joining_date ||
                    exp.pr_exit_date ||
                    exp.pr_last_drawn_salary ||
                    String(exp.pr_experience_years ?? '').trim()
                ))
                .map(exp => ({
                    ...exp,
                    pr_experience_years:
                        String(exp.pr_experience_years ?? '').trim() ||
                        calculateExperienceYears(exp.pr_joining_date, exp.pr_exit_date) ||
                        ''
                }));

            const employeePayload: any = {
                ...employee,
                pr_has_previous_experience: Boolean(employee.pr_has_previous_experience || cleanedExperiences.length > 0),
            };
            delete employeePayload.pr_ot_applicable;
            delete employeePayload.pr_ot_date;
            delete employeePayload.pr_min_working_hours;
            delete employeePayload.pr_max_ot_hours;
            delete employeePayload.pr_ot_rate_per_hour;
            delete employeePayload.pr_approval_required;
            delete employeePayload.pr_include_pre_shift_ot;
            delete employeePayload.pr_ot_interval_minutes;

            const payload = {
                employee: employeePayload,
                addresses,
                qualifications: cleanedQualifications,
                experiences: cleanedExperiences,
                documents,
                bankDetails,
                leaveEntitlements,
                isOtUpdate: false,
                skipOtUpdate: true,
                masterOtApplicable: personalOtApplicable,
            };

            const response = await authenticatedFetch(`/api/employee/${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });

            const result = await parseJsonSafely(response);

            if (result.success) {
                // Save salary structure if CTC is provided and has changed
                if (salaryStructureRef.current?.hasSalaryData() && salaryStructureRef.current?.isDirty()) {
                    const salaryPayload = salaryStructureRef.current.getPayload(employee.pr_employee_id || id, employee.pr_company_id);
                    const salaryResponse = await authenticatedFetch('/api/salary', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(salaryPayload),
                    });
                    const salaryResult = await parseJsonSafely(salaryResponse);
                    if (!salaryResult.success) {
                        console.error('Failed to save salary structure:', salaryResult.message);
                        await showAlert('Employee details saved, but failed to save salary structure: ' + (salaryResult.message || 'Unknown error'), 'error');
                        setSaving(false);
                        return false;
                    }
                }
                clearApiCache(); // Invalidate all cached endpoints (employees, salary structures, ot rules) so updates reflect instantly across all pages
                setSavedOtApplicable(personalOtApplicable);
                if (!redirect && id && typeof id === 'string') {
                    setEditingOtRule(false);
                    setEditingOtRuleId(null);
                    fetchOtHistory(id);
                }
                if (redirect) {
                    await showAlert('Employee updated successfully!', 'success');
                    router.push(getEmployeeMasterReturnUrl());
                } else if (showSuccessAlert) {
                    if (isOtUpdate) {
                        if (result.warning) {
                            await showAlert(result.warning, 'warning', 'Shift Assignment Warning');
                        } else if (employee.pr_ot_applicable === 'YES' && (!employee.pr_shift_id || !String(employee.pr_shift_id).trim())) {
                            await showAlert(
                                'Shift is not assigned to this employee.\n\nOT settings have been saved successfully, but please assign a shift to this employee so overtime hours can be accurately calculated from attendance punch records.',
                                'warning',
                                'Shift Assignment Warning'
                            );
                        } else {
                            await showAlert('OT settings saved successfully!', 'success');
                        }
                    } else {
                        if (result.warning) {
                            await showAlert(result.warning, 'warning', 'Shift Assignment Warning');
                        } else {
                            await showAlert('Settings saved successfully!', 'success');
                        }
                    }
                }
                return true;
            } else {
                if (isOtUpdate && (result.message?.toLowerCase().includes('shift') || result.error?.toLowerCase().includes('shift'))) {
                    if (employee.pr_ot_applicable === 'YES') {
                        await showAlert(
                            'Shift is not assigned to this employee.\n\nOT settings have been saved successfully, but please assign a shift to this employee so overtime hours can be accurately calculated from attendance punch records.',
                            'warning',
                            'Shift Assignment Warning'
                        );
                    } else {
                        await showAlert('OT settings saved successfully!', 'success');
                    }
                    return true;
                }
                const parsed = parseModuleError(result.message || result.error || 'Failed to update employee');
                const targetStep = result.stepIndex !== undefined ? result.stepIndex : (({ 6: 0, 7: 0, 8: 0, 9: 6 } as Record<number, number>)[parsed.desktopStep] ?? parsed.desktopStep);
                const isValidationIssue = result.stepIndex !== undefined || result.module || parsed.displayMessage.toLowerCase().includes('required') || parsed.displayMessage.toLowerCase().includes('invalid');
                const stepName = steps[targetStep] || 'Personal Info';

                if ((redirect || isOtUpdate) && typeof targetStep === 'number' && targetStep >= 0 && targetStep < steps.length) {
                    setCurrentStep(targetStep);
                }

                if (isValidationIssue) {
                    const cleanMsg = (result.message || parsed.displayMessage).replace(/^Error:\s*/i, '');
                    await showAlert(`In "${stepName}" step: ${cleanMsg}`, 'warning', `Validation Warning - ${stepName}`);
                } else {
                    await showAlert(parsed.displayMessage, 'error', parsed.shortTitle);
                }
                return false;
            }
        } catch (error: any) {
            const parsed = parseModuleError(error?.message || error || 'Failed to update employee');
            const targetStep = ({ 6: 0, 7: 0, 8: 0, 9: 6 } as Record<number, number>)[parsed.desktopStep] ?? parsed.desktopStep;
            const isValidationIssue = parsed.displayMessage.toLowerCase().includes('required') || parsed.displayMessage.toLowerCase().includes('invalid');
            const stepName = steps[targetStep] || 'Personal Info';

            if ((redirect || isOtUpdate) && typeof targetStep === 'number' && targetStep >= 0 && targetStep < steps.length) {
                setCurrentStep(targetStep);
            }

            if (isValidationIssue) {
                const cleanMsg = (error?.message || parsed.displayMessage).replace(/^Error:\s*/i, '');
                await showAlert(`In "${stepName}" step: ${cleanMsg}`, 'warning', `Validation Warning - ${stepName}`);
            } else {
                await showAlert(parsed.displayMessage, 'error', parsed.shortTitle);
            }
            console.error(error);
            return false;
        } finally {
            setSaving(false);
        }
    };

    const steps = ['Personal Info', 'Address', 'Qualifications', 'Experience', 'Documents', 'Bank Details', 'Salary Details', 'Face Templates'];

    if (loading) {
        return <div className="p-8 text-center text-gray-600">Loading employee details...</div>;
    }

    if (!hasPermission('EMPLOYEE', 'edit')) {
        return (
            <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
                <div className="bg-white p-8 rounded-2xl shadow-xl max-w-md w-full text-center">
                    <div className="w-16 h-16 bg-red-100 text-red-500 rounded-full flex items-center justify-center mx-auto mb-4">
                        <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>
                    </div>
                    <h2 className="text-2xl font-bold text-gray-800 mb-2">Access Denied</h2>
                    <p className="text-gray-600 mb-6">You do not have permission to edit employees.</p>
                    <button onClick={() => router.push(getEmployeeMasterReturnUrl())} className="bg-purple-600 text-white px-6 py-2 rounded-lg font-medium hover:bg-purple-700 transition-colors">
                        Go Back
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="w-full p-3 sm:p-4 pb-36 sm:pb-48 bg-white min-h-full">
            {/* Unified Sticky Top Header (Title + Stepper Bar) */}
            <div className="sticky top-0 z-40 bg-white border-b border-gray-200 shadow-xs -mx-3 sm:-mx-4 px-3 sm:px-4 mb-5">
                {/* Top Title & Header Actions Bar */}
                <div className="py-2.5 flex flex-row justify-between items-center gap-2 border-b border-gray-100">
                    <h1 className="text-xl sm:text-2xl font-extrabold text-gray-900 tracking-tight flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => router.push(getEmployeeMasterReturnUrl())}
                            className="p-1 rounded text-gray-600 hover:text-gray-900 hover:bg-gray-100 transition-colors"
                            title="Back to List"
                        >
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
                        </button>
                        Edit Employee Details
                    </h1>
                    <div className="flex items-center gap-2">
                        {/* Display View Toggle */}
                        <div className="flex items-center bg-gray-100 p-0.5 rounded border border-gray-300 mr-1">
                            <button
                                type="button"
                                onClick={() => setViewMode('steps')}
                                className={`px-2.5 py-1 text-xs font-bold rounded transition-all ${viewMode === 'steps'
                                    ? 'bg-purple-600 text-white shadow-sm'
                                    : 'text-gray-600 hover:text-gray-900'
                                    }`}
                            >
                                Steps Wizard
                            </button>
                            <button
                                type="button"
                                onClick={() => setViewMode('scroll')}
                                className={`px-2.5 py-1 text-xs font-bold rounded transition-all ${viewMode === 'scroll'
                                    ? 'bg-blue-600 text-white shadow-sm'
                                    : 'text-gray-600 hover:text-gray-900'
                                    }`}
                            >
                                Full Page Scroll
                            </button>
                        </div>

                        <span
                            className={`px-2.5 py-1 rounded text-xs font-bold uppercase tracking-wider ${employee.pr_employment_status === "ACTIVE" || (!employee.pr_employment_status && employee.pr_is_active === 1)
                                ? "bg-emerald-100 text-emerald-900 border border-emerald-300"
                                : employee.pr_employment_status === "TERMINATED"
                                    ? "bg-red-100 text-red-900 border border-red-300"
                                    : employee.pr_employment_status === "RELIEVED"
                                        ? "bg-amber-100 text-amber-900 border border-amber-300"
                                        : "bg-gray-100 text-gray-900 border border-gray-300"
                                }`}
                        >
                            ● {employee.pr_employment_status || (employee.pr_is_active === 1 ? "ACTIVE" : "INACTIVE")}
                        </span>
                        <button
                            type="button"
                            onClick={() => router.push(`/employee/${id}`)}
                            className="px-3.5 py-1.5 bg-gray-800 hover:bg-gray-900 text-white text-xs sm:text-sm font-semibold rounded shadow transition-colors flex items-center gap-1.5"
                        >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" /></svg> View Employee
                        </button>
                    </div>
                </div>

                {/* Slim Stepper Bar */}
                <div id="sticky-step-bar-edit" className="py-2 flex items-center justify-between gap-3 bg-white">
                    {/* Step Pills Bar */}
                    <div className="flex items-center gap-2.5 overflow-x-auto pb-0.5 pt-0.5 no-scrollbar scroll-smooth flex-1">
                        {steps.map((step, index) => (
                            <button
                                key={index}
                                id={`step-pill-edit-${index}`}
                                type="button"
                                onClick={() => {
                                    isClickScrolling.current = true;
                                    setCurrentStep(index);
                                }}
                                className={`flex items-center gap-2 px-3 py-1.5 rounded-full transition-all flex-shrink-0 text-xs font-bold border shadow-2xs ${index === currentStep
                                    ? 'bg-purple-600 text-white border-purple-600 shadow-sm ring-2 ring-purple-200'
                                    : index < currentStep
                                        ? 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100 font-bold'
                                        : 'bg-gray-50 text-gray-700 border-gray-300 hover:bg-gray-100'
                                    }`}
                            >
                                <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${index === currentStep
                                    ? 'bg-white text-purple-700'
                                    : index < currentStep
                                        ? 'bg-emerald-600 text-white'
                                        : 'bg-gray-200 text-gray-700'
                                    }`}>
                                    {index < currentStep ? '✓' : index + 1}
                                </span>
                                <span className="whitespace-nowrap uppercase tracking-tight text-[11px]">
                                    {step}
                                </span>
                            </button>
                        ))}
                    </div>

                    {viewMode === 'steps' && (
                        <div className="flex items-center gap-1.5 flex-shrink-0 border-l border-gray-200 pl-3">
                            <button
                                type="button"
                                data-enter-skip="true"
                                disabled={currentStep === 0}
                                onClick={() => {
                                    isClickScrolling.current = true;
                                    setCurrentStep(prev => Math.max(0, prev - 1));
                                }}
                                className="px-2.5 py-1 bg-white border border-gray-300 hover:bg-gray-50 disabled:opacity-40 text-gray-800 rounded text-xs font-bold transition-all flex items-center gap-1"
                            >
                                ← Prev
                            </button>
                            <span className="text-xs font-bold text-gray-700 bg-purple-50 px-2 py-1 rounded border border-purple-200 whitespace-nowrap">
                                {currentStep + 1}/{steps.length}
                            </span>
                            <button
                                type="button"
                                disabled={currentStep === steps.length - 1 || saving}
                                onClick={handleSaveAndNext}
                                className="px-2.5 py-1 bg-purple-600 hover:bg-purple-700 text-white disabled:opacity-40 rounded text-xs font-bold transition-all flex items-center gap-1 shadow-xs"
                            >
                                {saving ? 'Saving...' : 'Save & Next →'}
                            </button>
                        </div>
                    )}
                </div>
            </div>

            {/* Header Banner Card */}
            <div className="bg-white border border-gray-300 shadow-sm rounded-lg p-3.5 mb-5 flex flex-col sm:flex-row items-center justify-between gap-4">
                <div className="flex items-center gap-3.5">
                    <div
                        className="w-16 h-16 rounded-lg bg-white border border-gray-300 p-0.5 flex items-center justify-center font-bold text-gray-800 overflow-hidden text-base flex-shrink-0 shadow-sm"
                    >
                        {employee.pr_photo ? (
                            <img
                                src={employee.pr_photo}
                                alt={`${employee.pr_first_name} ${employee.pr_last_name}`}
                                className="w-full h-full object-contain rounded"
                            />
                        ) : (
                            <img
                                src="/default-avatar.png"
                                alt="Default Avatar"
                                className="w-full h-full object-contain"
                            />
                        )}
                    </div>
                    <div>
                        <div className="flex items-center gap-2">
                            <h2 className="text-base sm:text-lg font-bold text-gray-900">
                                {employee.pr_first_name} {employee.pr_middle_name ? `${employee.pr_middle_name} ` : ''}{employee.pr_last_name}
                            </h2>
                            <span className="px-2 py-0.5 bg-gray-100 border border-gray-300 text-gray-800 text-xs font-bold rounded">
                                ID: {employee.pr_employee_id}
                            </span>
                        </div>
                        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-600 font-medium mt-1">
                            {employee.pr_email && (
                                <div className="flex items-center gap-1">
                                    <svg className="w-3.5 h-3.5 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" /></svg>
                                    <span>{employee.pr_email}</span>
                                </div>
                            )}
                            {employee.pr_phone && (
                                <div className="flex items-center gap-1">
                                    <svg className="w-3.5 h-3.5 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" /></svg>
                                    <span>{employee.pr_phone}</span>
                                </div>
                            )}
                            {(employee.pr_department_id || employee.pr_department_name) && (
                                <div className="flex items-center gap-1">
                                    <svg className="w-3.5 h-3.5 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" /></svg>
                                    <span>{departments.find((d: any) => String(d.pr_department_id) === String(employee.pr_department_id))?.pr_department_name || employee.pr_department_name || ''}</span>
                                </div>
                            )}
                            {(employee.pr_subcategory_id || employee.pr_subcategory_name) && (
                                <div className="flex items-center gap-1">
                                    <svg className="w-3.5 h-3.5 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" /></svg>
                                    <span>{subdepartments.find((s: any) => String(s.pr_subcategory_id) === String(employee.pr_subcategory_id))?.pr_subcategory_name || employee.pr_subcategory_name || ''}</span>
                                </div>
                            )}
                            {(employee.pr_designation_id || employee.pr_designation_name) && (
                                <div className="flex items-center gap-1">
                                    <svg className="w-3.5 h-3.5 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 13.255A23.931 23.931 0 0112 15c-3.183 0-6.22-.62-9-1.745M16 6V4a2 2 0 00-2-2h-4a2 2 0 00-2 2v2m4 6h.01M5 20h14a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" /></svg>
                                    <span>{designations.find((d: any) => String(d.pr_designation_id) === String(employee.pr_designation_id))?.pr_designation_name || employee.pr_designation_name || ''}</span>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </div>

            <div className={`space-y-6 ${viewMode === 'scroll' ? 'pb-[400px]' : 'pb-24 sm:pb-32'}`}>
                {/* Step 0: Personal Info */}
                <div id="edit-step-0" className={`bg-white border border-gray-300 shadow-sm rounded-lg overflow-visible scroll-mt-1 ${viewMode === 'steps' && currentStep !== 0 ? 'hidden' : ''}`}>
                    <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5 rounded-t-lg">
                        <svg className="w-4 h-4 text-gray-800" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" /></svg>
                        <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">1. Personal Information</h3>
                    </div>
                    <div className="p-3.5">
                        {/* Employee Photo Bar */}
                        <div className="mb-4 p-3 bg-gray-50/50 border border-gray-200 rounded-lg flex items-center gap-4">
                            <div className="relative group">
                                <label
                                    htmlFor="photo-upload"
                                    className={`w-16 h-16 rounded-lg flex items-center justify-center overflow-hidden transition-all cursor-pointer p-0.5 ${employee.pr_photo ? 'bg-white border border-gray-300 shadow-sm' : 'hover:opacity-90 hover:scale-105'
                                        }`}
                                    title={employee.pr_photo ? "Click to change photo" : "Click to upload photo"}
                                >
                                    {employee.pr_photo ? (
                                        <img
                                            src={employee.pr_photo}
                                            alt="Preview"
                                            className="w-full h-full object-contain rounded"
                                        />
                                    ) : (
                                        <img
                                            src="/default-avatar.png"
                                            alt="Employee Photo Placeholder"
                                            className="w-full h-full object-contain"
                                        />
                                    )}
                                </label>
                            </div>

                            <div className="flex-1">
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    Employee Photo
                                </label>
                                <input
                                    type="file"
                                    id="photo-upload"
                                    className="hidden"
                                    accept="image/*"
                                    onChange={async (e) => {
                                        const file = e.target.files?.[0];
                                        if (file) {
                                            if (file.size > 5 * 1024 * 1024) {
                                                await showAlert('File size exceeds 5MB limit', 'error');
                                                return;
                                            }

                                            const reader = new FileReader();
                                            reader.onloadend = () => {
                                                const base64String = reader.result as string;
                                                setEmployee(prev => ({ ...prev, pr_photo: base64String }));
                                            };
                                            reader.readAsDataURL(file);
                                        }
                                    }}
                                />
                                <div className="flex items-center gap-3">
                                    <label
                                        htmlFor="photo-upload"
                                        className="inline-flex items-center justify-center px-3 py-1 border border-gray-300 shadow-sm text-xs font-semibold rounded-md text-gray-700 bg-white hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-purple-500 cursor-pointer"
                                    >
                                        {employee.pr_photo ? 'Update Photo' : 'Upload Photo'}
                                    </label>
                                    <span className="text-xs text-gray-500">
                                        JPG, PNG (Max 5MB)
                                    </span>
                                    {employee.pr_photo && (
                                        <button
                                            type="button"
                                            onClick={() => setEmployee(prev => ({ ...prev, pr_photo: '' }))}
                                            className="text-xs text-red-600 hover:text-red-800 font-semibold"
                                        >
                                            Remove Photo
                                        </button>
                                    )}
                                </div>
                            </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
                            <input type="hidden" name="pr_company_id" value={employee.pr_company_id} />

                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    Employee ID <span className="text-red-500">*</span>
                                </label>
                                <input
                                    type="number"
                                    name="pr_employee_id"
                                    value={employee.pr_employee_id}
                                    onChange={handleEmployeeChange}
                                    required
                                    min="1"
                                    className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors.pr_employee_id ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                />
                                {errors.pr_employee_id && (
                                    <p className="mt-1 text-xs text-red-500">{errors.pr_employee_id}</p>
                                )}
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    First Name <span className="text-red-500">*</span>
                                </label>
                                <input
                                    type="text"
                                    name="pr_first_name"
                                    value={employee.pr_first_name}
                                    onChange={handleEmployeeChange}
                                    required
                                    placeholder="Celeris"
                                    className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors.pr_first_name ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                />
                                {errors.pr_first_name && <p className="text-red-500 text-xs mt-1">{errors.pr_first_name}</p>}
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">Middle Name</label>
                                <input
                                    type="text"
                                    name="pr_middle_name"
                                    value={employee.pr_middle_name}
                                    onChange={handleEmployeeChange}
                                    className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                                />
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    Last Name
                                </label>
                                <input
                                    type="text"
                                    name="pr_last_name"
                                    value={employee.pr_last_name}
                                    onChange={handleEmployeeChange}
                                    className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors.pr_last_name ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                />
                                {errors.pr_last_name && <p className="text-red-500 text-xs mt-1">{errors.pr_last_name}</p>}
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    Gender
                                </label>
                                <select
                                    name="pr_gender"
                                    value={employee.pr_gender}
                                    onChange={handleEmployeeChange}
                                    className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                                >
                                    <option value="">Select Gender</option>
                                    <option value="MALE">Male</option>
                                    <option value="FEMALE">Female</option>
                                    <option value="OTHER">Other</option>
                                </select>
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    Date of Birth
                                </label>
                                <input
                                    type="date"
                                    name="pr_dob"
                                    value={employee.pr_dob}
                                    min="1900-01-01"
                                    max={todayStr || "9999-12-31"}
                                    onChange={handleEmployeeChange}
                                    className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors.pr_dob ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                />
                                {errors.pr_dob && <p className="text-red-500 text-xs mt-1">{errors.pr_dob}</p>}
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">Blood Group</label>
                                <input
                                    type="text"
                                    name="pr_blood_group"
                                    value={employee.pr_blood_group}
                                    onChange={handleEmployeeChange}
                                    className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                                />
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    Email
                                </label>
                                <input
                                    type="email"
                                    name="pr_email"
                                    value={employee.pr_email}
                                    onChange={handleEmployeeChange}
                                    className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors.pr_email ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                />
                                {errors.pr_email && <p className="text-red-500 text-xs mt-1">{errors.pr_email}</p>}
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    PAN Number
                                </label>
                                <input
                                    type="text"
                                    name="pr_pan_number"
                                    value={employee.pr_pan_number}
                                    onChange={(e) => handleEmployeeChange({
                                        ...e,
                                        target: { ...e.target, name: 'pr_pan_number', value: e.target.value.toUpperCase() }
                                    } as React.ChangeEvent<HTMLInputElement>)}
                                    maxLength={10}
                                    placeholder="ABCDE1234F"
                                    className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold font-mono uppercase text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors.pr_pan_number ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                />
                                {errors.pr_pan_number && <p className="text-red-500 text-xs mt-1">{errors.pr_pan_number}</p>}
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    Phone <span className="text-red-500">*</span>
                                </label>
                                <input
                                    type="tel"
                                    inputMode="numeric"
                                    name="pr_phone"
                                    value={employee.pr_phone}
                                    onChange={handleEmployeeChange}
                                    required
                                    maxLength={10}
                                    placeholder="1234567890"
                                    className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors.pr_phone ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                />
                                {errors.pr_phone && <p className="text-red-500 text-xs mt-1">{errors.pr_phone}</p>}
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">Emergency Contact</label>
                                <input
                                    type="tel"
                                    inputMode="numeric"
                                    name="pr_emergency_contact"
                                    value={employee.pr_emergency_contact}
                                    onChange={handleEmployeeChange}
                                    maxLength={10}
                                    placeholder="1234567890"
                                    className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors.pr_emergency_contact ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                />
                                {errors.pr_emergency_contact && <p className="text-red-500 text-xs mt-1">{errors.pr_emergency_contact}</p>}
                            </div>

                            {!((employee.pr_employee_type === 'DRIVER' || employee.pr_employee_type === 'CONTRACT') && employee.pr_salary_type === 'TRIP') && (
                                <>
                                    <div>
                                        <div className="flex justify-between items-center mb-1">
                                            <label className="block text-xs font-bold text-gray-800">
                                                Department
                                            </label>
                                            <button
                                                type="button"
                                                onClick={() => setQuickAddModal({ isOpen: true, type: 'DEPARTMENT', name: '', code: '', description: '', levelNo: '' })}
                                                className="text-purple-600 hover:text-purple-800 text-[11px] font-semibold flex items-center gap-0.5"
                                                title="Add New Department"
                                            >
                                                + Add
                                            </button>
                                        </div>
                                        <select
                                            name="pr_department_id"
                                            value={employee.pr_department_id}
                                            onChange={handleEmployeeChange}
                                            className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                                        >
                                            <option value="">Select Department</option>
                                            {departments.map((dept: any) => (
                                                <option key={dept.pr_department_id} value={dept.pr_department_id}>
                                                    {dept.pr_department_name}
                                                </option>
                                            ))}
                                        </select>
                                    </div>

                                    <div>
                                        <div className="flex justify-between items-center mb-1">
                                            <label className="block text-xs font-bold text-gray-800">
                                                Sub Department
                                            </label>
                                            <button
                                                type="button"
                                                onClick={() => setQuickAddModal({ isOpen: true, type: 'SUBDEPARTMENT', name: '', code: '', description: '', levelNo: '' })}
                                                disabled={!employee.pr_department_id}
                                                className="text-purple-600 hover:text-purple-800 text-[11px] font-semibold flex items-center gap-0.5 disabled:opacity-40 disabled:cursor-not-allowed"
                                                title="Add New Sub Department"
                                            >
                                                + Add
                                            </button>
                                        </div>
                                        <select
                                            name="pr_subcategory_id"
                                            value={employee.pr_subcategory_id}
                                            onChange={handleEmployeeChange}
                                            disabled={!employee.pr_department_id}
                                            className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent disabled:bg-gray-100"
                                        >
                                            <option value="">
                                                {!employee.pr_department_id
                                                    ? 'Select Department First'
                                                    : subdepartments.length === 0
                                                        ? 'No Sub Departments Available'
                                                        : 'Select Sub Department'}
                                            </option>
                                            {subdepartments.map((sub: any) => (
                                                <option key={sub.pr_subcategory_id} value={sub.pr_subcategory_id}>
                                                    {sub.pr_subcategory_name}
                                                </option>
                                            ))}
                                        </select>
                                    </div>

                                    <div>
                                        <div className="flex justify-between items-center mb-1">
                                            <label className="block text-xs font-bold text-gray-800">
                                                Designation
                                            </label>
                                            <button
                                                type="button"
                                                onClick={() => setQuickAddModal({ isOpen: true, type: 'DESIGNATION', name: '', code: '', description: '', levelNo: '' })}
                                                disabled={!employee.pr_department_id}
                                                className="text-purple-600 hover:text-purple-800 text-[11px] font-semibold flex items-center gap-0.5 disabled:opacity-40 disabled:cursor-not-allowed"
                                                title="Add New Designation"
                                            >
                                                + Add
                                            </button>
                                        </div>
                                        <select
                                            name="pr_designation_id"
                                            value={employee.pr_designation_id}
                                            onChange={handleEmployeeChange}
                                            disabled={!employee.pr_department_id}
                                            className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent disabled:bg-gray-100"
                                        >
                                            <option value="">
                                                {!employee.pr_department_id
                                                    ? 'Select Department First'
                                                    : designations.length === 0
                                                        ? 'No Designations Available'
                                                        : 'Select Designation'}
                                            </option>
                                            {designations.map((desig: any) => (
                                                <option key={desig.pr_designation_id} value={desig.pr_designation_id}>
                                                    {desig.pr_designation_name}
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                </>
                            )}

                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    Reporting To
                                </label>
                                <select
                                    name="pr_reporting_to"
                                    value={(employee as any).pr_reporting_to || ''}
                                    onChange={handleEmployeeChange}
                                    className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none"
                                >
                                    <option value="">Select Reporting To</option>
                                    {reportingOptions.map((opt: any) => (
                                        <option key={opt.pr_employee_id} value={opt.pr_employee_id}>
                                            {opt.pr_employee_id > 0 ? `${opt.pr_employee_id} - ` : ''}{opt.pr_employee_name} ({opt.pr_role || 'MANAGER'})
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    Employee Type <span className="text-red-500">*</span>
                                </label>
                                <select
                                    name="pr_employee_type"
                                    value={employee.pr_employee_type}
                                    onChange={handleEmployeeChange}
                                    className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors.pr_employee_type ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                >
                                    <option value="">Select Type</option>
                                    <option value="PERMANENT">Permanent</option>
                                    <option value="TEMPORARY">Temporary</option>
                                    <option value="CONTRACT">Contract</option>
                                    <option value="DAILY_WAGE">Daily Wage</option>
                                    <option value="DRIVER">Driver</option>
                                </select>
                                {errors.pr_employee_type && <p className="text-red-500 text-xs mt-1">{errors.pr_employee_type}</p>}
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    Salary Type <span className="text-red-500">*</span>
                                </label>
                                <select
                                    name="pr_salary_type"
                                    value={employee.pr_salary_type}
                                    onChange={async (e) => {
                                        const { name, value: newVal, type } = e.target;
                                        if (employee.pr_salary_type && newVal && employee.pr_salary_type !== newVal) {
                                            const ok = await showConfirm(
                                                `Changing Salary Type from ${employee.pr_salary_type} to ${newVal} will only apply to future/uncalculated months. Any already calculated & locked months under ${employee.pr_salary_type} cannot be recalculated under ${newVal}. Do you want to continue?`,
                                                'Change Salary Type',
                                                'OK',
                                                'Cancel'
                                            );
                                            if (!ok) return;
                                        }
                                        handleEmployeeChange({ target: { name, value: newVal, type } } as React.ChangeEvent<HTMLSelectElement>);
                                    }}
                                    className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors.pr_salary_type ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                >
                                    <option value="">Select Salary Type</option>
                                    {employee.pr_employee_type === 'DRIVER' ? (
                                        <option value="TRIP">Trip</option>
                                    ) : (
                                        <>
                                            <option value="MONTHLY">Monthly</option>
                                            <option value="WEEKLY">Weekly</option>
                                            <option value="DAILY">Daily</option>
                                            <option value="HOURLY">Hourly</option>
                                        </>
                                    )}
                                </select>
                                {errors.pr_salary_type && <p className="text-red-500 text-xs mt-1">{errors.pr_salary_type}</p>}
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    Date of Joining <span className="text-red-500">*</span>
                                </label>
                                <input
                                    type="date"
                                    name="pr_date_of_joining"
                                    value={employee.pr_date_of_joining}
                                    min="1900-01-01"
                                    max={todayStr || "9999-12-31"}
                                    onChange={handleEmployeeChange}
                                    required
                                    className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors.pr_date_of_joining ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                />
                                {errors.pr_date_of_joining && <p className="text-red-500 text-xs mt-1">{errors.pr_date_of_joining}</p>}
                            </div>

                            <div>
                                <div className="flex justify-between items-center mb-1">
                                    <label className="block text-xs font-bold text-gray-800">
                                        Employment Status
                                    </label>
                                    <button
                                        type="button"
                                        onClick={() => setQuickAddModal({ isOpen: true, type: 'EMPLOYMENT_STATUS', name: '', code: '', description: '', levelNo: '' })}
                                        className="text-purple-600 hover:text-purple-800 text-[11px] font-semibold flex items-center gap-0.5"
                                        title="Add New Employment Status"
                                    >
                                        + Add
                                    </button>
                                </div>
                                <select
                                    name="pr_employment_status"
                                    value={employee.pr_employment_status}
                                    onChange={handleEmployeeChange}
                                    className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none"
                                >
                                    {employmentStatuses.length > 0 ? (
                                        employmentStatuses.map((st: any) => (
                                            <option key={st.pr_status_id || st.pr_status_code} value={st.pr_status_code}>
                                                {st.pr_status_name}
                                            </option>
                                        ))
                                    ) : (
                                        <>
                                            <option value="ACTIVE">Active</option>
                                            <option value="INACTIVE">Inactive</option>
                                            <option value="TERMINATED">Terminated</option>
                                            <option value="RELIEVED">Relieved</option>
                                        </>
                                    )}
                                    {employee.pr_employment_status &&
                                        !employmentStatuses.some((st: any) => st.pr_status_code === employee.pr_employment_status) &&
                                        !['ACTIVE', 'TERMINATED', 'RELIEVED'].includes(employee.pr_employment_status) && (
                                            <option value={employee.pr_employment_status}>
                                                {employee.pr_employment_status}
                                            </option>
                                        )}
                                </select>
                            </div>

                            {['TERMINATED', 'RELIEVED', 'INACTIVE'].includes(employee.pr_employment_status) && (
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">
                                        {employee.pr_employment_status === 'TERMINATED'
                                            ? 'Termination Date'
                                            : 'Relieving Date'} <span className="text-red-500">*</span>
                                    </label>
                                    <input
                                        type="date"
                                        name="pr_date_of_releaving"
                                        required
                                        min="1900-01-01"
                                        max="9999-12-31"
                                        value={employee.pr_date_of_releaving ? employee.pr_date_of_releaving.split('T')[0] : ''}
                                        onChange={handleEmployeeChange}
                                        className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none ${errors.pr_date_of_releaving ? 'border-red-500 ring-1 ring-red-500' : 'border-gray-300'
                                            }`}
                                    />
                                    {errors.pr_date_of_releaving && (
                                        <p className="text-red-500 text-xs mt-1 font-semibold">{errors.pr_date_of_releaving}</p>
                                    )}
                                </div>
                            )}

                            {['TERMINATED', 'RELIEVED', 'INACTIVE'].includes(employee.pr_employment_status) && (
                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">
                                        {employee.pr_employment_status === 'TERMINATED' ? 'Termination Reason' : 'Relieving Reason'}
                                    </label>
                                    <input
                                        type="text"
                                        name="pr_reason_for_leaving"
                                        value={employee.pr_reason_for_leaving || ''}
                                        onChange={handleEmployeeChange}
                                        placeholder={employee.pr_employment_status === 'TERMINATED' ? 'Enter reason for termination' : 'Enter reason for relieving'}
                                        className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none"
                                    />
                                </div>
                            )}

                            {employee.pr_employee_type === 'DRIVER' && (
                                <>
                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">
                                            License Number <span className="text-red-500">*</span>
                                        </label>
                                        <input
                                            type="text"
                                            name="pr_license_number"
                                            value={employee.pr_license_number}
                                            onChange={handleEmployeeChange}
                                            maxLength={20}
                                            required
                                            className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors.pr_license_number ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                            placeholder="e.g. TN0120200001234"
                                        />
                                        {errors.pr_license_number && (
                                            <p className="text-red-500 text-xs mt-1 font-semibold">{errors.pr_license_number}</p>
                                        )}
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">
                                            License Expiry
                                        </label>
                                        <input
                                            type="date"
                                            name="pr_license_expiry"
                                            min="1900-01-01"
                                            max="9999-12-31"
                                            value={employee.pr_license_expiry}
                                            onChange={handleEmployeeChange}
                                            className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors.pr_license_expiry ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                        />
                                        {errors.pr_license_expiry && (
                                            <p className="text-red-500 text-xs mt-1 font-semibold">{errors.pr_license_expiry}</p>
                                        )}
                                    </div>
                                </>
                            )}

                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    Shifts
                                </label>
                                <select
                                    name="pr_shift_id"
                                    value={employee.pr_shift_id}
                                    onChange={handleEmployeeChange}
                                    className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none"
                                >
                                    <option value="">
                                        {shifts.length === 0 ? 'No Shifts Available' : 'Select Shift'}
                                    </option>
                                    {shifts.map((s: any) => (
                                        <option key={s.pr_shift_id} value={s.pr_shift_id}>
                                            {s.pr_shift_name}{s.pr_start_time && s.pr_end_time ? ` (${s.pr_start_time.slice(0, 5)} - ${s.pr_end_time.slice(0, 5)})` : ''}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <LeaveCheckboxDropdown
                                leaveTypes={leaveTypes}
                                leaveEntitlements={leaveEntitlements}
                                onToggleLeaveType={handleToggleLeaveType}
                            />

                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    OT
                                </label>
                                <select
                                    name="personal_ot_applicable"
                                    value={personalOtApplicable}
                                    onChange={(e) => {
                                        const val = e.target.value === 'YES' ? 'YES' : 'NO';
                                        setPersonalOtApplicable(val);
                                    }}
                                    className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none ${
                                        personalOtApplicable === 'YES'
                                            ? 'border-emerald-400 text-emerald-800'
                                            : 'border-gray-300 text-gray-900'
                                    }`}
                                >
                                    <option value="NO">No</option>
                                    <option value="YES">Yes</option>
                                </select>
                                <p className={`text-[10px] mt-1 ${personalOtApplicable === 'YES' ? 'text-emerald-700 font-semibold' : 'text-gray-500'}`}>
                                    {personalOtApplicable === 'YES'
                                        ? 'Company OT Rule applies (or individual rule if configured, without company rule).'
                                        : 'OT is disabled for this employee.'}
                                </p>
                            </div>
                        </div>
                    </div>
                </div>

                {/* Step 1: Address */}
                <div id="edit-step-1" className={`bg-white border border-gray-300 shadow-sm rounded-lg overflow-hidden scroll-mt-1 ${viewMode === 'steps' && currentStep !== 1 ? 'hidden' : ''}`}>
                    <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                        <svg className="w-4 h-4 text-gray-800" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
                        <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">2. Address Information</h3>
                    </div>
                    <div className="p-3.5 space-y-6">

                        {addresses.map((address, index) => (
                            <div key={index} className="border border-gray-300 rounded-lg p-3.5 space-y-3.5 bg-gray-50/50">
                                <div className="flex justify-between items-center">
                                    <h3 className="text-xs font-bold uppercase tracking-wider text-gray-800 flex items-center gap-2">
                                        <span className="w-2 h-2 rounded-full bg-gray-800"></span>
                                        {address.pr_address_type} Address Details
                                    </h3>
                                    <button
                                        type="button"
                                        onClick={() => removeAddress(index)}
                                        className="text-red-500 text-xs font-semibold hover:underline"
                                    >
                                        Remove
                                    </button>
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
                                    <div>
                                        <label className="flex items-center justify-between text-xs font-bold text-gray-800 mb-1">
                                            <span>Pincode</span>
                                            {pincodeLoading[index] && (
                                                <span className="text-[11px] font-semibold text-purple-600 animate-pulse">Fetching...</span>
                                            )}
                                        </label>
                                        <input
                                            type="text"
                                            name={`address_${index}_pincode`}
                                            value={address.pr_pincode}
                                            onChange={(e) => {
                                                void handleAddressPincodeChange(index, e.target.value);
                                            }}
                                            inputMode="numeric"
                                            maxLength={6}
                                            placeholder="e.g., 600001"
                                            className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors[`address_${index}_pincode`] ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                        />
                                        {errors[`address_${index}_pincode`] && <p className="text-red-500 text-xs mt-1">{errors[`address_${index}_pincode`]}</p>}
                                        {!errors[`address_${index}_pincode`] && pincodeStatus[index]?.type === 'warn' && pincodeStatus[index]?.text && (
                                            <p className="text-xs mt-1 font-medium text-amber-600">
                                                {pincodeStatus[index].text}
                                            </p>
                                        )}
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">
                                            Address Line 1
                                        </label>
                                        <input
                                            type="text"
                                            value={address.pr_address_line1}
                                            onChange={(e) => {
                                                const newAddresses = [...addresses];
                                                const formatter = getFormatter('pr_address_line1');
                                                newAddresses[index].pr_address_line1 = formatter ? formatter(e.target.value) : e.target.value;
                                                setAddresses(newAddresses);
                                            }}
                                            className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">
                                            Address Line 2
                                        </label>
                                        <input
                                            type="text"
                                            value={address.pr_address_line2}
                                            onChange={(e) => {
                                                const newAddresses = [...addresses];
                                                const formatter = getFormatter('pr_address_line2');
                                                newAddresses[index].pr_address_line2 = formatter ? formatter(e.target.value) : e.target.value;
                                                setAddresses(newAddresses);
                                            }}
                                            className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">
                                            City
                                        </label>
                                        <input
                                            type="text"
                                            value={address.pr_city}
                                            onChange={(e) => {
                                                const val = capitalizeWords(e.target.value);
                                                const newAddresses = [...addresses];
                                                newAddresses[index].pr_city = val;
                                                setAddresses(newAddresses);

                                                const result = validateAlphabetic(val, 'City');
                                                setErrors(prev => ({ ...prev, [`address_${index}_city`]: result.message }));
                                            }}
                                            className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors[`address_${index}_city`] ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                        />
                                        {errors[`address_${index}_city`] && <p className="text-red-500 text-xs mt-1">{errors[`address_${index}_city`]}</p>}
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">
                                            District
                                        </label>
                                        <input
                                            type="text"
                                            list={`edit-employee-district-options-${index}`}
                                            value={address.pr_district || ''}
                                            onChange={(e) => {
                                                const val = capitalizeWords(e.target.value);
                                                const newAddresses = [...addresses];
                                                newAddresses[index].pr_district = val;
                                                setAddresses(newAddresses);

                                                const result = validateAlphabetic(val, 'District');
                                                setErrors(prev => ({ ...prev, [`address_${index}_district`]: result.message }));
                                            }}
                                            className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors[`address_${index}_district`] ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                        />
                                        <datalist id={`edit-employee-district-options-${index}`}>
                                            {getDistrictsForState(address.pr_state).map(dist => (
                                                <option key={dist} value={dist} />
                                            ))}
                                        </datalist>
                                        {errors[`address_${index}_district`] && <p className="text-red-500 text-xs mt-1">{errors[`address_${index}_district`]}</p>}
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">
                                            State
                                        </label>
                                        <input
                                            type="text"
                                            list="edit-employee-indian-states-options"
                                            value={address.pr_state}
                                            onChange={(e) => {
                                                const val = capitalizeWords(e.target.value);
                                                const newAddresses = [...addresses];
                                                newAddresses[index].pr_state = val;
                                                setAddresses(newAddresses);

                                                const result = validateAlphabetic(val, 'State');
                                                setErrors(prev => ({ ...prev, [`address_${index}_state`]: result.message }));
                                            }}
                                            className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors[`address_${index}_state`] ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                        />
                                        {errors[`address_${index}_state`] && <p className="text-red-500 text-xs mt-1">{errors[`address_${index}_state`]}</p>}
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">
                                            Country
                                        </label>
                                        <input
                                            type="text"
                                            value={address.pr_country}
                                            onChange={(e) => {
                                                const val = capitalizeWords(e.target.value);
                                                const newAddresses = [...addresses];
                                                newAddresses[index].pr_country = val;
                                                setAddresses(newAddresses);

                                                const result = validateAlphabetic(val, 'Country');
                                                setErrors(prev => ({ ...prev, [`address_${index}_country`]: result.message }));
                                            }}
                                            className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors[`address_${index}_country`] ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                        />
                                        {errors[`address_${index}_country`] && <p className="text-red-500 text-xs mt-1">{errors[`address_${index}_country`]}</p>}
                                    </div>
                                </div>
                            </div>
                        ))}
                        <datalist id="edit-employee-indian-states-options">
                            {INDIAN_STATES.map(st => (
                                <option key={st} value={st} />
                            ))}
                        </datalist>

                        {addresses.length < 2 && (
                            <button
                                type="button"
                                onClick={addAddress}
                                className="text-purple-600 hover:text-purple-700 font-medium"
                            >
                                + Add Temporary Address
                            </button>
                        )}
                    </div>
                </div>

                {/* Step 2: Qualifications */}
                <div id="edit-step-2" className={`bg-white border border-gray-300 shadow-sm rounded-lg overflow-hidden scroll-mt-1 ${viewMode === 'steps' && currentStep !== 2 ? 'hidden' : ''}`}>
                    <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                        <svg className="w-4 h-4 text-gray-800" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 14l9-5-9-5-9 5 9 5z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 14l6.16-3.422a12.083 12.083 0 01.665 6.479A11.952 11.952 0 0112 20.055a11.952 11.952 0 01-6.824-2.998 12.078 12.078 0 01.665-6.479L12 14z" /></svg>
                        <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">3. Educational Qualifications</h3>
                    </div>
                    <div className="p-3.5 space-y-6">
                        <h2 className="text-xl font-semibold text-gray-700 mb-4">Qualifications</h2>

                        {qualifications.map((qual, index) => (
                            <div key={index} className="border rounded-lg p-4 space-y-4">
                                <div className="flex justify-between items-center">
                                    <h3 className="text-xs font-bold uppercase tracking-wider text-gray-800 flex items-center gap-2">
                                        <span className="w-2 h-2 rounded-full bg-gray-800"></span>
                                        Qualification {index + 1}
                                    </h3>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const newQuals = qualifications.filter((_, i) => i !== index);
                                            setQualifications(newQuals);
                                            setErrors(prev => {
                                                const next = { ...prev };
                                                Object.keys(next).forEach(k => {
                                                    if (k.startsWith('qual_')) delete next[k];
                                                });
                                                newQuals.forEach((q, idx) => {
                                                    const yr = validateYearOfPassing(q.pr_year_of_passing);
                                                    if (!yr.isValid && (q.pr_degree_name?.trim() || q.pr_institution_name?.trim() || String(q.pr_year_of_passing ?? '').trim())) {
                                                        next[`qual_${idx}_year`] = yr.message;
                                                    }
                                                });
                                                return next;
                                            });
                                        }}
                                        className="text-red-500 text-xs font-semibold hover:underline"
                                    >
                                        Remove
                                    </button>
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">
                                            Level
                                        </label>
                                        <select
                                            value={qual.pr_qualification_level}
                                            onChange={(e) => {
                                                const newQuals = [...qualifications];
                                                newQuals[index].pr_qualification_level = e.target.value;
                                                setQualifications(newQuals);
                                            }}
                                            className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                                        >
                                            <option value="SSLC">SSLC</option>
                                            <option value="HSC">HSC</option>
                                            <option value="DIPLOMA">Diploma</option>
                                            <option value="UG">UG</option>
                                            <option value="PG">PG</option>
                                            <option value="PHD">PHD</option>
                                        </select>
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">
                                            Degree Name
                                        </label>
                                        <input
                                            type="text"
                                            name={`qual_${index}_degree`}
                                            value={qual.pr_degree_name}
                                            onChange={(e) => {
                                                const newQuals = [...qualifications];
                                                newQuals[index].pr_degree_name = e.target.value;
                                                setQualifications(newQuals);
                                            }}
                                            className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors[`qual_${index}_degree`] ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                        />
                                        {errors[`qual_${index}_degree`] && <p className="text-red-500 text-xs mt-1">{errors[`qual_${index}_degree`]}</p>}
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">Specialization</label>
                                        <input
                                            type="text"
                                            value={qual.pr_specialization}
                                            onChange={(e) => {
                                                const newQuals = [...qualifications];
                                                newQuals[index].pr_specialization = e.target.value;
                                                setQualifications(newQuals);
                                            }}
                                            className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">
                                            Institution
                                        </label>
                                        <input
                                            type="text"
                                            value={qual.pr_institution_name}
                                            onChange={(e) => {
                                                const newQuals = [...qualifications];
                                                newQuals[index].pr_institution_name = e.target.value;
                                                setQualifications(newQuals);
                                            }}
                                            className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">
                                            Year of Passing <span className="text-gray-500 font-normal">(4 digits)</span>
                                        </label>
                                        <input
                                            type="text"
                                            inputMode="numeric"
                                            maxLength={4}
                                            placeholder="e.g. 2024"
                                            value={qual.pr_year_of_passing ?? ''}
                                            onChange={(e) => {
                                                const cleanVal = e.target.value.replace(/\D/g, '').slice(0, 4);
                                                const newQuals = [...qualifications];
                                                newQuals[index].pr_year_of_passing = cleanVal;
                                                setQualifications(newQuals);

                                                const result = validateYearOfPassing(cleanVal, 'Year of passing');
                                                setErrors(prev => {
                                                    const next = { ...prev };
                                                    if (!result.isValid) {
                                                        next[`qual_${index}_year`] = result.message;
                                                    } else {
                                                        delete next[`qual_${index}_year`];
                                                    }
                                                    return next;
                                                });
                                            }}
                                            onBlur={() => {
                                                const cleanVal = String(qual.pr_year_of_passing ?? '').replace(/\D/g, '').slice(0, 4);
                                                const result = validateYearOfPassing(cleanVal, 'Year of passing');
                                                setErrors(prev => {
                                                    const next = { ...prev };
                                                    if (!result.isValid) {
                                                        next[`qual_${index}_year`] = result.message;
                                                    } else {
                                                        delete next[`qual_${index}_year`];
                                                    }
                                                    return next;
                                                });
                                            }}
                                            className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors[`qual_${index}_year`] ? 'border-red-500 bg-red-50 focus:ring-red-500' : 'border-gray-300'}`}
                                        />
                                        {errors[`qual_${index}_year`] && (
                                            <p className="text-red-500 text-xs mt-1 font-medium">{errors[`qual_${index}_year`]}</p>
                                        )}
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">Percentage</label>
                                        <input
                                            type="number"
                                            step="0.01"
                                            value={qual.pr_percentage}
                                            onChange={(e) => {
                                                const newQuals = [...qualifications];
                                                newQuals[index].pr_percentage = e.target.value;
                                                setQualifications(newQuals);
                                            }}
                                            className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                                        />
                                    </div>
                                </div>
                            </div>
                        ))}

                        <button
                            type="button"
                            onClick={addQualification}
                            className="text-purple-600 hover:text-purple-700 font-medium"
                        >
                            + Add Another Qualification
                        </button>
                    </div>
                </div>

                {/* Step 3: Experience */}
                <div id="edit-step-3" className={`bg-white border border-gray-300 shadow-sm rounded-lg overflow-hidden scroll-mt-1 ${viewMode === 'steps' && currentStep !== 3 ? 'hidden' : ''}`}>
                    <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                        <svg className="w-4 h-4 text-gray-800" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                        <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">4. Work Experience</h3>
                    </div>
                    <div className="p-3.5 space-y-6">
                        <div className="flex items-center justify-between mb-4">
                            <h2 className="text-xl font-semibold text-gray-700">Previous Experience</h2>
                        </div>

                        {experiences.map((exp, index) => (
                            <div key={index} className="border rounded-lg p-4 space-y-4">
                                <div className="flex justify-between items-center">
                                    <h3 className="font-semibold text-gray-700">Experience {index + 1}</h3>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const newExps = experiences.filter((_, i) => i !== index);
                                            setExperiences(newExps);
                                        }}
                                        className="text-red-500 text-sm hover:underline"
                                    >
                                        Remove
                                    </button>
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">
                                            Company Name
                                        </label>
                                        <input
                                            type="text"
                                            name={`exp_${index}_company`}
                                            value={exp.pr_company_name}
                                            placeholder="Celeris"
                                            onChange={(e) => {
                                                const newExps = [...experiences];
                                                newExps[index].pr_company_name = e.target.value;
                                                setExperiences(newExps);
                                            }}
                                            className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors[`exp_${index}_company`] ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                        />
                                        {errors[`exp_${index}_company`] && <p className="text-red-500 text-xs mt-1">{errors[`exp_${index}_company`]}</p>}
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">Department</label>
                                        <input
                                            type="text"
                                            value={exp.pr_department}
                                            onChange={(e) => {
                                                const newExps = [...experiences];
                                                newExps[index].pr_department = e.target.value;
                                                setExperiences(newExps);
                                            }}
                                            className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">Designation</label>
                                        <input
                                            type="text"
                                            value={exp.pr_designation}
                                            onChange={(e) => {
                                                const newExps = [...experiences];
                                                newExps[index].pr_designation = e.target.value;
                                                setExperiences(newExps);
                                            }}
                                            className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">Joining Date</label>
                                        <input
                                            type="date"
                                            min="1900-01-01"
                                            max="9999-12-31"
                                            value={exp.pr_joining_date}
                                            onChange={(e) => {
                                                const newExps = [...experiences];
                                                const val = e.target.value;
                                                const parts = val.split('-');
                                                const normalizedJoin = parts[0] && parts[0].length > 4
                                                    ? parts[0].slice(0, 4) + '-' + parts.slice(1).join('-')
                                                    : val;
                                                newExps[index].pr_joining_date = normalizedJoin;
                                                newExps[index].pr_experience_years = calculateExperienceYears(
                                                    normalizedJoin,
                                                    newExps[index].pr_exit_date
                                                );
                                                setExperiences(newExps);
                                                const joinCal = validateCalendarDate(normalizedJoin, 'Joining Date');
                                                setErrors(prev => {
                                                    const next = { ...prev };
                                                    if (!joinCal.isValid) {
                                                        next[`exp_${index}_joining`] = joinCal.message;
                                                    } else {
                                                        delete next[`exp_${index}_joining`];
                                                    }
                                                    if (normalizedJoin && newExps[index].pr_exit_date && normalizedJoin > newExps[index].pr_exit_date) {
                                                        next[`exp_${index}_dates`] = `Experience ${index + 1}: Exit Date cannot be before Joining Date`;
                                                    } else {
                                                        const exitCal = validateCalendarDate(newExps[index].pr_exit_date, 'Exit Date');
                                                        if (!exitCal.isValid) {
                                                            next[`exp_${index}_dates`] = exitCal.message;
                                                        } else {
                                                            delete next[`exp_${index}_dates`];
                                                        }
                                                    }
                                                    return next;
                                                });
                                            }}
                                            className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors[`exp_${index}_joining`] || errors[`exp_${index}_dates`] ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                        />
                                        {errors[`exp_${index}_joining`] && <p className="text-red-500 text-xs mt-1">{errors[`exp_${index}_joining`]}</p>}
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">Exit Date</label>
                                        <input
                                            type="date"
                                            min="1900-01-01"
                                            max="9999-12-31"
                                            value={exp.pr_exit_date}
                                            onChange={(e) => {
                                                const newExps = [...experiences];
                                                const val = e.target.value;
                                                const parts = val.split('-');
                                                const normalizedExit = parts[0] && parts[0].length > 4
                                                    ? parts[0].slice(0, 4) + '-' + parts.slice(1).join('-')
                                                    : val;
                                                newExps[index].pr_exit_date = normalizedExit;
                                                newExps[index].pr_experience_years = calculateExperienceYears(
                                                    newExps[index].pr_joining_date,
                                                    normalizedExit
                                                );
                                                setExperiences(newExps);
                                                const exitCal = validateCalendarDate(normalizedExit, 'Exit Date');
                                                setErrors(prev => {
                                                    const next = { ...prev };
                                                    if (!exitCal.isValid) {
                                                        next[`exp_${index}_dates`] = exitCal.message;
                                                    } else if (newExps[index].pr_joining_date && normalizedExit && newExps[index].pr_joining_date > normalizedExit) {
                                                        next[`exp_${index}_dates`] = `Experience ${index + 1}: Exit Date cannot be before Joining Date`;
                                                    } else {
                                                        delete next[`exp_${index}_dates`];
                                                    }
                                                    return next;
                                                });
                                            }}
                                            className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors[`exp_${index}_dates`] ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                        />
                                        {errors[`exp_${index}_dates`] && <p className="text-red-500 text-xs mt-1">{errors[`exp_${index}_dates`]}</p>}
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">Last Drawn Salary</label>
                                        <input
                                            type="number"
                                            value={exp.pr_last_drawn_salary}
                                            onChange={(e) => {
                                                const newExps = [...experiences];
                                                newExps[index].pr_last_drawn_salary = e.target.value;
                                                setExperiences(newExps);
                                            }}
                                            className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">Experience (Years)</label>
                                        <input
                                            type="number"
                                            step="0.1"
                                            min="0"
                                            value={exp.pr_experience_years}
                                            onChange={(e) => {
                                                const newExps = [...experiences];
                                                newExps[index].pr_experience_years = e.target.value;
                                                setExperiences(newExps);
                                            }}
                                            placeholder="Auto-calculated"
                                            className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                                        />
                                    </div>
                                </div>
                            </div>
                        ))}

                        <button
                            type="button"
                            onClick={addExperience}
                            className="text-purple-600 hover:text-purple-700 font-medium"
                        >
                            + Add Previous Experience
                        </button>
                    </div>
                </div>

                {/* Step 4: Documents */}
                <div id="edit-step-4" className={`bg-white border border-gray-300 shadow-sm rounded-lg overflow-hidden scroll-mt-1 ${viewMode === 'steps' && currentStep !== 4 ? 'hidden' : ''}`}>
                    <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                        <svg className="w-4 h-4 text-gray-800" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                        <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">5. Uploaded Documents</h3>
                    </div>
                    <div className="p-3.5 space-y-6">
                        <h2 className="text-xl font-semibold text-gray-700 mb-4">Required Documents</h2>

                        {documents.map((doc, index) => (
                            <div key={index} className="border rounded-lg p-4 space-y-4">
                                <div className="flex justify-between items-center">
                                    <h3 className="text-xs font-bold uppercase tracking-wider text-gray-800 flex items-center gap-2">
                                        <span className="w-2 h-2 rounded-full bg-gray-800"></span>
                                        Document {index + 1}
                                    </h3>
                                    <button
                                        type="button"
                                        onClick={() => removeDocument(index)}
                                        className="text-red-500 text-xs font-semibold hover:underline"
                                    >
                                        Remove
                                    </button>
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">
                                            Document Type
                                        </label>
                                        <select
                                            name={`doc_${index}_type`}
                                            value={doc.pr_document_type}
                                            onChange={(e) => updateDocumentField(index, 'pr_document_type', e.target.value)}
                                            className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors[`doc_${index}_type`] ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                        >
                                            <option value="">Select Document Type</option>
                                            <option value="AADHAR">Aadhar Card</option>
                                            <option value="PAN">PAN Card</option>
                                            <option value="PASSPORT">Passport</option>
                                            <option value="VOTER_ID">Voter ID</option>
                                            <option value="DRIVING_LICENSE">Driving License</option>
                                            <option value="OTHER">Other</option>
                                            {doc.pr_document_type && !['AADHAR', 'PAN', 'PASSPORT', 'VOTER_ID', 'DRIVING_LICENSE', 'OTHER'].includes(doc.pr_document_type) && (
                                                <option value={doc.pr_document_type}>{doc.pr_document_type}</option>
                                            )}
                                        </select>
                                        {errors[`doc_${index}_type`] && <p className="text-red-500 text-xs mt-1">{errors[`doc_${index}_type`]}</p>}
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">
                                            Document Number
                                        </label>
                                        {(() => {
                                            const normType = normalizeDocumentType(doc.pr_document_type);
                                            const isAadhar = normType === 'AADHAR';
                                            const isPan = normType === 'PAN';
                                            return (
                                                <input
                                                    type="text"
                                                    name={`doc_${index}_number`}
                                                    value={doc.pr_document_number}
                                                    inputMode={isAadhar ? 'numeric' : 'text'}
                                                    maxLength={isAadhar ? 14 : isPan ? 10 : undefined}
                                                    placeholder={isAadhar ? 'e.g., 1234 5678 9012' : isPan ? 'e.g., ABCDE1234F' : 'Enter document number'}
                                                    onChange={(e) => updateDocumentField(index, 'pr_document_number', e.target.value)}
                                                    className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors[`doc_${index}_number`] ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                                />
                                            );
                                        })()}
                                        {errors[`doc_${index}_number`] && <p className="text-red-500 text-xs mt-1">{errors[`doc_${index}_number`]}</p>}
                                    </div>

                                    <div className="md:col-span-2">
                                        <label className="block text-xs font-bold text-gray-800 mb-1">
                                            Upload Document Image
                                        </label>
                                        {!doc.file && !doc.pr_file_path ? (
                                            <div className="mt-1">
                                                <label className="flex flex-col items-center justify-center w-full h-32 border-2 border-gray-300 border-dashed rounded-lg cursor-pointer bg-gray-50 hover:bg-gray-100">
                                                    <div className="flex flex-col items-center justify-center pt-5 pb-6">
                                                        <svg className="w-8 h-8 mb-2 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
                                                        </svg>
                                                        <p className="mb-2 text-sm text-gray-500">
                                                            <span className="font-semibold">Click to upload</span> or drag and drop
                                                        </p>
                                                        <p className="text-xs text-gray-500">PNG, JPG, GIF, WEBP or PDF (MAX. 5MB)</p>
                                                    </div>
                                                    <input
                                                        type="file"
                                                        className="hidden"
                                                        accept="image/*,.pdf"
                                                        onChange={(e) => {
                                                            const file = e.target.files?.[0];
                                                            if (file) {
                                                                handleFileUpload(index, file);
                                                            }
                                                        }}
                                                    />
                                                </label>
                                            </div>
                                        ) : (
                                            <div className="mt-2">
                                                {doc.uploading ? (
                                                    <div className="flex items-center gap-2 p-3 bg-blue-50 border border-blue-200 rounded-lg">
                                                        <svg className="animate-spin h-5 w-5 text-blue-600" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                                                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                                                        </svg>
                                                        <span className="text-sm text-blue-700">Uploading...</span>
                                                    </div>
                                                ) : (
                                                    <div className="flex items-center gap-3 p-3 bg-green-50 border border-green-200 rounded-lg">
                                                        {doc.preview ? (
                                                            <img
                                                                src={doc.preview}
                                                                alt="Document preview"
                                                                className="w-16 h-16 object-cover rounded"
                                                            />
                                                        ) : doc.pr_file_path ? (
                                                            <div className="w-16 h-16 bg-gray-200 rounded flex items-center justify-center">
                                                                <svg className="w-8 h-8 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
                                                                </svg>
                                                            </div>
                                                        ) : null}
                                                        <div className="flex-1 min-w-0">
                                                            <p className="text-sm font-medium text-gray-900 truncate">
                                                                {doc.file?.name || 'Document uploaded'}
                                                            </p>
                                                            {doc.pr_file_path && !doc.pr_file_path.startsWith('data:') && (
                                                                <p className="text-xs text-gray-500 truncate">{doc.pr_file_path}</p>
                                                            )}
                                                        </div>
                                                        <button
                                                            type="button"
                                                            onClick={() => handleViewDocument(doc.pr_file_path)}
                                                            className="p-1 text-blue-600 hover:text-blue-800 hover:bg-blue-50 rounded transition-colors"
                                                            title="View document"
                                                        >
                                                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                                                            </svg>
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => removeFile(index)}
                                                            className="p-1 text-red-600 hover:text-red-800 hover:bg-red-50 rounded transition-colors"
                                                            title="Remove file"
                                                        >
                                                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                                            </svg>
                                                        </button>
                                                    </div>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>
                        ))}

                        <button
                            type="button"
                            onClick={addDocument}
                            className="text-purple-600 hover:text-purple-700 font-medium"
                        >
                            + Add Document
                        </button>
                    </div>
                </div>

                {/* Step 5: Bank Details */}
                <div id="edit-step-5" className={`bg-white border border-gray-300 shadow-sm rounded-lg overflow-hidden scroll-mt-1 ${viewMode === 'steps' && currentStep !== 5 ? 'hidden' : ''}`}>
                    <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                        <svg className="w-4 h-4 text-gray-800" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h18M7 15h1m4 0h1m-7 4h12a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" /></svg>
                        <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">6. Banking Information</h3>
                    </div>
                    <div className="p-3.5 space-y-6">
                        <h2 className="text-xl font-semibold text-gray-700 mb-4">Bank Details</h2>
                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    Bank Name
                                </label>
                                <input
                                    type="text"
                                    name="pr_bank_name"
                                    value={bankDetails.pr_bank_name}
                                    onChange={handleBankDetailsChange}
                                    maxLength={100}
                                    className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors.pr_bank_name ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                    placeholder="e.g., State Bank of India"
                                />
                                {errors.pr_bank_name && <p className="text-red-500 text-xs mt-1 font-semibold">{errors.pr_bank_name}</p>}
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    Branch Name
                                </label>
                                <input
                                    type="text"
                                    name="pr_branch_name"
                                    value={bankDetails.pr_branch_name}
                                    onChange={handleBankDetailsChange}
                                    maxLength={100}
                                    className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors.pr_branch_name ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                    placeholder="e.g., Main Branch"
                                />
                                {errors.pr_branch_name && <p className="text-red-500 text-xs mt-1 font-semibold">{errors.pr_branch_name}</p>}
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    Account Number
                                </label>
                                <input
                                    type="text"
                                    name="pr_account_number"
                                    value={bankDetails.pr_account_number}
                                    onChange={handleBankDetailsChange}
                                    maxLength={18}
                                    className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors.pr_account_number ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                    placeholder="e.g., 1234567890"
                                />
                                {errors.pr_account_number && <p className="text-red-500 text-xs mt-1 font-semibold">{errors.pr_account_number}</p>}
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    IFSC Code
                                </label>
                                <input
                                    type="text"
                                    name="pr_ifsc_code"
                                    value={bankDetails.pr_ifsc_code}
                                    onChange={handleBankDetailsChange}
                                    maxLength={11}
                                    className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent uppercase ${errors.pr_ifsc_code ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                    placeholder="e.g., SBIN0001234"
                                />
                                {errors.pr_ifsc_code && <p className="text-red-500 text-xs mt-1 font-semibold">{errors.pr_ifsc_code}</p>}
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    UPI Number (Optional)
                                </label>
                                <input
                                    type="text"
                                    name="pr_upi_number"
                                    value={bankDetails.pr_upi_number}
                                    onChange={handleBankDetailsChange}
                                    maxLength={50}
                                    className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors.pr_upi_number ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                    placeholder="e.g., 9876543210@upi"
                                />
                                {errors.pr_upi_number && <p className="text-red-500 text-xs mt-1 font-semibold">{errors.pr_upi_number}</p>}
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    Bank Code (Optional)
                                </label>
                                <input
                                    type="text"
                                    name="pr_bank_code"
                                    value={bankDetails.pr_bank_code || ''}
                                    onChange={handleBankDetailsChange}
                                    maxLength={20}
                                    className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent uppercase ${errors.pr_bank_code ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                    placeholder="e.g., BANK01"
                                />
                                {errors.pr_bank_code && <p className="text-red-500 text-xs mt-1 font-semibold">{errors.pr_bank_code}</p>}
                            </div>
                            <div>
                                <div className="flex justify-between items-center mb-1">
                                    <label className="block text-xs font-bold text-gray-800">
                                        Account Type
                                    </label>
                                    <button
                                        type="button"
                                        onClick={() => setBankTypeModal({ isOpen: true, name: '' })}
                                        className="text-purple-600 hover:text-purple-800 text-xs font-semibold flex items-center gap-0.5"
                                        title="Add New Account Type"
                                    >
                                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" /></svg>
                                        Add Account Type
                                    </button>
                                </div>
                                <select
                                    name="pr_bank_type"
                                    value={bankDetails.pr_bank_type || ''}
                                    onChange={handleBankDetailsChange}
                                    className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none"
                                >
                                    <option value="">Select Account Type</option>
                                    {bankTypes.map((bt: any) => (
                                        <option key={bt.pr_bank_type_id} value={bt.pr_bank_type_name}>{bt.pr_bank_type_name}</option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    ESI Number
                                </label>
                                <input
                                    type="text"
                                    name="pr_esi_number"
                                    value={bankDetails.pr_esi_number || ''}
                                    onChange={handleBankDetailsChange}
                                    maxLength={17}
                                    className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors.pr_esi_number ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                    placeholder="e.g., 12345678901234567"
                                />
                                {errors.pr_esi_number && <p className="text-red-500 text-xs mt-1 font-semibold">{errors.pr_esi_number}</p>}
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    PF Account Number
                                </label>
                                <input
                                    type="text"
                                    name="pr_pf_number"
                                    value={bankDetails.pr_pf_number || ''}
                                    onChange={handleBankDetailsChange}
                                    maxLength={26}
                                    className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent uppercase ${errors.pr_pf_number ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                    placeholder="e.g., TN/MAS/1234567/000/1234567"
                                />
                                {errors.pr_pf_number && <p className="text-red-500 text-xs mt-1 font-semibold">{errors.pr_pf_number}</p>}
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                    PF UAN Number
                                </label>
                                <input
                                    type="text"
                                    name="pr_pf_uan_number"
                                    value={bankDetails.pr_pf_uan_number || ''}
                                    onChange={handleBankDetailsChange}
                                    maxLength={12}
                                    className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors.pr_pf_uan_number ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                    placeholder="e.g., 100123456789"
                                />
                                {errors.pr_pf_uan_number && <p className="text-red-500 text-xs mt-1 font-semibold">{errors.pr_pf_uan_number}</p>}
                            </div>
                        </div>
                    </div>
                </div>

                {/* Step 6: Salary Details */}
                <div id="edit-step-6" className={`bg-white border border-gray-300 shadow-sm rounded-lg overflow-hidden scroll-mt-1 ${viewMode === 'steps' && currentStep !== 6 ? 'hidden' : ''}`}>
                    <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                        <svg className="w-4 h-4 text-gray-800" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h18M7 15h1m4 0h1m-7 4h12a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" /></svg>
                        <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">7. Salary & Statutory Details</h3>
                    </div>
                    <div className="p-4 space-y-6">
                        <SalaryStructureForm
                            ref={salaryStructureRef}
                            employeeId={id}
                            companyId={employee.pr_company_id}
                            companies={companies}
                            salaryType={employee.pr_salary_type}
                            employeeType={employee.pr_employee_type}
                            isDriver={employee.pr_employee_type === 'DRIVER' || employee.pr_salary_type === 'TRIP'}
                            onSalaryTypeChange={(newType) => {
                                setEmployee(prev => ({ ...prev, pr_salary_type: newType }));
                            }}
                            showSaveButton={false}
                            showHistory={employee.pr_employee_type !== 'DRIVER' && employee.pr_salary_type !== 'TRIP'}
                            showHeader={false}
                            onChange={({ formData }) => {
                                setSalaryDetails(formData);
                            }}
                        />

                        {/* Total Hours & Half-Day Salary Calculation Section */}
                        <div className="bg-white border border-gray-200 rounded-xl p-5">
                            <h3 className="text-sm font-bold text-gray-800 mb-3 flex items-center gap-2">
                                <svg className="w-4 h-4 text-purple-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                                Total Hours & Half-Day Salary Calculation (Employee-wise)
                            </h3>
                            <div className="space-y-4">
                                <div className="flex items-center gap-2">
                                    <input
                                        type="checkbox"
                                        id="pr_enable_custom_hours_salary_edit"
                                        name="pr_enable_custom_hours_salary"
                                        checked={!!employee.pr_enable_custom_hours_salary}
                                        onChange={(e) => {
                                            const checked = e.target.checked;
                                            setEmployee((prev: any) => ({
                                                ...prev,
                                                pr_enable_custom_hours_salary: checked,
                                                ...(checked ? {} : {
                                                    pr_auto_half_day_enabled: false,
                                                    pr_custom_min_work_hours: '',
                                                    pr_custom_work_interval_minutes: '',
                                                    pr_more_than_half_day_hours: '',
                                                }),
                                            }));
                                        }}
                                        className="w-4 h-4 text-purple-600 rounded cursor-pointer focus:ring-purple-500"
                                    />
                                    <label htmlFor="pr_enable_custom_hours_salary_edit" className="text-xs font-bold text-gray-800 cursor-pointer">
                                        Calculate Salary based on Total Work Hours (Check-In to Check-Out)
                                    </label>
                                </div>

                                {employee.pr_enable_custom_hours_salary && (
                                    <div className="space-y-4 pt-3 border-t border-gray-100">
                                        <div className="flex items-center gap-2 bg-purple-50/50 p-2.5 rounded-lg border border-purple-100">
                                            <input
                                                type="checkbox"
                                                id="pr_auto_half_day_enabled_edit"
                                                name="pr_auto_half_day_enabled"
                                                checked={!!employee.pr_auto_half_day_enabled}
                                                onChange={(e) => setEmployee(prev => ({ ...prev, pr_auto_half_day_enabled: e.target.checked }))}
                                                className="w-4 h-4 text-purple-600 rounded cursor-pointer focus:ring-purple-500"
                                            />
                                            <label htmlFor="pr_auto_half_day_enabled_edit" className="text-xs font-bold text-purple-900 cursor-pointer">
                                                ⚡ Auto Dynamic Half-Day (50% of active shift duration / Full Day Working Hours)
                                            </label>
                                        </div>

                                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                            <div>
                                                <label className="block text-xs font-bold text-gray-700 mb-1">
                                                    Minimum Work Hours (Initial Threshold)
                                                </label>
                                                <input
                                                    type="number"
                                                    step="0.01"
                                                    min="0"
                                                    name="pr_custom_min_work_hours"
                                                    value={employee.pr_custom_min_work_hours ?? ''}
                                                    onFocus={(e) => {
                                                        if (e.target.value === '0' || e.target.value === '0.00' || e.target.value === '0.01') e.target.select();
                                                    }}
                                                    onChange={handleEmployeeChange}
                                                    placeholder="0.00"
                                                    className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-sm font-semibold text-gray-900 outline-none focus:ring-2 focus:ring-purple-500"
                                                />
                                                <p className="text-[10px] text-gray-500 mt-1">Initial minimum work hours required before calculation starts (e.g. 1 hour)</p>
                                            </div>

                                            <div>
                                                <label className="block text-xs font-bold text-gray-700 mb-1">
                                                    Incremental Work Step Interval (Minutes)
                                                </label>
                                                <input
                                                    type="number"
                                                    min="0"
                                                    name="pr_custom_work_interval_minutes"
                                                    value={employee.pr_custom_work_interval_minutes ?? ''}
                                                    onFocus={(e) => {
                                                        if (e.target.value === '0') e.target.select();
                                                    }}
                                                    onChange={handleEmployeeChange}
                                                    placeholder="e.g. 15, 30, or 60"
                                                    className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-sm font-semibold text-gray-900 outline-none focus:ring-2 focus:ring-purple-500"
                                                />
                                                <p className="text-[10px] text-gray-500 mt-1">After minimum work hours, salary is calculated for every completed step interval (e.g. 15/30/60m)</p>
                                            </div>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                </div>

                {/* STEP 8: Face Templates & Biometric Enrolment */}
                <div id="edit-step-7" className={`bg-white border border-gray-300 shadow-sm rounded-lg overflow-hidden ${viewMode === 'steps' && currentStep !== 7 ? 'hidden' : ''}`}>
                    <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center justify-between flex-wrap gap-2">
                        <div className="flex items-center gap-1.5">
                            <ScanFace className="w-4 h-4 text-purple-700" />
                            <h2 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">8. Face Templates &amp; Biometric Enrolment</h2>
                        </div>
                        {faceTemplates.length > 0 && (
                            <button
                                type="button"
                                onClick={() => {
                                    setTargetDeleteTemplateId(null);
                                    setShowDeleteFaceModal(true);
                                }}
                                className="px-3 py-1 bg-red-600 hover:bg-red-700 text-white rounded text-xs font-bold transition-colors flex items-center gap-1 shadow-xs cursor-pointer"
                            >
                                <Trash2 size={13} /> Clear / Delete All Face Templates
                            </button>
                        )}
                    </div>

                    <div className="p-4 space-y-4">
                        {/* Status Summary Cards */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
                            <div className="p-3 bg-gray-50 border border-gray-200 rounded-lg flex items-center gap-3">
                                <div className={`p-2.5 rounded-full ${faceTemplates.length > 0 ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>
                                    <ScanFace className="w-5 h-5" />
                                </div>
                                <div>
                                    <div className="text-[11px] font-bold text-gray-500 uppercase">Enrollment Status</div>
                                    <div className={`text-sm font-bold ${faceTemplates.length > 0 ? 'text-emerald-700' : 'text-amber-700'}`}>
                                        {faceTemplates.length > 0 ? '✓ Enrolled' : 'Not Enrolled'}
                                    </div>
                                </div>
                            </div>

                            <div className="p-3 bg-gray-50 border border-gray-200 rounded-lg flex items-center gap-3">
                                <div className="p-2.5 rounded-full bg-blue-100 text-blue-700">
                                    <Camera className="w-5 h-5" />
                                </div>
                                <div>
                                    <div className="text-[11px] font-bold text-gray-500 uppercase">Captured Face Poses</div>
                                    <div className="text-sm font-bold text-gray-900">
                                        {faceTemplates.length} Poses Stored
                                    </div>
                                </div>
                            </div>

                            <div className="p-3 bg-gray-50 border border-gray-200 rounded-lg flex items-center gap-3">
                                <div className="p-2.5 rounded-full bg-purple-100 text-purple-700">
                                    <ShieldCheck className="w-5 h-5" />
                                </div>
                                <div>
                                    <div className="text-[11px] font-bold text-gray-500 uppercase">Model Architecture</div>
                                    <div className="text-xs font-bold text-gray-900">
                                        {faceTemplates[0]?.model_version || 'ArcFace 512-d'}
                                    </div>
                                </div>
                            </div>

                            <div className="p-3 bg-gray-50 border border-gray-200 rounded-lg flex items-center gap-3">
                                <div className="p-2.5 rounded-full bg-indigo-100 text-indigo-700">
                                    <Clock className="w-5 h-5" />
                                </div>
                                <div>
                                    <div className="text-[11px] font-bold text-gray-500 uppercase">Last Enrolled Date</div>
                                    <div className="text-xs font-bold text-gray-900">
                                        {faceTemplates[0]?.created_at ? formatDateForDisplay(faceTemplates[0].created_at) : '-'}
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* Face Poses List Table */}
                        {faceTemplates.length === 0 ? (
                            <div className="p-6 bg-gray-50 border border-dashed border-gray-300 rounded-lg text-center">
                                <ScanFace className="w-10 h-10 text-gray-400 mx-auto mb-2" />
                                <p className="text-sm font-bold text-gray-700 mb-1">No Face Templates Found</p>
                                <p className="text-xs text-gray-500">This employee does not have face templates enrolled in the biometric system yet.</p>
                            </div>
                        ) : (
                            <div className="border border-gray-300 rounded-lg overflow-hidden">
                                <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex justify-between items-center">
                                    <h4 className="text-xs font-bold text-gray-800 uppercase">Enrolled Face Poses ({faceTemplates.length})</h4>
                                </div>
                                <div className="overflow-x-auto">
                                    <table className="w-full text-left text-xs border-collapse">
                                        <thead className="bg-gray-50 text-gray-700 uppercase font-bold border-b border-gray-300">
                                            <tr>
                                                <th className="px-3.5 py-2 border-r border-gray-300">Pose Label</th>
                                                <th className="px-3.5 py-2 border-r border-gray-300">Template ID</th>
                                                <th className="px-3.5 py-2 border-r border-gray-300 text-center">Quality Score</th>
                                                <th className="px-3.5 py-2 border-r border-gray-300">Model Version</th>
                                                <th className="px-3.5 py-2 border-r border-gray-300">Captured At</th>
                                                <th className="px-3.5 py-2 text-center">Action</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-gray-200 font-medium">
                                            {faceTemplates.map((ft: any, idx: number) => (
                                                <tr key={ft.template_id || idx} className="hover:bg-gray-50">
                                                    <td className="px-3.5 py-2 border-r border-gray-300 font-bold text-gray-900 uppercase">
                                                        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-purple-50 text-purple-700 border border-purple-200">
                                                            <Camera size={12} /> {ft.pose_label || `Pose #${idx + 1}`}
                                                        </span>
                                                    </td>
                                                    <td className="px-3.5 py-2 border-r border-gray-300 font-mono text-[11px] text-gray-600">
                                                        {ft.template_id}
                                                    </td>
                                                    <td className="px-3.5 py-2 border-r border-gray-300 text-center font-bold text-gray-800">
                                                        {ft.quality_score != null ? `${(ft.quality_score * (ft.quality_score <= 1 ? 100 : 1)).toFixed(1)}%` : 'Pass'}
                                                    </td>
                                                    <td className="px-3.5 py-2 border-r border-gray-300 text-gray-700">
                                                        {ft.model_version || 'ArcFace'}
                                                    </td>
                                                    <td className="px-3.5 py-2 border-r border-gray-300 text-gray-700">
                                                        {formatDateForDisplay(ft.created_at) || '-'}
                                                    </td>
                                                    <td className="px-3.5 py-2 text-center">
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setTargetDeleteTemplateId(ft.template_id);
                                                                setShowDeleteFaceModal(true);
                                                            }}
                                                            className="px-2 py-1 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 rounded text-xs font-bold transition-colors inline-flex items-center gap-1 cursor-pointer"
                                                            title="Delete this single pose template"
                                                        >
                                                            <Trash2 size={12} /> Delete
                                                        </button>
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* Submit & Step Navigation Action Bar - Fixed Above Footer */}
            <EmployeeBottomActionBar>
                <button
                    type="button"
                    data-enter-skip="true"
                    onClick={() => router.push(getEmployeeMasterReturnUrl())}
                    className="px-4 sm:px-5 py-2 bg-gray-100 text-gray-700 rounded-lg font-semibold hover:bg-gray-200 transition-all text-xs sm:text-sm cursor-pointer shrink-0"
                >
                    Cancel
                </button>

                {viewMode === 'steps' && (
                    <div className="flex flex-wrap items-center justify-center gap-2 sm:gap-3">
                        <button
                            type="button"
                            data-enter-skip="true"
                            disabled={currentStep === 0}
                            onClick={() => {
                                isClickScrolling.current = true;
                                setCurrentStep(prev => Math.max(0, prev - 1));
                            }}
                            className="px-3 sm:px-4 py-2 bg-white border border-gray-300 hover:bg-gray-50 disabled:opacity-40 text-gray-800 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 shadow-xs cursor-pointer disabled:cursor-not-allowed"
                        >
                            ← Previous Step
                        </button>
                        <span className="text-xs font-bold text-purple-700 bg-purple-50 px-3 sm:px-3.5 py-1.5 rounded-full border border-purple-200 shadow-xs whitespace-nowrap">
                            Step {currentStep + 1} of {steps.length}: {steps[currentStep]}
                        </span>
                        {stepSavedMessage && (
                            <span className="text-xs font-bold text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-full border border-emerald-200 shadow-xs">
                                ✓ {stepSavedMessage}
                            </span>
                        )}
                        <button
                            type="button"
                            disabled={currentStep === steps.length - 1 || saving}
                            onClick={handleSaveAndNext}
                            className="px-4 sm:px-5 py-2 bg-purple-600 hover:bg-purple-700 text-white disabled:opacity-40 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 shadow-xs cursor-pointer disabled:cursor-not-allowed"
                        >
                            {saving ? 'Saving...' : 'Save & Next →'}
                        </button>
                    </div>
                )}

                <button
                    type="button"
                    onClick={(e) => handleSubmit(e, true, false, true)}
                    disabled={loading || saving}
                    className={`px-5 sm:px-8 py-2 sm:py-2.5 bg-gradient-to-r from-purple-600 to-blue-600 text-white rounded-lg font-bold hover:from-purple-700 hover:to-blue-700 transition-all shadow-md text-xs sm:text-sm disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2 shrink-0 ${(loading || saving) ? 'cursor-not-allowed' : 'cursor-pointer'}`}
                >
                    {saving ? 'Updating Employee...' : 'Save All Changes'}
                </button>
            </EmployeeBottomActionBar>

            {/* Edit Permission Modal */}
            {editPermissionModal.isOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm px-4">
                    <div className="bg-white rounded-xl shadow-xl w-full max-w-lg overflow-hidden animate-in fade-in zoom-in duration-200">
                        <div className="p-4 border-b flex justify-between items-center bg-gray-50">
                            <h3 className="font-bold text-gray-800 flex items-center gap-2">
                                <svg className="w-5 h-5 text-purple-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                                </svg>
                                Edit Permission Record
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

            {/* Edit Transfer Modal */}
            {editTransferModal.isOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm px-4">
                    <div className="bg-white rounded-xl shadow-xl w-full max-w-lg overflow-hidden animate-in fade-in zoom-in duration-200">
                        <div className="p-4 border-b flex justify-between items-center bg-gray-50">
                            <h3 className="font-bold text-gray-800 flex items-center gap-2">
                                <svg className="w-5 h-5 text-purple-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                                </svg>
                                Edit Transfer Record
                            </h3>
                            <button
                                onClick={() => setEditTransferModal((prev: any) => ({ ...prev, isOpen: false }))}
                                className="text-gray-400 hover:text-gray-600 transition-colors"
                            >
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                            </button>
                        </div>
                        <form onSubmit={handleUpdateTransfer} className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
                            <div>
                                <label className="block text-sm font-semibold text-gray-700 mb-1">Target Department <span className="text-red-500">*</span></label>
                                <select
                                    required
                                    value={editTransferModal.toDepartmentId}
                                    onChange={e => setEditTransferModal({
                                        ...editTransferModal,
                                        toDepartmentId: e.target.value,
                                        toDesignationId: "",
                                        pr_subcategory_id: ""
                                    })}
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500"
                                >
                                    <option value="">Select Department</option>
                                    {departments.map((d: any) => <option key={d.pr_department_id} value={d.pr_department_id}>{d.pr_department_name}</option>)}
                                </select>
                            </div>

                            <div>
                                <label className="block text-sm font-semibold text-gray-700 mb-1">Target Sub Department <span className="text-gray-400 font-normal">(Optional)</span></label>
                                <select
                                    value={editTransferModal.pr_subcategory_id}
                                    onChange={e => setEditTransferModal({ ...editTransferModal, pr_subcategory_id: e.target.value })}
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500"
                                    disabled={!editTransferModal.toDepartmentId}
                                >
                                    <option value="">Select Sub Department</option>
                                    {editTransferSubdepartments.map((sub: any) => <option key={sub.pr_subcategory_id} value={sub.pr_subcategory_id}>{sub.pr_subcategory_name}</option>)}
                                </select>
                            </div>

                            <div>
                                <label className="block text-sm font-semibold text-gray-700 mb-1">Target Designation <span className="text-gray-400 font-normal">(Optional)</span></label>
                                <select
                                    value={editTransferModal.toDesignationId}
                                    onChange={e => setEditTransferModal({ ...editTransferModal, toDesignationId: e.target.value })}
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500"
                                    disabled={!editTransferModal.toDepartmentId}
                                >
                                    <option value="">Select Designation</option>
                                    {editTransferDesignations.map((d: any) => <option key={d.pr_designation_id} value={d.pr_designation_id}>{d.pr_designation_name}</option>)}
                                </select>
                            </div>

                            <div>
                                <label className="block text-sm font-semibold text-gray-700 mb-1">Target Shift <span className="text-red-500">*</span></label>
                                <select
                                    required
                                    value={editTransferModal.toShiftId}
                                    onChange={e => setEditTransferModal({ ...editTransferModal, toShiftId: e.target.value })}
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500"
                                >
                                    <option value="">Select Shift</option>
                                    {shifts.map((s: any) => <option key={s.pr_shift_id} value={s.pr_shift_id}>{s.pr_shift_name}</option>)}
                                </select>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-sm font-semibold text-gray-700 mb-1">Transfer Date <span className="text-red-500">*</span></label>
                                    <input
                                        type="date"
                                        required
                                        min="1900-01-01"
                                        max="9999-12-31"
                                        value={editTransferModal.transferDate}
                                        onChange={e => setEditTransferModal({ ...editTransferModal, transferDate: e.target.value })}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 bg-white"
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-semibold text-gray-700 mb-1">End Date <span className="text-gray-400 font-normal">(Optional)</span></label>
                                    <input
                                        type="date"
                                        min="1900-01-01"
                                        max="9999-12-31"
                                        value={editTransferModal.transferToDate}
                                        onChange={e => setEditTransferModal({ ...editTransferModal, transferToDate: e.target.value })}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 bg-white"
                                    />
                                </div>
                            </div>

                            <div>
                                <label className="block text-sm font-semibold text-gray-700 mb-1">Reason <span className="text-gray-400 font-normal">(Optional)</span></label>
                                <textarea
                                    value={editTransferModal.reason}
                                    onChange={e => setEditTransferModal({ ...editTransferModal, reason: e.target.value })}
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 bg-white"
                                    rows={2}
                                    placeholder="Enter reason for transfer..."
                                />
                            </div>

                            <div className="pt-4 border-t flex justify-end gap-3">
                                <button
                                    type="button"
                                    onClick={() => setEditTransferModal((prev: any) => ({ ...prev, isOpen: false }))}
                                    className="px-4 py-2 border border-gray-300 rounded-lg text-gray-700 font-semibold hover:bg-gray-50 transition-colors"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className="px-4 py-2 bg-purple-600 text-white rounded-lg font-semibold hover:bg-purple-700 transition-colors"
                                >
                                    Save Changes
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Quick Add Modal */}
            {quickAddModal.isOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm px-4">
                    <div className="bg-white rounded-xl shadow-xl w-full max-w-md overflow-hidden animate-in fade-in zoom-in duration-200">
                        <div className="p-4 border-b flex justify-between items-center bg-gray-50">
                            <h3 className="font-semibold text-gray-800">
                                Add New {quickAddModal.type === 'DEPARTMENT' ? 'Department' : quickAddModal.type === 'SUBDEPARTMENT' ? 'Sub Department' : quickAddModal.type === 'DESIGNATION' ? 'Designation' : quickAddModal.type === 'EMPLOYMENT_STATUS' ? 'Employment Status' : 'Permission Type'}
                            </h3>
                            <button
                                onClick={() => setQuickAddModal({ isOpen: false, type: 'DEPARTMENT', name: '', code: '', description: '', levelNo: '', maxMinutes: '0', maxCount: '0' })}
                                className="text-gray-400 hover:text-gray-600 transition-colors"
                            >
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                            </button>
                        </div>
                        <form onSubmit={handleQuickAdd} className="p-4 space-y-4">
                            {quickAddModal.type === 'PERMISSION_TYPE' && (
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
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none uppercase"
                                        placeholder="e.g. SL"
                                    />
                                </div>
                            )}

                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">
                                    {quickAddModal.type === 'EMPLOYMENT_STATUS' ? 'Status Name' : 'Name'} <span className="text-red-500">*</span>
                                </label>
                                <input
                                    type="text"
                                    required
                                    autoFocus={quickAddModal.type === 'DESIGNATION' || quickAddModal.type === 'DEPARTMENT' || quickAddModal.type === 'SUBDEPARTMENT' || quickAddModal.type === 'EMPLOYMENT_STATUS'}
                                    value={quickAddModal.name}
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        setQuickAddModal(prev => ({
                                            ...prev,
                                            name: val,
                                            code: prev.type === 'EMPLOYMENT_STATUS' && (!prev.code || prev.code === prev.name.toUpperCase().replace(/\s+/g, '_').replace(/[^A-Z0-9_]/g, ''))
                                                ? val.toUpperCase().replace(/\s+/g, '_').replace(/[^A-Z0-9_]/g, '')
                                                : prev.code
                                        }));
                                    }}
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none"
                                    placeholder={quickAddModal.type === 'DEPARTMENT' ? "Enter department name" : quickAddModal.type === 'SUBDEPARTMENT' ? "Enter sub department name" : quickAddModal.type === 'DESIGNATION' ? "Enter designation name" : quickAddModal.type === 'EMPLOYMENT_STATUS' ? "e.g. Probation, Notice Period" : "Enter permission name (e.g. Short Leave)"}
                                />
                            </div>

                            {quickAddModal.type === 'EMPLOYMENT_STATUS' && (
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">
                                        Status Code <span className="text-xs text-gray-400 font-normal">(Optional uppercase code)</span>
                                    </label>
                                    <input
                                        type="text"
                                        value={quickAddModal.code}
                                        onChange={(e) => setQuickAddModal(prev => ({ ...prev, code: e.target.value.toUpperCase().replace(/\s+/g, '_').replace(/[^A-Z0-9_]/g, '') }))}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none uppercase font-mono text-sm"
                                        placeholder="e.g. PROBATION"
                                    />
                                </div>
                            )}

                            {(quickAddModal.type === 'DEPARTMENT' || quickAddModal.type === 'SUBDEPARTMENT' || quickAddModal.type === 'EMPLOYMENT_STATUS') && (
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">
                                        Description
                                    </label>
                                    <textarea
                                        value={quickAddModal.description}
                                        onChange={(e) => setQuickAddModal(prev => ({ ...prev, description: e.target.value }))}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none min-h-[80px]"
                                        placeholder="Optional description"
                                    />
                                </div>
                            )}

                            {quickAddModal.type === 'DESIGNATION' && (
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">
                                        Level Number
                                    </label>
                                    <input
                                        type="number"
                                        value={quickAddModal.levelNo}
                                        onChange={(e) => setQuickAddModal(prev => ({ ...prev, levelNo: e.target.value }))}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none"
                                        placeholder="Optional level (e.g. 1)"
                                    />
                                </div>
                            )}

                            {quickAddModal.type === 'PERMISSION_TYPE' && (
                                <div className="grid grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">
                                            Max Minutes/Month
                                        </label>
                                        <input
                                            type="number"
                                            value={quickAddModal.maxMinutes}
                                            onChange={(e) => setQuickAddModal(prev => ({ ...prev, maxMinutes: e.target.value }))}
                                            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none"
                                            placeholder="0"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">
                                            Max Count/Month
                                        </label>
                                        <input
                                            type="number"
                                            value={quickAddModal.maxCount}
                                            onChange={(e) => setQuickAddModal(prev => ({ ...prev, maxCount: e.target.value }))}
                                            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none"
                                            placeholder="0"
                                        />
                                    </div>
                                </div>
                            )}

                            <div className="flex gap-3 justify-end mt-6">
                                <button
                                    type="button"
                                    onClick={() => setQuickAddModal({ isOpen: false, type: 'DEPARTMENT', name: '', code: '', description: '', levelNo: '', maxMinutes: '0', maxCount: '0' })}
                                    className="px-4 py-2 text-gray-600 bg-gray-100 rounded-lg hover:bg-gray-200 transition-colors font-medium"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className="px-4 py-2 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition-colors font-medium"
                                >
                                    Add
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Quick Add Leave Type Modal */}
            {quickAddLeaveModal.isOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm px-4">
                    <div className="bg-white rounded-xl shadow-xl w-full max-w-md overflow-hidden animate-in fade-in zoom-in duration-200">
                        <div className="p-4 border-b flex justify-between items-center bg-gray-50">
                            <h3 className="font-semibold text-gray-800">
                                Add New Leave Type
                            </h3>
                            <button
                                onClick={() => setQuickAddLeaveModal(prev => ({ ...prev, isOpen: false }))}
                                className="text-gray-400 hover:text-gray-600 transition-colors"
                            >
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                            </button>
                        </div>
                        <form onSubmit={handleQuickAddLeaveType} className="p-4 space-y-4">
                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">
                                    Leave Code <span className="text-red-500">*</span>
                                </label>
                                <input
                                    type="text"
                                    required
                                    autoFocus
                                    value={quickAddLeaveModal.code}
                                    onChange={(e) => setQuickAddLeaveModal(prev => ({ ...prev, code: e.target.value }))}
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none uppercase"
                                    placeholder="e.g. AL"
                                />
                            </div>

                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">
                                    Leave Name <span className="text-red-500">*</span>
                                </label>
                                <input
                                    type="text"
                                    required
                                    value={quickAddLeaveModal.name}
                                    onChange={(e) => setQuickAddLeaveModal(prev => ({ ...prev, name: e.target.value }))}
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none"
                                    placeholder="e.g. Annual Leave"
                                />
                            </div>

                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">
                                    Max Allocated per Year
                                </label>
                                <input
                                    type="number"
                                    value={quickAddLeaveModal.maxPerYear}
                                    onChange={(e) => setQuickAddLeaveModal(prev => ({ ...prev, maxPerYear: e.target.value }))}
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none"
                                    placeholder="0"
                                    min="0"
                                />
                            </div>

                            <div className="grid grid-cols-1 gap-2 bg-gray-50 p-3 rounded-lg border border-gray-200">
                                <div className="flex items-center gap-2">
                                    <input
                                        type="checkbox"
                                        id="quick_leave_is_paid"
                                        checked={quickAddLeaveModal.isPaid === 1}
                                        onChange={(e) => setQuickAddLeaveModal(prev => ({ ...prev, isPaid: e.target.checked ? 1 : 0 }))}
                                        className="w-4 h-4 rounded text-purple-600 focus:ring-purple-500"
                                    />
                                    <label htmlFor="quick_leave_is_paid" className="text-sm font-medium text-gray-700 cursor-pointer">Paid Leave</label>
                                </div>

                                <div className="flex items-center gap-2">
                                    <input
                                        type="checkbox"
                                        id="quick_leave_carry_forward"
                                        checked={quickAddLeaveModal.carryForwardAllowed === 1}
                                        onChange={(e) => setQuickAddLeaveModal(prev => ({ ...prev, carryForwardAllowed: e.target.checked ? 1 : 0 }))}
                                        className="w-4 h-4 rounded text-purple-600 focus:ring-purple-500"
                                    />
                                    <label htmlFor="quick_leave_carry_forward" className="text-sm font-medium text-gray-700 cursor-pointer">Carry Forward Allowed</label>
                                </div>

                                <div className="flex items-center gap-2">
                                    <input
                                        type="checkbox"
                                        id="quick_leave_requires_approval"
                                        checked={quickAddLeaveModal.requiresApproval === 1}
                                        onChange={(e) => setQuickAddLeaveModal(prev => ({ ...prev, requiresApproval: e.target.checked ? 1 : 0 }))}
                                        className="w-4 h-4 rounded text-purple-600 focus:ring-purple-500"
                                    />
                                    <label htmlFor="quick_leave_requires_approval" className="text-sm font-medium text-gray-700 cursor-pointer">Requires Approval</label>
                                </div>

                                <div className="flex items-center gap-2">
                                    <input
                                        type="checkbox"
                                        id="quick_leave_is_active"
                                        checked={quickAddLeaveModal.isActive === 1}
                                        onChange={(e) => setQuickAddLeaveModal(prev => ({ ...prev, isActive: e.target.checked ? 1 : 0 }))}
                                        className="w-4 h-4 rounded text-purple-600 focus:ring-purple-500"
                                    />
                                    <label htmlFor="quick_leave_is_active" className="text-sm font-medium text-gray-700 cursor-pointer">Active Status</label>
                                </div>
                            </div>

                            <div className="flex gap-3 justify-end mt-6">
                                <button
                                    type="button"
                                    onClick={() => setQuickAddLeaveModal(prev => ({ ...prev, isOpen: false }))}
                                    className="px-4 py-2 text-gray-600 bg-gray-100 rounded-lg hover:bg-gray-200 transition-colors font-medium"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className="px-4 py-2 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition-colors font-medium shadow-md"
                                >
                                    Save & Add
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Quick Add Shift Modal */}
            {quickAddShiftModal.isOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm px-4">
                    <div className="bg-white rounded-xl shadow-xl w-full max-w-md overflow-hidden animate-in fade-in zoom-in duration-200">
                        <div className="p-4 border-b flex justify-between items-center bg-gray-50">
                            <h3 className="font-semibold text-gray-800">
                                Add New Shift
                            </h3>
                            <button
                                onClick={() => setQuickAddShiftModal(prev => ({ ...prev, isOpen: false }))}
                                className="text-gray-400 hover:text-gray-600 transition-colors"
                            >
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                            </button>
                        </div>
                        <form onSubmit={handleQuickAddShift} className="p-4 space-y-4 text-left">
                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">
                                    Shift Name <span className="text-red-500">*</span>
                                </label>
                                <input
                                    type="text"
                                    required
                                    autoFocus
                                    value={quickAddShiftModal.name}
                                    onChange={(e) => setQuickAddShiftModal(prev => ({ ...prev, name: e.target.value }))}
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none text-sm"
                                    placeholder="e.g. Morning Shift"
                                />
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">
                                        Start Time <span className="text-red-500">*</span>
                                    </label>
                                    <input
                                        type="time"
                                        required
                                        value={quickAddShiftModal.startTime}
                                        onChange={(e) => {
                                            const val = e.target.value;
                                            setQuickAddShiftModal(prev => {
                                                const isNight = prev.endTime ? prev.endTime < val : prev.isNightShift;
                                                return { ...prev, startTime: val, isNightShift: isNight };
                                            });
                                        }}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none text-sm"
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">
                                        End Time <span className="text-red-500">*</span>
                                    </label>
                                    <input
                                        type="time"
                                        required
                                        value={quickAddShiftModal.endTime}
                                        onChange={(e) => {
                                            const val = e.target.value;
                                            setQuickAddShiftModal(prev => {
                                                const isNight = prev.startTime ? val < prev.startTime : prev.isNightShift;
                                                return { ...prev, endTime: val, isNightShift: isNight };
                                            });
                                        }}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none text-sm"
                                    />
                                </div>
                            </div>

                            <div className="grid grid-cols-3 gap-2">
                                <div>
                                    <label className="block text-xs font-medium text-gray-700 mb-1">
                                        Grace In (m)
                                    </label>
                                    <input
                                        type="number"
                                        value={quickAddShiftModal.graceIn}
                                        onChange={(e) => setQuickAddShiftModal(prev => ({ ...prev, graceIn: e.target.value }))}
                                        className="w-full px-2 py-1.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none text-sm"
                                        min="0"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-medium text-gray-700 mb-1">
                                        Grace Out (m)
                                    </label>
                                    <input
                                        type="number"
                                        value={quickAddShiftModal.graceOut}
                                        onChange={(e) => setQuickAddShiftModal(prev => ({ ...prev, graceOut: e.target.value }))}
                                        className="w-full px-2 py-1.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none text-sm"
                                        min="0"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-medium text-gray-700 mb-1">
                                        Break (m)
                                    </label>
                                    <input
                                        type="number"
                                        value={quickAddShiftModal.breakMinutes}
                                        onChange={(e) => setQuickAddShiftModal(prev => ({ ...prev, breakMinutes: e.target.value }))}
                                        className="w-full px-2 py-1.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none text-sm"
                                        min="0"
                                    />
                                </div>
                            </div>

                            <div className="grid grid-cols-2 gap-2 bg-gray-50 p-3 rounded-lg border border-gray-200">
                                <div className="flex items-center gap-2">
                                    <input
                                        type="checkbox"
                                        id="quick_shift_night"
                                        checked={quickAddShiftModal.isNightShift}
                                        onChange={(e) => setQuickAddShiftModal(prev => ({ ...prev, isNightShift: e.target.checked }))}
                                        disabled={!!(quickAddShiftModal.startTime && quickAddShiftModal.endTime && quickAddShiftModal.endTime < quickAddShiftModal.startTime)}
                                        className="w-4 h-4 rounded text-blue-600 focus:ring-blue-500 cursor-pointer"
                                    />
                                    <label htmlFor="quick_shift_night" className="text-sm font-medium text-gray-700 cursor-pointer">Night Shift</label>
                                </div>

                                <div className="flex items-center gap-2">
                                    <input
                                        type="checkbox"
                                        id="quick_shift_active"
                                        checked={quickAddShiftModal.isActive}
                                        onChange={(e) => setQuickAddShiftModal(prev => ({ ...prev, isActive: e.target.checked }))}
                                        className="w-4 h-4 rounded text-blue-600 focus:ring-blue-500 cursor-pointer"
                                    />
                                    <label htmlFor="quick_shift_active" className="text-sm font-medium text-gray-700 cursor-pointer">Active</label>
                                </div>
                            </div>

                            {quickAddShiftModal.startTime && quickAddShiftModal.endTime && quickAddShiftModal.endTime < quickAddShiftModal.startTime && (
                                <p className="text-[10px] text-blue-600 font-bold uppercase tracking-wider text-center bg-blue-50 py-1 rounded">Auto-detected: Night Shift</p>
                            )}

                            <div className="flex gap-3 justify-end mt-6">
                                <button
                                    type="button"
                                    onClick={() => setQuickAddShiftModal(prev => ({ ...prev, isOpen: false }))}
                                    className="px-4 py-2 text-gray-600 bg-gray-100 rounded-lg hover:bg-gray-200 transition-colors font-medium font-semibold"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-medium shadow-md font-semibold"
                                >
                                    Save & Select
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
            {editingLeave && (
                <div
                    className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-backdrop-fade-in"
                    style={{ backgroundColor: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(2px)' }}
                >
                    <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg overflow-hidden animate-modal-fade-in border border-gray-100">
                        <div className="bg-gradient-to-r from-blue-50 to-indigo-50 px-6 py-5 border-b border-gray-200 flex justify-between items-center">
                            <h3 className="text-xl font-bold text-gray-800">Edit Leave Request</h3>
                            <button onClick={() => setEditingLeave(null)} className="text-gray-400 hover:text-gray-600 transition-colors p-1 rounded-lg hover:bg-gray-200/50">
                                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                </svg>
                            </button>
                        </div>
                        <div className="p-6 space-y-5 bg-white">
                            <div>
                                <label className="block text-sm font-semibold text-gray-700 mb-1.5">Status</label>
                                <select
                                    value={editLeaveData.pr_status}
                                    onChange={(e) => setEditLeaveData({ ...editLeaveData, pr_status: e.target.value })}
                                    className="w-full px-4 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm font-medium focus:ring-2 focus:ring-blue-500 outline-none transition-all hover:border-blue-400"
                                >
                                    <option value="PENDING">Pending</option>
                                    <option value="APPROVED">Approved</option>
                                    <option value="REJECTED">Rejected</option>
                                </select>
                            </div>
                            <div className="border-t border-gray-100 pt-5">
                                <label className="block text-sm font-semibold text-gray-700 mb-1.5">Leave Duration</label>
                                <select
                                    value={editLeaveData.pr_leave_duration || 'Full Day'}
                                    onChange={(e) => handleEditLeaveDurationChange(e.target.value)}
                                    className="w-full px-4 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm font-medium focus:ring-2 focus:ring-blue-500 outline-none transition-all hover:border-blue-400"
                                >
                                    <option value="Full Day">Full Day</option>
                                    <option value="Morning Half">Morning Half</option>
                                    <option value="Evening Half">Evening Half</option>
                                </select>
                            </div>
                            <div className="grid grid-cols-2 gap-4 border-t border-gray-100 pt-5">
                                <div>
                                    <label className="block text-sm font-semibold text-gray-700 mb-1.5">From Date</label>
                                    <input
                                        type="date"
                                        min="1900-01-01"
                                        max="9999-12-31"
                                        value={editLeaveData.pr_from_date}
                                        onChange={(e) => handleEditFromDateChange(e.target.value)}
                                        className="w-full px-4 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm font-medium focus:ring-2 focus:ring-blue-500 outline-none transition-all hover:border-blue-400"
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-semibold text-gray-700 mb-1.5">To Date</label>
                                    <input
                                        type="date"
                                        min="1900-01-01"
                                        max="9999-12-31"
                                        value={editLeaveData.pr_to_date}
                                        disabled={editLeaveData.pr_leave_duration === 'Morning Half' || editLeaveData.pr_leave_duration === 'Evening Half'}
                                        onChange={(e) => handleEditToDateChange(e.target.value)}
                                        className="w-full px-4 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm font-medium focus:ring-2 focus:ring-blue-500 outline-none transition-all hover:border-blue-400 disabled:bg-gray-100 disabled:text-gray-400"
                                    />
                                </div>
                            </div>
                            <div className="bg-blue-50 p-4 rounded-xl border border-blue-100 flex items-center justify-between">
                                <label className="text-sm font-semibold text-blue-900">Computed Duration</label>
                                <div className="text-xl font-bold text-blue-700">
                                    {editLeaveData.pr_total_days} <span className="text-sm font-medium opacity-75">days</span>
                                </div>
                            </div>
                            <div className="flex justify-end gap-3 mt-6 pt-6 border-t border-gray-100">
                                <button type="button" onClick={() => setEditingLeave(null)} className="px-5 py-2.5 font-medium text-gray-700 bg-white border border-gray-300 rounded-xl hover:bg-gray-50 transition-colors shadow-sm">
                                    Cancel
                                </button>
                                <button type="button" onClick={handleSaveEditLeave} disabled={leaveAppSaving} className="px-5 py-2.5 font-medium text-white bg-gradient-to-r from-blue-600 to-indigo-600 rounded-xl hover:from-blue-700 hover:to-indigo-700 transition-all shadow-md hover:shadow-lg disabled:opacity-50 disabled:cursor-not-allowed">
                                    {leaveAppSaving ? 'Saving...' : 'Save Changes'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Bank Type Quick Add Modal */}
            {bankTypeModal.isOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm px-4">
                    <div className="bg-white rounded-xl shadow-xl w-full max-w-sm overflow-hidden animate-in fade-in zoom-in duration-200">
                        <div className="p-4 border-b flex justify-between items-center bg-gray-50">
                            <h3 className="font-semibold text-gray-800">Add New Account Type</h3>
                            <button
                                onClick={() => setBankTypeModal({ isOpen: false, name: '' })}
                                className="text-gray-400 hover:text-gray-600 transition-colors"
                            >
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                            </button>
                        </div>
                        <form onSubmit={async (e) => {
                            e.preventDefault();
                            if (!bankTypeModal.name.trim()) return;
                            try {
                                const res = await fetch('/api/bank-type', {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${localStorage.getItem('auth_token')}` },
                                    body: JSON.stringify({ name: bankTypeModal.name.trim() })
                                });
                                const data = await parseJsonSafely(res);
                                if (data.success) {
                                    await fetchBankTypes();
                                    setBankDetails(prev => ({ ...prev, pr_bank_type: bankTypeModal.name.trim() }));
                                    setBankTypeModal({ isOpen: false, name: '' });
                                    await showAlert('Account Type added successfully', 'success');
                                } else {
                                    await showAlert(data.message || 'Failed to add account type', 'error');
                                }
                            } catch (err) { await showAlert('Error adding account type', 'error'); }
                        }} className="p-4 space-y-4">
                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">
                                    Account Type Name <span className="text-red-500">*</span>
                                </label>
                                <input
                                    type="text"
                                    required
                                    autoFocus
                                    value={bankTypeModal.name}
                                    onChange={(e) => setBankTypeModal(prev => ({ ...prev, name: e.target.value }))}
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none"
                                    placeholder="e.g., HDFC, ICICI"
                                />
                            </div>
                            <div className="flex gap-3 justify-end mt-6">
                                <button
                                    type="button"
                                    onClick={() => setBankTypeModal({ isOpen: false, name: '' })}
                                    className="px-4 py-2 text-gray-600 bg-gray-100 rounded-lg hover:bg-gray-200 transition-colors font-medium"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className="px-4 py-2 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition-colors font-medium shadow-md"
                                >
                                    Add
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
            {/* Delete Face Confirmation Modal */}
            {showDeleteFaceModal && (
                <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
                    <div className="bg-white rounded-lg border border-gray-300 shadow-2xl max-w-md w-full p-5 space-y-4 animate-in zoom-in-95 duration-150">
                        <div className="flex items-center gap-3 text-red-600">
                            <div className="p-3 bg-red-100 rounded-full">
                                <Trash2 className="w-6 h-6" />
                            </div>
                            <div>
                                <h3 className="text-base font-extrabold text-gray-900">
                                    {targetDeleteTemplateId ? 'Delete Face Pose Template?' : 'Delete All Face Templates?'}
                                </h3>
                                <p className="text-xs text-gray-500">This action cannot be undone.</p>
                            </div>
                        </div>

                        <div className="bg-amber-50 border border-amber-200 rounded p-3 text-xs text-amber-800 font-medium">
                            {targetDeleteTemplateId ? (
                                <span>Are you sure you want to delete this face pose template for <strong>{formatEmployeeName(ensureString(employee.pr_first_name), ensureString(employee.pr_middle_name), ensureString(employee.pr_last_name))}</strong>?</span>
                            ) : (
                                <span>Are you sure you want to delete <strong>ALL ({faceTemplates.length}) face templates</strong> for <strong>{formatEmployeeName(ensureString(employee.pr_first_name), ensureString(employee.pr_middle_name), ensureString(employee.pr_last_name))}</strong> (ID: {employee.pr_employee_id})? Biometric face recognition for this employee will be cleared.</span>
                            )}
                        </div>

                        <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-gray-200">
                            <button
                                type="button"
                                disabled={isDeletingFace}
                                onClick={() => {
                                    setShowDeleteFaceModal(false);
                                    setTargetDeleteTemplateId(null);
                                }}
                                className="px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-800 rounded text-xs font-bold transition-colors cursor-pointer"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                disabled={isDeletingFace}
                                onClick={() => handleDeleteFaceTemplates(targetDeleteTemplateId || undefined)}
                                className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded text-xs font-bold transition-colors flex items-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-50"
                            >
                                {isDeletingFace ? (
                                    <>
                                        <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                                        Deleting...
                                    </>
                                ) : (
                                    <>
                                        <Trash2 size={14} /> Confirm &amp; Delete
                                    </>
                                )}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
