'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  Users,
  Percent,
  Briefcase,
  Coins,
  Search,
  FileSpreadsheet,
  FileText,
  Download,
  Copy,
  Check,
  ShieldCheck,
} from 'lucide-react';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { resolveActiveCompany } from '@/app/utils/companyHelper';
import { fetchWithCache } from '@/lib/apiCache';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { useModal } from '@/components/ModalProvider';
import { loadJsPdf, loadXlsx } from '@/lib/lazy-export-libs';
import { matchesEmployeeFilter } from '@/lib/utils/employeeFilter';

interface RawPfRecord {
  emp_db_id: number;
  pr_employee_id: string | number;
  pr_employee_code: string;
  employee_name: string;
  pr_department_id: number | null;
  pr_department_name: string;
  pr_designation_name: string;
  pr_pf_uan_number: string;
  pr_pf_number: string;
  pr_esi_number: string;
  pr_total_working_days: number;
  pr_present_days: number;
  pr_lop_days: number;
  pr_basic_salary: number;
  pr_gross_salary: number;
  pr_pf_employee: number;
  pr_pf_employer: number;
  pr_payroll_month: string;
  is_calculated?: boolean;
  calculation_status?: 'LOCKED' | 'NOT_CALCULATED';
  prepared_mode?: 'MANUAL' | 'AUTO' | null;
}

interface ComputedPfRow extends RawPfRecord {
  basicWages: number;
  grossWages: number;
  epfWages: number;
  epsWages: number;
  eeShare: number;
  erTotal: number;
  epsShare: number;
  erDiff: number;
  ac1Total: number;
  adminAc2: number;
  edliAc21: number;
  ac2And21Total: number;
  totalContribution: number;
  isPfApplicable: boolean;
  isCalculated: boolean;
}

type AccountView = 'ALL' | 'AC1' | 'AC10' | 'AC2_21' | 'ECR';
type PfStatusFilter = 'PF_ONLY' | 'ALL' | 'MISSING_UAN';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const formatINR = (amount: number): string =>
  `₹${Math.round(amount).toLocaleString('en-IN')}`;

const formatPdfINR = (amount: number): string =>
  `Rs. ${Math.round(amount).toLocaleString('en-IN')}`;

