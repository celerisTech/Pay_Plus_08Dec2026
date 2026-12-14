import 'server-only';
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import pool, { type DBConnection } from '@/lib/db';
import {
  resolveSdkDirectory,
  ZKEMKEEPER_CLSID,
  ZKEMKEEPER_MANIFEST_FILE,
  ZKEMKEEPER_REQUIRED_DLLS,
} from '@/lib/zkemkeeper-bridge/sdk-paths';

const execFileAsync = promisify(execFile);

export type BiometricMethod = 'node_zklib' | 'zkemkeeper_sdk' | 'direct_socket';
export type BiometricTransport = 'tcp' | 'udp' | 'sdk';
export type BiometricCacheStatus = 'SUCCESS' | 'FAILED' | 'TIMEOUT' | 'AUTH_FAILED';

export const BASELINE_METHOD_ORDER: readonly BiometricMethod[] = [
  'node_zklib',
  'direct_socket',
  'zkemkeeper_sdk',
];

export interface BiometricMethodCacheEntry {
  preferredMethod: BiometricMethod | null;
  preferredTransport: BiometricTransport | null;
  commKeyHash: string | null;
  lastStatus: BiometricCacheStatus | null;
  consecutiveFailures: number;
}

export interface DeviceMethodOrderResult {
  order: BiometricMethod[];
  preferredMethod: BiometricMethod | null;
  commKeyChanged: boolean;
}

export interface ZkemkeeperSdkReadiness {
  available: boolean;
  preferredInitMethod: 'regfree-com' | 'registered-com' | 'none';
  sdkDir: string;
  regFreeAvailable: boolean;
  regFreeError: string | null;
  registeredAvailable: boolean;
  registeredError: string | null;
  checkedAt: number;
}

declare global {
  var __biometricMethodCache: Map<string, BiometricMethodCacheEntry> | undefined;
  var __biometricCacheTableReady: boolean | undefined;
  var __zkemkeeperRegisteredComCache: { available: boolean; error: string | null; checkedAt: number } | undefined;
}

const VALID_METHODS = new Set<BiometricMethod>(BASELINE_METHOD_ORDER);
const VALID_TRANSPORTS = new Set<BiometricTransport>(['tcp', 'udp', 'sdk']);
const VALID_STATUSES = new Set<BiometricCacheStatus>(['SUCCESS', 'FAILED', 'TIMEOUT', 'AUTH_FAILED']);

const SDK_FALSE_TTL_MS = 60_000;
const SDK_TRUE_TTL_MS = 300_000;

function getMemoryCache(): Map<string, BiometricMethodCacheEntry> {
  return (globalThis.__biometricMethodCache ??= new Map<string, BiometricMethodCacheEntry>());
}

function makeCacheKey(companyId: number, ip: string, port: number): string {
  return `${Number(companyId) || 0}:${ip.trim()}:${Number(port) || 4370}`;
}

export function hashCommKey(commKey: number): string {
  return createHash('sha256')
    .update(String(Number(commKey) || 0))
    .digest('hex');
}

export function classifyCacheStatus(errorMessage?: string | null): BiometricCacheStatus {
  const msg = String(errorMessage || '').toUpperCase();
  if (msg.includes('AUTH_FAILED') || msg.includes('UNAUTH') || msg.includes('COMM KEY')) {
    return 'AUTH_FAILED';
  }
  if (msg.includes('TIMEOUT') || msg.includes('ETIMEDOUT') || msg.includes('TIMED OUT')) {
    return 'TIMEOUT';
  }
  return 'FAILED';
}

export async function ensureBiometricCacheTable(conn?: DBConnection): Promise<void> {
  if (globalThis.__biometricCacheTableReady) return;
  const ddl = `
    CREATE TABLE IF NOT EXISTS pr_biometric_device_cache (
      pr_cache_id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      pr_company_id INT NOT NULL DEFAULT 0,
      pr_ip VARCHAR(45) NOT NULL,
      pr_port INT NOT NULL DEFAULT 4370,
      pr_comm_key_hash VARCHAR(64) DEFAULT NULL,
      pr_preferred_method ENUM('node_zklib', 'zkemkeeper_sdk', 'direct_socket') DEFAULT NULL,
      pr_preferred_transport ENUM('tcp', 'udp', 'sdk') DEFAULT NULL,
      pr_last_status ENUM('SUCCESS', 'FAILED', 'TIMEOUT', 'AUTH_FAILED') DEFAULT NULL,
      pr_last_error TEXT DEFAULT NULL,
      pr_last_duration_ms INT DEFAULT NULL,
      pr_consecutive_failures INT NOT NULL DEFAULT 0,
      pr_last_success_at DATETIME DEFAULT NULL,
      pr_last_attempt_at DATETIME DEFAULT NULL,
      pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_bio_dev_cache (pr_company_id, pr_ip, pr_port),
      KEY idx_bio_cache_ip_port (pr_ip, pr_port)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `;
  if (conn) {
    await conn.query(ddl);
  } else {
    await pool.query(ddl);
  }
  globalThis.__biometricCacheTableReady = true;
}

