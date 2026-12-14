import { spawn, execFileSync } from 'child_process';
import path from 'path';
import fs from 'fs';
import {
  createZKLibSocketWithTimeout,
  describeZKError,
  destroyZKSocket,
  isZKAbortError,
} from '../zk-comm-auth';
import { fetchViaDirectSocket } from './direct-socket';
import {
  formatSdkUnavailableMessage,
  getZkemkeeperSdkReadiness,
  type BiometricMethod,
  type BiometricTransport,
} from '../biometric-device/method-cache';
import { resolveBridgeFilePath } from './sdk-paths';

export interface ZkemkeeperUser {
  enrollNumber: string;
  name: string;
}

export interface ZkemkeeperLog {
  enrollNumber: string;
  recordTime: string; // "YYYY-MM-DD HH:mm:ss"
  inOutMode?: number;
  verifyMode?: number;
  punchDirection?: 'IN' | 'OUT' | 'BREAK_OUT' | 'BREAK_IN' | 'OT_IN' | 'OT_OUT' | 'UNKNOWN';
  workCode?: number;
  raw?: any;
}

// Monkey-patch node-zklib record decoder to extract original inOutMode (byte 31) & verifyMode (byte 26)
try {
  const zklibUtils = require('node-zklib/utils');
  if (zklibUtils && zklibUtils.decodeRecordData40 && !zklibUtils._isPatchedForPayPlus) {
    const origDecode40 = zklibUtils.decodeRecordData40;
    zklibUtils.decodeRecordData40 = (recordData: Buffer) => {
      const record = origDecode40(recordData);
      if (recordData && recordData.length >= 40) {
        record.verifyMode = recordData[26];
        record.inOutMode = recordData[31];
        record.punch = recordData[31];
      }
      return record;
    };
    zklibUtils._isPatchedForPayPlus = true;
  }
} catch {
  // ignore
}

// Guard against node-zklib@1.3.0 crash in readWithBuffer() where catch(err){ reject(err) }
// omits `return` and immediately calls reply.subarray(0, 16) on null, causing an
// unhandled rejection that crashes Node when requestData() times out or errors.
function patchZklibReadWithBufferCrash(proto: any, buildErrorReply: () => Buffer): void {
  if (!proto || proto._payPlusCrashGuard || typeof proto.requestData !== 'function' || typeof proto.readWithBuffer !== 'function') {
    return;
  }
  const origRequestData = proto.requestData;
  const origReadWithBuffer = proto.readWithBuffer;

  proto.requestData = function (...args: unknown[]) {
    return origRequestData.apply(this, args).catch((err: unknown) => {
      if (this._payPlusGuardingRead) {
        this._payPlusLastReqErr = err;
        return buildErrorReply();
      }
      throw err;
    });
  };

  proto.readWithBuffer = async function (...args: unknown[]) {
    this._payPlusGuardingRead = true;
    this._payPlusLastReqErr = null;
    try {
      return await origReadWithBuffer.apply(this, args);
    } catch (err) {
      if (this._payPlusLastReqErr) {
        throw this._payPlusLastReqErr;
      }
      throw err;
    } finally {
      this._payPlusGuardingRead = false;
      this._payPlusLastReqErr = null;
    }
  };

  proto._payPlusCrashGuard = true;
}

