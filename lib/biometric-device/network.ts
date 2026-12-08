import 'server-only';
import os from 'os';
import net from 'net';
import { execFile } from 'child_process';
import { ipToInt, intToIp, isPrivateIp } from './ip';

export interface LocalNetwork {
  iface: string;
  address: string;
  netmask: string;
  cidr: string;
  rangeStart: string;
  rangeEnd: string;
}

export function getLocalNetworks(): LocalNetwork[] {
  const result: LocalNetwork[] = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const cfg of list || []) {
      if (cfg.family !== 'IPv4' || cfg.internal || !isPrivateIp(cfg.address)) continue;
      const addr = ipToInt(cfg.address)!;
      const mask = ipToInt(cfg.netmask) ?? 0xffffff00;
      // Cap very large subnets (e.g. /16) to the host's own /24 so a scan stays local and fast.
      const effectiveMask = (mask >>> 0) < 0xfffffc00 ? 0xffffff00 : mask >>> 0;
      const network = (addr & effectiveMask) >>> 0;
      const broadcast = (network | (~effectiveMask >>> 0)) >>> 0;
      const bits = 32 - Math.log2((~effectiveMask >>> 0) + 1);
      result.push({
        iface: name,
        address: cfg.address,
        netmask: cfg.netmask,
        cidr: `${intToIp(network)}/${bits}`,
        rangeStart: intToIp(network + 1),
        rangeEnd: intToIp(broadcast - 1),
      });
    }
  }
  return result;
}

export function probePort(ip: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    const done = (open: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.connect(port, ip);
  });
}

function normalizeMac(mac: string): string {
  return mac.replace(/-/g, ':').toUpperCase();
}

// Reads the OS ARP cache (populated by the TCP probes) to resolve MAC addresses.
export function readArpTable(): Promise<Map<string, string>> {
  return new Promise((resolve) => {
    execFile('arp', ['-a'], { windowsHide: true, timeout: 5000 }, (err, stdout) => {
      const map = new Map<string, string>();
      if (err || !stdout) return resolve(map);
      const re = /(\d{1,3}(?:\.\d{1,3}){3})\D+?(([0-9a-fA-F]{1,2}[:-]){5}[0-9a-fA-F]{1,2})/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(stdout))) {
        const mac = normalizeMac(m[2]);
        if (mac !== 'FF:FF:FF:FF:FF:FF') map.set(m[1], mac);
      }
      resolve(map);
    });
  });
}

export function validateScanTargets(ips: unknown): { ips: string[]; error: string | null } {
  if (!Array.isArray(ips) || ips.length === 0) return { ips: [], error: 'No IP addresses supplied' };
  if (ips.length > 256) return { ips: [], error: 'Too many IP addresses in one batch (max 256)' };
  const clean: string[] = [];
  for (const raw of ips) {
    const ip = String(raw).trim();
    if (!isPrivateIp(ip)) return { ips: [], error: `${ip} is not a private LAN address — scanning outside the local network is not allowed` };
    clean.push(ip);
  }
  return { ips: clean, error: null };
}

export function validatePorts(ports: unknown): { ports: number[]; error: string | null } {
  if (!Array.isArray(ports) || ports.length === 0) return { ports: [], error: 'No ports supplied' };
  if (ports.length > 16) return { ports: [], error: 'Too many ports (max 16)' };
  const clean = ports.map(Number);
  if (clean.some((p) => !Number.isInteger(p) || p < 1 || p > 65535)) return { ports: [], error: 'Invalid port number' };
  return { ports: clean, error: null };
}