function buildOrderedMethods(preferred: BiometricMethod | null): BiometricMethod[] {
  if (!preferred || !VALID_METHODS.has(preferred)) {
    return [...BASELINE_METHOD_ORDER];
  }
  return [preferred, ...BASELINE_METHOD_ORDER.filter((m) => m !== preferred)];
}

function checkRegFreeSdkFiles(): { ready: boolean; sdkDir: string; error: string | null } {
  const sdkDir = resolveSdkDirectory();
  if (!fs.existsSync(sdkDir)) {
    return {
      ready: false,
      sdkDir,
      error: `SDK directory not found at '${sdkDir}'`,
    };
  }

  const manifestPath = path.join(sdkDir, ZKEMKEEPER_MANIFEST_FILE);
  if (!fs.existsSync(manifestPath)) {
    return {
      ready: false,
      sdkDir,
      error: `SxS manifest '${ZKEMKEEPER_MANIFEST_FILE}' not found in '${sdkDir}'`,
    };
  }

  const missingDlls = ZKEMKEEPER_REQUIRED_DLLS.filter((dll) => !fs.existsSync(path.join(sdkDir, dll)));
  if (missingDlls.length > 0) {
    return {
      ready: false,
      sdkDir,
      error: `Missing required SDK file(s) in '${sdkDir}': ${missingDlls.join(', ')}`,
    };
  }

  return { ready: true, sdkDir, error: null };
}

async function checkRegisteredComFallback(now: number): Promise<{ available: boolean; error: string | null }> {
  const cached = globalThis.__zkemkeeperRegisteredComCache;
  if (cached) {
    const ttl = cached.available ? SDK_TRUE_TTL_MS : SDK_FALSE_TTL_MS;
    if (now - cached.checkedAt < ttl) {
      return { available: cached.available, error: cached.error };
    }
  }

  const queries: string[][] = [
    ['query', `HKCR\\CLSID\\${ZKEMKEEPER_CLSID}\\InprocServer32`, '/reg:32'],
    ['query', `HKCR\\WOW6432Node\\CLSID\\${ZKEMKEEPER_CLSID}\\InprocServer32`],
  ];

  let found = false;
  let hadSystemError = false;

  for (const args of queries) {
    try {
      const { stdout } = await execFileAsync('reg', args, { windowsHide: true, timeout: 2000 });
      const match = stdout.match(/\(Default\)\s+REG_\w+\s+(.+)/i);
      const regPath = match?.[1]?.trim().replace(/^"|"$/g, '');
      if (!regPath || fs.existsSync(regPath)) {
        found = true;
        break;
      }
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
        hadSystemError = true;
        break;
      }
    }
  }

  if (hadSystemError) {
    return { available: true, error: null };
  }

  const error = found
    ? null
    : `COM CLSID ${ZKEMKEEPER_CLSID} (zkemkeeper.ZKEM.1) is not registered in Windows Registry`;
  globalThis.__zkemkeeperRegisteredComCache = { available: found, error, checkedAt: now };
  return { available: found, error };
}

/**
 * Evaluates zkemkeeper SDK readiness:
 * 1. Primary: Registration-Free COM (SxS manifest + SDK DLLs in app-relative sdk/).
 * 2. Fallback: Registered Windows COM object in Registry (cached 60s/300s).
 */
export async function getZkemkeeperSdkReadiness(): Promise<ZkemkeeperSdkReadiness> {
  const now = Date.now();
  if (process.platform !== 'win32') {
    return {
      available: false,
      preferredInitMethod: 'none',
      sdkDir: '',
      regFreeAvailable: false,
      regFreeError: 'Registration-Free COM is only supported on Windows',
      registeredAvailable: false,
      registeredError: 'Windows COM is only supported on Windows',
      checkedAt: now,
    };
  }

  const regFree = checkRegFreeSdkFiles();
  if (regFree.ready) {
    return {
      available: true,
      preferredInitMethod: 'regfree-com',
      sdkDir: regFree.sdkDir,
      regFreeAvailable: true,
      regFreeError: null,
      registeredAvailable: false,
      registeredError: null,
      checkedAt: now,
    };
  }

  const registered = await checkRegisteredComFallback(now);
  return {
    available: registered.available,
    preferredInitMethod: registered.available ? 'registered-com' : 'none',
    sdkDir: regFree.sdkDir,
    regFreeAvailable: false,
    regFreeError: regFree.error,
    registeredAvailable: registered.available,
    registeredError: registered.error,
    checkedAt: now,
  };
}