// Patch node-zklib getAttendances to accurately extract inOutMode (byte 31) and verifyMode (byte 26),
// and implement ultra-fast adaptive tail reading (<1.5s) for date-filtered queries.
function patchZklibAttendancesDecoder(ZKLibTCP: any, ZKLib: any): void {
  if (ZKLib?.prototype && !ZKLib.prototype._payPlusFilterPatched) {
    const origGetAttendances = ZKLib.prototype.getAttendances;
    ZKLib.prototype.getAttendances = async function (cb?: any, filter?: any) {
      if (typeof this.functionWrapper === 'function') {
        return await this.functionWrapper(
          () => this.zklibTcp?.getAttendances(cb, filter),
          () => this.zklibUdp?.getAttendances(cb, filter)
        );
      }
      return origGetAttendances ? origGetAttendances.call(this, cb) : null;
    };
    ZKLib.prototype._payPlusFilterPatched = true;
  }

  if (ZKLibTCP?.prototype && !ZKLibTCP.prototype._payPlusDecoderPatched) {
    ZKLibTCP.prototype.getAttendances = async function (
      cb?: (progress: any, total?: any) => void,
      filter?: { fromDate?: string; toDate?: string }
    ) {
      if (this.socket) {
        try {
          await this.freeData();
        } catch {}
      }

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const zklibUtils = require('node-zklib/utils');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { COMMANDS, REQUEST_DATA } = require('node-zklib/constants');

      const RECORD_PACKET_SIZE = 40;

      // Ultra-fast Adaptive Tail Reader:
      // When a fromDate filter is provided, read the attendance buffer backwards starting from the tail.
      // ZKTeco devices hold records chronologically: the newest records are at the end of the buffer.
      // Reading only the tail chunk (<12-64 KB) completes in <0.8s - 1.5s instead of dumping
      // 10,000 historical records from 2014 which takes 18+ seconds.
      if (filter?.fromDate) {
        try {
          this.replyId++;
          const reqBuf = zklibUtils.createTCPHeader(
            COMMANDS.CMD_DATA_WRRQ,
            this.sessionId,
            this.replyId,
            REQUEST_DATA.GET_ATTENDANCE_LOGS
          );
          const reply = await this.requestData(reqBuf);
          const header = zklibUtils.decodeTCPHeader(reply.subarray(0, 16));

          if (header.commandId === COMMANDS.CMD_ACK_OK || header.commandId === COMMANDS.CMD_PREPARE_DATA) {
            const recvData = reply.subarray(16);
            const size = recvData.readUIntLE(1, 4);

            if (size <= 4) {
              if (this.socket) {
                try { await this.freeData(); } catch {}
              }
              return { data: [], err: null };
            }

            const dataPayloadTotal = size - 4;
            const totalRecords = Math.floor(dataPayloadTotal / RECORD_PACKET_SIZE);

            const normFrom = filter.fromDate.trim().substring(0, 10);
            const todayStr = new Date().toISOString().substring(0, 10);

            // Determine appropriate initial tail chunk size
            let initialCount = 1600;
            if (normFrom >= todayStr) {
              initialCount = 300; // <0.8s for today
            } else {
              const diffMs = Math.abs(new Date(todayStr).getTime() - new Date(normFrom).getTime());
              const diffDays = Math.ceil(diffMs / (1000 * 3600 * 24));
              if (diffDays <= 7) {
                initialCount = 600; // ~1.0s for last 7 days
              } else {
                initialCount = 1600; // ~2.0s for up to 2-3 months
              }
            }

            let fetchCount = Math.min(totalRecords, initialCount);
            let currentOffset = dataPayloadTotal - (fetchCount * RECORD_PACKET_SIZE);
            const allRecords: any[] = [];

            const readChunk = (reqStart: number, reqBytes: number): Promise<Buffer> => {
              return new Promise((resolve, reject) => {
                let totalBuffer = Buffer.from([]);
                let realTotalBuffer = Buffer.from([]);
                const timer = setTimeout(() => {
                  this.socket?.removeListener('data', handleData);
                  reject(new Error(`Timeout reading chunk at offset ${reqStart}`));
                }, 10000);

                const handleData = (replyData: Buffer) => {
                  if (zklibUtils.checkNotEventTCP(replyData)) return;
                  totalBuffer = Buffer.concat([totalBuffer, replyData]);
                  const packetLength = totalBuffer.readUIntLE(4, 2);
                  if (totalBuffer.length >= 8 + packetLength) {
                    realTotalBuffer = Buffer.concat([realTotalBuffer, totalBuffer.subarray(16, 8 + packetLength)]);
                    totalBuffer = totalBuffer.subarray(8 + packetLength);
                    if (realTotalBuffer.length >= reqBytes + 8) {
                      clearTimeout(timer);
                      this.socket?.removeListener('data', handleData);
                      resolve(realTotalBuffer.subarray(8));
                    }
                  }
                };

                this.socket?.on('data', handleData);
                this.sendChunkRequest(4 + reqStart, reqBytes);
              });
            };

            while (fetchCount > 0) {
              const bytesToFetch = fetchCount * RECORD_PACKET_SIZE;
              const chunkData = await readChunk(currentOffset, bytesToFetch);
              const chunkRecords: any[] = [];

              for (let i = 0; i < chunkData.length; i += RECORD_PACKET_SIZE) {
                if (i + RECORD_PACKET_SIZE <= chunkData.length) {
                  const rawPacket = chunkData.subarray(i, i + RECORD_PACKET_SIZE);
                  const record = typeof zklibUtils.decodeRecordData40 === 'function'
                    ? zklibUtils.decodeRecordData40(rawPacket)
                    : {};
                  if (rawPacket.length >= 40) {
                    record.verifyMode = rawPacket[26];
                    record.inOutMode = rawPacket[31];
                    record.punch = rawPacket[31];
                  }
                  chunkRecords.push({ ...record, ip: this.ip });
                }
              }

              allRecords.unshift(...chunkRecords);
              if (cb) cb(allRecords.length, totalRecords);

              const earliest = allRecords[0];
              let earliestYMD = '';
              if (earliest?.recordTime) {
                const ed = new Date(earliest.recordTime);
                if (!isNaN(ed.getTime())) {
                  earliestYMD = ed.toISOString().substring(0, 10);
                }
              }

              // If earliest record is on or before requested fromDate, we have covered all required logs!
              if (earliestYMD && earliestYMD <= normFrom) {
                break;
              }

              if (currentOffset <= 0) {
                break;
              }

              const nextCount = Math.min(Math.floor(currentOffset / RECORD_PACKET_SIZE), 1600);
              currentOffset -= nextCount * RECORD_PACKET_SIZE;
              fetchCount = nextCount;
            }

            if (this.socket) {
              try { await this.freeData(); } catch {}
            }

            return { data: allRecords, err: null };
          }
        } catch (adaptiveErr) {
          console.warn('[Biometric TCP] Adaptive tail fetch encountered issue, falling back to full buffer read:', adaptiveErr);
          if (this.socket) {
            try { await this.freeData(); } catch {}
          }
        }
      }

      // Standard fallback (or when no date filter specified)
      let data: any = null;
      try {
        data = await this.readWithBuffer(REQUEST_DATA.GET_ATTENDANCE_LOGS, cb);
      } catch (err) {
        return Promise.reject(err);
      }

      if (this.socket) {
        try {
          await this.freeData();
        } catch (err) {
          return Promise.reject(err);
        }
      }

      let recordData = data?.data ? data.data.subarray(4) : Buffer.alloc(0);
      const records: any[] = [];

      while (recordData.length >= RECORD_PACKET_SIZE) {
        const packet = recordData.subarray(0, RECORD_PACKET_SIZE);
        const record = typeof zklibUtils.decodeRecordData40 === 'function'
          ? zklibUtils.decodeRecordData40(packet)
          : {};

        if (packet.length >= 40) {
          record.verifyMode = packet[26];
          record.inOutMode = packet[31];
          record.punch = packet[31];
        }

        records.push({ ...record, ip: this.ip });
        recordData = recordData.subarray(RECORD_PACKET_SIZE);
      }

      return { data: records, err: data?.err };
    };
    ZKLibTCP.prototype._payPlusDecoderPatched = true;
  }
}

