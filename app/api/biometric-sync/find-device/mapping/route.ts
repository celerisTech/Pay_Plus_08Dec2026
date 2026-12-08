import { logDeviceEvent, saveMapping } from '@/lib/biometric-device/store';
import { errorMessage, guard, json, parseCompanyId } from '../_shared';

export const dynamic = 'force-dynamic';

/** POST { companyId, deviceUserId, employeeId | null, serial? } — save or clear a manual device-user → employee mapping. */
export async function POST(req: Request) {
  const g = await guard(req, 'create');
  if (!g.ok) return g.response;

  const body = await req.json();
  const companyId = parseCompanyId(body.companyId);
  if (!companyId) return json({ success: false, message: 'Company is required' }, 400);
  const employeeId = body.employeeId === null || body.employeeId === '' || body.employeeId === undefined ? null : Number(body.employeeId);
  if (employeeId !== null && !Number.isInteger(employeeId)) return json({ success: false, message: 'Invalid employee ID' }, 400);
  const serial = body.serial ? String(body.serial) : null;

  try {
    const problem = await saveMapping(companyId, String(body.deviceUserId ?? ''), employeeId, serial, g.username);
    if (problem) return json({ success: false, message: problem }, 400);
    await logDeviceEvent({
      companyId, serial, event: 'MAPPING', status: 'SUCCESS', createdBy: g.username,
      message: employeeId === null ? `Removed mapping for device user ${body.deviceUserId}` : `Mapped device user ${body.deviceUserId} → employee ${employeeId}`,
    });
    return json({ success: true });
  } catch (err) {
    return json({ success: false, message: errorMessage(err) }, 500);
  }
}
