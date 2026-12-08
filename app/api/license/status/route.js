/**
 * License Status API Endpoint
 * Reads license status from the local MySQL pr_license_registry table
 * Replaces the old file-based .license check
 */

import { NextResponse } from 'next/server';
import db, { runWithDatabase } from '@/lib/db';
import { evaluateLicenseExpiry } from '@/lib/license-status';

export const dynamic = 'force-dynamic';

function noStoreJson(payload, status = 200) {
    const res = NextResponse.json(payload, { status });
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
}

/**
 * GET /api/license/status
 * Returns the current license status from MySQL (scoped to x-database-name / dbName when provided)
 */
export async function GET(request) {
    try {
        const { searchParams } = new URL(request.url);
        const targetDb = request.headers.get('x-database-name')?.trim()
            || searchParams.get('dbName')?.trim()
            || '';

        const queryStatus = async () => {
            // Get the most recent active license from the target tenant registry
            const [rows] = await db.query(
                `SELECT pr_license_key, pr_license_hash, pr_expiry_date, pr_is_active, pr_created_at
                 FROM pr_license_registry
                 WHERE pr_is_active = 1
                 ORDER BY pr_license_id DESC
                 LIMIT 1`
            );

            if (!rows || rows.length === 0) {
                return noStoreJson({
                    status: 'no_license',
                    shouldWarn: false,
                    daysRemaining: 0,
                    message: 'No active license found'
                });
            }

            const license = rows[0];
            return noStoreJson(evaluateLicenseExpiry(license.pr_expiry_date));
        };

        return targetDb ? await runWithDatabase(targetDb, queryStatus) : await queryStatus();

    } catch (error) {
        console.error('[License Status] Error checking license status:', error);
        return noStoreJson({
            status: 'no_license',
            shouldWarn: false,
            daysRemaining: 0,
            message: 'No active license found'
        }, 200);
    }
}