function patchZklibGetInfoSafe(proto: any): void {
  if (!proto || proto._payPlusGetInfoPatched || typeof proto.getInfo !== 'function') return;
  const origGetInfo = proto.getInfo;
  proto.getInfo = async function (...args: any[]) {
    try {
      const data: Buffer = await this.executeCmd(50, ''); // CMD_GET_FREE_SIZES = 50
      if (!Buffer.isBuffer(data) || data.length < 28) {
        throw new Error(
          `Short ACK packet from getInfo (CMD_GET_FREE_SIZES): expected >= 28 bytes, received ${data?.length ?? 0} bytes`
        );
      }
      return {
        userCounts: data.length >= 28 ? data.readUIntLE(24, 4) : 0,
        logCounts: data.length >= 44 ? data.readUIntLE(40, 4) : 0,
        logCapacity: data.length >= 76 ? data.readUIntLE(72, 4) : 50000,
      };
    } catch (err: any) {
      try {
        const fallback = await origGetInfo.apply(this, args);
        if (!fallback || (fallback.userCounts === undefined && fallback.logCounts === undefined)) {
          throw new Error('Device did not return status counts from getInfo()');
        }
        return fallback;
      } catch (origErr: any) {
        throw new Error(
          `Device getInfo failed: ${err.message || origErr.message || 'incomplete or unreadable status response'}`
        );
      }
    }
  };
  proto._payPlusGetInfoPatched = true;
}

try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ZKLib = require('node-zklib');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ZKLibTCP = require('node-zklib/zklibtcp');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ZKLibUDP = require('node-zklib/zklibudp');
  patchZklibReadWithBufferCrash(ZKLibTCP?.prototype, () => {
    const buf = Buffer.alloc(16);
    buf.set([0x50, 0x50, 0x82, 0x7d], 0);
    buf.writeUInt16LE(8, 4);
    buf.writeUInt16LE(6001, 8);
    return buf;
  });
  patchZklibReadWithBufferCrash(ZKLibUDP?.prototype, () => {
    const buf = Buffer.alloc(8);
    buf.writeUInt16LE(6001, 0);
    return buf;
  });
  patchZklibGetInfoSafe(ZKLibTCP?.prototype);
  patchZklibGetInfoSafe(ZKLibUDP?.prototype);
  patchZklibAttendancesDecoder(ZKLibTCP, ZKLib);
} catch {
  // ignore
}

export interface ZkemkeeperResult {
  success: boolean;
  message: string;
  users: ZkemkeeperUser[];
  logs: ZkemkeeperLog[];
  userCount?: number;
  logCount?: number;
  transport?: 'tcp' | 'udp' | 'sdk';
}

export interface BridgeFetchOptions {
  probeOnly?: boolean;
  signal?: AbortSignal;
  connectTimeoutMs?: number;
  fromDate?: string;
  toDate?: string;
}

