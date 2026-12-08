'use client';

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import Link from 'next/link';
import { useModal } from '@/components/ModalProvider';
import { useBiometricSync } from '@/components/BiometricSyncContext';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { getActiveCompanyId } from '@/app/utils/companyHelper';
import FindDevicePanel from '@/components/biometric/find-device/FindDevicePanel';
import {
  DEFAULT_TIMEWATCH_PATH,
  loadBiometricClientConfig,
  persistBiometricDevices,
  getBiometricStatusBadge,
  testBiometricDeviceLink,
  testBiometricMdbLink,
  formatFriendlyDeviceError,
  type BiometricDevice,
  type BiometricSyncSource,
} from '@/lib/biometric-device/client-config';

interface CompanyOption {
  pr_company_id: number | string;
  pr_company_name: string;
  pr_full_day_hours?: string | number | null;
}

interface ElectronFileDialog {
  selectFile?: (opts: {
    title: string;
    filters: { name: string; extensions: string[] }[];
  }) => Promise<string | undefined>;
}

interface SyncStats {
  totalFetched?: number;
  newInserted?: number;
  duplicatesSkipped?: number;
  attendanceUpdated?: number;
  totalOnDevice?: number;
  filtered?: number;
  synced?: number;
  totalEmployees: number;
  presentEmployees: number;
  absentEmployees: number;
  unmatchedEmployees: number;
  unmatchedIds: string[];
  unmappedUsers?: {
    deviceUserId: string;
    companyId: number;
    deviceIds: string[];
    punchDates: string[];
    punchCount: number;
    reason: string;
  }[];
  skipped?: number;
  dateRange: { from: string; to: string };
  syncDetails: { id: string; name: string; status: string; inTime?: string; outTime?: string; punches?: string }[];
  deviceUsers?: { uid: string; userId: string; name: string }[];
  deviceStatuses?: {
    ip: string;
    port: number;
    connected: boolean;
    userCount?: number;
    logCount?: number;
    error?: string;
  }[];
}

