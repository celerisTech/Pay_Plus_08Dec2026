'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useModal } from '@/components/ModalProvider';
import type {
  AnalysisResult, DeviceEventLog, DeviceLog, DeviceProtocol, DeviceUser, DiscoveredDevice, EmployeeComparison,
  EmployeeIssue, InspectResult, LogAnalysisRow, LogStatus,
} from '@/lib/biometric-device/types';
import PagedTable, { type Column } from './PagedTable';
import { callFindDevice } from './api';
import { clearApiCache } from '@/lib/apiCache';

interface Props {
  device: DiscoveredDevice;
  companyId: string;
  commKey: number;
  protocol: DeviceProtocol;
  timeoutMs: number;
  canImport: boolean;
  onClose: () => void;
}

type Tab = 'info' | 'employees' | 'logs' | 'compare' | 'diagnostics';
type EmpRow = DeviceUser & { cmp: EmployeeComparison | null; key: string };
type LogRow = DeviceLog & { a: LogAnalysisRow | null; key: string; name: string };

interface EmployeeImportPreview { dryRun: boolean; created: { userId: string; employeeId: number; code: string; name: string }[]; skipped: { userId: string; reason: string }[] }
interface LogImportPreview {
  dryRun: boolean; toImport: number; inserted: number; skippedExisting: number; skippedDuplicate: number; skippedInvalid: number;
  skippedUnmatched: number; skippedOutOfRange: number; affectedDays: string[]; perEmployee: { employeeId: number; name: string; count: number }[];
  attendanceRowsUpdated: number;
}

const RECALC_BATCH = 7;
const LARGE_RANGE_DAYS = 62;

const ISSUE_LABELS: Record<EmployeeIssue, string> = {
  NAME_MISMATCH: 'Name differs from PayPlus',
  DUPLICATE_DEVICE_ID: 'Duplicate ID on device',
  MISSING_INFO: 'Missing name',
  POSSIBLE_DUPLICATE: 'Possible duplicate (same name exists)',
  ID_USED_BY_OTHER_COMPANY: 'ID used by another company',
  NON_NUMERIC_ID: 'Non-numeric ID — map manually',
  INACTIVE_EMPLOYEE: 'Employee inactive in PayPlus',
  CODE_MATCH_ONLY: 'Matches an employee code only',
};

const LOG_STYLES: Record<LogStatus, { row: string; badge: string }> = {
  NEW: { row: 'bg-emerald-50/60', badge: 'bg-emerald-100 text-emerald-700' },
  EXISTING: { row: '', badge: 'bg-gray-100 text-gray-600' },
  DUPLICATE: { row: 'bg-amber-50/70', badge: 'bg-amber-100 text-amber-700' },
  INVALID: { row: 'bg-red-50/70', badge: 'bg-red-100 text-red-700' },
};