// zkemkeeper.dll is a 32-bit-only COM server (same one eTimeTrackLite, itself
// a 32-bit app, loads in-process). The default powershell.exe on 64-bit
// Windows is the 64-bit build, which can't load a 32-bit COM DLL in-process —
// New-Object -ComObject fails with HRESULT 0x800700C1 ("not a valid Win32
// application"). The 32-bit PowerShell under SysWOW64 loads it fine.
const POWERSHELL_32BIT = 'C:\\Windows\\SysWOW64\\WindowsPowerShell\\v1.0\\powershell.exe';

export function resolvePowerShellExe(): string {
  return fs.existsSync(POWERSHELL_32BIT) ? POWERSHELL_32BIT : 'powershell.exe';
}

export function resolveScriptPath(fileName = 'fetch-attendance.ps1'): string {
  return resolveBridgeFilePath(fileName);
}

let userComRegistered = false;

function ensureZkemkeeperUserRegistration(sdkDir: string): void {
  if (userComRegistered || process.platform !== 'win32') return;
  const dllPath = path.join(sdkDir, 'zkemkeeper.dll');
  if (!fs.existsSync(dllPath)) return;

  userComRegistered = true;
  const clsid = '{00853A19-BD51-419B-9269-2DABE57EB61F}';
  const typelib = '{FE9DED34-E159-408E-8490-B720A5E632C7}';
  const keys = [
    `HKCU\\Software\\Classes\\WOW6432Node\\CLSID\\${clsid}\\InprocServer32`,
    `HKCU\\Software\\Classes\\CLSID\\${clsid}\\InprocServer32`,
  ];
  for (const key of keys) {
    try {
      execFileSync('reg.exe', ['add', key, '/ve', '/d', dllPath, '/f'], { windowsHide: true, stdio: 'ignore' });
      execFileSync('reg.exe', ['add', key, '/v', 'ThreadingModel', '/d', 'Both', '/f'], { windowsHide: true, stdio: 'ignore' });
    } catch {
      // Ignore if registry write is blocked; HKLM registration may already exist
    }
  }
  const extraEntries: Array<[string, string]> = [
    [`HKCU\\Software\\Classes\\zkemkeeper.CZKEM\\CLSID`, clsid],
    [`HKCU\\Software\\Classes\\zkemkeeper.CZKEM.1\\CLSID`, clsid],
    [`HKCU\\Software\\Classes\\WOW6432Node\\CLSID\\${clsid}\\TypeLib`, typelib],
    [`HKCU\\Software\\Classes\\CLSID\\${clsid}\\TypeLib`, typelib],
    [`HKCU\\Software\\Classes\\WOW6432Node\\TypeLib\\${typelib}\\1.0\\0\\win32`, dllPath],
    [`HKCU\\Software\\Classes\\TypeLib\\${typelib}\\1.0\\0\\win32`, dllPath],
  ];
  for (const [key, val] of extraEntries) {
    try {
      execFileSync('reg.exe', ['add', key, '/ve', '/d', val, '/f'], { windowsHide: true, stdio: 'ignore' });
    } catch {
      // Ignore
    }
  }
}

function buildSdkSpawnOptions(scriptPath: string): { windowsHide: true; cwd?: string } {
  const sdkDir = path.join(path.dirname(scriptPath), 'sdk');
  if (fs.existsSync(sdkDir)) {
    ensureZkemkeeperUserRegistration(sdkDir);
    return { windowsHide: true, cwd: sdkDir };
  }
  return { windowsHide: true };
}

/**
 * Fetches device users + attendance logs via eSSL/ZKTeco's own official
 * zkemkeeper.dll COM SDK (the same one eSSL's eTimeTrackLite uses), driven
 * through a PowerShell helper script. Requires zkemkeeper.dll to be
 * registered on this machine — true wherever eSSL's desktop software is
 * installed, since it depends on the same DLL.
 */
/**
 * Attempts to connect and retrieve data directly using node-zklib (pure TCP, no DLL required).
 */
