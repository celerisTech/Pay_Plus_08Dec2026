'use client';

import React, { useState, useEffect, useMemo, useCallback, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from "@/app/utils/authHelper";
import { fetchWithCache } from "@/lib/apiCache";
import { matchesEmployeeFilter, formatEmployeeName } from "@/lib/utils/employeeFilter";
import { formatHoursToHM, applyNetPayableRounding, NetPayableRoundingMode } from "@/lib/payroll-calculator";
import CustomExcelTemplateModal from "@/components/CustomExcelTemplateModal";
import { CustomExportColumn } from "@/lib/custom-export-fields";
import { getActiveCompanyId } from "@/app/utils/companyHelper";
import { BankExportFormatKey, DEFAULT_BANK_EXPORT_FORMATS, parseExportFormats } from "@/lib/export-formats";
import { CompanySalaryComponentsConfig, parseCompanySalaryComponentsConfig } from "@/lib/salary-components-config";
import { usePayrollCalcToggles, CalcToggleMode } from "@/lib/hooks/usePayrollCalcToggles";

interface PayrollRecord {
    pr_payroll_id: number;
    pr_employee_id: number;
    pr_employee_code: string;
    pr_first_name: string;
    pr_middle_name?: string;
    pr_last_name: string;
    pr_designation_name?: string;
    pr_company_name: string;
    pr_department_name?: string;
    pr_subcategory_name?: string;
    pr_payroll_month: string;
    pr_payroll_type?: string;
    pr_salary_type?: string;
    pr_total_work_hours?: number | string;
    pr_hourly_rate?: number | string;
    pr_total_working_days: number;
    pr_present_days: number;
    pr_lop_days: number;
    pr_basic_salary: number;
    pr_hra: number;
    pr_conveyance?: number;
    pr_medical?: number;
    pr_da: number;
    pr_lta: number;
    pr_special_allowance: number;
    pr_bonus: number;
    pr_ot_amount: number;
    pr_ot_hours?: number;
    pr_ot_rate_per_hour?: number;
    is_ot_assigned?: boolean;
    pr_ot_applicable?: string;
    pr_incentive_amount: number;
    pr_advance_payment?: number;
    pr_advance_payment_amount?: number;
    pr_advance_deduction?: number;
    pr_mess_fees?: number;
    pr_gross_salary: number;
    pr_total_deductions: number;
    pr_net_salary: number;
    pr_net_payable_rounding?: NetPayableRoundingMode;
    pr_ctc_monthly?: number;
    pr_bank_type?: string;
    pr_created_at?: string;
}


interface ApiJsonResponse<T = unknown> {
    success?: boolean;
    message?: string;
    data?: T;
    summary?: { sent?: number; skipped?: number; failed?: number };
    results?: Array<{ status?: string; error?: string }>;
}

async function parseJsonResponse<T = unknown>(res: Response): Promise<ApiJsonResponse<T>> {
    try {
        const text = await res.text();
        return text ? JSON.parse(text) : {};
    } catch {
        return {};
    }
}

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error || 'Unknown error');
}

