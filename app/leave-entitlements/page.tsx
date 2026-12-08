// 'use client';

// import { useState, useEffect, useMemo } from 'react';
// import { useRouter } from 'next/navigation';
// import { useModal } from '@/components/ModalProvider';
// import { usePermissions } from '@/lib/auth/PermissionsContext';
// import { authenticatedFetch } from "@/app/utils/authHelper";


// export default function LeaveEntitlementsPage() {
//     const { hasPermission } = usePermissions();
//     const { showAlert, showConfirm } = useModal();
//     const router = useRouter();

//     const [loading, setLoading] = useState(false);
//     const [employees, setEmployees] = useState<any[]>([]);
//     const [searchTerm, setSearchTerm] = useState('');
//     const [selectedEmployee, setSelectedEmployee] = useState<any>(null);
//     const [leaveEntitlements, setLeaveEntitlements] = useState<any[]>([]);
//     const [updatedEntitlements, setUpdatedEntitlements] = useState<any[]>([]);
//     const [leaveHistory, setLeaveHistory] = useState<any[]>([]);
//     const [leaveTypes, setLeaveTypes] = useState<any[]>([]);
//     const [isSaving, setIsSaving] = useState(false);
//     const [isApplyingLeave, setIsApplyingLeave] = useState(false);
//     const [activeTab, setActiveTab] = useState<'entitlements' | 'history'>('entitlements');
//     const [companies, setCompanies] = useState<any[]>([]);
//     const [selectedCompanyId, setSelectedCompanyId] = useState<string>('');
//     const [departments, setDepartments] = useState<any[]>([]);
//     const [selectedDepartmentId, setSelectedDepartmentId] = useState<string>('');

//     const [leaveRequest, setLeaveRequest] = useState({
//         pr_leave_type_id: '',
//         pr_from_date: '',
//         pr_to_date: '',
//         pr_total_days: 0,
//         pr_status: 'PENDING',
//     });

//     const [editingLeave, setEditingLeave] = useState<any>(null);
//     const [editLeaveData, setEditLeaveData] = useState({
//         pr_leave_request_id: '',
//         pr_leave_type_id: '',
//         pr_from_date: '',
//         pr_to_date: '',
//         pr_total_days: 0,
//         pr_status: 'PENDING',
//     });

//     useEffect(() => {
//         fetchCompanies();
//         // Don't fetch employees on initial load - wait for company selection
//     }, []);

//     const fetchCompanies = async () => {
//         try {
//             const res = await authenticatedFetch('/api/company');
//             const data = await res.json();
//             if (res.ok) {
//                 setCompanies(data.data || []);
//                 // Auto-select first company for single-company mode
//                 if (data.data && data.data.length > 0) {
//                     const firstCompanyId = String(data.data[0].pr_company_id);
//                     setSelectedCompanyId(firstCompanyId);
//                     fetchEmployees(firstCompanyId);
//                     fetchDepartments(firstCompanyId);
//                 }
//             }
//         } catch (err) {
//             console.error('Failed to fetch companies:', err);
//         }
//     };

//     const fetchDepartments = async (companyId: string) => {
//         try {
//             const res = await authenticatedFetch(`/api/department?companyId=${companyId}`);
//             const data = await res.json();
//             if (res.ok && data.success) {
//                 setDepartments(data.data || []);
//             }
//         } catch (err) {
//             console.error('Failed to fetch departments:', err);
//         }
//     };

//     const fetchEmployees = async (companyId?: string) => {
//         try {
//             setLoading(true);
//             const url = companyId ? `/api/employee?companyId=${companyId}` : '/api/employee';
//             const response = await fetch(url);
//             if (!response.ok) {
//                 const text = await response.text();
//                 console.error(`Fetch employees failed with status ${response.status}:`, text.substring(0, 100));
//                 throw new Error(`Server returned ${response.status}`);
//             }
//             const result = await response.json();
//             if (result.success) {
//                 setEmployees(result.data || []);
//             }
//         } catch (error: any) {
//             console.error('Failed to fetch employees:', error);
//             await showAlert('Failed to fetch employees: ' + error.message, 'error');
//         } finally {
//             setLoading(false);
//         }
//     };

//     const handleSelectEmployee = async (employee: any) => {
//         try {
//             setLoading(true);
//             setSelectedEmployee(employee);
//             setSearchTerm('');

//             const response = await authenticatedFetch(`/api/employee/${employee.id}`);
//             if (!response.ok) {
//                 const text = await response.text();
//                 console.error(`Fetch employee details failed with status ${response.status}:`, text.substring(0, 100));
//                 throw new Error(`Server returned ${response.status}`);
//             }
//             const result = await response.json();

//             if (result.data) {
//                 if (result.data.leaveEntitlements) {
//                     setLeaveEntitlements(result.data.leaveEntitlements);
//                     setUpdatedEntitlements(result.data.leaveEntitlements.map((le: any) => ({
//                         ...le,
//                         pr_used: Number(le.pr_used) || 0,
//                         pr_balance: Number(le.pr_balance) || 0,
//                     })));
//                 } else {
//                     setLeaveEntitlements([]);
//                     setUpdatedEntitlements([]);
//                 }

//                 if (result.data.leaveHistory) {
//                     setLeaveHistory(result.data.leaveHistory);
//                 } else {
//                     setLeaveHistory([]);
//                 }
//             }

//             if (employee.pr_company_id) {
//                 const ltResponse = await authenticatedFetch(`/api/leave-type?pr_company_id=${employee.pr_company_id}`);
//                 if (!ltResponse.ok) {
//                     const text = await ltResponse.text();
//                     console.error(`Fetch leave types failed with status ${ltResponse.status}:`, text.substring(0, 100));
//                     throw new Error(`Server returned ${ltResponse.status}`);
//                 }
//                 const ltResult = await ltResponse.json();
//                 if (ltResult.success) {
//                     setLeaveTypes(ltResult.data);
//                 }
//             }
//         } catch (error) {
//             console.error('Failed to fetch employee details:', error);
//             await showAlert('Failed to load employee data', 'error');
//         } finally {
//             setLoading(false);
//         }
//     };

//     const handleApplyLeave = async () => {
//         if (!selectedEmployee) return;
//         const leaveYear = leaveRequest.pr_from_date.split('-')[0];
//         const selectedType = updatedEntitlements.find(e =>
//             String(e.pr_leave_type_id) === String(leaveRequest.pr_leave_type_id) &&
//             String(e.pr_year) === leaveYear
//         );

//         if (!selectedType) {
//             await showAlert(`Leave entitlement not found for this type in year ${leaveYear}. Please initialize ${leaveYear} entitlements first.`, 'error');
//             return;
//         }

//         if (leaveRequest.pr_status !== 'REJECTED' && leaveRequest.pr_total_days > (selectedType.pr_balance || 0)) {
//             await showAlert(`Insufficient leave balance. Available: ${selectedType.pr_balance}, Requested: ${leaveRequest.pr_total_days}`, 'error');
//             return;
//         }

//         try {
//             setLoading(true);
//             const response = await authenticatedFetch('/api/leave-request', {
//                 method: 'POST',
//                 headers: { 'Content-Type': 'application/json' },
//                 body: JSON.stringify({
//                     ...leaveRequest,
//                     pr_employee_id: selectedEmployee.id,
//                     pr_company_id: selectedEmployee.pr_company_id,
//                     pr_created_by: 'ADMIN',
//                 }),
//             });

//             if (!response.ok) {
//                 const text = await response.text();
//                 console.error(`Post leave request failed with status ${response.status}:`, text.substring(0, 100));
//                 throw new Error(`Server returned ${response.status}`);
//             }

//             const result = await response.json();
//             if (result.success) {
//                 await showAlert('Leave applied successfully!', 'success');
//                 setIsApplyingLeave(false);
//                 setLeaveRequest({
//                     pr_leave_type_id: '',
//                     pr_from_date: '',
//                     pr_to_date: '',
//                     pr_total_days: 0,
//                     pr_status: 'PENDING',
//                 });
//                 handleSelectEmployee(selectedEmployee);
//             } else {
//                 await showAlert('Error: ' + result.message, 'error');
//             }
//         } catch (error: any) {
//             console.error('Failed to apply leave:', error);
//             await showAlert('Error: ' + error.message, 'error');
//         } finally {
//             setLoading(false);
//         }
//     };

//     const calculateDays = (from: string, to: string) => {
//         if (!from || !to) return 0;
//         const start = new Date(from);
//         const end = new Date(to);
//         if (end < start) return 0;
//         const diffTime = Math.abs(end.getTime() - start.getTime());
//         const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;
//         return diffDays > 0 ? diffDays : 0;
//     };

//     const handleUpdateLeaveEntitlement = (index: number, field: string, value: any) => {
//         const newEntitlements = [...updatedEntitlements];
//         newEntitlements[index] = { ...newEntitlements[index] };

//         if (field === 'pr_used') {
//             const usedDays = parseFloat(value) || 0;
//             const totalAllocated = parseFloat(newEntitlements[index].pr_total_allocated) || 0;
//             newEntitlements[index].pr_used = usedDays;
//             newEntitlements[index].pr_balance = totalAllocated - usedDays;
//         } else {
//             newEntitlements[index][field] = value;
//         }
//         setUpdatedEntitlements(newEntitlements);
//     };

//     const handleSyncFromHistory = (index: number) => {
//         const entitlement = updatedEntitlements[index];
//         const matchingHistory = leaveHistory.filter(h => {
//             const leaveYear = h.pr_from_date.split('T')[0].split('-')[0];
//             return h.pr_leave_type_id === entitlement.pr_leave_type_id &&
//                 leaveYear === entitlement.pr_year.toString() &&
//                 (h.pr_status === 'APPROVED' || h.pr_status === 'PENDING');
//         });
//         const totalUsed = matchingHistory.reduce((sum, h) => sum + parseFloat(h.pr_total_days), 0);

//         handleUpdateLeaveEntitlement(index, 'pr_used', totalUsed);
//         showAlert(`Synced! Calculated ${totalUsed} days from approved history for ${entitlement.pr_year}. Click 'Save' to confirm.`, 'info');
//     };

//     const handleDeleteLeave = async (leaveId: string, leaveName: string) => {
//         if (!(await showConfirm(`Are you sure you want to delete the ${leaveName} request? The balance will be reverted automatically.`))) return;
//         try {
//             setLoading(true);
//             const response = await authenticatedFetch(`/api/leave-request?id=${leaveId}`, {
//                 method: 'DELETE',
//             });
//             const result = await response.json();
//             if (result.success) {
//                 await showAlert('Leave deleted and balance reverted automatically.', 'success');
//                 handleSelectEmployee(selectedEmployee); // Refresh
//             } else {
//                 await showAlert('Error: ' + result.message, 'error');
//             }
//         } catch (error: any) {
//             console.error('Delete error', error);
//             await showAlert('Failed to delete leave', 'error');
//         } finally {
//             setLoading(false);
//         }
//     };

//     const handleEditLeave = (leave: any) => {
//         setEditingLeave(leave);
//         setEditLeaveData({
//             pr_leave_request_id: leave.pr_leave_request_id,
//             pr_leave_type_id: leave.pr_leave_type_id,
//             pr_from_date: String(leave.pr_from_date).split('T')[0],
//             pr_to_date: String(leave.pr_to_date).split('T')[0],
//             pr_total_days: Number(leave.pr_total_days),
//             pr_status: leave.pr_status,
//         });
//     };

//     const handleSaveEditLeave = async () => {
//         try {
//             setLoading(true);
//             const response = await authenticatedFetch('/api/leave-request', {
//                 method: 'PUT',
//                 headers: { 'Content-Type': 'application/json' },
//                 body: JSON.stringify(editLeaveData),
//             });
//             const result = await response.json();
//             if (result.success) {
//                 await showAlert('Leave updated successfully!', 'success');
//                 setEditingLeave(null);
//                 handleSelectEmployee(selectedEmployee); // Refresh
//             } else {
//                 await showAlert('Error: ' + result.message, 'error');
//             }
//         } catch (error: any) {
//             console.error('Update error', error);
//             await showAlert('Failed to update leave', 'error');
//         } finally {
//             setLoading(false);
//         }
//     };

//     const handleInitializeNewYear = async () => {
//         if (!selectedEmployee || leaveEntitlements.length === 0) return;
//         const currentYear = new Date().getFullYear();
//         const nextYear = currentYear; // Initialize current year if missing
//         const alreadyExists = leaveEntitlements.some(e => Number(e.pr_year) === nextYear);
//         if (alreadyExists) {
//             await showAlert(`Year ${nextYear} entitlements are already initialized.`, 'info');
//             return;
//         }