const yes = (v: boolean | null) => (v === null ? <span className="text-gray-400">n/a</span> : v ? <span className="text-emerald-600 font-semibold">Yes</span> : <span className="text-gray-400">No</span>);
const Badge = ({ className, children }: { className: string; children: React.ReactNode }) => (
  <span className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-bold whitespace-nowrap ${className}`}>{children}</span>
);

export default function DeviceInspector({ device, companyId, commKey, protocol, timeoutMs, canImport, onClose }: Props) {
  const { showAlert } = useModal();
  const [tab, setTab] = useState<Tab>('info');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<InspectResult | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [events, setEvents] = useState<DeviceEventLog[]>([]);
  const [inspectElapsedSec, setInspectElapsedSec] = useState(0);

  useEffect(() => {
    let timer: NodeJS.Timeout | null = null;
    if (loading) {
      setInspectElapsedSec(0);
      timer = setInterval(() => {
        setInspectElapsedSec((s) => s + 1);
      }, 1000);
    } else {
      setInspectElapsedSec(0);
    }
    return () => {
      if (timer) clearInterval(timer);
    };
  }, [loading]);

  const [empFilter, setEmpFilter] = useState<'ALL' | 'NEW' | 'EXISTING' | 'MISMATCH'>('ALL');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [mapDraft, setMapDraft] = useState<Record<string, string>>({});

  const [logStatus, setLogStatus] = useState<'ALL' | LogStatus>('ALL');
  const [logEmployee, setLogEmployee] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [logScope, setLogScope] = useState<'all' | 'filtered' | 'selected'>('all');

  const [empPreview, setEmpPreview] = useState<EmployeeImportPreview | null>(null);
  const [logPreview, setLogPreview] = useState<LogImportPreview | null>(null);
  const [working, setWorking] = useState(false);
  const [recalc, setRecalc] = useState<{ done: number; total: number; errors: string[] } | null>(null);
  const stopRecalc = useRef(false);

  const deviceRef = useMemo(() => ({ ip: device.ip, port: device.port, serial: data?.device.serialNumber ?? device.serialNumber }), [device, data]);

  const loadEvents = useCallback(async () => {
    const res = await callFindDevice<{ events: DeviceEventLog[] }>(`events?limit=300&ip=${encodeURIComponent(device.ip)}`);
    if (res.success) setEvents(res.events);
  }, [device.ip]);

  const runAnalysis = useCallback(async (result: InspectResult) => {
    if (!companyId) return;
    setAnalyzing(true);
    const res = await callFindDevice<AnalysisResult>('analyze', { companyId, users: result.users, logs: result.logs });
    setAnalyzing(false);
    if (res.success) setAnalysis(res);
    else setError(res.message || 'Comparison failed');
  }, [companyId]);

  const inspect = useCallback(async () => {
    setLoading(true);
    setError(null);
    setAnalysis(null);
    setSelected(new Set());
    try {
      const res = await callFindDevice<InspectResult>('inspect', { ip: device.ip, port: device.port, commKey, protocol, timeoutMs });
      if (!res.success) { setError(res.message || 'Could not read device'); return; }
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
      loadEvents();
    }
  }, [device.ip, device.port, commKey, protocol, timeoutMs, loadEvents]);

  useEffect(() => { inspect(); }, [inspect]);
  useEffect(() => { if (data) runAnalysis(data); }, [data, runAnalysis]);

  const empRows: EmpRow[] = useMemo(() => (data?.users ?? []).map((u, i) => ({ ...u, cmp: analysis?.employees[i] ?? null, key: `${u.userId}#${i}` })), [data, analysis]);
  const nameByUser = useMemo(() => new Map(empRows.map((r) => [r.userId, r.cmp?.employee?.name || r.name])), [empRows]);
  const logRows: LogRow[] = useMemo(
    () => (data?.logs ?? []).map((l, i) => ({ ...l, a: analysis?.logs[i] ?? null, key: String(i), name: nameByUser.get(l.userId) ?? '' })),
    [data, analysis, nameByUser],
  );

  const visibleEmployees = empRows.filter((r) => {
    if (empFilter === 'ALL') return true;
    if (empFilter === 'MISMATCH') return (r.cmp?.issues.length ?? 0) > 0;
    return r.cmp?.status === empFilter;
  });

  const filteredLogs = logRows.filter((l) => {
    const day = l.time.slice(0, 10);
    if (fromDate && day < fromDate) return false;
    if (toDate && day > toDate) return false;
    if (logEmployee && l.userId !== logEmployee) return false;
    return logStatus === 'ALL' || l.a?.status === logStatus;
  });

  const selectedUserIds = () => empRows.filter((r) => selected.has(r.key)).map((r) => r.userId);

  // ── Employee import ──
  const previewEmployees = async (userIds: string[]) => {
    if (!userIds.length) return showAlert('Select at least one new employee', 'error');
    setWorking(true);
    const res = await callFindDevice<EmployeeImportPreview>('import-employees', { companyId, users: data?.users ?? [], userIds, dryRun: true });
    setWorking(false);
    if (res.success) setEmpPreview(res);
    else showAlert(res.message || 'Preview failed', 'error');
  };

  const confirmEmployees = async () => {
    if (!empPreview) return;
    setWorking(true);
    const res = await callFindDevice<EmployeeImportPreview>('import-employees', {
      companyId, users: data?.users ?? [], userIds: empPreview.created.map((c) => c.userId), dryRun: false, device: deviceRef,
    });
    setWorking(false);
    setEmpPreview(null);
    if (!res.success) return showAlert(res.message || 'Import failed', 'error');
    clearApiCache('/api/employee');
    setSelected(new Set());
    await showAlert(`Imported ${res.created.length} employee(s)${res.skipped.length ? `, skipped ${res.skipped.length}` : ''}.`, 'success');
    if (data) await runAnalysis(data);
    loadEvents();
  };

  // ── Manual mapping ──
  const saveMapping = async (userId: string, employeeId: string | null) => {
    setWorking(true);
    const res = await callFindDevice<object>('mapping', { companyId, deviceUserId: userId, employeeId, serial: deviceRef.serial });
    setWorking(false);
    if (!res.success) return showAlert(res.message || 'Mapping failed', 'error');
    setMapDraft((d) => ({ ...d, [userId]: '' }));
    if (data) await runAnalysis(data);
  };

  // ── Attendance import ──
  const logImportPayload = (dryRun: boolean) => ({
    companyId, logs: data?.logs ?? [], fromDate: fromDate || null, toDate: toDate || null, dryRun, device: deviceRef,
    userIds: logScope === 'filtered' ? (logEmployee ? [logEmployee] : null) : logScope === 'selected' ? selectedUserIds() : null,
  });

  const previewLogs = async () => {
    if (logScope === 'selected' && !selected.size) return showAlert('Select employees in the Comparison tab first', 'error');
    setWorking(true);
    const res = await callFindDevice<LogImportPreview>('import-logs', logImportPayload(true));
    setWorking(false);
    if (res.success) setLogPreview(res);
    else showAlert(res.message || 'Preview failed', 'error');
  };

  // Existing shift validation, a few days per request so progress shows and it can be stopped.
  const runRecalc = async (dates: string[]) => {
    if (!dates.length) return;
    stopRecalc.current = false;
    const errors: string[] = [];
    let done = 0;
    setRecalc({ done, total: dates.length, errors });
    for (let i = 0; i < dates.length && !stopRecalc.current; i += RECALC_BATCH) {
      const batch = dates.slice(i, i + RECALC_BATCH);
      const res = await callFindDevice<{ done: number; errors: string[] }>('recalculate', { companyId, action: 'run', dates: batch });
      if (res.success) { done += res.done; errors.push(...res.errors); } else errors.push(`${batch[0]}…${batch[batch.length - 1]}: ${res.message}`);
      setRecalc({ done, total: dates.length, errors: [...errors] });
    }
    const stopped = stopRecalc.current;
    const message = `${stopped ? 'Stopped after' : 'Recalculated'} ${done} of ${dates.length} day(s) (${dates[0]} → ${dates[dates.length - 1]})${errors.length ? `; ${errors.length} error(s)` : ''}`;
    callFindDevice('events', { event: 'RECALCULATE', status: errors.length ? 'FAILED' : 'SUCCESS', message }).catch(() => undefined);
    setRecalc(null);
    await showAlert(errors.length ? `${message}: ${errors.slice(0, 5).join('; ')}` : message, errors.length || stopped ? 'error' : 'success');
    loadEvents();
  };

  const recalcRange = async () => {
    if (!fromDate || !toDate) return showAlert('Select From and To dates to recalculate', 'error');
    setWorking(true);
    const res = await callFindDevice<{ dates: string[] }>('recalculate', { companyId, action: 'list', fromDate, toDate });
    setWorking(false);
    if (!res.success) return showAlert(res.message || 'Could not list days', 'error');
    if (!res.dates.length) return showAlert('No punches stored in this date range', 'info');
    await runRecalc(res.dates);
  };

  const confirmLogs = async () => {
    setWorking(true);
    const res = await callFindDevice<LogImportPreview>('import-logs', logImportPayload(false));
    setWorking(false);
    setLogPreview(null);
    if (!res.success) return showAlert(res.message || 'Import failed', 'error');
    if (data) runAnalysis(data);
    loadEvents();
    await runRecalc(res.affectedDays);
  };

  const empColumns: Column<EmpRow>[] = [
    { key: 'uid', header: 'Device UID', render: (r) => r.uid, sortValue: (r) => r.uid },
    { key: 'userId', header: 'User ID', render: (r) => <span className="font-mono">{r.userId}</span>, sortValue: (r) => Number(r.userId) || r.userId },
    { key: 'name', header: 'Name (device)', render: (r) => r.name || <span className="text-gray-400 italic">blank</span>, sortValue: (r) => r.name.toLowerCase() },
    {
      key: 'masterName', header: 'PayPlus Name',
      render: (r) => r.cmp?.employee?.name
        ? <span className={r.cmp.issues.includes('NAME_MISMATCH') ? 'font-semibold text-amber-800' : 'text-gray-800'}>{r.cmp.employee.name}</span>
        : <span className="text-gray-400">—</span>,
      sortValue: (r) => (r.cmp?.employee?.name ?? '').toLowerCase(),
    },
    { key: 'code', header: 'Emp Code', render: (r) => r.cmp?.employee?.code ?? '—' },
    { key: 'card', header: 'Card No', render: (r) => r.cardNo ?? '—' },
    { key: 'fp', header: 'Fingerprint', render: (r) => <>{yes(r.hasFingerprint)}{r.fingerprintCount ? <span className="text-gray-400"> ({r.fingerprintCount})</span> : null}</> },
    { key: 'face', header: 'Face', render: (r) => yes(r.hasFace) },
    { key: 'pw', header: 'Password', render: (r) => yes(r.hasPassword) },
    { key: 'priv', header: 'Role', render: (r) => r.privilege, sortValue: (r) => r.privilege },
    { key: 'active', header: 'Status', render: (r) => (r.enabled ? <Badge className="bg-emerald-100 text-emerald-700">Active</Badge> : <Badge className="bg-gray-200 text-gray-600">Disabled</Badge>) },
    {
      key: 'payplus', header: 'PayPlus', render: (r) => !companyId ? <Badge className="bg-amber-100 text-amber-800">Select Company</Badge> : (!r.cmp || analyzing) ? '…' : r.cmp.status === 'NEW'
        ? <Badge className="bg-red-600 text-white">NEW EMPLOYEE</Badge>
        : <Badge className="bg-blue-100 text-blue-700">Existing</Badge>,
      sortValue: (r) => r.cmp?.status ?? '',
    },
  ];

  const compareColumns: Column<EmpRow>[] = [
    { key: 'userId', header: 'Device User ID', render: (r) => <span className="font-mono font-semibold">{r.userId}</span>, sortValue: (r) => Number(r.userId) || r.userId },
    { key: 'name', header: 'Device Name', render: (r) => r.name || <span className="italic text-gray-400">blank</span>, sortValue: (r) => r.name.toLowerCase() },
    {
      key: 'status', header: 'Result', sortValue: (r) => r.cmp?.status ?? '',
      render: (r) => {
        if (!companyId) return <Badge className="bg-amber-100 text-amber-800">Select Company</Badge>;
        if (analyzing || !r.cmp) return <Badge className="bg-gray-100 text-gray-600 animate-pulse">Comparing…</Badge>;
        return r.cmp.status === 'NEW'
          ? <Badge className="bg-red-600 text-white">NEW EMPLOYEE</Badge>
          : <Badge className="bg-blue-100 text-blue-700">Existing{r.cmp?.matchSource === 'MAPPING' ? ' (mapped)' : ''}</Badge>;
      },
    },
    { key: 'emp', header: 'PayPlus Employee', render: (r) => r.cmp?.employee ? `${r.cmp.employee.employeeId} · ${r.cmp.employee.name}${r.cmp.employee.code ? ` (${r.cmp.employee.code})` : ''}` : '—' },
    {
      key: 'issues', header: 'Warnings', sortValue: (r) => r.cmp?.issues.length ?? 0,
      render: (r) => (
        <div className="flex flex-wrap gap-1">
          {r.cmp?.issues.map((i) => <Badge key={i} className="bg-amber-100 text-amber-800">⚠ {ISSUE_LABELS[i]}</Badge>)}
          {r.cmp?.suggested && <span className="text-[10px] text-gray-500">Suggested: {r.cmp.suggested.employeeId} · {r.cmp.suggested.name}</span>}
        </div>
      ),
    },
    {
      key: 'map', header: 'Map to Employee ID',
      render: (r) => !canImport ? null : r.cmp?.matchSource === 'MAPPING' ? (
        <button onClick={(e) => { e.stopPropagation(); saveMapping(r.userId, null); }} className="text-[10px] text-red-600 font-semibold hover:underline">Remove mapping</button>
      ) : r.cmp?.status === 'NEW' ? (
        <div className="flex gap-1" onClick={(e) => e.stopPropagation()}>
          <input
            value={mapDraft[r.userId] ?? (r.cmp.suggested ? String(r.cmp.suggested.employeeId) : '')}
            onChange={(e) => setMapDraft((d) => ({ ...d, [r.userId]: e.target.value }))}
            placeholder="Emp ID"
            className="w-20 px-1.5 py-1 border border-gray-200 rounded text-[11px] text-gray-900"
          />
          <button
            disabled={working || !(mapDraft[r.userId] ?? r.cmp.suggested?.employeeId)}
            onClick={() => saveMapping(r.userId, String(mapDraft[r.userId] ?? r.cmp?.suggested?.employeeId ?? ''))}
            className="text-[10px] px-2 py-1 bg-blue-600 text-white rounded font-semibold disabled:opacity-40"
          >Map</button>
        </div>
      ) : null,
    },
  ];

  const logColumns: Column<LogRow>[] = [
    { key: 'status', header: 'Analysis', render: (r) => r.a ? <Badge className={LOG_STYLES[r.a.status].badge}>{r.a.status}</Badge> : '…', sortValue: (r) => r.a?.status ?? '' },
    { key: 'userId', header: 'Employee ID', render: (r) => <span className="font-mono">{r.userId}</span>, sortValue: (r) => Number(r.userId) || r.userId },
    { key: 'name', header: 'Name', render: (r) => r.name || '—', sortValue: (r) => r.name.toLowerCase() },
    { key: 'date', header: 'Date', render: (r) => r.time.slice(0, 10), sortValue: (r) => r.time },
    { key: 'time', header: 'Time', render: (r) => r.time.slice(11), sortValue: (r) => r.time.slice(11) },
    { key: 'punch', header: 'Punch', render: (r) => r.punch ?? '—' },
    { key: 'verify', header: 'Verification', render: (r) => r.verify ?? '—' },
    { key: 'device', header: 'Device', render: () => deviceRef.serial ?? `${device.ip}` },
    { key: 'note', header: 'Note', render: (r) => <span className="text-[10px] text-gray-500">{r.a?.reason ?? ''}</span> },
    { key: 'raw', header: 'Raw', render: (r) => <span className="font-mono text-[10px] text-gray-400 break-all">{r.raw ?? ''}</span> },
  ];

  const eventColumns: Column<DeviceEventLog>[] = [
    { key: 'time', header: 'Timestamp', render: (e) => e.createdAt, sortValue: (e) => e.createdAt },
    { key: 'event', header: 'Event', render: (e) => e.event, sortValue: (e) => e.event },
    { key: 'status', header: 'Status', render: (e) => <Badge className={e.status === 'SUCCESS' ? 'bg-emerald-100 text-emerald-700' : e.status === 'FAILED' ? 'bg-red-100 text-red-700' : 'bg-gray-100 text-gray-600'}>{e.status}</Badge> },
    { key: 'msg', header: 'Description', render: (e) => <span className="break-words">{e.message}</span> },
    { key: 'by', header: 'User', render: (e) => e.createdBy ?? '—' },
  ];

  const info = data?.device;
  const cap = info?.capacity;
  const s = analysis?.summary;
  const TABS: { key: Tab; label: string; count?: number }[] = [
    { key: 'info', label: 'Device Information' },
    { key: 'employees', label: 'Employees', count: data?.users.length },
    { key: 'logs', label: 'Attendance Logs', count: data?.logs.length },
    { key: 'compare', label: 'Comparison & Import', count: s?.newEmployees },
    { key: 'diagnostics', label: 'Diagnostics', count: events.filter((e) => e.status === 'FAILED').length || undefined },
  ];

  const infoFields: [string, React.ReactNode][] = info ? [
    ['Device Name / Model', info.model ?? '—'], ['Manufacturer', info.manufacturer ?? '—'], ['Serial Number', info.serialNumber ?? '—'],
    ['Firmware', info.firmware ?? '—'], ['Platform', info.platform ?? '—'], ['Fingerprint Algorithm', info.fpAlgorithm ?? '—'],
    ['IP Address', info.ip], ['Port', info.port], ['MAC Address', info.mac ?? '—'],
    ['Connection', `${info.transport.toUpperCase()} · protocol ${info.protocol}${commKey ? ' · comm key' : ''}`], ['Device Time', info.deviceTime ?? '—'],
    ['Read Time', `${((data?.durationMs ?? 0) / 1000).toFixed(1)} s`],
  ] : [];
  const capFields: [string, number | null, number | null][] = cap ? [
    ['Registered Users', cap.users, cap.userCapacity], ['Fingerprints', cap.fingerprints, cap.fingerprintCapacity],
    ['Faces', cap.faces, cap.faceCapacity], ['Attendance Logs', cap.logs, cap.logCapacity], ['Cards', cap.cards, null],
  ] : [];

  return (
    <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-5">
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <div>
          <h3 className="text-base font-bold text-gray-900">{info?.model ?? device.model ?? 'Biometric Device'} — {device.ip}:{device.port}</h3>
          <p className="text-xs text-gray-500">Read-only preview. Nothing is imported or changed until you confirm an import.</p>
        </div>
        <div className="ml-auto flex gap-2">
          <button onClick={inspect} disabled={loading} className="text-xs px-3.5 py-1.5 border border-blue-200 text-blue-700 rounded-lg font-bold hover:bg-blue-50 disabled:opacity-50 cursor-pointer">
            {loading ? 'Reading device…' : 'Reconnect & Refresh'}
          </button>
          <button onClick={onClose} className="text-xs px-3.5 py-1.5 border border-gray-200 text-gray-600 rounded-lg font-bold hover:bg-gray-50 cursor-pointer">Close</button>
        </div>
      </div>

      {loading && (
        <div className="mb-5 p-5 rounded-2xl bg-gradient-to-r from-blue-50/90 via-indigo-50/70 to-blue-50/90 border border-blue-200/90 shadow-sm relative overflow-hidden animate-in fade-in duration-300">
          {/* Top animated laser line */}
          <div className="absolute top-0 inset-x-0 h-1 bg-gradient-to-r from-blue-500 via-indigo-500 to-purple-500 animate-pulse" />

          <div className="relative flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            {/* Left: Animated Icon + Status Texts */}
            <div className="flex items-center gap-4">
              <div className="relative flex items-center justify-center shrink-0 w-12 h-12 rounded-xl bg-blue-600 text-white shadow-md shadow-blue-500/25">
                <svg className="w-6 h-6 animate-pulse" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 11c0 3.517-1.009 6.799-2.753 9.571m-3.44-2.04l.054-.09A13.916 13.916 0 008 11a4 4 0 118 0c0 1.017-.07 2.019-.203 3m-2.118 6.844A21.88 21.88 0 0015.171 17m3.839 1.132c.645-2.266.99-4.659.99-7.132A8 8 0 008 4.07M3 15.364c.64-1.319 1-2.8 1-4.364 0-1.457.39-2.823 1.07-4" />
                </svg>
              </div>

              <div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-sm font-bold text-slate-900 tracking-tight flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-blue-600 animate-ping" />
                    {inspectElapsedSec < 2
                      ? 'Connecting to Hardware Socket'
                      : inspectElapsedSec < 4
                      ? 'Reading Device Specs & Users'
                      : 'Downloading Attendance Logs'}
                  </span>
                </div>
              </div>
            </div>

            {/* Right: Please wait text */}
            <div className="shrink-0 text-right sm:border-l sm:border-slate-200/80 sm:pl-5">
              <span className="text-xs text-slate-500 font-medium">Please wait a moment</span>
            </div>
          </div>

          {/* Animated Smooth Progress Line */}
          <div className="w-full bg-slate-200/80 h-1.5 rounded-full overflow-hidden mt-4 relative">
            <div
              className="h-full bg-gradient-to-r from-blue-600 via-indigo-600 to-blue-500 rounded-full animate-pulse transition-all duration-300"
              style={{ width: `${Math.min(95, Math.max(20, inspectElapsedSec * 25))}%` }}
            />
          </div>
        </div>
      )}
      {error && (
        <div className="p-3 mb-4 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-3">
          <span className="flex-1">⚠ {error}</span>
          <button onClick={inspect} className="px-2 py-1 bg-white border border-red-200 rounded font-semibold">Retry</button>
        </div>
      )}
      {data?.warnings.length ? <div className="p-2.5 mb-4 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-800">{data.warnings.join(' · ')}</div> : null}

      {s && (
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-2 mb-4">
          {[
            ['Existing Employees', s.existingEmployees, 'text-blue-700 bg-blue-50'], ['New Employees', s.newEmployees, 'text-red-700 bg-red-50'],
            ['Mismatches', s.mismatches, 'text-amber-700 bg-amber-50'], ['New Logs', s.newLogs, 'text-emerald-700 bg-emerald-50'],
            ['Importable Logs', s.newLogsImportable, 'text-emerald-800 bg-emerald-100'], ['Already Imported', s.existingLogs, 'text-gray-700 bg-gray-50'],
            ['Duplicate Logs', s.duplicateLogs, 'text-amber-700 bg-amber-50'], ['Invalid Logs', s.invalidLogs, 'text-red-700 bg-red-50'],
          ].map(([label, value, cls]) => (
            <div key={label as string} className={`p-2.5 rounded-xl ${cls}`}>
              <div className="text-[9px] font-bold uppercase tracking-wider opacity-70">{label}</div>
              <div className="text-lg font-bold font-mono">{(value as number).toLocaleString()}</div>
            </div>
          ))}
        </div>
      )}
      {analyzing && <div className="text-[11px] text-gray-500 mb-2">Comparing with PayPlus…</div>}
      {recalc && (
        <div className="p-3 mb-4 rounded-xl bg-blue-50 border border-blue-200 flex items-center gap-3">
          <div className="flex-1">
            <div className="flex justify-between text-[11px] text-blue-800 mb-1">
              <span>Applying shift rules to imported days… {recalc.errors.length ? `(${recalc.errors.length} error(s))` : ''}</span>
              <span className="font-mono">{recalc.done}/{recalc.total}</span>
            </div>
            <div className="h-2 bg-blue-100 rounded-full overflow-hidden"><div className="h-2 bg-blue-600 transition-all" style={{ width: `${(recalc.done / recalc.total) * 100}%` }} /></div>
          </div>
          <button onClick={() => { stopRecalc.current = true; }} className="px-3 py-1.5 bg-white border border-red-200 text-red-700 rounded-lg text-xs font-bold">Stop</button>
        </div>
      )}

      <div className="flex flex-wrap gap-1 p-1 bg-gray-100 rounded-lg mb-4 w-fit">
        {TABS.map((t) => (
          <button key={t.key} onClick={() => { setTab(t.key); if (t.key === 'diagnostics') loadEvents(); }}
            className={`px-3 py-1.5 text-[11px] font-bold rounded-md ${tab === t.key ? 'bg-white text-blue-700 shadow-sm' : 'text-gray-500 hover:text-gray-800'}`}>
            {t.label}{t.count !== undefined ? ` (${t.count.toLocaleString()})` : ''}
          </button>
        ))}
      </div>

      {tab === 'info' && info && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="grid grid-cols-2 gap-x-4 gap-y-2 p-4 bg-gray-50 rounded-xl border border-gray-200">
            {infoFields.map(([k, v]) => (
              <div key={k}><div className="text-[9px] font-bold text-gray-400 uppercase">{k}</div><div className="text-xs font-semibold text-gray-800 break-all">{v}</div></div>
            ))}
          </div>
          <div className="p-4 bg-gray-50 rounded-xl border border-gray-200 space-y-3">
            <div className="text-[10px] font-bold text-gray-500 uppercase">Device Capacity</div>
            {capFields.map(([label, used, total]) => (
              <div key={label}>
                <div className="flex justify-between text-xs"><span className="text-gray-600">{label}</span><span className="font-mono font-semibold text-gray-800">{used ?? 'n/a'}{total ? ` / ${total}` : ''}</span></div>
                {used !== null && total ? <div className="h-1.5 bg-gray-200 rounded-full mt-1"><div className="h-1.5 bg-blue-500 rounded-full" style={{ width: `${Math.min(100, (used / total) * 100)}%` }} /></div> : null}
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'employees' && (
        <PagedTable
          rows={empRows} columns={empColumns} rowKey={(r) => r.key}
          searchText={(r) => `${r.userId} ${r.name} ${r.cmp?.employee?.name ?? ''} ${r.cardNo ?? ''} ${r.cmp?.employee?.code ?? ''}`}
          rowClassName={(r) => r.cmp?.status === 'NEW' ? 'bg-red-50 text-red-900 hover:bg-red-100' : 'hover:bg-gray-50'}
        />
      )}

      {tab === 'logs' && (
        <PagedTable
          rows={filteredLogs} columns={logColumns} rowKey={(r) => r.key}
          searchText={(r) => `${r.userId} ${r.name} ${r.time} ${r.verify ?? ''} ${r.punch ?? ''}`}
          rowClassName={(r) => (r.a ? LOG_STYLES[r.a.status].row : '')}
          toolbar={
            <>
              <select value={logStatus} onChange={(e) => setLogStatus(e.target.value as typeof logStatus)} className="px-2 py-1.5 border border-gray-200 rounded-lg text-xs text-gray-900">
                {['ALL', 'NEW', 'EXISTING', 'DUPLICATE', 'INVALID'].map((v) => <option key={v} value={v}>{v === 'ALL' ? 'All statuses' : v}</option>)}
              </select>
              <select value={logEmployee} onChange={(e) => setLogEmployee(e.target.value)} className="px-2 py-1.5 border border-gray-200 rounded-lg text-xs text-gray-900 max-w-[200px]">
                <option value="">All employees</option>
                {empRows.map((r) => <option key={r.key} value={r.userId}>{r.userId} · {r.cmp?.employee?.name || r.name}</option>)}
              </select>
              <input type="date" min="1900-01-01" max="9999-12-31" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="px-2 py-1 border border-gray-200 rounded-lg text-xs text-gray-900" />
              <span className="text-xs text-gray-400">to</span>
              <input type="date" min="1900-01-01" max="9999-12-31" value={toDate} onChange={(e) => setToDate(e.target.value)} className="px-2 py-1 border border-gray-200 rounded-lg text-xs text-gray-900" />
              {canImport && (
                <>
                  <select value={logScope} onChange={(e) => setLogScope(e.target.value as typeof logScope)} className="px-2 py-1.5 border border-gray-200 rounded-lg text-xs text-gray-900">
                    <option value="all">Import: all matched employees</option>
                    <option value="filtered">Import: filtered employee only</option>
                    <option value="selected">Import: employees selected in Comparison</option>
                  </select>
                  <button onClick={previewLogs} disabled={working || !!recalc || !analysis} className="px-3 py-1.5 bg-emerald-600 text-white rounded-lg text-xs font-bold disabled:opacity-50">
                    Preview Missing Logs Import
                  </button>
                  <button onClick={recalcRange} disabled={working || !!recalc} title="Re-apply shift rules to stored punches in the selected date range" className="px-3 py-1.5 border border-blue-200 text-blue-700 rounded-lg text-xs font-bold disabled:opacity-50">
                    Recalculate Attendance
                  </button>
                </>
              )}
            </>
          }
        />
      )}

      {tab === 'compare' && (
        <div className="space-y-3">
          {!companyId && (
            <div className="p-3 bg-amber-50 border border-amber-300 rounded-xl text-xs text-amber-800 flex items-center gap-2">
              <span className="font-bold">⚠ Notice:</span> Please select a Company from the top-right dropdown to compare biometric users with PayPlus.
            </div>
          )}
          <PagedTable
            rows={visibleEmployees} columns={compareColumns} rowKey={(r) => r.key}
            searchText={(r) => `${r.userId} ${r.name} ${r.cmp?.employee?.name ?? ''}`}
            rowClassName={(r) => r.cmp?.status === 'NEW' ? 'bg-red-50 text-red-900 hover:bg-red-100' : (r.cmp?.issues.length ? 'bg-amber-50/60 hover:bg-amber-50' : 'hover:bg-gray-50')}
            selectable={canImport ? { selected, onChange: setSelected, canSelect: (r) => !!r.cmp } : undefined}
            toolbar={
              <>
                <div className="flex gap-1 p-0.5 bg-gray-100 rounded-lg">
                  {(['ALL', 'NEW', 'EXISTING', 'MISMATCH'] as const).map((f) => (
                    <button key={f} onClick={() => setEmpFilter(f)} className={`px-2.5 py-1 text-[10px] font-bold rounded-md ${empFilter === f ? 'bg-white text-blue-700 shadow-sm' : 'text-gray-500'}`}>{f}</button>
                  ))}
                </div>
                {canImport && (
                  <>
                    <button
                      onClick={() => setSelected(new Set(empRows.filter((r) => r.cmp?.status === 'NEW' && r.cmp.importable).map((r) => r.key)))}
                      className="px-2.5 py-1.5 border border-red-200 text-red-700 rounded-lg text-[11px] font-bold hover:bg-red-50"
                    >Select all new</button>
                    <button
                      onClick={() => previewEmployees(empRows.filter((r) => selected.has(r.key) && r.cmp?.status === 'NEW').map((r) => r.userId))}
                      disabled={working || !selected.size}
                      className="px-3 py-1.5 bg-red-600 text-white rounded-lg text-[11px] font-bold disabled:opacity-50"
                    >Preview Import of Selected ({empRows.filter((r) => selected.has(r.key) && r.cmp?.status === 'NEW').length})</button>
                  </>
                )}
              </>
            }
          />
        </div>
      )}

      {tab === 'diagnostics' && (
        <PagedTable
          rows={events} columns={eventColumns} rowKey={(e) => String(e.id)}
          searchText={(e) => `${e.event} ${e.status} ${e.message}`}
          rowClassName={(e) => (e.status === 'FAILED' ? 'bg-red-50/60' : '')}
          emptyText="No diagnostics recorded for this device yet"
          toolbar={<button onClick={inspect} className="px-2.5 py-1.5 border border-gray-200 rounded-lg text-[11px] font-semibold">Retry connection</button>}
        />
      )}

      {empPreview && (
        <PreviewDialog title="Confirm Employee Import" onCancel={() => setEmpPreview(null)} onConfirm={confirmEmployees} working={working} confirmDisabled={!empPreview.created.length} confirmLabel={`Create ${empPreview.created.length} employee(s)`}>
          <p className="text-xs text-gray-600 mb-3">Only new employee records are created. Existing PayPlus employees are not modified. Gender, joining date, department and salary must be completed later in Employee Master.</p>
          {empPreview.created.length > 0 && (
            <div className="max-h-[48vh] overflow-y-auto border border-gray-100 rounded-lg mb-3">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-white shadow-[0_1px_0_rgba(0,0,0,0.06)] z-10">
                  <tr className="text-left text-[10px] text-gray-500 uppercase bg-gray-50">
                    <th className="py-2 px-2.5">Device ID</th>
                    <th className="py-2 px-2.5">Employee ID</th>
                    <th className="py-2 px-2.5">Code</th>
                    <th className="py-2 px-2.5">Name</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {empPreview.created.map((c) => (
                    <tr key={c.userId} className="hover:bg-gray-50/50">
                      <td className="py-1.5 px-2.5 font-mono text-gray-600">{c.userId}</td>
                      <td className="py-1.5 px-2.5 font-mono font-medium">{c.employeeId}</td>
                      <td className="py-1.5 px-2.5 font-mono text-gray-600">{c.code}</td>
                      <td className="py-1.5 px-2.5 text-gray-900">{c.name}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {empPreview.skipped.length > 0 && (
            <div className="p-2 bg-amber-50 border border-amber-200 rounded text-[11px] text-amber-800">
              Skipped: {empPreview.skipped.map((s) => `${s.userId} (${s.reason})`).join(', ')}
            </div>
          )}
        </PreviewDialog>
      )}

      {logPreview && (
        <PreviewDialog title="Confirm Attendance Import" onCancel={() => setLogPreview(null)} onConfirm={confirmLogs} working={working} confirmDisabled={!logPreview.toImport} confirmLabel={`Import ${logPreview.toImport} punch(es)`}>
          <div className="grid grid-cols-3 gap-2 text-xs mb-3">
            {[
              ['To import (new)', logPreview.toImport], ['Already in PayPlus', logPreview.skippedExisting], ['Duplicates on device', logPreview.skippedDuplicate],
              ['Invalid', logPreview.skippedInvalid], ['Unmatched employee', logPreview.skippedUnmatched], ['Outside date range', logPreview.skippedOutOfRange],
            ].map(([k, v]) => <div key={k as string} className="p-2 bg-gray-50 rounded border border-gray-200"><div className="text-[10px] text-gray-500">{k}</div><div className="font-bold font-mono">{v}</div></div>)}
          </div>
          <p className="text-[11px] text-gray-600 mb-2">
            Affected days: {logPreview.affectedDays.length ? `${logPreview.affectedDays[0]} → ${logPreview.affectedDays[logPreview.affectedDays.length - 1]} (${logPreview.affectedDays.length})` : 'none'}.
            Day records for these dates will be rebuilt and re-validated with shift rules. Leave, holiday and week-off records are not changed.
          </p>
          {logPreview.affectedDays.length > LARGE_RANGE_DAYS && (
            <div className="p-2 mb-2 bg-amber-50 border border-amber-200 rounded text-[11px] text-amber-800">
              ⚠ {logPreview.affectedDays.length} days affected. Shift recalculation runs a few days at a time and may take a long time. Set a From/To date range to import only the period you need.
            </div>
          )}
          <div className="max-h-48 overflow-auto border border-gray-100 rounded">
            <table className="w-full text-xs"><tbody>{logPreview.perEmployee.map((p) => <tr key={p.employeeId} className="border-t border-gray-100"><td className="px-2 py-1 font-mono">{p.employeeId}</td><td>{p.name}</td><td className="text-right px-2 font-mono">{p.count}</td></tr>)}</tbody></table>
          </div>
        </PreviewDialog>
      )}

    </div>
  );
}

function PreviewDialog({ title, children, onCancel, onConfirm, working, confirmDisabled, confirmLabel }: {
  title: string; children: React.ReactNode; onCancel: () => void; onConfirm: () => void; working: boolean; confirmDisabled: boolean; confirmLabel: string;
}) {
  return (
    <div className="fixed top-[44px] bottom-[24px] inset-x-0 z-[1100] bg-black/40 flex items-center justify-center p-3 sm:p-4" onClick={onCancel}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl max-h-[85vh] flex flex-col p-5" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-sm font-bold text-gray-900 mb-3 shrink-0">{title}</h3>
        <div className="overflow-y-auto min-h-0 flex-1 pr-1">
          {children}
        </div>
        <div className="flex justify-end gap-2 mt-4 pt-3 border-t border-gray-100 shrink-0">
          <button onClick={onCancel} className="px-3 py-1.5 border border-gray-200 rounded-lg text-xs font-semibold hover:bg-gray-50 transition-colors">Cancel</button>
          <button onClick={onConfirm} disabled={working || confirmDisabled} className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold disabled:opacity-50 transition-colors">
            {working ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
