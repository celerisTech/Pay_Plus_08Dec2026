'use client';

import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { authenticatedFetch, isAuthenticated } from '@/app/utils/authHelper';
import { usePermissions } from '@/lib/auth/PermissionsContext';

export interface PendingCounts {
    leaveRequests: number;
    accountRequests: number;
    passwordRequests: number;
    permissionRequests: number;
    totalPending: number;
}

interface PendingRequestsContextValue {
    counts: PendingCounts;
    dismissed: boolean;
    canViewAlert: boolean;
    dismissBanner: () => void;
    refreshCounts: () => Promise<void>;
    navigateToRequest: (path: string) => void;
    notifyInPageFilter: (path: string) => void;
}

const DEFAULT_COUNTS: PendingCounts = {
    leaveRequests: 0,
    accountRequests: 0,
    passwordRequests: 0,
    permissionRequests: 0,
    totalPending: 0,
};

const DISMISSED_STORAGE_KEY = 'pending_approvals_dismissed';
const DISMISSED_COUNT_STORAGE_KEY = 'pending_approvals_last_dismissed_count';

const PendingRequestsContext = createContext<PendingRequestsContextValue | undefined>(undefined);

function clearDismissedStorage() {
    if (typeof window === 'undefined') return;
    try {
        sessionStorage.removeItem(DISMISSED_STORAGE_KEY);
        sessionStorage.removeItem(DISMISSED_COUNT_STORAGE_KEY);
    } catch {
        // Ignore storage access errors
    }
}

function getStoredDismissState(): { dismissed: boolean; lastDismissedCount: number | null } {
    if (typeof window === 'undefined') {
        return { dismissed: false, lastDismissedCount: null };
    }
    try {
        const storedDismissed = sessionStorage.getItem(DISMISSED_STORAGE_KEY) === 'true';
        const storedCountRaw = sessionStorage.getItem(DISMISSED_COUNT_STORAGE_KEY);
        const storedCount = storedCountRaw !== null ? Number(storedCountRaw) : null;
        if (storedDismissed && storedCount !== null && !Number.isNaN(storedCount)) {
            return { dismissed: true, lastDismissedCount: storedCount };
        }
    } catch {
        // Ignore storage access errors
    }
    return { dismissed: false, lastDismissedCount: null };
}