export default function BiometricSyncPage() {
  const { hasPermission, loading: permissionsLoading } = usePermissions();
  const { showAlert } = useModal();

  const canView = hasPermission('BIOMETRIC', 'view');
  const canCreate = hasPermission('BIOMETRIC', 'create');
  const canEdit = hasPermission('BIOMETRIC', 'edit');
  const canDelete = hasPermission('BIOMETRIC', 'delete');
  const canSync = canCreate;
  const canConfigure = canCreate || canEdit;

  const [devices, setDevices] = useState<BiometricDevice[]>([]);
  const [companies, setCompanies] = useState<CompanyOption[]>([]);
  const [selectedCompanyId, setSelectedCompanyId] = useState<string>(() => getActiveCompanyId() || '');
  const [fullDayHours, setFullDayHours] = useState<number | string>('');
  const todayStr = useMemo(() => {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }, []);

  const [fromDate, setFromDate] = useState(() => {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  });
  const [toDate, setToDate] = useState(() => {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  });

  const isDateInvalid = Boolean(
    (fromDate && toDate && fromDate > toDate) ||
    (fromDate && fromDate > todayStr) ||
    (toDate && toDate > todayStr)
  );

  const [discovering, setDiscovering] = useState(false);
  const [showFindDevice, setShowFindDevice] = useState(false);
  const {
    isSyncing: syncing,
    autoSyncEnabled,
    syncIntervalMinutes,
    countdown,
    lastSyncTime,
    lastSyncResult,
    toggleAutoSync,
    updateInterval,
    setPauseAutoSync,
    performSync,
    cancelActiveSync,
  } = useBiometricSync();
  const syncingRef = useRef(syncing);
  useEffect(() => {
    syncingRef.current = syncing;
  }, [syncing]);
  const [cancelling, setCancelling] = useState(false);
  const [syncResult, setSyncResult] = useState<{ message: string; stats: SyncStats } | null>(null);
  const [filterStatus, setFilterStatus] = useState<'ALL' | 'PRESENT' | 'ABSENT' | 'HALF_DAY'>('ALL');

  const [syncSource, setSyncSource] = useState<BiometricSyncSource>('device');
  const [mdbPath, setMdbPath] = useState('');
  const [mdbPassword, setMdbPassword] = useState('SSS');
  const [mdbStatus, setMdbStatus] = useState<'idle' | 'testing' | 'connected' | 'failed'>('idle');
  const [mdbMessage, setMdbMessage] = useState('');

  const [syncElapsedSec, setSyncElapsedSec] = useState(0);

  useEffect(() => {
    let timer: NodeJS.Timeout | null = null;
    if (syncing) {
      setSyncElapsedSec(0);
      timer = setInterval(() => {
        setSyncElapsedSec((s) => s + 1);
      }, 1000);
    } else {
      setSyncElapsedSec(0);
    }
    return () => {
      if (timer) clearInterval(timer);
    };
  }, [syncing]);

  const formatSyncDateDisplay = (ymd: string) => {
    const m = String(ymd || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? `${m[3]}-${m[2]}-${m[1]}` : ymd;
  };

  const getSyncStage = (secs: number) => {
    const activeDevice = devices.find((d) => d.ip);
    const formattedFrom = fromDate ? formatSyncDateDisplay(fromDate) : '';
    const formattedTo = toDate ? formatSyncDateDisplay(toDate) : '';
    const dateText = formattedFrom && formattedTo
      ? formattedFrom === formattedTo ? formattedFrom : `${formattedFrom} to ${formattedTo}`
      : formattedFrom || formattedTo || 'selected dates';

    if (secs < 1) {
      return {
        title: 'Connecting to Device',
        desc: syncSource === 'device'
          ? `Establishing network connection with ${activeDevice ? `${activeDevice.ip}:${activeDevice.port || 4370}` : '192.168.1.201:4370'}`
          : 'Connecting to TimeWatch/eSSL database',
        step: 1,
      };
    } else if (secs < 2) {
      return {
        title: 'Fetching Logs',
        desc: `Reading biometric attendance logs for ${dateText}`,
        step: 2,
      };
    } else {
      return {
        title: 'Saving Records',
        desc: 'Analyzing IN/OUT punch directions and saving attendance records',
        step: 3,
      };
    }
  };

  const syncConfigFromStorage = useCallback(() => {
    if (syncingRef.current) return;
    const cfg = loadBiometricClientConfig();
    setDevices(cfg.devices);
    setSyncSource(cfg.syncSource);
    setMdbPath(cfg.mdbPath);
    setMdbPassword(cfg.mdbPassword);
  }, []);

  useEffect(() => {
    setPauseAutoSync(showFindDevice);
  }, [showFindDevice, setPauseAutoSync]);

  useEffect(() => {
    syncConfigFromStorage();

    const toYMD = (d: Date) => {
      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
    };

    const today = new Date();
    const todayYMD = toYMD(today);
    setFromDate((prev) => prev || todayYMD);
    setToDate((prev) => prev || todayYMD);

    const fetchCompanies = async () => {
      try {
        const res = await authenticatedFetch('/api/company');
        const data = await res.json();
        if (res.ok && data.data && data.data.length > 0) {
          setCompanies(data.data);
          const activeCompId = getActiveCompanyId();
          const activeMatched = activeCompId && data.data.find((c: any) => String(c.pr_company_id) === activeCompId);
          const savedBioComp = localStorage.getItem('biometric-company-id');
          const bioMatched = savedBioComp && data.data.find((c: any) => String(c.pr_company_id) === savedBioComp);
          const targetComp = activeMatched || bioMatched || data.data[0];
          setSelectedCompanyId((prev) => prev || String(targetComp.pr_company_id));
          localStorage.setItem('biometric-company-id', String(targetComp.pr_company_id));
          if (targetComp.pr_full_day_hours && parseFloat(String(targetComp.pr_full_day_hours)) > 0) {
            setFullDayHours(parseFloat(String(targetComp.pr_full_day_hours)));
          } else {
            setFullDayHours('');
          }
        }
      } catch (err) {
        console.error('Failed to fetch companies:', err);
      }
    };
    void fetchCompanies();

    const handleStorage = () => syncConfigFromStorage();
    const handleCompanySwitched = (e: any) => {
      const newComp = e.detail;
      if (newComp) {
        const id = String(newComp.id || newComp.pr_company_id || '');
        if (id) {
          setSelectedCompanyId(id);
          localStorage.setItem('biometric-company-id', id);
        }
      }
    };
    window.addEventListener('storage', handleStorage);
    window.addEventListener('company-switched', handleCompanySwitched as EventListener);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('company-switched', handleCompanySwitched as EventListener);
    };
  }, [syncConfigFromStorage]);

  const applySyncResultToUI = useCallback(
    (data: any) => {
      if (syncSource === 'device') {
        const returnedStatuses = data?.stats?.deviceStatuses;
        setDevices((prev) =>
          prev.map((d) => {
            if (!d.ip) return d;
            const portNum = Number(d.port) || 4370;
            const match =
              returnedStatuses?.find((s: any) => s.ip === d.ip && Number(s.port) === portNum) ||
              returnedStatuses?.find((s: any) => s.ip === d.ip);
            if (match) {
              return match.connected
                ? {
                    ...d,
                    status: 'connected',
                    error: '',
                    info: {
                      ip: d.ip,
                      port: portNum,
                      userCount: match.userCount ?? d.info?.userCount,
                      logCount: match.logCount ?? d.info?.logCount,
                    },
                  }
                : {
                    ...d,
                    status: 'failed',
                    error: formatFriendlyDeviceError(match.error),
                    info: null,
                  };
            }
            return data.success
              ? { ...d, status: 'connected', error: '' }
              : { ...d, status: 'failed', error: formatFriendlyDeviceError(data.message), info: null };
          })
        );
      } else {
        if (data?.success) {
          setMdbStatus('connected');
          setMdbMessage(data.message || 'Database connected and synced');
        } else {
          setMdbStatus('failed');
          setMdbMessage(data?.message || 'Database sync failed');
        }
      }
    },
    [syncSource]
  );

  useEffect(() => {
    const onSyncCompleted = (e: Event) => {
      const detail = (e as CustomEvent<any>).detail;
      if (detail) {
        applySyncResultToUI(detail);
      }
    };
    window.addEventListener('biometric-sync-completed', onSyncCompleted);
    return () => {
      window.removeEventListener('biometric-sync-completed', onSyncCompleted);
    };
  }, [applySyncResultToUI]);

  useEffect(() => {
    if (lastSyncResult && lastSyncResult.stats) {
      applySyncResultToUI(lastSyncResult);
      if (lastSyncResult.success) {
        setSyncResult({ message: lastSyncResult.message, stats: lastSyncResult.stats });
      }
    }
  }, [lastSyncResult, applySyncResultToUI]);

  const handleCompanyChange = (newId: string) => {
    setSelectedCompanyId(newId);
    localStorage.setItem('biometric-company-id', newId);
    const comp = companies.find((c) => String(c.pr_company_id) === newId);
    if (comp && comp.pr_full_day_hours && parseFloat(String(comp.pr_full_day_hours)) > 0) {
      setFullDayHours(parseFloat(String(comp.pr_full_day_hours)));
    } else {
      setFullDayHours('');
    }
  };

  useEffect(() => {
    if (!selectedCompanyId || companies.length === 0) return;
    const comp = companies.find((c) => String(c.pr_company_id) === String(selectedCompanyId));
    if (comp && comp.pr_full_day_hours && parseFloat(String(comp.pr_full_day_hours)) > 0) {
      setFullDayHours(parseFloat(String(comp.pr_full_day_hours)));
    } else if (comp) {
      setFullDayHours('');
    }
  }, [selectedCompanyId, companies]);

  const handleFromDateChange = (val: string) => {
    setFromDate(val);
  };

  const handleToDateChange = (val: string) => {
    setToDate(val);
  };

  const handleSync = useCallback(async () => {
    if (syncing) return;
    if (!canSync) {
      await showAlert('Permission denied: You cannot perform biometric sync.', 'error');
      return;
    }
    if (!selectedCompanyId) {
      await showAlert('Please select a company', 'error');
      return;
    }
    if (fromDate && toDate && fromDate > toDate) {
      await showAlert('From Date cannot be greater than To Date. Please select a valid date range.', 'error');
      return;
    }
    if ((fromDate && fromDate > todayStr) || (toDate && toDate > todayStr)) {
      await showAlert(`Future dates cannot be selected for biometric sync. Please select on or before today (${todayStr}).`, 'error');
      return;
    }
    const hoursNum = Number(fullDayHours);
    if (!hoursNum || hoursNum <= 0) {
      await showAlert('Full Day Working Hours is not configured for this company. Please set Full Day Hours in Company settings first.', 'error');
      return;
    }

    const activeDevices = devices.filter((d) => d.ip);
    if (syncSource === 'device' && activeDevices.length === 0) {
      await showAlert('Please configure at least one device IP address.', 'error');
      return;
    }
    if (syncSource === 'essl-mdb' && !mdbPath.trim()) {
      await showAlert('Please configure the TimeWatch / eSSL database path first.', 'error');
      return;
    }

    setSyncResult(null);
    if (syncSource === 'device') {
      setDevices((prev) =>
        prev.map((d) => (d.ip ? { ...d, status: 'testing', error: '' } : d))
      );
    } else {
      setMdbStatus('testing');
    }

    const data = await performSync(false, {
      companyId: selectedCompanyId,
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
      fullDayHours: hoursNum,
    });

    if (!data) return;

    applySyncResultToUI(data);

    if (data.success && data.stats) {
      setSyncResult({ message: data.message, stats: data.stats });
    }
  }, [applySyncResultToUI, canSync, devices, fromDate, fullDayHours, mdbPath, performSync, selectedCompanyId, showAlert, syncSource, syncing, toDate]);

  const handleCancelSync = useCallback(async () => {
    if (!syncing || cancelling) return;
    setCancelling(true);
    try {
      await cancelActiveSync();
    } finally {
      setCancelling(false);
    }
  }, [cancelling, cancelActiveSync, syncing]);

  const updateDeviceConfig = useCallback((id: string, updates: Partial<BiometricDevice>) => {
    if (syncingRef.current) return;
    setDevices((prev) => {
      const next = prev.map((d) => (d.id === id ? { ...d, ...updates } : d));
      persistBiometricDevices(next);
      return next;
    });
  }, []);

  const updateDeviceStatus = useCallback((id: string, updates: Partial<BiometricDevice>) => {
    if (syncingRef.current) return;
    setDevices((prev) => prev.map((d) => (d.id === id ? { ...d, ...updates } : d)));
  }, []);

  const addDevice = () => {
    if (!canConfigure || syncingRef.current) return;
    setDevices((prev) => {
      const next: BiometricDevice[] = [
        ...prev,
        { id: crypto.randomUUID(), ip: '', port: 4370, commKey: 0, status: 'idle', error: '', info: null },
      ];
      persistBiometricDevices(next);
      return next;
    });
  };

  const testConnection = useCallback(async (device: BiometricDevice) => {
    if (syncingRef.current) return;
    updateDeviceStatus(device.id, { status: 'testing', error: '', info: null });
    const result = await testBiometricDeviceLink(device);
    updateDeviceStatus(device.id, result);
  }, [updateDeviceStatus]);

  const testAllConnections = useCallback(async () => {
    if (syncingRef.current) return;
    await Promise.all(devices.filter((d) => d.ip).map((d) => testConnection(d)));
  }, [devices, testConnection]);

  // Auto-verify configured devices on mount so they immediately show 'Connected'
  const autoVerifiedRef = useRef(false);
  useEffect(() => {
    if (!autoVerifiedRef.current && devices.length > 0) {
      const readyDevs = devices.filter((d) => d.ip && (d.status === 'idle' || !d.info));
      if (readyDevs.length > 0) {
        autoVerifiedRef.current = true;
        readyDevs.forEach((d) => void testConnection(d));
      }
    }
  }, [devices, testConnection]);

  const addDiscoveredDevice = (ip: string, port: number, commKey: number) => {
    if (syncingRef.current) return;
    if (!canConfigure) {
      void showAlert('You do not have permission to add biometric devices.', 'error');
      return;
    }
    if (devices.some((d) => d.ip === ip && Number(d.port) === port)) {
      void showAlert(`${ip}:${port} is already in the configured device list.`, 'info');
      return;
    }
    const newDev: BiometricDevice = {
      id: crypto.randomUUID(),
      ip,
      port,
      commKey,
      status: 'testing',
      error: '',
      info: null,
    };
    setDevices((prev) => {
      const next: BiometricDevice[] = [
        ...prev,
        newDev,
      ];
      persistBiometricDevices(next);
      return next;
    });
    void showAlert(`${ip}:${port} added to the configured device list.`, 'success');
    void testConnection(newDev);
  };
  const removeDevice = (id: string) => {
    if (!canDelete || syncingRef.current) return;
    setDevices((prev) => {
      const next = prev.filter((d) => d.id !== id);
      persistBiometricDevices(next);
      return next;
    });
  };

  const changeSyncSource = (next: BiometricSyncSource) => {
    if (!canConfigure || syncingRef.current) return;
    setSyncSource(next);
    localStorage.setItem('biometric-sync-source', next);
  };

  const changeMdbPath = (next: string) => {
    if (!canConfigure || syncingRef.current) return;
    setMdbPath(next);
    localStorage.setItem('biometric-mdb-path', next);
    setMdbStatus('idle');
    setMdbMessage('');
  };

  const changeMdbPassword = (next: string) => {
    if (!canConfigure || syncingRef.current) return;
    setMdbPassword(next);
    localStorage.setItem('biometric-mdb-password', next);
    setMdbStatus('idle');
    setMdbMessage('');
  };

  const setPreset = (type: 'timewatch' | 'essl') => {
    if (!canConfigure || syncingRef.current) return;
    if (type === 'timewatch') {
      changeMdbPath(DEFAULT_TIMEWATCH_PATH);
      changeMdbPassword('SSS');
    } else {
      changeMdbPath('');
      changeMdbPassword('');
    }
  };

  const handleBrowseFile = async () => {
    if (!canConfigure || syncingRef.current) return;
    try {
      const win = window as unknown as {
        electronAPI?: ElectronFileDialog;
        electron?: ElectronFileDialog;
      };
      const electron = win.electronAPI || win.electron;
      if (electron?.selectFile) {
        const filePath = await electron.selectFile({
          title: 'Select TimeWatch or eSSL Database File',
          filters: [
            { name: 'Access Database (*.mdb;*.accdb)', extensions: ['mdb', 'accdb'] },
            { name: 'All Files (*.*)', extensions: ['*'] },
          ],
        });
        if (filePath) {
          changeMdbPath(filePath);
          const lowerPath = String(filePath).toLowerCase();
          if (lowerPath.includes('timewatch')) {
            changeMdbPassword('SSS');
          } else if (lowerPath.includes('etimetracklite')) {
            changeMdbPassword('');
          }
        }
      } else {
        const fileInput = document.getElementById('biometric-mdb-file-input') as HTMLInputElement;
        if (fileInput) fileInput.click();
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes('No handler registered')) {
        void showAlert(
          'Please completely close and restart the Pay+ desktop app so the file picker update takes effect.',
          'info'
        );
        return;
      }
      console.error('File browse error:', e);
    }
  };

  const testMdbConnection = async () => {
    if (syncingRef.current) return;
    setMdbStatus('testing');
    setMdbMessage('');
    const result = await testBiometricMdbLink(mdbPath, mdbPassword);
    setMdbStatus(result.status);
    setMdbMessage(result.message);
  };

  const discoverDevice = async () => {
    if (!canConfigure || syncingRef.current) return;
    setDiscovering(true);
    try {
      const res = await authenticatedFetch('/api/biometric-sync/discover');
      const data = await res.json();
      if (data.success && data.devices && data.devices.length > 0) {
        const toVerify: BiometricDevice[] = [];
        setDevices((prev) => {
          const next = [...prev];
          data.devices.forEach((ip: string) => {
            const existing = next.find((d) => d.ip === ip);
            if (!existing) {
              const dev: BiometricDevice = {
                id: crypto.randomUUID(),
                ip,
                port: 4370,
                commKey: 0,
                status: 'testing',
                error: '',
                info: null,
              };
              next.push(dev);
              toVerify.push(dev);
            } else {
              toVerify.push(existing);
            }
          });
          persistBiometricDevices(next);
          return next;
        });
        void showAlert(`Found ${data.devices.length} device(s): ${data.devices.join(', ')}`, 'success');
        toVerify.forEach((d) => void testConnection(d));
      } else {
        void showAlert(data.message || 'No devices found on the local network.', 'info');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Network error';
      void showAlert('Discovery failed: ' + msg, 'error');
    } finally {
      setDiscovering(false);
    }
  };

  if (permissionsLoading) {
    return (
      <div className="min-h-screen bg-white p-8 flex items-center justify-center">
        <div className="text-sm text-gray-500">Loading permissions...</div>
      </div>
    );
  }
 
  if (!canView) {
    return (
      <div className="min-h-screen bg-white p-4 md:p-8 flex items-center justify-center">
        <div className="max-w-md w-full text-center">
          <div className="bg-red-50 p-8 rounded-3xl border border-red-100 shadow-sm">
            <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
              <svg className="w-8 h-8 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
              </svg>
            </div>
            <h2 className="text-2xl font-bold text-gray-900 mb-2">Access Denied</h2>
            <p className="text-gray-600">You don&apos;t have permission to use Biometric Sync tools.</p>
          </div>
        </div>
      </div>
    );
  }

  const mdbBadge = getBiometricStatusBadge(mdbStatus);
  const normalizedMdbPath = mdbPath.trim().toLowerCase();
  const activePreset: 'timewatch' | 'essl' | null =
    normalizedMdbPath === DEFAULT_TIMEWATCH_PATH.toLowerCase()
      ? 'timewatch'
      : normalizedMdbPath.includes('etimetracklite')
        ? 'essl'
        : null;

  return (
    <div className="p-6 w-full">
      {/* Page Header */}
      <div className="mb-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex items-center gap-3 mb-1">
            <div className="p-2.5 bg-gradient-to-br from-blue-500 to-violet-600 rounded-xl shadow-lg shadow-blue-500/20">
              <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
                <path d="M12 11c0 3.517-1.009 6.799-2.753 9.571m-3.44-2.04l.054-.09A13.916 13.916 0 008 11a4 4 0 118 0c0 1.017-.07 2.019-.203 3m-2.118 6.844A21.88 21.88 0 0015.171 17m3.839 1.132c.645-2.266.99-4.659.99-7.132A8 8 0 008 4.07M3 15.364c.64-1.319 1-2.8 1-4.364 0-1.457.39-2.823 1.07-4" />
              </svg>
            </div>
            <div>
              <h1 className="text-2xl font-bold text-gray-900">Biometric Sync</h1>
              <p className="text-lg text-black-400">Connect biometric devices and sync attendance logs</p>
            </div>
          </div>
          {lastSyncTime && (
            <div className="flex items-center gap-1.5 mt-2 text-lg text-black-400 ml-14">
              Last synced: {lastSyncTime}
            </div>
          )}
        </div>

        {!canConfigure && !canSync && (
          <span className="px-3 py-1 bg-gray-100 text-gray-600 rounded-lg text-xs font-semibold border border-gray-200 self-start sm:self-auto">
            READ ONLY
          </span>
        )}
      </div>

      {/* Top Navigation Tabs (Modern Clean Underline Tabs) */}
      <div className="border-b border-gray-200 mb-6">
        <nav className="-mb-px flex space-x-8" aria-label="Tabs">
          <button
            type="button"
            className="border-b-2 border-blue-600 text-blue-600 py-3.5 px-1 text-sm font-bold flex items-center gap-2.5 transition-all cursor-default"
          >
            <svg className="w-4 h-4 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            <span>Attendance Sync</span>
          </button>

          <Link
            href="/biometric-device-management"
            className="border-b-2 border-transparent text-gray-500 hover:text-gray-900 hover:border-gray-300 py-3.5 px-1 text-sm font-medium flex items-center gap-2.5 transition-all group"
            title="Switch to Device Tools"
          >
            <svg className="w-4 h-4 text-gray-400 group-hover:text-gray-600 transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
            <span>Device Tools</span>
          </Link>
        </nav>
      </div>

      {/* Main Card */}
      <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-6 mb-5">
        {syncing && (
          <div className="mb-5 p-4 rounded-2xl bg-gradient-to-r from-indigo-50 via-purple-50 to-blue-50 border border-indigo-200/80 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-in fade-in duration-300">
            <div className="flex items-center gap-3">
              <div className="relative flex items-center justify-center shrink-0">
                <span className="absolute w-7 h-7 rounded-full bg-indigo-500/20 animate-ping" />
                <span className="relative w-7 h-7 rounded-lg bg-indigo-600 text-white flex items-center justify-center shadow-xs">
                  <svg className="w-4 h-4 animate-spin" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24">
                    <path d="M21 12a9 9 0 11-6.219-8.56" />
                  </svg>
                </span>
              </div>
              <div>
                <div className="text-xs font-bold text-indigo-950 flex flex-wrap items-center gap-2">
                  <span>{getSyncStage(syncElapsedSec).title}</span>
                </div>
                <div className="text-[11px] text-indigo-700/80 mt-0.5">
                  {getSyncStage(syncElapsedSec).desc}
                </div>
              </div>
            </div>
            {canSync && (
              <button
                type="button"
                onClick={handleCancelSync}
                disabled={cancelling}
                className="self-end sm:self-center px-3 py-1.5 rounded-lg text-xs font-bold border border-rose-200 bg-white hover:bg-rose-50 text-rose-600 transition-colors flex items-center gap-1.5 shadow-2xs shrink-0 disabled:opacity-50"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
                {cancelling ? 'Cancelling...' : 'Cancel Sync'}
              </button>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Left: Biometric Source & Device Configuration */}
          <div className="lg:border-r lg:border-gray-100 lg:pr-6">
            <div className="mb-4">
              <label className="block text-lg font-semibold text-black-400 mb-1.5">Attendance Source</label>
              <div className="grid grid-cols-2 gap-2">
                {([
                  { key: 'essl-mdb', label: 'TimeWatch / eSSL Database', hint: 'Read punches from TimeWatch (.mdb) or eSSL eTimeTrackLite' },
                  { key: 'device', label: 'Direct Device', hint: 'Connect to the biometric machine over the network' },
                ] as const).map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    disabled={!canConfigure || syncing}
                    onClick={() => changeSyncSource(opt.key)}
                    title={opt.hint}
                    className={`px-3 py-2 rounded-lg text-xs font-bold border transition-all text-left disabled:opacity-60 disabled:cursor-not-allowed ${
                      syncSource === opt.key
                        ? 'bg-blue-50 text-blue-700 border-blue-300'
                        : 'bg-white text-gray-600 border-gray-200 hover:border-blue-200'
                    }`}
                  >
                    <div>{opt.label}</div>
                    <div className="text-[10px] font-normal text-gray-400 mt-0.5">{opt.hint}</div>
                  </button>
                ))}
              </div>
            </div>

            {syncSource === 'essl-mdb' ? (
              <div>
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-sm font-bold text-gray-900 flex items-center gap-2">
                    <svg className="w-4 h-4 text-blue-600" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                      <ellipse cx="12" cy="5" rx="9" ry="3" />
                      <path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" />
                      <path d="M3 12c0 1.66 4 3 9 3s9-1.34 9-3" />
                    </svg>
                    TimeWatch / eSSL Database (.mdb)
                  </h2>
                  {canConfigure && (
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] text-gray-400 font-medium">Presets:</span>
                      {([
                        { key: 'timewatch', label: 'TimeWatch' },
                        { key: 'essl', label: 'eSSL' },
                      ] as const).map((preset) => {
                        const isActive = activePreset === preset.key;
                        return (
                          <button
                            key={preset.key}
                            type="button"
                            disabled={syncing}
                            aria-pressed={isActive}
                            onClick={() => setPreset(preset.key)}
                            className={`text-[10px] border px-2 py-0.5 rounded font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                              isActive
                                ? 'bg-blue-50 text-blue-700 hover:bg-blue-100 border-blue-200'
                                : 'bg-gray-50 text-gray-700 hover:bg-gray-100 border-gray-200'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="p-4 bg-gray-50 border border-gray-200 rounded-xl space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className={`w-2 h-2 rounded-full ${mdbBadge.dot} ${mdbStatus === 'testing' ? 'animate-pulse' : ''}`} />
                      <span className={`text-[10px] font-bold uppercase tracking-wider ${mdbBadge.text}`}>
                        {mdbBadge.label}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={testMdbConnection}
                      disabled={mdbStatus === 'testing' || syncing}
                      className="text-[10px] bg-white border border-gray-200 px-2.5 py-1 rounded-md hover:bg-gray-100 font-semibold shadow-xs disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                    >
                      {mdbStatus === 'testing' ? 'Testing' : 'Test Link'}
                    </button>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">Database File (.mdb)</label>
                      {canConfigure && (
                        <>
                          <button
                            type="button"
                            disabled={syncing}
                            onClick={handleBrowseFile}
                            className="text-[10px] text-blue-600 hover:text-blue-800 font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            <svg className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                              <path d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
                            </svg>
                            Browse
                          </button>
                          <input
                            id="biometric-mdb-file-input"
                            type="file"
                            accept=".mdb,.accdb"
                            disabled={syncing}
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0] as (File & { path?: string }) | undefined;
                              if (file?.path) {
                                changeMdbPath(file.path);
                              }
                            }}
                          />
                        </>
                      )}
                    </div>
                    <input
                      type="text"
                      value={mdbPath}
                      disabled={!canConfigure || syncing}
                      onChange={(e) => changeMdbPath(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-white border border-gray-200 rounded-lg text-xs font-mono text-gray-900 focus:ring-1 focus:ring-blue-500 outline-none disabled:bg-gray-100 disabled:text-gray-500 disabled:cursor-not-allowed"
                      placeholder="Browse or enter .mdb database file path"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-gray-500 uppercase tracking-wider mb-1">
                      Database Password
                      <span className="font-normal text-gray-400 lowercase ml-1">(&apos;SSS&apos; for TimeWatch, blank for eSSL)</span>
                    </label>
                    <input
                      type="password"
                      value={mdbPassword}
                      disabled={!canConfigure || syncing}
                      onChange={(e) => changeMdbPassword(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-white border border-gray-200 rounded-lg text-xs font-mono text-gray-900 focus:ring-1 focus:ring-blue-500 outline-none disabled:bg-gray-100 disabled:text-gray-500 disabled:cursor-not-allowed"
                      placeholder="Database password"
                    />
                  </div>

                  {mdbMessage && (
                    <div
                      className={`text-[11px] p-2.5 rounded-lg border font-medium ${
                        mdbStatus === 'failed'
                          ? 'text-red-700 bg-red-50 border-red-200'
                          : 'text-emerald-700 bg-emerald-50 border-emerald-200'
                      }`}
                    >
                      <div className="flex items-start gap-1.5">
                        <span className="mt-0.5">{mdbStatus === 'failed' ? '⚠️' : '✓'}</span>
                        <span>{mdbMessage}</span>
                      </div>
                    </div>
                  )}
                </div>

                <div className="mt-3 p-3 bg-amber-50 border border-amber-200 rounded-xl">
                  <div className="text-[11px] font-bold text-amber-800">Keep Attendance Downloader running</div>
                  <p className="text-[10px] text-amber-700 mt-1">
                    Punches arrive in this Access database whenever your attendance software
                    (e.g. TimeWatch iAS or eSSL Online Logs Downloader) is active on this PC.
                    Pay+ synchronizes directly from this database.
                  </p>
                </div>
              </div>
            ) : (
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <h2 className="text-lg font-bold text-gray-900 flex items-center gap-2">
                    <svg className="w-4 h-4 text-blue-600" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                      <rect x="2" y="3" width="20" height="14" rx="2" /><path d="M8 21h8m-4-4v4" />
                    </svg>
                    Configured Devices ({devices.length})
                  </h2>
                  {canConfigure && (
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={discoverDevice}
                        disabled={discovering || syncing}
                        className="text-lg text-blue-600 hover:text-blue-700 font-bold disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {discovering ? 'Searching...' : 'Find New'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowFindDevice(true)}
                        disabled={syncing}
                        className="text-lg text-violet-600 hover:text-violet-700 font-bold disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        Find Device
                      </button>
                      <button
                        type="button"
                        onClick={addDevice}
                        disabled={syncing}
                        className="text-lg text-green-600 hover:text-green-700 font-bold disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        + Add Device
                      </button>
                    </div>
                  )}
                </div>

                <div className="space-y-3 max-h-[360px] overflow-y-auto pr-1 custom-scrollbar">
                  {devices.length === 0 && (
                    <div className="text-center py-8 bg-gray-50 rounded-xl border border-dashed border-gray-300 text-gray-500 text-xs">
                      No biometric devices configured.
                      {canConfigure && ' Click "+ Add Device" or "Find Device" above to add one.'}
                    </div>
                  )}
                  {devices.map((device) => {
                    const badge = getBiometricStatusBadge(device.status);
                    return (
                      <div key={device.id} className="p-3.5 bg-gray-50 border border-gray-200 rounded-xl relative group">
                        {canDelete && (
                          <button
                            type="button"
                            disabled={syncing}
                            onClick={() => removeDevice(device.id)}
                            title="Remove device"
                            className="mt-1 mr-1 float-right w-5 h-5 bg-white border border-gray-200 text-red-500 rounded-full flex items-center justify-center opacity-70 hover:opacity-100 transition-opacity shadow-xs hover:bg-red-50 disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            ×
                          </button>
                        )}

                        <div className="flex items-center justify-between mb-2 pr-6">
                          <div className="flex items-center gap-2">
                            <span className={`w-2 h-2 rounded-full ${badge.dot} ${device.status === 'testing' ? 'animate-pulse' : ''}`} />
                            <span className={`text-[10px] font-bold uppercase tracking-wider ${badge.text}`}>
                              {badge.label}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => testConnection(device)}
                            disabled={device.status === 'testing' || syncing}
                            className="text-[10px] bg-white border border-gray-200 px-2 py-1 rounded-md hover:bg-gray-100 font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            {device.status === 'testing' ? 'Testing...' : 'Test Link'}
                          </button>
                        </div>

                        <div className="mb-2">
                          <label className="block text-[10px] font-bold text-gray-400 uppercase mb-0.5">
                            Device Name (Optional)
                          </label>
                          <input
                            type="text"
                            value={device.name ?? ''}
                            disabled={!canConfigure || syncing}
                            onChange={(e) => updateDeviceConfig(device.id, { name: e.target.value })}
                            className="w-full px-2 py-1.5 bg-white border border-gray-200 rounded text-xs text-gray-900 focus:ring-1 focus:ring-blue-500 outline-none disabled:bg-gray-100 disabled:text-gray-500 disabled:cursor-not-allowed"
                            placeholder="e.g. Main Gate, Unit 2"
                            maxLength={60}
                          />
                        </div>

                        <div className="flex gap-2 mb-1">
                          <div className="flex-1">
                            <label className="block text-[10px] font-bold text-gray-400 uppercase mb-0.5">IP Address</label>
                            <input
                              type="text"
                              value={device.ip}
                              disabled={!canConfigure || syncing}
                              onChange={(e) => updateDeviceConfig(device.id, { ip: e.target.value, status: 'idle', error: '', info: null })}
                              className="w-full px-2 py-1.5 bg-white border border-gray-200 rounded text-xs font-mono text-gray-900 focus:ring-1 focus:ring-blue-500 outline-none disabled:bg-gray-100 disabled:text-gray-500 disabled:cursor-not-allowed"
                              placeholder="192.168.1.X"
                            />
                          </div>
                          <div className="w-16">
                            <label className="block text-[10px] font-bold text-gray-400 uppercase mb-0.5">Port</label>
                            <input
                              type="number"
                              value={device.port}
                              disabled={!canConfigure || syncing}
                              onChange={(e) => updateDeviceConfig(device.id, { port: Number(e.target.value), status: 'idle', error: '', info: null })}
                              className="w-full px-2 py-1.5 bg-white border border-gray-200 rounded text-xs font-mono text-gray-900 focus:ring-1 focus:ring-blue-500 outline-none disabled:bg-gray-100 disabled:text-gray-500 disabled:cursor-not-allowed"
                            />
                          </div>
                          <div className="w-20">
                            <label className="block text-[10px] font-bold text-gray-400 uppercase mb-0.5">Comm Key</label>
                            <input
                              type="number"
                              value={device.commKey ?? 0}
                              disabled={!canConfigure || syncing}
                              onChange={(e) => updateDeviceConfig(device.id, { commKey: Number(e.target.value), status: 'idle', error: '', info: null })}
                              className="w-full px-2 py-1.5 bg-white border border-gray-200 rounded text-xs font-mono text-gray-900 focus:ring-1 focus:ring-blue-500 outline-none disabled:bg-gray-100 disabled:text-gray-500 disabled:cursor-not-allowed"
                              placeholder="0"
                            />
                          </div>
                        </div>

                        {device.error && (
                          <div className="text-[10px] text-red-600 mt-1.5 bg-red-50 p-1.5 rounded">
                            {device.error}
                          </div>
                        )}

                        {device.info && device.status === 'connected' && (
                          <div className="mt-2 flex gap-4 pt-2 border-t border-gray-200/50">
                            <div className="flex flex-col">
                              <span className="text-[9px] text-gray-400 font-bold uppercase">Users</span>
                              <span className="text-xs font-bold text-gray-700">{device.info.userCount ?? '-'}</span>
                            </div>
                            <div className="flex flex-col">
                              <span className="text-[9px] text-gray-400 font-bold uppercase">Logs</span>
                              <span className="text-xs font-bold text-gray-700">{device.info.logCount ?? '-'}</span>
                            </div>
                            {device.info.note && (
                              <div className="flex flex-col">
                                <span className="text-[9px] text-gray-400 font-bold uppercase">Device</span>
                                <span className="text-[10px] text-gray-500 italic">{device.info.note}</span>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {devices.length > 0 && (
                  <button
                    type="button"
                    disabled={syncing}
                    onClick={testAllConnections}
                    className="w-full mt-3 py-2 border border-blue-200 text-blue-600 rounded-lg text-xs font-bold hover:bg-blue-50 transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                      <path d="M5 12.55a11 11 0 0114.08 0M1.42 9a16 16 0 0121.16 0M12 20h.01M8.53 16.11a6 6 0 016.95 0" />
                    </svg>
                    Verify All Connections
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Right: Sync Settings */}
          <div>
            <h2 className="text-lg font-bold text-gray-900 flex items-center gap-2 mb-4">
              <svg className="w-4 h-4 text-violet-600" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                <path d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
              Sync Settings
            </h2>

            {/* Company & Full Day Hours */}
            <div className="grid grid-cols-2 gap-3 mb-3">
              <div>
                <label className="block text-xs font-semibold text-gray-600 mb-1">Company</label>
                <select
                  value={selectedCompanyId}
                  disabled={syncing}
                  onChange={(e) => handleCompanyChange(e.target.value)}
                  style={{ color: '#111827', backgroundColor: syncing ? '#f3f4f6' : '#f9fafb' }}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {companies.length === 0 && <option value="">Loading...</option>}
                  {companies.map((c) => (
                    <option key={c.pr_company_id} value={c.pr_company_id} style={{ color: '#111827', backgroundColor: '#ffffff' }}>
                      {c.pr_company_name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-600 mb-1">
                  Full Day Hours <span className="text-gray-400 font-normal">(from Company Master)</span>
                </label>
                <input
                  type="text"
                  value={fullDayHours !== '' ? String(fullDayHours) : 'Not configured'}
                  readOnly={true}
                  disabled={syncing}
                  placeholder="Set in Company form"
                  style={{ color: fullDayHours ? '#111827' : '#ef4444', backgroundColor: '#f3f4f6' }}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm cursor-not-allowed outline-none font-semibold"
                />
              </div>
            </div>

            {/* Date Range */}
            <div className="mb-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-semibold text-gray-600">From Date</label>
                  </div>
                  <input
                    type="date"
                    value={fromDate}
                    max={todayStr}
                    disabled={syncing}
                    onChange={(e) => handleFromDateChange(e.target.value)}
                    style={{ color: '#111827', backgroundColor: syncing ? '#f3f4f6' : '#f9fafb' }}
                    className={`w-full px-3 py-2 border rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none disabled:opacity-60 disabled:cursor-not-allowed ${
                      isDateInvalid ? 'border-red-400 bg-red-50/30' : 'border-gray-300'
                    }`}
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-semibold text-gray-600">To Date</label>
                  </div>
                  <input
                    type="date"
                    value={toDate}
                    min={fromDate || undefined}
                    max={todayStr}
                    disabled={syncing}
                    onChange={(e) => handleToDateChange(e.target.value)}
                    style={{ color: '#111827', backgroundColor: syncing ? '#f3f4f6' : '#f9fafb' }}
                    className={`w-full px-3 py-2 border rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none disabled:opacity-60 disabled:cursor-not-allowed ${
                      isDateInvalid ? 'border-red-400 bg-red-50/30' : 'border-gray-300'
                    }`}
                  />
                </div>
              </div>
              {fromDate && toDate && fromDate > toDate && (
                <div className="mt-1.5 flex items-center gap-1.5 text-xs text-red-600 bg-red-50 border border-red-200 px-2.5 py-1 rounded-lg">
                  <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                  <span>From Date cannot be greater than To Date.</span>
                </div>
              )}
              {((fromDate && fromDate > todayStr) || (toDate && toDate > todayStr)) && (
                <div className="mt-1.5 flex items-center gap-1.5 text-xs text-red-600 bg-red-50 border border-red-200 px-2.5 py-1 rounded-lg">
                  <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                  <span>Future dates cannot be selected. Biometric punches only exist up to today ({todayStr}).</span>
                </div>
              )}
            </div>

            {/* Auto Sync Toggle */}
            <div className="mb-4 p-3 bg-gray-50 border border-gray-200 rounded-xl flex items-center justify-between">
              <div>
                <div className="text-lg font-bold text-gray-900">Auto Synchronization</div>
                <div className="text-[12px] text-gray-500">
                  {autoSyncEnabled ? `Syncing every ${syncIntervalMinutes}m` : 'Manually sync records'}
                </div>
              </div>
              <div className="flex items-center gap-3">
                {autoSyncEnabled && countdown !== null && (
                  <div className="text-[10px] font-mono text-blue-600 bg-blue-50 px-2 py-0.5 rounded-full border border-blue-100">
                    Next: {Math.floor(countdown / 60)}:{(countdown % 60).toString().padStart(2, '0')}
                  </div>
                )}
                <button
                  type="button"
                  disabled={!canSync || syncing}
                  onClick={() => toggleAutoSync(!autoSyncEnabled)}
                  className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus:outline-none disabled:opacity-50 disabled:cursor-not-allowed ${autoSyncEnabled ? 'bg-blue-600' : 'bg-gray-300'}`}
                >
                  <span className={`inline-block h-3 w-3 transform rounded-full bg-white transition-transform ${autoSyncEnabled ? 'translate-x-5' : 'translate-x-1'}`} />
                </button>
              </div>
            </div>

            {autoSyncEnabled && (
              <div className="mb-4">
                <label className="block text-xs font-semibold text-gray-600 mb-1.5">Sync Interval (Minutes)</label>
                <div className="flex gap-2">
                  {[1, 10, 30, 60].map((mins) => (
                    <button
                      key={mins}
                      type="button"
                      disabled={!canSync || syncing}
                      onClick={() => updateInterval(mins)}
                      className={`flex-1 py-1.5 text-[10px] font-bold rounded-lg border transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
                        syncIntervalMinutes === mins
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white text-gray-600 border-gray-200 hover:border-blue-300'
                      }`}
                    >
                      {mins}m
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Sync & Cancel Buttons */}
            {canSync ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleSync()}
                  disabled={syncing || !selectedCompanyId || isDateInvalid}
                  className={`flex-1 py-2.5 rounded-lg text-sm font-bold transition-all flex items-center justify-center gap-2 ${
                    syncing
                      ? 'bg-violet-50 text-violet-700 border border-violet-200'
                      : 'bg-gradient-to-r from-violet-600 to-purple-600 text-white hover:from-violet-700 hover:to-purple-700 shadow-sm hover:shadow-md'
                  } disabled:opacity-50`}
                >
                  {syncing ? (
                    <><svg className="w-4 h-4 animate-spin" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"><path d="M21 12a9 9 0 11-6.219-8.56" /></svg>{cancelling ? 'Cancelling...' : 'Syncing...'}</>
                  ) : (
                    <><svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"><path d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>Sync Attendance Now</>
                  )}
                </button>
                {syncing && (
                  <button
                    type="button"
                    onClick={handleCancelSync}
                    disabled={cancelling}
                    className="px-4 py-2.5 rounded-lg text-sm font-bold bg-red-600 text-white hover:bg-red-700 transition-all flex items-center justify-center gap-1.5 shadow-sm disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                    {cancelling ? 'Cancelling...' : 'Cancel Sync'}
                  </button>
                )}
              </div>
            ) : (
              <div className="w-full py-2.5 px-3 rounded-lg text-xs font-semibold bg-gray-100 text-gray-600 border border-gray-200 text-center">
                READ ONLY — Create permission required to run sync
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Sync Results */}
      {syncResult && (
        <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-6">
          <div className="p-3 bg-green-50 border border-green-200 rounded-xl mb-4 flex items-center gap-2">
            <svg className="w-5 h-5 text-green-600 flex-shrink-0" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <span className="text-sm font-semibold text-green-800">{syncResult.message}</span>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 mb-4">
            {[
              { label: 'Total Records Fetched', value: syncResult.stats.totalFetched ?? syncResult.stats.totalOnDevice ?? 0, bg: 'bg-blue-50', border: 'border-blue-100' },
              { label: 'New Records Inserted', value: syncResult.stats.newInserted ?? syncResult.stats.synced ?? 0, bg: 'bg-emerald-50', border: 'border-emerald-100' },
              { label: 'Duplicates Skipped', value: syncResult.stats.duplicatesSkipped ?? syncResult.stats.skipped ?? 0, bg: 'bg-amber-50', border: 'border-amber-100' },
              { label: 'Attendance Updated', value: syncResult.stats.attendanceUpdated ?? syncResult.stats.synced ?? 0, bg: 'bg-violet-50', border: 'border-violet-100' },
              { label: 'Present Employees', value: syncResult.stats.presentEmployees, bg: 'bg-green-50', border: 'border-green-100' },
              { label: 'Absent / Missing Check-out', value: syncResult.stats.absentEmployees, bg: 'bg-rose-50', border: 'border-rose-100' },
            ].map((s) => (
              <div key={s.label} className={`p-3 rounded-xl ${s.bg} border ${s.border}`}>
                <div className="text-[10px] font-semibold text-gray-500 uppercase tracking-wider mb-1">{s.label}</div>
                <div className="text-xl font-bold font-mono text-gray-800">{s.value}</div>
              </div>
            ))}
          </div>

          {syncResult.stats.syncDetails && (
            <div className="mt-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-sm font-bold text-gray-900">Attendance Details</h3>
                <div className="flex gap-1 p-1 bg-gray-100 rounded-lg">
                  {(['ALL', 'PRESENT', 'ABSENT', 'HALF_DAY'] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setFilterStatus(st)}
                      className={`px-3 py-1 text-[10px] font-bold rounded-md transition-all ${
                        filterStatus === st ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              </div>

              <div className="border border-gray-200 rounded-xl overflow-hidden">
                <div className="max-h-[300px] overflow-y-auto">
                  <table className="w-full text-left border-collapse">
                    <thead className="bg-gray-50 sticky top-0 z-10">
                      <tr>
                        <th className="px-4 py-2 text-[10px] font-bold text-gray-500 uppercase">Employee</th>
                        <th className="px-4 py-2 text-[10px] font-bold text-gray-500 uppercase">Check In</th>
                        <th className="px-4 py-2 text-[10px] font-bold text-gray-500 uppercase">Check Out</th>
                        <th className="px-4 py-2 text-[10px] font-bold text-gray-500 uppercase">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {syncResult.stats.syncDetails
                        .filter((d) => filterStatus === 'ALL' || d.status === filterStatus)
                        .map((emp, idx) => (
                          <tr key={idx} className="hover:bg-gray-50 transition-colors">
                            <td className="px-4 py-2.5 text-xs font-medium text-gray-900">
                              <div>{emp.name}</div>
                              <div className="text-[10px] text-gray-400 font-mono">ID: {emp.id}</div>
                            </td>
                              <td className="px-4 py-2.5 text-xs font-mono">
                              {!emp.inTime && emp.outTime ? (
                                <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold bg-pink-100 text-pink-700 border border-pink-200">
                                  Missing Check-in
                                </span>
                              ) : (
                                <span className="text-gray-800">{emp.inTime || '-'}</span>
                              )}
                            </td>
                            <td className="px-4 py-2.5 text-xs font-mono">
                              {emp.inTime && !emp.outTime ? (
                                <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold bg-pink-100 text-pink-700 border border-pink-200">
                                  Missing Check-out
                                </span>
                              ) : (
                                <span className="text-gray-800">{emp.outTime || '-'}</span>
                              )}
                            </td>
                            <td className="px-4 py-2.5">
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                  emp.status === 'PRESENT'
                                    ? 'bg-green-100 text-green-700'
                                    : emp.status === 'ABSENT'
                                      ? 'bg-red-100 text-red-700'
                                      : 'bg-amber-100 text-amber-700'
                                }`}
                              >
                                {emp.status}
                              </span>
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {syncResult.stats.unmatchedEmployees > 0 && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl mt-4">
              <div className="text-sm font-bold text-amber-800">
                ⚠️ {syncResult.stats.unmatchedEmployees} unmapped device UserId(s) skipped
              </div>
              <p className="text-xs text-amber-700 mt-1">
                Device UserIds not mapped in this company: [{syncResult.stats.unmatchedIds.join(', ')}]. Map these employees manually in Biometric Mapping and re-sync.
              </p>
              {Array.isArray(syncResult.stats.unmappedUsers) && syncResult.stats.unmappedUsers.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {syncResult.stats.unmappedUsers.map((u) => (
                    <span
                      key={u.deviceUserId}
                      className="inline-flex items-center px-2 py-0.5 rounded bg-amber-100 text-amber-900 text-[11px] font-medium"
                    >
                      UserId {u.deviceUserId} ({u.punchCount} punch{u.punchCount === 1 ? '' : 'es'}, {u.punchDates.join(', ')})
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {showFindDevice && (
        <FindDevicePanel
          companies={companies}
          initialCompanyId={selectedCompanyId}
          canImport={canCreate}
          onAddDevice={addDiscoveredDevice}
          onClose={() => setShowFindDevice(false)}
        />
      )}

      {/* Active Syncing High-Tech Animated Modal Overlay */}
      {syncing && (() => {
        const stage = getSyncStage(syncElapsedSec);
        const progressPercent =
          stage.step === 1
            ? 28
            : stage.step === 2
            ? 64
            : Math.min(98, 76 + Math.min(22, (syncElapsedSec - 2) * 5));
        const activeDevice = devices.find((d) => d.ip);
        const formatElapsed = (sec: number) => {
          const m = Math.floor(sec / 60);
          const s = sec % 60;
          return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
        };
        const formattedFrom = fromDate ? formatSyncDateDisplay(fromDate) : '';
        const formattedTo = toDate ? formatSyncDateDisplay(toDate) : '';
        const dateText =
          formattedFrom && formattedTo
            ? formattedFrom === formattedTo
              ? formattedFrom
              : `${formattedFrom} to ${formattedTo}`
            : formattedFrom || formattedTo || 'Selected dates';

        return (
          <div className="biometric-modal-font fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-md flex items-center justify-center p-4 animate-in fade-in duration-200">
            <div className="bg-white rounded-3xl shadow-2xl border border-slate-100 max-w-lg w-full p-6 sm:p-8 text-center relative overflow-hidden animate-in zoom-in-95 duration-200">
              {/* Style definitions for smooth biometric scanner animations */}
              <style dangerouslySetInnerHTML={{ __html: `
                @keyframes bioLaserSweep {
                  0% { top: 2%; opacity: 0.85; }
                  50% { top: 92%; opacity: 1; }
                  100% { top: 2%; opacity: 0.85; }
                }
                @keyframes bioRadarRipple {
                  0% { transform: scale(0.85); opacity: 0.8; }
                  50% { opacity: 0.35; }
                  100% { transform: scale(1.6); opacity: 0; }
                }
                @keyframes bioRotateClockwise {
                  from { transform: rotate(0deg); }
                  to { transform: rotate(360deg); }
                }
                @keyframes bioRotateCounter {
                  from { transform: rotate(360deg); }
                  to { transform: rotate(0deg); }
                }
                @keyframes bioEqualizer {
                  0%, 100% { height: 4px; opacity: 0.4; }
                  50% { height: 18px; opacity: 1; }
                }
                @keyframes bioGlowPulse {
                  0%, 100% { opacity: 0.35; transform: scale(0.96); }
                  50% { opacity: 0.7; transform: scale(1.06); }
                }
                @keyframes bioShimmerSlide {
                  0% { background-position: -200% 0; }
                  100% { background-position: 200% 0; }
                }
              `}} />

              {/* Top Animated Shimmer Gradient */}
              <div
                className="absolute top-0 inset-x-0 h-1.5 bg-gradient-to-r from-blue-600 via-cyan-400 to-indigo-600"
                style={{
                  backgroundSize: '200% 100%',
                  animation: 'bioShimmerSlide 2.5s linear infinite',
                }}
              />

              {/* Status Pill Badge */}
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-indigo-50/90 border border-indigo-100 text-indigo-700 text-[11px] font-bold tracking-wider uppercase mb-1">
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-cyan-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-cyan-500"></span>
                </span>
                Live Biometric Sync
              </div>

              {/* High-Tech Biometric Scanner Animation with Smooth Sweep Beam */}
              <div className="relative mx-auto w-32 h-32 my-3 flex items-center justify-center">
                {/* Soft Ambient Radial Glow */}
                <div
                  className="absolute inset-0 rounded-full bg-cyan-500/20 blur-2xl pointer-events-none"
                  style={{ animation: 'bioGlowPulse 3s ease-in-out infinite' }}
                />

                {/* Concentric Radar Waves */}
                <div
                  className="absolute inset-0 rounded-full border border-cyan-400/40 pointer-events-none"
                  style={{ animation: 'bioRadarRipple 2.4s cubic-bezier(0.2, 0.8, 0.2, 1) infinite' }}
                />
                <div
                  className="absolute inset-0 rounded-full border border-indigo-400/30 pointer-events-none"
                  style={{ animation: 'bioRadarRipple 2.4s cubic-bezier(0.2, 0.8, 0.2, 1) infinite 1.2s' }}
                />

                {/* Outer Circular HUD Orbit Rings */}
                <div
                  className="absolute inset-1 rounded-full border border-dashed border-cyan-400/30 pointer-events-none"
                  style={{ animation: 'bioRotateClockwise 16s linear infinite' }}
                />
                <div
                  className="absolute inset-3 rounded-full border border-dotted border-indigo-300/30 pointer-events-none"
                  style={{ animation: 'bioRotateCounter 12s linear infinite' }}
                />

                {/* Central Futuristic Scanning Capsule */}
                <div className="relative w-24 h-24 rounded-2xl bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950 border border-cyan-400/40 shadow-[0_0_25px_rgba(6,182,212,0.3)] flex items-center justify-center text-cyan-400 overflow-hidden">
                  {/* Targeting HUD Reticles (Corner Brackets) */}
                  <span className="absolute top-1.5 left-1.5 w-2.5 h-2.5 border-t-2 border-l-2 border-cyan-400 rounded-tl-xs pointer-events-none" />
                  <span className="absolute top-1.5 right-1.5 w-2.5 h-2.5 border-t-2 border-r-2 border-cyan-400 rounded-tr-xs pointer-events-none" />
                  <span className="absolute bottom-1.5 left-1.5 w-2.5 h-2.5 border-b-2 border-l-2 border-cyan-400 rounded-bl-xs pointer-events-none" />
                  <span className="absolute bottom-1.5 right-1.5 w-2.5 h-2.5 border-b-2 border-r-2 border-cyan-400 rounded-br-xs pointer-events-none" />

                  {/* Subtle Tech Matrix Grid */}
                  <div
                    className="absolute inset-0 opacity-15 pointer-events-none"
                    style={{
                      backgroundImage: 'radial-gradient(circle, #38bdf8 1px, transparent 1px)',
                      backgroundSize: '10px 10px',
                    }}
                  />

                  {/* Fingerprint Glyph */}
                  <div className="relative w-14 h-14 flex items-center justify-center">
                    {/* Base Muted Fingerprint */}
                    <svg
                      className="w-14 h-14 text-indigo-400/30 absolute inset-0"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.8}
                      viewBox="0 0 24 24"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 11c0 3.517-1.009 6.799-2.753 9.571m-3.44-2.04l.054-.09A13.916 13.916 0 008 11a4 4 0 118 0c0 1.017-.07 2.019-.203 3m-2.118 6.844A21.88 21.88 0 0015.171 17m3.839 1.132c.645-2.266.99-4.659.99-7.132A8 8 0 008 4.07M3 15.364c.64-1.319 1-2.8 1-4.364 0-1.457.39-2.823 1.07-4" />
                    </svg>

                    {/* Illuminated Glowing Fingerprint */}
                    <svg
                      className="w-14 h-14 text-cyan-300 drop-shadow-[0_0_8px_rgba(34,211,238,0.7)] absolute inset-0"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.8}
                      viewBox="0 0 24 24"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 11c0 3.517-1.009 6.799-2.753 9.571m-3.44-2.04l.054-.09A13.916 13.916 0 008 11a4 4 0 118 0c0 1.017-.07 2.019-.203 3m-2.118 6.844A21.88 21.88 0 0015.171 17m3.839 1.132c.645-2.266.99-4.659.99-7.132A8 8 0 008 4.07M3 15.364c.64-1.319 1-2.8 1-4.364 0-1.457.39-2.823 1.07-4" />
                    </svg>
                  </div>

                  {/* Smooth Vertical Laser Scan Beam */}
                  <div
                    className="absolute inset-x-0 pointer-events-none z-10"
                    style={{
                      animation: 'bioLaserSweep 2.2s ease-in-out infinite',
                    }}
                  >
                    {/* Upward Light Beam / Glow Trail */}
                    <div className="h-10 bg-gradient-to-t from-cyan-400/35 via-cyan-400/10 to-transparent w-full -mt-10" />
                    {/* Crisp Laser Line */}
                    <div className="h-[2px] bg-cyan-200 shadow-[0_0_10px_#22d3ee,0_0_20px_#38bdf8] w-full" />
                    {/* Downward soft flare */}
                    <div className="h-3 bg-gradient-to-b from-cyan-400/20 to-transparent w-full" />
                  </div>

                  {/* Bottom Scan Tag */}
                  <div className="absolute bottom-1 inset-x-0 flex justify-center pointer-events-none">
                    <span className="text-[9px] font-mono tracking-widest uppercase text-cyan-300/80 bg-slate-900/80 px-1.5 py-0.5 rounded border border-cyan-500/20">
                      SCANNING
                    </span>
                  </div>
                </div>
              </div>

              {/* Main Title */}
              <h3 className="text-2xl font-bold text-slate-900 tracking-tight">
                Biometric Attendance Syncing
              </h3>

              {/* Date & Meta Info Badge */}
              <div className="flex flex-wrap items-center justify-center gap-2 mt-2">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-100 text-slate-700 text-xs font-semibold">
                  <svg className="w-3.5 h-3.5 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                  </svg>
                  Date: <strong className="text-slate-900">{dateText}</strong>
                </span>
              </div>

              {/* Progress Stage & Telemetry Card */}
              <div className="mt-5 p-4 sm:p-5 bg-gradient-to-br from-slate-50 to-indigo-50/40 border border-slate-200/90 rounded-2xl text-left shadow-xs">
                {/* Stage Title & Dynamic Equalizer Waves */}
                <div className="flex items-center justify-between gap-3 mb-2">
                  <div className="flex items-center gap-2.5">
                    <div className="flex items-end gap-0.5 h-4.5 px-1 py-0.5 bg-indigo-100/70 rounded-md">
                      <span
                        className="w-1 bg-indigo-600 rounded-full"
                        style={{ animation: 'bioEqualizer 0.8s ease-in-out infinite' }}
                      />
                      <span
                        className="w-1 bg-indigo-600 rounded-full"
                        style={{ animation: 'bioEqualizer 0.8s ease-in-out infinite 0.2s' }}
                      />
                      <span
                        className="w-1 bg-cyan-600 rounded-full"
                        style={{ animation: 'bioEqualizer 0.8s ease-in-out infinite 0.4s' }}
                      />
                      <span
                        className="w-1 bg-blue-600 rounded-full"
                        style={{ animation: 'bioEqualizer 0.8s ease-in-out infinite 0.1s' }}
                      />
                    </div>
                    <span className="text-base font-bold text-slate-900 tracking-tight">
                      {stage.title}
                    </span>
                  </div>
                  <span className="text-xs font-mono font-bold text-indigo-600 bg-white px-2 py-0.5 rounded-md border border-indigo-100 shadow-2xs">
                    {progressPercent}%
                  </span>
                </div>

                <p className="text-xs text-slate-600 font-medium leading-relaxed pl-0.5">
                  {stage.desc}
                </p>

                {/* Smooth Animated Shimmer Progress Bar */}
                <div className="mt-3.5 relative w-full h-2 bg-slate-200/80 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-blue-600 via-indigo-600 to-cyan-500 rounded-full transition-all duration-500 ease-out relative"
                    style={{ width: `${progressPercent}%` }}
                  >
                    <div
                      className="absolute inset-0 bg-gradient-to-r from-transparent via-white/40 to-transparent"
                      style={{
                        backgroundSize: '200% 100%',
                        animation: 'bioShimmerSlide 2s linear infinite',
                      }}
                    />
                  </div>
                </div>

                {/* Connected Step Pipeline */}
                <div className="relative mt-5 pt-4 border-t border-slate-200/80">
                  {/* Track Bar between steps */}
                  <div className="absolute top-8 inset-x-8 h-0.5 bg-slate-200 -z-0">
                    <div
                      className="h-full bg-gradient-to-r from-indigo-600 to-emerald-500 transition-all duration-700 ease-out"
                      style={{
                        width: stage.step === 1 ? '15%' : stage.step === 2 ? '50%' : '100%',
                      }}
                    />
                  </div>

                  <div className="relative z-10 grid grid-cols-3 gap-2">
                    {/* Step 1: Connect */}
                    <div className="flex flex-col items-center text-center">
                      <div
                        className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold transition-all duration-300 shadow-2xs ${
                          stage.step > 1
                            ? 'bg-emerald-500 text-white shadow-emerald-500/30'
                            : stage.step === 1
                            ? 'bg-indigo-600 text-white ring-4 ring-indigo-100 shadow-indigo-600/30'
                            : 'bg-slate-100 text-slate-400 border border-slate-200'
                        }`}
                      >
                        {stage.step > 1 ? (
                          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                          </svg>
                        ) : (
                          '1'
                        )}
                      </div>
                      <span className={`text-xs font-bold mt-1.5 ${stage.step >= 1 ? 'text-slate-900' : 'text-slate-400'}`}>
                        Connect
                      </span>
                      <span className="text-[10px] text-slate-500 mt-0.5">
                        {stage.step > 1 ? 'Established' : stage.step === 1 ? 'Handshaking...' : 'Pending'}
                      </span>
                    </div>

                    {/* Step 2: Pull Logs */}
                    <div className="flex flex-col items-center text-center">
                      <div
                        className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold transition-all duration-300 shadow-2xs ${
                          stage.step > 2
                            ? 'bg-emerald-500 text-white shadow-emerald-500/30'
                            : stage.step === 2
                            ? 'bg-indigo-600 text-white ring-4 ring-indigo-100 shadow-indigo-600/30'
                            : 'bg-slate-100 text-slate-400 border border-slate-200'
                        }`}
                      >
                        {stage.step > 2 ? (
                          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                          </svg>
                        ) : (
                          '2'
                        )}
                      </div>
                      <span className={`text-xs font-bold mt-1.5 ${stage.step >= 2 ? 'text-slate-900' : 'text-slate-400'}`}>
                        Pull Logs
                      </span>
                      <span className="text-[10px] text-slate-500 mt-0.5">
                        {stage.step > 2 ? 'Downloaded' : stage.step === 2 ? 'Reading logs...' : 'Waiting'}
                      </span>
                    </div>

                    {/* Step 3: Update DB */}
                    <div className="flex flex-col items-center text-center">
                      <div
                        className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold transition-all duration-300 shadow-2xs ${
                          stage.step >= 3
                            ? 'bg-indigo-600 text-white ring-4 ring-indigo-100 shadow-indigo-600/30'
                            : 'bg-slate-100 text-slate-400 border border-slate-200'
                        }`}
                      >
                        {stage.step >= 3 ? (
                          <span className="relative flex h-2.5 w-2.5">
                            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white opacity-75"></span>
                            <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-white"></span>
                          </span>
                        ) : (
                          '3'
                        )}
                      </div>
                      <span className={`text-xs font-bold mt-1.5 ${stage.step >= 3 ? 'text-indigo-600' : 'text-slate-400'}`}>
                        Update DB
                      </span>
                      <span className="text-[10px] text-slate-500 mt-0.5">
                        {stage.step >= 3 ? 'Syncing...' : 'Pending'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Cancel Action Button */}
              <div className="mt-5">
                <button
                  type="button"
                  onClick={handleCancelSync}
                  disabled={cancelling}
                  className="w-full py-2.5 px-4 rounded-xl border border-slate-200 hover:border-rose-300 bg-white hover:bg-rose-50/70 text-slate-600 hover:text-rose-700 text-xs font-bold transition-all duration-200 flex items-center justify-center gap-2 shadow-2xs disabled:opacity-50 cursor-pointer"
                >
                  <svg className="w-4 h-4 text-rose-500" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                  {cancelling ? 'Cancelling Synchronization...' : 'Cancel Sync'}
                </button>
              </div>

              {/* Safety & Network Notice */}
              <div className="flex items-center justify-center gap-1.5 text-xs text-slate-400 mt-3.5">
                <svg className="w-3.5 h-3.5 text-slate-400 shrink-0" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                </svg>
                <span>Network communication in progress. Please do not disconnect network.</span>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
