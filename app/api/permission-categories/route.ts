import { NextRequest, NextResponse } from 'next/server';
import pool, { RowDataPacket, ResultSetHeader } from '@/lib/db';

export const dynamic = "force-dynamic";

// GET - Fetch all active permission categories
export async function GET(request: NextRequest) {
    try {
        const query = `
SELECT
pr_permission_id,
    pr_permission_code,
    pr_permission_name,
    pr_max_minutes_per_month,
    pr_max_count_per_month
            FROM pr_permission_master
            WHERE pr_is_active = 1 AND pr_module_name IS NULL
            ORDER BY pr_permission_name ASC
    `;

        const [rows] = await pool.query<RowDataPacket[]>(query);

        const res = NextResponse.json({ success: true, data: rows });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } catch (error: any) {
        console.error('Error fetching permission categories:', error);
        const res = NextResponse.json(
            { success: false, message: error.message },
            { status: 500 }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}
