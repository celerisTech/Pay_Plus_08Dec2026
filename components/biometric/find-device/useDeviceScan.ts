'use client';

import { useCallback, useRef, useState } from 'react';
import { expandRange, isPrivateIp } from '@/lib/biometric-device/ip';
import { ZK_PROTOCOL_PORTS, type DeviceProtocol, type DiscoveredDevice } from '@/lib/biometric-device/types';
import { callFindDevice } from './api';

export type ScanMode = 'auto' | 'range' | 'manual';

export interface ScanSettings {
  mode: ScanMode;
  rangeStart: string;
  rangeEnd: string;
  manualIps: string;
  ports: number[];
  probeTimeoutMs: number;
  connectTimeoutMs: number;
  retries: number;
  protocol: DeviceProtocol;
  commKey: number;
}

export interface ScanLogEntry {
  time: string;
  level: 'info' | 'success' | 'error';
  message: string;
}

interface LocalNetwork { iface: string; address: string; cidr: string; rangeStart: string; rangeEnd: string }
interface ProbeHost { ip: string; openPorts: number[]; mac: string | null }

const BATCH = 128;
const IDENTIFY_CONCURRENCY = 6;

export function useDeviceScan() {
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0, phase: '' });
  const [devices, setDevices] = useState<DiscoveredDevice[]>([]);
  const [log, setLog] = useState<ScanLogEntry[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  const addLog = useCallback((level: ScanLogEntry['level'], message: string) => {
    setLog((prev) => [{ time: new Date().toLocaleTimeString(), level, message }, ...prev].slice(0, 500));
  }, []);

  const upsertDevice = useCallback((d: DiscoveredDevice) => {
    setDevices((prev) => {
      const idx = prev.findIndex((x) => x.ip === d.ip && x.port === d.port);
      if (idx === -1) return [...prev, d];
      const next = [...prev];
      next[idx] = d;
      return next;
    });
  }, []);

  const identify = useCallback(async (
    target: { ip: string; port: number; openPorts: number[]; mac: string | null },
    s: ScanSettings,
    signal: AbortSignal,
  ): Promise<DiscoveredDevice | null> => {
    let last: DiscoveredDevice | null = null;
    for (let attempt = 0; attempt <= s.retries && !signal.aborted; attempt++) {
      if (attempt > 0) addLog('info', `Retrying ${target.ip}:${target.port} (attempt ${attempt + 1})`);
      try {
        const res = await callFindDevice<{ device: DiscoveredDevice; warnings?: string[] }>('identify', {
          ...target, commKey: s.commKey, protocol: s.protocol, timeoutMs: s.connectTimeoutMs,
        }, signal);
        if (!res.success) { addLog('error', `${target.ip}: ${res.message}`); continue; }
        last = res.device;
        // Non-ZK ports never become ONLINE, so retrying them is pointless.
        if (last.status === 'ONLINE' || (last.status === 'PORT_OPEN' && !ZK_PROTOCOL_PORTS.has(target.port))) break;
      } catch (err) {
        if (signal.aborted) return last;
        addLog('error', `${target.ip}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (last) {
      upsertDevice(last);
      if (last.status === 'ONLINE') addLog('success', `${last.ip}:${last.port} — ${last.model ?? 'device'} (S/N ${last.serialNumber ?? 'n/a'}), ${last.userCount ?? '?'} users, ${last.logCount ?? '?'} logs`);
      else addLog(last.status === 'PORT_OPEN' ? 'info' : 'error', `${last.ip}:${last.port} — ${last.communication}${last.error ? ` (${last.error})` : ''}`);
    }
    return last;
  }, [addLog, upsertDevice]);

  const buildTargets = useCallback(async (s: ScanSettings, signal: AbortSignal): Promise<string[] | null> => {
    if (s.mode === 'manual') {
      const ips = Array.from(new Set(s.manualIps.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean)));
      const bad = ips.filter((ip) => !isPrivateIp(ip));
      if (bad.length) { addLog('error', `Not a private LAN address: ${bad.join(', ')}`); return null; }
      return ips;
    }
    if (s.mode === 'range') {
      const r = expandRange(s.rangeStart, s.rangeEnd);
      if (r.error) { addLog('error', r.error); return null; }
      return r.ips;
    }
    const res = await callFindDevice<{ networks: LocalNetwork[] }>('network', undefined, signal);
    if (!res.success || !res.networks.length) { addLog('error', res.message || 'No private network interface found on this computer'); return null; }
    const ips = new Set<string>();
    res.networks.forEach((n) => {
      addLog('info', `Interface ${n.iface} ${n.address} → scanning ${n.cidr}`);
      expandRange(n.rangeStart, n.rangeEnd).ips.forEach((ip) => { if (ip !== n.address) ips.add(ip); });
    });

    // Prioritize known configured devices and common biometric device IPs
    const configuredIps = new Set<string>();
    try {
      if (typeof window !== 'undefined') {
        const raw = localStorage.getItem('biometric-devices');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            parsed.forEach((d: any) => { if (d.ip) configuredIps.add(String(d.ip).trim()); });
          }
        }
      }
    } catch {
      // ignore
    }

    const sortedIps = Array.from(ips).sort((a, b) => {
      const aConf = configuredIps.has(a) ? -100 : 0;
      const bConf = configuredIps.has(b) ? -100 : 0;
      if (aConf !== bConf) return aConf - bConf;
      const aLast = Number(a.split('.').pop()) || 0;
      const bLast = Number(b.split('.').pop()) || 0;
      const score = (n: number) => (n === 201 ? -50 : n === 200 ? -40 : n === 202 ? -30 : n === 100 ? -20 : 0);
      return score(aLast) - score(bLast);
    });

    return sortedIps;
  }, [addLog]);

  const start = useCallback(async (s: ScanSettings) => {
    if (!s.ports.length) { addLog('error', 'Select at least one port to scan'); return; }
    const controller = new AbortController();
    abortRef.current = controller;
    const { signal } = controller;
    setScanning(true);
    setDevices([]);
    const started = Date.now();

    try {
      const ips = await buildTargets(s, signal);
      if (!ips || signal.aborted) return;
      addLog('info', `Scanning ${ips.length} address(es) on port(s) ${s.ports.join(', ')}`);

      let targets: { ip: string; port: number; openPorts: number[]; mac: string | null }[];
      if (s.mode === 'manual') {
        // Manual entries are contacted directly so UDP-only devices are not missed by the TCP probe.
        targets = ips.flatMap((ip) => s.ports.map((port) => ({ ip, port, openPorts: [], mac: null })));
      } else {
        const hosts: ProbeHost[] = [];
        setProgress({ done: 0, total: ips.length, phase: 'Probing network' });

        const chunks: string[][] = [];
        for (let i = 0; i < ips.length; i += BATCH) {
          chunks.push(ips.slice(i, i + BATCH));
        }

        let probedDone = 0;
        // Probe chunks concurrently for ultra-fast network discovery
        await Promise.all(
          chunks.map(async (batch) => {
            if (signal.aborted) return;
            const res = await callFindDevice<{ hosts: ProbeHost[] }>('probe', { ips: batch, ports: s.ports, timeoutMs: s.probeTimeoutMs }, signal);
            if (!res.success) {
              addLog('error', res.message || 'Probe failed');
            } else {
              res.hosts.forEach((h) => {
                hosts.push(h);
                addLog('info', `Open port(s) ${h.openPorts.join(', ')} on ${h.ip}${h.mac ? ` [${h.mac}]` : ''}`);
              });
            }
            probedDone += batch.length;
            setProgress({ done: Math.min(probedDone, ips.length), total: ips.length, phase: 'Probing network' });
          })
        );
        targets = hosts.map((h) => ({ ip: h.ip, port: h.openPorts.find((p) => ZK_PROTOCOL_PORTS.has(p)) ?? h.openPorts[0], openPorts: h.openPorts, mac: h.mac }));
      }

      setProgress({ done: 0, total: targets.length, phase: 'Identifying devices' });
      let done = 0;
      const queue = [...targets];
      await Promise.all(Array.from({ length: IDENTIFY_CONCURRENCY }, async () => {
        while (queue.length && !signal.aborted) {
          await identify(queue.shift()!, s, signal);
          done++;
          setProgress({ done, total: targets.length, phase: 'Identifying devices' });
        }
      }));

      const summary = signal.aborted
        ? 'Scan stopped by user'
        : `Scan finished in ${((Date.now() - started) / 1000).toFixed(1)}s — ${targets.length} responding host(s)`;
      addLog(signal.aborted ? 'error' : 'success', summary);
      callFindDevice('events', { status: 'INFO', message: `${summary} (mode ${s.mode}, ports ${s.ports.join(',')}, ${ips.length} address(es))` }).catch(() => undefined);
    } catch (err) {
      if (!signal.aborted) addLog('error', `Scan failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setScanning(false);
      abortRef.current = null;
    }
  }, [addLog, buildTargets, identify]);

  const stop = useCallback(() => abortRef.current?.abort(), []);

  const retryDevice = useCallback(async (d: DiscoveredDevice, s: ScanSettings) => {
    const controller = new AbortController();
    await identify({ ip: d.ip, port: d.port, openPorts: d.openPorts, mac: d.mac }, s, controller.signal);
  }, [identify]);

  return { scanning, progress, devices, log, start, stop, retryDevice, clearLog: () => setLog([]) };
}