//         if (!(await showConfirm(`Initialize ${nextYear} entitlements for ${getEmployeeDisplayName(selectedEmployee)} based on 2025 limits?`))) return;

//         try {
//             setLoading(true);
//             const response = await authenticatedFetch('/api/leave-entitlements/initialize', {
//                 method: 'POST',
//                 headers: { 'Content-Type': 'application/json' },
//                 body: JSON.stringify({
//                     pr_employee_id: selectedEmployee.id,
//                     pr_year: nextYear
//                 })
//             });
//             if (!response.ok) {
//                 const text = await response.text();
//                 console.error(`Initialize entitlements failed with status ${response.status}:`, text.substring(0, 100));
//                 throw new Error(`Server returned ${response.status}`);
//             }
//             const result = await response.json();
//             if (result.success) {
//                 await showAlert(result.message, 'success');
//                 handleSelectEmployee(selectedEmployee);
//             } else {
//                 await showAlert('Error: ' + result.message, 'error');
//             }
//         } catch (error: any) {
//             console.error('Failed to initialize entitlements:', error);
//             await showAlert('Error: ' + error.message, 'error');
//         } finally {
//             setLoading(false);
//         }
//     };

//     const handleSaveChanges = async () => {
//         if (!selectedEmployee) return;
//         try {
//             setIsSaving(true);
//             for (const entitlement of updatedEntitlements) {
//                 const response = await authenticatedFetch('/api/leave-entitlements', {
//                     method: 'PUT',
//                     headers: { 'Content-Type': 'application/json' },
//                     body: JSON.stringify({
//                         pr_entitlement_id: entitlement.pr_entitlement_id,
//                         pr_used: entitlement.pr_used,
//                         pr_balance: entitlement.pr_balance,
//                     }),
//                 });
//                 if (!response.ok) {
//                     const text = await response.text();
//                     console.error(`Update entitlement failed for ID ${entitlement.pr_entitlement_id} with status ${response.status}:`, text.substring(0, 100));
//                     throw new Error(`Server returned ${response.status}`);
//                 }
//                 const result = await response.json();
//                 if (!result.success) throw new Error(result.message || 'Failed to update leave entitlement');
//             }
//             await showAlert('Leave entitlements updated successfully!', 'success');
//             handleSelectEmployee(selectedEmployee);
//         } catch (error: any) {
//             console.error('Failed to save changes:', error);
//             await showAlert('Error: ' + error.message, 'error');
//         } finally {
//             setIsSaving(false);
//         }
//     };

//     const filteredEmployees = useMemo(() => {
//         return employees.filter((emp) => {
//             const matchesDepartment = !selectedDepartmentId || String(emp.pr_department_id) === selectedDepartmentId;
//             if (!matchesDepartment) return false;

//             if (!searchTerm) return true;
//             const searchLower = searchTerm.toLowerCase();
//             return `${emp.pr_first_name} ${emp.pr_last_name} ${emp.pr_employee_id}`
//                 .toLowerCase()
//                 .includes(searchLower);
//         });
//     }, [employees, searchTerm, selectedDepartmentId]);

//     const memoizedCompanyName = useMemo(() => {
//         if (companies.length === 0) return 'Loading...';
//         return companies.find(c => String(c.pr_company_id) === String(selectedCompanyId))?.pr_company_name || companies[0].pr_company_name;
//     }, [companies, selectedCompanyId]);

//     const uniqueLeaveTypes = useMemo(() => {
//         const seen = new Set();
//         return updatedEntitlements.filter(ent => {
//             if (seen.has(ent.pr_leave_type_id)) return false;
//             seen.add(ent.pr_leave_type_id);
//             return true;
//         });
//     }, [updatedEntitlements]);

//     const processedHistory = useMemo(() => {
//         return leaveHistory.map(l => {
//             let statusClass = 'bg-yellow-100 text-yellow-800';
//             if (l.pr_status === 'APPROVED') statusClass = 'bg-green-100 text-green-800';
//             else if (l.pr_status === 'REJECTED') statusClass = 'bg-red-100 text-red-800';
//             return { ...l, statusClass };
//         });
//     }, [leaveHistory]);

//     if (!hasPermission('LEAVE_ENTITLEMENT', 'view')) {
//         return (
//             <div className="min-h-screen bg-white p-4 md:p-8 flex items-center justify-center">
//                 <div className="max-w-md w-full text-center">
//                     <div className="bg-red-50 p-8 rounded-3xl border border-red-100 shadow-sm">
//                         <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
//                             <svg className="w-8 h-8 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
//                                 <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
//                             </svg>
//                         </div>
//                         <h2 className="text-2xl font-bold text-gray-900 mb-2">Access Denied</h2>
//                         <p className="text-gray-600">You don't have permission to view Leave Entitlements.</p>
//                     </div>
//                 </div>
//             </div>
//         );
//     }

//     return (
//         <div className="min-h-screen bg-gradient-to-br from-gray-50 to-slate-100 p-4 md:p-6 lg:p-8">
//             {/* Edit Modal */}
//             {editingLeave && (
//                 <div
//                     className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-backdrop-fade-in"
//                     style={{ backgroundColor: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(2px)' }}
//                 >
//                     <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg overflow-hidden animate-modal-fade-in border border-gray-100">
//                         <div className="bg-gradient-to-r from-blue-50 to-indigo-50 px-6 py-5 border-b border-gray-200 flex justify-between items-center">
//                             <h3 className="text-xl font-bold text-gray-800">Edit Leave Request</h3>
//                             <button onClick={() => setEditingLeave(null)} className="text-gray-400 hover:text-gray-600 transition-colors p-1 rounded-lg hover:bg-gray-200/50">
//                                 <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
//                                     <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
//                                 </svg>
//                             </button>
//                         </div>
//                         <div className="p-6 space-y-5 bg-white">
//                             <div>
//                                 <label className="block text-sm font-semibold text-gray-700 mb-1.5">Status</label>
//                                 <select
//                                     value={editLeaveData.pr_status}
//                                     onChange={(e) => setEditLeaveData({ ...editLeaveData, pr_status: e.target.value })}
//                                     className="w-full px-4 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm font-medium focus:ring-2 focus:ring-blue-500 outline-none transition-all hover:border-blue-400"
//                                 >
//                                     <option value="PENDING">Pending</option>
//                                     <option value="APPROVED">Approved</option>
//                                     <option value="REJECTED">Rejected</option>
//                                 </select>
//                             </div>
//                             <div className="grid grid-cols-2 gap-4 border-t border-gray-100 pt-5">
//                                 <div>
//                                     <label className="block text-sm font-semibold text-gray-700 mb-1.5">From Date</label>
//                                     <input
//                                         type="date"
//                                         value={editLeaveData.pr_from_date}
//                                         onChange={(e) => {
//                                             const d = calculateDays(e.target.value, editLeaveData.pr_to_date);
//                                             setEditLeaveData({ ...editLeaveData, pr_from_date: e.target.value, pr_total_days: d });
//                                         }}
//                                         className="w-full px-4 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm font-medium focus:ring-2 focus:ring-blue-500 outline-none transition-all hover:border-blue-400"
//                                     />
//                                 </div>
//                                 <div>
//                                     <label className="block text-sm font-semibold text-gray-700 mb-1.5">To Date</label>
//                                     <input
//                                         type="date"
//                                         value={editLeaveData.pr_to_date}
//                                         onChange={(e) => {
//                                             const d = calculateDays(editLeaveData.pr_from_date, e.target.value);
//                                             setEditLeaveData({ ...editLeaveData, pr_to_date: e.target.value, pr_total_days: d });
//                                         }}
//                                         className="w-full px-4 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm font-medium focus:ring-2 focus:ring-blue-500 outline-none transition-all hover:border-blue-400"
//                                     />
//                                 </div>
//                             </div>
//                             <div className="bg-blue-50 p-4 rounded-xl border border-blue-100 flex items-center justify-between">
//                                 <label className="text-sm font-semibold text-blue-900">Computed Duration</label>
//                                 <div className="text-xl font-bold text-blue-700">
//                                     {editLeaveData.pr_total_days} <span className="text-sm font-medium opacity-75">days</span>
//                                 </div>
//                             </div>
//                             <div className="flex justify-end gap-3 mt-6 pt-6 border-t border-gray-100">
//                                 <button onClick={() => setEditingLeave(null)} className="px-5 py-2.5 font-medium text-gray-700 bg-white border border-gray-300 rounded-xl hover:bg-gray-50 transition-colors shadow-sm">
//                                     Cancel
//                                 </button>
//                                 <button onClick={handleSaveEditLeave} disabled={loading} className="px-5 py-2.5 font-medium text-white bg-gradient-to-r from-blue-600 to-indigo-600 rounded-xl hover:from-blue-700 hover:to-indigo-700 transition-all shadow-md hover:shadow-lg disabled:opacity-50 disabled:cursor-not-allowed">
//                                     {loading ? 'Saving...' : 'Save Changes'}
//                                 </button>
//                             </div>
//                         </div>
//                     </div>
//                 </div>
//             )}

//             <div className="max-w-7xl mx-auto">
//                 <div className="bg-white rounded-2xl shadow-lg overflow-hidden">
//                     {/* Header */}
//                     <div className="bg-white px-6 py-8 md:py-10 border-b">
//                         <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
//                             <div>
//                                 <h1 className="text-2xl md:text-3xl font-bold text-black mb-2">
//                                     Leave Entitlements Management
//                                 </h1>
//                                 <p className="text-gray-700 text-sm md:text-base">
//                                     Manage and update employee leave balances efficiently
//                                 </p>
//                             </div>

//                             {selectedEmployee && (
//                                 <div className="bg-gray-100 rounded-xl p-4 border border-gray-300">
//                                     <div className="flex items-center gap-3">
//                                         <div className="w-10 h-10 bg-gray-300 rounded-full flex items-center justify-center">
//                                             <span className="text-black font-bold text-sm">
//                                                 {selectedEmployee.pr_first_name?.[0]}
//                                                 {selectedEmployee.pr_last_name?.[0]}
//                                             </span>
//                                         </div>
//                                         <div>
//                                             <h3 className="text-black font-semibold">
//                                                 {selectedEmployee.pr_first_name} {selectedEmployee.pr_last_name}
//                                             </h3>
//                                             <p className="text-gray-600 text-xs">
//                                                 {selectedEmployee.pr_employee_id}
//                                             </p>
//                                         </div>
//                                     </div>
//                                 </div>
//                             )}
//                         </div>
//                     </div>


//                     <div className="grid grid-cols-1 lg:grid-cols-4 gap-6 p-6">
//                         {/* Left Panel - Employee Search */}
//                         <div className="lg:col-span-1">
//                             <div className="bg-gray-50 rounded-xl border border-gray-200 p-5 sticky top-6">
//                                 <div className="mb-6">
//                                     <h2 className="text-lg font-semibold text-gray-800 mb-3">Company</h2>
//                                     <div className="w-full px-4 py-3 bg-white border border-gray-200 rounded-lg text-sm mb-4 font-semibold text-gray-700">
//                                         {memoizedCompanyName}
//                                     </div>

//                                     <h2 className="text-lg font-semibold text-gray-800 mb-3">Department</h2>
//                                     <select
//                                         value={selectedDepartmentId}
//                                         onChange={(e) => setSelectedDepartmentId(e.target.value)}
//                                         className="w-full px-4 py-3 bg-white border border-gray-200 rounded-lg text-sm mb-4 font-medium text-gray-700 outline-none focus:ring-2 focus:ring-blue-500"
//                                     >
//                                         <option value="">All Departments</option>
//                                         {departments.map((dept) => (
//                                             <option key={dept.pr_department_id} value={dept.pr_department_id}>
//                                                 {dept.pr_department_name}
//                                             </option>
//                                         ))}
//                                     </select>

//                                     <h2 className="text-lg font-semibold text-gray-800 mb-3">Select Employee</h2>
//                                     <div className="relative">
//                                         <input
//                                             type="text"
//                                             placeholder="Search by ID or name..."
//                                             value={searchTerm}
//                                             onChange={(e) => setSearchTerm(e.target.value)}
//                                             className="w-full px-4 py-3 bg-white border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-all text-sm"
//                                         />
//                                         <div className="absolute right-3 top-3">
//                                             <svg className="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
//                                                 <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
//                                             </svg>
//                                         </div>
//                                     </div>
//                                 </div>

