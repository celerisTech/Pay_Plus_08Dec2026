"use client";

import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import InputFocusFix from "@/components/InputFocusFix";
import { focusOnPrimary } from "@/lib/utils/fixInputFocus";
import { usePermissions } from "@/lib/auth/PermissionsContext";
import { authenticatedFetch } from "@/app/utils/authHelper";
import { getActiveCompanyId, resolveActiveCompany } from "@/app/utils/companyHelper";
import { getEmployeeDisplayName } from "@/lib/utils/employeeFilter";
import {
    Clock,
    Calendar,
    Building2,
    User,
    Users,
    ShieldCheck,
    Check,
    X,
    AlertTriangle,
    Timer,
    Pencil,
    Trash2,
    Plus,
    CheckCircle2,
    AlertCircle,
    Search,
    History,
    ChevronDown,
    ChevronLeft,
    ChevronRight
} from "lucide-react";

interface OTRule {
    pr_ot_rule_id: number;
    pr_company_id: number;
    pr_employee_id?: number;
    pr_ot_date?: string;
    pr_ot_date_str?: string;
    pr_ot_applicable?: string;
    pr_is_active?: number;
    pr_min_working_hours?: number;
    pr_max_ot_hours?: number;
    pr_ot_rate_per_hour?: number;
    pr_approval_required: number;
    pr_include_pre_shift_ot?: number;
    pr_ot_interval_minutes?: number;
    pr_company_name?: string;
    pr_employee_code?: string;
    pr_first_name?: string;
    pr_middle_name?: string;
    pr_last_name?: string;
    pr_department_id?: number;
    emp_ot_applicable?: string;
    emp_db_id?: number;
    _isDisabledPlaceholder?: boolean;
}

interface Company {
    pr_company_id: number;
    pr_company_name: string;
    pr_company_code: string;
}

interface Employee {
    id?: number;
    pr_employee_id: number;
    pr_employee_code?: string;
    pr_first_name?: string;
    pr_middle_name?: string;
    pr_last_name?: string;
    pr_company_id?: number;
    pr_ot_applicable?: string;
    pr_ot_date?: string | null;
    pr_is_active?: number;
    pr_employment_status?: string;
    pr_department_id?: number;
    pr_department_name?: string;
    pr_designation_id?: number;
    pr_designation_name?: string;
}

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

const isStandardInterval = (val: string | number | null | undefined) => {
    if (val === null || val === undefined) return true;
    const s = val.toString();
    return ['', '0', '15', '30', '45', '60'].includes(s);
};

const isoToDmy = (isoStr: string | null | undefined): string => {
    if (!isoStr) return '';
    const clean = isoStr.split('T')[0].split(' ')[0];
    const parts = clean.split('-');
    if (parts.length === 3 && parts[0].length === 4) {
        // YYYY-MM-DD -> DD-MM-YYYY
        return `${parts[2].padStart(2, '0')}-${parts[1].padStart(2, '0')}-${parts[0]}`;
    }
    return isoStr;
};

const dmyToIso = (dmyStr: string | null | undefined): string | null => {
    if (!dmyStr || !dmyStr.trim()) return null;
    let s = dmyStr.trim().replace(/[\/\.]/g, '-');
    if (/^\d{8}$/.test(s)) {
        s = `${s.slice(0, 2)}-${s.slice(2, 4)}-${s.slice(4, 8)}`;
    }
    const parts = s.split('-');
    if (parts.length === 3) {
        let d = parseInt(parts[0], 10);
        let m = parseInt(parts[1], 10);
        let y = parseInt(parts[2], 10);
        if (y < 100) y += 2000;
        if (!isNaN(d) && !isNaN(m) && !isNaN(y)) {
            const dt = new Date(y, m - 1, d);
            if (dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d) {
                return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
            }
        }
    }
    return null;
};

const isValidPartialDayMonth = (formatted: string): boolean => {
    const parts = formatted.split('-');
    const d = parts[0] || '';
    const m = parts[1] || '';

    if (d.length === 2) {
        const dayNum = parseInt(d, 10);
        if (isNaN(dayNum) || dayNum < 1 || dayNum > 31) return false;
    }
    if (m.length === 2) {
        const monthNum = parseInt(m, 10);
        if (isNaN(monthNum) || monthNum < 1 || monthNum > 12) return false;
    }
    return true;
};

const buildDmyCandidate = (cleaned: string, isDeleting: boolean): string => {
    if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) {
        return isoToDmy(cleaned);
    }

    const hyphenCount = (cleaned.match(/-/g) || []).length;

    if (hyphenCount >= 2) {
        const parts = cleaned.split('-');
        const d = (parts[0] || '').slice(0, 2);
        const m = (parts[1] || '').slice(0, 2);
        const y = (parts[2] || '').slice(0, 4);
        return `${d}-${m}-${y}`;
    }

    if (hyphenCount === 1) {
        const [part1, part2] = cleaned.split('-');
        if (part1.length <= 1) {
            if (part2.length <= 2) {
                return `${part1}-${part2}`;
            }
            return `${part1}-${part2.slice(0, 2)}-${part2.slice(2, 6)}`;
        }
        const d = part1.slice(0, 2);
        const restDigits = part2.replace(/\D/g, '');
        if (restDigits.length === 0) {
            return `${d}-`;
        }
        if (restDigits.length === 1) {
            return `${d}-${restDigits}`;
        }
        if (restDigits.length === 2) {
            return isDeleting ? `${d}-${restDigits}` : `${d}-${restDigits}-`;
        }
        return `${d}-${restDigits.slice(0, 2)}-${restDigits.slice(2, 6)}`;
    }

    const digits = cleaned.replace(/\D/g, '').slice(0, 8);
    if (digits.length < 2) return digits;
    if (digits.length === 2) {
        return isDeleting ? digits : `${digits}-`;
    }
    if (digits.length < 4) {
        return `${digits.slice(0, 2)}-${digits.slice(2)}`;
    }
    if (digits.length === 4) {
        return isDeleting ? `${digits.slice(0, 2)}-${digits.slice(2)}` : `${digits.slice(0, 2)}-${digits.slice(2)}-`;
    }
    return `${digits.slice(0, 2)}-${digits.slice(2, 4)}-${digits.slice(4, 8)}`;
};

const formatDmyInput = (rawValue: string, prevValue: string): string => {
    let cleaned = rawValue.replace(/[\/\.]/g, '-').replace(/[^\d-]/g, '');
    cleaned = cleaned.replace(/-{2,}/g, '-');

    const isDeleting = rawValue.length < prevValue.length;
    const candidate = buildDmyCandidate(cleaned, isDeleting);

    if (!isDeleting && !isValidPartialDayMonth(candidate)) {
        return prevValue;
    }
    return candidate;
};

