'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import Link from 'next/link';
import { usePermissions } from '@/lib/auth/PermissionsContext';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { getActiveCompanyId } from '@/app/utils/companyHelper';
import {
  formatBiometricDeviceLabel,
  loadBiometricClientConfig,
  type BiometricDevice,
} from '@/lib/biometric-device/client-config';
import DeviceResetModal from '@/components/biometric/DeviceResetModal';
import EmployeeMappingModal from '@/components/biometric/EmployeeMappingModal';
import DeviceDeleteModal from '@/components/biometric/DeviceDeleteModal';

interface CompanyOption {
  pr_company_id: string | number;
  pr_company_name: string;
}

export default function BiometricDeviceManagementPage() {
  const { hasPermission, loading: permissionsLoading } = usePermissions();

  const canView = hasPermission('BIOMETRIC', 'view');
  const canDelete = hasPermission('BIOMETRIC', 'delete');

  const [activeTab, setActiveTab] = useState<'backup' | 'mapping' | 'delete'>('backup');
  const [devices, setDevices] = useState<BiometricDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [companies, setCompanies] = useState<CompanyOption[]>([]);
  const [selectedCompanyId, setSelectedCompanyId] = useState<string>('');
  const [companiesLoading, setCompaniesLoading] = useState<boolean>(true);

  const syncConfig = useCallback(() => {
    const cfg = loadBiometricClientConfig();
    const configuredDevices = cfg.devices.filter((d) => d.ip && d.ip.trim().length > 0);
    const list = configuredDevices.length > 0 ? configuredDevices : cfg.devices;
    setDevices(list);
    setSelectedDeviceId((prev) => {
      if (prev && list.some((d) => d.id === prev)) return prev;
      return list[0]?.id || '';
    });
  }, []);

  useEffect(() => {
    syncConfig();

    const fetchCompanies = async () => {
      setCompaniesLoading(true);
      try {
        const res = await authenticatedFetch('/api/company');
        const data = await res.json();
        if (res.ok && data.data && data.data.length > 0) {
          setCompanies(data.data);
          const activeCompId = getActiveCompanyId();
          const activeMatched =
            activeCompId && data.data.find((c: CompanyOption) => String(c.pr_company_id) === activeCompId);
          const savedBioComp = localStorage.getItem('biometric-company-id');
          const bioMatched =
            savedBioComp && data.data.find((c: CompanyOption) => String(c.pr_company_id) === savedBioComp);
          const targetComp = activeMatched || bioMatched || data.data[0];
          const resolvedId = String(targetComp.pr_company_id);
          setSelectedCompanyId(resolvedId);
          localStorage.setItem('biometric-company-id', resolvedId);
        } else {
          const fallbackId = getActiveCompanyId() || localStorage.getItem('biometric-company-id') || '';
          if (fallbackId) setSelectedCompanyId(fallbackId);
        }
      } catch (err) {
        console.error('Failed to load companies:', err);
        const fallbackId = getActiveCompanyId() || localStorage.getItem('biometric-company-id') || '';
        if (fallbackId) setSelectedCompanyId(fallbackId);
      } finally {
        setCompaniesLoading(false);
      }
    };
    void fetchCompanies();

    const handleStorage = () => syncConfig();
    const handleCompanySwitched = (e: Event) => {
      const newComp = (
        e as CustomEvent<{ id?: number | string; pr_company_id?: number | string } | null | undefined>
      ).detail;
      if (newComp) {
        const id = String(newComp.id || newComp.pr_company_id || '');
        if (id) {
          setSelectedCompanyId(id);
          localStorage.setItem('biometric-company-id', id);
        }
      }
    };

    window.addEventListener('storage', handleStorage);
    window.addEventListener('company-switched', handleCompanySwitched);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('company-switched', handleCompanySwitched);
    };
  }, [syncConfig]);

  const activeDevice = useMemo(() => {
    return devices.find((d) => d.id === selectedDeviceId) || devices[0] || null;
  }, [devices, selectedDeviceId]);

  const handleCompanyChange = (newId: string) => {
    setSelectedCompanyId(newId);
    localStorage.setItem('biometric-company-id', newId);
  };

  if (permissionsLoading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="flex items-center gap-3 bg-white px-5 py-3 rounded-2xl shadow-sm border border-gray-100">
          <svg className="w-5 h-5 animate-spin text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
          <span className="text-sm font-semibold text-gray-700">Checking permissions...</span>
        </div>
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
            <p className="text-gray-600">You don&apos;t have permission to access Device Tools.</p>
          </div>
        </div>
      </div>
    );
  }

  const activeDeviceIp = activeDevice?.ip?.trim() || '192.168.1.201';
  const activeDevicePort = activeDevice?.port || 4370;
  const activeCommKey = activeDevice?.commKey || 0;
  const activeDeviceName = activeDevice?.name?.trim() || '';
  const toolKey = `${selectedCompanyId}-${activeDeviceIp}-${activeDevicePort}-${activeCommKey}`;

  return (
    <div className="p-4 sm:p-6 w-full space-y-5 biometric-modal-font">
      {/* Page Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-2 border-b border-gray-100">
        <div className="flex items-center gap-3.5">
          <div className="p-2.5 bg-gradient-to-br from-indigo-500 via-indigo-600 to-purple-600 rounded-2xl shadow-md shadow-indigo-500/20 text-white">
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
          </div>
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Biometric Device Tools</h1>
            </div>
            <p className="text-lg text-slate-500 mt-0.5">
              Hardware diagnostics, employee biometric ID mapping &amp; push, backups, and safe deletions
            </p>
          </div>
        </div>

        {/* Active Company & Biometric Device Selectors */}
        <div className="flex flex-wrap items-center gap-2.5">
          {companies.length > 1 && (
            <div className="flex items-center gap-2 bg-white border border-gray-200 rounded-xl px-3 py-1.5 shadow-2xs">
              <span className="text-xs font-bold uppercase tracking-wider text-gray-500">Company:</span>
              <select
                value={selectedCompanyId}
                onChange={(e) => handleCompanyChange(e.target.value)}
                className="text-sm font-semibold text-gray-800 bg-transparent focus:outline-none cursor-pointer"
              >
                {companies.map((c) => (
                  <option key={String(c.pr_company_id)} value={String(c.pr_company_id)}>
                    {c.pr_company_name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-2 bg-white border border-gray-300 rounded-xl px-3 py-1.5 shadow-2xs">
              <span className="w-2 h-2 rounded-full bg-indigo-500 shrink-0" />
              <label
                htmlFor="biometric-device-select"
                className="text-xs font-bold uppercase tracking-wider text-gray-600 shrink-0"
              >
                Select Device:
              </label>
              <select
                id="biometric-device-select"
                value={selectedDeviceId || activeDevice?.id || 'default'}
                onChange={(e) => setSelectedDeviceId(e.target.value)}
                className="text-sm font-mono font-semibold text-gray-900 bg-transparent pr-1 focus:outline-none cursor-pointer"
              >
                {devices.length > 0 ? (
                  devices.map((d, idx) => (
                    <option key={d.id} value={d.id}>
                      {formatBiometricDeviceLabel(d, idx)}
                      {d.commKey ? ` (Key: ${d.commKey})` : ''}
                    </option>
                  ))
                ) : (
                  <option value="default">
                    {formatBiometricDeviceLabel({
                      name: activeDeviceName,
                      ip: activeDeviceIp,
                      port: activeDevicePort,
                    })}
                  </option>
                )}
              </select>
            </div>

            <Link
              href="/biometric-sync"
              title="Add, name, or edit biometric devices in Attendance Sync"
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-xl text-xs font-bold transition"
            >
              <span>+ Add / Edit Devices</span>
            </Link>
          </div>
        </div>
      </div>

      {/* Top Navigation Tabs (Modern Clean Underline Tabs) */}
      <div className="border-b border-gray-200">
        <nav className="-mb-px flex space-x-6 sm:space-x-8" aria-label="Tabs">
          <Link
            href="/biometric-sync"
            className="border-b-2 border-transparent text-slate-500 hover:text-slate-800 hover:border-slate-300 py-3.5 px-1 text-sm sm:text-base font-semibold flex items-center gap-2 transition-all group"
            title="Switch to Attendance Sync"
          >
            <svg className="w-5 h-5 text-slate-400 group-hover:text-slate-600 transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            <span>Attendance Sync</span>
          </Link>

          <button
            type="button"
            className="border-b-2 border-indigo-600 text-indigo-600 py-3.5 px-1 text-sm sm:text-base font-bold flex items-center gap-2 transition-all cursor-default"
          >
            <svg className="w-5 h-5 text-indigo-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
            <span>Device Tools</span>
          </button>
        </nav>
      </div>

      {/* 3 Hardware Tools Tabs (Clean Minimal Underline Style) */}
      <div className="flex items-center gap-7 border-b border-gray-200">
        <button
          type="button"
          onClick={() => setActiveTab('backup')}
          className={`pb-3.5 text-sm sm:text-base font-bold transition flex items-center gap-2.5 cursor-pointer border-b-2 -mb-[2px] ${activeTab === 'backup'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-gray-500 hover:text-gray-800'
            }`}
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
          </svg>
          <span>Device Status &amp; Data Backup</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('mapping')}
          className={`pb-3.5 text-sm sm:text-base font-bold transition flex items-center gap-2.5 cursor-pointer border-b-2 -mb-[2px] ${activeTab === 'mapping'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-gray-500 hover:text-gray-800'
            }`}
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
          </svg>
          <span>Employee Biometric Mapping</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('delete')}
          className={`pb-3.5 text-sm sm:text-base font-bold transition flex items-center gap-2.5 cursor-pointer border-b-2 -mb-[2px] ${activeTab === 'delete'
              ? 'border-rose-600 text-rose-600'
              : 'border-transparent text-gray-500 hover:text-gray-800'
            }`}
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
          </svg>
          <span>Delete Management</span>
        </button>
      </div>

      {/* Main View Container for the 3 Hardware Tools */}
      <div className="w-full">
        {companiesLoading ? (
          <div className="rounded-2xl bg-white border border-gray-200 p-8 flex items-center justify-center gap-3 text-sm font-semibold text-gray-600">
            <svg className="w-5 h-5 animate-spin text-indigo-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            <span>Loading company and device configuration...</span>
          </div>
        ) : !selectedCompanyId ? (
          <div className="rounded-2xl bg-amber-50 border border-amber-200 p-6 text-sm font-medium text-amber-900">
            No active company found. Please select or create a company before managing biometric devices.
          </div>
        ) : (
          <>
            {activeTab === 'backup' && (
              <div className="animate-in fade-in duration-200">
                <DeviceResetModal
                  key={toolKey}
                  companyId={selectedCompanyId}
                  deviceIp={activeDeviceIp}
                  devicePort={activeDevicePort}
                  deviceName={activeDeviceName}
                  commKey={activeCommKey}
                  isInline={true}
                  onClose={() => { }}
                />
              </div>
            )}

            {activeTab === 'mapping' && (
              <div className="animate-in fade-in duration-200">
                <EmployeeMappingModal
                  key={toolKey}
                  companyId={selectedCompanyId}
                  deviceIp={activeDeviceIp}
                  devicePort={activeDevicePort}
                  commKey={activeCommKey}
                  isInline={true}
                  onClose={() => { }}
                />
              </div>
            )}

            {activeTab === 'delete' && (
              <div className="space-y-3 animate-in fade-in duration-200">
                {!canDelete && (
                  <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm font-medium text-amber-900">
                    Your account does not have <strong>Biometric Delete</strong> permission. Deletion actions require an Owner or a role with Biometric Delete privilege.
                  </div>
                )}
                <DeviceDeleteModal
                  key={toolKey}
                  companyId={selectedCompanyId}
                  deviceIp={activeDeviceIp}
                  devicePort={activeDevicePort}
                  deviceName={activeDeviceName}
                  commKey={activeCommKey}
                  isInline={true}
                  onClose={() => { }}
                />
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
