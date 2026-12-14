'use client';

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Calendar, Check, ChevronDown, Plus, Save, Search, X, Building2, User, Phone, Briefcase, Layers } from 'lucide-react';
import { useModal } from '@/components/ModalProvider';
import { authenticatedFetch } from '@/app/utils/authHelper';

interface EntitlementRow {
    pr_entitlement_id?: number;
    pr_leave_type_id: number;
    pr_leave_name: string;
    pr_leave_code: string;
    pr_is_paid?: number;
    pr_max_per_year?: number;
    pr_year: number;
    pr_total_allocated: string;
    pr_used: number;
    pr_balance: number;
}

export default function EmployeeLeaveEntitlementsPage() {
    const { showAlert } = useModal();

    const [companies, setCompanies] = useState<any[]>([]);
    const [selectedCompanyId, setSelectedCompanyId] = useState<string>('');
    const [departments, setDepartments] = useState<any[]>([]);
    const [selectedDepartmentId, setSelectedDepartmentId] = useState<string>('');
    const [subdepartments, setSubdepartments] = useState<any[]>([]);
    const [selectedSubdepartmentId, setSelectedSubdepartmentId] = useState<string>('');
    const [selectedYear, setSelectedYear] = useState<number>(new Date().getFullYear());

    const [employees, setEmployees] = useState<any[]>([]);
    const [empSearch, setEmpSearch] = useState<string>('');
    const [isEmpDropdownOpen, setIsEmpDropdownOpen] = useState<boolean>(false);
    const [selectedEmployee, setSelectedEmployee] = useState<any>(null);
    const empDropdownRef = useRef<HTMLDivElement>(null);

    const [leaveTypes, setLeaveTypes] = useState<any[]>([]);
    const [entitlements, setEntitlements] = useState<EntitlementRow[]>([]);
    const [loading, setLoading] = useState<boolean>(false);
    const [saving, setSaving] = useState<boolean>(false);

    const [quickModal, setQuickModal] = useState({
        isOpen: false,
        code: '',
        name: '',
        isPaid: 1,
        maxPerYear: '',
        carryForwardAllowed: 0,
        requiresApproval: 1,
        isActive: 1,
    });
    const [addingLeaveType, setAddingLeaveType] = useState(false);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (empDropdownRef.current && !empDropdownRef.current.contains(event.target as Node)) {
                setIsEmpDropdownOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    const fetchCompanies = useCallback(async () => {
        try {
            const res = await authenticatedFetch('/api/company');
            const data = await res.json();
            if (res.ok && Array.isArray(data.data)) {
                setCompanies(data.data);
                if (data.data.length > 0) {
                    setSelectedCompanyId(String(data.data[0].pr_company_id));
                }
            }
        } catch (err) {
            console.error('Failed to fetch companies:', err);
        }
    }, []);

    const fetchDepartments = useCallback(async (companyId: string) => {
        if (!companyId) return;
        try {
            const res = await authenticatedFetch(`/api/department?companyId=${companyId}`);
            const data = await res.json();
            if (res.ok && data.success) {
                setDepartments(data.data || []);
            } else {
                setDepartments([]);
            }
        } catch (err) {
            console.error('Failed to fetch departments:', err);
            setDepartments([]);
        }
    }, []);

    const fetchSubdepartments = useCallback(async (departmentId: string) => {
        if (!departmentId) {
            setSubdepartments([]);
            return;
        }
        try {
            const res = await authenticatedFetch(`/api/department-subcategory?departmentId=${departmentId}`);
            const data = await res.json();
            if (res.ok && data.success) {
                setSubdepartments(data.data || []);
            } else {
                setSubdepartments([]);
            }
        } catch (err) {
            console.error('Failed to fetch subdepartments:', err);
            setSubdepartments([]);
        }
    }, []);

    const fetchEmployees = useCallback(async (companyId: string) => {
        if (!companyId) return;
        try {
            const res = await authenticatedFetch(`/api/employee?companyId=${companyId}`);
            const data = await res.json();
            if (res.ok && data.success) {
                const list = Array.isArray(data.data) ? data.data : [];
                setEmployees(list);
            }
        } catch (err) {
            console.error('Failed to fetch employees:', err);
        }
    }, []);

    const fetchLeaveTypes = useCallback(async (companyId: string) => {
        if (!companyId) return;
        try {
            const res = await authenticatedFetch(`/api/leave-type?pr_company_id=${companyId}`);
            const data = await res.json();
            if (res.ok && data.success) {
                setLeaveTypes((data.data || []).filter((lt: any) => lt.pr_is_active === 1 || lt.pr_is_active === undefined));
            }
        } catch (err) {
            console.error('Failed to fetch leave types:', err);
        }
    }, []);

    const fetchEmployeeEntitlements = useCallback(async (emp: any, companyId: string, year: number) => {
        if (!emp) {
            setEntitlements([]);
            return;
        }
        const empId = emp.pr_employee_id ?? emp.id;
        setLoading(true);
        try {
            const res = await authenticatedFetch(
                `/api/employee-leave-entitlements?employeeId=${empId}&companyId=${companyId}&year=${year}`
            );
            const data = await res.json();
            if (res.ok && data.success) {
                const rows: EntitlementRow[] = (data.data || []).map((row: any) => {
                    const alloc = Number(row.pr_total_allocated || 0);
                    const used = Number(row.pr_used || 0);
                    return {
                        pr_entitlement_id: row.pr_entitlement_id,
                        pr_leave_type_id: Number(row.pr_leave_type_id),
                        pr_leave_name: row.pr_leave_name,
                        pr_leave_code: row.pr_leave_code,
                        pr_is_paid: row.pr_is_paid,
                        pr_max_per_year: row.pr_max_per_year,
                        pr_year: Number(row.pr_year || year),
                        pr_total_allocated: alloc > 0 ? String(alloc) : '',
                        pr_used: used,
                        pr_balance: Math.max(0, Number((alloc - used).toFixed(2))),
                    };
                });
                setEntitlements(rows);
            }
        } catch (err) {
            console.error('Failed to fetch employee leave entitlements:', err);
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        fetchCompanies();
    }, [fetchCompanies]);

    useEffect(() => {
        if (selectedCompanyId) {
            setSelectedDepartmentId('');
            setSelectedSubdepartmentId('');
            setSubdepartments([]);
            fetchDepartments(selectedCompanyId);
            fetchEmployees(selectedCompanyId);
            fetchLeaveTypes(selectedCompanyId);
        }
    }, [selectedCompanyId, fetchDepartments, fetchEmployees, fetchLeaveTypes]);

    useEffect(() => {
        setSelectedSubdepartmentId('');
        if (selectedDepartmentId) {
            fetchSubdepartments(selectedDepartmentId);
        } else {
            setSubdepartments([]);
        }
    }, [selectedDepartmentId, fetchSubdepartments]);

    const deptFilteredEmployees = useMemo(() => {
        return employees.filter((emp: any) => {
            if (selectedDepartmentId && String(emp.pr_department_id || '') !== selectedDepartmentId) {
                return false;
            }
            if (
                selectedSubdepartmentId &&
                String(emp.pr_subcategory_id ?? emp.pr_subdepartment_id ?? '') !== selectedSubdepartmentId
            ) {
                return false;
            }
            return true;
        });
    }, [employees, selectedDepartmentId, selectedSubdepartmentId]);

    const filteredEmployees = useMemo(() => {
        const q = empSearch.trim().toLowerCase();
        if (!q) return deptFilteredEmployees;
        return deptFilteredEmployees.filter((emp: any) => {
            const fullName = (emp.pr_full_name || `${emp.pr_first_name || ''} ${emp.pr_last_name || ''}`).toLowerCase();
            const empIdStr = String(emp.pr_employee_id ?? emp.id ?? '').toLowerCase();
            const dept = String(emp.pr_department_name || '').toLowerCase();
            return fullName.includes(q) || empIdStr.includes(q) || dept.includes(q);
        });
    }, [deptFilteredEmployees, empSearch]);

    useEffect(() => {
        if (deptFilteredEmployees.length === 0) {
            setSelectedEmployee(null);
            return;
        }
        setSelectedEmployee((prev: any) => {
            if (
                prev &&
                deptFilteredEmployees.some(
                    (e: any) => String(e.pr_employee_id ?? e.id) === String(prev.pr_employee_id ?? prev.id)
                )
            ) {
                return prev;
            }
            return deptFilteredEmployees[0];
        });
    }, [deptFilteredEmployees]);

    useEffect(() => {
        if (selectedEmployee && selectedCompanyId) {
            fetchEmployeeEntitlements(selectedEmployee, selectedCompanyId, selectedYear);
        } else {
            setEntitlements([]);
        }
    }, [selectedEmployee, selectedCompanyId, selectedYear, fetchEmployeeEntitlements]);

    const handleToggleLeaveType = (lt: any) => {
        const ltId = Number(lt.pr_leave_type_id);
        const exists = entitlements.some((e) => e.pr_leave_type_id === ltId);
        if (exists) {
            setEntitlements((prev) => prev.filter((e) => e.pr_leave_type_id !== ltId));
        } else {
            const defaultAlloc = lt.pr_max_per_year ? String(lt.pr_max_per_year) : '';
            const numAlloc = Number(defaultAlloc) || 0;
            setEntitlements((prev) => [
                ...prev,
                {
                    pr_leave_type_id: ltId,
                    pr_leave_name: lt.pr_leave_name,
                    pr_leave_code: lt.pr_leave_code,
                    pr_is_paid: lt.pr_is_paid,
                    pr_max_per_year: lt.pr_max_per_year,
                    pr_year: selectedYear,
                    pr_total_allocated: defaultAlloc,
                    pr_used: 0,
                    pr_balance: numAlloc,
                },
            ]);
        }
    };

    const handleAllocatedChange = (leaveTypeId: number, value: string) => {
        setEntitlements((prev) =>
            prev.map((item) => {
                if (item.pr_leave_type_id !== leaveTypeId) return item;
                const allocNum = Math.max(0, Number(value) || 0);
                const balance = Math.max(0, Number((allocNum - item.pr_used).toFixed(2)));
                return {
                    ...item,
                    pr_total_allocated: value,
                    pr_balance: balance,
                };
            })
        );
    };

    const handleSave = async () => {
        if (!selectedEmployee || !selectedCompanyId) {
            await showAlert('Please select an employee first.', 'warning');
            return;
        }
        setSaving(true);
        try {
            const empId = selectedEmployee.pr_employee_id ?? selectedEmployee.id;
            const res = await authenticatedFetch('/api/employee-leave-entitlements', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    employeeId: empId,
                    companyId: Number(selectedCompanyId),
                    year: selectedYear,
                    entitlements: entitlements.map((e) => ({
                        pr_leave_type_id: e.pr_leave_type_id,
                        pr_year: e.pr_year,
                        pr_total_allocated: Number(e.pr_total_allocated) || 0,
                        pr_used: Number(e.pr_used) || 0,
                    })),
                }),
            });
            const data = await res.json();
            if (res.ok && data.success) {
                await showAlert('Leave entitlements saved successfully!', 'success');
                await fetchEmployeeEntitlements(selectedEmployee, selectedCompanyId, selectedYear);
            } else {
                await showAlert(data.message || 'Failed to save leave entitlements', 'error');
            }
        } catch (err: any) {
            await showAlert(err?.message || 'Error saving leave entitlements', 'error');
        } finally {
            setSaving(false);
        }
    };

    const handleQuickAddLeaveType = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!quickModal.name.trim() || !quickModal.code.trim() || !selectedCompanyId) return;
        setAddingLeaveType(true);
        try {
            const res = await authenticatedFetch('/api/leave-type', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pr_company_id: Number(selectedCompanyId),
                    pr_leave_code: quickModal.code.toUpperCase().trim(),
                    pr_leave_name: quickModal.name.trim(),
                    pr_is_paid: quickModal.isPaid,
                    pr_max_per_year: parseInt(quickModal.maxPerYear || '0', 10),
                    pr_carry_forward_allowed: quickModal.carryForwardAllowed,
                    pr_requires_approval: quickModal.requiresApproval,
                    pr_is_active: quickModal.isActive,
                }),
            });
            const data = await res.json();
            if (res.ok && data.success) {
                await fetchLeaveTypes(selectedCompanyId);
                setQuickModal({
                    isOpen: false,
                    code: '',
                    name: '',
                    isPaid: 1,
                    maxPerYear: '',
                    carryForwardAllowed: 0,
                    requiresApproval: 1,
                    isActive: 1,
                });
                await showAlert('Leave Type added successfully', 'success');
            } else {
                await showAlert(data.message || 'Failed to add leave type', 'error');
            }
        } catch (err: any) {
            await showAlert(err?.message || 'Error adding leave type', 'error');
        } finally {
            setAddingLeaveType(false);
        }
    };

    const empDisplayName = selectedEmployee
        ? (selectedEmployee.pr_full_name || `${selectedEmployee.pr_first_name || ''} ${selectedEmployee.pr_last_name || ''}`.trim())
        : '';
    const empNumericId = selectedEmployee ? (selectedEmployee.pr_employee_id ?? selectedEmployee.id) : '';
    const empInitial = empDisplayName ? empDisplayName.charAt(0).toUpperCase() : 'E';

    return (
        <div className="min-h-screen bg-gray-50 p-1.5 sm:p-2">
            <div className="w-full space-y-3">
                {/* Header & Filters Card */}
                <div className="bg-white border border-gray-200 rounded-xl shadow-xs">
                    <div className="px-4 py-3 border-b border-gray-200 flex flex-wrap items-center justify-between gap-3">
                        <div>
                            <h1 className="text-xl md:text-2xl font-bold text-gray-900 tracking-tight">
                                Leave Allocation
                            </h1>
                            <p className="text-gray-500 text-xs sm:text-sm mt-0.5">
                                Allocate and configure yearly leave days per employee
                            </p>
                        </div>

                        <button
                            type="button"
                            onClick={handleSave}
                            disabled={saving || !selectedEmployee}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-700 text-white text-sm font-bold shadow-xs transition-colors disabled:opacity-50 cursor-pointer"
                        >
                            <Save className="w-4 h-4" />
                            {saving ? 'Saving...' : 'Save Leave Allocation'}
                        </button>
                    </div>

                    <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
                        {/* Year */}
                        <div>
                            <label className="block text-xs font-bold uppercase tracking-wide text-gray-600 mb-1.5">
                                Year
                            </label>
                            <select
                                value={selectedYear}
                                onChange={(e) => setSelectedYear(Number(e.target.value))}
                                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-800 bg-white focus:ring-2 focus:ring-purple-500/20 focus:border-purple-500 outline-none h-[38px]"
                            >
                                {[selectedYear - 1, selectedYear, selectedYear + 1].map((yr) => (
                                    <option key={yr} value={yr}>
                                        {yr}
                                    </option>
                                ))}
                            </select>
                        </div>

                        {/* Department */}
                        <div>
                            <label className="block text-xs font-bold uppercase tracking-wide text-gray-600 mb-1.5">
                                Department
                            </label>
                            <select
                                value={selectedDepartmentId}
                                onChange={(e) => setSelectedDepartmentId(e.target.value)}
                                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-800 bg-white focus:ring-2 focus:ring-purple-500/20 focus:border-purple-500 outline-none h-[38px]"
                            >
                                <option value="">All Departments</option>
                                {departments.map((d: any) => (
                                    <option key={d.pr_department_id} value={String(d.pr_department_id)}>
                                        {d.pr_department_name}
                                    </option>
                                ))}
                            </select>
                        </div>

                        {/* Sub-Department */}
                        <div>
                            <label className="block text-xs font-bold uppercase tracking-wide text-gray-600 mb-1.5">
                                Sub-Department
                            </label>
                            <select
                                value={selectedSubdepartmentId}
                                onChange={(e) => setSelectedSubdepartmentId(e.target.value)}
                                disabled={!selectedDepartmentId}
                                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-800 bg-white focus:ring-2 focus:ring-purple-500/20 focus:border-purple-500 outline-none h-[38px] disabled:bg-gray-100 disabled:text-gray-400"
                            >
                                <option value="">All Sub-Departments</option>
                                {subdepartments.map((sd: any) => {
                                    const sdId = sd.pr_subcategory_id ?? sd.pr_subdepartment_id ?? sd.id;
                                    const sdName = sd.pr_subcategory_name ?? sd.pr_subdepartment_name ?? sd.name;
                                    return (
                                        <option key={sdId} value={String(sdId)}>
                                            {sdName}
                                        </option>
                                    );
                                })}
                            </select>
                        </div>

                        {/* Inline Searchable Employee Dropdown */}
                        <div className="relative" ref={empDropdownRef}>
                            <label className="block text-xs font-bold uppercase tracking-wide text-gray-600 mb-1.5">
                                Employee
                            </label>
                            <div className="relative">
                                <input
                                    type="text"
                                    value={
                                        isEmpDropdownOpen
                                            ? empSearch
                                            : selectedEmployee
                                                ? `${empDisplayName} (ID: ${empNumericId})`
                                                : empSearch
                                    }
                                    placeholder={
                                        selectedEmployee
                                            ? `${empDisplayName} (ID: ${empNumericId})`
                                            : 'Search by name or ID...'
                                    }
                                    onFocus={() => {
                                        setEmpSearch('');
                                        setIsEmpDropdownOpen(true);
                                    }}
                                    onClick={() => setIsEmpDropdownOpen(true)}
                                    onChange={(e) => {
                                        setEmpSearch(e.target.value);
                                        setIsEmpDropdownOpen(true);
                                    }}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Escape') {
                                            setIsEmpDropdownOpen(false);
                                        }
                                    }}
                                    className="w-full pl-3 pr-14 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-800 bg-white hover:border-purple-500 focus:ring-2 focus:ring-purple-500/20 focus:border-purple-500 outline-none h-[38px]"
                                />
                                {(empSearch || selectedEmployee) && (
                                    <button
                                        type="button"
                                        title="Clear"
                                        onClick={() => {
                                            setEmpSearch('');
                                            setSelectedEmployee(null);
                                            setIsEmpDropdownOpen(true);
                                        }}
                                        className="absolute right-8 top-1/2 -translate-y-1/2 p-0.5 text-gray-400 hover:text-gray-600 cursor-pointer"
                                    >
                                        <X className="w-3.5 h-3.5" />
                                    </button>
                                )}
                                <button
                                    type="button"
                                    aria-label="Toggle employees"
                                    onClick={() => setIsEmpDropdownOpen((prev) => !prev)}
                                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-700 cursor-pointer"
                                >
                                    <ChevronDown className={`w-4 h-4 transition-transform ${isEmpDropdownOpen ? 'rotate-180 text-purple-600' : ''}`} />
                                </button>
                            </div>

                            {isEmpDropdownOpen && (
                                <div className="absolute right-0 mt-1 w-full min-w-[260px] bg-white border border-gray-200 rounded-lg shadow-lg z-40 overflow-hidden">
                                    <div className="max-h-64 overflow-y-auto divide-y divide-gray-100">
                                        {filteredEmployees.length === 0 ? (
                                            <div className="px-3 py-4 text-sm text-gray-500 text-center">
                                                No Employees Found
                                            </div>
                                        ) : (
                                            filteredEmployees.map((emp: any) => {
                                                const empId = emp.pr_employee_id ?? emp.id;
                                                const name = emp.pr_full_name || `${emp.pr_first_name || ''} ${emp.pr_last_name || ''}`.trim();
                                                const isCurrent = selectedEmployee && String(empNumericId) === String(empId);
                                                return (
                                                    <button
                                                        key={empId}
                                                        type="button"
                                                        onClick={() => {
                                                            setSelectedEmployee(emp);
                                                            setEmpSearch('');
                                                            setIsEmpDropdownOpen(false);
                                                        }}
                                                        className={`w-full text-left px-3 py-2 text-sm flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                                                            isCurrent
                                                                ? 'bg-purple-50 text-purple-800 font-bold'
                                                                : 'text-gray-800 hover:bg-gray-50 font-medium'
                                                        }`}
                                                    >
                                                        <span className="truncate">
                                                            {name} <span className="text-gray-500">(ID: {empId})</span>
                                                        </span>
                                                        {isCurrent && <Check className="w-4 h-4 text-purple-600 shrink-0" />}
                                                    </button>
                                                );
                                            })
                                        )}
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                {/* Selected Employee Header Card */}
                {selectedEmployee && (
                    <div className="bg-white border border-gray-200 rounded-xl shadow-xs p-3.5 flex items-center gap-4">
                        <div className="w-11 h-11 rounded-full bg-purple-50 border border-purple-200 flex items-center justify-center text-purple-700 font-bold text-lg">
                            {empInitial}
                        </div>
                        <div className="space-y-0.5">
                            <div className="flex items-center gap-2 flex-wrap">
                                <h2 className="text-base font-extrabold text-gray-900 uppercase tracking-tight">
                                    {empDisplayName}
                                </h2>
                                <span className="px-2 py-0.5 text-[11px] font-bold bg-gray-100 text-gray-700 border border-gray-200 rounded">
                                    ID: {empNumericId}
                                </span>
                            </div>
                            <div className="flex items-center gap-4 text-xs text-gray-500 flex-wrap">
                                {selectedEmployee.pr_phone && (
                                    <span className="inline-flex items-center gap-1">
                                        <Phone className="w-3 h-3" />
                                        {selectedEmployee.pr_phone}
                                    </span>
                                )}
                                {selectedEmployee.pr_department_name && (
                                    <span className="inline-flex items-center gap-1">
                                        <Building2 className="w-3 h-3" />
                                        {selectedEmployee.pr_department_name}
                                    </span>
                                )}
                                {selectedEmployee.pr_designation_name && (
                                    <span className="inline-flex items-center gap-1">
                                        <Briefcase className="w-3 h-3" />
                                        {selectedEmployee.pr_designation_name}
                                    </span>
                                )}
                            </div>
                        </div>
                    </div>
                )}

                {/* Leave Entitlements Card */}
                <div className="bg-white border border-gray-200 rounded-xl shadow-xs overflow-hidden">
                    <div className="bg-gray-100 px-4 py-2.5 border-b border-gray-200 flex items-center gap-2">
                        <Calendar className="w-4 h-4 text-gray-800" />
                        <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-gray-800">
                            LEAVE ALLOCATION
                        </h3>
                    </div>

                    <div className="p-4 space-y-5">
                        {/* Select Leave Types */}
                        <div className="space-y-3">
                            <div className="flex items-center justify-between">
                                <h4 className="text-sm font-bold text-gray-800">Select Leave Types</h4>
                                <button
                                    type="button"
                                    onClick={() => setQuickModal((prev) => ({ ...prev, isOpen: true }))}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 text-xs font-bold transition-colors cursor-pointer"
                                >
                                    <Plus className="w-3.5 h-3.5" />
                                    Add Leave Type
                                </button>
                            </div>

                            {leaveTypes.length === 0 ? (
                                <p className="text-sm text-gray-500">No active leave types configured for this company.</p>
                            ) : (
                                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                                    {leaveTypes.map((lt: any) => {
                                        const isSelected = entitlements.some(
                                            (e) => e.pr_leave_type_id === Number(lt.pr_leave_type_id)
                                        );
                                        const isPaid = lt.pr_is_paid === 1;
                                        return (
                                            <button
                                                key={lt.pr_leave_type_id}
                                                type="button"
                                                onClick={() => handleToggleLeaveType(lt)}
                                                className={`text-left p-4 rounded-xl border-2 transition-all cursor-pointer flex items-start justify-between gap-2 ${
                                                    isSelected
                                                        ? 'border-purple-600 bg-purple-50/40 shadow-xs'
                                                        : 'border-gray-200 bg-white hover:border-gray-300'
                                                }`}
                                            >
                                                <div className="space-y-2">
                                                    <div>
                                                        <div className="text-sm font-bold text-gray-900">
                                                            {lt.pr_leave_name}
                                                        </div>
                                                        <div className="text-xs text-gray-500">
                                                            Code: {lt.pr_leave_code}
                                                        </div>
                                                    </div>
                                                    <div className="flex items-center gap-2 flex-wrap">
                                                        <span
                                                            className={`px-2 py-0.5 text-[11px] font-bold rounded ${
                                                                isPaid
                                                                    ? 'bg-emerald-100 text-emerald-700'
                                                                    : 'bg-gray-100 text-gray-700'
                                                            }`}
                                                        >
                                                            {isPaid ? 'Paid' : 'Unpaid'}
                                                        </span>
                                                        <span className="px-2 py-0.5 text-[11px] font-semibold rounded bg-blue-50 text-blue-700">
                                                            Max: {lt.pr_max_per_year || 0}/year
                                                        </span>
                                                    </div>
                                                </div>
                                                {isSelected && (
                                                    <Check className="w-5 h-5 text-purple-600 shrink-0 mt-0.5" />
                                                )}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>

                        <hr className="border-gray-200" />

                        {/* Configured Leave Entitlements */}
                        <div className="space-y-3">
                            <h4 className="text-sm font-bold text-gray-800">Configured Leave Allocation</h4>

                            {loading ? (
                                <p className="text-sm text-gray-500">Loading entitlements...</p>
                            ) : entitlements.length === 0 ? (
                                <p className="text-sm text-gray-500">
                                    Select one or more leave types above to allocate leave days for this employee.
                                </p>
                            ) : (
                                <div className="space-y-3">
                                    {entitlements.map((ent) => (
                                        <div
                                            key={ent.pr_leave_type_id}
                                            className="border border-gray-200 rounded-xl p-4 bg-white space-y-3"
                                        >
                                            <div className="flex items-start justify-between">
                                                <div>
                                                    <div className="text-sm font-bold text-gray-900">
                                                        {ent.pr_leave_name}
                                                    </div>
                                                    <div className="text-xs text-gray-500">
                                                        Code: {ent.pr_leave_code}
                                                    </div>
                                                </div>
                                                <button
                                                    type="button"
                                                    onClick={() =>
                                                        setEntitlements((prev) =>
                                                            prev.filter((e) => e.pr_leave_type_id !== ent.pr_leave_type_id)
                                                        )
                                                    }
                                                    className="text-red-500 hover:text-red-700 p-1 rounded cursor-pointer"
                                                    title="Remove"
                                                >
                                                    <X className="w-4 h-4" />
                                                </button>
                                            </div>

                                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                                                <div>
                                                    <label className="block text-xs font-semibold text-gray-600 mb-1">
                                                        Year
                                                    </label>
                                                    <input
                                                        type="text"
                                                        readOnly
                                                        value={ent.pr_year}
                                                        className="w-full px-3 py-2 border border-gray-200 rounded-lg bg-gray-100 text-sm font-semibold text-gray-700"
                                                    />
                                                </div>
                                                <div>
                                                    <label className="block text-xs font-semibold text-gray-600 mb-1">
                                                        Total Allocated
                                                    </label>
                                                    <input
                                                        type="number"
                                                        min="0"
                                                        step="0.5"
                                                        value={ent.pr_total_allocated}
                                                        onChange={(e) =>
                                                            handleAllocatedChange(ent.pr_leave_type_id, e.target.value)
                                                        }
                                                        placeholder="Enter days"
                                                        className="w-full px-3 py-2 border-2 border-purple-400 focus:border-purple-600 rounded-lg bg-white text-sm font-semibold text-gray-900 outline-none"
                                                    />
                                                </div>
                                                <div>
                                                    <label className="block text-xs font-semibold text-gray-600 mb-1">
                                                        Used Days
                                                    </label>
                                                    <input
                                                        type="text"
                                                        readOnly
                                                        value={ent.pr_used}
                                                        className="w-full px-3 py-2 border border-gray-200 rounded-lg bg-gray-100 text-sm font-semibold text-gray-700"
                                                    />
                                                </div>
                                                <div>
                                                    <label className="block text-xs font-semibold text-gray-600 mb-1">
                                                        Balance (Auto-calculated)
                                                    </label>
                                                    <input
                                                        type="text"
                                                        readOnly
                                                        value={ent.pr_balance}
                                                        className="w-full px-3 py-2 border border-gray-200 rounded-lg bg-gray-100 text-sm font-semibold text-gray-700"
                                                    />
                                                </div>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </div>

            {/* Quick Add Leave Type Modal */}
            {quickModal.isOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
                    <div className="bg-white rounded-xl shadow-xl w-full max-w-md overflow-hidden">
                        <div className="px-4 py-3 border-b border-gray-200 flex items-center justify-between bg-gray-50">
                            <h3 className="text-sm font-bold text-gray-900">Add New Leave Type</h3>
                            <button
                                type="button"
                                onClick={() => setQuickModal((prev) => ({ ...prev, isOpen: false }))}
                                className="text-gray-400 hover:text-gray-600 cursor-pointer"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        <form onSubmit={handleQuickAddLeaveType} className="p-4 space-y-3">
                            <div>
                                <label className="block text-xs font-bold text-gray-700 mb-1">Leave Code *</label>
                                <input
                                    type="text"
                                    required
                                    value={quickModal.code}
                                    onChange={(e) => setQuickModal((prev) => ({ ...prev, code: e.target.value }))}
                                    placeholder="e.g. CL, SL"
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm outline-none focus:ring-2 focus:ring-purple-500"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-gray-700 mb-1">Leave Name *</label>
                                <input
                                    type="text"
                                    required
                                    value={quickModal.name}
                                    onChange={(e) => setQuickModal((prev) => ({ ...prev, name: e.target.value }))}
                                    placeholder="e.g. Casual Leave"
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm outline-none focus:ring-2 focus:ring-purple-500"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-gray-700 mb-1">Max Per Year</label>
                                <input
                                    type="number"
                                    min="0"
                                    value={quickModal.maxPerYear}
                                    onChange={(e) => setQuickModal((prev) => ({ ...prev, maxPerYear: e.target.value }))}
                                    placeholder="e.g. 12"
                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm outline-none focus:ring-2 focus:ring-purple-500"
                                />
                            </div>
                            <div className="flex items-center gap-2">
                                <input
                                    id="quick_paid"
                                    type="checkbox"
                                    checked={quickModal.isPaid === 1}
                                    onChange={(e) => setQuickModal((prev) => ({ ...prev, isPaid: e.target.checked ? 1 : 0 }))}
                                />
                                <label htmlFor="quick_paid" className="text-sm font-medium text-gray-700">
                                    Paid Leave
                                </label>
                            </div>
                            <div className="flex justify-end gap-2 pt-2">
                                <button
                                    type="button"
                                    onClick={() => setQuickModal((prev) => ({ ...prev, isOpen: false }))}
                                    className="px-4 py-2 text-sm font-semibold text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200 cursor-pointer"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={addingLeaveType}
                                    className="px-4 py-2 text-sm font-bold text-white bg-purple-600 rounded-lg hover:bg-purple-700 disabled:opacity-50 cursor-pointer"
                                >
                                    {addingLeaveType ? 'Adding...' : 'Save Leave Type'}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </div>
    );
}
