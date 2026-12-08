'use client';

import { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { getActiveCompany, setActiveCompany, resolveActiveCompany } from '@/app/utils/companyHelper';
import { fetchWithCache } from '@/lib/apiCache';
import { useModal } from '@/components/ModalProvider';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { matchesEmployeeFilter, formatEmployeeName } from '@/lib/utils/employeeFilter';

interface PayrollStats {
    totalEmployees: number;
    processedEmployees: number;
    pendingEmployees: number;
    totalPayrollAmount: number;
    totalDeductions: number;
    totalNetSalary: number;
}

interface EmployeePayrollStatus {
    id: number;
    pr_employee_id: number;
    pr_employee_code: string;
    pr_first_name: string;
    pr_middle_name?: string;
    pr_last_name: string;
    pr_company_id: number;
    pr_company_name?: string;
    pr_salary_type?: string;
    payrollType?: string;
    hasSalaryStructure: boolean;
    hasPayroll: boolean;
    payrollMonth?: string;
    netSalary?: number;
    status: 'processed' | 'pending' | 'no_structure';
}

const now = new Date();
const currentYear = now.getFullYear();
const currentMonth = now.getMonth() + 1;
// Only years up to current year
const YEAR_OPTIONS = Array.from({ length: Math.max(1, currentYear - 2020 + 1) }, (_, i) => currentYear - i);
const MONTH_OPTIONS = [
    { value: 1, label: 'January' },
    { value: 2, label: 'February' },
    { value: 3, label: 'March' },
    { value: 4, label: 'April' },
    { value: 5, label: 'May' },
    { value: 6, label: 'June' },
    { value: 7, label: 'July' },
    { value: 8, label: 'August' },
    { value: 9, label: 'September' },
    { value: 10, label: 'October' },
    { value: 11, label: 'November' },
    { value: 12, label: 'December' }
];


export default function PayrollPage() {
    const { hasPermission } = usePermissions();
    const router = useRouter();
    const { showConfirm, showAlert } = useModal();

    const [loading, setLoading] = useState(true);
    const [stats, setStats] = useState<PayrollStats>({
        totalEmployees: 0,
        processedEmployees: 0,
        pendingEmployees: 0,
        totalPayrollAmount: 0,
        totalDeductions: 0,
        totalNetSalary: 0
    });
    const [employees, setEmployees] = useState<EmployeePayrollStatus[]>([]);
    const [selectedYear, setSelectedYear] = useState(new Date().getFullYear());
    const [selectedMonth, setSelectedMonth] = useState(new Date().getMonth() + 1);
    const [selectedCompany, setSelectedCompany] = useState<string>(() => {
        if (typeof window !== 'undefined') {
            try {
                const cached = localStorage.getItem('sidebar-company-info');
                if (cached) {
                    const parsed = JSON.parse(cached);
                    if (parsed.pr_company_id) return String(parsed.pr_company_id);
                }
            } catch (e) {}
        }
        return '';
    });
    const [companies, setCompanies] = useState<any[]>(() => {
        if (typeof window !== 'undefined') {
            try {
                const cached = localStorage.getItem('sidebar-company-info');
                if (cached) {
                    const parsed = JSON.parse(cached);
                    return parsed.pr_company_id ? [parsed] : [];
                }
            } catch (e) {}
        }
        return [];
    });
    const [departments, setDepartments] = useState<any[]>([]);
    const [selectedDepartment, setSelectedDepartment] = useState('');
    const [subdepartments, setSubdepartments] = useState<any[]>([]);
    const [selectedSubdepartment, setSelectedSubdepartment] = useState('');
    const [searchTerm, setSearchTerm] = useState('');
    const [statusFilter, setStatusFilter] = useState<'all' | 'processed' | 'pending' | 'no_structure'>('all');
    const [salaryTypeFilter, setSalaryTypeFilter] = useState<'all' | 'MONTHLY' | 'WEEKLY' | 'DAILY' | 'HOURLY'>('all');
    const [selectedEmployees, setSelectedEmployees] = useState<Set<number>>(new Set());
    const [bulkProcessing, setBulkProcessing] = useState(false);
    const [deleting, setDeleting] = useState(false);

    // Message popup state
    const [message, setMessage] = useState('');
    const [messageType, setMessageType] = useState<'success' | 'error' | 'info'>('info');
    const [showPopup, setShowPopup] = useState(false);

    const showMessage = (msg: string, type: 'success' | 'error' | 'info' = 'info') => {
        setMessage(msg);
        setMessageType(type);
        setShowPopup(true);
        setTimeout(() => setShowPopup(false), type === 'error' ? 7000 : 5000);
    };

    useEffect(() => {
        fetchCompanies();

        const handleCompanySwitched = (e: any) => {
            const newId = e.detail?.id || e.detail?.pr_company_id;
            if (newId) {
                setSelectedCompany(String(newId));
            }
        };

        window.addEventListener('company-switched', handleCompanySwitched as EventListener);
        return () => window.removeEventListener('company-switched', handleCompanySwitched as EventListener);
    }, []);

    useEffect(() => {
        if (selectedYear > currentYear) {
            setSelectedYear(currentYear);
        }
        if (selectedYear === currentYear && selectedMonth > currentMonth) {
            setSelectedMonth(currentMonth);
        }
    }, [selectedYear]);

    useEffect(() => {
        if (selectedYear && selectedMonth) {
            fetchPayrollData();
        }
    }, [selectedYear, selectedMonth, selectedCompany, selectedDepartment, selectedSubdepartment]);

    useEffect(() => {
        if (selectedCompany) {
            fetchDepartments(selectedCompany);
            setSelectedDepartment('');
        }
    }, [selectedCompany]);

    useEffect(() => {
        if (selectedDepartment) {
            fetchWithCache(`/api/department-subcategory?department_id=${selectedDepartment}`)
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
        setSelectedSubdepartment('');
    }, [selectedDepartment]);

    const fetchCompanies = async () => {
        try {
            const result = await fetchWithCache('/api/company');
            if (result && result.success) {
                const fetchedCompanies = result.data || [];
                setCompanies(fetchedCompanies);
                if (fetchedCompanies.length > 0) {
                    const resolved = resolveActiveCompany(fetchedCompanies);
                    if (resolved) {
                        setSelectedCompany(String(resolved.pr_company_id));
                    }
                }
            }
        } catch (error) {
            console.error('Failed to fetch companies:', error);
        }
    };

    const fetchDepartments = async (companyId: string) => {
        try {
            const result = await fetchWithCache(`/api/department?companyId=${companyId}`);
            if (result && result.success) {
                setDepartments(result.data || []);
            }
        } catch (error) {
            console.error('Failed to fetch departments:', error);
        }
    };

    const fetchPayrollData = async () => {
        try {
            setLoading(true);
            const payrollMonth = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
            const companyParam = selectedCompany ? `&companyId=${selectedCompany}` : '';
            const departmentParam = selectedDepartment ? `&departmentId=${selectedDepartment}` : '';
            const subdepartmentParam = selectedSubdepartment ? `&subcategoryId=${selectedSubdepartment}` : '';

            const response = await authenticatedFetch(`/api/payroll/dashboard?month=${payrollMonth}${companyParam}${departmentParam}${subdepartmentParam}`);
            const result = await response.json();

            if (result.success) {
                setStats(result.data.stats || stats);
                setEmployees(result.data.employees || []);
            }
        } catch (error) {
            console.error('Failed to fetch payroll data:', error);
            showMessage('Failed to load payroll data', 'error');
        } finally {
            setLoading(false);
        }
    };

    const handleBulkCalculate = async () => {
        if (selectedYear > currentYear || (selectedYear === currentYear && selectedMonth > currentMonth)) {
            await showAlert('Cannot calculate payroll for future months. Future attendance is not available.', 'warning');
            return;
        }

        if (selectedEmployees.size === 0) {
            await showAlert('Please select at least one employee', 'warning');
            return;
        }

        // Check if any selected employee lacks a salary structure
        const selectedList = Array.from(selectedEmployees).map(id => employees.find(e => e.id === id)).filter(Boolean) as EmployeePayrollStatus[];
        const missingStructure = selectedList.filter(e => e.status === 'no_structure' || !e.hasSalaryStructure);

        if (missingStructure.length > 0) {
            const names = missingStructure.map(e => `${e.pr_employee_id || e.id} - ${formatEmployeeName(e.pr_first_name, e.pr_middle_name, e.pr_last_name)}`).join('\n');
            await showAlert(
                `Cannot calculate payroll for ${missingStructure.length} employee(s) without an active salary structure:\n\n${names}\n\nBiometric attendance and working hours are recorded, but salary amounts cannot be calculated without an active Salary Structure.\n\nPlease configure their salary structure first.`,
                'warning',
                'Missing Salary Structure'
            );
            return;
        }

        try {
            setBulkProcessing(true);
            const payrollMonth = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;

            const response = await authenticatedFetch('/api/payroll/bulk', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    employeeIds: Array.from(selectedEmployees),
                    year: selectedYear,
                    month: selectedMonth,
                    save: true
                })
            });

            const result = await response.json();
            if (result.success) {
                if (result.data?.failed > 0 && result.data?.errors?.length > 0) {
                    const structErrors = result.data.errors.filter((e: any) => e.error?.toLowerCase().includes('salary structure'));
                    if (structErrors.length > 0) {
                        const errList = structErrors.map((e: any) => {
                            const emp = employees.find(emp => emp.id === e.employeeId);
                            return emp ? `${emp.pr_employee_id || emp.id} - ${formatEmployeeName(emp.pr_first_name, emp.pr_middle_name, emp.pr_last_name)}` : `Employee ID ${e.employeeId}`;
                        }).join('\n');
                        await showAlert(
                            `Payroll calculation failed for ${structErrors.length} employee(s) due to missing salary structure:\n\n${errList}\n\nPlease configure their salary structure first.`,
                            'warning',
                            'Missing Salary Structure'
                        );
                    }
                }
                const processed = result.data?.processed ?? 0;
                showMessage(`Successfully processed payroll for ${processed} employees. Redirecting to consolidated slips...`, 'success');
                setSelectedEmployees(new Set());
                fetchPayrollData(); // Refresh data
                if (processed > 0) {
                    setTimeout(() => {
                        router.push(`/consolidated_salary_slip?month=${selectedMonth}&year=${selectedYear}&type=MONTHLY`);
                    }, 800);
                }
            } else {
                showMessage(result.message || 'Failed to process bulk payroll', 'error');
            }
        } catch (error: any) {
            console.error('Error processing bulk payroll:', error);
            showMessage('Error processing bulk payroll: ' + error.message, 'error');
        } finally {
            setBulkProcessing(false);
        }
    };


    const handleDeletePayroll = async (employeeId: number, month: string) => {
        if (!await showConfirm('Are you sure you want to delete this payroll record? This action cannot be undone.')) {
            return;
        }

        try {
            setDeleting(true);
            const response = await authenticatedFetch(`/api/payroll?employeeId=${employeeId}&payrollMonth=${month}`, {
                method: 'DELETE'
            });

            const result = await response.json();
            if (result.success) {
                showMessage('Payroll record deleted successfully', 'success');
                fetchPayrollData(); // Refresh data
            } else {
                showMessage(result.message || 'Failed to delete payroll record', 'error');
            }
        } catch (error: any) {
            console.error('Error deleting payroll:', error);
            showMessage('Error deleting payroll: ' + error.message, 'error');
        } finally {
            setDeleting(false);
        }
    };

    const handleBulkDelete = async () => {
        const processedSelected = employees.filter(emp =>
            selectedEmployees.has(emp.id) && emp.status === 'processed'
        );

        if (processedSelected.length === 0) {
            showMessage('Please select at least one processed payroll to delete', 'error');
            return;
        }

        if (!await showConfirm(`Are you sure you want to delete payroll records for ${processedSelected.length} employees?`)) {
            return;
        }

        try {
            setDeleting(true);
            const payrollMonth = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;

            const response = await authenticatedFetch('/api/payroll/bulk', {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    employeeIds: processedSelected.map(emp => emp.id),
                    month: payrollMonth
                })
            });

            const result = await response.json();
            if (result.success) {
                showMessage(`Successfully deleted ${result.data.deleted} payroll records`, 'success');
                setSelectedEmployees(new Set());
                fetchPayrollData(); // Refresh data
            } else {
                showMessage(result.message || 'Failed to delete bulk payroll', 'error');
            }
        } catch (error: any) {
            console.error('Error deleting bulk payroll:', error);
            showMessage('Error deleting bulk payroll: ' + error.message, 'error');
        } finally {
            setDeleting(false);
        }
    };

    const handleSelectAll = () => {
        const selectableEmployees = filteredEmployees.filter(emp => emp.status !== 'no_structure');

        if (selectedEmployees.size === selectableEmployees.length) {
            setSelectedEmployees(new Set());
        } else {
            setSelectedEmployees(new Set(selectableEmployees.map(emp => emp.id)));
        }
    };

    const handleToggleEmployee = (employeeId: number) => {
        const newSelected = new Set(selectedEmployees);
        if (newSelected.has(employeeId)) {
            newSelected.delete(employeeId);
        } else {
            newSelected.add(employeeId);
        }
        setSelectedEmployees(newSelected);
    };

    const filteredEmployees = useMemo(() => {
        // Deduplicate employees by id to prevent duplicate keys - O(N) approach
        const uniqueMap = new Map<number, EmployeePayrollStatus>();
        employees.forEach(emp => {
            if (!uniqueMap.has(emp.id)) {
                uniqueMap.set(emp.id, emp);
            }
        });
        const uniqueEmployees = Array.from(uniqueMap.values());

        return uniqueEmployees.filter(emp => {
            const matchesStatus = statusFilter === 'all' || emp.status === statusFilter;
            if (!matchesStatus) return false;

            const matchesCompany = !selectedCompany || emp.pr_company_id.toString() === selectedCompany;
            if (!matchesCompany) return false;

            if (salaryTypeFilter !== 'all') {
                const empSalType = (emp.pr_salary_type || '').toUpperCase();
                if (empSalType !== salaryTypeFilter) return false;
            }

            return matchesEmployeeFilter(emp, searchTerm);
        });
    }, [employees, searchTerm, statusFilter, salaryTypeFilter, selectedCompany]);

    // Memoized count of selectable employees (used in Select All button + header checkbox)
    const selectableEmployeeCount = useMemo(() =>
        filteredEmployees.filter(e => e.status !== 'no_structure').length,
        [filteredEmployees]
    );

    const memoizedCompanyName = useMemo(() => {
        if (companies.length === 0) return 'Loading...';
        return companies.find(c => String(c.pr_company_id) === String(selectedCompany))?.pr_company_name || 'All Companies';
    }, [companies, selectedCompany]);

    const memoizedTableRows = useMemo(() => filteredEmployees.map((employee, index) => (
        <tr key={`employee-${employee.id}-${index}`} className="hover:bg-gray-50">
            <td className="px-4 py-3 whitespace-nowrap border-r border-gray-200">
                {employee.status !== 'no_structure' && (
                    <input
                        type="checkbox"
                        checked={selectedEmployees.has(employee.id)}
                        onChange={() => handleToggleEmployee(employee.id)}
                        className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                    />
                )}
            </td>
            <td className="px-4 py-3 whitespace-nowrap border-r border-gray-200">
                <div className="text-sm font-medium text-gray-900">{employee.pr_employee_id || employee.id}</div>
                <div className="text-sm text-gray-500">
                    {formatEmployeeName(employee.pr_first_name, employee.pr_middle_name, employee.pr_last_name)}
                </div>
            </td>
            <td className="px-4 py-3 whitespace-nowrap text-sm text-gray-500 border-r border-gray-200">
                {employee.pr_company_name || 'N/A'}
            </td>
            <td className="px-4 py-3 whitespace-nowrap border-r border-gray-200">
                {employee.status === 'processed' ? (
                    <div className="flex items-center gap-2">
                        <span className="px-2 py-1 inline-flex text-xs leading-5 font-semibold rounded-full bg-green-100 text-green-800">
                            Processed
                        </span>
                        <div className="group relative">
                            <svg className="w-4 h-4 text-gray-400 hover:text-gray-600 cursor-help" fill="currentColor" viewBox="0 0 20 20">
                                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-8-3a1 1 0 00-.867.5 1 1 0 11-1.731-1A3 3 0 0113 8a3.001 3.001 0 01-2 2.83V11a1 1 0 11-2 0v-1a1 1 0 011-1 1 1 0 100-2zm0 8a1 1 0 100-2 1 1 0 000 2z" clipRule="evenodd" />
                            </svg>
                            <div className="absolute left-0 bottom-full mb-2 hidden group-hover:block w-64 p-2 bg-gray-800 text-white text-xs rounded-lg shadow-lg z-50 pointer-events-none">
                                Payroll has been calculated and saved for this employee for the selected month.
                            </div>
                        </div>
                    </div>
                ) : employee.status === 'pending' ? (
                    <div className="flex items-center gap-2">
                        <span className="px-2 py-1 inline-flex text-xs leading-5 font-semibold rounded-full bg-orange-100 text-orange-800">
                            Pending
                        </span>
                        <div className="group relative">
                            <svg className="w-4 h-4 text-gray-400 hover:text-gray-600 cursor-help" fill="currentColor" viewBox="0 0 20 20">
                                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-8-3a1 1 0 00-.867.5 1 1 0 11-1.731-1A3 3 0 0113 8a3.001 3.001 0 01-2 2.83V11a1 1 0 11-2 0v-1a1 1 0 011-1 1 1 0 100-2zm0 8a1 1 0 100-2 1 1 0 000 2z" clipRule="evenodd" />
                            </svg>
                            <div className="absolute left-0 bottom-full mb-2 hidden group-hover:block w-64 p-2 bg-gray-800 text-white text-xs rounded-lg shadow-lg z-50 pointer-events-none">
                                Employee has a salary structure but payroll has not been calculated yet for this month. Click Calculate to process.
                            </div>
                        </div>
                    </div>
                ) : (
                    <div className="flex items-center gap-2">
                        <span className="px-2 py-1 inline-flex text-xs leading-5 font-semibold rounded-full bg-red-100 text-red-800">
                            No Salary Structure
                        </span>
                        <div className="group relative">
                            <svg className="w-4 h-4 text-gray-400 hover:text-gray-600 cursor-help" fill="currentColor" viewBox="0 0 20 20">
                                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-8-3a1 1 0 00-.867.5 1 1 0 11-1.731-1A3 3 0 0113 8a3.001 3.001 0 01-2 2.83V11a1 1 0 11-2 0v-1a1 1 0 011-1 1 1 0 100-2zm0 8a1 1 0 100-2 1 1 0 000 2z" clipRule="evenodd" />
                            </svg>
                            <div className="absolute left-0 bottom-full mb-2 hidden group-hover:block w-64 p-2 bg-gray-800 text-white text-xs rounded-lg shadow-lg z-50 pointer-events-none">
                                Employee does not have a salary structure defined. Please create a salary structure first before calculating payroll.
                            </div>
                        </div>
                    </div>
                )}
            </td>
            <td className="px-4 py-3 whitespace-nowrap border-r border-gray-200">
                {employee.netSalary ? `₹${employee.netSalary.toLocaleString('en-IN', { maximumFractionDigits: 2 })}` : '-'}
            </td>
            <td className="px-4 py-3 whitespace-nowrap text-sm font-medium">
                <div className="flex items-center gap-3">
                        {employee.status === 'pending' || employee.status === 'no_structure' ? (
                            hasPermission('PAYROLL', 'create') ? (
                                employee.status === 'no_structure' || !employee.hasSalaryStructure ? (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const empCode = employee.pr_employee_id || employee.id;
                                            const empName = formatEmployeeName(employee.pr_first_name, employee.pr_middle_name, employee.pr_last_name);
                                            showAlert(
                                                `Employee ID ${empCode} (${empName}) does not have an active salary structure.\n\nBiometric attendance and working hours are synced, but payroll salary amounts cannot be calculated without configuring the salary structure first.\n\nPlease go to Salary -> Structure to set up their salary first.`,
                                                'warning',
                                                'Salary Structure Required'
                                            );
                                        }}
                                        className="text-amber-600 hover:text-amber-900 font-semibold text-xs px-2.5 py-1 bg-amber-50 hover:bg-amber-100 rounded border border-amber-200"
                                    >
                                        No Structure
                                    </button>
                                ) : employee.pr_salary_type === 'WEEKLY' ? (
                                    <Link
                                        href={`/payroll/salary-calculation?type=weekly&employeeId=${employee.id}`}
                                        className="text-purple-600 hover:text-purple-900"
                                    >
                                        Calculate (Weekly)
                                    </Link>
                                ) : employee.pr_salary_type === 'DAILY' ? (
                                    <Link
                                        href={`/payroll/salary-calculation?type=daily&employeeId=${employee.id}`}
                                        className="text-emerald-600 hover:text-emerald-900"
                                    >
                                        Calculate (Daily)
                                    </Link>
                                ) : employee.pr_salary_type === 'HOURLY' ? (
                                    <Link
                                        href={`/payroll/salary-calculation?type=hourly&employeeId=${employee.id}`}
                                        className="text-amber-600 hover:text-amber-900"
                                    >
                                        Calculate (Hourly)
                                    </Link>
                                ) : employee.pr_salary_type === 'MONTHLY' ? (
                                    <Link
                                        href={`/payroll/salary-calculation?type=monthly&employeeId=${employee.id}&year=${selectedYear}&month=${selectedMonth}`}
                                        className="text-blue-600 hover:text-blue-900"
                                    >
                                        Calculate
                                    </Link>
                                ) : (
                                    <span className="text-gray-400 text-xs font-medium">Unassigned</span>
                                )
                            ) : null
                    ) : (
                        <>
                            <Link
                                href={`/payroll/view/${employee.id}?month=${employee.payrollMonth}`}
                                className="text-green-600 hover:text-green-900"
                            >
                                View
                            </Link>
                            {(() => {
                                const pType = (employee.payrollType || employee.pr_salary_type || '').toUpperCase();
                                if (pType === 'HOURLY') {
                                    return <span className="px-1.5 py-0.5 text-[10px] bg-amber-100 text-amber-700 rounded-full font-semibold">Hourly</span>;
                                }
                                if (pType === 'DAILY') {
                                    return <span className="px-1.5 py-0.5 text-[10px] bg-emerald-100 text-emerald-700 rounded-full font-semibold">Daily</span>;
                                }
                                if (pType === 'WEEKLY' || (employee.payrollMonth && employee.payrollMonth.includes(' to '))) {
                                    return <span className="px-1.5 py-0.5 text-[10px] bg-purple-100 text-purple-700 rounded-full font-semibold">Weekly</span>;
                                }
                                return null;
                            })()}
                            {hasPermission('PAYROLL', 'delete') && (
                                <button
                                    onClick={() => handleDeletePayroll(employee.id, employee.payrollMonth || `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`)}
                                    disabled={deleting}
                                    className="p-1 px-2 text-orange-600 hover:bg-orange-50 rounded transition-colors disabled:text-gray-400 disabled:cursor-not-allowed"
                                    title="Delete Payroll Record"
                                >
                                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                    </svg>
                                </button>
                            )}
                        </>
                    )}
                </div>
            </td>
        </tr>
    )), [filteredEmployees, selectedEmployees, deleting, selectedYear, selectedMonth]);



    if (!hasPermission('PAYROLL', 'view')) {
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
                        <p className="text-gray-600">You don't have permission to view Payroll Records.</p>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div id="main-content" className="p-4 bg-gray-50 min-h-screen">
            <div className="w-full">
                {/* Header */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between mb-3 gap-3">
                    <div>
                        <h1 className="text-xl font-semibold text-gray-800">Payroll Management</h1>
                        <p className="text-xs text-gray-600 mt-0.5">Manage and process employee payroll</p>
                    </div>
                    <div className="flex flex-wrap gap-2 sm:gap-3">
                        {hasPermission('PAYROLL', 'view') && (
                            <Link
                                href="/consolidated_salary_slip"
                                className="px-4 py-2 text-sm text-green-600 hover:text-green-800 border border-green-300 rounded-lg hover:bg-green-50"
                            >
                                Consolidated Salary Slip
                            </Link>
                        )}
                        {hasPermission('PAYROLL', 'create') && (
                            <Link
                                href="/payroll/salary-calculation"
                                className="px-4 py-2 text-sm bg-purple-600 hover:bg-purple-700 text-white font-semibold rounded-lg shadow-sm flex items-center gap-1.5 transition"
                            >
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 7h6m0 10v-3m-3 3h.01M9 17h.01M9 14h.01M12 14h.01M15 11h.01M12 11h.01M9 11h.01M7 21h10a2 2 0 002-2V5a2 2 0 00-2-2H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
                                </svg>
                                <span>Salary Calculation</span>
                            </Link>
                        )}
                    </div>
                </div>

                {/* Desktop App Popup Notification */}
                {showPopup && message && (
                    <div className="fixed top-24 right-6 z-[9999] animate-slide-in">
                        <div className={`min-w-[400px] max-w-md rounded-lg shadow-2xl border-2 ${messageType === "error"
                            ? "bg-white border-red-500"
                            : messageType === "success"
                                ? "bg-white border-green-500"
                                : "bg-white border-blue-500"
                            }`}>
                            <div className="p-4">
                                <div className="flex items-start">
                                    <div className="flex-shrink-0">
                                        {messageType === "error" ? (
                                            <svg className="w-6 h-6 text-red-500" fill="currentColor" viewBox="0 0 20 20">
                                                <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                                            </svg>
                                        ) : messageType === "success" ? (
                                            <svg className="w-6 h-6 text-green-500" fill="currentColor" viewBox="0 0 20 20">
                                                <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                                            </svg>
                                        ) : (
                                            <svg className="w-6 h-6 text-blue-500" fill="currentColor" viewBox="0 0 20 20">
                                                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
                                            </svg>
                                        )}
                                    </div>
                                    <div className="ml-3 flex-1">
                                        <p className={`text-sm font-semibold ${messageType === "error"
                                            ? "text-red-800"
                                            : messageType === "success"
                                                ? "text-green-800"
                                                : "text-blue-800"
                                            }`}>
                                            {messageType === "error" ? "Error" : messageType === "success" ? "Success" : "Information"}
                                        </p>
                                        <p className="text-sm text-gray-700 mt-1">{message}</p>
                                    </div>
                                    <button
                                        onClick={() => setShowPopup(false)}
                                        className="ml-3 flex-shrink-0 text-gray-400 hover:text-gray-600"
                                    >
                                        <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
                                            <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                                        </svg>
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {/* Status Legend */}
                <div className="bg-blue-50 border border-blue-200 rounded-lg px-3.5 py-2.5 mb-4">
                    <h3 className="text-xs font-semibold text-blue-800 mb-1.5">Status Legend</h3>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs">
                        <div className="flex items-center gap-2">
                            <span className="px-2 py-0.5 inline-flex text-xs leading-4 font-semibold rounded-full bg-green-100 text-green-800">Processed</span>
                            <span className="text-gray-700">Payroll calculated and saved for this month</span>
                        </div>
                        <div className="flex items-center gap-2">
                            <span className="px-2 py-0.5 inline-flex text-xs leading-4 font-semibold rounded-full bg-orange-100 text-orange-800">Pending</span>
                            <span className="text-gray-700">Has salary structure, payroll not calculated yet</span>
                        </div>
                        <div className="flex items-center gap-2">
                            <span className="px-2 py-0.5 inline-flex text-xs leading-4 font-semibold rounded-full bg-red-100 text-red-800">No Salary Structure</span>
                            <span className="text-gray-700">No salary structure defined for employee</span>
                        </div>
                    </div>
                </div>

                {/* Filters */}
                <div className="bg-white rounded-lg shadow-sm border border-gray-200 px-4 py-4 mb-5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-12 gap-3">
                        {/* Company Filter - Read-only */}
                        <div className="md:col-span-2 xl:col-span-2">
                            <label className="block text-sm font-medium text-gray-700 mb-1.5">Company</label>
                            <div className="w-full px-2.5 py-2 border border-gray-300 rounded-lg bg-gray-50 font-semibold text-gray-700 text-sm truncate">
                                {memoizedCompanyName}
                            </div>
                            <input type="hidden" value={selectedCompany} />
                        </div>

                        {/* Department Filter */}
                        <div className="xl:col-span-2">
                            <label className="block text-sm font-medium text-gray-700 mb-1.5">Department</label>
                            <select
                                value={selectedDepartment}
                                onChange={(e) => setSelectedDepartment(e.target.value)}
                                disabled={!selectedCompany}
                                className="w-full px-2.5 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm disabled:bg-gray-50"
                            >
                                <option value="">All Departments</option>
                                {departments.map((dept) => (
                                    <option key={dept.pr_department_id} value={dept.pr_department_id}>
                                        {dept.pr_department_name}
                                    </option>
                                ))}
                            </select>
                        </div>

                        {/* Sub Department Filter */}
                        <div className="xl:col-span-2">
                            <label className="block text-sm font-medium text-gray-700 mb-1.5">Sub Department</label>
                            <select
                                value={selectedSubdepartment}
                                onChange={(e) => setSelectedSubdepartment(e.target.value)}
                                disabled={!selectedDepartment}
                                className="w-full px-2.5 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm disabled:bg-gray-50"
                            >
                                <option value="">All Sub Departments</option>
                                {subdepartments.map((sub) => (
                                    <option key={sub.pr_subcategory_id} value={sub.pr_subcategory_id}>
                                        {sub.pr_subcategory_name}
                                    </option>
                                ))}
                            </select>
                        </div>

                        {/* Year Selection */}
                        <div className="xl:col-span-1">
                            <label className="block text-sm font-medium text-gray-700 mb-1.5">Year</label>
                            <select
                                value={selectedYear}
                                onChange={(e) => setSelectedYear(parseInt(e.target.value))}
                                className="w-full px-2 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                            >
                                {YEAR_OPTIONS.map((year) => (
                                    <option key={year} value={year}>{year}</option>
                                ))}
                            </select>
                        </div>

                        {/* Month Selection */}
                        <div className="xl:col-span-1">
                            <label className="block text-sm font-medium text-gray-700 mb-1.5">Month</label>
                            <select
                                value={selectedMonth}
                                onChange={(e) => setSelectedMonth(parseInt(e.target.value))}
                                className="w-full px-2 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                            >
                                {MONTH_OPTIONS.map((month) => {
                                    const isFuture = selectedYear === currentYear && month.value > currentMonth;
                                    return (
                                        <option key={month.value} value={month.value} disabled={isFuture}>
                                            {month.label} {isFuture ? '(Future disabled)' : ''}
                                        </option>
                                    );
                                })}
                            </select>
                        </div>

                        {/* Status Filter */}
                        <div className="xl:col-span-1">
                            <label className="block text-sm font-medium text-gray-700 mb-1.5">Status</label>
                            <select
                                value={statusFilter}
                                onChange={(e) => setStatusFilter(e.target.value as any)}
                                className="w-full px-2 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                            >
                                <option value="all">All Status</option>
                                <option value="processed">Processed</option>
                                <option value="pending">Pending</option>
                                <option value="no_structure">No Salary Structure</option>
                            </select>
                        </div>

                        {/* Salary Type Filter */}
                        <div className="xl:col-span-1">
                            <label className="block text-sm font-medium text-gray-700 mb-1.5">Salary Type</label>
                            <select
                                value={salaryTypeFilter}
                                onChange={(e) => setSalaryTypeFilter(e.target.value as any)}
                                className="w-full px-2 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                            >
                                <option value="all">All Types</option>
                                <option value="MONTHLY">Monthly</option>
                                <option value="WEEKLY">Weekly</option>
                                <option value="DAILY">Daily</option>
                                <option value="HOURLY">Hourly</option>
                            </select>
                        </div>

                        {/* Search */}
                        <div className="md:col-span-2 xl:col-span-2">
                            <label className="block text-sm font-medium text-gray-700 mb-1.5">Search</label>
                            <input
                                type="text"
                                placeholder="Search by ID or name..."
                                value={searchTerm}
                                onChange={(e) => setSearchTerm(e.target.value)}
                                autoFocus
                                className="w-full px-2.5 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                            />
                        </div>
                    </div>
                </div>

                {/* Dashboard Stats */}
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
                    {/* Total Employees */}
                    <div
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                            setStatusFilter('all');
                            document.getElementById('employee-payroll-status')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                        }}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setStatusFilter('all');
                                document.getElementById('employee-payroll-status')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                            }
                        }}
                        title="Show all employees"
                        className={`bg-white rounded-lg shadow-sm border px-5 py-5 cursor-pointer transition-all hover:shadow-md ${
                            statusFilter === 'all'
                                ? 'border-blue-500 ring-2 ring-blue-100'
                                : 'border-gray-200 hover:border-blue-300'
                        }`}
                    >
                        <div className="flex items-center justify-between">
                            <div>
                                <p className="text-sm text-gray-600">Total Employees</p>
                                <p className="text-2xl font-bold text-gray-800 mt-1">{stats.totalEmployees}</p>
                            </div>
                            <div className="w-11 h-11 bg-blue-100 rounded-full flex items-center justify-center">
                                <svg className="w-6 h-6 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
                                </svg>
                            </div>
                        </div>
                    </div>

                    {/* Processed */}
                    <div
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                            setStatusFilter((prev) => (prev === 'processed' ? 'all' : 'processed'));
                            document.getElementById('employee-payroll-status')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                        }}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setStatusFilter((prev) => (prev === 'processed' ? 'all' : 'processed'));
                                document.getElementById('employee-payroll-status')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                            }
                        }}
                        title="Filter by processed employees"
                        className={`bg-white rounded-lg shadow-sm border px-5 py-5 cursor-pointer transition-all hover:shadow-md ${
                            statusFilter === 'processed'
                                ? 'border-green-500 ring-2 ring-green-100'
                                : 'border-gray-200 hover:border-green-300'
                        }`}
                    >
                        <div className="flex items-center justify-between">
                            <div>
                                <p className="text-sm text-gray-600">Processed</p>
                                <p className="text-2xl font-bold text-green-600 mt-1">{stats.processedEmployees}</p>
                            </div>
                            <div className="w-11 h-11 bg-green-100 rounded-full flex items-center justify-center">
                                <svg className="w-6 h-6 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                                </svg>
                            </div>
                        </div>
                    </div>

                    {/* Pending */}
                    <div
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                            setStatusFilter((prev) => (prev === 'pending' ? 'all' : 'pending'));
                            document.getElementById('employee-payroll-status')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                        }}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setStatusFilter((prev) => (prev === 'pending' ? 'all' : 'pending'));
                                document.getElementById('employee-payroll-status')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                            }
                        }}
                        title="Filter by pending employees"
                        className={`bg-white rounded-lg shadow-sm border px-5 py-5 cursor-pointer transition-all hover:shadow-md ${
                            statusFilter === 'pending'
                                ? 'border-orange-500 ring-2 ring-orange-100'
                                : 'border-gray-200 hover:border-orange-300'
                        }`}
                    >
                        <div className="flex items-center justify-between">
                            <div>
                                <p className="text-sm text-gray-600">Pending</p>
                                <p className="text-2xl font-bold text-orange-600 mt-1">{stats.pendingEmployees}</p>
                            </div>
                            <div className="w-11 h-11 bg-orange-100 rounded-full flex items-center justify-center">
                                <svg className="w-6 h-6 text-orange-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                                </svg>
                            </div>
                        </div>
                    </div>

                    {/* Total Net Salary */}
                    <div
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                            setStatusFilter('processed');
                            document.getElementById('employee-payroll-status')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                        }}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setStatusFilter('processed');
                                document.getElementById('employee-payroll-status')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                            }
                        }}
                        title="View processed employees with net salary"
                        className="bg-white rounded-lg shadow-sm border border-gray-200 hover:border-green-300 px-5 py-5 cursor-pointer transition-all hover:shadow-md"
                    >
                        <div className="flex items-center justify-between">
                            <div>
                                <p className="text-sm text-gray-600">Total Net Salary</p>
                                <p className="text-2xl font-bold text-green-600 mt-1">₹{stats.totalNetSalary.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</p>
                            </div>
                            <div className="w-11 h-11 bg-green-100 rounded-full flex items-center justify-center">
                                <svg className="w-6 h-6 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                                </svg>
                            </div>
                        </div>
                    </div>
                </div>

                {/* Employee List with Bulk Operations */}
                <div id="employee-payroll-status" className="bg-white rounded-lg shadow-sm border border-gray-200">
                    <div className="p-4 border-b border-gray-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                        <h2 className="text-lg font-semibold text-gray-800">Employee Payroll Status</h2>
                        <div className="flex flex-wrap gap-2 sm:gap-3 w-full sm:w-auto justify-end">
                            <button
                                onClick={handleSelectAll}
                                className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50"
                            >
                                {selectedEmployees.size === selectableEmployeeCount
                                    ? 'Deselect All'
                                    : 'Select All'}
                            </button>
                            {selectedEmployees.size > 0 && (
                                <>
                                    {hasPermission('PAYROLL', 'create') && (
                                        <button
                                            onClick={handleBulkCalculate}
                                            disabled={bulkProcessing || deleting}
                                            className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed"
                                        >
                                            {bulkProcessing ? `Processing ${selectedEmployees.size}...` : `Process Selected (${selectedEmployees.size})`}
                                        </button>
                                    )}
                                    {hasPermission('PAYROLL', 'delete') && (
                                        <button
                                            onClick={handleBulkDelete}
                                            disabled={deleting || bulkProcessing}
                                            className="px-4 py-2 text-sm bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:bg-gray-400 disabled:cursor-not-allowed"
                                        >
                                            {deleting ? 'Deleting...' : `Delete Selected (${selectedEmployees.size})`}
                                        </button>
                                    )}
                                </>
                            )}
                        </div>
                    </div>

                    {loading ? (
                        <div className="p-8 text-center text-gray-500">Loading payroll data...</div>
                    ) : filteredEmployees.length === 0 ? (
                        <div className="p-8 text-center text-gray-500">No employees found</div>
                    ) : (
                        <>
                            {/* Desktop Table View */}
                            <div className="hidden md:block overflow-x-auto">
                                <table className="w-full">
                                    <thead className="bg-gray-50">
                                        <tr>
                                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider border-r border-gray-200">
                                                <input
                                                    type="checkbox"
                                                    checked={selectedEmployees.size === selectableEmployeeCount && selectableEmployeeCount > 0}
                                                    onChange={handleSelectAll}
                                                    className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                                                />
                                            </th>
                                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider border-r border-gray-200">Employee</th>
                                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider border-r border-gray-200">Company</th>
                                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider border-r border-gray-200">Status</th>
                                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider border-r border-gray-200">Net Salary</th>
                                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Actions</th>
                                        </tr>
                                    </thead>
                                    <tbody className="bg-white divide-y divide-gray-200">
                                        {memoizedTableRows}
                                    </tbody>
                                </table>
                            </div>

                            {/* Mobile Cards View */}
                            <div className="block md:hidden divide-y divide-gray-200">
                                {filteredEmployees.map((employee, index) => (
                                    <div key={`mobile-emp-${employee.id}-${index}`} className="p-4 space-y-3 bg-white">
                                        <div className="flex items-start justify-between">
                                            <div className="flex items-center gap-3">
                                                {employee.status !== 'no_structure' && (
                                                    <input
                                                        type="checkbox"
                                                        checked={selectedEmployees.has(employee.id)}
                                                        onChange={() => handleToggleEmployee(employee.id)}
                                                        className="rounded border-gray-300 text-blue-600 focus:ring-blue-500 w-4 h-4"
                                                    />
                                                )}
                                                <div>
                                                    <div className="text-base font-semibold text-gray-900">
                                                        {formatEmployeeName(employee.pr_first_name, employee.pr_middle_name, employee.pr_last_name)}
                                                    </div>
                                                    <div className="text-xs text-gray-500 font-mono">ID: {employee.pr_employee_id || employee.id}</div>
                                                </div>
                                            </div>
                                            {employee.status === 'processed' ? (
                                                <span className="px-2 py-0.5 text-xs font-semibold rounded-full bg-green-100 text-green-800">
                                                    Processed
                                                </span>
                                            ) : employee.status === 'pending' ? (
                                                <span className="px-2 py-0.5 text-xs font-semibold rounded-full bg-orange-100 text-orange-800">
                                                    Pending
                                                </span>
                                            ) : (
                                                <span className="px-2 py-0.5 text-xs font-semibold rounded-full bg-red-100 text-red-800">
                                                    No Structure
                                                </span>
                                            )}
                                        </div>

                                        <div className="grid grid-cols-2 gap-2 text-xs bg-gray-50 p-2.5 rounded-lg border border-gray-100">
                                            <div>
                                                <span className="text-gray-500">Company:</span>
                                                <div className="font-medium text-gray-800 truncate">{employee.pr_company_name || 'N/A'}</div>
                                            </div>
                                            <div>
                                                <span className="text-gray-500">Salary Type:</span>
                                                <div className="font-medium text-gray-800">{employee.pr_salary_type || 'Unassigned'}</div>
                                            </div>
                                            <div className="col-span-2 pt-1 border-t border-gray-200/60 flex justify-between items-center">
                                                <span className="text-gray-600 font-medium">Net Salary:</span>
                                                <span className="text-sm font-bold text-green-700">
                                                    {employee.netSalary ? `₹${employee.netSalary.toLocaleString('en-IN', { maximumFractionDigits: 2 })}` : '-'}
                                                </span>
                                            </div>
                                        </div>

                                        <div className="flex items-center justify-end gap-2 pt-1">
                                            {employee.status === 'pending' || employee.status === 'no_structure' ? (
                                                hasPermission('PAYROLL', 'create') ? (
                                                    employee.status === 'no_structure' || !employee.hasSalaryStructure ? (
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                const empCode = employee.pr_employee_id || employee.id;
                                                                const empName = formatEmployeeName(employee.pr_first_name, employee.pr_middle_name, employee.pr_last_name);
                                                                showAlert(
                                                                    `Employee ID ${empCode} (${empName}) does not have an active salary structure.\n\nBiometric attendance and working hours are synced, but payroll salary amounts cannot be calculated without configuring the salary structure first.\n\nPlease go to Salary -> Structure to set up their salary first.`,
                                                                    'warning',
                                                                    'Salary Structure Required'
                                                                );
                                                            }}
                                                            className="px-3 py-1.5 text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200 rounded-md hover:bg-amber-100"
                                                        >
                                                            No Structure
                                                        </button>
                                                    ) : employee.pr_salary_type === 'WEEKLY' ? (
                                                        <Link
                                                            href={`/payroll/salary-calculation?type=weekly&employeeId=${employee.id}`}
                                                            className="px-3 py-1.5 text-xs font-semibold bg-purple-50 text-purple-700 border border-purple-200 rounded-md hover:bg-purple-100"
                                                        >
                                                            Calculate (Weekly)
                                                        </Link>
                                                    ) : employee.pr_salary_type === 'DAILY' ? (
                                                        <Link
                                                            href={`/payroll/salary-calculation?type=daily&employeeId=${employee.id}`}
                                                            className="px-3 py-1.5 text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-md hover:bg-emerald-100"
                                                        >
                                                            Calculate (Daily)
                                                        </Link>
                                                    ) : employee.pr_salary_type === 'HOURLY' ? (
                                                        <Link
                                                            href={`/payroll/salary-calculation?type=hourly&employeeId=${employee.id}`}
                                                            className="px-3 py-1.5 text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200 rounded-md hover:bg-amber-100"
                                                        >
                                                            Calculate (Hourly)
                                                        </Link>
                                                    ) : employee.pr_salary_type === 'MONTHLY' ? (
                                                        <Link
                                                            href={`/payroll/salary-calculation?type=monthly&employeeId=${employee.id}&year=${selectedYear}&month=${selectedMonth}`}
                                                            className="px-3 py-1.5 text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200 rounded-md hover:bg-blue-100"
                                                        >
                                                            Calculate
                                                        </Link>
                                                    ) : (
                                                        <span className="px-3 py-1.5 text-xs font-semibold text-gray-400">Unassigned</span>
                                                    )
                                                ) : null
                                            ) : (
                                                <>
                                                    <Link
                                                        href={`/payroll/view/${employee.id}?month=${employee.payrollMonth}`}
                                                        className="px-3 py-1.5 text-xs font-semibold bg-green-50 text-green-700 border border-green-200 rounded-md hover:bg-green-100 inline-flex items-center gap-1.5"
                                                    >
                                                        <span>View</span>
                                                        {(() => {
                                                            const pType = (employee.payrollType || employee.pr_salary_type || '').toUpperCase();
                                                            if (pType === 'HOURLY') {
                                                                return <span className="px-1.5 py-0.2 text-[9px] bg-amber-100 text-amber-700 rounded-full font-semibold">Hourly</span>;
                                                            }
                                                            if (pType === 'DAILY') {
                                                                return <span className="px-1.5 py-0.2 text-[9px] bg-emerald-100 text-emerald-700 rounded-full font-semibold">Daily</span>;
                                                            }
                                                            if (pType === 'WEEKLY' || (employee.payrollMonth && employee.payrollMonth.includes(' to '))) {
                                                                return <span className="px-1.5 py-0.2 text-[9px] bg-purple-100 text-purple-700 rounded-full font-semibold">Weekly</span>;
                                                            }
                                                            return null;
                                                        })()}
                                                    </Link>
                                                    {hasPermission('PAYROLL', 'delete') && (
                                                        <button
                                                            onClick={() => handleDeletePayroll(employee.id, employee.payrollMonth || `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`)}
                                                            disabled={deleting}
                                                            className="px-3 py-1.5 text-xs font-semibold bg-red-50 text-red-600 border border-red-200 rounded-md hover:bg-red-100 disabled:opacity-50"
                                                        >
                                                            Delete
                                                        </button>
                                                    )}
                                                </>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}

