import { NextResponse } from 'next/server';
import os from 'os';
import net from 'net';
import { verifyAuth, checkPermission } from '../../utils/auth';

export const dynamic = 'force-dynamic';

/**
 * Check if a port is open on a given IP
 */
function checkPort(ip: string, port: number, timeout = 300): Promise<string | null> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let found = false;

    socket.setTimeout(timeout);

    socket.on('connect', () => {
      found = true;
      socket.destroy();
      resolve(ip);
    });

    socket.on('timeout', () => {
      socket.destroy();
      resolve(null);
    });

    socket.on('error', () => {
      socket.destroy();
      resolve(null);
    });

    socket.connect(port, ip);
  });
}

/**
 * GET /api/biometric-sync/discover
 * Scans the local network for devices responding on port 4370
 */
export async function GET(request: Request) {
  try {
    const { authenticated, user } = verifyAuth(request);
    if (!authenticated) {
      return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }
    if (!(await checkPermission(user, 'BIOMETRIC', 'view'))) {
      return NextResponse.json({ success: false, message: 'Permission denied' }, { status: 403 });
    }
    const interfaces = os.networkInterfaces();
    const scanTargets: string[] = [];

    // Find all local IPv4 addresses (excluding loopback)
    for (const name of Object.keys(interfaces)) {
      const iface = interfaces[name];
      if (!iface) continue;

      for (const config of iface) {
        if (config.family === 'IPv4' && !config.internal) {
          const parts = config.address.split('.');
          if (parts.length === 4) {
            const subnet = parts.slice(0, 3).join('.');
            // Add all IPs in the /24 subnet to the scan list
            for (let i = 1; i < 255; i++) {
              const targetIp = `${subnet}.${i}`;
              if (targetIp !== config.address) {
                scanTargets.push(targetIp);
              }
            }
          }
        }
      }
    }

    if (scanTargets.length === 0) {
      const res = NextResponse.json({
        success: false,
        message: 'No local network interfaces found',
        devices: []
      });
      res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.headers.set('Pragma', 'no-cache');
      res.headers.set('Expires', '0');
      return res;
    }

    // Scan in chunks to avoid overwhelming the system
    const foundDevices: string[] = [];
    const chunkSize = 50;
    const portToScan = 4370;

    for (let i = 0; i < scanTargets.length; i += chunkSize) {
      const chunk = scanTargets.slice(i, i + chunkSize);
      const results = await Promise.all(
        chunk.map(ip => checkPort(ip, portToScan))
      );
      
      results.forEach(res => {
        if (res) foundDevices.push(res);
      });

      // If we found something, we can stop early if we only need one, 
      // but let's find all for better UX
      if (foundDevices.length > 0 && i > 100) break; 
    }

    const res = NextResponse.json({
      success: true,
      count: foundDevices.length,
      devices: foundDevices,
      message: foundDevices.length > 0 
        ? `Found ${foundDevices.length} device(s) on the network` 
        : 'No biometric devices found in the local network'
    });
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
  } catch (error: any) {
    console.error('[Biometric Discovery] Scan failed:', error);
    const res = NextResponse.json({
      success: false,
      message: `Discovery failed: ${error.message}`,
      devices: []
    }, { status: 500 });
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.headers.set('Pragma', 'no-cache');
    res.headers.set('Expires', '0');
    return res;
  }
}
