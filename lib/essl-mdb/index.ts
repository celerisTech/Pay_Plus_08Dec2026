import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';

export interface EsslMdbLog {
  userId: string;    // enrollment / paycode number
  logDate: string;   // "YYYY-MM-DD HH:mm:ss"
  deviceId: number;
  inOut?: string;    // "I" (IN), "O" (OUT), or ""
}

export interface EsslMdbUser {
  userId: string;
  name: string;
}

export interface EsslTimeRegisterRecord {
  userId: string;
  date: string; // "YYYY-MM-DD"
  shift?: string;
  checkIn?: string | null; // "YYYY-MM-DD HH:mm:ss"
  checkOut?: string | null; // "YYYY-MM-DD HH:mm:ss"
  hoursWorked: number;
  otHours: number;
  status: string; // "P", "A", "MIS", "WO", etc.
  presentValue: number;
  absentValue?: number;
  woValue?: number;
  isNightShift: boolean;
}

export interface EsslShiftRecord {
  shift: string;
  startTime: string;
  endTime: string;
  isNightShift: boolean;
}

export interface EsslMdbResult {
  success: boolean;
  message: string;
  logs: EsslMdbLog[];
  timeRegister?: EsslTimeRegisterRecord[];
  shifts?: EsslShiftRecord[];
  users: EsslMdbUser[];
  tablesRead: string[];
  dbType?: 'timewatch' | 'essl' | 'unknown' | string;
  totalStoredLogs?: number;
  latestPunch?: string;
}

// Default path for TimeWatch attendance database
export const DEFAULT_TIMEWATCH_PATH = 'C:\\TimeWatch\\iAS\\TimeWatch.mdb';

// Jet OLEDB 4.0 — the only Access provider registered on these machines — is
// 32-bit only, so the reader has to run under 32-bit PowerShell even though
// Pay+ itself is 64-bit.
const POWERSHELL_32BIT = 'C:\\Windows\\SysWOW64\\WindowsPowerShell\\v1.0\\powershell.exe';

function resolvePowerShellExe(): string {
  return fs.existsSync(POWERSHELL_32BIT) ? POWERSHELL_32BIT : 'powershell.exe';
}

function resolveScriptPath(): string {
  const resourcesPath = (process as any).resourcesPath as string | undefined;
  if (resourcesPath) {
    const unpacked = path.join(resourcesPath, 'app.asar.unpacked', 'lib', 'essl-mdb', 'read-logs.ps1');
    if (fs.existsSync(unpacked)) return unpacked;
    const packed = path.join(resourcesPath, 'app', 'lib', 'essl-mdb', 'read-logs.ps1');
    if (fs.existsSync(packed)) return packed;
  }
  return path.join(process.cwd(), 'lib', 'essl-mdb', 'read-logs.ps1');
}

/**
 * Reads punch records out of an MS Access database (.mdb) for a date range.
 * Supports:
 *   - TimeWatch / Celeris (iAS) — MachineRawPunch table (password: SSS)
 *   - eSSL eTimeTrackLite — monthly DeviceLogs_<m>_<yyyy> tables
 */
export function readEsslMdbLogs(
  mdbPath: string,
  fromDate: string,
  toDate: string,
  deviceIds = '',
  dbPassword = '',
  timeoutMs = 120000
): Promise<EsslMdbResult> {
  return new Promise((resolve, reject) => {
    const trimmedMdbPath = (mdbPath || '').trim();
    if (!trimmedMdbPath) {
      resolve({
        success: false,
        message: 'Database file path (.mdb) is required.',
        logs: [],
        users: [],
        tablesRead: [],
      });
      return;
    }

    const scriptPath = resolveScriptPath();
    if (!fs.existsSync(scriptPath)) {
      reject(new Error(`Database reader script not found at ${scriptPath}`));
      return;
    }

    const args = [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath,
      '-MdbPath', trimmedMdbPath,
      '-FromDate', fromDate,
      '-ToDate', toDate,
      ...(deviceIds ? ['-DeviceIds', deviceIds] : []),
      ...(dbPassword ? ['-DbPassword', dbPassword] : []),
    ];

    const child = spawn(resolvePowerShellExe(), args, { windowsHide: true });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`Database reader timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      // The script writes one compact JSON line; anything before it is noise.
      const lines = stdout.split('\n').map((l) => l.trim()).filter(Boolean);
      const jsonLine = lines[lines.length - 1] || '';

      try {
        const parsed = JSON.parse(jsonLine);
        resolve({
          success: !!parsed.success,
          message: parsed.message || '',
          logs: Array.isArray(parsed.logs) ? parsed.logs : [],
          timeRegister: Array.isArray(parsed.timeRegister) ? parsed.timeRegister : [],
          shifts: Array.isArray(parsed.shifts) ? parsed.shifts : [],
          users: Array.isArray(parsed.users) ? parsed.users : [],
          tablesRead: Array.isArray(parsed.tablesRead) ? parsed.tablesRead : [],
          dbType: parsed.dbType,
          totalStoredLogs: parsed.totalStoredLogs,
          latestPunch: parsed.latestPunch,
        });
      } catch {
        reject(new Error(`Database reader produced unparsable output. stdout="${stdout.slice(0, 800)}" stderr="${stderr.slice(0, 800)}"`));
      }
    });
  });
}
