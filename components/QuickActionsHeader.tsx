'use client';

import React, { useMemo } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { usePendingRequests } from './PendingRequestsContext';

interface HeaderModule {
    label: string;
    href: string;
    icon: string;
    module: string;
    description: string;
    accentColor: string;
    darkAccent: string;
    lightBg: string;
    lightBorder: string;
}

const HEADER_MODULES: HeaderModule[] = [
    {
        label: 'Bio-metric Sync',
        href: '/biometric-sync',
        icon: 'M12 11c0 3.517-1.009 6.799-2.753 9.571m-3.44-2.04l.054-.09A13.916 13.916 0 008 11a4 4 0 118 0c0 1.017-.07 2.019-.203 3m-2.118 6.844A21.88 21.88 0 0015.171 17m3.839 1.132c.645-2.266.99-4.659.99-7.132A8 8 0 004.07 9m5.936 8.706a12.01 12.01 0 01-1.006-6.706c0-.663.537-1.2 1.2-1.2h.001c.664 0 1.2.537 1.2 1.2a9.61 9.61 0 00.706 3.666',
        module: 'BIOMETRIC',
        description: 'Sync biometric punches & logs',
        accentColor: '#0284c7', // Sky Blue
        darkAccent: '#0369a1',
        lightBg: '#f0f9ff',
        lightBorder: '#bae6fd',
    },
    {
        label: 'Attendance Records & Reports',
        href: '/attendance-records',
        icon: 'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z',
        module: 'ATTENDANCE_RECORDS',
        description: 'Daily attendance logs & muster roll',
        accentColor: '#059669', // Emerald Green
        darkAccent: '#047857',
        lightBg: '#ecfdf5',
        lightBorder: '#a7f3d0',
    },
    {
        label: 'Salary Calculation',
        href: '/payroll/salary-calculation',
        icon: 'M9 7h6m0 10v-3m-3 3h.01M9 17h.01M9 14h.01M12 14h.01M15 11h.01M12 11h.01M9 11h.01M7 21h10a2 2 0 002-2V5a2 2 0 00-2-2H7a2 2 0 00-2 2v14a2 2 0 002 2z',
        module: 'SALARY_CALCULATION',
        description: 'Process and calculate monthly payroll',
        accentColor: '#7c3aed', // Purple Violet
        darkAccent: '#6d28d9',
        lightBg: '#f5f3ff',
        lightBorder: '#ddd6fe',
    },
    {
        label: 'Consolidate Salary',
        href: '/consolidated_salary_slip',
        icon: 'M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10',
        module: 'CONSOLIDATED_SALARY_SLIP',
        description: 'Download consolidated salary sheets',
        accentColor: '#d97706', // Amber Gold
        darkAccent: '#b45309',
        lightBg: '#fffbeb',
        lightBorder: '#fde68a',
    },
    {
        label: 'Leave Approval',
        href: '/leave-request',
        icon: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2',
        module: 'LEAVE_REQUEST',
        description: 'Pending leave requests & approvals',
        accentColor: '#e11d48', // Rose Pink
        darkAccent: '#be123c',
        lightBg: '#fff1f2',
        lightBorder: '#fecdd3',
    },
];

