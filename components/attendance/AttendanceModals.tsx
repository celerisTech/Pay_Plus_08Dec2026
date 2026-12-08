'use client';

import React, { useEffect, useState } from 'react';
import { format } from 'date-fns';
import { Calendar, Download, UserCheck, UserX, X } from 'lucide-react';
import { getEmployeeDisplayName } from '@/lib/utils/employeeFilter';
import {
  EmployeeItem,
  MultiplePunchItem,
  sanitizeDateTo4DigitYear,
} from '@/lib/attendance-ui-utils';

export interface PreviewPhotoData {
  src: string;
  name: string;
  empId?: string | number | null;
}

/** Full-resolution modal for viewing an employee's uncropped photo. */
export function EmployeePhotoPreviewModal({
  photo,
  onClose,
}: {
  photo: PreviewPhotoData | null;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!photo) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [photo, onClose]);

  if (!photo) return null;

  return (
    <div
      className="fixed inset-0 z-[120] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
      onClick={onClose}
    >
      <div
        className="relative max-w-[90vw] max-h-[90vh] bg-white rounded-xl overflow-hidden shadow-2xl border border-slate-200 flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex justify-between items-center gap-6 px-4 py-3 border-b border-slate-200 bg-slate-50 shrink-0">
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-slate-900 truncate">{photo.name}</h3>
            {photo.empId !== undefined && photo.empId !== null && (
              <p className="text-xs text-slate-500 font-mono">ID: {photo.empId}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full text-slate-500 hover:text-slate-900 hover:bg-slate-200 transition-colors cursor-pointer"
            title="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-4 flex items-center justify-center flex-1 overflow-auto bg-slate-100/70">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={photo.src}
            alt={photo.name}
            className="max-w-full max-h-[78vh] w-auto h-auto object-contain rounded-lg shadow-md border border-slate-200 bg-white"
          />
        </div>
      </div>
    </div>
  );
}

export interface DailySummaryData {
  overall: {
    present: EmployeeItem[];
    holiday: EmployeeItem[];
    absent: EmployeeItem[];
  };
  departments: Array<{
    deptId: string;
    deptName: string;
    present: EmployeeItem[];
    holiday: EmployeeItem[];
    absent: EmployeeItem[];
  }>;
}

export function DailySummaryReportModal({
  open,
  onClose,
  targetDate,
  dailySummary,
  overallCounts,
  onDownloadPdf,
}: {
  open: boolean;
  onClose: () => void;
  targetDate: Date;
  dailySummary: DailySummaryData | null;
  overallCounts?: { present: number; holiday: number; absent: number };
  onDownloadPdf: () => void;
}) {
  const [activeTab, setActiveTab] = useState<'overall' | 'department'>('overall');
  const [previewPhoto, setPreviewPhoto] = useState<PreviewPhotoData | null>(null);

  if (!open || !dailySummary) return null;

  const renderPhotoCard = (emp: EmployeeItem, ringColor: string, extraLabel?: string) => {
    const displayName = getEmployeeDisplayName(emp);
    const empId = emp.pr_employee_id ?? emp.pr_business_id;
    const photoSrc = emp.pr_photo
      ? String(emp.pr_photo).startsWith('data:image/')
        ? emp.pr_photo
        : `data:image/jpeg;base64,${emp.pr_photo}`
      : null;

    return (
      <div
        key={emp.id ?? emp.pr_employee_id}
        className={`border ${ringColor} rounded-xl p-3 bg-white flex flex-col items-center text-center shadow-sm hover:shadow-md transition-all duration-200`}
      >
        {photoSrc ? (
          <button
            type="button"
            onClick={() => setPreviewPhoto({ src: photoSrc, name: displayName, empId })}
            title="Click to view full photo"
            className="w-16 h-16 rounded-xl overflow-hidden mb-2 bg-white flex items-center justify-center border border-gray-200 p-0.5 cursor-pointer hover:border-blue-400 hover:scale-105 transition-all"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={photoSrc}
              alt={displayName}
              className="w-full h-full object-contain rounded-lg"
            />
          </button>
        ) : (
          <div className="w-16 h-16 rounded-xl overflow-hidden mb-2 bg-gray-100 flex items-center justify-center font-bold text-gray-500 border border-gray-100">
            {`${emp.pr_first_name?.charAt(0) || ''}${emp.pr_last_name?.charAt(0) || ''}`}
          </div>
        )}
        <span className="text-[12px] font-bold text-gray-900 block truncate w-full">
          {displayName}
        </span>
        <span className="text-[12px] text-gray-500 font-mono">
          ID: {empId}
        </span>
        {extraLabel && (
          <span className="text-[11px] font-bold text-indigo-700 mt-0.5">{extraLabel}</span>
        )}
      </div>
    );
  };

  return (
    <div className="fixed inset-0 bg-black/55 backdrop-blur-sm z-[105] flex items-center justify-center p-4 overflow-y-auto animate-fade-in">
      <div className="bg-white rounded-2xl w-full max-w-4xl max-h-[85vh] flex flex-col shadow-2xl border border-gray-100">
        <div className="px-6 py-5 border-b border-gray-100 flex items-center justify-between bg-[#F8FAFC] rounded-t-2xl">
          <div>
            <h2 className="text-xl font-black text-gray-900">Attendance Summary Report</h2>
            <p className="text-[12px] font-bold text-gray-500 mt-1">
              Date: {format(targetDate, 'dd MMMM yyyy')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 hover:bg-gray-200/60 rounded-full transition-colors text-gray-400 hover:text-gray-600"
          >
            <X className="w-6 h-6" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto flex-1 space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-green-50/60 border border-green-100 p-3 rounded-xl flex items-center justify-between">
              <div>
                <span className="text-[12px] font-black text-green-600/80 uppercase tracking-widest">
                  Present Total
                </span>
                <h3 className="text-3xl font-black text-green-700 mt-1">
                  {overallCounts?.present ?? dailySummary.overall.present.length}
                </h3>
              </div>
              <UserCheck className="w-10 h-10 text-green-500" />
            </div>
            <div className="bg-indigo-50/60 border border-indigo-100 p-3 rounded-xl flex items-center justify-between">
              <div>
                <span className="text-[12px] font-black text-indigo-600/80 uppercase tracking-widest">
                  Holiday / Off
                </span>
                <h3 className="text-3xl font-black text-indigo-700 mt-1">
                  {overallCounts?.holiday ?? dailySummary.overall.holiday.length}
                </h3>
              </div>
              <Calendar className="w-10 h-10 text-indigo-500" />
            </div>
            <div className="bg-red-50/60 border border-red-100 p-3 rounded-xl flex items-center justify-between">
              <div>
                <span className="text-[12px] font-black text-red-600/80 uppercase tracking-widest">
                  Absent Total
                </span>
                <h3 className="text-3xl font-black text-red-700 mt-1">
                  {overallCounts?.absent ?? dailySummary.overall.absent.length}
                </h3>
              </div>
              <UserX className="w-10 h-10 text-red-500" />
            </div>
          </div>

          <div className="flex border-b border-gray-100">
            <button
              type="button"
              onClick={() => setActiveTab('overall')}
              className={`py-3 px-6 text-sm font-bold border-b-2 transition-all ${
                activeTab === 'overall'
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-gray-400 hover:text-gray-600'
              }`}
            >
              Overall Employee Lists
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('department')}
              className={`py-3 px-6 text-sm font-bold border-b-2 transition-all ${
                activeTab === 'department'
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-gray-400 hover:text-gray-600'
              }`}
            >
              Department Breakdown
            </button>
          </div>

          {activeTab === 'overall' ? (
            <div className="space-y-6">
              <div className="bg-[#FAFDFB] border border-green-100/55 rounded-xl p-3">
                <h4 className="font-extrabold text-sm text-green-800 flex items-center gap-2 mb-4">
                  <div className="w-2.5 h-2.5 rounded-full bg-green-500 animate-pulse" />
                  Present Employees ({dailySummary.overall.present.length})
                </h4>
                {dailySummary.overall.present.length > 0 ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4 max-h-[400px] overflow-y-auto pr-2">
                    {dailySummary.overall.present.map((emp) =>
                      renderPhotoCard(emp, 'border-green-100/50')
                    )}
                  </div>
                ) : (
                  <p className="text-gray-400 text-[12px] italic">No employees present</p>
                )}
              </div>

              {dailySummary.overall.holiday.length > 0 && (
                <div className="bg-indigo-50/40 border border-indigo-100/70 rounded-xl p-3">
                  <h4 className="font-extrabold text-sm text-indigo-800 flex items-center gap-2 mb-4">
                    <div className="w-2.5 h-2.5 rounded-full bg-indigo-500" />
                    Holiday / Off ({dailySummary.overall.holiday.length})
                  </h4>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4 max-h-[320px] overflow-y-auto pr-2">
                    {dailySummary.overall.holiday.map((emp) =>
                      renderPhotoCard(emp, 'border-indigo-100/70', emp.status)
                    )}
                  </div>
                </div>
              )}

              <div className="bg-[#FFFDFD] border border-red-100/55 rounded-xl p-3">
                <h4 className="font-extrabold text-sm text-red-800 flex items-center gap-2 mb-4">
                  <div className="w-2.5 h-2.5 rounded-full bg-red-500" />
                  Absent Employees ({dailySummary.overall.absent.length})
                </h4>
                {dailySummary.overall.absent.length > 0 ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4 max-h-[400px] overflow-y-auto pr-2">
                    {dailySummary.overall.absent.map((emp) =>
                      renderPhotoCard(emp, 'border-red-100/50')
                    )}
                  </div>
                ) : (
                  <p className="text-gray-400 text-[12px] italic">No employees absent</p>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4 max-h-[400px] overflow-y-auto pr-2">
              {dailySummary.departments.map((dept) => (
                <div
                  key={dept.deptId}
                  className="border border-gray-100 rounded-xl overflow-hidden shadow-sm"
                >
                  <div className="bg-gray-50/80 border-b border-gray-100 px-5 py-3 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-black text-gray-700 uppercase tracking-wider">
                      {dept.deptName}
                    </span>
                    <div className="flex gap-2 text-[12px] font-bold flex-wrap">
                      <span className="text-green-700 bg-green-50 px-2.5 py-1 rounded-lg border border-green-100">
                        Present: {dept.present.length}
                      </span>
                      <span className="text-indigo-700 bg-indigo-50 px-2.5 py-1 rounded-lg border border-indigo-100">
                        Holiday/Off: {dept.holiday.length}
                      </span>
                      <span className="text-red-700 bg-red-50 px-2.5 py-1 rounded-lg border border-red-100">
                        Absent: {dept.absent.length}
                      </span>
                    </div>
                  </div>
                  <div className="p-3 grid grid-cols-1 md:grid-cols-3 gap-4 bg-white">
                    <div>
                      <p className="text-[11px] font-black text-gray-400 uppercase tracking-widest mb-2">
                        Present Names
                      </p>
                      {dept.present.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {dept.present.map((emp) => (
                            <span
                              key={emp.id ?? emp.pr_employee_id}
                              className="px-2 py-1 bg-green-50 text-green-700 border border-green-100 rounded-lg text-[12px] font-medium"
                            >
                              {getEmployeeDisplayName(emp)}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <p className="text-gray-400 text-[12px] italic">-</p>
                      )}
                    </div>
                    <div>
                      <p className="text-[11px] font-black text-gray-400 uppercase tracking-widest mb-2">
                        Holiday / Off Names
                      </p>
                      {dept.holiday.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {dept.holiday.map((emp) => (
                            <span
                              key={emp.id ?? emp.pr_employee_id}
                              className="px-2 py-1 bg-indigo-50 text-indigo-700 border border-indigo-100 rounded-lg text-[12px] font-medium"
                            >
                              {getEmployeeDisplayName(emp)}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <p className="text-gray-400 text-[12px] italic">-</p>
                      )}
                    </div>
                    <div>
                      <p className="text-[11px] font-black text-gray-400 uppercase tracking-widest mb-2">
                        Absent Names
                      </p>
                      {dept.absent.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {dept.absent.map((emp) => (
                            <span
                              key={emp.id ?? emp.pr_employee_id}
                              className="px-2 py-1 bg-red-50 text-red-700 border border-red-100 rounded-lg text-[12px] font-medium"
                            >
                              {getEmployeeDisplayName(emp)}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <p className="text-gray-400 text-[12px] italic">-</p>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-gray-100 flex items-center justify-between bg-gray-50 rounded-b-2xl">
          <span className="text-[12px] text-gray-500 font-medium">
            Total Personnel Covered:{' '}
            {dailySummary.overall.present.length +
              dailySummary.overall.holiday.length +
              dailySummary.overall.absent.length}
          </span>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2.5 bg-white border border-gray-200 text-gray-700 font-bold rounded-xl hover:bg-gray-50 transition-colors text-sm shadow-sm"
            >
              Close
            </button>
            <button
              type="button"
              onClick={onDownloadPdf}
              className="px-5 py-2.5 bg-green-600 text-white font-bold rounded-xl hover:bg-green-700 transition-colors text-sm shadow-md flex items-center gap-2"
            >
              <Download className="w-4 h-4" />
              <span>Download PDF Report</span>
            </button>
          </div>
        </div>
      </div>

      <EmployeePhotoPreviewModal
        photo={previewPhoto}
        onClose={() => setPreviewPhoto(null)}
      />
    </div>
  );
}

export function DeleteAttendanceModal({
  open,
  onClose,
  onConfirm,
  loading,
  companyName,
  startDate,
  endDate,
  onStartDateChange,
  onEndDateChange,
  employeeLabel,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  loading: boolean;
  companyName: string;
  startDate: string;
  endDate: string;
  onStartDateChange: (val: string) => void;
  onEndDateChange: (val: string) => void;
  employeeLabel: string;
}) {
  if (!open) return null;

  const isInvalidRange = !startDate || !endDate || startDate > endDate;
  const formatDisplayDate = (ymd: string): string => {
    const parts = String(ymd || '').split('-');
    return parts.length === 3 && parts[0].length === 4
      ? `${parts[2]}-${parts[1]}-${parts[0]}`
      : ymd || '-';
  };

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center z-[105] p-4">
      <div className="bg-white rounded-2xl shadow-2xl p-6 max-w-md w-full mx-4 border border-gray-100">
        <div className="flex items-center gap-3 mb-4">
          <div className="p-2 bg-red-100 rounded-full">
            <svg className="w-6 h-6 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z"
              />
            </svg>
          </div>
          <h3 className="text-lg font-bold text-gray-900">Delete Attendance Records</h3>
        </div>
        <div className="mb-4 space-y-3 text-sm text-gray-600">
          <p>Select a custom date range to permanently delete attendance records:</p>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1">From Date</label>
              <input
                type="date"
                min="1900-01-01"
                max="9999-12-31"
                value={startDate}
                onChange={(e) => onStartDateChange(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-red-500"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1">To Date</label>
              <input
                type="date"
                min="1900-01-01"
                max="9999-12-31"
                value={endDate}
                onChange={(e) => onEndDateChange(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-red-500"
              />
            </div>
          </div>
          {startDate && endDate && startDate > endDate && (
            <p className="text-xs font-semibold text-red-600">
              From Date must be on or before To Date.
            </p>
          )}
          <ul className="list-disc list-inside space-y-1 bg-red-50 rounded-lg p-3 text-red-700 text-xs">
            <li>
              <strong>Company:</strong> {companyName}
            </li>
            <li>
              <strong>Range:</strong> {formatDisplayDate(startDate)} to {formatDisplayDate(endDate)}
            </li>
            <li>
              <strong>Employee:</strong> {employeeLabel}
            </li>
          </ul>
          <p className="font-semibold text-red-600 text-xs">
            All attendance records matching this custom range will be permanently deleted. This action cannot be undone.
          </p>
        </div>
        <div className="flex justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 border border-gray-300 text-gray-700 rounded-lg font-medium hover:bg-gray-50 transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={loading || isInvalidRange}
            className="px-4 py-2.5 bg-red-600 text-white rounded-lg font-medium hover:bg-red-700 transition-colors disabled:opacity-50 flex items-center gap-2"
          >
            {loading ? 'Deleting...' : 'Yes, Delete'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function MultiplePunchesModal({
  open,
  onClose,
  loading,
  rows,
  search,
  onSearchChange,
  startDate,
  endDate,
  onStartDateChange,
  onEndDateChange,
  onApplyFilters,
  onExportExcel,
}: {
  open: boolean;
  onClose: () => void;
  loading: boolean;
  rows: MultiplePunchItem[];
  search: string;
  onSearchChange: (val: string) => void;
  startDate: string;
  endDate: string;
  onStartDateChange: (val: string) => void;
  onEndDateChange: (val: string) => void;
  onApplyFilters: () => void;
  onExportExcel: () => void;
}) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center z-[105] p-4">
      <div className="bg-white rounded-2xl shadow-2xl p-6 max-w-4xl w-full mx-auto flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between border-b pb-4 mb-4 gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-blue-100 rounded-full">
              <svg className="w-6 h-6 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
                />
              </svg>
            </div>
            <div>
              <h3 className="text-lg font-bold text-gray-900">Biometric Multiple Punch Report</h3>
              <p className="text-xs text-gray-500">
                Showing records with &gt; 2 punches for date range {startDate} to {endDate}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onExportExcel}
            className="px-3 py-1.5 bg-green-600 text-white rounded-lg text-sm font-semibold hover:bg-green-700 transition-colors flex items-center gap-1.5"
          >
            <Download className="w-4 h-4" />
            <span>Export Excel</span>
          </button>
        </div>

        <div className="flex flex-col md:flex-row gap-4 mb-4 items-end bg-gray-50 p-4 rounded-xl border border-gray-100">
          <div className="flex-1 w-full">
            <label className="block text-xs font-semibold text-gray-600 uppercase mb-1">
              Search Records
            </label>
            <input
              type="text"
              placeholder="Search by Employee Name, ID, or Date..."
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              className="w-full px-4 py-2 border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white"
            />
          </div>
          <div className="w-full md:w-auto">
            <label className="block text-xs font-semibold text-gray-600 uppercase mb-1">
              Start Date
            </label>
            <input
              type="date"
              min="1900-01-01"
              max="9999-12-31"
              value={startDate}
              onChange={(e) => onStartDateChange(sanitizeDateTo4DigitYear(e.target.value))}
              className="w-full px-3 py-2 border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white"
            />
          </div>
          <div className="w-full md:w-auto">
            <label className="block text-xs font-semibold text-gray-600 uppercase mb-1">
              End Date
            </label>
            <input
              type="date"
              min="1900-01-01"
              max="9999-12-31"
              value={endDate}
              onChange={(e) => onEndDateChange(sanitizeDateTo4DigitYear(e.target.value))}
              className="w-full px-3 py-2 border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white"
            />
          </div>
          <button
            type="button"
            onClick={onApplyFilters}
            className="w-full md:w-auto px-5 py-2 bg-blue-600 text-white rounded-xl text-sm font-semibold hover:bg-blue-700 transition-colors shadow-sm cursor-pointer"
          >
            Apply Filters
          </button>
        </div>

        <div className="overflow-y-auto flex-1 border rounded-xl">
          {loading ? (
            <div className="flex items-center justify-center p-12">
              <div className="w-8 h-8 border-4 border-blue-100 border-t-blue-600 rounded-full animate-spin" />
              <span className="ml-3 text-sm text-gray-500 font-medium">Loading report...</span>
            </div>
          ) : rows.length === 0 ? (
            <div className="text-center p-12 text-gray-500">No multiple punches found.</div>
          ) : (
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-50 sticky top-0">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                    Employee ID
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                    Name
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                    Date
                  </th>
                  <th className="px-6 py-3 text-center text-xs font-semibold text-gray-600 uppercase tracking-wider">
                    Punch Count
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                    Punch Times
                  </th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200">
                {rows.map((row, idx) => (
                  <tr key={idx} className="hover:bg-gray-50 transition-colors">
                    <td className="px-6 py-4 whitespace-nowrap text-sm font-semibold text-gray-900">
                      {row.pr_employee_id}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-700">
                      {getEmployeeDisplayName(row, `Emp #${row.pr_employee_id}`)}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                      {row.punch_date
                        ? new Date(row.punch_date).toLocaleDateString('en-US', {
                            weekday: 'short',
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric',
                          })
                        : '-'}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-center font-bold text-blue-700">
                      <span className="px-2.5 py-0.5 rounded-full bg-blue-50 border border-blue-200 text-xs">
                        {row.punch_count}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-sm leading-normal">
                      <div className="flex flex-wrap gap-1.5">
                        {(() => {
                          const allPunchTimes = row.punches ? String(row.punches).split(', ') : [];
                          const totalCount = allPunchTimes.length;
                          return allPunchTimes.map((time: string, i: number) => {
                            const match = time.match(/\(([^)]+)\)/);
                            const direction = match ? match[1].toUpperCase() : null;
                            const cleanTime = time
                              .replace(/\([^)]+\)/g, '')
                              .replace(/(AM|PM|am|pm)/gi, '')
                              .trim();

                            let label = direction && direction !== '0' ? direction : null;
                            let badgeStyle = 'bg-blue-50 text-blue-700 border-blue-200';

                            if (label === 'I') label = 'IN';
                            else if (label === 'O') label = 'OUT';
                            else if (label === 'BO' || label === 'BI') {
                              badgeStyle = 'bg-indigo-50 text-indigo-700 border-indigo-200';
                            } else if (label === 'BFO') {
                              badgeStyle = 'bg-yellow-50 text-yellow-700 border-yellow-200';
                            } else if (label === 'BFI') {
                              badgeStyle = 'bg-emerald-50 text-emerald-700 border-emerald-200';
                            } else if (label === 'LO') {
                              badgeStyle = 'bg-purple-50 text-purple-700 border-purple-200';
                            } else if (label === 'LI') {
                              badgeStyle = 'bg-teal-50 text-teal-700 border-teal-200';
                            } else if (!label) {
                              const isIN = i === 0 || (i !== totalCount - 1 && i % 2 === 0);
                              label = isIN ? 'IN' : 'OUT';
                            }

                            return (
                              <span
                                key={i}
                                className={`inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold border ${badgeStyle}`}
                              >
                                {cleanTime}{' '}
                                <span className="ml-1 opacity-90 text-[10px] font-bold uppercase tracking-wider">
                                  {label}
                                </span>
                              </span>
                            );
                          });
                        })()}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="flex justify-end mt-4 pt-4 border-t">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg font-medium transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
