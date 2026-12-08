'use client';

import { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { useModal } from '@/components/ModalProvider';
import { authenticatedFetch } from "@/app/utils/authHelper";
import { getEmployeeDisplayName } from '@/lib/utils/employeeFilter';
interface ITDEntry {
    pr_itd_id: number;
    pr_employee_id: number;
    pr_financial_year: string;
    pr_regime: 'OLD' | 'NEW';
    pr_80c_amount: number;
    pr_80d_amount: number;
    pr_hra_amount: number;
    pr_lta_amount: number;
    pr_other_deductions: number;
    pr_total_amount?: number;
    pr_first_name: string;
    pr_last_name: string;
    pr_employee_code: string;
    pr_company_name: string;
    pr_department_id?: number;
}

export default function ITDPage() {
    const { hasPermission } = usePermissions();
    const router = useRouter();
    const { showAlert, showConfirm } = useModal();
    const [entries, setEntries] = useState<ITDEntry[]>([]);
    const [companies, setCompanies] = useState<any[]>([]);
    const [employees, setEmployees] = useState<any[]>([]);
    const [selectedCompanyId, setSelectedCompanyId] = useState<string>('');
    const [departments, setDepartments] = useState<any[]>([]);
    const [selectedDepartmentId, setSelectedDepartmentId] = useState<string>('');
    const [selectedFinancialYear, setSelectedFinancialYear] = useState<string>('2025-2026');
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [showForm, setShowForm] = useState(false);
    const [formData, setFormData] = useState({
        pr_employee_id: '',
        pr_financial_year: '2025-2026',
        pr_regime: 'NEW',
        pr_80c_amount: 0,
        pr_80d_amount: 0,
        pr_hra_amount: 0,
        pr_lta_amount: 0,
        pr_other_deductions: 0
    });

    const financialYears = ['2023-2024', '2024-2025', '2025-2026', '2026-2027'];

    useEffect(() => { fetchCompanies(); }, []);

    useEffect(() => {
        if (selectedCompanyId) {
            fetchEmployees(selectedCompanyId);
            fetchDepartments(selectedCompanyId);
            setSelectedDepartmentId('');
        }
    }, [selectedCompanyId]);

    useEffect(() => { fetchEntries(); }, [selectedCompanyId, selectedFinancialYear, selectedDepartmentId]);

    const selectedCompany = useMemo(() => {
        return companies.find(c => String(c.pr_company_id) === String(selectedCompanyId));
    }, [companies, selectedCompanyId]);

    const fetchCompanies = async () => {
        try {
            const res = await authenticatedFetch('/api/company');
            const data = await res.json();
            if (res.ok) {
                setCompanies(data.data || []);
                if (data.data?.length > 0 && !selectedCompanyId) {
                    const firstCompanyId = String(data.data[0].pr_company_id);
                    setSelectedCompanyId(firstCompanyId);
                    fetchEmployees(firstCompanyId);
                }
            }
        } catch (err) { console.error(err); }
    };

    const fetchDepartments = async (companyId: string) => {
        try {
            const res = await authenticatedFetch(`/api/department?companyId=${companyId}`);
            const data = await res.json();
            if (res.ok && data.success) setDepartments(data.data || []);
        } catch (err) { console.error(err); }
    };

    const fetchEmployees = async (companyId: string) => {
        try {
            const res = await authenticatedFetch(`/api/employee?companyId=${companyId}`);
            const data = await res.json();
            if (res.ok && data.success) setEmployees(data.data || []);
        } catch (err) { console.error(err); }
    };

    const fetchEntries = async () => {
        setLoading(true);
        try {
            const params = new URLSearchParams();
            if (selectedCompanyId) params.append('companyId', selectedCompanyId);
            if (selectedFinancialYear) params.append('financialYear', selectedFinancialYear);
            if (selectedDepartmentId) params.append('departmentId', selectedDepartmentId);
            const res = await authenticatedFetch(`/api/itd?${params.toString()}`);
            const data = await res.json();
            if (res.ok) setEntries(data.data || []);
        } catch (err) { console.error(err); } finally { setLoading(false); }
    };

    const handleSubmit = async () => {
        if (!formData.pr_employee_id) { await showAlert('Please select an employee', 'error'); return; }
        setSaving(true);
        try {
            const res = await authenticatedFetch('/api/itd', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(formData)
            });
            const data = await res.json();
            if (res.ok && data.success) {
                setShowForm(false);
                resetForm();
                fetchEntries();
            } else { await showAlert(data.message || 'Failed to save', 'error'); }
        } catch (err) { await showAlert('Failed to save', 'error'); } finally { setSaving(false); }
    };

    const resetForm = () => {
        setFormData({
            pr_employee_id: '',
            pr_financial_year: selectedFinancialYear,
            pr_regime: 'NEW',
            pr_80c_amount: 0,
            pr_80d_amount: 0,
            pr_hra_amount: 0,
            pr_lta_amount: 0,
            pr_other_deductions: 0
        });
    };

    const handleEdit = (entry: ITDEntry) => {
        setFormData({
            pr_employee_id: String(entry.pr_employee_id),
            pr_financial_year: entry.pr_financial_year,
            pr_regime: entry.pr_regime,
            pr_80c_amount: entry.pr_80c_amount,
            pr_80d_amount: entry.pr_80d_amount,
            pr_hra_amount: entry.pr_hra_amount,
            pr_lta_amount: entry.pr_lta_amount,
            pr_other_deductions: entry.pr_other_deductions
        });
        setShowForm(true);
    };

    const handleDelete = async (id: number) => {
        if (!await showConfirm('Delete this ITD entry?')) return;
        try {
            const res = await authenticatedFetch(`/api/itd?id=${id}`, { method: 'DELETE' });
            if (res.ok) fetchEntries();
        } catch (err) { console.error(err); }
    };

    const formatCurrency = (val: any) => {
        const num = Number(val) || 0;
        return num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    };

    const getTotalDeductions = (entry: ITDEntry) => {
        if (entry.pr_total_amount !== undefined && entry.pr_total_amount !== null && !isNaN(Number(entry.pr_total_amount))) {
            return Number(entry.pr_total_amount);
        }
        return (
            (Number(entry.pr_80c_amount) || 0) +
            (Number(entry.pr_80d_amount) || 0) +
            (Number(entry.pr_hra_amount) || 0) +
            (Number(entry.pr_lta_amount) || 0) +
            (Number(entry.pr_other_deductions) || 0)
        );
    };

    const memoizedTableRows = useMemo(() => {
        return entries.map((entry) => (
            <tr key={entry.pr_itd_id} className="hover:bg-gray-50">
                <td className="px-6 py-4">
                    <p className="text-sm font-medium text-gray-900">{getEmployeeDisplayName(entry)}</p>
                    <p className="text-xs text-gray-500">ID: {entry.pr_employee_id}</p>
                </td>
                <td className="px-6 py-4 text-sm text-gray-900">{entry.pr_financial_year}</td>
                <td className="px-6 py-4"><span className={`px-2 py-1 rounded text-xs font-medium ${entry.pr_regime === 'NEW' ? 'bg-green-100 text-green-800' : 'bg-blue-100 text-blue-800'}`}>{entry.pr_regime}</span></td>
                <td className="px-6 py-4 text-sm text-gray-900">₹{formatCurrency(entry.pr_80c_amount)}</td>
                <td className="px-6 py-4 text-sm text-gray-900">₹{formatCurrency(entry.pr_80d_amount)}</td>
                <td className="px-6 py-4 text-sm text-gray-900">₹{formatCurrency(entry.pr_hra_amount)}</td>
                <td className="px-6 py-4 text-sm text-gray-900">₹{formatCurrency(entry.pr_lta_amount)}</td>
                <td className="px-6 py-4 text-sm text-gray-900">₹{formatCurrency(entry.pr_other_deductions)}</td>
                <td className="px-6 py-4 text-sm font-bold text-gray-900">₹{formatCurrency(getTotalDeductions(entry))}</td>
                <td className="px-6 py-4">
                    <div className="flex items-center gap-2">
                        <button onClick={() => handleEdit(entry)} className="p-2 text-blue-600 hover:bg-blue-50 rounded-lg">
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /></svg>
                        </button>
                        <button onClick={() => handleDelete(entry.pr_itd_id)} className="p-2 text-red-600 hover:bg-red-50 rounded-lg">
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                        </button>
                    </div>
                </td>
            </tr>
        ));
    }, [entries, handleEdit, handleDelete, getTotalDeductions]);

    const filteredEntries = useMemo(() => {
        return entries.filter(entry => {
            if (selectedDepartmentId && (entry as any).pr_department_id !== parseInt(selectedDepartmentId)) return false;
            return true;
        });
    }, [entries, selectedDepartmentId]);

    const filteredEmployeesInForm = useMemo(() => {
        if (!selectedDepartmentId) return employees;
        return employees.filter(e => e.pr_department_id === parseInt(selectedDepartmentId));
    }, [employees, selectedDepartmentId]);


    if (!hasPermission('ITD', 'view')) {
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
                        <p className="text-gray-600">You don't have permission to view Income Tax Declarations.</p>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-gray-50 p-4 md:p-6 lg:p-8">
            <div className="w-full">
                <div className="mb-8">

                    <div className="mt-4 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
                        <div>
                            <h1 className="text-2xl md:text-3xl font-bold text-gray-900">Income Tax Declarations</h1>
                            <p className="text-gray-600 mt-2">Manage employee tax declarations</p>
                        </div>
                        {hasPermission('ITD', 'create') ? (
                                <button
                                    onClick={() => { resetForm(); setShowForm(true); }}
                                    className="px-5 py-2.5 bg-blue-600 text-white rounded-lg font-bold hover:bg-blue-700 transition-all shadow-md hover:shadow-lg flex items-center gap-2"
                                >
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                                    </svg>
                                    Add ITD Entry
                                </button>
                            ) : (
                                <div className="px-3 py-1.5 bg-red-50 text-red-600 border border-red-100 text-xs font-bold rounded-lg uppercase">Read Only</div>
                            )}
                    </div>
                </div>

                {/* Filters */}
                <div className="bg-white rounded-2xl shadow-lg border border-gray-200 p-6 mb-6">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-2">Company</label>
                            <div className="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm bg-gray-50 font-semibold text-gray-700">
                                {selectedCompany ? selectedCompany.pr_company_name : 'Loading...'}
                            </div>
                            <input type="hidden" value={selectedCompanyId} />
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-2">Department</label>
                            <select
                                value={selectedDepartmentId}
                                onChange={(e) => setSelectedDepartmentId(e.target.value)}
                                disabled={!selectedCompanyId}
                                className="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm bg-white"
                            >
                                <option value="">All Departments</option>
                                {departments.map((dept) => (
                                    <option key={dept.pr_department_id} value={dept.pr_department_id}>
                                        {dept.pr_department_name}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-2">Financial Year</label>
                            <select value={selectedFinancialYear} onChange={(e) => setSelectedFinancialYear(e.target.value)}
                                className="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm">
                                {financialYears.map((fy) => (<option key={fy} value={fy}>{fy}</option>))}
                            </select>
                        </div>
                    </div>
                </div>

                {/* Table */}
                <div className="bg-white rounded-2xl shadow-lg border border-gray-200 overflow-hidden">
                    {loading ? (
                        <div className="p-12 text-center">
                            <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
                        </div>
                    ) : entries.length > 0 ? (
                        <div className="overflow-x-auto">
                            <table className="w-full">
                                <thead className="bg-gray-50">
                                    <tr>
                                        <th className="px-6 py-4 text-left text-xs font-semibold text-gray-700 uppercase">Employee</th>
                                        <th className="px-6 py-4 text-left text-xs font-semibold text-gray-700 uppercase">Year</th>
                                        <th className="px-6 py-4 text-left text-xs font-semibold text-gray-700 uppercase">Regime</th>
                                        <th className="px-6 py-4 text-left text-xs font-semibold text-gray-700 uppercase">80C</th>
                                        <th className="px-6 py-4 text-left text-xs font-semibold text-gray-700 uppercase">80D</th>
                                        <th className="px-6 py-4 text-left text-xs font-semibold text-gray-700 uppercase">HRA</th>
                                        <th className="px-6 py-4 text-left text-xs font-semibold text-gray-700 uppercase">LTA</th>
                                        <th className="px-6 py-4 text-left text-xs font-semibold text-gray-700 uppercase">Other</th>
                                        <th className="px-6 py-4 text-left text-xs font-semibold text-gray-700 uppercase">Total</th>
                                        <th className="px-6 py-4 text-left text-xs font-semibold text-gray-700 uppercase">Actions</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-200">
                                    {filteredEntries.map((entry) => (
                                        <tr key={entry.pr_itd_id} className="hover:bg-gray-50">
                                            <td className="px-6 py-4">
                                                <p className="text-sm font-medium text-gray-900">{getEmployeeDisplayName(entry)}</p>
                                                <p className="text-xs text-gray-500">ID: {entry.pr_employee_id}</p>
                                            </td>
                                            <td className="px-6 py-4 text-sm text-gray-900">{entry.pr_financial_year}</td>
                                            <td className="px-6 py-4"><span className={`px-2 py-1 rounded text-xs font-medium ${entry.pr_regime === 'NEW' ? 'bg-green-100 text-green-800' : 'bg-blue-100 text-blue-800'}`}>{entry.pr_regime}</span></td>
                                            <td className="px-6 py-4 text-sm text-gray-900">₹{formatCurrency(entry.pr_80c_amount)}</td>
                                            <td className="px-6 py-4 text-sm text-gray-900">₹{formatCurrency(entry.pr_80d_amount)}</td>
                                            <td className="px-6 py-4 text-sm text-gray-900">₹{formatCurrency(entry.pr_hra_amount)}</td>
                                            <td className="px-6 py-4 text-sm text-gray-900">₹{formatCurrency(entry.pr_lta_amount)}</td>
                                            <td className="px-6 py-4 text-sm text-gray-900">₹{formatCurrency(entry.pr_other_deductions)}</td>
                                            <td className="px-6 py-4 text-sm font-bold text-gray-900">₹{formatCurrency(getTotalDeductions(entry))}</td>
                                            <td className="px-6 py-4">
                                                <div className="flex items-center gap-2">
                                                    {hasPermission('ITD', 'edit') && (
<button onClick={() => handleEdit(entry)} className="p-2 text-blue-600 hover:bg-blue-50 rounded-lg">
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /></svg>
</button>
                                                    )}
                                                    {hasPermission('ITD', 'delete') && (
                                                        <button onClick={() => handleDelete(entry.pr_itd_id)} className="p-2 text-red-600 hover:bg-red-50 rounded-lg">
                                                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                                                        </button>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ) : (
                        <div className="p-12 text-center">
                            <p className="text-gray-500">No ITD entries found</p>
                        </div>
                    )}
                </div>
            </div>

            {/* Add/Edit Modal */}
            {showForm && (
                <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
                    <div className="bg-white rounded-2xl shadow-xl max-w-lg w-full max-h-[90vh] overflow-y-auto">
                        <div className="p-6 border-b border-gray-200 flex items-center justify-between">
                            <h2 className="text-xl font-bold text-gray-900">Add/Edit ITD Entry</h2>
                            <button onClick={() => setShowForm(false)} className="p-2 text-gray-400 hover:text-gray-600 rounded-lg">
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                            </button>
                        </div>
                        <div className="p-6 space-y-4">
                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-2">Employee *</label>
                                <select value={formData.pr_employee_id} onChange={(e) => setFormData({ ...formData, pr_employee_id: e.target.value })} className="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm">
                                    <option value="">Select Employee</option>
                                    {filteredEmployeesInForm.map((e) => (<option key={e.pr_employee_id} value={e.pr_employee_id}>{getEmployeeDisplayName(e)} ({e.pr_employee_id})</option>))}
                                </select>
                            </div>
                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-2">Financial Year</label>
                                    <select value={formData.pr_financial_year} onChange={(e) => setFormData({ ...formData, pr_financial_year: e.target.value })} className="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm">
                                        {financialYears.map((fy) => (<option key={fy} value={fy}>{fy}</option>))}
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-2">Tax Regime</label>
                                    <select value={formData.pr_regime} onChange={(e) => setFormData({ ...formData, pr_regime: e.target.value })} className="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm">
                                        <option value="NEW">New Regime</option>
                                        <option value="OLD">Old Regime</option>
                                    </select>
                                </div>
                            </div>
                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-2">80C Amount</label>
                                    <input type="number" value={formData.pr_80c_amount} onChange={(e) => setFormData({ ...formData, pr_80c_amount: parseFloat(e.target.value) || 0 })} className="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm" />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-2">80D Amount</label>
                                    <input type="number" value={formData.pr_80d_amount} onChange={(e) => setFormData({ ...formData, pr_80d_amount: parseFloat(e.target.value) || 0 })} className="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm" />
                                </div>
                            </div>
                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-2">HRA Amount</label>
                                    <input type="number" value={formData.pr_hra_amount} onChange={(e) => setFormData({ ...formData, pr_hra_amount: parseFloat(e.target.value) || 0 })} className="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm" />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-2">LTA Amount</label>
                                    <input type="number" value={formData.pr_lta_amount} onChange={(e) => setFormData({ ...formData, pr_lta_amount: parseFloat(e.target.value) || 0 })} className="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm" />
                                </div>
                            </div>
                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-2">Other Deductions</label>
                                <input type="number" value={formData.pr_other_deductions} onChange={(e) => setFormData({ ...formData, pr_other_deductions: parseFloat(e.target.value) || 0 })} className="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm" />
                            </div>
                        </div>
                        <div className="p-6 border-t border-gray-200 flex justify-end gap-3">
                            <button onClick={() => setShowForm(false)} className="px-4 py-2.5 border border-gray-300 text-gray-700 rounded-lg font-medium">Cancel</button>
                            <button onClick={handleSubmit} disabled={saving} className="px-6 py-2.5 bg-gradient-to-r from-blue-600 to-indigo-600 text-white rounded-lg font-medium disabled:opacity-50">
                                {saving ? 'Saving...' : 'Save'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
