import { getLocalNetworks } from '@/lib/biometric-device/network';
import { COMMON_BIOMETRIC_PORTS } from '@/lib/biometric-device/types';
import { guard, json } from '../_shared';

export const dynamic = 'force-dynamic';

/** GET — this machine's private LAN interfaces, used to build the default scan range. */
export async function GET(req: Request) {
  const g = await guard(req, 'view');
  if (!g.ok) return g.response;
  return json({ success: true, networks: getLocalNetworks(), ports: COMMON_BIOMETRIC_PORTS });
}
