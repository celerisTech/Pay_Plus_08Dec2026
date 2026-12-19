'use client';

import React, { useState, useEffect, useMemo, useCallback, memo, Suspense, useRef } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { Building2 } from 'lucide-react';
import SidebarSearchBar from './SidebarSearchBar';

interface NavItem {
    label: string;
    href: string;
    icon: string; // SVG path
    module?: string;
}

interface NavGroup {
    title: string;
    icon: string;
    items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
    {
        title: 'Quick Actions',
        icon: 'M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z',
        items: [
            { label: 'Bio-metric Sync', href: '/biometric-sync', icon: 'M12 11c0 3.517-1.009 6.799-2.753 9.571m-3.44-2.04l.054-.09A13.916 13.916 0 008 11a4 4 0 118 0c0 1.017-.07 2.019-.203 3m-2.118 6.844A21.88 21.88 0 0015.171 17m3.839 1.132c.645-2.266.99-4.659.99-7.132A8 8 0 004.07 9m5.936 8.706a12.01 12.01 0 01-1.006-6.706c0-.663.537-1.2 1.2-1.2h.001c.664 0 1.2.537 1.2 1.2a9.61 9.61 0 00.706 3.666', module: 'BIOMETRIC' },
            { label: 'Attendance Records & Reports', href: '/attendance-records', icon: 'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z', module: 'ATTENDANCE_RECORDS' },
            { label: 'Salary Calculation', href: '/payroll/salary-calculation', icon: 'M9 7h6m0 10v-3m-3 3h.01M9 17h.01M9 14h.01M12 14h.01M15 11h.01M12 11h.01M9 11h.01M7 21h10a2 2 0 002-2V5a2 2 0 00-2-2H7a2 2 0 00-2 2v14a2 2 0 002 2z', module: 'SALARY_CALCULATION' },
            { label: 'Consolidate Salary', href: '/consolidated_salary_slip', icon: 'M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10', module: 'CONSOLIDATED_SALARY_SLIP' },
            { label: 'Leave Approval', href: '/leave-request', icon: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2', module: 'LEAVE_REQUEST' },
            { label: 'Permission Management', href: '/permissions', icon: 'M12 2l8 4v6c0 5-4 9-8 10-4-1-8-5-8-10V6l8-4z', module: 'PERMISSIONS' },
        ],
    },
    {
        title: 'Process - Entry',
        icon: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2',
        items: [
            { label: 'Bio-metric Sync', href: '/biometric-sync', icon: 'M12 11c0 3.517-1.009 6.799-2.753 9.571m-3.44-2.04l.054-.09A13.916 13.916 0 008 11a4 4 0 118 0c0 1.017-.07 2.019-.203 3m-2.118 6.844A21.88 21.88 0 0015.171 17m3.839 1.132c.645-2.266.99-4.659.99-7.132A8 8 0 004.07 9m5.936 8.706a12.01 12.01 0 01-1.006-6.706c0-.663.537-1.2 1.2-1.2h.001c.664 0 1.2.537 1.2 1.2a9.61 9.61 0 00.706 3.666', module: 'BIOMETRIC' },
            { label: 'Attendance Manual Entry', href: '/attendance_manual_entry', icon: 'M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z', module: 'MANUAL_ATTENDANCE' },
            { label: 'OT Entry', href: '/manual_ot_entry', icon: 'M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z', module: 'OVERTIME_HOURS' },
            { label: 'Advance & Deduction', href: '/payroll/advance-deduction', icon: 'M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z', module: 'ADVANCE_DEDUCTION' },
            { label: 'Leave Apply', href: '/leave-entitlements', icon: 'M8 7V3m8 4V3m-9 8h10M5 21h14', module: 'LEAVE_APPLY' },
            { label: 'Leave Allocation', href: '/employee-leave-entitlements', icon: 'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z', module: 'EMPLOYEE_LEAVE_ALLOCATION' },
            { label: 'Leave Approval', href: '/leave-request', icon: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2', module: 'LEAVE_REQUEST' },
            { label: 'Permission Management', href: '/permissions', icon: 'M12 2l8 4v6c0 5-4 9-8 10-4-1-8-5-8-10V6l8-4z', module: 'PERMISSIONS' },
            { label: 'Driver Trips', href: '/driver_trips', icon: 'M3 7h13l3 4v6a2 2 0 11-4 0H9a2 2 0 11-4 0H4a2 2 0 01-2-2V7z', module: 'DRIVER_TRIPS' },
            { label: 'Shift Change / Assignment', href: '/shift-assignment', icon: 'M15 12a3 3 0 11-6 0 3 3 0 016 0zm6 8a6 6 0 00-12 0', module: 'SHIFT_ASSIGNMENT' },
            // { label: 'Shift Transfer', href: '/shift-transfer', icon: 'M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4', module: 'SHIFT_TRANSFER' },
            { label: 'Income Tax Declarations', href: '/itd', icon: 'M9 14l6-6m-5.5.5h.01m4.99 5h.01M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16l4-2 4 2 4-2 4 2z', module: 'ITD' },
            { label: 'Employee Transfers', href: '/transfer', icon: 'M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4', module: 'TRANSFER_EMPLOYEE' },
        ],
    },
    {
        title: 'Salary Process',
        icon: 'M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
        items: [
            { label: 'Salary Structure', href: '/salary/structure', icon: 'M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z', module: 'SALARY_STRUCTURE' },
            { label: 'Payroll Dashboard', href: '/payroll', icon: 'M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z', module: 'PAYROLL' },
            { label: 'Salary Calculation', href: '/payroll/salary-calculation', icon: 'M9 7h6m0 10v-3m-3 3h.01M9 17h.01M9 14h.01M12 14h.01M15 11h.01M12 11h.01M9 11h.01M7 21h10a2 2 0 002-2V5a2 2 0 00-2-2H7a2 2 0 00-2 2v14a2 2 0 002 2z', module: 'SALARY_CALCULATION' },
            { label: 'Consolidated Slips', href: '/consolidated_salary_slip', icon: 'M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10', module: 'CONSOLIDATED_SALARY_SLIP' },
            { label: 'OT Payout', href: '/payroll/ot-payout', icon: 'M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z', module: 'OT_AMOUNT' },
        ],
    },
    {
        title: 'Enquiry / Reports',
        icon: 'M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z',
        items: [
            { label: 'OT Report', href: '/payroll/ot-amount', icon: 'M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z', module: 'OT_AMOUNT' },
            { label: 'PF Report', href: '/reports/pf-report', icon: 'M9 14l6-6m-5.5.5h.01m4.99 5h.01M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16l3.5-2 3.5 2 3.5-2 3.5 2z', module: 'PF_REPORT' },
            { label: 'TDS Report', href: '/reports/tds-report', icon: 'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z', module: 'TDS_REPORT' },
            { label: 'Advance Report', href: '/reports/advance-report', icon: 'M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z', module: 'ADVANCE_REPORT' },
            { label: 'Split Amount', href: '/payroll/split-amount', icon: 'M14.121 14.121L19 19m-7-7l7-7m-7 7H3M19 19v-4m0 4h-4M19 5V9m0-4h-4', module: 'SPLIT_AMOUNT' },
            { label: 'Transfer History', href: '/transfer-history', icon: 'M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z', module: 'TRANSFER_HISTORY' },
            { label: 'Department History', href: '/reports/department-history', icon: 'M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5', module: 'DEPARTMENT_HISTORY' },
            { label: 'Attendance Records & Reports', href: '/attendance-records', icon: 'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z', module: 'ATTENDANCE_RECORDS' },
        ],
    },
    {
        title: 'Master',
        icon: 'M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4m0 5c0 2.21-3.582 4-8 4s-8-1.79-8-4',
        items: [
            { label: 'Company', href: '/company', icon: 'M4 21V5a2 2 0 012-2h12a2 2 0 012 2v16H4z', module: 'COMPANY' },
            { label: 'Master Setup', href: '/import', icon: 'M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12', module: 'IMPORT' },
        ],
    },
    {
        title: 'Settings',
        icon: 'M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.573-1.066z',
        items: [
            { label: 'Holidays', href: '/leave_allocation', icon: 'M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z', module: 'LEAVE_ALLOCATION' },
            { label: 'Role Management', href: '/role-permission', icon: 'M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z', module: 'ROLE_PERMISSION' },
            { label: 'Late Penalty Rule', href: '/settings/rules', icon: 'M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4', module: 'RULES' },
            { label: 'Approval Hierarchy', href: '/settings/hierarchy', icon: 'M7 16V4m0 0L3 8m4-4l4 4m6 0v12m0 0l4-4m-4 4l-4-4', module: 'USERS' },
            { label: 'Backup and Restore', href: '/settings/backup', icon: 'M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z', module: 'BACKUP_RESTORE' },
            { label: 'License Management', href: '/settings/license', icon: 'M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z', module: 'LICENSE' },
            { label: 'Mess Whatsapp Alert', href: '/mess-settings', icon: 'M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z', module: 'MESS_WHATSAPP' },
            { label: 'User Management', href: '/user', icon: 'M16 11c1.104 0 2-.896 2-2s-.896-2-2-2-2 .896-2 2 .896 2 2 2zm-8 0c1.104 0 2-.896 2-2s-.896-2-2-2-2 .896-2 2 .896 2 2 2zm8 2c-2.67 0-8 1.34-8 4v3h16v-3c0-2.66-5.33-4-8-4z', module: 'USERS' },
            { label: 'OT Rule', href: '/overtime-rules', icon: 'M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z', module: 'OT_RULES' },
        ],
    },
];

const MORE_GROUPS: NavGroup[] = [];

function SidebarSearchSync({ onChange }: { onChange: (qs: string) => void }) {
    const searchParams = useSearchParams();
    const qs = searchParams.toString();
    useEffect(() => {
        onChange(qs);
    }, [qs, onChange]);
    return null;
}

const Sidebar = memo(function Sidebar() {
    const pathname = usePathname() || '/';
    const [currentSearch, setCurrentSearch] = useState('');
    const { hasPermission, loading: permissionsLoading } = usePermissions();
    const [collapsed, setCollapsed] = useState(false);
    const [mobileOpen, setMobileOpen] = useState(false);
    const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(() => {
        const initial: Record<string, boolean> = {};
        NAV_GROUPS.forEach(g => { initial[g.title] = true; });
        return initial;
    });
    const [companyInfo, setCompanyInfo] = useState<any>(null);
    const [moreOpen, setMoreOpen] = useState(false);
    const [activeGroupTitle, setActiveGroupTitle] = useState<string | null>(() => {
        if (typeof window !== 'undefined') {
            return sessionStorage.getItem('sidebar-active-group');
        }
        return null;
    });
    const scrollContainerRef = useRef<HTMLDivElement>(null);
    const isSidebarNavClick = useRef(false);

    const handleLinkClick = useCallback((groupTitle?: string) => {
        isSidebarNavClick.current = true;
        setMoreOpen(false);
        setMobileOpen(false);
        if (typeof window !== 'undefined') {
            sessionStorage.removeItem('attendance_records_return_state');
        }
        if (groupTitle) {
            setActiveGroupTitle(groupTitle);
            sessionStorage.setItem('sidebar-active-group', groupTitle);
        }
    }, []);

    // Save sidebar scroll position on scroll
    const handleSidebarScroll = useCallback(() => {
        if (scrollContainerRef.current) {
            sessionStorage.setItem('sidebar-scroll-pos', String(scrollContainerRef.current.scrollTop));
        }
    }, []);

    // Fetch company info for logo
    useEffect(() => {
        const fetchCompany = async () => {
            try {
                const response = await authenticatedFetch('/api/company');
                if (!response || !response.ok) return;
                const result = await response.json();
                if (result.success && result.data && result.data.length > 0) {
                    let target = null;
                    const savedBiz = localStorage.getItem('selectedBusiness');
                    if (savedBiz) {
                        try {
                            const parsed = JSON.parse(savedBiz);
                            target = result.data.find((c: any) => 
                                (parsed && (parsed.id || parsed.pr_company_id) && Number(c.pr_company_id) === Number(parsed.id || parsed.pr_company_id)) ||
                                (parsed && parsed.name && c.pr_company_name?.toLowerCase() === parsed.name.toLowerCase())
                            );
                        } catch { }
                    }
                    if (!target) target = result.data[0];
                    setCompanyInfo(target);
                    localStorage.setItem('sidebar-company-info', JSON.stringify(target));
                }
            } catch (error) {
                // Gracefully ignore transient network / hot-reload connection errors so dev overlay is not triggered
                console.warn('Notice: Background company refresh skipped:', error instanceof Error ? error.message : error);
            }
        };

        const cachedCompany = localStorage.getItem('sidebar-company-info');
        if (cachedCompany) {
            try {
                setCompanyInfo(JSON.parse(cachedCompany));
            } catch (e) {
                console.warn('Notice: Failed to parse cached company info', e);
            }
        }

        fetchCompany();

        const handleAuthChange = () => {
            fetchCompany();
        };

        const handleCompanySwitched = (e: any) => {
            if (e.detail) {
                setCompanyInfo(e.detail);
            } else {
                fetchCompany();
            }
        };

        window.addEventListener('auth-change', handleAuthChange);
        window.addEventListener('company-switched', handleCompanySwitched as EventListener);
        return () => {
            window.removeEventListener('auth-change', handleAuthChange);
            window.removeEventListener('company-switched', handleCompanySwitched as EventListener);
        };
    }, []);

    // Listen for mobile toggle event from TitleBar
    useEffect(() => {
        const handleToggle = () => setMobileOpen(prev => !prev);
        window.addEventListener('toggle-sidebar', handleToggle);
        return () => window.removeEventListener('toggle-sidebar', handleToggle);
    }, []);

    // Close mobile menu, More drawer, and scroll main content to top on route change
    useEffect(() => {
        setMobileOpen(false);
        setMoreOpen(false);
        const mainContent = document.getElementById('main-content');
        if (mainContent) {
            mainContent.scrollTop = 0;
        }

        // If the navigation was initiated by clicking inside the sidebar,
        // DO NOT change or auto-scroll the sidebar! Keep user's exact scroll position.
        if (isSidebarNavClick.current) {
            isSidebarNavClick.current = false;
            return;
        }

        // Otherwise (page refresh, back/forward, external navigation):
        // 1. Restore previously saved scroll position
        const savedPos = sessionStorage.getItem('sidebar-scroll-pos');
        if (savedPos !== null && scrollContainerRef.current) {
            scrollContainerRef.current.scrollTop = Number(savedPos);
        }

        // 2. Only if no active element is currently visible, scroll the closest one into view
        const timer = setTimeout(() => {
            const container = scrollContainerRef.current;
            if (!container) return;

            const activeEls = Array.from(container.querySelectorAll('.sidebar-link-active')) as HTMLElement[];
            if (activeEls.length === 0) return;

            const containerRect = container.getBoundingClientRect();
            const isAnyVisible = activeEls.some(el => {
                const rect = el.getBoundingClientRect();
                return rect.top >= containerRect.top && rect.bottom <= containerRect.bottom;
            });

            if (isAnyVisible) return;

            const currentScrollTop = container.scrollTop;
            let closestEl = activeEls[0];
            let minDiff = Infinity;
            for (const el of activeEls) {
                const diff = Math.abs(el.offsetTop - currentScrollTop);
                if (diff < minDiff) {
                    minDiff = diff;
                    closestEl = el;
                }
            }
            closestEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }, 150);

        return () => clearTimeout(timer);
    }, [pathname]);

    // Initialize all groups as expanded by default in proper enlarged desktop mode
    useEffect(() => {
        try {
            // Remove legacy cache keys that may hold collapsed states
            localStorage.removeItem('sidebar-collapsed');
            localStorage.removeItem('sidebar-groups');

            const savedCollapsed = localStorage.getItem('sidebar-collapsed-v2');
            if (savedCollapsed !== null) {
                setCollapsed(JSON.parse(savedCollapsed));
            } else {
                setCollapsed(false);
            }

            const savedGroups = localStorage.getItem('sidebar-groups-v2');
            if (savedGroups) {
                const parsed = JSON.parse(savedGroups);
                if (parsed && typeof parsed === 'object') {
                    setExpandedGroups(prev => ({ ...prev, ...parsed }));
                }
            }
        } catch (e) {
            console.error('Failed to restore sidebar state', e);
        }
    }, []);

    useEffect(() => {
        try {
            localStorage.setItem('sidebar-collapsed-v2', JSON.stringify(collapsed));
        } catch { }
    }, [collapsed]);

    useEffect(() => {
        try {
            localStorage.setItem('sidebar-groups-v2', JSON.stringify(expandedGroups));
        } catch { }
    }, [expandedGroups]);

    // Listen for click outside to close the More drawer
    useEffect(() => {
        if (!moreOpen) return;
        const handleOutsideClick = (e: MouseEvent) => {
            const target = e.target as HTMLElement;
            if (target.closest('.more-drawer') || target.closest('.more-toggle-btn')) {
                return;
            }
            setMoreOpen(false);
        };
        document.addEventListener('click', handleOutsideClick);
        return () => document.removeEventListener('click', handleOutsideClick);
    }, [moreOpen]);

    const toggleGroup = (title: string) => {
        setExpandedGroups(prev => {
            const current = prev[title] !== false; // defaults to true (expanded)
            return { ...prev, [title]: !current };
        });
    };

    const isActive = useCallback((href: string) => {
        if (href.includes('?')) {
            const [hrefPath, hrefQuery] = href.split('?');
            if (pathname !== hrefPath) return false;
            const targetParams = new URLSearchParams(hrefQuery);
            const actualParams = new URLSearchParams(currentSearch);
            return Array.from(targetParams.entries()).every(([k, v]) => actualParams.get(k) === v);
        }
        if (href === '/import' && new URLSearchParams(currentSearch).get('module') === 'attendance') {
            return false;
        }
        if (href === '/attendance' && new URLSearchParams(currentSearch).get('tab') === 'upload') {
            return false;
        }
        if (href === '/manual_ot_entry' && pathname === '/attendance/ot') {
            return true;
        }
        if (href === '/shift-assignment' && pathname.startsWith('/shift-assignment/history')) {
            return false;
        }
        if (href === '/payroll/salary-calculation' && (
            pathname === '/payroll/salary-calculation' ||
            pathname === '/payroll/calculate' ||
            pathname === '/payroll/weekly-calculation' ||
            pathname === '/payroll/daily-calculation' ||
            pathname === '/payroll/hourly-calculation'
        )) {
            return true;
        }
        return pathname === href || (href !== '/payroll' && href !== '/attendance' && pathname.startsWith(href + '/'));
    }, [pathname, currentSearch]);

    const duplicateHrefs = useMemo(() => {
        const counts: Record<string, number> = {};
        NAV_GROUPS.forEach(g => {
            g.items.forEach(i => {
                counts[i.href] = (counts[i.href] || 0) + 1;
            });
        });
        return counts;
    }, []);

    const isItemActive = useCallback((href: string, _groupTitle?: string) => {
        return isActive(href);
    }, [isActive]);

    // Ensure active group is expanded
    useEffect(() => {
        NAV_GROUPS.forEach(group => {
            if (group.items.some(item => isItemActive(item.href, group.title))) {
                setExpandedGroups(prev => {
                    if (prev[group.title] === false) {
                        return { ...prev, [group.title]: true };
                    }
                    return prev;
                });
            }
        });
    }, [pathname, isItemActive]);

    const isMoreActive = useMemo(() => {
        return moreOpen || MORE_GROUPS.some(group =>
            group.items.some(item => isActive(item.href))
        );
    }, [moreOpen, isActive]);

    const isGroupActive = (group: NavGroup) => {
        return group.items.some(item => isItemActive(item.href, group.title));
    };

    const filteredGroups = useMemo(() => {
        if (permissionsLoading) return [];
        return NAV_GROUPS.map(group => ({
            ...group,
            items: group.items.filter(item => {
                if (!item.module) return true;
                if (item.module === 'SALARY_CALCULATION') {
                    return hasPermission('SALARY_CALCULATION', 'view') ||
                        hasPermission('CALCULATE_PAYROLL', 'view') ||
                        hasPermission('CALCULATE_WEEKLY', 'view') ||
                        hasPermission('PAYROLL', 'view');
                }
                if (item.module === 'CONSOLIDATED_SALARY_SLIP') {
                    return hasPermission('CONSOLIDATED_SALARY_SLIP', 'view') ||
                        hasPermission('REPORTS', 'view');
                }
                if (item.module === 'ATTENDANCE_RECORDS') {
                    return hasPermission('ATTENDANCE_RECORDS', 'view') ||
                        hasPermission('ATTENDANCE', 'view') ||
                        hasPermission('REPORTS', 'view');
                }
                if (item.module === 'PF_REPORT') {
                    return hasPermission('PF_REPORT', 'view') ||
                        hasPermission('REPORTS', 'view') ||
                        hasPermission('PAYROLL', 'view') ||
                        hasPermission('CONSOLIDATED_SALARY_SLIP', 'view');
                }
                if (item.module === 'TDS_REPORT') {
                    return hasPermission('TDS_REPORT', 'view') ||
                        hasPermission('REPORTS', 'view') ||
                        hasPermission('PAYROLL', 'view') ||
                        hasPermission('CONSOLIDATED_SALARY_SLIP', 'view');
                }
                if (item.module === 'ADVANCE_REPORT') {
                    return hasPermission('ADVANCE_REPORT', 'view') ||
                        hasPermission('ADVANCE_DEDUCTION', 'view') ||
                        hasPermission('PAYROLL', 'view') ||
                        hasPermission('REPORTS', 'view');
                }
                if (item.module === 'LICENSE') {
                    return hasPermission('LICENSE', 'view') || hasPermission('COMPANY', 'view');
                }
                return hasPermission(item.module, 'view');
            })
        })).filter(group => group.items.length > 0);
    }, [hasPermission, permissionsLoading]);

    const filteredMoreGroups = useMemo(() => {
        if (permissionsLoading) return [];
        return MORE_GROUPS.map(group => ({
            ...group,
            items: group.items.filter(item => !item.module || hasPermission(item.module, 'view'))
        })).filter(group => group.items.length > 0);
    }, [hasPermission, permissionsLoading]);

    const drawerLeft = useMemo(() => {
        if (mobileOpen) {
            return '270px';
        }
        return collapsed ? '64px' : '270px';
    }, [mobileOpen, collapsed]);

    return (
        <>
            <Suspense fallback={null}>
                <SidebarSearchSync onChange={setCurrentSearch} />
            </Suspense>
            {/* Mobile Backdrop */}
            {mobileOpen && (
                <div
                    onClick={() => setMobileOpen(false)}
                    style={{
                        position: 'fixed',
                        inset: 0,
                        backgroundColor: 'rgba(0,0,0,0.5)',
                        backdropFilter: 'blur(2px)',
                        zIndex: 100,
                    }}
                    className="md:hidden"
                />
            )}

            <div className="print:hidden" style={{ display: 'flex', position: 'relative', height: '100%', zIndex: 101 }}>
                <aside
                    className={`sidebar-nav ${mobileOpen ? 'mobile-open' : ''}`}
                    style={{
                        width: collapsed ? '64px' : '270px',
                        minWidth: collapsed ? '64px' : '270px',
                        transition: 'all 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
                        background: 'rgba(255, 255, 255, 0.95)',
                        borderRight: '1px solid rgba(226, 232, 240, 0.8)',
                        boxShadow: '4px 0 24px rgba(0, 0, 0, 0.02)',
                        display: 'flex',
                        flexDirection: 'column',
                        overflow: 'visible',
                        userSelect: 'none',
                        position: 'relative',
                        zIndex: 100,
                        fontFamily: "'Times New Roman', Times, serif",
                    }}
                >
                    {/* Animated background elements (from CCMS design) */}
                    <div style={{ position: 'absolute', inset: 0, opacity: 0.04, pointerEvents: 'none', zIndex: 0, overflow: 'hidden' }}>
                        <div style={{ position: 'absolute', top: 0, left: 0, width: '120px', height: '120px', backgroundColor: '#3b82f6', borderRadius: '50%', filter: 'blur(40px)' }} />
                        <div style={{ position: 'absolute', bottom: 0, right: 0, width: '100px', height: '100px', backgroundColor: '#8b5cf6', borderRadius: '50%', filter: 'blur(30px)' }} />
                    </div>

                    {/* Company Logo Section */}
                    <div
                        style={{
                            padding: collapsed ? '12px 0' : '12px 14px',
                            display: 'flex',
                            flexDirection: collapsed ? 'column' : 'row',
                            alignItems: 'center',
                            gap: '12px',
                            borderBottom: '1px solid rgba(226, 232, 240, 0.8)',
                            background: 'transparent',
                            position: 'relative',
                            zIndex: 1
                        }}
                    >
                        <div
                            style={{
                                width: collapsed ? '32px' : '40px',
                                height: collapsed ? '32px' : '40px',
                                borderRadius: '8px',
                                display: 'flex',
                                alignItems: 'center',
                                justifySelf: 'center',
                                justifyContent: 'center',
                                overflow: 'hidden',
                                border: '1px solid #cbd5e1',
                                backgroundColor: '#f8fafc',
                                flexShrink: 0
                            }}
                        >
                            {companyInfo?.pr_logo_url ? (
                                <img
                                    src={companyInfo.pr_logo_url}
                                    alt="Logo"
                                    style={{
                                        width: '100%',
                                        height: '100%',
                                        objectFit: 'contain'
                                    }}
                                />
                            ) : (
                                <Building2
                                    className="text-gray-400"
                                    style={{
                                        width: collapsed ? '18px' : '22px',
                                        height: collapsed ? '18px' : '22px'
                                    }}
                                />
                            )}
                        </div>

                        {!collapsed && (
                            <div style={{ overflow: 'hidden', minWidth: 0, flex: 1 }}>
                                <div
                                    title={companyInfo?.pr_company_name || 'Select Company'}
                                    style={{
                                        color: '#0f172a',
                                        fontSize: '16px',
                                        fontWeight: 700,
                                        whiteSpace: 'nowrap',
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                    }}
                                >
                                    {companyInfo?.pr_company_name || 'Select Company'}
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Search Bar (before Home module) */}
                    <SidebarSearchBar collapsed={collapsed} setCollapsed={setCollapsed} />

                    {/* Home Link */}
                    <Link
                        href="/"
                        prefetch={true}
                        onClick={() => handleLinkClick('Home')}
                        className={`sidebar-link ${pathname === '/' ? 'sidebar-link-active' : ''}`}
                        style={{
                            margin: '8px 6px 4px',
                            position: 'relative',
                            zIndex: 1,
                        }}
                    >
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" style={{ opacity: 0.8 }}>
                            <path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z" />
                            <polyline points="9,22 9,12 15,12 15,22" />
                        </svg>
                        {!collapsed && <span>Home</span>}
                    </Link>

                    {/* Divider */}
                    <div style={{ height: '1px', background: 'rgba(226, 232, 240, 0.8)', margin: '4px 10px 6px', position: 'relative', zIndex: 1 }} />

                    {/* Navigation Groups */}
                    <div
                        ref={scrollContainerRef}
                        onScroll={handleSidebarScroll}
                        style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', paddingBottom: '6px', position: 'relative', zIndex: 1 }}
                        className="sidebar-scroll"
                    >
                        {filteredGroups.map(group => {
                            const groupActive = isGroupActive(group);
                            const expanded = (expandedGroups[group.title] !== false) && !collapsed;

                            return (
                                <div key={group.title} style={{ marginBottom: '1px' }}>
                                    {/* Group Header */}
                                    <button
                                        onClick={() => collapsed ? setCollapsed(false) : toggleGroup(group.title)}
                                        title={collapsed ? group.title : undefined}
                                        className="sidebar-group-header"
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '9px',
                                            width: 'calc(100% - 12px)',
                                            padding: '8px 12px',
                                            margin: '2px 6px',
                                            borderRadius: '8px',
                                            border: 'none',
                                            background: groupActive ? 'rgba(37, 99, 235, 0.03)' : 'transparent',
                                            color: groupActive ? '#003bbaff' : '#001effff',
                                            cursor: 'pointer',
                                            fontSize: '13px',
                                            fontWeight: 700,
                                            letterSpacing: '0.08em',
                                            textTransform: 'uppercase',
                                            textAlign: 'left',
                                            fontFamily: 'inherit',
                                        }}
                                    >
                                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, opacity: 0.7 }}>
                                            <path d={group.icon} />
                                        </svg>
                                        {!collapsed && (
                                            <>
                                                <span style={{ flex: 1 }}>{group.title}</span>
                                                <svg
                                                    width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"
                                                    style={{ transition: 'transform 0.2s ease', transform: expanded ? 'rotate(180deg)' : 'rotate(0deg)', opacity: 0.5 }}
                                                >
                                                    <polyline points="6,9 12,15 18,9" />
                                                </svg>
                                            </>
                                        )}
                                    </button>

                                    {/* Group Items */}
                                    {expanded && (
                                        <div style={{ overflow: 'hidden' }}>
                                            {group.items.map(item => {
                                                const active = isItemActive(item.href, group.title);
                                                return (
                                                    <Link
                                                        key={`${group.title}-${item.href}`}
                                                        href={item.href}
                                                        prefetch={true}
                                                        onClick={() => handleLinkClick(group.title)}
                                                        className={`sidebar-link ${active ? 'sidebar-link-active' : ''}`}
                                                        style={{
                                                            paddingLeft: '24px',
                                                        }}
                                                    >
                                                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, opacity: 0.65 }}>
                                                            <path d={item.icon} />
                                                        </svg>
                                                        <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.label}</span>
                                                    </Link>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            );
                        })}

                        {/* More Group Header Button (Not inside Settings) */}
                        {filteredMoreGroups.length > 0 && (
                            <button
                                onClick={() => collapsed ? setCollapsed(false) : setMoreOpen(prev => !prev)}
                                title={collapsed ? 'More' : undefined}
                                className="sidebar-group-header more-toggle-btn"
                                style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '9px',
                                    width: 'calc(100% - 12px)',
                                    padding: '8px 12px',
                                    margin: '2px 6px',
                                    borderRadius: '8px',
                                    border: 'none',
                                    background: isMoreActive ? 'rgba(37, 99, 235, 0.03)' : 'transparent',
                                    color: isMoreActive ? '#003bbaff' : '#001effff',
                                    cursor: 'pointer',
                                    fontSize: '13px',
                                    fontWeight: 700,
                                    letterSpacing: '0.08em',
                                    textTransform: 'uppercase',
                                    textAlign: 'left',
                                    fontFamily: 'inherit',
                                }}
                            >
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, opacity: 0.7 }}>
                                    <circle cx="12" cy="12" r="2" fill="currentColor" stroke="none" />
                                    <circle cx="19" cy="12" r="2" fill="currentColor" stroke="none" />
                                    <circle cx="5" cy="12" r="2" fill="currentColor" stroke="none" />
                                </svg>
                                {!collapsed && (
                                    <>
                                        <span style={{ flex: 1 }}>More</span>
                                        <svg
                                            width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"
                                            style={{ transition: 'transform 0.2s ease', transform: moreOpen ? 'rotate(90deg)' : 'rotate(0deg)', opacity: 0.5 }}
                                        >
                                            <polyline points="9,18 15,12 9,6" />
                                        </svg>
                                    </>
                                )}
                            </button>
                        )}
                    </div>

