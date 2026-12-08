"use client";

import { useEffect, useState, useMemo, useCallback } from "react";
import { useRouter } from "next/navigation";
import { authenticatedFetch } from "@/app/utils/authHelper";
import { fetchWithCache } from "@/lib/apiCache";
import { usePermissions } from "@/lib/auth/PermissionsContext";
import { matchesEmployeeFilter, getEmployeeDisplayName } from "@/lib/utils/employeeFilter";
import { loadXlsx } from "@/lib/lazy-export-libs";

const formatDateDDMMYYYY = (val: any): string => {
    if (!val) return '-';
    if (typeof val === 'string') {
        const datePart = val.split(/[T ]/)[0].trim();
        const parts = datePart.split('-');
        if (parts.length === 3 && parts[0].length === 4) {
            return `${parts[2].padStart(2, '0')}-${parts[1].padStart(2, '0')}-${parts[0]}`;
        }
    }
    const d = new Date(val);
    if (isNaN(d.getTime())) return String(val);
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${dd}-${mm}-${yyyy}`;
};

export default function TransferHistoryPage() {
    const router = useRouter();
    const { hasPermission } = usePermissions();
    const [history, setHistory] = useState<any[]>([]);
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
    const [selectedCompany, setSelectedCompany] = useState<string>(() => {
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
        return "";
    });
    const [loading, setLoading] = useState(true);
    const [searchTerm, setSearchTerm] = useState("");
    const [startDate, setStartDate] = useState<string>("");
    const [endDate, setEndDate] = useState<string>("");
    const [quickFilter, setQuickFilter] = useState<string>("all");

    if (!hasPermission('TRANSFER_HISTORY', 'view')) {
        return <div className="p-8 text-center text-red-500 font-bold">Access Denied: You do not have permission to view transfer history.</div>;
    }

    useEffect(() => {
        const init = async () => {
            try {
                const companyData = await fetchWithCache("/api/company");
                if (companyData?.success && companyData.data?.length > 0) {
                    setCompanies(companyData.data);
                    
                    let targetId = String(companyData.data[0].pr_company_id);
                    const savedBiz = localStorage.getItem('selectedBusiness');
                    const savedSidebar = localStorage.getItem('sidebar-company-info');
                    const cache = savedBiz || savedSidebar;
                    if (cache) {
                        try {
                            const parsed = JSON.parse(cache);
                            const matched = companyData.data.find((c: any) =>
                                (parsed && (parsed.id || parsed.pr_company_id) && Number(c.pr_company_id) === Number(parsed.id || parsed.pr_company_id)) ||
                                (parsed && parsed.name && c.pr_company_name?.toLowerCase() === parsed.name?.toLowerCase())
                            );
                            if (matched) {
                                targetId = String(matched.pr_company_id);
                            }
                        } catch {}
                    }
                    setSelectedCompany((prev) => prev || targetId);
                } else {
                    setLoading(false);
                }
            } catch (error) {
                console.error("Error fetching companies:", error);
                setLoading(false);
            }
        };
        init();

        const handleCompanySwitched = (e: any) => {
            if (e.detail?.pr_company_id) {
                setSelectedCompany(String(e.detail.pr_company_id));
            } else if (e.detail?.id) {
                setSelectedCompany(String(e.detail.id));
            }
        };
        window.addEventListener('company-switched', handleCompanySwitched as EventListener);
        return () => window.removeEventListener('company-switched', handleCompanySwitched as EventListener);
    }, []);

    const fetchHistory = useCallback(async () => {
        if (!selectedCompany) {
            return;
        }
        setLoading(true);
        try {
            let url = `/api/transfer-history?company_id=${selectedCompany}`;
            if (startDate) url += `&startDate=${startDate}`;
            if (endDate) url += `&endDate=${endDate}`;
            const res = await authenticatedFetch(url);
            const data = await res.json();
            if (data.success) {
                setHistory(data.data || []);
            } else {
                setHistory([]);
            }
        } catch (error) {
            console.error("Error fetching transfer history:", error);
            setHistory([]);
        } finally {
            setLoading(false);
        }
    }, [selectedCompany, startDate, endDate]);

    useEffect(() => {
        fetchHistory();
    }, [fetchHistory]);

    const handleQuickFilter = (preset: string) => {
        setQuickFilter(preset);
        const now = new Date();
        if (preset === 'all') {
            setStartDate("");
            setEndDate("");
        } else if (preset === 'thisMonth') {
            const y = now.getFullYear();
            const m = String(now.getMonth() + 1).padStart(2, '0');
            const lastDay = new Date(y, now.getMonth() + 1, 0).getDate();
            setStartDate(`${y}-${m}-01`);
            setEndDate(`${y}-${m}-${String(lastDay).padStart(2, '0')}`);
        } else if (preset === 'lastMonth') {
            const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
            const y = prev.getFullYear();
            const m = String(prev.getMonth() + 1).padStart(2, '0');
            const lastDay = new Date(y, prev.getMonth() + 1, 0).getDate();
            setStartDate(`${y}-${m}-01`);
            setEndDate(`${y}-${m}-${String(lastDay).padStart(2, '0')}`);
        } else if (preset === 'last30Days') {
            const start = new Date();
            start.setDate(now.getDate() - 30);
            setStartDate(start.toISOString().split('T')[0]);
            setEndDate(now.toISOString().split('T')[0]);
        }
    };

    const handleResetFilters = () => {
        setStartDate("");
        setEndDate("");
        setSearchTerm("");
        setQuickFilter('all');
    };

    const handleExportExcel = async () => {
        if (filteredHistory.length === 0) return;
        const XLSX = await loadXlsx();
        const exportData = filteredHistory.map(record => ({
            'Transfer Date': record.pr_transfer_date ? formatDateDDMMYYYY(record.pr_transfer_date) : '-',
            'To Date': record.pr_transfer_to_date ? formatDateDDMMYYYY(record.pr_transfer_to_date) : 'Present',
            'Employee ID': record.employee_display_id || record.pr_employee_id,
            'Employee Name': getEmployeeDisplayName(record),
            'From Department': record.from_department_name || '-',
            'From Sub-Department': record.from_subcategory_name || '-',
            'From Designation': record.from_designation_name || '-',
            'To Department': record.to_department_name || '-',
            'To Sub-Department': record.to_subcategory_name || '-',
            'To Designation': record.to_designation_name || '-',
            'Reason': record.pr_reason || '-',
            'Transferred By': record.pr_created_by || 'SYSTEM',
            'Logged Date': record.pr_created_at ? formatDateDDMMYYYY(record.pr_created_at) : '-'
        }));
        const ws = XLSX.utils.json_to_sheet(exportData);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "Transfer History");
        if ((window as any).electronAPI?.saveFile) {
            const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
            const uint8Array = new Uint8Array(wbout);
            await (window as any).electronAPI.saveFile(`Transfer_History_Report.xlsx`, uint8Array);
        } else {
            XLSX.writeFile(wb, `Transfer_History_Report.xlsx`);
        }
    };

    const filteredHistory = useMemo(() => {
        let result = history;
        if (searchTerm) {
            result = result.filter(record => {
                const matchesEmp = matchesEmployeeFilter(
                    { ...record, pr_employee_id: record.employee_display_id || record.pr_employee_id },
                    searchTerm
                );
                const dept = String(record.to_department_name || '').toLowerCase();
                const fromDept = String(record.from_department_name || '').toLowerCase();
                return matchesEmp || dept.includes(searchTerm.toLowerCase()) || fromDept.includes(searchTerm.toLowerCase());
            });
        }
        return result;
    }, [history, searchTerm]);

    const hasActiveFilters = Boolean(startDate || endDate || searchTerm || quickFilter !== 'all');

    return (
        <div className="p-4 sm:p-6 bg-gray-50 min-h-screen w-full">
            <div className="w-full">
                <div className="flex flex-col md:flex-row md:items-center justify-between mb-6 gap-4">
                    <div>
                        <h1 className="text-2xl font-semibold text-gray-800">Transfer History</h1>
                        <p className="text-gray-500 text-sm mt-1">Audit trail of all employee movements</p>
                    </div>
                    <div className="flex items-center gap-3">
                        <button
                            onClick={handleExportExcel}
                            disabled={filteredHistory.length === 0}
                            className={`flex items-center gap-2 px-3 py-2 border rounded-lg text-sm font-medium shadow-sm transition-colors ${
                                filteredHistory.length === 0
                                    ? 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed'
                                    : 'bg-white text-emerald-700 border-emerald-300 hover:bg-emerald-50'
                            }`}
                        >
                            <svg className="w-4 h-4 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                            </svg>
                            Export Excel
                        </button>
                        <button 
                            onClick={() => router.push('/transfer')}
                            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 font-medium shadow-sm transition-colors"
                        >
                            Execute Transfer
                        </button>
                    </div>
                </div>

                <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden mb-6">
                    {/* Primary Filter Bar */}
                    <div className="p-4 border-b border-gray-200 bg-gray-50/50 flex flex-col md:flex-row gap-4 items-end">
                        <div className="w-full md:w-56">
                            <label className="block text-xs font-semibold text-gray-600 mb-1 uppercase tracking-wider">Company</label>
                            <select
                                value={selectedCompany}
                                onChange={(e) => setSelectedCompany(e.target.value)}
                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm font-medium text-gray-800"
                            >
                                {companies.map(c => (
                                    <option key={c.pr_company_id} value={c.pr_company_id}>{c.pr_company_name}</option>
                                ))}
                            </select>
                        </div>

                        <div className="w-full md:w-44">
                            <label className="block text-xs font-semibold text-gray-600 mb-1 uppercase tracking-wider">From Date</label>
                            <input
                                type="date"
                                min="1900-01-01"
                                max="9999-12-31"
                                value={startDate}
                                onChange={(e) => {
                                    setStartDate(e.target.value);
                                    setQuickFilter('custom');
                                }}
                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm text-gray-800"
                            />
                        </div>

                        <div className="w-full md:w-44">
                            <label className="block text-xs font-semibold text-gray-600 mb-1 uppercase tracking-wider">To Date</label>
                            <input
                                type="date"
                                min="1900-01-01"
                                max="9999-12-31"
                                value={endDate}
                                onChange={(e) => {
                                    setEndDate(e.target.value);
                                    setQuickFilter('custom');
                                }}
                                className="w-full px-3 py-2 bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm text-gray-800"
                            />
                        </div>

                        <div className="flex-1 w-full min-w-[200px]">
                            <label className="block text-xs font-semibold text-gray-600 mb-1 uppercase tracking-wider">Search</label>
                            <div className="relative">
                                <input
                                    type="text"
                                    placeholder="Search by name, ID, or department..."
                                    value={searchTerm}
                                    onChange={e => setSearchTerm(e.target.value)}
                                    className="w-full pl-9 pr-3 py-2 bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm text-gray-800"
                                />
                                <svg className="w-4 h-4 text-gray-400 absolute left-3 top-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                                </svg>
                            </div>
                        </div>

                        {hasActiveFilters && (
                            <button
                                onClick={handleResetFilters}
                                className="px-3 py-2 text-xs font-medium text-gray-600 bg-gray-200 hover:bg-gray-300 rounded-lg transition-colors whitespace-nowrap self-end"
                                title="Reset all filters"
                            >
                                Reset Filters
                            </button>
                        )}
                    </div>

                    {/* Secondary Quick Range & Status Bar */}
                    <div className="px-4 py-2.5 bg-gray-100/60 border-b border-gray-200 flex flex-wrap items-center justify-between gap-3 text-xs">
                        <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-semibold text-gray-500 mr-1 uppercase tracking-wider text-[11px]">Quick Date:</span>
                            <button
                                onClick={() => handleQuickFilter('all')}
                                className={`px-2.5 py-1 rounded-md transition-colors ${
                                    quickFilter === 'all'
                                        ? 'bg-blue-600 text-white font-semibold shadow-xs'
                                        : 'bg-white text-gray-700 hover:bg-gray-200 border border-gray-300'
                                }`}
                            >
                                All Time
                            </button>
                            <button
                                onClick={() => handleQuickFilter('thisMonth')}
                                className={`px-2.5 py-1 rounded-md transition-colors ${
                                    quickFilter === 'thisMonth'
                                        ? 'bg-blue-600 text-white font-semibold shadow-xs'
                                        : 'bg-white text-gray-700 hover:bg-gray-200 border border-gray-300'
                                }`}
                            >
                                This Month
                            </button>
                            <button
                                onClick={() => handleQuickFilter('lastMonth')}
                                className={`px-2.5 py-1 rounded-md transition-colors ${
                                    quickFilter === 'lastMonth'
                                        ? 'bg-blue-600 text-white font-semibold shadow-xs'
                                        : 'bg-white text-gray-700 hover:bg-gray-200 border border-gray-300'
                                }`}
                            >
                                Last Month
                            </button>
                            <button
                                onClick={() => handleQuickFilter('last30Days')}
                                className={`px-2.5 py-1 rounded-md transition-colors ${
                                    quickFilter === 'last30Days'
                                        ? 'bg-blue-600 text-white font-semibold shadow-xs'
                                        : 'bg-white text-gray-700 hover:bg-gray-200 border border-gray-300'
                                }`}
                            >
                                Last 30 Days
                            </button>
                        </div>

                        <div className="text-gray-600 font-medium">
                            Showing <span className="text-blue-600 font-bold">{filteredHistory.length}</span> record{filteredHistory.length !== 1 ? 's' : ''}
                        </div>
                    </div>

                    <div className="hidden md:block overflow-x-auto">
                        <table className="w-full text-sm text-left">
                            <thead className="bg-gray-50 text-gray-600 font-medium border-b border-gray-200">
                                <tr>
                                    <th className="px-6 py-3 whitespace-nowrap">Date</th>
                                    <th className="px-6 py-3 whitespace-nowrap">Employee</th>
                                    <th className="px-6 py-3 whitespace-nowrap">From Details</th>
                                    <th className="px-6 py-3 whitespace-nowrap">To Details</th>
                                    <th className="px-6 py-3 whitespace-nowrap">Reason</th>
                                    <th className="px-6 py-3 whitespace-nowrap">Transferred By</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-100">
                                {loading ? (
                                    <tr>
                                        <td colSpan={6} className="px-6 py-12 text-center text-gray-500">
                                            <div className="inline-block h-6 w-6 animate-spin rounded-full border-2 border-gray-300 border-t-blue-600 mb-2"></div>
                                            <p>Loading transfer records...</p>
                                        </td>
                                    </tr>
                                ) : filteredHistory.length === 0 ? (
                                    <tr>
                                        <td colSpan={6} className="px-6 py-12 text-center text-gray-500">
                                            No transfer records found.
                                        </td>
                                    </tr>
                                ) : (
                                    filteredHistory.map(record => (
                                        <tr key={record.pr_transfer_id || Math.random()} className="hover:bg-gray-50 transition-colors">
                                            <td className="px-6 py-4 align-top whitespace-nowrap">
                                                <div className="font-medium text-gray-900">
                                                    {formatDateDDMMYYYY(record.pr_transfer_date)}
                                                    {record.pr_transfer_to_date && (
                                                        <span className="text-gray-500 font-normal ml-1">
                                                            to {formatDateDDMMYYYY(record.pr_transfer_to_date)}
                                                        </span>
                                                    )}
                                                </div>
                                                <div className="text-xs text-gray-400 mt-0.5">Logged: {formatDateDDMMYYYY(record.pr_created_at)}</div>
                                            </td>
                                            <td className="px-6 py-4 align-top">
                                                <div className="font-medium text-blue-600 hover:underline cursor-pointer" onClick={() => router.push(`/employee/${record.pr_employee_id}`)}>
                                                    {getEmployeeDisplayName(record)}
                                                </div>
                                                <div className="text-xs text-gray-500 mt-0.5">EMP ID: {record.employee_display_id || record.pr_employee_id}</div>
                                            </td>
                                            <td className="px-6 py-4 align-top">
                                                <div className="text-gray-600 line-through decoration-red-300">
                                                    <div className="mb-1"><span className="text-xs font-medium text-gray-400 mr-1">Dept:</span> {record.from_department_name || '-'}</div>
                                                    <div className="mb-1"><span className="text-xs font-medium text-gray-400 mr-1">Sub:</span> {record.from_subcategory_name || '-'}</div>
                                                    <div className="mb-1"><span className="text-xs font-medium text-gray-400 mr-1">Desg:</span> {record.from_designation_name || '-'}</div>
                                                    <div><span className="text-xs font-medium text-gray-400 mr-1">Shft:</span> {record.from_shift_name || '-'}</div>
                                                </div>
                                            </td>
                                            <td className="px-6 py-4 align-top">
                                                <div className="text-gray-900 bg-green-50/50 p-2 rounded border border-green-100">
                                                    <div className="mb-1"><span className="text-xs font-medium text-gray-400 mr-1">Dept:</span> <span className="font-medium">{record.to_department_name || '-'}</span></div>
                                                    <div className="mb-1"><span className="text-xs font-medium text-gray-400 mr-1">Sub:</span> <span className="font-medium">{record.to_subcategory_name || '-'}</span></div>
                                                    <div className="mb-1"><span className="text-xs font-medium text-gray-400 mr-1">Desg:</span> <span className="font-medium">{record.to_designation_name || '-'}</span></div>
                                                    <div><span className="text-xs font-medium text-gray-400 mr-1">Shft:</span> <span className="font-medium">{record.to_shift_name || '-'}</span></div>
                                                </div>
                                            </td>
                                            <td className="px-6 py-4 align-top max-w-xs">
                                                <p className="text-gray-600 truncate" title={record.pr_reason || '-'}>{record.pr_reason || '-'}</p>
                                            </td>
                                            <td className="px-6 py-4 align-top">
                                                <div className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-800">
                                                    {record.pr_created_by || 'SYSTEM'}
                                                </div>
                                            </td>
                                        </tr>
                                    ))
                                )}
                            </tbody>
                        </table>
                    </div>

                    {/* Mobile Card Layout */}
                    <div className="block md:hidden divide-y divide-gray-200">
                        {loading ? (
                            <div className="p-8 text-center text-gray-500">
                                <div className="inline-block h-6 w-6 animate-spin rounded-full border-2 border-gray-300 border-t-blue-600 mb-2"></div>
                                <p>Loading transfer records...</p>
                            </div>
                        ) : filteredHistory.length === 0 ? (
                            <div className="p-8 text-center text-gray-500">No transfer records found.</div>
                        ) : (
                            filteredHistory.map(record => (
                                <div key={record.pr_transfer_id || Math.random()} className="p-4 space-y-3">
                                    <div className="flex items-center justify-between">
                                        <div>
                                            <span className="font-bold text-gray-900 text-sm">
                                                {formatDateDDMMYYYY(record.pr_transfer_date)}
                                                {record.pr_transfer_to_date && (
                                                    <span className="text-gray-500 font-normal ml-1">
                                                        to {formatDateDDMMYYYY(record.pr_transfer_to_date)}
                                                    </span>
                                                )}
                                            </span>
                                            <span className="text-xs text-gray-400 block mt-0.5">
                                                Logged: {formatDateDDMMYYYY(record.pr_created_at)}
                                            </span>
                                            <span className="text-xs text-gray-500 block">
                                                {getEmployeeDisplayName(record)} (EMP ID: {record.employee_display_id || record.pr_employee_id})
                                            </span>
                                        </div>
                                        <span className="px-2 py-0.5 rounded-full text-xs bg-gray-100 text-gray-800">
                                            {record.pr_created_by || 'SYSTEM'}
                                        </span>
                                    </div>
                                    <div className="grid grid-cols-2 gap-2 text-xs bg-gray-50 p-2.5 rounded border border-gray-200">
                                        <div>
                                            <span className="text-gray-400 block">From:</span>
                                            <span className="line-through text-gray-600">{record.from_department_name || '-'} / {record.from_designation_name || '-'}</span>
                                        </div>
                                        <div>
                                            <span className="text-emerald-600 font-semibold block">To:</span>
                                            <span className="font-semibold text-gray-800">{record.to_department_name || '-'} / {record.to_designation_name || '-'}</span>
                                        </div>
                                    </div>
                                    {record.pr_reason && (
                                        <p className="text-xs text-gray-500 italic">Reason: {record.pr_reason}</p>
                                    )}
                                </div>
                            ))
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}