//                                 <div className="space-y-2 max-h-[500px] overflow-y-auto pr-2">
//                                     {!selectedCompanyId ? (
//                                         <div className="text-center py-8 text-gray-500 text-sm">
//                                             Please select a company to view employees
//                                         </div>
//                                     ) : filteredEmployees.length === 0 ? (
//                                         <div className="text-center py-8 text-gray-500 text-sm">
//                                             No employees found for this company
//                                         </div>
//                                     ) : (
//                                         filteredEmployees.map((emp) => (
//                                             <button
//                                                 key={emp.id}
//                                                 onClick={() => handleSelectEmployee(emp)}
//                                                 className={`w-full p-4 rounded-xl text-left transition-all duration-200 ${selectedEmployee?.id === emp.id
//                                                     ? 'bg-gradient-to-r from-blue-50 to-indigo-50 border-2 border-blue-200 shadow-sm'
//                                                     : 'bg-white border border-gray-200 hover:border-blue-200 hover:bg-blue-50/50'
//                                                     }`}
//                                             >
//                                                 <div className="flex items-center gap-3">
//                                                     <div className={`w-8 h-8 rounded-full flex items-center justify-center ${selectedEmployee?.id === emp.id
//                                                         ? 'bg-blue-100 text-blue-600'
//                                                         : 'bg-gray-100 text-gray-600'
//                                                         }`}>
//                                                         <span className="font-bold text-sm">
//                                                             {emp.pr_first_name?.[0]}{emp.pr_last_name?.[0]}
//                                                         </span>
//                                                     </div>
//                                                     <div className="flex-1 min-w-0">
//                                                         <p className="font-semibold text-gray-800 text-sm truncate">{getEmployeeDisplayName(emp)}</p>
//                                                         <p className="text-xs text-gray-500 truncate">{emp.pr_employee_id}</p>
//                                                     </div>
//                                                 </div>
//                                             </button>
//                                         ))
//                                     )}
//                                 </div>
//                             </div>
//                         </div>

//                         {/* Right Panel - Content */}
//                         <div className="lg:col-span-3">
//                             {selectedEmployee ? (
//                                 <div className="space-y-6">
//                                     {/* Quick Apply Leave Card */}
//                                     <div className="bg-gradient-to-r from-slate-50 to-blue-50 rounded-2xl border border-blue-100 p-5 md:p-6 shadow-sm">
//                                         <div className="flex items-center justify-between mb-5">
//                                             <div>
//                                                 <h3 className="text-lg font-bold text-gray-800">
//                                                     Quick Leave Application
//                                                 </h3>
//                                                 <p className="text-gray-600 text-sm">
//                                                     Apply leave for selected employee
//                                                 </p>
//                                             </div>
//                                             <div className="p-2 bg-white rounded-lg border border-blue-100">
//                                                 <svg className="w-6 h-6 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
//                                                     <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
//                                                         d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
//                                                 </svg>
//                                             </div>
//                                         </div>

//                                         {/* 🔹 Equal 5-column grid */}
//                                         <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">

//                                             {/* 1️⃣ Leave Type */}
//                                             <div>
//                                                 <label className="block text-xs font-semibold text-gray-700 mb-2">
//                                                     Leave Type
//                                                 </label>
//                                                 <select
//                                                     value={leaveRequest.pr_leave_type_id}
//                                                     onChange={(e) =>
//                                                         setLeaveRequest({ ...leaveRequest, pr_leave_type_id: e.target.value })
//                                                     }
//                                                     className="w-full px-4 py-3 bg-white border border-gray-300 rounded-xl text-sm font-medium focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
//                                                 >
//                                                     <option value="">Select Type</option>
//                                                     {uniqueLeaveTypes.map((ent) => (
//                                                         <option key={ent.pr_leave_type_id} value={ent.pr_leave_type_id}>
//                                                             {ent.pr_leave_name}
//                                                         </option>
//                                                     ))}
//                                                 </select>
//                                             </div>

//                                             {/* 2️⃣ From Date */}
//                                             <div>
//                                                 <label className="block text-xs font-semibold text-gray-700 mb-2">
//                                                     From Date
//                                                 </label>
//                                                 <input
//                                                     type="date"
//                                                     value={leaveRequest.pr_from_date}
//                                                     onChange={(e) => {
//                                                         const d = calculateDays(e.target.value, leaveRequest.pr_to_date);
//                                                         setLeaveRequest({
//                                                             ...leaveRequest,
//                                                             pr_from_date: e.target.value,
//                                                             pr_total_days: d,
//                                                         });
//                                                     }}
//                                                     className="w-full px-4 py-3 bg-white border border-gray-300 rounded-xl text-sm font-medium focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
//                                                 />
//                                             </div>

//                                             {/* 3️⃣ To Date */}
//                                             <div>
//                                                 <label className="block text-xs font-semibold text-gray-700 mb-2">
//                                                     To Date
//                                                 </label>
//                                                 <input
//                                                     type="date"
//                                                     value={leaveRequest.pr_to_date}
//                                                     onChange={(e) => {
//                                                         const d = calculateDays(leaveRequest.pr_from_date, e.target.value);
//                                                         setLeaveRequest({
//                                                             ...leaveRequest,
//                                                             pr_to_date: e.target.value,
//                                                             pr_total_days: d,
//                                                         });
//                                                     }}
//                                                     className="w-full px-4 py-3 bg-white border border-gray-300 rounded-xl text-sm font-medium focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
//                                                 />
//                                             </div>

//                                             {/* 4️⃣ Status */}
//                                             <div>
//                                                 <label className="block text-xs font-semibold text-gray-700 mb-2">
//                                                     Status
//                                                 </label>
//                                                 <select
//                                                     value={leaveRequest.pr_status}
//                                                     onChange={(e) =>
//                                                         setLeaveRequest({ ...leaveRequest, pr_status: e.target.value })
//                                                     }
//                                                     className="w-full px-4 py-3 bg-white border border-gray-300 rounded-xl text-sm font-medium focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
//                                                 >
//                                                     <option value="PENDING">Pending</option>
//                                                     <option value="APPROVED">Approved</option>
//                                                     <option value="REJECTED">Rejected</option>
//                                                 </select>
//                                             </div>

//                                             {/* 5️⃣ Apply Button */}
//                                             <div className="flex flex-col justify-end">
//                                                 {hasPermission('LEAVE_ENTITLEMENT', 'create') ? (
//                                                     <button
//                                                         onClick={handleApplyLeave}
//                                                         disabled={
//                                                             loading ||
//                                                             !leaveRequest.pr_leave_type_id ||
//                                                             !leaveRequest.pr_from_date ||
//                                                             !leaveRequest.pr_to_date
//                                                         }
//                                                         className="w-full px-6 py-3 bg-gradient-to-r from-blue-600 to-indigo-600 text-white rounded-xl font-semibold text-sm hover:from-blue-700 hover:to-indigo-700 transition-all disabled:opacity-50 disabled:cursor-not-allowed shadow-md hover:shadow-lg"
//                                                     >
//                                                         {loading ? 'Processing...' : 'Apply'}
//                                                     </button>
//                                                 ) : (
//                                                     <div className="text-center p-2 text-red-500 font-bold text-[10px] bg-red-50 rounded-lg">
//                                                         NO PERMISSION
//                                                     </div>
//                                                 )}
//                                             </div>
//                                         </div>

//                                         {/* 🔹 Footer */}
//                                         <div className="mt-4 flex items-center gap-2">
//                                             <div className="px-3 py-1.5 bg-blue-100 text-blue-700 rounded-lg">
//                                                 <span className="text-lg font-bold">
//                                                     {leaveRequest.pr_total_days}
//                                                 </span>
//                                                 <span className="text-xs font-semibold ml-1">days</span>
//                                             </div>
//                                             <span className="text-sm text-gray-600">Total duration</span>
//                                         </div>
//                                     </div>


//                                     {/* Tabs */}
//                                     <div className="border-b border-gray-200">
//                                         <nav className="flex space-x-8">
//                                             <button
//                                                 onClick={() => setActiveTab('entitlements')}
//                                                 className={`py-3 px-1 font-medium text-sm border-b-2 transition-all ${activeTab === 'entitlements'
//                                                     ? 'border-blue-600 text-blue-600'
//                                                     : 'border-transparent text-gray-500 hover:text-gray-700'
//                                                     }`}
//                                             >
//                                                 Leave Entitlements
//                                             </button>
//                                             <button
//                                                 onClick={() => setActiveTab('history')}
//                                                 className={`py-3 px-1 font-medium text-sm border-b-2 transition-all ${activeTab === 'history'
//                                                     ? 'border-blue-600 text-blue-600'
//                                                     : 'border-transparent text-gray-500 hover:text-gray-700'
//                                                     }`}
//                                             >
//                                                 Leave History
//                                             </button>
//                                         </nav>
//                                     </div>

//                                     {/* Content based on active tab */}
//                                     {activeTab === 'entitlements' ? (
//                                         <div className="space-y-6">
//                                             <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
//                                                 <div>
//                                                     <h3 className="text-lg font-bold text-gray-800">Current Entitlements</h3>
//                                                     <p className="text-gray-600 text-sm">Manage leave balances for {getEmployeeDisplayName(selectedEmployee)}</p>
//                                                 </div>
//                                                 {!updatedEntitlements.some(e => Number(e.pr_year) === new Date().getFullYear()) && (
//                                                     <button
//                                                         onClick={handleInitializeNewYear}
//                                                         className="px-4 py-2.5 bg-gradient-to-r from-emerald-50 to-green-50 text-emerald-700 rounded-lg text-sm font-semibold border border-emerald-200 hover:bg-emerald-100 transition-all flex items-center gap-2 whitespace-nowrap"
//                                                     >
//                                                         <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
//                                                             <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
//                                                         </svg>
//                                                         Initialize {new Date().getFullYear()}
//                                                     </button>
//                                                 )}
//                                             </div>

//                                             <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
//                                                 {updatedEntitlements.map((ent, idx) => (
//                                                     <div key={ent.pr_entitlement_id} className="bg-white border border-gray-200 rounded-xl p-5 hover:border-blue-200 transition-all">
//                                                         <div className="flex justify-between items-start mb-4">
//                                                             <div>
//                                                                 <div className="flex items-center gap-2 mb-1">
//                                                                     <h4 className="font-bold text-gray-800">{ent.pr_leave_name}</h4>
//                                                                     <span className="px-2 py-0.5 bg-gray-100 text-gray-600 text-xs font-semibold rounded">
//                                                                         {ent.pr_year}
//                                                                     </span>
//                                                                 </div>
//                                                                 <p className="text-xs text-gray-500">{ent.pr_leave_code}</p>
//                                                             </div>
//                                                             <button
//                                                                 onClick={() => handleSyncFromHistory(idx)}
//                                                                 className="text-xs font-semibold text-blue-600 hover:text-blue-800 bg-blue-50 hover:bg-blue-100 px-3 py-1.5 rounded-lg border border-blue-100 transition-colors flex items-center gap-1"
//                                                                 title="Sync from history"
//                                                             >
//                                                                 <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
//                                                                     <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
//                                                                 </svg>
//                                                                 Sync
//                                                             </button>
//                                                         </div>

//                                                         <div className="grid grid-cols-3 gap-3 mb-4">
//                                                             <div className="bg-blue-50 rounded-lg p-3">
//                                                                 <p className="text-xs text-gray-600 font-medium mb-1">Allocated</p>
//                                                                 <p className="text-xl font-bold text-blue-700">{ent.pr_total_allocated}</p>
//                                                             </div>
//                                                             <div className="bg-amber-50 rounded-lg p-3">
//                                                                 <p className="text-xs text-gray-600 font-medium mb-1">Used</p>
//                                                                 <input
//                                                                     type="number"
//                                                                     min="0"
//                                                                     value={ent.pr_used}
//                                                                     onChange={(e) => handleUpdateLeaveEntitlement(idx, 'pr_used', e.target.value)}
//                                                                     className="w-full bg-transparent border-none text-xl font-bold text-amber-700 focus:outline-none"
//                                                                 />
//                                                             </div>
//                                                             <div className={`rounded-lg p-3 ${ent.pr_balance < 0 ? 'bg-red-50' : 'bg-emerald-50'}`}>
//                                                                 <p className="text-xs text-gray-600 font-medium mb-1">Balance</p>
//                                                                 <p className={`text-xl font-bold ${ent.pr_balance < 0 ? 'text-red-700' : 'text-emerald-700'}`}>
//                                                                     {ent.pr_balance}
//                                                                 </p>
//                                                             </div>
//                                                         </div>
//                                                     </div>
//                                                 ))}
//                                             </div>

