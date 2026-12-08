import { NextResponse } from 'next/server';
import pool, { runWithDatabase } from '@/lib/db';

export const dynamic = 'force-dynamic';

/**
 * GET /api/company/public-logo
 * Returns the active company logo and name without requiring authentication,
 * allowing the Login page and pre-auth views to display the company's branded logo.
 */
export async function GET(request: Request) {
    try {
        const { searchParams } = new URL(request.url);
        const targetDb = request.headers.get('x-database-name')?.trim()
            || searchParams.get('dbName')?.trim()
            || '';

        const runQuery = async () => {
            const [rows]: any = await pool.query(
                `SELECT pr_company_id, pr_company_name, pr_logo_url 
                 FROM pr_company_master 
                 WHERE pr_is_active = 1 
                 ORDER BY pr_company_id ASC 
                 LIMIT 1`
            );

            if (rows && rows.length > 0) {
                return NextResponse.json({
                    success: true,
                    companyId: rows[0].pr_company_id,
                    companyName: rows[0].pr_company_name,
                    logo: rows[0].pr_logo_url || null
                });
            }

            return NextResponse.json({
                success: true,
                logo: null,
                companyName: null
            });
        };

        const res = targetDb ? await runWithDatabase(targetDb, runQuery) : await runQuery();
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.headers.set('Pragma', 'no-cache');
        return res;
    } catch (error: any) {
        console.error('[API/company/public-logo] Error:', error);
        return NextResponse.json({ success: false, logo: null, error: error.message }, { status: 500 });
    }
}
