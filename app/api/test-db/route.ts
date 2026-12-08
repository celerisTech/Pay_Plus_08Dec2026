import pool from '@/lib/db';
import { NextResponse } from 'next/server';

export const dynamic = "force-dynamic";

export async function GET() {
    try {
        const [schema] = await pool.query("DESCRIBE pr_employee_master");
        return NextResponse.json({ success: true, columnsCount: schema.length });
    } catch(err: any) {
        return NextResponse.json({ error: err.message });
    }
}
