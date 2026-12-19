'use client';

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { getEmployeeDisplayName } from '@/lib/utils/employeeFilter';
import { rankStaticSearchItems } from '@/lib/utils/searchMatch';
import {
    Search,
    X,
    User,
    Building2,
    CalendarCheck,
    Calendar,
    CreditCard,
    Settings,
    FileSpreadsheet,
    Clock,
    Shield,
    Users,
    Briefcase,
    ArrowRight,
    Loader2,
    CornerDownLeft,
    Sparkles,
} from 'lucide-react';

interface StaticItem {
    id: string;
    title: string;
    category: 'Master' | 'Master Setup' | 'Settings' | 'Process - Entry' | 'Salary Process' | 'Enquiry / Reports' | 'Pages' | 'Attendance' | 'Payroll' | 'Leave' | 'Organization' | 'Communications' | 'Actions';
    description: string;
    href: string;
    keywords: string[];
    icon: any;
}

const STATIC_SEARCH_ITEMS: StaticItem[] = [
    // Master & Master Setup
    {
        id: 'master-data-import',
        title: 'Master Setup',
        category: 'Master Setup',
        description: 'Bulk import & master records (Employee, Dept, Desig, Shifts, Leaves)',
        href: '/import',
        keywords: ['master setup', 'data import', 'import', 'master import', 'excel', 'csv', 'bulk import'],
        icon: FileSpreadsheet,
    },
    {
        id: 'employees',
        title: 'Employee',
        category: 'Master Setup',
        description: 'Master Setup • Manage, view, filter & import employee master records',
        href: '/import?module=employee',
        keywords: ['employee', 'employee master', 'employee list', 'staff', 'workers', 'list', 'directory', 'emp', 'personnel', 'master setup', 'data import', 'import', 'import employee'],
        icon: User,
    },
    {
        id: 'company',
        title: 'Company',
        category: 'Master',
        description: 'Company info, address, bank details & logo',
        href: '/company',
        keywords: ['company', 'company details', 'organization', 'firm', 'business', 'srt', 'sri ram tools', 'address', 'gst', 'pan'],
        icon: Building2,
    },
    {
        id: 'leave-types',
        title: 'Leave Types',
        category: 'Master Setup',
        description: 'Master Setup • Manage, view and configure leave categories (CL, SL, PL, EL)',
        href: '/import?module=leavetype',
        keywords: ['leave types', 'leave type', 'leave', 'cl', 'sl', 'pl', 'el', 'paid leave', 'master setup', 'data import', 'import', 'import leave types'],
        icon: CalendarCheck,
    },
    {
        id: 'departments',
        title: 'Department',
        category: 'Master Setup',
        description: 'Master Setup • Manage, view and import company departments',
        href: '/import?module=department',
        keywords: ['department', 'departments', 'dept', 'division', 'production', 'quality', 'manager', 'master setup', 'data import', 'import', 'import department'],
        icon: Building2,
    },
    {
        id: 'subdepartments',
        title: 'Sub-Department',
        category: 'Master Setup',
        description: 'Master Setup • Manage, view and import sub-department categories',
        href: '/import?module=subdepartment',
        keywords: ['subdepartment', 'sub-department', 'sub departments', 'sub dept', 'category', 'subcategory', 'master setup', 'data import', 'import', 'import sub department'],
        icon: Building2,
    },
    {
        id: 'designations',
        title: 'Designation',
        category: 'Master Setup',
        description: 'Master Setup • Manage, view and import job designations & hierarchy',
        href: '/import?module=designation',
        keywords: ['designation', 'designations', 'role', 'title', 'operator', 'engineer', 'manager', 'master setup', 'data import', 'import', 'import designation'],
        icon: Briefcase,
    },
    {
        id: 'shifts',
        title: 'Shift Master',
        category: 'Master Setup',
        description: 'Master Setup • Manage, view and configure work shifts & grace periods',
        href: '/import?module=shift',
        keywords: ['shift', 'shift master', 'shift management', 'shift timings', 'work hours', 'morning shift', 'night shift', 'grace in', 'grace out', 'master setup', 'data import', 'import', 'import shift'],
        icon: Clock,
    },
    {
        id: 'permission-master',
        title: 'Permission Master',
        category: 'Master Setup',
        description: 'Configure employee permission types and monthly limits',
        href: '/import?module=permission',
        keywords: ['permission', 'permission master', 'security master', 'master setup'],
        icon: Shield,
    },
    {
        id: 'users',
        title: 'User Management',
        category: 'Settings',
        description: 'System login accounts, usernames & roles',
        href: '/user',
        keywords: ['user', 'users', 'user management', 'system users', 'login', 'operator', 'accounts', 'password', 'admin'],
        icon: Users,
    },

    // Settings
    {
        id: 'holidays',
        title: 'Holidays',
        category: 'Settings',
        description: 'Manage company holidays and weekly-off calendar',
        href: '/leave_allocation',
        keywords: ['holidays', 'holiday calendar', 'holiday allocation', 'week off'],
        icon: CalendarCheck,
    },
    {
        id: 'role-permission',
        title: 'Role Management',
        category: 'Settings',
        description: 'Granular permissions matrix per system role',
        href: '/role-permission',
        keywords: ['role management', 'role permission', 'access matrix', 'rbac', 'security matrix'],
        icon: Shield,
    },
    {
        id: 'rules',
        title: 'Late Penalty Rule',
        category: 'Settings',
        description: 'System configurations, late rules & penalties',
        href: '/settings/rules',
        keywords: ['late penalty rule', 'rules setup', 'rules', 'policies', 'settings', 'late penalty', 'working days'],
        icon: Settings,
    },
    {
        id: 'approval-hierarchy',
        title: 'Approval Hierarchy',
        category: 'Settings',
        description: 'Manage approval levels & department reporting hierarchy',
        href: '/settings/hierarchy',
        keywords: ['approval hierarchy', 'hierarchy', 'reporting to', 'levels', 'tiers', 'workflow', 'settings'],
        icon: Settings,
    },
    {
        id: 'backup',
        title: 'Backup and Restore',
        category: 'Settings',
        description: 'Create database snapshots or restore backups',
        href: '/settings/backup',
        keywords: ['backup and restore', 'backup', 'restore', 'export database', 'sql dump', 'data safety'],
        icon: Settings,
    },
    {
        id: 'license-management',
        title: 'License Management',
        category: 'Settings',
        description: 'View active license dates, validation days, history, and renew key',
        href: '/settings/license',
        keywords: ['license', 'licence', 'license management', 'license history', 'renew', 'expiry', 'validation days'],
        icon: Settings,
    },

    // Process - Entry
    {
        id: 'biometric-sync',
        title: 'Bio-metric Sync',
        category: 'Process - Entry',
        description: 'Connect and pull punch logs from biometric machine',
        href: '/biometric-sync',
        keywords: ['bio-metric sync', 'biometric', 'fingerprint', 'zkteco', 'device sync', 'zk', 'machine', 'quick actions', 'quick action', 'quick'],
        icon: CalendarCheck,
    },
    {
        id: 'attendance-manual-entry',
        title: 'Attendance Manual Entry',
        category: 'Process - Entry',
        description: 'Individual employee manual punch and time entry',
        href: '/attendance_manual_entry',
        keywords: ['attendance manual entry', 'manual entry', 'punch entry', 'correction', 'adjust punch'],
        icon: Clock,
    },
    {
        id: 'shift-assignment',
        title: 'Shift Change / Assignment',
        category: 'Process - Entry',
        description: 'Assign shifts and rosters to employees',
        href: '/shift-assignment',
        keywords: ['shift change', 'assign shift', 'shift assignment', 'roster', 'shift roster'],
        icon: Clock,
    },
    // {
    //     id: 'shift-transfer',
    //     title: 'Shift Transfer',
    //     category: 'Process - Entry',
    //     description: 'Temporarily transfer an employee to another shift for a date range',
    //     href: '/shift-transfer',
    //     keywords: ['shift transfer', 'temporary shift', 'leave replacement', 'cover shift', 'shift swap'],
    //     icon: Clock,
    // },
    {
        id: 'manual-ot-entry',
        title: 'OT Entry',
        category: 'Process - Entry',
        description: 'Record employee overtime hours',
        href: '/manual_ot_entry',
        keywords: ['ot entry', 'bulk ot', 'overtime entry', 'ot hours', 'extra hours'],
        icon: Clock,
    },
    {
        id: 'advance-deduction',
        title: 'Advance & Deduction',
        category: 'Process - Entry',
        description: 'Manage employee salary advances and EMI deductions',
        href: '/payroll/advance-deduction',
        keywords: ['advance & deduction', 'advance', 'loan', 'deduction', 'emi', 'salary advance'],
        icon: CreditCard,
    },
    {
        id: 'leave-entitlements',
        title: 'Leave Apply',
        category: 'Process - Entry',
        description: 'View and update employee leave balances and entitlements',
        href: '/leave-entitlements',
        keywords: ['leave apply', 'leave updates', 'leave entitlements', 'leave balance', 'used leave'],
        icon: CalendarCheck,
    },
    {
        id: 'employee-leave-entitlements',
        title: 'Leave Allocation',
        category: 'Process - Entry',
        description: 'Allocate and configure yearly leave days per employee',
        href: '/employee-leave-entitlements',
        keywords: ['leave entitlements', 'leave allocation', 'allocate leave', 'total allocated', 'casual leave'],
        icon: CalendarCheck,
    },
    {
        id: 'leave-requests',
        title: 'Leave Approval',
        category: 'Process - Entry',
        description: 'Review and approve/reject staff leave applications',
        href: '/leave-request',
        keywords: ['leave approval', 'leave request approval', 'leave requests', 'leave applications', 'approve leave', 'casual leave', 'sick leave', 'quick actions', 'quick action', 'quick'],
        icon: CalendarCheck,
    },
    {
        id: 'mess-settings',
        title: 'Mess Whatsapp Alert',
        category: 'Process - Entry',
        description: 'Configure automated WhatsApp mess count alerts',
        href: '/mess-settings',
        keywords: ['mess whatsapp alert', 'mess', 'whatsapp', 'alerts', 'food count', 'notifications'],
        icon: Settings,
    },
    {
        id: 'transfer',
        title: 'Employee Transfers',
        category: 'Process - Entry',
        description: 'Transfer employees between departments or branches',
        href: '/transfer',
        keywords: ['employee transfers', 'transfer', 'movement', 'relocate', 'department transfer', 'branch transfer'],
        icon: ArrowRight,
    },
    {
        id: 'permissions',
        title: 'Permission Management',
        category: 'Process - Entry',
        description: 'Manage and approve staff permissions',
        href: '/permissions',
        keywords: ['permission management', 'permissions', 'staff permissions', 'access control'],
        icon: Shield,
    },
    {
        id: 'driver-trips',
        title: 'Driver Trips',
        category: 'Process - Entry',
        description: 'Track driver transport trips and allowances',
        href: '/driver_trips',
        keywords: ['driver trips', 'transport', 'vehicle', 'driver allowance'],
        icon: Briefcase,
    },

    // Salary Process
    {
        id: 'salary-structure',
        title: 'Salary Structure',
        category: 'Salary Process',
        description: 'Configure CTC, basic, HRA, DA, PF, ESI components',
        href: '/salary/structure',
        keywords: ['salary structure', 'salary process', 'salary structure master', 'ctc', 'basic salary', 'hra', 'pf', 'esi', 'allowances'],
        icon: CreditCard,
    },
    {
        id: 'payroll-dashboard',
        title: 'Payroll Dashboard',
        category: 'Salary Process',
        description: 'Monthly payroll summary, status and overview',
        href: '/payroll',
        keywords: ['payroll', 'payroll dashboard', 'salary', 'wages', 'earnings', 'payslip', 'payout'],
        icon: CreditCard,
    },
    {
        id: 'payroll-salary-calculation',
        title: 'Salary Calculation',
        category: 'Salary Process',
        description: 'Unified wage & salary calculation for Monthly, Weekly, Daily, and Hourly employees',
        href: '/payroll/salary-calculation',
        keywords: ['salary calculation', 'calculate monthly', 'calculate weekly', 'calculate daily', 'calculate hourly', 'run payroll', 'wage calculation', 'quick actions', 'quick action', 'quick'],
        icon: CreditCard,
    },
    {
        id: 'consolidated-slips',
        title: 'Consolidated Slips',
        category: 'Salary Process',
        description: 'Generate, print and export bulk salary slips',
        href: '/consolidated_salary_slip',
        keywords: ['consolidate salary', 'consolidated salary', 'consolidated slips', 'payslips', 'salary slip', 'bulk slips', 'print slips', 'pdf payslip', 'quick actions', 'quick action', 'quick'],
        icon: FileSpreadsheet,
    },

    // Enquiry / Reports
    {
        id: 'payroll-ot-amount',
        title: 'OT Report',
        category: 'Enquiry / Reports',
        description: 'View employee overtime hours and payout reports',
        href: '/payroll/ot-amount',
        keywords: ['ot report', 'ot amount', 'overtime report', 'overtime (ot) report', 'overtime payout', 'ot pay', 'extra pay'],
        icon: CreditCard,
    },
    {
        id: 'payroll-ot-payout',
        title: 'OT Payout',
        category: 'Salary Process',
        description: 'Manage accumulated unpaid OT and full/partial OT settlements',
        href: '/payroll/ot-payout',
        keywords: ['ot payout', 'ot settlement', 'unpaid ot', 'accumulated ot', 'overtime payout', 'ot pay'],
        icon: CreditCard,
    },
    {
        id: 'advance-report',
        title: 'Advance Report',
        category: 'Enquiry / Reports',
        description: 'Employee-wise advance ledger, department balances & recovery tracking',
        href: '/reports/advance-report',
        keywords: ['advance report', 'advance', 'advance ledger', 'recovery', 'mess fees', 'pending advance', 'reports'],
        icon: CreditCard,
    },
    {
        id: 'payroll-split-amount',
        title: 'Split Amount',
        category: 'Enquiry / Reports',
        description: 'Split salary disbursement rules & distribution',
        href: '/payroll/split-amount',
        keywords: ['split amount', 'salary split', 'bank split'],
        icon: CreditCard,
    },
    {
        id: 'transfer-history',
        title: 'Transfer History',
        category: 'Enquiry / Reports',
        description: 'Audit history of employee department transfers',
        href: '/transfer-history',
        keywords: ['transfer history', 'past transfers', 'logs'],
        icon: Clock,
    },
    {
        id: 'dept-history',
        title: 'Department History',
        category: 'Enquiry / Reports',
        description: 'Historical report of departmental employee changes',
        href: '/reports/department-history',
        keywords: ['department history', 'history report', 'dept changes'],
        icon: FileSpreadsheet,
    },
    {
        id: 'attendance-records',
        title: 'Attendance Records & Reports',
        category: 'Enquiry / Reports',
        description: 'Day, week and month wise attendance records and reports',
        href: '/attendance-records',
        keywords: ['attendance records', 'attendance reports', 'attendance record & reports', 'daily logs', 'status', 'present', 'absent', 'reports', 'quick actions', 'quick action', 'quick'],
        icon: CalendarCheck,
    },
    {
        id: 'pf-report',
        title: 'PF Report',
        category: 'Enquiry / Reports',
        description: 'Monthly Provident Fund (EPF & EPS) statement, challan summary & ECR export',
        href: '/reports/pf-report',
        keywords: ['pf', 'pf report', 'provident fund', 'epf', 'eps', 'uan', 'ecr', 'challan', 'statutory', 'reports'],
        icon: FileSpreadsheet,
    },
    {
        id: 'tds-report',
        title: 'TDS Report',
        category: 'Enquiry / Reports',
        description: 'Monthly & Financial Year TDS deduction report with Excel and PDF export',
        href: '/reports/tds-report',
        keywords: ['tds', 'tds report', 'income tax', 'tax', 'deduction', 'fy ledger', 'statutory', 'reports'],
        icon: FileSpreadsheet,
    },

    // Employees
    {
        id: 'add-employee',
        title: 'Add New Employee',
        category: 'Actions',
        description: 'Register a new employee into the system',
        href: '/employee/add',
        keywords: ['add employee', 'new employee', 'register employee', 'create employee', 'hire'],
        icon: User,
    },

    // Attendance
    {
        id: 'attendance-group-entry',
        title: 'Attendance Group Entry',
        category: 'Attendance',
        description: 'Grid-based bulk attendance entry for all employees',
        href: '/attendance_group_entry',
        keywords: ['group entry', 'attendance group entry', 'bulk attendance', 'attendance grid', 'holiday', 'half day'],
        icon: CalendarCheck,
    },
    {
        id: 'overtime-rules',
        title: 'OT Rule',
        category: 'Settings',
        description: 'Configure OT eligibility, thresholds and rate rules',
        href: '/overtime-rules',
        keywords: ['overtime rules', 'ot rule', 'ot rules', 'ot policy', 'ot rate', 'min hours', 'pre shift ot'],
        icon: Settings,
    },

    // Payroll
    {
        id: 'itd',
        title: 'Income Tax Declarations (ITD)',
        category: 'Payroll',
        description: 'Employee IT declarations, 80C, 80D tax savings',
        href: '/itd',
        keywords: ['itd', 'income tax', 'tax declaration', '80c', '80d', 'regime', 'tds'],
        icon: FileSpreadsheet,
    },

];

