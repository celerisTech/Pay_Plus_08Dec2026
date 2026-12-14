import { NextResponse } from 'next/server';
import { verifyAuth, checkPermission } from '@/app/api/utils/auth';
import { getOTPayoutMode, setOTPayoutMode, OTPayoutMode } from '@/lib/db-ot-ledger';

const VALID_MODES: OTPayoutMode[] = ['auto_include', 'ask_before_salary', 'standalone_only'];

export async function GET(request: Request) {
  try {
    const auth = await verifyAuth(request);
    if (!auth.authenticated) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const canView =
      (await checkPermission(auth.user, 'OT_AMOUNT', 'view')) ||
      (await checkPermission(auth.user, 'PAYROLL', 'view'));
    if (!canView) {
      return NextResponse.json({ error: 'Permission Denied' }, { status: 403 });
    }
    const { searchParams } = new URL(request.url);
    const companyId = Number(searchParams.get('companyId') || auth.user?.companyId || 1);
    const mode = await getOTPayoutMode(companyId);
    return NextResponse.json({ success: true, mode });
  } catch (error: any) {
    return NextResponse.json({ error: error.message || 'Failed to load OT payout settings' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const auth = await verifyAuth(request);
    if (!auth.authenticated) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const canEdit =
      (await checkPermission(auth.user, 'OT_AMOUNT', 'edit')) ||
      (await checkPermission(auth.user, 'PAYROLL', 'edit')) ||
      (await checkPermission(auth.user, 'OT_RULES', 'edit'));
    if (!canEdit) {
      return NextResponse.json({ error: 'Permission Denied' }, { status: 403 });
    }
    const body = await request.json();
    const companyId = Number(body.companyId || auth.user?.companyId || 1);
    const mode = body.mode as OTPayoutMode;
    if (!VALID_MODES.includes(mode)) {
      return NextResponse.json({ error: 'Invalid OT payout mode' }, { status: 400 });
    }
    await setOTPayoutMode(companyId, mode, auth.user?.username || auth.user?.userId || 'SYSTEM');
    return NextResponse.json({ success: true, mode });
  } catch (error: any) {
    return NextResponse.json({ error: error.message || 'Failed to save OT payout settings' }, { status: 500 });
  }
}
