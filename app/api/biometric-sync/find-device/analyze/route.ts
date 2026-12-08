import { analyze } from '@/lib/biometric-device/store';
import type { DeviceLog, DeviceUser } from '@/lib/biometric-device/types';
import { errorMessage, guard, json, parseCompanyId } from '../_shared';

export const dynamic = 'force-dynamic';

/** POST { companyId, users, logs } — compare device data with PayPlus (read-only). */
export async function POST(req: Request) {
  const g = await guard(req, 'view');
  if (!g.ok) return g.response;

  const body = await req.json();
  const companyId = parseCompanyId(body.companyId);
  if (!companyId) return json({ success: false, message: 'Company is required' }, 400);
  const users: DeviceUser[] = Array.isArray(body.users) ? body.users : [];
  const logs: DeviceLog[] = Array.isArray(body.logs) ? body.logs : [];

  try {
    return json({ success: true, ...(await analyze(companyId, users, logs)) });
  } catch (err) {
    return json({ success: false, message: `Comparison failed: ${errorMessage(err)}` }, 500);
  }
}
