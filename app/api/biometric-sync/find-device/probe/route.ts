import { probePort, readArpTable, validatePorts, validateScanTargets } from '@/lib/biometric-device/network';
import { guard, json } from '../_shared';

export const dynamic = 'force-dynamic';

const CONCURRENCY = 128;

/**
 * POST { ips: string[], ports: number[], timeoutMs }
 * Probes one batch of private-LAN hosts. The client drives batching so the UI
 * shows progress and can stop at any time.
 */
export async function POST(req: Request) {
  const g = await guard(req, 'view');
  if (!g.ok) return g.response;

  const body = await req.json();
  const targets = validateScanTargets(body.ips);
  if (targets.error) return json({ success: false, message: targets.error }, 400);
  const ports = validatePorts(body.ports);
  if (ports.error) return json({ success: false, message: ports.error }, 400);
  const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 250, 80), 5000);

  const jobs = targets.ips.flatMap((ip) => ports.ports.map((port) => ({ ip, port })));
  const open = new Map<string, number[]>();
  for (let i = 0; i < jobs.length; i += CONCURRENCY) {
    const chunk = jobs.slice(i, i + CONCURRENCY);
    const results = await Promise.all(chunk.map((j) => probePort(j.ip, j.port, timeoutMs)));
    results.forEach((isOpen, idx) => {
      if (!isOpen) return;
      const { ip, port } = chunk[idx];
      open.set(ip, [...(open.get(ip) ?? []), port]);
    });
  }

  const arp = open.size ? await readArpTable() : new Map<string, string>();
  const hosts = Array.from(open.entries()).map(([ip, openPorts]) => ({ ip, openPorts, mac: arp.get(ip) ?? null }));
  return json({ success: true, scanned: targets.ips.length, hosts });
}
