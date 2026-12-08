import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { authenticatedFetch } from '@/app/utils/authHelper';
import { useModal } from '@/components/ModalProvider';

interface Props {
  companyId: string | number;
  deviceIp: string;
  devicePort: number;
  commKey?: number;
  serial?: string;
  onClose: () => void;
  isInline?: boolean;
}

interface EmployeeItem {
  id: number;
  employeeId: number;
  employeeCode: string;
  name: string;
  mappedDeviceUserId: string | null;
  deviceUserName: string | null;
  status: 'MATCHED' | 'UNMAPPED' | 'CONFLICT' | 'SUGGESTED';
  isExplicitlySaved: boolean;
}

interface DeviceUser {
  userId: string;
  name: string;
  role?: number;
}

interface PushResponse {
  success: boolean;
  message: string;
  totalRequested: number;
  pushedCount?: number;
  updatedNameCount?: number;
  alreadyEnrolledCount?: number;
  verifiedCount: number;
  pendingCount: number;
  verified: string[];
  pending: string[];
}

function normalizeDeviceNameCompare(name: string | null | undefined): string {
  return String(name || '')
    .replace(/[^\x20-\x7E]/g, '')
    .trim()
    .slice(0, 24)
    .toLowerCase();
}

export default function EmployeeMappingModal({
  companyId,
  deviceIp,
  devicePort,
  commKey = 0,
  serial,
  onClose,
  isInline = false,
}: Props) {
  const { showAlert } = useModal();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [employees, setEmployees] = useState<EmployeeItem[]>([]);
  const [deviceUsers, setDeviceUsers] = useState<DeviceUser[]>([]);
  const [draftMappings, setDraftMappings] = useState<Record<number, string | null>>({});
  const [customInputMode, setCustomInputMode] = useState<Record<number, boolean>>({});
  const [selectedForPush, setSelectedForPush] = useState<Set<number>>(new Set());

  const [filterStatus, setFilterStatus] = useState<'ALL' | 'MATCHED' | 'SUGGESTED' | 'UNMAPPED' | 'CONFLICT'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [showSavePreview, setShowSavePreview] = useState(false);
  const [showPushConfirm, setShowPushConfirm] = useState(false);
  const [pushResult, setPushResult] = useState<PushResponse | null>(null);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  // 1. Fetch Mapping Master Data
  const fetchMappingData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const url = `/api/biometric-sync/device/mapping?companyId=${encodeURIComponent(companyId)}&deviceIp=${encodeURIComponent(deviceIp)}&devicePort=${devicePort}&commKey=${commKey}`;
      const res = await authenticatedFetch(url);
      const data = await res.json();

      if (!res.ok || !data.success) {
        throw new Error(data.message || 'Failed to load employee mapping data');
      }

      setEmployees(data.employees || []);
      setDeviceUsers(data.deviceUsers || []);

      // Initialize draft mapping with current server values.
      // RULE: Automatically adopt PayPlus Employee ID as the device ID by default!
      const initialDraft: Record<number, string | null> = {};
      for (const emp of data.employees || []) {
        const val = emp.mappedDeviceUserId ? String(emp.mappedDeviceUserId).trim() : String(emp.employeeId);
        initialDraft[emp.employeeId] = val;
      }
      setDraftMappings(initialDraft);
    } catch (err: any) {
      setError(err.message || 'Error fetching mapping data');
    } finally {
      setLoading(false);
    }
  }, [companyId, deviceIp, devicePort, commKey]);

  useEffect(() => {
    fetchMappingData();
  }, [fetchMappingData]);

  // Lookup map: Device User ID -> Device User Name
  const deviceUserMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const du of deviceUsers) {
      map.set(String(du.userId), du.name);
    }
    return map;
  }, [deviceUsers]);

  // Duplicate Device User ID validation across draft state
  const { duplicateDeviceUserIds, employeeStatusMap } = useMemo(() => {
    const usageCount = new Map<string, number[]>(); // bioId -> empIds[]

    for (const emp of employees) {
      const bioId = draftMappings[emp.employeeId];
      if (bioId && bioId.trim()) {
        const clean = bioId.trim();
        const existing = usageCount.get(clean) || [];
        existing.push(emp.employeeId);
        usageCount.set(clean, existing);
      }
    }

    const duplicates = new Set<string>();
    usageCount.forEach((empIds, bioId) => {
      if (empIds.length > 1) {
        duplicates.add(bioId);
      }
    });

    const statusMap = new Map<number, 'MATCHED' | 'SUGGESTED' | 'UNMAPPED' | 'CONFLICT'>();

    for (const emp of employees) {
      const bioId = draftMappings[emp.employeeId];
      if (bioId && duplicates.has(bioId.trim())) {
        statusMap.set(emp.employeeId, 'CONFLICT');
      } else if (bioId) {
        if (emp.isExplicitlySaved && bioId === emp.mappedDeviceUserId) {
          statusMap.set(emp.employeeId, 'MATCHED');
        } else if (bioId === String(emp.employeeId)) {
          statusMap.set(emp.employeeId, 'MATCHED');
        } else {
          statusMap.set(emp.employeeId, 'SUGGESTED');
        }
      } else {
        statusMap.set(emp.employeeId, 'UNMAPPED');
      }
    }

    return { duplicateDeviceUserIds: duplicates, employeeStatusMap: statusMap };
  }, [employees, draftMappings]);

  // Computed summary counts
  const stats = useMemo(() => {
    let matched = 0;
    let suggested = 0;
    let unmapped = 0;
    let conflict = 0;

    employees.forEach((emp) => {
      const st = employeeStatusMap.get(emp.employeeId) || 'UNMAPPED';
      if (st === 'MATCHED') matched++;
      else if (st === 'SUGGESTED') suggested++;
      else if (st === 'CONFLICT') conflict++;
      else unmapped++;
    });

    return { total: employees.length, matched, suggested, unmapped, conflict };
  }, [employees, employeeStatusMap]);

  // Filtered employees list
  const filteredEmployees = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    return employees.filter((emp) => {
      const st = employeeStatusMap.get(emp.employeeId) || 'UNMAPPED';
      if (filterStatus !== 'ALL' && st !== filterStatus) return false;

      if (!q) return true;
      const matchName = emp.name.toLowerCase().includes(q);
      const matchCode = emp.employeeCode.toLowerCase().includes(q);
      const matchId = String(emp.employeeId).includes(q);
      const bioId = draftMappings[emp.employeeId];
      const matchBioId = bioId ? bioId.toLowerCase().includes(q) : false;

      return matchName || matchCode || matchId || matchBioId;
    });
  }, [employees, employeeStatusMap, filterStatus, searchQuery, draftMappings]);

  // Handle single mapping change
  const handleBioIdChange = (empId: number, val: string) => {
    const cleaned = val.trim() ? val.trim() : null;
    setDraftMappings((prev) => ({
      ...prev,
      [empId]: cleaned,
    }));
  };

  // Auto-Suggest Matches based on exact ID and clean name matching
  const handleAutoSuggest = () => {
    let suggestedCount = 0;
    const newDraft = { ...draftMappings };

    // Build set of already assigned Device User IDs
    const assignedDeviceIds = new Set<string>();
    Object.values(newDraft).forEach((val) => {
      if (val) assignedDeviceIds.add(val);
    });

    for (const emp of employees) {
      const current = newDraft[emp.employeeId];
      if (current) continue; // Already mapped

      // 1. Try matching by exact ID
      const empIdStr = String(emp.employeeId);
      if (deviceUserMap.has(empIdStr) && !assignedDeviceIds.has(empIdStr)) {
        newDraft[emp.employeeId] = empIdStr;
        assignedDeviceIds.add(empIdStr);
        suggestedCount++;
        continue;
      }

      // 2. Try matching by name
      const cleanEmpName = emp.name.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (!cleanEmpName) continue;

      let nameMatched = false;
      for (const du of deviceUsers) {
        if (assignedDeviceIds.has(du.userId)) continue;
        const cleanDevName = du.name.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (cleanDevName && (cleanEmpName === cleanDevName || cleanEmpName.includes(cleanDevName) || cleanDevName.includes(cleanEmpName))) {
          newDraft[emp.employeeId] = du.userId;
          assignedDeviceIds.add(du.userId);
          suggestedCount++;
          nameMatched = true;
          break;
        }
      }

      // 3. For any remaining unmapped employee: Automatically suggest their PayPlus Employee ID as the Device ID!
      if (!nameMatched && !newDraft[emp.employeeId] && !assignedDeviceIds.has(empIdStr)) {
        newDraft[emp.employeeId] = empIdStr;
        assignedDeviceIds.add(empIdStr);
        suggestedCount++;
      }
    }

    setDraftMappings(newDraft);
    showAlert(`Auto-suggested ${suggestedCount} match(es). Review and save when ready.`, 'info');
  };

  // Reset drafts to default state
  const handleResetDrafts = () => {
    const initial: Record<number, string | null> = {};
    for (const emp of employees) {
      initial[emp.employeeId] = emp.mappedDeviceUserId ? String(emp.mappedDeviceUserId).trim() : String(emp.employeeId);
    }
    setDraftMappings(initial);
    showAlert('Reset mapping draft to default PayPlus Employee IDs.', 'info');
  };

  // Save Mappings (POST)
  const handleConfirmSave = async () => {
    if (duplicateDeviceUserIds.size > 0) {
      showAlert('Cannot save: Duplicate Device User IDs exist. Each employee must have a unique Biometric ID.', 'error');
      return;
    }

    setSaving(true);
    setShowSavePreview(false);
    try {
      const payloadMappings = employees.map((emp) => ({
        employeeId: emp.employeeId,
        deviceUserId: draftMappings[emp.employeeId] || null,
      }));

      const res = await authenticatedFetch('/api/biometric-sync/device/mapping', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId,
          mappings: payloadMappings,
          serial: serial || null,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.message || 'Failed to save mappings');
      }

      showAlert(data.message || 'Mappings successfully saved.', 'success');
      await fetchMappingData();
    } catch (err: any) {
      showAlert(err.message || 'Failed to save mappings', 'error');
    } finally {
      setSaving(false);
    }
  };

  // Push Selected Employees (PUT)
  const handleExecutePush = async () => {
    const empIdsToPush = Array.from(selectedForPush);
    if (empIdsToPush.length === 0) {
      showAlert('Select at least one employee to push.', 'error');
      return;
    }

    setPushing(true);
    setPushResult(null);
    setShowPushConfirm(false);

    try {
      // 1. Auto-save any active draft mappings for the selected employees before pushing
      const mappingsToSave: Array<{ employeeId: number; deviceUserId: string | null }> = [];
      for (const empId of empIdsToPush) {
        const draft = draftMappings[empId];
        if (draft) {
          mappingsToSave.push({ employeeId: empId, deviceUserId: draft.trim() });
        }
      }

      if (mappingsToSave.length > 0) {
        await authenticatedFetch('/api/biometric-sync/device/mapping', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            companyId,
            mappings: mappingsToSave,
            serial: serial || null,
          }),
        });
      }

      // 2. Execute push / name sync to biometric device
      const shouldUpdateNames = empIdsToPush.some((empId) => {
        const emp = employees.find((item) => item.employeeId === empId);
        const bioId = draftMappings[empId];
        const devName = bioId ? deviceUserMap.get(bioId) || null : null;
        return Boolean(
          emp &&
          devName &&
          normalizeDeviceNameCompare(emp.name) !== normalizeDeviceNameCompare(devName)
        );
      });

      const res = await authenticatedFetch('/api/biometric-sync/device/mapping', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId,
          employeeIds: empIdsToPush,
          deviceIp,
          devicePort,
          commKey,
          updateExistingNames: shouldUpdateNames,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.message || 'Failed to execute employee push');
      }

      setPushResult(data);
      setSelectedForPush(new Set()); // Auto-clear checked items after successful push

      // Instantly register successfully pushed / renamed employees in local device state
      if (data.results && Array.isArray(data.results)) {
        const newlyEnrolled: DeviceUser[] = [];
        for (const item of data.results) {
          if (
            item.status === 'PUSHED_AND_VERIFIED' ||
            item.status === 'NAME_UPDATED_AND_VERIFIED' ||
            item.status === 'ALREADY_ENROLLED'
          ) {
            newlyEnrolled.push({
              userId: String(item.deviceUserId),
              name: item.name || `User ${item.deviceUserId}`,
              role: 0,
            });
          }
        }
        if (newlyEnrolled.length > 0) {
          setDeviceUsers((prev) => {
            const map = new Map(prev.map((u) => [u.userId, u]));
            for (const ne of newlyEnrolled) {
              map.set(ne.userId, ne);
            }
            return Array.from(map.values());
          });
        }
      }

      const updatedNames = Number(data.updatedNameCount || 0);
      const pushed = Number(data.pushedCount || 0);
      const alreadyEnrolled = Number(data.alreadyEnrolledCount || 0);

      if (updatedNames > 0 || pushed > 0) {
        const parts: string[] = [];
        if (pushed > 0) parts.push(`${pushed} newly pushed`);
        if (updatedNames > 0) parts.push(`${updatedNames} device name(s) updated with biometrics preserved`);
        if (alreadyEnrolled > 0) parts.push(`${alreadyEnrolled} unchanged`);
        showAlert(`Sync completed: ${parts.join(', ')}.`, 'success', 'Push Completed');
      } else if (alreadyEnrolled > 0) {
        showAlert(`All ${alreadyEnrolled} selected employee(s) are already up to date on the biometric machine (records and fingerprints preserved untouched).`, 'info', 'Already Enrolled');
      } else {
        showAlert(`Employee push verification complete: ${data.verifiedCount} verified on terminal.`, 'success');
      }
      await fetchMappingData();
    } catch (err: any) {
      showAlert(err.message || 'Failed to push employees to device', 'error');
    } finally {
      setPushing(false);
    }
  };

  // Toggle selection for push
  const toggleSelectPush = (empId: number) => {
    setSelectedForPush((prev) => {
      const next = new Set(prev);
      if (next.has(empId)) next.delete(empId);
      else next.add(empId);
      return next;
    });
  };

  const selectAllFiltered = () => {
    const next = new Set(selectedForPush);
    filteredEmployees.forEach((emp) => next.add(emp.employeeId));
    setSelectedForPush(next);
  };

  const deselectAll = () => {
    setSelectedForPush(new Set());
  };

  const modalContent = (
    <>
      <div className={`relative w-full ${isInline ? 'rounded-2xl bg-white shadow-sm border border-gray-200 overflow-hidden flex flex-col' : 'max-w-6xl overflow-hidden rounded-2xl bg-white shadow-2xl border border-gray-100 flex flex-col max-h-full'} biometric-modal-font`}>
        {/* Active Push Animation & Progress Overlay */}
        {pushing && (
          <div className="absolute inset-0 z-50 bg-slate-950/75 backdrop-blur-[4px] flex flex-col items-center justify-center p-6 animate-in fade-in duration-200">
            <div className="bg-white p-6 rounded-2xl shadow-2xl border border-slate-100 flex flex-col items-center max-w-lg w-full text-center space-y-4 animate-in zoom-in-95 duration-200 max-h-[85vh] overflow-hidden">
              {/* Animated Device Push Pulse Rings */}
              <div className="relative flex items-center justify-center shrink-0">
                <div className="absolute w-20 h-20 bg-indigo-500/20 rounded-full animate-ping duration-1000" />
                <div className="absolute w-16 h-16 bg-indigo-500/30 rounded-full animate-pulse" />
                <div className="relative w-14 h-14 bg-gradient-to-tr from-indigo-700 to-indigo-500 text-white rounded-2xl flex items-center justify-center shadow-lg shadow-indigo-500/40">
                  <svg className="w-7 h-7 animate-bounce" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                  </svg>
                </div>
              </div>

              <div className="w-full shrink-0">
                <h3 className="text-base font-bold text-slate-900 tracking-tight">
                  Pushing Employee Records to Biometric Machine
                </h3>
              </div>

              {/* Full Data View for Pushing Employees with auto-scroll */}
              {(() => {
                const pushingList = employees.filter((e) => selectedForPush.has(e.employeeId));
                if (pushingList.length === 0) return null;
                return (
                  <div className="w-full bg-slate-50 rounded-xl border border-slate-200 text-left overflow-hidden flex flex-col shrink-0 shadow-2xs">
                    {/* Fixed Header Bar: Stays fixed on top, items scroll cleanly beneath without overlapping */}
                    <div className="px-3.5 py-2.5 bg-slate-100 border-b border-slate-200 flex justify-between items-center shrink-0">
                      <span className="text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                        Employee Data being pushed ({pushingList.length}):
                      </span>
                      {pushingList.length > 2 && (
                        <span className="text-[10px] text-slate-500 font-medium">Scroll to view all ↓</span>
                      )}
                    </div>
                    {/* Scrollable Items Container */}
                    <div className="p-2.5 space-y-2 max-h-48 overflow-y-auto overscroll-contain pr-2">
                      {pushingList.map((emp) => {
                        const bioId = draftMappings[emp.employeeId] || emp.mappedDeviceUserId || emp.employeeId;
                        return (
                          <div key={emp.employeeId} className="bg-white p-2.5 rounded-lg border border-slate-200 flex items-center justify-between gap-3 text-xs shadow-2xs">
                            <div className="min-w-0 flex-1">
                              <div className="font-bold text-slate-900 truncate" title={emp.name}>{emp.name}</div>
                              <div className="text-[11px] text-slate-500 font-mono mt-0.5 truncate">
                                Code: <span className="font-semibold text-slate-700">{emp.employeeCode}</span> • PayPlus ID: <span className="font-semibold text-slate-700">#{emp.employeeId}</span>
                              </div>
                            </div>
                            <div className="shrink-0 text-right">
                              <span className="inline-block px-2 py-0.5 bg-indigo-50 text-indigo-700 border border-indigo-200 rounded font-mono font-bold text-[11px]">
                                Device ID: {bioId}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}

              {/* Animated Progress Bar */}
              <div className="w-full bg-slate-100 rounded-full h-2 overflow-hidden relative shrink-0">
                <div className="absolute inset-0 bg-gradient-to-r from-indigo-500 via-blue-500 to-indigo-600 rounded-full animate-pulse" />
              </div>

              <div className="flex items-center gap-2 text-xs font-semibold text-indigo-700 bg-indigo-50 px-3.5 py-1.5 rounded-full border border-indigo-100 shrink-0">
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-indigo-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-indigo-600"></span>
                </span>
                <span>Connecting &amp; Verifying on Terminal</span>
              </div>
            </div>
          </div>
        )}

        {/* Header */}
        <div className="flex items-center justify-between border-b border-indigo-100/90 px-6 py-4 bg-gradient-to-r from-indigo-50/80 via-purple-50/40 to-white text-slate-900">
          <div className="flex items-center space-x-3.5">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm shadow-indigo-500/30 shrink-0">
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
              </svg>
            </div>
            <div>
              <div className="flex items-center gap-2.5">
                <h2 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900">Employee Biometric ID Mapping &amp; Push</h2>
                </div>
              <p className="text-sm text-slate-600 mt-1 font-medium">
                Map employee profiles to biometric device and securely enroll new staff while preserving all existing device records.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={fetchMappingData}
              disabled={loading}
              className="px-3.5 py-2 border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 hover:text-slate-900 rounded-xl text-sm font-semibold flex items-center gap-1.5 transition shadow-xs cursor-pointer"
            >
              <svg className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
              Refresh
            </button>
            {!isInline && (
              <button
                onClick={onClose}
                className="text-slate-400 hover:text-slate-700 transition p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer"
                title="Close Modal"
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
          {/* Summary Cards */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
              <div className="text-xs font-bold text-slate-500 uppercase tracking-wider">Active Employees</div>
              <div className="text-2xl font-bold font-mono text-slate-800 mt-1">{stats.total}</div>
            </div>
            <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl">
              <div className="text-xs font-bold text-emerald-600 uppercase tracking-wider">Saved Matches</div>
              <div className="text-2xl font-bold font-mono text-emerald-700 mt-1">{stats.matched}</div>
            </div>
            <div className="p-3.5 bg-blue-50 border border-blue-200 rounded-xl">
              <div className="text-xs font-bold text-blue-600 uppercase tracking-wider">Suggested / Draft</div>
              <div className="text-2xl font-bold font-mono text-blue-700 mt-1">{stats.suggested}</div>
            </div>
            <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl">
              <div className="text-xs font-bold text-amber-600 uppercase tracking-wider">Unmapped</div>
              <div className="text-2xl font-bold font-mono text-amber-700 mt-1">{stats.unmapped}</div>
            </div>
            <div className={`p-3.5 rounded-xl border ${stats.conflict > 0 ? 'bg-red-50 border-red-300' : 'bg-gray-50 border-gray-200'}`} title="Employees assigned with duplicate/same biometric device IDs">
              <div className={`text-xs font-bold uppercase tracking-wider ${stats.conflict > 0 ? 'text-red-600' : 'text-gray-400'}`}>Duplicate IDs</div>
              <div className={`text-2xl font-bold font-mono mt-1 ${stats.conflict > 0 ? 'text-red-700' : 'text-gray-400'}`}>{stats.conflict}</div>
            </div>
          </div>

          {/* Conflict Warning Alert */}
          {duplicateDeviceUserIds.size > 0 && (
            <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800 flex items-start gap-3">
              <svg className="w-5 h-5 text-red-600 shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
              </svg>
              <div>
                <span className="font-bold">Duplicate Biometric ID Detected:</span>
                <p className="mt-1 leading-relaxed">
                  Device User ID(s) <span className="font-mono font-semibold">[{Array.from(duplicateDeviceUserIds).join(', ')}]</span> are assigned to multiple employees. Each employee must have a unique Biometric ID. Saving is paused until this is corrected.
                </p>
              </div>
            </div>
          )}

          {/* Push Result Banner */}
          {pushResult && (
            <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl text-sm text-emerald-900 space-y-2">
              <div className="flex items-center justify-between font-bold">
                <span className="flex items-center gap-2">
                  <svg className="w-5 h-5 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                  </svg>
                  Read-Back Verification Completed: {pushResult.verifiedCount} of {pushResult.totalRequested} records verified on device.
                </span>
                <button onClick={() => setPushResult(null)} className="text-emerald-700 hover:text-emerald-900 font-semibold text-xs cursor-pointer">Dismiss</button>
              </div>
              {pushResult.verified.length > 0 && (
                <div className="text-xs text-emerald-800 font-mono max-h-28 overflow-y-auto space-y-1 border border-emerald-100 bg-white/70 p-2.5 rounded-lg">
                  {pushResult.verified.map((v, i) => (
                    <div key={i}>✓ {v}</div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 bg-gray-50 p-3.5 rounded-xl border border-gray-200">
            {/* Filter Tabs */}
            <div className="flex flex-wrap gap-1 bg-white p-1 rounded-lg border border-gray-200 text-sm">
              {(['ALL', 'MATCHED', 'SUGGESTED', 'UNMAPPED', 'CONFLICT'] as const).map((st) => (
                <button
                  key={st}
                  onClick={() => setFilterStatus(st)}
                  className={`px-3 py-1.5 rounded-md font-semibold transition cursor-pointer ${
                    filterStatus === st
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'text-gray-600 hover:text-gray-900 hover:bg-slate-100'
                  }`}
                >
                  {st === 'ALL' ? 'All' : st === 'MATCHED' ? 'Matched' : st === 'SUGGESTED' ? 'Suggested' : st === 'UNMAPPED' ? 'Unmapped' : 'Duplicate IDs'}
                  {st === 'CONFLICT' && stats.conflict > 0 ? ` (${stats.conflict})` : ''}
                </button>
              ))}
            </div>

            {/* Search Input */}
            <div className="relative flex-1 min-w-[220px] max-w-xs">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search name, code, or ID..."
                className="w-full pl-9 pr-3 py-2 border border-gray-200 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
              />
              <svg className="w-4 h-4 text-gray-400 absolute left-3 top-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
            </div>

            {/* Quick Actions */}
            <div className="flex items-center gap-2">
              {employees.some((emp) => {
                const bioId = draftMappings[emp.employeeId];
                const devName = bioId ? deviceUserMap.get(bioId) || null : null;
                return Boolean(devName && normalizeDeviceNameCompare(emp.name) !== normalizeDeviceNameCompare(devName));
              }) && (
                <button
                  onClick={() => {
                    const mismatched = employees
                      .filter((emp) => {
                        const bioId = draftMappings[emp.employeeId];
                        const devName = bioId ? deviceUserMap.get(bioId) || null : null;
                        return Boolean(devName && normalizeDeviceNameCompare(emp.name) !== normalizeDeviceNameCompare(devName));
                      })
                      .map((emp) => emp.employeeId);
                    setSelectedForPush(new Set(mismatched));
                  }}
                  className="px-3 py-2 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-xl text-sm font-semibold transition cursor-pointer"
                  title="Select all employees whose PayPlus name differs from the biometric device"
                >
                  Select Name Mismatches
                </button>
              )}
              <button
                onClick={handleResetDrafts}
                className="px-3 py-2 border border-gray-200 hover:bg-gray-100 text-gray-600 rounded-xl text-sm font-semibold transition cursor-pointer"
                title="Discard unsaved changes and reset to current server state"
              >
                Reset
              </button>
            </div>
          </div>

          {/* Employees Table */}
          <div className="border border-gray-200 rounded-xl overflow-hidden bg-white shadow-sm">
            <div className="max-h-[460px] overflow-y-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-xs font-bold text-slate-700 uppercase tracking-wider border-b border-gray-200 sticky top-0 z-10">
                  <tr>
                    <th className="p-3 w-10 text-center">
                      <input
                        type="checkbox"
                        checked={filteredEmployees.length > 0 && filteredEmployees.every((e) => selectedForPush.has(e.employeeId))}
                        onChange={(e) => (e.target.checked ? selectAllFiltered() : deselectAll())}
                        className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500 w-4 h-4 cursor-pointer"
                        title="Select all filtered for push action"
                      />
                    </th>
                    <th className="p-3">PayPlus Employee</th>                  
                    <th className="p-3">Device User ID</th>
                    <th className="p-3">Device Enrolled Name</th>
                    <th className="p-3">Status</th>
                    <th className="p-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {loading ? (
                    <tr>
                      <td colSpan={7} className="p-8 text-center text-gray-400">
                        <div className="flex items-center justify-center gap-2">
                          <svg className="w-5 h-5 animate-spin text-indigo-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                          </svg>
                          <span>Loading employee mapping data...</span>
                        </div>
                      </td>
                    </tr>
                  ) : filteredEmployees.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="p-8 text-center text-gray-400 italic">
                        No employees found matching the selected filter.
                      </td>
                    </tr>
                  ) : (
                    filteredEmployees.map((emp) => {
                      const currentBioId = draftMappings[emp.employeeId] || '';
                      const status = employeeStatusMap.get(emp.employeeId) || 'UNMAPPED';
                      const isConflicted = status === 'CONFLICT';
                      const deviceName = currentBioId ? deviceUserMap.get(currentBioId) || null : null;
                      const hasNameMismatch = Boolean(
                        deviceName &&
                        emp.name &&
                        normalizeDeviceNameCompare(emp.name) !== normalizeDeviceNameCompare(deviceName)
                      );
                      const isSelected = selectedForPush.has(emp.employeeId);
                      const isCustom = Boolean(customInputMode[emp.employeeId]);

                      return (
                        <tr
                          key={emp.employeeId}
                          className={`hover:bg-slate-50/80 transition ${
                            isConflicted
                              ? 'bg-red-50/70'
                              : isSelected
                              ? 'bg-indigo-50/40'
                              : ''
                          }`}
                        >
                          <td className="p-3 text-center">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => toggleSelectPush(emp.employeeId)}
                              className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500 w-4 h-4 cursor-pointer"
                            />
                          </td>
                          <td className="p-3">
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-800 text-xs">
                                #{emp.employeeId}
                              </span>
                              <span className="font-semibold text-gray-900">{emp.name}</span>
                            </div>
                          </td>
                          <td className="p-3">
                            <div className="flex items-center gap-1.5 max-w-[220px]">
                              {isCustom ? (
                                <input
                                  type="text"
                                  value={currentBioId}
                                  onChange={(e) => handleBioIdChange(emp.employeeId, e.target.value)}
                                  placeholder="Terminal ID"
                                  className={`w-full px-2.5 py-1.5 text-sm rounded-lg border font-mono ${
                                    isConflicted
                                      ? 'border-red-400 bg-red-50 text-red-900 focus:ring-red-500'
                                      : 'border-indigo-300 bg-indigo-50/30 text-gray-800 focus:ring-indigo-500'
                                  }`}
                                />
                              ) : (
                                <select
                                  value={currentBioId}
                                  onChange={(e) => {
                                    if (e.target.value === '__custom__') {
                                      setCustomInputMode((prev) => ({ ...prev, [emp.employeeId]: true }));
                                    } else {
                                      handleBioIdChange(emp.employeeId, e.target.value);
                                    }
                                  }}
                                  className={`w-full px-2.5 py-1.5 text-sm rounded-lg border font-mono ${
                                    isConflicted
                                      ? 'border-red-400 bg-red-50 text-red-900 focus:ring-red-500'
                                      : 'border-gray-200 bg-white text-gray-800 focus:ring-indigo-500'
                                  }`}
                                >
                                  <option value={String(emp.employeeId)}>
                                    ID {emp.employeeId} ({deviceUserMap.get(String(emp.employeeId)) ? `${deviceUserMap.get(String(emp.employeeId))} - PayPlus ID` : 'Auto: PayPlus Employee ID'})
                                  </option>
                                  {deviceUsers
                                    .filter((du) => du.userId !== String(emp.employeeId))
                                    .map((du) => (
                                      <option key={du.userId} value={du.userId}>
                                        ID {du.userId} ({du.name})
                                      </option>
                                    ))}
                                  {currentBioId && currentBioId !== String(emp.employeeId) && !deviceUserMap.has(currentBioId) && (
                                    <option value={currentBioId}>ID {currentBioId} (Custom)</option>
                                  )}
                                  <option value="">-- Clear (Unmapped) --</option>
                                  <option value="__custom__">✏️ Manual / Custom ID...</option>
                                </select>
                              )}

                              {/* Toggle custom input mode */}
                              <button
                                onClick={() => setCustomInputMode((prev) => ({ ...prev, [emp.employeeId]: !isCustom }))}
                                className={`px-2 py-1 rounded-md text-xs font-semibold border transition cursor-pointer ${
                                  isCustom
                                    ? 'bg-indigo-100 text-indigo-700 border-indigo-300'
                                    : 'text-gray-400 hover:text-indigo-600 border-transparent hover:border-gray-200'
                                }`}
                                title={isCustom ? 'Switch to dropdown' : 'Enter custom ID manually'}
                              >
                                {isCustom ? 'List' : '✏️'}
                              </button>

                              {currentBioId && (
                                <button
                                  onClick={() => {
                                    handleBioIdChange(emp.employeeId, '');
                                    setCustomInputMode((prev) => ({ ...prev, [emp.employeeId]: false }));
                                  }}
                                  className="text-gray-400 hover:text-red-600 transition p-1 cursor-pointer"
                                  title="Clear mapping"
                                >
                                  ✕
                                </button>
                              )}
                            </div>
                          </td>
                          <td className="p-3">
                            {deviceName ? (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={`font-medium px-2.5 py-1 rounded-lg text-xs border ${
                                    hasNameMismatch
                                      ? 'text-amber-800 bg-amber-50 border-amber-200'
                                      : 'text-emerald-800 bg-emerald-50 border-emerald-200'
                                  }`}
                                >
                                  {deviceName}
                                </span>
                                {hasNameMismatch && (
                                  <span className="text-[11px] font-semibold text-amber-700" title="Device name differs from Employee Master name">
                                    ≠ Master
                                  </span>
                                )}
                              </div>
                            ) : currentBioId ? (
                              <span className="text-indigo-700 bg-indigo-50 font-medium px-2.5 py-1 rounded-lg text-xs border border-indigo-200/60 inline-flex items-center gap-1">
                                <svg className="w-3.5 h-3.5 text-indigo-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 10l7-7m0 0l7 7m-7-7v18" />
                                </svg>
                                Ready to Push (ID {currentBioId})
                              </span>
                            ) : (
                              <span className="text-gray-300 text-xs">—</span>
                            )}
                          </td>
                          <td className="p-3">
                            {status === 'MATCHED' && (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold bg-emerald-100 text-emerald-800">
                                <svg className="w-3.5 h-3.5 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                                </svg>
                                {deviceName ? 'Matched' : 'Auto-Mapped'}
                              </span>
                            )}
                            {status === 'SUGGESTED' && (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold bg-blue-100 text-blue-800">
                                ⚡ Auto (PayPlus ID)
                              </span>
                            )}
                            {status === 'UNMAPPED' && (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold bg-amber-100 text-amber-800">
                                ⚠ Unmapped
                              </span>
                            )}
                            {status === 'CONFLICT' && (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold bg-red-100 text-red-800 animate-pulse">
                                ⛔ Duplicate ID
                              </span>
                            )}
                          </td>
                          <td className="p-3 text-right">
                            {(!deviceName || hasNameMismatch) && currentBioId && (
                              <button
                                onClick={() => {
                                  setSelectedForPush(new Set([emp.employeeId]));
                                  setShowPushConfirm(true);
                                }}
                                disabled={pushing}
                                className={`px-3 py-1.5 text-xs sm:text-sm font-semibold text-white disabled:opacity-50 rounded-xl shadow-sm transition inline-flex items-center gap-1.5 cursor-pointer ${
                                  hasNameMismatch
                                    ? 'bg-amber-600 hover:bg-amber-700'
                                    : 'bg-indigo-600 hover:bg-indigo-700'
                                }`}
                                title={
                                  hasNameMismatch
                                    ? 'Update terminal name to match Employee Master (preserves fingerprints & logs)'
                                    : 'Push this employee directly to biometric terminal'
                                }
                              >
                                {pushing && selectedForPush.has(emp.employeeId) ? (
                                  <>
                                    <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                                    Pushing
                                  </>
                                ) : (
                                  <>
                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                                    </svg>
                                    {hasNameMismatch ? 'Sync Name' : 'Push to Device'}
                                  </>
                                )}
                              </button>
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

        {/* Footer Toolbar */}
        <div className="flex items-center justify-between border-t border-gray-200 px-6 py-4 bg-gray-50">
          <div className="flex items-center gap-3">
            <span className="text-sm text-gray-700 font-medium">
              Selected for Push: <span className="font-bold text-gray-900 font-mono">{selectedForPush.size}</span> employee(s)
            </span>
            {selectedForPush.size > 0 && (
              <button
                onClick={deselectAll}
                className="text-sm text-slate-600 hover:text-slate-900 underline font-semibold cursor-pointer"
              >
                Clear Selection
              </button>
            )}
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={() => setShowPushConfirm(true)}
              disabled={selectedForPush.size === 0 || pushing}
              className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-bold disabled:opacity-40 transition flex items-center gap-1.5 shadow-sm shadow-indigo-500/20 cursor-pointer"
              title="Push selected employee master records to the physical terminal under distributed lock"
            >
              <svg className={`w-4 h-4 ${pushing ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
              </svg>
              {pushing ? 'Pushing & Verifying' : `Push Selected Employees (${selectedForPush.size})`}
            </button>

            <button
              onClick={() => setShowSavePreview(true)}
              disabled={saving || duplicateDeviceUserIds.size > 0}
              className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-bold disabled:opacity-40 transition flex items-center gap-1.5 shadow-md shadow-indigo-200 cursor-pointer"
            >
              <svg className={`w-4 h-4 ${saving ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-3m-1 4l-3 3m0 0l-3-3m3 3V4" />
              </svg>
              {saving ? 'Saving…' : 'Preview & Save Mappings'}
            </button>
          </div>
        </div>
      </div>

      {/* Save Confirmation Preview Dialog */}
      {showSavePreview && (
        <div className="fixed top-[44px] bottom-[24px] inset-x-0 z-[1200] bg-black/60 flex items-center justify-center p-3 sm:p-4 biometric-modal-font">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-4xl max-h-[90vh] overflow-hidden flex flex-col border border-gray-100 biometric-modal-font">
            <div className="px-6 py-4 bg-gradient-to-r from-indigo-50/90 via-purple-50/40 to-white border-b border-indigo-100 text-slate-900 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900">Confirm Biometric Employee Mappings</h3>
                <p className="text-sm text-slate-500">Preview mapping changes before updating PayPlus database</p>
              </div>
              <button onClick={() => setShowSavePreview(false)} className="text-slate-400 hover:text-slate-700 p-1.5 rounded-lg cursor-pointer">✕</button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4">

              <div className="border border-gray-200 rounded-xl overflow-hidden max-h-96 overflow-y-auto">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 text-xs text-gray-600 font-bold uppercase sticky top-0 border-b border-gray-200">
                    <tr>
                      <th className="p-3 text-left">PayPlus Employee</th>
                      <th className="p-3 text-left">Code</th>
                      <th className="p-3 text-left">Saved ID</th>
                      <th className="p-3 text-left">New Target ID</th>
                      <th className="p-3 text-left">Device Name</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {employees.map((emp) => {
                      const newId = draftMappings[emp.employeeId] || null;
                      const oldId = emp.mappedDeviceUserId || null;
                      const hasChanged = newId !== oldId;
                      const devName = newId ? deviceUserMap.get(newId) || null : null;

                      return (
                        <tr key={emp.employeeId} className={hasChanged ? 'bg-amber-50/60 font-semibold' : ''}>
                          <td className="p-3">#{emp.employeeId} · {emp.name}</td>
                          <td className="p-3 font-mono text-gray-600">{emp.employeeCode}</td>
                          <td className="p-3 font-mono text-gray-400">{oldId || '—'}</td>
                          <td className="p-3 font-mono">
                            {newId ? (
                              <span className="text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded font-bold">{newId}</span>
                            ) : (
                              <span className="text-red-500 font-medium">Unmapped</span>
                            )}
                          </td>
                          <td className="p-3 text-gray-700">{devName || '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="px-6 py-4 bg-gray-50 border-t border-gray-200 flex justify-end gap-2.5">
              <button
                onClick={() => setShowSavePreview(false)}
                className="px-5 py-2.5 border border-gray-200 rounded-xl text-sm font-semibold text-gray-700 hover:bg-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleConfirmSave}
                disabled={saving}
                className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-bold transition shadow-md shadow-indigo-100 cursor-pointer"
              >
                {saving ? 'Saving Mappings…' : 'Confirm & Save Mappings'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Push Confirmation Dialog */}
      {showPushConfirm && (
        <div className="fixed top-[44px] bottom-[24px] inset-x-0 z-[1200] bg-black/60 flex items-center justify-center p-3 sm:p-4 biometric-modal-font">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-xl max-h-full overflow-hidden flex flex-col border border-gray-100 biometric-modal-font">
            <div className="px-6 py-4 bg-gradient-to-r from-indigo-50/90 via-purple-50/40 to-white border-b border-indigo-100 text-slate-900 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900">Push Selected Employees to Terminal</h3>
                <p className="text-sm text-slate-500">Terminal: {deviceIp}:{devicePort}</p>
              </div>
              <button onClick={() => setShowPushConfirm(false)} className="text-slate-400 hover:text-slate-700 p-1.5 rounded-lg cursor-pointer">✕</button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4">
              <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl text-sm text-emerald-950 space-y-1.5">
                <div className="font-bold flex items-center gap-2 text-emerald-900">
                  <span className="flex h-4 w-4 items-center justify-center rounded-full bg-emerald-600 text-white text-[10px]">✓</span>
                  Machine Safety Protection:
                </div>
                <p className="text-emerald-800 leading-relaxed font-medium">
                  This safely enrolls new employees and updates terminal display names for selected renamed staff at their existing UID. All fingerprint templates, roles, cards, and attendance logs on the machine remain 100% safe and untouched.
                </p>
              </div>

              <div>
                <h4 className="text-sm font-bold text-gray-800 mb-2">
                  Employees to be Pushed &amp; Verified ({selectedForPush.size}):
                </h4>
                <div className="border border-gray-200 rounded-xl max-h-48 overflow-y-auto p-2 bg-slate-50 space-y-1.5">
                  {employees
                    .filter((e) => selectedForPush.has(e.employeeId))
                    .map((e) => {
                      const bioId = draftMappings[e.employeeId] || String(e.employeeId);
                      const devName = deviceUserMap.get(bioId) || null;
                      const willUpdateName = Boolean(
                        devName &&
                        normalizeDeviceNameCompare(e.name) !== normalizeDeviceNameCompare(devName)
                      );
                      return (
                        <div key={e.employeeId} className="flex justify-between items-center text-sm p-2 bg-white rounded-lg border border-gray-100 font-medium gap-2">
                          <span>#{e.employeeId} · {e.name}</span>
                          <span
                            className={`font-mono font-bold px-2.5 py-1 rounded-md text-xs ${
                              willUpdateName
                                ? 'text-amber-800 bg-amber-50'
                                : 'text-indigo-700 bg-indigo-50'
                            }`}
                          >
                            {willUpdateName
                              ? `Update Name: "${devName}" -> "${e.name}" (ID ${bioId})`
                              : devName
                              ? `Already Enrolled (ID ${bioId})`
                              : `Target Terminal ID: ${bioId}`}
                          </span>
                        </div>
                      );
                    })}
                </div>
              </div>
            </div>

            <div className="px-6 py-4 bg-gray-50 border-t border-gray-200 flex justify-end gap-2.5">
              <button
                onClick={() => setShowPushConfirm(false)}
                className="px-5 py-2.5 border border-gray-200 rounded-xl text-sm font-semibold text-gray-700 hover:bg-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleExecutePush}
                disabled={pushing}
                className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-bold transition shadow-sm shadow-indigo-500/20 cursor-pointer"
              >
                {pushing ? 'Executing Push…' : 'Execute Hardware Push'}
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

