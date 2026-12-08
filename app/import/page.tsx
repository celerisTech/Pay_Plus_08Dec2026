'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { useModal } from '@/components/ModalProvider';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { loadXlsx } from '@/lib/lazy-export-libs';
import { EMPLOYEE_TEMPLATE_HEADERS } from '@/lib/utils/excelEmployeeParser';
import { clearApiCache } from '@/lib/apiCache';
import EmployeeMasterView from '@/components/EmployeeMasterView';
import DepartmentMasterView from '@/components/DepartmentMasterView';
import DesignationMasterView from '@/components/DesignationMasterView';
import SubdepartmentMasterView from '@/components/SubdepartmentMasterView';
import LeaveTypeMasterView from '@/components/LeaveTypeMasterView';
import ShiftMasterView from '@/components/ShiftMasterView';
import PermissionMasterView from '@/components/PermissionMasterView';

interface Company {
    pr_company_id: number;
    pr_company_name: string;
    pr_company_code?: string;
    pr_full_day_hours?: number | string;
}

interface MasterModuleDef {
    id: string;
    name: string;
    label: string;
    icon: string;
    description: string;
    fields: string[];
    targetRoute: string;
    apiEndpoint?: string;
}

const MASTER_MODULES: MasterModuleDef[] = [
    {
        id: 'employee',
        name: 'Employee',
        label: 'Employee Master',
        icon: 'M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z',
        description: 'Bulk import employee personal information, departments, designations, and shifts.',
        fields: EMPLOYEE_TEMPLATE_HEADERS,
        targetRoute: '/import?module=employee'
    },
    {
        id: 'department',
        name: 'Department',
        label: 'Department Master',
        icon: 'M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10',
        description: 'Create and manage organizational departments.',
        fields: ['Department Name', 'Status', 'Description'],
        targetRoute: '/import?module=department'
    },
    {
        id: 'designation',
        name: 'Designation',
        label: 'Designation Master',
        icon: 'M12 6V4a2 2 0 00-2-2H8a2 2 0 00-2 2v2m8 0h2a2 2 0 012 2v10a2 2 0 01-2 2H6a2 2 0 01-2-2V8a2 2 0 012-2h2',
        description: 'Define job designations mapped to company departments.',
        fields: ['Designation Name', 'Department Name', 'Status'],
        targetRoute: '/import?module=designation'
    },
    {
        id: 'subdepartment',
        name: 'Sub-Department',
        label: 'Sub-Department Master',
        icon: 'M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2',
        description: 'Organize specific sections or sub-units within departments.',
        fields: ['Sub-Department Name', 'Department Name', 'Status', 'Description'],
        targetRoute: '/import?module=subdepartment'
    },
    {
        id: 'leavetype',
        name: 'Leave Type',
        label: 'Leave Types Master',
        icon: 'M7 3h10l4 6v12a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2z',
        description: 'Configure available leave types, codes, and annual quotas.',
        fields: ['Leave Code', 'Leave Name', 'No. of Days (Per Year)', 'Max Days / Month', 'Paid Leave', 'Carry Forward', 'Needs Approval', 'Status'],
        targetRoute: '/import?module=leavetype'
    },
    {
        id: 'shift',
        name: 'Shift Master',
        label: 'Shift Master',
        icon: 'M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z',
        description: 'Configure shift timings, break durations, and grace minutes.',
        fields: ['Shift Code', 'Shift Name', 'Start Time', 'End Time', 'Grace In (Mins)', 'Grace Out (Mins)', 'Break Duration (Mins)', 'Night Shift', 'Status'],
        targetRoute: '/import?module=shift'
    },
    {
        id: 'permission',
        name: 'Permission',
        label: 'Permission Master',
        icon: 'M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z',
        description: 'Configure employee permission types, monthly minute limits, and monthly count limits.',
        fields: ['Permission Code', 'Permission Name', 'Max Minutes/Month', 'Max Count/Month', 'Status'],
        targetRoute: '/import?module=permission'
    },
    {
        id: 'salary_structure',
        name: 'Salary Structure',
        label: 'Salary Structure Master',
        icon: 'M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
        description: 'Bulk configure employee salary types and CTC.',
        fields: [
            'Employee ID',
            'Name',
            'Salary Type',
            'CTC'
        ],
        targetRoute: '/salary/structure'
    },
    {
        id: 'attendance',
        name: 'Attendance',
        label: 'Attendance Import',
        icon: 'M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z',
        description: 'Bulk import employee daily attendance records from Excel (.xlsx), CSV, DAT, or PDF.',
        fields: [
            'Employee ID',
            'Employee Name',
            'Date',
            'In Time (hh:mm:ss)',
            'Out Time (hh:mm:ss)'
        ],
        targetRoute: '/attendance'
    }
];

function getStoredCompanyId(): string {
    if (typeof window === 'undefined') return '';
    try {
        const direct = localStorage.getItem('selected_company_id');
        if (direct && direct.trim()) return direct.trim();
        const saved = localStorage.getItem('selectedBusiness');
        if (saved) {
            const parsed = JSON.parse(saved);
            const id = parsed?.id ?? parsed?.pr_company_id;
            if (id !== undefined && id !== null && String(id).trim()) return String(id).trim();
        }
    } catch { }
    return '';
}

