"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import { useRouter, usePathname } from "next/navigation";
import { clearAuth, isAuthenticated, getUser, getUserRole, authenticatedFetch } from "@/app/utils/authHelper";
import { useModal } from "@/components/ModalProvider";
import { getActiveCompany, setActiveCompany, resolveActiveCompany } from "@/app/utils/companyHelper";

const CustomTitleBar = () => {
    const router = useRouter();
    const pathname = usePathname();
    const { showConfirm } = useModal();
    const [isLoggedIn, setIsLoggedIn] = useState(false);
    const [authView, setAuthView] = useState("login");
    const [customTitle, setCustomTitle] = useState<string | null>(null);
    const [userName, setUserName] = useState<string>("");
    const [userRole, setUserRole] = useState<string>("");
    const [companyName, setCompanyName] = useState<string>("");
    const [activeCompanyId, setActiveCompanyId] = useState<number | null>(null);
    const [companyOwner, setCompanyOwner] = useState<string>(() => {
        if (typeof window !== 'undefined') {
            const active = getActiveCompany();
            return active?.owner_name || localStorage.getItem('companyOwnerName') || '';
        }
        return '';
    });
    const [companiesList, setCompaniesList] = useState<any[]>([]);
    const [companyMenuOpen, setCompanyMenuOpen] = useState(false);
    const [mounted, setMounted] = useState(false);
    const companiesRequestRef = useRef<Promise<void> | null>(null);
    const companyDropdownRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        setMounted(true);
    }, []);

    // Close company dropdown when clicking outside or pressing Escape
    useEffect(() => {
        if (!companyMenuOpen) return;

        const handleClickOutside = (event: MouseEvent) => {
            if (companyDropdownRef.current && !companyDropdownRef.current.contains(event.target as Node)) {
                setCompanyMenuOpen(false);
            }
        };

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setCompanyMenuOpen(false);
            }
        };

        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleKeyDown);

        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [companyMenuOpen]);

    // Single in-flight request: 'storage' + 'auth-change' fire together on company switch
    const fetchCompanies = useCallback(() => {
        if (companiesRequestRef.current) return companiesRequestRef.current;
        companiesRequestRef.current = authenticatedFetch('/api/company')
            .then(res => res.json())
            .then(data => {
                if (data.success) {
                    const incomingComps = (data.availableCompanies && Array.isArray(data.availableCompanies) && data.availableCompanies.length > 0)
                        ? data.availableCompanies
                        : [];

                    let savedComps: any[] = [];
                    try {
                        const savedAvailable = localStorage.getItem('availableCompanies');
                        if (savedAvailable) {
                            const parsed = JSON.parse(savedAvailable);
                            if (Array.isArray(parsed) && parsed.length > 0) savedComps = parsed;
                        }
                    } catch {}

                    const active = getActiveCompany();
                    const activeDbKey = (active?.db_name || '').trim().toLowerCase();

                    // Merge unique companies by db_name/id so distinct tenant DBs with the same company_name stay separate
                    const compMap = new Map();
                    for (const c of incomingComps) {
                        if (!c) continue;
                        const key = (c.db_name || String(c.pr_company_id || c.company_id || c.id || '') || c.company_name || c.pr_company_name || c.name || '').trim().toLowerCase();
                        if (key) {
                            const existing = compMap.get(key) || {};
                            compMap.set(key, { ...existing, ...c, owner_name: c.owner_name || c.ownerName || existing.owner_name || '' });
                        }
                    }
                    const tenantDataComps = Array.isArray(data.data) ? data.data : [];
                    if (incomingComps.length === 0) {
                        for (const c of (tenantDataComps.length > 0 ? tenantDataComps : savedComps)) {
                            if (!c) continue;
                            const key = (c.db_name || String(c.pr_company_id || c.company_id || c.id || '') || c.company_name || c.pr_company_name || c.name || '').trim().toLowerCase();
                            if (key) {
                                const existing = compMap.get(key) || {};
                                compMap.set(key, { ...existing, ...c, owner_name: c.owner_name || c.ownerName || existing.owner_name || '' });
                            }
                        }
                    } else {
                        for (const c of tenantDataComps) {
                            if (!c) continue;
                            const cNameLower = (c.pr_company_name || c.company_name || c.name || '').trim().toLowerCase();
                            const matchedKey = Array.from(compMap.keys()).find((k) => {
                                const item = compMap.get(k);
                                if (activeDbKey && item?.db_name?.toLowerCase() === activeDbKey) return true;
                                return Number(item?.pr_company_id || item?.company_id || item?.id) === Number(c.pr_company_id)
                                    || (cNameLower && (item?.company_name || item?.pr_company_name || item?.name || '').toLowerCase() === cNameLower);
                            });
                            const key = matchedKey || activeDbKey || String(c.pr_company_id || '') || cNameLower;
                            if (key) {
                                const existing = compMap.get(key) || {};
                                compMap.set(key, { ...c, ...existing, owner_name: existing.owner_name || c.owner_name || c.ownerName || '' });
                            }
                        }
                    }

                    const allComps = Array.from(compMap.values());
                    setCompaniesList(allComps);
                    try {
                        localStorage.setItem('availableCompanies', JSON.stringify(allComps));
                    } catch {}

                    const activeComp = tenantDataComps.length > 0 ? tenantDataComps[0] : null;
                    const currName = activeComp?.pr_company_name || (active ? active.name : "");
                    const currId = Number(activeComp?.pr_company_id || (active ? active.id : 0));
                    if (currName) setCompanyName(currName);
                    if (currId) setActiveCompanyId(currId);

                    const matchedComp = allComps.find(ac =>
                        (activeDbKey && ac.db_name?.toLowerCase() === activeDbKey) ||
                        (currId && Number(ac.pr_company_id || ac.company_id || ac.id) === currId) ||
                        (currName && (ac.company_name || ac.pr_company_name || ac.name || '').toLowerCase() === currName.toLowerCase())
                    );
                    const owner = matchedComp?.owner_name || matchedComp?.ownerName || active?.owner_name || '';
                    if (owner) setCompanyOwner(owner);
                }
            })
            .catch(err => console.error("Error fetching companies title bar:", err))
            .finally(() => {
                companiesRequestRef.current = null;
            });
        return companiesRequestRef.current;
    }, []);

    useEffect(() => {
        const checkAuth = () => {
            const authed = isAuthenticated();
            setIsLoggedIn(authed);
            if (authed) {
                const user = getUser() as any;
                if (user) {
                    setUserName(user.name || user.username || user.fullName || user.email || "User");
                }
                const role = getUserRole();
                setUserRole(role);

                try {
                    const savedAvailable = localStorage.getItem('availableCompanies');
                    if (savedAvailable) {
                        const parsed = JSON.parse(savedAvailable);
                        if (Array.isArray(parsed) && parsed.length > 0) setCompaniesList(parsed);
                    }
                } catch {}

                const active = getActiveCompany();
                if (active) {
                    setCompanyName(active.name);
                    setActiveCompanyId(active.id);
                    if (active.owner_name) {
                        setCompanyOwner(active.owner_name);
                    }
                }
                fetchCompanies();
            } else {
                setUserName("");
                setUserRole("");
                setCompanyName("");
                setCompanyOwner("");
                setActiveCompanyId(null);
                setCompaniesList([]);
            }
        };

        const handleAuthView = (e: any) => {
            if (e.detail) setAuthView(e.detail);
        };

        const handleUpdateTitle = (e: any) => {
            if (e.detail) setCustomTitle(e.detail);
        };

        const handleCompanySwitch = (e: any) => {
            if (e.detail) {
                setCompanyName(e.detail.name || e.detail.pr_company_name || "");
                setActiveCompanyId(Number(e.detail.id || e.detail.pr_company_id));
                const owner = e.detail.owner_name || e.detail.ownerName || e.detail.pr_owner_name || "";
                if (owner) setCompanyOwner(owner);
            }
        };

        // Auth/company state is refreshed via events below, not on every navigation
        checkAuth();
        // Listen for storage changes
        window.addEventListener('storage', checkAuth);
        // Listen for custom auth events from our own app
        window.addEventListener('auth-change', checkAuth);
        window.addEventListener('company-switched', handleCompanySwitch as EventListener);
        window.addEventListener('auth-view-change', handleAuthView as EventListener);
        window.addEventListener('update-title', handleUpdateTitle as EventListener);
        return () => {
            window.removeEventListener('storage', checkAuth);
            window.removeEventListener('auth-change', checkAuth);
            window.removeEventListener('company-switched', handleCompanySwitch as EventListener);
            window.removeEventListener('auth-view-change', handleAuthView as EventListener);
            window.removeEventListener('update-title', handleUpdateTitle as EventListener);
        };
    }, [fetchCompanies]);
    // Reset custom title on path change
    useEffect(() => {
        setCustomTitle(null);
    }, [pathname]);
    const handleMinimize = () => {
        (window as any).electronAPI?.minimize();
    };
    const handleMaximize = () => {
        (window as any).electronAPI?.maximize();
    };
    const handleClose = () => {
        (window as any).electronAPI?.close();
    };
    const handleLogout = async () => {
        const confirmed = await showConfirm("Are you sure you want to logout?", "Logout");
        if (confirmed) {
            try {
                await authenticatedFetch('/api/auth/logout', {
                    method: 'POST',
                    keepalive: true,
                });
            } catch {
                // Do not block client logout if logout logging request fails
            }
            clearAuth();
            window.location.href = "/"; // Force a full reload to clear states
        }
    };
    const handleBack = (e: React.MouseEvent) => {
        e.stopPropagation();
        router.back();
    };
    const isHome = pathname === "/";
    const getModuleName = (path: string): string => {
        if (path === "/") {
            return isLoggedIn ? "Dashboard" : (authView === "login" ? "Sign In" : "Security Setup");
        }
        const routeMap: Record<string, string> = {
            "/employee": "Employee",
            "/employee/add": "Add Employee",
            "/attendance": "Attendance Management",
            "/attendance_manual_entry": "Attendance Manual Entry",
            "/manual_ot_entry": "OT Entry",
            "/attendance/ot": "OT Entry - Single Employee",
            "/biometric-sync": "Bio-metric Sync",
            "/overtime-rules": "OT Rule",
            "/leavetype": "Leave Types",
            "/leave-entitlements": "Leave Apply",
            "/employee-leave-entitlements": "Leave Allocation",
            "/leave-request": "Leave Approval",
            "/leave_allocation": "Holidays",
            "/holiday": "Holidays",
            "/company": "Company",
            "/company/create": "Add Company",
            "/user": "User Management",
            "/department": "Department",
            "/department/create": "Add Department",
            "/subdepartment": "Sub-Department",
            "/designation": "Designation",
            "/designation/create": "Add Designation",
            "/leavetype/add": "Add Leave Type",
            "/payroll": "Payroll Dashboard",
            "/payroll/calculate": "Calculate Monthly",
            "/payroll/weekly-calculation": "Calculate Weekly",
            "/payroll/advance-deduction": "Advance & Deduction",
            "/payroll/ot-amount": "OT Report",
            "/payroll/ot-payout": "OT Payout",
            "/payroll/split-amount": "Split Amount",
            "/salary/structure": "Salary Structure",
            "/shift-management": "Shift Master",
            "/shift-assignment": "Shift Change / Assignment",
            "/shift-assignment/history": "Shift Assignment History",
            "/shift-transfer": "Shift Transfer",
            "/shift-transfer/history": "Shift Transfer History",
            "/driver_trips": "Driver Trips",
            "/mess-settings": "Mess Whatsapp Alert",
            "/transfer": "Employee Transfers",
            "/transfer-history": "Transfer History",
            "/reports/advance-report": "Advance Report",
            "/reports/department-history": "Department History",
            "/reports/pf-report": "PF Report",
            "/reports/tds-report": "TDS Report",
            "/attendance-records": "Attendance Records & Reports",
            "/permissions": "Permission Management",
            "/permissions/add": "Add Permission",
            "/permission-master": "Permission",
            "/role-permission": "Role Management",
            "/settings/rules": "Late Penalty Rule",
            "/settings/hierarchy": "Approval Hierarchy",
            "/settings/backup": "Backup and Restore",
            "/settings/license": "License Management",
            "/consolidated_salary_slip": "Consolidated Slips",
            "/itd": "Income Tax Declarations",
            "/import": "Master Setup",
        };
        if (routeMap[path]) return routeMap[path];
        if (path.startsWith("/shift-assignment/history")) return "Shift Assignment History";
        if (path.startsWith("/shift-transfer/history")) return "Shift Transfer History";
        const segment = path.split("/").filter(Boolean).pop() || "";
        return segment
            .replace(/[-_]/g, " ")
            .replace(/\b\w/g, (c) => c.toUpperCase());
    };

    const moduleName = getModuleName(pathname || "/");

    const getRoleBadgeStyle = (role: string): string => {
        const r = (role || '').toUpperCase();
        if (r === 'OWNER' || r === 'MASTER') {
            return 'bg-purple-50 text-purple-700 border-purple-200';
        }
        if (r === 'ADMIN' || r === 'SUPERADMIN') {
            return 'bg-blue-50 text-blue-700 border-blue-200';
        }
        if (r.includes('MANAGER') || r.includes('DEPT') || r === 'HR') {
            return 'bg-amber-50 text-amber-700 border-amber-200';
        }
        return 'bg-slate-100 text-slate-700 border-slate-200';
    };

    return (
        <div
            suppressHydrationWarning
            className="flex items-center justify-between select-none"
            style={{
                height: "44px",
                background: "#ffffff",
                borderBottom: "1px solid #e2e8f0",
                WebkitAppRegion: "drag",
                position: "sticky",
                top: 0,
                zIndex: 10000,
                width: "100%",
            } as React.CSSProperties}
        >
            {/* Left: Hamburger + Back button + Logo */}
            <div className="flex items-center px-4 gap-2" style={{ minWidth: "200px" }}>
                {/* Mobile Hamburger (Visible only on < 768px) */}
                <button
                    onClick={() => window.dispatchEvent(new CustomEvent('toggle-sidebar'))}
                    className="md:hidden flex items-center justify-center w-8 h-8 rounded-md transition-colors focus:outline-none"
                    style={{
                        WebkitAppRegion: "no-drag",
                        color: "#475569",
                        backgroundColor: "transparent",
                    } as React.CSSProperties}
                    onMouseEnter={e => (e.currentTarget.style.backgroundColor = "rgba(0,0,0,0.04)")}
                    onMouseLeave={e => (e.currentTarget.style.backgroundColor = "transparent")}
                    title="Menu"
                >
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
                    </svg>
                </button>

                {!isHome && (
                    <button
                        onClick={handleBack}
                        className="flex items-center justify-center w-7 h-7 rounded-full transition-colors focus:outline-none"
                        style={{
                            WebkitAppRegion: "no-drag",
                            color: "#475569",
                            backgroundColor: "transparent",
                        } as React.CSSProperties}
                        onMouseEnter={e => (e.currentTarget.style.backgroundColor = "rgba(0,0,0,0.04)")}
                        onMouseLeave={e => (e.currentTarget.style.backgroundColor = "transparent")}
                        title="Go Back (Esc)"
                    >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                        </svg>
                    </button>
                )}

                {/* Custom Brand Logo Text */}
                <div
                    onClick={() => {
                        router.push("/");
                    }}
                    style={{
                        fontSize: "16px",
                        fontWeight: 900,
                        color: "#0f172a",
                        cursor: "pointer",
                        WebkitAppRegion: "no-drag",
                        userSelect: "none",
                        display: "flex",
                        alignItems: "center",
                        paddingRight: "6px"
                    } as React.CSSProperties}
                    title="Home"
                >
                    Pay<span style={{ color: "#2563eb" }}>+</span>
                </div>

                <button
                    onClick={() => {
                        window.location.reload();
                    }}
                    className="flex items-center justify-center w-7 h-7 rounded-full transition-colors focus:outline-none"
                    style={{
                        WebkitAppRegion: "no-drag",
                        color: "#64748b",
                        backgroundColor: "transparent",
                    } as React.CSSProperties}
                    onMouseEnter={e => (e.currentTarget.style.backgroundColor = "rgba(0,0,0,0.04)")}
                    onMouseLeave={e => (e.currentTarget.style.backgroundColor = "transparent")}
                    title="Refresh"
                >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h5M20 20v-5h-5M4 9a8 8 0 0114.32-3.32M20 15a8 8 0 01-14.32 3.32" />
                    </svg>
                </button>
            </div>

            {/* Center: Module name */}
            <div
                className="flex-1 flex items-center justify-center gap-2"
                style={{ pointerEvents: "none" }}
            >
                <span
                    suppressHydrationWarning
                    style={{
                        fontSize: "12.5px",
                        fontWeight: 600,
                        color: "#334155",
                        letterSpacing: "0.04em",
                    }}
                >
                    {customTitle || moduleName}
                </span>
            </div>

            {/* Right: User Info + Window controls */}
            <div
                className="flex h-full items-center"
                style={{ justifyContent: "flex-end", WebkitAppRegion: "no-drag" } as React.CSSProperties}
            >
                {/* Active Company Name (single company, no switcher dropdown) */}
                {isLoggedIn && companyName && (
                    <div
                        className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 rounded-md border border-slate-200 select-none shadow-xs mr-2"
                        title={companyName}
                    >
                        <svg className="w-3.5 h-3.5 text-blue-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5" />
                        </svg>
                        <span className="font-semibold text-slate-800 max-w-[160px] truncate">
                            {companyName}
                        </span>
                    </div>
                )}

                {/* User Info */}
                {isLoggedIn && (() => {
                    const activeDbKey = (getActiveCompany()?.db_name || '').trim().toLowerCase();
                    const matchedComp = companiesList.find(c =>
                        (activeDbKey && (c.db_name || '').trim().toLowerCase() === activeDbKey) ||
                        (activeCompanyId && Number(c.pr_company_id || c.company_id || c.id) === Number(activeCompanyId)) ||
                        (companyName && (c.company_name || c.pr_company_name || c.name || '').toLowerCase() === companyName.toLowerCase())
                    );
                    const resolvedOwner = companyOwner || matchedComp?.owner_name || matchedComp?.ownerName || '';
                    const isOwnerRole = (userRole || '').toUpperCase() === 'OWNER';
                    const displayedName = (isOwnerRole && resolvedOwner) ? resolvedOwner : userName;

                    return (
                        <div className="hidden sm:flex items-center px-3 border-r border-gray-200 h-6 mr-1">
                            {displayedName && (
                                <div className="flex items-center gap-2 max-w-[280px]">
                                    <div
                                        className="w-1.5 h-1.5 rounded-full bg-green-500 shadow-[0_0_8px_rgba(34,197,94,0.4)] shrink-0"
                                        title="Active Session"
                                    />
                                    <span
                                        className="text-[11px] text-slate-700 font-bold truncate uppercase tracking-tight"
                                        title={`Logged in as ${displayedName}${userRole ? ` (${userRole})` : ''}`}
                                    >
                                        {displayedName}
                                    </span>
                                    {userRole && (
                                        <span
                                            className={`inline-flex items-center px-1.5 py-0.5 rounded text-[9.5px] font-bold uppercase tracking-wider border shrink-0 ${getRoleBadgeStyle(userRole)}`}
                                            title={`Role: ${userRole}`}
                                        >
                                            {userRole.replace(/_/g, ' ')}
                                        </span>
                                    )}
                                </div>
                            )}
                        </div>
                    );
                })()}

                {/* Logout Button */}
                {isLoggedIn && (
                    <button
                        onClick={handleLogout}
                        className="flex h-full items-center justify-center transition-colors focus:outline-none"
                        style={{ width: "44px", color: "#ef4444" }}
                        onMouseEnter={e => (e.currentTarget.style.backgroundColor = "rgba(239, 68, 68, 0.08)")}
                        onMouseLeave={e => (e.currentTarget.style.backgroundColor = "transparent")}
                        title="Logout"
                    >
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
                        </svg>
                    </button>
                )}

                <button
                    onClick={handleMinimize}
                    className="flex h-full items-center justify-center transition-colors focus:outline-none"
                    style={{ width: "44px", color: "#475569" }}
                    onMouseEnter={e => (e.currentTarget.style.backgroundColor = "rgba(0,0,0,0.04)")}
                    onMouseLeave={e => (e.currentTarget.style.backgroundColor = "transparent")}
                    title="Minimize"
                >
                    <div style={{ width: "10px", height: "1.5px", backgroundColor: "currentColor", borderRadius: "1px" }} />
                </button>

                <button
                    onClick={handleMaximize}
                    className="flex h-full items-center justify-center transition-colors focus:outline-none"
                    style={{ width: "44px", color: "#475569" }}
                    onMouseEnter={e => (e.currentTarget.style.backgroundColor = "rgba(0,0,0,0.04)")}
                    onMouseLeave={e => (e.currentTarget.style.backgroundColor = "transparent")}
                    title="Maximize"
                >
                    <div style={{
                        width: "10px", height: "10px",
                        border: "1.5px solid currentColor",
                        borderRadius: "2px",
                    }} />
                </button>

                <button
                    onClick={handleClose}
                    className="flex h-full items-center justify-center transition-colors focus:outline-none"
                    style={{ width: "44px", color: "#475569" }}
                    onMouseEnter={e => {
                        e.currentTarget.style.backgroundColor = "#e81123";
                        e.currentTarget.style.color = "#fff";
                    }}
                    onMouseLeave={e => {
                        e.currentTarget.style.backgroundColor = "transparent";
                        e.currentTarget.style.color = "#475569";
                    }}
                    title="Close"
                >
                    <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                        <line x1="1" y1="1" x2="9" y2="9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                        <line x1="9" y1="1" x2="1" y2="9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                    </svg>
                </button>
            </div>
        </div>
    );
};

export default CustomTitleBar;
