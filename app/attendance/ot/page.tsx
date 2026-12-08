'use client';

import { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Employee } from '@/lib/types';
import { fetchWithCache, clearApiCache } from '@/lib/apiCache';
import { useModal } from '@/components/ModalProvider';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from "@/app/utils/authHelper";
import { matchesEmployeeFilter, getEmployeeDisplayName } from '@/lib/utils/employeeFilter';
import { calculateOT, formatHoursToHM } from '@/lib/centralized-ot-calculator';



export default function OTHoursPage() {
    const { hasPermission } = usePermissions();
    const { showAlert } = useModal();
    const router = useRouter();


    const [employees, setEmployees] = useState<Employee[]>([]);
    const [companies, setCompanies] = useState<any[]>([]); // Added companies state
    const [selectedCompanyId, setSelectedCompanyId] = useState(''); // Added selectedCompanyId state
    const [selectedEmployeeId, setSelectedEmployeeId] = useState('');
    const [employeeSearch, setEmployeeSearch] = useState('');
    const [showSuggestions, setShowSuggestions] = useState(false);

    const [selectedMonth, setSelectedMonth] = useState(() => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    });

    const [attendanceData, setAttendanceData] = useState<any[]>([]);
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState<string | null>(null);

    useEffect(() => {
        fetchEmployees();
        fetchCompanies(); // Fetch companies on mount
    }, []);

    // Fetched manually via Apply Filters
    /*
    useEffect(() => {
        if (selectedEmployeeId && selectedMonth) {
            fetchAttendance();
        } else {
            setAttendanceData([]);
        }
    }, [selectedEmployeeId, selectedMonth]);
    */

    const fetchCompanies = async () => {
        try {
            const result = await fetchWithCache('/api/company');
            if (result && result.success) {
                const companyList = Array.isArray(result.data) ? result.data : [];
                setCompanies(companyList);
                if (companyList.length > 0 && !selectedCompanyId) {
                    setSelectedCompanyId(String(companyList[0].pr_company_id));
                }
            }
        } catch (error) {
            console.error('Failed to fetch companies:', error);
        }
    };

    const fetchEmployees = async (forceRefresh = false) => {
        try {
            const result = await fetchWithCache('/api/salary', forceRefresh); // Using cached employees
            if (result && result.success) {
                setEmployees(Array.isArray(result.data) ? result.data : []);
            }
        } catch (error) {
            console.error('Failed to fetch employees:', error);
        }
    };

    const fetchAttendance = async () => {
        let emp = employees.find(e => String(e.pr_employee_id) === String(selectedEmployeeId) || String(e.id) === String(selectedEmployeeId));
        if (emp && emp.pr_ot_applicable !== 'YES') {
            // Re-fetch fresh employee data to ensure we aren't using a stale cached status
            try {
                const refreshed = await fetchWithCache('/api/salary', true);
                if (refreshed && refreshed.success && Array.isArray(refreshed.data)) {
                    setEmployees(refreshed.data);
                    emp = refreshed.data.find((e: any) => String(e.pr_employee_id) === String(selectedEmployeeId) || String(e.id) === String(selectedEmployeeId));
                }
            } catch (_) {}
        }
        if (emp && emp.pr_ot_applicable !== 'YES') {
            await showAlert('OT is not assigned to the employee', 'info', 'OT Notice');
            setAttendanceData([]);
            return;
        }
        setLoading(true);
        try {
            const response = await authenticatedFetch(`/api/attendance/ot?employeeId=${selectedEmployeeId}&month=${selectedMonth}`);
            const result = await response.json();
            if (result.success) {
                if (result.otGiven === false) {
                    await showAlert('OT is not assigned to the employee', 'info', 'OT Notice');
                    setAttendanceData([]);
                } else {
                    setAttendanceData(Array.isArray(result.data) ? result.data : []);
                }
            } else if (result.isWarning) {
                await showAlert(result.message || 'OT is not assigned to the employee', 'info', 'OT Notice');
                setAttendanceData([]);
            }
        } catch (error) {
            console.error('Failed to fetch attendance:', error);
        } finally {
            setLoading(false);
        }
    };

    const handleOTChange = async (date: string, hours: number) => {
        let emp = employees.find(e => String(e.pr_employee_id) === String(selectedEmployeeId) || String(e.id) === String(selectedEmployeeId));
        if (emp && emp.pr_ot_applicable !== 'YES') {
            try {
                const refreshed = await fetchWithCache('/api/salary', true);
                if (refreshed && refreshed.success && Array.isArray(refreshed.data)) {
                    setEmployees(refreshed.data);
                    emp = refreshed.data.find((e: any) => String(e.pr_employee_id) === String(selectedEmployeeId) || String(e.id) === String(selectedEmployeeId));
                }
            } catch (_) {}
        }
        if (emp && emp.pr_ot_applicable !== 'YES') {
            await showAlert('OT is not assigned to the employee', 'info', 'OT Notice');
            return;
        }
        setSaving(date);
        try {
            const response = await authenticatedFetch('/api/attendance/ot', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    employeeId: selectedEmployeeId,
                    attendanceDate: date,
                    overtimeHours: hours
                }),
            });
            const result = await response.json();
            if (result.success) {
                clearApiCache('/api/attendance');
                clearApiCache('/api/payroll');
                // Refresh data to get calculated amount from backend
                fetchAttendance();
            } else if (result.isWarning) {
                await showAlert(result.message || 'OT is not assigned to the employee', 'info', 'OT Notice');
            } else {
                await showAlert('Error: ' + result.message, 'error');
            }
        } catch (error) {
            console.error('Failed to save OT hours:', error);
            await showAlert('Failed to save OT hours', 'error');
        } finally {
            setSaving(null);
        }
    };

    const filteredEmployees = useMemo(() => {
        // First filter by company if selected
        let filtered = employees;
        if (selectedCompanyId) {
            filtered = filtered.filter((emp: any) => String(emp.pr_company_id) === String(selectedCompanyId));
        }

        if (!employeeSearch.trim()) return filtered;

        return filtered.filter((emp: Employee) => matchesEmployeeFilter(emp, employeeSearch));
    }, [employees, employeeSearch, selectedCompanyId]);

    const memoizedCompanyName = useMemo(() => {
        if (companies.length === 0) return 'Loading...';
        return companies.find(c => String(c.pr_company_id) === String(selectedCompanyId))?.pr_company_name || companies[0].pr_company_name;
    }, [companies, selectedCompanyId]);

    const memoizedSummary = useMemo(() => {
        const hasExactMinutes = attendanceData.some(curr => typeof curr.eligible_ot_minutes === 'number');
        const totalExactMinutes = hasExactMinutes
            ? attendanceData.reduce((acc, curr) => acc + (typeof curr.eligible_ot_minutes === 'number' ? curr.eligible_ot_minutes : Math.round((parseFloat(curr.pr_overtime_hours) || 0) * 60)), 0)
            : 0;

        const otEntries = attendanceData.map(curr => curr.pr_overtime_hours);
        const preEntries = attendanceData.map(curr => curr.pre_shift_ot_hours);
        const postEntries = attendanceData.map(curr => curr.post_shift_ot_hours);

        const otResult = calculateOT(otEntries, 0);
        const preResult = calculateOT(preEntries, 0);
        const postResult = calculateOT(postEntries, 0);

        const totalAmount = attendanceData.reduce((acc, curr) => acc + (parseFloat(curr.pr_total_ot_amount) || 0), 0);

        const summaryHours = hasExactMinutes ? Math.floor(totalExactMinutes / 60) : otResult.hours;
        const summaryMins = hasExactMinutes ? (totalExactMinutes % 60) : otResult.minutes;
        const summaryDisplay = hasExactMinutes
            ? `${summaryHours}h ${String(summaryMins).padStart(2, '0')}m`
            : otResult.display;

        return {
            totalEligibleHours: hasExactMinutes ? (totalExactMinutes / 60) : otResult.decimalHours,
            preShiftHours: preResult.decimalHours,
            postShiftHours: postResult.decimalHours,
            totalDisplay: summaryDisplay,
            totalAmount: totalAmount.toFixed(2)
        };
    }, [attendanceData]);

    const memoizedMonthYear = useMemo(() => {
        const parts = selectedMonth.split('-');
        return {
            year: parts[0],
            month: parseInt(parts[1])
        };
    }, [selectedMonth]);

    const memoizedTableRows = useMemo(() => {
        if (loading) {
            return (
                <tr>
                    <td colSpan={9} className="px-6 py-8 text-center text-gray-500">
                        <div className="flex items-center justify-center">
                            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600"></div>
                            <span className="ml-3">Loading attendance data...</span>
                        </div>
                    </td>
                </tr>
            );
        }

        if (attendanceData.length === 0) {
            return (
                <tr>
                    <td colSpan={9} className="px-6 py-8 text-center text-gray-500">
                        {selectedEmployeeId ? 'Click Apply Filters to view OT data for the selected period.' : 'Please select an employee and click Apply Filters.'}
                    </td>
                </tr>
            );
        }

        return attendanceData.map((row, idx) => {
            const dateStr = row.pr_attendance_date.split('T')[0];
            const isNotAssigned = row.is_ot_assigned === false || row.is_ot_assigned === 0 || row.pr_ot_applicable === 'NO' || row.ot_status === 'NOT_ASSIGNED';
            const otHoursVal = parseFloat(row.pr_overtime_hours || 0);

            return (
                <tr key={row.pr_attendance_id ? `ot-${row.pr_attendance_id}-${idx}` : `ot-row-${dateStr}-${idx}`} className="hover:bg-gray-50 transition-colors">
                    <td className="px-5 py-4 text-sm text-gray-700 font-medium">
                        {new Date(row.pr_attendance_date).toLocaleDateString('en-IN', {
                            day: '2-digit',
                            month: 'short',
                            year: 'numeric',
                            weekday: 'short'
                        })}
                    </td>
                    <td className="px-4 py-4 text-sm text-gray-600">{row.pr_check_in || '-'}</td>
                    <td className="px-4 py-4 text-sm text-gray-600">{row.pr_check_out || '-'}</td>
                    <td className="px-4 py-4 text-sm text-gray-600">{formatHoursToHM(row.pr_work_hours)}</td>
                    <td className="px-4 py-4 text-sm text-gray-600">
                        {parseFloat(row.pre_shift_ot_hours || 0) > 0 ? formatHoursToHM(row.pre_shift_ot_hours) : '-'}
                    </td>
                    <td className="px-4 py-4 text-sm text-gray-600">
                        {parseFloat(row.post_shift_ot_hours || 0) > 0 ? formatHoursToHM(row.post_shift_ot_hours) : '-'}
                    </td>
                    <td className="px-4 py-4">
                        <div className="flex flex-col">
                            {isNotAssigned ? (
                                <span className="text-xs text-gray-400 font-medium italic">NOT ASSIGNED</span>
                            ) : otHoursVal > 0 ? (
                                <>
                                    <span className="text-sm font-bold text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-100 w-fit">
                                        {formatHoursToHM(otHoursVal)}
                                    </span>
                                    {row.ot_message && (String(row.ot_message).toLowerCase().includes('capped') || String(row.ot_message).toLowerCase().includes('limit')) && (
                                        <span className="text-[10px] text-orange-600 font-medium mt-1 animate-pulse">
                                            ⚠️ {row.ot_message}
                                        </span>
                                    )}
                                </>
                            ) : (
                                <span className="text-xs font-mono text-gray-400">0.00 hrs</span>
                            )}
                        </div>
                    </td>
                    <td className="px-4 py-4 text-xs font-semibold">
                        {isNotAssigned ? (
                            <span className="px-2 py-0.5 rounded bg-gray-100 text-gray-500 border border-gray-200">NOT ASSIGNED</span>
                        ) : otHoursVal > 0 ? (
                            <span className="px-2 py-0.5 rounded bg-green-50 text-green-700 border border-green-200">ASSIGNED – OT HOURS</span>
                        ) : (
                            <span className="px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">ASSIGNED – 0 HOURS</span>
                        )}
                    </td>
                    <td className="px-5 py-4 text-sm font-medium text-emerald-600">
                        {isNotAssigned ? '-' : (row.pr_total_ot_amount ? `₹${parseFloat(row.pr_total_ot_amount).toFixed(2)}` : '₹0.00')}
                    </td>
                </tr>
            );
        });
    }, [attendanceData, loading, saving, selectedEmployeeId]);

    const handleCompanyChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
        setSelectedCompanyId(e.target.value);
        setSelectedEmployeeId(''); // Reset selected employee
        setEmployeeSearch(''); // Reset search text
        setAttendanceData([]); // Clear table
    };

    if (!hasPermission('OVERTIME_HOURS', 'view') && !hasPermission('ATTENDANCE', 'view')) {
        return (
            <div className="flex items-center justify-center min-h-screen bg-slate-50 p-6">
                <div className="text-center p-8 bg-white rounded-xl shadow-sm border border-gray-100 max-w-md">
                    <h2 className="text-xl font-bold text-gray-800 mb-2">Access Denied</h2>
                    <p className="text-gray-600">You do not have permission to view or manage OT entries.</p>
                </div>
            </div>
        );
    }

    return (
        <div id="main-content" className="min-h-screen bg-linear-to-br from-indigo-50 to-blue-100 p-8">
            <div className="w-full">
                <div className="bg-white rounded-2xl shadow-xl p-8">
                    <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-4 mb-8">
                        <div>
                            <h1 className="text-3xl font-bold text-gray-800">OT Hours Management</h1>
                            <p className="text-gray-500 mt-1">Manage overtime hours for employees</p>
                        </div>
                        <div className="inline-flex bg-gray-100 p-1 rounded-xl gap-1">
                            <Link
                                href="/manual_ot_entry"
                                className="px-4 py-2 rounded-lg text-sm font-bold text-gray-600 hover:text-gray-900 hover:bg-white/60 transition-all"
                            >
                                OT Entry
                            </Link>
                            <span className="px-4 py-2 rounded-lg text-sm font-bold bg-white text-indigo-600 shadow-sm">
                                Single Employee OT Entry
                            </span>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8">
                        {/* Selection Area */}
                        <div className="space-y-4">
                            {/* Company Selection */}
                            <div>
                                <label className="block text-sm font-semibold text-gray-800 mb-2">
                                    Company *
                                </label>
                                <div className="w-full px-4 py-2.5 bg-gray-50 border border-gray-300 rounded-lg text-sm font-semibold text-gray-700">
                                    {memoizedCompanyName}
                                </div>
                                <input type="hidden" value={selectedCompanyId} />
                            </div>

                            {/* Employee Selection */}
                            <div className="relative">
                                <label className="block text-sm font-medium text-gray-700 mb-2">
                                    Select Employee
                                </label>
                                <input
                                    type="text"
                                    value={employeeSearch}
                                    onChange={(e) => {
                                        setEmployeeSearch(e.target.value);
                                        setShowSuggestions(true);
                                        if (!e.target.value) setSelectedEmployeeId('');
                                    }}
                                    onClick={() => setShowSuggestions(true)}
                                    // Delay hiding suggestions to allow clicking on them
                                    onBlur={() => setTimeout(() => setShowSuggestions(false), 200)}
                                    placeholder="Type employee ID or name..."
                                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none transition-all text-gray-700"
                                />
                                {showSuggestions && filteredEmployees.length > 0 && (
                                    <div className="absolute z-10 w-full mt-1 bg-white border border-gray-300 rounded-lg shadow-lg max-h-60 overflow-auto">
                                        {Array.isArray(filteredEmployees) && filteredEmployees.map((emp) => (
                                            <div
                                                key={String(emp.id)}
                                                onClick={async () => {
                                                    if (emp.pr_ot_applicable !== 'YES') {
                                                        await showAlert('OT is not assigned to the employee', 'info', 'OT Notice');
                                                        setSelectedEmployeeId('');
                                                        setEmployeeSearch('');
                                                        setShowSuggestions(false);
                                                        setAttendanceData([]);
                                                        return;
                                                    }
                                                    setSelectedEmployeeId(String(emp.pr_employee_id));
                                                    setEmployeeSearch(`${emp.pr_employee_id} - ${getEmployeeDisplayName(emp)}`);
                                                    setShowSuggestions(false);
                                                }}
                                                className="px-4 py-2 hover:bg-indigo-50 cursor-pointer border-b border-gray-100 last:border-b-0 text-gray-700"
                                            >
                                                {emp.pr_employee_id} - {getEmployeeDisplayName(emp)}
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Month Selection - Custom Implementation for Cross-Browser Compatibility */}
                        <div className="grid grid-cols-2 gap-4 content-start">
                            <div className="col-span-2">
                                <label className="block text-sm font-medium text-gray-700 mb-2">
                                    Select Period
                                </label>
                            </div>
                            <div>
                                <select
                                    value={memoizedMonthYear.year}
                                    onChange={(e) => {
                                        const newYear = e.target.value;
                                        const month = selectedMonth.split('-')[1];
                                        setSelectedMonth(`${newYear}-${month}`);
                                    }}
                                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none transition-all text-gray-700 bg-white"
                                >
                                    {Array.from({ length: 51 }, (_, i) => 2000 + i).map(year => (
                                        <option key={year} value={year}>{year}</option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <select
                                    value={memoizedMonthYear.month}
                                    onChange={(e) => {
                                        const year = selectedMonth.split('-')[0];
                                        const newMonth = e.target.value.padStart(2, '0');
                                        setSelectedMonth(`${year}-${newMonth}`);
                                    }}
                                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none transition-all text-gray-700 bg-white"
                                >
                                    {[
                                        'January', 'February', 'March', 'April', 'May', 'June',
                                        'July', 'August', 'September', 'October', 'November', 'December'
                                    ].map((month, index) => (
                                        <option key={index} value={index + 1}>{month}</option>
                                    ))}
                                </select>
                            </div>

                            <div className="col-span-2 mt-4">
                                {(hasPermission('OVERTIME_HOURS', 'view') || hasPermission('ATTENDANCE', 'view')) ? (
                                    <button
                                        onClick={fetchAttendance}
                                        disabled={loading || !selectedEmployeeId || !selectedMonth}
                                        className="w-full px-6 py-2.5 bg-indigo-600 text-white rounded-xl font-bold hover:bg-indigo-700 transition-all shadow-md hover:shadow-lg disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                                    >
                                        {loading ? (
                                            <svg className="animate-spin h-4 w-4 text-white" fill="none" viewBox="0 0 24 24">
                                                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                                            </svg>
                                        ) : (
                                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                                            </svg>
                                        )}
                                        Apply Filters
                                    </button>
                                ) : (
                                    <div className="px-3 py-2 bg-red-50 text-red-600 border border-red-100 text-xs font-bold rounded-lg uppercase text-center">Read Only Access</div>
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Attendance/OT Table */}
                    <div className="overflow-x-auto border border-gray-200 rounded-xl">
                        <table className="w-full text-left border-collapse font-sans">
                            <thead>
                                <tr className="bg-gray-50 border-b border-gray-200">
                                    <th className="px-5 py-4 text-sm font-semibold text-gray-600 uppercase tracking-wider">Date</th>
                                    <th className="px-4 py-4 text-sm font-semibold text-gray-600 uppercase tracking-wider">Check In</th>
                                    <th className="px-4 py-4 text-sm font-semibold text-gray-600 uppercase tracking-wider">Check Out</th>
                                    <th className="px-4 py-4 text-sm font-semibold text-gray-600 uppercase tracking-wider">Work Hours</th>
                                    <th className="px-4 py-4 text-sm font-semibold text-gray-600 uppercase tracking-wider">Pre-Shift OT</th>
                                    <th className="px-4 py-4 text-sm font-semibold text-gray-600 uppercase tracking-wider">Post-Shift OT</th>
                                    <th className="px-4 py-4 text-sm font-semibold text-gray-600 uppercase tracking-wider">Total OT</th>
                                    <th className="px-4 py-4 text-sm font-semibold text-gray-600 uppercase tracking-wider">OT Status</th>
                                    <th className="px-5 py-4 text-sm font-semibold text-gray-600 uppercase tracking-wider">OT Amount</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-200">
                                {memoizedTableRows}
                            </tbody>
                        </table>
                    </div>

                    {/* Summary Card */}
                    {attendanceData.length > 0 && (
                        <div className="mt-8 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                            <div className="bg-indigo-50 rounded-xl p-5 border border-indigo-100">
                                <h3 className="text-indigo-900 font-bold text-sm">Total OT Hours</h3>
                                <p className="text-indigo-700 text-xs mb-2">Calculated Overtime</p>
                                <span className="text-2xl font-black text-indigo-600">
                                    {formatHoursToHM(memoizedSummary.totalEligibleHours)}
                                </span>
                            </div>
                            <div className="bg-purple-50 rounded-xl p-5 border border-purple-100">
                                <h3 className="text-purple-900 font-bold text-sm">Pre-Shift OT</h3>
                                <p className="text-purple-700 text-xs mb-2">Eligible Early Work</p>
                                <span className="text-2xl font-black text-purple-600">
                                    {formatHoursToHM(memoizedSummary.preShiftHours)}
                                </span>
                            </div>
                            <div className="bg-blue-50 rounded-xl p-5 border border-blue-100">
                                <h3 className="text-blue-900 font-bold text-sm">Post-Shift OT</h3>
                                <p className="text-blue-700 text-xs mb-2">Eligible Extra Work</p>
                                <span className="text-2xl font-black text-blue-600">
                                    {formatHoursToHM(memoizedSummary.postShiftHours)}
                                </span>
                            </div>
                            <div className="bg-emerald-50 rounded-xl p-5 border border-emerald-100">
                                <h3 className="text-emerald-900 font-bold text-sm">Total OT Amount</h3>
                                <p className="text-emerald-700 text-xs mb-2">Estimated Payout</p>
                                <span className="text-2xl font-black text-emerald-600">
                                    ₹{memoizedSummary.totalAmount}
                                </span>
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
