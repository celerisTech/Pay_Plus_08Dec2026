'use client';

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useModal } from '@/components/ModalProvider';
import { loadBiometricClientConfig } from '@/lib/biometric-device/client-config';
import { authenticatedFetch, getToken } from '@/app/utils/authHelper';
import { getActiveCompany } from '@/app/utils/companyHelper';

export interface DeviceSyncStatus {
  ip: string;
  port: number;
  connected: boolean;
  userCount?: number;
  logCount?: number;
  error?: string;
}

export interface SyncStats {
  totalFetched?: number;
  totalOnDevice?: number;
  newInserted?: number;
  synced?: number;
  duplicatesSkipped?: number;
  skipped?: number;
  attendanceUpdated?: number;
  totalEmployees: number;
  presentEmployees: number;
  absentEmployees: number;
  unmatchedEmployees: number;
  unmatchedIds: string[];
  dateRange: { from: string; to: string };
  lastSync: string;
  deviceUsers: { uid: string; userId: string; name: string }[];
  syncDetails: { id: string; name: string; status: string; inTime?: string; outTime?: string; punches?: string }[];
  deviceStatuses?: DeviceSyncStatus[];
}

export interface SyncResult {
  success: boolean;
  message: string;
  stats?: SyncStats;
  cancelled?: boolean;
}

export interface PerformSyncParams {
  companyId?: string | number;
  fromDate?: string;
  toDate?: string;
  fullDayHours?: number;
}

interface BiometricSyncContextType {
  isSyncing: boolean;
  isManualSyncing: boolean;
  isBackgroundSyncing: boolean;
  setIsSyncing: (syncing: boolean) => void;
  guardSyncNavigation: () => boolean;

  // Auto Sync State & Controls
  autoSyncEnabled: boolean;
  syncIntervalMinutes: number;
  countdown: number | null;
  lastSyncTime: string | null;
  lastSyncResult: SyncResult | null;
  syncFromDate: string;
  syncToDate: string;
  setSyncFromDate: (date: string) => void;
  setSyncToDate: (date: string) => void;
  toggleAutoSync: (enabled: boolean) => void;
  updateInterval: (mins: number) => void;
  setPauseAutoSync: (paused: boolean) => void;

  // Sync Execution
  performSync: (isAuto?: boolean, params?: PerformSyncParams) => Promise<SyncResult | null>;
  cancelActiveSync: () => Promise<void>;
}

const BiometricSyncContext = createContext<BiometricSyncContextType | undefined>(undefined);

const SYNC_LOCK_MESSAGE =
  'Biometric sync is currently in progress. Please wait until synchronization completes.';

