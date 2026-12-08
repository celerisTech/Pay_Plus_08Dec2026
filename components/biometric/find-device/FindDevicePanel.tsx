'use client';

import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { COMMON_BIOMETRIC_PORTS, ZK_DEFAULT_PORT, type DeviceProtocol, type DiscoveredDevice } from '@/lib/biometric-device/types';
import PagedTable, { type Column } from './PagedTable';
import DeviceInspector from './DeviceInspector';
import { useDeviceScan, type ScanMode, type ScanSettings } from './useDeviceScan';

interface Company { pr_company_id: number | string; pr_company_name: string }

interface Props {
  companies: Company[];
  initialCompanyId: string;
  canImport: boolean;
  onAddDevice: (ip: string, port: number, commKey: number) => void;
  onClose: () => void;
}

const STATUS_STYLES: Record<DiscoveredDevice['status'], { dot: string; text: string; label: string }> = {
  ONLINE: { dot: 'bg-emerald-500', text: 'text-emerald-700', label: 'Online' },
  PORT_OPEN: { dot: 'bg-amber-500', text: 'text-amber-700', label: 'Port open' },
  AUTH_FAILED: { dot: 'bg-red-500', text: 'text-red-700', label: 'Auth failed' },
  OFFLINE: { dot: 'bg-gray-400', text: 'text-gray-500', label: 'Offline' },
};

const PROTOCOLS: { value: DeviceProtocol; label: string }[] = [
  { value: 'auto', label: 'Auto (ZK TCP → UDP → SDK)' },
  { value: 'zk-tcp', label: 'ZKTeco / eSSL — TCP' },
  { value: 'zk-udp', label: 'ZKTeco / eSSL — UDP' },
  { value: 'zk-sdk', label: 'zkemkeeper SDK (eSSL software)' },
];

const inputCls = 'w-full px-3 py-2 bg-white border border-gray-200 rounded-lg text-sm text-gray-900 focus:ring-1 focus:ring-blue-500 outline-none';
const labelCls = 'block text-xs font-bold text-gray-600 uppercase tracking-wider mb-1.5';

