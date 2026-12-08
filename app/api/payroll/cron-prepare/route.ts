import { NextRequest, NextResponse } from 'next/server';
import { runScheduledSalaryPrepCron } from '@/lib/salary-prep-cron';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
    const expectedSecret = process.env.CRON_SECRET;
    if (!expectedSecret) {
        return NextResponse.json(
            { success: false, message: 'CRON_SECRET is not configured on the server.' },
            { status: 500 }
        );
    }

    const headerSecret =
        request.headers.get('x-cron-secret') ||
        request.headers.get('authorization')?.replace(/^Bearer\s+/i, '');

    if (!headerSecret || headerSecret !== expectedSecret) {
        return NextResponse.json({ success: false, message: 'Unauthorized cron request' }, { status: 401 });
    }

    try {
        const output = await runScheduledSalaryPrepCron();
        return NextResponse.json({
            success: true,
            istTime: output.istTime,
            results: output.results,
        });
    } catch (error: unknown) {
        console.error('Error in POST /api/payroll/cron-prepare:', error);
        return NextResponse.json(
            { success: false, message: error instanceof Error ? error.message : 'Error executing salary preparation cron' },
            { status: 500 }
        );
    }
}
