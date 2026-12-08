'use client';

import LicenseActivation from '@/components/license/LicenseActivation';
import { useRouter } from 'next/navigation';
import { useState, useEffect } from 'react';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from "@/app/utils/authHelper";


/**
 * License Activation Page
 * Dedicated page for entering and validating license keys
 */
export default function LicensePage() {
    const router = useRouter();
    const { hasPermission } = usePermissions();
    const [needsLicense, setNeedsLicense] = useState<boolean | null>(null);

    useEffect(() => {
        // Check if license is already valid — if so, redirect to home
        const checkLicense = async () => {
            try {
                // Try Electron IPC first (reads from MySQL via API internally)
                if ((window as any).electron?.checkLicenseExpiry) {
                    const status = await (window as any).electron.checkLicenseExpiry();
                    if (status.status === 'valid') {
                        router.replace('/');
                        return;
                    }
                } else {
                    // Fallback: call the API directly (browser-only / non-Electron mode)
                    const res = await authenticatedFetch('/api/license/status');
                    const status = await res.json();
                    if (status.status === 'valid') {
                        router.replace('/');
                        return;
                    }
                }
                setNeedsLicense(true);
            } catch (error) {
                console.error('[LicensePage] Error checking license:', error);
                setNeedsLicense(true);
            }
        };
        checkLicense();
    }, [router]);

    const handleActivationSuccess = () => {
        // Redirect to dashboard after successful activation
        router.push('/');
        // Force a reload to ensure all components recognize the new license
        setTimeout(() => {
            window.location.reload();
        }, 500);
    };

    // Still checking license status
    if (needsLicense === null) {
        return (
            <div style={{
                display: 'flex',
                justifyContent: 'center',
                alignItems: 'center',
                minHeight: 'calc(100vh - 68px)',
                background: '#f0f2f5'
            }}>
                <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-blue-600"></div>
            </div>
        );
    }

    if (!hasPermission('LICENSE', 'edit') && !hasPermission('COMPANY', 'edit')) {
        return (
            <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
                <div className="bg-white p-8 rounded-2xl shadow-xl max-w-md w-full text-center">
                    <div className="w-16 h-16 bg-red-100 text-red-500 rounded-full flex items-center justify-center mx-auto mb-4">
                        <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>
                    </div>
                    <h2 className="text-2xl font-bold text-gray-800 mb-2">Access Denied</h2>
                    <p className="text-gray-600 mb-6">You do not have permission to modify the application license.</p>
                    <button onClick={() => router.push('/')} className="bg-blue-600 text-white px-6 py-2 rounded-lg font-medium hover:bg-blue-700 transition-colors">
                        Return Home
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div style={{
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            minHeight: 'calc(100vh - 68px)', // Subtracting title bar and status bar height approx
            background: '#f0f2f5'
        }}>
            <LicenseActivation
                onActivationSuccess={handleActivationSuccess}
                onCancel={undefined}
            />
        </div>
    );
}
