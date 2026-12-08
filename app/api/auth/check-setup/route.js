import { NextResponse } from 'next/server';
import db, { runWithDatabase } from '@/lib/db';

export const dynamic = 'force-dynamic';

/**
 * GET /api/auth/check-setup
 * Checks if the application setup is complete (Owner user created with password)
 */
export async function GET(request) {
    try {
        const { searchParams } = new URL(request.url);
        const targetDb = request.headers.get('x-database-name')?.trim()
            || searchParams.get('dbName')?.trim()
            || '';

        const runCheck = async () => {
            // Check if an owner exists and has a password
            const [users] = await db.query(
                'SELECT pr_user_id, pr_password_hash FROM pr_users WHERE pr_role = ? LIMIT 1',
                ['Owner']
            );

            if (!users || users.length === 0) {
                // No owner at all
                const res = NextResponse.json({
                    success: true,
                    setupNeeded: true,
                    reason: 'no_owner'
                });
                res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                res.headers.set('Pragma', 'no-cache');
                res.headers.set('Expires', '0');
                return res;
            }

            const owner = users[0];

            if (!owner.pr_password_hash || owner.pr_password_hash.trim() === '') {
                // Owner exists but no password (happens after license activation)
                const res = NextResponse.json({
                    success: true,
                    setupNeeded: true,
                    reason: 'no_password'
                });
                res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                res.headers.set('Pragma', 'no-cache');
                res.headers.set('Expires', '0');
                return res;
            }

            // Setup complete
            const res = NextResponse.json({
                success: true,
                setupNeeded: false
            });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        };

        return targetDb ? await runWithDatabase(targetDb, runCheck) : await runCheck();

    } catch (error) {
        console.error('Check setup error:', error);
        const res = NextResponse.json(
            { success: false, error: 'Database check failed' },
            { status: 500 }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}
