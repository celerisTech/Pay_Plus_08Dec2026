'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import AttendanceHeader from '@/components/AttendanceHeader';
import { eachDayOfInterval, format } from 'date-fns';
import { useModal } from '@/components/ModalProvider';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from "@/app/utils/authHelper";
import { matchesEmployeeFilter, getEmployeeDisplayName } from '@/lib/utils/employeeFilter';
import {
    HolidayMasterLike,
    fetchCompanyHolidaysForRange,
    findApplicableHolidayForEmployee,
    holidayStatusAndDetail,
    normalizeHolidayDateStr,
    isAutoSundayWeekOffForDate,
} from '@/lib/holiday-utils';

interface Company {
    pr_company_id: number;
    pr_company_name: string;
    pr_full_day_hours?: number | string;
    pr_auto_sunday_week_off?: number | boolean;
    pr_auto_sunday_week_off_until?: string | null;
    pr_auto_sunday_week_off_history?: string | null;
}

interface Employee {
    id: number;
    pr_employee_id: number;
    pr_first_name: string;
    pr_last_name: string;
    pr_employee_code: string;
    pr_department_id?: number | null;
    effective_department_id?: number | null;
    pr_subcategory_id?: number | null;
    pr_designation_id?: number | null;
    pr_designation_name?: string;
    pr_department_name?: string;
    pr_subcategory_name?: string;
}

interface CellState {
    status: string;
    checkIn: string;
    checkOut: string;
    otHours: string;
}

const statusOptions = [
    { value: 'PRESENT', label: 'Present', short: 'P' },
    { value: 'ABSENT', label: 'Absent', short: 'A' },
    { value: 'HALF_DAY', label: 'Half Day', short: 'HD' },
    { value: 'WEEK_OFF', label: 'Weekly Off', short: 'W' },
    { value: 'HOLIDAY', label: 'Holiday', short: 'H' },
];

