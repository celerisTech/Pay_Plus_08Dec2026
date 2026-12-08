import { authenticatedFetch } from '@/app/utils/authHelper';

export const DEFAULT_TIMEWATCH_PATH = 'C:\\TimeWatch\\iAS\\TimeWatch.mdb';

export type BiometricSyncSource = 'device' | 'essl-mdb';
export type BiometricConnectionStatus = 'idle' | 'testing' | 'connected' | 'failed';

export interface DeviceInfo {
  ip: string;
  port: number;
  userCount?: number;
  logCount?: number;
  note?: string;
  [key: string]: unknown;
}

export interface BiometricDevice {
  id: string;
  name?: string;
  ip: string;
  port: number;
  commKey?: number;
  status: BiometricConnectionStatus;
  error: string;
  info: DeviceInfo | null;
}

export interface BiometricClientConfig {
  devices: BiometricDevice[];
  syncSource: BiometricSyncSource;
  mdbPath: string;
  mdbPassword: string;
}

export const BIOMETRIC_STATUS_MAP: Record<
  BiometricConnectionStatus,
  { bg: string; text: string; dot: string; label: string }
> = {
  connected: { bg: 'bg-green-100', text: 'text-green-700', dot: 'bg-green-500', label: 'Connected' },
  failed: { bg: 'bg-red-100', text: 'text-red-700', dot: 'bg-red-500', label: 'Offline / Failed' },
  testing: { bg: 'bg-amber-100', text: 'text-amber-700', dot: 'bg-amber-500', label: 'Testing...' },
  idle: { bg: 'bg-blue-50', text: 'text-blue-600', dot: 'bg-blue-400', label: 'Ready' },
};

export function getBiometricStatusBadge(status: BiometricConnectionStatus) {
  return BIOMETRIC_STATUS_MAP[status] || BIOMETRIC_STATUS_MAP.idle;
}

export function loadBiometricClientConfig(): BiometricClientConfig {
  let devices: BiometricDevice[] = [];
  const savedDevices = localStorage.getItem('biometric-devices');
  if (savedDevices) {
    try {
      const parsed = JSON.parse(savedDevices);
      if (Array.isArray(parsed)) {
        devices = parsed.map((d: Record<string, unknown>) => ({
          id: String(d.id || crypto.randomUUID()),
          name: typeof d.name === 'string' ? d.name : '',
          ip: String(d.ip ?? ''),
          port: Number(d.port) || 4370,
          commKey: Number(d.commKey ?? 0),
          status: 'idle',
          error: '',
          info: null,
        }));
      }
    } catch {
      devices = [
        { id: crypto.randomUUID(), ip: '192.168.1.201', port: 4370, commKey: 0, status: 'idle', error: '', info: null },
      ];
    }
  } else {
    // Migrate legacy single-device keys if present
    const savedIp = localStorage.getItem('biometric-ip');
    const savedPort = localStorage.getItem('biometric-port');
    devices = [
      {
        id: crypto.randomUUID(),
        ip: savedIp || '192.168.1.201',
        port: Number(savedPort) || 4370,
        commKey: 0,
        status: 'idle',
        error: '',
        info: null,
      },
    ];
  }

  const savedSource = localStorage.getItem('biometric-sync-source');
  const syncSource: BiometricSyncSource = savedSource === 'essl-mdb' ? 'essl-mdb' : 'device';

  const savedMdbPath = localStorage.getItem('biometric-mdb-path');
  const mdbPath = savedMdbPath && savedMdbPath.trim().length > 0 ? savedMdbPath : '';

  const savedMdbPassword = localStorage.getItem('biometric-mdb-password');
  let mdbPassword = 'SSS';
  if (savedMdbPassword !== null) {
    mdbPassword = savedMdbPassword;
  } else {
    localStorage.setItem('biometric-mdb-password', 'SSS');
  }

  return { devices, syncSource, mdbPath, mdbPassword };
}

export function persistBiometricDevices(devices: BiometricDevice[]) {
  const toSave = devices.map((d) => ({
    id: d.id,
    name: d.name ?? '',
    ip: d.ip,
    port: d.port,
    commKey: d.commKey ?? 0,
  }));
  localStorage.setItem('biometric-devices', JSON.stringify(toSave));
}

export function formatBiometricDeviceLabel(
  device: { name?: string | null; ip?: string | null; port?: number | null },
  index?: number
): string {
  const ip = (device.ip || '').trim() || '192.168.1.201';
  const port = device.port || 4370;
  const name = (device.name || '').trim();
  const prefix = typeof index === 'number' ? `#${index + 1} ` : '';
  return name ? `${prefix}${name} — ${ip}:${port}` : `${prefix}${ip}:${port}`;
}

export function formatFriendlyDeviceError(rawError?: string): string {
  if (!rawError) {
    return 'Your computer cannot reach the biometric attendance device over the network.';
  }
  const isNetworkOrTimeout =
    rawError.includes('timed out') ||
    rawError.includes('TCP connection') ||
    rawError.includes('ETIMEDOUT') ||
    rawError.includes('EHOSTUNREACH') ||
    rawError.includes('ECONNREFUSED') ||
    rawError.includes('node_zklib') ||
    rawError.includes('direct_socket') ||
    rawError.includes('zkemkeeper') ||
    rawError.includes('Cannot reach device') ||
    rawError.includes('Failed to connect to device');

  if (isNetworkOrTimeout) {
    return 'Your computer cannot reach the biometric attendance device over the network.';
  }
  return rawError;
}

export async function testBiometricDeviceLink(device: BiometricDevice): Promise<{
  status: 'connected' | 'failed';
  info: DeviceInfo | null;
  error: string;
}> {
  try {
    const res = await authenticatedFetch(
      `/api/biometric-sync?ip=${encodeURIComponent(device.ip)}&port=${device.port}&commKey=${device.commKey ?? 0}`
    );
    const data = await res.json();
    if (data.success) {
      return { status: 'connected', info: data.device || null, error: '' };
    }
    return { status: 'failed', info: null, error: formatFriendlyDeviceError(data.message || 'Connection failed') };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Network error';
    return { status: 'failed', info: null, error: formatFriendlyDeviceError(msg) };
  }
}

export async function testBiometricMdbLink(
  mdbPath: string,
  mdbPassword: string
): Promise<{ status: 'connected' | 'failed'; message: string }> {
  try {
    const res = await authenticatedFetch(
      `/api/biometric-sync?source=essl-mdb&mdbPath=${encodeURIComponent(mdbPath)}&dbPassword=${encodeURIComponent(mdbPassword)}`
    );
    const data = await res.json();
    return {
      status: data.success ? 'connected' : 'failed',
      message: data.message || '',
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Network error';
    return { status: 'failed', message: msg };
  }
}