function ConsolidatedSalarySlipContent() {
    const { hasPermission } = usePermissions();
    const router = useRouter();
    const searchParams = useSearchParams();

    const paramYear = searchParams?.get('year');
    const paramMonth = searchParams?.get('month');
    const paramType = searchParams?.get('type');
    const paramWeek = searchParams?.get('week');
    const paramDaily = searchParams?.get('daily');
    const paramHourly = searchParams?.get('hourly');

    const getInitialYear = () => {
        if (paramYear) {
            const y = parseInt(paramYear, 10);
            if (!isNaN(y)) return y;
        }
        if (paramMonth && paramMonth.includes('-')) {
            const [y] = paramMonth.split('-');
            const py = parseInt(y, 10);
            if (!isNaN(py)) return py;
        }
        return new Date().getFullYear();
    };

    const getInitialMonth = () => {
        if (paramMonth) {
            if (paramMonth.includes('-')) {
                const [, m] = paramMonth.split('-');
                const pm = parseInt(m, 10);
                if (!isNaN(pm)) return pm;
            } else {
                const pm = parseInt(paramMonth, 10);
                if (!isNaN(pm)) return pm;
            }
        }
        return new Date().getMonth() + 1;
    };

    const getInitialPayrollType = (): 'ALL' | 'MONTHLY' | 'WEEKLY' | 'DAILY' | 'HOURLY' => {
        if (paramType) {
            const up = paramType.toUpperCase();
            if (up === 'ALL' || up === 'MONTHLY' || up === 'WEEKLY' || up === 'DAILY' || up === 'HOURLY') {
                return up;
            }
        }
        return 'ALL';
    };

    const [sendingWhatsApp, setSendingWhatsApp] = useState(false);
    const [loading, setLoading] = useState(false);
    const [exporting, setExporting] = useState(false);
    const [exportingBankLetter, setExportingBankLetter] = useState(false);
    const [exportingSBI, setExportingSBI] = useState(false);
    const [exportingIndianBank, setExportingIndianBank] = useState(false);
    const [exportingOtherBanksStatement, setExportingOtherBanksStatement] = useState(false);
    const [openBankFormatMenu, setOpenBankFormatMenu] = useState<'indianBank' | 'otherBanksFormat' | null>(null);
    const [exportingOtherBank, setExportingOtherBank] = useState(false);
    const [exportingWagesRegister, setExportingWagesRegister] = useState(false);
    const [exportingWagesReport1, setExportingWagesReport1] = useState(false);
    const [exportingSalaryRegister, setExportingSalaryRegister] = useState(false);
    const [exportingCustomExcel, setExportingCustomExcel] = useState(false);
    const [showCustomTemplateModal, setShowCustomTemplateModal] = useState(false);
    const [savedExportTemplates, setSavedExportTemplates] = useState<Array<{ id: number; name: string; columns: CustomExportColumn[] }>>([]);
    const [payrollRecords, setPayrollRecords] = useState<PayrollRecord[]>([]);
    const [selectedEmployeeIds, setSelectedEmployeeIds] = useState<Set<number>>(new Set());
    const [selectedYear, setSelectedYear] = useState(getInitialYear);
    const [selectedMonth, setSelectedMonth] = useState(getInitialMonth);
    const [companies, setCompanies] = useState<Array<{ pr_company_id?: number | string; pr_company_name?: string; pr_export_formats?: BankExportFormatKey[] | string | null; pr_salary_components_config?: CompanySalaryComponentsConfig | null }>>([]);
    const [selectedCompanyId, setSelectedCompanyId] = useState('');
    const [departments, setDepartments] = useState<Array<{ pr_department_id: number | string; pr_department_name: string }>>([]);
    const [selectedDepartmentId, setSelectedDepartmentId] = useState('');
    const [subdepartments, setSubdepartments] = useState<Array<{ pr_subcategory_id: number | string; pr_subcategory_name: string }>>([]);
    const [selectedSubdepartmentId, setSelectedSubdepartmentId] = useState('');
    const [designations, setDesignations] = useState<Array<{ pr_designation_id: number | string; pr_designation_name: string }>>([]);
    const [selectedDesignationId, setSelectedDesignationId] = useState('');
    const [bankTypes, setBankTypes] = useState<Array<{ pr_bank_type_id: number | string; pr_bank_type_name: string }>>([]);
    const [selectedBankType, setSelectedBankType] = useState('');
    const [searchTerm, setSearchTerm] = useState('');

    // Payroll Type & Period States
    const [payrollType, setPayrollType] = useState<'ALL' | 'MONTHLY' | 'WEEKLY' | 'DAILY' | 'HOURLY'>(getInitialPayrollType);
    const [selectedWeek, setSelectedWeek] = useState(paramWeek || '');
    const [selectedDailyPeriod, setSelectedDailyPeriod] = useState(paramDaily || '');
    const [selectedHourlyPeriod, setSelectedHourlyPeriod] = useState(paramHourly || '');

    // Advance & OT Toggles (synced with Salary Calculation settings)
    const toggleMode: CalcToggleMode =
        payrollType === 'WEEKLY' ? 'weekly' :
        payrollType === 'DAILY' ? 'daily' :
        payrollType === 'HOURLY' ? 'hourly' : 'monthly';
    const {
        includeOT,
        includeAdvanceGiven,
        includeAdvanceDeduction,
        setIncludeOT,
        setIncludeAdvanceGiven,
        setIncludeAdvanceDeduction,
    } = usePayrollCalcToggles(selectedCompanyId || getActiveCompanyId(), toggleMode);

    // Preview state
    const [showPreview, setShowPreview] = useState(false);
    const [previewUrl, setPreviewUrl] = useState('');
    const [previewTitle, setPreviewTitle] = useState('');
    const [previewFilename, setPreviewFilename] = useState('');
    const [contentBounds, setContentBounds] = useState<{ top: number; left: number; width: number; height: number } | null>(null);

    useEffect(() => {
        if (!showPreview) return;
        const updateBounds = () => {
            const mainEl = document.getElementById('main-content');
            if (mainEl) {
                const rect = mainEl.getBoundingClientRect();
                setContentBounds({
                    top: rect.top,
                    left: rect.left,
                    width: rect.width,
                    height: rect.height
                });
            }
        };
        updateBounds();
        const mainEl = document.getElementById('main-content');
        const ro = mainEl && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateBounds) : null;
        if (mainEl && ro) ro.observe(mainEl);
        window.addEventListener('resize', updateBounds);
        return () => {
            ro?.disconnect();
            window.removeEventListener('resize', updateBounds);
        };
    }, [showPreview]);

    // Message notification state
    const [message, setMessage] = useState('');
    const [messageType, setMessageType] = useState<'success' | 'error' | 'info'>('info');
    const [showPopup, setShowPopup] = useState(false);

    const showMessage = (msg: string, type: 'success' | 'error' | 'info' = 'info') => {
        setMessage(msg);
        setMessageType(type);
        setShowPopup(true);
        setTimeout(() => setShowPopup(false), 5000);
    };

    const fetchPayrollRecords = async (signal?: AbortSignal) => {
        try {
            setLoading(true);
            setSelectedEmployeeIds(new Set());
            const monthStr = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
            let url = `/api/consolidated_salary_slip?month=${monthStr}`;
            if (selectedCompanyId) {
                url += `&companyId=${selectedCompanyId}`;
            }
            if (selectedDepartmentId) {
                url += `&departmentId=${selectedDepartmentId}`;
            }
            if (selectedSubdepartmentId) {
                url += `&subcategoryId=${selectedSubdepartmentId}`;
            }
            if (selectedDesignationId) {
                url += `&designationId=${selectedDesignationId}`;
            }
            const response = await authenticatedFetch(url, signal ? { signal } : undefined);
            if (signal?.aborted) return;
            const result = await parseJsonResponse(response);
            if (signal?.aborted) return;

            if (response.ok && result.success) {
                setPayrollRecords((result.data as PayrollRecord[]) || []);
            } else {
                showMessage(result.message || 'Failed to fetch records', 'error');
            }
        } catch (error: unknown) {
            if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) return;
            console.error('Error fetching payroll records:', error);
            showMessage('Error fetching records: ' + getErrorMessage(error), 'error');
        } finally {
            if (!signal?.aborted) {
                setLoading(false);
            }
        }
    };

    useEffect(() => {
        if (!searchParams) return;
        const qYear = searchParams.get('year');
        const qMonth = searchParams.get('month');
        const qType = searchParams.get('type');
        const qWeek = searchParams.get('week');
        const qDaily = searchParams.get('daily');
        const qHourly = searchParams.get('hourly');

        if (qYear) {
            const y = parseInt(qYear, 10);
            if (!isNaN(y)) setSelectedYear(y);
        }
        if (qMonth) {
            if (qMonth.includes('-')) {
                const [y, m] = qMonth.split('-');
                const py = parseInt(y, 10);
                const pm = parseInt(m, 10);
                if (!isNaN(py)) setSelectedYear(py);
                if (!isNaN(pm)) setSelectedMonth(pm);
            } else {
                const pm = parseInt(qMonth, 10);
                if (!isNaN(pm)) setSelectedMonth(pm);
            }
        }
        if (qType) {
            const up = qType.toUpperCase();
            if (up === 'ALL' || up === 'MONTHLY' || up === 'WEEKLY' || up === 'DAILY' || up === 'HOURLY') {
                setPayrollType(up);
            }
        }
        if (qWeek) setSelectedWeek(qWeek);
        if (qDaily) setSelectedDailyPeriod(qDaily);
        if (qHourly) setSelectedHourlyPeriod(qHourly);
    }, [searchParams]);

    useEffect(() => {
        const controller = new AbortController();
        fetchPayrollRecords(controller.signal);
        return () => controller.abort();
    }, [selectedYear, selectedMonth, selectedCompanyId, selectedDepartmentId, selectedSubdepartmentId, selectedDesignationId]);

    const fetchSavedExportTemplates = useCallback(async () => {
        try {
            const res = await authenticatedFetch('/api/payroll/export-templates');
            const result = await parseJsonResponse<Array<{ id: number; name: string; columns: CustomExportColumn[] }>>(res);
            if (res.ok && result?.success && Array.isArray(result.data)) {
                setSavedExportTemplates(result.data);
            }
        } catch (err) {
            console.error('Failed to fetch saved export templates:', err);
        }
    }, []);

    useEffect(() => {
        fetchWithCache('/api/designation')
            .then(data => {
                if (data?.success) setDesignations(data.data || []);
            })
            .catch(err => console.error('Failed to fetch designations:', err));

        fetchWithCache('/api/bank-type')
            .then(data => {
                if (data?.success) setBankTypes(data.data || []);
            })
            .catch(err => console.error('Failed to fetch bank types:', err));

        authenticatedFetch('/api/company?lite=true')
            .then(res => parseJsonResponse<Array<{ pr_company_id?: number | string; pr_company_name?: string; pr_export_formats?: BankExportFormatKey[] | string | null; pr_salary_components_config?: CompanySalaryComponentsConfig | null }>>(res))
            .then(data => {
                if (data?.success && Array.isArray(data.data)) {
                    setCompanies(data.data);
                }
            })
            .catch(err => console.error('Failed to fetch companies:', err));

        fetchSavedExportTemplates();
    }, [fetchSavedExportTemplates]);

    const getRecordPayrollType = (record: PayrollRecord): 'MONTHLY' | 'WEEKLY' | 'DAILY' | 'HOURLY' => {
        const directType = (record.pr_payroll_type || '').toUpperCase().trim();
        if (directType === 'MONTHLY' || directType === 'WEEKLY' || directType === 'DAILY' || directType === 'HOURLY') {
            return directType;
        }
        const empSalaryType = (record.pr_salary_type || '').toUpperCase().trim();
        if (empSalaryType === 'MONTHLY' || empSalaryType === 'WEEKLY' || empSalaryType === 'DAILY' || empSalaryType === 'HOURLY') {
            return empSalaryType;
        }
        if (record.pr_payroll_month?.includes(' to ')) {
            return 'WEEKLY';
        }
        if (record.pr_payroll_month?.match(/^\d{4}-\d{2}-\d{2}$/)) {
            return 'DAILY';
        }
        return 'MONTHLY';
    };

    const availableWeeks = useMemo(() => {
        const weeks = new Set<string>();
        payrollRecords.forEach(r => {
            if (getRecordPayrollType(r) === 'WEEKLY' && r.pr_payroll_month) {
                weeks.add(r.pr_payroll_month);
            }
        });
        const sortedWeeks = Array.from(weeks).sort();
        return sortedWeeks.map(w => ({ label: w, value: w }));
    }, [payrollRecords]);

    const availableDays = useMemo(() => {
        const days = new Set<string>();
        payrollRecords.forEach(r => {
            if (getRecordPayrollType(r) === 'DAILY' && r.pr_payroll_month) {
                days.add(r.pr_payroll_month);
            }
        });
        const sortedDays = Array.from(days).sort();
        return sortedDays.map(d => ({ label: d, value: d }));
    }, [payrollRecords]);

    const availableHourlyPeriods = useMemo(() => {
        const periods = new Set<string>();
        payrollRecords.forEach(r => {
            if (getRecordPayrollType(r) === 'HOURLY' && r.pr_payroll_month) {
                periods.add(r.pr_payroll_month);
            }
        });
        const sortedPeriods = Array.from(periods).sort();
        return sortedPeriods.map(p => ({ label: p, value: p }));
    }, [payrollRecords]);

    useEffect(() => {
        if (loading || payrollRecords.length === 0) return;
        if (payrollType === 'WEEKLY') {
            if (availableWeeks.length > 0 && (!selectedWeek || (selectedWeek !== 'ALL' && !availableWeeks.find(w => w.value === selectedWeek)))) {
                setSelectedWeek(availableWeeks[0].value);
            }
        } else if (payrollType === 'DAILY') {
            if (availableDays.length > 0 && (!selectedDailyPeriod || (selectedDailyPeriod !== 'ALL' && !availableDays.find(d => d.value === selectedDailyPeriod)))) {
                setSelectedDailyPeriod(availableDays[0].value);
            }
        } else if (payrollType === 'HOURLY') {
            if (availableHourlyPeriods.length > 0 && (!selectedHourlyPeriod || (selectedHourlyPeriod !== 'ALL' && !availableHourlyPeriods.find(p => p.value === selectedHourlyPeriod)))) {
                setSelectedHourlyPeriod(availableHourlyPeriods[0].value);
            }
        }
    }, [payrollType, availableWeeks, selectedWeek, availableDays, selectedDailyPeriod, availableHourlyPeriods, selectedHourlyPeriod, loading, payrollRecords.length]);

    useEffect(() => {
        fetchDepartments();
    }, []);

    useEffect(() => {
        if (selectedDepartmentId) {
            fetchWithCache(`/api/department-subcategory?department_id=${selectedDepartmentId}`)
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
        setSelectedSubdepartmentId('');
    }, [selectedDepartmentId]);

    const fetchDepartments = async () => {
        try {
            const result = await fetchWithCache('/api/department');
            if (result && result.success) {
                setDepartments(result.data || []);
            }
        } catch (error) {
            console.error('Failed to fetch departments:', error);
        }
    };

    const getActivePeriodStr = () => {
        if (payrollType === 'WEEKLY') {
            return (selectedWeek && selectedWeek !== 'ALL') ? selectedWeek : `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
        }
        if (payrollType === 'DAILY') {
            return (selectedDailyPeriod && selectedDailyPeriod !== 'ALL') ? selectedDailyPeriod : `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
        }
        if (payrollType === 'HOURLY') {
            return (selectedHourlyPeriod && selectedHourlyPeriod !== 'ALL') ? selectedHourlyPeriod : `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
        }
        return `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
    };

    const getExportSelection = () => {
        const recordsToExport = selectedEmployeeIds.size > 0
            ? filteredPayrollRecords.filter(r => selectedEmployeeIds.has(r.pr_employee_id))
            : filteredPayrollRecords;
        return {
            employeeIds: recordsToExport.map(r => r.pr_employee_id),
            payrollIds: recordsToExport.map(r => r.pr_payroll_id).filter(Boolean)
        };
    };

    const handleBulkDownload = async () => {
        const { employeeIds: idsToExport, payrollIds } = getExportSelection();

        if (idsToExport.length === 0) {
            showMessage('No records found or selected for the selected month', 'error');
            return;
        }

        try {
            setExporting(true);
            const monthStr = getActivePeriodStr();

            const response = await authenticatedFetch('/api/payroll/report/bulk', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    employeeIds: idsToExport,
                    payrollIds,
                    month: monthStr,
                    includeOT,
                    includeAdvanceGiven,
                    includeAdvanceDeduction
                })
            });

            if (response.ok) {
                const blob = await response.blob();
                const url = window.URL.createObjectURL(blob);
                setPreviewUrl(url);
                setPreviewTitle('Bulk Salary Slips Preview');
                setPreviewFilename(`salary_slips_${monthStr}.pdf`);
                setShowPreview(true);
                showMessage('Slips generated. Opening preview...', 'success');
            } else {
                const error = await parseJsonResponse(response);
                showMessage(error.message || 'Failed to export slips', 'error');
            }
        } catch (error: unknown) {
            console.error('Error exporting slips:', error);
            showMessage('Error exporting slips: ' + getErrorMessage(error), 'error');
        } finally {
            setExporting(false);
        }
    };

    const handleBankLetterDownload = async () => {
        const { employeeIds: idsToExport, payrollIds } = getExportSelection();

        if (idsToExport.length === 0) {
            showMessage('No records found or selected for the selected month', 'error');
            return;
        }

        try {
            setExportingBankLetter(true);
            const monthStr = getActivePeriodStr();
            const activeCompanyId = selectedCompanyId || (companies.length > 0 ? String(companies[0].pr_company_id) : '');

            const response = await authenticatedFetch('/api/payroll/report/bank-letter', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    employeeIds: idsToExport,
                    payrollIds,
                    month: monthStr,
                    companyId: activeCompanyId ? parseInt(activeCompanyId) : undefined,
                    includeOT,
                    includeAdvanceGiven,
                    includeAdvanceDeduction
                })
            });

            if (response.ok) {
                const blob = await response.blob();
                const url = window.URL.createObjectURL(blob);
                setPreviewUrl(url);
                setPreviewTitle('Bank Salary Letter Preview');
                setPreviewFilename(`bank_salary_letter_${monthStr}.pdf`);
                setShowPreview(true);
                showMessage('Bank letter generated. Opening preview...', 'success');
            } else {
                const error = await parseJsonResponse(response);
                showMessage(error.message || 'Failed to export bank letter', 'error');
            }
        } catch (error: unknown) {
            console.error('Error exporting bank letter:', error);
            showMessage('Error exporting bank letter: ' + getErrorMessage(error), 'error');
        } finally {
            setExportingBankLetter(false);
        }
    };

    const handleSBIExport = async () => {
        const { employeeIds: idsToExport, payrollIds } = getExportSelection();

        if (idsToExport.length === 0) {
            showMessage('No records found or selected for the selected month', 'error');
            return;
        }

        try {
            setExportingSBI(true);
            const monthStr = getActivePeriodStr();

            const response = await authenticatedFetch('/api/payroll/report/sbi-export', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    employeeIds: idsToExport,
                    payrollIds,
                    month: monthStr,
                    includeOT,
                    includeAdvanceGiven,
                    includeAdvanceDeduction
                })
            });

            if (response.ok) {
                const blob = await response.blob();
                const url = window.URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `sbi_export_${monthStr}.xlsx`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                window.URL.revokeObjectURL(url);
                showMessage('SBI Export downloaded successfully', 'success');
            } else {
                const error = await parseJsonResponse(response);
                showMessage(error.message || 'Failed to export SBI file', 'error');
            }
        } catch (error: unknown) {
            console.error('Error exporting SBI file:', error);
            showMessage('Error exporting SBI file: ' + getErrorMessage(error), 'error');
        } finally {
            setExportingSBI(false);
        }
    };

    const handleIndianBankExport = async (exportFormat: 'excel' | 'pdf' = 'excel') => {
        const { employeeIds: idsToExport, payrollIds } = getExportSelection();

        if (idsToExport.length === 0) {
            showMessage('No records found or selected for the selected month', 'error');
            return;
        }

        try {
            setExportingIndianBank(true);
            const monthStr = getActivePeriodStr();

            const response = await authenticatedFetch('/api/payroll/report/indian-bank-export', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    employeeIds: idsToExport,
                    payrollIds,
                    month: monthStr,
                    includeOT,
                    includeAdvanceGiven,
                    includeAdvanceDeduction,
                    format: exportFormat
                })
            });

            if (response.ok) {
                const blob = await response.blob();
                const url = window.URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `indian_bank_export_${monthStr}.${exportFormat === 'pdf' ? 'pdf' : 'xlsx'}`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                window.URL.revokeObjectURL(url);
                setOpenBankFormatMenu(null);
                showMessage(`Indian Bank ${exportFormat === 'pdf' ? 'PDF' : 'Excel'} downloaded successfully`, 'success');
            } else {
                const error = await parseJsonResponse(response);
                showMessage(error.message || 'Failed to export Indian Bank file', 'error');
            }
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : 'Unknown error';
            console.error('Error exporting Indian Bank file:', error);
            showMessage('Error exporting Indian Bank file: ' + msg, 'error');
        } finally {
            setExportingIndianBank(false);
        }
    };

    const handleOtherBanksStatementExport = async (exportFormat: 'excel' | 'pdf' = 'excel') => {
        const { employeeIds: idsToExport, payrollIds } = getExportSelection();

        if (idsToExport.length === 0) {
            showMessage('No records found or selected for the selected month', 'error');
            return;
        }

        try {
            setExportingOtherBanksStatement(true);
            const monthStr = getActivePeriodStr();

            const response = await authenticatedFetch('/api/payroll/report/other-banks-statement-export', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    employeeIds: idsToExport,
                    payrollIds,
                    month: monthStr,
                    includeOT,
                    includeAdvanceGiven,
                    includeAdvanceDeduction,
                    format: exportFormat
                })
            });

            if (response.ok) {
                const blob = await response.blob();
                const url = window.URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `other_banks_statement_${monthStr}.${exportFormat === 'pdf' ? 'pdf' : 'xlsx'}`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                window.URL.revokeObjectURL(url);
                setOpenBankFormatMenu(null);
                showMessage(`Other Banks Statement ${exportFormat === 'pdf' ? 'PDF' : 'Excel'} downloaded successfully`, 'success');
            } else {
                const error = await parseJsonResponse(response);
                showMessage(error.message || 'Failed to export Other Banks Statement', 'error');
            }
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : 'Unknown error';
            console.error('Error exporting Other Banks Statement:', error);
            showMessage('Error exporting Other Banks Statement: ' + msg, 'error');
        } finally {
            setExportingOtherBanksStatement(false);
        }
    };

    const handleOtherBankExport = async () => {
        const { employeeIds: idsToExport, payrollIds } = getExportSelection();

        if (idsToExport.length === 0) {
            showMessage('No records found or selected for the selected month', 'error');
            return;
        }

        try {
            setExportingOtherBank(true);
            const monthStr = getActivePeriodStr();

            const response = await authenticatedFetch('/api/payroll/report/other-bank-export', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    employeeIds: idsToExport,
                    payrollIds,
                    month: monthStr,
                    includeOT,
                    includeAdvanceGiven,
                    includeAdvanceDeduction
                })
            });

            if (response.ok) {
                const blob = await response.blob();
                const url = window.URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `other_bank_export_${monthStr}.xlsx`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                window.URL.revokeObjectURL(url);
                showMessage('Other Bank Export downloaded successfully', 'success');
            } else {
                const error = await parseJsonResponse(response);
                showMessage(error.message || 'Failed to export file', 'error');
            }
        } catch (error: unknown) {
            console.error('Error exporting Other Bank file:', error);
            showMessage('Error exporting file: ' + getErrorMessage(error), 'error');
        } finally {
            setExportingOtherBank(false);
        }
    };

    const handleWagesRegisterExport = async () => {
        const { employeeIds: idsToExport, payrollIds } = getExportSelection();

        if (idsToExport.length === 0) {
            showMessage('No records found or selected for the selected month', 'error');
            return;
        }

        try {
            setExportingWagesRegister(true);
            const monthStr = getActivePeriodStr();

            const response = await authenticatedFetch('/api/payroll/report/wages-register', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    employeeIds: idsToExport,
                    payrollIds,
                    month: monthStr,
                    includeOT
                })
            });

            if (response.ok) {
                const blob = await response.blob();
                const url = window.URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `wages_register_${monthStr}.xlsx`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                window.URL.revokeObjectURL(url);
                showMessage('Wages Register downloaded successfully', 'success');
            } else {
                const error = await parseJsonResponse(response);
                showMessage(error.message || 'Failed to export Wages Register', 'error');
            }
        } catch (error: unknown) {
            console.error('Error exporting Wages Register:', error);
            showMessage('Error exporting Wages Register: ' + getErrorMessage(error), 'error');
        } finally {
            setExportingWagesRegister(false);
        }
    };

    const handleWagesReport1Export = async () => {
        const { employeeIds: idsToExport, payrollIds } = getExportSelection();

        if (idsToExport.length === 0) {
            showMessage('No records found or selected for the selected month', 'error');
            return;
        }

        try {
            setExportingWagesReport1(true);
            const monthStr = getActivePeriodStr();
            const activeCompanyId = selectedCompanyId || getActiveCompanyId() || undefined;

            const response = await authenticatedFetch('/api/payroll/report/wages-report-1', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    employeeIds: idsToExport,
                    payrollIds,
                    month: monthStr,
                    companyId: activeCompanyId,
                    includeOT,
                    includeAdvanceGiven,
                    includeAdvanceDeduction
                })
            });

            if (response.ok) {
                const blob = await response.blob();
                const url = window.URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `wages_report_1_${monthStr}.xlsx`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                window.URL.revokeObjectURL(url);
                showMessage('Wages Report 1 downloaded successfully', 'success');
            } else {
                const error = await parseJsonResponse(response);
                showMessage(error.message || 'Failed to export Wages Report 1', 'error');
            }
        } catch (error: unknown) {
            console.error('Error exporting Wages Report 1:', error);
            showMessage('Error exporting Wages Report 1: ' + getErrorMessage(error), 'error');
        } finally {
            setExportingWagesReport1(false);
        }
    };

    const handleSalaryRegisterExport = async () => {
        const { employeeIds: idsToExport, payrollIds } = getExportSelection();

        if (idsToExport.length === 0) {
            showMessage('No records found or selected for the selected month', 'error');
            return;
        }

        try {
            setExportingSalaryRegister(true);
            const monthStr = getActivePeriodStr();

            const response = await authenticatedFetch('/api/payroll/report/salary-register', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    employeeIds: idsToExport,
                    payrollIds,
                    month: monthStr,
                    includeOT
                })
            });

            if (response.ok) {
                const blob = await response.blob();
                const url = window.URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `salary_register_${monthStr}.xlsx`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                window.URL.revokeObjectURL(url);
                showMessage('Salary Statement downloaded successfully', 'success');
            } else {
                const error = await parseJsonResponse(response);
                showMessage(error.message || 'Failed to export Salary Statement', 'error');
            }
        } catch (error: unknown) {
            console.error('Error exporting Salary Statement:', error);
            showMessage('Error exporting Salary Statement: ' + getErrorMessage(error), 'error');
        } finally {
            setExportingSalaryRegister(false);
        }
    };

    const handleCustomExcelExport = async (columns: CustomExportColumn[], templateName: string) => {
        const { employeeIds: idsToExport, payrollIds } = getExportSelection();

        if (idsToExport.length === 0) {
            showMessage('No records found or selected for the selected month', 'error');
            return;
        }

        try {
            setExportingCustomExcel(true);
            const monthStr = getActivePeriodStr();
            const activeCompanyId = selectedCompanyId || (companies.length > 0 ? String(companies[0].pr_company_id) : '');

            const response = await authenticatedFetch('/api/payroll/report/custom-export', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    employeeIds: idsToExport,
                    payrollIds,
                    month: monthStr,
                    companyId: activeCompanyId ? parseInt(activeCompanyId) : undefined,
                    columns,
                    templateName,
                    includeOT,
                    includeAdvanceGiven,
                    includeAdvanceDeduction
                })
            });

            if (response.ok) {
                const blob = await response.blob();
                const url = window.URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                const safeName = templateName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'custom_export';
                a.download = `${safeName}_${monthStr}.xlsx`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                window.URL.revokeObjectURL(url);
                setShowCustomTemplateModal(false);
                showMessage('Custom Excel exported successfully', 'success');
            } else {
                const error = await parseJsonResponse(response);
                showMessage(error.message || 'Failed to export Custom Excel', 'error');
            }
        } catch (error: unknown) {
            console.error('Error exporting Custom Excel:', error);
            showMessage('Error exporting Custom Excel: ' + getErrorMessage(error), 'error');
        } finally {
            setExportingCustomExcel(false);
        }
    };

    const handleSendWhatsAppSalaries = async (singleEmpId?: number) => {
        const idsToExport = singleEmpId
            ? [singleEmpId]
            : (selectedEmployeeIds.size > 0
                ? Array.from(selectedEmployeeIds)
                : filteredPayrollRecords.map(r => r.pr_employee_id));

        if (idsToExport.length === 0) {
            showMessage('No employee records found or selected', 'error');
            return;
        }

        try {
            setSendingWhatsApp(true);
            const monthStr = getActivePeriodStr();

            const response = await authenticatedFetch('/api/payroll/send-whatsapp', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    employeeIds: idsToExport,
                    month: monthStr,
                    companyId: selectedCompanyId ? parseInt(selectedCompanyId) : undefined,
                    departmentId: selectedDepartmentId ? parseInt(selectedDepartmentId) : undefined,
                    includeOT,
                    includeAdvanceGiven,
                    includeAdvanceDeduction
                })
            });

            const data = await parseJsonResponse(response);

            if (response.ok && data.success) {
                let msg = data.message || 'WhatsApp salary slips processed';
                if (data.summary) {
                    const { sent = 0, skipped = 0, failed = 0 } = data.summary;
                    const firstFail = Array.isArray(data.results)
                        ? data.results.find((r) => r.status === 'FAILED' && r.error)
                        : null;

                    if (sent === 0 && skipped === 0 && failed > 0 && firstFail?.error) {
                        msg = `WhatsApp failed: ${firstFail.error}`;
                    } else {
                        msg = `WhatsApp Delivery: ${sent} Sent, ${skipped} Skipped (no phone in DB), ${failed} Failed.`;
                        if (failed > 0 && firstFail?.error) {
                            msg += ` (${firstFail.error})`;
                        }
                    }
                }
                showMessage(msg, (data.summary?.failed ?? 0) > 0 ? 'error' : 'success');
            } else {
                showMessage(data.message || 'Failed to send WhatsApp salary slips', 'error');
            }
        } catch (error: unknown) {
            console.error('Error sending WhatsApp salary slips:', error);
            showMessage('Error sending WhatsApp slips: ' + getErrorMessage(error), 'error');
        } finally {
            setSendingWhatsApp(false);
        }
    };

    const confirmDownload = () => {
        if (!previewUrl || !previewFilename) return;
        const a = document.createElement('a');
        a.href = previewUrl;
        a.download = previewFilename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        showMessage('File downloaded successfully', 'success');
    };

    const closePreview = () => {
        if (previewUrl) {
            window.URL.revokeObjectURL(previewUrl);
        }
        setPreviewUrl('');
        setShowPreview(false);
    };

    const toggleDepartmentSelection = (records: PayrollRecord[]) => {
        const recordIds = records.map(r => r.pr_employee_id);
        const allSelected = recordIds.every(id => selectedEmployeeIds.has(id));

        setSelectedEmployeeIds(prev => {
            const newSet = new Set(prev);
            if (allSelected) {
                recordIds.forEach(id => newSet.delete(id));
            } else {
                recordIds.forEach(id => newSet.add(id));
            }
            return newSet;
        });
    };

    const toggleEmployeeSelection = (employeeId: number) => {
        setSelectedEmployeeIds(prev => {
            const newSet = new Set(prev);
            if (newSet.has(employeeId)) {
                newSet.delete(employeeId);
            } else {
                newSet.add(employeeId);
            }
            return newSet;
        });
    };

    const toggleSelectAll = () => {
        if (selectedEmployeeIds.size === filteredPayrollRecords.length && filteredPayrollRecords.length > 0) {
            setSelectedEmployeeIds(new Set());
        } else {
            setSelectedEmployeeIds(new Set(filteredPayrollRecords.map(r => r.pr_employee_id)));
        }
    };

    const currencyFormatter = useMemo(() => new Intl.NumberFormat('en-IN', {
        style: 'currency',
        currency: 'INR',
        minimumFractionDigits: 2
    }), []);

    const currencyFormatterRounded = useMemo(() => new Intl.NumberFormat('en-IN', {
        style: 'currency',
        currency: 'INR',
        minimumFractionDigits: 2
    }), []);

    const formatCurrency = (value: number) => currencyFormatter.format(value);
    const formatCurrencyRounded = (value: number) => currencyFormatter.format(value);

    const memoizedCompanyName = useMemo(() => {
        if (companies.length === 0) return 'Loading...';
        return companies.find(c => String(c.pr_company_id) === String(selectedCompanyId))?.pr_company_name || companies[0].pr_company_name;
    }, [companies, selectedCompanyId]);

    const enabledExportFormats = useMemo(() => {
        if (companies.length === 0) {
            return new Set<BankExportFormatKey>();
        }
        const activeId = selectedCompanyId || getActiveCompanyId();
        const activeComp = (activeId
            ? companies.find(c => String(c.pr_company_id) === String(activeId))
            : null) || companies[0];
        const parsed = parseExportFormats(activeComp?.pr_export_formats);
        return new Set<BankExportFormatKey>(parsed ?? DEFAULT_BANK_EXPORT_FORMATS);
    }, [companies, selectedCompanyId]);

    const activeCompanySalaryComponentsConfig = useMemo(() => {
        if (companies.length === 0) return null;
        const activeId = selectedCompanyId || getActiveCompanyId();
        const activeComp = (activeId
            ? companies.find(c => String(c.pr_company_id) === String(activeId))
            : null) || companies[0];
        return parseCompanySalaryComponentsConfig(activeComp?.pr_salary_components_config);
    }, [companies, selectedCompanyId]);

    const filteredPayrollRecords = useMemo(() => {
        let filtered = payrollRecords;
        if (payrollType === 'ALL') {
            // Include all calculated payroll records for the month before deduplicating to latest per employee
        } else if (payrollType === 'MONTHLY') {
            filtered = filtered.filter(record => getRecordPayrollType(record) === 'MONTHLY');
        } else if (payrollType === 'WEEKLY') {
            filtered = filtered.filter(record => 
                getRecordPayrollType(record) === 'WEEKLY' &&
                (selectedWeek === 'ALL' || !selectedWeek || record.pr_payroll_month === selectedWeek)
            );
        } else if (payrollType === 'DAILY') {
            filtered = filtered.filter(record => 
                getRecordPayrollType(record) === 'DAILY' &&
                (selectedDailyPeriod === 'ALL' || !selectedDailyPeriod || record.pr_payroll_month === selectedDailyPeriod)
            );
        } else if (payrollType === 'HOURLY') {
            filtered = filtered.filter(record => 
                getRecordPayrollType(record) === 'HOURLY' &&
                (selectedHourlyPeriod === 'ALL' || !selectedHourlyPeriod || record.pr_payroll_month === selectedHourlyPeriod)
            );
        }

        if (selectedBankType) {
            filtered = filtered.filter(record => record.pr_bank_type === selectedBankType);
        }

        if (searchTerm) {
            filtered = filtered.filter(record => matchesEmployeeFilter(record, searchTerm));
        }

        // Regardless of filter, keep only the final calculated & saved record per employee
        const latestByEmployee = new Map<number, PayrollRecord>();
        for (const record of filtered) {
            const existing = latestByEmployee.get(record.pr_employee_id);
            if (!existing) {
                latestByEmployee.set(record.pr_employee_id, record);
            } else {
                const existingTime = existing.pr_created_at ? new Date(existing.pr_created_at).getTime() : 0;
                const currentTime = record.pr_created_at ? new Date(record.pr_created_at).getTime() : 0;
                if (currentTime > existingTime || (currentTime === existingTime && (record.pr_payroll_id || 0) > (existing.pr_payroll_id || 0))) {
                    latestByEmployee.set(record.pr_employee_id, record);
                }
            }
        }
        return Array.from(latestByEmployee.values());
    }, [payrollRecords, searchTerm, payrollType, selectedWeek, selectedDailyPeriod, selectedHourlyPeriod, selectedBankType]);

    const getEffectiveNetSalary = (record: PayrollRecord): number => {
        let gross = Number(record.pr_gross_salary) || 0;
        let deductions = Number(record.pr_total_deductions) || 0;

        if (!includeOT) {
            const ot = Number(record.pr_ot_amount) || 0;
            gross = Math.max(0, gross - ot);
        }
        if (!includeAdvanceGiven) {
            const adv = Number(record.pr_advance_payment) || Number(record.pr_advance_payment_amount) || 0;
            gross = Math.max(0, gross - adv);
        }
        if (!includeAdvanceDeduction) {
            const advDed = Number(record.pr_advance_deduction) || 0;
            const messFees = Number(record.pr_mess_fees) || 0;
            deductions = Math.max(0, deductions - advDed - messFees);
        }

        return applyNetPayableRounding(Math.max(0, gross - deductions), record.pr_net_payable_rounding);
    };

    const grandTotal = useMemo(() =>
        Math.round(filteredPayrollRecords.reduce((sum, r) => sum + getEffectiveNetSalary(r), 0) * 100) / 100,
        [filteredPayrollRecords, includeOT, includeAdvanceGiven, includeAdvanceDeduction]
    );

    const groupedPayrollRecords = useMemo(() => {
        if (selectedDepartmentId) {
            return { [filteredPayrollRecords[0]?.pr_department_name || 'Department']: filteredPayrollRecords };
        }

        const groups: { [key: string]: PayrollRecord[] } = {};
        filteredPayrollRecords.forEach(record => {
            const dept = record.pr_department_name || 'No Department';
            if (!groups[dept]) groups[dept] = [];
            groups[dept].push(record);
        });
        return groups;
    }, [filteredPayrollRecords, selectedDepartmentId]);

    const selectedMonthLabel = useMemo(() => {
        const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
        return MONTH_NAMES[selectedMonth - 1] || '';
    }, [selectedMonth]);

    if (!hasPermission('CONSOLIDATED_SALARY_SLIP', 'view') && !hasPermission('REPORTS', 'view')) {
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
                        <p className="text-gray-600">You don&apos;t have permission to view Consolidated Salary Slips.</p>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-gray-50 p-6">
            <div className="w-full">
                {/* Header */}
                <div className="flex items-center justify-between mb-8">
                    <div>
                        <h1 className="text-3xl font-bold text-gray-900">Consolidated Salary Slips</h1>
                        <p className="text-gray-500 mt-1">View and export all generated salary slips for a specific month.</p>
                    </div>
                </div>

                {/* Notifications */}
                {showPopup && (
                    <div className={`fixed top-24 right-6 z-[9999] p-4 rounded-lg shadow-lg border-l-4 animate-slide-in ${messageType === 'success' ? 'bg-green-50 border-green-500 text-green-800' :
                        messageType === 'error' ? 'bg-red-50 border-red-500 text-red-800' :
                            'bg-blue-50 border-blue-500 text-blue-800'
                        }`}>
                        <div className="flex items-center">
                            <span className="font-medium mr-2">{messageType.toUpperCase()}:</span>
                            <span>{message}</span>
                        </div>
                    </div>
                )}

                {/* Controls */}
                {/* Controls Card */}
                <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-5 mb-8">
                    {/* Top Filters Grid */}
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 mb-5">
                        {/* Department */}
                        <div>
                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">Department</label>
                            <select
                                value={selectedDepartmentId}
                                onChange={(e) => setSelectedDepartmentId(e.target.value)}
                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm font-medium text-gray-800 focus:ring-2 focus:ring-purple-500 focus:border-purple-500 outline-none transition-all shadow-sm h-[40px]"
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
                        <div>
                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">Sub Department</label>
                            <select
                                value={selectedSubdepartmentId}
                                onChange={(e) => setSelectedSubdepartmentId(e.target.value)}
                                disabled={!selectedDepartmentId}
                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm font-medium text-gray-800 focus:ring-2 focus:ring-purple-500 focus:border-purple-500 outline-none transition-all disabled:bg-gray-100 disabled:text-gray-400 shadow-sm h-[40px]"
                            >
                                <option value="">All Sub Depts</option>
                                {subdepartments.map((sub) => (
                                    <option key={sub.pr_subcategory_id} value={sub.pr_subcategory_id}>
                                        {sub.pr_subcategory_name}
                                    </option>
                                ))}
                            </select>
                        </div>

                        {/* Designation */}
                        <div>
                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">Designation</label>
                            <select
                                value={selectedDesignationId}
                                onChange={(e) => setSelectedDesignationId(e.target.value)}
                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm font-medium text-gray-800 focus:ring-2 focus:ring-purple-500 focus:border-purple-500 outline-none transition-all shadow-sm h-[40px]"
                            >
                                <option value="">All Designations</option>
                                {designations.map((des) => (
                                    <option key={des.pr_designation_id} value={des.pr_designation_id}>
                                        {des.pr_designation_name}
                                    </option>
                                ))}
                            </select>
                        </div>

                        {/* Account Type */}
                        <div>
                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">Account Type</label>
                            <select
                                value={selectedBankType}
                                onChange={(e) => setSelectedBankType(e.target.value)}
                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm font-medium text-gray-800 focus:ring-2 focus:ring-purple-500 focus:border-purple-500 outline-none transition-all shadow-sm h-[40px]"
                            >
                                <option value="">All Account Types</option>
                                {bankTypes.map((bt) => (
                                    <option key={bt.pr_bank_type_id} value={bt.pr_bank_type_name}>
                                        {bt.pr_bank_type_name}
                                    </option>
                                ))}
                            </select>
                        </div>

                        {/* Select Month (Calendar Format) */}
                        <div>
                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">Select Month</label>
                            <input
                                type="month"
                                value={`${selectedYear}-${String(selectedMonth).padStart(2, '0')}`}
                                onChange={(e) => {
                                    const val = e.target.value;
                                    if (val) {
                                        const [y, m] = val.split('-');
                                        if (y && m) {
                                            setSelectedYear(parseInt(y, 10));
                                            setSelectedMonth(parseInt(m, 10));
                                        }
                                    }
                                }}
                                onClick={(e) => {
                                    try {
                                        e.currentTarget.showPicker?.();
                                    } catch {}
                                }}
                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm font-medium text-gray-800 focus:ring-2 focus:ring-purple-500 focus:border-purple-500 outline-none transition-all shadow-sm h-[40px] cursor-pointer"
                            />
                        </div>

                        {/* Payroll Type */}
                        <div>
                            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">Payroll Type</label>
                            <select
                                value={payrollType}
                                onChange={(e) => {
                                    setPayrollType(e.target.value as 'ALL' | 'MONTHLY' | 'WEEKLY' | 'DAILY' | 'HOURLY');
                                    setSelectedWeek('');
                                    setSelectedDailyPeriod('');
                                    setSelectedHourlyPeriod('');
                                }}
                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm font-medium text-gray-800 focus:ring-2 focus:ring-purple-500 focus:border-purple-500 outline-none transition-all shadow-sm h-[40px]"
                            >
                                <option value="ALL">All Types</option>
                                <option value="MONTHLY">Monthly</option>
                                <option value="WEEKLY">Weekly</option>
                                <option value="DAILY">Daily</option>
                                <option value="HOURLY">Hourly</option>
                            </select>
                        </div>

                        {payrollType === 'WEEKLY' && (
                            <div className="col-span-2 sm:col-span-3 lg:col-span-6 mt-1">
                                <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">Select Week Period</label>
                                <select
                                    value={selectedWeek}
                                    onChange={(e) => setSelectedWeek(e.target.value)}
                                    className="w-full max-w-xs px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm font-medium text-gray-800 focus:ring-2 focus:ring-purple-500 focus:border-purple-500 outline-none transition-all shadow-sm h-[40px]"
                                >
                                    {availableWeeks.length === 0 ? (
                                        <option value="">No weekly payroll generated for this month</option>
                                    ) : (
                                        <>
                                            <option value="ALL">All Weeks</option>
                                            {availableWeeks.map(week => (
                                                <option key={week.value} value={week.value}>{week.label}</option>
                                            ))}
                                        </>
                                    )}
                                </select>
                            </div>
                        )}

                        {payrollType === 'DAILY' && (
                            <div className="col-span-2 sm:col-span-3 lg:col-span-6 mt-1">
                                <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">Select Daily Period</label>
                                <select
                                    value={selectedDailyPeriod}
                                    onChange={(e) => setSelectedDailyPeriod(e.target.value)}
                                    className="w-full max-w-xs px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm font-medium text-gray-800 focus:ring-2 focus:ring-purple-500 focus:border-purple-500 outline-none transition-all shadow-sm h-[40px]"
                                >
                                    {availableDays.length === 0 ? (
                                        <option value="">No daily payroll generated for this month</option>
                                    ) : (
                                        <>
                                            <option value="ALL">All Daily Records</option>
                                            {availableDays.map(day => (
                                                <option key={day.value} value={day.value}>{day.label}</option>
                                            ))}
                                        </>
                                    )}
                                </select>
                            </div>
                        )}

                        {payrollType === 'HOURLY' && (
                            <div className="col-span-2 sm:col-span-3 lg:col-span-6 mt-1">
                                <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">Select Hourly Period</label>
                                <select
                                    value={selectedHourlyPeriod}
                                    onChange={(e) => setSelectedHourlyPeriod(e.target.value)}
                                    className="w-full max-w-xs px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm font-medium text-gray-800 focus:ring-2 focus:ring-purple-500 focus:border-purple-500 outline-none transition-all shadow-sm h-[40px]"
                                >
                                    {availableHourlyPeriods.length === 0 ? (
                                        <option value="">No hourly payroll generated for this month</option>
                                    ) : (
                                        <>
                                            <option value="ALL">All Hourly Records</option>
                                            {availableHourlyPeriods.map(period => (
                                                <option key={period.value} value={period.value}>{period.label}</option>
                                            ))}
                                        </>
                                    )}
                                </select>
                            </div>
                        )}

                        <div className="col-span-2 sm:col-span-3 lg:col-span-6 mt-2 flex flex-wrap items-center gap-6 pt-3 border-t border-gray-100">
                            <span className="text-xs font-bold text-gray-500 uppercase tracking-wider">Options:</span>
                            <label className="flex items-center gap-2 cursor-pointer select-none">
                                <input
                                    type="checkbox"
                                    checked={includeOT}
                                    onChange={(e) => setIncludeOT(e.target.checked)}
                                    className="rounded border-gray-300 text-purple-600 focus:ring-purple-500 w-4 h-4 cursor-pointer"
                                />
                                <span className="text-sm font-medium text-gray-700">Include Overtime (OT)</span>
                            </label>
                            <label className="flex items-center gap-2 cursor-pointer select-none">
                                <input
                                    type="checkbox"
                                    checked={includeAdvanceGiven}
                                    onChange={(e) => setIncludeAdvanceGiven(e.target.checked)}
                                    className="rounded border-gray-300 text-purple-600 focus:ring-purple-500 w-4 h-4 cursor-pointer"
                                />
                                <span className="text-sm font-medium text-gray-700">Include Advance Given (Earnings)</span>
                            </label>
                            <label className="flex items-center gap-2 cursor-pointer select-none">
                                <input
                                    type="checkbox"
                                    checked={includeAdvanceDeduction}
                                    onChange={(e) => setIncludeAdvanceDeduction(e.target.checked)}
                                    className="rounded border-gray-300 text-purple-600 focus:ring-purple-500 w-4 h-4 cursor-pointer"
                                />
                                <span className="text-sm font-medium text-gray-700">Include Advance Deduction (Deductions)</span>
                            </label>
                        </div>
                    </div>

                    {/* Bottom Search & Action Bar */}
                    <div className="pt-4 border-t border-gray-100 flex flex-col md:flex-row items-center justify-between gap-4">
                        {/* Search Bar */}
                        <div className="w-full md:max-w-md relative">
                            <span className="absolute inset-y-0 left-0 flex items-center pl-3.5 pointer-events-none">
                                <svg className="w-4 h-4 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                                </svg>
                            </span>
                            <input
                                type="text"
                                placeholder="Search employee by name, ID or code..."
                                value={searchTerm}
                                onChange={(e) => setSearchTerm(e.target.value)}
                                className="w-full pl-10 pr-8 py-2 bg-gray-50 border border-gray-300 rounded-lg text-sm font-medium focus:bg-white focus:ring-2 focus:ring-purple-500 focus:border-transparent outline-none transition-all h-[42px]"
                            />
                            {searchTerm && (
                                <button
                                    onClick={() => setSearchTerm('')}
                                    className="absolute inset-y-0 right-0 flex items-center pr-3 text-gray-400 hover:text-gray-600 cursor-pointer"
                                >
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" /></svg>
                                </button>
                            )}
                        </div>

                        {/* Action Buttons */}
                        <div className="w-full md:w-auto flex flex-wrap items-center gap-3 justify-end">
                            {(selectedDepartmentId || selectedSubdepartmentId || selectedDesignationId || selectedBankType || searchTerm) && (
                                <button
                                    onClick={() => {
                                        setSelectedDepartmentId('');
                                        setSelectedSubdepartmentId('');
                                        setSelectedDesignationId('');
                                        setSelectedBankType('');
                                        setSearchTerm('');
                                    }}
                                    className="px-3.5 py-2 text-xs font-semibold text-gray-600 hover:text-gray-800 bg-gray-100 hover:bg-gray-200 rounded-lg transition-all h-[42px] flex items-center gap-1.5 cursor-pointer"
                                >
                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                                    Reset Filters
                                </button>
                            )}

                            {(hasPermission('CONSOLIDATED_SALARY_SLIP', 'view') || hasPermission('REPORTS', 'view')) && (
                                <>
                                    <button
                                        onClick={() => setShowCustomTemplateModal(true)}
                                        disabled={payrollRecords.length === 0}
                                        className="inline-flex items-center px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded-lg disabled:opacity-50 disabled:cursor-not-allowed transition-all shadow-md active:scale-95 h-[42px] cursor-pointer text-sm gap-2 whitespace-nowrap"
                                    >
                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 17V7m0 10a2 2 0 01-2 2H5a2 2 0 01-2-2V7a2 2 0 012-2h2a2 2 0 012 2m0 10a2 2 0 002 2h2a2 2 0 002-2M9 7a2 2 0 012-2h2a2 2 0 012 2m0 10V7m0 10a2 2 0 002 2h2a2 2 0 002-2V7a2 2 0 00-2-2h-2a2 2 0 00-2 2" />
                                        </svg>
                                        Custom Template
                                    </button>
                                    <button
                                        onClick={() => handleSendWhatsAppSalaries()}
                                        disabled={sendingWhatsApp || (payrollRecords.length === 0)}
                                        className="inline-flex items-center px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-lg disabled:opacity-50 disabled:cursor-not-allowed transition-all shadow-md active:scale-95 h-[42px] cursor-pointer text-sm gap-2"
                                    >
                                        {sendingWhatsApp ? (
                                            <>
                                                <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-white" fill="none" viewBox="0 0 24 24">
                                                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                                                </svg>
                                                Sending WhatsApp...
                                            </>
                                        ) : (
                                            <>
                                                <svg className="w-4 h-4 text-white fill-current" viewBox="0 0 24 24">
                                                    <path d="M.057 24l1.687-6.163c-1.041-1.804-1.588-3.849-1.587-5.946.003-6.556 5.338-11.891 11.893-11.891 3.181.001 6.167 1.24 8.413 3.488 2.245 2.248 3.481 5.236 3.48 8.414-.003 6.557-5.338 11.892-11.893 11.892-1.99-.001-3.951-.5-5.688-1.448l-6.305 1.654zm6.597-3.807c1.676.995 3.276 1.591 5.392 1.592 5.448 0 9.886-4.434 9.889-9.885.002-5.462-4.415-9.89-9.881-9.892-5.452 0-9.887 4.434-9.889 9.884-.001 2.225.651 3.891 1.746 5.634l-.999 3.648 3.742-.981zm11.387-5.464c-.074-.124-.272-.198-.57-.347-.297-.149-1.758-.868-2.031-.967-.272-.099-.47-.149-.669.149-.198.297-.768.967-.941 1.165-.173.198-.347.223-.644.074-.297-.149-1.255-.462-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.297-.347.446-.521.151-.172.2-.296.3-.495.099-.198.05-.372-.025-.521-.075-.148-.669-1.611-.916-2.206-.242-.579-.487-.501-.669-.51l-.57-.01c-.198 0-.52.074-.792.372s-1.04 1.016-1.04 2.479 1.065 2.876 1.213 3.074c.149.198 2.095 3.2 5.076 4.487.709.306 1.263.489 1.694.626.712.226 1.36.194 1.872.118.571-.085 1.758-.719 2.006-1.413.248-.695.248-1.29.173-1.414z" />
                                                </svg>
                                                {selectedEmployeeIds.size > 0 ? `WhatsApp Slips (${selectedEmployeeIds.size})` : 'WhatsApp Slips (All)'}
                                            </>
                                        )}
                                    </button>

                                    <div className="relative group">
                                        <button
                                            disabled={exporting || exportingBankLetter || exportingSBI || exportingIndianBank || exportingOtherBanksStatement || exportingOtherBank || exportingWagesRegister || exportingSalaryRegister || exportingCustomExcel || payrollRecords.length === 0}
                                            className="inline-flex items-center px-5 py-2.5 bg-blue-600 text-white font-semibold rounded-lg shadow-md hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-all h-[42px] cursor-pointer whitespace-nowrap"
                                        >
                                            {(exporting || exportingBankLetter || exportingSBI || exportingIndianBank || exportingOtherBanksStatement || exportingOtherBank || exportingWagesRegister || exportingSalaryRegister || exportingCustomExcel) ? (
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
                                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                                                    </svg>
                                                    Export Options
                                                    <svg className="w-4 h-4 ml-1.5 opacity-70" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7" />
                                                    </svg>
                                                </>
                                            )}
                                        </button>

                                        <div className="absolute right-0 mt-2 w-64 bg-white border border-gray-100 rounded-xl shadow-xl opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all duration-200 z-50 overflow-hidden origin-top-right transform group-hover:translate-y-0 translate-y-1">
                                            <div className="py-1">
                                                <button
                                                    onClick={handleBulkDownload}
                                                    disabled={exporting}
                                                    className="w-full text-left px-4 py-3 text-sm font-medium text-gray-700 hover:bg-indigo-50 hover:text-indigo-700 flex items-center transition-colors border-b border-gray-50"
                                                >
                                                    <svg className="w-4 h-4 mr-3 text-indigo-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
                                                    </svg>
                                                    {selectedEmployeeIds.size > 0 ? `Download Salary Slips (${selectedEmployeeIds.size})` : 'Download All Salary Slips (PDF)'}
                                                </button>
                                                <button
                                                    onClick={handleBankLetterDownload}
                                                    disabled={exportingBankLetter}
                                                    className="w-full text-left px-4 py-3 text-sm font-medium text-gray-700 hover:bg-purple-50 hover:text-purple-700 flex items-center transition-colors border-b border-gray-50 last:border-0"
                                                >
                                                    <svg className="w-4 h-4 mr-3 text-purple-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" />
                                                    </svg>
                                                    {selectedEmployeeIds.size > 0 ? `Bank Salary Letter (${selectedEmployeeIds.size})` : 'Bank Salary Letter (PDF)'}
                                                </button>
                                                {enabledExportFormats.has('sbi_format') && (
                                                <button
                                                    onClick={handleSBIExport}
                                                    disabled={exportingSBI}
                                                    className="w-full text-left px-4 py-3 text-sm font-medium text-gray-700 hover:bg-blue-50 hover:text-blue-700 flex items-center transition-colors border-b border-gray-50 last:border-0"
                                                >
                                                    <svg className="w-4 h-4 mr-3 text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                                    </svg>
                                                    Export SBI Format
                                                </button>
                                                )}
                                                {enabledExportFormats.has('indian_bank') && (
                                                <div className="border-b border-gray-50">
                                                    <button
                                                        type="button"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            setOpenBankFormatMenu(prev => prev === 'indianBank' ? null : 'indianBank');
                                                        }}
                                                        disabled={exportingIndianBank}
                                                        className="w-full text-left px-4 py-3 text-sm font-medium text-gray-700 hover:bg-amber-50 hover:text-amber-700 flex items-center justify-between transition-colors"
                                                    >
                                                        <span className="flex items-center">
                                                            <svg className="w-4 h-4 mr-3 text-amber-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                                            </svg>
                                                            Export Indian Bank
                                                        </span>
                                                        <svg className={`w-3.5 h-3.5 text-gray-400 transition-transform ${openBankFormatMenu === 'indianBank' ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7" />
                                                        </svg>
                                                    </button>
                                                    {openBankFormatMenu === 'indianBank' && (
                                                        <div className="flex items-center gap-2 px-4 pb-3 pt-1 bg-amber-50/40">
                                                            <button
                                                                type="button"
                                                                onClick={() => handleIndianBankExport('excel')}
                                                                disabled={exportingIndianBank}
                                                                className="flex-1 py-1.5 px-2.5 text-xs font-semibold text-emerald-700 bg-white border border-emerald-200 hover:bg-emerald-50 transition-colors cursor-pointer"
                                                            >
                                                                Excel (.xlsx)
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => handleIndianBankExport('pdf')}
                                                                disabled={exportingIndianBank}
                                                                className="flex-1 py-1.5 px-2.5 text-xs font-semibold text-rose-700 bg-white border border-rose-200 hover:bg-rose-50 transition-colors cursor-pointer"
                                                            >
                                                                PDF (.pdf)
                                                            </button>
                                                        </div>
                                                    )}
                                                </div>
                                                )}
                                                {enabledExportFormats.has('other_banks_format') && (
                                                <div className="border-b border-gray-50">
                                                    <button
                                                        type="button"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            setOpenBankFormatMenu(prev => prev === 'otherBanksFormat' ? null : 'otherBanksFormat');
                                                        }}
                                                        disabled={exportingOtherBanksStatement}
                                                        className="w-full text-left px-4 py-3 text-sm font-medium text-gray-700 hover:bg-rose-50 hover:text-rose-700 flex items-center justify-between transition-colors"
                                                    >
                                                        <span className="flex items-center">
                                                            <svg className="w-4 h-4 mr-3 text-rose-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                                            </svg>
                                                            Export Other Banks (Format)
                                                        </span>
                                                        <svg className={`w-3.5 h-3.5 text-gray-400 transition-transform ${openBankFormatMenu === 'otherBanksFormat' ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7" />
                                                        </svg>
                                                    </button>
                                                    {openBankFormatMenu === 'otherBanksFormat' && (
                                                        <div className="flex items-center gap-2 px-4 pb-3 pt-1 bg-rose-50/40">
                                                            <button
                                                                type="button"
                                                                onClick={() => handleOtherBanksStatementExport('excel')}
                                                                disabled={exportingOtherBanksStatement}
                                                                className="flex-1 py-1.5 px-2.5 text-xs font-semibold text-emerald-700 bg-white border border-emerald-200 hover:bg-emerald-50 transition-colors cursor-pointer"
                                                            >
                                                                Excel (.xlsx)
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => handleOtherBanksStatementExport('pdf')}
                                                                disabled={exportingOtherBanksStatement}
                                                                className="flex-1 py-1.5 px-2.5 text-xs font-semibold text-rose-700 bg-white border border-rose-200 hover:bg-rose-50 transition-colors cursor-pointer"
                                                            >
                                                                PDF (.pdf)
                                                            </button>
                                                        </div>
                                                    )}
                                                </div>
                                                )}
                                                {enabledExportFormats.has('other_banks') && (
                                                <button
                                                    onClick={handleOtherBankExport}
                                                    disabled={exportingOtherBank}
                                                    className="w-full text-left px-4 py-3 text-sm font-medium text-gray-700 hover:bg-orange-50 hover:text-orange-700 flex items-center transition-colors border-b border-gray-50"
                                                >
                                                    <svg className="w-4 h-4 mr-3 text-orange-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                                    </svg>
                                                    Export Other Banks
                                                </button>
                                                )}
                                                {enabledExportFormats.has('wages_register') && (
                                                <button
                                                    onClick={handleWagesRegisterExport}
                                                    className="w-full text-left px-4 py-3 text-sm font-medium text-gray-700 hover:bg-green-50 hover:text-green-700 flex items-center transition-colors border-b border-gray-50"
                                                    disabled={exportingWagesRegister}
                                                >
                                                    <svg className="w-4 h-4 mr-3 text-green-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                                    </svg>
                                                    {exportingWagesRegister ? 'Exporting...' : 'Export Wages Register'}
                                                </button>
                                                )}
                                                {enabledExportFormats.has('wages_report_1') && (
                                                <button
                                                    onClick={handleWagesReport1Export}
                                                    className="w-full text-left px-4 py-3 text-sm font-medium text-gray-700 hover:bg-emerald-50 hover:text-emerald-700 flex items-center transition-colors border-b border-gray-50"
                                                    disabled={exportingWagesReport1}
                                                >
                                                    <svg className="w-4 h-4 mr-3 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                                    </svg>
                                                    {exportingWagesReport1 ? 'Exporting...' : 'Wages Report 1'}
                                                </button>
                                                )}
                                                {enabledExportFormats.has('salary_statement') && (
                                                <button
                                                    onClick={handleSalaryRegisterExport}
                                                    className={`w-full text-left px-4 py-3 text-sm font-medium text-gray-700 hover:bg-teal-50 hover:text-teal-700 flex items-center transition-colors ${savedExportTemplates.length > 0 ? 'border-b border-gray-50' : ''}`}
                                                    disabled={exportingSalaryRegister}
                                                >
                                                    <svg className="w-4 h-4 mr-3 text-teal-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                                    </svg>
                                                    {exportingSalaryRegister ? 'Exporting...' : 'Export Salary Statement'}
                                                </button>
                                                )}
                                                {savedExportTemplates.map((tpl, idx) => (
                                                    <button
                                                        key={tpl.id || tpl.name}
                                                        onClick={() => handleCustomExcelExport(tpl.columns, tpl.name)}
                                                        disabled={exportingCustomExcel}
                                                        className={`w-full text-left px-4 py-3 text-sm font-medium text-gray-700 hover:bg-emerald-50 hover:text-emerald-700 flex items-center transition-colors ${idx < savedExportTemplates.length - 1 ? 'border-b border-gray-50' : ''}`}
                                                    >
                                                        <svg className="w-4 h-4 mr-3 text-emerald-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                                        </svg>
                                                        <span className="truncate">{tpl.name}</span>
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    </div>
                                </>
                            )}
                        </div>
                    </div>
                </div>

                {/* Data Table */}
                <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
                    {loading ? (
                        <div className="flex flex-col items-center justify-center py-20">
                            <div className="w-12 h-12 border-4 border-purple-200 border-t-purple-600 rounded-full animate-spin"></div>
                            <p className="mt-4 text-gray-500 font-medium">Fetching payroll records...</p>
                        </div>
                    ) : payrollRecords.length === 0 ? (
                        <div className="flex flex-col items-center justify-center py-20 text-center">
                            <div className="w-20 h-20 bg-gray-50 rounded-full flex items-center justify-center mb-4">
                                <svg className="w-10 h-10 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                </svg>
                            </div>
                            <h3 className="text-lg font-semibold text-gray-900">No records found</h3>
                            <p className="text-gray-500 mt-1">No payroll has been generated for {selectedMonthLabel} {selectedYear}.</p>
                        </div>
                    ) : (
                        <>
                            {/* Desktop Table View */}
                            <div className="hidden md:block overflow-x-auto">
                                <table className="w-full text-left border-collapse">
                                    <thead className="bg-gray-50 border-b border-gray-200">
                                        <tr>
                                            <th className="px-6 py-4 w-10 border-r border-gray-200 cursor-pointer select-none" onClick={toggleSelectAll}>
                                                <input
                                                    type="checkbox"
                                                    checked={filteredPayrollRecords.length > 0 && selectedEmployeeIds.size === filteredPayrollRecords.length}
                                                    onChange={() => { }} // handled by th onClick
                                                    className="w-4 h-4 text-purple-600 border-gray-300 rounded focus:ring-purple-500 pointer-events-none"
                                                />
                                            </th>
                                            <th className="px-6 py-4 text-xs font-bold text-gray-600 uppercase tracking-wider border-r border-gray-200">Name</th>
                                            <th className="px-6 py-4 text-xs font-bold text-gray-600 uppercase tracking-wider text-center border-r border-gray-200">Working Days / Hours</th>
                                            <th className="px-6 py-4 text-xs font-bold text-gray-600 uppercase tracking-wider text-center border-r border-gray-200">Rate / 1 Day Salary</th>
                                            <th className="px-6 py-4 text-xs font-bold text-gray-600 uppercase tracking-wider text-center border-r border-gray-200">No. of Leave</th>
                                            <th className="px-6 py-4 text-xs font-bold text-gray-600 uppercase tracking-wider text-right text-green-700 border-r border-gray-200">Total Salary</th>
                                            <th className="px-6 py-4 text-xs font-bold text-gray-600 uppercase tracking-wider text-center">Actions</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-100">
                                        {filteredPayrollRecords
                                            .sort((a, b) => formatEmployeeName(a.pr_first_name, a.pr_middle_name, a.pr_last_name).localeCompare(formatEmployeeName(b.pr_first_name, b.pr_middle_name, b.pr_last_name)))
                                            .map((record) => (
                                                <tr key={record.pr_payroll_id} className={`hover:bg-purple-50/30 transition-colors ${selectedEmployeeIds.has(record.pr_employee_id) ? 'bg-purple-50/50' : ''}`}>
                                                    <td className="px-6 py-4 border-r border-gray-200 cursor-pointer select-none" onClick={() => toggleEmployeeSelection(record.pr_employee_id)}>
                                                        <input
                                                            type="checkbox"
                                                            checked={selectedEmployeeIds.has(record.pr_employee_id)}
                                                            onChange={() => { }} // handled by td onClick
                                                            className="w-4 h-4 text-purple-600 border-gray-300 rounded focus:ring-purple-500 pointer-events-none"
                                                        />
                                                    </td>
                                                    <td className="px-6 py-4 border-r border-gray-200">
                                                        <div className="font-semibold text-gray-900 flex items-center gap-1.5">
                                                            <span>{formatEmployeeName(record.pr_first_name, record.pr_middle_name, record.pr_last_name)}</span>
                                                            {(() => {
                                                                const pType = getRecordPayrollType(record);
                                                                if (pType === 'HOURLY') return <span className="px-1.5 py-0.5 text-[9px] bg-amber-100 text-amber-700 rounded-full font-bold">Hourly</span>;
                                                                if (pType === 'DAILY') return <span className="px-1.5 py-0.5 text-[9px] bg-emerald-100 text-emerald-700 rounded-full font-bold">Daily</span>;
                                                                if (pType === 'WEEKLY') return <span className="px-1.5 py-0.5 text-[9px] bg-purple-100 text-purple-700 rounded-full font-bold">Weekly</span>;
                                                                return null;
                                                            })()}
                                                        </div>
                                                        <div className="text-xs text-gray-500 font-mono">ID: {record.pr_employee_id}</div>
                                                        <div className="text-xs text-purple-700 font-medium mt-0.5">
                                                            {[record.pr_designation_name, record.pr_subcategory_name].filter(Boolean).join(' | ')}
                                                        </div>
                                                    </td>
                                                    <td className="px-6 py-4 text-center border-r border-gray-200">
                                                        {getRecordPayrollType(record) === 'HOURLY' ? (
                                                            <>
                                                                <div className="text-sm font-bold text-amber-700">{Number(record.pr_total_work_hours || 0) > 0 ? `${Number(record.pr_total_work_hours).toFixed(1)} hrs` : `${record.pr_present_days} days`}</div>
                                                                <div className="text-[10px] text-gray-400">{record.pr_present_days} days logged</div>
                                                            </>
                                                        ) : (
                                                            <>
                                                                <div className="text-sm font-bold text-gray-700">{record.pr_present_days}</div>
                                                                <div className="text-[10px] text-gray-400">Out of {record.pr_total_working_days}</div>
                                                            </>
                                                        )}
                                                        {/* OT Display */}
                                                        {!record.is_ot_assigned ? (
                                                            <div className="text-[10px] text-gray-400 font-medium mt-1">OT Not Assigned to this Employee</div>
                                                        ) : Number(record.pr_ot_hours || 0) > 0 ? (
                                                            <div className="text-[10px] text-blue-600 font-semibold mt-1">
                                                                OT: {formatHoursToHM(Number(record.pr_ot_hours || 0))} (₹{Number(record.pr_ot_amount || 0).toFixed(2)})
                                                            </div>
                                                        ) : (
                                                            <div className="text-[10px] text-gray-500 font-medium mt-1">
                                                                OT: 0m (₹0.00)
                                                            </div>
                                                        )}
                                                    </td>
                                                    <td className="px-6 py-4 text-center border-r border-gray-200">
                                                        <div className="text-sm font-medium text-gray-700">
                                                            {(() => {
                                                                const pType = getRecordPayrollType(record);
                                                                if (pType === 'HOURLY') {
                                                                    const hourlyRate = Number(record.pr_hourly_rate) || (record.pr_ctc_monthly ? Math.round((Number(record.pr_ctc_monthly) / (30 * 8)) * 100) / 100 : 0);
                                                                    return hourlyRate > 0 ? `₹${hourlyRate.toFixed(2)}/hr` : '-';
                                                                }
                                                                return record.pr_total_working_days > 0
                                                                    ? formatCurrencyRounded((record.pr_ctc_monthly || record.pr_gross_salary) / record.pr_total_working_days)
                                                                    : formatCurrencyRounded(0);
                                                            })()}
                                                        </div>
                                                    </td>
                                                    <td className="px-6 py-4 text-center border-r border-gray-200">
                                                        <div className={`text-sm font-bold ${record.pr_lop_days > 0 ? 'text-red-600' : 'text-gray-500'}`}>
                                                            {record.pr_lop_days}
                                                        </div>
                                                    </td>
                                                    <td className="px-6 py-4 text-right border-r border-gray-200">
                                                        <div className="font-extrabold text-green-700 text-base">{formatCurrencyRounded(getEffectiveNetSalary(record))}</div>
                                                    </td>
                                                    <td className="px-6 py-4 text-center">
                                                        <div className="flex items-center justify-center gap-2">
                                                            <button
                                                                onClick={() => handleSendWhatsAppSalaries(record.pr_employee_id)}
                                                                disabled={sendingWhatsApp}
                                                                title="Send Salary Slip via WhatsApp"
                                                                className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-emerald-300 text-emerald-700 bg-emerald-50 hover:bg-emerald-600 hover:text-white rounded-md transition-all text-xs font-semibold cursor-pointer shadow-sm disabled:opacity-50"
                                                            >
                                                                <svg className="w-3.5 h-3.5 fill-current" viewBox="0 0 24 24">
                                                                    <path d="M.057 24l1.687-6.163c-1.041-1.804-1.588-3.849-1.587-5.946.003-6.556 5.338-11.891 11.893-11.891 3.181.001 6.167 1.24 8.413 3.488 2.245 2.248 3.481 5.236 3.48 8.414-.003 6.557-5.338 11.892-11.893 11.892-1.99-.001-3.951-.5-5.688-1.448l-6.305 1.654zm6.597-3.807c1.676.995 3.276 1.591 5.392 1.592 5.448 0 9.886-4.434 9.889-9.885.002-5.462-4.415-9.89-9.881-9.892-5.452 0-9.887 4.434-9.889 9.884-.001 2.225.651 3.891 1.746 5.634l-.999 3.648 3.742-.981zm11.387-5.464c-.074-.124-.272-.198-.57-.347-.297-.149-1.758-.868-2.031-.967-.272-.099-.47-.149-.669.149-.198.297-.768.967-.941 1.165-.173.198-.347.223-.644.074-.297-.149-1.255-.462-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.297-.347.446-.521.151-.172.2-.296.3-.495.099-.198.05-.372-.025-.521-.075-.148-.669-1.611-.916-2.206-.242-.579-.487-.501-.669-.51l-.57-.01c-.198 0-.52.074-.792.372s-1.04 1.016-1.04 2.479 1.065 2.876 1.213 3.074c.149.198 2.095 3.2 5.076 4.487.709.306 1.263.489 1.694.626.712.226 1.36.194 1.872.118.571-.085 1.758-.719 2.006-1.413.248-.695.248-1.29.173-1.414z" />
                                                                </svg>
                                                                WhatsApp
                                                            </button>
                                                            <button
                                                                onClick={() => router.push(`/payroll/view/${record.pr_employee_id}?month=${record.pr_payroll_month}&includeOT=${includeOT}&includeAdvanceGiven=${includeAdvanceGiven}&includeAdvanceDeduction=${includeAdvanceDeduction}`)}
                                                                className="inline-flex items-center px-3 py-1.5 border border-purple-200 text-purple-600 font-semibold rounded-md hover:bg-purple-600 hover:text-white transition-all text-xs"
                                                            >
                                                                View Details
                                                            </button>
                                                        </div>
                                                    </td>
                                                </tr>
                                            ))}
                                    </tbody>
                                    <tfoot className="bg-gray-50 font-bold border-t border-gray-200">
                                        <tr>
                                            <td colSpan={5} className="px-6 py-4 text-gray-900 text-base">Grand Total ({filteredPayrollRecords.length} Employees)</td>
                                            <td className="px-6 py-4 text-right text-green-800 text-lg">
                                                {formatCurrencyRounded(grandTotal)}
                                            </td>
                                            <td></td>
                                        </tr>
                                    </tfoot>
                                </table>
                            </div>

                            {/* Mobile Cards View */}
                            <div className="block md:hidden divide-y divide-gray-200">
                                <div className="p-3 bg-purple-50/70 border-b border-purple-100 flex items-center justify-between text-xs font-semibold text-purple-900">
                                    <span>Grand Total ({filteredPayrollRecords.length} Employees):</span>
                                    <span className="text-sm font-extrabold text-green-700">{formatCurrencyRounded(grandTotal)}</span>
                                </div>
                                {filteredPayrollRecords
                                    .sort((a, b) => formatEmployeeName(a.pr_first_name, a.pr_middle_name, a.pr_last_name).localeCompare(formatEmployeeName(b.pr_first_name, b.pr_middle_name, b.pr_last_name)))
                                    .map((record) => (
                                        <div key={`mobile-slip-${record.pr_payroll_id}`} className="p-4 space-y-3 bg-white">
                                            <div className="flex items-start justify-between">
                                                <div className="flex items-center gap-3">
                                                    <input
                                                        type="checkbox"
                                                        checked={selectedEmployeeIds.has(record.pr_employee_id)}
                                                        onChange={() => toggleEmployeeSelection(record.pr_employee_id)}
                                                        className="w-4 h-4 text-purple-600 border-gray-300 rounded focus:ring-purple-500"
                                                    />
                                                    <div>
                                                        <div className="text-base font-semibold text-gray-900 flex items-center gap-1.5">
                                                            <span>{formatEmployeeName(record.pr_first_name, record.pr_middle_name, record.pr_last_name)}</span>
                                                            {(() => {
                                                                const pType = getRecordPayrollType(record);
                                                                if (pType === 'HOURLY') return <span className="px-1.5 py-0.5 text-[9px] bg-amber-100 text-amber-700 rounded-full font-bold">Hourly</span>;
                                                                if (pType === 'DAILY') return <span className="px-1.5 py-0.5 text-[9px] bg-emerald-100 text-emerald-700 rounded-full font-bold">Daily</span>;
                                                                if (pType === 'WEEKLY') return <span className="px-1.5 py-0.5 text-[9px] bg-purple-100 text-purple-700 rounded-full font-bold">Weekly</span>;
                                                                return null;
                                                            })()}
                                                        </div>
                                                        <div className="text-xs text-gray-500 font-mono">ID: {record.pr_employee_id}</div>
                                                        <div className="text-xs text-purple-700 font-medium">
                                                            {[record.pr_designation_name, record.pr_subcategory_name].filter(Boolean).join(' | ')}
                                                        </div>
                                                    </div>
                                                </div>
                                            </div>

                                            <div className="grid grid-cols-3 gap-2 text-xs bg-gray-50 p-2.5 rounded-lg border border-gray-100 text-center">
                                                <div>
                                                    <span className="text-gray-500 block text-[10px]">{getRecordPayrollType(record) === 'HOURLY' ? 'Work Hours' : 'Working Days'}</span>
                                                    <span className="font-bold text-gray-800">
                                                        {getRecordPayrollType(record) === 'HOURLY'
                                                            ? (Number(record.pr_total_work_hours || 0) > 0 ? `${Number(record.pr_total_work_hours).toFixed(1)} hrs` : `${record.pr_present_days} d`)
                                                            : `${record.pr_present_days} / ${record.pr_total_working_days}`
                                                        }
                                                    </span>
                                                    {!record.is_ot_assigned ? (
                                                        <div className="text-[10px] text-gray-400 font-medium mt-0.5">OT Not Assigned to this Employee</div>
                                                    ) : Number(record.pr_ot_hours || 0) > 0 ? (
                                                        <div className="text-[10px] text-blue-600 font-semibold mt-0.5">
                                                            OT: {formatHoursToHM(Number(record.pr_ot_hours || 0))} (₹{Number(record.pr_ot_amount || 0).toFixed(2)})
                                                        </div>
                                                    ) : (
                                                        <div className="text-[10px] text-gray-500 font-medium mt-0.5">
                                                            OT: 0m (₹0.00)
                                                        </div>
                                                    )}
                                                </div>
                                                <div>
                                                    <span className="text-gray-500 block text-[10px]">{getRecordPayrollType(record) === 'HOURLY' ? 'Hourly Rate' : '1 Day Rate'}</span>
                                                    <span className="font-medium text-gray-800">
                                                        {(() => {
                                                            const pType = getRecordPayrollType(record);
                                                            if (pType === 'HOURLY') {
                                                                const hourlyRate = Number(record.pr_hourly_rate) || (record.pr_ctc_monthly ? Math.round((Number(record.pr_ctc_monthly) / (30 * 8)) * 100) / 100 : 0);
                                                                return hourlyRate > 0 ? `₹${hourlyRate.toFixed(2)}/hr` : '-';
                                                            }
                                                            return record.pr_total_working_days > 0
                                                                ? formatCurrencyRounded((record.pr_ctc_monthly || record.pr_gross_salary) / record.pr_total_working_days)
                                                                : formatCurrencyRounded(0);
                                                        })()}
                                                    </span>
                                                </div>
                                                <div>
                                                    <span className="text-gray-500 block text-[10px]">Leave Days</span>
                                                    <span className={`font-bold ${record.pr_lop_days > 0 ? 'text-red-600' : 'text-gray-700'}`}>
                                                        {record.pr_lop_days}
                                                    </span>
                                                </div>
                                            </div>

                                            <div className="flex items-center justify-between pt-1 border-t border-gray-100">
                                                <div>
                                                    <span className="text-xs text-gray-500 block">Total Net Salary</span>
                                                    <span className="text-base font-extrabold text-green-700">{formatCurrencyRounded(getEffectiveNetSalary(record))}</span>
                                                </div>
                                                <div className="flex items-center gap-2">
                                                    <button
                                                        onClick={() => handleSendWhatsAppSalaries(record.pr_employee_id)}
                                                        disabled={sendingWhatsApp}
                                                        title="Send WhatsApp Slip"
                                                        className="px-2.5 py-1.5 border border-emerald-300 text-emerald-700 bg-emerald-50 hover:bg-emerald-600 hover:text-white rounded-md text-xs font-semibold disabled:opacity-50 flex items-center gap-1"
                                                    >
                                                        <svg className="w-3.5 h-3.5 fill-current" viewBox="0 0 24 24">
                                                            <path d="M.057 24l1.687-6.163c-1.041-1.804-1.588-3.849-1.587-5.946.003-6.556 5.338-11.891 11.893-11.891 3.181.001 6.167 1.24 8.413 3.488 2.245 2.248 3.481 5.236 3.48 8.414-.003 6.557-5.338 11.892-11.893 11.892-1.99-.001-3.951-.5-5.688-1.448l-6.305 1.654zm6.597-3.807c1.676.995 3.276 1.591 5.392 1.592 5.448 0 9.886-4.434 9.889-9.885.002-5.462-4.415-9.89-9.881-9.892-5.452 0-9.887 4.434-9.889 9.884-.001 2.225.651 3.891 1.746 5.634l-.999 3.648 3.742-.981zm11.387-5.464c-.074-.124-.272-.198-.57-.347-.297-.149-1.758-.868-2.031-.967-.272-.099-.47-.149-.669.149-.198.297-.768.967-.941 1.165-.173.198-.347.223-.644.074-.297-.149-1.255-.462-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.297-.347.446-.521.151-.172.2-.296.3-.495.099-.198.05-.372-.025-.521-.075-.148-.669-1.611-.916-2.206-.242-.579-.487-.501-.669-.51l-.57-.01c-.198 0-.52.074-.792.372s-1.04 1.016-1.04 2.479 1.065 2.876 1.213 3.074c.149.198 2.095 3.2 5.076 4.487.709.306 1.263.489 1.694.626.712.226 1.36.194 1.872.118.571-.085 1.758-.719 2.006-1.413.248-.695.248-1.29.173-1.414z" />
                                                        </svg>
                                                        WhatsApp
                                                    </button>
                                                    <button
                                                        onClick={() => router.push(`/payroll/view/${record.pr_employee_id}?month=${record.pr_payroll_month}&includeOT=${includeOT}&includeAdvanceGiven=${includeAdvanceGiven}&includeAdvanceDeduction=${includeAdvanceDeduction}`)}
                                                        className="px-3 py-1.5 border border-purple-200 text-purple-600 font-semibold rounded-md hover:bg-purple-600 hover:text-white text-xs"
                                                    >
                                                        View
                                                    </button>
                                                </div>
                                            </div>
                                        </div>
                                    ))}
                            </div>
                        </>
                    )}
                </div>
            </div>

            {/* Custom Excel Template Modal */}
            <CustomExcelTemplateModal
                isOpen={showCustomTemplateModal}
                onClose={() => setShowCustomTemplateModal(false)}
                previewRows={(selectedEmployeeIds.size > 0
                    ? filteredPayrollRecords.filter(r => selectedEmployeeIds.has(r.pr_employee_id))
                    : filteredPayrollRecords
                ).map(r => ({
                    ...r,
                    pr_net_salary: getEffectiveNetSalary(r)
                }))}
                exporting={exportingCustomExcel}
                onExport={handleCustomExcelExport}
                onNotify={showMessage}
                onTemplatesChanged={fetchSavedExportTemplates}
                companySalaryComponentsConfig={activeCompanySalaryComponentsConfig}
            />

            {/* Report Preview Modal */}
            {showPreview && (
                <div
                    className="fixed z-[100] flex items-center justify-center p-3 sm:p-4 md:p-6 bg-black/60 backdrop-blur-sm"
                    style={
                        contentBounds
                            ? {
                                  top: `${contentBounds.top}px`,
                                  left: `${contentBounds.left}px`,
                                  width: `${contentBounds.width}px`,
                                  height: `${contentBounds.height}px`
                              }
                            : { inset: 0 }
                    }
                >
                    <div className="bg-white rounded-2xl shadow-2xl w-full max-w-5xl h-full max-h-full flex flex-col overflow-hidden animate-slide-in">
                        {/* Modal Header */}
                        <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between bg-white">
                            <div>
                                <h3 className="text-xl font-bold text-gray-900">{previewTitle}</h3>
                                <p className="text-sm text-gray-500 font-medium mt-0.5">{previewFilename}</p>
                            </div>

                            <div className="flex items-center gap-3">
                                <button
                                    onClick={confirmDownload}
                                    className="inline-flex items-center px-5 py-2.5 bg-green-600 text-white font-bold rounded-xl hover:bg-green-700 transition-all shadow-lg active:scale-95"
                                >
                                    <svg className="w-5 h-5 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                                    </svg>
                                    Download File
                                </button>
                                <button
                                    onClick={closePreview}
                                    className="p-2.5 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-xl transition-all"
                                >
                                    <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
                                    </svg>
                                </button>
                            </div>
                        </div>

                        {/* Modal Body - Iframe Preview */}
                        <div className="flex-1 bg-gray-100 relative">
                            <iframe
                                src={`${previewUrl}#toolbar=0`}
                                className="w-full h-full border-none"
                                title="Report Preview"
                            />
                        </div>

                        {/* Modal Footer */}
                        <div className="px-6 py-4 bg-gray-50 border-t border-gray-100 flex justify-between items-center">
                            <p className="text-xs text-gray-400 font-medium italic">Note: Use the download button above to save a copy to your device.</p>
                            <button
                                onClick={closePreview}
                                className="px-6 py-2 text-sm font-bold text-gray-600 hover:text-gray-900 transition-colors"
                            >
                                Close Preview
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <style jsx global>{`
                @keyframes slide-in {
                    from { transform: translateX(100%); opacity: 0; }
                    to { transform: translateX(0); opacity: 1; }
                }
                .animate-slide-in {
                    animation: slide-in 0.3s ease-out forwards;
                }
            `}</style>
        </div>
    );
}

export default function ConsolidatedSalarySlipPage() {
    return (
        <Suspense fallback={
            <div className="min-h-screen bg-gray-50 p-6 flex items-center justify-center">
                <div className="flex flex-col items-center gap-3">
                    <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
                    <span className="text-gray-600 font-medium">Loading Consolidated Salary Slips...</span>
                </div>
            </div>
        }>
            <ConsolidatedSalarySlipContent />
        </Suspense>
    );
}
