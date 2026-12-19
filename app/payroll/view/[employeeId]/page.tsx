'use client';

import { useState, useEffect } from 'react';
import { useRouter, useParams, useSearchParams } from 'next/navigation';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { formatEmployeeName } from '@/lib/utils/employeeFilter';
import {
    IdCard,
    CreditCard,
    User,
    Calendar,
    CalendarCheck,
    CheckCircle2,
    XCircle,
    Clock,
    Coins,
    Tag,
    Wallet,
    Building2,
    Briefcase,
    Layers,
    Users,
    Network,
} from 'lucide-react';
import { OT_NOT_ASSIGNED_MESSAGE, formatHoursToHM, applyNetPayableRounding, NetPayableRoundingMode } from '@/lib/payroll-calculator';
import NetSalaryFormulaStrip from '@/components/NetSalaryFormulaStrip';

interface PayrollDetails {
    pr_payroll_id: number;
    pr_employee_id: number;
    pr_employee_code: string;
    pr_first_name: string;
    pr_middle_name?: string;
    pr_last_name: string;
    pr_email: string;
    pr_phone: string;
    pr_department_name?: string;
    pr_subcategory_name?: string;
    pr_designation_name?: string;
    pr_company_name?: string;
    pr_pan_number?: string;
    pr_net_payable_rounding?: NetPayableRoundingMode;
    pr_company_code?: string;
    pr_company_address?: string;
    pr_company_city?: string;
    pr_company_state?: string;
    pr_company_pincode?: string;
    pr_payroll_month: string;
    pr_total_working_days: number;
    pr_present_days: number;
    pr_lop_days: number;
    pr_full_present_days?: number | null;
    pr_half_days?: number;
    pr_week_off_days?: number | null;
    pr_paid_leave_days?: number;
    pr_actual_present_days?: number | null;
    pr_absent_days?: number | null;
    pr_unpaid_leave_days?: number;
    pr_late_penalty_days?: number;
    pr_daily_gross_rate?: number;
    pr_lop_deduction?: number;
    fixed_basic_salary?: number;
    fixed_hra?: number;
    fixed_conveyance?: number;
    fixed_medical?: number;
    fixed_special_allowance?: number;
    fixed_bonus?: number;
    fixed_gross_salary?: number;
    effective_lop_deduction?: number;
    display_total_deductions?: number;
    pr_regular_work_hours?: number;
    attendanceSummary?: any;
    pr_basic_salary: number;
    pr_hra: number;
    pr_da: number;
    pr_lta: number;
    pr_special_allowance: number;
    pr_bonus: number;
    pr_ot_amount: number;
    pr_ot_hours?: number;
    pr_ot_rate_per_hour?: number;
    is_ot_assigned?: boolean;
    pr_ot_applicable?: string;
    pr_incentive_amount?: number;
    pr_custom_deduction_amount?: number;
    pr_advance_deduction?: number;
    pr_mess_fees?: number;
    pr_advance_payment?: number;
    pr_pf_employee: number;
    pr_esi_employee: number;
    pr_professional_tax: number;
    pr_income_tax: number;
    pr_pf_employer: number;
    pr_esi_employer: number;
    pr_total_deductions: number;
    pr_gross_salary: number;
    pr_net_salary: number;
    pr_ctc_monthly: number;
    pr_payroll_type?: string;
    pr_salary_type?: string;
    pr_hourly_rate?: number;
    pr_daily_rate?: number;
    pr_total_work_hours?: number;
    pr_split_amount?: number;
    pr_payroll_status: string;
    pr_logo_url?: string;
    allPayrolls?: { payroll_id: number; payroll_month: string; net_salary: number }[];
}

const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
];

const toNum = (val: any): number => {
    if (val === null || val === undefined || val === '') return 0;
    const n = Number(val);
    return isNaN(n) ? 0 : n;
};

const fmt = (val: any, decimals: number = 2): string => toNum(val).toFixed(decimals);

