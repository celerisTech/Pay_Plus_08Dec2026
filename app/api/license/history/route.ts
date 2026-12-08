import { NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import db, { runWithDatabase } from '@/lib/db';
import { verifyAuth, checkPermission } from '@/app/api/utils/auth';
import { ensureLicenseRegistryColumns } from '@/lib/license-registry';
import { calculateValidationDays, evaluateLicenseExpiry } from '@/lib/license-status';

export const dynamic = 'force-dynamic';

interface LicenseHistoryResponseItem {
    id: number;
    licenseKey: string;
    startDate: string | Date | null;
    endDate: string | Date | null;
    validationDays: number;
    daysRemaining: number;
    isActive: boolean;
    status: 'ACTIVE' | 'EXPIRING_SOON' | 'EXPIRED' | 'REPLACED';
    alertLevel: string;
    createdAt: string | Date | null;
}

function noStoreJson(payload: Record<string, unknown>, status = 200) {
    const res = NextResponse.json(payload, { status });
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
}

/**
 * GET /api/license/history
 * Returns active license summary + full license history for the authenticated company DB.
 */
export async function GET(request: Request) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated || !user) {
            return noStoreJson({ success: false, message: 'Unauthorized access' }, 401);
        }

        const roleLower = String(user.role || '').trim().toLowerCase();
        const isOwnerOrAdmin = roleLower === 'owner' || roleLower === 'admin' || roleLower === 'master';
        const canView =
            isOwnerOrAdmin ||
            (await checkPermission(user, 'LICENSE', 'view')) ||
            (await checkPermission(user, 'COMPANY', 'view'));

        if (!canView) {
            return noStoreJson({ success: false, message: 'Permission denied' }, 403);
        }

        const targetDb = request.headers.get('x-database-name')?.trim()
            || user.dbName
            || user.selectedDbName
            || '';

        const fetchHistory = async () => {
            await ensureLicenseRegistryColumns();

            let companyName = '';
            try {
                const [compRows] = await db.query<RowDataPacket[]>(
                    `SELECT pr_company_name FROM pr_company_master ORDER BY pr_company_id ASC LIMIT 1`
                );
                if (compRows && compRows.length > 0) {
                    companyName = String(compRows[0].pr_company_name || '');
                }
            } catch {
                // Ignore if pr_company_master query fails
            }

            const [rows] = await db.query<RowDataPacket[]>(
                `SELECT
                    pr_license_id,
                    pr_company_id,
                    pr_license_key,
                    pr_license_hash,
                    pr_start_date,
                    pr_expiry_date,
                    pr_validation_days,
                    pr_is_active,
                    pr_created_at,
                    pr_updated_at
                 FROM pr_license_registry
                 ORDER BY pr_license_id DESC`
            );

            const items: LicenseHistoryResponseItem[] = (rows || []).map((row) => {
                const rawStart = row.pr_start_date ? new Date(row.pr_start_date) : null;
                const rawCreated = row.pr_created_at ? new Date(row.pr_created_at) : null;
                const startDate = (
                    rawStart && rawCreated && rawStart.getTime() > rawCreated.getTime() + 60_000
                        ? row.pr_created_at
                        : (row.pr_start_date || row.pr_created_at || null)
                ) as string | Date | null;
                const endDate = (row.pr_expiry_date || null) as string | Date | null;
                const validationDays =
                    row.pr_validation_days !== null && row.pr_validation_days !== undefined
                        ? Number(row.pr_validation_days)
                        : calculateValidationDays(startDate, endDate);
                const evaluated = evaluateLicenseExpiry(endDate);
                const isActiveFlag = Number(row.pr_is_active) === 1;

                let historyStatus: 'ACTIVE' | 'EXPIRING_SOON' | 'EXPIRED' | 'REPLACED' = 'REPLACED';
                if (isActiveFlag) {
                    if (evaluated.status === 'expired') {
                        historyStatus = 'EXPIRED';
                    } else if (evaluated.alertLevel === 'critical' || evaluated.alertLevel === 'warning') {
                        historyStatus = 'EXPIRING_SOON';
                    } else {
                        historyStatus = 'ACTIVE';
                    }
                } else if (evaluated.status === 'expired') {
                    historyStatus = 'EXPIRED';
                }

                return {
                    id: Number(row.pr_license_id),
                    licenseKey: String(
                        row.pr_license_key ||
                        (row.pr_license_hash ? `HASH:${String(row.pr_license_hash).slice(0, 12)}...` : '-')
                    ),
                    startDate,
                    endDate,
                    validationDays,
                    daysRemaining: isActiveFlag ? evaluated.daysRemaining : 0,
                    isActive: isActiveFlag,
                    status: historyStatus,
                    alertLevel: evaluated.alertLevel,
                    createdAt: (row.pr_created_at || null) as string | Date | null,
                };
            });

            const activeLicense = items.find((item) => item.isActive) || items[0] || null;

            return noStoreJson({
                success: true,
                companyName,
                dbName: targetDb || process.env.DB_NAME || '',
                activeLicense,
                history: items,
            });
        };

        return targetDb ? await runWithDatabase(targetDb, fetchHistory) : await fetchHistory();
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Failed to load license history';
        console.error('[API/License History] Error:', error);
        return noStoreJson({ success: false, message }, 500);
    }
}
