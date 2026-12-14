"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { authenticatedFetch } from "@/app/utils/authHelper";
import { fetchWithCache } from "@/lib/apiCache";
import { getActiveCompanyId, resolveActiveCompany, switchActiveCompany } from "@/app/utils/companyHelper";
import SalaryPreparationBanner, { PreparationStatusState } from "@/components/SalaryPreparationBanner";
import { usePayrollCalcToggles } from "@/lib/hooks/usePayrollCalcToggles";
import { useModal } from "@/components/ModalProvider";
import { usePermissions } from "@/lib/auth/PermissionsContext";
import { validateMonthlyPeriod } from "@/lib/utils/dateValidation";
import { formatEmployeeName } from "@/lib/utils/employeeFilter";
import { Clock, X, Calculator } from "lucide-react";
import { formatHoursToHM, calculateOT } from "@/lib/centralized-ot-calculator";
import { applyNetPayableRounding, NetPayableRoundingMode } from "@/lib/payroll-calculator";
import NetSalaryFormulaStrip from "@/components/NetSalaryFormulaStrip";
import MonthYearPicker from "@/components/MonthYearPicker";
import { maybePromptPrepareAndLockAfterSave } from "@/lib/utils/promptSalaryPrepare";

const PAGE_SIZE = 50;
const BULK_BATCH_SIZE = 250;

interface CalculationEmployee {
  id: number;
  pr_employee_id: number;
  pr_employee_code: string;
  pr_first_name: string;
  pr_middle_name?: string;
  pr_last_name: string;
  pr_company_id: number | string;
  pr_department_name?: string;
  pr_designation_name?: string;
  pr_subcategory_name?: string;
  pr_department_id?: number | string;
  pr_designation_id?: number | string;
  pr_ot_applicable?: string | null;
}

interface Company {
  pr_company_id: number | string;
  pr_company_name: string;
  pr_company_code: string;
  pr_working_days_per_month?: number;
}

interface Department {
  pr_department_id: number;
  pr_department_name: string;
}


interface PayrollData {
  employeeId: number;
  payrollMonth: string;
  salaryStructureId: number;
  totalWorkingDays: number;
  presentDays: number;
  lopDays: number;
  fullPresentDays?: number;
  halfDays?: number;
  weekOffDays?: number;
  paidLeaveDays?: number;
  basicSalary: number;
  hra: number;
  conveyance?: number;
  medical?: number;
  da: number;
  lta: number;
  specialAllowance: number;
  bonus: number;
  appliedRates?: number[];
  hasSplitRates?: boolean;
  otAmount: number;
  incentiveAmount: number;
  customDeductionAmount: number;
  advanceDeductionAmount?: number;
  advancePaymentAmount?: number;
  messDeductionAmount?: number;
  otRatePerHour?: number;
  otHours?: number;
  otEligibleHours?: number;
  otTotalHours?: number;
  otSystemHours?: number;
  otSystemAmount?: number;
  isOtApproved?: boolean;
  otCalculationMethod?: string;
  otMessage?: string;
  isOtAssigned?: boolean;
  pfEmployee: number;
  esiEmployee: number;
  professionalTax: number;
  incomeTax: number;
  pfEmployer: number;
  esiEmployer: number;
  totalDeductions: number;
  grossSalary: number;
  netSalary: number;
  netPayableRounding?: NetPayableRoundingMode;
  ctcMonthly: number;
  splitAmount?: number;
  remainingAmount?: number;
  absentDaysBreakdown?: number;
  unpaidLeaveDaysBreakdown?: number;
  latePenaltyDaysBreakdown?: number;
  absentDates?: string[];
  unpaidLeaveDates?: string[];
  penaltyDetails?: string[];
  dailyGrossRate?: number;
  lopDeduction?: number;
  fixedBasicSalary?: number;
  fixedHra?: number;
  fixedConveyance?: number;
  fixedMedical?: number;
  fixedDa?: number;
  fixedLta?: number;
  fixedSpecialAllowance?: number;
  fixedBonus?: number;
  fixedGrossSalary?: number;
  displayTotalDeductions?: number;
  hasComponentsDivision?: boolean;
}

interface Incentive {
  pr_incentive_id: number;
  pr_employee_id: number;
  pr_incentive_month: string;
  pr_incentive_amount: number;
  pr_incentive_type: string | null;
  pr_reason: string | null;
  pr_status: string;
}

interface Deduction {
  pr_deduction_id: number;
  pr_employee_id: number;
  pr_deduction_month: string;
  pr_deduction_amount: number;
  pr_deduction_type: string | null;
  pr_reason: string | null;
  pr_status: string;
}

interface PaidLeaveDetail {
  date: string;
  leaveTypeName: string;
  leaveTypeCode: string;
  source: "LEAVE_REQUEST" | "LEAVE_ALLOCATION";
  category?: string;
  isPaid: boolean;
}

interface AttendanceSummary {
  totalDays: number;
  fullPresentDays?: number;
  presentDays: number;
  presentDaysUnrounded?: number;
  shiftHours?: number;
  absentDays: number;
  halfDays: number;
  weekOffDays?: number;
  leaveDays: number;
  paidLeaveDays: number;
  totalWorkHours: number;
  totalOvertimeHours: number;
  otEligibleHours?: number;
  paidLeaveDetails?: PaidLeaveDetail[];
  leaveApplications?: {
    from_date: string;
    to_date: string;
    total_days: number;
    status: string;
    reason: string;
    leave_type_name: string;
  }[];
}

const formatPresentDaysDisplay = (
  days: number | string | null | undefined,
  shiftHours: number = 12,
  displayDays?: number | string | null
) => {
  if (days === null || days === undefined || days === "") return "0 days";
  const numDays = typeof days === "string" ? parseFloat(days) : days;
  if (isNaN(numDays) || numDays === 0) return "0 days";

  const val = displayDays !== undefined && displayDays !== null
    ? (typeof displayDays === "number" ? displayDays : parseFloat(String(displayDays)))
    : numDays;

  const formatted = Number.isInteger(val)
    ? val.toString()
    : (val * 10 % 1 === 0 ? val.toFixed(1) : val.toFixed(2));

  return `${formatted} ${val === 1 ? 'day' : 'days'}`;
};

const formatDateRanges = (dates: string[]): string => {
  if (!dates || dates.length === 0) return "";

  // Parse and sort dates
  const parsed = dates
    .map((d) => {
      const isHalf = d.includes("(Half)");
      const dateStr = d.replace("(Half)", "").trim(); // e.g., "2026-03-01"
      const [y, m, day] = dateStr.split("-");
      const dateObj = new Date(parseInt(y), parseInt(m) - 1, parseInt(day));
      return { dateStr, date: dateObj, isHalf, original: d };
    })
    .sort((a, b) => a.date.getTime() - b.date.getTime());

  const groups: string[] = [];
  let start = parsed[0];
  let prev = parsed[0];

  const formatDisplay = (dStr: string) => {
    const [y, m, day] = dStr.split("-");
    const dateObj = new Date(parseInt(y), parseInt(m) - 1, parseInt(day));
    return dateObj.toLocaleDateString("en-GB", {
      day: "2-digit",
      month: "short",
    });
  };

  const pushGroup = () => {
    if (start.date.getTime() === prev.date.getTime()) {
      groups.push(
        formatDisplay(start.dateStr) + (start.isHalf ? " (Half)" : ""),
      );
    } else {
      groups.push(
        `${formatDisplay(start.dateStr)} to ${formatDisplay(prev.dateStr)}` +
        (start.isHalf ? " (Half)" : ""),
      );
    }
  };

  for (let i = 1; i < parsed.length; i++) {
    const curr = parsed[i];

    // Difference in days (using UTC to securely handle day boundaries)
    const utc1 = Date.UTC(
      prev.date.getFullYear(),
      prev.date.getMonth(),
      prev.date.getDate(),
    );
    const utc2 = Date.UTC(
      curr.date.getFullYear(),
      curr.date.getMonth(),
      curr.date.getDate(),
    );
    const diffDays = Math.round((utc2 - utc1) / (1000 * 60 * 60 * 24));

    if (diffDays === 1 && curr.isHalf === prev.isHalf) {
      // Contiguous
      prev = curr;
    } else {
      // Break group
      pushGroup();
      start = curr;
      prev = curr;
    }
  }

  // Push the final group
  pushGroup();

  return groups.join(", ");
};