                    {/* Collapse Toggle */}
                    <button
                        onClick={() => {
                            setCollapsed(!collapsed);
                            setMoreOpen(false);
                        }}
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '8px',
                            padding: '9px',
                            margin: '2px 6px 6px',
                            border: '1px solid #e2e8f0',
                            borderRadius: '8px',
                            background: '#f8fafc',
                            color: '#64748b',
                            cursor: 'pointer',
                            fontSize: '13px',
                            transition: 'all 0.15s ease',
                            fontFamily: 'inherit',
                            position: 'relative',
                            zIndex: 1
                        }}
                        onMouseEnter={e => { e.currentTarget.style.background = 'rgba(226, 232, 240, 0.5)'; e.currentTarget.style.color = '#0f172a'; }}
                        onMouseLeave={e => { e.currentTarget.style.background = '#f8fafc'; e.currentTarget.style.color = '#64748b'; }}
                        title={collapsed ? 'Expand Sidebar' : 'Collapse Sidebar'}
                    >
                        <svg
                            width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"
                            style={{ transition: 'transform 0.2s ease', transform: collapsed ? 'rotate(180deg)' : 'rotate(0deg)' }}
                        >
                            <polyline points="11,17 6,12 11,7" />
                            <polyline points="18,17 13,12 18,7" />
                        </svg>
                        {!collapsed && <span>Collapse</span>}
                    </button>
                </aside>

                {/* More Drawer */}
                {filteredMoreGroups.length > 0 && (
                    <div
                        className="more-drawer"
                        style={{
                            position: 'absolute',
                            top: 0,
                            bottom: 0,
                            left: drawerLeft,
                            width: '220px',
                            transform: moreOpen ? 'translateX(0)' : 'translateX(-100%)',
                            opacity: moreOpen ? 1 : 0,
                            visibility: moreOpen ? 'visible' : 'hidden',
                            transition: 'all 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
                            background: 'rgba(255, 255, 255, 0.92)',
                            backdropFilter: 'blur(16px)',
                            borderRight: '1px solid rgba(226, 232, 240, 0.8)',
                            boxShadow: '4px 0 24px rgba(0, 0, 0, 0.05)',
                            zIndex: 1,
                            display: 'flex',
                            flexDirection: 'column',
                            overflow: 'hidden',
                            userSelect: 'none',
                            fontFamily: "'Times New Roman', Times, serif",
                        }}
                    >
                        {/* Header */}
                        <div
                            style={{
                                padding: '16px 14px 12px',
                                borderBottom: '1px solid rgba(226, 232, 240, 0.8)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                            }}
                        >
                            <span style={{ fontWeight: 700, fontSize: '15px', color: '#0f172a' }}>More Option</span>
                            <button
                                onClick={() => setMoreOpen(false)}
                                style={{
                                    border: 'none',
                                    background: 'transparent',
                                    cursor: 'pointer',
                                    color: '#64748b',
                                    padding: '4px',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    borderRadius: '4px',
                                }}
                                onMouseEnter={e => e.currentTarget.style.background = 'rgba(0,0,0,0.05)'}
                                onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                            >
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                                    <line x1="18" y1="6" x2="6" y2="18"></line>
                                    <line x1="6" y1="6" x2="18" y2="18"></line>
                                </svg>
                            </button>
                        </div>

                        {/* Content */}
                        <div style={{ flex: 1, overflowY: 'auto', padding: '8px 0' }} className="sidebar-scroll">
                            {filteredMoreGroups.map(group => (
                                <div key={group.title} style={{ marginBottom: '14px' }}>
                                    <div
                                        style={{
                                            padding: '4px 14px',
                                            fontSize: '12px',
                                            fontWeight: 700,
                                            letterSpacing: '0.08em',
                                            textTransform: 'uppercase',
                                            color: '#003bbaff',
                                            opacity: 0.8,
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '8px',
                                        }}
                                    >
                                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                                            <path d={group.icon} />
                                        </svg>
                                        <span>{group.title}</span>
                                    </div>
                                    <div style={{ marginTop: '4px' }}>
                                        {group.items.map(item => {
                                            const active = isItemActive(item.href, group.title);
                                            return (
                                                <Link
                                                    key={item.href}
                                                    href={item.href}
                                                    prefetch={true}
                                                    onClick={() => handleLinkClick(group.title)}
                                                    className={`sidebar-link ${active ? 'sidebar-link-active' : ''}`}
                                                    style={{
                                                        paddingLeft: '16px',
                                                        marginLeft: '8px',
                                                        marginRight: '8px',
                                                    }}
                                                >
                                                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, opacity: 0.65 }}>
                                                        <path d={item.icon} />
                                                    </svg>
                                                    <span>{item.label}</span>
                                                </Link>
                                            );
                                        })}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        </>
    );
});

export default Sidebar;
