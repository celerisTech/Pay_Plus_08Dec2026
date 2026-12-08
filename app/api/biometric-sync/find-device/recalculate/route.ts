import { listPunchDays, logDeviceEvent } from '@/lib/biometric-device/store';
import { POST as validateShift } from '@/app/api/attendance/validate-shift/route';
import { errorMessage, guard, json, parseCompanyId } from '../_shared';

export const dynamic = 'force-dynamic';

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS_PER_CALL = 7;

/**
 * POST { companyId, action: 'list', fromDate, toDate } → days with stored punches
 * POST { companyId, action: 'run', dates }            → runs the existing shift validation
 *                                                         for up to 7 days per call
 * The client drives batches so it can show progress and stop at any time.
 */
export async function POST(req: Request) {
  const g = await guard(req, 'create');
  if (!g.ok) return g.response;

  const body = await req.json();
  const companyId = parseCompanyId(body.companyId);
  if (!companyId) return json({ success: false, message: 'Company is required' }, 400);

  try {
    if (body.action === 'list') {
      if (!YMD.test(body.fromDate ?? '') || !YMD.test(body.toDate ?? '')) return json({ success: false, message: 'From and To dates are required' }, 400);
      return json({ success: true, dates: await listPunchDays(companyId, body.fromDate, body.toDate) });
    }

    const dates: string[] = Array.isArray(body.dates) ? body.dates.filter((d: unknown) => YMD.test(String(d))) : [];
    if (!dates.length || dates.length > MAX_DAYS_PER_CALL) return json({ success: false, message: `Send 1-${MAX_DAYS_PER_CALL} dates per call` }, 400);

    const errors: string[] = [];
    for (const attendanceDate of dates) {
      const res = await validateShift(new Request(req.url, { method: 'POST', body: JSON.stringify({ companyId, attendanceDate }) }));
      if (!res.ok) errors.push(`${attendanceDate}: ${(await res.json().catch(() => ({})))?.message ?? res.status}`);
    }
    if (errors.length) {
      await logDeviceEvent({ companyId, event: 'RECALCULATE', status: 'FAILED', message: errors.join(' | '), createdBy: g.username });
    }
    return json({ success: true, done: dates.length - errors.length, errors });
  } catch (err) {
    return json({ success: false, message: `Recalculation failed: ${errorMessage(err)}` }, 500);
  }
}
