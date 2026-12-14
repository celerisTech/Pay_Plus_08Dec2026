'use client';

import React, { useState, useEffect,useCallback,useRef } from 'react';
import {
    User,
    MapPin,
    GraduationCap,
    Briefcase,
    FileText,
    CreditCard,
    Clock,
    ShieldCheck
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { clearApiCache, fetchWithCache, getCachedData } from '@/lib/apiCache';
import { parseJsonSafely } from '@/lib/safeJson';
import { SalaryStructureForm, SalaryStructureFormHandle } from '@/components/SalaryStructureForm';
import { LeaveCheckboxDropdown } from '@/components/LeaveCheckboxDropdown';
import { EmployeeBottomActionBar } from '@/components/EmployeeBottomActionBar';
import {
    lookupPincode,
    INDIAN_STATES,
    getDistrictsForState,
    sanitizeAlphabeticLocation,
    type PincodeStatus
} from '@/lib/indiaLocations';
import {
    getFormatter,
    getValidator,
    capitalizeWords,
    validateEmail,
    validatePhone,
    validatePhoneOptional,
    validateName,
    validateNameOptional,
    validateAlphabetic,
    validateCalendarDate,
    validatePastCalendarDate,
    validateEmployeeDOB,
    validatePincode,
    validateYearOfPassing,
    validateLicenseNumber,
    formatDocumentNumber,
    normalizeDocumentType,
    validateEmployeeDocuments,
    validateBankDetails,
    getTodayISODate,
    calculateExperienceYears
} from '@/lib/validations';
import { getActiveCompany } from '@/app/utils/companyHelper';
import { parseModuleError } from '@/lib/errorModuleParser';
import { useModal } from '@/components/ModalProvider';
import { usePermissions } from '@/lib/auth/PermissionsContext';

const isStandardInterval = (val: string | number | null | undefined) => {
    if (val === null || val === undefined) return true;
    const s = val.toString();
    return ['', '0', '15', '30', '45', '60'].includes(s);
};

export default function AddEmployeePage() {
    const router = useRouter();
    const { showAlert, showConfirm } = useModal();
    const { hasPermission } = usePermissions();

    const [loading, setLoading] = useState(false);
    const [currentStep, setCurrentStep] = useState(0);
    const [viewMode, setViewMode] = useState<'steps' | 'scroll'>('steps');
    const [todayStr, setTodayStr] = useState('');
    const [createdEmployeeRecordId, setCreatedEmployeeRecordId] = useState<string | number | null>(null);
    const [createdEmployeeId, setCreatedEmployeeId] = useState<string | number | null>(null);
    const [savedSalarySignature, setSavedSalarySignature] = useState<string>('');
    const [savedShiftKeys, setSavedShiftKeys] = useState<string[]>([]);
    const [stepSavedMessage, setStepSavedMessage] = useState<string>('');

    useEffect(() => {
        setTodayStr(getTodayISODate());
    }, []);

    useEffect(() => {
        // 1. Center active step pill tab
        const pill = document.getElementById(`step-pill-add-${currentStep}`);
        if (pill) {
            pill.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
        }

        // 2. Scroll content section or parent scrollable container
        if (viewMode === 'scroll') {
            const sectionIds = ['section-personal', 'section-address', 'section-qualifications', 'section-experience', 'section-documents', 'section-bank', 'section-salary'];
            const elem = document.getElementById(sectionIds[currentStep]);
            if (elem) {
                elem.scrollIntoView({ behavior: 'smooth', block: 'start' });

                let parent = elem.parentElement;
                while (parent) {
                    const style = window.getComputedStyle(parent);
                    const isScrollable = (style.overflowY === 'auto' || style.overflowY === 'scroll') && parent.scrollHeight > parent.clientHeight;
                    if (isScrollable) {
                        const topOffset = 65;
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

                const yOffset = -65;
                const y = elem.getBoundingClientRect().top + window.pageYOffset + yOffset;
                window.scrollTo({ top: y, behavior: 'smooth' });
            }
        } else {
            window.scrollTo({ top: 0, behavior: 'smooth' });
            const mainContainer = document.querySelector('.overflow-y-auto');
            if (mainContainer) {
                mainContainer.scrollTo({ top: 0, behavior: 'smooth' });
            }
        }
    }, [currentStep, viewMode]);
    const [companies, setCompanies] = useState<any[]>([]);
    const [departments, setDepartments] = useState<any[]>([]);
    const [subdepartments, setSubdepartments] = useState<any[]>([]);
    const [designations, setDesignations] = useState<any[]>([]);
    const [reportingOptions, setReportingOptions] = useState<any[]>([]);

    const [employee, setEmployee] = useState({
        pr_company_id: '',
        pr_employee_id: '',
        pr_employee_code: '',
        pr_first_name: '',
        pr_middle_name: '',
        pr_last_name: '',
        pr_gender: '',
        pr_dob: '',
        pr_blood_group: '',
        pr_email: '',
        pr_phone: '',
        pr_pan_number: '',
        pr_emergency_contact: '',
        pr_department_id: '',
        pr_subcategory_id: '',
        pr_designation_id: '',
        pr_reporting_to: '',
        pr_employee_type: '',
        pr_salary_type: '',
        pr_date_of_joining: '',
        pr_has_previous_experience: false,
        pr_salary_currency: 'INR',
        pr_employment_status: 'ACTIVE',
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
        // OT Time Details
        pr_ot_applicable: 'NO',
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

    const [qualifications, setQualifications] = useState<Array<{
        pr_qualification_level: string;
        pr_degree_name: string;
        pr_specialization: string;
        pr_institution_name: string;
        pr_year_of_passing: number | string;
        pr_percentage: string;
    }>>([
        {
            pr_qualification_level: 'UG',
            pr_degree_name: '',
            pr_specialization: '',
            pr_institution_name: '',
            pr_year_of_passing: new Date().getFullYear(),
            pr_percentage: '',
        }
    ]);

    const [experiences, setExperiences] = useState([
        {
            pr_company_name: '',
            pr_department: '',
            pr_designation: '',
            pr_joining_date: '',
            pr_exit_date: '',
            pr_last_drawn_salary: '',
            pr_experience_years: '',
            pr_is_relevant: true,
        }
    ]);

    const [documents, setDocuments] = useState([
        {
            pr_document_type: '',
            pr_document_number: '',
            pr_file_path: '',
            file: null as File | null,
            preview: '' as string,
            uploading: false,
        }
    ]);

    const [leaveTypes, setLeaveTypes] = useState<any[]>([]);
    const [shifts, setShifts] = useState<any[]>([]);
    const [otRules, setOtRules] = useState<any[]>([]);
    const [leaveEntitlements, setLeaveEntitlements] = useState<any[]>([]);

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
    const [showAdvancedSalary, setShowAdvancedSalary] = useState(false);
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
    const [existingEmployees, setExistingEmployees] = useState<any[]>([]);
    const [employmentStatuses, setEmploymentStatuses] = useState<any[]>(() => {
        const cached = getCachedData('/api/employment-status');
        return Array.isArray(cached?.data) ? cached.data : (Array.isArray(cached) ? cached : []);
    });
    const [errors, setErrors] = useState<{ [key: string]: string }>({});
    const [documentErrors, setDocumentErrors] = useState<{ [key: number]: string }>({});
    const [quickAddModal, setQuickAddModal] = useState<{
        isOpen: boolean;
        type: 'DEPARTMENT' | 'SUBDEPARTMENT' | 'DESIGNATION' | 'EMPLOYMENT_STATUS';
        name: string;
        code: string;
        description: string;
        levelNo: string;
    }>({ isOpen: false, type: 'DEPARTMENT', name: '', code: '', description: '', levelNo: '' });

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

    const [shiftAssignments, setShiftAssignments] = useState<any[]>([]);
    const [newAssignment, setNewAssignment] = useState({ pr_shift_id: '', pr_from_date: '', pr_to_date: '', pr_is_temporary: false });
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
        isActive: true,
    });

    const fetchCompanies = useCallback(async () => {
        try {
            const response = await authenticatedFetch('/api/company');
            const result = await parseJsonSafely(response);
            if (result.success) {
                setCompanies(result.data);
            }
        } catch (error) {
            console.error('Failed to fetch companies:', error);
        }
    }, []);

    const fetchDepartments = useCallback(async (companyId?: string) => {
        try {
            const url = companyId ? `/api/department?companyId=${companyId}` : '/api/department';
            const response = await authenticatedFetch(url, { cache: 'no-store' });
            const result = await parseJsonSafely(response);
            if (result && result.success) {
                setDepartments(result.data || []);
            } else {
                setDepartments([]);
            }
        } catch (error) {
            console.error('Failed to fetch departments:', error);
            setDepartments([]);
        }
    }, []);

    const fetchDesignations = useCallback(async (departmentId: string) => {
        try {
            const response = await authenticatedFetch(`/api/designation?department_id=${departmentId}&_t=${Date.now()}`, { cache: 'no-store' });
            const result = await parseJsonSafely(response);
            if (result && result.success) {
                setDesignations(result.data || []);
            } else {
                setDesignations([]);
            }
        } catch (error) {
            console.error('Failed to fetch designations:', error);
            setDesignations([]);
        }
    }, []);

    const fetchSubdepartments = useCallback(async (departmentId: string) => {
        try {
            const response = await authenticatedFetch(`/api/department-subcategory?department_id=${departmentId}&_t=${Date.now()}`, { cache: 'no-store' });
            const result = await parseJsonSafely(response);
            if (result && result.success) {
                setSubdepartments(result.data || []);
                return result.data || [];
            } else {
                setSubdepartments([]);
                return [];
            }
        } catch (error) {
            console.error('Failed to fetch sub-departments:', error);
            setSubdepartments([]);
            return [];
        }
    }, []);

    const fetchEmployees = useCallback(async (companyId?: string) => {
        try {
            const url = companyId ? `/api/employee?company_id=${companyId}` : '/api/employee';
            const response = await authenticatedFetch(url);
            const result = await parseJsonSafely(response);
            if (result && result.success) {
                setExistingEmployees(result.data || []);
            }
        } catch (error) {
            console.error('Failed to fetch existing employees:', error);
        }
    }, []);

    const fetchLeaveTypes = useCallback(async () => {
        if (!employee.pr_company_id) return;

        try {
            const response = await authenticatedFetch(`/api/leave-type?pr_company_id=${employee.pr_company_id}`);
            const result = await parseJsonSafely(response);
            if (result.success) {
                setLeaveTypes(result.data);
            }
        } catch (error) {
            console.error('Failed to fetch leave types:', error);
        }
    }, [employee.pr_company_id]);
    const fetchShifts = useCallback(async () => {
        if (!employee.pr_company_id) return;

        try {
            const response = await authenticatedFetch(`/api/shift?active=1`);
            const result = await parseJsonSafely(response);
            if (result.success) {
                const companyShifts = (result.data || []).filter(
                    (s: any) => String(s.pr_company_id) === String(employee.pr_company_id)
                );
                setShifts(companyShifts);
            }
        } catch (error) {
            console.error('Failed to fetch shifts:', error);
        }
    }, [employee.pr_company_id]);

    const fetchOtRules = useCallback(async () => {
        if (!employee.pr_company_id) return;

        try {
            const response = await authenticatedFetch(`/api/overtime-rules?companyId=${employee.pr_company_id}`);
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
    }, [employee.pr_company_id]);

    // Fetch shifts and OT rules when company changes
    useEffect(() => {
        if (employee.pr_company_id) {
            fetchShifts();
            fetchOtRules();
        } else {
            setShifts([]);
            setOtRules([]);
        }
    }, [employee.pr_company_id, fetchShifts, fetchOtRules]);

    // Scroll container to top when step changes
    useEffect(() => {
        const container = document.querySelector('.overflow-y-auto');
        if (container) {
            container.scrollTop = 0;
        }
    }, [currentStep]);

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
        fetchCompanies();
        fetchBankTypes();
        fetchEmploymentStatuses();
        if (employee.pr_company_id) {
            fetchDepartments(employee.pr_company_id);
            fetchEmployees(employee.pr_company_id);
        } else {
            fetchDepartments();
            fetchEmployees();
        }
    }, [fetchCompanies, fetchDepartments, fetchEmployees, fetchEmploymentStatuses, employee.pr_company_id]);

    // Auto-select company when loaded (sync with active company or fallback to first company)
    useEffect(() => {
        if (companies.length > 0) {
            const active = getActiveCompany();
            const matched = active?.id ? companies.find(c => Number(c.pr_company_id) === Number(active.id)) : null;
            const targetCompanyId = matched ? String(matched.pr_company_id) : String(companies[0].pr_company_id);
            if (!employee.pr_company_id || (active?.id && String(employee.pr_company_id) !== targetCompanyId)) {
                setEmployee(prev => ({ ...prev, pr_company_id: targetCompanyId }));
            }
        }
    }, [companies]);

    // Listen for company switches from CustomTitleBar or storage
    useEffect(() => {
        const handleCompanySwitch = (e: any) => {
            const newCompId = e?.detail?.id || e?.detail?.pr_company_id;
            if (newCompId) {
                setEmployee(prev => ({ ...prev, pr_company_id: String(newCompId) }));
            }
        };
        window.addEventListener('company-switched', handleCompanySwitch as EventListener);
        return () => {
            window.removeEventListener('company-switched', handleCompanySwitch as EventListener);
        };
    }, []);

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

    // Fetch designations and sub-departments when department changes
    useEffect(() => {
        if (employee.pr_department_id) {
            fetchDesignations(employee.pr_department_id);
            fetchSubdepartments(employee.pr_department_id);
        } else {
            setDesignations([]);
            setSubdepartments([]);
            setEmployee(prev => ({ ...prev, pr_subcategory_id: '', pr_designation_id: '' }));
        }
    }, [employee.pr_department_id, fetchDesignations, fetchSubdepartments]);

    // Fetch leave types when company changes
    useEffect(() => {
        if (employee.pr_company_id) {
            fetchLeaveTypes();
        } else {
            setLeaveTypes([]);
        }
    }, [employee.pr_company_id, fetchLeaveTypes]);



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
                    setQuickAddModal({ isOpen: false, type: 'DEPARTMENT', name: '', code: '', description: '', levelNo: '' });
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
                    : '/api/designation';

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
                    : {
                        pr_designation_name: quickAddModal.name,
                        pr_department_id: employee.pr_department_id,
                        pr_level_no: quickAddModal.levelNo ? parseInt(quickAddModal.levelNo) : null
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
                    await fetchDepartments(employee.pr_company_id);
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
                } else {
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
                }
                setQuickAddModal({ isOpen: false, type: 'DEPARTMENT', name: '', code: '', description: '', levelNo: '' });
                await showAlert(`${quickAddModal.type === 'DEPARTMENT' ? 'Department' : quickAddModal.type === 'SUBDEPARTMENT' ? 'Sub Department' : 'Designation'} added successfully`, 'success');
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

            if (result.success) {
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
        if (!quickAddShiftModal.name.trim() || !quickAddShiftModal.startTime || !quickAddShiftModal.endTime) {
            await showAlert('Please fill all required shift fields', 'error');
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
                setNewAssignment(prev => ({ ...prev, pr_shift_id: String(result.shiftId || result.insertId || result.pr_shift_id || '') }));
                setQuickAddShiftModal({
                    isOpen: false,
                    name: '',
                    startTime: '',
                    endTime: '',
                    graceIn: '0',
                    graceOut: '0',
                    breakMinutes: '0',
                    isNightShift: false,
                    isActive: true,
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

    const handleAddShiftAssignmentToLocal = async () => {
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

        const shiftInfo = shifts.find(s => String(s.pr_shift_id) === String(newAssignment.pr_shift_id));

        const assignment = {
            id: Date.now().toString(),
            pr_shift_id: newAssignment.pr_shift_id,
            pr_shift_name: shiftInfo?.pr_shift_name || '',
            pr_from_date: newAssignment.pr_from_date,
            pr_to_date: newAssignment.pr_to_date,
            pr_is_temporary: newAssignment.pr_is_temporary,
        };

        setShiftAssignments([...shiftAssignments, assignment]);
        setNewAssignment({ pr_shift_id: '', pr_from_date: '', pr_to_date: '', pr_is_temporary: false });
    };

    const handleRemoveLocalShiftAssignment = (id: string) => {
        const remaining = shiftAssignments.filter(a => a.id !== id);
        setShiftAssignments(remaining);
        const hasShift = Boolean(employee.pr_shift_id && String(employee.pr_shift_id).trim()) || remaining.length > 0;
        if (!hasShift && employee.pr_include_pre_shift_ot) {
            setEmployee(prev => ({ ...prev, pr_include_pre_shift_ot: false }));
            showAlert('Shift is needed one for Pre-shift assign.', 'warning', 'Shift Required');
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
            // Disable Pre-Shift OT if OT eligibility is OFF
            if (name === 'pr_ot_applicable' && value !== 'YES') {
                updates.pr_include_pre_shift_ot = false;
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

        // Validate field if validator exists
        let errorMsg = '';
        if (name === 'pr_date_of_joining' && !formattedValue) {
            errorMsg = 'Date of Joining is required';
        } else {
            const validator = getValidator(name);
            if (validator && type !== 'checkbox') {
                const result = validator(formattedValue);
                errorMsg = result.message;
            }
        }

        // Real-time Employee ID duplicate & mandatory validation
        if (name === 'pr_employee_id') {
            if (!formattedValue || !String(formattedValue).trim()) {
                errorMsg = 'Employee ID is required';
            } else {
                const exists = existingEmployees.some(emp =>
                    String(emp.pr_employee_id) === String(formattedValue) &&
                    String(emp.pr_company_id) === String(employee.pr_company_id) &&
                    (!createdEmployeeRecordId || (String(emp.id) !== String(createdEmployeeRecordId) && String(emp.pr_employee_id) !== String(createdEmployeeId)))
                );
                if (exists) {
                    errorMsg = 'Employee ID already exists in this company.';
                }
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
            if (name === 'pr_ot_applicable' && formattedValue !== 'YES') {
                delete nextErrors.pr_ot_rate_per_hour;
                delete nextErrors.pr_ot_date;
            }
            if (name === 'pr_ot_date' && formattedValue && formattedValue.trim()) {
                delete nextErrors.pr_ot_date;
            }
            if (name === 'pr_ot_rate_per_hour' && parseFloat(formattedValue) > 0) {
                delete nextErrors.pr_ot_rate_per_hour;
            }
            return nextErrors;
        });
    }, [existingEmployees, employee.pr_company_id, shifts, shiftAssignments, createdEmployeeRecordId, createdEmployeeId]);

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
                nextErrors[`address_${index}_pincode`] = `Address ${index + 1}: ${pinResult.message}`;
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

    const removeQualification = (index: number) => {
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
    };

    const removeExperience = (index: number) => {
        const newExps = experiences.filter((_, i) => i !== index);
        setExperiences(newExps);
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
            if (updatedDoc.pr_document_number) {
                const normType = normalizeDocumentType(value);
                if (normType) {
                    updatedDoc.pr_document_number = formatDocumentNumber(normType, updatedDoc.pr_document_number);
                }
            }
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
        // Clean up preview URL if it exists
        if (documents[index]?.preview?.startsWith('blob:')) {
            URL.revokeObjectURL(documents[index].preview);
        }
        setDocuments(newDocs);
        syncDocumentErrors(newDocs);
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

    // Validate step 0 - Personal Info
    const validateStep0 = (): boolean => {
        const errs = getStepValidationErrors(0);
        const newErrors: Record<string, string> = {};
        errs.forEach(e => { if (e.field) newErrors[e.field] = e.message; });
        setErrors(prev => {
            const updated = { ...prev, ...newErrors };
            const personalKeys = [
                'pr_company_id',
                'pr_employee_id',
                'pr_first_name',
                'pr_last_name',
                'pr_dob',
                'pr_employee_type',
                'pr_date_of_joining',
                'pr_email',
                'pr_phone',
                'pr_pan_number',
                'pr_emergency_contact',
                'pr_date_of_releaving',
                'pr_license_number',
                'pr_license_expiry'
            ];
            personalKeys.forEach(k => {
                if (!newErrors[k]) delete updated[k];
            });
            return updated;
        });
        return errs.length === 0;
    };

    // Validate step 1 - Address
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

    // Validate step 2 - Qualifications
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

    // Validate current step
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

    // Handle Save & Next button click with validation and persistence
    const handleSaveAndNext = async () => {
        if (loading) return;
        if (!await validateCurrentStep()) return;

        if (!hasPermission('EMPLOYEE', 'create')) {
            setCurrentStep(Math.min(steps.length - 1, currentStep + 1));
            return;
        }

        const saved = await handleSubmit(false, false, true);
        setCurrentStep(prev => Math.min(steps.length - 1, prev + 1));
        if (saved) {
            setStepSavedMessage('Saved');
            setTimeout(() => setStepSavedMessage(''), 2500);
        }
    };

    // Validate entire form across all steps before final submission / save changes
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

                // Automatically navigate to the first failing step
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

    const handleSubmit = async (redirect: boolean = true, showSuccessAlert: boolean = true, skipConfirm: boolean = false): Promise<boolean> => {
        // Validate all steps before final submission
        if (redirect) {
            const isFormValid = await validateEmployeeForm();
            if (!isFormValid) {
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

        const isUpdatingCreated = Boolean(createdEmployeeRecordId);

        if (redirect && !skipConfirm) {
            const confirmTitle = isUpdatingCreated ? "Save Employee Changes" : "Create Employee";
            const confirmMsg = isUpdatingCreated
                ? "Are you sure you want to save changes to this employee?"
                : "Are you sure you want to create this employee?";

            const confirmed = await showConfirm(confirmMsg, confirmTitle, "OK", "Cancel");
            if (!confirmed) {
                // User clicked Cancel: do not call API, do not insert or update table
                return false;
            }
        }

        setLoading(true);

        try {
            // Map documents to include the Base64 data (stored in pr_file_path), skipping empty rows
            const cleanedDocuments = documents
                .filter(doc => Boolean(doc.pr_document_number?.trim() || doc.pr_file_path?.trim()))
                .map(doc => ({
                    pr_document_type: doc.pr_document_type,
                    pr_document_number: doc.pr_document_number,
                    pr_file_path: doc.pr_file_path, // This now contains the Base64 string
                }));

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

            const hasExperiences = Boolean(employee.pr_has_previous_experience || cleanedExperiences.length > 0);

            const payload: any = {
                employee: {
                    ...employee,
                    pr_has_previous_experience: hasExperiences
                },
                addresses,
                qualifications: cleanedQualifications,
                experiences: cleanedExperiences,
                documents: cleanedDocuments,
                bankDetails,
                leaveEntitlements,
            };

            const isUpdatingCreated = Boolean(createdEmployeeRecordId);
            if (isUpdatingCreated) {
                payload.isOtUpdate = true;
            }

            const response = await authenticatedFetch(
                isUpdatingCreated ? `/api/employee/${createdEmployeeRecordId}` : '/api/employee',
                {
                    method: isUpdatingCreated ? 'PUT' : 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                }
            );

            const result = await parseJsonSafely(response);

            if (result.success) {
                const newEmpId = createdEmployeeId ?? result.employeeId ?? employee.pr_employee_id;
                if (!isUpdatingCreated) {
                    setCreatedEmployeeId(newEmpId);
                    setCreatedEmployeeRecordId(result.id ?? result.employeeId ?? employee.pr_employee_id);
                    setErrors(prev => {
                        if (prev.pr_employee_id) {
                            const next = { ...prev };
                            delete next.pr_employee_id;
                            return next;
                        }
                        return prev;
                    });
                }

                // Save salary structure if CTC is provided and not already saved with identical values
                if (salaryStructureRef.current?.hasSalaryData()) {
                    const salaryPayload = salaryStructureRef.current.getPayload(newEmpId, employee.pr_company_id);
                    const sig = JSON.stringify(salaryPayload);
                    if (sig !== savedSalarySignature) {
                        const salaryResponse = await authenticatedFetch('/api/salary', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: sig,
                        });
                        const salaryResult = await parseJsonSafely(salaryResponse);
                        if (salaryResult.success) {
                            setSavedSalarySignature(sig);
                        } else {
                            console.error('Failed to save salary structure:', salaryResult.message);
                            await showAlert('Employee saved, but failed to save salary structure: ' + (salaryResult.message || 'Unknown error'), 'error');
                            setLoading(false);
                            return false;
                        }
                    }
                }

                // Save new shift assignments (skip already persisted keys)
                if (shiftAssignments.length > 0) {
                    const newlySavedKeys: string[] = [];
                    for (const assign of shiftAssignments) {
                        const shiftKey = `${assign.pr_shift_id}_${assign.pr_from_date}_${assign.pr_to_date || ''}`;
                        if (savedShiftKeys.includes(shiftKey)) continue;
                        try {
                            const res = await authenticatedFetch('/api/shift-assignment', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({
                                    pr_company_id: employee.pr_company_id,
                                    pr_shift_id: assign.pr_shift_id,
                                    pr_from_date: assign.pr_from_date,
                                    pr_to_date: assign.pr_to_date,
                                    employee_ids: [String(newEmpId)],
                                    pr_is_temporary: assign.pr_is_temporary,
                                    pr_created_by: 'SYSTEM',
                                })
                            });
                            const data = await parseJsonSafely(res);
                            if (data.success) {
                                newlySavedKeys.push(shiftKey);
                            } else {
                                console.error('Failed to save shift assignment:', data.message);
                            }
                        } catch (error) {
                            console.error('Failed to save shift assignment:', error);
                        }
                    }
                    if (newlySavedKeys.length > 0) {
                        setSavedShiftKeys(prev => [...prev, ...newlySavedKeys]);
                    }
                }

                clearApiCache(); // Invalidate all cached endpoints so new employees reflect immediately everywhere
                if (redirect) {
                    await showAlert(isUpdatingCreated ? 'Employee saved successfully!' : 'Employee created successfully!', 'success');
                    router.push('/import?module=employee');
                } else if (showSuccessAlert) {
                    if (result.warning) {
                        await showAlert(result.warning, 'warning', 'Shift Assignment Warning');
                    } else {
                        await showAlert('Employee saved successfully!', 'success');
                    }
                }
                return true;
            } else {
                const parsed = parseModuleError(result.message || result.error || 'Failed to save employee');
                const targetStep = result.stepIndex !== undefined ? result.stepIndex : (({ 6: 0, 7: 0, 8: 0, 9: 6 } as Record<number, number>)[parsed.desktopStep] ?? parsed.desktopStep);
                const isValidationIssue = result.stepIndex !== undefined || result.module || parsed.displayMessage.toLowerCase().includes('required') || parsed.displayMessage.toLowerCase().includes('invalid');
                const stepName = steps[targetStep] || 'Personal Info';

                if (typeof targetStep === 'number' && targetStep >= 0 && targetStep < steps.length) {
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
            const parsed = parseModuleError(error?.message || error || 'Failed to save employee');
            const targetStep = ({ 6: 0, 7: 0, 8: 0, 9: 6 } as Record<number, number>)[parsed.desktopStep] ?? parsed.desktopStep;
            const isValidationIssue = parsed.displayMessage.toLowerCase().includes('required') || parsed.displayMessage.toLowerCase().includes('invalid');
            const stepName = steps[targetStep] || 'Personal Info';

            if (typeof targetStep === 'number' && targetStep >= 0 && targetStep < steps.length) {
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
            setLoading(false);
        }
    };

    const steps = ['Personal Info', 'Address', 'Qualifications', 'Experience', 'Documents', 'Bank Details', 'Salary Details'];

    // Explicit focus on mount
    useEffect(() => {
        const timeout = setTimeout(() => {
            const firstInput = document.querySelector('input[name="pr_employee_id"]') as HTMLElement;
            if (firstInput) firstInput.focus();
        }, 600);
        return () => clearTimeout(timeout);
    }, []);

    if (!hasPermission('EMPLOYEE', 'create')) {
        return (
            <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
                <div className="bg-white p-8 rounded-2xl shadow-xl max-w-md w-full text-center">
                    <div className="w-16 h-16 bg-red-100 text-red-500 rounded-full flex items-center justify-center mx-auto mb-4">
                        <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>
                    </div>
                    <h2 className="text-2xl font-bold text-gray-800 mb-2">Access Denied</h2>
                    <p className="text-gray-600 mb-6">You do not have permission to add employees.</p>
                    <button onClick={() => router.push('/import?module=employee')} className="bg-purple-600 text-white px-6 py-2 rounded-lg font-medium hover:bg-purple-700 transition-colors">
                        Go Back
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-full bg-slate-50/60 p-3 flex flex-col pb-24">
            <div className="w-full flex flex-col bg-white rounded-xl border border-gray-200/80 shadow-sm p-4 relative">
                <div className="flex flex-row justify-between items-center mb-3">
                    <div className="flex items-center gap-2.5">
                        <button
                            type="button"
                            onClick={() => router.back()}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 hover:text-gray-900 text-xs font-semibold transition shadow-2xs cursor-pointer"
                            title="Go Back"
                        >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
                            </svg>
                            Back
                        </button>
                        <h1 className="text-xl font-bold text-gray-800">Add Employee</h1>
                    </div>
                    <div className="flex items-center bg-gray-100 p-0.5 rounded border border-gray-300">
                        <button
                            type="button"
                            onClick={() => setViewMode('steps')}
                            className={`px-3 py-1 text-xs font-bold rounded transition-all flex items-center gap-1.5 ${viewMode === 'steps'
                                ? 'bg-purple-600 text-white shadow-sm'
                                : 'text-gray-600 hover:text-gray-900'
                                }`}
                        >
                            <span className="w-2 h-2 rounded-full bg-white"></span>
                            Steps Wizard (1..{steps.length})
                        </button>
                        <button
                            type="button"
                            onClick={() => setViewMode('scroll')}
                            className={`px-3 py-1 text-xs font-bold rounded transition-all flex items-center gap-1.5 ${viewMode === 'scroll'
                                ? 'bg-blue-600 text-white shadow-sm'
                                : 'text-gray-600 hover:text-gray-900'
                                }`}
                        >
                            <span className="w-2 h-2 rounded-full bg-white"></span>
                            Full Page Scroll
                        </button>
                    </div>
                </div>

                {/* Sticky Slim Stepper Bar */}
                <div className="bg-white/95 backdrop-blur-xs border border-gray-300 shadow-sm rounded-lg p-2.5 mb-5 sticky top-0 z-30 flex items-center justify-between gap-3">
                    {/* Spacious Step Pills Bar */}
                    <div className="flex items-center gap-2.5 overflow-x-auto pb-0.5 pt-0.5 no-scrollbar scroll-smooth flex-1">
                        {steps.map((step, index) => (
                            <button
                                key={index}
                                id={`step-pill-add-${index}`}
                                type="button"
                                onClick={() => setCurrentStep(index)}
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
                                onClick={() => setCurrentStep(prev => Math.max(0, prev - 1))}
                                className="px-2.5 py-1 bg-white border border-gray-300 hover:bg-gray-50 disabled:opacity-40 text-gray-800 rounded text-xs font-bold transition-all flex items-center gap-1"
                            >
                                ← Prev
                            </button>
                            <span className="text-xs font-bold text-gray-700 bg-purple-50 px-2 py-1 rounded border border-purple-200 whitespace-nowrap">
                                {currentStep + 1}/{steps.length}
                            </span>
                            <button
                                type="button"
                                disabled={currentStep === steps.length - 1 || loading}
                                onClick={handleSaveAndNext}
                                className="px-2.5 py-1 bg-purple-600 hover:bg-purple-700 text-white disabled:opacity-40 rounded text-xs font-bold transition-all flex items-center gap-1 shadow-xs"
                            >
                                {loading ? 'Saving...' : 'Save & Next →'}
                            </button>
                        </div>
                    )}
                </div>



                <div className={`flex-1 pr-1 mb-4 space-y-6 ${viewMode === 'scroll' ? 'pb-[400px]' : 'pb-4'}`}>
                    {/* Section 0: Personal Info */}
                    <div id="section-personal" style={{ scrollMarginTop: '60px' }} className={`bg-white border border-gray-300 shadow-sm overflow-visible rounded-lg ${viewMode === 'steps' && currentStep !== 0 ? 'hidden' : ''}`}>
                        <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5 rounded-t-lg">
                            <User className="w-4 h-4 text-gray-800" />
                            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">1. PERSONAL INFORMATION</h3>
                        </div>
                        <div className="p-4 space-y-4">

                            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3.5">
                                {companies.length > 1 ? (
                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 mb-1">
                                            Company <span className="text-red-500">*</span>
                                        </label>
                                        <select
                                            name="pr_company_id"
                                            value={employee.pr_company_id}
                                            onChange={(e) => {
                                                setEmployee(prev => ({ ...prev, pr_company_id: e.target.value }));
                                            }}
                                            className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                                        >
                                            {companies.map((c: any) => (
                                                <option key={c.pr_company_id} value={c.pr_company_id}>
                                                    {c.pr_company_name} ({c.pr_company_code || c.pr_company_id})
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                ) : (
                                    <input type="hidden" name="pr_company_id" value={employee.pr_company_id} />
                                )}

                                {/* Employee Photo */}
                                <div className="md:col-span-1">
                                    <label className="block text-sm font-medium text-gray-700 mb-1">
                                        Employee Photo
                                    </label>
                                    <div className="flex items-center gap-4">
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
                                            <input
                                                type="file"
                                                id="photo-upload"
                                                className="hidden"
                                                accept="image/*"
                                                onChange={async (e) => {
                                                    const file = e.target.files?.[0];
                                                    if (file) {
                                                        // Validate file size (max 5MB)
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
                                            <div className="flex flex-col gap-2">
                                                <label
                                                    htmlFor="photo-upload"
                                                    className="inline-flex items-center justify-center px-3 py-1.5 border border-gray-300 shadow-sm text-sm font-medium rounded-md text-gray-700 bg-white hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-purple-500 cursor-pointer w-fit"
                                                >
                                                    {employee.pr_photo ? 'Update Photo' : 'Upload Photo'}
                                                </label>
                                                <p className="text-xs text-gray-500">
                                                    JPG, PNG (Max 5MB)
                                                </p>
                                                {employee.pr_photo && (
                                                    <button
                                                        type="button"
                                                        onClick={() => setEmployee(prev => ({ ...prev, pr_photo: '' }))}
                                                        className="text-xs text-red-600 hover:text-red-800 w-fit"
                                                    >
                                                        Remove Photo
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                </div>



                                <div>
                                    <label className="block text-xs font-bold text-gray-800 mb-1">
                                        Employee ID <span className="text-red-500">*</span>
                                    </label>
                                    <input
                                        type="number"
                                        name="pr_employee_id"
                                        value={employee.pr_employee_id}
                                        onChange={handleEmployeeChange}
                                        min="1"
                                        autoFocus
                                        className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors.pr_employee_id ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                    />
                                    {errors.pr_employee_id ? (
                                        <p className="mt-1 text-xs text-red-500">{errors.pr_employee_id}</p>
                                    ) : (
                                        <p className="mt-1 text-xs text-gray-500">
                                            Enter a specific Employee ID.
                                        </p>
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
                                        placeholder="e.g., Doe"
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
                                        placeholder="e.g., john.doe@example.com"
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
                                                    className="text-purple-600 hover:text-purple-800 text-xs font-semibold flex items-center gap-0.5"
                                                    title="Add New Department"
                                                >
                                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" /></svg>
                                                    Add Department
                                                </button>
                                            </div>
                                            <select
                                                name="pr_department_id"
                                                value={employee.pr_department_id}
                                                onChange={handleEmployeeChange}
                                                className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none"
                                            >
                                                <option value="">Select Department</option>
                                                {Array.isArray(departments) && departments.map((dept: any) => (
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
                                                    className="text-purple-600 hover:text-purple-800 text-xs font-semibold flex items-center gap-0.5 disabled:opacity-50 disabled:cursor-not-allowed"
                                                    title="Add New Sub Department"
                                                >
                                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" /></svg>
                                                    Add Sub Dept
                                                </button>
                                            </div>
                                            <select
                                                name="pr_subcategory_id"
                                                value={employee.pr_subcategory_id}
                                                onChange={handleEmployeeChange}
                                                disabled={!employee.pr_department_id}
                                                className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent disabled:bg-gray-100 outline-none"
                                            >
                                                <option value="">
                                                    {!employee.pr_department_id
                                                        ? 'Select Department First'
                                                        : subdepartments.length === 0
                                                            ? 'No Sub Departments Available'
                                                            : 'Select Sub Department'}
                                                </option>
                                                {Array.isArray(subdepartments) && subdepartments.map((sub: any) => (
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
                                                    className="text-purple-600 hover:text-purple-800 text-xs font-semibold flex items-center gap-0.5 disabled:opacity-50 disabled:cursor-not-allowed"
                                                    title="Add New Designation"
                                                >
                                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" /></svg>
                                                    Add Desig
                                                </button>
                                            </div>
                                            <select
                                                name="pr_designation_id"
                                                value={employee.pr_designation_id}
                                                onChange={handleEmployeeChange}
                                                disabled={!employee.pr_department_id}
                                                className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent disabled:bg-gray-100 outline-none"
                                            >
                                                <option value="">
                                                    {!employee.pr_department_id
                                                        ? 'Select Department First'
                                                        : designations.length === 0
                                                            ? 'No Designations Available'
                                                            : 'Select Designation'}
                                                </option>
                                                {Array.isArray(designations) && designations.map((desig: any) => (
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
                                        value={employee.pr_reporting_to || ''}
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
                                        onChange={handleEmployeeChange}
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
                                </div>                                 <div>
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
                                            value={employee.pr_date_of_releaving || ''}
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
                                        name="pr_ot_applicable"
                                        value={employee.pr_ot_applicable || 'NO'}
                                        onChange={handleEmployeeChange}
                                        className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none ${
                                            employee.pr_ot_applicable === 'YES'
                                                ? 'border-emerald-400 text-emerald-800'
                                                : 'border-gray-300 text-gray-900'
                                        }`}
                                    >
                                        <option value="NO">No</option>
                                        <option value="YES">Yes</option>
                                    </select>
                                    <p className={`text-[10px] mt-1 ${employee.pr_ot_applicable === 'YES' ? 'text-emerald-700 font-semibold' : 'text-gray-500'}`}>
                                        {employee.pr_ot_applicable === 'YES'
                                            ? 'Company OT Rule applies (or individual rule if configured, without company rule).'
                                            : 'OT is disabled for this employee.'}
                                    </p>
                                </div>

                            </div>
                        </div>
                    </div>

                    {/* Section 1: Address */}
                    <div id="section-address" style={{ scrollMarginTop: '60px' }} className={`bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg ${viewMode === 'steps' && currentStep !== 1 ? 'hidden' : ''}`}>
                        <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                            <MapPin className="w-4 h-4 text-gray-800" />
                            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">2. ADDRESS INFORMATION</h3>
                        </div>
                        <div className="p-4 space-y-4">

                            {addresses.map((address, index) => (
                                <div key={index} className="border border-gray-200/80 rounded-lg p-4 space-y-4 bg-white shadow-xs">
                                    <div className="flex justify-between items-center">
                                        <h3 className="font-semibold text-gray-700">
                                            {address.pr_address_type} Address
                                        </h3>
                                        <button
                                            type="button"
                                            onClick={() => removeAddress(index)}
                                            className="text-red-500 text-sm hover:underline font-semibold"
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
                                                    newAddresses[index].pr_address_line1 = capitalizeWords(e.target.value);
                                                    setAddresses(newAddresses);
                                                }}
                                                placeholder="e.g., 123 Main Street"
                                                className="w-full px-3 py-1.5 border border-gray-300 rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                                            />
                                        </div>

                                        <div>
                                            <label className="block text-xs font-bold text-gray-800 mb-1">
                                                Address Line 2</label>
                                            <input
                                                type="text"
                                                value={address.pr_address_line2}
                                                onChange={(e) => {
                                                    const newAddresses = [...addresses];
                                                    newAddresses[index].pr_address_line2 = capitalizeWords(e.target.value);
                                                    setAddresses(newAddresses);
                                                }}
                                                placeholder="e.g., Apartment 4B"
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
                                                placeholder="e.g., Chennai"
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
                                                list={`add-employee-district-options-${index}`}
                                                value={address.pr_district || ''}
                                                onChange={(e) => {
                                                    const val = capitalizeWords(e.target.value);
                                                    const newAddresses = [...addresses];
                                                    newAddresses[index].pr_district = val;
                                                    setAddresses(newAddresses);

                                                    const result = validateAlphabetic(val, 'District');
                                                    setErrors(prev => ({ ...prev, [`address_${index}_district`]: result.message }));
                                                }}
                                                placeholder="e.g., Chennai District"
                                                className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors[`address_${index}_district`] ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                            />
                                            <datalist id={`add-employee-district-options-${index}`}>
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
                                                list="add-employee-indian-states-options"
                                                value={address.pr_state}
                                                onChange={(e) => {
                                                    const val = capitalizeWords(e.target.value);
                                                    const newAddresses = [...addresses];
                                                    newAddresses[index].pr_state = val;
                                                    setAddresses(newAddresses);

                                                    const result = validateAlphabetic(val, 'State');
                                                    setErrors(prev => ({ ...prev, [`address_${index}_state`]: result.message }));
                                                }}
                                                placeholder="e.g., Tamil Nadu"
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
                                                placeholder="e.g., India"
                                                className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors[`address_${index}_country`] ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                            />
                                            {errors[`address_${index}_country`] && <p className="text-red-500 text-xs mt-1">{errors[`address_${index}_country`]}</p>}
                                        </div>
                                    </div>
                                </div>
                            ))}
                            <datalist id="add-employee-indian-states-options">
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

                    {/* Section 2: Qualifications */}
                    <div id="section-qualifications" style={{ scrollMarginTop: '60px' }} className={`bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg ${viewMode === 'steps' && currentStep !== 2 ? 'hidden' : ''}`}>
                        <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                            <GraduationCap className="w-4 h-4 text-gray-800" />
                            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">3. QUALIFICATIONS</h3>
                        </div>
                        <div className="p-4 space-y-4">

                            {qualifications.map((qual, index) => (
                                <div key={index} className="border rounded-lg p-4 space-y-4">
                                    <div className="flex justify-between items-center">
                                        <h3 className="font-semibold text-gray-700">Qualification {index + 1}</h3>
                                        <button
                                            type="button"
                                            onClick={() => removeQualification(index)}
                                            className="text-red-500 text-sm hover:underline"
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

                    {/* Section 3: Experience */}
                    <div id="section-experience" style={{ scrollMarginTop: '60px' }} className={`bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg ${viewMode === 'steps' && currentStep !== 3 ? 'hidden' : ''}`}>
                        <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center justify-between">
                            <div className="flex items-center gap-1.5">
                                <Briefcase className="w-4 h-4 text-gray-800" />
                                <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">4. PREVIOUS EXPERIENCE</h3>
                            </div>
                        </div>
                        <div className="p-4 space-y-4">
                            <>
                                {experiences.map((exp, index) => (
                                    <div key={index} className="border rounded-lg p-4 space-y-4">
                                        <div className="flex justify-between items-center">
                                            <h3 className="font-semibold text-gray-700">Experience {index + 1}</h3>
                                            <button
                                                type="button"
                                                onClick={() => removeExperience(index)}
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
                                                <label className="block text-xs font-bold text-gray-800 mb-1">
                                                    Joining Date
                                                </label>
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
                                    + Add Another Experience
                                </button>
                            </>
                        </div>
                    </div>

                    {/* Section 4: Documents */}
                    <div id="section-documents" style={{ scrollMarginTop: '60px' }} className={`bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg ${viewMode === 'steps' && currentStep !== 4 ? 'hidden' : ''}`}>
                        <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                            <FileText className="w-4 h-4 text-gray-800" />
                            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">5. DOCUMENTS</h3>
                        </div>
                        <div className="p-4 space-y-4">
                            {documents.map((doc, index) => (
                                <div key={index} className="border rounded-lg p-4 space-y-4">
                                    <div className="flex justify-between items-center">
                                        <h3 className="font-semibold text-gray-700">Document {index + 1}</h3>
                                        <button
                                            type="button"
                                            onClick={() => removeDocument(index)}
                                            className="text-red-500 text-sm hover:underline"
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
                                                className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none ${errors[`doc_${index}_type`] ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                            >
                                                <option value="">Select Document Type</option>
                                                <option value="AADHAR">Aadhar</option>
                                                <option value="PAN">Pan</option>
                                                <option value="PASSPORT">Passport</option>
                                                <option value="VOTER_ID">Voter Id</option>
                                                <option value="DRIVING_LICENSE">Driving License</option>
                                                <option value="OTHER">Other</option>
                                            </select>
                                            {errors[`doc_${index}_type`] && <p className="text-red-500 text-xs mt-1">{errors[`doc_${index}_type`]}</p>}
                                        </div>

                                        <div>
                                            <label className="block text-xs font-bold text-gray-800 mb-1">Document Number</label>
                                            {(() => {
                                                const normType = normalizeDocumentType(doc.pr_document_type);
                                                const isAadhar = normType === 'AADHAR';
                                                const isPan = normType === 'PAN';
                                                const isPassport = normType === 'PASSPORT';
                                                const isVoterId = normType === 'VOTER_ID';
                                                const isDrivingLicense = normType === 'DRIVING_LICENSE';
                                                const maxLen = isAadhar ? 14 : isPan ? 10 : isPassport ? 8 : isVoterId ? 10 : isDrivingLicense ? 20 : 50;
                                                const placeholderText = isAadhar
                                                    ? 'e.g., 1234 5678 9012'
                                                    : isPan
                                                        ? 'e.g., ABCDE1234F'
                                                        : isPassport
                                                            ? 'e.g., A1234567'
                                                            : isVoterId
                                                                ? 'e.g., ABC1234567'
                                                                : isDrivingLicense
                                                                    ? 'e.g., TN0120200001234'
                                                                    : 'Enter document number';
                                                return (
                                                    <input
                                                        type="text"
                                                        name={`doc_${index}_number`}
                                                        value={doc.pr_document_number}
                                                        inputMode={isAadhar ? 'numeric' : 'text'}
                                                        maxLength={maxLen}
                                                        placeholder={placeholderText}
                                                        onChange={(e) => updateDocumentField(index, 'pr_document_number', e.target.value)}
                                                        className={`w-full px-3 py-1.5 border rounded bg-gray-50/80 focus:bg-white text-gray-900 font-semibold text-sm h-[34px] shadow-sm focus:ring-2 focus:ring-purple-500 focus:border-transparent ${errors[`doc_${index}_number`] ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
                                                    />
                                                );
                                            })()}
                                            {errors[`doc_${index}_number`] && <p className="text-red-500 text-xs mt-1">{errors[`doc_${index}_number`]}</p>}
                                        </div>
                                    </div>

                                    {/* File Upload Section */}
                                    <div className="mt-4">
                                        <label className="block text-sm font-medium text-gray-700 mb-1">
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
                            ))}

                            <button
                                type="button"
                                onClick={addDocument}
                                className="text-purple-600 hover:text-purple-700 font-medium"
                            >
                                + Add Another Document
                            </button>
                        </div>
                    </div>

                    {/* Section 5: Bank Details */}
                    <div id="section-bank" style={{ scrollMarginTop: '60px' }} className={`bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg ${viewMode === 'steps' && currentStep !== 5 ? 'hidden' : ''}`}>
                        <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                            <CreditCard className="w-4 h-4 text-gray-800" />
                            <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">6. BANK DETAILS</h3>
                        </div>
                        <div className="p-4 space-y-4">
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
                </div>

                {/* Section 7: Salary Details */}
                <div id="section-salary" style={{ scrollMarginTop: '60px' }} className={`bg-white border border-gray-300 shadow-sm overflow-hidden rounded-lg ${viewMode === 'steps' && currentStep !== 6 ? 'hidden' : ''}`}>
                    <div className="bg-gray-100 px-3.5 py-2 border-b border-gray-300 flex items-center gap-1.5">
                        <ShieldCheck className="w-4 h-4 text-gray-800" />
                        <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">7. SALARY DETAILS</h3>
                    </div>
                    <div className="p-4 space-y-6">
                        <SalaryStructureForm
                            ref={salaryStructureRef}
                            companyId={employee.pr_company_id}
                            companies={companies}
                            salaryType={employee.pr_salary_type}
                            employeeType={employee.pr_employee_type}
                            isDriver={employee.pr_employee_type === 'DRIVER' || employee.pr_salary_type === 'TRIP'}
                            onSalaryTypeChange={(newType) => {
                                setEmployee(prev => ({ ...prev, pr_salary_type: newType }));
                            }}
                            showSaveButton={false}
                            showHistory={false}
                            showHeader={false}
                            onChange={({ formData }) => {
                                setSalaryDetails(formData);
                            }}
                        />

                        {/* Total Hours & Half-Day Salary Calculation Section */}
                        <div className="bg-white border border-gray-200 rounded-xl p-5">
                            <h3 className="text-sm font-bold text-gray-800 mb-3 flex items-center gap-2">
                                <Clock className="w-4 h-4 text-purple-600" />
                                Total Hours & Half-Day Salary Calculation (Employee-wise)
                            </h3>
                            <div className="space-y-4">
                                <div className="flex items-center gap-2">
                                    <input
                                        type="checkbox"
                                        id="pr_enable_custom_hours_salary_add"
                                        name="pr_enable_custom_hours_salary"
                                        checked={!!employee.pr_enable_custom_hours_salary}
                                        onChange={(e) => {
                                            const checked = e.target.checked;
                                            setEmployee(prev => ({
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
                                    <label htmlFor="pr_enable_custom_hours_salary_add" className="text-xs font-bold text-gray-800 cursor-pointer">
                                        Calculate Salary based on Total Work Hours (Check-In to Check-Out)
                                    </label>
                                </div>

                                {employee.pr_enable_custom_hours_salary && (
                                    <div className="space-y-4 pt-3 border-t border-gray-100">
                                        <div className="flex items-center gap-2 bg-purple-50/50 p-2.5 rounded-lg border border-purple-100">
                                            <input
                                                type="checkbox"
                                                id="pr_auto_half_day_enabled_add"
                                                name="pr_auto_half_day_enabled"
                                                checked={!!employee.pr_auto_half_day_enabled}
                                                onChange={(e) => setEmployee(prev => ({ ...prev, pr_auto_half_day_enabled: e.target.checked }))}
                                                className="w-4 h-4 text-purple-600 rounded cursor-pointer focus:ring-purple-500"
                                            />
                                            <label htmlFor="pr_auto_half_day_enabled_add" className="text-xs font-bold text-purple-900 cursor-pointer">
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

                    {/* Fixed Bottom Form Action Bar Above Footer */}
                    <EmployeeBottomActionBar>
                        <button
                            type="button"
                            data-enter-skip="true"
                            onClick={() => router.push('/import?module=employee')}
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
                                    onClick={() => setCurrentStep(prev => Math.max(0, prev - 1))}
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
                                    disabled={currentStep === steps.length - 1 || loading}
                                    onClick={handleSaveAndNext}
                                    className="px-4 sm:px-5 py-2 bg-purple-600 hover:bg-purple-700 text-white disabled:opacity-40 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 shadow-xs cursor-pointer disabled:cursor-not-allowed"
                                >
                                    {loading ? 'Saving...' : 'Save & Next →'}
                                </button>
                            </div>
                        )}

                        {hasPermission('EMPLOYEE', 'create') ? (
                            <button
                                type="button"
                                onClick={() => handleSubmit(true, true)}
                                disabled={loading}
                                className="px-5 sm:px-8 py-2 sm:py-2.5 bg-gradient-to-r from-purple-600 to-blue-600 text-white rounded-lg font-bold hover:from-purple-700 hover:to-blue-700 transition-all shadow-md text-xs sm:text-sm disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2 cursor-pointer shrink-0"
                            >
                                {loading ? 'Saving...' : (createdEmployeeRecordId ? 'Save & Finish' : 'Save & Create Employee')}
                            </button>
                        ) : (
                            <div className="px-4 sm:px-6 py-2 bg-gray-100 text-gray-400 border border-gray-200 rounded-lg font-bold text-center cursor-not-allowed text-xs sm:text-sm shrink-0">
                                READ ONLY
                            </div>
                        )}
                    </EmployeeBottomActionBar>
                </div>

                {/* Quick Add Modal */}
                {quickAddModal.isOpen && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm px-4">
                        <div className="bg-white rounded-xl shadow-xl w-full max-w-md overflow-hidden animate-in fade-in zoom-in duration-200">
                            <div className="p-4 border-b flex justify-between items-center bg-gray-50">
                                <h3 className="font-semibold text-gray-800">
                                    Add New {quickAddModal.type === 'DEPARTMENT' ? 'Department' : quickAddModal.type === 'SUBDEPARTMENT' ? 'Sub Department' : quickAddModal.type === 'DESIGNATION' ? 'Designation' : 'Employment Status'}
                                </h3>
                                <button
                                    onClick={() => setQuickAddModal({ isOpen: false, type: 'DEPARTMENT', name: '', code: '', description: '', levelNo: '' })}
                                    className="text-gray-400 hover:text-gray-600 transition-colors"
                                >
                                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                                </button>
                            </div>
                            <form onSubmit={handleQuickAdd} className="p-4 space-y-4">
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
                                        placeholder={quickAddModal.type === 'DEPARTMENT' ? "Enter department name" : quickAddModal.type === 'SUBDEPARTMENT' ? "Enter sub department name" : quickAddModal.type === 'DESIGNATION' ? "Enter designation name" : "e.g. Probation, Notice Period"}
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
                                <div className="flex gap-3 justify-end mt-6">
                                    <button
                                        type="button"
                                        onClick={() => setQuickAddModal({ isOpen: false, type: 'DEPARTMENT', name: '', code: '', description: '', levelNo: '' })}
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
                                        Max per Year
                                    </label>
                                    <input
                                        type="number"
                                        value={quickAddLeaveModal.maxPerYear}
                                        onChange={(e) => setQuickAddLeaveModal(prev => ({ ...prev, maxPerYear: e.target.value }))}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none"
                                        min="0"
                                        placeholder="0 for unlimited"
                                    />
                                </div>

                                <div className="grid grid-cols-2 gap-3">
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
                                        <label htmlFor="quick_leave_carry_forward" className="text-sm font-medium text-gray-700 cursor-pointer">Carry Forward</label>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <input
                                            type="checkbox"
                                            id="quick_leave_approval"
                                            checked={quickAddLeaveModal.requiresApproval === 1}
                                            onChange={(e) => setQuickAddLeaveModal(prev => ({ ...prev, requiresApproval: e.target.checked ? 1 : 0 }))}
                                            className="w-4 h-4 rounded text-purple-600 focus:ring-purple-500"
                                        />
                                        <label htmlFor="quick_leave_approval" className="text-sm font-medium text-gray-700 cursor-pointer">Requires Approval</label>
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
                            <form onSubmit={handleQuickAddShift} className="p-4 space-y-4">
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
            </div>
        </div>
    );
}
