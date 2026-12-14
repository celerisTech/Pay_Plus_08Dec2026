import { NextRequest, NextResponse } from 'next/server';
import { verifyAuth } from '@/app/api/utils/auth';
import { syncFaceAttendance } from '@/lib/face-attendance-sync';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const { authenticated } = verifyAuth(req);
  if (!authenticated) {
    return NextResponse.json({ message: 'Unauthorized access' }, { status: 401 });
  }

  try {
    let body: any = {};
    try {
      body = await req.json();
    } catch {
      body = {};
    }

    const companyId = body?.companyId ? Number(body.companyId) : undefined;
    const fromDate = typeof body?.fromDate === 'string' ? body.fromDate : undefined;
    const toDate = typeof body?.toDate === 'string' ? body.toDate : undefined;
    const forceReconcile = Boolean(body?.forceReconcile);
    const batchLimit = body?.batchLimit ? Number(body.batchLimit) : undefined;

    const result = await syncFaceAttendance({
      companyId: Number.isFinite(companyId) ? companyId : undefined,
      fromDate,
      toDate,
      forceReconcile,
      batchLimit: Number.isFinite(batchLimit) ? batchLimit : undefined,
    });

    return NextResponse.json({
      message: 'Face attendance sync completed',
      ...result,
    });
  } catch (error: any) {
    console.error('[POST /api/face-attendance/sync] Error:', error);
    return NextResponse.json(
      { message: 'Failed to sync face attendance', error: error?.message || 'Unknown error' },
      { status: 500 }
    );
  }
}

