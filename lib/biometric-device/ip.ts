// Pure IPv4 helpers shared by the Find Device UI and its API routes.

export const MAX_SCAN_HOSTS = 1024;

export function ipToInt(ip: string): number | null {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

export function intToIp(n: number): string {
  return [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');
}

// RFC 1918 private ranges only — scanning is restricted to the user's own LAN.
export function isPrivateIp(ip: string): boolean {
  const n = ipToInt(ip);
  if (n === null) return false;
  const a = n >>> 24;
  const b = (n >>> 16) & 255;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function expandRange(start: string, end: string): { ips: string[]; error: string | null } {
  const s = ipToInt(start);
  const e = ipToInt(end);
  if (s === null || e === null) return { ips: [], error: 'Invalid IP address in range' };
  if (e < s) return { ips: [], error: 'Range end must be after range start' };
  if (!isPrivateIp(start) || !isPrivateIp(end)) return { ips: [], error: 'Only private LAN ranges (10.x, 172.16-31.x, 192.168.x) can be scanned' };
  if (e - s + 1 > MAX_SCAN_HOSTS) return { ips: [], error: `Range too large (max ${MAX_SCAN_HOSTS} addresses)` };
  const ips: string[] = [];
  for (let n = s; n <= e; n++) {
    const last = n & 255;
    if (last !== 0 && last !== 255) ips.push(intToIp(n));
  }
  return { ips, error: null };
}