export default function FindDevicePanel({ companies, initialCompanyId, canImport, onAddDevice, onClose }: Props) {
  const scan = useDeviceScan();
  const [companyId, setCompanyId] = useState<string>(() => initialCompanyId || (companies.length > 0 ? String(companies[0].pr_company_id) : ''));

  useEffect(() => {
    if (initialCompanyId) {
      setCompanyId(initialCompanyId);
    } else if (!companyId && companies.length > 0) {
      setCompanyId(String(companies[0].pr_company_id));
    }
  }, [initialCompanyId, companies]);
  const [settings, setSettings] = useState<ScanSettings>({
    mode: 'auto', rangeStart: '', rangeEnd: '', manualIps: '', ports: [ZK_DEFAULT_PORT],
    probeTimeoutMs: 250, connectTimeoutMs: 4000, retries: 0, protocol: 'auto', commKey: 0,
  });
  const [customPorts, setCustomPorts] = useState('');
  const [showLog, setShowLog] = useState(true);
  const [active, setActive] = useState<DiscoveredDevice | null>(null);

  const set = <K extends keyof ScanSettings>(key: K, value: ScanSettings[K]) => setSettings((s) => ({ ...s, [key]: value }));
  const togglePort = (port: number) => set('ports', settings.ports.includes(port) ? settings.ports.filter((p) => p !== port) : [...settings.ports, port]);

  const startScan = () => {
    const extra = customPorts.split(/[\s,;]+/).map(Number).filter((p) => Number.isInteger(p) && p > 0 && p <= 65535);
    setActive(null);
    scan.start({ ...settings, ports: Array.from(new Set([...settings.ports, ...extra])) });
  };

  const pct = scan.progress.total ? Math.round((scan.progress.done / scan.progress.total) * 100) : 0;
  const hasOnlineDevice = scan.devices.some((d) => d.status === 'ONLINE');

  const columns: Column<DiscoveredDevice>[] = [
    {
      key: 'status', header: 'Status', sortValue: (d) => d.status,
      render: (d) => (
        <span className="flex items-center gap-1.5 whitespace-nowrap">
          <span className={`w-2.5 h-2.5 rounded-full ${STATUS_STYLES[d.status].dot}`} />
          <span className={`text-xs font-bold uppercase tracking-wide ${STATUS_STYLES[d.status].text}`}>{STATUS_STYLES[d.status].label}</span>
        </span>
      ),
    },
    { key: 'model', header: 'Device / Model', render: (d) => <span className="font-semibold text-gray-900">{d.model ?? '—'}</span>, sortValue: (d) => d.model ?? '' },
    { key: 'serial', header: 'Serial / Device ID', render: (d) => <span className="font-mono text-sm">{d.serialNumber ?? '—'}</span>, sortValue: (d) => d.serialNumber ?? '' },
    { key: 'ip', header: 'IP Address', render: (d) => <span className="font-mono text-sm font-semibold text-blue-700">{d.ip}</span>, sortValue: (d) => d.ip.split('.').map((x) => x.padStart(3, '0')).join('.') },
    { key: 'port', header: 'Port', render: (d) => <span className="font-mono text-sm">{d.port}{d.openPorts.length > 1 ? <span className="text-gray-400 text-xs"> (+{d.openPorts.filter((p) => p !== d.port).join(',')})</span> : null}</span> },
    { key: 'mac', header: 'MAC', render: (d) => <span className="font-mono text-xs text-gray-700">{d.mac ?? '—'}</span> },
    { key: 'mfr', header: 'Manufacturer', render: (d) => <span className="text-sm text-gray-800">{d.manufacturer ?? '—'}</span> },
    { key: 'fw', header: 'Firmware', render: (d) => <span className="text-xs text-gray-700">{d.firmware ?? '—'}</span> },
    { key: 'users', header: 'Users', render: (d) => <span className="font-semibold text-gray-900">{d.userCount ?? '—'}</span>, sortValue: (d) => d.userCount ?? -1 },
    { key: 'logs', header: 'Logs', render: (d) => <span className="font-semibold text-gray-900">{d.logCount?.toLocaleString() ?? '—'}</span>, sortValue: (d) => d.logCount ?? -1 },
    { key: 'sync', header: 'Last Sync', render: (d) => <span className="text-xs text-gray-700">{d.lastSync ?? 'Never'}</span> },
    { key: 'comm', header: 'Communication', render: (d) => <span className="text-xs text-gray-600" title={d.error ?? ''}>{d.communication}</span> },
    {
      key: 'actions', header: 'Actions',
      render: (d) => {
        const isOnline = d.status === 'ONLINE';
        return (
          <div className="flex items-center gap-1.5 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
            <button
              onClick={() => setActive(d)}
              disabled={!isOnline}
              className={`relative px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 shadow-sm cursor-pointer ${
                isOnline
                  ? 'bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white ring-2 ring-blue-400 ring-offset-1 animate-pulse shadow-blue-500/40 hover:scale-105'
                  : 'bg-blue-600 text-white disabled:opacity-30'
              }`}
              title="Click to inspect users, attendance logs, and device status"
            >
              {isOnline && (
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-cyan-300 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-white"></span>
                </span>
              )}
              <span>Inspect &amp; View</span>
              {isOnline && (
                <span className="text-[10px] bg-white/20 px-1 py-0.5 rounded text-white font-medium">Next</span>
              )}
            </button>
            <button onClick={() => scan.retryDevice(d, settings)} className="px-3 py-1.5 border border-gray-200 hover:bg-gray-100 rounded-lg text-xs font-semibold text-gray-700 shadow-xs cursor-pointer">Retry</button>
            <button onClick={() => onAddDevice(d.ip, d.port, settings.commKey)} disabled={!isOnline} className="px-3 py-1.5 border border-green-300 hover:bg-green-50 text-green-700 rounded-lg text-xs font-bold shadow-xs disabled:opacity-30 cursor-pointer">+ Sync list</button>
          </div>
        );
      },
    },
  ];

  // Portal to <body>: the app layout's content wrapper creates a containing block that clipped this overlay under the sidebar.
  return createPortal(
    <div className="fixed top-[44px] bottom-[24px] inset-x-0 z-[1000] bg-gray-900/40 flex p-2">
      <div className="w-full h-full bg-gray-50 rounded-xl shadow-2xl flex flex-col overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 px-6 py-4 bg-white border-b border-gray-200">
          <div>
            <h2 className="text-xl font-bold text-gray-900">Find Device</h2>
            <p className="text-sm text-gray-500">Discover biometric devices on your local network, inspect their data and compare it with PayPlus.</p>
          </div>
          <div className="ml-auto flex items-center gap-2.5">
            <label className="text-sm font-semibold text-gray-600">Company</label>
            <select value={companyId} onChange={(e) => setCompanyId(e.target.value)} className="px-3 py-1.5 border border-gray-200 rounded-lg text-sm text-gray-900 font-medium">
              {!companies.some((c) => String(c.pr_company_id) === companyId) && (
                <option value="">Select Company</option>
              )}
              {companies.map((c) => <option key={c.pr_company_id} value={String(c.pr_company_id)}>{c.pr_company_name}</option>)}
            </select>
            <button onClick={() => { scan.stop(); onClose(); }} className="px-4 py-1.5 border border-gray-200 rounded-lg text-sm font-bold bg-white hover:bg-gray-50 text-gray-700 cursor-pointer">Close</button>
          </div>
        </div>

        <div className="flex-1 overflow-auto p-5 space-y-5">
          {/* Discovery panel */}
          <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-5">
            <div className="flex flex-wrap gap-2 mb-4">
              {([['auto', 'Automatic network scan'], ['range', 'Custom IP range'], ['manual', 'Manual IP entry']] as [ScanMode, string][]).map(([m, label]) => (
                <button key={m} onClick={() => set('mode', m)} disabled={scan.scanning}
                  className={`px-3.5 py-2 rounded-lg text-sm font-bold border ${settings.mode === m ? 'bg-blue-50 text-blue-700 border-blue-300' : 'bg-white text-gray-600 border-gray-200'} cursor-pointer`}>{label}</button>
              ))}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
              <div className="space-y-3">
                {settings.mode === 'auto' && <p className="text-xs text-gray-600">Scans the private subnet(s) of this computer&apos;s network adapters (max /22).</p>}
                {settings.mode === 'range' && (
                  <div className="grid grid-cols-2 gap-2">
                    <div><label className={labelCls}>Start IP</label><input value={settings.rangeStart} onChange={(e) => set('rangeStart', e.target.value)} placeholder="192.168.1.1" className={`${inputCls} font-mono`} /></div>
                    <div><label className={labelCls}>End IP</label><input value={settings.rangeEnd} onChange={(e) => set('rangeEnd', e.target.value)} placeholder="192.168.1.254" className={`${inputCls} font-mono`} /></div>
                  </div>
                )}
                {settings.mode === 'manual' && (
                  <div><label className={labelCls}>IP addresses (comma / new line)</label>
                    <textarea value={settings.manualIps} onChange={(e) => set('manualIps', e.target.value)} rows={3} placeholder={'192.168.1.201\n192.168.1.202'} className={`${inputCls} font-mono`} /></div>
                )}
                <p className="text-xs text-gray-400">Only private LAN addresses (10.x, 172.16–31.x, 192.168.x) can be scanned.</p>
              </div>

              <div>
                <label className={labelCls}>Ports</label>
                <div className="grid grid-cols-1 gap-1">
                  {COMMON_BIOMETRIC_PORTS.map((p) => (
                    <label key={p.port} className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer">
                      <input type="checkbox" checked={settings.ports.includes(p.port)} onChange={() => togglePort(p.port)} disabled={scan.scanning} className="w-3.5 h-3.5" />
                      <span className="font-mono w-12 font-semibold">{p.port}</span><span className="text-gray-500">{p.label}</span>
                    </label>
                  ))}
                </div>
                <input value={customPorts} onChange={(e) => setCustomPorts(e.target.value)} placeholder="Custom ports e.g. 4372, 9922" className={`${inputCls} mt-2 font-mono`} />
              </div>

              <div className="grid grid-cols-2 gap-2 content-start">
                <div><label className={labelCls}>Probe timeout (ms)</label><input type="number" min={100} max={5000} value={settings.probeTimeoutMs} onChange={(e) => set('probeTimeoutMs', Number(e.target.value))} className={inputCls} /></div>
                <div><label className={labelCls}>Connect timeout (ms)</label><input type="number" min={1000} max={60000} value={settings.connectTimeoutMs} onChange={(e) => set('connectTimeoutMs', Number(e.target.value))} className={inputCls} /></div>
                <div><label className={labelCls}>Retries</label><input type="number" min={0} max={5} value={settings.retries} onChange={(e) => set('retries', Math.min(5, Math.max(0, Number(e.target.value))))} className={inputCls} /></div>
                <div><label className={labelCls}>Comm key</label><input type="number" min={0} value={settings.commKey} onChange={(e) => set('commKey', Number(e.target.value) || 0)} className={inputCls} /></div>
                <div className="col-span-2"><label className={labelCls}>Protocol</label>
                  <select value={settings.protocol} onChange={(e) => set('protocol', e.target.value as DeviceProtocol)} className={inputCls}>
                    {PROTOCOLS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
                  </select>
                </div>
              </div>

              <div className="flex flex-col gap-2">
                {!scan.scanning ? (
                  <button onClick={startScan} className="py-3 rounded-xl text-base font-bold bg-gradient-to-r from-blue-600 to-violet-600 text-white shadow-sm hover:shadow-md cursor-pointer">Start Scan</button>
                ) : (
                  <button onClick={scan.stop} className="py-3 rounded-xl text-base font-bold bg-red-600 text-white cursor-pointer">Stop Scanning</button>
                )}
                <div>
                  <div className="flex justify-between text-xs text-gray-700 font-medium mb-1">
                    <span>{scan.progress.phase || 'Idle'}</span><span className="font-mono font-bold">{scan.progress.done}/{scan.progress.total}</span>
                  </div>
                  <div className="h-2.5 bg-gray-100 rounded-full overflow-hidden"><div className={`h-2.5 bg-blue-500 transition-all ${scan.scanning ? 'animate-pulse' : ''}`} style={{ width: `${pct}%` }} /></div>
                </div>
                <div className="text-xs text-gray-700 font-medium">
                  Found: <b>{scan.devices.filter((d) => d.status === 'ONLINE').length}</b> online · <b>{scan.devices.filter((d) => d.status !== 'ONLINE').length}</b> other
                </div>
              </div>
            </div>
          </div>

          {/* Discovered devices */}
          <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-5">
            {/* Next Step Animated Guide Banner */}
            {!scan.scanning && hasOnlineDevice && !active && (
              <div className="mb-4 p-4 rounded-xl bg-gradient-to-r from-blue-50 via-indigo-50 to-blue-50 border-2 border-blue-400/80 shadow-md flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-in fade-in slide-in-from-top-2 duration-300">
                <div className="flex items-center gap-3">
                  <div className="relative flex items-center justify-center shrink-0 w-11 h-11 rounded-xl bg-gradient-to-tr from-blue-600 to-indigo-600 text-white shadow-md shadow-blue-500/30">
                    <span className="absolute -top-1 -right-1 flex h-3.5 w-3.5">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-3.5 w-3.5 bg-emerald-500 border-2 border-white"></span>
                    </span>
                    <svg className="w-5 h-5 animate-bounce" fill="none" stroke="currentColor" strokeWidth={2.2} viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                    </svg>
                  </div>
                  <div>
                    <div className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
                      <span>Device Ready! Next Step: Click &quot;Inspect&quot;</span>
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">Online</span>
                    </div>
                    <p className="text-xs text-slate-600 mt-1 font-medium leading-relaxed">
                      Click <strong>&quot;Inspect&quot;</strong> to check enrolled employees, view attendance punch logs, and verify biometric records before syncing with PayPlus.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const dev = scan.devices.find((d) => d.status === 'ONLINE');
                    if (dev) setActive(dev);
                  }}
                  className="px-4 py-2.5 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-xs font-bold rounded-xl shadow-md shadow-blue-500/30 transition-all flex items-center gap-2 shrink-0 animate-pulse hover:scale-105 cursor-pointer"
                  title="View enrolled employees, attendance logs, and sync status"
                >
                  <span>Inspect Device (View Data &amp; Logs)</span>
                  <svg className="w-4 h-4 animate-bounce" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M14 5l7 7m0 0l-7 7m7-7H3" />
                  </svg>
                </button>
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 mb-3">
              <div>
                <h3 className="text-base font-bold text-gray-900">Discovered Devices</h3>
                <p className="text-xs text-gray-500">Biometric devices detected on your network. Click &quot;Inspect &amp; View&quot; to review users and attendance data.</p>
              </div>
            </div>

            <PagedTable
              rows={scan.devices} columns={columns} rowKey={(d) => `${d.ip}:${d.port}`}
              searchText={(d) => `${d.ip} ${d.model ?? ''} ${d.serialNumber ?? ''} ${d.mac ?? ''} ${d.manufacturer ?? ''}`}
              onRowClick={(d) => d.status === 'ONLINE' && setActive(d)}
              rowClassName={(d) => (active && active.ip === d.ip && active.port === d.port ? 'bg-blue-50' : 'hover:bg-gray-50')}
              emptyText={scan.scanning ? 'Scanning…' : 'No devices yet — start a scan'}
            />
          </div>

          {active && (
            <DeviceInspector
              key={`${active.ip}:${active.port}:${settings.commKey}:${settings.protocol}`}
              device={active} companyId={companyId} commKey={settings.commKey} protocol={settings.protocol}
              timeoutMs={settings.connectTimeoutMs} canImport={canImport} onClose={() => setActive(null)}
            />
          )}

          {/* Scan log */}
          <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-5">
            <div className="flex items-center gap-3 mb-2">
              <h3 className="text-base font-bold text-gray-900">Scan Log</h3>
              <span className="text-xs font-semibold text-gray-500">{scan.log.filter((l) => l.level === 'error').length} error(s)</span>
              <button onClick={() => setShowLog((v) => !v)} className="ml-auto text-xs text-blue-600 font-bold hover:underline cursor-pointer">{showLog ? 'Hide' : 'Show'}</button>
              <button onClick={scan.clearLog} className="text-xs text-gray-600 font-bold hover:underline cursor-pointer">Clear</button>
            </div>
            {showLog && (
              <div className="max-h-56 overflow-auto font-mono text-xs bg-gray-900 text-gray-100 rounded-xl p-3.5 space-y-1">
                {scan.log.length === 0 && <div className="text-gray-500">No activity yet.</div>}
                {scan.log.map((l, i) => (
                  <div key={i} className={l.level === 'error' ? 'text-red-300' : l.level === 'success' ? 'text-emerald-300' : ''}>[{l.time}] {l.message}</div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