export function formatSdkUnavailableMessage(readiness: ZkemkeeperSdkReadiness): string {
  const parts: string[] = [];
  if (readiness.regFreeError) {
    parts.push(`[Registration-Free COM]: ${readiness.regFreeError}`);
  }
  if (readiness.registeredError) {
    parts.push(`[Registered COM Fallback]: ${readiness.registeredError}`);
  }
  return parts.length > 0
    ? `zkemkeeper SDK initialization unavailable. ${parts.join(' | ')}`
    : 'zkemkeeper SDK initialization unavailable.';
}

/**
 * Checks whether zkemkeeper SDK can be initialized via Registration-Free COM
 * (primary) or Registered COM (fallback).
 */
export async function isZkemkeeperSdkAvailable(): Promise<boolean> {
  const readiness = await getZkemkeeperSdkReadiness();
  return readiness.available;
}

/**
 * Resolves the ordered list of connection methods for (companyId, ip, port).
 * Uses in-process memory cache first and falls back to MySQL persistence.
 * When companyId === 0 (e.g. Test Link), performs a read-only hint lookup by ip:port.
 */
export async function getDeviceMethodOrder(
  companyId: number,
  ip: string,
  port: number,
  commKey: number
): Promise<DeviceMethodOrderResult> {
  const normCompany = Number(companyId) || 0;
  const normIp = ip.trim();
  const normPort = Number(port) || 4370;
  const key = makeCacheKey(normCompany, normIp, normPort);
  const currentHash = hashCommKey(commKey);
  const mem = getMemoryCache();

  let entry = mem.get(key);

  if (!entry && normCompany === 0) {
    const suffix = `:${normIp}:${normPort}`;
    for (const [k, v] of mem.entries()) {
      if (k.endsWith(suffix) && v.preferredMethod) {
        entry = v;
        break;
      }
    }
  }

  if (!entry) {
    try {
      await ensureBiometricCacheTable();
      interface CacheRow {
        pr_preferred_method: BiometricMethod | null;
        pr_preferred_transport: BiometricTransport | null;
        pr_comm_key_hash: string | null;
        pr_last_status: BiometricCacheStatus | null;
        pr_consecutive_failures: number;
      }
      const [rows] = normCompany > 0
        ? await pool.query<CacheRow[]>(
            `SELECT pr_preferred_method, pr_preferred_transport, pr_comm_key_hash, pr_last_status, pr_consecutive_failures
             FROM pr_biometric_device_cache
             WHERE pr_company_id = ? AND pr_ip = ? AND pr_port = ?
             LIMIT 1`,
            [normCompany, normIp, normPort]
          )
        : await pool.query<CacheRow[]>(
            `SELECT pr_preferred_method, pr_preferred_transport, pr_comm_key_hash, pr_last_status, pr_consecutive_failures
             FROM pr_biometric_device_cache
             WHERE pr_ip = ? AND pr_port = ? AND pr_preferred_method IS NOT NULL
             ORDER BY (pr_company_id = 0) DESC, pr_last_success_at DESC
             LIMIT 1`,
            [normIp, normPort]
          );

      const row = Array.isArray(rows) ? rows[0] : null;
      if (row) {
        const preferredMethod = row.pr_preferred_method && VALID_METHODS.has(row.pr_preferred_method)
          ? row.pr_preferred_method
          : null;
        const preferredTransport = row.pr_preferred_transport && VALID_TRANSPORTS.has(row.pr_preferred_transport)
          ? row.pr_preferred_transport
          : null;
        const lastStatus = row.pr_last_status && VALID_STATUSES.has(row.pr_last_status)
          ? row.pr_last_status
          : null;
        entry = {
          preferredMethod,
          preferredTransport,
          commKeyHash: row.pr_comm_key_hash || null,
          lastStatus,
          consecutiveFailures: Number(row.pr_consecutive_failures) || 0,
        };
        if (normCompany > 0) {
          mem.set(key, entry);
        }
      }
    } catch (err: unknown) {
      console.warn('[Biometric Cache] Read failed, using baseline order:', err instanceof Error ? err.message : err);
    }
  }

  // ALWAYS prioritize direct high-speed TCP socket ('node_zklib') first for sub-second sync.
  // Never default to slow PowerShell COM ('zkemkeeper_sdk') when native TCP is available.
  const preferredMethod: BiometricMethod =
    entry?.preferredMethod && entry.preferredMethod !== 'zkemkeeper_sdk'
      ? entry.preferredMethod
      : 'node_zklib';
  const commKeyChanged = Boolean(entry?.commKeyHash && entry.commKeyHash !== currentHash);

  return {
    order: buildOrderedMethods(preferredMethod),
    preferredMethod,
    commKeyChanged,
  };
}

