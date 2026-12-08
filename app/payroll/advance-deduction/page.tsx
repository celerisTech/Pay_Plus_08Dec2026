'use client';

import React, { useState, useEffect, useRef, useMemo } from 'react';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { useModal } from '@/components/ModalProvider';
import { validateCalendarDate } from '@/lib/validations';
import { matchesEmployeeFilter, getEmployeeDisplayName, formatEmployeeName } from '@/lib/utils/employeeFilter';
import {
    HandCoins,
    Receipt,
    Plus,
    Search,
    Filter,
    ChevronDown,
    ChevronRight,
    Building2,
    Calendar,
    CalendarDays,
    Trash2,
    Edit2,
    X,
    FileSpreadsheet,
    Wallet,
    ArrowDownRight,
    ArrowUpRight,
    AlertCircle,
    CheckCircle2,
    Clock,
    Users,
    Info,
    TrendingDown,
    TrendingUp,
    Briefcase,
    Lock
} from 'lucide-react';

const isMultipleRecoveryType = (rawType?: string | null) =>
    rawType === 'Old' || rawType === 'Multiple Recovery';

const isSingleRecoveryType = (rawType?: string | null) =>
    rawType === 'Newly' || rawType === 'Single Recovery' || !rawType;

const isPaymentLocked = (payment: any, allDeductions: any[]): boolean => {
    if (!payment || !allDeductions || allDeductions.length === 0) return false;
    const isMultiple = isMultipleRecoveryType(payment.pr_advance_type);
    const paymentDate = payment.pr_date_given ? String(payment.pr_date_given).slice(0, 10) : '';

    return allDeductions.some(d => {
        if (String(d.pr_employee_id) !== String(payment.pr_employee_id)) return false;
        if ((Number(d.pr_amount) || 0) <= 0) return false;
        const matchesCategory = isMultiple
            ? isMultipleRecoveryType(d.pr_advance_type)
            : isSingleRecoveryType(d.pr_advance_type);
        if (!matchesCategory) return false;
        const dedDate = d.pr_from_date ? String(d.pr_from_date).slice(0, 10) : '';
        if (paymentDate && dedDate && dedDate < paymentDate) return false;
        return true;
    });
};

const getEarliestAdvanceDate = (
    employeeId: string | number,
    category: 'SINGLE' | 'MULTIPLE',
    allPayments: any[]
): string => {
    if (!employeeId || !allPayments || allPayments.length === 0) return '';
    let minDate = '';
    for (const p of allPayments) {
        if (String(p.pr_employee_id) !== String(employeeId)) continue;
        const matches =
            category === 'MULTIPLE' ? isMultipleRecoveryType(p.pr_advance_type) : isSingleRecoveryType(p.pr_advance_type);
        if (!matches) continue;
        const dKey = p.pr_date_given ? String(p.pr_date_given).slice(0, 10) : '';
        if (dKey && (!minDate || dKey < minDate)) {
            minDate = dKey;
        }
    }
    return minDate;
};

interface Employee {
    id: number;
    pr_employee_id: number;
    pr_first_name: string;
    pr_middle_name?: string;
    pr_last_name: string;
    pr_company_id: number;
    pr_department_id: number;
    pr_subcategory_id?: number;
    pr_salary_type: string;
    pr_ctc_monthly?: number;
    pr_designation?: string;
    pr_date_of_joining?: string;
}

interface Department {
    pr_department_id: number;
    pr_department_name: string;
}

interface AdvancePayment {
    pr_advance_id: number;
    pr_employee_id: number;
    pr_manual_employee_id?: number;
    pr_first_name: string;
    pr_middle_name?: string;
    pr_last_name: string;
    pr_department_id: number;
    pr_department_name: string;
    pr_amount: number;
    pr_date_given: string;
    pr_description: string;
    pr_advance_type?: string;
    pr_no_of_deductions?: number;
    pr_status: string;
    pr_created_at: string;
}

interface AdvanceDeduction {
    pr_deduction_id: number;
    pr_employee_id: number;
    pr_manual_employee_id?: number;
    pr_first_name: string;
    pr_middle_name?: string;
    pr_last_name: string;
    pr_department_id: number;
    pr_department_name: string;
    pr_amount: number;
    pr_from_date: string;
    pr_to_date: string;
    pr_description: string;
    pr_advance_type?: string;
    pr_no_of_deductions?: number;
    pr_status: string;
    pr_created_at: string;
}