export async function fetchViaNodeZklib(
  ip: string,
  port: number,
  commKey: number = 0,
  timeoutMs = 60000,
  clearDeviceLogs = false,
  probeOnly = false,
  options?: BridgeFetchOptions
): Promise<ZkemkeeperResult> {
  const signal = options?.signal;
  if (signal?.aborted) {
    const abortErr = new Error('Biometric operation was cancelled.');
    abortErr.name = 'SyncCancelledError';
    throw abortErr;
  }

  const ZKLib = require('node-zklib');
  const inport = 40000 + Math.floor(Math.random() * 20000);
  const zkTimeout = Math.max(Number(timeoutMs) || 60000, 30000);
  const zk = new ZKLib(ip, port, zkTimeout, inport);
  const onAbort = () => {
    destroyZKSocket(zk);
  };
  if (signal) {
    signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    await createZKLibSocketWithTimeout(zk, {
      connectTimeoutMs: options?.connectTimeoutMs ?? 10000,
      signal,
    });
    const transport: 'tcp' | 'udp' = zk.connectionType === 'udp' ? 'udp' : 'tcp';

    if (probeOnly) {
      const info = await zk.getInfo();
      if (!info || (info.userCounts === undefined && info.logCounts === undefined)) {
        throw new Error('Device did not return status counts from getInfo()');
      }
      const userCount = Number(info.userCounts) || 0;
      const logCount = Number(info.logCounts) || 0;
      return {
        success: true,
        message: 'OK',
        users: [],
        logs: [],
        userCount,
        logCount,
        transport,
      };
    }

    let usersList: ZkemkeeperUser[] = [];
    if (!options?.fromDate && !options?.toDate) {
      const usersRes = await zk.getUsers();
      if (usersRes?.err) {
        throw usersRes.err;
      }
      usersList = Array.isArray(usersRes?.data)
        ? usersRes.data.map((u: any) => ({
            enrollNumber: String(u.userId || u.uid || ''),
            name: u.name || `User ${u.userId || u.uid}`,
          }))
        : [];
    }

    if (signal?.aborted) {
      const abortErr = new Error('Biometric operation was cancelled.');
      abortErr.name = 'SyncCancelledError';
      throw abortErr;
    }

    const logsRes = await (zk.getAttendances as any)(undefined, {
      fromDate: options?.fromDate,
      toDate: options?.toDate,
    });
    if (logsRes?.err) {
      throw logsRes.err;
    }
    const logsList: ZkemkeeperLog[] = Array.isArray(logsRes?.data)
      ? logsRes.data.map((l: any) => {
          let recTime = '';
          if (l.recordTime instanceof Date) {
            const yr = l.recordTime.getFullYear();
            const mo = String(l.recordTime.getMonth() + 1).padStart(2, '0');
            const da = String(l.recordTime.getDate()).padStart(2, '0');
            const hr = String(l.recordTime.getHours()).padStart(2, '0');
            const mi = String(l.recordTime.getMinutes()).padStart(2, '0');
            const sc = String(l.recordTime.getSeconds()).padStart(2, '0');
            recTime = `${yr}-${mo}-${da} ${hr}:${mi}:${sc}`;
          } else {
            recTime = String(l.recordTime || '').replace('T', ' ').substring(0, 19);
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
            enrollNumber: String(l.deviceUserId || l.userSn || ''),
            recordTime: recTime,
            inOutMode: rawState,
            verifyMode: rawVerify,
            punchDirection: direction,
            raw: l,
          };
        })
      : [];

    if (clearDeviceLogs) {
      try {
        await zk.clearAttendanceLog();
      } catch (cErr: any) {
        if (signal?.aborted || isZKAbortError(cErr)) throw cErr;
        console.warn('[node-zklib] Failed to clear attendance logs:', describeZKError(cErr));
      }
    }

    return {
      success: true,
      message: 'OK',
      users: usersList,
      logs: logsList,
      userCount: usersList.length,
      logCount: logsList.length,
      transport,
    };
  } catch (err: any) {
    if (signal?.aborted || isZKAbortError(err)) {
      throw err;
    }
    return {
      success: false,
      message: describeZKError(err),
      users: [],
      logs: [],
    };
  } finally {
    if (signal) {
      signal.removeEventListener('abort', onAbort);
    }
    try {
      await zk.disconnect();
    } catch {
      destroyZKSocket(zk);
    }
  }
}

/**
 * Powershell fallback that uses zkemkeeper.dll COM object.
 */
