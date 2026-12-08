"use client";

import React, { useState, FormEvent, useEffect, ChangeEvent } from 'react';
import { Eye, EyeOff, Lock, User, Phone, Database, X, Send, Building2, ChevronRight } from 'lucide-react';
import { setAuth } from '@/app/utils/authHelper';
import { colors } from '@/lib/colors';
import { useModal } from '@/components/ModalProvider';

interface LoginProps {
  onLoginSuccess?: (user: any) => void;
  onSwitchToSetPassword?: () => void;
  onSwitchToLicense?: (mobile?: string, dbName?: string) => void;
  initialMobile?: string;
}

const Login: React.FC<LoginProps> = ({
  onLoginSuccess,
  onSwitchToSetPassword,
  onSwitchToLicense,
  initialMobile = '',
}) => {
  const { showAlert, showConfirm } = useModal();
  const mobileInputRef = React.useRef<HTMLInputElement>(null);
  const passwordInputRef = React.useRef<HTMLInputElement>(null);
  const [username, setUsername] = useState<string>(initialMobile || '');
  const [password, setPassword] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [mobileError, setMobileError] = useState<string>('');
  const [passwordError, setPasswordError] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [successMessage, setSuccessMessage] = useState<string>('');

  // Multi-Company Selection Modal State
  const [showCompanyModal, setShowCompanyModal] = useState<boolean>(false);
  const [companiesList, setCompaniesList] = useState<any[]>([]);
  const [selectedCompany, setSelectedCompany] = useState<any | null>(null);

  // Reset Password Modal State (matching mobile approval workflow design)
  const [showResetModal, setShowResetModal] = useState<boolean>(false);
  const [resetIdentifier, setResetIdentifier] = useState<string>('');
  const [resetNewPassword, setResetNewPassword] = useState<string>('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState<string>('');
  const [showResetNewPassword, setShowResetNewPassword] = useState<boolean>(false);
  const [showResetConfirmPassword, setShowResetConfirmPassword] = useState<boolean>(false);
  const [resetLoading, setResetLoading] = useState<boolean>(false);
  const [resetError, setResetError] = useState<string>('');
  const [resetRequiresApproval, setResetRequiresApproval] = useState<boolean>(false);

  useEffect(() => {
    // Reset view title to login when mounting
    window.dispatchEvent(new CustomEvent('auth-view-change', { detail: 'login' }));
  }, []);

  // Keyboard navigation for Company Selection Modal (Enter selects company, Escape closes)
  useEffect(() => {
    if (!showCompanyModal || companiesList.length === 0) return;
    const handleModalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const target = selectedCompany || companiesList[0];
        if (target) {
          handleSelectCompanyAndLogin(target);
        }
      } else if (e.key === 'Escape') {
        setShowCompanyModal(false);
      }
    };
    window.addEventListener('keydown', handleModalKeyDown);
    return () => window.removeEventListener('keydown', handleModalKeyDown);
  }, [showCompanyModal, companiesList, selectedCompany]);

  const closeResetModal = () => {
    setShowResetModal(false);
    setResetError('');
    setResetNewPassword('');
    setResetConfirmPassword('');
    setShowResetNewPassword(false);
    setShowResetConfirmPassword(false);
    setResetRequiresApproval(false);
  };

  useEffect(() => {
    const trimmed = resetIdentifier.trim();
    if (!showResetModal || !/^\d{10}$/.test(trimmed)) {
      setResetRequiresApproval(false);
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/auth/request-password-update?username=${encodeURIComponent(trimmed)}`,
          { cache: 'no-store', signal: controller.signal }
        );
        const data = await res.json();
        if (!controller.signal.aborted) {
          setResetRequiresApproval(Boolean(data?.success && data?.found && data?.requiresApproval));
        }
      } catch {
        if (!controller.signal.aborted) {
          setResetRequiresApproval(false);
        }
      }
    }, 150);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [showResetModal, resetIdentifier]);

  const handleResetSubmit = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    setResetError('');

    const trimmedResetId = resetIdentifier.trim();
    if (!trimmedResetId) {
      setResetError('Please enter your Mobile number');
      return;
    }

    if (!/^\d{10}$/.test(trimmedResetId)) {
      setResetError('Mobile number must be numeric and exactly 10 digits');
      return;
    }

    if (!resetNewPassword) {
      setResetError('Please enter your new password');
      return;
    }

    if (resetNewPassword.length < 6) {
      setResetError('New password must contain at least 6 digits');
      return;
    }

    if (resetNewPassword !== resetConfirmPassword) {
      setResetError('New password and confirm password do not match');
      return;
    }

    setResetLoading(true);
    try {
      const response = await fetch('/api/auth/request-password-update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: resetIdentifier.trim(),
          newPassword: resetNewPassword,
          isForgotPassword: true,
        }),
      });

      const result = await response.json();
      if (result.success) {
        const isImmediateUpdate = Boolean(result.passwordUpdated) || result.pendingApproval === false;
        const submittedIdentifier = resetIdentifier.trim();
        setShowResetModal(false);
        setResetIdentifier('');
        setResetNewPassword('');
        setResetConfirmPassword('');
        setResetError('');
        setResetRequiresApproval(false);

        if (isImmediateUpdate) {
          setUsername(submittedIdentifier);
          setPassword('');
          setMobileError('');
          setPasswordError('');
          setError('');
          const immediateMsg = result.message || 'Password updated successfully! You can now sign in with your new password.';
          setSuccessMessage(immediateMsg);
          await showAlert(immediateMsg, 'success');
        } else {
          setSuccessMessage('Password reset request submitted for approval! Both Administrator and Manager have received your request.');
          await showAlert(
            result.message || 'Your password reset request has been submitted for approval. Both Administrator and Manager have received your request. Once approved, you can log in with your new password.',
            'success'
          );
        }
      } else {
        setResetError(result.message || 'Failed to submit password reset request');
      }
    } catch (err: any) {
      setResetError(err?.message || 'Connection error. Please try again.');
    } finally {
      setResetLoading(false);
    }
  };

  const handleSelectCompanyAndLogin = async (comp: any) => {
    setSelectedCompany(comp);
    setShowCompanyModal(false);
    setLoading(true);
    setError('');
    setMobileError('');
    setPasswordError('');

    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          mobile: username.trim(),
          username: username.trim(),
          password,
          selectedCompanyId: comp.company_id || comp.id,
          selectedDbName: comp.db_name
        }),
      });

      const result = await response.json();
      console.log('[Login] Company Login API Response:', result);

      if (result.success) {
        setAuth(result.data.token, result.data.user);

        try {
          const compId = Number(comp.company_id || comp.id);
          const compName = comp.company_name || comp.name || '';
          const compCode = comp.company_code || comp.code || '';
          const compDbName = comp.db_name || result.data.user?.selectedDbName || '';
          const compOwnerName = comp.owner_name || comp.ownerName || '';
          localStorage.setItem('selectedBusiness', JSON.stringify({
            id: compId,
            name: compName,
            code: compCode,
            db_name: compDbName,
            owner_name: compOwnerName
          }));
          localStorage.setItem('selectedCompanyId', String(compId));
          localStorage.setItem('businessName', compName);
          if (compOwnerName) localStorage.setItem('companyOwnerName', compOwnerName);
          if (compDbName) localStorage.setItem('selectedDbName', compDbName);
          if (comp.pr_logo_url || comp.logo) {
            localStorage.setItem('company_logo', comp.pr_logo_url || comp.logo);
          }
          if (result.data?.companies && Array.isArray(result.data.companies)) {
            localStorage.setItem('availableCompanies', JSON.stringify(result.data.companies));
          } else if (companiesList.length > 0) {
            localStorage.setItem('availableCompanies', JSON.stringify(companiesList));
          }
        } catch (e) {
          console.warn('Storage notice:', e);
        }

        if (onLoginSuccess) {
          onLoginSuccess(result.data.user);
        }
      } else if (result.setupRequired) {
        localStorage.setItem('setup_user_id', result.data.userId);
        localStorage.setItem('setup_username', result.data.username);
        if (comp?.db_name) localStorage.setItem('setup_db_name', comp.db_name);
        if (onSwitchToSetPassword) {
          onSwitchToSetPassword();
        }
      } else if (result.licenseExpired) {
        window.dispatchEvent(new CustomEvent('payplus-license-expired', {
          detail: {
            expiresAt: result.expiresAt,
            mobile: username.trim(),
            dbName: comp?.db_name || '',
          }
        }));
        setError(result.error || 'Your license has expired. Please renew to continue using Celeris Pay+.');
      } else {
        const errorMsg = result.error || 'Invalid credentials';
        if (result.field === 'mobile') {
          setMobileError(errorMsg);
        } else if (result.field === 'password') {
          setPasswordError(errorMsg);
        } else {
          const lower = errorMsg.toLowerCase();
          if (lower.includes('password') || lower.includes('security key')) {
            setPasswordError(errorMsg);
          } else if (lower.includes('mobile') || lower.includes('phone') || lower.includes('account') || result.noAccount) {
            setMobileError(errorMsg);
          } else {
            setError(errorMsg);
          }
        }
      }
    } catch (err: any) {
      console.error('Company Login error:', err);
      setError(err?.message || 'Connection error. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError('');
    setMobileError('');
    setPasswordError('');
    setSuccessMessage('');

    const trimmedMobile = username.trim();
    if (!trimmedMobile) {
      setMobileError('Please enter your mobile number.');
      mobileInputRef.current?.focus();
      return;
    }
    if (!/^\d{10}$/.test(trimmedMobile)) {
      setMobileError('Mobile number must be numeric and exactly 10 digits.');
      mobileInputRef.current?.focus();
      return;
    }
    if (!password) {
      setPasswordError('Please enter your password.');
      passwordInputRef.current?.focus();
      return;
    }

    setLoading(true);

    try {
      const payload: any = { mobile: trimmedMobile, username: trimmedMobile, password };
      if (selectedCompany) {
        payload.selectedCompanyId = selectedCompany.company_id || selectedCompany.id;
        payload.selectedDbName = selectedCompany.db_name;
      }

      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      const result = await response.json();
      console.log('[Login] API Response:', result);

      if (result.multipleCompanies && Array.isArray(result.companies) && result.companies.length > 0) {
        setCompaniesList(result.companies);
        setShowCompanyModal(true);
        setLoading(false);
        return;
      }

      if (result.success) {
        setAuth(result.data.token, result.data.user);
        if (result.data?.user?.companyLogo || result.data?.user?.pr_logo_url) {
          try {
            localStorage.setItem('company_logo', result.data.user.companyLogo || result.data.user.pr_logo_url);
          } catch { }
        }

        if (onLoginSuccess) {
          onLoginSuccess(result.data.user);
        }
      } else if (result.setupRequired) {
        console.log('[Login] First-time setup required for user. Transitioning to Set Password.');
        // Store the target user ID for set-password to pick up
        localStorage.setItem('setup_user_id', result.data.userId);
        localStorage.setItem('setup_username', result.data.username);
        if (selectedCompany?.db_name) {
          localStorage.setItem('setup_db_name', selectedCompany.db_name);
        }

        if (onSwitchToSetPassword) {
          onSwitchToSetPassword();
        }
      } else if (result.licenseExpired) {
        window.dispatchEvent(new CustomEvent('payplus-license-expired', {
          detail: {
            expiresAt: result.expiresAt,
            mobile: trimmedMobile,
            dbName: selectedCompany?.db_name || '',
          }
        }));
        setError(result.error || 'Your license has expired. Please renew to continue using Celeris Pay+.');
      } else {
        const errorMsg = result.error || 'Invalid credentials';
        if (result.field === 'mobile') {
          setMobileError(errorMsg);
          mobileInputRef.current?.focus();
        } else if (result.field === 'password') {
          setPasswordError(errorMsg);
          passwordInputRef.current?.focus();
        } else {
          const lower = errorMsg.toLowerCase();
          if (lower.includes('password') || lower.includes('security key')) {
            setPasswordError(errorMsg);
            passwordInputRef.current?.focus();
          } else if (lower.includes('mobile') || lower.includes('phone') || lower.includes('account') || result.noAccount) {
            setMobileError(errorMsg);
            mobileInputRef.current?.focus();
          } else {
            setError(errorMsg);
          }
        }
      }
    } catch (err) {
      console.error('Login error:', err);
      setError('Connection error. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleRestoreBackup = async (e: ChangeEvent<HTMLInputElement>) => {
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

    setLoading(true);
    setError('');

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
      }
    } catch (err) {
      console.error('Import backup error:', err);
      setError('Upload failed. Please try again.');
    } finally {
      setLoading(false);
      e.target.value = '';
    }
  };

  return (
    <div
      className="min-h-screen flex flex-col items-center justify-center p-6 select-none relative overflow-hidden bg-slate-100"
      style={{
        backgroundColor: '#f1f5f9',
        backgroundImage: `radial-gradient(circle at 10% 20%, rgba(37, 99, 235, 0.06) 0%, transparent 40%), 
                          radial-gradient(circle at 90% 80%, rgba(37, 99, 235, 0.06) 0%, transparent 40%)`
      }}
    >
      {/* Subtle light glow */}
      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full h-full opacity-30 pointer-events-none"
        style={{ background: 'radial-gradient(circle at center, rgba(37, 99, 235, 0.08) 0%, transparent 70%)' }}></div>

      <div
        className="w-full max-w-[400px] bg-white rounded-2xl shadow-[0_20px_50px_-12px_rgba(15,23,42,0.18)] border-[1.5px] border-slate-400 p-8 relative z-10"
      >
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center px-4 py-2 mb-3 transition-transform hover:scale-105 duration-300 bg-white rounded-2xl border border-slate-300 shadow-sm">
            <img
              src="/logo.png"
              alt="Pay+"
              className="h-11 w-auto max-w-[150px] object-contain"
              onError={(e) => { (e.target as HTMLImageElement).src = '/logo1.png'; }}
            />
          </div>
          <h1 className="text-xl font-bold text-gray-900 tracking-tight uppercase mb-0.5">
            System Access
          </h1>
          <p className="text-[10px] font-bold text-slate-500 uppercase tracking-[0.2em]">
            Payroll Management
          </p>
        </div>

        {successMessage && (
          <div className="mb-4 p-2.5 rounded-lg flex items-center justify-center bg-green-50 border border-green-200">
            <span className="text-[10px] font-bold text-green-700 uppercase tracking-tight">
              {successMessage}
            </span>
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate className="space-y-5">
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold text-slate-700 uppercase tracking-wider ml-1 block">
              Mobile Number
            </label>
            <div className="relative group">
              <div className={`absolute left-3 top-1/2 -translate-y-1/2 z-10 pointer-events-none transition-colors ${mobileError ? 'text-red-600' : 'text-slate-600 group-focus-within:text-blue-600'
                }`}>
                <Phone className="w-4 h-4" strokeWidth={2.2} />
              </div>
              <input
                ref={mobileInputRef}
                type="tel"
                inputMode="numeric"
                autoFocus
                value={username}
                onChange={(e) => {
                  const val = e.target.value.replace(/\D/g, '').slice(0, 10);
                  setUsername(val);
                  setMobileError('');
                  setError('');
                  setSelectedCompany(null);
                  setCompaniesList([]);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    const trimmed = username.trim();
                    if (!trimmed || trimmed.length !== 10) {
                      setMobileError('Mobile number must be numeric and exactly 10 digits.');
                      mobileInputRef.current?.focus();
                      return;
                    }
                    if (!password) {
                      passwordInputRef.current?.focus();
                    } else {
                      handleSubmit(e as any);
                    }
                  }
                }}
                maxLength={10}
                required
                className={`login-field-input w-full h-[42px] pl-10 pr-4 text-[13px] font-medium rounded-xl border-[1.5px] transition-all placeholder:text-slate-500 ${mobileError
                    ? 'login-field-error bg-red-50 text-red-900 border-red-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-red-500/25 focus:border-red-600'
                    : 'bg-slate-50 text-gray-900 border-slate-400 hover:border-slate-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/25 focus:border-blue-600'
                  }`}
                style={{ color: "#0f172a" }}
                placeholder="Enter 10-digit Mobile Number"
              />
            </div>
            {mobileError && (
              <p className="text-[11px] font-semibold text-red-600 mt-1 ml-1 flex items-center gap-1.5 animate-fadeIn">
                <span className="inline-block w-1.5 h-1.5 rounded-full bg-red-600 shrink-0"></span>
                <span>{mobileError}</span>
              </p>
            )}
          </div>

          {selectedCompany && (
            <div className="flex items-center justify-between p-2.5 rounded-xl bg-blue-50 border border-blue-200 text-xs shadow-xs animate-fadeIn">
              <div className="flex items-center gap-2 truncate pr-2">
                <div className="w-6 h-6 rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0">
                  <Building2 className="w-3.5 h-3.5" />
                </div>
                <div className="truncate text-left">
                  <div className="text-[9px] font-bold text-blue-600 uppercase tracking-wider">Active Company</div>
                  <div className="font-bold text-slate-800 text-xs truncate">
                    {selectedCompany.company_name || selectedCompany.name}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowCompanyModal(true)}
                className="text-[11px] font-semibold text-blue-600 hover:text-blue-800 bg-white px-2 py-1 rounded-md border border-blue-200 hover:border-blue-300 shadow-xs shrink-0 transition-all"
              >
                Change
              </button>
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-[11px] font-bold text-slate-700 uppercase tracking-wider ml-1 block">
              Password
            </label>
            <div className="relative group">
              <div className={`absolute left-3 top-1/2 -translate-y-1/2 z-10 pointer-events-none transition-colors ${passwordError ? 'text-red-600' : 'text-slate-600 group-focus-within:text-blue-600'
                }`}>
                <Lock className="w-4 h-4" strokeWidth={2.2} />
              </div>
              <input
                ref={passwordInputRef}
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setPasswordError('');
                  setError('');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleSubmit(e as any);
                  }
                }}
                required
                className={`login-field-input w-full h-[42px] pl-10 pr-12 text-[13px] font-medium rounded-xl border-[1.5px] transition-all placeholder:text-slate-500 ${passwordError
                    ? 'login-field-error bg-red-50 text-red-900 border-red-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-red-500/25 focus:border-red-600'
                    : 'bg-slate-50 text-gray-900 border-slate-400 hover:border-slate-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/25 focus:border-blue-600'
                  }`}
                style={{ color: "#0f172a" }}
                placeholder="Enter Password"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                title={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2 top-1/2 -translate-y-1/2 z-10 w-7 h-7 rounded-lg flex items-center justify-center bg-slate-200/80 hover:bg-blue-100 border border-slate-400/70 hover:border-blue-500 text-slate-700 hover:text-blue-700 transition-all shadow-xs"
              >
                {showPassword ? (
                  <EyeOff className="w-[17px] h-[17px]" strokeWidth={2.2} />
                ) : (
                  <Eye className="w-[17px] h-[17px]" strokeWidth={2.2} />
                )}
              </button>
            </div>
            <div className="flex items-center justify-between pt-0.5 min-h-[20px]">
              {passwordError ? (
                <p className="text-[11px] font-semibold text-red-600 ml-1 flex items-center gap-1.5 animate-fadeIn">
                  <span className="inline-block w-1.5 h-1.5 rounded-full bg-red-600 shrink-0"></span>
                  <span>{passwordError}</span>
                </p>
              ) : <div />}
              <button
                type="button"
                onClick={() => {
                  setResetError('');
                  setResetNewPassword('');
                  setResetConfirmPassword('');
                  setShowResetNewPassword(false);
                  setShowResetConfirmPassword(false);
                  if (username.trim()) setResetIdentifier(username.trim());
                  setShowResetModal(true);
                }}
                className="text-blue-600 hover:text-blue-700 transition-colors underline decoration-blue-500/40 underline-offset-2 text-[11px] font-semibold shrink-0 ml-auto"
              >
                Forgot Password?
              </button>
            </div>
          </div>

          {error && (
            <div className="p-2.5 rounded-lg flex items-center gap-3 bg-red-50 border border-red-200 animate-shake">
              <span className="text-[10px] font-bold text-red-600 uppercase tracking-tight flex-1">
                {error}
              </span>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full h-[44px] rounded-xl font-bold text-[11px] uppercase tracking-widest text-white shadow-lg transition-all hover:translate-y-[-1px] active:translate-y-[0] active:scale-[0.98] disabled:opacity-50 disabled:scale-100 relative overflow-hidden group"
            style={{ background: 'linear-gradient(135deg, #2563eb, #1e40af)' }}
          >
            <span className="relative z-10">{loading ? 'Processing...' : 'Login'}</span>
          </button>
        </form>

        <div className="mt-8 pt-6 border-t border-slate-200 text-center space-y-4">
          <div className="flex justify-center gap-12">
            <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest leading-relaxed">
              No Account? <br />
              <button
                type="button"
                onClick={onSwitchToSetPassword}
                className="mt-1 text-blue-600 hover:text-blue-700 transition-colors font-bold underline decoration-2 underline-offset-4 decoration-blue-500/20 hover:decoration-blue-500/40"
              >
                Complete Setup
              </button>
            </p>
            <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest leading-relaxed border-l border-slate-200 pl-12">
              System License <br />
              <button
                type="button"
                onClick={() => onSwitchToLicense?.(username.trim(), selectedCompany?.db_name || '')}
                className="mt-1 text-blue-600 hover:text-blue-700 transition-colors font-bold underline decoration-2 underline-offset-4 decoration-blue-500/20 hover:decoration-blue-500/40"
              >
                Manage Key
              </button>
            </p>
          </div>

          <div style={{ height: '1px', background: 'rgba(148, 163, 184, 0.35)', width: '60%', margin: '0 auto' }}></div>

          <label className="cursor-pointer group block">
            <input type="file" accept=".zip" onChange={handleRestoreBackup} className="hidden" />
            <div className="text-[10px] font-bold text-slate-500 group-hover:text-amber-600 transition-colors uppercase tracking-widest flex items-center justify-center gap-2">
              <Database className="w-3 h-3" />
              Select source file Restore state
            </div>
          </label>

          {/* Integrated Brand Signature */}
          <div className="pt-3 border-t border-slate-200 flex items-center justify-center gap-1.5 opacity-95 select-none">
            <span className="text-[11px] font-medium text-slate-400">Powered by</span>
            <a
              href="https://celerissolutions.in/"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 group cursor-pointer"
              title="Visit Celeris Solutions (https://celerissolutions.in/)"
            >
              <img
                src="/logo-icon.png"
                alt="Celeris Logo"
                className="w-4 h-4 object-contain group-hover:scale-105 transition-transform"
                onError={(e) => { (e.target as HTMLImageElement).src = '/logo.png'; }}
              />
              <span className="text-[11.5px] font-bold text-blue-600 hover:text-blue-700 underline decoration-blue-300 hover:decoration-blue-600 underline-offset-2 transition-colors">
                Celeris Solutions
              </span>
            </a>
          </div>
        </div>
      </div>



      {/* Multi-Company Selection Modal */}
      {showCompanyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-[4px] animate-in fade-in duration-200 select-none">
          <div className="bg-white rounded-[24px] shadow-2xl max-w-[440px] w-full p-6 sm:p-7 relative border-[1.5px] border-slate-300 animate-in zoom-in-95 duration-200">
            {/* Header: Badge & Title */}
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 border border-blue-100 shadow-xs">
                  <Building2 className="w-6 h-6 text-blue-600" />
                </div>
                <div>
                  <h2 className="text-[18px] font-bold text-slate-900 tracking-tight">
                    Select Company
                  </h2>
                  <p className="text-[11px] text-slate-400 font-medium">
                    {companiesList.length} companies found for this account
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowCompanyModal(false)}
                className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-600 mb-4 bg-slate-50 p-2.5 rounded-xl border border-slate-100">
              Please choose which company&apos;s database and records you would like to access:
            </p>

            {/* Companies List */}
            <div className="max-h-[300px] overflow-y-auto space-y-2.5 pr-1">
              {companiesList.map((comp) => {
                const compId = comp.company_id || comp.id;
                const compName = comp.company_name || comp.name;
                const isSelected = selectedCompany && (selectedCompany.company_id || selectedCompany.id) === compId;

                return (
                  <div
                    key={compId}
                    onClick={() => handleSelectCompanyAndLogin(comp)}
                    className={`group p-3.5 rounded-xl border transition-all cursor-pointer flex items-center justify-between ${isSelected
                        ? 'border-blue-500 bg-blue-50/70 shadow-xs'
                        : 'border-slate-200 hover:border-blue-500 hover:bg-blue-50/30 hover:shadow-xs'
                      }`}
                  >
                    <div className="flex items-center gap-3 truncate pr-2">
                      <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 transition-colors ${isSelected
                          ? 'bg-blue-600 text-white'
                          : 'bg-slate-100 text-slate-600 group-hover:bg-blue-100 group-hover:text-blue-600'
                        }`}>
                        <Building2 className="w-4 h-4" />
                      </div>
                      <div className="truncate text-left">
                        <div className="text-[13px] font-bold text-slate-800 group-hover:text-blue-600 truncate transition-colors">
                          {compName}
                        </div>
                      </div>
                    </div>
                    <div className="shrink-0 text-slate-400 group-hover:text-blue-600 group-hover:translate-x-0.5 transition-all">
                      <ChevronRight className="w-4 h-4" />
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Footer */}
            <div className="pt-4 mt-4 border-t border-slate-100 flex items-center justify-end">
              <button
                type="button"
                onClick={() => setShowCompanyModal(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reset Password Modal (Matching Given Mobile Mockup Design) */}
      {showResetModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-[3px] animate-in fade-in duration-200 select-none">
          <div className="bg-white rounded-[24px] shadow-2xl max-w-[420px] w-full p-6 sm:p-7 relative border-[1.5px] border-slate-300 animate-in zoom-in-95 duration-200">
            {/* Header: Circular Badge, Title & Close Button */}
            <div className="flex items-center justify-between mb-5">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-full bg-sky-100 text-[#0066f5] flex items-center justify-center shrink-0">
                  <svg className="w-6 h-6 text-[#0066f5]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                    <path d="M3 3v5h5" />
                    <rect x="9" y="11" width="6" height="5" rx="1" />
                    <path d="M10 11V9a2 2 0 0 1 4 0v2" />
                  </svg>
                </div>
                <h2 className="text-[20px] font-bold text-slate-900 tracking-tight">
                  Reset Password
                </h2>
              </div>
              <button
                type="button"
                onClick={closeResetModal}
                className="p-1 text-slate-600 hover:text-slate-900 transition-colors rounded-lg hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleResetSubmit} className="space-y-4">
              {/* Field 1: Mobile Number */}
              <div>
                <label className="block text-[13.5px] font-bold text-slate-900 mb-1.5">
                  Mobile Number *
                </label>
                <div className="relative flex items-center">
                  <div className="absolute left-3.5 z-10 text-slate-600 pointer-events-none">
                    <Phone className="w-5 h-5" />
                  </div>
                  <input
                    type="tel"
                    value={resetIdentifier}
                    onChange={(e) => {
                      setResetIdentifier(e.target.value.replace(/\D/g, '').slice(0, 10));
                      setResetError('');
                    }}
                    maxLength={10}
                    required
                    placeholder="9876543210"
                    className="login-field-input w-full h-[50px] pl-11 pr-4 bg-slate-50 hover:bg-slate-50 focus:bg-white text-[14px] font-medium text-slate-900 rounded-xl border-[1.5px] border-slate-400 hover:border-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500/25 focus:border-blue-600 transition-all placeholder:text-slate-500"
                  />
                </div>
              </div>

              {/* Field 2: New Password */}
              <div>
                <label className="block text-[13.5px] font-bold text-slate-900 mb-1.5">
                  New Password *
                </label>
                <div className="relative flex items-center">
                  <div className="absolute left-3.5 z-10 text-slate-600 pointer-events-none">
                    <Lock className="w-5 h-5" />
                  </div>
                  <input
                    type={showResetNewPassword ? 'text' : 'password'}
                    value={resetNewPassword}
                    onChange={(e) => {
                      setResetNewPassword(e.target.value);
                      setResetError('');
                    }}
                    required
                    placeholder="Enter new password (min 6 digits)"
                    className="login-field-input w-full h-[50px] pl-11 pr-12 bg-slate-50 hover:bg-slate-50 focus:bg-white text-[14px] font-medium text-slate-900 rounded-xl border-[1.5px] border-slate-400 hover:border-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500/25 focus:border-blue-600 transition-all placeholder:text-slate-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowResetNewPassword(!showResetNewPassword)}
                    aria-label={showResetNewPassword ? 'Hide new password' : 'Show new password'}
                    title={showResetNewPassword ? 'Hide new password' : 'Show new password'}
                    className="absolute right-2.5 z-10 w-8 h-8 rounded-lg flex items-center justify-center bg-slate-200/80 hover:bg-blue-100 border border-slate-400/70 hover:border-blue-500 text-slate-700 hover:text-blue-700 transition-all"
                  >
                    {showResetNewPassword ? <EyeOff className="w-[18px] h-[18px]" strokeWidth={2.2} /> : <Eye className="w-[18px] h-[18px]" strokeWidth={2.2} />}
                  </button>
                </div>
              </div>

              {/* Field 3: Confirm New Password */}
              <div>
                <label className="block text-[13.5px] font-bold text-slate-900 mb-1.5">
                  Confirm New Password *
                </label>
                <div className="relative flex items-center">
                  <div className="absolute left-3.5 z-10 text-slate-600 pointer-events-none">
                    <svg className="w-5 h-5 text-slate-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                      <path d="m9 16 2 2 4-4" />
                    </svg>
                  </div>
                  <input
                    type={showResetConfirmPassword ? 'text' : 'password'}
                    value={resetConfirmPassword}
                    onChange={(e) => {
                      setResetConfirmPassword(e.target.value);
                      setResetError('');
                    }}
                    required
                    placeholder="Confirm new password (min 6 digits)"
                    className="login-field-input w-full h-[50px] pl-11 pr-12 bg-slate-50 hover:bg-slate-50 focus:bg-white text-[14px] font-medium text-slate-900 rounded-xl border-[1.5px] border-slate-400 hover:border-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500/25 focus:border-blue-600 transition-all placeholder:text-slate-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowResetConfirmPassword(!showResetConfirmPassword)}
                    aria-label={showResetConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                    title={showResetConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                    className="absolute right-2.5 z-10 w-8 h-8 rounded-lg flex items-center justify-center bg-slate-200/80 hover:bg-blue-100 border border-slate-400/70 hover:border-blue-500 text-slate-700 hover:text-blue-700 transition-all"
                  >
                    {showResetConfirmPassword ? <EyeOff className="w-[18px] h-[18px]" strokeWidth={2.2} /> : <Eye className="w-[18px] h-[18px]" strokeWidth={2.2} />}
                  </button>
                </div>
              </div>

              {resetError && (
                <div className="p-2.5 rounded-lg flex items-center gap-2 bg-red-50 border border-red-100 text-red-600 text-[12px] font-semibold animate-shake">
                  <span>{resetError}</span>
                </div>
              )}

              {/* Password Reset Submit Button */}
              <div className="pt-2">
                <button
                  type="submit"
                  disabled={resetLoading}
                  className="w-full h-[52px] bg-[#0066f5] hover:bg-[#0052cc] active:bg-[#0047b3] text-white font-bold text-[15px] rounded-xl shadow-md hover:shadow-lg transition-all flex items-center justify-center gap-2.5 disabled:opacity-60"
                >
                  <span>
                    {resetLoading
                      ? (resetRequiresApproval ? 'Submitting...' : 'Updating...')
                      : (resetRequiresApproval ? 'Submit for Approval' : 'Reset Password')}
                  </span>
                  {!resetLoading && (
                    <svg className="w-5 h-5 text-white" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z" />
                    </svg>
                  )}
                </button>
              </div>

              {/* Cancel Button */}
              <div className="text-center pt-1">
                <button
                  type="button"
                  onClick={closeResetModal}
                  className="text-[14px] font-semibold text-slate-600 hover:text-slate-900 transition-colors py-1.5"
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <style jsx>{`
                .login-field-input {
                    background-color: #f8fafc !important;
                    color: #0f172a !important;
                }
                .login-field-input:focus {
                    background-color: #ffffff !important;
                }
                .login-field-input.login-field-error {
                    background-color: #fef2f2 !important;
                }
                .login-field-input::placeholder {
                    color: #64748b !important;
                    opacity: 1 !important;
                }
                input[type="password"]::-ms-reveal,
                input[type="password"]::-ms-clear {
                    display: none !important;
                }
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
};

export default Login;