const formatCurrency = (val: number | string | undefined | null) => {
    const num = Number(val);
    if (isNaN(num) || num === 0) return '₹0.00';
    return `₹${num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const formatDate = (dateStr: string) => {
    if (!dateStr) return '-';
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return '-';
    return `${d.getDate().toString().padStart(2, '0')}-${(d.getMonth() + 1).toString().padStart(2, '0')}-${d.getFullYear()}`;
};

const formatDateForInput = (dateStr: string) => {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const SearchableEmployeeSelect = ({
    employees,
    value,
    onChange,
    placeholder = 'Select Employee...'
}: {
    employees: Employee[];
    value: string;
    onChange: (val: string) => void;
    activeColor?: string;
    placeholder?: string;
}) => {
    const [isOpen, setIsOpen] = useState(false);
    const [inputValue, setInputValue] = useState('');
    const ref = useRef<HTMLDivElement>(null);

    const selectedEmp = employees.find(e => String(e.id) === value);
    const empDisplayId = (emp: Employee) => emp.pr_employee_id;
    const formattedSelectedName = selectedEmp
        ? `${getEmployeeDisplayName(selectedEmp)} (${empDisplayId(selectedEmp)})`
        : '';

    useEffect(() => {
        if (!isOpen) {
            setInputValue(formattedSelectedName);
        }
    }, [isOpen, formattedSelectedName]);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (ref.current && !ref.current.contains(event.target as Node)) {
                setIsOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    const filtered = employees.filter(e => {
        if (!isOpen || inputValue === formattedSelectedName) return true;
        const s = inputValue.toLowerCase();
        return (
            matchesEmployeeFilter(e, s) ||
            empDisplayId(e)?.toString().toLowerCase().includes(s)
        );
    });

    return (
        <div ref={ref} className="relative w-full">
            <div
                className={`relative w-full bg-white border rounded-xl overflow-hidden transition-all duration-200 flex items-center ${
                    isOpen
                        ? 'border-blue-500 ring-2 ring-blue-500/20 shadow-xs'
                        : 'border-slate-300 hover:border-slate-400'
                }`}
            >
                <div className="pl-3 text-slate-400">
                    <Search className="w-4 h-4" />
                </div>
                <input
                    type="text"
                    className="w-full pl-2.5 pr-8 py-2.5 text-slate-900 text-sm outline-none bg-transparent placeholder-slate-400"
                    placeholder={placeholder}
                    value={inputValue}
                    onClick={() => {
                        setIsOpen(true);
                        setInputValue('');
                    }}
                    onChange={e => {
                        setIsOpen(true);
                        setInputValue(e.target.value);
                    }}
                    onKeyDown={e => {
                        if (e.key === 'Escape') setIsOpen(false);
                    }}
                />
                <button
                    type="button"
                    aria-label="Toggle options"
                    tabIndex={-1}
                    onClick={e => {
                        e.stopPropagation();
                        setIsOpen(!isOpen);
                    }}
                    className="absolute inset-y-0 right-0 flex items-center pr-3 cursor-pointer text-slate-400 hover:text-slate-600 focus:outline-none"
                >
                    <ChevronDown
                        className={`w-4 h-4 transition-transform duration-200 ${
                            isOpen ? 'rotate-180 text-blue-600' : ''
                        }`}
                    />
                </button>
            </div>
            {isOpen && (
                <div className="absolute z-30 w-full mt-1.5 bg-white border border-slate-200 rounded-xl shadow-xl max-h-60 overflow-y-auto py-1 divide-y divide-slate-50">
                    {filtered.length > 0 ? (
                        filtered.map(emp => {
                            const isSelected = String(emp.id) === value;
                            return (
                                <div
                                    key={emp.id}
                                    className={`px-3.5 py-2.5 text-sm cursor-pointer transition-colors flex items-center justify-between ${
                                        isSelected
                                            ? 'bg-blue-50/80 text-blue-900 font-medium'
                                            : 'hover:bg-slate-50 text-slate-700'
                                    }`}
                                    onClick={() => {
                                        onChange(String(emp.id));
                                        setIsOpen(false);
                                    }}
                                >
                                    <div className="flex items-center gap-2.5">
                                        <div className="w-7 h-7 rounded-full bg-slate-100 text-slate-700 flex items-center justify-center text-xs font-bold uppercase">
                                            {emp.pr_first_name?.[0] || 'E'}
                                        </div>
                                        <div>
                                            <span className="font-semibold text-slate-900">
                                                {getEmployeeDisplayName(emp)}
                                            </span>
                                            {emp.pr_designation && (
                                                <span className="text-xs text-slate-400 block">
                                                    {emp.pr_designation}
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                    <span className="text-xs px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 font-mono font-medium">
                                        ID: {empDisplayId(emp)}
                                    </span>
                                </div>
                            );
                        })
                    ) : (
                        <div className="px-4 py-4 text-xs text-slate-400 text-center">
                            No employees found
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default function AdvanceDeductionPage() {
    const { user, hasPermission } = usePermissions();
    const { showAlert, showConfirm } = useModal();

    const [employees, setEmployees] = useState<Employee[]>([]);
    const [departments, setDepartments] = useState<Department[]>([]);
    const [payments, setPayments] = useState<AdvancePayment[]>([]);
    const [deductions, setDeductions] = useState<AdvanceDeduction[]>([]);
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
    const [deleteInfo, setDeleteInfo] = useState<{ id: number; type: 'PAYMENT' | 'DEDUCTION' | 'GROUP' | null }>({
        id: 0,
        type: null
    });

    const [selectedEmployeePayments, setSelectedEmployeePayments] = useState<any[] | null>(null);
    const [loading, setLoading] = useState(true);
    const [activeTab, setActiveTab] = useState<'PAYMENT' | 'DEDUCTION' | 'SALARY_SUMMARY'>('PAYMENT');
    const [filterDepartmentId, setFilterDepartmentId] = useState('');
    const [filterMonth, setFilterMonth] = useState(() => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    });
    const [filterStatus, setFilterStatus] = useState<'ALL' | 'PENDING' | 'SETTLED'>('ALL');

    const [summaryMonth, setSummaryMonth] = useState(() => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    });
    const [summaryData, setSummaryData] = useState<any[]>([]);
    const [summaryLoading, setSummaryLoading] = useState(false);
    const [searchTerm, setSearchTerm] = useState('');
    const [expandedRows, setExpandedRows] = useState<string[]>([]);

    const toggleRow = (id: string) => {
        setExpandedRows(prev => (prev.includes(id) ? prev.filter(r => r !== id) : [...prev, id]));
    };

    const [showPaymentModal, setShowPaymentModal] = useState(false);
    const [showDeductionModal, setShowDeductionModal] = useState(false);

    // Form states
    const [modalDepartmentId, setModalDepartmentId] = useState('');
    const [modalSubdepartmentId, setModalSubdepartmentId] = useState('');
    const [subdepartments, setSubdepartments] = useState<any[]>([]);
    const [selectedEmployeeId, setSelectedEmployeeId] = useState('');
    const [amount, setAmount] = useState('');

    useEffect(() => {
        if (modalDepartmentId) {
            authenticatedFetch(`/api/department-subcategory?department_id=${modalDepartmentId}`)
                .then(r => r.json())
                .then(data => {
                    if (data?.success) {
                        setSubdepartments(data.data || []);
                    } else {
                        setSubdepartments([]);
                    }
                })
                .catch(error => {
                    console.error('Failed to fetch sub-departments:', error);
                    setSubdepartments([]);
                });
        } else {
            setSubdepartments([]);
        }
    }, [modalDepartmentId]);

    const getTodayDateStr = () => {
        const today = new Date();
        return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    };

    const [dateGiven, setDateGiven] = useState(getTodayDateStr());
    const [fromDate, setFromDate] = useState('');
    const [toDate, setToDate] = useState('');
    const [periodSelection, setPeriodSelection] = useState('');
    const [description, setDescription] = useState('');
    const [advanceType, setAdvanceType] = useState('Single Recovery');
    const [singleRecoveryAmount, setSingleRecoveryAmount] = useState('');
    const [multipleRecoveryAmount, setMultipleRecoveryAmount] = useState('');
    const [messFeesAmount, setMessFeesAmount] = useState('');
    const [noOfDeductions, setNoOfDeductions] = useState('');
    const [editId, setEditId] = useState<number | null>(null);
    const [editRecords, setEditRecords] = useState<any[]>([]);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [dateGivenError, setDateGivenError] = useState('');

    const handleDateGivenChange = (val: string) => {
        if (!val) {
            setDateGiven('');
            setDateGivenError('Date is required');
            return;
        }
        const parts = val.split('-');
        let sanitized = val;
        if (parts[0] && parts[0].length > 4) {
            parts[0] = parts[0].slice(0, 4);
            sanitized = parts.join('-');
        }
        setDateGiven(sanitized);

        if (parts[0]) {
            const yearNum = parseInt(parts[0], 10);
            if (parts[0].length === 4 && (yearNum < 1900 || yearNum > 9999)) {
                setDateGivenError('Year must be a 4-digit year (1900 or later)');
                return;
            }
        }
        if (sanitized.length === 10) {
            const check = validateCalendarDate(sanitized, 'Date');
            if (!check.isValid) {
                setDateGivenError(check.message);
                return;
            }
        }
        setDateGivenError('');
    };

    const handleDateGivenBlur = () => {
        if (!dateGiven) {
            setDateGivenError('Date is required');
            return;
        }
        const check = validateCalendarDate(dateGiven, 'Date');
        if (!check.isValid) {
            setDateGivenError(check.message);
        } else {
            setDateGivenError('');
        }
    };

    useEffect(() => {
        if (showDeductionModal && selectedEmployeeId && !editId && (!editRecords || editRecords.length === 0)) {
            const pendingSingle = getEmployeePendingByType(selectedEmployeeId, 'Single Recovery');
            setSingleRecoveryAmount(pendingSingle > 0 ? pendingSingle.toFixed(2) : '');

            const pendingMultiple = getEmployeePendingByType(selectedEmployeeId, 'Multiple Recovery');
            if (pendingMultiple > 0) {
                const multPayment = payments.find(
                    p =>
                        String(p.pr_employee_id) === String(selectedEmployeeId) &&
                        (p.pr_advance_type === 'Multiple Recovery' || p.pr_advance_type === 'Old') &&
                        p.pr_no_of_deductions
                );
                if (multPayment && multPayment.pr_no_of_deductions && multPayment.pr_no_of_deductions > 0) {
                    const suggestedDeductionAmount = multPayment.pr_amount / multPayment.pr_no_of_deductions;
                    setMultipleRecoveryAmount(suggestedDeductionAmount.toFixed(2));
                } else {
                    setMultipleRecoveryAmount('');
                }
            } else {
                setMultipleRecoveryAmount('');
            }
            setMessFeesAmount('');
            setNoOfDeductions('');
        }
    }, [selectedEmployeeId, showDeductionModal, editId, editRecords, payments]);

    const parseTimestamp = (dateStr: any) => {
        if (!dateStr) return 0;
        if (typeof dateStr === 'number') return dateStr;
        const str = String(dateStr).trim().replace(' ', 'T');
        const time = new Date(str).getTime();
        return isNaN(time) ? 0 : time;
    };

    const getEmployeePendingByType = (employeeId: number | string, type: 'Single Recovery' | 'Multiple Recovery') => {
        const legacyType = type === 'Single Recovery' ? 'Newly' : 'Old';
        const empPayments = payments
            .filter(
                pay =>
                    String(pay.pr_employee_id) === String(employeeId) &&
                    (pay.pr_advance_type === type ||
                        pay.pr_advance_type === legacyType ||
                        (!pay.pr_advance_type && type === 'Single Recovery'))
            )
            .reduce((sum, pay) => sum + (Number(pay.pr_amount) || 0), 0);
        const empDeductions = deductions
            .filter(
                ded =>
                    String(ded.pr_employee_id) === String(employeeId) &&
                    (ded.pr_advance_type === type ||
                        ded.pr_advance_type === legacyType ||
                        (!ded.pr_advance_type && type === 'Single Recovery'))
            )
            .reduce((sum, ded) => sum + (Number(ded.pr_amount) || 0), 0);
        return Math.max(0, empPayments - empDeductions);
    };

    const calculatePendingBeforeByType = (
        employeeId: number | string,
        type: 'Single Recovery' | 'Multiple Recovery',
        asOfTimestamp: string | undefined | null
    ) => {
        if (!asOfTimestamp) return getEmployeePendingByType(employeeId, type);
        const asOfTime = parseTimestamp(asOfTimestamp);
        const legacyType = type === 'Single Recovery' ? 'Newly' : 'Old';

        const empPayments = payments
            .filter(
                pay =>
                    String(pay.pr_employee_id) === String(employeeId) &&
                    (pay.pr_advance_type === type ||
                        pay.pr_advance_type === legacyType ||
                        (!pay.pr_advance_type && type === 'Single Recovery')) &&
                    parseTimestamp(pay.pr_created_at || pay.pr_date_given) <= asOfTime
            )
            .reduce((sum, pay) => sum + (Number(pay.pr_amount) || 0), 0);

        const empDeductionsBefore = deductions
            .filter(
                ded =>
                    String(ded.pr_employee_id) === String(employeeId) &&
                    (ded.pr_advance_type === type ||
                        ded.pr_advance_type === legacyType ||
                        (!ded.pr_advance_type && type === 'Single Recovery')) &&
                    parseTimestamp(ded.pr_created_at || ded.pr_from_date) < asOfTime
            )
            .reduce((sum, ded) => sum + (Number(ded.pr_amount) || 0), 0);

        return Math.max(0, empPayments - empDeductionsBefore);
    };

    const getEmployeeTotalPending = (employeeId: number | string) => {
        return (
            getEmployeePendingByType(employeeId, 'Single Recovery') +
            getEmployeePendingByType(employeeId, 'Multiple Recovery')
        );
    };

    const safeFetchJson = async (res: Response) => {
        try {
            const text = await res.text();
            if (!text) return { success: false, message: `Server error (${res.status})` };
            try {
                return JSON.parse(text);
            } catch {
                return { success: false, message: `Server error (${res.status})` };
            }
        } catch (err: any) {
            return { success: false, message: err.message || 'Network error' };
        }
    };

    useEffect(() => {
        if (user) {
            fetchData();
            fetchEmployees();
            fetchDepartments();
        }
    }, [user]);

    const fetchDepartments = async () => {
        try {
            const res = await authenticatedFetch('/api/department');
            const data = await safeFetchJson(res);
            if (res.ok && data.success) {
                setDepartments(data.data || []);
            }
        } catch (error) {
            console.error('Error fetching departments:', error);
        }
    };

    const fetchEmployees = async () => {
        try {
            const res = await authenticatedFetch('/api/employee');
            const data = await safeFetchJson(res);
            if (res.ok && data.success) {
                setEmployees(data.data || []);
            }
        } catch (error) {
            console.error('Error fetching employees:', error);
        }
    };

    const fetchData = async () => {
        setLoading(true);
        try {
            const res = await authenticatedFetch('/api/payroll/advance-deduction');
            const data = await safeFetchJson(res);
            if (res.ok && data.success) {
                setPayments(data.data.payments || []);
                setDeductions(data.data.deductions || []);
            }
        } catch (error) {
            console.error('Error fetching records:', error);
        } finally {
            setLoading(false);
        }
    };

    const fetchSummaryData = async () => {
        if (!summaryMonth) return;
        setSummaryLoading(true);
        try {
            const res = await authenticatedFetch(`/api/payroll/salary-deduction-summary?month=${summaryMonth}`);
            const data = await safeFetchJson(res);
            if (res.ok && data.success) {
                setSummaryData(data.data || []);
            } else {
                setSummaryData([]);
            }
        } catch (error) {
            console.error('Error fetching summary:', error);
            setSummaryData([]);
        } finally {
            setSummaryLoading(false);
        }
    };

    useEffect(() => {
        if (user && activeTab === 'SALARY_SUMMARY') {
            fetchSummaryData();
        }
    }, [user, activeTab, summaryMonth]);

    const resetForm = () => {
        setModalDepartmentId('');
        setModalSubdepartmentId('');
        setSelectedEmployeeId('');
        setAmount('');
        setSingleRecoveryAmount('');
        setMultipleRecoveryAmount('');
        setMessFeesAmount('');
        setNoOfDeductions('');
        setDateGiven(getTodayDateStr());
        setDateGivenError('');
        setFromDate('');
        setToDate('');
        setPeriodSelection('');
        setDescription('');
        setAdvanceType('Single Recovery');
        setEditId(null);
        setEditRecords([]);
        setIsSubmitting(false);
    };

    const handleRecordPayment = async () => {
        if (!selectedEmployeeId || !amount || !dateGiven) {
            showAlert('Please fill all required fields', 'warning');
            return;
        }

        const dateCheck = validateCalendarDate(dateGiven, 'Date Given');
        if (!dateCheck.isValid) {
            setDateGivenError(dateCheck.message);
            showAlert(dateCheck.message, 'warning');
            return;
        }

        setIsSubmitting(true);
        try {
            const emp = employees.find(e => e.id.toString() === selectedEmployeeId);
            const res = await authenticatedFetch('/api/payroll/advance-deduction', {
                method: editId ? 'PUT' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    id: editId,
                    type: 'PAYMENT',
                    pr_company_id: emp?.pr_company_id || 1,
                    pr_employee_id: selectedEmployeeId,
                    pr_amount: parseFloat(amount),
                    pr_advance_type: advanceType,
                    pr_date_given: dateGiven,
                    pr_description: description,
                    pr_no_of_deductions:
                        advanceType === 'Multiple Recovery' && noOfDeductions ? parseInt(noOfDeductions) : null
                })
            });

            const data = await safeFetchJson(res);
            if (res.ok && data.success) {
                await showAlert('Advance payment recorded successfully', 'success');
                setShowPaymentModal(false);
                resetForm();
                fetchData();
            } else {
                showAlert(data.message || 'Failed to record payment', 'error');
            }
        } catch (error: any) {
            showAlert(error.message, 'error');
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleRecordDeduction = async () => {
        if (!selectedEmployeeId || !dateGiven) {
            showAlert('Please fill required fields (Employee and Date)', 'warning');
            return;
        }

        const dateCheck = validateCalendarDate(dateGiven, 'Deduction Date');
        if (!dateCheck.isValid) {
            setDateGivenError(dateCheck.message);
            showAlert(dateCheck.message, 'warning');
            return;
        }

        if (!singleRecoveryAmount && !multipleRecoveryAmount && !messFeesAmount && !amount) {
            showAlert('Please enter at least one deduction amount', 'warning');
            return;
        }

        const hasSingleRecovery =
            (singleRecoveryAmount && parseFloat(singleRecoveryAmount) > 0) ||
            (!singleRecoveryAmount && !multipleRecoveryAmount && !messFeesAmount && amount && parseFloat(amount) > 0 && isSingleRecoveryType(advanceType));
        const hasMultipleRecovery =
            (multipleRecoveryAmount && parseFloat(multipleRecoveryAmount) > 0) ||
            (!singleRecoveryAmount && !multipleRecoveryAmount && !messFeesAmount && amount && parseFloat(amount) > 0 && isMultipleRecoveryType(advanceType));

        if (hasSingleRecovery) {
            const minSingleDate = getEarliestAdvanceDate(selectedEmployeeId, 'SINGLE', payments);
            if (minSingleDate && dateGiven < minSingleDate) {
                const [y, m, d] = minSingleDate.split('-');
                const msg = `Deduction date cannot be earlier than the Single Advance given date (${d}-${m}-${y}).`;
                setDateGivenError(msg);
                showAlert(msg, 'warning');
                return;
            }
        }

        if (hasMultipleRecovery) {
            const minMultipleDate = getEarliestAdvanceDate(selectedEmployeeId, 'MULTIPLE', payments);
            if (minMultipleDate && dateGiven < minMultipleDate) {
                const [y, m, d] = minMultipleDate.split('-');
                const msg = `Deduction date cannot be earlier than the Multiple Advance given date (${d}-${m}-${y}).`;
                setDateGivenError(msg);
                showAlert(msg, 'warning');
                return;
            }
        }

        // Over-deduction check against pending balance
        let editingSingleAmt = 0;
        let editingMultipleAmt = 0;
        if (editRecords && editRecords.length > 0) {
            for (const rec of editRecords) {
                if (String(rec.pr_employee_id) === String(selectedEmployeeId)) {
                    if (isSingleRecoveryType(rec.pr_advance_type)) editingSingleAmt += Number(rec.pr_amount) || 0;
                    else if (isMultipleRecoveryType(rec.pr_advance_type)) editingMultipleAmt += Number(rec.pr_amount) || 0;
                }
            }
        } else if (editId) {
            const existingDed = deductions.find(d => d.pr_deduction_id === editId);
            if (existingDed && String(existingDed.pr_employee_id) === String(selectedEmployeeId)) {
                if (isSingleRecoveryType(existingDed.pr_advance_type)) editingSingleAmt = Number(existingDed.pr_amount) || 0;
                else if (isMultipleRecoveryType(existingDed.pr_advance_type)) editingMultipleAmt = Number(existingDed.pr_amount) || 0;
            }
        }

        if (hasSingleRecovery) {
            const enteredSingle = parseFloat(singleRecoveryAmount || amount || '0') || 0;
            const maxSingle = Math.max(0, getEmployeePendingByType(selectedEmployeeId, 'Single Recovery')) + editingSingleAmt;
            if (enteredSingle > maxSingle + 0.01) {
                showAlert(
                    `Single Recovery amount (${formatCurrency(enteredSingle)}) exceeds pending balance (${formatCurrency(maxSingle)}).`,
                    'warning'
                );
                return;
            }
        }

        if (hasMultipleRecovery) {
            const enteredMultiple = parseFloat(multipleRecoveryAmount || amount || '0') || 0;
            const maxMultiple = Math.max(0, getEmployeePendingByType(selectedEmployeeId, 'Multiple Recovery')) + editingMultipleAmt;
            if (enteredMultiple > maxMultiple + 0.01) {
                showAlert(
                    `Multiple Recovery amount (${formatCurrency(enteredMultiple)}) exceeds pending balance (${formatCurrency(maxMultiple)}).`,
                    'warning'
                );
                return;
            }
        }

        setIsSubmitting(true);
        try {
            const emp = employees.find(e => e.id.toString() === selectedEmployeeId);
            const recordsToSubmit = [];

            if (singleRecoveryAmount)
                recordsToSubmit.push({ type: 'Single Recovery', amount: parseFloat(singleRecoveryAmount) });
            if (multipleRecoveryAmount)
                recordsToSubmit.push({
                    type: 'Multiple Recovery',
                    amount: parseFloat(multipleRecoveryAmount),
                    pr_no_of_deductions: noOfDeductions ? parseInt(noOfDeductions) : null
                });
            if (messFeesAmount) recordsToSubmit.push({ type: 'Mess Fees', amount: parseFloat(messFeesAmount) });
            if (amount && recordsToSubmit.length === 0)
                recordsToSubmit.push({ type: advanceType || 'Single Recovery', amount: parseFloat(amount) });

            let allSuccess = true;

            if (editRecords && editRecords.length > 0) {
                for (const rec of editRecords) {
                    await authenticatedFetch(`/api/payroll/advance-deduction?id=${rec.pr_deduction_id}&type=DEDUCTION`, {
                        method: 'DELETE'
                    });
                }
                for (const rec of recordsToSubmit) {
                    const res = await authenticatedFetch('/api/payroll/advance-deduction', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            type: 'DEDUCTION',
                            pr_company_id: emp?.pr_company_id || 1,
                            pr_employee_id: selectedEmployeeId,
                            pr_amount: rec.amount,
                            pr_advance_type: rec.type,
                            pr_date: dateGiven,
                            pr_description: description,
                            pr_no_of_deductions: rec.pr_no_of_deductions || null
                        })
                    });
                    const data = await safeFetchJson(res);
                    if (!data.success) allSuccess = false;
                }
                if (allSuccess) {
                    await showAlert('Deduction(s) updated successfully', 'success');
                    setShowDeductionModal(false);
                    resetForm();
                    fetchData();
                    return;
                }
            }

            if (editId) {
                let editedType = advanceType;
                let editedAmount = '';

                if (editedType === 'Single Recovery' || editedType === 'Newly') {
                    editedType = 'Single Recovery';
                    editedAmount = singleRecoveryAmount;
                } else if (editedType === 'Multiple Recovery' || editedType === 'Old') {
                    editedType = 'Multiple Recovery';
                    editedAmount = multipleRecoveryAmount;
                } else if (editedType === 'Mess Fees') {
                    editedType = 'Mess Fees';
                    editedAmount = messFeesAmount;
                } else {
                    editedAmount = amount;
                }

                if (editedAmount) {
                    const res = await authenticatedFetch('/api/payroll/advance-deduction', {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            id: editId,
                            type: 'DEDUCTION',
                            pr_company_id: emp?.pr_company_id || 1,
                            pr_employee_id: selectedEmployeeId,
                            pr_amount: parseFloat(editedAmount),
                            pr_advance_type: editedType,
                            pr_date: dateGiven,
                            pr_description: description,
                            pr_no_of_deductions:
                                editedType === 'Multiple Recovery' && noOfDeductions ? parseInt(noOfDeductions) : null
                        })
                    });
                    const data = await safeFetchJson(res);
                    if (!data.success) allSuccess = false;
                }

                for (const rec of recordsToSubmit) {
                    if (rec.type !== editedType) {
                        const res = await authenticatedFetch('/api/payroll/advance-deduction', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                type: 'DEDUCTION',
                                pr_company_id: emp?.pr_company_id || 1,
                                pr_employee_id: selectedEmployeeId,
                                pr_amount: rec.amount,
                                pr_advance_type: rec.type,
                                pr_date: dateGiven,
                                pr_description: description,
                                pr_no_of_deductions: rec.pr_no_of_deductions || null
                            })
                        });
                        const data = await safeFetchJson(res);
                        if (!data.success) allSuccess = false;
                    }
                }
            } else {
                for (const rec of recordsToSubmit) {
                    const res = await authenticatedFetch('/api/payroll/advance-deduction', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            type: 'DEDUCTION',
                            pr_company_id: emp?.pr_company_id || 1,
                            pr_employee_id: selectedEmployeeId,
                            pr_amount: rec.amount,
                            pr_advance_type: rec.type,
                            pr_date: dateGiven,
                            pr_description: description,
                            pr_no_of_deductions: rec.pr_no_of_deductions || null
                        })
                    });
                    const data = await safeFetchJson(res);
                    if (!data.success) allSuccess = false;
                }
            }

            if (allSuccess) {
                await showAlert('Deduction(s) recorded successfully', 'success');
                setShowDeductionModal(false);
                resetForm();
                fetchData();
            } else {
                showAlert('Some records failed to save. Please check the list.', 'error');
                fetchData();
            }
        } catch (error: any) {
            showAlert(error.message, 'error');
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleEditPayment = (p: AdvancePayment) => {
        setEditId(p.pr_advance_id);
        setSelectedEmployeeId(p.pr_employee_id.toString());
        setModalDepartmentId(p.pr_department_id?.toString() || '');
        const emp = employees.find(e => e.id.toString() === p.pr_employee_id.toString());
        if (emp && emp.pr_subcategory_id) {
            setModalSubdepartmentId(emp.pr_subcategory_id.toString());
        } else {
            setModalSubdepartmentId('');
        }
        setAmount(p.pr_amount.toString());
        setDateGiven(formatDateForInput(p.pr_date_given));
        setDateGivenError('');
        setAdvanceType(p.pr_advance_type || 'Newly');
        setNoOfDeductions(p.pr_no_of_deductions?.toString() || '');
        setDescription(p.pr_description || '');
        setShowPaymentModal(true);
    };

    const handleDelete = async (id: number, type: 'PAYMENT' | 'DEDUCTION') => {
        setDeleteInfo({ id, type });
        setShowDeleteConfirm(true);
    };

    const confirmDelete = async () => {
        try {
            const res = await authenticatedFetch(
                `/api/payroll/advance-deduction?id=${deleteInfo.id}&type=${deleteInfo.type}`,
                {
                    method: 'DELETE'
                }
            );
            const data = await safeFetchJson(res);
            if (res.ok && data.success) {
                showAlert('Record deleted', 'success');
                fetchData();
            } else {
                showAlert(data.message || 'Failed to delete record', 'error');
            }
        } catch (error: any) {
            showAlert(error.message, 'error');
        } finally {
            setShowDeleteConfirm(false);
            setDeleteInfo({ id: 0, type: null });
        }
    };

    const handleEditGroupedDeduction = (group: any) => {
        setEditRecords(group.original_records);
        setSelectedEmployeeId(group.pr_employee_id.toString());
        setModalDepartmentId(group.pr_department_id?.toString() || '');
        const emp = employees.find(e => e.id.toString() === group.pr_employee_id.toString());
        if (emp && emp.pr_subcategory_id) {
            setModalSubdepartmentId(emp.pr_subcategory_id.toString());
        } else {
            setModalSubdepartmentId('');
        }

        setSingleRecoveryAmount(group.pr_new_amount > 0 ? group.pr_new_amount.toString() : '');
        setMultipleRecoveryAmount(group.pr_old_amount > 0 ? group.pr_old_amount.toString() : '');
        setMessFeesAmount(group.pr_mess_fees > 0 ? group.pr_mess_fees.toString() : '');
        setNoOfDeductions('');

        setDateGiven(formatDateForInput(group.pr_from_date));
        setDateGivenError('');
        setDescription(group.pr_description || '');
        setShowDeductionModal(true);
    };

    const handleDeleteGroup = async (group: any) => {
        if (!(await showConfirm('Are you sure you want to delete all deductions for this date?'))) return;
        try {
            for (const rec of group.original_records) {
                await authenticatedFetch(`/api/payroll/advance-deduction?id=${rec.pr_deduction_id}&type=DEDUCTION`, {
                    method: 'DELETE'
                });
            }
            showAlert('Records deleted successfully', 'success');
            fetchData();
        } catch (error: any) {
            showAlert(error.message, 'error');
        }
    };

    const employeeSummaries = useMemo(() => {
        const summaries = Object.values(
            [...payments, ...deductions].reduce((acc, curr) => {
                const empId = curr.pr_employee_id;
                if (!acc[empId]) {
                    const empInfo = employees.find(e => String(e.id) === String(empId));
                    const manualId = curr.pr_manual_employee_id || empInfo?.pr_employee_id || curr.pr_employee_id;
                    acc[empId] = {
                        empId,
                        first_name: curr.pr_first_name,
                        middle_name: curr.pr_middle_name,
                        last_name: curr.pr_last_name,
                        dept_id: curr.pr_department_id,
                        dept_name: curr.pr_department_name,
                        employee_id_str: manualId,
                        oldDate: null,
                        newDate: null,
                        oldAmount: 0,
                        oldDeduction: 0,
                        newAmount: 0,
                        newDeduction: 0,
                        messFees: 0,
                        latestDesc: '',
                        latestTime: 0,
                        originalPayments: [],
                        originalDeductions: []
                    };
                }
                const sum = acc[empId];
                const amount = Number(curr.pr_amount) || 0;
                const time = new Date(curr.pr_created_at || (curr as any).pr_date_given || 0).getTime();

                if ((curr as any).type === 'PAYMENT' || ('pr_advance_id' in curr && !('pr_deduction_id' in curr))) {
                    sum.originalPayments.push(curr);
                    if (curr.pr_advance_type === 'Old' || curr.pr_advance_type === 'Multiple Recovery') {
                        sum.oldAmount += amount;
                        if (!sum.oldDate || time > new Date(sum.oldDate).getTime())
                            sum.oldDate = (curr as any).pr_date_given;
                    } else if (
                        curr.pr_advance_type === 'Newly' ||
                        curr.pr_advance_type === 'Single Recovery' ||
                        !curr.pr_advance_type
                    ) {
                        sum.newAmount += amount;
                        if (!sum.newDate || time > new Date(sum.newDate).getTime())
                            sum.newDate = (curr as any).pr_date_given;
                    }
                    if (time > sum.latestTime && curr.pr_description) {
                        sum.latestTime = time;
                        sum.latestDesc = curr.pr_description;
                    }
                } else {
                    sum.originalDeductions.push(curr);
                    if (curr.pr_advance_type === 'Old' || curr.pr_advance_type === 'Multiple Recovery')
                        sum.oldDeduction += amount;
                    else if (
                        curr.pr_advance_type === 'Newly' ||
                        curr.pr_advance_type === 'Single Recovery' ||
                        !curr.pr_advance_type
                    )
                        sum.newDeduction += amount;
                    else if (curr.pr_advance_type === 'MessFees') sum.messFees += amount;
                }
                return acc;
            }, {} as Record<string, any>)
        )
            .filter((s: any) => {
                const matchesDept = filterDepartmentId ? String(s.dept_id) === filterDepartmentId : true;
                const searchLower = searchTerm.toLowerCase();
                const matchesSearch =
                    !searchTerm ||
                    formatEmployeeName(s.first_name, s.middle_name, s.last_name).toLowerCase().includes(searchLower) ||
                    (s.first_name || '').toLowerCase().includes(searchLower) ||
                    (s.middle_name || '').toLowerCase().includes(searchLower) ||
                    (s.last_name || '').toLowerCase().includes(searchLower) ||
                    String(s.employee_id_str).toLowerCase().includes(searchLower);

                const matchesMonth =
                    !filterMonth ||
                    s.originalPayments.some((p: any) => String(p.pr_date_given || '').slice(0, 7) === filterMonth) ||
                    s.originalDeductions.some((d: any) => String(d.pr_from_date || '').slice(0, 7) === filterMonth);

                const totalGiven = (Number(s.newAmount) || 0) + (Number(s.oldAmount) || 0);
                const totalRecovered = (Number(s.newDeduction) || 0) + (Number(s.oldDeduction) || 0);
                const pending = Math.max(0, totalGiven - totalRecovered);
                const matchesStatus =
                    filterStatus === 'ALL'
                        ? true
                        : filterStatus === 'PENDING'
                          ? pending > 0
                          : pending <= 0;

                return matchesDept && matchesSearch && matchesMonth && matchesStatus;
            })
            .sort((a: any, b: any) => b.latestTime - a.latestTime);
        return summaries;
    }, [payments, deductions, filterDepartmentId, filterMonth, filterStatus, searchTerm, employees]);

    // KPI Metrics calculation
    const metrics = useMemo(() => {
        let totalGiven = 0;
        let totalRecovered = 0;
        let totalPending = 0;
        let activeEmployeesCount = 0;

        employeeSummaries.forEach((s: any) => {
            const given = (Number(s.newAmount) || 0) + (Number(s.oldAmount) || 0);
            const recovered = (Number(s.newDeduction) || 0) + (Number(s.oldDeduction) || 0);
            const pending = Math.max(0, given - recovered);

            totalGiven += given;
            totalRecovered += recovered;
            totalPending += pending;
            if (pending > 0) activeEmployeesCount++;
        });

        return {
            totalGiven,
            totalRecovered,
            totalPending,
            activeEmployeesCount
        };
    }, [employeeSummaries]);

    if (!user) return null;

    if (!hasPermission('ADVANCE_DEDUCTION', 'view') && !hasPermission('PAYROLL', 'view')) {
        return (
            <div className="flex min-h-[500px] items-center justify-center p-8">
                <div className="bg-white text-slate-800 p-8 rounded-2xl border border-slate-200 shadow-sm max-w-md text-center">
                    <div className="w-12 h-12 bg-rose-50 text-rose-600 rounded-full flex items-center justify-center mx-auto mb-3">
                        <AlertCircle className="w-6 h-6" />
                    </div>
                    <h2 className="text-lg font-bold text-slate-900">Access Denied</h2>
                    <p className="text-sm text-slate-500 mt-1">
                        You do not have permission to view Advance & Deduction records.
                    </p>
                </div>
            </div>
        );
    }

    const filteredDeductions = deductions.filter(d => {
        const matchesDept = filterDepartmentId ? d.pr_department_id?.toString() === filterDepartmentId : true;
        const searchLower = searchTerm.toLowerCase();
        const matchesSearch =
            !searchTerm ||
            matchesEmployeeFilter(d, searchLower);
        const matchesMonth = !filterMonth || String(d.pr_from_date || '').slice(0, 7) === filterMonth;
        return matchesDept && matchesSearch && matchesMonth;
    });

    const modalEmployees = employees.filter(e => {
        if (modalDepartmentId && e.pr_department_id?.toString() !== modalDepartmentId) return false;
        if (modalSubdepartmentId && e.pr_subcategory_id?.toString() !== modalSubdepartmentId) return false;
        return true;
    });

    const groupedDeductions = Object.values(
        filteredDeductions.reduce((acc, d) => {
            const dateKey = d.pr_created_at ? new Date(d.pr_created_at).toISOString().substring(0, 16) : '';
            const key = `${d.pr_employee_id}_${d.pr_from_date.split('T')[0]}_${dateKey}`;
            if (!acc[key]) {
                acc[key] = {
                    ...d,
                    pr_old_amount: 0,
                    pr_new_amount: 0,
                    pr_mess_fees: 0,
                    original_records: [],
                    types_set: new Set()
                };
            }
            acc[key].original_records.push(d);
            acc[key].types_set.add(d.pr_advance_type);

            if (d.pr_advance_type === 'Old' || d.pr_advance_type === 'Multiple Recovery') {
                acc[key].pr_old_amount += Number(d.pr_amount) || 0;
            } else if (
                d.pr_advance_type === 'Newly' ||
                d.pr_advance_type === 'Single Recovery' ||
                !d.pr_advance_type
            ) {
                acc[key].pr_new_amount += Number(d.pr_amount) || 0;
            } else if (d.pr_advance_type === 'Mess Fees') {
                acc[key].pr_mess_fees += Number(d.pr_amount) || 0;
            }

            const hasOld = acc[key].pr_old_amount > 0;
            const hasNew = acc[key].pr_new_amount > 0;
            acc[key].pr_advance_type = hasOld && hasNew ? 'Multiple' : hasNew ? 'Single Recovery' : 'Multiple Recovery';
            return acc;
        }, {} as Record<string, any>)
    ).sort((a, b) => new Date(b.pr_from_date).getTime() - new Date(a.pr_from_date).getTime());

    const filteredSummaryData = summaryData.filter(row => {
        const matchesDept = filterDepartmentId ? row.department_id?.toString() === filterDepartmentId : true;
        const searchLower = searchTerm.toLowerCase();
        const matchesSearch =
            !searchTerm ||
            formatEmployeeName(row.first_name, row.middle_name, row.last_name).toLowerCase().includes(searchLower) ||
            row.first_name?.toLowerCase().includes(searchLower) ||
            row.middle_name?.toLowerCase().includes(searchLower) ||
            row.last_name?.toLowerCase().includes(searchLower) ||
            row.employee_manual_id?.toString().toLowerCase().includes(searchLower) ||
            row.employee_id?.toString().toLowerCase().includes(searchLower);
        return matchesDept && matchesSearch;
    });

    return (
        <div className="min-h-screen bg-slate-50/60 pb-16">
            <div className="max-w-[1720px] mx-auto px-4 sm:px-6 lg:px-8 pt-6 sm:pt-8 space-y-6">
                {/* Header Banner */}
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-2">
                    <div className="flex items-center gap-3.5">
                        <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-blue-600 to-indigo-600 text-white flex items-center justify-center shadow-md shadow-blue-500/20">
                            <HandCoins className="w-6 h-6" />
                        </div>
                        <div>
                            <div className="flex items-center gap-2.5">
                                <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
                                    Advance & Deduction
                                </h1>
                                <span className="hidden sm:inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200/60">
                                    Payroll Ledger
                                </span>
                            </div>
                            <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                                Track salary advances, recovery installments, and monthly deductions
                            </p>
                        </div>
                    </div>

                    {/* Action Buttons */}
                    {(hasPermission('ADVANCE_DEDUCTION', 'create') || hasPermission('PAYROLL', 'create')) && (
                        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
                            <button
                                type="button"
                                onClick={() => {
                                    resetForm();
                                    setShowPaymentModal(true);
                                }}
                                className="inline-flex items-center gap-2 px-4 py-2.5 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-sm font-semibold rounded-xl shadow-sm hover:shadow-md transition-all duration-150 active:scale-98"
                            >
                                <Plus className="w-4 h-4" />
                                <span>Advance Payment</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    resetForm();
                                    setShowDeductionModal(true);
                                }}
                                className="inline-flex items-center gap-2 px-4 py-2.5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white text-sm font-semibold rounded-xl shadow-sm hover:shadow-md transition-all duration-150 active:scale-98"
                            >
                                <Receipt className="w-4 h-4" />
                                <span>Record Deduction</span>
                            </button>
                        </div>
                    )}
                </div>

                {/* KPI Metrics Cards */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    {/* Card 1: Total Advance Given */}
                    <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs hover:shadow-sm transition-all">
                        <div className="flex items-center justify-between">
                            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                                Total Advance Given
                            </span>
                            <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
                                <HandCoins className="w-5 h-5" />
                            </div>
                        </div>
                        <div className="mt-3">
                            <div className="text-2xl font-black text-slate-900 tabular-nums">
                                {formatCurrency(metrics.totalGiven)}
                            </div>
                            <div className="flex items-center gap-1.5 text-xs text-slate-400 mt-1">
                                <TrendingUp className="w-3.5 h-3.5 text-blue-500" />
                                <span>Total advances disbursed</span>
                            </div>
                        </div>
                    </div>

                    {/* Card 2: Total Recovered */}
                    <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs hover:shadow-sm transition-all">
                        <div className="flex items-center justify-between">
                            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                                Total Recovered
                            </span>
                            <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                                <CheckCircle2 className="w-5 h-5" />
                            </div>
                        </div>
                        <div className="mt-3">
                            <div className="text-2xl font-black text-slate-900 tabular-nums">
                                {formatCurrency(metrics.totalRecovered)}
                            </div>
                            <div className="flex items-center gap-1.5 text-xs text-slate-400 mt-1">
                                <TrendingDown className="w-3.5 h-3.5 text-emerald-500" />
                                <span>Recovered via salary deductions</span>
                            </div>
                        </div>
                    </div>

                    {/* Card 3: Outstanding Pending */}
                    <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs hover:shadow-sm transition-all">
                        <div className="flex items-center justify-between">
                            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                                Outstanding Balance
                            </span>
                            <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
                                <Clock className="w-5 h-5" />
                            </div>
                        </div>
                        <div className="mt-3">
                            <div className="text-2xl font-black text-amber-600 tabular-nums">
                                {formatCurrency(metrics.totalPending)}
                            </div>
                            <div className="flex items-center gap-1.5 text-xs text-slate-400 mt-1">
                                <AlertCircle className="w-3.5 h-3.5 text-amber-500" />
                                <span>Pending future deductions</span>
                            </div>
                        </div>
                    </div>

                    {/* Card 4: Active Borrowers */}
                    <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs hover:shadow-sm transition-all">
                        <div className="flex items-center justify-between">
                            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                                Active Employees
                            </span>
                            <div className="w-9 h-9 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center">
                                <Users className="w-5 h-5" />
                            </div>
                        </div>
                        <div className="mt-3">
                            <div className="text-2xl font-black text-slate-900 tabular-nums">
                                {metrics.activeEmployeesCount}{' '}
                                <span className="text-sm font-semibold text-slate-400">
                                    / {employeeSummaries.length}
                                </span>
                            </div>
                            <div className="flex items-center gap-1.5 text-xs text-slate-400 mt-1">
                                <Briefcase className="w-3.5 h-3.5 text-purple-500" />
                                <span>Employees with pending balance</span>
                            </div>
                        </div>
                    </div>
                </div>

                {/* Filter & Tab Switcher Bar */}
                <div className="bg-white rounded-2xl p-3 sm:p-4 border border-slate-200/80 shadow-xs flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4">
                    {/* Segmented Pill Tabs */}
                    <div className="flex items-center p-1 bg-slate-100 rounded-xl gap-1 overflow-x-auto">
                        <button
                            type="button"
                            onClick={() => setActiveTab('PAYMENT')}
                            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-bold transition-all whitespace-nowrap ${
                                activeTab === 'PAYMENT'
                                    ? 'bg-white text-blue-700 shadow-sm border border-slate-200/60'
                                    : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
                            }`}
                        >
                            <HandCoins className="w-4 h-4" />
                            <span>Advance Payments</span>
                            <span className="ml-1 px-1.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600">
                                {employeeSummaries.length}
                            </span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setActiveTab('DEDUCTION')}
                            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-bold transition-all whitespace-nowrap ${
                                activeTab === 'DEDUCTION'
                                    ? 'bg-white text-blue-700 shadow-sm border border-slate-200/60'
                                    : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
                            }`}
                        >
                            <Receipt className="w-4 h-4" />
                            <span>Deductions</span>
                            <span className="ml-1 px-1.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600">
                                {groupedDeductions.length}
                            </span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setActiveTab('SALARY_SUMMARY')}
                            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-bold transition-all whitespace-nowrap ${
                                activeTab === 'SALARY_SUMMARY'
                                    ? 'bg-white text-blue-700 shadow-sm border border-slate-200/60'
                                    : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
                            }`}
                        >
                            <FileSpreadsheet className="w-4 h-4" />
                            <span>Salary & Deduction Summary</span>
                        </button>
                    </div>

                    {/* Search & Department Filters */}
                    <div className="flex flex-wrap items-center gap-3">
                        {/* Search Input */}
                        <div className="relative flex-1 sm:w-64">
                            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                                type="text"
                                placeholder="Search employee..."
                                value={searchTerm}
                                onChange={e => setSearchTerm(e.target.value)}
                                className="w-full pl-9 pr-8 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 outline-none transition-all placeholder-slate-400"
                            />
                            {searchTerm && (
                                <button
                                    type="button"
                                    onClick={() => setSearchTerm('')}
                                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                                >
                                    <X className="w-3.5 h-3.5" />
                                </button>
                            )}
                        </div>

                        {/* Department Filter */}
                        <div className="relative">
                            <select
                                value={filterDepartmentId}
                                onChange={e => setFilterDepartmentId(e.target.value)}
                                className="appearance-none pl-8 pr-9 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 outline-none transition-all text-slate-700 font-medium cursor-pointer"
                            >
                                <option value="">All Departments</option>
                                {departments.map(dept => (
                                    <option key={dept.pr_department_id} value={dept.pr_department_id}>
                                        {dept.pr_department_name}
                                    </option>
                                ))}
                            </select>
                            <Building2 className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <ChevronDown className="w-4 h-4 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        </div>

                        {/* Month Filter */}
                        {activeTab !== 'SALARY_SUMMARY' && (
                            <div className="relative flex items-center">
                                <Calendar className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                                <input
                                    type="month"
                                    value={filterMonth}
                                    onChange={e => setFilterMonth(e.target.value)}
                                    title="Filter by Month (leave empty for All Months)"
                                    className="pl-8 pr-7 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 outline-none transition-all text-slate-700 font-medium cursor-pointer"
                                />
                                {filterMonth && (
                                    <button
                                        type="button"
                                        onClick={() => setFilterMonth('')}
                                        title="Clear month filter (Show All Months)"
                                        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                                    >
                                        <X className="w-3.5 h-3.5" />
                                    </button>
                                )}
                            </div>
                        )}

                        {/* Status Filter */}
                        {activeTab === 'PAYMENT' && (
                            <div className="relative">
                                <select
                                    value={filterStatus}
                                    onChange={e => setFilterStatus(e.target.value as 'ALL' | 'PENDING' | 'SETTLED')}
                                    className="appearance-none pl-8 pr-9 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 outline-none transition-all text-slate-700 font-medium cursor-pointer"
                                >
                                    <option value="ALL">All Status</option>
                                    <option value="PENDING">Pending Only</option>
                                    <option value="SETTLED">Settled</option>
                                </select>
                                <Filter className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                                <ChevronDown className="w-4 h-4 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            </div>
                        )}
                    </div>
                </div>

                {/* Main Content Area */}
                {activeTab !== 'SALARY_SUMMARY' && (
                    <div className="bg-white rounded-2xl shadow-xs border border-slate-200/80 overflow-hidden">
                        <div className="overflow-x-auto">
                            <table className="w-full text-left border-collapse">
                                <thead>
                                    <tr className="bg-slate-50/80 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                                        {activeTab === 'PAYMENT' ? (
                                            <>
                                                <th className="px-5 py-3.5 w-[25%]">Employee Details</th>
                                                <th className="px-4 py-3.5 w-[21%]">Advance Amount Given</th>
                                                <th className="px-4 py-3.5 w-[21%]">Advance Amount Recovery</th>
                                                <th className="px-4 py-3.5 w-[21%]">Advance Amount Pending</th>
                                                <th className="px-5 py-3.5 w-[12%] text-right">Actions</th>
                                            </>
                                        ) : (
                                            <>
                                                <th className="px-4 py-3.5">Employee</th>
                                                <th className="px-3 py-3.5">Date</th>
                                                <th className="px-3 py-3.5 text-right">Single Advance</th>
                                                <th className="px-3 py-3.5 text-right">Single Ded.</th>
                                                <th className="px-3 py-3.5 text-right">Multiple Advance</th>
                                                <th className="px-3 py-3.5 text-right">Multiple Ded.</th>
                                                <th className="px-3 py-3.5 text-right">Multiple Pending</th>
                                                <th className="px-3 py-3.5 text-right">Mess Fees</th>
                                                <th className="px-4 py-3.5">Description</th>
                                                <th className="px-4 py-3.5 text-right">Actions</th>
                                            </>
                                        )}
                                    </tr>
                                </thead>
                                <tbody className="text-sm divide-y divide-slate-100">
                                    {loading ? (
                                        <tr>
                                            <td
                                                colSpan={activeTab === 'DEDUCTION' ? 10 : 5}
                                                className="px-6 py-16 text-center text-slate-400"
                                            >
                                                <div className="flex flex-col items-center justify-center">
                                                    <div className="w-8 h-8 border-3 border-blue-600 border-t-transparent rounded-full animate-spin mb-3"></div>
                                                    <span className="text-sm font-medium text-slate-600">
                                                        Loading records...
                                                    </span>
                                                </div>
                                            </td>
                                        </tr>
                                    ) : activeTab === 'PAYMENT' ? (
                                        employeeSummaries.length === 0 ? (
                                            <tr>
                                                <td colSpan={5} className="px-6 py-16 text-center">
                                                    <div className="flex flex-col items-center justify-center max-w-sm mx-auto">
                                                        <div className="w-14 h-14 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mb-3">
                                                            <HandCoins className="w-7 h-7" />
                                                        </div>
                                                        <h3 className="text-base font-bold text-slate-800">
                                                            No advance payments found
                                                        </h3>
                                                        <p className="text-xs text-slate-400 mt-1 mb-4">
                                                            {searchTerm || filterDepartmentId
                                                                ? 'No records match your search criteria. Try resetting filters.'
                                                                : 'Get started by issuing an advance payment to an employee.'}
                                                        </p>
                                                        <button
                                                            onClick={() => {
                                                                resetForm();
                                                                setShowPaymentModal(true);
                                                            }}
                                                            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl shadow-xs transition-colors"
                                                        >
                                                            <Plus className="w-3.5 h-3.5" />
                                                            Record Advance
                                                        </button>
                                                    </div>
                                                </td>
                                            </tr>
                                        ) : (
                                            employeeSummaries.map((s: any) => {
                                                const oldPend = Math.max(0, s.oldAmount - s.oldDeduction);
                                                const newPend = Math.max(0, s.newAmount - s.newDeduction);
                                                const totalPend = oldPend + newPend;
                                                const expandKey = `emp_${s.empId}`;
                                                const isExpanded = expandedRows.includes(expandKey);

                                                return (
                                                    <React.Fragment key={s.empId}>
                                                        <tr
                                                            onClick={() => toggleRow(expandKey)}
                                                            className={`cursor-pointer transition-colors ${
                                                                isExpanded
                                                                    ? 'bg-blue-50/40 hover:bg-blue-50/60'
                                                                    : 'hover:bg-slate-50/80'
                                                            }`}
                                                        >
                                                            {/* Employee Details Column */}
                                                            <td className="px-5 py-3.5 align-top">
                                                                <div className="flex items-start gap-3">
                                                                    <button
                                                                        type="button"
                                                                        aria-label="Toggle details"
                                                                        className={`mt-0.5 p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-transform duration-200 ${
                                                                            isExpanded ? 'rotate-90 text-blue-600' : ''
                                                                        }`}
                                                                    >
                                                                        <ChevronRight className="w-4 h-4" />
                                                                    </button>
                                                                    <div>
                                                                        <div className="font-bold text-slate-900 flex items-center gap-2">
                                                                            <span>
                                                                                {formatEmployeeName(s.first_name, s.middle_name, s.last_name)}
                                                                            </span>
                                                                            <span className="text-[11px] px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 font-mono font-medium">
                                                                                #{s.employee_id_str}
                                                                            </span>
                                                                        </div>
                                                                        <div className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-2">
                                                                            <span className="inline-flex items-center gap-1 font-medium text-slate-600">
                                                                                <Building2 className="w-3 h-3 text-slate-400" />
                                                                                {s.dept_name || '-'}
                                                                            </span>
                                                                        </div>
                                                                    </div>
                                                                </div>
                                                            </td>

                                                            {/* Advance Amount Given */}
                                                            <td className="px-4 py-3.5 align-top">
                                                                <div className="space-y-1.5">
                                                                    <div className="flex items-center justify-between text-xs px-2.5 py-1 rounded-lg bg-slate-50 border border-slate-200/60">
                                                                        <span className="text-slate-500 font-medium">
                                                                            Single:
                                                                        </span>
                                                                        <span className="font-bold text-slate-800 tabular-nums">
                                                                            {s.newAmount > 0
                                                                                ? formatCurrency(s.newAmount)
                                                                                : '-'}
                                                                        </span>
                                                                    </div>
                                                                    <div className="flex items-center justify-between text-xs px-2.5 py-1 rounded-lg bg-slate-50 border border-slate-200/60">
                                                                        <span className="text-slate-500 font-medium">
                                                                            Multiple:
                                                                        </span>
                                                                        <span className="font-bold text-slate-800 tabular-nums">
                                                                            {s.oldAmount > 0
                                                                                ? formatCurrency(s.oldAmount)
                                                                                : '-'}
                                                                        </span>
                                                                    </div>
                                                                </div>
                                                            </td>

                                                            {/* Advance Amount Recovery */}
                                                            <td className="px-4 py-3.5 align-top">
                                                                <div className="space-y-1.5">
                                                                    <div className="flex items-center justify-between text-xs px-2.5 py-1 rounded-lg bg-emerald-50/60 border border-emerald-100">
                                                                        <span className="text-emerald-700 font-medium">
                                                                            Single:
                                                                        </span>
                                                                        <span className="font-bold text-emerald-800 tabular-nums">
                                                                            {s.newDeduction > 0
                                                                                ? formatCurrency(s.newDeduction)
                                                                                : '-'}
                                                                        </span>
                                                                    </div>
                                                                    <div className="flex items-center justify-between text-xs px-2.5 py-1 rounded-lg bg-emerald-50/60 border border-emerald-100">
                                                                        <span className="text-emerald-700 font-medium">
                                                                            Multiple:
                                                                        </span>
                                                                        <span className="font-bold text-emerald-800 tabular-nums">
                                                                            {s.oldDeduction > 0
                                                                                ? formatCurrency(s.oldDeduction)
                                                                                : '-'}
                                                                        </span>
                                                                    </div>
                                                                </div>
                                                            </td>

                                                            {/* Advance Amount Pending */}
                                                            <td className="px-4 py-3.5 align-top">
                                                                <div className="space-y-1.5">
                                                                    <div
                                                                        className={`flex items-center justify-between text-xs px-2.5 py-1 rounded-lg border ${
                                                                            newPend > 0
                                                                                ? 'bg-amber-50/70 border-amber-200/80 text-amber-900'
                                                                                : 'bg-slate-50 border-slate-200/60 text-slate-500'
                                                                        }`}
                                                                    >
                                                                        <span className="font-medium">Single:</span>
                                                                        <span className="font-bold tabular-nums">
                                                                            {newPend > 0
                                                                                ? formatCurrency(newPend)
                                                                                : '-'}
                                                                        </span>
                                                                    </div>
                                                                    <div
                                                                        className={`flex items-center justify-between text-xs px-2.5 py-1 rounded-lg border ${
                                                                            oldPend > 0
                                                                                ? 'bg-amber-50/70 border-amber-200/80 text-amber-900'
                                                                                : 'bg-slate-50 border-slate-200/60 text-slate-500'
                                                                        }`}
                                                                    >
                                                                        <span className="font-medium">Multiple:</span>
                                                                        <span className="font-bold tabular-nums">
                                                                            {oldPend > 0
                                                                                ? formatCurrency(oldPend)
                                                                                : '-'}
                                                                        </span>
                                                                    </div>
                                                                </div>
                                                            </td>

                                                            {/* Actions */}
                                                            <td className="px-5 py-3.5 align-top text-right whitespace-nowrap">
                                                                <div className="flex items-center justify-end gap-2">
                                                                    {s.originalPayments &&
                                                                        s.originalPayments.length === 1 && (() => {
                                                                            const singlePayment = s.originalPayments[0];
                                                                            const isLocked = isPaymentLocked(singlePayment, deductions);
                                                                            return (
                                                                                <>
                                                                                    {(hasPermission('ADVANCE_DEDUCTION', 'edit') || hasPermission('PAYROLL', 'edit')) && (
                                                                                        <button
                                                                                            type="button"
                                                                                            disabled={isLocked}
                                                                                            onClick={e => {
                                                                                                e.stopPropagation();
                                                                                                if (!isLocked) handleEditPayment(singlePayment);
                                                                                            }}
                                                                                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold border rounded-xl transition-all shadow-2xs group ${
                                                                                                isLocked
                                                                                                    ? 'text-slate-400 bg-slate-100 border-slate-200 cursor-not-allowed'
                                                                                                    : 'text-blue-700 bg-blue-50 hover:bg-blue-600 hover:text-white border-blue-200/80 cursor-pointer'
                                                                                            }`}
                                                                                            title={isLocked ? 'Cannot edit: Recovery already started' : 'Edit Payment'}
                                                                                        >
                                                                                            {isLocked ? (
                                                                                                <Lock className="w-3.5 h-3.5 text-slate-400" />
                                                                                            ) : (
                                                                                                <Edit2 className="w-3.5 h-3.5 text-blue-600 group-hover:text-white transition-colors" />
                                                                                            )}
                                                                                            <span>{isLocked ? 'Locked' : 'Edit'}</span>
                                                                                        </button>
                                                                                    )}
                                                                                    {(hasPermission('ADVANCE_DEDUCTION', 'delete') || hasPermission('PAYROLL', 'delete')) && (
                                                                                        <button
                                                                                            type="button"
                                                                                            disabled={isLocked}
                                                                                            onClick={e => {
                                                                                                e.stopPropagation();
                                                                                                if (!isLocked) handleDelete(singlePayment.pr_advance_id, 'PAYMENT');
                                                                                            }}
                                                                                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold border rounded-xl transition-all shadow-2xs group ${
                                                                                                isLocked
                                                                                                    ? 'text-slate-400 bg-slate-100 border-slate-200 cursor-not-allowed'
                                                                                                    : 'text-rose-700 bg-rose-50 hover:bg-rose-600 hover:text-white border-rose-200/80 cursor-pointer'
                                                                                            }`}
                                                                                            title={isLocked ? 'Cannot delete: Recovery already started' : 'Delete Payment'}
                                                                                        >
                                                                                            {isLocked ? (
                                                                                                <Lock className="w-3.5 h-3.5 text-slate-400" />
                                                                                            ) : (
                                                                                                <Trash2 className="w-3.5 h-3.5 text-rose-600 group-hover:text-white transition-colors" />
                                                                                            )}
                                                                                            <span>Delete</span>
                                                                                        </button>
                                                                                    )}
                                                                                </>
                                                                            );
                                                                        })()}
                                                                    {s.originalPayments &&
                                                                        s.originalPayments.length > 1 && (
                                                                            <button
                                                                                type="button"
                                                                                onClick={e => {
                                                                                    e.stopPropagation();
                                                                                    setSelectedEmployeePayments(
                                                                                        s.originalPayments
                                                                                    );
                                                                                }}
                                                                                className="px-3 py-1.5 text-xs font-bold bg-indigo-50 hover:bg-indigo-600 hover:text-white text-indigo-700 rounded-xl border border-indigo-200/80 transition-all shadow-2xs cursor-pointer"
                                                                            >
                                                                                Manage ({s.originalPayments.length})
                                                                            </button>
                                                                        )}
                                                                </div>
                                                            </td>
                                                        </tr>

                                                        {/* Expanded Drawer */}
                                                        {isExpanded && (
                                                            <tr className="bg-slate-50/70 border-b border-slate-200">
                                                                <td colSpan={5} className="p-4 sm:p-6">
                                                                    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-5">
                                                                        {/* Employee Sub Details */}
                                                                        {(() => {
                                                                            const emp = employees.find(
                                                                                e => String(e.id) === String(s.empId)
                                                                            );
                                                                            const subdeptName = subdepartments.find(
                                                                                sub =>
                                                                                    sub.pr_subcategory_id ===
                                                                                    emp?.pr_subcategory_id
                                                                            )?.pr_subcategory_name;

                                                                            return (
                                                                                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pb-4 border-b border-slate-100 text-xs">
                                                                                    <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
                                                                                        <span className="text-slate-400 block font-medium">
                                                                                            Sub-Department
                                                                                        </span>
                                                                                        <span className="font-bold text-slate-800 mt-0.5 block">
                                                                                            {subdeptName || '-'}
                                                                                        </span>
                                                                                    </div>
                                                                                    <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
                                                                                        <span className="text-slate-400 block font-medium">
                                                                                            Designation
                                                                                        </span>
                                                                                        <span className="font-bold text-slate-800 mt-0.5 block">
                                                                                            {(emp as any)
                                                                                                ?.pr_designation || '-'}
                                                                                        </span>
                                                                                    </div>
                                                                                    <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
                                                                                        <span className="text-slate-400 block font-medium">
                                                                                            Monthly Salary
                                                                                        </span>
                                                                                        <span className="font-bold text-slate-800 mt-0.5 block">
                                                                                            {emp?.pr_ctc_monthly
                                                                                                ? formatCurrency(
                                                                                                      emp.pr_ctc_monthly
                                                                                                  )
                                                                                                : '-'}
                                                                                        </span>
                                                                                    </div>
                                                                                    <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
                                                                                        <span className="text-slate-400 block font-medium">
                                                                                            Date of Joining
                                                                                        </span>
                                                                                        <span className="font-bold text-slate-800 mt-0.5 block">
                                                                                            {(emp as any)
                                                                                                ?.pr_date_of_joining
                                                                                                ? formatDate(
                                                                                                      (emp as any)
                                                                                                          .pr_date_of_joining
                                                                                                  )
                                                                                                : '-'}
                                                                                        </span>
                                                                                    </div>
                                                                                </div>
                                                                            );
                                                                        })()}

                                                                        {/* Ledger History Breakdown */}
                                                                        {(() => {
                                                                            const allRecords = [
                                                                                ...(s.originalPayments || []).map(
                                                                                    (p: any) => ({
                                                                                        ...p,
                                                                                        isPayment: true
                                                                                    })
                                                                                ),
                                                                                ...(s.originalDeductions || []).map(
                                                                                    (d: any) => ({
                                                                                        ...d,
                                                                                        isPayment: false
                                                                                    })
                                                                                )
                                                                            ].sort(
                                                                                (a: any, b: any) =>
                                                                                    new Date(
                                                                                        a.pr_date_given ||
                                                                                            a.pr_from_date ||
                                                                                            a.pr_created_at
                                                                                    ).getTime() -
                                                                                    new Date(
                                                                                        b.pr_date_given ||
                                                                                            b.pr_from_date ||
                                                                                            b.pr_created_at
                                                                                    ).getTime()
                                                                            );

                                                                            const multipleRecords = allRecords.filter(
                                                                                r =>
                                                                                    r.pr_advance_type === 'Old' ||
                                                                                    r.pr_advance_type ===
                                                                                        'Multiple Recovery'
                                                                            );
                                                                            const singleRecords = allRecords.filter(
                                                                                r =>
                                                                                    r.pr_advance_type === 'Newly' ||
                                                                                    r.pr_advance_type ===
                                                                                        'Single Recovery' ||
                                                                                    !r.pr_advance_type
                                                                            );

                                                                            const renderRows = (records: any[]) => {
                                                                                let balance = 0;
                                                                                if (records.length === 0) {
                                                                                    return (
                                                                                        <tr>
                                                                                            <td
                                                                                                colSpan={5}
                                                                                                className="px-3 py-6 text-center text-xs text-slate-400 italic"
                                                                                            >
                                                                                                No transactions found.
                                                                                            </td>
                                                                                        </tr>
                                                                                    );
                                                                                }
                                                                                return records.map((r, idx) => {
                                                                                    const amount =
                                                                                        Number(r.pr_amount) || 0;
                                                                                    if (r.isPayment) balance += amount;
                                                                                    else balance -= amount;

                                                                                    return (
                                                                                        <tr
                                                                                            key={idx}
                                                                                            className="border-b border-slate-100 last:border-0 hover:bg-slate-50/60 text-xs"
                                                                                        >
                                                                                            <td className="px-3 py-2.5 whitespace-nowrap text-slate-600 font-medium">
                                                                                                {formatDate(
                                                                                                    r.pr_date_given ||
                                                                                                        r.pr_from_date ||
                                                                                                        r.pr_created_at
                                                                                                )}
                                                                                            </td>
                                                                                            <td className="px-3 py-2.5 text-slate-700">
                                                                                                {r.pr_description ||
                                                                                                    (r.isPayment
                                                                                                        ? 'Advance Given'
                                                                                                        : 'Recovery')}
                                                                                            </td>
                                                                                            <td className="px-3 py-2.5 text-right font-medium text-emerald-700 tabular-nums">
                                                                                                {!r.isPayment
                                                                                                    ? formatCurrency(
                                                                                                          amount
                                                                                                      )
                                                                                                    : '-'}
                                                                                            </td>
                                                                                            <td className="px-3 py-2.5 text-right font-medium text-blue-700 tabular-nums">
                                                                                                {r.isPayment
                                                                                                    ? formatCurrency(
                                                                                                          amount
                                                                                                      )
                                                                                                    : '-'}
                                                                                            </td>
                                                                                            <td className="px-3 py-2.5 text-right font-bold text-slate-900 tabular-nums">
                                                                                                {formatCurrency(
                                                                                                    balance
                                                                                                )}
                                                                                            </td>
                                                                                        </tr>
                                                                                    );
                                                                                });
                                                                            };

                                                                            return (
                                                                                <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
                                                                                    {/* Multiple Recovery History */}
                                                                                    <div>
                                                                                        <div className="flex items-center justify-between mb-2.5">
                                                                                            <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-2">
                                                                                                <span className="w-2 h-2 rounded-full bg-purple-500"></span>
                                                                                                Multiple Recovery History
                                                                                            </h4>
                                                                                        </div>
                                                                                        <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
                                                                                            <table className="w-full text-left">
                                                                                                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase">
                                                                                                    <tr>
                                                                                                        <th className="px-3 py-2">
                                                                                                            Date
                                                                                                        </th>
                                                                                                        <th className="px-3 py-2">
                                                                                                            Description
                                                                                                        </th>
                                                                                                        <th className="px-3 py-2 text-right">
                                                                                                            Deduction
                                                                                                        </th>
                                                                                                        <th className="px-3 py-2 text-right">
                                                                                                            Advance
                                                                                                        </th>
                                                                                                        <th className="px-3 py-2 text-right">
                                                                                                            Balance
                                                                                                        </th>
                                                                                                    </tr>
                                                                                                </thead>
                                                                                                <tbody>
                                                                                                    {renderRows(
                                                                                                        multipleRecords
                                                                                                    )}
                                                                                                </tbody>
                                                                                            </table>
                                                                                        </div>
                                                                                    </div>

                                                                                    {/* Single Recovery History */}
                                                                                    <div>
                                                                                        <div className="flex items-center justify-between mb-2.5">
                                                                                            <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-2">
                                                                                                <span className="w-2 h-2 rounded-full bg-blue-500"></span>
                                                                                                Single Recovery History
                                                                                            </h4>
                                                                                        </div>
                                                                                        <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
                                                                                            <table className="w-full text-left">
                                                                                                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase">
                                                                                                    <tr>
                                                                                                        <th className="px-3 py-2">
                                                                                                            Date
                                                                                                        </th>
                                                                                                        <th className="px-3 py-2">
                                                                                                            Description
                                                                                                        </th>
                                                                                                        <th className="px-3 py-2 text-right">
                                                                                                            Deduction
                                                                                                        </th>
                                                                                                        <th className="px-3 py-2 text-right">
                                                                                                            Advance
                                                                                                        </th>
                                                                                                        <th className="px-3 py-2 text-right">
                                                                                                            Balance
                                                                                                        </th>
                                                                                                    </tr>
                                                                                                </thead>
                                                                                                <tbody>
                                                                                                    {renderRows(
                                                                                                        singleRecords
                                                                                                    )}
                                                                                                </tbody>
                                                                                            </table>
                                                                                        </div>
                                                                                    </div>
                                                                                </div>
                                                                            );
                                                                        })()}
                                                                    </div>
                                                                </td>
                                                            </tr>
                                                        )}
                                                    </React.Fragment>
                                                );
                                            })
                                        )
                                    ) : groupedDeductions.length === 0 ? (
                                        <tr>
                                            <td colSpan={10} className="px-6 py-16 text-center">
                                                <div className="flex flex-col items-center justify-center max-w-sm mx-auto">
                                                    <div className="w-14 h-14 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mb-3">
                                                        <Receipt className="w-7 h-7" />
                                                    </div>
                                                    <h3 className="text-base font-bold text-slate-800">
                                                        No deductions found
                                                    </h3>
                                                    <p className="text-xs text-slate-400 mt-1 mb-4">
                                                        {searchTerm || filterDepartmentId
                                                            ? 'No records match your search criteria. Try resetting filters.'
                                                            : 'Record an advance deduction or mess fee for your staff.'}
                                                    </p>
                                                </div>
                                            </td>
                                        </tr>
                                    ) : (
                                        groupedDeductions.map(d => {
                                            const newAdvanceBefore = calculatePendingBeforeByType(
                                                d.pr_employee_id,
                                                'Single Recovery',
                                                d.pr_created_at
                                            );
                                            const oldAdvanceBefore = calculatePendingBeforeByType(
                                                d.pr_employee_id,
                                                'Multiple Recovery',
                                                d.pr_created_at
                                            );

                                            const oldDed = d.pr_old_amount || 0;
                                            const oldPending = Math.max(0, oldAdvanceBefore - oldDed);

                                            return (
                                                <tr
                                                    key={`${d.pr_employee_id}_${d.pr_from_date}_${d.pr_created_at}`}
                                                    className="hover:bg-slate-50/70 transition-colors"
                                                >
                                                    <td className="px-4 py-3.5 align-top whitespace-nowrap">
                                                        <div className="font-bold text-slate-900">
                                                            {getEmployeeDisplayName(d)}
                                                        </div>
                                                        <div className="text-xs text-slate-500 mt-0.5 flex items-center gap-1.5">
                                                            <span className="font-mono">
                                                                #{d.pr_manual_employee_id ||
                                                                    employees.find(
                                                                        e => String(e.id) === String(d.pr_employee_id)
                                                                    )?.pr_employee_id ||
                                                                    d.pr_employee_id}
                                                            </span>
                                                            {d.pr_department_name && (
                                                                <span className="px-1.5 py-0.2 bg-slate-100 text-slate-600 rounded text-[11px] font-medium">
                                                                    {d.pr_department_name}
                                                                </span>
                                                            )}
                                                        </div>
                                                    </td>
                                                    <td className="px-3 py-3.5 align-top whitespace-nowrap text-slate-600 font-medium">
                                                        {formatDate(d.pr_from_date)}
                                                    </td>
                                                    <td className="px-3 py-3.5 align-top font-semibold text-slate-600 text-right tabular-nums">
                                                        {newAdvanceBefore > 0
                                                            ? formatCurrency(newAdvanceBefore)
                                                            : '-'}
                                                    </td>
                                                    <td className="px-3 py-3.5 align-top font-bold text-slate-900 text-right tabular-nums">
                                                        {d.pr_new_amount > 0 ? formatCurrency(d.pr_new_amount) : '-'}
                                                    </td>
                                                    <td className="px-3 py-3.5 align-top font-semibold text-slate-600 text-right tabular-nums">
                                                        {oldAdvanceBefore > 0
                                                            ? formatCurrency(oldAdvanceBefore)
                                                            : '-'}
                                                    </td>
                                                    <td className="px-3 py-3.5 align-top font-bold text-slate-900 text-right tabular-nums">
                                                        {oldDed > 0 ? formatCurrency(oldDed) : '-'}
                                                    </td>
                                                    <td className="px-3 py-3.5 align-top font-bold text-amber-600 text-right tabular-nums">
                                                        {oldPending > 0 ? formatCurrency(oldPending) : '₹0.00'}
                                                    </td>
                                                    <td className="px-3 py-3.5 align-top font-bold text-slate-900 text-right tabular-nums">
                                                        {d.pr_mess_fees > 0 ? formatCurrency(d.pr_mess_fees) : '-'}
                                                    </td>
                                                    <td className="px-4 py-3.5 align-top text-slate-600 max-w-xs truncate">
                                                        {d.pr_description || '-'}
                                                    </td>
                                                    <td className="px-4 py-3.5 align-top text-right whitespace-nowrap">
                                                        <div className="flex items-center justify-end gap-2">
                                                            {(hasPermission('ADVANCE_DEDUCTION', 'edit') || hasPermission('PAYROLL', 'edit')) && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => handleEditGroupedDeduction(d)}
                                                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-600 hover:text-white border border-blue-200/80 rounded-xl transition-all shadow-2xs group cursor-pointer"
                                                                    title="Edit Deduction"
                                                                >
                                                                    <Edit2 className="w-3.5 h-3.5 text-blue-600 group-hover:text-white transition-colors" />
                                                                    <span>Edit</span>
                                                                </button>
                                                            )}
                                                            {(hasPermission('ADVANCE_DEDUCTION', 'delete') || hasPermission('PAYROLL', 'delete')) && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => handleDeleteGroup(d)}
                                                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-rose-700 bg-rose-50 hover:bg-rose-600 hover:text-white border border-rose-200/80 rounded-xl transition-all shadow-2xs group cursor-pointer"
                                                                    title="Delete Group"
                                                                >
                                                                    <Trash2 className="w-3.5 h-3.5 text-rose-600 group-hover:text-white transition-colors" />
                                                                    <span>Delete</span>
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
                    </div>
                )}

                {/* Salary & Total Deduction Summary Tab */}
                {activeTab === 'SALARY_SUMMARY' && (
                    <div className="bg-white rounded-2xl shadow-xs border border-slate-200/80 overflow-hidden">
                        <div className="p-4 sm:p-5 border-b border-slate-200/80 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 bg-slate-50/50">
                            <div>
                                <h3 className="font-bold text-slate-900 text-base">
                                    Monthly Salary & Deduction Summary
                                </h3>
                                <p className="text-xs text-slate-500 mt-0.5">
                                    Comprehensive breakdown of salary earned, attendance, and net deductions
                                </p>
                            </div>
                            <div className="flex items-center gap-2">
                                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                                    Select Month:
                                </span>
                                <input
                                    type="month"
                                    min="1900-01"
                                    max="9999-12"
                                    value={summaryMonth}
                                    onChange={e => {
                                        let val = e.target.value;
                                        const parts = val.split('-');
                                        if (parts[0] && parts[0].length > 4) {
                                            parts[0] = parts[0].slice(0, 4);
                                            val = parts.join('-');
                                        }
                                        setSummaryMonth(val);
                                    }}
                                    className="px-3 py-2 bg-white border border-slate-300 rounded-xl focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 text-xs sm:text-sm font-semibold text-slate-700 shadow-xs outline-none cursor-pointer"
                                />
                            </div>
                        </div>

                        {summaryLoading ? (
                            <div className="p-16 text-center text-slate-500">
                                <div className="animate-spin rounded-full h-9 w-9 border-3 border-blue-600 border-t-transparent mx-auto mb-3"></div>
                                <span className="text-sm font-semibold text-slate-700">
                                    Calculating payroll and deductions...
                                </span>
                            </div>
                        ) : summaryData.length === 0 ? (
                            <div className="p-16 text-center">
                                <div className="w-14 h-14 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto mb-3">
                                    <FileSpreadsheet className="w-7 h-7" />
                                </div>
                                <h3 className="text-base font-bold text-slate-800">No data found for this month</h3>
                                <p className="text-xs text-slate-400 mt-1 max-w-sm mx-auto">
                                    Make sure employees have active salary structures configured for the chosen period.
                                </p>
                            </div>
                        ) : filteredSummaryData.length === 0 ? (
                            <div className="p-16 text-center text-slate-400 text-sm">
                                No matching employees found for the applied search criteria.
                            </div>
                        ) : (
                            <div className="overflow-x-auto">
                                <table className="w-full text-sm text-left border-collapse">
                                    <thead className="bg-slate-50/80 border-b border-slate-200 text-slate-500 text-[11px] uppercase font-bold tracking-wider">
                                        <tr>
                                            <th className="px-4 py-3.5">Employee</th>
                                            <th className="px-4 py-3.5 text-right">Base Salary</th>
                                            <th className="px-4 py-3.5 text-right">Earned Salary</th>
                                            <th className="px-3 py-3.5 text-center">Present</th>
                                            <th className="px-3 py-3.5 text-center">Absent</th>
                                            <th className="px-3 py-3.5 text-center">CL (Paid)</th>
                                            <th className="px-4 py-3.5 text-right">Total Deduction</th>
                                            <th className="px-4 py-3.5 text-right">Pending Advance</th>
                                            <th className="px-4 py-3.5 text-right text-slate-900 font-extrabold">
                                                Net Salary
                                            </th>
                                        </tr>
                                    </thead>
                                    <tbody className="text-sm bg-white divide-y divide-slate-100">
                                        {filteredSummaryData.map((row: any, idx: number) => (
                                            <tr key={idx} className="hover:bg-slate-50/70 transition-colors">
                                                <td className="px-4 py-3.5 font-bold text-slate-900">
                                                    {formatEmployeeName(row.first_name, row.middle_name, row.last_name)}
                                                    <span className="block text-xs font-normal text-slate-500 mt-0.5">
                                                        ID: {row.employee_manual_id || row.employee_id} | Dept:{' '}
                                                        {departments.find(
                                                            d => String(d.pr_department_id) === String(row.department_id)
                                                        )?.pr_department_name || 'N/A'}
                                                    </span>
                                                </td>
                                                <td className="px-4 py-3.5 text-right text-slate-600 font-medium tabular-nums">
                                                    {formatCurrency(row.salary)}
                                                </td>
                                                <td className="px-4 py-3.5 text-right text-slate-800 font-semibold tabular-nums">
                                                    {formatCurrency(row.earned_salary)}
                                                </td>
                                                <td className="px-3 py-3.5 text-center font-semibold text-emerald-700">
                                                    {row.present_days}
                                                </td>
                                                <td className="px-3 py-3.5 text-center font-semibold text-rose-600">
                                                    {row.absent_days}
                                                </td>
                                                <td className="px-3 py-3.5 text-center font-semibold text-blue-700">
                                                    {row.cl_days}
                                                </td>
                                                <td className="px-4 py-3.5 text-right font-bold text-slate-900 tabular-nums">
                                                    {row.total_deduction > 0
                                                        ? formatCurrency(row.total_deduction)
                                                        : '-'}
                                                </td>
                                                <td className="px-4 py-3.5 text-right font-semibold text-amber-600 tabular-nums">
                                                    {getEmployeeTotalPending(row.employee_id) > 0
                                                        ? formatCurrency(getEmployeeTotalPending(row.employee_id))
                                                        : '-'}
                                                </td>
                                                <td className="px-4 py-3.5 text-right font-black text-slate-900 text-base tabular-nums">
                                                    {formatCurrency(row.net_salary)}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                )}
            </div>

            {/* Payment Modal */}
            {showPaymentModal && (
                <div className="fixed inset-0 z-50 overflow-y-auto">
                    <div className="grid min-h-screen w-full place-items-center p-4 sm:p-6">
                        <div
                            className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs transition-opacity"
                            onClick={() => {
                                resetForm();
                                setShowPaymentModal(false);
                            }}
                        ></div>
                        <div className="relative bg-white rounded-2xl w-full max-w-3xl shadow-2xl overflow-hidden border border-slate-200 z-10 mx-auto my-8 animate-in fade-in zoom-in-95 duration-150">
                            {/* Modal Header */}
                            <div className="px-6 py-4.5 border-b border-slate-200 flex items-center justify-between bg-slate-50/50">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
                                        <HandCoins className="w-5 h-5" />
                                    </div>
                                    <div>
                                        <h2 className="text-lg font-bold text-slate-900">
                                            {editId ? 'Edit Advance Payment' : 'Record Advance Payment'}
                                        </h2>
                                        <p className="text-xs text-slate-500">
                                            Disburse salary advance and configure recovery terms
                                        </p>
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => {
                                        resetForm();
                                        setShowPaymentModal(false);
                                    }}
                                    className="p-1.5 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
                                >
                                    <X className="w-5 h-5" />
                                </button>
                            </div>

                            {/* Modal Form Body */}
                            <div className="p-6 space-y-5">
                                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                    <div>
                                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                                            Department
                                        </label>
                                        <select
                                            value={modalDepartmentId}
                                            onChange={e => {
                                                setModalDepartmentId(e.target.value);
                                                setModalSubdepartmentId('');
                                                setSelectedEmployeeId('');
                                            }}
                                            className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-slate-800 text-sm font-medium outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 transition-all"
                                        >
                                            <option value="">All Departments</option>
                                            {departments.map(dept => (
                                                <option key={dept.pr_department_id} value={dept.pr_department_id}>
                                                    {dept.pr_department_name}
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                                            Sub Department
                                        </label>
                                        <select
                                            value={modalSubdepartmentId}
                                            onChange={e => {
                                                setModalSubdepartmentId(e.target.value);
                                                setSelectedEmployeeId('');
                                            }}
                                            className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-slate-800 text-sm font-medium outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 transition-all"
                                        >
                                            <option value="">All Sub Departments</option>
                                            {subdepartments.map(sub => (
                                                <option key={sub.pr_subcategory_id} value={sub.pr_subcategory_id}>
                                                    {sub.pr_subcategory_name}
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                    <div>
                                        <div className="flex justify-between items-center mb-1.5">
                                            <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider">
                                                Employee <span className="text-rose-500">*</span>
                                            </label>
                                            {selectedEmployeeId &&
                                                (() => {
                                                    const emp = employees.find(e => String(e.id) === selectedEmployeeId);
                                                    return emp ? (
                                                        <span className="text-[11px] font-semibold text-blue-700 bg-blue-50 px-2 py-0.5 rounded-md">
                                                            Sal: {formatCurrency(emp.pr_ctc_monthly || 0)}
                                                        </span>
                                                    ) : null;
                                                })()}
                                        </div>
                                        <SearchableEmployeeSelect
                                            employees={modalEmployees}
                                            value={selectedEmployeeId}
                                            onChange={setSelectedEmployeeId}
                                        />
                                    </div>
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 p-4.5 bg-slate-50/80 rounded-xl border border-slate-200/80">
                                    <div>
                                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                                            Advance Type
                                        </label>
                                        <select
                                            value={advanceType}
                                            onChange={e => {
                                                setAdvanceType(e.target.value);
                                                if (e.target.value !== 'Multiple Recovery') setNoOfDeductions('');
                                            }}
                                            className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-slate-800 text-sm font-semibold outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 transition-all"
                                        >
                                            <option value="Single Recovery">Single Recovery</option>
                                            <option value="Multiple Recovery">Multiple Recovery</option>
                                        </select>
                                        {advanceType === 'Single Recovery' && (
                                            <p className="text-[11px] text-blue-600 mt-1 font-semibold">
                                                [Deducted fully in upcoming salary cycle]
                                            </p>
                                        )}
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                                            Advance Amount (₹) <span className="text-rose-500">*</span>
                                        </label>
                                        <input
                                            type="number"
                                            placeholder="Enter amount"
                                            value={amount}
                                            onChange={e => setAmount(e.target.value)}
                                            className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-slate-800 text-sm font-bold outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 transition-all placeholder-slate-400"
                                        />
                                    </div>
                                    {advanceType === 'Multiple Recovery' && (
                                        <div>
                                            <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                                                No. of Deductions (Months)
                                            </label>
                                            <input
                                                type="number"
                                                placeholder="e.g. 3"
                                                value={noOfDeductions}
                                                onChange={e => setNoOfDeductions(e.target.value)}
                                                className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-slate-800 text-sm font-bold outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 transition-all placeholder-slate-400"
                                            />
                                        </div>
                                    )}
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                                            Date Given <span className="text-rose-500">*</span>
                                        </label>
                                        <input
                                            type="date"
                                            min="1900-01-01"
                                            max="9999-12-31"
                                            value={dateGiven}
                                            onChange={e => handleDateGivenChange(e.target.value)}
                                            onBlur={handleDateGivenBlur}
                                            className={`w-full px-3 py-2.5 bg-white border ${
                                                dateGivenError ? 'border-rose-500 ring-1 ring-rose-500' : 'border-slate-300'
                                            } rounded-xl text-slate-800 text-sm font-medium outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 transition-all`}
                                        />
                                        {dateGivenError && (
                                            <p className="text-rose-500 text-xs mt-1 font-medium">{dateGivenError}</p>
                                        )}
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                                            Description / Reason (Optional)
                                        </label>
                                        <textarea
                                            placeholder="e.g. Festival advance, Medical emergency, etc."
                                            rows={2}
                                            value={description}
                                            onChange={e => setDescription(e.target.value)}
                                            className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-slate-800 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 transition-all placeholder-slate-400 resize-none"
                                        />
                                    </div>
                                </div>
                            </div>

                            {/* Modal Footer */}
                            <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex justify-end gap-3">
                                <button
                                    type="button"
                                    onClick={() => {
                                        resetForm();
                                        setShowPaymentModal(false);
                                    }}
                                    className="px-5 py-2.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 font-semibold text-sm rounded-xl transition-colors shadow-xs"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    onClick={handleRecordPayment}
                                    disabled={isSubmitting}
                                    className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-bold text-sm rounded-xl transition-all shadow-sm hover:shadow disabled:opacity-50"
                                >
                                    {isSubmitting ? 'Recording...' : editId ? 'Save Changes' : 'Record Payment'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Deduction Modal */}
            {showDeductionModal && (
                <div className="fixed inset-0 z-50 overflow-y-auto">
                    <div className="grid min-h-screen w-full place-items-center p-4 sm:p-6">
                        <div
                            className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs transition-opacity"
                            onClick={() => {
                                resetForm();
                                setShowDeductionModal(false);
                            }}
                        ></div>
                        <div className="relative bg-white rounded-2xl w-full max-w-4xl shadow-2xl overflow-hidden border border-slate-200 z-10 mx-auto my-8 animate-in fade-in zoom-in-95 duration-150">
                            {/* Modal Header */}
                            <div className="px-6 py-4.5 border-b border-slate-200 flex items-center justify-between bg-slate-50/50">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                                        <Receipt className="w-5 h-5" />
                                    </div>
                                    <div>
                                        <h2 className="text-lg font-bold text-slate-900">
                                            {editId || (editRecords && editRecords.length > 0)
                                                ? 'Edit Advance Deduction'
                                                : 'Record Advance Deduction'}
                                        </h2>
                                        <p className="text-xs text-slate-500">
                                            Apply deductions against single or multiple advance balances
                                        </p>
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => {
                                        resetForm();
                                        setShowDeductionModal(false);
                                    }}
                                    className="p-1.5 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
                                >
                                    <X className="w-5 h-5" />
                                </button>
                            </div>

                            {/* Modal Form Body */}
                            <div className="p-6 space-y-5">
                                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                    <div>
                                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                                            Department
                                        </label>
                                        <select
                                            value={modalDepartmentId}
                                            onChange={e => {
                                                setModalDepartmentId(e.target.value);
                                                setModalSubdepartmentId('');
                                                setSelectedEmployeeId('');
                                            }}
                                            className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-slate-800 text-sm font-medium outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 transition-all"
                                        >
                                            <option value="">All Departments</option>
                                            {departments.map(dept => (
                                                <option key={dept.pr_department_id} value={dept.pr_department_id}>
                                                    {dept.pr_department_name}
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                                            Sub Department
                                        </label>
                                        <select
                                            value={modalSubdepartmentId}
                                            onChange={e => {
                                                setModalSubdepartmentId(e.target.value);
                                                setSelectedEmployeeId('');
                                            }}
                                            className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-slate-800 text-sm font-medium outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 transition-all"
                                        >
                                            <option value="">All Sub Departments</option>
                                            {subdepartments.map(sub => (
                                                <option key={sub.pr_subcategory_id} value={sub.pr_subcategory_id}>
                                                    {sub.pr_subcategory_name}
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                    <div>
                                        <div className="flex justify-between items-center mb-1.5">
                                            <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider">
                                                Employee <span className="text-rose-500">*</span>
                                            </label>
                                            {selectedEmployeeId &&
                                                (() => {
                                                    const emp = employees.find(e => String(e.id) === selectedEmployeeId);
                                                    return emp ? (
                                                        <span className="text-[11px] font-semibold text-blue-700 bg-blue-50 px-2 py-0.5 rounded-md">
                                                            Sal: {formatCurrency(emp.pr_ctc_monthly || 0)}
                                                        </span>
                                                    ) : null;
                                                })()}
                                        </div>
                                        <SearchableEmployeeSelect
                                            employees={modalEmployees}
                                            value={selectedEmployeeId}
                                            onChange={setSelectedEmployeeId}
                                        />
                                    </div>
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 p-4.5 bg-slate-50/80 rounded-xl border border-slate-200/80">
                                    {/* Single Recovery Amount */}
                                    <div>
                                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5 flex justify-between">
                                            <span>Single Recovery (₹)</span>
                                            {selectedEmployeeId &&
                                                (() => {
                                                    const pending = getEmployeePendingByType(
                                                        selectedEmployeeId,
                                                        'Single Recovery'
                                                    );
                                                    return (
                                                        <span className="text-blue-700 text-xs font-bold">
                                                            Bal: {formatCurrency(pending > 0 ? pending : 0)}
                                                        </span>
                                                    );
                                                })()}
                                        </label>
                                        <input
                                            type="number"
                                            placeholder="0.00"
                                            value={singleRecoveryAmount}
                                            readOnly
                                            className="w-full px-3 py-2.5 bg-slate-100 border border-slate-300 rounded-xl text-slate-600 text-sm font-bold outline-none cursor-not-allowed"
                                        />
                                        {singleRecoveryAmount && (
                                            <p className="text-[11px] text-slate-400 mt-1">Auto-populated balance</p>
                                        )}
                                    </div>

                                    {/* Mess Fees */}
                                    <div>
                                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                                            Mess Fees (₹)
                                        </label>
                                        <input
                                            type="number"
                                            placeholder="0.00"
                                            value={messFeesAmount}
                                            onChange={e => setMessFeesAmount(e.target.value)}
                                            onBlur={() => {
                                                if (messFeesAmount && !isNaN(parseFloat(messFeesAmount))) {
                                                    setMessFeesAmount(parseFloat(messFeesAmount).toFixed(2));
                                                }
                                            }}
                                            className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-slate-800 text-sm font-bold outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                                        />
                                    </div>

                                    {/* Multiple Recovery Amount */}
                                    <div>
                                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5 flex justify-between">
                                            <span>Multiple Recovery (₹)</span>
                                            {selectedEmployeeId &&
                                                (() => {
                                                    const pending = getEmployeePendingByType(
                                                        selectedEmployeeId,
                                                        'Multiple Recovery'
                                                    );
                                                    let remainingText = '';
                                                    if (
                                                        pending > 0 &&
                                                        multipleRecoveryAmount &&
                                                        !isNaN(parseFloat(multipleRecoveryAmount)) &&
                                                        parseFloat(multipleRecoveryAmount) > 0
                                                    ) {
                                                        const rem = (
                                                            pending / parseFloat(multipleRecoveryAmount)
                                                        )
                                                            .toFixed(1)
                                                            .replace('.0', '');
                                                        remainingText = ` (${rem} left)`;
                                                    }
                                                    return (
                                                        <span className="text-purple-700 text-xs font-bold">
                                                            Bal: {formatCurrency(pending > 0 ? pending : 0)}
                                                            {remainingText}
                                                        </span>
                                                    );
                                                })()}
                                        </label>
                                        {(() => {
                                            const editingExtra = !selectedEmployeeId
                                                ? 0
                                                : editRecords && editRecords.length > 0
                                                  ? editRecords
                                                        .filter(
                                                            r =>
                                                                String(r.pr_employee_id) === String(selectedEmployeeId) &&
                                                                isMultipleRecoveryType(r.pr_advance_type)
                                                        )
                                                        .reduce((s, r) => s + (Number(r.pr_amount) || 0), 0)
                                                  : editId
                                                    ? (() => {
                                                          const d = deductions.find(x => x.pr_deduction_id === editId);
                                                          return d &&
                                                              String(d.pr_employee_id) === String(selectedEmployeeId) &&
                                                              isMultipleRecoveryType(d.pr_advance_type)
                                                              ? Number(d.pr_amount) || 0
                                                              : 0;
                                                      })()
                                                    : 0;
                                            const maxAllowed = selectedEmployeeId
                                                ? Math.max(
                                                      0,
                                                      getEmployeePendingByType(selectedEmployeeId, 'Multiple Recovery')
                                                  ) + editingExtra
                                                : undefined;

                                            return (
                                                <>
                                                    <input
                                                        type="number"
                                                        min="0"
                                                        max={maxAllowed}
                                                        placeholder="0.00"
                                                        value={multipleRecoveryAmount}
                                                        onChange={e => {
                                                            const val = e.target.value;
                                                            if (
                                                                selectedEmployeeId &&
                                                                maxAllowed !== undefined &&
                                                                val !== '' &&
                                                                !isNaN(parseFloat(val)) &&
                                                                parseFloat(val) > maxAllowed + 0.001
                                                            ) {
                                                                return;
                                                            }
                                                            setMultipleRecoveryAmount(val);
                                                            if (selectedEmployeeId && val && parseFloat(val) > 0) {
                                                                const pending = getEmployeePendingByType(
                                                                    selectedEmployeeId,
                                                                    'Multiple Recovery'
                                                                );
                                                                if (pending > 0) {
                                                                    setNoOfDeductions(
                                                                        (pending / parseFloat(val)).toFixed(1).replace('.0', '')
                                                                    );
                                                                }
                                                            } else if (!val) {
                                                                setNoOfDeductions('');
                                                            }
                                                        }}
                                                        onBlur={() => {
                                                            if (
                                                                multipleRecoveryAmount &&
                                                                !isNaN(parseFloat(multipleRecoveryAmount))
                                                            ) {
                                                                const parsed = parseFloat(multipleRecoveryAmount);
                                                                const clamped =
                                                                    maxAllowed !== undefined && parsed > maxAllowed
                                                                        ? maxAllowed
                                                                        : parsed;
                                                                setMultipleRecoveryAmount(clamped.toFixed(2));
                                                            }
                                                        }}
                                                        className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-slate-800 text-sm font-bold outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                                                    />
                                                </>
                                            );
                                        })()}
                                        {selectedEmployeeId &&
                                            multipleRecoveryAmount &&
                                            !isNaN(parseFloat(multipleRecoveryAmount)) &&
                                            (() => {
                                                const editingExtra =
                                                    editRecords && editRecords.length > 0
                                                        ? editRecords
                                                              .filter(
                                                                  r =>
                                                                      String(r.pr_employee_id) === String(selectedEmployeeId) &&
                                                                      isMultipleRecoveryType(r.pr_advance_type)
                                                              )
                                                              .reduce((s, r) => s + (Number(r.pr_amount) || 0), 0)
                                                        : editId
                                                          ? (() => {
                                                                const d = deductions.find(x => x.pr_deduction_id === editId);
                                                                return d &&
                                                                    String(d.pr_employee_id) === String(selectedEmployeeId) &&
                                                                    isMultipleRecoveryType(d.pr_advance_type)
                                                                    ? Number(d.pr_amount) || 0
                                                                    : 0;
                                                            })()
                                                          : 0;
                                                const maxAllowed =
                                                    Math.max(0, getEmployeePendingByType(selectedEmployeeId, 'Multiple Recovery')) +
                                                    editingExtra;
                                                if (parseFloat(multipleRecoveryAmount) > maxAllowed + 0.01) {
                                                    return (
                                                        <p className="text-rose-500 text-[11px] mt-1 font-medium">
                                                            Exceeds pending balance ({formatCurrency(maxAllowed)})
                                                        </p>
                                                    );
                                                }
                                                return null;
                                            })()}
                                    </div>
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                                            Deduction Date <span className="text-rose-500">*</span>
                                        </label>
                                        {(() => {
                                            const minDates: string[] = [];
                                            if (selectedEmployeeId) {
                                                if (singleRecoveryAmount && parseFloat(singleRecoveryAmount) > 0) {
                                                    const d = getEarliestAdvanceDate(selectedEmployeeId, 'SINGLE', payments);
                                                    if (d) minDates.push(d);
                                                }
                                                if (multipleRecoveryAmount && parseFloat(multipleRecoveryAmount) > 0) {
                                                    const d = getEarliestAdvanceDate(selectedEmployeeId, 'MULTIPLE', payments);
                                                    if (d) minDates.push(d);
                                                }
                                            }
                                            const minDeductionDate = minDates.length > 0 ? minDates.sort().slice(-1)[0] : '';
                                            return (
                                                <>
                                                    <input
                                                        type="date"
                                                        min={minDeductionDate || '1900-01-01'}
                                                        max="9999-12-31"
                                                        value={dateGiven}
                                                        onChange={e => handleDateGivenChange(e.target.value)}
                                                        onBlur={handleDateGivenBlur}
                                                        className={`w-full px-3 py-2.5 bg-white border ${
                                                            dateGivenError ? 'border-rose-500 ring-1 ring-rose-500' : 'border-slate-300'
                                                        } rounded-xl text-slate-800 text-sm font-medium outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 transition-all`}
                                                    />
                                                    {minDeductionDate && !dateGivenError && (
                                                        <p className="text-[11px] text-slate-400 mt-1">
                                                            Min date: {formatDate(minDeductionDate)} (Advance given date)
                                                        </p>
                                                    )}
                                                </>
                                            );
                                        })()}
                                        {dateGivenError && (
                                            <p className="text-rose-500 text-xs mt-1 font-medium">{dateGivenError}</p>
                                        )}
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                                            Description / Reason (Optional)
                                        </label>
                                        <textarea
                                            placeholder="Reason for deduction"
                                            rows={2}
                                            value={description}
                                            onChange={e => setDescription(e.target.value)}
                                            className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-slate-800 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 resize-none"
                                        />
                                    </div>
                                </div>
                            </div>

                            {/* Modal Footer */}
                            <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex justify-end gap-3">
                                <button
                                    type="button"
                                    onClick={() => {
                                        resetForm();
                                        setShowDeductionModal(false);
                                    }}
                                    className="px-5 py-2.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 font-semibold text-sm rounded-xl transition-colors shadow-xs"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    onClick={handleRecordDeduction}
                                    disabled={isSubmitting}
                                    className="px-6 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm rounded-xl transition-all shadow-sm hover:shadow disabled:opacity-50"
                                >
                                    {isSubmitting ? 'Recording...' : editId || (editRecords && editRecords.length > 0) ? 'Save Changes' : 'Record Deduction(s)'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Manage Payments Modal */}
            {selectedEmployeePayments && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
                    <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl transform transition-all flex flex-col max-h-[90vh] overflow-hidden border border-slate-200">
                        <div className="flex justify-between items-center px-6 py-4.5 border-b border-slate-200 bg-slate-50/50">
                            <div>
                                <h3 className="text-lg font-bold text-slate-900">Manage Advance Payments</h3>
                                <p className="text-xs text-slate-500 mt-0.5">
                                    Individual payment records for this employee
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setSelectedEmployeePayments(null)}
                                className="p-1.5 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>
                        <div className="p-6 overflow-y-auto">
                            <table className="w-full text-sm text-left border border-slate-200 rounded-xl overflow-hidden">
                                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 text-[11px] uppercase font-bold tracking-wider">
                                    <tr>
                                        <th className="px-4 py-3">Date</th>
                                        <th className="px-4 py-3">Type</th>
                                        <th className="px-4 py-3 text-right">Amount (₹)</th>
                                        <th className="px-4 py-3">Description</th>
                                        <th className="px-4 py-3 text-right">Actions</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                    {selectedEmployeePayments.map((p, idx) => (
                                        <tr key={p.pr_advance_id || idx} className="hover:bg-slate-50/70">
                                            <td className="px-4 py-3 font-medium text-slate-700">
                                                {formatDate(p.pr_date_given)}
                                            </td>
                                            <td className="px-4 py-3">
                                                <span className="px-2 py-0.5 rounded-md text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200/60">
                                                    {p.pr_advance_type || 'Newly'}
                                                </span>
                                            </td>
                                            <td className="px-4 py-3 font-bold text-slate-900 text-right tabular-nums">
                                                {formatCurrency(p.pr_amount)}
                                            </td>
                                            <td className="px-4 py-3 text-slate-600 text-xs">{p.pr_description || '-'}</td>
                                            <td className="px-4 py-3 text-right whitespace-nowrap">
                                                {(() => {
                                                    const isLocked = isPaymentLocked(p, deductions);
                                                    return (
                                                        <div className="flex items-center justify-end gap-2">
                                                            {(hasPermission('ADVANCE_DEDUCTION', 'edit') || hasPermission('PAYROLL', 'edit')) && (
                                                                <button
                                                                    type="button"
                                                                    disabled={isLocked}
                                                                    onClick={() => {
                                                                        if (isLocked) return;
                                                                        setSelectedEmployeePayments(null);
                                                                        handleEditPayment(p);
                                                                    }}
                                                                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-bold border rounded-lg transition-all shadow-2xs group ${
                                                                        isLocked
                                                                            ? 'text-slate-400 bg-slate-100 border-slate-200 cursor-not-allowed'
                                                                            : 'text-blue-700 bg-blue-50 hover:bg-blue-600 hover:text-white border-blue-200/80 cursor-pointer'
                                                                    }`}
                                                                    title={isLocked ? 'Cannot edit: Recovery already started' : 'Edit'}
                                                                >
                                                                    {isLocked ? (
                                                                        <Lock className="w-3.5 h-3.5 text-slate-400" />
                                                                    ) : (
                                                                        <Edit2 className="w-3.5 h-3.5 text-blue-600 group-hover:text-white transition-colors" />
                                                                    )}
                                                                    <span>{isLocked ? 'Locked' : 'Edit'}</span>
                                                                </button>
                                                            )}
                                                            {(hasPermission('ADVANCE_DEDUCTION', 'delete') || hasPermission('PAYROLL', 'delete')) && (
                                                                <button
                                                                    type="button"
                                                                    disabled={isLocked}
                                                                    onClick={() => {
                                                                        if (isLocked) return;
                                                                        setSelectedEmployeePayments(null);
                                                                        handleDelete(p.pr_advance_id, 'PAYMENT');
                                                                    }}
                                                                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-bold border rounded-lg transition-all shadow-2xs group ${
                                                                        isLocked
                                                                            ? 'text-slate-400 bg-slate-100 border-slate-200 cursor-not-allowed'
                                                                            : 'text-rose-700 bg-rose-50 hover:bg-rose-600 hover:text-white border-rose-200/80 cursor-pointer'
                                                                    }`}
                                                                    title={isLocked ? 'Cannot delete: Recovery already started' : 'Delete'}
                                                                >
                                                                    {isLocked ? (
                                                                        <Lock className="w-3.5 h-3.5 text-slate-400" />
                                                                    ) : (
                                                                        <Trash2 className="w-3.5 h-3.5 text-rose-600 group-hover:text-white transition-colors" />
                                                                    )}
                                                                    <span>Delete</span>
                                                                </button>
                                                            )}
                                                        </div>
                                                    );
                                                })()}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            )}

            {/* Delete Confirmation Modal */}
            {showDeleteConfirm && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
                    <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-6 transform transition-all border border-slate-200 text-center animate-in fade-in zoom-in-95 duration-150">
                        <div className="w-12 h-12 bg-rose-50 text-rose-600 rounded-full flex items-center justify-center mx-auto mb-3">
                            <Trash2 className="w-6 h-6" />
                        </div>
                        <h3 className="text-lg font-bold text-slate-900 mb-1.5">Confirm Deletion</h3>
                        <p className="text-slate-500 mb-6 text-xs leading-relaxed">
                            Are you sure you want to delete this record? This action cannot be undone and will recalculate
                            pending balances.
                        </p>
                        <div className="flex justify-center gap-3">
                            <button
                                type="button"
                                onClick={() => setShowDeleteConfirm(false)}
                                className="px-4 py-2.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={confirmDelete}
                                className="px-5 py-2.5 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-xl shadow-xs transition-colors"
                            >
                                Yes, Delete Record
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
