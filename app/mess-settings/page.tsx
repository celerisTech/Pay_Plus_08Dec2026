'use client';

import { useState, useEffect } from 'react';
import { MessageSquare, Clock, Phone, Send, CheckCircle, AlertCircle, RefreshCw, Users, Calendar } from 'lucide-react';
import InputFocusFix from '@/components/InputFocusFix';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { formatPhoneNumber, validatePhone, validatePhoneOptional } from '@/lib/validations';

export default function MessSettingsPage() {
  const { hasPermission, loading: permissionsLoading } = usePermissions();
  const canView = hasPermission('MESS_WHATSAPP', 'view');
  const canModify = hasPermission('MESS_WHATSAPP', 'edit') || hasPermission('MESS_WHATSAPP', 'create');
  const [messMobileNumber, setMessMobileNumber] = useState('');
  const [mobileError, setMobileError] = useState('');
  const [scheduleTime, setScheduleTime] = useState('');
  const [isEnabled, setIsEnabled] = useState(false);
  const [lastSentDate, setLastSentDate] = useState<string | null>(null);

  const [companyPhone, setCompanyPhone] = useState('');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [sendingNow, setSendingNow] = useState(false);

  const [todayStats, setTodayStats] = useState<{
    date: string;
    presentCount: number;
    totalEmployeesCount: number;
  }>({
    date: new Date().toISOString().split('T')[0],
    presentCount: 0,
    totalEmployeesCount: 0,
  });

  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error' | null;
    text: string;
  }>({ type: null, text: '' });

  // Fetch settings & today stats on load
  const fetchSettingsAndStats = async () => {
    setLoading(true);
    try {
      const res = await authenticatedFetch('/api/mess-settings');
      const data = await res.json();
      if (data.success) {
        if (data.settings) {
          setMessMobileNumber(data.settings.mess_mobile_number || '');
          setScheduleTime(data.settings.schedule_time || '');
          setIsEnabled(Boolean(data.settings.is_enabled));
          setLastSentDate(data.settings.last_sent_date || null);
        }
        if (data.todayStats) {
          setTodayStats(data.todayStats);
        }
        if (data.companyPhone) {
          setCompanyPhone(data.companyPhone);
        }
      }
    } catch (err: any) {
      console.error('Failed to load mess settings:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!permissionsLoading && canView) {
      fetchSettingsAndStats();
    } else if (!permissionsLoading && !canView) {
      setLoading(false);
    }
  }, [permissionsLoading, canView]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canModify) return;

    const phoneValidation = isEnabled
      ? validatePhone(messMobileNumber)
      : validatePhoneOptional(messMobileNumber);
    if (!phoneValidation.isValid) {
      setMobileError(phoneValidation.message);
      setStatusMessage({
        type: 'error',
        text: phoneValidation.message,
      });
      return;
    }
    setMobileError('');
    setSaving(true);
    setStatusMessage({ type: null, text: '' });

    try {
      const res = await authenticatedFetch('/api/mess-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messMobileNumber,
          scheduleTime,
          isEnabled,
        }),
      });

      const data = await res.json();
      if (data.success) {
        setStatusMessage({
          type: 'success',
          text: data.message || 'Mess WhatsApp settings saved successfully!',
        });
      } else {
        setStatusMessage({
          type: 'error',
          text: data.error || 'Failed to save settings',
        });
      }
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err.message || 'An error occurred while saving',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSendNow = async () => {
    if (!canModify) return;
    const phoneValidation = validatePhone(messMobileNumber);
    if (!phoneValidation.isValid) {
      setMobileError(phoneValidation.message);
      setStatusMessage({
        type: 'error',
        text: phoneValidation.message,
      });
      return;
    }
    setMobileError('');
    setSendingNow(true);
    setStatusMessage({ type: null, text: '' });

    try {
      const res = await authenticatedFetch('/api/mess-settings/send-now', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messMobileNumber,
        }),
      });

      const data = await res.json();
      if (data.success) {
        setStatusMessage({
          type: 'success',
          text: `WhatsApp message with today's present count (${todayStats.presentCount}) successfully sent to ${messMobileNumber}!`,
        });
        fetchSettingsAndStats();
      } else {
        setStatusMessage({
          type: 'error',
          text: data.error || 'Failed to send WhatsApp message',
        });
      }
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err.message || 'An error occurred while sending',
      });
    } finally {
      setSendingNow(false);
    }
  };

  if (!permissionsLoading && !canView) {
    return (
      <div className="min-h-screen bg-gray-50/50 flex items-center justify-center p-6">
        <div className="bg-white border border-red-100 rounded-xl p-6 max-w-md text-center shadow-sm">
          <AlertCircle className="w-10 h-10 text-red-500 mx-auto mb-3" />
          <h2 className="text-lg font-bold text-gray-900 mb-1">Access Denied</h2>
          <p className="text-xs text-gray-600">You do not have permission to view Mess Whatsapp Alert settings.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50/50 text-gray-900 p-4 sm:p-6">
      <InputFocusFix />
      <div className="w-full max-w-7xl mx-auto space-y-4">
        
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-gray-200">
          <div>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-gray-900 flex items-center gap-2.5">
              <MessageSquare className="w-6 h-6 text-blue-600" />
              Mess WhatsApp Alert Settings
            </h1>
            <p className="text-gray-600 text-xs sm:text-sm mt-0.5">
              Configure dynamic Mess Mobile Number and Schedule Time to automatically dispatch daily present member counts via MSG91 WhatsApp.
            </p>
          </div>
          <button
            onClick={fetchSettingsAndStats}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-white text-gray-700 hover:bg-gray-50 transition-all border border-gray-300 shadow-2xs"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Stats
          </button>
        </div>

        {/* Status Toast Alert */}
        {statusMessage.text && (
          <div
            className={`p-3 rounded-xl flex items-center gap-2.5 border ${
              statusMessage.type === 'success'
                ? 'bg-green-50 border-green-200 text-green-800'
                : 'bg-red-50 border-red-200 text-red-800'
            }`}
          >
            {statusMessage.type === 'success' ? (
              <CheckCircle className="w-4 h-4 flex-shrink-0 text-green-600" />
            ) : (
              <AlertCircle className="w-4 h-4 flex-shrink-0 text-red-600" />
            )}
            <p className="text-xs font-medium">{statusMessage.text}</p>
          </div>
        )}

        {/* Live Attendance Stats Card */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
          <div className="bg-white border border-gray-200/80 rounded-xl p-3.5 sm:p-4 shadow-2xs">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-gray-500 uppercase tracking-wider">Target Date</span>
              <Calendar className="w-4 h-4 text-indigo-600" />
            </div>
            <p className="text-xl font-bold text-gray-900 mt-1">
              {new Date(todayStats.date).toLocaleDateString('en-IN', {
                day: '2-digit',
                month: 'short',
                year: 'numeric',
              })}
            </p>
            <p className="text-[11px] text-gray-500 mt-0.5">Today's Date</p>
          </div>

          <div className="bg-white border border-gray-200/80 rounded-xl p-3.5 sm:p-4 shadow-2xs">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-green-600 uppercase tracking-wider">Present Members</span>
              <Users className="w-4 h-4 text-green-600" />
            </div>
            <p className="text-2xl font-extrabold text-green-600 mt-1">
              {todayStats.presentCount}
            </p>
            <p className="text-[11px] text-gray-500 mt-0.5">Out of {todayStats.totalEmployeesCount} active members</p>
          </div>

          <div className="bg-white border border-gray-200/80 rounded-xl p-3.5 sm:p-4 shadow-2xs">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-blue-600 uppercase tracking-wider">Last Alert Sent</span>
              <Clock className="w-4 h-4 text-blue-600" />
            </div>
            <p className="text-lg font-bold text-gray-900 mt-1">
              {lastSentDate ? lastSentDate : 'Not sent today yet'}
            </p>
            <p className="text-[11px] text-gray-500 mt-0.5">
              {lastSentDate === todayStats.date ? '✅ Dispatched for today' : '⏳ Pending scheduled dispatch'}
            </p>
          </div>
        </div>

        {/* Configuration Form */}
        <div className="bg-white border border-gray-200/80 rounded-xl p-4 sm:p-5 shadow-2xs">
          <form onSubmit={handleSaveSettings} className="space-y-4">
            <h2 className="text-base font-bold text-gray-900 border-b border-gray-100 pb-2.5 flex items-center gap-2">
              <Phone className="w-4 h-4 text-blue-600" />
              Dynamic Mess WhatsApp Configuration
            </h2>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              
              {/* Dynamic Field 1: Mess Mobile Number */}
              <div className="space-y-1">
                <label className="block text-xs font-semibold text-gray-700">
                  Mess Mobile Number <span className="text-red-500">*</span>
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-gray-400">
                    <Phone className="w-3.5 h-3.5" />
                  </div>
                  <input
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    required={isEnabled}
                    placeholder="Enter 10-digit mobile number"
                    value={messMobileNumber}
                    onChange={(e) => {
                      const formatted = formatPhoneNumber(e.target.value);
                      setMessMobileNumber(formatted);
                      if (mobileError) {
                        const check = isEnabled ? validatePhone(formatted) : validatePhoneOptional(formatted);
                        setMobileError(check.isValid ? '' : check.message);
                      }
                    }}
                    className={`w-full pl-9 pr-3 py-1.5 bg-white border rounded-lg text-xs font-medium text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:border-transparent transition-all shadow-2xs ${
                      mobileError
                        ? 'border-red-500 focus:ring-red-500 bg-red-50/30'
                        : 'border-gray-300 focus:ring-blue-500'
                    }`}
                  />
                </div>
                {mobileError && (
                  <p className="text-[11px] font-medium text-red-600">{mobileError}</p>
                )}
                <p className="text-[11px] text-gray-500">
                  WhatsApp notification with present count will be sent to this number.
                </p>
              </div>

              {/* Dynamic Field 2: Schedule Time */}
              <div className="space-y-1">
                <label className="block text-xs font-semibold text-gray-700">
                  Notification Schedule Time <span className="text-red-500">*</span>
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-gray-400">
                    <Clock className="w-3.5 h-3.5" />
                  </div>
                  <input
                    type="time"
                    required={isEnabled}
                    value={scheduleTime}
                    onChange={(e) => setScheduleTime(e.target.value)}
                    className="w-full pl-9 pr-3 py-1.5 bg-white border border-gray-300 rounded-lg text-xs font-medium text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all shadow-2xs"
                  />
                </div>
                <p className="text-[11px] text-gray-500">
                  System will automatically trigger the WhatsApp report at this time daily.
                </p>
              </div>

            </div>

            {/* Toggle Enable Auto Send */}
            <div className="pt-1">
              <label className="flex items-center gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isEnabled}
                  onChange={(e) => setIsEnabled(e.target.checked)}
                  className="w-4 h-4 rounded border-gray-300 bg-white text-blue-600 focus:ring-blue-500 focus:ring-offset-white"
                />
                <div>
                  <span className="text-xs font-bold text-gray-900">
                    Enable Automatic Daily Scheduled WhatsApp Notification
                  </span>
                  <p className="text-[11px] text-gray-500">
                    When enabled, the system automatically sends today's present member count {scheduleTime ? `at ${scheduleTime}` : 'at the scheduled time'}.
                  </p>
                </div>
              </label>
            </div>

            {/* Template Preview */}
            <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 space-y-1.5">
              <span className="text-[11px] font-bold text-gray-600 uppercase tracking-wider">MSG91 WhatsApp Message Preview</span>
              <div className="p-2.5 bg-white border border-gray-200 rounded-md text-[11px] font-mono text-gray-800 space-y-1 leading-relaxed shadow-2xs">
                <p>Hello <span className="text-green-700 font-semibold">Mess Admin</span>,</p>
                <p>We would like to inform you that <span className="text-blue-700 font-semibold">Daily Present Member Count Report for {new Date(todayStats.date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</span></p>
                <p>Please find the details below:</p>
                <p className="text-amber-800 font-semibold bg-amber-50 p-1.5 rounded border border-amber-200">
                  Date: {new Date(todayStats.date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}, Report Time: {scheduleTime || '--:--'}, Today Present Members: {todayStats.presentCount}.
                </p>
                <p>If you have any questions or need assistance, please contact us at <span className="text-green-700 font-semibold">{companyPhone || '-'}</span>. Thank you for choosing us.</p>
              </div>
            </div>

            {/* Buttons */}
            <div className="flex flex-col sm:flex-row items-center justify-end gap-2.5 pt-3 border-t border-gray-100">
              <button
                type="button"
                onClick={handleSendNow}
                disabled={!canModify || sendingNow || loading}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-4 py-2 bg-green-600 hover:bg-green-700 text-white text-xs font-bold rounded-lg transition-all disabled:opacity-50 shadow-2xs"
              >
                <Send className={`w-3.5 h-3.5 ${sendingNow ? 'animate-pulse' : ''}`} />
                {sendingNow ? 'Sending WhatsApp...' : 'Send WhatsApp Report Now'}
              </button>

              <button
                type="submit"
                disabled={!canModify || saving || loading}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-lg transition-all disabled:opacity-50 shadow-2xs"
              >
                <CheckCircle className="w-3.5 h-3.5" />
                {saving ? 'Saving...' : 'Save Settings'}
              </button>
            </div>

          </form>
        </div>

      </div>
    </div>
  );
}
