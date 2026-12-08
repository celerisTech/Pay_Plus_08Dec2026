'use client';

import { useState } from 'react';
import { fetchJSONWithRetry } from '../../utils/api-utils';
import { Database } from 'lucide-react';
import { useModal } from '@/components/ModalProvider';
import { validateEmail, validatePhone, formatPhoneNumber } from '@/lib/validations';

/**
 * License Activation Component
 * UI for entering and validating license keys (both New Company Setup and Existing Company Renewal)
 * @param {{ onActivationSuccess?: (data?: any) => void, onCancel?: (mobile?: string) => void, defaultMode?: 'new' | 'renew', initialMobile?: string, targetDbName?: string }} props
 */
export default function LicenseActivation({ onActivationSuccess, onCancel, defaultMode = 'new', initialMobile = '', targetDbName = '' }) {
    const { showAlert, showConfirm } = useModal();
    const [mode, setMode] = useState(defaultMode);
    const [licenseKey, setLicenseKey] = useState('');
    const [companyName, setCompanyName] = useState('');
    const [username, setUsername] = useState('');
    const [mobile, setMobile] = useState(initialMobile || '');
    const [email, setEmail] = useState('');
    const [fieldErrors, setFieldErrors] = useState({ mobile: '', email: '' });
    const [isValidating, setIsValidating] = useState(false);
    const [error, setError] = useState('');
    const [success, setSuccess] = useState('');
    const [isVerified, setIsVerified] = useState(false);

    const verifyLicenseWithFallback = async (inputValue) => {
        if (window?.electron?.verifyLicense) {
            try {
                return await window.electron.verifyLicense(inputValue);
            } catch {
                // Fallback for builds where only validateLicense IPC exists
            }
        }

        if (window?.electron?.validateLicense) {
            return window.electron.validateLicense(inputValue);
        }

        const res = await fetch('/api/license/validate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ licenseKey: inputValue, markUsed: false }),
        });
        const data = await res.json();
        return {
            success: Boolean(data?.valid),
            expiresAt: data?.expiresAt,
            error: data?.message,
        };
    };

    const activateLicenseWithFallback = async (inputValue) => {
        if (window?.electron?.activateLicense) {
            try {
                return await window.electron.activateLicense(inputValue);
            } catch {
                // Fallback for builds where activation is done by validateLicense
            }
        }

        if (window?.electron?.validateLicense) {
            return window.electron.validateLicense(inputValue);
        }

        throw new Error('License activation API not available');
    };

    const handleVerifyLike = async () => {
        if (!licenseKey.trim()) {
            setError('Please enter your license key or SHA-256 hash');
            return;
        }

        setIsValidating(true);
        setError('');
        setSuccess('');

        try {
            const result = await verifyLicenseWithFallback(licenseKey.trim());

            if (result.success) {
                setIsVerified(true);
                // Format date for display
                const date = new Date(result.expiresAt).toLocaleDateString();
                setSuccess(`License verified successfully. Valid until ${date}.`);
            } else {
                setError(result.error || 'License validation failed');
                setIsVerified(false);
            }
        } catch (err) {
            const message = err?.message || 'Failed to verify license. Please check your connection.';
            setError(message);
        } finally {
            setIsValidating(false);
        }
    };

    const [stepMessage, setStepMessage] = useState('');

    const getMobileError = (value) => {
        const trimmed = value.trim();
        if (!trimmed) return 'Please enter a mobile number';
        const result = validatePhone(trimmed);
        return result.isValid ? '' : 'Mobile number must be numeric and exactly 10 digits';
    };

    const getEmailError = (value) => {
        const trimmed = value.trim();
        if (!trimmed) return 'Please enter an email address';
        const result = validateEmail(trimmed);
        return result.isValid ? '' : result.message;
    };

    const handleRenewExisting = async () => {
        if (!licenseKey.trim()) {
            setError('Please enter your renewal license key or SHA-256 hash');
            return;
        }
        const mobileError = getMobileError(mobile);
        if (mobileError) {
            setFieldErrors((prev) => ({ ...prev, mobile: mobileError }));
            setError(mobileError);
            return;
        }

        setFieldErrors({ mobile: '', email: '' });
        setIsValidating(true);
        setError('');
        setSuccess('');
        setStepMessage('Renewing company license...');

        try {
            const res = await fetch('/api/license/renew', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    licenseKey: licenseKey.trim(),
                    mobile: mobile.trim(),
                    ...(targetDbName ? { dbName: targetDbName } : {}),
                }),
            });
            const data = await res.json();
            if (!res.ok || !data?.success) {
                setError(data?.message || 'Failed to renew license.');
                setStepMessage('');
                return;
            }

            if (typeof window !== 'undefined') {
                localStorage.setItem('payplus_license_valid', 'true');
            }
            setStepMessage('');
            setSuccess(data.message || 'License renewed successfully! You can now sign in.');
            setTimeout(() => {
                if (onActivationSuccess) {
                    onActivationSuccess({ renewed: true, mobile: mobile.trim(), ...data.data });
                } else if (onCancel) {
                    onCancel(mobile.trim());
                }
            }, 1500);
        } catch (err) {
            setError(err?.message || 'Failed to renew license. Please check your connection.');
            setStepMessage('');
        } finally {
            setIsValidating(false);
        }
    };

    const handleActivate = async () => {
        if (mode === 'renew') {
            await handleRenewExisting();
            return;
        }
        // Validate all required fields
        if (!licenseKey.trim()) {
            setError('Please enter your license key or SHA-256 hash');
            return;
        }
        if (!companyName.trim()) {
            setError('Please enter a company name');
            return;
        }
        if (!username.trim()) {
            setError('Please enter a username');
            return;
        }

        const mobileError = getMobileError(mobile);
        const emailError = getEmailError(email);

        if (mobileError || emailError) {
            setFieldErrors({ mobile: mobileError, email: emailError });
            setError(mobileError || emailError);
            return;
        }

        setFieldErrors({ mobile: '', email: '' });
        setIsValidating(true);
        setError('');
        setSuccess('');
        setStepMessage('Verifying license key...');

        try {
            // Step 1: Validate license with server
            const activationResult = await activateLicenseWithFallback(licenseKey.trim());

            if (!activationResult || !activationResult.success) {
                setError(activationResult?.error || 'Failed to complete license activation');
                setStepMessage('');
                return;
            }

            const rawType = activationResult.licenseType || activationResult.storage || activationResult.edition || 'ONLINE';
            const licenseType = String(rawType).toUpperCase().includes('OFFLINE') ? 'OFFLINE' : 'ONLINE';
            const targetCompanyName = companyName.trim() || activationResult.companyName || username.trim() || 'Default Business';

            // Step 2: Automatic Database Provisioning Engine
            setStepMessage(`Provisioning ${licenseType} database environment for '${targetCompanyName}'...`);

            let provisionResult;
            if (window?.electron?.provisionOfflineDb) {
                provisionResult = await window.electron.provisionOfflineDb({
                    licenseKey: licenseKey.trim(),
                    companyName: targetCompanyName,
                    licenseType: licenseType,
                    expiresAt: activationResult.expiresAt,
                    ownerName: username.trim(),
                    email: email.trim(),
                    mobile: mobile.trim()
                });
            } else {
                const res = await fetch('/api/license/provision-db', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        licenseKey: licenseKey.trim(),
                        companyName: targetCompanyName,
                        licenseType: licenseType,
                        expiresAt: activationResult.expiresAt,
                        ownerName: username.trim(),
                        email: email.trim(),
                        mobile: mobile.trim()
                    })
                });
                provisionResult = await res.json();
            }

            if (!provisionResult || !provisionResult.success) {
                setError(provisionResult?.error || 'Automatic database provisioning failed. Check MySQL service status.');
                setStepMessage('');
                return;
            }

            // Step 3: Create Owner Account
            setStepMessage('Creating Owner Account & Master Registry...');
            const userRes = await fetchJSONWithRetry('/api/users/create-owner', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    username: username.trim(),
                    fullName: username.trim(),
                    mobile: mobile.trim(),
                    email: email.trim(),
                    companyName: targetCompanyName,
                    dbName: provisionResult?.data?.dbName,
                    licenseKey: licenseKey.trim(),
                    expiresAt: activationResult.expiresAt,
                    role: 'Owner'
                })
            });

            const userData = userRes?.data || userRes;

            if (userData && userData.success) {
                const provisionedDbName = provisionResult?.data?.dbName;
                try {
                    localStorage.setItem('setup_username', username.trim());
                    localStorage.setItem('setup_mobile', mobile.trim());
                    if (provisionedDbName) {
                        localStorage.setItem('setup_db_name', provisionedDbName);
                    }
                } catch {}
                setStepMessage('');
                setSuccess(`License activated and Database '${provisionedDbName || targetCompanyName}' initialized! Account ready for ${username}. You can now set your password.`);

                // Notify parent component
                setTimeout(() => {
                    if (onActivationSuccess) {
                        onActivationSuccess({ ...activationResult, user: userData.user, dbName: provisionedDbName });
                    }
                }, 2500);
            } else {
                setError(userData?.error || userRes?.error || 'Failed to create user account');
                setStepMessage('');
            }
        } catch (err) {
            setError(err?.message || 'Failed to complete activation. Please check your connection.');
            setStepMessage('');
            console.error('License activation error:', err);
        } finally {
            setIsValidating(false);
        }
    };

    const handleKeyPress = (e) => {
        if (e.key === 'Enter' && !isValidating) {
            handleActivate();
        }
    };

    const handleRestoreBackup = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;

        if (!file.name.endsWith('.zip')) {
            setError('Please select a valid ZIP backup file.');
            return;
        }

        const confirmRestore = await showConfirm(
            'Are you sure you want to restore from this backup? This will overwrite existing data.'
        );

        if (!confirmRestore) {
            e.target.value = '';
            return;
        }

        setIsValidating(true);
        setError('');
        setSuccess('');

        const uploadData = new FormData();
        uploadData.append('file', file);

        try {
            const response = await fetch('/api/backup/import', {
                method: 'POST',
                body: uploadData,
            });

            const result = await response.json();

            if (result.success) {
                await showAlert('Backup restored successfully! Reloading...', 'success');
                window.location.reload();
            } else {
                setError(result.error || 'Failed to import backup');
                setIsValidating(false);
            }
        } catch (err) {
            console.error('Import backup error:', err);
            setError('Upload failed. Please try again.');
            setIsValidating(false);
        } finally {
            e.target.value = '';
        }
    };

    return (
        <div className="min-h-screen flex items-center justify-center p-6 select-none relative overflow-hidden"
            style={{
                background: `radial-gradient(circle at 10% 20%, rgba(37, 99, 235, 0.03) 0%, transparent 40%), 
                             radial-gradient(circle at 90% 80%, rgba(37, 99, 235, 0.03) 0%, transparent 40%),
                             #f8fafc`
            }}
        >
            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full h-full opacity-30 pointer-events-none"
                style={{ background: 'radial-gradient(circle at center, rgba(37, 99, 235, 0.05) 0%, transparent 70%)' }}></div>

            <div className="w-full max-w-[650px] bg-white/95 backdrop-blur-md rounded-2xl shadow-[0_20px_60px_-15px_rgba(0,0,0,0.5)] border border-white/20 p-8 relative z-10">
                <div className="text-center mb-6">
                    <div className="inline-flex items-center justify-center w-20 h-14 mb-4 transition-transform hover:scale-105 duration-300 drop-shadow-sm">
                        <img src="/logo.png" alt="PAY+" className="h-10 w-auto object-contain" />
                    </div>
                    <h1 className="text-xl font-bold text-gray-900 tracking-tight uppercase mb-0.5">
                        {mode === 'renew' ? 'Renew Company License' : 'Activate License'}
                    </h1>
                    <p className="text-[10px] font-bold text-gray-400 uppercase tracking-[0.2em] opacity-80">
                        {mode === 'renew'
                            ? 'Enter your new license key & registered mobile to renew'
                            : 'Enter your license key to activate Celeris Pay+'}
                    </p>
                    <div className="inline-flex mt-4 p-1 rounded-xl bg-gray-100 border border-gray-200 gap-1">
                        <button
                            type="button"
                            onClick={() => {
                                setMode('new');
                                setError('');
                                setSuccess('');
                            }}
                            disabled={isValidating}
                            className={`px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-wider transition-all cursor-pointer ${
                                mode === 'new' ? 'bg-white text-blue-700 shadow-xs' : 'text-gray-500 hover:text-gray-800'
                            }`}
                        >
                            New Setup
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                setMode('renew');
                                setError('');
                                setSuccess('');
                            }}
                            disabled={isValidating}
                            className={`px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-wider transition-all cursor-pointer ${
                                mode === 'renew' ? 'bg-white text-blue-700 shadow-xs' : 'text-gray-500 hover:text-gray-800'
                            }`}
                        >
                            Renew Existing Company
                        </button>
                    </div>
                </div>

                {error && (
                    <div className="p-2.5 rounded-lg flex items-center gap-3 bg-red-50 border border-red-100 animate-shake mb-4">
                        <span className="text-[10px] font-bold text-red-600 uppercase tracking-tight flex-1">
                            {error}
                        </span>
                    </div>
                )}

                {success && (
                    <div className="p-2.5 rounded-lg flex items-center gap-3 bg-green-50 border border-green-100 mb-4">
                        <span className="text-[10px] font-bold text-green-600 uppercase tracking-tight flex-1">
                            {success}
                        </span>
                    </div>
                )}

                {stepMessage && (
                    <div className="p-2.5 rounded-lg flex items-center gap-3 bg-blue-50 border border-blue-100 mb-4 animate-pulse">
                        <div className="w-3.5 h-3.5 border-2 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
                        <span className="text-[10px] font-bold text-blue-700 uppercase tracking-tight flex-1">
                            {stepMessage}
                        </span>
                    </div>
                )}

                <div className="space-y-5">
                    <div className="space-y-1.5">
                        <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider ml-1" htmlFor="license-key">License Key / Hash</label>
                        <div className="flex gap-2">
                            <input
                                id="license-key"
                                type="text"
                                value={licenseKey}
                                onChange={(e) => {
                                    setLicenseKey(e.target.value);
                                    if (isVerified) setIsVerified(false);
                                }}
                                onKeyPress={handleKeyPress}
                                placeholder="####-####-####-####"
                                disabled={isValidating || isVerified}
                                autoFocus
                                className="w-full h-[40px] px-3 text-[13px] font-medium bg-gray-50/50 rounded-xl border border-gray-100 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all placeholder:text-gray-300 disabled:opacity-70"
                            />
                            <button
                                type="button"
                                onClick={handleVerifyLike}
                                disabled={isValidating || !licenseKey.trim() || isVerified}
                                className={`h-[40px] px-4 rounded-xl font-bold text-[11px] uppercase tracking-widest text-white transition-all whitespace-nowrap disabled:opacity-50 ${isVerified ? 'bg-green-500 hover:bg-green-600' : 'bg-blue-500 hover:bg-blue-600'}`}
                            >
                                {isVerified ? 'Verified ✓' : 'Verify'}
                            </button>
                        </div>
                    </div>

                    {mode === 'new' ? (
                    <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                            <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider ml-1" htmlFor="companyName">Company Name</label>
                            <input
                                id="companyName"
                                type="text"
                                value={companyName}
                                onChange={(e) => setCompanyName(e.target.value)}
                                onKeyPress={handleKeyPress}
                                placeholder="Enter Company Name"
                                disabled={isValidating || !isVerified}
                                className="w-full h-[40px] px-3 text-[13px] font-medium bg-gray-50/50 rounded-xl border border-gray-100 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all placeholder:text-gray-300 disabled:opacity-50"
                            />
                        </div>

                        <div className="space-y-1.5">
                            <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider ml-1" htmlFor="username">Username</label>
                            <input
                                id="username"
                                type="text"
                                value={username}
                                onChange={(e) => setUsername(e.target.value)}
                                onKeyPress={handleKeyPress}
                                placeholder="Enter Username"
                                disabled={isValidating || !isVerified}
                                className="w-full h-[40px] px-3 text-[13px] font-medium bg-gray-50/50 rounded-xl border border-gray-100 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all placeholder:text-gray-300 disabled:opacity-50"
                            />
                        </div>

                        <div className="space-y-1.5">
                            <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider ml-1" htmlFor="mobile">Mobile Number</label>
                            <input
                                id="mobile"
                                type="tel"
                                inputMode="numeric"
                                maxLength={10}
                                value={mobile}
                                onChange={(e) => {
                                    const formatted = formatPhoneNumber(e.target.value);
                                    setMobile(formatted);
                                    if (fieldErrors.mobile) {
                                        setFieldErrors((prev) => ({ ...prev, mobile: '' }));
                                    }
                                    if (error) setError('');
                                }}
                                onBlur={() => {
                                    if (mobile.trim()) {
                                        setFieldErrors((prev) => ({ ...prev, mobile: getMobileError(mobile) }));
                                    }
                                }}
                                onKeyPress={handleKeyPress}
                                placeholder="10-digit Mobile"
                                aria-invalid={Boolean(fieldErrors.mobile)}
                                disabled={isValidating || !isVerified}
                                className={`w-full h-[40px] px-3 text-[13px] font-medium rounded-xl border focus:bg-white focus:outline-none focus:ring-2 transition-all placeholder:text-gray-300 disabled:opacity-50 ${
                                    fieldErrors.mobile
                                        ? 'bg-red-50/30 border-red-400 focus:ring-red-500/20 focus:border-red-500'
                                        : 'bg-gray-50/50 border-gray-100 focus:ring-blue-500/20 focus:border-blue-500'
                                }`}
                            />
                            {fieldErrors.mobile && (
                                <p className="text-[10px] font-semibold text-red-600 ml-1">{fieldErrors.mobile}</p>
                            )}
                        </div>

                        <div className="space-y-1.5">
                            <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider ml-1" htmlFor="email">Email Address</label>
                            <input
                                id="email"
                                type="email"
                                value={email}
                                onChange={(e) => {
                                    setEmail(e.target.value);
                                    if (fieldErrors.email) {
                                        setFieldErrors((prev) => ({ ...prev, email: '' }));
                                    }
                                    if (error) setError('');
                                }}
                                onBlur={() => {
                                    const trimmed = email.trim();
                                    if (trimmed !== email) {
                                        setEmail(trimmed);
                                    }
                                    if (trimmed) {
                                        setFieldErrors((prev) => ({ ...prev, email: getEmailError(trimmed) }));
                                    }
                                }}
                                onKeyPress={handleKeyPress}
                                placeholder="Email"
                                aria-invalid={Boolean(fieldErrors.email)}
                                disabled={isValidating || !isVerified}
                                className={`w-full h-[40px] px-3 text-[13px] font-medium rounded-xl border focus:bg-white focus:outline-none focus:ring-2 transition-all placeholder:text-gray-300 disabled:opacity-50 ${
                                    fieldErrors.email
                                        ? 'bg-red-50/30 border-red-400 focus:ring-red-500/20 focus:border-red-500'
                                        : 'bg-gray-50/50 border-gray-100 focus:ring-blue-500/20 focus:border-blue-500'
                                }`}
                            />
                            {fieldErrors.email && (
                                <p className="text-[10px] font-semibold text-red-600 ml-1">{fieldErrors.email}</p>
                            )}
                        </div>
                    </div>
                    ) : (
                    <div className="space-y-1.5">
                        <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider ml-1" htmlFor="renew-mobile">Registered Mobile Number</label>
                        <input
                            id="renew-mobile"
                            type="tel"
                            inputMode="numeric"
                            maxLength={10}
                            value={mobile}
                            onChange={(e) => {
                                const formatted = formatPhoneNumber(e.target.value);
                                setMobile(formatted);
                                if (fieldErrors.mobile) {
                                    setFieldErrors((prev) => ({ ...prev, mobile: '' }));
                                }
                                if (error) setError('');
                            }}
                            onBlur={() => {
                                if (mobile.trim()) {
                                    setFieldErrors((prev) => ({ ...prev, mobile: getMobileError(mobile) }));
                                }
                            }}
                            onKeyPress={handleKeyPress}
                            placeholder="10-digit Registered Mobile"
                            aria-invalid={Boolean(fieldErrors.mobile)}
                            disabled={isValidating || !isVerified}
                            className={`w-full h-[40px] px-3 text-[13px] font-medium rounded-xl border focus:bg-white focus:outline-none focus:ring-2 transition-all placeholder:text-gray-300 disabled:opacity-50 ${
                                fieldErrors.mobile
                                    ? 'bg-red-50/30 border-red-400 focus:ring-red-500/20 focus:border-red-500'
                                    : 'bg-gray-50/50 border-gray-100 focus:ring-blue-500/20 focus:border-blue-500'
                            }`}
                        />
                        {fieldErrors.mobile && (
                            <p className="text-[10px] font-semibold text-red-600 ml-1">{fieldErrors.mobile}</p>
                        )}
                    </div>
                    )}

                    <button
                        onClick={handleActivate}
                        disabled={
                            mode === 'renew'
                                ? isValidating || !isVerified || !mobile.trim()
                                : isValidating || !isVerified || !companyName.trim() || !username.trim() || !mobile.trim() || !email.trim()
                        }
                        className="w-full h-[44px] mt-2 rounded-xl font-bold text-[11px] uppercase tracking-widest text-white shadow-lg transition-all hover:translate-y-[-1px] active:translate-y-[0] active:scale-[0.98] disabled:opacity-50 disabled:scale-100 disabled:translate-y-[0] relative overflow-hidden"
                        style={{ background: 'linear-gradient(135deg, #2563eb, #1e40af)' }}
                    >
                        {isValidating
                            ? 'Processing...'
                            : mode === 'renew'
                            ? 'Renew License'
                            : 'Activate License'}
                    </button>

                    <div className="mt-8 pt-6 border-t border-gray-100 text-center space-y-4">
                        {onCancel && (
                            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest leading-relaxed">
                                Already have an account? <br />
                                <button
                                    onClick={(e) => { e.preventDefault(); onCancel(mobile.trim()); }}
                                    className="mt-1 text-blue-600 hover:text-blue-700 transition-colors font-bold underline decoration-2 underline-offset-4 decoration-blue-500/10 hover:decoration-blue-500/30"
                                >
                                    Login here
                                </button>
                            </p>
                        )}
                        <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">
                            Need a license? Contact <a href="mailto:info@celerissolutions.in" className="text-blue-600 hover:text-blue-700">info@celerissolutions.in</a>
                        </p>

                        <div style={{ height: '1px', background: '#f1f5f9', width: '60%', margin: '16px auto' }}></div>

                        <label className="cursor-pointer group block">
                            <input type="file" accept=".zip" onChange={handleRestoreBackup} className="hidden" disabled={isValidating} />
                            <div className="text-[10px] font-bold text-slate-400 group-hover:text-amber-600 transition-colors uppercase tracking-widest flex items-center justify-center gap-2">
                                <Database className="w-3 h-3" />
                                Select source file to Restore state
                            </div>
                        </label>
                    </div>
                </div>
            </div>

            <style jsx>{`
                @keyframes shake {
                    0%, 100% { transform: translateX(0); }
                    25% { transform: translateX(-4px); }
                    75% { transform: translateX(4px); }
                }
                .animate-shake {
                    animation: shake 0.4s ease-in-out 0s 2;
                }
            `}</style>
        </div>
    );
}
