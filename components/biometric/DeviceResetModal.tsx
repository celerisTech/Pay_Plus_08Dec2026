import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { useModal } from '@/components/ModalProvider';

interface Props {
  deviceIp: string;
  devicePort: number;
  deviceName?: string;
  commKey?: number;
  companyId: string | number;
  onClose: () => void;
  isInline?: boolean;
}

interface DeviceInfo {
  ip: string;
  port: number;
  model: string;
  firmware: string;
  serialNumber: string;
  mac: string;
  algorithmVersion: string;
  userCount: number;
  logCount: number;
  fingerprintCount: number;
  userCapacity: number;
  logCapacity: number;
}

interface BackupResult {
  backupId: number;
  backupUuid?: string;
  checksum: string;
  status: string;
  warning?: string | null;
  stats: {
    totalUsers: number;
    totalTemplates: number;
    totalLogs: number;
  };
  deviceInfo?: DeviceInfo;
  message: string;
  verified: boolean;
}

export default function DeviceResetModal({
  deviceIp,
  devicePort,
  deviceName = '',
  commKey = 0,
  companyId,
  onClose,
  isInline = false,
}: Props) {
  const targetDeviceLabel = deviceName?.trim()
    ? `${deviceName.trim()} (${deviceIp}:${devicePort})`
    : `${deviceIp}:${devicePort}`;
  const { showAlert } = useModal();
  const [probing, setProbing] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [deviceInfo, setDeviceInfo] = useState<DeviceInfo | null>(null);
  const [backupResult, setBackupResult] = useState<BackupResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  // 1. Run Read-Only Diagnostic Probe
  const handleProbe = async () => {
    setProbing(true);
    setError(null);
    try {
      const res = await authenticatedFetch('/api/biometric-sync/device/resync/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip: deviceIp, port: devicePort, commKey }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.message || 'Probe failed');
      }
      setDeviceInfo(data.deviceInfo);
    } catch (err: any) {
      setError(err.message || 'Failed to probe biometric device');
    } finally {
      setProbing(false);
    }
  };

  // 2. Run Safe Encrypted Backup
  const handleBackup = async () => {
    setBackingUp(true);
    setError(null);
    try {
      const res = await authenticatedFetch('/api/biometric-sync/device/resync/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ip: deviceIp,
          port: devicePort,
          commKey,
          companyId,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.message || 'Backup failed');
      }
      setBackupResult(data);
      if (data.deviceInfo) {
        setDeviceInfo(data.deviceInfo);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to complete encrypted backup');
    } finally {
      setBackingUp(false);
    }
  };

  const modalContent = (
    <div className={`relative w-full ${isInline ? 'rounded-2xl bg-white shadow-sm border border-slate-200 overflow-hidden flex flex-col' : 'max-w-4xl overflow-hidden rounded-2xl bg-white shadow-2xl border border-gray-100 flex flex-col max-h-full'} biometric-modal-font`}>
        {/* Header */}
        <div className="flex items-center justify-between border-b border-blue-100/90 px-6 py-4 bg-gradient-to-r from-blue-50/80 via-indigo-50/40 to-white text-slate-900">
          <div className="flex items-center space-x-3.5">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm shadow-blue-500/30 shrink-0">
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
              </svg>
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-xl font-bold text-slate-900 tracking-tight">Device Health Check &amp; Data Backup</h2>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-white text-slate-700 border border-slate-200 rounded-full text-xs font-mono font-semibold shadow-2xs">
                  <span className="w-2 h-2 rounded-full bg-blue-500 shrink-0" />
                  <span>Target: {targetDeviceLabel}</span>
                </span>
              </div>
              <p className="text-sm text-slate-500 mt-1 font-medium">
                Check device connection, view status details, and perform secure database backup.
              </p>
            </div>
          </div>
          {!isInline && (
            <button
              onClick={onClose}
              className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition"
              title="Close Dialog"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {error && (
            <div className="rounded-xl bg-red-50 p-4 border border-red-200 text-red-700 text-sm sm:text-base flex items-start space-x-3">
              <svg className="w-5 h-5 mt-0.5 text-red-500 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
              </svg>
              <span>{error}</span>
            </div>
          )}

          {/* Step 1: Device Check */}
          <div className="rounded-2xl border border-slate-200 bg-slate-50/60 p-6 transition hover:border-slate-300 shadow-xs">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-4">
              <div className="flex items-start gap-3.5">
                <div className="h-11 w-11 rounded-xl bg-blue-100 text-blue-700 flex items-center justify-center shrink-0 font-bold text-base shadow-xs">
                  1
                </div>
                <div>
                  <h3 className="font-bold text-slate-900 text-lg">Step 1: Check Device Connection &amp; Diagnostics</h3>
                  <p className="text-sm text-slate-600 mt-1 font-medium">Safely check device connection, user count, and storage capacity.</p>
                </div>
              </div>
              <button
                onClick={handleProbe}
                disabled={probing || backingUp}
                className="inline-flex items-center justify-center px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-sm font-bold shadow-sm transition disabled:opacity-50 shrink-0"
              >
                {probing ? (
                  <>
                    <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-white" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"></path>
                    </svg>
                    Testing Connection
                  </>
                ) : (
                  'Check Device Status'
                )}
              </button>
            </div>

            {deviceInfo && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-white p-4 rounded-xl border border-slate-200 text-sm shadow-xs animate-in fade-in duration-150">
                <div className="p-3 bg-slate-50/70 rounded-lg border border-slate-100">
                  <span className="text-xs uppercase font-bold text-slate-500 block tracking-wider">Model</span>
                  <span className="font-bold text-slate-900 text-base">{deviceInfo.model || 'ZKTeco'}</span>
                </div>
                <div className="p-3 bg-slate-50/70 rounded-lg border border-slate-100">
                  <span className="text-xs uppercase font-bold text-slate-500 block tracking-wider">Firmware</span>
                  <span className="font-semibold text-slate-800 text-sm truncate block">{deviceInfo.firmware || 'N/A'}</span>
                </div>
                <div className="p-3 bg-slate-50/70 rounded-lg border border-slate-100">
                  <span className="text-xs uppercase font-bold text-slate-500 block tracking-wider">Algorithm</span>
                  <span className="font-bold text-blue-700 font-mono text-sm">{deviceInfo.algorithmVersion}</span>
                </div>
                <div className="p-3 bg-slate-50/70 rounded-lg border border-slate-100">
                  <span className="text-xs uppercase font-bold text-slate-500 block tracking-wider">Serial Number</span>
                  <span className="font-mono font-semibold text-slate-800 text-sm">{deviceInfo.serialNumber || 'N/A'}</span>
                </div>
                <div className="p-3 bg-slate-50/70 rounded-lg border border-slate-100">
                  <span className="text-xs uppercase font-bold text-slate-500 block tracking-wider">Enrolled Users</span>
                  <span className="font-bold text-slate-900 text-base">{deviceInfo.userCount} <span className="text-xs font-normal text-slate-500">/ {deviceInfo.userCapacity || 'Cap'}</span></span>
                </div>
                <div className="p-3 bg-slate-50/70 rounded-lg border border-slate-100">
                  <span className="text-xs uppercase font-bold text-slate-500 block tracking-wider">Fingerprints</span>
                  <span className="font-bold text-slate-900 text-base">{deviceInfo.fingerprintCount}</span>
                </div>
                <div className="p-3 bg-slate-50/70 rounded-lg border border-slate-100">
                  <span className="text-xs uppercase font-bold text-slate-500 block tracking-wider">Stored Logs</span>
                  <span className="font-bold text-slate-900 text-base">{deviceInfo.logCount} <span className="text-xs font-normal text-slate-500">/ {deviceInfo.logCapacity || 'Cap'}</span></span>
                </div>
                <div className="p-3 bg-slate-50/70 rounded-lg border border-slate-100">
                  <span className="text-xs uppercase font-bold text-slate-500 block tracking-wider">MAC Address</span>
                  <span className="font-mono text-slate-700 text-sm truncate block">{deviceInfo.mac || 'N/A'}</span>
                </div>
              </div>
            )}
          </div>

          {/* Step 2: Safe Data Backup */}
          <div className="rounded-2xl border border-slate-200 bg-slate-50/60 p-6 transition hover:border-slate-300 shadow-xs">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-4">
              <div className="flex items-start gap-3.5">
                <div className="h-11 w-11 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0 font-bold text-base shadow-xs">
                  2
                </div>
                <div>
                  <h3 className="font-bold text-slate-900 text-lg">Step 2: Backup Device Data (Users &amp; Attendance)</h3>
                  <p className="text-sm text-slate-600 mt-1 font-medium">Safely saves a copy of all enrolled employees, fingerprints, and attendance logs to the database.</p>
                </div>
              </div>
              <button
                onClick={handleBackup}
                disabled={backingUp || probing}
                className="inline-flex items-center justify-center px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-sm font-bold shadow-sm transition disabled:opacity-50 shrink-0"
              >
                {backingUp ? (
                  <>
                    <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-white" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"></path>
                    </svg>
                    Saving Encrypted Backup...
                  </>
                ) : (
                  'Backup Device Data Now'
                )}
              </button>
            </div>

            {backupResult && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-3 shadow-xs animate-in fade-in duration-150">
                <div className="flex items-center justify-between">
                  <div className="flex items-center space-x-2">
                    <span className="flex h-6 w-6 items-center justify-center rounded-full bg-emerald-600 text-white text-xs font-bold">✓</span>
                    <span className="font-bold text-emerald-950 text-base">Backup Verified &amp; Stored on Server</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs sm:text-sm font-mono bg-emerald-200 text-emerald-900 px-3 py-1 rounded-full font-bold">
                      Backup #{backupResult.backupId}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3 bg-white p-4 rounded-xl border border-emerald-100 text-sm shadow-xs">
                  <div className="text-center p-3">
                    <span className="text-slate-500 block text-xs uppercase font-bold tracking-wider">Users Backed Up</span>
                    <span className="font-bold text-slate-900 text-2xl font-mono">{backupResult.stats.totalUsers}</span>
                  </div>
                  <div className="text-center p-3 border-x border-emerald-100">
                    <span className="text-slate-500 block text-xs uppercase font-bold tracking-wider">Templates Backed Up</span>
                    <span className="font-bold text-slate-900 text-2xl font-mono">{backupResult.stats.totalTemplates}</span>
                  </div>
                  <div className="text-center p-3">
                    <span className="text-slate-500 block text-xs uppercase font-bold tracking-wider">Logs Backed Up</span>
                    <span className="font-bold text-slate-900 text-2xl font-mono">{backupResult.stats.totalLogs}</span>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="border-t border-slate-200 px-6 py-4 bg-slate-50 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm text-slate-600">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
            <span className="font-medium">
              {backupResult ? 'Backup ready & verified on server' : 'Read-only diagnostics mode'}
            </span>
          </div>
          {!isInline && (
            <button
              onClick={onClose}
              className="px-5 py-2.5 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded-xl text-sm font-bold transition shadow-xs"
            >
              Close
            </button>
          )}
        </div>
      </div>
  );

  if (isInline) {
    return modalContent;
  }

  if (!mounted || typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <div className="fixed top-[44px] bottom-[24px] inset-x-0 z-[1000] flex items-center justify-center bg-black/60 p-3 sm:p-4 backdrop-blur-sm biometric-modal-font">
      {modalContent}
    </div>,
    document.body,
  );
}

