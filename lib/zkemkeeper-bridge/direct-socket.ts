import ZKLib from 'node-zklib';
import {
  connectAndAuthenticateZKDevice,
  describeZKError,
  destroyZKSocket,
  isZKAbortError,
  sendZKCommand,
} from '../zk-comm-auth';

export interface DirectSocketResult {
  success: boolean;
  message: string;
  users: { enrollNumber: string; name: string }[];
  logs: {
    enrollNumber: string;
    recordTime: string;
    inOutMode?: number;
    verifyMode?: number;
    punchDirection?: 'IN' | 'OUT' | 'BREAK_OUT' | 'BREAK_IN' | 'OT_IN' | 'OT_OUT' | 'UNKNOWN';
  }[];
  userCount?: number;
  logCount?: number;
  transport?: 'tcp' | 'udp';
}

export interface DirectSocketOptions {
  probeOnly?: boolean;
  signal?: AbortSignal;
  connectTimeoutMs?: number;
}

/**
 * Direct pure-socket fallback for ZKTeco/eSSL biometric devices.
 * Uses node-zklib + custom packet framing / commKey ticket authentication.
 * Does NOT require zkemkeeper.dll or eTimeTrackLite installed.
 */
export async function fetchViaDirectSocket(
  ip: string,
  port: number,
  commKey = 0,
  timeoutMs = 15000,
  clearDeviceLogs = false,
  options?: DirectSocketOptions
): Promise<DirectSocketResult> {
  const signal = options?.signal;
  if (signal?.aborted) {
    const abortErr = new Error('Biometric operation was cancelled.');
    abortErr.name = 'SyncCancelledError';
    throw abortErr;
  }

  const inport = 40000 + Math.floor(Math.random() * 20000);
  const zk = new ZKLib(ip, port, timeoutMs, inport);
  const onAbort = () => {
    destroyZKSocket(zk);
  };
  if (signal) {
    signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    // 1. Connect and authenticate with the device
    const diag = await connectAndAuthenticateZKDevice(zk, commKey, {
      connectTimeoutMs: options?.connectTimeoutMs ?? 3000,
      signal,
    });
    const transport: 'tcp' | 'udp' = zk.connectionType === 'udp' ? 'udp' : 'tcp';

    if (diag.authOk === false) {
      return {
        success: false,
        message: 'AUTH_FAILED: invalid Comm Key',
        users: [],
        logs: [],
        transport,
      };
    }

    if (signal?.aborted) {
      const abortErr = new Error('Biometric operation was cancelled.');
      abortErr.name = 'SyncCancelledError';
      throw abortErr;
    }

    // Probe-only mode for fast Test Link without downloading all users/logs
    if (options?.probeOnly) {
      const infoBuf = await sendZKCommand(zk, 50, '', { signal });
      if (!infoBuf || infoBuf.length < 44) {
        throw new Error('Device did not return status counts from getInfo()');
      }
      return {
        success: true,
        message: 'OK',
        users: [],
        logs: [],
        userCount: infoBuf.readUIntLE(24, 4),
        logCount: infoBuf.readUIntLE(40, 4),
        transport,
      };
    }

    // 2. Fetch users (best-effort warning only if attendance logs succeed, unless aborted)
    let users: { enrollNumber: string; name: string }[] = [];
    try {
      const usersRes = (await zk.getUsers()) as { data?: any[]; err?: unknown };
      if (usersRes?.err) {
        console.warn('[Direct Socket] Warning reading users:', usersRes.err);
      } else if (Array.isArray(usersRes?.data)) {
        users = usersRes.data.map((u: any) => ({
          enrollNumber: String(u.userId || u.uid || ''),
          name: u.name || '',
        }));
      }
    } catch (e) {
      if (signal?.aborted || isZKAbortError(e)) throw e;
      console.warn('[Direct Socket] Warning reading users:', e);
    }

    if (signal?.aborted) {
      const abortErr = new Error('Biometric operation was cancelled.');
      abortErr.name = 'SyncCancelledError';
      throw abortErr;
    }

    // 3. Fetch attendance logs — do NOT swallow errors; empty [] with no err is valid
    const logsRes = (await zk.getAttendances()) as { data?: any[]; err?: unknown };
    if (logsRes?.err) {
      throw logsRes.err;
    }
    const logs = Array.isArray(logsRes?.data)
      ? logsRes.data.map((l: any) => {
          let timeStr = '';
          if (l.recordTime instanceof Date) {
            const d = l.recordTime;
            const y = d.getFullYear();
            const m = String(d.getMonth() + 1).padStart(2, '0');
            const day = String(d.getDate()).padStart(2, '0');
            const h = String(d.getHours()).padStart(2, '0');
            const min = String(d.getMinutes()).padStart(2, '0');
            const s = String(d.getSeconds()).padStart(2, '0');
            timeStr = `${y}-${m}-${day} ${h}:${min}:${s}`;
          } else {
            timeStr = String(l.recordTime || '').replace('T', ' ').slice(0, 19);
          }
          const rawState = l.inOutMode !== undefined ? Number(l.inOutMode) : (l.punch !== undefined ? Number(l.punch) : undefined);
          const rawVerify = l.verifyMode !== undefined ? Number(l.verifyMode) : (l.verify !== undefined ? Number(l.verify) : undefined);
          const direction: 'IN' | 'OUT' | 'BREAK_OUT' | 'BREAK_IN' | 'OT_IN' | 'OT_OUT' =
            rawState === 1 ? 'OUT' :
            rawState === 2 ? 'BREAK_OUT' :
            rawState === 3 ? 'BREAK_IN' :
            rawState === 4 ? 'OT_IN' :
            rawState === 5 ? 'OT_OUT' : 'IN';
          return {
            enrollNumber: String(l.deviceUserId || l.userId || l.uid || ''),
            recordTime: timeStr,
            inOutMode: rawState,
            verifyMode: rawVerify,
            punchDirection: direction,
          };
        })
      : [];

    // 4. Optionally clear logs if requested
    if (clearDeviceLogs) {
      try {
        await zk.clearAttendanceLog();
      } catch (e) {
        if (signal?.aborted || isZKAbortError(e)) throw e;
        console.warn('[Direct Socket] Warning clearing logs:', e);
      }
    }

    return {
      success: true,
      message: 'OK',
      users,
      logs,
      userCount: users.length,
      logCount: logs.length,
      transport,
    };
  } catch (err: any) {
    if (signal?.aborted || isZKAbortError(err)) {
      throw err;
    }
    const errMsg = describeZKError(err);
    return {
      success: false,
      message: errMsg,
      users: [],
      logs: [],
    };
  } finally {
    if (signal) {
      signal.removeEventListener('abort', onAbort);
    }
    try {
      await zk.disconnect();
    } catch (_) {
      destroyZKSocket(zk);
    }
  }
}
