import os from 'os';
import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

function getSystemIP() {
  const interfaces = os.networkInterfaces();

  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === "IPv4" && !iface.internal) {
        return iface.address;
      }
    }
  }
  return null;
}

export async function GET() {
  const ip = getSystemIP();
  return NextResponse.json({ ip });
}
