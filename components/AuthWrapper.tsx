'use client';

import React, { useState, useEffect } from 'react';
import Login from './Login';
import SetPassword from './SetPassword';
import LicenseActivation from './license/LicenseActivation';
import LicenseMonitor from './license/LicenseMonitor';
import { isAuthenticated, clearAuth, authenticatedFetch } from '@/app/utils/authHelper';
import type { EvaluatedLicenseStatus } from '@/lib/license-status';

interface AuthWrapperProps {
    children: React.ReactNode;
}

const hasCachedValidLicense = () =>
    typeof window !== 'undefined' && localStorage.getItem('payplus_license_valid') === 'true';

const AuthWrapper: React.FC<AuthWrapperProps> = ({ children }) => {
    // Optimistic start: if the last check found a valid license, render immediately and re-verify in the background.
    // (Render is still gated by `mounted`, so server and first client markup match.)
    const [mounted, setMounted] = useState(false);
    const [isLoggedIn, setIsLoggedIn] = useState<boolean | null>(() => (hasCachedValidLicense() ? isAuthenticated() : null));
    const [showSetPassword, setShowSetPassword] = useState<boolean>(false);
    const [licenseValid, setLicenseValid] = useState<boolean | null>(() => (hasCachedValidLicense() ? true : null));
    const [expiredAlertStatus, setExpiredAlertStatus] = useState<EvaluatedLicenseStatus | null>(null);
    const [prefillLicenseMobile, setPrefillLicenseMobile] = useState<string>('');
    const [prefillLicenseDb, setPrefillLicenseDb] = useState<string>('');

    useEffect(() => {
        setMounted(true);
    }, []);

    useEffect(() => {
        const initializeApp = async () => {
            try {
                const authed = isAuthenticated();

                // 1. Check License (scoped to logged-in user's company when authenticated)
                let fetchedStatus: EvaluatedLicenseStatus | null = null;
                try {
                    let status: EvaluatedLicenseStatus | null = null;
                    if (authed) {
                        const res = await authenticatedFetch('/api/license/status', { cache: 'no-store' });
                        status = await res.json();
                    } else if ((window as any).electron?.checkLicenseExpiry) {
                        status = await (window as any).electron.checkLicenseExpiry();
                    } else {
                        const res = await fetch('/api/license/status', { cache: 'no-store' });
                        status = await res.json();
                    }
                    fetchedStatus = status ?? null;
                } catch (licErr) {
                    console.error('[AuthWrapper] License check error:', licErr);
                }

                // When already logged in, enforce license status strictly for that active session's company
                if (authed) {
                    if (fetchedStatus?.status === 'valid') {
                        setLicenseValid(true);
                        setExpiredAlertStatus(null);
                        setIsLoggedIn(true);
                        if (typeof window !== 'undefined') {
                            localStorage.setItem('payplus_license_valid', 'true');
                        }
                        return;
                    }

                    clearAuth();
                    if (typeof window !== 'undefined') {
                        localStorage.setItem('payplus_license_valid', 'false');
                    }

                    if (fetchedStatus?.status === 'expired') {
                        setExpiredAlertStatus(fetchedStatus);
                        setLicenseValid(true);
                        setIsLoggedIn(false);
                        return;
                    }

                    setLicenseValid(false);
                    setIsLoggedIn(false);
                    return;
                }

                // Not logged in yet:
                // Only block at startup when there is no license at all (fresh install).
                // If default DB is expired, still show Login so each company is verified on sign-in.
                if (fetchedStatus?.status === 'no_license') {
                    setLicenseValid(false);
                    setIsLoggedIn(false);
                    if (typeof window !== 'undefined') {
                        localStorage.setItem('payplus_license_valid', 'false');
                    }
                    return;
                }

                setLicenseValid(true);
                setIsLoggedIn(false);
                if (typeof window !== 'undefined') {
                    localStorage.setItem('payplus_license_valid', fetchedStatus?.status === 'valid' ? 'true' : 'false');
                }

                // 2. Check if Setup is needed when NOT authenticated
                let setupNeeded = false;
                if (!authed) {
                    let fetchSuccess = false;
                    let retries = 0;
                    while (!fetchSuccess && retries < 3) {
                        try {
                            const setupDb = typeof window !== 'undefined' ? localStorage.getItem('setup_db_name') : null;
                            const setupUrl = setupDb ? `/api/auth/check-setup?dbName=${encodeURIComponent(setupDb)}` : '/api/auth/check-setup';
                            const response = await fetch(setupUrl, setupDb ? { headers: { 'x-database-name': setupDb } } : undefined);
                            if (response.ok) {
                                const data = await response.json();
                                setupNeeded = data.setupNeeded;
                                fetchSuccess = true;
                            } else {
                                throw new Error(`Server returned ${response.status}`);
                            }
                        } catch (e) {
                            console.error(`Setup check attempt ${retries + 1} failed:`, e);
                            retries++;
                            if (retries < 3) await new Promise(r => setTimeout(r, 500));
                        }
                    }

                    if (setupNeeded) {
                        setShowSetPassword(true);
                        window.dispatchEvent(new CustomEvent('auth-view-change', { detail: 'setup' }));
                    } else {
                        window.dispatchEvent(new CustomEvent('auth-view-change', { detail: 'login' }));
                    }
                }
            } catch (error) {
                console.error('[AuthWrapper] Initialization error:', error);
                setLicenseValid(false);
                setIsLoggedIn(false);
            }
        };

        initializeApp();

        // 4. Set up auto-logout at midnight (Railway time 24:00)
        const checkMidnight = () => {
            const now = new Date();
            let nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);

            // Check every minute to be resilient against system sleep/hibernation
            const intervalId = setInterval(() => {
                const currentTime = new Date();
                if (currentTime >= nextMidnight) {
                    console.log('[Auth] Midnight reached. Refreshing for a clean start...');
                    clearInterval(intervalId);
                    import('@/app/utils/authHelper').then(module => {
                        module.clearAuth();
                        window.location.href = '/'; // Shows Splash Screen -> Login
                    });
                }
            }, 60000);

            return intervalId;
        };

        const handleLicenseExpiredEvent = (e: Event) => {
            const detail = (e as CustomEvent)?.detail;
            clearAuth();
            if (typeof window !== 'undefined') {
                localStorage.setItem('payplus_license_valid', 'false');
            }
            if (detail?.mobile) {
                setPrefillLicenseMobile(String(detail.mobile));
            }
            if (detail?.dbName) {
                setPrefillLicenseDb(String(detail.dbName));
            }
            setExpiredAlertStatus({
                status: 'expired',
                daysRemaining: 0,
                expiresAt: detail?.expiresAt || null,
                shouldWarn: true,
                alertLevel: 'expired',
            });
            setLicenseValid(true);
            setIsLoggedIn(false);
        };

        window.addEventListener('payplus-license-expired', handleLicenseExpiredEvent);
        const logoutTimer = checkMidnight();
        return () => {
            window.removeEventListener('payplus-license-expired', handleLicenseExpiredEvent);
            clearInterval(logoutTimer);
        };
    }, []);

    const handleLicenseActivationSuccess = async (activationData?: { mobile?: string }) => {
        if (typeof window !== 'undefined') {
            localStorage.setItem('payplus_license_valid', 'true');
        }
        if (activationData?.mobile) {
            setPrefillLicenseMobile(String(activationData.mobile));
        }
        setExpiredAlertStatus(null);
        setLicenseValid(true);
        const authed = isAuthenticated();
        setIsLoggedIn(authed);

        if (!authed) {
            try {
                const setupDb = typeof window !== 'undefined' ? localStorage.getItem('setup_db_name') : null;
                const setupUrl = setupDb ? `/api/auth/check-setup?dbName=${encodeURIComponent(setupDb)}` : '/api/auth/check-setup';
                const response = await fetch(setupUrl, setupDb ? { headers: { 'x-database-name': setupDb } } : undefined);
                if (response.ok) {
                    const data = await response.json();
                    setShowSetPassword(Boolean(data?.setupNeeded));
                    return;
                }
            } catch {
                // Fall back to login view if setup check fails
            }
            setShowSetPassword(false);
        }
    };

    const handleLoginSuccess = () => {
        setExpiredAlertStatus(null);
        setPrefillLicenseMobile('');
        setPrefillLicenseDb('');
        if (typeof window !== 'undefined') {
            localStorage.setItem('payplus_license_valid', 'true');
        }
        setIsLoggedIn(true);
    };

    const handleSetPasswordSuccess = () => {
        setIsLoggedIn(true);
        setShowSetPassword(false);
    };

    const handleSwitchToSetPassword = () => {
        setShowSetPassword(true);
        window.dispatchEvent(new CustomEvent('auth-view-change', { detail: 'setup' }));
    };

    const handleSwitchToLogin = () => {
        setShowSetPassword(false);
        window.dispatchEvent(new CustomEvent('auth-view-change', { detail: 'login' }));
    };

    // Show loading while checking license/auth or mounting
    if (!mounted || licenseValid === null) {
        return (
            <div className="min-h-screen flex items-center justify-center bg-gray-50">
                <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-blue-600"></div>
            </div>
        );
    }

    // Stage 1: No license on fresh install → Show License Activation (with Login here option for multi-company)
    if (!licenseValid) {
        return (
            <>
                {expiredAlertStatus?.status === 'expired' && (
                    <LicenseMonitor forcedStatus={expiredAlertStatus} />
                )}
                <LicenseActivation
                    defaultMode={expiredAlertStatus?.status === 'expired' ? 'renew' : 'new'}
                    initialMobile={prefillLicenseMobile}
                    targetDbName={prefillLicenseDb}
                    onActivationSuccess={handleLicenseActivationSuccess}
                    onCancel={(enteredMobile?: string) => {
                        if (enteredMobile) {
                            setPrefillLicenseMobile(enteredMobile);
                        }
                        setLicenseValid(true);
                        setIsLoggedIn(false);
                        setShowSetPassword(false);
                    }}
                />
            </>
        );
    }

    // Show loading while checking auth
    if (isLoggedIn === null) {
        return (
            <div className="min-h-screen flex items-center justify-center bg-gray-50">
                <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-blue-600"></div>
            </div>
        );
    }

    // Stage 2 & 3: Not logged in → Show Set Password or Login (+ Expired banner only after expired company attempt/session)
    if (!isLoggedIn) {
        if (showSetPassword) {
            return (
                <SetPassword
                    onSetPasswordSuccess={handleSetPasswordSuccess}
                    onSwitchToLogin={handleSwitchToLogin}
                    onSwitchToLicense={() => setLicenseValid(false)}
                />
            );
        }
        return (
            <>
                {expiredAlertStatus?.status === 'expired' && (
                    <LicenseMonitor forcedStatus={expiredAlertStatus} />
                )}
                <Login
                    initialMobile={prefillLicenseMobile}
                    onLoginSuccess={handleLoginSuccess}
                    onSwitchToSetPassword={handleSwitchToSetPassword}
                    onSwitchToLicense={(mobile?: string, dbName?: string) => {
                        if (mobile) setPrefillLicenseMobile(mobile);
                        if (dbName) setPrefillLicenseDb(dbName);
                        setLicenseValid(false);
                    }}
                />
            </>
        );
    }

    // Stage 4: Authenticated → show the actual app
    return (
        <>
            <LicenseMonitor
                onLicenseExpired={(status: EvaluatedLicenseStatus) => {
                    console.warn('[AuthWrapper] License expired signal received from monitor');
                    clearAuth();
                    if (typeof window !== 'undefined') {
                        localStorage.setItem('payplus_license_valid', 'false');
                    }
                    setExpiredAlertStatus(status || {
                        status: 'expired',
                        daysRemaining: 0,
                        expiresAt: null,
                        shouldWarn: true,
                        alertLevel: 'expired',
                    });
                    setLicenseValid(true);
                    setIsLoggedIn(false);
                }}
                onLicenseInvalid={() => {
                    console.warn('[AuthWrapper] License invalid (missing) signal received from monitor');
                    clearAuth();
                    if (typeof window !== 'undefined') {
                        localStorage.setItem('payplus_license_valid', 'false');
                    }
                    setExpiredAlertStatus(null);
                    setLicenseValid(false);
                    setIsLoggedIn(false);
                }}
            />
            {children}
        </>
    );
};

export default AuthWrapper;
