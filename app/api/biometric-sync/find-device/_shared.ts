import { NextResponse } from 'next/server';
import { verifyAuth, checkPermission } from '@/app/api/utils/auth';
import { isPrivateIp } from '@/lib/biometric-device/ip';
import type { DeviceProtocol } from '@/lib/biometric-device/types';

export function json(data: unknown, status = 200) {
  const res = NextResponse.json(data, { status });
  res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.headers.set('Pragma', 'no-cache');
  res.headers.set('Expires', '0');
  return res;
}

export type Guard = { ok: true; username: string; companyId: number | null } | { ok: false; response: NextResponse };

export async function guard(req: Request, action: 'view' | 'create'): Promise<Guard> {
  const { authenticated, user } = verifyAuth(req);
  if (!authenticated) return { ok: false, response: json({ success: false, message: 'Unauthorized access' }, 401) };
  const canAccess = await checkPermission(user.userId, 'BIOMETRIC', action);
  if (!canAccess) {
    return { ok: false, response: json({ success: false, message: 'Permission Denied: Biometric access required' }, 403) };
  }
  const companyId = user?.companyId ? Number(user.companyId) : null;
  return { ok: true, username: String(user.username || user.userId || 'SYSTEM'), companyId };
}

const PROTOCOLS: DeviceProtocol[] = ['auto', 'zk-tcp', 'zk-udp', 'zk-sdk'];

export interface DeviceTarget {
  ip: string;
  port: number;
  commKey: number;
  protocol: DeviceProtocol;
  timeoutMs: number;
}

export function parseTarget(body: Record<string, unknown>): { target: DeviceTarget | null; error: string | null } {
  const ip = String(body.ip ?? '').trim();
  const port = Number(body.port);
  if (!isPrivateIp(ip)) return { target: null, error: 'A private LAN IP address is required' };
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { target: null, error: 'Invalid port' };
  const protocol = PROTOCOLS.includes(body.protocol as DeviceProtocol) ? (body.protocol as DeviceProtocol) : 'auto';
  const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 10000, 1000), 60000);
  return { target: { ip, port, commKey: Number(body.commKey) || 0, protocol, timeoutMs }, error: null };
}

export function parseCompanyId(value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));
