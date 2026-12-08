import { logDeviceEvent, readDeviceEvents } from '@/lib/biometric-device/store';
import { errorMessage, guard, json } from '../_shared';

export const dynamic = 'force-dynamic';

/** GET ?limit=&ip= — persisted device diagnostics and import history. */
export async function GET(req: Request) {
  const g = await guard(req, 'view');
  if (!g.ok) return g.response;
  const { searchParams } = new URL(req.url);
  const limit = Math.min(Math.max(Number(searchParams.get('limit')) || 200, 1), 1000);
  try {
    return json({ success: true, events: await readDeviceEvents(limit, searchParams.get('ip')) });
  } catch (err) {
    return json({ success: false, message: errorMessage(err) }, 500);
  }
}

const CLIENT_EVENTS = new Set(['DISCOVERY', 'RECALCULATE']);

/** POST { event?, status, message } — records a summary of a client-driven scan or recalculation. */
export async function POST(req: Request) {
  const g = await guard(req, 'view');
  if (!g.ok) return g.response;
  const body = await req.json();
  await logDeviceEvent({
    event: CLIENT_EVENTS.has(body.event) ? body.event : 'DISCOVERY',
    status: body.status === 'FAILED' ? 'FAILED' : body.status === 'SUCCESS' ? 'SUCCESS' : 'INFO',
    message: String(body.message ?? '').slice(0, 2000), createdBy: g.username,
  });
  return json({ success: true });
}
