'use client';

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { authenticatedFetch } from '@/app/utils/authHelper';
import {getEmployeeDisplayName} from '@/lib/utils/employeeFilter';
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
    CheckCircle2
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
        description: 'Bulk import & master management (Employee, Dept, Desig, Shifts, Leaves)',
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
        description: 'Master Setup • Configure employee permission types and monthly limits',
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
        keywords: ['bio-metric sync', 'biometric', 'fingerprint', 'zkteco', 'device sync', 'zk', 'machine'],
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
        keywords: ['leave approval', 'leave request approval', 'leave requests', 'leave applications', 'approve leave', 'casual leave', 'sick leave'],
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
        keywords: ['salary calculation', 'calculate monthly', 'calculate weekly', 'calculate daily', 'calculate hourly', 'run payroll', 'wage calculation'],
        icon: CreditCard,
    },
    {
        id: 'consolidated-slips',
        title: 'Consolidated Slips',
        category: 'Salary Process',
        description: 'Generate, print and export bulk salary slips',
        href: '/consolidated_salary_slip',
        keywords: ['consolidated slips', 'payslips', 'salary slip', 'bulk slips', 'print slips', 'pdf payslip'],
        icon: FileSpreadsheet,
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
        keywords: ['attendance records', 'attendance reports', 'daily logs', 'status', 'present', 'absent', 'reports'],
        icon: CalendarCheck,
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

// Cache for query results to ensure instant backspace / repeated query performance
const searchCache = new Map<string, any>();

export default function TopSearchBar() {
    const router = useRouter();
    const [query, setQuery] = useState('');
    const [isOpen, setIsOpen] = useState(false);
    const [loading, setLoading] = useState(false);
    const [selectedIndex, setSelectedIndex] = useState(0);

    // Dynamic backend search results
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
    const dropdownRef = useRef<HTMLDivElement>(null);
    const abortControllerRef = useRef<AbortController | null>(null);

    // Keyboard shortcut to focus search: Ctrl+K, Cmd+K, or /
    useEffect(() => {
        const handleGlobalKeyDown = (e: KeyboardEvent) => {
            // Check for Ctrl+K or Cmd+K
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
                e.preventDefault();
                inputRef.current?.focus();
                setIsOpen(true);
                return;
            }

            // Check for '/' when not focused on an input/textarea
            if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement)?.tagName)) {
                e.preventDefault();
                inputRef.current?.focus();
                setIsOpen(true);
            }
        };

        window.addEventListener('keydown', handleGlobalKeyDown);
        return () => window.removeEventListener('keydown', handleGlobalKeyDown);
    }, []);

    // Close dropdown on click outside
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (
                dropdownRef.current &&
                !dropdownRef.current.contains(e.target as Node) &&
                inputRef.current &&
                !inputRef.current.contains(e.target as Node)
            ) {
                setIsOpen(false);
            }
        };

        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    // 1. Instant client-side filtering & word-prefix ranking
    const clientMatches = useMemo(() => {
        if (!query.trim()) {
            // Return top 6 recommended quick access items when query is empty
            return STATIC_SEARCH_ITEMS.filter(item =>
                ['master-data-import', 'employees', 'payroll-calculate', 'consolidated-slips', 'attendance-group-entry', 'backup'].includes(item.id)
            );
        }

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

        // Check instant cache
        const cacheKey = trimmed.toLowerCase();
        if (searchCache.has(cacheKey)) {
            setServerResults(searchCache.get(cacheKey));
            setLoading(false);
            return;
        }

        // Cancel previous pending request immediately so typing is responsive without race conditions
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

    // Handle input change immediately
    const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const val = e.target.value;
        setQuery(val);
        setIsOpen(true);
        setSelectedIndex(0);

        // Fetch immediately
        fetchLiveResults(val);
    };

    // Construct flat navigable list for keyboard navigation (Arrow Up/Down + Enter)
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
            const name = emp.full_name || getEmployeeDisplayName(emp, 'Employee'); const subtitle = [emp.pr_department_name, emp.pr_designation_name, emp.pr_phone].filter(Boolean).join(' • ');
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

    // Handle Selection & Navigation
    const handleSelect = (item: NavigableItem) => {
        setIsOpen(false);
        setQuery('');
        router.push(item.href);
    };

    // Keyboard navigation (Arrow keys + Enter + Esc)
    const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        e.stopPropagation(); // Prevent GlobalNavigation from triggering Enter-as-Tab

        if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (!isOpen) {
                setIsOpen(true);
                return;
            }
            setSelectedIndex(prev => (prev < flatItems.length - 1 ? prev + 1 : 0));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            if (!isOpen) {
                setIsOpen(true);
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
        inputRef.current?.focus();
        setSelectedIndex(0);
    };

    // Helper to highlight matching text in blue bold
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
            data-search-bar="true"
            className="relative flex items-center justify-center w-full max-w-[460px] mx-auto select-none"
            style={{
                WebkitAppRegion: 'no-drag',
                fontFamily: "'Times New Roman', Times, serif",
            } as React.CSSProperties}
        >
            {/* Search Input Box */}
            <div
                className={`flex items-center w-full h-[36px] px-3 rounded-xl border transition-all duration-150 ${
                    isOpen
                        ? 'bg-white border-blue-500 ring-2 ring-blue-100 shadow-sm'
                        : 'bg-slate-50/90 hover:bg-white border-slate-200 hover:border-slate-300'
                }`}
            >
                {loading ? (
                    <Loader2 className="w-4 h-4 text-blue-600 animate-spin flex-shrink-0" />
                ) : (
                    <Search className={`w-4 h-4 flex-shrink-0 transition-colors ${isOpen ? 'text-blue-600' : 'text-slate-400'}`} />
                )}

                <input
                    ref={inputRef}
                    data-search-input="true"
                    type="text"
                    value={query}
                    onChange={handleInputChange}
                    onKeyDown={handleKeyDown}
                    onFocus={() => setIsOpen(true)}
                    placeholder="Search employees, pages, actions... (Ctrl+K)"
                    className="w-full bg-transparent border-none outline-none text-[14px] text-slate-900 placeholder-slate-400 ml-2 py-1 font-medium tracking-normal leading-normal"
                    style={{
                        fontFamily: "'Times New Roman', Times, serif",
                        fontSize: '14px',
                        fontWeight: 500,
                        color: '#0f172a',
                        letterSpacing: '0.01em',
                        caretColor: '#2563eb',
                        lineHeight: '20px',
                    }}
                    autoComplete="off"
                    spellCheck="false"
                />

                {query ? (
                    <button
                        type="button"
                        onClick={handleClear}
                        className="p-1 rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-100 flex-shrink-0 focus:outline-none transition-colors"
                        title="Clear search"
                    >
                        <X className="w-3.5 h-3.5" />
                    </button>
                ) : (
                    <div className="flex items-center gap-1 flex-shrink-0 pl-1">
                        <kbd className="hidden sm:inline-flex items-center justify-center px-1.5 py-0.5 text-[9.5px] font-semibold text-slate-400 bg-slate-100 border border-slate-200 rounded tracking-tighter">
                            Ctrl K
                        </kbd>
                    </div>
                )}
            </div>

            {/* Dropdown Floating Palette */}
            {isOpen && (
                <div
                    ref={dropdownRef}
                    className="absolute top-full left-0 right-0 mt-1.5 bg-white/98 backdrop-blur-md border border-slate-200 rounded-xl shadow-2xl overflow-hidden z-[99999] animate-in fade-in zoom-in-95 duration-100 text-left"
                    style={{
                        maxHeight: '440px',
                        display: 'flex',
                        flexDirection: 'column',
                        fontFamily: "'Times New Roman', Times, serif",
                    }}
                >
                    {/* Header bar / Search Status */}
                    <div className="flex items-center justify-between px-3 py-1.5 bg-slate-50/80 border-b border-slate-100 text-[11px] text-slate-500 font-medium">
                        <div className="flex items-center gap-1.5">
                            {query ? (
                                <>
                                    <span>Results for &ldquo;<span className="font-semibold text-slate-800">{query}</span>&rdquo;</span>
                                    <span className="inline-flex items-center px-1.5 py-0.2 bg-blue-100 text-blue-700 rounded-full text-[10px] font-bold">
                                        {totalResultsCount}
                                    </span>
                                </>
                            ) : (
                                <div className="flex items-center gap-1 text-slate-600 font-semibold">
                                    <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                                    <span>Quick Shortcuts & Common Pages</span>
                                </div>
                            )}
                        </div>
                        {loading && (
                            <span className="flex items-center gap-1 text-[10px] text-blue-600">
                                <Loader2 className="w-2.5 h-2.5 animate-spin" /> Fetching live...
                            </span>
                        )}
                    </div>

                    {/* Scrollable Results List */}
                    <div className="overflow-y-auto p-1.5 space-y-1 divide-y divide-slate-100/60 max-h-[360px]">
                        {/* 1. Pages / Modules Section */}
                        {clientMatches.length > 0 && (
                            <div className="pt-1 first:pt-0">
                                <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-blue-700 flex items-center justify-between">
                                    <span className="flex items-center gap-1.5">
                                        <Briefcase className="w-3 h-3 text-blue-600" />
                                        Pages & Navigation
                                    </span>
                                </div>
                                <div className="space-y-0.5">
                                    {clientMatches.map((item) => {
                                        const globalIndex = flatItems.findIndex(f => f.key === `page-${item.id}`);
                                        const isSelected = globalIndex === selectedIndex;
                                        const IconComp = item.icon || FileSpreadsheet;

                                        return (
                                            <div
                                                key={`page-${item.id}`}
                                                onClick={() => handleSelect(flatItems[globalIndex])}
                                                onMouseEnter={() => setSelectedIndex(globalIndex)}
                                                className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg cursor-pointer transition-colors ${
                                                    isSelected ? 'bg-blue-50/90 text-blue-900' : 'hover:bg-slate-50 text-slate-700'
                                                }`}
                                            >
                                                <div className="flex items-center gap-2.5 min-w-0">
                                                    <div className={`w-6 h-6 rounded-md flex items-center justify-center flex-shrink-0 ${
                                                        isSelected ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600'
                                                    }`}>
                                                        <IconComp className="w-3.5 h-3.5" />
                                                    </div>
                                                    <div className="min-w-0">
                                                        <div className="text-xs font-semibold text-slate-900 truncate">
                                                            {renderHighlighted(item.title, query)}
                                                        </div>
                                                    </div>
                                                </div>

                                                {isSelected && (
                                                    <div className="flex items-center gap-1 flex-shrink-0 ml-2">
                                                        <CornerDownLeft className="w-3.5 h-3.5 text-blue-600" />
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

                        {/* 2. Employees Section (if any matched) */}
                        {serverResults.employees.length > 0 && (
                            <div className="pt-1 first:pt-0">
                                <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-emerald-700 flex items-center justify-between">
                                    <span className="flex items-center gap-1.5">
                                        <User className="w-3 h-3 text-emerald-600" />
                                        Employees ({serverResults.employees.length})
                                    </span>
                                    <span className="text-[9px] text-slate-400 font-normal">Click to view employee profile</span>
                                </div>
                                <div className="space-y-0.5">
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
                                                onClick={() => handleSelect(flatItems[globalIndex])}
                                                onMouseEnter={() => setSelectedIndex(globalIndex)}
                                                className={`flex items-center justify-between px-2.5 py-2 rounded-lg cursor-pointer transition-colors ${
                                                    isSelected ? 'bg-blue-50/90 text-blue-900' : 'hover:bg-slate-50 text-slate-700'
                                                }`}
                                            >
                                                <div className="flex items-center gap-2.5 min-w-0">
                                                    <div className="w-7 h-7 rounded-full bg-emerald-100 text-emerald-800 flex items-center justify-center font-bold text-[11px] flex-shrink-0 shadow-xs">
                                                        {initials}
                                                    </div>
                                                    <div className="min-w-0">
                                                        <div className="flex items-center gap-2">
                                                            <span className="text-xs font-bold text-slate-900 truncate">
                                                                {renderHighlighted(fullName, query)}
                                                            </span>
                                                            <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-slate-100 text-slate-600 border border-slate-200">
                                                                {renderHighlighted(`ID: ${emp.pr_employee_id}`, query)}
                                                            </span>
                                                        </div>
                                                        <div className="text-[11px] text-slate-500 truncate flex items-center gap-1.5 mt-0.5">
                                                            {emp.pr_department_name && (
                                                                <span>{renderHighlighted(emp.pr_department_name, query)}</span>
                                                            )}
                                                            {emp.pr_department_name && emp.pr_designation_name && <span>•</span>}
                                                            {emp.pr_designation_name && (
                                                                <span className="text-slate-600">{renderHighlighted(emp.pr_designation_name, query)}</span>
                                                            )}
                                                            {emp.pr_phone && (
                                                                <>
                                                                    <span>•</span>
                                                                    <span className="font-mono text-[10px] text-slate-400">{emp.pr_phone}</span>
                                                                </>
                                                            )}
                                                        </div>
                                                    </div>
                                                </div>

                                                <div className="flex items-center gap-2 flex-shrink-0 ml-2">
                                                    {emp.pr_is_active === 1 ? (
                                                        <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-semibold bg-green-50 text-green-700 border border-green-200">
                                                            Active
                                                        </span>
                                                    ) : (
                                                        <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-semibold bg-gray-100 text-gray-500">
                                                            Inactive
                                                        </span>
                                                    )}
                                                    {isSelected && <CornerDownLeft className="w-3.5 h-3.5 text-blue-600" />}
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
                                <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-purple-700 flex items-center gap-1.5">
                                    <Building2 className="w-3 h-3 text-purple-600" />
                                    Organization & Masters
                                </div>
                                <div className="space-y-0.5">
                                    {serverResults.companies.map(comp => {
                                        const globalIndex = flatItems.findIndex(f => f.key === `comp-${comp.pr_company_id}`);
                                        const isSelected = globalIndex === selectedIndex;
                                        return (
                                            <div
                                                key={`comp-${comp.pr_company_id}`}
                                                onClick={() => handleSelect(flatItems[globalIndex])}
                                                onMouseEnter={() => setSelectedIndex(globalIndex)}
                                                className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg cursor-pointer transition-colors ${
                                                    isSelected ? 'bg-blue-50 text-blue-900' : 'hover:bg-slate-50 text-slate-700'
                                                }`}
                                            >
                                                <div className="flex items-center gap-2">
                                                    <Building2 className="w-4 h-4 text-purple-600" />
                                                    <span className="text-xs font-semibold text-slate-900">
                                                        {renderHighlighted(comp.pr_company_name, query)}
                                                    </span>
                                                    {comp.pr_company_code && (
                                                        <span className="text-[10px] font-mono text-slate-500 bg-slate-100 px-1 rounded">
                                                            {comp.pr_company_code}
                                                        </span>
                                                    )}
                                                </div>
                                                {isSelected && (
                                                    <div className="flex items-center gap-1 flex-shrink-0 ml-2">
                                                        <CornerDownLeft className="w-3.5 h-3.5 text-blue-600" />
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
                                                onClick={() => handleSelect(flatItems[globalIndex])}
                                                onMouseEnter={() => setSelectedIndex(globalIndex)}
                                                className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg cursor-pointer transition-colors ${
                                                    isSelected ? 'bg-blue-50 text-blue-900' : 'hover:bg-slate-50 text-slate-700'
                                                }`}
                                            >
                                                <div className="flex items-center gap-2">
                                                    <Briefcase className="w-4 h-4 text-purple-600" />
                                                    <span className="text-xs font-semibold text-slate-900">
                                                        {renderHighlighted(dept.pr_department_name, query)}
                                                    </span>
                                                </div>
                                                {isSelected && (
                                                    <div className="flex items-center gap-1 flex-shrink-0 ml-2">
                                                        <CornerDownLeft className="w-3.5 h-3.5 text-blue-600" />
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
                                                onClick={() => handleSelect(flatItems[globalIndex])}
                                                onMouseEnter={() => setSelectedIndex(globalIndex)}
                                                className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg cursor-pointer transition-colors ${
                                                    isSelected ? 'bg-blue-50 text-blue-900' : 'hover:bg-slate-50 text-slate-700'
                                                }`}
                                            >
                                                <div className="flex items-center gap-2">
                                                    <Briefcase className="w-4 h-4 text-purple-600" />
                                                    <span className="text-xs font-semibold text-slate-900">
                                                        {renderHighlighted(desig.pr_designation_name, query)}
                                                    </span>
                                                </div>
                                                {isSelected && (
                                                    <div className="flex items-center gap-1 flex-shrink-0 ml-2">
                                                        <CornerDownLeft className="w-3.5 h-3.5 text-blue-600" />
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
                            <div className="py-8 text-center text-slate-500">
                                <Search className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                                <div className="text-xs font-semibold text-slate-700">No results found for &ldquo;{query}&rdquo;</div>
                                <div className="text-[11px] text-slate-400 mt-1">
                                    Try searching by employee ID, staff name, department, or module name like Attendance or Payroll
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Bottom footer bar with keyboard tips */}
                    <div className="flex items-center justify-between px-3 py-1.5 bg-slate-50 border-t border-slate-200 text-[10px] text-slate-400 font-medium">
                        <div className="flex items-center gap-3">
                            <span className="flex items-center gap-1">
                                <kbd className="font-mono bg-white border border-slate-200 px-1 rounded">↑</kbd>
                                <kbd className="font-mono bg-white border border-slate-200 px-1 rounded">↓</kbd>
                                Navigate
                            </span>
                            <span className="flex items-center gap-1">
                                <kbd className="font-mono bg-white border border-slate-200 px-1 rounded">↵</kbd>
                                Open
                            </span>
                            <span className="flex items-center gap-1">
                                <kbd className="font-mono bg-white border border-slate-200 px-1 rounded">ESC</kbd>
                                Close
                            </span>
                        </div>
                        <span className="text-slate-400 font-semibold">Pay+ Instant Search</span>
                    </div>
                </div>
            )}
        </div>
    );
}
