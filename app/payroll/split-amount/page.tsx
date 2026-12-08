'use client';

import React, { useState, useEffect, useRef } from 'react';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { fetchWithCache } from '@/lib/apiCache';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { loadJsPdf, loadXlsx } from '@/lib/lazy-export-libs';
import { matchesEmployeeFilter, getEmployeeDisplayName } from '@/lib/utils/employeeFilter';

interface EmployeeSplitData {
    id: number;
    pr_employee_id: number;
    pr_employee_code: string;
    pr_first_name: string;
    pr_middle_name?: string;
    pr_last_name: string;
    pr_department_name?: string;
    pr_subcategory_name?: string;
    pr_designation_name?: string;
    base_split_amount: number;
    base_split_amount_1?: number;
    base_split_amount_2?: number;
    payroll_split_amount: number;
    payroll_split_amount_1?: number;
    payroll_split_amount_2?: number;
    pr_payroll_id: number | null;
    pr_net_salary: number;
    pr_payroll_status: string | null;
    pr_split_1_percent?: number;
    pr_split_2_percent?: number;
}

interface Company {
    pr_company_id: number;
    pr_company_name: string;
    pr_company_code: string;
}

interface Department {
    pr_department_id: number;
    pr_department_name: string;
}

export default function SplitAmountPage() {
    const { hasPermission } = usePermissions();

    // Filters
    const [companies, setCompanies] = useState<Company[]>(() => {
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
                    if (parsed?.id || parsed?.pr_company_id) return String(parsed.id || parsed.pr_company_id);
                }
                const savedSidebar = localStorage.getItem('sidebar-company-info');
                if (savedSidebar) {
                    const parsed = JSON.parse(savedSidebar);
                    if (parsed?.pr_company_id || parsed?.id) return String(parsed.pr_company_id || parsed.id);
                }
            } catch {}
        }
        return '';
    });
    const [departments, setDepartments] = useState<any[]>([]);
    const [selectedDepartmentId, setSelectedDepartmentId] = useState<string>('');
    const [subDepartments, setSubDepartments] = useState<any[]>([]);
    const [selectedSubDepartmentId, setSelectedSubDepartmentId] = useState<string>('');
    const [selectedMonth, setSelectedMonth] = useState<string>(() => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    });

    // Search & Data
    const [searchQuery, setSearchQuery] = useState('');
    const [selectedEmployeeId, setSelectedEmployeeId] = useState<string | null>(null);
    const [showEmployeeDropdown, setShowEmployeeDropdown] = useState(false);
    const searchDropdownRef = useRef<HTMLDivElement>(null);
    const [employees, setEmployees] = useState<EmployeeSplitData[]>([]);
    const [loading, setLoading] = useState(false);

    // Row Splits State
    const [rowSplits, setRowSplits] = useState<Record<number, { percentage: string; amount: string }[]>>({});
    const [savingRowId, setSavingRowId] = useState<number | null>(null);

    // Global Splits State
    const [globalSplit1, setGlobalSplit1] = useState<string>('');
    const [globalSplit2, setGlobalSplit2] = useState<string>('');
    const [savingAll, setSavingAll] = useState(false);

    const gP1 = parseFloat(globalSplit1) || 0;
    const gP2 = parseFloat(globalSplit2) || 0;
    const globalRemaining = Math.max(0, 100 - gP1 - gP2);
    const isGlobalInvalid = (gP1 + gP2 > 100.01) || gP1 < 0 || gP2 < 0;

    // History Modal State
    const [historyEmpId, setHistoryEmpId] = useState<number | null>(null);
    const [historyEmpName, setHistoryEmpName] = useState<string>('');
    const [historyLogs, setHistoryLogs] = useState<any[]>([]);
    const [loadingHistory, setLoadingHistory] = useState(false);

    // Alerts
    const [alertMsg, setAlertMsg] = useState('');
    const [alertType, setAlertType] = useState<'success' | 'error'>('success');
    const [showAlert, setShowAlert] = useState(false);

    const triggerAlert = (msg: string, type: 'success' | 'error') => {
        setAlertMsg(msg);
        setAlertType(type);
        setShowAlert(true);
        setTimeout(() => setShowAlert(false), 4000);
    };

    if (!hasPermission('SPLIT_AMOUNT', 'view')) {
        return <div className="p-8 text-center text-red-500 font-bold">Access Denied</div>;
    }

    // Load Companies
    useEffect(() => {
        const fetchCompanies = async () => {
            try {
                const result = await fetchWithCache('/api/company');
                if (result?.success && result.data) {
                    setCompanies(result.data);
                    if (result.data.length > 0) {
                        setSelectedCompanyId((prev) => prev || String(result.data[0].pr_company_id));
                    }
                }
            } catch (err) {
                console.error('Failed to load companies:', err);
            }
        };
        fetchCompanies();
    }, []);

    // Close employee dropdown when clicking outside
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (searchDropdownRef.current && !searchDropdownRef.current.contains(e.target as Node)) {
                setShowEmployeeDropdown(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    // Load Departments when Company changes
    useEffect(() => {
        if (!selectedCompanyId) {
            setDepartments([]);
            setSelectedDepartmentId('');
            setSubDepartments([]);
            setSelectedSubDepartmentId('');
            setSelectedEmployeeId(null);
            setSearchQuery('');
            return;
        }
        const fetchDepartments = async () => {
            try {
                const result = await fetchWithCache(`/api/department?companyId=${selectedCompanyId}`);
                if (result?.success && result.data) {
                    setDepartments(result.data);
                    setSelectedDepartmentId(''); // Reset selected department
                    setSubDepartments([]);
                    setSelectedSubDepartmentId('');
                    setSelectedEmployeeId(null);
                    setSearchQuery('');
                }
            } catch (err) {
                console.error('Failed to load departments:', err);
            }
        };
        fetchDepartments();
    }, [selectedCompanyId]);

    // Load Sub-Departments when Department changes
    useEffect(() => {
        if (!selectedDepartmentId) {
            setSubDepartments([]);
            setSelectedSubDepartmentId('');
            setSelectedEmployeeId(null);
            setSearchQuery('');
            return;
        }
        const fetchSubDepartments = async () => {
            try {
                const result = await fetchWithCache(`/api/department-subcategory?departmentId=${selectedDepartmentId}`);
                if (result?.success && result.data) {
                    setSubDepartments(result.data);
                    setSelectedSubDepartmentId(''); // Reset selected sub-department
                    setSelectedEmployeeId(null);
                    setSearchQuery('');
                }
            } catch (err) {
                console.error('Failed to load sub-departments:', err);
            }
        };
        fetchSubDepartments();
    }, [selectedDepartmentId]);

    // Reset employee search on sub-department change
    useEffect(() => {
        setSelectedEmployeeId(null);
        setSearchQuery('');
    }, [selectedSubDepartmentId]);

    // Load Employee Split Data
    const fetchSplitData = async () => {
        if (!selectedCompanyId) return;
        setLoading(true);
        try {
            let url = `/api/payroll/split-amount?month=${selectedMonth}&companyId=${selectedCompanyId}`;
            if (selectedDepartmentId) {
                url += `&departmentId=${selectedDepartmentId}`;
            }
            if (selectedSubDepartmentId) {
                url += `&subDepartmentId=${selectedSubDepartmentId}`;
            }
            const res = await authenticatedFetch(url);
            const result = await res.json();
            if (result.success && result.data) {
                setEmployees(result.data);
            } else {
                triggerAlert(result.message || 'Failed to fetch split amount data', 'error');
            }
        } catch (err: any) {
            console.error('Failed to fetch split data:', err);
            triggerAlert(err.message || 'Error loading split amounts', 'error');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchSplitData();
    }, [selectedCompanyId, selectedDepartmentId, selectedSubDepartmentId, selectedMonth]);

    // Search Filtering
    const filteredEmployees = employees.filter(emp => {
        if (selectedEmployeeId) {
            return String(emp.id) === String(selectedEmployeeId) || String(emp.pr_employee_id) === String(selectedEmployeeId);
        }
        if (!searchQuery) return true;
        return matchesEmployeeFilter(emp, searchQuery);
    });

    // Employees to display in the Search dropdown
    const dropdownEmployees = employees.filter(emp => {
        if (!searchQuery) return true;
        if (selectedEmployeeId && (searchQuery.includes(getEmployeeDisplayName(emp)) || searchQuery.includes(emp.pr_first_name) || searchQuery.includes(String(emp.pr_employee_id)))) {
            return true;
        }
        return matchesEmployeeFilter(emp, searchQuery);
    });

    useEffect(() => {
        const initialRowSplits: Record<number, { percentage: string; amount: string }[]> = {};
        let defaultP1 = '0.00';
        let defaultP2 = '0.00';
        let foundDefault = false;

        // 1. Scan to find the first employee with a split to set as default global split
        for (const emp of employees) {
            let p1 = emp.pr_split_1_percent !== undefined ? emp.pr_split_1_percent : 0;
            let p2 = emp.pr_split_2_percent !== undefined ? emp.pr_split_2_percent : 0;

            if (!foundDefault && emp.pr_payroll_id && (p1 > 0 || p2 > 0)) {
                defaultP1 = p1.toFixed(2);
                defaultP2 = p2.toFixed(2);
                foundDefault = true;
            }
        }

        // 2. Initialize employee row splits with their individual percentages
        employees.forEach(emp => {
            const netSalary = emp.pr_net_salary || 0;
            let p1 = emp.pr_split_1_percent !== undefined ? emp.pr_split_1_percent : 0;
            let p2 = emp.pr_split_2_percent !== undefined ? emp.pr_split_2_percent : 0;

            const a1 = (p1 / 100) * netSalary;
            const a2 = (p2 / 100) * netSalary;

            initialRowSplits[emp.id] = [
                { percentage: p1.toFixed(2), amount: a1.toFixed(2) },
                { percentage: p2.toFixed(2), amount: a2.toFixed(2) }
            ];
        });

        setRowSplits(initialRowSplits);
        setGlobalSplit1(parseFloat(defaultP1) > 0 ? parseFloat(defaultP1).toString() : '');
        setGlobalSplit2(parseFloat(defaultP2) > 0 ? parseFloat(defaultP2).toString() : '');
    }, [employees]);

    const handleRowPercentageChange = (empId: number, index: number, val: string, netSalary: number) => {
        if (netSalary === 0) return;

        let pct = parseFloat(val) || 0;

        const fields = rowSplits[empId] || [
            { percentage: '0.00', amount: '0.00' },
            { percentage: '0.00', amount: '0.00' }
        ];
        const otherIndex = index === 0 ? 1 : 0;
        const otherPct = parseFloat(fields[otherIndex]?.percentage) || 0;

        // Cap the percentage if the total exceeds 100%
        if (pct + otherPct > 100) {
            pct = Math.max(0, 100 - otherPct);
            val = pct.toString();
        }

        if (pct < 0) {
            pct = 0;
            val = '0.00';
        }

        const amt = (pct / 100) * netSalary;

        setRowSplits(prev => {
            const current = prev[empId] ? [...prev[empId]] : [
                { percentage: '0.00', amount: '0.00' },
                { percentage: '0.00', amount: '0.00' }
            ];
            current[index] = {
                percentage: val,
                amount: val === '' ? '' : amt.toFixed(2)
            };
            return { ...prev, [empId]: current };
        });
    };

    const handleSaveRowSplit = async (empId: number, netSalary: number, prPayrollId: number | null) => {
        const fields = rowSplits[empId] || [
            { percentage: '0.00', amount: '0.00' },
            { percentage: '0.00', amount: '0.00' }
        ];
        const p1 = parseFloat(fields[0]?.percentage) || 0;
        const p2 = parseFloat(fields[1]?.percentage) || 0;

        const totalSplitAmount = ((p1 + p2) / 100) * netSalary;

        if (p1 + p2 > 100.01) {
            triggerAlert("Total split percentage cannot exceed 100%.", "error");
            return;
        }
        if (p1 < 0 || p2 < 0) {
            triggerAlert("Negative values are not allowed.", "error");
            return;
        }

        setSavingRowId(empId);
        try {
            const res = await authenticatedFetch('/api/payroll/split-amount', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    employeeId: empId,
                    splitAmount: totalSplitAmount,
                    splitAmount1: (p1 / 100) * netSalary,
                    splitAmount2: (p2 / 100) * netSalary,
                    splitPercent1: p1,
                    splitPercent2: p2,
                    month: selectedMonth,
                    updateSalaryStructure: true,
                    updatePayroll: !!prPayrollId
                })
            });

            const result = await res.json();
            if (result.success) {
                triggerAlert('Split amounts updated successfully!', 'success');
                fetchSplitData(); // Reload list
            } else {
                triggerAlert(result.message || 'Failed to save changes', 'error');
            }
        } catch (err: any) {
            console.error('Error updating split amount:', err);
            triggerAlert(err.message || 'Error saving split amount', 'error');
        } finally {
            setSavingRowId(null);
        }
    };

    const handleGlobalSplitChange = (index: number, val: string) => {
        let numericVal = parseFloat(val) || 0;
        if (numericVal < 0) numericVal = 0;
        if (numericVal > 100) numericVal = 100;

        let newS1 = globalSplit1;
        let newS2 = globalSplit2;

        if (index === 0) {
            newS1 = val;
            const otherPct = parseFloat(globalSplit2) || 0;
            if (numericVal + otherPct > 100) {
                newS2 = (100 - numericVal).toFixed(2);
            }
        } else {
            newS2 = val;
            const otherPct = parseFloat(globalSplit1) || 0;
            if (numericVal + otherPct > 100) {
                newS1 = (100 - numericVal).toFixed(2);
            }
        }

        setGlobalSplit1(newS1);
        setGlobalSplit2(newS2);

        // Update all employee row splits in the UI state
        const p1 = parseFloat(newS1) || 0;
        const p2 = parseFloat(newS2) || 0;

        setRowSplits(prev => {
            const updated = { ...prev };
            employees.forEach(emp => {
                const netSalary = emp.pr_net_salary || 0;
                const a1 = (p1 / 100) * netSalary;
                const a2 = (p2 / 100) * netSalary;
                updated[emp.id] = [
                    { percentage: p1.toFixed(2), amount: a1.toFixed(2) },
                    { percentage: p2.toFixed(2), amount: a2.toFixed(2) }
                ];
            });
            return updated;
        });
    };

    const handleSaveAllSplits = async () => {
        const eligibleEmployees = employees.filter(emp => emp.pr_payroll_id !== null);
        if (eligibleEmployees.length === 0) {
            triggerAlert("No active payroll records found for the selected month, company, and department.", "error");
            return;
        }

        const splitsPayload = [];
        for (const emp of eligibleEmployees) {
            const fields = rowSplits[emp.id] || [
                { percentage: '0.00', amount: '0.00' },
                { percentage: '0.00', amount: '0.00' }
            ];
            const p1 = parseFloat(fields[0]?.percentage) || 0;
            const p2 = parseFloat(fields[1]?.percentage) || 0;

            if (p1 + p2 > 100.01) {
                triggerAlert(`Total split percentage for employee ${getEmployeeDisplayName(emp)} cannot exceed 100%.`, "error");
                return;
            }
            if (p1 < 0 || p2 < 0) {
                triggerAlert(`Negative values are not allowed for employee ${getEmployeeDisplayName(emp)}.`, "error");
                return;
            }

            const netSalary = emp.pr_net_salary || 0;
            const splitAmount1 = (p1 / 100) * netSalary;
            const splitAmount2 = (p2 / 100) * netSalary;
            const totalSplitAmount = splitAmount1 + splitAmount2;

            splitsPayload.push({
                employeeId: emp.id,
                splitAmount: totalSplitAmount,
                splitAmount1: splitAmount1,
                splitAmount2: splitAmount2,
                splitPercent1: p1,
                splitPercent2: p2
            });
        }

        setSavingAll(true);
        try {
            const res = await authenticatedFetch('/api/payroll/split-amount', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    splits: splitsPayload,
                    month: selectedMonth,
                    updateSalaryStructure: true,
                    updatePayroll: true
                })
            });

            const result = await res.json();
            if (result.success) {
                triggerAlert('All split amounts updated successfully!', 'success');
                fetchSplitData(); // Reload list
            } else {
                triggerAlert(result.message || 'Failed to save changes', 'error');
            }
        } catch (err: any) {
            console.error('Error updating bulk split amounts:', err);
            triggerAlert(err.message || 'Error saving bulk split amounts', 'error');
        } finally {
            setSavingAll(false);
        }
    };

    const handleViewHistory = async (empId: number, fullName: string) => {
        setHistoryEmpId(empId);
        setHistoryEmpName(fullName);
        setLoadingHistory(true);
        setHistoryLogs([]);
        try {
            const res = await authenticatedFetch(`/api/payroll/split-amount/history?employeeId=${empId}`);
            const result = await res.json();
            if (result.success && result.data) {
                setHistoryLogs(result.data);
            } else {
                triggerAlert(result.message || 'Failed to fetch split history', 'error');
            }
        } catch (err) {
            console.error('Failed to load history:', err);
            triggerAlert('Error loading split history', 'error');
        } finally {
            setLoadingHistory(false);
        }
    };

    const formatCurrency = (val: number) => {
        return new Intl.NumberFormat('en-IN', {
            style: 'currency',
            currency: 'INR',
            maximumFractionDigits: 2
        }).format(val);
    };

    const processImportedSplits = (parsedRows: Array<{ identifier: string; split1Val: number; split2Val: number }>) => {
        let matchedCount = 0;
        const newRowSplits = { ...rowSplits };

        parsedRows.forEach(row => {
            // Find employee by code, database id, or first/last name
            const emp = employees.find(e =>
                String(e.pr_employee_code || '').toLowerCase() === row.identifier.toLowerCase() ||
                String(e.id).toLowerCase() === row.identifier.toLowerCase() ||
                String(e.pr_employee_id).toLowerCase() === row.identifier.toLowerCase()
            );

            if (emp) {
                const netSalary = emp.pr_net_salary || 0;
                if (netSalary > 0) {
                    let s1Pct = row.split1Val;
                    let s2Pct = row.split2Val;

                    // If values are absolute amounts (greater than 100 or greater than salary itself), convert to percentage
                    if (s1Pct > 100 || s1Pct > netSalary) {
                        s1Pct = (s1Pct / netSalary) * 100;
                    }
                    if (s2Pct > 100 || s2Pct > netSalary) {
                        s2Pct = (s2Pct / netSalary) * 100;
                    }

                    // Cap and validate total percentage
                    if (s1Pct + s2Pct > 100) {
                        s1Pct = Math.min(100, s1Pct);
                        s2Pct = Math.max(0, 100 - s1Pct);
                    }

                    const a1 = (s1Pct / 100) * netSalary;
                    const a2 = (s2Pct / 100) * netSalary;

                    newRowSplits[emp.id] = [
                        { percentage: s1Pct.toFixed(2), amount: a1.toFixed(2) },
                        { percentage: s2Pct.toFixed(2), amount: a2.toFixed(2) }
                    ];
                    matchedCount++;
                }
            }
        });

        setRowSplits(newRowSplits);
        if (matchedCount > 0) {
            triggerAlert(`Successfully loaded splits for ${matchedCount} employee(s) from file. Preview in table below before saving!`, "success");
        } else {
            triggerAlert("No matching employee records found in the uploaded file.", "error");
        }
    };

    const handleExcelImport = (file: File) => {
        const reader = new FileReader();
        reader.onload = async (e) => {
            const XLSX = await loadXlsx();
            try {
                const data = new Uint8Array(e.target?.result as ArrayBuffer);
                const workbook = XLSX.read(data, { type: 'array' });
                const sheetName = workbook.SheetNames[0];
                const worksheet = workbook.Sheets[sheetName];
                const rows = XLSX.utils.sheet_to_json(worksheet, { header: 1, defval: '' }) as any[][];

                const parsedRows: Array<{ identifier: string; split1Val: number; split2Val: number }> = [];

                // Scan rows
                rows.forEach(row => {
                    if (!row || row.length === 0) return;

                    const stringCells = row.map(c => String(c).trim());

                    // Try to find the cell that contains an employee code / ID
                    let empCellIdx = -1;
                    for (let i = 0; i < stringCells.length; i++) {
                        const cellVal = stringCells[i];
                        if (cellVal && (
                            employees.some(e =>
                                String(e.pr_employee_code || '').toLowerCase() === cellVal.toLowerCase() ||
                                String(e.id).toLowerCase() === cellVal.toLowerCase() ||
                                String(e.pr_employee_id).toLowerCase() === cellVal.toLowerCase()
                            )
                        )) {
                            empCellIdx = i;
                            break;
                        }
                    }

                    if (empCellIdx !== -1) {
                        const identifier = stringCells[empCellIdx];
                        // Scan remaining cells for numbers
                        const numbers: number[] = [];
                        for (let j = 0; j < row.length; j++) {
                            if (j === empCellIdx) continue;
                            const num = parseFloat(String(row[j]).replace(/[^\d.]/g, ''));
                            if (!isNaN(num)) {
                                numbers.push(num);
                            }
                        }

                        const split1Val = numbers[0] !== undefined ? numbers[0] : 0;
                        const split2Val = numbers[1] !== undefined ? numbers[1] : 0;

                        parsedRows.push({ identifier, split1Val, split2Val });
                    }
                });

                processImportedSplits(parsedRows);
            } catch (error: any) {
                console.error("Failed to parse Excel:", error);
                triggerAlert("Failed to parse Excel file: " + error.message, "error");
            }
        };
        reader.readAsArrayBuffer(file);
    };

    const handlePdfImport = async (file: File) => {
        try {
            const formData = new FormData();
            formData.append('file', file);

            const response = await authenticatedFetch('/api/payroll/split-amount/import-pdf', {
                method: 'POST',
                body: formData
            });
            const result = await response.json();

            if (result.success && result.lines) {
                const parsedRows: Array<{ identifier: string; split1Val: number; split2Val: number }> = [];
                const lines = result.lines as string[];

                lines.forEach((line: string) => {
                    const tokens = line.split(/[\s,]+/).filter((t: string) => t.length > 0);
                    if (tokens.length === 0) return;

                    let empTokenIdx = -1;
                    for (let i = 0; i < tokens.length; i++) {
                        const token = tokens[i].replace(/[:]/g, '').trim();
                        if (token && (
                            employees.some(e =>
                                String(e.pr_employee_code || '').toLowerCase() === token.toLowerCase() ||
                                String(e.id).toLowerCase() === token.toLowerCase() ||
                                String(e.pr_employee_id).toLowerCase() === token.toLowerCase()
                            )
                        )) {
                            empTokenIdx = i;
                            break;
                        }
                    }

                    if (empTokenIdx !== -1) {
                        const identifier = tokens[empTokenIdx].replace(/[:]/g, '').trim();
                        // Scan remaining tokens for numbers
                        const numbers: number[] = [];
                        for (let j = 0; j < tokens.length; j++) {
                            if (j === empTokenIdx) continue;
                            const num = parseFloat(tokens[j].replace(/[^\d.]/g, ''));
                            if (!isNaN(num)) {
                                numbers.push(num);
                            }
                        }

                        const split1Val = numbers[0] !== undefined ? numbers[0] : 0;
                        const split2Val = numbers[1] !== undefined ? numbers[1] : 0;

                        parsedRows.push({ identifier, split1Val, split2Val });
                    }
                });

                processImportedSplits(parsedRows);
            } else {
                triggerAlert(result.message || 'Failed to parse PDF file', 'error');
            }
        } catch (error: any) {
            console.error('Error importing PDF:', error);
            triggerAlert('Error uploading or parsing PDF: ' + error.message, 'error');
        }
    };

    const handleFileImport = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        const name = file.name.toLowerCase();
        if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
            handleExcelImport(file);
        } else if (name.endsWith('.pdf')) {
            handlePdfImport(file);
        } else {
            triggerAlert("Unsupported file type. Please upload an Excel (.xlsx, .xls) or PDF (.pdf) file.", "error");
        }

        e.target.value = '';
    };

    const handleExportExcel = async () => {
        const XLSX = await loadXlsx();
        try {
            const dataToExport = filteredEmployees.map(emp => {
                const fields = rowSplits[emp.id] || [
                    { percentage: '0.00', amount: '0.00' },
                    { percentage: '0.00', amount: '0.00' }
                ];
                const p1 = parseFloat(fields[0]?.percentage) || 0;
                const p2 = parseFloat(fields[1]?.percentage) || 0;
                const netSalary = emp.pr_net_salary || 0;
                const a1 = (p1 / 100) * netSalary;
                const a2 = (p2 / 100) * netSalary;

                return {
                    'Employee ID': emp.pr_employee_id,
                    'Employee Name': getEmployeeDisplayName(emp),
                    'Department': emp.pr_department_name || 'N/A',
                    'Net Salary (INR)': netSalary,
                    'Split 1 Percent (%)': p1,
                    'Split 1 Amount (INR)': a1,
                    'Split 2 Percent (%)': p2,
                    'Split 2 Amount (INR)': a2,
                    'Total Split Percent (%)': p1 + p2,
                    'Total Split Amount (INR)': a1 + a2,
                    'Remaining Percent (%)': Math.max(0, 100 - p1 - p2),
                    'Remaining Amount (INR)': Math.max(0, netSalary - a1 - a2)
                };
            });

            const worksheet = XLSX.utils.json_to_sheet(dataToExport);

            // Auto-align and adjust width of columns
            const colWidths = [
                { wch: 15 }, // Employee ID
                { wch: 25 }, // Employee Name
                { wch: 20 }, // Department
                { wch: 18 }, // Net Salary
                { wch: 22 }, // Split 1 Percent (%)
                { wch: 22 }, // Split 1 Amount
                { wch: 22 }, // Split 2 Percent (%)
                { wch: 22 }, // Split 2 Amount
                { wch: 24 }, // Total Split Percent
                { wch: 24 }, // Total Split Amount
                { wch: 22 }, // Remaining Percent
                { wch: 22 }  // Remaining Amount
            ];
            worksheet['!cols'] = colWidths;

            const workbook = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(workbook, worksheet, 'Employee Splits');

            if ((window as any).electronAPI?.saveFile) {
                const wbout = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
                const uint8Array = new Uint8Array(wbout);
                const res = await (window as any).electronAPI.saveFile(`Employee_Splits_${selectedMonth}.xlsx`, uint8Array);
                if (res.success) {
                    // Success alert removed as per user request
                } else if (!res.canceled) {
                    triggerAlert("Failed to save Excel file: " + (res.error || 'Unknown error'), "error");
                }
            } else {
                XLSX.writeFile(workbook, `Employee_Splits_${selectedMonth}.xlsx`);
                // Success alert removed as per user request
            }
        } catch (error: any) {
            console.error("Failed to export Excel:", error);
            triggerAlert("Failed to export Excel file: " + error.message, "error");
        }
    };

    const handleExportPDF = async () => {
        const { jsPDF, autoTable } = await loadJsPdf();
        try {
            const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });

            const formatCurrencyPdf = (val: number) => {
                return 'Rs. ' + new Intl.NumberFormat('en-IN', {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2
                }).format(val);
            };

            doc.setFontSize(16);
            doc.setFont('helvetica', 'bold');
            doc.text(`Salary Split Components Report - ${selectedMonth}`, 14, 15);

            doc.setFontSize(10);
            doc.setFont('helvetica', 'normal');
            doc.text(`Generated on: ${new Date().toLocaleDateString('en-IN')}`, 14, 21);

            const tableHeaders = [
                ['Employee ID', 'Employee Name', 'Department', 'Net Take-Home', 'Split 1 (%)', 'Split 1 Amt', 'Split 2 (%)', 'Split 2 Amt', 'Remaining (%)', 'Remaining Amt']
            ];

            const tableBody = filteredEmployees.map(emp => {
                const fields = rowSplits[emp.id] || [
                    { percentage: '0.00', amount: '0.00' },
                    { percentage: '0.00', amount: '0.00' }
                ];
                const p1 = parseFloat(fields[0]?.percentage) || 0;
                const p2 = parseFloat(fields[1]?.percentage) || 0;
                const netSalary = emp.pr_net_salary || 0;
                const a1 = (p1 / 100) * netSalary;
                const a2 = (p2 / 100) * netSalary;
                const remainingAmt = Math.max(0, netSalary - a1 - a2);

                return [
                    String(emp.pr_employee_id),
                    getEmployeeDisplayName(emp),
                    emp.pr_department_name || 'N/A',
                    formatCurrencyPdf(netSalary),
                    `${p1.toFixed(2)}%`,
                    formatCurrencyPdf(a1),
                    `${p2.toFixed(2)}%`,
                    formatCurrencyPdf(a2),
                    `${Math.max(0, 100 - p1 - p2).toFixed(2)}%`,
                    formatCurrencyPdf(remainingAmt)
                ];
            });

            autoTable(doc, {
                startY: 26,
                head: tableHeaders,
                body: tableBody,
                theme: 'striped',
                headStyles: { fillColor: [124, 58, 237], textColor: [255, 255, 255] },
                styles: { fontSize: 8, font: 'helvetica' },
                columnStyles: {
                    3: { halign: 'right' },
                    4: { halign: 'center' },
                    5: { halign: 'right' },
                    6: { halign: 'center' },
                    7: { halign: 'right' },
                    8: { halign: 'center' },
                    9: { halign: 'right' }
                }
            });

            if ((window as any).electronAPI?.saveFile) {
                const pdfBuffer = doc.output('arraybuffer');
                const uint8Array = new Uint8Array(pdfBuffer);
                const res = await (window as any).electronAPI.saveFile(`Salary_Splits_${selectedMonth}.pdf`, uint8Array);
                if (res.success) {
                    // Success alert removed as per user request
                } else if (!res.canceled) {
                    triggerAlert("Failed to save PDF file: " + (res.error || 'Unknown error'), "error");
                }
            } else {
                doc.save(`Salary_Splits_${selectedMonth}.pdf`);
                // Success alert removed as per user request
            }
        } catch (error: any) {
            console.error("Failed to export PDF:", error);
            triggerAlert("Failed to export PDF file: " + error.message, "error");
        }
    };

    return (
        <div className="min-h-screen bg-gray-50 p-6">
            {/* Alert Banner */}
            {showAlert && (
                <div className={`fixed top-4 right-4 z-50 px-4 py-3 rounded-lg shadow-lg border text-white font-medium flex items-center gap-2 transition-all ${alertType === 'success' ? 'bg-emerald-600 border-emerald-500' : 'bg-rose-600 border-rose-500'
                    }`}>
                    <span>{alertMsg}</span>
                </div>
            )}

            {/* Header */}
            <div className="mb-8 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-bold text-gray-900 tracking-tight flex items-center gap-2">
                        <svg className="w-8 h-8 text-purple-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14.121 14.121L19 19m-7-7l7-7m-7 7H3M19 19v-4m0 4h-4M19 5V9m0-4h-4" />
                        </svg>
                        Split Amount Module
                    </h1>
                    <p className="text-sm text-gray-600 mt-1">Manage Cash / Bank split components for employee salaries.</p>
                </div>
                {hasPermission('SPLIT_AMOUNT', 'create') && (
                    <div className="flex items-center gap-3">
                        {/* <label className="inline-flex items-center px-4 py-2.5 bg-purple-600 hover:bg-purple-700 text-white font-bold rounded-lg transition-colors text-sm shadow-xs cursor-pointer gap-2">
                            <svg className="w-4.5 h-4.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                            </svg>
                            Import Splits (Excel/PDF)
                            <input
                                type="file"
                                accept=".xlsx, .xls, .pdf"
                                onChange={handleFileImport}
                                className="hidden"
                            />
                        </label> */}
                        <button
                            onClick={handleExportExcel}
                            className="inline-flex items-center px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-lg transition-colors text-sm shadow-xs gap-2"
                            title="Download current splits spreadsheet in Excel format"
                        >
                            <svg className="w-4.5 h-4.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h18M3 14h18m-9-4v8m-7 0h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                            </svg>
                            Download Excel
                        </button>
                        <button
                            onClick={handleExportPDF}
                            className="inline-flex items-center px-4 py-2.5 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-lg transition-colors text-sm shadow-xs gap-2"
                            title="Download current splits list as a styled PDF report"
                        >
                            <svg className="w-4.5 h-4.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2zM9 9h1.5M9 13h6m-6 4h6" />
                            </svg>
                            Download PDF
                        </button>
                    </div>
                )}
            </div>

            {/* Filters & Actions Panel */}
            <div className="bg-white rounded-xl shadow-xs border border-gray-200 p-6 mb-6">
                <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
                    {/* Month Picker */}
                    <div>
                        <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Month Selection</label>
                        <input
                            type="month"
                            value={selectedMonth}
                            onChange={(e) => setSelectedMonth(e.target.value)}
                            className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent text-gray-700 text-sm"
                        />
                    </div>

                    {/* Company Dropdown */}
                    <div>
                        <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Company</label>
                        <select
                            value={selectedCompanyId}
                            onChange={(e) => setSelectedCompanyId(e.target.value)}
                            className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent text-gray-700 text-sm"
                        >
                            <option value="">Select Company</option>
                            {companies.map(c => (
                                <option key={c.pr_company_id} value={c.pr_company_id}>{c.pr_company_name}</option>
                            ))}
                        </select>
                    </div>

                    {/* Department Dropdown */}
                    <div>
                        <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Department</label>
                        <select
                            value={selectedDepartmentId}
                            onChange={(e) => setSelectedDepartmentId(e.target.value)}
                            className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent text-gray-700 text-sm"
                        >
                            <option value="">All Departments</option>
                            {departments.map(d => (
                                <option key={d.pr_department_id} value={d.pr_department_id}>{d.pr_department_name}</option>
                            ))}
                        </select>
                    </div>

                    {/* Sub Department Dropdown */}
                    <div>
                        <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Sub Department</label>
                        <select
                            value={selectedSubDepartmentId}
                            onChange={(e) => setSelectedSubDepartmentId(e.target.value)}
                            className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent text-gray-700 text-sm"
                            disabled={!selectedDepartmentId}
                        >
                            <option value="">All Sub Departments</option>
                            {subDepartments.map(sd => (
                                <option key={sd.pr_subcategory_id} value={sd.pr_subcategory_id}>{sd.pr_subcategory_name}</option>
                            ))}
                        </select>
                    </div>

                    {/* Search Employee Dropdown */}
                    <div className="relative" ref={searchDropdownRef}>
                        <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Search Employee</label>
                        <div className="relative">
                            <input
                                type="text"
                                value={searchQuery}
                                onChange={(e) => {
                                    setSearchQuery(e.target.value);
                                    setSelectedEmployeeId(null);
                                    setShowEmployeeDropdown(true);
                                }}
                                onFocus={() => setShowEmployeeDropdown(true)}
                                onClick={() => setShowEmployeeDropdown(true)}
                                className="w-full pl-10 pr-16 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent text-gray-700 text-sm"
                                placeholder={employees.length > 0 ? "Search name or code..." : "No employees in filter"}
                            />
                            <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                                <svg className="h-5 w-5 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                                </svg>
                            </div>
                            <div className="absolute inset-y-0 right-0 pr-2 flex items-center gap-1">
                                {searchQuery && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setSearchQuery('');
                                            setSelectedEmployeeId(null);
                                        }}
                                        className="p-1 text-gray-400 hover:text-gray-600 rounded-full hover:bg-gray-100"
                                        title="Clear search"
                                    >
                                        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                        </svg>
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={() => setShowEmployeeDropdown(prev => !prev)}
                                    className="p-1 text-gray-400 hover:text-gray-600 rounded-full hover:bg-gray-100"
                                    title="Toggle employee list"
                                >
                                    <svg className={`w-4 h-4 transition-transform ${showEmployeeDropdown ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                    </svg>
                                </button>
                            </div>
                        </div>

                        {/* Dropdown Menu */}
                        {showEmployeeDropdown && (
                            <div className="absolute z-50 mt-1 w-full min-w-[280px] bg-white rounded-lg shadow-xl border border-gray-200 max-h-64 overflow-y-auto">
                                {/* All Employees Option */}
                                <div
                                    className={`px-3 py-2 cursor-pointer flex items-center justify-between border-b border-gray-100 transition-colors ${
                                        !selectedEmployeeId && !searchQuery
                                            ? 'bg-purple-50 text-purple-700 font-semibold'
                                            : 'hover:bg-gray-50 text-gray-700'
                                    }`}
                                    onClick={() => {
                                        setSelectedEmployeeId(null);
                                        setSearchQuery('');
                                        setShowEmployeeDropdown(false);
                                    }}
                                >
                                    <div className="flex items-center gap-2 text-xs">
                                        <svg className="w-4 h-4 text-purple-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
                                        </svg>
                                        <span>All Employees</span>
                                    </div>
                                    <span className="text-xs bg-gray-100 text-gray-600 px-2 py-0.5 rounded-full font-medium">
                                        {employees.length}
                                    </span>
                                </div>

                                {/* Employees List */}
                                {dropdownEmployees.length > 0 ? (
                                    <ul className="py-1 divide-y divide-gray-50">
                                        {dropdownEmployees.map((emp) => {
                                            const isSelected = selectedEmployeeId === String(emp.id);
                                            return (
                                                <li
                                                    key={emp.id}
                                                    className={`px-3 py-2 cursor-pointer transition-colors flex items-center justify-between text-xs ${
                                                        isSelected
                                                            ? 'bg-purple-50 text-purple-900 font-semibold'
                                                            : 'hover:bg-purple-50/50 text-gray-800'
                                                    }`}
                                                    onClick={() => {
                                                        setSelectedEmployeeId(String(emp.id));
                                                        setSearchQuery(`${getEmployeeDisplayName(emp)} (ID: ${emp.pr_employee_id})`);
                                                        setShowEmployeeDropdown(false);
                                                    }}
                                                >
                                                    <div className="flex-1 min-w-0 pr-2">
                                                        <div className="font-medium truncate">
                                                            {emp.pr_first_name} {emp.pr_middle_name || ''} {emp.pr_last_name}
                                                        </div>
                                                        <div className="text-[11px] text-gray-500 truncate">
                                                            {emp.pr_department_name || ''}
                                                            {emp.pr_subcategory_name ? ` / ${emp.pr_subcategory_name}` : ''}
                                                            {emp.pr_designation_name ? ` • ${emp.pr_designation_name}` : ''}
                                                        </div>
                                                    </div>
                                                    <span className="shrink-0 text-[11px] font-semibold bg-gray-100 px-2 py-0.5 rounded text-gray-700">
                                                        ID: {emp.pr_employee_id || emp.id}
                                                    </span>
                                                </li>
                                            );
                                        })}
                                    </ul>
                                ) : (
                                    <div className="px-4 py-4 text-center text-xs text-gray-500">
                                        {employees.length === 0 ? 'No active employees for this filter' : 'No matching employees found'}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* Bulk Split Configuration Panel */}
            <div className="bg-white rounded-xl shadow-xs border-t-4 border-t-purple-600 border-x border-b border-gray-200 p-6 mb-6 animate-fadeIn">
                <div className="flex items-center justify-between mb-4 border-b border-gray-100 pb-3">
                    <div className="flex items-center gap-2">
                        <svg className="w-5 h-5 text-purple-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4" />
                        </svg>
                        <h2 className="text-sm font-bold text-gray-800 uppercase tracking-wider">Bulk Split Configuration</h2>
                    </div>
                    {loading ? (
                        <span className="text-xs text-gray-500 italic">Loading...</span>
                    ) : selectedCompanyId ? (
                        <span className="text-xs font-semibold bg-purple-50 text-purple-700 px-2.5 py-1 rounded-full">
                            {employees.filter(emp => emp.pr_payroll_id !== null).length} Active Employee(s)
                        </span>
                    ) : (
                        <span className="text-xs text-gray-400 font-medium">Select a company to begin</span>
                    )}
                </div>
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                    {/* Split 1 % */}
                    <div className="flex-1 min-w-[120px]">
                        <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Split 1 %</label>
                        <div className="relative">
                            <input
                                type="number"
                                value={globalSplit1}
                                onChange={(e) => handleGlobalSplitChange(0, e.target.value)}
                                onFocus={(e) => e.target.select()}
                                step="0.01"
                                placeholder="0.00"
                                className="w-full pr-8 pl-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent text-gray-700 font-semibold text-sm transition-all"
                            />
                            <span className="absolute right-3 top-2.5 text-xs text-gray-400 font-bold">%</span>
                        </div>
                    </div>

                    {/* Operator + */}
                    <div className="flex items-center justify-center md:pt-6 text-gray-400 font-bold text-lg select-none">
                        +
                    </div>

                    {/* Split 2 % */}
                    <div className="flex-1 min-w-[120px]">
                        <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Split 2 %</label>
                        <div className="relative">
                            <input
                                type="number"
                                value={globalSplit2}
                                onChange={(e) => handleGlobalSplitChange(1, e.target.value)}
                                onFocus={(e) => e.target.select()}
                                step="0.01"
                                placeholder="0.00"
                                className="w-full pr-8 pl-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent text-gray-700 font-semibold text-sm transition-all"
                            />
                            <span className="absolute right-3 top-2.5 text-xs text-gray-400 font-bold">%</span>
                        </div>
                    </div>

                    {/* Operator = */}
                    <div className="flex items-center justify-center md:pt-6 text-gray-400 font-bold text-lg select-none">
                        =
                    </div>

                    {/* Remaining % */}
                    <div className="flex-1 min-w-[120px]">
                        <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Remaining %</label>
                        <div className="relative">
                            <input
                                type="text"
                                value={globalRemaining.toFixed(2)}
                                readOnly
                                className="w-full pr-8 pl-4 py-2 border border-emerald-300 bg-emerald-50 rounded-lg text-emerald-700 font-bold text-sm select-none focus:outline-none"
                            />
                            <span className="absolute right-3 top-2.5 text-xs text-emerald-500 font-bold">%</span>
                        </div>
                    </div>

                    {/* Action Button */}
                    {(hasPermission('SPLIT_AMOUNT', 'create') || hasPermission('SPLIT_AMOUNT', 'edit')) && (
                        <div className="md:w-64 md:pt-6">
                            <button
                                onClick={handleSaveAllSplits}
                                disabled={savingAll || isGlobalInvalid || employees.filter(emp => emp.pr_payroll_id !== null).length === 0}
                                className={`w-full px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-lg transition-colors text-sm shadow-xs flex items-center justify-center gap-2 ${(savingAll || isGlobalInvalid || employees.filter(emp => emp.pr_payroll_id !== null).length === 0) ? 'opacity-40 cursor-not-allowed' : ''
                                    }`}
                            >
                                {savingAll ? 'Saving...' : 'Save Splits for All'}
                            </button>
                        </div>
                    )}
                </div>
            </div>

            {/* Employee Split Preview Table */}
            {selectedCompanyId && (
                <div className="bg-white rounded-xl shadow-xs border border-gray-200 overflow-hidden mt-6 animate-fadeIn">
                    <div className="px-6 py-4 border-b border-gray-150 bg-gray-50 flex items-center justify-between">
                        <div>
                            <h3 className="text-sm font-bold text-gray-800 uppercase tracking-wider">Employee Split Details</h3>
                            <p className="text-xs text-gray-500 mt-0.5">Preview of splits based on current settings.</p>
                        </div>
                    </div>
                    {loading ? (
                        <div className="py-16 text-center text-gray-500 italic">
                            <svg className="w-8 h-8 animate-spin text-purple-600 mx-auto mb-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                            </svg>
                            Loading employee details...
                        </div>
                    ) : filteredEmployees.length === 0 ? (
                        <div className="py-16 text-center text-gray-500 border-2 border-dashed border-gray-100 m-6 rounded-lg">
                            No employees found matching the search criteria.
                        </div>
                    ) : (
                        <>
                            <div className="hidden md:block overflow-x-auto">
                                <table className="w-full text-left border-collapse">
                                    <thead>
                                        <tr className="bg-gray-50 border-b border-gray-200">
                                            <th className="py-4 px-4 text-xs font-semibold text-gray-500 uppercase tracking-wider">Employee ID</th>
                                            <th className="py-4 px-4 text-xs font-semibold text-gray-500 uppercase tracking-wider">Employee Name</th>
                                            <th className="py-4 px-4 text-xs font-semibold text-gray-500 uppercase tracking-wider">Department</th>
                                            <th className="py-4 px-4 text-xs font-semibold text-gray-500 uppercase tracking-wider text-right">Net Take-Home</th>
                                            <th className="py-4 px-4 text-xs font-semibold text-gray-500 uppercase tracking-wider text-right">Split 1</th>
                                            <th className="py-4 px-4 text-xs font-semibold text-gray-500 uppercase tracking-wider text-right">Split 2</th>
                                            <th className="py-4 px-4 text-xs font-semibold text-gray-500 uppercase tracking-wider text-right">Total Split</th>
                                            <th className="py-4 px-4 text-xs font-semibold text-gray-500 uppercase tracking-wider text-right">Remaining</th>
                                            <th className="py-4 px-4 text-xs font-semibold text-gray-500 uppercase tracking-wider text-center">Actions</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-150">
                                        {filteredEmployees.map(emp => {
                                            const fields = rowSplits[emp.id] || [
                                                { percentage: '0.00', amount: '0.00' },
                                                { percentage: '0.00', amount: '0.00' }
                                            ];
                                            const p1 = parseFloat(fields[0]?.percentage) || 0;
                                            const p2 = parseFloat(fields[1]?.percentage) || 0;

                                            const a1 = (p1 / 100) * emp.pr_net_salary;
                                            const a2 = (p2 / 100) * emp.pr_net_salary;
                                            const remainingAmount = Math.max(0, emp.pr_net_salary - a1 - a2);

                                            return (
                                                <tr key={emp.id} className="hover:bg-gray-50/50 transition-colors align-middle text-sm">
                                                    <td className="py-4 px-4 font-semibold text-gray-800">{emp.pr_employee_id}</td>
                                                    <td className="py-4 px-4 font-medium text-gray-900">
                                                        {getEmployeeDisplayName(emp)}
                                                        <div className="text-xs text-gray-500 font-normal">{emp.pr_designation_name || 'N/A'}</div>
                                                    </td>
                                                    <td className="py-4 px-4 text-gray-600">{emp.pr_department_name || 'N/A'}</td>
                                                    <td className="py-4 px-4 font-bold text-gray-900 text-right">
                                                        {emp.pr_payroll_id ? formatCurrency(emp.pr_net_salary) : <span className="text-gray-400 font-normal italic text-xs">-</span>}
                                                    </td>
                                                    <td className="py-2 px-4 text-right">
                                                        {emp.pr_payroll_id ? (
                                                            <div className="flex items-center justify-end gap-2">
                                                                <div className="relative w-20">
                                                                    <input
                                                                        type="text"
                                                                        value={fields[0]?.percentage || '0.00'}
                                                                        onChange={(e) => handleRowPercentageChange(emp.id, 0, e.target.value, emp.pr_net_salary)}
                                                                        className="w-full pr-5 pl-2 py-1 text-xs border border-gray-300 rounded text-right focus:outline-none focus:border-purple-500 font-medium"
                                                                    />
                                                                    <span className="absolute right-1.5 top-1.5 text-[10px] text-gray-400 font-bold">%</span>
                                                                </div>
                                                                <span className="text-xs font-semibold text-emerald-600 w-24 text-right inline-block">
                                                                    {formatCurrency(a1)}
                                                                </span>
                                                            </div>
                                                        ) : (
                                                            <span className="text-gray-400 font-normal italic text-xs">-</span>
                                                        )}
                                                    </td>
                                                    <td className="py-2 px-4 text-right">
                                                        {emp.pr_payroll_id ? (
                                                            <div className="flex items-center justify-end gap-2">
                                                                <div className="relative w-20">
                                                                    <input
                                                                        type="text"
                                                                        value={fields[1]?.percentage || '0.00'}
                                                                        onChange={(e) => handleRowPercentageChange(emp.id, 1, e.target.value, emp.pr_net_salary)}
                                                                        className="w-full pr-5 pl-2 py-1 text-xs border border-gray-300 rounded text-right focus:outline-none focus:border-purple-500 font-medium"
                                                                    />
                                                                    <span className="absolute right-1.5 top-1.5 text-[10px] text-gray-400 font-bold">%</span>
                                                                </div>
                                                                <span className="text-xs font-semibold text-emerald-600 w-24 text-right inline-block">
                                                                    {formatCurrency(a2)}
                                                                </span>
                                                            </div>
                                                        ) : (
                                                            <span className="text-gray-400 font-normal italic text-xs">-</span>
                                                        )}
                                                    </td>
                                                    <td className="py-4 px-4 font-bold text-teal-600 text-right">
                                                        {emp.pr_payroll_id ? formatCurrency(a1 + a2) : <span className="text-gray-400 font-normal italic text-xs">-</span>}
                                                    </td>
                                                    <td className="py-4 px-4 font-bold text-purple-700 text-right">
                                                        {emp.pr_payroll_id ? formatCurrency(remainingAmount) : <span className="text-gray-400 font-normal italic text-xs">-</span>}
                                                    </td>
                                                    <td className="py-4 px-4 text-center">
                                                        {emp.pr_payroll_id ? (
                                                            <div className="flex items-center justify-center gap-2">
                                                                {(hasPermission('SPLIT_AMOUNT', 'create') || hasPermission('SPLIT_AMOUNT', 'edit')) && (
                                                                    <button
                                                                        onClick={() => handleSaveRowSplit(emp.id, emp.pr_net_salary, emp.pr_payroll_id)}
                                                                        disabled={savingRowId === emp.id}
                                                                        className="px-3 py-1 bg-emerald-50 text-emerald-700 font-bold border border-emerald-200 rounded-lg hover:bg-emerald-100 transition-colors text-xs shadow-xs"
                                                                    >
                                                                        {savingRowId === emp.id ? 'Saving...' : 'Save'}
                                                                    </button>
                                                                )}
                                                                <button
                                                                    onClick={() => handleViewHistory(emp.id, getEmployeeDisplayName(emp))}
                                                                    className="px-3 py-1 bg-purple-50 text-purple-700 font-bold border border-purple-200 rounded-lg hover:bg-purple-100 transition-colors text-xs shadow-xs"
                                                                >
                                                                    History
                                                                </button>
                                                            </div>
                                                        ) : (
                                                            <span className="text-gray-400 font-normal italic text-xs select-none">
                                                                Unavailable
                                                            </span>
                                                        )}
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>

                            {/* Mobile Cards */}
                            <div className="block md:hidden divide-y divide-gray-150 p-4">
                                {filteredEmployees.map(emp => {
                                    const fields = rowSplits[emp.id] || [
                                        { percentage: '0.00', amount: '0.00' },
                                        { percentage: '0.00', amount: '0.00' }
                                    ];
                                    const p1 = parseFloat(fields[0]?.percentage) || 0;
                                    const p2 = parseFloat(fields[1]?.percentage) || 0;
                                    const a1 = (p1 / 100) * emp.pr_net_salary;
                                    const a2 = (p2 / 100) * emp.pr_net_salary;

                                    return (
                                        <div key={emp.id} className="py-3 space-y-2">
                                            <div className="flex items-center justify-between">
                                                <div>
                                                    <span className="font-bold text-gray-900 text-sm">{getEmployeeDisplayName(emp)}</span>
                                                    <span className="text-xs text-gray-500 block">ID: {emp.pr_employee_id}</span>
                                                </div>
                                                <span className="font-semibold text-gray-800 text-xs">Net: {formatCurrency(emp.pr_net_salary)}</span>
                                            </div>
                                            <div className="grid grid-cols-2 gap-2 text-xs bg-gray-50 p-2 rounded border">
                                                <div>Split 1: {p1}% ({formatCurrency(a1)})</div>
                                                <div>Split 2: {p2}% ({formatCurrency(a2)})</div>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </>
                    )}
                </div>
            )}

            {/* Split History Modal */}
            {historyEmpId !== null && (
                <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center z-50 p-4 transition-opacity duration-300">
                    <div className="bg-white rounded-2xl shadow-2xl max-w-5xl w-full overflow-hidden border border-gray-150 transform transition-all duration-300 flex flex-col max-h-[85vh]">
                        {/* Header */}
                        <div className="px-6 py-4 bg-purple-50/50 border-b border-gray-100 flex items-center justify-between">
                            <div>
                                <h3 className="text-base font-bold text-gray-800">Split Amount History</h3>
                                <p className="text-xs text-gray-500 mt-0.5">Employee: <span className="font-semibold text-purple-700">{historyEmpName}</span></p>
                            </div>
                            <button
                                onClick={() => setHistoryEmpId(null)}
                                className="text-gray-400 hover:text-gray-600 hover:bg-gray-100 p-1.5 rounded-lg transition-colors"
                            >
                                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                </svg>
                            </button>
                        </div>

                        {/* Body */}
                        <div className="p-6 overflow-y-auto flex-1">
                            {loadingHistory ? (
                                <div className="py-12 text-center text-gray-500 italic">
                                    <svg className="w-8 h-8 animate-spin text-purple-600 mx-auto mb-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                                    </svg>
                                    Loading history logs...
                                </div>
                            ) : historyLogs.length === 0 ? (
                                <div className="py-12 text-center text-gray-500 border border-dashed border-gray-200 rounded-xl">
                                    No split history found for this employee.
                                </div>
                            ) : (
                                <div className="border border-gray-200 rounded-xl overflow-x-auto">
                                    <table className="w-full text-left border-collapse min-w-[800px]">
                                        <thead>
                                            <tr className="bg-gray-50 border-b border-gray-200 text-xs font-semibold text-gray-500 uppercase tracking-wider">
                                                <th className="py-3 px-4">Month</th>
                                                <th className="py-3 px-4 text-center">Split 1 %</th>
                                                <th className="py-3 px-4 text-right">Split 1 Amount</th>
                                                <th className="py-3 px-4 text-center">Split 2 %</th>
                                                <th className="py-3 px-4 text-right">Split 2 Amount</th>
                                                <th className="py-3 px-4 text-right font-bold text-teal-700">Total Split</th>
                                                <th className="py-3 px-4 text-right font-bold text-purple-700">Remaining</th>
                                                <th className="py-3 px-4 text-center">Modified By</th>
                                                <th className="py-3 px-4 text-right">Modified At</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-gray-100 text-xs">
                                            {historyLogs.map((log) => {
                                                const totalSplit = log.pr_split_amount || (log.pr_split_1_amount + log.pr_split_2_amount);
                                                const remainingAmt = log.pr_remaining_amount || Math.max(0, log.pr_net_salary - totalSplit);
                                                return (
                                                    <tr key={log.id} className="hover:bg-gray-50/50 transition-colors">
                                                        <td className="py-3 px-4 font-semibold text-gray-700">{log.pr_payroll_month}</td>
                                                        <td className="py-3 px-4 text-center text-gray-600">{log.pr_split_1_percent.toFixed(2)}%</td>
                                                        <td className="py-3 px-4 text-right text-gray-900 font-medium">{formatCurrency(log.pr_split_1_amount)}</td>
                                                        <td className="py-3 px-4 text-center text-gray-600">{log.pr_split_2_percent.toFixed(2)}%</td>
                                                        <td className="py-3 px-4 text-right text-gray-900 font-medium">{formatCurrency(log.pr_split_2_amount)}</td>
                                                        <td className="py-3 px-4 text-right text-teal-600 font-bold">{formatCurrency(totalSplit)}</td>
                                                        <td className="py-3 px-4 text-right text-purple-700 font-bold">{formatCurrency(remainingAmt)}</td>
                                                        <td className="py-3 px-4 text-center text-purple-700 font-medium">{log.changed_by || 'System'}</td>
                                                        <td className="py-3 px-4 text-right text-gray-500 font-mono">
                                                            {new Date(log.changed_at).toLocaleString('en-IN', {
                                                                day: '2-digit',
                                                                month: 'short',
                                                                year: 'numeric',
                                                                hour: '2-digit',
                                                                minute: '2-digit'
                                                            })}
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>

                        {/* Footer */}
                        <div className="px-6 py-4 bg-gray-50 border-t border-gray-150 flex justify-end">
                            <button
                                onClick={() => setHistoryEmpId(null)}
                                className="px-4 py-2 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 text-gray-700 font-semibold text-sm transition-colors"
                            >
                                Close
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