export function PendingRequestsProvider({ children }: { children: React.ReactNode }) {
    const router = useRouter();
    const pathname = usePathname();
    const { user, hasPermission } = usePermissions();

    const [counts, setCounts] = useState<PendingCounts>(DEFAULT_COUNTS);
    const [dismissed, setDismissed] = useState<boolean>(() => getStoredDismissState().dismissed);
    const [lastDismissedCount, setLastDismissedCount] = useState<number | null>(
        () => getStoredDismissState().lastDismissedCount
    );

    // Permission check: Admins, Managers, Superadmins, or users with LEAVE/USER permissions
    const canViewAlert = useMemo(() => {
        if (!user) return true; // Default to true while user context loads
        const role = (user.role || '').toUpperCase();
        const isAdminOrManager =
            ['ADMIN', 'OWNER', 'MASTER', 'SUPERADMIN', 'MANAGER', 'DEPT_HEAD', 'HR'].includes(role) ||
            user.userId === 1;
        if (isAdminOrManager) return true;
        return (
            hasPermission('LEAVE_REQUEST', 'view') ||
            hasPermission('USERS', 'view') ||
            hasPermission('PERMISSIONS', 'view')
        );
    }, [user, hasPermission]);

    const fetchCounts = useCallback(async () => {
        if (!isAuthenticated()) {
            return;
        }
        try {
            const res = await authenticatedFetch('/api/pending-requests/summary');
            if (res.ok) {
                const json = await res.json();
                if (json.success && json.data) {
                    const newCounts: PendingCounts = {
                        leaveRequests: Number(json.data.leaveRequests || 0),
                        accountRequests: Number(json.data.accountRequests || 0),
                        passwordRequests: Number(json.data.passwordRequests || 0),
                        permissionRequests: Number(json.data.permissionRequests || 0),
                        totalPending: Number(json.data.totalPending || 0),
                    };
                    setCounts(newCounts);

                    if (newCounts.totalPending === 0) {
                        setDismissed(false);
                        setLastDismissedCount(null);
                        clearDismissedStorage();
                    } else if (lastDismissedCount !== null && newCounts.totalPending > lastDismissedCount) {
                        // Automatically un-dismiss when new pending requests arrive
                        setDismissed(false);
                        setLastDismissedCount(null);
                        clearDismissedStorage();
                    }
                }
            }
        } catch (err) {
            // Silently fail on network/auth edge cases during navigation
            console.debug('[PendingRequestsContext] fetch error:', err);
        }
    }, [lastDismissedCount]);

    useEffect(() => {
        const initialTimer = setTimeout(() => {
            void fetchCounts();
        }, 0);

        // 1. Periodically check for new requests from mobile every 15 seconds (skipped while hidden)
        const intervalId = setInterval(() => {
            if (!document.hidden) void fetchCounts();
        }, 15000);

        // 2. Refresh on window focus, local approval/rejection events, auth or company switch
        const handleRefresh = () => {
            if (!isAuthenticated()) {
                setCounts(DEFAULT_COUNTS);
                return;
            }
            void fetchCounts();
        };
        window.addEventListener('focus', handleRefresh);
        window.addEventListener('refresh-pending-requests', handleRefresh);
        window.addEventListener('auth-change', handleRefresh);
        window.addEventListener('company-switched', handleRefresh);

        return () => {
            clearTimeout(initialTimer);
            clearInterval(intervalId);
            window.removeEventListener('focus', handleRefresh);
            window.removeEventListener('refresh-pending-requests', handleRefresh);
            window.removeEventListener('auth-change', handleRefresh);
            window.removeEventListener('company-switched', handleRefresh);
        };
    }, [fetchCounts]);

    const dismissBanner = useCallback(() => {
        setDismissed(true);
        setLastDismissedCount(counts.totalPending);
        try {
            sessionStorage.setItem(DISMISSED_STORAGE_KEY, 'true');
            sessionStorage.setItem(DISMISSED_COUNT_STORAGE_KEY, String(counts.totalPending));
        } catch {
            // Ignore storage access errors
        }
    }, [counts.totalPending]);

    const notifyInPageFilter = useCallback(
        (path: string) => {
            if (pathname === '/user') {
                if (path.includes('status=pending')) {
                    window.dispatchEvent(new CustomEvent('user-status-filter', { detail: 'pending' }));
                } else if (path.includes('status=password_pending')) {
                    window.dispatchEvent(new CustomEvent('user-status-filter', { detail: 'password_pending' }));
                }
            } else if (pathname === '/leave-request' && path.includes('status=PENDING')) {
                window.dispatchEvent(new CustomEvent('leave-status-filter', { detail: 'PENDING' }));
            } else if (pathname === '/permissions' && path.includes('status=PENDING')) {
                window.dispatchEvent(new CustomEvent('permission-status-filter', { detail: 'PENDING' }));
            }
        },
        [pathname]
    );

    const navigateToRequest = useCallback(
        (path: string) => {
            notifyInPageFilter(path);
            router.push(path);
        },
        [notifyInPageFilter, router]
    );

    const value = useMemo(
        () => ({
            counts,
            dismissed,
            canViewAlert,
            dismissBanner,
            refreshCounts: fetchCounts,
            navigateToRequest,
            notifyInPageFilter,
        }),
        [counts, dismissed, canViewAlert, dismissBanner, fetchCounts, navigateToRequest, notifyInPageFilter]
    );

    return <PendingRequestsContext.Provider value={value}>{children}</PendingRequestsContext.Provider>;
}

export function usePendingRequests(): PendingRequestsContextValue {
    const context = useContext(PendingRequestsContext);
    if (!context) {
        throw new Error('usePendingRequests must be used within a PendingRequestsProvider');
    }
    return context;
}
