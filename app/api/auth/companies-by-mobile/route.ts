import { NextResponse } from 'next/server';
import { findCompaniesByMobileOrUsername } from '@/lib/celeris-licensing';

export const dynamic = 'force-dynamic';

/**
 * GET or POST /api/auth/companies-by-mobile
 * Returns all companies registered in Master DB for a given mobile number or username.
 */
export async function GET(request: Request) {
    try {
        const { searchParams } = new URL(request.url);
        const identifier = searchParams.get('mobile') || searchParams.get('phone') || searchParams.get('username') || searchParams.get('identifier') || '';

        if (!identifier.trim()) {
            return NextResponse.json(
                { success: false, error: 'Mobile number or username is required' },
                { status: 400 }
            );
        }

        const companies = await findCompaniesByMobileOrUsername(identifier.trim());

        return NextResponse.json({
            success: true,
            count: companies.length,
            multipleCompanies: companies.length > 1,
            companies: companies.map(c => ({
                id: c.company_id,
                company_id: c.company_id,
                name: c.company_name,
                company_name: c.company_name,
                code: c.company_code || '',
                db_name: c.db_name,
                owner_name: c.owner_name || ''
            }))
        });
    } catch (error: any) {
        console.error('[API/companies-by-mobile] Error:', error);
        return NextResponse.json(
            { success: false, error: error.message || 'Internal server error' },
            { status: 500 }
        );
    }
}

export async function POST(request: Request) {
    try {
        const body = await request.json();
        const identifier = body.mobile || body.phone || body.username || body.identifier || '';

        if (!identifier || !identifier.toString().trim()) {
            return NextResponse.json(
                { success: false, error: 'Mobile number or username is required' },
                { status: 400 }
            );
        }

        const companies = await findCompaniesByMobileOrUsername(identifier.toString().trim());

        return NextResponse.json({
            success: true,
            count: companies.length,
            multipleCompanies: companies.length > 1,
            companies: companies.map(c => ({
                id: c.company_id,
                company_id: c.company_id,
                name: c.company_name,
                company_name: c.company_name,
                code: c.company_code || '',
                db_name: c.db_name,
                owner_name: c.owner_name || ''
            }))
        });
    } catch (error: any) {
        console.error('[API/companies-by-mobile] Error:', error);
        return NextResponse.json(
            { success: false, error: error.message || 'Internal server error' },
            { status: 500 }
        );
    }
}