export default function PayrollCalculatePage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { showConfirm, showAlert } = useModal();
  const { hasPermission } = usePermissions();

  const initialEmpId = searchParams?.get('employeeId') || '';
  const initialYear = searchParams?.get('year') ? parseInt(searchParams.get('year')!, 10) : new Date().getFullYear();
  const initialMonth = searchParams?.get('month') ? parseInt(searchParams.get('month')!, 10) : new Date().getMonth() + 1;

  const [loading, setLoading] = useState(false);
  const [calculating, setCalculating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [employees, setEmployees] = useState<CalculationEmployee[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [selectedCompany, setSelectedCompany] = useState(() => getActiveCompanyId());
  const [selectedDepartment, setSelectedDepartment] = useState("");
  const [subdepartments, setSubdepartments] = useState<any[]>([]);
  const [selectedSubdepartment, setSelectedSubdepartment] = useState("");
  const [designations, setDesignations] = useState<any[]>([]);
  const [selectedDesignation, setSelectedDesignation] = useState("");
  const [selectedEmployeeIds, setSelectedEmployeeIds] = useState<string[]>(initialEmpId ? [initialEmpId] : []);
  const [selectedYear, setSelectedYear] = useState(!isNaN(initialYear) ? initialYear : new Date().getFullYear());
  const [selectedMonth, setSelectedMonth] = useState(!isNaN(initialMonth) ? initialMonth : new Date().getMonth() + 1);
  const {
    includeOT,
    includeAdvanceGiven,
    includeAdvanceDeduction,
    setIncludeOT,
    setIncludeAdvanceGiven,
    setIncludeAdvanceDeduction,
  } = usePayrollCalcToggles(selectedCompany, "monthly");
  const [payrollData, setPayrollData] = useState<PayrollData | null>(null);
  const [accumulatedUnpaidOt, setAccumulatedUnpaidOt] = useState<number>(0);
  const [otPayoutChoice, setOtPayoutChoice] = useState<'full' | 'partial' | 'skip'>('full');
  const [partialOtInput, setPartialOtInput] = useState<string>('');
  const [otPayoutMode, setOtPayoutMode] = useState<'auto_include' | 'ask_before_salary' | 'standalone_only'>('ask_before_salary');
  const [showOtPromptModal, setShowOtPromptModal] = useState(false);
  const [otPromptHandledMonth, setOtPromptHandledMonth] = useState<string>('');
  const otReturnSkipMonthRef = useRef<string | null>(null);
  const [prepStatus, setPrepStatus] = useState<PreparationStatusState | null>(null);
  const isSalaryPrepDateToday = Boolean(
    prepStatus && !prepStatus.loading && prepStatus.isScheduleEnabled && prepStatus.isDueToday
  );

  useEffect(() => {
    if (!selectedCompany) return;
    const monthKey = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
    const hasFromParam = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('from') === 'ot-payout';
    if (hasFromParam && otReturnSkipMonthRef.current === null) {
      otReturnSkipMonthRef.current = monthKey;
    }
    const skipPopupForReturn = hasFromParam && otReturnSkipMonthRef.current === monthKey;
    let cancelled = false;
    authenticatedFetch(`/api/payroll/ot-payout/settings?companyId=${selectedCompany}`)
      .then(r => r.json())
      .then(d => {
        if (cancelled || !d?.success || !d.mode) return;
        setOtPayoutMode(d.mode);
        if (d.mode === 'auto_include') {
          setIncludeOT(true);
          setShowOtPromptModal(false);
        } else if (d.mode === 'standalone_only') {
          setIncludeOT(false);
          setOtPayoutChoice('skip');
          const savedChoice = typeof window !== 'undefined'
            ? sessionStorage.getItem(`otPromptHandled_${selectedCompany}_monthly_${monthKey}`)
            : null;
          if (!savedChoice && otPromptHandledMonth !== monthKey && !skipPopupForReturn) {
            setShowOtPromptModal(isSalaryPrepDateToday);
          } else if (savedChoice || skipPopupForReturn) {
            setOtPromptHandledMonth(monthKey);
            setShowOtPromptModal(false);
          }
        } else if (d.mode === 'ask_before_salary') {
          const savedChoice = typeof window !== 'undefined'
            ? sessionStorage.getItem(`otPromptHandled_${selectedCompany}_monthly_${monthKey}`)
            : null;
          if (savedChoice === 'yes') {
            setIncludeOT(true);
            setOtPromptHandledMonth(monthKey);
            setShowOtPromptModal(false);
          } else if (savedChoice === 'no') {
            setIncludeOT(false);
            setOtPayoutChoice('skip');
            setOtPromptHandledMonth(monthKey);
            setShowOtPromptModal(false);
          } else if (otPromptHandledMonth !== monthKey && !skipPopupForReturn) {
            setShowOtPromptModal(isSalaryPrepDateToday);
          } else if (skipPopupForReturn) {
            setOtPromptHandledMonth(monthKey);
            setShowOtPromptModal(false);
          }
        }
      })
      .catch(() => { });
    return () => { cancelled = true; };
  }, [selectedCompany, selectedYear, selectedMonth, otPromptHandledMonth, setIncludeOT, isSalaryPrepDateToday]);

  useEffect(() => {
    const empId = payrollData?.employeeId || (selectedEmployeeIds.length === 1 ? Number(selectedEmployeeIds[0]) : 0);
    if (!empId || !selectedCompany) {
      setAccumulatedUnpaidOt(0);
      return;
    }
    const monthStr = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
    let cancelled = false;
    (async () => {
      try {
        const res = await authenticatedFetch(
          `/api/payroll/ot-payout?companyId=${selectedCompany}&employeeId=${empId}&month=${monthStr}`
        );
        const data = await res.json();
        if (!cancelled && data.success) {
          setAccumulatedUnpaidOt(Number(data.unpaidBalance || 0));
          if (data.salaryDecision === 'skip') {
            setOtPayoutChoice('skip');
          } else if (data.salaryDecision === 'partial') {
            setOtPayoutChoice('partial');
            setPartialOtInput(String(data.salaryDecisionAmount ?? 0));
          } else if (data.salaryDecision === 'full') {
            setOtPayoutChoice('full');
          }
        }
      } catch {
        // ignore
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [payrollData?.employeeId, selectedEmployeeIds, selectedCompany, selectedYear, selectedMonth]);
  const isPeriodLocked = Boolean(prepStatus?.isPrepared);
  const lockedEmployeeIdSet = useMemo(() => {
    const set = new Set<number>();
    for (const row of prepStatus?.snapshotRows || []) {
      if (row.isLocked) set.add(Number(row.employeeId));
    }
    return set;
  }, [prepStatus]);

  const monthlyYm = `${selectedYear}-${String(selectedMonth).padStart(2, "0")}`;
  const monthlyLastDay = new Date(Date.UTC(selectedYear, selectedMonth, 0)).getUTCDate();
  const monthlyPeriodStart = `${monthlyYm}-01`;
  const monthlyPeriodEnd = `${monthlyYm}-${String(monthlyLastDay).padStart(2, "0")}`;

  useEffect(() => {
    if (!isPeriodLocked) return;
    if (selectedEmployeeIds.length === 1) {
      const empId = Number(selectedEmployeeIds[0]);
      const match = (prepStatus?.snapshotRows || []).find((r) => Number(r.employeeId) === empId);
      setPayrollData((match?.payroll as unknown as PayrollData) || null);
    } else {
      setPayrollData(null);
    }
  }, [isPeriodLocked, prepStatus, selectedEmployeeIds]);
  const [attendanceSummary, setAttendanceSummary] =
    useState<AttendanceSummary | null>(null);
  const [employeeSearch, setEmployeeSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [totalEmployees, setTotalEmployees] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [selectingAll, setSelectingAll] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{ completed: number; total: number } | null>(null);
  const employeeCacheRef = useRef<Map<string, CalculationEmployee>>(new Map());
  const empFetchSeqRef = useRef(0);
  const prevCompanyRef = useRef(selectedCompany);
  const loadedTypesCompanyRef = useRef("");
  const [employeeCacheVersion, setEmployeeCacheVersion] = useState(0);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [incentives, setIncentives] = useState<Incentive[]>([]);
  const [showIncentiveForm, setShowIncentiveForm] = useState(false);
  const [incentiveAmount, setIncentiveAmount] = useState("");
  const [incentiveType, setIncentiveType] = useState("");
  const [incentiveReason, setIncentiveReason] = useState("");
  const [addingIncentive, setAddingIncentive] = useState(false);
  const [incentiveTypes, setIncentiveTypes] = useState<
    Array<{
      pr_incentive_type_id: number;
      pr_incentive_type_name: string;
      pr_incentive_type_code: string;
    }>
  >([]);
  const [showIncentiveTypeForm, setShowIncentiveTypeForm] = useState(false);
  const [newIncentiveTypeCode, setNewIncentiveTypeCode] = useState("");
  const [newIncentiveTypeName, setNewIncentiveTypeName] = useState("");
  const [newIncentiveTypeDesc, setNewIncentiveTypeDesc] = useState("");
  const [addingIncentiveType, setAddingIncentiveType] = useState(false);

  // Custom Deductions State
  const [deductions, setDeductions] = useState<Deduction[]>([]);
  const [showDeductionForm, setShowDeductionForm] = useState(false);
  const [deductionAmount, setDeductionAmount] = useState("");
  const [deductionType, setDeductionType] = useState("");
  const [deductionReason, setDeductionReason] = useState("");
  const [addingDeduction, setAddingDeduction] = useState(false);
  const [deductionTypes, setDeductionTypes] = useState<
    Array<{
      pr_deduction_type_id: number;
      pr_deduction_type_name: string;
      pr_deduction_type_code: string;
    }>
  >([]);
  const [showDeductionTypeForm, setShowDeductionTypeForm] = useState(false);
  const [newDeductionTypeCode, setNewDeductionTypeCode] = useState("");
  const [newDeductionTypeName, setNewDeductionTypeName] = useState("");
  const [newDeductionTypeDesc, setNewDeductionTypeDesc] = useState("");
  const [addingDeductionType, setAddingDeductionType] = useState(false);

  // Message popup state
  const [message, setMessage] = useState("");
  const [messageType, setMessageType] = useState<"success" | "error" | "info">(
    "info",
  );
  const [showPopup, setShowPopup] = useState(false);

  // Overtime Adjustment State
  const [customOtHoursInput, setCustomOtHoursInput] = useState<string>("");
  const [otApproved, setOtApproved] = useState<boolean>(false);

  const [isOtApplicable, setIsOtApplicable] = useState<boolean>(true);

  // Single Person View & Modal States
  const [showEmployeeSelector, setShowEmployeeSelector] = useState<boolean>(false);
  const [showOtModal, setShowOtModal] = useState<boolean>(false);
  const [showIncentiveModal, setShowIncentiveModal] = useState<boolean>(false);
  const [showDeductionModal, setShowDeductionModal] = useState<boolean>(false);
  const [showLeavesModal, setShowLeavesModal] = useState<boolean>(false);

  const pageTopRef = useRef<HTMLDivElement>(null);

  const scrollToTop = () => {
    if (typeof window !== "undefined") {
      const mainEl = document.getElementById("main-content");
      if (mainEl) {
        mainEl.scrollTo({ top: 0, behavior: "smooth" });
        mainEl.scrollTop = 0;
      }
      window.scrollTo({ top: 0, behavior: "smooth" });
      if (pageTopRef.current) {
        pageTopRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }
  };


  const handleApproveOT = async () => {
    if (!payrollData) return;
    if (payrollData.isOtAssigned === false || payrollData.otMessage === 'OT is not given for this employee' || !isOtApplicable) {
      await showAlert("OT is not given for this employee", "info", "OT Notice");
      return;
    }
    const newHours = parseFloat(customOtHoursInput);
    if (isNaN(newHours) || newHours < 0) {
      showMessage("Please enter a valid OT hours number", "warning");
      return;
    }
    const rate = payrollData.otRatePerHour || 0;
    const newOtAmount = Math.round(newHours * rate * 100) / 100;
    const oldOtAmount = payrollData.otAmount || 0;
    const diff = newOtAmount - oldOtAmount;

    const newGross = Math.round((payrollData.grossSalary + diff) * 100) / 100;
    const rawNewNet = Math.round((newGross - payrollData.totalDeductions) * 100) / 100;
    const newNet = applyNetPayableRounding(rawNewNet, payrollData.netPayableRounding);

    setPayrollData((prev) => {
      if (!prev) return null;
      return {
        ...prev,
        otEligibleHours: newHours,
        otHours: newHours,
        otAmount: newOtAmount,
        grossSalary: newGross,
        netSalary: newNet,
        isOtApproved: true,
      };
    });
    setOtApproved(true);
    setShowOtModal(false);
    showMessage(
      `Overtime Approved! New OT Amount ₹${newOtAmount.toFixed(2)} applied to salary.`,
      "success"
    );
  };

  const showMessage = (
    msg: string,
    type: "success" | "error" | "info" | "warning" = "info",
  ) => {
    showAlert(msg, type);
  };

  const selectedIdSet = useMemo(() => new Set(selectedEmployeeIds), [selectedEmployeeIds]);

  useEffect(() => {
    const delay = employeeSearch.trim() === "" ? 0 : 250;
    const timer = setTimeout(() => {
      setDebouncedSearch(employeeSearch.trim());
      setCurrentPage(1);
    }, delay);
    return () => clearTimeout(timer);
  }, [employeeSearch]);

  useEffect(() => {
    fetchCompanies();
    fetchDesignations();

    const handleCompanySwitched = (e: any) => {
      const newId = e.detail?.id || e.detail?.pr_company_id;
      if (newId) {
        setSelectedCompany(String(newId));
        setSelectedEmployeeIds([]);
        setPayrollData(null);
        setAttendanceSummary(null);
      }
    };

    window.addEventListener('company-switched', handleCompanySwitched as EventListener);
    window.addEventListener('auth-change', fetchCompanies);

    return () => {
      window.removeEventListener('company-switched', handleCompanySwitched as EventListener);
      window.removeEventListener('auth-change', fetchCompanies);
    };
  }, []);

  useEffect(() => {
    if (selectedCompany) {
      fetchDepartments();
    }
    if (prevCompanyRef.current !== selectedCompany) {
      prevCompanyRef.current = selectedCompany;
      loadedTypesCompanyRef.current = "";
      setSelectedDepartment("");
      setSelectedSubdepartment("");
      setCurrentPage(1);
    }
  }, [selectedCompany]);

  // Lazy-load incentive & deduction types only when preview or modals open
  useEffect(() => {
    if (!selectedCompany) return;
    if ((payrollData || showIncentiveModal || showDeductionModal || showIncentiveForm || showDeductionForm) && loadedTypesCompanyRef.current !== selectedCompany) {
      loadedTypesCompanyRef.current = selectedCompany;
      fetchIncentiveTypes();
      fetchDeductionTypes();
    }
  }, [selectedCompany, payrollData, showIncentiveModal, showDeductionModal, showIncentiveForm, showDeductionForm]);

  useEffect(() => {
    fetchEmployees();
  }, [selectedCompany, selectedDepartment, selectedSubdepartment, selectedDesignation, debouncedSearch, currentPage]);

  // Hydrate deep-linked employee details even if not on page 1
  useEffect(() => {
    if (!selectedCompany || !initialEmpId || employeeCacheRef.current.has(String(initialEmpId))) return;
    authenticatedFetch(`/api/salary?companyId=${encodeURIComponent(selectedCompany)}&lookupEmployeeId=${encodeURIComponent(initialEmpId)}&lite=true&limit=1`)
      .then((r) => r.json())
      .then((data) => {
        if (data?.success && Array.isArray(data.data) && data.data.length > 0) {
          employeeCacheRef.current.set(String(data.data[0].id), data.data[0]);
          setEmployeeCacheVersion((v) => v + 1);
        }
      })
      .catch(() => { });
  }, [selectedCompany, initialEmpId]);

  useEffect(() => {
    if (selectedDepartment && selectedDepartment !== "UNASSIGNED") {
      fetchWithCache(
        `/api/department-subcategory?department_id=${selectedDepartment}`,
      )
        .then((data) => {
          if (data?.success) {
            setSubdepartments(data.data || []);
          } else {
            setSubdepartments([]);
          }
        })
        .catch((error) => {
          console.error("Failed to fetch sub-departments:", error);
          setSubdepartments([]);
        });
    } else {
      setSubdepartments([]);
    }
    setSelectedSubdepartment("");
  }, [selectedDepartment]);

  useEffect(() => {
    if (selectedEmployeeIds.length === 1 && selectedYear && selectedMonth) {
      fetchAttendanceSummary(selectedEmployeeIds[0]);
    }
  }, [selectedEmployeeIds, selectedYear, selectedMonth]);

  useEffect(() => {
    if (selectedEmployeeIds.length === 1 && selectedYear) {
      const targetId = String(selectedEmployeeIds[0]);
      const emp =
        employees.find(e => String(e.id || e.pr_employee_id) === targetId) ||
        employeeCacheRef.current.get(targetId);
      if (emp && emp.pr_ot_applicable === 'YES') {
        setIsOtApplicable(true);
      } else if (emp && emp.pr_ot_applicable && emp.pr_ot_applicable !== 'YES') {
        setIsOtApplicable(false);
      } else {
        setIsOtApplicable(true);
      }
    } else {
      setIsOtApplicable(true);
    }
  }, [selectedEmployeeIds, selectedYear, employees, employeeCacheVersion]);

  const fetchCompanies = async () => {
    try {
      const result = await fetchWithCache("/api/company?lite=true");
      if (result?.success) {
        const fetchedCompanies = result.data || [];
        setCompanies(fetchedCompanies);
        if (fetchedCompanies.length > 0) {
          const resolved = resolveActiveCompany(fetchedCompanies);
          const hasCurrent = selectedCompany && fetchedCompanies.some((c: any) => String(c.pr_company_id) === String(selectedCompany));
          if (!hasCurrent && resolved) {
            setSelectedCompany(String(resolved.pr_company_id));
          }
        }
      }
    } catch (error) {
      console.error("Failed to fetch companies:", error);
    }
  };

  const fetchIncentiveTypes = async () => {
    try {
      const companyId = selectedCompany || undefined;
      const url = companyId
        ? `/api/incentive-type?companyId=${companyId}`
        : "/api/incentive-type";
      const response = await authenticatedFetch(url);
      const result = await response.json();
      if (result.success) {
        setIncentiveTypes(result.data || []);
      }
    } catch (error) {
      console.error("Failed to fetch incentive types:", error);
    }
  };

  const fetchDeductionTypes = async () => {
    try {
      const companyId = selectedCompany || undefined;
      const url = companyId
        ? `/api/deduction-type?companyId=${companyId}`
        : "/api/deduction-type";
      const response = await authenticatedFetch(url);
      const result = await response.json();
      if (result.success) {
        setDeductionTypes(result.data || []);
      }
    } catch (error) {
      console.error("Failed to fetch deduction types:", error);
    }
  };

  const fetchDepartments = async () => {
    try {
      const companyId = selectedCompany || undefined;
      const url = companyId
        ? `/api/department?companyId=${companyId}`
        : "/api/department";
      const result = await fetchWithCache(url);
      if (result?.success) {
        setDepartments(result.data || []);
      }
    } catch (error) {
      console.error("Failed to fetch departments:", error);
    }
  };

  const fetchDesignations = async () => {
    try {
      const result = await fetchWithCache("/api/designation");
      if (result?.success) {
        setDesignations(result.data || []);
      }
    } catch (error) {
      console.error("Failed to fetch designations:", error);
    }
  };

  const buildSalaryQueryParams = (extra?: Record<string, string | number>) => {
    const params = new URLSearchParams();
    if (selectedCompany) params.set("companyId", selectedCompany);
    params.set("salaryType", "Monthly");
    params.set("requireRate", "true");
    params.set("lite", "true");
    if (selectedDepartment) params.set("departmentId", selectedDepartment);
    if (selectedSubdepartment) params.set("subcategoryId", selectedSubdepartment);
    if (selectedDesignation) params.set("designationId", selectedDesignation);
    if (debouncedSearch) params.set("search", debouncedSearch);
    if (extra) {
      Object.entries(extra).forEach(([k, v]) => params.set(k, String(v)));
    }
    return params.toString();
  };

  const fetchEmployees = async () => {
    if (!selectedCompany) return;
    const seq = ++empFetchSeqRef.current;
    try {
      setLoading(true);
      const qs = buildSalaryQueryParams({ page: currentPage, limit: PAGE_SIZE });
      const response = await authenticatedFetch(
        `/api/salary?${qs}`,
        { cache: 'no-store' }
      );
      const result = await response.json();
      if (seq !== empFetchSeqRef.current) return;
      if (result.success) {
        const rows: CalculationEmployee[] = result.data || [];
        rows.forEach((emp) => employeeCacheRef.current.set(String(emp.id), emp));
        setEmployees(rows);
        setTotalEmployees(Number(result.total ?? rows.length));
        setTotalPages(Math.max(1, Number(result.totalPages ?? 1)));
        setEmployeeCacheVersion((v) => v + 1);
      }
    } catch (error) {
      console.error("Failed to fetch employees:", error);
      showMessage("Failed to load employees", "error");
    } finally {
      if (seq === empFetchSeqRef.current) {
        setLoading(false);
      }
    }
  };

  const fetchAttendanceSummary = async (employeeId: string) => {
    try {
      const response = await authenticatedFetch(
        `/api/payroll/attendance?employeeId=${employeeId}&year=${selectedYear}&month=${selectedMonth}&t=${Date.now()}`,
        { cache: 'no-store' }
      );
      const result = await response.json();
      if (result.success) {
        setAttendanceSummary(result.data);
      }
    } catch (error) {
      console.error("Failed to fetch attendance:", error);
    }
  };

  // Helper function to safely convert to number
  const toNumber = (value: any): number => {
    if (typeof value === "number") return value;
    if (typeof value === "string") {
      const num = parseFloat(value);
      return isNaN(num) ? 0 : num;
    }
    return 0;
  };

  // Helper function to format currency
  const formatCurrency = (value: any): string => {
    return `₹${toNumber(value).toFixed(2)}`;
  };

  const handleInitiateCalculate = () => {
    if (selectedEmployeeIds.length === 0) {
      showMessage("Please select an employee", "warning");
      return;
    }

    const periodCheck = validateMonthlyPeriod(selectedYear, selectedMonth);
    if (!periodCheck.valid) {
      showMessage(periodCheck.message || "Invalid year or month", "warning");
      return;
    }

    handleCalculate();
  };

  const handleCalculate = async (overrideIncludeOT?: boolean) => {
    if (isPeriodLocked) return;
    if (selectedEmployeeIds.length === 0) {
      showMessage("Please select an employee", "warning");
      return;
    }

    const periodCheck = validateMonthlyPeriod(selectedYear, selectedMonth);
    if (!periodCheck.valid) {
      showMessage(periodCheck.message || "Invalid year or month", "warning");
      return;
    }

    const employeeId = selectedEmployeeIds[0];
    const effectiveIncludeOT = typeof overrideIncludeOT === 'boolean' ? overrideIncludeOT : includeOT;
    if (typeof overrideIncludeOT === 'boolean') {
      setIncludeOT(overrideIncludeOT);
    }

    try {
      setCalculating(true);
      const response = await authenticatedFetch("/api/payroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          employeeId,
          year: selectedYear,
          month: selectedMonth,
          save: false,
          includeOT: effectiveIncludeOT,
          includeAdvanceGiven,
          includeAdvanceDeduction,
        }),
      });

      const result = await response.json();
      if (result.success) {
        const data = result.data;
        const sysOtHours = effectiveIncludeOT
          ? (data.otSystemHours ? toNumber(data.otSystemHours) : (data.otEligibleHours ? toNumber(data.otEligibleHours) : 0))
          : 0;
        const sysOtAmount = effectiveIncludeOT
          ? (data.otSystemAmount ? toNumber(data.otSystemAmount) : toNumber(data.otAmount || 0))
          : 0;
        const activeOtHours = effectiveIncludeOT
          ? (data.otEligibleHours ? toNumber(data.otEligibleHours) : (data.otHours ? toNumber(data.otHours) : sysOtHours))
          : 0;
        const activeOtAmount = effectiveIncludeOT ? toNumber(data.otAmount || 0) : 0;
        const isApproved = effectiveIncludeOT && (activeOtHours !== sysOtHours || activeOtAmount !== sysOtAmount);

        const processedData: PayrollData = {
          ...data,
          hasComponentsDivision: data.hasComponentsDivision !== undefined ? data.hasComponentsDivision : (toNumber(data.hra || 0) > 0 || toNumber(data.da || 0) > 0 || toNumber(data.specialAllowance || 0) > 0),
          isOtAssigned: data.isOtAssigned !== undefined ? data.isOtAssigned : (toNumber(data.otRatePerHour || 0) > 0 || toNumber(data.otAmount || 0) > 0),
          basicSalary: toNumber(data.basicSalary),
          hra: toNumber(data.hra),
          conveyance: toNumber(data.conveyance || 0),
          medical: toNumber(data.medical || 0),
          da: toNumber(data.da),
          lta: toNumber(data.lta),
          specialAllowance: toNumber(data.specialAllowance),
          bonus: toNumber(data.bonus),
          appliedRates: Array.isArray(data.appliedRates) ? data.appliedRates : [],
          hasSplitRates: Boolean(data.hasSplitRates || (Array.isArray(data.appliedRates) && data.appliedRates.length > 1)),
          otAmount: activeOtAmount,
          otSystemAmount: sysOtAmount,
          otSystemHours: sysOtHours,
          incentiveAmount: toNumber(data.incentiveAmount || 0),
          advanceDeductionAmount: toNumber(data.advanceDeductionAmount || 0),
          advancePaymentAmount: toNumber(data.advancePaymentAmount || 0),
          messDeductionAmount: toNumber(data.messDeductionAmount || 0),
          otRatePerHour: (effectiveIncludeOT && data.otRatePerHour)
            ? toNumber(data.otRatePerHour)
            : undefined,
          otHours: activeOtHours,
          otEligibleHours: activeOtHours,
          isOtApproved: isApproved,
          otCalculationMethod: effectiveIncludeOT ? (data.otCalculationMethod || undefined) : undefined,
          pfEmployee: toNumber(data.pfEmployee),
          esiEmployee: toNumber(data.esiEmployee),
          professionalTax: toNumber(data.professionalTax),
          incomeTax: toNumber(data.incomeTax),
          pfEmployer: toNumber(data.pfEmployer),
          esiEmployer: toNumber(data.esiEmployer),
          totalDeductions: toNumber(data.totalDeductions),
          grossSalary: toNumber(data.grossSalary),
          netSalary: toNumber(data.netSalary),
          ctcMonthly: toNumber(data.ctcMonthly),
          splitAmount: toNumber(data.splitAmount || 0),
          absentDaysBreakdown: data.absentDaysBreakdown
            ? toNumber(data.absentDaysBreakdown)
            : undefined,
          unpaidLeaveDaysBreakdown: data.unpaidLeaveDaysBreakdown
            ? toNumber(data.unpaidLeaveDaysBreakdown)
            : undefined,
          latePenaltyDaysBreakdown: data.latePenaltyDaysBreakdown
            ? toNumber(data.latePenaltyDaysBreakdown)
            : undefined,
          absentDates: data.absentDates,
          unpaidLeaveDates: data.unpaidLeaveDates,
          penaltyDetails: data.penaltyDetails,
        };
        setPayrollData(processedData);
        setShowEmployeeSelector(false);
        setCustomOtHoursInput(activeOtHours.toString());
        setOtApproved(isApproved);
        // Fetch incentives and deductions in parallel for this employee and month
        await Promise.all([fetchIncentives(), fetchDeductions()]);
        showMessage("Payroll calculated successfully", "success");
        setTimeout(() => {
          const el = document.getElementById("calculation-results");
          if (el) {
            el.scrollIntoView({ behavior: "smooth" });
          }
        }, 100);
      } else {
        showMessage(result.message || "Failed to calculate payroll", "error");
      }
    } catch (error: any) {
      console.error("Error calculating payroll:", error);
      showMessage("Error calculating payroll: " + error.message, "error");
    } finally {
      setCalculating(false);
    }
  };

  const handleSave = async () => {
    if (isPeriodLocked) return;
    if (!payrollData || selectedEmployeeIds.length !== 1) {
      showMessage("Please calculate payroll first", "warning");
      return;
    }

    const employeeId = selectedEmployeeIds[0];
    const effectiveIncludeOT = includeOT && otPayoutChoice !== 'skip';
    const rawOtAmt = payrollData.otAmount || 0;
    const effectiveApprovedOt = !effectiveIncludeOT
      ? 0
      : otPayoutChoice === 'partial'
        ? Math.max(0, Number(partialOtInput || 0))
        : rawOtAmt;

    try {
      setSaving(true);
      const response = await authenticatedFetch("/api/payroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          employeeId,
          year: selectedYear,
          month: selectedMonth,
          save: true,
          createdBy: "SYSTEM",
          includeOT: effectiveIncludeOT,
          includeAdvanceGiven,
          includeAdvanceDeduction,
          approvedOtAmount: effectiveApprovedOt,
          approvedOtHours: effectiveApprovedOt > 0 ? (payrollData.otEligibleHours || payrollData.otHours) : 0,
        }),
      });

      const result = await response.json();



      // Check if it's a duplicate payroll error
      if (response.status === 409 || result.error === "DUPLICATE_PAYROLL") {
        showMessage(
          result.message ||
          "Payroll already exists for this employee and month",
          "error",
        );
        return;
      }
      if (result.success) {
        // Refresh payroll data with proper number conversion
        const data = result.data;
        const processedData: PayrollData = {
          ...data,
          hasComponentsDivision: data.hasComponentsDivision !== undefined ? data.hasComponentsDivision : (toNumber(data.hra || 0) > 0 || toNumber(data.da || 0) > 0 || toNumber(data.specialAllowance || 0) > 0),
          isOtAssigned: data.isOtAssigned !== undefined ? data.isOtAssigned : (toNumber(data.otRatePerHour || 0) > 0 || toNumber(data.otAmount || 0) > 0),
          basicSalary: toNumber(data.basicSalary),
          hra: toNumber(data.hra),
          conveyance: toNumber(data.conveyance || 0),
          medical: toNumber(data.medical || 0),
          da: toNumber(data.da),
          lta: toNumber(data.lta),
          specialAllowance: toNumber(data.specialAllowance),
          bonus: toNumber(data.bonus),
          appliedRates: Array.isArray(data.appliedRates) ? data.appliedRates : [],
          hasSplitRates: Boolean(data.hasSplitRates || (Array.isArray(data.appliedRates) && data.appliedRates.length > 1)),
          otAmount: includeOT ? toNumber(data.otAmount) : 0,
          incentiveAmount: toNumber(data.incentiveAmount || 0),
          advanceDeductionAmount: toNumber(data.advanceDeductionAmount || 0),
          advancePaymentAmount: toNumber(data.advancePaymentAmount || 0),
          messDeductionAmount: toNumber(data.messDeductionAmount || 0),
          otRatePerHour: (includeOT && data.otRatePerHour)
            ? toNumber(data.otRatePerHour)
            : undefined,
          otHours: includeOT && data.otHours ? toNumber(data.otHours) : undefined,
          otCalculationMethod: includeOT ? (data.otCalculationMethod || undefined) : undefined,
          pfEmployee: toNumber(data.pfEmployee),
          esiEmployee: toNumber(data.esiEmployee),
          professionalTax: toNumber(data.professionalTax),
          incomeTax: toNumber(data.incomeTax),
          pfEmployer: toNumber(data.pfEmployer),
          esiEmployer: toNumber(data.esiEmployer),
          totalDeductions: toNumber(data.totalDeductions),
          grossSalary: toNumber(data.grossSalary),
          netSalary: toNumber(data.netSalary),
          ctcMonthly: toNumber(data.ctcMonthly),
          splitAmount: toNumber(data.splitAmount || 0),
          absentDaysBreakdown: data.absentDaysBreakdown
            ? toNumber(data.absentDaysBreakdown)
            : undefined,
          unpaidLeaveDaysBreakdown: data.unpaidLeaveDaysBreakdown
            ? toNumber(data.unpaidLeaveDaysBreakdown)
            : undefined,
          latePenaltyDaysBreakdown: data.latePenaltyDaysBreakdown
            ? toNumber(data.latePenaltyDaysBreakdown)
            : undefined,
          absentDates: data.absentDates,
          unpaidLeaveDates: data.unpaidLeaveDates,
          penaltyDetails: data.penaltyDetails,
        };
        setPayrollData(processedData);
        // Fetch incentives and deductions in parallel after saving
        await Promise.all([fetchIncentives(), fetchDeductions()]);
        // Refresh accumulated unpaid OT balance after saving payout
        if (selectedCompany) {
          const mStr = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
          authenticatedFetch(`/api/payroll/ot-payout?companyId=${selectedCompany}&employeeId=${employeeId}&month=${mStr}`)
            .then(r => r.json())
            .then(d => {
              if (d?.success) setAccumulatedUnpaidOt(Number(d.unpaidBalance || 0));
            })
            .catch(() => { });
        }

        const slipUrl = `/consolidated_salary_slip?month=${selectedMonth}&year=${selectedYear}&type=MONTHLY`;
        const prepOutcome = await maybePromptPrepareAndLockAfterSave({
          prepStatus,
          companyId: selectedCompany,
          salaryType: "Monthly",
          periodStart: monthlyPeriodStart,
          periodEnd: monthlyPeriodEnd,
          calcToggles: { includeOT, includeAdvanceGiven, includeAdvanceDeduction },
          showConfirm,
          showAlert,
        });
        if (prepOutcome.prompted) {
          router.push(slipUrl);
        } else {
          showMessage("Payroll saved successfully. Redirecting to consolidated slips...", "success");
          setTimeout(() => {
            router.push(slipUrl);
          }, 800);
        }
      } else {
        showMessage(result.message || "Failed to save payroll", "error");
      }
    } catch (error: any) {
      console.error("Error saving payroll:", error);
      showMessage("Error saving payroll: " + error.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const fetchIncentives = async () => {
    if (selectedEmployeeIds.length !== 1 || !payrollData) return;

    const employeeId = selectedEmployeeIds[0];

    try {
      const payrollMonth = `${selectedYear}-${String(selectedMonth).padStart(2, "0")}`;
      const response = await authenticatedFetch(
        `/api/incentive?employeeId=${employeeId}&payrollMonth=${payrollMonth}`,
      );
      const result = await response.json();

      if (result.success) {
        setIncentives(result.data || []);
      }
    } catch (error: any) {
      console.error("Error fetching incentives:", error);
    }
  };

  const fetchDeductions = async () => {
    if (selectedEmployeeIds.length !== 1 || !payrollData) return;

    const employeeId = selectedEmployeeIds[0];

    try {
      const payrollMonth = `${selectedYear}-${String(selectedMonth).padStart(2, "0")}`;
      const response = await authenticatedFetch(
        `/api/deduction?employeeId=${employeeId}&payrollMonth=${payrollMonth}`,
      );
      const result = await response.json();

      if (result.success) {
        setDeductions(result.data || []);
      }
    } catch (error: any) {
      console.error("Error fetching deductions:", error);
    }
  };

  // Add incentive type
  const handleAddIncentiveType = async () => {
    if (!newIncentiveTypeCode || !newIncentiveTypeName) {
      showMessage("Please enter incentive type code and name", "warning");
      return;
    }

    try {
      setAddingIncentiveType(true);
      const response = await authenticatedFetch("/api/incentive-type", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyId: selectedCompany || null,
          incentiveTypeCode: newIncentiveTypeCode
            .toUpperCase()
            .replace(/\s+/g, "_"),
          incentiveTypeName: newIncentiveTypeName,
          description: newIncentiveTypeDesc || null,
        }),
      });

      const result = await response.json();
      if (result.success) {
        showMessage("Incentive type created successfully", "success");
        setNewIncentiveTypeCode("");
        setNewIncentiveTypeName("");
        setNewIncentiveTypeDesc("");
        setShowIncentiveTypeForm(false);
        await fetchIncentiveTypes();
      } else {
        showMessage(
          result.message || "Failed to create incentive type",
          "error",
        );
      }
    } catch (error: any) {
      showMessage("Error creating incentive type: " + error.message, "error");
    } finally {
      setAddingIncentiveType(false);
    }
  };

  // Add incentive
  const handleAddIncentive = async () => {
    if (
      selectedEmployeeIds.length !== 1 ||
      !payrollData ||
      !incentiveAmount ||
      parseFloat(incentiveAmount) <= 0
    ) {
      showMessage("Please enter a valid incentive amount", "warning");
      return;
    }

    const employeeId = selectedEmployeeIds[0];

    try {
      setAddingIncentive(true);
      const payrollMonth = `${selectedYear}-${String(selectedMonth).padStart(2, "0")}`;
      // Ensure proper decimal precision - round to 2 decimal places
      const amount = Math.round(parseFloat(incentiveAmount) * 100) / 100;

      const response = await authenticatedFetch("/api/incentive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          employeeId,
          payrollMonth,
          incentiveAmount: amount,
          incentiveType: incentiveType || null,
          reason: incentiveReason || null,
        }),
      });

      const result = await response.json();
      if (result.success) {
        showMessage("Incentive added successfully", "success");
        setIncentiveAmount("");
        setIncentiveType("");
        setIncentiveReason("");
        setShowIncentiveForm(false);
        // Recalculate payroll to include new incentive
        await handleCalculate();
      } else {
        showMessage(result.message || "Failed to add incentive", "error");
      }
    } catch (error: any) {
      showMessage("Error adding incentive: " + error.message, "error");
    } finally {
      setAddingIncentive(false);
    }
  };

  // Delete incentive
  const handleDeleteIncentive = async (incentiveId: number) => {
    if (!(await showConfirm("Are you sure you want to delete this incentive?")))
      return;

    try {
      const response = await authenticatedFetch(
        `/api/incentive?incentiveId=${incentiveId}`,
        {
          method: "DELETE",
        },
      );

      const result = await response.json();
      if (result.success) {
        showMessage("Incentive deleted successfully", "success");
        // Recalculate payroll after deleting incentive
        await handleCalculate();
      } else {
        showMessage(result.message || "Failed to delete incentive", "error");
      }
    } catch (error: any) {
      showMessage("Error deleting incentive: " + error.message, "error");
    }
  };

  // Add deduction type
  const handleAddDeductionType = async () => {
    if (!newDeductionTypeCode || !newDeductionTypeName) {
      showMessage("Please enter deduction type code and name", "warning");
      return;
    }

    try {
      setAddingDeductionType(true);
      const response = await authenticatedFetch("/api/deduction-type", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyId: selectedCompany || null,
          deductionTypeCode: newDeductionTypeCode
            .toUpperCase()
            .replace(/\s+/g, "_"),
          deductionTypeName: newDeductionTypeName,
          description: newDeductionTypeDesc || null,
        }),
      });

      const result = await response.json();
      if (result.success) {
        showMessage("Deduction type created successfully", "success");
        setNewDeductionTypeCode("");
        setNewDeductionTypeName("");
        setNewDeductionTypeDesc("");
        setShowDeductionTypeForm(false);
        await fetchDeductionTypes();
      } else {
        showMessage(
          result.message || "Failed to create deduction type",
          "error",
        );
      }
    } catch (error: any) {
      showMessage("Error creating deduction type: " + error.message, "error");
    } finally {
      setAddingDeductionType(false);
    }
  };

  // Add deduction
  const handleAddDeduction = async () => {
    if (
      selectedEmployeeIds.length !== 1 ||
      !payrollData ||
      !deductionAmount ||
      parseFloat(deductionAmount) <= 0
    ) {
      showMessage("Please enter a valid deduction amount", "warning");
      return;
    }

    const employeeId = selectedEmployeeIds[0];

    try {
      setAddingDeduction(true);
      const payrollMonth = `${selectedYear}-${String(selectedMonth).padStart(2, "0")}`;
      // Ensure proper decimal precision - round to 2 decimal places
      const amount = Math.round(parseFloat(deductionAmount) * 100) / 100;

      const response = await authenticatedFetch("/api/deduction", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          employeeId,
          payrollMonth,
          deductionAmount: amount,
          deductionType: deductionType || null,
          reason: deductionReason || null,
        }),
      });

      const result = await response.json();
      if (result.success) {
        showMessage("Deduction added successfully", "success");
        setDeductionAmount("");
        setDeductionType("");
        setDeductionReason("");
        setShowDeductionForm(false);
        // Recalculate payroll to include new deduction
        await handleCalculate();
      } else {
        showMessage(result.message || "Failed to add deduction", "error");
      }
    } catch (error: any) {
      showMessage("Error adding deduction: " + error.message, "error");
    } finally {
      setAddingDeduction(false);
    }
  };

  // Delete deduction
  const handleDeleteDeduction = async (deductionId: number) => {
    if (!(await showConfirm("Are you sure you want to delete this deduction?")))
      return;

    try {
      const response = await authenticatedFetch(
        `/api/deduction?deductionId=${deductionId}`,
        {
          method: "DELETE",
        },
      );

      const result = await response.json();
      if (result.success) {
        showMessage("Deduction deleted successfully", "success");
        // Recalculate payroll after deleting deduction
        await handleCalculate();
      } else {
        showMessage(result.message || "Failed to delete deduction", "error");
      }
    } catch (error: any) {
      showMessage("Error deleting deduction: " + error.message, "error");
    }
  };

  const filteredEmployees = employees;

  const allFilteredSelected =
    totalEmployees > 0 &&
    filteredEmployees.length > 0 &&
    selectedEmployeeIds.length >= totalEmployees &&
    filteredEmployees.every((e) => selectedIdSet.has((e.pr_employee_id ?? e.id).toString()));

  const handleEmployeeClick = (employee: CalculationEmployee) => {
    const empId = (employee.pr_employee_id ?? employee.id).toString();
    employeeCacheRef.current.set(empId, employee);
    setSelectedEmployeeIds((prev) => {
      if (prev.includes(empId)) {
        return prev.filter((id) => id !== empId);
      } else {
        return [...prev, empId];
      }
    });

    setShowSuggestions(false);
    // Clear previous calculations when selection changes
    setPayrollData(null);
    setAttendanceSummary(null);
  };

  const toggleAllEmployees = async () => {
    if (allFilteredSelected) {
      setSelectedEmployeeIds([]);
      setPayrollData(null);
      setAttendanceSummary(null);
      return;
    }
    if (totalEmployees <= filteredEmployees.length && currentPage === 1) {
      setSelectedEmployeeIds(filteredEmployees.map((emp) => (emp.pr_employee_id ?? emp.id).toString()));
      setPayrollData(null);
      setAttendanceSummary(null);
      return;
    }
    try {
      setSelectingAll(true);
      const qs = buildSalaryQueryParams({ idsOnly: "true" });
      const res = await authenticatedFetch(`/api/salary?${qs}`);
      const data = await res.json();
      if (data?.success && Array.isArray(data.data)) {
        setSelectedEmployeeIds(data.data.map((id: any) => String(id)));
      }
    } catch (error) {
      console.error("Failed to select all employees:", error);
    } finally {
      setSelectingAll(false);
      setPayrollData(null);
      setAttendanceSummary(null);
    }
  };

  const handleBulkCalculate = async () => {
    if (selectedEmployeeIds.length === 0) {
      showMessage("Please select at least one employee", "warning");
      return;
    }

    const periodCheck = validateMonthlyPeriod(selectedYear, selectedMonth);
    if (!periodCheck.valid) {
      showMessage(periodCheck.message || "Invalid year or month", "warning");
      return;
    }

    if (
      !(await showConfirm(
        `Are you sure you want to bulk calculate and save payroll for ${selectedEmployeeIds.length} employees?`,
      ))
    ) {
      return;
    }

    setCalculating(true);
    setBulkProgress({ completed: 0, total: selectedEmployeeIds.length });
    try {
      let processed = 0;
      let failed = 0;
      const allErrors: any[] = [];
      let completedCount = 0;

      for (let i = 0; i < selectedEmployeeIds.length; i += BULK_BATCH_SIZE) {
        const batchIds = selectedEmployeeIds.slice(i, i + BULK_BATCH_SIZE);
        const response = await authenticatedFetch("/api/payroll/bulk", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            employeeIds: batchIds,
            year: selectedYear,
            month: selectedMonth,
            save: true,
            includeOT,
            includeAdvanceGiven,
            includeAdvanceDeduction,
            includeData: false,
          }),
        });

        const result = await response.json();
        if (result.success) {
          processed += result.data?.processed ?? 0;
          failed += result.data?.failed ?? 0;
          if (Array.isArray(result.data?.errors)) {
            allErrors.push(...result.data.errors);
          }
        } else {
          failed += batchIds.length;
          allErrors.push({ employeeId: batchIds[0], error: result.message || "Batch failed" });
        }
        completedCount += batchIds.length;
        setBulkProgress({ completed: Math.min(completedCount, selectedEmployeeIds.length), total: selectedEmployeeIds.length });
      }

      if (processed > 0 || failed === 0) {
        const slipUrl = `/consolidated_salary_slip?month=${selectedMonth}&year=${selectedYear}&type=MONTHLY`;
        setSelectedEmployeeIds([]);
        const prepOutcome = await maybePromptPrepareAndLockAfterSave({
          prepStatus,
          companyId: selectedCompany,
          salaryType: "Monthly",
          periodStart: monthlyPeriodStart,
          periodEnd: monthlyPeriodEnd,
          calcToggles: { includeOT, includeAdvanceGiven, includeAdvanceDeduction },
          showConfirm,
          showAlert,
        });
        if (prepOutcome.prompted) {
          router.push(slipUrl);
        } else if (failed === 0) {
          showMessage(
            `Successfully calculated and saved payroll for ${processed} employees. Redirecting to consolidated slips...`,
            "success",
          );
          setTimeout(() => {
            router.push(slipUrl);
          }, 800);
        } else {
          const errPreview = allErrors.length
            ? `: ${allErrors.map((e: any) => `ID ${e.employeeId} (${e.error})`).slice(0, 3).join(", ")}${allErrors.length > 3 ? "..." : ""}`
            : "";
          showMessage(
            `Bulk calculate finished. Success: ${processed}, Failed: ${failed}${errPreview}. Redirecting to consolidated slips...`,
            "info",
          );
          setTimeout(() => {
            router.push(slipUrl);
          }, 1000);
        }
      } else {
        showMessage(allErrors[0]?.error || "Failed to process bulk calculation", "error");
      }
    } catch (err: any) {
      showMessage(err.message || "Failed to process bulk calculation", "error");
    } finally {
      setCalculating(false);
      setBulkProgress(null);
      setPayrollData(null);
      setAttendanceSummary(null);
    }
  };

  if (!hasPermission("CALCULATE_PAYROLL", "view")) {
    return (
      <div className="p-8 text-center text-red-500 font-bold">
        Access Denied
      </div>
    );
  }

  const getCompanyName = (companyId: number | string) => {
    const company = companies.find(
      (c) => String(c.pr_company_id) === String(companyId),
    );
    return company ? company.pr_company_name : "Unknown";
  };

  const selectedEmployee =
    selectedEmployeeIds.length === 1
      ? (employees.find((e) => e.id.toString() === selectedEmployeeIds[0]) ||
        employeeCacheRef.current.get(selectedEmployeeIds[0]) ||
        null)
      : null;
  void employeeCacheVersion;
  const employeeCompany = companies.find(
    (c) =>
      selectedEmployee &&
      String(c.pr_company_id) === String(selectedEmployee.pr_company_id),
  );

  // Calculate the actual number of days in the selected month
  const getDaysInMonth = (year: number, month: number): number => {
    return new Date(year, month, 0).getDate();
  };
  const daysInSelectedMonth = getDaysInMonth(selectedYear, selectedMonth);

  const currentYear = new Date().getFullYear();

  // Month options
  const monthOptions = [
    { value: 1, label: "January" },
    { value: 2, label: "February" },
    { value: 3, label: "March" },
    { value: 4, label: "April" },
    { value: 5, label: "May" },
    { value: 6, label: "June" },
    { value: 7, label: "July" },
    { value: 8, label: "August" },
    { value: 9, label: "September" },
    { value: 10, label: "October" },
    { value: 11, label: "November" },
    { value: 12, label: "December" },
  ];

  return (
    <div ref={pageTopRef} className="p-3 sm:p-4.5 bg-gray-50 min-h-screen">
      <div className="w-full max-w-[1600px] mx-auto">
        {/* Header & Single-Employee Calculation Toolbar */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 mb-3.5">
          <div className="flex flex-col sm:flex-row sm:items-center gap-4">
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-gray-800">
                Monthly Payroll Calculation
              </h1>
            </div>
          </div>

          {payrollData && selectedEmployee && selectedEmployeeIds.length === 1 && (
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                onClick={handleInitiateCalculate}
                disabled={calculating || isPeriodLocked}
                className="px-4 py-2 text-sm bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold rounded-lg shadow-xs transition-colors flex items-center gap-2"
              >
                {calculating ? "Calculating..." : "Recalculate"}
              </button>

              {hasPermission("CALCULATE_PAYROLL", "create") && (
                <button
                  onClick={handleSave}
                  disabled={saving || isPeriodLocked}
                  className="px-5 py-2 text-sm bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white font-extrabold rounded-lg shadow-xs transition-colors flex items-center gap-2"
                >
                  {saving ? "Saving..." : "Save Payroll"}
                </button>
              )}
            </div>
          )}
        </div>

        <SalaryPreparationBanner
          companyId={selectedCompany}
          salaryType="Monthly"
          periodStart={monthlyPeriodStart}
          periodEnd={monthlyPeriodEnd}
          periodLabel={monthlyYm}
          onStatusChange={setPrepStatus}
          onSelectScheduledPeriod={(start) => {
            const [yStr, mStr] = start.split("-");
            const y = parseInt(yStr, 10);
            const m = parseInt(mStr, 10);
            if (!isNaN(y) && !isNaN(m)) {
              setSelectedYear(y);
              setSelectedMonth(m);
            }
          }}
        />

        {showPopup && message && (
          <div className="fixed top-24 right-6 z-[9999] animate-slide-in">
            <div
              className={`min-w-[400px] max-w-md rounded-lg shadow-2xl border-2 ${messageType === "error"
                ? "bg-white border-red-500"
                : messageType === "success"
                  ? "bg-white border-green-500"
                  : "bg-white border-blue-500"
                }`}
            >
              <div className="p-4">
                <div className="flex items-start">
                  <div className="flex-shrink-0">
                    {messageType === "error" ? (
                      <svg
                        className="w-6 h-6 text-red-500"
                        fill="currentColor"
                        viewBox="0 0 20 20"
                      >
                        <path
                          fillRule="evenodd"
                          d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z"
                          clipRule="evenodd"
                        />
                      </svg>
                    ) : messageType === "success" ? (
                      <svg
                        className="w-6 h-6 text-green-500"
                        fill="currentColor"
                        viewBox="0 0 20 20"
                      >
                        <path
                          fillRule="evenodd"
                          d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z"
                          clipRule="evenodd"
                        />
                      </svg>
                    ) : (
                      <svg
                        className="w-6 h-6 text-blue-500"
                        fill="currentColor"
                        viewBox="0 0 20 20"
                      >
                        <path
                          fillRule="evenodd"
                          d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z"
                          clipRule="evenodd"
                        />
                      </svg>
                    )}
                  </div>
                  <div className="ml-3 flex-1">
                    <p
                      className={`text-sm font-semibold ${messageType === "error"
                        ? "text-red-800"
                        : messageType === "success"
                          ? "text-green-800"
                          : "text-blue-800"
                        }`}
                    >
                      {messageType === "error"
                        ? "Error"
                        : messageType === "success"
                          ? "Success"
                          : "Information"}
                    </p>
                    <p className="text-sm text-gray-700 mt-1">{message}</p>
                  </div>
                  <button
                    onClick={() => setShowPopup(false)}
                    className="ml-3 flex-shrink-0 text-gray-400 hover:text-gray-600"
                  >
                    <svg
                      className="w-5 h-5"
                      fill="currentColor"
                      viewBox="0 0 20 20"
                    >
                      <path
                        fillRule="evenodd"
                        d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z"
                        clipRule="evenodd"
                      />
                    </svg>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Selection Panel (Select Period & Select Employee) */}
        <div className="flex flex-col xl:flex-row gap-6 items-start w-full mb-6">
          {/* Left Column - Select Period & Calculate */}
          <div className="w-full xl:w-1/3 flex flex-col gap-6">
            {/* Selection Form */}
            <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6 mb-6">
              <h2 className="text-lg font-semibold text-gray-800 mb-4">
                Select Period & Calculate
              </h2>

              <div className="flex flex-col gap-4">
                {/* Selected Employee Display */}
                {selectedEmployeeIds.length > 0 && (
                  <div className="md:col-span-2 p-3 bg-blue-50 border border-blue-200 rounded-lg flex items-center justify-between">
                    <div className="flex-1">
                      <div className="text-sm text-gray-600 mb-1">
                        {selectedEmployeeIds.length === 1
                          ? "Selected Employee"
                          : "Selected Employees"}
                      </div>
                      <div className="font-semibold text-gray-900">
                        {selectedEmployeeIds.length === 1 &&
                          selectedEmployee ? (
                          <>
                            {selectedEmployee.pr_employee_id} -{" "}
                            {formatEmployeeName(selectedEmployee.pr_first_name, selectedEmployee.pr_middle_name, selectedEmployee.pr_last_name)}
                          </>
                        ) : (
                          <span>
                            {selectedEmployeeIds.length} Employees Selected
                          </span>
                        )}
                      </div>
                    </div>
                    <button
                      onClick={() => {
                        setSelectedEmployeeIds([]);
                        setEmployeeSearch("");
                        setPayrollData(null);
                        setAttendanceSummary(null);
                      }}
                      className="ml-4 p-2 text-gray-500 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                      title="Remove selection"
                    >
                      <svg
                        className="w-5 h-5"
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={2}
                          d="M6 18L18 6M6 6l12 12"
                        />
                      </svg>
                    </button>
                  </div>
                )}

                {/* Month & Year Selection */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Month & Year <span className="text-red-500">*</span>
                  </label>
                  <MonthYearPicker
                    year={selectedYear}
                    month={selectedMonth}
                    onChange={(nextYear, nextMonth) => {
                      setSelectedYear(nextYear);
                      setSelectedMonth(nextMonth);
                      setPayrollData(null);
                    }}
                  />
                </div>
              </div>

              <div className={`mt-6 p-4 bg-gray-50 rounded-lg border border-gray-200 ${isPeriodLocked ? "opacity-60" : ""}`}>
                <label className={`flex items-center gap-3 group ${isPeriodLocked ? "cursor-not-allowed" : "cursor-pointer"}`}>
                  <div className="relative">
                    <input
                      type="checkbox"
                      checked={includeOT}
                      disabled={isPeriodLocked}
                      onChange={(e) => {
                        if (isPeriodLocked) return;
                        setIncludeOT(e.target.checked);
                        // Clear results when toggle changes to force recalculate
                        setPayrollData(null);
                      }}
                      className="sr-only peer"
                    />
                    <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-blue-300 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-600"></div>
                  </div>
                  <span className="text-sm font-medium text-gray-700 group-hover:text-blue-600 transition-colors">
                    Include Overtime (OT) in Calculation
                  </span>
                </label>
                <p className="text-xs text-gray-500 mt-2 ml-14">
                  {includeOT
                    ? "Overtime amount will be calculated and added to the gross salary."
                    : "Overtime will be excluded. The OT amount will show as ₹0.00 in the results."}
                </p>
              </div>



              <div className={`mt-3 p-4 bg-gray-50 rounded-lg border border-gray-200 ${isPeriodLocked ? "opacity-60" : ""}`}>
                <label className={`flex items-center gap-3 group ${isPeriodLocked ? "cursor-not-allowed" : "cursor-pointer"}`}>
                  <div className="relative">
                    <input
                      type="checkbox"
                      checked={includeAdvanceGiven}
                      disabled={isPeriodLocked}
                      onChange={(e) => {
                        if (isPeriodLocked) return;
                        setIncludeAdvanceGiven(e.target.checked);
                        // Clear results when toggle changes to force recalculate
                        setPayrollData(null);
                      }}
                      className="sr-only peer"
                    />
                    <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-green-300 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-green-600"></div>
                  </div>
                  <span className="text-sm font-medium text-gray-700 group-hover:text-green-600 transition-colors">
                    Include Advance Given (Added to Gross)
                  </span>
                </label>
                <p className="text-xs text-gray-500 mt-2 ml-14">
                  {includeAdvanceGiven
                    ? "Advance given during this month will be added to the gross salary."
                    : "Advance given will be excluded from the gross salary calculation."}
                </p>
              </div>

              <div className={`mt-3 p-4 bg-gray-50 rounded-lg border border-gray-200 ${isPeriodLocked ? "opacity-60" : ""}`}>
                <label className={`flex items-center gap-3 group ${isPeriodLocked ? "cursor-not-allowed" : "cursor-pointer"}`}>
                  <div className="relative">
                    <input
                      type="checkbox"
                      checked={includeAdvanceDeduction}
                      disabled={isPeriodLocked}
                      onChange={(e) => {
                        if (isPeriodLocked) return;
                        setIncludeAdvanceDeduction(e.target.checked);
                        // Clear results when toggle changes to force recalculate
                        setPayrollData(null);
                      }}
                      className="sr-only peer"
                    />
                    <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-red-300 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-red-600"></div>
                  </div>
                  <span className="text-sm font-medium text-gray-700 group-hover:text-red-600 transition-colors">
                    Include Advance Deduction (Deducted from Net)
                  </span>
                </label>
                <p className="text-xs text-gray-500 mt-2 ml-14">
                  {includeAdvanceDeduction
                    ? "Advance deductions recorded during this month will be subtracted from net salary."
                    : "Advance deductions will be excluded from the salary calculation."}
                </p>
              </div>

              <div className="mt-4 flex gap-3">
                {!hasPermission("CALCULATE_PAYROLL", "create") ? (
                  <span className="px-3 py-1 bg-gray-100 text-gray-600 rounded-lg text-sm font-medium border border-gray-200">
                    READ ONLY
                  </span>
                ) : selectedEmployeeIds.length === 1 ? (
                  <>
                    <button
                      onClick={handleInitiateCalculate}
                      disabled={calculating || saving || isPeriodLocked}
                      className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed font-medium"
                    >
                      {calculating ? "Calculating..." : "Calculate Preview"}
                    </button>
                    <button
                      onClick={handleBulkCalculate}
                      disabled={calculating || saving || isPeriodLocked}
                      className="px-6 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:bg-gray-400 disabled:cursor-not-allowed font-medium shadow-sm"
                    >
                      {calculating ? "Processing..." : "Calculate & Save"}
                    </button>
                  </>
                ) : (
                  <button
                    onClick={handleBulkCalculate}
                    disabled={selectedEmployeeIds.length === 0 || calculating || isPeriodLocked}
                    className="px-6 py-2 flex items-center gap-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed font-medium shadow-md"
                  >
                    <svg
                      className="w-5 h-5"
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                      />
                    </svg>
                    {calculating
                      ? (bulkProgress
                        ? `Processing (${bulkProgress.completed}/${bulkProgress.total})...`
                        : "Processing Bulk Calculation...")
                      : `Bulk Calculate & Save (${selectedEmployeeIds.length})`}
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Right Column - Employee Selection & List */}
          <div className="w-full xl:w-2/3 flex flex-col gap-6">
            <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-lg font-semibold text-gray-800">
                  Select Employee
                </h2>
                <span className="text-xs text-gray-500 font-medium">
                  {totalEmployees > filteredEmployees.length
                    ? `Showing ${(currentPage - 1) * PAGE_SIZE + 1}-${Math.min(currentPage * PAGE_SIZE, totalEmployees)} of ${totalEmployees} employee(s)`
                    : `Showing ${totalEmployees} employee(s)`}
                </span>
              </div>

              <div className="mb-4">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="flex-1">
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Department Filter
                    </label>
                    <select
                      value={selectedDepartment}
                      onChange={(e) => {
                        setSelectedDepartment(e.target.value);
                        setCurrentPage(1);
                        setSelectedEmployeeIds([]); // Clear selection when filter changes
                        setPayrollData(null);
                        setAttendanceSummary(null);
                      }}
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      <option value="">All Departments</option>
                      <option value="UNASSIGNED">No Department (Unassigned)</option>
                      {departments.map((dept) => (
                        <option
                          key={dept.pr_department_id}
                          value={dept.pr_department_id}
                        >
                          {dept.pr_department_name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex-1">
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Sub Department Filter
                    </label>
                    <select
                      value={selectedSubdepartment}
                      onChange={(e) => {
                        setSelectedSubdepartment(e.target.value);
                        setCurrentPage(1);
                        setSelectedEmployeeIds([]); // Clear selection when filter changes
                        setPayrollData(null);
                        setAttendanceSummary(null);
                      }}
                      disabled={!selectedDepartment || selectedDepartment === "UNASSIGNED"}
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-50"
                    >
                      <option value="">All Sub Departments</option>
                      {subdepartments.map((sub) => (
                        <option
                          key={sub.pr_subcategory_id}
                          value={sub.pr_subcategory_id}
                        >
                          {sub.pr_subcategory_name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex-1">
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Designation Filter
                    </label>
                    <select
                      value={selectedDesignation}
                      onChange={(e) => {
                        setSelectedDesignation(e.target.value);
                        setCurrentPage(1);
                        setSelectedEmployeeIds([]); // Clear selection when filter changes
                        setPayrollData(null);
                        setAttendanceSummary(null);
                      }}
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      <option value="">All Designations</option>
                      {designations.map((desig) => (
                        <option
                          key={desig.pr_designation_id}
                          value={desig.pr_designation_id}
                        >
                          {desig.pr_designation_name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* Employee List */}

              {/* Search Bar */}
              <div className="mb-4">
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Search Employee
                </label>
                <input
                  type="text"
                  placeholder="Search employee by ID, name, department, sub-department, or designation..."
                  value={employeeSearch}
                  onChange={(e) => {
                    setEmployeeSearch(e.target.value);
                    setShowSuggestions(true);
                  }}
                  onFocus={() => setShowSuggestions(true)}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              {/* Employee List Table */}
              {loading ? (
                <div className="text-center py-8 text-gray-500">
                  Loading employees...
                </div>
              ) : filteredEmployees.length === 0 ? (
                <div className="text-center py-8 text-gray-500">
                  {selectedCompany
                    ? "No employees found for selected company"
                    : "No employees found"}
                </div>
              ) : (
                <div className="border border-gray-200 rounded-lg overflow-hidden">
                  <div className="overflow-x-auto max-h-[500px] overflow-y-auto">
                    <table className="w-full">
                      <thead className="bg-gray-50 sticky top-0 z-10">
                        <tr>
                          <th className="px-4 py-3 text-left w-12 border-b border-gray-200 border-r">
                            <input
                              type="checkbox"
                              className="w-4 h-4 text-blue-600 rounded border-gray-300 focus:ring-blue-500 disabled:opacity-50"
                              onChange={toggleAllEmployees}
                              disabled={selectingAll}
                              checked={allFilteredSelected}
                              title={selectingAll ? "Selecting all matching employees..." : "Select all matching employees across pages"}
                            />
                          </th>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider border-b border-gray-200 border-r">
                            Employee ID
                          </th>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider border-b border-gray-200 border-r">
                            Employee Name
                          </th>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider border-b border-gray-200 border-r">
                            Department
                          </th>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider border-b border-gray-200 border-r">
                            Sub Department
                          </th>
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider border-b border-gray-200">
                            Designation
                          </th>
                        </tr>
                      </thead>
                      <tbody className="bg-white divide-y divide-gray-200">
                        {filteredEmployees.map((emp) => {
                          const isSelected = selectedIdSet.has(
                            emp.id.toString(),
                          );
                          const isEmpLocked = lockedEmployeeIdSet.has(Number(emp.id));
                          return (
                            <tr
                              key={emp.id}
                              onClick={() => handleEmployeeClick(emp)}
                              className={`cursor-pointer transition-all ${isSelected
                                ? "bg-blue-50 hover:bg-blue-100"
                                : "hover:bg-gray-50"
                                }`}
                            >
                              <td
                                className="px-4 py-3 whitespace-nowrap border-r border-gray-200"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <input
                                  type="checkbox"
                                  className="w-4 h-4 text-blue-600 rounded border-gray-300 focus:ring-blue-500"
                                  checked={isSelected}
                                  onChange={() => handleEmployeeClick(emp)}
                                />
                              </td>
                              <td className="px-4 py-3 whitespace-nowrap border-r border-gray-200">
                                <div className="font-medium text-gray-900">
                                  {emp.pr_employee_id || emp.id}
                                </div>
                              </td>
                              <td className="px-4 py-3 border-r border-gray-200">
                                <div className="flex items-center gap-2 text-sm font-medium text-gray-900">
                                  <span>
                                    {formatEmployeeName(emp.pr_first_name, emp.pr_middle_name, emp.pr_last_name)}
                                  </span>
                                  {isEmpLocked && (
                                    <span
                                      title="Locked in Salary Preparation"
                                      className="inline-flex items-center gap-1 rounded-full bg-amber-100 border border-amber-300 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-800 shrink-0"
                                    >
                                      Locked
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-4 py-3 border-r border-gray-200">
                                <div className="text-sm text-gray-600">
                                  {emp.pr_department_name || "-"}
                                </div>
                              </td>
                              <td className="px-4 py-3 border-r border-gray-200">
                                <div className="text-sm text-gray-600">
                                  {emp.pr_subcategory_name || "-"}
                                </div>
                              </td>
                              <td className="px-4 py-3">
                                <div className="text-sm text-gray-600">
                                  {emp.pr_designation_name || "-"}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {totalPages > 1 && (
                    <div className="flex items-center justify-between px-4 py-2.5 bg-gray-50 border-t border-gray-200 text-xs text-gray-600">
                      <span>
                        Page {currentPage} of {totalPages} ({totalEmployees} total)
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={currentPage <= 1 || loading}
                          onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                          className="px-2.5 py-1 rounded border border-gray-300 bg-white hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed font-medium"
                        >
                          Prev
                        </button>
                        <button
                          type="button"
                          disabled={currentPage >= totalPages || loading}
                          onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                          className="px-2.5 py-1 rounded border border-gray-300 bg-white hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed font-medium"
                        >
                          Next
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Single Employee 2-Partition Calculation Results */}
        {selectedEmployeeIds.length === 1 && payrollData && attendanceSummary && selectedEmployee ? (
          <div id="calculation-results" className="space-y-3.5 mt-8">
            {/* PARTITION 1: Employee Information || Attendance Summary */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
              {/* Employee Information */}
              <div className="bg-white rounded-xl shadow-xs border border-gray-200 p-4 flex flex-col justify-between">
                <div className="flex items-center justify-between mb-3 pb-2 border-b border-gray-100 gap-2">
                  <h2 className="text-base font-bold text-gray-800 uppercase tracking-wide flex items-center gap-2 shrink-0">
                    <svg className="w-5 h-5 text-purple-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                    </svg>
                    <span>Employee Information</span>
                  </h2>
                  {(employeeCompany?.pr_company_name || (selectedEmployee as any)?.pr_company_name) && (
                    <span
                      className="text-xs sm:text-sm font-semibold text-gray-700 bg-gray-100 px-3 py-0.5 rounded-full border border-gray-200 truncate max-w-[260px]"
                      title={employeeCompany?.pr_company_name || (selectedEmployee as any)?.pr_company_name}
                    >
                      {employeeCompany?.pr_company_name || (selectedEmployee as any)?.pr_company_name}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-[auto_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] gap-3 sm:gap-3.5 items-start">
                  <div className="col-span-1 min-w-0">
                    <p className="text-xs text-gray-500 font-semibold uppercase tracking-wider">Employee ID</p>
                    <p className="text-base font-bold text-gray-900 mt-0.5 break-words">{selectedEmployee.pr_employee_id || selectedEmployee.id}</p>
                  </div>
                  <div className="col-span-1 min-w-0">
                    <p className="text-xs text-gray-500 font-semibold uppercase tracking-wider">Name</p>
                    <p className="text-base font-bold text-gray-900 mt-0.5 break-words" title={formatEmployeeName(selectedEmployee.pr_first_name, selectedEmployee.pr_middle_name, selectedEmployee.pr_last_name)}>
                      {formatEmployeeName(selectedEmployee.pr_first_name, selectedEmployee.pr_middle_name, selectedEmployee.pr_last_name)}
                    </p>
                  </div>
                  <div className="col-span-1 min-w-0">
                    <p className="text-xs text-gray-500 font-semibold uppercase tracking-wider">Department</p>
                    <p className="text-base font-bold text-gray-900 mt-0.5 break-words" title={selectedEmployee.pr_department_name || '-'}>
                      {selectedEmployee.pr_department_name || '-'}
                    </p>
                  </div>
                  <div className="col-span-1 min-w-0">
                    <p className="text-xs text-gray-500 font-semibold uppercase tracking-wider">Sub Department</p>
                    <p className="text-base font-bold text-gray-900 mt-0.5 break-words" title={selectedEmployee.pr_subcategory_name || '-'}>
                      {selectedEmployee.pr_subcategory_name || '-'}
                    </p>
                  </div>
                  <div className="col-span-2 sm:col-span-1 min-w-0">
                    <p className="text-xs text-gray-500 font-semibold uppercase tracking-wider">Designation</p>
                    <p className="text-base font-bold text-gray-900 mt-0.5 break-words" title={selectedEmployee.pr_designation_name || '-'}>
                      {selectedEmployee.pr_designation_name || '-'}
                    </p>
                  </div>
                </div>
              </div>

              {/* Attendance Summary - [Month Year] */}
              <div className="bg-white rounded-xl shadow-xs border border-gray-200 p-4 flex flex-col justify-between">
                <div className="flex items-center justify-between mb-3 pb-2 border-b border-gray-100">
                  <h2 className="text-base font-bold text-gray-800 uppercase tracking-wide flex items-center gap-2">
                    <svg className="w-5 h-5 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                    </svg>
                    Attendance Summary - {monthOptions.find((m) => m.value === selectedMonth)?.label} {selectedYear}
                  </h2>
                  {attendanceSummary.paidLeaveDetails && attendanceSummary.paidLeaveDetails.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowLeavesModal(true)}
                      className="text-xs sm:text-sm text-purple-700 hover:text-purple-900 font-semibold bg-purple-50 hover:bg-purple-100 px-2.5 py-1 rounded-lg border border-purple-200 transition-colors"
                    >
                      Leave Details ({attendanceSummary.paidLeaveDetails.length})
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5 text-center">
                  <div className="bg-gray-50/90 p-2.5 rounded-lg border border-gray-100">
                    <p className="text-xs text-gray-600 font-semibold block uppercase tracking-wider">Total Days</p>
                    <p className="text-xl sm:text-2xl font-black text-gray-800 mt-1 block">{attendanceSummary.totalDays}</p>
                  </div>
                  <div className="bg-green-50/90 p-2.5 rounded-lg border border-green-100">
                    <p className="text-xs text-green-700 font-semibold block uppercase tracking-wider">Present</p>
                    <p className="text-xl sm:text-2xl font-black text-green-600 mt-1 block">
                      {(() => {
                        const currentCompany = companies.find((c) => String(c.pr_company_id) === String(selectedCompany));
                        const companyFullDayHours = currentCompany ? (parseFloat(String((currentCompany as any).pr_full_day_hours)) || 0) : 0;
                        const displayFullPresent = attendanceSummary.fullPresentDays ?? attendanceSummary.presentDays;
                        return formatPresentDaysDisplay(displayFullPresent, attendanceSummary.shiftHours || companyFullDayHours, displayFullPresent);
                      })()}
                    </p>
                  </div>
                  <div className="bg-orange-50/90 p-2.5 rounded-lg border border-orange-100">
                    <p className="text-xs text-orange-700 font-semibold block uppercase tracking-wider">Half Days</p>
                    <p className="text-xl sm:text-2xl font-black text-orange-600 mt-1 block">{attendanceSummary.halfDays}</p>
                  </div>
                  <div className="bg-purple-50/90 p-2.5 rounded-lg border border-purple-100">
                    <p className="text-xs text-purple-700 font-semibold block uppercase tracking-wider">Paid Leaves</p>
                    <p className="text-xl sm:text-2xl font-black text-purple-600 mt-1 block">
                      {typeof attendanceSummary.paidLeaveDays === "number" ? Number(attendanceSummary.paidLeaveDays).toFixed(2) : attendanceSummary.paidLeaveDays}
                    </p>
                  </div>
                  <div className="bg-indigo-50/90 p-2.5 rounded-lg border border-indigo-100">
                    <p className="text-xs text-indigo-700 font-semibold block uppercase tracking-wider">Week Offs</p>
                    <p className="text-xl sm:text-2xl font-black text-indigo-600 mt-1 block">{attendanceSummary.weekOffDays ?? 0}</p>
                  </div>
                  <div className="bg-red-50/90 p-2.5 rounded-lg border border-red-100">
                    <p className="text-xs text-red-700 font-semibold block uppercase tracking-wider">Absent (LOP)</p>
                    <p className="text-xl sm:text-2xl font-black text-red-600 mt-1 block">
                      {typeof attendanceSummary.absentDays === "number" ? Number(attendanceSummary.absentDays).toFixed(2) : attendanceSummary.absentDays}
                    </p>
                  </div>
                  {(() => {
                    const displayOtHours = payrollData?.otEligibleHours ?? payrollData?.otHours ?? attendanceSummary?.otEligibleHours ?? attendanceSummary?.totalOvertimeHours ?? 0;
                    return (
                      <div className={`p-2.5 rounded-lg border text-center flex flex-col justify-between ${(displayOtHours > 0)
                        ? 'bg-blue-50/90 border-blue-100'
                        : 'bg-gray-50/90 border-gray-100'
                        }`}>
                        <p className={`text-xs font-semibold block uppercase tracking-wider ${(displayOtHours > 0)
                          ? 'text-blue-700'
                          : 'text-gray-600'
                          }`}>OT Hours</p>
                        <div className="mt-1 flex flex-col items-center justify-center flex-1">
                          {payrollData?.isOtAssigned === false ? (
                            <span className="text-[11px] sm:text-xs text-gray-500 font-medium text-center">OT Not Assigned to this Employee</span>
                          ) : (
                            <p className={`text-xl sm:text-2xl font-black ${(displayOtHours > 0)
                              ? 'text-blue-600'
                              : 'text-gray-600'
                              }`}>
                              {formatHoursToHM(displayOtHours)}
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </div>
            </div>

            {/* PARTITION 2 & 3: Earnings / Deductions + Net Salary */}
            {(() => {
              const dispBasic = payrollData.fixedBasicSalary ?? payrollData.basicSalary;
              const dispHra = payrollData.fixedHra ?? payrollData.hra;
              const dispConveyance = payrollData.fixedConveyance ?? (payrollData.conveyance || 0);
              const dispMedical = payrollData.fixedMedical ?? (payrollData.medical || 0);
              const dispDa = payrollData.fixedDa ?? payrollData.da;
              const dispLta = payrollData.fixedLta ?? payrollData.lta;
              const dispSpecial = payrollData.fixedSpecialAllowance ?? payrollData.specialAllowance;
              const dispBonus = payrollData.fixedBonus ?? payrollData.bonus;
              const rawOtAmount = Number(payrollData.otAmount || 0);
              const effectiveIncludeOT = includeOT && otPayoutChoice !== 'skip';
              const dispOtAmount = !effectiveIncludeOT
                ? 0
                : otPayoutChoice === 'partial'
                  ? Math.max(0, Number(partialOtInput || 0))
                  : rawOtAmount;
              const dispGross = payrollData.fixedGrossSalary ?? Math.max(0, Math.round((payrollData.grossSalary - rawOtAmount) * 100) / 100);
              const dispLop = payrollData.lopDeduction || 0;
              const dispTotalDed = payrollData.displayTotalDeductions ?? Math.round((payrollData.totalDeductions + dispLop) * 100) / 100;
              const afterDedAmount = Math.max(0, Math.round((dispGross - dispTotalDed) * 100) / 100);

              return (
                <>
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
                    {/* Earnings */}
                    <div className="bg-white rounded-xl shadow-xs border border-gray-200 p-4 flex flex-col justify-between">
                      <div>
                        <div className="flex items-center justify-between mb-3 pb-2 border-b border-gray-100">
                          <h2 className="text-base font-bold text-gray-800 uppercase tracking-wide flex items-center gap-2">
                            <span className="w-2.5 h-2.5 rounded-full bg-green-500"></span>
                            Earnings
                          </h2>
                        </div>

                        <div className="divide-y divide-gray-100 text-sm">
                          <div className="flex justify-between items-center py-1.5">
                            <span className="text-gray-700 font-medium">Basic Salary</span>
                            <span className="text-base font-bold text-gray-900">₹{dispBasic.toFixed(2)}</span>
                          </div>
                          {payrollData.hasComponentsDivision !== false && (dispHra > 0 || dispConveyance > 0 || dispMedical > 0 || dispDa > 0 || dispLta > 0 || dispSpecial > 0 || dispBonus > 0) && (
                            <>
                              {dispHra > 0 && (
                                <div className="flex justify-between items-center py-1.5">
                                  <span className="text-gray-700 font-medium">HRA</span>
                                  <span className="text-base font-bold text-gray-900">₹{dispHra.toFixed(2)}</span>
                                </div>
                              )}
                              {dispConveyance > 0 && (
                                <div className="flex justify-between items-center py-1.5">
                                  <span className="text-gray-700 font-medium">Conveyance / Travel</span>
                                  <span className="text-base font-bold text-gray-900">₹{Number(dispConveyance).toFixed(2)}</span>
                                </div>
                              )}
                              {dispMedical > 0 && (
                                <div className="flex justify-between items-center py-1.5">
                                  <span className="text-gray-700 font-medium">Medical Allowance</span>
                                  <span className="text-base font-bold text-gray-900">₹{Number(dispMedical).toFixed(2)}</span>
                                </div>
                              )}
                              {dispDa > 0 && (
                                <div className="flex justify-between items-center py-1.5">
                                  <span className="text-gray-700 font-medium">DA</span>
                                  <span className="text-base font-bold text-gray-900">₹{dispDa.toFixed(2)}</span>
                                </div>
                              )}
                              {dispLta > 0 && dispLta !== dispMedical && (
                                <div className="flex justify-between items-center py-1.5">
                                  <span className="text-gray-700 font-medium">LTA</span>
                                  <span className="text-base font-bold text-gray-900">₹{dispLta.toFixed(2)}</span>
                                </div>
                              )}
                              {dispSpecial > 0 && (
                                <div className="flex justify-between items-center py-1.5">
                                  <span className="text-gray-700 font-medium">Special Allowance</span>
                                  <span className="text-base font-bold text-gray-900">₹{dispSpecial.toFixed(2)}</span>
                                </div>
                              )}
                              {dispBonus > 0 && (
                                <div className="flex justify-between items-center py-1.5">
                                  <span className="text-gray-700 font-medium">Bonus</span>
                                  <span className="text-base font-bold text-gray-900">₹{dispBonus.toFixed(2)}</span>
                                </div>
                              )}
                            </>
                          )}
                          {payrollData.incentiveAmount > 0 && (
                            <div className="flex justify-between items-center py-1.5">
                              <span className="text-gray-700 font-medium">Incentive</span>
                              <span className="text-base font-bold text-purple-600">₹{payrollData.incentiveAmount.toFixed(2)}</span>
                            </div>
                          )}
                          {payrollData.advancePaymentAmount && payrollData.advancePaymentAmount > 0 ? (
                            <div className="flex justify-between items-center py-1.5">
                              <span className="text-gray-700 font-medium flex items-center">
                                Advance Given
                                <span className="ml-2 text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded font-semibold">Added to Gross</span>
                              </span>
                              <span className="text-base font-bold text-green-600">₹{payrollData.advancePaymentAmount.toFixed(2)}</span>
                            </div>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex justify-between items-center py-2.5 mt-3 border-t-2 border-emerald-200 bg-emerald-50/70 -mx-4 -mb-4 px-4 rounded-b-xl">
                        <span className="text-base font-extrabold text-gray-800">Gross Salary</span>
                        <span className="text-2xl font-black text-emerald-600">₹{dispGross.toFixed(2)}</span>
                      </div>
                    </div>

                    {/* Deductions */}
                    <div className="bg-white rounded-xl shadow-xs border border-gray-200 p-4 flex flex-col justify-between">
                      <div>
                        <div className="flex items-center justify-between mb-3 pb-2 border-b border-gray-100">
                          <h2 className="text-base font-bold text-gray-800 uppercase tracking-wide flex items-center gap-2">
                            <span className="w-2.5 h-2.5 rounded-full bg-red-500"></span>
                            Deductions
                          </h2>
                        </div>

                        <div className="divide-y divide-gray-100 text-sm">
                          {dispLop > 0 && (
                            <div className="flex justify-between items-center py-2 px-2.5 -mx-2.5 mb-1 rounded-lg bg-red-50/70 border border-red-100">
                              <div>
                                <span className="text-red-700 font-bold block">Loss of Pay (LOP)</span>
                                <span className="text-xs text-red-600/80 font-medium">
                                  {Number(payrollData.lopDays || 0).toFixed(2)} days absent / unpaid{payrollData.dailyGrossRate && payrollData.dailyGrossRate > 0 ? ` (@ ₹${payrollData.dailyGrossRate.toFixed(2)}/day)` : ''}
                                </span>
                              </div>
                              <span className="text-base font-extrabold text-red-600">₹{dispLop.toFixed(2)}</span>
                            </div>
                          )}
                          {payrollData.hasComponentsDivision !== false && (
                            <>
                              <div className="flex justify-between items-center py-1.5">
                                <span className="text-gray-700 font-medium">PF (Employee)</span>
                                <span className="text-base font-bold text-gray-900">₹{payrollData.pfEmployee.toFixed(2)}</span>
                              </div>
                              <div className="flex justify-between items-center py-1.5">
                                <span className="text-gray-700 font-medium">ESI (Employee)</span>
                                <span className="text-base font-bold text-gray-900">₹{payrollData.esiEmployee.toFixed(2)}</span>
                              </div>
                              <div className="flex justify-between items-center py-1.5">
                                <span className="text-gray-700 font-medium">Professional Tax</span>
                                <span className="text-base font-bold text-gray-900">₹{payrollData.professionalTax.toFixed(2)}</span>
                              </div>
                              <div className="flex justify-between items-center py-1.5">
                                <span className="text-gray-700 font-medium">Income Tax</span>
                                <span className="text-base font-bold text-gray-900">₹{payrollData.incomeTax.toFixed(2)}</span>
                              </div>
                            </>
                          )}
                          {payrollData.advanceDeductionAmount && payrollData.advanceDeductionAmount > 0 ? (
                            <div className="flex justify-between items-center py-1.5">
                              <span className="text-gray-700 font-medium flex items-center">
                                Advance Deduction
                                <span className="ml-2 text-xs bg-red-100 text-red-700 px-2 py-0.5 rounded font-semibold">Auto</span>
                              </span>
                              <span className="text-base font-bold text-red-600">₹{payrollData.advanceDeductionAmount.toFixed(2)}</span>
                            </div>
                          ) : null}
                          {payrollData.messDeductionAmount && payrollData.messDeductionAmount > 0 ? (
                            <div className="flex justify-between items-center py-1.5">
                              <span className="text-gray-700 font-medium flex items-center">
                                Mess Deduction
                                <span className="ml-2 text-xs bg-orange-100 text-orange-600 px-2 py-0.5 rounded font-semibold">Auto</span>
                              </span>
                              <span className="text-base font-bold text-red-600">₹{payrollData.messDeductionAmount.toFixed(2)}</span>
                            </div>
                          ) : null}
                          {payrollData.customDeductionAmount > 0 && (
                            <div className="flex justify-between items-center py-1.5">
                              <span className="text-gray-700 font-medium">Custom Deductions</span>
                              <span className="text-base font-bold text-red-600">₹{payrollData.customDeductionAmount.toFixed(2)}</span>
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="flex justify-between items-center py-2.5 mt-3 border-t-2 border-red-200 bg-red-50/70 -mx-4 -mb-4 px-4 rounded-b-xl">
                        <span className="text-base font-extrabold text-gray-800">Total Deductions</span>
                        <span className="text-2xl font-black text-red-600">₹{dispTotalDed.toFixed(2)}</span>
                      </div>
                    </div>
                  </div>

                  {/* OVERTIME BAR (Post-Deduction Addition - Excluded from Fixed Gross) */}
                  {payrollData.isOtAssigned === false ? (
                    <div className="bg-white rounded-xl shadow-xs border border-gray-200 px-4 py-3 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <span className="w-2.5 h-2.5 rounded-full bg-gray-400 shrink-0" />
                        <div>
                          <span className="text-sm font-bold text-gray-800 uppercase tracking-wide block">Overtime Amount</span>
                          <span className="text-xs text-gray-500 italic">OT Not Assigned to this Employee (Added after deductions when applicable)</span>
                        </div>
                      </div>
                      <span className="text-xs sm:text-sm text-gray-600 font-semibold bg-gray-100 border border-gray-200 px-3 py-1 rounded-lg shrink-0">
                        Not Assigned
                      </span>
                    </div>
                  ) : (
                    <div className="bg-blue-50/70 rounded-xl shadow-xs border border-blue-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <span className="w-2.5 h-2.5 rounded-full bg-blue-600 shrink-0" />
                        <div>
                          <span className="text-sm font-bold text-gray-900 uppercase tracking-wide flex items-center gap-2 flex-wrap">
                            Overtime Amount
                            <span className="text-xs font-semibold bg-blue-100 text-blue-700 px-2 py-0.5 rounded">Added After LOP / Deductions</span>
                            {otApproved && (
                              <span className="text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded font-semibold">Approved</span>
                            )}
                            {otPayoutChoice === 'partial' && effectiveIncludeOT && (
                              <span className="text-xs bg-purple-100 text-purple-700 px-2 py-0.5 rounded font-semibold">Partial OT Payout</span>
                            )}
                            {otPayoutChoice === 'skip' && (
                              <span className="text-xs bg-amber-100 text-amber-800 px-2 py-0.5 rounded font-semibold">Skipped (Carried Forward)</span>
                            )}
                          </span>
                          <span className="text-xs text-blue-700 font-medium block mt-0.5">
                            {payrollData.otRatePerHour && payrollData.otRatePerHour > 0 && payrollData.otEligibleHours && payrollData.otEligibleHours > 0
                              ? `${formatHoursToHM(payrollData.otEligibleHours)} @ ${payrollData.hasSplitRates && payrollData.appliedRates && payrollData.appliedRates.length > 1 ? `Split Rates ₹${payrollData.appliedRates.join(' / ₹')}` : `₹${payrollData.otRatePerHour.toFixed(2)}/hr`}`
                              : payrollData.otMessage || 'Calculated overtime pay (excluded from fixed Gross Salary)'}
                          </span>
                          {accumulatedUnpaidOt > 0 && (
                            <span className="text-xs font-semibold text-purple-700 bg-purple-100 px-2 py-0.5 rounded inline-block mt-1">
                              Accumulated Unpaid OT: ₹{accumulatedUnpaidOt.toFixed(2)}
                              {dispOtAmount > 0 && ` → Remaining after pay: ₹${Math.max(0, accumulatedUnpaidOt - dispOtAmount).toFixed(2)}`}
                              {' '}(Manage in OT Payout)
                            </span>
                          )}
                        </div>
                      </div>
                      <span className="text-xl sm:text-2xl font-black text-blue-600 shrink-0">+ ₹{dispOtAmount.toFixed(2)}</span>
                    </div>
                  )}

                  {/* PARTITION 3 / LAST: Net Salary (Take Home) */}
                  <div className="bg-gradient-to-r from-blue-50/90 via-indigo-50/50 to-emerald-50/90 rounded-xl shadow-xs border-2 border-blue-200 p-4 sm:p-5">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-center">
                      {/* Left: Net Salary Take Home */}
                      <div className="space-y-1">
                        <div className="text-sm font-bold text-gray-700 uppercase tracking-wider">
                          Net Salary (Take Home)
                        </div>
                        <div className="text-3xl sm:text-4xl font-black text-emerald-600">
                          ₹{(() => {
                            const otAmt = Number(payrollData.otAmount || 0);
                            const effectiveOt = !effectiveIncludeOT
                              ? 0
                              : otPayoutChoice === 'partial'
                                ? Math.max(0, Number(partialOtInput || 0))
                                : otAmt;
                            const baseGross = Number(payrollData.grossSalary || 0) - otAmt;
                            const adjustedNet = otPayoutChoice === 'full' && effectiveIncludeOT
                              ? Number(payrollData.netSalary || 0)
                              : Math.max(0, baseGross - Number(payrollData.totalDeductions || 0) + effectiveOt);
                            return adjustedNet.toFixed(2);
                          })()}
                        </div>
                        <div className="text-xs sm:text-sm text-gray-600 font-medium">
                          Based on {payrollData.presentDays} paid days ({attendanceSummary.presentDays} present{payrollData.presentDays > attendanceSummary.presentDays ? ` + ${(Math.round((payrollData.presentDays - attendanceSummary.presentDays) * 100) / 100)}${(payrollData.presentDays - attendanceSummary.presentDays) > (attendanceSummary.paidLeaveDays || 0) ? ' paid leaves/week-offs' : ' paid leaves'}` : ''}) &mdash; {((payrollData.presentDays / (attendanceSummary.totalDays || daysInSelectedMonth)) * 100).toFixed(1)}% paid
                        </div>
                      </div>

                      {/* Center: Employer Contributions */}
                      <div className="bg-white/90 backdrop-blur rounded-xl border border-blue-100 p-3 text-center sm:text-left shadow-2xs">
                        <div className="text-xs font-bold text-gray-700 uppercase tracking-wider mb-2">
                          Employer Contributions
                        </div>
                        <div className="grid grid-cols-2 gap-3 text-sm">
                          <div>
                            <span className="text-gray-600 block text-xs font-medium">PF (Employer)</span>
                            <span className="text-base font-bold text-gray-900">₹{payrollData.pfEmployer.toFixed(2)}</span>
                          </div>
                          <div>
                            <span className="text-gray-600 block text-xs font-medium">ESI (Employer)</span>
                            <span className="text-base font-bold text-gray-900">₹{payrollData.esiEmployer.toFixed(2)}</span>
                          </div>
                        </div>
                      </div>

                      {/* Right: CTC Monthly */}
                      <div className="text-left md:text-right">
                        <div className="text-sm font-bold text-gray-700 uppercase tracking-wider mb-1">
                          CTC Monthly
                        </div>
                        <div className="text-2xl sm:text-3xl font-black text-gray-900">
                          ₹{payrollData.ctcMonthly.toFixed(2)}
                        </div>
                        <div className="text-xs sm:text-sm text-gray-600 mt-1 font-medium">
                          Per day: ₹{(payrollData.dailyGrossRate && payrollData.dailyGrossRate > 0 ? payrollData.dailyGrossRate : (payrollData.ctcMonthly / daysInSelectedMonth)).toFixed(2)}
                        </div>
                      </div>
                    </div>

                    {/* Split Amount details if available */}
                    {payrollData.splitAmount !== undefined && payrollData.splitAmount > 0 && (
                      <div className="border-t border-blue-200/80 pt-3 mt-3 grid grid-cols-2 gap-4">
                        <div>
                          <span className="text-xs sm:text-sm text-gray-600 font-medium">Split Amount (Cash/Other): </span>
                          <span className="text-base font-bold text-amber-600">₹{payrollData.splitAmount.toFixed(2)}</span>
                        </div>
                        <div className="text-right">
                          <span className="text-xs sm:text-sm text-gray-600 font-medium">Bank Transfer Amount: </span>
                          <span className="text-base font-bold text-blue-600">
                            ₹{(payrollData.netSalary - payrollData.splitAmount).toFixed(2)}
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Calculation Formula & Save Button */}
                    <div className="mt-3.5 pt-3 border-t border-blue-200/80 flex flex-wrap items-center justify-between gap-3">
                      <NetSalaryFormulaStrip
                        grossSalary={dispGross}
                        totalDeductions={dispTotalDed}
                        otAmount={dispOtAmount}
                        netSalary={Math.max(0, dispGross - dispTotalDed + dispOtAmount)}
                      />

                      {hasPermission("CALCULATE_PAYROLL", "create") && (
                        <button
                          type="button"
                          onClick={handleSave}
                          disabled={saving || isPeriodLocked}
                          className="px-5 py-2 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white font-black text-sm rounded-lg shadow transition-colors flex items-center gap-2"
                        >
                          {saving ? "Saving..." : "Save Payroll"}
                        </button>
                      )}
                    </div>
                  </div>
                </>
              );
            })()}
          </div>
        ) : (
          /* Fallback / Multiple Employee View */
          <>
            {attendanceSummary && (
              <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6 mb-6">
                <h2 className="text-lg font-semibold text-gray-800 mb-4">
                  Attendance Summary
                </h2>
                <div className="grid grid-cols-2 lg:grid-cols-7 md:grid-cols-4 gap-4">
                  <div>
                    <div className="text-sm text-gray-600">Total Days</div>
                    <div className="text-xl font-semibold text-gray-800">{attendanceSummary.totalDays}</div>
                  </div>
                  <div>
                    <div className="text-sm text-gray-600">Present Days</div>
                    <div className="text-xl font-semibold text-green-600">
                      {formatPresentDaysDisplay(attendanceSummary.fullPresentDays ?? attendanceSummary.presentDays, attendanceSummary.shiftHours || 0, attendanceSummary.fullPresentDays ?? attendanceSummary.presentDays)}
                    </div>
                  </div>
                  <div>
                    <div className="text-sm text-gray-600">Half Days</div>
                    <div className="text-xl font-semibold text-orange-600">
                      {attendanceSummary.halfDays} halfs = {attendanceSummary.halfDays * 0.5} days
                    </div>
                  </div>
                  <div>
                    <div className="text-sm text-gray-600">Paid Leaves/Holidays</div>
                    <div className="text-xl font-semibold text-purple-600">
                      {typeof attendanceSummary.paidLeaveDays === "number" ? Number(attendanceSummary.paidLeaveDays).toFixed(2) : attendanceSummary.paidLeaveDays}
                    </div>
                  </div>
                  <div>
                    <div className="text-sm text-gray-600">Week Offs</div>
                    <div className="text-xl font-semibold text-indigo-600">
                      {attendanceSummary.weekOffDays ?? 0}
                    </div>
                  </div>
                  <div>
                    <div className="text-sm text-gray-600">Absent Days (LOP)</div>
                    <div className="text-xl font-semibold text-red-600">
                      {typeof attendanceSummary.absentDays === "number" ? Number(attendanceSummary.absentDays).toFixed(2) : attendanceSummary.absentDays}
                    </div>
                  </div>
                  <div>
                    <div className="text-sm text-gray-600">Overtime Hours</div>
                    {((selectedEmployee && (selectedEmployee as any)?.pr_ot_applicable === "NO") || (attendanceSummary as any)?.isOtAssigned === false) ? (
                      <div className="text-xs font-semibold text-gray-500 mt-1 bg-gray-100 px-2.5 py-1 rounded border border-gray-200 inline-block">
                        OT Not Assigned to this Employee
                      </div>
                    ) : (
                      <div className="text-xl font-semibold text-blue-600">
                        {formatHoursToHM(payrollData?.otEligibleHours ?? payrollData?.otHours ?? attendanceSummary?.otEligibleHours ?? attendanceSummary.totalOvertimeHours ?? 0)}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        {/* Overtime Details & Adjustment Modal */}
        {showOtModal && payrollData && (
          <div className="fixed inset-0 z-[9999] bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl shadow-2xl border border-blue-200 max-w-2xl w-full p-6 relative">
              <div className="flex items-center justify-between pb-3 border-b border-gray-200 mb-4">
                <h3 className="text-lg font-bold text-blue-900 flex items-center gap-2">
                  <svg className="w-5 h-5 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                  Overtime (OT) Details & Adjustment
                </h3>
                <button
                  type="button"
                  onClick={() => setShowOtModal(false)}
                  className="p-1 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100"
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>

              {payrollData.otMessage && (
                <p className="text-xs text-blue-700 font-medium mb-4 bg-blue-50 p-2.5 rounded-lg border border-blue-100">
                  {payrollData.otMessage}
                </p>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                {/* System Calculated OT Card */}
                <div className="bg-gray-50 border border-gray-200 rounded-xl p-4">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-bold text-gray-500 uppercase tracking-wider">System Calculated</span>
                    <span className="px-2 py-0.5 bg-gray-200 text-gray-700 rounded text-[10px] font-semibold">Original</span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-left">
                    <div>
                      <span className="block text-xs text-gray-500">Hours</span>
                      <span className="text-sm font-bold text-gray-800">
                        {formatHoursToHM(payrollData.otSystemHours ?? payrollData.otEligibleHours)}
                      </span>
                    </div>
                    <div>
                      <span className="block text-xs text-gray-500">Rate / Hr</span>
                      <span className="text-sm font-bold text-gray-800">
                        ₹{(payrollData.otRatePerHour || 0).toFixed(2)}
                      </span>
                    </div>
                    <div>
                      <span className="block text-xs text-gray-500">Amount</span>
                      <span className="text-sm font-bold text-gray-900">
                        ₹{(payrollData.otSystemAmount ?? payrollData.otAmount).toFixed(2)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Adjusted OT Card */}
                <div className="bg-white border-2 border-blue-500 rounded-xl p-4 shadow-xs">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-bold text-blue-700 uppercase tracking-wider">Adjusted OT (New)</span>
                    <span className="px-2 py-0.5 bg-blue-600 text-white rounded text-[10px] font-bold">
                      {formatHoursToHM(parseFloat(customOtHoursInput) || 0)}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 items-center">
                    <div>
                      <label className="block text-xs text-gray-600 font-semibold mb-1">New OT</label>
                      <div className="flex items-center gap-1">
                        <input
                          type="number"
                          min="0"
                          value={Math.floor(parseFloat(customOtHoursInput) || 0)}
                          onChange={(e) => {
                            const hrs = Math.max(0, parseInt(e.target.value) || 0);
                            const currentVal = parseFloat(customOtHoursInput) || 0;
                            const currentMins = Math.round((currentVal - Math.floor(currentVal)) * 60);
                            const newTotal = hrs + currentMins / 60;
                            setCustomOtHoursInput(newTotal.toFixed(4));
                            setOtApproved(false);
                          }}
                          className="w-full px-2 py-1 bg-white border border-blue-400 rounded text-xs font-bold text-center"
                          placeholder="Hrs"
                        />
                        <span className="font-bold text-blue-600">:</span>
                        <input
                          type="number"
                          min="0"
                          max="59"
                          value={Math.round(((parseFloat(customOtHoursInput) || 0) - Math.floor(parseFloat(customOtHoursInput) || 0)) * 60)}
                          onChange={(e) => {
                            const mins = Math.min(59, Math.max(0, parseInt(e.target.value) || 0));
                            const currentVal = parseFloat(customOtHoursInput) || 0;
                            const currentHrs = Math.floor(currentVal);
                            const newTotal = currentHrs + mins / 60;
                            setCustomOtHoursInput(newTotal.toFixed(4));
                            setOtApproved(false);
                          }}
                          className="w-full px-2 py-1 bg-white border border-blue-400 rounded text-xs font-bold text-center"
                          placeholder="Min"
                        />
                      </div>
                    </div>
                    <div>
                      <span className="block text-xs text-gray-500">Rate / Hr</span>
                      <span className="text-sm font-bold text-gray-800">
                        ₹{(payrollData.otRatePerHour || 0).toFixed(2)}
                      </span>
                    </div>
                    <div>
                      <span className="block text-xs text-blue-600 font-semibold">New Total</span>
                      <span className="text-sm font-extrabold text-blue-700">
                        ₹{((parseFloat(customOtHoursInput) || 0) * (payrollData.otRatePerHour || 0)).toFixed(2)}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between pt-3 border-t border-gray-200">
                <span className="text-xs text-gray-500">
                  Formula: {formatHoursToHM(parseFloat(customOtHoursInput) || 0)} × ₹{(payrollData.otRatePerHour || 0).toFixed(2)}
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowOtModal(false)}
                    className="px-4 py-2 text-xs text-gray-600 hover:bg-gray-100 rounded-lg font-medium"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleApproveOT}
                    className="px-5 py-2 text-xs bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-lg shadow transition-colors flex items-center gap-1.5"
                  >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                    </svg>
                    Approve OT Amount
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Incentive Management Modal */}
        {showIncentiveModal && (
          <div className="fixed inset-0 z-[9999] bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl shadow-2xl border border-purple-200 max-w-xl w-full p-6 relative max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between pb-3 border-b border-gray-200 mb-4">
                <h3 className="text-lg font-bold text-gray-800 flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-purple-600"></span>
                  Incentive Management
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIncentiveModal(false)}
                  className="p-1 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100"
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>

              {/* Add Incentive Form */}
              <div className="p-4 bg-purple-50/50 rounded-xl border border-purple-100 mb-4">
                <h4 className="text-xs font-bold text-purple-900 uppercase tracking-wider mb-3">Add New Incentive</h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      Amount <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={incentiveAmount}
                      onChange={(e) => setIncentiveAmount(e.target.value)}
                      className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 bg-white"
                      placeholder="0.00"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-xs font-semibold text-gray-700">Type</label>
                      <button
                        type="button"
                        onClick={() => setShowIncentiveTypeForm(!showIncentiveTypeForm)}
                        className="text-[11px] text-purple-600 hover:text-purple-800 font-semibold"
                      >
                        + New
                      </button>
                    </div>
                    <select
                      value={incentiveType}
                      onChange={(e) => setIncentiveType(e.target.value)}
                      className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 bg-white"
                    >
                      <option value="">Select Type</option>
                      {incentiveTypes.map((type) => (
                        <option key={type.pr_incentive_type_id} value={type.pr_incentive_type_code}>
                          {type.pr_incentive_type_name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {showIncentiveTypeForm && (
                  <div className="mb-3 p-3 bg-white rounded-lg border border-purple-200">
                    <div className="grid grid-cols-2 gap-2 mb-2">
                      <input
                        type="text"
                        value={newIncentiveTypeCode}
                        onChange={(e) => setNewIncentiveTypeCode(e.target.value.toUpperCase().replace(/\s+/g, "_"))}
                        className="px-2 py-1 text-xs border border-gray-300 rounded"
                        placeholder="TYPE_CODE"
                      />
                      <input
                        type="text"
                        value={newIncentiveTypeName}
                        onChange={(e) => setNewIncentiveTypeName(e.target.value)}
                        className="px-2 py-1 text-xs border border-gray-300 rounded"
                        placeholder="Type Name"
                      />
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={handleAddIncentiveType}
                        disabled={addingIncentiveType || !newIncentiveTypeCode || !newIncentiveTypeName}
                        className="px-3 py-1 text-xs bg-purple-600 text-white rounded font-bold disabled:opacity-50"
                      >
                        {addingIncentiveType ? "..." : "Create Type"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowIncentiveTypeForm(false)}
                        className="px-3 py-1 text-xs bg-gray-200 text-gray-700 rounded font-medium"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                <div className="mb-3">
                  <label className="block text-xs font-semibold text-gray-700 mb-1">Reason / Description</label>
                  <input
                    type="text"
                    value={incentiveReason}
                    onChange={(e) => setIncentiveReason(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 bg-white"
                    placeholder="Enter reason..."
                  />
                </div>

                <button
                  type="button"
                  onClick={async () => {
                    await handleAddIncentive();
                    setShowIncentiveModal(false);
                  }}
                  disabled={addingIncentive || !incentiveAmount || parseFloat(incentiveAmount) <= 0}
                  className="w-full py-2 bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white font-bold text-xs rounded-lg transition-colors"
                >
                  {addingIncentive ? "Adding..." : "Add Incentive & Recalculate"}
                </button>
              </div>

              {/* Incentives List */}
              <div>
                <h4 className="text-xs font-bold text-gray-700 uppercase tracking-wider mb-2">Month's Incentives</h4>
                {incentives.length === 0 ? (
                  <p className="text-xs text-gray-500 text-center py-4 bg-gray-50 rounded-lg">No incentives added yet</p>
                ) : (
                  <div className="space-y-2 max-h-48 overflow-y-auto">
                    {incentives.map((inc) => (
                      <div key={inc.pr_incentive_id} className="flex items-center justify-between p-2.5 bg-gray-50 rounded-lg border border-gray-200">
                        <div>
                          <span className="font-bold text-gray-800 text-sm">₹{parseFloat(inc.pr_incentive_amount.toString()).toFixed(2)}</span>
                          {inc.pr_incentive_type && (
                            <span className="ml-2 text-[10px] px-1.5 py-0.5 bg-purple-100 text-purple-700 rounded font-semibold">
                              {inc.pr_incentive_type}
                            </span>
                          )}
                          {inc.pr_reason && <p className="text-xs text-gray-500 mt-0.5">{inc.pr_reason}</p>}
                        </div>
                        {hasPermission("CALCULATE_PAYROLL", "delete") && (
                          <button
                            type="button"
                            onClick={() => handleDeleteIncentive(inc.pr_incentive_id)}
                            className="p-1 text-red-600 hover:bg-red-50 rounded"
                            title="Delete"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                            </svg>
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Deduction Management Modal */}
        {showDeductionModal && (
          <div className="fixed inset-0 z-[9999] bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl shadow-2xl border border-red-200 max-w-xl w-full p-6 relative max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between pb-3 border-b border-gray-200 mb-4">
                <h3 className="text-lg font-bold text-gray-800 flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-red-600"></span>
                  Deduction Management
                </h3>
                <button
                  type="button"
                  onClick={() => setShowDeductionModal(false)}
                  className="p-1 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100"
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>

              {/* Add Deduction Form */}
              <div className="p-4 bg-red-50/50 rounded-xl border border-red-100 mb-4">
                <h4 className="text-xs font-bold text-red-900 uppercase tracking-wider mb-3">Add Custom Deduction</h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      Amount <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={deductionAmount}
                      onChange={(e) => setDeductionAmount(e.target.value)}
                      className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-red-500 bg-white"
                      placeholder="0.00"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-xs font-semibold text-gray-700">Type</label>
                      <button
                        type="button"
                        onClick={() => setShowDeductionTypeForm(!showDeductionTypeForm)}
                        className="text-[11px] text-red-600 hover:text-red-800 font-semibold"
                      >
                        + New
                      </button>
                    </div>
                    <select
                      value={deductionType}
                      onChange={(e) => setDeductionType(e.target.value)}
                      className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-red-500 bg-white"
                    >
                      <option value="">Select Type</option>
                      {deductionTypes.map((type) => (
                        <option key={type.pr_deduction_type_id} value={type.pr_deduction_type_code}>
                          {type.pr_deduction_type_name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {showDeductionTypeForm && (
                  <div className="mb-3 p-3 bg-white rounded-lg border border-red-200">
                    <div className="grid grid-cols-2 gap-2 mb-2">
                      <input
                        type="text"
                        value={newDeductionTypeCode}
                        onChange={(e) => setNewDeductionTypeCode(e.target.value.toUpperCase().replace(/\s+/g, "_"))}
                        className="px-2 py-1 text-xs border border-gray-300 rounded"
                        placeholder="TYPE_CODE"
                      />
                      <input
                        type="text"
                        value={newDeductionTypeName}
                        onChange={(e) => setNewDeductionTypeName(e.target.value)}
                        className="px-2 py-1 text-xs border border-gray-300 rounded"
                        placeholder="Type Name"
                      />
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={handleAddDeductionType}
                        disabled={addingDeductionType || !newDeductionTypeCode || !newDeductionTypeName}
                        className="px-3 py-1 text-xs bg-red-600 text-white rounded font-bold disabled:opacity-50"
                      >
                        {addingDeductionType ? "..." : "Create Type"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowDeductionTypeForm(false)}
                        className="px-3 py-1 text-xs bg-gray-200 text-gray-700 rounded font-medium"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                <div className="mb-3">
                  <label className="block text-xs font-semibold text-gray-700 mb-1">Reason / Description</label>
                  <input
                    type="text"
                    value={deductionReason}
                    onChange={(e) => setDeductionReason(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-red-500 bg-white"
                    placeholder="Enter reason..."
                  />
                </div>

                <button
                  type="button"
                  onClick={async () => {
                    await handleAddDeduction();
                    setShowDeductionModal(false);
                  }}
                  disabled={addingDeduction || !deductionAmount || parseFloat(deductionAmount) <= 0}
                  className="w-full py-2 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-bold text-xs rounded-lg transition-colors"
                >
                  {addingDeduction ? "Adding..." : "Add Deduction & Recalculate"}
                </button>
              </div>

              {/* Deductions List */}
              <div>
                <h4 className="text-xs font-bold text-gray-700 uppercase tracking-wider mb-2">Month's Custom Deductions</h4>
                {deductions.length === 0 ? (
                  <p className="text-xs text-gray-500 text-center py-4 bg-gray-50 rounded-lg">No custom deductions added</p>
                ) : (
                  <div className="space-y-2 max-h-48 overflow-y-auto">
                    {deductions.map((ded) => (
                      <div key={ded.pr_deduction_id} className="flex items-center justify-between p-2.5 bg-gray-50 rounded-lg border border-gray-200">
                        <div>
                          <span className="font-bold text-gray-800 text-sm">₹{parseFloat(ded.pr_deduction_amount.toString()).toFixed(2)}</span>
                          {ded.pr_deduction_type && (
                            <span className="ml-2 text-[10px] px-1.5 py-0.5 bg-red-100 text-red-700 rounded font-semibold">
                              {ded.pr_deduction_type}
                            </span>
                          )}
                          {ded.pr_reason && <p className="text-xs text-gray-500 mt-0.5">{ded.pr_reason}</p>}
                        </div>
                        {hasPermission("CALCULATE_PAYROLL", "delete") && (
                          <button
                            type="button"
                            onClick={() => handleDeleteDeduction(ded.pr_deduction_id)}
                            className="p-1 text-red-600 hover:bg-red-50 rounded"
                            title="Delete"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                            </svg>
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Paid Leaves & Breakdown Details Modal */}
        {showLeavesModal && attendanceSummary && (
          <div className="fixed inset-0 z-[9999] bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl shadow-2xl border border-gray-200 max-w-2xl w-full p-6 relative max-h-[85vh] overflow-y-auto">
              <div className="flex items-center justify-between pb-3 border-b border-gray-200 mb-4">
                <h3 className="text-lg font-bold text-gray-800 flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-blue-600"></span>
                  Paid Leave & Absence Breakdown
                </h3>
                <button
                  type="button"
                  onClick={() => setShowLeavesModal(false)}
                  className="p-1 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100"
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>

              {attendanceSummary.paidLeaveDetails && attendanceSummary.paidLeaveDetails.length > 0 && (
                <div className="mb-4">
                  <h4 className="text-xs font-bold text-gray-700 uppercase tracking-wider mb-2">Paid Leaves & Holidays ({attendanceSummary.paidLeaveDetails.length})</h4>
                  <div className="overflow-x-auto border border-gray-200 rounded-lg">
                    <table className="w-full text-xs">
                      <thead className="bg-gray-50 border-b border-gray-200">
                        <tr>
                          <th className="px-3 py-2 text-left font-semibold text-gray-700">Date</th>
                          <th className="px-3 py-2 text-left font-semibold text-gray-700">Leave Type</th>
                          <th className="px-3 py-2 text-left font-semibold text-gray-700">Category</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {attendanceSummary.paidLeaveDetails.map((leave, idx) => (
                          <tr key={idx} className="hover:bg-gray-50">
                            <td className="px-3 py-1.5 text-gray-800 font-medium">
                              {new Date(leave.date).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", weekday: "short" })}
                            </td>
                            <td className="px-3 py-1.5 text-gray-700">{leave.leaveTypeName}</td>
                            <td className="px-3 py-1.5">
                              <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${leave.isPaid ? "bg-green-100 text-green-800" : "bg-red-100 text-red-800"}`}>
                                {leave.isPaid ? "Paid Leave" : "Unpaid (LOP)"}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {payrollData?.absentDates && payrollData.absentDates.length > 0 && (
                <div>
                  <h4 className="text-xs font-bold text-red-700 uppercase tracking-wider mb-1">Absent Dates ({payrollData.lopDays} Days)</h4>
                  <p className="text-xs text-gray-600 bg-red-50 p-2.5 rounded-lg border border-red-100">
                    {formatDateRanges(payrollData.absentDates)}
                  </p>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Loading Overlay */}
        {calculating && (
          <div className="fixed inset-0 bg-black/40 backdrop-blur-xs z-50 flex items-center justify-center animate-in fade-in duration-200">
            <div className="bg-white rounded-2xl p-6 shadow-2xl flex flex-col items-center max-w-sm w-full mx-4 border border-gray-100">
              <div className="relative w-16 h-16 flex items-center justify-center mb-4">
                <div className="w-16 h-16 rounded-full border-4 border-blue-100 border-t-blue-600 animate-spin"></div>
                <Calculator className="w-7 h-7 text-blue-600 absolute animate-pulse" />
              </div>
              <h3 className="text-lg font-bold text-gray-800">Salary calculating...</h3>
              <p className="text-sm text-gray-500 mt-1 text-center">Please wait while payroll and attendance data are being computed</p>
            </div>
          </div>
        )}

        {/* OT Payout Prompt Modal (ask_before_salary mode) */}
        {showOtPromptModal && (
          <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl p-6 shadow-2xl max-w-md w-full border border-gray-200 space-y-4">
              <div className="flex items-start gap-3">
                <div className="p-2.5 rounded-xl bg-purple-100 text-purple-700">
                  <Clock className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-gray-900">
                    {otPayoutMode === 'standalone_only'
                      ? `OT is Skipped for ${selectedYear}-${String(selectedMonth).padStart(2, '0')}`
                      : `Include OT Payout for ${selectedYear}-${String(selectedMonth).padStart(2, '0')}?`}
                  </h3>
                  <p className="text-xs text-gray-500 mt-1">
                    {otPayoutMode === 'standalone_only'
                      ? 'OT is currently set to Skip for this month. Do you want to keep it skipped, or go to OT Payout to manage it?'
                      : 'Choose whether to manage and pay OT now, or skip and carry forward the earned OT balance to future months.'}
                  </p>
                </div>
              </div>
              <div className="flex flex-col sm:flex-row gap-2 pt-2">
                {otPayoutMode === 'standalone_only' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const monthKey = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
                        if (typeof window !== 'undefined') {
                          sessionStorage.setItem(`otPromptHandled_${selectedCompany}_monthly_${monthKey}`, 'no');
                        }
                        setOtPromptHandledMonth(monthKey);
                        setShowOtPromptModal(false);
                        setIncludeOT(false);
                        setOtPayoutChoice('skip');
                        // Auto-sync earned OT to OT Payout ledger in a single server call
                        authenticatedFetch('/api/payroll/ot-payout', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            action: 'sync_company_month',
                            companyId: selectedCompany,
                            month: monthKey,
                          }),
                        }).catch(() => { });
                      }}
                      className="flex-1 px-4 py-2.5 text-xs font-semibold rounded-xl bg-purple-600 text-white hover:bg-purple-700 transition-colors"
                    >
                      Yes, Keep Skipped
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const monthKey = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
                        if (typeof window !== 'undefined') {
                          sessionStorage.setItem(`otPromptHandled_${selectedCompany}_monthly_${monthKey}`, 'yes');
                        }
                        setOtPromptHandledMonth(monthKey);
                        setShowOtPromptModal(false);
                        const rtPath = typeof window !== 'undefined' && window.location.pathname.startsWith('/payroll/salary-calculation')
                          ? '/payroll/salary-calculation?type=monthly'
                          : '/payroll/calculate';
                        router.push(`/payroll/ot-payout?type=monthly&returnTo=${encodeURIComponent(rtPath)}`);
                      }}
                      className="flex-1 px-4 py-2.5 text-xs font-semibold rounded-xl bg-gray-100 text-gray-700 hover:bg-gray-200 transition-colors"
                    >
                      No, Manage OT Payout
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const monthKey = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
                        if (typeof window !== 'undefined') {
                          sessionStorage.setItem(`otPromptHandled_${selectedCompany}_monthly_${monthKey}`, 'yes');
                        }
                        setOtPromptHandledMonth(monthKey);
                        setShowOtPromptModal(false);
                        setIncludeOT(true);
                        const rtPath = typeof window !== 'undefined' && window.location.pathname.startsWith('/payroll/salary-calculation')
                          ? '/payroll/salary-calculation?type=monthly'
                          : '/payroll/calculate';
                        router.push(`/payroll/ot-payout?type=monthly&returnTo=${encodeURIComponent(rtPath)}`);
                      }}
                      className="flex-1 px-4 py-2.5 text-xs font-semibold rounded-xl bg-purple-600 text-white hover:bg-purple-700 transition-colors"
                    >
                      Yes, Manage OT Payout
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const monthKey = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
                        if (typeof window !== 'undefined') {
                          sessionStorage.setItem(`otPromptHandled_${selectedCompany}_monthly_${monthKey}`, 'no');
                        }
                        setOtPromptHandledMonth(monthKey);
                        setShowOtPromptModal(false);
                        setIncludeOT(false);
                        setOtPayoutChoice('skip');
                        // Auto-sync earned OT to OT Payout ledger in a single server call
                        authenticatedFetch('/api/payroll/ot-payout', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            action: 'sync_company_month',
                            companyId: selectedCompany,
                            month: monthKey,
                          }),
                        }).catch(() => { });
                      }}
                      className="flex-1 px-4 py-2.5 text-xs font-semibold rounded-xl bg-gray-100 text-gray-700 hover:bg-gray-200 transition-colors"
                    >
                      No, Skip & Carry Forward
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        )}

      </div>
    </div>
  );
}