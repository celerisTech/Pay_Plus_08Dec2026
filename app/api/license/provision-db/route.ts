import { NextResponse } from 'next/server';
import { provisionDatabaseWorkflow, sanitizeDatabaseName } from '@/lib/offline-db-provisioner';

export const dynamic = 'force-dynamic';

/**
 * POST /api/license/provision-db
 * Triggers automatic database provisioning workflow post-license verification
 */
export async function POST(request: Request) {
    try {
        const body = await request.json();
        const { licenseKey, companyName, licenseType = 'OFFLINE', expiresAt, ownerName, email, mobile, cloudApiUrl, cloudDbUrl } = body;

        if (!companyName) {
            return NextResponse.json(
                { success: false, error: 'Company Name is required for database provisioning.' },
                { status: 400 }
            );
        }

        const result = await provisionDatabaseWorkflow({
            licenseKey: licenseKey || 'INTERNAL_DEV_KEY',
            companyName: companyName.trim(),
            licenseType: licenseType.toUpperCase() === 'ONLINE' ? 'ONLINE' : 'OFFLINE',
            expiresAt,
            ownerName,
            email,
            mobile,
            cloudApiUrl,
            cloudDbUrl
        });

        if (!result.success) {
            return NextResponse.json(
                { success: false, error: result.message, logs: result.logs },
                { status: 200 }
            );
        }

        return NextResponse.json({
            success: true,
            message: result.message,
            data: {
                dbName: result.dbName,
                dbUser: result.dbUser,
                dbHost: result.dbHost,
                licenseType: result.licenseType,
            },
            logs: result.logs
        });

    } catch (error: any) {
        console.error('[API/ProvisionDB] Error:', error);
        return NextResponse.json(
            { success: false, error: error.message || 'Internal server error during database provisioning' },
            { status: 500 }
        );
    }
}
