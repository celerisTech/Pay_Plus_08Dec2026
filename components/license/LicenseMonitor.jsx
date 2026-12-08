'use client';

import { useEffect, useRef, useState } from 'react';
import { Phone, Mail, X, ShieldCheck } from 'lucide-react';
import { authenticatedFetch, isAuthenticated } from '@/app/utils/authHelper';
import './LicenseMonitor.css';

const SUPPORT_PHONE = '9940356707';
const SUPPORT_EMAIL = 'info@celerissolutions.in';

/**
 * License Monitor Component
 * Monitors license expiry, displays warning/expired alerts (Image 1),
 * and opens a custom Support Renewal modal (Image 2) instead of native alert().
 * @param {{ onLicenseExpired?: (status: any) => void, onLicenseInvalid?: (status: any) => void, forcedStatus?: any }} props
 */
export default function LicenseMonitor({ onLicenseExpired, onLicenseInvalid, forcedStatus = null }) {
    const [licenseStatus, setLicenseStatus] = useState(null);
    const [showAlert, setShowAlert] = useState(false);
    const [dismissed, setDismissed] = useState(false);
    const [showSupportModal, setShowSupportModal] = useState(false);

    const activeStatus = forcedStatus || licenseStatus;
    const isVisibleAlert = Boolean(activeStatus && (forcedStatus?.status === 'expired' || showAlert));

    const onLicenseExpiredRef = useRef(onLicenseExpired);
    const onLicenseInvalidRef = useRef(onLicenseInvalid);
    const dismissedRef = useRef(dismissed);

    useEffect(() => {
        onLicenseExpiredRef.current = onLicenseExpired;
        onLicenseInvalidRef.current = onLicenseInvalid;
        dismissedRef.current = dismissed;
    }, [onLicenseExpired, onLicenseInvalid, dismissed]);

    useEffect(() => {
        if (forcedStatus) {
            return;
        }

        let cancelled = false;
        const runCheck = async () => {
            try {
                let status;
                if (isAuthenticated()) {
                    // Use authenticatedFetch so x-database-name checks the logged-in company's own DB
                    const res = await authenticatedFetch('/api/license/status', { cache: 'no-store' });
                    status = await res.json();
                } else if (window.electron?.checkLicenseExpiry) {
                    status = await window.electron.checkLicenseExpiry();
                } else {
                    const res = await fetch('/api/license/status', { cache: 'no-store' });
                    status = await res.json();
                }
                if (cancelled) return;
                setLicenseStatus(status);

                if (status.status === 'no_license') {
                    if (onLicenseInvalidRef.current) {
                        onLicenseInvalidRef.current(status);
                    }
                } else if (status.status === 'expired') {
                    setShowAlert(true);
                    if (onLicenseExpiredRef.current) {
                        onLicenseExpiredRef.current(status);
                    }
                } else if (status.shouldWarn && !dismissedRef.current) {
                    setShowAlert(true);
                }
            } catch (error) {
                console.error('Failed to check license:', error);
            }
        };

        void runCheck();

        const intervalId = setInterval(() => {
            void runCheck();
        }, 24 * 60 * 60 * 1000);

        return () => {
            cancelled = true;
            clearInterval(intervalId);
        };
    }, [forcedStatus]);

    useEffect(() => {
        if (!showSupportModal) return;
        const onKeyDown = (e) => {
            if (e.key === 'Escape') {
                setShowSupportModal(false);
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [showSupportModal]);

    const handleDismiss = () => {
        setDismissed(true);
        setShowAlert(false);
    };

    const handleRenew = () => {
        setShowSupportModal(true);
    };

    if (!isVisibleAlert || !activeStatus) {
        return null;
    }

    const getAlertConfig = () => {
        const { alertLevel, daysRemaining } = activeStatus;

        switch (alertLevel) {
            case 'expired':
                return {
                    icon: '🚫',
                    title: 'License Expired',
                    message: 'Your license has expired. Please renew to continue using Celeris Pay+.',
                    className: 'license-alert-expired',
                    canDismiss: false
                };
            case 'critical':
                return {
                    icon: '⚠️',
                    title: 'License Expiring Soon',
                    message: `Your license will expire in ${daysRemaining} day${daysRemaining !== 1 ? 's' : ''}. Please renew soon.`,
                    className: 'license-alert-critical',
                    canDismiss: true
                };
            case 'warning':
                return {
                    icon: '⏰',
                    title: 'License Expiry Notice',
                    message: `Your license will expire in ${daysRemaining} days. Consider renewing.`,
                    className: 'license-alert-warning',
                    canDismiss: true
                };
            case 'info':
                return {
                    icon: 'ℹ️',
                    title: 'License Expiry Reminder',
                    message: `Your license will expire in ${daysRemaining} days.`,
                    className: 'license-alert-info',
                    canDismiss: true
                };
            default:
                return null;
        }
    };

    const alertConfig = getAlertConfig();

    if (!alertConfig) {
        return null;
    }

    return (
        <>
            <div className={`license-monitor-alert ${alertConfig.className}`}>
                <div className="license-alert-content">
                    <div className="license-alert-icon">{alertConfig.icon}</div>
                    <div className="license-alert-text">
                        <h3>{alertConfig.title}</h3>
                        <p>{alertConfig.message}</p>
                        {activeStatus.expiresAt && (
                            <p className="license-expiry-date">
                                Expires: {new Date(activeStatus.expiresAt).toLocaleDateString('en-IN', {
                                    year: 'numeric',
                                    month: 'long',
                                    day: 'numeric'
                                })}
                            </p>
                        )}
                    </div>
                </div>
                <div className="license-alert-actions">
                    <button type="button" onClick={handleRenew} className="btn-renew">
                        Renew License
                    </button>
                    {alertConfig.canDismiss && (
                        <button type="button" onClick={handleDismiss} className="btn-dismiss">
                            Dismiss
                        </button>
                    )}
                </div>
            </div>

            {showSupportModal && (
                <div
                    className="license-support-backdrop"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="license-support-title"
                    onClick={() => setShowSupportModal(false)}
                >
                    <div
                        className="license-support-modal"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="license-support-header">
                            <div className="license-support-title-wrap">
                                <div className="license-support-badge">
                                    <ShieldCheck className="w-5 h-5 text-red-600" />
                                </div>
                                <div>
                                    <h4 id="license-support-title">Renew License</h4>
                                    <p>Celeris Pay+ Support</p>
                                </div>
                            </div>
                            <button
                                type="button"
                                className="license-support-close"
                                aria-label="Close support dialog"
                                onClick={() => setShowSupportModal(false)}
                            >
                                <X className="w-4 h-4" />
                            </button>
                        </div>

                        <div className="license-support-body">
                            <p className="license-support-lead">
                                Please contact support to renew your license:
                            </p>

                            <div className="license-support-cards">
                                <div className="license-support-row">
                                    <div className="license-support-row-left">
                                        <div className="license-support-icon-box phone">
                                            <Phone className="w-4 h-4" />
                                        </div>
                                        <div>
                                            <span className="license-support-label">Phone / WhatsApp</span>
                                            <a href={`tel:${SUPPORT_PHONE}`} className="license-support-value">
                                                {SUPPORT_PHONE}
                                            </a>
                                        </div>
                                    </div>
                                </div>

                                <div className="license-support-row">
                                    <div className="license-support-row-left">
                                        <div className="license-support-icon-box mail">
                                            <Mail className="w-4 h-4" />
                                        </div>
                                        <div>
                                            <span className="license-support-label">Email Support</span>
                                            <a href={`mailto:${SUPPORT_EMAIL}`} className="license-support-value">
                                                {SUPPORT_EMAIL}
                                            </a>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <div className="license-support-footer">
                            <button
                                type="button"
                                autoFocus
                                className="license-support-ok"
                                onClick={() => setShowSupportModal(false)}
                            >
                                OK
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}
