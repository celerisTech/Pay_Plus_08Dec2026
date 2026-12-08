 'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { useModal } from '@/components/ModalProvider';
import { getEmployeeDisplayName } from '@/lib/utils/employeeFilter';
import {
    X,
    Clock,
    Calendar,
    Award,
    FileCheck,
    DollarSign,
    Plus,
    CheckCircle2,
    AlertCircle,
    User,
    RefreshCw,
    Edit3
} from 'lucide-react';

interface AttendanceDetailModalProps {
    isOpen: boolean;
    onClose: () => void;
    employee: {
        id: number;
        pr_employee_id: number;
        pr_first_name: string;
        pr_last_name: string;
        pr_employee_code: string;
        pr_department_name?: string;
        pr_ot_applicable?: string | null;
    } | null;
    companyId: string | number;
    date: string; // YYYY-MM-DD
    onSaveSuccess?: () => void;
}

type TabType = 'overview' | 'shift' | 'leave' | 'permission' | 'entitlement' | 'ot';

export default function AttendanceDetailModal({
    isOpen,
    onClose,
    employee,
    companyId,
    date,
    onSaveSuccess
}: AttendanceDetailModalProps) {
    const { showAlert } = useModal();
    const [activeTab, setActiveTab] = useState<TabType>('overview');
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState(false);
    const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
    const [isOtApplicable, setIsOtApplicable] = useState<boolean>(true);

    /* ── Fetched data states ── */
    const [shifts, setShifts] = useState<any[]>([]);
    const [leaveTypes, setLeaveTypes] = useState<any[]>([]);
    const [permissionCategories, setPermissionCategories] = useState<any[]>([]);

    const [currentShift, setCurrentShift] = useState<any | null>(null);
    const [leaveAllocations, setLeaveAllocations] = useState<any[]>([]);
    const [leaveEntitlements, setLeaveEntitlements] = useState<any[]>([]);
    const [permissions, setPermissions] = useState<any[]>([]);
    const [attendanceRecord, setAttendanceRecord] = useState<any | null>(null);

    /* ── Form states ── */
    // 1. Shift Assignment Form
    const [selectedShiftId, setSelectedShiftId] = useState<string>('');
    const [shiftFromDate, setShiftFromDate] = useState<string>(date || '');
    const [shiftToDate, setShiftToDate] = useState<string>('2099-12-31');

    // 2. Leave Allocation Form
    const [leaveCategory, setLeaveCategory] = useState<string>('');
    const [leaveFromDate, setLeaveFromDate] = useState<string>(date || '');
    const [leaveToDate, setLeaveToDate] = useState<string>(date || '');
    const [leaveReason, setLeaveReason] = useState<string>('Allocated from Attendance Module');
    const [leaveIsPaid, setLeaveIsPaid] = useState<boolean>(true);

    // 3. Permission Form
    const [permFromTime, setPermFromTime] = useState<string>('10:00');
    const [permToTime, setPermToTime] = useState<string>('12:00');
    const [permReason, setPermReason] = useState<string>('Personal work');
    const [permCategoryId, setPermCategoryId] = useState<string>('');

    // 4. Leave Entitlement Form
    const [entLeaveTypeId, setEntLeaveTypeId] = useState<string>('');
    const [entTotalAllocated, setEntTotalAllocated] = useState<string>('8');
    const [entUsed, setEntUsed] = useState<string>('0');
    const [entBalance, setEntBalance] = useState<string>('8');

    // 5. OT Amount Form
    const [otHours, setOtHours] = useState<string>('0');
    const [otRate, setOtRate] = useState<string>('100');
    const [otAmount, setOtAmount] = useState<string>('0');
    const [checkInTime, setCheckInTime] = useState<string>('09:00');
    const [checkOutTime, setCheckOutTime] = useState<string>('18:00');
    const [attNotes, setAttNotes] = useState<string>('');

    // Reset date defaults when date prop changes
    useEffect(() => {
        if (date) {
            setShiftFromDate(date);
            setLeaveFromDate(date);
            setLeaveToDate(date);
        }
    }, [date]);

    // Calculate OT amount when hours or rate changes (proportional calculation for 15 mins = 0.25h)
    const calculateOtAmountValue = (hrs: string, rate: string) => {
        const rawH = parseFloat(hrs) || 0;
        const r = parseFloat(rate) || 0;
        // If user entered minutes (e.g. 15, 30, 45 or > 12), convert to hours (e.g. 15 mins = 0.25h)
        const h = (rawH > 12 && rawH <= 720) ? (rawH / 60) : rawH;
        return (h * r).toFixed(2);
    };

    /* ── Main Data Loader ── */
    const loadAllDetails = useCallback(async () => {
        if (!employee || !date || !companyId) return;
        setLoading(true);
        setStatusMsg(null);

        const empDbId = employee.id || employee.pr_employee_id;

        try {
            // Master reference calls
            const [shiftRes, leaveTypeRes, permCatRes] = await Promise.all([
                authenticatedFetch(`/api/shift?active=1`),
                authenticatedFetch(`/api/leave-type?pr_company_id=${companyId}`),
                authenticatedFetch(`/api/permission-master?company_id=${companyId}`)
            ]);

            const shiftData = await shiftRes.json();
            const leaveTypeData = await leaveTypeRes.json();
            const permCatData = await permCatRes.json();

            if (shiftData.success) setShifts(shiftData.data || []);
            if (leaveTypeData.success) setLeaveTypes(leaveTypeData.data || []);
            if (permCatData.success) setPermissionCategories(permCatData.data || []);

            // Set initial dropdown choices
            if (shiftData.data?.length > 0) setSelectedShiftId(String(shiftData.data[0].pr_shift_id));
            if (leaveTypeData.data?.length > 0) {
                setLeaveCategory(leaveTypeData.data[0].pr_leave_name);
                setEntLeaveTypeId(String(leaveTypeData.data[0].pr_leave_type_id));
            }
            if (permCatData.data?.length > 0) setPermCategoryId(String(permCatData.data[0].pr_permission_id));

            // Employee-specific calls
            const [empRes, permRes, leaveAllocRes, attRes] = await Promise.all([
                authenticatedFetch(`/api/employee/${empDbId}`),
                authenticatedFetch(`/api/permission?employeeId=${empDbId}&startDate=${date}&endDate=${date}`),
                authenticatedFetch(`/api/leave_allocation?companyId=${companyId}&view=history`),
                authenticatedFetch(`/api/attendance_manual_entry?employeeId=${empDbId}&date=${date}`)
            ]);

            const empData = await empRes.json();
            const permData = await permRes.json();
            const leaveAllocData = await leaveAllocRes.json();
            const attData = await attRes.json();

            // 1. Shift & Entitlement
            if (empData.success && empData.data) {
                const shiftList = empData.data.shiftAssignments || [];
                setCurrentShift(shiftList.length > 0 ? shiftList[0] : null);
                setLeaveEntitlements(empData.data.leaveEntitlements || []);
                setIsOtApplicable(empData.data.pr_ot_applicable === 'YES');
            }

            // 2. Permission
            if (permData.success) {
                setPermissions(permData.data || []);
            }

            // 3. Leave Allocation for current date
            if (leaveAllocData.history) {
                const filteredLeave = leaveAllocData.history.filter((l: any) =>
                    String(l.pr_employee_id) === String(empDbId) &&
                    date >= l.from_date && date <= l.to_date
                );
                setLeaveAllocations(filteredLeave);
            }

            // 4. Attendance & OT Amount
            if (attData.success && attData.data?.length > 0) {
                const record = attData.data[0];
                setAttendanceRecord(record);
                if (record.pr_check_in) setCheckInTime(record.pr_check_in);
                if (record.pr_check_out) setCheckOutTime(record.pr_check_out);
                if (record.pr_overtime_hours) {
                    setOtHours(String(record.pr_overtime_hours));
                    setOtAmount(calculateOtAmountValue(String(record.pr_overtime_hours), otRate));
                }
                if (record.pr_attendance_detail) setAttNotes(record.pr_attendance_detail);
            } else {
                setAttendanceRecord(null);
            }

        } catch (err: any) {
            console.error('Error loading details:', err);
        } finally {
            setLoading(false);
        }
    }, [employee, date, companyId, otRate]);

    useEffect(() => {
        if (isOpen) {
            setActiveTab('overview');
            loadAllDetails();
        }
    }, [isOpen, loadAllDetails]);

    if (!isOpen || !employee) return null;

    /* ── Action Handlers ── */

    // 1. Assign Shift
    const handleAssignShift = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!selectedShiftId) return;
        setSaving(true);
        setStatusMsg(null);
        try {
            const res = await authenticatedFetch('/api/shift-assignment', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pr_company_id: companyId,
                    pr_shift_id: parseInt(selectedShiftId),
                    pr_from_date: shiftFromDate,
                    pr_to_date: shiftToDate,
                    employee_ids: [employee.id || employee.pr_employee_id],
                    pr_is_temporary: 0
                })
            });
            const data = await res.json();
            if (res.ok && data.success) {
                setStatusMsg({ type: 'success', text: 'Shift assigned successfully!' });
                await loadAllDetails();
                if (onSaveSuccess) onSaveSuccess();
            } else {
                setStatusMsg({ type: 'error', text: data.message || 'Failed to assign shift.' });
            }
        } catch (err: any) {
            setStatusMsg({ type: 'error', text: err.message || 'Error occurred.' });
        } finally {
            setSaving(false);
        }
    };

    // 2. Allocate Leave
    const handleAllocateLeave = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!leaveCategory || !leaveFromDate || !leaveToDate) return;
        setSaving(true);
        setStatusMsg(null);
        try {
            const res = await authenticatedFetch('/api/leave_allocation', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pr_company_id: companyId,
                    pr_employee_ids: [employee.id || employee.pr_employee_id],
                    leave_category: leaveCategory,
                    from_date: leaveFromDate,
                    to_date: leaveToDate,
                    number_of_days: 1,
                    reason: leaveReason,
                    is_paid: leaveIsPaid ? 1 : 0
                })
            });
            const data = await res.json();
            if (res.ok && !data.error) {
                setStatusMsg({ type: 'success', text: 'Leave allocated successfully!' });
                await loadAllDetails();
                if (onSaveSuccess) onSaveSuccess();
            } else {
                setStatusMsg({ type: 'error', text: data.error || 'Failed to allocate leave.' });
            }
        } catch (err: any) {
            setStatusMsg({ type: 'error', text: err.message || 'Error occurred.' });
        } finally {
            setSaving(false);
        }
    };

    // 3. Grant Permission
    const handleGrantPermission = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!permFromTime || !permToTime) return;
        setSaving(true);
        setStatusMsg(null);
        try {
            const res = await authenticatedFetch('/api/permission', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pr_employee_id: employee.id || employee.pr_employee_id,
                    pr_date: date,
                    pr_from_time: permFromTime,
                    pr_to_time: permToTime,
                    pr_reason: permReason,
                    pr_permission_category_id: permCategoryId ? parseInt(permCategoryId) : null,
                    pr_status: 'APPROVED'
                })
            });
            const data = await res.json();
            if (res.ok && data.success) {
                setStatusMsg({ type: 'success', text: 'Permission granted successfully!' });
                await loadAllDetails();
                if (onSaveSuccess) onSaveSuccess();
            } else {
                setStatusMsg({ type: 'error', text: data.message || 'Failed to grant permission.' });
            }
        } catch (err: any) {
            setStatusMsg({ type: 'error', text: err.message || 'Error occurred.' });
        } finally {
            setSaving(false);
        }
    };

    // 4. Save Leave Entitlement
    const handleSaveEntitlement = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!entLeaveTypeId) return;
        setSaving(true);
        setStatusMsg(null);
        try {
            const res = await authenticatedFetch('/api/leave-entitlements', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pr_employee_id: employee.id || employee.pr_employee_id,
                    pr_company_id: companyId,
                    pr_leave_type_id: parseInt(entLeaveTypeId),
                    pr_year: new Date(date).getFullYear(),
                    pr_total_allocated: parseFloat(entTotalAllocated) || 0,
                    pr_used: parseFloat(entUsed) || 0,
                    pr_balance: parseFloat(entBalance) || 0
                })
            });
            const data = await res.json();
            if (res.ok && data.success) {
                setStatusMsg({ type: 'success', text: 'Leave entitlement updated successfully!' });
                await loadAllDetails();
                if (onSaveSuccess) onSaveSuccess();
            } else {
                setStatusMsg({ type: 'error', text: data.message || 'Failed to update entitlement.' });
            }
        } catch (err: any) {
            setStatusMsg({ type: 'error', text: err.message || 'Error occurred.' });
        } finally {
            setSaving(false);
        }
    };

    // 5. Save OT Amount & Attendance
    const handleSaveOT = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!isOtApplicable) {
            await showAlert('OT is not given for this employee', 'info', 'OT Notice');
            return;
        }
        setSaving(true);
        setStatusMsg(null);
        try {
            const res = await authenticatedFetch('/api/attendance_manual_entry', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pr_employee_id: employee.id || employee.pr_employee_id,
                    pr_company_id: companyId,
                    attendance_date: date,
                    check_in_time: checkInTime,
                    check_out_time: checkOutTime,
                    status: 'PRESENT',
                    manual_ot_hours: (() => {
                        const rawH = parseFloat(otHours) || 0;
                        return (rawH > 12 && rawH <= 720) ? Math.round((rawH / 60) * 100) / 100 : rawH;
                    })(),
                    notes: attNotes ? `${attNotes} | OT Amount: ₹${otAmount}` : `OT Amount: ₹${otAmount}`
                })
            });
            const data = await res.json();
            if (res.ok && data.success) {
                setStatusMsg({ type: 'success', text: 'OT Amount and Attendance saved successfully!' });
                await loadAllDetails();
                if (onSaveSuccess) onSaveSuccess();
            } else {
                setStatusMsg({ type: 'error', text: data.message || 'Failed to save OT amount.' });
            }
        } catch (err: any) {
            setStatusMsg({ type: 'error', text: err.message || 'Error occurred.' });
        } finally {
            setSaving(false);
        }
    };

    const calculatedOTVal = calculateOtAmountValue(otHours, otRate);

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 overflow-y-auto animate-fade-in">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden border border-gray-100">
                {/* ── Modal Header ── */}
                <div className="bg-gradient-to-r from-blue-700 via-indigo-700 to-blue-800 text-white px-6 py-5 flex items-center justify-between shrink-0">
                    <div className="flex items-center gap-4">
                        <div className="w-12 h-12 rounded-xl bg-white/10 backdrop-blur-md flex items-center justify-center border border-white/20 text-white font-bold text-lg">
                            {employee.pr_first_name.charAt(0)}
                        </div>
                        <div>
                            <div className="flex items-center gap-2">
                                <h2 className="text-xl font-bold tracking-tight">
                                    {getEmployeeDisplayName(employee)}
                                </h2>
                                <span className="px-2.5 py-0.5 text-xs font-semibold bg-white/20 text-white rounded-full">
                                    {employee.pr_employee_code}
                                </span>
                            </div>
                            <p className="text-xs text-blue-100 mt-1 flex items-center gap-3">
                                <span>Dept: {employee.pr_department_name || 'General'}</span>
                                <span>•</span>
                                <span>Date: <strong className="text-white">{date}</strong></span>
                            </p>
                        </div>
                    </div>
                    <button
                        onClick={onClose}
                        className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-all"
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {/* ── Navigation Tabs ── */}
                <div className="bg-gray-50 border-b border-gray-200 px-6 pt-3 flex space-x-2 overflow-x-auto shrink-0">
                    <button
                        onClick={() => setActiveTab('overview')}
                        className={`px-4 py-2.5 text-xs font-bold rounded-t-lg transition-all flex items-center gap-2 whitespace-nowrap ${activeTab === 'overview'
                            ? 'bg-white text-blue-700 border-t-2 border-blue-600 shadow-sm'
                            : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100/60'
                            }`}
                    >
                        <FileCheck className="w-4 h-4" /> Existing Details Overview
                    </button>

                    <button
                        onClick={() => setActiveTab('shift')}
                        className={`px-4 py-2.5 text-xs font-bold rounded-t-lg transition-all flex items-center gap-2 whitespace-nowrap ${activeTab === 'shift'
                            ? 'bg-white text-blue-700 border-t-2 border-blue-600 shadow-sm'
                            : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100/60'
                            }`}
                    >
                        <Clock className="w-4 h-4" /> Shift Assignment
                    </button>

                    <button
                        onClick={() => setActiveTab('leave')}
                        className={`px-4 py-2.5 text-xs font-bold rounded-t-lg transition-all flex items-center gap-2 whitespace-nowrap ${activeTab === 'leave'
                            ? 'bg-white text-blue-700 border-t-2 border-blue-600 shadow-sm'
                            : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100/60'
                            }`}
                    >
                        <Calendar className="w-4 h-4" /> Leave Allocation
                    </button>

                    <button
                        onClick={() => setActiveTab('permission')}
                        className={`px-4 py-2.5 text-xs font-bold rounded-t-lg transition-all flex items-center gap-2 whitespace-nowrap ${activeTab === 'permission'
                            ? 'bg-white text-blue-700 border-t-2 border-blue-600 shadow-sm'
                            : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100/60'
                            }`}
                    >
                        <Award className="w-4 h-4" /> Permission
                    </button>

                    <button
                        onClick={() => setActiveTab('entitlement')}
                        className={`px-4 py-2.5 text-xs font-bold rounded-t-lg transition-all flex items-center gap-2 whitespace-nowrap ${activeTab === 'entitlement'
                            ? 'bg-white text-blue-700 border-t-2 border-blue-600 shadow-sm'
                            : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100/60'
                            }`}
                    >
                        <User className="w-4 h-4" /> Leave Entitlement
                    </button>

                    <button
                        onClick={async () => {
                            if (!isOtApplicable) {
                                await showAlert('OT is not given for this employee', 'info', 'OT Notice');
                                return;
                            }
                            setActiveTab('ot');
                        }}
                        className={`px-4 py-2.5 text-xs font-bold rounded-t-lg transition-all flex items-center gap-2 whitespace-nowrap ${activeTab === 'ot'
                            ? 'bg-white text-blue-700 border-t-2 border-blue-600 shadow-sm'
                            : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100/60'
                            }`}
                    >
                        <DollarSign className="w-4 h-4" /> OT Amount
                    </button>
                </div>

                {/* ── Status Banner ── */}
                {statusMsg && (
                    <div className={`px-6 py-3 text-xs font-semibold flex items-center justify-between shrink-0 ${statusMsg.type === 'success' ? 'bg-emerald-50 text-emerald-800 border-b border-emerald-200' : 'bg-red-50 text-red-800 border-b border-red-200'
                        }`}>
                        <div className="flex items-center gap-2">
                            {statusMsg.type === 'success' ? <CheckCircle2 className="w-4 h-4 text-emerald-600" /> : <AlertCircle className="w-4 h-4 text-red-600" />}
                            <span>{statusMsg.text}</span>
                        </div>
                        <button onClick={() => setStatusMsg(null)} className="text-gray-400 hover:text-gray-600"><X className="w-3.5 h-3.5" /></button>
                    </div>
                )}

                {/* ── Modal Content Body ── */}
                <div className="p-6 overflow-y-auto flex-1 bg-gray-50/30">
                    {loading ? (
                        <div className="flex flex-col items-center justify-center py-16 gap-3 text-gray-500">
                            <RefreshCw className="w-8 h-8 animate-spin text-blue-600" />
                            <p className="text-sm font-medium">Fetching details & records for {date}...</p>
                        </div>
                    ) : (
                        <>
                            {/* ────── T A B  1 : OVERVIEW ────── */}
                            {activeTab === 'overview' && (
                                <div className="space-y-6">
                                    <div className="flex items-center justify-between">
                                        <h3 className="text-sm font-bold text-gray-800 uppercase tracking-wider">Attendance Details Summary for {date}</h3>
                                        <button
                                            onClick={loadAllDetails}
                                            className="text-xs font-semibold text-blue-600 hover:text-blue-800 flex items-center gap-1.5 bg-blue-50 px-3 py-1.5 rounded-lg border border-blue-200 transition-all"
                                        >
                                            <RefreshCw className="w-3.5 h-3.5" /> Refresh Data
                                        </button>
                                    </div>

                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">

                                        {/* Card 1: Shift Assignment */}
                                        <div className="bg-white rounded-xl p-5 border border-gray-200 shadow-sm hover:shadow-md transition-all">
                                            <div className="flex items-center justify-between mb-3">
                                                <div className="flex items-center gap-2.5">
                                                    <div className="p-2 rounded-lg bg-blue-50 text-blue-600"><Clock className="w-5 h-5" /></div>
                                                    <h4 className="text-sm font-bold text-gray-900">Shift Assignment</h4>
                                                </div>
                                                <button
                                                    onClick={() => setActiveTab('shift')}
                                                    className="text-xs font-bold text-blue-600 hover:bg-blue-50 px-2.5 py-1 rounded-md transition-all flex items-center gap-1"
                                                >
                                                    {currentShift ? <Edit3 className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                                                    {currentShift ? 'Change' : 'Assign'}
                                                </button>
                                            </div>

                                            {currentShift ? (
                                                <div className="space-y-1.5 text-xs text-gray-700 bg-gray-50/70 p-3 rounded-lg border border-gray-100">
                                                    <p className="font-bold text-gray-900 text-sm">{currentShift.pr_shift_name || 'Standard Shift'}</p>
                                                    <p>Time: <span className="font-semibold text-blue-700">{currentShift.pr_start_time || '09:00'} - {currentShift.pr_end_time || '18:00'}</span></p>
                                                    <p className="text-gray-500">Grace: In {currentShift.pr_grace_period_in || 0}m | Out {currentShift.pr_grace_period_out || 0}m</p>
                                                </div>
                                            ) : (
                                                <div className="p-3 bg-amber-50 rounded-lg border border-amber-100 text-amber-800 text-xs flex items-center justify-between">
                                                    <span>No active shift assigned for this date.</span>
                                                    <span className="font-bold underline cursor-pointer" onClick={() => setActiveTab('shift')}>Assign Now</span>
                                                </div>
                                            )}
                                        </div>

                                        {/* Card 2: Leave Allocation */}
                                        <div className="bg-white rounded-xl p-5 border border-gray-200 shadow-sm hover:shadow-md transition-all">
                                            <div className="flex items-center justify-between mb-3">
                                                <div className="flex items-center gap-2.5">
                                                    <div className="p-2 rounded-lg bg-emerald-50 text-emerald-600"><Calendar className="w-5 h-5" /></div>
                                                    <h4 className="text-sm font-bold text-gray-900">Leave Allocation</h4>
                                                </div>
                                                <button
                                                    onClick={() => setActiveTab('leave')}
                                                    className="text-xs font-bold text-emerald-600 hover:bg-emerald-50 px-2.5 py-1 rounded-md transition-all flex items-center gap-1"
                                                >
                                                    <Plus className="w-3.5 h-3.5" /> Allocate
                                                </button>
                                            </div>

                                            {leaveAllocations.length > 0 ? (
                                                <div className="space-y-2">
                                                    {leaveAllocations.map((la: any, i: number) => (
                                                        <div key={i} className="p-3 bg-emerald-50/70 rounded-lg border border-emerald-100 text-xs text-emerald-900">
                                                            <div className="flex items-center justify-between font-bold">
                                                                <span>{la.leave_category}</span>
                                                                <span className="px-2 py-0.5 rounded text-[10px] bg-emerald-200 text-emerald-800">{la.is_paid ? 'PAID' : 'UNPAID'}</span>
                                                            </div>
                                                            <p className="mt-1 text-gray-600">Range: {la.from_date} to {la.to_date}</p>
                                                            {la.reason && <p className="italic text-gray-500 mt-0.5">"{la.reason}"</p>}
                                                        </div>
                                                    ))}
                                                </div>
                                            ) : (
                                                <div className="p-3 bg-gray-50 rounded-lg border border-gray-200 text-gray-600 text-xs flex items-center justify-between">
                                                    <span>No leave allocated on {date}.</span>
                                                    <span className="font-bold text-emerald-600 underline cursor-pointer" onClick={() => setActiveTab('leave')}>Allocate Leave</span>
                                                </div>
                                            )}
                                        </div>

                                        {/* Card 3: Leave Entitlements */}
                                        <div className="bg-white rounded-xl p-5 border border-gray-200 shadow-sm hover:shadow-md transition-all">
                                            <div className="flex items-center justify-between mb-3">
                                                <div className="flex items-center gap-2.5">
                                                    <div className="p-2 rounded-lg bg-indigo-50 text-indigo-600"><User className="w-5 h-5" /></div>
                                                    <h4 className="text-sm font-bold text-gray-900">Leave Entitlements</h4>
                                                </div>
                                                <button
                                                    onClick={() => setActiveTab('entitlement')}
                                                    className="text-xs font-bold text-indigo-600 hover:bg-indigo-50 px-2.5 py-1 rounded-md transition-all flex items-center gap-1"
                                                >
                                                    <Edit3 className="w-3.5 h-3.5" /> Manage
                                                </button>
                                            </div>

                                            {leaveEntitlements.length > 0 ? (
                                                <div className="grid grid-cols-2 gap-2">
                                                    {leaveEntitlements.map((le: any, idx: number) => (
                                                        <div key={idx} className="p-2.5 bg-indigo-50/50 rounded-lg border border-indigo-100 text-xs">
                                                            <p className="font-bold text-gray-800 truncate">{le.pr_leave_name || le.pr_leave_code || `Type ${le.pr_leave_type_id}`}</p>
                                                            <div className="flex items-center justify-between mt-1 text-[11px] text-gray-600">
                                                                <span>Alloc: {le.pr_total_allocated}</span>
                                                                <span className="font-semibold text-indigo-700">Bal: {le.pr_balance}</span>
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            ) : (
                                                <div className="p-3 bg-gray-50 rounded-lg border border-gray-200 text-gray-600 text-xs flex items-center justify-between">
                                                    <span>No entitlement balances set.</span>
                                                    <span className="font-bold text-indigo-600 underline cursor-pointer" onClick={() => setActiveTab('entitlement')}>Set Entitlement</span>
                                                </div>
                                            )}
                                        </div>

                                        {/* Card 4: Permission */}
                                        <div className="bg-white rounded-xl p-5 border border-gray-200 shadow-sm hover:shadow-md transition-all">
                                            <div className="flex items-center justify-between mb-3">
                                                <div className="flex items-center gap-2.5">
                                                    <div className="p-2 rounded-lg bg-amber-50 text-amber-600"><Award className="w-5 h-5" /></div>
                                                    <h4 className="text-sm font-bold text-gray-900">Permission Requests</h4>
                                                </div>
                                                <button
                                                    onClick={() => setActiveTab('permission')}
                                                    className="text-xs font-bold text-amber-600 hover:bg-amber-50 px-2.5 py-1 rounded-md transition-all flex items-center gap-1"
                                                >
                                                    <Plus className="w-3.5 h-3.5" /> Grant
                                                </button>
                                            </div>

                                            {permissions.length > 0 ? (
                                                <div className="space-y-2">
                                                    {permissions.map((p: any, idx: number) => (
                                                        <div key={idx} className="p-3 bg-amber-50/70 rounded-lg border border-amber-100 text-xs text-amber-900">
                                                            <div className="flex items-center justify-between font-bold">
                                                                <span>{p.pr_category_name || 'Permission'}</span>
                                                                <span className="px-2 py-0.5 rounded text-[10px] bg-amber-200 text-amber-800">{p.pr_status}</span>
                                                            </div>
                                                            <p className="mt-1 font-semibold text-gray-800">Time: {p.pr_from_time} - {p.pr_to_time} ({p.pr_duration_minutes || 0} mins)</p>
                                                            {p.pr_reason && <p className="italic text-gray-500 mt-0.5">"{p.pr_reason}"</p>}
                                                        </div>
                                                    ))}
                                                </div>
                                            ) : (
                                                <div className="p-3 bg-gray-50 rounded-lg border border-gray-200 text-gray-600 text-xs flex items-center justify-between">
                                                    <span>No permission request for {date}.</span>
                                                    <span className="font-bold text-amber-600 underline cursor-pointer" onClick={() => setActiveTab('permission')}>Grant Permission</span>
                                                </div>
                                            )}
                                        </div>

                                        {/* Card 5: OT Amount */}
                                        <div className="bg-white rounded-xl p-5 border border-gray-200 shadow-sm hover:shadow-md transition-all md:col-span-2">
                                            <div className="flex items-center justify-between mb-3">
                                                <div className="flex items-center gap-2.5">
                                                    <div className="p-2 rounded-lg bg-emerald-50 text-emerald-600"><DollarSign className="w-5 h-5" /></div>
                                                    <h4 className="text-sm font-bold text-gray-900">Overtime (OT) & Attendance Status</h4>
                                                </div>
                                                <button
                                                    onClick={() => setActiveTab('ot')}
                                                    className="text-xs font-bold text-emerald-600 hover:bg-emerald-50 px-2.5 py-1 rounded-md transition-all flex items-center gap-1"
                                                >
                                                    <Edit3 className="w-3.5 h-3.5" /> Edit OT & Time
                                                </button>
                                            </div>

                                            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 bg-gray-50 p-3.5 rounded-xl border border-gray-200 text-xs">
                                                <div>
                                                    <span className="text-gray-500 block text-[11px]">Attendance Status</span>
                                                    <span className="font-bold text-gray-900 text-sm">{attendanceRecord?.pr_status || 'NOT RECORDED'}</span>
                                                </div>
                                                <div>
                                                    <span className="text-gray-500 block text-[11px]">Check-In / Out</span>
                                                    <span className="font-bold text-blue-700 text-sm">{attendanceRecord?.pr_check_in || '-'} / {attendanceRecord?.pr_check_out || '-'}</span>
                                                </div>
                                                <div>
                                                    <span className="text-gray-500 block text-[11px]">OT Hours</span>
                                                    <span className="font-bold text-emerald-700 text-sm">
                                                        {attendanceRecord?.pr_overtime_hours && parseFloat(String(attendanceRecord.pr_overtime_hours)) > 0
                                                            ? `${attendanceRecord.pr_overtime_hours} hrs`
                                                            : '0.00 hrs'}
                                                    </span>
                                                </div>
                                                <div>
                                                    <span className="text-gray-500 block text-[11px]">OT Amount (Est.)</span>
                                                    <span className="font-extrabold text-emerald-800 text-sm">
                                                        {(attendanceRecord as any)?.pr_ot_applicable !== 'YES' && ((attendanceRecord as any)?.is_ot_assigned === 0 || (attendanceRecord as any)?.is_ot_assigned === false || (attendanceRecord as any)?.pr_ot_applicable === 'NO')
                                                            ? '-'
                                                            : `₹ ${calculatedOTVal}`}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>

                                    </div>
                                </div>
                            )}

                            {/* ────── T A B  2 : SHIFT ASSIGNMENT ────── */}
                            {activeTab === 'shift' && (
                                <form onSubmit={handleAssignShift} className="space-y-5 bg-white p-6 rounded-xl border border-gray-200 shadow-sm max-w-2xl mx-auto">
                                    <div className="border-b border-gray-100 pb-3">
                                        <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
                                            <Clock className="w-5 h-5 text-blue-600" /> Assign Shift to Employee
                                        </h3>
                                        <p className="text-xs text-gray-500 mt-1">Select a defined shift and date range for {getEmployeeDisplayName(employee)}.</p>
                                    </div>

                                    <div className="space-y-4 text-xs">
                                        <div>
                                            <label className="block font-bold text-gray-700 mb-1">Select Shift *</label>
                                            <select
                                                value={selectedShiftId}
                                                onChange={(e) => setSelectedShiftId(e.target.value)}
                                                required
                                                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm font-medium bg-white"
                                            >
                                                <option value="">-- Choose Shift --</option>
                                                {shifts.map((s) => (
                                                    <option key={s.pr_shift_id} value={s.pr_shift_id}>
                                                        {s.pr_shift_name} ({s.pr_start_time} - {s.pr_end_time})
                                                    </option>
                                                ))}
                                            </select>
                                        </div>

                                        <div className="grid grid-cols-2 gap-4">
                                            <div>
                                                <label className="block font-bold text-gray-700 mb-1">From Date *</label>
                                                <input
                                                    type="date"
                                                    min="1900-01-01"
                                                    max="9999-12-31"
                                                    value={shiftFromDate}
                                                    onChange={(e) => setShiftFromDate(e.target.value)}
                                                    required
                                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none font-medium"
                                                />
                                            </div>
                                            <div>
                                                <label className="block font-bold text-gray-700 mb-1">To Date *</label>
                                                <input
                                                    type="date"
                                                    min="1900-01-01"
                                                    max="9999-12-31"
                                                    value={shiftToDate}
                                                    onChange={(e) => setShiftToDate(e.target.value)}
                                                    required
                                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none font-medium"
                                                />
                                            </div>
                                        </div>
                                    </div>

                                    <div className="pt-3 flex justify-end gap-3">
                                        <button type="button" onClick={() => setActiveTab('overview')} className="px-4 py-2 text-xs font-semibold text-gray-600 bg-gray-100 hover:bg-gray-200 rounded-lg">Cancel</button>
                                        <button type="submit" disabled={saving} className="px-5 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-sm flex items-center gap-2">
                                            {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />} Save Shift Assignment
                                        </button>
                                    </div>
                                </form>
                            )}

                            {/* ────── T A B  3 : LEAVE ALLOCATION ────── */}
                            {activeTab === 'leave' && (
                                <form onSubmit={handleAllocateLeave} className="space-y-5 bg-white p-6 rounded-xl border border-gray-200 shadow-sm max-w-2xl mx-auto">
                                    <div className="border-b border-gray-100 pb-3">
                                        <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
                                            <Calendar className="w-5 h-5 text-emerald-600" /> Allocate Leave for Employee
                                        </h3>
                                        <p className="text-xs text-gray-500 mt-1">Directly allocate leave days for {getEmployeeDisplayName(employee)}.</p>
                                    </div>

                                    <div className="space-y-4 text-xs">
                                        <div>
                                            <label className="block font-bold text-gray-700 mb-1">Leave Category / Type *</label>
                                            <select
                                                value={leaveCategory}
                                                onChange={(e) => setLeaveCategory(e.target.value)}
                                                required
                                                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-emerald-500 outline-none text-sm font-medium bg-white"
                                            >
                                                <option value="">-- Choose Leave Category --</option>
                                                {leaveTypes
                                                    .filter((lt) => {
                                                        const isPaid = lt.pr_is_paid === 1 || lt.pr_is_paid === '1' || lt.pr_is_paid === true;
                                                        if (!isPaid) return true;
                                                        const ent = leaveEntitlements.find((e: any) =>
                                                            String(e.pr_leave_type_id) === String(lt.pr_leave_type_id) ||
                                                            (e.pr_leave_name || '').trim().toLowerCase() === (lt.pr_leave_name || '').trim().toLowerCase()
                                                        );
                                                        if (ent) {
                                                            const balance = Number(ent.pr_balance !== undefined && ent.pr_balance !== null ? ent.pr_balance : (Number(ent.pr_total_allocated || 0) - Number(ent.pr_used || 0)));
                                                            if (balance <= 0) return false; // Exceeded paid leave: do NOT show!
                                                        }
                                                        return true;
                                                    })
                                                    .map((lt) => (
                                                        <option key={lt.pr_leave_type_id} value={lt.pr_leave_name}>
                                                            {lt.pr_leave_name} ({lt.pr_leave_code})
                                                        </option>
                                                    ))}
                                                <option value="CUSTOM_LEAVE">+ Add Custom Leave</option>
                                            </select>
                                        </div>

                                        <div className="grid grid-cols-2 gap-4">
                                            <div>
                                                <label className="block font-bold text-gray-700 mb-1">From Date *</label>
                                                <input
                                                    type="date"
                                                    min="1900-01-01"
                                                    max="9999-12-31"
                                                    value={leaveFromDate}
                                                    onChange={(e) => setLeaveFromDate(e.target.value)}
                                                    required
                                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-emerald-500 outline-none font-medium"
                                                />
                                            </div>
                                            <div>
                                                <label className="block font-bold text-gray-700 mb-1">To Date *</label>
                                                <input
                                                    type="date"
                                                    min="1900-01-01"
                                                    max="9999-12-31"
                                                    value={leaveToDate}
                                                    onChange={(e) => setLeaveToDate(e.target.value)}
                                                    required
                                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-emerald-500 outline-none font-medium"
                                                />
                                            </div>
                                        </div>

                                        <div className="flex items-center gap-2 py-1">
                                            <input
                                                type="checkbox"
                                                id="isPaidCheck"
                                                checked={leaveIsPaid}
                                                onChange={(e) => setLeaveIsPaid(e.target.checked)}
                                                className="w-4 h-4 text-emerald-600 rounded"
                                            />
                                            <label htmlFor="isPaidCheck" className="font-bold text-gray-800 cursor-pointer">Paid Leave</label>
                                        </div>

                                        <div>
                                            <label className="block font-bold text-gray-700 mb-1">Reason / Notes</label>
                                            <textarea
                                                value={leaveReason}
                                                onChange={(e) => setLeaveReason(e.target.value)}
                                                rows={2}
                                                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-emerald-500 outline-none font-medium"
                                                placeholder="Enter reason for leave allocation..."
                                            />
                                        </div>
                                    </div>

                                    <div className="pt-3 flex justify-end gap-3">
                                        <button type="button" onClick={() => setActiveTab('overview')} className="px-4 py-2 text-xs font-semibold text-gray-600 bg-gray-100 hover:bg-gray-200 rounded-lg">Cancel</button>
                                        <button type="submit" disabled={saving} className="px-5 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg shadow-sm flex items-center gap-2">
                                            {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />} Allocate Leave
                                        </button>
                                    </div>
                                </form>
                            )}

                            {/* ────── T A B  4 : PERMISSION ────── */}
                            {activeTab === 'permission' && (
                                <form onSubmit={handleGrantPermission} className="space-y-5 bg-white p-6 rounded-xl border border-gray-200 shadow-sm max-w-2xl mx-auto">
                                    <div className="border-b border-gray-100 pb-3">
                                        <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
                                            <Award className="w-5 h-5 text-amber-600" /> Grant Permission Request
                                        </h3>
                                        <p className="text-xs text-gray-500 mt-1">Grant employee permission hours on {date}.</p>
                                    </div>

                                    <div className="space-y-4 text-xs">
                                        <div>
                                            <label className="block font-bold text-gray-700 mb-1">Permission Category</label>
                                            <select
                                                value={permCategoryId}
                                                onChange={(e) => setPermCategoryId(e.target.value)}
                                                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-amber-500 outline-none text-sm font-medium bg-white"
                                            >
                                                <option value="">-- Choose Category --</option>
                                                {permissionCategories.map((pc) => (
                                                    <option key={pc.pr_permission_id} value={pc.pr_permission_id}>
                                                        {pc.pr_permission_name}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>

                                        <div className="grid grid-cols-2 gap-4">
                                            <div>
                                                <label className="block font-bold text-gray-700 mb-1">From Time (24h) *</label>
                                                <input
                                                    type="time"
                                                    value={permFromTime}
                                                    onChange={(e) => setPermFromTime(e.target.value)}
                                                    required
                                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-amber-500 outline-none font-medium"
                                                />
                                            </div>
                                            <div>
                                                <label className="block font-bold text-gray-700 mb-1">To Time (24h) *</label>
                                                <input
                                                    type="time"
                                                    value={permToTime}
                                                    onChange={(e) => setPermToTime(e.target.value)}
                                                    required
                                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-amber-500 outline-none font-medium"
                                                />
                                            </div>
                                        </div>

                                        <div>
                                            <label className="block font-bold text-gray-700 mb-1">Reason</label>
                                            <textarea
                                                value={permReason}
                                                onChange={(e) => setPermReason(e.target.value)}
                                                rows={2}
                                                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-amber-500 outline-none font-medium"
                                                placeholder="Enter reason for permission..."
                                            />
                                        </div>
                                    </div>

                                    <div className="pt-3 flex justify-end gap-3">
                                        <button type="button" onClick={() => setActiveTab('overview')} className="px-4 py-2 text-xs font-semibold text-gray-600 bg-gray-100 hover:bg-gray-200 rounded-lg">Cancel</button>
                                        <button type="submit" disabled={saving} className="px-5 py-2 text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-lg shadow-sm flex items-center gap-2">
                                            {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />} Grant Permission
                                        </button>
                                    </div>
                                </form>
                            )}

                            {/* ────── T A B  5 : LEAVE ENTITLEMENT ────── */}
                            {activeTab === 'entitlement' && (
                                <form onSubmit={handleSaveEntitlement} className="space-y-5 bg-white p-6 rounded-xl border border-gray-200 shadow-sm max-w-2xl mx-auto">
                                    <div className="border-b border-gray-100 pb-3">
                                        <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
                                            <User className="w-5 h-5 text-indigo-600" /> Manage Employee Leave Entitlement
                                        </h3>
                                        <p className="text-xs text-gray-500 mt-1">Set total allocated leave and balance for {getEmployeeDisplayName(employee)}.</p>
                                    </div>

                                    <div className="space-y-4 text-xs">
                                        <div>
                                            <label className="block font-bold text-gray-700 mb-1">Leave Type *</label>
                                            <select
                                                value={entLeaveTypeId}
                                                onChange={(e) => setEntLeaveTypeId(e.target.value)}
                                                required
                                                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none text-sm font-medium bg-white"
                                            >
                                                <option value="">-- Select Leave Type --</option>
                                                {leaveTypes.map((lt) => (
                                                    <option key={lt.pr_leave_type_id} value={lt.pr_leave_type_id}>
                                                        {lt.pr_leave_name} ({lt.pr_leave_code})
                                                    </option>
                                                ))}
                                            </select>
                                        </div>

                                        <div className="grid grid-cols-3 gap-3">
                                            <div>
                                                <label className="block font-bold text-gray-700 mb-1">Total Allocated</label>
                                                <input
                                                    type="number"
                                                    step="0.5"
                                                    value={entTotalAllocated}
                                                    onChange={(e) => {
                                                        const tot = e.target.value;
                                                        setEntTotalAllocated(tot);
                                                        setEntBalance(String(Math.max(0, (parseFloat(tot) || 0) - (parseFloat(entUsed) || 0))));
                                                    }}
                                                    required
                                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none font-medium"
                                                />
                                            </div>
                                            <div>
                                                <label className="block font-bold text-gray-700 mb-1">Used Leaves</label>
                                                <input
                                                    type="number"
                                                    step="0.5"
                                                    value={entUsed}
                                                    onChange={(e) => {
                                                        const u = e.target.value;
                                                        setEntUsed(u);
                                                        setEntBalance(String(Math.max(0, (parseFloat(entTotalAllocated) || 0) - (parseFloat(u) || 0))));
                                                    }}
                                                    required
                                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none font-medium"
                                                />
                                            </div>
                                            <div>
                                                <label className="block font-bold text-gray-700 mb-1">Remaining Balance</label>
                                                <input
                                                    type="number"
                                                    step="0.5"
                                                    value={entBalance}
                                                    onChange={(e) => setEntBalance(e.target.value)}
                                                    required
                                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none font-medium bg-gray-50"
                                                />
                                            </div>
                                        </div>
                                    </div>

                                    <div className="pt-3 flex justify-end gap-3">
                                        <button type="button" onClick={() => setActiveTab('overview')} className="px-4 py-2 text-xs font-semibold text-gray-600 bg-gray-100 hover:bg-gray-200 rounded-lg">Cancel</button>
                                        <button type="submit" disabled={saving} className="px-5 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-sm flex items-center gap-2">
                                            {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />} Save Entitlement
                                        </button>
                                    </div>
                                </form>
                            )}

                            {/* ────── T A B  6 : OT AMOUNT ────── */}
                            {activeTab === 'ot' && (
                                !isOtApplicable ? (
                                    <div className="bg-white p-8 rounded-xl border border-gray-200 shadow-sm max-w-2xl mx-auto text-center space-y-4">
                                        <div className="w-12 h-12 bg-blue-100 rounded-full flex items-center justify-center mx-auto text-blue-600">
                                            <AlertCircle className="w-6 h-6" />
                                        </div>
                                        <h3 className="text-base font-bold text-gray-800">OT is not given for this employee</h3>
                                        <p className="text-xs text-gray-500 max-w-md mx-auto">
                                            Overtime is not applicable for this employee. OT will not be calculated in attendance or payroll.
                                        </p>
                                        <button
                                            type="button"
                                            onClick={() => setActiveTab('overview')}
                                            className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-sm"
                                        >
                                            Back to Overview
                                        </button>
                                    </div>
                                ) : (
                                <form onSubmit={handleSaveOT} className="space-y-5 bg-white p-6 rounded-xl border border-gray-200 shadow-sm max-w-2xl mx-auto">
                                    <div className="border-b border-gray-100 pb-3">
                                        <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
                                            <DollarSign className="w-5 h-5 text-emerald-600" /> Overtime (OT) & OT Amount Calculation
                                        </h3>
                                        <p className="text-xs text-gray-500 mt-1">Set OT hours, OT rate per hour, and total OT amount for {date}.</p>
                                    </div>

                                    <div className="space-y-4 text-xs">
                                        <div className="grid grid-cols-2 gap-4">
                                            <div>
                                                <label className="block font-bold text-gray-700 mb-1">Check-In Time</label>
                                                <input
                                                    type="text"
                                                    value={checkInTime}
                                                    onChange={(e) => setCheckInTime(e.target.value)}
                                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-emerald-500 outline-none font-medium"
                                                    placeholder="09:00"
                                                />
                                            </div>
                                            <div>
                                                <label className="block font-bold text-gray-700 mb-1">Check-Out Time</label>
                                                <input
                                                    type="text"
                                                    value={checkOutTime}
                                                    onChange={(e) => setCheckOutTime(e.target.value)}
                                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-emerald-500 outline-none font-medium"
                                                    placeholder="18:00"
                                                />
                                            </div>
                                        </div>

                                        <div className="grid grid-cols-3 gap-3">
                                            <div>
                                                <label className="block font-bold text-gray-700 mb-1">OT Hours</label>
                                                <input
                                                    type="number"
                                                    step="0.25"
                                                    value={otHours}
                                                    onChange={(e) => {
                                                        const h = e.target.value;
                                                        setOtHours(h);
                                                        setOtAmount(calculateOtAmountValue(h, otRate));
                                                    }}
                                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-emerald-500 outline-none font-medium"
                                                />
                                                <p className="text-[10px] text-gray-500 mt-1">
                                                    0.25 = 15m (₹{((0.25 * (parseFloat(otRate) || 0))).toFixed(2)}), 0.5 = 30m, 1 = 1h
                                                </p>
                                            </div>
                                            <div>
                                                <label className="block font-bold text-gray-700 mb-1">OT Rate (₹ / hr)</label>
                                                <input
                                                    type="number"
                                                    value={otRate}
                                                    onChange={(e) => {
                                                        const r = e.target.value;
                                                        setOtRate(r);
                                                        setOtAmount(calculateOtAmountValue(otHours, r));
                                                    }}
                                                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-emerald-500 outline-none font-medium"
                                                />
                                            </div>
                                            <div>
                                                <label className="block font-bold text-gray-700 mb-1">Calculated OT Amount (₹)</label>
                                                <input
                                                    type="text"
                                                    value={`₹ ${otAmount}`}
                                                    onChange={(e) => setOtAmount(e.target.value.replace('₹ ', ''))}
                                                    className="w-full px-3 py-2 border border-emerald-300 bg-emerald-50/60 rounded-lg focus:ring-2 focus:ring-emerald-500 outline-none font-extrabold text-emerald-800 text-sm"
                                                />
                                            </div>
                                        </div>

                                        <div>
                                            <label className="block font-bold text-gray-700 mb-1">Remarks / Notes</label>
                                            <textarea
                                                value={attNotes}
                                                onChange={(e) => setAttNotes(e.target.value)}
                                                rows={2}
                                                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-emerald-500 outline-none font-medium"
                                                placeholder="Enter attendance notes..."
                                            />
                                        </div>
                                    </div>

                                    <div className="pt-3 flex justify-end gap-3">
                                        <button type="button" onClick={() => setActiveTab('overview')} className="px-4 py-2 text-xs font-semibold text-gray-600 bg-gray-100 hover:bg-gray-200 rounded-lg">Cancel</button>
                                        <button type="submit" disabled={saving} className="px-5 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg shadow-sm flex items-center gap-2">
                                            {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />} Save OT Amount & Attendance
                                        </button>
                                    </div>
                                </form>
                                )
                            )}
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
