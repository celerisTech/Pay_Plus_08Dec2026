'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { FileSpreadsheet, FileText, Search, Loader2, X, Pencil, ReceiptText, ArrowLeft, Calendar } from 'lucide-react';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { resolveActiveCompany } from '@/app/utils/companyHelper';
import { fetchWithCache } from '@/lib/apiCache';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { useModal } from '@/components/ModalProvider';
import { loadJsPdf, loadXlsx } from '@/lib/lazy-export-libs';

interface MonthlyTdsRecord {
  emp_db_id: number;
  pr_employee_id: string | number;
  pr_employee_code: string;
  employee_name: string;
  pr_pan_number: string;
  pr_department_id: number | null;
  pr_department_name: string;
  pr_designation_name: string;
  pr_gross_salary: number;
  payroll_tds: number;
  manual_tds: number;
  total_tds: number;
  pr_net_salary: number;
  challan_no: string;
  challan_date: string;
  is_calculated?: boolean;
  calculation_status?: 'LOCKED' | 'NOT_CALCULATED';
}

interface EmployeeMonthRecord {
  emp_db_id: number;
  pr_employee_id: string | number;
  pr_employee_code: string;
  employee_name: string;
  pr_pan_number: string;
  month: string;
  total_tds: number;
  challan_no: string;
  challan_date: string;
  is_calculated?: boolean;
  calculation_status?: 'LOCKED' | 'NOT_CALCULATED';
}

interface SelectedEmployee {
  emp_db_id: number;
  pr_employee_id: string | number;
  employee_name: string;
  pr_pan_number: string;
}

interface FyMonthCol {
  key: string;
  label: string;
}

interface LedgerTdsRecord {
  emp_db_id: number;
  pr_employee_id: string | number;
  pr_employee_code: string;
  employee_name: string;
  pr_pan_number: string;
  pr_department_id: number | null;
  pr_department_name: string;
  months: Record<string, number>;
  fy_total: number;
}

interface CompanyDetails {
  pr_company_id?: number | null;
  pr_company_name?: string;
  pr_email?: string;
  pr_address_line1?: string;
  pr_address_line2?: string;
  pr_city?: string;
  pr_state?: string;
  pr_pincode?: string;
  pr_pan_number?: string;
  pr_tan_number?: string;
}

interface DepartmentOption {
  pr_department_id: number;
  pr_department_name: string;
}

interface ElectronApiWindow extends Window {
  electronAPI?: {
    saveFile?: (filename: string, data: Uint8Array) => Promise<{ success?: boolean; canceled?: boolean; error?: string }>;
  };
}

type ReportTab = 'MONTHLY' | 'LEDGER';

const formatINR = (amount: number): string =>
  `₹${Math.round(amount).toLocaleString('en-IN')}`;

const formatPdfINR = (amount: number): string =>
  `Rs. ${Math.round(amount).toLocaleString('en-IN')}`;

const getDefaultFyStartYear = (now: Date): number =>
  now.getMonth() + 1 >= 4 ? now.getFullYear() : now.getFullYear() - 1;

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const formatMonthLabel = (ym: string): string => {
  const [y, m] = ym.split('-').map(Number);
  if (!y || !m || m < 1 || m > 12) return ym;
  return `${MONTH_NAMES[m - 1]} ${y}`;
};

const formatDisplayDate = (dateStr: string): string => {
  if (!dateStr) return '-';
  const parts = dateStr.slice(0, 10).split('-');
  if (parts.length !== 3) return dateStr;
  return `${parts[2]}-${parts[1]}-${parts[0]}`;
};