// Query cache for instant response on backspace/repeated keystrokes
const searchCache = new Map<string, any>();

interface SidebarSearchBarProps {
    collapsed: boolean;
    setCollapsed?: (val: boolean) => void;
}

export default function SidebarSearchBar({ collapsed, setCollapsed }: SidebarSearchBarProps) {
    const router = useRouter();
    const [query, setQuery] = useState('');
    const [isOpen, setIsOpen] = useState(false);
    const [loading, setLoading] = useState(false);
    const [selectedIndex, setSelectedIndex] = useState(0);

    const [serverResults, setServerResults] = useState<{
        employees: any[];
        departments: any[];
        designations: any[];
        companies: any[];
    }>({
        employees: [],
        departments: [],
        designations: [],
        companies: [],
    });

    const inputRef = useRef<HTMLInputElement>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const abortControllerRef = useRef<AbortController | null>(null);

    // Global keyboard shortcut: Ctrl+K, Cmd+K, or /
    useEffect(() => {
        const handleGlobalKeyDown = (e: KeyboardEvent) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
                e.preventDefault();
                if (collapsed && setCollapsed) {
                    setCollapsed(false);
                }
                setTimeout(() => {
                    inputRef.current?.focus();
                }, 50);
                return;
            }

            if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement)?.tagName)) {
                e.preventDefault();
                if (collapsed && setCollapsed) {
                    setCollapsed(false);
                }
                setTimeout(() => {
                    inputRef.current?.focus();
                }, 50);
            }
        };

        window.addEventListener('keydown', handleGlobalKeyDown);
        return () => window.removeEventListener('keydown', handleGlobalKeyDown);
    }, [collapsed, setCollapsed]);

    // Close on click outside
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
                setIsOpen(false);
            }
        };

        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    // 1. Instant client-side filtering & word-prefix ranking
    const clientMatches = useMemo(() => {
        return rankStaticSearchItems(STATIC_SEARCH_ITEMS, query);
    }, [query]);

    // 2. Instant live backend fetching triggered immediately on every keystroke
    const fetchLiveResults = useCallback(async (searchTerm: string) => {
        const trimmed = searchTerm.trim();
        if (!trimmed) {
            setServerResults({ employees: [], departments: [], designations: [], companies: [] });
            setLoading(false);
            return;
        }

        const cacheKey = trimmed.toLowerCase();
        if (searchCache.has(cacheKey)) {
            setServerResults(searchCache.get(cacheKey));
            setLoading(false);
            return;
        }

        if (abortControllerRef.current) {
            abortControllerRef.current.abort();
        }

        const controller = new AbortController();
        abortControllerRef.current = controller;
        setLoading(true);

        try {
            const res = await authenticatedFetch(`/api/search?q=${encodeURIComponent(trimmed)}`, {
                signal: controller.signal,
            });

            if (!res.ok) {
                return;
            }

            const data = await res.json();
            if (data.success) {
                const results = {
                    employees: data.employees || [],
                    departments: data.departments || [],
                    designations: data.designations || [],
                    companies: data.companies || [],
                };
                searchCache.set(cacheKey, results);
                setServerResults(results);
            }
        } catch (err: any) {
            if (err.name !== 'AbortError') {
                // Silently handle transient search notices
            }
        } finally {
            setLoading(false);
        }
    }, []);

    const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const val = e.target.value;
        setQuery(val);
        const hasText = val.trim().length > 0;
        setIsOpen(hasText);
        setSelectedIndex(0);
        if (hasText) {
            fetchLiveResults(val);
        } else {
            setServerResults({ employees: [], departments: [], designations: [], companies: [] });
        }
    };

    interface NavigableItem {
        key: string;
        type: 'page' | 'employee' | 'department' | 'company' | 'designation';
        title: string;
        subtitle?: string;
        tag?: string;
        href: string;
        icon?: any;
    }

    const flatItems = useMemo<NavigableItem[]>(() => {
        const list: NavigableItem[] = [];

        // 1. Pages / Actions
        clientMatches.forEach(item => {
            list.push({
                key: `page-${item.id}`,
                type: 'page',
                title: item.title,
                subtitle: item.description,
                tag: item.category,
                href: item.href,
                icon: item.icon,
            });
        });

        // 2. Employees from server
        serverResults.employees.forEach(emp => {
            const name = emp.full_name || getEmployeeDisplayName(emp,'Employee');
            const subtitle = [emp.pr_department_name, emp.pr_designation_name, emp.pr_phone].filter(Boolean).join(' • ');
            list.push({
                key: `emp-${emp.pr_employee_id}`,
                type: 'employee',
                title: name,
                subtitle,
                tag: `EMP #${emp.pr_employee_id}`,
                href: `/employee/${emp.pr_employee_id}`,
                icon: User,
            });
        });

        // 3. Departments
        serverResults.departments.forEach(dept => {
            list.push({
                key: `dept-${dept.pr_department_id}`,
                type: 'department',
                title: dept.pr_department_name,
                subtitle: 'Department (Master Setup)',
                tag: 'Master Setup',
                href: '/import?module=department',
                icon: Building2,
            });
        });

        // 4. Designations
        serverResults.designations.forEach(desig => {
            list.push({
                key: `desig-${desig.pr_designation_id}`,
                type: 'designation',
                title: desig.pr_designation_name,
                subtitle: 'Designation (Master Setup)',
                tag: 'Master Setup',
                href: '/import?module=designation',
                icon: Briefcase,
            });
        });

        // 4. Companies
        serverResults.companies.forEach(comp => {
            list.push({
                key: `comp-${comp.pr_company_id}`,
                type: 'company',
                title: comp.pr_company_name,
                subtitle: comp.pr_company_code ? `Code: ${comp.pr_company_code}` : 'Company',
                tag: 'Company',
                href: '/company',
                icon: Building2,
            });
        });

        return list;
    }, [clientMatches, serverResults]);

    const handleSelect = (item: NavigableItem) => {
        setIsOpen(false);
        setQuery('');
        router.push(item.href);
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        e.stopPropagation(); // Stop GlobalNavigation from triggering Enter-as-tab

        if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (!isOpen) {
                if (query.trim().length > 0) setIsOpen(true);
                return;
            }
            setSelectedIndex(prev => (prev < flatItems.length - 1 ? prev + 1 : 0));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            if (!isOpen) {
                if (query.trim().length > 0) setIsOpen(true);
                return;
            }
            setSelectedIndex(prev => (prev > 0 ? prev - 1 : Math.max(0, flatItems.length - 1)));
        } else if (e.key === 'Enter') {
            e.preventDefault();
            if (flatItems.length > 0 && selectedIndex >= 0 && selectedIndex < flatItems.length) {
                handleSelect(flatItems[selectedIndex]);
            }
        } else if (e.key === 'Escape') {
            e.preventDefault();
            setIsOpen(false);
            inputRef.current?.blur();
        }
    };

    const handleClear = () => {
        setQuery('');
        setServerResults({ employees: [], departments: [], designations: [], companies: [] });
        setIsOpen(false);
        inputRef.current?.focus();
        setSelectedIndex(0);
    };

    const renderHighlighted = (text: string, highlight: string) => {
        if (!highlight.trim() || !text) return text;
        const regex = new RegExp(`(${highlight.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
        const parts = text.split(regex);
        return parts.map((part, i) =>
            regex.test(part) ? (
                <span key={i} className="text-blue-600 font-bold bg-blue-50 px-0.5 rounded">
                    {part}
                </span>
            ) : (
                part
            )
        );
    };

    const totalResultsCount = flatItems.length;

    return (
        <div
            ref={containerRef}
            data-search-bar="true"
            style={{
                position: 'relative',
                margin: collapsed ? '6px 8px 4px' : '6px 8px 4px',
                zIndex: 9999,
            }}
        >
            {/* Input Container */}
            {collapsed ? (
                // Collapsed state: Compact icon button
                <button
                    onClick={() => {
                        if (setCollapsed) setCollapsed(false);
                        setTimeout(() => {
                            inputRef.current?.focus();
                            if (query.trim().length > 0) {
                                setIsOpen(true);
                            }
                        }, 50);
                    }}
                    title="Search modules & employees"
                    className="flex items-center justify-center w-10 h-8 mx-auto rounded-lg text-slate-600 hover:text-blue-600 hover:bg-blue-50/80 transition-all border border-transparent hover:border-blue-200 focus:outline-none"
                    style={{ cursor: 'pointer' }}
                >
                    <Search className="w-4 h-4" />
                </button>
            ) : (
                // Expanded state: Sleek search input box above Home
                <div
                    onClick={() => inputRef.current?.focus()}
                    className={`group relative flex items-center w-full h-[40px] px-3 rounded-xl border transition-all duration-200 cursor-text shadow-2xs ${
                        isOpen || query
                            ? 'bg-white border-blue-500 ring-2 ring-blue-500/20 shadow-xs'
                            : 'bg-slate-50/90 hover:bg-white border-slate-200 hover:border-slate-300 hover:shadow-xs'
                    }`}
                    style={{
                        fontFamily: "'Times New Roman', Times, serif",
                    }}
                >
                    {loading ? (
                        <Loader2 className="w-[18px] h-[18px] text-blue-600 animate-spin flex-shrink-0" />
                    ) : (
                        <Search className={`w-[18px] h-[18px] flex-shrink-0 transition-colors duration-150 ${isOpen || query ? 'text-blue-600' : 'text-slate-400 group-hover:text-slate-600'}`} />
                    )}

                    <input
                        ref={inputRef}
                        data-search-input="true"
                        type="text"
                        value={query}
                        onChange={handleInputChange}
                        onKeyDown={handleKeyDown}
                        onFocus={() => {
                            if (query.trim().length > 0) {
                                setIsOpen(true);
                            }
                        }}
                        placeholder="Search modules, employees..."
                        className="w-full bg-transparent border-0 outline-none text-[15px] text-slate-900 placeholder:text-slate-400 ml-2 py-1 font-medium tracking-normal leading-normal"
                        style={{
                            fontFamily: "'Times New Roman', Times, serif",
                            fontSize: '15px',
                            fontWeight: 500,
                            color: '#0f172a',
                            letterSpacing: '0.01em',
                            caretColor: '#2563eb',
                            lineHeight: '22px',
                        }}
                        autoComplete="off"
                        spellCheck="false"
                    />

                    {query && (
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                handleClear();
                            }}
                            className="p-1 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 flex-shrink-0 focus:outline-none transition-colors"
                            title="Clear search"
                        >
                            <X className="w-3.5 h-3.5" />
                        </button>
                    )}
                </div>
            )}

            {/* Backdrop to dim sidebar behind search popover */}
            {isOpen && query.trim().length > 0 && (
                <div
                    onClick={() => setIsOpen(false)}
                    style={{
                        position: 'fixed',
                        inset: 0,
                        backgroundColor: 'rgba(15, 23, 42, 0.2)',
                        backdropFilter: 'blur(1px)',
                        zIndex: 99990,
                    }}
                />
            )}

            {/* Results Dropdown directly below the search bar */}
            {isOpen && query.trim().length > 0 && (
                <div
                    className="sidebar-search-popover bg-slate-50/95 rounded-2xl overflow-hidden text-left animate-in fade-in zoom-in-95 duration-100"
                    style={{
                        position: 'absolute',
                        top: 'calc(100% + 8px)',
                        left: collapsed ? 0 : '-4px',
                        width: collapsed ? '280px' : 'calc(100% + 8px)',
                        maxHeight: '480px',
                        display: 'flex',
                        flexDirection: 'column',
                        zIndex: 999999,
                        border: '2px solid #2563eb',
                        boxShadow: '0 25px 60px -12px rgba(15, 23, 42, 0.4), 0 8px 24px -4px rgba(37, 99, 235, 0.25)',
                        fontFamily: "'Times New Roman', Times, serif",
                    }}
                >
                    {/* Header bar / Status with Blue Gradient */}
                    <div className="flex items-center justify-between px-3.5 py-2.5 bg-gradient-to-r from-blue-600 via-indigo-600 to-blue-700 text-white text-[12px] font-semibold border-b border-blue-500/30">
                        <div className="flex items-center gap-2">
                            <Search className="w-3.5 h-3.5 text-white/90" />
                            <span>Results for &ldquo;<span className="underline decoration-white/40">{query.trim()}</span>&rdquo;</span>
                            <span className="inline-flex items-center px-2 py-0.5 bg-white/20 text-white rounded-full text-[10.5px] font-bold border border-white/30">
                                {totalResultsCount}
                            </span>
                        </div>
                        {loading && (
                            <span className="flex items-center gap-1 text-[11px] text-white/90">
                                <Loader2 className="w-3 h-3 animate-spin" /> Live
                            </span>
                        )}
                    </div>

                    {/* Scrollable Results List */}
                    <div className="overflow-y-auto p-2 space-y-1.5 max-h-[390px]">
                        {/* 1. Pages / Modules Section */}
                        {clientMatches.length > 0 && (
                            <div className="pt-1 first:pt-0">
                                <div className="px-2.5 py-1 text-[10.5px] font-bold uppercase tracking-wider text-blue-800 bg-blue-50 rounded-md border border-blue-200/80 inline-flex items-center gap-1.5 my-1">
                                    <Briefcase className="w-3 h-3 text-blue-600" />
                                    Pages & Navigation
                                </div>
                                <div className="space-y-1 mt-1">
                                    {clientMatches.map((item) => {
                                        const globalIndex = flatItems.findIndex(f => f.key === `page-${item.id}`);
                                        const isSelected = globalIndex === selectedIndex;
                                        const IconComp = item.icon || FileSpreadsheet;

                                        return (
                                            <div
                                                key={`page-${item.id}`}
                                                onMouseDown={(e) => { e.preventDefault(); handleSelect(flatItems[globalIndex]); }}
                                                onClick={() => handleSelect(flatItems[globalIndex])}
                                                onMouseEnter={() => setSelectedIndex(globalIndex)}
                                                className={`flex items-center justify-between px-3 py-2 rounded-xl cursor-pointer transition-all ${
                                                    isSelected
                                                        ? 'bg-blue-600 text-white shadow-md border border-blue-600 font-semibold'
                                                        : 'bg-white hover:bg-blue-50/80 text-slate-800 hover:text-blue-900 border border-slate-200/80 shadow-2xs hover:border-blue-200'
                                                }`}
                                            >
                                                <div className="flex items-center gap-2.5 min-w-0">
                                                    <div className={`w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0 transition-colors ${
                                                        isSelected ? 'bg-white/20 text-white' : 'bg-blue-50 text-blue-600 border border-blue-100'
                                                    }`}>
                                                        <IconComp className="w-4 h-4" />
                                                    </div>
                                                    <div className="min-w-0">
                                                        <div className={`text-[13px] truncate ${isSelected ? 'text-white font-bold' : 'text-slate-900 font-semibold'}`}>
                                                            {renderHighlighted(item.title, query)}
                                                        </div>
                                                    </div>
                                                </div>

                                                {isSelected && (
                                                    <div className="flex items-center gap-1 flex-shrink-0 ml-2">
                                                        <CornerDownLeft className="w-3.5 h-3.5 text-white" />
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

                        {/* 2. Employees Section */}
                        {serverResults.employees.length > 0 && (
                            <div className="pt-1 first:pt-0">
                                <div className="px-2.5 py-1 text-[10.5px] font-bold uppercase tracking-wider text-emerald-800 bg-emerald-50 rounded-md border border-emerald-200/80 inline-flex items-center gap-1.5 my-1">
                                    <User className="w-3 h-3 text-emerald-600" />
                                    Employees ({serverResults.employees.length})
                                </div>
                                <div className="space-y-1 mt-1">
                                    {serverResults.employees.map((emp) => {
                                        const globalIndex = flatItems.findIndex(f => f.key === `emp-${emp.pr_employee_id}`);
                                        const isSelected = globalIndex === selectedIndex;
                                          const fullName = emp.full_name || getEmployeeDisplayName(emp, 'Employee');
                                          const initials = fullName
                                            .split(' ')
                                            .filter(Boolean)
                                            .map((n: string) => n[0])
                                            .slice(0, 2)
                                            .join('')
                                            .toUpperCase() || 'EM';

                                        return (
                                            <div
                                                key={`emp-${emp.pr_employee_id}`}
                                                onMouseDown={(e) => { e.preventDefault(); handleSelect(flatItems[globalIndex]); }}
                                                onClick={() => handleSelect(flatItems[globalIndex])}
                                                onMouseEnter={() => setSelectedIndex(globalIndex)}
                                                className={`flex items-center justify-between px-3 py-2 rounded-xl cursor-pointer transition-all ${
                                                    isSelected
                                                        ? 'bg-blue-600 text-white shadow-md border border-blue-600 font-semibold'
                                                        : 'bg-white hover:bg-blue-50/80 text-slate-800 hover:text-blue-900 border border-slate-200/80 shadow-2xs hover:border-blue-200'
                                                }`}
                                            >
                                                <div className="flex items-center gap-2.5 min-w-0">
                                                    <div className={`w-7 h-7 rounded-full flex items-center justify-center font-bold text-[11px] flex-shrink-0 shadow-xs ${
                                                        isSelected ? 'bg-white/20 text-white' : 'bg-emerald-100 text-emerald-800'
                                                    }`}>
                                                        {initials}
                                                    </div>
                                                    <div className="min-w-0">
                                                        <div className="flex items-center gap-1.5">
                                                            <span className={`text-[13px] font-semibold truncate ${isSelected ? 'text-white' : 'text-slate-900'}`}>
                                                                {renderHighlighted(fullName, query)}
                                                            </span>
                                                            <span className={`px-1.5 py-0.2 rounded text-[10px] font-mono font-bold ${
                                                                isSelected ? 'bg-white/20 text-white border border-white/30' : 'bg-slate-100 text-slate-600 border border-slate-200'
                                                            }`}>
                                                                {renderHighlighted(`ID: ${emp.pr_employee_id}`, query)}
                                                            </span>
                                                        </div>
                                                        {(emp.pr_department_name || emp.pr_designation_name) && (
                                                            <div className={`text-[11px] truncate flex items-center gap-1 mt-0.5 ${isSelected ? 'text-white/80' : 'text-slate-500'}`}>
                                                                {emp.pr_department_name && <span>{emp.pr_department_name}</span>}
                                                                {emp.pr_department_name && emp.pr_designation_name && <span>•</span>}
                                                                {emp.pr_designation_name && <span>{emp.pr_designation_name}</span>}
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>

                                                <div className="flex items-center gap-1.5 flex-shrink-0 ml-2">
                                                    {emp.pr_is_active === 1 ? (
                                                        <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[9.5px] font-semibold ${
                                                            isSelected ? 'bg-white/20 text-white' : 'bg-green-50 text-green-700 border border-green-200'
                                                        }`}>
                                                            Active
                                                        </span>
                                                    ) : (
                                                        <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[9.5px] font-semibold ${
                                                            isSelected ? 'bg-white/20 text-white' : 'bg-gray-100 text-gray-500'
                                                        }`}>
                                                            Inactive
                                                        </span>
                                                    )}
                                                    {isSelected && <CornerDownLeft className="w-3.5 h-3.5 text-white" />}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

                        {/* 3. Organization Section (Companies/Departments/Designations if matched) */}
                        {(serverResults.companies.length > 0 || serverResults.departments.length > 0 || serverResults.designations.length > 0) && (
                            <div className="pt-1">
                                <div className="px-2.5 py-1 text-[10.5px] font-bold uppercase tracking-wider text-purple-800 bg-purple-50 rounded-md border border-purple-200/80 inline-flex items-center gap-1.5 my-1">
                                    <Building2 className="w-3 h-3 text-purple-600" />
                                    Organization & Masters
                                </div>
                                <div className="space-y-1 mt-1">
                                    {serverResults.companies.map(comp => {
                                        const globalIndex = flatItems.findIndex(f => f.key === `comp-${comp.pr_company_id}`);
                                        const isSelected = globalIndex === selectedIndex;
                                        return (
                                            <div
                                                key={`comp-${comp.pr_company_id}`}
                                                onMouseDown={(e) => { e.preventDefault(); handleSelect(flatItems[globalIndex]); }}
                                                onClick={() => handleSelect(flatItems[globalIndex])}
                                                onMouseEnter={() => setSelectedIndex(globalIndex)}
                                                className={`flex items-center justify-between px-3 py-2 rounded-xl cursor-pointer transition-all ${
                                                    isSelected
                                                        ? 'bg-blue-600 text-white shadow-md border border-blue-600 font-semibold'
                                                        : 'bg-white hover:bg-blue-50/80 text-slate-800 hover:text-blue-900 border border-slate-200/80 shadow-2xs hover:border-blue-200'
                                                }`}
                                            >
                                                <div className="flex items-center gap-2.5">
                                                    <div className={`w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0 ${
                                                        isSelected ? 'bg-white/20 text-white' : 'bg-purple-50 text-purple-600 border border-purple-100'
                                                    }`}>
                                                        <Building2 className="w-4 h-4" />
                                                    </div>
                                                    <div className="flex items-center gap-2">
                                                        <span className={`text-[13px] font-semibold ${isSelected ? 'text-white' : 'text-slate-900'}`}>
                                                            {renderHighlighted(comp.pr_company_name, query)}
                                                        </span>
                                                        {comp.pr_company_code && (
                                                            <span className={`text-[10px] font-mono px-1 rounded ${
                                                                isSelected ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500'
                                                            }`}>
                                                                {comp.pr_company_code}
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                                {isSelected && (
                                                    <div className="flex items-center gap-1 flex-shrink-0 ml-2">
                                                        <CornerDownLeft className="w-3.5 h-3.5 text-white" />
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}

                                    {serverResults.departments.map(dept => {
                                        const globalIndex = flatItems.findIndex(f => f.key === `dept-${dept.pr_department_id}`);
                                        const isSelected = globalIndex === selectedIndex;
                                        return (
                                            <div
                                                key={`dept-${dept.pr_department_id}`}
                                                onMouseDown={(e) => { e.preventDefault(); handleSelect(flatItems[globalIndex]); }}
                                                onClick={() => handleSelect(flatItems[globalIndex])}
                                                onMouseEnter={() => setSelectedIndex(globalIndex)}
                                                className={`flex items-center justify-between px-3 py-2 rounded-xl cursor-pointer transition-all ${
                                                    isSelected
                                                        ? 'bg-blue-600 text-white shadow-md border border-blue-600 font-semibold'
                                                        : 'bg-white hover:bg-blue-50/80 text-slate-800 hover:text-blue-900 border border-slate-200/80 shadow-2xs hover:border-blue-200'
                                                }`}
                                            >
                                                <div className="flex items-center gap-2.5">
                                                    <div className={`w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0 ${
                                                        isSelected ? 'bg-white/20 text-white' : 'bg-purple-50 text-purple-600 border border-purple-100'
                                                    }`}>
                                                        <Briefcase className="w-4 h-4" />
                                                    </div>
                                                    <div>
                                                        <div className={`text-[13px] font-semibold ${isSelected ? 'text-white' : 'text-slate-900'}`}>
                                                            {renderHighlighted(dept.pr_department_name, query)}
                                                        </div>
                                                    </div>
                                                </div>
                                                {isSelected && (
                                                    <div className="flex items-center gap-1 flex-shrink-0 ml-2">
                                                        <CornerDownLeft className="w-3.5 h-3.5 text-white" />
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}

                                    {serverResults.designations.map(desig => {
                                        const globalIndex = flatItems.findIndex(f => f.key === `desig-${desig.pr_designation_id}`);
                                        const isSelected = globalIndex === selectedIndex;
                                        return (
                                            <div
                                                key={`desig-${desig.pr_designation_id}`}
                                                onMouseDown={(e) => { e.preventDefault(); handleSelect(flatItems[globalIndex]); }}
                                                onClick={() => handleSelect(flatItems[globalIndex])}
                                                onMouseEnter={() => setSelectedIndex(globalIndex)}
                                                className={`flex items-center justify-between px-3 py-2 rounded-xl cursor-pointer transition-all ${
                                                    isSelected
                                                        ? 'bg-blue-600 text-white shadow-md border border-blue-600 font-semibold'
                                                        : 'bg-white hover:bg-blue-50/80 text-slate-800 hover:text-blue-900 border border-slate-200/80 shadow-2xs hover:border-blue-200'
                                                }`}
                                            >
                                                <div className="flex items-center gap-2.5">
                                                    <div className={`w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0 ${
                                                        isSelected ? 'bg-white/20 text-white' : 'bg-purple-50 text-purple-600 border border-purple-100'
                                                    }`}>
                                                        <Briefcase className="w-4 h-4" />
                                                    </div>
                                                    <div>
                                                        <div className={`text-[13px] font-semibold ${isSelected ? 'text-white' : 'text-slate-900'}`}>
                                                            {renderHighlighted(desig.pr_designation_name, query)}
                                                        </div>
                                                    </div>
                                                </div>
                                                {isSelected && (
                                                    <div className="flex items-center gap-1 flex-shrink-0 ml-2">
                                                        <CornerDownLeft className="w-3.5 h-3.5 text-white" />
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

                        {/* No results message */}
                        {query && totalResultsCount === 0 && !loading && (
                            <div className="py-7 text-center text-slate-500 bg-white rounded-xl border border-slate-200/80 p-4">
                                <Search className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                                <div className="text-[13px] font-semibold text-slate-700">No results found for &ldquo;{query}&rdquo;</div>
                                <div className="text-[11.5px] text-slate-400 mt-1 max-w-[240px] mx-auto">
                                    Search by employee ID, name, department, or module name like Attendance or Payroll
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Bottom footer bar with keyboard tips */}
                    <div className="flex items-center justify-between px-3.5 py-2 bg-slate-100/90 border-t border-slate-200 text-[10.5px] text-slate-600 font-medium">
                        <div className="flex items-center gap-2.5">
                            <span className="flex items-center gap-1">
                                <kbd className="font-mono bg-white border border-slate-300 px-1.5 py-0.5 rounded text-[9.5px] text-slate-700 shadow-2xs font-bold">↑↓</kbd>
                                <span className="text-slate-500">Navigate</span>
                            </span>
                            <span className="flex items-center gap-1">
                                <kbd className="font-mono bg-white border border-slate-300 px-1.5 py-0.5 rounded text-[9.5px] text-slate-700 shadow-2xs font-bold">↵</kbd>
                                <span className="text-slate-500">Open</span>
                            </span>
                            <span className="flex items-center gap-1">
                                <kbd className="font-mono bg-white border border-slate-300 px-1.5 py-0.5 rounded text-[9.5px] text-slate-700 shadow-2xs font-bold">ESC</kbd>
                                <span className="text-slate-500">Close</span>
                            </span>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
