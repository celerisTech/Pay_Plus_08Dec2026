import { spawn } from 'child_process';
import fs from 'fs';
import { resolvePowerShellExe } from '@/lib/zkemkeeper-bridge';
import type { ZkemkeeperLog } from '@/lib/zkemkeeper-bridge';
import { resolveDateSyncScriptPath } from '@/lib/zkemkeeper-bridge/sdk-paths';

export interface DateRangeSyncOptions {
  ip: string;
  port?: number;
  commKey?: number;
  date: string; // YYYY-MM-DD
  startTime?: string; // HH:mm:ss (default "00:00:00")
  endTime?: string; // HH:mm:ss (default "23:59:59")
  timeoutMs?: number;
  compareWithPullAll?: boolean;
}

export interface DateRangeSyncResult {
  success: boolean;
  message: string;
  methodUsed: 'ReadTimeGLogData' | 'fallback_incremental_filter' | 'none';
  date: string;
  startTime: string;
  endTime: string;
  connectTimeMs?: number;
  fetchTimeMs?: number;
  totalDurationMs: number;
  recordsFetched: number;
  logs: ZkemkeeperLog[];
  first5Records?: any[];
  comparisonPullAll?: {
    totalRecordsOnDevice: number;
    recordsForDate: number;
    timeToPullAllMs: number;
    timeToFilterMs: number;
    totalTimeMs: number;
  };
}

/**
 * 1. PRIMARY DATE-RANGE FUNCTION (zkemkeeper.dll ReadTimeGLogData)
 * Directly requests only records between 00:00:00 and 23:59:59 of that date
 * from the biometric terminal without pulling all device logs.
 */
export async function getAttendanceForDateViaSDK(
  options: DateRangeSyncOptions
): Promise<DateRangeSyncResult> {
  const {
    ip,
    port = 4370,
    commKey = 0,
    date,
    startTime = '00:00:00',
    endTime = '23:59:59',
    timeoutMs = 30000,
    compareWithPullAll = false,
  } = options;

  const scriptPath = resolveDateSyncScriptPath('fetch-attendance-date.ps1');
  if (!fs.existsSync(scriptPath)) {
    throw new Error(`Date sync helper script not found at ${scriptPath}`);
  }

  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy', 'Bypass',
    '-File', scriptPath,
    '-Ip', ip,
    '-Port', String(port),
    '-CommKey', String(commKey),
    '-Date', date,
    '-StartTime', startTime,
    '-EndTime', endTime,
    '-TimeoutSec', String(Math.ceil(timeoutMs / 1000)),
    ...(compareWithPullAll ? ['-CompareWithPullAll'] : []),
  ];

  const startTimeMark = Date.now();

  return new Promise((resolve) => {
    const child = spawn(resolvePowerShellExe(), args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch { }
      resolve({
        success: false,
        message: `SDK Date sync timed out after ${timeoutMs}ms for ${ip}:${port}`,
        methodUsed: 'ReadTimeGLogData',
        date,
        startTime,
        endTime,
        totalDurationMs: Date.now() - startTimeMark,
        recordsFetched: 0,
        logs: [],
      });
    }, timeoutMs);

    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        success: false,
        message: `Failed to spawn 32-bit PowerShell for SDK bridge: ${err.message}`,
        methodUsed: 'ReadTimeGLogData',
        date,
        startTime,
        endTime,
        totalDurationMs: Date.now() - startTimeMark,
        recordsFetched: 0,
        logs: [],
      });
    });

    child.on('close', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      const lines = stdout.split('\n').map((l) => l.trim()).filter(Boolean);
      const jsonLine = lines[lines.length - 1] || '';

      try {
        const parsed = JSON.parse(jsonLine);
        const rawLogs = Array.isArray(parsed.first5Records) ? parsed.first5Records : [];
        resolve({
          success: Boolean(parsed.success),
          message: parsed.message || (parsed.success ? 'OK' : 'Unknown error'),
          methodUsed: 'ReadTimeGLogData',
          date,
          startTime: parsed.startTime || startTime,
          endTime: parsed.endTime || endTime,
          connectTimeMs: parsed.connectTimeMs,
          fetchTimeMs: parsed.fetchTimeMs,
          totalDurationMs: parsed.totalDurationMs || (Date.now() - startTimeMark),
          recordsFetched: parsed.recordsFetched || 0,
          logs: parsed.logs || [],
          first5Records: rawLogs,
          comparisonPullAll: parsed.comparisonPullAll,
        });
      } catch {
        resolve({
          success: false,
          message: `SDK bridge output unparsable: ${stdout.slice(0, 400)} ${stderr.slice(0, 400)}`,
          methodUsed: 'ReadTimeGLogData',
          date,
          startTime,
          endTime,
          totalDurationMs: Date.now() - startTimeMark,
          recordsFetched: 0,
          logs: [],
        });
      }
    });
  });
}

/**
 * 2. FALLBACK INCREMENTAL SYNC (For socket libraries like node-zklib without native date range)
 * Instead of dumping all historical logs every time, only records newer than `lastSyncWatermark`
 * are saved to DB, drastically cutting repeated network overhead.
 */
export interface IncrementalSyncConfig {
  deviceIp: string;
  lastSyncTimestamp?: string; // "YYYY-MM-DD HH:mm:ss"
  targetDate?: string; // "YYYY-MM-DD"
}

export function filterLogsIncrementally(
  allDeviceLogs: ZkemkeeperLog[],
  config: IncrementalSyncConfig
): {
  newLogsSinceWatermark: ZkemkeeperLog[];
  logsForTargetDate: ZkemkeeperLog[];
  newWatermark: string;
} {
  const { lastSyncTimestamp, targetDate } = config;
  let latestTime = lastSyncTimestamp || '1970-01-01 00:00:00';

  const newLogsSinceWatermark: ZkemkeeperLog[] = [];
  const logsForTargetDate: ZkemkeeperLog[] = [];

  for (const log of allDeviceLogs) {
    const time = log.recordTime;
    if (!time) continue;

    if (time > latestTime) {
      latestTime = time;
    }

    if (!lastSyncTimestamp || time > lastSyncTimestamp) {
      newLogsSinceWatermark.push(log);
    }

    if (targetDate && time.startsWith(targetDate)) {
      logsForTargetDate.push(log);
    }
  }

  return {
    newLogsSinceWatermark,
    logsForTargetDate,
    newWatermark: latestTime,
  };
}

