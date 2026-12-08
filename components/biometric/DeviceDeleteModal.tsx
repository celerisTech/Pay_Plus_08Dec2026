import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { useModal } from '@/components/ModalProvider';
import { clearApiCache } from '@/lib/apiCache';

interface Props {
  companyId: string | number;
  deviceIp: string;
  devicePort: number;
  deviceName?: string;
  commKey?: number;
  serial?: string;
  onClose: () => void;
  isInline?: boolean;
}

interface BackupProtectionInfo {
  verified: boolean;
  backupId: number | null;
  backupUuid?: string | null;
  checksum: string | null;
  createdAt: string | null;
  totalUsers: number;
  totalTemplates: number;
  totalLogs: number;
  warning: string | null;
}

interface DeviceUserItem {
  uid: number;
  userId: string;
  name: string;
  masterName?: string | null;
  role: number;
  roleLabel: string;
  isSuperAdmin: boolean;
  hasFingerprint: boolean;
  cardNo: string | null;
}

interface DeviceTemplateItem {
  userId: string;
  name: string;
  masterName?: string | null;
  fingerIndex: number;
  templateSize?: number;
  algorithm: string;
  isSuperAdmin?: boolean;
}

interface LogsInfo {
  totalLogs: number;
  earliestLogDate: string | null;
  latestLogDate: string | null;
  dateCounts?: Record<string, number>;
}