function formatExcelCellValue(val: unknown, fieldName?: string): unknown {
    if (val === null || val === undefined || val === '') return '';
    const normField = (fieldName || '').toLowerCase();
    const isTimeField = normField.includes('time') || normField === 'in' || normField === 'out' || normField.includes('checkin') || normField.includes('checkout');
    const isDateField = !isTimeField && (normField === 'date' || normField.includes('date') || normField === 'dob' || normField === 'doj' || normField.includes('birth') || normField.includes('joining'));

    // 1. Specific handling for Time fields
    if (isTimeField) {
        // Decimal time fractions in Excel (e.g. 0.375 for 09:00:00)
        if (typeof val === 'number' && val >= 0 && val < 1) {
            const totalSeconds = Math.round(val * 86400);
            const hour = Math.floor(totalSeconds / 3600) % 24;
            const minute = Math.floor((totalSeconds % 3600) / 60);
            const second = totalSeconds % 60;
            return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`;
        }

        // If Excel / XLSX mistakenly interpreted "9.5.00" as a Date object (Sep 5, 2000)
        if (val instanceof Date && !isNaN(val.getTime())) {
            const y = val.getFullYear();
            if (y === 2000 && val.getHours() === 0 && val.getMinutes() === 0) {
                const h = val.getMonth() + 1;
                const m = val.getDate();
                return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;
            }
            const hh = String(val.getHours()).padStart(2, '0');
            const mm = String(val.getMinutes()).padStart(2, '0');
            const ss = String(val.getSeconds()).padStart(2, '0');
            return `${hh}:${mm}:${ss}`;
        }

        const str = String(val).trim();
        // Match "9.5.00", "6.45.00", "09:05:00", "9:30"
        const tm = str.match(/^(\d{1,2})[:\.](\d{1,2})(?:[:\.](\d{1,2}))?(\s*[AP]M)?$/i);
        if (tm) {
            const [, h, m, s = '00', ap] = tm;
            let hour = Number(h);
            if (ap && ap.toUpperCase().includes('PM') && hour < 12) hour += 12;
            if (ap && ap.toUpperCase().includes('AM') && hour === 12) hour = 0;
            return `${String(hour).padStart(2, '0')}:${m.padStart(2, '0')}:${s.padStart(2, '0')}`;
        }

        // If Excel converted "9.5.00" into serial number 36774 (Sept 5, 2000)
        if (typeof val === 'number' && val >= 36526 && val <= 36891) {
            const d = new Date(Math.round((val - 25569) * 86400 * 1000));
            if (!isNaN(d.getTime())) {
                const h = d.getUTCMonth() + 1;
                const m = d.getUTCDate();
                return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;
            }
        }

        return str;
    }

    // 2. Specific handling for Date fields
    if (isDateField) {
        if (val instanceof Date && !isNaN(val.getTime())) {
            const dd = String(val.getDate()).padStart(2, '0');
            const mm = String(val.getMonth() + 1).padStart(2, '0');
            const yyyy = val.getFullYear();
            return `${dd}-${mm}-${yyyy}`;
        }

        if (typeof val === 'number' && val > 20000 && val < 90000) {
            const d = new Date(Math.round((val - 25569) * 86400 * 1000));
            if (!isNaN(d.getTime())) {
                const dd = String(d.getUTCDate()).padStart(2, '0');
                const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
                const yyyy = d.getUTCFullYear();
                return `${dd}-${mm}-${yyyy}`;
            }
        }

        if (typeof val === 'string') {
            const trimmed = val.trim();
            if (/^\d{5}(\.\d+)?$/.test(trimmed)) {
                const num = Number(trimmed);
                if (num > 20000 && num < 90000) {
                    const d = new Date(Math.round((num - 25569) * 86400 * 1000));
                    if (!isNaN(d.getTime())) {
                        const dd = String(d.getUTCDate()).padStart(2, '0');
                        const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
                        const yyyy = d.getUTCFullYear();
                        return `${dd}-${mm}-${yyyy}`;
                    }
                }
            }
            return trimmed;
        }
    }

    return val;
}

export default function UniversalMasterImportPage() {
    const router = useRouter();
    const searchParams = useSearchParams();
    const { hasPermission } = usePermissions();
    const { showAlert } = useModal();

    const [selectedModuleId, setSelectedModuleId] = useState<string>('employee');
    const [companies, setCompanies] = useState<Company[]>([]);
    const [selectedCompanyId, setSelectedCompanyId] = useState<string>('');
    const [file, setFile] = useState<File | null>(null);
    const [isDragging, setIsDragging] = useState(false);
    const [parsing, setParsing] = useState(false);
    const [importing, setImporting] = useState(false);
    const [parsedRows, setParsedRows] = useState<Record<string, unknown>[]>([]);
    const [downloadingTemplate, setDownloadingTemplate] = useState(false);
    const [selectedExportFormat, setSelectedExportFormat] = useState<'xlsx' | 'csv'>('xlsx');
    const [selectedAttendanceImportFormat, setSelectedAttendanceImportFormat] = useState<'excel' | 'csv' | 'pdf' | 'dat'>('excel');
    const [employeeImportExportOpen, setEmployeeImportExportOpen] = useState<boolean>(false);
    const [employeeRefreshKey, setEmployeeRefreshKey] = useState<number>(0);
    const [departmentImportExportOpen, setDepartmentImportExportOpen] = useState<boolean>(false);
    const [departmentRefreshKey, setDepartmentRefreshKey] = useState<number>(0);
    const [designationImportExportOpen, setDesignationImportExportOpen] = useState<boolean>(false);
    const [designationRefreshKey, setDesignationRefreshKey] = useState<number>(0);
    const [subdepartmentImportExportOpen, setSubdepartmentImportExportOpen] = useState<boolean>(false);
    const [subdepartmentRefreshKey, setSubdepartmentRefreshKey] = useState<number>(0);
    const [leaveTypeImportExportOpen, setLeaveTypeImportExportOpen] = useState<boolean>(false);
    const [leaveTypeRefreshKey, setLeaveTypeRefreshKey] = useState<number>(0);
    const [shiftImportExportOpen, setShiftImportExportOpen] = useState<boolean>(false);
    const [shiftRefreshKey, setShiftRefreshKey] = useState<number>(0);
    const [permissionImportExportOpen, setPermissionImportExportOpen] = useState<boolean>(false);
    const [permissionRefreshKey, setPermissionRefreshKey] = useState<number>(0);
    const [importSuccess, setImportSuccess] = useState<{
        message: string;
        createdCount: number;
        updatedCount: number;
        moduleName?: string;
        targetRoute?: string;
    } | null>(null);

    const fileInputRef = useRef<HTMLInputElement>(null);

    // Sync module from URL if provided (e.g. /import?module=attendance)
    useEffect(() => {
        const modParam = searchParams.get('module');
        if (modParam && MASTER_MODULES.some(m => m.id === modParam)) {
            setSelectedModuleId(modParam);
            const isImportAction = searchParams.get('action') === 'import';
            setEmployeeImportExportOpen(isImportAction && modParam === 'employee');
            setDepartmentImportExportOpen(isImportAction && modParam === 'department');
            setDesignationImportExportOpen(isImportAction && modParam === 'designation');
            setSubdepartmentImportExportOpen(isImportAction && modParam === 'subdepartment');
            setLeaveTypeImportExportOpen(isImportAction && (modParam === 'leavetype' || modParam === 'leave_type'));
            setShiftImportExportOpen(isImportAction && (modParam === 'shift' || modParam === 'shift_master'));
            setPermissionImportExportOpen(isImportAction && modParam === 'permission');
        }
    }, [searchParams]);

    // Fetch Companies & Auto-Bind active company
    useEffect(() => {
        const fetchCompanies = async () => {
            try {
                const res = await authenticatedFetch('/api/company');
                const result = await res.json();
                if (result.success && Array.isArray(result.data)) {
                    setCompanies(result.data);
                    const stored = getStoredCompanyId();
                    if (stored && result.data.some((c: Company) => String(c.pr_company_id) === stored)) {
                        setSelectedCompanyId(stored);
                    } else if (result.data.length > 0) {
                        setSelectedCompanyId(String(result.data[0].pr_company_id));
                    }
                }
            } catch (err) {
                console.error('Failed to fetch companies:', err);
            }
        };

        fetchCompanies();

        const handleCompanySwitched = (e: Event) => {
            const customEvent = e as CustomEvent<{ id?: number | string; pr_company_id?: number | string }>;
            const compId = customEvent.detail?.id || customEvent.detail?.pr_company_id;
            if (compId) {
                setSelectedCompanyId(String(compId));
            }
        };

        window.addEventListener('company-switched', handleCompanySwitched as EventListener);
        return () => window.removeEventListener('company-switched', handleCompanySwitched as EventListener);
    }, []);

    const activeModule = useMemo(() => {
        return MASTER_MODULES.find(m => m.id === selectedModuleId) || MASTER_MODULES[0];
    }, [selectedModuleId]);

    const selectedCompany = useMemo(() => {
        return companies.find(c => String(c.pr_company_id) === String(selectedCompanyId));
    }, [companies, selectedCompanyId]);

    // Handle Module Switch
    const handleSelectModule = (modId: string) => {
        setSelectedModuleId(modId);
        setFile(null);
        setParsedRows([]);
        setImportSuccess(null);
        setSelectedExportFormat('xlsx');
        setEmployeeImportExportOpen(false);
        setDepartmentImportExportOpen(false);
        setDesignationImportExportOpen(false);
        setSubdepartmentImportExportOpen(false);
        setLeaveTypeImportExportOpen(false);
        setShiftImportExportOpen(false);
        setPermissionImportExportOpen(false);
        if (modId === 'attendance') {
            setSelectedAttendanceImportFormat('excel');
        }
        if (fileInputRef.current) fileInputRef.current.value = '';
        router.replace(`/import?module=${modId}`, { scroll: false });
    };

    // 1. Export Excel or CSV Template for Selected Module
    const handleExportTemplate = async (formatOverride?: 'xlsx' | 'csv') => {
        const format = formatOverride || selectedExportFormat || 'xlsx';
        setDownloadingTemplate(true);
        try {
            const XLSX = await loadXlsx();
            // Export header columns alone without sample rows
            const ws = XLSX.utils.aoa_to_sheet([activeModule.fields]);

            // Set column widths based on headers
            ws['!cols'] = activeModule.fields.map(field => ({
                wch: Math.max(field.length + 5, 20)
            }));

            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, activeModule.name);

            const fileName = `${activeModule.name.replace(/\s+/g, '_')}_Template.${format}`;

            if (format === 'csv') {
                XLSX.writeFile(wb, fileName, { bookType: 'csv' });
            } else {
                XLSX.writeFile(wb, fileName, { bookType: 'xlsx' });
            }
        } catch (err: unknown) {
            const error = err as { message?: string };
            console.error('Template export error:', err);
            showAlert('Failed to export template: ' + (error.message || 'Unknown error'), 'error');
        } finally {
            setDownloadingTemplate(false);
        }
    };

    // 2. Parse Uploaded Excel File
    const handleFileSelected = async (selectedFile: File) => {
        if (!selectedFile) return;

        const isAttendance = activeModule.id === 'attendance';
        const validExts = isAttendance
            ? ['.xlsx', '.xls', '.csv', '.dat', '.pdf']
            : ['.xlsx', '.xls', '.csv'];
        const fileName = selectedFile.name.toLowerCase();
        if (!validExts.some(ext => fileName.endsWith(ext))) {
            const allowed = isAttendance
                ? 'Excel (.xlsx, .xls), CSV (.csv), DAT (.dat), or PDF (.pdf)'
                : 'Excel (.xlsx, .xls) or CSV';
            showAlert(`Please select a valid ${allowed} file.`, 'error');
            return;
        }

        setFile(selectedFile);
        setImportSuccess(null);

        // Auto-match format pill when attendance is active
        if (isAttendance) {
            if (fileName.endsWith('.dat')) setSelectedAttendanceImportFormat('dat');
            else if (fileName.endsWith('.pdf')) setSelectedAttendanceImportFormat('pdf');
            else if (fileName.endsWith('.csv')) setSelectedAttendanceImportFormat('csv');
            else if (fileName.endsWith('.xlsx') || fileName.endsWith('.xls')) setSelectedAttendanceImportFormat('excel');
        }

        if (fileName.endsWith('.dat') || fileName.endsWith('.pdf')) {
            setParsing(false);
            setParsedRows([]);
            return;
        }

        setParsing(true);

        try {
            const buffer = await selectedFile.arrayBuffer();
            const XLSX = await loadXlsx();
            const workbook = XLSX.read(buffer, { type: 'array', raw: true, cellDates: false });

            const targetName = activeModule.name.toLowerCase();
            const sheetName = workbook.SheetNames.find(n => n.toLowerCase().includes(targetName)) || workbook.SheetNames[0];
            const sheet = workbook.Sheets[sheetName];
            const rawRows: Record<string, unknown>[] = XLSX.utils.sheet_to_json(sheet, { defval: '' });

            if (!rawRows || rawRows.length === 0) {
                showAlert(`No rows found in the selected file for ${activeModule.name}.`, 'error');
                setParsedRows([]);
                return;
            }

            // Automatically normalize Excel serial dates and date formats across parsed rows
            const normalizedRows = rawRows.map(row => {
                const mapped: Record<string, unknown> = { ...row };
                for (const k of Object.keys(mapped)) {
                    mapped[k] = formatExcelCellValue(mapped[k], k);
                }
                return mapped;
            });

            setParsedRows(normalizedRows);
        } catch (err: unknown) {
            const error = err as { message?: string };
            console.error('Parsing error:', err);
            showAlert('Error reading file: ' + (error.message || 'Unknown error'), 'error');
            setParsedRows([]);
        } finally {
            setParsing(false);
        }
    };

    const handleAttendanceFormatChange = (fmt: 'excel' | 'csv' | 'pdf' | 'dat') => {
        setSelectedAttendanceImportFormat(fmt);
        if (file) {
            const name = file.name.toLowerCase();
            const matches =
                (fmt === 'dat' && name.endsWith('.dat')) ||
                (fmt === 'pdf' && name.endsWith('.pdf')) ||
                (fmt === 'csv' && name.endsWith('.csv')) ||
                (fmt === 'excel' && (name.endsWith('.xlsx') || name.endsWith('.xls')));
            if (!matches) {
                setFile(null);
                setParsedRows([]);
                if (fileInputRef.current) fileInputRef.current.value = '';
            }
        }
    };

    const getDropzoneAccept = () => {
        if (activeModule.id === 'attendance') {
            if (selectedAttendanceImportFormat === 'dat') return '.dat';
            if (selectedAttendanceImportFormat === 'pdf') return '.pdf';
            if (selectedAttendanceImportFormat === 'csv') return '.csv';
            if (selectedAttendanceImportFormat === 'excel') return '.xlsx, .xls';
            return '.xlsx, .xls, .csv, .dat, .pdf';
        }
        return '.xlsx, .xls, .csv';
    };

    const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
        e.preventDefault();
        setIsDragging(false);
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            handleFileSelected(e.dataTransfer.files[0]);
        }
    };

    const handleReset = () => {
        setFile(null);
        setParsedRows([]);
        setImportSuccess(null);
        if (fileInputRef.current) fileInputRef.current.value = '';
    };

    // 3. Commit & Import Data to Project
    const handleImportData = async () => {
        if (!selectedCompanyId) {
            showAlert('Please select a company to import data into.', 'error');
            return;
        }

        // Attendance Import Handler
        if (activeModule.id === 'attendance') {
            if (!file) {
                showAlert('Please select an attendance file (.xlsx, .csv, .dat, .pdf).', 'error');
                return;
            }

            setImporting(true);
            try {
                const formData = new FormData();
                formData.append('file', file);
                formData.append('pr_company_id', selectedCompanyId);
                const compFullDayHours = selectedCompany?.pr_full_day_hours ? String(selectedCompany.pr_full_day_hours) : '';
                if (compFullDayHours) {
                    formData.append('fullDayHours', compFullDayHours);
                }
                const fileName = file.name.toLowerCase();
                const isDat = fileName.endsWith('.dat');
                const endpoint = isDat ? '/api/attendance' : '/api/attendance/csv';

                const res = await authenticatedFetch(endpoint, {
                    method: 'POST',
                    body: formData
                });

                const result = await res.json();
                if (!res.ok) {
                    throw new Error(result?.message || 'Attendance import failed');
                }

                const importedCount = result.count ?? result.importedCount ?? result.parsedCount ?? (parsedRows.length || 1);
                const skippedCount = result.skippedCount ?? result.unmatchedCount ?? 0;

                setImportSuccess({
                    message: result.message || `Attendance imported successfully (${importedCount} record(s))!`,
                    createdCount: importedCount,
                    updatedCount: skippedCount,
                    moduleName: activeModule.name,
                    targetRoute: activeModule.targetRoute
                });
                clearApiCache('/api/attendance');
                // Clear file & preview so user doesn't accidentally re-import
                setFile(null);
                setParsedRows([]);
                if (fileInputRef.current) fileInputRef.current.value = '';
                showAlert(result.message || `Attendance imported successfully! (${importedCount} records)`, 'success');
            } catch (err: unknown) {
                const error = err as { message?: string };
                console.error('Attendance import error:', err);
                showAlert('Error importing attendance: ' + (error.message || 'Unknown error'), 'error');
            } finally {
                setImporting(false);
            }
            return;
        }

        if (parsedRows.length === 0) {
            showAlert(`Please upload a valid Excel file containing ${activeModule.name} records.`, 'error');
            return;
        }

        setImporting(true);

        try {
            let endpoint = '/api/master/bulk-import';
            let payload: Record<string, unknown> = {
                companyId: parseInt(selectedCompanyId, 10),
                module: activeModule.id,
                rows: parsedRows
            };

            if (activeModule.id === 'employee') {
                endpoint = '/api/employee/bulk-import';
                payload = {
                    companyId: parseInt(selectedCompanyId, 10),
                    employees: parsedRows,
                    createdBy: "DATA_IMPORT"
                };
            }

            const res = await authenticatedFetch(endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });

            const result = await res.json();
            if (res.ok && (result.success || res.status === 200)) {
                clearApiCache('/api/employee');
                clearApiCache('/api/shift');
                clearApiCache('/api/department');
                clearApiCache('/api/department-subcategory');
                clearApiCache('/api/subdepartment');
                clearApiCache('/api/designation');
                clearApiCache('/api/leave-type');
                clearApiCache('/api/salary');
                clearApiCache('/api/permission-master');
                if (activeModule.id === 'employee') {
                    setEmployeeRefreshKey(prev => prev + 1);
                } else if (activeModule.id === 'department') {
                    setDepartmentRefreshKey(prev => prev + 1);
                    setEmployeeRefreshKey(prev => prev + 1);
                } else if (activeModule.id === 'designation') {
                    setDesignationRefreshKey(prev => prev + 1);
                    setEmployeeRefreshKey(prev => prev + 1);
                } else if (activeModule.id === 'subdepartment') {
                    setSubdepartmentRefreshKey(prev => prev + 1);
                    setEmployeeRefreshKey(prev => prev + 1);
                } else if (activeModule.id === 'leavetype' || activeModule.id === 'leave_type') {
                    setLeaveTypeRefreshKey(prev => prev + 1);
                    setEmployeeRefreshKey(prev => prev + 1);
                } else if (activeModule.id === 'shift' || activeModule.id === 'shift_master') {
                    setShiftRefreshKey(prev => prev + 1);
                    setEmployeeRefreshKey(prev => prev + 1);
                } else if (activeModule.id === 'permission') {
                    setPermissionRefreshKey(prev => prev + 1);
                }
                setImportSuccess({
                    message: result.message || `${activeModule.name} records created successfully!`,
                    createdCount: result.results?.created ?? result.stats?.createdCount ?? 0,
                    updatedCount: result.results?.updated ?? result.stats?.updatedCount ?? 0,
                    moduleName: activeModule.name,
                    targetRoute: activeModule.targetRoute
                });
                // Clear file & preview so user doesn't accidentally re-import
                setFile(null);
                setParsedRows([]);
                if (fileInputRef.current) fileInputRef.current.value = '';
                showAlert(result.message || `${activeModule.name} imported successfully!`, 'success');
            } else {
                showAlert(result.message || `Failed to import ${activeModule.name}.`, 'error');
            }
        } catch (err: unknown) {
            const error = err as { message?: string };
            console.error('Import error:', err);
            showAlert('Error importing data: ' + (error.message || 'Network error'), 'error');
        } finally {
            setImporting(false);
        }
    };

    const isSubImportViewOpen =
        (activeModule.id === 'employee' && employeeImportExportOpen) ||
        (activeModule.id === 'department' && departmentImportExportOpen) ||
        (activeModule.id === 'designation' && designationImportExportOpen) ||
        (activeModule.id === 'subdepartment' && subdepartmentImportExportOpen) ||
        ((activeModule.id === 'leavetype' || activeModule.id === 'leave_type') && leaveTypeImportExportOpen) ||
        ((activeModule.id === 'shift' || activeModule.id === 'shift_master') && shiftImportExportOpen);

    useEffect(() => {
        if (!isSubImportViewOpen) return;
        const handleEscapeSubView = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            // Let open modals handle Escape first
            if (document.querySelector('[role="dialog"]')) return;
            e.preventDefault();
            e.stopPropagation();
            handleReset();
            setEmployeeImportExportOpen(false);
            setDepartmentImportExportOpen(false);
            setDesignationImportExportOpen(false);
            setSubdepartmentImportExportOpen(false);
            setLeaveTypeImportExportOpen(false);
            setShiftImportExportOpen(false);
        };
        window.addEventListener('keydown', handleEscapeSubView);
        return () => window.removeEventListener('keydown', handleEscapeSubView);
    }, [isSubImportViewOpen]);

    const hasViewPerm = hasPermission('DEPARTMENT', 'view') ||
        hasPermission('IMPORT', 'view') ||
        hasPermission('EMPLOYEE', 'view') ||
        hasPermission('LEAVE_TYPE', 'view') ||
        hasPermission('SHIFT_MANAGEMENT', 'view') ||
        hasPermission('SALARY_STRUCTURE', 'view') ||
        hasPermission('ATTENDANCE', 'view');

    if (!hasViewPerm) {
        return (
            <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
                <div className="bg-white p-6 rounded-xl border border-gray-200 shadow-sm max-w-md w-full text-center">
                    <h3 className="text-lg font-bold text-gray-900 mb-2">Access Denied</h3>
                    <p className="text-sm text-gray-600 mb-4">You do not have permission to access the Import module.</p>
                    <button
                        onClick={() => router.push('/')}
                        className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-semibold hover:bg-blue-700"
                    >
                        Go to Dashboard
                    </button>
                </div>
            </div>
        );
    }
    const hasCreatePerm =
        hasPermission('IMPORT', 'create') ||
        hasPermission(
            activeModule.id === 'shift' ? 'SHIFT_MANAGEMENT' :
                activeModule.id === 'permission' ? 'PERMISSION_MASTER' :
                    activeModule.id === 'leavetype' ? 'LEAVE_TYPE' :
                        activeModule.id === 'subdepartment' ? 'SUB_DEPARTMENT' :
                            activeModule.id === 'salary_structure' ? 'SALARY_STRUCTURE' :
                                activeModule.id === 'attendance' ? 'ATTENDANCE' :
                                    activeModule.name.toUpperCase(),
            'create'
        ) ||
        (activeModule.id === 'salary_structure' && hasPermission('EMPLOYEE', 'create')) ||
        (activeModule.id === 'shift' && hasPermission('SHIFT_MANAGEMENT', 'create')) ||
        (activeModule.id === 'permission' && hasPermission('PERMISSION_MASTER', 'create')) ||
        (activeModule.id === 'leavetype' && hasPermission('LEAVE_TYPE', 'create'));

    const isEmployeeMasterDefaultView = activeModule.id === 'employee' && !employeeImportExportOpen;
    const isDepartmentMasterDefaultView = activeModule.id === 'department' && !departmentImportExportOpen;
    const isDesignationMasterDefaultView = activeModule.id === 'designation' && !designationImportExportOpen;
    const isSubdepartmentMasterDefaultView = activeModule.id === 'subdepartment' && !subdepartmentImportExportOpen;
    const isLeaveTypeMasterDefaultView = (activeModule.id === 'leavetype' || activeModule.id === 'leave_type') && !leaveTypeImportExportOpen;
    const isShiftMasterDefaultView = (activeModule.id === 'shift' || activeModule.id === 'shift_master') && !shiftImportExportOpen;
    const isPermissionMasterDefaultView = activeModule.id === 'permission' && !permissionImportExportOpen;

    const renderTemplateExportSection = (title: string) => {
        const allowCsvExport = activeModule.id === 'attendance';
        const effectiveFormat: 'xlsx' | 'csv' = allowCsvExport ? selectedExportFormat : 'xlsx';

        return (
        <div className="bg-emerald-50/40 border border-emerald-200/80 rounded-2xl py-3 px-4 md:py-3.5 md:px-5 space-y-2.5">
            {/* Header Info */}
            <div className="flex items-center gap-2.5">
                <div className="w-7 h-7 rounded-lg bg-emerald-600 text-white flex items-center justify-center flex-shrink-0 shadow-2xs">
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                    </svg>
                </div>
                <div className="flex items-center gap-2">
                    <span className="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[9px] font-extrabold uppercase tracking-wider">
                        EXPORT
                    </span>
                    <h3 className="text-sm font-bold text-gray-900">{title}</h3>
                </div>
            </div>

            {/* Unified Row: Export Format Chooser (Excel / CSV) + Download Action Button */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                {/* Left Side: Export Format Chooser */}
                <div className="flex flex-wrap items-center gap-2.5">
                    <span className="text-[11px] font-bold text-gray-700 uppercase tracking-wider whitespace-nowrap">
                        Select Export Format:
                    </span>
                    <div className="flex items-center gap-2">
                        {/* Excel */}
                        <div
                            onClick={() => setSelectedExportFormat('xlsx')}
                            className={`flex items-center gap-2 px-2.5 py-1 rounded-lg border-2 cursor-pointer transition-all ${effectiveFormat === 'xlsx'
                                ? 'bg-white border-emerald-500 shadow-2xs ring-1 ring-emerald-500/20'
                                : 'bg-white/80 border-gray-200 hover:border-gray-300 hover:bg-white'
                                }`}
                        >
                            <div className={`w-3.5 h-3.5 rounded-full border-2 flex items-center justify-center ${effectiveFormat === 'xlsx' ? 'border-emerald-600 bg-white' : 'border-gray-300'
                                }`}>
                                {effectiveFormat === 'xlsx' && <div className="w-1.5 h-1.5 rounded-full bg-emerald-600" />}
                            </div>
                            <span className="px-1 py-0.2 rounded bg-emerald-600 text-white text-[8px] font-bold uppercase tracking-wider">
                                X
                            </span>
                            <span className="text-xs font-bold text-gray-900">Excel (.xlsx)</span>
                            {effectiveFormat === 'xlsx' && (
                                <span className="text-emerald-700 text-[9px] font-bold bg-emerald-50 px-1 py-0.2 rounded">Selected</span>
                            )}
                        </div>

                        {/* CSV (Attendance only) */}
                        {allowCsvExport && (
                            <div
                                onClick={() => setSelectedExportFormat('csv')}
                                className={`flex items-center gap-2 px-2.5 py-1 rounded-lg border-2 cursor-pointer transition-all ${effectiveFormat === 'csv'
                                    ? 'bg-white border-blue-500 shadow-2xs ring-1 ring-blue-500/20'
                                    : 'bg-white/80 border-gray-200 hover:border-gray-300 hover:bg-white'
                                    }`}
                            >
                                <div className={`w-3.5 h-3.5 rounded-full border-2 flex items-center justify-center ${effectiveFormat === 'csv' ? 'border-blue-600 bg-white' : 'border-gray-300'
                                    }`}>
                                    {effectiveFormat === 'csv' && <div className="w-1.5 h-1.5 rounded-full bg-blue-600" />}
                                </div>
                                <span className="px-1 py-0.2 rounded bg-blue-600 text-white text-[8px] font-bold uppercase tracking-wider">
                                    CSV
                                </span>
                                <span className="text-xs font-bold text-gray-900">CSV (.csv)</span>
                                {effectiveFormat === 'csv' && (
                                    <span className="text-blue-700 text-[9px] font-bold bg-blue-50 px-1 py-0.2 rounded">Selected</span>
                                )}
                            </div>
                        )}
                    </div>
                </div>

                {/* Right Side: Primary Download Button */}
                <button
                    type="button"
                    onClick={() => handleExportTemplate(effectiveFormat)}
                    disabled={downloadingTemplate}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white rounded-lg text-xs font-bold shadow-2xs hover:shadow transition disabled:opacity-50 flex-shrink-0"
                >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                    </svg>
                    {downloadingTemplate
                        ? 'Exporting...'
                        : `Download ${effectiveFormat === 'xlsx' ? 'Excel (.xlsx)' : 'CSV (.csv)'} Template`}
                </button>
            </div>
        </div>
        );
    };

    return (
        <div className="min-h-screen bg-[#f8fafc] p-3 sm:p-4 w-full">
            <div className="w-full space-y-3">
                {/* Header with Title and Target Company */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                        <div className="flex items-center gap-2 text-xs font-semibold text-gray-500 mb-0.5">
                            {activeModule.id === 'attendance' ? (
                                <>
                                    <span>Process - Entry</span>
                                    <span>/</span>
                                    <span className="text-blue-600 font-bold">Attendance Import</span>
                                </>
                            ) : (
                                <span className="text-blue-600 font-bold">{activeModule.name} Import</span>
                            )}
                        </div>
                        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                            <h1 className="text-xl font-bold text-gray-900">
                                {activeModule.id === 'attendance' ? 'Attendance Data Import' : 'Master Setup'}
                            </h1>
                        </div>
                    </div>
                </div>

                {/* Module Selector Pill Tabs */}
                <div className="bg-white border border-gray-200 rounded-xl p-1.5 shadow-2xs">
                    <div
                        role="tablist"
                        aria-label="Master Modules"
                        className="flex flex-wrap items-center gap-1.5"
                    >
                        {MASTER_MODULES.map((mod, idx) => {
                            const isSelected = mod.id === selectedModuleId;
                            return (
                                <button
                                    key={mod.id}
                                    type="button"
                                    role="tab"
                                    aria-selected={isSelected}
                                    onClick={() => handleSelectModule(mod.id)}
                                    onKeyDown={(e) => {
                                        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                                            e.preventDefault();
                                            const dir = e.key === 'ArrowRight' ? 1 : -1;
                                            const nextIdx = (idx + dir + MASTER_MODULES.length) % MASTER_MODULES.length;
                                            handleSelectModule(MASTER_MODULES[nextIdx].id);
                                            const tabEls = e.currentTarget.parentElement?.querySelectorAll('[role="tab"]');
                                            (tabEls?.[nextIdx] as HTMLElement | undefined)?.focus();
                                        }
                                    }}
                                    className={`flex-1 min-w-fit flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border text-left transition-all cursor-pointer ${isSelected
                                        ? 'bg-blue-50 border-blue-500 text-blue-900 shadow-sm ring-1 ring-blue-500'
                                        : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50 hover:border-gray-300'
                                        }`}
                                >
                                    <div className={`w-6 h-6 rounded-md flex items-center justify-center flex-shrink-0 ${isSelected ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-600'
                                        }`}>
                                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={mod.icon} />
                                        </svg>
                                    </div>
                                    <span className="text-xs font-bold leading-tight whitespace-nowrap">{mod.name}</span>
                                </button>
                            );
                        })}
                    </div>
                </div>

                {/* Success Card when import is done */}
                {importSuccess && (
                    <div className="bg-green-50 border border-green-200 rounded-2xl p-6 shadow-sm flex flex-col sm:flex-row items-center justify-between gap-4">
                        <div className="flex items-center gap-3.5">
                            <div className="w-11 h-11 rounded-full bg-green-600 text-white flex items-center justify-center flex-shrink-0 shadow-sm">
                                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                                </svg>
                            </div>
                            <div>
                                <h3 className="text-base font-bold text-green-950">{(importSuccess.moduleName || activeModule.name)} Imported Successfully!</h3>
                                <p className="text-xs text-green-800 mt-0.5">
                                    {((importSuccess.createdCount || 0) + (importSuccess.updatedCount || 0))} record(s) processed for {selectedCompany?.pr_company_name}.
                                </p>
                            </div>
                        </div>
                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                onClick={handleReset}
                                className="px-4 py-2 bg-white border border-green-300 text-green-900 rounded-xl text-xs font-semibold hover:bg-green-100/50 transition"
                            >
                                Import Another
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    if (activeModule.id === 'employee') {
                                        setImportSuccess(null);
                                        setEmployeeImportExportOpen(false);
                                    } else if (activeModule.id === 'department') {
                                        setImportSuccess(null);
                                        setDepartmentImportExportOpen(false);
                                    } else if (activeModule.id === 'designation') {
                                        setImportSuccess(null);
                                        setDesignationImportExportOpen(false);
                                    } else if (activeModule.id === 'subdepartment') {
                                        setImportSuccess(null);
                                        setSubdepartmentImportExportOpen(false);
                                    } else if (activeModule.id === 'leavetype' || activeModule.id === 'leave_type') {
                                        setImportSuccess(null);
                                        setLeaveTypeImportExportOpen(false);
                                    } else if (activeModule.id === 'shift' || activeModule.id === 'shift_master') {
                                        setImportSuccess(null);
                                        setShiftImportExportOpen(false);
                                    } else if (activeModule.id === 'permission') {
                                        setImportSuccess(null);
                                        setPermissionImportExportOpen(false);
                                    } else {
                                        router.push(importSuccess.targetRoute || activeModule.targetRoute);
                                    }
                                }}
                                className="px-4 py-2 bg-green-700 hover:bg-green-800 text-white rounded-xl text-xs font-bold transition shadow-sm"
                            >
                                View in {importSuccess.moduleName || activeModule.name} →
                            </button>
                        </div>
                    </div>
                )}

                {/* Main Card */}
                <div className="bg-white rounded-2xl border border-gray-200 shadow-md overflow-hidden">
                    {/* Soft Blue Top Banner */}
                    <div className="bg-[#eff6ff] px-4 py-2.5 border-b border-blue-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                            <span className="px-2 py-0.5 rounded bg-blue-600 text-white text-[10px] font-bold uppercase tracking-wider">
                                Active Module
                            </span>
                            <h2 className="text-base font-bold text-gray-900">
                                {activeModule.id === 'attendance'
                                    ? 'Attendance Import & Template Export'
                                    : activeModule.id === 'employee' && employeeImportExportOpen
                                        ? 'Employee Import & Template Export'
                                        : activeModule.id === 'department' && departmentImportExportOpen
                                            ? 'Department Import & Template Export'
                                            : activeModule.id === 'designation' && designationImportExportOpen
                                                ? 'Designation Import & Template Export'
                                                : activeModule.id === 'subdepartment' && subdepartmentImportExportOpen
                                                    ? 'Sub-Department Import & Template Export'
                                                    : (activeModule.id === 'leavetype' || activeModule.id === 'leave_type') && leaveTypeImportExportOpen
                                                        ? 'Leave Types Import & Template Export'
                                                        : (activeModule.id === 'shift' || activeModule.id === 'shift_master') && shiftImportExportOpen
                                                            ? 'Shift Master Import & Template Export'
                                                            : activeModule.id === 'permission' && permissionImportExportOpen
                                                                ? 'Permission Master Import & Template Export'
                                                                : activeModule.label}
                            </h2>
                        </div>

                        {/* Top Banner Export / Toggle Buttons */}
                        {activeModule.id === 'employee' ? (
                            <div className="flex items-center gap-2">
                                {employeeImportExportOpen ? (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            handleReset();
                                            setEmployeeImportExportOpen(false);
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-white border border-gray-300 hover:bg-gray-50 text-gray-700 rounded-xl text-xs font-semibold shadow-2xs transition-colors"
                                    >
                                        <svg className="w-4 h-4 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
                                        </svg>
                                        Back to Employee List
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setImportSuccess(null);
                                            setEmployeeImportExportOpen(true);
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-white border border-emerald-300 hover:bg-emerald-50 text-emerald-700 rounded-xl text-xs font-semibold shadow-2xs transition-colors"
                                    >
                                        <svg className="w-4 h-4 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                        </svg>
                                        Export Excel (.xlsx)
                                    </button>
                                )}
                            </div>
                        ) : activeModule.id === 'department' ? (
                            <div className="flex items-center gap-2">
                                {departmentImportExportOpen ? (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            handleReset();
                                            setDepartmentImportExportOpen(false);
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-white border border-gray-300 hover:bg-gray-50 text-gray-700 rounded-xl text-xs font-semibold shadow-2xs transition-colors"
                                    >
                                        <svg className="w-4 h-4 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
                                        </svg>
                                        Back to Department List
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setImportSuccess(null);
                                            setDepartmentImportExportOpen(true);
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-white border border-emerald-300 hover:bg-emerald-50 text-emerald-700 rounded-xl text-xs font-semibold shadow-2xs transition-colors"
                                    >
                                        <svg className="w-4 h-4 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                        </svg>
                                        Export Excel (.xlsx)
                                    </button>
                                )}
                            </div>
                        ) : activeModule.id === 'designation' ? (
                            <div className="flex items-center gap-2">
                                {designationImportExportOpen ? (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            handleReset();
                                            setDesignationImportExportOpen(false);
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-white border border-gray-300 hover:bg-gray-50 text-gray-700 rounded-xl text-xs font-semibold shadow-2xs transition-colors"
                                    >
                                        <svg className="w-4 h-4 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
                                        </svg>
                                        Back to Designation List
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setImportSuccess(null);
                                            setDesignationImportExportOpen(true);
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-white border border-emerald-300 hover:bg-emerald-50 text-emerald-700 rounded-xl text-xs font-semibold shadow-2xs transition-colors"
                                    >
                                        <svg className="w-4 h-4 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                        </svg>
                                        Export Excel (.xlsx)
                                    </button>
                                )}
                            </div>
                        ) : activeModule.id === 'subdepartment' ? (
                            <div className="flex items-center gap-2">
                                {subdepartmentImportExportOpen ? (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            handleReset();
                                            setSubdepartmentImportExportOpen(false);
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-white border border-gray-300 hover:bg-gray-50 text-gray-700 rounded-xl text-xs font-semibold shadow-2xs transition-colors"
                                    >
                                        <svg className="w-4 h-4 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
                                        </svg>
                                        Back to Sub-Department List
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setImportSuccess(null);
                                            setSubdepartmentImportExportOpen(true);
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-white border border-emerald-300 hover:bg-emerald-50 text-emerald-700 rounded-xl text-xs font-semibold shadow-2xs transition-colors"
                                    >
                                        <svg className="w-4 h-4 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                        </svg>
                                        Export Excel (.xlsx)
                                    </button>
                                )}
                            </div>
                        ) : (activeModule.id === 'leavetype' || activeModule.id === 'leave_type') ? (
                            <div className="flex items-center gap-2">
                                {leaveTypeImportExportOpen ? (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            handleReset();
                                            setLeaveTypeImportExportOpen(false);
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-white border border-gray-300 hover:bg-gray-50 text-gray-700 rounded-xl text-xs font-semibold shadow-2xs transition-colors"
                                    >
                                        <svg className="w-4 h-4 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
                                        </svg>
                                        Back to Leave Types List
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setImportSuccess(null);
                                            setLeaveTypeImportExportOpen(true);
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-white border border-emerald-300 hover:bg-emerald-50 text-emerald-700 rounded-xl text-xs font-semibold shadow-2xs transition-colors"
                                    >
                                        <svg className="w-4 h-4 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                        </svg>
                                        Export Excel (.xlsx)
                                    </button>
                                )}
                            </div>
                        ) : (activeModule.id === 'shift' || activeModule.id === 'shift_master') ? (
                            <div className="flex items-center gap-2">
                                {shiftImportExportOpen ? (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            handleReset();
                                            setShiftImportExportOpen(false);
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-white border border-gray-300 hover:bg-gray-50 text-gray-700 rounded-xl text-xs font-semibold shadow-2xs transition-colors"
                                    >
                                        <svg className="w-4 h-4 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
                                        </svg>
                                        Back to Shift List
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setImportSuccess(null);
                                            setShiftImportExportOpen(true);
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-white border border-emerald-300 hover:bg-emerald-50 text-emerald-700 rounded-xl text-xs font-semibold shadow-2xs transition-colors"
                                    >
                                        <svg className="w-4 h-4 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                        </svg>
                                        Export Excel (.xlsx)
                                    </button>
                                )}
                            </div>
                        ) : activeModule.id === 'permission' ? (
                            <div className="flex items-center gap-2">
                                {permissionImportExportOpen ? (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            handleReset();
                                            setPermissionImportExportOpen(false);
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-white border border-gray-300 hover:bg-gray-50 text-gray-700 rounded-xl text-xs font-semibold shadow-2xs transition-colors"
                                    >
                                        <svg className="w-4 h-4 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
                                        </svg>
                                        Back to Permission List
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setImportSuccess(null);
                                            setPermissionImportExportOpen(true);
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-white border border-emerald-300 hover:bg-emerald-50 text-emerald-700 rounded-xl text-xs font-semibold shadow-2xs transition-colors"
                                    >
                                        <svg className="w-4 h-4 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                        </svg>
                                        Export Excel (.xlsx)
                                    </button>
                                )}
                            </div>
                        ) : activeModule.id !== 'attendance' && (
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => handleExportTemplate('xlsx')}
                                    disabled={downloadingTemplate}
                                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-white border border-emerald-300 hover:bg-emerald-50 text-emerald-700 rounded-xl text-xs font-semibold shadow-2xs transition-colors disabled:opacity-50"
                                >
                                    <svg className="w-4 h-4 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                    </svg>
                                    Export Excel (.xlsx)
                                </button>
                            </div>
                        )}
                    </div>

                    {isEmployeeMasterDefaultView ? (
                        <EmployeeMasterView
                            companyIdOverride={selectedCompanyId}
                            embedded
                            refreshTrigger={employeeRefreshKey}
                        />
                    ) : isDepartmentMasterDefaultView ? (
                        <DepartmentMasterView
                            companyIdOverride={selectedCompanyId}
                            embedded
                            showImportButton={false}
                            refreshTrigger={departmentRefreshKey}
                            onOpenImport={() => {
                                setImportSuccess(null);
                                setDepartmentImportExportOpen(true);
                            }}
                        />
                    ) : isDesignationMasterDefaultView ? (
                        <DesignationMasterView
                            companyIdOverride={selectedCompanyId}
                            embedded
                            refreshTrigger={designationRefreshKey}
                        />
                    ) : isSubdepartmentMasterDefaultView ? (
                        <SubdepartmentMasterView
                            companyIdOverride={selectedCompanyId}
                            embedded
                            refreshTrigger={subdepartmentRefreshKey}
                        />
                    ) : isLeaveTypeMasterDefaultView ? (
                        <LeaveTypeMasterView
                            companyIdOverride={selectedCompanyId}
                            embedded
                            refreshTrigger={leaveTypeRefreshKey}
                        />
                    ) : isShiftMasterDefaultView ? (
                        <ShiftMasterView
                            companyIdOverride={selectedCompanyId}
                            embedded
                            refreshTrigger={shiftRefreshKey}
                        />
                    ) : isPermissionMasterDefaultView ? (
                        <PermissionMasterView
                            companyIdOverride={selectedCompanyId}
                            embedded
                            refreshTrigger={permissionRefreshKey}
                        />
                    ) : (
                    <div className="p-6 md:p-8 space-y-6">
                        {activeModule.id === 'attendance' ? (
                            /* Attendance Dedicated 2-Section View matching Image 5 */
                            <>
                                {/* SECTION 1: EXPORT */}
                                {renderTemplateExportSection('Export Attendance Template')}

                                {/* SECTION DIVIDER */}
                                <div className="relative my-4">
                                    <div className="absolute inset-0 flex items-center">
                                        <div className="w-full border-t border-gray-200"></div>
                                    </div>
                                    <div className="relative flex justify-center text-xs uppercase">
                                        <span className="bg-white px-4 font-bold text-gray-500 tracking-wider">
                                            Import Attendance Data (4 Formats Allowed)
                                        </span>
                                    </div>
                                </div>

                                {/* SECTION 2: IMPORT */}
                                <div className="space-y-4">
                                    <div className="flex items-start gap-3">
                                        <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center flex-shrink-0 shadow-2xs">
                                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                                            </svg>
                                        </div>
                                        <div>
                                            <div className="flex items-center gap-2">
                                                <span className="px-2 py-0.5 rounded-md bg-blue-600 text-white text-[10px] font-extrabold uppercase tracking-wider">
                                                    IMPORT
                                                </span>
                                                <h3 className="text-base font-bold text-gray-900">Import Attendance Data</h3>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Format Selector Pills (4 Formats) */}
                                    <div>
                                        <label className="block text-xs font-bold text-gray-800 uppercase tracking-wider mb-2">
                                            Select Import File Format: <span className="text-red-500">*</span>
                                        </label>
                                        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                                            {/* DAT */}
                                            <div
                                                onClick={() => handleAttendanceFormatChange('dat')}
                                                className={`flex items-center gap-2.5 p-3 rounded-xl border-2 cursor-pointer transition-all ${selectedAttendanceImportFormat === 'dat'
                                                    ? 'bg-purple-50 border-purple-500 shadow-2xs ring-1 ring-purple-500'
                                                    : 'bg-white border-gray-200 hover:border-gray-300 hover:bg-gray-50'
                                                    }`}
                                            >
                                                <div className={`w-4 h-4 rounded-full border-2 flex items-center justify-center ${selectedAttendanceImportFormat === 'dat' ? 'border-purple-600 bg-white' : 'border-gray-300'
                                                    }`}>
                                                    {selectedAttendanceImportFormat === 'dat' && <div className="w-2 h-2 rounded-full bg-purple-600" />}
                                                </div>
                                                <span className="px-1.5 py-0.5 rounded bg-purple-600 text-white text-[9px] font-bold uppercase tracking-wider">
                                                    DAT
                                                </span>
                                                <span className="text-xs font-bold text-gray-900">DAT (.dat)</span>
                                            </div>

                                            {/* PDF */}
                                            <div
                                                onClick={() => handleAttendanceFormatChange('pdf')}
                                                className={`flex items-center gap-2.5 p-3 rounded-xl border-2 cursor-pointer transition-all ${selectedAttendanceImportFormat === 'pdf'
                                                    ? 'bg-red-50 border-red-500 shadow-2xs ring-1 ring-red-500'
                                                    : 'bg-white border-gray-200 hover:border-gray-300 hover:bg-gray-50'
                                                    }`}
                                            >
                                                <div className={`w-4 h-4 rounded-full border-2 flex items-center justify-center ${selectedAttendanceImportFormat === 'pdf' ? 'border-red-600 bg-white' : 'border-gray-300'
                                                    }`}>
                                                    {selectedAttendanceImportFormat === 'pdf' && <div className="w-2 h-2 rounded-full bg-red-600" />}
                                                </div>
                                                <span className="px-1.5 py-0.5 rounded bg-red-600 text-white text-[9px] font-bold uppercase tracking-wider">
                                                    PDF
                                                </span>
                                                <span className="text-xs font-bold text-gray-900">PDF (.pdf)</span>
                                            </div>

                                            {/* CSV */}
                                            <div
                                                onClick={() => handleAttendanceFormatChange('csv')}
                                                className={`flex items-center gap-2.5 p-3 rounded-xl border-2 cursor-pointer transition-all ${selectedAttendanceImportFormat === 'csv'
                                                    ? 'bg-blue-50 border-blue-500 shadow-2xs ring-1 ring-blue-500'
                                                    : 'bg-white border-gray-200 hover:border-gray-300 hover:bg-gray-50'
                                                    }`}
                                            >
                                                <div className={`w-4 h-4 rounded-full border-2 flex items-center justify-center ${selectedAttendanceImportFormat === 'csv' ? 'border-blue-600 bg-white' : 'border-gray-300'
                                                    }`}>
                                                    {selectedAttendanceImportFormat === 'csv' && <div className="w-2 h-2 rounded-full bg-blue-600" />}
                                                </div>
                                                <span className="px-1.5 py-0.5 rounded bg-blue-600 text-white text-[9px] font-bold uppercase tracking-wider">
                                                    CSV
                                                </span>
                                                <span className="text-xs font-bold text-gray-900">CSV (.csv)</span>
                                            </div>

                                            {/* Excel */}
                                            <div
                                                onClick={() => handleAttendanceFormatChange('excel')}
                                                className={`flex items-center gap-2.5 p-3 rounded-xl border-2 cursor-pointer transition-all ${selectedAttendanceImportFormat === 'excel'
                                                    ? 'bg-emerald-50 border-emerald-500 shadow-2xs ring-1 ring-emerald-500'
                                                    : 'bg-white border-gray-200 hover:border-gray-300 hover:bg-gray-50'
                                                    }`}
                                            >
                                                <div className={`w-4 h-4 rounded-full border-2 flex items-center justify-center ${selectedAttendanceImportFormat === 'excel' ? 'border-emerald-600 bg-white' : 'border-gray-300'
                                                    }`}>
                                                    {selectedAttendanceImportFormat === 'excel' && <div className="w-2 h-2 rounded-full bg-emerald-600" />}
                                                </div>
                                                <span className="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[9px] font-bold uppercase tracking-wider">
                                                    X
                                                </span>
                                                <span className="text-xs font-bold text-gray-900">Excel (.xlsx, .xls)</span>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Upload Dropzone */}
                                    <div>
                                        <label className="block text-xs font-bold text-gray-700 mb-1.5">
                                            Upload Attendance File <span className="text-red-500">*</span>
                                        </label>
                                        <div
                                            role="button"
                                            tabIndex={0}
                                            onDrop={handleDrop}
                                            onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
                                            onDragLeave={() => setIsDragging(false)}
                                            onClick={() => fileInputRef.current?.click()}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter' || e.key === ' ') {
                                                    e.preventDefault();
                                                    fileInputRef.current?.click();
                                                }
                                            }}
                                            className={`border-2 border-dashed rounded-xl p-6 text-center cursor-pointer transition-all ${isDragging
                                                ? 'border-blue-500 bg-blue-50/50'
                                                : file
                                                    ? 'border-blue-400 bg-blue-50/20'
                                                    : 'border-gray-300 hover:border-gray-400 bg-gray-50/40'
                                                }`}
                                        >
                                            <input
                                                ref={fileInputRef}
                                                type="file"
                                                accept={getDropzoneAccept()}
                                                onChange={(e) => {
                                                    if (e.target.files && e.target.files.length > 0) {
                                                        handleFileSelected(e.target.files[0]);
                                                    }
                                                }}
                                                className="hidden"
                                            />

                                            <div className="w-12 h-12 mx-auto rounded-full bg-blue-50 text-blue-600 flex items-center justify-center mb-2.5">
                                                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
                                                </svg>
                                            </div>

                                            {file ? (
                                                <div>
                                                    <p className="text-sm font-bold text-gray-900">{file.name}</p>
                                                    <p className="text-xs text-gray-500 mt-0.5">
                                                        {(file.size / 1024).toFixed(1)} KB &bull;{' '}
                                                        {file.name.toLowerCase().endsWith('.dat') ? (
                                                            <span className="text-purple-600 font-bold">Biometric DAT punch log ready for synchronization</span>
                                                        ) : file.name.toLowerCase().endsWith('.pdf') ? (
                                                            <span className="text-red-600 font-bold">Attendance PDF report document ready for extraction</span>
                                                        ) : (
                                                            <span>{parsedRows.length} record(s) found</span>
                                                        )}{' '}
                                                        &bull; Click to replace file
                                                    </p>
                                                </div>
                                            ) : (
                                                <div>
                                                    <p className="text-xs font-bold text-gray-800">
                                                        Drop your attendance file here, or <span className="text-blue-600 underline">browse</span>
                                                    </p>
                                                    <p className="text-[11px] text-gray-500 mt-0.5">
                                                        Supports .dat, .pdf, .csv, .xlsx, .xls with columns matching the exported Attendance template
                                                    </p>
                                                </div>
                                            )}
                                        </div>

                                        {parsing && (
                                            <p className="text-xs text-blue-600 font-semibold mt-2 flex items-center gap-1.5">
                                                <svg className="animate-spin w-3.5 h-3.5" viewBox="0 0 24 24" fill="none">
                                                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path>
                                                </svg>
                                                Reading attendance file...
                                            </p>
                                        )}
                                    </div>
                                </div>
                            </>
                        ) : (
                            /* Standard Master Module View (Employee, Department, Designation, Sub-Department, Leave Type, Shift, Permission, Salary Structure) */
                            <div className="space-y-6">
                                {renderTemplateExportSection(`Export ${activeModule.name} Template`)}

                                <div className="relative my-4">
                                    <div className="absolute inset-0 flex items-center">
                                        <div className="w-full border-t border-gray-200"></div>
                                    </div>
                                    <div className="relative flex justify-center text-xs uppercase">
                                        <span className="bg-white px-4 font-bold text-gray-500 tracking-wider">
                                            Import {activeModule.name} Data
                                        </span>
                                    </div>
                                </div>

                                <div className="space-y-4">
                                    <label className="block text-xs font-bold text-gray-700 mb-1.5">
                                        Upload Filled {activeModule.name} Excel / CSV <span className="text-red-500">*</span>
                                    </label>

                                <div
                                    role="button"
                                    tabIndex={0}
                                    onDrop={handleDrop}
                                    onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
                                    onDragLeave={() => setIsDragging(false)}
                                    onClick={() => fileInputRef.current?.click()}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter' || e.key === ' ') {
                                            e.preventDefault();
                                            fileInputRef.current?.click();
                                        }
                                    }}
                                    className={`border-2 border-dashed rounded-xl p-6 text-center cursor-pointer transition-all ${isDragging
                                        ? 'border-blue-500 bg-blue-50/50'
                                        : file
                                            ? 'border-blue-400 bg-blue-50/20'
                                            : 'border-gray-300 hover:border-gray-400 bg-gray-50/40'
                                        }`}
                                >
                                    <input
                                        ref={fileInputRef}
                                        type="file"
                                        accept=".xlsx, .xls, .csv"
                                        onChange={(e) => {
                                            if (e.target.files && e.target.files.length > 0) {
                                                handleFileSelected(e.target.files[0]);
                                            }
                                        }}
                                        className="hidden"
                                    />

                                    <div className="w-12 h-12 mx-auto rounded-full bg-blue-50 text-blue-600 flex items-center justify-center mb-2.5">
                                        <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
                                        </svg>
                                    </div>

                                    {file ? (
                                        <div>
                                            <p className="text-sm font-bold text-gray-900">{file.name}</p>
                                            <p className="text-xs text-gray-500 mt-0.5">
                                                {(file.size / 1024).toFixed(1)} KB &bull; {parsedRows.length} record(s) found &bull; Click to replace file
                                            </p>
                                        </div>
                                    ) : (
                                        <div>
                                            <p className="text-xs font-bold text-gray-800">
                                                Drop your filled {activeModule.name} Excel file here, or <span className="text-blue-600 underline">browse</span>
                                            </p>
                                            <p className="text-[11px] text-gray-500 mt-0.5">
                                                Supports .xlsx, .xls, .csv with columns matching the exported {activeModule.name} template
                                            </p>
                                        </div>
                                    )}
                                </div>

                                {parsing && (
                                    <p className="text-xs text-blue-600 font-semibold mt-2 flex items-center gap-1.5">
                                        <svg className="animate-spin w-3.5 h-3.5" viewBox="0 0 24 24" fill="none">
                                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path>
                                        </svg>
                                        Reading Excel data...
                                    </p>
                                )}
                                </div>
                            </div>
                        )}

                        {/* Data Preview Table for Parsed Rows */}
                        {parsedRows.length > 0 && (
                            <div className="space-y-2 pt-2">
                                <div className="flex items-center justify-between">
                                    <h4 className="text-xs font-bold text-gray-700 uppercase tracking-wider">
                                        Data Preview ({parsedRows.length} {activeModule.name} Records)
                                    </h4>
                                    <button
                                        type="button"
                                        onClick={handleReset}
                                        className="text-xs text-red-600 hover:text-red-800 font-medium transition"
                                    >
                                        Clear File
                                    </button>
                                </div>

                                <div className="border border-gray-200 rounded-xl overflow-x-auto shadow-2xs">
                                    <table className="w-full text-left text-xs border-collapse">
                                        <thead className="bg-[#f8fafc] text-gray-700 border-b border-gray-200 font-bold">
                                            <tr>
                                                <th className="px-3 py-2.5 w-14 border-r border-gray-200 text-center">S.No</th>
                                                {activeModule.fields.map(field => (
                                                    <th key={field} className="px-3 py-2.5 border-r border-gray-200 whitespace-nowrap">
                                                        {field}
                                                    </th>
                                                ))}
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-gray-200 bg-white">
                                            {parsedRows.slice(0, 10).map((row, idx) => (
                                                <tr key={idx} className="hover:bg-gray-50/70 transition-colors">
                                                    <td className="px-3 py-2.5 border-r border-gray-200 font-mono text-gray-500">{idx + 1}</td>
                                                    {activeModule.fields.map(field => {
                                                        let val = row[field] ?? row[field.toLowerCase()];
                                                        if (val === undefined || val === null || val === '') {
                                                            const matchKey = Object.keys(row).find(k => k.trim().toLowerCase() === field.toLowerCase());
                                                            if (matchKey) val = row[matchKey];
                                                        }
                                                        if (val === undefined || val === null || val === '') {
                                                            const norm = field.toLowerCase();
                                                            if (norm.includes('employee id') || norm === 'id') {
                                                                val = row['Employee ID'] ?? row['Emp ID'] ?? row['Emp Code'] ?? row['employee_id'] ?? row['employeeId'] ?? row['emp_id'] ?? row['id'];
                                                            } else if (norm === 'name' || norm.includes('employee name')) {
                                                                val = row['Name'] ?? row['Employee Name'] ?? row['name'] ?? row['employee_name'] ?? row['Full Name'];
                                                            } else if (norm.includes('salary type')) {
                                                                val = row['Salary Type'] ?? row['salary_type'] ?? row['salaryType'] ?? row['SalaryType'];
                                                            } else if (norm === 'ctc' || norm.includes('monthly ctc')) {
                                                                val = row['CTC'] ?? row['Monthly CTC'] ?? row['ctc'] ?? row['monthly_ctc'] ?? row['Salary'] ?? row['salary'];
                                                            } else if (norm.includes('in time')) {
                                                                val = row['In Time (hh:mm:ss)'] ?? row['In Time'] ?? row['in_time'] ?? row['inTime'] ?? row['InTime'] ?? row['Check In'] ?? row['check_in'];
                                                            } else if (norm.includes('out time')) {
                                                                val = row['Out Time (hh:mm:ss)'] ?? row['Out Time'] ?? row['out_time'] ?? row['outTime'] ?? row['OutTime'] ?? row['Check Out'] ?? row['check_out'];
                                                            } else if (norm === 'date') {
                                                                val = row['Date'] ?? row['date'] ?? row['Attendance Date'] ?? row['attendance_date'];
                                                            }
                                                        }
                                                        val = formatExcelCellValue(val, field);
                                                        if (val === undefined || val === null || val === '') val = '-';
                                                        const isStatus = field.toLowerCase().includes('status');

                                                        if (isStatus) {
                                                            const str = String(val).toLowerCase();
                                                            const isActive = str === 'active' || str === '1' || str === 'true';
                                                            return (
                                                                <td key={field} className="px-3 py-2.5 border-r border-gray-200 whitespace-nowrap">
                                                                    <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${isActive ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'
                                                                        }`}>
                                                                        {isActive ? 'Active' : 'Inactive'}
                                                                    </span>
                                                                </td>
                                                            );
                                                        }

                                                        return (
                                                            <td key={field} className="px-3 py-2.5 border-r border-gray-200 text-gray-800 font-medium whitespace-nowrap">
                                                                {String(val) || '-'}
                                                            </td>
                                                        );
                                                    })}
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                                {parsedRows.length > 10 && (
                                    <p className="text-[11px] text-gray-500 italic text-right">
                                        Showing first 10 of {parsedRows.length} rows. All {parsedRows.length} will be imported.
                                    </p>
                                )}
                            </div>
                        )}

                        {/* Bottom Actions Bar */}
                        <div className="flex items-center justify-end gap-3 pt-4 border-t border-gray-100">
                            <button
                                type="button"
                                onClick={() => {
                                    handleReset();
                                    if (activeModule.id === 'employee') {
                                        setEmployeeImportExportOpen(false);
                                    } else if (activeModule.id === 'department') {
                                        setDepartmentImportExportOpen(false);
                                    } else if (activeModule.id === 'designation') {
                                        setDesignationImportExportOpen(false);
                                    } else if (activeModule.id === 'subdepartment') {
                                        setSubdepartmentImportExportOpen(false);
                                    } else if (activeModule.id === 'leavetype' || activeModule.id === 'leave_type') {
                                        setLeaveTypeImportExportOpen(false);
                                    } else if (activeModule.id === 'shift' || activeModule.id === 'shift_master') {
                                        setShiftImportExportOpen(false);
                                    } else if (activeModule.id === 'permission') {
                                        setPermissionImportExportOpen(false);
                                    }
                                }}
                                disabled={importing}
                                className="px-5 py-2.5 rounded-xl border border-gray-300 text-gray-700 text-sm font-semibold hover:bg-gray-50 transition"
                            >
                                Cancel
                            </button>

                            <button
                                type="button"
                                onClick={handleImportData}
                                disabled={
                                    importing ||
                                    !!importSuccess ||
                                    (activeModule.id === 'attendance' ? !file : parsedRows.length === 0) ||
                                    !selectedCompanyId ||
                                    !hasCreatePerm
                                }
                                className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-sm font-semibold shadow-sm transition disabled:opacity-50 inline-flex items-center gap-2"
                            >
                                {importing ? (
                                    <>
                                        <svg className="animate-spin w-4 h-4 text-white" viewBox="0 0 24 24" fill="none">
                                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path>
                                        </svg>
                                        {activeModule.id === 'attendance' ? 'Importing Attendance...' : `Creating ${activeModule.name}...`}
                                    </>
                                ) : (
                                    <>
                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                                        </svg>
                                        {activeModule.id === 'attendance' ? 'Import Attendance' : `Create / Import ${activeModule.name}`}
                                    </>
                                )}
                            </button>
                        </div>
                    </div>
                    )}
                </div>

                {/* How it works guidance */}
                {!isEmployeeMasterDefaultView && !isDepartmentMasterDefaultView && !isDesignationMasterDefaultView && !isSubdepartmentMasterDefaultView && !isLeaveTypeMasterDefaultView && !isShiftMasterDefaultView && !isPermissionMasterDefaultView && (
                <div className="bg-blue-50/50 border border-blue-100 rounded-2xl p-4 text-xs text-blue-900 flex items-start gap-2.5">
                    <svg className="w-4 h-4 text-blue-600 mt-0.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    <div>
                        <p className="font-bold">Simple 3-Step Import Workflow:</p>
                        <p className="text-blue-800 mt-0.5">
                            <strong>1. Select Module:</strong> Choose the module above (Employee, Department, Designation, Sub-Department, Leave Types, Shifts, Salary Structure, or Attendance).<br />
                            <strong>2. Export & Fill:</strong> Click <em>Export Template</em> to download the Excel or CSV sheet with expected columns, fill in your records, and save.<br />
                            <strong>3. Import & Sync:</strong> Upload the filled file (or biometric DAT / PDF report for attendance) and click <em>Create / Import</em>. The records are immediately created and visible across Pay+!
                        </p>
                    </div>
                </div>
                )}
            </div>
        </div>
    );
}
