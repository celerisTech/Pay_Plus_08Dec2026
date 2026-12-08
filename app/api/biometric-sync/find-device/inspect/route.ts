import { inspectDevice } from '@/lib/biometric-device/zk-inspector';
import { logDeviceEvent } from '@/lib/biometric-device/store';
import { readArpTable } from '@/lib/biometric-device/network';
import { errorMessage, guard, json, parseTarget } from '../_shared';

export const dynamic = 'force-dynamic';

/**
 * POST { ip, port, commKey, protocol, timeoutMs }
 * Full read-only download of device info, users and attendance logs. Nothing is imported or changed.
 */
export async function POST(req: Request) {
  const g = await guard(req, 'view');
  if (!g.ok) return g.response;

  const body = await req.json();
  const companyId = body.companyId ? Number(body.companyId) : (body.pr_company_id ? Number(body.pr_company_id) : g.companyId);
  const { target, error } = parseTarget(body);
  if (!target) return json({ success: false, message: error }, 400);

  try {
    const result = await inspectDevice({ ...target, timeoutMs: Math.max(target.timeoutMs, 8000) });
    if (!result.device.mac) result.device.mac = (await readArpTable()).get(target.ip) ?? null;
    await logDeviceEvent({
      companyId,
      ip: target.ip, port: target.port, serial: result.device.serialNumber, event: 'DATA_RETRIEVAL', status: 'SUCCESS',
      message: `Read ${result.users.length} user(s) and ${result.logs.length} log(s) in ${result.durationMs} ms${result.warnings.length ? ` — ${result.warnings.join('; ')}` : ''}`,
      createdBy: g.username,
    });
    return json({ success: true, ...result });
  } catch (err) {
    const message = errorMessage(err);
    await logDeviceEvent({ companyId, ip: target.ip, port: target.port, event: /AUTH_FAILED/i.test(message) ? 'AUTH_ERROR' : 'DATA_RETRIEVAL', status: 'FAILED', message, createdBy: g.username });
    return json({ success: false, message: `Could not read device ${target.ip}:${target.port} — ${message}` }, 502);
  }
}