export default function TDSReportPage() {
  const { hasPermission, user } = usePermissions();
  const { showAlert } = useModal();

  const currentDate = useMemo(() => new Date(), []);
  const initialMonthValue = `${currentDate.getFullYear()}-${String(currentDate.getMonth() + 1).padStart(2, '0')}`;
  const defaultFyStart = useMemo(() => getDefaultFyStartYear(currentDate), [currentDate]);

  const [activeTab, setActiveTab] = useState<ReportTab>('MONTHLY');
  const [selectedCompanyId, setSelectedCompanyId] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      try {
        const savedBiz = localStorage.getItem('selectedBusiness');
        if (savedBiz) {
          const parsed = JSON.parse(savedBiz);
          if (parsed?.id || parsed?.pr_company_id) {
            return String(parsed.id || parsed.pr_company_id);
          }
        }
        const savedSidebar = localStorage.getItem('sidebar-company-info');
        if (savedSidebar) {
          const parsed = JSON.parse(savedSidebar);
          if (parsed?.pr_company_id || parsed?.id) {
            return String(parsed.pr_company_id || parsed.id);
          }
        }
      } catch {}
    }
    return '';
  });

  const [companyDetails, setCompanyDetails] = useState<CompanyDetails | null>(null);
  const [departments, setDepartments] = useState<DepartmentOption[]>([]);
  const [selectedDepartmentId, setSelectedDepartmentId] = useState<string>('');
  const [selectedPeriod, setSelectedPeriod] = useState<string>(initialMonthValue);
  const [selectedFyStart, setSelectedFyStart] = useState<number>(defaultFyStart);
  const [searchTerm, setSearchTerm] = useState<string>('');

  const [monthlyRecords, setMonthlyRecords] = useState<MonthlyTdsRecord[]>([]);
  const [monthlyPrepState, setMonthlyPrepState] = useState<'NOT_CALCULATED' | 'PARTIAL' | 'COMPLETED'>('NOT_CALCULATED');
  const [monthlyPrepCounts, setMonthlyPrepCounts] = useState<{ lockedCount: number; remainingCount: number; totalEligibleCount: number }>({
    lockedCount: 0,
    remainingCount: 0,
    totalEligibleCount: 0,
  });
  const [monthlyChallan, setMonthlyChallan] = useState<{ challan_no: string; challan_date: string }>({
    challan_no: '',
    challan_date: '',
  });
  const [ledgerRecords, setLedgerRecords] = useState<LedgerTdsRecord[]>([]);
  const [fyMonths, setFyMonths] = useState<FyMonthCol[]>([]);
  const [ledgerMonthStates, setLedgerMonthStates] = useState<Record<string, 'NOT_CALCULATED' | 'PARTIAL' | 'COMPLETED'>>({});
  const [lockedMonthsByEmp, setLockedMonthsByEmp] = useState<Record<number, string[]>>({});
  const [ledgerPrepState, setLedgerPrepState] = useState<'NOT_CALCULATED' | 'COMPLETED'>('NOT_CALCULATED');

  const [loading, setLoading] = useState<boolean>(false);
  const [exportingExcel, setExportingExcel] = useState<boolean>(false);
  const [exportingPdf, setExportingPdf] = useState<boolean>(false);

  // Monthly Challan Modal
  const [challanModalOpen, setChallanModalOpen] = useState<boolean>(false);
  const [challanNoInput, setChallanNoInput] = useState<string>('');
  const [challanDateInput, setChallanDateInput] = useState<string>('');
  const [savingChallan, setSavingChallan] = useState<boolean>(false);

  // Employee Row Edit Modal (optional Challan override)
  const [editingRow, setEditingRow] = useState<(MonthlyTdsRecord | EmployeeMonthRecord) & { month?: string } | null>(null);
  const [rowChallanNoInput, setRowChallanNoInput] = useState<string>('');
  const [rowChallanDateInput, setRowChallanDateInput] = useState<string>('');
  const [savingRow, setSavingRow] = useState<boolean>(false);

  // Selected Employee All-Months View
  const [selectedEmployee, setSelectedEmployee] = useState<SelectedEmployee | null>(null);
  const [employeeMonthRecords, setEmployeeMonthRecords] = useState<EmployeeMonthRecord[]>([]);
  const [loadingEmployee, setLoadingEmployee] = useState<boolean>(false);

  const companyAddress = useMemo(() => {
    if (!companyDetails) return '';
    return [
      companyDetails.pr_address_line1,
      companyDetails.pr_address_line2,
      companyDetails.pr_city,
      companyDetails.pr_state,
      companyDetails.pr_pincode,
    ]
      .map((p) => String(p || '').trim().replace(/,+$/, ''))
      .filter(Boolean)
      .join(', ');
  }, [companyDetails]);

  const roleUpper = (user?.role || '').toUpperCase();
  const isDeptRestricted = (roleUpper === 'DEPT_HEAD' || roleUpper === 'DEPT_USER') && !!user?.departmentId;

  const canView =
    hasPermission('REPORTS', 'view') ||
    hasPermission('TDS_REPORT', 'view') ||
    hasPermission('PF_REPORT', 'view') ||
    hasPermission('PAYROLL', 'view') ||
    hasPermission('CONSOLIDATED_SALARY_SLIP', 'view');

  const fyOptions = useMemo(() => {
    const years: number[] = [];
    for (let y = defaultFyStart - 2; y <= defaultFyStart + 1; y++) {
      years.push(y);
    }
    return years;
  }, [defaultFyStart]);

  useEffect(() => {
    if (isDeptRestricted && user?.departmentId) {
      setSelectedDepartmentId(String(user.departmentId));
    }
  }, [isDeptRestricted, user?.departmentId]);

  useEffect(() => {
    const loadCompanies = async () => {
      try {
        const res = await fetchWithCache('/api/company');
        if (res?.success && Array.isArray(res.data)) {
          const resolved = resolveActiveCompany(res.data);
          if (resolved?.pr_company_id) {
            setSelectedCompanyId(String(resolved.pr_company_id));
          }
        }
      } catch (err) {
        console.error('Failed to load companies:', err);
      }
    };
    loadCompanies();

    const handleCompanySwitched = (e: Event) => {
      const detail = (e as CustomEvent<{ id?: number | string; pr_company_id?: number | string }>).detail;
      const newId = detail?.id || detail?.pr_company_id;
      if (newId) setSelectedCompanyId(String(newId));
    };
    window.addEventListener('company-switched', handleCompanySwitched);
    return () => window.removeEventListener('company-switched', handleCompanySwitched);
  }, []);

  useEffect(() => {
    if (!selectedCompanyId) {
      setDepartments([]);
      return;
    }
    fetchWithCache(`/api/department?companyId=${selectedCompanyId}`)
      .then((res) => {
        if (res?.success) setDepartments(res.data || []);
        else setDepartments([]);
      })
      .catch((err) => {
        console.error('Failed to load departments:', err);
        setDepartments([]);
      });
  }, [selectedCompanyId]);

  const fetchTdsReport = useCallback(async () => {
    if (!selectedCompanyId || !canView) return;
    try {
      setLoading(true);
      const deptParam = selectedDepartmentId ? `&departmentId=${selectedDepartmentId}` : '';
      const url =
        activeTab === 'MONTHLY'
          ? `/api/reports/tds-report?mode=monthly&companyId=${selectedCompanyId}&month=${selectedPeriod}${deptParam}`
          : `/api/reports/tds-report?mode=ledger&companyId=${selectedCompanyId}&fy=${selectedFyStart}${deptParam}`;

      const response = await authenticatedFetch(url, { cache: 'no-store' });
      const result = await response.json();

      if (response.ok && result.success) {
        setCompanyDetails(result.data?.company || null);
        if (activeTab === 'MONTHLY') {
          setMonthlyRecords(result.data?.records || []);
          setMonthlyPrepState(result.data?.preparationState || (result.data?.records?.length ? 'COMPLETED' : 'NOT_CALCULATED'));
          setMonthlyPrepCounts({
            lockedCount: Number(result.data?.lockedCount || 0),
            remainingCount: Number(result.data?.remainingCount || 0),
            totalEligibleCount: Number(result.data?.totalEligibleCount || 0),
          });
          const mc = result.data?.monthlyChallan || { challan_no: '', challan_date: '' };
          setMonthlyChallan({
            challan_no: mc.challan_no || '',
            challan_date: mc.challan_date || '',
          });
        } else {
          setFyMonths(result.data?.fyMonths || []);
          setLedgerRecords(result.data?.ledger || []);
          setLedgerMonthStates(result.data?.monthStates || {});
          setLockedMonthsByEmp(result.data?.lockedMonthsByEmployee || {});
          setLedgerPrepState(result.data?.preparationState || (result.data?.ledger?.length ? 'COMPLETED' : 'NOT_CALCULATED'));
        }
      } else {
        if (activeTab === 'MONTHLY') {
          setMonthlyRecords([]);
          setMonthlyPrepState('NOT_CALCULATED');
          setMonthlyPrepCounts({ lockedCount: 0, remainingCount: 0, totalEligibleCount: 0 });
        } else {
          setLedgerRecords([]);
          setLedgerMonthStates({});
          setLockedMonthsByEmp({});
          setLedgerPrepState('NOT_CALCULATED');
        }
        if (result?.message) showAlert(result.message, 'error');
      }
    } catch (err) {
      console.error('Error loading TDS report:', err);
      showAlert('Failed to fetch TDS report data.', 'error');
    } finally {
      setLoading(false);
    }
  }, [selectedCompanyId, selectedDepartmentId, selectedPeriod, selectedFyStart, activeTab, canView, showAlert]);

  useEffect(() => {
    fetchTdsReport();
  }, [fetchTdsReport]);

  const fetchEmployeeAllMonths = useCallback(async (emp: SelectedEmployee) => {
    if (!selectedCompanyId || !canView) return;
    try {
      setLoadingEmployee(true);
      const deptParam = selectedDepartmentId ? `&departmentId=${selectedDepartmentId}` : '';
      const response = await authenticatedFetch(
        `/api/reports/tds-report?mode=employee&companyId=${selectedCompanyId}&empDbId=${emp.emp_db_id}${deptParam}`,
        { cache: 'no-store' }
      );
      const result = await response.json();
      if (response.ok && result.success) {
        setEmployeeMonthRecords(result.data?.records || []);
      } else {
        setEmployeeMonthRecords([]);
        if (result?.message) showAlert(result.message, 'error');
      }
    } catch (err) {
      console.error('Error loading employee all-months TDS:', err);
      showAlert('Failed to load employee TDS history.', 'error');
    } finally {
      setLoadingEmployee(false);
    }
  }, [selectedCompanyId, selectedDepartmentId, canView, showAlert]);

  const handleSelectEmployee = (emp: SelectedEmployee) => {
    setSelectedEmployee(emp);
    fetchEmployeeAllMonths(emp);
  };

  const clearSelectedEmployee = () => {
    setSelectedEmployee(null);
    setEmployeeMonthRecords([]);
  };

  const employeeAllMonthsTotal = useMemo(
    () => employeeMonthRecords.reduce((acc, r) => acc + r.total_tds, 0),
    [employeeMonthRecords]
  );

  const filteredMonthly = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return monthlyRecords.filter((r) => {
      if (!q) return true;
      return (
        String(r.pr_employee_id).toLowerCase().includes(q) ||
        r.employee_name.toLowerCase().includes(q)
      );
    });
  }, [monthlyRecords, searchTerm]);

  const filteredLedger = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return ledgerRecords.filter((r) => {
      if (!q) return true;
      return (
        String(r.pr_employee_id).toLowerCase().includes(q) ||
        r.employee_name.toLowerCase().includes(q)
      );
    });
  }, [ledgerRecords, searchTerm]);

  const calculatedMonthly = useMemo(
    () => filteredMonthly.filter((r) => r.is_calculated !== false),
    [filteredMonthly]
  );

  const monthlySummary = useMemo(() => {
    let empWithTds = 0;
    let totalTds = 0;
    let panCount = 0;

    for (const r of calculatedMonthly) {
      if (r.total_tds > 0) empWithTds += 1;
      if (r.pr_pan_number) panCount += 1;
      totalTds += r.total_tds;
    }

    return {
      empWithTds,
      totalCount: calculatedMonthly.length,
      totalTds,
      panCount,
    };
  }, [calculatedMonthly]);

  const ledgerSummary = useMemo(() => {
    const monthTotals: Record<string, number> = {};
    for (const m of fyMonths) monthTotals[m.key] = 0;
    let grandTotal = 0;
    let empWithTds = 0;

    for (const r of filteredLedger) {
      if (r.fy_total > 0) empWithTds += 1;
      grandTotal += r.fy_total;
      for (const m of fyMonths) {
        monthTotals[m.key] = (monthTotals[m.key] || 0) + (r.months[m.key] || 0);
      }
    }

    return {
      empWithTds,
      totalCount: ledgerRecords.length,
      monthTotals,
      grandTotal,
    };
  }, [filteredLedger, ledgerRecords.length, fyMonths]);

  const openMonthlyChallanModal = () => {
    setChallanNoInput(monthlyChallan.challan_no);
    setChallanDateInput(monthlyChallan.challan_date);
    setChallanModalOpen(true);
  };

  const handleSaveMonthlyChallan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCompanyId) return;
    try {
      setSavingChallan(true);
      const response = await authenticatedFetch('/api/reports/tds-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save-monthly-challan',
          companyId: Number(selectedCompanyId),
          month: selectedPeriod,
          challanNo: challanNoInput.trim(),
          challanDate: challanDateInput.trim(),
        }),
      });
      const result = await response.json();
      if (response.ok && result.success) {
        setChallanModalOpen(false);
        await fetchTdsReport();
      } else {
        showAlert(result?.message || 'Failed to save monthly challan.', 'error');
      }
    } catch (err) {
      console.error('Failed to save monthly challan:', err);
      showAlert('Failed to save monthly challan.', 'error');
    } finally {
      setSavingChallan(false);
    }
  };

  const openEmployeeEditModal = (row: (MonthlyTdsRecord | EmployeeMonthRecord) & { month?: string }) => {
    setEditingRow(row);
    setRowChallanNoInput(row.challan_no || '');
    setRowChallanDateInput(row.challan_date || '');
  };

  const handleSaveEmployeeRow = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRow || !selectedCompanyId) return;
    try {
      setSavingRow(true);
      const targetMonth = editingRow.month || selectedPeriod;
      const response = await authenticatedFetch('/api/reports/tds-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save-employee-details',
          companyId: Number(selectedCompanyId),
          month: targetMonth,
          empDbId: editingRow.emp_db_id,
          challanNo: rowChallanNoInput.trim(),
          challanDate: rowChallanDateInput.trim(),
        }),
      });
      const result = await response.json();
      if (response.ok && result.success) {
        setEditingRow(null);
        if (selectedEmployee) {
          await fetchEmployeeAllMonths(selectedEmployee);
        } else {
          await fetchTdsReport();
        }
      } else {
        showAlert(result?.message || 'Failed to update employee TDS details.', 'error');
      }
    } catch (err) {
      console.error('Failed to update employee details:', err);
      showAlert('Failed to update employee TDS details.', 'error');
    } finally {
      setSavingRow(false);
    }
  };

  const saveBlobOrBuffer = async (filename: string, data: Uint8Array | string, mimeType: string) => {
    const electronWin = window as ElectronApiWindow;
    if (electronWin.electronAPI?.saveFile) {
      const uint8 = typeof data === 'string' ? new TextEncoder().encode(data) : data;
      const res = await electronWin.electronAPI.saveFile(filename, uint8);
      if (!res?.success && !res?.canceled) {
        const msg = String(res?.error || '');
        if (msg.includes('EBUSY') || msg.toLowerCase().includes('locked')) {
          showAlert('This file is currently open in Excel or another program. Please close it or save with a different name.', 'warning');
        } else {
          showAlert(`Failed to save ${filename}${msg ? `: ${msg}` : ''}`, 'error');
        }
      }
      return;
    }
    const blobPart: BlobPart = typeof data === 'string' ? data : new Uint8Array(data);
    const blob = new Blob([blobPart], { type: mimeType });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
  };

  const handleExportExcel = async () => {
    const hasRows =
      activeTab === 'MONTHLY'
        ? selectedEmployee
          ? employeeMonthRecords.length > 0
          : filteredMonthly.length > 0
        : filteredLedger.length > 0;
    if (!hasRows) {
      showAlert('No TDS records available to export.', 'info');
      return;
    }
    try {
      setExportingExcel(true);
      const XLSX = await loadXlsx();
      const wb = XLSX.utils.book_new();
      const companyName = String(companyDetails?.pr_company_name || 'Company').toUpperCase();
      const companyTan = String(companyDetails?.pr_tan_number || '-').trim() || '-';
      const companyPan = String(companyDetails?.pr_pan_number || '-').trim() || '-';
      const companyEmail = String(companyDetails?.pr_email || '-').trim() || '-';
      const addrText = companyAddress || '-';

      if (activeTab === 'MONTHLY' && selectedEmployee) {
        const rows: Record<string, string | number>[] = employeeMonthRecords.map((r, i) => ({
          'S.No': i + 1,
          'Emp ID': r.pr_employee_id,
          'Employee Name': r.employee_name,
          'PAN Number': r.pr_pan_number || '-',
          Month: formatMonthLabel(r.month),
          'TDS Amount': r.total_tds,
          'Challan No': r.challan_no || '-',
          'Challan Date': formatDisplayDate(r.challan_date),
        }));
        rows.push({
          'S.No': '',
          'Emp ID': '',
          'Employee Name': `Total (${employeeMonthRecords.length} Months)`,
          'PAN Number': '',
          Month: '',
          'TDS Amount': employeeAllMonthsTotal,
          'Challan No': '',
          'Challan Date': '',
        });
        const ws = XLSX.utils.aoa_to_sheet([
          [companyName],
          [`Address: ${addrText}`],
          [`TAN: ${companyTan}`],
          [`PAN: ${companyPan}`],
          [`Email: ${companyEmail}`],
          [`TDS Deduction Report - ${selectedEmployee.employee_name} (Emp ID: ${selectedEmployee.pr_employee_id})`],
          [],
        ]);
        XLSX.utils.sheet_add_json(ws, rows, { origin: 'A8' });
        ws['!merges'] = [
          { s: { r: 0, c: 0 }, e: { r: 0, c: 7 } },
          { s: { r: 1, c: 0 }, e: { r: 1, c: 7 } },
          { s: { r: 2, c: 0 }, e: { r: 2, c: 7 } },
          { s: { r: 3, c: 0 }, e: { r: 3, c: 7 } },
          { s: { r: 4, c: 0 }, e: { r: 4, c: 7 } },
          { s: { r: 5, c: 0 }, e: { r: 5, c: 7 } },
        ];
        ws['!cols'] = [
          { wch: 8 },  // S.No
          { wch: 10 }, // Emp ID
          { wch: 24 }, // Employee Name
          { wch: 15 }, // PAN Number
          { wch: 16 }, // Month
          { wch: 14 }, // TDS Amount
          { wch: 16 }, // Challan No
          { wch: 15 }, // Challan Date
        ];
        XLSX.utils.book_append_sheet(wb, ws, 'Employee TDS');
        const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
        await saveBlobOrBuffer(
          `TDS_Report_Emp_${selectedEmployee.pr_employee_id}.xlsx`,
          new Uint8Array(wbout),
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        );
      } else if (activeTab === 'MONTHLY') {
        const monthLabel = formatMonthLabel(selectedPeriod);
        const rows: Record<string, string | number>[] = filteredMonthly.map((r, i) => ({
          'S.No': i + 1,
          'Emp ID': r.pr_employee_id,
          'Employee Name': r.employee_name,
          'PAN Number': r.pr_pan_number || '-',
          'TDS Amount': r.is_calculated !== false ? r.total_tds : 'Still now not calculated on this month',
          'Challan No': r.is_calculated !== false ? (r.challan_no || '-') : '-',
          'Challan Date': r.is_calculated !== false ? formatDisplayDate(r.challan_date) : '-',
        }));
        rows.push({
          'S.No': '',
          'Emp ID': '',
          'Employee Name': `Total (${calculatedMonthly.length} Calculated)`,
          'PAN Number': '',
          'TDS Amount': monthlySummary.totalTds,
          'Challan No': '',
          'Challan Date': '',
        });
        const ws = XLSX.utils.aoa_to_sheet([
          [companyName],
          [`Address: ${addrText}`],
          [`TAN: ${companyTan}`],
          [`PAN: ${companyPan}`],
          [`Email: ${companyEmail}`],
          [`TDS Deduction Report - ${monthLabel}`],
          [],
        ]);
        XLSX.utils.sheet_add_json(ws, rows, { origin: 'A8' });
        ws['!merges'] = [
          { s: { r: 0, c: 0 }, e: { r: 0, c: 6 } },
          { s: { r: 1, c: 0 }, e: { r: 1, c: 6 } },
          { s: { r: 2, c: 0 }, e: { r: 2, c: 6 } },
          { s: { r: 3, c: 0 }, e: { r: 3, c: 6 } },
          { s: { r: 4, c: 0 }, e: { r: 4, c: 6 } },
          { s: { r: 5, c: 0 }, e: { r: 5, c: 6 } },
        ];
        ws['!cols'] = [
          { wch: 8 },  // S.No
          { wch: 10 }, // Emp ID
          { wch: 26 }, // Employee Name
          { wch: 15 }, // PAN Number
          { wch: 14 }, // TDS Amount
          { wch: 16 }, // Challan No
          { wch: 15 }, // Challan Date
        ];
        XLSX.utils.book_append_sheet(wb, ws, 'Monthly TDS');
        const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
        await saveBlobOrBuffer(
          `TDS_Report_${selectedPeriod}.xlsx`,
          new Uint8Array(wbout),
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        );
      } else {
        const fyLabel = `${selectedFyStart}-${String((selectedFyStart + 1) % 100).padStart(2, '0')}`;
        const rows: Record<string, string | number>[] = filteredLedger.map((r, i) => {
          const obj: Record<string, string | number> = {
            'S.No': i + 1,
            'Emp ID': r.pr_employee_id,
            'Employee Name': r.employee_name,
            'PAN Number': r.pr_pan_number || '-',
          };
          for (const m of fyMonths) {
            obj[m.label] = r.months[m.key] || 0;
          }
          obj['FY Total'] = r.fy_total;
          return obj;
        });
        const totalRow: Record<string, string | number> = {
          'S.No': '',
          'Emp ID': '',
          'Employee Name': `Total (${filteredLedger.length} Employees)`,
          'PAN Number': '',
        };
        for (const m of fyMonths) {
          totalRow[m.label] = ledgerSummary.monthTotals[m.key] || 0;
        }
        totalRow['FY Total'] = ledgerSummary.grandTotal;
        rows.push(totalRow);

        const ws = XLSX.utils.aoa_to_sheet([
          [companyName],
          [`Address: ${addrText}`],
          [`TAN: ${companyTan}`],
          [`PAN: ${companyPan}`],
          [`Email: ${companyEmail}`],
          [`TDS Employee FY Ledger - FY ${fyLabel}`],
          [],
        ]);
        XLSX.utils.sheet_add_json(ws, rows, { origin: 'A8' });
        const lastCol = 4 + fyMonths.length;
        ws['!merges'] = [
          { s: { r: 0, c: 0 }, e: { r: 0, c: lastCol } },
          { s: { r: 1, c: 0 }, e: { r: 1, c: lastCol } },
          { s: { r: 2, c: 0 }, e: { r: 2, c: lastCol } },
          { s: { r: 3, c: 0 }, e: { r: 3, c: lastCol } },
          { s: { r: 4, c: 0 }, e: { r: 4, c: lastCol } },
          { s: { r: 5, c: 0 }, e: { r: 5, c: lastCol } },
        ];
        ws['!cols'] = [
          { wch: 8 },  // S.No
          { wch: 10 }, // Emp ID
          { wch: 26 }, // Employee Name
          { wch: 15 }, // PAN Number
          ...fyMonths.map(() => ({ wch: 10 })),
          { wch: 14 }, // FY Total
        ];
        XLSX.utils.book_append_sheet(wb, ws, 'FY TDS Ledger');
        const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
        await saveBlobOrBuffer(
          `TDS_FY_Ledger_${fyLabel}.xlsx`,
          new Uint8Array(wbout),
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        );
      }
    } catch (err) {
      console.error('Excel export failed:', err);
      showAlert('Failed to export TDS Report Excel.', 'error');
    } finally {
      setExportingExcel(false);
    }
  };

  const handleExportPdf = async () => {
    const hasRows =
      activeTab === 'MONTHLY'
        ? selectedEmployee
          ? employeeMonthRecords.length > 0
          : filteredMonthly.length > 0
        : filteredLedger.length > 0;
    if (!hasRows) {
      showAlert('No TDS records available to export.', 'info');
      return;
    }
    try {
      setExportingPdf(true);
      const { jsPDF, autoTable } = await loadJsPdf();
      const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
      const pageWidth = doc.internal.pageSize.getWidth();
      const companyName = String(companyDetails?.pr_company_name || 'Company').toUpperCase();
      const companyTan = String(companyDetails?.pr_tan_number || '-').trim() || '-';
      const companyPan = String(companyDetails?.pr_pan_number || '-').trim() || '-';
      const companyEmail = String(companyDetails?.pr_email || '-').trim() || '-';
      const addrText = companyAddress || '-';

      doc.setTextColor(15, 23, 42);
      doc.setFontSize(14);
      doc.setFont('helvetica', 'bold');
      doc.text(companyName, 14, 13);

      doc.setTextColor(71, 85, 105);
      doc.setFontSize(8.5);
      doc.setFont('helvetica', 'normal');
      doc.text(`Address: ${addrText}`, 14, 18.5);
      doc.text(`TAN: ${companyTan}`, 14, 23);
      doc.text(`PAN: ${companyPan}`, 14, 27.5);
      doc.text(`Email: ${companyEmail}`, 14, 32);

      doc.setTextColor(15, 23, 42);
      doc.setFontSize(11);
      doc.setFont('helvetica', 'bold');

      if (activeTab === 'MONTHLY' && selectedEmployee) {
        doc.text(
          `TDS Deduction Report — ${selectedEmployee.employee_name} (Emp ID: ${selectedEmployee.pr_employee_id})`,
          pageWidth / 2,
          39,
          { align: 'center' }
        );

        const headers = [[
          'S.No', 'Emp ID', 'Employee Name', 'PAN Number',
          'Month', 'TDS Amount', 'Challan No', 'Challan Date'
        ]];
        const body: (string | number)[][] = employeeMonthRecords.map((r, i) => [
          i + 1,
          String(r.pr_employee_id),
          r.employee_name,
          r.pr_pan_number || '-',
          formatMonthLabel(r.month),
          formatPdfINR(r.total_tds),
          r.challan_no || '-',
          formatDisplayDate(r.challan_date),
        ]);
        body.push([
          '', '', `Total (${employeeMonthRecords.length} Months)`, '', '',
          formatPdfINR(employeeAllMonthsTotal),
          '', '',
        ]);

        autoTable(doc, {
          startY: 43,
          margin: { left: 14, right: 14 },
          head: headers,
          body,
          theme: 'grid',
          tableWidth: 266,
          headStyles: { fillColor: [30, 58, 138], textColor: 255, fontSize: 9, fontStyle: 'bold', cellPadding: 3 },
          styles: { font: 'helvetica', fontSize: 8.5, cellPadding: 2.8, textColor: [30, 41, 59], lineColor: [226, 232, 240], lineWidth: 0.2 },
          columnStyles: {
            0: { cellWidth: 14, halign: 'center' },
            1: { cellWidth: 20, halign: 'center' },
            2: { cellWidth: 58, halign: 'left' },
            3: { cellWidth: 34, halign: 'left' },
            4: { cellWidth: 36, halign: 'left' },
            5: { cellWidth: 34, halign: 'right' },
            6: { cellWidth: 38, halign: 'left' },
            7: { cellWidth: 32, halign: 'center' },
          },
          didParseCell: (data) => {
            if (data.section === 'head') {
              if (data.column.index === 0 || data.column.index === 1 || data.column.index === 7) {
                data.cell.styles.halign = 'center';
              } else if (data.column.index === 5) {
                data.cell.styles.halign = 'right';
              }
            }
            if (data.section === 'body' && data.row.index === body.length - 1) {
              data.cell.styles.fontStyle = 'bold';
              data.cell.styles.fillColor = [239, 246, 255];
              data.cell.styles.textColor = [15, 23, 42];
            }
          },
        });

        const pdfBytes = new Uint8Array(doc.output('arraybuffer'));
        await saveBlobOrBuffer(`TDS_Report_Emp_${selectedEmployee.pr_employee_id}.pdf`, pdfBytes, 'application/pdf');
      } else if (activeTab === 'MONTHLY') {
        doc.text(`TDS Deduction Report — ${formatMonthLabel(selectedPeriod)}`, pageWidth / 2, 39, {
          align: 'center',
        });

        const headers = [[
          'S.No', 'Emp ID', 'Employee Name', 'PAN Number',
          'TDS Amount', 'Challan No', 'Challan Date'
        ]];
        const body: Array<Array<string | number | { content: string; colSpan: number; styles: Record<string, unknown> }>> = filteredMonthly.map((r, i) =>
          r.is_calculated !== false
            ? [
                i + 1,
                String(r.pr_employee_id),
                r.employee_name,
                r.pr_pan_number || '-',
                formatPdfINR(r.total_tds),
                r.challan_no || '-',
                formatDisplayDate(r.challan_date),
              ]
            : [
                i + 1,
                String(r.pr_employee_id),
                r.employee_name,
                r.pr_pan_number || '-',
                { content: 'Still now not calculated on this month', colSpan: 3, styles: { halign: 'center', textColor: [180, 83, 9], fontStyle: 'italic' } },
              ]
        );
        body.push([
          '', '', `Total (${calculatedMonthly.length} Calculated)`, '',
          formatPdfINR(monthlySummary.totalTds),
          '', '',
        ]);

        autoTable(doc, {
          startY: 43,
          margin: { left: 14, right: 14 },
          head: headers,
          body,
          theme: 'grid',
          tableWidth: 246,
          headStyles: { fillColor: [30, 58, 138], textColor: 255, fontSize: 9, fontStyle: 'bold', cellPadding: 3 },
          styles: { font: 'helvetica', fontSize: 8.5, cellPadding: 2.8, textColor: [30, 41, 59], lineColor: [226, 232, 240], lineWidth: 0.2 },
          columnStyles: {
            0: { cellWidth: 14, halign: 'center' },
            1: { cellWidth: 22, halign: 'center' },
            2: { cellWidth: 72, halign: 'left' },
            3: { cellWidth: 36, halign: 'left' },
            4: { cellWidth: 34, halign: 'right' },
            5: { cellWidth: 38, halign: 'left' },
            6: { cellWidth: 30, halign: 'center' },
          },
          didParseCell: (data) => {
            if (data.section === 'head') {
              if (data.column.index === 0 || data.column.index === 1 || data.column.index === 6) {
                data.cell.styles.halign = 'center';
              } else if (data.column.index === 4) {
                data.cell.styles.halign = 'right';
              }
            }
            if (data.section === 'body' && data.row.index === body.length - 1) {
              data.cell.styles.fontStyle = 'bold';
              data.cell.styles.fillColor = [239, 246, 255];
              data.cell.styles.textColor = [15, 23, 42];
            }
          },
        });

        const pdfBytes = new Uint8Array(doc.output('arraybuffer'));
        await saveBlobOrBuffer(`TDS_Report_${selectedPeriod}.pdf`, pdfBytes, 'application/pdf');
      } else {
        const fyLabel = `${selectedFyStart}-${String((selectedFyStart + 1) % 100).padStart(2, '0')}`;
        doc.text(`TDS Employee FY Ledger — FY ${fyLabel}`, pageWidth / 2, 39, {
          align: 'center',
        });

        const headers = [['S.No', 'Emp ID', 'Employee Name', 'PAN Number', ...fyMonths.map((m) => m.label), 'FY Total']];
        const body: (string | number)[][] = filteredLedger.map((r, i) => [
          i + 1,
          String(r.pr_employee_id),
          r.employee_name,
          r.pr_pan_number || '-',
          ...fyMonths.map((m) => Math.round(r.months[m.key] || 0).toLocaleString('en-IN')),
          formatPdfINR(r.fy_total),
        ]);
        body.push([
          '', '', `Total (${filteredLedger.length})`, '',
          ...fyMonths.map((m) => Math.round(ledgerSummary.monthTotals[m.key] || 0).toLocaleString('en-IN')),
          formatPdfINR(ledgerSummary.grandTotal),
        ]);

        autoTable(doc, {
          startY: 43,
          margin: { left: 14, right: 14 },
          head: headers,
          body,
          theme: 'grid',
          headStyles: { fillColor: [30, 58, 138], textColor: 255, fontSize: 7.5, fontStyle: 'bold', cellPadding: 2 },
          styles: { font: 'helvetica', fontSize: 7, cellPadding: 1.8, textColor: [30, 41, 59], lineColor: [226, 232, 240], lineWidth: 0.2 },
          didParseCell: (data) => {
            if (data.section === 'head' && data.column.index >= 4) {
              data.cell.styles.halign = 'right';
            }
            if (data.section === 'body' && data.column.index >= 4) {
              data.cell.styles.halign = 'right';
            }
            if (data.section === 'body' && data.row.index === body.length - 1) {
              data.cell.styles.fontStyle = 'bold';
              data.cell.styles.fillColor = [239, 246, 255];
              data.cell.styles.textColor = [15, 23, 42];
            }
          },
        });

        const pdfBytes = new Uint8Array(doc.output('arraybuffer'));
        await saveBlobOrBuffer(`TDS_FY_Ledger_${fyLabel}.pdf`, pdfBytes, 'application/pdf');
      }
    } catch (err) {
      console.error('PDF export failed:', err);
      showAlert('Failed to export TDS Report PDF.', 'error');
    } finally {
      setExportingPdf(false);
    }
  };

  if (!canView) {
    return (
      <div className="min-h-screen bg-white text-gray-800 flex items-center justify-center p-6">
        <p className="text-base text-gray-500">You do not have permission to view the TDS Deduction Report.</p>
      </div>
    );
  }

  return (
    <div id="main-content" className="min-h-screen bg-slate-50/70 text-gray-900 p-3 sm:p-4 pb-14">
      <div className="w-full space-y-4">

        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3 border-b border-gray-200">
          <div>
            <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-gray-900">
              TDS Deduction Report
            </h1>
            <p className="text-sm text-gray-500 mt-0.5">
              {companyDetails?.pr_company_name ? `${companyDetails.pr_company_name} — ` : ''}
              {activeTab === 'MONTHLY'
                ? formatMonthLabel(selectedPeriod)
                : `FY ${selectedFyStart}-${String((selectedFyStart + 1) % 100).padStart(2, '0')}`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            {activeTab === 'MONTHLY' && (
              <button
                onClick={openMonthlyChallanModal}
                disabled={loading}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-sm font-medium bg-white border border-blue-200 text-blue-600 hover:bg-blue-50 disabled:opacity-50 transition shadow-xs"
              >
                <ReceiptText className="w-4 h-4" />
                <span>Update Challan</span>
              </button>
            )}
            <button
              onClick={handleExportExcel}
              disabled={exportingExcel || loading}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-sm font-medium bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 disabled:opacity-50 transition shadow-xs"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>{exportingExcel ? 'Exporting...' : 'Export Excel'}</span>
            </button>
            <button
              onClick={handleExportPdf}
              disabled={exportingPdf || loading}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-sm font-medium bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 transition shadow-xs"
            >
              <FileText className="w-4 h-4" />
              <span>{exportingPdf ? 'Exporting...' : 'Export PDF'}</span>
            </button>
          </div>
        </div>

        {/* Company Details Strip */}
        <div className="bg-white rounded-lg border border-gray-200 px-4 py-3 shadow-xs grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-4 text-sm">
          <div className="min-w-0">
            <p className="text-xs text-gray-500">Company Name</p>
            <p className="font-medium text-gray-900 mt-0.5 break-words">
              {companyDetails?.pr_company_name || '-'}
            </p>
          </div>
          <div className="min-w-0 sm:col-span-2 lg:col-span-2">
            <p className="text-xs text-gray-500">Address</p>
            <p className="text-gray-700 mt-0.5 break-words">
              {companyAddress || '-'}
            </p>
          </div>
          <div className="min-w-0">
            <p className="text-xs text-gray-500">TAN Number</p>
            <p className="font-mono text-gray-900 truncate mt-0.5">
              {companyDetails?.pr_tan_number || '-'}
            </p>
          </div>
          <div className="min-w-0">
            <p className="text-xs text-gray-500">PAN Number</p>
            <p className="font-mono text-gray-900 truncate mt-0.5">
              {companyDetails?.pr_pan_number || '-'}
            </p>
          </div>
          <div className="min-w-0">
            <p className="text-xs text-gray-500">Email</p>
            <p className="text-gray-700 truncate mt-0.5" title={companyDetails?.pr_email || ''}>
              {companyDetails?.pr_email || '-'}
            </p>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-6 border-b border-gray-200 overflow-x-auto whitespace-nowrap">
          <button
            onClick={() => setActiveTab('MONTHLY')}
            className={`pb-2.5 text-sm sm:text-base font-medium border-b-2 transition ${
              activeTab === 'MONTHLY'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-gray-500 hover:text-gray-800'
            }`}
          >
            Monthly Summary
          </button>
          <button
            onClick={() => setActiveTab('LEDGER')}
            className={`pb-2.5 text-sm sm:text-base font-medium border-b-2 transition ${
              activeTab === 'LEDGER'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-gray-500 hover:text-gray-800'
            }`}
          >
            Employee FY Ledger
          </button>
        </div>

        {/* 4 Clean KPI Cards */}
        {activeTab === 'MONTHLY' ? (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="px-4 py-3.5 rounded-lg bg-white border border-gray-200 shadow-xs">
              <p className="text-sm text-gray-500">Employees with TDS</p>
              <p className="text-xl sm:text-2xl font-semibold text-gray-900 mt-1 tabular-nums">
                {monthlySummary.empWithTds}{' '}
                <span className="text-sm font-normal text-gray-400">/ {monthlySummary.totalCount}</span>
              </p>
            </div>
            <div className="px-4 py-3.5 rounded-lg bg-blue-50/40 border border-blue-200 shadow-xs">
              <p className="text-sm text-gray-600">Total TDS Amount</p>
              <p className="text-xl sm:text-2xl font-semibold text-blue-600 mt-1 tabular-nums">
                {formatINR(monthlySummary.totalTds)}
              </p>
            </div>
            <div className="px-4 py-3.5 rounded-lg bg-white border border-gray-200 shadow-xs">
              <p className="text-sm text-gray-500">PAN Updated</p>
              <p className="text-xl sm:text-2xl font-semibold text-gray-900 mt-1 tabular-nums">
                {monthlySummary.panCount}{' '}
                <span className="text-sm font-normal text-gray-400">/ {monthlySummary.totalCount}</span>
              </p>
            </div>
            <div className="px-4 py-3.5 rounded-lg bg-white border border-gray-200 shadow-xs">
              <p className="text-sm text-gray-500">Monthly Challan</p>
              {monthlyChallan.challan_no ? (
                <p className="text-base sm:text-lg font-semibold text-gray-900 mt-1 truncate" title={monthlyChallan.challan_no}>
                  {monthlyChallan.challan_no}
                  {monthlyChallan.challan_date && (
                    <span className="text-xs font-normal text-gray-500 ml-1.5">
                      ({formatDisplayDate(monthlyChallan.challan_date)})
                    </span>
                  )}
                </p>
              ) : (
                <p className="text-base sm:text-lg font-medium text-gray-400 mt-1">Not Updated</p>
              )}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div className="px-4 py-3.5 rounded-lg bg-white border border-gray-200 shadow-xs">
              <p className="text-sm text-gray-500">Employees with TDS</p>
              <p className="text-xl sm:text-2xl font-semibold text-gray-900 mt-1 tabular-nums">
                {ledgerSummary.empWithTds}{' '}
                <span className="text-sm font-normal text-gray-400">/ {ledgerSummary.totalCount}</span>
              </p>
            </div>
            <div className="px-4 py-3.5 rounded-lg bg-white border border-gray-200 shadow-xs">
              <p className="text-sm text-gray-500">Financial Year</p>
              <p className="text-xl sm:text-2xl font-semibold text-gray-900 mt-1 tabular-nums">
                FY {selectedFyStart}-{String((selectedFyStart + 1) % 100).padStart(2, '0')}
              </p>
            </div>
            <div className="px-4 py-3.5 rounded-lg bg-blue-50/40 border border-blue-200 shadow-xs col-span-2 sm:col-span-1">
              <p className="text-sm text-gray-600">Total FY TDS Deducted</p>
              <p className="text-xl sm:text-2xl font-semibold text-blue-600 mt-1 tabular-nums">
                {formatINR(ledgerSummary.grandTotal)}
              </p>
            </div>
          </div>
        )}

        {/* Single Compact Filter Row */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 bg-white p-3 rounded-lg border border-gray-200 shadow-xs">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search Emp ID or Employee Name..."
              className="w-full pl-9 pr-8 py-2 rounded-md text-sm bg-white border border-gray-200 text-gray-900 placeholder-gray-400 focus:outline-none focus:border-blue-500"
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                title="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 transition"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <select
            value={selectedDepartmentId}
            onChange={(e) => setSelectedDepartmentId(e.target.value)}
            disabled={isDeptRestricted}
            className="px-3 py-2 rounded-md text-sm bg-white border border-gray-200 text-gray-700 focus:outline-none focus:border-blue-500 disabled:opacity-60"
          >
            <option value="">All Departments</option>
            {departments.map((d) => (
              <option key={d.pr_department_id} value={String(d.pr_department_id)}>
                {d.pr_department_name}
              </option>
            ))}
          </select>

          {activeTab === 'MONTHLY' ? (
            <div className="flex items-center gap-2">
              {!selectedEmployee && filteredMonthly.length === 1 && searchTerm.trim() && (
                <button
                  type="button"
                  onClick={() => handleSelectEmployee({
                    emp_db_id: filteredMonthly[0].emp_db_id,
                    pr_employee_id: filteredMonthly[0].pr_employee_id,
                    employee_name: filteredMonthly[0].employee_name,
                    pr_pan_number: filteredMonthly[0].pr_pan_number,
                  })}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-sm font-medium bg-blue-50 border border-blue-200 text-blue-600 hover:bg-blue-100 transition whitespace-nowrap"
                >
                  <Calendar className="w-4 h-4" />
                  <span>View All Months</span>
                </button>
              )}
              {!selectedEmployee && (
                <input
                  type="month"
                  value={selectedPeriod}
                  onChange={(e) => setSelectedPeriod(e.target.value)}
                  className="px-3 py-2 rounded-md text-sm bg-white border border-gray-200 text-gray-700 focus:outline-none focus:border-blue-500"
                />
              )}
            </div>
          ) : (
            <select
              value={selectedFyStart}
              onChange={(e) => setSelectedFyStart(Number(e.target.value))}
              className="px-3 py-2 rounded-md text-sm bg-white border border-gray-200 text-gray-700 focus:outline-none focus:border-blue-500"
            >
              {fyOptions.map((y) => (
                <option key={y} value={y}>
                  FY {y}-{String((y + 1) % 100).padStart(2, '0')}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* Selected Employee Banner */}
        {activeTab === 'MONTHLY' && selectedEmployee && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-lg bg-blue-50/70 border border-blue-200 text-sm">
            <div className="flex items-center gap-2 text-gray-800">
              <Calendar className="w-4 h-4 text-blue-600" />
              <span>
                All Months TDS Statement for{' '}
                <strong className="font-semibold text-gray-900">{selectedEmployee.employee_name}</strong>{' '}
                <span className="text-gray-500">(Emp ID: {selectedEmployee.pr_employee_id})</span>
              </span>
            </div>
            <button
              type="button"
              onClick={clearSelectedEmployee}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 transition"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to All Employees</span>
            </button>
          </div>
        )}

        {/* Partial Lock Info Banner */}
        {activeTab === 'MONTHLY' && !selectedEmployee && !loading && monthlyPrepState === 'PARTIAL' && (
          <div className="px-4 py-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
            <span>
              <strong>Partial Salary Preparation ({formatMonthLabel(selectedPeriod)}):</strong>{' '}
              {monthlyPrepCounts.lockedCount} employee(s) locked and shown. {monthlyPrepCounts.remainingCount} remaining employee(s) show{' '}
              <em>&ldquo;Still now not calculated on this month&rdquo;</em> until manual lock or 11:59 PM auto payroll.
            </span>
          </div>
        )}

        {/* Data Table */}
        <div className="rounded-lg border border-gray-200 bg-white overflow-hidden shadow-xs">
          {(loading || loadingEmployee) ? (
            <div className="py-12 flex items-center justify-center gap-2 text-sm text-gray-500">
              <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
              <span>Loading TDS records...</span>
            </div>
          ) : activeTab === 'MONTHLY' && selectedEmployee ? (
            <div className="overflow-x-auto">
              <table className="w-full table-fixed min-w-[920px] text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-gray-200 text-gray-600 bg-gray-50">
                    <th className="py-3 px-4 font-semibold w-16 text-center">S.No</th>
                    <th className="py-3 px-4 font-semibold w-24 text-center">Emp ID</th>
                    <th className="py-3 px-4 font-semibold w-[20%] text-left">Employee Name</th>
                    <th className="py-3 px-4 font-semibold w-[14%] text-left">PAN Number</th>
                    <th className="py-3 px-4 font-semibold w-[15%] text-left">Month</th>
                    <th className="py-3 px-4 font-semibold w-[13%] text-left">TDS Amount</th>
                    <th className="py-3 px-4 font-semibold w-[14%] text-left">Challan No</th>
                    <th className="py-3 px-4 font-semibold w-[13%] text-left">Challan Date</th>
                    <th className="py-3 px-4 font-semibold w-16 text-center">Edit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {employeeMonthRecords.length > 0 ? (
                    employeeMonthRecords.map((r, idx) => (
                      <tr key={r.month} className="hover:bg-gray-50/80 transition">
                        <td className="py-3 px-4 text-center text-gray-400 tabular-nums">{idx + 1}</td>
                        <td className="py-3 px-4 text-center font-mono text-gray-700">{r.pr_employee_id}</td>
                        <td className="py-3 px-4 font-medium text-gray-900 truncate" title={r.employee_name}>
                          <button
                            type="button"
                            onClick={() => handleSelectEmployee({
                              emp_db_id: r.emp_db_id,
                              pr_employee_id: r.pr_employee_id,
                              employee_name: r.employee_name,
                              pr_pan_number: r.pr_pan_number,
                            })}
                            title="Click to view all months for this employee"
                            className="text-left hover:text-blue-600 hover:underline cursor-pointer transition"
                          >
                            {r.employee_name}
                          </button>
                        </td>
                        <td className="py-3 px-4 font-mono text-gray-700">
                          {r.pr_pan_number || <span className="text-gray-400">-</span>}
                        </td>
                        <td className="py-3 px-4 font-medium text-gray-800">{formatMonthLabel(r.month)}</td>
                        <td className="py-3 px-4 text-left font-semibold tabular-nums text-blue-600">
                          {formatINR(r.total_tds)}
                        </td>
                        <td className="py-3 px-4 text-gray-700 truncate" title={r.challan_no}>
                          {r.challan_no || <span className="text-gray-400">-</span>}
                        </td>
                        <td className="py-3 px-4 tabular-nums text-gray-700">
                          {r.challan_date ? formatDisplayDate(r.challan_date) : <span className="text-gray-400">-</span>}
                        </td>
                        <td className="py-3 px-4 text-center">
                          <button
                            type="button"
                            onClick={() => openEmployeeEditModal(r)}
                            title="Edit Challan"
                            className="p-1.5 rounded-md text-gray-400 hover:text-blue-600 hover:bg-blue-50 transition"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={9} className="py-10 text-center text-sm text-gray-500">
                        No payroll records found for {selectedEmployee.employee_name}.
                      </td>
                    </tr>
                  )}
                </tbody>
                {employeeMonthRecords.length > 0 && (
                  <tfoot className="border-t border-gray-200 bg-gray-50 font-semibold">
                    <tr>
                      <td colSpan={5} className="py-3 px-4 text-gray-800">
                        Total ({employeeMonthRecords.length} Months)
                      </td>
                      <td className="py-3 px-4 text-left tabular-nums text-blue-600">
                        {formatINR(employeeAllMonthsTotal)}
                      </td>
                      <td colSpan={3} />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          ) : activeTab === 'MONTHLY' ? (
            <div className="overflow-x-auto">
              <table className="w-full table-fixed min-w-[820px] text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-gray-200 text-gray-600 bg-gray-50">
                    <th className="py-3 px-4 font-semibold w-16 text-center">S.No</th>
                    <th className="py-3 px-4 font-semibold w-24 text-center">Emp ID</th>
                    <th className="py-3 px-4 font-semibold w-[22%] text-left">Employee Name</th>
                    <th className="py-3 px-4 font-semibold w-[15%] text-left">PAN Number</th>
                    <th className="py-3 px-4 font-semibold w-[14%] text-left">TDS Amount</th>
                    <th className="py-3 px-4 font-semibold w-[15%] text-left">Challan No</th>
                    <th className="py-3 px-4 font-semibold w-[14%] text-left">Challan Date</th>
                    <th className="py-3 px-4 font-semibold w-16 text-center">Edit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {filteredMonthly.length > 0 ? (
                    filteredMonthly.map((r, idx) => {
                      const isCalc = r.is_calculated !== false;
                      return (
                        <tr key={r.emp_db_id} className={`transition ${isCalc ? 'hover:bg-gray-50/80' : 'bg-amber-50/30'}`}>
                          <td className="py-3 px-4 text-center text-gray-400 tabular-nums">{idx + 1}</td>
                          <td className="py-3 px-4 text-center font-mono text-gray-700">{r.pr_employee_id}</td>
                          <td className="py-3 px-4 font-medium text-gray-900 truncate" title={r.employee_name}>
                            {isCalc ? (
                              <button
                                type="button"
                                onClick={() => handleSelectEmployee({
                                  emp_db_id: r.emp_db_id,
                                  pr_employee_id: r.pr_employee_id,
                                  employee_name: r.employee_name,
                                  pr_pan_number: r.pr_pan_number,
                                })}
                                title="Click to view all months for this employee"
                                className="text-left hover:text-blue-600 hover:underline cursor-pointer transition"
                              >
                                {r.employee_name}
                              </button>
                            ) : (
                              <span>{r.employee_name}</span>
                            )}
                          </td>
                          <td className="py-3 px-4 font-mono text-gray-700">
                            {r.pr_pan_number || <span className="text-gray-400">-</span>}
                          </td>
                          {!isCalc ? (
                            <td colSpan={4} className="py-3 px-4 text-center">
                              <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-800 border border-amber-200">
                                Still now not calculated on this month
                              </span>
                            </td>
                          ) : (
                            <>
                              <td className="py-3 px-4 text-left font-semibold tabular-nums text-blue-600">
                                {formatINR(r.total_tds)}
                              </td>
                              <td className="py-3 px-4 text-gray-700 truncate" title={r.challan_no}>
                                {r.challan_no || <span className="text-gray-400">-</span>}
                              </td>
                              <td className="py-3 px-4 tabular-nums text-gray-700">
                                {r.challan_date ? formatDisplayDate(r.challan_date) : <span className="text-gray-400">-</span>}
                              </td>
                              <td className="py-3 px-4 text-center">
                                <button
                                  type="button"
                                  onClick={() => openEmployeeEditModal(r)}
                                  title="Edit Challan"
                                  className="p-1.5 rounded-md text-gray-400 hover:text-blue-600 hover:bg-blue-50 transition"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                              </td>
                            </>
                          )}
                        </tr>
                      );
                    })
                  ) : (
                    <tr>
                      <td colSpan={8} className="py-12 text-center text-sm text-gray-500">
                        {monthlyPrepState === 'NOT_CALCULATED' ? (
                          <div className="space-y-1">
                            <div className="font-semibold text-amber-700">Not Yet calculated on this month</div>
                            <div className="text-xs text-gray-500">
                              TDS Report for {formatMonthLabel(selectedPeriod)} will appear once salary is calculated and locked (&ldquo;Yes, Prepare &amp; Lock&rdquo; or Auto Payroll).
                            </div>
                          </div>
                        ) : monthlyRecords.length === 0 ? (
                          <span className="font-semibold text-amber-700">Not Yet calculated on this month</span>
                        ) : (
                          'No employees match your search or department filter.'
                        )}
                      </td>
                    </tr>
                  )}
                </tbody>
                {calculatedMonthly.length > 0 && (
                  <tfoot className="border-t border-gray-200 bg-gray-50 font-semibold">
                    <tr>
                      <td colSpan={4} className="py-3 px-4 text-gray-800">
                        Total ({calculatedMonthly.length} Calculated Employees)
                      </td>
                      <td className="py-3 px-4 text-left tabular-nums text-blue-600">
                        {formatINR(monthlySummary.totalTds)}
                      </td>
                      <td colSpan={3} />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-gray-200 text-gray-600 bg-gray-50">
                    <th className="py-3 px-4 font-semibold w-14 text-center">S.No</th>
                    <th className="py-3 px-4 font-semibold w-24 text-center">Emp ID</th>
                    <th className="py-3 px-4 font-semibold">Employee Name</th>
                    <th className="py-3 px-4 font-semibold">PAN Number</th>
                    {fyMonths.map((m) => (
                      <th key={m.key} className="py-3 px-3 text-right font-semibold">
                        {m.label}
                      </th>
                    ))}
                    <th className="py-3 px-4 text-right font-semibold">FY Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 tabular-nums">
                  {filteredLedger.length > 0 ? (
                    filteredLedger.map((r, idx) => (
                      <tr key={r.emp_db_id} className="hover:bg-gray-50/80 transition">
                        <td className="py-3 px-4 text-center text-gray-400">{idx + 1}</td>
                        <td className="py-3 px-4 text-center font-mono text-gray-700">{r.pr_employee_id}</td>
                        <td className="py-3 px-4 font-medium text-gray-900 whitespace-nowrap">{r.employee_name}</td>
                        <td className="py-3 px-4 font-mono text-gray-600 whitespace-nowrap">
                          {r.pr_pan_number || '-'}
                        </td>
                        {fyMonths.map((m) => {
                          const val = r.months[m.key] || 0;
                          const monthState = ledgerMonthStates[m.key] || 'NOT_CALCULATED';
                          const empLockedMonths = lockedMonthsByEmp[r.emp_db_id] || [];
                          const isEmpLocked = empLockedMonths.includes(m.key);
                          if (monthState === 'NOT_CALCULATED') {
                            return (
                              <td
                                key={m.key}
                                title="Not Yet calculated on this month"
                                className="py-3 px-3 text-right text-gray-300"
                              >
                                —
                              </td>
                            );
                          }
                          if (!isEmpLocked) {
                            return (
                              <td
                                key={m.key}
                                title="Still now not calculated on this month"
                                className="py-3 px-3 text-right text-[11px] font-medium text-amber-600"
                              >
                                Not Calc
                              </td>
                            );
                          }
                          return (
                            <td
                              key={m.key}
                              className={`py-3 px-3 text-right ${val > 0 ? 'text-gray-800' : 'text-gray-300'}`}
                            >
                              {val > 0 ? Math.round(val).toLocaleString('en-IN') : '0'}
                            </td>
                          );
                        })}
                        <td className="py-3 px-4 text-right font-semibold text-blue-600 whitespace-nowrap">
                          {formatINR(r.fy_total)}
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={fyMonths.length + 5} className="py-10 text-center text-sm text-gray-500">
                        {ledgerPrepState === 'NOT_CALCULATED' || ledgerRecords.length === 0
                          ? <span className="font-semibold text-amber-700">Not Yet calculated on this month (No locked months in FY {selectedFyStart}-{String((selectedFyStart + 1) % 100).padStart(2, '0')})</span>
                          : 'No employees match your search or department filter.'}
                      </td>
                    </tr>
                  )}
                </tbody>
                {filteredLedger.length > 0 && (
                  <tfoot className="border-t border-gray-200 bg-gray-50 font-semibold tabular-nums">
                    <tr>
                      <td colSpan={4} className="py-3 px-4 text-gray-800">
                        Total ({filteredLedger.length} Employees)
                      </td>
                      {fyMonths.map((m) => (
                        <td key={m.key} className="py-3 px-3 text-right text-gray-900">
                          {Math.round(ledgerSummary.monthTotals[m.key] || 0).toLocaleString('en-IN')}
                        </td>
                      ))}
                      <td className="py-3 px-4 text-right text-blue-600 whitespace-nowrap">
                        {formatINR(ledgerSummary.grandTotal)}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Monthly Challan Modal */}
      {challanModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-gray-200 shadow-xl w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <div>
                <h2 className="text-base font-semibold text-gray-900">Update Monthly Challan</h2>
                <p className="text-xs text-gray-500 mt-0.5">
                  Applies to all employees in {formatMonthLabel(selectedPeriod)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setChallanModalOpen(false)}
                className="text-gray-400 hover:text-gray-600 p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveMonthlyChallan} className="space-y-3.5">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Challan No</label>
                <input
                  type="text"
                  value={challanNoInput}
                  onChange={(e) => setChallanNoInput(e.target.value)}
                  placeholder="e.g., 12345"
                  className="w-full px-3 py-2 rounded-md text-sm border border-gray-200 focus:outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Challan Date</label>
                <input
                  type="date"
                  value={challanDateInput}
                  onChange={(e) => setChallanDateInput(e.target.value)}
                  className="w-full px-3 py-2 rounded-md text-sm border border-gray-200 focus:outline-none focus:border-blue-500"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setChallanModalOpen(false)}
                  className="px-3.5 py-2 rounded-md text-sm font-medium border border-gray-200 text-gray-700 hover:bg-gray-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingChallan}
                  className="px-4 py-2 rounded-md text-sm font-medium bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {savingChallan ? 'Saving...' : 'Save Challan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Employee Challan Override Modal */}
      {editingRow && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-gray-200 shadow-xl w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <div>
                <h2 className="text-base font-semibold text-gray-900">Edit Employee Challan</h2>
                <p className="text-xs text-gray-500 mt-0.5">
                  {editingRow.employee_name} (Emp ID: {editingRow.pr_employee_id})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingRow(null)}
                className="text-gray-400 hover:text-gray-600 p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveEmployeeRow} className="space-y-3.5">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Challan No <span className="text-xs font-normal text-gray-400">(optional override)</span>
                </label>
                <input
                  type="text"
                  value={rowChallanNoInput}
                  onChange={(e) => setRowChallanNoInput(e.target.value)}
                  placeholder="Leave blank to use monthly challan"
                  className="w-full px-3 py-2 rounded-md text-sm border border-gray-200 focus:outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Challan Date <span className="text-xs font-normal text-gray-400">(optional override)</span>
                </label>
                <input
                  type="date"
                  value={rowChallanDateInput}
                  onChange={(e) => setRowChallanDateInput(e.target.value)}
                  className="w-full px-3 py-2 rounded-md text-sm border border-gray-200 focus:outline-none focus:border-blue-500"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingRow(null)}
                  className="px-3.5 py-2 rounded-md text-sm font-medium border border-gray-200 text-gray-700 hover:bg-gray-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingRow}
                  className="px-4 py-2 rounded-md text-sm font-medium bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {savingRow ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
