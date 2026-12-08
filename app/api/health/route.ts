import { NextResponse } from 'next/server';
import pool, { RowDataPacket } from '@/lib/db';

export const dynamic = 'force-dynamic';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Type, X-Requested-With',
};

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: CORS_HEADERS,
  });
}

export async function GET() {
  try {
    const [dbResult] = await pool.query<RowDataPacket[]>('SELECT 1 as is_alive');
    const [empCount] = await pool.query<RowDataPacket[]>('SELECT COUNT(*) as total FROM pr_employee_master');
    const [userCount] = await pool.query<RowDataPacket[]>('SELECT COUNT(*) as total FROM pr_users');

    return NextResponse.json({
      status: 'ok',
      database: 'connected',
      isAlive: dbResult[0]?.is_alive === 1,
      totalEmployees: empCount[0]?.total || 0,
      totalUsers: userCount[0]?.total || 0,
      timestamp: new Date().toISOString(),
    }, {
      status: 200,
      headers: CORS_HEADERS,
    });
  } catch (error: any) {
    return NextResponse.json({
      status: 'error',
      database: 'disconnected',
      message: error?.message || 'Database connection error',
      timestamp: new Date().toISOString(),
    }, {
      status: 500,
      headers: CORS_HEADERS,
    });
  }
}
