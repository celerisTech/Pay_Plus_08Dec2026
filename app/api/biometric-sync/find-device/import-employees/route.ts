import { importEmployees, logDeviceEvent } from '@/lib/biometric-device/store';
import type { DeviceUser } from '@/lib/biometric-device/types';
import { errorMessage, guard, json, parseCompanyId } from '../_shared';

export const dynamic = 'force-dynamic';

/**
 * POST { companyId, users, userIds, dryRun, device? }
 * Creates only NEW employees (never updates existing records). dryRun returns the preview.
 */
export async function POST(req: Request) {
  const g = await guard(req, 'create');
  if (!g.ok) return g.response;

  const body = await req.json();
  const companyId = parseCompanyId(body.companyId);
  if (!companyId) return json({ success: false, message: 'Company is required' }, 400);
  const users: DeviceUser[] = Array.isArray(body.users) ? body.users : [];
  const userIds: string[] = Array.isArray(body.userIds) ? body.userIds.map(String) : [];
  if (!userIds.length) return json({ success: false, message: 'Select at least one employee' }, 400);
  const dryRun = body.dryRun !== false;
  const device = { ip: body.device?.ip ?? null, port: body.device?.port ?? null, serial: body.device?.serial ?? null };

  try {
    const result = await importEmployees(companyId, users, userIds, dryRun, g.username);
    if (!dryRun) {
      await logDeviceEvent({
        companyId, ...device, event: 'IMPORT_EMPLOYEES', status: 'SUCCESS', createdBy: g.username,
        message: `Created ${result.created.length} employee(s), skipped ${result.skipped.length}`,
      });
    }
    return json({ success: true, dryRun, ...result });
  } catch (err) {
    const message = errorMessage(err);
    if (!dryRun) await logDeviceEvent({ companyId, ...device, event: 'IMPORT_EMPLOYEES', status: 'FAILED', message, createdBy: g.username });
    return json({ success: false, message: `Employee import failed: ${message}` }, 500);
  }
}
