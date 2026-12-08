import { NextResponse } from 'next/server';
import { verifyAuth } from '../../utils/auth';
import { findCompaniesByMobileOrUsername } from '@/lib/celeris-licensing';
import { syncActiveDbEnvironment } from '@/lib/offline-db-provisioner';
import { ensureTenantSchemaSynced } from '@/lib/db';

export const dynamic = 'force-dynamic';

/**
 * POST /api/company/switch
 * Verifies the authenticated user has access to the requested company DB
 * and syncs active `.env` DB settings when switching companies.
 */
export async function POST(request: Request) {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated || !user) {
        return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }

    try {
        const body = await request.json();
        const requestedDb = typeof body?.dbName === 'string' ? body.dbName.trim() : '';
        const requestedCompanyId = body?.companyId !== undefined && body?.companyId !== null
            ? Number(body.companyId)
            : null;

        if (!requestedDb) {
            return NextResponse.json({ success: false, message: 'dbName is required' }, { status: 400 });
        }

        const identifier = String(user.phone || user.mobile || user.username || '').trim();
        let matchedCompany: any = null;
        if (identifier) {
            const masterCompanies = await findCompaniesByMobileOrUsername(identifier);
            matchedCompany = masterCompanies.find((c) =>
                c.db_name?.trim().toLowerCase() === requestedDb.toLowerCase() &&
                (!requestedCompanyId || Number(c.company_id) === requestedCompanyId)
            ) || masterCompanies.find((c) => c.db_name?.trim().toLowerCase() === requestedDb.toLowerCase());
        }

        const sameTokenDb = Boolean(user.dbName && String(user.dbName).trim().toLowerCase() === requestedDb.toLowerCase());
        if (!matchedCompany && !sameTokenDb) {
            return NextResponse.json(
                { success: false, message: 'Company database is not assigned to this account' },
                { status: 403 }
            );
        }

        const synced = await syncActiveDbEnvironment({
            database: matchedCompany?.db_name || requestedDb,
            host: matchedCompany?.db_host,
            user: matchedCompany?.db_user,
            password: matchedCompany?.db_pass ?? undefined,
        });

        try {
            await ensureTenantSchemaSynced({
                database: matchedCompany?.db_name || requestedDb,
                host: matchedCompany?.db_host,
                user: matchedCompany?.db_user,
                password: matchedCompany?.db_pass ?? undefined,
            });
        } catch (syncErr: any) {
            console.warn('[API/Company Switch] Schema sync notice:', syncErr?.message || syncErr);
        }

        return NextResponse.json({
            success: true,
            synced,
            dbName: matchedCompany?.db_name || requestedDb,
        });
    } catch (error: any) {
        console.error('[API/Company Switch] Error:', error);
        return NextResponse.json(
            { success: false, message: error?.message || 'Failed to switch active company' },
            { status: 500 }
        );
    }
}