export default function AttendanceEntireCompanyPage() {
    const { hasPermission } = usePermissions();
    const { showAlert } = useModal();

    /* ── company / filter states ── */
    const [companies, setCompanies] = useState<Company[]>([]);
    const [selectedCompanyId, setSelectedCompanyId] = useState<string>('');
    const [departments, setDepartments] = useState<any[]>([]);
    const [selectedDepartmentId, setSelectedDepartmentId] = useState<string>('');
    const [subdepartments, setSubdepartments] = useState<any[]>([]);
    const [selectedSubdepartmentId, setSelectedSubdepartmentId] = useState<string>('');
    const [designations, setDesignations] = useState<any[]>([]);
    const [selectedDesignationId, setSelectedDesignationId] = useState<string>('');

    const [employees, setEmployees] = useState<Employee[]>([]);
    const [searchTerm, setSearchTerm] = useState<string>('');

    /* ── date range ── */
    const today = format(new Date(), 'yyyy-MM-dd');
    const [fromDate, setFromDate] = useState<string>(today);
    const [toDate, setToDate] = useState<string>(today);

    /* ── attendance editing ── */
    const [attendanceMap, setAttendanceMap] = useState<Record<string, CellState>>({});
    const [companyHolidays, setCompanyHolidays] = useState<HolidayMasterLike[]>([]);
    const [dirtyKeys, setDirtyKeys] = useState<Record<string, boolean>>({});
    const [loadingAttendance, setLoadingAttendance] = useState<boolean>(false);
    const [saving, setSaving] = useState<boolean>(false);
    const [fullDayHours, setFullDayHours] = useState<number>(0);

    /* ── bulk selection ── */
    const [checkedKeys, setCheckedKeys] = useState<Set<string>>(new Set());

    /* ── bulk action values ── */
    const [bulkStatus, setBulkStatus] = useState<string>('PRESENT');
    const [bulkCheckIn, setBulkCheckIn] = useState<string>('09:00');
    const [bulkCheckOut, setBulkCheckOut] = useState<string>('18:00');
    const [bulkOT, setBulkOT] = useState<string>('0');
    const [otCalcMode, setOtCalcMode] = useState<'separate' | 'included'>('separate');

    const calculateOtFromTimes = (inTimeStr: string, outTimeStr: string, shiftHrs: number) => {
        if (!inTimeStr || !outTimeStr) return '0';
        const [inH, inM] = inTimeStr.split(':').map(Number);
        const [outH, outM] = outTimeStr.split(':').map(Number);
        if (isNaN(inH) || isNaN(inM) || isNaN(outH) || isNaN(outM)) return '0';
        let inMins = inH * 60 + inM;
        let outMins = outH * 60 + outM;
        if (outMins < inMins) outMins += 24 * 60;

        const totalHrs = (outMins - inMins) / 60;
        const ot = Math.max(0, totalHrs - shiftHrs);
        return ot > 0 ? (Math.round(ot * 100) / 100).toFixed(2) : '0';
    };

    const selectedCompany = useMemo(
        () => companies.find(c => String(c.pr_company_id) === String(selectedCompanyId)),
        [companies, selectedCompanyId]
    );

    const deptNameById = useMemo(() => {
        const map = new Map<string, string>();
        departments.forEach((d: any) => {
            if (d.pr_department_id != null && d.pr_department_name) {
                map.set(String(d.pr_department_id), String(d.pr_department_name));
            }
        });
        return map;
    }, [departments]);

    const getDefaultCellForEmployeeDate = useCallback((emp: Employee, dateStr: string): CellState => {
        const deptId = emp.effective_department_id || emp.pr_department_id;
        const empDeptName = emp.pr_department_name || (deptId != null ? deptNameById.get(String(deptId)) : undefined) || null;
        const matchedHoliday = findApplicableHolidayForEmployee(companyHolidays, dateStr, empDeptName);
        if (matchedHoliday) {
            return {
                status: holidayStatusAndDetail(matchedHoliday.pr_holiday_name).status,
                checkIn: '',
                checkOut: '',
                otHours: '0',
            };
        }
        const dt = new Date(`${dateStr}T00:00:00`);
        if (!Number.isNaN(dt.getTime()) && dt.getDay() === 0 && isAutoSundayWeekOffForDate(selectedCompany, dateStr)) {
            return { status: 'WEEK_OFF', checkIn: '', checkOut: '', otHours: '0' };
        }
        return { status: 'PRESENT', checkIn: '', checkOut: '', otHours: '0' };
    }, [companyHolidays, deptNameById, selectedCompany]);

    const getEffectiveCell = useCallback((emp: Employee, dateStr: string, key: string): CellState => {
        const stored = attendanceMap[key] || attendanceMap[`${emp.pr_employee_id}_${dateStr}`];
        if (stored) {
            const st = String(stored.status || '').toUpperCase();
            if (!dirtyKeys[key] && !stored.checkIn && !stored.checkOut && ['ABSENT', 'MISSING', 'NOT_RECORDED', ''].includes(st)) {
                const defaultCell = getDefaultCellForEmployeeDate(emp, dateStr);
                if (defaultCell.status === 'HOLIDAY' || defaultCell.status === 'WEEK_OFF') {
                    return defaultCell;
                }
            }
            return stored;
        }
        return getDefaultCellForEmployeeDate(emp, dateStr);
    }, [attendanceMap, dirtyKeys, getDefaultCellForEmployeeDate]);

    /* ────────────────────────── load companies ────────────────────────── */
    useEffect(() => {
        (async () => {
            try {
                const res = await authenticatedFetch('/api/company');
                const data = await res.json();
                if (res.ok && data.data?.length) {
                    setCompanies(data.data);
                    setSelectedCompanyId(String(data.data[0].pr_company_id));
                    if (data.data[0].pr_full_day_hours)
                        setFullDayHours(parseFloat(data.data[0].pr_full_day_hours));
                }
            } catch (err) { console.error(err); }
        })();
    }, []);

    /* ────────────────────────── load filters on company change ────────────────────────── */
    useEffect(() => {
        if (!selectedCompanyId) return;
        const cid = parseInt(selectedCompanyId);

        authenticatedFetch(`/api/department?companyId=${cid}`)
            .then(r => r.json()).then(d => { if (d.success) setDepartments(d.data || []); });

        authenticatedFetch(`/api/designation?companyId=${cid}`)
            .then(r => r.json()).then(d => { if (d.success) setDesignations(d.data || []); });

        authenticatedFetch(`/api/employee?company_id=${cid}`)
            .then(r => r.json()).then(d => { if (d.success) setEmployees(d.data || []); });

        setSelectedDepartmentId('');
        setSelectedSubdepartmentId('');
        setSelectedDesignationId('');
        setAttendanceMap({});
        setCompanyHolidays([]);
        setDirtyKeys({});
    }, [selectedCompanyId]);

    /* ────────────────────────── subdepartments ────────────────────────── */
    useEffect(() => {
        if (selectedDepartmentId) {
            authenticatedFetch(`/api/department-subcategory?departmentId=${selectedDepartmentId}`)
                .then(r => r.json()).then(d => { if (d.success) setSubdepartments(d.data || []); });
        } else {
            setSubdepartments([]);
        }
        setSelectedSubdepartmentId('');
    }, [selectedDepartmentId]);

    /* ────────────────────────── compute date array ────────────────────────── */
    const dateRange = useMemo(() => {
        if (!fromDate || !toDate) return [];
        const start = new Date(`${fromDate}T00:00:00`);
        const end = new Date(`${toDate}T00:00:00`);
        if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return [];
        return eachDayOfInterval({ start, end }).map(d => format(d, 'yyyy-MM-dd'));
    }, [fromDate, toDate]);

    /* ────────────────────────── fetch existing attendance ────────────────────────── */
    const fetchExistingAttendance = useCallback(async () => {
        if (!selectedCompanyId || dateRange.length === 0) return;
        setLoadingAttendance(true);
        try {
            const [res, holidaysList] = await Promise.all([
                authenticatedFetch(
                    `/api/attendance?companyId=${selectedCompanyId}&startDate=${dateRange[0]}&endDate=${dateRange[dateRange.length - 1]}`
                ),
                fetchCompanyHolidaysForRange(
                    authenticatedFetch,
                    selectedCompanyId,
                    dateRange[0],
                    dateRange[dateRange.length - 1]
                ),
            ]);
            setCompanyHolidays(holidaysList);
            const data = await res.json();
            if (res.ok && data.success && Array.isArray(data.data)) {
                const map: Record<string, CellState> = {};
                data.data.forEach((rec: any) => {
                    const recDate = normalizeHolidayDateStr(rec.date);
                    if (!recDate) return;
                    const cellState: CellState = {
                        status: rec.status || 'PRESENT',
                        checkIn: rec.checkIn ? String(rec.checkIn).substring(0, 5) : '',
                        checkOut: rec.checkOut ? String(rec.checkOut).substring(0, 5) : '',
                        otHours: rec.otHours != null ? String(rec.otHours) : '0',
                    };
                    if (rec.pr_employee_id != null) {
                        map[`${rec.pr_employee_id}_${recDate}`] = cellState;
                    }
                    if (rec.id != null) {
                        map[`${rec.id}_${recDate}`] = cellState;
                    }
                    if (rec.pr_business_id != null) {
                        map[`${rec.pr_business_id}_${recDate}`] = cellState;
                    }
                });
                setAttendanceMap(map);
                setDirtyKeys({});
                setCheckedKeys(new Set());
            }
        } catch (err) { console.error(err); }
        finally { setLoadingAttendance(false); }
    }, [selectedCompanyId, dateRange]);

    useEffect(() => { fetchExistingAttendance(); }, [fetchExistingAttendance]);

    /* ────────────────────────── filtered employees ────────────────────────── */
    const filteredEmployees = useMemo(() => {
        return employees.filter(emp => {
            const matchSearch = matchesEmployeeFilter(emp, searchTerm);
            const matchDept = !selectedDepartmentId || String(emp.effective_department_id || emp.pr_department_id) === selectedDepartmentId;
            const matchSub = !selectedSubdepartmentId || String(emp.pr_subcategory_id) === selectedSubdepartmentId;
            const matchDesig = !selectedDesignationId || String(emp.pr_designation_id) === selectedDesignationId;
            return matchSearch && matchDept && matchSub && matchDesig;
        });
    }, [employees, searchTerm, selectedDepartmentId, selectedSubdepartmentId, selectedDesignationId]);

    /* ────────────────────────── flat rows: employee × date ────────────────────────── */
    const rows = useMemo(() => {
        const result: { emp: Employee; date: string; key: string }[] = [];
        filteredEmployees.forEach(emp => {
            dateRange.forEach(date => {
                result.push({ emp, date, key: `${emp.id}_${date}` });
            });
        });
        return result;
    }, [filteredEmployees, dateRange]);

    /* ────────────────────────── update cell ────────────────────────── */
    const updateCell = (key: string, updates: Partial<CellState>, emp?: Employee, date?: string) => {
        const current = attendanceMap[key] ||
            (emp && date ? getEffectiveCell(emp, date, key) : { status: 'PRESENT', checkIn: '', checkOut: '', otHours: '0' });
        const updated = { ...current, ...updates };

        if (updates.status === 'ABSENT' || updates.status === 'WEEK_OFF' || updates.status === 'HOLIDAY') {
            updated.checkIn = '';
            updated.checkOut = '';
            updated.otHours = '0';
        } else if (otCalcMode === 'included' && (updates.checkIn !== undefined || updates.checkOut !== undefined)) {
            updated.otHours = calculateOtFromTimes(updated.checkIn, updated.checkOut, fullDayHours );
        }

        setAttendanceMap(prev => ({ ...prev, [key]: updated }));
        setDirtyKeys(prev => ({ ...prev, [key]: true }));
    };

    /* ────────────────────────── bulk apply ────────────────────────── */
    const handleBulkApply = () => {
        if (checkedKeys.size === 0) {
            showAlert('Select at least one row using the checkboxes.', 'error');
            return;
        }
        const rowByKey = new Map(rows.map(r => [r.key, r]));
        checkedKeys.forEach(key => {
            const inTimeVal = bulkCheckIn;
            const outTimeVal = bulkCheckOut;
            let otVal = bulkOT;

            if (otCalcMode === 'included') {
                otVal = calculateOtFromTimes(inTimeVal, outTimeVal, fullDayHours );
            }

            const meta = rowByKey.get(key);
            updateCell(key, {
                checkIn: inTimeVal,
                checkOut: outTimeVal,
                otHours: otVal,
            }, meta?.emp, meta?.date);
        });
        showAlert(`Applied to ${checkedKeys.size} row(s)!`, 'success');
    };

    /* ────────────────────────── select / deselect all ────────────────────────── */
    const allChecked = rows.length > 0 && checkedKeys.size === rows.length;
    const toggleAll = () => {
        if (allChecked) {
            setCheckedKeys(new Set());
        } else {
            setCheckedKeys(new Set(rows.map(r => r.key)));
        }
    };
    const toggleKey = (key: string) => {
        setCheckedKeys(prev => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key); else next.add(key);
            return next;
        });
    };

    /* ────────────────────────── save ────────────────────────── */
    const handleSave = async () => {
        const modified = Object.keys(dirtyKeys).filter(k => dirtyKeys[k]);
        if (modified.length === 0) {
            showAlert('No unsaved changes.', 'info');
            return;
        }

        setSaving(true);
        let ok = 0, fail = 0;

        for (const key of modified) {
            const [empId, date] = key.split('_');
            const cell = attendanceMap[key];
            if (!cell) continue;

            try {
                const payload: any = {
                    pr_employee_id: parseInt(empId),
                    pr_company_id: parseInt(selectedCompanyId),
                    attendance_date: date,
                    full_day_hours: fullDayHours,
                    notes: 'Entire Company Attendance Entry',
                };

                if (cell.status && cell.status !== 'PRESENT') {
                    payload.status = cell.status;
                }

                if (cell.checkIn || cell.checkOut) {
                    payload.check_in_time = cell.checkIn ? `${cell.checkIn}:00` : null;
                    payload.check_out_time = cell.checkOut ? `${cell.checkOut}:00` : null;
                    payload.sessions = [{ check_in_time: payload.check_in_time, check_out_time: payload.check_out_time }];
                }

                const rawOt = otCalcMode === 'included'
                    ? calculateOtFromTimes(cell.checkIn, cell.checkOut, fullDayHours )
                    : cell.otHours;

                let numOt = parseFloat(rawOt) || 0;
                if (numOt > 12 && numOt <= 720) {
                    numOt = numOt / 60;
                }
                if (numOt > 0) {
                    payload.manual_ot_hours = Math.round(numOt * 100) / 100;
                }

                const res = await authenticatedFetch('/api/attendance_manual_entry', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                });
                if (res.ok) { ok++; setDirtyKeys(prev => ({ ...prev, [key]: false })); }
                else fail++;
            } catch { fail++; }
        }

        setSaving(false);
        if (fail === 0) {
            showAlert(`Saved ${ok} attendance entries!`, 'success');
            fetchExistingAttendance();
        } else {
            showAlert(`Saved ${ok}, failed ${fail}.`, 'error');
        }
    };

    /* ────────────────────────── permission guard ────────────────────────── */
    if (!hasPermission('ATTENDANCE', 'view')) {
        return (
            <div className="flex items-center justify-center h-full bg-slate-50">
                <div className="text-center p-8 bg-white rounded-xl shadow-sm border border-gray-100 max-w-md">
                    <h2 className="text-xl font-bold text-gray-800 mb-2">Access Denied</h2>
                    <p className="text-gray-600">You do not have permission to manage attendance.</p>
                </div>
            </div>
        );
    }

    /* ────────────────────────── render ────────────────────────── */
    return (
        <div className="h-full bg-slate-50/60 p-3 flex flex-col overflow-hidden">
            <AttendanceHeader activeTab="entire-company" />

            <div className="w-full flex-1 flex flex-col overflow-hidden bg-white rounded-xl border border-gray-200/80 shadow-sm p-4">

                {/* ─── FILTER ROW ─── */}
                <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3 mb-4 items-end bg-gray-50/70 p-4 rounded-xl border border-gray-200">
                    <div>
                        <label className="block text-[11px] font-semibold text-gray-600 mb-1">Department</label>
                        <select value={selectedDepartmentId} onChange={e => setSelectedDepartmentId(e.target.value)}
                            className="w-full px-2.5 py-1.5 border border-gray-300 rounded-lg text-sm bg-white outline-none focus:ring-2 focus:ring-blue-500">
                            <option value="">All Departments</option>
                            {departments.map(d => <option key={d.pr_department_id} value={d.pr_department_id}>{d.pr_department_name}</option>)}
                        </select>
                    </div>
                    <div>
                        <label className="block text-[11px] font-semibold text-gray-600 mb-1">Sub Department</label>
                        <select value={selectedSubdepartmentId} onChange={e => setSelectedSubdepartmentId(e.target.value)}
                            disabled={!selectedDepartmentId}
                            className="w-full px-2.5 py-1.5 border border-gray-300 rounded-lg text-sm bg-white outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-100">
                            <option value="">All Sub-Depts</option>
                            {subdepartments.map(s => <option key={s.pr_subcategory_id} value={s.pr_subcategory_id}>{s.pr_subcategory_name}</option>)}
                        </select>
                    </div>
                    <div>
                        <label className="block text-[11px] font-semibold text-gray-600 mb-1">Designation</label>
                        <select value={selectedDesignationId} onChange={e => setSelectedDesignationId(e.target.value)}
                            className="w-full px-2.5 py-1.5 border border-gray-300 rounded-lg text-sm bg-white outline-none focus:ring-2 focus:ring-blue-500">
                            <option value="">All Designations</option>
                            {designations.map(dg => <option key={dg.pr_designation_id} value={dg.pr_designation_id}>{dg.pr_designation_name}</option>)}
                        </select>
                    </div>
                    <div>
                        <label className="block text-[11px] font-semibold text-gray-600 mb-1">From Date</label>
                        <input type="date" min="1900-01-01" max="9999-12-31" value={fromDate} onChange={e => setFromDate(e.target.value)}
                            className="w-full px-2.5 py-1.5 border border-gray-300 rounded-lg text-sm outline-none focus:ring-2 focus:ring-blue-500" />
                    </div>
                    <div>
                        <label className="block text-[11px] font-semibold text-gray-600 mb-1">To Date</label>
                        <input type="date" min="1900-01-01" max="9999-12-31" value={toDate} onChange={e => setToDate(e.target.value)}
                            className="w-full px-2.5 py-1.5 border border-gray-300 rounded-lg text-sm outline-none focus:ring-2 focus:ring-blue-500" />
                    </div>
                    <div>
                        <label className="block text-[11px] font-semibold text-gray-600 mb-1">Search</label>
                        <input type="text" placeholder="Name, ID, code…" value={searchTerm} onChange={e => setSearchTerm(e.target.value)}
                            className="w-full px-2.5 py-1.5 border border-gray-300 rounded-lg text-sm outline-none focus:ring-2 focus:ring-blue-500" />
                    </div>
                </div>

                {/* ─── BULK ACTION BAR ─── */}
                <div className="mb-4 p-3 bg-blue-50/50 rounded-xl border border-blue-100 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold text-blue-800">Bulk Apply ({checkedKeys.size} rows):</span>
                        
                        {/* OT Mode Toggle */}
                        <div className="flex items-center bg-white p-0.5 rounded border border-blue-300 text-[11px] font-bold">
                            <button
                                type="button"
                                onClick={() => setOtCalcMode('separate')}
                                className={`px-2 py-0.5 rounded transition-all cursor-pointer ${otCalcMode === 'separate' ? 'bg-blue-600 text-white' : 'text-gray-600 hover:bg-gray-100'}`}
                                title="OT entered separately"
                            >
                                Separate OT
                            </button>
                            <button
                                type="button"
                                onClick={() => setOtCalcMode('included')}
                                className={`px-2 py-0.5 rounded transition-all cursor-pointer ${otCalcMode === 'included' ? 'bg-blue-600 text-white' : 'text-gray-600 hover:bg-gray-100'}`}
                                title="OT included in punch timestamps (Auto-calculate)"
                            >
                                OT in Punch
                            </button>
                        </div>

                        <div className="flex items-center gap-1">
                            <span className="text-[10px] text-gray-500 font-semibold">In:</span>
                            <input type="time" value={bulkCheckIn} onChange={e => {
                                const inT = e.target.value;
                                setBulkCheckIn(inT);
                                if (otCalcMode === 'included' && inT && bulkCheckOut) {
                                    setBulkOT(calculateOtFromTimes(inT, bulkCheckOut, fullDayHours ));
                                }
                            }}
                                className="px-1.5 py-0.5 border border-blue-300 rounded text-xs focus:outline-none w-[90px]" />
                        </div>
                        <div className="flex items-center gap-1">
                            <span className="text-[10px] text-gray-500 font-semibold">Out:</span>
                            <input type="time" value={bulkCheckOut} onChange={e => {
                                const outT = e.target.value;
                                setBulkCheckOut(outT);
                                if (otCalcMode === 'included' && bulkCheckIn && outT) {
                                    setBulkOT(calculateOtFromTimes(bulkCheckIn, outT, fullDayHours));
                                }
                            }}
                                className="px-1.5 py-0.5 border border-blue-300 rounded text-xs focus:outline-none w-[90px]" />
                        </div>
                        <div className="flex items-center gap-1">
                            <span className="text-[10px] text-gray-500 font-semibold">{otCalcMode === 'included' ? 'Auto OT:' : 'OT:'}</span>
                            <input type="number" min="0" step="0.25" value={bulkOT} onChange={e => setBulkOT(e.target.value)}
                                readOnly={otCalcMode === 'included'}
                                className={`px-1.5 py-0.5 border border-blue-300 rounded text-xs focus:outline-none w-[60px] font-bold ${otCalcMode === 'included' ? 'bg-blue-100/60 text-blue-900 cursor-not-allowed' : ''}`} />
                        </div>
                    </div>
                    <div className="flex items-center gap-2">
                        <button onClick={handleBulkApply}
                            className="px-4 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded text-xs font-bold transition-all shadow">
                            Apply to Checked
                        </button>
                        <button onClick={handleSave} disabled={saving}
                            className="px-4 py-1 bg-green-600 hover:bg-green-700 text-white rounded text-xs font-bold transition-all shadow flex items-center gap-1 disabled:opacity-50">
                            {saving ? 'Saving…' : 'Save Attendance'}
                            {!saving && <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" /></svg>}
                        </button>
                    </div>
                </div>

                {/* ─── MAIN TABLE ─── */}
                <div className="flex-1 overflow-auto rounded-xl border border-gray-200">
                    {loadingAttendance ? (
                        <div className="flex flex-col items-center justify-center h-full p-8 text-gray-500 italic">
                            <div className="w-10 h-10 border-4 border-blue-100 border-t-blue-600 rounded-full animate-spin mb-3"></div>
                            Loading attendance data…
                        </div>
                    ) : rows.length === 0 ? (
                        <div className="p-12 text-center text-gray-500 italic">
                            {filteredEmployees.length === 0
                                ? 'No employees match the selected filters.'
                                : 'Select a valid date range to load the attendance sheet.'}
                        </div>
                    ) : (
                        <table className="w-full text-sm text-left border-collapse">
                            <thead className="border-b border-gray-200 text-xs font-bold text-gray-600 uppercase tracking-wider sticky top-0 bg-gray-50 z-10">
                                <tr>
                                    <th className="px-3 py-3 w-10 text-center">
                                        <input type="checkbox" checked={allChecked} onChange={toggleAll}
                                            className="w-4 h-4 rounded text-blue-600 cursor-pointer" />
                                    </th>
                                    <th className="px-3 py-3">Date</th>
                                    <th className="px-3 py-3">Employee</th>
                                    <th className="px-3 py-3">Dept/Desig/Sub-Desig</th>
                                    <th className="px-3 py-3 text-center">Status</th>
                                    <th className="px-3 py-3 text-center">Check-In</th>
                                    <th className="px-3 py-3 text-center">Check-Out</th>
                                    <th className="px-3 py-3 text-center">OT (hrs)</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-100">
                                {rows.map(({ emp, date, key }) => {
                                    const cell = getEffectiveCell(emp, date, key);
                                    const isDirty = dirtyKeys[key];
                                    const noTime = cell.status === 'ABSENT' || cell.status === 'WEEK_OFF' || cell.status === 'HOLIDAY';

                                    return (
                                        <tr key={key} className={`hover:bg-slate-50 transition-colors ${isDirty ? 'bg-amber-50/40' : ''}`}>
                                            <td className="px-3 py-2.5 text-center">
                                                <input type="checkbox" checked={checkedKeys.has(key)} onChange={() => toggleKey(key)}
                                                    className="w-4 h-4 rounded text-blue-600 cursor-pointer" />
                                            </td>
                                            <td className="px-3 py-2.5">
                                                <div className="font-semibold text-gray-800 text-xs">{format(new Date(`${date}T00:00:00`), 'dd MMM yyyy')}</div>
                                                <div className="text-[10px] text-gray-400 font-medium">{format(new Date(`${date}T00:00:00`), 'EEEE')}</div>
                                            </td>
                                            <td className="px-3 py-2.5">
                                                <div className="font-bold text-gray-900">{getEmployeeDisplayName(emp)}</div>
                                                <div className="text-[10px] text-gray-500 font-mono">ID: {emp.pr_employee_id}</div>
                                            </td>
                                            <td className="px-3 py-2.5">
                                                <div className="text-xs font-semibold text-gray-700">
                                                    {emp.pr_department_name || '-'}
                                                    {emp.pr_subcategory_name && ` / ${emp.pr_subcategory_name}`}
                                                </div>
                                                <div className="text-[10px] text-gray-500 font-medium">{emp.pr_designation_name || '-'}</div>
                                            </td>
                                            <td className="px-3 py-2.5 text-center">
                                                <select value={cell.status} onChange={e => updateCell(key, { status: e.target.value }, emp, date)}
                                                    className="px-2 py-1 border border-gray-300 rounded bg-white text-xs outline-none font-medium">
                                                    {statusOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                                                </select>
                                            </td>
                                            <td className="px-3 py-2.5 text-center">
                                                <input type="time" value={cell.checkIn}
                                                    onChange={e => updateCell(key, { checkIn: e.target.value }, emp, date)}
                                                    disabled={noTime}
                                                    className="px-2 py-1 border border-gray-300 rounded text-xs bg-white outline-none disabled:bg-gray-100 disabled:text-gray-400 w-[95px]" />
                                            </td>
                                            <td className="px-3 py-2.5 text-center">
                                                <input type="time" value={cell.checkOut}
                                                    onChange={e => updateCell(key, { checkOut: e.target.value }, emp, date)}
                                                    disabled={noTime}
                                                    className="px-2 py-1 border border-gray-300 rounded text-xs bg-white outline-none disabled:bg-gray-100 disabled:text-gray-400 w-[95px]" />
                                            </td>
                                            <td className="px-3 py-2.5 text-center">
                                                {(() => {
                                                    const rowOt = otCalcMode === 'included'
                                                        ? calculateOtFromTimes(cell.checkIn, cell.checkOut, fullDayHours )
                                                        : cell.otHours;
                                                    return (
                                                        <input type="number" min="0" step="0.25" value={rowOt}
                                                            onChange={e => updateCell(key, { otHours: e.target.value }, emp, date)}
                                                            disabled={noTime}
                                                            readOnly={otCalcMode === 'included'}
                                                            className={`px-2 py-1 border rounded text-xs outline-none disabled:bg-gray-100 disabled:text-gray-400 w-[65px] text-center font-bold ${
                                                                otCalcMode === 'included'
                                                                    ? 'bg-blue-50 border-blue-300 text-blue-900 cursor-not-allowed'
                                                                    : 'bg-white border-gray-300 text-gray-800'
                                                            }`} />
                                                    );
                                                })()}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    )}
                </div>

                {/* ─── FOOTER INFO ─── */}
                <div className="mt-3 flex flex-wrap gap-4 items-center justify-between bg-slate-50 px-4 py-2 rounded-lg border border-gray-200">
                    <div className="text-xs font-semibold text-gray-500">
                        {filteredEmployees.length} employee(s) × {dateRange.length} day(s) = {rows.length} row(s).
                        {Object.values(dirtyKeys).filter(Boolean).length > 0 &&
                            <span className="text-amber-600 ml-2">● {Object.values(dirtyKeys).filter(Boolean).length} unsaved change(s)</span>}
                    </div>
                    <div className="flex flex-wrap gap-3 items-center text-[11px]">
                        {statusOptions.map(o => (
                            <span key={o.value} className="text-gray-600 font-medium">{o.short} = {o.label}</span>
                        ))}
                    </div>
                </div>
            </div>
        </div>
    );
}