export default function PFReportPage() {
  const router = useRouter();
  const { hasPermission, user } = usePermissions();
  const { showAlert } = useModal();

  const currentDate = useMemo(() => new Date(), []);
  const initialMonthValue = `${currentDate.getFullYear()}-${String(currentDate.getMonth() + 1).padStart(2, '0')}`;

  const [companies, setCompanies] = useState<any[]>(() => {
    if (typeof window !== 'undefined') {
      try {
        const cached = localStorage.getItem('sidebar-company-info');
        if (cached) {
          const parsed = JSON.parse(cached);
          if (parsed?.pr_company_id) return [parsed];
        }
      } catch {}
    }
    return [];
  });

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

  const isDeptRestricted =
    (user?.role?.toUpperCase() === 'DEPT_HEAD' || user?.role?.toUpperCase() === 'DEPT_USER') &&
    Boolean(user?.departmentId);

  const [departments, setDepartments] = useState<any[]>([]);
  const [selectedDepartmentId, setSelectedDepartmentId] = useState<string>('');
  const [selectedPeriod, setSelectedPeriod] = useState<string>(initialMonthValue);
  const [accountView, setAccountView] = useState<AccountView>('ALL');
  const [pfStatusFilter, setPfStatusFilter] = useState<PfStatusFilter>('PF_ONLY');
  const [searchTerm, setSearchTerm] = useState<string>('');

  const [loading, setLoading] = useState<boolean>(false);
  const [exportingExcel, setExportingExcel] = useState<boolean>(false);
  const [exportingPdf, setExportingPdf] = useState<boolean>(false);
  const [companyDetails, setCompanyDetails] = useState<any>(null);
  const [rawRecords, setRawRecords] = useState<RawPfRecord[]>([]);
  const [preparationState, setPreparationState] = useState<'NOT_CALCULATED' | 'PARTIAL' | 'COMPLETED'>('NOT_CALCULATED');
  const [prepCounts, setPrepCounts] = useState<{ lockedCount: number; remainingCount: number; totalEligibleCount: number }>({
    lockedCount: 0,
    remainingCount: 0,
    totalEligibleCount: 0,
  });
  const [copiedEcr, setCopiedEcr] = useState<boolean>(false);

  const [selectedYear, selectedMonth] = useMemo(() => {
    const [y, m] = selectedPeriod.split('-').map(Number);
    return [y || currentDate.getFullYear(), m || currentDate.getMonth() + 1];
  }, [selectedPeriod, currentDate]);

  const canView =
    hasPermission('REPORTS', 'view') ||
    hasPermission('PF_REPORT', 'view') ||
    hasPermission('PAYROLL', 'view') ||
    hasPermission('CONSOLIDATED_SALARY_SLIP', 'view');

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
          setCompanies(res.data);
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

    const handleCompanySwitched = (e: any) => {
      const newId = e.detail?.id || e.detail?.pr_company_id;
      if (newId) setSelectedCompanyId(String(newId));
    };
    window.addEventListener('company-switched', handleCompanySwitched as EventListener);
    return () => window.removeEventListener('company-switched', handleCompanySwitched as EventListener);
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

  const fetchPfReport = useCallback(async () => {
    if (!selectedCompanyId || !canView) return;
    try {
      setLoading(true);
      const deptParam = selectedDepartmentId ? `&departmentId=${selectedDepartmentId}` : '';
      const response = await authenticatedFetch(
        `/api/reports/pf-report?companyId=${selectedCompanyId}&month=${selectedMonth}&year=${selectedYear}${deptParam}`,
        { cache: 'no-store' }
      );
      const result = await response.json();
      if (response.ok && result.success) {
        setCompanyDetails(result.data?.company || null);
        setRawRecords(result.data?.records || []);
        setPreparationState(result.data?.preparationState || (result.data?.records?.length ? 'COMPLETED' : 'NOT_CALCULATED'));
        setPrepCounts({
          lockedCount: Number(result.data?.lockedCount || 0),
          remainingCount: Number(result.data?.remainingCount || 0),
          totalEligibleCount: Number(result.data?.totalEligibleCount || 0),
        });
      } else {
        setRawRecords([]);
        setPreparationState('NOT_CALCULATED');
        setPrepCounts({ lockedCount: 0, remainingCount: 0, totalEligibleCount: 0 });
        if (result?.message) {
          showAlert(result.message, 'error');
        }
      }
    } catch (err: any) {
      console.error('Error loading PF report:', err);
      showAlert('Failed to fetch PF report data.', 'error');
    } finally {
      setLoading(false);
    }
  }, [selectedCompanyId, selectedDepartmentId, selectedMonth, selectedYear, canView, showAlert]);

  useEffect(() => {
    fetchPfReport();
  }, [fetchPfReport]);

  const computedRows: ComputedPfRow[] = useMemo(() => {
    return rawRecords
      .map((r) => {
        const isCalculated = r.is_calculated !== false;
        const basicWages = isCalculated ? Math.round(Number(r.pr_basic_salary) || 0) : 0;
        const grossWages = isCalculated ? Math.round(Number(r.pr_gross_salary) || 0) : 0;
        const eeShare = isCalculated ? Math.round(Number(r.pr_pf_employee) || 0) : 0;
        const erTotal = isCalculated ? Math.round(Number(r.pr_pf_employer) || 0) : 0;
        const isPfApplicable = isCalculated && (eeShare > 0 || erTotal > 0);

        // Statutory EPF & EPS wages derived strictly from Basic Salary (capped at ₹15,000)
        const epfWages = isPfApplicable ? Math.min(basicWages, 15000) : 0;
        const epsWages = isPfApplicable ? Math.min(basicWages, 15000) : 0;
        const epsShare = isPfApplicable ? Math.min(erTotal, Math.round(epsWages * 0.0833)) : 0;
        const erDiff = Math.max(0, erTotal - epsShare);
        const ac1Total = eeShare + erDiff;
        const adminAc2 = isPfApplicable ? Math.round(epfWages * 0.005) : 0;
        const edliAc21 = isPfApplicable ? Math.round(epfWages * 0.005) : 0;

        return {
          ...r,
          basicWages,
          grossWages,
          epfWages,
          epsWages,
          eeShare,
          erTotal,
          epsShare,
          erDiff,
          ac1Total,
          adminAc2,
          edliAc21,
          ac2And21Total: adminAc2 + edliAc21,
          totalContribution: eeShare + erTotal,
          isPfApplicable,
          isCalculated,
        };
      })
      .filter((r) => {
        if (r.isCalculated) {
          if (pfStatusFilter === 'PF_ONLY' && !r.isPfApplicable) return false;
          if (pfStatusFilter === 'MISSING_UAN' && (!r.isPfApplicable || Boolean(r.pr_pf_uan_number))) return false;
        } else {
          if (pfStatusFilter === 'MISSING_UAN') return false;
        }
        if (searchTerm) {
          const matchesBase = matchesEmployeeFilter(
            {
              id: r.emp_db_id,
              pr_employee_id: r.pr_employee_id,
              pr_employee_code: r.pr_employee_code,
              pr_first_name: r.employee_name,
            },
            searchTerm
          );
          const q = searchTerm.trim().toLowerCase();
          const matchesPf =
            r.pr_pf_uan_number.toLowerCase().includes(q) ||
            r.pr_pf_number.toLowerCase().includes(q);
          if (!matchesBase && !matchesPf) return false;
        }
        return true;
      });
  }, [rawRecords, pfStatusFilter, searchTerm]);

  const calculatedRows = useMemo(
    () => computedRows.filter((r) => r.isCalculated),
    [computedRows]
  );

  const summary = useMemo(() => {
    let missingUanCount = 0;
    let validUanCount = 0;
    let totalGross = 0;
    let totalEpfWages = 0;
    let totalEeShare = 0;
    let totalErTotal = 0;
    let totalEpsShare = 0;
    let totalErDiff = 0;
    let totalAc1 = 0;
    let totalContribution = 0;
    let totalNcpDays = 0;

    for (const r of calculatedRows) {
      if (r.isPfApplicable) {
        if (r.pr_pf_uan_number) validUanCount++;
        else missingUanCount++;
      }
      totalGross += r.grossWages;
      totalEpfWages += r.epfWages;
      totalEeShare += r.eeShare;
      totalErTotal += r.erTotal;
      totalEpsShare += r.epsShare;
      totalErDiff += r.erDiff;
      totalAc1 += r.ac1Total;
      totalContribution += r.totalContribution;
      totalNcpDays += Number(r.pr_lop_days) || 0;
    }

    const adminAc2 = Math.round(totalEpfWages * 0.005);
    const edliAc21 = Math.round(totalEpfWages * 0.005);
    const totalCharges = adminAc2 + edliAc21;
    const grandChallanTotal = totalEeShare + totalErTotal;

    return {
      missingUanCount,
      validUanCount,
      totalGross,
      totalEpfWages,
      totalEeShare,
      totalErTotal,
      totalEpsShare,
      totalErDiff,
      totalAc1,
      totalContribution,
      totalNcpDays,
      adminAc2,
      edliAc21,
      totalCharges,
      grandChallanTotal,
    };
  }, [calculatedRows]);

  const ecrContent = useMemo(() => {
    const lines = calculatedRows
      .filter((r) => r.isPfApplicable && Boolean(r.pr_pf_uan_number))
      .map((r) => {
        const cleanName = r.employee_name.replace(/#~#/g, ' ').trim().toUpperCase();
        return [
          r.pr_pf_uan_number,
          cleanName,
          r.grossWages,
          r.epfWages,
          r.epsWages,
          r.epsWages,
          r.eeShare,
          r.epsShare,
          r.erDiff,
          Math.round(Number(r.pr_lop_days) || 0),
          0,
        ].join('#~#');
      });
    return lines.join('\n');
  }, [calculatedRows]);

  const activeCompanyName =
    companyDetails?.pr_company_name ||
    companies.find((c) => String(c.pr_company_id) === String(selectedCompanyId))?.pr_company_name ||
    'Company';
  const activePfCode = companyDetails?.pr_pf_number || '';
  const monthLabel = `${MONTH_NAMES[selectedMonth - 1] || ''} ${selectedYear}`;
  const periodSlug = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;

  const viewMeta = useMemo(() => {
    switch (accountView) {
      case 'AC1':
        return {
          title: 'PF Report – Account 1',
          subtitle: 'Employee & Employer PF Contributions (Member A/c No. 1)',
          sectionTitle: 'Account 1 – Employee-wise Details',
          sectionSubtitle: 'EPF Contribution under Member Account No. 1 (EE Share + ER EPF Balance)',
        };
      case 'AC10':
        return {
          title: 'PF Report – Account 10',
          subtitle: 'Employer Pension Scheme Contributions (EPS A/c No. 10)',
          sectionTitle: 'Account 10 – Pension Contribution Details',
          sectionSubtitle: '8.33% Employer Pension contribution capped at ₹15,000 Basic wages',
        };
      case 'AC2_21':
        return {
          title: 'PF Report – Account 2 & 21',
          subtitle: 'EPF Admin Charges (0.50%) & EDLI Contribution (0.50%)',
          sectionTitle: 'Account 2 & 21 – Admin & EDLI Charges',
          sectionSubtitle: 'Statutory employer charges calculated on EPF contributory Basic wages',
        };
      case 'ECR':
        return {
          title: 'PF Report – EPFO ECR',
          subtitle: 'Electronic Challan cum Return (#~# Upload Format)',
          sectionTitle: 'EPFO ECR File Preview & Readiness',
          sectionSubtitle: 'Upload-ready #~# formatted return lines for EPFO Unified Portal',
        };
      default:
        return {
          title: 'PF Report – All Accounts',
          subtitle: 'Monthly Employee & Employer EPF, EPS, Admin & EDLI Summary',
          sectionTitle: 'All Accounts – Employee-wise PF Statement',
          sectionSubtitle: 'Complete statutory PF breakdown matching processed payroll deductions',
        };
    }
  }, [accountView]);

  const saveBlobOrBuffer = async (filename: string, data: Uint8Array | string, mimeType: string) => {
    if ((window as any).electronAPI?.saveFile) {
      const uint8 = typeof data === 'string' ? new TextEncoder().encode(data) : data;
      const res = await (window as any).electronAPI.saveFile(filename, uint8);
      if (!res?.success && !res?.canceled) {
        showAlert(`Failed to save ${filename}`, 'error');
      }
      return;
    }
    const blobPart: BlobPart =
      typeof data === 'string' ? data : new Uint8Array(data);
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
    if (computedRows.length === 0) {
      showAlert('No PF records available to export.', 'info');
      return;
    }
    try {
      setExportingExcel(true);
      const XLSX = await loadXlsx();

      const statementRows: Array<Record<string, string | number>> = computedRows.map((r, index) => ({
        'Sl. No': index + 1,
        'Employee ID': r.pr_employee_id,
        'Employee Name': r.employee_name,
        Department: r.pr_department_name,
        'UAN Number': r.pr_pf_uan_number || 'MISSING',
        'PF Number': r.pr_pf_number || '-',
        'Worked Days': r.isCalculated ? (Number(r.pr_present_days) || 0) : 'Still now not calculated on this month',
        'NCP (LOP) Days': r.isCalculated ? (Number(r.pr_lop_days) || 0) : '-',
        'Gross Wages': r.isCalculated ? r.grossWages : '-',
        'EPF Wages (Basic)': r.isCalculated ? r.epfWages : '-',
        'EE EPF (12%)': r.isCalculated ? r.eeShare : '-',
        'ER EPF Diff (3.67%)': r.isCalculated ? r.erDiff : '-',
        'Total A/c 1': r.isCalculated ? r.ac1Total : '-',
        'ER EPS A/c 10 (8.33%)': r.isCalculated ? r.epsShare : '-',
        'A/c 2 Admin (0.50%)': r.isCalculated ? r.adminAc2 : '-',
        'A/c 21 EDLI (0.50%)': r.isCalculated ? r.edliAc21 : '-',
        'Total (EE + ER)': r.isCalculated ? r.totalContribution : '-',
      }));

      statementRows.push({
        'Sl. No': '',
        'Employee ID': '',
        'Employee Name': 'GRAND TOTAL',
        Department: '',
        'UAN Number': '',
        'PF Number': '',
        'Worked Days': '',
        'NCP (LOP) Days': summary.totalNcpDays,
        'Gross Wages': summary.totalGross,
        'EPF Wages (Basic)': summary.totalEpfWages,
        'EE EPF (12%)': summary.totalEeShare,
        'ER EPF Diff (3.67%)': summary.totalErDiff,
        'Total A/c 1': summary.totalAc1,
        'ER EPS A/c 10 (8.33%)': summary.totalEpsShare,
        'A/c 2 Admin (0.50%)': summary.adminAc2,
        'A/c 21 EDLI (0.50%)': summary.edliAc21,
        'Total (EE + ER)': summary.totalContribution,
      });

      const challanRows = [
        { Account: 'Company Name', Description: activeCompanyName, Amount: '' },
        { Account: 'PF Establishment Code', Description: activePfCode || 'Not Configured', Amount: '' },
        { Account: 'Wage Month', Description: monthLabel, Amount: '' },
        { Account: 'A/c No. 1', Description: 'Employee Share (12%)', Amount: summary.totalEeShare },
        { Account: 'A/c No. 1', Description: 'Employer EPF Diff (3.67%)', Amount: summary.totalErDiff },
        { Account: 'A/c No. 10', Description: 'Employer Pension EPS (8.33%)', Amount: summary.totalEpsShare },
        { Account: 'TOTAL', Description: 'Total PF (EE + ER)', Amount: summary.grandChallanTotal },
      ];

      const wb = XLSX.utils.book_new();
      const wsStatement = XLSX.utils.aoa_to_sheet([
        [activeCompanyName],
        [`${viewMeta.title} — ${monthLabel}`],
        [`PF Establishment Code: ${activePfCode || 'Not Configured'}`],
        [],
      ]);
      XLSX.utils.sheet_add_json(wsStatement, statementRows, { origin: 'A5' });
      wsStatement['!merges'] = [
        { s: { r: 0, c: 0 }, e: { r: 0, c: 16 } },
        { s: { r: 1, c: 0 }, e: { r: 1, c: 16 } },
        { s: { r: 2, c: 0 }, e: { r: 2, c: 16 } },
      ];
      const wsChallan = XLSX.utils.json_to_sheet(challanRows);
      XLSX.utils.book_append_sheet(wb, wsStatement, 'PF Statement');
      XLSX.utils.book_append_sheet(wb, wsChallan, 'Challan Summary');

      const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
      await saveBlobOrBuffer(
        `PF_Report_${accountView}_${periodSlug}.xlsx`,
        new Uint8Array(wbout),
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
    } catch (err: any) {
      console.error('Excel export failed:', err);
      showAlert('Failed to export PF Report Excel.', 'error');
    } finally {
      setExportingExcel(false);
    }
  };

  const handleExportPdf = async () => {
    if (computedRows.length === 0) {
      showAlert('No PF records available to export.', 'info');
      return;
    }
    try {
      setExportingPdf(true);
      const { jsPDF, autoTable } = await loadJsPdf();
      const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });

      const rawLogoUrl =
        companyDetails?.pr_logo_url ||
        companies.find((c) => String(c.pr_company_id || c.id) === String(selectedCompanyId))?.pr_logo_url ||
        '';
      let logoPng: string | null = null;
      if (rawLogoUrl) {
        try {
          logoPng = await new Promise<string | null>((resolve) => {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => {
              try {
                const canvas = document.createElement('canvas');
                canvas.width = img.naturalWidth || 128;
                canvas.height = img.naturalHeight || 128;
                const ctx = canvas.getContext('2d');
                if (!ctx) {
                  resolve(null);
                  return;
                }
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                resolve(canvas.toDataURL('image/png'));
              } catch {
                resolve(null);
              }
            };
            img.onerror = () => resolve(null);
            img.src = String(rawLogoUrl);
          });
        } catch {}
      }

      let nameX = 14;
      if (logoPng) {
        try {
          doc.addImage(logoPng, 'PNG', 14, 7.5, 10, 10);
          nameX = 27;
        } catch {}
      }

      doc.setFontSize(15);
      doc.setFont('helvetica', 'bold');
      doc.text(String(activeCompanyName).toUpperCase(), nameX, 15);

      doc.setFontSize(10);
      doc.setFont('helvetica', 'normal');
      doc.text(`${viewMeta.title} — ${monthLabel}`, 14, 22);
      doc.text(`PF Establishment Code: ${activePfCode || 'Not Configured'}   |   EPF Wage Cap: Rs. 15,000 (Basic)`, 14, 28);

      const headers = [[
        '#', 'Employee', 'Dept', 'UAN / PF No.', 'Worked/NCP', 'Gross',
        'EPF Wages', 'EE (12%)', 'EPS (8.33%)', 'ER Diff (3.67%)', 'Total A/c 1', 'Total (EE+ER)'
      ]];

      const body: any[][] = computedRows.map((r, idx) =>
        r.isCalculated
          ? [
              idx + 1,
              `${r.employee_name} (${r.pr_employee_id})`,
              r.pr_department_name,
              r.pr_pf_uan_number || 'MISSING UAN',
              `${r.pr_present_days} / ${r.pr_lop_days}`,
              Math.round(r.grossWages).toLocaleString('en-IN'),
              Math.round(r.epfWages).toLocaleString('en-IN'),
              Math.round(r.eeShare).toLocaleString('en-IN'),
              Math.round(r.epsShare).toLocaleString('en-IN'),
              Math.round(r.erDiff).toLocaleString('en-IN'),
              Math.round(r.ac1Total).toLocaleString('en-IN'),
              Math.round(r.totalContribution).toLocaleString('en-IN'),
            ]
          : [
              idx + 1,
              `${r.employee_name} (${r.pr_employee_id})`,
              r.pr_department_name,
              r.pr_pf_uan_number || 'MISSING UAN',
              { content: 'Still now not calculated on this month', colSpan: 8, styles: { halign: 'center', textColor: [180, 83, 9], fontStyle: 'italic' } },
            ]
      );

      body.push([
        '', `Total (${calculatedRows.length} Calculated)`, '', '',
        `- / ${summary.totalNcpDays}`,
        Math.round(summary.totalGross).toLocaleString('en-IN'),
        Math.round(summary.totalEpfWages).toLocaleString('en-IN'),
        Math.round(summary.totalEeShare).toLocaleString('en-IN'),
        Math.round(summary.totalEpsShare).toLocaleString('en-IN'),
        Math.round(summary.totalErDiff).toLocaleString('en-IN'),
        Math.round(summary.totalAc1).toLocaleString('en-IN'),
        Math.round(summary.totalContribution).toLocaleString('en-IN'),
      ]);

      autoTable(doc, {
        startY: 33,
        head: headers,
        body,
        theme: 'grid',
        headStyles: { fillColor: [30, 58, 138], textColor: 255, fontSize: 7.5 },
        styles: { fontSize: 7, cellPadding: 2 },
        columnStyles: {
          0: { cellWidth: 8, halign: 'center' },
          1: { cellWidth: 42 },
          2: { cellWidth: 24 },
          3: { cellWidth: 26 },
          4: { cellWidth: 18, halign: 'center' },
          5: { cellWidth: 20, halign: 'right' },
          6: { cellWidth: 20, halign: 'right' },
          7: { cellWidth: 18, halign: 'right' },
          8: { cellWidth: 20, halign: 'right' },
          9: { cellWidth: 22, halign: 'right' },
          10: { cellWidth: 22, halign: 'right' },
          11: { cellWidth: 'auto', halign: 'right' },
        },
        didParseCell: (data) => {
          if (data.section === 'body' && data.row.index === body.length - 1) {
            data.cell.styles.fontStyle = 'bold';
            data.cell.styles.fillColor = [239, 246, 255];
          }
        },
      });

      const finalY = (doc as any).lastAutoTable?.finalY ? (doc as any).lastAutoTable.finalY + 8 : 140;
      autoTable(doc, {
        startY: finalY,
        head: [['EPFO Challan Account', 'Description', 'Amount']],
        body: [
          ['A/c No. 1', 'Employee Share (12%)', formatPdfINR(summary.totalEeShare)],
          ['A/c No. 1', 'Employer EPF Diff (3.67%)', formatPdfINR(summary.totalErDiff)],
          ['A/c No. 10', 'Employer Pension EPS (8.33%)', formatPdfINR(summary.totalEpsShare)],
          ['TOTAL', 'Total PF (EE + ER)', formatPdfINR(summary.grandChallanTotal)],
        ],
        theme: 'grid',
        tableWidth: 145,
        headStyles: { fillColor: [30, 58, 138], textColor: 255, fontSize: 8 },
        styles: { fontSize: 7.5, cellPadding: 2 },
        columnStyles: { 2: { halign: 'right' } },
        didParseCell: (data) => {
          if (data.section === 'body' && data.row.index === 3) {
            data.cell.styles.fontStyle = 'bold';
            data.cell.styles.fillColor = [220, 252, 231];
          }
        },
      });

      const pdfBytes = new Uint8Array(doc.output('arraybuffer'));
      await saveBlobOrBuffer(`PF_Report_${accountView}_${periodSlug}.pdf`, pdfBytes, 'application/pdf');
    } catch (err: any) {
      console.error('PDF export failed:', err);
      showAlert('Failed to export PF Report PDF.', 'error');
    } finally {
      setExportingPdf(false);
    }
  };

  const handleDownloadEcr = async () => {
    if (!ecrContent) {
      showAlert('No PF-applicable employees with a valid UAN were found for ECR export.', 'warning');
      return;
    }
    if (summary.missingUanCount > 0) {
      await showAlert(
        `${summary.missingUanCount} PF-applicable employee(s) are missing a UAN and were excluded from the ECR file. Please update their UAN in Employee Master -> Bank Details.`,
        'warning',
        'Missing UAN Warning'
      );
    }
    await saveBlobOrBuffer(`EPFO_ECR_${periodSlug}.txt`, ecrContent, 'text/plain;charset=utf-8');
  };

  const handleCopyEcr = async () => {
    if (!ecrContent) return;
    try {
      await navigator.clipboard.writeText(ecrContent);
      setCopiedEcr(true);
      setTimeout(() => setCopiedEcr(false), 2000);
    } catch {
      showAlert('Unable to copy ECR text to clipboard.', 'error');
    }
  };

  if (!canView) {
    return (
      <div className="min-h-screen bg-white p-4 md:p-8 flex items-center justify-center">
        <div className="max-w-md w-full text-center">
          <div className="bg-red-50 p-8 rounded-3xl border border-red-100 shadow-sm">
            <h2 className="text-2xl font-bold text-gray-900 mb-2">Access Denied</h2>
            <p className="text-gray-600">You don&apos;t have permission to view the PF Report.</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div id="main-content" className="min-h-screen bg-slate-50/70 p-4 sm:p-6">
      <div className="w-full space-y-4">
        {/* Top Header */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <button
              type="button"
              onClick={() => router.back()}
              className="mt-1 p-2 rounded-xl bg-white border border-gray-200 text-gray-600 hover:text-gray-900 hover:bg-gray-50 transition shadow-xs cursor-pointer print:hidden"
              title="Go Back"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-bold text-gray-900">{viewMeta.title}</h1>
                <span className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-white border border-gray-200 text-gray-600">
                  {activeCompanyName}
                </span>
                {activePfCode && (
                  <span className="px-2.5 py-0.5 rounded-full text-xs font-mono bg-blue-50 border border-blue-200 text-blue-700">
                    PF: {activePfCode}
                  </span>
                )}
              </div>
              <p className="text-xs sm:text-sm text-gray-500 mt-0.5">{viewMeta.subtitle}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <button
              type="button"
              onClick={handleExportExcel}
              disabled={loading || exportingExcel || calculatedRows.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 disabled:opacity-50 disabled:cursor-not-allowed transition cursor-pointer"
            >
              <FileSpreadsheet className="w-4 h-4" />
              {exportingExcel ? 'Exporting...' : 'Excel'}
            </button>

            <button
              type="button"
              onClick={handleExportPdf}
              disabled={loading || exportingPdf || calculatedRows.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-red-50 text-red-700 border border-red-200 hover:bg-red-100 disabled:opacity-50 disabled:cursor-not-allowed transition cursor-pointer"
            >
              <FileText className="w-4 h-4" />
              {exportingPdf ? 'Exporting...' : 'PDF'}
            </button>

            <button
              type="button"
              onClick={handleDownloadEcr}
              disabled={loading || !ecrContent}
              title={!ecrContent ? 'Add employee UAN in Bank Details to enable ECR download' : 'Download EPFO ECR text file'}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 border border-slate-200 hover:bg-slate-200 disabled:opacity-50 disabled:cursor-not-allowed transition cursor-pointer"
            >
              <Download className="w-4 h-4" />
              ECR (.txt)
            </button>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="bg-white border border-gray-200 rounded-2xl p-4 shadow-xs print:hidden">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
            {companies.length > 1 && (
              <div className="lg:col-span-2">
                <label className="block text-[11px] font-semibold text-gray-500 uppercase tracking-wider mb-1">
                  Company
                </label>
                <select
                  value={selectedCompanyId}
                  onChange={(e) => setSelectedCompanyId(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-200 rounded-xl bg-white text-sm text-gray-800 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                >
                  {companies.map((c) => (
                    <option key={c.pr_company_id} value={c.pr_company_id}>
                      {c.pr_company_name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className={companies.length > 1 ? 'lg:col-span-2' : 'lg:col-span-2'}>
              <label className="block text-[11px] font-semibold text-gray-500 uppercase tracking-wider mb-1">
                Month
              </label>
              <input
                type="month"
                value={selectedPeriod}
                onChange={(e) => e.target.value && setSelectedPeriod(e.target.value)}
                onClick={(e) => {
                  try {
                    e.currentTarget.showPicker?.();
                  } catch {}
                }}
                className="w-full px-3 py-2 border border-gray-200 rounded-xl bg-white text-sm text-gray-800 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none cursor-pointer"
              />
            </div>

            <div className="lg:col-span-2">
              <label className="block text-[11px] font-semibold text-gray-500 uppercase tracking-wider mb-1">
                Department
              </label>
              <select
                value={isDeptRestricted && user?.departmentId ? String(user.departmentId) : selectedDepartmentId}
                onChange={(e) => setSelectedDepartmentId(e.target.value)}
                disabled={isDeptRestricted}
                className="w-full px-3 py-2 border border-gray-200 rounded-xl bg-white text-sm text-gray-800 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none disabled:bg-gray-100 disabled:cursor-not-allowed"
              >
                {!isDeptRestricted && <option value="">All Departments</option>}
                {departments
                  .filter((d) => !isDeptRestricted || String(d.pr_department_id) === String(user?.departmentId))
                  .map((d) => (
                    <option key={d.pr_department_id} value={d.pr_department_id}>
                      {d.pr_department_name}
                    </option>
                  ))}
              </select>
            </div>

            <div className="lg:col-span-3">
              <label className="block text-[11px] font-semibold text-gray-500 uppercase tracking-wider mb-1">
                Account
              </label>
              <select
                value={accountView}
                onChange={(e) => setAccountView(e.target.value as AccountView)}
                className="w-full px-3 py-2 border border-blue-300 rounded-xl bg-white text-sm font-medium text-gray-800 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
              >
                <option value="ALL">All Accounts (Full PF Statement)</option>
                <option value="AC1">Account 1 – EPF (EE 12% + ER 3.67%)</option>
                <option value="AC10">Account 10 – EPS Pension (8.33%)</option>
                <option value="AC2_21">Account 2 &amp; 21 – Admin &amp; EDLI (1%)</option>
                <option value="ECR">EPFO ECR File Preview (#~#)</option>
              </select>
            </div>

            <div className="lg:col-span-2">
              <label className="block text-[11px] font-semibold text-gray-500 uppercase tracking-wider mb-1">
                PF Status
              </label>
              <select
                value={pfStatusFilter}
                onChange={(e) => setPfStatusFilter(e.target.value as PfStatusFilter)}
                className="w-full px-3 py-2 border border-gray-200 rounded-xl bg-white text-sm text-gray-800 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
              >
                <option value="PF_ONLY">PF Applicable Only</option>
                <option value="ALL">All Processed</option>
                <option value="MISSING_UAN">Missing UAN Only</option>
              </select>
            </div>

            <div className={companies.length > 1 ? 'lg:col-span-12 xl:col-span-3' : 'lg:col-span-3'}>
              <label className="block text-[11px] font-semibold text-gray-500 uppercase tracking-wider mb-1">
                Search
              </label>
              <div className="relative">
                <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  placeholder="Search by name, ID, UAN or PF no..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 border border-gray-200 rounded-xl bg-white text-sm text-gray-800 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                />
              </div>
            </div>
          </div>
        </div>

        {/* 4 Icon KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
          {/* Card 1: Employees Covered */}
          <div className="bg-white border border-gray-200 rounded-2xl p-4 shadow-xs flex items-center gap-3.5">
            <div className="w-11 h-11 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              <Users className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-xs text-gray-500 font-medium">Employees Covered</div>
              <div className="flex items-center gap-2 mt-0.5">
                <span className="text-2xl font-bold text-gray-900 tabular-nums">{calculatedRows.length}</span>
                {summary.missingUanCount > 0 && (
                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-semibold">
                    {summary.missingUanCount} No UAN
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Card 2 */}
          <div className="bg-white border border-gray-200 rounded-2xl p-4 shadow-xs flex items-center gap-3.5">
            <div className="w-11 h-11 rounded-full bg-purple-50 text-purple-600 flex items-center justify-center shrink-0">
              <Percent className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-xs text-gray-500 font-medium">
                {accountView === 'AC10'
                  ? 'EPS Wage Base (Basic)'
                  : accountView === 'AC2_21'
                    ? 'EPF Wage Base (Basic)'
                    : accountView === 'ECR'
                      ? 'Valid UAN Ready'
                      : 'Employee Share (12%)'}
              </div>
              <div className="text-2xl font-bold text-gray-900 tabular-nums mt-0.5">
                {accountView === 'AC10' || accountView === 'AC2_21'
                  ? formatINR(summary.totalEpfWages)
                  : accountView === 'ECR'
                    ? `${summary.validUanCount} / ${computedRows.filter((r) => r.isPfApplicable).length}`
                    : formatINR(summary.totalEeShare)}
              </div>
            </div>
          </div>

          {/* Card 3 */}
          <div className="bg-white border border-gray-200 rounded-2xl p-4 shadow-xs flex items-center gap-3.5">
            <div className="w-11 h-11 rounded-full bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
              <Briefcase className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-xs text-gray-500 font-medium">
                {accountView === 'AC1'
                  ? 'Employer EPF (3.67%)'
                  : accountView === 'AC10'
                    ? 'Employer EPS (8.33%)'
                    : accountView === 'AC2_21'
                      ? 'A/c 2 Admin (0.50%)'
                      : accountView === 'ECR'
                        ? 'Total NCP (LOP) Days'
                        : 'Employer Share (EPS + EPF)'}
              </div>
              <div className="text-2xl font-bold text-gray-900 tabular-nums mt-0.5">
                {accountView === 'AC1'
                  ? formatINR(summary.totalErDiff)
                  : accountView === 'AC10'
                    ? formatINR(summary.totalEpsShare)
                    : accountView === 'AC2_21'
                      ? formatINR(summary.adminAc2)
                      : accountView === 'ECR'
                        ? summary.totalNcpDays
                        : formatINR(summary.totalErTotal)}
              </div>
            </div>
          </div>

          {/* Card 4: Highlighted Emerald Total */}
          <div className="bg-emerald-50/75 border border-emerald-200 rounded-2xl p-4 shadow-xs flex items-center gap-3.5">
            <div className="w-11 h-11 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
              <Coins className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-xs text-emerald-800 font-medium">
                {accountView === 'AC1'
                  ? 'Total – Account 1'
                  : accountView === 'AC10'
                    ? 'Total – Account 10'
                    : accountView === 'AC2_21'
                      ? 'Total – A/c 2 & 21'
                      : accountView === 'ECR'
                        ? 'Total ECR (EE + ER)'
                        : 'Total PF (EE + ER)'}
              </div>
              <div className="text-2xl font-bold text-emerald-700 tabular-nums mt-0.5">
                {accountView === 'AC1'
                  ? formatINR(summary.totalAc1)
                  : accountView === 'AC10'
                    ? formatINR(summary.totalEpsShare)
                    : accountView === 'AC2_21'
                      ? formatINR(summary.totalCharges)
                      : accountView === 'ECR'
                        ? formatINR(summary.totalContribution)
                        : formatINR(summary.grandChallanTotal)}
              </div>
            </div>
          </div>
        </div>

        {/* Main Details Card */}
        <div className="bg-white border border-gray-200 rounded-2xl shadow-xs overflow-hidden print:overflow-visible">
          <div className="px-5 py-4 border-b border-gray-200 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-start gap-2.5">
              <span className="w-1 h-9 rounded-full bg-blue-600 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-base font-bold text-gray-900">{viewMeta.sectionTitle}</h2>
                <p className="text-xs text-gray-500">{viewMeta.sectionSubtitle}</p>
              </div>
            </div>
            <div className="text-xs text-gray-500">
              {monthLabel} • <strong className="text-gray-800">{calculatedRows.length}</strong> calculated
              {preparationState === 'PARTIAL' && prepCounts.remainingCount > 0 && (
                <span className="ml-2 inline-flex items-center px-2.5 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 font-semibold">
                  {prepCounts.remainingCount} remaining — Still now not calculated on this month
                </span>
              )}
            </div>
          </div>

          {!loading && preparationState === 'PARTIAL' && (
            <div className="mx-5 mt-4 px-4 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
              <span>
                <strong>Partial Salary Preparation ({monthLabel}):</strong> {prepCounts.lockedCount} employee(s) locked and shown.{' '}
                {prepCounts.remainingCount} remaining employee(s) show <em>&ldquo;Still now not calculated on this month&rdquo;</em> until manual lock or 11:59 PM auto payroll.
              </span>
            </div>
          )}

          {loading ? (
            <div className="py-16 flex flex-col items-center justify-center">
              <div className="w-10 h-10 border-4 border-blue-200 border-t-blue-600 rounded-full animate-spin" />
              <p className="mt-3 text-sm text-gray-500">Loading PF report...</p>
            </div>
          ) : accountView === 'ECR' ? (
            <div className="p-5 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-gray-50 border border-gray-200 flex items-center justify-between">
                  <span className="text-gray-600 flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-emerald-600" />
                    Employees with Valid UAN
                  </span>
                  <strong className="text-emerald-700">
                    {summary.validUanCount} / {computedRows.filter((r) => r.isPfApplicable).length}
                  </strong>
                </div>
                <div className="p-3 rounded-xl bg-gray-50 border border-gray-200 flex items-center justify-between">
                  <span className="text-gray-600">Missing UAN (excluded from ECR)</span>
                  <strong className={summary.missingUanCount > 0 ? 'text-amber-700' : 'text-emerald-700'}>
                    {summary.missingUanCount}
                  </strong>
                </div>
                <div className="p-3 rounded-xl bg-gray-50 border border-gray-200 flex items-center justify-between">
                  <span className="text-gray-600">Total Challan Remittance</span>
                  <strong className="text-emerald-700">{formatINR(summary.grandChallanTotal)}</strong>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-gray-600">
                  Format:{' '}
                  <code className="bg-gray-100 px-1.5 py-0.5 rounded text-gray-800">
                    UAN#~#Member Name#~#Gross Wages#~#EPF Wages#~#EPS Wages#~#EDLI Wages#~#EE Share#~#EPS Share#~#ER Diff#~#NCP Days#~#Refund
                  </code>
                </span>
                <button
                  type="button"
                  onClick={handleCopyEcr}
                  disabled={!ecrContent}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 font-semibold text-gray-700 disabled:opacity-50 cursor-pointer"
                >
                  {copiedEcr ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedEcr ? 'Copied!' : 'Copy ECR Text'}
                </button>
              </div>
              <pre className="p-4 rounded-xl bg-gray-50 border border-gray-200 text-xs font-mono text-gray-800 overflow-x-auto leading-relaxed">
                {ecrContent || 'No PF-applicable employees with valid UAN for ECR generation.'}
              </pre>
            </div>
          ) : (
            <>
              {/* Desktop Table */}
              <div className="hidden md:block print:block overflow-x-auto print:overflow-visible">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-gray-50/80 border-b border-gray-200 text-gray-600 uppercase tracking-wide">
                    <tr>
                      <th className="px-4 py-3 font-semibold w-10">#</th>
                      <th className="px-4 py-3 font-semibold">Employee</th>
                      <th className="px-4 py-3 font-semibold">UAN / PF No.</th>
                      {accountView !== 'AC2_21' && (
                        <th className="px-4 py-3 font-semibold text-center">Worked / NCP</th>
                      )}
                      {accountView === 'ALL' && (
                        <th className="px-4 py-3 font-semibold text-right">Gross Wages</th>
                      )}
                      <th className="px-4 py-3 font-semibold text-right">
                        {accountView === 'AC10' ? 'EPS Wages (Basic)' : 'EPF Wages (Basic)'}
                      </th>

                      {accountView === 'ALL' && (
                        <>
                          <th className="px-4 py-3 font-semibold text-right">Employee (12%)</th>
                          <th className="px-4 py-3 font-semibold text-right">Employer (EPS + EPF)</th>
                          <th className="px-4 py-3 font-semibold text-right">Total (EE + ER)</th>
                        </>
                      )}

                      {accountView === 'AC1' && (
                        <>
                          <th className="px-4 py-3 font-semibold text-right">Employee Share (12%)</th>
                          <th className="px-4 py-3 font-semibold text-right">Employer EPF (3.67%)</th>
                          <th className="px-4 py-3 font-semibold text-right">Total – A/c 1</th>
                        </>
                      )}

                      {accountView === 'AC10' && (
                        <th className="px-4 py-3 font-semibold text-right">Employer EPS (8.33%)</th>
                      )}

                      {accountView === 'AC2_21' && (
                        <>
                          <th className="px-4 py-3 font-semibold text-right">A/c 2 Admin (0.50%)</th>
                          <th className="px-4 py-3 font-semibold text-right">A/c 21 EDLI (0.50%)</th>
                          <th className="px-4 py-3 font-semibold text-right">Total – A/c 2 &amp; 21</th>
                        </>
                      )}
                    </tr>
                  </thead>

                  <tbody className="divide-y divide-gray-100">
                    {computedRows.length === 0 ? (
                      <tr>
                        <td colSpan={9} className="px-4 py-12 text-center">
                          {preparationState === 'NOT_CALCULATED' ? (
                            <div className="space-y-1">
                              <div className="text-sm font-semibold text-amber-700">
                                Not Yet calculated on this month
                              </div>
                              <div className="text-xs text-gray-500">
                                PF Report for {monthLabel} will appear once salary is calculated and locked (&ldquo;Yes, Prepare &amp; Lock&rdquo; or Auto Payroll).
                              </div>
                            </div>
                          ) : (
                            <span className="text-gray-500">No PF employees match the selected filters for {monthLabel}.</span>
                          )}
                        </td>
                      </tr>
                    ) : (
                      computedRows.map((r, idx) => (
                        <tr key={r.emp_db_id} className={`transition ${r.isCalculated ? 'hover:bg-blue-50/30' : 'bg-amber-50/30'}`}>
                          <td className="px-4 py-3.5 text-gray-500">{idx + 1}</td>
                          <td className="px-4 py-3.5">
                            <div className="font-semibold text-gray-900 text-sm">{r.employee_name}</div>
                            <div className="text-gray-500">
                              ID: {r.pr_employee_id} • {r.pr_department_name}
                            </div>
                          </td>
                          <td className="px-4 py-3.5">
                            {r.pr_pf_uan_number ? (
                              <div className="font-mono text-gray-900 font-medium">{r.pr_pf_uan_number}</div>
                            ) : (
                              <span className="inline-block px-2.5 py-0.5 rounded-md bg-amber-100 text-amber-800 font-semibold">
                                Missing UAN
                              </span>
                            )}
                            {r.pr_pf_number && (
                              <div className="text-[11px] font-mono text-gray-500 mt-0.5">PF: {r.pr_pf_number}</div>
                            )}
                          </td>

                          {!r.isCalculated ? (
                            <td
                              colSpan={accountView === 'ALL' ? 6 : accountView === 'AC1' ? 5 : accountView === 'AC10' ? 3 : 4}
                              className="px-4 py-3.5 text-center"
                            >
                              <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-800 border border-amber-200">
                                Still now not calculated on this month
                              </span>
                            </td>
                          ) : (
                            <>
                              {accountView !== 'AC2_21' && (
                                <td className="px-4 py-3.5 text-center tabular-nums text-sm">
                                  {r.pr_present_days} /{' '}
                                  <span className={r.pr_lop_days > 0 ? 'text-red-600 font-semibold' : 'text-gray-600'}>
                                    {r.pr_lop_days}
                                  </span>
                                </td>
                              )}

                              {accountView === 'ALL' && (
                                <td className="px-4 py-3.5 text-right tabular-nums text-sm text-gray-700">
                                  {formatINR(r.grossWages)}
                                </td>
                              )}

                              <td className="px-4 py-3.5 text-right tabular-nums text-sm font-medium text-gray-900">
                                {formatINR(accountView === 'AC10' ? r.epsWages : r.epfWages)}
                              </td>

                              {accountView === 'ALL' && (
                                <>
                                  <td className="px-4 py-3.5 text-right tabular-nums text-sm font-medium text-gray-900">
                                    {formatINR(r.eeShare)}
                                  </td>
                                  <td className="px-4 py-3.5 text-right tabular-nums">
                                    <div className="text-sm font-medium text-gray-900">{formatINR(r.erTotal)}</div>
                                    <div className="text-[11px] text-gray-500">
                                      EPS {formatINR(r.epsShare)} + EPF {formatINR(r.erDiff)}
                                    </div>
                                  </td>
                                  <td className="px-4 py-3.5 text-right tabular-nums text-sm font-bold text-emerald-700">
                                    {formatINR(r.totalContribution)}
                                  </td>
                                </>
                              )}

                              {accountView === 'AC1' && (
                                <>
                                  <td className="px-4 py-3.5 text-right tabular-nums text-sm font-medium text-gray-900">
                                    {formatINR(r.eeShare)}
                                  </td>
                                  <td className="px-4 py-3.5 text-right tabular-nums text-sm font-medium text-gray-900">
                                    {formatINR(r.erDiff)}
                                  </td>
                                  <td className="px-4 py-3.5 text-right tabular-nums text-sm font-bold text-emerald-700">
                                    {formatINR(r.ac1Total)}
                                  </td>
                                </>
                              )}

                              {accountView === 'AC10' && (
                                <td className="px-4 py-3.5 text-right tabular-nums text-sm font-bold text-emerald-700">
                                  {formatINR(r.epsShare)}
                                </td>
                              )}

                              {accountView === 'AC2_21' && (
                                <>
                                  <td className="px-4 py-3.5 text-right tabular-nums text-sm font-medium text-gray-900">
                                    {formatINR(r.adminAc2)}
                                  </td>
                                  <td className="px-4 py-3.5 text-right tabular-nums text-sm font-medium text-gray-900">
                                    {formatINR(r.edliAc21)}
                                  </td>
                                  <td className="px-4 py-3.5 text-right tabular-nums text-sm font-bold text-emerald-700">
                                    {formatINR(r.ac2And21Total)}
                                  </td>
                                </>
                              )}
                            </>
                          )}
                        </tr>
                      ))
                    )}
                  </tbody>

                  {calculatedRows.length > 0 && (
                    <tfoot className="bg-blue-50/70 font-bold border-t border-blue-100 text-gray-900">
                      <tr>
                        <td
                          colSpan={accountView === 'AC2_21' ? 3 : 4}
                          className="px-4 py-3.5 text-sm text-blue-700"
                        >
                          Total ({calculatedRows.length} Calculated Employees)
                        </td>

                        {accountView === 'ALL' && (
                          <td className="px-4 py-3.5 text-right tabular-nums text-sm">
                            {formatINR(summary.totalGross)}
                          </td>
                        )}

                        <td className="px-4 py-3.5 text-right tabular-nums text-sm">
                          {formatINR(summary.totalEpfWages)}
                        </td>

                        {accountView === 'ALL' && (
                          <>
                            <td className="px-4 py-3.5 text-right tabular-nums text-sm text-blue-700">
                              {formatINR(summary.totalEeShare)}
                            </td>
                            <td className="px-4 py-3.5 text-right tabular-nums text-blue-700">
                              <div className="text-sm">{formatINR(summary.totalErTotal)}</div>
                              <div className="text-[11px] font-medium text-blue-600/80">
                                EPS {formatINR(summary.totalEpsShare)} + EPF {formatINR(summary.totalErDiff)}
                              </div>
                            </td>
                            <td className="px-4 py-3.5 text-right tabular-nums text-sm text-emerald-700">
                              {formatINR(summary.totalContribution)}
                            </td>
                          </>
                        )}

                        {accountView === 'AC1' && (
                          <>
                            <td className="px-4 py-3.5 text-right tabular-nums text-sm text-blue-700">
                              {formatINR(summary.totalEeShare)}
                            </td>
                            <td className="px-4 py-3.5 text-right tabular-nums text-sm text-blue-700">
                              {formatINR(summary.totalErDiff)}
                            </td>
                            <td className="px-4 py-3.5 text-right tabular-nums text-sm text-emerald-700">
                              {formatINR(summary.totalAc1)}
                            </td>
                          </>
                        )}

                        {accountView === 'AC10' && (
                          <td className="px-4 py-3.5 text-right tabular-nums text-sm text-emerald-700">
                            {formatINR(summary.totalEpsShare)}
                          </td>
                        )}

                        {accountView === 'AC2_21' && (
                          <>
                            <td className="px-4 py-3.5 text-right tabular-nums text-sm text-blue-700">
                              {formatINR(summary.adminAc2)}
                            </td>
                            <td className="px-4 py-3.5 text-right tabular-nums text-sm text-blue-700">
                              {formatINR(summary.edliAc21)}
                            </td>
                            <td className="px-4 py-3.5 text-right tabular-nums text-sm text-emerald-700">
                              {formatINR(summary.totalCharges)}
                            </td>
                          </>
                        )}
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>

              {/* Mobile Cards */}
              <div className="block md:hidden divide-y divide-gray-200">
                {computedRows.length === 0 ? (
                  <div className="p-6 text-center text-sm text-gray-500">
                    {preparationState === 'NOT_CALCULATED' ? (
                      <span className="font-semibold text-amber-700">Not Yet calculated on this month</span>
                    ) : (
                      <span>No PF employees match the selected filters for {monthLabel}.</span>
                    )}
                  </div>
                ) : (
                  computedRows.map((r) => (
                    <div key={`mobile-pf-${r.emp_db_id}`} className={`p-4 space-y-2.5 text-xs ${!r.isCalculated ? 'bg-amber-50/30' : ''}`}>
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-sm font-semibold text-gray-900">{r.employee_name}</div>
                          <div className="text-gray-500">
                            ID: {r.pr_employee_id} • {r.pr_department_name}
                          </div>
                        </div>
                        {r.pr_pf_uan_number ? (
                          <span className="font-mono bg-gray-100 px-2 py-0.5 rounded text-gray-700">
                            {r.pr_pf_uan_number}
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold">
                            Missing UAN
                          </span>
                        )}
                      </div>
                      {!r.isCalculated ? (
                        <div className="px-3 py-2 rounded-xl bg-amber-100/80 border border-amber-200 text-amber-800 font-semibold text-center">
                          Still now not calculated on this month
                        </div>
                      ) : (
                        <div className="grid grid-cols-3 gap-2 bg-gray-50 p-2.5 rounded-xl border border-gray-100 text-center">
                          <div>
                            <div className="text-gray-500">EPF Wages</div>
                            <div className="font-semibold text-gray-900">{formatINR(r.epfWages)}</div>
                          </div>
                          <div>
                            <div className="text-gray-500">EE (12%)</div>
                            <div className="font-semibold text-blue-700">{formatINR(r.eeShare)}</div>
                          </div>
                          <div>
                            <div className="text-gray-500">
                              {accountView === 'AC1' ? 'Total A/c 1' : 'Total PF'}
                            </div>
                            <div className="font-bold text-emerald-700">
                              {formatINR(accountView === 'AC1' ? r.ac1Total : r.totalContribution)}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
