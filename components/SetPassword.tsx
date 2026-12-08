
"use client";

import React, { useState, FormEvent, ChangeEvent, useEffect, useRef } from 'react';
import { Eye, EyeOff, Lock, User, Phone, Database } from 'lucide-react';
import { setAuth } from '@/app/utils/authHelper';
import { useModal } from '@/components/ModalProvider';

interface SetPasswordProps {
  onSetPasswordSuccess?: (user: any) => void;
  onSwitchToLogin?: () => void;
  onSwitchToLicense?: () => void;
}

const SetPassword: React.FC<SetPasswordProps> = ({
  onSetPasswordSuccess,
  onSwitchToLogin,
  onSwitchToLicense,
}) => {
  const { showAlert, showConfirm } = useModal();
  const [formData, setFormData] = useState({
    username: '',
    mobile: '',
    password: '',
    confirmPassword: '',
  });
  const [isEmployeeSetup, setIsEmployeeSetup] = useState(false);
  const [setupDbName, setSetupDbName] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState<boolean>(false);

  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // Check if we came here from a "Setup Required" login attempt or fresh license activation
    const setupUser = localStorage.getItem('setup_username');
    const setupMobile = localStorage.getItem('setup_mobile');
    const storedSetupDb = localStorage.getItem('setup_db_name');
    if (setupUser) {
      setFormData(prev => ({ ...prev, username: setupUser, mobile: setupMobile || '' }));
      setIsEmployeeSetup(true);
    }
    if (storedSetupDb) {
      setSetupDbName(storedSetupDb);
    }

    window.dispatchEvent(new CustomEvent('auth-view-change', { detail: 'setup' }));
  }, []);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError('');

    if (formData.password !== formData.confirmPassword) {
      setError('Passwords do not match');
      return;
    }

    if (formData.password.length < 6) {
      setError('Password must contain at least 6 digits');
      return;
    }

    setLoading(true);

    try {
      const targetDb = setupDbName || localStorage.getItem('setup_db_name') || undefined;
      const response = await fetch('/api/auth/set-password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(targetDb ? { 'x-database-name': targetDb } : {}),
        },
        body: JSON.stringify({
          username: isEmployeeSetup ? formData.username : undefined,
          mobile: !isEmployeeSetup ? formData.mobile : undefined,
          password: formData.password,
          selectedDbName: targetDb,
        }),
      });

      const result = await response.json();

      if (result.success) {
        // Clear setup storage
        localStorage.removeItem('setup_user_id');
        localStorage.removeItem('setup_username');
        localStorage.removeItem('setup_mobile');
        localStorage.removeItem('setup_db_name');
        
        setAuth(result.data.token, result.data.user);
        if (onSetPasswordSuccess) {
          onSetPasswordSuccess(result.data.user);
        }
      } else {
        setError(result.error || 'Failed to set password');
      }
    } catch (err) {
      console.error('Set password error:', err);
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
      className="flex flex-col items-center justify-center p-6 relative overflow-hidden"
      style={{
        height: 'calc(100vh - 44px)',
        background: `radial-gradient(circle at 10% 20%, rgba(37, 99, 235, 0.03) 0%, transparent 40%),
                     radial-gradient(circle at 90% 80%, rgba(37, 99, 235, 0.03) 0%, transparent 40%),
                     #f8fafc`
      }}
    >
      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full h-full opacity-30 pointer-events-none"
        style={{ background: 'radial-gradient(circle at center, rgba(37, 99, 235, 0.05) 0%, transparent 70%)' }}></div>

      <div
        className="w-full max-w-[420px] bg-white/95 backdrop-blur-md rounded-2xl shadow-[0_20px_60px_-15px_rgba(0,0,0,0.5)] border border-white/20 p-8 relative z-10"
      >
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-20 h-14 mb-4">
            <img src="/logo.png" alt="PAY+" className="h-10 w-auto object-contain" />
          </div>
          <h1 className="text-xl font-bold text-gray-900 tracking-tight uppercase mb-0.5">
            Initial Setup
          </h1>
          <p className="text-[10px] font-bold text-gray-400 uppercase tracking-[0.2em] opacity-80 decoration-blue-500">
            {isEmployeeSetup ? 'Configure Personal Security Access' : 'Identity Authentication & Activation'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {isEmployeeSetup ? (
            <div className="space-y-1.5">
                <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider ml-1">
                Mobile Number
                </label>
                <div className="relative group">
                <div className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400">
                    <Phone className="w-4 h-4" />
                </div>
                <input
                    type="tel"
                    readOnly
                    value={formData.mobile}
                    className="w-full h-[40px] pl-10 pr-4 text-[13px] font-bold bg-gray-50 border border-gray-100 rounded-xl text-blue-600 cursor-default"
                />
                </div>
            </div>
          ) : (
            <div className="space-y-1.5">
                <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider ml-1">
                Registered Mobile
                </label>
                <div className="relative group">
                <div className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 group-focus-within:text-blue-600 transition-colors">
                    <Phone className="w-4 h-4" />
                </div>
                <input
                    ref={inputRef}
                    autoFocus
                    type="tel"
                    value={formData.mobile}
                    onChange={(e) => setFormData({ ...formData, mobile: e.target.value.replace(/\D/g, '').slice(0, 10) })}
                    required
                    pattern="[0-9]{10}"
                    className="w-full h-[40px] pl-10 pr-4 text-[13px] font-medium bg-gray-50/50 rounded-xl border border-gray-100 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all placeholder:text-gray-300"
                    placeholder="Enter 10-digit number"
                />
                </div>
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider ml-1">
              New Security Key
            </label>
            <div className="relative group">
              <div className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 group-focus-within:text-blue-600 transition-colors">
                <Lock className="w-4 h-4" />
              </div>
              <input
                type={showPassword ? 'text' : 'password'}
                value={formData.password}
                onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                required
                minLength={6}
                className="w-full h-[40px] pl-10 pr-12 text-[13px] font-medium bg-gray-50/50 rounded-xl border border-gray-100 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all placeholder:text-gray-300"
                placeholder="Min 6 digits"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 text-gray-300 hover:text-blue-500 transition-colors"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider ml-1">
              Confirm Security Key
            </label>
            <div className="relative group">
              <div className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 group-focus-within:text-blue-600 transition-colors">
                <Lock className="w-4 h-4" />
              </div>
              <input
                type={showConfirmPassword ? 'text' : 'password'}
                value={formData.confirmPassword}
                onChange={(e) => setFormData({ ...formData, confirmPassword: e.target.value })}
                required
                minLength={6}
                className="w-full h-[40px] pl-10 pr-12 text-[13px] font-medium bg-gray-50/50 rounded-xl border border-gray-100 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all placeholder:text-gray-300"
                placeholder="Verify security key (min 6 digits)"
              />
              <button
                type="button"
                onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 text-gray-300 hover:text-blue-500 transition-colors"
              >
                {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-100 animate-shake">
              <span className="text-[10px] font-bold text-red-600 uppercase tracking-tight block">
                {error}
              </span>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full h-[48px] rounded-xl font-bold text-[11px] uppercase tracking-widest text-white shadow-lg transition-all hover:bg-blue-700 active:scale-[0.98] disabled:opacity-50"
            style={{ background: 'linear-gradient(135deg, #2563eb, #1e40af)' }}
          >
            {loading ? 'Securing Account...' : 'Complete Activation'}
          </button>
        </form>

        <div className="mt-8 pt-6 border-t border-gray-100 text-center space-y-4">
          <div className="flex justify-center gap-12">
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest leading-relaxed">
              Already Setup? <br />
              <button
                type="button"
                onClick={onSwitchToLogin}
                className="mt-1 text-blue-600 hover:text-blue-700 transition-colors font-bold underline decoration-2 underline-offset-4 decoration-blue-500/10 hover:decoration-blue-500/30"
              >
                Go to Login
              </button>
            </p>
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest leading-relaxed border-l border-gray-100 pl-12">
              System License <br />
              <button
                type="button"
                onClick={onSwitchToLicense}
                className="mt-1 text-blue-600 hover:text-blue-700 transition-colors font-bold underline decoration-2 underline-offset-4 decoration-blue-500/10 hover:decoration-blue-500/30"
              >
                Manage Key
              </button>
            </p>
          </div>

          <div style={{ height: '1px', background: '#f1f5f9', width: '60%', margin: '0 auto' }}></div>

          <label className="cursor-pointer group block">
            <input type="file" accept=".zip" onChange={handleRestoreBackup} className="hidden" />
            <div className="text-[10px] font-bold text-slate-400 hover:text-amber-600 transition-colors uppercase tracking-widest flex items-center justify-center gap-2">
              <Database className="w-3 h-3" />
              Restore state from backup
            </div>
          </label>

          {/* Integrated Brand Signature */}
          <div className="pt-3 border-t border-slate-100 flex items-center justify-center gap-1.5 opacity-90 select-none">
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
    </div>
  );
};

export default SetPassword;