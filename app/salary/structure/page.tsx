'use client';

import { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { Employee, SalaryStructure, SalaryBreakdown } from '@/lib/types';
import { useModal } from '@/components/ModalProvider';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from "@/app/utils/authHelper";
import { resolveActiveCompany, switchActiveCompany } from "@/app/utils/companyHelper";
import { matchesEmployeeFilter, getEmployeeDisplayName } from "@/lib/utils/employeeFilter";
import { X, Layers, Calendar, Clock, Sun, Plus, Edit2, Trash2 } from 'lucide-react';
import { OT_NOT_ASSIGNED_MESSAGE } from '@/lib/payroll-calculator';
import { clearApiCache } from '@/lib/apiCache';
export default function SalaryStructurePage() {
    const router = useRouter();
    const { showAlert, showConfirm } = useModal();
    const { hasPermission } = usePermissions();
    const [loading, setLoading] = useState(false);
    const [employees, setEmployees] = useState<Employee[]>([]);
    const [companies, setCompanies] = useState<any[]>([]);
    const [selectedCompanyId, setSelectedCompanyId] = useState<string>('');
    // Multi-select support
    const [selectedEmployeeIds, setSelectedEmployeeIds] = useState<string[]>([]);
    const [departments, setDepartments] = useState<any[]>([]);
    const [selectedDepartmentId, setSelectedDepartmentId] = useState('');
    const [employeeSearch, setEmployeeSearch] = useState('');
    const [showSuggestions, setShowSuggestions] = useState(false);
    const [salaryFrequency, setSalaryFrequency] = useState<'MONTHLY' | 'YEARLY' | 'WEEKLY' | 'DAILY' | 'HOURLY'>('MONTHLY');
    const [definedSalaryType, setDefinedSalaryType] = useState<string | null>(null);
    const [isChangingType, setIsChangingType] = useState<boolean>(false);
    const [isMonthly, setIsMonthly] = useState(true);
    const [hasComponentsDivision, setHasComponentsDivision] = useState(true);
    const [workingDaysPerWeek, setWorkingDaysPerWeek] = useState<number>(6);
    const [weeklyOffDay, setWeeklyOffDay] = useState<string>('Sunday');
    const [workingHoursPerDay, setWorkingHoursPerDay] = useState<number>(9);
    const [showAdvanced, setShowAdvanced] = useState(true);
    const [epfApplicable, setEpfApplicable] = useState(false);
    const [esiApplicable, setEsiApplicable] = useState(false);
    const [history, setHistory] = useState<SalaryStructure[]>([]);
    const [historyLoading, setHistoryLoading] = useState(false);
    const [exportingReport, setExportingReport] = useState(false);
    const [inputMode, setInputMode] = useState<'PERCENTAGE' | 'AMOUNT'>('PERCENTAGE');
    const [formData, setFormData] = useState({
        ctc: '',
        pr_tax_regime: 'NEW' as 'OLD' | 'NEW',
        pr_formula_mode: 'NEW' as 'OLD' | 'NEW',
        pr_deduction_basis: 'TOTAL_SALARY' as 'TOTAL_SALARY' | 'NET_SALARY',
        pr_has_components_division: 1,
        pr_daily_rate: 0,
        pr_hourly_rate: 0,
        pr_weekly_rate: 0,
        pr_basic_percent: 40,
        pr_hra_percent: 20,
        pr_conveyance_percent: 5,
        pr_medical_percent: 5,
        pr_da_percent: 0,
        pr_lta_percent: 10,
        pr_special_allowance_percent: 0,
        pr_bonus_percent: 0,
        pr_pf_percent: 0,
        pr_pf_amount: 0,
        pr_pf_include_attendance: 0,
        pr_esi_percent: 0.75,
        pr_esi_include_attendance: 0,
        pr_professional_tax: 0,
        pr_tds: 0,
        pr_split_amount: 0,
        pr_ot_applicable: 'NO' as 'YES' | 'NO',
        pr_ot_rate_per_hour: 0,
        pr_effective_from: '',
        pr_effective_to: '',
    });

    useEffect(() => {
        fetchCompanies();
        fetchEmployees();

        const handleCompanySwitched = (e: any) => {
            const newId = e.detail?.id || e.detail?.pr_company_id;
            if (newId) {
                setSelectedCompanyId(String(newId));
                setSelectedEmployeeIds([]);
                setSelectedDepartmentId('');
            }
        };

        window.addEventListener('company-switched', handleCompanySwitched as EventListener);
        window.addEventListener('auth-change', fetchCompanies);

        // Manual focus attempt for this specific module
        setTimeout(() => {
            const searchInput = document.querySelector('input[placeholder*="Type employee ID"]') as HTMLInputElement;
            if (searchInput) {
                searchInput.focus();
                searchInput.select();
            }
        }, 500);

        return () => {
            window.removeEventListener('company-switched', handleCompanySwitched as EventListener);
            window.removeEventListener('auth-change', fetchCompanies);
        };
    }, []);

    useEffect(() => {
        if (selectedCompanyId) {
            fetchDepartments(selectedCompanyId);
            setSelectedDepartmentId('');
        }
    }, [selectedCompanyId]);

    useEffect(() => {
        if (selectedEmployeeIds.length === 1) {
            const emp = employees.find(e => String(e.id) === String(selectedEmployeeIds[0]));
            const isEmpDriver = emp?.pr_employee_type === 'DRIVER' || emp?.pr_salary_type === 'TRIP';
            fetchExistingStructure(selectedEmployeeIds[0]);
            if (!isEmpDriver) {
                fetchHistory(selectedEmployeeIds[0]);
            }
        } else {
            // Reset form when no or multiple employees are selected
            setFormData({
                ctc: '',
                pr_tax_regime: 'NEW' as 'OLD' | 'NEW',
                pr_formula_mode: 'NEW' as 'OLD' | 'NEW',
                pr_deduction_basis: 'TOTAL_SALARY' as 'TOTAL_SALARY' | 'NET_SALARY',
                pr_has_components_division: 1,
                pr_daily_rate: 0,
                pr_hourly_rate: 0,
                pr_weekly_rate: 0,
                pr_basic_percent: 40,
                pr_hra_percent: 20,
                pr_conveyance_percent: 5,
                pr_medical_percent: 5,
                pr_da_percent: 0,
                pr_lta_percent: 10,
                pr_special_allowance_percent: 0,
                pr_bonus_percent: 0,
                pr_pf_percent: 0,
                pr_pf_amount: 0,
                pr_pf_include_attendance: 0,
                pr_esi_percent: 0.75,
                pr_esi_include_attendance: 0,
                pr_professional_tax: 0,
                pr_tds: 0,
                pr_split_amount: 0,
                pr_ot_applicable: 'NO' as 'YES' | 'NO',
                pr_ot_rate_per_hour: 0,
                pr_effective_from: '',
                pr_effective_to: '',
            });
            setEpfApplicable(false);
            setEsiApplicable(false);
            setHistory([]);
            setDefinedSalaryType(null);
            setIsChangingType(false);
        }
    }, [selectedEmployeeIds]);

    const fetchCompanies = async () => {
        try {
            const response = await authenticatedFetch('/api/company');
            const result = await response.json();
            if (result.success) {
                const fetchedCompanies = result.data || [];
                setCompanies(fetchedCompanies);
                if (fetchedCompanies.length > 0) {
                    const resolved = resolveActiveCompany(fetchedCompanies);
                    if (resolved) {
                        setSelectedCompanyId(String(resolved.pr_company_id));
                    }
                }
            }
        } catch (error) {
            console.error('Failed to fetch companies:', error);
        }
    };

    const fetchDepartments = async (companyId: string) => {
        try {
            const response = await authenticatedFetch(`/api/department?companyId=${companyId}`);
            const result = await response.json();
            if (result.success) {
                setDepartments(result.data || []);
            }
        } catch (error) {
            console.error('Failed to fetch departments:', error);
        }
    };

    const fetchEmployees = async () => {
        try {
            const response = await authenticatedFetch('/api/salary');
            const result = await response.json();
            if (result.success) {
                setEmployees(result.data);
            }
        } catch (error) {
            console.error('Failed to fetch employees:', error);
        }
    };

    const fetchHistory = async (employeeId: string) => {
        setHistoryLoading(true);
        try {
            const response = await authenticatedFetch(`/api/salary?employeeId=${employeeId}&history=true`);
            const result = await response.json();
            if (result.success) {
                setHistory(result.data || []);
            }
        } catch (error) {
            console.error('Failed to fetch history:', error);
        } finally {
            setHistoryLoading(false);
        }
    };

    const handleAddNewStructure = () => {
        setFormData({
            ctc: '',
            pr_tax_regime: 'NEW',
            pr_formula_mode: 'NEW',
            pr_deduction_basis: 'TOTAL_SALARY',
            pr_has_components_division: 1,
            pr_daily_rate: 0,
            pr_hourly_rate: 0,
            pr_weekly_rate: 0,
            pr_basic_percent: 40,
            pr_hra_percent: 20,
            pr_conveyance_percent: 5,
            pr_medical_percent: 5,
            pr_da_percent: 0,
            pr_lta_percent: 10,
            pr_special_allowance_percent: 0,
            pr_bonus_percent: 0,
            pr_pf_percent: 0,
            pr_pf_amount: 0,
            pr_pf_include_attendance: 0,
            pr_esi_percent: 0.75,
            pr_esi_include_attendance: 0,
            pr_professional_tax: 0,
            pr_tds: 0,
            pr_split_amount: 0,
            pr_ot_applicable: 'NO',
            pr_ot_rate_per_hour: 0,
            pr_effective_from: '',
            pr_effective_to: '',
        });
        setEpfApplicable(false);
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    const formatEffectiveDate = (dateVal: any) => {
        if (!dateVal) return '—';
        try {
            const d = new Date(dateVal);
            if (isNaN(d.getTime())) return String(dateVal);
            return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
        } catch {
            return String(dateVal);
        }
    };

    const getSalaryTypeBadge = (record: SalaryStructure) => {
        const rawType = record.pr_salary_type || (record as any).emp_salary_type || '';
        const upper = String(rawType).toUpperCase().trim();
        let type = 'Monthly';
        if (upper === 'HOURLY') {
            type = 'Hourly';
        } else if (upper === 'WEEKLY') {
            type = 'Weekly';
        } else if (upper === 'DAILY') {
            type = 'Daily';
        } else if (upper === 'MONTHLY') {
            type = 'Monthly';
        } else if (rawType) {
            type = rawType.charAt(0).toUpperCase() + rawType.slice(1).toLowerCase();
        }

        if (type === 'Hourly') {
            return (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-semibold bg-orange-50 text-orange-700 border border-orange-200">
                    <Clock className="w-3.5 h-3.5 text-orange-600 shrink-0" />
                    Hourly
                </span>
            );
        }
        if (type === 'Weekly') {
            return (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-semibold bg-blue-50 text-blue-600 border border-blue-200">
                    <Calendar className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                    Weekly
                </span>
            );
        }
        if (type === 'Daily') {
            return (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                    <Sun className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    Daily
                </span>
            );
        }
        return (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-semibold bg-blue-50 text-blue-600 border border-blue-200">
                <Calendar className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                {type}
            </span>
        );
    };

    const loadHistoricalRecord = (record: SalaryStructure) => {
        const histType = (record.pr_salary_type || (record as any).emp_salary_type || 'MONTHLY').toUpperCase().trim();
        if (['MONTHLY', 'WEEKLY', 'DAILY', 'HOURLY'].includes(histType)) {
            setSalaryFrequency(histType as any);
            setDefinedSalaryType(histType as any);
            setIsMonthly(histType === 'MONTHLY');
        }
        const ctcValue = histType === 'HOURLY' && record.pr_hourly_rate && Number(record.pr_hourly_rate) > 0
            ? record.pr_hourly_rate
            : histType === 'DAILY' && record.pr_daily_rate && Number(record.pr_daily_rate) > 0
                ? record.pr_daily_rate
                : histType === 'WEEKLY' && record.pr_weekly_rate && Number(record.pr_weekly_rate) > 0
                    ? record.pr_weekly_rate
                    : (isMonthly ? record.pr_ctc_monthly : record.pr_ctc_annual);
        const displayedCtc = (ctcValue && Number(ctcValue) > 0) ? ctcValue.toString() : '';
        setFormData({
            ctc: displayedCtc,
            pr_tax_regime: record.pr_tax_regime,
            pr_formula_mode: 'NEW',
            pr_deduction_basis: record.pr_deduction_basis || 'TOTAL_SALARY',
            pr_has_components_division: record.pr_has_components_division !== undefined ? record.pr_has_components_division : 1,
            pr_daily_rate: record.pr_daily_rate || 0,
            pr_hourly_rate: record.pr_hourly_rate || 0,
            pr_weekly_rate: record.pr_weekly_rate || 0,
            pr_basic_percent: record.pr_basic_percent !== undefined && record.pr_basic_percent !== null ? Number(record.pr_basic_percent) : 40,
            pr_hra_percent: record.pr_hra_percent !== undefined && record.pr_hra_percent !== null ? Number(record.pr_hra_percent) : 20,
            pr_conveyance_percent: record.pr_conveyance_percent !== undefined && record.pr_conveyance_percent !== null ? Number(record.pr_conveyance_percent) : 5,
            pr_medical_percent: record.pr_medical_percent !== undefined && record.pr_medical_percent !== null ? Number(record.pr_medical_percent) : 5,
            pr_da_percent: 0,
            pr_lta_percent: record.pr_lta_percent !== undefined && record.pr_lta_percent !== null ? Number(record.pr_lta_percent) : 10,
            pr_special_allowance_percent: record.pr_special_allowance_percent !== undefined && record.pr_special_allowance_percent !== null ? Number(record.pr_special_allowance_percent) : 0,
            pr_bonus_percent: 0,
            pr_pf_percent: record.pr_pf_percent !== undefined && record.pr_pf_percent !== null ? Number(record.pr_pf_percent) : 0,
            pr_pf_amount: record.pr_pf_amount !== undefined && record.pr_pf_amount !== null ? Number(record.pr_pf_amount) : 0,
            pr_pf_include_attendance: (record.pr_deduction_basis || 'TOTAL_SALARY') === 'TOTAL_SALARY' ? 0 : (record.pr_pf_include_attendance !== undefined ? Number(record.pr_pf_include_attendance) : 0),
            pr_esi_percent: record.pr_esi_percent !== undefined && record.pr_esi_percent !== null ? Number(record.pr_esi_percent) : 0.75,
            pr_esi_include_attendance: (record.pr_deduction_basis || 'TOTAL_SALARY') === 'TOTAL_SALARY' ? 0 : (record.pr_esi_include_attendance !== undefined ? Number(record.pr_esi_include_attendance) : 0),
            pr_professional_tax: record.pr_professional_tax || 0,
            pr_tds: record.pr_tds || 0,
            pr_split_amount: record.pr_split_amount || 0,
            pr_ot_applicable: (record.pr_ot_applicable === 'YES' ? 'YES' : 'NO') as 'YES' | 'NO',
            pr_ot_rate_per_hour: Number(record.pr_ot_rate_per_hour || 0),
            pr_effective_from: record.pr_effective_from ? record.pr_effective_from.split('T')[0] : '',
            pr_effective_to: record.pr_effective_to ? record.pr_effective_to.split('T')[0] : '',
        });
        setEpfApplicable(Number(record.pr_pf_amount) > 0 || Number(record.pr_pf_percent) > 0);
        setEsiApplicable(record.pr_esi_percent > 0);

        const calculatorHeader = document.querySelector('h1');
        if (calculatorHeader) {
            calculatorHeader.scrollIntoView({ behavior: 'smooth' });
        }
    };

    const handleDeleteRecord = async (id: number) => {
        const confirmed = await showConfirm(
            'Are you sure you want to deactivate this salary structure? This will preserve it in history but mark it as inactive.',
            'Deactivate Salary Structure'
        );
        if (!confirmed) return;

        try {
            const response = await authenticatedFetch(`/api/salary?id=${id}`, { method: 'DELETE' });
            const result = await response.json();
            if (result.success) {
                clearApiCache('/api/employee');
                clearApiCache('/api/salary');
                await showAlert('Salary structure deactivated successfully', 'success');
                if (selectedEmployeeIds.length === 1) {
                    fetchHistory(selectedEmployeeIds[0]);
                    fetchExistingStructure(selectedEmployeeIds[0]);
                }
            } else {
                await showAlert('Error: ' + result.message, 'error');
            }
        } catch (error) {
            await showAlert('Failed to delete salary structure', 'error');
        }
    };


    const handleExportReport = async () => {
        try {
            setExportingReport(true);
            const queryParams = new URLSearchParams();
            if (selectedCompanyId) queryParams.append('companyId', selectedCompanyId);
            if (selectedDepartmentId) queryParams.append('departmentId', selectedDepartmentId);

            const response = await authenticatedFetch(`/api/salary/report?${queryParams.toString()}`);
            if (!response.ok) {
                const data = await response.json();
                throw new Error(data.message || 'Export failed');
            }

            const blob = await response.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `Salary_Structures_${new Date().toISOString().split('T')[0]}.xlsx`;
            document.body.appendChild(a);
            a.click();
            window.URL.revokeObjectURL(url);
            document.body.removeChild(a);

            await showAlert('Salary structure report downloaded successfully!', 'success');
        } catch (error: any) {
            console.error('Export error:', error);
            await showAlert(error.message || 'Failed to download report', 'error');
        } finally {
            setExportingReport(false);
        }
    };

    const fetchExistingStructure = async (employeeId: string) => {
        try {
            const response = await authenticatedFetch(`/api/salary?employeeId=${employeeId}`);

            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }

            const result = await response.json();

            if (!result.success) {
                console.error('API returned error:', result.message);
                // No existing structure, reset to defaults but keep employee selected
                setFormData(prev => ({
                    ...prev,
                    ctc: '',
                    pr_effective_from: '',
                    pr_effective_to: '',
                    pr_split_amount: 0,
                }));
                return;
            }

            if (result.data) {
                const structure = result.data;
                const ctcValue = structure.pr_ctc_monthly || structure.pr_ctc_annual / 12 || 0;

                // Detect employee's defined salary type
                const selectedEmp = employees.find(e => String(e.id) === employeeId || String(e.pr_employee_id) === employeeId);
                let detectedFreq: 'MONTHLY' | 'WEEKLY' | 'DAILY' | 'HOURLY' = 'MONTHLY';

                // 1. Primary check: Defined pr_salary_type from Structure or Employee Master
                const structSalaryType = (structure as any)?.pr_salary_type;
                const empSalaryType = (structure as any)?.emp_salary_type || (selectedEmp as any)?.pr_salary_type;

                if (structSalaryType && ['MONTHLY', 'WEEKLY', 'DAILY', 'HOURLY'].includes(String(structSalaryType).toUpperCase().trim())) {
                    detectedFreq = String(structSalaryType).toUpperCase().trim() as any;
                } else if (structure.pr_hourly_rate && Number(structure.pr_hourly_rate) > 0 && (!structure.pr_daily_rate || Number(structure.pr_daily_rate) <= 0)) {
                    detectedFreq = 'HOURLY';
                } else if (structure.pr_daily_rate && Number(structure.pr_daily_rate) > 0 && (!structure.pr_hourly_rate || Number(structure.pr_hourly_rate) <= 0)) {
                    detectedFreq = 'DAILY';
                } else if (structure.pr_weekly_rate && Number(structure.pr_weekly_rate) > 0) {
                    detectedFreq = 'WEEKLY';
                } else if (empSalaryType && ['MONTHLY', 'WEEKLY', 'DAILY', 'HOURLY'].includes(String(empSalaryType).toUpperCase().trim())) {
                    detectedFreq = String(empSalaryType).toUpperCase().trim() as any;
                }

                // 2. Set displayed CTC according to the detected frequency
                let displayedCtc = ctcValue > 0 ? ctcValue.toString() : '';
                if (detectedFreq === 'HOURLY') {
                    if (structure.pr_hourly_rate && Number(structure.pr_hourly_rate) > 0) {
                        displayedCtc = Number(structure.pr_hourly_rate).toFixed(2);
                    } else if (ctcValue > 0) {
                        displayedCtc = fromMonthly(ctcValue, 'HOURLY').toFixed(2);
                    } else {
                        displayedCtc = '';
                    }
                } else if (detectedFreq === 'DAILY') {
                    if (structure.pr_daily_rate && Number(structure.pr_daily_rate) > 0) {
                        displayedCtc = Number(structure.pr_daily_rate).toFixed(2);
                    } else if (ctcValue > 0) {
                        displayedCtc = fromMonthly(ctcValue, 'DAILY').toFixed(2);
                    } else {
                        displayedCtc = '';
                    }
                } else if (detectedFreq === 'WEEKLY') {
                    if (structure.pr_weekly_rate && Number(structure.pr_weekly_rate) > 0) {
                        displayedCtc = Number(structure.pr_weekly_rate).toFixed(2);
                    } else if (ctcValue > 0) {
                        displayedCtc = fromMonthly(ctcValue, 'WEEKLY').toFixed(2);
                    } else {
                        displayedCtc = '';
                    }
                } else {
                    const monthlyVal = structure.pr_ctc_monthly || ctcValue;
                    displayedCtc = monthlyVal > 0 ? Math.round(monthlyVal).toString() : '';
                }

                setSalaryFrequency(detectedFreq);
                setDefinedSalaryType(detectedFreq);
                setIsChangingType(false);

                setFormData({
                    ctc: displayedCtc,
                    pr_tax_regime: structure.pr_tax_regime,
                    pr_formula_mode: 'NEW',
                    pr_deduction_basis: structure.pr_deduction_basis || 'TOTAL_SALARY',
                    pr_has_components_division: structure.pr_has_components_division !== undefined ? structure.pr_has_components_division : 1,
                    pr_daily_rate: structure.pr_daily_rate || 0,
                    pr_hourly_rate: structure.pr_hourly_rate || 0,
                    pr_weekly_rate: structure.pr_weekly_rate || 0,
                    pr_basic_percent: structure.pr_basic_percent !== undefined && structure.pr_basic_percent !== null ? Number(structure.pr_basic_percent) : 40,
                    pr_hra_percent: structure.pr_hra_percent !== undefined && structure.pr_hra_percent !== null ? Number(structure.pr_hra_percent) : 20,
                    pr_conveyance_percent: structure.pr_conveyance_percent !== undefined && structure.pr_conveyance_percent !== null ? Number(structure.pr_conveyance_percent) : 5,
                    pr_medical_percent: structure.pr_medical_percent !== undefined && structure.pr_medical_percent !== null ? Number(structure.pr_medical_percent) : 5,
                    pr_da_percent: 0,
                    pr_lta_percent: structure.pr_lta_percent !== undefined && structure.pr_lta_percent !== null ? Number(structure.pr_lta_percent) : 10,
                    pr_special_allowance_percent: structure.pr_special_allowance_percent !== undefined && structure.pr_special_allowance_percent !== null ? Number(structure.pr_special_allowance_percent) : 0,
                    pr_bonus_percent: 0,
                    pr_pf_percent: structure.pr_pf_percent !== undefined && structure.pr_pf_percent !== null ? Number(structure.pr_pf_percent) : 0,
                    pr_pf_amount: structure.pr_pf_amount !== undefined && structure.pr_pf_amount !== null ? Number(structure.pr_pf_amount) : 0,
                    pr_pf_include_attendance: (structure.pr_deduction_basis || 'TOTAL_SALARY') === 'TOTAL_SALARY' ? 0 : (structure.pr_pf_include_attendance !== undefined ? Number(structure.pr_pf_include_attendance) : 0),
                    pr_esi_percent: structure.pr_esi_percent !== undefined && structure.pr_esi_percent !== null ? Number(structure.pr_esi_percent) : 0.75,
                    pr_esi_include_attendance: (structure.pr_deduction_basis || 'TOTAL_SALARY') === 'TOTAL_SALARY' ? 0 : (structure.pr_esi_include_attendance !== undefined ? Number(structure.pr_esi_include_attendance) : 0),
                    pr_professional_tax: structure.pr_professional_tax,
                    pr_tds: structure.pr_tds,
                    pr_split_amount: structure.pr_split_amount || 0,
                    pr_ot_applicable: (structure.pr_ot_applicable === 'YES' || Number((structure as any).pr_ot_rate_per_hour) > 0) ? 'YES' : 'NO',
                    pr_ot_rate_per_hour: Number((structure as any).pr_ot_rate_per_hour) || 0,
                    pr_effective_from: structure.pr_effective_from ? structure.pr_effective_from.split('T')[0] : '',
                    pr_effective_to: structure.pr_effective_to ? structure.pr_effective_to.split('T')[0] : '',
                });
                setHasComponentsDivision(structure.pr_has_components_division !== 0);
                if (structure.pr_working_days_per_week) setWorkingDaysPerWeek(structure.pr_working_days_per_week);
                if (structure.pr_weekly_off_day) setWeeklyOffDay(structure.pr_weekly_off_day);
                if (structure.pr_working_hours_per_day) setWorkingHoursPerDay(structure.pr_working_hours_per_day);
                setEpfApplicable(Number(structure.pr_pf_amount) > 0 || Number(structure.pr_pf_percent) > 0);
                setEsiApplicable(structure.pr_esi_percent > 0);
            } else {
                // No existing structure: check if employee has a defined salary type
                const selectedEmp = employees.find(e => String(e.id) === employeeId || String(e.pr_employee_id) === employeeId);
                const empOtApp = (selectedEmp as any)?.pr_ot_applicable === 'YES' ? 'YES' : 'NO';
                const empOtRate = Number((selectedEmp as any)?.pr_ot_rate_per_hour) || 0;
                if (selectedEmp && (selectedEmp as any).pr_salary_type && ['MONTHLY', 'WEEKLY', 'DAILY', 'HOURLY'].includes((selectedEmp as any).pr_salary_type.toUpperCase().trim())) {
                    const norm = (selectedEmp as any).pr_salary_type.toUpperCase().trim() as any;
                    setSalaryFrequency(norm);
                    setDefinedSalaryType(norm);
                    setIsChangingType(false);
                } else {
                    // New employee with no defined salary structure: show all 4 types!
                    setDefinedSalaryType(null);
                    setIsChangingType(false);
                }
                setFormData(prev => ({
                    ...prev,
                    ctc: '',
                    pr_pf_percent: 0,
                    pr_pf_amount: 0,
                    pr_effective_from: '',
                    pr_effective_to: '',
                    pr_split_amount: 0,
                    pr_ot_applicable: empOtApp,
                    pr_ot_rate_per_hour: empOtRate,
                }));
                setEpfApplicable(false);
            }
        } catch (error) {
            console.error('Failed to fetch existing structure:', error);
            // On error, reset to defaults but keep employee selected
            setFormData(prev => ({
                ...prev,
                ctc: '',
                pr_pf_percent: 0,
                pr_pf_amount: 0,
                pr_effective_from: '',
                pr_effective_to: '',
                pr_split_amount: 0,
            }));
            setEpfApplicable(false);
        }
    };

    const handleFocusZero = (e: React.FocusEvent<HTMLInputElement>) => {
        const { name, value } = e.target;
        if (value === '0' || Number(value) === 0) {
            setFormData(prev => ({
                ...prev,
                [name]: ''
            }));
        } else {
            e.target.select();
        }
    };

    const handleBlurZero = (e: React.FocusEvent<HTMLInputElement>) => {
        const { name, value } = e.target;
        if (value === '' || value === null || value === undefined) {
            setFormData(prev => ({
                ...prev,
                [name]: 0
            }));
        }
    };

    const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        const { name, value } = e.target;
        let processedValue: any = value;
        if (name === 'ctc') {
            if (value === '' || value === null || value === undefined) {
                processedValue = '';
            } else {
                const num = parseFloat(value);
                if (isNaN(num)) {
                    processedValue = '';
                } else if (num < 0) {
                    processedValue = '0';
                } else {
                    processedValue = value;
                }
            }
        } else if (name === 'pr_professional_tax' || name === 'pr_tds') {
            if (value === '' || value === null || value === undefined) {
                processedValue = '';
            } else {
                const num = parseFloat(value);
                if (isNaN(num)) {
                    processedValue = '';
                } else if (num < 0) {
                    processedValue = 0;
                } else {
                    processedValue = value;
                }
            }
        } else if (name.includes('percent') || name.includes('tax') || name.includes('amount')) {
            if (value === '' || value === null || value === undefined) {
                processedValue = '';
            } else {
                processedValue = parseFloat(value);
                if (isNaN(processedValue)) {
                    processedValue = '';
                }
            }
            if (name.includes('percent') && typeof processedValue === 'number') {
                if (processedValue < 0) {
                    processedValue = 0;
                }
                if (processedValue > 100) {
                    processedValue = 100;
                    showAlert('Percentage cannot exceed 100%', 'info');
                }
            }
            if (name === 'pr_conveyance_percent') {
                const ctcValue = parseFloat(formData.ctc) || 0;
                const monthlyCtc = toMonthly(ctcValue, salaryFrequency);
                const basicMonthly = (monthlyCtc * formData.pr_basic_percent) / 100;
                if (basicMonthly > 0 && (basicMonthly * (Number(processedValue) || 0)) / 100 > 1600) {
                    const maxPercent = Math.round(((1600 / basicMonthly) * 100) * 100) / 100;
                    processedValue = Math.min(100, maxPercent);
                    showAlert("Conveyance Allowance cannot exceed ₹1,600 per month (₹19,200 per year). It should be less than or equal to 1,600.", "alert");
                }
            }
            if (name === 'pr_pf_percent') {
                const ctcValue = parseFloat(formData.ctc) || 0;
                const monthlyCtc = toMonthly(ctcValue, salaryFrequency);
                const basicMonthly = (monthlyCtc * formData.pr_basic_percent) / 100;
                const pfWageBase = Math.min(basicMonthly, 15000);
                const currentPercent = Number(processedValue) || 0;

                if (pfWageBase > 0) {
                    if ((pfWageBase * currentPercent) / 100 > 1800) {
                        const maxPercent = Math.round(((1800 / pfWageBase) * 100) * 100) / 100;
                        processedValue = Math.min(100, maxPercent);
                        showAlert('Warning: Statutory EPF contribution cannot exceed ₹1,800 per month (statutory ceiling limit).', 'info');
                    }
                } else if (currentPercent > 12) {
                    processedValue = 12;
                    showAlert('Warning: Statutory EPF contribution cannot exceed 12% / ₹1,800 per month (statutory ceiling limit).', 'info');
                }
            }
            if (name === 'pr_pf_amount') {
                if (typeof processedValue === 'number' && processedValue < 0) processedValue = 0;
                if (typeof processedValue === 'number' && processedValue > 1800) {
                    processedValue = 1800;
                    showAlert('Warning: Statutory EPF contribution cannot exceed ₹1,800 per month (statutory ceiling limit).', 'info');
                }
            }
        }
        setFormData(prev => {
            const next = {
                ...prev,
                [name]: processedValue,
                ...(name === 'pr_conveyance_percent' ? { pr_da_percent: 0 } : {})
            };
            if (name === 'pr_pf_percent' && typeof processedValue === 'number') {
                const ctcVal = parseFloat(prev.ctc) || 0;
                const mCtc = toMonthly(ctcVal, salaryFrequency);
                const bMonthly = (mCtc * prev.pr_basic_percent) / 100;
                const pfBase = Math.min(bMonthly, 15000);
                next.pr_pf_amount = Math.min(1800, Math.round((pfBase * processedValue) / 100));
            } else if (name === 'pr_pf_amount' && typeof processedValue === 'number') {
                const ctcVal = parseFloat(prev.ctc) || 0;
                const mCtc = toMonthly(ctcVal, salaryFrequency);
                const bMonthly = (mCtc * prev.pr_basic_percent) / 100;
                const pfBase = Math.min(bMonthly, 15000);
                if (pfBase > 0) {
                    next.pr_pf_percent = Math.round(((processedValue / pfBase) * 100) * 100) / 100;
                }
            }
            return next;
        });
    };

    const handlePfPercentBlur = (e: React.FocusEvent<HTMLInputElement>) => {
        const val = parseFloat(e.target.value);
        if (isNaN(val) || val <= 0) {
            setFormData(prev => ({ ...prev, pr_pf_percent: 12 }));
            return;
        }
        const ctcValue = parseFloat(formData.ctc) || 0;
        const monthlyCtc = toMonthly(ctcValue, salaryFrequency);
        const basicMonthly = (monthlyCtc * formData.pr_basic_percent) / 100;
        const pfWageBase = Math.min(basicMonthly, 15000);
        if (pfWageBase > 0) {
            if ((pfWageBase * val) / 100 > 1800) {
                const maxPercent = Math.round(((1800 / pfWageBase) * 100) * 100) / 100;
                setFormData(prev => ({ ...prev, pr_pf_percent: Math.min(100, maxPercent), pr_pf_amount: 1800 }));
                showAlert('Warning: Statutory EPF contribution cannot exceed ₹1,800 per month (statutory ceiling limit).', 'info');
            }
        } else if (val > 12) {
            setFormData(prev => ({ ...prev, pr_pf_percent: 12 }));
            showAlert('Warning: Statutory EPF contribution cannot exceed 12% / ₹1,800 per month (statutory ceiling limit).', 'info');
        }
    };

    const handlePfAmountBlur = (e: React.FocusEvent<HTMLInputElement>) => {
        const val = parseFloat(e.target.value);
        if (isNaN(val) || val <= 0) {
            setFormData(prev => ({ ...prev, pr_pf_amount: 0 }));
            return;
        }
        if (val > 1800) {
            setFormData(prev => ({ ...prev, pr_pf_amount: 1800 }));
            showAlert('Warning: Statutory EPF contribution cannot exceed ₹1,800 per month (statutory ceiling limit).', 'info');
        }
    };

    const handleAmountChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const { name, value } = e.target;
        let numValue = parseFloat(value) || 0;
        if (numValue < 0) numValue = 0;

        const ctcValue = parseFloat(formData.ctc) || 0;
        const monthlyCtc = toMonthly(ctcValue, salaryFrequency);

        if (monthlyCtc <= 0) {
            showAlert("Please enter a valid CTC first.", "alert");
            return;
        }

        const basicMonthly = (monthlyCtc * formData.pr_basic_percent) / 100;
        let newPercent = 0;

        if (name === 'pr_basic_percent') {
            newPercent = (numValue / monthlyCtc) * 100;
        } else if (name === 'pr_hra_percent') {
            if (basicMonthly <= 0 && numValue > 0) {
                showAlert("Please enter Basic Salary first to set HRA amount.", "alert");
                return;
            }
            newPercent = basicMonthly > 0 ? (numValue / basicMonthly) * 100 : 0;
        } else if (name === 'pr_conveyance_percent') {
            if (numValue > 1600) {
                numValue = 1600;
                showAlert("Conveyance Allowance cannot exceed ₹1,600 per month (₹19,200 per year). It should be less than or equal to 1,600.", "alert");
            }
            newPercent = basicMonthly > 0 ? (numValue / basicMonthly) * 100 : 0;
        } else if (name === 'pr_medical_percent') {
            newPercent = basicMonthly > 0 ? (numValue / basicMonthly) * 100 : 0;
        }

        newPercent = Math.round(newPercent * 100) / 100;
        if (newPercent > 100) newPercent = 100;

        setFormData(prev => ({
            ...prev,
            [name]: newPercent,
            ...(name === 'pr_conveyance_percent' ? { pr_da_percent: 0 } : {})
        }));
    };


    const currentCompany = useMemo(() => {
        return companies.find(c => String(c.pr_company_id) === String(selectedCompanyId));
    }, [companies, selectedCompanyId]);

    const fullDayHours = useMemo(() => {
        return parseFloat(currentCompany?.pr_full_day_hours);
    }, [currentCompany]);

    const workingDaysPerMonth = useMemo(() => {
        return parseFloat(currentCompany?.pr_working_days_per_month) || 30.0;
    }, [currentCompany]);

    const standardWorkingDays = workingDaysPerMonth;

    const toMonthly = (val: number, freq: 'MONTHLY' | 'YEARLY' | 'WEEKLY' | 'DAILY' | 'HOURLY') => {
        switch (freq) {
            case 'DAILY': return val * 30;
            case 'HOURLY': return fullDayHours > 0 ? (val * fullDayHours * 30) : val * 8 * 30;
            case 'WEEKLY': return (val / 7) * 30;
            case 'YEARLY': return val / 12;
            default: return val;
        }
    };

    const fromMonthly = (monthly: number, targetFreq: 'MONTHLY' | 'YEARLY' | 'WEEKLY' | 'DAILY' | 'HOURLY') => {
        switch (targetFreq) {
            case 'DAILY': return monthly / 30;
            case 'HOURLY': return fullDayHours > 0 ? (monthly / 30 / fullDayHours) : (monthly / 30 / 8);
            case 'WEEKLY': return (monthly / 30) * 7;
            case 'YEARLY': return monthly * 12;
            default: return monthly;
        }
    };

    const handleFrequencySwitch = (newFreq: 'MONTHLY' | 'YEARLY' | 'WEEKLY' | 'DAILY' | 'HOURLY') => {
        if (formData.ctc) {
            const currentVal = parseFloat(formData.ctc) || 0;
            const currentMonthly = toMonthly(currentVal, salaryFrequency);
            const converted = fromMonthly(currentMonthly, newFreq);
            const dec = (newFreq === 'HOURLY' || newFreq === 'DAILY' || newFreq === 'WEEKLY') ? 2 : 0;
            setFormData(prev => ({
                ...prev,
                ctc: dec === 2 ? converted.toFixed(2) : Math.round(converted).toString()
            }));
        }
        setSalaryFrequency(newFreq);
        setIsMonthly(newFreq !== 'YEARLY');
    };

    // Calculate salary breakdown
    const salaryBreakdown: SalaryBreakdown = useMemo(() => {
        const ctcValue = parseFloat(formData.ctc) || 0;
        const inputMonthly = toMonthly(ctcValue, salaryFrequency);
        const isNetBased = formData.pr_deduction_basis === 'NET_SALARY';

        const currentCompany = companies.find(c => String(c.pr_company_id) === String(selectedCompanyId));
        const esiLimit = parseFloat(String(currentCompany?.pr_esi_limit ?? '')) || 0;
        const esiEmployerPercent = parseFloat(String(currentCompany?.pr_esi_employer_percent ?? '')) || 0;

        // If ctcValue <= 0, return all zeros
        if (ctcValue <= 0) {
            return {
                ctcMonthly: 0,
                ctcAnnual: 0,
                components: {
                    basic: 0,
                    hra: 0,
                    conveyance: 0,
                    medical: 0,
                    specialAllowance: 0,
                    bonus: 0,
                    da: 0,
                    lta: 0
                },
                grossSalary: 0,
                grossSalaryMonthly: 0,
                standardDeduction: 0,
                taxableIncome: 0,
                deductions: {
                    epfEmployee: 0,
                    epfEmployer: 0,
                    esiEmployee: 0,
                    esiEmployer: 0,
                    professionalTax: 0,
                    incomeTax: 0
                },
                totalDeductions: 0,
                netMonthly: 0,
                netAnnual: 0,
                costToCompany: 0
            };
        }

        const conveyancePercent = formData.pr_conveyance_percent ?? 5;
        const medicalPercent = formData.pr_medical_percent ?? 5;
        const professionalTaxMonthly = hasComponentsDivision ? (formData.pr_professional_tax || 0) : 0;
        const tdsMonthly = hasComponentsDivision ? (parseFloat(String(formData.pr_tds || 0)) || 0) : 0;

        const grossSalaryMonthly = inputMonthly;
        let epfEmployeeMonthly = 0;
        let epfEmployerMonthly = 0;
        let esiEmployeeMonthly = 0;
        let esiEmployerMonthly = 0;

        const basicCalc = (grossSalaryMonthly * formData.pr_basic_percent) / 100;
        const pfWageBaseMonthly = Math.min(basicCalc, 15000);

        if (hasComponentsDivision) {
            if (epfApplicable) {
                if (inputMode === 'AMOUNT') {
                    const amt = Math.min(1800, Math.max(0, Number(formData.pr_pf_amount) || 0));
                    epfEmployeeMonthly = amt;
                    epfEmployerMonthly = amt;
                } else if (formData.pr_pf_percent > 0) {
                    const calcEpf = (pfWageBaseMonthly * formData.pr_pf_percent) / 100;
                    epfEmployeeMonthly = Math.min(1800, calcEpf);
                    epfEmployerMonthly = Math.min(1800, calcEpf);
                } else if (formData.pr_pf_amount > 0) {
                    const amt = Math.min(1800, Math.max(0, Number(formData.pr_pf_amount) || 0));
                    epfEmployeeMonthly = amt;
                    epfEmployerMonthly = amt;
                } else {
                    epfEmployeeMonthly = Math.min(1800, Math.round(pfWageBaseMonthly * 0.12));
                    epfEmployerMonthly = Math.min(1800, Math.round(pfWageBaseMonthly * 0.12));
                }
            }

            if (esiApplicable && esiLimit > 0 && grossSalaryMonthly <= esiLimit) {
                esiEmployeeMonthly = (grossSalaryMonthly * formData.pr_esi_percent) / 100;
                esiEmployerMonthly = esiEmployerPercent > 0 ? (grossSalaryMonthly * esiEmployerPercent) / 100 : 0;
            }
        }

        // Calculate components (monthly)
        // Basic: percentage of Gross CTC
        const basicMonthly = (grossSalaryMonthly * formData.pr_basic_percent) / 100;
        // HRA: percentage of Basic Salary
        const hraMonthly = (basicMonthly * formData.pr_hra_percent) / 100;
        // Conveyance: percentage of Basic Salary, capped at ₹1,600/month (₹19,200/year)
        const rawConveyance = (basicMonthly * conveyancePercent) / 100;
        const conveyanceMonthly = Math.min(1600, rawConveyance);
        // Medical / Other Allowance: percentage of Basic Salary
        const medicalMonthly = (basicMonthly * medicalPercent) / 100;
        const bonusMonthly = (grossSalaryMonthly * (formData.pr_bonus_percent || 0)) / 100;
        // Special Allowance: Gross - (Basic + HRA + Conveyance + Medical + Bonus) automatically
        const otherComponentsSum = basicMonthly + hraMonthly + conveyanceMonthly + medicalMonthly + bonusMonthly;
        const specialAllowanceMonthly = Math.max(0, Math.round((grossSalaryMonthly - otherComponentsSum) * 100) / 100);

        // Calculate annual components
        const basicAnnual = basicMonthly * 12;
        const hraAnnual = hraMonthly * 12;
        const conveyanceAnnual = conveyanceMonthly * 12;
        const medicalAnnual = medicalMonthly * 12;
        const specialAllowanceAnnual = specialAllowanceMonthly * 12;
        const bonusAnnual = bonusMonthly * 12;
        const grossSalaryAnnual = grossSalaryMonthly * 12;

        // Standard Deduction (New regime: ₹75,000, Old regime: ₹50,000 for 2025-2026)
        const standardDeductionAnnual = formData.pr_tax_regime === 'NEW' ? 75000 : 50000;
        const standardDeductionMonthly = standardDeductionAnnual / 12;

        const epfEmployeeAnnual = epfEmployeeMonthly * 12;
        const epfEmployerAnnual = epfEmployerMonthly * 12;
        const esiEmployeeAnnual = esiEmployeeMonthly * 12;
        const esiEmployerAnnual = esiEmployerMonthly * 12;
        const professionalTaxAnnual = professionalTaxMonthly * 12;

        // Calculate taxable income (annual) for income tax
        const taxableIncomeForTaxAnnual = formData.pr_tax_regime === 'NEW'
            ? Math.max(0, grossSalaryAnnual - standardDeductionAnnual)
            : Math.max(0, grossSalaryAnnual - standardDeductionAnnual - epfEmployeeAnnual - esiEmployeeAnnual - professionalTaxAnnual);

        // Calculate Income Tax with Section 87A rebate
        let incomeTaxAnnual = 0;
        if (taxableIncomeForTaxAnnual > 0) {
            if (formData.pr_tax_regime === 'NEW') {
                if (taxableIncomeForTaxAnnual <= 1200000) {
                    incomeTaxAnnual = 0;
                } else if (taxableIncomeForTaxAnnual <= 1500000) {
                    incomeTaxAnnual = 400000 * 0.05 + 300000 * 0.10 + 200000 * 0.15 + (taxableIncomeForTaxAnnual - 1200000) * 0.20;
                } else {
                    incomeTaxAnnual = 400000 * 0.05 + 300000 * 0.10 + 200000 * 0.15 + 300000 * 0.20 + (taxableIncomeForTaxAnnual - 1500000) * 0.30;
                }
            } else {
                if (taxableIncomeForTaxAnnual <= 500000) {
                    incomeTaxAnnual = 0;
                } else if (taxableIncomeForTaxAnnual <= 1000000) {
                    incomeTaxAnnual = 250000 * 0.05 + (taxableIncomeForTaxAnnual - 500000) * 0.20;
                } else {
                    incomeTaxAnnual = 250000 * 0.05 + 500000 * 0.20 + (taxableIncomeForTaxAnnual - 1000000) * 0.30;
                }
            }
        }
        let incomeTaxMonthly = incomeTaxAnnual / 12;
        if (tdsMonthly > 0) {
            incomeTaxMonthly = tdsMonthly;
            incomeTaxAnnual = incomeTaxMonthly * 12;
        }

        const totalDeductionsMonthly = epfEmployeeMonthly + esiEmployeeMonthly + professionalTaxMonthly + incomeTaxMonthly;
        const totalDeductionsAnnual = totalDeductionsMonthly * 12;
        const taxableIncomeMonthly = taxableIncomeForTaxAnnual / 12;
        const taxableIncomeAnnual = taxableIncomeForTaxAnnual;
        const netMonthly = Math.max(0, grossSalaryMonthly - totalDeductionsMonthly);
        const netAnnual = netMonthly * 12;
        const costToCompanyMonthly = grossSalaryMonthly + epfEmployerMonthly + esiEmployerMonthly;
        const costToCompanyAnnual = costToCompanyMonthly * 12;

        if (isMonthly) {
            return {
                ctcMonthly: grossSalaryMonthly,
                ctcAnnual: grossSalaryMonthly * 12,
                components: {
                    basic: basicMonthly,
                    hra: hraMonthly,
                    conveyance: conveyanceMonthly,
                    medical: medicalMonthly,
                    specialAllowance: specialAllowanceMonthly,
                    bonus: bonusMonthly,
                    da: conveyanceMonthly,
                    lta: medicalMonthly
                },
                grossSalary: grossSalaryMonthly,
                grossSalaryMonthly: grossSalaryMonthly,
                standardDeduction: standardDeductionMonthly,
                taxableIncome: taxableIncomeMonthly,
                deductions: {
                    epfEmployee: epfEmployeeMonthly,
                    epfEmployer: epfEmployerMonthly,
                    esiEmployee: esiEmployeeMonthly,
                    esiEmployer: esiEmployerMonthly,
                    professionalTax: professionalTaxMonthly,
                    incomeTax: incomeTaxMonthly
                },
                totalDeductions: totalDeductionsMonthly,
                netMonthly,
                netAnnual,
                costToCompany: costToCompanyMonthly
            };
        } else {
            return {
                ctcMonthly: grossSalaryMonthly,
                ctcAnnual: grossSalaryMonthly * 12,
                components: {
                    basic: basicAnnual,
                    hra: hraAnnual,
                    conveyance: conveyanceAnnual,
                    medical: medicalAnnual,
                    specialAllowance: specialAllowanceAnnual,
                    bonus: bonusAnnual,
                    da: conveyanceAnnual,
                    lta: medicalAnnual
                },
                grossSalary: grossSalaryAnnual,
                grossSalaryMonthly: grossSalaryMonthly,
                standardDeduction: standardDeductionAnnual,
                taxableIncome: taxableIncomeAnnual,
                deductions: {
                    epfEmployee: epfEmployeeAnnual,
                    epfEmployer: epfEmployerAnnual,
                    esiEmployee: esiEmployeeAnnual,
                    esiEmployer: esiEmployerAnnual,
                    professionalTax: professionalTaxAnnual,
                    incomeTax: incomeTaxAnnual
                },
                totalDeductions: totalDeductionsAnnual,
                netMonthly,
                netAnnual,
                costToCompany: costToCompanyAnnual
            };
        }
    }, [formData, isMonthly, epfApplicable, esiApplicable, companies, selectedCompanyId, hasComponentsDivision, salaryFrequency, inputMode]);

    // Bulk salary generation
    const handleSubmit = async () => {
        if (!selectedEmployeeIds || selectedEmployeeIds.length === 0) {
            await showAlert('Please select at least one employee', 'error');
            return;
        }

        if (!formData.ctc || parseFloat(formData.ctc) <= 0) {
            await showAlert('Please enter a valid CTC amount', 'error');
            return;
        }

        // Percentage validations (0% to 100%)
        if (formData.pr_basic_percent < 0 || formData.pr_basic_percent > 100) {
            await showAlert('Basic Salary percentage must be between 0% and 100%', 'error');
            return;
        }
        if (formData.pr_hra_percent < 0 || formData.pr_hra_percent > 100) {
            await showAlert('HRA percentage must be between 0% and 100%', 'error');
            return;
        }
        if ((formData.pr_conveyance_percent ?? 5) < 0 || (formData.pr_conveyance_percent ?? 5) > 100) {
            await showAlert('Conveyance percentage must be between 0% and 100%', 'error');
            return;
        }
        if ((formData.pr_medical_percent ?? 5) < 0 || (formData.pr_medical_percent ?? 5) > 100) {
            await showAlert('Medical percentage must be between 0% and 100%', 'error');
            return;
        }
        if (formData.pr_special_allowance_percent < 0 || formData.pr_special_allowance_percent > 100) {
            await showAlert('Special Allowance percentage must be between 0% and 100%', 'error');
            return;
        }
        if (epfApplicable && (formData.pr_pf_percent < 0 || formData.pr_pf_percent > 100)) {
            await showAlert('EPF Contribution percentage must be between 0% and 100%', 'error');
            return;
        }
        if (esiApplicable && (formData.pr_esi_percent < 0 || formData.pr_esi_percent > 100)) {
            await showAlert('ESI Contribution percentage must be between 0% and 100%', 'error');
            return;
        }

        setLoading(true);

        let successCount = 0;
        let errorList: string[] = [];

        if (formData.pr_ot_applicable === 'YES' && (!formData.pr_ot_rate_per_hour || formData.pr_ot_rate_per_hour <= 0)) {
            await showAlert("OT is marked as Assigned. Please enter a valid Assigned OT Rate per Hour (₹) greater than 0.", "error", "OT Rate Required");
            return;
        }

        try {
            const ctcMonthly = toMonthly(parseFloat(formData.ctc) || 0, salaryFrequency);
            const autoSpecialPercent = salaryBreakdown.grossSalaryMonthly > 0
                ? Math.round(((salaryBreakdown.components.specialAllowance / salaryBreakdown.grossSalaryMonthly) * 100) * 100) / 100
                : 0;

            for (const empId of selectedEmployeeIds) {
                const payload = {
                    pr_company_id: selectedCompanyId,
                    pr_employee_id: empId,
                    pr_salary_type: salaryFrequency,
                    salaryFrequency: salaryFrequency,
                    pr_ctc_monthly: ctcMonthly,
                    pr_ctc_annual: ctcMonthly * 12,
                    pr_total_ctc: salaryBreakdown.costToCompany,
                    pr_tax_regime: formData.pr_tax_regime,
                    pr_deduction_basis: formData.pr_deduction_basis || 'TOTAL_SALARY',
                    pr_has_components_division: hasComponentsDivision ? 1 : 0,
                    pr_ot_applicable: formData.pr_ot_applicable || 'NO',
                    pr_ot_rate_per_hour: formData.pr_ot_applicable === 'YES' ? (Number(formData.pr_ot_rate_per_hour) || 0) : 0,
                    pr_daily_rate: salaryFrequency === 'DAILY' ? (parseFloat(formData.ctc) || 0) : null,
                    pr_hourly_rate: salaryFrequency === 'HOURLY' ? (parseFloat(formData.ctc) || 0) : null,
                    pr_weekly_rate: salaryFrequency === 'WEEKLY' ? (parseFloat(formData.ctc) || 0) : null,
                    pr_working_days_per_week: workingDaysPerWeek,
                    pr_weekly_off_day: weeklyOffDay,
                    pr_working_hours_per_day: workingHoursPerDay,
                    pr_basic_percent: formData.pr_basic_percent,
                    pr_hra_percent: formData.pr_hra_percent,
                    pr_conveyance_percent: formData.pr_conveyance_percent ?? 5,
                    pr_medical_percent: formData.pr_medical_percent ?? 5,
                    pr_da_percent: formData.pr_da_percent,
                    pr_lta_percent: formData.pr_lta_percent ?? 10,
                    pr_special_allowance_percent: autoSpecialPercent,
                    pr_bonus_percent: formData.pr_bonus_percent,
                    pr_pf_percent: epfApplicable && inputMode === 'PERCENTAGE' ? (Number(formData.pr_pf_percent) || 0) : 0,
                    pr_pf_amount: epfApplicable
                        ? Math.min(1800, inputMode === 'PERCENTAGE'
                            ? Math.round(salaryBreakdown.deductions.epfEmployee)
                            : (Number(formData.pr_pf_amount) || 0))
                        : 0,
                    pr_pf_include_attendance: formData.pr_deduction_basis === 'TOTAL_SALARY' ? 0 : (epfApplicable ? formData.pr_pf_include_attendance : 0),
                    pr_esi_percent: esiApplicable ? formData.pr_esi_percent : 0,
                    pr_esi_include_attendance: formData.pr_deduction_basis === 'TOTAL_SALARY' ? 0 : (esiApplicable ? formData.pr_esi_include_attendance : 0),
                    pr_professional_tax: parseFloat(String(formData.pr_professional_tax || 0)) || 0,
                    pr_tds: parseFloat(String(formData.pr_tds || 0)) || 0,
                    pr_split_amount: formData.pr_split_amount || 0,
                    pr_effective_from: formData.pr_effective_from || null,
                    pr_effective_to: formData.pr_effective_to || null,
                };

                try {
                    const response = await authenticatedFetch('/api/salary', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(payload),
                    });
                    const result = await response.json();
                    if (result.success) {
                        successCount++;
                    } else {
                        errorList.push(`ID ${empId}: ${result.message}`);
                    }
                } catch (err) {
                    errorList.push(`ID ${empId}: Failed to save`);
                }
            }
            if (successCount > 0) {
                clearApiCache('/api/employee');
                clearApiCache('/api/salary');
                await showAlert(`Salary structure saved for ${successCount} employee(s)!`, 'success');
            }
            if (errorList.length > 0) {
                await showAlert('Some errors occurred:\n' + errorList.join('\n'), 'error');
            }
            // Refresh history if only one employee selected
            if (selectedEmployeeIds.length === 1) {
                fetchHistory(selectedEmployeeIds[0]);
                fetchExistingStructure(selectedEmployeeIds[0]);
            }
        } finally {
            setLoading(false);
        }
    };

    const currencyFormatter = useMemo(() => new Intl.NumberFormat('en-IN', {
        style: 'currency',
        currency: 'INR',
        maximumFractionDigits: 0
    }), []);

    const currencyFormatterWithDecimals = useMemo(() => new Intl.NumberFormat('en-IN', {
        style: 'currency',
        currency: 'INR',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    }), []);

    const formatCurrency = (amount: number) => {
        return currencyFormatter.format(amount);
    };

    const formatCurrencyWithDecimals = (amount: number) => {
        return currencyFormatterWithDecimals.format(amount || 0);
    };



    const monthlyBaseCtc = useMemo(() => {
        const val = parseFloat(formData.ctc) || 0;
        return toMonthly(val, salaryFrequency);
    }, [formData.ctc, salaryFrequency, standardWorkingDays, fullDayHours]);

    const approxRates = useMemo(() => {
        const daily = monthlyBaseCtc / 30;
        const hourly = fullDayHours > 0 ? (daily / fullDayHours) : 0;
        return {
            daily: Math.round(daily * 100) / 100,
            hourly: Math.round(hourly * 100) / 100,
        };
    }, [monthlyBaseCtc, fullDayHours]);

    const getFreqValue = (monthlyVal: number) => {
        switch (salaryFrequency) {
            case 'DAILY': return monthlyVal / 30;
            case 'HOURLY': return fullDayHours > 0 ? (monthlyVal / 30 / fullDayHours) : 0;
            case 'WEEKLY': return (monthlyVal / 30) * 7;
            case 'YEARLY': return monthlyVal * 12;
            default: return monthlyVal;
        }
    };

    const formatFreqCurrency = (monthlyAmount: number) => {
        const val = getFreqValue(monthlyAmount);
        const isSmallUnit = salaryFrequency === 'HOURLY' || salaryFrequency === 'DAILY' || salaryFrequency === 'WEEKLY';
        return new Intl.NumberFormat('en-IN', {
            style: 'currency',
            currency: 'INR',
            minimumFractionDigits: isSmallUnit ? 2 : 0,
            maximumFractionDigits: isSmallUnit ? 2 : 0
        }).format(val);
    };

    const handleDirectWeeklyChange = (val: string) => {
        const w = parseFloat(val) || 0;
        const computedMonthly = (w / 7) * 30;
        setFormData(prev => ({
            ...prev,
            ctc: isMonthly ? (Math.round(computedMonthly)).toString() : (Math.round(computedMonthly * 12)).toString(),
        }));
    };

    const handleDirectDailyChange = (val: string) => {
        const d = parseFloat(val) || 0;
        const computedMonthly = d * 30;
        setFormData(prev => ({
            ...prev,
            ctc: isMonthly ? (Math.round(computedMonthly)).toString() : (Math.round(computedMonthly * 12)).toString(),
        }));
    };

    const handleDirectHourlyChange = (val: string) => {
        const h = parseFloat(val) || 0;
        const computedMonthly = h * fullDayHours * 30;
        setFormData(prev => ({
            ...prev,
            ctc: isMonthly ? (Math.round(computedMonthly)).toString() : (Math.round(computedMonthly * 12)).toString(),
        }));
    };

    const selectedEmployee = useMemo(() => {
        if (selectedEmployeeIds.length === 1) {
            return employees.find(emp => String(emp.id) === String(selectedEmployeeIds[0]));
        }
        return null;
    }, [employees, selectedEmployeeIds]);

    const isDriver = useMemo(() => {
        if (!selectedEmployee) return false;
        return selectedEmployee.pr_employee_type === 'DRIVER' || selectedEmployee.pr_salary_type === 'TRIP';
    }, [selectedEmployee]);

    // Filter employees based on search input
    const filteredEmployees = useMemo(() => {
        let list = employees;

        // Filter by company if selected
        if (selectedCompanyId) {
            list = list.filter((emp: Employee) => String(emp.pr_company_id) === String(selectedCompanyId));
        }

        // Filter by department if selected
        if (selectedDepartmentId) {
            list = list.filter((emp: Employee) => String(emp.pr_department_id) === String(selectedDepartmentId));
        }
        const sortedList = [...list].sort((a, b) => getEmployeeDisplayName(a).localeCompare(getEmployeeDisplayName(b)));

        if (!employeeSearch.trim()) {
            return sortedList;
        }

        return sortedList.filter((emp: Employee) => matchesEmployeeFilter(emp, employeeSearch));
    }, [employees, employeeSearch, selectedCompanyId, selectedDepartmentId]);

    // Search input is kept empty on selection so tags can be used properly
    const memoizedCompanyName = useMemo(() => {
        if (companies.length === 0) return 'Loading...';
        return companies.find(c => String(c.pr_company_id) === String(selectedCompanyId))?.pr_company_name || 'All Companies';
    }, [companies, selectedCompanyId]);



    if (!hasPermission('SALARY_STRUCTURE', 'view')) {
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
                        <p className="text-gray-600">You don't have permission to view Salary Structure.</p>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div id="main-content" className="min-h-screen bg-linear-to-br from-purple-50 to-blue-50 p-8">
            <div className="w-full">
                <div className="bg-white rounded-2xl shadow-xl p-8">
                    <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between mb-6 gap-4">
                        <div>
                            <h1 className="text-2xl sm:text-3xl font-bold text-gray-800">Salary Structure Calculator</h1>
                            <p className="text-xs sm:text-sm text-gray-500">Calculate salary details with automatic formulas</p>
                        </div>
                        <div className="flex items-center gap-3">
                            {salaryFrequency === 'WEEKLY' && (
                                <div className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-full text-xs font-bold shadow-2xs">
                                    <span className="text-emerald-600 font-extrabold">⚡</span> Weekly Mode
                                </div>
                            )}
                            {salaryFrequency === 'DAILY' && (
                                <div className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-amber-50 border border-amber-200 text-amber-800 rounded-full text-xs font-bold shadow-2xs">
                                    <span className="text-amber-600 font-extrabold">☀️</span> Daily Mode (30 Days Basis)
                                </div>
                            )}
                            {salaryFrequency === 'HOURLY' && (
                                <div className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-blue-50 border border-blue-200 text-blue-800 rounded-full text-xs font-bold shadow-2xs">
                                    <span className="text-blue-600 font-extrabold">⏱️</span> Hourly Mode (30 Days Basis)
                                </div>
                            )}
                            <button
                                onClick={handleExportReport}
                                disabled={exportingReport}
                                className="inline-flex items-center px-4 py-2 bg-gradient-to-r from-emerald-500 to-teal-600 text-white font-semibold rounded-lg shadow-md hover:from-emerald-600 hover:to-teal-700 disabled:opacity-50 transition-all h-[42px] shrink-0"
                            >
                                {exportingReport ? (
                                    <>
                                        <svg className="animate-spin -ml-1 mr-2.5 h-4 w-4 text-white" fill="none" viewBox="0 0 24 24">
                                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                                        </svg>
                                        Exporting...
                                    </>
                                ) : (
                                    <>
                                        <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                        </svg>
                                        Export Report
                                    </>
                                )}
                            </button>
                        </div>
                    </div>
                    <div className="flex flex-col md:flex-row gap-6 mb-8">
                        {/* Company Selection */}
                        <div className="flex-1 p-4 bg-gray-50 border border-gray-200 rounded-xl">
                            <label className="block text-sm font-semibold text-gray-700 mb-2">
                                Company
                            </label>
                            <select
                                value={selectedCompanyId}
                                onChange={(e) => {
                                    const newId = e.target.value;
                                    setSelectedCompanyId(newId);
                                    setSelectedEmployeeIds([]);
                                    setSelectedDepartmentId('');
                                    const found = companies.find(c => String(c.pr_company_id) === String(newId));
                                    if (found) {
                                        switchActiveCompany({
                                            id: found.pr_company_id,
                                            name: found.pr_company_name,
                                            code: found.pr_company_code
                                        });
                                    }
                                }}
                                className="w-full px-4 py-2.5 border border-gray-300 rounded-lg bg-white font-semibold text-gray-700 focus:ring-2 focus:ring-purple-500 outline-none cursor-pointer"
                            >
                                {companies.map((c) => (
                                    <option key={c.pr_company_id} value={c.pr_company_id}>
                                        🏢 {c.pr_company_name}
                                    </option>
                                ))}
                            </select>
                        </div>

                        {/* Department Selection */}
                        <div className="flex-1 p-4 bg-gray-50 border border-gray-200 rounded-xl">
                            <label className="block text-sm font-semibold text-gray-700 mb-2">
                                Department
                            </label>
                            <select
                                value={selectedDepartmentId}
                                onChange={(e) => {
                                    setSelectedDepartmentId(e.target.value);
                                    setSelectedEmployeeIds([]);
                                    setEmployeeSearch('');
                                }}
                                disabled={!selectedCompanyId}
                                className="w-full px-4 py-2.5 border border-gray-300 rounded-lg bg-white font-medium text-gray-700 focus:ring-2 focus:ring-purple-500 outline-none disabled:bg-gray-100 disabled:cursor-not-allowed"
                            >
                                <option value="">All Departments</option>
                                {departments.map((dept) => (
                                    <option key={dept.pr_department_id} value={dept.pr_department_id}>
                                        {dept.pr_department_name}
                                    </option>
                                ))}
                            </select>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
                        {/* Left Panel - Input Section */}
                        <div className="space-y-6">
                            {/* Employee Selection - Multi-select Autocomplete */}
                            <div className="relative max-w-xl">
                                <label className="block text-sm font-medium text-gray-700 mb-2">
                                    Select Employee(s) <span className="text-red-500">*</span>
                                </label>
                                <input
                                    type="text"
                                    value={employeeSearch}
                                    onChange={(e) => {
                                        setEmployeeSearch(e.target.value);
                                        setShowSuggestions(true);
                                    }}
                                    onFocus={() => setShowSuggestions(true)}
                                    onBlur={() => {
                                        setTimeout(() => setShowSuggestions(false), 300);
                                    }}
                                    placeholder="Search by ID or Name..."
                                    autoFocus
                                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent text-gray-700 bg-white"
                                />
                                {selectedEmployeeIds.length > 0 && (
                                    <div className="flex flex-wrap gap-2 mt-3 p-2 bg-gray-50 border border-gray-200 rounded-lg min-h-[42px] max-h-32 overflow-y-auto">
                                        {selectedEmployeeIds.length === employees.filter(emp => !selectedDepartmentId || String(emp.pr_department_id) === String(selectedDepartmentId)).length && selectedEmployeeIds.length > 0 ? (
                                            <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-purple-100 text-purple-700 rounded-full text-xs font-semibold border border-purple-200">
                                                All Employees Selected
                                                <button
                                                    type="button"
                                                    onClick={() => setSelectedEmployeeIds([])}
                                                    className="hover:bg-purple-200 rounded-full p-0.5 transition-colors"
                                                >
                                                    <X size={14} />
                                                </button>
                                            </span>
                                        ) : (
                                            selectedEmployeeIds.map(id => {
                                                const emp = employees.find(e => String(e.id) === id);
                                                if (!emp) return null;
                                                return (
                                                    <span key={id} className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-indigo-50 text-indigo-700 rounded-full text-xs font-medium border border-indigo-100">
                                                        {emp.pr_employee_id ? `${emp.pr_employee_id} - ` : ''}{getEmployeeDisplayName(emp, 'Unnamed Employee')}
                                                        <button
                                                            type="button"
                                                            onClick={() => setSelectedEmployeeIds(selectedEmployeeIds.filter(selectedId => selectedId !== id))}
                                                            className="hover:bg-indigo-200 rounded-full p-0.5 transition-colors text-indigo-400 hover:text-indigo-800"
                                                        >
                                                            <X size={12} />
                                                        </button>
                                                    </span>
                                                );
                                            })
                                        )}
                                    </div>
                                )}
                                {showSuggestions && (
                                    <div className="absolute z-10 w-full mt-1 bg-white border border-gray-300 rounded-lg shadow-lg max-h-60 overflow-auto">
                                        {/* All option */}
                                        <div
                                            className={`px-4 py-2 cursor-pointer border-b border-gray-100 last:border-b-0 ${selectedEmployeeIds.length === filteredEmployees.length && filteredEmployees.length > 0 ? 'bg-purple-100 font-bold' : ''}`}
                                            onMouseDown={(e) => {
                                                e.preventDefault();
                                                if (selectedEmployeeIds.length === filteredEmployees.length) {
                                                    setSelectedEmployeeIds([]);
                                                } else {
                                                    setSelectedEmployeeIds(filteredEmployees.map(emp => String(emp.id)));
                                                }
                                                setEmployeeSearch('');
                                                setShowSuggestions(false);
                                            }}
                                        >
                                            <input
                                                type="checkbox"
                                                checked={selectedEmployeeIds.length === filteredEmployees.length && filteredEmployees.length > 0}
                                                readOnly
                                                className="mr-2"
                                            />
                                            <span>Select All</span>
                                        </div>
                                        {filteredEmployees.map((emp) => {
                                            const empIdDisplay = emp.pr_employee_id ? `${emp.pr_employee_id} - ` : '';
                                            const empNameDisplay = getEmployeeDisplayName(emp, 'Unnamed Employee');
                                            const deptDesig = [emp.pr_department_name, emp.pr_designation_name].filter(Boolean).join(' • ');
                                            const empSalaryType = (emp as any).pr_salary_type ? String((emp as any).pr_salary_type).toUpperCase().trim() : null;
                                            const hasSubtitle = Boolean(deptDesig || empSalaryType);

                                            return (
                                                <div
                                                    key={String(emp.id)}
                                                    onMouseDown={(e) => {
                                                        e.preventDefault();
                                                        let newSelected;
                                                        if (selectedEmployeeIds.includes(String(emp.id))) {
                                                            newSelected = selectedEmployeeIds.filter(id => id !== String(emp.id));
                                                        } else {
                                                            newSelected = [...selectedEmployeeIds, String(emp.id)];
                                                        }
                                                        setSelectedEmployeeIds(newSelected);
                                                        setEmployeeSearch('');
                                                        setShowSuggestions(false);
                                                    }}
                                                    className={`px-4 py-2 hover:bg-purple-50 cursor-pointer border-b border-gray-100 last:border-b-0 flex items-center ${selectedEmployeeIds.includes(String(emp.id)) ? 'bg-purple-100 font-bold' : ''}`}
                                                >
                                                    <input
                                                        type="checkbox"
                                                        checked={selectedEmployeeIds.includes(String(emp.id))}
                                                        readOnly
                                                        className="mr-2"
                                                    />
                                                    <div>
                                                        <div className="font-medium text-gray-800">
                                                            {empIdDisplay}{empNameDisplay}
                                                        </div>
                                                        {hasSubtitle && (
                                                            <div className="text-xs text-gray-500 mt-0.5 flex items-center gap-2">
                                                                {deptDesig && <span>{deptDesig}</span>}
                                                                {empSalaryType && (
                                                                    <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${empSalaryType === 'DAILY' ? 'bg-emerald-100 text-emerald-800' :
                                                                        empSalaryType === 'HOURLY' ? 'bg-amber-100 text-amber-800' :
                                                                            empSalaryType === 'WEEKLY' ? 'bg-purple-100 text-purple-800' :
                                                                                'bg-blue-100 text-blue-800'
                                                                        }`}>
                                                                        {empSalaryType}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                        {filteredEmployees.length === 0 && (
                                            <div className="p-4 text-gray-500 text-sm">No employees found</div>
                                        )}
                                    </div>
                                )}

                            </div>

                            {/* Cost to Company / Gross Salary Section (Stacked, Professional & Responsive) */}
                            <div className="space-y-3">
                                <div>
                                    <div className="flex items-center justify-between mb-2">
                                        <label className="block text-sm font-semibold text-gray-700">
                                            {salaryFrequency === 'HOURLY' ? 'Hourly Rate' :
                                                salaryFrequency === 'DAILY' ? 'Daily Wage / Rate' :
                                                    salaryFrequency === 'WEEKLY' ? 'Weekly Gross Salary' :
                                                        (formData.pr_deduction_basis === 'NET_SALARY' ? 'Net Monthly Salary' : 'Cost to Company (CTC) / Gross Salary')} <span className="text-red-500">*</span>
                                        </label>

                                        {definedSalaryType && !isChangingType && (
                                            <div className="flex items-center gap-2">
                                                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-purple-50 text-purple-700 border border-purple-200 text-xs font-bold uppercase tracking-wider shadow-2xs">
                                                    <span>{salaryFrequency === 'MONTHLY' ? '📅' : salaryFrequency === 'WEEKLY' ? '📅' : salaryFrequency === 'DAILY' ? '☀️' : '⏱️'}</span>
                                                    <span>{salaryFrequency.charAt(0) + salaryFrequency.slice(1).toLowerCase()} Salary</span>
                                                </span>
                                                <button
                                                    type="button"
                                                    onClick={() => setIsChangingType(true)}
                                                    className="text-xs text-purple-600 hover:text-purple-800 font-semibold underline cursor-pointer"
                                                >
                                                    Change Type
                                                </button>
                                            </div>
                                        )}
                                    </div>

                                    {/* Frequency Toggle Buttons: Shown if new employee (no defined type) OR user clicked 'Change Type' */}
                                    {(!definedSalaryType || isChangingType) && (
                                        <div className="space-y-1.5 mb-2">
                                            {isChangingType && (
                                                <div className="flex items-center justify-between text-xs text-gray-500 font-medium">
                                                    <span>Select new salary type for this employee:</span>
                                                    <button
                                                        type="button"
                                                        onClick={() => setIsChangingType(false)}
                                                        className="text-xs text-gray-400 hover:text-gray-600 cursor-pointer"
                                                    >
                                                        Cancel
                                                    </button>
                                                </div>
                                            )}
                                            <div className="flex flex-wrap gap-2">
                                                {[
                                                    { id: 'MONTHLY', label: 'Monthly', icon: '📅' },
                                                    { id: 'WEEKLY', label: 'Weekly', icon: '📅' },
                                                    { id: 'DAILY', label: 'Daily', icon: '☀️' },
                                                    { id: 'HOURLY', label: 'Hourly', icon: '⏱️' },
                                                ].map(item => (
                                                    <button
                                                        key={item.id}
                                                        type="button"
                                                        onClick={() => {
                                                            handleFrequencySwitch(item.id as any);
                                                            if (definedSalaryType) {
                                                                setDefinedSalaryType(item.id);
                                                                setIsChangingType(false);
                                                            }
                                                        }}
                                                        className={`px-4 py-2 rounded-xl font-semibold transition-all text-sm flex items-center gap-2 border cursor-pointer ${salaryFrequency === item.id
                                                            ? 'bg-purple-600 border-purple-600 text-white shadow-xs'
                                                            : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'
                                                            }`}
                                                    >
                                                        <span>{item.icon}</span>
                                                        <span>{item.label}</span>
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </div>

                                {/* Salary Amount Input (Full-Width, Stacked below Frequency Toggle) */}
                                <div>
                                    <div className="relative">
                                        <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400 font-bold text-base">₹</span>
                                        <input
                                            type="number"
                                            name="ctc"
                                            step="any"
                                            value={formData.ctc}
                                            onChange={handleChange}
                                            onWheel={(e) => e.currentTarget.blur()}
                                            onFocus={(e) => {
                                                if (e.target.value === '0') {
                                                    e.target.select();
                                                }
                                            }}
                                            placeholder={
                                                salaryFrequency === 'WEEKLY' ? 'Enter weekly salary amount' :
                                                    salaryFrequency === 'DAILY' ? 'Enter per day salary amount' :
                                                        salaryFrequency === 'HOURLY' ? 'Enter per hour rate' :
                                                            'Enter monthly CTC / Gross'
                                            }
                                            className="w-full pl-9 pr-4 py-2.5 bg-white border border-gray-300 rounded-xl focus:ring-2 focus:ring-purple-600 focus:border-transparent text-gray-800 font-semibold text-base shadow-2xs"
                                        />
                                    </div>
                                    <p className="text-xs text-gray-500 mt-1.5 flex items-center gap-1">
                                        <span className="text-purple-600 font-bold">ⓘ</span>
                                        <span>
                                            {salaryFrequency === 'WEEKLY' ? 'Enter weekly salary amount in Indian Rupees' :
                                                salaryFrequency === 'DAILY' ? 'Enter per day salary amount in Indian Rupees' :
                                                    salaryFrequency === 'HOURLY' ? `Enter per hour rate in Indian Rupees (${fullDayHours} hrs/day)` :
                                                        'Enter your monthly Cost to Company (CTC) amount in Indian Rupees'}
                                        </span>
                                    </p>
                                </div>

                                {/* Approximate Monthly Conversion Card (For Weekly) */}
                                {salaryFrequency === 'WEEKLY' && (
                                    <div className="bg-emerald-50/50 border border-emerald-200 rounded-xl p-4 space-y-3">
                                        <div className="flex justify-between items-center">
                                            <span className="text-sm font-bold text-gray-800 flex items-center gap-2">
                                                <span className="text-emerald-600 text-base">📊</span> Weekly Salary Conversion (Daily × 7 Basis)
                                            </span>
                                            <span className="text-xs font-semibold text-emerald-800 bg-emerald-100/90 px-3 py-0.5 rounded-full border border-emerald-200 flex items-center gap-1 shadow-2xs">
                                                ✓ Auto Calculated
                                            </span>
                                        </div>

                                        <div className="grid grid-cols-2 divide-x divide-emerald-200/70 text-center py-2.5 bg-white/80 rounded-xl border border-emerald-100 shadow-2xs">
                                            <div className="px-2">
                                                <span className="text-xs text-gray-600 block font-medium mb-1">Per Week Salary</span>
                                                <span className="text-2xl font-extrabold text-emerald-700 tabular-nums">
                                                    {formatCurrencyWithDecimals(parseFloat(formData.ctc) || 0)}
                                                </span>
                                            </div>
                                            <div className="px-2">
                                                <span className="text-xs text-gray-600 block font-medium mb-1">Approximate Monthly Salary</span>
                                                <span className="text-2xl font-extrabold text-emerald-900 tabular-nums">
                                                    {formatCurrency(Math.round(((parseFloat(formData.ctc) || 0) / 7) * 30))}
                                                </span>
                                            </div>
                                        </div>
                                    </div>
                                )}

                                {/* Approximate Monthly Conversion Card (For Daily) */}
                                {salaryFrequency === 'DAILY' && (
                                    <div className="bg-amber-50/50 border border-amber-200 rounded-xl p-4 space-y-3">
                                        <div className="flex justify-between items-center">
                                            <span className="text-sm font-bold text-gray-800 flex items-center gap-2">
                                                <span className="text-amber-600 text-base">☀️</span> Daily Salary Conversion (30 Days Basis)
                                            </span>
                                            <span className="text-xs font-semibold text-amber-800 bg-amber-100/90 px-3 py-0.5 rounded-full border border-amber-200 flex items-center gap-1 shadow-2xs">
                                                ✓ Auto Calculated
                                            </span>
                                        </div>

                                        <div className="grid grid-cols-2 divide-x divide-amber-200/70 text-center py-2.5 bg-white/80 rounded-xl border border-amber-100 shadow-2xs">
                                            <div className="px-2">
                                                <span className="text-xs text-gray-600 block font-medium mb-1">Per Day Salary</span>
                                                <span className="text-2xl font-extrabold text-amber-700 tabular-nums">
                                                    {formatCurrencyWithDecimals(parseFloat(formData.ctc) || 0)}
                                                </span>
                                            </div>
                                            <div className="px-2">
                                                <span className="text-xs text-gray-600 block font-medium mb-1">Approximate Monthly Salary</span>
                                                <span className="text-2xl font-extrabold text-amber-900 tabular-nums">
                                                    {formatCurrency((parseFloat(formData.ctc) || 0) * 30)}
                                                </span>
                                            </div>
                                        </div>
                                    </div>
                                )}

                                {/* Approximate Conversion Card (For Hourly) */}
                                {salaryFrequency === 'HOURLY' && (
                                    <div className="bg-blue-50/50 border border-blue-200 rounded-xl p-4 space-y-3">
                                        <div className="flex justify-between items-center">
                                            <span className="text-sm font-bold text-gray-800 flex items-center gap-2">
                                                <span className="text-blue-600 text-base">⏱️</span> Hourly Rate Conversion
                                            </span>
                                            <span className="text-xs font-semibold text-blue-800 bg-blue-100/90 px-3 py-0.5 rounded-full border border-blue-200 flex items-center gap-1 shadow-2xs">
                                                ✓ Auto Calculated
                                            </span>
                                        </div>

                                        <div className="grid grid-cols-2 divide-x divide-blue-200/70 text-center py-2.5 bg-white/80 rounded-xl border border-blue-100 shadow-2xs">
                                            <div className="px-2">
                                                <span className="text-xs text-gray-600 block font-medium mb-1">Per Hour Rate</span>
                                                <span className="text-2xl font-extrabold text-blue-700 tabular-nums">
                                                    {formatCurrencyWithDecimals(parseFloat(formData.ctc) || 0)}
                                                </span>
                                            </div>
                                            <div className="px-2">
                                                <span className="text-xs text-gray-600 block font-medium mb-1">Daily Equivalent ({fullDayHours} hrs/day)</span>
                                                <span className="text-2xl font-extrabold text-blue-900 tabular-nums">
                                                    {formatCurrencyWithDecimals((parseFloat(formData.ctc) || 0) * (fullDayHours))}
                                                </span>
                                            </div>
                                        </div>
                                    </div>
                                )}
                            </div>

                            {/* Optional Components Division Toggle */}
                            <div className="p-3.5 bg-white border border-gray-200 rounded-xl">
                                <div className="flex items-center justify-between">
                                    <label className="flex items-center gap-2.5 cursor-pointer font-bold text-sm text-gray-800">
                                        <input
                                            type="checkbox"
                                            checked={hasComponentsDivision}
                                            onChange={(e) => setHasComponentsDivision(e.target.checked)}
                                            className="w-4 h-4 text-purple-600 border-gray-300 rounded focus:ring-purple-500"
                                        />
                                        <span>Enable Salary Components Division</span>
                                    </label>
                                    <span className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full ${hasComponentsDivision ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-gray-100 text-gray-600 border border-gray-200'}`}>
                                        {hasComponentsDivision ? 'Components Active' : 'Flat Wage'}
                                    </span>
                                </div>
                            </div>

                            {/* Overtime (OT) Status & Rate (Mandatory Field) */}
                            <div className="p-4 bg-white border border-gray-200 rounded-xl shadow-xs space-y-3">
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-2">
                                        <Clock className="w-4 h-4 text-indigo-600" />
                                        <label className="font-bold text-sm text-gray-800">
                                            Overtime (OT) Status <span className="text-red-500">*</span>
                                        </label>
                                    </div>
                                    <span className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full ${formData.pr_ot_applicable === 'YES' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-amber-50 text-amber-700 border border-amber-200'}`}>
                                        {formData.pr_ot_applicable === 'YES' ? 'OT Assigned' : 'OT Not Assigned'}
                                    </span>
                                </div>

                                <div className="grid grid-cols-2 gap-3 pt-1">
                                    <button
                                        type="button"
                                        onClick={() => setFormData(prev => ({ ...prev, pr_ot_applicable: 'YES' }))}
                                        className={`py-2 px-3 text-xs font-semibold rounded-lg border text-center transition-all ${formData.pr_ot_applicable === 'YES'
                                            ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                                            : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
                                            }`}
                                    >
                                        ✓ OT Assigned
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setFormData(prev => ({ ...prev, pr_ot_applicable: 'NO', pr_ot_rate_per_hour: 0 }))}
                                        className={`py-2 px-3 text-xs font-semibold rounded-lg border text-center transition-all ${formData.pr_ot_applicable === 'NO'
                                            ? 'bg-gray-800 text-white border-gray-800 shadow-xs'
                                            : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
                                            }`}
                                    >
                                        ✗ Not Assigned
                                    </button>
                                </div>

                                {formData.pr_ot_applicable === 'YES' ? (
                                    <div className="mt-3 p-3 bg-indigo-50/60 border border-indigo-100 rounded-lg">
                                        <label className="block text-xs font-bold text-indigo-900 mb-1">
                                            Assigned OT Rate per Hour (₹) <span className="text-red-500">*</span>
                                        </label>
                                        <div className="relative">
                                            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm font-semibold">₹</span>
                                            <input
                                                type="number"
                                                step="0.01"
                                                min="0"
                                                value={formData.pr_ot_rate_per_hour || ''}
                                                onChange={(e) => setFormData(prev => ({ ...prev, pr_ot_rate_per_hour: parseFloat(e.target.value) || 0 }))}
                                                placeholder="e.g. 150.00"
                                                className="w-full pl-8 pr-3 py-2 text-sm bg-white border border-indigo-200 rounded-lg font-semibold text-gray-900 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                                                required
                                            />
                                        </div>
                                        <p className="text-[11px] text-indigo-700 mt-1.5">
                                            Calculation: OT Amount = OT Hours × ₹{Number(formData.pr_ot_rate_per_hour || 0).toFixed(2)}/hr
                                        </p>
                                    </div>
                                ) : (
                                    <div className="mt-2 p-2.5 bg-gray-50 border border-gray-200 rounded-lg text-xs font-medium text-gray-600 flex items-center gap-2">
                                        <span className="inline-block w-2 h-2 rounded-full bg-amber-500"></span>
                                        <span>{OT_NOT_ASSIGNED_MESSAGE} (OT Amount: ₹0.00)</span>
                                    </div>
                                )}
                            </div>

                            {/* Advanced Settings */}
                            <div className="border rounded-lg p-4">
                                <button
                                    type="button"
                                    onClick={() => setShowAdvanced(!showAdvanced)}
                                    className="w-full flex justify-between items-center font-semibold text-gray-700 mb-4"
                                >
                                    <span>Advanced Settings</span>
                                    <span>{showAdvanced ? 'Hide' : 'Show'} ^</span>
                                </button>

                                {showAdvanced && (
                                    <div className="space-y-4">
                                        {hasComponentsDivision && (
                                            <>
                                                {/* Component Percentages */}
                                                <div>
                                                    <div className="flex justify-between items-center mb-4">
                                                        <label className="text-sm font-bold text-gray-800">
                                                            Customize Components
                                                        </label>
                                                    </div>

                                                    <div className="grid grid-cols-12 gap-4 mb-4 pb-2 border-b border-gray-100 text-xs font-semibold text-gray-500 uppercase tracking-wider">
                                                        <div className="col-span-5">Component</div>
                                                        <div className="col-span-3 text-center">Percentage</div>
                                                        <div className="col-span-4 text-right">Amount</div>
                                                    </div>

                                                    <div className="flex items-center gap-3 mb-6">
                                                        <span className="text-xs font-semibold text-gray-500 uppercase">Input Mode:</span>
                                                        <div className="flex bg-gray-100 p-0.5 rounded-lg border border-gray-200">
                                                            <button
                                                                type="button"
                                                                onClick={() => setInputMode('PERCENTAGE')}
                                                                className={`px-3 py-1.5 text-xs font-bold rounded-md transition-all ${inputMode === 'PERCENTAGE' ? 'bg-indigo-600 text-white shadow-sm' : 'text-gray-600 hover:bg-gray-200'}`}
                                                            >
                                                                Percentage
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => setInputMode('AMOUNT')}
                                                                className={`px-3 py-1.5 text-xs font-bold rounded-md transition-all ${inputMode === 'AMOUNT' ? 'bg-indigo-600 text-white shadow-sm' : 'text-gray-600 hover:bg-gray-200'}`}
                                                            >
                                                                Amount
                                                            </button>
                                                        </div>
                                                    </div>

                                                    <div className="space-y-3">
                                                        {/* Basic Salary */}
                                                        <div className="grid grid-cols-12 gap-4 items-center group hover:bg-gray-50 p-2 -mx-2 rounded-lg transition-colors">
                                                            <div className="col-span-5 flex flex-col">
                                                                <span className="text-sm text-gray-800 font-semibold">Basic Salary</span>
                                                                <span className="text-[11px] text-gray-500 font-medium">(40% - 50% of CTC)</span>
                                                            </div>
                                                            <div className="col-span-3">
                                                                <div className="relative">
                                                                    <input
                                                                        type="number"
                                                                        min="0"
                                                                        max="100"
                                                                        step="any"
                                                                        name="pr_basic_percent"
                                                                        value={formData.pr_basic_percent}
                                                                        onChange={handleChange}
                                                                        disabled={inputMode === 'AMOUNT'}
                                                                        className={`w-full pr-7 px-2 py-1.5 border border-gray-200 rounded text-center text-sm font-semibold transition-all focus:ring-2 focus:ring-indigo-500 ${inputMode === 'AMOUNT' ? 'bg-gray-50 text-gray-400' : 'bg-white text-gray-800 shadow-sm'}`}
                                                                    />
                                                                    <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-xs font-bold">%</span>
                                                                </div>
                                                            </div>
                                                            <div className="col-span-4 relative">
                                                                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm font-bold">₹</span>
                                                                <input
                                                                    type="number"
                                                                    name="pr_basic_percent"
                                                                    value={Math.round(salaryBreakdown.components.basic)}
                                                                    onChange={handleAmountChange}
                                                                    disabled={inputMode === 'PERCENTAGE'}
                                                                    className={`w-full pl-7 pr-2 py-1.5 border border-gray-200 rounded text-right text-sm font-semibold transition-all focus:ring-2 focus:ring-indigo-500 ${inputMode === 'PERCENTAGE' ? 'bg-transparent border-transparent text-gray-800' : 'bg-white text-gray-800 shadow-sm'}`}
                                                                />
                                                            </div>
                                                        </div>

                                                        {/* HRA */}
                                                        <div className="grid grid-cols-12 gap-4 items-center group hover:bg-gray-50 p-2 -mx-2 rounded-lg transition-colors">
                                                            <div className="col-span-5 flex flex-col">
                                                                <span className="text-sm text-gray-800 font-semibold">HRA</span>
                                                                <span className="text-[11px] text-gray-500 font-medium">(40% - 50% of Basic Salary)</span>
                                                            </div>
                                                            <div className="col-span-3">
                                                                <div className="relative">
                                                                    <input
                                                                        type="number"
                                                                        min="0"
                                                                        max="100"
                                                                        step="any"
                                                                        name="pr_hra_percent"
                                                                        value={formData.pr_hra_percent}
                                                                        onChange={handleChange}
                                                                        disabled={inputMode === 'AMOUNT'}
                                                                        className={`w-full pr-7 px-2 py-1.5 border border-gray-200 rounded text-center text-sm font-semibold transition-all focus:ring-2 focus:ring-indigo-500 ${inputMode === 'AMOUNT' ? 'bg-gray-50 text-gray-400' : 'bg-white text-gray-800 shadow-sm'}`}
                                                                    />
                                                                    <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-xs font-bold">%</span>
                                                                </div>
                                                            </div>
                                                            <div className="col-span-4 relative">
                                                                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm font-bold">₹</span>
                                                                <input
                                                                    type="number"
                                                                    name="pr_hra_percent"
                                                                    value={Math.round(salaryBreakdown.components.hra)}
                                                                    onChange={handleAmountChange}
                                                                    disabled={inputMode === 'PERCENTAGE'}
                                                                    className={`w-full pl-7 pr-2 py-1.5 border border-gray-200 rounded text-right text-sm font-semibold transition-all focus:ring-2 focus:ring-indigo-500 ${inputMode === 'PERCENTAGE' ? 'bg-transparent border-transparent text-gray-800' : 'bg-white text-gray-800 shadow-sm'}`}
                                                                />
                                                            </div>
                                                        </div>

                                                        {/* Conveyance - LTA */}
                                                        <div className="grid grid-cols-12 gap-4 items-center group hover:bg-gray-50 p-2 -mx-2 rounded-lg transition-colors">
                                                            <div className="col-span-5 flex flex-col">
                                                                <span className="text-sm text-gray-800 font-semibold">Conveyance - LTA</span>
                                                                <span className="text-[11px] text-gray-500 font-medium">(5% of Basic, Max ₹1,600/month & ₹19,200/year)</span>
                                                            </div>
                                                            <div className="col-span-3">
                                                                <div className="relative">
                                                                    <input
                                                                        type="number"
                                                                        min="0"
                                                                        max="100"
                                                                        step="any"
                                                                        name="pr_conveyance_percent"
                                                                        value={formData.pr_conveyance_percent ?? 5}
                                                                        onChange={handleChange}
                                                                        disabled={inputMode === 'AMOUNT'}
                                                                        className={`w-full pr-7 px-2 py-1.5 border border-gray-200 rounded text-center text-sm font-semibold transition-all focus:ring-2 focus:ring-indigo-500 ${inputMode === 'AMOUNT' ? 'bg-gray-50 text-gray-400' : 'bg-white text-gray-800 shadow-sm'}`}
                                                                    />
                                                                    <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-xs font-bold">%</span>
                                                                </div>
                                                            </div>
                                                            <div className="col-span-4 relative">
                                                                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm font-bold">₹</span>
                                                                <input
                                                                    type="number"
                                                                    name="pr_conveyance_percent"
                                                                    max="1600"
                                                                    value={Math.round(salaryBreakdown.components.conveyance)}
                                                                    onChange={handleAmountChange}
                                                                    disabled={inputMode === 'PERCENTAGE'}
                                                                    className={`w-full pl-7 pr-2 py-1.5 border border-gray-200 rounded text-right text-sm font-semibold transition-all focus:ring-2 focus:ring-indigo-500 ${inputMode === 'PERCENTAGE' ? 'bg-transparent border-transparent text-gray-800' : 'bg-white text-gray-800 shadow-sm'} ${Math.round(salaryBreakdown.components.conveyance) >= 1600 ? 'border-amber-400 text-amber-700 font-bold' : ''}`}
                                                                />
                                                            </div>
                                                        </div>

                                                        {/* Medical / Other Allowance */}
                                                        <div className="grid grid-cols-12 gap-4 items-center group hover:bg-gray-50 p-2 -mx-2 rounded-lg transition-colors">
                                                            <div className="col-span-5 flex flex-col">
                                                                <span className="text-sm text-gray-800 font-semibold">Medical / Other Allowance</span>
                                                                <span className="text-[11px] text-gray-500 font-medium">(5% of Basic Salary)</span>
                                                            </div>
                                                            <div className="col-span-3">
                                                                <div className="relative">
                                                                    <input
                                                                        type="number"
                                                                        min="0"
                                                                        max="100"
                                                                        step="any"
                                                                        name="pr_medical_percent"
                                                                        value={formData.pr_medical_percent ?? 5}
                                                                        onChange={handleChange}
                                                                        disabled={inputMode === 'AMOUNT'}
                                                                        className={`w-full pr-7 px-2 py-1.5 border border-gray-200 rounded text-center text-sm font-semibold transition-all focus:ring-2 focus:ring-indigo-500 ${inputMode === 'AMOUNT' ? 'bg-gray-50 text-gray-400' : 'bg-white text-gray-800 shadow-sm'}`}
                                                                    />
                                                                    <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-xs font-bold">%</span>
                                                                </div>
                                                            </div>
                                                            <div className="col-span-4 relative">
                                                                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm font-bold">₹</span>
                                                                <input
                                                                    type="number"
                                                                    name="pr_medical_percent"
                                                                    value={Math.round(salaryBreakdown.components.medical ?? salaryBreakdown.components.lta)}
                                                                    onChange={handleAmountChange}
                                                                    disabled={inputMode === 'PERCENTAGE'}
                                                                    className={`w-full pl-7 pr-2 py-1.5 border border-gray-200 rounded text-right text-sm font-semibold transition-all focus:ring-2 focus:ring-indigo-500 ${inputMode === 'PERCENTAGE' ? 'bg-transparent border-transparent text-gray-800' : 'bg-white text-gray-800 shadow-sm'}`}
                                                                />
                                                            </div>
                                                        </div>

                                                        {/* Special Allowance (Auto-calculated) */}
                                                        <div className="grid grid-cols-12 gap-4 items-center group hover:bg-gray-50 p-2 -mx-2 rounded-lg transition-colors">
                                                            <div className="col-span-5 flex flex-col">
                                                                <span className="text-sm text-indigo-900 font-bold flex items-center gap-1.5">
                                                                    Special Allowance
                                                                    <span className="text-[10px] px-1.5 py-0.5 bg-indigo-100 text-indigo-700 rounded-full font-bold">Auto</span>
                                                                </span>
                                                                <span className="text-[11px] text-indigo-600 font-medium">CTC - (Basic + HRA + Conveyance + Medical)</span>
                                                            </div>
                                                            <div className="col-span-3">
                                                                <div className="relative">
                                                                    <input
                                                                        type="text"
                                                                        readOnly
                                                                        disabled
                                                                        value={salaryBreakdown.grossSalaryMonthly > 0 ? (Math.round((salaryBreakdown.components.specialAllowance / salaryBreakdown.grossSalaryMonthly) * 100 * 100) % 100 === 0 ? Math.round((salaryBreakdown.components.specialAllowance / salaryBreakdown.grossSalaryMonthly) * 100) : parseFloat(((salaryBreakdown.components.specialAllowance / salaryBreakdown.grossSalaryMonthly) * 100).toFixed(2))) : 0}
                                                                        className="w-full pr-7 px-2 py-1.5 border border-dashed border-indigo-200 rounded text-center text-sm font-bold bg-indigo-50/50 text-indigo-700 cursor-not-allowed shadow-2xs"
                                                                        title="Automatically calculated: Gross CTC minus (Basic + HRA + Conveyance + Medical)"
                                                                    />
                                                                    <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-xs font-bold">%</span>
                                                                </div>
                                                            </div>
                                                            <div className="col-span-4 relative">
                                                                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-indigo-500 text-sm font-bold">₹</span>
                                                                <input
                                                                    type="number"
                                                                    readOnly
                                                                    disabled
                                                                    value={Math.round(salaryBreakdown.components.specialAllowance)}
                                                                    className="w-full pl-7 pr-2 py-1.5 border border-dashed border-indigo-200 rounded text-right text-sm font-bold bg-indigo-50/50 text-indigo-700 cursor-not-allowed shadow-2xs"
                                                                    title="Automatically calculated: Gross CTC minus (Basic + HRA + Conveyance + Medical)"
                                                                />
                                                            </div>
                                                        </div>
                                                    </div>
                                                </div>

                                                {/* Deduction Calculation Basis (EPF & ESI) */}
                                                <div className="pt-2 border-t border-gray-100">
                                                    <label className="block text-sm font-medium text-gray-700 mb-2">Deduction Calculation Basis (EPF & ESI)</label>
                                                    <div className="flex gap-2">
                                                        <button
                                                            type="button"
                                                            onClick={() => setFormData(prev => ({
                                                                ...prev,
                                                                pr_deduction_basis: 'TOTAL_SALARY',
                                                                pr_pf_include_attendance: 0,
                                                                pr_esi_include_attendance: 0
                                                            }))}
                                                            className={`px-4 py-2 rounded-lg font-medium transition-colors ${formData.pr_deduction_basis === 'TOTAL_SALARY' ? 'bg-purple-600 text-white shadow-sm' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}
                                                        >
                                                            Total Salary (Gross Based)
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => setFormData(prev => ({
                                                                ...prev,
                                                                pr_deduction_basis: 'NET_SALARY',
                                                                pr_pf_include_attendance: 1,
                                                                pr_esi_include_attendance: 1
                                                            }))}
                                                            className={`px-4 py-2 rounded-lg font-medium transition-colors ${formData.pr_deduction_basis === 'NET_SALARY' ? 'bg-purple-600 text-white shadow-sm' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}
                                                        >
                                                            Net Salary (Leave / Attendance Based)
                                                        </button>
                                                    </div>
                                                    <p className="text-xs text-gray-500 mt-2 mb-4">
                                                        {formData.pr_deduction_basis === 'TOTAL_SALARY'
                                                            ? 'Total Salary Based: EPF & ESI are deducted as fixed amounts from the full monthly salary, even if leave is taken.'
                                                            : 'Net Salary Based: EPF & ESI are calculated and deducted from the actual earned salary after deducting leave (e.g. from ₹22,000 for days worked).'}
                                                    </p>
                                                </div>

                                                {/* EPF/ESI */}
                                                <div className="space-y-2">
                                                    <label className="flex items-center space-x-2">
                                                        <input
                                                            type="checkbox"
                                                            checked={epfApplicable}
                                                            onChange={(e) => {
                                                                const checked = e.target.checked;
                                                                setEpfApplicable(checked);
                                                                if (!checked) {
                                                                    setFormData(prev => ({ ...prev, pr_pf_amount: 0, pr_pf_percent: 0 }));
                                                                } else {
                                                                    setFormData(prev => ({
                                                                        ...prev,
                                                                        pr_pf_percent: 12,
                                                                        pr_pf_amount: 1800,
                                                                        pr_pf_include_attendance: prev.pr_deduction_basis === 'TOTAL_SALARY' ? 0 : 1
                                                                    }));
                                                                }
                                                            }}
                                                            className="w-4 h-4 text-purple-600 border-gray-300 rounded focus:ring-purple-500"
                                                        />
                                                        <span className="text-sm font-medium text-gray-700">EPF Applicable</span>
                                                    </label>

                                                    {epfApplicable && (
                                                        <div className="ml-6 space-y-2">
                                                            {formData.pr_deduction_basis !== 'TOTAL_SALARY' && (
                                                                <label className="flex items-center space-x-2">
                                                                    <input
                                                                        type="checkbox"
                                                                        checked={formData.pr_pf_include_attendance !== 0}
                                                                        onChange={(e) => {
                                                                            const checked = e.target.checked;
                                                                            setFormData(prev => ({
                                                                                ...prev,
                                                                                pr_pf_include_attendance: checked ? 1 : 0
                                                                            }));
                                                                        }}
                                                                        className="w-4 h-4 text-purple-600 border-gray-300 rounded focus:ring-purple-500"
                                                                    />
                                                                    <span className="text-sm font-medium text-gray-700">Include Attendance</span>
                                                                </label>
                                                            )}

                                                            <div className="grid grid-cols-12 gap-4 items-center group hover:bg-gray-50 p-2 -mx-2 rounded-lg transition-colors mt-2">
                                                                <div className="col-span-5 text-sm text-gray-700 font-medium">EPF Contribution</div>
                                                                <div className="col-span-3 relative">
                                                                    <input
                                                                        type="number"
                                                                        min="0"
                                                                        max="100"
                                                                        step="0.01"
                                                                        name="pr_pf_percent"
                                                                        value={formData.pr_pf_percent !== undefined && formData.pr_pf_percent !== null ? formData.pr_pf_percent : 12}
                                                                        onChange={handleChange}
                                                                        onBlur={handlePfPercentBlur}
                                                                        disabled={inputMode === 'AMOUNT'}
                                                                        className={`w-full px-2 py-1.5 border border-gray-200 rounded text-center text-sm font-semibold transition-all focus:ring-2 focus:ring-purple-500 ${inputMode === 'AMOUNT' ? 'bg-gray-50 text-gray-400' : 'bg-white text-gray-800 shadow-sm'}`}
                                                                    />
                                                                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-xs font-bold">%</span>
                                                                </div>
                                                                <div className="col-span-4 relative">
                                                                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm font-bold">₹</span>
                                                                    <input
                                                                        type="number"
                                                                        name="pr_pf_amount"
                                                                        value={inputMode === 'PERCENTAGE' ? Math.min(1800, Math.round(salaryBreakdown.deductions.epfEmployee)) : formData.pr_pf_amount}
                                                                        onChange={handleChange}
                                                                        onBlur={handlePfAmountBlur}
                                                                        disabled={inputMode === 'PERCENTAGE'}
                                                                        max="1800"
                                                                        className={`w-full pl-7 pr-2 py-1.5 border border-gray-200 rounded text-right text-sm font-semibold transition-all focus:ring-2 focus:ring-purple-500 ${inputMode === 'PERCENTAGE' ? 'bg-transparent border-transparent text-gray-800' : 'bg-white text-gray-800 shadow-sm'} ${(inputMode === 'PERCENTAGE' ? Math.round(salaryBreakdown.deductions.epfEmployee) : Number(formData.pr_pf_amount)) >= 1800 ? 'border-amber-400 text-amber-700' : ''}`}
                                                                    />
                                                                </div>
                                                            </div>

                                                            {(inputMode === 'PERCENTAGE' ? Math.round(salaryBreakdown.deductions.epfEmployee) : Number(formData.pr_pf_amount)) >= 1800 && (
                                                                <div className="text-xs text-amber-800 font-medium bg-amber-50 p-2 rounded-lg border border-amber-200 flex items-center gap-1.5 max-w-sm shadow-xs">
                                                                    <svg className="w-4 h-4 text-amber-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                                                                    </svg>
                                                                    <span>Note: Statutory EPF contribution cannot exceed ₹1,800/month.</span>
                                                                </div>
                                                            )}

                                                            {formData.pr_deduction_basis === 'TOTAL_SALARY' ? (
                                                                <div className="text-xs text-purple-600 font-medium bg-purple-50 p-2 rounded-lg border border-purple-100 max-w-sm">
                                                                    EPF will be deducted as a full flat monthly amount from Gross Salary, ignoring attendance.
                                                                </div>
                                                            ) : formData.pr_pf_include_attendance !== 0 ? (
                                                                <div className="text-xs text-purple-600 font-medium bg-purple-50 p-2 rounded-lg border border-purple-100 max-w-sm">
                                                                    EPF will be pro-rated based on attendance (present days).
                                                                </div>
                                                            ) : (
                                                                <div className="text-xs text-purple-600 font-medium bg-purple-50 p-2 rounded-lg border border-purple-100 max-w-sm">
                                                                    EPF will be deducted as a full flat monthly amount, ignoring attendance.
                                                                </div>
                                                            )}
                                                        </div>
                                                    )}

                                                    {(() => {
                                                        const companyEsiLimit = parseFloat(String(currentCompany?.pr_esi_limit ?? '')) || 0;
                                                        const isEsiEligible = companyEsiLimit > 0 && salaryBreakdown.grossSalaryMonthly <= companyEsiLimit;
                                                        if (!isEsiEligible) {
                                                            return (
                                                                <div className="text-xs text-amber-700 bg-amber-50 p-2 rounded-lg border border-amber-200 max-w-md flex items-start gap-1.5">
                                                                    <span className="font-semibold">Note:</span>
                                                                    <span>
                                                                        {companyEsiLimit <= 0
                                                                            ? 'ESI is not applicable because ESI Limit Amount is not configured in Company Settings.'
                                                                            : `ESI is not applicable because Monthly Gross Salary (₹${Math.round(salaryBreakdown.grossSalaryMonthly).toLocaleString('en-IN')}) exceeds the company ESI limit (₹${companyEsiLimit.toLocaleString('en-IN')}).`}
                                                                    </span>
                                                                </div>
                                                            );
                                                        }
                                                        return (
                                                        <>
                                                            <label className="flex items-center space-x-2">
                                                                <input
                                                                    type="checkbox"
                                                                    checked={esiApplicable}
                                                                    onChange={(e) => {
                                                                        const checked = e.target.checked;
                                                                        setEsiApplicable(checked);
                                                                        if (checked) {
                                                                            setFormData(prev => ({
                                                                                ...prev,
                                                                                pr_esi_include_attendance: prev.pr_deduction_basis === 'TOTAL_SALARY' ? 0 : 1
                                                                            }));
                                                                        }
                                                                    }}
                                                                    className="w-4 h-4 text-purple-600 border-gray-300 rounded focus:ring-purple-500"
                                                                />
                                                                <span className="text-sm font-medium text-gray-700">ESI Applicable</span>
                                                            </label>
                                                            {esiApplicable && (
                                                        <div className="ml-6 space-y-2">
                                                            {formData.pr_deduction_basis !== 'TOTAL_SALARY' && (
                                                                <label className="flex items-center space-x-2">
                                                                    <input
                                                                        type="checkbox"
                                                                        checked={formData.pr_esi_include_attendance !== 0}
                                                                        onChange={(e) => {
                                                                            const checked = e.target.checked;
                                                                            setFormData(prev => ({
                                                                                ...prev,
                                                                                pr_esi_include_attendance: checked ? 1 : 0
                                                                            }));
                                                                        }}
                                                                        className="w-4 h-4 text-purple-600 border-gray-300 rounded focus:ring-purple-500"
                                                                    />
                                                                    <span className="text-sm font-medium text-gray-700">Include Attendance</span>
                                                                </label>
                                                            )}

                                                            <div className="grid grid-cols-12 gap-4 items-center group hover:bg-gray-50 p-2 -mx-2 rounded-lg transition-colors mt-2">
                                                                <div className="col-span-5 text-sm text-gray-700 font-medium">ESI Contribution</div>
                                                                <div className="col-span-3 relative">
                                                                    <input
                                                                        type="number"
                                                                        min="0"
                                                                        max="100"
                                                                        step="0.01"
                                                                        name="pr_esi_percent"
                                                                        value={formData.pr_esi_percent}
                                                                        onChange={handleChange}
                                                                        disabled={inputMode === 'AMOUNT'}
                                                                        className={`w-full px-2 py-1.5 border border-gray-200 rounded text-center text-sm font-semibold transition-all focus:ring-2 focus:ring-purple-500 ${inputMode === 'AMOUNT' ? 'bg-gray-50 text-gray-400' : 'bg-white text-gray-800 shadow-sm'}`}
                                                                    />
                                                                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-xs font-bold">%</span>
                                                                </div>
                                                                <div className="col-span-4 relative">
                                                                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm font-bold">₹</span>
                                                                    <input
                                                                        type="number"
                                                                        value={Math.round(salaryBreakdown.deductions.esiEmployee)}
                                                                        disabled={true}
                                                                        className={`w-full pl-7 pr-2 py-1.5 border border-gray-200 rounded text-right text-sm font-semibold transition-all bg-transparent border-transparent text-gray-800`}
                                                                    />
                                                                </div>
                                                            </div>

                                                            {formData.pr_deduction_basis === 'TOTAL_SALARY' ? (
                                                                <div className="text-xs text-purple-600 font-medium bg-purple-50 p-2 rounded-lg border border-purple-100 max-w-sm">
                                                                    ESI will be calculated on the full monthly Gross Salary, ignoring attendance.
                                                                </div>
                                                            ) : formData.pr_esi_include_attendance !== 0 ? (
                                                                <div className="text-xs text-purple-600 font-medium bg-purple-50 p-2 rounded-lg border border-purple-100 max-w-sm">
                                                                    ESI will be calculated on pro-rated Gross Salary based on attendance.
                                                                </div>
                                                            ) : (
                                                                <div className="text-xs text-purple-600 font-medium bg-purple-50 p-2 rounded-lg border border-purple-100 max-w-sm">
                                                                    ESI will be calculated on the full monthly Gross Salary, ignoring attendance.
                                                                </div>
                                                            )}
                                                        </div>
                                                    )}
                                                        </>
                                                        );
                                                    })()}
                                                </div>

                                                {/* Professional Tax */}
                                                <div>
                                                    <label className="block text-sm font-medium text-gray-700 mb-2">
                                                        Professional Tax (Monthly)
                                                    </label>
                                                    <input
                                                        type="number"
                                                        name="pr_professional_tax"
                                                        value={formData.pr_professional_tax}
                                                        onChange={handleChange}
                                                        onFocus={handleFocusZero}
                                                        onBlur={handleBlurZero}
                                                        step="0.01"
                                                        className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 text-gray-700"
                                                    />
                                                </div>

                                                {/* TDS (Monthly) */}
                                                <div>
                                                    <label className="block text-sm font-medium text-gray-700 mb-2">
                                                        TDS (Monthly)
                                                    </label>
                                                    <input
                                                        type="number"
                                                        name="pr_tds"
                                                        value={formData.pr_tds}
                                                        onChange={handleChange}
                                                        onFocus={handleFocusZero}
                                                        onBlur={handleBlurZero}
                                                        step="0.01"
                                                        className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 text-gray-700"
                                                    />
                                                </div>
                                            </>
                                        )}

                                        {/* Effective Dates */}
                                        <div className="grid grid-cols-2 gap-4 max-w-xl">
                                            <div>
                                                <label className="block text-sm font-medium text-gray-700 mb-2">
                                                    Effective From
                                                </label>
                                                <input
                                                    type="date"
                                                    name="pr_effective_from"
                                                    min="1900-01-01"
                                                    max="9999-12-31"
                                                    value={formData.pr_effective_from}
                                                    onChange={handleChange}
                                                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 text-gray-700"
                                                />
                                            </div>
                                            <div>
                                                <label className="block text-sm font-medium text-gray-700 mb-2">
                                                    Effective To
                                                </label>
                                                <input
                                                    type="date"
                                                    name="pr_effective_to"
                                                    min="1900-01-01"
                                                    max="9999-12-31"
                                                    value={formData.pr_effective_to}
                                                    onChange={handleChange}
                                                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 text-gray-700"
                                                />
                                            </div>
                                        </div>
                                    </div>
                                )}
                            </div>

                            {/* Save Button */}
                            {hasPermission('SALARY_STRUCTURE', 'create') || hasPermission('SALARY_STRUCTURE', 'edit') ? (
                                <button
                                    type="button"
                                    onClick={handleSubmit}
                                    disabled={loading}
                                    className="w-full px-6 py-3 bg-linear-to-r from-purple-600 to-blue-600 text-white rounded-lg font-semibold hover:from-purple-700 hover:to-blue-700 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    {loading ? 'Saving...' : 'Save Salary Structure'}
                                </button>
                            ) : (
                                <div className="w-full px-6 py-3 bg-gray-100 border border-gray-200 text-gray-400 rounded-lg font-bold text-center cursor-not-allowed">
                                    READ ONLY
                                </div>
                            )}
                        </div>

                        {/* Right Panel - Calculation Results */}
                        <div className="bg-gray-50 rounded-lg p-6">
                            <h2 className="text-xl font-bold text-gray-800 mb-4">
                                Salary Breakdown
                            </h2>

                            {/* Net Salary Overview */}
                            <div className="bg-green-50 border border-green-200 rounded-lg p-4 mb-6">
                                <div className="flex justify-between items-center mb-2">
                                    <span className="text-sm text-gray-600">Net Annual Equivalent</span>
                                    <span className="text-lg font-bold text-green-600">
                                        {formatCurrency(salaryBreakdown.netAnnual)}
                                    </span>
                                </div>
                                <div className="flex justify-between items-center">
                                    <span className="text-sm text-gray-600">
                                        Net {salaryFrequency === 'MONTHLY' ? 'Monthly' : salaryFrequency.charAt(0) + salaryFrequency.slice(1).toLowerCase()} Salary
                                    </span>
                                    <span className="text-lg font-bold text-green-600">
                                        {formatFreqCurrency(salaryBreakdown.netMonthly)}
                                    </span>
                                </div>
                            </div>

                            {/* Earnings */}
                            <div className="mb-6">
                                <div className="flex justify-between items-center mb-3">
                                    <h3 className="font-semibold text-gray-700">Earnings</h3>
                                    {salaryFrequency !== 'MONTHLY' && (
                                        <span className="text-xs text-purple-700 font-semibold bg-purple-50 px-2 py-0.5 rounded border border-purple-100">Rate in {salaryFrequency.toLowerCase()}</span>
                                    )}
                                </div>
                                <div className="space-y-2">
                                    {hasComponentsDivision ? (
                                        <>
                                            <div className="flex justify-between">
                                                <span className="text-sm text-gray-600">Basic Salary</span>
                                                <span className="text-sm font-medium text-black">{formatFreqCurrency(salaryBreakdown.grossSalaryMonthly * formData.pr_basic_percent / 100)}</span>
                                            </div>
                                            <div className="flex justify-between">
                                                <span className="text-sm text-gray-600">HRA</span>
                                                <span className="text-sm font-medium text-black">{formatFreqCurrency((salaryBreakdown.grossSalaryMonthly * formData.pr_basic_percent / 100) * formData.pr_hra_percent / 100)}</span>
                                            </div>
                                            <div className="flex justify-between">
                                                <span className="text-sm text-gray-600">Conveyance / Travel Allowance</span>
                                                <span className="text-sm font-medium text-black">{formatFreqCurrency(Math.min(1600, (salaryBreakdown.grossSalaryMonthly * formData.pr_basic_percent / 100) * (formData.pr_conveyance_percent ?? 5) / 100))}</span>
                                            </div>
                                            <div className="flex justify-between">
                                                <span className="text-sm text-gray-600">Medical / Other Allowance</span>
                                                <span className="text-sm font-medium text-black">{formatFreqCurrency((salaryBreakdown.grossSalaryMonthly * formData.pr_basic_percent / 100) * (formData.pr_medical_percent ?? 5) / 100)}</span>
                                            </div>
                                            <div className="flex justify-between">
                                                <span className="text-sm text-gray-600">Special Allowance</span>
                                                <span className="text-sm font-medium text-black">{formatFreqCurrency(salaryBreakdown.components.specialAllowance / (isMonthly ? 1 : 12))}</span>
                                            </div>
                                        </>
                                    ) : (
                                        <div className="flex justify-between text-sm py-1">
                                            <span className="text-gray-600">Consolidated Wage</span>
                                            <span className="font-semibold text-black">{formatFreqCurrency(salaryBreakdown.grossSalaryMonthly)}</span>
                                        </div>
                                    )}
                                    <div className="flex justify-between pt-2 border-t border-gray-300">
                                        <span className="font-semibold text-gray-700">Gross Salary</span>
                                        <span className="font-semibold text-black">{formatFreqCurrency(salaryBreakdown.grossSalaryMonthly)}</span>
                                    </div>
                                </div>
                            </div>

                            {/* Deductions */}
                            <div className="mb-6">
                                <h3 className="font-semibold text-gray-700 mb-3">Deductions</h3>
                                <div className="space-y-2">
                                    {!hasComponentsDivision ? (
                                        <div className="flex justify-between text-sm py-1">
                                            <span className="text-gray-500">Statutory Deductions</span>
                                            <span className="font-semibold text-gray-700">₹0</span>
                                        </div>
                                    ) : (
                                        <>
                                            {epfApplicable && (
                                                <>
                                                    <div className="flex justify-between text-sm">
                                                        <span className="text-gray-600">EPF (Employee)</span>
                                                        <span className="text-red-600">-{formatFreqCurrency(salaryBreakdown.deductions.epfEmployee / (isMonthly ? 1 : 12))}</span>
                                                    </div>
                                                    <div className="flex justify-between text-sm">
                                                        <span className="text-gray-600">EPF (Employer)</span>
                                                        <span className="text-green-600">+{formatFreqCurrency(salaryBreakdown.deductions.epfEmployer / (isMonthly ? 1 : 12))}</span>
                                                    </div>
                                                </>
                                            )}
                                            {esiApplicable && (parseFloat(String(companies.find(c => String(c.pr_company_id) === String(selectedCompanyId))?.pr_esi_limit ?? '')) || 0) > 0 && salaryBreakdown.grossSalaryMonthly <= (parseFloat(String(companies.find(c => String(c.pr_company_id) === String(selectedCompanyId))?.pr_esi_limit ?? '')) || 0) && (
                                                <>
                                                    <div className="flex justify-between text-sm">
                                                        <span className="text-gray-600">ESI (Employee)</span>
                                                        <span className="text-red-600">-{formatFreqCurrency(salaryBreakdown.deductions.esiEmployee / (isMonthly ? 1 : 12))}</span>
                                                    </div>
                                                    <div className="flex justify-between text-sm">
                                                        <span className="text-gray-600">ESI (Employer)</span>
                                                        <span className="text-green-600">+{formatFreqCurrency(salaryBreakdown.deductions.esiEmployer / (isMonthly ? 1 : 12))}</span>
                                                    </div>
                                                </>
                                            )}
                                            {formData.pr_professional_tax > 0 && (
                                                <div className="flex justify-between text-sm">
                                                    <span className="text-gray-600">Professional Tax</span>
                                                    <span className="text-red-600">-{formatFreqCurrency(salaryBreakdown.deductions.professionalTax / (isMonthly ? 1 : 12))}</span>
                                                </div>
                                            )}
                                            {salaryBreakdown.deductions.incomeTax > 0 && (
                                                <div className="flex justify-between text-sm">
                                                    <span className="text-gray-600">Income Tax</span>
                                                    <span className="text-red-600">-{formatFreqCurrency(salaryBreakdown.deductions.incomeTax / (isMonthly ? 1 : 12))}</span>
                                                </div>
                                            )}
                                        </>
                                    )}
                                    <div className="flex justify-between pt-2 border-t border-gray-300">
                                        <span className="font-semibold text-gray-700">Total Deductions</span>
                                        <span className={`font-semibold ${hasComponentsDivision ? 'text-red-600' : 'text-gray-500'}`}>
                                            -{formatFreqCurrency(salaryBreakdown.totalDeductions / (isMonthly ? 1 : 12))}
                                        </span>
                                    </div>
                                </div>
                            </div>
                            {/* Cost to Company */}
                            <div>
                                <h3 className="font-semibold text-gray-700 mb-3">Cost to Company Breakup</h3>
                                <div className="space-y-2">
                                    <div className="flex justify-between text-sm">
                                        <span className="text-gray-600">Gross Salary</span>
                                        <span className="font-medium text-black">{formatCurrency(salaryBreakdown.grossSalary)}</span>
                                    </div>
                                    {epfApplicable && (
                                        <div className="flex justify-between text-sm">
                                            <span className="text-gray-600">Employer EPF Contribution</span>
                                            <span className="font-medium text-black">{formatCurrency(salaryBreakdown.deductions.epfEmployer)}</span>
                                        </div>
                                    )}
                                    {esiApplicable && salaryBreakdown.grossSalaryMonthly <= (companies.find(c => String(c.pr_company_id) === String(selectedCompanyId))?.pr_esi_limit ?? 21000) && (
                                        <div className="flex justify-between text-sm">
                                            <span className="text-gray-600">Employer ESI Contribution</span>
                                            <span className="font-medium text-black">{formatCurrency(salaryBreakdown.deductions.esiEmployer)}</span>
                                        </div>
                                    )}
                                </div>
                            </div>

                            {/* Overtime (OT) Summary */}
                            <div className="mt-6 pt-4 border-t border-gray-200">
                                <h3 className="font-semibold text-gray-700 mb-2 flex items-center justify-between text-sm">
                                    <span>Overtime (OT) Status</span>
                                    <span className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${formData.pr_ot_applicable === 'YES' ? 'bg-emerald-100 text-emerald-800' : 'bg-gray-100 text-gray-600'}`}>
                                        {formData.pr_ot_applicable === 'YES' ? 'Assigned' : 'Not Assigned'}
                                    </span>
                                </h3>
                                {formData.pr_ot_applicable === 'YES' ? (
                                    <div className="p-2.5 bg-indigo-50/50 rounded-lg border border-indigo-100 text-xs space-y-1">
                                        <div className="flex justify-between">
                                            <span className="text-gray-600">Assigned OT Rate:</span>
                                            <span className="font-bold text-indigo-900">₹{Number(formData.pr_ot_rate_per_hour || 0).toFixed(2)} / hr</span>
                                        </div>
                                        <div className="text-[11px] text-gray-500">
                                            Formula: OT Amount = OT Hours × ₹{Number(formData.pr_ot_rate_per_hour || 0).toFixed(2)}
                                        </div>
                                    </div>
                                ) : (
                                    <div className="p-2.5 bg-gray-50 rounded-lg border border-gray-200 text-xs text-gray-600">
                                        {OT_NOT_ASSIGNED_MESSAGE} (OT: ₹0.00)
                                    </div>
                                )}
                            </div>

                            {/* Tax Info Card */}
                            <div className="mt-8 bg-blue-50/50 border border-blue-100 rounded-lg p-4">
                                <h4 className="flex items-center gap-2 text-blue-800 font-semibold text-sm mb-2">
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                                    </svg>
                                    Tax Logic (Budget 2025-26)
                                </h4>
                                <ul className="text-xs text-blue-700 space-y-1.5 list-disc list-inside">
                                    <li>Standard Deduction of {formatCurrency(75000)} applied.</li>
                                    {formData.pr_tax_regime === 'NEW' ? (
                                        <>
                                            <li>Slabs: 0-4L: Nil, 4-8L: 5%, 8-12L: 10%, 12-16L: 15%...</li>
                                            <li>Full tax rebate if net income is below 12 Lakhs.</li>
                                        </>
                                    ) : (
                                        <>
                                            <li>Old Tax Regime slab used (0-2.5L: Nil, 2.5-5L: 5%...).</li>
                                            <li>Rebate available under section 87A up to 12,500.</li>
                                        </>
                                    )}
                                </ul>
                            </div>
                        </div>
                    </div>

                    {/* History Section - Full Width */}
                    {selectedEmployeeIds.length === 1 && !isDriver && (
                        <div className="mt-12 pt-8 border-t border-gray-100">
                            {/* Header matching exact UI design */}
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 rounded-xl bg-purple-50 flex items-center justify-center text-purple-600 border border-purple-100/80 shadow-xs shrink-0">
                                        <Layers className="w-5 h-5" />
                                    </div>
                                    <div>
                                        <h2 className="text-xl font-bold text-gray-900 leading-tight">Salary History</h2>
                                        <p className="text-xs sm:text-sm text-gray-500 mt-0.5">Track employee salary structure changes and CTC history.</p>
                                    </div>
                                </div>
                                {/* <button
                                    type="button"
                                    onClick={handleAddNewStructure}
                                    className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs sm:text-sm font-semibold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer shrink-0"
                                >
                                    <Plus className="w-4 h-4" /> Add Salary Structure
                                </button> */}
                            </div>

                            {historyLoading ? (
                                <div className="py-12 text-center text-gray-500 italic">Loading history...</div>
                            ) : history.length === 0 ? (
                                <div className="py-12 text-center text-gray-500 border border-dashed rounded-2xl border-gray-200">
                                    No previous salary structures found.
                                </div>
                            ) : (
                                <div className="overflow-x-auto rounded-2xl border border-gray-100 bg-white shadow-xs">
                                    <table className="w-full text-sm">
                                        <thead className="bg-slate-50/70 border-b border-gray-100 text-gray-700">
                                            <tr>
                                                <th className="px-5 py-3.5 text-left font-bold text-xs sm:text-sm">Effective From</th>
                                                <th className="px-5 py-3.5 text-left font-bold text-xs sm:text-sm">Regime</th>
                                                <th className="px-5 py-3.5 text-left font-bold text-xs sm:text-sm">Salary Type</th>
                                                <th className="px-5 py-3.5 text-right font-bold text-xs sm:text-sm">Monthly CTC</th>
                                                <th className="px-5 py-3.5 text-right font-bold text-xs sm:text-sm">Yearly CTC</th>
                                                <th className="px-5 py-3.5 text-center font-bold text-xs sm:text-sm">Status</th>
                                                <th className="px-5 py-3.5 text-right font-bold text-xs sm:text-sm">Actions</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-gray-50 bg-white">
                                            {history.map((record) => {
                                                const monthlyCtc = Number(record.pr_ctc_monthly) || (Number(record.pr_ctc_annual) ? Number(record.pr_ctc_annual) / 12 : 0);
                                                const yearlyCtc = Number(record.pr_ctc_annual) || (monthlyCtc ? monthlyCtc * 12 : Number(record.pr_total_ctc) || 0);
                                                const regime = record.pr_tax_regime ? String(record.pr_tax_regime).toUpperCase() : 'NEW';

                                                return (
                                                    <tr key={String(record.pr_salary_structure_id)} className="hover:bg-purple-50/20 transition-colors group">
                                                        {/* Effective From */}
                                                        <td className="px-5 py-4 whitespace-nowrap">
                                                            <div className="flex items-center gap-2 text-gray-900 font-semibold text-xs sm:text-sm">
                                                                <Calendar className="w-4 h-4 text-gray-400 shrink-0" />
                                                                <span>{formatEffectiveDate(record.pr_effective_from)}</span>
                                                            </div>
                                                            {record.pr_effective_to && (
                                                                <div className="text-[10px] text-gray-400 pl-6 mt-0.5">
                                                                    Until: {formatEffectiveDate(record.pr_effective_to)}
                                                                </div>
                                                            )}
                                                        </td>

                                                        {/* Regime */}
                                                        <td className="px-5 py-4 whitespace-nowrap">
                                                            <span className={`px-3 py-1 rounded-lg text-xs font-bold tracking-wide ${regime === 'NEW'
                                                                ? 'bg-purple-50 text-purple-600 border border-purple-200/80'
                                                                : 'bg-amber-50 text-amber-700 border border-amber-200/80'
                                                                }`}>
                                                                {regime}
                                                            </span>
                                                        </td>

                                                        {/* Salary Type */}
                                                        <td className="px-5 py-4 whitespace-nowrap">
                                                            {getSalaryTypeBadge(record)}
                                                        </td>

                                                        {/* Monthly CTC */}
                                                        <td className="px-5 py-4 text-right whitespace-nowrap font-semibold text-gray-900 text-xs sm:text-sm">
                                                            {'₹' + Math.round(monthlyCtc).toLocaleString('en-IN')}
                                                        </td>

                                                        {/* Yearly CTC */}
                                                        <td className="px-5 py-4 text-right whitespace-nowrap font-semibold text-gray-900 text-xs sm:text-sm">
                                                            {'₹' + Math.round(yearlyCtc).toLocaleString('en-IN')}
                                                        </td>

                                                        {/* Status */}
                                                        <td className="px-5 py-4 text-center whitespace-nowrap">
                                                            {record.pr_is_active ? (
                                                                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-green-50 text-green-700 border border-green-200">
                                                                    <span className="w-1.5 h-1.5 rounded-full bg-green-500"></span> ACTIVE
                                                                </span>
                                                            ) : (
                                                                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-gray-100 text-gray-600 border border-gray-200">
                                                                    <span className="w-1.5 h-1.5 rounded-full bg-gray-400"></span> INACTIVE
                                                                </span>
                                                            )}
                                                        </td>

                                                        {/* Actions */}
                                                        <td className="px-5 py-4 text-right whitespace-nowrap">
                                                            <div className="flex items-center justify-end gap-2">
                                                                <button
                                                                    type="button"
                                                                    onClick={() => loadHistoricalRecord(record)}
                                                                    className="p-2 border border-purple-200 text-purple-600 hover:bg-purple-50 rounded-xl transition-colors cursor-pointer"
                                                                    title="Edit / Load Structure"
                                                                >
                                                                    <Edit2 className="w-4 h-4" />
                                                                </button>
                                                                {hasPermission('SALARY_STRUCTURE', 'delete') && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handleDeleteRecord(record.pr_salary_structure_id)}
                                                                        className="p-2 border border-red-200 text-red-500 hover:bg-red-50 rounded-xl transition-colors cursor-pointer"
                                                                        title="Deactivate this structure"
                                                                    >
                                                                        <Trash2 className="w-4 h-4" />
                                                                    </button>
                                                                )}
                                                            </div>
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
