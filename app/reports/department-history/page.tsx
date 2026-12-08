'use client';

import { useState, useEffect, useMemo, useCallback } from 'react';
import { useModal } from '@/components/ModalProvider';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { fetchWithCache } from '@/lib/apiCache';
import { loadJsPdf, loadXlsx } from '@/lib/lazy-export-libs';
import { matchesEmployeeFilter } from '@/lib/utils/employeeFilter';

const formatHoursToHM = (hours: number | string | null | undefined) => {
  if (hours === null || hours === undefined || hours === '') return '-';
  const hrs = typeof hours === 'string' ? parseFloat(hours) : hours;
  if (isNaN(hrs) || hrs === 0) return '-';

  const totalMinutes = Math.round(hrs * 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;

  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
};

export default function DepartmentHistoryReport() {
  const { hasPermission, user } = usePermissions();
  const { showAlert } = useModal();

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

  useEffect(() => {
    if (user && (user.role?.toUpperCase() === 'DEPT_HEAD' || user.role?.toUpperCase() === 'DEPT_USER') && user.departmentId) {
      setSelectedDepartmentId(String(user.departmentId));
    }
  }, [user]);

  const currentDate = new Date();
  const [selectedMonth, setSelectedMonth] = useState<number>(currentDate.getMonth() + 1);
  const [selectedYear, setSelectedYear] = useState<number>(currentDate.getFullYear());
  const [searchTerm, setSearchTerm] = useState('');

  const [reportData, setReportData] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  const [timelineEmployeeId, setTimelineEmployeeId] = useState<number | null>(null);

  const timelineData = useMemo(() => {
    if (!timelineEmployeeId) return [];
    return reportData.filter(r => r.employee_id === timelineEmployeeId).sort((a, b) => new Date(a.from_date).getTime() - new Date(b.from_date).getTime());
  }, [reportData, timelineEmployeeId]);

  useEffect(() => {
    fetchCompanies();
  }, []);

  useEffect(() => {
    if (selectedCompanyId) {
      fetchDepartments(selectedCompanyId);
    } else {
      setDepartments([]);
    }
  }, [selectedCompanyId]);

  const fetchReportData = useCallback(async (companyId: string, month: number, year: number, signal?: AbortSignal) => {
    try {
      setLoading(true);

      const historyRes = await authenticatedFetch(
        `/api/reports/department-history?companyId=${companyId}&month=${month}&year=${year}`,
        { signal }
      );
      const historyData = await historyRes.json();

      if (historyRes.ok && historyData.success) {
        setReportData(historyData.data || []);
      } else {
        await showAlert(historyData.message || 'Failed to fetch report', 'error');
      }
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      console.error('Error fetching report:', err);
      await showAlert('Failed to fetch report data', 'error');
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, [showAlert]);

  useEffect(() => {
    if (!selectedCompanyId) {
      setReportData([]);
      return;
    }
    const controller = new AbortController();
    fetchReportData(selectedCompanyId, selectedMonth, selectedYear, controller.signal);
    return () => controller.abort();
  }, [selectedCompanyId, selectedMonth, selectedYear, fetchReportData]);

  const fetchCompanies = async () => {
    try {
      const data = await fetchWithCache('/api/company');
      if (data?.data) {
        setCompanies(data.data || []);
        if (data.data?.length > 0) {
          setSelectedCompanyId((prev) => prev || String(data.data[0].pr_company_id));
        }
      }
    } catch (err) {
      console.error('Failed to fetch companies:', err);
    }
  };

  const fetchDepartments = async (companyId: string) => {
    try {
      const data = await fetchWithCache(`/api/department?companyId=${companyId}`);
      if (data?.success) {
        setDepartments(data.data || []);
      }
    } catch (err) {
      console.error('Failed to fetch departments:', err);
    }
  };

  const filteredData = useMemo(() => {
    let result = reportData;
    const isDeptHeadOrUser = user?.role?.toUpperCase() === 'DEPT_HEAD' || user?.role?.toUpperCase() === 'DEPT_USER';
    const activeDeptId = isDeptHeadOrUser && user?.departmentId ? String(user.departmentId) : selectedDepartmentId;

    if (activeDeptId) {
      result = result.filter(item => String(item.department_id) === String(activeDeptId));
    }
    if (searchTerm) {
      result = result.filter(item => matchesEmployeeFilter(item, searchTerm));
    }
    return result;
  }, [reportData, selectedDepartmentId, searchTerm, user]);

  const handleDownloadExcel = async () => {
    const XLSX = await loadXlsx();
    if (filteredData.length === 0) {
      showAlert('No data to download', 'info');
      return;
    }

    const exportData = filteredData.map(row => ({
      'Employee ID': row.employee_id,
      'Name': row.employee_name,
      'Department': row.department_name,
      'Sub-Department': row.subcategory_name || '—',
      'Designation': row.designation_name || '—',
      'From Date': row.from_date ? new Date(row.from_date).toLocaleDateString() : '-',
      'To Date': row.to_date ? new Date(row.to_date).toLocaleDateString() : 'Present',
      'Status': row.status || 'Active',
      'Payable Days': row.payableDays || 0,
      'Earned Salary': row.salary ?
        (row.otAmount > 0
          ? `${Number(row.baseSalary).toLocaleString('en-IN', { style: 'currency', currency: 'INR' })} + ${Number(row.otAmount).toLocaleString('en-IN', { style: 'currency', currency: 'INR' })} = ${Number(row.salary).toLocaleString('en-IN', { style: 'currency', currency: 'INR' })}\n(${row.payableDays} days + ${formatHoursToHM(row.otHours)})`
          : `${Number(row.salary).toLocaleString('en-IN', { style: 'currency', currency: 'INR' })}\n(${row.payableDays} days)`)
        : '-'
    }));

    const ws = XLSX.utils.json_to_sheet(exportData);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Department History");

    if ((window as any).electronAPI?.saveFile) {
      const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
      const uint8Array = new Uint8Array(wbout);
      const res = await (window as any).electronAPI.saveFile(`Department_History_Report.xlsx`, uint8Array);
      if (res.success) {
        // Success alert removed as per user request
      } else if (!res.canceled) {
        showAlert('Failed to save Excel file', 'error');
      }
    } else {
      XLSX.writeFile(wb, `Department_History_Report.xlsx`);
    }
  };

  const handleDownloadPDF = async () => {
    const { jsPDF, autoTable } = await loadJsPdf();
    if (filteredData.length === 0) {
      showAlert('No data to download', 'info');
      return;
    }

    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const company = companies.find(c => String(c.pr_company_id) === selectedCompanyId);
    const companyName = company ? company.pr_company_name : 'Company Name';

    doc.setFontSize(16);
    doc.text(companyName, 14, 15);
    doc.setFontSize(12);
    doc.text('Department Wise Employee History Report', 14, 23);

    const headers = [['S.No', 'Emp ID', 'Name', 'Department', 'Sub-Dept', 'Designation', 'From', 'To', 'Days', 'Earned Salary']];
    const body = filteredData.map((row, index) => {
      let salaryText = '-';
      if (row.salary) {
        const base = Number(row.baseSalary).toLocaleString('en-IN', { maximumFractionDigits: 0 });
        const total = Number(row.salary).toLocaleString('en-IN', { maximumFractionDigits: 2 });
        if (row.otAmount > 0) {
          const ot = Number(row.otAmount).toLocaleString('en-IN', { maximumFractionDigits: 0 });
          salaryText = `${base} + ${ot} = ${total}\n(${row.payableDays}d + ${formatHoursToHM(row.otHours)})`;
        } else {
          salaryText = `${total}\n(${row.payableDays} days)`;
        }
      }
      return [
        index + 1,
        row.employee_id,
        row.employee_name,
        row.department_name,
        row.subcategory_name || '-',
        row.designation_name || '-',
        row.from_date ? new Date(row.from_date).toLocaleDateString() : '-',
        row.to_date ? new Date(row.to_date).toLocaleDateString() : 'Present',
        row.payableDays || 0,
        salaryText
      ];
    });

    autoTable(doc, {
      startY: 30,
      head: headers,
      body: body,
      theme: 'grid',
      headStyles: { fillColor: [22, 33, 62], textColor: 255, fontSize: 8 },
      styles: { fontSize: 7, cellPadding: 2 },
      columnStyles: {
        0: { cellWidth: 10 },
        1: { cellWidth: 16 },
        2: { cellWidth: 32 },
        3: { cellWidth: 26 },
        4: { cellWidth: 26 },
        5: { cellWidth: 26 },
        6: { cellWidth: 20 },
        7: { cellWidth: 20 },
        8: { cellWidth: 12 },
        9: { cellWidth: 'auto' },
      },
    });

    if ((window as any).electronAPI?.saveFile) {
      const pdfBuffer = doc.output('arraybuffer');
      const uint8Array = new Uint8Array(pdfBuffer);
      const res = await (window as any).electronAPI.saveFile(`Department_History_Report.pdf`, uint8Array);
      if (res.success) {
        // Success alert removed as per user request
      } else if (!res.canceled) {
        showAlert('Failed to save PDF file', 'error');
      }
    } else {
      doc.save(`Department_History_Report.pdf`);
    }
  };

  if (!hasPermission('DEPARTMENT_HISTORY', 'view')) {
    return (
      <div className="min-h-screen bg-white p-4 md:p-8 flex items-center justify-center">
        <div className="max-w-md w-full text-center">
          <div className="bg-red-50 p-8 rounded-3xl border border-red-100 shadow-sm">
            <h2 className="text-2xl font-bold text-gray-900 mb-2">Access Denied</h2>
            <p className="text-gray-600">You don't have permission to view this report.</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div id="main-content" className="min-h-screen bg-slate-50/60 p-6">
      <div className="w-full">
        {/* Header */}
        <div className="mb-6">
          <h1 className="text-2xl font-bold text-gray-900">Department History Report</h1>
          <p className="text-gray-600 mt-2">View complete timeline of employee department assignments and salaries.</p>
        </div>

        {/* Filters */}
        <div className="bg-white p-5 rounded-2xl shadow-sm border border-gray-100 mb-6">
          <div className="flex flex-wrap items-end gap-4">
            <div className="w-48">
              <label className="block text-sm font-semibold text-gray-800 mb-2">Company</label>
              <select
                value={selectedCompanyId}
                onChange={(e) => setSelectedCompanyId(e.target.value)}
                className="w-full px-4 py-2.5 border border-gray-200 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white"
              >
                {companies.map(c => (
                  <option key={c.pr_company_id} value={c.pr_company_id}>{c.pr_company_name}</option>
                ))}
              </select>
            </div>

            <div className="w-48">
              <label className="block text-sm font-semibold text-gray-800 mb-2">Department</label>
              <select
                value={
                  (user?.role?.toUpperCase() === 'DEPT_HEAD' || user?.role?.toUpperCase() === 'DEPT_USER') && user?.departmentId
                    ? String(user.departmentId)
                    : selectedDepartmentId
                }
                onChange={(e) => setSelectedDepartmentId(e.target.value)}
                disabled={user?.role?.toUpperCase() === 'DEPT_HEAD' || user?.role?.toUpperCase() === 'DEPT_USER'}
                className="w-full px-4 py-2.5 border border-gray-200 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white disabled:bg-gray-100 disabled:cursor-not-allowed"
              >
                {!(user?.role?.toUpperCase() === 'DEPT_HEAD' || user?.role?.toUpperCase() === 'DEPT_USER') && (
                  <option value="">All Departments</option>
                )}
                {departments
                  .filter(d => {
                    if ((user?.role?.toUpperCase() === 'DEPT_HEAD' || user?.role?.toUpperCase() === 'DEPT_USER') && user?.departmentId) {
                      return String(d.pr_department_id) === String(user.departmentId);
                    }
                    return true;
                  })
                  .map(d => (
                    <option key={d.pr_department_id} value={d.pr_department_id}>{d.pr_department_name}</option>
                  ))
                }
              </select>
            </div>

            <div className="w-36">
              <label className="block text-sm font-semibold text-gray-800 mb-2">Month</label>
              <select
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(Number(e.target.value))}
                className="w-full px-4 py-2.5 border border-gray-200 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white"
              >
                {Array.from({ length: 12 }).map((_, i) => (
                  <option key={i + 1} value={i + 1}>
                    {new Date(0, i).toLocaleString('default', { month: 'long' })}
                  </option>
                ))}
              </select>
            </div>

            <div className="w-32">
              <label className="block text-sm font-semibold text-gray-800 mb-2">Year</label>
              <select
                value={selectedYear}
                onChange={(e) => setSelectedYear(Number(e.target.value))}
                className="w-full px-4 py-2.5 border border-gray-200 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white"
              >
                {[currentDate.getFullYear() - 1, currentDate.getFullYear(), currentDate.getFullYear() + 1].map(y => (
                  <option key={y} value={y}>{y}</option>
                ))}
              </select>
            </div>

            <div className="w-64">
              <label className="block text-sm font-semibold text-gray-800 mb-2">Search Employee</label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                  <svg className="h-5 w-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
                </div>
                <input
                  type="text"
                  placeholder="Search name or ID..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full pl-10 pr-4 py-2.5 border border-gray-200 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white"
                />
              </div>
            </div>

            <div className="flex-1"></div>

            <div className="flex gap-3">
              <button
                onClick={handleDownloadExcel}
                className="flex items-center gap-2 px-5 py-2.5 bg-green-50 text-green-700 hover:bg-green-100 font-semibold rounded-xl border border-green-200 transition-colors"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                </svg>
                Excel
              </button>
              <button
                onClick={handleDownloadPDF}
                className="flex items-center gap-2 px-5 py-2.5 bg-red-50 text-red-700 hover:bg-red-100 font-semibold rounded-xl border border-red-200 transition-colors"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
                PDF
              </button>
            </div>
          </div>
        </div>

        {/* Data Table */}
        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-100">
                  <th className="px-6 py-4 text-xs font-bold text-gray-500 uppercase tracking-wider">Employee</th>
                  <th className="px-6 py-4 text-xs font-bold text-gray-500 uppercase tracking-wider">Department</th>
                  <th className="px-6 py-4 text-xs font-bold text-gray-500 uppercase tracking-wider">Sub-Dept</th>
                  <th className="px-6 py-4 text-xs font-bold text-gray-500 uppercase tracking-wider">Designation</th>
                  <th className="px-6 py-4 text-xs font-bold text-gray-500 uppercase tracking-wider">From Date</th>
                  <th className="px-6 py-4 text-xs font-bold text-gray-500 uppercase tracking-wider">To Date</th>
                  <th className="px-6 py-4 text-xs font-bold text-gray-500 uppercase tracking-wider">Earned Salary</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {loading ? (
                  <tr>
                    <td colSpan={7} className="px-6 py-8 text-center text-gray-500">
                      Loading report data...
                    </td>
                  </tr>
                ) : filteredData.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-6 py-8 text-center text-gray-500">
                      No records found
                    </td>
                  </tr>
                ) : (
                  filteredData.map((row, i) => (
                    <tr key={i} className="hover:bg-gray-50 transition-colors">
                      <td className="px-6 py-4">
                        <div
                          className="font-semibold text-blue-600 hover:underline cursor-pointer"
                          onClick={() => setTimelineEmployeeId(row.employee_id)}
                        >
                          {row.employee_name}
                        </div>
                        <div className="text-xs text-gray-500">ID: {row.employee_id}</div>
                      </td>
                      <td className="px-6 py-4 font-medium text-gray-900">{row.department_name}</td>
                      <td className="px-6 py-4 text-gray-600">{row.subcategory_name || '—'}</td>
                      <td className="px-6 py-4 text-gray-600">{row.designation_name || '—'}</td>
                      <td className="px-6 py-4 text-gray-600">{row.from_date ? new Date(row.from_date).toLocaleDateString() : '-'}</td>
                      <td className="px-6 py-4">
                        {row.to_date ? (
                          <span className="text-gray-600">{new Date(row.to_date).toLocaleDateString()}</span>
                        ) : (
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-blue-100 text-blue-800">
                            Present
                          </span>
                        )}
                      </td>
                      <td className="px-6 py-4">
                        {row.otAmount > 0 ? (
                          <>
                            <div className="font-semibold text-gray-900">
                              {Number(row.baseSalary).toLocaleString('en-IN', { maximumFractionDigits: 0, style: 'currency', currency: 'INR' })} + {Number(row.otAmount).toLocaleString('en-IN', { maximumFractionDigits: 0, style: 'currency', currency: 'INR' })} = {Number(row.salary).toLocaleString('en-IN', { style: 'currency', currency: 'INR' })}
                            </div>
                            <div className="text-xs text-gray-500 mt-1">
                              {row.payableDays} days + {formatHoursToHM(row.otHours)}
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="font-semibold text-gray-900">
                              {row.salary ? Number(row.salary).toLocaleString('en-IN', { style: 'currency', currency: 'INR' }) : '-'}
                            </div>
                            <div className="text-xs text-gray-500 mt-1">
                              {row.payableDays} days
                            </div>
                          </>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Mobile Card List */}
          <div className="block md:hidden divide-y divide-gray-100">
            {loading ? (
              <div className="p-6 text-center text-gray-500">Loading report data...</div>
            ) : filteredData.length === 0 ? (
              <div className="p-6 text-center text-gray-500">No records found</div>
            ) : (
              filteredData.map((row, i) => (
                <div key={i} className="p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="font-bold text-blue-600 text-sm cursor-pointer" onClick={() => setTimelineEmployeeId(row.employee_id)}>
                        {row.employee_name}
                      </span>
                      <span className="text-xs text-gray-500 block">ID: {row.employee_id}</span>
                    </div>
                    {row.to_date ? (
                      <span className="text-xs text-gray-500">{new Date(row.to_date).toLocaleDateString()}</span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-blue-100 text-blue-800">Present</span>
                    )}
                  </div>
                  <div className="text-xs text-gray-600">
                    <span className="font-semibold text-gray-800">{row.department_name}</span> {row.subcategory_name ? `(${row.subcategory_name})` : ''} • {row.designation_name || '-'}
                  </div>
                  <div className="text-xs font-medium text-emerald-700 bg-emerald-50 p-2 rounded border border-emerald-100">
                    Earned Salary: {row.salary ? Number(row.salary).toLocaleString('en-IN', { style: 'currency', currency: 'INR' }) : '-'} ({row.payableDays}d)
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Timeline Modal */}
      {timelineEmployeeId && timelineData.length > 0 && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden animate-in fade-in zoom-in duration-200">
            <div className="p-6 border-b border-gray-100 flex items-center justify-between bg-gray-50">
              <div>
                <h3 className="text-xl font-bold text-gray-900">{timelineData[0].employee_name}</h3>
                <p className="text-sm text-gray-500 mt-1 font-medium">Department Timeline for {new Date(selectedYear, selectedMonth - 1).toLocaleString('default', { month: 'long', year: 'numeric' })}</p>
              </div>
              <button onClick={() => setTimelineEmployeeId(null)} className="text-gray-400 hover:text-gray-600 transition-colors bg-white hover:bg-gray-100 p-2 rounded-full border border-gray-200">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </div>

            <div className="p-6 overflow-y-auto flex-1 bg-white">
              <div className="relative border-l-2 border-blue-100 ml-4 space-y-8 py-2">
                {timelineData.map((row, idx) => (
                  <div key={idx} className="relative pl-8">
                    {/* Timeline dot */}
                    <div className="absolute w-4 h-4 bg-blue-500 rounded-full -left-[9px] top-1.5 border-4 border-white shadow-sm"></div>

                    <div className="bg-white border border-gray-100 rounded-xl p-5 shadow-sm hover:shadow-md transition-shadow group">
                      <div className="flex flex-col md:flex-row md:justify-between md:items-start gap-4 mb-4">
                        <div>
                          <div className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-blue-50 text-blue-700 mb-2 border border-blue-100">
                            Assignment {idx + 1}
                          </div>
                          <h4 className="text-lg font-bold text-gray-800 group-hover:text-blue-600 transition-colors">{row.department_name}</h4>
                          <div className="text-sm font-medium text-gray-600 mt-0.5">Sub-Dept: {row.subcategory_name || '—'}</div>
                          <div className="text-sm font-medium text-gray-600 mt-0.5">Designation: {row.designation_name || '—'}</div>
                          <div className="text-sm font-medium text-gray-500 mt-2 flex items-center gap-2">
                            <svg className="w-4 h-4 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
                            {new Date(row.from_date).toLocaleDateString()}
                            <span className="text-gray-300">→</span>
                            {row.to_date ? new Date(row.to_date).toLocaleDateString() : 'Present'}
                          </div>
                        </div>
                      </div>

                      <div className="bg-gray-50 rounded-lg p-5 border border-gray-200">
                        <div className="text-xs text-gray-500 uppercase tracking-wider font-bold mb-3">Earned Salary for this segment</div>
                        {row.otAmount > 0 ? (
                          <>
                            <div className="font-bold text-gray-900 text-lg">
                              {Number(row.baseSalary).toLocaleString('en-IN', { maximumFractionDigits: 0, style: 'currency', currency: 'INR' })} + {Number(row.otAmount).toLocaleString('en-IN', { maximumFractionDigits: 0, style: 'currency', currency: 'INR' })} = <span className="text-blue-700">{Number(row.salary).toLocaleString('en-IN', { style: 'currency', currency: 'INR' })}</span>
                            </div>
                            <div className="text-sm font-medium text-gray-600 mt-1">
                              {row.payableDays} days + {formatHoursToHM(row.otHours)}
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="font-bold text-blue-700 text-lg">
                              {row.salary ? Number(row.salary).toLocaleString('en-IN', { style: 'currency', currency: 'INR' }) : '-'}
                            </div>
                            <div className="text-sm font-medium text-gray-600 mt-1">
                              {row.payableDays} days
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