const matchesEmployeeNameOrId = (
    emp: {
        pr_employee_id?: number | string | null;
        pr_first_name?: string | null;
        pr_middle_name?: string | null;
        pr_last_name?: string | null;
        full_name?: string | null;
        employee_name?: string | null;
        pr_employee_name?: string | null;
        pr_name?: string | null;
        name?: string | null;
    },
    rawQuery: string
): boolean => {
    const query = rawQuery.trim();
    if (!query) return true;
    const lower = query.toLowerCase();

    const strippedNumber = lower.replace(/^(?:emp\s*id|emp|id|#)[\s:#_-]*/i, '').trim();
    if (strippedNumber.length > 0 && /^\d+$/.test(strippedNumber)) {
        const numNoZero = strippedNumber.replace(/^0+/, '') || '0';
        const empIdStr = emp.pr_employee_id != null ? String(emp.pr_employee_id).trim() : '';
        const empIdNoZero = empIdStr.replace(/^0+/, '') || '0';
        return empIdStr === strippedNumber || empIdNoZero === numNoZero;
    }

    const displayName = getEmployeeDisplayName(emp, '').toLowerCase();
    return displayName.includes(lower);
};

export default function OTRulesPage() {
    const { hasPermission } = usePermissions();
    const router = useRouter();

    const [rules, setRules] = useState<OTRule[]>([]);
    const [companies, setCompanies] = useState<Company[]>([]);
    const [selectedCompanyId, setSelectedCompanyId] = useState<string>(() => getActiveCompanyId());
    const [departments, setDepartments] = useState<any[]>([]);
    const [selectedDepartmentId, setSelectedDepartmentId] = useState<string>("");
    const [employees, setEmployees] = useState<Employee[]>([]);
    const [loading, setLoading] = useState(true);
    const [message, setMessage] = useState("");
    const [showModal, setShowModal] = useState(false);
    const [editingRule, setEditingRule] = useState<OTRule | null>(null);
    const [ruleScope, setRuleScope] = useState<'company' | 'employee'>('company');
    const [deleteModalOpen, setDeleteModalOpen] = useState(false);
    const [ruleToDelete, setRuleToDelete] = useState<number | null>(null);
    const [submitting, setSubmitting] = useState(false);
    const [activeTab, setActiveTab] = useState<'company' | 'employee'>('company');
    const [empSearchQuery, setEmpSearchQuery] = useState("");
    const [selectedCompanyEmpIds, setSelectedCompanyEmpIds] = useState<number[]>([]);
    const [companyEmpSearchQuery, setCompanyEmpSearchQuery] = useState("");
    const [companyOtStatusFilter, setCompanyOtStatusFilter] = useState<'all' | 'on' | 'off'>('all');
    const [selectedEmpRuleIds, setSelectedEmpRuleIds] = useState<number[]>([]);
    const [empOtStatusFilter, setEmpOtStatusFilter] = useState<'all' | 'on' | 'off'>('all');
    const [bulkUpdating, setBulkUpdating] = useState(false);
    const [bulkEffectiveDate, setBulkEffectiveDate] = useState(() => new Date().toISOString().slice(0, 10));
    const [bulkConfirmModal, setBulkConfirmModal] = useState<{
        targetScope: 'company' | 'employee';
        otApplicable: 'YES' | 'NO';
        count: number;
    } | null>(null);
    const [selectedModalEmpIds, setSelectedModalEmpIds] = useState<number[]>([]);
    const [modalEmpSearchQuery, setModalEmpSearchQuery] = useState("");
    const [showHistoryModal, setShowHistoryModal] = useState(false);
    const [historyEmployeeTarget, setHistoryEmployeeTarget] = useState<{ id: number; name: string } | null>(null);
    const [employeeActivityLogs, setEmployeeActivityLogs] = useState<Array<{ id?: number; pr_log_id?: number; action_type?: string; old_data?: string | null; new_data?: string | null; pr_new_value?: string | null; pr_created_at?: string; created_at?: string }>>([]);

    useEffect(() => {
        if (!showHistoryModal || !historyEmployeeTarget) {
            setEmployeeActivityLogs([]);
            return;
        }
        let cancelled = false;
        authenticatedFetch(`/api/overtime-rules?companyId=${selectedCompanyId}&historyEmployeeId=${historyEmployeeTarget.id}`)
            .then((r) => r.json())
            .then((d) => {
                if (!cancelled && d?.success && Array.isArray(d.activityLogs)) {
                    setEmployeeActivityLogs(d.activityLogs);
                }
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [showHistoryModal, historyEmployeeTarget, selectedCompanyId]);
    const [displayDate, setDisplayDate] = useState("");
    const [calendarOpen, setCalendarOpen] = useState(false);
    const [calendarViewDate, setCalendarViewDate] = useState<{ year: number; month: number }>(() => {
        const now = new Date();
        return { year: now.getFullYear(), month: now.getMonth() };
    });
    const [calendarCoords, setCalendarCoords] = useState<{ left: number; bottom: number } | null>(null);
    const dateContainerRef = useRef<HTMLDivElement>(null);
    const dateInputRef = useRef<HTMLInputElement>(null);
    const calendarPopoverRef = useRef<HTMLDivElement>(null);
    const [empDropdownSearch, setEmpDropdownSearch] = useState("");
    const [empDropdownOpen, setEmpDropdownOpen] = useState(false);
    const [empHighlightIdx, setEmpHighlightIdx] = useState(-1);
    const empDropdownRef = useRef<HTMLDivElement>(null);
    const [modalError, setModalError] = useState("");
    const pageRef = useRef<HTMLDivElement>(null);
    const [pageLeft, setPageLeft] = useState(0);

    const updatePageLeft = useCallback(() => {
        if (pageRef.current) {
            const rect = pageRef.current.getBoundingClientRect();
            setPageLeft(Math.max(0, Math.round(rect.left)));
        }
    }, []);

    useEffect(() => {
        updatePageLeft();
        window.addEventListener('resize', updatePageLeft);
        let observer: ResizeObserver | null = null;
        if (pageRef.current && typeof ResizeObserver !== 'undefined') {
            observer = new ResizeObserver(updatePageLeft);
            observer.observe(pageRef.current);
        }
        return () => {
            window.removeEventListener('resize', updatePageLeft);
            observer?.disconnect();
        };
    }, [updatePageLeft]);

    const [formErrors, setFormErrors] = useState<{ pr_ot_date?: string; pr_ot_rate_per_hour?: string; pr_employee_id?: string }>({});

    const [formData, setFormData] = useState({
        pr_company_id: '',
        pr_employee_id: '',
        pr_ot_date: '',
        pr_min_working_hours: '',
        pr_max_ot_hours: '',
        pr_ot_rate_per_hour: '',
        pr_approval_required: false,
        pr_include_pre_shift_ot: false,
        pr_ot_interval_minutes: ''
    });
    const [timeInputs, setTimeInputs] = useState({
        minHours: '',
        minMinutes: '',
        maxHours: '',
        maxMinutes: ''
    });
    const [isCustomInterval, setIsCustomInterval] = useState(false);

    useEffect(() => {
        fetchCompanies();

        const handleCompanySwitched = (e: Event) => {
            const newComp = (e as CustomEvent<{ pr_company_id?: number | string; company_id?: number | string; id?: number | string } | undefined>).detail;
            const nextId = newComp?.pr_company_id || newComp?.company_id || newComp?.id;
            if (nextId) {
                setSelectedCompanyId(String(nextId));
            }
        };
        window.addEventListener('company-switched', handleCompanySwitched);
        return () => window.removeEventListener('company-switched', handleCompanySwitched);
    }, []);

    // Fetch rules, departments, and employees when company changes
    useEffect(() => {
        if (selectedCompanyId) {
            fetchRules(selectedCompanyId);
            fetchDepartments(selectedCompanyId);
            fetchEmployees(parseInt(selectedCompanyId));
        }
    }, [selectedCompanyId]);

    useEffect(() => {
        if (formData.pr_company_id && formData.pr_company_id !== selectedCompanyId) {
            fetchEmployees(parseInt(formData.pr_company_id));
        }
    }, [formData.pr_company_id, selectedCompanyId]);

    useEffect(() => {
        if (!message) return;
        const timer = setTimeout(() => {
            setMessage('');
        }, 4000);
        return () => clearTimeout(timer);
    }, [message]);

    const fetchCompanies = async () => {
        try {
            const res = await authenticatedFetch("/api/company");
            const data = await res.json();
            if (data.success) {
                const companyList = data.data || [];
                setCompanies(companyList);
                if (companyList.length > 0 && !selectedCompanyId) {
                    const resolved = resolveActiveCompany(companyList);
                    const activeId = resolved?.pr_company_id || getActiveCompanyId() || companyList[0].pr_company_id;
                    setSelectedCompanyId(String(activeId));
                } else if (companyList.length === 0 && !selectedCompanyId) {
                    setLoading(false);
                }
            } else if (!selectedCompanyId) {
                setLoading(false);
            }
        } catch (error) {
            console.error("Error fetching companies:", error);
            if (!selectedCompanyId) {
                setLoading(false);
            }
        }
    };

    const fetchEmployees = async (companyId: number) => {
        try {
            const res = await authenticatedFetch(`/api/employee?companyId=${companyId}&exclude_photo=true&limit=all&include_drivers=true`);
            const data = await res.json();
            if (data.success) {
                setEmployees(data.data || []);
            }
        } catch (error) {
            console.error("Error fetching employees:", error);
        }
    };

    const fetchDepartments = async (companyId: string) => {
        try {
            const res = await authenticatedFetch(`/api/department?companyId=${companyId}`);
            const data = await res.json();
            if (res.ok && data.success) setDepartments(data.data || []);
        } catch (err) {
            console.error(err);
        }
    };

    const fetchRules = async (companyId?: string) => {
        try {
            setLoading(true);
            const queryCompanyId = companyId || selectedCompanyId;
            const url = `/api/overtime-rules?companyId=${queryCompanyId}`;

            const res = await authenticatedFetch(url);
            const data = await res.json();
            if (res.ok && data.success) {
                setRules(data.data || []);
            } else {
                console.error("Failed to load OT rules:", data.message || res.statusText);
                setMessage(data.message || "Error loading OT rules");
            }
        } catch (error: any) {
            console.error("Error fetching OT rules:", error);
            setMessage("Error loading OT rules: " + (error.message || "Unknown error"));
        } finally {
            setLoading(false);
        }
    };

    const handleOpenModal = (rule?: OTRule) => {
        updatePageLeft();
        setFormErrors({});
        setModalError("");
        setEmpDropdownSearch("");
        setEmpDropdownOpen(false);
        setEmpHighlightIdx(-1);
        setCalendarOpen(false);
        setModalEmpSearchQuery("");
        if (rule) {
            setEditingRule(rule);
            setRuleScope(rule.pr_employee_id ? 'employee' : 'company');
            setSelectedModalEmpIds(rule.pr_employee_id ? [rule.pr_employee_id] : []);
            const rawDate = rule.pr_ot_date_str || (rule.pr_ot_date ? String(rule.pr_ot_date).split('T')[0] : '');
            const intervalStr = rule.pr_ot_interval_minutes && rule.pr_ot_interval_minutes > 0 ? rule.pr_ot_interval_minutes.toString() : '';
            setIsCustomInterval(intervalStr !== '' && !isStandardInterval(intervalStr));
            setFormData({
                pr_company_id: rule.pr_company_id.toString(),
                pr_employee_id: rule.pr_employee_id?.toString() || '',
                pr_ot_date: rawDate,
                pr_min_working_hours: rule.pr_min_working_hours !== null && rule.pr_min_working_hours !== undefined ? rule.pr_min_working_hours.toString() : '',
                pr_max_ot_hours: rule.pr_max_ot_hours !== null && rule.pr_max_ot_hours !== undefined ? rule.pr_max_ot_hours.toString() : '',
                pr_ot_rate_per_hour: rule.pr_ot_rate_per_hour !== null && rule.pr_ot_rate_per_hour !== undefined ? rule.pr_ot_rate_per_hour.toString() : '',
                pr_approval_required: rule.pr_approval_required === 1,
                pr_include_pre_shift_ot: rule.pr_include_pre_shift_ot === 1,
                pr_ot_interval_minutes: intervalStr
            });
            const minHM = splitDecimalToHM(rule.pr_min_working_hours);
            const maxHM = splitDecimalToHM(rule.pr_max_ot_hours);
            setTimeInputs({
                minHours: minHM.h,
                minMinutes: minHM.m,
                maxHours: maxHM.h,
                maxMinutes: maxHM.m
            });
            setDisplayDate(isoToDmy(rawDate));
        } else {
            setEditingRule(null);
            setRuleScope(activeTab === 'employee' ? 'employee' : 'company');
            setSelectedModalEmpIds([]);
            setIsCustomInterval(false);
            setFormData({
                pr_company_id: selectedCompanyId || (companies[0]?.pr_company_id ? String(companies[0].pr_company_id) : ''),
                pr_employee_id: '',
                pr_ot_date: '',
                pr_min_working_hours: '',
                pr_max_ot_hours: '',
                pr_ot_rate_per_hour: '',
                pr_approval_required: false,
                pr_include_pre_shift_ot: false,
                pr_ot_interval_minutes: ''
            });
            setTimeInputs({ minHours: '', minMinutes: '', maxHours: '', maxMinutes: '' });
            setDisplayDate('');
        }
        setShowModal(true);
    };

    const handleOpenModalForEmployees = (empIds: number[]) => {
        updatePageLeft();
        setFormErrors({});
        setModalError("");
        setEmpDropdownSearch("");
        setEmpDropdownOpen(false);
        setEmpHighlightIdx(-1);
        setCalendarOpen(false);
        setEditingRule(null);
        setRuleScope('employee');
        setSelectedModalEmpIds(empIds);
        setModalEmpSearchQuery("");
        setIsCustomInterval(false);
        setFormData({
            pr_company_id: selectedCompanyId || (companies[0]?.pr_company_id ? String(companies[0].pr_company_id) : ''),
            pr_employee_id: empIds.length === 1 ? String(empIds[0]) : '',
            pr_ot_date: '',
            pr_min_working_hours: '',
            pr_max_ot_hours: '',
            pr_ot_rate_per_hour: '',
            pr_approval_required: false,
            pr_include_pre_shift_ot: false,
            pr_ot_interval_minutes: ''
        });
        setTimeInputs({ minHours: '', minMinutes: '', maxHours: '', maxMinutes: '' });
        setDisplayDate('');
        setShowModal(true);
    };

    const handleCloseModal = () => {
        setShowModal(false);
        setEditingRule(null);
        setDisplayDate('');
        setEmpDropdownSearch('');
        setEmpDropdownOpen(false);
        setEmpHighlightIdx(-1);
        setCalendarOpen(false);
        setModalError('');
        setSelectedModalEmpIds([]);
        setModalEmpSearchQuery('');
        setIsCustomInterval(false);
        setFormData({
            pr_company_id: '',
            pr_employee_id: '',
            pr_ot_date: '',
            pr_min_working_hours: '',
            pr_max_ot_hours: '',
            pr_ot_rate_per_hour: '',
            pr_approval_required: false,
            pr_include_pre_shift_ot: false,
            pr_ot_interval_minutes: ''
        });
        setTimeInputs({ minHours: '', minMinutes: '', maxHours: '', maxMinutes: '' });
        setFormErrors({});
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        try {
            setMessage('');
            setModalError('');
            setSubmitting(true);
            const method = editingRule ? 'PUT' : 'POST';
            const nextErrors: { pr_ot_date?: string; pr_ot_rate_per_hour?: string; pr_employee_id?: string } = {};

            const resolvedIso = dmyToIso(displayDate);
            if (!resolvedIso) {
                nextErrors.pr_ot_date = displayDate.trim()
                    ? 'Please enter a valid date (DD-MM-YYYY)'
                    : 'From Date is required (format: DD-MM-YYYY)';
            } else if (resolvedIso !== formData.pr_ot_date) {
                setFormData(prev => ({ ...prev, pr_ot_date: resolvedIso }));
            }

            const rate = parseFloat(formData.pr_ot_rate_per_hour);
            if (isNaN(rate) || rate <= 0) {
                nextErrors.pr_ot_rate_per_hour = 'OT Rate Per Hour is required and must be greater than 0';
            }

            if (!editingRule && ruleScope === 'employee' && selectedModalEmpIds.length === 0) {
                nextErrors.pr_employee_id = 'Please select at least one employee for this individual rule';
            }

            if (Object.keys(nextErrors).length > 0) {
                setFormErrors(nextErrors);
                setSubmitting(false);
                const focusField = nextErrors.pr_ot_date ? 'pr_ot_date' : (nextErrors.pr_ot_rate_per_hour ? 'pr_ot_rate_per_hour' : '');
                if (focusField) {
                    setTimeout(() => {
                        const el = document.querySelector(`[name="${focusField}"]`) as HTMLElement | null;
                        el?.focus();
                        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    }, 50);
                }
                return;
            }
            setFormErrors({});

            const body = editingRule
                ? {
                    pr_ot_rule_id: editingRule.pr_ot_rule_id,
                    pr_ot_date: resolvedIso,
                    pr_min_working_hours: formData.pr_min_working_hours ? parseFloat(formData.pr_min_working_hours) : null,
                    pr_max_ot_hours: formData.pr_max_ot_hours ? parseFloat(formData.pr_max_ot_hours) : null,
                    pr_ot_rate_per_hour: rate,
                    pr_approval_required: formData.pr_approval_required,
                    pr_include_pre_shift_ot: formData.pr_include_pre_shift_ot,
                    pr_ot_interval_minutes: formData.pr_ot_interval_minutes ? parseInt(formData.pr_ot_interval_minutes) : null
                }
                : {
                    pr_company_id: parseInt(formData.pr_company_id),
                    pr_employee_id: ruleScope === 'employee' && selectedModalEmpIds.length === 1 ? selectedModalEmpIds[0] : null,
                    pr_employee_ids: ruleScope === 'employee' ? selectedModalEmpIds : [],
                    include_company_wide: ruleScope === 'company',
                    pr_ot_date: resolvedIso,
                    pr_min_working_hours: formData.pr_min_working_hours ? parseFloat(formData.pr_min_working_hours) : null,
                    pr_max_ot_hours: formData.pr_max_ot_hours ? parseFloat(formData.pr_max_ot_hours) : null,
                    pr_ot_rate_per_hour: rate,
                    pr_approval_required: formData.pr_approval_required,
                    pr_include_pre_shift_ot: formData.pr_include_pre_shift_ot,
                    pr_ot_interval_minutes: formData.pr_ot_interval_minutes ? parseInt(formData.pr_ot_interval_minutes) : null
                };

            const res = await authenticatedFetch('/api/overtime-rules', {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });

            const data = await res.json();
            if (data.success) {
                setMessage(data.message || (editingRule ? 'OT rule updated successfully' : 'OT rule created successfully'));
                handleCloseModal();
                setSelectedCompanyEmpIds([]);
                setSelectedEmpRuleIds([]);
                setSelectedModalEmpIds([]);
                fetchRules(selectedCompanyId);
                if (selectedCompanyId) {
                    fetchEmployees(parseInt(selectedCompanyId));
                }
                setTimeout(() => focusOnPrimary(), 100);
            } else {
                setModalError(data.message || 'Failed to save OT rule');
            }
        } catch (error) {
            console.error("Error saving OT rule:", error);
            setModalError("Failed to save OT rule");
        } finally {
            setSubmitting(false);
        }
    };

    const handleDelete = async () => {
        if (!ruleToDelete) return;
        setSubmitting(true);
        try {
            const res = await authenticatedFetch(`/api/overtime-rules?id=${ruleToDelete}`, {
                method: 'DELETE'
            });

            const data = await res.json();
            if (data.success) {
                setMessage("OT rule deleted successfully");
                fetchRules(selectedCompanyId);
                setDeleteModalOpen(false);
                setRuleToDelete(null);
                setTimeout(() => focusOnPrimary(), 100);
            } else {
                setMessage(data.message || "Failed to delete OT rule");
            }
        } catch (error) {
            console.error("Error deleting OT rule:", error);
            setMessage("Failed to delete OT rule");
        } finally {
            setSubmitting(false);
        }
    };

    // Helper functions for hours and minutes inputs (allows '0' / '00' explicitly)
    const splitDecimalToHM = (val: number | string | null | undefined): { h: string; m: string } => {
        if (val === null || val === undefined || val === '') return { h: '', m: '' };
        const num = typeof val === 'number' ? val : parseFloat(String(val));
        if (isNaN(num) || num < 0) return { h: '', m: '' };
        let h = Math.floor(num);
        let m = Math.round((num % 1) * 60);
        if (m >= 60) {
            h += 1;
            m = 0;
        }
        return { h: String(h), m: String(m) };
    };

    const handleTimeInputChange = (
        field: 'pr_min_working_hours' | 'pr_max_ot_hours',
        part: 'hours' | 'minutes',
        rawValue: string
    ) => {
        const digitsOnly = rawValue.replace(/\D/g, '').slice(0, 2);
        const maxVal = part === 'hours' ? 23 : 59;
        const clamped = digitsOnly !== '' && parseInt(digitsOnly, 10) > maxVal ? String(maxVal) : digitsOnly;

        const isMin = field === 'pr_min_working_hours';
        const nextH = part === 'hours' ? clamped : (isMin ? timeInputs.minHours : timeInputs.maxHours);
        const nextM = part === 'minutes' ? clamped : (isMin ? timeInputs.minMinutes : timeInputs.maxMinutes);

        setTimeInputs(prev => ({
            ...prev,
            ...(isMin
                ? { minHours: nextH, minMinutes: nextM }
                : { maxHours: nextH, maxMinutes: nextM })
        }));

        if (nextH === '' && nextM === '') {
            setFormData(prev => ({ ...prev, [field]: '' }));
        } else {
            const h = parseInt(nextH || '0', 10) || 0;
            const m = Math.min(59, Math.max(0, parseInt(nextM || '0', 10) || 0));
            const decimal = parseFloat((h + m / 60).toFixed(4));
            setFormData(prev => ({ ...prev, [field]: decimal.toString() }));
        }
    };

    const getRuleSortKey = (r: OTRule) => {
        const eff = String(r.pr_ot_date_str || r.pr_ot_date || '').split('T')[0];
        return { eff, id: Number(r.pr_ot_rule_id || 0), active: Number(r.pr_is_active) === 1 ? 1 : 0 };
    };

    const sortRulesNewestFirst = (list: OTRule[]) => {
        return [...list].sort((a, b) => {
            const ka = getRuleSortKey(a);
            const kb = getRuleSortKey(b);
            if (kb.active !== ka.active) return kb.active - ka.active;
            if (kb.eff !== ka.eff) return kb.eff.localeCompare(ka.eff);
            return kb.id - ka.id;
        });
    };

    const isActiveRuleRow = (r: OTRule) => {
        const notInactive =
            r.pr_is_active === null ||
            r.pr_is_active === undefined ||
            (Number(r.pr_is_active) !== 0 && (r.pr_is_active as unknown) !== false);
        return notInactive && String(r.pr_ot_applicable || 'YES').toUpperCase() !== 'NO';
    };

    // Only the single active rule for Company Rules (no historical rows)
    const companyRules = useMemo(() => {
        const activeCandidates = sortRulesNewestFirst(
            rules.filter(r => !r.pr_employee_id && isActiveRuleRow(r))
        );
        return activeCandidates.length > 0 ? [activeCandidates[0]] : [];
    }, [rules]);

    // Lookup employee record by either business pr_employee_id or DB pk id
    const employeeByIdMap = useMemo(() => {
        const map = new Map<number, Employee>();
        for (const emp of employees) {
            if (emp.pr_employee_id != null) map.set(Number(emp.pr_employee_id), emp);
            if (emp.id != null) map.set(Number(emp.id), emp);
        }
        return map;
    }, [employees]);

    const isEmployeeOtDisabled = useCallback((empId?: number | null, rule?: OTRule | null): boolean => {
        if (empId != null) {
            const emp = employeeByIdMap.get(Number(empId));
            if (emp && emp.pr_ot_applicable !== undefined) {
                return String(emp.pr_ot_applicable).trim().toUpperCase() === 'NO';
            }
        }
        if (rule?.emp_ot_applicable !== undefined) {
            return String(rule.emp_ot_applicable).trim().toUpperCase() === 'NO';
        }
        return false;
    }, [employeeByIdMap]);

    // One row per employee who currently has an active individual OT rule:
    // - Inactive rules (pr_is_active = 0) are permanently stopped and stay only in History;
    //   when OT is re-enabled later, the current Company OT Rule applies instead.
    // - If an active individual rule exists while Employee Master has OT Applicable = NO, show Inactive placeholder.
    const employeeRules = useMemo(() => {
        const allEmpRules = sortRulesNewestFirst(rules.filter(r => Boolean(r.pr_employee_id)));
        const groupedByEmp = new Map<string, OTRule[]>();
        for (const r of allEmpRules) {
            const key = String(r.pr_employee_id);
            if (!groupedByEmp.has(key)) groupedByEmp.set(key, []);
            groupedByEmp.get(key)!.push(r);
        }

        const displayRows: OTRule[] = [];
        for (const empRuleList of groupedByEmp.values()) {
            const activeRule = empRuleList.find(r => isActiveRuleRow(r));
            if (!activeRule) continue;
            const disabled = isEmployeeOtDisabled(activeRule.pr_employee_id, activeRule);
            if (disabled) continue;
            displayRows.push(activeRule);
        }

        return displayRows.filter(r => {
            if (selectedDepartmentId && String(r.pr_department_id) !== String(selectedDepartmentId)) return false;
            return matchesEmployeeNameOrId(r, empSearchQuery);
        });
    }, [rules, selectedDepartmentId, empSearchQuery, isEmployeeOtDisabled]);

    // Set of employee IDs who currently have an active individual rule (excludes permanently stopped pr_is_active = 0 rules)
    const employeeIdsWithIndividualRule = useMemo(() => {
        const ids = new Set<number>();
        for (const r of rules) {
            if (r.pr_employee_id && isActiveRuleRow(r)) {
                ids.add(Number(r.pr_employee_id));
                if (r.emp_db_id != null) ids.add(Number(r.emp_db_id));
            }
        }
        return ids;
    }, [rules]);

    // Active employees who do not have an individual rule (covers both OT ON and OT OFF so admin can bulk enable/disable)
    const companyCoveredEmployees = useMemo(() => {
        return employees.filter(emp => {
            const hasCustomRule =
                employeeIdsWithIndividualRule.has(Number(emp.pr_employee_id)) ||
                (emp.id != null && employeeIdsWithIndividualRule.has(Number(emp.id)));
            const isActive = emp.pr_is_active === undefined || emp.pr_is_active === null || Number(emp.pr_is_active) === 1;
            return !hasCustomRule && isActive;
        });
    }, [employees, employeeIdsWithIndividualRule]);

    const companyOtCounts = useMemo(() => {
        let enabled = 0;
        let disabled = 0;
        for (const emp of companyCoveredEmployees) {
            const isOtYes = String(emp.pr_ot_applicable || '').trim().toUpperCase() === 'YES';
            if (isOtYes) enabled++;
            else disabled++;
        }
        return { total: companyCoveredEmployees.length, enabled, disabled };
    }, [companyCoveredEmployees]);

    // Filtered by companyEmpSearchQuery and companyOtStatusFilter
    const filteredCompanyCoveredEmployees = useMemo(() => {
        const q = companyEmpSearchQuery.trim();
        return companyCoveredEmployees.filter(emp => {
            const isOtYes = String(emp.pr_ot_applicable || '').trim().toUpperCase() === 'YES';
            if (companyOtStatusFilter === 'on' && !isOtYes) return false;
            if (companyOtStatusFilter === 'off' && isOtYes) return false;
            if (!q) return true;
            return matchesEmployeeNameOrId(emp, q);
        });
    }, [companyCoveredEmployees, companyEmpSearchQuery, companyOtStatusFilter]);

    const isAllCompanyEmpsSelected = useMemo(() => {
        if (filteredCompanyCoveredEmployees.length === 0) return false;
        return filteredCompanyCoveredEmployees.every(emp => selectedCompanyEmpIds.includes(emp.pr_employee_id));
    }, [filteredCompanyCoveredEmployees, selectedCompanyEmpIds]);

    const handleToggleSelectAllCompanyEmps = () => {
        if (isAllCompanyEmpsSelected) {
            const filteredIds = new Set(filteredCompanyCoveredEmployees.map(e => e.pr_employee_id));
            setSelectedCompanyEmpIds(prev => prev.filter(id => !filteredIds.has(id)));
        } else {
            const currentSelected = new Set(selectedCompanyEmpIds);
            filteredCompanyCoveredEmployees.forEach(e => currentSelected.add(e.pr_employee_id));
            setSelectedCompanyEmpIds(Array.from(currentSelected));
        }
    };

    const handleToggleCompanyEmp = (empId: number) => {
        setSelectedCompanyEmpIds(prev =>
            prev.includes(empId) ? prev.filter(id => id !== empId) : [...prev, empId]
        );
    };

    const empRuleOtCounts = useMemo(() => {
        let enabled = 0;
        let disabled = 0;
        for (const r of employeeRules) {
            if (r._isDisabledPlaceholder) disabled++;
            else enabled++;
        }
        return { total: employeeRules.length, enabled, disabled };
    }, [employeeRules]);

    const filteredEmployeeRules = useMemo(() => {
        return employeeRules.filter(r => {
            const isOff = Boolean(r._isDisabledPlaceholder);
            if (empOtStatusFilter === 'on' && isOff) return false;
            if (empOtStatusFilter === 'off' && !isOff) return false;
            return true;
        });
    }, [employeeRules, empOtStatusFilter]);

    const selectableEmpRuleIds = useMemo(() => {
        return filteredEmployeeRules
            .map(r => Number(r.pr_employee_id))
            .filter(id => !Number.isNaN(id) && id > 0);
    }, [filteredEmployeeRules]);

    const isAllEmpRulesSelected = useMemo(() => {
        if (selectableEmpRuleIds.length === 0) return false;
        return selectableEmpRuleIds.every(id => selectedEmpRuleIds.includes(id));
    }, [selectableEmpRuleIds, selectedEmpRuleIds]);

    const handleToggleSelectAllEmpRules = () => {
        if (isAllEmpRulesSelected) {
            const filteredIds = new Set(selectableEmpRuleIds);
            setSelectedEmpRuleIds(prev => prev.filter(id => !filteredIds.has(id)));
        } else {
            const currentSelected = new Set(selectedEmpRuleIds);
            selectableEmpRuleIds.forEach(id => currentSelected.add(id));
            setSelectedEmpRuleIds(Array.from(currentSelected));
        }
    };

    const handleToggleEmpRule = (empId: number) => {
        setSelectedEmpRuleIds(prev =>
            prev.includes(empId) ? prev.filter(id => id !== empId) : [...prev, empId]
        );
    };

    const handleOpenBulkConfirm = (targetScope: 'company' | 'employee', otApplicable: 'YES' | 'NO') => {
        const employeeIds = targetScope === 'company' ? selectedCompanyEmpIds : selectedEmpRuleIds;
        if (employeeIds.length === 0 || bulkUpdating) return;
        updatePageLeft();
        setBulkEffectiveDate(new Date().toISOString().slice(0, 10));
        setBulkConfirmModal({
            targetScope,
            otApplicable,
            count: employeeIds.length
        });
    };

    const handleBulkToggleOt = async (targetScope: 'company' | 'employee', otApplicable: 'YES' | 'NO') => {
        const employeeIds = targetScope === 'company' ? selectedCompanyEmpIds : selectedEmpRuleIds;
        if (!selectedCompanyId || employeeIds.length === 0 || bulkUpdating) return;
        if (!bulkEffectiveDate) {
            setMessage('Please select an effective date.');
            return;
        }

        try {
            setBulkUpdating(true);
            const res = await authenticatedFetch('/api/overtime-rules', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    companyId: selectedCompanyId,
                    employeeIds,
                    otApplicable,
                    effectiveDate: bulkEffectiveDate
                })
            });
            const data = await res.json();
            if (res.ok && data.success) {
                setMessage(data.message || `OT ${otApplicable === 'YES' ? 'enabled' : 'disabled'} successfully`);
                if (targetScope === 'company') {
                    setSelectedCompanyEmpIds([]);
                } else {
                    setSelectedEmpRuleIds([]);
                }
                setBulkConfirmModal(null);
                await Promise.all([
                    fetchRules(selectedCompanyId),
                    fetchEmployees(parseInt(selectedCompanyId))
                ]);
            } else {
                setMessage(data.message || 'Failed to update OT applicability');
            }
        } catch (err: any) {
            console.error('Error updating bulk OT applicability:', err);
            setMessage(err.message || 'Error updating OT applicability');
        } finally {
            setBulkUpdating(false);
        }
    };

    // Modal employee list (strictly filtered by Employee Name or Emp ID)
    const modalFilteredEmployees = useMemo(() => {
        const q = modalEmpSearchQuery.trim();
        if (!q) return employees;
        return employees.filter(emp => matchesEmployeeNameOrId(emp, q));
    }, [employees, modalEmpSearchQuery]);

    const selectedModalEmployees = useMemo(() => {
        if (selectedModalEmpIds.length === 0) return [];
        const selectedSet = new Set(selectedModalEmpIds);
        return employees.filter(e => selectedSet.has(e.pr_employee_id));
    }, [employees, selectedModalEmpIds]);

    const isAllModalFilteredSelected = useMemo(() => {
        if (modalFilteredEmployees.length === 0) return false;
        return modalFilteredEmployees.every(emp => selectedModalEmpIds.includes(emp.pr_employee_id));
    }, [modalFilteredEmployees, selectedModalEmpIds]);

    const handleToggleSelectAllModal = () => {
        if (isAllModalFilteredSelected) {
            const filteredIds = new Set(modalFilteredEmployees.map(e => e.pr_employee_id));
            setSelectedModalEmpIds(prev => prev.filter(id => !filteredIds.has(id)));
        } else {
            const currentSelected = new Set(selectedModalEmpIds);
            modalFilteredEmployees.forEach(e => currentSelected.add(e.pr_employee_id));
            setSelectedModalEmpIds(Array.from(currentSelected));
        }
    };

    const handleToggleModalEmp = (empId: number) => {
        setSelectedModalEmpIds(prev => {
            const next = prev.includes(empId) ? prev.filter(id => id !== empId) : [...prev, empId];
            if (next.length > 0) {
                setFormErrors(errs => ({ ...errs, pr_employee_id: undefined }));
            }
            return next;
        });
    };

    const todayIstStr = useMemo(() => {
        const nowUtc = new Date();
        const istTime = new Date(nowUtc.getTime() + 5.5 * 60 * 60 * 1000);
        return istTime.toISOString().slice(0, 10);
    }, []);

    const getHistoryStatus = (r: OTRule): 'Active' | 'Scheduled' | 'Inactive' => {
        if (r.pr_employee_id && isEmployeeOtDisabled(r.pr_employee_id, r)) {
            return 'Inactive';
        }
        const eff = String(r.pr_ot_date_str || r.pr_ot_date || '').split('T')[0];
        const app = String(r.pr_ot_applicable || 'YES').toUpperCase();
        if (Number(r.pr_is_active) === 1 && app !== 'NO') return 'Active';
        if (eff && eff > todayIstStr && app !== 'NO') return 'Scheduled';
        return 'Inactive';
    };

    const allCompanyHistoryRules = useMemo(() => {
        return sortRulesNewestFirst(rules.filter(r => !r.pr_employee_id));
    }, [rules]);

    const selectedEmployeeHistoryRules = useMemo(() => {
        if (!historyEmployeeTarget) return [];
        const empRules = sortRulesNewestFirst(
            rules.filter(r => String(r.pr_employee_id) === String(historyEmployeeTarget.id))
        );
        const hasActiveIndividual = empRules.some(r => isActiveRuleRow(r));
        if (!hasActiveIndividual) {
            const targetEmp = employees.find(e => String(e.pr_employee_id) === String(historyEmployeeTarget.id));
            const isOtYes = String(targetEmp?.pr_ot_applicable || '').trim().toUpperCase() === 'YES';
            const activeCompanyRule = rules.find(r => !r.pr_employee_id && isActiveRuleRow(r));
            if (activeCompanyRule) {
                const empEnabledDate = targetEmp?.pr_ot_date ? String(targetEmp.pr_ot_date).split('T')[0] : null;
                const companyRuleForEmp = {
                    ...activeCompanyRule,
                    ...(empEnabledDate ? { pr_ot_date: empEnabledDate } : {}),
                    ...(isOtYes ? {} : { pr_is_active: 0, pr_ot_applicable: 'NO' }),
                };
                return [companyRuleForEmp, ...empRules];
            }
        }
        return empRules;
    }, [rules, employees, historyEmployeeTarget]);

    const activeCompanyObj = companies.find(c => String(c.pr_company_id) === selectedCompanyId) || companies[0];

    const formatEmployeeOptionLabel = (emp: { pr_employee_id?: number | string; pr_first_name?: string; pr_middle_name?: string; pr_last_name?: string }) => {
        return `${getEmployeeDisplayName(emp)} (Emp ID: ${emp.pr_employee_id})`;
    };

    const selectedModalEmployee = useMemo(
        () => employees.find(emp => String(emp.pr_employee_id) === String(formData.pr_employee_id)) || null,
        [employees, formData.pr_employee_id]
    );

    const filteredModalEmployees = useMemo(() => {
        const query = empDropdownSearch.trim();
        if (!query) return employees;
        if (selectedModalEmployee && query === formatEmployeeOptionLabel(selectedModalEmployee)) {
            return employees;
        }
        return employees.filter(emp => matchesEmployeeNameOrId(emp, query));
    }, [employees, empDropdownSearch, selectedModalEmployee]);

    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (empDropdownRef.current && !empDropdownRef.current.contains(e.target as Node)) {
                setEmpDropdownOpen(false);
            }
            const target = e.target as Node;
            if (
                calendarOpen &&
                dateContainerRef.current && !dateContainerRef.current.contains(target) &&
                calendarPopoverRef.current && !calendarPopoverRef.current.contains(target)
            ) {
                setCalendarOpen(false);
            }
        };
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && calendarOpen) {
                setCalendarOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleKeyDown);
        if (calendarOpen) {
            window.addEventListener('resize', updateCalendarPosition);
            window.addEventListener('scroll', updateCalendarPosition, true);
        }
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKeyDown);
            window.removeEventListener('resize', updateCalendarPosition);
            window.removeEventListener('scroll', updateCalendarPosition, true);
        };
    }, [calendarOpen]);

    const updateCalendarPosition = () => {
        if (!dateContainerRef.current) return;
        const rect = dateContainerRef.current.getBoundingClientRect();
        const popoverWidth = 288;
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - popoverWidth - 8));
        const bottom = Math.max(8, window.innerHeight - rect.top + 8);
        setCalendarCoords({ left, bottom });
    };

    const handleToggleCalendar = () => {
        if (calendarOpen) {
            setCalendarOpen(false);
            return;
        }
        const activeIso = formData.pr_ot_date || dmyToIso(displayDate) || todayIstStr;
        const parts = activeIso.split('-').map(Number);
        if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1])) {
            setCalendarViewDate({ year: parts[0], month: parts[1] - 1 });
        }
        updateCalendarPosition();
        setCalendarOpen(true);
    };

    const handleSelectCalendarIso = (isoVal: string) => {
        setFormData(prev => ({ ...prev, pr_ot_date: isoVal }));
        setDisplayDate(isoToDmy(isoVal));
        setFormErrors(prev => ({ ...prev, pr_ot_date: undefined }));
        setCalendarOpen(false);
    };

    const calendarDays = useMemo(() => {
        const { year, month } = calendarViewDate;
        const firstDayOfMonth = new Date(year, month, 1).getDay();
        const daysInMonth = new Date(year, month + 1, 0).getDate();
        const daysInPrevMonth = new Date(year, month, 0).getDate();
        const cells: { day: number; month: number; year: number; isCurrentMonth: boolean; iso: string }[] = [];

        const toIso = (y: number, mZeroIdx: number, d: number) =>
            `${y}-${String(mZeroIdx + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

        for (let i = firstDayOfMonth - 1; i >= 0; i--) {
            const d = daysInPrevMonth - i;
            const prevMonth = month === 0 ? 11 : month - 1;
            const prevYear = month === 0 ? year - 1 : year;
            cells.push({ day: d, month: prevMonth, year: prevYear, isCurrentMonth: false, iso: toIso(prevYear, prevMonth, d) });
        }
        for (let d = 1; d <= daysInMonth; d++) {
            cells.push({ day: d, month, year, isCurrentMonth: true, iso: toIso(year, month, d) });
        }
        const remaining = 42 - cells.length;
        for (let d = 1; d <= remaining; d++) {
            const nextMonth = month === 11 ? 0 : month + 1;
            const nextYear = month === 11 ? year + 1 : year;
            cells.push({ day: d, month: nextMonth, year: nextYear, isCurrentMonth: false, iso: toIso(nextYear, nextMonth, d) });
        }
        return cells;
    }, [calendarViewDate]);

    const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const currentCalendarYear = new Date().getFullYear();
    const calendarYearOptions = useMemo(() => {
        const minY = Math.min(currentCalendarYear - 10, calendarViewDate.year);
        const maxY = Math.max(currentCalendarYear + 10, calendarViewDate.year);
        const list: number[] = [];
        for (let y = minY; y <= maxY; y++) list.push(y);
        return list;
    }, [currentCalendarYear, calendarViewDate.year]);


    if (!hasPermission('OT_RULES', 'view')) {
        return (
            <div className="min-h-screen bg-slate-50 py-4 px-0 flex items-center justify-center">
                <div className="max-w-md w-full text-center">
                    <div className="bg-white p-8 rounded-3xl border border-rose-100 shadow-xl">
                        <div className="w-16 h-16 bg-rose-50 text-rose-600 rounded-2xl flex items-center justify-center mx-auto mb-4 border border-rose-100">
                            <AlertTriangle className="w-8 h-8" />
                        </div>
                        <h2 className="text-3xl font-bold text-slate-900 mb-2">Access Denied</h2>
                        <p className="text-slate-500 text-base">You do not have permission to view Overtime Rules.</p>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div ref={pageRef} id="main-content" className="min-h-screen bg-slate-50/70 py-3 px-0">
            <div className="w-full space-y-4">

                {/* Top Header Card */}
                <div className="bg-white border-y border-slate-200/80 shadow-xs px-4 py-3.5 sm:px-5 sm:py-4 md:px-6 md:py-5">
                    <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
                        <div className="space-y-1">
                            <div className="flex items-center gap-3">
                                <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-blue-50 border border-blue-100 text-blue-600 flex items-center justify-center flex-shrink-0">
                                    <Clock className="w-5 h-5 sm:w-6 sm:h-6 text-blue-600" />
                                </div>
                                <div>
                                    <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 tracking-tight">OT Rule</h1>
                                    <p className="text-xs sm:text-sm text-slate-500 mt-0.5">Configure company-wide and employee-specific overtime rates, thresholds, and rounding rules</p>
                                </div>
                            </div>
                        </div>

                        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5 sm:gap-3 w-full md:w-auto">
                            {/* Department Filter (Employee Rules only) */}
                            {activeTab === 'employee' && (
                                <select
                                    value={selectedDepartmentId}
                                    onChange={(e) => setSelectedDepartmentId(e.target.value)}
                                    className="w-full sm:w-auto px-4 py-2 text-sm font-semibold bg-white border border-slate-200 rounded-xl text-slate-700 outline-none hover:border-slate-300 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 transition-all cursor-pointer"
                                >
                                    <option value="">All Departments</option>
                                    {departments.map(dept => (
                                        <option key={dept.pr_department_id} value={dept.pr_department_id}>
                                            {dept.pr_department_name}
                                        </option>
                                    ))}
                                </select>
                            )}

                            {/* Add OT Rule Button */}
                            {hasPermission('OT_RULES', 'create') ? (
                                <button
                                    onClick={() => handleOpenModal()}
                                    className="primary-action w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold rounded-xl shadow-sm shadow-blue-600/20 hover:shadow-md transition-all cursor-pointer"
                                >
                                    <Plus className="w-5 h-5" />
                                    <span>Add OT Rule</span>
                                </button>
                            ) : (
                                <div className="px-3.5 py-2 bg-slate-100 text-slate-500 border border-slate-200 text-sm font-bold rounded-xl uppercase text-center">
                                    Read Only
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                {/* Status / Feedback Banner */}
                {message && (
                    <div className={`px-5 py-4 border-y flex items-center justify-between gap-3 animate-in fade-in duration-200 ${message.toLowerCase().includes('error') || message.toLowerCase().includes('fail')
                        ? 'bg-rose-50 border-rose-200 text-rose-800'
                        : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        }`}>
                        <div className="flex items-center gap-2.5 text-sm font-semibold">
                            {message.toLowerCase().includes('error') || message.toLowerCase().includes('fail') ? (
                                <AlertCircle className="w-5 h-5 text-rose-600 flex-shrink-0" />
                            ) : (
                                <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0" />
                            )}
                            <span>{message}</span>
                        </div>
                        <button
                            type="button"
                            onClick={() => setMessage('')}
                            className="p-1 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-black/5 transition-colors cursor-pointer"
                        >
                            <X className="w-5 h-5" />
                        </button>
                    </div>
                )}

                {/* Main Table Card */}
                <div className="bg-white border-y border-slate-200/80 shadow-xs overflow-hidden">
                    {/* Navigation Tabs Bar */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-slate-100 px-4 sm:px-5 md:px-6 pt-3 gap-3">
                        <div className="flex items-center gap-2 sm:gap-3 overflow-x-auto">
                            <button
                                onClick={() => setActiveTab('company')}
                                className={`px-3 sm:px-4 py-3 text-sm font-bold border-b-2 transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${activeTab === 'company'
                                    ? 'border-blue-600 text-blue-600'
                                    : 'border-transparent text-slate-500 hover:text-slate-800'
                                    }`}
                            >
                                <Building2 className="w-4 h-4 sm:w-5 sm:h-5" />
                                <span>Company Rules</span>
                                <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${activeTab === 'company' ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-600'
                                    }`}>
                                    {companyRules.length}
                                </span>
                            </button>

                            <button
                                onClick={() => setActiveTab('employee')}
                                className={`px-3 sm:px-4 py-3 text-sm font-bold border-b-2 transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${activeTab === 'employee'
                                    ? 'border-blue-600 text-blue-600'
                                    : 'border-transparent text-slate-500 hover:text-slate-800'
                                    }`}
                            >
                                <User className="w-4 h-4 sm:w-5 sm:h-5" />
                                <span>Employee Rules</span>
                                <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${activeTab === 'employee' ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-600'
                                    }`}>
                                    {employeeRules.length}
                                </span>
                            </button>
                        </div>

                        {/* Search on Employee Rules */}
                        {activeTab === 'employee' && (
                            <div className="pb-2.5 sm:pb-0 w-full sm:w-auto">
                                <div className="relative flex items-center w-full sm:w-auto">
                                    <Search className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
                                    <input
                                        type="text"
                                        placeholder="Filter employees..."
                                        value={empSearchQuery}
                                        onChange={(e) => setEmpSearchQuery(e.target.value)}
                                        className="pl-9 pr-8 py-2 text-sm font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 outline-none transition-all w-full sm:w-64"
                                    />
                                    {empSearchQuery && (
                                        <button
                                            type="button"
                                            onClick={() => setEmpSearchQuery('')}
                                            className="absolute right-2.5 text-slate-400 hover:text-slate-600"
                                        >
                                            <X className="w-4 h-4" />
                                        </button>
                                    )}
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Employee Rules Bulk Action & Status Bar */}
                    {activeTab === 'employee' && !loading && companies.length > 0 && (
                        <div className="mx-3 sm:mx-5 md:mx-6 mt-4 px-3.5 sm:px-4 py-3 bg-slate-50/70 border border-slate-200 rounded-xl flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                            <div className="flex flex-wrap items-center gap-2.5">
                                <span className="text-xs font-bold text-slate-700">
                                    {selectedEmpRuleIds.length > 0
                                        ? `Selected: ${selectedEmpRuleIds.length} employee${selectedEmpRuleIds.length === 1 ? '' : 's'}`
                                        : 'Select employees using checkboxes, then apply one bulk action.'}
                                </span>
                                <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200/70">
                                    OT Enabled: {empRuleOtCounts.enabled}
                                </span>
                                <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-100 text-slate-600 border border-slate-200">
                                    Disabled: {empRuleOtCounts.disabled}
                                </span>
                                <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white p-0.5">
                                    {(['all', 'on', 'off'] as const).map((status) => (
                                        <button
                                            key={status}
                                            type="button"
                                            onClick={() => setEmpOtStatusFilter(status)}
                                            className={`px-2.5 py-1 text-xs font-bold rounded-md transition-colors cursor-pointer ${empOtStatusFilter === status
                                                ? 'bg-blue-600 text-white'
                                                : 'text-slate-600 hover:text-slate-900'
                                                }`}
                                        >
                                            {status === 'all' ? 'All' : status === 'on' ? 'ON' : 'OFF'}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            {hasPermission('OT_RULES', 'edit') && (
                                <div className="flex items-center gap-2">
                                    <button
                                        type="button"
                                        disabled={selectedEmpRuleIds.length === 0 || bulkUpdating}
                                        onClick={() => handleOpenBulkConfirm('employee', 'YES')}
                                        className="px-3.5 py-1.5 text-xs font-bold rounded-full border border-emerald-600 text-emerald-700 bg-white hover:bg-emerald-50 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                                    >
                                        {bulkUpdating ? 'Updating...' : 'Enable OT'}
                                    </button>
                                    <button
                                        type="button"
                                        disabled={selectedEmpRuleIds.length === 0 || bulkUpdating}
                                        onClick={() => handleOpenBulkConfirm('employee', 'NO')}
                                        className="px-3.5 py-1.5 text-xs font-bold rounded-full border border-rose-500 text-rose-600 bg-white hover:bg-rose-50 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                                    >
                                        {bulkUpdating ? 'Updating...' : 'Disable OT'}
                                    </button>
                                </div>
                            )}
                        </div>
                    )}

                    {/* Table View */}
                    {loading ? (
                        <div className="flex flex-col items-center justify-center min-h-[260px] w-full p-8">
                            <div className="w-10 h-10 border-3 border-blue-100 border-t-blue-600 rounded-full animate-spin"></div>
                            <p className="mt-4 text-sm font-bold text-slate-400 tracking-wide">Loading Overtime Rules...</p>
                        </div>
                    ) : (
                        <>
                        <div className="hidden md:block mx-5 md:mx-6 my-4 border border-slate-300 rounded-xl overflow-x-auto bg-white">
                            <table className="w-full text-left border-collapse">
                                <thead>
                                    <tr className="bg-slate-50 border-b border-slate-300 divide-x divide-slate-300">
                                        {activeTab === 'employee' && (
                                            <>
                                                <th className="w-12 px-4 py-3.5 text-center">
                                                    <input
                                                        type="checkbox"
                                                        checked={isAllEmpRulesSelected}
                                                        onChange={handleToggleSelectAllEmpRules}
                                                        aria-label="Select all employee rules"
                                                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4 cursor-pointer"
                                                    />
                                                </th>
                                                <th className="px-6 py-3.5 text-sm font-bold text-black-300 uppercase tracking-wider">Emp ID</th>
                                                <th className="px-6 py-3.5 text-sm font-bold text-black-300 uppercase tracking-wider">Employee</th>
                                                <th className="px-5 py-3.5 text-sm font-bold text-black-300 uppercase tracking-wider">OT Status</th>
                                            </>
                                        )}
                                        <th className="px-6 py-3.5 text-sm font-bold text-black-300 uppercase tracking-wider">Effective From</th>
                                        <th className="px-6 py-3.5 text-sm font-bold text-black-300 uppercase tracking-wider">Min Working Hours</th>
                                        <th className="px-6 py-3.5 text-sm font-bold text-black-300 uppercase tracking-wider">Max OT Hours</th>
                                        <th className="px-6 py-3.5 text-sm font-bold text-black-300 uppercase tracking-wider">OT Rate/Hour</th>
                                        <th className="px-6 py-3.5 text-sm font-bold text-black-300 uppercase tracking-wider">Rounding</th>
                                        <th className="px-6 py-3.5 text-sm font-bold text-black-300 uppercase tracking-wider">Pre-Shift OT</th>
                                        <th className="px-6 py-3.5 text-right text-sm font-bold text-black-300 uppercase tracking-wider">Actions</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-300">
                                    {companies.length === 0 ? (
                                        <tr>
                                            <td colSpan={activeTab === 'employee' ? 11 : 7} className="px-6 py-16 text-center text-slate-500">
                                                <div className="max-w-xs mx-auto">
                                                    <Building2 className="w-11 h-11 text-slate-300 mx-auto mb-2" />
                                                    <p className="font-bold text-slate-800 text-base">No Company Found</p>
                                                    <p className="text-sm text-slate-400 mt-1">Please create a company to configure overtime rules.</p>
                                                    <button
                                                        onClick={() => router.push("/company/create")}
                                                        className="mt-3 inline-flex items-center text-sm font-bold text-blue-600 hover:text-blue-800 cursor-pointer"
                                                    >
                                                        Create Company →
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    ) : (activeTab === 'company' ? companyRules : filteredEmployeeRules).length === 0 ? (
                                        <tr>
                                            <td colSpan={activeTab === 'employee' ? 11 : 7} className="px-6 py-16 text-center text-slate-500">
                                                <div className="max-w-xs mx-auto">
                                                    <Clock className="w-11 h-11 text-slate-300 mx-auto mb-2" />
                                                    <p className="font-bold text-slate-800 text-base">
                                                        No {activeTab === 'company' ? 'Company' : 'Employee'} Rules Found
                                                    </p>
                                                    <p className="text-sm text-slate-400 mt-1">
                                                        {activeTab === 'company'
                                                            ? 'Create a company-wide default rule for overtime.'
                                                            : 'No employee rules match the selected filter.'}
                                                    </p>
                                                    <button
                                                        onClick={() => handleOpenModal()}
                                                        className="mt-3 inline-flex items-center gap-1.5 px-3.5 py-2 bg-blue-50 text-blue-600 hover:bg-blue-100 text-sm font-bold rounded-lg transition-colors cursor-pointer"
                                                    >
                                                        <Plus className="w-4 h-4" />
                                                        Add First Rule
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    ) : (
                                        (activeTab === 'company' ? companyRules : filteredEmployeeRules).map((rule) => {
                                            const isDisabledRow = Boolean(rule._isDisabledPlaceholder);
                                            const empIdNum = Number(rule.pr_employee_id);
                                            const isEmpRuleSelected = activeTab === 'employee' && empIdNum > 0 && selectedEmpRuleIds.includes(empIdNum);
                                            return (
                                            <tr key={rule.pr_ot_rule_id} className={`transition-colors group divide-x divide-slate-300 ${isEmpRuleSelected ? 'bg-blue-50/30' : isDisabledRow ? 'bg-slate-50/40 hover:bg-slate-50/80' : 'hover:bg-slate-50/70'}`}>
                                                {activeTab === 'employee' && (
                                                    <>
                                                        <td className="w-12 px-4 py-4 text-center">
                                                            <input
                                                                type="checkbox"
                                                                checked={isEmpRuleSelected}
                                                                disabled={!empIdNum}
                                                                onChange={() => empIdNum && handleToggleEmpRule(empIdNum)}
                                                                aria-label={`Select ${getEmployeeDisplayName(rule)}`}
                                                                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4 cursor-pointer"
                                                            />
                                                        </td>
                                                        <td className="px-6 py-4 whitespace-nowrap text-sm font-semibold text-slate-700">
                                                            {rule.pr_employee_id ?? '-'}
                                                        </td>
                                                        <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-slate-700">
                                                            {rule.pr_employee_id ? (
                                                                <span className={isDisabledRow ? 'text-slate-500' : 'text-slate-800'}>
                                                                    {getEmployeeDisplayName(rule)}
                                                                </span>
                                                            ) : (
                                                                <span className="text-slate-400 italic">Company Default</span>
                                                            )}
                                                        </td>
                                                        <td className="px-5 py-4 whitespace-nowrap">
                                                            <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold ${isDisabledRow
                                                                ? 'bg-slate-100 text-slate-600 border border-slate-200'
                                                                : 'bg-emerald-50 text-emerald-700 border border-emerald-200/70'
                                                                }`}>
                                                                {isDisabledRow ? 'OFF' : 'ON'}
                                                            </span>
                                                        </td>
                                                    </>
                                                )}

                                                <td className="px-6 py-4 whitespace-nowrap text-sm font-semibold text-slate-600">
                                                    {isDisabledRow ? (
                                                        <span className="text-slate-400">-</span>
                                                    ) : rule.pr_ot_date ? (
                                                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-100 text-slate-700 font-mono text-sm">
                                                            {String(rule.pr_ot_date).split('T')[0]}
                                                        </span>
                                                    ) : (
                                                        <span className="text-slate-400 text-sm">Baseline (No Date)</span>
                                                    )}
                                                </td>

                                                <td className="px-6 py-4 whitespace-nowrap text-sm font-semibold text-slate-700">
                                                    {isDisabledRow ? (
                                                        <span className="text-slate-400">-</span>
                                                    ) : rule.pr_min_working_hours !== null && rule.pr_min_working_hours !== undefined ? (
                                                        <span className="text-slate-800 font-medium">{formatHoursToHM(rule.pr_min_working_hours)}</span>
                                                    ) : (
                                                        <span className="text-slate-400">Not set</span>
                                                    )}
                                                </td>

                                                <td className="px-6 py-4 whitespace-nowrap text-sm font-semibold text-slate-700">
                                                    {isDisabledRow ? (
                                                        <span className="text-slate-400">-</span>
                                                    ) : rule.pr_max_ot_hours !== null && rule.pr_max_ot_hours !== undefined ? (
                                                        <span className="text-slate-800 font-medium">{formatHoursToHM(rule.pr_max_ot_hours)}</span>
                                                    ) : (
                                                        <span className="text-slate-400">Not set</span>
                                                    )}
                                                </td>

                                                <td className="px-6 py-4 whitespace-nowrap text-sm font-bold text-slate-900">
                                                    {isDisabledRow ? (
                                                        <span className="text-slate-400 font-normal">-</span>
                                                    ) : rule.pr_ot_rate_per_hour !== null && rule.pr_ot_rate_per_hour !== undefined ? (
                                                        <span className="text-emerald-700 bg-emerald-50 border border-emerald-100 px-2.5 py-1 rounded-md">
                                                            ₹{Number(rule.pr_ot_rate_per_hour).toFixed(2)}
                                                        </span>
                                                    ) : (
                                                        <span className="text-slate-400 font-normal">Auto-calculate</span>
                                                    )}
                                                </td>

                                                <td className="px-6 py-4 whitespace-nowrap text-sm text-slate-600">
                                                    {isDisabledRow ? (
                                                        <span className="text-slate-400">-</span>
                                                    ) : rule.pr_ot_interval_minutes ? (
                                                        <span className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
                                                            <Timer className="w-4 h-4 text-slate-400" />
                                                            {rule.pr_ot_interval_minutes}m
                                                        </span>
                                                    ) : (
                                                        <span className="text-slate-400">Exact (None)</span>
                                                    )}
                                                </td>

                                                <td className="px-6 py-4 whitespace-nowrap">
                                                    {isDisabledRow ? (
                                                        <span className="text-slate-400 text-sm">-</span>
                                                    ) : (
                                                        <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold uppercase tracking-wider ${rule.pr_include_pre_shift_ot
                                                            ? 'bg-blue-50 text-blue-700 border border-blue-200/60'
                                                            : 'bg-slate-100 text-slate-600'
                                                            }`}>
                                                            {rule.pr_include_pre_shift_ot ? 'Yes' : 'No'}
                                                        </span>
                                                    )}
                                                </td>

                                                <td className="px-6 py-4 whitespace-nowrap text-right">
                                                    <div className="inline-flex items-center gap-1.5">
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                updatePageLeft();
                                                                if (rule.pr_employee_id) {
                                                                    setHistoryEmployeeTarget({
                                                                        id: rule.pr_employee_id,
                                                                        name: getEmployeeDisplayName(rule) || `Employee #${rule.pr_employee_id}`
                                                                    });
                                                                } else {
                                                                    setHistoryEmployeeTarget(null);
                                                                }
                                                                setShowHistoryModal(true);
                                                            }}
                                                            className="p-2 rounded-lg text-slate-600 bg-slate-100/80 hover:text-slate-800 hover:bg-slate-200 border border-slate-200 transition-colors cursor-pointer"
                                                            title={rule.pr_employee_id ? "View Employee OT History" : "View Company OT History"}
                                                        >
                                                            <History className="w-5 h-5" />
                                                        </button>
                                                        {!isDisabledRow && hasPermission('OT_RULES', 'edit') && (
                                                            <button
                                                                onClick={() => handleOpenModal(rule)}
                                                                className="p-2 rounded-lg text-blue-600 bg-blue-50/80 hover:text-blue-700 hover:bg-blue-100 border border-blue-100 transition-colors cursor-pointer"
                                                                title="Edit OT Rule"
                                                            >
                                                                <Pencil className="w-5 h-5" />
                                                            </button>
                                                        )}
                                                        {!isDisabledRow && hasPermission('OT_RULES', 'delete') && (
                                                            <button
                                                                onClick={() => {
                                                                    updatePageLeft();
                                                                    setRuleToDelete(rule.pr_ot_rule_id);
                                                                    setDeleteModalOpen(true);
                                                                }}
                                                                className="p-2 rounded-lg text-rose-600 bg-rose-50/80 hover:text-rose-700 hover:bg-rose-100 border border-rose-100 transition-colors cursor-pointer"
                                                                title="Delete OT Rule"
                                                            >
                                                                <Trash2 className="w-5 h-5" />
                                                            </button>
                                                        )}
                                                    </div>
                                                </td>
                                            </tr>
                                            );
                                        })
                                    )}
                                </tbody>
                            </table>

                            {false && historyEmployeeTarget && employeeActivityLogs.length > 0 && (
                                <div className="border-t border-slate-200 px-4 py-4 bg-slate-50/50">
                                    <h4 className="text-xs font-bold text-slate-600 uppercase tracking-wider mb-2.5">
                                        Enable / Disable Activity History
                                    </h4>
                                    <div className="space-y-1.5">
                                        {employeeActivityLogs.map((log, idx) => {
                                            let newVal: { pr_ot_applicable?: string; pr_ot_date?: string } = {};
                                            try {
                                                const rawNew = log.new_data ?? log.pr_new_value;
                                                newVal = typeof rawNew === 'string' ? JSON.parse(rawNew) : (rawNew || {});
                                            } catch {}
                                            const isEnabled = String(newVal.pr_ot_applicable || '').toUpperCase() === 'YES';
                                            const dateStr = newVal.pr_ot_date ? String(newVal.pr_ot_date).split('T')[0] : null;
                                            const tsRaw = log.pr_created_at || log.created_at;
                                            const ts = tsRaw ? new Date(tsRaw).toLocaleString() : '';
                                            return (
                                                <div key={log.id ?? log.pr_log_id ?? idx} className="flex items-center justify-between text-xs bg-white border border-slate-200 rounded-lg px-3 py-2">
                                                    <div className="flex items-center gap-2">
                                                        <span className={`px-2 py-0.5 rounded-full font-bold ${isEnabled ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
                                                            {isEnabled ? 'Active' : 'Inactive'}
                                                        </span>
                                                        {isEnabled && dateStr && (
                                                            <span className="text-slate-600 font-mono">Effective: {dateStr}</span>
                                                        )}
                                                    </div>
                                                    <span className="text-slate-400">{ts}</span>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Mobile Card View for Company / Employee Rules */}
                        <div className="md:hidden mx-3 sm:mx-5 my-4 space-y-3">
                            {activeTab === 'employee' && companies.length > 0 && filteredEmployeeRules.length > 0 && (
                                <div className="flex items-center justify-between px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl">
                                    <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            checked={isAllEmpRulesSelected}
                                            onChange={handleToggleSelectAllEmpRules}
                                            className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4"
                                        />
                                        <span>Select all ({filteredEmployeeRules.length})</span>
                                    </label>
                                </div>
                            )}
                            {companies.length === 0 ? (
                                <div className="p-8 text-center bg-white border border-slate-200 rounded-xl">
                                    <Building2 className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                                    <p className="font-bold text-slate-800 text-sm">No Company Found</p>
                                    <p className="text-xs text-slate-400 mt-1">Please create a company to configure overtime rules.</p>
                                    <button
                                        onClick={() => router.push("/company/create")}
                                        className="mt-3 inline-flex items-center text-xs font-bold text-blue-600 hover:text-blue-800 cursor-pointer"
                                    >
                                        Create Company →
                                    </button>
                                </div>
                            ) : (activeTab === 'company' ? companyRules : filteredEmployeeRules).length === 0 ? (
                                <div className="p-8 text-center bg-white border border-slate-200 rounded-xl">
                                    <Clock className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                                    <p className="font-bold text-slate-800 text-sm">
                                        No {activeTab === 'company' ? 'Company' : 'Employee'} Rules Found
                                    </p>
                                    <p className="text-xs text-slate-400 mt-1">
                                        {activeTab === 'company'
                                            ? 'Create a company-wide default rule for overtime.'
                                            : 'No employee rules match the selected filter.'}
                                    </p>
                                    <button
                                        onClick={() => handleOpenModal()}
                                        className="mt-3 inline-flex items-center gap-1.5 px-3.5 py-2 bg-blue-50 text-blue-600 hover:bg-blue-100 text-xs font-bold rounded-lg transition-colors cursor-pointer"
                                    >
                                        <Plus className="w-4 h-4" />
                                        Add First Rule
                                    </button>
                                </div>
                            ) : (
                                (activeTab === 'company' ? companyRules : filteredEmployeeRules).map((rule) => {
                                    const isDisabledRow = Boolean(rule._isDisabledPlaceholder);
                                    const empIdNum = Number(rule.pr_employee_id);
                                    const isEmpRuleSelected = activeTab === 'employee' && empIdNum > 0 && selectedEmpRuleIds.includes(empIdNum);
                                    return (
                                        <div
                                            key={rule.pr_ot_rule_id}
                                            className={`p-3.5 rounded-xl border transition-colors ${isEmpRuleSelected ? 'border-blue-300 bg-blue-50/30' : 'border-slate-200 bg-white'}`}
                                        >
                                            <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-slate-100">
                                                <div className="flex items-start gap-2.5 min-w-0">
                                                    {activeTab === 'employee' && (
                                                        <input
                                                            type="checkbox"
                                                            checked={isEmpRuleSelected}
                                                            disabled={!empIdNum}
                                                            onChange={() => empIdNum && handleToggleEmpRule(empIdNum)}
                                                            aria-label={`Select ${getEmployeeDisplayName(rule)}`}
                                                            className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4 cursor-pointer"
                                                        />
                                                    )}
                                                    <div className="min-w-0">
                                                        <p className="text-sm font-bold text-slate-900 truncate">
                                                            {rule.pr_employee_id ? getEmployeeDisplayName(rule) : 'Company Default Rule'}
                                                        </p>
                                                        {rule.pr_employee_id && (
                                                            <p className="text-xs text-slate-500">Emp ID: {rule.pr_employee_id}</p>
                                                        )}
                                                    </div>
                                                </div>
                                                {activeTab === 'employee' && (
                                                    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold flex-shrink-0 ${isDisabledRow
                                                        ? 'bg-slate-100 text-slate-600 border border-slate-200'
                                                        : 'bg-emerald-50 text-emerald-700 border border-emerald-200/70'
                                                        }`}>
                                                        {isDisabledRow ? 'OFF' : 'ON'}
                                                    </span>
                                                )}
                                            </div>

                                            {!isDisabledRow && (
                                                <div className="grid grid-cols-2 gap-x-3 gap-y-2 py-2.5 text-xs">
                                                    <div>
                                                        <span className="text-slate-400 block">Effective From</span>
                                                        <span className="font-semibold text-slate-700">
                                                            {rule.pr_ot_date ? String(rule.pr_ot_date).split('T')[0] : 'Baseline'}
                                                        </span>
                                                    </div>
                                                    <div>
                                                        <span className="text-slate-400 block">OT Rate/Hour</span>
                                                        <span className="font-bold text-emerald-700">
                                                            {rule.pr_ot_rate_per_hour != null ? `₹${Number(rule.pr_ot_rate_per_hour).toFixed(2)}` : 'Auto-calculate'}
                                                        </span>
                                                    </div>
                                                    <div>
                                                        <span className="text-slate-400 block">Min Working</span>
                                                        <span className="font-semibold text-slate-700">
                                                            {rule.pr_min_working_hours != null ? formatHoursToHM(rule.pr_min_working_hours) : 'Not set'}
                                                        </span>
                                                    </div>
                                                    <div>
                                                        <span className="text-slate-400 block">Max OT</span>
                                                        <span className="font-semibold text-slate-700">
                                                            {rule.pr_max_ot_hours != null ? formatHoursToHM(rule.pr_max_ot_hours) : 'Not set'}
                                                        </span>
                                                    </div>
                                                    <div>
                                                        <span className="text-slate-400 block">Rounding</span>
                                                        <span className="font-semibold text-slate-700">
                                                            {rule.pr_ot_interval_minutes ? `${rule.pr_ot_interval_minutes}m` : 'Exact (None)'}
                                                        </span>
                                                    </div>
                                                    <div>
                                                        <span className="text-slate-400 block">Pre-Shift OT</span>
                                                        <span className="font-semibold text-slate-700">
                                                            {rule.pr_include_pre_shift_ot ? 'Yes' : 'No'}
                                                        </span>
                                                    </div>
                                                </div>
                                            )}

                                            <div className="flex items-center justify-end gap-1.5 pt-2 border-t border-slate-100">
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        updatePageLeft();
                                                        if (rule.pr_employee_id) {
                                                            setHistoryEmployeeTarget({
                                                                id: rule.pr_employee_id,
                                                                name: getEmployeeDisplayName(rule) || `Employee #${rule.pr_employee_id}`
                                                            });
                                                        } else {
                                                            setHistoryEmployeeTarget(null);
                                                        }
                                                        setShowHistoryModal(true);
                                                    }}
                                                    className="p-2 rounded-lg text-slate-600 bg-slate-100/80 hover:bg-slate-200 border border-slate-200 transition-colors cursor-pointer"
                                                    title="View OT History"
                                                >
                                                    <History className="w-4 h-4" />
                                                </button>
                                                {!isDisabledRow && hasPermission('OT_RULES', 'edit') && (
                                                    <button
                                                        onClick={() => handleOpenModal(rule)}
                                                        className="p-2 rounded-lg text-blue-600 bg-blue-50/80 hover:bg-blue-100 border border-blue-100 transition-colors cursor-pointer"
                                                        title="Edit OT Rule"
                                                    >
                                                        <Pencil className="w-4 h-4" />
                                                    </button>
                                                )}
                                                {!isDisabledRow && hasPermission('OT_RULES', 'delete') && (
                                                    <button
                                                        onClick={() => {
                                                            updatePageLeft();
                                                            setRuleToDelete(rule.pr_ot_rule_id);
                                                            setDeleteModalOpen(true);
                                                        }}
                                                        className="p-2 rounded-lg text-rose-600 bg-rose-50/80 hover:bg-rose-100 border border-rose-100 transition-colors cursor-pointer"
                                                        title="Delete OT Rule"
                                                    >
                                                        <Trash2 className="w-4 h-4" />
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })
                            )}
                        </div>
                        </>
                    )}

                    {/* If Company Rules tab is active, show the staff covered by the company default rule */}
                    {activeTab === 'company' && !loading && (
                        <div className="border-t-2 border-slate-100 bg-white">
                            {/* Section Header */}
                            <div className="px-4 sm:px-5 md:px-6 py-4 bg-slate-50/60 border-b border-slate-200/80 flex flex-col gap-3">
                                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                                    <div className="flex items-start sm:items-center gap-3">
                                        <div className="w-9 h-9 rounded-xl bg-blue-50 border border-blue-100 text-blue-600 flex items-center justify-center flex-shrink-0">
                                            <Users className="w-4.5 h-4.5" />
                                        </div>
                                        <div className="min-w-0">
                                            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                                                <h2 className="text-sm sm:text-base font-bold text-slate-900">
                                                    Staff Without Individual Rule
                                                </h2>
                                                <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-blue-50 text-blue-700 border border-blue-200/60">
                                                    {companyOtCounts.total} Employees
                                                </span>
                                                <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200/70">
                                                    OT Enabled: {companyOtCounts.enabled}
                                                </span>
                                                <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-100 text-slate-600 border border-slate-200">
                                                    Disabled: {companyOtCounts.disabled}
                                                </span>
                                            </div>
                                            <p className="text-xs text-slate-500 mt-0.5">
                                                Manage employee OT applicability for staff using the Company Default Rule
                                            </p>
                                        </div>
                                    </div>

                                    <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5 w-full lg:w-auto">
                                        {/* Status Filter */}
                                        <div className="inline-flex items-center self-start rounded-xl border border-slate-200 bg-white p-0.5">
                                            {(['all', 'on', 'off'] as const).map((status) => (
                                                <button
                                                    key={status}
                                                    type="button"
                                                    onClick={() => setCompanyOtStatusFilter(status)}
                                                    className={`px-2.5 py-1 text-xs font-bold rounded-lg transition-colors cursor-pointer ${companyOtStatusFilter === status
                                                        ? 'bg-blue-600 text-white'
                                                        : 'text-slate-600 hover:text-slate-900'
                                                        }`}
                                                >
                                                    {status === 'all' ? 'All' : status === 'on' ? 'ON' : 'OFF'}
                                                </button>
                                            ))}
                                        </div>

                                        {/* Search */}
                                        <div className="relative flex items-center w-full sm:w-auto">
                                            <Search className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
                                            <input
                                                type="text"
                                                placeholder="Filter staff by name or Emp ID..."
                                                value={companyEmpSearchQuery}
                                                onChange={(e) => setCompanyEmpSearchQuery(e.target.value)}
                                                className="pl-9 pr-8 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 outline-none transition-all w-full sm:w-64"
                                            />
                                            {companyEmpSearchQuery && (
                                                <button
                                                    type="button"
                                                    onClick={() => setCompanyEmpSearchQuery('')}
                                                    className="absolute right-2.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                                                >
                                                    <X className="w-3.5 h-3.5" />
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                {/* Bulk ON/OFF & Individual Rule Bar */}
                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-2 border-t border-slate-200/70">
                                    <span className="text-xs font-bold text-slate-700">
                                        {selectedCompanyEmpIds.length > 0
                                            ? `Selected: ${selectedCompanyEmpIds.length} employee${selectedCompanyEmpIds.length === 1 ? '' : 's'}`
                                            : 'Select employees using checkboxes, then apply one bulk action.'}
                                    </span>
                                    <div className="flex flex-wrap items-center gap-2">
                                        {hasPermission('OT_RULES', 'edit') && (
                                            <>
                                                <button
                                                    type="button"
                                                    disabled={selectedCompanyEmpIds.length === 0 || bulkUpdating}
                                                    onClick={() => handleOpenBulkConfirm('company', 'YES')}
                                                    className="px-3.5 py-1.5 text-xs font-bold rounded-full border border-emerald-600 text-emerald-700 bg-white hover:bg-emerald-50 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                                                >
                                                    {bulkUpdating ? 'Updating...' : 'Enable OT'}
                                                </button>
                                                <button
                                                    type="button"
                                                    disabled={selectedCompanyEmpIds.length === 0 || bulkUpdating}
                                                    onClick={() => handleOpenBulkConfirm('company', 'NO')}
                                                    className="px-3.5 py-1.5 text-xs font-bold rounded-full border border-rose-500 text-rose-600 bg-white hover:bg-rose-50 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                                                >
                                                    {bulkUpdating ? 'Updating...' : 'Disable OT'}
                                                </button>
                                            </>
                                        )}
                                        {selectedCompanyEmpIds.length > 0 && hasPermission('OT_RULES', 'create') && (
                                            <button
                                                type="button"
                                                onClick={() => handleOpenModalForEmployees(selectedCompanyEmpIds)}
                                                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-full shadow-xs transition-all cursor-pointer"
                                            >
                                                <Plus className="w-3.5 h-3.5" />
                                                <span>Create Individual Rule ({selectedCompanyEmpIds.length})</span>
                                            </button>
                                        )}
                                    </div>
                                </div>
                            </div>

                            {/* Staff Table (Desktop / Tablet) */}
                            <div className="hidden md:block mx-5 md:mx-6 my-4 border border-slate-300 rounded-xl overflow-x-auto bg-white">
                                <table className="w-full text-left border-collapse">
                                    <thead>
                                        <tr className="bg-slate-50 border-b border-slate-300 divide-x divide-slate-300">
                                            <th className="w-12 px-5 py-3.5 text-center">
                                                <input
                                                    type="checkbox"
                                                    checked={isAllCompanyEmpsSelected}
                                                    onChange={handleToggleSelectAllCompanyEmps}
                                                    aria-label="Select all staff"
                                                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4 cursor-pointer"
                                                />
                                            </th>
                                            <th className="px-5 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">Emp ID</th>
                                            <th className="px-5 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">Employee</th>
                                            <th className="px-5 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">Department</th>
                                            <th className="px-5 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">Designation</th>
                                            <th className="px-5 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">OT Status</th>
                                            <th className="px-5 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">Applied Rule</th>
                                            <th className="px-5 py-3.5 text-right text-xs font-bold text-slate-500 uppercase tracking-wider">Actions</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-300">
                                        {filteredCompanyCoveredEmployees.length === 0 ? (
                                            <tr>
                                                <td colSpan={8} className="px-6 py-12 text-center text-slate-400">
                                                    <Users className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                                                    <p className="text-sm font-semibold text-slate-600">
                                                        {companyCoveredEmployees.length === 0
                                                            ? 'No employees without individual rules found'
                                                            : 'No employees match the filter criteria'}
                                                    </p>
                                                    <p className="text-xs text-slate-400 mt-1">
                                                        {companyCoveredEmployees.length === 0
                                                            ? 'All active employees already have individual OT rules.'
                                                            : 'Try clearing your search query or status filter.'}
                                                    </p>
                                                </td>
                                            </tr>
                                        ) : (
                                            filteredCompanyCoveredEmployees.map((emp) => {
                                                const isSelected = selectedCompanyEmpIds.includes(emp.pr_employee_id);
                                                const isOtYes = String(emp.pr_ot_applicable || '').trim().toUpperCase() === 'YES';
                                                return (
                                                    <tr
                                                        key={emp.pr_employee_id}
                                                        className={`divide-x divide-slate-300 hover:bg-slate-50/80 transition-colors ${isSelected ? 'bg-blue-50/30' : ''}`}
                                                    >
                                                        <td className="w-12 px-5 py-3.5 text-center">
                                                            <input
                                                                type="checkbox"
                                                                checked={isSelected}
                                                                onChange={() => handleToggleCompanyEmp(emp.pr_employee_id)}
                                                                aria-label={`Select ${getEmployeeDisplayName(emp)}`}
                                                                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4 cursor-pointer"
                                                            />
                                                        </td>
                                                        <td className="px-5 py-3.5 whitespace-nowrap text-sm font-semibold text-slate-700">
                                                            {emp.pr_employee_id}
                                                        </td>
                                                        <td className="px-5 py-3.5 whitespace-nowrap text-sm font-medium text-slate-800">
                                                            <div className="flex items-center gap-2">
                                                                <span>{getEmployeeDisplayName(emp)}</span>
                                                            </div>
                                                        </td>
                                                        <td className="px-5 py-3.5 whitespace-nowrap text-sm text-slate-600">
                                                            {emp.pr_department_name || '-'}
                                                        </td>
                                                        <td className="px-5 py-3.5 whitespace-nowrap text-sm text-slate-600">
                                                            {emp.pr_designation_name || '-'}
                                                        </td>
                                                        <td className="px-5 py-3.5 whitespace-nowrap">
                                                            <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold ${isOtYes
                                                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/70'
                                                                : 'bg-slate-100 text-slate-600 border border-slate-200'
                                                                }`}>
                                                                {isOtYes ? 'ON' : 'OFF'}
                                                            </span>
                                                        </td>
                                                        <td className="px-5 py-3.5 whitespace-nowrap">
                                                            {!isOtYes ? (
                                                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200">
                                                                    OT Disabled
                                                                </span>
                                                            ) : companyRules.length > 0 ? (
                                                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200/60">
                                                                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                                                                    Company Rule{companyRules[0].pr_ot_rate_per_hour != null ? ` (₹${Number(companyRules[0].pr_ot_rate_per_hour).toFixed(2)}/hr)` : ''}
                                                                </span>
                                                            ) : (
                                                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200/60">
                                                                    OT: YES (No Company Rule Yet)
                                                                </span>
                                                            )}
                                                        </td>
                                                        <td className="px-5 py-3.5 whitespace-nowrap text-right">
                                                            <div className="inline-flex items-center justify-end gap-1.5">
                                                                <button
                                                                    type="button"
                                                                    onClick={() => {
                                                                        setHistoryEmployeeTarget({
                                                                            id: Number(emp.pr_employee_id),
                                                                            name: getEmployeeDisplayName(emp),
                                                                        });
                                                                        setShowHistoryModal(true);
                                                                    }}
                                                                    className="p-1.5 text-slate-500 hover:text-slate-700 hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors cursor-pointer"
                                                                    title="View OT Rules History"
                                                                >
                                                                    <History className="w-3.5 h-3.5" />
                                                                </button>
                                                                {hasPermission('OT_RULES', 'create') && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handleOpenModalForEmployees([emp.pr_employee_id])}
                                                                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold text-blue-600 bg-blue-50 hover:bg-blue-100 border border-blue-100 rounded-lg transition-colors cursor-pointer"
                                                                        title="Create individual rule for this employee"
                                                                    >
                                                                        <Plus className="w-3.5 h-3.5" />
                                                                        <span>Custom Rule</span>
                                                                    </button>
                                                                )}
                                                            </div>
                                                        </td>
                                                    </tr>
                                                );
                                            })
                                        )}
                                    </tbody>
                                </table>
                            </div>

                            {/* Mobile Card View for Staff Without Individual Rule */}
                            <div className="md:hidden mx-3 sm:mx-5 my-4 space-y-3">
                                {filteredCompanyCoveredEmployees.length > 0 && (
                                    <div className="flex items-center justify-between px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl">
                                        <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer">
                                            <input
                                                type="checkbox"
                                                checked={isAllCompanyEmpsSelected}
                                                onChange={handleToggleSelectAllCompanyEmps}
                                                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4"
                                            />
                                            <span>Select all ({filteredCompanyCoveredEmployees.length})</span>
                                        </label>
                                    </div>
                                )}
                                {filteredCompanyCoveredEmployees.length === 0 ? (
                                    <div className="p-8 text-center bg-white border border-slate-200 rounded-xl text-slate-400">
                                        <Users className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                                        <p className="text-sm font-semibold text-slate-600">
                                            {companyCoveredEmployees.length === 0
                                                ? 'No employees without individual rules found'
                                                : 'No employees match the filter criteria'}
                                        </p>
                                        <p className="text-xs text-slate-400 mt-1">
                                            {companyCoveredEmployees.length === 0
                                                ? 'All active employees already have individual OT rules.'
                                                : 'Try clearing your search query or status filter.'}
                                        </p>
                                    </div>
                                ) : (
                                    filteredCompanyCoveredEmployees.map((emp) => {
                                        const isSelected = selectedCompanyEmpIds.includes(emp.pr_employee_id);
                                        const isOtYes = String(emp.pr_ot_applicable || '').trim().toUpperCase() === 'YES';
                                        return (
                                            <div
                                                key={emp.pr_employee_id}
                                                className={`p-3.5 rounded-xl border transition-colors ${isSelected ? 'border-blue-300 bg-blue-50/30' : 'border-slate-200 bg-white'}`}
                                            >
                                                <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-slate-100">
                                                    <div className="flex items-start gap-2.5 min-w-0">
                                                        <input
                                                            type="checkbox"
                                                            checked={isSelected}
                                                            onChange={() => handleToggleCompanyEmp(emp.pr_employee_id)}
                                                            aria-label={`Select ${getEmployeeDisplayName(emp)}`}
                                                            className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4 cursor-pointer"
                                                        />
                                                        <div className="min-w-0">
                                                            <p className="text-sm font-bold text-slate-900 truncate">
                                                                {getEmployeeDisplayName(emp)}
                                                            </p>
                                                            <p className="text-xs text-slate-500">
                                                                ID: {emp.pr_employee_id}
                                                            </p>
                                                        </div>
                                                    </div>
                                                    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold flex-shrink-0 ${isOtYes
                                                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/70'
                                                        : 'bg-slate-100 text-slate-600 border border-slate-200'
                                                        }`}>
                                                        {isOtYes ? 'ON' : 'OFF'}
                                                    </span>
                                                </div>

                                                <div className="grid grid-cols-2 gap-x-3 gap-y-2 py-2.5 text-xs">
                                                    <div>
                                                        <span className="text-slate-400 block">Department</span>
                                                        <span className="font-medium text-slate-700">{emp.pr_department_name || '-'}</span>
                                                    </div>
                                                    <div>
                                                        <span className="text-slate-400 block">Designation</span>
                                                        <span className="font-medium text-slate-700">{emp.pr_designation_name || '-'}</span>
                                                    </div>
                                                </div>

                                                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                                                    <div>
                                                        {!isOtYes ? (
                                                            <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200">
                                                                OT Disabled
                                                            </span>
                                                        ) : companyRules.length > 0 ? (
                                                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200/60">
                                                                <Check className="w-3 h-3 text-emerald-600" />
                                                                Company Rule{companyRules[0].pr_ot_rate_per_hour != null ? ` (₹${Number(companyRules[0].pr_ot_rate_per_hour).toFixed(2)}/hr)` : ''}
                                                            </span>
                                                        ) : (
                                                            <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200/60">
                                                                OT: YES (No Company Rule)
                                                            </span>
                                                        )}
                                                    </div>
                                                    {hasPermission('OT_RULES', 'create') && (
                                                        <button
                                                            type="button"
                                                            onClick={() => handleOpenModalForEmployees([emp.pr_employee_id])}
                                                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold text-blue-600 bg-blue-50 hover:bg-blue-100 border border-blue-100 rounded-lg transition-colors cursor-pointer"
                                                        >
                                                            <Plus className="w-3.5 h-3.5" />
                                                            <span>Custom Rule</span>
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })
                                )}
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* ========================================================================= */}
            {/* ADD / EDIT OT RULE MODAL                                                  */}
            {/* ========================================================================= */}
            {showModal && (
                <div
                    className="fixed inset-y-0 right-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 overflow-y-auto animate-in fade-in duration-150"
                    style={{
                        left: `${pageLeft}px`,
                        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Inter", "Helvetica Neue", Arial, sans-serif'
                    }}
                >
                    <div className="bg-white rounded-2xl md:rounded-3xl shadow-2xl border border-slate-200/90 w-full max-w-2xl max-h-[92vh] flex flex-col my-auto overflow-hidden animate-in zoom-in-95 duration-150">
                        {/* Modal Header */}
                        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 bg-white">
                            <div className="flex items-center gap-3.5">
                                <div className="w-11 h-11 rounded-full bg-blue-50 border border-blue-100 text-blue-600 flex items-center justify-center flex-shrink-0">
                                    <Clock className="w-5 h-5 text-blue-600" />
                                </div>
                                <div className="h-9 w-px bg-slate-200 hidden sm:block" />
                                <div>
                                    <h3 className="font-bold text-slate-900 text-xl leading-tight">
                                        {editingRule ? 'Edit Overtime Rule' : 'Add New OT Rule'}
                                    </h3>
                                    <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                                        Configure overtime rates, thresholds, and rounding
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={handleCloseModal}
                                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-xl hover:bg-slate-100 transition-colors cursor-pointer"
                                aria-label="Close modal"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        {/* Modal Form Body */}
                        <form onSubmit={handleSubmit} noValidate className="flex flex-col flex-1 overflow-hidden">
                            <div className="overflow-y-auto px-6 py-5 space-y-5 flex-1">

                                {/* Section 1: Active Company Banner */}
                                <div className="flex items-center justify-between gap-3 bg-slate-50/90 border border-slate-200/80 rounded-2xl px-4 py-3">
                                    <div className="flex items-center gap-3 min-w-0">
                                        <div className="w-9 h-9 rounded-xl bg-blue-50 border border-blue-100 text-blue-600 flex items-center justify-center flex-shrink-0">
                                            <Building2 className="w-4.5 h-4.5" />
                                        </div>
                                        <div className="min-w-0">
                                            <div className="text-xs font-medium text-slate-500 leading-tight">Company</div>
                                            <div className="text-sm font-bold text-slate-900 truncate">
                                                {activeCompanyObj?.pr_company_name || 'Selected Company'}
                                            </div>
                                        </div>
                                    </div>
                                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1 rounded-full bg-blue-50 text-blue-700 border border-blue-200/80 flex-shrink-0">
                                        <ShieldCheck className="w-3.5 h-3.5 text-blue-600" />
                                        Active Organization
                                    </span>
                                </div>

                                {/* Section 2: Rule Scope */}
                                {!editingRule ? (
                                    <div className="space-y-2.5">
                                        <div className="flex items-center gap-2">
                                            <span className="w-1 h-4 bg-blue-600 rounded-full" />
                                            <label className="text-sm font-bold text-slate-900">Rule Scope</label>
                                        </div>
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                            {/* Company-Wide */}
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setRuleScope('company');
                                                    setFormData(prev => ({ ...prev, pr_employee_id: '' }));
                                                    setSelectedModalEmpIds([]);
                                                    setModalEmpSearchQuery('');
                                                    setEmpDropdownSearch('');
                                                    setEmpDropdownOpen(false);
                                                    setFormErrors(prev => ({ ...prev, pr_employee_id: undefined }));
                                                }}
                                                className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 transition-all text-left cursor-pointer ${ruleScope === 'company'
                                                    ? 'border-blue-600 bg-blue-50/20 ring-1 ring-blue-500/20 shadow-xs'
                                                    : 'border-slate-200 bg-white hover:border-slate-300'
                                                    }`}
                                            >
                                                <div className="flex items-center gap-3 min-w-0">
                                                    <div className={`w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 transition-colors ${ruleScope === 'company' ? 'bg-blue-600 text-white' : 'bg-blue-50 text-blue-600'
                                                        }`}>
                                                        <Users className="w-4.5 h-4.5" />
                                                    </div>
                                                    <div className="min-w-0">
                                                        <div className="text-sm font-bold text-slate-900">Company-Wide</div>
                                                        <div className="text-xs text-slate-500">All eligible staff</div>
                                                    </div>
                                                </div>
                                                <span className={`w-5 h-5 rounded-full border flex items-center justify-center flex-shrink-0 ${ruleScope === 'company' ? 'border-blue-600' : 'border-slate-300'
                                                    }`}>
                                                    {ruleScope === 'company' && <span className="w-2.5 h-2.5 rounded-full bg-blue-600" />}
                                                </span>
                                            </button>

                                            {/* Individual Employee */}
                                            <button
                                                type="button"
                                                onClick={() => setRuleScope('employee')}
                                                className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 transition-all text-left cursor-pointer ${ruleScope === 'employee'
                                                    ? 'border-blue-600 bg-blue-50/20 ring-1 ring-blue-500/20 shadow-xs'
                                                    : 'border-slate-200 bg-white hover:border-slate-300'
                                                    }`}
                                            >
                                                <div className="flex items-center gap-3 min-w-0">
                                                    <div className={`w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 transition-colors ${ruleScope === 'employee' ? 'bg-blue-600 text-white' : 'bg-blue-50 text-blue-600'
                                                        }`}>
                                                        <User className="w-4.5 h-4.5" />
                                                    </div>
                                                    <div className="min-w-0">
                                                        <div className="text-sm font-bold text-slate-900">Individual Employee</div>
                                                        <div className="text-xs text-slate-500">Specific rule</div>
                                                    </div>
                                                </div>
                                                <span className={`w-5 h-5 rounded-full border flex items-center justify-center flex-shrink-0 ${ruleScope === 'employee' ? 'border-blue-600' : 'border-slate-300'
                                                    }`}>
                                                    {ruleScope === 'employee' && <span className="w-2.5 h-2.5 rounded-full bg-blue-600" />}
                                                </span>
                                            </button>
                                        </div>

                                        {/* Employee Choose Input + Multi-Select Checkbox Dropdown (closed by default, opens on click) */}
                                        {ruleScope === 'employee' && (
                                            <div ref={empDropdownRef} className="pt-2 space-y-2 animate-in fade-in duration-150 relative">
                                                <div className="flex items-center justify-between">
                                                    <label className="block text-sm font-bold text-slate-800">
                                                        Select Employee(s) <span className="text-rose-500">*</span>
                                                    </label>
                                                    {selectedModalEmpIds.length > 0 && (
                                                        <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-blue-100 text-blue-700">
                                                            {selectedModalEmpIds.length} selected
                                                        </span>
                                                    )}
                                                </div>

                                                <div className={`relative flex items-center rounded-xl border bg-white transition-all ${formErrors.pr_employee_id
                                                    ? 'border-rose-300 ring-2 ring-rose-500/10 bg-rose-50/20'
                                                    : empDropdownOpen
                                                        ? 'border-blue-500 ring-2 ring-blue-500/20'
                                                        : 'border-slate-200 hover:border-slate-300'
                                                    }`}>
                                                    <div className="pl-3 pr-2.5 py-2.5 bg-blue-50/70 border-r border-slate-100 rounded-l-xl flex items-center justify-center text-blue-600 flex-shrink-0">
                                                        <User className="w-4 h-4" />
                                                    </div>
                                                    <input
                                                        type="text"
                                                        name="pr_employee_id"
                                                        autoComplete="off"
                                                        placeholder="-- Choose employee(s) (Search Name or Emp ID) --"
                                                        value={modalEmpSearchQuery}
                                                        onFocus={() => setEmpDropdownOpen(true)}
                                                        onClick={() => setEmpDropdownOpen(true)}
                                                        onChange={(e) => {
                                                            setModalEmpSearchQuery(e.target.value);
                                                            setEmpDropdownOpen(true);
                                                        }}
                                                        onKeyDown={(e) => {
                                                            if (e.key === 'Escape') {
                                                                setEmpDropdownOpen(false);
                                                            }
                                                        }}
                                                        className="w-full pl-3 pr-16 py-2.5 text-sm font-medium text-slate-800 placeholder:text-slate-400 bg-transparent outline-none cursor-pointer focus:cursor-text"
                                                    />
                                                    <div className="absolute right-2 flex items-center gap-1">
                                                        {modalEmpSearchQuery && (
                                                            <button
                                                                type="button"
                                                                aria-label="Clear search text"
                                                                onMouseDown={(e) => {
                                                                    e.preventDefault();
                                                                    setModalEmpSearchQuery('');
                                                                }}
                                                                className="p-1 text-slate-400 hover:text-slate-600 rounded-md hover:bg-slate-100 cursor-pointer"
                                                            >
                                                                <X className="w-4 h-4" />
                                                            </button>
                                                        )}
                                                        <button
                                                            type="button"
                                                            aria-label="Toggle employee dropdown"
                                                            tabIndex={-1}
                                                            onMouseDown={(e) => {
                                                                e.preventDefault();
                                                                setEmpDropdownOpen(prev => !prev);
                                                            }}
                                                            className="p-1 text-slate-400 hover:text-slate-600 rounded-md hover:bg-slate-100 cursor-pointer"
                                                        >
                                                            <ChevronDown className={`w-4 h-4 transition-transform duration-150 ${empDropdownOpen ? 'rotate-180 text-blue-600' : ''}`} />
                                                        </button>
                                                    </div>
                                                </div>

                                                {empDropdownOpen && (
                                                    <div className="absolute left-0 right-0 z-50 mt-1 bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden animate-in fade-in zoom-in-95 duration-100">
                                                        {/* Minimal Select All Header */}
                                                        <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-100 flex items-center justify-between text-xs">
                                                            <label className="flex items-center gap-2 cursor-pointer hover:text-blue-600 select-none">
                                                                <input
                                                                    type="checkbox"
                                                                    checked={isAllModalFilteredSelected}
                                                                    onChange={handleToggleSelectAllModal}
                                                                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-3.5 h-3.5 cursor-pointer"
                                                                />
                                                                <span className="font-semibold text-slate-700">
                                                                    Select all ({modalFilteredEmployees.length})
                                                                </span>
                                                            </label>
                                                        </div>

                                                        {/* Scrollable Checkbox Rows */}
                                                        <div className="max-h-56 overflow-y-auto divide-y divide-slate-100">
                                                            {modalFilteredEmployees.length === 0 ? (
                                                                <div className="px-4 py-5 text-xs text-slate-400 text-center">
                                                                    No matching employees found
                                                                </div>
                                                            ) : (
                                                                modalFilteredEmployees.map((emp) => {
                                                                    const isChecked = selectedModalEmpIds.includes(emp.pr_employee_id);
                                                                    const hasCustomRule = employeeIdsWithIndividualRule.has(emp.pr_employee_id);
                                                                    return (
                                                                        <label
                                                                            key={emp.pr_employee_id}
                                                                            className={`flex items-center justify-between gap-2 px-3.5 py-2 hover:bg-slate-50 transition-colors cursor-pointer select-none ${
                                                                                isChecked ? 'bg-blue-50/40' : ''
                                                                            }`}
                                                                        >
                                                                            <div className="flex items-center gap-2.5 min-w-0">
                                                                                <input
                                                                                    type="checkbox"
                                                                                    checked={isChecked}
                                                                                    onChange={() => handleToggleModalEmp(emp.pr_employee_id)}
                                                                                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4 cursor-pointer flex-shrink-0"
                                                                                />
                                                                                <span className={`inline-flex items-center px-2 py-0.5 rounded-md font-mono text-xs font-bold flex-shrink-0 ${
                                                                                    isChecked ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-600'
                                                                                }`}>
                                                                                    Emp ID: {emp.pr_employee_id}
                                                                                </span>
                                                                                <span className={`text-sm truncate ${isChecked ? 'font-bold text-blue-800' : 'font-medium text-slate-800'}`}>
                                                                                    {getEmployeeDisplayName(emp)}
                                                                                </span>
                                                                            </div>
                                                                            {hasCustomRule && (
                                                                                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200/60 flex-shrink-0">
                                                                                    Has custom rule
                                                                                </span>
                                                                            )}
                                                                        </label>
                                                                    );
                                                                })
                                                            )}
                                                        </div>
                                                    </div>
                                                )}

                                                {/* Selected Employee Chips (preserved across searches) */}
                                                {selectedModalEmployees.length > 0 && (
                                                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                                                        {selectedModalEmployees.map((emp) => (
                                                            <span
                                                                key={emp.pr_employee_id}
                                                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-blue-50 text-blue-800 border border-blue-200/80"
                                                            >
                                                                <span className="font-mono text-blue-600">ID: {emp.pr_employee_id}</span>
                                                                <span>{getEmployeeDisplayName(emp)}</span>
                                                                <button
                                                                    type="button"
                                                                    aria-label={`Remove ${getEmployeeDisplayName(emp)}`}
                                                                    onClick={() => handleToggleModalEmp(emp.pr_employee_id)}
                                                                    className="text-blue-400 hover:text-rose-600 rounded-full p-0.5 transition-colors cursor-pointer"
                                                                >
                                                                    <X className="w-3 h-3" />
                                                                </button>
                                                            </span>
                                                        ))}
                                                    </div>
                                                )}

                                                {formErrors.pr_employee_id && (
                                                    <p className="text-xs text-rose-600 font-medium">⚠ {formErrors.pr_employee_id}</p>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                ) : (
                                    <div className="flex items-center justify-between px-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200/80 text-sm">
                                        <span className="text-slate-500 font-medium">Rule Target</span>
                                        <span className="font-bold text-slate-900">
                                            {editingRule.pr_employee_id
                                                ? `${getEmployeeDisplayName(editingRule)} (Emp ID: ${editingRule.pr_employee_id})`
                                                : 'Company-Wide Default Rule (All OT-Eligible Staff)'}
                                        </span>
                                    </div>
                                )}

                                {/* Section 3: Effective Date & OT Rate Per Hour */}
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                    {/* From Date (Effective From) */}
                                    <div className="space-y-1.5">
                                        <label className="block text-sm font-bold text-slate-800">
                                            From Date (Effective From) <span className="text-rose-500">*</span>
                                        </label>
                                        <div
                                            ref={dateContainerRef}
                                            className={`relative flex items-center rounded-xl border bg-white overflow-hidden transition-all ${formErrors.pr_ot_date
                                            ? 'border-rose-300 ring-2 ring-rose-500/10 bg-rose-50/20'
                                            : 'border-slate-200 hover:border-slate-300 focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-500/20'
                                            }`}
                                        >
                                            <button
                                                type="button"
                                                aria-label="Open calendar picker"
                                                onClick={handleToggleCalendar}
                                                className="flex items-center justify-center px-3 py-2.5 bg-slate-50/80 hover:bg-blue-50 border-r border-slate-200/80 text-slate-500 hover:text-blue-600 flex-shrink-0 transition-colors cursor-pointer"
                                            >
                                                <Calendar className="w-4 h-4" />
                                            </button>
                                            <input
                                                ref={dateInputRef}
                                                type="text"
                                                inputMode="numeric"
                                                required
                                                name="pr_ot_date"
                                                placeholder="DD-MM-YYYY"
                                                value={displayDate}
                                                onChange={(e) => {
                                                    const rawVal = e.target.value;
                                                    const selStart = e.target.selectionStart;
                                                    const formatted = formatDmyInput(rawVal, displayDate);
                                                    setDisplayDate(formatted);
                                                    if (selStart !== null) {
                                                        const isRejected = formatted === displayDate && rawVal !== displayDate;
                                                        const isAdding = rawVal.length > displayDate.length;
                                                        let nextPos = isRejected
                                                            ? Math.max(0, selStart - 1)
                                                            : rawVal.length <= 10 && formatted.length > rawVal.length
                                                                ? selStart + (formatted.length - rawVal.length)
                                                                : Math.min(selStart, formatted.length);
                                                        if (!isRejected && isAdding && (nextPos === 2 || nextPos === 5) && formatted[nextPos] === '-') {
                                                            nextPos += 1;
                                                        }
                                                        requestAnimationFrame(() => {
                                                            dateInputRef.current?.setSelectionRange(nextPos, nextPos);
                                                        });
                                                    }
                                                    const parsed = dmyToIso(formatted);
                                                    if (parsed) {
                                                        setFormData(prev => ({ ...prev, pr_ot_date: parsed }));
                                                        setFormErrors(prev => ({ ...prev, pr_ot_date: undefined }));
                                                    } else if (!formatted.trim()) {
                                                        setFormData(prev => ({ ...prev, pr_ot_date: '' }));
                                                        setFormErrors(prev => ({ ...prev, pr_ot_date: 'From Date is required (format: DD-MM-YYYY)' }));
                                                    } else if (formatted.length === 10) {
                                                        setFormData(prev => ({ ...prev, pr_ot_date: '' }));
                                                        setFormErrors(prev => ({ ...prev, pr_ot_date: 'Please enter a valid date (DD-MM-YYYY)' }));
                                                    } else {
                                                        setFormData(prev => ({ ...prev, pr_ot_date: '' }));
                                                        setFormErrors(prev => ({ ...prev, pr_ot_date: undefined }));
                                                    }
                                                }}
                                                onBlur={() => {
                                                    const parsed = dmyToIso(displayDate);
                                                    if (parsed) {
                                                        setDisplayDate(isoToDmy(parsed));
                                                        setFormData(prev => ({ ...prev, pr_ot_date: parsed }));
                                                        setFormErrors(prev => ({ ...prev, pr_ot_date: undefined }));
                                                    } else if (displayDate.trim()) {
                                                        setFormErrors(prev => ({ ...prev, pr_ot_date: 'Please enter a valid date (DD-MM-YYYY)' }));
                                                    }
                                                }}
                                                className="w-full px-3 py-2.5 text-sm font-medium text-slate-800 bg-transparent outline-none"
                                            />
                                        </div>

                                        {calendarOpen && calendarCoords && (
                                            <div
                                                ref={calendarPopoverRef}
                                                style={{ left: `${calendarCoords.left}px`, bottom: `${calendarCoords.bottom}px` }}
                                                className="fixed z-[60] w-72 bg-white border border-slate-200 rounded-2xl shadow-2xl p-3.5 animate-in fade-in zoom-in-95 duration-150"
                                            >
                                                {/* Calendar Month/Year Header */}
                                                <div className="flex items-center justify-between gap-1.5 mb-3">
                                                    <div className="flex items-center gap-1">
                                                        <select
                                                            aria-label="Calendar month"
                                                            value={calendarViewDate.month}
                                                            onChange={(e) => setCalendarViewDate(prev => ({ ...prev, month: Number(e.target.value) }))}
                                                            className="text-xs font-bold text-slate-800 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg px-2 py-1 outline-none cursor-pointer"
                                                        >
                                                            {MONTH_NAMES.map((name, idx) => (
                                                                <option key={name} value={idx}>{name}</option>
                                                            ))}
                                                        </select>
                                                        <select
                                                            aria-label="Calendar year"
                                                            value={calendarViewDate.year}
                                                            onChange={(e) => setCalendarViewDate(prev => ({ ...prev, year: Number(e.target.value) }))}
                                                            className="text-xs font-bold text-slate-800 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg px-2 py-1 outline-none cursor-pointer"
                                                        >
                                                            {calendarYearOptions.map(yr => (
                                                                <option key={yr} value={yr}>{yr}</option>
                                                            ))}
                                                        </select>
                                                    </div>
                                                    <div className="flex items-center gap-1">
                                                        <button
                                                            type="button"
                                                            aria-label="Previous month"
                                                            onClick={() => setCalendarViewDate(prev => {
                                                                const m = prev.month === 0 ? 11 : prev.month - 1;
                                                                const y = prev.month === 0 ? prev.year - 1 : prev.year;
                                                                return { year: y, month: m };
                                                            })}
                                                            className="p-1 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-100 cursor-pointer"
                                                        >
                                                            <ChevronLeft className="w-4 h-4" />
                                                        </button>
                                                        <button
                                                            type="button"
                                                            aria-label="Next month"
                                                            onClick={() => setCalendarViewDate(prev => {
                                                                const m = prev.month === 11 ? 0 : prev.month + 1;
                                                                const y = prev.month === 11 ? prev.year + 1 : prev.year;
                                                                return { year: y, month: m };
                                                            })}
                                                            className="p-1 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-100 cursor-pointer"
                                                        >
                                                            <ChevronRight className="w-4 h-4" />
                                                        </button>
                                                    </div>
                                                </div>

                                                {/* Weekday Labels */}
                                                <div className="grid grid-cols-7 text-center mb-1">
                                                    {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map(d => (
                                                        <span key={d} className="text-[11px] font-bold text-slate-400 py-1">{d}</span>
                                                    ))}
                                                </div>

                                                {/* Days Grid */}
                                                <div className="grid grid-cols-7 gap-0.5 text-center">
                                                    {calendarDays.map(cell => {
                                                        const activeIso = formData.pr_ot_date || dmyToIso(displayDate);
                                                        const isSelected = activeIso === cell.iso;
                                                        const isToday = todayIstStr === cell.iso;
                                                        return (
                                                            <button
                                                                key={cell.iso}
                                                                type="button"
                                                                onClick={() => handleSelectCalendarIso(cell.iso)}
                                                                className={`h-8 w-full rounded-lg text-xs transition-colors cursor-pointer ${isSelected
                                                                    ? 'bg-blue-600 text-white font-bold shadow-xs'
                                                                    : isToday
                                                                        ? 'bg-blue-50 text-blue-700 font-bold ring-1 ring-blue-300 hover:bg-blue-100'
                                                                        : cell.isCurrentMonth
                                                                            ? 'text-slate-800 font-medium hover:bg-slate-100'
                                                                            : 'text-slate-400 hover:bg-slate-50'
                                                                    }`}
                                                            >
                                                                {cell.day}
                                                            </button>
                                                        );
                                                    })}
                                                </div>

                                                {/* Footer Actions */}
                                                <div className="flex items-center justify-between pt-2.5 mt-2 border-t border-slate-100">
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setFormData(prev => ({ ...prev, pr_ot_date: '' }));
                                                            setDisplayDate('');
                                                            setFormErrors(prev => ({ ...prev, pr_ot_date: 'From Date is required (format: DD-MM-YYYY)' }));
                                                            setCalendarOpen(false);
                                                        }}
                                                        className="text-xs font-semibold text-slate-500 hover:text-slate-800 px-2 py-1 rounded-lg hover:bg-slate-100 cursor-pointer"
                                                    >
                                                        Clear
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => handleSelectCalendarIso(todayIstStr)}
                                                        className="text-xs font-bold text-blue-600 hover:text-blue-700 px-2 py-1 rounded-lg hover:bg-blue-50 cursor-pointer"
                                                    >
                                                        Today
                                                    </button>
                                                </div>
                                            </div>
                                        )}
                                        {formErrors.pr_ot_date && (
                                            <p className="text-xs text-rose-600 font-medium">⚠ {formErrors.pr_ot_date}</p>
                                        )}
                                    </div>

                                    {/* OT Rate Per Hour */}
                                    <div className="space-y-1.5">
                                        <label className="block text-sm font-bold text-slate-800">
                                            OT Rate Per Hour <span className="text-rose-500">*</span>
                                        </label>
                                        <div className={`flex items-center rounded-xl border bg-white overflow-hidden transition-all ${formErrors.pr_ot_rate_per_hour
                                            ? 'border-rose-300 ring-2 ring-rose-500/10 bg-rose-50/20'
                                            : 'border-slate-200 hover:border-slate-300 focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-500/20'
                                            }`}>
                                            <span className="px-3.5 py-2.5 bg-slate-50/80 border-r border-slate-200/80 text-slate-500 font-semibold text-sm flex-shrink-0">
                                                ₹
                                            </span>
                                            <input
                                                type="number"
                                                step="0.01"
                                                min="0.01"
                                                required
                                                name="pr_ot_rate_per_hour"
                                                value={formData.pr_ot_rate_per_hour}
                                                onChange={(e) => {
                                                    const val = e.target.value;
                                                    setFormData({ ...formData, pr_ot_rate_per_hour: val });
                                                    const num = parseFloat(val);
                                                    setFormErrors(prev => ({
                                                        ...prev,
                                                        pr_ot_rate_per_hour: !isNaN(num) && num > 0 ? undefined : 'Rate must be greater than 0'
                                                    }));
                                                }}
                                                placeholder="e.g. 150.00"
                                                className="w-full px-3 py-2.5 text-sm font-medium text-slate-800 bg-transparent outline-none"
                                            />
                                        </div>
                                        {formErrors.pr_ot_rate_per_hour && (
                                            <p className="text-xs text-rose-600 font-medium">⚠ {formErrors.pr_ot_rate_per_hour}</p>
                                        )}
                                    </div>
                                </div>

                                {/* Section 4: Time Thresholds (Minimum Extra Working Hours & Maximum Allowed OT) */}
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                    {/* Minimum Extra Working Hours */}
                                    <div className="space-y-1.5">
                                        <label className="block text-sm font-bold text-slate-800">Minimum Extra Working Hours</label>
                                        <div className="flex items-start gap-2">
                                            <div className="flex-1 text-center">
                                                <input
                                                    type="text"
                                                    inputMode="numeric"
                                                    maxLength={2}
                                                    placeholder="HH"
                                                    value={timeInputs.minHours}
                                                    onChange={(e) => handleTimeInputChange('pr_min_working_hours', 'hours', e.target.value)}
                                                    className="w-full px-3 py-2 text-sm font-semibold text-slate-800 bg-white border border-slate-200 rounded-xl focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 outline-none text-center"
                                                />
                                                <span className="block text-[10px] font-semibold text-slate-400 uppercase tracking-wider mt-1">Hours</span>
                                            </div>
                                            <span className="text-base font-bold text-slate-400 pt-2">:</span>
                                            <div className="flex-1 text-center">
                                                <input
                                                    type="text"
                                                    inputMode="numeric"
                                                    maxLength={2}
                                                    placeholder="MM"
                                                    value={timeInputs.minMinutes}
                                                    onChange={(e) => handleTimeInputChange('pr_min_working_hours', 'minutes', e.target.value)}
                                                    className="w-full px-3 py-2 text-sm font-semibold text-slate-800 bg-white border border-slate-200 rounded-xl focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 outline-none text-center"
                                                />
                                                <span className="block text-[10px] font-semibold text-slate-400 uppercase tracking-wider mt-1">Minutes</span>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Maximum Allowed OT */}
                                    <div className="space-y-1.5">
                                        <label className="block text-sm font-bold text-slate-800">Maximum Allowed OT</label>
                                        <div className="flex items-start gap-2">
                                            <div className="flex-1 text-center">
                                                <input
                                                    type="text"
                                                    inputMode="numeric"
                                                    maxLength={2}
                                                    placeholder="HH"
                                                    value={timeInputs.maxHours}
                                                    onChange={(e) => handleTimeInputChange('pr_max_ot_hours', 'hours', e.target.value)}
                                                    className="w-full px-3 py-2 text-sm font-semibold text-slate-800 bg-white border border-slate-200 rounded-xl focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 outline-none text-center"
                                                />
                                                <span className="block text-[10px] font-semibold text-slate-400 uppercase tracking-wider mt-1">Hours</span>
                                            </div>
                                            <span className="text-base font-bold text-slate-400 pt-2">:</span>
                                            <div className="flex-1 text-center">
                                                <input
                                                    type="text"
                                                    inputMode="numeric"
                                                    maxLength={2}
                                                    placeholder="MM"
                                                    value={timeInputs.maxMinutes}
                                                    onChange={(e) => handleTimeInputChange('pr_max_ot_hours', 'minutes', e.target.value)}
                                                    className="w-full px-3 py-2 text-sm font-semibold text-slate-800 bg-white border border-slate-200 rounded-xl focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 outline-none text-center"
                                                />
                                                <span className="block text-[10px] font-semibold text-slate-400 uppercase tracking-wider mt-1">Minutes</span>
                                            </div>
                                        </div>
                                    </div>
                                </div>

                                {/* Section 5: OT Rounding Interval & Pre-Shift Overtime */}
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                                    {/* OT Rounding Interval */}
                                    <div className="space-y-1.5">
                                        <label className="block text-sm font-bold text-slate-800">OT Rounding Interval</label>
                                        <div className="flex gap-2">
                                            <div className="relative flex-1">
                                                <select
                                                    value={isCustomInterval ? 'custom' : formData.pr_ot_interval_minutes}
                                                    onChange={(e) => {
                                                        const val = e.target.value;
                                                        if (val === 'custom') {
                                                            setIsCustomInterval(true);
                                                            setFormData({ ...formData, pr_ot_interval_minutes: '' });
                                                        } else {
                                                            setIsCustomInterval(false);
                                                            setFormData({ ...formData, pr_ot_interval_minutes: val });
                                                        }
                                                    }}
                                                    className="w-full px-3.5 py-2.5 text-sm font-semibold text-slate-800 bg-white border border-slate-200 rounded-xl focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 outline-none transition-all cursor-pointer"
                                                >
                                                    <option value="">No Rounding (Exact Minutes)</option>
                                                    <option value="15">15 Minutes (Quarter Hour)</option>
                                                    <option value="30">30 Minutes (Half Hour)</option>
                                                    <option value="45">45 Minutes</option>
                                                    <option value="60">60 Minutes (Full Hour)</option>
                                                    <option value="custom">Custom Minutes...</option>
                                                </select>
                                            </div>

                                            {isCustomInterval && (
                                                <div className="relative w-28 flex items-center">
                                                    <input
                                                        type="number"
                                                        min="1"
                                                        max="1440"
                                                        value={formData.pr_ot_interval_minutes}
                                                        onChange={(e) => setFormData({ ...formData, pr_ot_interval_minutes: e.target.value })}
                                                        placeholder="Mins"
                                                        className="w-full pl-3 pr-9 py-2.5 text-sm font-bold text-slate-800 bg-white border border-slate-200 rounded-xl focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 outline-none text-center"
                                                    />
                                                    <span className="absolute right-2.5 text-xs font-semibold text-slate-400 pointer-events-none">min</span>
                                                </div>
                                            )}
                                        </div>
                                    </div>

                                    {/* Pre-Shift Overtime */}
                                    <div className="space-y-1.5">
                                        <label className="block text-sm font-bold text-slate-800">Pre-Shift Overtime</label>
                                        <button
                                            type="button"
                                            onClick={() => setFormData(prev => ({ ...prev, pr_include_pre_shift_ot: !prev.pr_include_pre_shift_ot }))}
                                            className={`w-full px-3.5 py-2.5 rounded-xl border transition-all cursor-pointer flex items-center justify-between gap-3 ${formData.pr_include_pre_shift_ot
                                                ? 'bg-blue-50/40 border-blue-200'
                                                : 'bg-white border-slate-200 hover:border-slate-300'
                                                }`}
                                        >
                                            <div className="flex items-center gap-2.5 min-w-0">
                                                <Clock className={`w-4.5 h-4.5 flex-shrink-0 ${formData.pr_include_pre_shift_ot ? 'text-blue-600' : 'text-slate-400'}`} />
                                                <span className="text-sm font-medium text-slate-800 truncate">Include Pre-Shift OT</span>
                                            </div>
                                            <div className={`w-11 h-6 flex items-center rounded-full p-0.5 transition-colors flex-shrink-0 ${formData.pr_include_pre_shift_ot ? 'bg-blue-600' : 'bg-slate-300'
                                                }`}>
                                                <div className={`bg-white w-5 h-5 rounded-full shadow-xs transform transition-transform ${formData.pr_include_pre_shift_ot ? 'translate-x-5' : 'translate-x-0'
                                                    }`} />
                                            </div>
                                        </button>
                                    </div>
                                </div>

                                {modalError && (
                                    <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-sm font-semibold flex items-center gap-2.5">
                                        <AlertCircle className="w-4 h-4 text-rose-600 flex-shrink-0" />
                                        <span>{modalError}</span>
                                    </div>
                                )}
                            </div>

                            {/* Modal Footer Actions */}
                            <div className="px-6 py-4 bg-white border-t border-slate-100 flex items-center justify-end gap-3">
                                <button
                                    type="button"
                                    onClick={handleCloseModal}
                                    className="px-5 py-2.5 text-sm font-bold text-slate-700 bg-slate-50 border border-slate-200 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={submitting}
                                    className="px-6 py-2.5 text-sm font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-xl shadow-sm shadow-blue-600/20 hover:shadow-md transition-all cursor-pointer disabled:opacity-50 flex items-center gap-2"
                                >
                                    {submitting ? (
                                        <>
                                            <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                                            <span>Saving...</span>
                                        </>
                                    ) : (
                                        <>
                                            <Check className="w-4 h-4" />
                                            <span>{editingRule ? 'Update Rule' : 'Create Rule'}</span>
                                        </>
                                    )}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* ========================================================================= */}
            {/* BULK ENABLE / DISABLE OT CONFIRMATION POPUP MODAL                         */}
            {/* ========================================================================= */}
            {bulkConfirmModal && (
                <div
                    className="fixed inset-y-0 right-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 animate-in fade-in duration-150"
                    style={{ left: `${pageLeft}px` }}
                >
                    <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-sm w-full p-6 text-center animate-in zoom-in-95 duration-150">
                        <div className={`w-12 h-12 rounded-2xl flex items-center justify-center mx-auto mb-4 border ${bulkConfirmModal.otApplicable === 'YES'
                            ? 'bg-emerald-50 border-emerald-100 text-emerald-600'
                            : 'bg-rose-50 border-rose-100 text-rose-600'
                            }`}>
                            {bulkConfirmModal.otApplicable === 'YES' ? (
                                <CheckCircle2 className="w-6 h-6" />
                            ) : (
                                <AlertTriangle className="w-6 h-6" />
                            )}
                        </div>
                        <h3 className="text-lg font-bold text-slate-900 mb-1">
                            {bulkConfirmModal.otApplicable === 'YES' ? 'Enable Overtime' : 'Disable Overtime'}
                        </h3>
                        <p className="text-slate-600 text-sm mb-2 font-semibold">
                            {bulkConfirmModal.count} employee{bulkConfirmModal.count === 1 ? '' : 's'} selected
                        </p>
                        <p className="text-slate-500 text-xs mb-4 leading-relaxed">
                            {bulkConfirmModal.otApplicable === 'YES'
                                ? 'OT will be enabled for the selected employees. Employees without an active individual rule will follow the current Company OT Rule.'
                                : 'OT will be disabled for the selected employees. Any active individual OT rules for these employees will be permanently stopped.'}
                        </p>
                        {bulkConfirmModal.otApplicable === 'YES' && (
                            <div className="mb-5 text-left">
                                <label className="block text-xs font-bold text-slate-700 mb-1">
                                    Effective From Date <span className="text-rose-500">*</span>
                                </label>
                                <input
                                    type="date"
                                    value={bulkEffectiveDate}
                                    onChange={(e) => setBulkEffectiveDate(e.target.value)}
                                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-xl text-slate-900 bg-white focus:border-blue-500 outline-none"
                                />
                            </div>
                        )}
                        <div className="flex items-center justify-center gap-3">
                            <button
                                type="button"
                                disabled={bulkUpdating}
                                onClick={() => setBulkConfirmModal(null)}
                                className="flex-1 px-4 py-2 text-sm font-bold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-xl transition-colors disabled:opacity-50 cursor-pointer"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                disabled={bulkUpdating}
                                onClick={() => handleBulkToggleOt(bulkConfirmModal.targetScope, bulkConfirmModal.otApplicable)}
                                className={`flex-1 px-4 py-2 text-sm font-bold text-white rounded-xl shadow-sm transition-colors disabled:opacity-50 cursor-pointer ${bulkConfirmModal.otApplicable === 'YES'
                                    ? 'bg-emerald-600 hover:bg-emerald-700'
                                    : 'bg-rose-600 hover:bg-rose-700'
                                    }`}
                            >
                                {bulkUpdating
                                    ? 'Updating...'
                                    : bulkConfirmModal.otApplicable === 'YES'
                                        ? 'Yes, Enable OT'
                                        : 'Yes, Disable OT'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* ========================================================================= */}
            {/* DELETE CONFIRMATION POPUP MODAL                                           */}
            {/* ========================================================================= */}
            {deleteModalOpen && (
                <div
                    className="fixed inset-y-0 right-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 animate-in fade-in duration-150"
                    style={{ left: `${pageLeft}px` }}
                >
                    <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-sm w-full p-6 text-center animate-in zoom-in-95 duration-150">
                        <div className="w-12 h-12 bg-rose-50 border border-rose-100 rounded-2xl flex items-center justify-center mx-auto mb-4 text-rose-600">
                            <AlertTriangle className="w-6 h-6" />
                        </div>
                        <h3 className="text-lg font-bold text-slate-900 mb-1">Delete Overtime Rule</h3>
                        <p className="text-slate-500 text-sm mb-5">
                            Are you sure you want to delete this rule? This action cannot be undone.
                        </p>
                        <div className="flex items-center justify-center gap-3">
                            <button
                                type="button"
                                onClick={() => {
                                    setDeleteModalOpen(false);
                                    setRuleToDelete(null);
                                    setTimeout(() => focusOnPrimary(), 100);
                                }}
                                className="flex-1 px-4 py-2 text-sm font-bold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-xl transition-colors cursor-pointer"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={handleDelete}
                                disabled={submitting}
                                className="flex-1 px-4 py-2 text-sm font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-xl shadow-sm transition-colors disabled:opacity-50 cursor-pointer"
                            >
                                {submitting ? "Deleting..." : "Yes, Delete"}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* ========================================================================= */}
            {/* OT RULES HISTORY MODAL                                                    */}
            {/* ========================================================================= */}
            {showHistoryModal && (
                <div
                    className="fixed inset-y-0 right-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 overflow-y-auto animate-in fade-in duration-150"
                    style={{
                        left: `${pageLeft}px`,
                        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Inter", "Helvetica Neue", Arial, sans-serif'
                    }}
                >
                    <div className="bg-white rounded-2xl md:rounded-3xl shadow-2xl border border-slate-200/90 w-full max-w-5xl max-h-[90vh] flex flex-col my-auto overflow-hidden animate-in zoom-in-95 duration-150">
                        {/* Modal Header */}
                        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 bg-white">
                            <div className="flex items-center gap-3.5">
                                <div className="w-10 h-10 rounded-full bg-blue-50 border border-blue-100 text-blue-600 flex items-center justify-center flex-shrink-0">
                                    <History className="w-5 h-5" />
                                </div>
                                <div>
                                    <h3 className="font-bold text-slate-900 text-lg leading-tight">
                                        {historyEmployeeTarget
                                            ? `${historyEmployeeTarget.name} (Emp ID: ${historyEmployeeTarget.id}) — OT Rules History`
                                            : 'Company OT Rules History'}
                                    </h3>
                                    <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                                        {historyEmployeeTarget
                                            ? 'All active, scheduled, and past overtime rule records for this employee'
                                            : 'All active, scheduled, and past company-wide overtime rule records and applicable staff'}
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => {
                                    setShowHistoryModal(false);
                                    setHistoryEmployeeTarget(null);
                                }}
                                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-xl hover:bg-slate-100 transition-colors cursor-pointer"
                                aria-label="Close history modal"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        {/* History Table Body */}
                        <div className="overflow-auto flex-1">
                            <table className="w-full text-left border-collapse">
                                <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 z-10">
                                    <tr>
                                        <th className="px-4 py-3 text-xs font-bold text-slate-500 uppercase tracking-wider">Status</th>
                                        <th className="px-4 py-3 text-xs font-bold text-slate-500 uppercase tracking-wider">
                                            {historyEmployeeTarget ? 'Enabled Date' : 'Effective From'}
                                        </th>
                                        <th className="px-4 py-3 text-xs font-bold text-slate-500 uppercase tracking-wider">Min Working</th>
                                        <th className="px-4 py-3 text-xs font-bold text-slate-500 uppercase tracking-wider">Max OT</th>
                                        <th className="px-4 py-3 text-xs font-bold text-slate-500 uppercase tracking-wider">OT Rate/Hr</th>
                                        <th className="px-4 py-3 text-xs font-bold text-slate-500 uppercase tracking-wider">Rounding</th>
                                        <th className="px-4 py-3 text-xs font-bold text-slate-500 uppercase tracking-wider">Pre-Shift OT</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-300">
                                    {(historyEmployeeTarget ? selectedEmployeeHistoryRules : allCompanyHistoryRules).length === 0 ? (
                                        <tr>
                                            <td colSpan={8} className="px-6 py-12 text-center text-slate-500 text-sm">
                                                No history records found.
                                            </td>
                                        </tr>
                                    ) : (
                                        (historyEmployeeTarget ? selectedEmployeeHistoryRules : allCompanyHistoryRules).map((rule) => {
                                            const status = getHistoryStatus(rule);
                                            const empDisplayName = historyEmployeeTarget
                                                ? (getEmployeeDisplayName(rule) || historyEmployeeTarget.name)
                                                : '';
                                            const empDisplayId = rule.pr_employee_id || historyEmployeeTarget?.id;
                                            return (
                                                <tr key={rule.pr_ot_rule_id} className="hover:bg-slate-50/70 transition-colors align-top">
                                                    <td className="px-4 py-3 whitespace-nowrap">
                                                        <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold ${status === 'Active'
                                                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                                            : status === 'Scheduled'
                                                                ? 'bg-blue-50 text-blue-700 border border-blue-200'
                                                                : 'bg-slate-100 text-slate-600 border border-slate-200'
                                                            }`}>
                                                            {status}
                                                        </span>
                                                    </td>
                                                    <td className="px-4 py-3 whitespace-nowrap text-xs sm:text-sm font-mono text-slate-700">
                                                        {rule.pr_ot_date ? String(rule.pr_ot_date).split('T')[0] : 'Baseline'}
                                                    </td>
                                                    <td className="px-4 py-3 whitespace-nowrap text-xs sm:text-sm text-slate-700">
                                                        {rule.pr_min_working_hours !== null && rule.pr_min_working_hours !== undefined ? formatHoursToHM(rule.pr_min_working_hours) : 'Not set'}
                                                    </td>
                                                    <td className="px-4 py-3 whitespace-nowrap text-xs sm:text-sm text-slate-700">
                                                        {rule.pr_max_ot_hours !== null && rule.pr_max_ot_hours !== undefined ? formatHoursToHM(rule.pr_max_ot_hours) : 'Not set'}
                                                    </td>
                                                    <td className="px-4 py-3 whitespace-nowrap text-xs sm:text-sm font-bold text-emerald-700">
                                                        {rule.pr_ot_rate_per_hour !== null && rule.pr_ot_rate_per_hour !== undefined ? `₹${Number(rule.pr_ot_rate_per_hour).toFixed(2)}` : '-'}
                                                    </td>
                                                    <td className="px-4 py-3 whitespace-nowrap text-xs sm:text-sm text-slate-600">
                                                        {rule.pr_ot_interval_minutes ? `${rule.pr_ot_interval_minutes}m` : 'Exact'}
                                                    </td>
                                                    <td className="px-4 py-3 whitespace-nowrap">
                                                        <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-bold ${rule.pr_include_pre_shift_ot ? 'bg-blue-50 text-blue-700' : 'bg-slate-100 text-slate-600'}`}>
                                                            {rule.pr_include_pre_shift_ot ? 'Yes' : 'No'}
                                                        </span>
                                                    </td>
                                                </tr>
                                            );
                                        })
                                    )}
                                </tbody>
                            </table>

                            {false && historyEmployeeTarget && employeeActivityLogs.length > 0 && (
                                <div className="border-t border-slate-200 px-4 py-4 bg-slate-50/50">
                                    <h4 className="text-xs font-bold text-slate-600 uppercase tracking-wider mb-2.5">
                                        Enable / Disable Activity History
                                    </h4>
                                    <div className="space-y-1.5">
                                        {employeeActivityLogs.map((log, idx) => {
                                            let newVal: { pr_ot_applicable?: string; pr_ot_date?: string } = {};
                                            try {
                                                const rawNew = log.new_data ?? log.pr_new_value;
                                                newVal = typeof rawNew === 'string' ? JSON.parse(rawNew) : (rawNew || {});
                                            } catch {}
                                            const isEnabled = String(newVal.pr_ot_applicable || '').toUpperCase() === 'YES';
                                            const dateStr = newVal.pr_ot_date ? String(newVal.pr_ot_date).split('T')[0] : null;
                                            const tsRaw = log.pr_created_at || log.created_at;
                                            const ts = tsRaw ? new Date(tsRaw).toLocaleString() : '';
                                            return (
                                                <div key={log.id ?? log.pr_log_id ?? idx} className="flex items-center justify-between text-xs bg-white border border-slate-200 rounded-lg px-3 py-2">
                                                    <div className="flex items-center gap-2">
                                                        <span className={`px-2 py-0.5 rounded-full font-bold ${isEnabled ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
                                                            {isEnabled ? 'Active' : 'Inactive'}
                                                        </span>
                                                        {isEnabled && dateStr && (
                                                            <span className="text-slate-600 font-mono">Effective: {dateStr}</span>
                                                        )}
                                                    </div>
                                                    <span className="text-slate-400">{ts}</span>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Modal Footer */}
                        <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-100 flex justify-end">
                            <button
                                type="button"
                                onClick={() => {
                                    setShowHistoryModal(false);
                                    setHistoryEmployeeTarget(null);
                                }}
                                className="px-5 py-2 text-sm font-bold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
                            >
                                Close
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <InputFocusFix />
        </div>
    );
}
