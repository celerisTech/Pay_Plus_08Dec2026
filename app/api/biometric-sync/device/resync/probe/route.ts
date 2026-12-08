import { NextResponse } from 'next/server';
import { verifyAuth, checkPermission } from '@/app/api/utils/auth';
import { withDistributedDeviceLock } from '@/lib/biometric-device/distributed-lock';
import { withDeviceLock } from '@/lib/biometric-device/device-lock';
import { executeResetResyncAction } from '@/lib/zkemkeeper-bridge';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
      return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = await checkPermission(user.userId, 'BIOMETRIC', 'view');
    if (!hasPermissionFlag) {
      return NextResponse.json(
        { success: false, message: 'Permission Denied: Cannot access biometric device data' },
        { status: 403 }
      );
    }

    const body = await req.json();
    const { ip, port = 4370, commKey = 0 } = body;

    if (!ip || !port) {
      return NextResponse.json(
        { success: false, message: 'Device IP and Port are required' },
        { status: 400 }
      );
    }

    // Acquire distributed & in-process device locks & run read-only probe
    const result = await withDistributedDeviceLock(ip, Number(port), 20, async () => {
      return await withDeviceLock(`${ip}:${Number(port)}`, async () => {
        return await executeResetResyncAction(ip, Number(port), Number(commKey || 0), 'Probe', 25000);
      });
    });

    return NextResponse.json(result);
  } catch (err: any) {
    console.error('[BiometricProbeError]', err);
    return NextResponse.json(
      {
        success: false,
        action: 'Probe',
        message: err.message || 'Failed to inspect biometric device',
      },
      { status: 500 }
    );
  }
}