//                                             {updatedEntitlements.length > 0 && (
//                                                 <div className="bg-gray-50 rounded-xl border border-gray-200 p-5">
//                                                     <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
//                                                         <div>
//                                                             <p className="font-medium text-gray-700">Manual adjustments made</p>
//                                                             <p className="text-sm text-gray-500">Click save to update the database</p>
//                                                         </div>
//                                                         <div className="flex gap-3">
//                                                             <button
//                                                                 onClick={() => handleSelectEmployee(selectedEmployee)}
//                                                                 className="px-5 py-2.5 border border-gray-300 text-gray-700 rounded-lg font-medium hover:bg-gray-50 transition-colors"
//                                                             >
//                                                                 Cancel
//                                                             </button>
//                                                             {hasPermission('LEAVE_ENTITLEMENT', 'edit') ? (
//                                                                 <button
//                                                                     onClick={handleSaveChanges}
//                                                                     disabled={isSaving}
//                                                                     className="px-5 py-2.5 bg-gradient-to-r from-blue-600 to-indigo-600 text-white rounded-lg font-medium hover:from-blue-700 hover:to-indigo-700 transition-all disabled:opacity-50 flex items-center gap-2"
//                                                                 >
//                                                                     {isSaving ? (
//                                                                         <>
//                                                                             <svg className="animate-spin h-4 w-4 text-white" fill="none" viewBox="0 0 24 24">
//                                                                                 <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
//                                                                                 <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
//                                                                             </svg>
//                                                                             Saving...
//                                                                         </>
//                                                                     ) : 'Save Changes'}
//                                                                 </button>
//                                                             ) : (
//                                                                 <div className="px-5 py-2.5 bg-red-50 text-red-600 border border-red-100 font-bold text-sm rounded-lg flex items-center">
//                                                                     READ ONLY
//                                                                 </div>
//                                                             )}
//                                                         </div>
//                                                     </div>
//                                                 </div>
//                                             )}
//                                         </div>
//                                     ) : (
//                                         <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
//                                             <div className="p-5 border-b border-gray-200">
//                                                 <h3 className="font-bold text-gray-800">Leave History</h3>
//                                                 <p className="text-sm text-gray-600">Recent leave applications</p>
//                                             </div>
//                                             <div className="overflow-x-auto">
//                                                 <table className="w-full">
//                                                     <thead className="bg-gray-50">
//                                                         <tr>
//                                                             <th className="px-5 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider">Leave Type</th>
//                                                             <th className="px-5 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider">Date Range</th>
//                                                             <th className="px-5 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider">Days</th>
//                                                             <th className="px-5 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider">Status</th>
//                                                             <th className="px-5 py-3 text-center text-xs font-semibold text-gray-700 uppercase tracking-wider">Action</th>
//                                                         </tr>
//                                                     </thead>
//                                                     <tbody className="divide-y divide-gray-200">
//                                                         {processedHistory.map((l, index) => (
//                                                             <tr key={`${l.pr_leave_request_id}-${index}`} className="hover:bg-gray-50/50">
//                                                                 <td className="px-5 py-4">
//                                                                     <div>
//                                                                         <p className="font-medium text-gray-900">{l.pr_leave_name}</p>
//                                                                         <p className="text-xs text-gray-500">By {l.pr_created_by}</p>
//                                                                     </div>
//                                                                 </td>
//                                                                 <td className="px-5 py-4 text-sm text-gray-700">
//                                                                     {new Date(l.pr_from_date).toLocaleDateString()} - {new Date(l.pr_to_date).toLocaleDateString()}
//                                                                 </td>
//                                                                 <td className="px-5 py-4">
//                                                                     <span className="px-3 py-1 bg-gray-100 text-gray-700 rounded-full text-sm font-medium">
//                                                                         {l.pr_total_days} days
//                                                                     </span>
//                                                                 </td>
//                                                                 <td className="px-5 py-4">
//                                                                     <span className={`px-3 py-1 rounded-full text-xs font-semibold ${l.statusClass}`}>
//                                                                         {l.pr_status}
//                                                                     </span>
//                                                                 </td>
//                                                                 <td className="px-5 py-4 text-center">
//                                                                     <div className="flex items-center justify-center gap-2">
//                                                                         {hasPermission('LEAVE_ENTITLEMENT', 'edit') && (
//                                                                             <button
//                                                                                 onClick={() => handleEditLeave(l)}
//                                                                                 className="text-blue-500 hover:text-blue-700 hover:bg-blue-50 p-2 rounded-lg transition-colors"
//                                                                                 title="Edit Leave Request"
//                                                                             >
//                                                                                 <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
//                                                                                     <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
//                                                                                 </svg>
//                                                                             </button>
//                                                                         )}
//                                                                         {hasPermission('LEAVE_ENTITLEMENT', 'delete') && (
//                                                                             <button
//                                                                                 onClick={() => handleDeleteLeave(l.pr_leave_request_id, l.pr_leave_name)}
//                                                                                 className="text-red-500 hover:text-red-700 hover:bg-red-50 p-2 rounded-lg transition-colors"
//                                                                                 title="Delete Leave & Revert Balance"
//                                                                             >
//                                                                                 <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
//                                                                                     <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
//                                                                                 </svg>
//                                                                             </button>
//                                                                         )}
//                                                                         {!hasPermission('LEAVE_ENTITLEMENT', 'edit') && !hasPermission('LEAVE_ENTITLEMENT', 'delete') && (
//                                                                             <span className="text-gray-400 text-[10px] font-bold">READ ONLY</span>
//                                                                         )}
//                                                                     </div>
//                                                                 </td>
//                                                             </tr>
//                                                         ))}
//                                                     </tbody>
//                                                 </table>
//                                                 {leaveHistory.length === 0 && (
//                                                     <div className="py-12 text-center">
//                                                         <div className="mx-auto w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mb-4">
//                                                             <svg className="w-8 h-8 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
//                                                                 <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
//                                                             </svg>
//                                                         </div>
//                                                         <p className="text-gray-500">No leave records found</p>
//                                                     </div>
//                                                 )}
//                                             </div>
//                                         </div>
//                                     )}
//                                 </div>
//                             ) : (
//                                 <div className="bg-white border-2 border-dashed border-gray-300 rounded-2xl p-12 text-center">
//                                     <div className="max-w-sm mx-auto">
//                                         <div className="w-20 h-20 bg-gradient-to-r from-blue-50 to-indigo-50 rounded-full flex items-center justify-center mx-auto mb-6">
//                                             <svg className="w-10 h-10 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
//                                                 <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
//                                             </svg>
//                                         </div>
//                                         <h3 className="text-lg font-bold text-gray-800 mb-2">Select an Employee</h3>
//                                         <p className="text-gray-600 mb-6">Choose an employee from the list to view and manage their leave entitlements</p>
//                                         <div className="text-sm text-gray-500">
//                                             <p className="mb-1">• View leave balances</p>
//                                             <p className="mb-1">• Apply for leave</p>
//                                             <p>• Review leave history</p>
//                                         </div>
//                                     </div>
//                                 </div>
//                             )}
//                         </div>
//                     </div>
//                 </div>

//                 {/* Footer Note */}

//             </div>
//         </div>
//     );
// }






















'use client';

import { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { useModal } from '@/components/ModalProvider';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from "@/app/utils/authHelper";
import { matchesEmployeeFilter, getEmployeeDisplayName } from '@/lib/utils/employeeFilter';


export default function LeaveEntitlementsPage() {
    const { hasPermission } = usePermissions();
    const { showAlert, showConfirm } = useModal();
    const router = useRouter();

    const [loading, setLoading] = useState(false);
    const [employees, setEmployees] = useState<any[]>([]);
    const [searchTerm, setSearchTerm] = useState('');
    const [selectedEmployee, setSelectedEmployee] = useState<any>(null);
    const [leaveEntitlements, setLeaveEntitlements] = useState<any[]>([]);
    const [updatedEntitlements, setUpdatedEntitlements] = useState<any[]>([]);
    const [leaveHistory, setLeaveHistory] = useState<any[]>([]);
    const [leaveTypes, setLeaveTypes] = useState<any[]>([]);
    const [isSaving, setIsSaving] = useState(false);
    const [isApplyingLeave, setIsApplyingLeave] = useState(false);
    const [activeTab, setActiveTab] = useState<'entitlements' | 'history'>('entitlements');
    const [companies, setCompanies] = useState<any[]>([]);
    const [selectedCompanyId, setSelectedCompanyId] = useState<string>('');
    const [departments, setDepartments] = useState<any[]>([]);
    const [selectedDepartmentId, setSelectedDepartmentId] = useState<string>('');

    const [leaveRequest, setLeaveRequest] = useState({
        pr_leave_type_id: '',
        pr_from_date: '',
        pr_to_date: '',
        pr_total_days: 0,
        pr_status: 'PENDING',
        pr_leave_duration: 'Full Day',
    });

    // Custom Leave Type Management (Only enables on '+ Add Custom'; does not add to dropdown)
    const [showCustomLeaveInput, setShowCustomLeaveInput] = useState(false);
    const [customLeaveText, setCustomLeaveText] = useState('');

    const getTodayIso = () => {
        const today = new Date();
        const year = today.getFullYear();
        const month = String(today.getMonth() + 1).padStart(2, '0');
        const day = String(today.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    };

    useEffect(() => {
        try {
            localStorage.removeItem('payplus_custom_leave_types');
        } catch { }
    }, []);

    const [editingLeave, setEditingLeave] = useState<any>(null);
    const [editLeaveData, setEditLeaveData] = useState({
        pr_leave_request_id: '',
        pr_leave_type_id: '',
        pr_from_date: '',
        pr_to_date: '',
        pr_total_days: 0,
        pr_status: 'PENDING',
        pr_leave_duration: 'Full Day',
    });

    useEffect(() => {
        fetchCompanies();
        // Don't fetch employees on initial load - wait for company selection
    }, []);

    const fetchCompanies = async () => {
        try {
            const res = await authenticatedFetch('/api/company');
            const data = await res.json();
            if (res.ok) {
                setCompanies(data.data || []);
                // Auto-select first company for single-company mode
                if (data.data && data.data.length > 0) {
                    const firstCompanyId = String(data.data[0].pr_company_id);
                    setSelectedCompanyId(firstCompanyId);
                    fetchEmployees(firstCompanyId);
                    fetchDepartments(firstCompanyId);
                }
            }
        } catch (err) {
            console.error('Failed to fetch companies:', err);
        }
    };

    const fetchDepartments = async (companyId: string) => {
        try {
            const res = await authenticatedFetch(`/api/department?companyId=${companyId}`);
            const data = await res.json();
            if (res.ok && data.success) {
                setDepartments(data.data || []);
            }
        } catch (err) {
            console.error('Failed to fetch departments:', err);
        }
    };

    const fetchEmployees = async (companyId?: string) => {
        try {
            setLoading(true);
            const url = companyId ? `/api/employee?companyId=${companyId}` : '/api/employee';
            const response = await authenticatedFetch(url);
            if (!response.ok) {
                const text = await response.text();
                console.error(`Fetch employees failed with status ${response.status}:`, text.substring(0, 100));
                throw new Error(`Server returned ${response.status}`);
            }
            const result = await response.json();
            if (result.success) {
                setEmployees(result.data || []);
            }
        } catch (error: any) {
            console.error('Failed to fetch employees:', error);
            await showAlert('Failed to fetch employees: ' + error.message, 'error');
        } finally {
            setLoading(false);
        }
    };

    const handleSelectEmployee = async (employee: any) => {
        try {
            setLoading(true);
            setSelectedEmployee(employee);
            setSearchTerm('');
            setShowCustomLeaveInput(false);
            setCustomLeaveText('');

            const response = await authenticatedFetch(`/api/employee/${employee.id}`);
            if (!response.ok) {
                const text = await response.text();
                console.error(`Fetch employee details failed with status ${response.status}:`, text.substring(0, 100));
                throw new Error(`Server returned ${response.status}`);
            }
            const result = await response.json();

            if (result.data) {
                if (result.data.leaveEntitlements) {
                    setLeaveEntitlements(result.data.leaveEntitlements);
                    setUpdatedEntitlements(result.data.leaveEntitlements.map((le: any) => ({
                        ...le,
                        pr_used: Number(le.pr_used) || 0,
                        pr_balance: Number(le.pr_balance) || 0,
                    })));
                } else {
                    setLeaveEntitlements([]);
                    setUpdatedEntitlements([]);
                }

                if (result.data.leaveHistory) {
                    setLeaveHistory(result.data.leaveHistory);
                } else {
                    setLeaveHistory([]);
                }
            }

            if (employee.pr_company_id) {
                const ltResponse = await authenticatedFetch(`/api/leave-type?pr_company_id=${employee.pr_company_id}`);
                if (!ltResponse.ok) {
                    const text = await ltResponse.text();
                    console.error(`Fetch leave types failed with status ${ltResponse.status}:`, text.substring(0, 100));
                    throw new Error(`Server returned ${ltResponse.status}`);
                }
                const ltResult = await ltResponse.json();
                if (ltResult.success) {
                    setLeaveTypes(ltResult.data);
                }
            }
        } catch (error) {
            console.error('Failed to fetch employee details:', error);
            await showAlert('Failed to load employee data', 'error');
        } finally {
            setLoading(false);
        }
    };

    const handleLeaveDurationChange = (duration: string) => {
        let totalDays = leaveRequest.pr_total_days;
        let toDate = leaveRequest.pr_to_date;

        if (duration === 'Morning Half' || duration === 'Evening Half') {
            totalDays = 0.5;
            if (leaveRequest.pr_from_date) {
                toDate = leaveRequest.pr_from_date;
            }
        } else {
            totalDays = calculateDays(leaveRequest.pr_from_date, leaveRequest.pr_to_date);
        }

        setLeaveRequest({
            ...leaveRequest,
            pr_leave_duration: duration,
            pr_total_days: totalDays,
            pr_to_date: toDate
        });
    };

    const handleFromDateChange = (val: string) => {
        const isHalfDay = leaveRequest.pr_leave_duration === 'Morning Half' || leaveRequest.pr_leave_duration === 'Evening Half';
        let toDate = isHalfDay ? val : leaveRequest.pr_to_date;
        if (!isHalfDay && (!toDate || (val && toDate && val > toDate))) {
            toDate = val;
        }
        const d = isHalfDay ? 0.5 : calculateDays(val, toDate);
        setLeaveRequest({
            ...leaveRequest,
            pr_from_date: val,
            pr_to_date: toDate,
            pr_total_days: d
        });
    };

    const handleToDateChange = (val: string) => {
        const isHalfDay = leaveRequest.pr_leave_duration === 'Morning Half' || leaveRequest.pr_leave_duration === 'Evening Half';
        let duration = leaveRequest.pr_leave_duration || 'Full Day';
        let d = 0;

        if (isHalfDay && val && leaveRequest.pr_from_date && val !== leaveRequest.pr_from_date) {
            duration = 'Full Day';
            d = calculateDays(leaveRequest.pr_from_date, val);
        } else if (isHalfDay) {
            d = 0.5;
        } else {
            d = calculateDays(leaveRequest.pr_from_date, val);
        }

        setLeaveRequest({
            ...leaveRequest,
            pr_to_date: val,
            pr_leave_duration: duration,
            pr_total_days: d
        });
    };

  const isEditCasualLeave = true;

    const handleEditLeaveDurationChange = (duration: string) => {
        let totalDays = editLeaveData.pr_total_days;
        let toDate = editLeaveData.pr_to_date;

        if (duration === 'Morning Half' || duration === 'Evening Half') {
            totalDays = 0.5;
            if (editLeaveData.pr_from_date) {
                toDate = editLeaveData.pr_from_date;
            }
        } else {
            totalDays = calculateDays(editLeaveData.pr_from_date, editLeaveData.pr_to_date);
        }

        setEditLeaveData({
            ...editLeaveData,
            pr_leave_duration: duration,
            pr_total_days: totalDays,
            pr_to_date: toDate
        });
    };

    const handleEditFromDateChange = (val: string) => {
        const isHalfDay = editLeaveData.pr_leave_duration === 'Morning Half' || editLeaveData.pr_leave_duration === 'Evening Half';
        let toDate = isHalfDay ? val : editLeaveData.pr_to_date;
        if (!isHalfDay && (!toDate || (val && toDate && val > toDate))) {
            toDate = val;
        }
        const d = isHalfDay ? 0.5 : calculateDays(val, toDate);
        setEditLeaveData({
            ...editLeaveData,
            pr_from_date: val,
            pr_to_date: toDate,
            pr_total_days: d
        });
    };

    const handleEditToDateChange = (val: string) => {
        const isHalfDay = editLeaveData.pr_leave_duration === 'Morning Half' || editLeaveData.pr_leave_duration === 'Evening Half';
        let duration = editLeaveData.pr_leave_duration || 'Full Day';
        let d = 0;

        if (isHalfDay && val && editLeaveData.pr_from_date && val !== editLeaveData.pr_from_date) {
            duration = 'Full Day';
            d = calculateDays(editLeaveData.pr_from_date, val);
        } else if (isHalfDay) {
            d = 0.5;
        } else {
            d = calculateDays(editLeaveData.pr_from_date, val);
        }

        setEditLeaveData({
            ...editLeaveData,
            pr_to_date: val,
            pr_leave_duration: duration,
            pr_total_days: d
        });
    };

    const handleApplyLeave = async () => {
        if (!selectedEmployee) return;
        if (!leaveRequest.pr_from_date || !leaveRequest.pr_to_date) {
            await showAlert('Please fill from and to dates', 'error');
            return;
        }

        if (leaveRequest.pr_from_date > leaveRequest.pr_to_date) {
            await showAlert('To Date cannot be earlier than From Date', 'error');
            return;
        }

        const isCustomLeave = showCustomLeaveInput || String(leaveRequest.pr_leave_type_id).startsWith('CUSTOM_');
        const customLeaveName = isCustomLeave ? (customLeaveText.trim() || 'Custom Leave') : '';

        const leaveYear = leaveRequest.pr_from_date.split('-')[0];
        const selectedType = updatedEntitlements.find(e =>
            String(e.pr_leave_type_id) === String(leaveRequest.pr_leave_type_id) &&
            String(e.pr_year) === leaveYear
        );

        if (!isCustomLeave && !selectedType) {
            await showAlert(`Leave entitlement not found for this type in year ${leaveYear}. Please initialize ${leaveYear} entitlements first.`, 'error');
            return;
        }

        if (!isCustomLeave && leaveRequest.pr_status === 'APPROVED' && selectedType && leaveRequest.pr_total_days > (selectedType.pr_balance || 0)) {
            await showAlert(`Insufficient leave balance. Available: ${selectedType.pr_balance}, Requested: ${leaveRequest.pr_total_days}`, 'error');
            return;
        }

        const fromDate = parseDateLocal(leaveRequest.pr_from_date);
        const toDate = parseDateLocal(leaveRequest.pr_to_date);

        // Predefined Sunday Week-off Check
        if (leaveRequest.pr_from_date === leaveRequest.pr_to_date) {
            const isSunday = new Date(leaveRequest.pr_from_date + 'T00:00:00').getDay() === 0;
            if (isSunday) {
                await showAlert(`Cannot apply leave: The selected date (${leaveRequest.pr_from_date}) is a predefined Week-off (Sunday). Leave cannot be applied on a Week-off.`, 'error');
                return;
            }
        }

        const getHalfDaySession = (dur: string | null | undefined): 'first' | 'second' | null => {
            if (!dur) return null;
            const d = String(dur).trim().toLowerCase();
            if (d.includes('morning') || d.includes('first') || d.includes('1st')) return 'first';
            if (d.includes('evening') || d.includes('afternoon') || d.includes('second') || d.includes('2nd')) return 'second';
            return null;
        };

        const isOverlapping = leaveHistory.some((historyItem: any) => {
            if (historyItem.pr_status === 'REJECTED') return false;
            
            const historyFrom = parseDateLocal(historyItem.pr_from_date);
            const historyTo = parseDateLocal(historyItem.pr_to_date);

            const datesOverlap = (fromDate <= historyTo && toDate >= historyFrom);
            if (!datesOverlap) return false;

            // Check if both are single-day half-day leaves on the exact same date
            const isSingleDay = leaveRequest.pr_from_date === leaveRequest.pr_to_date;
            const rawHistFrom = historyItem.pr_from_date instanceof Date ? historyItem.pr_from_date.toISOString().split('T')[0] : String(historyItem.pr_from_date).split('T')[0];
            const rawHistTo = historyItem.pr_to_date instanceof Date ? historyItem.pr_to_date.toISOString().split('T')[0] : String(historyItem.pr_to_date).split('T')[0];
            const isHistorySingleDay = rawHistFrom === rawHistTo;

            if (isSingleDay && isHistorySingleDay && rawHistFrom === leaveRequest.pr_from_date) {
                const newSession = getHalfDaySession(leaveRequest.pr_leave_duration);
                const existSession = getHalfDaySession(historyItem.pr_leave_duration);
                if (newSession && existSession && newSession !== existSession) {
                    // One is Morning Half and one is Evening/Second Half on the exact same date - no conflict!
                    return false;
                }
            }

            return true;
        });

        if (isOverlapping) {
            await showAlert('A leave request already exists for these dates.', 'error');
            return;
        }

        try {
            setLoading(true);
            const effectiveTypeId = isCustomLeave
                ? (updatedEntitlements[0]?.pr_leave_type_id || leaveTypes[0]?.pr_leave_type_id || 1)
                : Number(leaveRequest.pr_leave_type_id || 1);
            const customReasonPrefix = isCustomLeave ? `[Custom: ${customLeaveName}] ` : '';
            const finalStatus = isApprovalRequired ? (leaveRequest.pr_status || 'PENDING') : 'APPROVED';

            const response = await authenticatedFetch('/api/leave-request', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ...leaveRequest,
                    pr_status: finalStatus,
                    pr_leave_type_id: effectiveTypeId,
                    pr_reason: `${customReasonPrefix}${getEmployeeDisplayName(selectedEmployee)} leave request`,
                    pr_employee_id: selectedEmployee.id,
                    pr_company_id: selectedEmployee.pr_company_id,
                    pr_created_by: 'ADMIN',
                }),
            });

            if (!response.ok) {
                let errorMsg = `Server returned ${response.status}`;
                try {
                    const errorData = await response.json();
                    if (errorData && errorData.message) {
                        errorMsg = errorData.message;
                    }
                } catch(e) {
                    // Ignore JSON parse error
                }
                await showAlert(errorMsg, 'error');
                return;
            }

            const result = await response.json();
            if (result.success) {
                await showAlert('Leave applied successfully!', 'success');
                setIsApplyingLeave(false);
                setShowCustomLeaveInput(false);
                setCustomLeaveText('');
                setLeaveRequest({
                    pr_leave_type_id: '',
                    pr_from_date: '',
                    pr_to_date: '',
                    pr_total_days: 0,
                    pr_status: 'PENDING',
                    pr_leave_duration: 'Full Day',
                });
                handleSelectEmployee(selectedEmployee);
            } else {
                await showAlert(result.message, 'error');
            }
        } catch (error: any) {
            console.error('Failed to apply leave:', error);
            await showAlert(error.message, 'error');
        } finally {
            setLoading(false);
        }
    };

    const formatDateToYYYYMMDD = (dateInput: any) => {
        if (!dateInput) return '';
        if (typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateInput)) {
            return dateInput;
        }
        const date = new Date(dateInput);
        if (isNaN(date.getTime())) return '';
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    };

    const formatDateForDisplay = (dateInput: any) => {
        if (!dateInput) return '';
        if (typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateInput)) {
            const [year, month, day] = dateInput.split('-').map(Number);
            return new Date(year, month - 1, day).toLocaleDateString();
        }
        const date = new Date(dateInput);
        if (isNaN(date.getTime())) return '';
        return date.toLocaleDateString();
    };

    const parseDateLocal = (dateInput: any) => {
        const yyyymmdd = formatDateToYYYYMMDD(dateInput);
        if (!yyyymmdd) return new Date(0);
        const [year, month, day] = yyyymmdd.split('-').map(Number);
        return new Date(year, month - 1, day);
    };

    const calculateDays = (from: string, to: string) => {
        if (!from || !to) return 0;
        const start = parseDateLocal(from);
        const end = parseDateLocal(to);
        if (end < start) return 0;
        const diffTime = Math.abs(end.getTime() - start.getTime());
        const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24)) + 1;
        return diffDays > 0 ? diffDays : 0;
    };

    const handleUpdateLeaveEntitlement = (index: number, field: string, value: any) => {
        const newEntitlements = [...updatedEntitlements];
        newEntitlements[index] = { ...newEntitlements[index] };

        if (field === 'pr_used') {
            const usedDays = parseFloat(value) || 0;
            const totalAllocated = parseFloat(newEntitlements[index].pr_total_allocated) || 0;
            newEntitlements[index].pr_used = usedDays;
            newEntitlements[index].pr_balance = totalAllocated - usedDays;
        } else {
            newEntitlements[index][field] = value;
        }
        setUpdatedEntitlements(newEntitlements);
    };

    const handleSyncFromHistory = (index: number) => {
        const entitlement = updatedEntitlements[index];
        const matchingHistory = leaveHistory.filter(h => {
            const leaveYear = formatDateToYYYYMMDD(h.pr_from_date).split('-')[0];
            return h.pr_leave_type_id === entitlement.pr_leave_type_id &&
                leaveYear === entitlement.pr_year.toString() &&
                h.pr_status === 'APPROVED';
        });
        const totalUsed = matchingHistory.reduce((sum, h) => sum + parseFloat(h.pr_total_days), 0);

        handleUpdateLeaveEntitlement(index, 'pr_used', totalUsed);
        showAlert(`Synced! Calculated ${totalUsed} days from approved history for ${entitlement.pr_year}. Click 'Save' to confirm.`, 'info');
    };

    const handleDeleteLeave = async (leaveId: string, leaveName: string) => {
        if (!(await showConfirm(`Are you sure you want to delete the ${leaveName} request? The balance will be reverted automatically.`))) return;
        try {
            setLoading(true);
            const response = await authenticatedFetch(`/api/leave-request?id=${leaveId}`, {
                method: 'DELETE',
            });
            const result = await response.json();
            if (result.success) {
                await showAlert('Leave deleted and balance reverted automatically.', 'success');
                handleSelectEmployee(selectedEmployee); // Refresh
            } else {
                await showAlert('Error: ' + result.message, 'error');
            }
        } catch (error: any) {
            console.error('Delete error', error);
            await showAlert('Failed to delete leave', 'error');
        } finally {
            setLoading(false);
        }
    };

    const handleEditLeave = (leave: any) => {
        setEditingLeave(leave);
        setEditLeaveData({
            pr_leave_request_id: leave.pr_leave_request_id,
            pr_leave_type_id: leave.pr_leave_type_id,
            pr_from_date: formatDateToYYYYMMDD(leave.pr_from_date),
            pr_to_date: formatDateToYYYYMMDD(leave.pr_to_date),
            pr_total_days: Number(leave.pr_total_days),
            pr_status: leave.pr_status,
            pr_leave_duration: leave.pr_leave_duration || 'Full Day',
        });
    };

    const handleSaveEditLeave = async () => {
        if (!editLeaveData.pr_from_date || !editLeaveData.pr_to_date) {
            await showAlert('Please fill from and to dates', 'error');
            return;
        }
        if (editLeaveData.pr_from_date > editLeaveData.pr_to_date) {
            await showAlert('To Date cannot be earlier than From Date', 'error');
            return;
        }
        try {
            setLoading(true);
            const response = await authenticatedFetch('/api/leave-request', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(editLeaveData),
            });
            const result = await response.json();
            if (result.success) {
                await showAlert('Leave updated successfully!', 'success');
                setEditingLeave(null);
                handleSelectEmployee(selectedEmployee); // Refresh
            } else {
                await showAlert('Error: ' + result.message, 'error');
            }
        } catch (error: any) {
            console.error('Update error', error);
            await showAlert('Failed to update leave', 'error');
        } finally {
            setLoading(false);
        }
    };

    const handleInitializeNewYear = async () => {
        if (!selectedEmployee || leaveEntitlements.length === 0) return;
        const currentYear = new Date().getFullYear();
        const nextYear = currentYear; // Initialize current year if missing
        const alreadyExists = leaveEntitlements.some(e => Number(e.pr_year) === nextYear);
        if (alreadyExists) {
            await showAlert(`Year ${nextYear} entitlements are already initialized.`, 'info');
            return;
        }

        if (!(await showConfirm(`Initialize ${nextYear} entitlements for ${getEmployeeDisplayName(selectedEmployee)} based on 2025 limits?`))) return;

        try {
            setLoading(true);
            const response = await authenticatedFetch('/api/leave-entitlements/initialize', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pr_employee_id: selectedEmployee.id,
                    pr_year: nextYear
                })
            });
            if (!response.ok) {
                const text = await response.text();
                console.error(`Initialize entitlements failed with status ${response.status}:`, text.substring(0, 100));
                throw new Error(`Server returned ${response.status}`);
            }
            const result = await response.json();
            if (result.success) {
                await showAlert(result.message, 'success');
                handleSelectEmployee(selectedEmployee);
            } else {
                await showAlert('Error: ' + result.message, 'error');
            }
        } catch (error: any) {
            console.error('Failed to initialize entitlements:', error);
            await showAlert('Error: ' + error.message, 'error');
        } finally {
            setLoading(false);
        }
    };

    const handleSaveChanges = async () => {
        if (!selectedEmployee) return;
        try {
            setIsSaving(true);
            for (const entitlement of updatedEntitlements) {
                const response = await authenticatedFetch('/api/leave-entitlements', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        pr_entitlement_id: entitlement.pr_entitlement_id,
                        pr_used: entitlement.pr_used,
                        pr_balance: entitlement.pr_balance,
                    }),
                });
                if (!response.ok) {
                    const text = await response.text();
                    console.error(`Update entitlement failed for ID ${entitlement.pr_entitlement_id} with status ${response.status}:`, text.substring(0, 100));
                    throw new Error(`Server returned ${response.status}`);
                }
                const result = await response.json();
                if (!result.success) throw new Error(result.message || 'Failed to update leave entitlement');
            }
            await showAlert('Leave entitlements updated successfully!', 'success');
            handleSelectEmployee(selectedEmployee);
        } catch (error: any) {
            console.error('Failed to save changes:', error);
            await showAlert('Error: ' + error.message, 'error');
        } finally {
            setIsSaving(false);
        }
    };

    const filteredEmployees = useMemo(() => {
        return employees.filter((emp) => {
            const matchesDepartment = !selectedDepartmentId || String(emp.pr_department_id) === selectedDepartmentId;
            if (!matchesDepartment) return false;

            if (!searchTerm) return true;
            return matchesEmployeeFilter(emp, searchTerm);
        });
    }, [employees, searchTerm, selectedDepartmentId]);

    const memoizedCompanyName = useMemo(() => {
        if (companies.length === 0) return 'Loading...';
        return companies.find(c => String(c.pr_company_id) === String(selectedCompanyId))?.pr_company_name || companies[0].pr_company_name;
    }, [companies, selectedCompanyId]);

    const uniqueLeaveTypes = useMemo(() => {
        const seen = new Set();
        return updatedEntitlements.filter(ent => {
            if (seen.has(ent.pr_leave_type_id)) return false;
            seen.add(ent.pr_leave_type_id);

            // Filter out any paid leave whose balance has exceeded the limit (balance <= 0)
            const isPaid = ent.pr_is_paid === 1 || ent.pr_is_paid === '1' || ent.pr_is_paid === true;
            const balance = Number(ent.pr_balance !== undefined && ent.pr_balance !== null ? ent.pr_balance : (Number(ent.pr_total_allocated || 0) - Number(ent.pr_used || 0)));
            if (isPaid && balance <= 0) {
                return false; // Exceeded paid leave: do NOT show in dropdown!
            }
            return true;
        });
    }, [updatedEntitlements]);



    const selectedLeaveTypeObj = useMemo(() => {
        if (!leaveRequest.pr_leave_type_id) return null;
        return (
            updatedEntitlements.find(e => String(e.pr_leave_type_id) === String(leaveRequest.pr_leave_type_id)) ||
            leaveTypes.find(lt => String(lt.pr_leave_type_id) === String(leaveRequest.pr_leave_type_id)) ||
            null
        );
    }, [leaveRequest.pr_leave_type_id, updatedEntitlements, leaveTypes]);

    const isApprovalRequired = useMemo(() => {
        if (showCustomLeaveInput || String(leaveRequest.pr_leave_type_id).startsWith('CUSTOM_')) {
            return true;
        }
        if (!selectedLeaveTypeObj) {
            return true;
        }
        return Number(selectedLeaveTypeObj.pr_requires_approval) === 1;
    }, [showCustomLeaveInput, leaveRequest.pr_leave_type_id, selectedLeaveTypeObj]);

  const isCasualLeaveSelected = true;

    const processedHistory = useMemo(() => {
        return leaveHistory.map(l => {
            let statusClass = 'bg-yellow-100 text-yellow-800';
            if (l.pr_status === 'APPROVED') statusClass = 'bg-green-100 text-green-800';
            else if (l.pr_status === 'REJECTED') statusClass = 'bg-red-100 text-red-800';
            return { ...l, statusClass };
        });
    }, [leaveHistory]);

    if (!hasPermission('LEAVE_ENTITLEMENT', 'view')) {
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
                        <p className="text-gray-600">You don't have permission to view Leave Entitlements.</p>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-gradient-to-br from-gray-50 to-slate-100 p-4 md:p-6 lg:p-8">
            {/* Edit Modal */}
            {editingLeave && (
                <div
                    className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-backdrop-fade-in"
                    style={{ backgroundColor: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(2px)' }}
                >
                    <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg overflow-hidden animate-modal-fade-in border border-gray-100">
                        <div className="bg-gradient-to-r from-blue-50 to-indigo-50 px-6 py-5 border-b border-gray-200 flex justify-between items-center">
                            <h3 className="text-xl font-bold text-gray-800">Edit Leave Request</h3>
                            <button onClick={() => setEditingLeave(null)} className="text-gray-400 hover:text-gray-600 transition-colors p-1 rounded-lg hover:bg-gray-200/50">
                                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                </svg>
                            </button>
                        </div>
                        <div className="p-6 space-y-5 bg-white">
                            <div>
                                <label className="block text-sm font-semibold text-gray-700 mb-1.5">Status</label>
                                <select
                                    value={editLeaveData.pr_status}
                                    onChange={(e) => setEditLeaveData({ ...editLeaveData, pr_status: e.target.value })}
                                    className="w-full px-4 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm font-medium focus:ring-2 focus:ring-blue-500 outline-none transition-all hover:border-blue-400"
                                >
                                    <option value="PENDING">Pending</option>
                                    <option value="APPROVED">Approved</option>
                                    <option value="REJECTED">Rejected</option>
                                </select>
                            </div>
                            {isEditCasualLeave && (
                                <div className="border-t border-gray-100 pt-5">
                                    <label className="block text-sm font-semibold text-gray-700 mb-1.5">Leave Duration</label>
                                    <select
                                        value={editLeaveData.pr_leave_duration || 'Full Day'}
                                        onChange={(e) => handleEditLeaveDurationChange(e.target.value)}
                                        className="w-full px-4 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm font-medium focus:ring-2 focus:ring-blue-500 outline-none transition-all hover:border-blue-400"
                                    >
                                        <option value="Full Day">Full Day</option>
                                        <option value="Morning Half">Morning Half</option>
                                        <option value="Evening Half">Evening Half</option>
                                    </select>
                                </div>
                            )}
                            <div className="grid grid-cols-2 gap-4 border-t border-gray-100 pt-5">
                                <div>
                                    <label className="block text-sm font-semibold text-gray-700 mb-1.5">From Date</label>
                                    <input
                                        type="date"
                                        min="1900-01-01"
                                        max="9999-12-31"
                                        value={editLeaveData.pr_from_date}
                                        onChange={(e) => handleEditFromDateChange(e.target.value)}
                                        className="w-full px-4 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm font-medium focus:ring-2 focus:ring-blue-500 outline-none transition-all hover:border-blue-400"
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-semibold text-gray-700 mb-1.5">To Date</label>
                                    <input
                                        type="date"
                                        value={editLeaveData.pr_to_date}
                                        min={editLeaveData.pr_from_date || "1900-01-01"}
                                        max="9999-12-31"
                                        onChange={(e) => handleEditToDateChange(e.target.value)}
                                        onBlur={(e) => {
                                            const val = e.target.value;
                                            if (val && /^\d{4}-\d{2}-\d{2}$/.test(val)) {
                                                if (editLeaveData.pr_from_date && val < editLeaveData.pr_from_date) {
                                                    showAlert('To Date cannot be earlier than From Date.', 'error');
                                                    handleEditToDateChange(editLeaveData.pr_from_date);
                                                }
                                            }
                                        }}
                                        className="w-full px-4 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-sm font-medium focus:ring-2 focus:ring-blue-500 outline-none transition-all hover:border-blue-400"
                                    />
                                </div>
                            </div>
                            <div className="bg-blue-50 p-4 rounded-xl border border-blue-100 flex items-center justify-between">
                                <label className="text-sm font-semibold text-blue-900">Computed Duration</label>
                                <div className="text-xl font-bold text-blue-700">
                                    {editLeaveData.pr_total_days} <span className="text-sm font-medium opacity-75">days</span>
                                </div>
                            </div>
                            <div className="flex justify-end gap-3 mt-6 pt-6 border-t border-gray-100">
                                <button onClick={() => setEditingLeave(null)} className="px-5 py-2.5 font-medium text-gray-700 bg-white border border-gray-300 rounded-xl hover:bg-gray-50 transition-colors shadow-sm">
                                    Cancel
                                </button>
                                <button onClick={handleSaveEditLeave} disabled={loading} className="px-5 py-2.5 font-medium text-white bg-gradient-to-r from-blue-600 to-indigo-600 rounded-xl hover:from-blue-700 hover:to-indigo-700 transition-all shadow-md hover:shadow-lg disabled:opacity-50 disabled:cursor-not-allowed">
                                    {loading ? 'Saving...' : 'Save Changes'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            <div className="w-full">
                <div className="bg-white rounded-2xl shadow-lg overflow-hidden">
                    {/* Header */}
                    <div className="bg-white px-6 py-8 md:py-10 border-b">
                        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                            <div>
                                <h1 className="text-2xl md:text-3xl font-bold text-black mb-2">
                                    Leave Entitlements Management
                                </h1>
                                <p className="text-gray-700 text-sm md:text-base">
                                    Manage and update employee leave balances efficiently
                                </p>
                            </div>

                            {selectedEmployee && (
                                <div className="bg-gray-100 rounded-xl p-4 border border-gray-300">
                                    <div className="flex items-center gap-3">
                                        <div className="w-10 h-10 bg-gray-300 rounded-full flex items-center justify-center">
                                            <span className="text-black font-bold text-sm">
                                                {selectedEmployee.pr_first_name?.[0]}
                                                {selectedEmployee.pr_last_name?.[0]}
                                            </span>
                                        </div>
                                        <div>
                                            <h3 className="text-black font-semibold">
                                                {getEmployeeDisplayName(selectedEmployee)}
                                            </h3>
                                            <p className="text-gray-600 text-xs">
                                                {selectedEmployee.pr_employee_id}
                                            </p>
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>


                    <div className="grid grid-cols-1 lg:grid-cols-4 gap-6 p-6">
                        {/* Left Panel - Employee Search */}
                        <div className="lg:col-span-1">
                            <div className="bg-gray-50 rounded-xl border border-gray-200 p-5 sticky top-6">
                                <div className="mb-6">
                                    <h2 className="text-lg font-semibold text-gray-800 mb-3">Company</h2>
                                    <div className="w-full px-4 py-3 bg-white border border-gray-200 rounded-lg text-sm mb-4 font-semibold text-gray-700">
                                        {memoizedCompanyName}
                                    </div>

                                    <h2 className="text-lg font-semibold text-gray-800 mb-3">Department</h2>
                                    <select
                                        value={selectedDepartmentId}
                                        onChange={(e) => setSelectedDepartmentId(e.target.value)}
                                        className="w-full px-4 py-3 bg-white border border-gray-200 rounded-lg text-sm mb-4 font-medium text-gray-700 outline-none focus:ring-2 focus:ring-blue-500"
                                    >
                                        <option value="">All Departments</option>
                                        {departments.map((dept) => (
                                            <option key={dept.pr_department_id} value={dept.pr_department_id}>
                                                {dept.pr_department_name}
                                            </option>
                                        ))}
                                    </select>

                                    <h2 className="text-lg font-semibold text-gray-800 mb-3">Select Employee</h2>
                                    <div className="relative">
                                        <input
                                            type="text"
                                            placeholder="Search by ID or name..."
                                            value={searchTerm}
                                            onChange={(e) => setSearchTerm(e.target.value)}
                                            className="w-full px-4 py-3 bg-white border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-all text-sm"
                                        />
                                        <div className="absolute right-3 top-3">
                                            <svg className="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                                            </svg>
                                        </div>
                                    </div>
                                </div>

                                <div className="space-y-2 max-h-[500px] overflow-y-auto pr-2">
                                    {!selectedCompanyId ? (
                                        <div className="text-center py-8 text-gray-500 text-sm">
                                            Please select a company to view employees
                                        </div>
                                    ) : filteredEmployees.length === 0 ? (
                                        <div className="text-center py-8 text-gray-500 text-sm">
                                            No employees found for this company
                                        </div>
                                    ) : (
                                        filteredEmployees.map((emp) => (
                                            <button
                                                key={emp.id}
                                                onClick={() => handleSelectEmployee(emp)}
                                                className={`w-full p-4 rounded-xl text-left transition-all duration-200 ${selectedEmployee?.id === emp.id
                                                    ? 'bg-gradient-to-r from-blue-50 to-indigo-50 border-2 border-blue-200 shadow-sm'
                                                    : 'bg-white border border-gray-200 hover:border-blue-200 hover:bg-blue-50/50'
                                                    }`}
                                            >
                                                <div className="flex items-center gap-3">
                                                    <div className={`w-8 h-8 rounded-full flex items-center justify-center ${selectedEmployee?.id === emp.id
                                                        ? 'bg-blue-100 text-blue-600'
                                                        : 'bg-gray-100 text-gray-600'
                                                        }`}>
                                                        <span className="font-bold text-sm">
                                                            {emp.pr_first_name?.[0]}{emp.pr_last_name?.[0]}
                                                        </span>
                                                    </div>
                                                    <div className="flex-1 min-w-0">
                                                        <p className="font-semibold text-gray-800 text-sm truncate">{getEmployeeDisplayName(emp)}</p>
                                                        <p className="text-xs text-gray-500 truncate">{emp.pr_employee_id}</p>
                                                    </div>
                                                </div>
                                            </button>
                                        ))
                                    )}
                                </div>
                            </div>
                        </div>

                        {/* Right Panel - Content */}
                        <div className="lg:col-span-3">
                            {selectedEmployee ? (
                                <div className="space-y-6">
                                    {/* Quick Apply Leave Card */}
                                    <div className="bg-gradient-to-r from-slate-50 to-blue-50 rounded-2xl border border-blue-100 p-5 md:p-6 shadow-sm">
                                        <div className="flex items-center justify-between mb-5">
                                            <div>
                                                <h3 className="text-lg font-bold text-gray-800">
                                                    Quick Leave Application
                                                </h3>
                                                <p className="text-gray-600 text-sm">
                                                    Apply leave for selected employee
                                                </p>
                                            </div>
                                            <div className="p-2 bg-white rounded-lg border border-blue-100">
                                                <svg className="w-6 h-6 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                                                        d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
                                                </svg>
                                            </div>
                                        </div>

                                        {/* 🔹 Responsive grid (4 or 5 columns based on approval requirement) */}
                                        <div className={`grid grid-cols-1 md:grid-cols-2 ${isApprovalRequired ? 'lg:grid-cols-5' : 'lg:grid-cols-4'} gap-4`}>

                                            {/* 1️⃣ Leave Type */}
                                            <div>
                                                <label className="block text-xs font-semibold text-gray-700 mb-2">
                                                    Leave Type
                                                </label>

                                                <select
                                                    value={leaveRequest.pr_leave_type_id}
                                                    onChange={(e) => {
                                                        const val = e.target.value;
                                                        const foundType = updatedEntitlements.find(ent => String(ent.pr_leave_type_id) === String(val)) ||
                                                                          leaveTypes.find(lt => String(lt.pr_leave_type_id) === String(val));
                                                        const reqApproval = foundType ? Number(foundType.pr_requires_approval) === 1 : true;
                                                        setLeaveRequest({
                                                            ...leaveRequest,
                                                            pr_leave_type_id: val,
                                                            pr_status: reqApproval ? (leaveRequest.pr_status || 'PENDING') : 'APPROVED',
                                                            pr_leave_duration: leaveRequest.pr_leave_duration || 'Full Day',
                                                            pr_total_days: (leaveRequest.pr_leave_duration === 'Morning Half' || leaveRequest.pr_leave_duration === 'Evening Half') ? 0.5 : calculateDays(leaveRequest.pr_from_date, leaveRequest.pr_to_date)
                                                        });
                                                    }}
                                                    className="w-full px-4 py-3 bg-white border border-gray-300 rounded-xl text-sm font-medium focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                                                >
                                                    <option value="">Select Type</option>
                                                    {uniqueLeaveTypes.map((ent) => (
                                                        <option key={ent.pr_leave_type_id} value={ent.pr_leave_type_id}>
                                                            {ent.pr_leave_name}
                                                        </option>
                                                    ))}
                                                </select>

                                                {isCasualLeaveSelected && (
                                                    <div className="mt-3 animate-fade-in">
                                                        <label className="block text-[10px] uppercase font-bold text-gray-500 mb-1.5">
                                                            Leave Duration
                                                        </label>
                                                        <select
                                                            value={leaveRequest.pr_leave_duration || 'Full Day'}
                                                            onChange={(e) => handleLeaveDurationChange(e.target.value)}
                                                            className="w-full px-4 py-3 bg-white border border-gray-300 rounded-xl text-sm font-medium focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none shadow-sm"
                                                        >
                                                            <option value="Full Day">Full Day</option>
                                                            <option value="Morning Half">Morning Half</option>
                                                            <option value="Evening Half">Evening Half</option>
                                                        </select>
                                                    </div>
                                                )}
                                            </div>

                                            {/* 2️⃣ From Date */}
                                            <div>
                                                <label className="block text-xs font-semibold text-gray-700 mb-2 whitespace-nowrap">
                                                    From Date
                                                </label>
                                                <input
                                                    type="date"
                                                    min="1900-01-01"
                                                    max="9999-12-31"
                                                    value={leaveRequest.pr_from_date}
                                                    onChange={(e) => handleFromDateChange(e.target.value)}
                                                    className="w-full px-4 py-3 bg-white border border-gray-300 rounded-xl text-sm font-medium focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                                                />
                                            </div>

                                            {/* 3️⃣ To Date */}
                                            <div>
                                                <label className="block text-xs font-semibold text-gray-700 mb-2 whitespace-nowrap">
                                                    To Date
                                                </label>
                                                <input
                                                    type="date"
                                                    value={leaveRequest.pr_to_date}
                                                    min={leaveRequest.pr_from_date || "1900-01-01"}
                                                    max="9999-12-31"
                                                    onChange={(e) => handleToDateChange(e.target.value)}
                                                    onBlur={(e) => {
                                                        const val = e.target.value;
                                                        if (val && /^\d{4}-\d{2}-\d{2}$/.test(val)) {
                                                            if (leaveRequest.pr_from_date && val < leaveRequest.pr_from_date) {
                                                                showAlert('To Date cannot be earlier than From Date', 'error');
                                                            }
                                                        }
                                                    }}
                                                    className="w-full px-4 py-3 bg-white border border-gray-300 rounded-xl text-sm font-medium focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                                                />
                                            </div>

                                            {/* 4️⃣ Status (Only shown if Leave Type requires approval) */}
                                            {isApprovalRequired && (
                                                <div>
                                                    <label className="block text-xs font-semibold text-gray-700 mb-2 whitespace-nowrap">
                                                        Status
                                                    </label>
                                                    <select
                                                        value={leaveRequest.pr_status}
                                                        onChange={(e) =>
                                                            setLeaveRequest({ ...leaveRequest, pr_status: e.target.value })
                                                        }
                                                        className="w-full px-4 py-3 bg-white border border-gray-300 rounded-xl text-sm font-medium focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                                                    >
                                                        <option value="PENDING">Pending</option>
                                                        <option value="APPROVED">Approved</option>
                                                        <option value="REJECTED">Rejected</option>
                                                    </select>
                                                </div>
                                            )}

                                            {/* 5️⃣ Apply Button */}
                                            <div className="flex flex-col justify-end">
                                                {hasPermission('LEAVE_ENTITLEMENT', 'create') ? (
                                                    <button
                                                        onClick={handleApplyLeave}
                                                        disabled={
                                                            loading ||
                                                            !leaveRequest.pr_leave_type_id ||
                                                            !leaveRequest.pr_from_date ||
                                                            !leaveRequest.pr_to_date
                                                        }
                                                        className="w-full px-6 py-3 bg-gradient-to-r from-blue-600 to-indigo-600 text-white rounded-xl font-semibold text-sm hover:from-blue-700 hover:to-indigo-700 transition-all disabled:opacity-50 disabled:cursor-not-allowed shadow-md hover:shadow-lg"
                                                    >
                                                        {loading ? 'Processing...' : 'Apply'}
                                                    </button>
                                                ) : (
                                                    <div className="text-center p-2 text-red-500 font-bold text-[10px] bg-red-50 rounded-lg">
                                                        NO PERMISSION
                                                    </div>
                                                )}
                                            </div>
                                        </div>

                                        {/* 🔹 Footer */}
                                        <div className="mt-4 flex items-center gap-2">
                                            <div className="px-3 py-1.5 bg-blue-100 text-blue-700 rounded-lg">
                                                <span className="text-lg font-bold">
                                                    {leaveRequest.pr_total_days}
                                                </span>
                                                <span className="text-xs font-semibold ml-1">days</span>
                                            </div>
                                            <span className="text-sm text-gray-600">Total duration</span>
                                        </div>
                                    </div>


                                    {/* Tabs */}
                                    <div className="border-b border-gray-200">
                                        <nav className="flex space-x-8">
                                            <button
                                                onClick={() => setActiveTab('entitlements')}
                                                className={`py-3 px-1 font-medium text-sm border-b-2 transition-all ${activeTab === 'entitlements'
                                                    ? 'border-blue-600 text-blue-600'
                                                    : 'border-transparent text-gray-500 hover:text-gray-700'
                                                    }`}
                                            >
                                                Leave Entitlements
                                            </button>
                                            <button
                                                onClick={() => setActiveTab('history')}
                                                className={`py-3 px-1 font-medium text-sm border-b-2 transition-all ${activeTab === 'history'
                                                    ? 'border-blue-600 text-blue-600'
                                                    : 'border-transparent text-gray-500 hover:text-gray-700'
                                                    }`}
                                            >
                                                Leave History
                                            </button>
                                        </nav>
                                    </div>

                                    {/* Content based on active tab */}
                                    {activeTab === 'entitlements' ? (
                                        <div className="space-y-6">
                                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                                                <div>
                                                    <h3 className="text-lg font-bold text-gray-800">Current Entitlements</h3>
                                                    <p className="text-gray-600 text-sm">Manage leave balances for {getEmployeeDisplayName(selectedEmployee)}</p>
                                                </div>
                                                {!updatedEntitlements.some(e => Number(e.pr_year) === new Date().getFullYear()) && (
                                                    <button
                                                        onClick={handleInitializeNewYear}
                                                        className="px-4 py-2.5 bg-gradient-to-r from-emerald-50 to-green-50 text-emerald-700 rounded-lg text-sm font-semibold border border-emerald-200 hover:bg-emerald-100 transition-all flex items-center gap-2 whitespace-nowrap"
                                                    >
                                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
                                                        </svg>
                                                        Initialize {new Date().getFullYear()}
                                                    </button>
                                                )}
                                            </div>

                                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                                {updatedEntitlements.map((ent, idx) => (
                                                    <div key={ent.pr_entitlement_id} className="bg-white border border-gray-200 rounded-xl p-5 hover:border-blue-200 transition-all">
                                                        <div className="flex justify-between items-start mb-4">
                                                            <div>
                                                                <div className="flex items-center gap-2 mb-1">
                                                                    <h4 className="font-bold text-gray-800">{ent.pr_leave_name}</h4>
                                                                    <span className="px-2 py-0.5 bg-gray-100 text-gray-600 text-xs font-semibold rounded">
                                                                        {ent.pr_year}
                                                                    </span>
                                                                </div>
                                                                <p className="text-xs text-gray-500">{ent.pr_leave_code}</p>
                                                            </div>
                                                            <button
                                                                onClick={() => handleSyncFromHistory(idx)}
                                                                className="text-xs font-semibold text-blue-600 hover:text-blue-800 bg-blue-50 hover:bg-blue-100 px-3 py-1.5 rounded-lg border border-blue-100 transition-colors flex items-center gap-1"
                                                                title="Sync from history"
                                                            >
                                                                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                                                                </svg>
                                                                Sync
                                                            </button>
                                                        </div>

                                                        <div className="grid grid-cols-3 gap-3 mb-4">
                                                            <div className="bg-blue-50 rounded-lg p-3">
                                                                <p className="text-xs text-gray-600 font-medium mb-1">Allocated</p>
                                                                <p className="text-xl font-bold text-blue-700">{ent.pr_total_allocated}</p>
                                                            </div>
                                                            <div className="bg-amber-50 rounded-lg p-3">
                                                                <p className="text-xs text-gray-600 font-medium mb-1">Used</p>
                                                                <input
                                                                    type="number"
                                                                    min="0"
                                                                    value={ent.pr_used}
                                                                    onChange={(e) => handleUpdateLeaveEntitlement(idx, 'pr_used', e.target.value)}
                                                                    className="w-full bg-transparent border-none text-xl font-bold text-amber-700 focus:outline-none"
                                                                />
                                                            </div>
                                                            <div className={`rounded-lg p-3 ${ent.pr_balance < 0 ? 'bg-red-50' : 'bg-emerald-50'}`}>
                                                                <p className="text-xs text-gray-600 font-medium mb-1">Balance</p>
                                                                <p className={`text-xl font-bold ${ent.pr_balance < 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                                                                    {ent.pr_balance}
                                                                </p>
                                                            </div>
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>

                                            {updatedEntitlements.length > 0 && (
                                                <div className="bg-gray-50 rounded-xl border border-gray-200 p-5">
                                                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                                                        <div>
                                                            <p className="font-medium text-gray-700">Manual adjustments made</p>
                                                            <p className="text-sm text-gray-500">Click save to update the database</p>
                                                        </div>
                                                        <div className="flex gap-3">
                                                            <button
                                                                onClick={() => handleSelectEmployee(selectedEmployee)}
                                                                className="px-5 py-2.5 border border-gray-300 text-gray-700 rounded-lg font-medium hover:bg-gray-50 transition-colors"
                                                            >
                                                                Cancel
                                                            </button>
                                                            {hasPermission('LEAVE_ENTITLEMENT', 'edit') ? (
                                                                <button
                                                                    onClick={handleSaveChanges}
                                                                    disabled={isSaving}
                                                                    className="px-5 py-2.5 bg-gradient-to-r from-blue-600 to-indigo-600 text-white rounded-lg font-medium hover:from-blue-700 hover:to-indigo-700 transition-all disabled:opacity-50 flex items-center gap-2"
                                                                >
                                                                    {isSaving ? (
                                                                        <>
                                                                            <svg className="animate-spin h-4 w-4 text-white" fill="none" viewBox="0 0 24 24">
                                                                                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                                                                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                                                                            </svg>
                                                                            Saving...
                                                                        </>
                                                                    ) : 'Save Changes'}
                                                                </button>
                                                            ) : (
                                                                <div className="px-5 py-2.5 bg-red-50 text-red-600 border border-red-100 font-bold text-sm rounded-lg flex items-center">
                                                                    READ ONLY
                                                                </div>
                                                            )}
                                                        </div>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    ) : (
                                        <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
                                            <div className="p-5 border-b border-gray-200">
                                                <h3 className="font-bold text-gray-800">Leave History</h3>
                                                <p className="text-sm text-gray-600">Recent leave applications</p>
                                            </div>
                                            <div className="overflow-x-auto">
                                                <table className="w-full">
                                                    <thead className="bg-gray-50">
                                                        <tr>
                                                            <th className="px-5 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider border-r border-gray-200">Leave Type</th>
                                                            <th className="px-5 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider border-r border-gray-200">Date Range</th>
                                                            <th className="px-5 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider border-r border-gray-200">Days</th>
                                                            <th className="px-5 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider border-r border-gray-200">Status</th>
                                                            <th className="px-5 py-3 text-center text-xs font-semibold text-gray-700 uppercase tracking-wider">Action</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody className="divide-y divide-gray-200">
                                                        {processedHistory.map((l, index) => (
                                                            <tr key={`${l.pr_leave_request_id}-${index}`} className="hover:bg-gray-50/50">
                                                                <td className="px-5 py-4 border-r border-gray-200">
                                                                    <div>
                                                                        <div className="flex items-center gap-2">
                                                                            <p className="font-medium text-gray-900">{l.pr_leave_name}</p>
                                                                            {l.pr_leave_duration && l.pr_leave_duration !== 'Full Day' && (
                                                                                <span className="px-1.5 py-0.5 bg-blue-50 text-blue-600 rounded text-[9px] font-semibold border border-blue-100">
                                                                                    {l.pr_leave_duration}
                                                                                </span>
                                                                            )}
                                                                        </div>
                                                                        <p className="text-xs text-gray-500">By {l.pr_created_by}</p>
                                                                    </div>
                                                                </td>
                                                                <td className="px-5 py-4 text-sm text-gray-700 border-r border-gray-200">
                                                                    {formatDateForDisplay(l.pr_from_date)} - {formatDateForDisplay(l.pr_to_date)}
                                                                </td>
                                                                <td className="px-5 py-4 border-r border-gray-200">
                                                                    <span className="px-3 py-1 bg-gray-100 text-gray-700 rounded-full text-sm font-medium">
                                                                        {l.pr_total_days} days
                                                                    </span>
                                                                </td>
                                                                <td className="px-5 py-4 border-r border-gray-200">
                                                                    <span className={`px-3 py-1 rounded-full text-xs font-semibold ${l.statusClass}`}>
                                                        {l.pr_status}
                                                                    </span>
                                                                </td>
                                                                <td className="px-5 py-4 text-center">
                                                                    <div className="flex items-center justify-center gap-2">
                                                                        {hasPermission('LEAVE_ENTITLEMENT', 'edit') && (
                                                                            <button
                                                                                onClick={() => handleEditLeave(l)}
                                                                                className="p-1.5 rounded-lg text-blue-600 hover:bg-blue-100 transition duration-200"
                                                                                title="Edit Leave Request"
                                                                            >
                                                                                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                                                                                </svg>
                                                                            </button>
                                                                        )}
                                                                        {hasPermission('LEAVE_ENTITLEMENT', 'delete') && (
                                                                            <button
                                                                                onClick={() => handleDeleteLeave(l.pr_leave_request_id, l.pr_leave_name)}
                                                                                className="p-1.5 rounded-lg text-red-600 hover:bg-red-100 transition duration-200"
                                                                                title="Delete Leave & Revert Balance"
                                                                            >
                                                                                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                                                                </svg>
                                                                            </button>
                                                                        )}
                                                                        {!hasPermission('LEAVE_ENTITLEMENT', 'edit') && !hasPermission('LEAVE_ENTITLEMENT', 'delete') && (
                                                                            <span className="text-gray-400 text-[10px] font-bold">READ ONLY</span>
                                                                        )}
                                                                    </div>
                                                                </td>
                                                            </tr>
                                                        ))}
                                                    </tbody>
                                                </table>
                                                {leaveHistory.length === 0 && (
                                                    <div className="py-12 text-center">
                                                        <div className="mx-auto w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mb-4">
                                                            <svg className="w-8 h-8 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
                                                            </svg>
                                                        </div>
                                                        <p className="text-gray-500">No leave records found</p>
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            ) : (
                                <div className="bg-white border-2 border-dashed border-gray-300 rounded-2xl p-12 text-center">
                                    <div className="max-w-sm mx-auto">
                                        <div className="w-20 h-20 bg-gradient-to-r from-blue-50 to-indigo-50 rounded-full flex items-center justify-center mx-auto mb-6">
                                            <svg className="w-10 h-10 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                                            </svg>
                                        </div>
                                        <h3 className="text-lg font-bold text-gray-800 mb-2">Select an Employee</h3>
                                        <p className="text-gray-600 mb-6">Choose an employee from the list to view and manage their leave entitlements</p>
                                        <div className="text-sm text-gray-500">
                                            <p className="mb-1">• View leave balances</p>
                                            <p className="mb-1">• Apply for leave</p>
                                            <p>• Review leave history</p>
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                {/* Footer Note */}

            </div>
        </div>
    );
}