const formatINR = (val: any): string => {
    const num = toNum(val);
    return `₹ ${num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

function numberToIndianWords(amount: number): string {
    const a = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
    const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

    const inWords = (num: number): string => {
        if (num === 0) return '';
        if (num < 20) return a[num];
        if (num < 100) return `${b[Math.floor(num / 10)]}${num % 10 !== 0 ? ' ' + a[num % 10] : ''}`;
        if (num < 1000) return `${a[Math.floor(num / 100)]} Hundred${num % 100 !== 0 ? ' ' + inWords(num % 100) : ''}`;
        if (num < 100000) return `${inWords(Math.floor(num / 1000))} Thousand${num % 1000 !== 0 ? ' ' + inWords(num % 1000) : ''}`;
        if (num < 10000000) return `${inWords(Math.floor(num / 100000))} Lakh${num % 100000 !== 0 ? ' ' + inWords(num % 100000) : ''}`;
        return `${inWords(Math.floor(num / 10000000))} Crore${num % 10000000 !== 0 ? ' ' + inWords(num % 10000000) : ''}`;
    };

    const rounded = Math.round(amount * 100) / 100;
    if (rounded <= 0) return 'Zero Only';
    const rupees = Math.floor(rounded);
    const paise = Math.round((rounded - rupees) * 100);

    let result = rupees > 0 ? inWords(rupees) : '';
    if (paise > 0) {
        result += (result ? ' and ' : '') + `${inWords(paise)} Paise`;
    }
    result += ' Only';
    return result;
}

function formatMonth(monthStr: string) {
    if (!monthStr) return '';
    if (monthStr.includes(' to ')) return monthStr;
    const [year, month] = monthStr.split('-');
    const monthIndex = Number.parseInt(month, 10) - 1;
    return `${MONTH_NAMES[monthIndex] || month} ${year}`;
}

function getPopupBorder(type: 'success' | 'error' | 'info') {
    if (type === 'error') return 'bg-white border-red-500';
    if (type === 'success') return 'bg-white border-green-500';
    return 'bg-white border-blue-500';
}

function getPopupTitleColor(type: 'success' | 'error' | 'info') {
    if (type === 'error') return 'text-red-800';
    if (type === 'success') return 'text-green-800';
    return 'text-blue-800';
}

function getPopupTitle(type: 'success' | 'error' | 'info') {
    if (type === 'error') return 'Error';
    if (type === 'success') return 'Success';
    return 'Information';
}

function NotificationIcon({ type }: { type: 'success' | 'error' | 'info' }) {
    if (type === 'error') {
        return (
            <svg aria-hidden="true" className="w-6 h-6 text-red-500" fill="currentColor" viewBox="0 0 20 20">
                <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
            </svg>
        );
    }
    if (type === 'success') {
        return (
            <svg aria-hidden="true" className="w-6 h-6 text-green-500" fill="currentColor" viewBox="0 0 20 20">
                <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
            </svg>
        );
    }
    return (
        <svg aria-hidden="true" className="w-6 h-6 text-blue-500" fill="currentColor" viewBox="0 0 20 20">
            <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
        </svg>
    );
}

interface NotificationPopupProps {
    show: boolean;
    message: string;
    type: 'success' | 'error' | 'info';
    onClose: () => void;
}

function NotificationPopup({ show, message, type, onClose }: NotificationPopupProps) {
    if (!show || !message) return null;

    const borderColor = getPopupBorder(type);
    const titleColor = getPopupTitleColor(type);
    const titleText = getPopupTitle(type);

    return (
        <div className="fixed top-24 right-6 z-[9999] animate-slide-in">
            <div className={`min-w-[400px] max-w-md rounded-lg shadow-2xl border-2 ${borderColor}`}>
                <div className="p-4">
                    <div className="flex items-start">
                        <div className="flex-shrink-0">
                            <NotificationIcon type={type} />
                        </div>
                        <div className="ml-3 flex-1">
                            <p className={`text-sm font-semibold ${titleColor}`}>
                                {titleText}
                            </p>
                            <p className="text-sm text-gray-700 mt-1">{message}</p>
                        </div>
                        <button
                            type="button"
                            aria-label="Close notification"
                            onClick={onClose}
                            className="ml-3 flex-shrink-0 text-gray-400 hover:text-gray-600 cursor-pointer"
                        >
                            <svg aria-hidden="true" className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
                                <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                            </svg>
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
}

interface PayrollOptionsCardProps {
    includeOT: boolean;
    setIncludeOT: (val: boolean) => void;
    includeAdvanceGiven: boolean;
    setIncludeAdvanceGiven: (val: boolean) => void;
    includeAdvanceDeduction: boolean;
    setIncludeAdvanceDeduction: (val: boolean) => void;
}

function PayrollOptionsCard({
    includeOT,
    setIncludeOT,
    includeAdvanceGiven,
    setIncludeAdvanceGiven,
    includeAdvanceDeduction,
    setIncludeAdvanceDeduction,
}: PayrollOptionsCardProps) {
    return (
        <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-4 flex flex-wrap items-center gap-6">
            <span className="text-xs font-bold text-gray-500 uppercase tracking-wider">Download & View Options:</span>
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
    );
}

function EmployeeInfoCard({ payrollData }: { payrollData: PayrollDetails }) {
    const fullName = formatEmployeeName(payrollData.pr_first_name, payrollData.pr_middle_name, payrollData.pr_last_name);
    return (
        <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden">
            <div className="bg-[#0e2c4d] text-white px-3 py-1.5 font-semibold text-xs sm:text-sm flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                    <IdCard className="w-4 h-4 text-white" />
                    <span>Employee Information</span>
                </div>
                {payrollData.pr_company_name && (
                    <span className="text-[11px] font-medium text-blue-100 flex items-center gap-1">
                        <Building2 className="w-3.5 h-3.5 text-blue-200" />
                        {payrollData.pr_company_name}
                    </span>
                )}
            </div>
            <div className="px-2.5 py-1.5 bg-white">
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-6 divide-y sm:divide-y-0 xl:divide-x divide-gray-200">
                    <div className="flex items-center gap-2 px-2 py-0.5">
                        <IdCard className="w-5 h-5 text-gray-500 flex-shrink-0" />
                        <div>
                            <p className="text-xs text-gray-500 font-medium">Employee ID</p>
                            <p className="font-bold text-gray-900 mt-0.5">{payrollData.pr_employee_id}</p>
                        </div>
                    </div>
                    <div className="flex items-center gap-2 px-2 py-0.5">
                        <User className="w-5 h-5 text-gray-500 flex-shrink-0" />
                        <div>
                            <p className="text-xs text-gray-500 font-medium">Employee Name</p>
                            <p className="font-bold text-gray-900 mt-0.5 uppercase">{fullName || 'N/A'}</p>
                        </div>
                    </div>
                    <div className="flex items-center gap-2 px-2 py-0.5">
                        <Layers className="w-5 h-5 text-gray-500 flex-shrink-0" />
                        <div>
                            <p className="text-xs text-gray-500 font-medium">Department</p>
                            <p className="font-bold text-gray-900 mt-0.5">{payrollData.pr_department_name || 'N/A'}</p>
                        </div>
                    </div>
                    <div className="flex items-center gap-2 px-2 py-0.5">
                        <Network className="w-5 h-5 text-gray-500 flex-shrink-0" />
                        <div>
                            <p className="text-xs text-gray-500 font-medium">Sub Department</p>
                            <p className="font-bold text-gray-900 mt-0.5">{payrollData.pr_subcategory_name || 'N/A'}</p>
                        </div>
                    </div>
                    <div className="flex items-center gap-2 px-2 py-0.5">
                        <Briefcase className="w-5 h-5 text-gray-500 flex-shrink-0" />
                        <div>
                            <p className="text-xs text-gray-500 font-medium">Designation</p>
                            <p className="font-bold text-gray-900 mt-0.5">{payrollData.pr_designation_name || 'N/A'}</p>
                        </div>
                    </div>
                    <div className="flex items-center gap-2 px-2 py-0.5">
                        <CreditCard className="w-5 h-5 text-gray-500 flex-shrink-0" />
                        <div>
                            <p className="text-xs text-gray-500 font-medium">PAN Number</p>
                            <p className="font-bold text-gray-900 mt-0.5 font-mono uppercase">{payrollData.pr_pan_number || 'N/A'}</p>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}

interface AttendanceSummaryCardProps {
    payrollData: PayrollDetails;
    month: string;
    includeOT?: boolean;
    dailyRecords?: any[];
}

function AttendanceSummaryCard({ payrollData, month, includeOT = true, dailyRecords = [] }: AttendanceSummaryCardProps) {
    const totalWorkingDays = toNum(payrollData.pr_total_working_days);
    const presentDays = toNum(payrollData.pr_present_days);
    const halfDays = toNum(payrollData.pr_half_days ?? payrollData.attendanceSummary?.halfDays);
    const paidLeaves = toNum(payrollData.pr_paid_leave_days ?? payrollData.attendanceSummary?.paidLeaveDays);
    const weekOffDays = toNum(payrollData.pr_week_off_days ?? payrollData.attendanceSummary?.weekOffDays);
    const fullPresentDays = (payrollData.pr_full_present_days !== undefined && payrollData.pr_full_present_days !== null)
        ? toNum(payrollData.pr_full_present_days)
        : (payrollData.attendanceSummary?.fullPresentDays !== undefined && payrollData.attendanceSummary?.fullPresentDays !== null
            ? toNum(payrollData.attendanceSummary.fullPresentDays)
            : null);

    // Tally LOP and Present so that: Actual Present + Paid Leaves + Week Offs + LOP = Total Working Days
    const rawLop = toNum(payrollData.pr_lop_days ?? payrollData.pr_absent_days ?? payrollData.attendanceSummary?.absentDays);
    const actualPresentDays = (payrollData.pr_actual_present_days !== undefined && payrollData.pr_actual_present_days !== null)
        ? toNum(payrollData.pr_actual_present_days)
        : (payrollData.attendanceSummary?.presentDays !== undefined && payrollData.attendanceSummary?.presentDays !== null
            ? toNum(payrollData.attendanceSummary.presentDays)
            : (paidLeaves > 0 && Math.abs((presentDays + paidLeaves + rawLop) - totalWorkingDays) > 0.01
                ? Math.max(0, Math.round((presentDays - paidLeaves) * 100) / 100)
                : presentDays));

    const effectiveLopDays = (payrollData.pr_lop_days !== undefined && payrollData.pr_lop_days !== null)
        ? toNum(payrollData.pr_lop_days)
        : (rawLop > 0
            ? rawLop
            : (totalWorkingDays > 0 ? Math.max(0, Math.round((totalWorkingDays - actualPresentDays - paidLeaves - weekOffDays) * 100) / 100) : 0));

    let attendancePercentage = '0.00';
    if (totalWorkingDays > 0) {
        const numerator = presentDays > 0 ? presentDays : (actualPresentDays + paidLeaves);
        attendancePercentage = Math.min(100, (numerator / totalWorkingDays) * 100).toFixed(2);
    }
    const isHourly = payrollData.pr_payroll_type === 'HOURLY' || (payrollData as any).pr_salary_type === 'HOURLY';
    const hourlyRate = toNum(payrollData.pr_hourly_rate) || (toNum(payrollData.pr_ctc_monthly) > 0 ? Math.round((toNum(payrollData.pr_ctc_monthly) / (30 * 8)) * 100) / 100 : 0);
    const otHours = toNum(payrollData.pr_ot_hours);
    const rawWorkHours = toNum(payrollData.pr_total_work_hours) || (hourlyRate > 0 && toNum(payrollData.pr_basic_salary) > 0 ? Math.round((toNum(payrollData.pr_basic_salary) / hourlyRate) * 100) / 100 : 0);
    // When OT is disabled/excluded, reduce the displayed work hours down to regular shift hours
    const displayWorkHours = isHourly && !includeOT && otHours > 0
        ? Math.max(0, Math.round((rawWorkHours - otHours) * 100) / 100)
        : rawWorkHours;

    const isOtAssigned = (payrollData as any).pr_ot_applicable === 'YES'
        ? true
        : (payrollData as any).pr_ot_applicable === 'NO'
            ? (toNum(payrollData.pr_ot_amount) > 0)
            : ((payrollData as any).is_ot_assigned !== undefined
                ? Boolean((payrollData as any).is_ot_assigned)
                : (toNum(payrollData.pr_ot_rate_per_hour) > 0 || toNum(payrollData.pr_ot_amount) > 0));

    return (
        <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden">
            <div className="bg-[#0e2c4d] text-white px-3 py-1.5 font-semibold text-xs sm:text-sm flex items-center gap-2">
                <CalendarCheck className="w-4 h-4 text-white" />
                <span>Attendance Summary - {formatMonth(month)}</span>
                {isHourly ? (
                    <span className="px-2.5 py-0.5 text-xs bg-amber-100 text-amber-800 font-semibold rounded-full border border-amber-200 ml-2">
                        Hourly Wage Payroll
                    </span>
                ) : payrollData.pr_payroll_type === 'DAILY' ? (
                    <span className="px-2.5 py-0.5 text-xs bg-cyan-100 text-cyan-800 font-semibold rounded-full border border-cyan-200 ml-2">
                        Daily Wage Payroll
                    </span>
                ) : (payrollData.pr_payroll_type === 'WEEKLY' || month.includes(' to ')) ? (
                    <span className="px-2.5 py-0.5 text-xs bg-purple-100 text-purple-700 font-semibold rounded-full border border-purple-200 ml-2">
                        Weekly Payroll
                    </span>
                ) : null}
            </div>
            <div className="p-2 sm:p-2.5 bg-white">
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-4 xl:grid-cols-8 gap-2">
                    {/* Working Days */}
                    <div className="flex items-center gap-2 px-2 py-1.5 bg-gray-50/80 rounded-lg border border-gray-100">
                        <Calendar className="w-5 h-5 text-gray-500 flex-shrink-0" />
                        <div>
                            <p className="text-xs text-gray-500 font-semibold uppercase tracking-wider">Working Days</p>
                            <p className="text-lg sm:text-xl font-black text-gray-900 mt-0.5">{totalWorkingDays}</p>
                        </div>
                    </div>
                    {/* Present Days */}
                    <div className="flex items-center gap-3 p-3 bg-green-50/80 rounded-xl border border-green-100">
                        <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0" />
                        <div>
                            <p className="text-xs text-emerald-700 font-semibold uppercase tracking-wider">Present</p>
                            <p className="text-lg sm:text-xl font-black text-emerald-600 mt-0.5">{fullPresentDays !== null ? fullPresentDays : actualPresentDays}</p>
                        </div>
                    </div>
                    {/* Half Days */}
                    <div className="flex items-center gap-3 p-3 bg-orange-50/80 rounded-xl border border-orange-100">
                        <Clock className="w-5 h-5 text-orange-500 flex-shrink-0" />
                        <div>
                            <p className="text-xs text-orange-700 font-semibold uppercase tracking-wider">Half Days</p>
                            <p className="text-lg sm:text-xl font-black text-orange-600 mt-0.5">{halfDays}</p>
                        </div>
                    </div>
                    {/* Paid Leaves */}
                    <div className="flex items-center gap-3 p-3 bg-purple-50/80 rounded-xl border border-purple-100">
                        <Calendar className="w-5 h-5 text-purple-500 flex-shrink-0" />
                        <div>
                            <p className="text-xs text-purple-700 font-semibold uppercase tracking-wider">Paid Leaves</p>
                            <p className="text-lg sm:text-xl font-black text-purple-600 mt-0.5">{paidLeaves > 0 ? paidLeaves.toFixed(2) : '0.00'}</p>
                        </div>
                    </div>
                    {/* Week Offs */}
                    <div className="flex items-center gap-3 p-3 bg-indigo-50/80 rounded-xl border border-indigo-100">
                        <Calendar className="w-5 h-5 text-indigo-500 flex-shrink-0" />
                        <div>
                            <p className="text-xs text-indigo-700 font-semibold uppercase tracking-wider">Week Offs</p>
                            <p className="text-lg sm:text-xl font-black text-indigo-600 mt-0.5">{weekOffDays}</p>
                        </div>
                    </div>
                    {/* Absent (LOP) */}
                    <div className="flex items-center gap-3 p-3 bg-rose-50/80 rounded-xl border border-rose-100">
                        <XCircle className="w-5 h-5 text-rose-600 flex-shrink-0" />
                        <div>
                            <p className="text-xs text-rose-700 font-semibold uppercase tracking-wider">Absent (LOP)</p>
                            <p className="text-lg sm:text-xl font-black text-rose-600 mt-0.5">{effectiveLopDays.toFixed(2)}</p>
                        </div>
                    </div>
                    {/* Attendance % */}
                    <div className="flex items-center gap-3 p-3 bg-blue-50/80 rounded-xl border border-blue-100">
                        <CalendarCheck className="w-5 h-5 text-blue-600 flex-shrink-0" />
                        <div>
                            <p className="text-xs text-blue-700 font-semibold uppercase tracking-wider">Attendance %</p>
                            <p className="text-lg sm:text-xl font-black text-blue-600 mt-0.5">{attendancePercentage}%</p>
                        </div>
                    </div>
                    {/* OT Hours */}
                    <div className="flex items-center gap-3 p-3 bg-gray-50/80 rounded-xl border border-gray-100">
                        <Clock className={`w-5 h-5 flex-shrink-0 ${isOtAssigned ? 'text-indigo-600' : 'text-gray-400'}`} />
                        <div>
                            <p className="text-xs text-gray-500 font-semibold uppercase tracking-wider flex items-center gap-1">
                                <span>OT Hours</span>
                                {!includeOT && <span className="text-[10px] text-gray-400 font-normal">(Excluded)</span>}
                            </p>
                            {isOtAssigned ? (
                                <p className={`text-base font-bold mt-0.5 ${includeOT ? 'text-indigo-700' : 'text-gray-400'}`}>
                                    {includeOT ? formatHoursToHM(toNum(payrollData.pr_ot_hours)) : '0m'}
                                    {toNum(payrollData.pr_ot_rate_per_hour) > 0 && (
                                        <span className="text-[11px] text-indigo-500 font-normal ml-1">(@ ₹{toNum(payrollData.pr_ot_rate_per_hour)}/hr)</span>
                                    )}
                                </p>
                            ) : (
                                <span className="inline-block mt-0.5 px-2 py-0.5 text-[11px] font-semibold bg-gray-100 text-gray-600 rounded border border-gray-200">
                                    {OT_NOT_ASSIGNED_MESSAGE}
                                </span>
                            )}
                        </div>
                    </div>
                    {isHourly && displayWorkHours > 0 && (
                        <div className="flex items-center gap-3 p-3 bg-purple-50/80 rounded-xl border border-purple-100">
                            <Clock className="w-5 h-5 text-purple-600 flex-shrink-0" />
                            <div>
                                <p className="text-xs text-purple-700 font-semibold uppercase tracking-wider">{!includeOT ? 'Regular Hours' : 'Clocked Hours'}</p>
                                <p className="text-lg sm:text-xl font-black text-purple-600 mt-0.5">{displayWorkHours} hrs</p>
                            </div>
                        </div>
                    )}
                </div>

                {/* Daily Breakdown Grid */}
                {(() => {
                    const isRange = month.includes(' to ');
                    let startStr = '';
                    let endStr = '';
                    if (isRange) {
                        const [s, e] = month.split(' to ').map((v) => v.trim());
                        startStr = s;
                        endStr = e;
                    } else if (/^\d{4}-\d{2}$/.test(month)) {
                        const [y, m] = month.split('-').map(Number);
                        const lastDay = new Date(y, m, 0).getDate();
                        startStr = `${month}-01`;
                        endStr = `${month}-${String(lastDay).padStart(2, '0')}`;
                    }
                    if (!startStr || !endStr) return null;

                    const recordByDate = new Map<string, any>();
                    dailyRecords.forEach((r) => {
                        const d = String(r.pr_attendance_date || r.date || '').slice(0, 10);
                        if (d) recordByDate.set(d, r);
                    });

                    const days: { dateStr: string; dayNum: number; weekday: string; code: string; cls: string; title: string }[] = [];
                    const weekdayLabels = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
                    const todayIso = new Date().toLocaleDateString('en-CA');
                    const cur = new Date(`${startStr}T00:00:00`);
                    const end = new Date(`${endStr}T00:00:00`);

                    while (cur <= end) {
                        const y = cur.getFullYear();
                        const m = String(cur.getMonth() + 1).padStart(2, '0');
                        const d = String(cur.getDate()).padStart(2, '0');
                        const dateStr = `${y}-${m}-${d}`;
                        const weekday = weekdayLabels[cur.getDay()];
                        const rec = recordByDate.get(dateStr);
                        const st = String(rec?.pr_status || rec?.status || '').toUpperCase().trim();

                        let code = '-';
                        let cls = 'bg-gray-50 text-gray-500 border-gray-200';
                        let title = `${dateStr}: Not Recorded`;

                        if (st === 'PRESENT') {
                            code = 'P';
                            cls = 'bg-emerald-50 text-emerald-700 border-emerald-200';
                            title = `${dateStr}: Present`;
                        } else if (st === 'OD' || st === 'ON_DUTY') {
                            code = 'OD';
                            cls = 'bg-purple-50 text-purple-700 border-purple-200';
                            title = `${dateStr}: On Duty`;
                        } else if (st === 'WEEK_OFF' || st === 'WEEK-OFF' || st === 'WO' || st === 'WEEKOFF') {
                            code = 'WO';
                            cls = 'bg-sky-50 text-sky-700 border-sky-200';
                            title = `${dateStr}: Week-Off`;
                        } else if (st === 'HALF_DAY') {
                            code = 'HD';
                            cls = 'bg-amber-50 text-amber-700 border-amber-200';
                            title = `${dateStr}: Half-Day`;
                        } else if (st === 'HOLIDAY' || st === 'H') {
                            code = 'H';
                            cls = 'bg-indigo-50 text-indigo-700 border-indigo-200';
                            title = `${dateStr}: Holiday`;
                        } else if (st.includes('LEAVE') || st === 'CL' || st === 'SL' || st === 'EL' || st === 'PL') {
                            code = 'L';
                            cls = 'bg-yellow-50 text-yellow-700 border-yellow-200';
                            title = `${dateStr}: ${rec?.pr_status || 'Leave'}`;
                        } else if (st === 'ABSENT' || st.includes('MISSED')) {
                            code = 'A';
                            cls = 'bg-rose-50 text-rose-700 border-rose-200';
                            title = `${dateStr}: ${rec?.pr_status || 'Absent'}`;
                        } else if (dateStr > todayIso) {
                            code = '-';
                            cls = 'bg-gray-50 text-gray-400 border-gray-200';
                        }

                        days.push({ dateStr, dayNum: cur.getDate(), weekday, code, cls, title });
                        cur.setDate(cur.getDate() + 1);
                    }

                    return (
                        <div className="mt-2 pt-2 border-t border-gray-200">
                            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                                <span className="text-xs font-bold uppercase tracking-wider text-gray-500">
                                    Daily Breakdown - {formatMonth(month)}
                                </span>
                                <div className="flex flex-wrap items-center gap-3 text-xs text-gray-600 font-medium">
                                    <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-emerald-200 inline-block" /> Present</span>
                                    <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-purple-200 inline-block" /> On Duty</span>
                                    <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-sky-200 inline-block" /> Week-Off</span>
                                    <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-rose-200 inline-block" /> Absent</span>
                                    <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-yellow-200 inline-block" /> Leave</span>
                                    <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-amber-200 inline-block" /> Half-Day</span>
                                    <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-indigo-200 inline-block" /> Holiday</span>
                                </div>
                            </div>
                            <div className="overflow-x-auto">
                                <div className="grid gap-0 min-w-[760px]" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}>
                                    {days.map((d) => (
                                        <div key={d.dateStr} title={d.title} className={`border ${d.cls} text-center py-0.5 px-0.5`}>
                                            <div className="text-[11px] font-bold leading-tight">{d.dayNum}</div>
                                            <div className="text-[10px] font-semibold leading-tight opacity-85">{d.weekday}</div>
                                            <div className="mt-1 pt-1 border-t border-current/15 text-xs font-extrabold">{d.code}</div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        </div>
                    );
                })()}
            </div>
        </div>
    );
}

interface EarningsCardProps {
    payrollData: PayrollDetails;
    includeOT: boolean;
    includeAdvanceGiven: boolean;
    displayGrossSalary: number;
}

function EarningsCard({
    payrollData,
    includeAdvanceGiven,
    displayGrossSalary,
}: EarningsCardProps) {
    const dispBasic = toNum(payrollData.fixed_basic_salary ?? payrollData.pr_basic_salary);
    const dispHra = toNum(payrollData.fixed_hra ?? payrollData.pr_hra);
    const dispConv = toNum(payrollData.fixed_conveyance ?? (payrollData as any).pr_conveyance ?? payrollData.pr_da);
    const dispMed = toNum(payrollData.fixed_medical ?? (payrollData as any).pr_medical ?? payrollData.pr_lta);
    const dispSpec = toNum(payrollData.fixed_special_allowance ?? payrollData.pr_special_allowance);
    const dispBonus = toNum(payrollData.fixed_bonus ?? payrollData.pr_bonus);

    return (
        <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden flex flex-col justify-between">
            <div>
                <div className="bg-[#0e2c4d] text-white px-4 py-3 font-semibold text-sm sm:text-base flex items-center gap-2.5">
                    <Coins className="w-5 h-5 text-white" />
                    <span>Earnings</span>
                </div>
                <div className="bg-slate-100/90 text-gray-700 text-xs font-semibold px-4 py-2.5 flex justify-between border-b border-gray-200">
                    <span>Earning Head</span>
                    <span className="text-right">Amount (₹)</span>
                </div>
                <div className="divide-y divide-gray-100 bg-white">
                    <div className="flex justify-between items-center px-4 py-2.5 text-sm">
                        <span className="text-gray-800">Basic Salary</span>
                        <span className="font-semibold text-gray-800">{formatINR(dispBasic)}</span>
                    </div>
                    {((payrollData as any).pr_has_components_division !== 0 && (payrollData as any).hasComponentsDivision !== false && (dispHra > 0 || dispConv > 0 || dispMed > 0 || dispSpec > 0)) && (
                        <>
                            <div className="flex justify-between items-center px-4 py-2.5 text-sm">
                                <span className="text-gray-800">HRA</span>
                                <span className="font-semibold text-gray-800">{formatINR(dispHra)}</span>
                            </div>
                            <div className="flex justify-between items-center px-4 py-2.5 text-sm">
                                <span className="text-gray-800">Conveyance / Travel Allowance</span>
                                <span className="font-semibold text-gray-800">{formatINR(dispConv)}</span>
                            </div>
                            <div className="flex justify-between items-center px-4 py-2.5 text-sm">
                                <span className="text-gray-800">Medical / Other Allowance</span>
                                <span className="font-semibold text-gray-800">{formatINR(dispMed)}</span>
                            </div>
                            <div className="flex justify-between items-center px-4 py-2.5 text-sm">
                                <span className="text-gray-800">Special Allowance</span>
                                <span className="font-semibold text-gray-800">{formatINR(dispSpec)}</span>
                            </div>
                        </>
                    )}
                    {dispBonus > 0 && (
                        <div className="flex justify-between items-center px-4 py-2.5 text-sm">
                            <span className="text-gray-800">Bonus</span>
                            <span className="font-semibold text-gray-800">{formatINR(dispBonus)}</span>
                        </div>
                    )}
                    {toNum(payrollData.pr_incentive_amount) > 0 && (
                        <div className="flex justify-between items-center px-4 py-2.5 text-sm">
                            <span className="text-gray-800">Incentive Amount</span>
                            <span className="font-semibold text-green-600">{formatINR(payrollData.pr_incentive_amount)}</span>
                        </div>
                    )}
                    {includeAdvanceGiven && toNum(payrollData.pr_advance_payment) > 0 && (
                        <div className="flex justify-between items-center px-4 py-2.5 text-sm">
                            <span className="text-gray-800 flex items-center gap-2">
                                <span>Advance Given</span>
                                <span className="text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded-full font-normal">Added to Gross</span>
                            </span>
                            <span className="font-semibold text-green-600">{formatINR(payrollData.pr_advance_payment)}</span>
                        </div>
                    )}
                </div>
            </div>
            <div className="bg-[#f0f9ff] px-4 py-3 flex justify-between items-center border-t-2 border-blue-200">
                <span className="text-base font-bold text-gray-900">Gross Salary</span>
                <span className="text-base sm:text-lg font-bold text-emerald-600">{formatINR(displayGrossSalary)}</span>
            </div>
        </div>
    );
}

function OvertimeSectionCard({ payrollData, includeOT }: { payrollData: PayrollDetails; includeOT: boolean }) {
    const otAmount = includeOT ? toNum(payrollData.pr_ot_amount) : 0;
    const isOtAssigned = (payrollData as any).pr_ot_applicable === 'YES'
        ? true
        : (payrollData as any).pr_ot_applicable === 'NO'
            ? (toNum(payrollData.pr_ot_amount) > 0)
            : ((payrollData as any).is_ot_assigned !== undefined
                ? Boolean((payrollData as any).is_ot_assigned)
                : (toNum(payrollData.pr_ot_rate_per_hour) > 0 || toNum(payrollData.pr_ot_amount) > 0));

    if (!isOtAssigned) {
        return (
            <div className="bg-white rounded-xl shadow-xs border border-gray-200 px-4 py-3 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-gray-400 shrink-0" />
                    <div>
                        <span className="text-sm font-bold text-gray-800 uppercase tracking-wide block">Overtime Amount</span>
                        <span className="text-xs text-gray-500 italic">{OT_NOT_ASSIGNED_MESSAGE}</span>
                    </div>
                </div>
                <span className="text-xs sm:text-sm text-gray-600 font-semibold bg-gray-100 border border-gray-200 px-3 py-1 rounded-lg shrink-0">
                    Not Assigned
                </span>
            </div>
        );
    }

    return (
        <div className="bg-blue-50/70 rounded-xl shadow-xs border border-blue-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
                <span className="w-2.5 h-2.5 rounded-full bg-blue-600 shrink-0" />
                <div>
                    <span className="text-sm font-bold text-gray-900 uppercase tracking-wide flex items-center gap-2 flex-wrap">
                        Overtime Amount
                        <span className="text-xs font-semibold bg-blue-100 text-blue-700 px-2 py-0.5 rounded">Added After LOP / Deductions</span>
                    </span>
                    <span className="text-xs text-blue-700 font-medium block mt-0.5">
                        {!includeOT
                            ? 'Overtime excluded from calculation.'
                            : toNum(payrollData.pr_ot_hours) > 0
                                ? `${formatHoursToHM(toNum(payrollData.pr_ot_hours))}${toNum(payrollData.pr_ot_rate_per_hour) > 0 ? ` @ ₹${toNum(payrollData.pr_ot_rate_per_hour)}/hr` : ''}`
                                : toNum(payrollData.pr_ot_rate_per_hour) > 0
                                    ? `0m (@ ₹${toNum(payrollData.pr_ot_rate_per_hour)}/hr)`
                                    : 'Calculated overtime pay (excluded from fixed Gross Salary)'}
                    </span>
                </div>
            </div>
            <span className="text-xl sm:text-2xl font-black text-blue-600 shrink-0">+ {formatINR(otAmount)}</span>
        </div>
    );
}

interface DeductionsCardProps {
    payrollData: PayrollDetails;
    includeAdvanceDeduction: boolean;
    displayTotalDeductions: number;
    dispLopDeduction: number;
}

function DeductionsCard({
    payrollData,
    includeAdvanceDeduction,
    displayTotalDeductions,
    dispLopDeduction,
}: DeductionsCardProps) {
    const lopDays = toNum(payrollData.pr_lop_days);
    const totalWorkingDays = toNum(payrollData.pr_total_working_days);
    const ctcMonthly = toNum(payrollData.pr_ctc_monthly);
    const dailyRate = toNum(payrollData.pr_daily_gross_rate) || toNum(payrollData.pr_daily_rate) || (totalWorkingDays > 0 && ctcMonthly > 0 ? Math.round((ctcMonthly / totalWorkingDays) * 100) / 100 : 0);

    return (
        <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden flex flex-col justify-between">
            <div>
                <div className="bg-[#0e2c4d] text-white px-4 py-3 font-semibold text-sm sm:text-base flex items-center gap-2.5">
                    <Tag className="w-5 h-5 text-white" />
                    <span>Deductions</span>
                </div>
                <div className="bg-slate-100/90 text-gray-700 text-xs font-semibold px-4 py-2.5 flex justify-between border-b border-gray-200">
                    <span>Deduction Head</span>
                    <span className="text-right">Amount (₹)</span>
                </div>
                <div className="divide-y divide-gray-100 bg-white">
                    {dispLopDeduction > 0 && (
                        <div className="flex justify-between items-center px-4 py-2.5 text-sm bg-rose-50/70">
                            <div>
                                <span className="font-bold text-rose-700 block">Loss of Pay (LOP)</span>
                                <span className="text-xs text-rose-600/80 font-medium">
                                    {lopDays.toFixed(2)} days absent / unpaid{dailyRate > 0 ? ` (@ ₹${dailyRate.toFixed(2)}/day)` : ''}
                                </span>
                            </div>
                            <span className="font-extrabold text-rose-600">{formatINR(dispLopDeduction)}</span>
                        </div>
                    )}
                    {((payrollData as any).pr_has_components_division !== 0 && (payrollData as any).hasComponentsDivision !== false) && (
                        <>
                            <div className="flex justify-between items-center px-4 py-2.5 text-sm">
                                <span className="text-gray-800">PF (Employee)</span>
                                <span className="font-semibold text-gray-800">{formatINR(payrollData.pr_pf_employee)}</span>
                            </div>
                            <div className="flex justify-between items-center px-4 py-2.5 text-sm">
                                <span className="text-gray-800">ESI (Employee)</span>
                                <span className="font-semibold text-gray-800">{formatINR(payrollData.pr_esi_employee)}</span>
                            </div>
                            <div className="flex justify-between items-center px-4 py-2.5 text-sm">
                                <span className="text-gray-800">Professional Tax</span>
                                <span className="font-semibold text-gray-800">{formatINR(payrollData.pr_professional_tax)}</span>
                            </div>
                            <div className="flex justify-between items-center px-4 py-2.5 text-sm">
                                <span className="text-gray-800">Income Tax</span>
                                <span className="font-semibold text-gray-800">{formatINR(payrollData.pr_income_tax)}</span>
                            </div>
                        </>
                    )}
                    {toNum(payrollData.pr_custom_deduction_amount) > 0 && (
                        <div className="flex justify-between items-center px-4 py-2.5 text-sm">
                            <span className="text-gray-800">Custom Deductions</span>
                            <span className="font-semibold text-rose-600">{formatINR(payrollData.pr_custom_deduction_amount)}</span>
                        </div>
                    )}
                    {includeAdvanceDeduction && toNum(payrollData.pr_advance_deduction) > 0 && (
                        <div className="flex justify-between items-center px-4 py-2.5 text-sm">
                            <span className="text-gray-800">Advance Deductions</span>
                            <span className="font-semibold text-rose-600">{formatINR(payrollData.pr_advance_deduction)}</span>
                        </div>
                    )}
                    {includeAdvanceDeduction && toNum(payrollData.pr_mess_fees) > 0 && (
                        <div className="flex justify-between items-center px-4 py-2.5 text-sm">
                            <span className="text-gray-800">Mess Fees</span>
                            <span className="font-semibold text-rose-600">{formatINR(payrollData.pr_mess_fees)}</span>
                        </div>
                    )}
                </div>
            </div>
            <div className="bg-[#fff1f2] px-4 py-3 flex justify-between items-center border-t-2 border-rose-200">
                <span className="text-base font-bold text-gray-900">Total Deductions</span>
                <span className="text-base sm:text-lg font-bold text-rose-600">{formatINR(displayTotalDeductions)}</span>
            </div>
        </div>
    );
}

interface NetSalaryCardProps {
    payrollData: PayrollDetails;
    displayGrossSalary: number;
    displayTotalDeductions: number;
    displayNetSalary: number;
    includeOT?: boolean;
}

function NetSalaryCard({
    payrollData,
    displayGrossSalary,
    displayTotalDeductions,
    displayNetSalary,
    includeOT = true,
}: NetSalaryCardProps) {
    const totalWorkingDays = toNum(payrollData.pr_total_working_days);
    const presentDays = toNum(payrollData.pr_present_days);
    const isHourly = payrollData.pr_payroll_type === 'HOURLY' || (payrollData as any).pr_salary_type === 'HOURLY';
    const hourlyRate = toNum(payrollData.pr_hourly_rate) || (toNum(payrollData.pr_ctc_monthly) > 0 ? Math.round((toNum(payrollData.pr_ctc_monthly) / (30 * 8)) * 100) / 100 : 0);
    const otHours = toNum(payrollData.pr_ot_hours);
    const otAmount = includeOT ? toNum(payrollData.pr_ot_amount) : 0;
    const rawWorkHours = toNum(payrollData.pr_total_work_hours) || (hourlyRate > 0 && toNum(payrollData.pr_basic_salary) > 0 ? Math.round((toNum(payrollData.pr_basic_salary) / hourlyRate) * 100) / 100 : 0);
    const regularWorkHours = otHours > 0 ? Math.max(0, Math.round((rawWorkHours - otHours) * 100) / 100) : rawWorkHours;
    const displayWorkHours = isHourly && !includeOT && otHours > 0 ? regularWorkHours : rawWorkHours;

    let attendanceText = '';
    if (isHourly && displayWorkHours > 0) {
        if (!includeOT) {
            attendanceText = ` (${displayWorkHours} regular work hours @ ₹${hourlyRate > 0 ? hourlyRate.toFixed(2) : '0.00'}/hr)`;
        } else if (otHours > 0) {
            attendanceText = ` (${displayWorkHours} total clocked hrs: ${regularWorkHours} shift + ${otHours} OT hrs @ ₹${hourlyRate > 0 ? hourlyRate.toFixed(2) : '0.00'}/hr base)`;
        } else {
            attendanceText = ` (${displayWorkHours} work hours @ ₹${hourlyRate > 0 ? hourlyRate.toFixed(2) : '0.00'}/hr)`;
        }
    } else if (totalWorkingDays > 0) {
        const pct = ((presentDays / totalWorkingDays) * 100).toFixed(2);
        attendanceText = ` (${pct}% attendance)`;
    }

    const ctcMonthly = toNum(payrollData.pr_ctc_monthly);
    const dailyRate = toNum(payrollData.pr_daily_gross_rate) || toNum(payrollData.pr_daily_rate) || (totalWorkingDays > 0 && ctcMonthly > 0 ? Math.round((ctcMonthly / totalWorkingDays) * 100) / 100 : 0);
    const splitAmount = toNum(payrollData.pr_split_amount);
    const netSalaryVal = toNum(displayNetSalary);
    const bankTransferAmount = Math.max(0, netSalaryVal - splitAmount);

    return (
        <div className="bg-[#f0fdf4] rounded-xl border border-emerald-300 p-5 shadow-sm">
            <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-5">
                {/* Left Side: Net Payable */}
                <div className="flex items-start gap-4 shrink-0">
                    <div className="p-3 bg-white rounded-xl border border-emerald-200 text-emerald-600 flex-shrink-0 shadow-xs">
                        <Wallet className="w-8 h-8 text-emerald-600" />
                    </div>
                    <div>
                        <div className="flex items-baseline gap-3 flex-wrap">
                            <span className="text-lg font-bold text-gray-900">Net Payable</span>
                            <span className="text-2xl sm:text-3xl font-extrabold text-emerald-600">
                                {formatINR(netSalaryVal)}
                            </span>
                        </div>
                        <p className="text-xs sm:text-sm text-gray-600 mt-1 font-medium">
                            ({numberToIndianWords(netSalaryVal)})
                        </p>
                        <div className="text-xs text-gray-500 mt-2">
                            Based on {presentDays} present days
                            {attendanceText}
                        </div>
                    </div>
                </div>

                {/* Middle: Formula Breakdown on Same Line */}
                <div className="flex items-center">
                    <NetSalaryFormulaStrip
                        grossSalary={displayGrossSalary}
                        totalDeductions={displayTotalDeductions}
                        otAmount={otAmount}
                        netSalary={netSalaryVal}
                        netLabel="Net Payable"
                        useIndianFormat
                    />
                </div>

                {/* Vertical Divider */}
                <div className="hidden xl:block w-px bg-emerald-200 self-stretch my-1"></div>

                {/* Right Side: CTC */}
                <div className="flex items-start gap-3 pl-0 xl:pl-2 justify-start xl:justify-end shrink-0">
                    <div className="p-2.5 bg-white rounded-lg border border-gray-200 text-gray-700 flex-shrink-0 shadow-xs">
                        <Calendar className="w-6 h-6 text-gray-700" />
                    </div>
                    <div>
                        <p className="text-xs text-gray-500 font-medium">
                            {isHourly ? 'CTC (Monthly - 240 hrs)' : 'CTC (Monthly)'}
                        </p>
                        <p className="text-xl font-bold text-gray-900 mt-0.5">
                            {formatINR(ctcMonthly > 0 ? ctcMonthly : hourlyRate * 30 * 8)}
                        </p>
                        <p className="text-xs text-gray-500 mt-0.5">
                            {isHourly && hourlyRate > 0 ? (
                                <span>Hourly Rate: <strong>₹ {hourlyRate.toFixed(2)}/hr</strong></span>
                            ) : dailyRate > 0 ? (
                                <span>Per Day: <strong>₹ {dailyRate.toFixed(2)}/day</strong></span>
                            ) : (
                                <span>(Cost to Company)</span>
                            )}
                        </p>
                    </div>
                </div>
            </div>

            {splitAmount > 0 && (
                <div className="border-t border-emerald-200 pt-3 mt-4 grid grid-cols-2 gap-4">
                    <div>
                        <div className="text-xs text-gray-600">Split Amount (Cash/Other)</div>
                        <div className="text-base font-bold text-amber-600">{formatINR(splitAmount)}</div>
                    </div>
                    <div className="text-right">
                        <div className="text-xs text-gray-600">Bank Transfer Amount</div>
                        <div className="text-base font-bold text-blue-600">{formatINR(bankTransferAmount)}</div>
                    </div>
                </div>
            )}
        </div>
    );
}

function EmployerContributionsCard({ payrollData }: { payrollData: PayrollDetails }) {
    return (
        <div className="bg-white rounded-lg border border-gray-200 overflow-hidden shadow-sm">
            <div className="bg-slate-100/90 text-gray-800 px-4 py-2.5 font-semibold text-sm flex items-center gap-2 border-b border-gray-200">
                <Users className="w-5 h-5 text-gray-700" />
                <span>Employer Contributions</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-gray-200 p-4">
                <div className="px-4 py-2">
                    <p className="text-xs text-gray-500 font-medium">PF (Employer)</p>
                    <p className="text-base font-bold text-gray-900 mt-1">{formatINR(payrollData.pr_pf_employer)}</p>
                </div>
                <div className="px-4 py-2">
                    <p className="text-xs text-gray-500 font-medium">ESI (Employer)</p>
                    <p className="text-base font-bold text-gray-900 mt-1">{formatINR(payrollData.pr_esi_employer)}</p>
                </div>
            </div>
        </div>
    );
}

export default function PayrollViewPage() {
    const router = useRouter();
    const params = useParams();
    const searchParams = useSearchParams();
    const { hasPermission } = usePermissions();
    const employeeId = params?.employeeId as string;
    const month = searchParams?.get('month') || '';

    const [loading, setLoading] = useState(true);
    const [payrollData, setPayrollData] = useState<PayrollDetails | null>(null);
    const [dailyRecords, setDailyRecords] = useState<any[]>([]);
    const [exporting, setExporting] = useState(false);
    const [selectedMonthsCount, setSelectedMonthsCount] = useState<number>(1);
    const [includeAdvanceGiven, setIncludeAdvanceGiven] = useState(
        searchParams?.get('includeAdvanceGiven') !== null
            ? searchParams.get('includeAdvanceGiven') !== 'false'
            : true
    );
    const [includeAdvanceDeduction, setIncludeAdvanceDeduction] = useState(
        searchParams?.get('includeAdvanceDeduction') !== null
            ? searchParams.get('includeAdvanceDeduction') !== 'false'
            : true
    );
    const [includeOT, setIncludeOT] = useState(
        searchParams?.get('includeOT') !== null
            ? searchParams.get('includeOT') !== 'false'
            : true
    );

    // Message popup state
    const [message, setMessage] = useState('');
    const [messageType, setMessageType] = useState<'success' | 'error' | 'info'>('info');
    const [showPopup, setShowPopup] = useState(false);

    const showMessage = (msg: string, type: 'success' | 'error' | 'info' = 'info') => {
        setMessage(msg);
        setMessageType(type);
        setShowPopup(true);
        const timeoutMs = type === 'error' ? 7000 : 5000;
        setTimeout(() => setShowPopup(false), timeoutMs);
    };

    const fetchPayrollDetails = async () => {
        try {
            setLoading(true);
            const response = await authenticatedFetch(`/api/payroll/details?employeeId=${employeeId}&month=${month}`);
            const result = await response.json();
            if (result.success) {
                setPayrollData(result.data);
                // Fetch daily attendance breakdown for the selected month/range
                try {
                    let fromDate = '';
                    let toDate = '';
                    if (month.includes(' to ')) {
                        const [s, e] = month.split(' to ').map((v: string) => v.trim());
                        fromDate = s;
                        toDate = e;
                    } else if (/^\d{4}-\d{2}$/.test(month)) {
                        const [y, m] = month.split('-').map(Number);
                        const lastDay = new Date(y, m, 0).getDate();
                        fromDate = `${month}-01`;
                        toDate = `${month}-${String(lastDay).padStart(2, '0')}`;
                    }
                    if (fromDate && toDate) {
                        const attEmpId = result.data?.pr_employee_id || employeeId;
                        const attRes = await authenticatedFetch(
                            `/api/attendance?employeeId=${encodeURIComponent(String(attEmpId))}&startDate=${fromDate}&endDate=${toDate}`
                        );
                        if (attRes.ok) {
                            const attJson = await attRes.json();
                            let rows = Array.isArray(attJson) ? attJson : (attJson.records || attJson.data || attJson.attendance || []);
                            if (rows.length === 0 && String(employeeId) !== String(attEmpId)) {
                                const fallbackRes = await authenticatedFetch(
                                    `/api/attendance?employeeId=${encodeURIComponent(String(employeeId))}&startDate=${fromDate}&endDate=${toDate}`
                                );
                                if (fallbackRes.ok) {
                                    const fallbackJson = await fallbackRes.json();
                                    rows = Array.isArray(fallbackJson) ? fallbackJson : (fallbackJson.records || fallbackJson.data || fallbackJson.attendance || []);
                                }
                            }
                            setDailyRecords(rows);
                        }
                    }
                } catch {
                    // Non-fatal: daily breakdown grid falls back to '-' if attendance fetch fails
                }
            } else {
                showMessage(result.message || 'Payroll not found', 'error');
            }
        } catch (error: any) {
            console.error('Error fetching payroll details:', error);
            showMessage('Error loading payroll details: ' + error.message, 'error');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        if (employeeId && month) {
            void fetchPayrollDetails();
        }
    }, [employeeId, month]);

    const handleDownloadPDF = async (monthsCount: number = selectedMonthsCount) => {
        if (!payrollData) return;
        try {
            setExporting(true);
            const queryParams = new URLSearchParams({
                month,
                months: String(monthsCount),
                type: monthsCount > 1 ? 'multi' : 'single',
                includeAdvanceGiven: String(includeAdvanceGiven),
                includeAdvanceDeduction: String(includeAdvanceDeduction),
                includeOT: String(includeOT),
            });
            const response = await authenticatedFetch(`/api/payroll/report/${employeeId}?${queryParams.toString()}`);
            if (response.ok) {
                const blob = await response.blob();
                const url = window.URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                const empIdVal = (payrollData as any).raw_employee_id || payrollData.pr_employee_id;
                const empNameVal = formatEmployeeName(payrollData.pr_first_name, payrollData.pr_middle_name, payrollData.pr_last_name).replace(/\s+/g, '_');
                a.download = `Payslip_${empIdVal}${empNameVal ? '_' + empNameVal : ''}_${monthsCount}M_${month}.pdf`;
                document.body.appendChild(a);
                a.click();
                window.URL.revokeObjectURL(url);
                a.remove();
                showMessage(`${monthsCount} Month(s) Payslip PDF downloaded successfully`, 'success');
            } else {
                let errMessage = 'Failed to generate PDF';
                try {
                    const errData = await response.json();
                    if (errData && errData.message) errMessage = errData.message;
                } catch (_) {}
                showMessage(errMessage, 'error');
            }
        } catch (error: any) {
            console.error('Error downloading PDF:', error);
            showMessage('Error downloading PDF: ' + error.message, 'error');
        } finally {
            setExporting(false);
        }
    };

    const advancePaymentDeduction = !includeAdvanceGiven ? toNum(payrollData?.pr_advance_payment) : 0;
    const dispOtAmount = includeOT ? toNum(payrollData?.pr_ot_amount) : 0;
    const dispLopDeduction = toNum(payrollData?.effective_lop_deduction ?? payrollData?.pr_lop_deduction);

    const displayGrossSalary = payrollData
        ? (payrollData.fixed_gross_salary !== undefined
            ? Math.max(0, Math.round((toNum(payrollData.fixed_gross_salary) - advancePaymentDeduction) * 100) / 100)
            : Math.max(0, Math.round((toNum(payrollData.pr_gross_salary) - toNum(payrollData.pr_ot_amount) - advancePaymentDeduction) * 100) / 100))
        : 0;

    let displayTotalDeductions = 0;
    if (payrollData) {
        const baseWithLop = payrollData.display_total_deductions !== undefined
            ? toNum(payrollData.display_total_deductions)
            : Math.round((toNum(payrollData.pr_total_deductions) + dispLopDeduction) * 100) / 100;
        if (includeAdvanceDeduction) {
            displayTotalDeductions = baseWithLop;
        } else {
            const advDed = toNum(payrollData.pr_advance_deduction);
            const messFees = toNum(payrollData.pr_mess_fees);
            displayTotalDeductions = Math.max(0, Math.round((baseWithLop - advDed - messFees) * 100) / 100);
        }
    }

    const rawDisplayNetSalary = Math.max(0, Math.round((displayGrossSalary - displayTotalDeductions + dispOtAmount) * 100) / 100);
    const displayNetSalary = applyNetPayableRounding(rawDisplayNetSalary, payrollData?.pr_net_payable_rounding);

    if (!hasPermission('PAYROLL', 'view')) {
        return (
            <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
                <div className="bg-white p-8 rounded-2xl shadow-xl max-w-md w-full text-center">
                    <div className="w-16 h-16 bg-red-100 text-red-500 rounded-full flex items-center justify-center mx-auto mb-4">
                        <svg aria-hidden="true" className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                        </svg>
                    </div>
                    <h2 className="text-2xl font-bold text-gray-800 mb-2">Access Denied</h2>
                    <p className="text-gray-600 mb-6">You do not have permission to view payroll details.</p>
                    <button
                        type="button"
                        onClick={() => router.back()}
                        className="bg-purple-600 text-white px-6 py-2 rounded-lg font-medium hover:bg-purple-700 transition-colors cursor-pointer"
                    >
                        Go Back
                    </button>
                </div>
            </div>
        );
    }

    const renderMainContent = () => {
        if (loading) {
            return (
                <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-8 text-center text-gray-500">
                    Loading payroll details...
                </div>
            );
        }
        if (!payrollData) {
            return (
                <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-8 text-center text-gray-500">
                    Payroll not found for this employee and month.
                </div>
            );
        }
        return (
            <div className="space-y-6">
                <PayrollOptionsCard
                    includeOT={includeOT}
                    setIncludeOT={setIncludeOT}
                    includeAdvanceGiven={includeAdvanceGiven}
                    setIncludeAdvanceGiven={setIncludeAdvanceGiven}
                    includeAdvanceDeduction={includeAdvanceDeduction}
                    setIncludeAdvanceDeduction={setIncludeAdvanceDeduction}
                />
                <EmployeeInfoCard payrollData={payrollData} />
                <AttendanceSummaryCard payrollData={payrollData} month={month} includeOT={includeOT} dailyRecords={dailyRecords} />
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
                    <EarningsCard
                        payrollData={payrollData}
                        includeOT={includeOT}
                        includeAdvanceGiven={includeAdvanceGiven}
                        displayGrossSalary={displayGrossSalary}
                    />
                    <DeductionsCard
                        payrollData={payrollData}
                        includeAdvanceDeduction={includeAdvanceDeduction}
                        displayTotalDeductions={displayTotalDeductions}
                        dispLopDeduction={dispLopDeduction}
                    />
                </div>
                <OvertimeSectionCard payrollData={payrollData} includeOT={includeOT} />
                <NetSalaryCard
                    payrollData={payrollData}
                    displayGrossSalary={displayGrossSalary}
                    displayTotalDeductions={displayTotalDeductions}
                    displayNetSalary={displayNetSalary}
                    includeOT={includeOT}
                />
                <EmployerContributionsCard payrollData={payrollData} />
            </div>
        );
    };

    return (
        <div className="p-6 bg-gray-50 min-h-screen">
            <div className="w-full">
                {/* Header */}
                <div className="flex items-center justify-between mb-6">
                    <div>
                        <h1 className="text-2xl font-semibold text-gray-800">Payroll Details</h1>
                        <p className="text-sm text-gray-600 mt-1">
                            {payrollData && `${formatEmployeeName(payrollData.pr_first_name, payrollData.pr_middle_name, payrollData.pr_last_name)} - ${formatMonth(month)}`}
                        </p>
                    </div>
                    <div className="flex items-center gap-3">
                        <div className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-lg border border-purple-200 shadow-sm">
                            <label htmlFor="period-months-select" className="text-xs font-semibold text-gray-600 uppercase tracking-wider">
                                Period:
                            </label>
                            <select
                                id="period-months-select"
                                value={selectedMonthsCount}
                                onChange={(e) => setSelectedMonthsCount(Number(e.target.value))}
                                className="text-xs bg-purple-50 font-bold text-purple-900 border border-purple-300 rounded px-2 py-1 focus:outline-none cursor-pointer"
                            >
                                <option value={1}>1 Month</option>
                                <option value={2}>2 Months</option>
                                <option value={3}>3 Months</option>
                                <option value={6}>6 Months</option>
                                <option value={12}>12 Months</option>
                            </select>
                        </div>
                        <button
                            type="button"
                            onClick={() => handleDownloadPDF(selectedMonthsCount)}
                            disabled={exporting || !payrollData}
                            className="inline-flex items-center px-4 py-2 text-sm bg-purple-600 text-white font-semibold rounded-lg hover:bg-purple-700 disabled:opacity-50 transition-all shadow-sm cursor-pointer"
                        >
                            {exporting ? (
                                <>
                                    <svg aria-hidden="true" className="animate-spin -ml-1 mr-2 h-4 w-4 text-white" fill="none" viewBox="0 0 24 24">
                                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                                    </svg>
                                    Generating...
                                </>
                            ) : (
                                <>
                                    <svg aria-hidden="true" className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M9 19l3 3m0 0l3-3m-3 3V10" />
                                    </svg>
                                    Download {selectedMonthsCount} Month{selectedMonthsCount > 1 ? 's' : ''} Payslip
                                </>
                            )}
                        </button>
                        {payrollData?.allPayrolls && payrollData.allPayrolls.length > 1 && (
                            <div className="flex items-center gap-2 mr-2">
                                <label htmlFor="switch-period-select" className="text-xs font-semibold text-gray-500 uppercase tracking-wider">
                                    {payrollData.pr_payroll_month?.includes(' to ') ? 'Switch Week:' : 'Switch Month:'}
                                </label>
                                <select
                                    id="switch-period-select"
                                    value={payrollData.pr_payroll_month}
                                    onChange={(e) => router.push(`/payroll/view/${employeeId}?month=${encodeURIComponent(e.target.value)}`)}
                                    className="px-3 py-2 text-sm bg-white border-2 border-purple-300 rounded-lg shadow-sm font-bold text-purple-900 focus:outline-none focus:ring-2 focus:ring-purple-500 cursor-pointer"
                                >
                                    {payrollData.allPayrolls.map((p) => (
                                        <option key={p.payroll_id} value={p.payroll_month}>
                                            {formatMonth(p.payroll_month)} (₹.{Number(p.net_salary || 0).toLocaleString('en-IN')})
                                        </option>
                                    ))}
                                </select>
                            </div>
                        )}
                        <button
                            type="button"
                            onClick={() => router.back()}
                            className="px-4 py-2 text-sm bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300 font-medium cursor-pointer"
                        >
                            Back to Payroll
                        </button>
                    </div>
                </div>

                {/* Desktop App Popup Notification */}
                <NotificationPopup
                    show={showPopup}
                    message={message}
                    type={messageType}
                    onClose={() => setShowPopup(false)}
                />

                {renderMainContent()}
            </div>
        </div>
    );
}
