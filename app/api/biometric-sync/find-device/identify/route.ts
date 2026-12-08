import { inspectDevice } from '@/lib/biometric-device/zk-inspector';
import { lastSuccessfulSync, logDeviceEvent } from '@/lib/biometric-device/store';
import { readArpTable } from '@/lib/biometric-device/network';
import { COMMON_BIOMETRIC_PORTS, ZK_PROTOCOL_PORTS, type DiscoveredDevice } from '@/lib/biometric-device/types';
import { errorMessage, guard, json, parseTarget } from '../_shared';

export const dynamic = 'force-dynamic';

/**
 * POST { ip, port, commKey, protocol, timeoutMs, openPorts?, mac? }
 * Quick handshake (device info + counts only, no data download).
 */
export async function POST(req: Request) {
  const g = await guard(req, 'view');
  if (!g.ok) return g.response;

  const body = await req.json();
  const companyId = body.companyId ? Number(body.companyId) : (body.pr_company_id ? Number(body.pr_company_id) : g.companyId);
  const { target, error } = parseTarget(body);
  if (!target) return json({ success: false, message: error }, 400);

  const openPorts: number[] = Array.isArray(body.openPorts) ? body.openPorts.map(Number) : [];
  const base: DiscoveredDevice = {
    ip: target.ip, port: target.port, openPorts, mac: body.mac ? String(body.mac) : null,
    status: 'OFFLINE', communication: '', protocol: null, manufacturer: null, model: null, serialNumber: null,
    firmware: null, userCount: null, logCount: null, lastSync: null, error: null,
  };
  base.lastSync = (await lastSuccessfulSync([target.ip])).get(target.ip) ?? null;

  if (!ZK_PROTOCOL_PORTS.has(target.port) && target.protocol === 'auto') {
    const label = COMMON_BIOMETRIC_PORTS.find((p) => p.port === target.port)?.label ?? 'Unknown service';
    return json({
      success: true,
      device: {
        ...base, status: 'PORT_OPEN', manufacturer: label,
        communication: `Port ${target.port} open — protocol not supported by PayPlus (only ZK protocol devices can be read)`,
      },
    });
  }

  try {
    const res = await inspectDevice({ ...target, infoOnly: true });
    const d = res.device;
    if (!base.mac) base.mac = d.mac ?? (await readArpTable()).get(target.ip) ?? null;
    const device: DiscoveredDevice = {
      ...base, status: 'ONLINE', protocol: d.protocol, manufacturer: d.manufacturer, model: d.model,
      serialNumber: d.serialNumber, firmware: d.firmware, userCount: d.capacity.users, logCount: d.capacity.logs,
      communication: `Connected via ${d.transport.toUpperCase()}${target.commKey ? ' (comm key OK)' : ''} in ${res.durationMs} ms`,
    };
    await logDeviceEvent({ companyId, ip: target.ip, port: target.port, serial: d.serialNumber, event: 'CONNECT', status: 'SUCCESS', message: device.communication, createdBy: g.username });
    return json({ success: true, device, warnings: res.warnings });
  } catch (err) {
    const message = errorMessage(err);
    const authFailed = /AUTH_FAILED/i.test(message);
    await logDeviceEvent({ companyId, ip: target.ip, port: target.port, event: authFailed ? 'AUTH_ERROR' : 'CONNECT', status: 'FAILED', message, createdBy: g.username });
    return json({
      success: true,
      device: {
        ...base,
        status: authFailed ? 'AUTH_FAILED' : openPorts.length ? 'PORT_OPEN' : 'OFFLINE',
        communication: authFailed ? 'Authentication failed — check Comm Key' : 'No ZK protocol response',
        error: message,
      },
    });
  }
}