/**
 * Records a successful full attendance retrieval for (companyId, ip, port).
 * Must ONLY be called after full sync data retrieval succeeds (never on probeOnly).
 */
export async function recordDeviceMethodSuccess(
  companyId: number,
  ip: string,
  port: number,
  commKey: number,
  method: BiometricMethod,
  transport: BiometricTransport,
  durationMs: number
): Promise<void> {
  const normCompany = Number(companyId) || 0;
  const normIp = ip.trim();
  const normPort = Number(port) || 4370;
  const commKeyHash = hashCommKey(commKey);
  const key = makeCacheKey(normCompany, normIp, normPort);

  getMemoryCache().set(key, {
    preferredMethod: method,
    preferredTransport: transport,
    commKeyHash,
    lastStatus: 'SUCCESS',
    consecutiveFailures: 0,
  });

  try {
    await ensureBiometricCacheTable();
    await pool.query(
      `INSERT INTO pr_biometric_device_cache (
        pr_company_id, pr_ip, pr_port, pr_comm_key_hash,
        pr_preferred_method, pr_preferred_transport,
        pr_last_status, pr_last_error, pr_last_duration_ms,
        pr_consecutive_failures, pr_last_success_at, pr_last_attempt_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'SUCCESS', NULL, ?, 0, NOW(), NOW())
      ON DUPLICATE KEY UPDATE
        pr_comm_key_hash = VALUES(pr_comm_key_hash),
        pr_preferred_method = VALUES(pr_preferred_method),
        pr_preferred_transport = VALUES(pr_preferred_transport),
        pr_last_status = 'SUCCESS',
        pr_last_error = NULL,
        pr_last_duration_ms = VALUES(pr_last_duration_ms),
        pr_consecutive_failures = 0,
        pr_last_success_at = NOW(),
        pr_last_attempt_at = NOW()`,
      [normCompany, normIp, normPort, commKeyHash, method, transport, Math.max(0, Math.round(durationMs))]
    );
  } catch (err: unknown) {
    console.warn('[Biometric Cache] Failed to persist success:', err instanceof Error ? err.message : err);
  }
}

/**
 * Records a full-sync failure when all methods fail (e.g. device offline).
 * Preserves any existing pr_preferred_method and pr_preferred_transport.
 */
export async function recordDeviceMethodFailure(
  companyId: number,
  ip: string,
  port: number,
  commKey: number,
  errorMessage: string,
  durationMs: number
): Promise<void> {
  const normCompany = Number(companyId) || 0;
  const normIp = ip.trim();
  const normPort = Number(port) || 4370;
  const commKeyHash = hashCommKey(commKey);
  const key = makeCacheKey(normCompany, normIp, normPort);
  const status = classifyCacheStatus(errorMessage);
  const truncatedError = String(errorMessage || 'Connection failed').slice(0, 2000);

  const mem = getMemoryCache();
  const existing = mem.get(key);
  mem.set(key, {
    preferredMethod: existing?.preferredMethod ?? null,
    preferredTransport: existing?.preferredTransport ?? null,
    commKeyHash,
    lastStatus: status,
    consecutiveFailures: (existing?.consecutiveFailures ?? 0) + 1,
  });

  try {
    await ensureBiometricCacheTable();
    await pool.query(
      `INSERT INTO pr_biometric_device_cache (
        pr_company_id, pr_ip, pr_port, pr_comm_key_hash,
        pr_preferred_method, pr_preferred_transport,
        pr_last_status, pr_last_error, pr_last_duration_ms,
        pr_consecutive_failures, pr_last_attempt_at
      ) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?, 1, NOW())
      ON DUPLICATE KEY UPDATE
        pr_comm_key_hash = VALUES(pr_comm_key_hash),
        pr_last_status = VALUES(pr_last_status),
        pr_last_error = VALUES(pr_last_error),
        pr_last_duration_ms = VALUES(pr_last_duration_ms),
        pr_consecutive_failures = pr_consecutive_failures + 1,
        pr_last_attempt_at = NOW()`,
      [normCompany, normIp, normPort, commKeyHash, status, truncatedError, Math.max(0, Math.round(durationMs))]
    );
  } catch (err: unknown) {
    console.warn('[Biometric Cache] Failed to persist failure:', err instanceof Error ? err.message : err);
  }
}