export async function fetchViaZkemkeeperPowerShell(
  ip: string,
  port: number,
  commKey: number,
  timeoutMs = 60000,
  clearDeviceLogs = false,
  options?: BridgeFetchOptions
): Promise<ZkemkeeperResult> {
  const signal = options?.signal;
  const probeOnly = Boolean(options?.probeOnly);

  if (signal?.aborted) {
    const abortErr = new Error('Biometric operation was cancelled.');
    abortErr.name = 'SyncCancelledError';
    throw abortErr;
  }

  const sdkReadiness = await getZkemkeeperSdkReadiness();
  if (!sdkReadiness.available) {
    return {
      success: false,
      message: formatSdkUnavailableMessage(sdkReadiness),
      users: [],
      logs: [],
      transport: 'sdk',
    };
  }

  return new Promise((resolve, reject) => {
    const scriptPath = resolveScriptPath();
    if (!fs.existsSync(scriptPath)) {
      reject(new Error(`zkemkeeper bridge script not found at ${scriptPath}`));
      return;
    }

    const args = [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath,
      '-Ip', ip,
      '-Port', String(port),
      '-CommKey', String(commKey || 0),
      ...(clearDeviceLogs && !probeOnly ? ['-ClearLogs'] : []),
      ...(probeOnly ? ['-InfoOnly'] : []),
      ...(options?.fromDate ? ['-FromDate', options.fromDate] : []),
      ...(options?.toDate ? ['-ToDate', options.toDate] : []),
    ];

    const child = spawn(resolvePowerShellExe(), args, buildSdkSpawnOptions(scriptPath));

    let stdout = '';
    let stderr = '';
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      const abortErr = new Error('Biometric operation was cancelled.');
      abortErr.name = 'SyncCancelledError';
      reject(abortErr);
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      reject(new Error(`zkemkeeper bridge timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });

    child.on('close', () => {
      if (settled) return;
      settled = true;
      cleanup();

      // PowerShell may print warnings before our single JSON line — take the last non-empty line.
      const lines = stdout.split('\n').map((l) => l.trim()).filter(Boolean);
      const jsonLine = lines[lines.length - 1] || '';

      try {
        const parsed = JSON.parse(jsonLine);
        const rawLogs = Array.isArray(parsed.logs) ? parsed.logs.map((l: any) => {
          const rawState = l.inOutMode !== undefined ? Number(l.inOutMode) : undefined;
          const direction: 'IN' | 'OUT' | 'BREAK_OUT' | 'BREAK_IN' | 'OT_IN' | 'OT_OUT' =
            rawState === 1 ? 'OUT' :
            rawState === 2 ? 'BREAK_OUT' :
            rawState === 3 ? 'BREAK_IN' :
            rawState === 4 ? 'OT_IN' :
            rawState === 5 ? 'OT_OUT' : 'IN';
          return {
            enrollNumber: String(l.enrollNumber || l.deviceUserId || ''),
            recordTime: String(l.recordTime || ''),
            inOutMode: rawState,
            verifyMode: l.verifyMode !== undefined ? Number(l.verifyMode) : undefined,
            workCode: l.workCode !== undefined ? Number(l.workCode) : undefined,
            punchDirection: direction,
          };
        }) : [];

        const users = Array.isArray(parsed.users) ? parsed.users : [];
        resolve({
          success: !!parsed.success,
          message: parsed.message || '',
          users,
          logs: rawLogs,
          userCount: parsed.userCount !== undefined ? Number(parsed.userCount) : users.length,
          logCount: parsed.logCount !== undefined ? Number(parsed.logCount) : rawLogs.length,
          transport: 'sdk',
        });
      } catch {
        reject(new Error(`zkemkeeper bridge produced unparsable output. stdout="${stdout.slice(0, 800)}" stderr="${stderr.slice(0, 800)}"`));
      }
    });
  });
}

/**
 * Connects to biometric device.
 * 1. Tries pure-JS node-zklib first (no drivers or DLLs needed).
 * 2. If node-zklib fails, falls back to official zkemkeeper.dll COM SDK.
 */
export async function fetchViaZkemkeeper(
  ip: string,
  port: number,
  commKey: number,
  timeoutMs = 60000,
  clearDeviceLogs = false,
  probeOnly = false,
  options?: Omit<BridgeFetchOptions, 'probeOnly'>
): Promise<ZkemkeeperResult> {
  const signal = options?.signal;
  try {
    const nodeRes = await fetchViaNodeZklib(ip, port, commKey, timeoutMs, clearDeviceLogs, probeOnly, {
      ...options,
      probeOnly,
    });
    if (nodeRes.success) {
      return nodeRes;
    }
    console.warn(`[Biometric] node-zklib connection failed for ${ip}:${port} (${nodeRes.message}). Falling back to zkemkeeper COM...`);
  } catch (err: any) {
    if (signal?.aborted || isZKAbortError(err)) throw err;
    console.warn(`[Biometric] node-zklib error for ${ip}:${port}:`, describeZKError(err));
  }

  try {
    return await fetchViaZkemkeeperPowerShell(ip, port, commKey, timeoutMs, clearDeviceLogs, {
      ...options,
      probeOnly,
    });
  } catch (err: any) {
    if (signal?.aborted || isZKAbortError(err)) throw err;
    return {
      success: false,
      message: describeZKError(err),
      users: [],
      logs: [],
      transport: 'sdk',
    };
  }
}

export interface RunMethodCandidateParams {
  ip: string;
  port: number;
  commKey?: number;
  timeoutMs?: number;
  clearDeviceLogs?: boolean;
  probeOnly?: boolean;
  signal?: AbortSignal;
  connectTimeoutMs?: number;
  fromDate?: string;
  toDate?: string;
}

/**
 * Normalized, non-throwing runner for a single connection method candidate.
 * Only rethrows when cancelled via AbortSignal so fallback orchestration always continues.
 */
export async function runMethodCandidate(
  method: BiometricMethod,
  params: RunMethodCandidateParams
): Promise<ZkemkeeperResult & { method: BiometricMethod; resolvedTransport: BiometricTransport }> {
  const {
    ip,
    port,
    commKey = 0,
    timeoutMs = 60000,
    clearDeviceLogs = false,
    probeOnly = false,
    signal,
    connectTimeoutMs = 10000,
  } = params;

  const fallbackTransport: BiometricTransport = method === 'zkemkeeper_sdk' ? 'sdk' : 'tcp';

  try {
    let res: ZkemkeeperResult;
    if (method === 'node_zklib') {
      res = await fetchViaNodeZklib(ip, port, commKey, timeoutMs, clearDeviceLogs, probeOnly, {
        signal,
        connectTimeoutMs,
        fromDate: params.fromDate,
        toDate: params.toDate,
      });
    } else if (method === 'zkemkeeper_sdk') {
      res = await fetchViaZkemkeeperPowerShell(ip, port, commKey, timeoutMs, clearDeviceLogs, {
        probeOnly,
        signal,
        fromDate: params.fromDate,
        toDate: params.toDate,
      });
    } else {
      const directRes = await fetchViaDirectSocket(
        ip,
        port,
        commKey,
        Math.min(timeoutMs, 60000),
        clearDeviceLogs,
        {
          probeOnly,
          signal,
          connectTimeoutMs,
        }
      );
      res = directRes as ZkemkeeperResult;
    }

    const resolvedTransport: BiometricTransport =
      res.transport === 'udp' || res.transport === 'sdk' || res.transport === 'tcp'
        ? res.transport
        : fallbackTransport;

    return {
      ...res,
      method,
      resolvedTransport,
    };
  } catch (err: any) {
    if (signal?.aborted || isZKAbortError(err)) {
      throw err;
    }
    return {
      success: false,
      message: describeZKError(err),
      users: [],
      logs: [],
      method,
      resolvedTransport: fallbackTransport,
    };
  }
}

export interface DeviceResetResyncResult {
  success: boolean;
  action: 'Probe' | 'BackupOnly';
  message: string;
  deviceInfo?: {
    ip: string;
    port: number;
    model: string;
    firmware: string;
    serialNumber: string;
    mac: string;
    algorithmVersion: string;
    userCount: number;
    logCount: number;
    fingerprintCount: number;
    userCapacity: number;
    logCapacity: number;
  };
  stats?: {
    totalUsers: number;
    totalTemplates: number;
    totalLogs: number;
  };
  users?: any[];
  templates?: any[];
  logs?: any[];
  errorCode?: number;
}

export async function executeResetResyncAction(
  ip: string,
  port: number,
  commKey: number = 0,
  action: 'Probe' | 'BackupOnly',
  timeoutMs: number = 60000,
  signal?: AbortSignal
): Promise<DeviceResetResyncResult> {
  const sdkReadiness = await getZkemkeeperSdkReadiness();
  if (!sdkReadiness.available) {
    const sdkUnavailableReason = formatSdkUnavailableMessage(sdkReadiness);
    try {
      const { inspectDevice } = await import('@/lib/biometric-device/zk-inspector');
      const inspectRes = await inspectDevice({
        ip,
        port,
        commKey,
        protocol: 'auto',
        timeoutMs: action === 'BackupOnly' ? Math.max(timeoutMs, 60000) : Math.min(timeoutMs, 25000),
        infoOnly: action === 'Probe',
        fullLogs: action === 'BackupOnly',
      });

      const info = inspectRes.device;
      const deviceInfo = info
        ? {
            ip: info.ip,
            port: info.port,
            model: info.model || info.deviceName || 'ZKTeco/eSSL Device',
            firmware: info.firmware || 'N/A',
            serialNumber: info.serialNumber || 'N/A',
            mac: info.mac || 'N/A',
            algorithmVersion: info.fpAlgorithm || 'Biokey VX10.0',
            userCount: Number(info.capacity?.users ?? inspectRes.users.length),
            logCount: Number(info.capacity?.logs ?? inspectRes.logs.length),
            fingerprintCount: Number(info.capacity?.fingerprints ?? 0),
            userCapacity: Number(info.capacity?.userCapacity ?? 0),
            logCapacity: Number(info.capacity?.logCapacity ?? 0),
          }
        : undefined;

      const users = inspectRes.users.map((u) => ({
        enrollNumber: String(u.userId),
        name: u.name || `User ${u.userId}`,
        cardNumber: u.cardNo || '',
        privilege: u.privilege === 'Admin' ? 3 : 0,
        enabled: u.enabled !== false,
      }));

      const logs = inspectRes.logs.map((l) => ({
        enrollNumber: String(l.userId),
        recordTime: l.time,
        verifyMode: l.verify ? 1 : 0,
        inOutMode: l.punch === 'OUT' ? 1 : 0,
      }));

      const rawTemplates = (inspectRes.templates || []).map((t) => ({
        uid: t.uid,
        userId: t.userId,
        enrollNumber: t.userId,
        fingerIndex: t.fingerIndex,
        templateData: t.templateData,
        templateLength: t.templateLength,
        valid: t.valid,
      }));

      // Incomplete template extraction protection:
      // If hardware capacity reports enrolled fingerprints > 0 but 0 were extracted, fail explicitly!
      const reportedFpCount = deviceInfo?.fingerprintCount ?? 0;
      if (action === 'BackupOnly' && reportedFpCount > 0 && rawTemplates.length === 0) {
        return {
          success: false,
          action,
          message: `Incomplete template extraction: Device reports ${reportedFpCount} enrolled templates, but socket extraction returned 0 templates. For older firmware (such as Ver 6.60 / X2008), zkemkeeper SDK is required. ${sdkUnavailableReason}`,
          deviceInfo,
          users,
          templates: [],
          logs,
        };
      }

      return {
        success: true,
        action,
        message: 'Device inspected via direct socket protocol',
        deviceInfo,
        stats: {
          totalUsers: users.length,
          totalTemplates: rawTemplates.length,
          totalLogs: logs.length,
        },
        users,
        templates: rawTemplates,
        logs,
      };
    } catch (sockErr: any) {
      return {
        success: false,
        action,
        message: `${sdkUnavailableReason}; socket fallback failed: ${sockErr.message}`,
      };
    }
  }

  const scriptPath = resolveScriptPath('device-reset-resync.ps1');
  if (!fs.existsSync(scriptPath)) {
    return {
      success: false,
      action,
      message: `Reset-Resync script not found at ${scriptPath}`,
    };
  }

  return new Promise((resolve, reject) => {
    const args = [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath,
      '-Ip', ip,
      '-Port', String(port),
      '-CommKey', String(commKey || 0),
      '-Action', action,
    ];

    const child = spawn(resolvePowerShellExe(), args, buildSdkSpawnOptions(scriptPath));

    let stdout = '';
    let stderr = '';
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        child.kill();
      } catch {}
      reject(new Error('Operation was cancelled.'));
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        child.kill();
      } catch {}
      resolve({
        success: false,
        action,
        message: `Device operation timed out after ${timeoutMs}ms`,
      });
    }, timeoutMs);

    child.stdout.on('data', (data) => {
      stdout += data.toString();
    });

    child.stderr.on('data', (data) => {
      stderr += data.toString();
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();

      if (code !== 0 && !stdout.trim()) {
        resolve({
          success: false,
          action,
          message: stderr.trim() || `PowerShell process exited with code ${code}`,
        });
        return;
      }

      try {
        const parsed = JSON.parse(stdout.trim());
        resolve(parsed);
      } catch (jsonErr) {
        resolve({
          success: false,
          action,
          message: stdout.trim() || stderr.trim() || 'Failed to parse script output',
        });
      }
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        success: false,
        action,
        message: `Failed to spawn PowerShell: ${err.message}`,
      });
    });
  });
}

export interface DeviceDeleteActionResult {
  success: boolean;
  action: 'DeleteUsers' | 'DeleteTemplates' | 'ClearLogs';
  message: string;
  deletedCount?: number;
  deletedIds?: string[];
  deletedItems?: string[];
  failed?: any[];
  errorCode?: number;
}

export async function executeDeviceDeleteAction(
  ip: string,
  port: number,
  commKey: number = 0,
  action: 'DeleteUsers' | 'DeleteTemplates' | 'ClearLogs',
  targetIds: string[] = [],
  timeoutMs: number = 60000,
  signal?: AbortSignal
): Promise<DeviceDeleteActionResult> {
  const scriptPath = resolveScriptPath('device-reset-resync.ps1');
  if (!fs.existsSync(scriptPath)) {
    return {
      success: false,
      action,
      message: `Reset-Resync script not found at ${scriptPath}`,
    };
  }

  return new Promise((resolve, reject) => {
    const args = [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath,
      '-Ip', ip,
      '-Port', String(port),
      '-CommKey', String(commKey || 0),
      '-Action', action,
      '-TargetIds', targetIds.join(','),
    ];

    const child = spawn(resolvePowerShellExe(), args, buildSdkSpawnOptions(scriptPath));

    let stdout = '';
    let stderr = '';
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        child.kill();
      } catch {}
      reject(new Error('Operation was cancelled.'));
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        child.kill();
      } catch {}
      resolve({
        success: false,
        action,
        message: `Device operation timed out after ${timeoutMs}ms`,
      });
    }, timeoutMs);

    child.stdout.on('data', (data) => {
      stdout += data.toString();
    });

    child.stderr.on('data', (data) => {
      stderr += data.toString();
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();

      if (code !== 0 && !stdout.trim()) {
        resolve({
          success: false,
          action,
          message: stderr.trim() || `PowerShell process exited with code ${code}`,
        });
        return;
      }

      try {
        const parsed = JSON.parse(stdout.trim());
        resolve(parsed);
      } catch (jsonErr) {
        resolve({
          success: false,
          action,
          message: stdout.trim() || stderr.trim() || 'Failed to parse script output',
        });
      }
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        success: false,
        action,
        message: `Failed to spawn PowerShell: ${err.message}`,
      });
    });
  });
}