export default function QuickActionsHeader() {
    const pathname = usePathname() || '/';
    const { hasPermission, loading: permissionsLoading } = usePermissions();
    const { counts, dismissed, canViewAlert, notifyInPageFilter } = usePendingRequests();

    const showPendingLinks = dismissed && counts.totalPending > 0 && canViewAlert;

    const pendingRequestRows = useMemo(
        () => [
            {
                label: 'Leave Requests',
                count: counts.leaveRequests,
                href: '/leave-request?status=PENDING',
                dotColor: '#f59e0b',
                badgeBg: '#fef3c7',
                badgeText: '#b45309',
            },
            {
                label: 'Password Change Requests',
                count: counts.passwordRequests,
                href: '/user?status=password_pending',
                dotColor: '#9333ea',
                badgeBg: '#f3e8ff',
                badgeText: '#7e22ce',
            },
            {
                label: 'Permission Requests',
                count: counts.permissionRequests,
                href: '/permissions?status=PENDING',
                dotColor: '#2563eb',
                badgeBg: '#dbeafe',
                badgeText: '#1d4ed8',
            },
        ],
        [counts.leaveRequests, counts.passwordRequests, counts.permissionRequests]
    );

    const isModuleActive = (href: string) => {
        if (href === '/payroll/salary-calculation' && (
            pathname === '/payroll/salary-calculation' ||
            pathname === '/payroll/calculate' ||
            pathname === '/payroll/weekly-calculation' ||
            pathname === '/payroll/daily-calculation' ||
            pathname === '/payroll/hourly-calculation'
        )) {
            return true;
        }
        return pathname === href || (href !== '/' && pathname.startsWith(href + '/'));
    };

    const visibleModules = useMemo(() => {
        if (permissionsLoading) return [];
        return HEADER_MODULES.filter(item => {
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
            return hasPermission(item.module, 'view');
        });
    }, [hasPermission, permissionsLoading]);

    if (pathname === '/license' || pathname === '/login') {
        return null;
    }

    if (!permissionsLoading && visibleModules.length === 0 && !showPendingLinks) {
        return null;
    }

    return (
        <header className="quick-actions-header-wrapper no-scrollbar">
            {visibleModules.length > 0 && (
                <div className="quick-actions-capsule">
                    {/* 1. Sleek Minimalist Quick Actions Badge */}
                    <div className="quick-actions-badge-pill">
                        <span className="quick-actions-bolt-circle">
                            <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor">
                                <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                            </svg>
                        </span>
                        <span className="quick-actions-badge-text">
                            QUICK ACTIONS
                        </span>
                    </div>

                    {/* 2. Responsive Module Action Pills */}
                    {visibleModules.map((item) => {
                        const active = isModuleActive(item.href);

                        return (
                            <Link
                                key={item.href}
                                href={item.href}
                                onClick={() => {
                                    if (typeof window !== 'undefined') {
                                        sessionStorage.removeItem('attendance_records_return_state');
                                    }
                                }}
                                title={item.description}
                                className={`quick-action-pill ${active ? 'active-pill' : ''}`}
                                style={{
                                    background: active
                                        ? `linear-gradient(135deg, ${item.accentColor} 0%, ${item.darkAccent} 100%)`
                                        : '#f8fafc',
                                    color: active ? '#ffffff' : '#1e293b',
                                    border: active
                                        ? `1px solid ${item.darkAccent}`
                                        : '1px solid #e2e8f0',
                                    ['--pill-accent' as string]: item.accentColor,
                                    ['--pill-dark' as string]: item.darkAccent,
                                    ['--pill-light-border' as string]: item.lightBorder,
                                    ['--pill-glow-soft' as string]: `${item.accentColor}66`,
                                    ['--pill-glow-ambient' as string]: `${item.accentColor}33`,
                                    ['--pill-glow-ring' as string]: `${item.accentColor}22`,
                                }}
                            >
                                <svg
                                    width="14"
                                    height="14"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke={active ? '#ffffff' : item.accentColor}
                                    strokeWidth={active ? 2.4 : 2}
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    className="quick-action-svg-icon"
                                >
                                    <path d={item.icon} />
                                </svg>

                                <span className="quick-action-label">{item.label}</span>

                                {active && <span className="quick-action-active-dot" />}
                            </Link>
                        );
                    })}
                </div>
            )}

            {/* 3. Dismissed Warning Summary: 3-Row Request Notification Hyperlinks */}
            {showPendingLinks && (
                <nav
                    aria-label="Pending request notifications"
                    className="quick-actions-pending-box"
                >
                    {pendingRequestRows.map((row) => (
                        <div key={row.href} className="quick-actions-pending-row">
                            <Link
                                href={row.href}
                                onClick={() => notifyInPageFilter(row.href)}
                                className={`quick-actions-pending-link ${row.count === 0 ? 'is-zero' : ''}`}
                                title={`Go to ${row.label} (${row.count} pending)`}
                            >
                                <span
                                    className="quick-actions-pending-dot"
                                    style={{ backgroundColor: row.dotColor }}
                                />
                                <span className="quick-actions-pending-text">{row.label}</span>
                                <span
                                    className="quick-actions-pending-count"
                                    style={{
                                        backgroundColor: row.count > 0 ? row.badgeBg : '#f1f5f9',
                                        color: row.count > 0 ? row.badgeText : '#64748b',
                                    }}
                                >
                                    {row.count}
                                </span>
                            </Link>
                        </div>
                    ))}
                </nav>
            )}
        </header>
    );
}
