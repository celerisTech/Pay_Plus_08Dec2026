import { NextResponse } from 'next/server';
import pool from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
    let connection: any = null;
    try {
        connection = await pool.getConnection();

        return NextResponse.json({ success: true, message: 'Database ready' });
    } catch (error: any) {
        return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    } finally {
        if (connection && typeof connection.release === 'function') {
            connection.release();
        }
    }
}