function getTodayYMD(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function resolveStoredSyncDates(todayYMD: string): {
  fromDate: string;
  toDate: string;
  isDefaultToday: boolean;
} {
  const savedFrom = localStorage.getItem('biometric-sync-from-date') || '';
  const savedTo = localStorage.getItem('biometric-sync-to-date') || '';
  const savedOn = localStorage.getItem('biometric-sync-date-saved-on') || '';

  if (!savedOn || (savedFrom === savedOn && savedTo === savedOn)) {
    return { fromDate: todayYMD, toDate: todayYMD, isDefaultToday: true };
  }
  return { fromDate: savedFrom, toDate: savedTo, isDefaultToday: false };
}

/**
 * Global Biometric Sync Provider & Background Service.
 * Runs at RootLayout level so Auto Sync continues uninterrupted across all pages
 * (Dashboard, Reports, Employee Master, Payroll, etc.) without losing countdown state.
 */
export function BiometricSyncProvider({ children }: { children: React.ReactNode }) {
  const { showAlert } = useModal();

  // Sync execution state
  const [isSyncing, setIsSyncingState] = useState(false);
  const [isManualSyncing, setIsManualSyncingState] = useState(false);
  const [isBackgroundSyncing, setIsBackgroundSyncingState] = useState(false);
  const isSyncingRef = useRef(false);
  const isManualSyncingRef = useRef(false);
  const isBackgroundSyncingRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeCompanyIdRef = useRef<number | null>(null);

  // Auto Sync configuration & countdown state
  const [autoSyncEnabled, setAutoSyncEnabledState] = useState(false);
  const [syncIntervalMinutes, setSyncIntervalMinutesState] = useState(30);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [lastSyncTime, setLastSyncTime] = useState<string | null>(null);
  const [lastSyncResult, setLastSyncResult] = useState<SyncResult | null>(null);
  const [isPaused, setIsPaused] = useState(false);

  const [syncFromDate, setSyncFromDateState] = useState<string>(() => getTodayYMD());
  const [syncToDate, setSyncToDateState] = useState<string>(() => getTodayYMD());
  const syncFromDateRef = useRef<string>(syncFromDate);
  const syncToDateRef = useRef<string>(syncToDate);

  const alertOpenRef = useRef(false);

  // Load initial settings on mount
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const todayYMD = getTodayYMD();
    const stored = resolveStoredSyncDates(todayYMD);
    const initialFrom = stored.fromDate || todayYMD;
    const initialTo = stored.toDate || todayYMD;

    setSyncFromDateState(initialFrom);
    setSyncToDateState(initialTo);
    syncFromDateRef.current = initialFrom;
    syncToDateRef.current = initialTo;

    const savedAutoSync = localStorage.getItem('biometric-auto-sync') === 'true';
    const savedInterval = localStorage.getItem('biometric-sync-interval');
    const intervalMins = savedInterval && !isNaN(Number(savedInterval)) ? Number(savedInterval) : 30;

    setAutoSyncEnabledState(savedAutoSync);
    setSyncIntervalMinutesState(intervalMins);

    const savedLastSync = localStorage.getItem('biometric-last-sync');
    if (savedLastSync) {
      setLastSyncTime(savedLastSync);
    }

    if (savedAutoSync) {
      setCountdown(intervalMins * 60);
    }
  }, []);

  const setSyncFromDate = useCallback((date: string) => {
    syncFromDateRef.current = date;
    setSyncFromDateState(date);
    if (typeof window !== 'undefined') {
      localStorage.setItem('biometric-sync-from-date', date);
      localStorage.setItem('biometric-sync-to-date', syncToDateRef.current);
      localStorage.setItem('biometric-sync-date-saved-on', getTodayYMD());
    }
  }, []);

  const setSyncToDate = useCallback((date: string) => {
    syncToDateRef.current = date;
    setSyncToDateState(date);
    if (typeof window !== 'undefined') {
      localStorage.setItem('biometric-sync-from-date', syncFromDateRef.current);
      localStorage.setItem('biometric-sync-to-date', date);
      localStorage.setItem('biometric-sync-date-saved-on', getTodayYMD());
    }
  }, []);

  const setIsSyncing = useCallback((syncing: boolean) => {
    isSyncingRef.current = syncing;
    setIsSyncingState(syncing);
  }, []);

  const toggleAutoSync = useCallback(
    (enabled: boolean) => {
      setAutoSyncEnabledState(enabled);
      localStorage.setItem('biometric-auto-sync', String(enabled));
      setCountdown(enabled ? syncIntervalMinutes * 60 : null);
    },
    [syncIntervalMinutes]
  );

  const updateInterval = useCallback(
    (mins: number) => {
      setSyncIntervalMinutesState(mins);
      localStorage.setItem('biometric-sync-interval', String(mins));
      if (autoSyncEnabled) {
        setCountdown(mins * 60);
      }
    },
    [autoSyncEnabled]
  );

  const setPauseAutoSync = useCallback((paused: boolean) => {
    setIsPaused(paused);
  }, []);

  // Navigation is never locked so users can freely navigate to any page during sync
  const guardSyncNavigation = useCallback(() => false, []);

  /**
   * Executes biometric synchronization across active devices.
   * Can be invoked manually from BiometricSyncPage or automatically by background timer.
   */
  const performSync = useCallback(
    async (isAuto = true, params?: PerformSyncParams): Promise<SyncResult | null> => {
      if (isSyncingRef.current) return null;
      if (typeof window === 'undefined') return null;

      // Don't attempt sync if user is not authenticated
      if (!getToken()) return null;

      const config = loadBiometricClientConfig();
      const activeDevices = config.devices.filter((d) => d.ip && d.ip.trim());

      if (config.syncSource === 'device' && activeDevices.length === 0) {
        return null;
      }
      if (config.syncSource === 'essl-mdb' && !config.mdbPath?.trim()) {
        return null;
      }

      // Resolve companyId: params -> biometric-company-id -> activeCompany -> selectedCompanyId
      let resolvedCompanyId: string | number | undefined = params?.companyId;
      if (!resolvedCompanyId) {
        const savedBioComp = localStorage.getItem('biometric-company-id');
        if (savedBioComp && Number(savedBioComp) > 0) {
          resolvedCompanyId = savedBioComp;
        }
      }
      if (!resolvedCompanyId) {
        const activeComp = getActiveCompany();
        if (activeComp?.id && Number(activeComp.id) > 0) {
          resolvedCompanyId = activeComp.id;
        }
      }
      if (!resolvedCompanyId) {
        const savedComp = localStorage.getItem('selectedCompanyId');
        if (savedComp && Number(savedComp) > 0) {
          resolvedCompanyId = savedComp;
        }
      }
      if (!resolvedCompanyId) {
        return null;
      }

      const todayYMD = getTodayYMD();
      let resolvedFrom = syncFromDateRef.current;
      let resolvedTo = syncToDateRef.current;
      if (!params?.fromDate && !params?.toDate) {
        const stored = resolveStoredSyncDates(todayYMD);
        if (stored.isDefaultToday) {
          resolvedFrom = todayYMD;
          resolvedTo = todayYMD;
          if (syncFromDateRef.current !== todayYMD || syncToDateRef.current !== todayYMD) {
            syncFromDateRef.current = todayYMD;
            syncToDateRef.current = todayYMD;
            setSyncFromDateState(todayYMD);
            setSyncToDateState(todayYMD);
          }
        }
      }
      const fromDate = params?.fromDate ?? resolvedFrom;
      const toDate = params?.toDate ?? resolvedTo;
      if (!fromDate || !toDate || fromDate > toDate || fromDate > todayYMD || toDate > todayYMD) {
        if (isAuto) return null;
      }
      const fullDayHours = params?.fullDayHours;

      const controller = new AbortController();
      abortControllerRef.current = controller;
      activeCompanyIdRef.current = Number(resolvedCompanyId);

      isSyncingRef.current = true;
      setIsSyncingState(true);
      if (!isAuto) {
        isManualSyncingRef.current = true;
        setIsManualSyncingState(true);
      } else {
        isBackgroundSyncingRef.current = true;
        setIsBackgroundSyncingState(true);
      }

      try {
        const res = await authenticatedFetch('/api/biometric-sync', {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            source: config.syncSource,
            mdbPath: config.syncSource === 'essl-mdb' ? config.mdbPath : undefined,
            dbPassword: config.syncSource === 'essl-mdb' ? config.mdbPassword : undefined,
            devices: activeDevices.map((d) => ({
              ip: d.ip,
              port: Number(d.port),
              commKey: Number(d.commKey || 0),
            })),
            companyId: Number(resolvedCompanyId),
            fullDayHours,
            fromDate,
            toDate,
          }),
        });
        const data: SyncResult = await res.json();
        if (data.success) {
          const timeStr = new Date().toLocaleString();
          setLastSyncTime(timeStr);
          localStorage.setItem('biometric-last-sync', timeStr);
          setLastSyncResult(data);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('biometric-sync-completed', { detail: data }));
          }
          if (!isAuto) {
            const inserted = data.stats?.newInserted ?? data.stats?.synced ?? 0;
            const updated = data.stats?.attendanceUpdated ?? data.stats?.synced ?? 0;
            const msg = `Biometric Sync Completed Successfully!\n\n• New Punches: ${inserted}\n• Attendance Records Updated: ${updated}`;
            void showAlert(msg, 'success', 'Sync Completed');
          }
        } else {         
          if (!isAuto) {
            void showAlert(data.message || 'Biometric sync failed.', 'error', 'Sync Failed');
          }
        }
        return data;
      } catch (err: unknown) {
        const isAborted =
          controller.signal.aborted || (err instanceof Error && err.name === 'AbortError');
        if (!isAborted) {
          console.warn('[Global Biometric Sync] Sync request failed:', err);
          if (!isAuto) {
            void showAlert('Biometric sync failed due to network or connection error.', 'error', 'Sync Error');
          }
        } else if (!isAuto) {
          void showAlert('Biometric sync was cancelled.', 'info', 'Sync Cancelled');
        }
        return null;
      } finally {
        isSyncingRef.current = false;
        setIsSyncingState(false);
        isManualSyncingRef.current = false;
        setIsManualSyncingState(false);
        isBackgroundSyncingRef.current = false;
        setIsBackgroundSyncingState(false);
        abortControllerRef.current = null;
        activeCompanyIdRef.current = null;
      }
    },
    [showAlert]
  );

  /**
   * Cancels in-flight biometric synchronization across server and client.
   */
  const cancelActiveSync = useCallback(async () => {
    const compId = activeCompanyIdRef.current;
    try {
      if (compId) {
        await authenticatedFetch('/api/biometric-sync/cancel', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ companyId: compId }),
        }).catch(() => {});
      }
    } finally {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      isSyncingRef.current = false;
      setIsSyncingState(false);
      isManualSyncingRef.current = false;
      setIsManualSyncingState(false);
      isBackgroundSyncingRef.current = false;
      setIsBackgroundSyncingState(false);
    }
  }, []);

  // Continuous background Auto Sync countdown timer
  const performSyncRef = useRef(performSync);
  useEffect(() => {
    performSyncRef.current = performSync;
  }, [performSync]);

  useEffect(() => {
    if (!autoSyncEnabled || isPaused) {
      return;
    }

    const timer = setInterval(() => {
      if (isSyncingRef.current) {
        return;
      }

      setCountdown((prev) => {
        if (prev === null) {
          return syncIntervalMinutes * 60;
        }
        if (prev <= 1) {
          setTimeout(() => {
            void performSyncRef.current(true);
          }, 0);
          return syncIntervalMinutes * 60;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [autoSyncEnabled, isPaused, syncIntervalMinutes]);

  return (
    <BiometricSyncContext.Provider
      value={{
        isSyncing,
        isManualSyncing,
        isBackgroundSyncing,
        setIsSyncing,
        guardSyncNavigation,
        autoSyncEnabled,
        syncIntervalMinutes,
        countdown,
        lastSyncTime,
        lastSyncResult,
        syncFromDate,
        syncToDate,
        setSyncFromDate,
        setSyncToDate,
        toggleAutoSync,
        updateInterval,
        setPauseAutoSync,
        performSync,
        cancelActiveSync,
      }}
    >
      {children}
    </BiometricSyncContext.Provider>
  );
}

/**
 * Returns the global biometric sync service, status, and navigation guard helper.
 */
export function useBiometricSync(): BiometricSyncContextType {
  const ctx = useContext(BiometricSyncContext);
  if (!ctx) {
    return {
      isSyncing: false,
      isManualSyncing: false,
      isBackgroundSyncing: false,
      setIsSyncing: () => {},
      guardSyncNavigation: () => false,
      autoSyncEnabled: false,
      syncIntervalMinutes: 30,
      countdown: null,
      lastSyncTime: null,
      lastSyncResult: null,
      syncFromDate: getTodayYMD(),
      syncToDate: getTodayYMD(),
      setSyncFromDate: () => {},
      setSyncToDate: () => {},
      toggleAutoSync: () => {},
      updateInterval: () => {},
      setPauseAutoSync: () => {},
      performSync: async () => null,
      cancelActiveSync: async () => {},
    };
  }
  return ctx;
}