export default function DeviceDeleteModal({
  companyId,
  deviceIp,
  devicePort,
  deviceName = '',
  commKey = 0,
  serial,
  onClose,
  isInline = false,
}: Props) {
  const targetDeviceLabel = deviceName?.trim()
    ? `${deviceName.trim()} (${deviceIp}:${devicePort})`
    : `${deviceIp}:${devicePort}`;
  const { showAlert } = useModal();
  const [tab, setTab] = useState<'users' | 'templates' | 'logs'>('users');
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [backupProtection, setBackupProtection] = useState<BackupProtectionInfo | null>(null);
  const [users, setUsers] = useState<DeviceUserItem[]>([]);
  const [templates, setTemplates] = useState<DeviceTemplateItem[]>([]);
  const [logsInfo, setLogsInfo] = useState<LogsInfo>({ totalLogs: 0, earliestLogDate: null, latestLogDate: null });

  // Selection states
  const [selectedUsers, setSelectedUsers] = useState<Set<string>>(new Set());
  const [selectedTemplates, setSelectedTemplates] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');

  // Confirmation Modal state
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [adminPassword, setAdminPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [confirmedCheckbox, setConfirmedCheckbox] = useState(false);
  const [previewResult, setPreviewResult] = useState<any | null>(null);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  // 1. Fetch Delete Management Data & Verify Backup
  const fetchData = useCallback(async () => {
    if (!companyId || !deviceIp) return;
    setLoading(true);
    setError(null);
    try {
      const url = `/api/biometric-sync/device/delete-management?companyId=${encodeURIComponent(companyId)}&deviceIp=${encodeURIComponent(deviceIp)}&devicePort=${devicePort}&commKey=${commKey}`;
      const res = await authenticatedFetch(url);
      const data = await res.json();

      if (!res.ok || !data.success) {
        throw new Error(data.message || 'Failed to load device delete management data');
      }

      setBackupProtection(data.backupProtection || null);
      setUsers(data.users || []);
      setTemplates(data.templates || []);
      const fetchedLogs = data.logsInfo || { totalLogs: 0, earliestLogDate: null, latestLogDate: null };
      setLogsInfo(fetchedLogs);
    } catch (err: any) {
      setError(err.message || 'Error loading data');
    } finally {
      setLoading(false);
    }
  }, [companyId, deviceIp, devicePort, commKey]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // User Selection helpers
  const toggleUser = (userId: string, isSuperAdmin: boolean) => {
    if (isSuperAdmin) return; // Super admin protected!
    setSelectedUsers((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  };

  const selectAllRegularUsers = () => {
    const next = new Set<string>();
    users.forEach((u) => {
      if (!u.isSuperAdmin) next.add(u.userId);
    });
    setSelectedUsers(next);
  };

  const deselectAllUsers = () => {
    setSelectedUsers(new Set());
  };

  // Template Selection helpers
  const toggleTemplate = (key: string, isSuperAdmin?: boolean) => {
    if (isSuperAdmin) return; // Super admin template protected!
    setSelectedTemplates((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectAllTemplates = () => {
    const next = new Set<string>();
    templates.forEach((t) => {
      if (!t.isSuperAdmin) next.add(`${t.userId}#${t.fingerIndex}`);
    });
    setSelectedTemplates(next);
  };

  const deselectAllTemplates = () => {
    setSelectedTemplates(new Set());
  };

  const filteredUsers = useMemo(() => {
    if (!searchQuery.trim()) return users;
    const q = searchQuery.toLowerCase();
    return users.filter(
      (u) =>
        u.userId.toLowerCase().includes(q) ||
        u.name.toLowerCase().includes(q) ||
        (u.masterName && u.masterName.toLowerCase().includes(q))
    );
  }, [users, searchQuery]);

  const filteredTemplates = useMemo(() => {
    if (!searchQuery.trim()) return templates;
    const q = searchQuery.toLowerCase();
    return templates.filter(
      (t) =>
        t.userId.toLowerCase().includes(q) ||
        (t.name && t.name.toLowerCase().includes(q)) ||
        (t.masterName && t.masterName.toLowerCase().includes(q))
    );
  }, [templates, searchQuery]);

  // Active operation metadata
  const activeOperation = useMemo(() => {
    if (tab === 'users') return 'DELETE_USERS';
    if (tab === 'templates') return 'DELETE_TEMPLATES';
    return 'DELETE_LOGS';
  }, [tab]);

  const activeSelectedCount = useMemo(() => {
    if (tab === 'users') return selectedUsers.size;
    if (tab === 'templates') return selectedTemplates.size;
    return logsInfo.totalLogs;
  }, [tab, selectedUsers, selectedTemplates, logsInfo.totalLogs]);

  // Open Confirmation Modal
  const handleOpenConfirm = () => {
    if (!backupProtection?.verified) {
      showAlert('Operation blocked: A verified encrypted backup is required prior to deletion.', 'alert', 'Alert');
      return;
    }

    if (tab === 'users' && selectedUsers.size === 0) {
      showAlert('Select at least one user to delete.', 'alert', 'Alert');
      return;
    }
    if (tab === 'templates' && selectedTemplates.size === 0) {
      showAlert('Select at least one fingerprint template to delete.', 'alert', 'Alert');
      return;
    }
    if (tab === 'logs' && logsInfo.totalLogs === 0) {
      showAlert('No attendance logs found on device to clear.', 'alert', 'Alert');
      return;
    }

    setAdminPassword('');
    setShowPassword(false);
    setConfirmedCheckbox(false);
    setPreviewResult(null);
    setShowConfirmModal(true);
  };

  // Execute Safe Preview / Validation (POST)
  const handleExecutePreview = async () => {
    if (!confirmedCheckbox) {
      showAlert('Please check the confirmation box to proceed.', 'alert', 'Alert');
      return;
    }
    if (!adminPassword.trim()) {
      showAlert('Please enter your administrator password for verification.', 'alert', 'Alert');
      return;
    }

    setSubmitting(true);
    try {
      let targetIds: string[] = [];
      if (tab === 'users') targetIds = Array.from(selectedUsers);
      else if (tab === 'templates') targetIds = Array.from(selectedTemplates);

      const res = await authenticatedFetch('/api/biometric-sync/device/delete-management', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId,
          deviceIp,
          devicePort,
          commKey,
          operation: activeOperation,
          targetIds,
          scope: 'all',
          dateRange: null,
          adminPassword,
          confirmed: confirmedCheckbox,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.message || 'Validation failed');
      }

      setPreviewResult(data);
      showAlert(
        `Safety preview validated successfully. Backup #${data.backupId ?? backupProtection?.backupId ?? ''} is verified and protected.`,
        'info'
      );
    } catch (err: any) {
      showAlert(err.message || 'Operation failed', 'alert', 'Alert');
    } finally {
      setSubmitting(false);
    }
  };

  // Execute Live Hardware Deletion (POST with executeLive: true)
  const handleExecuteLive = async () => {
    if (!confirmedCheckbox) {
      showAlert('Please check the confirmation box to proceed.', 'alert', 'Alert');
      return;
    }
    if (!adminPassword.trim()) {
      showAlert('Please enter your administrator password for verification.', 'alert', 'Alert');
      return;
    }

    setSubmitting(true);
    try {
      let targetIds: string[] = [];
      if (tab === 'users') targetIds = Array.from(selectedUsers);
      else if (tab === 'templates') targetIds = Array.from(selectedTemplates);

      const res = await authenticatedFetch('/api/biometric-sync/device/delete-management', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId,
          deviceIp,
          devicePort,
          commKey,
          operation: activeOperation,
          targetIds,
          scope: 'all',
          dateRange: null,
          adminPassword,
          confirmed: confirmedCheckbox,
          executeLive: true,
          deactivateInPayPlus: true,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.message || 'Live hardware deletion failed');
      }

      clearApiCache('/api/employee');
      showAlert(data.message || 'Successfully deleted selected record(s) from biometric device hardware.', 'success');
      setShowConfirmModal(false);
      setSelectedUsers(new Set());
      setSelectedTemplates(new Set());
      setPreviewResult(null);
      await fetchData();
    } catch (err: any) {
      showAlert(err.message || 'Live hardware deletion failed', 'alert', 'Alert');
    } finally {
      setSubmitting(false);
    }
  };

  const modalContent = (
    <>
      <div
        className={`relative w-full ${isInline ? 'rounded-2xl bg-white shadow-sm border border-gray-200 overflow-hidden flex flex-col' : 'max-w-5xl overflow-hidden rounded-2xl bg-white shadow-2xl border border-gray-100 flex flex-col max-h-full'} biometric-modal-font`}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-gray-100 px-6 py-4 bg-white text-slate-900">
          <div className="flex items-center space-x-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-rose-50 text-rose-600 border border-rose-100 shrink-0">
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
              </svg>
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="text-lg font-bold text-gray-900 leading-tight">Device Delete Management</h2>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-slate-100 text-slate-800 border border-slate-200 rounded-full text-xs font-mono font-semibold">
                  <span className="w-2 h-2 rounded-full bg-indigo-500 shrink-0" />
                  <span>Target: {targetDeviceLabel}</span>
                </span>
                {backupProtection?.verified && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-full text-xs font-semibold shadow-2xs">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                    <span>
                      <strong>Backup #{backupProtection.backupId} Verified:</strong> {backupProtection.totalUsers} users, {backupProtection.totalTemplates} fingerprints, {backupProtection.totalLogs.toLocaleString()} logs secured.
                    </span>
                  </span>
                )}
              </div>
              <p className="text-sm text-gray-500 mt-0.5">Safely remove records from device terminal with backup protection</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={fetchData}
              disabled={loading}
              className="px-3.5 py-1.5 border border-gray-200 bg-white hover:bg-gray-50 text-gray-700 rounded-lg text-sm font-semibold flex items-center gap-1.5 transition cursor-pointer"
            >
              <svg className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
              Refresh
            </button>
            {!isInline && (
              <button
                onClick={onClose}
                className="text-gray-400 hover:text-gray-700 transition p-1.5 rounded-lg hover:bg-gray-100 cursor-pointer"
                title="Close"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            )}
          </div>
        </div>

        {/* Content Body */}
        <div className="p-6 overflow-y-auto space-y-4 flex-1">
          {/* Backup Protection Warning (only shown if blocked/not verified) */}
          {!backupProtection?.verified && (
            <div className="flex items-center gap-2 px-4 py-2.5 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800">
              <span className="w-2.5 h-2.5 rounded-full bg-red-500 shrink-0" />
              <span><strong>Backup Protection Required:</strong> {backupProtection?.warning || 'Delete operations are blocked until a verified backup is created.'}</span>
            </div>
          )}

          {/* Underline Sub-Tab Navigation */}
          <div className="flex items-center border-b border-gray-200 gap-7">
            <button
              type="button"
              onClick={() => { setTab('users'); setSearchQuery(''); }}
              className={`pb-3 text-sm sm:text-base font-bold transition flex items-center gap-2.5 cursor-pointer border-b-2 -mb-[2px] ${tab === 'users'
                  ? 'border-rose-600 text-rose-600'
                  : 'border-transparent text-gray-500 hover:text-gray-800'
                }`}
            >
              <span>Delete Device Users</span>
              <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${tab === 'users' ? 'bg-rose-100 text-rose-700' : 'bg-gray-100 text-gray-600'}`}>
                {users.length}
              </span>
              {selectedUsers.size > 0 && (
                <span className="px-2 py-0.5 bg-rose-600 text-white rounded-full text-xs font-bold">
                  {selectedUsers.size} sel
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => { setTab('templates'); setSearchQuery(''); }}
              className={`pb-3 text-sm sm:text-base font-bold transition flex items-center gap-2.5 cursor-pointer border-b-2 -mb-[2px] ${tab === 'templates'
                  ? 'border-rose-600 text-rose-600'
                  : 'border-transparent text-gray-500 hover:text-gray-800'
                }`}
            >
              <span>Delete Fingerprints</span>
              <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${tab === 'templates' ? 'bg-rose-100 text-rose-700' : 'bg-gray-100 text-gray-600'}`}>
                {templates.length}
              </span>
              {selectedTemplates.size > 0 && (
                <span className="px-2 py-0.5 bg-rose-600 text-white rounded-full text-xs font-bold">
                  {selectedTemplates.size} sel
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => { setTab('logs'); setSearchQuery(''); }}
              className={`pb-3 text-sm sm:text-base font-bold transition flex items-center gap-2.5 cursor-pointer border-b-2 -mb-[2px] ${tab === 'logs'
                  ? 'border-rose-600 text-rose-600'
                  : 'border-transparent text-gray-500 hover:text-gray-800'
                }`}
            >
              <span>Delete Attendance Logs</span>
              <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${tab === 'logs' ? 'bg-rose-100 text-rose-700' : 'bg-gray-100 text-gray-600'}`}>
                {logsInfo.totalLogs.toLocaleString()}
              </span>
            </button>
          </div>

          {/* Section A: Delete Device Users */}
          {tab === 'users' && (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-sm text-gray-600 font-medium">
                <span className="text-rose-500 font-bold">•</span>
                <span>Deleting an employee removes them from the machine and marks them as <strong>Inactive</strong> in PayPlus.</span>
              </div>

              <div className="flex items-center justify-between gap-3">
                <div className="relative w-72">
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search ID or name..."
                    className="w-full pl-9 pr-3 py-2 border border-gray-200 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-rose-500 bg-white"
                  />
                  <svg className="w-4 h-4 text-gray-400 absolute left-3 top-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                  </svg>
                </div>
                <div className="flex items-center gap-3 text-sm">
                  <button
                    onClick={selectAllRegularUsers}
                    className="text-blue-600 hover:text-blue-800 font-semibold cursor-pointer"
                  >
                    Select All ({users.filter((u) => !u.isSuperAdmin).length})
                  </button>
                  <span className="text-gray-300">|</span>
                  <button
                    onClick={deselectAllUsers}
                    className="text-gray-500 hover:text-gray-700 font-semibold cursor-pointer"
                  >
                    Deselect All
                  </button>
                </div>
              </div>

              <div className="border border-gray-200 rounded-xl overflow-hidden bg-white">
                <div className="max-h-80 overflow-y-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-gray-50 text-xs uppercase font-bold text-gray-700 tracking-wider sticky top-0 border-b border-gray-200">
                      <tr>
                        <th className="p-3 w-10 text-center">Select</th>
                        <th className="p-3">Device User ID</th>
                        <th className="p-3">Name</th>
                        <th className="p-3">Role</th>
                        <th className="p-3">Enrolled Biometrics</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {filteredUsers.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="p-8 text-center text-gray-400 font-medium">
                            No matching users found.
                          </td>
                        </tr>
                      ) : (
                        filteredUsers.map((u) => {
                          const isSelected = selectedUsers.has(u.userId);
                          return (
                            <tr
                              key={u.userId}
                              className={`hover:bg-gray-50/70 transition ${u.isSuperAdmin ? 'bg-amber-50/30' : isSelected ? 'bg-rose-50/30' : ''
                                }`}
                            >
                              <td className="p-3 text-center">
                                <input
                                  type="checkbox"
                                  checked={isSelected}
                                  disabled={u.isSuperAdmin}
                                  onChange={() => toggleUser(u.userId, u.isSuperAdmin)}
                                  className="w-4 h-4 rounded border-gray-300 text-rose-600 focus:ring-rose-500 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                                  title={u.isSuperAdmin ? 'Super Admin is protected and cannot be selected' : 'Select user'}
                                />
                              </td>
                              <td className="p-3 font-mono font-bold text-gray-900">
                                {u.userId}
                              </td>
                              <td className="p-3 font-semibold text-gray-900">
                                <div>{u.masterName || u.name}</div>
                                {u.masterName && u.masterName.trim().toLowerCase() !== u.name.trim().toLowerCase() && (
                                  <div className="text-[11px] font-normal text-amber-700">Device name: {u.name}</div>
                                )}
                              </td>
                              <td className="p-3">
                                {u.isSuperAdmin ? (
                                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                                    Super Admin (Protected)
                                  </span>
                                ) : (
                                  <span className="text-gray-600 text-sm">User</span>
                                )}
                              </td>
                              <td className="p-3">
                                {u.hasFingerprint ? (
                                  <span className="text-emerald-700 text-sm font-semibold">
                                    ✓ Fingerprint
                                  </span>
                                ) : (
                                  <span className="text-gray-400 text-sm">Password / Card</span>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* Section B: Delete Fingerprint Templates */}
          {tab === 'templates' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="relative w-72">
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search ID or name..."
                    className="w-full pl-9 pr-3 py-2 border border-gray-200 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-rose-500 bg-white"
                  />
                  <svg className="w-4 h-4 text-gray-400 absolute left-3 top-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                  </svg>
                </div>
                <div className="flex items-center gap-3 text-sm">
                  <button
                    onClick={selectAllTemplates}
                    className="text-blue-600 hover:text-blue-800 font-semibold cursor-pointer"
                  >
                    Select All ({templates.filter((t) => !t.isSuperAdmin).length})
                  </button>
                  <span className="text-gray-300">|</span>
                  <button
                    onClick={deselectAllTemplates}
                    className="text-gray-500 hover:text-gray-700 font-semibold cursor-pointer"
                  >
                    Deselect All
                  </button>
                </div>
              </div>

              <div className="border border-gray-200 rounded-xl overflow-hidden bg-white">
                <div className="max-h-80 overflow-y-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-gray-50 text-xs uppercase font-bold text-gray-700 tracking-wider sticky top-0 border-b border-gray-200">
                      <tr>
                        <th className="p-3 w-10 text-center">Select</th>
                        <th className="p-3">User ID</th>
                        <th className="p-3">Employee Name</th>
                        <th className="p-3">Finger Index</th>
                        <th className="p-3">Backup Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {filteredTemplates.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="p-8 text-center text-gray-400 font-medium">
                            No matching fingerprint templates found.
                          </td>
                        </tr>
                      ) : (
                        filteredTemplates.map((t) => {
                          const key = `${t.userId}#${t.fingerIndex}`;
                          const isSelected = selectedTemplates.has(key);
                          return (
                            <tr
                              key={key}
                              className={`hover:bg-gray-50/70 transition ${t.isSuperAdmin ? 'bg-amber-50/30' : isSelected ? 'bg-rose-50/30' : ''
                                }`}
                            >
                              <td className="p-3 text-center">
                                <input
                                  type="checkbox"
                                  checked={isSelected}
                                  disabled={t.isSuperAdmin}
                                  onChange={() => toggleTemplate(key, t.isSuperAdmin)}
                                  className="w-4 h-4 rounded border-gray-300 text-rose-600 focus:ring-rose-500 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                                  title={t.isSuperAdmin ? 'Super Admin template is protected and cannot be deleted' : 'Select template'}
                                />
                              </td>
                              <td className="p-3 font-mono font-bold text-gray-900">
                                {t.userId}
                              </td>
                              <td className="p-3 font-semibold text-gray-900">
                                <div className="flex items-center gap-2">
                                  <div>
                                    <div>{t.masterName || t.name}</div>
                                    {t.masterName && t.masterName.trim().toLowerCase() !== t.name.trim().toLowerCase() && (
                                      <div className="text-[11px] font-normal text-amber-700">Device name: {t.name}</div>
                                    )}
                                  </div>
                                  {t.isSuperAdmin && (
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                                      Super Admin
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="p-3">
                                <span className="font-mono text-gray-800 bg-gray-100 px-2.5 py-0.5 rounded text-xs font-semibold">
                                  Finger #{t.fingerIndex}
                                </span>
                              </td>
                              <td className="p-3">
                                <span className="text-emerald-700 text-sm font-semibold">
                                  Backed up ({t.templateSize || 1152} bytes)
                                </span>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* Section C: Delete Attendance Logs */}
          {tab === 'logs' && (
            <div className="space-y-4">
              <div className="p-6 bg-slate-50 rounded-2xl border border-slate-200 space-y-4">
                <div className="flex items-start gap-3.5">
                  <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center shrink-0 border border-rose-100">
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                    </svg>
                  </div>
                  <div className="flex-1">
                    <div className="flex items-center justify-between">
                      <h4 className="text-base sm:text-lg font-bold text-slate-900">Clear Device Attendance Logs</h4>
                      <span className="text-sm font-bold font-mono text-rose-700 bg-white px-3.5 py-1 rounded-lg border border-slate-200 shadow-2xs">
                        {logsInfo.totalLogs.toLocaleString()} Logs on Terminal
                      </span>
                    </div>
                    <p className="text-sm text-slate-600 mt-1.5 leading-relaxed font-medium">
                      Clears attendance logs stored in the biometric machine&apos;s local memory to free up device space.
                    </p>
                  </div>
                </div>

                {/* Cloud Safety Guarantee Notice */}
                <div className="p-4 bg-blue-50/80 border border-blue-200/80 rounded-xl flex items-center gap-3 text-sm text-blue-900 font-medium">
                  <span className="flex h-5 w-5 items-center justify-center rounded-full bg-blue-600 text-white text-xs font-bold shrink-0">✓</span>
                  <span className="leading-relaxed">
                    <strong>PayPlus Cloud Data is 100% Safe:</strong> Clearing attendance logs from this biometric hardware does not delete or alter any punch records already imported into PayPlus.
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer Toolbar */}
        <div className="flex items-center justify-between border-t border-gray-200 px-6 py-4 bg-gray-50/70">
          <div className="flex items-center gap-2.5 text-sm text-gray-700 font-medium">
            <span>Selected for deletion:</span>
            <span className="font-bold font-mono text-gray-900 bg-white px-3 py-1 rounded-lg border border-gray-200">
              {typeof activeSelectedCount === 'number' ? `${activeSelectedCount} item(s)` : activeSelectedCount}
            </span>
          </div>

          <div className="flex items-center gap-3">
            {!isInline && (
              <button
                onClick={onClose}
                className="px-5 py-2.5 border border-gray-200 bg-white hover:bg-gray-50 rounded-xl text-sm font-semibold text-gray-700 transition cursor-pointer"
              >
                Cancel
              </button>
            )}
            <button
              onClick={handleOpenConfirm}
              disabled={
                loading ||
                !backupProtection?.verified ||
                (tab === 'users' && selectedUsers.size === 0) ||
                (tab === 'templates' && selectedTemplates.size === 0) ||
                (tab === 'logs' && logsInfo.totalLogs === 0)
              }
              className="px-5 py-2.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-sm font-bold disabled:opacity-40 transition flex items-center gap-2 cursor-pointer shadow-xs"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
              </svg>
              <span>
                {tab === 'users'
                  ? selectedUsers.size > 0 ? `Delete Selected Users (${selectedUsers.size})` : 'Delete Selected Users'
                  : tab === 'templates'
                    ? selectedTemplates.size > 0 ? `Delete Selected Templates (${selectedTemplates.size})` : 'Delete Selected Templates'
                    : `Clear Device Logs (${logsInfo.totalLogs.toLocaleString()})`}
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* Confirmation Dialog */}
      {showConfirmModal && (
        <div className="fixed top-[44px] bottom-[24px] inset-x-0 z-[1200] bg-black/60 flex items-center justify-center p-3 sm:p-4 biometric-modal-font">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden flex flex-col border border-gray-100 biometric-modal-font animate-in fade-in zoom-in-95 duration-200">
            {/* Modal Header */}
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between bg-white">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center shrink-0 border border-rose-100">
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                  </svg>
                </div>
                <div>
                  <h3 className="text-lg font-bold text-slate-900">Confirm Deletion</h3>                </div>
              </div>
              <button
                onClick={() => setShowConfirmModal(false)}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 transition cursor-pointer"
              >
                ✕
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 space-y-4 bg-white">
              {/* Selected Count & PayPlus Notice Card */}
              <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200/80 space-y-2.5">
                <div className="flex items-center justify-between text-sm gap-2">
                  <span className="text-slate-700 font-medium shrink-0">Target Device:</span>
                  <span
                    className="font-bold text-rose-700 font-mono bg-white px-3 py-1 rounded-lg border border-rose-200 shadow-2xs truncate max-w-[230px]"
                    title={targetDeviceLabel}
                  >
                    {targetDeviceLabel}
                  </span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-slate-700 font-medium">Selected to delete:</span>
                  <span className="font-bold text-slate-900 font-mono bg-white px-3 py-1 rounded-lg border border-slate-200 shadow-2xs">
                    {typeof activeSelectedCount === 'number' ? `${activeSelectedCount} item(s)` : activeSelectedCount}
                  </span>
                </div>

                {activeOperation === 'DELETE_USERS' && (
                  <div className="text-sm text-rose-800 bg-rose-50 p-3 rounded-lg border border-rose-200 flex items-start gap-2.5">
                    <span className="flex h-4 w-4 items-center justify-center rounded-full bg-rose-600 text-white text-[10px] shrink-0 font-bold mt-0.5">✓</span>
                    <span className="leading-relaxed font-medium">
                      Employee will be deleted from device &amp; automatically marked as <strong>INACTIVE</strong> in PayPlus.
                    </span>
                  </div>
                )}

                {activeOperation === 'DELETE_LOGS' && (
                  <div className="text-sm text-blue-800 bg-blue-50 p-3 rounded-lg border border-blue-200 flex items-start gap-2.5">
                    <span className="flex h-4 w-4 items-center justify-center rounded-full bg-blue-600 text-white text-[10px] shrink-0 font-bold mt-0.5">✓</span>
                    <span className="leading-relaxed font-medium">
                      Attendance records already synced to PayPlus remain completely safe.
                    </span>
                  </div>
                )}
              </div>

              {/* Administrator Password */}
              <div>
                <label className="block text-sm font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                  Admin Password <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={adminPassword}
                    onChange={(e) => setAdminPassword(e.target.value)}
                    placeholder="Enter admin password..."
                    className="w-full pl-3.5 pr-10 py-2.5 border border-slate-200 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-rose-500 bg-white"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute inset-y-0 right-0 flex items-center pr-3 text-slate-400 hover:text-slate-700 transition cursor-pointer"
                  >
                    {showPassword ? (
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l18 18" />
                      </svg>
                    ) : (
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                      </svg>
                    )}
                  </button>
                </div>
              </div>

              {/* Confirmation Checkbox */}
              <label className="flex items-start gap-2.5 text-sm text-slate-700 cursor-pointer pt-0.5">
                <input
                  type="checkbox"
                  checked={confirmedCheckbox}
                  onChange={(e) => setConfirmedCheckbox(e.target.checked)}
                  className="rounded border-slate-300 text-rose-600 focus:ring-rose-500 mt-0.5 w-4 h-4 cursor-pointer"
                />
                <span className="leading-snug select-none font-medium">
                  I confirm that I want to delete the selected record(s).
                </span>
              </label>
            </div>

            {/* Modal Footer */}
            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-100 flex justify-end items-center gap-2.5">
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                className="px-4 py-2.5 border border-slate-200 bg-white rounded-xl text-sm font-semibold text-slate-700 hover:bg-slate-50 transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleExecuteLive}
                disabled={submitting || !confirmedCheckbox || !adminPassword.trim()}
                className="px-5 py-2.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-sm font-bold disabled:opacity-40 transition flex items-center gap-1.5 shadow-sm shadow-rose-500/20 cursor-pointer"
              >
                {submitting ? (
                  <>
                    <svg className="animate-spin -ml-1 mr-1 h-3.5 w-3.5 text-white" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth={4}></circle>
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"></path>
                    </svg>
                    Deleting…
                  </>
                ) : (
                  'Confirm & Delete'
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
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

