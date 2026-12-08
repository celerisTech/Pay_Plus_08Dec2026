import { NextResponse } from 'next/server';
import { verifyAuth, checkPermission } from '@/app/api/utils/auth';
import { cancelCompanySyncLock } from '@/lib/biometric-device/sync-lock';

export const dynamic = 'force-dynamic';

/**
 * POST /api/biometric-sync/cancel
 * Cancels an active biometric sync running for the requested company.
 */
export async function POST(req: Request) {
  const { authenticated, user } = verifyAuth(req);
  if (!authenticated) {
    return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
  }

  const hasPermissionFlag = await checkPermission(user.userId, 'BIOMETRIC', 'create');
  if (!hasPermissionFlag) {
    return NextResponse.json({ success: false, message: 'Permission Denied' }, { status: 403 });
  }

  try {
    const body = await req.json();
    const companyId = Number(body?.companyId);
    if (!companyId || isNaN(companyId)) {
      return NextResponse.json({ success: false, message: 'Company ID is required' }, { status: 400 });
    }

    const cancelled = cancelCompanySyncLock(companyId);
    return NextResponse.json({
      success: true,
      cancelled,
      message: cancelled ? 'Biometric sync cancellation requested.' : 'No active sync found for this company.',
    });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Failed to cancel sync';
    return NextResponse.json({ success: false, message: msg }, { status: 500 });
  }
}

