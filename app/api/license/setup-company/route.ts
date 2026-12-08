import { NextResponse } from 'next/server';
import { registerCompanyAndProvision, ensureCelerisSchema } from '@/lib/celeris-licensing';
import { collectMissingFields, toNullableString } from '@/lib/payload-parsers';

export const dynamic = 'force-dynamic';

/**
 * POST /api/license/setup-company
 * Automated licensing endpoint to register user & company into celeris_payroll
 * and automatically provision the company database schema.
 */
export async function POST(request: Request) {
    try {
        const body = await request.json();
        const { company_name, owner_name, phone_number, email, db_name, db_user, db_pass, db_host, username, password, role, is_super_admin, permissions } = body;

        const missing = collectMissingFields([
            ['Company Name', company_name],
            ['Database Name', db_name],
            ['Database Host', db_host],
            ['Database User', db_user],
            ['Username', username],
            ['Owner Name', owner_name],
            ['Role', role],
        ]);
        if (missing.length > 0) {
            return NextResponse.json(
                { success: false, error: `Missing required setup fields: ${missing.join(', ')}.` },
                { status: 400 }
            );
        }

        const result = await registerCompanyAndProvision({
            company: {
                company_name: String(company_name).trim(),
                owner_name: String(owner_name).trim(),
                phone_number: toNullableString(phone_number) ?? undefined,
                email: toNullableString(email) ?? undefined,
                db_name: String(db_name).trim(),
                db_user: String(db_user).trim(),
                db_pass: db_pass ?? '',
                db_host: String(db_host).trim(),
            },
            user: {
                username: String(username).trim(),
                password: password ?? '',
                full_name: String(owner_name).trim(),
                mobile: toNullableString(phone_number) ?? undefined,
                email: toNullableString(email) ?? undefined,
                role: String(role).trim(),
                is_super_admin: is_super_admin ? 1 : 0,
                permissions: toNullableString(permissions) ?? undefined,
            }
        });

        return NextResponse.json({
            success: true,
            message: `Company '${company_name}' and database '${db_name}' provisioned successfully.`,
            data: result
        });
    } catch (error: any) {
        console.error('API /api/license/setup-company error:', error);
        return NextResponse.json(
            { success: false, error: error.message || 'Internal server error during company setup' },
            { status: 500 }
        );
    }
}

/**
 * GET /api/license/setup-company
 * Ensures master celeris_payroll schema exists and returns status.
 */
export async function GET() {
    try {
        await ensureCelerisSchema();
        return NextResponse.json({
            success: true,
            message: 'Master celeris_payroll database schema initialized and ready.'
        });
    } catch (error: any) {
        return NextResponse.json(
            { success: false, error: error.message || 'Failed to initialize celeris_payroll schema' },
            { status: 500 }
        );
    }
}
