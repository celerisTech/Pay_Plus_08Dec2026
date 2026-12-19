"use client";

import { useEffect, useState, useMemo, useRef } from "react";
import { useRouter } from "next/navigation";
import Link from 'next/link';
import { usePermissions } from "@/lib/auth/PermissionsContext";
import { authenticatedFetch } from "@/app/utils/authHelper";
import { getActiveCompany, getActiveCompanyId, resolveActiveCompany } from "@/app/utils/companyHelper";
import { getTimeGreeting } from "@/lib/utils/greeting";

interface DashboardStats {
    totalEmployees: number;
    totalCompanies: number;
    pendingPayroll: number;
    processedPayroll: number;
    presentEmployees: number;
    absentEmployees: number;
}

export default function HomePage() {
    const router = useRouter();
    const { hasPermission, loading: permissionsLoading } = usePermissions();
    const [stats, setStats] = useState<DashboardStats>(() => {
        if (typeof window !== 'undefined') {
            try {
                const cached = localStorage.getItem('cached_dashboard_stats');
                if (cached) return JSON.parse(cached);
            } catch (e) {}
        }
        return {
            totalEmployees: 0,
            totalCompanies: 0,
            pendingPayroll: 0,
            processedPayroll: 0,
            presentEmployees: 0,
            absentEmployees: 0
        };
    });
    const [activeCompany, setActiveCompany] = useState<any>(() => getActiveCompany());
    const hasCachedStatsRef = useRef<boolean>((() => {
        if (typeof window !== 'undefined') {
            try {
                return Boolean(localStorage.getItem('cached_dashboard_stats'));
            } catch (e) {}
        }
        return false;
    })());
    const [loading, setLoading] = useState(() => !hasCachedStatsRef.current);
    const activeFetchIdRef = useRef(0);

    const currentMonth = useMemo(() => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    }, []);

    useEffect(() => {
        if (!permissionsLoading) {
            fetchDashboardStats();
        }

        const handleCompanySwitched = (e: any) => {
            const newComp = e.detail;
            setActiveCompany(newComp);
            fetchDashboardStats(newComp?.id || newComp?.pr_company_id);
        };

        const handleAuthChange = () => fetchDashboardStats();

        window.addEventListener('company-switched', handleCompanySwitched as EventListener);
        window.addEventListener('auth-change', handleAuthChange);

        return () => {
            window.removeEventListener('company-switched', handleCompanySwitched as EventListener);
            window.removeEventListener('auth-change', handleAuthChange);
        };
    }, [permissionsLoading, currentMonth]);

    const fetchDashboardStats = async (overrideCompanyId?: string | number) => {
        const fetchId = ++activeFetchIdRef.current;
        let retries = 0;
        let success = false;

        while (!success && retries < 3) {
            if (fetchId !== activeFetchIdRef.current) return;
            try {
                // Keep cached cards visible during background refresh; only show loading state when no cache exists
                if (!hasCachedStatsRef.current) {
                    setLoading(true);
                }

                const activeCompId = overrideCompanyId || getActiveCompanyId();
                const canViewPayroll = hasPermission('PAYROLL', 'view');
                const canViewEmployee = hasPermission('EMPLOYEE', 'view');
                const canViewCompany = hasPermission('COMPANY', 'view');

                // Payroll dashboard already returns totalEmployees; only fetch /api/employee if user lacks PAYROLL view permission
                const empUrl = activeCompId ? `/api/employee?company_id=${activeCompId}&exclude_photo=true` : '/api/employee?exclude_photo=true';
                const payrollUrl = activeCompId 
                    ? `/api/payroll/dashboard?month=${currentMonth}&companyId=${activeCompId}&statsOnly=true`
                    : `/api/payroll/dashboard?month=${currentMonth}&statsOnly=true`;

                const [employeesRes, companiesRes, payrollRes] = await Promise.all([
                    (!canViewPayroll && canViewEmployee) ? authenticatedFetch(empUrl) : Promise.resolve({ ok: true, json: async () => ({ success: false, data: [] }) } as any),
                    canViewCompany ? authenticatedFetch('/api/company?lite=true') : Promise.resolve({ ok: true, json: async () => ({ success: true, data: [] }) } as any),
                    canViewPayroll ? authenticatedFetch(payrollUrl) : Promise.resolve({ ok: true, json: async () => ({ success: true, data: { stats: {} } }) } as any)
                ]);

                if (fetchId !== activeFetchIdRef.current) return;

                const getJson = async (res: Response, name: string) => {
                    if (!res.ok) {
                        if (res.status === 401 || res.status === 403) return { success: true, data: [] };
                        console.error(`API Error (${name}):`, res.status);
                        return { success: false, data: [] };
                    }
                    try {
                        return await res.json();
                    } catch (e) {
                        return { success: false, data: [] };
                    }
                };

                const [employeesData, companiesData, payrollData] = await Promise.all([
                    getJson(employeesRes, 'employee'),
                    getJson(companiesRes, 'company'),
                    getJson(payrollRes, 'payroll')
                ]);

                if (fetchId !== activeFetchIdRef.current) return;

                if (companiesData.success && companiesData.data?.length > 0) {
                    const resolved = resolveActiveCompany(companiesData.data);
                    if (resolved) {
                        setActiveCompany(resolved);
                    }
                }

                const pStats = payrollData?.data?.stats || {};
                const newStats: DashboardStats = {
                    totalEmployees: canViewPayroll
                        ? Number(pStats.totalEmployees || 0)
                        : (employeesData.success ? (employeesData.data?.length || 0) : 0),
                    totalCompanies: companiesData.success ? (companiesData.data?.length || 0) : 0,
                    pendingPayroll: Number(pStats.pendingEmployees || 0),
                    processedPayroll: Number(pStats.processedEmployees || 0),
                    presentEmployees: Number(pStats.presentEmployees || 0),
                    absentEmployees: Number(pStats.absentEmployees || 0)
                };

                setStats(newStats);
                hasCachedStatsRef.current = true;
                try {
                    localStorage.setItem('cached_dashboard_stats', JSON.stringify(newStats));
                } catch (e) {}
                success = true;
            } catch (error) {
                console.error(`Error fetching dashboard stats (attempt ${retries + 1}):`, error);
                retries++;
                if (retries < 3) await new Promise(r => setTimeout(r, 1000));
            } finally {
                if (fetchId === activeFetchIdRef.current && (success || retries >= 3)) {
                    setLoading(false);
                }
            }
        }
    };

    const [currentHour, setCurrentHour] = useState(() => new Date().getHours());

    useEffect(() => {
        const syncCurrentHour = () => {
            const nextHour = new Date().getHours();
            setCurrentHour((prev) => (prev === nextHour ? prev : nextHour));
        };
        const handleVisibilityChange = () => {
            if (document.visibilityState === 'visible') {
                syncCurrentHour();
            }
        };
        const interval = setInterval(syncCurrentHour, 60_000);
        window.addEventListener('focus', syncCurrentHour);
        document.addEventListener('visibilitychange', handleVisibilityChange);
        return () => {
            clearInterval(interval);
            window.removeEventListener('focus', syncCurrentHour);
            document.removeEventListener('visibilitychange', handleVisibilityChange);
        };
    }, []);

    const greetingText = useMemo(() => getTimeGreeting(currentHour), [currentHour]);

    const todayDate = useMemo(() => {
        return new Date().toLocaleDateString('en-US', {
            weekday: 'long',
            year: 'numeric',
            month: 'long',
            day: 'numeric'
        });
    }, []);

    const statCards = useMemo(() => [
        {
            label: 'Employees',
            value: stats.totalEmployees,
            icon: 'M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z',
            color: '#2563eb',
            bgGradient: '#eff6ff',
            module: 'EMPLOYEE',
            href: '/employee',
        },
        {
            label: 'Present Employees',
            value: stats.presentEmployees,
            icon: 'M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z',
            color: '#10b981',
            bgGradient: '#ecfdf5',
            module: 'ATTENDANCE',
            href: '/attendance-records',
        },
        {
            label: 'Absent Employees',
            value: stats.absentEmployees,
            icon: 'M16 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2m16-10l4 4m0-4l-4 4m-7-9a4 4 0 11-8 0 4 4 0 018 0z',
            color: '#ef4444',
            bgGradient: '#fef2f2',
            module: 'ATTENDANCE',
            href: '/attendance-records',
        },
    ].filter(card => hasPermission(card.module, 'view')), [stats.totalEmployees, stats.presentEmployees, stats.absentEmployees, hasPermission]);


    const attendanceRate = useMemo(() => {
        const total = stats.presentEmployees + stats.absentEmployees;
        return total > 0 ? Math.round((stats.presentEmployees / total) * 100) : 0;
    }, [stats.presentEmployees, stats.absentEmployees]);

    const payrollCompletionRate = useMemo(() => {
        const total = stats.processedPayroll + stats.pendingPayroll;
        return total > 0 ? Math.round((stats.processedPayroll / total) * 100) : 0;
    }, [stats.processedPayroll, stats.pendingPayroll]);

    return (
        <div style={{ padding: '20px 24px', minHeight: '100%', background: '#f4f7fb', position: 'relative', overflowY: 'auto' }}>
            {/* Ambient Background Glow matching electron/splash.html */}
            <div style={{
                position: 'absolute',
                top: 0,
                right: 0,
                width: '400px',
                height: '400px',
                background: 'radial-gradient(circle, rgba(59, 130, 246, 0.05), transparent 70%)',
                filter: 'blur(80px)',
                pointerEvents: 'none',
                zIndex: 0
            }} />

            {/* Premium Header/Hero Welcome Banner */}
            <div style={{
                padding: '20px 20px',
                color: '#464646ff',
                marginBottom: '10px',
                position: 'relative',
                overflow: 'hidden',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                zIndex: 1
            }}>
                <div style={{
                    position: 'absolute',
                    right: '-40px',
                    bottom: '-40px',
                    width: '180px',
                    height: '180px',
                    borderRadius: '50%',
                    background: 'rgba(255,255,255,0.06)',
                    pointerEvents: 'none'
                }} />
                <div>
                    <h1 style={{ fontSize: '26px', fontWeight: 800, color: '#0f172a', margin: 0, letterSpacing: '-0.02em', display: 'flex', alignItems: 'center', gap: '8px' }}>
                        {greetingText} 👋
                    </h1>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '6px' }}>
                        <p style={{ fontSize: '13px', color: '#475569', margin: 0, fontWeight: 500, display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#64748b" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                                <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                                <line x1="16" y1="2" x2="16" y2="6" />
                                <line x1="8" y1="2" x2="8" y2="6" />
                                <line x1="3" y1="10" x2="21" y2="10" />
                            </svg>
                            {todayDate} — Pay+ Dashboard
                        </p>
                        {activeCompany && (
                            <span style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '6px',
                                background: '#dcfce7',
                                border: 'none',
                                color: '#166534',
                                padding: '3px 10px',
                                borderRadius: '4px',
                                fontSize: '11.5px',
                                fontWeight: 600,
                            }}>
                                <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: '#16a34a' }} />
                                {activeCompany.name || activeCompany.pr_company_name}
                            </span>
                        )}
                    </div>
                </div>
                <div style={{ display: 'flex', gap: '8px', zIndex: 1 }}>
                    {hasPermission('PAYROLL', 'create') && (
                        <Link
                            href="/payroll/calculate"
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '6px',
                                padding: '9px 18px',
                                background: '#ffffff',
                                color: '#0f172a',
                                border: '1px solid #e2e8f0',
                                borderRadius: '6px',
                                fontSize: '12.5px',
                                fontWeight: 700,
                                textDecoration: 'none',
                                transition: 'all 0.15s ease',
                                boxShadow: '0 1px 3px rgba(15, 23, 42, 0.05)',
                            }}
                            className="btn-hover-scale"
                        >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
                                <path d="M9 7h6m0 10v-3m-3 3h.01M9 17h.01M9 14h.01M12 14h.01M15 11h.01M12 11h.01M9 11h.01M7 21h10a2 2 0 002-2V5a2 2 0 00-2-2H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
                            </svg>
                            Run Payroll
                        </Link>
                    )}
                    {hasPermission('EMPLOYEE', 'create') && (
                        <Link
                            href="/employee/add"
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '6px',
                                padding: '9px 18px',
                                background: '#ffffff',
                                color: '#0f172a',
                                border: '1px solid #e2e8f0',
                                borderRadius: '6px',
                                fontSize: '12.5px',
                                fontWeight: 700,
                                textDecoration: 'none',
                                transition: 'all 0.15s ease',
                                boxShadow: '0 1px 3px rgba(15, 23, 42, 0.05)',
                            }}
                            className="btn-hover-scale"
                        >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
                                <path d="M12 5v14m7-7H5" />
                            </svg>
                            Add Employee
                        </Link>
                    )}
                </div>
            </div>

            {/* Stat Cards */}
            {!loading && (
                <div style={{
                    display: 'grid',
                    gridTemplateColumns: `repeat(${statCards.length}, minmax(0, 1fr))`,
                    gap: '12px',
                    marginBottom: '20px',
                    zIndex: 1,
                    position: 'relative'
                }}>
                    {statCards.map((card, i) => (
                        <div
                            key={i}
                            className="stat-card"
                            onClick={() => router.push(card.href)}
                            style={{
                                background: '#ffffff',
                                borderRadius: '6px',
                                padding: '18px 20px',
                                border: 'none',
                                borderLeft: `3px solid ${card.color}`,
                                boxShadow: '0 2px 8px rgba(15, 23, 42, 0.05)',
                                position: 'relative',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '16px',
                                minHeight: '96px'
                            }}
                        >
                            <div style={{
                                width: '46px',
                                height: '46px',
                                borderRadius: '8px',
                                background: card.bgGradient,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0,
                            }}>
                                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke={card.color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                                    <path d={card.icon} />
                                </svg>
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                                <p style={{ fontSize: '11px', fontWeight: 700, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.05em', margin: 0 }}>
                                    {card.label}
                                </p>
                                <p style={{ fontSize: '28px', fontWeight: 800, color: '#0f172a', margin: '3px 0 4px', lineHeight: 1 }}>
                                    {card.value}
                                </p>
                                <span style={{ fontSize: '11px', color: '#64748b', display: 'flex', alignItems: 'center', gap: '5px', fontWeight: 500 }}>
                                    <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: card.color }}></span>
                                    {card.label === 'Employees' ? 'Total active database' :
                                     card.label === 'Present Employees' ? 'Present today' : 'Absent today'}
                                </span>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {/* Live Analytics Dashboard Section */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '16px', marginBottom: '20px', zIndex: 1, position: 'relative' }}>
                {/* Attendance Analytics Widget */}
                <div style={{
                    background: '#ffffff',
                    border: 'none',
                    borderRadius: '6px',
                    padding: '20px 24px',
                    boxShadow: '0 2px 8px rgba(15, 23, 42, 0.05)',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    minHeight: '145px'
                }}>
                    <div>
                        <h3 style={{ fontSize: '14px', fontWeight: 700, color: '#0f172a', margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#2563eb" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                                <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                                <circle cx="8.5" cy="7" r="4" />
                            </svg>
                            Today&apos;s Attendance Rate
                        </h3>
                        <p style={{ fontSize: '12px', color: '#64748b', marginTop: '3px' }}>
                            Workforce active tracking
                        </p>
                    </div>
                    
                    <div style={{ display: 'flex', alignItems: 'center', gap: '24px', marginTop: '14px' }}>
                        {/* Circular Progress using conic gradient */}
                        <div style={{
                            width: '72px',
                            height: '72px',
                            borderRadius: '50%',
                            background: `conic-gradient(#2563eb ${attendanceRate}%, #eef2f6 ${attendanceRate}% 100%)`,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            position: 'relative',
                            flexShrink: 0
                        }}>
                            <div style={{
                                width: '54px',
                                height: '54px',
                                borderRadius: '50%',
                                background: '#ffffff',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontSize: '13px',
                                fontWeight: 800,
                                color: '#0f172a'
                            }}>
                                {attendanceRate}%
                            </div>
                        </div>
                        
                        <div style={{ flex: 1 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginBottom: '8px' }}>
                                <span style={{ color: '#475569', fontWeight: 500, display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    <span style={{ width: '7px', height: '7px', borderRadius: '50%', backgroundColor: '#2563eb' }}></span>
                                    Present
                                </span>
                                <span style={{ color: '#0f172a', fontWeight: 700 }}>{stats.presentEmployees}</span>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                                <span style={{ color: '#475569', fontWeight: 500, display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    <span style={{ width: '7px', height: '7px', borderRadius: '50%', backgroundColor: '#cbd5e1' }}></span>
                                    Absent
                                </span>
                                <span style={{ color: '#0f172a', fontWeight: 700 }}>{stats.absentEmployees}</span>
                            </div>
                        </div>
                    </div>
                </div>

                {/* Payroll Analytics Widget */}
                <div style={{
                    background: '#ffffff',
                    border: 'none',
                    borderRadius: '6px',
                    padding: '20px 24px',
                    boxShadow: '0 2px 8px rgba(15, 23, 42, 0.05)',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    minHeight: '145px'
                }}>
                    <div>
                        <h3 style={{ fontSize: '14px', fontWeight: 700, color: '#0f172a', margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#2563eb" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                                <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                                <line x1="16" y1="2" x2="16" y2="6" />
                                <line x1="8" y1="2" x2="8" y2="6" />
                                <line x1="3" y1="10" x2="21" y2="10" />
                            </svg>
                            Payroll Completion Progress
                        </h3>
                        <p style={{ fontSize: '12px', color: '#64748b', marginTop: '3px' }}>
                            Disbursement readiness indicator
                        </p>
                    </div>
                    
                    <div style={{ marginTop: '14px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginBottom: '6px' }}>
                            <span style={{ color: '#475569', fontWeight: 600 }}>Completed</span>
                            <span style={{ color: '#2563eb', fontWeight: 800 }}>{payrollCompletionRate}%</span>
                        </div>
                        <div style={{ width: '100%', height: '10px', background: '#eef2f6', borderRadius: '6px', overflow: 'hidden' }}>
                            <div style={{
                                width: `${payrollCompletionRate}%`,
                                height: '100%',
                                background: 'linear-gradient(90deg, #3b82f6, #2563eb)',
                                borderRadius: '6px'
                            }} />
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#64748b', marginTop: '10px' }}>
                            <span>Processed: {stats.processedPayroll}</span>
                            <span>Pending: {stats.pendingPayroll}</span>
                        </div>
                    </div>
                </div>
            </div>

            {/* Keyboard Shortcuts Info */}
            <div style={{
                background: '#ffffff',
                border: 'none',
                borderRadius: '6px',
                padding: '18px 22px',
                boxShadow: '0 2px 8px rgba(15, 23, 42, 0.05)',
                zIndex: 1,
                position: 'relative'
            }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px' }}>
                    <h3 style={{ fontSize: '13px', fontWeight: 700, color: '#1f2937', margin: 0, display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#2563eb" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                            <rect x="2" y="6" width="20" height="12" rx="2" />
                            <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8" />
                        </svg>
                        Keyboard Shortcuts Legend
                    </h3>
                    <span style={{ fontSize: '11px', color: '#6b7280', fontWeight: 500 }}>
                        Press keys or click shortcut to navigate
                    </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5">
                    {[
                        { key: 'Alt+H', label: 'Home', href: '/' },
                        {
                            key: 'Ctrl+K',
                            label: 'Search Modules',
                            action: () => {
                                const searchInput = document.querySelector('input[data-search-input="true"]') as HTMLInputElement;
                                if (searchInput) {
                                    searchInput.focus();
                                }
                                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
                            }
                        },
                        { key: 'Alt+C', label: 'Company', href: '/company' },
                        { key: 'Alt+E', label: 'Employees', href: '/employee' },
                        { key: 'Alt+A', label: 'Attendance', href: '/attendance' },
                        { key: 'Alt+L', label: 'Leave', href: '/leavetype' },
                        { key: 'Alt+S', label: 'Shifts', href: '/shift-management' },
                        { key: 'Alt+P', label: 'Payroll', href: '/payroll' },
                        { key: 'Alt+D', label: 'Driver Trips', href: '/driver_trips' },
                        { key: 'Esc', label: 'Go Back', action: () => router.back() },
                        { key: 'Enter', label: 'Next Field' },
                    ].map((shortcut, i) => (
                        <div
                            key={i}
                            onClick={() => {
                                if (shortcut.href) router.push(shortcut.href);
                                else if (shortcut.action) shortcut.action();
                            }}
                            className={`flex items-center justify-between px-3.5 py-2.5 rounded-md border transition-all ${
                                shortcut.href || shortcut.action
                                    ? 'bg-slate-50/80 border-slate-200/80 hover:bg-blue-50/90 hover:border-blue-300 hover:shadow-xs cursor-pointer group'
                                    : 'bg-slate-50/50 border-slate-100 cursor-default'
                            }`}
                        >
                            <span className="text-xs font-semibold text-slate-700 group-hover:text-blue-700 transition-colors">
                                {shortcut.label}
                            </span>
                            <kbd className="text-[10.5px] font-bold text-blue-700 bg-white border border-blue-200 rounded px-2 py-0.5 shadow-2xs group-hover:border-blue-400 group-hover:bg-blue-50 transition-colors" style={{ fontFamily: 'var(--font-geist-mono), monospace' }}>
                                {shortcut.key}
                            </kbd>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
}
